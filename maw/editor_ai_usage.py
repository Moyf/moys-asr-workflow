"""Local MAWE completion receipts. Never persist prompts, URLs, keys or project IDs."""
from __future__ import annotations

from contextlib import closing
from contextvars import ContextVar
from pathlib import Path
import re
import sqlite3
import time
from urllib.parse import urlparse

_active: ContextVar[tuple[Path, str] | None] = ContextVar("editor_usage", default=None)
_LIMIT = 500


class TrackUsage:
    def __init__(self, path: Path | None, kind: str) -> None:
        self.active = (path, kind) if path else None

    def __enter__(self) -> None:
        self.token = _active.set(self.active)

    def __exit__(self, *_exc) -> None:
        _active.reset(self.token)


def tracking() -> bool:
    return _active.get() is not None


def _count(value):
    return value if type(value) is int and 0 <= value <= 10**10 else None


def _estimate(settings, inputs, outputs, cached):
    """CNY at public rates (2026-12-28). Preserve the estimate at call time."""
    if inputs is None or outputs is None:
        return None, None
    host, model = urlparse(settings.base_url).hostname, settings.model.lower()
    # https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
    if host == "api.deepseek.com":
        if model in ("deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"):
            hit, miss, out = 0.02, 1, 4
        elif model == "deepseek-v4-pro":
            hit, miss, out = 0.15, 4.5, 13.5
        else:
            return None, None
        base = (cached * hit + (inputs - cached) * miss + outputs * out) / 1_000_000
        return base, base * 2  # Off-peak and peak, not a prediction of holidays.
    # https://help.aliyun.com/zh/model-studio/model-pricing
    if host == "dashscope.aliyuncs.com" and model in ("qwen-plus", "qwen-plus-latest"):
        if inputs > 1024 * 1024:
            return None, None
        rate, direct, thinking = ((0.8, 2, 8) if inputs <= 128 * 1024 else
                                  (2.4, 20, 24) if inputs <= 256 * 1024 else (4.8, 48, 64))
        return tuple((inputs * rate + outputs * out) / 1_000_000 for out in (direct, thinking))
    return None, None


def record_usage(settings, usage) -> None:
    active = _active.get()
    if not active:
        return
    path, kind = active
    data = usage if isinstance(usage, dict) else {}
    inputs = _count(data.get("prompt_tokens", data.get("input_tokens")))
    outputs = _count(data.get("completion_tokens", data.get("output_tokens")))
    total = _count(data.get("total_tokens"))
    if inputs is not None and outputs is not None:
        total = inputs + outputs
    details = data.get("prompt_tokens_details")
    cached = _count(data.get("prompt_cache_hit_tokens", details.get("cached_tokens") if isinstance(details, dict) else None))
    if cached is not None and (inputs is None or cached > inputs):
        cached = None
    model = settings.model if re.fullmatch(r"[\w.:+-]{1,120}", settings.model) else "custom"
    try:
        low, high = _estimate(settings, inputs, outputs, cached or 0)
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=1)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS calls (
                id INTEGER PRIMARY KEY, time INTEGER, kind TEXT, provider TEXT, model TEXT,
                input INTEGER, output INTEGER, cached INTEGER, total INTEGER, low REAL, high REAL)""")
            db.execute("INSERT INTO calls VALUES (NULL,?,?,?,?,?,?,?,?,?,?)",
                       (int(time.time() * 1000), kind, settings.provider_id, model,
                        inputs, outputs, cached, total, low, high))
            db.execute("DELETE FROM calls WHERE id <= (SELECT MAX(id) FROM calls) - ?", (_LIMIT,))
    except (sqlite3.Error, OSError, ValueError):
        # Accounting must never turn a successful generation into a charged retry.
        return


def read_usage(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    with closing(sqlite3.connect(path, timeout=1)) as db:
        db.row_factory = sqlite3.Row
        return [dict(row) for row in db.execute(
            "SELECT time,kind,provider,model,input,output,cached,total,low,high FROM calls ORDER BY id DESC LIMIT ?",
            (_LIMIT,))]
