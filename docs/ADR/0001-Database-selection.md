# ADR-0001: Choosing PostgreSQL and pgvector


## Context

For Chronodoc, most of the data we store is pretty tightly connected: users, projects, roles (`Owner`, `Editor`, `Viewer`), invite codes, doc sections, edits/versions, GitHub sync events, and token usage logs.

At the same time, we need vector embeddings so the LLM can search and match the right parts of the docs when updating them from repo changes.

A few things from [requirements.md](../requirements.md) also affected this choice:
- Role checks need to be enforced on the backend (`F.R.5`, `N.F.R.4`).
- Project limits (max 2 active), deletion limits (max 2 per month), and token deductions have to be safe against double clicks or parallel requests (`F.R.4`, `F.R.8`, `F.R.9`, `N.F.R.8`).
- Duplicate GitHub webhook events shouldn't trigger duplicate updates or charge tokens twice (`F.R.6`, `N.F.R.10`).
- Auto updates shouldn't overwrite manual edits (`F.R.10`, `F.R.11`, `N.F.R.9`).

## Decision

Use PostgreSQL as the main database and enable `pgvector` for storing and searching embeddings.

## Why Postgres + pgvector

- Almost everything in this app has clear relationships. A user owns or joins a project via an invite code, a project has doc sections, each section can be manual or automated and has history, and token logs tie back to both the user and the project. Foreign keys and unique constraints let the database catch bad states directly instead of relying only on backend code.
- Enforcing the 2-project limit, 2-deletion/month limit, and token balance needs proper transactions and locking. Postgres handles that well so two requests at the same time can't sneak past a limit.
- Unique constraints make handling duplicate GitHub webhooks straightforward (if we already handled an event ID for a project, we skip it).
- Putting `pgvector` inside Postgres means we only have to run one database instead of syncing a separate vector DB. Deleting a project also cleans up its embeddings automatically, and we can filter by `project_id` in the same query as the similarity search.
- If we need semi-structured data (like raw webhook payloads or diff metadata), `JSONB` is already built in. Full-text search is also there if we want to mix keyword search with vector search later.
- One Docker container locally, one DB URL when deploying, and good tooling (SQLAlchemy, Alembic, psycopg).

## Other options considered

- **MongoDB:** Nice for flexible schemas, but not a great fit when your data has this many relationships and strict limits/token accounting.
- **Postgres + a separate vector DB (Pinecone, Qdrant, Chroma):** Probably overkill right now. It adds another service to run, pay for, and keep in sync with project access and deletions.
- **SQLite:** Fine for tiny prototypes, not great for concurrent writes, multi-user deployments, or vector search.

## Trade-offs

- Keeping everything in one DB is much simpler to build and debug, and we get strong consistency for free.
- On the downside, vector indexes like HNSW take up RAM and might need tuning as data grows.
- If the app ever gets to tens of millions of vectors, we'd probably have to split vectors into their own service.
- Whatever Postgres host we pick later needs to support `pgvector` (locally we just use the `pgvector/pgvector` Docker image).
