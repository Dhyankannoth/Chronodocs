# ADR-0003: Database Schema Design


## Context

With Postgres + `pgvector` picked in [ADR-0001](./0001-Database-selection.md) and FastAPI + OAuth/sessions picked in [ADR-0002](./0002-Backend-language-and-Auth-selection), I put together the tables for Chronodoc before writing any migrations.

The schema covers everything in [requirements.md](../requirements.md): OAuth login, project roles, shareable invite codes, 2-project and 2-deletion/month limits, split doc sections with manual vs auto mode, safe GitHub `main` sync, background doc generation, `pgvector` search, and token tracking.

## Overview

```mermaid
erDiagram
    USERS ||--o{ OAUTH_ACCOUNTS : has
    USERS ||--o{ SESSIONS : has
    USERS ||--o{ PROJECT_COLLABORATORS : joins
    PROJECTS ||--o{ PROJECT_COLLABORATORS : has
    USERS ||--o{ PROJECT_DELETIONS : logs
    PROJECTS ||--o{ INVITE_CODES : issues
    INVITE_CODES ||--o{ INVITE_REDEMPTIONS : "redeemed in"
    USERS ||--o{ INVITE_REDEMPTIONS : redeems
    PROJECTS ||--o{ DOCUMENTS : contains
    DOCUMENTS ||--o{ DOC_SECTIONS : "split into"
    PROJECTS ||--o{ DOC_SECTIONS : scopes
    DOC_SECTIONS ||--o{ SECTION_CHUNKS : "embedded as"
    PROJECTS ||--o{ SECTION_CHUNKS : scopes
    DOC_SECTIONS ||--o{ SECTION_REVISIONS : history
    DOC_SECTIONS ||--o{ PENDING_UPDATES : suggestions
    PROJECTS ||--o{ GITHUB_WEBHOOK_EVENTS : receives
    PROJECTS ||--o{ GENERATION_JOBS : runs
    USERS ||--o{ GENERATION_JOBS : triggers
    USERS ||--o{ TOKEN_USAGE_LOGS : tracks
    PROJECTS ||--o{ TOKEN_USAGE_LOGS : "used by"

    USERS {
        uuid id PK
        text email UK "lowercase"
        text name
        int token_balance "CHECK >= 0"
        timestamptz created_at
    }
    OAUTH_ACCOUNTS {
        uuid id PK
        uuid user_id FK
        text provider
        text provider_user_id
        text provider_email "nullable"
        text encrypted_access_token
        text encrypted_refresh_token "nullable"
        timestamptz token_expires_at "nullable"
        timestamptz created_at
    }
    SESSIONS {
        uuid id PK
        uuid user_id FK
        text token_hash UK
        timestamptz expires_at
        timestamptz created_at
    }
    PROJECTS {
        uuid id PK
        uuid created_by FK "nullable, SET NULL"
        text name
        text github_repo_url
        text default_branch
        text last_synced_commit_sha
        text encrypted_webhook_secret
        timestamptz created_at
    }
    PROJECT_COLLABORATORS {
        uuid project_id PK,FK
        uuid user_id PK,FK
        text role "owner, editor, viewer"
        timestamptz joined_at
    }
    PROJECT_DELETIONS {
        uuid id PK
        uuid user_id FK
        text project_name
        timestamptz deleted_at
    }
    INVITE_CODES {
        uuid id PK
        uuid project_id FK
        uuid created_by FK "nullable, SET NULL"
        text code_hash UK "HMAC-SHA256"
        text invited_email "nullable, lowercase"
        text role "editor or viewer"
        int max_uses
        int uses_count "CHECK <= max_uses"
        timestamptz expires_at
        timestamptz revoked_at "nullable"
    }
    INVITE_REDEMPTIONS {
        uuid invite_id PK,FK
        uuid user_id PK,FK
        timestamptz redeemed_at
    }
    DOCUMENTS {
        uuid id PK
        uuid project_id FK
        text title
        text slug "UNIQUE(project_id, slug)"
        timestamptz created_at
    }
    DOC_SECTIONS {
        uuid id PK
        uuid document_id FK
        uuid project_id FK
        text heading
        int heading_level
        int position
        text content
        text sync_mode "auto or manual"
        int version "DEFAULT 1"
        timestamptz updated_at
    }
    SECTION_CHUNKS {
        uuid id PK
        uuid section_id FK
        uuid project_id FK
        int chunk_index
        text chunk_text
        vector embedding "vector(1024)"
        text model_name
    }
    SECTION_REVISIONS {
        uuid id PK
        uuid section_id FK
        text content
        text source "manual, auto, import"
        uuid author_id FK "nullable, SET NULL"
        text commit_sha
        timestamptz created_at
    }
    PENDING_UPDATES {
        uuid id PK
        uuid section_id FK
        int base_version
        text proposed_content
        text commit_sha
        text status "pending, approved, rejected, superseded"
        uuid reviewed_by FK "nullable, SET NULL"
        timestamptz reviewed_at "nullable"
        timestamptz created_at
    }
    GITHUB_WEBHOOK_EVENTS {
        uuid id PK
        uuid project_id FK
        text delivery_id "UNIQUE(project_id, delivery_id)"
        text commit_sha
        text status "processing, processed, failed, skipped"
        text error_message "nullable"
        timestamptz received_at
        timestamptz processed_at "nullable"
    }
    GENERATION_JOBS {
        uuid id PK
        uuid project_id FK
        uuid triggered_by FK "nullable, SET NULL"
        text job_type "full_gen, webhook_sync"
        text status "queued, running, completed, failed"
        int progress_pct
        text error_message "nullable"
        timestamptz created_at
        timestamptz finished_at "nullable"
    }
    TOKEN_USAGE_LOGS {
        uuid id PK
        uuid user_id FK
        uuid project_id FK "nullable, SET NULL"
        text project_name_snapshot
        int tokens_delta
        text action
        text model_name
        int prompt_tokens
        int completion_tokens
        timestamptz created_at
    }
```

## Why it's structured this way

### Auth and sessions
- `oauth_accounts` is its own table so I don't need nullable `github_id` and `google_id` columns on `users`. One user can link both providers with `UNIQUE (provider, provider_user_id)`.
- We normalize emails with `.strip().lower()` in FastAPI and add `CHECK (email = LOWER(email))` on `users`. That stops someone from signing up twice with `Alice@x.com` and `alice@x.com` to get around the 2-project or 2-deletion limits.
- Cross-provider accounts never auto-merge by email on login. To connect both GitHub and Google, a user logs in with one and links the second one from settings.
- GitHub tokens (plus nullable `encrypted_refresh_token` and `token_expires_at` for expiring fine-grained tokens) and webhook secrets are encrypted with `MultiFernet`, because the server needs the real values back to talk to GitHub. `MultiFernet` also lets me rotate encryption keys later without changing the DB schema.
- `sessions` stays separate from `oauth_accounts` so a user can log in on multiple devices and log out of one without touching their GitHub link. Rows only hold `token_hash`, `user_id`, `expires_at`, and `created_at` and get hard-deleted on logout.
- Every timestamp in the schema uses `timestamptz` so expiry checks don't break if the server and client use different timezones.

### Projects, limits, and invites
- `project_collaborators` uses a `CHECK` constraint for the 3 fixed roles (`owner`, `editor`, `viewer`) instead of a separate `roles` table, saving an extra join on every request. A partial unique index `UNIQUE (project_id) WHERE role = 'owner'` guarantees every project has one clear owner.
- I left out `no_of_files` on `projects` since derived counts drift easily and `COUNT(*)` is fast enough here.
- Any request that inserts into `project_collaborators` (creating a project or redeeming an invite) locks the user row first (`SELECT id FROM users WHERE id = $1 FOR UPDATE`) and then checks `COUNT(*) < 2` (`F.R.8`). That stops two simultaneous requests from letting someone join a 3rd project.
- Since `F.R.9` is 2 deletions **per month**, I replaced the old `deletions_used` column on `users` with a tiny `project_deletions` table (at most 24 rows per user per year). Deleting a project locks the user row (`FOR UPDATE`), checks `COUNT(*) < 2` where `deleted_at >= date_trunc('month', now())`, logs the deletion, and deletes the project. No monthly cron job needed that could fail or miss.
- Deleting a project still hard-deletes it with `ON DELETE CASCADE` to wipe docs, sections, `pgvector` chunks, collaborators, invites, jobs, and webhook events right away. Only `token_usage_logs.project_id` uses `ON DELETE SET NULL` (with `project_name_snapshot`) so deleting a project doesn't wipe past usage records. User history FKs (`created_by`, `author_id`, `reviewed_by`, `triggered_by`) also use `ON DELETE SET NULL` so deleting a user doesn't wipe shared project history.
- Invite codes are 10-character codes (skipping confusing letters like `0/O` and `1/I`) so people can share them easily by word of mouth (`F.R.7`). Because they're short, they're hashed with `HMAC-SHA256` using a secret key from `.env` instead of plain SHA-256, so a leaked DB can't brute-force them offline. `invited_email` is nullable and checked lowercase (`CHECK (invited_email = LOWER(invited_email))`), `POST /invites/redeem` is rate-limited in FastAPI (`N.F.R.5`), and invites can only grant `editor` or `viewer`.
- Multi-use invites store who redeemed them in `invite_redemptions` (`PRIMARY KEY (invite_id, user_id)`) instead of a `used_by` column on `invite_codes`, so a second person using the same code doesn't overwrite the first person and nobody can redeem the same code twice. `CHECK (uses_count <= max_uses)` keeps counts in bounds.

### Docs, embeddings, and auto-updates
- `documents` enforces `UNIQUE (project_id, slug)` so two docs in the same project can't collide on URLs.
- Splitting docs into `doc_sections` lets users edit single sections (`F.R.10`), set each section to `auto` or `manual` (`F.R.11`), and run smaller, faster updates (`N.F.R.1`). `position` spaced like `100, 200, 300` keeps the order predictable.
- `section_chunks` holds the `pgvector` embeddings separately so long sections can split into multiple chunks and normal doc reads don't drag around huge float arrays. I'm starting with the free `Qwen3-Embedding-0.6B` model, so `embedding` is fixed at `vector(1024)` (its native size, and it supports smaller dimensions too if I ever need to save RAM). `pgvector` HNSW indexes require a fixed dimension.
- `documents` and `doc_sections` both carry `UNIQUE (id, project_id)`, with composite foreign keys on `doc_sections (document_id, project_id)` and `section_chunks (section_id, project_id)`. That keeps `WHERE project_id = $1` fast for vector search and guarantees at the DB level that a bug can never mix up chunks between two different projects.
- LLM updates from `main` never overwrite `doc_sections.content` directly. They go into `pending_updates` as `'pending'` (`F.R.6`, `N.F.R.9`). `doc_sections.version` starts at `1` and bumps on every edit, and `pending_updates.base_version` saves which version the LLM read. If someone edited the section before approving an older suggestion (`version != base_version`), the app warns them instead of silently overwriting their edit. Newer commits mark old `'pending'` rows `'superseded'`, and every applied change writes a snapshot to `section_revisions`.

### Webhooks, background jobs, and tokens
- `github_webhook_events` always verifies `X-Hub-Signature-256` before touching Postgres. Uniqueness is scoped to `UNIQUE (project_id, delivery_id)` so one project (or a bad request) can't collide with and block another project's webhook (`N.F.R.10`). Storing `error_message` lets GitHub retries re-run deliveries whose status is `'failed'` (for example, if the LLM API was down, `N.F.R.3`).
- `generation_jobs` gives FastAPI background tasks a place to save progress and errors for full-repo doc generation (`N.F.R.1`) without adding Redis or Celery.
- `users.token_balance` has `CHECK (token_balance >= 0)` so it can't go negative. For async or LLM calls, I subtract the per-request max token cap (`N.F.R.11`) up front before calling the LLM, then refund whatever wasn't used when it finishes and write the net `tokens_delta` row to `token_usage_logs` (`+` for grants/refunds, `-` for usage). That stops parallel jobs from burning more tokens than a user has left.
- Manual actions charge whoever clicked the button; automated GitHub webhook syncs charge the project's `owner` (and skip cleanly if the owner is out of tokens).
- File type, upload size, and text length limits (`N.F.R.7`) stay in FastAPI/Pydantic instead of turning into noisy length `CHECK` constraints on every text column.

## Trade-offs

- Storing `project_id` on `doc_sections` and `section_chunks` duplicates a column, but the composite foreign keys make it impossible for it to go out of sync while keeping vector searches fast.
- Keeping `token_balance` on `users` plus `token_usage_logs` means both have to update in the same transaction so the numbers stay equal.
- Subtracting the max token cap up front means a user needs a bit more balance left than what the final call actually uses, which is worth it to stay inside free-tier API limits.
- Fixing `embedding` to `vector(1024)` ties the index to `Qwen3-Embedding-0.6B`; switching to a model with a different dimension later means an Alembic migration and re-embedding `section_chunks` (tracked by `model_name`).
