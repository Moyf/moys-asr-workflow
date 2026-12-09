"""Lifecycle for the optional Apple Silicon Nano MLX runtime."""
from __future__ import annotations

import os
import platform
import re
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event

from maw.cohere_mlx_worker import MODEL, REVISION, is_nano_model as is_nano_model
from maw.gui_platform import asset_path, restore_host_library_path
from maw.runtime_manifest import read_runtime_manifest, write_runtime_manifest
from maw.runtimes.base import _run_process, default_app_data_root, resolve_model_cache_root
from maw.runtimes.local_spec import LocalRuntimeCancelled, LocalRuntimeError

RUNTIME_VERSION = "1"
MODEL_ID = MODEL
LOCK_PATH = "scripts/packaging/cohere-mlx-requirements.txt"
SUPPORTED_DETAIL = "Nano MLX 仅支持原生 Apple Silicon macOS 14 或更新版本（不是 Intel/Rosetta）。"


def _supported():
    return (sys.platform == "darwin" and platform.machine().lower() == "arm64"
            and int(platform.mac_ver()[0].split(".")[0] or 0) >= 14)


def default_runtime_root():
    return default_app_data_root() / "local-runtime-cohere-mlx"


def runtime_python_path(root=None):
    return (root or default_runtime_root()) / "venv" / "bin" / "python"


def _worker_path():
    if getattr(sys, "frozen", False):
        return asset_path("local-runtime/maw/cohere_mlx_worker.py")
    return Path(__file__).with_name("cohere_mlx_worker.py")


def _lock_path():
    if getattr(sys, "frozen", False):
        return asset_path("local-runtime/" + LOCK_PATH)
    return Path(__file__).resolve().parents[1] / LOCK_PATH


def managed_runtime_status(model_cache_root=None):
    from maw.local_runtime import LocalRuntimeStatus

    root = default_runtime_root()
    python = runtime_python_path(root)
    manifest = read_runtime_manifest(root)
    if not _supported():
        status, detail = "unsupported", SUPPORTED_DETAIL
    elif manifest.installing:
        status, detail = "installing", "正在安装 Nano MLX 运行环境。"
    elif manifest.is_ready_for(RUNTIME_VERSION) and python.is_file():
        status, detail = "ready", "独立 Nano MLX 运行环境已就绪。"
    elif root.exists():
        status, detail = "broken", "Nano MLX 运行环境不完整，请修复。"
    else:
        status, detail = "missing", "尚未安装独立 Nano MLX 运行环境。"
    return LocalRuntimeStatus(status, status == "ready", str(root), str(python),
                              str(resolve_model_cache_root(model_cache_root)), detail, RUNTIME_VERSION)


def _run(command, cancel, on_line=None):
    env = restore_host_library_path(dict(os.environ))
    for key in list(env):
        if key.startswith(("PYTHON", "PIP_", "UV_")):
            env.pop(key)
    return _run_process(
        [str(arg) for arg in command], env=env, cancel=cancel or Event(),
        on_line=on_line or (lambda _line: None), cwd=str(_worker_path().parent),
        error_class=LocalRuntimeError, cancelled_class=LocalRuntimeCancelled,
        cancelled_message="Nano MLX 操作已取消。", message_prefix="Nano MLX",
    )


def _update_manifest(status):
    write_runtime_manifest(default_runtime_root(), status=status,
                           runtime_version=RUNTIME_VERSION, python_version="3.11")


def install_local_runtime(*, on_event=None, cancel_event=None, repair=False, model_cache_root=None):
    if not _supported():
        raise LocalRuntimeError(SUPPORTED_DETAIL)
    if cancel_event and cancel_event.is_set():
        raise LocalRuntimeCancelled("Nano MLX 操作已取消。")
    status = managed_runtime_status(model_cache_root)
    if status.ready and not repair:
        return status
    uv = shutil.which("uv")
    if not uv:
        # Finder launches GUI apps with a limited PATH; use known locations only.
        uv = next((str(p) for p in (Path.home() / ".local/bin/uv", Path("/opt/homebrew/bin/uv"))
                   if p.is_file() and os.access(p, os.X_OK)), "")
    if not uv:
        raise LocalRuntimeError("请先从 https://docs.astral.sh/uv/ 安装 uv，再安装 Nano MLX。")
    root = default_runtime_root()
    python = runtime_python_path(root)
    from maw.local_runtime import default_runtime_root as shared_root

    canonical = root.resolve()
    if root.is_symlink() or (root / "venv").is_symlink():
        raise LocalRuntimeError("Nano MLX 运行时目录不能是符号链接。")
    for other in (shared_root(), shared_root("moss")):
        existing = other.resolve()
        if canonical == existing or canonical.is_relative_to(existing) or existing.is_relative_to(canonical):
            raise LocalRuntimeError("Nano MLX 运行环境必须与 Qwen、MOSS 隔离。")
    if not _lock_path().is_file():
        raise LocalRuntimeError("Nano MLX 依赖锁文件缺失，请升级到完整 MAW 包。")
    emit = on_event or (lambda _message, _percent, _stage: None)
    _update_manifest("installing")
    try:
        emit("正在准备独立的 Apple Silicon Python 3.11……", 5, "bootstrap")
        _run([uv, "--no-config", "venv", "--python", "3.11", "--allow-existing", root / "venv"],
             cancel_event, lambda line: emit(line, 8, "bootstrap"))
        emit("正在下载并安装 MLX 依赖……", 25, "dependencies")
        _run([uv, "--no-config", "pip", "install", "--python", python, "--index-url",
              "https://pypi.org/simple", "--only-binary", ":all:", "--require-hashes",
              "--reinstall", "-r", _lock_path()],
             cancel_event, lambda line: emit(line, 25, "dependencies"))
        emit("正在验证 Apple Silicon Metal……", 90, "verify")
        _run([python, "-I", "-X", "utf8", _worker_path(), "verify"], cancel_event,
             lambda line: emit(line, 94, "verify"))
        _update_manifest("ready")
    except (LocalRuntimeError, OSError):
        recover_local_runtime_install()
        raise
    emit("Nano MLX 运行环境已安装。", 100, "ready")
    return managed_runtime_status(model_cache_root)


def recover_local_runtime_install():
    if read_runtime_manifest(default_runtime_root()).installing:
        _update_manifest("broken")
        return True
    return False


def cached_nano_model(model_cache_root=None):
    target = resolve_model_cache_root(model_cache_root) / "cohere-nano-mlx" / REVISION
    return str(target) if is_nano_model(target) else ""


def prepare_nano_model(python, *, model_cache_root=None, log_callback=None, progress_callback=None, cancel_event=None):
    if not _supported():
        raise LocalRuntimeError(SUPPORTED_DETAIL)
    if cancel_event and cancel_event.is_set():
        raise LocalRuntimeCancelled("Nano MLX 操作已取消。")
    if found := cached_nano_model(model_cache_root):
        return found
    target = resolve_model_cache_root(model_cache_root) / "cohere-nano-mlx" / REVISION
    target.mkdir(parents=True, exist_ok=True)

    def report(line):
        if log_callback:
            log_callback(line)
        match = re.fullmatch(r"\[Nano MLX\] .+?: (\d+)/(\d+) bytes", line)
        if progress_callback and match:
            done, total = map(int, match.groups())
            progress_callback({"message": line, "currentBytes": done, "totalBytes": total, "percent": done * 100 / total})

    with TemporaryDirectory(dir=target, prefix=".part-") as scratch:
        _run([python, "-I", "-X", "utf8", _worker_path(), "download", target, scratch], cancel_event, report)
    if not is_nano_model(target):
        raise LocalRuntimeError("Nano MLX 模型文件不完整，请重试。")
    return str(target)


def recognition_command(python, model, audio, output):
    return [str(python), "-I", "-X", "utf8", str(_worker_path()), "recognize",
            str(model), str(audio), str(output)]
