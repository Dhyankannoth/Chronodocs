# GitHub Generation and Token Ledger Test Results

Date: 2026-12-24
Database: `chronodoc-db` (PostgreSQL 18 + `pgvector` on `127.0.0.1:5433`)
Alembic Head: `2417549537ef` (`add_generation_job_settlement_and_single_flight`, `alembic check` -> `No new upgrade operations detected.`)
Command: `cd backend && .\.venv\Scripts\pytest.exe -v --strict-markers`
Final result: **135 passed, 0 failed, 0 warnings** in `247.04s` (31 new Part 2 tests + 104 existing auth, project, documents, and RAG tests)

## 1. Confirmed product choices (from ADR-0007)

- **Re-running `POST /projects/{project_id}/generate` when docs exist**: Returns **`409 Conflict`** (updates go through `POST /sections/{section_id}/regenerate` or webhooks, keeping manual edits safe per `N.F.R.9`).
- **Owner-scoped GitHub repo ownership verification**: Enforced at **both** attach time (`POST /projects`, `PATCH /projects/{project_id}` when `github_repo_url` is set or changed, via injectable FastAPI verifier dependency) **and** job launch (`POST /generate`, `POST /sections/{section_id}/regenerate`) to close the TOCTOU window.
- **Token budgets**: `INITIAL_TOKEN_BALANCE=50000`, `FULL_GEN_MAX_TOKEN_CAP=25000`, `SECTION_REGEN_MAX_TOKEN_CAP=4000`, `STALE_JOB_TIMEOUT_SECONDS=900`.
- **Single-flight `full_gen`**: Partial unique index `uq_generation_jobs_one_active_full_gen` on `generation_jobs (project_id) WHERE job_type = 'full_gen' AND status IN ('queued', 'running')`.

## 2. Red -> Green TDD progression

### A. Expected RED baseline (before `backend/app/usage/` & `backend/app/generation/`)
- `pytest tests/test_generation_github.py tests/test_generation_llm.py tests/test_usage_ledger.py tests/test_generation_pipeline.py tests/test_generation_routes.py --collect-only -q` failed across all 5 modules with `ModuleNotFoundError` for `app.generation` and `app.usage`.

### B. First route-test fix
- Initial run of `tests/test_generation_routes.py` failed 4 tests with `AttributeError: 'NoneType' object has no attribute 'access_token'` because the offline `_noop_verifier` override was placed in the `autouse=True` fixture in `backend/tests/conftest.py`, overriding the real `verify_project_owner_repo` during generation route tests.
- **Fix**: Moved `_noop_verifier` into `auth_client_factory` (`setdefault`) so offline `test_projects_routes.py` stays green while `test_generation_routes.py` exercises the real verifier.
- Re-ran `tests/test_generation_routes.py` -> **6 passed in 16.31s**.

### C. Full suite GREEN
- `tests/test_usage_ledger.py` + `tests/test_generation_github.py`: **14 passed in 18.17s**.
- `tests/test_generation_llm.py` + `tests/test_generation_pipeline.py`: **11 passed**.
- `tests/test_generation_routes.py`: **6 passed in 16.31s**.
- Full regression suite: **135 passed, 0 failed, 0 warnings in 247.04s**.

## 3. Raw-material experiments verified before implementation

### Experiment A: Repo ignore filter & map sizing on Chronodoc itself
- `git ls-files` returned **85** tracked files; `should_include_repo_path()` kept **74** files (`386,018` bytes raw text), excluding `docs/` and lockfiles/binaries/venvs/`node_modules/`.
- `build_repo_map(kept, max_chars=8000)` produced **3,142 chars** (~785 tokens) — cleanly bounded and 120× smaller than raw file contents.

### Experiment B: Live Gemini `generateContent` Structured Outputs smoke test
- `models/gemini-2.5-flash` returned HTTP `404` (no longer available to new users; message directed to `models/gemini-3.5-flash-lite`).
- `models/gemini-3.5-flash-lite:generateContent` with `responseMimeType="application/json"`, `responseSchema`, and `maxOutputTokens=512` returned HTTP **`200`**, `parsed docs: 1`, and:
  `{"promptTokenCount": 13, "candidatesTokenCount": 93, "totalTokenCount": 106, "promptTokensDetails": [{"modality": "TEXT", "tokenCount": 13}], "serviceTier": "standard"}`.
- Updated default `GEMINI_MODEL` to `gemini-3.5-flash-lite` in `backend/app/config.py` and `.env.example`.

### Experiment C: Alembic migration reversibility & drift
- Created migration `2417549537ef_add_generation_job_settlement_and_.py` adding `generation_jobs.reserved_tokens`, `generation_jobs.settled_at`, and `uq_generation_jobs_one_active_full_gen`.
- Verified `alembic upgrade head` → `alembic downgrade eeb504cd553c` → `alembic upgrade head` → `alembic check`: **`No new upgrade operations detected.`**

## 4. GitHub reader & repo-map tests (`tests/test_generation_github.py`)

| Test | Status |
| --- | --- |
| `test_parse_github_repo_url_normalizes_and_rejects_bad_urls` | PASS |
| `test_should_include_repo_path_and_build_repo_map_on_real_chronodoc_tree` | PASS |
| `test_verify_public_repo_owner_succeeds_for_matching_numeric_owner_id` | PASS |
| `test_verify_public_repo_owner_rejects_private_repo_and_foreign_owner_with_403_error` | PASS |
| `test_verify_public_repo_owner_distinguishes_rate_limit_403_and_never_leaks_token` | PASS |
| `test_verify_public_repo_owner_blocks_off_host_redirect` | PASS |
| `test_fetch_pinned_tree_handles_commit_pin_truncation_and_empty_repo_409` | PASS |
| `test_fetch_blob_text_decodes_base64_and_rejects_oversized_or_binary_blobs` | PASS |

## 5. LLM Structured Outputs & safety tests (`tests/test_generation_llm.py`)

| Test | Status |
| --- | --- |
| `test_gemini_plan_docs_uses_structured_outputs_and_extracts_thinking_tokens` | PASS |
| `test_gemini_generate_doc_markdown_wraps_files_in_untrusted_delimiters` | PASS |
| `test_gemini_retries_429_and_503_and_fails_fast_on_401_and_malformed_json` | PASS |
| `test_sanitize_doc_plan_whitelists_pinned_paths_and_deduplicates_slugs` | PASS |
| `test_fake_llm_provider_is_deterministic_with_positive_usage` | PASS |
| `test_prompt_injection_xss_payload_from_llm_is_neutralized_by_sanitizer` | PASS |

## 6. Token ledger & reconciler integration tests (`tests/test_usage_ledger.py`)

| Test | Status |
| --- | --- |
| `test_reserve_and_settle_reconciles_balance_and_ledger_sum` | PASS |
| `test_reserve_rejects_insufficient_balance_with_error` | PASS |
| `test_settle_clamps_overage_so_balance_never_goes_negative` | PASS |
| `test_concurrent_reserves_cannot_overdraw_balance` | PASS |
| `test_concurrent_settlement_and_reconciler_never_double_refund` | PASS |
| `test_reconcile_stale_jobs_fails_orphaned_running_jobs_and_refunds_full_hold` | PASS |

## 7. 2-pass pipeline integration tests (`tests/test_generation_pipeline.py`)

| Test | Status |
| --- | --- |
| `test_full_generation_pipeline_creates_docs_revisions_updates_sha_and_indexes_for_search` | PASS |
| `test_full_generation_pipeline_sanitizes_xss_in_generated_markdown` | PASS |
| `test_full_generation_pipeline_refunds_unused_tokens_on_mid_job_llm_failure` | PASS |
| `test_full_generation_pipeline_fails_cleanly_on_toctou_ownership_change_after_transfer` | PASS |
| `test_verify_project_owner_repo_requires_linked_github_account` | PASS |

## 8. HTTP route, RBAC, single-flight & TOCTOU tests (`tests/test_generation_routes.py`)

| Test | Status |
| --- | --- |
| `test_attach_repo_ownership_verification_on_project_create_and_patch` | PASS |
| `test_generate_route_rbac_location_header_and_jobs_polling_with_idor` | PASS |
| `test_generate_route_rejects_existing_docs_409_and_low_balance_402` | PASS |
| `test_concurrent_generate_requests_enforce_single_flight_202_and_409` | PASS |
| `test_generate_allowed_for_google_only_editor_using_owners_verified_repo_and_blocked_after_transfer` | PASS |
| `test_regenerate_section_creates_pending_update_without_overwriting_live_section` | PASS |

## 9. Existing test suite regression check

- All **104 existing tests** across auth, projects, collaborators, documents, concurrency, and RAG passed (`135 passed in 247.04s`, 0 warnings).

## 10. Post-suite Postgres invariants

Ran directly against `chronodoc-db` after the full 135-test run:

| SQL invariant checked | Desired | Actual |
| --- | --- | --- |
| `users_over_2_projects` | `0` | `0` |
| `projects_over_1_owner` | `0` | `0` |
| `orphan_token_usage_logs` | `0` | `0` |
| `leftover_test_users` | `0` | `0` |
| `sections_over_15_revs` | `0` | `0` |
| `leftover_documents` | `0` | `0` |
| `leftover_doc_sections` | `0` | `0` |
| `leftover_section_revisions` | `0` | `0` |
| `leftover_pending_updates` | `0` | `0` |
| `leftover_section_chunks` | `0` | `0` |
| `wrong_dim_embeddings` | `0` | `0` |
| `null_chunk_tsv` | `0` | `0` |
| `negative_token_balance` | `0` | `0` |
| `projects_over_1_active_full_gen` | `0` | `0` |
| `finished_jobs_null_settled_at` | `0` | `0` |
| `leftover_generation_jobs` | `0` | `0` |
| `leftover_test_token_usage_logs` (excl. local dev account) | `0` | `0` |

> **Note:** On this local dev database, `SELECT COUNT(*) FROM token_usage_logs` returned `1` because of the pre-existing local dev user's `initial_grant` row (`10000`, created `2026-12-22`). In CI (fresh ephemeral `pgvector/pgvector:pg18` container), `.github/workflows/ci.yml` asserts the strict `SELECT COUNT(*) FROM token_usage_logs = 0`.
