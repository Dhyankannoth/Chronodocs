import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.security import TokenCipher
from app.auth.service import create_session
from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    OAuthAccount,
    Project,
    ProjectCollaborator,
    SectionChunk,
    SectionRevision,
    User,
)
from app.generation.dependencies import (
    get_github_client_factory,
    get_token_cipher,
)
from app.generation.github import (
    GitHubOwnershipError,
    PinnedTree,
    TreeEntry,
    is_repo_doc_markdown_path,
    prioritize_repo_doc_entries,
)
from app.main import app


class _InspectFakeGitHubClient:
    def __init__(
        self,
        *,
        owner_id: str = "777001",
        private: bool = False,
        default_branch: str = "main",
        commit_sha: str = "abc123def4567890abc123def4567890abc123de",
        files: dict[str, str] | None = None,
    ) -> None:
        self.owner_id = owner_id
        self.private = private
        self.default_branch = default_branch
        self.commit_sha = commit_sha
        self.files = files or {}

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

    async def fetch_repo_doc_tree(
        self, owner: str, repo: str, branch: str
    ) -> PinnedTree:
        entries = [
            TreeEntry(path=p, sha=f"sha::{p}", size=len(text.encode("utf-8")))
            for p, text in self.files.items()
            if is_repo_doc_markdown_path(p, size=len(text.encode("utf-8")))
        ]
        return PinnedTree(
            commit_sha=self.commit_sha,
            entries=prioritize_repo_doc_entries(entries),
            truncated=False,
        )

    async def fetch_pinned_tree(
        self, owner: str, repo: str, branch: str
    ) -> PinnedTree:
        return await self.fetch_repo_doc_tree(owner, repo, branch)

    async def fetch_blob_text(
        self, owner: str, repo: str, blob_sha: str, *, max_bytes: int = 100 * 1024
    ) -> str:
        path = blob_sha.removeprefix("sha::")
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


def test_is_repo_doc_markdown_path_filters_boilerplate_and_vendor():
    assert is_repo_doc_markdown_path("README.md", size=120) is True
    assert is_repo_doc_markdown_path("docs/api/auth.markdown", size=400) is True
    assert is_repo_doc_markdown_path("backend/README.md", size=200) is True
    assert is_repo_doc_markdown_path("node_modules/pkg/README.md", size=100) is False
    assert is_repo_doc_markdown_path(".github/ISSUE_TEMPLATE/bug.md", size=100) is False
    assert is_repo_doc_markdown_path("LICENSE.md", size=100) is False
    assert is_repo_doc_markdown_path("CHANGELOG.md", size=100) is False
    assert is_repo_doc_markdown_path("CONTRIBUTING.md", size=100) is False
    assert is_repo_doc_markdown_path("src/main.py", size=100) is False
    assert is_repo_doc_markdown_path("docs/huge.md", size=3 * 1024 * 1024) is False


async def test_inspect_repo_returns_filtered_docs_and_enforces_link_and_ownership():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    tag = uuid.uuid4().hex[:8]
    user_ids: list[uuid.UUID] = []

    gh_state = {
        "owner_id": "777001",
        "private": False,
        "files": {
            "README.md": "# Hello\n\nOverview",
            "docs/guide.md": "# Guide\n\nStep 1",
            "node_modules/pkg/README.md": "# Ignored",
            "LICENSE.md": "MIT",
            "CHANGELOG.md": "v1",
            "src/main.py": "print('hi')",
        },
    }

    def factory(_token: str) -> _InspectFakeGitHubClient:
        return _InspectFakeGitHubClient(
            owner_id=str(gh_state["owner_id"]),
            private=bool(gh_state["private"]),
            files=dict(gh_state["files"]),
        )

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: factory

    try:
        async with SessionFactory() as db:
            unlinked = User(
                email=f"unlinked-{tag}@test.chronodoc.local",
                name="Unlinked",
                token_balance=50000,
            )
            linked = User(
                email=f"linked-{tag}@test.chronodoc.local",
                name="Linked",
                token_balance=50000,
            )
            db.add_all([unlinked, linked])
            await db.flush()
            db.add(
                OAuthAccount(
                    user_id=linked.id,
                    provider="github",
                    provider_user_id="777001",
                    provider_email=linked.email,
                    encrypted_access_token=cipher.encrypt("gho_inspect_tok"),
                )
            )
            unlinked_tok = await create_session(db, unlinked.id, ttl_days=1)
            linked_tok = await create_session(db, linked.id, ttl_days=1)
            user_ids = [unlinked.id, linked.id]
            await db.commit()

        # Unlinked user -> 400
        async with _authed_client(unlinked_tok) as client:
            resp = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/docs-repo"},
            )
            assert resp.status_code == 400

        # Linked user with docs present -> only README.md and docs/guide.md
        async with _authed_client(linked_tok) as client:
            resp = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/docs-repo"},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["has_existing_docs"] is True
            assert data["total_doc_files"] == 2
            assert [f["path"] for f in data["doc_files"]] == ["README.md", "docs/guide.md"]

            # Code-only repo -> has_existing_docs=False
            gh_state["files"] = {"src/app.py": "x = 1"}
            empty_docs = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/alice/code-only"},
            )
            assert empty_docs.status_code == 200
            assert empty_docs.json()["has_existing_docs"] is False
            assert empty_docs.json()["doc_files"] == []

            # Foreign owner -> 403
            gh_state["owner_id"] = "999999"
            foreign = await client.post(
                "/projects/inspect-repo",
                json={"github_repo_url": "https://github.com/bob/other"},
            )
            assert foreign.status_code == 403
    finally:
        app.dependency_overrides.pop(get_token_cipher, None)
        app.dependency_overrides.pop(get_github_client_factory, None)
        async with SessionFactory() as db:
            for uid in user_ids:
                u = await db.get(User, uid)
                if u is not None:
                    await db.delete(u)
            await db.commit()
        await engine.dispose()


async def test_patch_project_locks_github_repo_url_once_docs_exist_and_import_from_github():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    tag = uuid.uuid4().hex[:8]
    user_ids: list[uuid.UUID] = []
    project_ids: list[uuid.UUID] = []

    commit_sha = "1111222233334444555566667777888899990000"
    repo_files = {
        "README.md": "# Root\n\n<script>alert(1)</script>Safe text.\n\n## Install\n\nRun `npm i`.",
        "backend/README.md": "# Backend\n\nFastAPI service.",
        "docs/api.md": "# API\n\nREST endpoints.",
    }

    def factory(_token: str) -> _InspectFakeGitHubClient:
        return _InspectFakeGitHubClient(
            owner_id="777002",
            private=False,
            commit_sha=commit_sha,
            files=repo_files,
        )

    app.dependency_overrides[get_token_cipher] = lambda: cipher
    app.dependency_overrides[get_github_client_factory] = lambda: factory

    try:
        async with SessionFactory() as db:
            owner = User(
                email=f"owner-{tag}@test.chronodoc.local",
                name="Owner",
                token_balance=50000,
            )
            viewer = User(
                email=f"viewer-{tag}@test.chronodoc.local",
                name="Viewer",
                token_balance=50000,
            )
            db.add_all([owner, viewer])
            await db.flush()
            db.add(
                OAuthAccount(
                    user_id=owner.id,
                    provider="github",
                    provider_user_id="777002",
                    provider_email=owner.email,
                    encrypted_access_token=cipher.encrypt("gho_import_tok"),
                )
            )
            project = Project(
                created_by=owner.id,
                name=f"Import {tag}",
                github_repo_url="https://github.com/alice/import-demo",
                default_branch="main",
            )
            db.add(project)
            await db.flush()
            db.add_all(
                [
                    ProjectCollaborator(project_id=project.id, user_id=owner.id, role="owner"),
                    ProjectCollaborator(project_id=project.id, user_id=viewer.id, role="viewer"),
                ]
            )
            owner_tok = await create_session(db, owner.id, ttl_days=1)
            viewer_tok = await create_session(db, viewer.id, ttl_days=1)
            user_ids = [owner.id, viewer.id]
            project_ids = [project.id]
            await db.commit()

        # Viewer cannot import from GitHub -> 403
        async with _authed_client(viewer_tok) as v_client:
            denied = await v_client.post(f"/projects/{project.id}/documents/import-from-github")
            assert denied.status_code == 403

        # Empty project allows changing repo URL before docs exist
        async with _authed_client(owner_tok) as o_client:
            pre_patch = await o_client.patch(
                f"/projects/{project.id}",
                json={"github_repo_url": "https://github.com/alice/import-demo-v2"},
            )
            assert pre_patch.status_code == 200

            # Import existing Markdown files (including duplicate README.md basenames)
            imp = await o_client.post(f"/projects/{project.id}/documents/import-from-github")
            assert imp.status_code == 201
            docs = imp.json()
            assert len(docs) == 3
            slugs = [d["slug"] for d in docs]
            assert len(set(slugs)) == 3
            assert "readme" in slugs
            assert "backend-readme" in slugs
            assert "docs-api" in slugs

            # Script tags stripped by sanitization
            root_doc = next(d for d in docs if d["slug"] == "readme")
            all_content = "\n".join(s["content"] for s in root_doc["sections"])
            assert "<script" not in all_content.lower()
            assert "Safe text." in all_content

            # Second import rejected with 409 because docs exist
            second_imp = await o_client.post(f"/projects/{project.id}/documents/import-from-github")
            assert second_imp.status_code == 409

            # Changing github_repo_url now blocked with 409
            blocked_patch = await o_client.patch(
                f"/projects/{project.id}",
                json={"github_repo_url": "https://github.com/alice/other-repo"},
            )
            assert blocked_patch.status_code == 409

            # Renaming project & branch still allowed
            rename_patch = await o_client.patch(
                f"/projects/{project.id}",
                json={"name": f"Renamed {tag}", "default_branch": "main"},
            )
            assert rename_patch.status_code == 200
            assert rename_patch.json()["name"] == f"Renamed {tag}"

        # Verify commit_sha stamped, chunks indexed, and token_balance untouched (0 LLM spend)
        async with SessionFactory() as db:
            refreshed_user = await db.get(User, owner.id)
            assert refreshed_user is not None and refreshed_user.token_balance == 50000

            refreshed_project = await db.get(Project, project.id)
            assert refreshed_project is not None
            assert refreshed_project.last_synced_commit_sha == commit_sha

            revs = list(
                (
                    await db.execute(
                        select(SectionRevision)
                        .join(DocSection, DocSection.id == SectionRevision.section_id)
                        .where(DocSection.project_id == project.id)
                    )
                ).scalars()
            )
            assert len(revs) >= 3
            assert all(r.commit_sha == commit_sha and r.source == "import" for r in revs)

            chunks = list(
                (
                    await db.execute(
                        select(SectionChunk).where(SectionChunk.project_id == project.id)
                    )
                ).scalars()
            )
            assert len(chunks) >= 3
    finally:
        app.dependency_overrides.pop(get_token_cipher, None)
        app.dependency_overrides.pop(get_github_client_factory, None)
        async with SessionFactory() as db:
            for pid in project_ids:
                p = await db.get(Project, pid)
                if p is not None:
                    await db.delete(p)
            for uid in user_ids:
                u = await db.get(User, uid)
                if u is not None:
                    await db.delete(u)
            await db.commit()
        await engine.dispose()
