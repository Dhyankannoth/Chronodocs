# ADR-0006: RAG Indexing Pipeline and Hybrid Retrieval

## Context

Chronodoc isn't a "chat with your docs" Q&A app. The main reason I need RAG here is to **match code changes on `main` to the right `auto` documentation sections** (`F.R.6`, `N.F.R.1`, `N.F.R.9`), pull 2–3 related sibling sections when regenerating one section, and offer fast keyword + semantic section lookup (`GET /projects/{project_id}/search`) without spending LLM tokens.

Before writing code for Part 1 (indexing imported/edited Markdown into `section_chunks`), I checked two things directly against our repo and `chronodoc-db`:
- Across our 19 existing Markdown docs (117 sections), the median section is **748 chars**, p90 is **1,460 chars**, the longest table is **1,770 chars**, and the longest fenced diagram is **4,906 chars**.
- In Postgres 18, `to_tsvector('simple', ...)` splits `MAX_IMPORT_FILE_BYTES` into `max`, `import`, `file`, `bytes`, and `websearch_to_tsquery` joins words with `AND` — so a partial multi-term query returned `false` even when the doc had the exact constant.

## Architecture

```mermaid
flowchart TB
    subgraph Write["Write & Background Indexing Path"]
        A["Doc writes\n(import, create/edit section,\nrestore, approve)"] --> B["Commit doc_sections +\nsection_revisions (< 50 ms)"]
        B --> C["FastAPI BackgroundTasks\n(opens its own short DB session)"]
        C --> D["Markdown chunker\n(1600 target / 2400 cap /\n~180 prose overlap + breadcrumb)"]
        D --> E["Reuse unchanged vectors\n(same chunk_text + model_name)"]
        E --> F["Gemini gemini-embedding-001\n(1024 dims, L2 norm, Semaphore(2))"]
        F --> G["Short DB tx: FOR UPDATE\ncheck version == expected_version\nreplace section_chunks"]
    end

    subgraph DB["Postgres 18 + pgvector"]
        T1[("documents & doc_sections\n(live title, slug, heading,\nsync_mode, version)")]
        T2[("section_chunks\nvector(1024) HNSW\nchunk_tsv GIN")]
    end

    B --> T1
    G --> T2

    subgraph Read["Hybrid Retrieval Path (0 LLM calls)"]
        Q["GET /projects/{id}/search\n(or webhook diff matcher)"] --> D1["Dense HNSW\nhnsw.iterative_scan = strict_order\nWHERE project_id & model_name"]
        Q --> L1["Lexical GIN\nOR-joined 'simple' tsquery\nWHERE project_id"]
        T2 --> D1
        T2 --> L1
        D1 --> R["RRF merge (k=60)\n+ group by section_id"]
        L1 --> R
        R --> H["JOIN live doc_sections/documents\n(optional sync_mode='auto' & min_score)"]
        T1 --> H
    end
```

## Decision

- **Embedding provider:** Use `gemini-embedding-001` behind an `EmbeddingProvider` protocol with separate `embed_documents` (`RETRIEVAL_DOCUMENT`) and `embed_query` (`RETRIEVAL_QUERY`) methods. Request `outputDimensionality=1024` to fit `section_chunks.embedding vector(1024)`, **manually L2-normalize** every returned vector (and reject `NaN`, `Inf`, wrong dimensions, or zero-norm vectors), batch up to 32 chunks, retry `429`/`5xx` (honoring `Retry-After`), and cap outbound calls at **`asyncio.Semaphore(2)`** by default. Use a deterministic `FakeEmbeddingProvider` in pytest and CI.
- **Chunking & metadata:** Split `doc_sections` using `markdown-it-py` `token.map` block boundaries with a **1,600-char target**, **2,400-char hard cap**, and **~180-char prose-only overlap** inside multi-chunk sections (no overlap across sections and never duplicating code fences or tables). Split oversized fences (> 2,400 chars) cleanly with balanced opening/closing fence lines. Prepend `Document: <title> | Section: <heading>\n\n` to `chunk_text` so both `embedding` and `chunk_tsv` index the hierarchy. Keep mutable metadata (`sync_mode`, `version`, `title`, `slug`) relational via `JOIN` instead of duplicating it in a JSONB blob.
- **Commit-first, fenced background indexing:** Treat `section_chunks` as a disposable read-model projection over `doc_sections`. Commit uploads and edits first so saves stay fast (`N.F.R.2`) and survive embedding outages (`N.F.R.3`). Background tasks open their own short DB sessions (never reusing the request session), run HTTP calls *outside* any transaction, reuse stored vectors when `(chunk_text, model_name)` matches, and check `doc_sections.version == expected_version` under `FOR UPDATE` before replacing rows so a slow older embed can never overwrite newer chunks.
- **Routes in Part 1:**
  - Expose `GET /projects/{project_id}/search?q=...` (Viewer+) for fast hybrid lookup with 0 LLM calls.
  - Expose `POST /projects/{project_id}/reindex` (Editor+, returns `202 Accepted`) to backfill or reconcile any sections missed by a crash, outage, or embedding model change.
- **Hybrid retrieval:** Inside one read transaction, run `SET LOCAL hnsw.iterative_scan = strict_order` alongside `WHERE project_id = :pid AND model_name = :model` for the vector leg, and an `OR`-joined `'simple'` `tsquery` (keeping `snake_case` terms grouped as phrases) for the `chunk_tsv` GIN leg. Merge with RRF (`k=60`), deduplicate by `section_id`, and return full parent `doc_sections` rows.

## Why it's designed this way

- **Same `GEMINI_API_KEY`, separate quota:** `gemini-embedding-001` shares the API key I already have for Gemini LLM, but Google tracks RPM/TPM/RPD per model — so embeddings don't eat into LLM generation quota, and I don't have to host a 1.2 GB local PyTorch model on free-tier server RAM.
- **Capping concurrency at `2`:** Multi-file Markdown imports can create dozens of sections in one upload. Without a semaphore, firing one request per section would immediately hit free-tier `429` rate limits.
- **Chunk sizes matched to real docs:** At 1,600 target / 2,400 max, roughly 90% of our own sections fit in a single chunk (0 overlap), and even the biggest table (`1,770` chars) stays completely intact in one piece.
- **Reusing unchanged vectors without a new column:** Comparing `(chunk_text, model_name)` against existing rows for that section lets edits and `/reindex` skip unchanged chunks with zero schema changes and zero wasted API calls.
- **`doc_sections.version` as a fencing token:** If a user saves v1 and quickly saves v2, v1's embedding call might finish after v2. Checking `version == expected_version` under `FOR UPDATE` drops the stale v1 write cleanly.
- **`OR` instead of `AND` for keyword search:** In Postgres, `websearch_to_tsquery` uses `AND` by default, so one extra word in a query kills all keyword hits. Joining escaped terms with `|` (while keeping `snake_case` identifiers grouped as `<->` phrases) lets the exact symbol leg catch partial matches while RRF still ranks dual hits highest.
- **Iterative HNSW scan:** Without `hnsw.iterative_scan = strict_order`, another project with closer decoy vectors can cause HNSW post-filtering to return fewer than `LIMIT` rows (even `0`).

## Other options considered

- **Running `Qwen3-Embedding-0.6B` locally on the backend:** Free locally, but too heavy (~1.2–1.6 GB RAM) for small free-tier hosts. Keeping `EmbeddingProvider` pluggable lets me swap later via `.env`.
- **Synchronous embedding inside `POST /documents/import` and `PATCH /sections`:** Simpler, but slows down saves (`N.F.R.2`) and breaks editing whenever Gemini is rate-limiting or down (`N.F.R.3`).
- **Storing metadata in a JSONB blob on `section_chunks`:** Copies data that Postgres already has; renaming a doc or toggling `sync_mode` to `manual` would go stale immediately.
- **Naive fixed character splitting:** Slices right through code fences and Markdown tables.

## Trade-offs

- **In-memory `BackgroundTasks` can drop work on a server restart:** That's fine for now because `section_chunks` is just a derived index and `POST /projects/{id}/reindex` rebuilds anything missing. If it ever matters more, I can add a `last_indexed_version` column or a DB-backed queue later.
- **Model switch needs a reindex:** Because search filters by `WHERE model_name = :active_model`, changing `EMBEDDING_MODEL` returns empty vector matches until `POST /projects/{id}/reindex` finishes (prevents mixing incompatible vector spaces).
- **Manual L2 normalization adds a few lines of code:** Required for truncated `gemini-embedding-001` vectors so cosine distance stays accurate.

