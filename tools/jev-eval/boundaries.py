"""Offline benchmark preparation from an in-memory MAW cue. Never sends text."""
import re

from maw.postprocess_resegment import boundary_penalty, safe_boundary, source_units


def propose(segment):
    """Pick at most one word boundary, without looking at a reference label."""
    units = source_units(segment, 0)
    text = segment["text"]
    offset = 0
    candidates = []
    for before, after in zip(units, units[1:]):
        offset += len(before.text)
        left, right = text[:offset], text[offset:]
        gap = after.start - before.end
        punct = bool(re.search(r"[，。！？；：,.!?;:]\s*$", left))
        if not punct and gap < 120:
            continue
        if not safe_boundary(left, right) or boundary_penalty(left, right):
            continue
        if min(len(re.findall(r"\w", s)) for s in (left, right)) < 4:
            continue
        if not re.match(r"\s*\w", right) or not before.start < before.end or not after.start < after.end:
            continue
        candidates.append((punct, gap, -abs(len(left) - len(right)), offset))
    if not candidates:
        return None
    punct, gap, _, offset = max(candidates)
    return {"left": text[:offset], "right": text[offset:], "gapMs": gap}, punct
