"""Conservative review signals for subtitle proofreading, not semantic proof."""

from __future__ import annotations

import difflib
import unicodedata
from collections.abc import Mapping, Sequence
from itertools import groupby


def _normalized(value: object) -> str:
    return "".join(c for c in str(value or "") if not c.isspace() and not unicodedata.category(c).startswith("P"))


def _similarity(a: str, b: str) -> float:
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() if a and b else 0.0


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
        candidate = "".join(_normalized(part["text"]) for part in parts)
        own = "".join(sources[start:end + 1])
        if not own or not candidate:
            continue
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
            if own_score < 0.5 and other_score > own_score + 0.2 and other_score >= 0.5:
                signals.add("疑似 ID 漂移")
            # A substantial undeclared neighbour embedded in the output may
            # represent a merge whose ID was omitted. Ignore tiny fragments.
            if len(other) >= 5 and other in candidate and other not in own:
                signals.add("疑似 ID 漂移")
    return signals
