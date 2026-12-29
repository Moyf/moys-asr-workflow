"""Bounded, word-timed alternatives to a single reviewed subtitle group."""

from __future__ import annotations

import copy
import re
import unicodedata
from itertools import accumulate, pairwise
from uuid import uuid4

from maw.inline_bold import _boundary, make_inline_bold, valid_inline_bold
from maw.inline_color import make_inline_color, valid_inline_color
from maw.postprocess_combo import (
    _derived_frame_fps, _frame_pair, _frame_status, _glued_seam, _has_format,
)
from maw.postprocess_resegment import boundary_penalty, char_count, limit_groups, safe_boundary, source_units
from maw.project_mutations import fresh_segment_id
from maw.subtitle_segmentation import _UNITS


# Match amounts in normalized text only. Display and item offsets never pass
# through normalization, which may expand a single code point (e.g. ㎏).
_CURRENCY = r"人民币|美元|港[元币]|欧元|英镑|日元|USD|CNY|RMB|EUR|HKD|JPY|GBP|[$¥€£₹₩]"
_UNIT = (
    rf"(?:{_CURRENCY}|毫克|毫升|微秒|帧率|千?瓦(?:时|特)?|平方[米尺]|立方米|摄氏度|华氏度|"
    r"[角分周折克斤吨升次块套台件箱张笔人只页寸磅号‰]|点(?:钟|半)?|(?<=\d)时|°[CF]|"
    r"(?:[kMGTPmunμ]?(?:[gmBl]/[sh]|g|m|l|Hz|B|W|V|s)|kWh|lb|ft|mph|am|pm|percent|"
    r"(?:dollar|hour|minute|second|day|year|kilogram|kilometer|meter|mile|pound)s?)(?![a-z0-9])|"
    rf"{_UNITS})"
)
SMALL_NUMBER_WORD = r"(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)"
_ZH = r"[零〇一二两三四五六七八九十百千万亿]+"
_DECIMAL = r"(?:\d+(?:\s*[.,:/]\s*\d+)*|\.\d+)"
_RANGE = r"(?:\s*(?:[-–—~至到]|to\b)\s*[+−-]?\s*)"
_DATE_TIME = r"(?:(?:\d{2,4}年)?\d{1,2}月\d{1,2}[日号]|\d{1,2}[点时]\d{1,2}分(?:\d{1,2}秒)?)"
_VERSION = r"(?<![a-z0-9])v\d+(?:\.\d+)+(?:[-+][a-z0-9]+(?:[.-][a-z0-9]+)*)?"
# Bare Chinese numerals embedded in prose (一起、一直、千万别) are weak
# evidence. Require a counter, explicit prefix, or a stand-alone number.
NUMBER = re.compile(
    rf"{_DATE_TIME}|{_VERSION}|"
    rf"(?:[+−负正-]\s*)?(?:(?:{_CURRENCY})\s*)?(?:[+−负正-]\s*)?"
    rf"(?:(?:百分之|千分之)(?:{_ZH}|{_DECIMAL})|"
    rf"{_DECIMAL}(?:{_RANGE}{_DECIMAL})*|"
    rf"(?<![a-z]){SMALL_NUMBER_WORD}(?=\s+{_UNIT})|"
    rf"{_ZH}(?:点{_ZH})?(?=\s*{_UNIT})|(?<=[第负正]){_ZH}|(?<![\u3400-\u9fff]){_ZH}(?![\u3400-\u9fff]))"
    rf"(?:\s*(?:万亿|千(?![瓦米克])|[十百万亿]))?(?:\s*{_UNIT})?",
    re.IGNORECASE,
)
_PUNCT = "。！？.!?；;，,、：:"
_CONNECTOR = re.compile(r"但是|不过|然而|所以|因此|如果|接下来|然后|另外|同时|而且|因为|否则")
_WORD = re.compile(r"[a-zA-Z0-9]+(?:[’'._/-][a-zA-Z0-9]+)+")


def quantities(text: str) -> list[str]:
    """Compare one cue at a time so separate digit runs never join across rows."""
    return [re.sub(r"\s+", "", match.group()).replace("−", "-")
            for line in text.splitlines()
            for match in NUMBER.finditer(unicodedata.normalize("NFKC", line))]


def _cut(text, offset, pause):
    if not _boundary(text, offset):
        return None
    left, right = text[:offset], text[offset:]
    a, b = (unicodedata.normalize("NFKC", s) for s in (left, right))
    if (not a.strip() or not b.strip() or not safe_boundary(a, b) or boundary_penalty(a, b)
            or b.lstrip()[0] in _PUNCT + "）)]》」”" or a.rstrip()[-1] in "（([《「“"
            or any(m.start() < len(a) < m.end() for pattern in (NUMBER, _WORD) for m in pattern.finditer(a + b))):
        return None
    if pause >= 150:
        return 300 + min(pause, 1500), f"词间停顿 {pause} 毫秒"
    if left.rstrip()[-1] in _PUNCT:
        return 250, "在标点后断开"
    if _CONNECTOR.match(right.lstrip()):
        return 200, "在连接词前断开"
    return 100, "按完整词界断开"


def _plans(units, current, maximum):
    text = "".join(u.text for u in units)
    offsets = [0, *accumulate(len(u.text) for u in units)]
    pauses = {i: b.start - a.end for i, (a, b) in enumerate(pairwise(units), 1)}
    cuts = {i: hint for i, pause in pauses.items()
            if (hint := _cut(text, offsets[i], pause)) is not None}
    required = {i for i, pause in pauses.items() if pause > 1500}
    # A removed cue boundary must not accidentally create a token by gluing
    # the independently transcribed English or numeric fragments together.
    required.update(i for i in current if _glued_seam(text[:offsets[i]], text[offsets[i]:]))
    proposals = {}

    def offer(points, kind, score, reason):
        if points == current or not required <= points or not points <= cuts.keys():
            return
        ends = (0, *sorted(points), len(units))
        parts = [text[offsets[a]:offsets[b]] for a, b in pairwise(ends)]
        sizes = [char_count(part) for part in parts]
        if (not min(sizes) or (maximum and max(sizes) > maximum)
                or any(not any(c.isalnum() for c in part) for part in parts)
                or any(boundary_penalty(a, b) for a, b in pairwise(parts))):
            return
        proposals[ends] = (score + min(15, min(sizes)), kind, reason)

    if maximum and char_count(text) > maximum:
        balanced, _ = limit_groups(units, maximum)
        points = set(list(accumulate(map(len, balanced)))[:-1])
        if len(points) > len(current):
            offer(points, "split", 500, f"按完整词界调整至每句最多 {maximum} 字")
    for i in current:
        offer(current - {i}, "join", 160, "合并相邻短句，保留词间时间")
    for i, (score, reason) in cuts.items():
        if i not in current:
            offer(current | {i}, "split", score, reason)
            for old in current:
                if not any(min(i, old) < p < max(i, old) for p in current):
                    offer((current - {old}) | {i}, "shift", score + 10, reason)
    ordered = sorted(proposals, key=lambda ends: (-proposals[ends][0], ends))
    # Leave room for every available operation even with many possible cuts.
    preferred = {}
    for ends in ordered:
        preferred.setdefault(proposals[ends][1], ends)
    return [(ends, *proposals[ends][1:]) for ends in
            list(dict.fromkeys([*preferred.values(), *ordered]))[:8]]


def _project_styles(suggested, rows):
    """Intersect ranges on the unchanged code-point stream, never search for a word."""
    text = "".join(s["text"] for s in suggested)
    if text != "".join(s["text"] for s in rows):
        return False
    for field, read, make in (("inline_bold", valid_inline_bold, make_inline_bold),
                              ("inline_color", valid_inline_color, make_inline_color)):
        spans = []
        offset = 0
        for cue in suggested:
            for start, end, *rest in read(cue):
                if not _boundary(text, start + offset) or not _boundary(text, end + offset):
                    return False
                spans.append((start + offset, end + offset, *rest))
            offset += len(cue["text"])
        offset = 0
        for row in rows:
            row.pop(field, None)
            end = offset + len(row["text"])
            local = [(max(a, offset) - offset, min(b, end) - offset, *rest)
                     for a, b, *rest in spans if a < end and b > offset]
            if local:
                try:
                    row[field] = make(row["text"], local)
                except ValueError:
                    return False
            offset = end
    return True


def boundary_options(source, suggested, *, maximum, reserved, references, timebase):
    """Yield complete private rows. Only display projections go to the review callback."""
    if (len(suggested) > 12 or sum(len(s.get("items", [])) for s in suggested) > 128
            or sum(len(s["text"]) for s in suggested) > 2048):
        return
    frames = {_frame_status(s, timebase) for s in source + suggested}
    if len(frames) != 1 or "protected" in frames:
        return
    fps = _derived_frame_fps(timebase) if "derived" in frames else None
    if any(s["id"] in references or not s.get("items")
           or "\n" in s["text"] or "\r" in s["text"] or _has_format(s["text"])
           for s in source + suggested):
        return
    original = [u for i, s in enumerate(source) for u in source_units(s, i)]
    units = [u for i, s in enumerate(suggested) for u in source_units(s, i)]
    if (len(units) < 2 or any(u.item is None or u.end <= u.start for u in original + units)
            or [(u.start, u.end) for u in units] != [(u.start, u.end) for u in original]
            or _has_format("".join(u.text for u in units))):
        return
    current = set(list(accumulate(len(s["items"]) for s in suggested))[:-1])
    anchors = {s["start"]: s["id"] for s in suggested + source}
    for ends, kind, reason in _plans(units, current, maximum):
        rows = []
        for first, last in pairwise(ends):
            start = units[first].start if first else source[0]["start"]
            end = units[last - 1].end if last < len(units) else source[-1]["end"]
            if first in current:
                start = suggested[units[first].source]["start"]
            if last in current:
                end = suggested[units[last - 1].source]["end"]
            key = anchors.get(start) or fresh_segment_id(f"{source[0]['id'][:120]}-part-{first}", reserved)
            row = dict(suggested[0], id=key, start=start, end=end,
                       text="".join(u.text for u in units[first:last]),
                       items=[u.item for u in units[first:last]])
            if fps is not None:
                row["start_frame"], row["end_frame"] = _frame_pair(start, end, fps)
                if rows and rows[-1]["end_frame"] > row["start_frame"]:
                    break
            if ((rows and rows[-1]["end"] > start) or _has_format(row["text"])
                    or source_units(row, 0)[0].item is None):
                break
            rows.append(copy.deepcopy(row))
        else:
            # A stale option ID must not select the first plan of another group
            # or a later session, even if the display aliases are both g1.
            if _project_styles(suggested, rows):
                yield "s" + uuid4().hex, kind, reason, rows
