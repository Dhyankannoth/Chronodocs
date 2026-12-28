# Hybrid Search and RAG Indexing

RAG in Chronodoc isn't a chatbot over docs. It powers three specific jobs: matching pushed code diffs to affected `auto` sections, grabbing up to 3 sibling sections when regenerating one section, and giving users fast keyword + semantic search inside a project (`0` LLM tokens).

Related ADR: [0006-RAG-indexing-and-hybrid-retrieval.md](../ADR/0006-RAG-indexing-and-hybrid-retrieval.md). Learning notes: [01-embedding-hosting-and-ram.md](../Learnings/rag-and-search/01-embedding-hosting-and-ram.md), [02-hnsw-filtering-and-project-boundaries.md](../Learnings/rag-and-search/02-hnsw-filtering-and-project-boundaries.md), [03-hybrid-retrieval-and-fts.md](../Learnings/rag-and-search/03-hybrid-retrieval-and-fts.md), and [04-chunking-fencing-and-postgres-fts-quirks.md](../Learnings/rag-and-search/04-chunking-fencing-and-postgres-fts-quirks.md).

## Architecture

```mermaid
flowchart TB
    subgraph Write["Commit-first write and background indexing"]
        A["Import, create/edit section,\nrestore, or approve update"] --> B["Commit doc_sections +\nsection_revisions immediately"]
        B --> C["FastAPI BackgroundTasks\n(own short DB session)"]
        C --> D["Chunk section\n(1600 target / 2400 cap /\n180 prose overlap + breadcrumb)"]
        D --> E["Reuse unchanged vectors\n(same chunk_text + model_name)"]
        E --> F["gemini-embedding-001\n(1024 dims, L2 norm, Semaphore(2))"]
        F --> G["FOR UPDATE: check\nversion == expected_version,\nreplace section_chunks"]
    end

    subgraph Read["Hybrid search (0 LLM calls)"]
        Q["GET /projects/{id}/search\n(or webhook diff matcher)"] --> V["Dense HNSW vector leg\nhnsw.iterative_scan = strict_order"]
        Q --> K["Lexical GIN FTS leg\nOR-joined 'simple' tsquery"]
        V --> M["RRF merge (k=60)\n+ group by section_id"]
        K --> M
        M --> J["JOIN live documents &\ndoc_sections (sync_mode, version)"]
    end
```

## Key details

- **Commit-first, disposable projection:** Document saves and imports commit right away so editing stays fast (`N.F.R.2`) and survives embedding outages (`N.F.R.3`). `section_chunks` is just a derived read model that can always be rebuilt via `POST /projects/{id}/reindex` (`202 Accepted`, Editor+).
- **Markdown-aware chunking:** Splits `doc_sections` using `markdown-it-py` `token.map` block boundaries with a **1,600-char target**, **2,400-char hard cap**, and **~180-char prose-only overlap** inside multi-chunk sections (no overlap across sections, never slicing normal tables or code fences). Oversized code fences over 2,400 chars split cleanly with balanced opening/closing fence lines. Each chunk starts with `Document: <title> | Section: <heading>\n\n`.
- **Embeddings:** Uses `gemini-embedding-001` behind an `EmbeddingProvider` protocol (`outputDimensionality=1024`, separate `RETRIEVAL_DOCUMENT` / `RETRIEVAL_QUERY` task types, manual L2 normalization, NaN/Inf/zero-norm checks, batch size 32, retries honoring `Retry-After`, concurrency capped at `asyncio.Semaphore(2)`). Reuses existing stored vectors whenever `(chunk_text, model_name)` didn't change. Tests and CI swap in `FakeEmbeddingProvider`.
- **Version fencing:** Before writing chunks, the worker locks the `doc_sections` row (`FOR UPDATE`) and checks `version == expected_version`. If a newer edit landed while the slow embed HTTP call was running, the stale write is dropped cleanly.
- **Why hybrid (vector + lexical):**
  - Dense HNSW uses `SET LOCAL hnsw.iterative_scan = strict_order` with `WHERE project_id = :pid AND model_name = :model` so another project's closer vectors can't crowd out results.
  - Lexical GIN (`to_tsvector('simple', chunk_text)`) uses an `OR`-joined `'simple'` `tsquery` (keeping `snake_case` identifiers grouped as `<->` phrases) instead of `websearch_to_tsquery`'s `AND`, so exact constants and function names match even when a query includes extra words.
  - Both legs merge via **Reciprocal Rank Fusion (RRF, `k=60`)**, deduplicated by `section_id`, joined live to `documents` and `doc_sections` so renames and `sync_mode` toggles take effect immediately.

## Routes

| Method | Path | Role | Notes |
| --- | --- | --- | --- |
| `GET` | `/projects/{id}/search?q=&limit=&sync_mode=&min_score=` | Viewer+ | Blank queries rejected; returns ranked sections |
| `POST` | `/projects/{id}/reindex` | Editor+ | Returns `202 Accepted`; rebuilds project chunks in background |

## Frontend

- `SearchModal` (`Ctrl+K` / `Cmd+K` or top-bar search button) debounces input (`200 ms`), lets users filter `All` / `Auto` / `Manual`, shows ranked hits with score and `SyncModeDot`, and jumps straight to `/projects/:id/docs/:docId#section-:sectionId`.
- `ReindexCard` in Project Settings (Editor+) triggers `POST /reindex` and displays confirmation or error feedback.
