# ADR-0005: Documents, Markdown Import, and Versioning

## Context

Now that projects, roles, and auth are working, I built the next slice from [ADR-0004](./0004-API-design.md): documents CRUD, Markdown import, section editing, revision history, and the pending auto-updates review queue.

This covers `F.R.1`, `F.R.2`, `F.R.6`, `F.R.10`, `F.R.11`, `N.F.R.4`, `N.F.R.7`, and `N.F.R.9` in [requirements.md](../requirements.md). Before locking in the code, a few product and technical choices came up around upload sizes, multi-file errors, sanitizing Markdown without wrecking code examples, handling edit conflicts, and keeping history storage bounded.

## Decision

- **Markdown import limits:** Only accept `.md` and `.markdown` files up to **2 MB per file** (`MAX_IMPORT_FILE_BYTES`), read in 64 KB chunks up to `max_bytes + 1` bytes. Multi-file imports are **all-or-nothing** — if any file fails validation or collides on slug, roll back the whole batch.
- **Section splitting & sanitization:** Parse Markdown with `markdown-it-py` (`commonmark` + `table`) and split sections using top-level `heading_open` `token.map` line ranges (spaced `100, 200, 300...`). Keep fenced/indented code and inline backtick spans untouched, strip dangerous paired tags and bad URLs (including nested parens like `data:text/html,<script>alert(4)</script>`), and run `nh3.clean()` only on HTML blocks and matched HTML tags.
- **Edit conflicts:** Use an optimistic version number check (`doc_sections.version`). Editing content requires `expected_version`, and approving a `pending_updates` row requires `version == base_version` and `sync_mode != 'manual'` unless `?force=true` is passed. Mismatches return `409 Conflict` with the latest version and content.
- **History cap:** Keep the **last 15 revisions per section** in `section_revisions` (revert-forward on restore). Trim in the same transaction on every insert using a monotonic `clock_timestamp()` value and `(created_at DESC, id DESC)` ordering.

## Why it's designed this way

### Upload size and all-or-nothing imports
- **2 MB per file** is plenty for real documentation while keeping memory and parsing time predictable on a small server. Streaming in chunks up to `max_bytes + 1` lets me reject huge uploads right away with `413 Content Too Large` instead of loading the entire file into RAM first.
- I went with **all-or-nothing** on multi-file uploads because partial imports are messy to clean up. Returning `400`/`409`/`413`/`415` and rolling back the single DB transaction means the user never ends up wondering which half of a folder made it in.
- Filenames get stripped across both `/` and `\` so path-traversal names like `../../guide.md` become a clean lowercase kebab-case slug (`guide`). Empty files, null bytes, and non-UTF-8 files get rejected with `400`.

### Selective `nh3` instead of cleaning raw Markdown
- Running `nh3.clean()` directly on raw Markdown breaks normal docs right away: `> quote` becomes `&gt; quote`, `a < b and c > d` gets escaped, and `<script>` examples inside fenced HTML blocks get wiped out.
- `markdown-it-py` gives exact line ranges (`token.map`), so I can leave code blocks and inline code alone and avoid splitting on `# comment` inside a Python fence or headings inside blockquotes.
- `markdown-it-py` doesn't parse `javascript:` or `data:` URLs as `link_open` tokens (it leaves them as raw text), and a simple regex like `[^)]*` stops early at `alert(4)` inside `data:text/html,<script>alert(4)</script>`. Walking parens with a depth counter removes the whole bad destination cleanly while keeping the link label.
- Paired dangerous tags (`script`, `style`, `svg`, `iframe`, `object`, `embed`, `math`) get dropped with their inner body so payloads don't turn into leftover text.

### Optimistic version locking (vs. Google Docs OT)
- Every section edit runs one atomic `UPDATE ... WHERE id = :id AND project_id = :pid AND version = :expected_version`. If another editor saved first, 0 rows update and the API returns `409` with the latest content so nobody silently wipes someone else's work.
- The same check guards `pending_updates` approvals by locking the pending row (`FOR UPDATE`) and checking `version == base_version` and `sync_mode != 'manual'`.
- For Chronodoc, users edit whole sections and approve LLM diffs — they aren't co-typing in the same sentence character by character. A 4-byte `version` integer on plain REST requests avoids WebSockets, OT servers, and Redis completely.

### Last 15 revisions instead of a 1-hour expiry
- Dropping revisions after 1 hour would break `N.F.R.9` (if someone approves a bad auto-update at night and spots it the next morning, their undo snapshot would already be gone) and would need a cleanup cron job.
- Capping at **15 snapshots per section** gives a hard storage ceiling forever with no background job, and plain Markdown compresses well in Postgres anyway.
- One Postgres gotcha I hit while testing: `now()` stays frozen for the entire transaction, so 20 inserts inside one transaction all got the exact same `created_at`. Using `GREATEST(clock_timestamp(), MAX(created_at) + interval '1 microsecond')` plus `ORDER BY created_at DESC, id DESC LIMIT 15` keeps the newest 15 deterministically even in same-millisecond bursts.
- Restoring an older revision is **revert-forward**: it bumps `version` and appends a new `manual` revision instead of deleting newer history.

### Savepoints and cross-project isolation
- In Postgres, hitting a unique violation (`23505` on duplicate `(project_id, slug)`) aborts the current transaction until you roll back. Wrapping slug inserts/updates in `async with db.begin_nested():` rolls back only that savepoint so we can map it to `409 Conflict` cleanly without breaking the session.
- All document, section, revision, and pending-update queries filter by `project_id`, so guessing another project's UUID returns `404` instead of leaking whether it exists (`N.F.R.4`).
- Section `position` values start at `100, 200, 300...` and only rebalance cleanly back to 100-step gaps when an insert/move actually collides with an existing position.

## Other options considered

- **5 MB or 1 MB upload cap:** 1 MB felt a bit tight for longer generated specs; 5 MB increases parsing and payload overhead unnecessarily. 2 MB is a good middle ground.
- **Per-file partial results on multi-file import:** Lets valid files through when one fails, but complicates the response shape and leaves half-imported state for users to fix.
- **1-hour revision TTL + cron job:** Adds a scheduled job and loses undo history way too soon.
- **Running `nh3.clean()` on the whole Markdown string:** Mangles blockquotes, `<`/`>` comparisons, and fenced code examples.
- **Operational Transformation / CRDTs over WebSockets:** Great for live multiplayer cursors, overkill for section-based doc editing and LLM diff review.

## Trade-offs

- **All-or-nothing import** means one bad file in a batch rejects the whole upload, but the database stays clean and predictable.
- **Capping at 15 revisions** means very old edits beyond the last 15 fall off, which is a fair trade for bounded storage without a separate archive table.
- **Selective regex + token-range sanitization** is slightly more code than one `nh3.clean()` call, but it's the only way to keep Markdown readable while stripping XSS vectors. Frontend rendering will still sanitize output before displaying it (`N.F.R.7`).
- **Optimistic locking** makes a user refresh/merge if two people hit Save on the exact same section at once, which is fine for technical docs.
