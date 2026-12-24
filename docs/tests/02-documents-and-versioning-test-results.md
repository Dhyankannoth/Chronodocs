# Documents, Sections, Revisions, and Pending Updates Test Results

Date: 2026-12-24
Database: `chronodoc-db` (PostgreSQL 18 + `pgvector` on `127.0.0.1:5433`)
Command: `cd backend && .\.venv\Scripts\pytest.exe -v`
Final result: **74 passed, 0 failed, 0 warnings** (21 new documents/versioning tests + 53 existing auth and project tests)

## 1. Confirmed product choices

- **Max Markdown upload size (`MAX_IMPORT_FILE_BYTES`)**: `2 * 1024 * 1024` bytes (2 MB per file), enforced via bounded chunked streaming read (`max_bytes + 1`).
- **Multi-file import failure policy**: **All-or-nothing** — any validation (`400`), extension (`415`), size (`413`), or duplicate-slug (`409`) error rolls back the entire batch in one DB transaction.

## 2. Red -> Green TDD & warnings cleanup

### A. Expected RED baseline (before `backend/app/documents/`)
- `tests/test_markdown_import.py`, `tests/test_documents_service.py`, and `tests/test_documents_routes.py` failed during collection with `ModuleNotFoundError: No module named 'app.documents'`.

### B. First GREEN run warning fixed
- First full run after implementing `markdown.py`, `schemas.py`, `service.py`, and `router.py` passed `74 passed, 1 warning`:
  - `StarletteDeprecationWarning: 'HTTP_413_REQUEST_ENTITY_TOO_LARGE' is deprecated. Use 'HTTP_413_CONTENT_TOO_LARGE' instead.`
- **Fix**: Switched to `status.HTTP_413_CONTENT_TOO_LARGE` in `backend/app/documents/router.py` and re-ran the full suite -> **74 passed, 0 warnings**.

## 3. Prototype experiments verified before implementation

### Experiment A: `markdown-it-py` `token.map` + selective `nh3`
- Verified `MarkdownIt("commonmark").enable("table")`:
  - Standalone `<script>alert(1)</script>` immediately followed by ```` ```python ```` (no blank line) tokenized cleanly as `html_block` (`map=[3, 4]`) followed by `fence` (`map=[4, 8]`).
  - `# not a heading` inside fenced code and `> Keep blockquote` were never treated as top-level section splits (`token.level == 0`).
  - `[click me](javascript:alert(3))` and `[bad data](data:text/html,<script>alert(4)</script>)` were left as raw text / split `html_inline` tokens rather than `link_open` tokens — confirming the need for a balanced-parentheses Markdown link scanner.
- Verified why running `nh3.clean()` on raw Markdown fails:
  - `nh3.clean("> quote\na < b and c > d")` produced `'&gt; quote\na &lt; b and c &gt; d'` (mangles blockquotes and comparisons).
  - `nh3.clean('<div class="demo"><script>console.log(1)</script></div>')` produced `'<div></div>'` (destroys fenced HTML examples).
  - `nh3.clean('<script>alert(1)</script>')` produced `''`; `nh3.clean('<svg onload="alert(2)"></svg>')` produced `''`; `nh3.clean('<img src="x" onerror="alert(1)" />')` produced `'<img src="x">'`.
- **Chosen design**: Protect `fence`/`code_block` line ranges and inline backtick spans verbatim, neutralize dangerous inline/autolink/reference URLs with balanced-parentheses scanning first, strip dangerous paired elements with bodies (`script`, `style`, `svg`, `iframe`, `object`, `embed`, `math`), and run `nh3.clean()` selectively on `html_block` tokens and matched HTML tags/comments.

### Experiment B: Postgres 18 deterministic 15-revision trim
- Verified in a rolled-back transaction against `chronodoc-db`:
  - 3 inserts using default `now()` inside one transaction produced **1 distinct timestamp** (all tied).
  - Using `GREATEST(clock_timestamp(), COALESCE((SELECT MAX(created_at) + interval '1 microsecond' FROM section_revisions WHERE section_id = :sid), clock_timestamp()))` plus `DELETE ... WHERE id NOT IN (... ORDER BY created_at DESC, id DESC LIMIT 15)` across 20 inserts kept the exact newest 15 rows in order: `['rev-20', 'rev-19', ..., 'rev-6']`.

## 4. Markdown import & sanitizer unit tests (`tests/test_markdown_import.py`)

| Test | Status |
| --- | --- |
| `test_slugify_normalizes_case_spaces_punctuation_and_paths` | PASS |
| `test_split_markdown_by_headings_preserves_fenced_code_comments` | PASS |
| `test_split_markdown_handles_preamble_before_first_heading` | PASS |
| `test_split_markdown_handles_headingless_file` | PASS |
| `test_sanitize_markdown_strips_xss_vectors` | PASS |
| `test_sanitize_markdown_preserves_valid_markdown_and_code` | PASS |
| `test_validate_upload_rejects_bad_extension_null_bytes_empty_and_oversized` | PASS |

## 5. Service tests (`tests/test_documents_service.py`)

| Test | Status |
| --- | --- |
| `test_document_crud_duplicate_slug_and_cascade` | PASS |
| `test_import_markdown_creates_ordered_sections_and_initial_revisions` | PASS |
| `test_section_position_gap_rebalance_on_collision` | PASS |
| `test_section_edit_enforces_optimistic_lock_and_bumps_version` | PASS |
| `test_section_revisions_trimmed_deterministically_to_15_and_restore_appends` | PASS |
| `test_pending_update_approve_reject_stale_conflict_and_manual_guard` | PASS |

## 6. HTTP route & IDOR tests (`tests/test_documents_routes.py`)

| Test | Status |
| --- | --- |
| `test_documents_crud_rbac_and_duplicate_slug_409` | PASS |
| `test_import_markdown_route_success_and_validation_errors` | PASS |
| `test_sections_crud_optimistic_lock_409_revisions_and_restore` | PASS |
| `test_pending_updates_list_approve_force_and_reject_routes` | PASS |
| `test_cross_project_idor_returns_404_for_doc_section_revision_and_update` | PASS |

## 7. Concurrency tests (`tests/test_documents_concurrency.py`)

| Test | Status |
| --- | --- |
| `test_concurrent_section_edits_with_same_expected_version_yield_200_and_409` | PASS |
| `test_concurrent_pending_update_approvals_yield_200_and_409_and_single_revision` | PASS |
| `test_concurrent_duplicate_slug_creates_yield_201_and_409` | PASS |

## 8. Existing test suite regression check

- All **53 existing tests** across `test_auth_routes.py`, `test_auth_service.py`, `test_oauth_providers.py`, `test_security.py`, `test_project_roles.py`, `test_projects_service.py`, `test_projects_routes.py`, `test_collaborators_routes.py`, and `test_projects_concurrency.py` passed (`74 passed in 141.56s`, 0 warnings).

## 9. Post-suite Postgres invariant checks

Ran directly against `chronodoc-db` immediately after the 74-test run:

| SQL invariant checked | Desired | Actual |
| --- | --- | --- |
| `sections_over_15_revs` | `0` | `0` |
| `leftover_test_users` | `0` | `0` |
| `leftover_documents` | `0` | `0` |
| `leftover_sections` | `0` | `0` |
| `leftover_revisions` | `0` | `0` |
| `leftover_pending_updates` | `0` | `0` |
