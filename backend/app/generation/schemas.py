import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict


class GenerationAcceptedOut(BaseModel):
    job_id: uuid.UUID
    status: str = "queued"
    reserved_tokens: int


class GenerationJobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    project_id: uuid.UUID
    triggered_by: uuid.UUID | None
    job_type: str
    status: str
    progress_pct: int
    reserved_tokens: int
    error_message: str | None
    created_at: datetime
    finished_at: datetime | None
    settled_at: datetime | None
