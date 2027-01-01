import asyncio
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.security import TokenCipher
from app.auth.service import create_session
from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    GenerationJob,
    GithubWebhookEvent,
    OAuthAccount,
    Project,
    ProjectCollaborator,
    User,
)
from app.generation.dependencies import (
    get_github_client_factory,
    get_llm_provider,
    get_token_cipher,
)
from app.generation.github import (
    CompareDiffResult,
    DiffFile,
    GitHubOwnershipError,
    PinnedTree,
    TreeEntry,
    is_repo_doc_markdown_path,
    prioritize_repo_doc_entries,
    should_include_repo_path,
)
from app.generation.llm import (
    DocPlanResult,
    GeneratedMarkdownResult,
    LLMUsage,
    PlannedDoc,
)
from app.main import app
from app.rag.dependencies import get_embedding_provider
from app.rag.embeddings import FakeEmbeddingProvider
from app.rag.indexing import reindex_project
from app.webhooks.service import run_webhook_sync_job


class _Slice4FakeGH:
    def __init__(
        self,
        *,
        owner_id: str = "555001",
        commit_sha: str = "abc999def888777666555444333222111000aaaa",
        files: dict[str, str] | None = None,
        diff_files: list[DiffFile] | None = None,
    ) -> None:
        self.owner_id = owner_id
        self.commit_sha = commit_sha
        self.files = files or {}
        self.diff_files = diff_files or []

    async def verify_public_repo_owner(
        self, owner: str, repo: str, expected_owner_id: str
    ) -> dict:
        if str(self.owner_id) != str(expected_owner_id):
            raise GitHubOwnershipError("Foreign repo")
        return {
            "private": False,
            "default_branch": "main",
            "owner": {"id": int(self.owner_id)},
        }

    async def fetch_repo_doc_tree(
        self, owner: str, repo: str, branch: str
    ) -> PinnedTree:
        entries = [
            TreeEntry(path=p, sha=f"sha::{p}", size=len(txt.encode("utf-8")))
            for p, txt in self.files.items()
            if is_repo_doc_markdown_path(p, size=len(txt.encode("utf-8")))
        ]
        return PinnedTree(
            commit_sha=self.commit_sha,
            entries=prioritize_repo_doc_entries(entries),
            truncated=False,
        )

    async def fetch_pinned_tree(
        self, owner: str, repo: str, branch: str
    ) -> PinnedTree:
        entries = [
            TreeEntry(path=p, sha=f"sha::{p}", size=len(txt.encode("utf-8")))
            for p, txt in self.files.items()
            if should_include_repo_path(p, size=len(txt.encode("utf-8")))
        ]
        return PinnedTree(commit_sha=self.commit_sha, entries=entries, truncated=False)

    async def fetch_blob_text(
        self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = 100 * 1024
    ) -> str:
        path = blob_sha.removeprefix("sha::")
        return self.files[path]

    async def fetch_compare_diff(
        self, owner: str, repo: str, base_sha: str | None, head_sha: str, *, forced: bool = False
    ) -> CompareDiffResult:
        return CompareDiffResult(status="ahead", files=list(self.diff_files), used_fallback=False)


class _Slice4SpyLLM:
    model_name = "fake-slice4"

    def __init__(self, *, collide_slug: str | None = None) -> None:
        self.collide_slug = collide_slug
        self.plan_calls: list[dict] = []
        self.gen_calls: list[dict] = []
        self.regen_calls: list[dict] = []

    async def plan_docs(
        self,
        repo_map: str,
        max_docs: int = 8,
        *,
        anchor_files=None,
        existing_doc_outline=None,
        doc_categories=None,
        custom_instructions: str = "",
        style_guidance: str = "",
    ) -> DocPlanResult:
        self.plan_calls.append(
            {
                "repo_map": repo_map,
                "anchor_files": anchor_files,
                "existing_doc_outline": existing_doc_outline,
                "doc_categories": doc_categories,
                "custom_instructions": custom_instructions,
                "style_guidance": style_guidance,
            }
        )
        slug = self.collide_slug or "api-reference"
        first_path = repo_map.splitlines()[0].split(" (", 1)[0].strip() if repo_map.strip() else "backend/app/main.py"
        return DocPlanResult(
            docs=[
                PlannedDoc(
                    title="API Reference",
                    slug=slug,
                    summary="Endpoints reference",
                    files_to_read=[first_path],
                    required_sections=["Endpoints"],
                )
            ],
            usage=LLMUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            model_name=self.model_name,
        )

    async def generate_doc_markdown(
        self,
        doc: PlannedDoc,
        files: dict[str, str],
        *,
        max_output_tokens: int = 4096,
        sibling_docs=None,
        style_guidance: str = "",
    ) -> GeneratedMarkdownResult:
        self.gen_calls.append({"doc": doc, "files": files, "style_guidance": style_guidance})
        return GeneratedMarkdownResult(
            content=f"# {doc.title}\n\n## Endpoints\nGenerated for `{doc.slug}`.\n",
            usage=LLMUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            model_name=self.model_name,
        )

    async def regenerate_section_markdown(
        self,
        *,
        document_title: str,
        section_heading: str,
        current_content: str,
        sibling_sections: list[tuple[str, str]],
        files: dict[str, str],
        max_output_tokens: int = 2048,
        style_guidance: str = "",
    ) -> GeneratedMarkdownResult:
        self.regen_calls.append({"style_guidance": style_guidance, "section": section_heading})
        return GeneratedMarkdownResult(
            content=f"Updated {section_heading} matching style.",
            usage=LLMUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            model_name=self.model_name,
        )

    async def repair_doc_markdown(self, doc, *, draft, issues, files, style_guidance="", max_output_tokens=4096):
        return GeneratedMarkdownResult(
            content=draft,
            usage=LLMUsage(prompt_tokens=50, completion_tokens=20, total_tokens=70),
            model_name=self.model_name,
        )


@asynccontextmanager
async def _authed_client(raw_token: str) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://test",
        cookies={settings.session_cookie_name: raw_token},
    ) as client:
        yield client


async def _seed_project(
    SessionFactory,
    cipher: TokenCipher,
    *,
    owner_balance: int = 50000,
    repo_url: str = "https://github.com/alice/s4",
    github_uid: str = "555001",
):
    tag = uuid.uuid4().hex[:8]
    async with SessionFactory() as db:
        owner = User(email=f"s4-own-{tag}@test.chronodoc.local", name="Owner", token_balance=owner_balance)
        viewer = User(email=f"s4-view-{tag}@test.chronodoc.local", name="Viewer", token_balance=50000)
        stranger = User(email=f"s4-str-{tag}@test.chronodoc.local", name="Stranger", token_balance=50000)
        db.add_all([owner, viewer, stranger])
        await db.flush()
        db.add(
            OAuthAccount(
                user_id=owner.id,
                provider="github",
                provider_user_id=github_uid,
                provider_email=owner.email,
                encrypted_access_token=cipher.encrypt("gho_s4_tok"),
            )
        )
        proj = Project(
            created_by=owner.id,
            name=f"Slice4 {tag}",
            github_repo_url=repo_url,
            default_branch="main",
        )
        db.add(proj)
        await db.flush()
        db.add_all(
            [
                ProjectCollaborator(project_id=proj.id, user_id=owner.id, role="owner"),
                ProjectCollaborator(project_id=proj.id, user_id=viewer.id, role="viewer"),
            ]
        )
        own_tok = await create_session(db, owner.id, ttl_days=1)
        view_tok = await create_session(db, viewer.id, ttl_days=1)
        str_tok = await create_session(db, stranger.id, ttl_days=1)
        ids = ([owner.id, viewer.id, stranger.id], owner.id, proj.id)
        await db.commit()
    return ids, own_tok, view_tok, str_tok


async def _cleanup(SessionFactory, user_ids: list[uuid.UUID], project_ids: list[uuid.UUID] | None = None) -> None:
    async with SessionFactory() as db:
        for pid in project_ids or []:
            p = await db.get(Project, pid)
            if p is not None:
                await db.delete(p)
        for uid in user_ids:
            u = await db.get(User, uid)
            if u is not None:
                await db.delete(u)
        await db.commit()


async def test_setup_import_only_preserves_docs_learns_style_and_spends_zero_tokens():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    project_ids: list[uuid.UUID] = []

    files = {
        "README.md": "# Chronodoc\n\n## Getting Started\n\nYou can run this locally.\n\n```bash\npytest\n```\n",
        "docs/arch.md": "# Architecture\n\n## Components\n\n| Module | Role |\n| --- | --- |\n| api | FastAPI |\n",
        "backend/app/main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
        "frontend/src/App.tsx": "export function App() { return null; }\n",
    }
    fake_gh = _Slice4FakeGH(files=files)
    spy_llm = _Slice4SpyLLM()

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: fake_gh)
    app.dependency_overrides[get_llm_provider] = lambda: spy_llm
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()

    try:
        (user_ids, _oid, proj_id), own_tok, _vt, _st = await _seed_project(SessionFactory, cipher)
        project_ids.append(proj_id)
        async with _authed_client(own_tok) as client:
            resp = await client.post(
                f"/projects/{proj_id}/setup",
                json={
                    "tracked_paths": ["backend/app"],
                    "excluded_paths": [],
                    "doc_categories": [],
                    "custom_instructions": "",
                    "style_mode": "match_existing",
                    "style_standard": "google_dev_docs",
                    "custom_style_notes": "Prefer short bullets.",
                    "generate_docs": False,
                },
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["status"] == "completed"
            assert data["imported_count"] == 2
            assert data["job_id"] is None
            assert data["reserved_tokens"] == 0
            cfg = data["doc_config"]
            assert cfg["setup_completed"] is True
            assert cfg["tracked_paths"] == ["backend/app"]
            assert cfg["style_mode"] == "match_existing"
            assert cfg["style_profile"]
            assert cfg["existing_doc_paths"] == ["README.md", "docs/arch.md"]

            proj_resp = await client.get(f"/projects/{proj_id}")
            assert proj_resp.status_code == 200
            assert proj_resp.json()["doc_config"]["setup_completed"] is True

        assert len(spy_llm.plan_calls) == 0
        assert len(spy_llm.gen_calls) == 0
        async with SessionFactory() as db:
            docs = list((await db.execute(select(Document).where(Document.project_id == proj_id))).scalars())
            assert {d.slug for d in docs} == {"readme", "docs-arch"}
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids, project_ids)
        await engine.dispose()


async def test_setup_hybrid_auto_imports_and_runs_additive_generation_without_clobbering_or_colliding():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    project_ids: list[uuid.UUID] = []

    files = {
        "README.md": "# Repo Readme\n\n## Overview\n\nOriginal imported content.\n\n```bash\nnpm test\n```\n",
        "docs/arch.md": "# Architecture\n\n## Layers\n\nBackend and frontend.\n",
        "backend/app/main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
        "frontend/src/App.tsx": "export function App() { return null; }\n",
    }
    fake_gh = _Slice4FakeGH(files=files)
    # Deliberately collide with imported slug "readme"!
    spy_llm = _Slice4SpyLLM(collide_slug="readme")

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: fake_gh)
    app.dependency_overrides[get_llm_provider] = lambda: spy_llm
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()

    try:
        (user_ids, _oid, proj_id), own_tok, _vt, _st = await _seed_project(SessionFactory, cipher)
        project_ids.append(proj_id)
        async with _authed_client(own_tok) as client:
            resp = await client.post(
                f"/projects/{proj_id}/setup",
                json={
                    "tracked_paths": ["backend/app"],
                    "doc_categories": ["api_reference"],
                    "custom_instructions": "Document REST endpoints.",
                    "style_mode": "match_existing",
                    "style_standard": "google_dev_docs",
                    "generate_docs": True,
                },
            )
            assert resp.status_code == 202
            assert resp.headers["Location"].startswith(f"/projects/{proj_id}/jobs/")
            data = resp.json()
            assert data["status"] == "queued"
            assert data["imported_count"] == 2
            job_id = uuid.UUID(data["job_id"])

        assert len(spy_llm.plan_calls) == 1
        plan_call = spy_llm.plan_calls[0]
        assert "backend/app/main.py" in plan_call["repo_map"]
        assert "frontend/src/App.tsx" not in plan_call["repo_map"]
        assert any("readme" in line.lower() for line in (plan_call["existing_doc_outline"] or []))
        assert plan_call["doc_categories"] == ["api_reference"]
        assert plan_call["custom_instructions"] == "Document REST endpoints."
        assert "style" in plan_call["style_guidance"].lower()

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            assert job is not None and job.status == "completed"
            docs = list((await db.execute(select(Document).where(Document.project_id == proj_id))).scalars())
            slugs = {d.slug for d in docs}
            assert "readme" in slugs
            assert "docs-arch" in slugs
            # Colliding slug deduped safely into readme-2!
            assert "readme-2" in slugs
            readme_doc = next(d for d in docs if d.slug == "readme")
            readme_secs = list(
                (await db.execute(select(DocSection).where(DocSection.document_id == readme_doc.id))).scalars()
            )
            assert any("Original imported content." in s.content for s in readme_secs)
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids, project_ids)
        await engine.dispose()


async def test_setup_no_docs_uses_standard_and_enforces_concurrency_rbac_validation_and_patch():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    project_ids: list[uuid.UUID] = []

    files = {"backend/app/main.py": "from fastapi import FastAPI\napp = FastAPI()\n"}
    fake_gh = _Slice4FakeGH(files=files)
    spy_llm = _Slice4SpyLLM()

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: fake_gh)
    app.dependency_overrides[get_llm_provider] = lambda: spy_llm
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()

    try:
        (user_ids, _oid, proj_id), own_tok, view_tok, str_tok = await _seed_project(
            SessionFactory, cipher, github_uid="555001"
        )
        project_ids.append(proj_id)

        async with _authed_client(view_tok) as client:
            assert (await client.post(f"/projects/{proj_id}/setup", json={"generate_docs": False})).status_code == 403
            assert (await client.patch(f"/projects/{proj_id}/doc-config", json={"tracked_paths": ["backend"]})).status_code == 403

        async with _authed_client(str_tok) as client:
            assert (await client.post(f"/projects/{proj_id}/setup", json={"generate_docs": False})).status_code == 404
            assert (await client.patch(f"/projects/{proj_id}/doc-config", json={"tracked_paths": ["backend"]})).status_code == 404

        async with _authed_client(own_tok) as client:
            bad = await client.post(
                f"/projects/{proj_id}/setup",
                json={"tracked_paths": ["../.env"], "generate_docs": False},
            )
            assert bad.status_code == 422

            bad_patch = await client.patch(
                f"/projects/{proj_id}/doc-config",
                json={"excluded_paths": ["/etc/passwd"]},
            )
            assert bad_patch.status_code == 422

            # No existing docs + diataxis standard
            ok = await client.post(
                f"/projects/{proj_id}/setup",
                json={
                    "tracked_paths": ["backend/app"],
                    "doc_categories": ["architecture"],
                    "style_mode": "standard",
                    "style_standard": "diataxis",
                    "generate_docs": True,
                },
            )
            assert ok.status_code == 202
            assert ok.json()["imported_count"] == 0
            assert "Diataxis" in spy_llm.plan_calls[0]["style_guidance"]

            # PATCH /doc-config updates fields while preserving setup_completed=True
            patched = await client.patch(
                f"/projects/{proj_id}/doc-config",
                json={
                    "tracked_paths": ["backend/app", "frontend/src"],
                    "excluded_paths": ["backend/app/generated"],
                    "style_standard": "stripe_reference",
                },
            )
            assert patched.status_code == 200
            pcfg = patched.json()
            assert pcfg["setup_completed"] is True
            assert pcfg["tracked_paths"] == ["backend/app", "frontend/src"]
            assert pcfg["excluded_paths"] == ["backend/app/generated"]
            assert pcfg["style_standard"] == "stripe_reference"

        # Low token balance -> 402 on fresh project
        gh_p2 = _Slice4FakeGH(owner_id="555002", files=files)
        app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: gh_p2)
        (u2, _o2, p2), own2, _v2, _s2 = await _seed_project(
            SessionFactory, cipher, owner_balance=100, github_uid="555002"
        )
        user_ids.extend(u2)
        project_ids.append(p2)
        async with _authed_client(own2) as client:
            r402 = await client.post(
                f"/projects/{p2}/setup",
                json={
                    "tracked_paths": ["backend/app"],
                    "doc_categories": ["architecture"],
                    "generate_docs": True,
                },
            )
            assert r402.status_code == 402

        # Concurrency: 2 simultaneous setup requests on fresh project -> {202, 409}
        gh_p3 = _Slice4FakeGH(owner_id="555003", files=files)
        app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: gh_p3)
        (u3, _o3, p3), own3, _v3, _s3 = await _seed_project(
            SessionFactory, cipher, github_uid="555003"
        )
        user_ids.extend(u3)
        project_ids.append(p3)
        barrier = asyncio.Barrier(2)

        async def _fire():
            async with _authed_client(own3) as c:
                await barrier.wait()
                return await c.post(
                    f"/projects/{p3}/setup",
                    json={
                        "tracked_paths": ["backend/app"],
                        "doc_categories": ["api_reference"],
                        "generate_docs": True,
                    },
                )

        r_a, r_b = await asyncio.gather(_fire(), _fire())
        assert {r_a.status_code, r_b.status_code} == {202, 409}
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids, project_ids)
        await engine.dispose()


async def test_webhook_skips_untracked_and_excluded_pushes_and_injects_style_guidance():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    project_ids: list[uuid.UUID] = []

    try:
        (user_ids, owner_id, proj_id), _ot, _vt, _st = await _seed_project(SessionFactory, cipher)
        project_ids.append(proj_id)
        async with SessionFactory() as db:
            proj = await db.get(Project, proj_id)
            assert proj is not None
            proj.last_synced_commit_sha = "base111"
            proj.doc_config = {
                "setup_completed": True,
                "tracked_paths": ["backend/app"],
                "excluded_paths": ["backend/app/generated"],
                "style_mode": "standard",
                "style_standard": "stripe_reference",
                "custom_style_notes": "Always cite status codes.",
            }
            doc = Document(project_id=proj_id, title="Auth API", slug="auth-api")
            db.add(doc)
            await db.flush()
            sec = DocSection(
                document_id=doc.id,
                project_id=proj_id,
                heading="Login Flow",
                heading_level=2,
                position=100,
                content="Handles login in backend/app/auth.py with OAuth tokens and session cookies.",
                sync_mode="auto",
                version=1,
            )
            db.add(sec)
            await db.flush()
            ev1 = GithubWebhookEvent(project_id=proj_id, delivery_id="del-untracked", commit_sha="head111", status="processing")
            ev2 = GithubWebhookEvent(project_id=proj_id, delivery_id="del-excluded", commit_sha="head222", status="processing")
            ev3 = GithubWebhookEvent(project_id=proj_id, delivery_id="del-tracked", commit_sha="head333", status="processing")
            db.add_all([ev1, ev2, ev3])
            await db.flush()
            ev1_id, ev2_id, ev3_id = ev1.id, ev2.id, ev3.id
            await db.commit()

        emb = FakeEmbeddingProvider()
        await reindex_project(SessionFactory, project_id=proj_id, provider=emb)

        # 1. Untracked file only -> skipped, 0 LLM calls.
        spy1 = _Slice4SpyLLM()
        gh1 = _Slice4FakeGH(diff_files=[DiffFile(path="frontend/src/App.tsx", patch="+export const x = 1;")])
        await run_webhook_sync_job(
            SessionFactory, event_id=ev1_id, project_id=proj_id,
            before_sha="base111", after_sha="head111", commit_messages=["ui tweak"], forced=False,
            cipher=cipher, github_client_factory=lambda _t: gh1,
            llm_provider=spy1, embedding_provider=emb, min_cosine_similarity=0.0,
        )
        assert len(spy1.regen_calls) == 0

        # 2. Excluded file inside tracked folder -> skipped, 0 LLM calls.
        spy2 = _Slice4SpyLLM()
        gh2 = _Slice4FakeGH(diff_files=[DiffFile(path="backend/app/generated/schema.py", patch="+x = 2")])
        await run_webhook_sync_job(
            SessionFactory, event_id=ev2_id, project_id=proj_id,
            before_sha="base111", after_sha="head222", commit_messages=["codegen"], forced=False,
            cipher=cipher, github_client_factory=lambda _t: gh2,
            llm_provider=spy2, embedding_provider=emb, min_cosine_similarity=0.0,
        )
        assert len(spy2.regen_calls) == 0

        # 3. Tracked file -> runs regen AND injects compiled style_guidance!
        spy3 = _Slice4SpyLLM()
        gh3 = _Slice4FakeGH(
            diff_files=[DiffFile(path="backend/app/auth.py", patch="+def login(): return 'session cookies'")]
        )
        await run_webhook_sync_job(
            SessionFactory, event_id=ev3_id, project_id=proj_id,
            before_sha="base111", after_sha="head333", commit_messages=["update auth login"], forced=False,
            cipher=cipher, github_client_factory=lambda _t: gh3,
            llm_provider=spy3, embedding_provider=emb, min_cosine_similarity=0.0,
        )
        assert len(spy3.regen_calls) == 1
        assert "Stripe" in spy3.regen_calls[0]["style_guidance"]
        assert "Always cite status codes." in spy3.regen_calls[0]["style_guidance"]

        async with SessionFactory() as db:
            e1 = await db.get(GithubWebhookEvent, ev1_id)
            e2 = await db.get(GithubWebhookEvent, ev2_id)
            e3 = await db.get(GithubWebhookEvent, ev3_id)
            assert e1 is not None and e1.status == "skipped"
            assert e2 is not None and e2.status == "skipped"
            assert e3 is not None and e3.status == "processed"
    finally:
        await _cleanup(SessionFactory, user_ids, project_ids)
        await engine.dispose()
