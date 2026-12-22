from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.providers import OAuthUserInfo
from app.auth.security import TokenCipher, hash_session_token
from app.auth.service import (
    OAuthAccountConflictError,
    create_session,
    get_user_by_session_token,
    link_oauth_account,
    login_or_signup_oauth,
    revoke_session,
)
from app.db.models import OAuthAccount, Session, TokenUsageLog, User


async def test_session_create_lookup_expiry_and_revoke(db_session: AsyncSession):
    user = User(email="alice@example.com", name="Alice", token_balance=100)
    db_session.add(user)
    await db_session.flush()

    raw_token = await create_session(db_session, user.id, ttl_days=7)

    # DB stores only the SHA-256 hash, never the raw token
    row = (
        await db_session.execute(
            select(Session).where(Session.token_hash == hash_session_token(raw_token))
        )
    ).scalar_one()
    assert row.token_hash != raw_token
    assert row.user_id == user.id

    found = await get_user_by_session_token(db_session, raw_token)
    assert found is not None
    assert found.id == user.id

    # Expired session is rejected
    row.expires_at = datetime.now(timezone.utc) - timedelta(seconds=5)
    await db_session.flush()
    assert await get_user_by_session_token(db_session, raw_token) is None

    # Restore expiry and verify revoke hard-deletes the row
    row.expires_at = datetime.now(timezone.utc) + timedelta(days=1)
    await db_session.flush()
    await revoke_session(db_session, raw_token)
    assert await get_user_by_session_token(db_session, raw_token) is None
    deleted = (
        await db_session.execute(
            select(Session).where(Session.token_hash == hash_session_token(raw_token))
        )
    ).scalar_one_or_none()
    assert deleted is None


async def test_first_oauth_login_creates_user_grant_and_encrypted_tokens(
    db_session: AsyncSession, cipher: TokenCipher
):
    info = OAuthUserInfo(
        provider="github",
        provider_user_id="gh_1001",
        email="  Alice@Example.COM ",
        name="Alice",
        access_token="gho_secret_123",
        refresh_token="ghr_refresh_456",
        token_expires_at=datetime.now(timezone.utc) + timedelta(hours=8),
    )

    user, raw_token = await login_or_signup_oauth(
        db_session, info, cipher, initial_token_balance=5000
    )

    assert user.email == "alice@example.com"
    assert user.token_balance == 5000
    assert await get_user_by_session_token(db_session, raw_token) is not None

    oauth_row = (
        await db_session.execute(
            select(OAuthAccount).where(OAuthAccount.user_id == user.id)
        )
    ).scalar_one()
    assert oauth_row.encrypted_access_token != "gho_secret_123"
    assert cipher.decrypt(oauth_row.encrypted_access_token) == "gho_secret_123"
    assert oauth_row.encrypted_refresh_token is not None
    assert cipher.decrypt(oauth_row.encrypted_refresh_token) == "ghr_refresh_456"

    log_row = (
        await db_session.execute(
            select(TokenUsageLog).where(TokenUsageLog.user_id == user.id)
        )
    ).scalar_one()
    assert log_row.tokens_delta == 5000
    assert log_row.action == "initial_grant"


async def test_returning_oauth_login_updates_tokens_without_duplicating_user(
    db_session: AsyncSession, cipher: TokenCipher
):
    first = OAuthUserInfo(
        provider="github",
        provider_user_id="gh_2002",
        email="bob@example.com",
        name="Bob",
        access_token="gho_old",
    )
    user1, _ = await login_or_signup_oauth(db_session, first, cipher)

    second = OAuthUserInfo(
        provider="github",
        provider_user_id="gh_2002",
        email="bob@example.com",
        name="Bob",
        access_token="gho_new",
    )
    user2, _ = await login_or_signup_oauth(db_session, second, cipher)

    assert user2.id == user1.id
    oauth_row = (
        await db_session.execute(
            select(OAuthAccount).where(OAuthAccount.provider_user_id == "gh_2002")
        )
    ).scalar_one()
    assert cipher.decrypt(oauth_row.encrypted_access_token) == "gho_new"


async def test_cross_provider_login_with_same_email_does_not_auto_merge(
    db_session: AsyncSession, cipher: TokenCipher
):
    gh_info = OAuthUserInfo(
        provider="github",
        provider_user_id="gh_3003",
        email="carol@example.com",
        name="Carol",
        access_token="gho_carol",
    )
    await login_or_signup_oauth(db_session, gh_info, cipher)

    google_info = OAuthUserInfo(
        provider="google",
        provider_user_id="goog_3003",
        email="CAROL@example.com",
        name="Carol",
        access_token="ya29_carol",
    )
    with pytest.raises(OAuthAccountConflictError):
        await login_or_signup_oauth(db_session, google_info, cipher)


async def test_explicit_linking_connects_second_provider_and_blocks_stealing(
    db_session: AsyncSession, cipher: TokenCipher
):
    gh_info = OAuthUserInfo(
        provider="github",
        provider_user_id="gh_4004",
        email="dave@example.com",
        name="Dave",
        access_token="gho_dave",
    )
    dave, _ = await login_or_signup_oauth(db_session, gh_info, cipher)

    google_info = OAuthUserInfo(
        provider="google",
        provider_user_id="goog_4004",
        email="dave@example.com",
        name="Dave",
        access_token="ya29_dave",
    )
    linked = await link_oauth_account(db_session, dave, google_info, cipher)
    assert linked.user_id == dave.id
    assert linked.provider == "google"
    assert cipher.decrypt(linked.encrypted_access_token) == "ya29_dave"

    # Another user cannot link Dave's Google account
    eve = User(email="eve@example.com", name="Eve", token_balance=0)
    db_session.add(eve)
    await db_session.flush()
    with pytest.raises(OAuthAccountConflictError):
        await link_oauth_account(db_session, eve, google_info, cipher)
