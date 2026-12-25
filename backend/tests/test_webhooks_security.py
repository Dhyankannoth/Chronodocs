import httpx
import pytest

from app.generation.github import GitHubRateLimitError, GitHubRepoClient
from app.rag.diff_query import (
    MAX_DIFF_CHARS,
    DiffFile,
    build_diff_query,
    is_doc_impacting_path,
)
from app.webhooks.security import (
    compute_github_signature,
    generate_webhook_secret,
    verify_github_signature,
)


def test_generate_and_verify_github_signature_on_raw_non_canonical_bytes():
    secret = generate_webhook_secret()
    assert len(secret) >= 32

    # Non-canonical whitespace/key order that json.dumps would alter
    raw_body = b'{  "ref" : "refs/heads/main",\n  "after": "abc123"   }'
    sig = compute_github_signature(secret, raw_body)
    assert sig.startswith("sha256=")

    assert verify_github_signature(secret, raw_body, sig) is True
    assert verify_github_signature("wrong-secret", raw_body, sig) is False
    assert verify_github_signature(secret, raw_body + b" ", sig) is False
    assert verify_github_signature(secret, raw_body, sig.replace("sha256=", "")) is False
    assert verify_github_signature(secret, raw_body, None) is False
    assert verify_github_signature(secret, raw_body, "") is False


def test_is_doc_impacting_path_filters_tests_ci_locks_and_binaries():
    assert is_doc_impacting_path("backend/app/documents/router.py") is True
    assert is_doc_impacting_path("frontend/src/App.tsx") is True
    assert is_doc_impacting_path("README.md") is True

    assert is_doc_impacting_path("backend/tests/test_documents_routes.py") is False
    assert is_doc_impacting_path(".github/workflows/ci.yml") is False
    assert is_doc_impacting_path("frontend/package-lock.json") is False
    assert is_doc_impacting_path("docs/ADR/0001-Database-selection.md") is False
    assert is_doc_impacting_path("assets/logo.png") is False
    assert is_doc_impacting_path("backend/.venv/lib/site-packages/x.py") is False


def test_build_diff_query_extracts_symbols_routes_and_caps_diff_size():
    files = [
        DiffFile(
            path="backend/app/documents/router.py",
            status="modified",
            patch=(
                "@@ -10,5 +10,8 @@\n"
                "+MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024\n"
                '+@router.post("/projects/{project_id}/documents/import")\n'
                "+async def post_import_documents():\n"
                "+    pass\n"
                + ("+extra_line = 'x'\n" * 400)
            ),
        ),
        DiffFile(
            path="backend/tests/test_documents_routes.py",
            status="modified",
            patch="@@ -1,2 +1,3 @@\n+assert True\n",
        ),
    ]
    result = build_diff_query(
        files=files,
        commit_messages=["Increase upload limit to 5 MB"],
    )
    assert result.changed_paths == ["backend/app/documents/router.py"]
    assert "backend/tests/test_documents_routes.py" not in result.changed_paths
    assert "MAX_IMPORT_FILE_BYTES" in result.query_text
    assert "post_import_documents" in result.query_text
    assert "Increase upload limit" in result.query_text
    assert "@@ -10,5 +10,8 @@" not in result.query_text
    assert len(result.diff_context) <= MAX_DIFF_CHARS

    # Only ignored files -> empty query (0 embedding/LLM calls)
    ignored_only = build_diff_query(
        files=[
            DiffFile(path=".github/workflows/ci.yml", status="modified", patch="+name: CI"),
            DiffFile(path="backend/tests/test_auth.py", status="modified", patch="+assert 1"),
        ],
        commit_messages=["tweak CI"],
    )
    assert ignored_only.query_text == ""
    assert ignored_only.changed_paths == []


async def test_fetch_compare_diff_handles_ahead_behind_identical_and_missing_patch():
    async def ahead_handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/repos/alice/app/compare/base111...head222"
        return httpx.Response(
            200,
            json={
                "status": "ahead",
                "files": [
                    {
                        "filename": "backend/app/main.py",
                        "status": "modified",
                        "patch": "@@ -1,1 +1,2 @@\n+print('hi')",
                    },
                    {
                        "filename": "assets/big_bundle.bin",
                        "status": "modified",
                        # patch omitted by GitHub on large/binary files
                    },
                ],
            },
        )

    client = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(ahead_handler))
    res = await client.fetch_compare_diff("alice", "app", "base111", "head222")
    assert res.status == "ahead"
    assert res.used_fallback is False
    assert len(res.files) == 2
    assert res.files[0].patch is not None
    assert res.files[1].patch is None

    for status_val in ("behind", "identical"):
        async def noop_handler(request: httpx.Request, s: str = status_val) -> httpx.Response:
            return httpx.Response(200, json={"status": s, "files": []})

        c = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(noop_handler))
        r = await c.fetch_compare_diff("alice", "app", "base111", "head222")
        assert r.status == status_val
        assert r.files == []


async def test_fetch_compare_diff_falls_back_to_single_commit_on_forced_404_diverged_and_null_base():
    def _single_commit_resp() -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "files": [
                    {
                        "filename": "backend/app/config.py",
                        "status": "modified",
                        "patch": "@@ -1,1 +1,2 @@\n+TIMEOUT = 15",
                    }
                ]
            },
        )

    # Case 1: forced=True skips /compare and hits /commits/{head} directly
    seen: list[str] = []

    async def forced_handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.path)
        if request.url.path == "/repos/alice/app/commits/head999":
            return _single_commit_resp()
        return httpx.Response(500)

    c1 = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(forced_handler))
    r1 = await c1.fetch_compare_diff("alice", "app", "base111", "head999", forced=True)
    assert r1.used_fallback is True
    assert seen == ["/repos/alice/app/commits/head999"]
    assert [f.path for f in r1.files] == ["backend/app/config.py"]

    # Case 2: base_sha is None or all zeros
    for empty_base in (None, "0" * 40):
        c2 = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(forced_handler))
        r2 = await c2.fetch_compare_diff("alice", "app", empty_base, "head999")
        assert r2.used_fallback is True
        assert len(r2.files) == 1

    # Case 3: /compare returns 404 or status="diverged"
    for mode in ("404", "diverged"):
        async def fallback_handler(request: httpx.Request, m: str = mode) -> httpx.Response:
            if "/compare/" in request.url.path:
                if m == "404":
                    return httpx.Response(404, json={"message": "Not Found"})
                return httpx.Response(200, json={"status": "diverged", "files": []})
            if request.url.path == "/repos/alice/app/commits/head999":
                return _single_commit_resp()
            return httpx.Response(500)

        c3 = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(fallback_handler))
        r3 = await c3.fetch_compare_diff("alice", "app", "oldbase", "head999")
        assert r3.used_fallback is True
        assert [f.path for f in r3.files] == ["backend/app/config.py"]


async def test_fetch_compare_diff_distinguishes_rate_limit_and_never_leaks_token():
    secret = "gho_SECRET_COMPARE_TOKEN"

    async def rl_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            headers={"X-RateLimit-Remaining": "0"},
            json={"message": "API rate limit exceeded"},
        )

    client = GitHubRepoClient(access_token=secret, transport=httpx.MockTransport(rl_handler))
    with pytest.raises(GitHubRateLimitError) as exc_info:
        await client.fetch_compare_diff("alice", "app", "b1", "h1")
    assert secret not in str(exc_info.value)
