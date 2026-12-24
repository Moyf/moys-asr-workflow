"""Immutable translation review packet; offline edits address stable cue IDs."""

from __future__ import annotations

import copy
import hashlib
import json
from collections.abc import Mapping
from maw.project_tracks import get_main_track, get_track
from maw.project import normalize_project
from maw.postprocess_translation import visible_translation_source


def compose_translation(source: str, translation: str, mode: str, first: bool) -> str:
    if mode != "bilingual" or not source.strip():
        return translation
    if not translation.strip() or source.strip() == translation.strip():
        return source
    return f"{translation}\n{source}" if first else f"{source}\n{translation}"


def translation_review(source: Mapping, translated: Mapping, result: Mapping, operation: str, line_order: str, filename: str, *, reviewed: bool = False) -> dict:
    source, translated, result = (normalize_project(dict(project)) for project in (source, translated, result))
    mode = "bilingual" if operation.endswith("-bilingual") else "backfill" if operation.endswith("-backfill") else "single"
    first = line_order == "translation_first" or not line_order and operation.startswith("translate_zh")
    translations = {s["id"]: s for s in get_main_track(translated)["segments"]}
    targets = {s["id"]: s for s in get_main_track(result)["segments"]}
    track = None
    if mode != "backfill" and result.get("bilingual", {}).get("active_track_id"):
        candidate = get_track(result, result["bilingual"]["active_track_id"])
        language = "zh" if operation.startswith("translate_zh") else "en"
        if candidate.get("language") == language and candidate.get("role") == "secondary":
            track = candidate
            mode = "tracks"
    track_segments = {s["id"]: s for s in track["segments"]} if track else {}
    # Bindings address the active extension explicitly; unchanged translations
    # may be omitted without shifting the remaining cue IDs.
    target_ids = {binding["source"]["segment_id"]: binding["target"]["segment_id"]
                  for binding in result["bindings"] if track and binding["target"]["track_id"] == track["id"]}
    if len(targets) != len(get_main_track(result)["segments"]):
        raise ValueError("译文核对要求唯一的目标字幕ID。")
    if reviewed:
        ids = [cue["id"] for cue in get_main_track(source)["segments"]]
        if ids != list(translations) or ids != list(targets) or (track and set(target_ids.values()) != set(track_segments)):
            raise ValueError("核对字幕顺序或副轨绑定不完整。")
    entries = []
    visible = visible_translation_source(source) if reviewed else source
    old_track = get_track(source, track["id"]) if reviewed and track else None
    old_cues = {cue["id"]: cue for cue in old_track["segments"]} if old_track else {}
    old_links = {link["source"]["segment_id"]: link for link in source["bindings"]
                 if old_track and link["target"]["track_id"] == old_track["id"]}
    if reviewed and (get_main_track(source)["id"] != get_main_track(result)["id"]
                     or source.get("gap_remove") != result.get("gap_remove")):
        raise ValueError("核对工程主轨或剪辑已变化。")
    for original, shown in zip(get_main_track(source)["segments"], get_main_track(visible)["segments"], strict=True):
        target = targets.get(original["id"])
        translated_segment = translations.get(original["id"])
        if target is None and not original["text"].strip():
            continue  # The existing bilingual writer intentionally omits empty cues.
        if target is None or translated_segment is None:
            raise ValueError("译文核对缺少对应目标字幕。")
        if any(original[field] != target[field] or original[field] != translated_segment[field] for field in ("id", "start", "end")):
            raise ValueError("译文核对的源和结果ID或时间不一致。")
        text = translated_segment["text"]
        target_id = target_ids.get(original["id"])
        extension = track_segments.get(target_id)
        if extension is None:
            target_id = None
        locked = reviewed and bool(shown.get("disabled"))
        if reviewed and shown["text"].strip() and not text.strip():
            raise ValueError("核对译文不完整。")
        if locked and text != shown["text"]:
            raise ValueError("停用字幕不允许新增翻译。")
        if mode == "tracks":
            if target["text"] != original["text"] or (reviewed and target != original):
                raise ValueError("译文核对的主轨已变化。")
            if locked:
                link = old_links.get(original["id"])
                if link is not None:
                    old = old_cues[link["target"]["segment_id"]]
                    if link not in result["bindings"] or extension != {**old, "disabled": True}:
                        raise ValueError("停用字幕的原有译文或绑定已变化。")
                elif extension is not None:
                    raise ValueError("停用字幕不允许新增绑定。")
            elif (extension is None and text.strip() != shown["text"].strip()) or (
                extension is not None and any(extension[field] != translated_segment[field] for field in ("start", "end", "text"))
            ):
                raise ValueError("译文核对的主副字幕映射不一致。")
        else:
            expected = compose_translation(shown["text"], text, mode, first)
            if reviewed and mode == "backfill" and shown["text"] != original["text"]:
                preserved = text == shown["text"]
                if preserved:
                    expected = original["text"]
                if target.get("items") != (original.get("items") if preserved else None):
                    raise ValueError("回填词项与核准的可见译文不一致。")
            if expected != target["text"]:
                raise ValueError("译文核对结果与翻译组合格式不一致。")
        entries.append({"id": original["id"], "start": original["start"], "end": original["end"],
                        "source": shown["text"], "translation": text,
                        "editable": not shown.get("disabled") and bool(shown["text"].strip()) and (mode != "tracks" or extension is not None),
                        **({"targetId": target_id} if mode == "tracks" else {})})
    snapshot = json.dumps({"schema": "maw.translation-review.v1", "source": copy.deepcopy(source), "result": copy.deepcopy(result),
                           "entries": entries, "mode": mode, "translationFirst": first,
                           **({"reviewed": True} if reviewed else {}),
                           **({"translationTrackId": track["id"]} if track else {})}, ensure_ascii=False, separators=(",", ":"))
    return {"snapshot": snapshot, "sha256": hashlib.sha256(snapshot.encode("utf-8")).hexdigest(), "filename": filename}
