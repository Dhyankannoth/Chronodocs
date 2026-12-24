import html
import re
from dataclasses import dataclass

import nh3
from markdown_it import MarkdownIt

MAX_IMPORT_FILE_BYTES = 2 * 1024 * 1024  # 2 MB per file
ALLOWED_MARKDOWN_EXTENSIONS = frozenset({".md", ".markdown"})
_ALLOWED_URL_SCHEMES = frozenset({"http", "https", "mailto", "tel"})

_PATH_SPLIT_RE = re.compile(r"[/\\]+")
_NON_SLUG_CHARS_RE = re.compile(r"[^a-z0-9]+")
_MD_EXT_RE = re.compile(r"\.(?:md|markdown)$", re.IGNORECASE)
_SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.\-]*):")
_CONTROL_AND_WS_RE = re.compile(r"[\x00-\x20\x7f]+")

_DANGEROUS_PAIRED_ELEMENTS_RE = re.compile(
    r"<\s*(script|style|svg|iframe|object|embed|math)\b[^>]*>.*?<\s*/\s*\1\s*>",
    re.IGNORECASE | re.DOTALL,
)
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_HTML_TAG_RE = re.compile(
    r"<(?:/)?[A-Za-z][A-Za-z0-9\-]*(?:\s+(?:[^<>\"']|\"[^\"]*\"|'[^']*')*)?\s*/?>"
)
_AUTOLINK_RE = re.compile(r"<([A-Za-z][A-Za-z0-9+.\-]*:[^<>\s]+)>")
_REF_LINK_DEF_RE = re.compile(
    r"^(\s{0,3}\[[^\]]+\]:\s*)(<[^>]+>|\S+)(.*)$",
    re.MULTILINE,
)

_MD_PARSER = MarkdownIt("commonmark").enable("table")


class InvalidUploadError(Exception):
    """Raised when an uploaded Markdown file fails validation (HTTP 400)."""

    status_code: int = 400


class UnsupportedMediaTypeError(InvalidUploadError):
    """Raised when an uploaded file does not have a .md/.markdown extension (HTTP 415)."""

    status_code: int = 415


class UploadTooLargeError(Exception):
    """Raised when an uploaded file exceeds MAX_IMPORT_FILE_BYTES (HTTP 413)."""

    status_code: int = 413


@dataclass(slots=True)
class ParsedSection:
    heading: str
    heading_level: int
    position: int
    content: str


def extract_safe_filename(filename: str | None) -> str:
    if not filename or "\x00" in filename:
        raise InvalidUploadError("Filename is missing or invalid")
    cleaned = filename.strip()
    if not cleaned:
        raise InvalidUploadError("Filename cannot be empty")
    parts = [part for part in _PATH_SPLIT_RE.split(cleaned) if part]
    if not parts:
        raise InvalidUploadError("Filename cannot be empty")
    basename = parts[-1].strip()
    if not basename or basename in {".", ".."}:
        raise InvalidUploadError("Filename is invalid")
    return basename


def validate_markdown_extension(filename: str | None) -> str:
    safe_name = extract_safe_filename(filename)
    dot_idx = safe_name.rfind(".")
    ext = safe_name[dot_idx:].lower() if dot_idx != -1 else ""
    if ext not in ALLOWED_MARKDOWN_EXTENSIONS:
        raise UnsupportedMediaTypeError(
            "Only .md and .markdown files are supported"
        )
    return safe_name


def normalize_slug(value: str) -> str:
    lowered = value.strip().lower()
    slug = _NON_SLUG_CHARS_RE.sub("-", lowered).strip("-")
    if not slug:
        raise ValueError("Slug cannot be empty after normalization")
    return slug


def slugify_document_name(name: str) -> str:
    cleaned = name.strip()
    if not cleaned or "\x00" in cleaned:
        raise ValueError("Document name cannot be empty")
    parts = [part for part in _PATH_SPLIT_RE.split(cleaned) if part]
    if not parts:
        raise ValueError("Document name cannot be empty")
    basename = _MD_EXT_RE.sub("", parts[-1].strip())
    return normalize_slug(basename)


def title_from_filename(filename: str) -> str:
    safe_name = extract_safe_filename(filename)
    stem = _MD_EXT_RE.sub("", safe_name)
    title = re.sub(r"[-_]+", " ", stem).strip()
    return title or "Untitled"


def validate_markdown_upload(
    filename: str | None,
    raw_bytes: bytes,
    max_bytes: int = MAX_IMPORT_FILE_BYTES,
) -> tuple[str, str]:
    safe_name = validate_markdown_extension(filename)
    if len(raw_bytes) > max_bytes:
        raise UploadTooLargeError(
            f"File exceeds maximum allowed size of {max_bytes} bytes"
        )
    if b"\x00" in raw_bytes:
        raise InvalidUploadError("File contains null bytes")
    try:
        decoded = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise InvalidUploadError("File must be valid UTF-8") from exc
    normalized = decoded.replace("\r\n", "\n").replace("\r", "\n")
    if not normalized.strip():
        raise InvalidUploadError("File is empty")
    return safe_name, normalized


def _extract_heading_text(inline_token) -> str:
    if inline_token.children:
        parts: list[str] = []
        for child in inline_token.children:
            if child.type in {"text", "code_inline", "html_inline"}:
                parts.append(child.content)
        joined = "".join(parts).strip()
        if joined:
            return joined
    return inline_token.content.strip()


def split_markdown_into_sections(
    markdown_text: str,
    fallback_title: str,
) -> list[ParsedSection]:
    normalized = markdown_text.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.split("\n")
    tokens = _MD_PARSER.parse(normalized)

    headings: list[tuple[int, int, int, str]] = []
    for idx, token in enumerate(tokens):
        if token.type == "heading_open" and token.level == 0 and token.map is not None:
            start_line, end_line = token.map
            level = int(token.tag[1])
            heading_text = fallback_title
            if idx + 1 < len(tokens) and tokens[idx + 1].type == "inline":
                extracted = _extract_heading_text(tokens[idx + 1])
                if extracted:
                    heading_text = extracted
            headings.append((start_line, end_line, level, heading_text))

    if not headings:
        return [
            ParsedSection(
                heading=fallback_title.strip() or "Untitled",
                heading_level=1,
                position=100,
                content=normalized.strip(),
            )
        ]

    raw_sections: list[tuple[str, int, str]] = []
    first_start = headings[0][0]
    if first_start > 0:
        preamble = "\n".join(lines[:first_start]).strip()
        if preamble:
            raw_sections.append((fallback_title.strip() or "Untitled", 1, preamble))

    for i, (_start_line, end_line, level, heading_text) in enumerate(headings):
        next_start = headings[i + 1][0] if i + 1 < len(headings) else len(lines)
        body = "\n".join(lines[end_line:next_start]).strip()
        raw_sections.append((heading_text, level, body))

    return [
        ParsedSection(
            heading=heading,
            heading_level=level,
            position=(idx + 1) * 100,
            content=body,
        )
        for idx, (heading, level, body) in enumerate(raw_sections)
    ]


def _is_dangerous_url(raw_url: str) -> bool:
    unescaped = html.unescape(raw_url).strip()
    if unescaped.startswith("<") and unescaped.endswith(">"):
        unescaped = unescaped[1:-1].strip()
    compact = _CONTROL_AND_WS_RE.sub("", unescaped)
    if not compact:
        return False
    if compact.startswith(("#", "/", "./", "../", "?")):
        return False
    match = _SCHEME_RE.match(compact)
    if not match:
        return False
    return match.group(1).lower() not in _ALLOWED_URL_SCHEMES


def _strip_dangerous_inline_links(text: str) -> str:
    out: list[str] = []
    i = 0
    length = len(text)

    while i < length:
        if text[i] == "[":
            # Locate matching closing ']'
            label_end = -1
            bracket_depth = 1
            j = i + 1
            while j < length:
                ch = text[j]
                if ch == "\\" and j + 1 < length:
                    j += 2
                    continue
                if ch == "[":
                    bracket_depth += 1
                elif ch == "]":
                    bracket_depth -= 1
                    if bracket_depth == 0:
                        label_end = j
                        break
                j += 1

            if label_end != -1 and label_end + 1 < length and text[label_end + 1] == "(":
                # Balanced-parentheses scan for link destination (handles alert(4) inside data: URLs)
                paren_depth = 1
                k = label_end + 2
                dest_end = -1
                while k < length:
                    ch = text[k]
                    if ch == "\\" and k + 1 < length:
                        k += 2
                        continue
                    if ch == "(":
                        paren_depth += 1
                    elif ch == ")":
                        paren_depth -= 1
                        if paren_depth == 0:
                            dest_end = k
                            break
                    k += 1

                if dest_end != -1:
                    raw_dest = text[label_end + 2 : dest_end].strip()
                    # Strip optional trailing Markdown link title before checking scheme
                    url_part = raw_dest
                    if raw_dest.startswith("<"):
                        gt_idx = raw_dest.find(">")
                        if gt_idx != -1:
                            url_part = raw_dest[1:gt_idx]
                    else:
                        url_part = raw_dest.split(None, 1)[0] if raw_dest else ""

                    if _is_dangerous_url(url_part):
                        # Drop the dangerous destination, keeping visible label text
                        is_image = bool(out and out[-1].endswith("!"))
                        if is_image:
                            out[-1] = out[-1][:-1]
                            out.append("")
                        else:
                            out.append(text[i + 1 : label_end])
                        i = dest_end + 1
                        continue

                    out.append(text[i : dest_end + 1])
                    i = dest_end + 1
                    continue

        out.append(text[i])
        i += 1

    return "".join(out)


def _mask_inline_code(text: str) -> tuple[str, dict[str, str]]:
    placeholders: dict[str, str] = {}
    out: list[str] = []
    i = 0
    length = len(text)
    sentinel_prefix = "\x00CHRONO_CODE_"
    while sentinel_prefix in text:
        sentinel_prefix = f"\x00{sentinel_prefix}"

    while i < length:
        if text[i] == "\\" and i + 1 < length and text[i + 1] == "`":
            out.append(text[i : i + 2])
            i += 2
            continue
        if text[i] == "`":
            tick_end = i
            while tick_end < length and text[tick_end] == "`":
                tick_end += 1
            tick_len = tick_end - i
            close_idx = -1
            search = tick_end
            while search < length:
                found = text.find("`" * tick_len, search)
                if found == -1:
                    break
                after = found + tick_len
                # Ensure exact backtick run length (CommonMark rule)
                if after < length and text[after] == "`":
                    while after < length and text[after] == "`":
                        after += 1
                    search = after
                    continue
                close_idx = found
                break

            if close_idx != -1:
                end = close_idx + tick_len
                token = f"{sentinel_prefix}{len(placeholders)}\x00"
                placeholders[token] = text[i:end]
                out.append(token)
                i = end
                continue

            out.append(text[i:tick_end])
            i = tick_end
            continue

        out.append(text[i])
        i += 1

    return "".join(out), placeholders


def _sanitize_ref_link_defs(text: str) -> str:
    def _replace(match: re.Match[str]) -> str:
        raw_url = match.group(2)
        if _is_dangerous_url(raw_url):
            return ""
        return match.group(0)

    return _REF_LINK_DEF_RE.sub(_replace, text)


def _sanitize_prose_segment(segment: str) -> str:
    if not segment:
        return segment

    masked, placeholders = _mask_inline_code(segment)

    # 1. Strip dangerous inline links and reference definitions before tag stripping
    #    so balanced destinations like data:text/html,<script>alert(4)</script> drop cleanly.
    cleaned = _strip_dangerous_inline_links(masked)
    cleaned = _sanitize_ref_link_defs(cleaned)

    # 2. Neutralize autolinks with disallowed schemes (<javascript:...>, <data:...>)
    cleaned = _AUTOLINK_RE.sub(
        lambda m: "" if _is_dangerous_url(m.group(1)) else m.group(0),
        cleaned,
    )

    # 3. Strip dangerous paired elements (including their inner script/style/svg body)
    cleaned = _DANGEROUS_PAIRED_ELEMENTS_RE.sub("", cleaned)

    # 4. Pass remaining HTML comments and HTML tags through nh3 without touching prose '>' or 'a < b'
    cleaned = _HTML_COMMENT_RE.sub("", cleaned)
    cleaned = _HTML_TAG_RE.sub(lambda m: nh3.clean(m.group(0)), cleaned)

    # 5. Restore inline code spans verbatim
    for token, original in placeholders.items():
        cleaned = cleaned.replace(token, original)

    return cleaned


def sanitize_markdown(text: str) -> str:
    if not text:
        return text

    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.split("\n")
    tokens = _MD_PARSER.parse(normalized)

    code_lines: set[int] = set()
    html_block_ranges: list[tuple[int, int]] = []
    for token in tokens:
        if token.map is None:
            continue
        start_line, end_line = token.map
        if token.type in {"fence", "code_block"}:
            code_lines.update(range(start_line, min(end_line, len(lines))))
        elif token.type == "html_block" and token.level == 0:
            html_block_ranges.append((start_line, min(end_line, len(lines))))

    html_block_starts: dict[int, int] = dict(html_block_ranges)
    html_block_skip: set[int] = set()
    for start_line, end_line in html_block_ranges:
        html_block_skip.update(range(start_line + 1, end_line))

    result_lines: list[str] = []
    prose_buffer: list[str] = []

    def _flush_prose() -> None:
        if not prose_buffer:
            return
        sanitized = _sanitize_prose_segment("\n".join(prose_buffer))
        result_lines.extend(sanitized.split("\n"))
        prose_buffer.clear()

    idx = 0
    while idx < len(lines):
        if idx in code_lines:
            _flush_prose()
            result_lines.append(lines[idx])
            idx += 1
        elif idx in html_block_starts:
            _flush_prose()
            end_line = html_block_starts[idx]
            block_text = "\n".join(lines[idx:end_line])
            cleaned_block = _DANGEROUS_PAIRED_ELEMENTS_RE.sub("", block_text)
            cleaned_block = nh3.clean(cleaned_block)
            if cleaned_block:
                result_lines.extend(cleaned_block.split("\n"))
            idx = end_line
        elif idx in html_block_skip:
            idx += 1
        else:
            prose_buffer.append(lines[idx])
            idx += 1

    _flush_prose()
    return "\n".join(result_lines)
