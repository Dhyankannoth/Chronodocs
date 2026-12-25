from functools import lru_cache

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.config import settings
from app.db.session import AsyncSessionLocal
from app.rag.embeddings import (
    EmbeddingProvider,
    FakeEmbeddingProvider,
    GeminiEmbeddingProvider,
)


@lru_cache(maxsize=8)
def _build_embedding_provider(
    provider_name: str,
    api_key: str,
    model: str,
    dimensions: int,
    timeout_seconds: float,
    max_retries: int,
    max_batch_size: int,
    max_concurrency: int,
) -> EmbeddingProvider:
    normalized = provider_name.strip().lower()
    if normalized == "fake":
        return FakeEmbeddingProvider(model_name=model, dimensions=dimensions)
    if normalized == "gemini":
        return GeminiEmbeddingProvider(
            api_key=api_key,
            model=model,
            dimensions=dimensions,
            timeout_seconds=timeout_seconds,
            max_retries=max_retries,
            max_batch_size=max_batch_size,
            max_concurrency=max_concurrency,
        )
    raise ValueError(f"Unsupported EMBEDDING_PROVIDER: {provider_name!r}")


def get_embedding_provider() -> EmbeddingProvider:
    return _build_embedding_provider(
        settings.embedding_provider,
        settings.gemini_api_key,
        settings.embedding_model,
        settings.embedding_dimensions,
        settings.embedding_timeout_seconds,
        settings.embedding_max_retries,
        settings.embedding_max_batch_size,
        settings.embedding_max_concurrency,
    )


def get_indexing_session_factory() -> async_sessionmaker[AsyncSession]:
    return AsyncSessionLocal
