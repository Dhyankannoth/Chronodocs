import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.models import GenerationJob, Project, TokenUsageLog, User
from app.usage.schemas import (
    ActionUsageOut,
    DailyUsagePointOut,
    ProjectUsageOut,
    UsageActionGroup,
    UsageActivityItemOut,
    UsageActivityPageOut,
    UsageBreakdownItemOut,
    UsageRecommendationOut,
    UsageSummaryOut,
)

ACTION_LABELS: dict[UsageActionGroup, str] = {
    "full_gen": "Full repo generation",
    "section_regen": "Section refresh",
    "webhook_sync": "Webhook sync",
}

SETTLED_SPEND_ACTIONS: dict[str, UsageActionGroup] = {
    "full_gen_settle": "full_gen",
    "section_regen_settle": "section_regen",
    "webhook_sync_settle": "webhook_sync",
}

HOLD_TO_GROUP: dict[str, UsageActionGroup] = {
    "full_gen_hold": "full_gen",
    "section_regen_hold": "section_regen",
    "webhook_sync_hold": "webhook_sync",
}


class InsufficientTokensError(Exception):
    """Raised when a user lacks sufficient token_balance for an upfront hold."""

    def __init__(self, required: int, available: int) -> None:
        super().__init__(
            f"Insufficient token balance: required {required}, available {available}"
        )
        self.required = required
        self.available = available


async def reserve_tokens_for_job(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    project_id: uuid.UUID | None,
    project_name: str | None,
    amount: int,
    action: str,
    model_name: str | None = None,
) -> int:
    if amount <= 0:
        raise ValueError("Token reservation amount must be positive")

    user = (
        await db.execute(select(User).where(User.id == user_id).with_for_update())
    ).scalar_one_or_none()
    if user is None:
        raise InsufficientTokensError(required=amount, available=0)
    if user.token_balance < amount:
        raise InsufficientTokensError(required=amount, available=user.token_balance)

    user.token_balance -= amount
    db.add(
        TokenUsageLog(
            user_id=user_id,
            project_id=project_id,
            project_name_snapshot=project_name,
            tokens_delta=-amount,
            action=f"{action}_hold",
            model_name=model_name,
            prompt_tokens=0,
            completion_tokens=0,
        )
    )
    await db.flush()
    return user.token_balance


def _build_settlement_details(
    *,
    reserved: int,
    actual: int,
    details: dict[str, Any] | None,
) -> dict[str, Any]:
    payload: dict[str, Any] = dict(details) if details else {}
    payload["actual_total_tokens"] = actual
    payload["reserved_tokens"] = reserved
    if "items" not in payload or not isinstance(payload["items"], list):
        payload["items"] = []
    return payload


async def _apply_clamped_settlement(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    project_id: uuid.UUID | None,
    project_name: str | None,
    reserved_tokens: int,
    actual_prompt_tokens: int,
    actual_completion_tokens: int,
    actual_total_tokens: int,
    model_name: str | None,
    action: str,
    details: dict[str, Any] | None = None,
) -> int:
    user = (
        await db.execute(select(User).where(User.id == user_id).with_for_update())
    ).scalar_one_or_none()
    if user is None:
        return 0

    reserved = max(0, int(reserved_tokens))
    actual = max(0, int(actual_total_tokens))
    if actual <= reserved:
        delta = reserved - actual
        user.token_balance += delta
    else:
        overage = actual - reserved
        extra_debit = min(overage, user.token_balance)
        user.token_balance -= extra_debit
        delta = -extra_debit

    enriched_details = _build_settlement_details(
        reserved=reserved,
        actual=actual,
        details=details,
    )

    db.add(
        TokenUsageLog(
            user_id=user_id,
            project_id=project_id,
            project_name_snapshot=project_name,
            tokens_delta=delta,
            action=f"{action}_settle",
            model_name=model_name,
            prompt_tokens=max(0, int(actual_prompt_tokens)),
            completion_tokens=max(0, int(actual_completion_tokens)),
            details=enriched_details,
        )
    )
    await db.flush()
    return delta


async def settle_direct_tokens(
    db: AsyncSession,
    *,
    user_id: uuid.UUID,
    project_id: uuid.UUID | None,
    project_name: str | None,
    reserved_tokens: int,
    actual_prompt_tokens: int,
    actual_completion_tokens: int,
    actual_total_tokens: int,
    model_name: str | None,
    action: str,
    details: dict[str, Any] | None = None,
) -> int:
    return await _apply_clamped_settlement(
        db,
        user_id=user_id,
        project_id=project_id,
        project_name=project_name,
        reserved_tokens=reserved_tokens,
        actual_prompt_tokens=actual_prompt_tokens,
        actual_completion_tokens=actual_completion_tokens,
        actual_total_tokens=actual_total_tokens,
        model_name=model_name,
        action=action,
        details=details,
    )


async def settle_job_tokens(
    db: AsyncSession,
    *,
    job_id: uuid.UUID,
    actual_prompt_tokens: int,
    actual_completion_tokens: int,
    actual_total_tokens: int,
    model_name: str | None,
    action: str,
    final_status: str,
    error_message: str | None = None,
    progress_pct: int | None = None,
    details: dict[str, Any] | None = None,
) -> bool:
    if final_status not in {"completed", "failed"}:
        raise ValueError(f"final_status must be 'completed' or 'failed', got {final_status!r}")

    now = datetime.now(timezone.utc)
    if progress_pct is None:
        update_stmt = text(
            """
            UPDATE generation_jobs
            SET status = :final_status,
                settled_at = :now,
                finished_at = :now,
                error_message = :error_message
            WHERE id = :job_id
              AND settled_at IS NULL
            RETURNING project_id, triggered_by, reserved_tokens
            """
        )
        params = {
            "job_id": job_id,
            "final_status": final_status,
            "now": now,
            "error_message": error_message,
        }
    else:
        clamped_pct = max(0, min(100, int(progress_pct)))
        update_stmt = text(
            """
            UPDATE generation_jobs
            SET status = :final_status,
                settled_at = :now,
                finished_at = :now,
                error_message = :error_message,
                progress_pct = :progress_pct
            WHERE id = :job_id
              AND settled_at IS NULL
            RETURNING project_id, triggered_by, reserved_tokens
            """
        )
        params = {
            "job_id": job_id,
            "final_status": final_status,
            "now": now,
            "error_message": error_message,
            "progress_pct": clamped_pct,
        }

    row = (await db.execute(update_stmt, params)).one_or_none()
    if row is None:
        return False

    project_id = row.project_id
    triggered_by = row.triggered_by
    reserved_tokens = int(row.reserved_tokens)

    if triggered_by is not None:
        project_name: str | None = None
        if project_id is not None:
            project_name = (
                await db.execute(select(Project.name).where(Project.id == project_id))
            ).scalar_one_or_none()

        await _apply_clamped_settlement(
            db,
            user_id=triggered_by,
            project_id=project_id,
            project_name=project_name,
            reserved_tokens=reserved_tokens,
            actual_prompt_tokens=actual_prompt_tokens,
            actual_completion_tokens=actual_completion_tokens,
            actual_total_tokens=actual_total_tokens,
            model_name=model_name,
            action=action,
            details=details,
        )

    await db.flush()
    return True


async def reconcile_stale_jobs(
    db: AsyncSession,
    *,
    older_than_seconds: int = 900,
) -> int:
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=older_than_seconds)
    stale_ids = list(
        (
            await db.execute(
                select(GenerationJob.id)
                .where(
                    GenerationJob.status.in_(("queued", "running")),
                    GenerationJob.settled_at.is_(None),
                    GenerationJob.created_at < cutoff,
                )
                .order_by(GenerationJob.id.asc())
            )
        ).scalars()
    )

    settled_count = 0
    for job_id in stale_ids:
        did_settle = await settle_job_tokens(
            db,
            job_id=job_id,
            actual_prompt_tokens=0,
            actual_completion_tokens=0,
            actual_total_tokens=0,
            model_name=None,
            action="stale_reconcile",
            final_status="failed",
            error_message="Generation job timed out and was reconciled; held tokens refunded.",
        )
        if did_settle:
            settled_count += 1
    return settled_count


def _parse_breakdown_items(raw_details: dict[str, Any] | None) -> list[UsageBreakdownItemOut]:
    if not isinstance(raw_details, dict):
        return []
    raw_items = raw_details.get("items")
    if not isinstance(raw_items, list):
        return []

    parsed: list[UsageBreakdownItemOut] = []
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        label = str(entry.get("label") or "").strip()
        if not label:
            continue
        kind_raw = str(entry.get("kind") or "other")
        kind = kind_raw if kind_raw in {"plan", "document", "section", "other"} else "other"
        tokens = max(0, int(entry.get("tokens") or 0))
        raw_files = entry.get("files")
        files = [str(f) for f in raw_files if isinstance(f, str)] if isinstance(raw_files, list) else []
        parsed.append(
            UsageBreakdownItemOut(label=label, kind=kind, tokens=tokens, files=files)
        )
    return parsed


def _compute_settled_tokens(log: TokenUsageLog) -> int:
    details = log.details if isinstance(log.details, dict) else {}
    raw_actual = details.get("actual_total_tokens")
    if isinstance(raw_actual, int) and raw_actual >= 0:
        return raw_actual
    raw_reserved = details.get("reserved_tokens")
    if isinstance(raw_reserved, int) and raw_reserved >= 0:
        return max(0, raw_reserved - int(log.tokens_delta))
    return max(0, int(log.prompt_tokens) + int(log.completion_tokens))


def _default_activity_summary(action_group: UsageActionGroup, items: list[UsageBreakdownItemOut]) -> str:
    if action_group == "full_gen":
        doc_count = sum(1 for item in items if item.kind == "document")
        if doc_count:
            return f"Generated {doc_count} {'doc' if doc_count == 1 else 'docs'}"
        return "Full repository documentation run"
    if action_group == "section_regen":
        if items:
            return f"Refreshed {items[0].label}"
        return "Refreshed documentation section"
    if items:
        return f"Webhook sync ({len(items)} {'section' if len(items) == 1 else 'sections'})"
    return "Webhook documentation sync"


def _build_recommendations(
    *,
    token_balance: int,
    total_spent: int,
    by_action: dict[UsageActionGroup, int],
    recent_items: list[tuple[int, UsageBreakdownItemOut]],
) -> list[UsageRecommendationOut]:
    recs: list[UsageRecommendationOut] = []
    full_cap = settings.full_gen_max_token_cap
    regen_cap = settings.section_regen_max_token_cap

    if token_balance < full_cap:
        recs.append(
            UsageRecommendationOut(
                id="low_balance_full_gen",
                title="Below full-repo generation threshold",
                description=(
                    f"Full-repo generation reserves {full_cap:,} tokens up front. "
                    f"With {token_balance:,} left, use targeted section refreshes "
                    f"({regen_cap:,} token cap) or import existing Markdown from GitHub for 0 tokens."
                ),
                tone="warning",
                action_label="Open projects",
                action_path="/projects",
            )
        )

    if total_spent == 0:
        recs.append(
            UsageRecommendationOut(
                id="zero_spend_onboarding",
                title="Save tokens on repos that already have docs",
                description=(
                    "When connecting a GitHub repo that already has a README or docs/ folder, "
                    "uncheck AI generation to import them directly for 0 tokens."
                ),
                tone="info",
                action_label="Go to projects",
                action_path="/projects",
            )
        )
        return recs[:3]

    webhook_spent = by_action.get("webhook_sync", 0)
    if webhook_spent > 0 and (webhook_spent / total_spent) > 0.40:
        pct = round((webhook_spent / total_spent) * 100)
        recs.append(
            UsageRecommendationOut(
                id="high_webhook_share",
                title="Webhook syncs drive most of your usage",
                description=(
                    f"Automatic push syncs account for {pct}% of your spend. "
                    "Set stable sections like Overview or Setup to Manual mode so pushes skip them."
                ),
                tone="tip",
                action_label="Review projects",
                action_path="/projects",
            )
        )

    # Identify heaviest single doc/section across recent runs
    heavy_candidate: tuple[int, UsageBreakdownItemOut] | None = None
    for run_total, item in recent_items:
        if run_total <= 0 or item.tokens < 500:
            continue
        if (item.tokens / run_total) >= 0.35:
            if heavy_candidate is None or item.tokens > heavy_candidate[1].tokens:
                heavy_candidate = (run_total, item)

    if heavy_candidate is not None:
        _, item = heavy_candidate
        file_hint = f" ({item.files[0]})" if item.files else ""
        recs.append(
            UsageRecommendationOut(
                id="heavy_single_item",
                title=f"{item.label} was your largest cost",
                description=(
                    f"{item.label}{file_hint} used {item.tokens:,} tokens in one run. "
                    "Refresh just that section when it changes instead of regenerating everything."
                ),
                tone="tip",
            )
        )

    if not recs:
        recs.append(
            UsageRecommendationOut(
                id="healthy_usage",
                title="Usage looks balanced",
                description=(
                    "Keep frequently changing API sections on Auto-synced and pin "
                    "long-lived guides to Manual to keep future syncs lean."
                ),
                tone="info",
            )
        )

    return recs[:3]


async def get_usage_summary(
    db: AsyncSession,
    user: User,
    *,
    days: int = 14,
) -> UsageSummaryOut:
    # 1. Active in-flight holds (indexed partial scan)
    reserved_tokens = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(GenerationJob.reserved_tokens), 0)).where(
                    GenerationJob.triggered_by == user.id,
                    GenerationJob.status.in_(("queued", "running")),
                    GenerationJob.settled_at.is_(None),
                )
            )
        ).scalar_one()
    )

    # 2. Fetch settled spend logs + grant sum for exact reconciliation
    granted_sum = int(
        (
            await db.execute(
                select(func.coalesce(func.sum(TokenUsageLog.tokens_delta), 0)).where(
                    TokenUsageLog.user_id == user.id,
                    TokenUsageLog.action == "signup_grant",
                )
            )
        ).scalar_one()
    )

    settled_rows = (
        await db.execute(
            select(TokenUsageLog, Project.name)
            .outerjoin(Project, Project.id == TokenUsageLog.project_id)
            .where(
                TokenUsageLog.user_id == user.id,
                TokenUsageLog.action.in_(tuple(SETTLED_SPEND_ACTIONS.keys())),
            )
            .order_by(TokenUsageLog.created_at.desc(), TokenUsageLog.id.desc())
        )
    ).all()

    action_totals: dict[UsageActionGroup, int] = {
        "full_gen": 0,
        "section_regen": 0,
        "webhook_sync": 0,
    }
    action_counts: dict[UsageActionGroup, int] = {
        "full_gen": 0,
        "section_regen": 0,
        "webhook_sync": 0,
    }
    project_buckets: dict[tuple[uuid.UUID | None, str, bool], dict[str, int]] = {}

    now_utc = datetime.now(timezone.utc)
    start_date = (now_utc - timedelta(days=days - 1)).date()
    daily_totals: dict[str, int] = {
        (start_date + timedelta(days=i)).isoformat(): 0 for i in range(days)
    }

    total_spent = 0
    recent_items: list[tuple[int, UsageBreakdownItemOut]] = []

    for idx, (log, live_project_name) in enumerate(settled_rows):
        tokens_used = _compute_settled_tokens(log)
        if tokens_used <= 0 and log.prompt_tokens == 0 and log.completion_tokens == 0:
            continue

        group = SETTLED_SPEND_ACTIONS[log.action]
        total_spent += tokens_used
        action_totals[group] += tokens_used
        action_counts[group] += 1

        is_deleted = log.project_id is None
        project_name = (
            live_project_name
            if live_project_name
            else (log.project_name_snapshot or "Deleted project")
        )
        key = (log.project_id, project_name, is_deleted)
        bucket = project_buckets.setdefault(key, {"tokens_used": 0, "run_count": 0})
        bucket["tokens_used"] += tokens_used
        bucket["run_count"] += 1

        log_day = log.created_at.astimezone(timezone.utc).date().isoformat()
        if log_day in daily_totals:
            daily_totals[log_day] += tokens_used

        if idx < 15:
            for item in _parse_breakdown_items(log.details):
                recent_items.append((tokens_used, item))

    total_granted = max(granted_sum, user.token_balance + reserved_tokens + total_spent)

    by_action = [
        ActionUsageOut(
            action=group,
            label=ACTION_LABELS[group],
            tokens_used=action_totals[group],
            run_count=action_counts[group],
        )
        for group in ("full_gen", "section_regen", "webhook_sync")
    ]

    by_project = sorted(
        [
            ProjectUsageOut(
                project_id=pid,
                project_name=pname,
                is_deleted=deleted,
                tokens_used=stats["tokens_used"],
                run_count=stats["run_count"],
            )
            for (pid, pname, deleted), stats in project_buckets.items()
        ],
        key=lambda p: (-p.tokens_used, p.project_name.lower()),
    )

    daily_usage = [
        DailyUsagePointOut(date=date_str, tokens_used=tokens)
        for date_str, tokens in daily_totals.items()
    ]

    recommendations = _build_recommendations(
        token_balance=user.token_balance,
        total_spent=total_spent,
        by_action=action_totals,
        recent_items=recent_items,
    )

    return UsageSummaryOut(
        token_balance=user.token_balance,
        reserved_tokens=reserved_tokens,
        total_granted=total_granted,
        total_spent=total_spent,
        full_gen_cap=settings.full_gen_max_token_cap,
        section_regen_cap=settings.section_regen_max_token_cap,
        window_days=days,
        by_action=by_action,
        by_project=by_project,
        daily_usage=daily_usage,
        recommendations=recommendations,
    )


async def list_usage_activity(
    db: AsyncSession,
    user_id: uuid.UUID,
    *,
    project_id: uuid.UUID | None = None,
    action: UsageActionGroup | None = None,
    limit: int = 20,
    offset: int = 0,
) -> UsageActivityPageOut:
    if action is not None:
        raw_actions = (f"{action}_settle",)
    else:
        raw_actions = tuple(SETTLED_SPEND_ACTIONS.keys())

    conditions = [
        TokenUsageLog.user_id == user_id,
        TokenUsageLog.action.in_(raw_actions),
    ]
    if project_id is not None:
        conditions.append(TokenUsageLog.project_id == project_id)

    rows = (
        await db.execute(
            select(TokenUsageLog, Project.name)
            .outerjoin(Project, Project.id == TokenUsageLog.project_id)
            .where(*conditions)
            .order_by(TokenUsageLog.created_at.desc(), TokenUsageLog.id.desc())
        )
    ).all()

    filtered_items: list[UsageActivityItemOut] = []
    for log, live_project_name in rows:
        tokens_used = _compute_settled_tokens(log)
        if tokens_used <= 0 and log.prompt_tokens == 0 and log.completion_tokens == 0:
            continue

        group = SETTLED_SPEND_ACTIONS[log.action]
        details = log.details if isinstance(log.details, dict) else {}
        breakdown_items = _parse_breakdown_items(details)
        summary = str(details.get("summary") or "").strip() or _default_activity_summary(
            group, breakdown_items
        )
        commit_sha_raw = details.get("commit_sha")
        commit_sha = commit_sha_raw if isinstance(commit_sha_raw, str) else None

        is_deleted = log.project_id is None
        project_name = (
            live_project_name
            if live_project_name
            else (log.project_name_snapshot or "Deleted project")
        )

        filtered_items.append(
            UsageActivityItemOut(
                id=log.id,
                project_id=log.project_id,
                project_name=project_name,
                is_project_deleted=is_deleted,
                action=group,
                action_label=ACTION_LABELS[group],
                summary=summary,
                tokens_used=tokens_used,
                prompt_tokens=log.prompt_tokens,
                completion_tokens=log.completion_tokens,
                model_name=log.model_name,
                commit_sha=commit_sha,
                items=breakdown_items,
                created_at=log.created_at,
            )
        )

    total = len(filtered_items)
    page_items = filtered_items[offset : offset + limit]
    return UsageActivityPageOut(
        items=page_items,
        total=total,
        limit=limit,
        offset=offset,
        has_more=(offset + limit) < total,
    )
