"""Small cross-language inline-bold validity contract; no model dependencies."""

from __future__ import annotations

import unicodedata
import zlib
from collections.abc import Mapping, Sequence

SCHEMA = "maw.inline-bold.v1"


def text_crc32(text: str) -> str:
    return f"{zlib.crc32(text.encode('utf-8')) & 0xffffffff:08x}"


def _regional(char: str) -> bool:
    return 0x1F1E6 <= ord(char) <= 0x1F1FF


def _boundary(text: str, index: int) -> bool:
    if index <= 0 or index >= len(text):
        return True
    before, after = text[index - 1], text[index]
    code = ord(after)
    if (before == "\r" and after == "\n") or before == "\u200d" or after == "\u200d" or unicodedata.category(after).startswith("M") or 0xFE00 <= code <= 0xFE0F or 0xE0100 <= code <= 0xE01EF or 0x1F3FB <= code <= 0x1F3FF:
        return False
    if _regional(before) and _regional(after):
        cursor = index - 1
        while cursor >= 0 and _regional(text[cursor]):
            cursor -= 1
        return (index - cursor - 1) % 2 == 0
    return True


def checked_ranges(text: str, ranges: object) -> tuple[tuple[int, int], ...] | None:
    if not isinstance(text, str) or not isinstance(ranges, (list, tuple)):
        return None
    merged: list[tuple[int, int]] = []
    for item in ranges:
        if not isinstance(item, (list, tuple)) or len(item) != 2 or any(type(x) is not int for x in item):
            return None
        start, end = item
        if not 0 <= start < end <= len(text) or (merged and start < merged[-1][1]):
            return None
        if merged and start == merged[-1][1]:
            merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    if any(not _boundary(text, start) or not _boundary(text, end) for start, end in merged):
        return None
    return tuple(merged)


def valid_inline_bold(segment: Mapping[str, object]) -> tuple[tuple[int, int], ...]:
    text, data = segment.get("text"), segment.get("inline_bold")
    if not isinstance(text, str) or not isinstance(data, Mapping) or data.get("schema") != SCHEMA:
        return ()
    try:
        if data.get("text_crc32") != text_crc32(text):
            return ()
    except UnicodeEncodeError:
        return ()
    return checked_ranges(text, data.get("ranges")) or ()


def make_inline_bold(text: str, ranges: Sequence[Sequence[int]]) -> dict[str, object]:
    checked = checked_ranges(text, ranges)
    if checked is None:
        raise ValueError("粗体范围无效或切开可见字符。")
    return {"schema": SCHEMA, "text_crc32": text_crc32(text), "ranges": [list(span) for span in checked]}
