import asyncio
import uuid

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.auth.service import create_session
from app.config import settings
from app.db.models import (
    DocSection,
    Document,
    PendingUpdate,
    Project,
    ProjectCollaborator,
    SectionRevision,
    User,
)
from app.db.session import get_db
from app.main import app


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


async def test_concurrent_section_edits_with_same_expected_version_yield_200_and_409():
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
            user = User(id=user_id, email=f"doc_race_e_{tag}@test.chronodoc.local", name="Race E")
            setup_db.add(user)
            await setup_db.flush()
            proj = Project(created_by=user_id, name="Race Docs")
            setup_db.add(proj)
            await setup_db.flush()
            setup_db.add(ProjectCollaborator(project_id=proj.id, user_id=user_id, role="owner"))
            doc = Document(project_id=proj.id, title="Main", slug="main")
            setup_db.add(doc)
            await setup_db.flush()
            sec = DocSection(
                document_id=doc.id,
                project_id=proj.id,
                heading="Intro",
                position=100,
                content="v1",
                version=1,
            )
            setup_db.add(sec)
            raw_token = await create_session(setup_db, user_id)
            await setup_db.commit()
            proj_id, sec_id = proj.id, sec.id

        barrier = asyncio.Barrier(2)

        async def edit_worker(text_val: str) -> int:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
            ) as client:
                client.cookies.set(settings.session_cookie_name, raw_token)
                await barrier.wait()
                resp = await client.patch(
                    f"/projects/{proj_id}/sections/{sec_id}",
                    json={"content": text_val, "expected_version": 1},
                )
                return resp.status_code

        statuses = sorted(await asyncio.gather(edit_worker("edit A"), edit_worker("edit B")))
        assert statuses == [200, 409], f"Expected [200, 409], got {statuses}"
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, [user_id])
        await engine.dispose()


async def test_concurrent_pending_update_approvals_yield_200_and_409_and_single_revision():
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
            user = User(id=user_id, email=f"doc_race_a_{tag}@test.chronodoc.local", name="Race A")
            setup_db.add(user)
            await setup_db.flush()
            proj = Project(created_by=user_id, name="Race Approve")
            setup_db.add(proj)
            await setup_db.flush()
            setup_db.add(ProjectCollaborator(project_id=proj.id, user_id=user_id, role="owner"))
            doc = Document(project_id=proj.id, title="Sync", slug="sync")
            setup_db.add(doc)
            await setup_db.flush()
            sec = DocSection(
                document_id=doc.id,
                project_id=proj.id,
                heading="API",
                position=100,
                content="v1",
                version=1,
            )
            setup_db.add(sec)
            await setup_db.flush()
            upd = PendingUpdate(
                section_id=sec.id, base_version=1, proposed_content="v2 auto", commit_sha="sha99"
            )
            setup_db.add(upd)
            raw_token = await create_session(setup_db, user_id)
            await setup_db.commit()
            proj_id, sec_id, upd_id = proj.id, sec.id, upd.id

        barrier = asyncio.Barrier(2)

        async def approve_worker() -> int:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
            ) as client:
                client.cookies.set(settings.session_cookie_name, raw_token)
                await barrier.wait()
                resp = await client.post(
                    f"/projects/{proj_id}/pending-updates/{upd_id}/approve"
                )
                return resp.status_code

        statuses = sorted(await asyncio.gather(approve_worker(), approve_worker()))
        assert statuses == [200, 409], f"Expected [200, 409], got {statuses}"

        async with SessionFactory() as check_db:
            rev_count = (
                await check_db.execute(
                    select(func.count())
                    .select_from(SectionRevision)
                    .where(SectionRevision.section_id == sec_id)
                )
            ).scalar_one()
            assert rev_count == 1
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, [user_id])
        await engine.dispose()


async def test_concurrent_duplicate_slug_creates_yield_201_and_409():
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
            user = User(id=user_id, email=f"doc_race_s_{tag}@test.chronodoc.local", name="Race S")
            setup_db.add(user)
            await setup_db.flush()
            proj = Project(created_by=user_id, name="Race Slug")
            setup_db.add(proj)
            await setup_db.flush()
            setup_db.add(ProjectCollaborator(project_id=proj.id, user_id=user_id, role="owner"))
            raw_token = await create_session(setup_db, user_id)
            await setup_db.commit()
            proj_id = proj.id

        barrier = asyncio.Barrier(2)

        async def create_worker() -> int:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
            ) as client:
                client.cookies.set(settings.session_cookie_name, raw_token)
                await barrier.wait()
                resp = await client.post(
                    f"/projects/{proj_id}/documents",
                    json={"title": "Intro", "slug": "intro"},
                )
                return resp.status_code

        statuses = sorted(await asyncio.gather(create_worker(), create_worker()))
        assert statuses == [201, 409], f"Expected [201, 409], got {statuses}"
    finally:
        app.dependency_overrides.clear()
        await _cleanup(SessionFactory, [user_id])
        await engine.dispose()
