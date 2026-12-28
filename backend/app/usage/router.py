import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_current_user
from app.db.models import User
from app.db.session import get_db
from app.usage.schemas import (
    UsageActionGroup,
    UsageActivityPageOut,
    UsageSummaryOut,
)
from app.usage.service import get_usage_summary, list_usage_activity

router = APIRouter(prefix="/usage", tags=["usage"])


@router.get("/summary", response_model=UsageSummaryOut)
async def read_usage_summary(
    days: int = Query(default=14, ge=7, le=90),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UsageSummaryOut:
    return await get_usage_summary(db, current_user, days=days)


@router.get("/activity", response_model=UsageActivityPageOut)
async def read_usage_activity(
    project_id: uuid.UUID | None = Query(default=None),
    action: UsageActionGroup | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UsageActivityPageOut:
    return await list_usage_activity(
        db,
        current_user.id,
        project_id=project_id,
        action=action,
        limit=limit,
        offset=offset,
    )
