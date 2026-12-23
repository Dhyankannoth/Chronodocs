import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Project,
    ProjectCollaborator,
    ProjectDeletion,
    TokenUsageLog,
    User,
)
from app.projects.schemas import (
    CollaboratorOut,
    ProjectCreate,
    ProjectListItem,
    ProjectRole,
    ProjectUpdate,
)

MAX_ACTIVE_PROJECTS = 2
MAX_DELETIONS_PER_MONTH = 2


class ProjectLimitReachedError(Exception):
    """Raised when a user already belongs to MAX_ACTIVE_PROJECTS projects."""


class DeletionLimitReachedError(Exception):
    """Raised when a user has already used MAX_DELETIONS_PER_MONTH deletions this UTC month."""


class ProjectNotFoundError(Exception):
    """Raised when a project does not exist or is not accessible to the user."""


class CollaboratorNotFoundError(Exception):
    """Raised when the target user is not a member of the project."""


class CollaboratorPermissionError(Exception):
    """Raised when a non-owner tries to modify or remove another collaborator."""


class OwnerRoleProtectedError(Exception):
    """Raised when someone tries to change the owner's role via role PATCH."""


class InvalidRoleChangeError(Exception):
    """Raised when a role update or ownership transfer request is invalid."""


class OwnerCannotLeaveError(Exception):
    """Raised when the project owner tries to leave without deleting or transferring ownership."""


@dataclass(slots=True)
class ProjectMembershipContext:
    project: Project
    role: ProjectRole
    collaborator_count: int


async def lock_user_for_quota(db: AsyncSession, user_id: uuid.UUID) -> None:
    await db.execute(select(User.id).where(User.id == user_id).with_for_update())


async def count_active_projects(db: AsyncSession, user_id: uuid.UUID) -> int:
    stmt = (
        select(func.count())
        .select_from(ProjectCollaborator)
        .where(ProjectCollaborator.user_id == user_id)
    )
    return int((await db.execute(stmt)).scalar_one())


async def create_project(
    db: AsyncSession,
    owner: User,
    payload: ProjectCreate,
) -> Project:
    await lock_user_for_quota(db, owner.id)
    active_count = await count_active_projects(db, owner.id)
    if active_count >= MAX_ACTIVE_PROJECTS:
        raise ProjectLimitReachedError(
            f"You already have {MAX_ACTIVE_PROJECTS} active projects. Leave or delete one first."
        )

    project = Project(
        created_by=owner.id,
        name=payload.name,
        github_repo_url=payload.github_repo_url,
        default_branch=payload.default_branch,
    )
    db.add(project)
    await db.flush()

    db.add(ProjectCollaborator(project_id=project.id, user_id=owner.id, role="owner"))
    await db.flush()
    return project


async def list_user_projects(
    db: AsyncSession,
    user_id: uuid.UUID,
) -> list[ProjectListItem]:
    stmt = (
        select(Project, ProjectCollaborator.role)
        .join(ProjectCollaborator, ProjectCollaborator.project_id == Project.id)
        .where(ProjectCollaborator.user_id == user_id)
        .order_by(Project.created_at.desc())
    )
    rows = (await db.execute(stmt)).all()
    return [
        ProjectListItem(
            id=project.id,
            name=project.name,
            github_repo_url=project.github_repo_url,
            default_branch=project.default_branch,
            last_synced_commit_sha=project.last_synced_commit_sha,
            created_at=project.created_at,
            role=role,
        )
        for project, role in rows
    ]


async def get_project_for_user(
    db: AsyncSession,
    project_id: uuid.UUID,
    user_id: uuid.UUID,
) -> ProjectMembershipContext | None:
    stmt = (
        select(Project, ProjectCollaborator.role)
        .join(ProjectCollaborator, ProjectCollaborator.project_id == Project.id)
        .where(
            Project.id == project_id,
            ProjectCollaborator.user_id == user_id,
        )
    )
    row = (await db.execute(stmt)).one_or_none()
    if row is None:
        return None
    project, role = row
    count_stmt = (
        select(func.count())
        .select_from(ProjectCollaborator)
        .where(ProjectCollaborator.project_id == project_id)
    )
    collab_count = int((await db.execute(count_stmt)).scalar_one())
    return ProjectMembershipContext(
        project=project,
        role=role,
        collaborator_count=collab_count,
    )


async def update_project(
    db: AsyncSession,
    project: Project,
    payload: ProjectUpdate,
) -> Project:
    fields = payload.model_fields_set
    if "name" in fields and payload.name is not None:
        project.name = payload.name
    if "github_repo_url" in fields:
        project.github_repo_url = payload.github_repo_url
    if "default_branch" in fields and payload.default_branch is not None:
        project.default_branch = payload.default_branch
    await db.flush()
    return project


async def delete_project(
    db: AsyncSession,
    owner: User,
    project: Project,
    now: datetime | None = None,
) -> None:
    await lock_user_for_quota(db, owner.id)

    # Re-verify the project still exists after acquiring the user lock so concurrent
    # double-deletes on the same project return 404 on the second request without logging twice.
    locked_project = (
        await db.execute(
            select(Project).where(Project.id == project.id).with_for_update()
        )
    ).scalar_one_or_none()
    if locked_project is None:
        raise ProjectNotFoundError("Project not found")

    ts = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    month_start = datetime(ts.year, ts.month, 1, 0, 0, 0, tzinfo=timezone.utc)

    del_count_stmt = (
        select(func.count())
        .select_from(ProjectDeletion)
        .where(
            ProjectDeletion.user_id == owner.id,
            ProjectDeletion.deleted_at >= month_start,
        )
    )
    deletions_this_month = int((await db.execute(del_count_stmt)).scalar_one())
    if deletions_this_month >= MAX_DELETIONS_PER_MONTH:
        raise DeletionLimitReachedError(
            f"Monthly project deletion limit ({MAX_DELETIONS_PER_MONTH}) reached. Try again next month."
        )

    await db.execute(
        update(TokenUsageLog)
        .where(
            TokenUsageLog.project_id == locked_project.id,
            TokenUsageLog.project_name_snapshot.is_(None),
        )
        .values(project_name_snapshot=locked_project.name)
    )

    db.add(
        ProjectDeletion(
            user_id=owner.id,
            project_name=locked_project.name,
            deleted_at=ts,
        )
    )
    await db.execute(delete(Project).where(Project.id == locked_project.id))
    await db.flush()


async def list_collaborators(
    db: AsyncSession,
    project_id: uuid.UUID,
) -> list[CollaboratorOut]:
    stmt = (
        select(ProjectCollaborator, User)
        .join(User, User.id == ProjectCollaborator.user_id)
        .where(ProjectCollaborator.project_id == project_id)
        .order_by(ProjectCollaborator.joined_at.asc())
    )
    rows = (await db.execute(stmt)).all()
    return [
        CollaboratorOut(
            user_id=user.id,
            email=user.email,
            name=user.name,
            role=collab.role,
            joined_at=collab.joined_at,
        )
        for collab, user in rows
    ]


async def update_collaborator_role(
    db: AsyncSession,
    project_id: uuid.UUID,
    target_user_id: uuid.UUID,
    new_role: str,
) -> CollaboratorOut:
    if new_role not in {"editor", "viewer"}:
        raise InvalidRoleChangeError(
            "Role can only be changed to 'editor' or 'viewer'. Use ownership transfer for 'owner'."
        )

    stmt = (
        select(ProjectCollaborator, User)
        .join(User, User.id == ProjectCollaborator.user_id)
        .where(
            ProjectCollaborator.project_id == project_id,
            ProjectCollaborator.user_id == target_user_id,
        )
        .with_for_update()
    )
    row = (await db.execute(stmt)).one_or_none()
    if row is None:
        raise CollaboratorNotFoundError("Collaborator not found in this project")

    collab, user = row
    if collab.role == "owner":
        raise OwnerRoleProtectedError(
            "Cannot change the owner's role directly. Transfer ownership to another member instead."
        )

    collab.role = new_role
    await db.flush()
    return CollaboratorOut(
        user_id=user.id,
        email=user.email,
        name=user.name,
        role=collab.role,
        joined_at=collab.joined_at,
    )


async def remove_collaborator(
    db: AsyncSession,
    project_id: uuid.UUID,
    actor: User,
    actor_role: str,
    target_user_id: uuid.UUID,
) -> None:
    if actor_role != "owner" and actor.id != target_user_id:
        raise CollaboratorPermissionError(
            "Only the project owner can remove other collaborators."
        )

    stmt = (
        select(ProjectCollaborator)
        .where(
            ProjectCollaborator.project_id == project_id,
            ProjectCollaborator.user_id == target_user_id,
        )
        .with_for_update()
    )
    collab = (await db.execute(stmt)).scalar_one_or_none()
    if collab is None:
        raise CollaboratorNotFoundError("Collaborator not found in this project")

    if collab.role == "owner":
        raise OwnerCannotLeaveError(
            "The project owner cannot leave. Delete the project or transfer ownership to another member in the project first."
        )

    await db.delete(collab)
    await db.flush()


async def transfer_project_ownership(
    db: AsyncSession,
    project_id: uuid.UUID,
    current_owner: User,
    new_owner_id: uuid.UUID,
) -> CollaboratorOut:
    if new_owner_id == current_owner.id:
        raise InvalidRoleChangeError("You are already the owner of this project.")

    owner_stmt = (
        select(ProjectCollaborator)
        .where(
            ProjectCollaborator.project_id == project_id,
            ProjectCollaborator.user_id == current_owner.id,
        )
        .with_for_update()
    )
    owner_collab = (await db.execute(owner_stmt)).scalar_one_or_none()
    if owner_collab is None or owner_collab.role != "owner":
        raise CollaboratorPermissionError("Only the current project owner can transfer ownership.")

    target_stmt = (
        select(ProjectCollaborator, User)
        .join(User, User.id == ProjectCollaborator.user_id)
        .where(
            ProjectCollaborator.project_id == project_id,
            ProjectCollaborator.user_id == new_owner_id,
        )
        .with_for_update()
    )
    target_row = (await db.execute(target_stmt)).one_or_none()
    if target_row is None:
        raise CollaboratorNotFoundError(
            "New owner must already be a member of this project."
        )
    target_collab, target_user = target_row

    # Demote first, flush, then promote so uq_project_collaborators_one_owner is never violated.
    owner_collab.role = "editor"
    await db.flush()
    target_collab.role = "owner"
    await db.flush()

    return CollaboratorOut(
        user_id=target_user.id,
        email=target_user.email,
        name=target_user.name,
        role=target_collab.role,
        joined_at=target_collab.joined_at,
    )
