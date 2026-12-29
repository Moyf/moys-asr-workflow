"""Local write gate for validated Launcher changes. Nothing here goes to a model."""

from collections import Counter
from itertools import islice
from uuid import uuid4

from maw.ai_task import create_ai_task, finish_ai_task, plan_ai_task
from maw.postprocess_io import source_digest as source_digest, srt_cue_text
from maw.postprocess_translation import translation_style_change
from maw.project_tracks import get_main_track, get_track, get_tracks_by_role


def translation_receipt(receipt, source, written):
    """Separate source-text decisions from the actual committed project projection."""
    if receipt is None:
        return None
    if written is None:
        return {**receipt, "output": {"mode": "srt_only"}}

    # Normal translation replaces just the active track. Backfill removes
    # all secondary tracks. Count their actual cues, including unbound ones.
    active = written.get("bilingual", {}).get("active_track_id")
    if active:
        old = get_track(source, active)
        new = get_track(written, active)
        before = len(old["segments"]) if old else 0
        after = len(new["segments"])
        if old is None:
            action = "created"
        elif before and not after:
            action = "cleared"
        elif old != new or source.get("bindings") != written.get("bindings") or source.get("bilingual") != written.get("bilingual"):
            action = "replaced"
        else:
            action = "unchanged"
    else:
        tracks = get_tracks_by_role(source, "secondary")
        before = sum(len(track["segments"]) for track in tracks)
        after = 0
        action = "removed" if tracks else "unchanged"
    main_changed = sum(
        a["text"] != b["text"] for a, b in zip(
            get_main_track(source)["segments"], get_main_track(written)["segments"], strict=True
        )
    )
    output = {"mode": "secondary" if active else "backfill", "secondaryAction": action,
              "secondaryBefore": before, "secondaryAfter": after, "mainChanged": main_changed}
    applied = receipt["appliedCount"] or main_changed or action != "unchanged"
    return {**receipt, "status": "applied" if applied else "skipped", "output": output}


class LauncherTask:
    """One result per original cue, including both sides of merges and one per split.

    Bind the existing cNNNN tokens once, before dispatch. All main-track refs
    use a separate snapshot namespace, even when originals are long, absent,
    duplicated or resemble tokens. Never re-index the edited track to find them.
    """

    def __init__(self, segments, *, trigger="direct", translation=False, srt_only=False, filtered=()):
        snapshot = uuid4().hex
        self.meta = {
            "taskId": uuid4().hex, "snapshotId": snapshot, "host": "launcher",
            "trigger": trigger, "source": "internal", "policy": "atomic" if translation else "partial",
        }
        self.sources = {f"c{i:04d}": row for i, row in enumerate(segments, 1)}
        self.filtered = frozenset(filtered)
        self.refs = {key: {"track_id": snapshot, "segment_id": key}
                     for key in self.sources if key not in self.filtered}
        self.task = create_ai_task({**self.meta, "targets": list(self.refs.values())})
        self.srt_only = srt_only
        self.plan = None
        self.locked = {}

    def review_groups(self, groups, protected, preserved, *, pending_review=False):
        actions, reasons = {}, {}
        counts = Counter(key for keys, _ in groups for key in keys)
        translation = self.meta["policy"] == "atomic"
        if translation and (
            preserved != self.filtered or counts.keys() != self.refs.keys()
            or any(len(keys) != 1 for keys, _ in groups) or any(n != 1 for n in counts.values())
        ):
            raise ValueError("翻译任务未逐条覆盖快照目标，未写出结果。")
        for keys, text in groups:
            for key in keys:
                if key in protected:
                    reasons[key] = "protected"
                elif len(keys) > 1 or counts[key] > 1:
                    actions[key] = "resegment"
                else:
                    original = self.sources[key]["text"]
                    if translation:
                        unchanged = text.strip() == original.strip()
                    elif self.srt_only:
                        unchanged = srt_cue_text(text) == srt_cue_text(original)
                    else:
                        unchanged = text == original
                    if unchanged:
                        reasons[key] = "unchanged"
                    else:
                        actions[key] = "translate" if translation else "replace_text"
        reasons.update({key: "not_processed" for key in preserved})
        if pending_review:
            self.locked = {key: reason for key, reason in reasons.items() if reason != "unchanged"}
        else:
            self.authorize(actions, reasons)

    def authorize_reviewed(self, decisions, segments):
        """Use source order even when review kept or edited a split/merge."""
        actions, reasons = {}, {}
        by_id = {cue["id"]: cue for cue in segments}
        for key, (action, reason) in zip(self.sources, decisions, strict=True):
            if bool(action) == bool(reason) or (action and key in self.locked):
                raise ValueError("核验结果与保护范围不一致，未写出结果。")
            source = self.sources[key]
            if action == "translate" or (action == "replace_text" and self.srt_only):
                project_text = str.strip if action == "translate" else srt_cue_text
                target = by_id[source["id"]]
                if project_text(source["text"]) == project_text(target["text"]):
                    action = translation_style_change(source, target) if action == "translate" else ""
                    if not action:
                        reasons[key] = "unchanged"
                        continue
            if action:
                actions[key] = action
            else:
                reasons[key] = self.locked.get(key, reason)
        self.authorize(actions, reasons)

    def authorize(self, actions, reasons):
        """Require exact coverage by independent host decisions before any write."""
        if actions.keys() & reasons.keys() or actions.keys() | reasons.keys() != self.sources.keys():
            raise ValueError("AI 处理范围与原字幕不一致，未写出结果。")
        if self.srt_only:
            actions, reasons = actions.copy(), reasons.copy()
            for key, row in self.sources.items():
                if row.get("disabled") and key in actions:
                    actions.pop(key)
                    reasons[key] = "not_exported"
        # Translation has already passed strict one-to-one coverage checks.
        # Preserved and identical rows are not writes in the atomic change set.
        atomic = self.meta["policy"] == "atomic"
        task = self.task
        keys = [key for key in self.refs if not atomic or key not in reasons]
        if atomic and len(keys) != len(self.refs):
            task = {**task, "targets": [ref for ref in task["targets"] if ref["segment_id"] not in reasons]}
        candidates = [
            {"id": key, "target": self.refs[key], "action": actions.get(key, "replace_text"),
             "reason": reasons.get(key, "")}
            for key in keys
        ]
        plan = plan_ai_task(task, candidates)
        if set(plan["acceptedIds"]) != actions.keys():
            raise ValueError("AI 任务未核准全部待写入的变更，未写出结果。")
        self.plan = plan
        self.writes = list(actions)
        self.resegmented = {key for key, action in actions.items() if action == "resegment"}
        # Filtered rows had no model target but still occupy their original receipt slot.
        self.retained = reasons if atomic else {key: reasons[key] for key in self.filtered}

    def committed(self):
        """Called only after the host's artifact writer returns successfully."""
        batch = finish_ai_task(uuid4().hex, self.plan, self.writes)
        rows = {row["id"]: row for row in batch["results"]}
        for key, reason in self.retained.items():
            rows[key] = {"id": key, "status": "skipped", "reason": reason}
        # Keep event payloads bounded even on very long tracks.
        batch["results"] = [rows[key] for key in islice(self.sources, 100)]
        return {**self.meta, **batch, "total": len(rows), "appliedCount": len(self.writes),
                "skippedCount": len(rows) - len(self.writes), "truncated": len(rows) > 100}
