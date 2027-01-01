"""User-managed runtime for the Launcher local ASR feature — thin shim.

安装 / 状态 / 路径 / 依赖 / 镜像选择已抽象到 ``maw.runtimes``（``RuntimeSpec``
+ ``ManagedRuntime``，见 ``maw/runtimes/base.py`` 与本 Runtime 的规格
``maw/runtimes/local_spec.py``）。本模块保留 GUI / CLI / 打包契约所需的外部
函数签名、常量与状态类型，内部全部委托 ``maw.runtimes.LOCAL``；另保留
``prepare_model_in_*`` 与少量下划线助手（worker 命令构造、进程环境），它们
不在 Runtime 生命周期抽象范围内。
"""

from __future__ import annotations

import os
import json
import sys
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from threading import Event

from maw.ffmpeg import _WORKER_FFPROBE_ENV, resolve_ffmpeg_tools
from maw.gui_platform import restore_host_library_path
from maw.runtimes import LOCAL
from maw.runtimes.base import (
    RuntimeEvent,
    RuntimeStatus,
    # 兼容 re-export：旧代码与打包脚本按模块属性引用这些内部助手。
    _extract_embed_python,  # noqa: F401
    _find_bootstrap_asset,  # noqa: F401
    _get_pip_command,  # noqa: F401
    _has_cuda,  # noqa: F401
    _pip_install_command,  # noqa: F401
    _requirement_package_names,  # noqa: F401
    _run_process,
    default_app_data_root,
    default_model_cache_root,
    model_cache_environment,
    resolve_model_cache_root,
)
from maw.runtime_manifest import read_runtime_manifest
from maw.runtimes.local_spec import (
    EMBED_PYTHON_ZIP,
    PYTORCH_INDEX,
    PYTHON_VERSION,
    RUNTIME_VERSION,
    LocalRuntimeCancelled,
    LocalRuntimeError,
)

__all__ = [
    "EMBED_PYTHON_ZIP",
    "PYTORCH_INDEX",
    "PYTHON_VERSION",
    "RUNTIME_VERSION",
    "LocalRuntimeCancelled",
    "LocalRuntimeError",
    "LocalRuntimeStatus",
    "default_app_data_root",
    "default_model_cache_root",
    "default_runtime_root",
    "install_local_runtime",
    "local_runtime_inventory",
    "managed_runtime_python",
    "managed_runtime_status",
    "model_cache_environment",
    "resolve_model_cache_root",
    "prepare_model_in_process",
    "prepare_model_in_runtime",
    "prepare_alignment_model_in_process",
    "prepare_alignment_model_in_runtime",
    "prepare_punctuation_model_in_process",
    "prepare_punctuation_model_in_runtime",
    "run_timestamp_alignment_in_runtime",
    "recover_local_runtime_install",
    "runtime_python_path",
]


@dataclass(frozen=True, slots=True)
class LocalRuntimeStatus:
    status: str
    ready: bool
    path: str
    python_path: str
    model_cache_path: str
    detail: str
    runtime_version: str = RUNTIME_VERSION

    def to_payload(self) -> dict[str, object]:
        return {
            "status": self.status,
            "ready": self.ready,
            "path": self.path,
            "pythonPath": self.python_path,
            "modelCachePath": self.model_cache_path,
            "detail": self.detail,
            "runtimeVersion": self.runtime_version,
        }


def local_runtime_inventory(model_cache_root: str | Path | None = None) -> dict[str, object]:
    """Return the local runtime manifest and per-package installation state.

    The inventory intentionally derives its package list from ``LOCAL.spec`` so
    that the settings UI and the runtime readiness check cannot drift apart.
    ``runtime.json`` may be missing or stale; those values are returned as-is
    so the UI can explain why a runtime needs repair.
    """
    root = LOCAL.resolve_root()
    manifest = read_runtime_manifest(root)
    missing = set(LOCAL.missing_package_dirs(root))
    status = LOCAL.status(model_cache_root=model_cache_root, runtime_root=root)
    components = [
        {
            "name": name,
            "required": True,
            "installed": name not in missing,
        }
        for name in LOCAL.spec.package_dirs
    ]
    return {
        "status": status.status,
        "ready": status.ready,
        "detail": status.detail,
        "runtimeVersionExpected": LOCAL.spec.runtime_version,
        "runtimeVersionInstalled": manifest.runtime_version,
        "pythonVersionExpected": LOCAL.spec.python_version,
        "pythonVersionInstalled": manifest.python_version,
        "manifestStatus": manifest.status,
        "installedAt": manifest.installed_at,
        "components": components,
    }


def _is_moss_engine(engine: str) -> bool:
    return engine.strip().casefold() == "moss"


def _moss_runtime():
    """Lazily import ``maw.moss_runtime`` at call time.

    ``maw.moss_runtime`` imports this module's shared helpers at module level,
    so importing it here at load time would create a circular import.
    """

    from maw import moss_runtime  # noqa: F401

    return moss_runtime


def _isolated_runtime(engine: str):
    if _is_moss_engine(engine):
        return _moss_runtime()
    if engine.strip().casefold() == "cohere-transcribe-nano":
        from maw import cohere_platform, cohere_runtime

        selected = cohere_platform.backend()
        # The existing adapter reports an unsupported status with no download.
        return cohere_platform.adapter(selected) if selected else cohere_runtime
    return None


def default_runtime_root(engine: str = "") -> Path:
    """兼容入口：runtime 根目录（「MAW_LOCAL_RUNTIME_ROOT」/ 默认 app-data；MOSS 走独立目录）。"""
    if runtime := _isolated_runtime(engine):
        return runtime.default_runtime_root()
    return LOCAL.resolve_root()


def runtime_python_path(root: Path | None = None, *, engine: str = "") -> Path:
    if runtime := _isolated_runtime(engine):
        return runtime.runtime_python_path(root)
    target = root or default_runtime_root()
    return LOCAL.python_path(target)


def managed_runtime_status(
    model_cache_root: str | Path | None = None,
    *,
    engine: str = "",
) -> LocalRuntimeStatus:
    """委托 ``maw.runtimes`` 对应实例的 status 并转换为旧契约状态类型。"""
    if runtime := _isolated_runtime(engine):
        return runtime.managed_runtime_status(model_cache_root)
    return _from_runtime_status(LOCAL.status(model_cache_root=model_cache_root))


def managed_runtime_python(engine: str = "") -> str:
    status = managed_runtime_status(engine=engine)
    return status.python_path if status.ready else ""


def install_local_runtime(
    *,
    on_event: RuntimeEvent | None = None,
    cancel_event: Event | None = None,
    repair: bool = False,
    model_cache_root: str | Path | None = None,
    engine: str = "",
) -> LocalRuntimeStatus:
    """委托 ``maw.runtimes`` 对应实例的 install（完整生命周期在 base）。"""
    if runtime := _isolated_runtime(engine):
        return runtime.install_local_runtime(
            on_event=on_event,
            cancel_event=cancel_event,
            repair=repair,
            model_cache_root=model_cache_root,
        )
    return _from_runtime_status(
        LOCAL.install(
            on_event=on_event,
            cancel_event=cancel_event,
            repair=repair,
            model_cache_root=model_cache_root,
        )
    )


def recover_local_runtime_install(engine: str = "") -> bool:
    """安装中断后把残留的 installing 标记改写为 broken（GUI 状态自愈，#127）。

    install() 一开始就写入 installing manifest；若安装线程在完成前失败、被
    取消或进程退出，标记没人回写，``status()`` 会永远命中 installing 分支，
    UI 既不能取消也不能重装。与 ``maw.ocr_runtime.recover_ocr_runtime_install``
    同职责，按 engine 路由到对应托管 Runtime。
    """
    if runtime := _isolated_runtime(engine):
        return runtime.recover_local_runtime_install()
    return LOCAL.mark_install_aborted()


def prepare_model_in_runtime(
    *,
    engine: str,
    model: str,
    model_path: str = "",
    device: str = "auto",
    forced_aligner: str = "",
    vad_model: str = "",
    punc_model: str = "",
    speaker_model: str = "",
    trust_remote_code: bool = False,
    model_cache_root: str | Path | None = None,
    on_event: Callable[[str], None] | None = None,
    cancel_event: Event | None = None,
) -> int:
    """在托管环境里跑模型加载器（不经 MAW.exe 本进程）。"""
    if _is_moss_engine(engine):
        status = _moss_runtime().managed_runtime_status(model_cache_root)
        if not status.ready:
            raise LocalRuntimeError("MOSS 运行环境尚未安装，请先安装 MOSS 本地支持。")
    else:
        status = managed_runtime_status(model_cache_root)
        if not status.ready:
            raise LocalRuntimeError("本地模型运行时尚未安装，请先安装本地模型支持。")
    helper = LOCAL.bundle_path("maw/local_runtime_worker.py")
    if not helper.exists():
        raise LocalRuntimeError(f"本地运行时助手缺失：{helper}")
    command = [str(status.python_path), str(helper), "prepare", "--engine", engine, "--model", model, "--device", device]
    if model_path:
        command.extend(["--model-path", model_path])
    if forced_aligner:
        command.extend(["--forced-aligner", forced_aligner])
    if vad_model:
        command.extend(["--vad-model", vad_model])
    if punc_model:
        command.extend(["--punc-model", punc_model])
    if speaker_model:
        command.extend(["--speaker-model", speaker_model])
    if trust_remote_code:
        command.append("--trust-remote-code")
    return _run_process(
        command,
        env=_runtime_env(model_cache_root, default_runtime_root(engine)),
        cancel=cancel_event or Event(),
        on_line=on_event or (lambda _line: None),
        cwd=str(helper.parent),
        error_class=LocalRuntimeError,
        cancelled_class=LocalRuntimeCancelled,
        cancelled_message="本地模型准备已取消。",
        message_prefix="本地运行环境",
    )


def prepare_model_in_process(
    *,
    engine: str,
    model: str,
    model_path: str = "",
    device: str = "auto",
    forced_aligner: str = "",
    vad_model: str = "",
    punc_model: str = "",
    speaker_model: str = "",
    trust_remote_code: bool = False,
    model_cache_root: str | Path | None = None,
    on_event: Callable[[str], None] | None = None,
    cancel_event: Event | None = None,
) -> int:
    """在可取消的子进程里做源码模式模型准备。

    源码模式开发环境的可选包装在 MAW 自己的 venv（而非 ``local-runtime``）。
    让加载器留在子进程里，取消行为与托管模式一致，且准备阶段与推理共用
    同一套 MAW 模型缓存变量。
    """
    helper = LOCAL.bundle_path("maw/local_runtime_worker.py")
    if not helper.exists():
        raise LocalRuntimeError(f"本地运行时助手缺失：{helper}")
    command = [sys.executable, str(helper), "prepare", "--engine", engine, "--model", model, "--device", device]
    if model_path:
        command.extend(["--model-path", model_path])
    if forced_aligner:
        command.extend(["--forced-aligner", forced_aligner])
    if vad_model:
        command.extend(["--vad-model", vad_model])
    if punc_model:
        command.extend(["--punc-model", punc_model])
    if speaker_model:
        command.extend(["--speaker-model", speaker_model])
    if trust_remote_code:
        command.append("--trust-remote-code")
    return _run_process(
        command,
        env=_runtime_env(model_cache_root),
        cancel=cancel_event or Event(),
        on_line=on_event or (lambda _line: None),
        cwd=str(helper.parent),
        error_class=LocalRuntimeError,
        cancelled_class=LocalRuntimeCancelled,
        cancelled_message="本地模型准备已取消。",
        message_prefix="本地运行环境",
    )


def prepare_alignment_model_in_runtime(
    *,
    model_id: str,
    model_path: str = "",
    model_cache_root: str | Path | None = None,
    on_event: Callable[[str], None] | None = None,
    cancel_event: Event | None = None,
) -> int:
    """Download/load a shared alignment model inside the managed runtime."""
    status = managed_runtime_status(model_cache_root)
    if not status.ready:
        raise LocalRuntimeError("本地模型运行时尚未安装，请先安装本地模型支持。")
    return _run_alignment_model_worker(
        str(status.python_path),
        model_id=model_id,
        model_path=model_path,
        model_cache_root=model_cache_root,
        runtime_root=default_runtime_root(),
        on_event=on_event,
        cancel_event=cancel_event,
    )


def prepare_alignment_model_in_process(
    *,
    model_id: str,
    model_path: str = "",
    model_cache_root: str | Path | None = None,
    on_event: Callable[[str], None] | None = None,
    cancel_event: Event | None = None,
) -> int:
    """Download/load a shared alignment model in a cancellable child process."""
    return _run_alignment_model_worker(
        sys.executable,
        model_id=model_id,
        model_path=model_path,
        model_cache_root=model_cache_root,
        runtime_root=None,
        on_event=on_event,
        cancel_event=cancel_event,
    )


def prepare_punctuation_model_in_runtime(
    *,
    model_path: str = "",
    model_cache_root: str | Path | None = None,
    on_event: Callable[[str], None] | None = None,
    cancel_event: Event | None = None,
) -> int:
    """Download/reuse the shared FunASR ct-punc model in local-runtime."""
    status = managed_runtime_status(model_cache_root)
    if not status.ready:
        raise LocalRuntimeError(f"本地模型运行时未就绪：{status.detail}")
    return _run_punctuation_model_worker(
        str(status.python_path),
        model_path=model_path,
        model_cache_root=model_cache_root,
        runtime_root=default_runtime_root(),
        on_event=on_event,
        cancel_event=cancel_event,
    )


def prepare_punctuation_model_in_process(
    *,
    model_path: str = "",
    model_cache_root: str | Path | None = None,
    on_event: Callable[[str], None] | None = None,
    cancel_event: Event | None = None,
) -> int:
    """Prepare ct-punc in the current source-mode local Python environment."""
    return _run_punctuation_model_worker(
        sys.executable,
        model_path=model_path,
        model_cache_root=model_cache_root,
        runtime_root=None,
        on_event=on_event,
        cancel_event=cancel_event,
    )


def _run_punctuation_model_worker(
    python_executable: str,
    *,
    model_path: str,
    model_cache_root: str | Path | None,
    runtime_root: Path | None,
    on_event: Callable[[str], None] | None,
    cancel_event: Event | None,
) -> int:
    helper = LOCAL.bundle_path("maw/local_runtime_worker.py")
    if not helper.exists():
        raise LocalRuntimeError(f"本地运行时助手缺失：{helper}")
    command = [python_executable, str(helper), "prepare-punc"]
    if model_path:
        command.extend(["--model-path", model_path])
    return _run_process(
        command,
        env=_runtime_env(model_cache_root, runtime_root),
        cancel=cancel_event or Event(),
        on_line=on_event or (lambda _line: None),
        cwd=str(helper.parent),
        error_class=LocalRuntimeError,
        cancelled_class=LocalRuntimeCancelled,
        cancelled_message="标点模型准备已取消。",
        message_prefix="本地标点模型",
    )


def _run_alignment_model_worker(
    python_executable: str,
    *,
    model_id: str,
    model_path: str,
    model_cache_root: str | Path | None,
    runtime_root: Path | None,
    on_event: Callable[[str], None] | None,
    cancel_event: Event | None,
) -> int:
    helper = LOCAL.bundle_path("maw/local_runtime_worker.py")
    if not helper.exists():
        raise LocalRuntimeError(f"本地运行时助手缺失：{helper}")
    command = [
        python_executable,
        str(helper),
        "prepare-aligner",
        "--model-id",
        model_id,
    ]
    if model_path:
        command.extend(["--model-path", model_path])
    return _run_process(
        command,
        env=_runtime_env(model_cache_root, runtime_root),
        cancel=cancel_event or Event(),
        on_line=on_event or (lambda _line: None),
        cwd=str(helper.parent),
        error_class=LocalRuntimeError,
        cancelled_class=LocalRuntimeCancelled,
        cancelled_message="对齐模型准备已取消。",
        message_prefix="本地对齐模型",
    )


def run_timestamp_alignment_in_runtime(
    *,
    project_path: str | Path | None = None,
    srt_path: str | Path | None = None,
    media_path: str | Path | None = None,
    model_id: str,
    output_mode: str = "both",
    alignment_mode: str = "fill",
    skip_output_on_total_failure: bool = False,
    model_path: str | Path | None = None,
    output_directory: str | Path | None = None,
    device: str = "auto",
    model_cache_root: str | Path | None = None,
    ffmpeg_path: str | Path | None = None,
    ffmpeg_search_path: str | None = None,
    on_event: Callable[[str], None] | None = None,
    cancel_event: Event | None = None,
    script_path: str | Path | None = None,
    language: str = "zh",
    audio_track: int | None = None,
    silence_db: float = -35.0,
    silence_ms: int = 500,
    anchors_path: str | Path | None = None,
    recording_request_path: str | Path | None = None,
    recording_operation: str = "align",
) -> dict[str, object]:
    """Run the post-processing aligner in the managed local runtime."""
    if recording_operation not in {"align", "fill"}:
        raise LocalRuntimeError("不支持的录音审查操作。")
    status = managed_runtime_status(model_cache_root)
    if not status.ready and (not recording_request_path or getattr(sys, "frozen", False)):
        raise LocalRuntimeError("本地模型运行时尚未安装，请先安装本地模型支持。")
    helper = LOCAL.bundle_path("maw/local_runtime_worker.py")
    if not helper.exists():
        raise LocalRuntimeError(f"本地运行时助手缺失：{helper}")
    command = [
        str(status.python_path) if status.ready else sys.executable,
        str(helper),
        f"recording-{recording_operation}" if recording_request_path else ("script-align" if script_path else "timestamp-align"),
        "--model-id",
        model_id,
        "--output-mode",
        output_mode,
        "--alignment-mode",
        alignment_mode,
        "--device",
        device,
    ]
    if skip_output_on_total_failure:
        command.append("--skip-output-on-total-failure")
    if recording_request_path:
        command.extend(["--recording-request-path", str(recording_request_path)])
    if script_path:
        command.extend([
            "--script-path", str(script_path), "--language", language,
            "--silence-db", str(silence_db), "--silence-ms", str(silence_ms),
        ])
        if audio_track is not None:
            command.extend(["--audio-track", str(audio_track)])
        if anchors_path:
            command.extend(["--anchors-path", str(anchors_path)])
    for flag, value in (
        ("--project-path", project_path),
        ("--srt-path", srt_path),
        ("--media-path", media_path),
        ("--model-path", model_path),
        ("--output-directory", output_directory),
    ):
        if value:
            command.extend([flag, str(value)])
    lines: list[str] = []
    result: dict[str, object] | None = None

    def on_line(line: str) -> None:
        nonlocal result
        lines.append(line)
        try:
            payload = json.loads(line)
        except ValueError:
            payload = None
        if isinstance(payload, dict) and payload.get("type") == "result":
            result = payload
            return
        if on_event is not None:
            on_event(str(payload.get("message")) if isinstance(payload, dict) and payload.get("type") == "progress" else line)

    env = _runtime_env(model_cache_root, default_runtime_root() if status.ready else None)
    if ffmpeg_search_path is not None:
        env["PATH"] = ffmpeg_search_path
    env.pop(_WORKER_FFPROBE_ENV, None)
    tools = resolve_ffmpeg_tools(ffmpeg_path, environment=env)
    if tools.ffmpeg is not None:
        env["FFMPEG_PATH"] = str(tools.ffmpeg)
    if tools.ffprobe is not None:
        env[_WORKER_FFPROBE_ENV] = str(tools.ffprobe)
    _run_process(
        command,
        env=env,
        cancel=cancel_event or Event(),
        on_line=on_line,
        cwd=str(helper.parent),
        error_class=LocalRuntimeError,
        cancelled_class=LocalRuntimeCancelled,
        cancelled_message="字词时间码生成已取消。",
        message_prefix="本地字词时间码",
    )
    if result is None:
        detail = "\n".join(lines[-8:])
        raise LocalRuntimeError(f"本地字词时间码命令未返回结果。{detail}")
    return result


def _runtime_env(
    model_cache_root: str | Path | None = None,
    runtime_root: Path | None = None,
) -> dict[str, str]:
    env = dict(os.environ)
    env.update(model_cache_environment(model_cache_root))
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    if runtime_root is not None:
        # 托管依赖目录按平台安装模式解析（unix 打包版为 venv 的
        # lib/python3.x/site-packages；其余为扁平 site-packages）。
        env["PYTHONPATH"] = str(LOCAL.site_packages(runtime_root))
    # worker 跑在托管 venv 的宿主解释器上（见 restore_host_library_path）。
    return restore_host_library_path(env)


def _from_runtime_status(status: RuntimeStatus) -> LocalRuntimeStatus:
    return LocalRuntimeStatus(
        status=status.status,
        ready=status.ready,
        path=status.path,
        python_path=status.python_path,
        model_cache_path=status.model_cache_path,
        detail=status.detail,
        runtime_version=status.runtime_version,
    )
