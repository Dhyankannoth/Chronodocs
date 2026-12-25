# ADR-0008: GitHub Webhooks and Diff-Based Auto-Updates

## Context

Part 3 finishes the core backend loop from [requirements.md](../requirements.md) (`F.R.6`, `N.F.R.1`, `N.F.R.3`, `N.F.R.6`, `N.F.R.9`, `N.F.R.10`): when code is pushed to `main`, Chronodoc catches the push via webhook, finds only the `auto` doc sections that match the diff, and creates `pending_updates` rows for a human to review — without overwriting manual edits or double-charging tokens.

All the pieces from Parts 1 and 2 plug straight into this: Part 1's hybrid retrieval matches diffs to sections, and Part 2's GitHub client, LLM provider, and token ledger handle reading diffs, regenerating text, and charging the project owner.

## Architecture

```mermaid
flowchart TB
    GH["GitHub Push / Ping\n(X-Hub-Signature-256)"] --> CAP["Cap raw body at 1 MB\n(413 if oversized)"]
    CAP --> HMAC["Decrypt secret & verify HMAC\nover raw bytes (uniform 401)"]
    HMAC --> FILT["200 on ping / non-default branch /\nbranch delete; 400 repo mismatch"]
    FILT --> CLAIM["Atomic INSERT ... ON CONFLICT\n(project_id, delivery_id)\nWHERE status = 'failed'"]
    CLAIM -->|"0 rows"| SKIP200["200 OK (duplicate, skip)"]
    CLAIM -->|"1 row"| BG["202 Accepted -> BackgroundTasks\n(short DB sessions only)"]
    BG --> CMP["GitHub /compare base...head\n(fallback /commits/after)"]
    CMP --> DQ["diff_query.py: strip tests/locks,\nextract symbols/routes/hunks"]
    DQ --> RAG["search_sections (sync_mode='auto',\nmin_cosine_similarity floor, top 5)"]
    RAG -->|"0 matches"| MARK_SKIP["Mark 'skipped' (0 LLM calls)"]
    RAG -->|"matches"| HOLD["GenerationJob('webhook_sync')\nHold cap on owner (skipped if 402)"]
    HOLD --> LLM["Regenerate + sanitize_markdown\nSupersede old 'pending' rows"]
    LLM --> DONE["Advance last_synced_commit_sha\nSettle/refund + mark 'processed'"]
```

## Decision

- **Secret rotation (`POST /projects/{project_id}/webhook-secret`):** Owner only. Generates a 32-byte random secret (`secrets.token_urlsafe(32)`), encrypts it with `TokenCipher` (`MultiFernet`), saves it on `projects.encrypted_webhook_secret`, and returns the plaintext value once. Rotating uses **immediate cutover** — the old secret stops working right away (no extra column or grace window).
- **Raw-body HMAC & uniform `401`:** `POST /webhooks/github/{project_id}` caps raw body reads at **1 MB** (`413` before hashing or JSON parsing), verifies `X-Hub-Signature-256` over the exact raw bytes using `hmac.compare_digest`, and returns a uniform **`401`** (writing 0 rows to `github_webhook_events`) whether the project doesn't exist, the secret isn't set, or the signature fails. Also checks normalized `repository.html_url == project.github_repo_url` (`400` on mismatch).
- **Atomic idempotent consumer:** Claim deliveries in one Postgres statement:
  `INSERT INTO github_webhook_events ... ON CONFLICT (project_id, delivery_id) DO UPDATE SET status = 'processing', error_message = NULL, processed_at = NULL WHERE github_webhook_events.status = 'failed' RETURNING id`.
  Duplicate `'processing'`, `'processed'`, or `'skipped'` deliveries return `200` with zero extra work or charges; `'failed'` deliveries can be reclaimed and retried (`202`).
- **Compare diff + fallbacks:**
  - Normally compare `projects.last_synced_commit_sha...after`.
  - If `last_synced_commit_sha` is **`NULL`** (e.g., Markdown-imported docs), fall back to `payload['before'] -> payload['after']` (or single-commit diff if `before` is all zeros).
  - If **`forced: true`**, `/compare` returns **`404`**, or status is **`diverged`**, fall back cleanly to single-commit diff (`GET /repos/{owner}/{repo}/commits/{after}`).
  - Skip `'behind'`/`'identical'` compares, non-default branches, branch deletions (`after == '0'*40`), and `ping` cleanly.
- **Cosine similarity floor on retrieval:** Add `min_cosine_similarity` to Part 1's `search_sections` so the dense leg drops weak matches before RRF ranking. Without it, a small 3-section project ranks an unrelated commit #1 (`1/61`).
- **Owner-billed superseding proposals:** Run webhook sync through `GenerationJob(job_type='webhook_sync')` billed to the project's **current owner**. If the owner is out of tokens, mark the event `'skipped'` cleanly with 0 LLM calls. For each matched `auto` section, sanitize the new Markdown with `sanitize_markdown()`, mark prior `'pending'` rows `'superseded'`, insert the new `'pending'` row (`base_version = sec.version`), advance `last_synced_commit_sha`, settle/refund unused tokens in `finally`, and mark the delivery `'processed'` (or `'failed'` with a safe error message on transient errors).

## Why it's designed this way

- **Immediate secret cutover:** Simpler to reason about and needs zero schema changes — if a secret leaks, rotating it cuts off the old one immediately.
- **Supporting Markdown-imported projects (`last_synced_commit_sha IS NULL`):** Falling back to `before -> after` means users who imported docs instead of running `POST /generate` still get automatic webhook updates.
- **Single-commit fallback on force-pushes:** After a rebase or force-push, the old `base` commit might not even exist on GitHub anymore. Fetching `/commits/{after}` keeps sync working without crashing.
- **Reusing `GenerationJob(job_type='webhook_sync')`:** The schema already had `'webhook_sync'` in `job_type`, so Part 3 gets Part 2's atomic token hold, `settled_at IS NULL` refund guard, and stale-job reconciler for free.
- **Uniform `401` on bad webhook requests:** Because GitHub webhooks don't send a login cookie, returning `404` for missing projects vs. `401` for bad signatures would let attackers probe which project UUIDs exist.

## Other options considered

- **Dual-secret grace window on rotation:** Slightly smoother during manual paste in GitHub settings, but adds another column and expiry logic when an owner can just paste the new secret in seconds.
- **Skipping webhooks when `last_synced_commit_sha` is `NULL`:** Forces users to run a full `POST /generate` even if they already imported good Markdown docs.
- **Skipping force-pushes entirely:** Safer against huge history rewrites, but drops legitimate doc updates after a normal squash/rebase push to `main`.
- **`SELECT` then `INSERT` for webhook deduplication:** Leaves a race window where two duplicate GitHub deliveries arriving at the same millisecond both pass the check and charge the owner twice.

## Trade-offs

- **One short window on secret rotation:** Any push arriving between clicking Rotate and pasting the new secret into GitHub gets `401` (GitHub lets you click Redeliver once the new secret is saved).
- **Single-commit fallback after a multi-commit force-push** only inspects the head commit rather than every rewritten commit, which keeps token usage bounded and predictable.
- **Tuning `min_cosine_similarity` matters:** Set too low and unrelated commits create noise; set too high and conceptual refactors may rely more on keyword hits (`chunk_tsv`) to match.
