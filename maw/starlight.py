"""Small opt-in boundaries specific to the Starlight preview, not an updater."""

from __future__ import annotations

import stat
from pathlib import Path

from maw.app_paths import default_app_data_root, default_env_path, installed_preview, user_data_parent


_APPEARANCE = {
    "MAW_GUI_LANG": {"zh", "en"},
    "MAW_GUI_THEME": {"light", "dark", "system"},
    "MAW_GUI_SHOW_RARE_LANGS": {"0", "1", "false", "true"},
}


def _plain(path: Path, *, directory: bool = False) -> bool:
    info = path.lstat()
    wanted = stat.S_ISDIR if directory else stat.S_ISREG
    return wanted(info.st_mode) and not (getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def profile_is_separate() -> bool:
    """Fail closed on existing profile aliases before bringing up the Launcher."""
    root = default_app_data_root()
    for path in (root, root / ".env", root / "server-editor-settings.json", root / "launcher-recent-projects.json"):
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        except OSError:
            return False
        if getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            return False
        if path == root:
            if not stat.S_ISDIR(info.st_mode):
                return False
        elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            return False
    return True


def import_appearance() -> bool:
    """Explicit one-time appearance import. Never merge/copy a .env or carry paths or keys."""
    if not installed_preview():
        return False
    source = user_data_parent() / "MAW" / ".env"
    target = default_env_path()
    try:
        if not _plain(source.parent, directory=True) or not _plain(source):
            return False
        with source.open("rb") as stream:
            raw = stream.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            return False
        choices: dict[str, str] = {}
        for line in raw.decode("utf-8-sig").splitlines():
            key, _, value = line.partition("=")
            key, value = key.strip(), value.strip().lower()
            if value in _APPEARANCE.get(key, ()):
                choices[key] = value
        if not choices:
            return False
        target.parent.mkdir(parents=True, exist_ok=True)
        if not _plain(target.parent, directory=True):
            return False
        # Exclusive create: if the user already configured Starlight, preserve every byte.
        with target.open("x", encoding="utf-8", newline="\n") as stream:
            stream.write("".join(f"{key}={value}\n" for key, value in choices.items()))
        return True
    except (OSError, UnicodeError):
        return False


def register_running_preview() -> bool:
    """Hold one handle until exit; block new processes during Inno maintenance."""
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateMutexW
    create.argtypes = (wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR)
    create.restype = wintypes.HANDLE
    if not create(None, False, r"Local\MAW.Starlight.Running.7CBE9B5C"):
        return False
    probe = kernel.OpenMutexW
    probe.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    probe.restype = wintypes.HANDLE
    handle = probe(0x00100000, False, r"Local\MAW.Starlight.Setup.7CBE9B5C")
    return not handle and ctypes.get_last_error() == 2  # ERROR_FILE_NOT_FOUND
