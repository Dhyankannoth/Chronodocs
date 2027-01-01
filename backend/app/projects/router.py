import uuid
from collections.abc import Callable

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.dependencies import get_current_user
from app.auth.security import TokenCipher
from app.config import settings
from app.db.models import Document, GenerationJob, Project, User
from app.db.session import get_db
from app.documents.markdown import MAX_IMPORT_FILE_BYTES
from app.documents.router import import_repo_markdown_files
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
    is_trackable_code_path,
)
from app.generation.llm import LLMProvider
from app.generation.pipeline import (
    run_full_generation_job,
    run_post_generation_reindex,
)
from app.generation.styles import analyze_docs_style, extract_style_profile
from app.projects.config import (
    ProjectDocConfig,
    detect_category_overlaps,
    extract_markdown_headings,
    is_default_selected_code_path,
    parse_project_doc_config,
)
from app.projects.dependencies import ProjectAccess, require_project_role
from app.projects.schemas import (
    CollaboratorOut,
    CollaboratorRoleUpdate,
    OwnershipTransferRequest,
    ProjectCreate,
    ProjectDocConfigUpdate,
    ProjectListItem,
    ProjectOut,
    ProjectSetupOut,
    ProjectSetupRequest,
    ProjectUpdate,
    RepoCodeFileOut,
    RepoDocFileOut,
    RepoInspectOut,
    RepoInspectRequest,
)
from app.projects.service import (
    CollaboratorNotFoundError,
    CollaboratorPermissionError,
    DeletionLimitReachedError,
    InvalidRoleChangeError,
    OwnerCannotLeaveError,
    OwnerRoleProtectedError,
    ProjectLimitReachedError,
    ProjectNotFoundError,
    create_project,
    delete_project,
    list_collaborators,
    list_user_projects,
    remove_collaborator,
    transfer_project_ownership,
    update_collaborator_role,
    update_project,
)
from app.rag.dependencies import get_embedding_provider
from app.rag.embeddings import EmbeddingProvider
from app.rag.indexing import reindex_sections_batch
from app.usage.service import InsufficientTokensError, reserve_tokens_for_job

router = APIRouter(prefix="/projects", tags=["projects"])


def _to_project_out(access_or_project, role: str, collaborator_count: int) -> ProjectOut:
    return ProjectOut(
        id=access_or_project.id,
        created_by=access_or_project.created_by,
        name=access_or_project.name,
        github_repo_url=access_or_project.github_repo_url,
        default_branch=access_or_project.default_branch,
        last_synced_commit_sha=access_or_project.last_synced_commit_sha,
        created_at=access_or_project.created_at,
        role=role,
        collaborator_count=collaborator_count,
        doc_config=parse_project_doc_config(getattr(access_or_project, "doc_config", None)),
    )


@router.get("", response_model=list[ProjectListItem])
async def get_projects(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ProjectListItem]:
    return await list_user_projects(db, current_user.id)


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


MAX_INSPECT_HEADING_FILES = 10
MAX_INSPECT_HEADING_BLOB_BYTES = 64 * 1024


@router.post("/inspect-repo", response_model=RepoInspectOut)
async def post_inspect_repo(
    payload: RepoInspectRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
    github_client_factory: Callable[[str], GitHubClientProtocol] = Depends(get_github_client_factory),
    verifier=Depends(get_repo_ownership_verifier),
) -> RepoInspectOut:
    try:
        verified = await verifier(
            db,
            owner_user_id=current_user.id,
            repo_url=payload.github_repo_url,
            cipher=cipher,
            github_client_factory=github_client_factory,
        )
        target_branch = payload.default_branch or verified.default_branch
        gh_client = github_client_factory(verified.access_token)
        if hasattr(gh_client, "fetch_repo_inspection_trees"):
            inspected = await gh_client.fetch_repo_inspection_trees(
                verified.repo_ref.owner,
                verified.repo_ref.repo,
                target_branch,
            )
            commit_sha = inspected.commit_sha
            doc_entries = inspected.doc_entries
            code_entries = inspected.code_entries
            truncated = inspected.truncated
        else:
            doc_tree = await gh_client.fetch_repo_doc_tree(
                verified.repo_ref.owner,
                verified.repo_ref.repo,
                target_branch,
            )
            pinned_tree = await gh_client.fetch_pinned_tree(
                verified.repo_ref.owner,
                verified.repo_ref.repo,
                target_branch,
            )
            commit_sha = doc_tree.commit_sha
            doc_entries = doc_tree.entries
            code_entries = sorted(
                [e for e in pinned_tree.entries if is_trackable_code_path(e.path, size=e.size)],
                key=lambda e: e.path,
            )
            truncated = doc_tree.truncated or pinned_tree.truncated
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except GitHubError as exc:
        _raise_for_github_error(exc)

    doc_files: list[RepoDocFileOut] = []
    overlap_inputs: list[tuple[str, list[str]]] = []
    peeked_count = 0
    for entry in doc_entries:
        headings: list[str] = []
        if (
            peeked_count < MAX_INSPECT_HEADING_FILES
            and entry.size <= MAX_INSPECT_HEADING_BLOB_BYTES
        ):
            peeked_count += 1
            try:
                raw_md = await gh_client.fetch_blob_text(
                    verified.repo_ref.owner,
                    verified.repo_ref.repo,
                    entry.sha,
                    max_bytes=MAX_INSPECT_HEADING_BLOB_BYTES,
                )
                headings = extract_markdown_headings(raw_md)
            except (GitHubError, KeyError):
                headings = []
        doc_files.append(RepoDocFileOut(path=entry.path, size=entry.size, headings=headings))
        overlap_inputs.append((entry.path, headings))

    code_tree = [
        RepoCodeFileOut(
            path=entry.path,
            size=entry.size,
            default_selected=is_default_selected_code_path(entry.path),
        )
        for entry in sorted(code_entries, key=lambda e: e.path)
    ]
    category_overlaps = detect_category_overlaps(overlap_inputs)

    return RepoInspectOut(
        repo_url=payload.github_repo_url,
        default_branch=target_branch,
        commit_sha=commit_sha,
        has_existing_docs=len(doc_files) > 0,
        doc_files=doc_files,
        total_doc_files=len(doc_files),
        code_tree=code_tree,
        total_code_files=len(code_tree),
        truncated=truncated,
        category_overlaps=category_overlaps,
    )


@router.post("", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
async def post_project(
    payload: ProjectCreate,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
    github_client_factory: Callable[[str], GitHubClientProtocol] = Depends(get_github_client_factory),
    verifier=Depends(get_repo_ownership_verifier),
) -> ProjectOut:
    if payload.github_repo_url is not None:
        try:
            await verifier(
                db,
                owner_user_id=current_user.id,
                repo_url=payload.github_repo_url,
                cipher=cipher,
                github_client_factory=github_client_factory,
            )
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        except GitHubError as exc:
            _raise_for_github_error(exc)
    try:
        project = await create_project(db, current_user, payload)
        await db.commit()
    except ProjectLimitReachedError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return _to_project_out(project, role="owner", collaborator_count=1)


@router.get("/{project_id}", response_model=ProjectOut)
async def get_project(
    access: ProjectAccess = Depends(require_project_role("viewer")),
) -> ProjectOut:
    return _to_project_out(
        access.project,
        role=access.role,
        collaborator_count=access.collaborator_count,
    )


@router.post("/{project_id}/setup", response_model=ProjectSetupOut)
async def post_project_setup(
    payload: ProjectSetupRequest,
    response: Response,
    background_tasks: BackgroundTasks,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
    github_client_factory: Callable[[str], GitHubClientProtocol] = Depends(get_github_client_factory),
    verifier=Depends(get_repo_ownership_verifier),
    llm_provider: LLMProvider = Depends(get_llm_provider),
    embedding_provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_generation_session_factory),
) -> ProjectSetupOut:
    project = access.project
    if not project.github_repo_url:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Project does not have a GitHub repository URL attached",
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
        branch = project.default_branch or verified.default_branch
        gh_client = github_client_factory(verified.access_token)
        doc_tree = await gh_client.fetch_repo_doc_tree(
            verified.repo_ref.owner,
            verified.repo_ref.repo,
            branch,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except GitHubError as exc:
        _raise_for_github_error(exc)

    fetched_raw_docs: list[tuple[str, bytes]] = []
    fetched_text_docs: list[tuple[str, str]] = []
    for entry in doc_tree.entries:
        try:
            text_content = await gh_client.fetch_blob_text(
                verified.repo_ref.owner,
                verified.repo_ref.repo,
                entry.sha,
                max_bytes=MAX_IMPORT_FILE_BYTES,
            )
            fetched_raw_docs.append((entry.path, text_content.encode("utf-8")))
            fetched_text_docs.append((entry.path, text_content))
        except GitHubUpstreamError:
            continue

    style_profile = ""
    expected_style_metrics = None
    if fetched_text_docs:
        style_profile = extract_style_profile(
            fetched_text_docs,
            custom_notes=payload.custom_style_notes,
        )
        expected_style_metrics = analyze_docs_style(fetched_text_docs)

    effective_style_mode = payload.style_mode
    if effective_style_mode == "match_existing" and not style_profile:
        effective_style_mode = "standard"

    compiled_config = ProjectDocConfig(
        setup_completed=True,
        tracked_paths=payload.tracked_paths,
        excluded_paths=payload.excluded_paths,
        doc_categories=payload.doc_categories,
        custom_instructions=payload.custom_instructions,
        style_mode=effective_style_mode,
        style_standard=payload.style_standard,
        custom_style_notes=payload.custom_style_notes,
        style_profile=style_profile,
        existing_doc_paths=[p for p, _ in fetched_raw_docs],
    )

    should_generate = bool(
        payload.generate_docs
        and (
            bool(payload.doc_categories)
            or bool(payload.custom_instructions.strip())
            or len(fetched_raw_docs) == 0
        )
    )

    imported_bundles = []
    job_id: uuid.UUID | None = None
    reserved_tokens = 0
    cap = settings.full_gen_max_token_cap

    try:
        await db.execute(
            select(Project.id).where(Project.id == project.id).with_for_update()
        )
        existing_doc_count = int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(Document)
                    .where(Document.project_id == project.id)
                )
            ).scalar_one()
        )
        if existing_doc_count == 0 and fetched_raw_docs:
            imported_bundles = await import_repo_markdown_files(
                db,
                project=project,
                author_id=access.user.id,
                fetched_files=fetched_raw_docs,
                commit_sha=doc_tree.commit_sha,
            )

        project.doc_config = compiled_config.model_dump(mode="json")

        if should_generate:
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
            reserved_tokens = cap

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

    if should_generate and job_id is not None:
        gh_bg_client = github_client_factory(verified.access_token)
        background_tasks.add_task(
            run_full_generation_job,
            session_factory,
            job_id=job_id,
            project_id=project.id,
            actor_id=access.user.id,
            repo_url=project.github_repo_url,
            branch=branch,
            expected_owner_id=verified.github_user_id,
            github_client=gh_bg_client,
            llm_provider=llm_provider,
            embedding_provider=embedding_provider,
            max_token_cap=cap,
            max_chars_per_doc=settings.llm_max_chars_per_doc,
            inter_doc_delay_seconds=settings.llm_doc_pacing_seconds,
            pacing_threshold=settings.llm_doc_pacing_threshold,
            run_reindex=False,
            doc_config=compiled_config,
            expected_style_metrics=expected_style_metrics,
            additive=True,
        )
        background_tasks.add_task(
            run_post_generation_reindex,
            session_factory,
            job_id=job_id,
            project_id=project.id,
            embedding_provider=embedding_provider,
        )
        response.status_code = status.HTTP_202_ACCEPTED
        response.headers["Location"] = f"/projects/{project.id}/jobs/{job_id}"
        return ProjectSetupOut(
            status="queued",
            imported_count=len(imported_bundles),
            job_id=job_id,
            reserved_tokens=reserved_tokens,
            doc_config=compiled_config,
        )

    targets = [
        (sec.id, project.id, sec.version)
        for doc_out in imported_bundles
        for sec in doc_out.sections
    ]
    if targets:
        background_tasks.add_task(
            reindex_sections_batch,
            session_factory,
            targets=targets,
            provider=embedding_provider,
        )

    response.status_code = status.HTTP_200_OK
    return ProjectSetupOut(
        status="completed",
        imported_count=len(imported_bundles),
        job_id=None,
        reserved_tokens=0,
        doc_config=compiled_config,
    )


@router.patch("/{project_id}/doc-config", response_model=ProjectDocConfig)
async def patch_project_doc_config(
    payload: ProjectDocConfigUpdate,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
) -> ProjectDocConfig:
    current = parse_project_doc_config(access.project.doc_config)
    merged = current.model_dump()
    for field_name in payload.model_fields_set:
        value = getattr(payload, field_name)
        if value is not None:
            merged[field_name] = value
    updated = ProjectDocConfig.model_validate(merged)
    access.project.doc_config = updated.model_dump(mode="json")
    await db.commit()
    return updated


@router.patch("/{project_id}", response_model=ProjectOut)
async def patch_project(
    payload: ProjectUpdate,
    access: ProjectAccess = Depends(require_project_role("owner")),
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
    github_client_factory: Callable[[str], GitHubClientProtocol] = Depends(get_github_client_factory),
    verifier=Depends(get_repo_ownership_verifier),
) -> ProjectOut:
    repo_changing = (
        "github_repo_url" in payload.model_fields_set
        and payload.github_repo_url != access.project.github_repo_url
    )
    if repo_changing:
        await db.execute(
            select(Project.id).where(Project.id == access.project.id).with_for_update()
        )
        doc_count = int(
            (
                await db.execute(
                    select(func.count())
                    .select_from(Document)
                    .where(Document.project_id == access.project.id)
                )
            ).scalar_one()
        )
        if doc_count > 0:
            await db.rollback()
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Cannot attach or change the GitHub repository once a project already has documents.",
            )
        if payload.github_repo_url is not None:
            try:
                await verifier(
                    db,
                    owner_user_id=access.user.id,
                    repo_url=payload.github_repo_url,
                    cipher=cipher,
                    github_client_factory=github_client_factory,
                )
            except ValueError as exc:
                await db.rollback()
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
            except GitHubError as exc:
                await db.rollback()
                _raise_for_github_error(exc)
    project = await update_project(db, access.project, payload)
    await db.commit()
    return _to_project_out(
        project,
        role=access.role,
        collaborator_count=access.collaborator_count,
    )


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_project(
    access: ProjectAccess = Depends(require_project_role("owner")),
    db: AsyncSession = Depends(get_db),
) -> Response:
    try:
        await delete_project(db, access.user, access.project)
        await db.commit()
    except ProjectNotFoundError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except DeletionLimitReachedError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
        ) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{project_id}/collaborators", response_model=list[CollaboratorOut])
async def get_project_collaborators(
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> list[CollaboratorOut]:
    return await list_collaborators(db, access.project.id)


@router.patch(
    "/{project_id}/collaborators/{user_id}",
    response_model=CollaboratorOut,
)
async def patch_project_collaborator(
    user_id: uuid.UUID,
    payload: CollaboratorRoleUpdate,
    access: ProjectAccess = Depends(require_project_role("owner")),
    db: AsyncSession = Depends(get_db),
) -> CollaboratorOut:
    try:
        updated = await update_collaborator_role(
            db, access.project.id, user_id, payload.role
        )
        await db.commit()
    except CollaboratorNotFoundError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except (OwnerRoleProtectedError, InvalidRoleChangeError) as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    return updated


@router.delete(
    "/{project_id}/collaborators/{user_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def delete_project_collaborator(
    user_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> Response:
    try:
        await remove_collaborator(
            db,
            access.project.id,
            actor=access.user,
            actor_role=access.role,
            target_user_id=user_id,
        )
        await db.commit()
    except CollaboratorPermissionError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except CollaboratorNotFoundError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except OwnerCannotLeaveError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{project_id}/transfer-ownership",
    response_model=CollaboratorOut,
)
async def post_transfer_ownership(
    payload: OwnershipTransferRequest,
    access: ProjectAccess = Depends(require_project_role("owner")),
    db: AsyncSession = Depends(get_db),
) -> CollaboratorOut:
    try:
        promoted = await transfer_project_ownership(
            db,
            access.project.id,
            current_owner=access.user,
            new_owner_id=payload.new_owner_id,
        )
        await db.commit()
    except CollaboratorNotFoundError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except InvalidRoleChangeError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    except CollaboratorPermissionError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    return promoted
