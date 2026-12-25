import uuid

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.service import create_session
from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    PendingUpdate,
    Project,
    ProjectCollaborator,
    SectionChunk,
    User,
)
from app.db.session import get_db
from app.main import app
from app.rag.dependencies import get_embedding_provider, get_indexing_session_factory
from app.rag.embeddings import EmbeddingTransientError, FakeEmbeddingProvider


class _SpyProvider(FakeEmbeddingProvider):
    def __init__(self) -> None:
        super().__init__(model_name="gemini-embedding-001")
        self.doc_calls = 0

    async def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.doc_calls += 1
        return await super().embed_documents(texts)


class _OutageProvider(FakeEmbeddingProvider):
    def __init__(self) -> None:
        super().__init__(model_name="gemini-embedding-001")

    async def embed_documents(self, texts: list[str]) -> list[list[float]]:
        raise EmbeddingTransientError("embedding provider unavailable")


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


async def _setup_env(SessionFactory, *, with_members: bool = False):
    tag = uuid.uuid4().hex[:8]
    user_ids: list[uuid.UUID] = []
    tokens: dict[str, str] = {}
    async with SessionFactory() as db:
        owner = User(email=f"rag_r_o_{tag}@test.chronodoc.local", name="Owner")
        db.add(owner)
        await db.flush()
        user_ids.append(owner.id)
        proj = Project(created_by=owner.id, name=f"RAG {tag}")
        db.add(proj)
        await db.flush()
        db.add(ProjectCollaborator(project_id=proj.id, user_id=owner.id, role="owner"))
        tokens["owner"] = await create_session(db, owner.id)

        if with_members:
            editor = User(email=f"rag_r_e_{tag}@test.chronodoc.local", name="Editor")
            viewer = User(email=f"rag_r_v_{tag}@test.chronodoc.local", name="Viewer")
            stranger = User(email=f"rag_r_s_{tag}@test.chronodoc.local", name="Stranger")
            db.add_all([editor, viewer, stranger])
            await db.flush()
            user_ids.extend([editor.id, viewer.id, stranger.id])
            db.add(ProjectCollaborator(project_id=proj.id, user_id=editor.id, role="editor"))
            db.add(ProjectCollaborator(project_id=proj.id, user_id=viewer.id, role="viewer"))
            tokens["editor"] = await create_session(db, editor.id)
            tokens["viewer"] = await create_session(db, viewer.id)
            tokens["stranger"] = await create_session(db, stranger.id)

        await db.commit()
        return proj.id, user_ids, tokens


def _make_client(raw_token: str | None = None) -> httpx.AsyncClient:
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    )
    if raw_token:
        client.cookies.set(settings.session_cookie_name, raw_token)
    return client


async def test_search_route_rbac_validation_and_cross_project_idor():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_embedding_provider] = lambda: provider
    app.dependency_overrides[get_indexing_session_factory] = lambda: SessionFactory
    try:
        proj_id, user_ids, tokens = await _setup_env(SessionFactory, with_members=True)

        async with _make_client(None) as anon:
            assert (await anon.get(f"/projects/{proj_id}/search?q=hello")).status_code == 401

        async with _make_client(tokens["stranger"]) as stranger:
            assert (await stranger.get(f"/projects/{proj_id}/search?q=hello")).status_code == 404

        async with _make_client(tokens["viewer"]) as viewer:
            assert (await viewer.get(f"/projects/{proj_id}/search?q=   ")).status_code == 422
            assert (await viewer.get(f"/projects/{proj_id}/search?q=hello&limit=0")).status_code == 422
            ok = await viewer.get(f"/projects/{proj_id}/search?q=hello")
            assert ok.status_code == 200
            assert ok.json() == []
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reindex_route_rbac_and_202_accepted():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_embedding_provider] = lambda: provider
    app.dependency_overrides[get_indexing_session_factory] = lambda: SessionFactory
    try:
        proj_id, user_ids, tokens = await _setup_env(SessionFactory, with_members=True)

        # Insert an unindexed section directly
        async with SessionFactory() as db:
            doc = Document(project_id=proj_id, title="Backfill", slug="backfill")
            db.add(doc)
            await db.flush()
            db.add(
                DocSection(
                    document_id=doc.id,
                    project_id=proj_id,
                    heading="Token Limits",
                    position=100,
                    content="Reindex picks up unindexed sections.",
                )
            )
            await db.commit()

        async with _make_client(tokens["stranger"]) as stranger:
            assert (await stranger.post(f"/projects/{proj_id}/reindex")).status_code == 404

        async with _make_client(tokens["viewer"]) as viewer:
            assert (await viewer.post(f"/projects/{proj_id}/reindex")).status_code == 403

        async with _make_client(tokens["editor"]) as editor:
            resp = await editor.post(f"/projects/{proj_id}/reindex")
            assert resp.status_code == 202

        async with SessionFactory() as db:
            chunk_count = (
                await db.execute(
                    select(func.count())
                    .select_from(SectionChunk)
                    .where(SectionChunk.project_id == proj_id)
                )
            ).scalar_one()
            assert chunk_count == 1
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_markdown_import_triggers_background_indexing_and_is_searchable():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_embedding_provider] = lambda: provider
    app.dependency_overrides[get_indexing_session_factory] = lambda: SessionFactory
    try:
        proj_id, user_ids, tokens = await _setup_env(SessionFactory)
        md_bytes = (
            b"# Uploads\nMAX_IMPORT_FILE_BYTES limits Markdown uploads to 2 MB.\n\n"
            b"## Locking\nOptimistic locking uses expected_version checks.\n"
        )
        async with _make_client(tokens["owner"]) as client:
            imp = await client.post(
                f"/projects/{proj_id}/documents/import",
                files={"files": ("guide.md", md_bytes, "text/markdown")},
            )
            assert imp.status_code == 201

            found = await client.get(f"/projects/{proj_id}/search?q=MAX_IMPORT_FILE_BYTES")
            assert found.status_code == 200
            hits = found.json()
            assert hits
            assert hits[0]["section_heading"] == "Uploads"
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_section_content_patch_reindexes_and_survives_provider_outage_while_metadata_patch_skips():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    spy = _SpyProvider()
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_embedding_provider] = lambda: spy
    app.dependency_overrides[get_indexing_session_factory] = lambda: SessionFactory
    try:
        proj_id, user_ids, tokens = await _setup_env(SessionFactory)
        async with _make_client(tokens["owner"]) as client:
            doc_id = (
                await client.post(
                    f"/projects/{proj_id}/documents",
                    json={"title": "API", "slug": "api"},
                )
            ).json()["id"]
            sec_id = (
                await client.post(
                    f"/projects/{proj_id}/documents/{doc_id}/sections",
                    json={"heading": "Auth", "content": "Initial cookie session docs."},
                )
            ).json()["id"]

            # Metadata-only PATCH must NOT trigger embedding calls
            spy.doc_calls = 0
            meta = await client.patch(
                f"/projects/{proj_id}/sections/{sec_id}",
                json={"sync_mode": "manual"},
            )
            assert meta.status_code == 200
            assert spy.doc_calls == 0

            # Content PATCH updates chunks and is searchable
            edit = await client.patch(
                f"/projects/{proj_id}/sections/{sec_id}",
                json={"content": "Updated webhook signature verification guide.", "expected_version": 1},
            )
            assert edit.status_code == 200
            assert spy.doc_calls >= 1

            hits = (await client.get(f"/projects/{proj_id}/search?q=signature verification")).json()
            assert hits and "webhook signature" in hits[0]["content"]

            # Outage: PATCH still succeeds 200 and saves live text even when Gemini fails
            app.dependency_overrides[get_embedding_provider] = lambda: _OutageProvider()
            outage_edit = await client.patch(
                f"/projects/{proj_id}/sections/{sec_id}",
                json={"content": "Saved during embedding outage.", "expected_version": 2},
            )
            assert outage_edit.status_code == 200
            assert outage_edit.json()["content"] == "Saved during embedding outage."
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_restore_revision_and_approve_pending_update_trigger_reindexing():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    user_ids: list[uuid.UUID] = []

    async def override_db():
        async with SessionFactory() as session:
            yield session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_embedding_provider] = lambda: provider
    app.dependency_overrides[get_indexing_session_factory] = lambda: SessionFactory
    try:
        proj_id, user_ids, tokens = await _setup_env(SessionFactory)
        async with _make_client(tokens["owner"]) as client:
            doc_id = (
                await client.post(
                    f"/projects/{proj_id}/documents",
                    json={"title": "Ops", "slug": "ops"},
                )
            ).json()["id"]
            sec_id = (
                await client.post(
                    f"/projects/{proj_id}/documents/{doc_id}/sections",
                    json={"heading": "Retries", "content": "Original alpha retry guidance."},
                )
            ).json()["id"]
            await client.patch(
                f"/projects/{proj_id}/sections/{sec_id}",
                json={"content": "Replaced beta guidance.", "expected_version": 1},
            )

            # Restore v1 -> chunks reflect restored alpha text
            revs = (await client.get(f"/projects/{proj_id}/sections/{sec_id}/revisions")).json()
            v1_rev_id = revs[-1]["id"]
            restored = await client.post(
                f"/projects/{proj_id}/sections/{sec_id}/revisions/{v1_rev_id}/restore"
            )
            assert restored.status_code == 200
            hits = (await client.get(f"/projects/{proj_id}/search?q=alpha retry")).json()
            assert hits and "Original alpha retry guidance." in hits[0]["content"]

            # Approve pending update -> chunks reflect approved gamma text
            async with SessionFactory() as db:
                upd = PendingUpdate(
                    section_id=uuid.UUID(sec_id),
                    base_version=3,
                    proposed_content="Approved gamma backoff policy.",
                    commit_sha="sha999",
                )
                db.add(upd)
                await db.commit()
                upd_id = upd.id

            approved = await client.post(
                f"/projects/{proj_id}/pending-updates/{upd_id}/approve"
            )
            assert approved.status_code == 200
            hits2 = (await client.get(f"/projects/{proj_id}/search?q=gamma backoff")).json()
            assert hits2 and "Approved gamma backoff policy." in hits2[0]["content"]
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()

