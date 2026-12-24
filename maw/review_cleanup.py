"""One local review of trusted spoken-word cuts. No times come back from the UI."""

from __future__ import annotations

import copy
import re
from threading import Event

from maw import postprocess_ai_cleanup as engine
from maw.launcher_review import ReviewGate
from maw.postprocess_ai_cleanup_items import (
    english_hesitation_removal,
    remaining_text,
    scoped_item_ranges,
)
from maw.postprocess_ai_cleanup_safety import (
    PURE_INTERJECTIONS,
    english_hesitation_only,
    protected_information_loss_reason,
)
from maw.postprocess_llm import LlmClientError
from maw.script_alignment import normalize_cleanup_scope
from maw.speaker_identity import resolve_project_speaker


def _accepted(groups, answer):
    invalid = "口播核验选择无效，未写出结果。"
    if answer == {"action": "markers"}:
        return set()
    if (not isinstance(answer, dict) or answer.get("action") != "apply"
            or set(answer) - {"action", "decisions", "confirmCuts"}
            or not isinstance(answer.get("decisions"), list)):
        raise ValueError(invalid)
    remaining = {group["id"]: group for group in groups}
    accepted = set()
    for decision in answer["decisions"]:
        if (not isinstance(decision, dict) or set(decision) != {"id", "choice"}
                or not isinstance(decision["id"], str) or decision["choice"] not in ("keep", "accept")):
            raise ValueError(invalid)
        group = remaining.pop(decision["id"], None)
        if group is None:
            raise ValueError(invalid)
        if decision["choice"] == "accept":
            if group["locked"] or not group["changed"] or "cut" not in group["kinds"]:
                raise ValueError(invalid)
            accepted.add(group["id"])
    if accepted:
        if answer.get("confirmCuts") is not True:
            raise ValueError("请再次确认口播剪辑，未写出结果。")
    elif "confirmCuts" in answer:
        raise ValueError(invalid)
    return accepted


def _local_fillers(clip):
    # Require a complete hesitation token inside connected speech. Avoid quoted
    # words, answers, names, and substrings of a larger ASR word.
    indices = []
    for index, item in enumerate(clip.items):
        if item["text"] not in ("嗯", "呃") or not 0 < index < len(clip.items) - 1:
            continue
        before = "".join(word["text"] for word in clip.items[:index])
        after = "".join(word["text"] for word in clip.items[index + 1:])
        if (re.search(r"(我们|咱们|今天|现在|接下来|然后|这个|这里|其实|所以|就是)$", before)
                and re.match(r"(我们|今天|现在|先|再|来|要|可以|是|就|看|说|讲|介绍|开始|继续)", after)):
            indices.append(index)
    if not indices:
        return []
    proposal = {
        "removeItemRanges": [[f"{clip.id}:i{i + 1:03d}"] for i in indices],
        "evidence": "".join(clip.items[i]["text"] for i in indices),
    }
    ranges, _ = engine._local_removal(clip, proposal)
    kept = remaining_text(clip.text, clip.items, indices)
    if not ranges or protected_information_loss_reason(clip.text, kept):
        return []
    return indices


def _cut(clip, segment, outcome, decision):
    """Return source ranges, projected text and whether this is filler."""
    if outcome == engine.DECISION_EDIT:
        if "removeItemIds" in decision or "removeItemRanges" in decision:
            return [], "", False
        deleted = decision["deleteItems"]
    else:
        local, reason = engine._local_removal(clip, decision)
        if reason:
            return [], "", False
        if local is None:
            # An isolated response can carry the entire answer.
            if len(clip.norm.value) <= 1 or re.fullmatch(r"[嗯唔哦噢]+|好[的啊]?|对的?|不是|可以|不行|没有", clip.norm.value):
                return [], "", False
            filler = bool(engine._UTTERANCE_FILLER_PATTERN.fullmatch(clip.norm.value)
                          or english_hesitation_only(clip.text))
            return [{"start": segment["start"], "end": segment["end"]}], "", filler
        deleted = [i for first, last in local for i in range(first, last)]
    indices = [clip.source_item_indices[i] for i in deleted]
    ranges = scoped_item_ranges(segment, indices)
    removed = "".join(clip.items[i]["text"] for i in deleted)
    hidden = set(range(len(segment["items"]))).difference(clip.source_item_indices)
    kept = remaining_text(segment["text"], segment["items"], [*hidden, *indices])
    filler = bool(re.fullmatch(rf"[{PURE_INTERJECTIONS}、，。\s]+", removed)
                  or english_hesitation_removal(clip.text, clip.items, deleted))
    if filler and (re.search(r"[「『“《\"‘]", clip.text) or len(clip.norm.value) <= 2):
        return [], "", False
    if any(normalize_cleanup_scope(entry["cleanup_scope"]) is None for entry in ranges):
        return [], "", False
    if not engine._normalize_text(kept).value or kept == clip.text:
        return [], "", False
    return ranges, kept, filler


def _groups(request, project, segments, clips, decisions, resolved, reasons):
    by_index = {clip.segment_index: clip for clip in clips}
    referenced = {
        ref for d in decisions.values()
        for ref in [d.get("altTakeId"), *d.get("altTakeIds", [])] if ref
    }
    groups = []
    plans = {}
    for index, segment in enumerate(segments):
        row = {key: segment[key] for key in ("start", "end", "text")}
        speaker = resolve_project_speaker(project, segment)
        notes = []
        group = {
            "id": f"g{index + 1}", "speaker": speaker["name"] if speaker else "",
            "start": row["start"], "end": row["end"], "source": [row], "suggested": [dict(row)],
            "changed": False, "locked": True, "kinds": [], "notes": notes,
        }
        groups.append(group)
        clip = by_index.get(index)
        if clip is None:
            if segment.get("disabled"):
                notes.append("原句已禁用，保留原状。")
            elif not engine._segment_has_item_timings(segment):
                group["kinds"] = ["review"]
                notes.append("缺少字词时间，无法安全移除")
            else:
                notes.append("已有空隙已覆盖全部词项。" if segment["text"].strip() else "没有可剪辑的剩余词项。")
            continue

        key = clip.id
        if len(clip.items) != len(segment["items"]):
            notes.append(f"已有空隙生效后可见：{clip.text}")
        # Never revise an audited result or trim a retained replacement take.
        if (not request.review_enabled and resolved[key] == engine.DECISION_KEEP
                and decisions[key]["decision"] == engine.DECISION_KEEP and key not in referenced
                and not reasons[key] and not decisions[key].get("altTakeId")
                and not decisions[key].get("altTakeIds")):
            deleted = _local_fillers(clip)
            if deleted:
                decisions[key] = {**decisions[key], "decision": engine.DECISION_EDIT, "deleteItems": deleted}
                resolved[key] = engine.DECISION_EDIT
                reasons[key] = "句内停顿填充词，建议回听后决定。"
        if resolved[key] == engine.DECISION_REVIEW:
            group["kinds"] = ["review"]
            notes.append(reasons[key] or "AI 建议复核")
        elif resolved[key] in (engine.DECISION_EDIT, engine.DECISION_DISCARD):
            ranges, kept, filler = _cut(clip, segment, resolved[key], decisions[key])
            plans[index] = (ranges, kept, filler)

    # Replay existing manual overrides once. A restored word cannot be offered
    # as a successful cut, and its old recovery record must not be overwritten.
    all_ranges = [entry for ranges, _, _ in plans.values() for entry in ranges]
    effective = []
    if all_ranges:
        trial = engine._build_gap_remove(project, all_ranges)
        effective = [gap for gap in trial["gaps"] if gap.get("removed", True)]
    for index, (ranges, kept, filler) in plans.items():
        group = groups[index]
        clip = by_index[index]
        key = clip.id
        if not ranges or not all(any(gap["start"] <= r["start"] and r["end"] <= gap["end"]
                                     for gap in effective) for r in ranges):
            resolved[key] = engine.DECISION_REVIEW
            reasons[key] = "可能是简短应答或缺少安全剪辑依据，请回听。" if not ranges else "与已有手动恢复冲突，请回听。"
            group["kinds"] = ["review"]
            group["notes"].append(reasons[key])
            continue
        group.update(changed=True, locked=False, kinds=["cut", "filler"] if filler else ["cut"],
                     suggested=[{**group["source"][0], "text": kept}] if kept else [])
        if filler:
            fallback = "疑似填充词，请回听。"
        elif kept:
            fallback = "局部内容有重复或重录证据，请回听。"
        else:
            fallback = "整句有重录或流程用语证据，请回听。"
        group["notes"].append(reasons[key] or fallback)
        for entry in ranges:
            words = entry["cleanup_scope"]["text"] if kept else clip.text
            group["notes"].append(f"本次拟移除「{words}」（{entry['start']}–{entry['end']} 毫秒）")
    return groups


def review_cleanup(request, project, segments, clips, decisions, resolved, reasons, *, is_cancelled):
    groups = _groups(request, project, segments, clips, decisions, resolved, reasons)
    gate = request.review
    if not isinstance(gate, ReviewGate):
        gate = ReviewGate(gate, Event(), "ai_cleanup")
    engine._raise_if_cancelled(is_cancelled)
    try:
        answer = gate({"operation": "ai_cleanup", "groups": copy.deepcopy(groups)})
    except Exception:
        raise LlmClientError("核验会话已中断。", category="cancelled", operation="ai_cleanup") from None
    engine._raise_if_cancelled(is_cancelled)
    if answer.get("action") == "cancel":
        raise LlmClientError("操作已取消。", category="cancelled", operation="ai_cleanup")
    accepted = _accepted(groups, answer)
    for clip in clips:
        group = groups[clip.segment_index]
        if resolved[clip.id] not in (engine.DECISION_DISCARD, engine.DECISION_EDIT):
            continue
        if group["id"] in accepted:
            continue
        if answer["action"] == "markers":
            resolved[clip.id] = engine.DECISION_REVIEW
            reasons[clip.id] = "；".join(group["notes"])
        else:
            resolved[clip.id] = engine.DECISION_KEEP
            reasons[clip.id] = ""
    return gate
