import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.db.models import (
    GenerationJob,
    Project,
    ProjectCollaborator,
    TokenUsageLog,
    User,
)
from app.usage.service import (
    InsufficientTokensError,
    reconcile_stale_jobs,
    reserve_tokens_for_job,
    settle_job_tokens,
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


async def _seed_user_project(session_factory, *, tag: str, balance: int = 50000):
    user_id = uuid.uuid4()
    async with session_factory() as db:
        user = User(
            id=user_id,
            email=f"usage_{tag}_{user_id.hex[:6]}@test.chronodoc.local",
            name=f"Usage {tag}",
            token_balance=balance,
        )
        db.add(user)
        await db.flush()
        proj = Project(created_by=user_id, name=f"Proj {tag}")
        db.add(proj)
        await db.flush()
        db.add(ProjectCollaborator(project_id=proj.id, user_id=user_id, role="owner"))
        await db.commit()
        return user_id, proj.id


async def test_reserve_and_settle_reconciles_balance_and_ledger_sum():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id = await _seed_user_project(SessionFactory, tag="reconcile", balance=50000)
        user_ids.append(user_id)

        async with SessionFactory() as db:
            bal_after_hold = await reserve_tokens_for_job(
                db,
                user_id=user_id,
                project_id=proj_id,
                project_name="Proj reconcile",
                amount=25000,
                action="full_gen",
                model_name="gemini-2.5-flash",
            )
            assert bal_after_hold == 25000
            job = GenerationJob(
                project_id=proj_id,
                triggered_by=user_id,
                job_type="full_gen",
                status="running",
                reserved_tokens=25000,
            )
            db.add(job)
            await db.commit()
            job_id = job.id

        async with SessionFactory() as db:
            settled = await settle_job_tokens(
                db,
                job_id=job_id,
                actual_prompt_tokens=6000,
                actual_completion_tokens=2000,
                actual_total_tokens=8500,  # includes 500 thinking tokens
                model_name="gemini-2.5-flash",
                action="full_gen",
                final_status="completed",
            )
            assert settled is True
            await db.commit()

        async with SessionFactory() as db:
            user = await db.get(User, user_id)
            job_after = await db.get(GenerationJob, job_id)
            ledger_sum = (
                await db.execute(
                    select(func.coalesce(func.sum(TokenUsageLog.tokens_delta), 0)).where(
                        TokenUsageLog.user_id == user_id
                    )
                )
            ).scalar_one()

            assert user is not None and user.token_balance == 41500
            assert ledger_sum == -8500
            assert job_after is not None and job_after.settled_at is not None
            assert job_after.status == "completed"
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reserve_rejects_insufficient_balance_with_error():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id = await _seed_user_project(SessionFactory, tag="low", balance=10000)
        user_ids.append(user_id)

        async with SessionFactory() as db:
            with pytest.raises(InsufficientTokensError) as exc_info:
                await reserve_tokens_for_job(
                    db,
                    user_id=user_id,
                    project_id=proj_id,
                    project_name="Proj low",
                    amount=25000,
                    action="full_gen",
                )
            assert exc_info.value.required == 25000
            assert exc_info.value.available == 10000
            await db.rollback()

        async with SessionFactory() as db:
            user = await db.get(User, user_id)
            assert user is not None and user.token_balance == 10000
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_settle_clamps_overage_so_balance_never_goes_negative():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id = await _seed_user_project(SessionFactory, tag="clamp", balance=25000)
        user_ids.append(user_id)

        async with SessionFactory() as db:
            await reserve_tokens_for_job(
                db,
                user_id=user_id,
                project_id=proj_id,
                project_name="Proj clamp",
                amount=25000,
                action="full_gen",
            )
            job = GenerationJob(
                project_id=proj_id,
                triggered_by=user_id,
                job_type="full_gen",
                status="running",
                reserved_tokens=25000,
            )
            db.add(job)
            await db.commit()
            job_id = job.id

        # Actual tokens exceeded reserved cap while balance is 0 -> clamp cleanly
        async with SessionFactory() as db:
            settled = await settle_job_tokens(
                db,
                job_id=job_id,
                actual_prompt_tokens=20000,
                actual_completion_tokens=9000,
                actual_total_tokens=29000,
                model_name="gemini-2.5-flash",
                action="full_gen",
                final_status="completed",
            )
            assert settled is True
            await db.commit()

        async with SessionFactory() as db:
            user = await db.get(User, user_id)
            assert user is not None and user.token_balance == 0
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_concurrent_reserves_cannot_overdraw_balance():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id = await _seed_user_project(SessionFactory, tag="race", balance=30000)
        user_ids.append(user_id)

        barrier = asyncio.Barrier(2)

        async def worker() -> str:
            async with SessionFactory() as db:
                await db.execute(select(User.id).where(User.id == user_id))
                await barrier.wait()
                try:
                    await reserve_tokens_for_job(
                        db,
                        user_id=user_id,
                        project_id=proj_id,
                        project_name="Proj race",
                        amount=25000,
                        action="full_gen",
                    )
                    await db.commit()
                    return "ok"
                except InsufficientTokensError:
                    await db.rollback()
                    return "insufficient"

        outcomes = sorted(await asyncio.gather(worker(), worker()))
        assert outcomes == ["insufficient", "ok"]

        async with SessionFactory() as db:
            user = await db.get(User, user_id)
            assert user is not None and user.token_balance == 5000
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_concurrent_settlement_and_reconciler_never_double_refund():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id = await _seed_user_project(SessionFactory, tag="dbl", balance=50000)
        user_ids.append(user_id)
        old_ts = datetime.now(timezone.utc) - timedelta(hours=1)

        async with SessionFactory() as db:
            await reserve_tokens_for_job(
                db,
                user_id=user_id,
                project_id=proj_id,
                project_name="Proj dbl",
                amount=25000,
                action="full_gen",
            )
            job = GenerationJob(
                project_id=proj_id,
                triggered_by=user_id,
                job_type="full_gen",
                status="running",
                reserved_tokens=25000,
                created_at=old_ts,
            )
            db.add(job)
            await db.commit()
            job_id = job.id

        barrier = asyncio.Barrier(2)

        async def worker_settle() -> int:
            async with SessionFactory() as db:
                await barrier.wait()
                did = await settle_job_tokens(
                    db,
                    job_id=job_id,
                    actual_prompt_tokens=0,
                    actual_completion_tokens=0,
                    actual_total_tokens=0,
                    model_name="gemini-2.5-flash",
                    action="full_gen",
                    final_status="failed",
                    error_message="boom",
                )
                await db.commit()
                return 1 if did else 0

        async def worker_reconcile() -> int:
            async with SessionFactory() as db:
                await barrier.wait()
                count = await reconcile_stale_jobs(db, older_than_seconds=900)
                await db.commit()
                return count

        settled_total = sum(await asyncio.gather(worker_settle(), worker_reconcile()))
        assert settled_total == 1

        async with SessionFactory() as db:
            user = await db.get(User, user_id)
            ledger_sum = (
                await db.execute(
                    select(func.coalesce(func.sum(TokenUsageLog.tokens_delta), 0)).where(
                        TokenUsageLog.user_id == user_id
                    )
                )
            ).scalar_one()
            assert user is not None and user.token_balance == 50000
            assert ledger_sum == 0
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()


async def test_reconcile_stale_jobs_fails_orphaned_running_jobs_and_refunds_full_hold():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    user_ids: list[uuid.UUID] = []
    try:
        user_id, proj_id = await _seed_user_project(SessionFactory, tag="stale", balance=50000)
        user_ids.append(user_id)
        old_ts = datetime.now(timezone.utc) - timedelta(minutes=30)

        async with SessionFactory() as db:
            await reserve_tokens_for_job(
                db,
                user_id=user_id,
                project_id=proj_id,
                project_name="Proj stale",
                amount=25000,
                action="full_gen",
            )
            job = GenerationJob(
                project_id=proj_id,
                triggered_by=user_id,
                job_type="full_gen",
                status="running",
                reserved_tokens=25000,
                created_at=old_ts,
            )
            db.add(job)
            await db.commit()
            job_id = job.id

        async with SessionFactory() as db:
            count = await reconcile_stale_jobs(db, older_than_seconds=900)
            await db.commit()
            assert count == 1

        async with SessionFactory() as db:
            user = await db.get(User, user_id)
            job_after = await db.get(GenerationJob, job_id)
            assert user is not None and user.token_balance == 50000
            assert job_after is not None
            assert job_after.status == "failed"
            assert job_after.settled_at is not None
            assert job_after.finished_at is not None
    finally:
        await _cleanup(SessionFactory, user_ids)
        await engine.dispose()
