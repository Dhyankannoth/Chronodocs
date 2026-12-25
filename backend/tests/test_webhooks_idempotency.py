import asyncio
import uuid

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    GithubWebhookEvent,
    Project,
    ProjectCollaborator,
    SectionChunk,
    User,
)
from app.rag.diff_query import DiffQueryResult, find_affected_auto_sections
from app.rag.embeddings import FakeEmbeddingProvider
from app.rag.retrieval import search_sections
from app.webhooks.service import claim_webhook_delivery, mark_webhook_event_status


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


async def _seed_project(session_factory, tag: str) -> tuple[uuid.UUID, uuid.UUID]:
    user_id = uuid.uuid4()
    async with session_factory() as db:
        user = User(email=f"wh_idem_{tag}_{user_id.hex[:6]}@test.chronodoc.local", name="WH")
        db.add(user)
        await db.flush()
        proj = Project(created_by=user.id, name=f"WH {tag}")
        db.add(proj)
        await db.flush()
        db.add(ProjectCollaborator(project_id=proj.id, user_id=user.id, role="owner"))
        await db.commit()
        return user.id, proj.id


async def test_claim_webhook_delivery_skips_processing_processed_skipped_and_reclaims_failed():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        uid, pid = await _seed_project(SessionFactory, "claim")
        user_ids.append(uid)

        async with SessionFactory() as db:
            ev_id = await claim_webhook_delivery(
                db, project_id=pid, delivery_id="deliv-1", commit_sha="sha1"
            )
            await db.commit()
            assert ev_id is not None

        # Duplicate while 'processing' -> skipped (None)
        async with SessionFactory() as db:
            assert (
                await claim_webhook_delivery(
                    db, project_id=pid, delivery_id="deliv-1", commit_sha="sha1"
                )
                is None
            )

        # Mark 'processed' -> still skipped
        async with SessionFactory() as db:
            await mark_webhook_event_status(db, event_id=ev_id, status="processed")
            await db.commit()
        async with SessionFactory() as db:
            assert (
                await claim_webhook_delivery(
                    db, project_id=pid, delivery_id="deliv-1", commit_sha="sha1"
                )
                is None
            )

        # Mark 'skipped' -> still skipped
        async with SessionFactory() as db:
            await mark_webhook_event_status(db, event_id=ev_id, status="skipped")
            await db.commit()
        async with SessionFactory() as db:
            assert (
                await claim_webhook_delivery(
                    db, project_id=pid, delivery_id="deliv-1", commit_sha="sha1"
                )
                is None
            )

        # Mark 'failed' -> reclaimable, clearing old error_message and processed_at
        async with SessionFactory() as db:
            await mark_webhook_event_status(
                db, event_id=ev_id, status="failed", error_message="temp 503"
            )
            await db.commit()
        async with SessionFactory() as db:
            reclaimed_id = await claim_webhook_delivery(
                db, project_id=pid, delivery_id="deliv-1", commit_sha="sha1"
            )
            await db.commit()
            assert reclaimed_id == ev_id

        async with SessionFactory() as db:
            row = await db.get(GithubWebhookEvent, ev_id)
            assert row is not None
            assert row.status == "processing"
            assert row.error_message is None
            assert row.processed_at is None
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_concurrent_duplicate_deliveries_yield_single_claim_winner():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        uid, pid = await _seed_project(SessionFactory, "race")
        user_ids.append(uid)
        barrier = asyncio.Barrier(2)

        async def worker() -> uuid.UUID | None:
            async with SessionFactory() as db:
                await barrier.wait()
                claimed = await claim_webhook_delivery(
                    db, project_id=pid, delivery_id="same-deliv", commit_sha="sha2"
                )
                await db.commit()
                return claimed

        results = await asyncio.gather(worker(), worker())
        winners = [r for r in results if r is not None]
        assert len(winners) == 1

        async with SessionFactory() as db:
            count = (
                await db.execute(
                    select(func.count())
                    .select_from(GithubWebhookEvent)
                    .where(GithubWebhookEvent.project_id == pid)
                )
            ).scalar_one()
            assert count == 1
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_same_delivery_id_is_isolated_across_different_projects():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        ua, pa = await _seed_project(SessionFactory, "isoa")
        ub, pb = await _seed_project(SessionFactory, "isob")
        user_ids.extend([ua, ub])

        async with SessionFactory() as db:
            a_id = await claim_webhook_delivery(
                db, project_id=pa, delivery_id="shared-id", commit_sha="shaA"
            )
            b_id = await claim_webhook_delivery(
                db, project_id=pb, delivery_id="shared-id", commit_sha="shaB"
            )
            await db.commit()
            assert a_id is not None and b_id is not None and a_id != b_id
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_search_sections_min_cosine_similarity_blocks_unrelated_commits_on_small_project(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("wh_floor@example.com")
    proj = await make_project(owner, name="Small Proj")
    provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")

    doc = Document(project_id=proj.id, title="Auth", slug="auth")
    db_session.add(doc)
    await db_session.flush()
    for idx, text_val in enumerate(
        [
            "OAuth2 login uses PKCE and state cookies.",
            "Session tokens are hashed with SHA-256 in Postgres.",
            "Logout deletes the session row immediately.",
        ]
    ):
        sec = DocSection(
            document_id=doc.id,
            project_id=proj.id,
            heading=f"Auth {idx}",
            position=(idx + 1) * 100,
            content=text_val,
        )
        db_session.add(sec)
        await db_session.flush()
        ct = f"Document: Auth | Section: Auth {idx}\n\n{text_val}"
        db_session.add(
            SectionChunk(
                section_id=sec.id,
                project_id=proj.id,
                chunk_index=0,
                chunk_text=ct,
                embedding=(await provider.embed_documents([ct]))[0],
                model_name="gemini-embedding-001",
            )
        )
    await db_session.commit()

    unrelated = "xylophone submarine volcano recipe"
    # Without cosine floor, small-project HNSW + RRF still returns hits
    unfiltered = await search_sections(db_session, proj.id, unrelated, provider=provider, limit=3)
    assert len(unfiltered) > 0

    # With cosine similarity floor, unrelated query returns []
    filtered = await search_sections(
        db_session,
        proj.id,
        unrelated,
        provider=provider,
        limit=3,
        min_cosine_similarity=0.35,
    )
    assert filtered == []


async def test_find_affected_auto_sections_excludes_manual_and_skips_empty_diff(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("wh_match@example.com")
    proj = await make_project(owner, name="Match Proj")

    class _CountingFake(FakeEmbeddingProvider):
        def __init__(self) -> None:
            super().__init__(model_name="gemini-embedding-001")
            self.query_calls = 0

        async def embed_query(self, query: str) -> list[float]:
            self.query_calls += 1
            return await super().embed_query(query)

    provider = _CountingFake()
    doc = Document(project_id=proj.id, title="Docs", slug="docs")
    db_session.add(doc)
    await db_session.flush()

    sec_auto = DocSection(
        document_id=doc.id,
        project_id=proj.id,
        heading="Uploads",
        position=100,
        content="MAX_IMPORT_FILE_BYTES limits Markdown upload size.",
        sync_mode="auto",
    )
    sec_manual = DocSection(
        document_id=doc.id,
        project_id=proj.id,
        heading="Manual Uploads",
        position=200,
        content="MAX_IMPORT_FILE_BYTES limits Markdown upload size.",
        sync_mode="manual",
    )
    db_session.add_all([sec_auto, sec_manual])
    await db_session.flush()
    for sec in (sec_auto, sec_manual):
        ct = f"Document: Docs | Section: {sec.heading}\n\n{sec.content}"
        db_session.add(
            SectionChunk(
                section_id=sec.id,
                project_id=proj.id,
                chunk_index=0,
                chunk_text=ct,
                embedding=(await provider.embed_documents([ct]))[0],
                model_name="gemini-embedding-001",
            )
        )
    await db_session.commit()

    # Empty diff makes 0 embed_query calls
    empty_hits = await find_affected_auto_sections(
        db_session,
        proj.id,
        DiffQueryResult(query_text="", changed_paths=[], diff_context=""),
        provider=provider,
    )
    assert empty_hits == []
    assert provider.query_calls == 0

    # Real diff matches ONLY sync_mode='auto'
    hits = await find_affected_auto_sections(
        db_session,
        proj.id,
        DiffQueryResult(
            query_text="MAX_IMPORT_FILE_BYTES Markdown upload size",
            changed_paths=["backend/app/documents/markdown.py"],
            diff_context="+MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024",
        ),
        provider=provider,
        max_sections=5,
    )
    assert [h.section_id for h in hits] == [sec_auto.id]
    assert provider.query_calls == 1
