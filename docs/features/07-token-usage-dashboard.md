# Token Usage Dashboard

Raw ledger accounting rows like `full_gen_hold (-25,000)` followed by `full_gen_settle (+21,800)` make sense to the database, not to a user trying to see where their tokens went. So I stripped `/usage` down to four calm blocks focused on one thing: how many LLM tokens you have left, which docs/sections/files spent them, and what to do next.

Related learning notes: [02-counters-vs-logs-and-race-conditions.md](../Learnings/database/02-counters-vs-logs-and-race-conditions.md) and [07-token-holds-single-flight-and-repo-generation.md](../Learnings/database/07-token-holds-single-flight-and-repo-generation.md).

## How tracking stays fast

```mermaid
flowchart LR
    subgraph Write["Write path (0 extra DB round-trips)"]
        A["LLM run\n(full_gen / section_regen / webhook_sync)"] --> B["Collect per-doc / per-section /\nper-file tokens in memory"]
        B --> C["Existing settlement tx:\nrefund unused hold + INSERT\ntoken_usage_logs (with details JSONB)"]
    end

    subgraph Read["Read path (indexed Postgres + RQ cache)"]
        D["Navbar pill\nGET /auth/me (PK lookup)"]
        E["GET /usage/summary?days=14|30\n(totals, charts, recommendations)"]
        F["GET /usage/activity\n(settled runs + expandable items)"]
    end

    C -. "Invalidate ['me', 'usage']" .-> D
    C -.-> E
    C -.-> F
```

## Database changes

Migration `a8f3c2d91b4e_add_token_usage_details_and_indexes.py`:

- Added nullable `details` (`JSONB`) on `token_usage_logs` to store `{summary, commit_sha, actual_total_tokens, reserved_tokens, items: [{label, kind, tokens, files}]}` inside the same settlement commit — no extra table or write query needed.
- Added 3 indexes for fast dashboard reads:
  - `ix_token_usage_logs_user_created` on `(user_id, created_at, id)`
  - `ix_token_usage_logs_user_project_created` on `(user_id, project_id, created_at, id)`
  - Partial index `ix_generation_jobs_active_user` on `generation_jobs (triggered_by) WHERE status IN ('queued', 'running') AND settled_at IS NULL`

## Accounting rules

- **In-flight holds don't inflate spend:** `reserved_tokens` comes directly from active unsettled `generation_jobs` for the user. `total_granted` reconciles as `token_balance + reserved_tokens + total_spent`.
- **Clean receipt rows only:** `GET /usage/activity` filters to settled spend events (`full_gen_settle`, `section_regen_settle`, `webhook_sync_settle`) and skips internal `*_hold` rows and 0-token failed refunds.
- **Per-doc / per-file attribution:**
  - `generation/pipeline.py` records Pass 1 (`Repository plan`) and each Pass 2 document with its exact `files_payload` paths and token total.
  - `generation/router.py` records the refreshed `document / section` heading and source files.
  - `webhooks/service.py` records each updated `document / section` and `diff_query.changed_paths`.
- **Deleted projects stay visible:** Falls back to `project_name_snapshot` and marks `is_deleted: true` / `is_project_deleted: true`.
- **Data-driven recommendations:** Generated from actual user state:
  - `low_balance_full_gen` (warning) when `token_balance < FULL_GEN_MAX_TOKEN_CAP`
  - `zero_spend_onboarding` (info) when `total_spent == 0`
  - `high_webhook_share` (tip) when webhook syncs exceed 40% of spend
  - `heavy_single_item` (tip) naming the largest doc/section and file when one item accounts for 35%+ of a run (and >= 500 tokens)

## Routes

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| `GET` | `/usage/summary?days=14` | Logged in | `days` 7..90; returns balance, holds, action/project splits, daily series, recommendations |
| `GET` | `/usage/activity?project_id=&action=&limit=20&offset=0` | Logged in | Paginated settled runs with expandable `items[]` |

## Frontend (`/usage`)

Accessible from the **Usage** link in the sidebar or by clicking the live token balance pill in the top bar. Four blocks, kept intentionally quiet:

1. **Token Budget Bar:** Remaining balance out of granted total, teal used bar (+ amber in-progress hold only when a job is active), and a plain-English runway line (how many full repo runs or section refreshes fit).
2. **Two Diagrams:** Horizontal proportion bar (`Where tokens went` by action and project) and an inline SVG daily bar chart (`14d` / `30d` toggle with `keepPreviousData` so switching doesn't flash a spinner).
3. **Expandable Receipt List:** Filter by project or run type. Clicking any run expands per-doc/per-section cards with percentage share bars and monospace source file chips.
4. **Recommended Next Steps:** Up to 3 concise suggestion cards based on live usage.
