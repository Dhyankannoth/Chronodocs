# GitHub Webhooks and Diff Sync

When code is pushed to a project's default branch, GitHub sends a signed webhook to Chronodoc. The backend checks the signature, skips duplicate deliveries and unrelated commits without spending tokens, matches the diff against `auto` sections only, and opens reviewable `pending_updates` proposals billed to the project owner.

Related ADR: [0008-GitHub-webhooks-and-diff-sync.md](../ADR/0008-GitHub-webhooks-and-diff-sync.md). Learning notes: [02-hashing-vs-encryption-and-webhooks.md](../Learnings/auth-and-security/02-hashing-vs-encryption-and-webhooks.md) and [05-webhooks-idempotency-and-diff-matching.md](../Learnings/auth-and-security/05-webhooks-idempotency-and-diff-matching.md).

## Processing flow

```mermaid
flowchart TB
    GH["GitHub Push / Ping\n(X-Hub-Signature-256)"] --> CAP["Read raw body\n(cap 1 MB -> 413)"]
    CAP --> HMAC["Decrypt project secret &\nverify HMAC-SHA256 (uniform 401)"]
    HMAC --> FLT["200 on ping / non-default branch /\ndelete; 400 repo URL mismatch"]
    FLT --> CLM["Atomic INSERT ... ON CONFLICT\n(project_id, delivery_id)\nWHERE status = 'failed'"]
    CLM -->|"0 rows"| DUP["200 OK (duplicate, skip)"]
    CLM -->|"1 row"| BG["202 Accepted -> BackgroundTasks"]
    BG --> CMP["GitHub /compare base...after\n(fallback /commits/after)"]
    CMP --> DQ["diff_query.py: filter tests/locks,\nextract symbols, routes, hunks"]
    DQ --> RAG["search_sections (sync_mode='auto',\nmin_cosine_similarity=0.35, top 5)"]
    RAG -->|"0 hits"| SKP["Mark 'skipped'\n(0 LLM calls)"]
    RAG -->|"hits"| HOLD["GenerationJob('webhook_sync')\nHold cap on owner (skip if 402)"]
    HOLD --> GEN["Regenerate + sanitize Markdown\nSupersede old 'pending' rows"]
    GEN --> FIN["Advance last_synced_commit_sha,\nsettle/refund, mark 'processed'"]
```

## Security & idempotency details

- **Owner-rotatable webhook secrets (`POST /projects/{id}/webhook-secret`):** Generates a 32-byte random secret (`secrets.token_urlsafe(32)`), encrypts it with `MultiFernet` on `projects.encrypted_webhook_secret`, and returns the plaintext value **once**. Rotation cuts over immediately so a leaked secret stops working right away.
- **Uniform `401` before any DB write:** Raw request body is capped at **1 MB** (`413`). `X-Hub-Signature-256` is verified against the exact raw bytes via `hmac.compare_digest`. Missing projects, unset secrets, and bad signatures all return the exact same `401` (so callers can't probe which project UUIDs exist).
- **Atomic duplicate protection (`N.F.R.10`):** Claims `(project_id, delivery_id)` in a single `INSERT ... ON CONFLICT DO UPDATE ... WHERE status = 'failed' RETURNING id`. Duplicate `processing`, `processed`, or `skipped` deliveries return `200` with zero extra work or charges, while previously `failed` deliveries can be redelivered and retried.
- **Repo URL verification:** Normalized `payload.repository.html_url` must match `projects.github_repo_url` (`400` on mismatch).
- **Diff fallbacks:** Compares `last_synced_commit_sha...after` normally. If `last_synced_commit_sha` is `NULL` (Markdown-imported project), falls back to `before...after`. On force-pushes (`forced: true`), `404`, or `diverged`, falls back to single-commit diff (`GET /commits/{after}`).
- **Cosine similarity floor:** `WEBHOOK_MIN_COSINE_SIMILARITY` (`0.35`) filters weak vector hits before RRF so unrelated commits (like README typos or lockfile bumps) return 0 matches and spend **0 tokens**.
- **Owner billing & superseding:** Bills `WEBHOOK_SYNC_MAX_TOKEN_CAP` (`6,000`) to the project's current `owner` via `GenerationJob(job_type='webhook_sync')`. If the owner is out of tokens, the event is marked `'skipped'` cleanly. Before inserting a new `pending_updates` row for an `auto` section, any older `'pending'` row for that same section is marked `'superseded'`. `manual` sections are never touched.

## Frontend

- `WebhookSettingsPanel` (inside `/projects/:id/settings`, Owner only) shows:
  - Copyable payload URL (`{API_URL}/webhooks/github/{project_id}`)
  - Setup checklist (`application/json`, `push` events, `default_branch`)
  - Last synced commit SHA (`formatShortSha`)
  - **Generate / Rotate webhook secret** button that holds the returned secret in ephemeral React state **only** (never `localStorage`, `sessionStorage`, query cache, or URL) with Copy and Dismiss buttons.
