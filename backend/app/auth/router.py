import secrets
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import (
    ProviderName,
    get_current_user,
    get_oauth_provider,
    get_token_cipher,
)
from app.auth.providers import OAuthProvider, OAuthProviderError
from app.auth.security import (
    InvalidStateTokenError,
    TokenCipher,
    generate_oauth_state,
    generate_pkce_pair,
    open_oauth_state_cookie,
    seal_oauth_state_cookie,
)
from app.auth.service import (
    OAuthAccountConflictError,
    get_user_by_session_token,
    link_oauth_account,
    login_or_signup_oauth,
    revoke_session,
)
from app.config import settings
from app.db.models import OAuthAccount, User
from app.db.session import get_db

router = APIRouter(prefix="/auth", tags=["auth"])


class UserProfileResponse(BaseModel):
    id: uuid.UUID
    email: str
    name: str
    token_balance: int
    linked_providers: list[str]


def _sanitize_link_next_path(raw_next: str | None) -> str:
    if raw_next is None:
        return "/settings"
    cleaned = raw_next.strip()
    if not cleaned or len(cleaned) > 256:
        return "/settings"
    if not cleaned.startswith("/") or cleaned.startswith("//"):
        return "/settings"
    if "\\" in cleaned or "://" in cleaned or "?" in cleaned or "#" in cleaned:
        return "/settings"
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in cleaned):
        return "/settings"
    segments = [seg for seg in cleaned.split("/") if seg]
    if any(seg == ".." for seg in segments):
        return "/settings"
    if cleaned == "/settings" or cleaned == "/projects" or cleaned.startswith("/projects/"):
        return cleaned
    return "/settings"


def _start_oauth_redirect(
    provider: ProviderName,
    oauth_provider: OAuthProvider,
    cipher: TokenCipher,
    mode: str,
    user_id: str | None = None,
    next_path: str | None = None,
) -> RedirectResponse:
    state = generate_oauth_state()
    code_verifier, code_challenge = generate_pkce_pair()
    payload: dict[str, str] = {
        "state": state,
        "code_verifier": code_verifier,
        "provider": provider,
        "mode": mode,
    }
    if user_id is not None:
        payload["user_id"] = user_id
    if mode == "link":
        payload["next"] = _sanitize_link_next_path(next_path)

    sealed = seal_oauth_state_cookie(cipher, payload)
    redirect_url = oauth_provider.build_authorize_url(state=state, code_challenge=code_challenge)
    response = RedirectResponse(url=redirect_url, status_code=status.HTTP_302_FOUND)
    response.set_cookie(
        key=settings.oauth_state_cookie_name,
        value=sealed,
        max_age=settings.oauth_state_ttl_seconds,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )
    return response


@router.get("/{provider}/login")
async def oauth_login(
    provider: ProviderName,
    oauth_provider: OAuthProvider = Depends(get_oauth_provider),
    cipher: TokenCipher = Depends(get_token_cipher),
) -> RedirectResponse:
    return _start_oauth_redirect(provider, oauth_provider, cipher, mode="login")


@router.get("/{provider}/link")
async def oauth_link(
    provider: ProviderName,
    next_path: str | None = Query(default=None, alias="next"),
    current_user: User = Depends(get_current_user),
    oauth_provider: OAuthProvider = Depends(get_oauth_provider),
    cipher: TokenCipher = Depends(get_token_cipher),
) -> RedirectResponse:
    return _start_oauth_redirect(
        provider,
        oauth_provider,
        cipher,
        mode="link",
        user_id=str(current_user.id),
        next_path=next_path,
    )


@router.get("/{provider}/callback")
async def oauth_callback(
    provider: ProviderName,
    request: Request,
    code: str = Query(...),
    state: str = Query(...),
    db: AsyncSession = Depends(get_db),
    oauth_provider: OAuthProvider = Depends(get_oauth_provider),
    cipher: TokenCipher = Depends(get_token_cipher),
) -> RedirectResponse:
    sealed_state = request.cookies.get(settings.oauth_state_cookie_name)
    if not sealed_state:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Missing OAuth state")

    try:
        state_data = open_oauth_state_cookie(
            cipher, sealed_state, ttl_seconds=settings.oauth_state_ttl_seconds
        )
    except InvalidStateTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid or expired OAuth state"
        ) from exc

    expected_state = state_data.get("state", "")
    if state_data.get("provider") != provider or not secrets.compare_digest(expected_state, state):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="OAuth state mismatch")

    try:
        info = await oauth_provider.exchange_code(
            code=code, code_verifier=state_data["code_verifier"]
        )
    except OAuthProviderError as exc:
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    mode = state_data.get("mode", "login")
    if mode == "link":
        raw_session = request.cookies.get(settings.session_cookie_name)
        current_user = await get_user_by_session_token(db, raw_session) if raw_session else None
        if current_user is None or str(current_user.id) != state_data.get("user_id"):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session required to link OAuth account",
            )
        try:
            await link_oauth_account(db, current_user, info, cipher)
            await db.commit()
        except OAuthAccountConflictError as exc:
            await db.rollback()
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

        safe_next = _sanitize_link_next_path(state_data.get("next"))
        response = RedirectResponse(
            url=f"{settings.frontend_url.rstrip('/')}{safe_next}?linked={provider}",
            status_code=status.HTTP_302_FOUND,
        )
        response.delete_cookie(settings.oauth_state_cookie_name)
        return response

    try:
        _, raw_token = await login_or_signup_oauth(
            db,
            info,
            cipher,
            ttl_days=settings.session_ttl_days,
            initial_token_balance=settings.initial_token_balance,
        )
        await db.commit()
    except OAuthAccountConflictError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    response = RedirectResponse(url=settings.frontend_url, status_code=status.HTTP_302_FOUND)
    response.delete_cookie(settings.oauth_state_cookie_name)
    response.set_cookie(
        key=settings.session_cookie_name,
        value=raw_token,
        max_age=settings.session_ttl_days * 24 * 60 * 60,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )
    return response


@router.get("/me", response_model=UserProfileResponse)
async def get_me(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserProfileResponse:
    providers = list(
        (
            await db.execute(
                select(OAuthAccount.provider).where(OAuthAccount.user_id == current_user.id)
            )
        ).scalars()
    )
    return UserProfileResponse(
        id=current_user.id,
        email=current_user.email,
        name=current_user.name,
        token_balance=current_user.token_balance,
        linked_providers=sorted(providers),
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> Response:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if raw_token:
        await revoke_session(db, raw_token)
        await db.commit()
    response.delete_cookie(
        key=settings.session_cookie_name,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
    )
    response.status_code = status.HTTP_204_NO_CONTENT
    return response
