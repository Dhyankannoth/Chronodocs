import logging
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import DocSection, Document, SectionChunk
from app.rag.chunking import TextChunk, chunk_section_markdown
from app.rag.embeddings import EmbeddingError, EmbeddingProvider

logger = logging.getLogger(__name__)

IndexStatus = Literal["indexed", "cleared", "skipped_stale", "not_found", "failed"]


@dataclass(slots=True)
class IndexResult:
    section_id: uuid.UUID
    status: IndexStatus
    chunks_written: int = 0
    chunks_embedded: int = 0
    chunks_reused: int = 0
    error: str | None = None


def _to_float_list(embedding: object) -> list[float]:
    return [float(x) for x in embedding]  # type: ignore[union-attr]


async def reindex_section(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    section_id: uuid.UUID,
    project_id: uuid.UUID,
    expected_version: int,
    provider: EmbeddingProvider,
    on_before_lock: Callable[[], Awaitable[None]] | None = None,
) -> IndexResult:
    try:
        # Phase 1: short read session — load live section + existing reusable vectors, then close BEFORE HTTP.
        async with session_factory() as db:
            row = (
                await db.execute(
                    select(DocSection, Document.title)
                    .join(Document, Document.id == DocSection.document_id)
                    .where(
                        DocSection.id == section_id,
                        DocSection.project_id == project_id,
                    )
                )
            ).one_or_none()
            if row is None:
                return IndexResult(section_id=section_id, status="not_found")
            sec, doc_title = row
            if sec.version != expected_version:
                return IndexResult(section_id=section_id, status="skipped_stale")

            chunks = chunk_section_markdown(doc_title, sec.heading, sec.content)
            existing_vectors: dict[str, list[float]] = {}
            if chunks:
                existing_rows = (
                    await db.execute(
                        select(SectionChunk.chunk_text, SectionChunk.embedding).where(
                            SectionChunk.section_id == section_id,
                            SectionChunk.project_id == project_id,
                            SectionChunk.model_name == provider.model_name,
                        )
                    )
                ).all()
                for chunk_text, embedding in existing_rows:
                    if chunk_text not in existing_vectors:
                        existing_vectors[chunk_text] = _to_float_list(embedding)

        # Phase 2: external HTTP calls outside any DB transaction.
        missing_texts: list[str] = []
        seen_missing: set[str] = set()
        reused_count = 0
        embedded_count = 0
        for chunk in chunks:
            if chunk.chunk_text in existing_vectors:
                reused_count += 1
            else:
                embedded_count += 1
                if chunk.chunk_text not in seen_missing:
                    seen_missing.add(chunk.chunk_text)
                    missing_texts.append(chunk.chunk_text)

        new_vectors: dict[str, list[float]] = {}
        if missing_texts:
            try:
                embedded = await provider.embed_documents(missing_texts)
            except EmbeddingError as exc:
                logger.warning(
                    "Embedding failed for section %s (project %s): %s",
                    section_id,
                    project_id,
                    exc,
                )
                return IndexResult(
                    section_id=section_id,
                    status="failed",
                    chunks_written=0,
                    error=str(exc),
                )
            if len(embedded) != len(missing_texts):
                msg = f"Expected {len(missing_texts)} vectors, got {len(embedded)}"
                logger.warning("Embedding count mismatch for section %s: %s", section_id, msg)
                return IndexResult(
                    section_id=section_id,
                    status="failed",
                    chunks_written=0,
                    error=msg,
                )
            new_vectors = dict(zip(missing_texts, embedded))

        if on_before_lock is not None:
            await on_before_lock()

        # Phase 3: short write session — lock row, verify fencing token, atomically swap section_chunks.
        async with session_factory() as db:
            locked_sec = (
                await db.execute(
                    select(DocSection)
                    .where(
                        DocSection.id == section_id,
                        DocSection.project_id == project_id,
                    )
                    .with_for_update()
                )
            ).scalar_one_or_none()
            if locked_sec is None:
                await db.rollback()
                return IndexResult(section_id=section_id, status="not_found")
            if locked_sec.version != expected_version:
                await db.rollback()
                return IndexResult(section_id=section_id, status="skipped_stale")

            await db.execute(
                delete(SectionChunk).where(SectionChunk.section_id == section_id)
            )
            if not chunks:
                await db.commit()
                return IndexResult(
                    section_id=section_id,
                    status="cleared",
                    chunks_written=0,
                    chunks_embedded=0,
                    chunks_reused=0,
                )

            for chunk in chunks:
                vec = existing_vectors.get(chunk.chunk_text) or new_vectors[chunk.chunk_text]
                db.add(
                    SectionChunk(
                        section_id=section_id,
                        project_id=project_id,
                        chunk_index=chunk.chunk_index,
                        chunk_text=chunk.chunk_text,
                        embedding=vec,
                        model_name=provider.model_name,
                    )
                )
            await db.commit()
            return IndexResult(
                section_id=section_id,
                status="indexed",
                chunks_written=len(chunks),
                chunks_embedded=embedded_count,
                chunks_reused=reused_count,
            )
    except Exception as exc:  # pragma: no cover - defensive background-task boundary
        logger.exception(
            "Unexpected error while indexing section %s (project %s)",
            section_id,
            project_id,
        )
        return IndexResult(
            section_id=section_id,
            status="failed",
            chunks_written=0,
            error=str(exc),
        )


@dataclass(slots=True)
class _BatchPlan:
    index: int
    section_id: uuid.UUID
    project_id: uuid.UUID
    expected_version: int
    chunks: list[TextChunk]
    existing_vectors: dict[str, list[float]]
    reused_count: int
    embedded_count: int
    needs_embedding: bool


async def reindex_sections_batch(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    targets: list[tuple[uuid.UUID, uuid.UUID, int]],
    provider: EmbeddingProvider,
) -> list[IndexResult]:
    if not targets:
        return []

    results: list[IndexResult | None] = [None] * len(targets)
    plans: list[_BatchPlan] = []
    target_ids = list({sec_id for sec_id, _proj_id, _ver in targets})
    all_missing_texts: list[str] = []
    seen_missing: set[str] = set()

    try:
        # Phase 1: one short read session for all targets and existing reusable vectors.
        async with session_factory() as db:
            section_rows = (
                await db.execute(
                    select(DocSection, Document.title)
                    .join(Document, Document.id == DocSection.document_id)
                    .where(DocSection.id.in_(target_ids))
                )
            ).all()
            by_key: dict[tuple[uuid.UUID, uuid.UUID], tuple[DocSection, str]] = {
                (sec.id, sec.project_id): (sec, doc_title) for sec, doc_title in section_rows
            }

            existing_rows = (
                await db.execute(
                    select(
                        SectionChunk.section_id,
                        SectionChunk.project_id,
                        SectionChunk.chunk_text,
                        SectionChunk.embedding,
                    ).where(
                        SectionChunk.section_id.in_(target_ids),
                        SectionChunk.model_name == provider.model_name,
                    )
                )
            ).all()
            vectors_by_section: dict[tuple[uuid.UUID, uuid.UUID], dict[str, list[float]]] = {}
            for sec_id, proj_id, chunk_text, embedding in existing_rows:
                bucket = vectors_by_section.setdefault((sec_id, proj_id), {})
                if chunk_text not in bucket:
                    bucket[chunk_text] = _to_float_list(embedding)

        for idx, (sec_id, proj_id, expected_version) in enumerate(targets):
            entry = by_key.get((sec_id, proj_id))
            if entry is None:
                results[idx] = IndexResult(section_id=sec_id, status="not_found")
                continue
            sec, doc_title = entry
            if sec.version != expected_version:
                results[idx] = IndexResult(section_id=sec_id, status="skipped_stale")
                continue

            chunks = chunk_section_markdown(doc_title, sec.heading, sec.content)
            existing_vecs = vectors_by_section.get((sec_id, proj_id), {})
            reused = 0
            embedded_count = 0
            needs_embedding = False
            for chunk in chunks:
                if chunk.chunk_text in existing_vecs:
                    reused += 1
                else:
                    embedded_count += 1
                    needs_embedding = True
                    if chunk.chunk_text not in seen_missing:
                        seen_missing.add(chunk.chunk_text)
                        all_missing_texts.append(chunk.chunk_text)

            plans.append(
                _BatchPlan(
                    index=idx,
                    section_id=sec_id,
                    project_id=proj_id,
                    expected_version=expected_version,
                    chunks=chunks,
                    existing_vectors=existing_vecs,
                    reused_count=reused,
                    embedded_count=embedded_count,
                    needs_embedding=needs_embedding,
                )
            )

        # Phase 2: embed all unique missing chunks in one batched call outside any DB transaction.
        new_vectors: dict[str, list[float]] = {}
        embed_error: str | None = None
        if all_missing_texts:
            try:
                embedded = await provider.embed_documents(all_missing_texts)
                if len(embedded) != len(all_missing_texts):
                    embed_error = (
                        f"Expected {len(all_missing_texts)} vectors, got {len(embedded)}"
                    )
                    logger.warning("Batch embedding count mismatch: %s", embed_error)
                else:
                    new_vectors = dict(zip(all_missing_texts, embedded))
            except EmbeddingError as exc:
                embed_error = str(exc)
                logger.warning("Batch embedding failed: %s", exc)

        # Phase 3: apply each section in deterministic section_id order using short locked transactions.
        for plan in sorted(plans, key=lambda p: (str(p.section_id), p.index)):
            if plan.needs_embedding and embed_error is not None:
                results[plan.index] = IndexResult(
                    section_id=plan.section_id,
                    status="failed",
                    chunks_written=0,
                    error=embed_error,
                )
                continue

            async with session_factory() as db:
                locked_sec = (
                    await db.execute(
                        select(DocSection)
                        .where(
                            DocSection.id == plan.section_id,
                            DocSection.project_id == plan.project_id,
                        )
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                if locked_sec is None:
                    await db.rollback()
                    results[plan.index] = IndexResult(
                        section_id=plan.section_id, status="not_found"
                    )
                    continue
                if locked_sec.version != plan.expected_version:
                    await db.rollback()
                    results[plan.index] = IndexResult(
                        section_id=plan.section_id, status="skipped_stale"
                    )
                    continue

                await db.execute(
                    delete(SectionChunk).where(SectionChunk.section_id == plan.section_id)
                )
                if not plan.chunks:
                    await db.commit()
                    results[plan.index] = IndexResult(
                        section_id=plan.section_id,
                        status="cleared",
                        chunks_written=0,
                        chunks_embedded=0,
                        chunks_reused=0,
                    )
                    continue

                for chunk in plan.chunks:
                    vec = (
                        plan.existing_vectors.get(chunk.chunk_text)
                        or new_vectors[chunk.chunk_text]
                    )
                    db.add(
                        SectionChunk(
                            section_id=plan.section_id,
                            project_id=plan.project_id,
                            chunk_index=chunk.chunk_index,
                            chunk_text=chunk.chunk_text,
                            embedding=vec,
                            model_name=provider.model_name,
                        )
                    )
                await db.commit()
                results[plan.index] = IndexResult(
                    section_id=plan.section_id,
                    status="indexed",
                    chunks_written=len(plan.chunks),
                    chunks_embedded=plan.embedded_count,
                    chunks_reused=plan.reused_count,
                )
    except Exception as exc:  # pragma: no cover - defensive background-task boundary
        logger.exception("Unexpected error during batch reindexing")
        for idx, (sec_id, _proj_id, _ver) in enumerate(targets):
            if results[idx] is None:
                results[idx] = IndexResult(
                    section_id=sec_id,
                    status="failed",
                    chunks_written=0,
                    error=str(exc),
                )

    return [
        res
        if res is not None
        else IndexResult(section_id=targets[idx][0], status="failed", error="No result produced")
        for idx, res in enumerate(results)
    ]


async def reindex_project(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    project_id: uuid.UUID,
    provider: EmbeddingProvider,
) -> list[IndexResult]:
    async with session_factory() as db:
        rows = (
            await db.execute(
                select(DocSection.id, DocSection.project_id, DocSection.version)
                .where(DocSection.project_id == project_id)
                .order_by(DocSection.document_id.asc(), DocSection.position.asc(), DocSection.id.asc())
            )
        ).all()
    targets = [(sec_id, proj_id, version) for sec_id, proj_id, version in rows]
    return await reindex_sections_batch(session_factory, targets=targets, provider=provider)
