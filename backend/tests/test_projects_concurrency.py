import asyncio
import uuid

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.service import create_session
from app.config import settings
from app.db.models import Project, ProjectCollaborator, ProjectDeletion, User
from app.db.session import get_db
from app.main import app
from app.projects.schemas import ProjectCreate
from app.projects.service import (
    DeletionLimitReachedError,
    ProjectLimitReachedError,
    create_project,
    delete_project,
)


async def _cleanup_committed(session_factory, user_ids: list[uuid.UUID]) -> None:
    async with session_factory() as db:
        proj_ids = list(
            (
                await db.execute(
                    select(Project.id).where(Project.created_by.in_(user_ids))
                )
            ).scalars()
        )
        if proj_ids:
            await db.execute(delete(Project).where(Project.id.in_(proj_ids)))
        await db.execute(delete(User).where(User.id.in_(user_ids)))
        await db.commit()


async def test_concurrent_create_with_one_existing_allows_only_one_more():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    tag = uuid.uuid4().hex[:10]
    user_id = uuid.uuid4()

    try:
        async with SessionFactory() as setup_db:
            user = User(id=user_id, email=f"race_c1_{tag}@test.chronodoc.local", name="Race 1")
            setup_db.add(user)
            await setup_db.flush()
            p1 = Project(created_by=user_id, name="Existing 1")
            setup_db.add(p1)
            await setup_db.flush()
            setup_db.add(ProjectCollaborator(project_id=p1.id, user_id=user_id, role="owner"))
            await setup_db.commit()

        barrier = asyncio.Barrier(2)

        async def worker(idx: int):
            async with SessionFactory() as db:
                u = await db.get(User, user_id)
                await barrier.wait()
                proj = await create_project(db, u, ProjectCreate(name=f"Concurrent {idx}"))
                await db.commit()
                return proj.id

        results = await asyncio.gather(worker(1), worker(2), return_exceptions=True)
        successes = [r for r in results if isinstance(r, uuid.UUID)]
        errors = [r for r in results if isinstance(r, ProjectLimitReachedError)]

        assert len(successes) == 1, f"Expected 1 success, got results={results}"
        assert len(errors) == 1, f"Expected 1 ProjectLimitReachedError, got results={results}"

        async with SessionFactory() as check_db:
            total = (
                await check_db.execute(
                    select(func.count())
                    .select_from(ProjectCollaborator)
                    .where(ProjectCollaborator.user_id == user_id)
                )
            ).scalar_one()
            assert total == 2
    finally:
        await _cleanup_committed(SessionFactory, [user_id])
        await engine.dispose()


async def test_concurrent_five_creates_from_zero_allows_only_two():
    engine = create_async_engine(settings.database_url, pool_size=8, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    tag = uuid.uuid4().hex[:10]
    user_id = uuid.uuid4()

    try:
        async with SessionFactory() as setup_db:
            setup_db.add(
                User(id=user_id, email=f"race_c5_{tag}@test.chronodoc.local", name="Race 5")
            )
            await setup_db.commit()

        barrier = asyncio.Barrier(5)

        async def worker(idx: int):
            async with SessionFactory() as db:
                u = await db.get(User, user_id)
                await barrier.wait()
                proj = await create_project(db, u, ProjectCreate(name=f"Burst {idx}"))
                await db.commit()
                return proj.id

        results = await asyncio.gather(*(worker(i) for i in range(5)), return_exceptions=True)
        successes = [r for r in results if isinstance(r, uuid.UUID)]
        errors = [r for r in results if isinstance(r, ProjectLimitReachedError)]

        assert len(successes) == 2, f"Expected 2 successes, got results={results}"
        assert len(errors) == 3, f"Expected 3 limit errors, got results={results}"

        async with SessionFactory() as check_db:
            total = (
                await check_db.execute(
                    select(func.count())
                    .select_from(ProjectCollaborator)
                    .where(ProjectCollaborator.user_id == user_id)
                )
            ).scalar_one()
            assert total == 2
    finally:
        await _cleanup_committed(SessionFactory, [user_id])
        await engine.dispose()


async def test_concurrent_deletes_at_one_used_allows_only_one_more():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    tag = uuid.uuid4().hex[:10]
    user_id = uuid.uuid4()

    try:
        async with SessionFactory() as setup_db:
            user = User(id=user_id, email=f"race_del_{tag}@test.chronodoc.local", name="Race Del")
            setup_db.add(user)
            await setup_db.flush()
            p1 = Project(created_by=user_id, name="Del Target 1")
            p2 = Project(created_by=user_id, name="Del Target 2")
            setup_db.add_all([p1, p2])
            await setup_db.flush()
            setup_db.add_all(
                [
                    ProjectCollaborator(project_id=p1.id, user_id=user_id, role="owner"),
                    ProjectCollaborator(project_id=p2.id, user_id=user_id, role="owner"),
                    ProjectDeletion(user_id=user_id, project_name="Already Deleted 1"),
                ]
            )
            await setup_db.commit()
            p1_id, p2_id = p1.id, p2.id

        barrier = asyncio.Barrier(2)

        async def worker(pid: uuid.UUID):
            async with SessionFactory() as db:
                u = await db.get(User, user_id)
                p = await db.get(Project, pid)
                await barrier.wait()
                await delete_project(db, u, p)
                await db.commit()
                return pid

        results = await asyncio.gather(worker(p1_id), worker(p2_id), return_exceptions=True)
        successes = [r for r in results if isinstance(r, uuid.UUID)]
        errors = [r for r in results if isinstance(r, DeletionLimitReachedError)]

        assert len(successes) == 1, f"Expected 1 deletion success, got results={results}"
        assert len(errors) == 1, f"Expected 1 DeletionLimitReachedError, got results={results}"

        async with SessionFactory() as check_db:
            del_total = (
                await check_db.execute(
                    select(func.count())
                    .select_from(ProjectDeletion)
                    .where(ProjectDeletion.user_id == user_id)
                )
            ).scalar_one()
            assert del_total == 2
    finally:
        await _cleanup_committed(SessionFactory, [user_id])
        await engine.dispose()


async def test_double_click_delete_on_same_project_returns_one_204_and_one_404():
    engine = create_async_engine(settings.database_url, pool_size=5, max_overflow=5)
    SessionFactory = async_sessionmaker(engine, expire_on_commit=False)
    tag = uuid.uuid4().hex[:10]
    user_id = uuid.uuid4()

    async def override_real_db():
        async with SessionFactory() as session:
            yield session

    app.dependency_overrides[get_db] = override_real_db
    try:
        async with SessionFactory() as setup_db:
            user = User(id=user_id, email=f"race_dbl_{tag}@test.chronodoc.local", name="Race Dbl")
            setup_db.add(user)
            await setup_db.flush()
            p1 = Project(created_by=user_id, name="Double Click Target")
            setup_db.add(p1)
            await setup_db.flush()
            setup_db.add(ProjectCollaborator(project_id=p1.id, user_id=user_id, role="owner"))
            raw_token = await create_session(setup_db, user_id)
            await setup_db.commit()
            p1_id = p1.id

        async def fire_delete():
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
            ) as client:
                client.cookies.set(settings.session_cookie_name, raw_token)
                resp = await client.delete(f"/projects/{p1_id}")
                return resp.status_code

        statuses = sorted(await asyncio.gather(fire_delete(), fire_delete()))
        assert statuses == [204, 404], f"Expected [204, 404], got {statuses}"

        async with SessionFactory() as check_db:
            del_total = (
                await check_db.execute(
                    select(func.count())
                    .select_from(ProjectDeletion)
                    .where(ProjectDeletion.user_id == user_id)
                )
            ).scalar_one()
            assert del_total == 1
    finally:
        app.dependency_overrides.clear()
        await _cleanup_committed(SessionFactory, [user_id])
        await engine.dispose()
