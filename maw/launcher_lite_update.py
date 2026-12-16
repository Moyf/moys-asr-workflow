"""Windows Lite staging, not the ordinary browser download path.

The page may nominate only a version number. The installable target must
also be the current authenticated GitHub stable release, not a beta, an
arbitrary old tag or a 2.x build. The digest is necessary but not publisher
trust: the native host separately verifies Authenticode and its pinned
certificate before confirmation and before starting interactive Setup.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
from threading import Event
import time
from urllib.parse import urlsplit

import requests

from maw import windows_lite_install as lite
from maw.diagnostics import BUNDLED_APP_VERSION


_API = "https://api.github.com/repos/Moyf/moys-asr-workflow/releases/latest"
_DOWNLOAD = "https://github.com/Moyf/moys-asr-workflow/releases/download/"
_NUMBER = r"(?:0|[1-9][0-9]{0,4})"
_STABLE = rf"1\.({_NUMBER})\.({_NUMBER})"
_MAX_BYTES = 512 * 1024 * 1024
_UNINSTALL = rf"Software\Microsoft\Windows\CurrentVersion\Uninstall\{lite.APP_ID}_is1"
_CACHE = "MAW-Lite-Updates"


def newer_stable(version: object, current: str = BUNDLED_APP_VERSION) -> bool:
    candidate = isinstance(version, str) and re.fullmatch(_STABLE, version)
    active = re.fullmatch(rf"{_STABLE}(?:-beta\.({_NUMBER}))?", current)
    if not candidate or not active:
        return False
    new = tuple(map(int, candidate.groups()))
    old = tuple(map(int, active.groups()[:2]))
    return new > old or (new == old and active[3] is not None)


def active_root() -> Path | None:
    root = lite.installed_root()
    if root is None:
        return None
    import winreg

    try:
        selector = root / "MAW-Lite.exe"
        if not selector.is_file() or not lite._plain_path(selector):
            return None
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _UNINSTALL) as key:
            path, kind = winreg.QueryValueEx(key, "InstallLocation")
            version = winreg.QueryValueEx(key, "DisplayVersion")
        if (kind == winreg.REG_SZ and Path(path) == root and version == (BUNDLED_APP_VERSION, winreg.REG_SZ)
                and not os.path.lexists(root / BUNDLED_APP_VERSION / ".env")):
            return root
    except (OSError, ValueError, TypeError):
        pass
    return None


@dataclass(frozen=True)
class Package:
    version: str
    size: int
    sha256: str

    @property
    def filename(self) -> str:
        return f"MAW-lite-Windows-x64-v{self.version}-Setup.exe"

    @property
    def url(self) -> str:
        return f"{_DOWNLOAD}v{self.version}/{self.filename}"


def _package(data: object, version: str) -> Package:
    if (not newer_stable(version) or not isinstance(data, dict) or data.get("tag_name") != "v" + version
            or data.get("draft") is not False or data.get("prerelease") is not False
            or not data.get("published_at") or not isinstance(data.get("assets"), list)):
        raise ValueError("Not the latest stable 1.x release")
    expected = Package(version, 0, "")
    matches = [item for item in data["assets"] if isinstance(item, dict) and item.get("name") == expected.filename]
    if len(matches) != 1:
        raise ValueError("Missing or ambiguous Setup")
    asset = matches[0]
    digest = asset.get("digest")
    size = asset.get("size")
    if (asset.get("state") != "uploaded" or asset.get("browser_download_url") != expected.url
            or type(size) is not int or not 0 < size <= _MAX_BYTES
            or not isinstance(digest, str) or not re.fullmatch("sha256:[a-f0-9]{64}", digest)):
        raise ValueError("Unverified Setup metadata")
    return Package(version, size, digest[7:])


def _get(session, url: str):
    return session.get(url, allow_redirects=False, stream=True, timeout=(5, 12), verify=True)


def _chunks(response, limit: int, cancelled: Event, deadline: float):
    if response.status_code != 200 or response.headers.get("Content-Encoding", "identity") != "identity":
        raise ValueError("Unavailable release")
    count = 0
    for chunk in response.iter_content(128 * 1024):
        count += len(chunk)
        if count > limit or cancelled.is_set() or time.monotonic() > deadline:
            raise ValueError("Cancelled or oversized download")
        yield chunk


def _download(session, package: Package, destination: Path, cancelled: Event, deadline: float) -> None:
    response = _get(session, package.url)
    if response.status_code in (302, 307):
        with response:
            target = response.headers.get("Location", "")
            parsed = urlsplit(target)
            if (not target.startswith("https://release-assets.githubusercontent.com/github-production-release-asset/")
                    or parsed.netloc != "release-assets.githubusercontent.com" or parsed.fragment or "\\" in target
                    or cancelled.is_set()):
                raise ValueError("Untrusted asset redirect")
        response = _get(session, target)
    with response:
        if response.headers.get("Content-Length") != str(package.size):
            raise ValueError("Unexpected Setup size")
        digest = hashlib.sha256()
        with destination.open("xb") as handle:
            for chunk in _chunks(response, package.size, cancelled, deadline):
                digest.update(chunk)
                handle.write(chunk)
            if handle.tell() != package.size or digest.hexdigest() != package.sha256:
                raise ValueError("Bad Setup digest")
            handle.flush()
            os.fsync(handle.fileno())


@dataclass(frozen=True)
class Staged:
    root: Path
    token: str
    package: Package
    expires: float

    @property
    def path(self) -> Path:
        return self.root.parent.parent / _CACHE / self.token / self.package.filename

    def valid(self) -> bool:
        try:
            return self._matches()
        except (OSError, RuntimeError, ValueError):
            return False

    def _matches(self) -> bool:
        if (not re.fullmatch("[0-9a-f]{32}", self.token) or not newer_stable(self.package.version)
                or time.monotonic() >= self.expires or active_root() != self.root):
            return False
        path = self.path
        if (not all(lite._plain_path(p) for p in (path.parent.parent, path.parent, path))
                or list(path.parent.iterdir()) != [path]
                or not path.is_file() or path.stat().st_size != self.package.size
                or os.path.lexists(self.root / self.package.version)):
            return False
        with path.open("rb") as handle:
            return hashlib.file_digest(handle, "sha256").hexdigest() == self.package.sha256

    def discard(self) -> None:
        # Remove only the files created by this session. Never recursively delete a cache.
        try:
            path = self.path
            if (not re.fullmatch("[0-9a-f]{32}", self.token) or not newer_stable(self.package.version)
                    or not lite._plain_path(path.parent.parent) or not lite._plain_path(path.parent)):
                return
            path.with_suffix(".part").unlink(missing_ok=True)
            path.unlink(missing_ok=True)
            path.parent.rmdir()
        except (OSError, RuntimeError):
            pass


def stage(version: str, cancelled: Event) -> Staged:
    root = active_root()
    if not root or not newer_stable(version) or os.path.lexists(root / version) or cancelled.is_set():
        raise ValueError("Unavailable installation")
    deadline = time.monotonic() + 600
    with requests.Session() as session:
        session.trust_env = False  # No .netrc, proxy credentials or caller-supplied CA paths.
        session.headers.update({"User-Agent": "MAW-Lite-Updater", "Accept-Encoding": "identity"})
        with _get(session, _API) as response:
            body = b"".join(_chunks(response, 2 * 1024 * 1024, cancelled, deadline))
        package = _package(json.loads(body, object_pairs_hook=lite._unique_fields), version)
        staged = Staged(root, secrets.token_hex(16), package, time.monotonic() + 3600)
        target = staged.path
        cache = target.parent.parent
        cache.mkdir(exist_ok=True)
        if not lite._plain_path(cache) or cancelled.is_set():
            raise ValueError("Unavailable update cache")
        target.parent.mkdir(mode=0o700)
        try:
            if not lite._plain_path(target.parent):
                raise ValueError("Invalid staging directory")
            partial = target.with_suffix(".part")
            _download(session, package, partial, cancelled, deadline)
            if cancelled.is_set() or time.monotonic() >= deadline:
                raise ValueError("Cancelled download")
            partial.rename(target)
            return staged
        except Exception:
            staged.discard()
            raise
