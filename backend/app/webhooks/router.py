import json
import uuid
from collections.abc import Callable

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.security import InvalidStateTokenError, TokenCipher
from app.config import settings
from app.db.models import Project
from app.db.session import get_db
from app.generation.dependencies import (
    get_github_client_factory,
    get_llm_provider,
    get_token_cipher,
)
from app.generation.github import GitHubClientProtocol, parse_github_repo_url
from app.generation.llm import LLMProvider
from app.projects.dependencies import ProjectAccess, require_project_role
from app.rag.dependencies import get_embedding_provider
from app.rag.embeddings import EmbeddingProvider
from app.webhooks.dependencies import get_webhook_session_factory
from app.webhooks.security import (
    MAX_WEBHOOK_BODY_BYTES,
    generate_webhook_secret,
    verify_github_signature,
)
from app.webhooks.service import claim_webhook_delivery, run_webhook_sync_job

router = APIRouter(tags=["webhooks"])


class WebhookSecretOut(BaseModel):
    webhook_secret: str


async def _read_raw_body_bounded(request: Request, max_bytes: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                detail=f"Webhook payload exceeds maximum size of {max_bytes} bytes",
            )
        chunks.append(chunk)
    return b"".join(chunks)


@router.post(
    "/projects/{project_id}/webhook-secret",
    response_model=WebhookSecretOut,
)
async def post_rotate_webhook_secret(
    access: ProjectAccess = Depends(require_project_role("owner")),
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
) -> WebhookSecretOut:
    raw_secret = generate_webhook_secret()
    access.project.encrypted_webhook_secret = cipher.encrypt(raw_secret)
    await db.commit()
    return WebhookSecretOut(webhook_secret=raw_secret)


@router.post("/webhooks/github/{project_id}")
async def post_github_webhook(
    project_id: uuid.UUID,
    request: Request,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    cipher: TokenCipher = Depends(get_token_cipher),
    github_client_factory: Callable[[str], GitHubClientProtocol] = Depends(get_github_client_factory),
    llm_provider: LLMProvider = Depends(get_llm_provider),
    embedding_provider: EmbeddingProvider = Depends(get_embedding_provider),
    session_factory: async_sessionmaker[AsyncSession] = Depends(get_webhook_session_factory),
) -> JSONResponse:
    raw_body = await _read_raw_body_bounded(request, MAX_WEBHOOK_BODY_BYTES)

    project = await db.get(Project, project_id)
    sig_header = request.headers.get("X-Hub-Signature-256")
    if project is None or not project.encrypted_webhook_secret:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid webhook signature",
        )
    try:
        secret = cipher.decrypt(project.encrypted_webhook_secret)
    except InvalidStateTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid webhook signature",
        ) from exc
    if not verify_github_signature(secret, raw_body, sig_header):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid webhook signature",
        )

    event_name = (request.headers.get("X-GitHub-Event") or "").strip().lower()
    if event_name == "ping":
        return JSONResponse(status_code=status.HTTP_200_OK, content={"status": "pong"})
    if event_name != "push":
        return JSONResponse(status_code=status.HTTP_200_OK, content={"status": "ignored"})

    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid JSON payload",
        ) from exc
    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook payload must be a JSON object",
        )

    expected_ref = f"refs/heads/{project.default_branch}"
    if payload.get("ref") != expected_ref:
        return JSONResponse(status_code=status.HTTP_200_OK, content={"status": "ignored_branch"})

    after_sha = str(payload.get("after") or "")
    if payload.get("deleted") is True or not after_sha or after_sha == "0" * 40:
        return JSONResponse(status_code=status.HTTP_200_OK, content={"status": "ignored_delete"})

    repo_obj = payload.get("repository")
    payload_repo_url = repo_obj.get("html_url") if isinstance(repo_obj, dict) else None
    if not project.github_repo_url or not isinstance(payload_repo_url, str):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Repository URL mismatch",
        )
    try:
        expected_ref_obj = parse_github_repo_url(project.github_repo_url)
        actual_ref_obj = parse_github_repo_url(payload_repo_url)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Repository URL mismatch",
        ) from exc
    if (
        expected_ref_obj.owner.lower() != actual_ref_obj.owner.lower()
        or expected_ref_obj.repo.lower() != actual_ref_obj.repo.lower()
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Repository URL mismatch",
        )

    delivery_id = (request.headers.get("X-GitHub-Delivery") or "").strip()
    if not delivery_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Missing X-GitHub-Delivery header",
        )

    event_id = await claim_webhook_delivery(
        db,
        project_id=project.id,
        delivery_id=delivery_id,
        commit_sha=after_sha,
    )
    await db.commit()
    if event_id is None:
        return JSONResponse(status_code=status.HTTP_200_OK, content={"status": "duplicate"})

    raw_before = payload.get("before")
    before_sha = str(raw_before) if raw_before is not None else None
    raw_commits = payload.get("commits")
    commit_messages = [
        str(item.get("message") or "")
        for item in raw_commits
        if isinstance(item, dict) and item.get("message")
    ] if isinstance(raw_commits, list) else []
    forced = bool(payload.get("forced", False))

    background_tasks.add_task(
        run_webhook_sync_job,
        session_factory,
        event_id=event_id,
        project_id=project.id,
        before_sha=before_sha,
        after_sha=after_sha,
        commit_messages=commit_messages,
        forced=forced,
        cipher=cipher,
        github_client_factory=github_client_factory,
        llm_provider=llm_provider,
        embedding_provider=embedding_provider,
        max_token_cap=settings.webhook_sync_max_token_cap,
        max_sections=settings.webhook_max_sections_per_push,
        min_cosine_similarity=settings.webhook_min_cosine_similarity,
    )

    return JSONResponse(
        status_code=status.HTTP_202_ACCEPTED,
        content={
            "status": "accepted",
            "event_id": str(event_id),
            "delivery_id": delivery_id,
        },
    )
