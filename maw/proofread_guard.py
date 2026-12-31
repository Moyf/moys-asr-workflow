"""Conservative review signals for subtitle proofreading, not semantic proof."""

from __future__ import annotations

import difflib
import unicodedata
from collections.abc import Mapping, Sequence
from itertools import groupby


def _normalized(value: object) -> str:
    value = unicodedata.normalize("NFC", str(value or ""))
    return "".join(c for c in value if not c.isspace() and not unicodedata.category(c).startswith("P"))


def _similarity(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() if a and b else 0.0


def _omits_whole_cues(candidate: str, source_parts: Sequence[str], own: str) -> bool:
    """Detect an exact merge with a complete contiguous source span removed."""
    missing_length = len(own) - len(candidate)
    if len(source_parts) < 2 or missing_length <= 0:
        return False
    offsets = [0]
    for text in source_parts:
        offsets.append(offsets[-1] + len(text))
    boundaries = set(offsets)
    return any(start + missing_length in boundaries
               and candidate == own[:start] + own[start + missing_length:]
               for start in offsets[:-1])


def review_signals(response: Mapping, batch: Sequence[Mapping], context: Sequence[Mapping]) -> set[str]:
    """Compare groups against their own source and immediate neighbours.

    These heuristics can miss drift and can also flag legitimate edits. A flag
    triggers a retry and human review, never a claim that the text is wrong.
    """
    positions = {str(c["id"]): i for i, c in enumerate(context)}
    sources = [_normalized(c.get("text")) for c in context]
    signals: set[str] = set()
    # The sanitizer permits consecutive one-ID groups for a split. Score their
    # combined text against its source; keep the original groups for timing.
    for ids, parts in groupby(response.get("groups", []), key=lambda group: group["source_ids"]):
        start, end = positions[ids[0]], positions[ids[-1]]
        candidate_parts = [_normalized(part["text"]) for part in parts]
        candidate = "".join(candidate_parts)
        source_parts = sources[start:end + 1]
        own = "".join(source_parts)
        # Punctuation-only text is still a valid group to the sanitizer.
        # Do not let it erase all source content (or invent words for an
        # empty/punctuation-only source). Pure punctuation edits stay legal.
        if bool(own) != bool(candidate):
            signals.add("长度异常")
            continue
        if not own:
            continue
        # Legal IDs do not prove textual coverage. Catch exact full-cue
        # omissions in a merge and an entire source duplicated in a split,
        # including those inside the normal similarity/length thresholds.
        if _omits_whole_cues(candidate, source_parts, own):
            signals.add("疑似整句遗漏")
        if len(ids) == 1 and candidate_parts.count(own) > 1:
            signals.add("疑似整句重复")
        ratio = len(candidate) / len(own)
        if ratio < 0.5 or ratio > 2:
            signals.add("长度异常")
        own_score = _similarity(candidate, own)
        if own_score < 0.5:
            signals.add("疑似 ID 漂移")
        for neighbour in (start - 1, end + 1):
            if not 0 <= neighbour < len(sources):
                continue
            other = sources[neighbour]
            other_score = _similarity(candidate, other)
            if other and candidate == other and candidate != own:
                signals.add("疑似 ID 漂移")
            if own_score < 0.5 and other_score > own_score + 0.2 and other_score >= 0.5:
                signals.add("疑似 ID 漂移")
            # A substantial undeclared neighbour embedded in the output may
            # represent a merge whose ID was omitted. Ignore tiny fragments.
            if len(other) >= 5 and other in candidate and other not in own:
                signals.add("疑似 ID 漂移")
    return signals
