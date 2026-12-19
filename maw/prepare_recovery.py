"""Launcher-owned preparation receipts, not a download manager.

Only a completed SDK call may retire its component's pending receipt. SDK
downloads remain responsible for file validation and partial-file resumption.
Receipts contain no paths, credentials, URLs, or filesystem inventories.
"""
from __future__ import annotations

import hashlib
import os
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import BinaryIO, Protocol

from maw.alignment_models import resolve_model_cache_root


class _Model(Protocol):
    @property
    def id(self) -> str: ...
    @property
    def engine(self) -> str: ...


Root = str | Path | None


def _state_dir(root: Root) -> Path:
    return resolve_model_cache_root(root) / ".maw-prepare"


def _marker(root: Root, *parts: str) -> Path:
    digest = hashlib.sha256("\0".join(parts).encode("utf-8")).hexdigest()
    return _state_dir(root) / (digest + ".pending")


def attempt_marker(model: _Model, root: Root, model_path: str | Path = "") -> Path:
    # A manually selected directory is distinct from a managed-cache action.
    path = str(model_path or "").strip()
    key = os.path.normcase(str(Path(path).expanduser().resolve())) if path else ""
    return _marker(root, "prepare", model.id, key)


def mark_pending(marker: Path) -> None:
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.touch()


def recovery_info(model: _Model, model_cache_root: Root, model_path: str | Path = "") -> dict[str, str]:
    if not attempt_marker(model, model_cache_root, model_path).is_file():
        return {}
    if model.engine == "firered":
        return {"mode": "restartFile", "detail": "上次准备未完成。会复用已就绪的组件；未完成的 FireRed 压缩包需从头下载。"}
    return {"mode": "providerManaged", "detail": "上次准备未完成。会重新检查并复用已完成的文件；未下载完的文件能否续传由下载源决定。"}


def snapshot_pending(root: Root, source: str, ref: str) -> bool:
    return _marker(root, "snapshot", source, ref.casefold()).is_file()


@contextmanager
def snapshot_attempt(root: Root, source: str, ref: str) -> Iterator[bool]:
    marker = _marker(root, "snapshot", source, ref.casefold())
    interrupted = marker.is_file()
    mark_pending(marker)
    # Killing a dedicated SDK worker leaves this marker in place. A partially
    # materialized snapshot must go through the SDK on a future attempt.
    yield interrupted
    marker.unlink(missing_ok=True)


def try_prepare_lease(model_cache_root: Root) -> BinaryIO | None:
    """Exclusive, crash-released model/aligner/cache mutation lock for MAW Launchers.

    This is NOT a lock on external tools, inference, or shared SDK users.
    The persistent empty lock file itself never signals a running download.
    Closing the returned file releases the underlying OS lock.
    """
    folder = _state_dir(model_cache_root)
    folder.mkdir(parents=True, exist_ok=True)
    handle = (folder / "launcher.lock").open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except (BlockingIOError, PermissionError):
        handle.close()
        return None
    except BaseException:
        handle.close()
        raise
    return handle
