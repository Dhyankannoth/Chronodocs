from collections.abc import Callable
from functools import lru_cache

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.dependencies import get_token_cipher
from app.config import settings
from app.db.session import AsyncSessionLocal
from app.generation.github import (
    GitHubClientProtocol,
    GitHubRepoClient,
    verify_project_owner_repo,
)
from app.generation.llm import FakeLLMProvider, GeminiLLMProvider, LLMProvider

__all__ = [
    "get_generation_session_factory",
    "get_github_client_factory",
    "get_llm_provider",
    "get_repo_ownership_verifier",
    "get_token_cipher",
]


def _default_github_client_factory(access_token: str) -> GitHubClientProtocol:
    return GitHubRepoClient(access_token=access_token)


def get_github_client_factory() -> Callable[[str], GitHubClientProtocol]:
    return _default_github_client_factory


def get_repo_ownership_verifier():
    return verify_project_owner_repo


def _parse_fallback_models(raw: str) -> tuple[str, ...]:
    return tuple(item.strip() for item in raw.split(",") if item.strip())


@lru_cache(maxsize=8)
def _build_llm_provider(
    provider_name: str,
    api_key: str,
    model: str,
    plan_model: str,
    fallback_models: tuple[str, ...],
    timeout_seconds: float,
    max_retries: int,
    backoff_base_seconds: float,
    backoff_max_seconds: float,
    cooldown_seconds: float,
) -> LLMProvider:
    normalized = provider_name.strip().lower()
    if normalized == "fake":
        return FakeLLMProvider(model_name=model)
    if normalized == "gemini":
        return GeminiLLMProvider(
            api_key=api_key,
            model=model,
            plan_model=plan_model.strip() or None,
            fallback_models=fallback_models,
            timeout_seconds=timeout_seconds,
            max_retries=max_retries,
            backoff_base_seconds=backoff_base_seconds,
            backoff_max_seconds=backoff_max_seconds,
            cooldown_seconds=cooldown_seconds,
        )
    raise ValueError(f"Unsupported LLM_PROVIDER: {provider_name!r}")


def get_llm_provider() -> LLMProvider:
    return _build_llm_provider(
        settings.llm_provider,
        settings.gemini_api_key,
        settings.gemini_model,
        settings.gemini_plan_model,
        _parse_fallback_models(settings.gemini_fallback_models),
        settings.llm_timeout_seconds,
        settings.llm_max_retries,
        settings.llm_backoff_base_seconds,
        settings.llm_backoff_max_seconds,
        settings.llm_cooldown_seconds,
    )


def get_generation_session_factory() -> async_sessionmaker[AsyncSession]:
    return AsyncSessionLocal
