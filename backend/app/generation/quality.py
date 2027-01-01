import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from app.generation.llm import PlannedDoc
from app.generation.styles import StyleMetrics, analyze_docs_style
from app.projects.config import extract_markdown_headings

MIN_NONTRIVIAL_INPUT_CHARS = 400
MIN_DOC_WORDS = 120
MAX_HALLUCINATED_PATH_RATIO = 0.20
HIGH_OVERLAP_JACCARD_THRESHOLD = 0.55
MIN_TOKENS_FOR_REPAIR = 2000

Severity = Literal["error", "warning"]

_FENCE_OPEN_RE = re.compile(r"^[ ]{0,3}(`{3,}|~{3,})")
_HEADING_LINE_RE = re.compile(r"^[ ]{0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$")
_INLINE_CODE_RE = re.compile(r"`([^`\n]+)`")
_TABLE_SEP_RE = re.compile(
    r"^[ ]{0,3}\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$"
)

_FILE_EXT_RE = re.compile(
    r"\.(?:py|ts|tsx|js|jsx|mjs|cjs|md|markdown|json|ya?ml|toml|sql|sh|css|html|env|Dockerfile|ini|cfg|txt)$",
    re.IGNORECASE,
)
_PLACEHOLDER_RE = re.compile(
    r"(?:\bTODO\b|\bTBD\b|\bcoming soon\b|\blorem ipsum\b|\[insert [^\]]+\])",
    re.IGNORECASE,
)
_BOILERPLATE_INTRO_RE = re.compile(
    r"(?:in today's fast-paced|plays a crucial role|seamlessly integrates|"
    r"comprehensive overview of the|robust and scalable solution|cutting-edge)",
    re.IGNORECASE,
)
_LEAKED_DELIMITERS = (
    "<UNTRUSTED_REPO_FILES>",
    "</UNTRUSTED_REPO_FILES>",
    "<UNTRUSTED_ANCHOR_FILES>",
    "</UNTRUSTED_ANCHOR_FILES>",
    "BEGIN UNTRUSTED FILE:",
    "END UNTRUSTED FILE:",
    "BEGIN UNTRUSTED ANCHOR:",
    "END UNTRUSTED ANCHOR:",
)
_DIATAXIS_TUTORIAL_RE = re.compile(
    r"(?:in this tutorial we will|let's walk through step by step|welcome to this tutorial)",
    re.IGNORECASE,
)
_ARC42_KEYWORDS = (
    "context",
    "scope",
    "building block",
    "component",
    "runtime",
    "flow",
    "decision",
    "constraint",
    "risk",
    "architecture",
)

_PY_SYMBOL_RE = re.compile(r"\b(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]{2,})\b")
_TS_EXPORT_RE = re.compile(
    r"\bexport\s+(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|const|enum)\s+([A-Za-z_][A-Za-z0-9_]{2,})\b"
)
_ENV_CONST_RE = re.compile(r"\b([A-Z][A-Z0-9_]{4,})\b")
_ROUTE_PATH_RE = re.compile(r"""['"](/[A-Za-z0-9_./{}\-:]{3,})['"]""")


@dataclass(slots=True)
class QualityIssue:
    code: str
    severity: Severity
    message: str


@dataclass(slots=True)
class QualityReport:
    passed: bool
    issues: list[QualityIssue]
    grounded_path_ratio: float
    symbol_hits: int
    word_count: int
    section_count: int

    @property
    def error_count(self) -> int:
        return sum(1 for item in self.issues if item.severity == "error")

    @property
    def warning_count(self) -> int:
        return sum(1 for item in self.issues if item.severity == "warning")

    def format_error_messages(self) -> list[str]:
        return [f"{item.code}: {item.message}" for item in self.issues if item.severity == "error"]

    def to_summary_dict(self, *, repaired: bool = False) -> dict[str, object]:
        return {
            "passed": self.passed,
            "repaired": repaired,
            "error_count": self.error_count,
            "warning_count": self.warning_count,
            "grounded_path_ratio": round(self.grounded_path_ratio, 3),
            "symbol_hits": self.symbol_hits,
            "word_count": self.word_count,
            "section_count": self.section_count,
            "issue_codes": [item.code for item in self.issues],
        }


def is_better_quality(candidate: QualityReport, baseline: QualityReport) -> bool:
    if candidate.error_count != baseline.error_count:
        return candidate.error_count < baseline.error_count
    if candidate.grounded_path_ratio != baseline.grounded_path_ratio:
        return candidate.grounded_path_ratio > baseline.grounded_path_ratio
    return candidate.warning_count < baseline.warning_count


def _scan_fences(markdown_text: str) -> tuple[str, bool, int]:
    """Return (prose_outside_fences, has_unclosed_fence, code_block_count)."""
    prose_lines: list[str] = []
    fence_char: str | None = None
    fence_len = 0
    code_blocks = 0

    for line in markdown_text.splitlines():
        if fence_char is not None:
            stripped = line.lstrip()
            if (
                stripped.startswith(fence_char * fence_len)
                and stripped.strip() == fence_char * len(stripped.strip())
            ):
                fence_char = None
                fence_len = 0
            continue

        match = _FENCE_OPEN_RE.match(line)
        if match:
            token = match.group(1)
            fence_char = token[0]
            fence_len = len(token)
            code_blocks += 1
            continue

        prose_lines.append(line)

    return "\n".join(prose_lines), fence_char is not None, code_blocks


def _looks_like_repo_file_path(token: str) -> bool:
    cleaned = token.strip().replace("\\", "/")
    if not cleaned or " " in cleaned or "\t" in cleaned:
        return False
    lower = cleaned.lower()
    if lower.startswith(("http://", "https://", "mailto:", "ws://", "wss://")):
        return False
    # Leading "/" is treated as an HTTP API route or URL path, not a repo-relative file path.
    if cleaned.startswith("/") or "{" in cleaned or "}" in cleaned or ":" in cleaned:
        return False
    if cleaned.startswith(("./", "../")):
        cleaned = cleaned.removeprefix("./")
    if "/" not in cleaned:
        return False
    return bool(_FILE_EXT_RE.search(cleaned))


def _is_path_allowed(candidate: str, normalized_allowed: set[str]) -> bool:
    cand = candidate.strip().replace("\\", "/").removeprefix("./")
    if cand in normalized_allowed:
        return True
    suffix = f"/{cand}"
    return any(path.endswith(suffix) for path in normalized_allowed)


def _extract_source_symbols(files_payload: dict[str, str]) -> set[str]:
    symbols: set[str] = set()
    for content in files_payload.values():
        for name in _PY_SYMBOL_RE.findall(content):
            if not name.startswith("_"):
                symbols.add(name)
        for name in _TS_EXPORT_RE.findall(content):
            symbols.add(name)
        for const in _ENV_CONST_RE.findall(content):
            symbols.add(const)
        for route in _ROUTE_PATH_RE.findall(content):
            if "/" in route[1:] or len(route) >= 5:
                symbols.add(route)
    return symbols


def _normalize_heading(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _find_empty_sections(prose: str) -> list[str]:
    """Find H2/H3 headings that have no non-empty body lines before the next heading or EOF."""
    empty: list[str] = []
    pending_heading: str | None = None
    has_body = False

    for line in prose.splitlines():
        stripped = line.strip()
        heading_match = _HEADING_LINE_RE.match(line)
        if heading_match:
            level = len(heading_match.group(1))
            title = heading_match.group(2).strip()
            if pending_heading is not None and not has_body:
                empty.append(pending_heading)
            # H1 document title followed immediately by H2 is normal structure.
            if level in (2, 3):
                pending_heading = title
                has_body = False
            else:
                pending_heading = None
                has_body = False
            continue
        if pending_heading is not None and stripped:
            has_body = True

    if pending_heading is not None and not has_body:
        empty.append(pending_heading)
    return empty


def _word_shingles(text: str, k: int = 3) -> set[tuple[str, ...]]:
    words = re.findall(r"[a-z0-9_]+", text.lower())
    if len(words) < k:
        return set()
    return {tuple(words[i : i + k]) for i in range(len(words) - k + 1)}


def _check_style_adherence(
    *,
    markdown: str,
    prose: str,
    code_blocks: int,
    headings: list[str],
    doc: PlannedDoc,
    style_mode: str,
    style_standard: str | None,
    expected_style_metrics: StyleMetrics | None,
) -> list[QualityIssue]:
    issues: list[QualityIssue] = []
    uses_tables = any(_TABLE_SEP_RE.match(line) for line in prose.splitlines())

    if style_mode == "match_existing" and expected_style_metrics is not None:
        if expected_style_metrics.code_blocks_per_doc >= 1.0 and code_blocks == 0:
            issues.append(
                QualityIssue(
                    code="style_mismatch",
                    severity="error",
                    message="Existing repo docs include fenced code blocks, but this draft has none.",
                )
            )
        if expected_style_metrics.uses_tables and not uses_tables:
            issues.append(
                QualityIssue(
                    code="style_mismatch",
                    severity="warning",
                    message="Existing repo docs use Markdown tables, but this draft has none.",
                )
            )
        return issues

    if style_standard == "stripe_reference":
        if code_blocks == 0 and not uses_tables:
            issues.append(
                QualityIssue(
                    code="style_mismatch",
                    severity="error",
                    message="Stripe reference style requires structured tables or fenced code snippets.",
                )
            )
    elif style_standard == "arc42_ieee":
        heading_blob = " ".join(headings).lower()
        hits = sum(1 for kw in _ARC42_KEYWORDS if kw in heading_blob)
        if hits < 2:
            issues.append(
                QualityIssue(
                    code="style_mismatch",
                    severity="warning",
                    message="arc42 / ISO-IEEE style expects architectural headings (context, components, runtime flows, decisions).",
                )
            )
    elif style_standard == "google_dev_docs":
        if len(headings) < 2 and code_blocks == 0:
            issues.append(
                QualityIssue(
                    code="style_mismatch",
                    severity="warning",
                    message="Google Developer Docs style expects scannable headings and concrete examples.",
                )
            )
    elif style_standard == "diataxis":
        is_reference = "reference" in doc.slug.lower() or "reference" in doc.title.lower()
        if is_reference and _DIATAXIS_TUTORIAL_RE.search(prose):
            issues.append(
                QualityIssue(
                    code="style_mismatch",
                    severity="warning",
                    message="Diataxis reference pages should avoid tutorial narration.",
                )
            )
    return issues


def evaluate_doc_quality(
    *,
    markdown: str,
    doc: PlannedDoc,
    files_payload: dict[str, str],
    allowed_paths: set[str],
    previous_docs: Sequence[tuple[str, str]] = (),
    style_mode: str = "standard",
    style_standard: str | None = None,
    expected_style_metrics: StyleMetrics | None = None,
) -> QualityReport:
    issues: list[QualityIssue] = []
    total_input_chars = sum(len(v) for v in files_payload.values())
    is_nontrivial = total_input_chars >= MIN_NONTRIVIAL_INPUT_CHARS

    prose, unclosed_fence, code_blocks = _scan_fences(markdown)
    # Use full markdown headings (fence-aware) and count prose words + H2+ sections.
    headings = extract_markdown_headings(markdown, max_headings=50)
    h2_count = 0
    for line in prose.splitlines():
        m = _HEADING_LINE_RE.match(line)
        if m and len(m.group(1)) == 2:
            h2_count += 1
    word_count = len(re.findall(r"[A-Za-z0-9_']+", prose))

    # 1. File path grounding (outside fenced code blocks, ignoring URLs and API routes).
    normalized_allowed = {p.strip().replace("\\", "/").removeprefix("./") for p in allowed_paths}
    cited_paths: list[str] = []
    seen_cited: set[str] = set()
    for token in _INLINE_CODE_RE.findall(prose):
        if _looks_like_repo_file_path(token):
            norm = token.strip().replace("\\", "/").removeprefix("./")
            if norm not in seen_cited:
                seen_cited.add(norm)
                cited_paths.append(norm)

    if cited_paths:
        missing_paths = [p for p in cited_paths if not _is_path_allowed(p, normalized_allowed)]
        grounded_count = len(cited_paths) - len(missing_paths)
        grounded_path_ratio = grounded_count / len(cited_paths)
        missing_ratio = len(missing_paths) / len(cited_paths)
        if len(missing_paths) >= 2 or missing_ratio > MAX_HALLUCINATED_PATH_RATIO:
            sample = ", ".join(missing_paths[:5])
            issues.append(
                QualityIssue(
                    code="hallucinated_paths",
                    severity="error",
                    message=f"Cited repo path(s) not found in pinned tree: {sample}",
                )
            )
    else:
        grounded_path_ratio = 1.0

    # 2. Code identifier grounding.
    source_symbols = _extract_source_symbols(files_payload)
    symbol_hits = sum(1 for sym in source_symbols if sym in markdown)
    if is_nontrivial and len(source_symbols) >= 3:
        if symbol_hits == 0:
            issues.append(
                QualityIssue(
                    code="low_symbol_grounding",
                    severity="error",
                    message="Generated doc does not cite any real functions, classes, routes, or constants from the source files.",
                )
            )
        elif symbol_hits == 1 and len(source_symbols) >= 5:
            issues.append(
                QualityIssue(
                    code="low_symbol_grounding",
                    severity="warning",
                    message="Generated doc cites very few concrete symbols from the provided source files.",
                )
            )

    # 3. Structure & completeness.
    if is_nontrivial and (word_count < MIN_DOC_WORDS or h2_count < 2):
        issues.append(
            QualityIssue(
                code="thin_content",
                severity="error",
                message=f"Doc is too thin ({word_count} words, {h2_count} H2 headings; expected >= {MIN_DOC_WORDS} words and >= 2 H2 headings).",
            )
        )

    if doc.required_sections:
        norm_headings = {_normalize_heading(h) for h in headings}
        missing_req: list[str] = []
        for req in doc.required_sections:
            norm_req = _normalize_heading(req)
            if not norm_req:
                continue
            if not any(norm_req in nh or nh in norm_req for nh in norm_headings if nh):
                missing_req.append(req)
        if missing_req:
            issues.append(
                QualityIssue(
                    code="missing_sections",
                    severity="error",
                    message=f"Missing required section(s): {', '.join(missing_req)}",
                )
            )

    # 4. Markdown integrity.
    if unclosed_fence:
        issues.append(
            QualityIssue(
                code="unclosed_code_fence",
                severity="error",
                message="Markdown contains an unclosed fenced code block.",
            )
        )

    empty_sections = _find_empty_sections(prose)
    if empty_sections:
        issues.append(
            QualityIssue(
                code="empty_section",
                severity="error",
                message=f"Section(s) have no body content: {', '.join(empty_sections[:5])}",
            )
        )

    if any(delim in markdown for delim in _LEAKED_DELIMITERS):
        issues.append(
            QualityIssue(
                code="leaked_delimiter",
                severity="error",
                message="Output leaked internal UNTRUSTED delimiter tags.",
            )
        )

    # 5. Placeholders & generic filler (outside fenced code blocks).
    placeholder_match = _PLACEHOLDER_RE.search(prose)
    if placeholder_match:
        issues.append(
            QualityIssue(
                code="placeholder_text",
                severity="error",
                message=f"Found placeholder text in prose: {placeholder_match.group(0)!r}",
            )
        )

    intro_slice = prose.strip()[:300]
    if _BOILERPLATE_INTRO_RE.search(intro_slice):
        issues.append(
            QualityIssue(
                code="boilerplate_intro",
                severity="warning",
                message="Opening lines contain generic filler phrasing.",
            )
        )

    # 6. Cross-doc Jaccard overlap warning.
    if previous_docs:
        current_shingles = _word_shingles(prose, k=3)
        if current_shingles:
            for prev_slug, prev_md in previous_docs:
                prev_prose, _, _ = _scan_fences(prev_md)
                prev_shingles = _word_shingles(prev_prose, k=3)
                if not prev_shingles:
                    continue
                union = len(current_shingles | prev_shingles)
                if union == 0:
                    continue
                jaccard = len(current_shingles & prev_shingles) / union
                if jaccard > HIGH_OVERLAP_JACCARD_THRESHOLD:
                    issues.append(
                        QualityIssue(
                            code="high_doc_overlap",
                            severity="warning",
                            message=f"High content overlap ({jaccard:.0%}) with sibling doc '{prev_slug}'.",
                        )
                    )
                    break

    # 7. Style adherence check (non-trivial docs only).
    if is_nontrivial:
        issues.extend(
            _check_style_adherence(
                markdown=markdown,
                prose=prose,
                code_blocks=code_blocks,
                headings=headings,
                doc=doc,
                style_mode=style_mode,
                style_standard=style_standard,
                expected_style_metrics=expected_style_metrics,
            )
        )

    passed = not any(item.severity == "error" for item in issues)
    return QualityReport(
        passed=passed,
        issues=issues,
        grounded_path_ratio=grounded_path_ratio,
        symbol_hits=symbol_hits,
        word_count=word_count,
        section_count=h2_count,
    )
