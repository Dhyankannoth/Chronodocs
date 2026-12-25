import logging
import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import DocSection, Document, SectionChunk
from app.rag.embeddings import EmbeddingProvider, EmbeddingTransientError

logger = logging.getLogger(__name__)

_QUERY_TOKEN_RE = re.compile(r"[A-Za-z0-9_]+")
_MAX_TSQUERY_TERMS = 64


@dataclass(slots=True)
class SearchHit:
    section_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    document_slug: str
    section_heading: str
    heading_level: int
    content: str
    sync_mode: str
    version: int
    score: float


def build_or_tsquery_text(query: str) -> str:
    terms: list[str] = []
    seen: set[str] = set()

    for raw in _QUERY_TOKEN_RE.findall(query):
        parts = [part.lower() for part in raw.split("_") if part]
        if not parts:
            continue
        expr = " <-> ".join(parts) if len(parts) > 1 else parts[0]
        if expr in seen:
            continue
        seen.add(expr)
        terms.append(expr)
        if len(terms) >= _MAX_TSQUERY_TERMS:
            break

    return " | ".join(terms)


def fuse_rrf(
    dense_ids: Sequence[uuid.UUID],
    lexical_ids: Sequence[uuid.UUID],
    *,
    k: int = 60,
) -> list[tuple[uuid.UUID, float]]:
    scores: dict[uuid.UUID, float] = {}
    first_seen: dict[uuid.UUID, int] = {}
    order_counter = 0

    for ranked_list in (dense_ids, lexical_ids):
        seen_in_leg: set[uuid.UUID] = set()
        rank = 0
        for item_id in ranked_list:
            if item_id in seen_in_leg:
                continue
            seen_in_leg.add(item_id)
            rank += 1
            if item_id not in first_seen:
                first_seen[item_id] = order_counter
                order_counter += 1
            scores[item_id] = scores.get(item_id, 0.0) + (1.0 / (k + rank))

    return sorted(
        scores.items(),
        key=lambda pair: (-pair[1], first_seen[pair[0]]),
    )


async def search_sections(
    db: AsyncSession,
    project_id: uuid.UUID,
    query: str,
    *,
    provider: EmbeddingProvider,
    limit: int = 5,
    sync_mode: str | None = None,
    min_score: float = 0.0,
    min_cosine_similarity: float | None = None,
    rrf_k: int = 60,
) -> list[SearchHit]:
    cleaned_query = query.strip()
    if not cleaned_query or limit <= 0:
        return []

    candidate_limit = max(limit * 4, 20)

    dense_section_ids: list[uuid.UUID] = []
    q_vec: list[float] | None = None
    try:
        q_vec = await provider.embed_query(cleaned_query)
    except EmbeddingTransientError as exc:
        logger.warning(
            "Query embedding failed for project %s; degrading to lexical-only search: %s",
            project_id,
            exc,
        )

    if q_vec is not None:
        await db.execute(text("SET LOCAL hnsw.iterative_scan = strict_order"))
        distance_expr = SectionChunk.embedding.cosine_distance(q_vec)
        dense_stmt = (
            select(SectionChunk.section_id, distance_expr.label("distance"))
            .where(
                SectionChunk.project_id == project_id,
                SectionChunk.model_name == provider.model_name,
            )
            .order_by(distance_expr)
            .limit(candidate_limit)
        )
        if sync_mode is not None:
            dense_stmt = dense_stmt.join(
                DocSection,
                (DocSection.id == SectionChunk.section_id)
                & (DocSection.project_id == SectionChunk.project_id),
            ).where(DocSection.sync_mode == sync_mode)

        seen_dense: set[uuid.UUID] = set()
        for sec_id, distance in (await db.execute(dense_stmt)).all():
            if min_cosine_similarity is not None and (1.0 - float(distance)) < min_cosine_similarity:
                continue
            if sec_id not in seen_dense:
                seen_dense.add(sec_id)
                dense_section_ids.append(sec_id)

    lexical_section_ids: list[uuid.UUID] = []
    tsq_text = build_or_tsquery_text(cleaned_query)
    if tsq_text:
        tsq_expr = func.to_tsquery("simple", tsq_text)
        lex_stmt = (
            select(SectionChunk.section_id)
            .where(
                SectionChunk.project_id == project_id,
                SectionChunk.chunk_tsv.op("@@")(tsq_expr),
            )
            .order_by(
                func.ts_rank_cd(SectionChunk.chunk_tsv, tsq_expr).desc(),
                SectionChunk.section_id.asc(),
                SectionChunk.chunk_index.asc(),
            )
            .limit(candidate_limit)
        )
        if sync_mode is not None:
            lex_stmt = lex_stmt.join(
                DocSection,
                (DocSection.id == SectionChunk.section_id)
                & (DocSection.project_id == SectionChunk.project_id),
            ).where(DocSection.sync_mode == sync_mode)

        seen_lex: set[uuid.UUID] = set()
        for sec_id in (await db.execute(lex_stmt)).scalars():
            if sec_id not in seen_lex:
                seen_lex.add(sec_id)
                lexical_section_ids.append(sec_id)

    fused = fuse_rrf(dense_section_ids, lexical_section_ids, k=rrf_k)
    ranked_pairs = [(sec_id, score) for sec_id, score in fused if score >= min_score][:limit]
    if not ranked_pairs:
        return []

    top_ids = [sec_id for sec_id, _score in ranked_pairs]
    hydrate_stmt = (
        select(DocSection, Document.title, Document.slug)
        .join(
            Document,
            (Document.id == DocSection.document_id)
            & (Document.project_id == DocSection.project_id),
        )
        .where(
            DocSection.project_id == project_id,
            DocSection.id.in_(top_ids),
        )
    )
    if sync_mode is not None:
        hydrate_stmt = hydrate_stmt.where(DocSection.sync_mode == sync_mode)

    rows_by_id = {
        sec.id: (sec, doc_title, doc_slug)
        for sec, doc_title, doc_slug in (await db.execute(hydrate_stmt)).all()
    }

    hits: list[SearchHit] = []
    for sec_id, score in ranked_pairs:
        entry = rows_by_id.get(sec_id)
        if entry is None:
            continue
        sec, doc_title, doc_slug = entry
        hits.append(
            SearchHit(
                section_id=sec.id,
                document_id=sec.document_id,
                document_title=doc_title,
                document_slug=doc_slug,
                section_heading=sec.heading,
                heading_level=sec.heading_level,
                content=sec.content,
                sync_mode=sec.sync_mode,
                version=sec.version,
                score=score,
            )
        )
    return hits
