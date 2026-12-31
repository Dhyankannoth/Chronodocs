import json

import httpx
import pytest
from pydantic import ValidationError

from app.generation.github import (
    MAX_BLOB_BYTES,
    GitHubRepoClient,
    is_trackable_code_path,
)
from app.projects.config import (
    MAX_EXCLUDED_PATHS,
    MAX_TRACKED_PATHS,
    ProjectDocConfig,
    detect_category_overlaps,
    extract_markdown_headings,
    is_default_selected_code_path,
    matches_tracked_paths,
    normalize_repo_path,
    parse_project_doc_config,
)


def test_normalize_repo_path_normalizes_valid_paths():
    assert normalize_repo_path("backend\\app\\") == "backend/app"
    assert normalize_repo_path("  backend/app/main.py  ") == "backend/app/main.py"
    assert normalize_repo_path("frontend/src/") == "frontend/src"
    assert normalize_repo_path("pyproject.toml") == "pyproject.toml"


@pytest.mark.parametrize(
    "bad_path",
    [
        "",
        "   ",
        "/",
        "/etc/passwd",
        "\\etc\\passwd",
        "../.env",
        "backend/../../secret.py",
        "backend/./app.py",
        ".",
        "..",
        "C:/Windows/win.ini",
        "c:\\secret\\key.pem",
        "src/a\x00.py",
    ],
)
def test_normalize_repo_path_rejects_traversal_and_invalid_paths(bad_path: str):
    with pytest.raises(ValueError):
        normalize_repo_path(bad_path)


def test_project_doc_config_deduplicates_and_enforces_limits():
    cfg = ProjectDocConfig(
        tracked_paths=["backend\\app\\", "backend/app", "frontend/src/"],
        excluded_paths=["backend/app/generated/"],
        doc_categories=["architecture", "api_reference", "architecture"],
        custom_instructions="  Focus on auth and webhook flows.  ",
        style_mode="standard",
        style_standard="diataxis",
        custom_style_notes="  Keep snippets concise.  ",
    )
    assert cfg.tracked_paths == ["backend/app", "frontend/src"]
    assert cfg.excluded_paths == ["backend/app/generated"]
    assert cfg.doc_categories == ["architecture", "api_reference"]
    assert cfg.custom_instructions == "Focus on auth and webhook flows."
    assert cfg.custom_style_notes == "Keep snippets concise."

    with pytest.raises(ValidationError):
        ProjectDocConfig(tracked_paths=[f"src/file_{i}.py" for i in range(MAX_TRACKED_PATHS + 1)])

    with pytest.raises(ValidationError):
        ProjectDocConfig(excluded_paths=[f"tmp/file_{i}.py" for i in range(MAX_EXCLUDED_PATHS + 1)])

    with pytest.raises(ValidationError):
        ProjectDocConfig(doc_categories=["made_up_category"])  # type: ignore[list-item]

    with pytest.raises(ValidationError):
        ProjectDocConfig(style_mode="vibes")  # type: ignore[arg-type]

    with pytest.raises(ValidationError):
        ProjectDocConfig(style_standard="blog_post")  # type: ignore[arg-type]

    with pytest.raises(ValidationError):
        ProjectDocConfig(custom_instructions="x" * 1001)

    with pytest.raises(ValidationError):
        ProjectDocConfig(custom_style_notes="x" * 401)


def test_parse_project_doc_config_handles_none_and_existing_dict():
    default_cfg = parse_project_doc_config(None)
    assert default_cfg.setup_completed is False
    assert default_cfg.tracked_paths == []
    assert default_cfg.style_mode == "standard"
    assert default_cfg.style_standard == "google_dev_docs"

    loaded = parse_project_doc_config(
        {
            "setup_completed": True,
            "tracked_paths": ["backend/app"],
            "style_mode": "match_existing",
            "style_profile": "Use imperative voice and short code blocks.",
        }
    )
    assert loaded.setup_completed is True
    assert loaded.tracked_paths == ["backend/app"]
    assert loaded.style_mode == "match_existing"
    assert loaded.style_profile == "Use imperative voice and short code blocks."


def test_matches_tracked_paths_handles_exact_prefix_collision_and_exclusions():
    cfg = ProjectDocConfig(
        tracked_paths=["backend/app", "pyproject.toml"],
        excluded_paths=["backend/app/generated"],
    )

    assert matches_tracked_paths("pyproject.toml", cfg) is True
    assert matches_tracked_paths("backend/app/main.py", cfg) is True
    assert matches_tracked_paths("backend/app/auth/router.py", cfg) is True
    assert matches_tracked_paths("backend\\app\\auth\\router.py", cfg) is True

    # Breaking prefix-collision case: backend/app2 must NOT match backend/app.
    assert matches_tracked_paths("backend/app2/main.py", cfg) is False
    assert matches_tracked_paths("frontend/src/App.tsx", cfg) is False

    # Exclusion override always wins over tracked prefix.
    assert matches_tracked_paths("backend/app/generated/schema.py", cfg) is False
    assert matches_tracked_paths("backend/app/generated", cfg) is False

    # Legacy fallback when config is None or tracked_paths is empty.
    assert matches_tracked_paths("backend/app/main.py", None) is True
    empty_cfg = ProjectDocConfig(excluded_paths=["scripts/scratch.py"])
    assert matches_tracked_paths("backend/app/main.py", empty_cfg) is True
    assert matches_tracked_paths("scripts/scratch.py", empty_cfg) is False

    # Invalid traversal path never matches even under legacy fallback.
    assert matches_tracked_paths("../.env", None) is False
    assert matches_tracked_paths("../.env", cfg) is False


def test_is_trackable_code_path_excludes_markdown_vendor_binaries_and_oversized():
    assert is_trackable_code_path("backend/app/main.py", size=500) is True
    assert is_trackable_code_path("frontend/src/App.tsx", size=1200) is True
    assert is_trackable_code_path("pyproject.toml", size=400) is True
    assert is_trackable_code_path("Dockerfile", size=300) is True

    # Markdown files belong in doc_files baseline, never in trackable code tree.
    assert is_trackable_code_path("README.md", size=100) is False
    assert is_trackable_code_path("backend/README.MD", size=100) is False
    assert is_trackable_code_path("docs/guide.markdown", size=100) is False

    # Vendor, lockfiles, binaries, and oversized files are excluded.
    assert is_trackable_code_path("node_modules/pkg/index.js", size=100) is False
    assert is_trackable_code_path("package-lock.json", size=100) is False
    assert is_trackable_code_path("assets/logo.png", size=100) is False
    assert is_trackable_code_path("backend/app/huge.py", size=MAX_BLOB_BYTES + 1) is False


def test_is_default_selected_code_path_preselects_core_and_skips_tests_and_scripts():
    assert is_default_selected_code_path("backend/app/main.py") is True
    assert is_default_selected_code_path("frontend/src/App.tsx") is True
    assert is_default_selected_code_path("docker-compose.yml") is True

    assert is_default_selected_code_path("backend/tests/test_auth.py") is False
    assert is_default_selected_code_path("frontend/src/App.test.tsx") is False
    assert is_default_selected_code_path("backend/conftest.py") is False
    assert is_default_selected_code_path("e2e/login.spec.ts") is False
    assert is_default_selected_code_path(".github/workflows/ci.yml") is False
    assert is_default_selected_code_path("fixtures/sample.json") is False
    assert is_default_selected_code_path("scripts/seed.py") is False


def test_extract_markdown_headings_ignores_fenced_comments_and_respects_cap():
    md = "\n".join(
        [
            "# Project Title #",
            "Intro line.",
            "```python",
            "# this is a python comment, not a heading",
            "## also not a heading",
            "```",
            "## Installation ###",
            "~~~bash",
            "# bash comment inside tilde fence",
            "~~~",
            "````markdown",
            "```",
            "# still inside four-backtick fence",
            "````",
            "### Local Development",
            "#### Ignored deep heading",
        ]
    )
    headings = extract_markdown_headings(md)
    assert headings == ["Project Title", "Installation", "Local Development"]

    many = "\n".join(f"## Section {i}" for i in range(20))
    capped = extract_markdown_headings(many, max_headings=12)
    assert len(capped) == 12
    assert capped[0] == "Section 0"
    assert capped[-1] == "Section 11"


def test_detect_category_overlaps_matches_paths_and_headings():
    overlaps = detect_category_overlaps(
        [
            ("docs/architecture.md", ["System Overview"]),
            ("docs/api-design.md", ["REST Endpoints"]),
            ("README.md", ["Local Setup & Configuration"]),
            ("docs/database-schema.md", ["Tables"]),
            ("docs/notes.md", ["Misc Thoughts"]),
        ]
    )
    assert overlaps["architecture"] == ["docs/architecture.md"]
    assert overlaps["api_reference"] == ["docs/api-design.md"]
    assert overlaps["setup_config"] == ["README.md"]
    assert overlaps["data_model"] == ["docs/database-schema.md"]
    assert "frontend_guide" not in overlaps

    assert detect_category_overlaps([]) == {}
    assert detect_category_overlaps([("docs/notes.md", ["Random Notes"])]) == {}


async def test_fetch_repo_inspection_trees_calls_github_tree_endpoint_once():
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.path}?{request.url.query.decode()}")
        if request.url.path == "/repos/alice/chronodoc/git/ref/heads/main":
            return httpx.Response(
                200,
                json={"object": {"sha": "commit111122223333444455556666777788889999"}},
            )
        if request.url.path == "/repos/alice/chronodoc/git/trees/commit111122223333444455556666777788889999":
            return httpx.Response(
                200,
                content=json.dumps(
                    {
                        "truncated": True,
                        "tree": [
                            {"type": "tree", "path": "backend"},
                            {"type": "blob", "path": "docs/arch.md", "sha": "s1", "size": 300},
                            {"type": "blob", "path": "README.md", "sha": "s2", "size": 200},
                            {"type": "blob", "path": "LICENSE.md", "sha": "s3", "size": 100},
                            {"type": "blob", "path": "CHANGELOG.md", "sha": "s4", "size": 100},
                            {"type": "blob", "path": "backend/app/main.py", "sha": "s5", "size": 500},
                            {"type": "blob", "path": "backend/tests/test_main.py", "sha": "s6", "size": 400},
                            {"type": "blob", "path": "node_modules/pkg/x.js", "sha": "s7", "size": 100},
                            {"type": "blob", "path": "package-lock.json", "sha": "s8", "size": 1000},
                        ],
                    }
                ).encode("utf-8"),
                headers={"content-type": "application/json"},
            )
        raise AssertionError(f"Unexpected GitHub URL: {request.url}")

    client = GitHubRepoClient(
        access_token="gho_test_token",
        transport=httpx.MockTransport(handler),
    )
    result = await client.fetch_repo_inspection_trees("alice", "chronodoc", "main")

    ref_calls = [c for c in calls if "/git/ref/heads/main" in c]
    tree_calls = [c for c in calls if "/git/trees/" in c]
    assert len(ref_calls) == 1
    assert len(tree_calls) == 1

    assert result.commit_sha == "commit111122223333444455556666777788889999"
    assert result.truncated is True
    assert [e.path for e in result.code_entries] == [
        "backend/app/main.py",
        "backend/tests/test_main.py",
    ]
    assert [e.path for e in result.doc_entries] == [
        "README.md",
        "docs/arch.md",
    ]
