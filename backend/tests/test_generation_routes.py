import asyncio
import gc
import uuid
import warnings

import httpx
from cryptography.fernet import Fernet
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.security import TokenCipher
from app.auth.service import create_session
from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    GenerationJob,
    OAuthAccount,
    PendingUpdate,
    Project,
    ProjectCollaborator,
    User,
)
from app.db.session import get_db
from app.generation.dependencies import (
    get_generation_session_factory,
    get_github_client_factory,
    get_llm_provider,
    get_repo_ownership_verifier,
    get_token_cipher,
)
from app.generation.github import (
    GitHubNotLinkedError,
    GitHubOwnershipError,
    PinnedTree,
    TreeEntry,
    verify_project_owner_repo,
)
from app.generation.llm import FakeLLMProvider
from app.main import app
from app.rag.dependencies import get_embedding_provider
from app.rag.embeddings import FakeEmbeddingProvider


class _MockGitHubClient:
    def __init__(self, *, owner_id: str = "424242", private: bool = False) -> None:
        self.owner_id = owner_id
        self.private = private

    async def verify_public_repo_owner(self, owner: str, repo: str, expected_owner_id: str) -> dict:
        if self.private:
            raise GitHubOwnershipError("Repository must be public")
        if self.owner_id != expected_owner_id:
            raise GitHubOwnershipError("Repository does not belong to the project owner's GitHub account")
        return {"private": False, "default_branch": "main", "owner": {"id": int(self.owner_id)}}

    async def fetch_pinned_tree(self, owner: str, repo: str, branch: str) -> PinnedTree:
        return PinnedTree(
            commit_sha="sha_route_123",
            entries=[TreeEntry(path="backend/app/main.py", sha="sha_0", size=50)],
            truncated=False,
        )

    async def fetch_blob_text(self, owner: str, repo: str, blob_sha: str) -> str:
        return "from fastapi import FastAPI\napp = FastAPI()\n"


async def _cleanup(session_factory, user_ids: list[uuid.UUID]) -> None:
    async with session_factory() as db:
        proj_ids = list(
            (
                await db.execute(select(Project.id).where(Project.created_by.in_(user_ids)))
            ).scalars()
        )
        if proj_ids:
            await db.execute(delete(Project).where(Project.id.in_(proj_ids)))
        await db.execute(delete(User).where(User.id.in_(user_ids)))
        await db.commit()


def _make_client(raw_token: str | None = None) -> httpx.AsyncClient:
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    )
    if raw_token:
        client.cookies.set(settings.session_cookie_name, raw_token)
    return client


async def _seed_project(
    SessionFactory,
    cipher: TokenCipher,
    *,
    tag: str,
    owner_balance: int = 50000,
    editor_balance: int = 50000,
    owner_link_github: bool = True,
    with_repo: bool = True,
):
    user_ids: list[uuid.UUID] = []
    tokens: dict[str, str] = {}
    async with SessionFactory() as db:
        owner = User(
            email=f"gen_o_{tag}@test.chronodoc.local",
            name="Owner",
            token_balance=owner_balance,
        )
        editor = User(
            email=f"gen_e_{tag}@test.chronodoc.local",
            name="Editor",
            token_balance=editor_balance,
        )
        viewer = User(email=f"gen_v_{tag}@test.chronodoc.local", name="Viewer")
        stranger = User(email=f"gen_s_{tag}@test.chronodoc.local", name="Stranger")
        db.add_all([owner, editor, viewer, stranger])
        await db.flush()
        user_ids.extend([owner.id, editor.id, viewer.id, stranger.id])

        if owner_link_github:
            db.add(
                OAuthAccount(
                    user_id=owner.id,
                    provider="github",
                    provider_user_id="424242",
                    provider_email=owner.email,
                    encrypted_access_token=cipher.encrypt("gho_owner_token"),
                )
            )
        # Editor is Google-only (no GitHub link)
        db.add(
            OAuthAccount(
                user_id=editor.id,
                provider="google",
                provider_user_id=f"google_{tag}",
                provider_email=editor.email,
                encrypted_access_token=cipher.encrypt("goog_editor_token"),
            )
        )

        proj = Project(
            created_by=owner.id,
            name=f"Gen {tag}",
            github_repo_url="https://github.com/alice/demo" if with_repo else None,
            default_branch="main",
        )
        db.add(proj)
        await db.flush()
        db.add_all(
            [
                ProjectCollaborator(project_id=proj.id, user_id=owner.id, role="owner"),
                ProjectCollaborator(project_id=proj.id, user_id=editor.id, role="editor"),
                ProjectCollaborator(project_id=proj.id, user_id=viewer.id, role="viewer"),
            ]
        )
        tokens["owner"] = await create_session(db, owner.id)
        tokens["editor"] = await create_session(db, editor.id)
        tokens["viewer"] = await create_session(db, viewer.id)
        tokens["stranger"] = await create_session(db, stranger.id)
        await db.commit()
        return proj.id, owner.id, editor.id, user_ids, tokens


async def test_attach_repo_ownership_verification_on_project_create_and_patch():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    gh_state = {"owner_id": "424242", "private": False}
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (
        lambda _tok: _MockGitHubClient(owner_id=gh_state["owner_id"], private=gh_state["private"])
    )
    app.dependency_overrides[get_repo_ownership_verifier] = lambda: verify_project_owner_repo
    try:
        tag = uuid.uuid4().hex[:8]
        async with SessionFactory() as db:
            linked = User(email=f"att_l_{tag}@test.chronodoc.local", name="Linked")
            unlinked = User(email=f"att_u_{tag}@test.chronodoc.local", name="Unlinked")
            db.add_all([linked, unlinked])
            await db.flush()
            user_ids.extend([linked.id, unlinked.id])
            db.add(
                OAuthAccount(
                    user_id=linked.id,
                    provider="github",
                    provider_user_id="424242",
                    provider_email=linked.email,
                    encrypted_access_token=cipher.encrypt("gho_linked"),
                )
            )
            t_linked = await create_session(db, linked.id)
            t_unlinked = await create_session(db, unlinked.id)
            await db.commit()

        # Unlinked owner cannot attach a GitHub repo (400)
        async with _make_client(t_unlinked) as c:
            r = await c.post(
                "/projects",
                json={"name": "No GH", "github_repo_url": "https://github.com/alice/demo"},
            )
            assert r.status_code == 400

        # Linked owner with matching public repo succeeds (201)
        async with _make_client(t_linked) as c:
            ok = await c.post(
                "/projects",
                json={"name": "Valid", "github_repo_url": "https://github.com/alice/demo"},
            )
            assert ok.status_code == 201
            pid = ok.json()["id"]

            # Foreign owner rejected on PATCH (403)
            gh_state["owner_id"] = "999999"
            foreign = await c.patch(
                f"/projects/{pid}",
                json={"github_repo_url": "https://github.com/bob/other"},
            )
            assert foreign.status_code == 403

            # Private repo rejected on PATCH (403)
            gh_state["owner_id"] = "424242"
            gh_state["private"] = True
            priv = await c.patch(
                f"/projects/{pid}",
                json={"github_repo_url": "https://github.com/alice/private-repo"},
            )
            assert priv.status_code == 403
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_generate_route_rbac_location_header_and_jobs_polling_with_idor():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _MockGitHubClient())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider()
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()
    app.dependency_overrides[get_generation_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _eid, user_ids, tokens = await _seed_project(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )

        # Create a second project owned by stranger to test cross-project IDOR
        async with SessionFactory() as db:
            stranger_user = (
                await db.execute(select(User).where(User.id == user_ids[-1]))
            ).scalar_one()
            other_proj = Project(created_by=stranger_user.id, name="Other")
            db.add(other_proj)
            await db.flush()
            db.add(ProjectCollaborator(project_id=other_proj.id, user_id=stranger_user.id, role="owner"))
            await db.commit()
            other_proj_id = other_proj.id

        async with _make_client(tokens["viewer"]) as v:
            assert (await v.post(f"/projects/{proj_id}/generate")).status_code == 403
        async with _make_client(tokens["stranger"]) as s:
            assert (await s.post(f"/projects/{proj_id}/generate")).status_code == 404

        async with _make_client(tokens["owner"]) as o:
            gen = await o.post(f"/projects/{proj_id}/generate")
            assert gen.status_code == 202
            job_id = gen.json()["job_id"]
            assert gen.headers.get("location") == f"/projects/{proj_id}/jobs/{job_id}"

        async with _make_client(tokens["viewer"]) as v:
            jobs = await v.get(f"/projects/{proj_id}/jobs")
            assert jobs.status_code == 200
            assert any(j["id"] == job_id for j in jobs.json())
            detail = await v.get(f"/projects/{proj_id}/jobs/{job_id}")
            assert detail.status_code == 200
            assert detail.json()["status"] == "completed"

        # Stranger cannot poll owner's job via their own project URL (404)
        async with _make_client(tokens["stranger"]) as s:
            assert (await s.get(f"/projects/{other_proj_id}/jobs/{job_id}")).status_code == 404
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_generate_route_rejects_existing_docs_409_and_low_balance_402():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _MockGitHubClient())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider()
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()
    app.dependency_overrides[get_generation_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _eid, user_ids, tokens = await _seed_project(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8], owner_balance=1000
        )

        # Low balance -> 402
        async with _make_client(tokens["owner"]) as o:
            assert (await o.post(f"/projects/{proj_id}/generate")).status_code == 402

        # Existing doc -> 409 even when caller (editor) has plenty of balance
        async with SessionFactory() as db:
            db.add(Document(project_id=proj_id, title="Existing", slug="existing"))
            await db.commit()

        async with _make_client(tokens["editor"]) as e:
            assert (await e.post(f"/projects/{proj_id}/generate")).status_code == 409
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_concurrent_generate_requests_enforce_single_flight_202_and_409():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    class _SlowLLM(FakeLLMProvider):
        async def plan_docs(self, repo_map: str, max_docs: int = 8):
            await asyncio.sleep(0.15)
            return await super().plan_docs(repo_map, max_docs=max_docs)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _MockGitHubClient())
    app.dependency_overrides[get_llm_provider] = lambda: _SlowLLM()
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()
    app.dependency_overrides[get_generation_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _eid, user_ids, tokens = await _seed_project(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )

        barrier = asyncio.Barrier(2)

        async def fire() -> int:
            async with _make_client(tokens["owner"]) as c:
                await barrier.wait()
                return (await c.post(f"/projects/{proj_id}/generate")).status_code

        statuses = sorted(await asyncio.gather(fire(), fire()))
        assert statuses == [202, 409]

        async with SessionFactory() as db:
            job_count = (
                await db.execute(
                    select(func.count())
                    .select_from(GenerationJob)
                    .where(GenerationJob.project_id == proj_id)
                )
            ).scalar_one()
            assert job_count == 1
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_generate_allowed_for_google_only_editor_using_owners_verified_repo_and_blocked_after_transfer():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _MockGitHubClient())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider()
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()
    app.dependency_overrides[get_generation_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, editor_id, user_ids, tokens = await _seed_project(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )

        # Google-only editor succeeds because the project owner's GitHub repo is verified
        async with _make_client(tokens["editor"]) as e:
            ok = await e.post(f"/projects/{proj_id}/generate")
            assert ok.status_code == 202

        # Transfer ownership to the Google-only editor -> wipe docs so we hit the ownership check
        async with SessionFactory() as db:
            await db.execute(delete(Document).where(Document.project_id == proj_id))
            await db.commit()

        async with _make_client(tokens["owner"]) as o:
            tr = await o.post(
                f"/projects/{proj_id}/transfer-ownership",
                json={"new_owner_id": str(editor_id)},
            )
            assert tr.status_code == 200

        async with _make_client(tokens["editor"]) as new_owner:
            blocked = await new_owner.post(f"/projects/{proj_id}/generate")
            assert blocked.status_code == 400
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_regenerate_section_creates_pending_update_without_overwriting_live_section():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _MockGitHubClient())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider(
        custom_markdown="Proposed fresh LLM content for API section."
    )
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider()
    app.dependency_overrides[get_generation_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _eid, user_ids, tokens = await _seed_project(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )

        async with SessionFactory() as db:
            doc = Document(project_id=proj_id, title="API", slug="api")
            db.add(doc)
            await db.flush()
            sec = DocSection(
                document_id=doc.id,
                project_id=proj_id,
                heading="Health",
                position=100,
                content="Original live text must stay untouched.",
                version=1,
                sync_mode="auto",
            )
            db.add(sec)
            await db.commit()
            sec_id = sec.id

        async with _make_client(tokens["viewer"]) as v:
            assert (
                await v.post(f"/projects/{proj_id}/sections/{sec_id}/regenerate")
            ).status_code == 403

        async with _make_client(tokens["editor"]) as e:
            resp = await e.post(f"/projects/{proj_id}/sections/{sec_id}/regenerate")
            assert resp.status_code == 201
            body = resp.json()
            assert body["base_version"] == 1
            assert body["status"] == "pending"
            assert "Proposed fresh LLM content" in body["proposed_content"]

        async with SessionFactory() as db:
            live = await db.get(DocSection, sec_id)
            assert live is not None
            assert live.content == "Original live text must stay untouched."
            assert live.version == 1
            upd_count = (
                await db.execute(
                    select(func.count())
                    .select_from(PendingUpdate)
                    .where(PendingUpdate.section_id == sec_id)
                )
            ).scalar_one()
            assert upd_count == 1
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_generate_route_decouples_reindex_after_job_completion_without_pending_task_warnings():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    class _ProbingEmbeddingProvider(FakeEmbeddingProvider):
        def __init__(self, sf, target_project_id: uuid.UUID) -> None:
            super().__init__(model_name="gemini-embedding-001")
            self._sf = sf
            self._target_project_id = target_project_id
            self.job_snapshots: list[tuple[str, int, bool]] = []

        async def embed_documents(self, texts: list[str]) -> list[list[float]]:
            async with self._sf() as db:
                job = (
                    await db.execute(
                        select(GenerationJob)
                        .where(GenerationJob.project_id == self._target_project_id)
                        .order_by(GenerationJob.created_at.desc())
                    )
                ).scalar_one()
                self.job_snapshots.append((job.status, job.progress_pct, job.settled_at is not None))
            return await super().embed_documents(texts)

    async def override_db():
        async with SessionFactory() as s:
            yield s

    proj_id, _oid, _eid, user_ids, tokens = await _seed_project(
        SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
    )
    probing_emb = _ProbingEmbeddingProvider(SessionFactory, proj_id)

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _MockGitHubClient())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider()
    app.dependency_overrides[get_embedding_provider] = lambda: probing_emb
    app.dependency_overrides[get_generation_session_factory] = lambda: SessionFactory
    try:
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            async with _make_client(tokens["owner"]) as o:
                gen = await o.post(f"/projects/{proj_id}/generate")
                assert gen.status_code == 202
                job_id = gen.json()["job_id"]

            pending_tasks = [
                t
                for t in asyncio.all_tasks()
                if t is not asyncio.current_task() and not t.done()
            ]
            assert pending_tasks == []
            gc.collect()

        assert len(probing_emb.job_snapshots) >= 1
        assert probing_emb.job_snapshots[0] == ("completed", 100, True)

        async with _make_client(tokens["viewer"]) as v:
            detail = await v.get(f"/projects/{proj_id}/jobs/{job_id}")
            assert detail.status_code == 200
            assert detail.json()["status"] == "completed"
            assert detail.json()["progress_pct"] == 100

        assert not any(
            "Task was destroyed but it is pending" in str(w.message) for w in caught
        )
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()
