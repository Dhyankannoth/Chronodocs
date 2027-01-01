import inspect
import logging
import uuid
from collections.abc import Callable, Sequence
from datetime import datetime, timezone

from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.security import TokenCipher
from app.db.models import (
    DocSection,
    GenerationJob,
    OAuthAccount,
    PendingUpdate,
    Project,
)
from app.documents.markdown import sanitize_markdown
from app.generation.github import (
    GitHubClientProtocol,
    GitHubError,
    get_project_owner_id,
    parse_github_repo_url,
)
from app.generation.llm import LLMError, LLMProvider, LLMUsage
from app.generation.styles import compile_style_guidance
from app.projects.config import parse_project_doc_config
from app.rag.diff_query import build_diff_query, find_affected_auto_sections
from app.rag.embeddings import EmbeddingProvider
from app.usage.service import (
    InsufficientTokensError,
    reserve_tokens_for_job,
    settle_job_tokens,
)

logger = logging.getLogger(__name__)


async def claim_webhook_delivery(
    db: AsyncSession,
    *,
    project_id: uuid.UUID,
    delivery_id: str,
    commit_sha: str,
) -> uuid.UUID | None:
    stmt = text(
        """
        INSERT INTO github_webhook_events (project_id, delivery_id, commit_sha, status)
        VALUES (:project_id, :delivery_id, :commit_sha, 'processing')
        ON CONFLICT (project_id, delivery_id) DO UPDATE
            SET status = 'processing',
                commit_sha = EXCLUDED.commit_sha,
                error_message = NULL,
                processed_at = NULL
        WHERE github_webhook_events.status = 'failed'
        RETURNING id
        """
    )
    row = (
        await db.execute(
            stmt,
            {
                "project_id": project_id,
                "delivery_id": delivery_id,
                "commit_sha": commit_sha,
            },
        )
    ).one_or_none()
    return row.id if row is not None else None


async def mark_webhook_event_status(
    db: AsyncSession,
    *,
    event_id: uuid.UUID,
    status: str,
    error_message: str | None = None,
) -> None:
    if status not in {"processing", "processed", "failed", "skipped"}:
        raise ValueError(f"Invalid webhook event status: {status!r}")
    processed_at = None if status == "processing" else datetime.now(timezone.utc)
    await db.execute(
        text(
            """
            UPDATE github_webhook_events
            SET status = :status,
                error_message = :error_message,
                processed_at = :processed_at
            WHERE id = :event_id
            """
        ),
        {
            "event_id": event_id,
            "status": status,
            "error_message": error_message,
            "processed_at": processed_at,
        },
    )


def _scrub_error(exc: Exception, secret_token: str | None = None) -> str:
    msg = str(exc).strip() or exc.__class__.__name__
    if secret_token:
        msg = msg.replace(secret_token, "[redacted]")
    return msg[:500]


async def run_webhook_sync_job(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    event_id: uuid.UUID,
    project_id: uuid.UUID,
    before_sha: str | None,
    after_sha: str,
    commit_messages: Sequence[str],
    forced: bool,
    cipher: TokenCipher,
    github_client_factory: Callable[[str], GitHubClientProtocol],
    llm_provider: LLMProvider,
    embedding_provider: EmbeddingProvider,
    max_token_cap: int = 6000,
    max_sections: int = 5,
    min_cosine_similarity: float = 0.35,
) -> None:
    access_token: str | None = None
    job_id: uuid.UUID | None = None
    usage = LLMUsage()
    final_job_status = "failed"
    final_event_status = "failed"
    error_message: str | None = None

    try:
        # Phase 1: short read — resolve project, owner, and owner's encrypted GitHub token.
        async with session_factory() as db:
            proj = await db.get(Project, project_id)
            if proj is None or not proj.github_repo_url:
                final_event_status = "skipped"
                error_message = "Project or GitHub repository URL not found"
                return

            project_name = proj.name
            repo_url = proj.github_repo_url
            last_synced_sha = proj.last_synced_commit_sha
            raw_doc_config = proj.doc_config
            doc_config = parse_project_doc_config(raw_doc_config)
            style_guidance = compile_style_guidance(doc_config) if raw_doc_config else ""

            owner_id = await get_project_owner_id(db, project_id)
            oauth = (
                await db.execute(
                    select(OAuthAccount).where(
                        OAuthAccount.user_id == owner_id,
                        OAuthAccount.provider == "github",
                    )
                )
            ).scalar_one_or_none()
            if oauth is None:
                final_event_status = "skipped"
                error_message = "Project owner has no linked GitHub account"
                return

            owner_github_id = oauth.provider_user_id
            access_token = cipher.decrypt(oauth.encrypted_access_token)

        # Phase 2: external GitHub HTTP calls strictly outside any DB transaction.
        repo_ref = parse_github_repo_url(repo_url)
        gh_client = github_client_factory(access_token)
        await gh_client.verify_public_repo_owner(
            repo_ref.owner,
            repo_ref.repo,
            expected_owner_id=owner_github_id,
        )

        compare_base = last_synced_sha if last_synced_sha is not None else before_sha
        diff_result = await gh_client.fetch_compare_diff(
            repo_ref.owner,
            repo_ref.repo,
            compare_base,
            after_sha,
            forced=forced,
        )
        if diff_result.status in ("behind", "identical"):
            final_event_status = "skipped"
            return

        diff_query = build_diff_query(
            files=diff_result.files,
            commit_messages=commit_messages,
            doc_config=doc_config,
        )
        if not diff_query.query_text:
            final_event_status = "skipped"
            return

        # Phase 3: short read — match affected 'auto' sections with cosine floor + gather siblings.
        async with session_factory() as db:
            matched_hits = await find_affected_auto_sections(
                db,
                project_id,
                diff_query,
                provider=embedding_provider,
                max_sections=max_sections,
                min_cosine_similarity=min_cosine_similarity,
            )
            if not matched_hits:
                final_event_status = "skipped"
                return

            siblings_by_section: dict[uuid.UUID, list[tuple[str, str]]] = {}
            for hit in matched_hits:
                rows = (
                    await db.execute(
                        select(DocSection.heading, DocSection.content)
                        .where(
                            DocSection.document_id == hit.document_id,
                            DocSection.project_id == project_id,
                            DocSection.id != hit.section_id,
                        )
                        .order_by(DocSection.position.asc())
                        .limit(3)
                    )
                ).all()
                siblings_by_section[hit.section_id] = [(h, c) for h, c in rows]

        # Phase 4: short write — reserve token cap from the project's current owner.
        async with session_factory() as db:
            try:
                await reserve_tokens_for_job(
                    db,
                    user_id=owner_id,
                    project_id=project_id,
                    project_name=project_name,
                    amount=max_token_cap,
                    action="webhook_sync",
                    model_name=llm_provider.model_name,
                )
            except InsufficientTokensError:
                await db.rollback()
                final_event_status = "skipped"
                error_message = "Project owner has insufficient token balance"
                return

            job = GenerationJob(
                project_id=project_id,
                triggered_by=owner_id,
                job_type="webhook_sync",
                status="running",
                progress_pct=10,
                reserved_tokens=max_token_cap,
            )
            db.add(job)
            await db.flush()
            job_id = job.id
            await db.commit()

        # Phase 5: generate sanitized proposals, supersede stale pending rows, advance watermark.
        usage_items: list[dict[str, object]] = []
        diff_files_payload = {"diff": diff_query.diff_context} if diff_query.diff_context else {}
        for idx, hit in enumerate(matched_hits):
            remaining = max_token_cap - usage.total_tokens
            if idx > 0 and remaining < 300:
                logger.info(
                    "Stopping webhook sync job %s early to stay within token cap (%d/%d)",
                    job_id,
                    usage.total_tokens,
                    max_token_cap,
                )
                break

            max_out = max(256, min(2048, remaining))
            regen_kwargs: dict[str, object] = {
                "document_title": hit.document_title,
                "section_heading": hit.section_heading,
                "current_content": hit.content,
                "sibling_sections": siblings_by_section.get(hit.section_id, []),
                "files": diff_files_payload,
                "max_output_tokens": max_out,
            }
            try:
                regen_params = inspect.signature(llm_provider.regenerate_section_markdown).parameters
            except (TypeError, ValueError):
                regen_params = {}
            if "style_guidance" in regen_params or any(
                p.kind == inspect.Parameter.VAR_KEYWORD for p in regen_params.values()
            ):
                regen_kwargs["style_guidance"] = style_guidance
            gen_result = await llm_provider.regenerate_section_markdown(**regen_kwargs)
            usage = usage + gen_result.usage
            if gen_result.usage.total_tokens > 0:
                usage_items.append(
                    {
                        "label": f"{hit.document_title} / {hit.section_heading}",
                        "kind": "section",
                        "tokens": gen_result.usage.total_tokens,
                        "files": list(diff_query.changed_paths[:5]),
                    }
                )
            clean_proposed = sanitize_markdown(gen_result.content)

            async with session_factory() as db:
                locked_sec = (
                    await db.execute(
                        select(DocSection)
                        .where(
                            DocSection.id == hit.section_id,
                            DocSection.project_id == project_id,
                        )
                        .with_for_update()
                    )
                ).scalar_one_or_none()
                if locked_sec is None or locked_sec.sync_mode != "auto":
                    await db.rollback()
                    continue

                await db.execute(
                    update(PendingUpdate)
                    .where(
                        PendingUpdate.section_id == locked_sec.id,
                        PendingUpdate.status == "pending",
                    )
                    .values(status="superseded")
                )
                db.add(
                    PendingUpdate(
                        section_id=locked_sec.id,
                        base_version=locked_sec.version,
                        proposed_content=clean_proposed,
                        commit_sha=after_sha,
                        status="pending",
                    )
                )
                await db.commit()

        async with session_factory() as db:
            if last_synced_sha is None:
                await db.execute(
                    update(Project)
                    .where(
                        Project.id == project_id,
                        Project.last_synced_commit_sha.is_(None),
                    )
                    .values(last_synced_commit_sha=after_sha)
                )
            else:
                await db.execute(
                    update(Project)
                    .where(
                        Project.id == project_id,
                        Project.last_synced_commit_sha == last_synced_sha,
                    )
                    .values(last_synced_commit_sha=after_sha)
                )
            await db.commit()

        final_job_status = "completed"
        final_event_status = "processed"
    except (GitHubError, LLMError, ValueError) as exc:
        final_job_status = "failed"
        final_event_status = "failed"
        error_message = _scrub_error(exc, access_token)
        logger.warning("Webhook sync event %s failed: %s", event_id, error_message)
    except Exception as exc:  # pragma: no cover - defensive background-task boundary
        final_job_status = "failed"
        final_event_status = "failed"
        error_message = "Unexpected error during webhook sync"
        logger.exception(
            "Unexpected error in webhook sync event %s: %s",
            event_id,
            exc.__class__.__name__,
        )
    finally:
        try:
            async with session_factory() as db:
                if job_id is not None:
                    sec_count = len(usage_items) if "usage_items" in locals() else 0
                    sec_word = "section" if sec_count == 1 else "sections"
                    webhook_details = {
                        "summary": f"Webhook sync for commit {after_sha[:7]} ({sec_count} {sec_word})",
                        "commit_sha": after_sha,
                        "items": usage_items if "usage_items" in locals() else [],
                    }
                    await settle_job_tokens(
                        db,
                        job_id=job_id,
                        actual_prompt_tokens=usage.prompt_tokens,
                        actual_completion_tokens=usage.completion_tokens,
                        actual_total_tokens=usage.total_tokens,
                        model_name=llm_provider.model_name,
                        action="webhook_sync",
                        final_status=final_job_status,
                        error_message=error_message,
                        progress_pct=100 if final_job_status == "completed" else None,
                        details=webhook_details,
                    )
                await mark_webhook_event_status(
                    db,
                    event_id=event_id,
                    status=final_event_status,
                    error_message=error_message,
                )
                await db.commit()
        except Exception:  # pragma: no cover - defensive settlement boundary
            logger.exception("Failed to finalize webhook sync event %s", event_id)
