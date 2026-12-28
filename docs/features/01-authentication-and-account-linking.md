# Authentication and Account Linking

I went with OAuth2/OIDC login (GitHub and Google) instead of storing passwords at all. Sessions are opaque random tokens stored in Postgres as hashes, and connecting a second provider is always an explicit logged-in action so accounts can't get merged accidentally by email.

More background: [01-opaque-session-tokens.md](../Learnings/auth-and-security/01-opaque-session-tokens.md) and [03-oauth-pkce-and-explicit-linking.md](../Learnings/auth-and-security/03-oauth-pkce-and-explicit-linking.md).

## How login and linking work

```mermaid
sequenceDiagram
    participant B as Browser
    participant FE as React App
    participant BE as FastAPI (/auth)
    participant P as GitHub or Google

    FE->>BE: GET /auth/github/login (or /link?next=/projects)
    BE->>BE: Generate random state + PKCE pair
    BE-->>B: 302 Authorize URL + Set-Cookie (Fernet state cookie, 10m TTL)
    B->>P: User approves
    P-->>B: 302 /auth/github/callback?code=...&state=...
    BE->>BE: Decrypt state cookie, verify state + provider + PKCE
    BE->>P: Exchange code + code_verifier for access_token
    P-->>BE: Profile + verified email
    alt mode == login
        BE->>BE: Match (provider, provider_user_id) or create user + 50,000 token grant
        BE-->>B: 302 frontend + HttpOnly session cookie
    else mode == link
        BE->>BE: Verify session matches state user_id, attach second oauth_accounts row
        BE-->>B: 302 {frontend}{safe_next}?linked={provider}
    end
```

## Key details

- **No Redis or temp DB table for OAuth state:** `{state, code_verifier, provider, mode, user_id?, next?}` is sealed into a short-lived `HttpOnly`, `SameSite=Lax` cookie (`chronodoc_oauth_state`, 600s TTL) using `MultiFernet` keys from `ENCRYPTION_KEYS`.
- **Token encryption at rest:** OAuth `access_token` and `refresh_token` are encrypted with `TokenCipher` (`MultiFernet`) before saving to `oauth_accounts`. The first key in `ENCRYPTION_KEYS` encrypts new rows; any key in the comma-separated list can decrypt old rows for rotation.
- **No silent email auto-merge:** If someone signs up with GitHub and later clicks "Continue with Google" using the same email, `/auth/google/callback` returns `409 Conflict`. They have to sign in with GitHub first and link Google from `/settings` (or via the mid-flow prompt when attaching a GitHub repo).
- **Safe `?next=` redirect on linking:** `GET /auth/{provider}/link?next=...` lets the frontend send users right back to `/projects` or `/projects/{id}/settings` after linking GitHub. Before sealing `next` into the state cookie (and again on callback), `_sanitize_link_next_path()` rejects anything that doesn't start with a single `/`, contains `://`, `\`, `?`, `#`, `..`, or control characters, exceeds 256 chars, or falls outside `/settings` and `/projects`. Invalid values fall back to `/settings`.
- **Opaque session cookies:** `POST /auth/logout` deletes the row from `sessions` and clears the cookie, so revocation is immediate. `GET /auth/me` returns `{id, email, name, token_balance, linked_providers}` and never sends OAuth tokens to the browser.
- **New-user token grant:** Signing up inserts a `signup_grant` row in `token_usage_logs` and sets `users.token_balance` to `INITIAL_TOKEN_BALANCE` (`50,000` by default).

## Routes

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `GET` | `/auth/{provider}/login` | Public | Starts GitHub or Google OAuth2 + PKCE |
| `GET` | `/auth/{provider}/link` | Logged in | Accepts optional safe `?next=` path |
| `GET` | `/auth/{provider}/callback` | Public | Validates state cookie, handles login or explicit link |
| `GET` | `/auth/me` | Logged in | Profile, `token_balance`, `linked_providers` |
| `POST` | `/auth/logout` | Any | Deletes session row and clears cookie (`204`) |

## Frontend

- `/login` shows GitHub and Google sign-in buttons and redirects to `/projects` if already logged in.
- `/settings` displays profile details, available token balance, linked providers, link buttons only for unlinked providers, and handles `?linked={provider}` by showing a dismissible notice and cleaning the query string with `history.replaceState`.
