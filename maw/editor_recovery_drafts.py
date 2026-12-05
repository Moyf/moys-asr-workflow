"""Explicitly recoverable, per-session local Editor drafts."""

from __future__ import annotations

import json
import os
import re
import secrets
import stat
import sys
from contextlib import ExitStack, contextmanager
from datetime import UTC, datetime
from pathlib import Path

from maw.file_mutex import file_mutex
from maw.native_burn_output import _identity, _mac_acl_allows_access, _open_windows_pin, _pin_directory, _reparse
from maw.project import normalize_project
from maw.project_io import strip_inline_caches
from maw.runtimes.winsecurity import current_user_sid, private_data_access

_ID = re.compile(r"^[a-f0-9]{32}$")
_MAX_DRAFT_BYTES = 64 * 1024 * 1024


class DraftConflict(ValueError):
    pass


class DraftPrivacyError(OSError):
    pass


class RecoveryDrafts:
    def __init__(self, root: Path):
        self.root = root

    @staticmethod
    def _filename(draft_id: str) -> str:
        if not isinstance(draft_id, str) or not _ID.fullmatch(draft_id):
            raise ValueError("无效的草稿标识")
        return f"{draft_id}.json"

    @contextmanager
    def _locked(self):
        with self._directory(self.root) as directory_fd:
            self._check_privacy(self.root, directory_fd, directory=True)
            with file_mutex(self.root / ".lock", timeout=5, directory_fd=directory_fd, secure=True):
                yield directory_fd

    @contextmanager
    def _directory(self, path: Path):
        try:
            info = path.lstat()
        except FileNotFoundError:
            if path == path.parent:
                raise
            with self._directory(path.parent) as parent_fd:
                entry = path if parent_fd is None else path.name
                try:
                    if os.name == "nt" and path == self.root:
                        self._check_privacy(path, None, directory=True, create=True)
                    else:
                        os.mkdir(entry, mode=0o700, dir_fd=parent_fd)
                except FileExistsError:
                    pass
                info = os.stat(entry, dir_fd=parent_fd, follow_symlinks=False)
        if not stat.S_ISDIR(info.st_mode) or _reparse(info):
            raise ValueError("草稿目录必须是普通目录")
        with _pin_directory(path, _identity(info)) as fd:
            yield fd

    def _check_privacy(self, path: Path, fd: int | None, *, directory=False, create=False):
        try:
            if os.name == "nt":
                private_data_access(path, current_user_sid(), directory=directory, create=create)
            else:
                info = os.fstat(fd)
                if info.st_uid != os.getuid() or info.st_mode & 0o077:
                    raise PermissionError
                if sys.platform == "darwin" and _mac_acl_allows_access(path):
                    raise PermissionError
                if sys.platform == "linux" and {"system.nfs4_acl", "system.richacl"}.intersection(os.listxattr(fd)):
                    raise PermissionError
        except OSError as error:
            raise DraftPrivacyError("无法确认草稿目录或文件仅供当前用户访问") from error

    def _entry(self, name: str, directory_fd: int | None) -> str | Path:
        return name if directory_fd is not None else self.root / name

    def _read(self, name: str, directory_fd: int | None) -> dict:
        path = self._entry(name, directory_fd)
        with ExitStack() as stack:
            if os.name == "nt":
                # Inspect before opening so a missing draft keeps its normal
                # FileNotFoundError and is never treated as a creation request.
                self.root.joinpath(name).lstat()
                _open_windows_pin(self.root / name, stack)
            info = os.stat(path, dir_fd=directory_fd, follow_symlinks=False)
            if not stat.S_ISREG(info.st_mode) or _reparse(info) or info.st_nlink != 1:
                raise ValueError("草稿必须是普通文件")
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0),
                         dir_fd=directory_fd)
            with os.fdopen(fd, encoding="utf-8") as stream:
                opened = os.fstat(stream.fileno())
                if not os.path.samestat(info, opened) or opened.st_nlink != 1 or opened.st_size > _MAX_DRAFT_BYTES:
                    raise ValueError("草稿文件已更换或超过 64 MB")
                self._check_privacy(self.root / name, stream.fileno())
                value = json.load(stream)
        if (not isinstance(value, dict) or value.get("version") != 1
                or type(value.get("revision")) is not int or not isinstance(value.get("name"), str)
                or not isinstance(value.get("updatedAt"), str) or not isinstance(value.get("owner"), str)
                or not _ID.fullmatch(value["owner"])):
            raise ValueError("草稿格式无效")
        return value

    def list(self) -> list[dict]:
        with self._locked() as directory_fd:
            entries = []
            for name in os.listdir(self.root if directory_fd is None else directory_fd):
                draft_id = name.removesuffix(".json")
                if not name.endswith(".json") or not _ID.fullmatch(draft_id):
                    continue
                try:
                    value = self._read(name, directory_fd)
                    entries.append({"id": draft_id, "name": value["name"],
                                     "updatedAt": value["updatedAt"], "revision": value["revision"]})
                except DraftPrivacyError:
                    raise
                except (OSError, ValueError, KeyError):
                    continue
            return sorted(entries, key=lambda entry: entry["updatedAt"], reverse=True)

    def load(self, draft_id: str, revision: int) -> dict:
        with self._locked() as directory_fd:
            value = self._read(self._filename(draft_id), directory_fd)
            self._check_revision(value, revision)
            return {"name": value["name"], "project": normalize_project(value["project"]),
                    "requiresMigrationSaveAs": value.get("requiresMigrationSaveAs", True)}

    def save(self, draft_id: str | None, revision: int, name: str, owner: str, project: dict,
             requiresMigrationSaveAs: bool = True) -> str:
        if (type(revision) is not int or revision < 1 or not isinstance(name, str)
                or not 0 < len(name) <= 255 or re.search(r'[\\/:\x00-\x1f]', name)):
            raise ValueError("草稿元数据无效")
        if not isinstance(owner, str) or not _ID.fullmatch(owner):
            raise ValueError("草稿窗口标识无效")
        if type(requiresMigrationSaveAs) is not bool:
            raise ValueError("草稿迁移标识无效")
        write_new = draft_id is None
        if write_new:
            draft_id = secrets.token_hex(16)
        name_on_disk = self._filename(draft_id)
        normalized = strip_inline_caches(normalize_project(project))
        with self._locked() as directory_fd:
            if not write_new:
                previous = self._read(name_on_disk, directory_fd)
                if not secrets.compare_digest(owner, previous["owner"]):
                    raise DraftConflict("这份草稿属于另一个窗口")
                if revision <= previous["revision"]:
                    raise DraftConflict("草稿已更新，请勿覆盖新版本")
            payload = {"version": 1, "name": name, "owner": owner,
                       "updatedAt": datetime.now(UTC).isoformat(),
                       "revision": revision, "project": normalized,
                       "requiresMigrationSaveAs": requiresMigrationSaveAs}
            self._publish(name_on_disk, payload, directory_fd, exclusive=write_new)
        return draft_id

    def export_project(self, project: dict) -> Path:
        """Publish a standalone v2 project, without a caller-selected target."""
        normalized = strip_inline_caches(normalize_project(project))
        filename = f"project-v2-{secrets.token_hex(16)}.mosp"
        with self._locked() as directory_fd:
            self._publish(filename, normalized, directory_fd, exclusive=True)
        return (self.root / filename).absolute()

    def _publish(self, name: str, payload: dict, directory_fd: int | None, *, exclusive: bool) -> None:
        path = self._entry(name, directory_fd)
        temporary_name = f".draft-{secrets.token_hex(16)}.tmp"
        temporary = self._entry(temporary_name, directory_fd)
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory_fd)
        try:
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
                self._check_privacy(self.root / temporary_name, stream.fileno())
                json.dump(payload, stream, ensure_ascii=False, allow_nan=False)
                stream.write("\n")
                stream.flush()
                if os.fstat(stream.fileno()).st_size > _MAX_DRAFT_BYTES:
                    raise ValueError("保存内容超过 64 MB")
                os.fsync(stream.fileno())
            if not exclusive:
                os.replace(temporary, path, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
            elif os.name == "nt":
                os.rename(temporary, path)
            else:
                os.link(temporary, path, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
        finally:
            try:
                os.unlink(temporary, dir_fd=directory_fd)
            except FileNotFoundError:
                pass

    def delete(self, draft_id: str, revision: int) -> None:
        name = self._filename(draft_id)
        with self._locked() as directory_fd:
            value = self._read(name, directory_fd)
            self._check_revision(value, revision)
            os.unlink(self._entry(name, directory_fd), dir_fd=directory_fd)

    @staticmethod
    def _check_revision(value: dict, revision: int) -> None:
        if type(revision) is not int or value["revision"] != revision:
            raise DraftConflict("草稿已更新，请重新查看")
