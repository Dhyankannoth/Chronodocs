import asyncio
import json
import math

import httpx
import pytest

from app.rag.embeddings import (
    EmbeddingError,
    EmbeddingTransientError,
    EmbeddingValidationError,
    FakeEmbeddingProvider,
    GeminiEmbeddingProvider,
    normalize_l2,
)


def _norm(vec: list[float]) -> float:
    return math.sqrt(sum(v * v for v in vec))


def _cosine(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def _raw_vec(seed: float, dims: int = 1024) -> list[float]:
    return [seed + (i % 7) * 0.1 for i in range(dims)]


def test_normalize_l2_enforces_unit_norm_and_rejects_bad_vectors():
    unit = normalize_l2([3.0, 4.0] + [0.0] * 1022, expected_dims=1024)
    assert len(unit) == 1024
    assert abs(_norm(unit) - 1.0) < 1e-6
    assert abs(unit[0] - 0.6) < 1e-6
    assert abs(unit[1] - 0.8) < 1e-6

    with pytest.raises(EmbeddingValidationError):
        normalize_l2([1.0, 2.0], expected_dims=1024)

    with pytest.raises(EmbeddingValidationError):
        normalize_l2([float("nan")] + [1.0] * 1023, expected_dims=1024)

    with pytest.raises(EmbeddingValidationError):
        normalize_l2([float("inf")] + [1.0] * 1023, expected_dims=1024)

    with pytest.raises(EmbeddingValidationError):
        normalize_l2([0.0] * 1024, expected_dims=1024)


async def test_gemini_embed_documents_batches_requests_and_l2_normalizes():
    seen_requests: list[tuple[str, dict]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        seen_requests.append((request.url.path, body))
        embeddings = [{"values": _raw_vec(float(idx + 1))} for idx in range(len(body["requests"]))]
        return httpx.Response(200, json={"embeddings": embeddings})

    provider = GeminiEmbeddingProvider(
        api_key="test-key",
        model="gemini-embedding-001",
        dimensions=1024,
        max_batch_size=32,
        max_concurrency=2,
        transport=httpx.MockTransport(handler),
    )

    texts = [f"chunk {i}" for i in range(35)]
    vectors = await provider.embed_documents(texts)

    assert len(vectors) == 35
    assert len(seen_requests) == 2
    assert len(seen_requests[0][1]["requests"]) == 32
    assert len(seen_requests[1][1]["requests"]) == 3

    for path, body in seen_requests:
        assert path.endswith("/models/gemini-embedding-001:batchEmbedContents")
        for req_item in body["requests"]:
            assert req_item["model"] == "models/gemini-embedding-001"
            assert req_item["taskType"] == "RETRIEVAL_DOCUMENT"
            assert req_item["outputDimensionality"] == 1024

    for vec in vectors:
        assert len(vec) == 1024
        assert abs(_norm(vec) - 1.0) < 1e-6


async def test_gemini_embed_query_uses_retrieval_query_task_type():
    captured: dict = {}

    async def handler(request: httpx.Request) -> httpx.Response:
        captured["path"] = request.url.path
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(200, json={"embedding": {"values": _raw_vec(2.0)}})

    provider = GeminiEmbeddingProvider(
        api_key="test-key",
        transport=httpx.MockTransport(handler),
    )
    vec = await provider.embed_query("how does optimistic locking work")

    assert captured["path"].endswith("/models/gemini-embedding-001:embedContent")
    assert captured["body"]["taskType"] == "RETRIEVAL_QUERY"
    assert captured["body"]["outputDimensionality"] == 1024
    assert len(vec) == 1024
    assert abs(_norm(vec) - 1.0) < 1e-6


async def test_gemini_retries_429_and_503_honoring_retry_after_and_raises_on_exhaustion():
    attempts = 0

    async def flaky_handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, headers={"Retry-After": "0"}, json={"error": "rate limit"})
        if attempts == 2:
            return httpx.Response(503, json={"error": "unavailable"})
        return httpx.Response(200, json={"embedding": {"values": _raw_vec(1.5)}})

    provider = GeminiEmbeddingProvider(
        api_key="test-key",
        max_retries=2,
        transport=httpx.MockTransport(flaky_handler),
    )
    vec = await provider.embed_query("retry test")
    assert attempts == 3
    assert abs(_norm(vec) - 1.0) < 1e-6

    fail_attempts = 0

    async def always_503(request: httpx.Request) -> httpx.Response:
        nonlocal fail_attempts
        fail_attempts += 1
        return httpx.Response(503, json={"error": "down"})

    failing_provider = GeminiEmbeddingProvider(
        api_key="test-key",
        max_retries=2,
        transport=httpx.MockTransport(always_503),
    )
    with pytest.raises(EmbeddingTransientError):
        await failing_provider.embed_query("still down")
    assert fail_attempts == 3


async def test_gemini_fails_fast_on_4xx_and_invalid_response_payloads():
    attempts = 0

    async def bad_key_handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(401, json={"error": "unauthorized"})

    provider = GeminiEmbeddingProvider(
        api_key="bad-key",
        max_retries=2,
        transport=httpx.MockTransport(bad_key_handler),
    )
    with pytest.raises(EmbeddingError):
        await provider.embed_query("auth fail")
    assert attempts == 1

    async def wrong_count_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"embeddings": [{"values": _raw_vec(1.0)}]})

    bad_count_provider = GeminiEmbeddingProvider(
        api_key="test-key",
        transport=httpx.MockTransport(wrong_count_handler),
    )
    with pytest.raises(EmbeddingValidationError):
        await bad_count_provider.embed_documents(["a", "b"])

    async def wrong_dim_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"embedding": {"values": [1.0, 2.0, 3.0]}})

    bad_dim_provider = GeminiEmbeddingProvider(
        api_key="test-key",
        transport=httpx.MockTransport(wrong_dim_handler),
    )
    with pytest.raises(EmbeddingValidationError):
        await bad_dim_provider.embed_query("bad dims")


async def test_gemini_semaphore_caps_peak_concurrent_requests():
    in_flight = 0
    peak_in_flight = 0

    async def slow_handler(request: httpx.Request) -> httpx.Response:
        nonlocal in_flight, peak_in_flight
        body = json.loads(request.content.decode("utf-8"))
        in_flight += 1
        peak_in_flight = max(peak_in_flight, in_flight)
        try:
            await asyncio.sleep(0.05)
            embeddings = [{"values": _raw_vec(1.0)} for _ in body["requests"]]
            return httpx.Response(200, json={"embeddings": embeddings})
        finally:
            in_flight -= 1

    provider = GeminiEmbeddingProvider(
        api_key="test-key",
        max_batch_size=1,
        max_concurrency=2,
        transport=httpx.MockTransport(slow_handler),
    )
    vectors = await provider.embed_documents([f"doc {i}" for i in range(6)])

    assert len(vectors) == 6
    assert peak_in_flight <= 2
    assert peak_in_flight == 2


async def test_fake_embedding_provider_is_deterministic_unit_norm_and_preserves_overlap():
    provider = FakeEmbeddingProvider()
    a1 = await provider.embed_query("optimistic locking expected_version conflict")
    a2 = await provider.embed_query("optimistic locking expected_version conflict")
    b = await provider.embed_documents(["optimistic locking prevents expected_version overwrites"])
    c = await provider.embed_documents(["purple bananas dancing in the rain"])

    assert a1 == a2
    assert len(a1) == 1024
    assert abs(_norm(a1) - 1.0) < 1e-6
    assert _cosine(a1, b[0]) > _cosine(a1, c[0])


async def test_gemini_embed_documents_splits_batches_by_max_batch_tokens():
    seen_batches: list[list[str]] = []
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    def _vec_for_index(idx: int) -> list[float]:
        vec = [0.0] * 1024
        vec[idx] = 1.0
        return vec

    async def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        batch_texts = [item["content"]["parts"][0]["text"] for item in body["requests"]]
        seen_batches.append(batch_texts)
        embeddings = []
        for text in batch_texts:
            idx = int(text.split(" ", 1)[0].split("-", 1)[1])
            embeddings.append({"values": _vec_for_index(idx)})
        return httpx.Response(200, json={"embeddings": embeddings})

    provider = GeminiEmbeddingProvider(
        api_key="test-key",
        max_batch_size=32,
        max_batch_tokens=4000,
        sleep_fn=fake_sleep,
        transport=httpx.MockTransport(handler),
    )

    texts = [f"doc-{i} " + ("alpha " * 1000) for i in range(8)]
    vectors = await provider.embed_documents(texts)

    assert len(vectors) == 8
    assert len(seen_batches) >= 4
    for batch in seen_batches:
        assert sum(len(t) for t in batch) / 4 <= 4000
    for idx, vec in enumerate(vectors):
        assert len(vec) == 1024
        assert abs(_norm(vec) - 1.0) < 1e-6
        assert abs(vec[idx] - 1.0) < 1e-6


async def test_gemini_embed_documents_paces_between_batches_using_sleep_fn():
    recorded_sleeps: list[float] = []
    events: list[str] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)
        events.append(f"sleep:{delay}")

    async def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        events.append("batch")
        embeddings = [{"values": _raw_vec(1.0)} for _ in body["requests"]]
        return httpx.Response(200, json={"embeddings": embeddings})

    provider = GeminiEmbeddingProvider(
        api_key="test-key",
        max_batch_size=2,
        batch_delay_seconds=1.25,
        sleep_fn=fake_sleep,
        transport=httpx.MockTransport(handler),
    )

    vectors = await provider.embed_documents([f"short {i}" for i in range(6)])
    assert len(vectors) == 6
    assert recorded_sleeps == [1.25, 1.25]
    assert events == ["batch", "sleep:1.25", "batch", "sleep:1.25", "batch"]

    recorded_sleeps.clear()
    single_batch = await provider.embed_documents(["only one", "two"])
    assert len(single_batch) == 2
    assert recorded_sleeps == []


async def test_gemini_embeddings_retries_429_and_503_with_exponential_backoff_and_retry_after():
    attempts = 0
    backoff_sleeps: list[float] = []

    async def fake_backoff_sleep(delay: float) -> None:
        backoff_sleeps.append(delay)

    async def backoff_handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(503, json={"error": {"code": 503, "message": "busy"}})
        if attempts == 2:
            return httpx.Response(429, json={"error": {"code": 429, "message": "rate limit"}})
        if attempts == 3:
            return httpx.Response(503, json={"error": {"code": 503, "message": "still busy"}})
        return httpx.Response(200, json={"embedding": {"values": _raw_vec(1.5)}})

    provider = GeminiEmbeddingProvider(
        api_key="test-key",
        max_retries=3,
        sleep_fn=fake_backoff_sleep,
        transport=httpx.MockTransport(backoff_handler),
    )

    vec = await provider.embed_query("backoff check")
    assert attempts == 4
    assert abs(_norm(vec) - 1.0) < 1e-6
    assert len(backoff_sleeps) == 3
    assert backoff_sleeps[0] >= 1.0
    assert backoff_sleeps[1] >= backoff_sleeps[0]
    assert max(backoff_sleeps) >= 2.0

    ra_attempts = 0
    ra_sleeps: list[float] = []

    async def fake_ra_sleep(delay: float) -> None:
        ra_sleeps.append(delay)

    async def retry_after_handler(request: httpx.Request) -> httpx.Response:
        nonlocal ra_attempts
        ra_attempts += 1
        if ra_attempts == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "7"},
                json={"error": {"code": 429, "message": "wait 7"}},
            )
        if ra_attempts == 2:
            return httpx.Response(
                429,
                headers={"Retry-After": "120"},
                json={"error": {"code": 429, "message": "wait 120"}},
            )
        return httpx.Response(200, json={"embedding": {"values": _raw_vec(2.0)}})

    ra_provider = GeminiEmbeddingProvider(
        api_key="test-key",
        max_retries=2,
        sleep_fn=fake_ra_sleep,
        transport=httpx.MockTransport(retry_after_handler),
    )

    ra_vec = await ra_provider.embed_query("retry-after check")
    assert ra_attempts == 3
    assert abs(_norm(ra_vec) - 1.0) < 1e-6
    assert ra_sleeps == [7.0, 60.0]

