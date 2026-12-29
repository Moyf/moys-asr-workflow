"""Local, opt-in text suggestions. No task status, prompts, grants or project data."""

from __future__ import annotations

import json
import os
import secrets
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path

from maw.editor_recovery_drafts import DraftConflict, RecoveryDrafts

_KINDS = {"ai-instruct", "ai-proofread", "ai-terms", "ai-bold", "ai-emoji", "ai-translate"}


def _identifier(value) -> bool:
    return isinstance(value, str) and 0 < len(value) <= 256 and value.isprintable()


def _validate(draft: dict) -> dict:
    if (not isinstance(draft, dict) or set(draft) != {
        "kind", "track", "extension", "validatePreset", "language", "rows",
    } or not isinstance(draft["kind"], str) or draft["kind"] not in _KINDS
            or not _identifier(draft["track"])
            or (draft["extension"] is not None and not _identifier(draft["extension"]))
            or type(draft["validatePreset"]) is not bool or draft["language"] not in ("en", "zh", None)
            or not isinstance(draft["rows"], list) or not 0 < len(draft["rows"]) <= 2000):
        raise ValueError("无效的建议草稿")
    seen = set()
    for row in draft["rows"]:
        if (not isinstance(row, dict) or set(row) != {"id", "after", "checked", "original"}
                or not _identifier(row["id"]) or row["id"] in seen or type(row["checked"]) is not bool
                or not isinstance(row["after"], str) or len(row["after"]) > 8000
                or not isinstance(row["original"], str) or len(row["original"]) != 64
                or set(row["original"]) - set("abcdef0123456789")):
            raise ValueError("无效的建议内容")
        seen.add(row["id"])
    if len(json.dumps(draft, ensure_ascii=False).encode()) > 4 * 1024 * 1024:
        raise ValueError("建议草稿过大")
    return draft


class SuggestionDrafts(RecoveryDrafts):
    """One versioned draft per bound file and source. The host supplies the key."""

    def exchange(self, project: Path, media: Path | None, audio_track: int, source_revision,
                 action: str, request: dict) -> dict:
        identity = [os.path.normcase(project), os.path.normcase(media) if media else "", audio_track, source_revision]
        key = sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()[:32]
        name = self._filename(key)
        if action == "ai-read" and not request:
            if not self.root.exists():
                return {"draft": None, "stamp": None}
        elif action == "ai-save" and request.keys() == {"draft", "stamp"}:
            _validate(request["draft"])
        elif action != "ai-delete" or request.keys() != {"stamp"}:
            raise ValueError("无效的建议草稿操作")
        with self._locked() as fd:
            try:
                previous = self._read(name, fd)
            except FileNotFoundError:
                previous = None
            stamp = previous["owner"] if previous else None
            if action == "ai-read":
                return {"draft": _validate(previous["draft"]) if previous else None, "stamp": stamp}
            if stamp != request["stamp"]:
                raise DraftConflict("另一窗口已更改建议草稿")
            if action == "ai-delete":
                if previous:
                    os.unlink(self._entry(name, fd), dir_fd=fd)
                return {"stamp": None}
            nonce = secrets.token_hex(16)
            payload = {"version": 1, "name": "ai", "owner": nonce, "updatedAt": datetime.now(UTC).isoformat(),
                       "revision": previous["revision"] + 1 if previous else 1, "draft": request["draft"]}
            self._publish(name, payload, fd, exclusive=previous is None)
            return {"stamp": nonce}
