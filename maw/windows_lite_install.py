"""Identify the per-user Lite install and coordinate its lifecycle with Inno."""

from __future__ import annotations

import ctypes
import json
from pathlib import Path
import stat
import sys

from maw.app_paths import application_directory
from maw.diagnostics import BUNDLED_APP_VERSION
from maw.ffmpeg import bundled_ffmpeg_directory


APP_ID = "{36E19BCC-B940-4F46-A17B-3F36D26836FB}"
RUNNING_MUTEX = r"Local\MAW.Lite.Running.36E19BCC"
SETUP_MUTEX = r"Local\MAW.Lite.Setup.36E19BCC"


def _local_app_data() -> Path | None:
    # Use the Windows known folder, not a relayed environment value or the CWD.
    info = ctypes.create_string_buffer(64)
    ctypes.windll.kernel32.GetNativeSystemInfo(info)
    if ctypes.sizeof(ctypes.c_void_p) != 8 or ctypes.c_ushort.from_buffer(info).value != 9:  # AMD64
        return None
    destination = ctypes.create_unicode_buffer(260)
    if ctypes.windll.shell32.SHGetFolderPathW(None, 28, None, 0, destination) != 0:  # CSIDL_LOCAL_APPDATA
        return None
    return Path(destination.value)


def _plain_path(path: Path) -> bool:
    # Python 3.11 has no Path.is_junction(). Refuse all reparse points instead.
    attrs = getattr(path.lstat(), "st_file_attributes", 0)
    return not attrs & stat.FILE_ATTRIBUTE_REPARSE_POINT and path.resolve(strict=True) == path


def _unique_fields(pairs):
    record = dict(pairs)
    if len(pairs) != len(record):
        raise ValueError("Duplicate installer metadata")
    return record


def installed_root() -> Path | None:
    """Marker = installation mode only, never publisher trust or update consent."""
    if sys.platform != "win32" or not getattr(sys, "frozen", False) or Path(sys.executable).name.lower() != "maw.exe":
        return None
    try:
        local = _local_app_data()
        if not local or not local.is_absolute() or local.drive.startswith("\\\\"):
            return None
        root = local / "Programs" / "MAW"
        folder = root / BUNDLED_APP_VERSION
        exe = folder / "MAW.exe"
        if Path(sys.executable) != exe or application_directory() != folder or bundled_ffmpeg_directory(frozen=True):
            return None
        marker = folder / "maw-install.json"
        if not all(_plain_path(p) for p in (local, root.parent, root, folder, exe, marker)):
            return None
        if not exe.is_file() or not marker.is_file() or marker.stat().st_size > 1024:
            return None
        record = json.loads(marker.read_text("utf-8"), object_pairs_hook=_unique_fields)
        expected = {"schema": 1, "channel": "lite", "platform": "windows-x64", "installer": "inno",
                    "version": BUNDLED_APP_VERSION, "app_id": APP_ID}
        return root if record == expected and type(record["schema"]) is int else None
    except (OSError, RuntimeError, ValueError):
        return None


def _register_running() -> bool:
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateMutexW.argtypes = (ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.OpenMutexW.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.CreateMutexW.restype = kernel.OpenMutexW.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)

    # This is a presence marker, not single-instance enforcement. Every process
    # publishes Running before checking Setup; Setup does the inverse.
    running = kernel.CreateMutexW(None, False, RUNNING_MUTEX)
    if not running:
        return False
    setup = kernel.OpenMutexW(0x100000, False, SETUP_MUTEX)  # SYNCHRONIZE
    if not setup and ctypes.get_last_error() == 2:  # ERROR_FILE_NOT_FOUND
        # Do not close early, even in atexit: Windows closes this non-inheritable
        # handle on process exit, including exceptions and child-server exits.
        return True
    if setup:
        kernel.CloseHandle(setup)
    kernel.CloseHandle(running)
    return False


def allow_launch() -> bool:
    return installed_root() is None or _register_running()
