async def test_list_projects_requires_auth_and_starts_empty(
    auth_client_factory, make_user
):
    async with await auth_client_factory(None) as anon:
        assert (await anon.get("/projects")).status_code == 401

    alice = await make_user("routes_alice1@example.com")
    async with await auth_client_factory(alice) as client:
        resp = await client.get("/projects")
        assert resp.status_code == 200
        assert resp.json() == []


async def test_create_project_returns_201_with_owner_role_and_no_secret(
    auth_client_factory, make_user
):
    alice = await make_user("routes_alice2@example.com")
    async with await auth_client_factory(alice) as client:
        resp = await client.post(
            "/projects",
            json={
                "name": "Chronodoc",
                "github_repo_url": "https://github.com/dhyan/chronodoc.git",
            },
        )
        assert resp.status_code == 201
        body = resp.json()
        assert body["name"] == "Chronodoc"
        assert body["github_repo_url"] == "https://github.com/dhyan/chronodoc"
        assert body["role"] == "owner"
        assert body["collaborator_count"] == 1
        assert "encrypted_webhook_secret" not in body


async def test_create_project_rejects_bad_repo_urls_and_invalid_names(
    auth_client_factory, make_user
):
    alice = await make_user("routes_alice3@example.com")
    async with await auth_client_factory(alice) as client:
        for bad_url in [
            "http://github.com/user/repo",
            "https://evil.com/user/repo",
            "javascript:alert(1)",
            "https://github.com/onlyowner",
        ]:
            r = await client.post(
                "/projects", json={"name": "Valid", "github_repo_url": bad_url}
            )
            assert r.status_code == 422, f"Expected 422 for {bad_url}, got {r.status_code}"

        for bad_name in ["", "   ", "x" * 121]:
            r = await client.post("/projects", json={"name": bad_name})
            assert r.status_code == 422


async def test_create_project_returns_409_on_third_active_project(
    auth_client_factory, make_user
):
    alice = await make_user("routes_alice4@example.com")
    async with await auth_client_factory(alice) as client:
        assert (await client.post("/projects", json={"name": "One"})).status_code == 201
        assert (await client.post("/projects", json={"name": "Two"})).status_code == 201
        third = await client.post("/projects", json={"name": "Three"})
        assert third.status_code == 409


async def test_get_project_visibility_and_no_secret_exposed(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("routes_o5@example.com")
    editor = await make_user("routes_e5@example.com")
    viewer = await make_user("routes_v5@example.com")
    stranger = await make_user("routes_s5@example.com")

    project = await make_project(owner, name="Shared")
    project.encrypted_webhook_secret = "encrypted_never_leak_me"
    await add_member(project, editor, "editor")
    await add_member(project, viewer, "viewer")

    for member, expected_role in [(owner, "owner"), (editor, "editor"), (viewer, "viewer")]:
        async with await auth_client_factory(member) as client:
            resp = await client.get(f"/projects/{project.id}")
            assert resp.status_code == 200
            data = resp.json()
            assert data["role"] == expected_role
            assert data["collaborator_count"] == 3
            assert "encrypted_webhook_secret" not in data
            assert "encrypted_never_leak_me" not in resp.text

    async with await auth_client_factory(stranger) as client:
        assert (await client.get(f"/projects/{project.id}")).status_code == 404


async def test_patch_project_owner_200_editor_403_stranger_404(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("routes_o6@example.com")
    editor = await make_user("routes_e6@example.com")
    stranger = await make_user("routes_s6@example.com")
    project = await make_project(owner, name="Initial")
    await add_member(project, editor, "editor")

    async with await auth_client_factory(editor) as client:
        assert (
            await client.patch(f"/projects/{project.id}", json={"name": "Hack"})
        ).status_code == 403

    async with await auth_client_factory(stranger) as client:
        assert (
            await client.patch(f"/projects/{project.id}", json={"name": "Hack"})
        ).status_code == 404

    async with await auth_client_factory(owner) as client:
        resp = await client.patch(
            f"/projects/{project.id}", json={"name": "Renamed", "default_branch": "dev"}
        )
        assert resp.status_code == 200
        assert resp.json()["name"] == "Renamed"
        assert resp.json()["default_branch"] == "dev"


async def test_delete_project_permissions_monthly_429_and_frees_active_slot(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("routes_o7@example.com")
    editor = await make_user("routes_e7@example.com")

    p1 = await make_project(owner, name="P1")
    p2 = await make_project(owner, name="P2")
    await add_member(p1, editor, "editor")

    # Editor cannot delete
    async with await auth_client_factory(editor) as ed_client:
        assert (await ed_client.delete(f"/projects/{p1.id}")).status_code == 403

    async with await auth_client_factory(owner) as client:
        # At 2 active projects right now -> cannot create
        assert (await client.post("/projects", json={"name": "Blocked"})).status_code == 409

        # Delete P1 -> 204, active slot freed so creating P3 now works!
        d1 = await client.delete(f"/projects/{p1.id}")
        assert d1.status_code == 204
        assert (await client.get(f"/projects/{p1.id}")).status_code == 404

        c3 = await client.post("/projects", json={"name": "P3"})
        assert c3.status_code == 201
        p3_id = c3.json()["id"]

        # Second deletion this month (P2) -> 204
        assert (await client.delete(f"/projects/{p2.id}")).status_code == 204

        # Third deletion this month (P3) -> 429 Too Many Requests
        d3 = await client.delete(f"/projects/{p3_id}")
        assert d3.status_code == 429
