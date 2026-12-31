import uuid
from collections.abc import Callable

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.auth.security import TokenCipher
from app.db.models import Document, Project, User
from app.db.session import get_db
from app.generation.dependencies import (
    get_github_client_factory,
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
    is_trackable_code_path,
)
from app.projects.config import (
    detect_category_overlaps,
    extract_markdown_headings,
    is_default_selected_code_path,
)
from app.projects.dependencies import ProjectAccess, require_project_role
from app.projects.schemas import (
    CollaboratorOut,
    CollaboratorRoleUpdate,
    OwnershipTransferRequest,
    ProjectCreate,
    ProjectListItem,
    ProjectOut,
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
