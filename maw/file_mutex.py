"""An OS-owned lock on a stable local file."""

import errno
import os
import stat
import time
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from pathlib import Path


@contextmanager
def file_mutex(path: Path, *, timeout: float = 0, directory_fd: int | None = None,
               secure: bool = False) -> Iterator[None]:
    if not secure:
        path.parent.mkdir(parents=True, exist_ok=True)
    # Never truncate or remove a lock file: another process may already have it open.
    with (_open_secure_lock(path, directory_fd) if secure else path.open("a+b")) as handle:
        deadline = time.monotonic() + timeout
        while True:
            try:
                if os.name == "nt":
                    import msvcrt

                    handle.seek(0)
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl

                    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                if error.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                    raise
                if time.monotonic() >= deadline:
                    raise TimeoutError("Another process holds the file lock.") from error
                time.sleep(0.025)
            else:
                break
        yield


@contextmanager
def _open_secure_lock(path: Path, directory_fd: int | None):
    entry = path if directory_fd is None else path.name
    flags = os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with ExitStack() as stack:
        try:
            fd = os.open(entry, flags | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=directory_fd)
        except FileExistsError:
            if os.name == "nt":
                from maw.native_burn_output import _open_windows_pin

                _open_windows_pin(path, stack, share=3)  # Share reads and writes, but forbid replacement.
            info = os.stat(entry, dir_fd=directory_fd, follow_symlinks=False)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                    or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
                raise ValueError("锁必须是普通文件")
            fd = os.open(entry, flags, dir_fd=directory_fd)
            opened = os.fstat(fd)
            if not os.path.samestat(info, opened) or opened.st_nlink != 1:
                os.close(fd)
                raise ValueError("锁文件已更换")
        with os.fdopen(fd, "r+b") as handle:
            yield handle
