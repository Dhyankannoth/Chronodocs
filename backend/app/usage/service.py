import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import GenerationJob, Project, TokenUsageLog, User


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
