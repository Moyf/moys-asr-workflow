"""Cue-local foreground colours, bound to the exact source text."""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from maw.inline_bold import _boundary, text_crc32

SCHEMA = "maw.inline-color.v1"
ColorRange = tuple[int, int, str]


def checked_color_ranges(text: str, ranges: object) -> tuple[ColorRange, ...] | None:
    if not isinstance(text, str) or not isinstance(ranges, (list, tuple)):
        return None
    spans: set[ColorRange] = set()
    for item in ranges:
        if not isinstance(item, (list, tuple)) or len(item) != 3:
            return None
        start, end, color = item
        if type(start) is not int or type(end) is not int or not 0 <= start < end <= len(text):
            return None
        if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            return None
        spans.add((start, end, color.upper()))

    merged: list[ColorRange] = []
    for start, end, color in sorted(spans):
        if merged and start < merged[-1][1]:
            return None
        if merged and start == merged[-1][1] and color == merged[-1][2]:
            merged[-1] = (merged[-1][0], end, color)
        else:
            merged.append((start, end, color))
    if any(not _boundary(text, start) or not _boundary(text, end) for start, end, _ in merged):
        return None
    return tuple(merged)


def valid_inline_color(segment: Mapping[str, object]) -> tuple[ColorRange, ...]:
    if not isinstance(segment, Mapping):
        return ()
    text, data = segment.get("text"), segment.get("inline_color")
    if not isinstance(text, str) or not isinstance(data, Mapping) or data.get("schema") != SCHEMA:
        return ()
    try:
        if data.get("text_crc32") != text_crc32(text):
            return ()
    except UnicodeEncodeError:
        return ()
    return checked_color_ranges(text, data.get("ranges")) or ()


def make_inline_color(text: str, ranges: Sequence[Sequence[object]]) -> dict[str, object]:
    checked = checked_color_ranges(text, ranges)
    if checked is None:
        raise ValueError("局部颜色或范围无效，或切开可见字符。")
    return {"schema": SCHEMA, "text_crc32": text_crc32(text), "ranges": [list(span) for span in checked]}
