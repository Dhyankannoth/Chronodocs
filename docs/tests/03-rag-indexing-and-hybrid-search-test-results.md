# RAG Indexing and Hybrid Search Test Results

Date: 2026-12-24
Database: `chronodoc-db` (PostgreSQL 18 + `pgvector` on `127.0.0.1:5433`)
Alembic Head: `eeb504cd553c` (`add_section_chunks_fts_index`, `alembic check` -> `No new upgrade operations detected.`)
Command: `cd backend && .\.venv\Scripts\pytest.exe -v --strict-markers`
Final result: **104 passed, 0 failed, 0 warnings** in `195.00s` (30 new RAG tests + 74 existing auth, project, and documents tests)

## 1. Confirmed product choices (from ADR-0006)

- **`GET /projects/{project_id}/search?q=...`**: Exposed to **Viewers+** (`require_project_role("viewer")`) for fast hybrid lookup with 0 LLM calls.
- **`POST /projects/{project_id}/reindex`**: Exposed to **Editors+** (`require_project_role("editor")`), returning **`202 Accepted`** and running `reindex_project` via `BackgroundTasks`.
- **Outbound Gemini concurrency cap**: `EMBEDDING_MAX_CONCURRENCY=2` (`asyncio.Semaphore(2)`), `EMBEDDING_MAX_BATCH_SIZE=32`.
- **Chunk sizing**: `TARGET_CHUNK_CHARS=1600`, `MAX_CHUNK_CHARS=2400`, `PROSE_OVERLAP_CHARS=180` (prose-only overlap inside multi-chunk sections; zero overlap across sections or duplicating code fences/tables).

## 2. Red -> Green TDD progression

### A. Expected RED baseline (before `backend/app/rag/`)
- `pytest tests/test_rag_embeddings.py tests/test_rag_chunking.py tests/test_rag_indexing.py tests/test_rag_retrieval.py tests/test_rag_routes.py --collect-only -q` failed across all 5 modules with `ModuleNotFoundError: No module named 'app.rag'`.

### B. GREEN milestones
- `backend/app/config.py` + `.env.example`: Added `GEMINI_API_KEY`, `EMBEDDING_PROVIDER`, `EMBEDDING_MODEL`, `EMBEDDING_DIMENSIONS`, `EMBEDDING_TIMEOUT_SECONDS`, `EMBEDDING_MAX_RETRIES`, `EMBEDDING_MAX_CONCURRENCY`, and `EMBEDDING_MAX_BATCH_SIZE`.
- `backend/app/rag/embeddings.py`: `tests/test_rag_embeddings.py` -> **7 passed in 0.58s**.
- `backend/app/rag/chunking.py`: `tests/test_rag_chunking.py` -> **6 passed in 0.20s**.
- `backend/app/rag/indexing.py`: `tests/test_rag_indexing.py` -> **6 passed in 13.48s**.
- `backend/app/rag/retrieval.py` + `dependencies.py` + `schemas.py` + `router.py` + `documents/router.py` + `main.py` + `tests/conftest.py` isolation fixture: `tests/test_rag_retrieval.py` + `tests/test_rag_routes.py` -> **11 passed in 23.09s**.
- Full regression suite: **104 passed, 0 failed, 0 warnings in 195.00s**.

## 3. Prototype experiments verified against repo docs & live services

### Experiment A: Postgres `ts_debug('simple', ...)` and `AND` vs `OR` lexical queries
- `to_tsvector('simple', ...)` splits `MAX_IMPORT_FILE_BYTES` into `max`, `import`, `file`, `bytes` and `expected_version` into `expected`, `version`.
- `websearch_to_tsquery` joins separate words with strict `AND`, so a partial multi-term query with an extra unmatched token returns `false`.
- **Chosen design**: `build_or_tsquery_text()` preserves `snake_case` tokens as exact adjacent phrases (`max <-> import <-> file <-> bytes`), strips all query-syntax punctuation (`!`, `&`, `|`, `(`, `)`, `:`, `'`), and joins distinct terms with `|` (`OR`), then fuses with dense hits via RRF (`k=60`).

### Experiment B: Real Chronodoc Markdown docs chunk distribution
- Measured across the 19 repository Markdown files (117 sections in `docs/ADR/`, `docs/Learnings/`, and `docs/requirements.md`):
  - Median section: `748` chars
  - p90 section: `1,460` chars
  - Longest table: `1,770` chars (`0004-API-design.md`)
  - Longest fenced diagram: `4,906` chars (`0003-Database-schema.md`)
- **Chosen design**: `1,600` target / `2,400` hard cap / `~180` prose-only overlap keeps ~90% of sections in a single chunk and keeps even the longest table completely intact while splitting oversized fences cleanly with balanced opening/closing fence markers.

### Experiment C: `SET LOCAL hnsw.iterative_scan = strict_order` on `section_chunks`
- Verified via `EXPLAIN (ANALYZE, BUFFERS)` inside a rolled-back transaction on `chronodoc-db` both without and with the `doc_sections` `sync_mode = 'auto'` join (`Execution Time: 0.106 ms` on empty table; verified functionally under 50 exact-match decoy vectors in another project in `test_filtered_hnsw_iterative_scan_survives_50_closer_decoy_vectors_in_other_project`).

### Experiment D: Live `gemini-embedding-001` MRL smoke test
- Verified directly against `https://generativelanguage.googleapis.com/v1beta` with `outputDimensionality=1024`:
  - `POST /v1beta/models/gemini-embedding-001:batchEmbedContents` (`RETRIEVAL_DOCUMENT`): HTTP `200`, `dims=1024`, `pre_norm=0.615413` (renormalized to `1.000000` by `normalize_l2`).
  - `POST /v1beta/models/gemini-embedding-001:embedContent` (`RETRIEVAL_QUERY`): HTTP `200`, `dims=1024`, `pre_norm=0.616132` (renormalized to `1.000000` by `normalize_l2`).
- Confirmed why manual L2 renormalization is mandatory for truncated `gemini-embedding-001` vectors.

## 4. Embedding provider unit tests (`tests/test_rag_embeddings.py`)

| Test | Status |
| --- | --- |
| `test_normalize_l2_enforces_unit_norm_and_rejects_bad_vectors` | PASS |
| `test_gemini_embed_documents_batches_requests_and_l2_normalizes` | PASS |
| `test_gemini_embed_query_uses_retrieval_query_task_type` | PASS |
| `test_gemini_retries_429_and_503_honoring_retry_after_and_raises_on_exhaustion` | PASS |
| `test_gemini_fails_fast_on_4xx_and_invalid_response_payloads` | PASS |
| `test_gemini_semaphore_caps_peak_concurrent_requests` | PASS |
| `test_fake_embedding_provider_is_deterministic_unit_norm_and_preserves_overlap` | PASS |

## 5. Markdown chunking unit tests (`tests/test_rag_chunking.py`)

| Test | Status |
| --- | --- |
| `test_chunk_empty_and_whitespace_content_returns_empty_list` | PASS |
| `test_chunk_short_section_stays_single_chunk_with_breadcrumb_header` | PASS |
| `test_chunk_long_prose_section_splits_with_bounded_overlap` | PASS |
| `test_chunk_preserves_fenced_code_blocks_and_tables_without_repeating_as_overlap` | PASS |
| `test_chunk_splits_oversized_fenced_code_block_with_balanced_fences` | PASS |
| `test_chunk_invariants_across_real_chronodoc_docs` | PASS |

## 6. Fenced background indexer integration tests (`tests/test_rag_indexing.py`)

| Test | Status |
| --- | --- |
| `test_reindex_section_persists_chunks_with_model_name_and_auto_chunk_tsv` | PASS |
| `test_reindex_section_reuses_unchanged_chunk_vectors_without_reembedding` | PASS |
| `test_reindex_section_clears_chunks_when_content_becomes_empty` | PASS |
| `test_reindex_section_fencing_token_discards_stale_v1_after_v2_commits` | PASS |
| `test_reindex_section_degrades_gracefully_when_provider_fails` | PASS |
| `test_reindex_project_and_batch_reconcile_missing_and_old_model_sections` | PASS |

## 7. Hybrid retrieval & HNSW tests (`tests/test_rag_retrieval.py`)

| Test | Status |
| --- | --- |
| `test_build_or_tsquery_text_preserves_snake_case_phrases_and_escapes_syntax` | PASS |
| `test_fuse_rrf_boosts_dual_leg_hits_deterministically` | PASS |
| `test_filtered_hnsw_iterative_scan_survives_50_closer_decoy_vectors_in_other_project` | PASS |
| `test_hybrid_search_matches_exact_symbols_on_partial_multi_term_queries_and_groups_by_section` | PASS |
| `test_search_isolates_by_model_name` | PASS |
| `test_search_filters_by_sync_mode_auto_and_min_score` | PASS |

## 8. HTTP route, RBAC, IDOR & write-trigger tests (`tests/test_rag_routes.py`)

| Test | Status |
| --- | --- |
| `test_search_route_rbac_validation_and_cross_project_idor` | PASS |
| `test_reindex_route_rbac_and_202_accepted` | PASS |
| `test_markdown_import_triggers_background_indexing_and_is_searchable` | PASS |
| `test_section_content_patch_reindexes_and_survives_provider_outage_while_metadata_patch_skips` | PASS |
| `test_restore_revision_and_approve_pending_update_trigger_reindexing` | PASS |

## 9. Existing test suite regression check

- All **74 existing tests** across `test_auth_routes.py`, `test_auth_service.py`, `test_oauth_providers.py`, `test_security.py`, `test_project_roles.py`, `test_projects_service.py`, `test_projects_routes.py`, `test_collaborators_routes.py`, `test_projects_concurrency.py`, `test_markdown_import.py`, `test_documents_service.py`, `test_documents_routes.py`, and `test_documents_concurrency.py` passed (`104 passed in 195.00s`, 0 warnings).
- Added an `autouse=True` `_default_rag_test_overrides` fixture in `backend/tests/conftest.py` using `FakeEmbeddingProvider` and a per-test `NullPool` session factory so existing route/concurrency tests never hit the live Gemini API or share async engines across pytest-asyncio event loops.

## 10. Alembic drift check & post-suite Postgres invariants

- `alembic check`: `No new upgrade operations detected.` (exit code `0`)
- All 12 post-test SQL invariants from `.github/workflows/ci.yml` run directly against `chronodoc-db`:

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
