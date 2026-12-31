import json

import httpx
import pytest

from app.generation.llm import (
    GeminiLLMProvider,
    LLMError,
    LLMTransientError,
    PlannedDoc,
)


def _ok_plan_response(
    slug: str = "overview",
    title: str = "Overview",
    files: list[str] | None = None,
) -> httpx.Response:
    plan_json = json.dumps(
        {
            "docs": [
                {
                    "title": title,
                    "slug": slug,
                    "summary": "Repository summary.",
                    "files_to_read": files or ["backend/app/main.py"],
                }
            ]
        }
    )
    return httpx.Response(
        200,
        json={
            "candidates": [{"content": {"parts": [{"text": plan_json}]}}],
            "usageMetadata": {
                "promptTokenCount": 100,
                "candidatesTokenCount": 40,
                "totalTokenCount": 140,
            },
        },
    )


def _ok_markdown_response(text: str = "# Overview\nBody.") -> httpx.Response:
    return httpx.Response(
        200,
        json={
            "candidates": [{"content": {"parts": [{"text": text}]}}],
            "usageMetadata": {
                "promptTokenCount": 120,
                "candidatesTokenCount": 60,
                "totalTokenCount": 180,
            },
        },
    )


def _sample_doc() -> PlannedDoc:
    return PlannedDoc(
        title="Overview",
        slug="overview",
        summary="Summary",
        files_to_read=["backend/app/main.py"],
    )


def _extract_model(path: str) -> str:
    # Expected path: .../models/<model_name>:generateContent
    after_models = path.split("/models/", 1)[-1]
    return after_models.split(":", 1)[0]


async def test_gemini_retries_503_and_429_with_exponential_backoff_and_full_jitter():
    attempts = 0
    recorded_sleeps: list[float] = []
    jitter_calls: list[tuple[float, float]] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    def spy_jitter(low: float, high: float) -> float:
        jitter_calls.append((low, high))
        return high * 0.5

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(503, json={"error": {"code": 503, "message": "busy"}})
        if attempts == 2:
            return httpx.Response(429, json={"error": {"code": 429, "message": "rate limited"}})
        if attempts == 3:
            return httpx.Response(503, json={"error": {"code": 503, "message": "still busy"}})
        return _ok_plan_response()

    provider = GeminiLLMProvider(
        api_key="test-key",
        model="gemini-primary",
        max_retries=3,
        backoff_max_seconds=5.0,
        sleep_fn=fake_sleep,
        jitter_fn=spy_jitter,
        transport=httpx.MockTransport(handler),
    )

    result = await provider.plan_docs("backend/app/main.py (100 bytes)")

    assert attempts == 4
    assert len(result.docs) == 1
    assert len(jitter_calls) == 3
    assert len(recorded_sleeps) == 3
    for low, high in jitter_calls:
        assert low == 0.0
        assert high >= 1.0
        assert high <= 5.0
    assert jitter_calls[1][1] > jitter_calls[0][1]
    assert recorded_sleeps == [pytest.approx(high * 0.5) for _low, high in jitter_calls]


async def test_gemini_prefers_retry_after_header_clamped_to_60s():
    attempts = 0
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    def spy_jitter(low: float, high: float) -> float:
        return high

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(
                429,
                headers={"Retry-After": "12"},
                json={"error": {"code": 429, "message": "wait 12s"}},
            )
        if attempts == 2:
            return httpx.Response(
                429,
                headers={"Retry-After": "180"},
                json={"error": {"code": 429, "message": "wait 180s"}},
            )
        return _ok_plan_response()

    provider = GeminiLLMProvider(
        api_key="test-key",
        model="gemini-primary",
        max_retries=2,
        backoff_max_seconds=8.0,
        sleep_fn=fake_sleep,
        jitter_fn=spy_jitter,
        transport=httpx.MockTransport(handler),
    )

    result = await provider.plan_docs("backend/app/main.py (100 bytes)")

    assert attempts == 3
    assert len(result.docs) == 1
    assert recorded_sleeps == [12.0, 60.0]


async def test_gemini_fallback_chain_steps_in_order_and_reports_serving_model_name():
    seen_models: list[str] = []
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    async def handler(request: httpx.Request) -> httpx.Response:
        model = _extract_model(request.url.path)
        seen_models.append(model)
        if model == "gemini-primary":
            return httpx.Response(503, json={"error": {"code": 503, "message": "primary down"}})
        if model == "gemini-fb-1":
            return httpx.Response(429, json={"error": {"code": 429, "message": "fb-1 throttled"}})
        body = json.loads(request.content.decode("utf-8"))
        if "responseSchema" in body.get("generationConfig", {}):
            return _ok_plan_response()
        return _ok_markdown_response()

    transport = httpx.MockTransport(handler)
    provider = GeminiLLMProvider(
        api_key="test-key",
        model="gemini-primary",
        fallback_models=["gemini-fb-1", "gemini-fb-2"],
        max_retries=1,
        sleep_fn=fake_sleep,
        jitter_fn=lambda low, high: high,
        transport=transport,
    )

    plan_res = await provider.plan_docs("backend/app/main.py (100 bytes)")
    assert seen_models == [
        "gemini-primary",
        "gemini-primary",
        "gemini-fb-1",
        "gemini-fb-1",
        "gemini-fb-2",
    ]
    assert plan_res.model_name == "gemini-fb-2"

    provider2 = GeminiLLMProvider(
        api_key="test-key",
        model="gemini-primary",
        fallback_models=["gemini-fb-1", "gemini-fb-2"],
        max_retries=1,
        sleep_fn=fake_sleep,
        jitter_fn=lambda low, high: high,
        transport=transport,
    )
    gen_res = await provider2.generate_doc_markdown(
        _sample_doc(), {"backend/app/main.py": "print(1)"}
    )
    assert gen_res.model_name == "gemini-fb-2"


@pytest.mark.parametrize("status_code", [401, 403])
async def test_gemini_fails_fast_on_auth_errors_without_retrying_or_fallback(status_code: int):
    attempts = 0
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(
            status_code,
            json={"error": {"code": status_code, "message": "API key invalid or forbidden"}},
        )

    provider = GeminiLLMProvider(
        api_key="bad-key",
        model="gemini-primary",
        fallback_models=["gemini-fb-1", "gemini-fb-2"],
        max_retries=2,
        sleep_fn=fake_sleep,
        jitter_fn=lambda low, high: high,
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(LLMError) as exc_info:
        await provider.plan_docs("backend/app/main.py (100 bytes)")

    assert not isinstance(exc_info.value, LLMTransientError)
    assert attempts == 1
    assert recorded_sleeps == []


async def test_gemini_skips_404_missing_fallback_model_to_next_healthy_fallback():
    seen_models: list[str] = []
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    async def handler(request: httpx.Request) -> httpx.Response:
        model = _extract_model(request.url.path)
        seen_models.append(model)
        if model == "gemini-primary":
            return httpx.Response(503, json={"error": {"code": 503, "message": "primary down"}})
        if model == "gemini-typo-404":
            return httpx.Response(
                404,
                json={"error": {"code": 404, "message": "models/gemini-typo-404 is not found"}},
            )
        return _ok_markdown_response()

    provider = GeminiLLMProvider(
        api_key="test-key",
        model="gemini-primary",
        fallback_models=["gemini-typo-404", "gemini-healthy"],
        max_retries=1,
        sleep_fn=fake_sleep,
        jitter_fn=lambda low, high: high,
        transport=httpx.MockTransport(handler),
    )

    result = await provider.generate_doc_markdown(
        _sample_doc(), {"backend/app/main.py": "print(1)"}
    )

    assert result.model_name == "gemini-healthy"
    assert seen_models.count("gemini-typo-404") == 1


async def test_gemini_surfaces_error_message_without_leaking_api_key():
    secret_key = "AIzaSySuperSecretKey987654321"
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    async def overloaded_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            503,
            json={
                "error": {
                    "code": 503,
                    "message": f"Model overloaded for key {secret_key}",
                    "status": "UNAVAILABLE",
                }
            },
        )

    provider = GeminiLLMProvider(
        api_key=secret_key,
        model="gemini-primary",
        fallback_models=["gemini-fb-1"],
        max_retries=1,
        sleep_fn=fake_sleep,
        jitter_fn=lambda low, high: high,
        transport=httpx.MockTransport(overloaded_handler),
    )

    with pytest.raises(LLMTransientError) as exc_info:
        await provider.plan_docs("backend/app/main.py (100 bytes)")

    assert "Model overloaded" in str(exc_info.value)
    assert secret_key not in str(exc_info.value)

    async def bad_request_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": {
                    "code": 400,
                    "message": f"Invalid argument near {secret_key}",
                }
            },
        )

    bad_provider = GeminiLLMProvider(
        api_key=secret_key,
        model="gemini-primary",
        fallback_models=["gemini-fb-1"],
        max_retries=1,
        sleep_fn=fake_sleep,
        jitter_fn=lambda low, high: high,
        transport=httpx.MockTransport(bad_request_handler),
    )

    with pytest.raises(LLMError) as bad_exc_info:
        await bad_provider.plan_docs("backend/app/main.py (100 bytes)")

    assert "Invalid argument" in str(bad_exc_info.value)
    assert secret_key not in str(bad_exc_info.value)


async def test_gemini_short_circuits_dead_primary_during_cooldown():
    calls: list[str] = []
    recorded_sleeps: list[float] = []

    async def fake_sleep(delay: float) -> None:
        recorded_sleeps.append(delay)

    async def handler(request: httpx.Request) -> httpx.Response:
        model = _extract_model(request.url.path)
        calls.append(model)
        if model == "gemini-primary":
            return httpx.Response(503, json={"error": {"code": 503, "message": "primary dead"}})
        body = json.loads(request.content.decode("utf-8"))
        if "responseSchema" in body.get("generationConfig", {}):
            return _ok_plan_response()
        return _ok_markdown_response()

    provider = GeminiLLMProvider(
        api_key="test-key",
        model="gemini-primary",
        fallback_models=["gemini-fallback"],
        max_retries=2,
        sleep_fn=fake_sleep,
        jitter_fn=lambda low, high: high,
        transport=httpx.MockTransport(handler),
    )

    res1 = await provider.plan_docs("backend/app/main.py (10 bytes)")
    assert res1.model_name == "gemini-fallback"
    assert calls.count("gemini-primary") == 3

    primary_calls_after_first = calls.count("gemini-primary")
    recorded_sleeps.clear()

    res2 = await provider.generate_doc_markdown(
        _sample_doc(), {"backend/app/main.py": "x = 1"}
    )
    res3 = await provider.generate_doc_markdown(
        _sample_doc(), {"backend/app/main.py": "x = 2"}
    )

    assert res2.model_name == "gemini-fallback"
    assert res3.model_name == "gemini-fallback"
    assert calls.count("gemini-primary") == primary_calls_after_first
    assert recorded_sleeps == []

