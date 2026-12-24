from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, Query, status
from pydantic import AfterValidator
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.session import get_db
from app.documents.schemas import SyncMode
from app.projects.dependencies import ProjectAccess, require_project_role
from app.rag.dependencies import get_embedding_provider, get_indexing_session_factory
from app.rag.embeddings import EmbeddingProvider
from app.rag.indexing import reindex_project
from app.rag.retrieval import search_sections
from app.rag.schemas import ReindexAcceptedOut, SearchHitOut

router = APIRouter(prefix="/projects/{project_id}", tags=["rag"])


def _validate_non_blank_query(value: str) -> str:
    stripped = value.strip()
    if not stripped:
        raise ValueError("Search query cannot be blank")
    return stripped


NonBlankQuery = Annotated[str, Query(min_length=1, max_length=500), AfterValidator(_validate_non_blank_query)]


@router.get("/search", response_model=list[SearchHitOut])
async def get_project_search(
    q: NonBlankQuery,
    limit: int = Query(default=5, ge=1, le=20),
    sync_mode: SyncMode | None = Query(default=None),
    min_score: float = Query(default=0.0, ge=0.0),
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
    provider: EmbeddingProvider = Depends(get_embedding_provider),
) -> list[SearchHitOut]:
    hits = await search_sections(
        db,
        access.project.id,
        q,
        provider=provider,
        limit=limit,
        sync_mode=sync_mode,
        min_score=min_score,
    )
    return [SearchHitOut.model_validate(hit) for hit in hits]


@router.post(
    "/reindex",
    response_model=ReindexAcceptedOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def post_project_reindex(
    background_tasks: BackgroundTasks,
    access: ProjectAccess = Depends(require_project_role("editor")),
    provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_indexing_session_factory),
) -> ReindexAcceptedOut:
    background_tasks.add_task(
        reindex_project,
        session_factory,
        project_id=access.project.id,
        provider=provider,
    )
    return ReindexAcceptedOut(project_id=access.project.id)
