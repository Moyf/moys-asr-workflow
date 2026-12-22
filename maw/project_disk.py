"""Disk witnesses and atomic publication for the local Editor's project files."""

from __future__ import annotations

import errno
import os
import secrets
import stat
import tempfile
from collections.abc import Callable
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path


class ProjectRevisionConflict(ValueError):
    """The project on disk no longer matches the snapshot the editor loaded."""

    def __init__(self):
        super().__init__("工程已被其他窗口或程序修改，或原文件已移动。当前改动仍保留，请另存为新文件。")


class ProjectWriteBusy(RuntimeError):
    """A cooperating editor already owns the publication lock."""


def _identity(info: os.stat_result) -> tuple[int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _same_file(current: tuple[int, ...], opened: tuple[int, ...]) -> bool:
    # A timestamp-only touch is not a new version when the file ID, size
    # and digest still match. Without a file ID retain the stricter witness.
    return current == opened or (bool(current[1]) and current[:3] == opened[:3])


@dataclass(frozen=True)
class DiskRevision:
    identity: tuple[int, int, int, int]
    digest: bytes
    # One opaque page witness per load/commit, even for a byte-identical save.
    # Comparing disk snapshots ignores this nonce. Nothing enters project JSON.
    token: str = field(default_factory=lambda: secrets.token_urlsafe(24), compare=False, repr=False)


@dataclass(frozen=True)
class PublishedProject:
    backup: Path | None
    revision: DiskRevision


def read_project_snapshot(path: Path, expected: DiskRevision | None = None) -> tuple[bytes, DiskRevision]:
    """Bind the exact bytes parsed by the importer, not a later path read."""
    try:
        if path.resolve(strict=True) != path or not stat.S_ISREG(path.lstat().st_mode):
            raise ProjectRevisionConflict()
        with path.open("rb") as stream:
            before = _identity(os.fstat(stream.fileno()))
            if expected is not None and not _same_file(before, expected.identity):
                raise ProjectRevisionConflict()
            data = stream.read()
            after = _identity(os.fstat(stream.fileno()))
        if before != after or after != _identity(path.lstat()) or len(data) != after[2]:
            raise ProjectRevisionConflict()
    except (FileNotFoundError, NotADirectoryError) as error:
        if expected is None:
            raise
        raise ProjectRevisionConflict() from error
    actual = DiskRevision(after, sha256(data).digest())
    if expected is not None and actual.digest != expected.digest:
        raise ProjectRevisionConflict()
    return data, actual


@contextmanager
def project_write_lock(target: Path):
    """Serialize cooperating instances independently of their user-data roots.

    A stable empty file in the *project directory* also covers alias spellings,
    Save As and backup rotation. Never truncate or unlink an active lock inode.
    """
    directory = target.parent
    if directory.resolve(strict=True) != directory:
        raise ProjectRevisionConflict()
    path = directory / ".maw-project-write.lock"
    flags = os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags, 0o600), "r+b") as handle:
        info = os.fstat(handle.fileno())
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or not os.path.samestat(info, path.lstat()) or path.resolve(strict=True) != path):
            raise ProjectRevisionConflict()
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                raise
            raise ProjectWriteBusy("另一个工程保存操作正在进行，请稍后重试。") from error
        # Closing this handle releases the OS lock, including on process exit.
        yield


def _stage(target: Path, data: bytes) -> Path:
    fd, name = tempfile.mkstemp(prefix=f".{target.stem}.", suffix=".tmp", dir=target.parent)
    # Retain incomplete temporary files for recovery, as in the original writer.
    with os.fdopen(fd, "wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    return Path(name)


def publish_project(target: Path, data: bytes, expected: DiskRevision | None, *,
                    before_publish: Callable[[], None] | None = None) -> PublishedProject:
    """Called under project_write_lock. No witness means create-only, never overwrite."""
    backup = None
    if expected is None:
        if os.path.lexists(target):
            raise FileExistsError(target.name)
    else:
        previous, _ = read_project_snapshot(target, expected)
        backup = target.with_suffix(target.suffix + ".bak")

    staged = _stage(target, data)
    # Bind the staged file, not a potentially unrelated writer after publication.
    revision = DiskRevision(_identity(staged.stat()), sha256(data).digest())
    staged_backup = _stage(backup, previous) if backup is not None else None
    if before_publish is not None:
        before_publish()
    if backup is not None:
        # Replace neither entry until the source still matches the user's choice.
        os.replace(staged_backup, backup)
        # Recheck after all expensive staging, just before the atomic replace.
        read_project_snapshot(target, expected)
        os.replace(staged, target)
    elif os.name == "nt":
        os.rename(staged, target)  # Windows rename refuses an existing destination.
    else:
        os.link(staged, target)  # POSIX rename would overwrite another file.
        with suppress(OSError):  # Link succeeded: cleanup cannot undo the commit.
            staged.unlink()
    return PublishedProject(backup, revision)
