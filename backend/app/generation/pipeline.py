import ast
import asyncio
import inspect
import logging
import re
import uuid
from collections.abc import Awaitable, Callable, Sequence

from sqlalchemy import select, update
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
    is_trackable_code_path,
    parse_github_repo_url,
)
from app.generation.llm import LLMError, LLMProvider, LLMTransientError, LLMUsage, PlannedDoc
from app.generation.quality import (
    MIN_TOKENS_FOR_REPAIR,
    evaluate_doc_quality,
    is_better_quality,
)
from app.generation.styles import StyleMetrics, compile_style_guidance
from app.projects.config import ProjectDocConfig, matches_tracked_paths
from app.rag.embeddings import EmbeddingProvider
from app.rag.indexing import reindex_project
from app.usage.service import settle_job_tokens

logger = logging.getLogger(__name__)

MAX_DOCS_PER_GEN = 8
MAX_FILES_PER_DOC = 8
DEFAULT_MAX_CHARS_PER_DOC = 48_000
ANCHOR_FILES_MAX_CHARS = 5_000
ANCHOR_FILES_MAX_COUNT = 4
_TRUNCATION_MARKER = "\n... [truncated]"
_OUTLINE_MARKER = "\n... [truncated; file outline follows]\n"

_ANCHOR_BASENAME_PRIORITY = (
    "readme.md",
    "readme.markdown",
    "pyproject.toml",
    "package.json",
    "requirements.txt",
    "docker-compose.yml",
    "docker-compose.yaml",
    "dockerfile",
)

_TS_JS_SUFFIXES = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
_TS_JS_OUTLINE_RE = re.compile(
    r"^(?:import\s+.+|export\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|const|let|enum)\s+.+|"
    r"(?:router|app)\.(?:get|post|put|patch|delete)\(.+)$"
)


def sanitize_doc_plan(
    raw_docs: Sequence[PlannedDoc],
    allowed_paths: set[str],
    *,
    max_docs: int = MAX_DOCS_PER_GEN,
    max_files_per_doc: int = MAX_FILES_PER_DOC,
    reserved_slugs: set[str] | None = None,
) -> list[PlannedDoc]:
    cleaned: list[PlannedDoc] = []
    used_slugs: set[str] = set(reserved_slugs or ())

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
                required_sections=[s.strip() for s in doc.required_sections if s.strip()][:8],
                out_of_scope=doc.out_of_scope.strip(),
            )
        )
        if len(cleaned) >= max_docs:
            break

    return cleaned


def _extract_python_outline(content: str) -> str:
    try:
        tree = ast.parse(content)
    except SyntaxError:
        return ""

    lines: list[str] = []
    for node in tree.body:
        if isinstance(node, ast.Import):
            names = ", ".join(alias.name for alias in node.names)
            lines.append(f"import {names}")
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            names = ", ".join(alias.name for alias in node.names[:6])
            lines.append(f"from {mod} import {names}")
        elif isinstance(node, ast.ClassDef):
            bases = ", ".join(ast.unparse(b) for b in node.bases) if node.bases else ""
            header = f"class {node.name}({bases}):" if bases else f"class {node.name}:"
            lines.append(header)
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    prefix = "async def" if isinstance(item, ast.AsyncFunctionDef) else "def"
                    lines.append(f"  {prefix} {item.name}({ast.unparse(item.args)})")
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for dec in node.decorator_list:
                try:
                    lines.append(f"@{ast.unparse(dec)}")
                except Exception:
                    continue
            prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
            lines.append(f"{prefix} {node.name}({ast.unparse(node.args)})")

    return "\n".join(lines)


def _extract_ts_js_outline(content: str) -> str:
    lines: list[str] = []
    for raw in content.splitlines():
        stripped = raw.strip()
        if _TS_JS_OUTLINE_RE.match(stripped):
            lines.append(stripped[:160])
    return "\n".join(lines)


def _summarize_oversized_file(path: str, content: str, share: int) -> str:
    if share <= 0:
        return ""
    if share <= len(_TRUNCATION_MARKER):
        return _TRUNCATION_MARKER[:share]

    lower = path.lower()
    outline = ""
    if lower.endswith(".py"):
        outline = _extract_python_outline(content)
    elif lower.endswith(_TS_JS_SUFFIXES):
        outline = _extract_ts_js_outline(content)

    if outline and share > len(_OUTLINE_MARKER) + 80:
        max_outline = min(len(outline), (share - len(_OUTLINE_MARKER)) * 2 // 3)
        outline_part = outline[:max_outline].rstrip()
        if len(outline_part) < len(outline):
            outline_part = outline_part.rsplit("\n", 1)[0] or outline_part
        head_budget = share - len(_OUTLINE_MARKER) - len(outline_part)
        if head_budget >= 0:
            head = content[:head_budget]
            candidate = f"{head}{_OUTLINE_MARKER}{outline_part}"
            if len(candidate) <= share:
                return candidate

    keep = share - len(_TRUNCATION_MARKER)
    return f"{content[:keep]}{_TRUNCATION_MARKER}"


def _cap_files_payload(files: dict[str, str], max_chars: int) -> dict[str, str]:
    if not files or max_chars <= 0:
        return files
    if sum(len(content) for content in files.values()) <= max_chars:
        return files

    # Allocate smallest files first so configs/entrypoints stay whole.
    ordered_items = sorted(files.items(), key=lambda kv: (len(kv[1]), kv[0]))
    allocated: dict[str, str] = {}
    remaining_budget = max_chars

    for idx, (path, content) in enumerate(ordered_items):
        remaining_count = len(ordered_items) - idx
        share = remaining_budget // remaining_count
        if len(content) <= share:
            allocated[path] = content
            remaining_budget -= len(content)
            continue

        summarized = _summarize_oversized_file(path, content, share)
        allocated[path] = summarized
        remaining_budget -= len(summarized)

    return {path: allocated[path] for path in files}


def _select_anchor_entries(entries_by_path: dict[str, object]) -> list[tuple[str, object]]:
    selected: list[tuple[str, object]] = []
    for target_name in _ANCHOR_BASENAME_PRIORITY:
        for path in sorted(entries_by_path.keys()):
            lower = path.replace("\\", "/").lstrip("/").lower()
            if lower == target_name:
                selected.append((path, entries_by_path[path]))
                break
        if len(selected) >= ANCHOR_FILES_MAX_COUNT:
            break
    return selected


async def _call_with_supported_kwargs(fn: Callable[..., Awaitable[object]], *args, **kwargs):
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return await fn(*args, **kwargs)

    params = sig.parameters
    if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return await fn(*args, **kwargs)

    filtered = {k: v for k, v in kwargs.items() if k in params}
    return await fn(*args, **filtered)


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


async def run_post_generation_reindex(
    session_factory: async_sessionmaker[AsyncSession],
    *,
    job_id: uuid.UUID,
    project_id: uuid.UUID,
    embedding_provider: EmbeddingProvider,
) -> None:
    try:
        async with session_factory() as db:
            job = await db.get(GenerationJob, job_id)
            if job is None or job.status != "completed":
                return
        await reindex_project(
            session_factory,
            project_id=project_id,
            provider=embedding_provider,
        )
    except Exception:  # pragma: no cover - defensive indexing boundary
        logger.exception("Post-generation reindex failed for project %s", project_id)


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
    max_chars_per_doc: int = DEFAULT_MAX_CHARS_PER_DOC,
    inter_doc_delay_seconds: float = 0.0,
    pacing_threshold: int = 3,
    sleep_fn: Callable[[float], Awaitable[None]] | None = None,
    run_reindex: bool = True,
    style_guidance: str = "",
    existing_doc_outline: Sequence[str] | None = None,
    doc_categories: Sequence[str] | None = None,
    custom_instructions: str = "",
    style_mode: str = "standard",
    style_standard: str | None = None,
    expected_style_metrics: StyleMetrics | None = None,
    doc_config: ProjectDocConfig | None = None,
    additive: bool = False,
) -> None:
    if doc_config is not None:
        if not style_guidance:
            style_guidance = compile_style_guidance(doc_config)
        if style_mode == "standard" and doc_config.style_mode:
            style_mode = doc_config.style_mode
        if style_standard is None:
            style_standard = doc_config.style_standard
        if doc_categories is None and doc_config.doc_categories:
            doc_categories = doc_config.doc_categories
        if not custom_instructions and doc_config.custom_instructions:
            custom_instructions = doc_config.custom_instructions

    usage = LLMUsage()
    usage_items: list[dict[str, object]] = []
    skipped_docs: list[dict[str, str]] = []
    quality_docs_checked = 0
    quality_docs_passed = 0
    quality_docs_repaired = 0
    quality_total_errors = 0
    quality_total_warnings = 0
    commit_sha: str | None = None
    generated_doc_count = 0
    files_read_count = 0
    final_status = "failed"
    error_message: str | None = None
    final_progress = 0
    sleep = sleep_fn or asyncio.sleep
    serving_model_name = llm_provider.model_name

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

        full_entries_by_path = {entry.path: entry for entry in pinned_tree.entries}
        if doc_config is not None and (doc_config.tracked_paths or doc_config.excluded_paths):
            tracked_entries = [
                entry
                for entry in pinned_tree.entries
                if is_trackable_code_path(entry.path, size=entry.size)
                and matches_tracked_paths(entry.path, doc_config)
            ]
            if not tracked_entries:
                raise GitHubError("No eligible tracked files matched the selected paths")
        else:
            tracked_entries = list(pinned_tree.entries)

        entries_by_path = {entry.path: entry for entry in tracked_entries}
        repo_map = build_repo_map(tracked_entries)

        reserved_slugs: set[str] = set()
        effective_outline: list[str] = list(existing_doc_outline or ())
        if additive:
            async with session_factory() as db:
                existing_docs = list(
                    (
                        await db.execute(
                            select(Document)
                            .where(Document.project_id == project_id)
                            .order_by(Document.created_at.asc(), Document.slug.asc())
                        )
                    ).scalars()
                )
                doc_ids = [d.id for d in existing_docs]
                reserved_slugs = {d.slug for d in existing_docs}
                headings_by_doc: dict[uuid.UUID, list[str]] = {}
                if doc_ids:
                    sec_rows = (
                        await db.execute(
                            select(DocSection.document_id, DocSection.heading)
                            .where(
                                DocSection.project_id == project_id,
                                DocSection.document_id.in_(doc_ids),
                            )
                            .order_by(DocSection.position.asc())
                        )
                    ).all()
                    for doc_id_val, heading_val in sec_rows:
                        bucket = headings_by_doc.setdefault(doc_id_val, [])
                        if len(bucket) < 8:
                            bucket.append(heading_val)
                if not effective_outline and existing_docs:
                    for existing_doc in existing_docs:
                        hs = headings_by_doc.get(existing_doc.id, [])
                        if hs:
                            effective_outline.append(
                                f"{existing_doc.title} (slug: {existing_doc.slug}): {', '.join(hs)}"
                            )
                        else:
                            effective_outline.append(
                                f"{existing_doc.title} (slug: {existing_doc.slug})"
                            )

        # Fetch a few small anchor files for Pass 1 planning and reuse them from blob_cache in Pass 2.
        blob_cache: dict[str, str] = {}
        anchor_files: dict[str, str] = {}
        anchor_chars_used = 0
        for anchor_path, anchor_entry in _select_anchor_entries(full_entries_by_path):
            if anchor_chars_used >= ANCHOR_FILES_MAX_CHARS:
                break
            try:
                anchor_text = await github_client.fetch_blob_text(
                    repo_ref.owner, repo_ref.repo, anchor_entry.sha
                )
            except GitHubError as exc:
                logger.warning("Skipping unreadable anchor %s in job %s: %s", anchor_path, job_id, exc)
                continue
            blob_cache[anchor_path] = anchor_text
            remaining_anchor = ANCHOR_FILES_MAX_CHARS - anchor_chars_used
            snippet = anchor_text[:remaining_anchor]
            if len(snippet) < len(anchor_text):
                snippet = f"{snippet}{_TRUNCATION_MARKER}"[:remaining_anchor]
            anchor_files[anchor_path] = snippet
            anchor_chars_used += len(snippet)

        await _update_job_progress(session_factory, job_id, progress_pct=25)

        # Pass 1: Repo map + anchor context -> Structured Output plan.
        plan_result = await _call_with_supported_kwargs(
            llm_provider.plan_docs,
            repo_map,
            max_docs=MAX_DOCS_PER_GEN,
            anchor_files=anchor_files or None,
            existing_doc_outline=effective_outline or None,
            doc_categories=doc_categories,
            custom_instructions=custom_instructions,
            style_guidance=style_guidance,
        )
        usage = usage + plan_result.usage
        if plan_result.model_name:
            serving_model_name = plan_result.model_name
        if plan_result.usage.total_tokens > 0:
            usage_items.append(
                {
                    "label": "Repository plan",
                    "kind": "plan",
                    "tokens": plan_result.usage.total_tokens,
                    "files": [],
                    "model_name": plan_result.model_name or llm_provider.model_name,
                }
            )
        planned_docs = sanitize_doc_plan(
            plan_result.docs,
            set(entries_by_path.keys()),
            max_docs=MAX_DOCS_PER_GEN,
            max_files_per_doc=MAX_FILES_PER_DOC,
            reserved_slugs=reserved_slugs,
        )
        if not planned_docs:
            raise LLMError("LLM did not produce any valid documentation plans from the repository tree")

        await _update_job_progress(session_factory, job_id, progress_pct=40)

        # Pass 2: Fetch only whitelisted pinned files and generate sanitized Markdown per doc.
        generated_bundles: list[tuple[PlannedDoc, list]] = []
        previous_generated_docs: list[tuple[str, str]] = []
        allowed_tree_paths = set(entries_by_path.keys())
        total_docs = len(planned_docs)
        attempted_any_doc = False
        all_planned_labels = [f"{d.title} (slug: {d.slug})" for d in planned_docs]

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

            if (
                attempted_any_doc
                and total_docs > pacing_threshold
                and inter_doc_delay_seconds > 0
            ):
                await sleep(inter_doc_delay_seconds)
            attempted_any_doc = True

            capped_files = _cap_files_payload(files_payload, max_chars_per_doc)
            max_out = max(256, min(4096, max_token_cap - usage.total_tokens))
            sibling_docs = [label for i, label in enumerate(all_planned_labels) if i != idx]
            try:
                gen_result = await _call_with_supported_kwargs(
                    llm_provider.generate_doc_markdown,
                    doc_plan,
                    capped_files,
                    max_output_tokens=max_out,
                    sibling_docs=sibling_docs or None,
                    style_guidance=style_guidance,
                )
            except LLMTransientError as exc:
                reason = _safe_error_message(exc)
                logger.warning(
                    "Skipping doc %s in job %s after transient LLM error: %s",
                    doc_plan.slug,
                    job_id,
                    reason,
                )
                skipped_docs.append(
                    {
                        "slug": doc_plan.slug,
                        "title": doc_plan.title,
                        "reason": reason,
                    }
                )
                pct = 40 + int(((idx + 1) / total_docs) * 45)
                await _update_job_progress(session_factory, job_id, progress_pct=pct)
                continue

            usage = usage + gen_result.usage
            doc_model = gen_result.model_name or llm_provider.model_name
            serving_model_name = doc_model

            # Deterministic quality gate (0 LLM tokens) + at most 1 targeted repair retry.
            final_markdown = gen_result.content
            report = evaluate_doc_quality(
                markdown=final_markdown,
                doc=doc_plan,
                files_payload=capped_files,
                allowed_paths=allowed_tree_paths,
                previous_docs=previous_generated_docs,
                style_mode=style_mode,
                style_standard=style_standard,
                expected_style_metrics=expected_style_metrics,
            )
            repaired = False
            remaining_for_repair = max_token_cap - usage.total_tokens
            if (
                not report.passed
                and remaining_for_repair >= MIN_TOKENS_FOR_REPAIR
                and hasattr(llm_provider, "repair_doc_markdown")
            ):
                repair_max_out = max(256, min(4096, remaining_for_repair))
                try:
                    repair_result = await _call_with_supported_kwargs(
                        llm_provider.repair_doc_markdown,
                        doc_plan,
                        draft=final_markdown,
                        issues=report.format_error_messages(),
                        files=capped_files,
                        style_guidance=style_guidance,
                        max_output_tokens=repair_max_out,
                    )
                except LLMTransientError as exc:
                    logger.warning(
                        "Repair pass failed for doc %s in job %s; keeping original draft: %s",
                        doc_plan.slug,
                        job_id,
                        _safe_error_message(exc),
                    )
                else:
                    usage = usage + repair_result.usage
                    repair_model = repair_result.model_name or doc_model
                    serving_model_name = repair_model
                    if repair_result.usage.total_tokens > 0:
                        usage_items.append(
                            {
                                "label": f"{doc_plan.title} (quality repair)",
                                "kind": "repair",
                                "tokens": repair_result.usage.total_tokens,
                                "files": list(files_payload.keys()),
                                "model_name": repair_model,
                            }
                        )
                    repaired_report = evaluate_doc_quality(
                        markdown=repair_result.content,
                        doc=doc_plan,
                        files_payload=capped_files,
                        allowed_paths=allowed_tree_paths,
                        previous_docs=previous_generated_docs,
                        style_mode=style_mode,
                        style_standard=style_standard,
                        expected_style_metrics=expected_style_metrics,
                    )
                    if is_better_quality(repaired_report, report):
                        final_markdown = repair_result.content
                        report = repaired_report
                        repaired = True

            quality_docs_checked += 1
            if report.passed:
                quality_docs_passed += 1
            if repaired:
                quality_docs_repaired += 1
            quality_total_errors += report.error_count
            quality_total_warnings += report.warning_count

            if gen_result.usage.total_tokens > 0:
                usage_items.append(
                    {
                        "label": doc_plan.title,
                        "kind": "document",
                        "tokens": gen_result.usage.total_tokens,
                        "files": list(files_payload.keys()),
                        "model_name": doc_model,
                        "quality": report.to_summary_dict(repaired=repaired),
                    }
                )

            previous_generated_docs.append((doc_plan.slug, final_markdown))
            parsed_sections = split_markdown_into_sections(
                final_markdown, fallback_title=doc_plan.title
            )
            generated_bundles.append((doc_plan, parsed_sections))
            generated_doc_count = len(generated_bundles)
            files_read_count = len(blob_cache)
            pct = 40 + int(((idx + 1) / total_docs) * 45)
            await _update_job_progress(session_factory, job_id, progress_pct=pct)

        if not generated_bundles:
            if skipped_docs:
                raise LLMError(
                    f"All documentation pages failed to generate: {skipped_docs[-1]['reason']}"
                )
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
            summary = (
                f"Generated {generated_doc_count} {doc_word} from {files_read_count} {file_word}"
                if generated_doc_count > 0
                else "Full repository generation attempt"
            )
            if generated_doc_count > 0 and skipped_docs:
                skip_word = "doc" if len(skipped_docs) == 1 else "docs"
                summary += f" ({len(skipped_docs)} {skip_word} skipped)"

            usage_details: dict[str, object] = {
                "summary": summary,
                "commit_sha": commit_sha,
                "items": usage_items,
            }
            if quality_docs_checked > 0:
                usage_details["quality_summary"] = {
                    "docs_checked": quality_docs_checked,
                    "docs_passed": quality_docs_passed,
                    "docs_repaired": quality_docs_repaired,
                    "total_errors": quality_total_errors,
                    "total_warnings": quality_total_warnings,
                }
            if skipped_docs:
                usage_details["skipped_docs"] = skipped_docs

            async with session_factory() as db:
                await settle_job_tokens(
                    db,
                    job_id=job_id,
                    actual_prompt_tokens=usage.prompt_tokens,
                    actual_completion_tokens=usage.completion_tokens,
                    actual_total_tokens=usage.total_tokens,
                    model_name=serving_model_name,
                    action="full_gen",
                    final_status=final_status,
                    error_message=error_message,
                    progress_pct=final_progress if final_status == "completed" else None,
                    details=usage_details,
                )
                await db.commit()
        except Exception:  # pragma: no cover - defensive settlement boundary
            logger.exception("Failed to settle tokens for generation job %s", job_id)

    # Index newly generated sections AFTER GenerationJob has settled to completed/100%.
    if run_reindex and final_status == "completed":
        await run_post_generation_reindex(
            session_factory,
            job_id=job_id,
            project_id=project_id,
            embedding_provider=embedding_provider,
        )
