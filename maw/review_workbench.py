"""In-memory review of one complete main-track candidate, before any file write."""

from __future__ import annotations

import copy
import re
import unicodedata
from dataclasses import dataclass, field as dataclass_field

from maw.inline_bold import checked_ranges, make_inline_bold, valid_inline_bold
from maw.inline_color import checked_color_ranges, make_inline_color, valid_inline_color
from maw.postprocess import _reconcile_items
from maw.postprocess_annotations import SCHEMA, append_markers, marker_state, write_annotations
from maw.postprocess_combo import _frame_status, _gap_protected_ids, _has_format, _same_json
from maw.postprocess_llm import LlmClientError
from maw.postprocess_resegment import (
    BOLD_SCHEMA, COLOR_SCHEMA, _group_text, _stale_known_style, char_count, normalize_max_chars, source_units,
)
from maw.project_mutations import replace_main_segments
from maw.project_tracks import get_main_track, iter_segments, validate_tracks_project
from maw.review_workbench_boundaries import boundary_options, quantities
from maw.script_match_review import group_cues
from maw.speaker_identity import resolve_project_speaker


_TRANSLATIONS = ("translate_zh", "translate_en")
_BREAKS = re.compile(r"\r\n?|\n")
_TERM = re.compile(r"[A-Za-z][A-Za-z0-9._+-]*|[《“「『][^》”」』\n]+[》”」』]")
_CONTENT = {"id", "text", "items", "start", "end", "start_frame", "end_frame", "inline_bold", "inline_color"}
_STYLES = (
    ("bold", "inline_bold", checked_ranges, valid_inline_bold, make_inline_bold),
    ("colors", "inline_color", checked_color_ranges, valid_inline_color, make_inline_color),
)


def _snapshot(project):
    result = validate_tracks_project(project)
    if not result.ok:
        raise ValueError("核验需要有效的 v2 字幕工程。")
    return result.project


def _row(cue):
    return {"text": cue["text"], "start": cue["start"], "end": cue["end"],
            "bold": [list(span) for span in valid_inline_bold(cue)],
            "colors": [list(span) for span in valid_inline_color(cue)]}


def _review_styles(before, after):
    """Retire stale v1 payloads only on the working copies, including inherited split rows."""
    retired = {}
    clean = []
    for cue in before:
        row = cue
        for key, schema in (("inline_bold", BOLD_SCHEMA), ("inline_color", COLOR_SCHEMA)):
            if key in cue and _stale_known_style(cue, key, schema):
                if row is cue:
                    row = cue.copy()
                retired.setdefault(key, []).append(row.pop(key))
        clean.append(row)
    if not retired:
        return before, after
    # An engine may copy the old record and restore its former text. Reading
    # that record against the new text alone would silently reactivate it.
    proposed = []
    for cue in after:
        row = cue.copy()
        for key, records in retired.items():
            if key in row and any(_same_json(row[key], old) for old in records):
                del row[key]
        proposed.append(row)
    return clean, proposed


def _unknown_style(cue):
    if "inline_colors" in cue:
        return True
    for _, field, _, read, _ in _STYLES:
        if field in cue and (not read(cue) or set(cue[field]) != {"schema", "text_crc32", "ranges"}):
            return True
    return False


def _replace_text(row, text, *, translation=False):
    if row["text"] == text:
        return
    items = None if translation else _reconcile_items(row["text"], row.get("items"), text)
    if items and any("end_frame" in item for item in items):
        # A local replacement may coalesce adjacent words. Both outer frame
        # edges must come from those exact words, not just the first one.
        ends = {item["end"]: item["end_frame"] for item in row["items"] if "end_frame" in item}
        for item in items:
            if "end_frame" in item:
                if item["end"] not in ends:
                    items = None
                    break
                item["end_frame"] = ends[item["end"]]
    row.pop("items", None)
    if items:
        row["items"] = items
    row.pop("inline_bold", None)
    row.pop("inline_color", None)
    row["text"] = text


def _edit(cue, data, maximum, translation):
    if not isinstance(data, dict) or data.keys() - {"text", "bold", "colors", "styleText"}:
        raise ValueError("核验编辑包含未知字段。")
    text = data.get("text")
    if (not isinstance(text, str) or not text.strip()
            or any(unicodedata.category(c) in {"Cc", "Cs"} and c not in "\t\r\n" for c in text)
            or _BREAKS.findall(text) != _BREAKS.findall(cue["text"])
            or any(bool(old.strip()) != bool(new.strip())
                   for old, new in zip(_BREAKS.split(cue["text"]), _BREAKS.split(text), strict=True))
            or (text != cue["text"] and _has_format(text))):
        raise ValueError("核验文字为空或含无效字符、格式标记。")
    if maximum and char_count(text) > maximum:
        raise ValueError("核验文字超过最大字数。")
    # A final preview can explicitly reapply an old range to corrected words.
    # This binding is local to the response, never part of the cue payload.
    rebound = "styleText" in data
    if rebound and (data["styleText"] != text or text == cue["text"]
                    or not (data.get("bold") or data.get("colors"))):
        raise ValueError("重设样式必须对应修改后的文字和有效范围。")
    result = copy.deepcopy(cue)
    _replace_text(result, text, translation=translation)
    for name, field, check, read, make in _STYLES:
        if name not in data:
            continue
        spans = data[name]
        if not isinstance(spans, list) or any(not isinstance(span, list) for span in spans):
            raise ValueError("句内样式范围必须是数组。")
        checked = check(text, spans)
        if checked is None:
            raise ValueError("句内样式范围无效或切开可见字符。")
        if text != cue["text"] and not rebound:
            # Do not rebind echoed offsets to different words after a text edit.
            old = set(read(cue))
            checked = [s for s in checked if s not in old or text[s[0]:s[1]] == cue["text"][s[0]:s[1]]]
        if checked:
            result[field] = make(text, checked)
        else:
            result.pop(field, None)
    return result


def _references(value):
    if isinstance(value, dict):
        if isinstance(value.get("segment_id"), str):
            yield value["segment_id"]
        for child in value.values():
            yield from _references(child)
    elif isinstance(value, list):
        for child in value:
            yield from _references(child)


def _metadata(cue):
    return {k: v for k, v in cue.items() if k not in _CONTENT}


def _word_clock(rows):
    return [(item["start"], item["end"]) for s in rows for item in s.get("items", [])]


def _restore_source_items(source, reference, edited):
    """Undo a correction on the original word clock, independent of any style edit."""
    units = [unit for i, cue in enumerate(source) for unit in source_units(cue, i)]
    if any(unit.item is None for unit in units):
        return
    if len(source) == len(reference) == 1:
        # The model may have coalesced or dropped all words. The unchanged
        # identity, full cue edges and exact text still prove this mapping.
        original, row = source[0], edited[0]
        if all(row[k] == original[k] for k in ("id", "start", "end", "text")):
            row["items"] = copy.deepcopy(original["items"])
        return
    # Match the private option before _edit can coalesce its words. Repeated
    # substrings must never borrow timestamps from a different occurrence.
    if _word_clock(reference) != [(u.start, u.end) for u in units]:
        return
    cursor = 0
    for cue, row in zip(reference, edited, strict=True):
        end = cursor + len(cue.get("items", []))
        part = units[cursor:end]
        cursor = end
        if not part or row["text"] != "".join(u.text for u in part):
            continue
        first, last = part[0], part[-1]
        if (row["start"] != first.start and not (
                first.item is source[first.source]["items"][0] and row["start"] == source[first.source]["start"])):
            continue
        if (row["end"] != last.end and not (
                last.item is source[last.source]["items"][-1] and row["end"] == source[last.source]["end"])):
            continue
        items = [u.item for u in part]
        if source_units({**row, "items": items}, 0)[0].item is not None:
            row["items"] = copy.deepcopy(items)


def _same_resegment_text(before, after):
    if "".join(s["text"] for s in before) == "".join(s["text"] for s in after):
        return True
    # The host may insert word spaces at joins, e.g. New + York. Recreate
    # exactly those joins on the already checked word clock.
    units = [unit for i, cue in enumerate(before) for unit in source_units(cue, i)]
    if len(after) == 1:
        return after[0]["text"] == _group_text(units)
    cursor = 0
    for cue in after:
        end = cursor + len(cue.get("items", []))
        if end == cursor or cue["text"] != _group_text(units[cursor:end]):
            return False
        cursor = end
    return cursor == len(units)


def _structure_safe(before, after, reserved, references, timebase):
    # Preserve source identity at the left edge. A new split may not borrow
    # another cue's ID, even if that other cue disappears in the full candidate.
    if (before[0]["id"] != after[0]["id"] or before[0]["start"] != after[0]["start"]
            or before[-1]["end"] != after[-1]["end"]):
        return False
    if len(before) == len(after) == 1:
        return True
    if any(s["id"] in references or "inline_bold" in s or "inline_color" in s for s in before):
        return False
    if any(not _same_json(_metadata(before[0]), _metadata(s)) for s in before[1:]):
        return False
    frames = {_frame_status(s, timebase) for s in before + after}
    if len(frames) != 1 or "protected" in frames:
        return False
    anchors = {s["id"]: s["start"] for s in before}
    if any(s["id"] in reserved and anchors.get(s["id"]) != s["start"] for s in after):
        return False
    # Split/merge must still partition the original word clock. Without
    # words only the host's complete, contiguous time partition is usable.
    clock = _word_clock(before)
    if clock != _word_clock(after):
        return False
    if not clock:
        return (min(len(before), len(after)) == 1
                and all(a["end"] == b["start"] for rows in (before, after) for a, b in zip(rows, rows[1:])))
    return all(s.get("items") and source_units(s, 0)[0].item is not None for s in before + after)


def _candidate(before, after, translation):
    """Import only validated candidate content. The source owns presentation and extensions."""
    structural = len(before) != 1 or len(after) != 1
    words = iter(item for s in before for item in s.get("items", []))
    rows = []
    for target in after:
        if structural:
            row = copy.deepcopy(_metadata(before[0]))
            row.update({k: v for k, v in target.items() if k in _CONTENT - {"inline_bold", "inline_color", "items"}})
            if "items" in target:
                row["items"] = [{**next(words), "text": item["text"]} for item in target["items"]]
        else:
            row = copy.deepcopy(before[0])
            _replace_text(row, target["text"], translation=translation)
            if (not translation and row["text"] != before[0]["text"] and target.get("items")
                    and _word_clock(before) == _word_clock(after)
                    and source_units(target, 0)[0].item is not None):
                row["items"] = [{**next(words), "text": item["text"]} for item in target["items"]]
        for _, field, _, read, make in _STYLES:
            spans = read(target)
            if spans and spans != read(row):
                row[field] = make(target["text"], spans)
        rows.append(row)
    return rows


def _numbers(rows):
    return [value for row in rows for value in quantities(row["text"])]


def _risks(source, suggested, structural, translation):
    old, new = ("".join(s["text"] for s in rows) for rows in (source, suggested))
    kinds, notes = [], []
    if old != new:
        kinds.append("text")
        old, new = (unicodedata.normalize("NFKC", s) for s in (old, new))
        if not translation and _TERM.findall(old) != _TERM.findall(new):
            kinds.append("term")
            notes.append("疑似专名或术语变化，请核对拼写。")
    if (old != new or structural) and _numbers(source) != _numbers(suggested):
        kinds.append("number")
        notes.append("数字或单位发生变化，请核对原文。")
    if structural:
        kinds.append("break")
    if any([s[k] for s in source] != [s[k] for s in suggested] and any(s[k] for s in source + suggested)
           for k in ("bold", "colors")):
        kinds.append("style")
    return kinds, notes


@dataclass
class _Group:
    source: list[dict]
    suggested: list[dict]
    view: dict
    alternatives: dict[str, list[dict]] = dataclass_field(default_factory=dict)


def _groups(original, proposed, protected, operation, boundaries, maximum):
    source, target = (get_main_track(p)["segments"] for p in (original, proposed))
    translation = operation in _TRANSLATIONS
    if not source or get_main_track(original)["id"] != get_main_track(proposed)["id"]:
        raise ValueError("无法核验空主轨或身份不一致的主轨。")
    reserved = {s["id"] for s in iter_segments(original)}
    originals = {s["id"]: s for s in source}
    references = set(_references(original))
    allocated = reserved | {s["id"] for s in iter_segments(proposed)}
    if not translation:
        protected.update(_gap_protected_ids(original.get("gap_remove"), source))
    # Group membership itself never changes here. Do not make disjoint edits
    # inseparable just because their original cues share a colour or sticker.
    def times(rows):
        return [{"start": s["start"], "end": s["end"]} for s in rows]

    groups = {}
    for index, span in enumerate(group_cues(times(source), times(target)), 1):
        before, after = [source[i] for i in span.before], [target[i] for i in span.after]
        if not before:
            raise ValueError("候选含无法定位到原文的时间范围。")
        original_rows = before
        before, after = _review_styles(before, after)
        structural = len(before) != 1 or len(after) != 1
        safe = bool(after) and _structure_safe(before, after, reserved, references, original.get("timebase"))
        if translation and (structural or not safe):
            raise ValueError("翻译必须按原字幕 ID 和时间逐句覆盖。")
        locked = not safe or any(
            s["id"] in protected or s.get("disabled") or not s["text"].strip()
            or _unknown_style(s)
            or (not translation and _has_format(s["text"])) for s in before
        )
        if not locked:
            for s in after:
                previous = originals.get(s["id"], {})
                # Some engines copy the old payload onto corrected text. Its
                # stale checksum is ignored by _candidate, never regenerated.
                if "inline_colors" in s:
                    raise ValueError("不支持此句内颜色扩展。")
                for _, field, _, read, _ in _STYLES:
                    if field not in s or (field in previous and _same_json(s[field], previous[field])):
                        continue
                    if not read(s) or set(s[field]) != {"schema", "text_crc32", "ranges"}:
                        raise ValueError("候选句内样式无效。")
        if any(not s["text"].strip() and before[0]["text"].strip() for s in after):
            raise ValueError("候选字幕不能为空。")
        if translation and locked and before[0]["text"] != after[0]["text"]:
            raise ValueError("翻译候选改动了受保护字幕。")
        if operation == "resegment" and not locked and not _same_resegment_text(before, after):
            locked = True
        if translation and locked:
            # The prefilter owns these rows, including exact whitespace and
            # source word/style metadata that translation normally discards.
            rows = before
        else:
            rows = _candidate(before, after, translation) if safe else after
        left, right = list(map(_row, before)), list(map(_row, rows))
        kinds, notes = _risks(left, right, structural, translation)
        if locked:
            notes.insert(0, "字幕受保护，保留原文。" if safe else "无法可靠映射原字幕，保留原文。")
        key = f"g{index}"
        speaker = resolve_project_speaker(original, before[0])
        view = {"id": key, "speaker": speaker["name"] if speaker else "",
                "start": before[0]["start"], "end": before[-1]["end"],
                "source": left, "suggested": right, "changed": left != right,
                "kinds": kinds, "locked": locked, "notes": notes}
        groups[key] = _Group(original_rows, rows, view)
        if boundaries and not locked:
            for option, kind, reason, result in boundary_options(
                before, rows, maximum=maximum, reserved=allocated, references=references,
                timebase=original.get("timebase"),
            ):
                groups[key].alternatives[option] = result
                view.setdefault("alternatives", []).append({
                    "id": option, "type": kind, "reason": reason, "rows": list(map(_row, result)),
                })
                if "break" not in kinds:
                    kinds.append("break")
                if "停顿" in reason and "pause" not in kinds:
                    kinds.append("pause")
    return groups


def _choices(answer, groups, translation):
    if answer is None or answer == {"action": "cancel"}:
        raise LlmClientError("操作已取消。", category="cancelled", operation="postprocess")
    if not translation and answer == {"action": "markers"}:
        return {}
    if (not isinstance(answer, dict) or set(answer) != {"action", "decisions"}
            or answer["action"] != "apply" or not isinstance(answer["decisions"], list)):
        raise ValueError("无效的核验结果。")
    choices = {}
    for decision in answer["decisions"]:
        if not isinstance(decision, dict) or not isinstance(decision.get("id"), str):
            raise ValueError("无效的核验分组。")
        key, choice = decision["id"], decision.get("choice")
        if key not in groups or key in choices or choice not in ("keep", "accept", "edit", "alternative"):
            raise ValueError("核验分组重复、已过期或选择无效。")
        group = groups[key]
        if translation and choice == "keep":
            raise ValueError("翻译必须整批确认。")
        if group.view["locked"] and choice != ("accept" if translation else "keep"):
            raise ValueError("不可修改受保护字幕。")
        reference = group.suggested
        fields = {"id", "choice"}
        if choice == "alternative" or "alternativeId" in decision:
            option = decision.get("alternativeId")
            if (choice not in ("alternative", "edit") or not isinstance(option, str)
                    or option not in group.alternatives):
                raise ValueError("断句选项已过期或不属于本组。")
            reference = group.alternatives[option]
            fields.add("alternativeId")
        if choice == "edit":
            rows = decision.get("rows")
            fields.add("rows")
            if not isinstance(rows, list) or not rows or len(rows) != len(reference):
                raise ValueError("核验编辑必须逐句对应候选。")
        if set(decision) != fields:
            raise ValueError("核验选择包含多余字段。")
        choices[key] = (decision, reference)
    if translation and choices.keys() != groups.keys():
        raise ValueError("翻译必须完整覆盖原字幕。")
    return choices


def _model_notes(original, proposed, groups, operation):
    """Read only generated notes from this task, never arbitrary user markers."""
    located = {(s["start"], s["end"]): (group, s) for group in groups.values() for s in group.source}
    previous = {m["ai"].get("key"): m for m in (original.get("markers") or {}).get("items", [])
                if isinstance(m.get("ai"), dict)}
    entries = []
    for marker in (proposed.get("markers") or {}).get("items", []):
        ai = marker.get("ai")
        if (not isinstance(ai, dict) or ai.get("schema") != SCHEMA or ai.get("task") != operation
                or marker_state(marker) != ai.get("generated")):
            continue
        found = located.get((marker.get("start"), marker.get("end")))
        if not found:
            continue
        group, cue = found
        review = marker.get("review")
        message = review.get("reason") if review else marker.get("note", "").removeprefix("[AI] 注：")
        if not isinstance(message, str) or not message.strip():
            continue
        old = previous.get(ai.get("key"))
        if (old and old["ai"].get("run_id") == ai.get("run_id")
                and old["ai"].get("generated") == ai["generated"]):
            # Inherited notes must not suppress a fresh suggestion. A new run
            # can give the same advice, so compare its provenance as well.
            continue
        group.view["notes"].append(message)
        if review and "review" not in group.view["kinds"]:
            group.view["kinds"].append("review")
        entries.append({"source_ids": [cue["id"]], "kind": "review" if review else "note", "message": message})
    return entries


def _merge_review(old, marker):
    """Return missing text for the supplement, or None for a protected marker."""
    review = old.get("review")
    if not isinstance(review, dict) or not isinstance(review.get("reason"), str):
        return None
    reason = review["reason"]
    same_range = (old.get("start"), old.get("end")) == (marker["start"], marker["end"])
    known = set(reason.split("；")) if same_range else set()
    messages = dict.fromkeys(marker["review"]["reason"].split("；"))
    extra = "；".join(part for part in messages if part and part not in known)
    if not extra:
        return ""
    if (old["ai"].get("schema") != SCHEMA or old["ai"].get("task") != marker["ai"]["task"]
            or marker_state(old) != old["ai"].get("generated")
            or review.get("status") != "pending" or not isinstance(old.get("note"), str)):
        return None
    if not same_range or len(reason) + 1 + len(extra) > 300 or len(old["note"]) + 1 + len(extra) > 500:
        return extra
    review["reason"] += "；" + extra
    old["note"] += "；" + extra
    old["ai"]["generated"] = marker_state(old)
    old["ai"]["run_id"] = marker["ai"]["run_id"]
    return ""


def _annotate(project, sources, entries, operation):
    # A partial review must never erase other groups' annotations. Generate in
    # isolation, then preserve existing user edits and resolved review states.
    if not entries:
        return ()
    existing = project.get("markers") or {}
    previous = {m["ai"].get("key"): m for m in existing.get("items", []) if isinstance(m.get("ai"), dict)}
    additions, warnings = [], []
    # Each entry belongs to a single source. Generate each separately because
    # write_annotations truncates joined messages at 300 characters.
    for entry in entries:
        current = entry
        for task in (operation, f"{operation}_review"):
            generated = {}
            warnings.extend(write_annotations(generated, sources, [current], task))
            if not generated.get("markers"):
                break
            marker, = generated["markers"]["items"]
            key = marker["ai"]["key"]
            old = previous.get(key)
            if old is None:
                previous[key] = marker
                additions.append(marker)
                break
            if "review" not in marker:
                break
            extra = _merge_review(old, marker)
            if extra is None:
                warnings.append(f'{marker["start"]} 毫秒处已有受保护的标记，未追加新疑点。')
                break
            if not extra:
                break
            current = {**entry, "message": extra}
        else:
            warnings.append(f'{marker["start"]} 毫秒处复核标记已满或范围不符，未追加新疑点。')
    if additions:
        project["markers"] = append_markers(existing, additions)
    return tuple(dict.fromkeys(warnings))


def _suggestion(view):
    def excerpt(rows):
        return " / ".join(" ".join(s["text"].split()) for s in rows)[:100]

    before, after = excerpt(view["source"]), excerpt(view["suggested"])
    if "text" in view["kinds"]:
        return f"建议核对文字「{before}」→「{after}」"
    if "style" in view["kinds"]:
        return f"建议核对「{after}」的句内样式"
    return f"建议核对断句「{before}」→「{after}」"


def _decision(before, after, translation):
    if before["text"] != after["text"]:
        return ("translate" if translation else "replace_text"), ""
    if valid_inline_bold(before) != valid_inline_bold(after):
        return "inline_bold", ""
    if valid_inline_color(before) != valid_inline_color(after):
        return "inline_color", ""
    return "", "unchanged"


def _receipts(source, rows, translation):
    # Joining the proposed split may reproduce the exact original structure.
    # In this case compare individual cues by identity, not by output count.
    previous = {(s["id"], s["start"], s["end"]): s for s in source}
    keys = [(s["id"], s["start"], s["end"]) for s in rows]
    if previous.keys() != set(keys) or len(rows) != len(source):
        return [("resegment", "")] * len(source)
    return [_decision(previous[key], row, translation) for key, row in zip(keys, rows, strict=True)]


def review_candidate(original, proposed, *, operation, review, protected_ids=(), max_chars=0, allow_boundaries=False):
    """Review once. Group aliases are local to the host's single-use review session."""
    if operation not in ("proofread", "resegment", "combo", "custom", *_TRANSLATIONS):
        raise ValueError("不支持该核验操作。")
    maximum = normalize_max_chars(max_chars)
    translation = operation in _TRANSLATIONS
    project, candidate = _snapshot(original), _snapshot(proposed)
    sources = {s["id"]: s for s in get_main_track(project)["segments"]}
    protected = set(protected_ids)
    if not protected <= sources.keys():
        raise ValueError("核验保护范围与原文不匹配。")
    boundaries = operation == "resegment" or (operation == "combo" and allow_boundaries is True)
    groups = _groups(project, candidate, protected, operation, boundaries, maximum)
    entries = _model_notes(project, candidate, groups, operation)
    if not callable(review):
        raise LlmClientError("核验会话已关闭。", category="cancelled", operation="postprocess")
    view = {"operation": operation, "groups": [copy.deepcopy(g.view) for g in groups.values()]}
    if maximum:
        view["maxChars"] = maximum
    answer = review(view)
    choices = _choices(answer, groups, translation)
    if not _same_json(original, project) or not _same_json(proposed, candidate):
        raise ValueError("核验期间字幕工程已变化，请重新核验。")
    markers_only = answer["action"] == "markers"
    output, decisions, warnings = [], [], []
    for key, group in groups.items():
        view = group.view
        decision, rows = choices.get(key, ({"choice": "keep"}, group.source))
        if decision["choice"] == "keep" or view["locked"]:
            rows = group.source
            reason = "protected" if view["locked"] else "not_processed" if view["changed"] else "unchanged"
            receipts = [("", reason)] * len(group.source)
        else:
            if decision["choice"] == "edit":
                reference = rows
                rows = [_edit(cue, data, maximum, translation)
                        for cue, data in zip(reference, decision["rows"], strict=True)]
                if not translation:
                    _restore_source_items(group.source, reference, rows)
            if any(not s["text"].strip() or (maximum and char_count(s["text"]) > maximum) for s in rows):
                raise ValueError("核验结果为空或超过最大字数。")
            receipts = _receipts(group.source, rows, translation)
            if all(not action for action, _ in receipts):
                rows = group.source
        output.extend(rows)
        decisions.extend(receipts)
        if view["locked"] and view["changed"]:
            warnings.append(f"{key} 已保留原文：{view['notes'][0]}")
        if (markers_only and not view["locked"]) or any(action for action, _ in receipts):
            reviewed = view["suggested"] if markers_only else list(map(_row, rows))
            _, risks = _risks(view["source"], reviewed, "break" in view["kinds"], translation)
            if markers_only and view["changed"] and not risks and "review" not in view["kinds"]:
                risks.append(_suggestion(view))
            if risks:
                first = group.source[0]["id"]
                # A split/merge is one reviewable suggestion with one source range.
                sources[first] = {**group.source[0], "end": view["end"]}
                entries.extend({"source_ids": [first], "kind": "review", "message": message}
                               for message in risks)
    if any(action for action, _ in decisions):
        replace_main_segments(project, output)
    warnings.extend(_annotate(project, sources, entries, operation))
    return project, tuple(decisions), tuple(warnings)
