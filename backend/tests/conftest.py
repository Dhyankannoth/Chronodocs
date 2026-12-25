import asyncio
import sys
from collections.abc import AsyncGenerator, Callable, Coroutine
from typing import Any

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.auth.security import TokenCipher
from app.auth.service import create_session
from app.config import settings
from app.db.models import Project, ProjectCollaborator, User
from app.db.session import get_db
from app.generation.dependencies import (
    get_generation_session_factory,
    get_llm_provider,
    get_repo_ownership_verifier,
    get_token_cipher,
)
from app.generation.llm import FakeLLMProvider
from app.main import app
from app.rag.dependencies import get_embedding_provider, get_indexing_session_factory
from app.rag.embeddings import FakeEmbeddingProvider
from app.webhooks.dependencies import get_webhook_session_factory

if sys.platform == "win32":
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())


@pytest.fixture(autouse=True)
async def _default_rag_test_overrides() -> AsyncGenerator[None, None]:
    engine = create_async_engine(settings.database_url, poolclass=NullPool)
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    fake_provider = FakeEmbeddingProvider(model_name=settings.embedding_model)
    fake_llm = FakeLLMProvider()
    ephemeral_cipher = TokenCipher(Fernet.generate_key().decode("ascii"))

    app.dependency_overrides[get_embedding_provider] = lambda: fake_provider
    app.dependency_overrides[get_indexing_session_factory] = lambda: session_factory
    app.dependency_overrides[get_generation_session_factory] = lambda: session_factory
    app.dependency_overrides[get_webhook_session_factory] = lambda: session_factory
    app.dependency_overrides[get_llm_provider] = lambda: fake_llm
    app.dependency_overrides[get_token_cipher] = lambda: ephemeral_cipher
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_embedding_provider, None)
        app.dependency_overrides.pop(get_indexing_session_factory, None)
        app.dependency_overrides.pop(get_generation_session_factory, None)
        app.dependency_overrides.pop(get_webhook_session_factory, None)
        app.dependency_overrides.pop(get_llm_provider, None)
        app.dependency_overrides.pop(get_token_cipher, None)
        await engine.dispose()


@pytest.fixture
def cipher() -> TokenCipher:
    return TokenCipher(Fernet.generate_key().decode("ascii"))


@pytest.fixture
async def db_conn() -> AsyncGenerator[AsyncConnection, None]:
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    async with engine.connect() as conn:
        trans = await conn.begin()
        try:
            yield conn
        finally:
            await trans.rollback()
    await engine.dispose()


@pytest.fixture
async def db_session(db_conn: AsyncConnection) -> AsyncGenerator[AsyncSession, None]:
    session = AsyncSession(
        bind=db_conn,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )
    try:
        yield session
    finally:
        await session.close()


@pytest.fixture
def make_user(db_session: AsyncSession) -> Callable[..., Coroutine[Any, Any, User]]:
    async def _make(
        email: str,
        name: str = "Test User",
        token_balance: int = 0,
    ) -> User:
        user = User(email=email.strip().lower(), name=name, token_balance=token_balance)
        db_session.add(user)
        await db_session.commit()
        return user

    return _make


@pytest.fixture
def make_project(db_session: AsyncSession) -> Callable[..., Coroutine[Any, Any, Project]]:
    async def _make(
        owner: User,
        name: str = "Demo Project",
        github_repo_url: str | None = None,
        default_branch: str = "main",
    ) -> Project:
        project = Project(
            created_by=owner.id,
            name=name,
            github_repo_url=github_repo_url,
            default_branch=default_branch,
        )
        db_session.add(project)
        await db_session.flush()
        db_session.add(
            ProjectCollaborator(project_id=project.id, user_id=owner.id, role="owner")
        )
        await db_session.commit()
        return project

    return _make


@pytest.fixture
def add_member(db_session: AsyncSession) -> Callable[..., Coroutine[Any, Any, ProjectCollaborator]]:
    async def _add(project: Project, user: User, role: str) -> ProjectCollaborator:
        collab = ProjectCollaborator(project_id=project.id, user_id=user.id, role=role)
        db_session.add(collab)
        await db_session.commit()
        return collab

    return _add


@pytest.fixture
async def auth_client_factory(db_conn: AsyncConnection, db_session: AsyncSession):
    async def _make(user: User | None = None) -> httpx.AsyncClient:
        async def override_db() -> AsyncGenerator[AsyncSession, None]:
            req_session = AsyncSession(
                bind=db_conn,
                expire_on_commit=False,
                join_transaction_mode="create_savepoint",
            )
            try:
                yield req_session
            finally:
                await req_session.close()

        async def _noop_verifier(*args: Any, **kwargs: Any) -> None:
            return None

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides.setdefault(get_repo_ownership_verifier, lambda: _noop_verifier)
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            follow_redirects=False,
        )
        if user is not None:
            raw_token = await create_session(db_session, user.id)
            await db_session.commit()
            client.cookies.set(settings.session_cookie_name, raw_token)
        return client

    yield _make
    app.dependency_overrides.clear()
