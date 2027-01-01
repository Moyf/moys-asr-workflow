"""User-installed CrispASR CPU and matching Cohere Nano Q8 GGUF for Windows x64."""

from __future__ import annotations

import hashlib
import os
import platform
import re
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from pathlib import Path

from maw.alignment_models import resolve_model_cache_root
from maw.app_paths import default_app_data_root
from maw.cohere_gguf_worker import recognize as _recognize
from maw.gui_platform import creationflags, startupinfo
from maw.local_runtime import LocalRuntimeStatus
from maw.runtimes.local_spec import LocalRuntimeCancelled, LocalRuntimeError

# MIT CLI release; keep the included license and third-party notices alongside
# the executable. GGUF conversion by CrispASR's maintainer, Apache-2.0.
VERSION = "0.8.57"
ARCHIVE_STEM = "crispasr-windows-x86_64-cpu-legacy"
ARCHIVE_URL = f"https://github.com/CrispStrobe/CrispASR/releases/download/v{VERSION}/{ARCHIVE_STEM}.zip"
ARCHIVE_SIZE = 9_311_363
ARCHIVE_HASH = "58bc5caa5c41ebb96d5ef6ec34777b071882e203669b501acc0d445ea3f12e01"
BUNDLE = {"LICENSE": 1206, "THIRD_PARTY_NOTICES.txt": 54234, "crispasr.exe": 20616192}
MODEL_REVISION = "3288e3c84a0c6deb017035da4ff25406c2874f4e"
MODEL_FILE = "cohere-transcribe-2-nano-q8_0.gguf"
MODEL_URL = f"https://huggingface.co/cstr/cohere-transcribe-2.0-nano-GGUF/resolve/{MODEL_REVISION}/{MODEL_FILE}"
MODEL_SIZE = 504_498_240
MODEL_HASH = "190d17c4cc5eb57cea55d4b8dae41ec1c033c6f7e8a7bd1efcd526d0cc4e9037"


def _supported() -> bool:
    return sys.platform == "win32" and platform.machine().lower() in {"amd64", "x86_64"}


def default_runtime_root() -> Path:
    return default_app_data_root() / "local-runtime-cohere-nano-gguf" / VERSION


def runtime_python_path(root=None) -> Path:
    # This adapter doesn't install any Python. The shared status field is the executable.
    return Path(root or default_runtime_root()) / "crispasr.exe"


def managed_runtime_status(model_cache_root=None) -> LocalRuntimeStatus:
    root = default_runtime_root()
    executable = runtime_python_path(root)
    cache = str(resolve_model_cache_root(model_cache_root))
    if not _supported():
        return LocalRuntimeStatus("unsupported", False, str(root), "", cache, "Nano GGUF CPU 需要 Windows x64。", VERSION)
    try:
        ready = all((root / name).is_file() and (root / name).stat().st_size == size for name, size in BUNDLE.items())
    except OSError:
        ready = False
    return LocalRuntimeStatus(
        "ready" if ready else "missing", ready, str(root), str(executable) if ready else "", cache,
        "Nano GGUF CPU 运行环境已就绪。" if ready else "请先安装 Nano GGUF CPU 运行环境。", VERSION,
    )


def _check_cancel(cancel_event) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise LocalRuntimeCancelled("Nano GGUF 准备已取消。")


def _fetch(url, destination, expected_size, sha256, progress, cancel_event) -> None:
    _check_cancel(cancel_event)
    digest = hashlib.sha256()
    count = 0
    progress(0, expected_size)
    with urllib.request.urlopen(url, timeout=30) as response, destination.open("xb") as out:
        while data := response.read(1024 * 1024):
            _check_cancel(cancel_event)
            count += len(data)
            if count > expected_size:
                raise LocalRuntimeError("Nano GGUF 下载文件超出预期大小。")
            digest.update(data)
            out.write(data)
            progress(count, expected_size)
    if count != expected_size or digest.hexdigest() != sha256:
        raise LocalRuntimeError("Nano GGUF 下载校验失败，请重试。")
    _check_cancel(cancel_event)


def _unpack(archive, directory) -> None:
    # No extractall: only fixed filenames from a pinned archive can be written.
    with zipfile.ZipFile(archive) as bundle:
        for name, size in BUNDLE.items():
            info = bundle.getinfo(f"{ARCHIVE_STEM}/{name}")
            if info.file_size != size:
                raise LocalRuntimeError(f"CrispASR 包格式异常：{name}")
            with bundle.open(info) as content:
                (directory / name).write_bytes(content.read(size + 1))


def _verify_executable(executable: Path) -> None:
    try:
        check = subprocess.run(
            [str(executable), "--version"], capture_output=True, stdin=subprocess.DEVNULL,
            encoding="utf-8", errors="replace", timeout=15, cwd=executable.parent,
            startupinfo=startupinfo(), creationflags=creationflags(),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise LocalRuntimeError(f"无法启动 Nano GGUF CPU 运行环境：{exc}") from exc
    if check.returncode:
        raise LocalRuntimeError(
            f"Nano GGUF CPU 自检失败（0x{check.returncode & 0xffffffff:08X}）。"
            "请安装 Microsoft Visual C++ x64 Redistributable；Windows N 还需要 Media Feature Pack。"
        )
    # The pinned release emits a multi-line build-information report instead
    # of the legacy one-line banner. Match complete version fields only.
    version = re.escape(VERSION)
    output = f"{check.stdout}\n{check.stderr}"
    if not any(
        re.fullmatch(rf"\s*version\s*:\s*{version}\s*", line)
        or re.fullmatch(rf"\s*crispasr {version}(?: \[backends: [^\]]+\])?\s*", line)
        for line in output.splitlines()
    ):
        raise LocalRuntimeError(f"Nano GGUF CPU 自检版本不匹配：需要 CrispASR {VERSION}。")


def install_local_runtime(*, on_event=None, cancel_event=None, repair=False, model_cache_root=None):
    status = managed_runtime_status(model_cache_root)
    if status.status == "unsupported":
        raise LocalRuntimeError(status.detail)
    _check_cancel(cancel_event)
    if status.ready and not repair:
        return status
    root = default_runtime_root()
    root.mkdir(parents=True, exist_ok=True)
    def report(done, total):
        if on_event:
            on_event(f"正在准备 Nano GGUF CPU 运行环境：{done}/{total} 字节", int(100 * done / total), "download")
    with tempfile.TemporaryDirectory(prefix=".stage-", dir=root) as folder:
        staging = Path(folder)
        archive = staging / "runtime.zip"
        _fetch(ARCHIVE_URL, archive, ARCHIVE_SIZE, ARCHIVE_HASH, report, cancel_event)
        _unpack(archive, staging)
        _check_cancel(cancel_event)
        _verify_executable(staging / "crispasr.exe")
        _check_cancel(cancel_event)
        # Publish executable last, after validating all entries.
        for name in BUNDLE:
            os.replace(staging / name, root / name)
    if on_event:
        on_event("Nano GGUF CPU 运行环境已安装。", 100, "done")
    return managed_runtime_status(model_cache_root)


def recover_local_runtime_install() -> bool:
    # No 'installing' manifest is written. A failed staging operation cannot
    # claim readiness or change a previously installed executable.
    return False


def model_cache_file(model_cache_root=None) -> Path:
    return resolve_model_cache_root(model_cache_root) / "cohere-nano-gguf" / MODEL_REVISION / MODEL_FILE


def _model_file(path) -> Path:
    path = Path(path)
    return path / MODEL_FILE if path.is_dir() else path


def is_nano_model(path) -> bool:
    if not path:
        return False
    try:
        path = _model_file(path)
        if path.stat().st_size != MODEL_SIZE or not path.is_file():
            return False
        with path.open("rb") as handle:
            return handle.read(4) == b"GGUF"
    except OSError:
        return False


def recognize(executable: Path, model: Path, audio: Path, output: Path, *, on_event=None) -> None:
    target = _model_file(model)
    if not is_nano_model(target):
        raise LocalRuntimeError(f"所选路径中未找到完整的 Nano Q8 GGUF（{MODEL_FILE}）。")
    _recognize(executable, target, audio, output, on_event=on_event)


def cached_nano_model(model_cache_root=None) -> str:
    path = model_cache_file(model_cache_root)
    return str(path) if is_nano_model(path) else ""


def prepare_nano_model(python, *, model_cache_root=None, log_callback=None, progress_callback=None, cancel_event=None):
    if not _supported():
        raise LocalRuntimeError("Nano GGUF CPU 需要 Windows x64。")
    _check_cancel(cancel_event)
    if found := cached_nano_model(model_cache_root):
        return found
    target = model_cache_file(model_cache_root)
    target.parent.mkdir(parents=True, exist_ok=True)
    def report(done, total):
        message = "正在下载 Cohere Nano Q8 GGUF"
        if log_callback and done in (0, total):
            log_callback(f"{message}：{done}/{total}")
        if progress_callback:
            progress_callback({"message": message, "currentBytes": done, "totalBytes": total, "percent": done * 100 / total})
    with tempfile.TemporaryDirectory(prefix=".stage-", dir=target.parent) as folder:
        temporary = Path(folder) / MODEL_FILE
        _fetch(MODEL_URL, temporary, MODEL_SIZE, MODEL_HASH, report, cancel_event)
        if not is_nano_model(temporary):
            raise LocalRuntimeError("下载结果不是 Cohere Nano Q8 GGUF。")
        os.replace(temporary, target)
    return str(target)
