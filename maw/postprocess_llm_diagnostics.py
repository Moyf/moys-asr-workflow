"""Capture model diagnostics, with privacy-preserving proofreading traces."""

from __future__ import annotations

import copy
import hashlib
import json
import uuid
from contextvars import ContextVar
from pathlib import Path
from threading import local

from maw.local_log import redact_sensitive_text
from maw.postprocess_io import _atomic_write, _available_output


_active_call: ContextVar[dict | None] = ContextVar("llm_diagnostic_call", default=None)


def record_raw_response(prompt: str, content: str) -> None:
    call = _active_call.get()
    if call is not None:
        if "_snapshot" in call:
            try:
                parsed = json.loads(content)
            except (ValueError, TypeError):
                call.setdefault("rawResponses", []).append({"state": "unparseable", "length": len(content)})
            else:
                call.setdefault("rawResponses", []).append({"state": "parsed", "structure": call["_snapshot"](parsed)})
        else:
            call.setdefault("rawResponses", []).append({"prompt": prompt, "content": content})


class LlmFailureTrace:
    def __init__(self, complete, base: Path | None, directory: Path | None, operation: str):
        self.complete = complete
        self.base = base
        self.directory = directory
        self.operation = operation
        self.calls: list[dict] = []
        self._tokens: dict[str, str] = {}
        self._local = local()
        self.metadata = {"provider": "", "model": "", "reasoning_mode": "", "secret": ""}

    def _snapshot(self, value, allowed):
        if not isinstance(value, dict) or not isinstance(value.get("groups"), list):
            return {"state": "invalid_groups"}
        groups = []
        for group in value["groups"]:
            if not isinstance(group, dict):
                groups.append({"state": "invalid_group"})
                continue
            ids = group.get("source_ids", [group.get("id")])
            ids = ids if isinstance(ids, list) else []
            safe_ids = [item if isinstance(item, str) and item in allowed else "[redacted]" for item in ids]
            text = group.get("text")
            if isinstance(text, str):
                self._tokens.setdefault(text, uuid.uuid4().hex)
                text_shape = {"token": self._tokens[text], "length": len(text), "empty": not text.strip()}
            else:
                text_shape = {"state": "missing_or_invalid"}
            groups.append({"source_ids": safe_ids, "text": text_shape})
        return {"groups": groups}

    def __call__(self, prompt, rows):
        if self.operation == "proofread":
            allowed = {str(row["id"]) for row in rows if isinstance(row.get("id"), str)}
            call = {"inputIds": [row["id"] for row in rows if row.get("id") in allowed],
                    "promptSha256": hashlib.sha256(prompt.encode("utf-8")).hexdigest(),
                    "_snapshot": lambda value: self._snapshot(value, allowed)}
            call["inputSnapshot"] = call["_snapshot"]({"groups": [
                {"source_ids": [row["id"]], "text": row.get("text")} for row in rows if row.get("id") in allowed
            ]})
        else:
            call = {"prompt": prompt, "input": copy.deepcopy(rows)}
        self._local.call = call
        self.calls.append(call)
        token = _active_call.set(call)
        try:
            response = self.complete(prompt, rows)
            if self.operation == "proofread":
                call["adapterResponse"] = call["_snapshot"](response)
            else:
                call["response"] = copy.deepcopy(response)
            return response
        except Exception as error:
            call["error"] = "completion_failed" if self.operation == "proofread" else str(error)
            raise
        finally:
            _active_call.reset(token)

    def record_cleaned(self, response, missing, signals):
        if self.operation == "proofread" and self.calls:
            call = self._local.call
            call["cleanedResponse"] = call["_snapshot"](response)
            allowed = set(call["inputIds"])
            call["missingIds"] = [item for item in sorted(missing) if item in allowed]
            call["signals"] = sorted(signals)

    def failure(self, error: BaseException) -> str:
        if self.base is None or not self.calls:
            return ""
        if self.operation == "proofread":
            if self.directory is None or getattr(error, "category", "") == "cancelled":
                return ""
            try:
                path = self.success(**self.metadata)
            except (OSError, ValueError, UnicodeError):
                return "校对诊断记录保存失败。"
            return f"校对脱敏诊断记录：{path}" if path else ""
        try:
            path = _available_output(self.base, "ai-failure-record", ".md", output_directory=self.directory)
            payload = {"operation": self.operation, "error": str(error), "calls": self.calls}
            body = json.dumps(payload, ensure_ascii=False, indent=2, default=str).replace("`", "\\u0060")
            _atomic_write(path, redact_sensitive_text(
                "# AI 处理失败记录\n\n本次结果未应用。包含字幕、提示词和模型回复，分享前请检查。\n\n```json\n" + body + "\n```\n"
            ))
        except (OSError, ValueError, UnicodeError) as write_error:
            return f"AI 失败记录保存失败：{redact_sensitive_text(write_error)}"
        return f"AI 失败记录：{path}"

    def success(self, *, provider: str, model: str, reasoning_mode: str, secret: str = "") -> Path | None:
        """Persist a privacy-preserving structural transcript, never free text.

        Free text is replaced with per-run random tokens. The snapshots cannot
        reconstruct wording or a full HTTP response.
        """
        if self.base is None or not self.calls:
            return None
        calls = [{key: value for key, value in call.items() if not key.startswith("_")} for call in self.calls]
        def safe_label(value):
            sanitized = value.replace(secret, "[redacted]") if secret else value
            return redact_sensitive_text(sanitized)[:120]
        payload = {"schema": "maw.proofread-diagnostic.v1", "provider": safe_label(provider),
                   "model": safe_label(model), "promptVersion": "proofread-groups-v1",
                   "parameters": {"reasoningMode": safe_label(reasoning_mode)}, "calls": calls}
        path = _available_output(self.base, "proofread-diagnostic", ".json", output_directory=self.directory)
        _atomic_write(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
        return path
