"""Source-preserving subtitle boundaries and locally enforced length limits."""

from __future__ import annotations
from maw.project_mutations import replace_main_segments
from maw.project_tracks import get_main_track, iter_segments
from maw.speaker_identity import can_merge_speaker_segments

import copy
import json
import re
import time
import unicodedata
from collections.abc import Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from itertools import groupby
from typing import TYPE_CHECKING

from maw.language import DEFAULT_MAX_WORDS, normalize_language_code, split_mode_for_text
from maw.subtitle_segmentation import body_character_count
from maw.postprocess_ai_cleanup_items import item_text_spans, scoped_item_ranges, verified_scope_indices
from maw.launcher_ai_task import LauncherTask
from maw.inline_bold import SCHEMA as BOLD_SCHEMA, text_crc32
from maw.inline_color import SCHEMA as COLOR_SCHEMA
from maw.postprocess_io import SubtitleArtifact, source_digest, verify_source
from maw.postprocess_boundary_edits import BoundaryCheckpoint, BoundaryRequests, decode_edits, local_block, resolve_edits
from maw.postprocess_draft import draft_lines
from maw.postprocess_resegment_diagnostics import ResegmentTrace
from maw.postprocess_llm import (
    LlmClientError,
    LlmDelta,
    LlmResponseObserver,
    LlmSettings,
    _request_completion,
    _response_content,
)
from maw.project_preview import JsonDict, JsonValue

if TYPE_CHECKING:
    from maw.postprocess import LlmComplete, LlmPostprocessRequest, LlmStatus
    from collections.abc import Callable


_PAUSE_MS = 350


def _stale_known_style(segment: Mapping[str, object], field: str, schema: str) -> bool:
    """Only retire an unextended, well-formed v1 record with a stale digest."""
    data, text = segment.get(field), segment.get("text")
    if (not isinstance(data, dict) or set(data) != {"schema", "text_crc32", "ranges"}
            or data.get("schema") != schema or not isinstance(text, str)):
        return False
    digest, ranges = data.get("text_crc32"), data.get("ranges")
    if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{8}", digest) or not isinstance(ranges, list):
        return False
    color = field == "inline_color"
    previous = 0
    for span in ranges:
        if not isinstance(span, list) or len(span) != (3 if color else 2) or any(type(v) is not int for v in span[:2]):
            return False
        if color and (not isinstance(span[2], str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", span[2])):
            return False
        start, end = span[:2]
        if start < previous or start < 0 or end <= start:
            return False
        previous = end
    try:
        return digest != text_crc32(text)
    except UnicodeEncodeError:
        return False


def protected_inline_style(segment: Mapping[str, object]) -> bool:
    """Never split a styled cue or discard unknown style extensions."""
    return (
        "inline_colors" in segment
        or ("inline_bold" in segment and not _stale_known_style(segment, "inline_bold", BOLD_SCHEMA))
        or ("inline_color" in segment and not _stale_known_style(segment, "inline_color", COLOR_SCHEMA))
    )


def normalize_max_chars(value: object) -> int:
    if value is None or value == "":
        return 0
    if isinstance(value, bool) or not re.fullmatch(r"\d+", str(value)):
        raise ValueError("自定义最大字数请输入 1–500 的整数。")
    count = int(str(value))
    if not 0 <= count <= 500:
        raise ValueError("自定义最大字数请输入 1–500 的整数。")
    return count


def char_count(text: str) -> int:
    return sum(not char.isspace() for char in text)


def limit_mode(mode: object, maximum: int) -> str:
    # Older plans saved only maxChars. A positive explicit value stays custom.
    if not mode:
        return "custom" if maximum else "inherit"
    if mode not in ("inherit", "custom", "unlimited"):
        raise ValueError("请选择重新断句的长度限制方式。")
    if mode == "custom" and not maximum:
        raise ValueError("自定义最大字数请输入 1–500 的整数。")
    return str(mode)


def fallback_limit(value: object, default: int) -> int:
    raw = str(value or "").strip()
    return int(raw) if re.fullmatch(r"[0-9]{1,9}", raw) and int(raw) else default


def _limit_for_project(
    request: LlmPostprocessRequest, project: JsonDict, sources: list[JsonDict],
) -> tuple[int, str]:
    custom = normalize_max_chars(request.max_chars)
    mode = limit_mode(request.limit_mode, custom)
    if mode == "custom":
        return custom, "chars"
    saved = project.get("asr_limits")
    if not isinstance(saved, dict):
        saved = {}
    track = get_main_track(project)
    split = track.get("split_mode_override") or track.get("split_mode")
    if split not in ("word", "continuous"):
        split = split_mode_for_text(" ".join(str(s.get("text", "")) for s in sources), track.get("language"))
    if split == "word":
        return fallback_limit(saved.get("max_words"), fallback_limit(request.asr_max_words, DEFAULT_MAX_WORDS)), "words"
    return fallback_limit(saved.get("max_len"), fallback_limit(request.asr_max_len, 18)), "body"


def _length(text: str, measure: str) -> int:
    if measure == "body":
        return body_character_count(text)
    if measure == "words":
        return len(text.split())
    return char_count(text)


@dataclass(frozen=True)
class Unit:
    id: str
    text: str
    source: int
    start: int
    end: int
    item: JsonDict | None


class BoundaryValidationError(ValueError):
    def __init__(self, message: str, issues: list[str]) -> None:
        super().__init__(message)
        self.issues = issues


def source_units(segment: JsonDict, source: int) -> list[Unit]:
    text = str(segment.get("text") or "")
    items = segment.get("items")
    cue_id = f"c{source + 1:04d}"
    spans = (
        item_text_spans(text, items)
        if isinstance(items, list) and items and all(isinstance(i, dict) for i in items)
        else None
    )
    valid = spans is not None and all(
        type(i.get("start")) is int
        and type(i.get("end")) is int
        and int(segment["start"]) <= i["start"] <= i["end"] <= int(segment["end"])
        and (i["start"] < i["end"] or all(unicodedata.category(c).startswith("P") or c.isspace() for c in str(i.get("text") or "")))
        and (index == 0 or items[index - 1]["end"] <= i["start"])
        for index, i in enumerate(items)
    )
    if not valid or items[0]["start"] >= items[-1]["end"]:
        return [
            Unit(cue_id, text, source, int(segment["start"]), int(segment["end"]), None)
        ]
    return [
        Unit(
            f"{cue_id}a{index + 1:04d}",
            text[
                0 if index == 0 else spans[index][0] : spans[index + 1][0]
                if index + 1 < len(spans)
                else len(text)
            ],
            source,
            i["start"],
            i["end"],
            i,
        )
        for index, i in enumerate(items)
    ]


def merged_source_items(
    sources: Sequence[JsonDict], indexes: Sequence[int], text: str, start: int, end: int,
) -> list[JsonDict] | None:
    if list(indexes) != sorted(set(indexes)) or text != "".join(str(sources[i].get("text") or "") for i in indexes):
        return None
    items: list[JsonDict] = []
    previous_end = start
    for index in indexes:
        for unit in source_units(sources[index], index):
            if unit.item is None or not previous_end <= unit.start <= unit.end <= end:
                return None
            items.append(unit.item)
            previous_end = unit.end
    if item_text_spans(text, items) is None:
        return None
    return copy.deepcopy(items)


def length_instruction(max_chars: int, measure: str) -> str:
    unit = {"words": "个单词，按空白分词", "body": "个正文字，标点和空白不计",
            "chars": "个字符，文字和标点逐字符计数，空白不计"}[measure]
    return (
        f"每条字幕最多 {max_chars} {unit}。尽量在上限内选自然断点，不能拆开完整单元。\n"
        if max_chars
        else "未设置最大字数，按自然语义断句，不设目标条数或固定长度。\n"
    )


def boundary_prompt(max_chars: int, notes: str = "", *, wire: bool = True, measure: str = "chars") -> str:
    description = (
        "你是专业字幕编辑。每块独立判断，before 和 after 只读。先按原语言通读 text，不翻译、不改字。"
        "cuts 是 ASR 的原分段，可能把一句话切得很碎。把能一口气说完的短句放在一条字幕里。"
        "不同完整句、简短回应和后续句要分开。保留自然的原句。长复句在完整分句后的停顿处拆开。"
        "不要单独留下助词、词尾、连接词或计量单位。marked 中的标号表示前一段文字之后的位置。"
        "只返回 JSON 对象。cuts 列出全部最终内部断点，只能从 allowed 中选，递增不重复。"
        '末尾自动补齐。整块只有一句时返回 {"cuts":[]}，需要分成多句时才填数字。保留原样就照填原 cuts。\n'
    )
    if not wire:
        description = (
            "你是字幕断句编辑。参考只读的 contextBefore 和 contextAfter，按完整意群合并碎句、拆分长句。"
            "不得改写原文，不要拆开连续英文、数字或单位。输入 items 的 id 是不透明 atom ID。"
            "每行只返回一条字幕最后一个单元的 [id]，如 [c0001a0004]。按顺序输出，"
            "不得重复，必须包含最后一个输入单元的 ID。不要输出解释。\n"
        )
    return (
        description
        + length_instruction(max_chars, measure)
        + (f"补充要求（不得突破原文和边界约束）：{notes}" if notes else "")
        + ("\n若有 sentenceEnds，它列出可能的句末。按完整句读，先核对这些位置，再补没有标点但语义独立的句子和长句中的自然停顿。不要在句末前另切出零散词语。" if wire else "")
    )


def complete_boundaries(
    settings: LlmSettings,
    prompt: str,
    rows: list[dict[str, JsonValue]],
    *,
    on_delta: LlmDelta | None = None,
    is_cancelled: Callable[[], bool] | None = None,
    on_response: LlmResponseObserver | None = None,
) -> JsonDict:
    if on_delta is not None:
        on_delta("reset", "")
    body = _request_completion(
        settings,
        prompt,
        rows,
        use_json_format=False,
        on_delta=on_delta,
        is_cancelled=is_cancelled,
        on_response=on_response,
    )
    return {"draft": _response_content(body)}


def parse_boundaries(
    response: Mapping[str, JsonValue], units: Sequence[Unit]
) -> list[list[Unit]]:
    """Accept sparse boundaries; legacy callbacks must preserve exact source text."""
    if not isinstance(response, Mapping):
        raise ValueError("断点响应必须是有效编辑稿。")
    ids = [unit.id for unit in units]
    positions = {unit_id: index for index, unit_id in enumerate(ids)}
    draft = response.get("draft")
    if isinstance(draft, str):
        lines = draft_lines(draft)
        # Compatibility for providers/integrations returning the old JSON shape.
        if lines and lines[0].lstrip().startswith("{"):
            return parse_boundaries(json.loads("\n".join(lines)), units)
        ends = []
        for line in lines:
            match = re.fullmatch(r"\[([^\[\]\s]+)\]", line.strip())
            if match is None or match[1] not in positions:
                raise ValueError("断点必须是输入单元 ID，且每行只有 [id]。")
            ends.append(positions[match[1]] + 1)
    else:
        groups = response.get("groups")
        if not isinstance(groups, list) or not groups:
            raise ValueError("模型没有返回有效断点。")
        if all(isinstance(g, dict) and "atom_ids" in g for g in groups):
            flattened = [i for g in groups for i in g["atom_ids"]]
            if flattened != ids or any(not g["atom_ids"] for g in groups):
                raise ValueError("词项分组必须按原顺序完整覆盖。")
            ends = [positions[g["atom_ids"][-1]] + 1 for g in groups]
        else:
            texts = [g.get("text") for g in groups if isinstance(g, dict)]
            if (
                len(texts) != len(groups)
                or not all(isinstance(t, str) and t for t in texts)
                or "".join(texts) != "".join(u.text for u in units)
            ):
                raise ValueError("重新断句不能改写、删除或重复原文。")
            char_ends = {}
            cursor = 0
            for index, unit in enumerate(units):
                cursor += len(unit.text)
                char_ends[cursor] = index + 1
            ends = []
            cursor = 0
            for text in texts:
                cursor += len(text)
                if cursor not in char_ends:
                    raise ValueError("断点切开了完整词项，或缺少词级时间。")
                ends.append(char_ends[cursor])
    if not ends or ends[-1] != len(units) or ends != sorted(set(ends)):
        raise ValueError("断点必须唯一、递增且包含最后一个单元；不能遗漏尾部。")
    if any(units[start].start >= units[end - 1].end for start, end in zip([0, *ends[:-1]], ends)):
        raise ValueError("断点不能生成零时长字幕。")
    invalid = []
    for end in ends[:-1]:
        # Existing source-cue boundaries are already legal recovery points.
        # Without an intervening space, two separate English cues would
        # otherwise look like one continuous word to the text-only guard.
        if units[end - 1].source != units[end].source:
            continue
        left, right = _boundary_context(units, end)
        reason = boundary_issue(left, right)
        if reason:
            before, after = units[end - 1], units[end]
            invalid.append(
                f"断点 [{before.id}] → [{after.id}]（原字幕 {before.source + 1} → {after.source + 1}）："
                f"左侧 {json.dumps(left[-60:], ensure_ascii=False)} | 右侧 {json.dumps(right[:60], ensure_ascii=False)}；{reason}"
            )
    if invalid:
        detail = "\n".join(invalid[:5])
        if len(invalid) > 5:
            detail += f"\n另有 {len(invalid) - 5} 处无效断点，请查看阶段记录。"
        raise BoundaryValidationError(f"断点不能拆开数字、比例或数字与单位，也不能拆开连续英文字母。共 {len(invalid)} 处：\n{detail}", invalid)
    return [list(units[start:end]) for start, end in zip([0, *ends[:-1]], ends)]


def _boundary_context(units: Sequence[Unit], end: int) -> tuple[str, str]:
    left = _group_text(units[max(0, end - 3):end])
    right = _group_text(units[end:end + 3])
    if units[end - 1].source != units[end].source:
        right = _separator(left, right) + right
    return left, right


def safe_boundary(left: str, right: str) -> bool:
    return boundary_issue(left, right) is None


def _word_letter(char: str) -> bool:
    # A script with explicit word spaces. Han/kana syllables are not words.
    return char.isalpha() and unicodedata.name(char, "").startswith(
        ("LATIN ", "GREEK ", "CYRILLIC ", "FULLWIDTH LATIN ")
    )


def _separator(left: str, right: str) -> str:
    if left and right and (
        (left[-1].isdecimal() and _word_letter(right[0]) and len(right) > 1 and _word_letter(right[1]))
        or (right[0].isdecimal() and _word_letter(left[-1]) and len(left) > 1 and _word_letter(left[-2]))
    ):
        return " "
    if left and right and _word_letter(right[0]) and (
        _word_letter(left[-1]) or (left[-1] in ",.!?;:" and len(left) > 1
                                  and (_word_letter(left[-2]) or left[-2].isdecimal()))
    ):
        return " "
    return ""


def _group_text(group: Sequence[Unit]) -> str:
    """Restore word spacing only at joins between different source cues."""
    return group[0].text + "".join(
        (_separator("".join(u.text for u in group[max(0, i - 2):i]), b.text)
         if group[i - 1].source != b.source else "") + b.text
        for i, b in enumerate(group[1:], 1)
    )


def _undo_flash_splits(groups: list[list[Unit]]) -> list[list[Unit]]:
    """Undo rapid repeated splits only within one original, intact cue."""
    output = []
    for _, run in groupby(groups, key=lambda g: g[0].source):
        parts = list(run)
        if (
            len(parts) >= 2
            and (not output or output[-1][-1].source != parts[0][0].source)
            and parts[-1][-1].source == parts[0][0].source
            and all(g[-1].end - g[0].start < 500 for g in parts)
            and all(b[0].start - a[-1].end < _PAUSE_MS for a, b in zip(parts, parts[1:]))
            and not any(re.search(r"[。！？.!?]", _group_text(g)) for g in parts[:-1])
        ):
            output.append([unit for part in parts for unit in part])
        else:
            output.extend(parts)
    return output


_SENTENCE_END = re.compile(r'(?:[。！？!?]|[a-z]{2}\.)[」”’）"]?\s*$')


def _partition_batch(batch: list[dict]) -> list[list[dict]]:
    """Reset numbering at existing sentence ends in dense requests, independent of transport packing."""
    total = sum(len(row["items"]) for row in batch)
    if total <= 64:
        return [batch]
    parts = []
    start = count = 0
    for index, row in enumerate(batch, 1):
        count += len(row["items"])
        if count < 24 or total - count < 16 or not _SENTENCE_END.search(row["text"]):
            continue
        parts.append(batch[start:index])
        total -= count
        start, count = index, 0
        if len(parts) == 3:
            break
    if not parts:
        return [batch]
    parts.append(batch[start:])
    # Internal grouping only. request_block never sends this ID to the provider.
    for part in parts:
        part[0]["packGroup"] = batch[0]["id"]
    return parts


def request_block(rows: list[dict], number: int) -> dict:
    block = local_block(rows, number)
    words = [word for _, word in block.pop("units")]
    original = set(block["cuts"])
    marked, plain, allowed, sentence_ends = [], [], [], []
    for pos, word in enumerate(words, 1):
        if pos - 1 in original:
            word = _separator("".join(words[max(0, pos - 3):pos - 1]), word) + word
        plain.append(word)
        marked.append(word)
        if pos == len(words):
            continue
        left = "".join(words[max(0, pos - 3):pos])
        right = "".join(words[pos:pos + 3])
        if pos not in original and not safe_boundary(left, right):
            continue
        allowed.append(pos)
        marked.append(f"[{pos}]")
        if _SENTENCE_END.search(left):
            sentence_ends.append(pos)
    if sentence_ends:
        block["sentenceEnds"] = sentence_ends
    return dict(block, text="".join(plain), allowed=allowed, marked="".join(marked))


def boundary_issue(left: str, right: str) -> str | None:
    if left and right and (
        unicodedata.category(right[0]).startswith("M")
        or left.endswith("\u200d") or right.startswith("\u200d")
        or "\U0001f3fb" <= right[0] <= "\U0001f3ff"
    ):
        return "断点拆开了组合字符。"
    # Normalize only the guard's view. Never replace the source characters.
    left = unicodedata.normalize("NFC", left)
    right = unicodedata.normalize("NFC", right)
    # Separators may be individual ASR items. Inspect both sides to distinguish
    # numeric punctuation (16:9 / 1,000 / 1/2) from sentence punctuation.
    if (re.search(r"\d\s*$", left) and re.match(r"\s*[.,．，:：/／]\s*\d", right)) or (
        re.search(r"\d\s*[.,．，:：/／]\s*$", left) and re.match(r"\s*\d", right)
    ):
        return "断点拆开了数字中的小数、千位分隔、比例或分数。"
    # Preserve numbers, decimal fractions and common quantity units.
    if re.search(r"\d[.,]?$", left.rstrip()) and re.match(
        r"[\d.%％]|公斤|千克|厘米|毫米|毫秒|分[钟鐘]|小[时時]|[万萬亿億]元|像素|[帧幀元秒米岁歲个個年月日天]"
        r"|時間|分間|[円歳時]|キロ|メートル|ミリ秒|パーセント"
        r"|(?:kg|ms|cm|px|fps|[kM]?Hz|[GM]B|[kM]bps|hours?|minutes?|seconds?|kilograms?)(?![a-z])",
        right.lstrip(),
        re.I,
    ):
        return "断点拆开了数字、百分比或数字与单位。"
    if left and right and (
        ((_word_letter(left[-1]) or left[-1].isdecimal()) and (_word_letter(right[0]) or right[0].isdecimal()))
        or (_word_letter(left[-1]) and right[0] in "'’" and len(right) > 1 and _word_letter(right[1]))
        or (_word_letter(right[0]) and left[-1] in "'’" and len(left) > 1 and _word_letter(left[-2]))
    ):
        return "断点两侧为连续英文字母或其他不可拆开的单词字符。"
    return None


def boundary_penalty(left: str, right: str, language: str = "") -> int:
    """Soft grammar hints; never forbid a required length-constrained cut."""
    left, right = left.rstrip(), right.lstrip()
    if not left or not right or left[-1] in "。！？.!?；;，,、：:":
        # Short section labels still depend on their following action.
        return 40 if language == "zh" and re.fullmatch(r"第[一二三四五六七八九十]+[，,:：]?", left) else 0
    if language == "ja":
        if re.match(r"(?:ました|ません|ます|です|でした|ている|ていた|ので|からです)", right):
            return 40
        if right[0] in "ぁぃぅぇぉっゃゅょァィゥェォッャュョー" or re.fullmatch(r"(?:した|された|った|ていた)[。！？]?", right):
            return 40
        if re.search(r"[ァ-ヺー]$", left) and re.match(r"[ァ-ヺ]", right):
            return 30
        if left.endswith("も") and right.startswith("のは"):
            return 30
        return 0
    if language != "zh" or re.search(r"[ぁ-ヿ가-힣]", left + right):
        return 0
    penalty = (
        40
        if re.search(
            r"(?:设为|意味着|需要|包括|例如|因为|所以|如果|为了|是|为|把|被|将|对|和|与|及|或|的|地|得)$",
            left,
        )
        else 0
    )
    if re.fullmatch(
        r"(?:所以(?:后来)?|因此|同时|另外|例如|因为|如果|但是|不过|而且)", left
    ):
        penalty += 40
    if re.match(r"[的地得]", right):
        penalty += 20
    return penalty


def _batch_language(language: str, units: Sequence[Unit]) -> str:
    """Use local evidence, never treat an all-Han label alone as Chinese."""
    text = "".join(u.text for u in units)
    if re.search(r"[가-힣]", text):
        return ""
    if re.search(r"[ぁ-ゖァ-ヺｦ-ﾝ]", text):
        return "ja"
    if language == "zh" or (not language and re.search(
        r"因为|所以|这个|我们|设为|而不是|如果|的话|的时候|将会|或者|已经|为了", text
    )):
        return "zh"
    return ""


def _japanese_cut_cost(left: str, right: str) -> int:
    """Soft preferences for forced local splits, including character timings."""
    left, right = left.rstrip(), right.lstrip()
    if not left or not right or left[-1] in "。！？.!?；;，,、：:":
        return 0
    if right[0] in "ぁぃぅぇぉっゃゅょァィゥェォッャュョー、。！？）」』":
        return 30
    if boundary_penalty(left, right, "ja") or re.match(r"(?:ください|ながら|[をにのがはでへ])", right):
        return 25
    if (left.endswith("な") and right.startswith(("い", "く", "けれ", "かった"))) or (
        left.endswith("ま") and right.startswith(("す", "し", "せん"))
    ):
        return 30
    if re.search(r"(?:ます|ました|ません|です|でした|でしょう|ください)$", left) and not re.match(
        r"(?:が|けど|けれど|ので|から|よ|ね|か|し|でしょう)", right
    ):
        return -19
    if re.search(r"[ぁ-ゖ]$", left) and re.match(r"[ぁ-ゖ]", right):
        return 18
    if re.search(r"(?:ので|たら|けれども|ですが|から|とき|ながら|ため|に伴い|あとで)$", left):
        return -14
    if re.match(r"[一-鿿ァ-ヺ]", right):
        if left[-1] in "てで":
            return -12
        if left[-1] in "はがにをとやし":
            return -4
        if left.endswith(("への", "との", "での", "からの")):
            return 4
        if left[-1] == "の":
            return 20
        if re.match(r"[一-鿿]{2}|[ァ-ヺー]{2}", left[-1] + right[0]):
            return 16
    if re.match(r"[ぁ-ゖ]", right):
        return 10
    return 0


def _has_break_hint(left: Unit, right: Unit) -> bool:
    return left.text.rstrip().endswith(tuple("。！？.!?；;，,、：:")) or right.start - left.end >= _PAUSE_MS


def limit_groups(
    group: list[Unit], maximum: int, *, preferred_ends: set[str] | None = None,
    language: str = "", measure: str = "chars",
) -> tuple[list[list[Unit]], bool]:
    """Find legal cuts with a bounded dynamic program, avoiding tiny tails."""
    if not maximum or _length(_group_text(group), measure) <= maximum:
        return [group], False
    # Adjacent numeric fragments and zero-duration punctuation must remain
    # attached to a timed unit when finding local cuts.
    blocks: list[list[Unit]] = []
    for index, unit in enumerate(group):
        if blocks and (
            unit.start == unit.end
            or blocks[-1][0].start >= blocks[-1][-1].end
            or not safe_boundary(*_boundary_context(group, index))
        ):
            blocks[-1].append(unit)
        else:
            blocks.append([unit])
    lengths = [_length(_group_text(block), measure) for block in blocks]
    # Punctuation and measured pauses provide stronger evidence than
    # morphology alone, especially for Japanese character-level timings.
    has_anchors = any(_has_break_hint(a[-1], b[0]) for a, b in zip(blocks, blocks[1:]))
    costs = [0.0] + [float("inf")] * len(blocks)
    previous = [0] * (len(blocks) + 1)
    for end in range(1, len(blocks) + 1):
        length = 0
        for start in range(end - 1, -1, -1):
            length += lengths[start]
            if blocks[start][0].start >= blocks[end - 1][-1].end:
                continue
            if length > maximum and start != end - 1:
                break
            punctuation = blocks[end - 1][-1].text.rstrip()[-1:]
            boundary_cost = (
                0
                if end == len(blocks) or punctuation in "。！？.!?；;"
                else 3
                if punctuation in "，,、：:"
                else 8
            )
            left = "".join(u.text for block in blocks[start:end] for u in block)
            right = "".join(u.text for block in blocks[end : end + 3] for u in block)
            grammar = (
                _japanese_cut_cost(left, right) if language == "ja"
                else boundary_penalty(left, right, language)
            )
            if end < len(blocks):
                last, following = blocks[end - 1][-1], blocks[end][0]
                # One strong signal can justify an extra cue, but a pause
                # at a comma must not count twice and create tiny fragments.
                bonus = 5 if last.source != following.source else 0
                if punctuation in "。！？.!?；;，,、：:":
                    bonus = 12
                if following.start - last.end >= _PAUSE_MS:
                    bonus = 18
                if has_anchors and grammar < 0:
                    grammar = max(grammar, -7)
                boundary_cost += max(grammar, 0) - max(bonus, -grammar)
            if (
                preferred_ends
                and end != len(blocks)
                and blocks[end - 1][-1].id not in preferred_ends
            ):
                boundary_cost += 10
            # Complete short answers may stand alone; orphan introductions
            # and tiny tails should lose to a longer legal reading unit.
            short_cost = (
                max(0, min(3 if measure == "words" else 5, maximum) - length) * 15
                if punctuation not in "。！？.!?；;"
                else 0
            )
            cost = (
                costs[start]
                + (8 if language == "ja" else 12)
                + ((maximum - min(length, maximum)) / maximum) ** 2 * 8
                + boundary_cost
                + short_cost
            )
            if cost < costs[end]:
                costs[end], previous[end] = cost, start
    result = []
    end = len(blocks)
    while end:
        start = previous[end]
        result.append([u for block in blocks[start:end] for u in block])
        end = start
    result.reverse()
    return result, any(
        _length(_group_text(part), measure) > maximum for part in result
    )


def refine_groups(
    groups: list[list[Unit]], maximum: int, language: str = "", measure: str = "chars",
    *, repair_limit: int = 0,
) -> list[list[Unit]]:
    """Rebalance only adjacent groups with a dangling proposed boundary.

    Model boundaries remain preferences within those runs. Other semantic
    joins, speaker/pause blocks and source items keep their existing meaning.
    """
    if not maximum and not repair_limit:
        return groups
    result = []
    run: list[Unit] = []
    preferred: set[str] = set()
    for index, group in enumerate(groups):
        run.extend(group)
        preferred.add(group[-1].id)
        next_text = (
            "".join(u.text for u in groups[index + 1])
            if index + 1 < len(groups)
            else ""
        )
        text = "".join(u.text for u in group)
        if next_text and boundary_penalty(text, next_text, language) and not (
            language == "ja" and _has_break_hint(group[-1], groups[index + 1][0])
        ):
            continue
        if len(preferred) == 1:
            # Check an oversized model merge against the original cues first.
            result.append(run)
        else:
            # With no ceiling, only rebalance an already broken phrase. Never
            # force a long original to fit the transcription preference.
            budget = maximum or max(
                repair_limit, *(_length(_group_text(g), measure)
                                for g in groups[index + 1 - len(preferred):index + 1])
            )
            parts, _ = limit_groups(run, budget, preferred_ends=preferred, language=language, measure=measure)
            result.extend(parts)
        run, preferred = [], set()
    return result


def _protected_parts(
    group: list[Unit], maximum: int, measure: str, language: str, inherited: int,
) -> list[list[Unit]]:
    """Retain usable source breaks instead of making a new oversized cue."""
    original = [list(part) for _, part in groupby(group, key=lambda u: u.source)]
    if len(original) > 1 and all(part[0].start < part[-1].end for part in original):
        lengths = [_length(_group_text(part), measure) for part in original]
        total = _length(_group_text(group), measure)
        if not maximum:
            # Unlimited does not force a cut inside an original long cue.
            if total > 2 * inherited and total > max(lengths):
                return original
        elif total > maximum and max(lengths) <= maximum and min(lengths) >= min(
            maximum, 3 if measure == "words" else 5
        ):
            return original
    parts, _ = limit_groups(group, maximum, measure=measure, language=language)
    if not maximum:
        return parts
    result = []
    for part in parts:
        if part[0].source != part[-1].source and _length(_group_text(part), measure) > maximum:
            pieces = [list(piece) for _, piece in groupby(part, key=lambda u: u.source)]
            if all(piece[0].start < piece[-1].end for piece in pieces):
                result.extend(pieces)
            else:
                result.append(part)
        else:
            result.append(part)
    return result


def _final_groups(groups, maximum, measure, language, inherited, retain_pauses, reviews=None):
    """Apply the same safeguards to model decisions and the local comparison."""
    if not maximum:
        # Check excessive merges before restoring pauses or moving a dangling end.
        groups = [part for g in groups for part in _protected_parts(g, 0, measure, language, inherited)]
    if retain_pauses:
        groups = _retain_pauses(groups)
    result = []
    for group in refine_groups(groups, maximum, language, measure, repair_limit=inherited):
        parts = _protected_parts(group, maximum, measure, language, inherited)
        result.extend(parts)
        if reviews is None or not maximum:
            continue
        if (
            language == "ja" and len(parts) >= 3 and group[0].source == group[-1].source
            and not any(_has_break_hint(a, b) for a, b in zip(group, group[1:]))
            and all(_length(_group_text(part), measure) <= maximum for part in parts)
        ):
            reviews.append((group, "日语长句缺少标点和明显停顿，已按长度补拆，请复核断句位置。"))
        for part in parts:
            if _length(_group_text(part), measure) > maximum:
                label = {"words": "词", "body": "个正文字", "chars": "字"}[measure]
                reviews.append((part, f"完整词项、数字单位或无可靠词级时间的字幕无法安全满足最大 {maximum} {label}，已保留，请人工核查。"))
    return result


def _adjustment_sources(original, local, final):
    """A moved cut, merge or split counts once between shared source/output ends."""
    source_ends, local_ends, final_ends = ({g[-1].id for g in groups} for groups in (original, local, final))
    changed = source_ends ^ final_ends
    rules, ai = set(), set()
    if not changed:
        return rules, ai
    anchors = source_ends & final_ends
    additional = local_ends ^ final_ends
    modified = different = False
    for group in original:
        for unit in group:
            if unit.id in anchors:
                if modified:
                    # A review decision covers this whole split/merge. Identify
                    # it by its final source cue, even if output IDs changed.
                    (ai if different else rules).add(f"c{unit.source + 1:04d}")
                modified = different = False
            else:
                modified |= unit.id in changed
                different |= unit.id in additional
    return rules, ai


def remap_cleanup_scopes(
    project: JsonDict, sources: Sequence[JsonDict], rebuilt: Sequence[JsonDict],
    output_groups: Sequence[Sequence[Unit]], by_source: Mapping[int, Sequence[Unit]],
) -> None:
    """Rebind exact source words without changing audio cuts or restoration."""
    gap_remove = project.get("gap_remove")
    provenance = gap_remove.get("provenance") if isinstance(gap_remove, dict) else None
    source_layers = provenance.get("sources") if isinstance(provenance, dict) else None
    entries = source_layers.get("ai_cleanup") if isinstance(source_layers, dict) else None
    if not isinstance(entries, list):
        return
    originals = {str(segment["id"]): segment for segment in sources}
    locations = {}
    for segment, group in zip(rebuilt, output_groups):
        items = segment.get("items")
        if not isinstance(items, list) or len(items) != len(group) or any(unit.item is None or item != unit.item for item, unit in zip(items, group)):
            continue
        for index, unit in enumerate(group):
            if unit.item is not None:
                locations[unit.id] = (segment, index)
    units_by_segment = {str(segment["id"]): by_source[index] for index, segment in enumerate(sources)}
    remapped = []
    used_ids = {str(entry.get("id")) for entry in entries if isinstance(entry, dict)}
    for entry in entries:
        scope = entry.get("cleanup_scope") if isinstance(entry, dict) else None
        original = originals.get(str(scope.get("segment_id"))) if isinstance(scope, dict) else None
        indices = verified_scope_indices(entry, original) if original is not None else range(0)
        units = units_by_segment.get(str(original["id"])) if original is not None else None
        if not indices:
            remapped.append(entry)
            continue
        if units is None or len(units) != len(original["items"]) or any(units[i].id not in locations for i in indices):
            raise ValueError("重新断句无法保持局部删减的完整词项绑定；未写出结果，请保留原工程。")
        targets = {}
        for index in indices:
            segment, new_index = locations[units[index].id]
            target = targets.setdefault(segment["id"], (segment, []))
            target[1].append(new_index)
        pieces = [piece for segment, indexes in targets.values() for piece in scoped_item_ranges(segment, indexes)]
        pieces.sort(key=lambda piece: piece["start"])
        # Item boundaries can leave a pause between newly split cues. Preserve
        # that audio-only range; it never grants permission to remove words.
        cursor = entry["start"]
        ranges = []
        for piece in pieces:
            if cursor < piece["start"]:
                ranges.append({"start": cursor, "end": piece["start"]})
            ranges.append(piece)
            cursor = piece["end"]
        if cursor < entry["end"]:
            ranges.append({"start": cursor, "end": entry["end"]})
        for number, piece in enumerate(ranges):
            updated = {key: copy.deepcopy(value) for key, value in entry.items() if key != "cleanup_scope"}
            updated.update(piece)
            if number and "id" in updated:
                base = f"{entry['id']}-resegment-{number}"
                candidate, suffix = base, 1
                while candidate in used_ids:
                    candidate = f"{base}-{suffix}"
                    suffix += 1
                updated["id"] = candidate
                used_ids.add(candidate)
            remapped.append(updated)
    source_layers["ai_cleanup"] = remapped


def run_resegment(
    request: LlmPostprocessRequest,
    *,
    complete: LlmComplete,
    on_status: LlmStatus | None = None,
    is_cancelled: Callable[[], bool] | None = None,
    begin_commit: Callable[[], bool] | None = None,
) -> SubtitleArtifact:
    from maw.postprocess import PostprocessStepError, _postprocess_step_error

    base = None if request.review is not None else request.project_path or request.srt_path
    trace = ResegmentTrace(base, request.output_directory)
    try:
        with ThreadPoolExecutor(max_workers=1, thread_name_prefix="maw-boundary") as pool:
            transport = BoundaryRequests(complete, request.pack_boundaries, pool)
            if request.batches.slots is not None and request.batches.limit == 1:
                transport.throttled = True
            artifact = _run_resegment(request, transport=transport, on_status=on_status,
                                      is_cancelled=is_cancelled, begin_commit=begin_commit, trace=trace)
    except Exception as error:
        trace.finish("已取消" if getattr(error, "category", "") == "cancelled" else "失败", error=str(error))
        hint = trace.hint()
        if hint:
            if isinstance(error, LlmClientError):
                raise replace(error, message=f"{error}\n{hint}") from error
            if isinstance(error, PostprocessStepError):
                raise _postprocess_step_error(f"{error}\n{hint}", error) from error
            if isinstance(error, ValueError):
                raise ValueError(f"{error}\n{hint}") from error
        raise
    partial = (artifact.stats or {}).get("fallbackBatches", 0)
    trace.finish("部分完成" if partial else "成功", project=artifact.project_path, srt=artifact.srt_path)
    if trace.save_error or (partial and trace.path):
        return replace(artifact, warnings=(*artifact.warnings, trace.hint()), diagnostic_path=trace.path)
    return artifact


def _backoff(seconds: int, is_cancelled) -> None:
    from maw.postprocess import _raise_if_cancelled

    for _ in range(seconds * 10):
        _raise_if_cancelled(is_cancelled)
        time.sleep(0.1)


def _edit_groups(block, edit, units):
    ends = resolve_edits(block, edit)
    # The same semantic and timing guards apply to new and restored decisions.
    groups = parse_boundaries({"draft": "\n".join(f"[{units[i - 1].id}]" for i in ends)}, units)
    return _undo_flash_splits(groups)


def _mechanical_splits(groups: list[list[Unit]]) -> bool:
    """Catch counting patterns that discard source breaks without linguistic cues."""
    if len(groups) < 7:
        return False
    # Equal-sized lines are common in lists. Only count cuts inside a cue
    # with no pause or punctuation, and require a sustained pattern.
    widths = [len(group) for group in groups[:-1]]
    for _, run in groupby(enumerate(widths), key=lambda pair: pair[1]):
        indexes = [i for i, _ in run]
        # Six evenly spaced cuts have five equal intervals. The first
        # subtitle need not have the same width as those intervals.
        if indexes and indexes[0] > 0:
            indexes.insert(0, indexes[0] - 1)
        if len(indexes) < 6:
            continue
        unsupported = 0
        for i in indexes:
            left, right = groups[i][-1], groups[i + 1][0]
            if left.source == right.source and not _has_break_hint(left, right):
                unsupported += 1
        if unsupported >= 5 and unsupported * 2 > len(indexes):
            return True
    return False


def _retain_pauses(groups: list[list[Unit]]) -> list[list[Unit]]:
    """Do not swallow a clear pause between existing Japanese cues."""
    kept = []
    for group in groups:
        start = 0
        for i in range(1, len(group)):
            a, b = group[i - 1], group[i]
            if a.source != b.source and b.start - a.end >= _PAUSE_MS:
                if group[start].start < a.end and b.start < group[-1].end:
                    kept.append(group[start:i])
                    start = i
        kept.append(group[start:])
    return kept


def _save_pending(transport, batches, by_source, checkpoint):
    """A stop must not discard valid later blocks in an already paid reply."""
    def save(number, edit):
        batch = batches[number - 1]
        units = [u for row in batch for u in by_source[int(row["id"][1:]) - 1]]
        try:
            _edit_groups(local_block(batch, 1), edit, units)
        except ValueError:
            return
        checkpoint.save(number, edit)

    for number, edit in transport.pending.items():
        save(number, edit)
    transport.pending.clear()
    if transport.ahead:
        first, blocks, future = transport.ahead
        transport.ahead = None
        if not future.cancel():
            try:
                edits = decode_edits(future.result(), len(blocks))
            except (LlmClientError, ValueError, TypeError, KeyError, OSError, RuntimeError):
                # Preserve the original failure/cancellation, never retry here.
                return
            for key, edit in edits.items():
                save(first + int(key) - 1, edit)


def _retry_positions(block, units):
    original = set(block["cuts"])
    candidates = []
    protected = []
    for end in range(1, len(units)):
        if end in original:
            continue
        if safe_boundary(*_boundary_context(units, end)):
            candidates.append(end)
        else:
            protected.append(end)
    hint = ""
    if protected and len(protected) <= 128:
        hint += f"严禁在 {protected} 处断开数字、单位或单词。"
    if len(units) <= 128:
        hint += f"cuts 编号范围仅限 {sorted(original.union(candidates))}。"
    return hint


def _request_groups(
    number, batches, units, prompt, *, wire, transport, checkpoint, trace, on_status, is_cancelled,
):
    """Retry just this logical batch, even if it came from a packed response."""
    from maw.postprocess import (
        PostprocessStepError, _is_transient_llm_failure, _notify_status,
        _postprocess_step_error, _raise_if_cancelled,
    )

    batch = batches[number - 1]
    block = local_block(batch, 1)
    progress = dict(current=number, total=len(batches))
    response = {}
    reason = ""
    last_error = None
    for attempt in range(1, 4):
        _raise_if_cancelled(is_cancelled)
        _notify_status(on_status, "toolbox_status_llm_batch", **progress, attempt=attempt)
        instruction = prompt
        if reason:
            instruction += "\n上次结果无效。" + reason
            if wire and attempt == 3:
                instruction += "\n仅处理本块。先检查现有 cuts，不能确定的断点保留原样。"
                instruction += _retry_positions(block, units)
        shared = number in transport.pending
        validating = False
        try:
            if wire:
                reply = transport.fetch(number, attempt, instruction, batches, checkpoint, trace)
            else:
                trace.start(number, attempt, instruction, batch)
                response = transport.complete(instruction, copy.deepcopy(batch))
                trace.update(response=response)
            validating = True
            if wire:
                edit = transport.decode(number, reply)
                groups = _edit_groups(block, edit, units)
                checkpoint.save(number, edit)
                transport.parallel = True
            else:
                _raise_if_cancelled(is_cancelled)
                groups = parse_boundaries(response, units)
            _raise_if_cancelled(is_cancelled)
        except (LlmClientError, PostprocessStepError) as error:
            transport.throttled = True
            trace.update(error=str(error))
            if getattr(error, "category", "") == "cancelled":
                raise
            if error.category == "protocol":
                last_error = error
                reason = "模型回复格式错误"
                continue
            if not _is_transient_llm_failure(error):
                raise _postprocess_step_error(f"第 {number} 批重新断句失败：{error}", error) from error
            reason = "网络/服务请求失败"
            last_error = error
            if attempt < 3:
                delay = (5 if error.status_code == 429 else 1) * 2 ** (attempt - 1)
                _notify_status(on_status, "toolbox_status_llm_batch", **progress, wait=delay)
                _backoff(delay, is_cancelled)
            continue
        except (ValueError, TypeError, KeyError) as error:
            if not validating:
                raise
            _raise_if_cancelled(is_cancelled)
            transport.throttled = True
            if not shared:
                trace.update(validation="失败", error=str(error), issues=getattr(error, "issues", []))
            last_error = error
            reason = "断点校验失败"
            if isinstance(error, BoundaryValidationError):
                reason += "，不可拆开数字单位、比例或连续英文"
            elif wire:
                reason += "，请检查 cuts 数组，只能使用 allowed 中的位置"
            continue
        if not shared:
            trace.update(validation="通过", groups=[{"endId": g[-1].id, "text": "".join(u.text for u in g)} for g in groups])
        return groups, response, "", None
    return None, {}, reason, last_error


def _run_resegment(
    request: LlmPostprocessRequest,
    *,
    transport: BoundaryRequests,
    on_status: LlmStatus | None,
    is_cancelled: Callable[[], bool] | None,
    begin_commit: Callable[[], bool] | None,
    trace: ResegmentTrace,
) -> SubtitleArtifact:
    from maw.postprocess import (
        _copy_common_metadata,
        _llm_batches,
        _load_input,
        _notify_status,
        _raise_if_cancelled,
        _segments,
        _review_result,
        _unique_derived_segment_id,
        OutputMode,
        _write,
        SAFE_SCALARS,
    )

    _raise_if_cancelled(is_cancelled)
    _notify_status(on_status, "toolbox_status_reading")
    source = request.project_path or request.srt_path
    before = None
    if request.review is not None and source is not None:
        source = source.expanduser().resolve()
        before = source_digest(source)
    try:
        project, source_project, source_srt = _load_input(request.project_path, request.srt_path)
    finally:
        if source is not None:
            verify_source(source, before)
    sources = _segments(project)
    task = LauncherTask(sources, trigger=request.trigger, srt_only=request.output_mode == OutputMode.SRT) if request.review is not None else None
    inherited, measure = _limit_for_project(request, project, sources)
    maximum = 0 if request.limit_mode == "unlimited" else inherited
    label = f"{maximum} " + {"words": "词", "body": "个正文字", "chars": "字"}[measure]
    track = get_main_track(project)
    language = (
        normalize_language_code(track.get("language"))
        if track.get("language_source") in ("hint", "detected") else ""
    )
    by_source = {index: source_units(s, index) for index, s in enumerate(sources)}
    bindings = project.get("bindings", [])
    bound_ids = {main_id for binding in bindings for main_id in [binding["source"]["segment_id"]]}
    preserved_bound = []
    preserved_styles = []
    rows: list[dict[str, JsonValue]] = []
    blocks = []
    previous_index = None
    for index, segment in enumerate(sources):
        bound = segment.get("id") in bound_ids
        if bound:
            preserved_bound.append(index)
        styled = protected_inline_style(segment)
        if styled and not bound:
            preserved_styles.append(index)
        if bound or styled or segment.get("disabled") or not str(segment.get("text") or "").strip():
            if rows:
                blocks.append(rows)
            rows, previous_index = [], None
            continue
        units = by_source[index]
        if previous_index is not None and (
            not can_merge_speaker_segments([sources[previous_index], segment])
            or any(segment.get(f"{kind}_group_id") != sources[previous_index].get(f"{kind}_group_id")
                   for kind in ("color", "sticker"))
            or bool(units[0].item) != bool(by_source[previous_index][0].item)
            or int(segment["start"]) - int(sources[previous_index]["end"]) > 1500
        ):
            blocks.append(rows)
            rows = []
        rows.append(
            {
                "id": f"c{index + 1:04d}",
                "text": segment["text"],
                "items": [{"id": u.id, "text": u.text} for u in units],
            }
        )
        previous_index = index
    if rows:
        blocks.append(rows)
    batches = [batch for block in blocks for batch in _llm_batches(block)]
    if request.boundary_profile:
        batches = [part for batch in batches for part in _partition_batch(batch)]
    _notify_status(on_status, "toolbox_status_preparing_llm")
    output_groups: list[list[Unit]] = []
    warnings = [
        f"第 {index + 1} 条字幕已有一对一副字幕绑定，已保留原 ID、文字与时间；请先重新断句，再翻译或创建绑定。"
        + (f"该段超过最大 {label}，需先解除绑定后人工处理。" if maximum and _length(str(sources[index]["text"]), measure) > maximum else "")
        for index in preserved_bound
    ]
    warnings.extend(f"第 {i + 1} 条字幕含句内样式，已保留原文和断句。" for i in preserved_styles)
    annotations = []
    failed = consecutive = restored = local = 0
    prompt = boundary_prompt(maximum, request.custom_prompt, wire=bool(request.boundary_profile), measure=measure)
    for batch in batches:
        first = int(batch[0]["id"][1:]) - 1
        last = int(batch[-1]["id"][1:]) - 1
        batch[0]["contextBefore"] = "".join(
            str(s["text"]) for s in sources[max(0, first - 2):first] if not s.get("disabled")
        )
        batch[-1]["contextAfter"] = "".join(
            str(s["text"]) for s in sources[last + 1:last + 3] if not s.get("disabled")
        )
    # An interactive draft replays its own ordered replies. Reading a separate
    # checkpoint here would bypass the draft's first saved request.
    draft = request.review is not None and request.trigger == "direct"
    checkpoint = BoundaryCheckpoint(() if draft else request.boundary_profile, prompt, sources, batches, warnings)
    resumed = set(checkpoint.edits)
    last_failure = ""
    stopped = False
    local_changes, ai_changes = set(), set()
    review_batches = 0
    try:
        for number, batch in enumerate(batches, 1):
            _raise_if_cancelled(is_cancelled)
            indexes = [int(str(row["id"])[1:]) - 1 for row in batch]
            original = [by_source[i] for i in indexes]
            units = [u for group in original for u in group]
            progress = dict(current=number, total=len(batches))
            groups = None
            response = {}
            if len(units) == 1:
                local += 1
                groups = original
            elif str(number) in checkpoint.edits:
                try:
                    groups = _edit_groups(local_block(batch, 1), checkpoint.edits[str(number)], units)
                    restored += int(str(number) in resumed)
                except ValueError:
                    del checkpoint.edits[str(number)]

            if groups is None and not stopped:
                groups, response, reason, last_error = _request_groups(
                    number, batches, units, prompt, wire=bool(request.boundary_profile),
                    transport=transport, checkpoint=checkpoint, trace=trace,
                    on_status=on_status, is_cancelled=is_cancelled,
                )
            fallback = groups is None
            if fallback:
                failed += 1
                skipped_request = stopped
                if stopped:
                    reason = "已停止模型请求"
                else:
                    last_failure = f"第 {number} 批{reason}：{last_error}"
                    consecutive += 1
                if not stopped and consecutive >= 3:
                    stopped = True
                    last_failure = f"连续 {consecutive} 批断句失败，已停止请求。最近一批：{last_error}"
                    warnings.append("连续 3 批断句失败，已停止新请求。其余未完成的批次将使用本地规则。")
                    _save_pending(transport, batches, by_source, checkpoint)
                # Failed decisions never reach the writer. Keep original timings
                # and apply the same local length checks as for a valid no-op.
                groups = original
                progress.update(fallback=1, network=int(reason.startswith("网络")), stopped=int(skipped_request))
                action = "已保留原文" if task is not None else "已按本地规则处理"
                warnings.append(f"第 {number}/{len(batches)} 批{reason}，{action}，请复核。")
                annotations.append({"source_ids": [row["id"] for row in batch], "kind": "review",
                                    "message": f"{reason}，{action}，请复核。"})
            elif len(units) > 1:
                consecutive = 0
            from maw.postprocess_annotations import validate_annotations
            notes, note_warnings = validate_annotations(response.get("annotations"), {f"c{i + 1:04d}": sources[i] for i in indexes})
            annotations.extend(notes)
            warnings.extend(note_warnings)
            review = fallback or any(note["kind"] == "review" for note in notes)
            if request.boundary_profile and _mechanical_splits(groups):
                message = "模型连续按固定词项数拆分，已回到原分段并按长度检查，请复核。"
                groups = original
                review = True
                annotations.append({"source_ids": [row["id"] for row in batch], "kind": "review",
                                    "message": message})
                warnings.append(f"第 {number}/{len(batches)} 批：{message}")

            local_language = _batch_language(language, units)
            retain_pauses = request.boundary_profile and (local_language == "ja" or language == "ja")
            settings = (maximum, measure, local_language, inherited, retain_pauses)
            reviews = []
            if fallback and task is not None:
                task.locked.update({str(row["id"]): "not_processed" for row in batch})
                final = original
            else:
                final = _final_groups(groups, *settings, reviews=reviews)
            baseline = final if groups == original else _final_groups(original, *settings)
            rules, ai = _adjustment_sources(original, baseline, final)
            local_changes.update(rules)
            ai_changes.update(ai)
            output_groups.extend(final)
            for part, message in reviews:
                annotations.append({"source_ids": [f"c{i + 1:04d}" for i in dict.fromkeys(u.source for u in part)],
                                    "kind": "review", "message": message})
                warnings.append(f"第 {part[0].source + 1} 条原字幕：{message}")
            review_batches += int(review or bool(reviews))
            _notify_status(on_status, "toolbox_status_llm_batch_done", **progress)
    finally:
        _save_pending(transport, batches, by_source, checkpoint)
    _raise_if_cancelled(is_cancelled)
    if failed and failed + local == len(batches) and not local_changes:
        raise ValueError(f"{last_failure}。所有模型批次失败，未写出输出产物。")
    covered = {u.source for group in output_groups for u in group}
    output_groups.extend(by_source[i] for i in range(len(sources)) if i not in covered)
    output_groups.sort(key=lambda group: (group[0].source, group[0].start))
    if [u.id for group in output_groups for u in group] != [u.id for units in by_source.values() for u in units]:
        raise ValueError("断句未完整、按序覆盖原始单元，未写出输出产物。")
    used_ids = {str(s["id"]) for s in iter_segments(project)}
    rebuilt = []
    part_number = 0
    retained_source_ids = set()
    for group in output_groups:
        source_indexes = list(dict.fromkeys(u.source for u in group))
        original = sources[source_indexes[0]]
        if len(source_indexes) == 1 and group == by_source[source_indexes[0]]:
            rebuilt.append(copy.deepcopy(original))
            retained_source_ids.add(original["id"])
            continue
        part_number += 1
        segment = _copy_common_metadata([sources[i] for i in source_indexes])
        # Only stale, unextended records can reach a changed group.
        segment.pop("inline_bold", None)
        segment.pop("inline_color", None)
        segment.update(
            {
                "id": original["id"] if original["id"] not in retained_source_ids else _unique_derived_segment_id(
                    original, f"c{source_indexes[0] + 1:04d}", part_number, used_ids),
                "text": _group_text(group),
                "start": group[0].start,
                "end": group[-1].end,
            }
        )
        if task is not None:
            # Keep the outer cue edges even when the first/last word has padding.
            if group[0] == by_source[group[0].source][0]:
                segment["start"] = original["start"]
            if group[-1] == by_source[group[-1].source][-1]:
                segment["end"] = sources[group[-1].source]["end"]
        retained_source_ids.add(original["id"])
        for key in SAFE_SCALARS:
            if key in original and all(
                sources[i].get(key) == original[key] for i in source_indexes
            ):
                segment[key] = copy.deepcopy(original[key])
        if all(u.item is not None for u in group):
            segment["items"] = [copy.deepcopy(u.item) for u in group]
        rebuilt.append(segment)
    processed = copy.deepcopy(project)
    replace_main_segments(processed, rebuilt)
    trace.results["segments"] = copy.deepcopy(rebuilt)
    remap_cleanup_scopes(processed, sources, rebuilt, output_groups, by_source)
    from maw.postprocess_annotations import write_annotations
    warnings.extend(write_annotations(processed, {f"c{i + 1:04d}": s for i, s in enumerate(sources)}, annotations, "resegment"))
    mode = request.output_mode
    if task is not None:
        assert source is not None and before is not None
        task.locked.update({f"c{i + 1:04d}": "protected" for i in range(len(sources)) if i not in covered})
        processed, mode, review_warnings = _review_result(
            request, task, project, processed, source, before, is_cancelled,
        )
        local_changes.intersection_update(task.resegmented)
        ai_changes.intersection_update(task.resegmented)
        warnings.extend(review_warnings)
    else:
        warnings.append(
            "已按字词时间码的合法边界重新断句，原文、标点与词级时间保留；无词级时间段只沿现有段边界处理。"
        )
    if failed or restored:
        warnings.insert(0, f"断句共 {len(batches)} 批，复用进度 {restored} 批，回退到本地处理 {failed} 批。")
    _raise_if_cancelled(is_cancelled)
    if begin_commit is not None and not begin_commit():
        raise LlmClientError(
            "操作已取消。", category="cancelled", operation="resegment"
        )
    _notify_status(on_status, "toolbox_status_writing")
    _raise_if_cancelled(is_cancelled)
    artifact = _write(
        processed,
        source_project,
        source_srt,
        "resegment",
        mode,
        expected_source_digest=before,
        warnings=tuple(warnings),
        output_directory=request.output_directory,
        media_path=request.media_path,
        comparison_source=project if request.generate_comparison else None,
    )
    if not failed and checkpoint.edits:
        checkpoint.edits.clear()
        checkpoint.flush()
        if tuple(warnings) != artifact.warnings:
            artifact = replace(artifact, warnings=tuple(warnings))
    return replace(artifact, ai_receipt=task.committed() if task is not None else None, stats={
        "requests": transport.calls, "fallbackBatches": failed, "localBatches": local,
        "restoredBatches": restored, "totalBatches": len(batches), "reviewBatches": review_batches,
        "sourceCues": len(sources), "outputCues": len(_segments(processed)),
        "localChanges": len(local_changes), "aiChanges": len(ai_changes),
    })
