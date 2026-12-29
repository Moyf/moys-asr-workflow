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
# Device, file ID, size, mtime, change time and (on Windows) a journal sequence.
FileRevision = tuple[int, int, int, int, int] | tuple[int, int, int, int, int, int]
Progress = Callable[[int], None]
_lock = threading.Lock()
_publication = threading.Lock()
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


def _windows_usn(handle: int) -> int:
    """Read the file's journal sequence, or 0 if the volume cannot supply it."""
    import ctypes

    record = ctypes.create_string_buffer(4096)
    used = ctypes.c_uint32()
    if not ctypes.windll.kernel32.DeviceIoControl(
        ctypes.c_void_p(handle), 0x000900EB, None, 0, record, len(record), ctypes.byref(used), None,
    ):  # FSCTL_READ_FILE_USN_DATA, default USN_RECORD_V2
        return 0
    # V2 has an 8-byte header, two 8-byte file IDs, then the signed USN.
    if (used.value < 32 or int.from_bytes(record[:4], "little") != used.value
            or int.from_bytes(record[4:6], "little") != 2):
        return 0
    return max(0, int.from_bytes(record[24:32], "little", signed=True))


def _cache_safe(path: Path, stamp: FileRevision, *, publishing: bool) -> bool:
    if len(stamp) == 5:
        return True
    if not stamp[5]:
        return False
    import ctypes

    # Windows can coalesce writes until the last handle closes, even if
    # that handle is a reader. Publish only from a quiet file. On lookup
    # we can share reads but must exclude writers and writable mappings.
    # Release the probe immediately. No lock is held while hashing.
    kernel = ctypes.windll.kernel32
    create = kernel["CreateFileW"]
    create.restype = ctypes.c_void_p
    share = 0 if publishing else 1  # FILE_SHARE_READ
    handle = create(str(path), ctypes.c_uint32(0x80000000), share, None, 3, 0, None)  # GENERIC_READ, OPEN_EXISTING
    if not handle or handle == ctypes.c_void_p(-1).value:
        return False
    try:
        return _windows_usn(handle) == stamp[5]
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def _revision(stream: BinaryIO) -> FileRevision:
    info = os.fstat(stream.fileno())
    if not stat.S_ISREG(info.st_mode):
        raise OSError("不是常规媒体文件")
    stamp = info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, _change_time(stream, info)
    if os.name == "nt":
        import msvcrt
        return (*stamp, _windows_usn(msvcrt.get_osfhandle(stream.fileno())))
    return stamp


def _open_source(path: Path) -> BinaryIO:
    try:
        return path.open("rb")
    except PermissionError:
        if os.name != "nt":
            raise
        # A concurrent publication can deny new opens during its short
        # Windows probe. Wait for it to release the handle and try once.
        with _publication:
            return path.open("rb")


def file_revision(path: Path) -> FileRevision:
    """Runtime identity, never persisted as portable content evidence."""
    with _open_source(path) as stream:
        return _revision(stream)


def reliable_revision(stamp: FileRevision) -> bool:
    # Runtime media pins must still work on volumes without a change journal.
    device, inode, _, _, change, *_ = stamp
    return bool(device and inode and change)


def _cacheable_revision(stamp: FileRevision) -> bool:
    if not reliable_revision(stamp):
        return False
    # Multiple flushes can share a single filesystem timestamp, even on NTFS.
    # Never publish a cache entry while that timestamp is still fresh. Windows
    # FileBasicInfo.ChangeTime is in 100 ns units since 1601, Unix ctime in ns.
    change_ns = (stamp[4] - 116_444_736_000_000_000) * 100 if os.name == "nt" else stamp[4]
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
        with _open_source(path) as stream:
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
                if cached and _cache_safe(path, stamp, publishing=False):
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
        with _publication:
            if not _cache_safe(path, stamp, publishing=True):
                return result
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
