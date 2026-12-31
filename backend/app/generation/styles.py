import re
from collections.abc import Sequence
from dataclasses import dataclass

from app.projects.config import (
    MAX_STYLE_PROFILE_CHARS,
    ProjectDocConfig,
    StyleStandard,
    extract_markdown_headings,
)

MAX_STYLE_SAMPLE_DOCS = 3
MAX_STYLE_SAMPLE_CHARS = 6000

STANDARD_STYLE_SPECS: dict[StyleStandard, str] = {
    "google_dev_docs": (
        "Follow the Google Developer Docs Style Guide: write in direct second-person voice ('you') "
        "using active imperative steps, scannable H2/H3 headings, short paragraphs, and concrete "
        "code or CLI examples placed before lengthy prose."
    ),
    "diataxis": (
        "Follow the Diataxis Framework: keep each page clearly focused on one mode "
        "(Tutorial, How-To Guide, Reference, or Explanation). Do not mix step-by-step tutorial "
        "narration into factual reference tables, and organize headings strictly for the page's purpose."
    ),
    "arc42_ieee": (
        "Follow the arc42 / ISO-IEEE 42010 architecture documentation style: use structured "
        "architectural sections covering Context and Scope, Building Blocks and Components, "
        "Runtime Flows, Key Decisions, and Constraints/Risks with crisp technical diagrams or tables where helpful."
    ),
    "stripe_reference": (
        "Follow a Stripe-style developer reference layout: open with a one-sentence summary, "
        "present structured parameter/endpoint/module Markdown tables, document error responses and edge cases, "
        "and include concise copy-pasteable code or request/response snippets."
    ),
}

_FENCE_OPEN_RE = re.compile(r"^[ ]{0,3}(`{3,}|~{3,})")
_TABLE_SEP_RE = re.compile(r"^[ ]{0,3}\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$")
_BULLET_RE = re.compile(r"^[ ]{0,3}(?:[-*+]|\d+\.)[ \t]+\S+")
_SECOND_PERSON_RE = re.compile(r"\b(?:you|your|you'll|you're|you've)\b", re.IGNORECASE)
_IMPERATIVE_START_RE = re.compile(
    r"^(?:run|install|set|add|create|configure|start|stop|open|copy|pass|call|use|check|verify|update|build|deploy|send|define)\b",
    re.IGNORECASE,
)


@dataclass(slots=True)
class StyleMetrics:
    sample_doc_count: int = 0
    avg_section_words: int = 0
    max_heading_depth: int = 2
    code_blocks_per_doc: float = 0.0
    uses_tables: bool = False
    uses_bullet_lists: bool = False
    voice: str = "neutral"


def _strip_fences_and_count(markdown_text: str) -> tuple[str, int]:
    """Return prose outside fenced code blocks plus the count of fenced code blocks."""
    prose_lines: list[str] = []
    code_blocks = 0
    fence_char: str | None = None
    fence_len = 0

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

        fence_match = _FENCE_OPEN_RE.match(line)
        if fence_match:
            token = fence_match.group(1)
            fence_char = token[0]
            fence_len = len(token)
            code_blocks += 1
            continue

        prose_lines.append(line)

    return "\n".join(prose_lines), code_blocks


def analyze_docs_style(docs: Sequence[tuple[str, str]]) -> StyleMetrics:
    samples: list[str] = []
    remaining = MAX_STYLE_SAMPLE_CHARS

    for _path, content in docs:
        if len(samples) >= MAX_STYLE_SAMPLE_DOCS or remaining <= 0:
            break
        cleaned = content.strip()
        if not cleaned:
            continue
        snippet = cleaned[:remaining]
        samples.append(snippet)
        remaining -= len(snippet)

    if not samples:
        return StyleMetrics()

    total_code_blocks = 0
    total_sections = 0
    total_prose_words = 0
    max_heading_depth = 1
    uses_tables = False
    uses_bullet_lists = False
    second_person_hits = 0
    imperative_hits = 0

    for sample in samples:
        prose, code_blocks = _strip_fences_and_count(sample)
        total_code_blocks += code_blocks

        headings = extract_markdown_headings(sample, max_headings=50)
        total_sections += max(1, len(headings))

        for line in prose.splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            if stripped.startswith("#"):
                level = len(stripped) - len(stripped.lstrip("#"))
                if 1 <= level <= 3 and level > max_heading_depth:
                    max_heading_depth = level
                continue
            if _TABLE_SEP_RE.match(line):
                uses_tables = True
                continue
            if _BULLET_RE.match(line):
                uses_bullet_lists = True
            words = re.findall(r"[A-Za-z0-9_']+", stripped)
            total_prose_words += len(words)
            second_person_hits += len(_SECOND_PERSON_RE.findall(stripped))
            if _IMPERATIVE_START_RE.match(stripped):
                imperative_hits += 1

    count = len(samples)
    avg_section_words = round(total_prose_words / max(1, total_sections))
    code_blocks_per_doc = round(total_code_blocks / count, 1)

    if second_person_hits >= 3 and second_person_hits >= imperative_hits:
        voice = "second_person"
    elif imperative_hits >= 2:
        voice = "imperative"
    else:
        voice = "neutral"

    return StyleMetrics(
        sample_doc_count=count,
        avg_section_words=avg_section_words,
        max_heading_depth=max(2, min(3, max_heading_depth)),
        code_blocks_per_doc=code_blocks_per_doc,
        uses_tables=uses_tables,
        uses_bullet_lists=uses_bullet_lists,
        voice=voice,
    )


def extract_style_profile(
    docs: Sequence[tuple[str, str]],
    custom_notes: str = "",
) -> str:
    """Compile a strictly structural style summary without copying raw repo prose."""
    metrics = analyze_docs_style(docs)
    if metrics.sample_doc_count == 0:
        return ""

    voice_desc = {
        "second_person": "direct second-person voice ('you'/'your')",
        "imperative": "active imperative phrasing for actions and steps",
        "neutral": "concise neutral technical reference tone",
    }[metrics.voice]

    lines = [
        f"Match existing repository documentation style (measured from {metrics.sample_doc_count} doc(s)):",
        f"- Tone: {voice_desc}.",
        f"- Heading depth: organize up to H{metrics.max_heading_depth} sections.",
        f"- Section length: target roughly {max(40, metrics.avg_section_words)} words per section.",
    ]
    if metrics.code_blocks_per_doc >= 1.0:
        lines.append(
            f"- Code examples: include concrete fenced code blocks (~{metrics.code_blocks_per_doc} per page)."
        )
    else:
        lines.append("- Code examples: keep code blocks brief and focused on essential commands or signatures.")
    if metrics.uses_tables:
        lines.append("- Formatting: use Markdown tables for structured options, endpoints, or fields.")
    if metrics.uses_bullet_lists:
        lines.append("- Lists: use concise bullet or numbered lists for steps and enumerations.")

    notes = custom_notes.strip()
    if notes:
        lines.append(f"- User style note: {notes}")

    profile = "\n".join(lines)
    if len(profile) > MAX_STYLE_PROFILE_CHARS:
        return profile[: MAX_STYLE_PROFILE_CHARS - 3].rstrip() + "..."
    return profile


def compile_style_guidance(config: ProjectDocConfig | None) -> str:
    if config is None:
        return STANDARD_STYLE_SPECS["google_dev_docs"]

    if config.style_mode == "match_existing" and config.style_profile.strip():
        base = config.style_profile.strip()
    else:
        base = STANDARD_STYLE_SPECS[config.style_standard]

    notes = config.custom_style_notes.strip()
    if notes and notes not in base:
        return f"{base}\n- User style note: {notes}"
    return base
