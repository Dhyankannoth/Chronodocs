from functools import lru_cache
from typing import Literal

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.providers import GitHubOAuthProvider, GoogleOIDCProvider, OAuthProvider
from app.auth.security import TokenCipher
from app.auth.service import get_user_by_session_token
from app.config import settings
from app.db.models import User
from app.db.session import get_db

ProviderName = Literal["github", "google"]


@lru_cache
def _cached_cipher(keys: str) -> TokenCipher:
    return TokenCipher(keys)


def get_token_cipher() -> TokenCipher:
    if not settings.encryption_keys.strip():
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="ENCRYPTION_KEYS is not configured",
        )
    return _cached_cipher(settings.encryption_keys)


def get_oauth_provider(provider: ProviderName) -> OAuthProvider:
    redirect_uri = f"{settings.backend_url.rstrip('/')}/auth/{provider}/callback"
    if provider == "github":
        if not settings.github_client_id or not settings.github_client_secret:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="GitHub OAuth is not configured",
            )
        return GitHubOAuthProvider(
            client_id=settings.github_client_id,
            client_secret=settings.github_client_secret,
            redirect_uri=redirect_uri,
        )
    if not settings.google_client_id or not settings.google_client_secret:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google OIDC is not configured",
        )
    return GoogleOIDCProvider(
        client_id=settings.google_client_id,
        client_secret=settings.google_client_secret,
        redirect_uri=redirect_uri,
    )


async def get_current_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User:
    raw_token = request.cookies.get(settings.session_cookie_name)
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
        )
    user = await get_user_by_session_token(db, raw_token)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired session",
        )
    return user
