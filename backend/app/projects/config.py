import re
from collections.abc import Sequence
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

DocCategory = Literal[
    "architecture",
    "api_reference",
    "setup_config",
    "data_model",
    "core_workflows",
    "frontend_guide",
    "testing_deployment",
]
StyleMode = Literal["match_existing", "standard"]
StyleStandard = Literal[
    "google_dev_docs",
    "diataxis",
    "arc42_ieee",
    "stripe_reference",
]

ALLOWED_DOC_CATEGORIES: frozenset[str] = frozenset(
    {
        "architecture",
        "api_reference",
        "setup_config",
        "data_model",
        "core_workflows",
        "frontend_guide",
        "testing_deployment",
    }
)
ALLOWED_STYLE_MODES: frozenset[str] = frozenset({"match_existing", "standard"})
ALLOWED_STYLE_STANDARDS: frozenset[str] = frozenset(
    {
        "google_dev_docs",
        "diataxis",
        "arc42_ieee",
        "stripe_reference",
    }
)

MAX_TRACKED_PATHS = 200
MAX_EXCLUDED_PATHS = 200
MAX_CUSTOM_INSTRUCTIONS_CHARS = 1000
MAX_CUSTOM_STYLE_NOTES_CHARS = 400
MAX_STYLE_PROFILE_CHARS = 1500

_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:")
_FENCE_OPEN_RE = re.compile(r"^[ ]{0,3}(`{3,}|~{3,})")
_HEADING_RE = re.compile(r"^[ ]{0,3}(#{1,3})[ \t]+(.+?)[ \t]*#*[ \t]*$")

_NON_DEFAULT_DIRS = frozenset(
    {
        ".github",
        "tests",
        "test",
        "__tests__",
        "spec",
        "specs",
        "fixtures",
        "e2e",
        "scripts",
    }
)
_NON_DEFAULT_FILENAMES = frozenset({"conftest.py", "pytest.ini"})
_NON_DEFAULT_NAME_RE = re.compile(
    r"(?:^test_.*\.py$|_test\.py$|\.(?:test|spec)\.[a-z0-9]+$)",
    re.IGNORECASE,
)

_CATEGORY_KEYWORDS: dict[str, tuple[str, ...]] = {
    "architecture": ("architecture", "system overview", "system design", "adr", "overview"),
    "api_reference": ("api", "endpoint", "routes", "rest", "graphql", "reference"),
    "setup_config": ("setup", "install", "configuration", "config", "env", "getting started", "quick start", "readme"),
    "data_model": ("database", "schema", "data model", "tables", "migrations", "models", "erd"),
    "core_workflows": ("workflow", "pipeline", "sync", "webhook", "background", "generation", "job"),
    "frontend_guide": ("frontend", "ui", "components", "react", "vite", "pages", "client"),
    "testing_deployment": ("testing", "test", "deploy", "deployment", "docker", "ci", "cd", "actions"),
}


def normalize_repo_path(raw: str) -> str:
    if "\x00" in raw:
        raise ValueError("Path cannot contain null bytes")
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned:
        raise ValueError("Path cannot be blank")
    if cleaned.startswith("/") or _DRIVE_PREFIX_RE.match(cleaned):
        raise ValueError(f"Path must be relative to the repository root: {raw!r}")
    stripped = cleaned.rstrip("/")
    if not stripped:
        raise ValueError("Path cannot be blank")
    parts = stripped.split("/")
    for part in parts:
        if not part or part in {".", ".."}:
            raise ValueError(f"Invalid path segment in {raw!r}")
    return "/".join(parts)


def _normalize_path_list(values: list[str], *, max_items: int, field_name: str) -> list[str]:
    if len(values) > max_items:
        raise ValueError(f"{field_name} cannot contain more than {max_items} paths")
    seen: set[str] = set()
    normalized: list[str] = []
    for item in values:
        path = normalize_repo_path(item)
        if path not in seen:
            seen.add(path)
            normalized.append(path)
    return normalized


class ProjectDocConfig(BaseModel):
    setup_completed: bool = False
    tracked_paths: list[str] = Field(default_factory=list)
    excluded_paths: list[str] = Field(default_factory=list)
    doc_categories: list[DocCategory] = Field(default_factory=list)
    custom_instructions: str = Field(default="", max_length=MAX_CUSTOM_INSTRUCTIONS_CHARS)
    style_mode: StyleMode = "standard"
    style_standard: StyleStandard = "google_dev_docs"
    custom_style_notes: str = Field(default="", max_length=MAX_CUSTOM_STYLE_NOTES_CHARS)
    style_profile: str = Field(default="", max_length=MAX_STYLE_PROFILE_CHARS)
    existing_doc_paths: list[str] = Field(default_factory=list)

    @field_validator("tracked_paths")
    @classmethod
    def _check_tracked_paths(cls, values: list[str]) -> list[str]:
        return _normalize_path_list(
            values, max_items=MAX_TRACKED_PATHS, field_name="tracked_paths"
        )

    @field_validator("excluded_paths")
    @classmethod
    def _check_excluded_paths(cls, values: list[str]) -> list[str]:
        return _normalize_path_list(
            values, max_items=MAX_EXCLUDED_PATHS, field_name="excluded_paths"
        )

    @field_validator("existing_doc_paths")
    @classmethod
    def _check_existing_doc_paths(cls, values: list[str]) -> list[str]:
        return _normalize_path_list(
            values, max_items=MAX_TRACKED_PATHS, field_name="existing_doc_paths"
        )

    @field_validator("doc_categories")
    @classmethod
    def _dedupe_categories(cls, values: list[DocCategory]) -> list[DocCategory]:
        seen: set[str] = set()
        out: list[DocCategory] = []
        for cat in values:
            if cat not in seen:
                seen.add(cat)
                out.append(cat)
        return out

    @field_validator("custom_instructions", "custom_style_notes", "style_profile")
    @classmethod
    def _strip_text(cls, value: str) -> str:
        return value.strip()


def parse_project_doc_config(raw: dict[str, Any] | None) -> ProjectDocConfig:
    if not raw:
        return ProjectDocConfig()
    return ProjectDocConfig.model_validate(raw)


def _matches_any_rule(normalized_path: str, rules: Sequence[str]) -> bool:
    for rule in rules:
        if normalized_path == rule or normalized_path.startswith(f"{rule}/"):
            return True
    return False


def matches_tracked_paths(path: str, config: ProjectDocConfig | None) -> bool:
    try:
        normalized = normalize_repo_path(path)
    except ValueError:
        return False

    if config is None:
        return True
    if config.excluded_paths and _matches_any_rule(normalized, config.excluded_paths):
        return False
    if not config.tracked_paths:
        return True
    return _matches_any_rule(normalized, config.tracked_paths)


def is_default_selected_code_path(path: str) -> bool:
    try:
        normalized = normalize_repo_path(path)
    except ValueError:
        return False

    parts = normalized.split("/")
    lower_dirs = [part.lower() for part in parts[:-1]]
    if any(seg in _NON_DEFAULT_DIRS for seg in lower_dirs):
        return False
    filename = parts[-1].lower()
    if filename in _NON_DEFAULT_FILENAMES:
        return False
    if _NON_DEFAULT_NAME_RE.search(filename):
        return False
    return True


def extract_markdown_headings(markdown_text: str, *, max_headings: int = 12) -> list[str]:
    if not markdown_text or max_headings <= 0:
        return []
    headings: list[str] = []
    fence_char: str | None = None
    fence_len = 0

    for line in markdown_text.splitlines():
        if fence_char is not None:
            stripped = line.lstrip()
            if (
                stripped.startswith(fence_char * fence_len)
                and stripped[len(stripped.rstrip()) :] == ""
                and stripped.strip() == fence_char * len(stripped.strip())
            ):
                fence_char = None
                fence_len = 0
            continue

        fence_match = _FENCE_OPEN_RE.match(line)
        if fence_match:
            token = fence_match.group(1)
            fence_char = token[0]
            fence_len = len(token)
            continue

        heading_match = _HEADING_RE.match(line)
        if heading_match:
            text = heading_match.group(2).strip()
            if text:
                headings.append(text)
                if len(headings) >= max_headings:
                    break

    return headings


def detect_category_overlaps(
    doc_files: Sequence[tuple[str, Sequence[str]]],
) -> dict[str, list[str]]:
    if not doc_files:
        return {}
    overlaps: dict[str, list[str]] = {}
    for path, headings in doc_files:
        searchable = " ".join([path, *headings]).lower()
        for category, keywords in _CATEGORY_KEYWORDS.items():
            matched = False
            for kw in keywords:
                if " " in kw:
                    if kw in searchable:
                        matched = True
                        break
                elif re.search(rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])", searchable):
                    matched = True
                    break
            if matched:
                bucket = overlaps.setdefault(category, [])
                if path not in bucket:
                    bucket.append(path)
    return overlaps
