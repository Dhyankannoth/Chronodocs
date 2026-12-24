from dataclasses import dataclass
from typing import Literal

from markdown_it import MarkdownIt

TARGET_CHUNK_CHARS = 1600
MAX_CHUNK_CHARS = 2400
PROSE_OVERLAP_CHARS = 180

_MD_PARSER = MarkdownIt("commonmark").enable("table")

BlockKind = Literal["prose", "fence", "code", "table"]


@dataclass(slots=True)
class TextChunk:
    chunk_index: int
    chunk_text: str


@dataclass(slots=True)
class _MarkdownBlock:
    kind: BlockKind
    text: str


def format_chunk_header(document_title: str, section_heading: str) -> str:
    return f"Document: {document_title} | Section: {section_heading}\n\n"


def _parse_fence_opener(line: str) -> tuple[str, str, int] | None:
    stripped_len = len(line) - len(line.lstrip(" "))
    if stripped_len > 3:
        return None
    stripped = line[stripped_len:]
    if not stripped:
        return None
    ch = stripped[0]
    if ch not in ("`", "~"):
        return None
    run_len = len(stripped) - len(stripped.lstrip(ch))
    if run_len < 3:
        return None
    # Backtick info strings cannot contain backticks in CommonMark
    if ch == "`" and "`" in stripped[run_len:]:
        return None
    return line[:stripped_len], ch, run_len


def _is_fence_closer(line: str, open_char: str, open_len: int) -> bool:
    stripped = line.lstrip(" ")
    if not stripped or stripped[0] != open_char:
        return False
    run_len = len(stripped) - len(stripped.lstrip(open_char))
    if run_len < open_len:
        return False
    return stripped[run_len:].strip() == ""


def _has_balanced_fences(text: str) -> bool:
    open_char: str | None = None
    open_len = 0
    for line in text.splitlines():
        if open_char is None:
            opener = _parse_fence_opener(line)
            if opener is not None:
                _, open_char, open_len = opener
        elif _is_fence_closer(line, open_char, open_len):
            open_char = None
            open_len = 0
    return open_char is None


def _contains_fence_marker(text: str) -> bool:
    for line in text.splitlines():
        if _parse_fence_opener(line) is not None:
            return True
    return False


def _extract_top_level_blocks(markdown_text: str) -> list[_MarkdownBlock]:
    lines = markdown_text.split("\n")
    tokens = _MD_PARSER.parse(markdown_text)

    ranges: list[tuple[int, int, BlockKind]] = []
    for token in tokens:
        if token.level != 0 or token.map is None or token.type.endswith("_close"):
            continue
        start, end = token.map
        start = max(0, min(start, len(lines)))
        end = max(start, min(end, len(lines)))
        if token.type == "fence":
            kind: BlockKind = "fence"
        elif token.type == "code_block":
            kind = "code"
        elif token.type == "table_open":
            kind = "table"
        else:
            kind = "prose"
        if ranges and start < ranges[-1][1]:
            continue
        ranges.append((start, end, kind))

    blocks: list[_MarkdownBlock] = []
    cursor = 0
    for start, end, kind in ranges:
        if start > cursor:
            gap = "\n".join(lines[cursor:start]).strip()
            if gap:
                blocks.append(_MarkdownBlock(kind="prose", text=gap))
        block_text = "\n".join(lines[start:end]).strip("\n")
        if block_text.strip():
            blocks.append(_MarkdownBlock(kind=kind, text=block_text))
        cursor = end

    if cursor < len(lines):
        tail = "\n".join(lines[cursor:]).strip()
        if tail:
            blocks.append(_MarkdownBlock(kind="prose", text=tail))

    return blocks


def _split_fenced_block(text: str, body_max: int) -> list[_MarkdownBlock]:
    lines = text.split("\n")
    if len(lines) < 2:
        return [_MarkdownBlock(kind="fence", text=text)]

    open_line = lines[0]
    opener = _parse_fence_opener(open_line)
    if opener is None:
        return _split_generic_lines(text, body_max, kind="prose")

    indent, open_char, open_len = opener
    close_line = f"{indent}{open_char * open_len}"
    if _is_fence_closer(lines[-1], open_char, open_len):
        close_line = lines[-1]
        inner_lines = lines[1:-1]
    else:
        inner_lines = lines[1:]

    overhead = len(open_line) + len(close_line) + 2  # two newlines
    max_inner = max(1, body_max - overhead)

    pieces: list[_MarkdownBlock] = []
    current_lines: list[str] = []
    current_len = 0

    for line in inner_lines:
        addition = len(line) if not current_lines else len(line) + 1
        if current_lines and current_len + addition > max_inner:
            wrapped = "\n".join([open_line, *current_lines, close_line])
            pieces.append(_MarkdownBlock(kind="fence", text=wrapped))
            current_lines = [line]
            current_len = len(line)
        else:
            current_lines.append(line)
            current_len += addition

    if current_lines or not pieces:
        wrapped = "\n".join([open_line, *current_lines, close_line])
        pieces.append(_MarkdownBlock(kind="fence", text=wrapped))

    return pieces


def _split_table_block(text: str, body_max: int) -> list[_MarkdownBlock]:
    lines = text.split("\n")
    if len(lines) <= 2:
        return [_MarkdownBlock(kind="table", text=text)]

    header_lines = lines[:2]
    header_text = "\n".join(header_lines)
    data_rows = lines[2:]
    pieces: list[_MarkdownBlock] = []
    current_rows: list[str] = []
    current_len = len(header_text)

    for row in data_rows:
        addition = len(row) + 1
        if current_rows and current_len + addition > body_max:
            pieces.append(_MarkdownBlock(kind="table", text="\n".join([*header_lines, *current_rows])))
            current_rows = [row]
            current_len = len(header_text) + len(row) + 1
        else:
            current_rows.append(row)
            current_len += addition

    if current_rows:
        pieces.append(_MarkdownBlock(kind="table", text="\n".join([*header_lines, *current_rows])))
    return pieces


def _split_long_line_by_words(line: str, max_len: int) -> list[str]:
    if len(line) <= max_len:
        return [line]
    words = line.split(" ")
    if len(words) == 1:
        # Single very long token: leave intact if we cannot split cleanly on spaces
        return [line]

    chunks: list[str] = []
    current: list[str] = []
    current_len = 0
    for word in words:
        addition = len(word) if not current else len(word) + 1
        if current and current_len + addition > max_len:
            chunks.append(" ".join(current))
            current = [word]
            current_len = len(word)
        else:
            current.append(word)
            current_len += addition
    if current:
        chunks.append(" ".join(current))
    return chunks


def _split_generic_lines(text: str, body_max: int, *, kind: BlockKind) -> list[_MarkdownBlock]:
    raw_lines = text.split("\n")
    pieces: list[_MarkdownBlock] = []
    current_lines: list[str] = []
    current_len = 0

    open_header: str | None = None
    open_indent = ""
    open_char: str | None = None
    open_len = 0

    def _flush() -> None:
        nonlocal current_lines, current_len
        if not current_lines:
            return
        if open_char is not None and open_header is not None:
            close_line = f"{open_indent}{open_char * open_len}"
            piece_text = "\n".join([*current_lines, close_line]).strip("\n")
            current_lines = [open_header]
            current_len = len(open_header)
        else:
            piece_text = "\n".join(current_lines).strip("\n")
            current_lines = []
            current_len = 0
        if piece_text.strip():
            pieces.append(_MarkdownBlock(kind=kind, text=piece_text))

    for raw_line in raw_lines:
        candidate_lines = (
            [raw_line]
            if open_char is not None or len(raw_line) <= body_max
            else _split_long_line_by_words(raw_line, body_max)
        )
        for line in candidate_lines:
            closing_reserve = (len(open_indent) + open_len + 1) if open_char is not None else 0
            addition = len(line) if not current_lines else len(line) + 1
            if current_lines and current_len + addition + closing_reserve > body_max:
                _flush()
            current_lines.append(line)
            current_len += len(line) if len(current_lines) == 1 else len(line) + 1

            if open_char is None:
                opener = _parse_fence_opener(line)
                if opener is not None:
                    open_indent, open_char, open_len = opener
                    open_header = line
            elif _is_fence_closer(line, open_char, open_len):
                open_char = None
                open_len = 0
                open_indent = ""
                open_header = None

    if current_lines:
        if open_char is not None:
            close_line = f"{open_indent}{open_char * open_len}"
            current_lines.append(close_line)
        final_text = "\n".join(current_lines).strip("\n")
        if final_text.strip():
            pieces.append(_MarkdownBlock(kind=kind, text=final_text))

    return pieces


def _ensure_block_fits(block: _MarkdownBlock, body_max: int) -> list[_MarkdownBlock]:
    if len(block.text) <= body_max:
        return [block]
    if block.kind == "fence":
        return _split_fenced_block(block.text, body_max)
    if block.kind == "table":
        return _split_table_block(block.text, body_max)
    return _split_generic_lines(block.text, body_max, kind=block.kind)


def _extract_prose_overlap(prev_text: str, max_overlap: int) -> str:
    if max_overlap <= 0 or not prev_text:
        return ""
    if _contains_fence_marker(prev_text):
        return ""

    if len(prev_text) <= max_overlap:
        return prev_text

    tail = prev_text[-max_overlap:]
    # Snap forward to a whitespace boundary so we don't slice mid-word
    for idx, ch in enumerate(tail):
        if ch in (" ", "\n", "\t"):
            snapped = tail[idx + 1 :].lstrip()
            if snapped:
                return snapped
    return tail.lstrip()


def chunk_section_markdown(
    document_title: str,
    section_heading: str,
    content: str,
    *,
    target_chars: int = TARGET_CHUNK_CHARS,
    max_chars: int = MAX_CHUNK_CHARS,
    overlap_chars: int = PROSE_OVERLAP_CHARS,
) -> list[TextChunk]:
    normalized = content.replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return []

    header = format_chunk_header(document_title, section_heading)
    body_target = max(200, target_chars - len(header))
    body_max = max(200, max_chars - len(header))

    raw_blocks = _extract_top_level_blocks(normalized)
    atomic_blocks: list[_MarkdownBlock] = []
    for block in raw_blocks:
        atomic_blocks.extend(_ensure_block_fits(block, body_max))

    if not atomic_blocks:
        return []

    # Group atomic blocks into chunks targeting body_target.
    # Reserve overlap headroom for prose blocks so adding overlap stays <= body_max.
    grouped_blocks: list[list[_MarkdownBlock]] = []
    current_group: list[_MarkdownBlock] = []
    current_len = 0

    for block in atomic_blocks:
        addition = len(block.text) if not current_group else len(block.text) + 2
        overlap_reserve = (
            overlap_chars + 2
            if current_group and current_group[-1].kind == "prose" and block.kind == "prose"
            else 0
        )
        effective_target = max(200, body_target - overlap_reserve)
        if current_group and (
            current_len + addition > effective_target
            or current_len + addition > body_max
        ):
            grouped_blocks.append(current_group)
            current_group = [block]
            current_len = len(block.text)
        else:
            current_group.append(block)
            current_len += addition

    if current_group:
        grouped_blocks.append(current_group)

    chunk_bodies: list[str] = ["\n\n".join(b.text for b in group) for group in grouped_blocks]

    # Apply prose-only overlap strictly between consecutive prose boundaries in multi-chunk sections.
    final_bodies: list[str] = []
    for idx, body in enumerate(chunk_bodies):
        if idx > 0 and overlap_chars > 0:
            prev_last_block = grouped_blocks[idx - 1][-1]
            curr_first_block = grouped_blocks[idx][0]
            if (
                prev_last_block.kind == "prose"
                and curr_first_block.kind == "prose"
                and _has_balanced_fences(prev_last_block.text)
            ):
                available = body_max - len(body) - 2
                allowed_overlap = min(overlap_chars, available)
                if allowed_overlap > 0:
                    overlap = _extract_prose_overlap(prev_last_block.text, allowed_overlap)
                    if overlap and _has_balanced_fences(overlap):
                        body = f"{overlap}\n\n{body}"
        final_bodies.append(body)

    return [
        TextChunk(chunk_index=idx, chunk_text=f"{header}{body}")
        for idx, body in enumerate(final_bodies)
    ]
