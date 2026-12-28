import logging
import uuid
from collections.abc import Sequence

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import DocSection, Document, GenerationJob, Project, SectionRevision
from app.documents.markdown import (
    normalize_slug,
    sanitize_markdown,
    split_markdown_into_sections,
)
from app.generation.github import (
    GitHubClientProtocol,
    GitHubError,
    build_repo_map,
    parse_github_repo_url,
)
from app.generation.llm import LLMError, LLMProvider, LLMUsage, PlannedDoc
from app.rag.embeddings import EmbeddingProvider
from app.rag.indexing import reindex_project
from app.usage.service import settle_job_tokens

logger = logging.getLogger(__name__)

MAX_DOCS_PER_GEN = 8
MAX_FILES_PER_DOC = 8


def sanitize_doc_plan(
    raw_docs: Sequence[PlannedDoc],
    allowed_paths: set[str],
    *,
    max_docs: int = MAX_DOCS_PER_GEN,
    max_files_per_doc: int = MAX_FILES_PER_DOC,
) -> list[PlannedDoc]:
    cleaned: list[PlannedDoc] = []
    used_slugs: set[str] = set()

    for doc in raw_docs:
        valid_files: list[str] = []
        seen_files: set[str] = set()
        for path in doc.files_to_read:
            norm = path.strip().replace("\\", "/")
            if norm not in allowed_paths or norm in seen_files:
                continue
            seen_files.add(norm)
            valid_files.append(norm)
            if len(valid_files) >= max_files_per_doc:
                break

        if not valid_files:
            continue

        try:
            base_slug = normalize_slug(doc.slug or doc.title)
        except ValueError:
            try:
                base_slug = normalize_slug(doc.title)
            except ValueError:
                base_slug = "doc"

        slug = base_slug
        suffix = 2
        while slug in used_slugs:
            slug = f"{base_slug}-{suffix}"
            suffix += 1
        used_slugs.add(slug)

        cleaned.append(
            PlannedDoc(
                title=doc.title.strip() or slug.replace("-", " ").title(),
                slug=slug,
                summary=doc.summary.strip(),
                files_to_read=valid_files,
            )
        )
        if len(cleaned) >= max_docs:
            break

    return cleaned


async def _update_job_progress(
    session_factory: async_sessionmaker[AsyncSession],
    job_id: uuid.UUID,
    *,
    status: str | None = None,
    progress_pct: int,
) -> None:
    values: dict[str, object] = {"progress_pct": max(0, min(100, progress_pct))}
    if status is not None:
        values["status"] = status
    async with session_factory() as db:
        await db.execute(
            update(GenerationJob).where(GenerationJob.id == job_id).values(**values)
        )
        await db.commit()


def _safe_error_message(exc: Exception) -> str:
    msg = str(exc).strip() or exc.__class__.__name__
    return msg[:500]


async def run_full_generation_job(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    job_id: uuid.UUID,
    project_id: uuid.UUID,
    actor_id: uuid.UUID | None,
    repo_url: str,
    branch: str,
    expected_owner_id: str,
    github_client: GitHubClientProtocol,
    llm_provider: LLMProvider,
    embedding_provider: EmbeddingProvider,
    max_token_cap: int = 25000,
) -> None:
    usage = LLMUsage()
    usage_items: list[dict[str, object]] = []
    commit_sha: str | None = None
    generated_doc_count = 0
    files_read_count = 0
    final_status = "failed"
    error_message: str | None = None
    final_progress = 0

    try:
        await _update_job_progress(session_factory, job_id, status="running", progress_pct=5)

        repo_ref = parse_github_repo_url(repo_url)
        # Re-verify public repo & numeric owner ID (closes TOCTOU window between enqueue and run).
        await github_client.verify_public_repo_owner(
            repo_ref.owner,
            repo_ref.repo,
            expected_owner_id=expected_owner_id,
        )
        await _update_job_progress(session_factory, job_id, progress_pct=15)

        # Pin default_branch -> immutable commit_sha and fetch filtered tree.
        pinned_tree = await github_client.fetch_pinned_tree(
            repo_ref.owner, repo_ref.repo, branch
        )
        commit_sha = pinned_tree.commit_sha
        if not pinned_tree.entries:
            raise GitHubError("Repository has no eligible text files to document")

        entries_by_path = {entry.path: entry for entry in pinned_tree.entries}
        repo_map = build_repo_map(pinned_tree.entries)
        await _update_job_progress(session_factory, job_id, progress_pct=25)

        # Pass 1: Repo map -> Structured Output plan.
        plan_result = await llm_provider.plan_docs(repo_map, max_docs=MAX_DOCS_PER_GEN)
        usage = usage + plan_result.usage
        if plan_result.usage.total_tokens > 0:
            usage_items.append(
                {
                    "label": "Repository plan",
                    "kind": "plan",
                    "tokens": plan_result.usage.total_tokens,
                    "files": [],
                }
            )
        planned_docs = sanitize_doc_plan(
            plan_result.docs,
            set(entries_by_path.keys()),
            max_docs=MAX_DOCS_PER_GEN,
            max_files_per_doc=MAX_FILES_PER_DOC,
        )
        if not planned_docs:
            raise LLMError("LLM did not produce any valid documentation plans from the repository tree")

        await _update_job_progress(session_factory, job_id, progress_pct=40)

        # Pass 2: Fetch only whitelisted pinned files and generate sanitized Markdown per doc.
        generated_bundles: list[tuple[PlannedDoc, list]] = []
        blob_cache: dict[str, str] = {}
        total_docs = len(planned_docs)

        for idx, doc_plan in enumerate(planned_docs):
            remaining_tokens = max_token_cap - usage.total_tokens
            if idx > 0 and remaining_tokens < 500:
                logger.info(
                    "Stopping generation job %s early to stay within token cap (%d/%d)",
                    job_id,
                    usage.total_tokens,
                    max_token_cap,
                )
                break

            files_payload: dict[str, str] = {}
            for path in doc_plan.files_to_read:
                if path in blob_cache:
                    files_payload[path] = blob_cache[path]
                    continue
                entry = entries_by_path.get(path)
                if entry is None:
                    continue
                try:
                    blob_text = await github_client.fetch_blob_text(
                        repo_ref.owner, repo_ref.repo, entry.sha
                    )
                except GitHubError as exc:
                    logger.warning(
                        "Skipping unreadable blob %s in job %s: %s", path, job_id, exc
                    )
                    continue
                blob_cache[path] = blob_text
                files_payload[path] = blob_text

            if not files_payload:
                continue

            max_out = max(256, min(4096, max_token_cap - usage.total_tokens))
            gen_result = await llm_provider.generate_doc_markdown(
                doc_plan,
                files_payload,
                max_output_tokens=max_out,
            )
            usage = usage + gen_result.usage
            if gen_result.usage.total_tokens > 0:
                usage_items.append(
                    {
                        "label": doc_plan.title,
                        "kind": "document",
                        "tokens": gen_result.usage.total_tokens,
                        "files": list(files_payload.keys()),
                    }
                )

            parsed_sections = split_markdown_into_sections(
                gen_result.content, fallback_title=doc_plan.title
            )
            generated_bundles.append((doc_plan, parsed_sections))
            generated_doc_count = len(generated_bundles)
            files_read_count = len(blob_cache)
            pct = 40 + int(((idx + 1) / total_docs) * 40)
            await _update_job_progress(session_factory, job_id, progress_pct=pct)

        if not generated_bundles:
            raise LLMError("No documentation pages could be generated from the repository")

        # Persist documents, sections, revisions, and commit SHA in one short transaction.
        async with session_factory() as db:
            for doc_plan, parsed_sections in generated_bundles:
                doc = Document(
                    project_id=project_id,
                    title=doc_plan.title,
                    slug=doc_plan.slug,
                )
                db.add(doc)
                await db.flush()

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
                    db.add(
                        SectionRevision(
                            section_id=sec.id,
                            content=clean_content,
                            source="auto",
                            author_id=actor_id,
                            commit_sha=pinned_tree.commit_sha,
                        )
                    )

            await db.execute(
                update(Project)
                .where(Project.id == project_id)
                .values(last_synced_commit_sha=pinned_tree.commit_sha)
            )
            await db.commit()

        await _update_job_progress(session_factory, job_id, progress_pct=90)

        # Index newly generated sections for Part 1 hybrid search (gracefully ignores embedding outages).
        try:
            await reindex_project(
                session_factory,
                project_id=project_id,
                provider=embedding_provider,
            )
        except Exception:  # pragma: no cover - defensive indexing boundary
            logger.exception("Post-generation reindex failed for project %s", project_id)

        final_status = "completed"
        final_progress = 100
    except (GitHubError, LLMError, ValueError) as exc:
        final_status = "failed"
        error_message = _safe_error_message(exc)
        logger.warning("Generation job %s failed: %s", job_id, error_message)
    except Exception as exc:  # pragma: no cover - defensive job boundary
        final_status = "failed"
        error_message = "Unexpected error during documentation generation"
        logger.exception("Unexpected error in generation job %s: %s", job_id, exc.__class__.__name__)
    finally:
        try:
            doc_word = "doc" if generated_doc_count == 1 else "docs"
            file_word = "file" if files_read_count == 1 else "files"
            usage_details: dict[str, object] = {
                "summary": (
                    f"Generated {generated_doc_count} {doc_word} from {files_read_count} {file_word}"
                    if generated_doc_count > 0
                    else "Full repository generation attempt"
                ),
                "commit_sha": commit_sha,
                "items": usage_items,
            }
            async with session_factory() as db:
                await settle_job_tokens(
                    db,
                    job_id=job_id,
                    actual_prompt_tokens=usage.prompt_tokens,
                    actual_completion_tokens=usage.completion_tokens,
                    actual_total_tokens=usage.total_tokens,
                    model_name=llm_provider.model_name,
                    action="full_gen",
                    final_status=final_status,
                    error_message=error_message,
                    progress_pct=final_progress if final_status == "completed" else None,
                    details=usage_details,
                )
                await db.commit()
        except Exception:  # pragma: no cover - defensive settlement boundary
            logger.exception("Failed to settle tokens for generation job %s", job_id)
