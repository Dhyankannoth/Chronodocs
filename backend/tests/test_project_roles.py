import uuid

from fastapi import Depends, FastAPI
import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.service import create_session
from app.config import settings
from app.db.session import get_db
from app.projects.dependencies import ProjectAccess, require_project_role


def _build_guard_test_app(db_session: AsyncSession) -> FastAPI:
    test_app = FastAPI()

    async def override_db():
        yield db_session

    test_app.dependency_overrides[get_db] = override_db

    @test_app.get("/check/{project_id}/viewer")
    async def viewer_route(
        access: ProjectAccess = Depends(require_project_role("viewer")),
    ):
        return {"role": access.role, "project_id": str(access.project.id)}

    @test_app.get("/check/{project_id}/editor")
    async def editor_route(
        access: ProjectAccess = Depends(require_project_role("editor")),
    ):
        return {"role": access.role}

    @test_app.get("/check/{project_id}/owner")
    async def owner_route(
        access: ProjectAccess = Depends(require_project_role("owner")),
    ):
        return {"role": access.role}

    return test_app


async def _client_for(app: FastAPI, db_session: AsyncSession, user=None) -> httpx.AsyncClient:
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    )
    if user is not None:
        token = await create_session(db_session, user.id)
        client.cookies.set(settings.session_cookie_name, token)
    return client


async def test_unauthenticated_request_gets_401_before_project_lookup(
    db_session: AsyncSession,
):
    app = _build_guard_test_app(db_session)
    async with await _client_for(app, db_session, user=None) as client:
        resp = await client.get(f"/check/{uuid.uuid4()}/viewer")
    assert resp.status_code == 401


async def test_malformed_project_uuid_returns_422(
    db_session: AsyncSession, make_user
):
    user = await make_user("uuidcheck@example.com")
    app = _build_guard_test_app(db_session)
    async with await _client_for(app, db_session, user=user) as client:
        resp = await client.get("/check/not-a-uuid/viewer")
    assert resp.status_code == 422


async def test_non_member_and_missing_project_both_get_404(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("guard_owner@example.com")
    stranger = await make_user("guard_stranger@example.com")
    project = await make_project(owner, name="Hidden")
    app = _build_guard_test_app(db_session)

    async with await _client_for(app, db_session, user=stranger) as client:
        r1 = await client.get(f"/check/{project.id}/viewer")
        r2 = await client.get(f"/check/{uuid.uuid4()}/viewer")
    assert r1.status_code == 404
    assert r2.status_code == 404


async def test_viewer_passes_viewer_and_fails_editor_and_owner_with_403(
    db_session: AsyncSession, make_user, make_project, add_member
):
    owner = await make_user("o_v@example.com")
    viewer = await make_user("v_v@example.com")
    project = await make_project(owner)
    await add_member(project, viewer, "viewer")
    app = _build_guard_test_app(db_session)

    async with await _client_for(app, db_session, user=viewer) as client:
        assert (await client.get(f"/check/{project.id}/viewer")).status_code == 200
        assert (await client.get(f"/check/{project.id}/editor")).status_code == 403
        assert (await client.get(f"/check/{project.id}/owner")).status_code == 403


async def test_editor_passes_viewer_and_editor_and_fails_owner_with_403(
    db_session: AsyncSession, make_user, make_project, add_member
):
    owner = await make_user("o_e@example.com")
    editor = await make_user("e_e@example.com")
    project = await make_project(owner)
    await add_member(project, editor, "editor")
    app = _build_guard_test_app(db_session)

    async with await _client_for(app, db_session, user=editor) as client:
        assert (await client.get(f"/check/{project.id}/viewer")).status_code == 200
        assert (await client.get(f"/check/{project.id}/editor")).status_code == 200
        assert (await client.get(f"/check/{project.id}/owner")).status_code == 403


async def test_owner_passes_all_three_role_levels(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("o_all@example.com")
    project = await make_project(owner)
    app = _build_guard_test_app(db_session)

    async with await _client_for(app, db_session, user=owner) as client:
        assert (await client.get(f"/check/{project.id}/viewer")).status_code == 200
        assert (await client.get(f"/check/{project.id}/editor")).status_code == 200
        assert (await client.get(f"/check/{project.id}/owner")).status_code == 200
