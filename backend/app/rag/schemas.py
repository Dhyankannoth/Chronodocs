import uuid
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.documents.schemas import SyncMode


class SearchHitOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    section_id: uuid.UUID
    document_id: uuid.UUID
    document_title: str
    document_slug: str
    section_heading: str
    heading_level: int
    content: str
    sync_mode: SyncMode
    version: int
    score: float


class ReindexAcceptedOut(BaseModel):
    status: Literal["accepted"] = "accepted"
    project_id: uuid.UUID
