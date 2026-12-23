import uuid
from collections.abc import Callable
from dataclasses import dataclass

from fastapi import Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import Project, User
from app.db.session import get_db
from app.projects.schemas import ProjectRole
from app.projects.service import get_project_for_user

_ROLE_RANK: dict[str, int] = {
    "viewer": 1,
    "editor": 2,
    "owner": 3,
}


@dataclass(slots=True)
class ProjectAccess:
    project: Project
    user: User
    role: ProjectRole
    collaborator_count: int


def require_project_role(minimum_role: ProjectRole) -> Callable[..., ProjectAccess]:
    required_rank = _ROLE_RANK[minimum_role]

    async def _guard(
        project_id: uuid.UUID,
        current_user: User = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
    ) -> ProjectAccess:
        ctx = await get_project_for_user(db, project_id, current_user.id)
        if ctx is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Project not found",
            )
        if _ROLE_RANK[ctx.role] < required_rank:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Requires {minimum_role} role",
            )
        return ProjectAccess(
            project=ctx.project,
            user=current_user,
            role=ctx.role,
            collaborator_count=ctx.collaborator_count,
        )

    return _guard
