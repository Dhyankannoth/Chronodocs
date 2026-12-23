import uuid


async def test_list_collaborators_viewer_allowed_stranger_404(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("collab_o1@example.com", name="Owner")
    viewer = await make_user("collab_v1@example.com", name="Viewer")
    stranger = await make_user("collab_s1@example.com", name="Stranger")

    project = await make_project(owner)
    await add_member(project, viewer, "viewer")

    async with await auth_client_factory(viewer) as client:
        resp = await client.get(f"/projects/{project.id}/collaborators")
        assert resp.status_code == 200
        roles = {item["email"]: item["role"] for item in resp.json()}
        assert roles == {
            "collab_o1@example.com": "owner",
            "collab_v1@example.com": "viewer",
        }

    async with await auth_client_factory(stranger) as client:
        assert (await client.get(f"/projects/{project.id}/collaborators")).status_code == 404


async def test_patch_collaborator_role_permissions_and_validation(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("collab_o2@example.com")
    editor = await make_user("collab_e2@example.com")
    viewer = await make_user("collab_v2@example.com")
    project = await make_project(owner)
    await add_member(project, editor, "editor")
    await add_member(project, viewer, "viewer")

    # Editor cannot change roles (403)
    async with await auth_client_factory(editor) as ed_client:
        r = await ed_client.patch(
            f"/projects/{project.id}/collaborators/{viewer.id}",
            json={"role": "editor"},
        )
        assert r.status_code == 403

    async with await auth_client_factory(owner) as client:
        # Owner switches editor -> viewer (200)
        ok = await client.patch(
            f"/projects/{project.id}/collaborators/{editor.id}",
            json={"role": "viewer"},
        )
        assert ok.status_code == 200
        assert ok.json()["role"] == "viewer"

        # Setting role="owner" via PATCH is rejected by Pydantic (422)
        bad_role = await client.patch(
            f"/projects/{project.id}/collaborators/{editor.id}",
            json={"role": "owner"},
        )
        assert bad_role.status_code == 422

        # Targeting the owner row returns 400
        touch_owner = await client.patch(
            f"/projects/{project.id}/collaborators/{owner.id}",
            json={"role": "viewer"},
        )
        assert touch_owner.status_code == 400

        # Missing collaborator returns 404
        missing = await client.patch(
            f"/projects/{project.id}/collaborators/{uuid.uuid4()}",
            json={"role": "viewer"},
        )
        assert missing.status_code == 404


async def test_remove_collaborator_leave_kick_and_slot_freed(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("collab_o3@example.com")
    editor = await make_user("collab_e3@example.com")
    viewer = await make_user("collab_v3@example.com")

    p1 = await make_project(owner, name="Team P1")
    p2 = await make_project(owner, name="Team P2")
    await add_member(p1, editor, "editor")
    await add_member(p2, editor, "editor")
    await add_member(p1, viewer, "viewer")

    # Editor cannot remove viewer (403)
    async with await auth_client_factory(editor) as ed_client:
        kick = await ed_client.delete(f"/projects/{p1.id}/collaborators/{viewer.id}")
        assert kick.status_code == 403

        # Editor currently has 2 active projects -> create blocked (409)
        assert (await ed_client.post("/projects", json={"name": "Ed Own"})).status_code == 409

        # Editor leaves P1 (self-remove -> 204) and then gets 404 on P1
        leave = await ed_client.delete(f"/projects/{p1.id}/collaborators/{editor.id}")
        assert leave.status_code == 204
        assert (await ed_client.get(f"/projects/{p1.id}")).status_code == 404

        # Slot is freed -> Editor can now create their own project (201)
        assert (await ed_client.post("/projects", json={"name": "Ed Own"})).status_code == 201

    # Owner removes viewer (204)
    async with await auth_client_factory(owner) as ow_client:
        rm = await ow_client.delete(f"/projects/{p1.id}/collaborators/{viewer.id}")
        assert rm.status_code == 204


async def test_owner_leaving_prompts_delete_or_transfer_and_transfer_endpoint_works(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("collab_o4@example.com")
    editor = await make_user("collab_e4@example.com")
    stranger = await make_user("collab_s4@example.com")
    project = await make_project(owner, name="Handover Repo")
    await add_member(project, editor, "editor")

    # Non-owner cannot transfer ownership (403)
    async with await auth_client_factory(editor) as ed_client:
        assert (
            await ed_client.post(
                f"/projects/{project.id}/transfer-ownership",
                json={"new_owner_id": str(editor.id)},
            )
        ).status_code == 403

    async with await auth_client_factory(owner) as ow_client:
        # Owner trying to leave gets 400 telling them to delete or transfer ownership
        leave_attempt = await ow_client.delete(
            f"/projects/{project.id}/collaborators/{owner.id}"
        )
        assert leave_attempt.status_code == 400
        detail = leave_attempt.json()["detail"].lower()
        assert "delete" in detail and "transfer ownership" in detail

        # Transferring to a non-member returns 404
        bad_target = await ow_client.post(
            f"/projects/{project.id}/transfer-ownership",
            json={"new_owner_id": str(stranger.id)},
        )
        assert bad_target.status_code == 404

        # Transferring to self returns 400
        self_target = await ow_client.post(
            f"/projects/{project.id}/transfer-ownership",
            json={"new_owner_id": str(owner.id)},
        )
        assert self_target.status_code == 400

        # Transferring to editor succeeds (200), promotes editor -> owner, demotes old owner -> editor
        transfer = await ow_client.post(
            f"/projects/{project.id}/transfer-ownership",
            json={"new_owner_id": str(editor.id)},
        )
        assert transfer.status_code == 200
        assert transfer.json()["role"] == "owner"

        # Now the former owner (now editor) CAN leave cleanly (204)!
        leave_now = await ow_client.delete(
            f"/projects/{project.id}/collaborators/{owner.id}"
        )
        assert leave_now.status_code == 204
