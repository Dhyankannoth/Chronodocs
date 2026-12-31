import base64
import binascii
import re
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import quote

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.security import TokenCipher
from app.db.models import OAuthAccount, ProjectCollaborator

GITHUB_API_BASE = "https://api.github.com"
MAX_BLOB_BYTES = 100 * 1024  # 100 KB per file
MAX_REPO_MAP_CHARS = 8000
MAX_REPO_DOC_IMPORT_FILES = 20
MAX_REPO_DOC_BYTES = 2 * 1024 * 1024  # 2 MB per markdown doc

_GITHUB_URL_RE = re.compile(
    r"^https://github\.com/(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+)/?$"
)

_DOC_IGNORED_DIRS = frozenset(
    {
        ".git",
        ".github",
        ".venv",
        "venv",
        "env",
        "node_modules",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        "dist",
        "build",
        ".next",
        "out",
        "coverage",
        "target",
        "vendor",
        ".idea",
        ".vscode",
    }
)

_DOC_IGNORED_FILENAMES = frozenset(
    {
        "license.md",
        "changelog.md",
        "changes.md",
        "history.md",
        "code_of_conduct.md",
        "contributing.md",
        "security.md",
        "pull_request_template.md",
        "issue_template.md",
        "support.md",
        "authors.md",
    }
)

_IGNORED_DIRS = frozenset(
    {
        ".git",
        ".venv",
        "venv",
        "env",
        "node_modules",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        "dist",
        "build",
        ".next",
        "out",
        "coverage",
        "target",
        "vendor",
        ".idea",
        ".vscode",
        "docs",
    }
)

_IGNORED_FILENAMES = frozenset(
    {
        "package-lock.json",
        "yarn.lock",
        "pnpm-lock.yaml",
        "poetry.lock",
        "uv.lock",
        "pipfile.lock",
        "cargo.lock",
        "gemfile.lock",
        "composer.lock",
        "go.sum",
        ".ds_store",
    }
)

_IGNORED_SUFFIXES = (
    ".min.js",
    ".min.css",
    ".map",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".svg",
    ".bmp",
    ".pdf",
    ".zip",
    ".tar",
    ".gz",
    ".bz2",
    ".7z",
    ".woff",
    ".woff2",
    ".ttf",
    ".otf",
    ".eot",
    ".mp4",
    ".mp3",
    ".wav",
    ".mov",
    ".avi",
    ".pyc",
    ".pyo",
    ".pyd",
    ".so",
    ".dll",
    ".dylib",
    ".exe",
    ".bin",
    ".db",
    ".sqlite",
    ".sqlite3",
    ".wasm",
    ".parquet",
)


class GitHubError(Exception):
    """Base error for GitHub verification and repository reading failures."""


class GitHubNotLinkedError(GitHubError):
    """Raised when the project owner has not linked a GitHub OAuth account (HTTP 400)."""


class GitHubOwnershipError(GitHubError):
    """Raised when the repository is private or owned by a different GitHub account (HTTP 403)."""


class GitHubRateLimitError(GitHubError):
    """Raised when GitHub API rate limits are exhausted (HTTP 429)."""


class GitHubEmptyRepoError(GitHubError):
    """Raised when the target GitHub repository has no commits yet (HTTP 409)."""


class GitHubUpstreamError(GitHubError):
    """Raised on unexpected GitHub responses, redirects, or invalid/oversized blobs."""


@dataclass(slots=True)
class RepoRef:
    owner: str
    repo: str


@dataclass(slots=True)
class TreeEntry:
    path: str
    sha: str
    size: int


@dataclass(slots=True)
class PinnedTree:
    commit_sha: str
    entries: list[TreeEntry]
    truncated: bool = False


@dataclass(slots=True)
class RepoInspectionTrees:
    commit_sha: str
    code_entries: list[TreeEntry]
    doc_entries: list[TreeEntry]
    truncated: bool = False


@dataclass(slots=True)
class DiffFile:
    path: str
    status: str = "modified"
    patch: str | None = None


@dataclass(slots=True)
class CompareDiffResult:
    status: str
    files: list[DiffFile]
    used_fallback: bool = False


@dataclass(slots=True)
class VerifiedOwnerRepo:
    owner_user_id: uuid.UUID
    github_user_id: str
    access_token: str
    repo_ref: RepoRef
    default_branch: str


class GitHubClientProtocol(Protocol):
    async def verify_public_repo_owner(
        self, owner: str, repo: str, expected_owner_id: str
    ) -> dict[str, Any]: ...

    async def fetch_pinned_tree(
        self, owner: str, repo: str, branch: str
    ) -> PinnedTree: ...

    async def fetch_repo_doc_tree(
        self, owner: str, repo: str, branch: str
    ) -> PinnedTree: ...

    async def fetch_blob_text(
        self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = MAX_BLOB_BYTES
    ) -> str: ...

    async def fetch_compare_diff(
        self,
        owner: str,
        repo: str,
        base_sha: str | None,
        head_sha: str,
        *,
        forced: bool = False,
    ) -> CompareDiffResult: ...


def parse_github_repo_url(url: str) -> RepoRef:
    cleaned = url.strip()
    match = _GITHUB_URL_RE.match(cleaned)
    if not match:
        raise ValueError(
            "github_repo_url must look like https://github.com/<owner>/<repo>"
        )
    owner = match.group("owner")
    repo = match.group("repo")
    if repo.endswith(".git"):
        repo = repo[:-4]
    if not owner or not repo or owner in {".", ".."} or repo in {".", ".."}:
        raise ValueError("Invalid GitHub repository owner or name")
    return RepoRef(owner=owner, repo=repo)


def should_include_repo_path(
    path: str,
    *,
    size: int | None = None,
    max_blob_bytes: int = MAX_BLOB_BYTES,
) -> bool:
    if not path:
        return False
    if size is not None and size > max_blob_bytes:
        return False

    normalized = path.replace("\\", "/").lstrip("/")
    if not normalized:
        return False
    parts = [part for part in normalized.split("/") if part]
    if any(part == ".." for part in parts):
        return False

    lower_parts = [part.lower() for part in parts]
    # Check directory segments (exclude filename itself)
    for segment in lower_parts[:-1]:
        if segment in _IGNORED_DIRS:
            return False

    filename = lower_parts[-1]
    if filename in _IGNORED_FILENAMES:
        return False
    if filename.endswith(_IGNORED_SUFFIXES):
        return False
    return True


def is_trackable_code_path(
    path: str,
    *,
    size: int | None = None,
    max_blob_bytes: int = MAX_BLOB_BYTES,
) -> bool:
    if not should_include_repo_path(path, size=size, max_blob_bytes=max_blob_bytes):
        return False
    lower = path.replace("\\", "/").lstrip("/").lower()
    if lower.endswith((".md", ".markdown")):
        return False
    return True


def is_repo_doc_markdown_path(
    path: str,
    *,
    size: int | None = None,
    max_bytes: int = MAX_REPO_DOC_BYTES,
) -> bool:
    if not path:
        return False
    if size is not None and size > max_bytes:
        return False

    normalized = path.replace("\\", "/").lstrip("/")
    if not normalized:
        return False
    parts = [part for part in normalized.split("/") if part]
    if any(part == ".." for part in parts):
        return False

    lower_parts = [part.lower() for part in parts]
    for segment in lower_parts[:-1]:
        if segment in _DOC_IGNORED_DIRS:
            return False

    filename = lower_parts[-1]
    if not filename.endswith((".md", ".markdown")):
        return False
    if filename in _DOC_IGNORED_FILENAMES:
        return False
    return True


def prioritize_repo_doc_entries(
    entries: Sequence[TreeEntry],
    *,
    limit: int = MAX_REPO_DOC_IMPORT_FILES,
) -> list[TreeEntry]:
    def _rank(entry: TreeEntry) -> tuple[int, str]:
        lower = entry.path.replace("\\", "/").lstrip("/").lower()
        if lower in {"readme.md", "readme.markdown"}:
            return (0, lower)
        if lower.startswith(("docs/", "documentation/")):
            return (1, lower)
        return (2, lower)

    return sorted(entries, key=_rank)[:limit]


def build_repo_map(
    entries: Sequence[TreeEntry],
    *,
    max_chars: int = MAX_REPO_MAP_CHARS,
) -> str:
    if max_chars <= 0:
        return ""
    lines: list[str] = []
    total_len = 0
    for entry in sorted(entries, key=lambda e: e.path):
        line = f"{entry.path} ({entry.size} bytes)"
        addition = len(line) if not lines else len(line) + 1
        if total_len + addition > max_chars:
            break
        lines.append(line)
        total_len += addition
    return "\n".join(lines)


def _is_rate_limited(response: httpx.Response) -> bool:
    if response.status_code == 429:
        return True
    if response.status_code != 403:
        return False
    if response.headers.get("X-RateLimit-Remaining") == "0":
        return True
    try:
        message = str(response.json().get("message", "")).lower()
    except ValueError:
        message = response.text.lower()
    return "rate limit" in message


class GitHubRepoClient:
    def __init__(
        self,
        *,
        access_token: str,
        timeout_seconds: float = 15.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._access_token = access_token
        self._timeout = httpx.Timeout(timeout_seconds)
        self._transport = transport

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self._access_token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }

    async def _get_json(
        self,
        path: str,
        *,
        params: dict[str, str] | None = None,
        allow_404: bool = False,
    ) -> dict[str, Any] | None:
        url = f"{GITHUB_API_BASE}{path}"
        try:
            async with httpx.AsyncClient(
                timeout=self._timeout,
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                response = await client.get(url, headers=self._headers(), params=params)
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise GitHubUpstreamError(f"GitHub API request failed: {exc.__class__.__name__}") from exc

        if 300 <= response.status_code < 400:
            raise GitHubUpstreamError(
                f"GitHub API returned unexpected redirect (HTTP {response.status_code})"
            )

        if _is_rate_limited(response):
            raise GitHubRateLimitError("GitHub API rate limit exceeded; try again later")

        if response.status_code == 409:
            raise GitHubEmptyRepoError("GitHub repository is empty")

        if response.status_code == 403:
            raise GitHubOwnershipError("Access denied to GitHub repository")

        if response.status_code == 404:
            if allow_404:
                return None
            raise GitHubOwnershipError("GitHub repository or branch was not found or is not accessible")

        if response.status_code != 200:
            raise GitHubUpstreamError(f"GitHub API returned HTTP {response.status_code}")

        try:
            data = response.json()
        except ValueError as exc:
            raise GitHubUpstreamError("GitHub API returned invalid JSON") from exc
        if not isinstance(data, dict):
            raise GitHubUpstreamError("GitHub API response root must be a JSON object")
        return data

    async def verify_public_repo_owner(
        self,
        owner: str,
        repo: str,
        expected_owner_id: str,
    ) -> dict[str, Any]:
        safe_owner = quote(owner, safe="")
        safe_repo = quote(repo, safe="")
        data = await self._get_json(f"/repos/{safe_owner}/{safe_repo}")

        if data.get("private") is not False:
            raise GitHubOwnershipError("Repository must be public")

        owner_obj = data.get("owner")
        actual_owner_id = owner_obj.get("id") if isinstance(owner_obj, dict) else None
        if actual_owner_id is None or str(actual_owner_id) != str(expected_owner_id):
            raise GitHubOwnershipError(
                "Repository does not belong to the project owner's GitHub account"
            )
        return data

    async def _fetch_raw_tree(
        self,
        owner: str,
        repo: str,
        branch: str,
    ) -> tuple[str, list[dict[str, Any]], bool]:
        safe_owner = quote(owner, safe="")
        safe_repo = quote(repo, safe="")
        safe_branch = quote(branch, safe="/")

        ref_data = await self._get_json(f"/repos/{safe_owner}/{safe_repo}/git/ref/heads/{safe_branch}")
        obj = ref_data.get("object")
        commit_sha = obj.get("sha") if isinstance(obj, dict) else None
        if not commit_sha or not isinstance(commit_sha, str):
            raise GitHubUpstreamError("GitHub ref response did not include a commit SHA")

        tree_data = await self._get_json(
            f"/repos/{safe_owner}/{safe_repo}/git/trees/{quote(commit_sha, safe='')}",
            params={"recursive": "1"},
        )
        raw_tree = tree_data.get("tree")
        if not isinstance(raw_tree, list):
            raise GitHubUpstreamError("GitHub tree response did not include a tree list")

        return commit_sha, raw_tree, bool(tree_data.get("truncated", False))

    async def fetch_pinned_tree(
        self,
        owner: str,
        repo: str,
        branch: str,
    ) -> PinnedTree:
        commit_sha, raw_tree, truncated = await self._fetch_raw_tree(owner, repo, branch)

        entries: list[TreeEntry] = []
        for item in raw_tree:
            if not isinstance(item, dict) or item.get("type") != "blob":
                continue
            path = item.get("path")
            sha = item.get("sha")
            size = int(item.get("size") or 0)
            if not isinstance(path, str) or not isinstance(sha, str):
                continue
            if should_include_repo_path(path, size=size):
                entries.append(TreeEntry(path=path, sha=sha, size=size))

        return PinnedTree(
            commit_sha=commit_sha,
            entries=entries,
            truncated=truncated,
        )

    async def fetch_repo_doc_tree(
        self,
        owner: str,
        repo: str,
        branch: str,
    ) -> PinnedTree:
        commit_sha, raw_tree, truncated = await self._fetch_raw_tree(owner, repo, branch)

        entries: list[TreeEntry] = []
        for item in raw_tree:
            if not isinstance(item, dict) or item.get("type") != "blob":
                continue
            path = item.get("path")
            sha = item.get("sha")
            size = int(item.get("size") or 0)
            if not isinstance(path, str) or not isinstance(sha, str):
                continue
            if is_repo_doc_markdown_path(path, size=size):
                entries.append(TreeEntry(path=path, sha=sha, size=size))

        return PinnedTree(
            commit_sha=commit_sha,
            entries=prioritize_repo_doc_entries(entries),
            truncated=truncated,
        )

    async def fetch_repo_inspection_trees(
        self,
        owner: str,
        repo: str,
        branch: str,
    ) -> RepoInspectionTrees:
        commit_sha, raw_tree, truncated = await self._fetch_raw_tree(owner, repo, branch)

        code_entries: list[TreeEntry] = []
        doc_entries: list[TreeEntry] = []
        for item in raw_tree:
            if not isinstance(item, dict) or item.get("type") != "blob":
                continue
            path = item.get("path")
            sha = item.get("sha")
            size = int(item.get("size") or 0)
            if not isinstance(path, str) or not isinstance(sha, str):
                continue
            if is_trackable_code_path(path, size=size):
                code_entries.append(TreeEntry(path=path, sha=sha, size=size))
            if is_repo_doc_markdown_path(path, size=size):
                doc_entries.append(TreeEntry(path=path, sha=sha, size=size))

        return RepoInspectionTrees(
            commit_sha=commit_sha,
            code_entries=sorted(code_entries, key=lambda e: e.path),
            doc_entries=prioritize_repo_doc_entries(doc_entries),
            truncated=truncated,
        )

    async def fetch_blob_text(
        self,
        owner: str,
        repo: str,
        blob_sha: str,
        *,
        max_bytes: int = MAX_BLOB_BYTES,
    ) -> str:
        safe_owner = quote(owner, safe="")
        safe_repo = quote(repo, safe="")
        safe_sha = quote(blob_sha, safe="")
        data = await self._get_json(f"/repos/{safe_owner}/{safe_repo}/git/blobs/{safe_sha}")

        size = data.get("size")
        if isinstance(size, int) and size > max_bytes:
            raise GitHubUpstreamError(f"Blob exceeds maximum allowed size of {max_bytes} bytes")

        encoding = data.get("encoding")
        if encoding != "base64":
            raise GitHubUpstreamError(f"Unsupported GitHub blob encoding: {encoding!r}")

        raw_b64 = data.get("content")
        if not isinstance(raw_b64, str):
            raise GitHubUpstreamError("GitHub blob response missing content")

        try:
            decoded_bytes = base64.b64decode(raw_b64.encode("ascii"), validate=False)
        except (UnicodeEncodeError, binascii.Error, ValueError) as exc:
            raise GitHubUpstreamError("GitHub blob content was not valid base64") from exc

        if len(decoded_bytes) > max_bytes:
            raise GitHubUpstreamError(f"Blob exceeds maximum allowed size of {max_bytes} bytes")
        if b"\x00" in decoded_bytes:
            raise GitHubUpstreamError("GitHub blob contains binary null bytes")

        try:
            return decoded_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise GitHubUpstreamError("GitHub blob content is not valid UTF-8 text") from exc

    @staticmethod
    def _parse_diff_files(raw_files: object) -> list[DiffFile]:
        if not isinstance(raw_files, list):
            return []
        files: list[DiffFile] = []
        for item in raw_files:
            if not isinstance(item, dict):
                continue
            filename = item.get("filename")
            if not isinstance(filename, str) or not filename:
                continue
            status_val = str(item.get("status") or "modified")
            raw_patch = item.get("patch")
            patch = raw_patch if isinstance(raw_patch, str) else None
            files.append(DiffFile(path=filename, status=status_val, patch=patch))
        return files

    async def _fetch_single_commit_diff(
        self,
        owner: str,
        repo: str,
        head_sha: str,
    ) -> CompareDiffResult:
        safe_owner = quote(owner, safe="")
        safe_repo = quote(repo, safe="")
        safe_head = quote(head_sha, safe="")
        data = await self._get_json(f"/repos/{safe_owner}/{safe_repo}/commits/{safe_head}")
        assert data is not None
        return CompareDiffResult(
            status="ahead",
            files=self._parse_diff_files(data.get("files")),
            used_fallback=True,
        )

    async def fetch_compare_diff(
        self,
        owner: str,
        repo: str,
        base_sha: str | None,
        head_sha: str,
        *,
        forced: bool = False,
    ) -> CompareDiffResult:
        if forced or not base_sha or base_sha == "0" * 40:
            return await self._fetch_single_commit_diff(owner, repo, head_sha)

        safe_owner = quote(owner, safe="")
        safe_repo = quote(repo, safe="")
        safe_base = quote(base_sha, safe="")
        safe_head = quote(head_sha, safe="")
        data = await self._get_json(
            f"/repos/{safe_owner}/{safe_repo}/compare/{safe_base}...{safe_head}",
            allow_404=True,
        )
        if data is None:
            return await self._fetch_single_commit_diff(owner, repo, head_sha)

        compare_status = str(data.get("status") or "ahead")
        if compare_status == "diverged":
            return await self._fetch_single_commit_diff(owner, repo, head_sha)
        if compare_status in ("behind", "identical"):
            return CompareDiffResult(status=compare_status, files=[], used_fallback=False)

        return CompareDiffResult(
            status=compare_status,
            files=self._parse_diff_files(data.get("files")),
            used_fallback=False,
        )


async def get_project_owner_id(db: AsyncSession, project_id: uuid.UUID) -> uuid.UUID:
    owner_id = (
        await db.execute(
            select(ProjectCollaborator.user_id).where(
                ProjectCollaborator.project_id == project_id,
                ProjectCollaborator.role == "owner",
            )
        )
    ).scalar_one_or_none()
    if owner_id is None:
        raise GitHubOwnershipError("Project owner could not be resolved")
    return owner_id


async def verify_project_owner_repo(
    db: AsyncSession,
    *,
    owner_user_id: uuid.UUID,
    repo_url: str,
    cipher: TokenCipher,
    github_client_factory: Callable[[str], GitHubClientProtocol],
) -> VerifiedOwnerRepo:
    repo_ref = parse_github_repo_url(repo_url)
    oauth = (
        await db.execute(
            select(OAuthAccount).where(
                OAuthAccount.user_id == owner_user_id,
                OAuthAccount.provider == "github",
            )
        )
    ).scalar_one_or_none()
    if oauth is None:
        raise GitHubNotLinkedError(
            "The project owner must link a GitHub account before attaching or generating from a repository"
        )

    access_token = cipher.decrypt(oauth.encrypted_access_token)
    client = github_client_factory(access_token)
    meta = await client.verify_public_repo_owner(
        repo_ref.owner,
        repo_ref.repo,
        expected_owner_id=oauth.provider_user_id,
    )
    default_branch = str(meta.get("default_branch") or "main")
    return VerifiedOwnerRepo(
        owner_user_id=owner_user_id,
        github_user_id=oauth.provider_user_id,
        access_token=access_token,
        repo_ref=repo_ref,
        default_branch=default_branch,
    )
