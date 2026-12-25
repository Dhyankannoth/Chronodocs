from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.session import AsyncSessionLocal


def get_webhook_session_factory() -> async_sessionmaker[AsyncSession]:
    return AsyncSessionLocal
