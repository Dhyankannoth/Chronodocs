import asyncio
import hashlib
import math
import re
from collections.abc import Sequence
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Protocol

import httpx

_TOKEN_RE = re.compile(r"[a-z0-9_]+")
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})


class EmbeddingError(Exception):
    """Base error for embedding provider failures."""


class EmbeddingTransientError(EmbeddingError):
    """Raised on retryable network, timeout, rate-limit, or 5xx failures."""


class EmbeddingValidationError(EmbeddingError):
    """Raised when an embedding response fails schema or numeric validation."""


class EmbeddingProvider(Protocol):
    model_name: str
    dimensions: int

    async def embed_documents(self, texts: list[str]) -> list[list[float]]: ...

    async def embed_query(self, query: str) -> list[float]: ...


def normalize_l2(values: Sequence[float], expected_dims: int = 1024) -> list[float]:
    if not isinstance(values, Sequence) or isinstance(values, (str, bytes)):
        raise EmbeddingValidationError("Embedding vector must be a sequence of numbers")
    if len(values) != expected_dims:
        raise EmbeddingValidationError(
            f"Expected embedding dimension {expected_dims}, got {len(values)}"
        )

    floats: list[float] = []
    sq_sum = 0.0
    for idx, raw in enumerate(values):
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            raise EmbeddingValidationError(
                f"Embedding value at index {idx} is not numeric"
            )
        val = float(raw)
        if not math.isfinite(val):
            raise EmbeddingValidationError(
                f"Embedding value at index {idx} is not finite ({val})"
            )
        floats.append(val)
        sq_sum += val * val

    norm = math.sqrt(sq_sum)
    if norm <= 0.0 or not math.isfinite(norm):
        raise EmbeddingValidationError("Embedding vector has zero or invalid norm")

    return [val / norm for val in floats]


def _parse_retry_after(header_value: str | None) -> float | None:
    if header_value is None:
        return None
    stripped = header_value.strip()
    if not stripped:
        return None
    try:
        seconds = float(stripped)
    except ValueError:
        try:
            retry_dt = parsedate_to_datetime(stripped)
        except (TypeError, ValueError):
            return None
        if retry_dt.tzinfo is None:
            retry_dt = retry_dt.replace(tzinfo=timezone.utc)
        seconds = (retry_dt - datetime.now(timezone.utc)).total_seconds()
    return min(60.0, max(0.0, seconds))


class GeminiEmbeddingProvider:
    def __init__(
        self,
        *,
        api_key: str,
        model: str = "gemini-embedding-001",
        dimensions: int = 1024,
        timeout_seconds: float = 15.0,
        max_retries: int = 2,
        max_batch_size: int = 32,
        max_concurrency: int = 2,
        base_url: str = "https://generativelanguage.googleapis.com/v1beta",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        if not api_key:
            raise EmbeddingError("GEMINI_API_KEY is required for GeminiEmbeddingProvider")
        if dimensions <= 0:
            raise ValueError("dimensions must be positive")
        if max_batch_size <= 0:
            raise ValueError("max_batch_size must be positive")
        if max_concurrency <= 0:
            raise ValueError("max_concurrency must be positive")
        if max_retries < 0:
            raise ValueError("max_retries cannot be negative")

        self._api_key = api_key
        self.model_name = model
        self.dimensions = dimensions
        self._timeout = httpx.Timeout(timeout_seconds)
        self._max_retries = max_retries
        self._max_batch_size = max_batch_size
        self._semaphore = asyncio.Semaphore(max_concurrency)
        self._base_url = base_url.rstrip("/")
        self._transport = transport

    def _model_resource(self) -> str:
        return self.model_name if self.model_name.startswith("models/") else f"models/{self.model_name}"

    async def _post_json(
        self,
        client: httpx.AsyncClient,
        path: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        url = f"{self._base_url}{path}"
        headers = {"x-goog-api-key": self._api_key}
        last_exc: Exception | None = None

        for attempt in range(self._max_retries + 1):
            try:
                async with self._semaphore:
                    response = await client.post(url, headers=headers, json=payload)
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last_exc = exc
                if attempt >= self._max_retries:
                    raise EmbeddingTransientError(
                        f"Gemini embedding request failed after {attempt + 1} attempts: {exc}"
                    ) from exc
                await asyncio.sleep(min(2.0, 0.05 * (2**attempt)))
                continue

            status_code = response.status_code
            if status_code == 200:
                try:
                    data = response.json()
                except ValueError as exc:
                    raise EmbeddingValidationError(
                        "Gemini embedding response was not valid JSON"
                    ) from exc
                if not isinstance(data, dict):
                    raise EmbeddingValidationError(
                        "Gemini embedding response root must be a JSON object"
                    )
                return data

            if status_code in _RETRYABLE_STATUS_CODES or 500 <= status_code < 600:
                if attempt >= self._max_retries:
                    raise EmbeddingTransientError(
                        f"Gemini embedding API returned HTTP {status_code} after {attempt + 1} attempts"
                    )
                retry_after = _parse_retry_after(response.headers.get("Retry-After"))
                delay = retry_after if retry_after is not None else min(2.0, 0.05 * (2**attempt))
                await asyncio.sleep(delay)
                continue

            raise EmbeddingError(
                f"Gemini embedding API returned non-retryable HTTP {status_code}"
            )

        raise EmbeddingTransientError(f"Gemini embedding request failed: {last_exc}")

    async def _embed_batch(
        self,
        client: httpx.AsyncClient,
        batch: list[str],
    ) -> list[list[float]]:
        model_resource = self._model_resource()
        payload = {
            "requests": [
                {
                    "model": model_resource,
                    "content": {"parts": [{"text": text}]},
                    "taskType": "RETRIEVAL_DOCUMENT",
                    "outputDimensionality": self.dimensions,
                }
                for text in batch
            ]
        }
        data = await self._post_json(client, f"/{model_resource}:batchEmbedContents", payload)
        embeddings = data.get("embeddings")
        if not isinstance(embeddings, list) or len(embeddings) != len(batch):
            got = len(embeddings) if isinstance(embeddings, list) else type(embeddings).__name__
            raise EmbeddingValidationError(
                f"Expected {len(batch)} embeddings from batchEmbedContents, got {got}"
            )

        results: list[list[float]] = []
        for idx, item in enumerate(embeddings):
            if not isinstance(item, dict) or "values" not in item:
                raise EmbeddingValidationError(
                    f"Missing 'values' field in embedding item {idx}"
                )
            results.append(normalize_l2(item["values"], expected_dims=self.dimensions))
        return results

    async def embed_documents(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []

        batches = [
            texts[i : i + self._max_batch_size]
            for i in range(0, len(texts), self._max_batch_size)
        ]
        async with httpx.AsyncClient(timeout=self._timeout, transport=self._transport) as client:
            batch_results = await asyncio.gather(
                *(self._embed_batch(client, batch) for batch in batches)
            )
        return [vec for group in batch_results for vec in group]

    async def embed_query(self, query: str) -> list[float]:
        model_resource = self._model_resource()
        payload = {
            "model": model_resource,
            "content": {"parts": [{"text": query}]},
            "taskType": "RETRIEVAL_QUERY",
            "outputDimensionality": self.dimensions,
        }
        async with httpx.AsyncClient(timeout=self._timeout, transport=self._transport) as client:
            data = await self._post_json(client, f"/{model_resource}:embedContent", payload)

        embedding = data.get("embedding")
        if not isinstance(embedding, dict) or "values" not in embedding:
            raise EmbeddingValidationError("Missing 'embedding.values' in embedContent response")
        return normalize_l2(embedding["values"], expected_dims=self.dimensions)


class FakeEmbeddingProvider:
    def __init__(
        self,
        model_name: str = "fake-embedding-1024",
        dimensions: int = 1024,
    ) -> None:
        if dimensions <= 0:
            raise ValueError("dimensions must be positive")
        self.model_name = model_name
        self.dimensions = dimensions

    def _hash_text(self, text: str) -> list[float]:
        vec = [0.0] * self.dimensions
        raw_tokens = _TOKEN_RE.findall(text.lower())
        tokens: list[str] = []
        for tok in raw_tokens:
            tokens.append(tok)
            if "_" in tok:
                tokens.extend(part for part in tok.split("_") if part)

        if not tokens:
            tokens = [text.lower() or "empty"]

        for tok in tokens:
            digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=32).digest()
            for slot in range(4):
                offset = slot * 5
                bucket = int.from_bytes(digest[offset : offset + 4], "big") % self.dimensions
                sign = 1.0 if (digest[offset + 4] & 1) == 0 else -1.0
                vec[bucket] += sign

        if all(v == 0.0 for v in vec):
            fallback_idx = hashlib.blake2b(text.encode("utf-8"), digest_size=4).digest()
            vec[int.from_bytes(fallback_idx, "big") % self.dimensions] = 1.0

        return normalize_l2(vec, expected_dims=self.dimensions)

    async def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [self._hash_text(text) for text in texts]

    async def embed_query(self, query: str) -> list[float]:
        return self._hash_text(query)
