# Projects, Roles, and Limits

Projects are the top-level boundary in Chronodoc. Every document, section, search query, job, pending update, and webhook belongs to one project, and access checks happen on the backend for every request via `require_project_role("viewer" | "editor" | "owner")`.

Related ADR: [0004-API-design.md](../ADR/0004-API-design.md). Learning notes: [05-project-limits-ownership-and-locking.md](../Learnings/database/05-project-limits-ownership-and-locking.md).

## Role permissions

Non-members always get `404` (so nobody can tell whether a project UUID exists), and members without enough privilege get `403`.

| Action | Viewer | Editor | Owner |
| --- | :---: | :---: | :---: |
| Read project, docs, sections, revisions, jobs, pending updates | Yes | Yes | Yes |
| Hybrid search (`GET /search`) | Yes | Yes | Yes |
| Create/rename/delete docs, import Markdown, edit/reorder/delete sections | No | Yes | Yes |
| Restore revisions, approve/reject pending updates, trigger `/reindex` | No | Yes | Yes |
| Trigger `/generate`, `/sections/{id}/regenerate`, `/import-from-github` | No | Yes | Yes |
| Leave project (`DELETE /collaborators/{self}`) | Yes | Yes | No (must transfer or delete) |
| Edit project name/branch/repo URL (repo locked once docs exist) | No | No | Yes |
| Change collaborator roles (`editor` / `viewer`), remove members | No | No | Yes |
| Transfer ownership, rotate webhook secret, delete project | No | No | Yes |

## Atomic quotas and deletion caps

Both limits are checked on the server after locking the user row (`SELECT id FROM users WHERE id = :uid FOR UPDATE`) so parallel requests from the same user line up instead of bypassing the cap.

```mermaid
flowchart LR
    A["POST /projects\nor DELETE /projects/{id}"] --> B["Lock users row\nFOR UPDATE"]
    B --> C{"Action?"}
    C -->|"Create"| D["COUNT project_collaborators\nfor user"]
    D -->|"< 2"| E["Insert project +\nowner collaborator row (201)"]
    D -->|">= 2"| F["409 Conflict"]
    C -->|"Delete"| G["COUNT project_deletions\nin current UTC month"]
    G -->|"< 2"| H["Backfill project_name_snapshot,\nlog deletion, hard delete (204)"]
    G -->|">= 2"| I["429 Too Many Requests"]
```

- **Max 2 active projects (`F.R.8`):** Counts rows in `project_collaborators` (includes projects the user joined, not just ones they own).
- **Max 2 deletions per UTC month (`F.R.9`):** Counts rows in `project_deletions` where `deleted_at >= date_trunc('month', now())`, so it resets automatically at the start of every UTC month with no cron job.
- **Preserving spend history on delete:** Before deleting a project, Chronodoc backfills `project_name_snapshot` on any `token_usage_logs` rows for that project. Because `token_usage_logs.project_id` uses `ON DELETE SET NULL`, the project disappears cleanly while past token spending still reconciles and shows up on `/usage` labeled as deleted.
- **Single owner constraint:** A partial unique index on `project_collaborators` enforces at most one `owner` per project. The owner can't leave via `DELETE /collaborators/{self}` (`400`) — they either delete the project or call `POST /transfer-ownership`, which promotes an existing member to `owner` and demotes the previous owner to `editor`.
- **Repo URL lock once docs exist:** In `PATCH /projects/{id}`, changing or attaching `github_repo_url` locks the project row (`FOR UPDATE`) and checks `COUNT(*) FROM documents`. If any document exists, it returns `409 Conflict` so a project doesn't end up mixing unrelated docs with a newly attached repository. Renaming `name` or updating `default_branch` still works.

## Frontend

- `/projects` lists active projects with a `X / 2 active projects` counter, disables **New project** once at 2, and links straight to Docs, Updates, and Settings.
- `/projects/:projectId/settings` shows an editable General form for owners (read-only for editors/viewers), locks the GitHub URL field once docs exist, renders the Collaborators table with role dropdown / remove / transfer-ownership / leave modals, embeds Webhook Settings (owner) and Search Reindex (editor+), and includes a Danger Zone delete confirmation that surfaces `429` limits cleanly.
