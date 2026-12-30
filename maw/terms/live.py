"""按任务、按需提供预览。原始模型流和缩略图不写入任务历史或日志。"""

from __future__ import annotations

import json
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
        self._active: dict[int, BatchStream] = {}
        self._verified: dict[str, None] = {}
        self._completed = 0
        self._failed = 0
        self._reduced = 0

    def throttled(self, index: int, limit: int) -> None:
        with self._lock:
            self._active.pop(index, None)
            self._reduced = limit

    def begin(self, index: int) -> BatchStream:
        with self._lock:
            stream = self._active[index] = BatchStream()
            return stream

    def finish(self, index, parsed, proposed) -> None:
        with self._lock:
            self._active.pop(index, None)
            self._completed += 1
            for word, decision in parsed.items():
                if decision["verdict"] == "keep":
                    self._verified[word] = None
            for item in proposed:
                self._verified[item["word"]] = None

    def failed(self, index: int) -> None:
        with self._lock:
            self._active.pop(index, None)
            self._failed += 1

    def scanning(self, stage: Path | None) -> None:
        with self._lock:
            self._request = stage / ".preview-request" if stage else None
            self._frame = None

    def frame(self, t_ms: int, jpeg: str) -> None:
        with self._lock:
            if self._request and len(jpeg) <= 512_000:
                self._frame = (t_ms, jpeg)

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
            if self._active:
                streams = [data for stream in self._active.values() if (data := stream.read())]
                if streams:
                    return {**streams[0], "streams": streams, "completed": self._completed, "failed": self._failed,
                            "reduced": self._reduced,
                            "verified": list(self._verified)[-100:], "verifiedCount": len(self._verified)}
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


class BatchStream:
    """每个在途请求独立计时、超时检测和过滤推理内容。"""

    def __init__(self):
        self._lock = Lock()
        self._batch = None

    def batch(self, index: int, total: int, attempt: int, rows=()) -> None:
        with self._lock:
            self._rows = {r["id"]: r for r in rows if "id" in r}
            self._batch = {"batch": index, "batches": total, "attempt": attempt}
            self._reset_text()
            self._receiving = False
            self._started = self._last = time.monotonic()

    def _reset_text(self) -> None:
        self._chunks = 0
        self._text = self._pending = ""
        self._thinking = False
        self._prefix = ""

    def _append(self, chunk: str) -> None:
        self._text = (self._text + chunk)[-4096:]
        self._prefix = (self._prefix + chunk)[:32768]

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
                    self._append(chunk)
                return
            if not self._thinking:
                self._append(chunk[:pos])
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

    def read(self) -> dict:
        with self._lock:
            if not self._batch:
                return {}
            now = time.monotonic()
            result = {**self._batch, "chunks": self._chunks, "text": self._text, "receiving": self._receiving,
                      "elapsed": int(now - self._started), "idle": int(now - self._last)}
            prefix, rows = self._prefix, self._rows
        result["preview"] = _preview_words(prefix, rows)
        return result


def _preview_words(text: str, rows: dict) -> list[str]:
    """仅读取已闭合的数组元素。预览不写入断点，最终结果仍由完整协议校验。"""
    decoder = json.JSONDecoder()
    words = []
    text = text.strip().removeprefix("```json").lstrip()
    if not text.startswith("{"):
        return []
    rest = text[1:].lstrip()
    try:
        while rest.startswith('"'):
            field, end = decoder.raw_decode(rest)
            rest = rest[end:].lstrip()
            if not rest.startswith(":") or not rest[1:].lstrip().startswith("["):
                break
            rest = rest[1:].lstrip()[1:].lstrip()
            while rest and not rest.startswith("]"):
                item, end = decoder.raw_decode(rest)
                if isinstance(item, dict) and type(item.get("id")) is int and (row := rows.get(item["id"])):
                    if field == "keep":
                        words.append(row["word"])
                    elif field == "additions" and isinstance(item.get("word"), str):
                        word = item["word"].strip()
                        if len(word) >= 2 and any(word in source and len(word) < len(source)
                                                  for source in [row["word"], *row["contexts"]]):
                            words.append(word)
                rest = rest[end:].lstrip().removeprefix(",").lstrip()
            rest = rest[1:].lstrip().removeprefix(",").lstrip()
    except (ValueError, RecursionError):
        pass  # 最后一个元素可能尚未传完。
    return list(dict.fromkeys(words))[:120]
