from app.db.models import DocSection, Document, PendingUpdate, SectionRevision
from app.documents.markdown import MAX_IMPORT_FILE_BYTES


async def test_documents_crud_rbac_and_duplicate_slug_409(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("doc_r_o1@example.com")
    editor = await make_user("doc_r_e1@example.com")
    viewer = await make_user("doc_r_v1@example.com")
    stranger = await make_user("doc_r_s1@example.com")

    project = await make_project(owner, name="Doc Routes")
    await add_member(project, editor, "editor")
    await add_member(project, viewer, "viewer")

    # Viewer cannot create (403)
    async with await auth_client_factory(viewer) as v_client:
        assert (
            await v_client.post(
                f"/projects/{project.id}/documents",
                json={"title": "Intro", "slug": "intro"},
            )
        ).status_code == 403

    # Editor creates document (201) and duplicate slug returns 409
    async with await auth_client_factory(editor) as e_client:
        created = await e_client.post(
            f"/projects/{project.id}/documents",
            json={"title": "Getting Started", "slug": "Getting Started"},
        )
        assert created.status_code == 201
        doc_id = created.json()["id"]
        assert created.json()["slug"] == "getting-started"

        dup = await e_client.post(
            f"/projects/{project.id}/documents",
            json={"title": "Another", "slug": "getting-started"},
        )
        assert dup.status_code == 409

        # Rename works (200)
        patched = await e_client.patch(
            f"/projects/{project.id}/documents/{doc_id}",
            json={"title": "Quickstart", "slug": "quickstart"},
        )
        assert patched.status_code == 200
        assert patched.json()["slug"] == "quickstart"

    # Viewer can list and read (200); stranger gets 404
    async with await auth_client_factory(viewer) as v_client:
        assert (await v_client.get(f"/projects/{project.id}/documents")).status_code == 200
        assert (await v_client.get(f"/projects/{project.id}/documents/{doc_id}")).status_code == 200
        assert (
            await v_client.delete(f"/projects/{project.id}/documents/{doc_id}")
        ).status_code == 403

    async with await auth_client_factory(stranger) as s_client:
        assert (await s_client.get(f"/projects/{project.id}/documents")).status_code == 404
        assert (await s_client.get(f"/projects/{project.id}/documents/{doc_id}")).status_code == 404

    # Editor deletes doc (204)
    async with await auth_client_factory(editor) as e_client:
        assert (
            await e_client.delete(f"/projects/{project.id}/documents/{doc_id}")
        ).status_code == 204


async def test_import_markdown_route_success_and_validation_errors(
    auth_client_factory, make_user, make_project
):
    owner = await make_user("doc_r_o2@example.com")
    project = await make_project(owner)

    md_bytes = (
        b"# Setup\n"
        b"> Keep blockquote\n\n"
        b"<script>alert(1)</script>\n"
        b"```python\n# not a heading\nprint(1)\n```\n\n"
        b"## Usage\nRun uvicorn.\n"
    )

    async with await auth_client_factory(owner) as client:
        # Path-traversal filename normalized safely to slug 'guide'
        resp = await client.post(
            f"/projects/{project.id}/documents/import",
            files={"files": ("../../guide.md", md_bytes, "text/markdown")},
        )
        assert resp.status_code == 201
        docs = resp.json()
        assert len(docs) == 1
        assert docs[0]["slug"] == "guide"
        assert [s["heading"] for s in docs[0]["sections"]] == ["Setup", "Usage"]
        assert "<script" not in docs[0]["sections"][0]["content"].lower()
        assert "> Keep blockquote" in docs[0]["sections"][0]["content"]
        assert "# not a heading" in docs[0]["sections"][0]["content"]

        # Re-importing same slug returns 409
        dup = await client.post(
            f"/projects/{project.id}/documents/import",
            files={"files": ("guide.md", b"# Again\n", "text/markdown")},
        )
        assert dup.status_code == 409

        # Disallowed file extension returns 415
        bad_ext = await client.post(
            f"/projects/{project.id}/documents/import",
            files={"files": ("malware.html", b"<h1>hi</h1>", "text/html")},
        )
        assert bad_ext.status_code == 415

        # Oversized file returns 413
        too_big = await client.post(
            f"/projects/{project.id}/documents/import",
            files={"files": ("big.md", b"a" * (MAX_IMPORT_FILE_BYTES + 1), "text/markdown")},
        )
        assert too_big.status_code == 413


async def test_sections_crud_optimistic_lock_409_revisions_and_restore(
    auth_client_factory, make_user, make_project, add_member
):
    owner = await make_user("doc_r_o3@example.com")
    viewer = await make_user("doc_r_v3@example.com")
    project = await make_project(owner)
    await add_member(project, viewer, "viewer")

    async with await auth_client_factory(owner) as client:
        doc_id = (
            await client.post(
                f"/projects/{project.id}/documents",
                json={"title": "Manual", "slug": "manual"},
            )
        ).json()["id"]

        sec_resp = await client.post(
            f"/projects/{project.id}/documents/{doc_id}/sections",
            json={"heading": "Intro", "content": "v1"},
        )
        assert sec_resp.status_code == 201
        sec_id = sec_resp.json()["id"]
        assert sec_resp.json()["version"] == 1

        # Changing content without expected_version -> 422
        missing_ver = await client.patch(
            f"/projects/{project.id}/sections/{sec_id}",
            json={"content": "v2"},
        )
        assert missing_ver.status_code == 422

        # Valid edit -> 200, version=2
        ok_edit = await client.patch(
            f"/projects/{project.id}/sections/{sec_id}",
            json={"content": "v2", "expected_version": 1},
        )
        assert ok_edit.status_code == 200
        assert ok_edit.json()["version"] == 2

        # Stale expected_version=1 -> 409 with latest content
        stale = await client.patch(
            f"/projects/{project.id}/sections/{sec_id}",
            json={"content": "stale", "expected_version": 1},
        )
        assert stale.status_code == 409
        assert stale.json()["detail"]["current_version"] == 2
        assert stale.json()["detail"]["current_content"] == "v2"

        # List revisions and restore v1
        revs = (await client.get(f"/projects/{project.id}/sections/{sec_id}/revisions")).json()
        assert len(revs) == 2
        v1_rev_id = revs[-1]["id"]

        restored = await client.post(
            f"/projects/{project.id}/sections/{sec_id}/revisions/{v1_rev_id}/restore"
        )
        assert restored.status_code == 200
        assert restored.json()["content"] == "v1"
        assert restored.json()["version"] == 3

    # Viewer can read revisions (200) but cannot restore (403)
    async with await auth_client_factory(viewer) as v_client:
        assert (
            await v_client.get(f"/projects/{project.id}/sections/{sec_id}/revisions")
        ).status_code == 200
        assert (
            await v_client.post(
                f"/projects/{project.id}/sections/{sec_id}/revisions/{v1_rev_id}/restore"
            )
        ).status_code == 403


async def test_pending_updates_list_approve_force_and_reject_routes(
    auth_client_factory, db_session, make_user, make_project
):
    owner = await make_user("doc_r_o4@example.com")
    project = await make_project(owner)

    doc = Document(project_id=project.id, title="Sync", slug="sync")
    db_session.add(doc)
    await db_session.flush()
    sec = DocSection(
        document_id=doc.id,
        project_id=project.id,
        heading="API",
        position=100,
        content="live v2",
        version=2,
        sync_mode="auto",
    )
    db_session.add(sec)
    await db_session.flush()

    u_stale = PendingUpdate(
        section_id=sec.id, base_version=1, proposed_content="llm from v1", commit_sha="sha1"
    )
    u_reject = PendingUpdate(
        section_id=sec.id, base_version=2, proposed_content="bad suggestion", commit_sha="sha2"
    )
    db_session.add_all([u_stale, u_reject])
    await db_session.commit()

    async with await auth_client_factory(owner) as client:
        listed = await client.get(f"/projects/{project.id}/pending-updates")
        assert listed.status_code == 200
        items = listed.json()
        assert len(items) == 2
        assert items[0]["current_content"] == "live v2"

        # Stale approve -> 409 without force
        conflict = await client.post(
            f"/projects/{project.id}/pending-updates/{u_stale.id}/approve"
        )
        assert conflict.status_code == 409

        # Force approve -> 200
        forced = await client.post(
            f"/projects/{project.id}/pending-updates/{u_stale.id}/approve?force=true"
        )
        assert forced.status_code == 200
        assert forced.json()["status"] == "approved"

        # Second approve on already-approved update -> 409
        again = await client.post(
            f"/projects/{project.id}/pending-updates/{u_stale.id}/approve?force=true"
        )
        assert again.status_code == 409

        # Reject -> 200
        rej = await client.post(
            f"/projects/{project.id}/pending-updates/{u_reject.id}/reject"
        )
        assert rej.status_code == 200
        assert rej.json()["status"] == "rejected"


async def test_cross_project_idor_returns_404_for_doc_section_revision_and_update(
    auth_client_factory, db_session, make_user, make_project
):
    alice = await make_user("idor_alice@example.com")
    bob = await make_user("idor_bob@example.com")

    proj_a = await make_project(alice, name="Alice Project")
    proj_b = await make_project(bob, name="Bob Secret Project")

    doc_b = Document(project_id=proj_b.id, title="Secret", slug="secret")
    db_session.add(doc_b)
    await db_session.flush()
    sec_b = DocSection(
        document_id=doc_b.id,
        project_id=proj_b.id,
        heading="Keys",
        position=100,
        content="top secret",
        version=1,
    )
    db_session.add(sec_b)
    await db_session.flush()
    rev_b = SectionRevision(section_id=sec_b.id, content="top secret", source="manual")
    upd_b = PendingUpdate(
        section_id=sec_b.id, base_version=1, proposed_content="new secret", commit_sha="abc"
    )
    db_session.add_all([rev_b, upd_b])
    await db_session.commit()

    # Alice (owner of Project A) tries to access Bob's IDs through Project A's URLs -> all 404
    async with await auth_client_factory(alice) as client:
        assert (await client.get(f"/projects/{proj_a.id}/documents/{doc_b.id}")).status_code == 404
        assert (
            await client.patch(
                f"/projects/{proj_a.id}/sections/{sec_b.id}",
                json={"content": "pwned", "expected_version": 1},
            )
        ).status_code == 404
        assert (
            await client.delete(f"/projects/{proj_a.id}/sections/{sec_b.id}")
        ).status_code == 404
        assert (
            await client.get(f"/projects/{proj_a.id}/sections/{sec_b.id}/revisions")
        ).status_code == 404
        assert (
            await client.post(
                f"/projects/{proj_a.id}/sections/{sec_b.id}/revisions/{rev_b.id}/restore"
            )
        ).status_code == 404
        assert (
            await client.post(f"/projects/{proj_a.id}/pending-updates/{upd_b.id}/approve")
        ).status_code == 404
        assert (
            await client.post(f"/projects/{proj_a.id}/pending-updates/{upd_b.id}/reject")
        ).status_code == 404
