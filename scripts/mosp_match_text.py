#!/usr/bin/env python3
"""Align a MAW ``.mosp`` project with a corrected manuscript and emit SRT.

The implementation intentionally uses only Python's standard library.  MAW's
word/item-level timing is spread over normalized characters for alignment.
Launcher matching projects the alignment back onto the original timed items.
"""

from __future__ import annotations

import argparse
import copy
import difflib
import json
import math
import re
import sys
import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Iterator, Sequence
_PACKAGE_ROOT = Path(__file__).resolve().parents[1]
if str(_PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(_PACKAGE_ROOT))
from maw.project_tracks import get_main_track, iter_segments, project_tracks  # noqa: E402
from maw.project import normalize_project  # noqa: E402
from maw.postprocess_io import render_srt  # noqa: E402
from maw.project_mutations import replace_main_segments, fresh_segment_id  # noqa: E402
from maw.project_preview import JsonDict  # noqa: E402


PRESERVED_END_PUNCTUATION = frozenset("！？：!?:")
REMOVED_END_PUNCTUATION = frozenset("，。；、,.;")
SPLIT_PUNCTUATION = PRESERVED_END_PUNCTUATION | REMOVED_END_PUNCTUATION | frozenset("\n")
# Common unambiguous right-side marks.  Symmetric ASCII quotes are omitted:
# ``\"`` and ``'`` can also open a quote or act as an apostrophe, so treating
# them as closing marks would attach text after a colon/comma to the previous
# cue incorrectly.
CLOSING_PUNCTUATION = frozenset(
    "”’»›"
    "」』】〕〉》）］｝"
    ")]}"
    "〞〟〙〗〛｠｣"
)
MARKDOWN_EXTENSIONS = frozenset({".md", ".markdown"})
_MARKDOWN_HEADING_PREFIX = re.compile(r"^[ \t]{0,3}#{1,6}(?:[ \t]+|$)", re.MULTILINE)


class AlignmentError(ValueError):
    """Raised when input or alignment cannot produce a valid result."""


class MatchCancelledError(RuntimeError):
    """Raised before artifact commit when a local matching task is cancelled."""


def check_match_cancelled(is_cancelled: Callable[[], bool] | None) -> None:
    if is_cancelled is not None and is_cancelled():
        raise MatchCancelledError("文稿匹配已取消。")


class _CancellationText(str):
    """Keep difflib's algorithm while checking its indexing and setup loops.

    A stage check alone cannot interrupt SequenceMatcher's quadratic search.
    It indexes a for each outer search iteration, and b for prefix/suffix
    expansion; iterating b builds its character index. No algorithm or junk
    policy is changed by this string wrapper.
    """

    is_cancelled: Callable[[], bool]

    def __new__(cls, value: str, is_cancelled: Callable[[], bool]) -> _CancellationText:
        instance = super().__new__(cls, value)
        instance.is_cancelled = is_cancelled
        return instance

    def __getitem__(self, index: int | slice) -> str:
        check_match_cancelled(self.is_cancelled)
        return super().__getitem__(index)

    def __iter__(self) -> Iterator[str]:
        for index, char in enumerate(super().__iter__()):
            if index % 256 == 0:
                check_match_cancelled(self.is_cancelled)
            yield char


def cancellable_sequence_matcher(
    source: str, target: str, *, is_cancelled: Callable[[], bool] | None = None
) -> difflib.SequenceMatcher:
    check_match_cancelled(is_cancelled)
    if is_cancelled is not None:
        source = _CancellationText(source, is_cancelled)
        target = _CancellationText(target, is_cancelled)
    return difflib.SequenceMatcher(None, source, target, autojunk=False)


@dataclass(frozen=True)
class TimedChar:
    char: str
    start_ms: float
    end_ms: float
    cue_index: int
    item_index: int = -1


@dataclass(frozen=True)
class ManuscriptSegment:
    text: str
    normalized_start: int
    normalized_end: int


@dataclass(frozen=True)
class OutputCue:
    start_ms: int
    end_ms: int
    text: str


def format_timestamp(milliseconds: int) -> str:
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    seconds, millis = divmod(remainder, 1_000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d},{millis:03d}"


def normalize_character(character: str) -> str:
    result: list[str] = []
    for normalized in unicodedata.normalize("NFKC", character).casefold():
        if normalized.isspace() or unicodedata.category(normalized).startswith("P"):
            continue
        result.append(normalized)
    return "".join(result)


def normalize_text(text: str, *, is_cancelled: Callable[[], bool] | None = None) -> str:
    if is_cancelled is not None:
        text = _CancellationText(text, is_cancelled)
    return "".join(normalize_character(character) for character in text)


def clean_markdown_text(text: str) -> str:
    """Remove leading YAML front matter and ATX heading markers."""

    normalized = (
        text.lstrip("\ufeff")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
    )
    lines = normalized.split("\n")
    front_matter_end = None
    if lines and lines[0].strip() == "---":
        front_matter_end = next(
            (
                index
                for index, line in enumerate(lines[1:], start=1)
                if line.strip() in {"---", "..."}
            ),
            None,
        )
    if front_matter_end is not None:
        lines = lines[front_matter_end + 1 :]
        while lines and not lines[0]:
            lines.pop(0)
    return _MARKDOWN_HEADING_PREFIX.sub("", "\n".join(lines))


_MARKDOWN_INLINE_PATTERNS = (
    (re.compile(r"(?<!\\)(\*\*\*|___)(?=\S)(\S(?:.*?\S)?)(?<!\\)\1"), r"\2"),
    (re.compile(r"(?<!\\)(\*\*|__)(?=\S)(\S(?:.*?\S)?)(?<!\\)\1"), r"\2"),
    (re.compile(r"(?<!\\)~~(?=\S)(\S(?:.*?\S)?)(?<!\\)~~"), r"\1"),
    (re.compile(r"(?<!\\)==(?=\S)(\S(?:.*?\S)?)(?<!\\)=="), r"\1"),
    (re.compile(r"(?<!\\)`(?=\S)(\S(?:.*?\S)?)(?<!\\)`"), r"\1"),
    (re.compile(r"(?<!\\)\*(?=\S)(\S(?:.*?\S)?)(?<!\\)\*"), r"\1"),
    (re.compile(r"(?<!\\)(?<!\w)_(?=\S)(\S(?:.*?\S)?)(?<!\\)_(?!\w)"), r"\1"),
)


def clean_markdown_inline_symbols(text: str) -> str:
    """Remove common paired Markdown formatting markers, keeping visible text."""

    cleaned = text
    # Repeating the passes lets nested forms such as ``***粗斜体***`` become
    # plain text after the outer bold markers are removed first.
    for _ in range(3):
        previous = cleaned
        for pattern, replacement in _MARKDOWN_INLINE_PATTERNS:
            cleaned = pattern.sub(replacement, cleaned)
        if cleaned == previous:
            break
    return cleaned


def _milliseconds(value: object, location: str) -> int:
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
    ):
        raise AlignmentError(f"{location} 必须是毫秒数")
    milliseconds = round(value)
    if milliseconds < 0:
        raise AlignmentError(f"{location} 不能为负数")
    return milliseconds


def _load_mosp_project(text: str) -> JsonDict:
    try:
        project = json.loads(text.lstrip("\ufeff"))
    except json.JSONDecodeError as exc:
        raise AlignmentError(f"MOSP JSON 无效：第 {exc.lineno} 行第 {exc.colno} 列") from exc
    if not isinstance(project, dict):
        raise AlignmentError("MOSP 顶层必须是 JSON 对象")
    try:
        return normalize_project(project)
    except ValueError as error:
        raise AlignmentError(str(error)) from error


def parse_mosp(text: str, *, is_cancelled: Callable[[], bool] | None = None) -> tuple[list[TimedChar], int, int]:
    check_match_cancelled(is_cancelled)
    return _extract_timed_characters(_load_mosp_project(text), is_cancelled=is_cancelled)


def _extract_timed_characters(
    project: JsonDict, *, is_cancelled: Callable[[], bool] | None = None,
) -> tuple[list[TimedChar], int, int]:
    check_match_cancelled(is_cancelled)
    segments = get_main_track(project)["segments"]
    if not isinstance(segments, list) or not segments:
        raise AlignmentError("MOSP 缺少非空 segments 数组")

    timed: list[TimedChar] = []
    item_count = 0
    previous_segment_end = -1
    previous_item_end = -1
    for segment_index, segment in enumerate(segments):
        check_match_cancelled(is_cancelled)
        location = f"segments[{segment_index}]"
        if not isinstance(segment, dict):
            raise AlignmentError(f"{location} 必须是 JSON 对象")
        segment_start = _milliseconds(segment.get("start"), f"{location}.start")
        segment_end = _milliseconds(segment.get("end"), f"{location}.end")
        if segment_end <= segment_start:
            raise AlignmentError(f"{location}.end 必须晚于 start")
        if segment_start < previous_segment_end:
            raise AlignmentError(f"{location} 与上一段重叠或顺序错误")
        previous_segment_end = segment_end

        items = segment.get("items")
        if not isinstance(items, list) or not items:
            raise AlignmentError(f"{location} 缺少字词级 items 时间数据")
        for item_index, item in enumerate(items):
            check_match_cancelled(is_cancelled)
            item_count += 1
            item_location = f"{location}.items[{item_index}]"
            if not isinstance(item, dict):
                raise AlignmentError(f"{item_location} 必须是 JSON 对象")
            item_text = item.get("text")
            if not isinstance(item_text, str):
                raise AlignmentError(f"{item_location}.text 必须是字符串")
            item_start = _milliseconds(item.get("start"), f"{item_location}.start")
            item_end = _milliseconds(item.get("end"), f"{item_location}.end")
            if item_end < item_start:
                raise AlignmentError(f"{item_location}.end 必须大于或等于 start")
            if item_start < segment_start or item_end > segment_end:
                raise AlignmentError(f"{item_location} 时间超出所属 segment 范围")
            if item_start < previous_item_end:
                raise AlignmentError(f"{item_location} 与上一 item 重叠或顺序错误")
            previous_item_end = item_end

            characters = [
                normalized
                for source_character in (_CancellationText(item_text, is_cancelled) if is_cancelled is not None else item_text)
                for normalized in normalize_character(source_character)
            ]
            if not characters:
                continue
            if item_end == item_start:
                raise AlignmentError(f"{item_location}.end 必须晚于 start")
            duration = item_end - item_start
            count = len(characters)
            for character_index, character in enumerate(characters):
                check_match_cancelled(is_cancelled)
                start = item_start + duration * character_index / count
                end = item_start + duration * (character_index + 1) / count
                timed.append(TimedChar(character, start, end, segment_index, item_count))
    if not timed:
        raise AlignmentError("MOSP items 中没有可用于匹配的文字、字母或数字")
    return timed, len(segments), item_count


def _clean_manuscript_for_display(text: str) -> str:
    return (
        text.lstrip("\ufeff")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
    )


def is_numeric_separator(text: str, index: int) -> bool:
    """Protect decimal, thousands and version separators within digits."""
    return (
        text[index] in {".", ","}
        and index > 0
        and index + 1 < len(text)
        and text[index - 1].isdigit()
        and text[index + 1].isdigit()
    )


def _raw_manuscript_segments(
    text: str,
    split_punctuation: frozenset[str],
    preserve_punctuation: frozenset[str],
    *,
    is_cancelled: Callable[[], bool] | None = None,
) -> list[str]:
    check_match_cancelled(is_cancelled)
    segments: list[str] = []
    current: list[str] = []
    multi_by_first: dict[str, list[str]] = {}
    single = {symbol for symbol in split_punctuation if len(symbol) == 1}
    for symbol in sorted(split_punctuation, key=len, reverse=True):
        if len(symbol) > 1:
            multi_by_first.setdefault(symbol[0], []).append(symbol)

    def separator_at(index: int) -> str:
        char = text[index]
        for symbol in multi_by_first.get(char, ()):
            if text.startswith(symbol, index):
                return symbol
        return char if char in single and not is_numeric_separator(text, index) else ""

    index = 0
    while index < len(text):
        check_match_cancelled(is_cancelled)
        symbol = separator_at(index)
        if symbol:
            if symbol in preserve_punctuation:
                current.append(symbol)
            index += len(symbol)
            while index < len(text):
                check_match_cancelled(is_cancelled)
                following = separator_at(index)
                if not following:
                    if text[index] not in CLOSING_PUNCTUATION:
                        break
                    following = text[index]
                if following in preserve_punctuation or following in CLOSING_PUNCTUATION:
                    current.append(following)
                index += len(following)
            value = "".join(current).strip()
            if value:
                segments.append(value)
            current = []
            continue
        current.append(text[index])
        index += 1
    value = "".join(current).strip()
    if value:
        segments.append(value)
    return segments


def split_manuscript(
    text: str,
    split_punctuation: frozenset[str] = SPLIT_PUNCTUATION,
    preserve_punctuation: frozenset[str] = PRESERVED_END_PUNCTUATION,
    *,
    is_cancelled: Callable[[], bool] | None = None,
    merge_punctuation_only: bool = True,
) -> tuple[str, list[ManuscriptSegment]]:
    check_match_cancelled(is_cancelled)
    display_text = _clean_manuscript_for_display(text)
    if "\n" not in split_punctuation:
        display_text = display_text.replace("\n", "")
    raw_segments = _raw_manuscript_segments(
        display_text, split_punctuation, preserve_punctuation,
        is_cancelled=is_cancelled,
    )
    if not raw_segments:
        raise AlignmentError("文稿为空")

    # A punctuation-only fragment must never become an independent SRT cue.
    merged: list[str] = []
    leading = ""
    for raw in raw_segments:
        check_match_cancelled(is_cancelled)
        if not normalize_text(raw, is_cancelled=is_cancelled):
            if not merge_punctuation_only:
                continue
            if merged:
                merged[-1] += raw
            else:
                leading += raw
            continue
        merged.append(leading + raw)
        leading = ""
    if leading and merged:
        merged[-1] += leading
    if not merged:
        raise AlignmentError("文稿中没有可用于匹配的文字、字母或数字")

    normalized_parts: list[str] = []
    segments: list[ManuscriptSegment] = []
    cursor = 0
    for value in merged:
        check_match_cancelled(is_cancelled)
        normalized = normalize_text(value, is_cancelled=is_cancelled)
        start = cursor
        cursor += len(normalized)
        normalized_parts.append(normalized)
        segments.append(ManuscriptSegment(value, start, cursor))
    return "".join(normalized_parts), segments


def _allocate_interval(
    timings: list[tuple[float, float] | None],
    start_index: int,
    end_index: int,
    start_ms: float,
    end_ms: float,
    *,
    is_cancelled: Callable[[], bool] | None = None,
) -> None:
    check_match_cancelled(is_cancelled)
    count = end_index - start_index
    if count <= 0:
        return
    end_ms = max(start_ms, end_ms)
    for offset, index in enumerate(range(start_index, end_index)):
        check_match_cancelled(is_cancelled)
        item_start = start_ms + (end_ms - start_ms) * offset / count
        item_end = start_ms + (end_ms - start_ms) * (offset + 1) / count
        timings[index] = (item_start, item_end)


def _project_local_edits(
    asr_chars: Sequence[TimedChar],
    opcodes: Sequence[tuple[str, int, int, int, int]],
    segments: Sequence[ManuscriptSegment],
    timings: list[tuple[float, float] | None],
    owners: list[int | None],
    *,
    is_cancelled: Callable[[], bool] | None = None,
) -> int:
    """Reuse replaced audio, never spend the time between two anchors on an insert."""
    segment_index = 0
    for opcode_index, (tag, i1, i2, j1, j2) in enumerate(opcodes):
        check_match_cancelled(is_cancelled)
        if tag != "replace":
            continue
        while segments[segment_index].normalized_end <= j1:
            segment_index += 1
        segment = segments[segment_index]
        if j2 > segment.normalized_end:
            continue
        first, last = asr_chars[i1], asr_chars[i2 - 1]
        # Like MAWE's text edit, only move timing inside a locally identified
        # edit. Do not merge across source cues or swallow a timed pause.
        shares_left = (
            j1 > segment.normalized_start and i1 > 0
            and opcodes[opcode_index - 1][0] == "equal"
            and asr_chars[i1 - 1].cue_index == first.cue_index
        )
        shares_right = (
            j2 < segment.normalized_end and i2 < len(asr_chars)
            and opcodes[opcode_index + 1][0] == "equal"
            and asr_chars[i2].cue_index == first.cue_index
        )
        if not (shares_left or shares_right) or first.cue_index != last.cue_index:
            continue
        if any(asr_chars[index - 1].end_ms < asr_chars[index].start_ms for index in range(i1 + 1, i2)):
            continue
        _allocate_interval(timings, j1, j2, first.start_ms, last.end_ms, is_cancelled=is_cancelled)
        owner = first.item_index if first.item_index == last.item_index else -1 - opcode_index
        owners[j1:j2] = [owner] * (j2 - j1)

    unplaced = 0
    for segment in segments:
        check_match_cancelled(is_cancelled)
        left, right = segment.normalized_start, segment.normalized_end
        first_anchor = next((i for i in range(left, right) if timings[i] is not None), None)
        if first_anchor is None:
            # Unanchored cues are skipped by the caller; these are placeholders
            # for the alignment report, not usable subtitle times.
            timings[left:right] = [(0, 0)] * (right - left)
            continue
        anchor_timing = timings[first_anchor]
        assert anchor_timing is not None
        edge, owner = anchor_timing[0], owners[first_anchor]
        for index in range(left, right):
            check_match_cancelled(is_cancelled)
            timing = timings[index]
            if timing is None:
                # Add the text to a nearby item in the same output cue without
                # extending that item's time or claiming a new spoken interval.
                timings[index] = (edge, edge)
                owners[index] = owner
                unplaced += 1
            else:
                edge, owner = timing[1], owners[index]
    return unplaced


def align_character_timings(
    asr_chars: Sequence[TimedChar],
    manuscript_text: str,
    policy: str,
    *,
    is_cancelled: Callable[[], bool] | None = None,
    anchor_sources: list[int | None] | None = None,
    require_cue_anchor: bool = False,
    manuscript_segments: Sequence[ManuscriptSegment] = (),
    item_owners: list[int | None] | None = None,
) -> tuple[list[tuple[float, float]], dict[str, object]]:
    check_match_cancelled(is_cancelled)
    asr_text = "".join(item.char for item in asr_chars)
    matcher = cancellable_sequence_matcher(asr_text, manuscript_text, is_cancelled=is_cancelled)
    opcodes = matcher.get_opcodes()
    matched_count = sum(i2 - i1 for tag, i1, i2, _j1, _j2 in opcodes if tag == "equal")
    asr_unmatched = sum(i2 - i1 for tag, i1, i2, _j1, _j2 in opcodes if tag != "equal")
    manuscript_unmatched = sum(
        j2 - j1 for tag, _i1, _i2, j1, j2 in opcodes if tag != "equal"
    )

    if policy == "strict" and asr_text != manuscript_text:
        raise AlignmentError(
            "strict 模式要求归一化后的 ASR 与文稿完全一致；"
            f"匹配 {matched_count}/{len(manuscript_text)} 个文稿字符"
        )

    timings: list[tuple[float, float] | None] = [None] * len(manuscript_text)
    if anchor_sources is not None:
        anchor_sources.extend([None] * len(manuscript_text))
    if item_owners is not None:
        item_owners.extend([None] * len(manuscript_text))
    for tag, i1, i2, j1, _j2 in opcodes:
        check_match_cancelled(is_cancelled)
        if tag != "equal":
            continue
        for offset in range(i2 - i1):
            check_match_cancelled(is_cancelled)
            source = asr_chars[i1 + offset]
            timings[j1 + offset] = (source.start_ms, source.end_ms)
            if anchor_sources is not None:
                anchor_sources[j1 + offset] = source.cue_index
            if item_owners is not None:
                item_owners[j1 + offset] = source.item_index

    global_start = float(asr_chars[0].start_ms)
    global_end = float(asr_chars[-1].end_ms)
    anchor_indexes = [
        index for index, timing in enumerate(timings) if timing is not None
    ]

    unplaced = 0
    if require_cue_anchor and item_owners is not None:
        unplaced = _project_local_edits(asr_chars, opcodes, manuscript_segments, timings, item_owners, is_cancelled=is_cancelled)
    elif policy == "nearest" and anchor_indexes:
        previous_anchor: list[int | None] = []
        nearest: int | None = None
        for index in range(len(timings)):
            check_match_cancelled(is_cancelled)
            if timings[index] is not None:
                nearest = index
            previous_anchor.append(nearest)
        next_anchor: list[int | None] = [None] * len(timings)
        nearest = None
        for index in range(len(timings) - 1, -1, -1):
            check_match_cancelled(is_cancelled)
            if timings[index] is not None:
                nearest = index
            next_anchor[index] = nearest
        for index, timing in enumerate(timings):
            check_match_cancelled(is_cancelled)
            if timing is not None:
                continue
            left = previous_anchor[index]
            right = next_anchor[index]
            chosen = (
                right
                if left is None
                else left
                if right is None
                else (left if index - left <= right - index else right)
            )
            assert chosen is not None and timings[chosen] is not None
            timings[index] = timings[chosen]
    else:
        index = 0
        while index < len(timings):
            check_match_cancelled(is_cancelled)
            if timings[index] is not None:
                index += 1
                continue
            run_start = index
            while index < len(timings) and timings[index] is None:
                check_match_cancelled(is_cancelled)
                index += 1
            run_end = index
            left_timing = timings[run_start - 1] if run_start > 0 else None
            right_timing = timings[run_end] if run_end < len(timings) else None
            interval_start = left_timing[1] if left_timing is not None else global_start
            interval_end = right_timing[0] if right_timing is not None else global_end
            _allocate_interval(
                timings, run_start, run_end, interval_start, interval_end,
                is_cancelled=is_cancelled,
            )

    resolved = [timing for timing in timings if timing is not None]
    if len(resolved) != len(timings):
        raise AlignmentError("内部错误：部分文稿字符未能获得时间")

    low_confidence: list[dict[str, object]] = []
    unmatched_source_char_indexes: set[int] = set()
    for tag, i1, i2, j1, j2 in opcodes:
        check_match_cancelled(is_cancelled)
        if tag == "equal":
            continue
        # Anchor-required matching can omit a manuscript line altogether.
        # Retain original cues whose characters were all deleted or replaced.
        if tag == "delete" or (require_cue_anchor and tag == "replace"):
            unmatched_source_char_indexes.update(range(i1, i2))
        region: dict[str, object] = {
            "operation": tag,
            "asr_range": [i1, i2],
            "manuscript_range": [j1, j2],
            "asr_text": asr_text[i1:i2],
            "manuscript_text": manuscript_text[j1:j2],
        }
        if j1 < j2 and (
            not require_cue_anchor or item_owners is None or all(start < end for start, end in resolved[j1:j2])
        ):
            region["estimated_start_ms"] = round(resolved[j1][0])
            region["estimated_end_ms"] = round(resolved[j2 - 1][1])
        low_confidence.append(region)

    source_character_counts: dict[int, int] = {}
    unmatched_source_character_counts: dict[int, int] = {}
    for index, source in enumerate(asr_chars):
        check_match_cancelled(is_cancelled)
        source_character_counts[source.cue_index] = source_character_counts.get(source.cue_index, 0) + 1
        if index in unmatched_source_char_indexes:
            unmatched_source_character_counts[source.cue_index] = (
                unmatched_source_character_counts.get(source.cue_index, 0) + 1
            )
    unmatched_source_segment_indexes = sorted(
        cue_index
        for cue_index, count in source_character_counts.items()
        if unmatched_source_character_counts.get(cue_index, 0) == count
    )

    denominator = max(len(asr_text), len(manuscript_text), 1)
    report: dict[str, object] = {
        "policy": policy,
        "asr_characters": len(asr_text),
        "manuscript_characters": len(manuscript_text),
        "matched_characters": matched_count,
        "match_ratio": matched_count / denominator,
        "asr_unmatched_characters": asr_unmatched,
        "manuscript_unmatched_characters": manuscript_unmatched,
        "low_confidence_regions": low_confidence,
        "unmatched_source_segment_indexes": unmatched_source_segment_indexes,
        "unplaced_manuscript_characters": unplaced,
    }
    return resolved, report


def _repair_output_timings(
    raw: Sequence[tuple[float, float, str]], global_start: int, global_end: int,
    *,
    is_cancelled: Callable[[], bool] | None = None,
) -> list[OutputCue]:
    check_match_cancelled(is_cancelled)
    count = len(raw)
    if global_end - global_start < count:
        raise AlignmentError(f"ASR 总时长不足以为 {count} 条字幕各分配至少 1 ms")
    output: list[OutputCue] = []
    previous_end = global_start
    for index, (raw_start, raw_end, text) in enumerate(raw):
        check_match_cancelled(is_cancelled)
        remaining_after = count - index - 1
        latest_start = global_end - remaining_after - 1
        start = min(max(round(raw_start), previous_end, global_start), latest_start)
        latest_end = global_end - remaining_after
        end = min(max(round(raw_end), start + 1), latest_end)
        output.append(OutputCue(start, end, text))
        previous_end = end
    return output


def build_output_cues(
    segments: Sequence[ManuscriptSegment],
    timings: Sequence[tuple[float, float]],
    global_start: int,
    global_end: int,
    *,
    is_cancelled: Callable[[], bool] | None = None,
) -> list[OutputCue]:
    check_match_cancelled(is_cancelled)
    raw: list[tuple[float, float, str]] = []
    for segment in segments:
        check_match_cancelled(is_cancelled)
        if segment.normalized_start >= segment.normalized_end:
            continue
        start = timings[segment.normalized_start][0]
        end = timings[segment.normalized_end - 1][1]
        raw.append((start, end, segment.text))
    if not raw:
        raise AlignmentError("没有生成任何字幕")
    return _repair_output_timings(raw, global_start, global_end, is_cancelled=is_cancelled)


def build_mosp_segments(
    segments: Sequence[ManuscriptSegment],
    timings: Sequence[tuple[float, float]],
    output_cues: Sequence[OutputCue],
    *,
    is_cancelled: Callable[[], bool] | None = None,
    item_owners: Sequence[int | None] | None = None,
) -> list[dict[str, object]]:
    check_match_cancelled(is_cancelled)
    if len(segments) != len(output_cues):
        raise AlignmentError("内部错误：文稿分段与输出字幕数量不一致")
    result: list[dict[str, object]] = []
    for segment, output_cue in zip(segments, output_cues):
        check_match_cancelled(is_cancelled)
        raw_items: list[tuple[float, float, list[str]]] = []
        pending_prefix: list[str] = []
        normalized_index = segment.normalized_start
        previous_owner: int | None = None
        for source_character in segment.text:
            check_match_cancelled(is_cancelled)
            normalized = normalize_character(source_character)
            if not normalized:
                if raw_items:
                    raw_items[-1][2].append(source_character)
                else:
                    pending_prefix.append(source_character)
                continue
            normalized_end = normalized_index + len(normalized)
            if normalized_end > segment.normalized_end:
                raise AlignmentError("内部错误：MOSP item 的文稿索引越界")
            start = timings[normalized_index][0]
            end = timings[normalized_end - 1][1]
            owner = item_owners[normalized_index] if item_owners is not None else None
            if item_owners is not None and any(item_owners[i] != owner for i in range(normalized_index, normalized_end)):
                owner = None
            if raw_items and owner is not None and owner == previous_owner:
                item_start, _, item_text = raw_items[-1]
                item_text.append(source_character)
                raw_items[-1] = (item_start, end, item_text)
            else:
                pending_prefix.append(source_character)
                raw_items.append((start, end, pending_prefix))
            previous_owner = owner
            pending_prefix = []
            normalized_index = normalized_end
        if pending_prefix:
            if not raw_items:
                raise AlignmentError("内部错误：MOSP segment 没有可计时的 item")
            raw_items[-1][2].extend(pending_prefix)
        if normalized_index != segment.normalized_end:
            raise AlignmentError("内部错误：MOSP item 未覆盖完整文稿分段")

        repaired_items = _repair_output_timings(
            [(start, end, "".join(text)) for start, end, text in raw_items], output_cue.start_ms, output_cue.end_ms,
            is_cancelled=is_cancelled,
        )
        result.append(
            {
                "start": output_cue.start_ms,
                "end": output_cue.end_ms,
                "text": segment.text,
                "items": [
                    {"text": item.text, "start": item.start_ms, "end": item.end_ms}
                    for item in repaired_items
                ],
            }
        )
    return result


def generate_srt(cues: Iterable[OutputCue]) -> str:
    blocks = [
        f"{index}\n{format_timestamp(cue.start_ms)} --> {format_timestamp(cue.end_ms)}\n{cue.text}"
        for index, cue in enumerate(cues, 1)
    ]
    return "\n\n".join(blocks) + "\n"


def _align_mosp_and_manuscript(
    project: JsonDict,
    manuscript_text: str,
    policy: str = "fuzzy",
    split_punctuation: frozenset[str] = SPLIT_PUNCTUATION,
    preserve_punctuation: frozenset[str] = PRESERVED_END_PUNCTUATION,
    *,
    is_cancelled: Callable[[], bool] | None = None,
    require_cue_anchor: bool = False,
    collect_cue_sources: bool = False,
    item_owners: list[int | None] | None = None,
) -> tuple[
    list[OutputCue],
    dict[str, object],
    list[ManuscriptSegment],
    list[tuple[float, float]],
]:
    check_match_cancelled(is_cancelled)
    if policy not in {"fuzzy", "strict", "nearest"}:
        raise AlignmentError(f"不支持的错漏策略：{policy}")
    asr_chars, segment_count, item_count = _extract_timed_characters(project, is_cancelled=is_cancelled)
    normalized_manuscript, segments = split_manuscript(
        manuscript_text, split_punctuation, preserve_punctuation,
        is_cancelled=is_cancelled,
        merge_punctuation_only=not require_cue_anchor,
    )
    anchor_sources: list[int | None] | None = [] if require_cue_anchor or collect_cue_sources else None
    timings, report = align_character_timings(
        asr_chars, normalized_manuscript, policy, is_cancelled=is_cancelled, anchor_sources=anchor_sources,
        require_cue_anchor=require_cue_anchor, manuscript_segments=segments, item_owners=item_owners,
    )
    if require_cue_anchor:
        # Punctuation-only source cues have no characters in the alignment.
        # Give them the same preservation/clipping rules as deleted source cues.
        represented_sources = {character.cue_index for character in asr_chars}
        unmatched = report["unmatched_source_segment_indexes"]
        assert isinstance(unmatched, list)
        report["unmatched_source_segment_indexes"] = sorted(set(unmatched) | (set(range(segment_count)) - represented_sources))
    if anchor_sources is not None:
        retained_segments: list[ManuscriptSegment] = []
        cue_source_counts: list[list[tuple[int, int]]] = []
        unanchored_count = 0
        for segment in segments:
            check_match_cancelled(is_cancelled)
            source_counts = Counter(
                i for i in anchor_sources[segment.normalized_start:segment.normalized_end] if i is not None
            )
            if not source_counts and require_cue_anchor:
                unanchored_count += 1
                continue
            retained_segments.append(segment)
            cue_source_counts.append(sorted(source_counts.items()))
        segments = retained_segments
        report["cue_source_counts"] = cue_source_counts
        if require_cue_anchor:
            report["unanchored_manuscript_cues"] = unanchored_count
        if not segments:
            # Let the app apply its normal low-coverage error before export.
            return [], report, [], timings
    global_start = round(asr_chars[0].start_ms)
    global_end = round(asr_chars[-1].end_ms)
    output = build_output_cues(segments, timings, global_start, global_end, is_cancelled=is_cancelled)
    report["input_segments"] = segment_count
    report["input_items"] = item_count
    report["output_cues"] = len(output)
    return output, report, segments, timings


def align_mosp_and_manuscript(
    mosp_text: str,
    manuscript_text: str,
    policy: str = "fuzzy",
    split_punctuation: frozenset[str] = SPLIT_PUNCTUATION,
    preserve_punctuation: frozenset[str] = PRESERVED_END_PUNCTUATION,
) -> tuple[list[OutputCue], dict[str, object]]:
    output, report, _segments, _timings = _align_mosp_and_manuscript(
        _load_mosp_project(mosp_text),
        manuscript_text,
        policy,
        split_punctuation,
        preserve_punctuation,
    )
    return output, report


def generate_matched_mosp(
    mosp_text: str,
    manuscript_text: str,
    policy: str = "fuzzy",
    split_punctuation: frozenset[str] = SPLIT_PUNCTUATION,
    preserve_punctuation: frozenset[str] = PRESERVED_END_PUNCTUATION,
    *,
    is_cancelled: Callable[[], bool] | None = None,
    reserved_cue_ids: Iterable[str] = (),
    require_cue_anchor: bool = False,
) -> tuple[list[OutputCue], dict[str, object], str]:
    check_match_cancelled(is_cancelled)
    project = _load_mosp_project(mosp_text)
    source_segments = get_main_track(project)["segments"]
    protected = bool(project["bindings"]) or any(
        cue.get("color_group_id") or cue.get("sticker_group_id") for cue in source_segments
    )
    remap_cleanup = None
    if not require_cue_anchor and "gap_remove" in project:
        # The Launcher calls this matcher before it restores the full cue set
        # and remaps cleanup scopes in its own matching transaction.
        from maw.postprocess_match import preserve_match_cleanup_scopes, verified_match_cleanup_scopes

        if verified_match_cleanup_scopes(project, is_cancelled=is_cancelled):
            remap_cleanup = preserve_match_cleanup_scopes
    keep_item_owners = remap_cleanup is not None or (require_cue_anchor and policy == "fuzzy")
    item_owners: list[int | None] | None = [] if keep_item_owners else None
    output, report, segments, timings = _align_mosp_and_manuscript(
        project,
        manuscript_text,
        policy,
        split_punctuation,
        preserve_punctuation,
        is_cancelled=is_cancelled,
        require_cue_anchor=require_cue_anchor,
        collect_cue_sources=protected,
        item_owners=item_owners,
    )
    generated = build_mosp_segments(segments, timings, output, is_cancelled=is_cancelled, item_owners=item_owners)
    if protected and len(generated) != len(source_segments):
        raise AlignmentError("带独立分组或双语绑定的工程暂不支持文稿匹配改变字幕条数。")
    origins = report.get("cue_source_counts") if require_cue_anchor else report.pop("cue_source_counts", None)
    if isinstance(origins, list):
        use_count = Counter(index for row in origins for index, _ in row)
        single_sources = [row[0][0] if len(row) == 1 and use_count[row[0][0]] == 1 else None for row in origins]
        if protected and single_sources != list(range(len(source_segments))):
            raise AlignmentError("文稿重新分段后不能逐句对应已有分组或双语绑定。")
    elif len(generated) == len(source_segments):
        single_sources = list(range(len(source_segments)))
    else:
        single_sources = [None] * len(generated)
    reserved = {cue["id"] for cue in iter_segments(project)} | set(reserved_cue_ids)
    for index, (cue, origin) in enumerate(zip(generated, single_sources, strict=True), 1):
        check_match_cancelled(is_cancelled)
        if origin is None:
            cue["id"] = fresh_segment_id(f"matched-cue-{index}", reserved)
            continue
        original = source_segments[origin]
        for key, value in original.items():
            if key not in {"start", "end", "text", "items", "start_frame", "end_frame"}:
                cue[key] = copy.deepcopy(value)
    matched = project
    if remap_cleanup is not None:
        # Replacing main cues mutates the track and project dictionaries.
        # Keep the original cue set available for checking the cleanup scope.
        matched = {**project, "tracks": [track.copy() for track in project_tracks(project)]}
    replace_main_segments(matched, generated)
    if remap_cleanup is not None:
        remap_cleanup(project, matched, is_cancelled=is_cancelled)
    content = json.dumps(matched, ensure_ascii=False, indent=2) + "\n"
    return output, report, content


def _safe_resolved(path: Path) -> Path:
    return path.expanduser().resolve(strict=False)


def _validate_output_paths(
    input_path: Path,
    manuscript_path: Path,
    output_path: Path,
    report_path: Path | None,
    mosp_output_path: Path | None = None,
) -> None:
    protected = {_safe_resolved(input_path), _safe_resolved(manuscript_path)}
    resolved_output = _safe_resolved(output_path)
    if resolved_output in protected:
        raise AlignmentError("输出路径不能覆盖输入 MOSP 或文稿")
    if report_path is not None:
        resolved_report = _safe_resolved(report_path)
        if resolved_report in protected or resolved_report == resolved_output:
            raise AlignmentError("报告路径不能覆盖输入文件或输出 SRT")
    if mosp_output_path is not None:
        resolved_mosp_output = _safe_resolved(mosp_output_path)
        conflicts = protected | {resolved_output}
        if report_path is not None:
            conflicts.add(_safe_resolved(report_path))
        if resolved_mosp_output in conflicts:
            raise AlignmentError("MOSP 输出路径不能覆盖输入文件、输出 SRT 或报告")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="将 MOSP 字词时间码对齐到校订文稿")
    parser.add_argument(
        "-m",
        "--input-mosp",
        required=True,
        type=Path,
        help="MAW 生成的 .mosp JSON 工程（必填）",
    )
    parser.add_argument(
        "-t",
        "--input-text",
        dest="input_text",
        type=Path,
        help="UTF-8 TXT/Markdown 文稿；默认与 MOSP 同名的 .txt",
    )
    parser.add_argument(
        "--os",
        "--output-srt",
        dest="output_srt",
        type=Path,
        help="输出 SRT；默认 <MOSP 文件名>.match_text.srt",
    )
    parser.add_argument(
        "--om",
        "--output-mosp",
        dest="output_mosp",
        type=Path,
        help="输出 MOSP；默认 <MOSP 文件名>.match_text.mosp",
    )
    parser.add_argument(
        "--mismatch-policy",
        choices=("fuzzy", "strict", "nearest"),
        default="fuzzy",
        help="错漏字策略（默认：fuzzy）",
    )
    parser.add_argument("--report", type=Path, help="可选的 JSON 匹配报告路径")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    input_mosp = args.input_mosp
    input_text = args.input_text or input_mosp.with_suffix(".txt")
    output_srt = args.output_srt or input_mosp.with_suffix(".match_text.srt")
    output_mosp = args.output_mosp or input_mosp.with_suffix(".match_text.mosp")
    try:
        _validate_output_paths(
            input_mosp, input_text, output_srt, args.report, output_mosp
        )
        mosp_text = input_mosp.read_text(encoding="utf-8-sig")
        manuscript_text = input_text.read_text(encoding="utf-8-sig")
        if input_text.suffix.lower() in MARKDOWN_EXTENSIONS:
            manuscript_text = clean_markdown_text(manuscript_text)
        output_cues, report, matched_mosp = generate_matched_mosp(
            mosp_text, manuscript_text, args.mismatch_policy
        )
        srt = render_srt(json.loads(matched_mosp))
        output_srt.parent.mkdir(parents=True, exist_ok=True)
        output_srt.write_text(srt, encoding="utf-8", newline="\n")
        output_mosp.parent.mkdir(parents=True, exist_ok=True)
        output_mosp.write_text(matched_mosp, encoding="utf-8", newline="\n")
        if args.report:
            args.report.parent.mkdir(parents=True, exist_ok=True)
            args.report.write_text(
                json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
                newline="\n",
            )
    except (ValueError, OSError, UnicodeError) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2

    print(f"SRT：{output_srt}")
    print(
        "匹配："
        f"{report['matched_characters']}/{report['manuscript_characters']} 个文稿字符，"
        f"匹配率 {report['match_ratio']:.2%}"
    )
    print(
        f"错漏：ASR {report['asr_unmatched_characters']} 字符，"
        f"文稿 {report['manuscript_unmatched_characters']} 字符；"
        f"低置信区段 {len(report['low_confidence_regions']) if isinstance(report['low_confidence_regions'], list) else 0} 个"
    )
    print(
        f"数据：{report['input_segments']} 个 MOSP 段、{report['input_items']} 个字词 item -> "
        f"{report['output_cues']} 条输出字幕"
    )
    if args.report:
        print(f"报告：{args.report}")
    print(f"MOSP：{output_mosp}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
