"""Shared paths for MAW user data and frozen-application configuration.

The source tree, frozen package, and the small helper processes all need to
agree on where user-owned data lives.  Keep this module dependency-free so it
can be imported by every entry point without pulling in GUI or runtime code.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Final


APP_DATA_DIRECTORY_NAME: Final = "MAW-Starlight"
WINDOWS_PREVIEW_EXE: Final = "MAW-Starlight.exe"
DEFAULT_EDITOR_PORT: Final = 8350
EDITOR_SERVICE: Final = "maw-starlight-editor"
EDITOR_SHUTDOWN_ROUTE: Final = "/api/starlight/shutdown"
SERVER_SETTINGS_FILE_NAME: Final = "server-editor-settings.json"
SOURCE_ROOT: Final = Path(__file__).resolve().parents[1]
ENV_PATH_OVERRIDE_VARIABLE: Final = "MAW_ENV_FILE"


def installed_preview() -> bool:
    """Only the installed executable opts out of portable overrides."""
    if not getattr(sys, "frozen", False):
        return False
    executable = Path(sys.executable)
    if sys.platform == "win32":
        return executable.name.casefold() == WINDOWS_PREVIEW_EXE.casefold()
    return (sys.platform == "darwin" and executable.parent.name == "MacOS"
            and executable.parent.parent.name == "Contents" and executable.parent.parent.parent.suffix == ".app")


def user_data_parent() -> Path:
    """Platform default only; never refer to 1.x settings during normal startup."""
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support"
    return Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))


def _app_data_override() -> Path | None:
    """Keep explicit development/portable overrides out of installed previews."""
    override = os.environ.get("MAW_APP_DATA_ROOT", "").strip()
    if override and not installed_preview():
        return Path(override).expanduser().resolve(strict=False)
    return None


def default_app_data_root() -> Path:
    return _app_data_override() or user_data_parent() / APP_DATA_DIRECTORY_NAME


def default_runtime_directory(dir_name: str) -> Path:
    """Share managed runtimes across releases without sharing settings."""
    override = _app_data_override()
    if override:
        return override / dir_name
    parent = user_data_parent()
    preview = parent / APP_DATA_DIRECTORY_NAME / dir_name
    # Keep an existing preview installation (including one being installed).
    # An empty directory created by browsing settings is not an installation.
    if (preview / "runtime.json").is_file():
        return preview
    return parent / "MAW" / dir_name


def application_directory() -> Path:
    """Return the directory containing the frozen executable.

    Source runs intentionally use ``SOURCE_ROOT`` for configuration.  The
    executable directory only matters after PyInstaller has set ``sys.frozen``
    and is then taken from ``sys.executable`` rather than ``_MEIPASS``.
    """
    if getattr(sys, "frozen", False):
        executable = str(getattr(sys, "executable", "") or "").strip()
        if executable:
            return Path(executable).expanduser().resolve(strict=False).parent
    return SOURCE_ROOT


def default_env_path() -> Path:
    """Return the default ``.env`` path for source and frozen executions.

    Development always keeps using the repository root ``.env``.  A portable
    application first honors a file beside its executable, which is useful for
    portable releases, and otherwise uses the shared MAW user-data directory.
    """
    if installed_preview():
        return default_app_data_root() / ".env"
    override = os.environ.get(ENV_PATH_OVERRIDE_VARIABLE, "").strip()
    if override:
        return Path(override).expanduser().resolve(strict=False)
    if not getattr(sys, "frozen", False):
        return SOURCE_ROOT / ".env"
    adjacent = application_directory() / ".env"
    if adjacent.is_file():
        return adjacent
    return (default_app_data_root() / ".env").resolve(strict=False)


def read_env_file(path: Path) -> dict[str, str]:
    """Read literal KEY=VALUE pairs. Callers choose the path and environment precedence."""
    if not path.exists():
        return {}
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def default_log_directory() -> Path:
    """Return the shared directory for ordinary and startup diagnostics."""
    return default_app_data_root() / "logs"


def default_server_settings_path() -> Path:
    """Return the shared server-editor settings path."""
    return default_app_data_root() / SERVER_SETTINGS_FILE_NAME
