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
    initial_token_balance: int = 10000

    github_client_id: str = ""
    github_client_secret: str = ""
    google_client_id: str = ""
    google_client_secret: str = ""

    model_config = SettingsConfigDict(
        env_file=ROOT_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


settings = Settings()
