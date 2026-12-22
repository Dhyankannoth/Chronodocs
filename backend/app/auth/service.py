import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.providers import OAuthUserInfo
from app.auth.security import TokenCipher, generate_session_token, hash_session_token
from app.db.models import OAuthAccount, Session, TokenUsageLog, User


class OAuthAccountConflictError(Exception):
    """Raised when an OAuth login collides with an existing email or linked account."""


async def create_session(db: AsyncSession, user_id: uuid.UUID, ttl_days: int = 7) -> str:
    raw_token = generate_session_token()
    session_row = Session(
        user_id=user_id,
        token_hash=hash_session_token(raw_token),
        expires_at=datetime.now(timezone.utc) + timedelta(days=ttl_days),
    )
    db.add(session_row)
    await db.flush()
    return raw_token


async def get_user_by_session_token(db: AsyncSession, raw_token: str) -> User | None:
    token_hash = hash_session_token(raw_token)
    now = datetime.now(timezone.utc)
    stmt = (
        select(User)
        .join(Session, Session.user_id == User.id)
        .where(Session.token_hash == token_hash, Session.expires_at > now)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def revoke_session(db: AsyncSession, raw_token: str) -> None:
    token_hash = hash_session_token(raw_token)
    await db.execute(delete(Session).where(Session.token_hash == token_hash))
    await db.flush()


async def login_or_signup_oauth(
    db: AsyncSession,
    info: OAuthUserInfo,
    cipher: TokenCipher,
    ttl_days: int = 7,
    initial_token_balance: int = 10000,
) -> tuple[User, str]:
    normalized_email = info.email.strip().lower()
    encrypted_access = cipher.encrypt(info.access_token)
    encrypted_refresh = cipher.encrypt(info.refresh_token) if info.refresh_token else None

    existing_oauth = (
        await db.execute(
            select(OAuthAccount).where(
                OAuthAccount.provider == info.provider,
                OAuthAccount.provider_user_id == info.provider_user_id,
            )
        )
    ).scalar_one_or_none()

    if existing_oauth is not None:
        existing_oauth.provider_email = normalized_email
        existing_oauth.encrypted_access_token = encrypted_access
        if encrypted_refresh is not None:
            existing_oauth.encrypted_refresh_token = encrypted_refresh
        existing_oauth.token_expires_at = info.token_expires_at
        user = (
            await db.execute(select(User).where(User.id == existing_oauth.user_id))
        ).scalar_one()
        raw_token = await create_session(db, user.id, ttl_days=ttl_days)
        return user, raw_token

    existing_user = (
        await db.execute(select(User).where(User.email == normalized_email))
    ).scalar_one_or_none()
    if existing_user is not None:
        raise OAuthAccountConflictError(
            "An account with this email already exists. Log in with your original provider and link this account from settings."
        )

    user = User(
        email=normalized_email,
        name=info.name.strip() or normalized_email.split("@")[0],
        token_balance=initial_token_balance,
    )
    db.add(user)
    await db.flush()

    if initial_token_balance > 0:
        db.add(
            TokenUsageLog(
                user_id=user.id,
                project_id=None,
                project_name_snapshot=None,
                tokens_delta=initial_token_balance,
                action="initial_grant",
            )
        )

    db.add(
        OAuthAccount(
            user_id=user.id,
            provider=info.provider,
            provider_user_id=info.provider_user_id,
            provider_email=normalized_email,
            encrypted_access_token=encrypted_access,
            encrypted_refresh_token=encrypted_refresh,
            token_expires_at=info.token_expires_at,
        )
    )
    await db.flush()

    raw_token = await create_session(db, user.id, ttl_days=ttl_days)
    return user, raw_token


async def link_oauth_account(
    db: AsyncSession,
    current_user: User,
    info: OAuthUserInfo,
    cipher: TokenCipher,
) -> OAuthAccount:
    normalized_email = info.email.strip().lower()
    encrypted_access = cipher.encrypt(info.access_token)
    encrypted_refresh = cipher.encrypt(info.refresh_token) if info.refresh_token else None

    existing = (
        await db.execute(
            select(OAuthAccount).where(
                OAuthAccount.provider == info.provider,
                OAuthAccount.provider_user_id == info.provider_user_id,
            )
        )
    ).scalar_one_or_none()

    if existing is not None:
        if existing.user_id != current_user.id:
            raise OAuthAccountConflictError(
                "This OAuth account is already linked to another user."
            )
        existing.provider_email = normalized_email
        existing.encrypted_access_token = encrypted_access
        if encrypted_refresh is not None:
            existing.encrypted_refresh_token = encrypted_refresh
        existing.token_expires_at = info.token_expires_at
        await db.flush()
        return existing

    account = OAuthAccount(
        user_id=current_user.id,
        provider=info.provider,
        provider_user_id=info.provider_user_id,
        provider_email=normalized_email,
        encrypted_access_token=encrypted_access,
        encrypted_refresh_token=encrypted_refresh,
        token_expires_at=info.token_expires_at,
    )
    db.add(account)
    await db.flush()
    return account
