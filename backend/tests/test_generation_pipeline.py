import gc
import uuid
import warnings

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
from app.generation.llm import (
    DocPlanResult,
    FakeLLMProvider,
    GeneratedMarkdownResult,
    LLMTransientError,
    LLMUsage,
    PlannedDoc,
)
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


async def test_full_generation_pipeline_caps_prompt_chars_per_doc_with_truncation_marker():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    captured_files_calls: list[dict[str, str]] = []

    class _SpyPlanAndGenLLM(FakeLLMProvider):
        async def plan_docs(self, repo_map: str, max_docs: int = 8) -> DocPlanResult:
            return DocPlanResult(
                docs=[
                    PlannedDoc(
                        title="Big Files",
                        slug="big-files",
                        summary="Covers large modules.",
                        files_to_read=["src/big_a.py", "src/big_b.py"],
                    )
                ],
                usage=LLMUsage(prompt_tokens=100, completion_tokens=40, total_tokens=140),
            )

        async def generate_doc_markdown(
            self,
            doc: PlannedDoc,
            files: dict[str, str],
            *,
            max_output_tokens: int = 4096,
        ) -> GeneratedMarkdownResult:
            captured_files_calls.append(dict(files))
            return GeneratedMarkdownResult(
                content="# Big Files\nSummarized safely.\n",
                usage=LLMUsage(prompt_tokens=150, completion_tokens=50, total_tokens=200),
            )

    gh = _FakeGitHubClient(
        files={
            "src/big_a.py": "A" * 8000,
            "src/big_b.py": "B" * 8000,
        }
    )
    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="cap")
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
            llm_provider=_SpyPlanAndGenLLM(),
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
            max_chars_per_doc=2000,
        )

        assert len(captured_files_calls) == 1
        total_chars = sum(len(v) for v in captured_files_calls[0].values())
        assert total_chars <= 2000
        assert any("truncat" in v.lower() for v in captured_files_calls[0].values())
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_paces_between_docs_for_big_repos():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    recorded_sleeps: list[float] = []
    events: list[str] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)
        events.append(f"sleep:{delay}")

    files = {f"src/mod_{i}.py": f"val = {i}\n" for i in range(5)}

    class _MultiDocLLM(FakeLLMProvider):
        async def plan_docs(self, repo_map: str, max_docs: int = 8) -> DocPlanResult:
            docs = [
                PlannedDoc(
                    title=f"Doc {i + 1}",
                    slug=f"doc-{i + 1}",
                    summary=f"Summary {i + 1}",
                    files_to_read=[f"src/mod_{i}.py"],
                )
                for i in range(5)
            ]
            return DocPlanResult(
                docs=docs[:max_docs],
                usage=LLMUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            )

        async def generate_doc_markdown(
            self,
            doc: PlannedDoc,
            files: dict[str, str],
            *,
            max_output_tokens: int = 4096,
        ) -> GeneratedMarkdownResult:
            events.append(f"gen:{doc.slug}")
            return GeneratedMarkdownResult(
                content=f"# {doc.title}\nBody for {doc.slug}.\n",
                usage=LLMUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            )

    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="pace")
        user_ids.append(user_id)

        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=_FakeGitHubClient(files=files),
            llm_provider=_MultiDocLLM(),
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
            inter_doc_delay_seconds=1.5,
            sleep_fn=fake_sleep,
        )

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            doc_count = (
                await db.execute(
                    select(func.count()).select_from(Document).where(Document.project_id == proj_id)
                )
            ).scalar_one()
            assert job is not None and job.status == "completed"
            assert doc_count == 5

        assert recorded_sleeps == [1.5, 1.5, 1.5, 1.5]
        assert events == [
            "gen:doc-1",
            "sleep:1.5",
            "gen:doc-2",
            "sleep:1.5",
            "gen:doc-3",
            "sleep:1.5",
            "gen:doc-4",
            "sleep:1.5",
            "gen:doc-5",
        ]
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_skips_pacing_for_small_repos():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    files = {f"src/mod_{i}.py": f"val = {i}\n" for i in range(3)}

    class _SmallRepoLLM(FakeLLMProvider):
        async def plan_docs(self, repo_map: str, max_docs: int = 8) -> DocPlanResult:
            docs = [
                PlannedDoc(
                    title=f"Doc {i + 1}",
                    slug=f"doc-{i + 1}",
                    summary=f"Summary {i + 1}",
                    files_to_read=[f"src/mod_{i}.py"],
                )
                for i in range(3)
            ]
            return DocPlanResult(
                docs=docs[:max_docs],
                usage=LLMUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            )

        async def generate_doc_markdown(
            self,
            doc: PlannedDoc,
            files: dict[str, str],
            *,
            max_output_tokens: int = 4096,
        ) -> GeneratedMarkdownResult:
            return GeneratedMarkdownResult(
                content=f"# {doc.title}\nBody for {doc.slug}.\n",
                usage=LLMUsage(prompt_tokens=100, completion_tokens=50, total_tokens=150),
            )

    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="small")
        user_ids.append(user_id)

        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=_FakeGitHubClient(files=files),
            llm_provider=_SmallRepoLLM(),
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
            inter_doc_delay_seconds=1.5,
            sleep_fn=fake_sleep,
        )

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            doc_count = (
                await db.execute(
                    select(func.count()).select_from(Document).where(Document.project_id == proj_id)
                )
            ).scalar_one()
            assert job is not None and job.status == "completed"
            assert doc_count == 3

        assert recorded_sleeps == []
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_partial_save_records_skipped_doc_and_settles_spent_tokens():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    files = {
        "a.py": "def alpha(): pass\n",
        "b.py": "def beta(): pass\n",
        "c.py": "def gamma(): pass\n",
    }

    class _PartialFailLLM(FakeLLMProvider):
        async def plan_docs(self, repo_map: str, max_docs: int = 8) -> DocPlanResult:
            return DocPlanResult(
                docs=[
                    PlannedDoc(
                        title="Overview",
                        slug="overview",
                        summary="Overview doc.",
                        files_to_read=["a.py"],
                    ),
                    PlannedDoc(
                        title="API Reference",
                        slug="api-reference",
                        summary="API doc.",
                        files_to_read=["b.py"],
                    ),
                    PlannedDoc(
                        title="Deployment",
                        slug="deployment",
                        summary="Deployment doc.",
                        files_to_read=["c.py"],
                    ),
                ],
                usage=LLMUsage(prompt_tokens=120, completion_tokens=60, total_tokens=180),
            )

        async def generate_doc_markdown(
            self,
            doc: PlannedDoc,
            files: dict[str, str],
            *,
            max_output_tokens: int = 4096,
        ) -> GeneratedMarkdownResult:
            if doc.slug == "overview":
                return GeneratedMarkdownResult(
                    content="# Overview\nAlpha module.\n",
                    usage=LLMUsage(prompt_tokens=200, completion_tokens=100, total_tokens=300),
                )
            if doc.slug == "api-reference":
                raise LLMTransientError("Gemini 503 overloaded")
            return GeneratedMarkdownResult(
                content="# Deployment\nGamma module.\n",
                usage=LLMUsage(prompt_tokens=250, completion_tokens=150, total_tokens=400),
            )

    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="partial")
        user_ids.append(user_id)

        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=_FakeGitHubClient(files=files),
            llm_provider=_PartialFailLLM(),
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
        )

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            user = await db.get(User, user_id)
            slugs = set(
                (
                    await db.execute(select(Document.slug).where(Document.project_id == proj_id))
                ).scalars()
            )
            settle_log = (
                await db.execute(
                    select(TokenUsageLog).where(
                        TokenUsageLog.user_id == user_id,
                        TokenUsageLog.action == "full_gen_settle",
                    )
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
            assert slugs == {"overview", "deployment"}

            assert settle_log.prompt_tokens == 570
            assert settle_log.completion_tokens == 310
            assert settle_log.details is not None
            assert settle_log.details["actual_total_tokens"] == 880
            skipped = settle_log.details.get("skipped_docs")
            assert isinstance(skipped, list) and len(skipped) == 1
            assert skipped[0]["slug"] == "api-reference"
            assert skipped[0]["title"] == "API Reference"
            assert "503" in skipped[0]["reason"]

            assert user is not None and user.token_balance == 49120
            assert ledger_sum == -880
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_marks_failed_and_refunds_when_all_docs_fail():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    attempted: list[str] = []

    files = {
        "a.py": "def alpha(): pass\n",
        "b.py": "def beta(): pass\n",
    }

    class _AllFailLLM(FakeLLMProvider):
        async def plan_docs(self, repo_map: str, max_docs: int = 8) -> DocPlanResult:
            return DocPlanResult(
                docs=[
                    PlannedDoc(
                        title="Doc 1",
                        slug="doc-1",
                        summary="First doc.",
                        files_to_read=["a.py"],
                    ),
                    PlannedDoc(
                        title="Doc 2",
                        slug="doc-2",
                        summary="Second doc.",
                        files_to_read=["b.py"],
                    ),
                ],
                usage=LLMUsage(prompt_tokens=120, completion_tokens=60, total_tokens=180),
            )

        async def generate_doc_markdown(
            self,
            doc: PlannedDoc,
            files: dict[str, str],
            *,
            max_output_tokens: int = 4096,
        ) -> GeneratedMarkdownResult:
            attempted.append(doc.slug)
            raise LLMTransientError("upstream 503")

    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="allfail")
        user_ids.append(user_id)

        await run_full_generation_job(
            SessionFactory,
            job_id=job_id,
            project_id=proj_id,
            actor_id=user_id,
            repo_url="https://github.com/alice/demo",
            branch="main",
            expected_owner_id="424242",
            github_client=_FakeGitHubClient(files=files),
            llm_provider=_AllFailLLM(),
            embedding_provider=FakeEmbeddingProvider(),
            max_token_cap=25000,
        )

        assert attempted == ["doc-1", "doc-2"]

        async with SessionFactory() as db:
            job = await db.get(GenerationJob, job_id)
            user = await db.get(User, user_id)
            doc_count = (
                await db.execute(
                    select(func.count()).select_from(Document).where(Document.project_id == proj_id)
                )
            ).scalar_one()
            settle_log = (
                await db.execute(
                    select(TokenUsageLog).where(
                        TokenUsageLog.user_id == user_id,
                        TokenUsageLog.action == "full_gen_settle",
                    )
                )
            ).scalar_one()

            assert job is not None and job.status == "failed"
            assert job.settled_at is not None
            assert job.error_message
            assert doc_count == 0
            assert user is not None and user.token_balance == 49820
            skipped = settle_log.details.get("skipped_docs") if settle_log.details else None
            assert isinstance(skipped, list)
            assert [item["slug"] for item in skipped] == ["doc-1", "doc-2"]
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_full_generation_pipeline_settles_completed_before_reindex_without_pending_task_warnings():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []

    class _ProbingEmbeddingProvider(FakeEmbeddingProvider):
        def __init__(self, sf, target_job_id: uuid.UUID) -> None:
            super().__init__(model_name="gemini-embedding-001")
            self._sf = sf
            self._target_job_id = target_job_id
            self.job_snapshots: list[tuple[str, int, bool]] = []

        async def embed_documents(self, texts: list[str]) -> list[list[float]]:
            async with self._sf() as db:
                job = await db.get(GenerationJob, self._target_job_id)
                assert job is not None
                self.job_snapshots.append((job.status, job.progress_pct, job.settled_at is not None))
            return await super().embed_documents(texts)

    try:
        user_id, proj_id, job_id = await _seed_github_project(SessionFactory, cipher, tag="decouple")
        user_ids.append(user_id)
        emb = _ProbingEmbeddingProvider(SessionFactory, job_id)

        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            await run_full_generation_job(
                SessionFactory,
                job_id=job_id,
                project_id=proj_id,
                actor_id=user_id,
                repo_url="https://github.com/alice/demo",
                branch="main",
                expected_owner_id="424242",
                github_client=_FakeGitHubClient(),
                llm_provider=FakeLLMProvider(),
                embedding_provider=emb,
                max_token_cap=25000,
            )
            gc.collect()

        assert len(emb.job_snapshots) >= 1
        assert emb.job_snapshots[0] == ("completed", 100, True)
        assert not any(
            "Task was destroyed but it is pending" in str(w.message) for w in caught
        )
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()
