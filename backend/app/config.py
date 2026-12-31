from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://chronodoc:chronodoc_local_dev@localhost:5433/chronodoc"
    encryption_keys: str = ""
    session_cookie_name: str = "chronodoc_session"
    oauth_state_cookie_name: str = "chronodoc_oauth_state"
    session_ttl_days: int = 7
    oauth_state_ttl_seconds: int = 600
    cookie_secure: bool = False
    frontend_url: str = "http://localhost:5173"
    backend_url: str = "http://localhost:8000"
    initial_token_balance: int = 50000

    github_client_id: str = ""
    github_client_secret: str = ""
    google_client_id: str = ""
    google_client_secret: str = ""

    gemini_api_key: str = ""
    llm_provider: str = "gemini"
    gemini_model: str = "gemini-3.5-flash-lite"
    gemini_plan_model: str = ""
    gemini_fallback_models: str = ""
    llm_timeout_seconds: float = 60.0
    llm_max_retries: int = 3
    llm_backoff_base_seconds: float = 2.0
    llm_backoff_max_seconds: float = 16.0
    llm_cooldown_seconds: float = 120.0
    llm_doc_pacing_seconds: float = 4.0
    llm_doc_pacing_threshold: int = 3
    llm_max_chars_per_doc: int = 48000
    full_gen_max_token_cap: int = 25000
    section_regen_max_token_cap: int = 4000
    stale_job_timeout_seconds: int = 900

    webhook_sync_max_token_cap: int = 6000
    webhook_max_sections_per_push: int = 5
    webhook_min_cosine_similarity: float = 0.35

    embedding_provider: str = "gemini"
    embedding_model: str = "gemini-embedding-001"
    embedding_dimensions: int = 1024
    embedding_timeout_seconds: float = 15.0
    embedding_max_retries: int = 2
    embedding_backoff_base_seconds: float = 2.0
    embedding_backoff_max_seconds: float = 30.0
    embedding_max_concurrency: int = 2
    embedding_max_batch_size: int = 32
    embedding_max_batch_tokens: int = 6000
    embedding_batch_delay_seconds: float = 15.0

    model_config = SettingsConfigDict(
        env_file=ROOT_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
