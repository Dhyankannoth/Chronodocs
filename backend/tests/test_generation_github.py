import base64
import json
import subprocess
from pathlib import Path

import httpx
import pytest

from app.generation.github import (
    MAX_BLOB_BYTES,
    GitHubEmptyRepoError,
    GitHubOwnershipError,
    GitHubRateLimitError,
    GitHubRepoClient,
    GitHubUpstreamError,
    build_repo_map,
    parse_github_repo_url,
    should_include_repo_path,
)

REPO_ROOT = Path(__file__).resolve().parents[2]


def test_parse_github_repo_url_normalizes_and_rejects_bad_urls():
    ref = parse_github_repo_url("https://github.com/Dhyan/Chronodoc.git")
    assert ref.owner == "Dhyan"
    assert ref.repo == "Chronodoc"

    ref2 = parse_github_repo_url("https://github.com/alice/my-repo/")
    assert ref2.owner == "alice"
    assert ref2.repo == "my-repo"

    for bad in [
        "http://github.com/alice/repo",
        "https://gitlab.com/alice/repo",
        "https://github.com/alice",
        "https://github.com/../evil",
        "javascript:alert(1)",
    ]:
        with pytest.raises(ValueError):
            parse_github_repo_url(bad)


def test_should_include_repo_path_and_build_repo_map_on_real_chronodoc_tree():
    tracked = subprocess.check_output(
        ["git", "ls-files"],
        cwd=REPO_ROOT,
        text=True,
    ).splitlines()

    assert should_include_repo_path("backend/app/main.py", size=1200) is True
    assert should_include_repo_path("backend/.venv/lib/site-packages/foo.py", size=100) is False
    assert should_include_repo_path("frontend/node_modules/react/index.js", size=100) is False
    assert should_include_repo_path("frontend/package-lock.json", size=50000) is False
    assert should_include_repo_path("assets/logo.png", size=1024) is False
    assert should_include_repo_path("backend/app/huge.py", size=MAX_BLOB_BYTES + 1) is False

    kept = []
    for rel in tracked:
        full = REPO_ROOT / rel
        if not full.exists():
            continue
        size = full.stat().st_size
        if should_include_repo_path(rel, size=size):
            kept.append((rel, "sha_" + rel, size))

    from app.generation.github import TreeEntry

    entries = [TreeEntry(path=p, sha=s, size=sz) for p, s, sz in kept]
    repo_map = build_repo_map(entries, max_chars=8000)

    assert "backend/app/main.py" in repo_map
    assert "package-lock.json" not in repo_map
    assert ".venv/" not in repo_map
    assert "node_modules/" not in repo_map
    assert len(repo_map) <= 8000


async def test_verify_public_repo_owner_succeeds_for_matching_numeric_owner_id():
    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "api.github.com"
        assert request.url.path == "/repos/old-login/chronodoc"
        return httpx.Response(
            200,
            json={
                "private": False,
                "default_branch": "main",
                "owner": {"id": 424242, "login": "renamed-login"},
            },
        )

    client = GitHubRepoClient(
        access_token="gho_secret_token_value",
        transport=httpx.MockTransport(handler),
    )
    meta = await client.verify_public_repo_owner(
        "old-login",
        "chronodoc",
        expected_owner_id="424242",
    )
    assert meta["private"] is False
    assert meta["default_branch"] == "main"


async def test_verify_public_repo_owner_rejects_private_repo_and_foreign_owner_with_403_error():
    async def private_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"private": True, "default_branch": "main", "owner": {"id": 111}},
        )

    priv_client = GitHubRepoClient(
        access_token="tok",
        transport=httpx.MockTransport(private_handler),
    )
    with pytest.raises(GitHubOwnershipError, match="public"):
        await priv_client.verify_public_repo_owner("alice", "secret", expected_owner_id="111")

    async def foreign_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"private": False, "default_branch": "main", "owner": {"id": 999}},
        )

    foreign_client = GitHubRepoClient(
        access_token="tok",
        transport=httpx.MockTransport(foreign_handler),
    )
    with pytest.raises(GitHubOwnershipError, match="account"):
        await foreign_client.verify_public_repo_owner("bob", "repo", expected_owner_id="111")


async def test_verify_public_repo_owner_distinguishes_rate_limit_403_and_never_leaks_token():
    secret = "gho_SUPER_SECRET_SHOULD_NEVER_LEAK"

    async def rate_limited_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            403,
            headers={"X-RateLimit-Remaining": "0"},
            json={"message": "API rate limit exceeded"},
        )

    client = GitHubRepoClient(
        access_token=secret,
        transport=httpx.MockTransport(rate_limited_handler),
    )
    with pytest.raises(GitHubRateLimitError) as exc_info:
        await client.verify_public_repo_owner("alice", "repo", expected_owner_id="111")
    assert secret not in str(exc_info.value)


async def test_verify_public_repo_owner_blocks_off_host_redirect():
    seen_hosts: list[str] = []

    async def redirect_handler(request: httpx.Request) -> httpx.Response:
        seen_hosts.append(request.url.host)
        return httpx.Response(
            302,
            headers={"Location": "https://evil.example/repos/alice/repo"},
        )

    client = GitHubRepoClient(
        access_token="gho_tok",
        transport=httpx.MockTransport(redirect_handler),
    )
    with pytest.raises(GitHubUpstreamError):
        await client.verify_public_repo_owner("alice", "repo", expected_owner_id="111")
    assert seen_hosts == ["api.github.com"]


async def test_fetch_pinned_tree_handles_commit_pin_truncation_and_empty_repo_409():
    pinned_sha = "deadbeef1234567890"
    seen_paths: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        seen_paths.append(request.url.path)
        if request.url.path == "/repos/alice/app/git/ref/heads/main":
            return httpx.Response(200, json={"object": {"sha": pinned_sha}})
        if request.url.path == f"/repos/alice/app/git/trees/{pinned_sha}":
            assert request.url.params.get("recursive") == "1"
            return httpx.Response(
                200,
                json={
                    "truncated": True,
                    "tree": [
                        {"path": "backend/app/main.py", "type": "blob", "sha": "b1", "size": 500},
                        {"path": "frontend/package-lock.json", "type": "blob", "sha": "b2", "size": 80000},
                        {"path": "backend/app", "type": "tree", "sha": "t1"},
                    ],
                },
            )
        return httpx.Response(404)

    client = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(handler))
    tree = await client.fetch_pinned_tree("alice", "app", "main")
    assert tree.commit_sha == pinned_sha
    assert tree.truncated is True
    assert [e.path for e in tree.entries] == ["backend/app/main.py"]
    assert seen_paths == [
        "/repos/alice/app/git/ref/heads/main",
        f"/repos/alice/app/git/trees/{pinned_sha}",
    ]

    async def empty_repo_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(409, json={"message": "Git Repository is empty."})

    empty_client = GitHubRepoClient(
        access_token="tok",
        transport=httpx.MockTransport(empty_repo_handler),
    )
    with pytest.raises(GitHubEmptyRepoError):
        await empty_client.fetch_pinned_tree("alice", "empty", "main")


async def test_fetch_blob_text_decodes_base64_and_rejects_oversized_or_binary_blobs():
    raw_text = "def hello():\n    return 'world'\n"
    encoded = base64.b64encode(raw_text.encode("utf-8")).decode("ascii")
    # Insert newlines like GitHub's real base64 blob payload
    encoded_with_nl = "\n".join(encoded[i : i + 12] for i in range(0, len(encoded), 12))

    async def ok_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"encoding": "base64", "size": len(raw_text), "content": encoded_with_nl},
        )

    client = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(ok_handler))
    assert await client.fetch_blob_text("alice", "app", "blob1") == raw_text

    async def binary_handler(request: httpx.Request) -> httpx.Response:
        b = base64.b64encode(b"abc\x00def").decode("ascii")
        return httpx.Response(200, json={"encoding": "base64", "size": 7, "content": b})

    bin_client = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(binary_handler))
    with pytest.raises(GitHubUpstreamError):
        await bin_client.fetch_blob_text("alice", "app", "blob2")

    async def big_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"encoding": "base64", "size": MAX_BLOB_BYTES + 10, "content": ""})

    big_client = GitHubRepoClient(access_token="tok", transport=httpx.MockTransport(big_handler))
    with pytest.raises(GitHubUpstreamError):
        await big_client.fetch_blob_text("alice", "app", "blob3")
