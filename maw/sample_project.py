"""Create the bundled tutorial and its source-checkout fallback from the same inputs."""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

from maw.gui_platform import creationflags, startupinfo


def render_sample_media(ffmpeg: str | Path, destination: Path) -> None:
    subprocess.run(
        [str(ffmpeg), "-nostdin", "-v", "error", "-f", "lavfi", "-i",
         "color=c=0x173452:s=640x360:r=24:d=7", "-f", "lavfi", "-i",
         "sine=frequency=440:duration=7", "-vf",
         "drawbox=color=0x317663:t=fill:enable='between(t,2,4)',drawbox=color=0x693c72:t=fill:enable='gte(t,4)'",
         "-af", "volume='if(lt(mod(t,2),0.16),0.3,0)':eval=frame",
         "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", str(destination)],
        check=True, timeout=30, startupinfo=startupinfo(), creationflags=creationflags(),
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )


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
