import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.documents.markdown import normalize_slug

SyncMode = Literal["auto", "manual"]
RevisionSource = Literal["manual", "auto", "import"]
PendingUpdateStatus = Literal["pending", "approved", "rejected", "superseded"]


class DocumentCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    slug: str | None = Field(default=None, max_length=200)

    @field_validator("title")
    @classmethod
    def _clean_title(cls, v: str) -> str:
        stripped = v.strip()
        if not stripped:
            raise ValueError("Title cannot be blank")
        return stripped

    @field_validator("slug")
    @classmethod
    def _clean_slug(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return normalize_slug(v)

    @model_validator(mode="after")
    def _derive_slug_if_missing(self) -> "DocumentCreate":
        if self.slug is None:
            self.slug = normalize_slug(self.title)
        return self


class DocumentUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    slug: str | None = Field(default=None, max_length=200)

    @field_validator("title")
    @classmethod
    def _clean_optional_title(cls, v: str | None) -> str | None:
        if v is None:
            return None
        stripped = v.strip()
        if not stripped:
            raise ValueError("Title cannot be blank")
        return stripped

    @field_validator("slug")
    @classmethod
    def _clean_optional_slug(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return normalize_slug(v)


class DocumentListItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str
    slug: str
    created_at: datetime


class DocumentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    project_id: uuid.UUID
    title: str
    slug: str
    created_at: datetime


class SectionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    document_id: uuid.UUID
    project_id: uuid.UUID
    heading: str
    heading_level: int
    position: int
    content: str
    sync_mode: SyncMode
    version: int
    updated_at: datetime


class DocumentWithSectionsOut(DocumentOut):
    sections: list[SectionOut]


class SectionCreate(BaseModel):
    heading: str = Field(..., min_length=1, max_length=300)
    heading_level: int = Field(default=1, ge=1, le=6)
    position: int | None = Field(default=None, ge=0)
    content: str = ""
    sync_mode: SyncMode = "auto"

    @field_validator("heading")
    @classmethod
    def _clean_heading(cls, v: str) -> str:
        stripped = v.strip()
        if not stripped:
            raise ValueError("Heading cannot be blank")
        return stripped


class SectionUpdate(BaseModel):
    heading: str | None = Field(default=None, min_length=1, max_length=300)
    heading_level: int | None = Field(default=None, ge=1, le=6)
    position: int | None = Field(default=None, ge=0)
    content: str | None = None
    sync_mode: SyncMode | None = None
    expected_version: int | None = Field(default=None, ge=1)

    @field_validator("heading")
    @classmethod
    def _clean_optional_heading(cls, v: str | None) -> str | None:
        if v is None:
            return None
        stripped = v.strip()
        if not stripped:
            raise ValueError("Heading cannot be blank")
        return stripped

    @model_validator(mode="after")
    def _require_expected_version_for_content(self) -> "SectionUpdate":
        if self.content is not None and self.expected_version is None:
            raise ValueError("expected_version is required when updating content")
        return self


class RevisionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    section_id: uuid.UUID
    content: str
    source: RevisionSource
    author_id: uuid.UUID | None
    commit_sha: str | None
    created_at: datetime


class PendingUpdateOut(BaseModel):
    id: uuid.UUID
    section_id: uuid.UUID
    document_id: uuid.UUID
    section_heading: str
    base_version: int
    current_version: int
    current_content: str
    sync_mode: SyncMode
    proposed_content: str
    commit_sha: str
    status: PendingUpdateStatus
    reviewed_by: uuid.UUID | None
    reviewed_at: datetime | None
    created_at: datetime
