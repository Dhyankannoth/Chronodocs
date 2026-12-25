import asyncio
import json
import uuid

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
    GithubWebhookEvent,
    OAuthAccount,
    PendingUpdate,
    Project,
    ProjectCollaborator,
    SectionChunk,
    User,
)
from app.db.session import get_db
from app.generation.dependencies import (
    get_github_client_factory,
    get_llm_provider,
    get_token_cipher,
)
from app.generation.github import CompareDiffResult
from app.generation.llm import FakeLLMProvider
from app.main import app
from app.rag.dependencies import get_embedding_provider, get_indexing_session_factory
from app.rag.diff_query import DiffFile
from app.rag.embeddings import FakeEmbeddingProvider
from app.webhooks.dependencies import get_webhook_session_factory
from app.webhooks.security import MAX_WEBHOOK_BODY_BYTES, compute_github_signature


class _RouteFakeGitHub:
    async def verify_public_repo_owner(self, owner: str, repo: str, expected_owner_id: str) -> dict:
        return {"private": False, "default_branch": "main", "owner": {"id": int(expected_owner_id)}}

    async def fetch_compare_diff(
        self,
        owner: str,
        repo: str,
        base_sha: str | None,
        head_sha: str,
        *,
        forced: bool = False,
    ) -> CompareDiffResult:
        return CompareDiffResult(
            status="ahead",
            files=[
                DiffFile(
                    path="backend/app/documents/markdown.py",
                    status="modified",
                    patch="@@ -1,2 +1,2 @@\n+MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024\n",
                )
            ],
            used_fallback=False,
        )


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


def _client(raw_token: str | None = None) -> httpx.AsyncClient:
    c = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    )
    if raw_token:
        c.cookies.set(settings.session_cookie_name, raw_token)
    return c


async def _seed_wh_route_env(SessionFactory, cipher: TokenCipher, *, tag: str, with_secret: bool = True):
    emb = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    raw_secret = "whsec_test_secret_1234567890"
    user_ids: list[uuid.UUID] = []
    tokens: dict[str, str] = {}
    async with SessionFactory() as db:
        owner = User(
            email=f"whr_o_{tag}@test.chronodoc.local",
            name="Owner",
            token_balance=50000,
        )
        editor = User(email=f"whr_e_{tag}@test.chronodoc.local", name="Editor")
        stranger = User(email=f"whr_s_{tag}@test.chronodoc.local", name="Stranger")
        db.add_all([owner, editor, stranger])
        await db.flush()
        user_ids.extend([owner.id, editor.id, stranger.id])

        db.add(
            OAuthAccount(
                user_id=owner.id,
                provider="github",
                provider_user_id="424242",
                provider_email=owner.email,
                encrypted_access_token=cipher.encrypt("gho_route_tok"),
            )
        )
        proj = Project(
            created_by=owner.id,
            name=f"WHR {tag}",
            github_repo_url="https://github.com/alice/demo",
            default_branch="main",
            last_synced_commit_sha="base000",
            encrypted_webhook_secret=cipher.encrypt(raw_secret) if with_secret else None,
        )
        db.add(proj)
        await db.flush()
        db.add_all(
            [
                ProjectCollaborator(project_id=proj.id, user_id=owner.id, role="owner"),
                ProjectCollaborator(project_id=proj.id, user_id=editor.id, role="editor"),
            ]
        )
        doc = Document(project_id=proj.id, title="Imports", slug="imports")
        db.add(doc)
        await db.flush()
        sec = DocSection(
            document_id=doc.id,
            project_id=proj.id,
            heading="Upload Limits",
            position=100,
            content="MAX_IMPORT_FILE_BYTES limits Markdown upload size.",
            version=1,
            sync_mode="auto",
        )
        db.add(sec)
        await db.flush()
        ct = f"Document: Imports | Section: Upload Limits\n\n{sec.content}"
        db.add(
            SectionChunk(
                section_id=sec.id,
                project_id=proj.id,
                chunk_index=0,
                chunk_text=ct,
                embedding=(await emb.embed_documents([ct]))[0],
                model_name="gemini-embedding-001",
            )
        )
        tokens["owner"] = await create_session(db, owner.id)
        tokens["editor"] = await create_session(db, editor.id)
        tokens["stranger"] = await create_session(db, stranger.id)
        await db.commit()
        return proj.id, owner.id, sec.id, raw_secret, user_ids, tokens


def _push_bytes(
    *,
    ref: str = "refs/heads/main",
    before: str = "base000",
    after: str = "head111",
    deleted: bool = False,
    forced: bool = False,
    repo_url: str = "https://github.com/alice/demo",
) -> bytes:
    payload = {
        "ref": ref,
        "before": before,
        "after": after,
        "deleted": deleted,
        "forced": forced,
        "repository": {"html_url": repo_url},
        "commits": [{"message": "Update MAX_IMPORT_FILE_BYTES"}],
    }
    return json.dumps(payload).encode("utf-8")


async def test_rotate_webhook_secret_rbac_immediate_cutover_and_never_exposed_on_get():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _RouteFakeGitHub())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider()
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider(
        model_name="gemini-embedding-001"
    )
    app.dependency_overrides[get_webhook_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _sid, old_secret, user_ids, tokens = await _seed_wh_route_env(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )

        async with _client(tokens["editor"]) as e:
            assert (await e.post(f"/projects/{proj_id}/webhook-secret")).status_code == 403
        async with _client(tokens["stranger"]) as s:
            assert (await s.post(f"/projects/{proj_id}/webhook-secret")).status_code == 404

        async with _client(tokens["owner"]) as o:
            rot = await o.post(f"/projects/{proj_id}/webhook-secret")
            assert rot.status_code == 200
            new_secret = rot.json()["webhook_secret"]
            assert new_secret and new_secret != old_secret

            proj_get = await o.get(f"/projects/{proj_id}")
            assert new_secret not in proj_get.text
            assert "encrypted_webhook_secret" not in proj_get.json()

        # Immediate cutover: old secret rejected (401), new secret accepted (202)
        body = _push_bytes()
        async with _client(None) as gh:
            bad = await gh.post(
                f"/webhooks/github/{proj_id}",
                content=body,
                headers={
                    "X-GitHub-Event": "push",
                    "X-GitHub-Delivery": "rot-1",
                    "X-Hub-Signature-256": compute_github_signature(old_secret, body),
                },
            )
            assert bad.status_code == 401

            good = await gh.post(
                f"/webhooks/github/{proj_id}",
                content=body,
                headers={
                    "X-GitHub-Event": "push",
                    "X-GitHub-Delivery": "rot-2",
                    "X-Hub-Signature-256": compute_github_signature(new_secret, body),
                },
            )
            assert good.status_code == 202
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_webhook_ingress_returns_uniform_401_without_writing_rows():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_webhook_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _sid, secret, user_ids, _tokens = await _seed_wh_route_env(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8], with_secret=False
        )
        body = _push_bytes()
        async with _client(None) as gh:
            # Unknown project UUID -> 401 (no enumeration)
            r1 = await gh.post(
                f"/webhooks/github/{uuid.uuid4()}",
                content=body,
                headers={
                    "X-GitHub-Event": "push",
                    "X-GitHub-Delivery": "u-1",
                    "X-Hub-Signature-256": compute_github_signature(secret, body),
                },
            )
            # Project exists but webhook secret unset -> 401
            r2 = await gh.post(
                f"/webhooks/github/{proj_id}",
                content=body,
                headers={
                    "X-GitHub-Event": "push",
                    "X-GitHub-Delivery": "u-2",
                    "X-Hub-Signature-256": compute_github_signature(secret, body),
                },
            )
            assert r1.status_code == 401
            assert r2.status_code == 401

        async with SessionFactory() as db:
            cnt = (await db.execute(select(func.count()).select_from(GithubWebhookEvent))).scalar_one()
            assert cnt == 0
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_webhook_ingress_rejects_oversized_body_413_and_handles_ping_non_default_delete_and_repo_mismatch():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_webhook_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _sid, secret, user_ids, _tokens = await _seed_wh_route_env(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )
        async with _client(None) as gh:
            # Oversized raw body -> 413
            huge = b"a" * (MAX_WEBHOOK_BODY_BYTES + 1)
            assert (
                await gh.post(
                    f"/webhooks/github/{proj_id}",
                    content=huge,
                    headers={"X-GitHub-Event": "push", "X-GitHub-Delivery": "big-1"},
                )
            ).status_code == 413

            # ping -> 200
            ping_body = b'{"zen":"keep it simple"}'
            assert (
                await gh.post(
                    f"/webhooks/github/{proj_id}",
                    content=ping_body,
                    headers={
                        "X-GitHub-Event": "ping",
                        "X-GitHub-Delivery": "ping-1",
                        "X-Hub-Signature-256": compute_github_signature(secret, ping_body),
                    },
                )
            ).status_code == 200

            # non-default branch -> 200
            dev_body = _push_bytes(ref="refs/heads/feature/x")
            assert (
                await gh.post(
                    f"/webhooks/github/{proj_id}",
                    content=dev_body,
                    headers={
                        "X-GitHub-Event": "push",
                        "X-GitHub-Delivery": "dev-1",
                        "X-Hub-Signature-256": compute_github_signature(secret, dev_body),
                    },
                )
            ).status_code == 200

            # branch deletion -> 200
            del_body = _push_bytes(after="0" * 40, deleted=True)
            assert (
                await gh.post(
                    f"/webhooks/github/{proj_id}",
                    content=del_body,
                    headers={
                        "X-GitHub-Event": "push",
                        "X-GitHub-Delivery": "del-1",
                        "X-Hub-Signature-256": compute_github_signature(secret, del_body),
                    },
                )
            ).status_code == 200

            # mismatched repository.html_url -> 400
            wrong_repo = _push_bytes(repo_url="https://github.com/other/repo")
            assert (
                await gh.post(
                    f"/webhooks/github/{proj_id}",
                    content=wrong_repo,
                    headers={
                        "X-GitHub-Event": "push",
                        "X-GitHub-Delivery": "mis-1",
                        "X-Hub-Signature-256": compute_github_signature(secret, wrong_repo),
                    },
                )
            ).status_code == 400
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_concurrent_duplicate_webhook_http_deliveries_yield_202_and_200_and_single_charge():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _RouteFakeGitHub())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider()
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider(
        model_name="gemini-embedding-001"
    )
    app.dependency_overrides[get_webhook_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _sid, secret, user_ids, _tokens = await _seed_wh_route_env(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )
        body = _push_bytes()
        sig = compute_github_signature(secret, body)
        barrier = asyncio.Barrier(2)

        async def send() -> int:
            async with _client(None) as gh:
                await barrier.wait()
                resp = await gh.post(
                    f"/webhooks/github/{proj_id}",
                    content=body,
                    headers={
                        "X-GitHub-Event": "push",
                        "X-GitHub-Delivery": "dup-http-1",
                        "X-Hub-Signature-256": sig,
                    },
                )
                return resp.status_code

        statuses = sorted(await asyncio.gather(send(), send()))
        assert statuses == [200, 202]

        async with SessionFactory() as db:
            ev_count = (
                await db.execute(
                    select(func.count())
                    .select_from(GithubWebhookEvent)
                    .where(GithubWebhookEvent.project_id == proj_id)
                )
            ).scalar_one()
            job_count = (
                await db.execute(
                    select(func.count())
                    .select_from(GenerationJob)
                    .where(GenerationJob.project_id == proj_id)
                )
            ).scalar_one()
            assert ev_count == 1
            assert job_count == 1
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_failed_webhook_delivery_can_be_redelivered_with_same_delivery_id():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _RouteFakeGitHub())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider(fail_on_generate=True)
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider(
        model_name="gemini-embedding-001"
    )
    app.dependency_overrides[get_webhook_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, _sid, secret, user_ids, _tokens = await _seed_wh_route_env(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )
        body = _push_bytes()
        headers = {
            "X-GitHub-Event": "push",
            "X-GitHub-Delivery": "redeliv-1",
            "X-Hub-Signature-256": compute_github_signature(secret, body),
        }

        async with _client(None) as gh:
            first = await gh.post(f"/webhooks/github/{proj_id}", content=body, headers=headers)
            assert first.status_code == 202

        async with SessionFactory() as db:
            ev = (
                await db.execute(
                    select(GithubWebhookEvent).where(GithubWebhookEvent.project_id == proj_id)
                )
            ).scalar_one()
            assert ev.status == "failed"

        # Redeliver after upstream recovers -> 202 -> processed
        app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider(
            custom_markdown="Recovered after retry."
        )
        async with _client(None) as gh:
            second = await gh.post(f"/webhooks/github/{proj_id}", content=body, headers=headers)
            assert second.status_code == 202

        async with SessionFactory() as db:
            ev2 = (
                await db.execute(
                    select(GithubWebhookEvent).where(GithubWebhookEvent.project_id == proj_id)
                )
            ).scalar_one()
            assert ev2.status == "processed"
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_closed_loop_webhook_pending_update_approve_and_search():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as s:
            yield s

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _t: _RouteFakeGitHub())
    app.dependency_overrides[get_llm_provider] = lambda: FakeLLMProvider(
        custom_markdown="MAX_IMPORT_FILE_BYTES now enforces a superunique5mb limit."
    )
    app.dependency_overrides[get_embedding_provider] = lambda: FakeEmbeddingProvider(
        model_name="gemini-embedding-001"
    )
    app.dependency_overrides[get_indexing_session_factory] = lambda: SessionFactory
    app.dependency_overrides[get_webhook_session_factory] = lambda: SessionFactory
    try:
        proj_id, _oid, sec_id, secret, user_ids, tokens = await _seed_wh_route_env(
            SessionFactory, cipher, tag=uuid.uuid4().hex[:8]
        )
        body = _push_bytes()
        async with _client(None) as gh:
            wh = await gh.post(
                f"/webhooks/github/{proj_id}",
                content=body,
                headers={
                    "X-GitHub-Event": "push",
                    "X-GitHub-Delivery": "loop-1",
                    "X-Hub-Signature-256": compute_github_signature(secret, body),
                },
            )
            assert wh.status_code == 202

        async with SessionFactory() as db:
            upd = (
                await db.execute(
                    select(PendingUpdate).where(PendingUpdate.section_id == sec_id)
                )
            ).scalar_one()
            upd_id = upd.id

        async with _client(tokens["owner"]) as o:
            app_resp = await o.post(f"/projects/{proj_id}/pending-updates/{upd_id}/approve")
            assert app_resp.status_code == 200
            search_resp = await o.get(f"/projects/{proj_id}/search?q=superunique5mb")
            assert search_resp.status_code == 200
            hits = search_resp.json()
            assert hits and "superunique5mb" in hits[0]["content"]
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()
