# GitHub Onboarding and Documentation Generation

When someone pastes a GitHub repository URL into Chronodoc, the app doesn't just save the URL and leave them with an empty workspace. It checks whether GitHub is linked, inspects the repo tree for existing Markdown docs at zero token cost, and either generates fresh docs automatically or lets the user pick between AI generation and importing what's already there.

Related ADR: [0007-GitHub-repo-generation-and-token-ledger.md](../ADR/0007-GitHub-repo-generation-and-token-ledger.md). Learning notes: [07-token-holds-single-flight-and-repo-generation.md](../Learnings/database/07-token-holds-single-flight-and-repo-generation.md).

## Ownership verification

Repo verification always checks against the **project's current owner** (not whichever editor clicked Generate), using `oauth_accounts` joined to `project_collaborators (role='owner')`.

- Calls `GET https://api.github.com/repos/{owner}/{repo}` directly with redirects disabled.
- Requires `private == False` and numeric `owner.id == oauth.provider_user_id` (usernames can be renamed; numeric IDs stay fixed).
- Returns `400` if the owner hasn't linked GitHub, `403` for private/foreign repos, and `429` if GitHub rate-limits the token (never leaks the token in errors or logs).
- Re-runs both when attaching the repo (`POST /projects`, `PATCH /projects/{id}`, `POST /projects/inspect-repo`) and right when launching generation or GitHub import.

## Link-first, inspect-then-generate/import flow

```mermaid
flowchart TD
    A["User submits GitHub URL\n(New Project or empty Project Settings)"] --> B{"Valid URL format?"}
    B -->|"No"| B1["Inline error\n(no redirect)"]
    B -->|"Yes"| C{"GitHub linked?"}
    C -->|"No"| D["LinkGitHubModal\nSave intent in sessionStorage (15m TTL)"]
    D --> E["GET /auth/github/link?next=..."]
    E --> F["Return with ?linked=github\nSingle-shot consume + resume"]
    C -->|"Yes"| G["POST /projects/inspect-repo\n(tree metadata only, 0 tokens)"]
    F --> G
    G --> H{"Existing Markdown docs\nfound in repo?"}
    H -->|"No"| I["Create/attach project +\nPOST /generate (202) -> /jobs"]
    H -->|"Yes"| J["RepoDocsConfirmStep\nShow file list + auto-ticked checkbox:\nGenerate documentation with AI"]
    J -->|"Checked (default)"| I
    J -->|"Unchecked"| K["Create/attach project +\nPOST /documents/import-from-github\n-> /docs (0 tokens)"]
```

- **Tab-scoped continuation (`githubLinkIntent.ts`):** When a Google-only user enters a GitHub URL, their form data (`create_with_repo`, `attach_repo`, or `generate_only`) is stored in `sessionStorage` with `userId` and a 15-minute TTL. On return with `?linked=github`, the intent is consumed atomically (deleting it immediately so React 19 `StrictMode` double-effects never double-create projects) and cleared on logout.
- **Dedicated doc scanner (`fetch_repo_doc_tree`):** Reads the recursive git tree once (no blob downloads, 0 tokens) and matches `.md`/`.markdown` files up to 2 MB (max 20 files, prioritizing `README.md` and `docs/`). It ignores `node_modules`, `.github`, `.venv`, `dist`, `build`, `LICENSE.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, etc. Code-gen's own file filter keeps ignoring `docs/` so AI docs aren't generated from old docs.
- **Zero-token GitHub import (`POST /projects/{id}/documents/import-from-github`):** Only allowed on empty projects (`FOR UPDATE` lock + `409` if docs exist). Downloads matched blobs, derives unique path-based slugs (`README.md` -> `readme`, `backend/README.md` -> `backend-readme`), sanitizes Markdown, stamps `commit_sha` on revisions, sets `last_synced_commit_sha`, schedules background RAG indexing, and spends 0 LLM tokens.
- **Partial-failure recovery:** If `POST /projects` returns `201` but `POST /generate` fails (`402` low tokens / `502` upstream), the project stays intact and the UI offers **Retry generation**, **Import existing repo docs** (when docs were found), and **Open project**.

## 2-pass commit-pinned full-repo generation

`POST /projects/{id}/generate` returns `409` if the project already has documents or an active `full_gen` job (enforced by partial unique index `uq_generation_jobs_one_active_full_gen`). Otherwise it locks `users`, holds `FULL_GEN_MAX_TOKEN_CAP` (`25,000` by default; `402` if balance is low), creates a `generation_jobs` row (`queued`), and returns `202 Accepted` with `Location: /projects/{id}/jobs/{job_id}`.

```mermaid
flowchart TB
    A["POST /generate (202)"] --> B["Re-verify owner + pin default_branch\nto one commit_sha"]
    B --> C["Pass 1: Compact repo file map\n-> Gemini JSON plan (Structured Output)"]
    C --> D["Whitelist paths against pinned tree\n& dedupe slugs (max 8 docs, 8 files/doc)"]
    D --> E["Pass 2: Fetch whitelisted blobs\nwrapped in UNTRUSTED delimiters\n-> Generate Markdown per doc"]
    E --> F["Split sections + sanitize_markdown\nSave docs/revisions + last_synced_commit_sha"]
    F --> G["Trigger background reindex_project()"]
    G --> H["Settle actual tokens + refund unused hold\n(WHERE settled_at IS NULL)"]
```

- **Prompt-injection boundary:** Repo maps and file contents are wrapped in explicit `<UNTRUSTED_REPO_MAP>` / `<UNTRUSTED_REPO_FILES>` delimiters with system instructions forbidding obedience to repo text or raw HTML/script output.
- **Single-section refresh (`POST /sections/{id}/regenerate`):** Holds `SECTION_REGEN_MAX_TOKEN_CAP` (`4,000`), pulls up to 3 related sibling sections via hybrid search plus up to 3 repo files, saves the sanitized result as a `pending_updates` row, and settles/refunds immediately.
- **Token math safety:** `settle_job_tokens()` checks `WHERE id = :job_id AND settled_at IS NULL` so a slow job and a stale-job reconciler can never double-refund, and clamps overages so `token_balance >= 0` never fails.

## Frontend

- `ProjectsPage` and `ProjectSettingsPage` share `LinkGitHubModal` and `RepoDocsConfirmStep` (with **Generate documentation with AI** checked by default whenever repo docs are detected).
- `GenerateDocsButton` handles `generate_only` linking for owners (e.g. after ownership transfer) and shows an owner-action error to editors.
- `/projects/:id/jobs` polls active (`queued` / `running`) jobs every `1500 ms`, stops automatically on terminal states, and invalidates `documents`, `me`, and `usage` queries when a job finishes.
