import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.security import TokenCipher
from app.auth.service import create_session
from app.config import settings
from app.db.models import OAuthAccount, User
from app.generation.dependencies import (
    get_github_client_factory,
    get_token_cipher,
)
from app.generation.github import (
    GitHubEmptyRepoError,
    GitHubOwnershipError,
    GitHubUpstreamError,
    RepoInspectionTrees,
    TreeEntry,
    is_repo_doc_markdown_path,
    is_trackable_code_path,
    prioritize_repo_doc_entries,
)
from app.main import app


class _Slice1FakeGitHubClient:
    def __init__(
        self,
        *,
        owner_id: str = "888001",
        private: bool = False,
        default_branch: str = "main",
        commit_sha: str = "def456abc1237890abc123def4567890abc123de",
        files: dict[str, str] | None = None,
        size_overrides: dict[str, int] | None = None,
        failing_blobs: set[str] | None = None,
        empty_repo: bool = False,
        truncated: bool = False,
    ) -> None:
        self.owner_id = owner_id
        self.private = private
        self.default_branch = default_branch
        self.commit_sha = commit_sha
        self.files = files or {}
        self.size_overrides = size_overrides or {}
        self.failing_blobs = failing_blobs or set()
        self.empty_repo = empty_repo
        self.truncated = truncated
        self.inspection_tree_calls = 0
        self.blob_calls: list[str] = []

    async def verify_public_repo_owner(
        self, owner: str, repo: str, expected_owner_id: str
    ) -> dict:
        if self.private:
            raise GitHubOwnershipError("Repository must be public")
        if str(self.owner_id) != str(expected_owner_id):
            raise GitHubOwnershipError(
                "Repository does not belong to the project owner's GitHub account"
            )
        return {
            "private": False,
            "default_branch": self.default_branch,
            "owner": {"id": int(self.owner_id)},
        }

    async def fetch_repo_inspection_trees(
        self, owner: str, repo: str, branch: str
    ) -> RepoInspectionTrees:
        self.inspection_tree_calls += 1
        if self.empty_repo:
            raise GitHubEmptyRepoError("GitHub repository is empty")
        code_entries: list[TreeEntry] = []
        doc_entries: list[TreeEntry] = []
        for path, text in self.files.items():
            size = self.size_overrides.get(path, len(text.encode("utf-8")))
            if is_trackable_code_path(path, size=size):
                code_entries.append(TreeEntry(path=path, sha=f"sha::{path}", size=size))
            if is_repo_doc_markdown_path(path, size=size):
                doc_entries.append(TreeEntry(path=path, sha=f"sha::{path}", size=size))
        return RepoInspectionTrees(
            commit_sha=self.commit_sha,
            code_entries=sorted(code_entries, key=lambda e: e.path),
            doc_entries=prioritize_repo_doc_entries(doc_entries),
            truncated=self.truncated,
        )

    async def fetch_blob_text(
        self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = 100 * 1024
    ) -> str:
        path = blob_sha.removeprefix("sha::")
        self.blob_calls.append(path)
        if path in self.failing_blobs:
            raise GitHubUpstreamError(f"Simulated blob read failure for {path}")
        return self.files[path]


@asynccontextmanager
async def _authed_client(raw_token: str) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://test",
        cookies={settings.session_cookie_name: raw_token},
    ) as client:
        yield client


async def _setup_users(SessionFactory, cipher: TokenCipher):
    tag = uuid.uuid4().hex[:8]
    async with SessionFactory() as db:
        unlinked = User(
            email=f"s1-unlinked-{tag}@test.chronodoc.local",
            name="Unlinked",
            token_balance=50000,
        )
        linked = User(
            email=f"s1-linked-{tag}@test.chronodoc.local",
            name="Linked",
            token_balance=50000,
        )
        db.add_all([unlinked, linked])
        await db.flush()
        db.add(
            OAuthAccount(
                user_id=linked.id,
                provider="github",
                provider_user_id="888001",
                provider_email=linked.email,
                encrypted_access_token=cipher.encrypt("gho_slice1_tok"),
            )
        )
        unlinked_tok = await create_session(db, unlinked.id, ttl_days=1)
        linked_tok = await create_session(db, linked.id, ttl_days=1)
        user_ids = [unlinked.id, linked.id]
        await db.commit()
    return user_ids, unlinked_tok, linked_tok


async def _cleanup_users(SessionFactory, user_ids: list[uuid.UUID]) -> None:
    async with SessionFactory() as db:
        for uid in user_ids:
            u = await db.get(User, uid)
            if u is not None:
                await db.delete(u)
        await db.commit()


async def test_inspect_repo_returns_code_tree_headings_and_overlaps_in_one_tree_call():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    fake_client = _Slice1FakeGitHubClient(
        files={
            "README.md": (
                "# Chronodoc\n\n"
                "## Setup\n\n"
                "```bash\n"
                "# not a heading\n"
                "pip install -r requirements.txt\n"
                "```\n"
            ),
            "docs/api.md": "# API Reference\n\n## Auth Endpoints\n",
            "backend/app/main.py": "from fastapi import FastAPI\napp = FastAPI()\n",
            "backend/tests/test_main.py": "def test_ok(): assert True\n",
            "LICENSE.md": "MIT",
            "node_modules/pkg/index.js": "module.exports = {}\n",
        },
        truncated=True,
    )

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _tok: fake_client)

    try:
        user_ids, _unlinked_tok, linked_tok = await _setup_users(SessionFactory, cipher)
        async with _authed_client(linked_tok) as client:
            resp = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/mixed-repo"},
            )

        assert resp.status_code == 200
        data = resp.json()
        assert fake_client.inspection_tree_calls == 1
        assert data["has_existing_docs"] is True
        assert data["total_doc_files"] == 2
        assert data["total_code_files"] == 2
        assert data["truncated"] is True

        doc_map = {d["path"]: d["headings"] for d in data["doc_files"]}
        assert doc_map == {
            "README.md": ["Chronodoc", "Setup"],
            "docs/api.md": ["API Reference", "Auth Endpoints"],
        }

        code_paths = [c["path"] for c in data["code_tree"]]
        assert code_paths == ["backend/app/main.py", "backend/tests/test_main.py"]
        assert all(not p.lower().endswith((".md", ".markdown")) for p in code_paths)

        default_flags = {c["path"]: c["default_selected"] for c in data["code_tree"]}
        assert default_flags["backend/app/main.py"] is True
        assert default_flags["backend/tests/test_main.py"] is False

        assert "README.md" in data["category_overlaps"]["setup_config"]
        assert "docs/api.md" in data["category_overlaps"]["api_reference"]
    finally:
        app.dependency_overrides.pop(get_token_cipher, None)
        app.dependency_overrides.pop(get_github_client_factory, None)
        await _cleanup_users(SessionFactory, user_ids)
        await engine.dispose()


async def test_inspect_repo_survives_blob_failure_skips_oversized_and_caps_heading_peeks():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    files = {
        "README.md": "# Main Readme\n## Quick Start\n",
        "docs/broken.md": "# Broken",
        "docs/oversized.md": "# Huge Doc",
    }
    for i in range(10):
        files[f"docs/page-{i:02d}.md"] = f"# Page {i}\n## Details {i}\n"

    fake_client = _Slice1FakeGitHubClient(
        files=files,
        size_overrides={"docs/oversized.md": 200 * 1024},
        failing_blobs={"docs/broken.md"},
    )

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: (lambda _tok: fake_client)

    try:
        user_ids, _unlinked_tok, linked_tok = await _setup_users(SessionFactory, cipher)
        async with _authed_client(linked_tok) as client:
            resp = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/many-docs"},
            )

        assert resp.status_code == 200
        data = resp.json()
        assert data["total_doc_files"] == 13
        assert len(fake_client.blob_calls) <= 10
        assert "docs/oversized.md" not in fake_client.blob_calls

        doc_map = {d["path"]: d["headings"] for d in data["doc_files"]}
        assert doc_map["README.md"] == ["Main Readme", "Quick Start"]
        assert doc_map["docs/broken.md"] == []
        assert doc_map["docs/oversized.md"] == []
    finally:
        app.dependency_overrides.pop(get_token_cipher, None)
        app.dependency_overrides.pop(get_github_client_factory, None)
        await _cleanup_users(SessionFactory, user_ids)
        await engine.dispose()


async def test_inspect_repo_handles_code_only_and_preserves_error_codes():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    state = {"owner_id": "888001", "empty_repo": False}

    def factory(_tok: str) -> _Slice1FakeGitHubClient:
        return _Slice1FakeGitHubClient(
            owner_id=str(state["owner_id"]),
            empty_repo=bool(state["empty_repo"]),
            files={"src/service.py": "def run(): pass\n"},
        )

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: factory

    try:
        user_ids, unlinked_tok, linked_tok = await _setup_users(SessionFactory, cipher)

        async with _authed_client(unlinked_tok) as client:
            r400 = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/code-only"},
            )
            assert r400.status_code == 400

        async with _authed_client(linked_tok) as client:
            r200 = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/code-only"},
            )
            assert r200.status_code == 200
            data = r200.json()
            assert data["has_existing_docs"] is False
            assert data["doc_files"] == []
            assert data["category_overlaps"] == {}
            assert [c["path"] for c in data["code_tree"]] == ["src/service.py"]

            state["owner_id"] = "999999"
            r403 = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/bob/foreign"},
            )
            assert r403.status_code == 403

            state["owner_id"] = "888001"
            state["empty_repo"] = True
            r409 = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/empty"},
            )
            assert r409.status_code == 409
    finally:
        app.dependency_overrides.pop(get_token_cipher, None)
        app.dependency_overrides.pop(get_github_client_factory, None)
        await _cleanup_users(SessionFactory, user_ids)
        await engine.dispose()
