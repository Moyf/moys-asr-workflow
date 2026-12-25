"""Offline HTML from validated before/after project snapshots."""

from __future__ import annotations

import json
import difflib
from collections.abc import Mapping, Sequence
from pathlib import Path

from maw.project_tracks import get_main_track, get_tracks_by_role
from maw.project import normalize_project
from maw.postprocess_translation import visible_translation_source
from maw.postprocess_ai_cleanup_items import cleaned_srt_segments, item_text_spans
from maw.inline_bold import valid_inline_bold
from maw.inline_color import valid_inline_color


def _style_runs(segments: Sequence[Mapping[str, object]]) -> list[dict[str, object]]:
    """Intersect independently validated styles on each cue's Unicode offsets."""
    runs: list[dict[str, object]] = []

    def append(text: str, bold: bool, color: str | None = None) -> None:
        if not text:
            return
        if runs and runs[-1]["bold"] == bold and runs[-1].get("color") == color:
            runs[-1]["text"] += text
        else:
            runs.append({"text": text, "bold": bold, **({"color": color} if color else {})})

    for index, segment in enumerate(segments):
        if index:
            append("\n", False)
        text = str(segment.get("text") or "")
        weights, colors = {}, {}
        for start, end in valid_inline_bold(segment):
            weights[start], weights[end] = True, False
        for start, end, color in valid_inline_color(segment):
            colors[start], colors[end] = color, None
        cursor, bold, foreground = 0, False, None
        for offset in sorted(weights.keys() | colors.keys()):
            append(text[cursor:offset], bold, foreground)
            bold = weights.get(offset, bold)
            foreground = colors.get(offset, foreground)
            cursor = offset
        append(text[cursor:], bold, foreground)
    return runs


def _style_changes(before_runs, after_runs) -> tuple[bool, bool]:
    """Compare both legends with one alignment, ignoring unstyled insertions."""
    if before_runs == after_runs or not any(
        run["bold"] or run.get("color") for runs in (before_runs, after_runs) for run in runs
    ):
        return False, False

    def flatten(runs):
        text = "".join(run["text"] for run in runs)
        styles = []
        for run in runs:
            styles.extend([(run["bold"], run.get("color"))] * len(run["text"]))
        return text, styles

    before, old = flatten(before_runs)
    after, new = flatten(after_runs)
    if before == after:
        return (any(a[0] != b[0] for a, b in zip(old, new)), any(a[1] != b[1] for a, b in zip(old, new)))
    bold = color = False
    for tag, start, end, new_start, new_end in difflib.SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        left, right = old[start:end], new[new_start:new_end]
        if tag == "equal":
            bold |= any(a[0] != b[0] for a, b in zip(left, right))
            color |= any(a[1] != b[1] for a, b in zip(left, right))
        else:
            bold |= any(style[0] for style in left + right)
            color |= any(style[1] for style in left + right)
    return bold, color


def comparison_data(before: Mapping[str, object], after: Mapping[str, object], operation: str, decisions: Sequence[Mapping[str, object]] = (), *, translation: Mapping[str, object] | None = None, line_order: str = "", download_name: str = "译文.核对后.mosp", reviewed_translation: bool = False) -> dict[str, object]:
    before, after = normalize_project(dict(before)), normalize_project(dict(after))
    translation = normalize_project(dict(translation)) if translation is not None else None
    if reviewed_translation:
        source = [s for s in get_main_track(visible_translation_source(before))["segments"] if not s.get("disabled")]
    else:
        source = [s for s in cleaned_srt_segments(before, get_main_track(before)["segments"]) if isinstance(s, Mapping) and not s.get("disabled")]
    display_after = translation if translation is not None else after
    output = [s for s in cleaned_srt_segments(display_after, get_main_track(display_after)["segments"]) if isinstance(s, Mapping) and not s.get("disabled")]
    # Manual review can add styles to ordinary proofreading and translation too.
    styled = operation == "combo" or any(
        "inline_bold" in cue or "inline_color" in cue for cues in (source, output) for cue in cues
    )
    by_identity = {(s["id"], s["start"], s["end"]): s for s in output} if styled else {}
    stable = styled and len(source) == len(output) and all(
        (s["id"], s["start"], s["end"]) in by_identity for s in source
    )
    bold_changed = color_changed = False
    annotations = {str(row["id"]): row for row in decisions}
    markers = after.get("markers", {})
    review_markers = [m for m in markers.get("items", []) if isinstance(m, Mapping) and isinstance(m.get("review"), Mapping) and m["review"].get("status") == "pending"] if isinstance(markers, Mapping) else []
    rows = []
    for index, segment in enumerate(source):
        clip_id = str(segment.get("id") or f"s{index + 1}")
        annotation = annotations.get(clip_id, {})
        # Overlapping, otherwise unchanged cues must not pick up a neighbour's styles.
        exact = by_identity.get((segment["id"], segment["start"], segment["end"]))
        matches = [exact] if exact is not None else [
            s for s in output if int(s["start"]) < int(segment["end"]) and int(s["end"]) > int(segment["start"])
        ]
        text = str(segment.get("text") or "")
        cleaned = "\n".join(str(s.get("text") or "") for s in matches)
        review = annotation.get("decision") == "review"
        reasons = [str(m["review"].get("reason") or "") for m in review_markers if int(m.get("start", 0)) < int(segment["end"]) and int(m.get("end", m.get("start", 0) + 1)) > int(segment["start"])]
        review = review or bool(reasons)
        decision = str(annotation.get("decision") or ("review" if review else "changed" if text != cleaned else "keep"))
        original = next((s for s in get_main_track(before)["segments"] if isinstance(s, Mapping) and s.get("id") == segment.get("id")), segment)
        parts = [{"text": text, "deleted": not cleaned}]
        spans = item_text_spans(text, segment.get("items", [])) if decision == "edit" and original.get("text") == text else None
        if spans:
            mask = {offset for item_index in annotation.get("deleteItems", []) for offset in range(*spans[item_index])}
            parts = []
            for offset, char in enumerate(text):
                deleted = offset in mask
                if parts and parts[-1]["deleted"] == deleted:
                    parts[-1]["text"] += char
                else:
                    parts.append({"text": char, "deleted": deleted})
        elif text != cleaned and cleaned:
            parts = [
                {"text": text[start:end], "deleted": tag in {"delete", "replace"}}
                for tag, start, end, _, _ in difflib.SequenceMatcher(None, text, cleaned, autojunk=False).get_opcodes()
                if end > start
            ]
        row = {"id": clip_id, "start": segment["start"], "end": segment["end"], "before": text, "after": cleaned, "parts": parts, "decision": decision, "review": review, "reason": str(annotation.get("reason") or "\n".join(reasons))}
        if styled:
            before_runs, after_runs = _style_runs([segment]), _style_runs(matches)
            # Keep alignment bounded to the cue when the review didn't change boundaries.
            if stable and not (bold_changed and color_changed):
                bold_delta, color_delta = _style_changes(before_runs, after_runs)
                bold_changed |= bold_delta
                color_changed |= color_delta
            style_changed = text == cleaned and before_runs != after_runs
            row.update({"beforeRuns": before_runs, "afterRuns": after_runs, "styleChanged": style_changed})
            if style_changed and row["decision"] == "keep":
                row["decision"] = "changed"
        rows.append(row)
    result = {"schema": "maw.ai-comparison.v1", "operation": operation, "before": "\n".join(str(s.get("text") or "") for s in source), "after": "\n".join(str(s.get("text") or "") for s in output), "rows": rows}
    if styled:
        before_runs, after_runs = _style_runs(source), _style_runs(output)
        if not stable:
            bold_changed, color_changed = _style_changes(before_runs, after_runs)
        result.update({"beforeRuns": before_runs, "afterRuns": after_runs,
                       "boldChanged": bold_changed, "colorChanged": color_changed})

    if operation.startswith(("translate_en", "translate_zh")):
        from maw.postprocess_translation_review import translation_review
        # Two-file rendering can infer single/backfill output. Stacked output
        # requires the validated intermediate translation, never split by newline.
        # Persisted dual-track input needs the validated translation snapshot;
        # without it, keep the generic comparison rather than infer a track.
        if translation is not None or (not operation.endswith("-bilingual") and not get_tracks_by_role(after, "secondary")):
            result["translationReview"] = translation_review(before, translation or after, after, operation, line_order, download_name, reviewed=reviewed_translation)
    all_markers = markers.get("items", []) if isinstance(markers, Mapping) else []
    for row in rows:
        row["notes"] = [str(m.get("note") or "") for m in all_markers if isinstance(m, Mapping)
                        and isinstance(m.get("ai"), Mapping) and m["ai"].get("task") != "ai_cleanup"
                        and type(m.get("start")) is int and type(m.get("end")) is int
                        and m["start"] < row["end"] and m["end"] > row["start"]]
    return result


def render_comparison(data: Mapping[str, object]) -> str:
    template = Path(__file__).resolve().parents[1] / "web" / "shared" / "templates" / "ai-comparison.html"
    encoded = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    return template.read_text(encoding="utf-8").replace("{{REVIEW_SCRIPT}}", template.with_name("ai-translation-review.js").read_text(encoding="utf-8")).replace("{{DATA}}", encoded)
