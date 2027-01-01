import re
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from app.generation.github import DiffFile, should_include_repo_path
from app.projects.config import ProjectDocConfig, matches_tracked_paths
from app.rag.embeddings import EmbeddingProvider
from app.rag.retrieval import SearchHit, search_sections

MAX_DIFF_CHARS = 8000

_NON_DOC_DIRS = frozenset(
    {
        ".github",
        "tests",
        "test",
        "__tests__",
        "spec",
        "specs",
        "fixtures",
        "e2e",
    }
)
_NON_DOC_FILENAMES = frozenset({"conftest.py", "pytest.ini", ".gitignore"})
_NON_DOC_NAME_RE = re.compile(r"(?:^test_.*\.py$|_test\.py$|\.(?:test|spec)\.[a-z0-9]+$)", re.IGNORECASE)

_CONST_SYMBOL_RE = re.compile(r"\b[A-Z][A-Z0-9_]{2,}\b")
_DEF_CLASS_RE = re.compile(r"\b(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b")
_ROUTE_RE = re.compile(r"['\"](/[A-Za-z0-9_./{}\-:]+)['\"]")

__all__ = [
    "MAX_DIFF_CHARS",
    "DiffFile",
    "DiffQueryResult",
    "build_diff_query",
    "find_affected_auto_sections",
    "is_doc_impacting_path",
]


@dataclass(slots=True)
class DiffQueryResult:
    query_text: str
    changed_paths: list[str]
    diff_context: str


def is_doc_impacting_path(path: str) -> bool:
    if not should_include_repo_path(path):
        return False
    normalized = path.replace("\\", "/").lstrip("/")
    parts = [part for part in normalized.split("/") if part]
    if not parts:
        return False
    lower_dirs = [part.lower() for part in parts[:-1]]
    if any(seg in _NON_DOC_DIRS for seg in lower_dirs):
        return False
    filename = parts[-1].lower()
    if filename in _NON_DOC_FILENAMES:
        return False
    if _NON_DOC_NAME_RE.search(filename):
        return False
    return True


def _clean_patch_lines(patch: str) -> list[str]:
    cleaned: list[str] = []
    for raw in patch.splitlines():
        if raw.startswith("@@") or raw.startswith("+++") or raw.startswith("---"):
            continue
        if raw.startswith(("+", "-")):
            line = raw[1:].strip()
        else:
            line = raw.strip()
        if line:
            cleaned.append(line)
    return cleaned


def _extract_symbols(lines: Sequence[str]) -> list[str]:
    symbols: list[str] = []
    seen: set[str] = set()

    def _add(sym: str) -> None:
        if sym and sym not in seen:
            seen.add(sym)
            symbols.append(sym)

    for line in lines:
        for match in _CONST_SYMBOL_RE.findall(line):
            _add(match)
        for match in _DEF_CLASS_RE.findall(line):
            _add(match)
        for match in _ROUTE_RE.findall(line):
            _add(match)
    return symbols


def build_diff_query(
    *,
    files: Sequence[DiffFile],
    commit_messages: Sequence[str] = (),
    max_diff_chars: int = MAX_DIFF_CHARS,
    doc_config: ProjectDocConfig | None = None,
) -> DiffQueryResult:
    relevant_files = [
        f
        for f in files
        if is_doc_impacting_path(f.path) and matches_tracked_paths(f.path, doc_config)
    ]
    if not relevant_files:
        return DiffQueryResult(query_text="", changed_paths=[], diff_context="")

    changed_paths = [f.path for f in relevant_files]
    all_clean_lines: list[str] = []
    context_parts: list[str] = []
    context_len = 0

    for diff_file in relevant_files:
        header = f"FILE: {diff_file.path} ({diff_file.status})"
        lines = _clean_patch_lines(diff_file.patch) if diff_file.patch else []
        all_clean_lines.extend(lines)

        block = header if not lines else f"{header}\n" + "\n".join(lines)
        addition = len(block) if not context_parts else len(block) + 2
        if context_len + addition <= max_diff_chars:
            context_parts.append(block)
            context_len += addition
        else:
            remaining = max_diff_chars - context_len - (2 if context_parts else 0)
            if remaining > 0:
                context_parts.append(block[:remaining])
            break

    diff_context = "\n\n".join(context_parts)[:max_diff_chars]
    symbols = _extract_symbols(all_clean_lines)[:40]

    query_segments: list[str] = []
    msgs = [m.strip() for m in commit_messages if m and m.strip()]
    if msgs:
        query_segments.append(" ".join(msgs)[:400])
    query_segments.append(" ".join(changed_paths)[:400])
    if symbols:
        query_segments.append(" ".join(symbols)[:600])
    if all_clean_lines:
        query_segments.append(" ".join(all_clean_lines[:20])[:600])

    query_text = " ".join(query_segments).strip()
    return DiffQueryResult(
        query_text=query_text,
        changed_paths=changed_paths,
        diff_context=diff_context,
    )


async def find_affected_auto_sections(
    db: AsyncSession,
    project_id: uuid.UUID,
    diff_query: DiffQueryResult,
    *,
    provider: EmbeddingProvider,
    max_sections: int = 5,
    min_cosine_similarity: float = 0.35,
) -> list[SearchHit]:
    if not diff_query.query_text.strip():
        return []
    return await search_sections(
        db,
        project_id,
        diff_query.query_text,
        provider=provider,
        limit=max_sections,
        sync_mode="auto",
        min_cosine_similarity=min_cosine_similarity,
    )
