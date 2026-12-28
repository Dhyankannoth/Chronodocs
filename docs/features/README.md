# Features

This folder documents what is currently built in Chronodoc — both backend and frontend — written as quick reference notes alongside the decisions in [ADR/](../ADR/) and the original list in [requirements.md](../requirements.md).

## What's built right now

| Feature | Covers | Main APIs | Doc |
| --- | --- | --- | --- |
| Auth & explicit account linking | `N.F.R.6`, `N.F.R.12` | `/auth/{provider}/login`, `/link`, `/callback`, `/me`, `/logout` | [01-authentication-and-account-linking.md](./01-authentication-and-account-linking.md) |
| Projects, roles, and limits | `F.R.5`, `F.R.8`, `F.R.9`, `N.F.R.4`, `N.F.R.8` | `/projects`, `/collaborators`, `/transfer-ownership` | [02-projects-roles-and-limits.md](./02-projects-roles-and-limits.md) |
| Documents, import, versioning & pending updates | `F.R.1`, `F.R.2`, `F.R.6`, `F.R.10`, `F.R.11`, `N.F.R.7`, `N.F.R.9` | `/documents`, `/documents/import`, `/sections`, `/revisions`, `/pending-updates` | [03-documents-import-and-versioning.md](./03-documents-import-and-versioning.md) |
| GitHub onboarding & doc generation | `F.R.3`, `N.F.R.1`, `N.F.R.3`, `N.F.R.11` | `/projects/inspect-repo`, `/documents/import-from-github`, `/generate`, `/jobs`, `/sections/{id}/regenerate` | [04-github-onboarding-and-doc-generation.md](./04-github-onboarding-and-doc-generation.md) |
| RAG indexing & hybrid search | `F.R.6`, `N.F.R.1`, `N.F.R.2`, `N.F.R.3` | `/projects/{id}/search`, `/projects/{id}/reindex` | [05-hybrid-search-and-rag-indexing.md](./05-hybrid-search-and-rag-indexing.md) |
| GitHub webhooks & diff sync | `F.R.6`, `N.F.R.3`, `N.F.R.6`, `N.F.R.9`, `N.F.R.10` | `/projects/{id}/webhook-secret`, `/webhooks/github/{id}` | [06-github-webhooks-and-diff-sync.md](./06-github-webhooks-and-diff-sync.md) |
| Token usage dashboard | `F.R.4`, `N.F.R.2`, `N.F.R.8` | `/usage/summary`, `/usage/activity` | [07-token-usage-dashboard.md](./07-token-usage-dashboard.md) |
| Frontend workspace | `F.R.1`–`F.R.6`, `F.R.10`, `F.R.11`, `N.F.R.7`, `N.F.R.12` | React 19 + Tailwind v4 SPA (`frontend/`) | [08-frontend-workspace.md](./08-frontend-workspace.md) |

## Not built yet

A few things from [requirements.md](../requirements.md) and [ADR-0004](../ADR/0004-API-design.md) are still on the backlog:

- **Invite codes (`F.R.7`, `N.F.R.5`):** The `invite_codes` and `invite_redemptions` tables exist in Postgres, but `/projects/{id}/invites` and `/invites/redeem` routes aren't written yet.
- **Webhook delivery log UI:** Deliveries are recorded in `github_webhook_events`, but there's no read endpoint or UI table for browsing past deliveries yet.
- **Periodic stale-job sweep:** `reconcile_stale_jobs()` is implemented and tested in `backend/app/usage/service.py`, though it still needs to be wired into FastAPI's startup lifespan loop.
