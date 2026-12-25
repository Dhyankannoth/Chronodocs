import uuid

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.security import TokenCipher
from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    GenerationJob,
    OAuthAccount,
    Project,
    ProjectCollaborator,
    SectionRevision,
    TokenUsageLog,
    User,
)
from app.generation.github import (
    GitHubNotLinkedError,
    GitHubOwnershipError,
    PinnedTree,
    TreeEntry,
    verify_project_owner_repo,
)
from app.generation.llm import FakeLLMProvider
from app.generation.pipeline import run_full_generation_job
from app.rag.embeddings import FakeEmbeddingProvider
from app.rag.retrieval import search_sections
from app.usage.service import reserve_tokens_for_job


class _FakeGitHubClient:
    def __init__(
        self,
        *,
        owner_id: str = "424242",
        private: bool = False,
        commit_sha: str = "abc123pinned",
        files: dict[str, str] | None = None,
    ) -> None:
        self.owner_id = owner_id
        self.private = private
        self.commit_sha = commit_sha
        self.files = files or {"backend/app/main.py": "from fastapi import FastAPI\napp = FastAPI()\n"}

    async def verify_public_repo_owner(self, owner: str, repo: str, expected_owner_id: str) -> dict:
        if self.private:
            raise GitHubOwnershipError("Repository must be public")
        if self.owner_id != expected_owner_id:
            raise GitHubOwnershipError("Repository does not belong to the project owner's GitHub account")
        return {"private": False, "default_branch": "main", "owner": {"id": int(self.owner_id)}}

    async def fetch_pinned_tree(self, owner: str, repo: str, branch: str) -> PinnedTree:
        entries = [
            TreeEntry(path=p, sha=f"sha_{i}", size=len(txt.encode("utf-8")))
            for i, (p, txt) in enumerate(self.files.items())
        ]
        return PinnedTree(commit_sha=self.commit_sha, entries=entries, truncated=False)

    async def fetch_blob_text(self, owner: str, repo: str, blob_sha: str) -> str:
        idx = int(blob_sha.split("_", 1)[1])
        return list(self.files.values())[idx]


async def _cleanup(session_factory, user_ids: list[uuid.UUID]) -> None:
    async with session_factory() as db:
        proj_ids = list(
            (
                await db.execute(select(Project.id).where(Project.created_by.in_(user_ids)))
            ).scalars()
        )
        if proj_ids:
            await db.execute(delete(Project).where(Project.id.in_(proj_ids)))
        await db.execute(delete(User).where(User.id.in_(user_ids)))
        await db.commit()


async def _seed_github_project(
    session_factory,
    cipher: TokenCipher,
    *,
    tag: str,
    link_github: bool = True,
    owner_gh_id: str = "424242",
    balance: int = 50000,
    reserve: int = 25000,
):
    user_id = uuid.uuid4()
    async with session_factory() as db:
        user = User(
            id=user_id,
            email=f"pipe_{tag}_{user_id.hex[:6]}@test.chronodoc.local",
            name=f"Pipe {tag}",
            token_balance=balance,
        )
        db.add(user)
        await db.flush()
        if link_github:
            db.add(
                OAuthAccount(
                    user_id=user_id,
                    provider="github",
                    provider_user_id=owner_gh_id,
                    provider_email=user.email,
                    encrypted_access_token=cipher.encrypt("gho_secret_pipe_token"),
                )
            )
        proj = Project(
            created_by=user_id,
            name=f"Pipe {tag}",
            github_repo_url="https://github.com/alice/demo",
            default_branch="main",
        )
        db.add(proj)
        await db.flush()
        db.add(ProjectCollaborator(project_id=proj.id, user_id=user_id, role="owner"))

        job_id = None
        if reserve > 0:
            await reserve_tokens_for_job(
                db,
                user_id=user_id,
                project_id=proj.id,
                project_name=proj.name,
                amount=reserve,
                action="full_gen",
                model_name="fake-gemini-flash",
            )
            job = GenerationJob(
                project_id=proj.id,
                triggered_by=user_id,
                job_type="full_gen",
                status="queued",
                reserved_tokens=reserve,
            )
            db.add(job)
            await db.flush()
            job_id = job.id
        await db.commit()
        return user_id, proj.id, job_id


async def test_full_generation_pipeline_creates_docs_revisions_updates_sha_and_indexes_for_search():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    emb = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    llm = FakeLLMProvider(
        custom_markdown="# Overview\nChronodocFastAPI entrypoint sets up CORS and routers.\n\n## Endpoints\nExposes health endpoint.\n"
    )
    gh = _FakeGitHubClient(owner_id="424242", commit_sha="sha_pinned_999")
    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="ok")
        user_ids.append(user_id)

        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=gh,
            llm_provider=llm,
            embedding_provider=emb,
            max_token_cap=25000,
        )

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            proj = await db.get(Project, proj_id)
            user = await db.get(User, user_id)
            doc_count = (
                await db.execute(select(func.count()).select_from(Document).where(Document.project_id == proj_id))
            ).scalar_one()
            rev_count = (
                await db.execute(
                    select(func.count())
                    .select_from(SectionRevision)
                    .join(DocSection, DocSection.id == SectionRevision.section_id)
                    .where(DocSection.project_id == proj_id)
                )
            ).scalar_one()
            ledger_sum = (
                await db.execute(
                    select(func.coalesce(func.sum(TokenUsageLog.tokens_delta), 0)).where(
                        TokenUsageLog.user_id == user_id
                    )
                )
            ).scalar_one()

            assert job is not None and job.status == "completed"
            assert job.progress_pct == 100
            assert job.settled_at is not None
            assert proj is not None and proj.last_synced_commit_sha == "sha_pinned_999"
            assert doc_count >= 1
            assert rev_count >= 1
            assert user is not None and 25000 < user.token_balance < 50000
            assert user.token_balance - 50000 == ledger_sum

            # Newly generated docs are immediately searchable via Part 1 hybrid search
            hits = await search_sections(db, proj_id, "ChronodocFastAPI CORS", provider=emb, limit=3)
            assert hits and "ChronodocFastAPI" in hits[0].content
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_sanitizes_xss_in_generated_markdown():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    llm = FakeLLMProvider(
        custom_markdown="# Injected\nSafe text.\n\n<script>alert(1)</script>\n[bad](javascript:alert(2))\n"
    )
    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="xss")
        user_ids.append(user_id)

        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=_FakeGitHubClient(),
            llm_provider=llm,
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
        )

        async with SessionFactory() as db:
            contents = list(
                (await db.execute(select(DocSection.content).where(DocSection.project_id == proj_id))).scalars()
            )
            assert contents
            for text in contents:
                assert "<script" not in text.lower()
                assert "javascript:" not in text.lower()
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_refunds_unused_tokens_on_mid_job_llm_failure():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    llm = FakeLLMProvider(fail_on_generate=True)
    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="fail")
        user_ids.append(user_id)

        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=_FakeGitHubClient(),
            llm_provider=llm,
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
        )

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            user = await db.get(User, user_id)
            assert job is not None and job.status == "failed"
            assert job.settled_at is not None
            assert job.error_message and "gho_secret_pipe_token" not in job.error_message
            # Pass 1 spent a small fake amount, the rest of the 25000 hold was refunded
            assert user is not None and user.token_balance > 25000
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_fails_cleanly_on_toctou_ownership_change_after_transfer():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id, job_id = await _seed_github_project(
            SessionFactory, cipher, tag="toctou", owner_gh_id="424242"
        )
        user_ids.append(user_id)

        # Repo owner changed to 999999 between job enqueue and worker run
        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=_FakeGitHubClient(owner_id="999999"),
            llm_provider=FakeLLMProvider(),
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
        )

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            user = await db.get(User, user_id)
            assert job is not None and job.status == "failed"
            assert job.settled_at is not None
            assert user is not None and user.token_balance == 50000
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_verify_project_owner_repo_requires_linked_github_account():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id, _ = await _seed_github_project(
            SessionFactory, cipher, tag="nolink", link_github=False, reserve=0
        )
        user_ids.append(user_id)

        async with SessionFactory() as db:
            with pytest.raises(GitHubNotLinkedError):
                await verify_project_owner_repo(
                    db,
                    owner_user_id=user_id,
                    repo_url="https://github.com/alice/demo",
                    cipher=cipher,
                    github_client_factory=lambda _tok: _FakeGitHubClient(),
                )
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()
