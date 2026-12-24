import pytest

from app.documents.markdown import (
    MAX_IMPORT_FILE_BYTES,
    InvalidUploadError,
    UploadTooLargeError,
    sanitize_markdown,
    slugify_document_name,
    split_markdown_into_sections,
    validate_markdown_upload,
)


def test_slugify_normalizes_case_spaces_punctuation_and_paths():
    assert slugify_document_name("  Getting Started!.md ") == "getting-started"
    assert slugify_document_name("../../docs/API_v2.markdown") == "api-v2"
    assert slugify_document_name("C:\\temp\\My Guide (Draft).md") == "my-guide-draft"
    assert slugify_document_name("README.MD") == "readme"

    with pytest.raises(ValueError):
        slugify_document_name("!!!.md")


def test_split_markdown_by_headings_preserves_fenced_code_comments():
    md = (
        "# Setup\n"
        "Run the script:\n\n"
        "```python\n"
        "# This is a Python comment, NOT a heading\n"
        "def run():\n"
        "    return 1\n"
        "```\n\n"
        "## Configuration\n"
        "Set `DATABASE_URL`.\n"
    )
    sections = split_markdown_into_sections(md, fallback_title="Setup")

    assert len(sections) == 2
    assert sections[0].heading == "Setup"
    assert sections[0].heading_level == 1
    assert sections[0].position == 100
    assert "# This is a Python comment, NOT a heading" in sections[0].content
    assert "```python" in sections[0].content

    assert sections[1].heading == "Configuration"
    assert sections[1].heading_level == 2
    assert sections[1].position == 200
    assert "Set `DATABASE_URL`." in sections[1].content


def test_split_markdown_handles_preamble_before_first_heading():
    md = "Welcome to Chronodoc.\n\n# Install\nRun pip install.\n"
    sections = split_markdown_into_sections(md, fallback_title="Intro")

    assert len(sections) == 2
    assert sections[0].heading == "Intro"
    assert sections[0].position == 100
    assert "Welcome to Chronodoc." in sections[0].content

    assert sections[1].heading == "Install"
    assert sections[1].position == 200
    assert "Run pip install." in sections[1].content


def test_split_markdown_handles_headingless_file():
    md = "Just plain paragraphs.\n\nNo headings anywhere.\n"
    sections = split_markdown_into_sections(md, fallback_title="Notes")

    assert len(sections) == 1
    assert sections[0].heading == "Notes"
    assert sections[0].heading_level == 1
    assert sections[0].position == 100
    assert "Just plain paragraphs." in sections[0].content


def test_sanitize_markdown_strips_xss_vectors():
    dirty = (
        "Hello <script>alert('xss')</script> world!\n\n"
        '<img src="x" onerror="alert(1)" />\n\n'
        '<svg onload="alert(2)"></svg>\n\n'
        "[click me](javascript:alert(3))\n\n"
        "[bad data](data:text/html,<script>alert(4)</script>)\n"
    )
    clean = sanitize_markdown(dirty)

    lowered = clean.lower()
    assert "<script" not in lowered
    assert "onerror" not in lowered
    assert "onload" not in lowered
    assert "javascript:" not in lowered
    assert "data:text/html" not in lowered
    assert "Hello" in clean
    assert "world!" in clean


def test_sanitize_markdown_preserves_valid_markdown_and_code():
    valid = (
        "> Important blockquote note\n\n"
        "Compare `a < b` and inline `<script>` tag.\n\n"
        "Check if a < b and c > d in prose.\n\n"
        "```html\n"
        '<div class="demo"><script>console.log("example")</script></div>\n'
        "```\n\n"
        "[Official Docs](https://example.com/docs)\n"
    )
    clean = sanitize_markdown(valid)

    assert "> Important blockquote note" in clean
    assert "`<script>`" in clean
    assert "a < b and c > d" in clean
    assert '<div class="demo"><script>console.log("example")</script></div>' in clean
    assert "[Official Docs](https://example.com/docs)" in clean


def test_validate_upload_rejects_bad_extension_null_bytes_empty_and_oversized():
    assert validate_markdown_upload("guide.md", b"# Hello\n") == ("guide.md", "# Hello\n")
    # UTF-8 BOM is stripped cleanly
    assert validate_markdown_upload("../../guide.markdown", b"\xef\xbb\xbf# BOM\n") == (
        "guide.markdown",
        "# BOM\n",
    )

    with pytest.raises(InvalidUploadError):
        validate_markdown_upload("notes.txt", b"# Not markdown")

    with pytest.raises(InvalidUploadError):
        validate_markdown_upload("empty.md", b"   \n")

    with pytest.raises(InvalidUploadError):
        validate_markdown_upload("null.md", b"# Hi\x00there")

    with pytest.raises(InvalidUploadError):
        validate_markdown_upload("binary.md", b"\xff\xfe\x00\x01")

    with pytest.raises(UploadTooLargeError):
        validate_markdown_upload("huge.md", b"a" * (MAX_IMPORT_FILE_BYTES + 1))
