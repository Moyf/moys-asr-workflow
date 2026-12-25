"""Verify a source independently of its names, playback proxies and read caches."""

from __future__ import annotations

import hashlib
import os
import stat
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from pathlib import Path
from typing import BinaryIO

BLOCK_SIZE = 4 * 1024 * 1024
FileRevision = tuple[int, int, int, int, int]
Progress = Callable[[int], None]
_lock = threading.Lock()
# No persistent cache: neither a forged mtime nor a copied project can grant
# trust in a file on another machine. One process retains a bounded set of
# verified, unchanged file objects, not their names.
_verified: OrderedDict[FileRevision, str] = OrderedDict()


def _change_time(stream: BinaryIO, info: os.stat_result) -> int:
    if os.name != "nt":
        return info.st_ctime_ns
    # CPython on Windows can expose birth time as st_ctime. NTFS change time
    # is different: an in-place overwrite followed by restoring mtime bumps it.
    import ctypes
    import msvcrt

    basic = (ctypes.c_longlong * 5)()
    handle = ctypes.c_void_p(msvcrt.get_osfhandle(stream.fileno()))
    ok = ctypes.windll.kernel32.GetFileInformationByHandleEx(
        handle, 0, ctypes.byref(basic), ctypes.sizeof(basic),
    )
    return basic[3] if ok else 0


def _revision(stream: BinaryIO) -> FileRevision:
    info = os.fstat(stream.fileno())
    if not stat.S_ISREG(info.st_mode):
        raise OSError("不是常规媒体文件")
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, _change_time(stream, info)


def file_revision(path: Path) -> FileRevision:
    """Runtime identity, never persisted as portable content evidence."""
    with path.open("rb") as stream:
        return _revision(stream)


def reliable_revision(stamp: FileRevision) -> bool:
    device, inode, _, _, change = stamp
    return bool(device and inode and change)


def _cacheable_revision(stamp: FileRevision) -> bool:
    if not reliable_revision(stamp):
        return False
    # Multiple flushes can share a single filesystem timestamp, even on NTFS.
    # Never publish a cache entry while that timestamp is still fresh. Windows
    # FileBasicInfo.ChangeTime is in 100 ns units since 1601, Unix ctime in ns.
    change_ns = (stamp[-1] - 116_444_736_000_000_000) * 100 if os.name == "nt" else stamp[-1]
    return time.time_ns() - change_ns >= 2_000_000_000


def is_content_id(value: object) -> bool:
    return (isinstance(value, str) and value.startswith("content-v1:")
            and len(value) == 75 and all(c in "0123456789abcdef" for c in value[11:]))


def source_fingerprint(path: Path, *, progress: Progress | None = None) -> str | None:
    """Hash *every* byte, with an identical streaming WebCrypto implementation.

    A progress hook can cancel between blocks by raising. Never publish a
    partial result or a digest computed while the source was changing.
    """
    try:
        if not path.is_file():
            return None
        with path.open("rb") as stream:
            stamp = _revision(stream)
            size = stamp[2]
            if size <= 0:
                return None
            cacheable = bool(_cacheable_revision(stamp) and not path.drive.startswith("\\\\"))
            if cacheable:
                with _lock:
                    cached = _verified.get(stamp)
                    if cached:
                        _verified.move_to_end(stamp)
                        return cached
            digest = hashlib.sha256(size.to_bytes(8, "big"))
            for offset in range(0, size, BLOCK_SIZE):
                if progress:
                    progress(100 * offset // size)
                count = min(BLOCK_SIZE, size - offset)
                block = stream.read(count)
                if len(block) != count:
                    return None
                digest.update(hashlib.sha256(block).digest())
            if progress:
                progress(100)
            if _revision(stream) != stamp or file_revision(path) != stamp:
                return None
    except OSError:
        return None
    result = f"content-v1:{digest.hexdigest()}"
    if cacheable:
        with _lock:
            _verified[stamp] = result
            if len(_verified) > 128:
                _verified.popitem(last=False)
    return result


def proxy_directory(source_id: str, root: Path) -> Path:
    """Keep proxy variants away from source-name candidates, even in _maw."""
    return root / ".maw-proxy-v1" / source_id.split(":")[1][:24]


def verified_proxy(directory: Path, source_id: str, *, progress: Progress | None = None) -> Path | None:
    """Only MAW-published pairs can be reused; check both sets of bytes."""
    for marker in directory.glob("*.binding"):
        try:
            if marker.is_symlink() or not marker.is_file() or marker.stat().st_size > 200:
                continue
            original, preview = marker.read_text(encoding="ascii").splitlines()
            output = marker.with_suffix(".mp4")
            if original == source_id and not output.is_symlink() and source_fingerprint(output, progress=progress) == preview:
                return output
        except (OSError, ValueError):
            continue
    return None
