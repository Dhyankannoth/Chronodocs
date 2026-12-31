# Generation and Embedding Resilience Test Results

Date: 2026-12-31
Database: `chronodoc-db` (PostgreSQL 18.7 + `pgvector` 1.0.0 on `127.0.0.1:5433`)
Command: `cd backend && .\.venv\Scripts\pytest.exe -v`
Final result: **184 passed, 0 failed, 0 warnings** (duration `6m25s`)

## 1. What changed

| File | Summary |
| --- | --- |
| `backend/app/config.py`, `.env.example` | Added `GEMINI_FALLBACK_MODELS`, LLM backoff/cooldown/pacing/char-cap settings, and embedding backoff/token-budget/batch-delay settings |
| `backend/app/generation/dependencies.py` | Parsed comma-separated `GEMINI_FALLBACK_MODELS` into a hashable tuple and wired backoff/cooldown settings into `_build_llm_provider` |
| `backend/app/generation/llm.py` | Full-jitter exponential backoff, `Retry-After` (capped at 60s), redacted `error.message` extraction, ordered `fallback_models` on `503`/`429`, skip on `404` fallback, fail-fast on `401`/`403`, per-model cooldown, `model_name` on `DocPlanResult`/`GeneratedMarkdownResult` |
| `backend/app/generation/pipeline.py` | `_cap_files_payload` char budgeting with truncation marker, inter-doc pacing for `> 3` docs, per-doc `LLMTransientError` isolation with `usage_details["skipped_docs"]`, settlement before reindex, exported `run_post_generation_reindex` |
| `backend/app/generation/router.py` | Queued `run_full_generation_job(..., run_reindex=False)` followed by `run_post_generation_reindex` on FastAPI `BackgroundTasks` |
| `backend/app/rag/dependencies.py`, `backend/app/rag/embeddings.py` | Token-budgeted batch packing (`max_batch_tokens`), inter-batch pacing (`batch_delay_seconds`), equal-jitter exponential backoff, `Retry-After` handling, redacted error messages |

## 2. New resilience tests (18 tests, all passed)

### LLM backoff, fallbacks, error redaction, and cooldown (`tests/test_generation_resilience.py`)

| Test | Status |
| --- | --- |
| `test_gemini_retries_503_and_429_with_exponential_backoff_and_full_jitter` | PASS |
| `test_gemini_prefers_retry_after_header_clamped_to_60s` | PASS |
| `test_gemini_fallback_chain_steps_in_order_and_reports_serving_model_name` | PASS |
| `test_gemini_fails_fast_on_auth_errors_without_retrying_or_fallback[401]` | PASS |
| `test_gemini_fails_fast_on_auth_errors_without_retrying_or_fallback[403]` | PASS |
| `test_gemini_skips_404_missing_fallback_model_to_next_healthy_fallback` | PASS |
| `test_gemini_surfaces_error_message_without_leaking_api_key` | PASS |
| `test_gemini_short_circuits_dead_primary_during_cooldown` | PASS |

### Pipeline caps, pacing, partial saves, and decoupled reindex (`tests/test_generation_pipeline.py`, `tests/test_generation_routes.py`)

| Test | Status |
| --- | --- |
| `test_full_generation_pipeline_caps_prompt_chars_per_doc_with_truncation_marker` | PASS |
| `test_full_generation_pipeline_paces_between_docs_for_big_repos` | PASS |
| `test_full_generation_pipeline_skips_pacing_for_small_repos` | PASS |
| `test_full_generation_pipeline_partial_save_records_skipped_doc_and_settles_spent_tokens` | PASS |
| `test_full_generation_pipeline_marks_failed_and_refunds_when_all_docs_fail` | PASS |
| `test_full_generation_pipeline_settles_completed_before_reindex_without_pending_task_warnings` | PASS |
| `test_generate_route_decouples_reindex_after_job_completion_without_pending_task_warnings` | PASS |

### Embedding token-budget batching, pacing, and backoff (`tests/test_rag_embeddings.py`)

| Test | Status |
| --- | --- |
| `test_gemini_embed_documents_splits_batches_by_max_batch_tokens` | PASS |
| `test_gemini_embed_documents_paces_between_batches_using_sleep_fn` | PASS |
| `test_gemini_embeddings_retries_429_and_503_with_exponential_backoff_and_retry_after` | PASS |

All 166 pre-existing backend tests (auth, projects, collaborators, documents, RAG, usage, generation, webhooks) also passed with zero regressions and zero warnings.

## 3. Quota and timeout math

- **LLM job runtime vs. `STALE_JOB_TIMEOUT_SECONDS=900`:**
  - Healthy 8-doc run: `7 * 4.0s = 28s` pacing (~12 RPM, under the 15 RPM free-tier limit) plus request time.
  - Exhausted retry backoff per model (`llm_max_retries=3`, `base=2.0`, `max=16.0`): at most `2 + 4 + 8 = 14s` without `Retry-After`.
  - With 1 primary + 2 fallbacks, exhausting all 3 models once on doc #1 adds at most `42s` of backoff, then all 3 enter the `120s` cooldown. That stays well below the `900s` stale-job timeout.
  - Note: if an upstream model sends `Retry-After: 60` on every retry, lowering `LLM_MAX_RETRIES` from `3` to `2` in `.env` keeps per-model wait capped at `120s`.
- **Embedding throughput vs. `30,000 TPM` free-tier limit:**
  - `EMBEDDING_MAX_BATCH_TOKENS=6000` with `EMBEDDING_BATCH_DELAY_SECONDS=15.0` sends at most `4` batches per minute (`4 RPM`, far under `100 RPM`) and roughly `24,000 TPM` (~20% headroom under `30,000 TPM`).

## 4. Post-suite Postgres invariants

| SQL invariant | Desired | Actual |
| --- | --- | --- |
| Leftover `@example.com` or `@test.chronodoc.local` users | `0` | `0` |
| Users with `> 2` rows in `project_collaborators` | `0` | `0` |
| Projects with `> 1` `owner` | `0` | `0` |
| Orphaned `token_usage_logs` with non-null `project_id` | `0` | `0` |
