import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

UsageActionGroup = Literal["full_gen", "section_regen", "webhook_sync"]
UsageItemKind = Literal["plan", "document", "section", "other"]
RecommendationTone = Literal["info", "tip", "warning"]


class UsageBreakdownItemOut(BaseModel):
    label: str
    kind: UsageItemKind = "other"
    tokens: int = 0
    files: list[str] = Field(default_factory=list)


class ProjectUsageOut(BaseModel):
    project_id: uuid.UUID | None
    project_name: str
    is_deleted: bool
    tokens_used: int
    run_count: int


class ActionUsageOut(BaseModel):
    action: UsageActionGroup
    label: str
    tokens_used: int
    run_count: int


class DailyUsagePointOut(BaseModel):
    date: str
    tokens_used: int


class UsageRecommendationOut(BaseModel):
    id: str
    title: str
    description: str
    tone: RecommendationTone = "tip"
    action_label: str | None = None
    action_path: str | None = None


class UsageSummaryOut(BaseModel):
    token_balance: int
    reserved_tokens: int
    total_granted: int
    total_spent: int
    full_gen_cap: int
    section_regen_cap: int
    window_days: int
    by_action: list[ActionUsageOut]
    by_project: list[ProjectUsageOut]
    daily_usage: list[DailyUsagePointOut]
    recommendations: list[UsageRecommendationOut]


class UsageActivityItemOut(BaseModel):
    id: uuid.UUID
    project_id: uuid.UUID | None
    project_name: str
    is_project_deleted: bool
    action: UsageActionGroup
    action_label: str
    summary: str
    tokens_used: int
    prompt_tokens: int
    completion_tokens: int
    model_name: str | None
    commit_sha: str | None
    items: list[UsageBreakdownItemOut] = Field(default_factory=list)
    created_at: datetime


class UsageActivityPageOut(BaseModel):
    items: list[UsageActivityItemOut]
    total: int
    limit: int
    offset: int
    has_more: bool
