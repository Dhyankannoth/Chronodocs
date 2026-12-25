import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, Query, Response, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.session import get_db
from app.documents.markdown import (
    MAX_IMPORT_FILE_BYTES,
    InvalidUploadError,
    UnsupportedMediaTypeError,
    UploadTooLargeError,
    validate_markdown_extension,
)
from app.documents.schemas import (
    DocumentCreate,
    DocumentListItem,
    DocumentOut,
    DocumentUpdate,
    DocumentWithSectionsOut,
    PendingUpdateOut,
    PendingUpdateStatus,
    RevisionOut,
    SectionCreate,
    SectionOut,
    SectionUpdate,
)
from app.documents.service import (
    DocumentNotFoundError,
    DocumentWithSections,
    DuplicateSlugError,
    ManualSectionProtectedError,
    PendingUpdateAlreadyReviewedError,
    PendingUpdateConflictError,
    PendingUpdateNotFoundError,
    RevisionNotFoundError,
    SectionNotFoundError,
    SectionVersionConflictError,
    approve_pending_update,
    create_document,
    create_section,
    delete_document,
    delete_section,
    get_document,
    get_document_with_sections,
    get_pending_update_out,
    import_markdown_document,
    list_documents,
    list_pending_updates,
    list_section_revisions,
    reject_pending_update,
    restore_section_revision,
    update_document,
    update_section,
)
from app.projects.dependencies import ProjectAccess, require_project_role
from app.rag.dependencies import get_embedding_provider, get_indexing_session_factory
from app.rag.embeddings import EmbeddingProvider
from app.rag.indexing import reindex_section, reindex_sections_batch

router = APIRouter(prefix="/projects/{project_id}", tags=["documents"])

_READ_CHUNK_BYTES = 64 * 1024


def _to_doc_with_sections_out(bundle: DocumentWithSections) -> DocumentWithSectionsOut:
    doc = bundle.document
    return DocumentWithSectionsOut(
        id=doc.id,
        project_id=doc.project_id,
        title=doc.title,
        slug=doc.slug,
        created_at=doc.created_at,
        sections=[SectionOut.model_validate(sec) for sec in bundle.sections],
    )


async def _read_upload_bounded(upload: UploadFile, max_bytes: int) -> bytes:
    limit = max_bytes + 1
    chunks: list[bytes] = []
    total = 0
    while total < limit:
        to_read = min(_READ_CHUNK_BYTES, limit - total)
        chunk = await upload.read(to_read)
        if not chunk:
            break
        chunks.append(chunk)
        total += len(chunk)
    if total > max_bytes:
        raise UploadTooLargeError(
            f"File exceeds maximum allowed size of {max_bytes} bytes"
        )
    return b"".join(chunks)


@router.get("/documents", response_model=list[DocumentListItem])
async def get_documents(
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> list[DocumentListItem]:
    docs = await list_documents(db, access.project.id)
    return [DocumentListItem.model_validate(doc) for doc in docs]


@router.post("/documents", response_model=DocumentOut, status_code=status.HTTP_201_CREATED)
async def post_document(
    payload: DocumentCreate,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
) -> DocumentOut:
    try:
        doc = await create_document(db, access.project.id, payload)
        await db.commit()
    except DuplicateSlugError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return DocumentOut.model_validate(doc)


@router.post(
    "/documents/import",
    response_model=list[DocumentWithSectionsOut],
    status_code=status.HTTP_201_CREATED,
)
async def post_import_documents(
    background_tasks: BackgroundTasks,
    files: list[UploadFile] = File(...),
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_indexing_session_factory),
) -> list[DocumentWithSectionsOut]:
    if not files:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="At least one Markdown file is required",
        )

    imported: list[DocumentWithSectionsOut] = []
    try:
        for upload in files:
            safe_name = validate_markdown_extension(upload.filename)
            raw_bytes = await _read_upload_bounded(upload, MAX_IMPORT_FILE_BYTES)
            bundle = await import_markdown_document(
                db,
                project_id=access.project.id,
                author_id=access.user.id,
                filename=safe_name,
                raw_bytes=raw_bytes,
                max_bytes=MAX_IMPORT_FILE_BYTES,
            )
            imported.append(_to_doc_with_sections_out(bundle))
        await db.commit()
    except UnsupportedMediaTypeError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=str(exc),
        ) from exc
    except UploadTooLargeError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=str(exc),
        ) from exc
    except InvalidUploadError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except DuplicateSlugError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    finally:
        for upload in files:
            await upload.close()

    targets = [
        (sec.id, access.project.id, sec.version)
        for doc_out in imported
        for sec in doc_out.sections
    ]
    if targets:
        background_tasks.add_task(
            reindex_sections_batch,
            session_factory,
            targets=targets,
            provider=provider,
        )

    return imported


@router.get("/documents/{doc_id}", response_model=DocumentWithSectionsOut)
async def get_document_detail(
    doc_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> DocumentWithSectionsOut:
    bundle = await get_document_with_sections(db, access.project.id, doc_id)
    if bundle is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found",
        )
    return _to_doc_with_sections_out(bundle)


@router.patch("/documents/{doc_id}", response_model=DocumentOut)
async def patch_document(
    doc_id: uuid.UUID,
    payload: DocumentUpdate,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
) -> DocumentOut:
    doc = await get_document(db, access.project.id, doc_id)
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found",
        )
    try:
        updated = await update_document(db, doc, payload)
        await db.commit()
    except DuplicateSlugError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return DocumentOut.model_validate(updated)


@router.delete("/documents/{doc_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_document(
    doc_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
) -> Response:
    doc = await get_document(db, access.project.id, doc_id)
    if doc is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found",
        )
    await delete_document(db, doc)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/documents/{doc_id}/sections",
    response_model=SectionOut,
    status_code=status.HTTP_201_CREATED,
)
async def post_section(
    doc_id: uuid.UUID,
    payload: SectionCreate,
    background_tasks: BackgroundTasks,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_indexing_session_factory),
) -> SectionOut:
    try:
        sec = await create_section(
            db,
            access.project.id,
            doc_id,
            access.user.id,
            payload,
        )
        await db.commit()
    except DocumentNotFoundError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    background_tasks.add_task(
        reindex_section,
        session_factory,
        section_id=sec.id,
        project_id=access.project.id,
        expected_version=sec.version,
        provider=provider,
    )
    return SectionOut.model_validate(sec)


@router.patch("/sections/{section_id}", response_model=SectionOut)
async def patch_section(
    section_id: uuid.UUID,
    payload: SectionUpdate,
    background_tasks: BackgroundTasks,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_indexing_session_factory),
) -> SectionOut:
    try:
        sec = await update_section(
            db,
            access.project.id,
            section_id,
            access.user.id,
            payload,
        )
        await db.commit()
    except SectionNotFoundError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except SectionVersionConflictError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": str(exc),
                "current_version": exc.current_version,
                "current_content": exc.current_content,
            },
        ) from exc
    if payload.content is not None:
        background_tasks.add_task(
            reindex_section,
            session_factory,
            section_id=sec.id,
            project_id=access.project.id,
            expected_version=sec.version,
            provider=provider,
        )
    return SectionOut.model_validate(sec)


@router.delete("/sections/{section_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_section(
    section_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
) -> Response:
    try:
        await delete_section(db, access.project.id, section_id)
        await db.commit()
    except SectionNotFoundError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/sections/{section_id}/revisions", response_model=list[RevisionOut])
async def get_revisions(
    section_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> list[RevisionOut]:
    try:
        revs = await list_section_revisions(db, access.project.id, section_id)
    except SectionNotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    return [RevisionOut.model_validate(rev) for rev in revs]


@router.post(
    "/sections/{section_id}/revisions/{revision_id}/restore",
    response_model=SectionOut,
)
async def post_restore_revision(
    section_id: uuid.UUID,
    revision_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_indexing_session_factory),
) -> SectionOut:
    try:
        sec = await restore_section_revision(
            db,
            access.project.id,
            section_id,
            revision_id,
            author_id=access.user.id,
        )
        await db.commit()
    except (SectionNotFoundError, RevisionNotFoundError) as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    background_tasks.add_task(
        reindex_section,
        session_factory,
        section_id=sec.id,
        project_id=access.project.id,
        expected_version=sec.version,
        provider=provider,
    )
    return SectionOut.model_validate(sec)


@router.get("/pending-updates", response_model=list[PendingUpdateOut])
async def get_pending_updates(
    status_filter: PendingUpdateStatus | None = Query(default="pending", alias="status"),
    access: ProjectAccess = Depends(require_project_role("viewer")),
    db: AsyncSession = Depends(get_db),
) -> list[PendingUpdateOut]:
    return await list_pending_updates(db, access.project.id, status_filter=status_filter)


@router.post(
    "/pending-updates/{update_id}/approve",
    response_model=PendingUpdateOut,
)
async def post_approve_pending_update(
    update_id: uuid.UUID,
    background_tasks: BackgroundTasks,
    force: bool = Query(default=False),
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
    provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_indexing_session_factory),
) -> PendingUpdateOut:
    try:
        await approve_pending_update(
            db,
            access.project.id,
            update_id,
            reviewer_id=access.user.id,
            force=force,
        )
        out = await get_pending_update_out(db, access.project.id, update_id)
        await db.commit()
    except (PendingUpdateNotFoundError, SectionNotFoundError) as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except PendingUpdateAlreadyReviewedError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except (PendingUpdateConflictError, ManualSectionProtectedError) as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "message": str(exc),
                "current_version": exc.current_version,
                "current_content": exc.current_content,
            },
        ) from exc
    background_tasks.add_task(
        reindex_section,
        session_factory,
        section_id=out.section_id,
        project_id=access.project.id,
        expected_version=out.current_version,
        provider=provider,
    )
    return out


@router.post(
    "/pending-updates/{update_id}/reject",
    response_model=PendingUpdateOut,
)
async def post_reject_pending_update(
    update_id: uuid.UUID,
    access: ProjectAccess = Depends(require_project_role("editor")),
    db: AsyncSession = Depends(get_db),
) -> PendingUpdateOut:
    try:
        await reject_pending_update(
            db,
            access.project.id,
            update_id,
            reviewer_id=access.user.id,
        )
        out = await get_pending_update_out(db, access.project.id, update_id)
        await db.commit()
    except PendingUpdateNotFoundError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except PendingUpdateAlreadyReviewedError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    return out
