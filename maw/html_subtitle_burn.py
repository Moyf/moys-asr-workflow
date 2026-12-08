"""The private PNG input stream for a browser-rendered subtitle burn job."""

from __future__ import annotations

import json
import struct
import threading
import time
from pathlib import Path

from maw.media_jobs import MediaJob

MAX_HTML_FRAME_BYTES = 16 * 1024 * 1024
MAX_HTML_JOB_BYTES = 2 * 1024 * 1024 * 1024
MAX_HTML_STATES = 40_000
PNG_HEADER = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"


def decoded_video_size(ffprobe: Path, job: MediaJob) -> tuple[int, int]:
    result = job.run_command([
        str(ffprobe), "-v", "error", "-select_streams", "v:0", "-show_entries",
        "stream=width,height:stream_side_data=rotation", "-of", "json", str(job.source),
    ])
    if result.returncode != 0:
        raise ValueError("无法读取 HTML 字幕烧录的源视频尺寸")
    try:
        video = json.loads(result.stdout)["streams"][0]
        width, height = int(video["width"]), int(video["height"])
        rotation = next((item["rotation"] for item in video.get("side_data_list", []) if "rotation" in item), 0)
        if int(rotation) % 180 == 90:
            width, height = height, width
        if width > 0 and height > 0:
            return width, height
    except (KeyError, IndexError, TypeError, ValueError):
        pass
    raise ValueError("无法读取 HTML 字幕烧录的源视频尺寸")


class HtmlSubtitleFrames:
    def __init__(self, data: object):
        if not isinstance(data, dict):
            raise ValueError("HTML 字幕图层清单无效")
        width, height = data.get("width"), data.get("height")
        if not all(type(v) is int and 0 < v <= 8192 for v in (width, height)) or width * height > 36_000_000:
            raise ValueError("HTML 字幕画布尺寸超出范围")
        count, states = data.get("count"), data.get("states")
        if (type(count) is not int or not 1 <= count <= MAX_HTML_STATES
                or not isinstance(states, list) or not 2 <= len(states) <= MAX_HTML_STATES):
            raise ValueError("HTML 字幕图层数量超出范围")
        previous = -1
        used = set()
        for state in states:
            if not isinstance(state, list) or len(state) != 2:
                raise ValueError("HTML 字幕图层时间轴无效")
            stamp, frame = state
            if (type(stamp) is not int or not previous < stamp <= 2147483647
                    or type(frame) is not int or not 0 <= frame < count):
                raise ValueError("HTML 字幕图层时间轴无效")
            previous = stamp
            used.add(frame)
        if states[0][0] != 0 or len(used) != count:
            raise ValueError("HTML 字幕图层时间轴不完整")
        self.states = states
        self.count = count
        self.size = (width, height)
        self.received = 0
        self.bytes = 0
        self.last_upload = time.monotonic()
        self.complete = threading.Event()

    @staticmethod
    def filename(index: int) -> str:
        return f"subtitle-{index}.png"

    def write(self, job: MediaJob, index: int, png: bytes) -> None:
        if (len(png) < 33 or not png.startswith(PNG_HEADER)
                or struct.unpack_from(">II", png, 16) != self.size
                or png[24:26] not in (b"\x08\x06", b"\x08\x02")):
            raise ValueError("HTML 字幕图层必须是同尺寸的 PNG")
        with job.manager.lock:
            job.check_cancelled()
            if job.state != "running" or index != self.received or index >= self.count:
                raise ValueError("HTML 字幕图层序号无效，请重新导出")
            if self.bytes + len(png) > MAX_HTML_JOB_BYTES:
                raise ValueError("HTML 字幕图层缓存超过 2 GB")
            with job.hold_directory():
                (job.directory / self.filename(index)).write_bytes(png)
            self.bytes += len(png)
            self.received += 1
            self.last_upload = time.monotonic()
            if self.received == self.count:
                self.complete.set()

    def await_manifest(self, job: MediaJob) -> Path:
        job.update("html-layers")
        while not self.complete.wait(0.2):
            job.check_cancelled()
            with job.manager.lock:
                if time.monotonic() - self.last_upload > 120:
                    raise ValueError("HTML 字幕图层传输超时，请重新导出")
        job.check_cancelled()
        return self.write_manifest(job.directory)

    def write_manifest(self, directory: Path) -> Path:
        # Each still must use a millisecond time base. The image demuxer's
        # default 25 FPS time base otherwise rounds cue boundaries to 40 ms.
        lines = ["ffconcat version 1.0"]
        for index, (stamp, frame) in enumerate(self.states):
            lines.extend((f"file {self.filename(frame)}", "option framerate 1000"))
            if index + 1 < len(self.states):
                duration_ms = self.states[index + 1][0] - stamp
                lines.append(f"duration {duration_ms // 1000}.{duration_ms % 1000:03d}")
        manifest = directory / "subtitle-layers.ffconcat"
        manifest.write_text("\n".join(lines) + "\n", encoding="ascii", newline="\n")
        return manifest
