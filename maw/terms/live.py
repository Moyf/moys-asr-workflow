"""按任务、按需提供预览。原始模型流和缩略图不写入任务历史或日志。"""

from __future__ import annotations

import time
from pathlib import Path
from threading import Lock


class TermLive:
    def __init__(self, operation_id: str):
        self.operation_id = operation_id
        self._lock = Lock()
        self._request: Path | None = None
        self._frame: tuple[int, str] | None = None
        self._next_frame = 0.0
        self._batch = None
        self._reset_text()
        self._started = self._last = 0.0
        self._receiving = False

    def scanning(self, stage: Path | None) -> None:
        with self._lock:
            self._request = stage / ".preview-request" if stage else None
            self._frame = None

    def frame(self, t_ms: int, jpeg: str) -> None:
        with self._lock:
            if self._request and len(jpeg) <= 512_000:
                self._frame = (t_ms, jpeg)

    def batch(self, index: int, total: int, attempt: int) -> None:
        with self._lock:
            self._batch = {"batch": index, "batches": total, "attempt": attempt}
            self._reset_text()
            self._receiving = False
            self._started = self._last = time.monotonic()

    def _reset_text(self) -> None:
        self._chunks = 0
        self._text = self._pending = ""
        self._thinking = False

    def _append_content(self, text: str) -> None:
        # 兼容把推理标签混进正文的代理，处理跨 chunk 的标签，先过滤再限制长度。
        chunk = self._pending + text
        self._pending = ""
        while chunk:
            tag = "</think>" if self._thinking else "<think>"
            pos = chunk.lower().find(tag)
            if pos < 0:
                tail = chunk.rfind("<")
                if tail >= 0 and tag.startswith(chunk[tail:].lower()):
                    self._pending = chunk[tail:]
                    chunk = chunk[:tail]
                if not self._thinking:
                    self._text = (self._text + chunk)[-4096:]
                return
            if not self._thinking:
                self._text = (self._text + chunk[:pos])[-4096:]
            self._thinking = not self._thinking
            chunk = chunk[pos + len(tag):]

    def stalled(self) -> bool:
        with self._lock:
            return self._batch is not None and time.monotonic() - self._last >= 180

    def delta(self, kind: str, text: str) -> None:
        with self._lock:
            self._last = time.monotonic()
            self._receiving = kind != "reset"
            if text:
                self._chunks += 1
            if kind == "reset":
                self._reset_text()
            elif kind == "content":
                self._append_content(text)

    def read(self, visible: bool = True) -> dict:
        with self._lock:
            now = time.monotonic()
            if not visible:
                if self._request:
                    try:
                        self._request.unlink(missing_ok=True)
                    except OSError:
                        pass
                self._frame = None
                return {}
            if self._batch:
                return {**self._batch, "chunks": self._chunks, "text": self._text, "receiving": self._receiving,
                        "elapsed": int(now - self._started), "idle": int(now - self._last)}
            if self._request and now >= self._next_frame:
                self._next_frame = now + 1
                try:
                    self._request.touch(exist_ok=False)
                except OSError:
                    pass
                frame, self._frame = self._frame, None
                if frame:
                    return {"tMs": frame[0], "image": "data:image/jpeg;base64," + frame[1]}
            return {}
