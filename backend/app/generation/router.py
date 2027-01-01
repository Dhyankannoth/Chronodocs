import uuid
from collections.abc import Callable

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.security import TokenCipher
from app.config import settings
from app.db.models import DocSection, Document, GenerationJob, PendingUpdate, Project
from app.db.session import get_db
from app.documents.markdown import sanitize_markdown
from app.documents.schemas import PendingUpdateOut
from app.documents.service import get_pending_update_out
from app.generation.dependencies import (
    get_generation_session_factory,
    get_github_client_factory,
    get_llm_provider,
    get_repo_ownership_verifier,
    get_token_cipher,
)
from app.generation.github import (
    GitHubClientProtocol,
    GitHubEmptyRepoError,
    GitHubError,
    GitHubNotLinkedError,
    GitHubOwnershipError,
    GitHubRateLimitError,
    GitHubUpstreamError,
    get_project_owner_id,
)
from app.generation.llm import LLMError, LLMProvider, LLMUsage
from app.generation.pipeline import (
    run_full_generation_job,
    run_post_generation_reindex,
)
from app.generation.schemas import GenerationAcceptedOut, GenerationJobOut
from app.projects.config import parse_project_doc_config
from app.projects.dependencies import ProjectAccess, require_project_role
from app.rag.dependencies import get_embedding_provider
from app.rag.embeddings import EmbeddingProvider
from app.rag.retrieval import search_sections
from app.usage.service import (
    InsufficientTokensError,
    reserve_tokens_for_job,
    settle_direct_tokens,
)

router = APIRouter(prefix="/projects/{project_id}", tags=["generation"])


def _raise_for_github_error(exc: GitHubError) -> None:
    if isinstance(exc, GitHubNotLinkedError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    if isinstance(exc, GitHubOwnershipError):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    if isinstance(exc, GitHubEmptyRepoError):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    if isinstance(exc, GitHubRateLimitError):
        raise HTTPException(status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)) from exc
    raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc


@router.post(
    "/generate",
    response_model=GenerationAcceptedOut,
    status_code=status.HTTP_202_ACCEPTED,
)
async def post_generate_docs(
    response: Response,
    background_tasks: BackgroundTasks,
    additive: bool = False,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
    github_client_factory: Callable[[str], GitHubClientProtocol] = Depends(get_github_client_factory),
    verifier=Depends(get_repo_ownership_verifier),
    llm_provider: LLMProvider = Depends(get_llm_provider),
    embedding_provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_generation_session_factory),
) -> GenerationAcceptedOut:
    project = access.project
    if not project.github_repo_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Project does not have a GitHub repository URL attached",
        )

    existing_docs = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Document)
                .where(Document.project_id == project.id)
            )
        ).scalar_one()
    )
    if existing_docs > 0 and not additive:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Project already has documents. Use section regeneration or webhooks to update existing docs.",
        )

    try:
        owner_id = await get_project_owner_id(db, project.id)
        verified = await verifier(
            db,
            owner_user_id=owner_id,
            repo_url=project.github_repo_url,
            cipher=cipher,
            github_client_factory=github_client_factory,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except GitHubError as exc:
        _raise_for_github_error(exc)

    cap = settings.full_gen_max_token_cap
    try:
        # Serialize single-flight checks per project before placing the hold.
        await db.execute(
            select(Project.id).where(Project.id == project.id).with_for_update()
        )
        doc_count_locked = int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(Document)
                    .where(Document.project_id == project.id)
                )
            ).scalar_one()
        )
        if doc_count_locked > 0 and not additive:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Project already has documents. Use section regeneration or webhooks to update existing docs.",
            )

        active_job = (
            await db.execute(
                select(GenerationJob.id).where(
                    GenerationJob.project_id == project.id,
                    GenerationJob.job_type == "full_gen",
                    GenerationJob.status.in_(("queued", "running")),
                )
            )
        ).scalar_one_or_none()
        if active_job is not None:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A documentation generation job is already queued or running for this project.",
            )

        await reserve_tokens_for_job(
            db,
            user_id=access.user.id,
            project_id=project.id,
            project_name=project.name,
            amount=cap,
            action="full_gen",
            model_name=llm_provider.model_name,
        )
        job = GenerationJob(
            project_id=project.id,
            triggered_by=access.user.id,
            job_type="full_gen",
            status="queued",
            progress_pct=0,
            reserved_tokens=cap,
        )
        db.add(job)
        await db.flush()
        job_id = job.id
        await db.commit()
    except InsufficientTokensError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=str(exc),
        ) from exc
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A documentation generation job is already queued or running for this project.",
        ) from exc

    gh_client = github_client_factory(verified.access_token)
    background_tasks.add_task(
        run_full_generation_job,
        session_factory,
        job_id=job_id,
        project_id=project.id,
        actor_id=access.user.id,
        repo_url=project.github_repo_url,
        branch=project.default_branch or verified.default_branch,
        expected_owner_id=verified.github_user_id,
        github_client=gh_client,
        llm_provider=llm_provider,
        embedding_provider=embedding_provider,
        max_token_cap=cap,
        max_chars_per_doc=settings.llm_max_chars_per_doc,
        inter_doc_delay_seconds=settings.llm_doc_pacing_seconds,
        pacing_threshold=settings.llm_doc_pacing_threshold,
        run_reindex=False,
        doc_config=parse_project_doc_config(project.doc_config) if project.doc_config else None,
        additive=additive,
    )
    background_tasks.add_task(
        run_post_generation_reindex,
        session_factory,
        job_id=job_id,
        project_id=project.id,
        embedding_provider=embedding_provider,
    )

    response.headers["Location"] = f"/projects/{project.id}/jobs/{job_id}"
    return GenerationAcceptedOut(job_id=job_id, status="queued", reserved_tokens=cap)


@router.get("/jobs", response_model=list[GenerationJobOut])
async def get_project_jobs(
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> list[GenerationJobOut]:
    rows = list(
        (
            await db.execute(
                select(GenerationJob)
                .where(GenerationJob.project_id == access.project.id)
                .order_by(GenerationJob.created_at.desc(), GenerationJob.id.desc())
            )
        ).scalars()
    )
    return [GenerationJobOut.model_validate(job) for job in rows]


@router.get("/jobs/{job_id}", response_model=GenerationJobOut)
async def get_project_job_detail(
    job_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> GenerationJobOut:
    job = (
        await db.execute(
            select(GenerationJob).where(
                GenerationJob.id == job_id,
                GenerationJob.project_id == access.project.id,
            )
        )
    ).scalar_one_or_none()
    if job is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Generation job not found",
        )
    return GenerationJobOut.model_validate(job)


@router.post(
    "/sections/{section_id}/regenerate",
    response_model=PendingUpdateOut,
    status_code=status.HTTP_201_CREATED,
)
async def post_regenerate_section(
    section_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
    github_client_factory: Callable[[str], GitHubClientProtocol] = Depends(get_github_client_factory),
    verifier=Depends(get_repo_ownership_verifier),
    llm_provider: LLMProvider = Depends(get_llm_provider),
    embedding_provider: EmbeddingProvider = Depends(get_embedding_provider),
) -> PendingUpdateOut:
    project = access.project
    if not project.github_repo_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Project does not have a GitHub repository URL attached",
        )

    row = (
        await db.execute(
            select(DocSection, Document.title)
            .join(
                Document,
                (Document.id == DocSection.document_id)
                & (Document.project_id == DocSection.project_id),
            )
            .where(
                DocSection.id == section_id,
                DocSection.project_id == project.id,
            )
        )
    ).one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Section not found")
    sec, doc_title = row

    try:
        owner_id = await get_project_owner_id(db, project.id)
        verified = await verifier(
            db,
            owner_user_id=owner_id,
            repo_url=project.github_repo_url,
            cipher=cipher,
            github_client_factory=github_client_factory,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except GitHubError as exc:
        _raise_for_github_error(exc)

    cap = settings.section_regen_max_token_cap
    try:
        await reserve_tokens_for_job(
            db,
            user_id=access.user.id,
            project_id=project.id,
            project_name=project.name,
            amount=cap,
            action="section_regen",
            model_name=llm_provider.model_name,
        )
        await db.commit()
    except InsufficientTokensError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=str(exc),
        ) from exc

    usage = LLMUsage()
    usage_files: list[str] = []
    commit_sha: str | None = None
    settled = False
    try:
        # Gather up to 3 related sibling sections via Part 1 hybrid retrieval.
        query_text = f"{doc_title} {sec.heading}".strip()
        sibling_hits = await search_sections(
            db,
            project.id,
            query_text,
            provider=embedding_provider,
            limit=4,
        )
        siblings = [
            (hit.section_heading, hit.content)
            for hit in sibling_hits
            if hit.section_id != sec.id
        ][:3]

        gh_client = github_client_factory(verified.access_token)
        tree = await gh_client.fetch_pinned_tree(
            verified.repo_ref.owner,
            verified.repo_ref.repo,
            project.default_branch or verified.default_branch,
        )
        commit_sha = tree.commit_sha
        files_payload: dict[str, str] = {}
        for entry in tree.entries[:3]:
            try:
                files_payload[entry.path] = await gh_client.fetch_blob_text(
                    verified.repo_ref.owner, verified.repo_ref.repo, entry.sha
                )
            except GitHubUpstreamError:
                continue
        usage_files = list(files_payload.keys())

        gen_result = await llm_provider.regenerate_section_markdown(
            document_title=doc_title,
            section_heading=sec.heading,
            current_content=sec.content,
            sibling_sections=siblings,
            files=files_payload,
            max_output_tokens=min(2048, cap),
        )
        usage = gen_result.usage
        clean_proposed = sanitize_markdown(gen_result.content)

        pending = PendingUpdate(
            section_id=sec.id,
            base_version=sec.version,
            proposed_content=clean_proposed,
            commit_sha=tree.commit_sha,
            status="pending",
        )
        db.add(pending)
        await db.flush()
        update_id = pending.id

        regen_details = {
            "summary": f'Refreshed section "{sec.heading}" in {doc_title}',
            "commit_sha": commit_sha,
            "items": [
                {
                    "label": f"{doc_title} / {sec.heading}",
                    "kind": "section",
                    "tokens": usage.total_tokens,
                    "files": usage_files,
                }
            ]
            if usage.total_tokens > 0
            else [],
        }
        await settle_direct_tokens(
            db,
            user_id=access.user.id,
            project_id=project.id,
            project_name=project.name,
            reserved_tokens=cap,
            actual_prompt_tokens=usage.prompt_tokens,
            actual_completion_tokens=usage.completion_tokens,
            actual_total_tokens=usage.total_tokens,
            model_name=llm_provider.model_name,
            action="section_regen",
            details=regen_details,
        )
        out = await get_pending_update_out(db, project.id, update_id)
        await db.commit()
        settled = True
        return out
    except GitHubError as exc:
        await db.rollback()
        _raise_for_github_error(exc)
    except LLMError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"LLM regeneration failed: {exc}",
        ) from exc
    finally:
        if not settled:
            try:
                fallback_details = {
                    "summary": f'Section refresh attempt for "{sec.heading}" in {doc_title}',
                    "commit_sha": commit_sha,
                    "items": [
                        {
                            "label": f"{doc_title} / {sec.heading}",
                            "kind": "section",
                            "tokens": usage.total_tokens,
                            "files": usage_files,
                        }
                    ]
                    if usage.total_tokens > 0
                    else [],
                }
                await settle_direct_tokens(
                    db,
                    user_id=access.user.id,
                    project_id=project.id,
                    project_name=project.name,
                    reserved_tokens=cap,
                    actual_prompt_tokens=usage.prompt_tokens,
                    actual_completion_tokens=usage.completion_tokens,
                    actual_total_tokens=usage.total_tokens,
                    model_name=llm_provider.model_name,
                    action="section_regen",
                    details=fallback_details,
                )
                await db.commit()
            except Exception:
                await db.rollback()
