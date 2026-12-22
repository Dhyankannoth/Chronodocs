from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Protocol
from urllib.parse import urlencode

import httpx


class OAuthProviderError(RuntimeError):
    """Raised when exchanging an OAuth code or reading profile data fails."""


@dataclass(slots=True)
class OAuthUserInfo:
    provider: str
    provider_user_id: str
    email: str
    name: str
    access_token: str
    refresh_token: str | None = None
    token_expires_at: datetime | None = None


class OAuthProvider(Protocol):
    name: str

    def build_authorize_url(self, state: str, code_challenge: str) -> str: ...

    async def exchange_code(self, code: str, code_verifier: str) -> OAuthUserInfo: ...


class GitHubOAuthProvider:
    name = "github"
    authorize_url = "https://github.com/login/oauth/authorize"
    token_url = "https://github.com/login/oauth/access_token"
    user_url = "https://api.github.com/user"
    emails_url = "https://api.github.com/user/emails"

    def __init__(
        self,
        client_id: str,
        client_secret: str,
        redirect_uri: str,
        transport: httpx.AsyncBaseTransport | httpx.BaseTransport | None = None,
    ) -> None:
        self.client_id = client_id
        self.client_secret = client_secret
        self.redirect_uri = redirect_uri
        self._transport = transport

    def build_authorize_url(self, state: str, code_challenge: str) -> str:
        params = {
            "client_id": self.client_id,
            "redirect_uri": self.redirect_uri,
            "scope": "read:user user:email",
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        }
        return f"{self.authorize_url}?{urlencode(params)}"

    async def exchange_code(self, code: str, code_verifier: str) -> OAuthUserInfo:
        async with httpx.AsyncClient(timeout=10.0, transport=self._transport) as client:
            token_resp = await client.post(
                self.token_url,
                headers={"Accept": "application/json"},
                data={
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                    "code": code,
                    "redirect_uri": self.redirect_uri,
                    "code_verifier": code_verifier,
                },
            )
            if token_resp.status_code != 200:
                raise OAuthProviderError("GitHub token exchange failed")
            token_data = token_resp.json()
            access_token = token_data.get("access_token")
            if not access_token:
                raise OAuthProviderError("GitHub did not return an access token")

            auth_headers = {
                "Authorization": f"Bearer {access_token}",
                "Accept": "application/vnd.github+json",
            }
            user_resp = await client.get(self.user_url, headers=auth_headers)
            emails_resp = await client.get(self.emails_url, headers=auth_headers)
            if user_resp.status_code != 200 or emails_resp.status_code != 200:
                raise OAuthProviderError("Failed to fetch GitHub user profile")

            user_data = user_resp.json()
            emails = emails_resp.json()

        verified_primary = next(
            (e["email"] for e in emails if e.get("primary") and e.get("verified")),
            None,
        )
        if not verified_primary:
            raise OAuthProviderError("GitHub account has no verified primary email")

        expires_in = token_data.get("expires_in")
        token_expires_at = (
            datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))
            if expires_in
            else None
        )

        return OAuthUserInfo(
            provider=self.name,
            provider_user_id=str(user_data["id"]),
            email=verified_primary.strip().lower(),
            name=(user_data.get("name") or user_data.get("login") or "GitHub User").strip(),
            access_token=access_token,
            refresh_token=token_data.get("refresh_token"),
            token_expires_at=token_expires_at,
        )


class GoogleOIDCProvider:
    name = "google"
    authorize_url = "https://accounts.google.com/o/oauth2/v2/auth"
    token_url = "https://oauth2.googleapis.com/token"
    userinfo_url = "https://openidconnect.googleapis.com/v1/userinfo"

    def __init__(
        self,
        client_id: str,
        client_secret: str,
        redirect_uri: str,
        transport: httpx.AsyncBaseTransport | httpx.BaseTransport | None = None,
    ) -> None:
        self.client_id = client_id
        self.client_secret = client_secret
        self.redirect_uri = redirect_uri
        self._transport = transport

    def build_authorize_url(self, state: str, code_challenge: str) -> str:
        params = {
            "client_id": self.client_id,
            "redirect_uri": self.redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "code_challenge": code_challenge,
            "code_challenge_method": "S256",
        }
        return f"{self.authorize_url}?{urlencode(params)}"

    async def exchange_code(self, code: str, code_verifier: str) -> OAuthUserInfo:
        async with httpx.AsyncClient(timeout=10.0, transport=self._transport) as client:
            token_resp = await client.post(
                self.token_url,
                data={
                    "client_id": self.client_id,
                    "client_secret": self.client_secret,
                    "code": code,
                    "redirect_uri": self.redirect_uri,
                    "grant_type": "authorization_code",
                    "code_verifier": code_verifier,
                },
            )
            if token_resp.status_code != 200:
                raise OAuthProviderError("Google token exchange failed")
            token_data = token_resp.json()
            access_token = token_data.get("access_token")
            if not access_token:
                raise OAuthProviderError("Google did not return an access token")

            info_resp = await client.get(
                self.userinfo_url,
                headers={"Authorization": f"Bearer {access_token}"},
            )
            if info_resp.status_code != 200:
                raise OAuthProviderError("Failed to fetch Google user info")
            info_data = info_resp.json()

        if not info_data.get("email_verified") or not info_data.get("email"):
            raise OAuthProviderError("Google account email is not verified")

        expires_in = token_data.get("expires_in")
        token_expires_at = (
            datetime.now(timezone.utc) + timedelta(seconds=int(expires_in))
            if expires_in
            else None
        )

        return OAuthUserInfo(
            provider=self.name,
            provider_user_id=str(info_data["sub"]),
            email=info_data["email"].strip().lower(),
            name=(info_data.get("name") or info_data["email"].split("@")[0]).strip(),
            access_token=access_token,
            refresh_token=token_data.get("refresh_token"),
            token_expires_at=token_expires_at,
        )
