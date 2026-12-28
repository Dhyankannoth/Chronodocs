from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_oauth_provider, get_token_cipher
from app.auth.providers import OAuthUserInfo
from app.auth.security import TokenCipher
from app.config import settings
from app.db.session import get_db
from app.main import app


class FakeOAuthProvider:
    def __init__(self, name: str, user_info: OAuthUserInfo) -> None:
        self.name = name
        self._user_info = user_info
        self.last_code_verifier: str | None = None

    def build_authorize_url(self, state: str, code_challenge: str) -> str:
        return (
            f"https://fake.{self.name}.test/authorize"
            f"?state={state}&code_challenge={code_challenge}&code_challenge_method=S256"
        )

    async def exchange_code(self, code: str, code_verifier: str) -> OAuthUserInfo:
        self.last_code_verifier = code_verifier
        return self._user_info


@pytest.fixture
async def client_factory(db_session: AsyncSession, cipher: TokenCipher):
    def _make(providers: dict[str, FakeOAuthProvider]) -> httpx.AsyncClient:
        async def override_db():
            yield db_session

        def override_provider(provider: str):
            return providers[provider]

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[get_token_cipher] = lambda: cipher
        app.dependency_overrides[get_oauth_provider] = override_provider
        return httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            follow_redirects=False,
        )

    yield _make
    app.dependency_overrides.clear()


async def test_health_endpoint(client_factory):
    async with client_factory({}) as client:
        resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_auth_me_requires_valid_session_cookie(client_factory):
    async with client_factory({}) as client:
        resp = await client.get("/auth/me")
    assert resp.status_code == 401


async def test_github_login_callback_me_and_logout_flow(client_factory):
    gh = FakeOAuthProvider(
        "github",
        OAuthUserInfo(
            provider="github",
            provider_user_id="gh_route_1",
            email="Dhyan@Example.com",
            name="Dhyan",
            access_token="gho_secret_token",
        ),
    )

    async with client_factory({"github": gh}) as client:
        # 1. Start login -> 302 with PKCE + state cookie
        start = await client.get("/auth/github/login")
        assert start.status_code == 302
        location = start.headers["location"]
        params = parse_qs(urlparse(location).query)
        state = params["state"][0]
        assert params["code_challenge_method"] == ["S256"]
        assert settings.oauth_state_cookie_name in start.cookies

        # 2. Mismatched state is rejected (400)
        bad = await client.get("/auth/github/callback", params={"code": "abc", "state": "wrong"})
        assert bad.status_code == 400

        # 3. Valid callback creates session cookie (HttpOnly, SameSite=lax) and redirects
        cb = await client.get("/auth/github/callback", params={"code": "abc", "state": state})
        assert cb.status_code == 302
        assert cb.headers["location"] == settings.frontend_url
        assert gh.last_code_verifier is not None
        set_cookie_headers = cb.headers.get_list("set-cookie")
        session_header = next(
            h for h in set_cookie_headers if h.startswith(f"{settings.session_cookie_name}=")
        )
        assert "httponly" in session_header.lower()
        assert "samesite=lax" in session_header.lower()
        raw_session_cookie = cb.cookies[settings.session_cookie_name]

        # 4. /auth/me returns user profile with no leaked tokens
        me = await client.get("/auth/me")
        assert me.status_code == 200
        body = me.json()
        assert body["email"] == "dhyan@example.com"
        assert body["linked_providers"] == ["github"]
        assert "gho_secret_token" not in str(body)

        # 5. Logout revokes session in Postgres immediately
        logout = await client.post("/auth/logout")
        assert logout.status_code == 204

        # Even if someone replays the old cookie manually, it is rejected
        client.cookies.set(settings.session_cookie_name, raw_session_cookie)
        replay = await client.get("/auth/me")
        assert replay.status_code == 401


async def test_google_login_with_existing_email_returns_409_and_explicit_link_succeeds(
    client_factory,
):
    gh = FakeOAuthProvider(
        "github",
        OAuthUserInfo(
            provider="github",
            provider_user_id="gh_route_2",
            email="shared@example.com",
            name="Shared User",
            access_token="gho_tok",
        ),
    )
    google = FakeOAuthProvider(
        "google",
        OAuthUserInfo(
            provider="google",
            provider_user_id="goog_route_2",
            email="shared@example.com",
            name="Shared User",
            access_token="ya29_tok",
        ),
    )

    async with client_factory({"github": gh, "google": google}) as client:
        # Unauthenticated /auth/google/link is blocked
        unauth_link = await client.get("/auth/google/link")
        assert unauth_link.status_code == 401

        # Sign up with GitHub first
        start_gh = await client.get("/auth/github/login")
        gh_state = parse_qs(urlparse(start_gh.headers["location"]).query)["state"][0]
        cb_gh = await client.get("/auth/github/callback", params={"code": "c1", "state": gh_state})
        assert cb_gh.status_code == 302

        # Trying a fresh Google login with the same email returns 409 (no auto-merge)
        start_g_login = await client.get("/auth/google/login")
        g_login_state = parse_qs(urlparse(start_g_login.headers["location"]).query)["state"][0]
        cb_g_login = await client.get(
            "/auth/google/callback", params={"code": "c2", "state": g_login_state}
        )
        assert cb_g_login.status_code == 409

        # Explicitly linking Google while logged in as the GitHub user succeeds
        start_g_link = await client.get("/auth/google/link")
        assert start_g_link.status_code == 302
        g_link_state = parse_qs(urlparse(start_g_link.headers["location"]).query)["state"][0]
        cb_g_link = await client.get(
            "/auth/google/callback", params={"code": "c3", "state": g_link_state}
        )
        assert cb_g_link.status_code == 302
        assert cb_g_link.headers["location"] == f"{settings.frontend_url}/settings?linked=google"

        me = await client.get("/auth/me")
        assert me.status_code == 200
        assert sorted(me.json()["linked_providers"]) == ["github", "google"]


async def test_oauth_link_safe_next_and_open_redirect_protection(client_factory):
    google = FakeOAuthProvider(
        "google",
        OAuthUserInfo(
            provider="google",
            provider_user_id="goog_next_1",
            email="next@example.com",
            name="Next User",
            access_token="ya29_next",
        ),
    )
    gh = FakeOAuthProvider(
        "github",
        OAuthUserInfo(
            provider="github",
            provider_user_id="gh_next_1",
            email="next@example.com",
            name="Next User",
            access_token="gho_next",
        ),
    )

    async with client_factory({"github": gh, "google": google}) as client:
        # Sign up with Google
        start_g = await client.get("/auth/google/login")
        g_state = parse_qs(urlparse(start_g.headers["location"]).query)["state"][0]
        cb_g = await client.get("/auth/google/callback", params={"code": "g1", "state": g_state})
        assert cb_g.status_code == 302

        # Open redirect attempts all fall back safely to /settings
        unsafe_targets = [
            "https://evil.com/steal",
            "//evil.com",
            "/\\evil.com",
            "/projects?foo=bar",
            "/admin",
            "/projects/../settings",
        ]
        for bad_next in unsafe_targets:
            start_bad = await client.get("/auth/github/link", params={"next": bad_next})
            assert start_bad.status_code == 302
            bad_state = parse_qs(urlparse(start_bad.headers["location"]).query)["state"][0]
            cb_bad = await client.get(
                "/auth/github/callback", params={"code": "c_bad", "state": bad_state}
            )
            assert cb_bad.status_code == 302
            assert cb_bad.headers["location"] == f"{settings.frontend_url}/settings?linked=github", (
                f"Expected fallback for {bad_next!r}, got {cb_bad.headers['location']!r}"
            )

        # Safe allowlisted paths are preserved
        for safe_next in ["/projects", "/projects/1234/settings", "/projects/1234/docs"]:
            start_ok = await client.get("/auth/github/link", params={"next": safe_next})
            assert start_ok.status_code == 302
            ok_state = parse_qs(urlparse(start_ok.headers["location"]).query)["state"][0]
            cb_ok = await client.get(
                "/auth/github/callback", params={"code": "c_ok", "state": ok_state}
            )
            assert cb_ok.status_code == 302
            assert cb_ok.headers["location"] == f"{settings.frontend_url}{safe_next}?linked=github"
