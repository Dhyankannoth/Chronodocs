# GitHub Webhooks and Diff Sync Test Results

Date: 2026-12-24
Database: `chronodoc-db` (PostgreSQL 18 + `pgvector` on `127.0.0.1:5433`)
Alembic Head: `2417549537ef` (no new migration required for Part 3; `alembic check` -> `No new upgrade operations detected.`)
Command: `cd backend && .\.venv\Scripts\pytest.exe -v --strict-markers`
Final result: **159 passed, 0 failed, 0 warnings** in `298.63s` (24 new Part 3 tests + 135 existing auth, project, documents, RAG, generation, and ledger tests)

## 1. Confirmed product choices (from ADR-0008)

- **Secret rotation cutover (`POST /projects/{project_id}/webhook-secret`)**: **Immediate cutover** — rotating immediately replaces `projects.encrypted_webhook_secret` so the old secret returns `401` with zero schema changes.
- **Null `projects.last_synced_commit_sha` (Markdown-imported projects)**: Falls back to `payload['before'] -> payload['after']` (or single-commit diff when `before` is `None` or `'0'*40`).
- **Force-push / diverged / `/compare` `404`**: Falls back cleanly to single-commit diff (`GET /repos/{owner}/{repo}/commits/{head}`).
- **Defaults**: `WEBHOOK_SYNC_MAX_TOKEN_CAP=6000`, `WEBHOOK_MAX_SECTIONS_PER_PUSH=5`, `WEBHOOK_MIN_COSINE_SIMILARITY=0.35`, `MAX_WEBHOOK_BODY_BYTES=1048576` (1 MB), `MAX_DIFF_CHARS=8000`.

## 2. Red -> Green TDD progression

### A. Expected RED baseline (before `backend/app/webhooks/` & `backend/app/rag/diff_query.py`)
- `pytest tests/test_webhooks_security.py tests/test_webhooks_idempotency.py tests/test_webhooks_service.py tests/test_webhooks_routes.py --collect-only -q` failed with `ModuleNotFoundError: No module named 'app.rag.diff_query'` and `ImportError: cannot import name 'CompareDiffResult' from 'app.generation.github'`.

### B. First Part 3 run fix
- First run of the 24 Part 3 tests passed **22/24** (`49.78s`); 2 service tests failed because early `return`s on `'skipped'` paths still ran the `finally:` block with `final_event_status = "failed"`.
- **Fix**: Set `final_event_status = "skipped"` (and `error_message` where relevant) before returning early in `backend/app/webhooks/service.py`.
- Re-ran `tests/test_webhooks_service.py` -> **7 passed in 17.61s**.

### C. Full suite GREEN
- Full regression suite: **159 passed, 0 failed, 0 warnings in 298.63s**.

## 3. Raw-material experiments verified

### Experiment A: Real Chronodoc commit `build_diff_query` check
| Commit | Summary | Total Files | Kept Doc-Impacting Paths | Query Chars | Diff Context Chars |
| --- | --- | ---: | ---: | ---: | ---: |
| `a53c172` | CI workflow only | 1 | 0 | 0 | 0 |
| `24230d6` | Documents & versioning | 15 | 8 | 1,761 | 8,000 |
| `e923ad8` | RAG indexing & search | 23 | 14 | 1,993 | 8,000 |
| `9fc9c6e` | GitHub generation & ledger | 25 | 16 | 2,003 | 8,000 |

- CI-only commit `a53c172` produced an empty query (`0` embedding calls, `0` LLM calls), while feature commits extracted paths/symbols cleanly within the `8,000`-char cap.

### Experiment B: Dense cosine similarity floor on small projects
- Verified in `test_search_sections_min_cosine_similarity_blocks_unrelated_commits_on_small_project`: on a 3-section project, an unrelated query (`"xylophone submarine volcano recipe"`) still returned hits via RRF rank without a floor, and returned `[]` with `min_cosine_similarity=0.35`.

### Experiment C: Atomic single-statement upsert under concurrency
- Verified in `test_concurrent_duplicate_deliveries_yield_single_claim_winner` and `test_concurrent_duplicate_webhook_http_deliveries_yield_202_and_200_and_single_charge`: concurrent duplicates returned exactly `[200, 202]`, `1` `github_webhook_events` row, and `1` `generation_jobs` row.

## 4. Webhook security, diff_query & compare API tests (`tests/test_webhooks_security.py`)

| Test | Status |
| --- | --- |
| `test_generate_and_verify_github_signature_on_raw_non_canonical_bytes` | PASS |
| `test_is_doc_impacting_path_filters_tests_ci_locks_and_binaries` | PASS |
| `test_build_diff_query_extracts_symbols_routes_and_caps_diff_size` | PASS |
| `test_fetch_compare_diff_handles_ahead_behind_identical_and_missing_patch` | PASS |
| `test_fetch_compare_diff_falls_back_to_single_commit_on_forced_404_diverged_and_null_base` | PASS |
| `test_fetch_compare_diff_distinguishes_rate_limit_and_never_leaks_token` | PASS |

## 5. Idempotency & cosine-floor integration tests (`tests/test_webhooks_idempotency.py`)

| Test | Status |
| --- | --- |
| `test_claim_webhook_delivery_skips_processing_processed_skipped_and_reclaims_failed` | PASS |
| `test_concurrent_duplicate_deliveries_yield_single_claim_winner` | PASS |
| `test_same_delivery_id_is_isolated_across_different_projects` | PASS |
| `test_search_sections_min_cosine_similarity_blocks_unrelated_commits_on_small_project` | PASS |
| `test_find_affected_auto_sections_excludes_manual_and_skips_empty_diff` | PASS |

## 6. Owner-billed proposal worker integration tests (`tests/test_webhooks_service.py`)

| Test | Status |
| --- | --- |
| `test_run_webhook_sync_creates_pending_update_advances_sha_and_bills_owner` | PASS |
| `test_second_push_supersedes_prior_pending_update_and_leaves_manual_section_untouched` | PASS |
| `test_markdown_imported_project_with_null_last_synced_sha_falls_back_to_before_after` | PASS |
| `test_forced_push_falls_back_to_single_commit_diff_and_sanitizes_xss` | PASS |
| `test_non_doc_or_unrelated_push_marks_skipped_with_zero_llm_calls_and_zero_token_spend` | PASS |
| `test_owner_out_of_tokens_marks_delivery_skipped_without_crashing` | PASS |
| `test_transient_llm_failure_marks_failed_refunds_owner_and_redeliver_succeeds` | PASS |

## 7. Route, HMAC, RBAC, concurrency & closed-loop tests (`tests/test_webhooks_routes.py`)

| Test | Status |
| --- | --- |
| `test_rotate_webhook_secret_rbac_immediate_cutover_and_never_exposed_on_get` | PASS |
| `test_webhook_ingress_returns_uniform_401_without_writing_rows` | PASS |
| `test_webhook_ingress_rejects_oversized_body_413_and_handles_ping_non_default_delete_and_repo_mismatch` | PASS |
| `test_concurrent_duplicate_webhook_http_deliveries_yield_202_and_200_and_single_charge` | PASS |
| `test_failed_webhook_delivery_can_be_redelivered_with_same_delivery_id` | PASS |
| `test_closed_loop_webhook_pending_update_approve_and_search` | PASS |

## 8. Existing test suite regression check

- All **135 existing tests** across auth, projects, collaborators, documents, concurrency, RAG, generation, and token ledger passed (`159 passed in 298.63s`, 0 warnings).

## 9. Alembic drift check & post-suite Postgres invariants

- `alembic check`: `No new upgrade operations detected.` (head `2417549537ef`)
- All 19 post-suite SQL invariants run directly against `chronodoc-db`:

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
| `leftover_github_webhook_events` | `0` | `0` |
| `stuck_processing_webhooks` | `0` | `0` |
