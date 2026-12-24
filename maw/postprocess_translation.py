"""Editable source/translation tracks shared by toolbox and automatic processing."""

from __future__ import annotations

import copy

from maw.inline_bold import make_inline_bold, valid_inline_bold
from maw.inline_color import make_inline_color, valid_inline_color
from maw.postprocess_ai_cleanup_items import (
    active_deleted_items, cleaned_srt_segments, item_text_spans, verified_scope_indices,
)
from maw.project import normalize_project
from maw.project_preview import JsonDict
from maw.project_tracks import cue_style_writer, get_main_track, get_track, project_tracks

_TRACK_PRESENTATION_FIELDS = frozenset(
    {"assOverride"} | {f"{kind}_group_{suffix}" for kind in ("color", "sticker") for suffix in ("id", "metadata")}
)
_EXISTING_CUE_FIELDS = frozenset({"disabled", "speaker"})
INLINE_STYLE_FIELDS = ("inline_bold", "inline_color", "inline_colors")


def _visible_offsets(project, cue, text):
    """Map projected code points back to the exact retained source characters."""
    items = cue.get("items", [])
    spans = item_text_spans(cue["text"], items)
    deleted = active_deleted_items(project, items, segment=cue)
    if not spans or not deleted:
        raise ValueError("无法核实局部剪辑对应的词项，未翻译。")
    removed = {pos for index in deleted for pos in range(*spans[index])}
    offsets = [i for i in range(len(cue["text"])) if i not in removed]
    kept = "".join(cue["text"][i] for i in offsets)
    if kept.strip() != text:
        raise ValueError("局部剪辑与当前可见原文不一致，未翻译。")
    return offsets[len(kept) - len(kept.lstrip()):len(kept.rstrip())]


def _map_styles(source, destination, positions):
    for field, read, make in (("inline_bold", valid_inline_bold, make_inline_bold),
                              ("inline_color", valid_inline_color, make_inline_color)):
        destination.pop(field, None)
        spans = []
        for start, end, *style in read(source):
            for index in range(start, end):
                pos = positions.get(index)
                if pos is None:
                    continue
                if spans and spans[-1][1] == pos and spans[-1][2:] == style:
                    spans[-1][1] += 1
                else:
                    spans.append([pos, pos + 1, *style])
        if spans:
            destination[field] = make(destination["text"], spans)


def visible_translation_source(project: JsonDict) -> JsonDict:
    """Follow SRT cleanup for wording only. Never re-time or mutate the source."""
    from maw.script_alignment import project_cleanup_retained_segments

    gap = project.get("gap_remove")
    if not isinstance(gap, dict):
        return project
    provenance = gap.get("provenance") or {}
    sources = provenance.get("sources", {}) if isinstance(provenance, dict) else None
    cuts = sources.get("ai_cleanup", []) if isinstance(sources, dict) else None
    if not isinstance(cuts, list):
        raise ValueError("无法核实局部剪辑记录，未翻译。")
    scoped = [cut for cut in cuts if isinstance(cut, dict) and "cleanup_scope" in cut]
    if not scoped:
        return project
    source = get_main_track(project)["segments"]
    by_id = {s["id"]: s for s in source}
    affected = set()
    for cut in scoped:
        scope = cut["cleanup_scope"]
        key = scope.get("segment_id") if isinstance(scope, dict) else None
        cue = by_id.get(key) if isinstance(key, str) else None
        if cue is None or not verified_scope_indices(cut, cue):
            raise ValueError("局部剪辑无法对应原字幕词项，未翻译。")
        affected.add(cue["id"])
    projected = project_cleanup_retained_segments(source, gap)
    result = copy.deepcopy(project)
    targets = get_main_track(result)["segments"]
    for original, retained, target in zip(source, projected, targets, strict=True):
        if original["id"] not in affected or original.get("disabled"):
            continue
        cleaned = cleaned_srt_segments(project, [retained])
        text = cleaned[0]["text"] if cleaned and not cleaned[0].get("disabled") else ""
        if text == original["text"]:
            if active_deleted_items(project, original["items"], segment=original):
                raise ValueError("无法安全定位剪辑后的可见原文，未翻译。")
            continue
        if "inline_colors" in original or any(
            field in original and (not reader(original) or set(original[field]) != {"schema", "text_crc32", "ranges"})
            for field, reader in (("inline_bold", valid_inline_bold), ("inline_color", valid_inline_color))
        ):
            raise ValueError("局部剪辑含无法安全映射的句内样式，未翻译。")
        offsets = _visible_offsets(project, original, text)
        target["text"] = text
        target.pop("items", None)  # Avoid replaying the same cut in a later SRT export.
        if not text:
            target["disabled"] = True
        _map_styles(original, target, {pos: index for index, pos in enumerate(offsets)})
    return result


def restore_visible_styles(project, original, translated, merged):
    offsets = _visible_offsets(project, original, translated["text"])
    _map_styles(translated, merged, dict(enumerate(offsets)))


def translation_style_change(source: JsonDict, translated: JsonDict) -> str:
    """Match visible changes for identical text in both projection and receipt."""
    if valid_inline_bold(source) != valid_inline_bold(translated):
        return "inline_bold"
    if valid_inline_color(source) != valid_inline_color(translated):
        return "inline_color"
    return ""


def _unique_id(base: str, reserved: set[str]) -> str:
    identifier = base[:150]
    suffix = 2
    while identifier in reserved:
        identifier = f"{base[:150]}-{suffix}"
        suffix += 1
    reserved.add(identifier)
    return identifier


def attach_translation_project(
    source_project: JsonDict, translated_project: JsonDict, *, target: str, reviewed: bool = False,
) -> JsonDict:
    """Replace the active secondary track atomically and retain every other track."""
    combined = normalize_project(source_project)
    translated_project = normalize_project(translated_project)
    main = get_main_track(combined)
    baseline = visible_translation_source(combined) if reviewed else combined
    source_segments = get_main_track(baseline)["segments"]
    translated_segments = get_main_track(translated_project)["segments"]
    if len(source_segments) != len(translated_segments):
        raise ValueError("翻译结果未保持原字幕段数，无法生成主副字幕工程。")
    for index, (source, translated) in enumerate(zip(source_segments, translated_segments, strict=True), 1):
        if any(source.get(field) != translated.get(field) for field in ("id", "start", "end")):
            raise ValueError(f"第 {index} 条翻译结果未保持原字幕时间范围或稳定 ID。")
        if reviewed and source.get("disabled") and translated.get("text") != source["text"]:
            raise ValueError("停用或已隐藏字幕不允许新增译文。")
        if not str(translated.get("text") or "").strip() and str(source.get("text") or "").strip():
            raise ValueError(f"第 {index} 条翻译结果为空。")
    used_styles = {cue["cue_style_id"] for cue in translated_segments if "cue_style_id" in cue}
    if used_styles:
        store = cue_style_writer(combined)
        remap = {entry["id"]: store({k: v for k, v in entry.items() if k != "id"})
                 for entry in translated_project["cue_styles"] if entry["id"] in used_styles}
        for cue in translated_segments:
            if "cue_style_id" in cue:
                cue["cue_style_id"] = remap[cue["cue_style_id"]]
    if "markers" in translated_project:
        combined["markers"] = copy.deepcopy(translated_project["markers"])
    bilingual = combined.setdefault("bilingual", {})
    track = get_track(combined, str(bilingual.get("active_track_id") or ""))
    if track is None:
        track_ids = {item["id"] for item in project_tracks(combined)}
        track = {"id": _unique_id(f"translation-{target}", track_ids), "role": "secondary",
                 "name": "", "enabled": True, "segments": []}
        combined["tracks"].append(track)
    track_id = track["id"]
    bilingual.update({"display_mode": "both", "active_track_id": track_id})
    track.update({"language": target, "enabled": True,
                  "split_mode": "continuous" if target == "zh" else "word",
                  "source_name": f"translation-{target}.srt"})
    if track.get("name") in (None, "", "中文翻译", "英文翻译"):
        track["name"] = "中文翻译" if target == "zh" else "英文翻译"

    bindings = combined.setdefault("bindings", [])
    previous = {binding["source"]["segment_id"]: binding for binding in bindings
                if binding["source"]["track_id"] == main["id"] and binding["target"]["track_id"] == track_id}
    previous_cues = {segment["id"]: segment for segment in track["segments"]}
    bindings[:] = [binding for binding in bindings if binding["target"]["track_id"] != track_id]
    cue_ids = {segment["id"] for other in project_tracks(combined) if other is not track
               for segment in other["segments"]}
    binding_ids = {binding["id"] for binding in bindings}
    # Reserve retained links before assigning IDs to newly translated cues.
    # A new cue earlier in the track may otherwise claim their generated names.
    retained = {
        s["id"]: previous[s["id"]] for s in source_segments
        if reviewed and s.get("disabled") is True and s["id"] in previous
    }
    cue_ids.update(link["target"]["segment_id"] for link in retained.values())
    binding_ids.update(link["id"] for link in retained.values())
    extension_segments = []
    for index, (source, translated) in enumerate(zip(source_segments, translated_segments, strict=True), 1):
        if reviewed and source.get("disabled") is True:
            # Only preserve a real existing relation. Never synthesize a translation
            # from the locked source or expose an old take in the active track.
            if source["id"] in retained:
                link = retained[source["id"]]
                extension = previous_cues[link["target"]["segment_id"]]
                extension_segments.append({**extension, "disabled": True})
                bindings.append(link)
            continue
        same_text = translated["text"].strip() == source["text"].strip()
        if reviewed:
            # Locked blanks are part of coverage, but have no translation.
            if not translated["text"].strip() or (
                same_text and not translation_style_change(source, translated)
            ):
                continue
        elif translated["text"].strip() and same_text:
            continue
        old_binding = previous.get(source["id"])
        old_target = old_binding["target"]["segment_id"] if old_binding is not None else None
        extension = copy.deepcopy(previous_cues.get(old_target, {}))
        if reviewed:
            # Reusing a binding must not resurrect styling removed in review.
            for key in ("inline_bold", "inline_color"):
                extension.pop(key, None)
        # Preserve the secondary cue's own presentation and, when replacing an
        # existing cue, its enabled state and speaker identity.
        extension.update({key: copy.deepcopy(value) for key, value in translated.items()
                          if key not in _TRACK_PRESENTATION_FIELDS
                          and (old_target is None or key not in _EXISTING_CUE_FIELDS)})
        if "items" not in translated:
            extension.pop("items", None)
        extension["id"] = _unique_id(old_target or f"{track_id}-segment-{index:03d}", cue_ids)
        extension_segments.append(extension)
        binding = copy.deepcopy(old_binding) if old_binding is not None else {}
        binding.update({"id": _unique_id(str(binding.get("id") or f"translation-binding-{index:03d}"), binding_ids),
                        "source": {**binding.get("source", {}), "track_id": main["id"], "segment_id": source["id"]},
                        "target": {**binding.get("target", {}), "track_id": track_id, "segment_id": extension["id"]},
                        "start_offset_ms": extension["start"] - source["start"],
                        "end_offset_ms": extension["end"] - source["end"]})
        bindings.append(binding)
    track["segments"] = extension_segments
    return normalize_project(combined)
