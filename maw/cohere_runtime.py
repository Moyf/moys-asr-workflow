"""Optional, isolated Windows CUDA runtime and pinned model cache for Cohere Nano."""
from __future__ import annotations

import os
import platform
import re
import shutil
import sys
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory

from maw import cohere_platform
from maw.cohere_nano_download import cache_candidates, is_nano_model
from maw.runtimes import LOCAL
from maw.runtimes import pathwin
from maw.runtimes.base import ManagedRuntime, resolve_model_cache_root
from maw.runtimes.local_spec import LOCAL_SPEC, LocalRuntimeCancelled, LocalRuntimeError

ENGINE = "cohere-transcribe-nano"
LOCK_FILE = "cohere-nano-requirements.txt"
SPEC = replace(
    LOCAL_SPEC, key=ENGINE, runtime_version="1", requirements_key="cohere-nano",
    requirements_bundle_name=LOCK_FILE, requirements_group=None, extra_index_url=None,
    cuda_fallback_packages=(), dir_name="local-runtime-cohere-nano", root_env="MAW_COHERE_RUNTIME_ROOT",
    message_prefix="Cohere Nano 运行环境", feature_label="Cohere Nano（Beta）",
    requirements_emit="正在安装独立的 Nano CUDA 依赖；这不会更新 Qwen 或 MOSS。",
    ready_emit_done="Nano 运行环境已安装，可以准备模型。",
    missing_detail="尚未安装独立的 Nano 运行环境。", ready_detail="Nano CUDA 运行环境已就绪。",
    fix_action_label="修复 Nano 运行环境", package_dirs=("torch", "transformers", "huggingface_hub"),
    verify_command=(
        "import torch; from transformers import CohereAsrV2ForConditionalGeneration, CohereAsrV2Processor; "
        "assert torch.cuda.is_available() and torch.cuda.is_bf16_supported(including_emulation=False), "
        "'Nano requires a working NVIDIA CUDA GPU with native BF16 support'; "
        "print('MAW_COHERE_NANO_READY')"
    ),
)


class _NanoRuntime(ManagedRuntime):
    def requirements_path(self, *, cpu=False):
        path = self.bundle_path(f"scripts/packaging/{LOCK_FILE}")
        if cpu or not path.is_file():
            raise LocalRuntimeError("缺少 Nano Windows CUDA 锁定依赖清单；请使用完整的新版 MAW。")
        return path

    def _ensure_frozen_requirements(self, *args, **kwargs):
        self.requirements_path()

    def python_path(self, root=None):
        if getattr(sys, "frozen", False):
            return super().python_path(root)
        return (Path(root) if root is not None else self.resolve_root()) / "venv" / "Scripts" / "python.exe"

    def interpreter(self, root=None):
        # Worker uses -I: an ordinary source interpreter plus PYTHONPATH is insufficient.
        return self.python_path(root)


NANO = _NanoRuntime(SPEC)


def default_runtime_root():
    shared = os.environ.get("MAW_LOCAL_RUNTIME_ROOT", "").strip()
    own = os.environ.get(SPEC.root_env, "").strip()
    if own:
        target = NANO.resolve_root(own)
    elif shared:
        base = Path(shared).expanduser().resolve()
        target = NANO.resolve_root(base.with_name(base.name + "-cohere-nano") if base.name else base / SPEC.dir_name)
    else:
        target = NANO.resolve_root()
    from maw.moss_runtime import default_runtime_root as moss_root

    for other in (LOCAL.resolve_root(), moss_root()):
        if target == other or target.is_relative_to(other) or other.is_relative_to(target):
            raise LocalRuntimeError("Nano 须安装在与 Qwen、MOSS 分开的目录。")
    return target


def runtime_python_path(root=None):
    return NANO.python_path(root or default_runtime_root())


def managed_runtime_status(model_cache_root=None):
    from maw.local_runtime import _from_runtime_status

    status = NANO.status(model_cache_root=model_cache_root, runtime_root=default_runtime_root())
    if sys.platform != "win32" or platform.machine().lower() not in {"amd64", "x86_64"}:
        status = replace(status, status="unsupported", ready=False, detail="Nano Beta 目前仅支持 Windows x64 NVIDIA CUDA。")
    return _from_runtime_status(status)


def install_local_runtime(*, on_event=None, cancel_event=None, repair=False, model_cache_root=None):
    if sys.platform != "win32" or platform.machine().lower() not in {"amd64", "x86_64"}:
        raise LocalRuntimeError("Nano CUDA 运行环境仅支持 Windows x64。")
    if reason := cohere_platform.cuda_fallback_reason():
        raise LocalRuntimeError(f"{reason}。请使用 GGUF / CPU。")
    if cancel_event and cancel_event.is_set():
        raise LocalRuntimeCancelled("Nano 安装已取消。")
    from maw.local_runtime import _from_runtime_status

    root = default_runtime_root()
    if not getattr(sys, "frozen", False) and not NANO.python_path(root).exists():
        # Create only the Nano interpreter; never pip-install into the launching Python.
        uv = shutil.which("uv")
        if not uv:
            raise LocalRuntimeError("源码安装 Nano 需要 uv 和 Python 3.11。")
        pathwin.prepare_install_root(root, dir_name=SPEC.dir_name)
        root.mkdir(parents=True, exist_ok=True)
        NANO.run([uv, "venv", "--python", "3.11", str(root / "venv")], env=NANO.environment(),
                 cancel=cancel_event, on_line=lambda line: on_event and on_event(line, 5, "bootstrap"))
        site_dir = root / "venv" / "Lib" / "site-packages"
        # Relative ASCII path works under -I, including CPython 3.11 on non-UTF-8 Windows.
        site_dir.joinpath("maw-nano.pth").write_text("../../../site-packages\n", encoding="ascii")
    try:
        return _from_runtime_status(NANO.install(on_event=on_event, cancel_event=cancel_event, repair=repair,
                                                runtime_root=root, model_cache_root=model_cache_root))
    except (LocalRuntimeError, OSError):
        NANO.mark_install_aborted(root)
        raise


def recover_local_runtime_install():
    return NANO.mark_install_aborted(default_runtime_root())


def _model_locations(model_cache_root):
    return cache_candidates(resolve_model_cache_root(model_cache_root))


def cached_nano_model(model_cache_root=None):
    return next((str(p) for p in _model_locations(model_cache_root) if is_nano_model(p)), "")


def prepare_nano_model(python, *, model_cache_root=None, log_callback=None, progress_callback=None, cancel_event=None):
    if cancel_event and cancel_event.is_set():
        raise LocalRuntimeCancelled("Nano 模型准备已取消。")
    if found := cached_nano_model(model_cache_root):
        return found
    target = _model_locations(model_cache_root)[0]
    target.mkdir(parents=True, exist_ok=True)
    def report(line):
        if log_callback:
            log_callback(line)
        match = re.fullmatch(r"\[Nano\] (.+?): (\d+)/(\d+) bytes", line)
        if progress_callback and match:
            done, total = map(int, match.group(2, 3))
            progress_callback({"message": line, "currentBytes": done, "totalBytes": total,
                               "percent": done * 100 / total})

    # Parent owns temporary files, so terminating a stalled download cleans its partial too.
    with TemporaryDirectory(dir=target, prefix=".part-") as temp:
        helper = NANO.bundle_path("maw/cohere_nano_download.py")
        NANO.run([str(python), "-I", "-X", "utf8", str(helper), str(target), temp],
                 env=NANO.environment(), cancel=cancel_event, on_line=report)
    if not is_nano_model(target):
        raise LocalRuntimeError("Nano 下载未能通过完整性校验，请重试。")
    return str(target)
