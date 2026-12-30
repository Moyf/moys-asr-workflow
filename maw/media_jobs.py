"""Private, cancellable stream-copy export jobs for the local editor.

The runner receives a control object; paths are chosen by the server, never
by an HTTP client. A slot remains owned until download or disposal finishes.
"""
from __future__ import annotations

import json
import os
import re
import secrets
import signal
import shutil
import stat
import subprocess
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Iterator

from maw.ui_errors import failure_id
from maw.gui_platform import (popen_process_tree, process_group_kwargs,
                              release_process_tree, terminate_process_tree)
from maw.local_log import LocalLogSink
from maw.burn_diagnostics import burn_error_kind, ffmpeg_diagnostic
from maw.native_burn_output import _pin_directory, validate_burn_workspace_parent

MAX_MEDIA_JOB_STDOUT_BYTES = 2 * 1024 * 1024
MAX_MEDIA_JOB_STDERR_BYTES = 64 * 1024
MEDIA_JOB_PIPE_READ_CHARS = 4096
MEDIA_JOB_ADMISSION_TTL = 120
MAX_MEDIA_JOB_ADMISSIONS = 256
# 下载连接的 socket 写超时。取消主路径是 abort_download 立即 shutdown socket，
# 此超时仅是客户端异常消失时的兜底；取 10s 以容忍慢速磁盘/杀软造成的短暂写停顿。
# close() 的退出等待预算跟随该值（+2s 余量），确保「客户端不读体」的死连接也能
# 在预算内自然超时并完成临时文件清理。
MEDIA_JOB_DOWNLOAD_WRITE_TIMEOUT_S = 10

# 失败诊断的按天日志（LocalLogSink 自带脱敏与静默降级）。serve.py 由 Launcher
# 经 TemporaryFile 接管子进程输出且启动成功后不再读取，仅靠 stdout 无法取回；
# 同一份诊断落盘到用户日志目录（maw-YYYY-MM-DD.log），崩溃或退出后仍可查。
_diagnostic_sink_instance: LocalLogSink | None = None


def _diagnostic_sink() -> LocalLogSink:
    global _diagnostic_sink_instance
    if _diagnostic_sink_instance is None:
        _diagnostic_sink_instance = LocalLogSink()
    return _diagnostic_sink_instance


class MediaJobCancelled(RuntimeError):
    pass


class MediaJobBusy(RuntimeError):
    pass


class MediaJobUnavailable(RuntimeError):
    pass


class MediaJob:
    def __init__(self, manager, source: Path, binding: tuple[int, str], intervals, *, output_extension=None,
                 temp_root: Path | None = None):
        self.manager = manager
        self.id = secrets.token_urlsafe(24)
        self.source = source
        self.binding = binding
        self.intervals = tuple(intervals)
        if temp_root is not None:
            validate_burn_workspace_parent(temp_root)
        self.directory = Path(tempfile.mkdtemp(
            prefix="maw-media-job-", dir=temp_root if temp_root is not None else manager.temp_root,
        ))
        self.directory_identity = self.directory.lstat() if temp_root is not None else None
        self.output = self.directory / ("restructured" + (output_extension or source.suffix.lower()))
        self.state = "running"
        self.stage = "preparing"
        self.progress = None
        self.error = None
        self.error_id = ""
        self.error_details = None
        self.cancelled = threading.Event()
        self.process = None
        self.thread = None
        self.disposed = False
        self.cleanup_error = None
        self.cleanup_error_details = None
        self.timer = None
        self.abort_download = None
        self.disposed_event = threading.Event()
        self.no_output = False
        self.native_burn = None
        self.native_burn_output = None
        self.native_burn_save_done: threading.Event | None = None
        self.burn_diagnostic: dict | None = None
        self.html_subtitle_frames = None

    def begin_burn_attempt(self, encoder: str) -> None:
        with self.manager.lock:
            self.update("burning")
            self.burn_diagnostic["encoder"] = encoder

    def record_burn_attempt(self, attempt: dict) -> None:
        with self.manager.lock:
            self.burn_diagnostic["attempts"].append(attempt)

    def check_cancelled(self):
        if self.cancelled.is_set():
            raise MediaJobCancelled("媒体重组已停止")

    def check_directory(self) -> None:
        if self.directory_identity is None:
            return
        try:
            current = self.directory.lstat()
            if stat.S_ISDIR(current.st_mode) and os.path.samestat(self.directory_identity, current):
                return
        except FileNotFoundError:
            pass
        raise MediaJobUnavailable("烧录任务目录已变更，请重新导出")

    @contextmanager
    def hold_directory(self) -> Iterator[None]:
        self.check_directory()
        if self.directory_identity is not None and os.name == "nt":
            identity = (self.directory_identity.st_dev, self.directory_identity.st_ino)
            with _pin_directory(self.directory, identity):
                yield
        else:
            yield

    def remove_directory(self) -> None:
        if self.directory_identity is None:
            shutil.rmtree(self.directory)
            return
        # Source-adjacent workspaces only contain this flat job's artifacts.
        with self.hold_directory():
            for artifact in self.directory.iterdir():
                artifact.unlink(missing_ok=True)
        self.check_directory()
        self.directory.rmdir()

    def update(self, stage: str, progress: float | None = None):
        with self.manager.lock:
            self.check_cancelled()
            self.stage = stage
            self.progress = None if progress is None else max(0, min(1, progress))

    def complete_without_output(self):
        """Publish a planned no-file result; the runner still owns cleanup."""
        with self.manager.lock:
            self.check_cancelled()
            self.no_output = True
            self.state = "completed"
            self.stage = "no-output"
            self.progress = 1

    def snapshot(self):
        with self.manager.lock:
            return {"ok": True, "jobId": self.id, "state": self.state,
                    "stage": self.stage, "progress": self.progress,
                    "bindingGeneration": self.binding[0], "sourceMediaId": self.binding[1],
                    **({"messageId": self.error_id, "args": []} if self.error_id else {}),
                    "error": self.error, "errorDetails": self.error_details,
                    "cleanupError": self.cleanup_error, "cleanupErrorDetails": self.cleanup_error_details,
                    "cleanupComplete": self.disposed,
                    **({"burnDiagnostic": {**self.burn_diagnostic,
                        "attempts": [dict(attempt) for attempt in self.burn_diagnostic["attempts"]]}}
                       if self.burn_diagnostic is not None else {}),
                    **({"noOutput": True} if self.no_output else {})}

    def run_command(self, command, *, timeout=120, duration_ms=None, cwd=None, on_stderr=None):
        """Drain both pipes while observing cancellation and FFmpeg progress."""
        self.check_cancelled()
        if on_stderr is not None and not callable(on_stderr):
            raise TypeError("on_stderr must be callable")
        process = popen_process_tree(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   text=True, encoding="utf-8", errors="replace", cwd=cwd,
                                   **process_group_kwargs())
        with self.manager.lock:
            self.process = process
        stdout, stderr = [], []
        output_overflow = threading.Event()
        observer_errors = []
        observer_failed = threading.Event()

        def drain(pipe, target, progress=False):
            retained_bytes = 0
            while line := pipe.readline(MEDIA_JOB_PIPE_READ_CHARS):
                # Inspect every bounded chunk before the diagnostic tail evicts
                # it. Observer failures belong to the controlling thread: keep
                # draining until that thread terminates and reaps the process.
                if not progress and on_stderr is not None and not observer_failed.is_set():
                    try:
                        on_stderr(line)
                    except Exception as error:
                        observer_errors.append(error)
                        observer_failed.set()
                # readline(size) bounds even a single line without a newline.
                # FFmpeg progress is consumed live rather than retained for hours.
                if progress and duration_ms and line.startswith("out_time_us="):
                    try:
                        value = int(line.partition("=")[2]) / (duration_ms * 1000)
                        with self.manager.lock:
                            if not self.cancelled.is_set():
                                self.progress = max(0, min(0.99, value))
                    except (ValueError, OverflowError):
                        pass
                if progress and duration_ms:
                    continue
                size = len(line.encode("utf-8"))
                if progress:
                    if output_overflow.is_set():
                        continue
                    if retained_bytes + size > MAX_MEDIA_JOB_STDOUT_BYTES:
                        output_overflow.set()
                        continue
                target.append(line)
                retained_bytes += size
                if not progress:
                    while retained_bytes > MAX_MEDIA_JOB_STDERR_BYTES:
                        retained_bytes -= len(target.pop(0).encode("utf-8"))

        readers = [threading.Thread(target=drain, args=(process.stdout, stdout, True), daemon=True),
                   threading.Thread(target=drain, args=(process.stderr, stderr), daemon=True)]
        for reader in readers:
            reader.start()
        deadline = time.monotonic() + timeout
        try:
            while process.poll() is None:
                self.check_cancelled()
                if observer_failed.is_set():
                    raise observer_errors[0]
                if output_overflow.is_set():
                    raise RuntimeError("媒体进程标准输出超过安全大小上限")
                if time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(command, timeout)
                self.cancelled.wait(0.05)
            self.check_cancelled()
        finally:
            # A child can exit while its descendants still own the pipe handles.
            # These commands invoke FFmpeg/FFprobe directly, so use the Windows
            # job first. A taskkill scan can exceed the cancel deadline under load.
            terminate_process_tree(process, prefer_registered_job=True)
            if os.name != "nt":
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            process.wait()
            for reader in readers:
                reader.join(timeout=5)
            for pipe, reader in zip((process.stdout, process.stderr), readers):
                if not reader.is_alive():
                    pipe.close()
            release_process_tree(process)
            with self.manager.lock:
                self.process = None
            if any(reader.is_alive() for reader in readers):
                raise RuntimeError("无法关闭媒体进程输出")
        if observer_failed.is_set():
            raise observer_errors[0]
        if output_overflow.is_set():
            # FFprobe JSON is never silently truncated and then parsed.
            raise RuntimeError("媒体进程标准输出超过安全大小上限")
        return subprocess.CompletedProcess(command, process.returncode, "".join(stdout), "".join(stderr))


class MediaJobManager:
    def __init__(self, slot: threading.Lock | None = None, *, ready_timeout=1800, temp_root=None):
        self.lock = threading.RLock()
        self.slot = slot or threading.Lock()
        self.jobs = {}
        self.active = None
        self.ready_timeout = ready_timeout
        self.temp_root = temp_root
        self.closed = False
        self.admissions = {}

    @staticmethod
    def validate_admission_token(token):
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", token):
            raise ValueError("媒体任务取消标识无效")

    def _prune_admissions(self):
        now = time.monotonic()
        for token, (expires, job_id) in list(self.admissions.items()):
            job = self.jobs.get(job_id)
            if expires <= now and (job is None or job.disposed):
                del self.admissions[token]

    def _require_admission_capacity(self):
        if len(self.admissions) >= MAX_MEDIA_JOB_ADMISSIONS:
            raise MediaJobBusy("媒体任务取消记录已满，请稍后重试")

    def cancel_admission(self, token, *, authorize=None):
        """Cancel an admitted job or remember cancellation before admission."""
        self.validate_admission_token(token)
        with self.lock:
            self._prune_admissions()
            record = self.admissions.get(token)
            if record is not None and record[1] is not None:
                job = self.jobs.get(record[1])
                if job is not None:
                    if job.native_burn is not None and authorize is None:
                        raise PermissionError("烧录任务取消请求无效")
                    if authorize is not None:
                        authorize(job)
                    return self.cancel(job.id)
            if record is None:
                self._require_admission_capacity()
            self.admissions[token] = (time.monotonic() + MEDIA_JOB_ADMISSION_TTL, None)
            return {"ok": True, "state": "cancelled", "cleanupComplete": True}

    def start(self, source: Path, binding: tuple[int, str], intervals,
              runner: Callable[[MediaJob], object], *, output_extension: str | None = None,
              admission_token: str | None = None, temp_root: Path | None = None) -> MediaJob:
        with self.lock:
            if admission_token is not None:
                self.validate_admission_token(admission_token)
                self._prune_admissions()
                record = self.admissions.get(admission_token)
                if record is not None:
                    if record[1] is None:
                        raise MediaJobCancelled("媒体重组已停止")
                    raise MediaJobBusy("此媒体任务已经接纳，请勿重复提交")
                self._require_admission_capacity()
            if output_extension is not None and (not isinstance(output_extension, str)
                    or not output_extension.startswith(".") or not output_extension[1:].isalnum()):
                raise ValueError("输出文件扩展名无效")
            if self.closed:
                raise MediaJobUnavailable("媒体任务服务已关闭")
            if self.active and self.active.cleanup_error:
                self._dispose(self.active)
            if not self.slot.acquire(blocking=False):
                raise MediaJobBusy("另一个媒体导出任务正在进行，请完成或停止后再试")
            try:
                job = MediaJob(self, source, binding, intervals, output_extension=output_extension,
                               temp_root=temp_root)
            except BaseException:
                self.slot.release()
                raise
            # Keep bounded terminal diagnostics; no active job is evicted.
            for key in list(self.jobs)[:-31]:
                if self.jobs[key].disposed:
                    del self.jobs[key]
            self.jobs[job.id] = job
            self.active = job
            if admission_token is not None:
                self.admissions[admission_token] = (time.monotonic() + MEDIA_JOB_ADMISSION_TTL, job.id)

            def work():
                try:
                    job.check_cancelled()
                    with job.hold_directory():
                        runner(job)
                    with self.lock:
                        job.check_cancelled()
                        if job.no_output:
                            self._dispose(job)
                            return
                        job.state = "ready"
                        job.stage = "ready"
                        job.progress = 1
                        job.timer = threading.Timer(self.ready_timeout, self._expire_ready, args=(job.id,))
                        job.timer.daemon = True
                        job.timer.start()
                except MediaJobCancelled:
                    with self.lock:
                        job.state = "cancelled"
                        self._dispose(job)
                except Exception as error:
                    with self.lock:
                        job.state = "cancelled" if job.cancelled.is_set() else "failed"
                        job.error = None if job.cancelled.is_set() else str(error)[-4000:]
                        job.error_id = failure_id(error, "system.media") if job.error else ""
                        job.error_details = None if job.cancelled.is_set() else getattr(error, "details", None)
                        if job.burn_diagnostic is not None and job.error:
                            kind = getattr(error, "kind", None) or burn_error_kind(error) or burn_error_kind(error.__cause__)
                            job.burn_diagnostic["failure"] = {
                                "type": type(error).__name__, "kind": kind, "stage": job.stage,
                            }
                            if isinstance(job.error_details, str):
                                job.burn_diagnostic["failure"].update(ffmpeg_diagnostic(job.error_details))
                            # Free-form burn errors can echo subtitles, filenames or command lines.
                            if isinstance(error, OSError):
                                job.error = {
                                    "disk-full": "烧录临时目录空间不足，请释放空间后重试",
                                    "permission": "无法访问烧录文件，请检查文件权限",
                                }.get(kind, "烧录文件读写失败")
                            job.error_details = None
                        if job.error_details:
                            job.error_details = str(job.error_details)[-4000:]
                        # Do not publish the terminal state before attempting disposal.
                        # Keep the state transition and cleanup under one lock.
                        self._dispose(job)
                    # Bounded diagnostics; cancellation carries no error and stays silent.
                    if job.error and job.burn_diagnostic is None:
                        diagnostics = f"[MAW media-job {job.id}] failed at stage={job.stage}: {job.error}"
                        if job.error_details:
                            diagnostics += "\n" + str(job.error_details)[-2000:]
                        _diagnostic_sink().write_text(diagnostics, label="media-job")
                        print(diagnostics, flush=True)
                finally:
                    job.html_subtitle_frames = None
                    report = job.burn_diagnostic
                    if report and not job.cancelled.is_set() and (job.error or len(report["attempts"]) > 1):
                        diagnostics = f"[MAW media-job {job.id}] " + json.dumps(report, ensure_ascii=False)
                        _diagnostic_sink().write_text(diagnostics, label="media-job")
                        print(diagnostics, flush=True)

            job.thread = threading.Thread(target=work, name="maw-media-" + job.id, daemon=True)
            job.thread.start()
            return job

    def get(self, job_id: str) -> MediaJob:
        with self.lock:
            if job_id not in self.jobs:
                raise MediaJobUnavailable("媒体任务不存在或已过期")
            return self.jobs[job_id]

    def _expire_ready(self, job_id: str):
        with self.lock:
            job = self.jobs.get(job_id)
            # Timer.cancel cannot stop a callback already waiting for this lock.
            if job is not None and job.state == "ready":
                self.cancel(job_id)

    def cancel(self, job_id: str):
        with self.lock:
            job = self.get(job_id)
            if job.state in {"completed", "failed", "cancelled"}:
                if not job.disposed:
                    self._dispose(job)
                return job.snapshot()
            if job.native_burn_output is not None:
                return job.snapshot()  # Already published; saving still owns stage cleanup.
            job.cancelled.set()
            if job.state == "ready":
                job.state = "cancelled"
                self._dispose(job)
            else:
                job.state = "cancelling"
                if job.abort_download:
                    try:
                        job.abort_download()
                    except OSError:
                        pass
            return job.snapshot()

    def begin_download(self, job_id: str, *, abort_download: Callable[[], object] | None = None) -> MediaJob:
        with self.lock:
            job = self.get(job_id)
            if job.state != "ready":
                raise MediaJobUnavailable("媒体任务尚未完成或已停止")
            job.check_cancelled()
            job.check_directory()
            # Registration and download admission are atomic with cancellation.
            job.abort_download = abort_download
            job.state = "downloading"
            job.stage = "downloading"
            if job.timer:
                job.timer.cancel()
            return job

    def finish_download(self, job: MediaJob, *, success: bool):
        with self.lock:
            job.state = "cancelled" if job.cancelled.is_set() or not success else "completed"
            self._dispose(job)

    def _dispose(self, job):
        if job.disposed:
            return
        if job.timer:
            job.timer.cancel()
        try:
            job.remove_directory()
        except (OSError, ValueError, MediaJobUnavailable) as error:
            job.state = "failed"
            job.cleanup_error = "临时导出文件尚未清理，请重试停止任务"
            job.cleanup_error_details = str(error)[-4000:]
            # Do not admit another task while private output still exists.
            # A subsequent cancel/start/close retries disposal.
            return
        job.cleanup_error = None
        job.cleanup_error_details = None
        job.disposed = True
        job.abort_download = None
        if self.active is job:
            self.active = None
            self.slot.release()
        job.disposed_event.set()

    def close(self):
        with self.lock:
            self.closed = True
            job = self.active
            native_save_done = job.native_burn_save_done if job else None
            if job:
                self.cancel(job.id)
        # Native saves have no socket to abort. A filesystem write, fsync or
        # stage cleanup may block longer than the browser download timeout.
        if native_save_done is not None:
            native_save_done.wait()
        if job and job.thread:
            job.thread.join(timeout=MEDIA_JOB_DOWNLOAD_WRITE_TIMEOUT_S + 2)
        if job and not job.disposed_event.wait(timeout=MEDIA_JOB_DOWNLOAD_WRITE_TIMEOUT_S + 2):
            raise MediaJobUnavailable(job.cleanup_error or "媒体任务关闭后尚未完成输出清理")
