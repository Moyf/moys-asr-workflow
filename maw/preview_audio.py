"""Temporary, binding-scoped alternate audio previews. Never an export source."""

from __future__ import annotations

import json
import math
import re
import secrets
import subprocess
import tempfile
from collections.abc import Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event, RLock, Timer
from typing import Any

from maw.gui_platform import creationflags, startupinfo
from maw.media import probe_audio_tracks
from maw.media_identity import FileRevision, file_revision
from maw.waveform import WaveformError, extract_waveform

PREVIEW_AUDIO_URL = "/api/preview-audio"
MAX_VARIANTS = 8
MAX_CACHE_BYTES = 4 * 1024**3
BUILD_TIMEOUT = 20 * 60
_JOB_ID = re.compile(r"[A-Za-z0-9_-]{32}")

Binding = tuple[int, str]


class PreviewAudioError(RuntimeError):
    """A safe error string for the local UI."""


class PreviewAudioStale(PreviewAudioError):
    pass


class PreviewAudioMissing(PreviewAudioError):
    pass


class PreviewAudioCapacity(PreviewAudioError):
    pass


def _revision(path: Path) -> FileRevision:
    try:
        return file_revision(path)
    except OSError as error:
        raise PreviewAudioStale("源媒体已变化，请重新打开工程。") from error


@dataclass(frozen=True, slots=True)
class PreviewAudioSource:
    original: Path
    player: Path
    is_video: bool
    default_track: int
    peaks_per_second: int | None

    def signature(self) -> tuple[FileRevision, FileRevision]:
        original = _revision(self.original)
        return original, original if self.original == self.player else _revision(self.player)


@dataclass(slots=True)
class _Job:
    id: str
    track: int
    source: PreviewAudioSource
    signature: tuple[FileRevision, FileRevision]
    status: str = "pending"
    progress: float = 0
    stage: str = "copying"
    error: str | None = None
    waveform: dict[str, Any] | None = None
    directory: tempfile.TemporaryDirectory[str] | None = None
    asset: Path | None = None
    size: int = 0
    readers: int = 0
    cancelled: Event = field(default_factory=Event)
    process: subprocess.Popen[str] | subprocess.Popen[bytes] | None = None
    future: Future[None] | None = None

    def payload(self) -> dict:
        result = {
            "ok": True, "jobId": self.id, "audioTrack": self.track, "status": self.status,
            "progress": self.progress, "stage": self.stage,
        }
        if self.status == "ready":
            result["mediaUrl"] = f"/media?previewAudio={self.id}"
            result["waveformUrl"] = f"{PREVIEW_AUDIO_URL}/{self.id}/waveform"
        if self.error is not None:
            result["error"] = self.error
        return result


def _preview_format(source: PreviewAudioSource, ffprobe: Path) -> tuple[str, float | None]:
    suffix = ".mp4" if source.is_video else ".m4a"
    try:
        result = subprocess.run(
            [str(ffprobe), "-v", "error", "-select_streams", "V:0",
             "-show_entries", "format=duration:stream=codec_name", "-of", "json", str(source.player)],
            capture_output=True, timeout=10, check=True, startupinfo=startupinfo(), creationflags=creationflags(),
        )
        info = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        info = {}
    # Match the first non-cover video selected by -map 0:V:0. MP4 cannot
    # carry VP8, even when the player can decode the original picture.
    codec = next((stream.get("codec_name") for stream in info.get("streams", [])), None)
    if source.is_video and (codec == "vp8" or (not codec and source.player.suffix.lower() == ".webm")):
        suffix = ".webm"
    try:
        duration = float(info["format"]["duration"])
    except (ValueError, KeyError, TypeError):
        return suffix, None
    return suffix, duration if duration > 0 and math.isfinite(duration) else None


def _command(job: _Job, ffmpeg: Path, output: Path, duration: float | None) -> list[str]:
    source = job.source
    args = [
        str(ffmpeg), "-nostdin", "-hide_banner", "-loglevel", "error", "-xerror",
        "-progress", "pipe:1", "-stats_period", "0.1", "-nostats", "-i", str(source.player if source.is_video else source.original),
    ]
    separate_audio = source.is_video and source.original != source.player
    if separate_audio:
        args.extend(("-i", str(source.original)))
    if source.is_video:
        # Copy the original picture packets. Do not perform a hidden video encode.
        args.extend(("-map", "0:V:0?", "-c:v", "copy"))
    audio_filter = "aresample=first_pts=0"
    if duration is not None:
        # A shorter alternate audio track must not shorten the player's
        # seek range. Pad silence to the observed container length.
        audio_filter += f",apad=whole_dur={duration:.6f}"
    args.extend((
        "-map", f"{int(separate_audio)}:a:{job.track}", "-map_metadata", "-1", "-map_chapters", "-1",
        "-b:a", "160k", "-af", audio_filter, "-disposition:a:0", "default",
    ))
    if output.suffix == ".webm":
        args.extend(("-c:a", "libopus", "-ar", "48000"))
    else:
        args.extend(("-c:a", "aac", "-movflags", "+faststart"))
    args.append(str(output))
    return args


class PreviewAudioManager:
    """One worker, bounded retained variants, no eviction from a live player."""

    def __init__(self) -> None:
        self.lock = RLock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="preview-audio")
        self.binding: Binding | None = None
        self.signature: tuple[FileRevision, FileRevision] | None = None
        self.tracks: list[dict] | None = None
        self.jobs: dict[str, _Job] = {}
        self.closed = False

    def _cleanup_locked(self, job: _Job) -> None:
        if job.readers == 0 and job.process is None and job.directory is not None:
            directory, job.directory = job.directory, None
            try:
                directory.cleanup()
            except OSError:
                # Antivirus or indexing may transiently hold Windows preview
                # files. A cleanup issue must not stop a project switch.
                pass

    def _cancel_locked(self, job: _Job) -> None:
        job.cancelled.set()
        if job.future is not None:
            job.future.cancel()
        if job.process is not None and job.process.poll() is None:
            try:
                job.process.kill()
            except OSError:
                pass
        if job.status != "pending":
            self._cleanup_locked(job)

    def _reset_locked(self) -> None:
        for job in self.jobs.values():
            self._cancel_locked(job)
        self.jobs.clear()
        self.signature = None
        self.tracks = None

    def bind(self, binding: Binding) -> None:
        with self.lock:
            self._reset_locked()
            self.binding = binding

    def close(self) -> None:
        with self.lock:
            if self.closed:
                return
            self.closed = True
            self._reset_locked()
        self.executor.shutdown(wait=False, cancel_futures=True)

    def _check_binding_locked(self, binding: Binding, source: PreviewAudioSource) -> tuple[FileRevision, FileRevision]:
        if self.closed or binding != self.binding:
            raise PreviewAudioStale("工程已切换，请重新选择预览音轨。")
        try:
            signature = source.signature()
        except PreviewAudioStale:
            self._reset_locked()
            raise
        if self.signature is not None and signature != self.signature:
            self._reset_locked()
            self.binding = None
            raise PreviewAudioStale("源媒体已变化，请重新打开工程。")
        self.signature = signature
        return signature

    def list_tracks(self, binding: Binding, source: PreviewAudioSource, ffprobe: Path) -> dict:
        with self.lock:
            signature = self._check_binding_locked(binding, source)
            cached = self.tracks
        if cached is None:
            tracks = probe_audio_tracks(source.original, ffprobe_path=ffprobe)
            if tracks is None:
                raise PreviewAudioError("无法读取源媒体的音轨，请检查原文件和 FFprobe。")
            cached = [{
                "index": t["audio_index"], "title": t["title"][:256], "language": t["language"][:32],
                "codec": t["codec"][:32], "channels": t["channels"], "default": t["default"],
            } for t in tracks]
            with self.lock:
                if self._check_binding_locked(binding, source) != signature:
                    raise PreviewAudioStale("源媒体已变化，请重新打开工程。")
                self.tracks = cached
        actual_default = next((t["index"] for t in cached if t["default"]), None)
        if actual_default is None:
            actual_default = source.default_track if source.default_track < len(cached) else 0
        return {"ok": True, "tracks": cached, "defaultTrack": actual_default}

    def start(self, binding: Binding, source: PreviewAudioSource, track: int,
              ffmpeg: Path, ffprobe: Path) -> dict:
        with self.lock:
            signature = self._check_binding_locked(binding, source)
        tracks = self.list_tracks(binding, source, ffprobe)["tracks"]
        if type(track) is not int or not 0 <= track < len(tracks):
            raise ValueError("预览音轨无效。")
        with self.lock:
            if self._check_binding_locked(binding, source) != signature:
                raise PreviewAudioStale("源媒体已变化，请重新打开工程。")
            for key, job in list(self.jobs.items()):
                if job.track == track:
                    if job.status != "failed":
                        return job.payload()
                    self.jobs.pop(key)
            if len(self.jobs) >= MAX_VARIANTS:
                raise PreviewAudioCapacity("已达到本次工程的音轨预览缓存上限。重新打开工程后可继续。")
            new_job = _Job(secrets.token_urlsafe(24), track, source, signature)
            self.jobs[new_job.id] = new_job
            new_job.future = self.executor.submit(self._build, new_job, ffmpeg, ffprobe)
            return new_job.payload()

    def _process(self, job: _Job, process: subprocess.Popen[str] | subprocess.Popen[bytes]) -> None:
        with self.lock:
            job.process = process
            if job.cancelled.is_set():
                self._cancel_locked(job)

    def _expire(self, job: _Job) -> None:
        with self.lock:
            if job.status == "pending":
                self._cancel_locked(job)

    def _build(self, job: _Job, ffmpeg: Path, ffprobe: Path) -> None:
        timer = Timer(BUILD_TIMEOUT, self._expire, args=(job,))
        timer.daemon = True
        timer.start()
        try:
            with self.lock:
                if job.cancelled.is_set():
                    return
                limit = MAX_CACHE_BYTES - sum(other.size for other in self.jobs.values())
                if limit <= 0:
                    raise PreviewAudioCapacity("已达到预览缓存空间上限。重新打开工程后可继续。")
                job.directory = tempfile.TemporaryDirectory(prefix="maw-preview-audio-")
                directory = Path(job.directory.name)
            suffix, duration = _preview_format(job.source, ffprobe)
            output = directory / ("preview" + suffix)
            if job.cancelled.is_set():
                return
            oversize = False
            with subprocess.Popen(
                _command(job, ffmpeg, output, duration), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, encoding="utf-8", errors="replace",
                startupinfo=startupinfo(), creationflags=creationflags(),
            ) as process:
                self._process(job, process)
                assert process.stdout is not None
                for line in process.stdout:
                    key, _, value = line.partition("=")
                    try:
                        count = int(value)
                    except ValueError:
                        continue
                    if key == "total_size" and count > limit:
                        # -fs may return success with a truncated result. Stop
                        # explicitly instead; check the final faststart size too.
                        oversize = True
                        if process.poll() is None:
                            process.kill()
                    elif duration and key == "out_time_us":
                        with self.lock:
                            job.progress = max(job.progress, min(0.9, 0.9 * count / (duration * 1_000_000)))
                code = process.wait()
            with self.lock:
                job.process = None
            if job.cancelled.is_set():
                return
            size = output.stat().st_size if output.is_file() else 0
            if oversize or size > limit:
                raise PreviewAudioCapacity("此音轨的预览超过剩余缓存空间，未生成截断的结果。")
            if code or not size:
                raise PreviewAudioError("无法为此音轨准备预览。请检查源媒体格式或更换音轨。")
            waveform: dict[str, Any] | None = None
            if job.source.peaks_per_second is not None:
                with self.lock:
                    job.stage = "waveform"
                    job.progress = 0.9
                waveform = extract_waveform(
                    output, peaks_per_second=job.source.peaks_per_second, ffmpeg_bin=str(ffmpeg),
                    on_process=lambda process: self._process(job, process),
                )
                waveform["audio_track"] = job.track
            with self.lock:
                job.process = None
                if job.cancelled.is_set():
                    return
                if job.source.signature() != job.signature:
                    raise PreviewAudioStale("源媒体已变化，请重新打开工程。")
                job.asset, job.waveform, job.size = output, waveform, size
                job.status, job.progress, job.stage = "ready", 1, "ready"
        except (OSError, ValueError, WaveformError, PreviewAudioError, subprocess.SubprocessError) as error:
            with self.lock:
                job.error = (str(error) if isinstance(error, PreviewAudioError)
                             else "无法准备音轨预览或波形，请检查源文件与可用磁盘空间。")
                job.status = "failed"
        finally:
            timer.cancel()
            with self.lock:
                job.process = None
                if job.cancelled.is_set() or job.status != "ready":
                    job.error = job.error or "音轨预览超时或已停止，请重试。"
                    job.status = "failed"
                    self._cleanup_locked(job)

    def _job_locked(self, job_id: str) -> _Job:
        job = self.jobs.get(job_id) if _JOB_ID.fullmatch(job_id) else None
        if job is None:
            raise PreviewAudioMissing("音轨预览已失效，请重新选择。")
        try:
            signature = job.source.signature()
        except PreviewAudioStale:
            self._reset_locked()
            raise
        if signature != job.signature:
            self._reset_locked()
            raise PreviewAudioStale("源媒体已变化，请重新打开工程。")
        return job

    def status(self, job_id: str) -> dict:
        with self.lock:
            return self._job_locked(job_id).payload()

    def waveform(self, job_id: str) -> dict:
        with self.lock:
            job = self._job_locked(job_id)
            if job.status != "ready":
                raise PreviewAudioMissing("音轨预览尚未就绪。")
            return {"ok": True, "waveform": job.waveform}

    @contextmanager
    def media(self, job_id: str) -> Iterator[Path]:
        with self.lock:
            job = self._job_locked(job_id)
            if job.status != "ready" or job.asset is None:
                raise PreviewAudioMissing("音轨预览尚未就绪。")
            job.readers += 1
        try:
            yield job.asset
        finally:
            with self.lock:
                job.readers -= 1
                if job.cancelled.is_set():
                    self._cleanup_locked(job)
