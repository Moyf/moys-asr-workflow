"""One-shot, in-memory handoff between Launcher workers and their own window."""

from __future__ import annotations

import hashlib
import re
import secrets
from collections.abc import Callable, Mapping
from copy import deepcopy
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event, Lock
from time import monotonic

from maw.inline_bold import checked_ranges
from maw.inline_color import checked_color_ranges
from maw.postprocess_io import SourceChangedError, source_digest, verify_source
from maw.postprocess_resegment import char_count, normalize_max_chars

Review = Callable[[dict], dict]
OPERATIONS = frozenset({"proofread", "resegment", "combo", "translate_zh", "translate_en", "custom", "ai_cleanup"})
_POLL_TIMEOUT = 120.0  # While the dialog is open the client continues to poll.
_MAX_PENDING = 8


class ReviewInputs:
    """Retain the original pair and every accepted input, never rebase a changed file."""

    def __init__(self) -> None:
        self._digests: dict[Path, str] = {}

    def bind(self, path: Path, expected: str | None = None) -> str:
        try:
            digest = source_digest(path)
        except OSError as error:
            raise SourceChangedError("核验依赖的字幕文件已不可读取。") from error
        if (expected is not None and digest != expected) or self._digests.setdefault(path, digest) != digest:
            raise SourceChangedError("核验依赖的字幕文件已发生变化，已停止处理。")
        return digest

    def verify(self) -> None:
        for path, digest in self._digests.items():
            verify_source(path, digest)

    def fingerprint(self) -> str:
        return hashlib.sha256(repr([(str(p.resolve()), d) for p, d in self._digests.items()]).encode()).hexdigest()


class ReviewGate:
    """Require one decision per engine call, before the existing commit fence."""

    def __init__(self, review: Review, cancel: Event, operation: str, *, combo_resegment: bool = False,
                 inputs: ReviewInputs | None = None) -> None:
        self.review = review
        self.cancel = cancel
        self.operation = operation
        self.inputs = inputs
        self.can_resegment = operation == "resegment" or (operation == "combo" and combo_resegment)
        self.approved = False
        self.called = False

    def __call__(self, view: dict) -> dict:
        if self.called or view.get("operation") != self.operation:
            raise ValueError("核验请求与当前步骤不匹配。")
        if not self.can_resegment and any(group.get("alternatives") for group in view["groups"]):
            raise ValueError("当前步骤不支持断句备选。")
        self.called = True
        if self.inputs is not None:
            self.inputs.verify()
        if self.inputs is not None:
            view = {**view, "_inputFingerprint": self.inputs.fingerprint()}
        answer = self.review(view) if not self.cancel.is_set() else {"action": "cancel"}
        if self.cancel.is_set() or answer.get("action") == "cancel":
            self.cancel.set()
            return {"action": "cancel"}
        if answer.get("action") != "apply" and not (
            answer.get("action") == "markers" and not self.operation.startswith("translate_")
        ):
            raise ValueError("核验未确认。")
        self.approved = True
        return answer

    def begin_commit(self) -> bool:
        if self.cancel.is_set():
            return False
        if not self.approved:
            raise ValueError("人工核验未完成，已停止写入。")
        if self.inputs is not None:
            self.inputs.verify()
        return True


def _valid_styles(row: dict) -> bool:
    text = row.get("text")
    for name, check in (("bold", checked_ranges), ("colors", checked_color_ranges)):
        spans = row.get(name, [])
        if (not isinstance(spans, list) or not all(isinstance(span, list) for span in spans)
                or check(text, spans) is None):
            return False
    return True


def _alternatives(group: dict, operation: str) -> list:
    options = group["alternatives"]
    if not isinstance(options, list) or (options and (
        group.get("locked") is not False or operation not in ("resegment", "combo")
        or type(group.get("start")) is not int or type(group.get("end")) is not int
    )):
        raise ValueError("当前分组不支持断句备选。")
    seen = set()
    for option in options:
        if (not isinstance(option, dict) or set(option) != {"id", "type", "rows", "reason"}
                or not isinstance(option["id"], str) or not option["id"].strip() or option["id"] in seen
                or option["type"] not in ("split", "join", "shift") or not isinstance(option["reason"], str)
                or not isinstance(option["rows"], list) or not option["rows"]):
            raise ValueError("断句备选无效。")
        seen.add(option["id"])
        previous = group["start"]
        for row in option["rows"]:
            if (not isinstance(row, dict) or set(row) - {"text", "start", "end", "bold", "colors"}
                    or type(row.get("start")) is not int or type(row.get("end")) is not int
                    or not previous <= row["start"] < row["end"] <= group["end"]
                    or not _valid_styles(row) or not row["text"].strip()):
                raise ValueError("断句备选字幕无效。")
            previous = row["end"]
    return options


def _public_view(view: dict) -> dict:
    """Project only display data. Never expose an engine object or a receipt."""
    operation = view["operation"]
    if operation not in OPERATIONS:
        raise ValueError("不支持该核验操作。")
    groups = []
    seen = set()
    for group in view["groups"]:
        key = group["id"]
        if not isinstance(key, str) or not key or key in seen:
            raise ValueError("核验分组无效。")
        seen.add(key)
        item: dict = {"id": key}
        for name, kind in (("speaker", str), ("start", int), ("end", int), ("changed", bool), ("locked", bool)):
            if name in group:
                if type(group[name]) is not kind:
                    raise ValueError("核验字段无效。")
                item[name] = group[name]
        for name in ("notes", "kinds"):
            values = group.get(name, [])
            if not isinstance(values, list) or not all(isinstance(value, str) for value in values):
                raise ValueError("核验提示无效。")
            item[name] = values
        for name in ("source", "suggested"):
            rows = []
            for row in group[name]:
                if not _valid_styles(row) or any(type(row.get(k)) is not int for k in ("start", "end")):
                    raise ValueError("核验字幕无效。")
                rows.append({k: row[k] for k in ("text", "start", "end", "bold", "colors") if k in row})
            item[name] = rows
        if "alternatives" in group:
            item["alternatives"] = _alternatives(group, operation)
        groups.append(item)
    result = {"operation": operation, "groups": groups}
    if "maxChars" in view:
        if type(view["maxChars"]) is not int:
            raise ValueError("核验字数限制无效。")
        result["maxChars"] = normalize_max_chars(view["maxChars"])
    return deepcopy(result)


def _valid_selection(rows: list, maximum: int) -> bool:
    return bool(rows) and all(
        row["text"].strip() and (not maximum or char_count(row["text"]) <= maximum)
        for row in rows
    )


def _valid_answer(view: dict, answer: object) -> bool:
    if not isinstance(answer, dict):
        return False
    translation = view["operation"].startswith("translate_")
    if answer == {"action": "cancel"} or (not translation and answer == {"action": "markers"}):
        return True
    if view["operation"] == "ai_cleanup":
        # Validate before releasing the waiter. The engine repeats this check
        # against its own private groups before applying any cut.
        from maw.review_cleanup import _accepted

        try:
            _accepted(view["groups"], answer)
        except (ValueError, KeyError):
            return False
        return True
    if set(answer) != {"action", "decisions"} or answer["action"] != "apply" or not isinstance(answer["decisions"], list):
        return False
    remaining = {group["id"]: group for group in view["groups"]}
    maximum = view.get("maxChars", 0)
    for decision in answer["decisions"]:
        if not isinstance(decision, dict) or not isinstance(decision.get("id"), str):
            return False
        group = remaining.pop(decision["id"], None)
        choice = decision.get("choice")
        if group is None or choice not in ("keep", "accept", "edit", "alternative"):
            return False
        if group.get("locked"):
            if choice != ("accept" if translation else "keep") or set(decision) != {"id", "choice"}:
                return False
            if translation:
                # Pre-filtered rows (including blank cues) are immutable, not missing translations.
                source, proposed = group["source"], group["suggested"]
                if len(source) != 1 or len(proposed) != 1:
                    return False
                if any(source[0].get(k, []) != proposed[0].get(k, []) for k in ("text", "start", "end", "bold", "colors")):
                    return False
            continue
        if translation and choice == "keep":
            return False
        if choice in ("keep", "accept"):
            if set(decision) != {"id", "choice"}:
                return False
            if choice == "accept" and not _valid_selection(group["suggested"], maximum):
                return False
            continue
        reference = group["suggested"]
        fields = {"id", "choice"}
        if choice == "alternative" or "alternativeId" in decision:
            option = decision.get("alternativeId")
            if (view["operation"] not in ("resegment", "combo") or group.get("locked") is not False
                    or not isinstance(option, str)):
                return False
            reference = next((item["rows"] for item in group.get("alternatives", []) if item["id"] == option), None)
            if not reference:
                return False
            fields.add("alternativeId")
            if choice == "alternative":
                if set(decision) != fields or not _valid_selection(reference, maximum):
                    return False
                continue
        rows = decision.get("rows")
        if set(decision) != (fields | {"rows"}) or not isinstance(rows, list):
            return False
        if not rows or len(rows) != len(reference):
            return False
        # Validate on the same proposed text as the engine, before consuming
        # this token. Only the engine applies the edit to the private project.
        from maw.review_workbench import _edit

        try:
            for cue, row in zip(reference, rows, strict=True):
                _edit(cue, row, maximum, translation)
        except ValueError:
            return False
    return not translation or not remaining


@dataclass
class _Pending:
    view: dict
    cancel: Event
    ready: Event = field(default_factory=Event)
    answer: dict | None = None
    draft: object | None = None
    scope: str = ""
    managed_draft: bool = False


def _error(code: str, detail: str) -> dict:
    return {"ok": False, "code": code, "detail": detail}


class LauncherReview:
    def __init__(self) -> None:
        self._lock = Lock()
        self._pending: dict[str, _Pending] = {}
        self._last_poll = 0.0
        self.closed = Event()

    def close(self) -> None:
        with self._lock:
            self.closed.set()
            self._cancel_all()

    def _cancel_all(self) -> None:
        for pending in self._pending.values():
            pending.cancel.set()
            pending.ready.set()
        self._pending.clear()

    def _expire(self) -> None:
        if self._pending and monotonic() - self._last_poll >= _POLL_TIMEOUT:
            self._cancel_all()

    def wait(self, view: dict, *, cancel: Event, draft=None) -> dict:
        pending = _Pending(_public_view(view), cancel, draft=draft, scope=view.get("_inputFingerprint", ""),
                           managed_draft=draft is not None)
        if draft is not None:
            draft.attach(pending.view)
        token = secrets.token_urlsafe(24)
        with self._lock:
            if self.closed.is_set() or cancel.is_set() or len(self._pending) >= _MAX_PENDING:
                cancel.set()
                return {"action": "cancel"}
            if not self._pending:
                self._last_poll = monotonic()
            self._pending[token] = pending
        try:
            while not pending.ready.wait(0.2):
                if cancel.is_set():
                    break
                with self._lock:
                    self._expire()
            if cancel.is_set() or pending.answer is None:
                return {"action": "cancel"}
            return pending.answer
        finally:
            with self._lock:
                self._pending.pop(token, None)

    def poll(self, payload: Mapping[str, object]) -> dict:
        if not isinstance(payload, Mapping):
            return _error("invalid_review", "核验请求无效。")
        known = payload.get("knownReviewId")
        if payload and (set(payload) != {"knownReviewId"} or not isinstance(known, str)
                        or not re.fullmatch(r"[A-Za-z0-9_-]+", known)):
            return _error("invalid_review", "核验请求无效。")
        with self._lock:
            self._expire()
            if not self._pending:
                return {"ok": True, "pending": False}
            self._last_poll = monotonic()
            token, pending = next(iter(self._pending.items()))
            if pending.cancel.is_set():
                return {"ok": True, "pending": False}
            # Each token identifies one immutable snapshot. An empty request
            # always recovers the full view, even for the same open review.
            if known == token:
                return {"ok": True, "pending": True, "reviewId": token, "unchanged": True}
        return {"ok": True, "pending": True, "reviewId": token, "view": deepcopy(pending.view)}

    def draft(self, root, payload):
        from maw.review_drafts import ReviewDraft, draft_view
        with self._lock:
            self._expire()
            token = payload.get("reviewId")
            if not isinstance(token, str) or token != next(iter(self._pending), None):
                return _error("stale_review", "核验已结束。")
            pending = self._pending[token]
            if pending.cancel.is_set():
                return _error("stale_review", "核验已取消。")
            if pending.draft is None:
                draft = ReviewDraft(root, [pending.scope, draft_view(pending.view)])
                draft.load()
                draft.attach(pending.view)
                pending.draft = draft
            return pending.draft.update(pending.view, payload)

    def submit(self, payload: Mapping[str, object]) -> dict:
        stale = _error("stale_review", "核验已结束或已取消。")
        if not isinstance(payload, Mapping) or set(payload) != {"reviewId", "answer"}:
            return _error("invalid_review", "核验请求无效。")
        token = payload["reviewId"]
        with self._lock:
            self._expire()
            if not isinstance(token, str) or token != next(iter(self._pending), None):
                return stale
            pending = self._pending[token]
        answer = payload["answer"]
        if not _valid_answer(pending.view, answer):
            if pending.view["operation"] == "ai_cleanup":
                return _error("invalid_review_answer", "请检查口播剪辑选择，并再次确认要移除的内容。")
            detail = "请检查分组、样式和译文完整性，保留原换行和空行，移除手写格式标记。"
            if maximum := pending.view.get("maxChars"):
                detail += f"每句最多 {maximum} 个非空白字符，请缩短超长字幕后重试。"
            return _error("invalid_review_answer", detail)
        answer = deepcopy(answer)
        with self._lock:
            self._expire()
            if self._pending.get(token) is not pending or pending.cancel.is_set():
                return stale
            del self._pending[token]
            if answer["action"] == "cancel":
                pending.cancel.set()
            elif pending.draft is not None and not pending.managed_draft:
                try:
                    pending.draft.discard()
                except ValueError:
                    pass  # Never block an approved answer on a stale local cache.
            pending.answer = answer
            pending.ready.set()
        return {"ok": True}
