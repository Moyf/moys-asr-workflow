"""Opt-in local review checkpoints. Rebuild candidates through the normal validators."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from threading import Lock

from maw import ai_batches
from maw.file_mutex import file_mutex
from maw.postprocess_llm import LlmClientError
from maw.review_terms import _directory, _Error, _publish_json, _read_bytes

_LIMIT = 8 * 1024 * 1024
_LOCK = Lock()


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     allow_nan=False).encode("utf-8")).hexdigest()


def draft_view(view):
    """Keep every option in the view digest, replacing only per-session tokens."""
    groups = []
    for group in view["groups"]:
        if group.get("alternatives"):
            group = {**group, "alternatives": [
                {**option, "id": str(index)} for index, option in enumerate(group["alternatives"])]}
        groups.append(group)
    return {**view, "groups": groups}


def _rebind_state(state, source, target):
    """Translate a validated choice between a live view and its exact draft copy."""
    if not _valid_state(source, state):
        raise ValueError
    aliases = {(group["id"], option["id"]): other["alternatives"][index]["id"]
               for group, other in zip(source["groups"], target["groups"], strict=True)
               for index, option in enumerate(group.get("alternatives", []))}
    changes = []
    for item in state["changes"]:
        if "alternativeId" in item:
            item = {**item, "alternativeId": aliases[item["id"], item["alternativeId"]]}
        changes.append(item)
    return {**state, "changes": changes}


def _valid_state(view, state):
    """Draft edits may be unfinished; final submission still requires _valid_answer."""
    if not isinstance(state, dict) or set(state) != {"focus", "changes"}:
        return False
    groups = {g["id"]: g for g in view["groups"]}
    if not isinstance(state["focus"], str) or state["focus"] not in groups or not isinstance(state["changes"], list):
        return False
    for item in state["changes"]:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            return False
        group = groups.pop(item["id"], None)
        if not group or group.get("locked"):
            return False
        choice = item.get("choice")
        if choice not in ("accept", "keep", "edit", "alternative", "pending"):
            return False
        if view["operation"] == "ai_cleanup" and choice not in ("accept", "keep"):
            return False
        keys = {"id", "choice"}
        ref = group["suggested"]
        if choice == "alternative" or "alternativeId" in item:
            if choice not in ("edit", "alternative"):
                return False
            ref = next((a["rows"] for a in group.get("alternatives", []) if a["id"] == item.get("alternativeId")), None)
            if not ref:
                return False
            keys.add("alternativeId")
        if choice == "edit":
            from maw.launcher_review import _valid_styles
            keys.add("rows")
            rows = item.get("rows")
            if not ref or not isinstance(rows, list) or len(rows) != len(ref):
                return False
            for row in rows:
                if (not isinstance(row, dict) or set(row) != {"text", "bold", "colors"}
                        or not isinstance(row["text"], str) or not _valid_styles(row)):
                    return False
        if set(item) != keys:
            return False
    return True


class ReviewDraft:
    def __init__(self, root: Path, identity):
        self.path = root / "review-drafts" / (_digest(identity) + ".json")
        self.revision = None
        self.saved = None
        self.replay = False
        self.incompatible = False
        self.calls = []
        self._batches = {}
        self.cursor = 0
        self.view_key = None

    def _store(self, action, document=None):
        path = self.path
        if not path.is_absolute() or ".." in path.parts:
            raise ValueError
        try:
            with _LOCK, _directory(path.parent, create=action == "save") as directory:
                if directory is None:
                    if action != "load":
                        raise ValueError
                    return
                fd, identity = directory
                with file_mutex(path.parent / ".draft.lock", timeout=2, directory_fd=fd, secure=True):
                    raw, version = _read_bytes(path, fd, _LIMIT)
                    revision = hashlib.sha256(raw).digest() if raw is not None else None
                    if action == "load":
                        self.revision = revision
                        if raw is not None:
                            saved = json.loads(raw)
                            if (not isinstance(saved, dict) or saved.get("schema") != 1
                                    or saved.get("key") != path.stem or not isinstance(saved.get("calls"), list)):
                                raise ValueError
                            self.saved = saved
                        return
                    if self.revision != revision:
                        raise ValueError
                    if action == "delete":
                        if raw is not None:
                            os.unlink(path if fd is None else path.name, dir_fd=fd)
                        self.revision = self.saved = None
                        return
                    encoded = (json.dumps(document, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
                    if len(encoded) > _LIMIT:
                        raise ValueError
                    _publish_json(path, fd, identity, version, document)
                    self.revision = hashlib.sha256(encoded).digest()
                    self.saved = document
        except (_Error, OSError, TimeoutError, RecursionError, TypeError, ValueError):
            raise ValueError("无法读写本机核验草稿，请检查文件或其他窗口。") from None

    def load(self):
        self._store("load")
        return self.saved is not None

    def resume(self):
        if not self.saved:
            raise ValueError("找不到匹配的处理记录，未请求模型。")
        self.replay = True
        self.calls = self.saved["calls"]

    def _mismatch(self):
        # Stop even a partially replayed combo, before showing or writing a different result.
        self.incompatible = True
        raise RuntimeError("无法重建原核验内容，未请求模型。")

    def complete(self, prompt, cues, send, *, previous=None):
        """Replay only parsed subtitle data, never HTTP headers, credentials or prompts."""
        key = _digest([prompt, cues])
        if self.replay:
            if self.cursor >= len(self.calls):
                self._mismatch()
            entry = self.calls[self.cursor]
            self.cursor += 1
            if not isinstance(entry, dict):
                self._mismatch()
            if entry.get("key") != key and (previous is None or entry.get("key") != _digest(previous)):
                self._mismatch()
            if type(entry.get("status")) is int:
                category = entry.get("category")
                if category not in ("network", "provider_response", "protocol"):
                    category = "client"
                raise LlmClientError("恢复时保留上次失败的批次。", category=category, status_code=entry["status"] or None)
            if not isinstance(entry.get("result"), dict):
                raise ValueError("无法读取本机草稿。")
            return entry["result"]
        # A retry replaces only this batch. Keep recursive repair calls in their
        # original order so a later serial replay matches the saved inputs.
        calls = self.calls
        number = ai_batches.batch_number.get()
        if number:
            attempt = ai_batches.attempt_id.get()
            if number not in self._batches or self._batches[number][0] is not attempt:
                self._batches[number] = (attempt, [])
            calls = self._batches[number][1]
        try:
            result = send()
        except LlmClientError as error:
            calls.append({"key": key, "status": error.status_code or 0, "category": error.category})
            raise
        except ValueError:
            calls.append({"key": key, "status": 0})
            raise
        calls.append({"key": key, "result": {k: result[k] for k in
                           ("atoms", "bold", "end_ids", "groups", "annotations", "draft") if k in result}})
        return result

    def attach(self, view):
        for index in sorted(self._batches):
            self.calls.extend(self._batches[index][1])
        self._batches.clear()
        self.view_key = _digest(draft_view(view))
        if self.replay and (self.cursor != len(self.calls) or self.saved.get("view") != self.view_key):
            self._mismatch()

    def update(self, view, payload):
        action = payload.get("action")
        if set(payload) != ({"reviewId", "action", "state"} if action == "save" else {"reviewId", "action"}):
            raise ValueError
        if action == "load":
            state = self.saved.get("state") if self.saved and self.saved.get("view") == self.view_key else None
            if state is not None:
                state = _rebind_state(state, draft_view(view), view)
            return {"ok": True, "state": state}
        if action == "delete":
            self.discard()
        elif action == "save":
            state = _rebind_state(payload["state"], view, draft_view(view))
            self._store("save", {"schema": 1, "key": self.path.stem, "view": self.view_key,
                                 "state": state, "calls": self.calls})
        else:
            raise ValueError
        return {"ok": True}

    def discard(self):
        if self.saved is not None:
            self._store("delete")
