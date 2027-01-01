import re
import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from app.projects.config import (
    MAX_CUSTOM_INSTRUCTIONS_CHARS,
    MAX_CUSTOM_STYLE_NOTES_CHARS,
    MAX_EXCLUDED_PATHS,
    MAX_TRACKED_PATHS,
    DocCategory,
    ProjectDocConfig,
    StyleMode,
    StyleStandard,
    _normalize_path_list,
)

ProjectRole = Literal["owner", "editor", "viewer"]
EditableCollaboratorRole = Literal["editor", "viewer"]

_GITHUB_REPO_RE = re.compile(
    r"^https://github\.com/(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+)/?$"
)


def _validate_and_normalize_github_url(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    if not cleaned:
        return None
    match = _GITHUB_REPO_RE.match(cleaned)
    if not match:
        raise ValueError(
            "github_repo_url must look like https://github.com/<owner>/<repo>"
        )
    owner = match.group("owner")
    repo = match.group("repo")
    if repo.endswith(".git"):
        repo = repo[:-4]
    if not repo or owner in {".", ".."} or repo in {".", ".."}:
        raise ValueError("Invalid GitHub repository owner or name")
    return f"https://github.com/{owner}/{repo}"


class ProjectCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    github_repo_url: str | None = Field(default=None, max_length=500)
    default_branch: str = Field(default="main", min_length=1, max_length=100)

    @field_validator("name", "default_branch")
    @classmethod
    def _strip_non_empty(cls, v: str) -> str:
        stripped = v.strip()
        if not stripped:
            raise ValueError("Field cannot be blank")
        return stripped

    @field_validator("github_repo_url")
    @classmethod
    def _check_github_url(cls, v: str | None) -> str | None:
        return _validate_and_normalize_github_url(v)


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    github_repo_url: str | None = Field(default=None, max_length=500)
    default_branch: str | None = Field(default=None, min_length=1, max_length=100)

    @field_validator("name", "default_branch")
    @classmethod
    def _strip_optional_non_empty(cls, v: str | None) -> str | None:
        if v is None:
            return None
        stripped = v.strip()
        if not stripped:
            raise ValueError("Field cannot be blank")
        return stripped

    @field_validator("github_repo_url")
    @classmethod
    def _check_optional_github_url(cls, v: str | None) -> str | None:
        return _validate_and_normalize_github_url(v)


class ProjectListItem(BaseModel):
    id: uuid.UUID
    name: str
    github_repo_url: str | None
    default_branch: str
    last_synced_commit_sha: str | None
    created_at: datetime
    role: ProjectRole


class ProjectOut(BaseModel):
    id: uuid.UUID
    created_by: uuid.UUID | None
    name: str
    github_repo_url: str | None
    default_branch: str
    last_synced_commit_sha: str | None
    created_at: datetime
    role: ProjectRole
    collaborator_count: int
    doc_config: ProjectDocConfig = Field(default_factory=ProjectDocConfig)


class CollaboratorOut(BaseModel):
    user_id: uuid.UUID
    email: str
    name: str
    role: ProjectRole
    joined_at: datetime


class CollaboratorRoleUpdate(BaseModel):
    role: EditableCollaboratorRole


class OwnershipTransferRequest(BaseModel):
    new_owner_id: uuid.UUID


class RepoInspectRequest(BaseModel):
    github_repo_url: str = Field(..., min_length=1, max_length=500)
    default_branch: str | None = Field(default=None, max_length=100)

    @field_validator("github_repo_url")
    @classmethod
    def _check_required_github_url(cls, v: str) -> str:
        normalized = _validate_and_normalize_github_url(v)
        if not normalized:
            raise ValueError(
                "github_repo_url must look like https://github.com/<owner>/<repo>"
            )
        return normalized

    @field_validator("default_branch")
    @classmethod
    def _strip_optional_branch(cls, v: str | None) -> str | None:
        if v is None:
            return None
        stripped = v.strip()
        return stripped or None


class RepoDocFileOut(BaseModel):
    path: str
    size: int
    headings: list[str] = Field(default_factory=list)


class RepoCodeFileOut(BaseModel):
    path: str
    size: int
    default_selected: bool = True


class RepoInspectOut(BaseModel):
    repo_url: str
    default_branch: str
    commit_sha: str
    has_existing_docs: bool
    doc_files: list[RepoDocFileOut]
    total_doc_files: int
    code_tree: list[RepoCodeFileOut] = Field(default_factory=list)
    total_code_files: int = 0
    truncated: bool = False
    category_overlaps: dict[str, list[str]] = Field(default_factory=dict)


class ProjectSetupRequest(BaseModel):
    tracked_paths: list[str] = Field(default_factory=list)
    excluded_paths: list[str] = Field(default_factory=list)
    doc_categories: list[DocCategory] = Field(default_factory=list)
    custom_instructions: str = Field(default="", max_length=MAX_CUSTOM_INSTRUCTIONS_CHARS)
    style_mode: StyleMode = "standard"
    style_standard: StyleStandard = "google_dev_docs"
    custom_style_notes: str = Field(default="", max_length=MAX_CUSTOM_STYLE_NOTES_CHARS)
    generate_docs: bool = True

    @field_validator("tracked_paths")
    @classmethod
    def _check_tracked_paths(cls, values: list[str]) -> list[str]:
        return _normalize_path_list(values, max_items=MAX_TRACKED_PATHS, field_name="tracked_paths")

    @field_validator("excluded_paths")
    @classmethod
    def _check_excluded_paths(cls, values: list[str]) -> list[str]:
        return _normalize_path_list(values, max_items=MAX_EXCLUDED_PATHS, field_name="excluded_paths")

    @field_validator("custom_instructions", "custom_style_notes")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        return value.strip()


class ProjectSetupOut(BaseModel):
    status: Literal["completed", "queued"]
    imported_count: int
    job_id: uuid.UUID | None = None
    reserved_tokens: int = 0
    doc_config: ProjectDocConfig


class ProjectDocConfigUpdate(BaseModel):
    tracked_paths: list[str] | None = None
    excluded_paths: list[str] | None = None
    doc_categories: list[DocCategory] | None = None
    custom_instructions: str | None = Field(default=None, max_length=MAX_CUSTOM_INSTRUCTIONS_CHARS)
    style_mode: StyleMode | None = None
    style_standard: StyleStandard | None = None
    custom_style_notes: str | None = Field(default=None, max_length=MAX_CUSTOM_STYLE_NOTES_CHARS)

    @field_validator("tracked_paths")
    @classmethod
    def _check_opt_tracked(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        return _normalize_path_list(values, max_items=MAX_TRACKED_PATHS, field_name="tracked_paths")

    @field_validator("excluded_paths")
    @classmethod
    def _check_opt_excluded(cls, values: list[str] | None) -> list[str] | None:
        if values is None:
            return None
        return _normalize_path_list(values, max_items=MAX_EXCLUDED_PATHS, field_name="excluded_paths")

    @field_validator("custom_instructions", "custom_style_notes")
    @classmethod
    def _strip_opt_text(cls, value: str | None) -> str | None:
        return value.strip() if value is not None else None
