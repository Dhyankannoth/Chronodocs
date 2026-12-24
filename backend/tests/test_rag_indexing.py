import asyncio
import uuid

from sqlalchemy import delete, func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    Project,
    ProjectCollaborator,
    SectionChunk,
    User,
)
from app.rag.embeddings import EmbeddingTransientError, FakeEmbeddingProvider
from app.rag.indexing import reindex_project, reindex_section, reindex_sections_batch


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


class _SpyFakeProvider(FakeEmbeddingProvider):
    def __init__(self, model_name: str = "fake-embedding-1024") -> None:
        super().__init__(model_name=model_name)
        self.embedded_inputs: list[str] = []

    async def embed_documents(self, texts: list[str]) -> list[list[float]]:
        self.embedded_inputs.extend(texts)
        return await super().embed_documents(texts)


class _FailingProvider(FakeEmbeddingProvider):
    async def embed_documents(self, texts: list[str]) -> list[list[float]]:
        raise EmbeddingTransientError("simulated Gemini 503 outage")


async def _seed_doc_section(
    session_factory,
    *,
    tag: str,
    title: str = "Import Docs",
    heading: str = "Limits",
    content: str = "MAX_IMPORT_FILE_BYTES enforces a 2 MB cap per upload.",
    version: int = 1,
):
    user_id = uuid.uuid4()
    async with session_factory() as db:
        user = User(id=user_id, email=f"rag_idx_{tag}_{user_id.hex[:6]}@test.chronodoc.local", name="RAG")
        db.add(user)
        await db.flush()
        proj = Project(created_by=user_id, name=f"Proj {tag}")
        db.add(proj)
        await db.flush()
        db.add(ProjectCollaborator(project_id=proj.id, user_id=user_id, role="owner"))
        doc = Document(project_id=proj.id, title=title, slug=f"doc-{tag}")
        db.add(doc)
        await db.flush()
        sec = DocSection(
            document_id=doc.id,
            project_id=proj.id,
            heading=heading,
            position=100,
            content=content,
            version=version,
        )
        db.add(sec)
        await db.commit()
        return user_id, proj.id, doc.id, sec.id


async def test_reindex_section_persists_chunks_with_model_name_and_auto_chunk_tsv():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    provider = _SpyFakeProvider(model_name="gemini-embedding-001")
    try:
        user_id, proj_id, _doc_id, sec_id = await _seed_doc_section(SessionFactory, tag="persist")
        user_ids.append(user_id)

        result = await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=1,
            provider=provider,
        )
        assert result.status == "indexed"
        assert result.chunks_written == 1
        assert result.chunks_embedded == 1
        assert result.chunks_reused == 0

        async with SessionFactory() as db:
            row = (
                await db.execute(
                    text(
                        """
                        SELECT model_name, vector_dims(embedding) AS dims,
                               chunk_tsv IS NOT NULL AS has_tsv,
                               chunk_tsv @@ to_tsquery('simple', 'max & import & file & bytes') AS tsv_hit
                        FROM section_chunks
                        WHERE section_id = :sid
                        """
                    ),
                    {"sid": sec_id},
                )
            ).one()
            assert row.model_name == "gemini-embedding-001"
            assert row.dims == 1024
            assert row.has_tsv is True
            assert row.tsv_hit is True
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reindex_section_reuses_unchanged_chunk_vectors_without_reembedding():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    provider = _SpyFakeProvider()
    try:
        part1 = "Alpha section background. " * 70
        part2 = "Beta paragraph before edit. " * 70
        user_id, proj_id, _doc_id, sec_id = await _seed_doc_section(
            SessionFactory,
            tag="reuse",
            content=f"{part1}\n\n{part2}",
        )
        user_ids.append(user_id)

        first = await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=1,
            provider=provider,
        )
        assert first.chunks_written >= 2
        assert first.chunks_embedded == first.chunks_written
        assert first.chunks_reused == 0

        # Reindexing identical content embeds 0 chunks
        provider.embedded_inputs.clear()
        second = await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=1,
            provider=provider,
        )
        assert second.status == "indexed"
        assert second.chunks_embedded == 0
        assert second.chunks_reused == first.chunks_written
        assert provider.embedded_inputs == []

        # Editing only part 2 reuses at least chunk 0 and only embeds changed chunk(s)
        async with SessionFactory() as db:
            sec = await db.get(DocSection, sec_id)
            assert sec is not None
            sec.content = f"{part1}\n\n" + ("Beta paragraph AFTER edit! " * 70)
            sec.version = 2
            await db.commit()

        provider.embedded_inputs.clear()
        third = await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=2,
            provider=provider,
        )
        assert third.status == "indexed"
        assert third.chunks_reused >= 1
        assert third.chunks_embedded >= 1
        assert third.chunks_embedded < third.chunks_written
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reindex_section_clears_chunks_when_content_becomes_empty():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    provider = FakeEmbeddingProvider()
    try:
        user_id, proj_id, _doc_id, sec_id = await _seed_doc_section(SessionFactory, tag="clear")
        user_ids.append(user_id)

        await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=1,
            provider=provider,
        )

        async with SessionFactory() as db:
            sec = await db.get(DocSection, sec_id)
            assert sec is not None
            sec.content = "   \n  "
            sec.version = 2
            await db.commit()

        cleared = await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=2,
            provider=provider,
        )
        assert cleared.status == "cleared"
        assert cleared.chunks_written == 0

        async with SessionFactory() as db:
            count = (
                await db.execute(
                    select(func.count())
                    .select_from(SectionChunk)
                    .where(SectionChunk.section_id == sec_id)
                )
            ).scalar_one()
            assert count == 0
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reindex_section_fencing_token_discards_stale_v1_after_v2_commits():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    provider = FakeEmbeddingProvider()
    try:
        user_id, proj_id, _doc_id, sec_id = await _seed_doc_section(
            SessionFactory,
            tag="fence",
            content="Version ONE stale text",
            version=1,
        )
        user_ids.append(user_id)

        v1_embedded = asyncio.Event()
        v2_indexed = asyncio.Event()

        async def hold_v1_before_lock() -> None:
            v1_embedded.set()
            await v2_indexed.wait()

        v1_task = asyncio.create_task(
            reindex_section(
                SessionFactory,
                section_id=sec_id,
                project_id=proj_id,
                expected_version=1,
                provider=provider,
                on_before_lock=hold_v1_before_lock,
            )
        )

        # Wait until v1 finishes reading and embedding, then bump to v2 and index v2
        await v1_embedded.wait()
        async with SessionFactory() as db:
            sec = await db.get(DocSection, sec_id)
            assert sec is not None
            sec.content = "Version TWO winner text"
            sec.version = 2
            await db.commit()

        v2_result = await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=2,
            provider=provider,
        )
        assert v2_result.status == "indexed"
        v2_indexed.set()

        v1_result = await v1_task
        assert v1_result.status == "skipped_stale"

        async with SessionFactory() as db:
            texts = list(
                (
                    await db.execute(
                        select(SectionChunk.chunk_text).where(SectionChunk.section_id == sec_id)
                    )
                ).scalars()
            )
            assert len(texts) == 1
            assert "Version TWO winner text" in texts[0]
            assert "Version ONE stale text" not in texts[0]
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reindex_section_degrades_gracefully_when_provider_fails():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id, _doc_id, sec_id = await _seed_doc_section(SessionFactory, tag="fail")
        user_ids.append(user_id)

        result = await reindex_section(
            SessionFactory,
            section_id=sec_id,
            project_id=proj_id,
            expected_version=1,
            provider=_FailingProvider(),
        )
        assert result.status == "failed"
        assert result.chunks_written == 0

        async with SessionFactory() as db:
            sec = await db.get(DocSection, sec_id)
            assert sec is not None
            assert "MAX_IMPORT_FILE_BYTES" in sec.content
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reindex_project_and_batch_reconcile_missing_and_old_model_sections():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id, doc_id, sec1_id = await _seed_doc_section(
            SessionFactory, tag="proj", heading="Sec 1", content="First section content"
        )
        user_ids.append(user_id)

        async with SessionFactory() as db:
            sec2 = DocSection(
                document_id=doc_id,
                project_id=proj_id,
                heading="Sec 2",
                position=200,
                content="Second section content",
                version=1,
            )
            db.add(sec2)
            await db.flush()
            sec2_id = sec2.id
            await db.commit()

        # Index sec1 under an old model name; leave sec2 unindexed
        old_provider = FakeEmbeddingProvider(model_name="old-model-v0")
        await reindex_section(
            SessionFactory,
            section_id=sec1_id,
            project_id=proj_id,
            expected_version=1,
            provider=old_provider,
        )

        # reindex_project reconciles both sections to the new model
        new_provider = FakeEmbeddingProvider(model_name="gemini-embedding-001")
        results = await reindex_project(
            SessionFactory,
            project_id=proj_id,
            provider=new_provider,
        )
        assert len(results) == 2
        assert all(r.status == "indexed" for r in results)

        async with SessionFactory() as db:
            models = list(
                (
                    await db.execute(
                        select(SectionChunk.model_name).where(SectionChunk.project_id == proj_id)
                    )
                ).scalars()
            )
            assert len(models) == 2
            assert set(models) == {"gemini-embedding-001"}

        # reindex_sections_batch handles multiple targets cleanly
        batch_res = await reindex_sections_batch(
            SessionFactory,
            targets=[(sec1_id, proj_id, 1), (sec2_id, proj_id, 1)],
            provider=new_provider,
        )
        assert len(batch_res) == 2
        assert all(r.status == "indexed" and r.chunks_reused == 1 for r in batch_res)
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()

