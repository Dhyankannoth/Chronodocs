# ADR-0007: Public GitHub Repo Generation and Token Ledger

## Context

Part 2 covers `F.R.3`, `F.R.4`, `N.F.R.1`, `N.F.R.3`, `N.F.R.6`, `N.F.R.8`, `N.F.R.9`, and `N.F.R.11` from [requirements.md](../requirements.md): a user attaches a public GitHub repo from their own account, triggers full-repo documentation generation in the background (`202` + pollable `job_id`), or regenerates a single section into `pending_updates`.

Before locking down the tests and code, I measured Chronodoc's own repository tree:
- `85` tracked files total; `74` after skipping `docs/` and lockfiles (`380 KB` raw text).
- Just the filtered file-tree map is only `~3 KB` (~750 tokens) — way cheaper and cleaner than dumping the entire repo into one LLM call.

## Architecture

```mermaid
flowchart TB
    A["POST /projects or PATCH\n(github_repo_url)"] --> V1["Verify owner's GitHub ID\n+ public repo"]
    B["POST /projects/{id}/generate\n(Editor+)"] --> G1["Reject 409 if docs exist\nor active job running"]
    G1 --> V2["Re-verify owner's GitHub ID\n+ public repo (TOCTOU)"]
    V2 --> H1["Lock users FOR UPDATE\nHold FULL_GEN_MAX_TOKEN_CAP\n(402 if balance low)"]
    H1 --> J1["Insert generation_jobs ('queued')\nReturn 202 + Location header"]
    J1 --> W1["Background worker\n(short DB sessions only)"]
    W1 --> P1["Pin default_branch -> commit_sha\nFetch filtered tree"]
    P1 --> L1["Pass 1: Repo map -> Gemini JSON plan\nWhitelist paths & dedupe slugs"]
    L1 --> L2["Pass 2: Fetch pinned files in\nuntrusted delimiters -> Markdown"]
    L2 --> S1["split_markdown_into_sections +\nsanitize_markdown -> save docs/revs"]
    S1 --> R1["Update last_synced_commit_sha +\nPart 1 reindex_project()"]
    R1 --> F1["Settle actual tokens + refund\nunused hold (WHERE settled_at IS NULL)"]
```

## Decision

- **Owner-scoped GitHub repo verification:** Always check ownership against the **project's current `owner`** in `project_collaborators` joined to `oauth_accounts (provider='github')` — return `400` if the owner hasn't linked GitHub yet. Fetch `GET /repos/{owner}/{repo}` from `api.github.com` only (no off-host redirects, never log tokens) and require both `private == False` and `str(repo["owner"]["id"]) == owner_oauth.provider_user_id` (`403` otherwise). Distinguish GitHub `403` rate limits from ownership denials.
- **Check at both attach time and job launch:** Inject the verifier into `POST /projects` and `PATCH /projects/{id}` (when `github_repo_url` is set or changed) so bad repos get caught right away while keeping existing offline project tests green via dependency override. Re-run the exact same check inside `POST /generate` and `POST /sections/{id}/regenerate` so transfers or making a repo private later can't slip through.
- **No silent overwrites on `/generate`:** If a project already has documents, `POST /projects/{id}/generate` returns **`409 Conflict`**. Updating existing docs goes through `POST /sections/{id}/regenerate` (which writes a `pending_updates` row) or GitHub webhooks in Part 3.
- **Single-flight jobs & crash recovery:** Add `reserved_tokens`, `settled_at`, and a partial unique index `uq_generation_jobs_one_active_full_gen` on `generation_jobs (project_id) WHERE job_type = 'full_gen' AND status IN ('queued', 'running')`. Concurrent triggers yield `[202, 409]` at the DB level. Add a stale-job reconciler that marks crashed/orphaned jobs `'failed'` and refunds their hold.
- **Upfront token hold & ledger:** Bump `initial_token_balance` to **`50,000`** with `FULL_GEN_MAX_TOKEN_CAP = 25,000` and `SECTION_REGEN_MAX_TOKEN_CAP = 4,000` (every new user gets 2 full-repo runs). Lock `users` `FOR UPDATE`, reject with `402` if balance is low, deduct the hold up front, write signed `tokens_delta` entries to `token_usage_logs`, and settle atomically with `WHERE id = :job_id AND settled_at IS NULL` (including Gemini `thoughtsTokenCount`, clamping any overage so `token_balance >= 0` never fails).
- **2-pass commit-pinned generation:** Pin `default_branch` to one `commit_sha` at job start, check blob sizes from the tree before downloading, skip binaries/lockfiles/oversized files, and handle empty-repo `409` / truncated trees. Pass 1 uses Gemini Structured Outputs (`responseMimeType: "application/json"` + `responseSchema`) on the compact repo map; Pass 2 strictly whitelists paths against the pinned tree, wraps source files in untrusted-data delimiters (prompt-injection boundary), runs generated Markdown through `split_markdown_into_sections()` and `sanitize_markdown()`, saves `last_synced_commit_sha`, and calls Part 1's `reindex_project()`.

## Why it's designed this way

- **Numeric GitHub ID instead of username:** Usernames can be renamed or recycled; GitHub's `owner.id` stays fixed forever (same reason `oauth_accounts` stores `provider_user_id`).
- **Owner's GitHub account instead of caller's:** If I attach my verified public repo and invite a collaborator who only signed in with Google, they can still click Generate or Regenerate as an Editor — and if I transfer ownership to them via `POST /transfer-ownership`, the launch check immediately requires the new owner's GitHub account.
- **Rejecting `/generate` when docs already exist:** Regenerating the whole project over hand-edited docs risks wiping someone's work (`N.F.R.9`). Keeping `/generate` for initial creation makes the behavior obvious and predictable.
- **`settled_at IS NULL` stops double-refunds:** If a stale-job reconciler wakes up right as a slow background job finishes, checking `settled_at IS NULL` inside the atomic update ensures the user only ever gets refunded once.
- **50,000 / 25,000 / 4,000 token budgets:** Previously `initial_token_balance` was `10,000`, which was smaller than a `25,000` full-gen hold — every brand-new user would have hit `402` immediately. Bumping the starting balance gives 2 full runs out of the box.

## Other options considered

- **Only letting the Owner run `/generate`:** Simpler ownership rule, but gets in the way when Editors help maintain a shared project's docs.
- **Dumping the whole repo in one Gemini prompt:** Blows token budgets on medium repos and breaks down completely once a repo has lockfiles or generated assets.
- **Skip existing slugs on re-run instead of `409`:** Sounds convenient, but half-regenerated docs across mixed commits get confusing fast.

## Trade-offs

- **Only public repos owned by the project owner** are supported in this slice (no GitHub App or org repos yet), which keeps permissions minimal and avoids storing broad repo-write scopes.
- **FastAPI `BackgroundTasks` isn't durable across restarts**, so a server crash leaves a `'running'` row until the stale-job reconciler marks it `'failed'` and refunds the hold.
- **Two-pass generation costs one extra small LLM call (Pass 1)**, which easily pays for itself by avoiding unnecessary blob downloads and oversized Pass 2 prompts.
