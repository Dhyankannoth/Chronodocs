from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    Document,
    InviteCode,
    Project,
    ProjectCollaborator,
    ProjectDeletion,
    TokenUsageLog,
)
from app.projects.schemas import ProjectCreate, ProjectUpdate
from app.projects.service import (
    CollaboratorNotFoundError,
    CollaboratorPermissionError,
    DeletionLimitReachedError,
    InvalidRoleChangeError,
    OwnerCannotLeaveError,
    OwnerRoleProtectedError,
    ProjectLimitReachedError,
    create_project,
    delete_project,
    get_project_for_user,
    list_collaborators,
    list_user_projects,
    remove_collaborator,
    transfer_project_ownership,
    update_collaborator_role,
    update_project,
)


async def test_create_project_adds_owner_and_returns_project(
    db_session: AsyncSession, make_user
):
    alice = await make_user("alice@example.com")
    project = await create_project(
        db_session,
        alice,
        ProjectCreate(name="Chronodoc", github_repo_url="https://github.com/alice/chronodoc"),
    )

    assert project.name == "Chronodoc"
    assert project.created_by == alice.id
    collab = (
        await db_session.execute(
            select(ProjectCollaborator).where(
                ProjectCollaborator.project_id == project.id,
                ProjectCollaborator.user_id == alice.id,
            )
        )
    ).scalar_one()
    assert collab.role == "owner"


async def test_create_project_allows_second_project(db_session: AsyncSession, make_user):
    alice = await make_user("alice2@example.com")
    p1 = await create_project(db_session, alice, ProjectCreate(name="One"))
    p2 = await create_project(db_session, alice, ProjectCreate(name="Two"))
    assert p1.id != p2.id


async def test_create_project_blocks_third_project(db_session: AsyncSession, make_user):
    alice = await make_user("alice3@example.com")
    await create_project(db_session, alice, ProjectCreate(name="One"))
    await create_project(db_session, alice, ProjectCreate(name="Two"))

    with pytest.raises(ProjectLimitReachedError):
        await create_project(db_session, alice, ProjectCreate(name="Three"))


async def test_joined_projects_count_toward_two_project_limit(
    db_session: AsyncSession, make_user, make_project, add_member
):
    alice = await make_user("alice4@example.com")
    bob = await make_user("bob4@example.com")

    await create_project(db_session, alice, ProjectCreate(name="Alice Own"))
    bobs_project = await make_project(bob, name="Bob Shared")
    await add_member(bobs_project, alice, "editor")

    with pytest.raises(ProjectLimitReachedError):
        await create_project(db_session, alice, ProjectCreate(name="Alice Second Own"))


async def test_list_user_projects_returns_only_member_projects_with_roles(
    db_session: AsyncSession, make_user, make_project, add_member
):
    alice = await make_user("alice5@example.com")
    bob = await make_user("bob5@example.com")

    p_own = await make_project(alice, name="Owned")
    p_joined = await make_project(bob, name="Joined")
    await add_member(p_joined, alice, "viewer")
    await make_project(bob, name="Stranger Project")

    items = await list_user_projects(db_session, alice.id)
    by_id = {item.id: item.role for item in items}
    assert by_id == {p_own.id: "owner", p_joined.id: "viewer"}


async def test_get_project_for_user_returns_none_for_non_member(
    db_session: AsyncSession, make_user, make_project
):
    alice = await make_user("alice6@example.com")
    stranger = await make_user("stranger6@example.com")
    project = await make_project(alice, name="Private")

    assert await get_project_for_user(db_session, project.id, stranger.id) is None
    found = await get_project_for_user(db_session, project.id, alice.id)
    assert found is not None
    assert found.role == "owner"
    assert found.collaborator_count == 1


async def test_update_project_changes_requested_fields_only(
    db_session: AsyncSession, make_user, make_project
):
    alice = await make_user("alice7@example.com")
    project = await make_project(
        alice,
        name="Old Name",
        github_repo_url="https://github.com/alice/repo",
        default_branch="main",
    )

    updated = await update_project(
        db_session,
        project,
        ProjectUpdate(name="New Name", default_branch="develop"),
    )
    assert updated.name == "New Name"
    assert updated.default_branch == "develop"
    assert updated.github_repo_url == "https://github.com/alice/repo"


async def test_delete_project_removes_project_and_logs_deletion(
    db_session: AsyncSession, make_user, make_project
):
    alice = await make_user("alice8@example.com")
    project = await make_project(alice, name="Doomed Repo")
    pid = project.id

    await delete_project(db_session, alice, project)

    assert await db_session.get(Project, pid) is None
    collabs = (
        await db_session.execute(
            select(ProjectCollaborator).where(ProjectCollaborator.project_id == pid)
        )
    ).scalars().all()
    assert collabs == []

    del_row = (
        await db_session.execute(
            select(ProjectDeletion).where(ProjectDeletion.user_id == alice.id)
        )
    ).scalar_one()
    assert del_row.project_name == "Doomed Repo"


async def test_delete_project_enforces_two_per_month_cap(
    db_session: AsyncSession, make_user, make_project
):
    alice = await make_user("alice9@example.com")
    now = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)

    p1 = await make_project(alice, name="Del 1")
    await delete_project(db_session, alice, p1, now=now)

    p2 = await make_project(alice, name="Del 2")
    await delete_project(db_session, alice, p2, now=now)

    p3 = await make_project(alice, name="Del 3")
    with pytest.raises(DeletionLimitReachedError):
        await delete_project(db_session, alice, p3, now=now)


async def test_deletions_from_previous_month_do_not_count_and_boundary_holds(
    db_session: AsyncSession, make_user, make_project
):
    alice = await make_user("alice10@example.com")
    nov_end = datetime(2026, 11, 30, 23, 59, 59, tzinfo=timezone.utc)
    dec_start = datetime(2026, 12, 1, 0, 0, 0, tzinfo=timezone.utc)

    # Two deletions at the very last second of November
    db_session.add_all(
        [
            ProjectDeletion(user_id=alice.id, project_name="Nov 1", deleted_at=nov_end),
            ProjectDeletion(user_id=alice.id, project_name="Nov 2", deleted_at=nov_end),
        ]
    )
    await db_session.flush()

    # Still blocked at 23:59:59 on Nov 30
    p_nov = await make_project(alice, name="Blocked in Nov")
    with pytest.raises(DeletionLimitReachedError):
        await delete_project(db_session, alice, p_nov, now=nov_end)

    # One second later (Dec 1 00:00:00 UTC), monthly window resets cleanly
    await delete_project(db_session, alice, p_nov, now=dec_start)
    p_dec2 = await make_project(alice, name="Allowed Dec 2")
    await delete_project(db_session, alice, p_dec2, now=dec_start)

    p_dec3 = await make_project(alice, name="Blocked Dec 3")
    with pytest.raises(DeletionLimitReachedError):
        await delete_project(db_session, alice, p_dec3, now=dec_start)


async def test_delete_project_preserves_and_backfills_token_usage_logs_and_cascades_children(
    db_session: AsyncSession, make_user, make_project
):
    alice = await make_user("alice11@example.com")
    project = await make_project(alice, name="Snapshot Repo")

    log_missing_snap = TokenUsageLog(
        user_id=alice.id,
        project_id=project.id,
        project_name_snapshot=None,
        tokens_delta=-250,
        action="full_gen",
    )
    doc = Document(project_id=project.id, title="Guide", slug="guide")
    invite = InviteCode(
        project_id=project.id,
        created_by=alice.id,
        code_hash="hash_123",
        role="viewer",
        expires_at=datetime.now(timezone.utc) + timedelta(hours=24),
    )
    db_session.add_all([log_missing_snap, doc, invite])
    await db_session.flush()

    log_id, doc_id, inv_id = log_missing_snap.id, doc.id, invite.id
    await delete_project(db_session, alice, project)
    db_session.expire_all()

    assert await db_session.get(Document, doc_id) is None
    assert await db_session.get(InviteCode, inv_id) is None

    kept_log = await db_session.get(TokenUsageLog, log_id)
    assert kept_log is not None
    assert kept_log.project_id is None
    assert kept_log.project_name_snapshot == "Snapshot Repo"


async def test_update_collaborator_role_switches_editor_viewer_and_protects_owner(
    db_session: AsyncSession, make_user, make_project, add_member
):
    owner = await make_user("owner12@example.com")
    bob = await make_user("bob12@example.com")
    project = await make_project(owner, name="Team Docs")
    await add_member(project, bob, "editor")

    updated = await update_collaborator_role(db_session, project.id, bob.id, "viewer")
    assert updated.role == "viewer"

    updated_back = await update_collaborator_role(db_session, project.id, bob.id, "editor")
    assert updated_back.role == "editor"

    with pytest.raises(OwnerRoleProtectedError):
        await update_collaborator_role(db_session, project.id, owner.id, "editor")

    with pytest.raises(InvalidRoleChangeError):
        await update_collaborator_role(db_session, project.id, bob.id, "owner")


async def test_remove_collaborator_rules_and_owner_cannot_leave(
    db_session: AsyncSession, make_user, make_project, add_member
):
    owner = await make_user("owner13@example.com")
    editor = await make_user("editor13@example.com")
    viewer = await make_user("viewer13@example.com")
    project = await make_project(owner, name="Collab Project")
    await add_member(project, editor, "editor")
    await add_member(project, viewer, "viewer")

    # Non-owner cannot kick another collaborator
    with pytest.raises(CollaboratorPermissionError):
        await remove_collaborator(
            db_session, project.id, actor=editor, actor_role="editor", target_user_id=viewer.id
        )

    # Non-owner CAN leave (remove self)
    await remove_collaborator(
        db_session, project.id, actor=viewer, actor_role="viewer", target_user_id=viewer.id
    )

    # Owner CAN remove another collaborator
    await remove_collaborator(
        db_session, project.id, actor=owner, actor_role="owner", target_user_id=editor.id
    )

    # Owner CANNOT leave without deleting or transferring ownership first
    with pytest.raises(OwnerCannotLeaveError) as exc_info:
        await remove_collaborator(
            db_session, project.id, actor=owner, actor_role="owner", target_user_id=owner.id
        )
    assert "transfer ownership" in str(exc_info.value).lower()


async def test_transfer_ownership_promotes_member_and_lets_former_owner_leave(
    db_session: AsyncSession, make_user, make_project, add_member
):
    owner = await make_user("owner14@example.com")
    bob = await make_user("bob14@example.com")
    stranger = await make_user("stranger14@example.com")
    project = await make_project(owner, name="Handover Project")
    await add_member(project, bob, "viewer")

    # Cannot transfer to non-member
    with pytest.raises(CollaboratorNotFoundError):
        await transfer_project_ownership(
            db_session, project.id, current_owner=owner, new_owner_id=stranger.id
        )

    # Cannot transfer to self
    with pytest.raises(InvalidRoleChangeError):
        await transfer_project_ownership(
            db_session, project.id, current_owner=owner, new_owner_id=owner.id
        )

    # Valid transfer promotes bob -> owner and demotes former owner -> editor
    await transfer_project_ownership(
        db_session, project.id, current_owner=owner, new_owner_id=bob.id
    )
    members = {m.user_id: m.role for m in await list_collaborators(db_session, project.id)}
    assert members == {bob.id: "owner", owner.id: "editor"}

    # Former owner is now an editor and can leave cleanly
    await remove_collaborator(
        db_session, project.id, actor=owner, actor_role="editor", target_user_id=owner.id
    )
    members_after = {m.user_id: m.role for m in await list_collaborators(db_session, project.id)}
    assert members_after == {bob.id: "owner"}
