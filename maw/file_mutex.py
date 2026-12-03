"""An OS-owned lock on a stable local file."""

import errno
import os
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path


@contextmanager
def file_mutex(path: Path, *, timeout: float = 0) -> Iterator[None]:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Never truncate or remove a lock file: another process may already have it open.
    with path.open("a+b") as handle:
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
