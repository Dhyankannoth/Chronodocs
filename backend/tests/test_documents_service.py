import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import DocSection, Document, PendingUpdate, SectionRevision
from app.documents.schemas import DocumentCreate, DocumentUpdate, SectionCreate, SectionUpdate
from app.documents.service import (
    MAX_REVISIONS_PER_SECTION,
    DuplicateSlugError,
    ManualSectionProtectedError,
    PendingUpdateAlreadyReviewedError,
    PendingUpdateConflictError,
    SectionVersionConflictError,
    approve_pending_update,
    create_document,
    create_section,
    delete_document,
    delete_section,
    get_document_with_sections,
    import_markdown_document,
    list_documents,
    list_section_revisions,
    reject_pending_update,
    restore_section_revision,
    update_document,
    update_section,
)


async def test_document_crud_duplicate_slug_and_cascade(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("doc_s1@example.com")
    project = await make_project(owner, name="Docs Proj")

    doc = await create_document(
        db_session, project.id, DocumentCreate(title="API Reference", slug="API Reference!")
    )
    assert doc.slug == "api-reference"

    # Duplicate slug inside same project raises DuplicateSlugError
    with pytest.raises(DuplicateSlugError):
        await create_document(
            db_session, project.id, DocumentCreate(title="Another", slug="api-reference")
        )

    docs = await list_documents(db_session, project.id)
    assert [d.id for d in docs] == [doc.id]

    updated = await update_document(
        db_session, doc, DocumentUpdate(title="REST API", slug="rest-api")
    )
    assert updated.title == "REST API"
    assert updated.slug == "rest-api"

    sec = await create_section(
        db_session,
        project_id=project.id,
        document_id=doc.id,
        author_id=owner.id,
        payload=SectionCreate(heading="Auth", content="Use cookies."),
    )
    doc_with_secs = await get_document_with_sections(db_session, project.id, doc.id)
    assert doc_with_secs is not None
    assert [s.id for s in doc_with_secs.sections] == [sec.id]

    sec_id = sec.id
    await delete_document(db_session, doc)
    db_session.expire_all()
    assert await db_session.get(Document, doc.id) is None
    assert await db_session.get(DocSection, sec_id) is None


async def test_import_markdown_creates_ordered_sections_and_initial_revisions(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("doc_s2@example.com")
    project = await make_project(owner)

    raw_md = b"# Intro\nHello <script>alert(1)</script>world.\n\n## API\nUse GET /health.\n"
    result = await import_markdown_document(
        db_session,
        project_id=project.id,
        author_id=owner.id,
        filename="getting-started.md",
        raw_bytes=raw_md,
    )

    assert result.document.slug == "getting-started"
    assert [s.position for s in result.sections] == [100, 200]
    assert "<script" not in result.sections[0].content.lower()

    revs = await list_section_revisions(db_session, project.id, result.sections[0].id)
    assert len(revs) == 1
    assert revs[0].source == "import"
    assert revs[0].author_id == owner.id


async def test_section_position_gap_rebalance_on_collision(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("doc_s3@example.com")
    project = await make_project(owner)
    doc = await create_document(db_session, project.id, DocumentCreate(title="Order", slug="order"))

    s1 = await create_section(
        db_session, project.id, doc.id, owner.id, SectionCreate(heading="First", position=100)
    )
    s2 = await create_section(
        db_session, project.id, doc.id, owner.id, SectionCreate(heading="Second", position=101)
    )
    # Inserting at colliding position 101 triggers rebalancing and keeps all positions unique
    s_mid = await create_section(
        db_session, project.id, doc.id, owner.id, SectionCreate(heading="Middle", position=101)
    )

    loaded = await get_document_with_sections(db_session, project.id, doc.id)
    assert loaded is not None
    positions = [s.position for s in loaded.sections]
    assert len(set(positions)) == 3
    assert positions == sorted(positions)
    assert {s.id for s in loaded.sections} == {s1.id, s2.id, s_mid.id}


async def test_section_edit_enforces_optimistic_lock_and_bumps_version(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("doc_s4@example.com")
    project = await make_project(owner)
    doc = await create_document(db_session, project.id, DocumentCreate(title="Lock", slug="lock"))
    sec = await create_section(
        db_session, project.id, doc.id, owner.id, SectionCreate(heading="Intro", content="v1 text")
    )
    assert sec.version == 1

    updated = await update_section(
        db_session,
        project_id=project.id,
        section_id=sec.id,
        author_id=owner.id,
        payload=SectionUpdate(content="v2 text", expected_version=1),
    )
    assert updated.version == 2
    assert updated.content == "v2 text"

    # Stale expected_version=1 raises conflict with latest content/version
    with pytest.raises(SectionVersionConflictError) as exc_info:
        await update_section(
            db_session,
            project_id=project.id,
            section_id=sec.id,
            author_id=owner.id,
            payload=SectionUpdate(content="stale overwrite", expected_version=1),
        )
    assert exc_info.value.current_version == 2
    assert exc_info.value.current_content == "v2 text"

    # Metadata-only edit (sync_mode) works without changing content
    toggled = await update_section(
        db_session,
        project_id=project.id,
        section_id=sec.id,
        author_id=owner.id,
        payload=SectionUpdate(sync_mode="manual"),
    )
    assert toggled.sync_mode == "manual"
    assert toggled.content == "v2 text"

    await delete_section(db_session, project.id, sec.id)
    assert await db_session.get(DocSection, sec.id) is None


async def test_section_revisions_trimmed_deterministically_to_15_and_restore_appends(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("doc_s5@example.com")
    project = await make_project(owner)
    doc = await create_document(db_session, project.id, DocumentCreate(title="Hist", slug="hist"))
    sec = await create_section(
        db_session, project.id, doc.id, owner.id, SectionCreate(heading="Log", content="rev-1")
    )

    # Create 19 more edits -> 20 total revisions generated
    current_ver = sec.version
    for i in range(2, 21):
        sec = await update_section(
            db_session,
            project_id=project.id,
            section_id=sec.id,
            author_id=owner.id,
            payload=SectionUpdate(content=f"rev-{i}", expected_version=current_ver),
        )
        current_ver = sec.version

    revs = await list_section_revisions(db_session, project.id, sec.id)
    assert MAX_REVISIONS_PER_SECTION == 15
    assert len(revs) == 15
    assert [r.content for r in revs] == [f"rev-{i}" for i in range(20, 5, -1)]

    # Restore rev-10 -> revert-forward appends a new revision and bumps version
    rev_10 = next(r for r in revs if r.content == "rev-10")
    restored = await restore_section_revision(
        db_session, project.id, sec.id, rev_10.id, author_id=owner.id
    )
    assert restored.content == "rev-10"
    assert restored.version == current_ver + 1

    revs_after = await list_section_revisions(db_session, project.id, sec.id)
    assert len(revs_after) == 15
    assert revs_after[0].content == "rev-10"
    assert revs_after[0].source == "manual"


async def test_pending_update_approve_reject_stale_conflict_and_manual_guard(
    db_session: AsyncSession, make_user, make_project
):
    owner = await make_user("doc_s6@example.com")
    project = await make_project(owner)
    doc = await create_document(db_session, project.id, DocumentCreate(title="Auto", slug="auto"))
    sec = await create_section(
        db_session, project.id, doc.id, owner.id, SectionCreate(heading="API", content="v1")
    )

    # 1. Happy path approve
    p1 = PendingUpdate(
        section_id=sec.id, base_version=1, proposed_content="v1 -> auto", commit_sha="aaa111"
    )
    db_session.add(p1)
    await db_session.flush()

    approved = await approve_pending_update(
        db_session, project.id, p1.id, reviewer_id=owner.id, force=False
    )
    assert approved.status == "approved"
    assert approved.reviewed_by == owner.id
    assert approved.reviewed_at is not None

    sec_after = await db_session.get(DocSection, sec.id)
    assert sec_after.content == "v1 -> auto"
    assert sec_after.version == 2

    # Approving an already-approved update is blocked
    with pytest.raises(PendingUpdateAlreadyReviewedError):
        await approve_pending_update(db_session, project.id, p1.id, reviewer_id=owner.id)

    # 2. Stale base_version raises PendingUpdateConflictError unless force=True
    p_stale = PendingUpdate(
        section_id=sec.id, base_version=1, proposed_content="stale proposal", commit_sha="bbb222"
    )
    db_session.add(p_stale)
    await db_session.flush()

    with pytest.raises(PendingUpdateConflictError):
        await approve_pending_update(
            db_session, project.id, p_stale.id, reviewer_id=owner.id, force=False
        )

    forced = await approve_pending_update(
        db_session, project.id, p_stale.id, reviewer_id=owner.id, force=True
    )
    assert forced.status == "approved"

    # 3. Manual section blocks approve without force=True
    sec_after = await update_section(
        db_session, project.id, sec.id, owner.id, SectionUpdate(sync_mode="manual")
    )
    p_manual = PendingUpdate(
        section_id=sec.id,
        base_version=sec_after.version,
        proposed_content="auto overwrite manual",
        commit_sha="ccc333",
    )
    db_session.add(p_manual)
    await db_session.flush()

    with pytest.raises(ManualSectionProtectedError):
        await approve_pending_update(
            db_session, project.id, p_manual.id, reviewer_id=owner.id, force=False
        )

    # 4. Reject marks rejected without touching live content
    rejected = await reject_pending_update(db_session, project.id, p_manual.id, reviewer_id=owner.id)
    assert rejected.status == "rejected"
    assert rejected.reviewed_by == owner.id
    live_sec = await db_session.get(DocSection, sec.id)
    assert live_sec.content == "stale proposal"
