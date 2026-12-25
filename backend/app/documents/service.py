import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

import psycopg.errors
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import DocSection, Document, PendingUpdate, SectionRevision
from app.documents.markdown import (
    MAX_IMPORT_FILE_BYTES,
    InvalidUploadError,
    sanitize_markdown,
    slugify_document_name,
    split_markdown_into_sections,
    title_from_filename,
    validate_markdown_upload,
)
from app.documents.schemas import (
    DocumentCreate,
    DocumentUpdate,
    PendingUpdateOut,
    SectionCreate,
    SectionUpdate,
)

MAX_REVISIONS_PER_SECTION = 15
POSITION_STEP = 100


class DuplicateSlugError(Exception):
    """Raised when a document slug already exists in the project."""


class DocumentNotFoundError(Exception):
    """Raised when a document does not exist in the specified project."""


class SectionNotFoundError(Exception):
    """Raised when a section does not exist in the specified project."""


class RevisionNotFoundError(Exception):
    """Raised when a revision does not exist for the specified section."""


class PendingUpdateNotFoundError(Exception):
    """Raised when a pending update does not exist in the specified project."""


class SectionVersionConflictError(Exception):
    """Raised when expected_version does not match the live section version."""

    def __init__(self, current_version: int, current_content: str) -> None:
        super().__init__(
            f"Section version conflict (current version is {current_version})"
        )
        self.current_version = current_version
        self.current_content = current_content


class PendingUpdateAlreadyReviewedError(Exception):
    """Raised when trying to approve or reject a non-pending update."""


class PendingUpdateConflictError(Exception):
    """Raised when live section version has moved past pending_update.base_version."""

    def __init__(
        self,
        current_version: int,
        current_content: str,
        base_version: int,
    ) -> None:
        super().__init__(
            f"Section was modified (base version {base_version}, current version {current_version})"
        )
        self.current_version = current_version
        self.current_content = current_content
        self.base_version = base_version


class ManualSectionProtectedError(Exception):
    """Raised when approving an auto-update on a manual section without force=True."""

    def __init__(self, current_version: int, current_content: str) -> None:
        super().__init__(
            "Section sync_mode is 'manual'; pass force=true to overwrite it"
        )
        self.current_version = current_version
        self.current_content = current_content


@dataclass(slots=True)
class DocumentWithSections:
    document: Document
    sections: list[DocSection]


def _is_unique_violation(exc: IntegrityError) -> bool:
    orig = exc.orig
    if isinstance(orig, psycopg.errors.UniqueViolation):
        return True
    return getattr(orig, "sqlstate", None) == "23505"


async def _append_revision_and_trim(
    db: AsyncSession,
    *,
    section_id: uuid.UUID,
    content: str,
    source: str,
    author_id: uuid.UUID | None = None,
    commit_sha: str | None = None,
) -> SectionRevision:
    """Insert a revision with a strictly monotonic timestamp and trim to newest 15 rows."""
    insert_stmt = text(
        """
        INSERT INTO section_revisions (section_id, content, source, author_id, commit_sha, created_at)
        VALUES (
            :section_id,
            :content,
            :source,
            :author_id,
            :commit_sha,
            GREATEST(
                clock_timestamp(),
                COALESCE(
                    (
                        SELECT MAX(created_at) + interval '1 microsecond'
                        FROM section_revisions
                        WHERE section_id = :section_id
                    ),
                    clock_timestamp()
                )
            )
        )
        RETURNING id
        """
    )
    rev_id = (
        await db.execute(
            insert_stmt,
            {
                "section_id": section_id,
                "content": content,
                "source": source,
                "author_id": author_id,
                "commit_sha": commit_sha,
            },
        )
    ).scalar_one()

    trim_stmt = text(
        """
        DELETE FROM section_revisions
        WHERE section_id = :section_id
          AND id NOT IN (
              SELECT id
              FROM section_revisions
              WHERE section_id = :section_id
              ORDER BY created_at DESC, id DESC
              LIMIT :keep_limit
          )
        """
    )
    await db.execute(
        trim_stmt,
        {"section_id": section_id, "keep_limit": MAX_REVISIONS_PER_SECTION},
    )

    rev = await db.get(SectionRevision, rev_id, populate_existing=True)
    assert rev is not None
    return rev


async def _resolve_section_position(
    db: AsyncSession,
    document_id: uuid.UUID,
    *,
    target_section: DocSection | None,
    requested_position: int | None,
) -> int:
    """Compute a unique section position, rebalancing to 100-step gaps on collision."""
    await db.execute(
        select(Document.id).where(Document.id == document_id).with_for_update()
    )

    stmt = (
        select(DocSection)
        .where(DocSection.document_id == document_id)
        .order_by(DocSection.position.asc(), DocSection.id.asc())
        .with_for_update()
    )
    all_sections = list((await db.execute(stmt)).scalars())
    others = [
        s for s in all_sections if target_section is None or s.id != target_section.id
    ]

    if requested_position is None:
        if not others:
            return POSITION_STEP
        max_pos = max(s.position for s in others)
        return ((max_pos // POSITION_STEP) + 1) * POSITION_STEP

    collides = any(s.position == requested_position for s in others)
    if not collides:
        return requested_position

    # Insert a placeholder at the first existing section with position >= requested_position,
    # then reassign clean 100, 200, 300... gaps across the document.
    insert_at = len(others)
    for idx, sec in enumerate(others):
        if sec.position >= requested_position:
            insert_at = idx
            break

    ordered: list[DocSection | None] = list(others)
    ordered.insert(insert_at, None)

    target_new_pos = POSITION_STEP
    for idx, item in enumerate(ordered):
        new_pos = (idx + 1) * POSITION_STEP
        if item is None:
            target_new_pos = new_pos
        else:
            item.position = new_pos

    await db.flush()
    return target_new_pos


async def list_documents(
    db: AsyncSession,
    project_id: uuid.UUID,
) -> list[Document]:
    stmt = (
        select(Document)
        .where(Document.project_id == project_id)
        .order_by(Document.created_at.desc(), Document.id.desc())
    )
    return list((await db.execute(stmt)).scalars())


async def create_document(
    db: AsyncSession,
    project_id: uuid.UUID,
    payload: DocumentCreate,
) -> Document:
    assert payload.slug is not None
    doc = Document(
        project_id=project_id,
        title=payload.title,
        slug=payload.slug,
    )
    try:
        async with db.begin_nested():
            db.add(doc)
            await db.flush()
    except IntegrityError as exc:
        if _is_unique_violation(exc):
            raise DuplicateSlugError(
                f"Document slug '{payload.slug}' already exists in this project"
            ) from exc
        raise
    return doc


async def get_document(
    db: AsyncSession,
    project_id: uuid.UUID,
    doc_id: uuid.UUID,
) -> Document | None:
    stmt = select(Document).where(
        Document.id == doc_id,
        Document.project_id == project_id,
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def get_document_with_sections(
    db: AsyncSession,
    project_id: uuid.UUID,
    doc_id: uuid.UUID,
) -> DocumentWithSections | None:
    doc = await get_document(db, project_id, doc_id)
    if doc is None:
        return None
    sec_stmt = (
        select(DocSection)
        .where(
            DocSection.document_id == doc.id,
            DocSection.project_id == project_id,
        )
        .order_by(DocSection.position.asc(), DocSection.id.asc())
    )
    sections = list((await db.execute(sec_stmt)).scalars())
    return DocumentWithSections(document=doc, sections=sections)


async def update_document(
    db: AsyncSession,
    doc: Document,
    payload: DocumentUpdate,
) -> Document:
    fields = payload.model_fields_set
    new_title = payload.title if "title" in fields and payload.title is not None else doc.title
    new_slug = payload.slug if "slug" in fields and payload.slug is not None else doc.slug

    try:
        async with db.begin_nested():
            doc.title = new_title
            doc.slug = new_slug
            await db.flush()
    except IntegrityError as exc:
        if _is_unique_violation(exc):
            raise DuplicateSlugError(
                f"Document slug '{new_slug}' already exists in this project"
            ) from exc
        raise
    return doc


async def delete_document(
    db: AsyncSession,
    doc: Document,
) -> None:
    await db.execute(delete(Document).where(Document.id == doc.id))
    await db.flush()


async def import_markdown_document(
    db: AsyncSession,
    *,
    project_id: uuid.UUID,
    author_id: uuid.UUID,
    filename: str | None,
    raw_bytes: bytes,
    max_bytes: int = MAX_IMPORT_FILE_BYTES,
    slug_override: str | None = None,
    title_override: str | None = None,
    commit_sha: str | None = None,
) -> DocumentWithSections:
    safe_name, md_text = validate_markdown_upload(
        filename,
        raw_bytes,
        max_bytes=max_bytes,
    )
    try:
        slug = (
            slugify_document_name(slug_override)
            if slug_override is not None
            else slugify_document_name(safe_name)
        )
    except ValueError as exc:
        raise InvalidUploadError(str(exc)) from exc

    title = title_override.strip() if title_override and title_override.strip() else title_from_filename(safe_name)
    parsed_sections = split_markdown_into_sections(md_text, fallback_title=title)

    doc = await create_document(
        db,
        project_id,
        DocumentCreate(title=title, slug=slug),
    )

    created_sections: list[DocSection] = []
    for parsed in parsed_sections:
        clean_content = sanitize_markdown(parsed.content)
        sec = DocSection(
            document_id=doc.id,
            project_id=project_id,
            heading=parsed.heading,
            heading_level=parsed.heading_level,
            position=parsed.position,
            content=clean_content,
            sync_mode="auto",
            version=1,
        )
        db.add(sec)
        await db.flush()
        await _append_revision_and_trim(
            db,
            section_id=sec.id,
            content=clean_content,
            source="import",
            author_id=author_id,
            commit_sha=commit_sha,
        )
        created_sections.append(sec)

    return DocumentWithSections(document=doc, sections=created_sections)


async def create_section(
    db: AsyncSession,
    project_id: uuid.UUID,
    document_id: uuid.UUID,
    author_id: uuid.UUID,
    payload: SectionCreate,
) -> DocSection:
    doc = await get_document(db, project_id, document_id)
    if doc is None:
        raise DocumentNotFoundError("Document not found")

    position = await _resolve_section_position(
        db,
        doc.id,
        target_section=None,
        requested_position=payload.position,
    )
    clean_content = sanitize_markdown(payload.content)
    sec = DocSection(
        document_id=doc.id,
        project_id=project_id,
        heading=payload.heading,
        heading_level=payload.heading_level,
        position=position,
        content=clean_content,
        sync_mode=payload.sync_mode,
        version=1,
    )
    db.add(sec)
    await db.flush()

    await _append_revision_and_trim(
        db,
        section_id=sec.id,
        content=clean_content,
        source="manual",
        author_id=author_id,
    )
    return sec


async def update_section(
    db: AsyncSession,
    project_id: uuid.UUID,
    section_id: uuid.UUID,
    author_id: uuid.UUID,
    payload: SectionUpdate,
) -> DocSection:
    fields = payload.model_fields_set

    if payload.content is not None:
        if payload.expected_version is None:
            raise ValueError("expected_version is required when updating content")

        clean_content = sanitize_markdown(payload.content)
        new_position: int | None = None
        if "position" in fields and payload.position is not None:
            current = (
                await db.execute(
                    select(DocSection).where(
                        DocSection.id == section_id,
                        DocSection.project_id == project_id,
                    )
                )
            ).scalar_one_or_none()
            if current is None:
                raise SectionNotFoundError("Section not found")
            new_position = await _resolve_section_position(
                db,
                current.document_id,
                target_section=current,
                requested_position=payload.position,
            )

        values: dict[str, object] = {
            "content": clean_content,
            "version": DocSection.version + 1,
            "updated_at": func.now(),
        }
        if "heading" in fields and payload.heading is not None:
            values["heading"] = payload.heading
        if "heading_level" in fields and payload.heading_level is not None:
            values["heading_level"] = payload.heading_level
        if "sync_mode" in fields and payload.sync_mode is not None:
            values["sync_mode"] = payload.sync_mode
        if new_position is not None:
            values["position"] = new_position

        update_stmt = (
            update(DocSection)
            .where(
                DocSection.id == section_id,
                DocSection.project_id == project_id,
                DocSection.version == payload.expected_version,
            )
            .values(**values)
            .returning(DocSection.id)
        )
        updated_id = (await db.execute(update_stmt)).scalar_one_or_none()
        if updated_id is None:
            existing = (
                await db.execute(
                    select(DocSection).where(
                        DocSection.id == section_id,
                        DocSection.project_id == project_id,
                    )
                )
            ).scalar_one_or_none()
            if existing is None:
                raise SectionNotFoundError("Section not found")
            raise SectionVersionConflictError(
                current_version=existing.version,
                current_content=existing.content,
            )

        await _append_revision_and_trim(
            db,
            section_id=section_id,
            content=clean_content,
            source="manual",
            author_id=author_id,
        )
        refreshed = await db.get(DocSection, updated_id, populate_existing=True)
        assert refreshed is not None
        return refreshed

    # Metadata-only update (no content change)
    stmt = (
        select(DocSection)
        .where(
            DocSection.id == section_id,
            DocSection.project_id == project_id,
        )
        .with_for_update()
    )
    sec = (await db.execute(stmt)).scalar_one_or_none()
    if sec is None:
        raise SectionNotFoundError("Section not found")

    if payload.expected_version is not None and sec.version != payload.expected_version:
        raise SectionVersionConflictError(
            current_version=sec.version,
            current_content=sec.content,
        )

    if "heading" in fields and payload.heading is not None:
        sec.heading = payload.heading
    if "heading_level" in fields and payload.heading_level is not None:
        sec.heading_level = payload.heading_level
    if "sync_mode" in fields and payload.sync_mode is not None:
        sec.sync_mode = payload.sync_mode
    if "position" in fields and payload.position is not None:
        sec.position = await _resolve_section_position(
            db,
            sec.document_id,
            target_section=sec,
            requested_position=payload.position,
        )

    sec.updated_at = datetime.now(timezone.utc)
    await db.flush()
    return sec


async def delete_section(
    db: AsyncSession,
    project_id: uuid.UUID,
    section_id: uuid.UUID,
) -> None:
    stmt = select(DocSection).where(
        DocSection.id == section_id,
        DocSection.project_id == project_id,
    )
    sec = (await db.execute(stmt)).scalar_one_or_none()
    if sec is None:
        raise SectionNotFoundError("Section not found")
    await db.delete(sec)
    await db.flush()


async def list_section_revisions(
    db: AsyncSession,
    project_id: uuid.UUID,
    section_id: uuid.UUID,
) -> list[SectionRevision]:
    sec = (
        await db.execute(
            select(DocSection.id).where(
                DocSection.id == section_id,
                DocSection.project_id == project_id,
            )
        )
    ).scalar_one_or_none()
    if sec is None:
        raise SectionNotFoundError("Section not found")

    stmt = (
        select(SectionRevision)
        .where(SectionRevision.section_id == section_id)
        .order_by(SectionRevision.created_at.desc(), SectionRevision.id.desc())
    )
    return list((await db.execute(stmt)).scalars())


async def restore_section_revision(
    db: AsyncSession,
    project_id: uuid.UUID,
    section_id: uuid.UUID,
    revision_id: uuid.UUID,
    *,
    author_id: uuid.UUID,
) -> DocSection:
    sec = (
        await db.execute(
            select(DocSection)
            .where(
                DocSection.id == section_id,
                DocSection.project_id == project_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if sec is None:
        raise SectionNotFoundError("Section not found")

    rev = (
        await db.execute(
            select(SectionRevision).where(
                SectionRevision.id == revision_id,
                SectionRevision.section_id == section_id,
            )
        )
    ).scalar_one_or_none()
    if rev is None:
        raise RevisionNotFoundError("Revision not found")

    sec.content = rev.content
    sec.version += 1
    sec.updated_at = datetime.now(timezone.utc)
    await db.flush()

    await _append_revision_and_trim(
        db,
        section_id=sec.id,
        content=rev.content,
        source="manual",
        author_id=author_id,
    )
    return sec


def _to_pending_update_out(pending: PendingUpdate, sec: DocSection) -> PendingUpdateOut:
    return PendingUpdateOut(
        id=pending.id,
        section_id=pending.section_id,
        document_id=sec.document_id,
        section_heading=sec.heading,
        base_version=pending.base_version,
        current_version=sec.version,
        current_content=sec.content,
        sync_mode=sec.sync_mode,
        proposed_content=pending.proposed_content,
        commit_sha=pending.commit_sha,
        status=pending.status,
        reviewed_by=pending.reviewed_by,
        reviewed_at=pending.reviewed_at,
        created_at=pending.created_at,
    )


async def list_pending_updates(
    db: AsyncSession,
    project_id: uuid.UUID,
    status_filter: str | None = "pending",
) -> list[PendingUpdateOut]:
    stmt = (
        select(PendingUpdate, DocSection)
        .join(DocSection, DocSection.id == PendingUpdate.section_id)
        .where(DocSection.project_id == project_id)
        .order_by(PendingUpdate.created_at.desc(), PendingUpdate.id.desc())
    )
    if status_filter is not None:
        stmt = stmt.where(PendingUpdate.status == status_filter)
    rows = (await db.execute(stmt)).all()
    return [_to_pending_update_out(pending, sec) for pending, sec in rows]


async def get_pending_update_out(
    db: AsyncSession,
    project_id: uuid.UUID,
    update_id: uuid.UUID,
) -> PendingUpdateOut:
    stmt = (
        select(PendingUpdate, DocSection)
        .join(DocSection, DocSection.id == PendingUpdate.section_id)
        .where(
            PendingUpdate.id == update_id,
            DocSection.project_id == project_id,
        )
    )
    row = (await db.execute(stmt)).one_or_none()
    if row is None:
        raise PendingUpdateNotFoundError("Pending update not found")
    pending, sec = row
    return _to_pending_update_out(pending, sec)


async def approve_pending_update(
    db: AsyncSession,
    project_id: uuid.UUID,
    update_id: uuid.UUID,
    *,
    reviewer_id: uuid.UUID,
    force: bool = False,
) -> PendingUpdate:
    row_stmt = (
        select(PendingUpdate)
        .join(DocSection, DocSection.id == PendingUpdate.section_id)
        .where(
            PendingUpdate.id == update_id,
            DocSection.project_id == project_id,
        )
        .with_for_update(of=PendingUpdate)
    )
    pending = (await db.execute(row_stmt)).scalar_one_or_none()
    if pending is None:
        raise PendingUpdateNotFoundError("Pending update not found")
    if pending.status != "pending":
        raise PendingUpdateAlreadyReviewedError(
            f"Update has already been reviewed (status: {pending.status})"
        )

    sec = (
        await db.execute(
            select(DocSection)
            .where(
                DocSection.id == pending.section_id,
                DocSection.project_id == project_id,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    if sec is None:
        raise SectionNotFoundError("Section not found")

    if not force:
        if sec.sync_mode == "manual":
            raise ManualSectionProtectedError(
                current_version=sec.version,
                current_content=sec.content,
            )
        if sec.version != pending.base_version:
            raise PendingUpdateConflictError(
                current_version=sec.version,
                current_content=sec.content,
                base_version=pending.base_version,
            )

    clean_content = sanitize_markdown(pending.proposed_content)
    sec.content = clean_content
    sec.version += 1
    sec.updated_at = datetime.now(timezone.utc)

    pending.status = "approved"
    pending.reviewed_by = reviewer_id
    pending.reviewed_at = datetime.now(timezone.utc)
    await db.flush()

    await _append_revision_and_trim(
        db,
        section_id=sec.id,
        content=clean_content,
        source="auto",
        author_id=reviewer_id,
        commit_sha=pending.commit_sha,
    )
    return pending


async def reject_pending_update(
    db: AsyncSession,
    project_id: uuid.UUID,
    update_id: uuid.UUID,
    *,
    reviewer_id: uuid.UUID,
) -> PendingUpdate:
    row_stmt = (
        select(PendingUpdate)
        .join(DocSection, DocSection.id == PendingUpdate.section_id)
        .where(
            PendingUpdate.id == update_id,
            DocSection.project_id == project_id,
        )
        .with_for_update(of=PendingUpdate)
    )
    pending = (await db.execute(row_stmt)).scalar_one_or_none()
    if pending is None:
        raise PendingUpdateNotFoundError("Pending update not found")
    if pending.status != "pending":
        raise PendingUpdateAlreadyReviewedError(
            f"Update has already been reviewed (status: {pending.status})"
        )

    pending.status = "rejected"
    pending.reviewed_by = reviewer_id
    pending.reviewed_at = datetime.now(timezone.utc)
    await db.flush()
    return pending
