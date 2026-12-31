# ADR-0009: Project Setup, Style Matching, and Doc Quality Checks

## Context

Right now, onboarding a GitHub repo and generating docs in Chronodoc has five architecture gaps that hurt both flexibility and document quality:

1. **All-or-nothing onboarding and `409` lockout:** [RepoDocsConfirmStep.tsx](../../frontend/src/features/auth/RepoDocsConfirmStep.tsx) forces a binary choice: either import existing Markdown files and stop, or ignore them and generate docs from scratch. On top of that, `POST /projects/{id}/generate` in [router.py](../../backend/app/generation/router.py) returns `409 Conflict` whenever a project already has any documents. If a repo already has a good `README.md` and one architecture guide, there is no way to keep those docs and generate only the missing sections.
2. **No user-controlled codebase tracking:** Both `run_full_generation_job` ([pipeline.py](../../backend/app/generation/pipeline.py)) and `run_webhook_sync_job` ([service.py](../../backend/app/webhooks/service.py)) rely on hardcoded ignore lists (`_IGNORED_DIRS`, `_NON_DOC_DIRS`). Users cannot tell Chronodoc which folders or files actually matter for documentation or which pushes should trigger updates later.
3. **Blind Pass 1 planning and mid-file truncation:** `build_repo_map` in [github.py](../../backend/app/generation/github.py) only sends file paths and byte sizes to Pass 1. It never includes `README.md`, manifest files (`package.json`, `pyproject.toml`, `requirements.txt`), or headings from existing docs. Then `_cap_files_payload` in [pipeline.py](../../backend/app/generation/pipeline.py) splits character budgets evenly across files and cuts oversized files right through the middle of functions and route handlers.
4. **Generic prompts with no style guidance:** `_PLAN_SYSTEM_INSTRUCTION` and `_GENERATE_SYSTEM_INSTRUCTION` in [llm.py](../../backend/app/generation/llm.py) are minimal 4-line instructions focused mostly on safety rules. They give no required section outline, no sibling doc awareness, no style target, and no way to match a repo's existing writing style or follow a recognized documentation standard.
5. **Zero post-generation quality checks:** Generated Markdown goes straight into `split_markdown_into_sections` and Postgres without checking for invented file paths, missing code symbols, broken code fences, empty sections, placeholders like `TODO`, or repeated text across docs.

This ADR proposes fixing all five gaps with one cohesive setup flow: a saved `projects.doc_config` configuration, automatic preservation and style learning for existing repo Markdown docs, a user-selected codebase tracker enforced in both generation and webhooks, recognized industry/international standards when no docs exist yet, better planning context and prompts, and a zero-token quality gate with at most one targeted repair pass.

## Architecture

```mermaid
flowchart TB
    A["New project or attach repo"] --> B["POST /projects/inspect-repo\n(0 LLM tokens: code_tree + doc_files + headings)"]
    B --> C["/projects/:id/setup screen\n(read-only existing docs, codebase tracker,\nfocus topics, style selector)"]
    C --> D["POST /projects/:id/setup\nSave projects.doc_config JSONB"]
    D --> E["Auto-import existing repo docs (0 tokens)\nExtract compact style_profile if present"]
    E --> F{"New docs requested?"}
    F -->|"No"| G["Return 200 (0 tokens)\nGo straight to /docs"]
    F -->|"Yes"| H["Additive full_gen job (202)\nFilter tree to tracked_paths"]
    H --> I["Pass 1 (optional GEMINI_PLAN_MODEL):\nanchor files + existing doc outline +\nfocus topics + tracked map"]
    I --> J["Smart file budgeting\n(smallest-first + AST/regex outlines)"]
    J --> K["Pass 2 (temperature 0.2):\nstyle_profile + grounded rules"]
    K --> L["Quality gate (quality.py, 0 tokens)\nPaths, symbols, fences, sections, overlap"]
    L --> M{"Critical failure &\nbudget >= 2000?"}
    M -->|"Yes (max 1 retry)"| N["Targeted repair call"]
    N --> O["Save new docs only\n(never touch imported docs) + reindex"]
    M -->|"No"| O
    D --> P["Future GitHub push webhooks\nFilter diff by tracked_paths +\ninject style_profile"]
```

## Decision

- **Add `projects.doc_config` JSONB column (one Alembic migration):** Store `setup_completed`, `tracked_paths`, `excluded_paths`, `doc_categories`, `custom_instructions`, `style_mode` (`"match_existing"` or `"standard"`), `style_standard` (`"google_dev_docs"`, `"diataxis"`, `"arc42_ieee"`, or `"stripe_reference"`), `custom_style_notes`, and `style_profile` (a compact reusable summary of formatting and tone rules). Existing projects where `doc_config IS NULL` keep working with safe fallback defaults.
- **Keep existing Markdown docs as an automatic baseline, separate from the tracker:** During setup, eligible `.md` and `.markdown` files in the repo are always imported and preserved automatically at zero LLM token cost. The setup screen shows them as a read-only list with extracted headings so the user can see what is already covered. The tracker picker only asks which **codebase folders and files** to document and watch on future pushes.
- **Avoid duplicate docs with an existing doc outline:** Pass 1 receives the titles, slugs, and `##` headings of all imported or existing project docs, plus the user's selected `doc_categories` and `custom_instructions`. It is told not to repeat topics already covered and not to reuse existing slugs. `POST /projects/{id}/generate` gains an additive path (used by setup) that keeps existing documents intact while preserving the single-flight active-job index (`uq_generation_jobs_one_active_full_gen`).
- **Match existing style or pick a recognized standard:**
  - When repo docs exist, default `style_mode` to `"match_existing"`. Build a compact `style_profile` once from up to 3 representative imported docs (capped around 6 KB total) covering voice/person, heading depth, code-block density, formatting habits, and typical section length. Save it in `doc_config.style_profile` so Pass 2 and future webhook updates reuse it without resending full docs.
  - When no repo docs exist, prompt the user to pick one of 4 built-in standards:
    - `google_dev_docs`: Google Developer Docs Style (task-oriented, scannable, direct voice, concrete examples first).
    - `diataxis`: Diataxis Framework (clear separation of tutorials, how-to guides, reference, and explanation).
    - `arc42_ieee`: arc42 / ISO-IEEE 42010 Architecture (context, building blocks, runtime flows, decisions, and constraints).
    - `stripe_reference`: Stripe-Style Developer Reference (crisp module/API tables, request/response contracts, error cases, copy-paste snippets).
  - Users can also add a short optional `custom_style_notes` line for tweaks.
- **Upgrade planning context, file budgeting, and prompts:**
  - Fetch a few small anchor files (`README.md`, `package.json`, `pyproject.toml`, `requirements.txt`, `docker-compose.yml`, capped around 5 KB total) for Pass 1 so planning sees real stack and project structure instead of bare filenames.
  - Extend `PlannedDoc` with `required_sections` and `out_of_scope` so each doc has a clear blueprint and does not overlap sibling pages.
  - Add an optional `GEMINI_PLAN_MODEL` setting defaulting to the primary model so the single Pass 1 planning call can run on a stronger model while Pass 2 stays on `gemini-3.5-flash-lite` to protect free-tier quotas.
  - Set `temperature = 0.2` for factual generation.
  - Replace equal-split slicing in `_cap_files_payload` with smallest-first budgeting plus compact Python `ast` and TS/JS regex signature outlines for oversized files, keeping real routes, classes, and exported functions visible.
- **Run a zero-token quality gate with at most 1 repair pass (`backend/app/generation/quality.py`):** Check every generated doc before saving for:
  1. File path grounding (backticked paths checked against `allowed_paths` from the pinned tree).
  2. Code identifier grounding (routes, classes, functions, and config keys from `files_payload`).
  3. Minimum depth and `required_sections` coverage.
  4. Markdown integrity (balanced fenced code blocks, no empty sections, no leaked `<UNTRUSTED_*>` tags).
  5. Placeholders and generic filler (`TODO`, `TBD`, `Lorem ipsum`, cliché intros).
  6. Cross-doc Jaccard overlap warning across pages in the same job.
  7. Style adherence (checks measurable traits against the chosen standard or the learned repo style profile, such as code-block density, tables, heading depth, and section structure).
  If a doc fails a critical check and `remaining_tokens >= 2000`, run at most 1 targeted repair call listing the exact issues to fix. Record a small `quality_summary` inside `token_usage_logs.details` so we do not need another table or migration.
- **Enforce `tracked_paths` and `style_profile` in webhooks:** `run_webhook_sync_job` runs `diff_result.files` through the same `matches_tracked_paths()` helper before calling `build_diff_query`. Pushes that only touch untracked paths skip cleanly at zero LLM cost. Matched updates pass `doc_config.style_profile` to `regenerate_section_markdown` so webhook proposals match the rest of the project's docs.
- **Clean path to interactive plan preview later:** Because `doc_config` and Pass 1's `PlannedDoc` output stay decoupled from Pass 2, we can later insert an optional "Preview & Edit Plan" screen between setup and Pass 2 (Approach 2) without changing the schema or quality gate.

## Why it's designed this way

- **Zero LLM tokens during setup:** Inspecting the tree, peeking existing doc headings, checking category overlap, selecting tracked files, and choosing a style all happen with plain Python and GitHub metadata. Users can tweak options freely without wasting free-tier quota.
- **One JSONB column instead of extra config tables:** Project setup preferences are always loaded and saved with their parent project. Keeping them in `projects.doc_config` avoids joins and keeps the migration tiny.
- **Auto-importing existing docs stops duplicate generation:** Showing existing docs as read-only baseline context makes it obvious what Chronodoc will keep and lets Pass 1 focus purely on gaps.
- **Static checks before LLM-as-judge:** Catching hallucinated paths, unclosed fences, and missing headings with deterministic Python costs 0 tokens and catches most obvious quality bugs immediately.
- **One shared `matches_tracked_paths()` helper:** Using the exact same matching function in both full generation and webhook sync guarantees the UI promise ("watch these folders on future pushes") matches backend behavior.

## Other options considered

- **Approach 2 (Interactive AI plan preview before Pass 2):** Shows exact proposed pages before generating so users can rename or drop them. It gives extra control, but costs a Pass 1 LLM call and wait time during setup even when users are still adjusting checkboxes. We deferred it as a follow-up once Approach 1 is working.
- **Approach 3 (Expand the onboarding modal without saving config):** Avoids a DB migration, but cannot enforce tracked paths or learned style on future GitHub webhook pushes and gives users no place to adjust tracking later in Project Settings.

## Trade-offs

- **Style learning uses a compact summary, not every word of every doc:** That saves thousands of tokens per call, though very subtle phrasing quirks across huge doc sets may not transfer 100%.
- **One-shot repair adds at most 1 extra call per failing doc:** Well-formed docs pay zero extra tokens, while a doc that trips a critical check uses part of the job's token budget to fix itself.
- **Existing Markdown docs are always imported on setup:** Users who want to hide an old draft Markdown file have to delete or move it in their repo (or remove it in Chronodoc after import), because the tracker picker stays focused strictly on source code files.
- **TS/JS outlines use lightweight regexes instead of a full parser:** Python gets exact `ast` signatures; TS/JS gets regex extraction to avoid adding a Node runtime or heavy parser dependency to the backend container.
