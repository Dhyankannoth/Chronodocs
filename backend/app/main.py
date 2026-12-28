from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.auth.router import router as auth_router
from app.config import settings
from app.documents.router import router as documents_router
from app.generation.router import router as generation_router
from app.projects.router import router as projects_router
from app.rag.router import router as rag_router
from app.usage.router import router as usage_router
from app.webhooks.router import router as webhooks_router

app = FastAPI(title="Chronodoc API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.frontend_url],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router)
app.include_router(projects_router)
app.include_router(documents_router)
app.include_router(rag_router)
app.include_router(generation_router)
app.include_router(usage_router)
app.include_router(webhooks_router)


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}
