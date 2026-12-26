"""Protect user exports placed beside a temporary sample project."""

import tempfile
from pathlib import Path


class SampleSession:
    """Retire only unchanged tutorial assets. A user may save other files beside them."""

    def __init__(self) -> None:
        self.directory = Path(tempfile.mkdtemp(prefix="maw-sample-"))
        self._assets = (self.directory / "sample.mosp", self.directory / "sample.mp4")
        self._original: dict[Path, tuple[int, ...]] | None = None

    @staticmethod
    def _revision(path: Path) -> tuple[int, ...]:
        stat = path.lstat()
        return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns

    def ready(self) -> None:
        self._original = {path: self._revision(path) for path in self._assets}

    def cleanup(self) -> None:
        for path in self._assets:
            try:
                # Until ready(), only the launcher has seen this staging directory.
                if self._original is None or self._original[path] == self._revision(path):
                    path.unlink(missing_ok=True)
            except OSError:
                pass
        try:
            self.directory.rmdir()
        except OSError:
            pass  # Exports, replacement files and in-use media must survive.
