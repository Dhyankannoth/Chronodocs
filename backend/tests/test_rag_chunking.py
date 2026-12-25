from pathlib import Path

from markdown_it import MarkdownIt

from app.rag.chunking import (
    MAX_CHUNK_CHARS,
    PROSE_OVERLAP_CHARS,
    TARGET_CHUNK_CHARS,
    chunk_section_markdown,
)

REPO_ROOT = Path(__file__).resolve().parents[2]


def _has_balanced_fences(text: str) -> bool:
    open_char: str | None = None
    open_len = 0
    for line in text.splitlines():
        stripped = line.lstrip()
        if not stripped:
            continue
        first = stripped[0]
        if first not in ("`", "~"):
            continue
        run_len = len(stripped) - len(stripped.lstrip(first))
        if run_len < 3:
            continue
        if open_char is None:
            open_char = first
            open_len = run_len
        elif first == open_char and run_len >= open_len and stripped[run_len:].strip() == "":
            open_char = None
            open_len = 0
    return open_char is None


def test_chunk_empty_and_whitespace_content_returns_empty_list():
    assert chunk_section_markdown("API Guide", "Empty", "") == []
    assert chunk_section_markdown("API Guide", "Spaces", "   \n\n\t  ") == []


def test_chunk_short_section_stays_single_chunk_with_breadcrumb_header():
    content = "Use `expected_version` when saving edits to avoid silent overwrites."
    chunks = chunk_section_markdown("API Design", "Optimistic Lock", content)

    assert len(chunks) == 1
    assert chunks[0].chunk_index == 0
    assert chunks[0].chunk_text.startswith("Document: API Design | Section: Optimistic Lock\n\n")
    assert content in chunks[0].chunk_text


def test_chunk_long_prose_section_splits_with_bounded_overlap():
    paragraphs = [
        f"Paragraph {i:02d}: " + ("Chronodoc tracks documentation updates safely without silent overwrites. " * 6)
        for i in range(1, 10)
    ]
    content = "\n\n".join(paragraphs)
    assert len(content) > TARGET_CHUNK_CHARS * 2

    chunks = chunk_section_markdown("Architecture", "Long Notes", content)
    header = "Document: Architecture | Section: Long Notes\n\n"

    assert len(chunks) >= 2
    assert [c.chunk_index for c in chunks] == list(range(len(chunks)))
    for chunk in chunks:
        assert chunk.chunk_text.startswith(header)
        assert len(chunk.chunk_text) <= MAX_CHUNK_CHARS

    # Verify consecutive prose chunks share a bounded overlap tail
    for prev_chunk, next_chunk in zip(chunks, chunks[1:]):
        prev_body = prev_chunk.chunk_text[len(header) :]
        next_body = next_chunk.chunk_text[len(header) :]
        max_match = 0
        upper = min(len(prev_body), len(next_body), PROSE_OVERLAP_CHARS + 120)
        for size in range(upper, 0, -1):
            if prev_body.endswith(next_body[:size]):
                max_match = size
                break
        assert 0 < max_match <= PROSE_OVERLAP_CHARS + 120


def test_chunk_preserves_fenced_code_blocks_and_tables_without_repeating_as_overlap():
    prose_before = "Setup notes. " * 70
    code_fence = (
        "```python\n"
        "def verify_version(expected: int, actual: int) -> bool:\n"
        "    # Must stay together in one chunk\n"
        + "".join(f"    step_{i} = {i}\n" for i in range(12))
        + "    return expected == actual\n"
        "```"
    )
    table = (
        "| Column | Type | Notes |\n"
        "| --- | --- | --- |\n"
        + "\n".join(f"| col_{i} | text | value_{i} description |" for i in range(10))
    )
    prose_after = "Follow-up explanation. " * 70
    content = "\n\n".join([prose_before, code_fence, table, prose_after])

    chunks = chunk_section_markdown("Guide", "Code and Tables", content)
    assert len(chunks) >= 2

    # Code fence and table must each stay completely intact in a single chunk
    fence_hits = [c for c in chunks if code_fence in c.chunk_text]
    table_hits = [c for c in chunks if table in c.chunk_text]
    assert len(fence_hits) == 1, "Fenced code block must stay intact and not repeat as overlap"
    assert len(table_hits) == 1, "Markdown table must stay intact and not repeat as overlap"
    for chunk in chunks:
        assert _has_balanced_fences(chunk.chunk_text)
        assert len(chunk.chunk_text) <= MAX_CHUNK_CHARS


def test_chunk_splits_oversized_fenced_code_block_with_balanced_fences():
    diagram_lines = [f"    NODE_{i:03d} --> NODE_{i + 1:03d}" for i in range(150)]
    big_fence = "```mermaid\nflowchart TD\n" + "\n".join(diagram_lines) + "\n```"
    assert len(big_fence) > MAX_CHUNK_CHARS

    chunks = chunk_section_markdown("Schema", "ER Diagram", big_fence)
    assert len(chunks) >= 2
    for chunk in chunks:
        assert chunk.chunk_text.startswith("Document: Schema | Section: ER Diagram\n\n")
        assert _has_balanced_fences(chunk.chunk_text)
        assert "```mermaid" in chunk.chunk_text
        assert len(chunk.chunk_text) <= MAX_CHUNK_CHARS


def test_chunk_invariants_across_real_chronodoc_docs():
    md = MarkdownIt("commonmark").enable("table")
    doc_paths = sorted(
        list((REPO_ROOT / "docs" / "ADR").glob("*"))
        + list((REPO_ROOT / "docs" / "tests").glob("*.md"))
        + [REPO_ROOT / "docs" / "requirements.md"]
        + list((REPO_ROOT / "docs" / "Learnings").rglob("*.md"))
    )
    doc_paths = [p for p in doc_paths if p.is_file()]
    assert len(doc_paths) >= 10

    total_chunks = 0
    for path in doc_paths:
        text = path.read_text(encoding="utf-8")
        lines = text.splitlines()
        tokens = md.parse(text)
        headings = [
            (t.map[0], t.map[1], tokens[i + 1].content.strip() if i + 1 < len(tokens) else path.stem)
            for i, t in enumerate(tokens)
            if t.type == "heading_open" and t.level == 0 and t.map is not None
        ]
        if not headings:
            sections = [(path.stem, text)]
        else:
            sections = []
            for idx, (_start, end, title) in enumerate(headings):
                next_start = headings[idx + 1][0] if idx + 1 < len(headings) else len(lines)
                body = "\n".join(lines[end:next_start]).strip()
                if body:
                    sections.append((title or path.stem, body))

        for heading, body in sections:
            chunks = chunk_section_markdown(path.stem, heading, body)
            for chunk in chunks:
                total_chunks += 1
                assert chunk.chunk_text.strip()
                assert _has_balanced_fences(chunk.chunk_text), (
                    f"Unbalanced fence in {path.name} / {heading} chunk {chunk.chunk_index}"
                )
                body_lines = chunk.chunk_text.splitlines()
                longest_line = max((len(line) for line in body_lines), default=0)
                if longest_line <= MAX_CHUNK_CHARS - 200:
                    assert len(chunk.chunk_text) <= MAX_CHUNK_CHARS, (
                        f"Chunk too large ({len(chunk.chunk_text)}) in {path.name} / {heading}"
                    )

    assert total_chunks >= len(doc_paths)

