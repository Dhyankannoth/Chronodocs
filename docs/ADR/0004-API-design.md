# ADR-0004: API Design

## Context

Now that the DB schema ([ADR-0003](./0003-Database-schema.md)) and auth routes are in place, I mapped out the rest of the REST API so every endpoint lines up with [requirements.md](../requirements.md) before I build them.

All endpoints live on the FastAPI server (`http://localhost:8000`). Unless noted otherwise, every route needs a valid `chronodoc_session` cookie (`Depends(get_current_user)`).

## Health and auth (already built)

| Method | Path | Access | What it does |
| --- | --- | --- | --- |
| `GET` | `/health` | Public | Returns `{"status": "ok"}` |
| `GET` | `/auth/{provider}/login` | Public | Starts GitHub or Google OAuth2 + PKCE redirect |
| `GET` | `/auth/{provider}/link` | Logged in | Connects a second provider from settings (explicit linking only) |
| `GET` | `/auth/{provider}/callback` | Public | Checks encrypted state cookie, swaps code, sets `HttpOnly` session cookie (or `409` if email already belongs to another provider) |
| `GET` | `/auth/me` | Logged in | Returns profile, `token_balance`, and `linked_providers` (never returns OAuth tokens) |
| `POST` | `/auth/logout` | Public / Logged in | Deletes the session row in Postgres and clears the cookie (`204`) |

## Projects and collaborators (already built)

Covers `F.R.5`, `F.R.8`, `F.R.9`, `N.F.R.4`, `N.F.R.8`, `N.F.R.12`.

| Method | Path | Role | What it does |
| --- | --- | --- | --- |
| `GET` | `/projects` | Logged in | Lists the user's active projects (max 2) and their role in each |
| `POST` | `/projects` | Logged in | Creates a project (`github_repo_url` is optional for Markdown imports). Locks `users` with `FOR UPDATE`, checks `COUNT(*) < 2` in `project_collaborators`, and adds the caller as `owner`. Returns `409` if already at 2. |
| `GET` | `/projects/{project_id}` | Viewer+ | Project details, default branch, last synced SHA, collaborator count |
| `PATCH` | `/projects/{project_id}` | Owner | Updates `name`, `github_repo_url`, or `default_branch` |
| `DELETE` | `/projects/{project_id}` | Owner | Locks `users` with `FOR UPDATE`, checks `COUNT(*) < 2` in `project_deletions` for the current UTC month, backfills any missing `project_name_snapshot` on `token_usage_logs`, inserts the deletion row, and hard-deletes the project (`CASCADE` docs/chunks; `SET NULL` on `token_usage_logs`). Returns `429` if the monthly limit is hit. |
| `GET` | `/projects/{project_id}/collaborators` | Viewer+ | Lists members and their roles |
| `PATCH` | `/projects/{project_id}/collaborators/{user_id}` | Owner | Switches a member between `editor` and `viewer` (can't change `owner` here) |
| `DELETE` | `/projects/{project_id}/collaborators/{user_id}` | Owner (or self if not owner) | Removes a collaborator or lets a non-owner member leave. If the `owner` tries to leave, returns `400` prompting them to either delete the project or transfer ownership to another member first. |
| `POST` | `/projects/{project_id}/transfer-ownership` | Owner | Hands `owner` over to an existing project member (`new_owner_id`) and demotes the previous owner to `editor` so they can stay or leave cleanly. |

## Invite codes

Covers `F.R.7`, `N.F.R.5`, `N.F.R.12`.

| Method | Path | Role | What it does |
| --- | --- | --- | --- |
| `GET` | `/projects/{project_id}/invites` | Owner | Lists active, expired, and revoked invites (never returns the raw code) |
| `POST` | `/projects/{project_id}/invites` | Owner | Creates a 10-char code (`editor` or `viewer` only), stores the `HMAC-SHA256` hash using the `.env` secret, optional lowercased `invited_email`, `max_uses`, and `expires_at` (default 48h). Returns the raw code only once. |
| `DELETE` | `/projects/{project_id}/invites/{invite_id}` | Owner | Revokes an invite by setting `revoked_at = now()` |
| `POST` | `/invites/redeem` | Logged in | Rate-limited. Hashes the submitted code, checks expiry, revoke status, `uses_count < max_uses`, and optional `invited_email`. Locks `users` `FOR UPDATE` (`COUNT(*) < 2`), inserts into `invite_redemptions` and `project_collaborators`, and bumps `uses_count`. |

## Documents, sections, and history

Covers `F.R.1`, `F.R.2`, `F.R.10`, `F.R.11`, `N.F.R.7`, `N.F.R.9`.

| Method | Path | Role | What it does |
| --- | --- | --- | --- |
| `GET` | `/projects/{project_id}/documents` | Viewer+ | Lists docs (`id`, `title`, `slug`, `created_at`) |
| `POST` | `/projects/{project_id}/documents` | Editor+ | Creates an empty document (`UNIQUE (project_id, slug)`) |
| `POST` | `/projects/{project_id}/documents/import` | Editor+ | Uploads Markdown file(s) via `multipart/form-data`. Checks file extension (`.md`/`.markdown`) and size limit in FastAPI, splits headings into `doc_sections`, and writes `section_revisions` (`source='import'`). |
| `GET` | `/projects/{project_id}/documents/{doc_id}` | Viewer+ | Returns doc info and ordered `doc_sections` (`ORDER BY position`) |
| `PATCH` | `/projects/{project_id}/documents/{doc_id}` | Editor+ | Renames `title` or `slug` |
| `DELETE` | `/projects/{project_id}/documents/{doc_id}` | Editor+ | Deletes a doc and cascades its sections, chunks, revisions, and pending updates |
| `POST` | `/projects/{project_id}/documents/{doc_id}/sections` | Editor+ | Inserts a new section at a given `position` |
| `PATCH` | `/projects/{project_id}/sections/{section_id}` | Editor+ | Edits `heading`, `content`, `position`, or `sync_mode` (`auto`/`manual`). Expects `expected_version` when changing `content`; bumps `version`, logs `section_revisions` (`source='manual'`), and re-embeds that section. |
| `DELETE` | `/projects/{project_id}/sections/{section_id}` | Editor+ | Deletes a section |
| `GET` | `/projects/{project_id}/sections/{section_id}/revisions` | Viewer+ | Lists past snapshots for that section |
| `POST` | `/projects/{project_id}/sections/{section_id}/revisions/{revision_id}/restore` | Editor+ | Restores an older snapshot by saving a new revision and bumping `version` |

## Pending auto-updates

Covers `F.R.6`, `N.F.R.9`.

| Method | Path | Role | What it does |
| --- | --- | --- | --- |
| `GET` | `/projects/{project_id}/pending-updates` | Viewer+ | Lists suggested updates (defaults to `?status=pending`) with the current section text so the UI can show a diff |
| `POST` | `/projects/{project_id}/pending-updates/{update_id}/approve` | Editor+ | Copies `proposed_content` into `doc_sections` only if `version == base_version` (otherwise returns `409` with the current content so the UI can warn before overwriting). Pass `?force=true` to overwrite anyway. Bumps `version`, saves `section_revisions` (`source='auto'`), marks `'approved'`, records `reviewed_by`/`reviewed_at`, and re-embeds the section. |
| `POST` | `/projects/{project_id}/pending-updates/{update_id}/reject` | Editor+ | Marks `'rejected'` and records `reviewed_by`/`reviewed_at` |

## Doc generation, jobs, and search

Covers `F.R.3`, `N.F.R.1`, `N.F.R.3`, `N.F.R.11`.

| Method | Path | Role | What it does |
| --- | --- | --- | --- |
| `POST` | `/projects/{project_id}/generate` | Editor+ | Kicks off full-repo doc generation in a FastAPI background task. Subtracts the per-request max token cap up front (`402` if balance is too low), creates a `generation_jobs` row (`queued`), and returns `202` with `job_id`. Refunds unused tokens when the job finishes. |
| `POST` | `/projects/{project_id}/sections/{section_id}/regenerate` | Editor+ | Runs a smaller LLM update for one section (`N.F.R.1`). Reserves tokens up front and saves the output in `pending_updates`. |
| `GET` | `/projects/{project_id}/jobs` | Viewer+ | Lists recent `generation_jobs` for the project |
| `GET` | `/projects/{project_id}/jobs/{job_id}` | Viewer+ | Poll job `status`, `progress_pct`, and `error_message` |
| `GET` | `/projects/{project_id}/search?q=...` | Viewer+ | Embeds `q` with `Qwen3-Embedding-0.6B` and runs a `pgvector` cosine search filtered by `project_id` |

## GitHub webhooks

Covers `F.R.6`, `N.F.R.3`, `N.F.R.10`.

| Method | Path | Auth | What it does |
| --- | --- | --- | --- |
| `POST` | `/webhooks/github/{project_id}` | `X-Hub-Signature-256` | Decrypts the project's webhook secret and checks the HMAC signature before writing anything to Postgres. Ignores non-`main` pushes. Upserts `(project_id, delivery_id)`: skips `'processing'` and `'processed'` (`200`), re-queues new or `'failed'` deliveries (`202`). Charges the project's `owner` (skips cleanly if they're out of tokens). |
| `POST` | `/projects/{project_id}/webhook-secret` | Owner | Generates or rotates the project's encrypted webhook secret and returns the raw value once so it can be pasted into GitHub |

## Token usage dashboard

Covers `F.R.4`, `N.F.R.8`, `N.F.R.12`.

| Method | Path | Role | What it does |
| --- | --- | --- | --- |
| `GET` | `/usage/summary` | Logged in | Returns `token_balance`, total spent, and totals grouped by project (using `project_name_snapshot` when a project was deleted) and by `action` |
| `GET` | `/usage/logs` | Logged in | Paginated `token_usage_logs` (`?project_id=&limit=&offset=`) |

## Shared rules

- One FastAPI dependency (`require_project_role("viewer" | "editor" | "owner")`) checks `project_collaborators` on every `/projects/{project_id}/...` route (`N.F.R.4`). Non-members get `404` and members without the right role get `403`.
- Status codes stay boring and consistent: `400` bad input/state, `401` not logged in, `402` not enough tokens, `403` wrong role, `404` not found, `409` limit hit / version mismatch / email clash, `429` rate limit or 2/month deletion cap, `502` GitHub or LLM API down.
- Background jobs just use FastAPI `BackgroundTasks` plus the `generation_jobs` table in Postgres. No Redis or Celery needed right now.
- All rendered Markdown (imported, generated, or edited) gets sanitized on the frontend before rendering (`N.F.R.7`).
