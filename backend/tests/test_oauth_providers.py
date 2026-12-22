from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from app.auth.providers import (
    GitHubOAuthProvider,
    GoogleOIDCProvider,
    OAuthProviderError,
)


def test_github_authorize_url_includes_state_and_pkce():
    provider = GitHubOAuthProvider(
        client_id="gh_client_1",
        client_secret="gh_secret_1",
        redirect_uri="http://localhost:8000/auth/github/callback",
    )
    url = provider.build_authorize_url(state="st123", code_challenge="ch456")
    parsed = urlparse(url)
    params = parse_qs(parsed.query)

    assert parsed.netloc == "github.com"
    assert params["client_id"] == ["gh_client_1"]
    assert params["state"] == ["st123"]
    assert params["code_challenge"] == ["ch456"]
    assert params["code_challenge_method"] == ["S256"]


async def test_github_exchange_code_picks_primary_verified_email():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL("https://github.com/login/oauth/access_token"):
            return httpx.Response(200, json={"access_token": "gho_real_token"})
        if request.url == httpx.URL("https://api.github.com/user"):
            return httpx.Response(200, json={"id": 999, "login": "dhyan", "name": "Dhyan"})
        if request.url == httpx.URL("https://api.github.com/user/emails"):
            return httpx.Response(
                200,
                json=[
                    {"email": "unverified@example.com", "primary": False, "verified": False},
                    {"email": "Dhyan@Example.com", "primary": True, "verified": True},
                ],
            )
        return httpx.Response(404)

    provider = GitHubOAuthProvider(
        client_id="gh_client_1",
        client_secret="gh_secret_1",
        redirect_uri="http://localhost:8000/auth/github/callback",
        transport=httpx.MockTransport(handler),
    )

    info = await provider.exchange_code(code="code123", code_verifier="ver123")
    assert info.provider == "github"
    assert info.provider_user_id == "999"
    assert info.email == "dhyan@example.com"
    assert info.name == "Dhyan"
    assert info.access_token == "gho_real_token"


async def test_google_exchange_code_rejects_unverified_email():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL("https://oauth2.googleapis.com/token"):
            return httpx.Response(200, json={"access_token": "ya29_token", "expires_in": 3600})
        if request.url == httpx.URL("https://openidconnect.googleapis.com/v1/userinfo"):
            return httpx.Response(
                200,
                json={
                    "sub": "goog_sub_1",
                    "email": "fake@example.com",
                    "email_verified": False,
                    "name": "Fake",
                },
            )
        return httpx.Response(404)

    provider = GoogleOIDCProvider(
        client_id="goog_client",
        client_secret="goog_secret",
        redirect_uri="http://localhost:8000/auth/google/callback",
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(OAuthProviderError):
        await provider.exchange_code(code="code123", code_verifier="ver123")


async def test_google_exchange_code_returns_verified_user():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url == httpx.URL("https://oauth2.googleapis.com/token"):
            return httpx.Response(
                200,
                json={
                    "access_token": "ya29_token",
                    "refresh_token": "1//refresh",
                    "expires_in": 3600,
                },
            )
        if request.url == httpx.URL("https://openidconnect.googleapis.com/v1/userinfo"):
            return httpx.Response(
                200,
                json={
                    "sub": "goog_sub_2",
                    "email": "User@Gmail.com",
                    "email_verified": True,
                    "name": "User Name",
                },
            )
        return httpx.Response(404)

    provider = GoogleOIDCProvider(
        client_id="goog_client",
        client_secret="goog_secret",
        redirect_uri="http://localhost:8000/auth/google/callback",
        transport=httpx.MockTransport(handler),
    )

    info = await provider.exchange_code(code="code123", code_verifier="ver123")
    assert info.provider == "google"
    assert info.provider_user_id == "goog_sub_2"
    assert info.email == "user@gmail.com"
    assert info.refresh_token == "1//refresh"
    assert info.token_expires_at is not None
