# Documents, Markdown Import, Versioning, and Pending Updates

This is the core reading and editing workspace. Documents are split into ordered sections (`doc_sections`), every section keeps its own `sync_mode` (`auto` or `manual`) and `version` integer, edits never overwrite each other silently, and automated updates go through a review queue before touching live text.

Related ADR: [0005-Documents-import-and-versioning.md](../ADR/0005-Documents-import-and-versioning.md). Learning notes: [04-safe-markdown-import-and-sanitization.md](../Learnings/auth-and-security/04-safe-markdown-import-and-sanitization.md) and [06-revision-caps-and-version-locking.md](../Learnings/database/06-revision-caps-and-version-locking.md).

## Markdown import & sanitization

- **Upload validation:** `POST /projects/{id}/documents/import` accepts one or more `.md` / `.markdown` files (`multipart/form-data`, field name `files`), streaming in 64 KB chunks up to `2 MB + 1` byte per file so oversized files fail fast with `413 Content Too Large`. Bad extensions return `415`; empty, null-byte, or non-UTF-8 files return `400`; slug collisions return `409`.
- **All-or-nothing batches:** Every file in a multi-file upload runs inside one DB transaction. If one file fails, the whole batch rolls back so the project never ends up half-imported.
- **Section splitting:** `markdown-it-py` splits on top-level `heading_open` `token.map` ranges (`position` spaced `100, 200, 300...` and rebalanced only when needed), so `# comments` inside code blocks and headings inside blockquotes don't split sections.
- **Two-layer XSS defense (`N.F.R.7`):**
  1. **Backend (`backend/app/documents/markdown.py`):** Leaves fenced/indented code and inline backticks alone, strips dangerous paired tags (`script`, `style`, `svg`, `iframe`, `object`, `embed`, `math`) and unsafe URL schemes (`javascript:`, `data:` including nested parens), and runs `nh3.clean()` selectively on HTML blocks and tags.
  2. **Frontend (`SafeMarkdown.tsx`):** Renders through `react-markdown` + `remark-gfm` + `rehype-sanitize` (default GitHub schema, no `rehype-raw`, no `dangerouslySetInnerHTML`).

## Optimistic concurrency (`409`) on section edits

Instead of WebSockets and CRDTs, content edits send `expected_version`. The backend executes one conditional update (`WHERE id = :id AND project_id = :pid AND version = :expected_version`). If someone else saved first, the API returns `409` with `{message, current_version, current_content}`.

```mermaid
sequenceDiagram
    participant E1 as Editor A
    participant BE as FastAPI + Postgres
    participant E2 as Editor B

    E1->>BE: GET /documents/{doc} (sees section v2)
    E2->>BE: GET /documents/{doc} (sees section v2)
    E2->>BE: PATCH /sections/{id} (expected_version=2)
    BE-->>E2: 200 OK (section is now v3)
    E1->>BE: PATCH /sections/{id} (expected_version=2, draft)
    BE-->>E1: 409 Conflict (current_version=3, current_content)
    Note over E1: Conflict modal preserves Editor A's draft
    E1->>E1: Either load server v3 or retry with expected_version=3
```

Toggling `sync_mode` (`auto` <-> `manual`) or reordering `position` doesn't modify `content`, so it doesn't require `expected_version`.

## Revision history (last 15 per section)

Every import, manual save, restore, or approved auto-update appends a row to `section_revisions` with `source` (`import`, `manual`, `auto`), `author_id`, and optional `commit_sha`.

- Inserts use `GREATEST(clock_timestamp(), MAX(created_at) + interval '1 microsecond')` so even same-transaction bursts order deterministically (Postgres `now()` stays frozen inside a transaction).
- Each insert trims the section down to the newest **15 revisions** in the same transaction — bounded storage forever with no cleanup job.
- Restoring an older revision is **revert-forward**: it bumps `version` and appends a new `manual` revision rather than deleting newer snapshots.

## Pending updates review queue

Automated updates (from single-section regeneration or GitHub webhooks) never overwrite `doc_sections` directly. They write a `pending_updates` row with `base_version`, `proposed_content`, `commit_sha`, and `status = 'pending'`.

```mermaid
flowchart TB
    P["Pending update\n(base_version, proposed_content)"] --> C{"Reviewer action"}
    C -->|"Reject"| R["Mark status='rejected'\nrecord reviewed_by/reviewed_at"]
    C -->|"Approve"| L["Lock pending row FOR UPDATE\ncheck status='pending'"]
    L --> V{"section.version == base_version\nAND sync_mode == 'auto'?"}
    V -->|"Yes (or ?force=true)"| A["Update content, bump version,\nappend 'auto' revision,\nmark 'approved', reindex"]
    V -->|"No"| W["409 Conflict with current_content\nUI offers Force approve"]
```

## Frontend

- `/projects/:id/docs/:docId` pairs a collapsible doc rail (create, rename, delete, multi-file `.md` importer) with ordered section cards showing `Auto-synced` / `Manual` dots, `vN` tabular version badges, inline Markdown editor with Write/Preview tabs, move up/down buttons, `409` draft-preserving conflict modal, `#section-<id>` deep-link scroll/highlight, and the `RevisionHistoryDrawer` with `diffLines` preview and one-click restore.
- `/projects/:id/updates` shows status filter tabs (`pending`, `approved`, `rejected`, `superseded`, `all`), unified `diffLines` diffs, version-drift warnings when `base_version !== current_version`, and Approve / Reject / Force approve controls (hidden for viewers).
