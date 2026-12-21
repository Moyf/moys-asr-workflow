"""Keep model evidence in memory; persist it only when the task fails."""

from __future__ import annotations

import copy
import hashlib
import json
import re
from contextvars import ContextVar
from pathlib import Path

from maw.local_log import redact_sensitive_text
from maw.postprocess_io import _atomic_write, _available_output


_active_call: ContextVar[dict | None] = ContextVar("llm_diagnostic_call", default=None)


def record_raw_response(prompt: str, content: str) -> None:
    call = _active_call.get()
    if call is not None:
        call.setdefault("rawResponses", []).append({"prompt": prompt, "content": content})


class LlmFailureTrace:
    def __init__(self, complete, base: Path | None, directory: Path | None, operation: str):
        self.complete = complete
        self.base = base
        self.directory = directory
        self.operation = operation
        self.calls: list[dict] = []

    def __call__(self, prompt, rows):
        call = {"prompt": prompt, "input": copy.deepcopy(rows)}
        self.calls.append(call)
        token = _active_call.set(call)
        try:
            response = self.complete(prompt, rows)
            call["response"] = copy.deepcopy(response)
            return response
        except Exception as error:
            call["error"] = str(error)
            raise
        finally:
            _active_call.reset(token)

    def failure(self, error: BaseException) -> str:
        if self.base is None or not self.calls:
            return ""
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

    def success(self, *, provider: str, model: str, reasoning_mode: str) -> Path | None:
        """Persist a privacy-preserving structural transcript, never free text.

        Raw content is hashed, while its parsed source-ID structure is retained.
        This protects arbitrary personal data, but cannot reconstruct wording.
        """
        if self.base is None or not self.calls:
            return None
        def digest(value: str) -> str:
            return hashlib.sha256(value.encode("utf-8")).hexdigest()

        def shape(value):
            if isinstance(value, list):
                return [shape(item) for item in value]
            if isinstance(value, dict):
                result = {}
                for key in ("groups", "source_ids", "id", "text", "annotations"):
                    if key in value:
                        result[key] = shape(value[key])
                return result
            if isinstance(value, str):
                if re.fullmatch(r"c\d{4,}", value):
                    return value
                return {"sha256": digest(value), "length": len(value)}
            return None

        calls = []
        for call in self.calls:
            raw = []
            for item in call.get("rawResponses", []):
                content = item["content"]
                try:
                    parsed = json.loads(content)
                except (ValueError, TypeError):
                    parsed = None
                raw.append({"contentSha256": digest(content), "contentLength": len(content), "structure": shape(parsed)})
            calls.append({"promptSha256": digest(call["prompt"]), "input": shape(call["input"]),
                          "rawResponses": raw, "parsedResponse": shape(call.get("response"))})
        safe_label = lambda value: redact_sensitive_text(value)[:120]
        payload = {"schema": "maw.proofread-diagnostic.v1", "provider": safe_label(provider),
                   "model": safe_label(model), "promptVersion": "proofread-groups-v1",
                   "parameters": {"temperature": 0.1, "reasoningMode": safe_label(reasoning_mode)}, "calls": calls}
        path = _available_output(self.base, "proofread-diagnostic", ".json", output_directory=self.directory)
        _atomic_write(path, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
        return path
