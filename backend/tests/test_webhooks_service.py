import uuid

from cryptography.fernet import Fernet
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.security import TokenCipher
from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    GenerationJob,
    GithubWebhookEvent,
    OAuthAccount,
    PendingUpdate,
    Project,
    ProjectCollaborator,
    SectionChunk,
    TokenUsageLog,
    User,
)
from app.generation.github import CompareDiffResult
from app.generation.llm import FakeLLMProvider
from app.rag.diff_query import DiffFile
from app.rag.embeddings import FakeEmbeddingProvider
from app.webhooks.service import claim_webhook_delivery, run_webhook_sync_job


class _FakeWebhookGitHubClient:
    def __init__(
        self,
        *,
        owner_id: str = "424242",
        files: list[DiffFile] | None = None,
        compare_status: str = "ahead",
    ) -> None:
        self.owner_id = owner_id
        self.files = (
            files
            if files is not None
            else [
                DiffFile(
                    path="backend/app/documents/markdown.py",
                    status="modified",
                    patch="@@ -1,2 +1,2 @@\n+MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024\n",
                )
            ]
        )
        self.compare_status = compare_status
        self.seen_calls: list[tuple[str | None, str, bool]] = []

    async def verify_public_repo_owner(self, owner: str, repo: str, expected_owner_id: str) -> dict:
        return {"private": False, "default_branch": "main", "owner": {"id": int(self.owner_id)}}

    async def fetch_compare_diff(
        self,
        owner: str,
        repo: str,
        base_sha: str | None,
        head_sha: str,
        *,
        forced: bool = False,
    ) -> CompareDiffResult:
        self.seen_calls.append((base_sha, head_sha, forced))
        used_fallback = forced or not base_sha or base_sha == "0" * 40
        return CompareDiffResult(
            status=self.compare_status,
            files=self.files,
            used_fallback=used_fallback,
        )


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


async def _seed_wh_project(
    SessionFactory,
    cipher: TokenCipher,
    *,
    tag: str,
    owner_balance: int = 50000,
    last_synced_sha: str | None = "base000",
    add_manual: bool = False,
):
    emb = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    user_id = uuid.uuid4()
    async with SessionFactory() as db:
        owner = User(
            id=user_id,
            email=f"whs_{tag}_{user_id.hex[:6]}@test.chronodoc.local",
            name="Owner",
            token_balance=owner_balance,
        )
        db.add(owner)
        await db.flush()
        db.add(
            OAuthAccount(
                user_id=owner.id,
                provider="github",
                provider_user_id="424242",
                provider_email=owner.email,
                encrypted_access_token=cipher.encrypt("gho_wh_secret_tok"),
            )
        )
        proj = Project(
            created_by=owner.id,
            name=f"WH {tag}",
            github_repo_url="https://github.com/alice/demo",
            default_branch="main",
            last_synced_commit_sha=last_synced_sha,
        )
        db.add(proj)
        await db.flush()
        db.add(ProjectCollaborator(project_id=proj.id, user_id=owner.id, role="owner"))

        doc = Document(project_id=proj.id, title="Imports", slug="imports")
        db.add(doc)
        await db.flush()
        sec_auto = DocSection(
            document_id=doc.id,
            project_id=proj.id,
            heading="Upload Limits",
            position=100,
            content="MAX_IMPORT_FILE_BYTES limits Markdown upload size.",
            version=1,
            sync_mode="auto",
        )
        db.add(sec_auto)
        await db.flush()
        ct_auto = f"Document: Imports | Section: Upload Limits\n\n{sec_auto.content}"
        db.add(
            SectionChunk(
                section_id=sec_auto.id,
                project_id=proj.id,
                chunk_index=0,
                chunk_text=ct_auto,
                embedding=(await emb.embed_documents([ct_auto]))[0],
                model_name="gemini-embedding-001",
            )
        )

        sec_manual_id = None
        if add_manual:
            sec_manual = DocSection(
                document_id=doc.id,
                project_id=proj.id,
                heading="Manual Notes",
                position=200,
                content="MAX_IMPORT_FILE_BYTES limits Markdown upload size.",
                version=1,
                sync_mode="manual",
            )
            db.add(sec_manual)
            await db.flush()
            sec_manual_id = sec_manual.id
            ct_m = f"Document: Imports | Section: Manual Notes\n\n{sec_manual.content}"
            db.add(
                SectionChunk(
                    section_id=sec_manual.id,
                    project_id=proj.id,
                    chunk_index=0,
                    chunk_text=ct_m,
                    embedding=(await emb.embed_documents([ct_m]))[0],
                    model_name="gemini-embedding-001",
                )
            )
        await db.commit()
        return owner.id, proj.id, sec_auto.id, sec_manual_id


async def test_run_webhook_sync_creates_pending_update_advances_sha_and_bills_owner():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    emb = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    llm = FakeLLMProvider(custom_markdown="Updated upload limit guidance.")
    try:
        owner_id, proj_id, sec_id, _ = await _seed_wh_project(SessionFactory, cipher, tag="ok")
        user_ids.append(owner_id)
        async with SessionFactory() as db:
            ev_id = await claim_webhook_delivery(
                db, project_id=proj_id, delivery_id="d-ok", commit_sha="head111"
            )
            await db.commit()

        await run_webhook_sync_job(
            SessionFactory,
            event_id=ev_id,
            project_id=proj_id,
            before_sha="base000",
            after_sha="head111",
            commit_messages=["Update MAX_IMPORT_FILE_BYTES"],
            forced=False,
            cipher=cipher,
            github_client_factory=lambda _t: _FakeWebhookGitHubClient(),
            llm_provider=llm,
            embedding_provider=emb,
            max_token_cap=6000,
            max_sections=5,
        )

        async with SessionFactory() as db:
            ev = await db.get(GithubWebhookEvent, ev_id)
            proj = await db.get(Project, proj_id)
            owner = await db.get(User, owner_id)
            upd = (
                await db.execute(select(PendingUpdate).where(PendingUpdate.section_id == sec_id))
            ).scalar_one()
            job = (
                await db.execute(
                    select(GenerationJob).where(
                        GenerationJob.project_id == proj_id,
                        GenerationJob.job_type == "webhook_sync",
                    )
                )
            ).scalar_one()
            ledger_sum = (
                await db.execute(
                    select(func.coalesce(func.sum(TokenUsageLog.tokens_delta), 0)).where(
                        TokenUsageLog.user_id == owner_id
                    )
                )
            ).scalar_one()

            assert ev is not None and ev.status == "processed"
            assert proj is not None and proj.last_synced_commit_sha == "head111"
            assert upd.status == "pending" and upd.base_version == 1 and upd.commit_sha == "head111"
            assert job.status == "completed" and job.settled_at is not None
            assert owner is not None and owner.token_balance < 50000
            assert owner.token_balance - 50000 == ledger_sum
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_second_push_supersedes_prior_pending_update_and_leaves_manual_section_untouched():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    emb = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    try:
        owner_id, proj_id, auto_id, manual_id = await _seed_wh_project(
            SessionFactory, cipher, tag="sup", add_manual=True
        )
        user_ids.append(owner_id)

        for idx, sha in enumerate(("head1", "head2"), start=1):
            async with SessionFactory() as db:
                ev_id = await claim_webhook_delivery(
                    db, project_id=proj_id, delivery_id=f"d-{idx}", commit_sha=sha
                )
                await db.commit()
            await run_webhook_sync_job(
                SessionFactory,
                event_id=ev_id,
                project_id=proj_id,
                before_sha="base000" if idx == 1 else "head1",
                after_sha=sha,
                commit_messages=[f"Commit {idx} for MAX_IMPORT_FILE_BYTES"],
                forced=False,
                cipher=cipher,
                github_client_factory=lambda _t: _FakeWebhookGitHubClient(),
                llm_provider=FakeLLMProvider(custom_markdown=f"Proposal {idx}"),
                embedding_provider=emb,
                max_token_cap=6000,
                max_sections=5,
            )

        async with SessionFactory() as db:
            auto_rows = list(
                (
                    await db.execute(
                        select(PendingUpdate)
                        .where(PendingUpdate.section_id == auto_id)
                        .order_by(PendingUpdate.created_at.asc())
                    )
                ).scalars()
            )
            by_sha = {r.commit_sha: r.status for r in auto_rows}
            assert by_sha == {"head1": "superseded", "head2": "pending"}

            manual_count = (
                await db.execute(
                    select(func.count())
                    .select_from(PendingUpdate)
                    .where(PendingUpdate.section_id == manual_id)
                )
            ).scalar_one()
            assert manual_count == 0
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_markdown_imported_project_with_null_last_synced_sha_falls_back_to_before_after():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    gh = _FakeWebhookGitHubClient()
    try:
        owner_id, proj_id, _auto_id, _ = await _seed_wh_project(
            SessionFactory, cipher, tag="nullsha", last_synced_sha=None
        )
        user_ids.append(owner_id)
        async with SessionFactory() as db:
            ev_id = await claim_webhook_delivery(
                db, project_id=proj_id, delivery_id="d-null", commit_sha="after1"
            )
            await db.commit()

        await run_webhook_sync_job(
            SessionFactory,
            event_id=ev_id,
            project_id=proj_id,
            before_sha="before0",
            after_sha="after1",
            commit_messages=["Update MAX_IMPORT_FILE_BYTES"],
            forced=False,
            cipher=cipher,
            github_client_factory=lambda _t: gh,
            llm_provider=FakeLLMProvider(),
            embedding_provider=FakeEmbeddingProvider(model_name="gemini-embedding-001"),
            max_token_cap=6000,
            max_sections=5,
        )
        assert gh.seen_calls == [("before0", "after1", False)]
        async with SessionFactory() as db:
            proj = await db.get(Project, proj_id)
            assert proj is not None and proj.last_synced_commit_sha == "after1"
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_forced_push_falls_back_to_single_commit_diff_and_sanitizes_xss():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    gh = _FakeWebhookGitHubClient()
    llm = FakeLLMProvider(
        custom_markdown="Updated <script>alert(1)</script> [click](javascript:alert(2))"
    )
    try:
        owner_id, proj_id, sec_id, _ = await _seed_wh_project(SessionFactory, cipher, tag="force")
        user_ids.append(owner_id)
        async with SessionFactory() as db:
            ev_id = await claim_webhook_delivery(
                db, project_id=proj_id, delivery_id="d-force", commit_sha="forcedsha"
            )
            await db.commit()

        await run_webhook_sync_job(
            SessionFactory,
            event_id=ev_id,
            project_id=proj_id,
            before_sha="oldsha",
            after_sha="forcedsha",
            commit_messages=["Force push MAX_IMPORT_FILE_BYTES"],
            forced=True,
            cipher=cipher,
            github_client_factory=lambda _t: gh,
            llm_provider=llm,
            embedding_provider=FakeEmbeddingProvider(model_name="gemini-embedding-001"),
            max_token_cap=6000,
            max_sections=5,
        )
        assert gh.seen_calls[0][2] is True
        async with SessionFactory() as db:
            upd = (
                await db.execute(select(PendingUpdate).where(PendingUpdate.section_id == sec_id))
            ).scalar_one()
            assert "<script" not in upd.proposed_content.lower()
            assert "javascript:" not in upd.proposed_content.lower()
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_non_doc_or_unrelated_push_marks_skipped_with_zero_llm_calls_and_zero_token_spend():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    calls = 0

    class _NoCallLLM(FakeLLMProvider):
        async def regenerate_section_markdown(self, **kwargs):
            nonlocal calls
            calls += 1
            return await super().regenerate_section_markdown(**kwargs)

    gh = _FakeWebhookGitHubClient(
        files=[DiffFile(path=".github/workflows/ci.yml", status="modified", patch="+name: CI")]
    )
    try:
        owner_id, proj_id, _sec_id, _ = await _seed_wh_project(SessionFactory, cipher, tag="skip")
        user_ids.append(owner_id)
        async with SessionFactory() as db:
            ev_id = await claim_webhook_delivery(
                db, project_id=proj_id, delivery_id="d-skip", commit_sha="skipsha"
            )
            await db.commit()

        await run_webhook_sync_job(
            SessionFactory,
            event_id=ev_id,
            project_id=proj_id,
            before_sha="base000",
            after_sha="skipsha",
            commit_messages=["chore: tweak CI"],
            forced=False,
            cipher=cipher,
            github_client_factory=lambda _t: gh,
            llm_provider=_NoCallLLM(),
            embedding_provider=FakeEmbeddingProvider(model_name="gemini-embedding-001"),
            max_token_cap=6000,
            max_sections=5,
        )
        assert calls == 0
        async with SessionFactory() as db:
            ev = await db.get(GithubWebhookEvent, ev_id)
            owner = await db.get(User, owner_id)
            assert ev is not None and ev.status == "skipped"
            assert owner is not None and owner.token_balance == 50000
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_owner_out_of_tokens_marks_delivery_skipped_without_crashing():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    try:
        owner_id, proj_id, _sec_id, _ = await _seed_wh_project(
            SessionFactory, cipher, tag="broke", owner_balance=100
        )
        user_ids.append(owner_id)
        async with SessionFactory() as db:
            ev_id = await claim_webhook_delivery(
                db, project_id=proj_id, delivery_id="d-broke", commit_sha="sha1"
            )
            await db.commit()

        await run_webhook_sync_job(
            SessionFactory,
            event_id=ev_id,
            project_id=proj_id,
            before_sha="base000",
            after_sha="sha1",
            commit_messages=["Update MAX_IMPORT_FILE_BYTES"],
            forced=False,
            cipher=cipher,
            github_client_factory=lambda _t: _FakeWebhookGitHubClient(),
            llm_provider=FakeLLMProvider(),
            embedding_provider=FakeEmbeddingProvider(model_name="gemini-embedding-001"),
            max_token_cap=6000,
            max_sections=5,
        )
        async with SessionFactory() as db:
            ev = await db.get(GithubWebhookEvent, ev_id)
            owner = await db.get(User, owner_id)
            assert ev is not None and ev.status == "skipped"
            assert owner is not None and owner.token_balance == 100
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_transient_llm_failure_marks_failed_refunds_owner_and_redeliver_succeeds():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    cipher = TokenCipher(Fernet.generate_key().decode("ascii"))
    user_ids: list[uuid.UUID] = []
    emb = FakeEmbeddingProvider(model_name="gemini-embedding-001")
    try:
        owner_id, proj_id, _sec_id, _ = await _seed_wh_project(SessionFactory, cipher, tag="retry")
        user_ids.append(owner_id)
        async with SessionFactory() as db:
            ev_id = await claim_webhook_delivery(
                db, project_id=proj_id, delivery_id="d-retry", commit_sha="shaR"
            )
            await db.commit()

        # First run fails -> event 'failed', owner refunded in full
        await run_webhook_sync_job(
            SessionFactory,
            event_id=ev_id,
            project_id=proj_id,
            before_sha="base000",
            after_sha="shaR",
            commit_messages=["Update MAX_IMPORT_FILE_BYTES"],
            forced=False,
            cipher=cipher,
            github_client_factory=lambda _t: _FakeWebhookGitHubClient(),
            llm_provider=FakeLLMProvider(fail_on_generate=True),
            embedding_provider=emb,
            max_token_cap=6000,
            max_sections=5,
        )
        async with SessionFactory() as db:
            ev = await db.get(GithubWebhookEvent, ev_id)
            owner = await db.get(User, owner_id)
            assert ev is not None and ev.status == "failed"
            assert ev.error_message and "gho_wh_secret_tok" not in ev.error_message
            assert owner is not None and owner.token_balance == 50000

        # Reclaim & retry succeeds
        async with SessionFactory() as db:
            reclaimed = await claim_webhook_delivery(
                db, project_id=proj_id, delivery_id="d-retry", commit_sha="shaR"
            )
            await db.commit()
            assert reclaimed == ev_id

        await run_webhook_sync_job(
            SessionFactory,
            event_id=ev_id,
            project_id=proj_id,
            before_sha="base000",
            after_sha="shaR",
            commit_messages=["Update MAX_IMPORT_FILE_BYTES"],
            forced=False,
            cipher=cipher,
            github_client_factory=lambda _t: _FakeWebhookGitHubClient(),
            llm_provider=FakeLLMProvider(custom_markdown="Recovered proposal."),
            embedding_provider=emb,
            max_token_cap=6000,
            max_sections=5,
        )
        async with SessionFactory() as db:
            ev2 = await db.get(GithubWebhookEvent, ev_id)
            assert ev2 is not None and ev2.status == "processed"
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()
