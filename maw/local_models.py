"""Local model discovery and preparation for the experimental Launcher mode.

This module deliberately keeps optional local runtimes lazy.  A cloud-only MAW
installation can therefore open the Launcher and report that the local runtime
is unavailable without importing Torch, QwenASR, or FunASR.
"""

from __future__ import annotations

import importlib.util
import json
import os
import threading
import time
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path

from maw import cohere_platform
from maw.gui_config import ModelConfig
from maw.alignment_models import (
    FIRERED_ASR2_CTC_MODEL_FILE,
    FIRERED_ASR2_CTC_MODEL_ID,
    FIRERED_ASR2_CTC_TOKENS_FILE,
    QWEN_FORCED_ALIGNER_MODEL_ID,
    find_alignment_model_path,
)
from maw.hub_download import modelscope_repo_id
from maw.local_runtime import (
    LocalRuntimeStatus,
    managed_runtime_status,
    prepare_alignment_model_in_process,
    prepare_alignment_model_in_runtime,
    prepare_model_in_process,
    prepare_model_in_runtime,
    prepare_punctuation_model_in_process,
    prepare_punctuation_model_in_runtime,
    resolve_model_cache_root,
)
from maw.punctuation import CT_PUNC_MODEL_REF


LocalModelEvent = Callable[[str], None]
LocalModelProgress = Callable[[Mapping[str, object]], None]


# The upstream loaders do not expose a reliable total download size.  These
# intentionally broad ranges are only a user-facing estimate, not a promise
# about the exact cache footprint of a particular runtime/library version.
_ESTIMATED_CACHE_GIB: dict[str, tuple[float, float]] = {
    "sensevoice-small-local": (1.0, 2.0),
    "fun-asr-nano-local": (5.0, 10.0),
    "qwen3-asr-local": (2.5, 4.5),
    "qwen3-asr-1.7b-local": (5.0, 9.0),
    "funasr-local": (2.0, 4.0),
    "moss-transcribe-diarize-local": (3.0, 6.0),
    "whisper-large-v3-local": (2.5, 4.0),
    "firered-asr2-ctc-local": (1.8, 2.4),
}


def _funasr_model_uses_vad(model_ref: str) -> bool:
    model_key = model_ref.casefold()
    return "sensevoice" in model_key or "fun-asr-nano" in model_key


_MODEL_WEIGHT_SUFFIXES = frozenset({
    ".bin", ".ckpt", ".gguf", ".model", ".onnx", ".pb", ".pt", ".pth", ".safetensors",
})


@dataclass(frozen=True, slots=True)
class LocalModelStatus:
    model_id: str
    engine: str
    model_ref: str
    status: str
    runtime_available: bool
    installed: bool
    path: str = ""
    detail: str = ""
    required_model_refs: tuple[str, ...] = ()
    runtime_source: str = "current"
    runtime_python: str = ""
    installed_size: str = ""


def _inspect_cohere_model(
    model: ModelConfig, model_path: str | Path, model_cache_root: str | Path | None,
    nano_runtime: LocalRuntimeStatus | None,
) -> LocalModelStatus:
    """Inspect only the current machine's Nano runtime and weight format."""
    selected = cohere_platform.backend()
    profile, weight_size = cohere_platform.profile(selected)
    requires_qwen = selected == "cuda"
    if selected == "gguf":
        reason = cohere_platform.cuda_fallback_reason()
        if reason:
            profile = f"{profile}（{reason}，跳过 CUDA 下载）"

    def result(state: str, detail: str, *, ready: bool = False, path: str = "", python: str = "") -> LocalModelStatus:
        return LocalModelStatus(
            model.id, model.engine, model.model_ref, state, ready, state == "installed",
            path, f"{profile} · {detail}" if profile else detail,
            model.required_model_refs if requires_qwen else (), "managed" if ready else "missing", python,
            weight_size,
        )

    if not selected:
        return result("runtime_missing", "此 Beta 仅支持 macOS 14+ Apple 芯片 Mac 和 Windows x64。")
    nano = nano_runtime or managed_runtime_status(model_cache_root, engine=model.engine)
    if not nano.ready:
        return result("runtime_missing", nano.detail or "请安装此模型专用的 Cohere Nano 环境。")
    runtime = cohere_platform.adapter(selected)
    kwargs = {"ready": True, "python": ""}
    if requires_qwen:
        shared = managed_runtime_status(model_cache_root)
        if not shared.ready:
            return result("runtime_missing", "请先选择 Qwen3-ASR，安装共享本地运行环境（无需下载 Qwen ASR 权重），再切回 Nano。")
        kwargs["python"] = shared.python_path
    # Native adapters run as a secondary process from the regular MAW CLI;
    # their own executable must never be asked to run the MAW Python script.
    explicit = _normalise_directory(model_path)
    if explicit is not None:
        if not runtime.is_nano_model(explicit):
            return result("path_invalid", "该目录不是当前机器使用的 Nano 权重格式。请清除自定义路径后重新准备。", **kwargs)
        nano_path = str(explicit)
    else:
        nano_path = str(runtime.cached_nano_model(model_cache_root=model_cache_root) or "")
    if not nano_path:
        return result("missing", f"尚未准备 Cohere Nano 权重（约 {weight_size}）。", **kwargs)
    if requires_qwen and not find_alignment_model_path(QWEN_FORCED_ALIGNER_MODEL_ID, model_cache_root=model_cache_root):
        return result("partial", "缺少 Qwen3-ForcedAligner-0.6B。点击准备模型将只补齐缺少的权重。", path=nano_path, **kwargs)
    return result("installed", "权重已准备。", path=nano_path, **kwargs)


def inspect_local_model(
    model: ModelConfig,
    model_path: str | Path = "",
    *,
    model_cache_root: str | Path | None = None,
    runtime_status: LocalRuntimeStatus | None = None,
) -> LocalModelStatus:
    """Return a UI-safe status without loading an optional model runtime."""
    if model.engine == "cohere-transcribe-nano":
        return _inspect_cohere_model(model, model_path, model_cache_root, runtime_status)
    if model.kind != "local":
        explicit = _normalise_directory(model_path)
        return LocalModelStatus(
            model.id,
            model.engine,
            model.model_ref,
            "installed",
            True,
            True,
            str(explicit or ""),
            "",
            model.required_model_refs,
            "current",
            "",
        )
    missing_runtime = _missing_runtime_packages(model.requires_runtime)
    managed = runtime_status or managed_runtime_status(model_cache_root, engine=model.engine)
    runtime_source = "current" if not missing_runtime else ("managed" if managed.ready else "missing")
    runtime_python = managed.python_path if runtime_source == "managed" else ""
    runtime_available = not missing_runtime or managed.ready
    explicit = _normalise_directory(model_path)
    if explicit is not None and not explicit.is_dir():
        return LocalModelStatus(
            model.id,
            model.engine,
            model.model_ref,
            "path_invalid",
            runtime_available,
            False,
            str(explicit),
            "模型目录不存在，或所选路径不是文件夹。",
            model.required_model_refs,
            runtime_source,
            runtime_python,
        )
    if not runtime_available:
        return LocalModelStatus(
            model.id,
            model.engine,
            model.model_ref,
            "runtime_missing",
            False,
            False,
            str(explicit or ""),
            _runtime_detail(missing_runtime),
            model.required_model_refs,
            runtime_source,
            runtime_python,
        )

    if explicit is not None:
        mismatch = _explicit_path_mismatch(model, explicit)
        if mismatch:
            return LocalModelStatus(
                model.id,
                model.engine,
                model.model_ref,
                "path_mismatch",
                True,
                False,
                str(explicit),
                mismatch,
                model.required_model_refs,
                runtime_source,
                runtime_python,
            )
        if model.engine == "firered":
            ctc_valid = all(
                (explicit / name).is_file() and (explicit / name).stat().st_size > 0
                for name in (FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE)
            )
            if not ctc_valid:
                return LocalModelStatus(
                    model.id,
                    model.engine,
                    model.model_ref,
                    "path_invalid",
                    True,
                    False,
                    str(explicit),
                    "所选目录缺少有效的 FireRedASR2-CTC 模型文件。",
                    model.required_model_refs,
                    runtime_source,
                    runtime_python,
                )
            valid = True
        else:
            valid = _model_directory_has_file(explicit, require_weight=True)
        if not valid:
            return LocalModelStatus(
                model.id,
                model.engine,
                model.model_ref,
                "path_invalid",
                True,
                False,
                str(explicit),
                "模型目录为空，或尚未包含有效模型文件。",
                model.required_model_refs,
                runtime_source,
                runtime_python,
            )
        resolved = _explicit_model_dir_with_marker(model.engine, explicit)
        # 校验实际会交给加载器的目录，而不是另一个无权重的修订。
        # 尚无可用候选时仍检查原目录，以保留缺少配置文件的具体提示。
        structure_error = _explicit_directory_structure_error(model.engine, resolved or explicit)
        if structure_error:
            return LocalModelStatus(
                model.id,
                model.engine,
                model.model_ref,
                "path_invalid",
                True,
                False,
                str(explicit),
                structure_error,
                model.required_model_refs,
                runtime_source,
                runtime_python,
            )
        if resolved is None:
            # 权重探测（递归）通过了，但没有任何「配置 + 权重」同层的完整
            # 目录可交给 loader：典型的中断下载残留。宁可报错不给死路径。
            return LocalModelStatus(
                model.id,
                model.engine,
                model.model_ref,
                "path_invalid",
                True,
                False,
                str(explicit),
                "所选目录里没有同时包含模型配置与权重文件的完整目录（最近的下载可能未完成）。",
                model.required_model_refs,
                runtime_source,
                runtime_python,
            )
        detail = "已使用指定的模型目录。"
        if model.engine == "firered" and _find_ct_punc_model(model_cache_root) is None:
            detail = "已检测到 FireRed CTC；可选 FunASR ct-punc 尚未准备，选择“不使用”仍可运行。"
        return LocalModelStatus(
            model.id,
            model.engine,
            model.model_ref,
            "installed",
            True,
            True,
            str(resolved),
            detail,
            model.required_model_refs,
            runtime_source,
            runtime_python,
            _installed_model_size(resolved),
        )

    paths = _find_model_paths(model, model_cache_root)
    if not paths:
        return LocalModelStatus(
            model.id,
            model.engine,
            model.model_ref,
            "missing",
            True,
            False,
            "",
            "尚未检测到本地模型。",
            model.required_model_refs,
            runtime_source,
            runtime_python,
        )
    main_path, missing_refs = paths
    if missing_refs:
        detail = "缺少模型组件：" + "、".join(missing_refs)
        if model.engine == "firered" and missing_refs == ["FunASR ct-punc（自动标点）"]:
            return LocalModelStatus(
                model.id,
                model.engine,
                model.model_ref,
                "installed",
                True,
                True,
                str(main_path),
                "已检测到 FireRed CTC；可选 FunASR ct-punc 尚未准备，选择“不使用”仍可运行。",
                model.required_model_refs,
                runtime_source,
                runtime_python,
                _installed_model_size(main_path),
            )
        elif model.engine == "firered" and missing_refs == ["FireRedASR2-CTC"]:
            detail = "已检测到 FunASR ct-punc，缺少 CTC 模型。"
        return LocalModelStatus(
            model.id,
            model.engine,
            model.model_ref,
            "partial",
            True,
            False,
            str(main_path),
            detail,
            model.required_model_refs,
            runtime_source,
            runtime_python,
            _installed_model_size(main_path),
        )
    return LocalModelStatus(
        model.id,
        model.engine,
        model.model_ref,
        "installed",
        True,
        True,
        str(main_path),
        "已检测到本地模型。",
        model.required_model_refs,
        runtime_source,
        runtime_python,
        _installed_model_size(main_path),
    )


def local_model_payload(
    model: ModelConfig,
    model_path: str | Path = "",
    *,
    model_cache_root: str | Path | None = None,
    runtime_status: LocalRuntimeStatus | None = None,
) -> dict[str, object]:
    status = inspect_local_model(
        model,
        model_path,
        model_cache_root=model_cache_root,
        runtime_status=runtime_status,
    )
    ctc_ready, punc_ready = firered_components_ready(
        model,
        model_path,
        model_cache_root=model_cache_root,
    )
    can_prepare = status.runtime_available and status.status not in {"path_invalid", "path_mismatch"}
    if model.engine == "firered":
        can_prepare = can_prepare and (not ctc_ready or not punc_ready)
    else:
        can_prepare = can_prepare and status.status != "installed"
    return {
        "status": status.status,
        "runtimeAvailable": status.runtime_available,
        "installed": status.installed,
        "path": status.path,
        "detail": status.detail,
        "installedSize": status.installed_size,
        "runtimeSource": status.runtime_source,
        "runtimePython": status.runtime_python,
        "engine": model.engine,
        "modelRef": model.model_ref,
        "requiredModelRefs": list(status.required_model_refs),
        "canPrepare": can_prepare,
        "ctcReady": ctc_ready,
        "puncReady": punc_ready,
    }


def prepare_local_model(
    model: ModelConfig,
    *,
    model_path: str | Path = "",
    device: str = "auto",
    forced_aligner: str = "",
    model_cache_root: str | Path | None = None,
    on_event: LocalModelEvent | None = None,
    on_progress: LocalModelProgress | None = None,
    cancel_event: threading.Event | None = None,
) -> LocalModelStatus:
    """Load a local engine once so its upstream runtime prepares model caches.

    HF 线模型（Qwen / MOSS / Faster-Whisper / Qwen 对齐器）由引擎加载前的
    ``prepare_hub_snapshot`` 统一准备缓存（Hugging Face 失败自动回退
    ModelScope）；FunASR 仍通过自身加载器从 ModelScope 下载。已完成缓存
    会在后续尝试中复用，取消终止子加载进程，不承诺单个临时文件的
    字节级续传。
    """
    status = inspect_local_model(model, model_path, model_cache_root=model_cache_root)
    if status.status == "path_invalid":
        raise ValueError(status.detail)
    if not status.runtime_available:
        raise RuntimeError(status.detail)
    if model.kind != "local":
        raise ValueError("only local models can be prepared")

    if model.engine == "cohere-transcribe-nano":
        from maw.local_runtime import LocalRuntimeCancelled, runtime_python_path

        selected = cohere_platform.backend()
        runtime = cohere_platform.adapter(selected)
        emit = on_event or (lambda _message: None)
        if not status.path:
            emit(f"[local] 正在准备 Cohere Nano（{cohere_platform.profile(selected)[0]}）权重…")
            runtime.prepare_nano_model(
                runtime_python_path(engine=model.engine), model_cache_root=model_cache_root,
                log_callback=emit, progress_callback=on_progress, cancel_event=cancel_event,
            )
        if cancel_event and cancel_event.is_set():
            raise LocalRuntimeCancelled("已取消准备。")
        if selected == "cuda" and not find_alignment_model_path(QWEN_FORCED_ALIGNER_MODEL_ID, model_cache_root=model_cache_root):
            emit("[local] 正在共享运行环境中准备 Qwen3-ForcedAligner-0.6B…")
            prepare_alignment_model_in_runtime(
                model_id=QWEN_FORCED_ALIGNER_MODEL_ID, model_cache_root=model_cache_root,
                on_event=emit, cancel_event=cancel_event,
            )
        checked = inspect_local_model(model, model_path, model_cache_root=model_cache_root)
        if not checked.installed:
            raise RuntimeError(checked.detail)
        return checked

    if status.runtime_source == "managed":
        if model.engine == "firered":
            return _prepare_alignment_in_managed_runtime(
                model,
                model_path=str(model_path).strip(),
                model_cache_root=model_cache_root,
                on_event=on_event,
                on_progress=on_progress,
                cancel_event=cancel_event,
            )
        return _prepare_in_managed_runtime(
            model,
            model_path=str(model_path).strip(),
            device=device,
            forced_aligner=forced_aligner,
            model_cache_root=model_cache_root,
            on_event=on_event,
            on_progress=on_progress,
            cancel_event=cancel_event,
        )

    emit = on_event or (lambda _message: None)
    aligner = forced_aligner or (model.required_model_refs[0] if model.required_model_refs else "")
    emit(f"[local] 正在准备 {model.label}；首次运行可能需要下载多个 GB，请保持窗口打开。")
    refs = [model.model_ref, *model.required_model_refs]
    emit(f"[local] 模型组件：{'；'.join(ref for ref in refs if ref)}")
    stop_heartbeat = threading.Event()
    heartbeat = threading.Thread(
        target=_report_prepare_progress,
        args=(model, model_path, model_cache_root, stop_heartbeat, emit, on_progress),
        name="maw-local-model-progress",
        daemon=True,
    )
    started = time.monotonic()
    heartbeat.start()
    try:
        if model.engine == "firered":
            prepare_alignment_model_in_process(
                model_id=FIRERED_ASR2_CTC_MODEL_ID,
                model_path=str(model_path).strip(),
                model_cache_root=model_cache_root,
                on_event=emit,
                cancel_event=cancel_event,
            )
            prepare_punctuation_model_in_process(
                model_path=str(_find_ct_punc_model(model_cache_root) or ""),
                model_cache_root=model_cache_root,
                on_event=emit,
                cancel_event=cancel_event,
            )
        else:
            prepare_model_in_process(
                engine=model.engine,
                model=model.model_ref,
                model_path=str(model_path).strip(),
                device=device,
                forced_aligner=aligner,
                vad_model="fsmn-vad" if _funasr_model_uses_vad(model.model_ref) else "",
                trust_remote_code=model.engine == "moss" or "fun-asr-nano" in model.model_ref.casefold(),
                model_cache_root=model_cache_root,
                on_event=emit,
                cancel_event=cancel_event,
            )
    finally:
        stop_heartbeat.set()
        heartbeat.join(timeout=1.0)
    emit(f"[local] 模型准备调用已返回，用时 {_format_elapsed(time.monotonic() - started)}。正在重新扫描缓存。")
    return inspect_local_model(model, model_path, model_cache_root=model_cache_root)


def _prepare_in_managed_runtime(
    model: ModelConfig,
    *,
    model_path: str,
    device: str,
    forced_aligner: str,
    model_cache_root: str | Path | None,
    on_event: LocalModelEvent | None,
    on_progress: LocalModelProgress | None,
    cancel_event: threading.Event | None,
) -> LocalModelStatus:
    emit = on_event or (lambda _message: None)
    refs = [model.model_ref, *model.required_model_refs]
    emit(f"[local] 正在准备 {model.label}；使用 MAW 独立运行环境。")
    emit(f"[local] 模型组件：{'；'.join(ref for ref in refs if ref)}")
    stop_heartbeat = threading.Event()
    heartbeat = threading.Thread(
        target=_report_prepare_progress,
        args=(model, model_path, model_cache_root, stop_heartbeat, emit, on_progress),
        name="maw-local-model-progress",
        daemon=True,
    )
    started = time.monotonic()
    heartbeat.start()
    try:
        prepare_model_in_runtime(
            engine=model.engine,
            model=model.model_ref,
            model_path=model_path,
            device=device,
            forced_aligner=forced_aligner or (model.required_model_refs[0] if model.required_model_refs else ""),
            vad_model="fsmn-vad" if _funasr_model_uses_vad(model.model_ref) else "",
            trust_remote_code=model.engine == "moss" or "fun-asr-nano" in model.model_ref.casefold(),
            model_cache_root=model_cache_root,
            on_event=emit,
            cancel_event=cancel_event,
        )
    finally:
        stop_heartbeat.set()
        heartbeat.join(timeout=1.0)
    emit(f"[local] 模型准备调用已返回，用时 {_format_elapsed(time.monotonic() - started)}。正在重新扫描缓存。")
    return inspect_local_model(model, model_path, model_cache_root=model_cache_root)


def _prepare_alignment_in_managed_runtime(
    model: ModelConfig,
    *,
    model_path: str,
    model_cache_root: str | Path | None,
    on_event: LocalModelEvent | None,
    on_progress: LocalModelProgress | None,
    cancel_event: threading.Event | None,
) -> LocalModelStatus:
    emit = on_event or (lambda _message: None)
    emit(f"[local] 正在准备 {model.label}；使用 MAW 独立运行环境。")
    stop_heartbeat = threading.Event()
    heartbeat = threading.Thread(
        target=_report_prepare_progress,
        args=(model, model_path, model_cache_root, stop_heartbeat, emit, on_progress),
        name="maw-local-model-progress",
        daemon=True,
    )
    started = time.monotonic()
    heartbeat.start()
    try:
        prepare_alignment_model_in_runtime(
            model_id=FIRERED_ASR2_CTC_MODEL_ID,
            model_path=model_path,
            model_cache_root=model_cache_root,
            on_event=emit,
            cancel_event=cancel_event,
        )
        prepare_punctuation_model_in_runtime(
            model_path=str(_find_ct_punc_model(model_cache_root) or ""),
            model_cache_root=model_cache_root,
            on_event=emit,
            cancel_event=cancel_event,
        )
    finally:
        stop_heartbeat.set()
        heartbeat.join(timeout=1.0)
    emit(f"[local] 对齐模型准备调用已返回，用时 {_format_elapsed(time.monotonic() - started)}。正在重新扫描缓存。")
    return inspect_local_model(model, model_path, model_cache_root=model_cache_root)


def _report_prepare_progress(
    model: ModelConfig,
    model_path: str | Path,
    model_cache_root: str | Path | None,
    stop_event: threading.Event,
    on_event: LocalModelEvent,
    on_progress: LocalModelProgress | None = None,
) -> None:
    started = time.monotonic()
    paths = _model_watch_paths(model, model_path, model_cache_root)
    last_size = -1
    last_files = -1
    while not stop_event.is_set():
        file_count, total_size = _cache_snapshot(paths)
        elapsed = _format_elapsed(time.monotonic() - started)
        payload = _prepare_progress_payload(model, elapsed, file_count, total_size)
        message = str(payload["message"])
        if file_count == last_files and total_size == last_size:
            payload = dict(payload)
            payload["message"] = f"[local] 仍在准备……已等待 {elapsed}；上游模型加载器尚未报告新的缓存写入。"
            if payload.get("estimatedMinBytes"):
                payload["message"] += (
                    f" 预计总量约 {_format_bytes(int(payload['estimatedMinBytes']))}–"
                    f"{_format_bytes(int(payload['estimatedMaxBytes']))}，"
                    f"估算进度约 {_format_percent(float(payload['percentMin']))}–"
                    f"{_format_percent(float(payload['percentMax']))}。"
                )
            message = str(payload["message"])
        else:
            last_files = file_count
            last_size = total_size
        if on_progress is not None:
            on_progress(payload)
        else:
            on_event(message)
        if stop_event.wait(5.0):
            return


def _prepare_progress_payload(
    model: ModelConfig,
    elapsed: str,
    file_count: int,
    total_size: int,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "message": (
            f"[local] 仍在准备……已等待 {elapsed}；缓存已写入 "
            f"{file_count} 个文件 / {_format_bytes(total_size)}。"
        ),
        "elapsed": elapsed,
        "fileCount": file_count,
        "currentBytes": total_size,
    }
    estimate = _estimated_cache_bytes(model)
    if estimate is None:
        return payload
    minimum, maximum = estimate
    percent_min = min(99.0, total_size / maximum * 100) if maximum else 0.0
    percent_max = min(99.0, total_size / minimum * 100) if minimum else 0.0
    payload.update({
        "estimatedMinBytes": minimum,
        "estimatedMaxBytes": maximum,
        "percentMin": percent_min,
        "percentMax": percent_max,
        "percent": (percent_min + percent_max) / 2,
    })
    payload["message"] = (
        f"[local] 仍在准备……已等待 {elapsed}；缓存已写入 "
        f"{file_count} 个文件 / {_format_bytes(total_size)}；预计总量约 "
        f"{_format_bytes(minimum)}–{_format_bytes(maximum)}，估算进度约 "
        f"{_format_percent(percent_min)}–{_format_percent(percent_max)}。"
    )
    return payload


def _estimated_cache_bytes(model: ModelConfig) -> tuple[int, int] | None:
    estimate = _ESTIMATED_CACHE_GIB.get(model.id)
    if estimate is None:
        return None
    gib = 1024**3
    return int(estimate[0] * gib), int(estimate[1] * gib)


def _model_watch_paths(
    model: ModelConfig,
    model_path: str | Path,
    model_cache_root: str | Path | None = None,
) -> list[Path]:
    explicit = _normalise_directory(model_path)
    paths: list[Path] = [explicit] if explicit is not None else []
    if model.engine in {"qwen-asr", "qwen", "qwen3-asr", "moss", "whisper"}:
        for ref in (model.model_ref, *model.required_model_refs):
            paths.extend(_huggingface_repo_paths(ref, model_cache_root))
            # 回退下载可能写入 ModelScope 缓存（含组织名不同的镜像仓库）。
            for hub_ref in _modelscope_ref_candidates(ref):
                parts = [part for part in hub_ref.split("/") if part]
                if not parts:
                    continue
                for root in _modelscope_cache_roots(model_cache_root):
                    paths.extend(_modelscope_repo_candidates(root, parts))
    elif model.engine in {"funasr", "fun-asr"}:
        for ref in (model.model_ref, *model.cache_refs):
            parts = [part for part in ref.split("/") if part]
            if not parts:
                continue
            for root in _modelscope_cache_roots(model_cache_root):
                paths.extend(_modelscope_repo_candidates(root, parts))
    elif model.engine == "firered":
        found = find_alignment_model_path(FIRERED_ASR2_CTC_MODEL_ID, model_cache_root=model_cache_root)
        if found is not None:
            paths.append(found)
        else:
            cache_root = resolve_model_cache_root(model_cache_root)
            paths.extend((cache_root / "aligners", cache_root / "aligners" / "downloads"))
        punc = _find_ct_punc_model(model_cache_root)
        if punc is not None:
            paths.append(punc)
        else:
            modelscope_root = resolve_model_cache_root(model_cache_root) / "modelscope"
            paths.extend((
                modelscope_root / "models" / "iic--punc_ct-transformer_cn-en-common-vocab471067-large",
                modelscope_root / "models" / "iic" / "punc_ct-transformer_cn-en-common-vocab471067-large",
                modelscope_root / "iic--punc_ct-transformer_cn-en-common-vocab471067-large",
            ))
    return _unique_paths(paths)


def _cache_snapshot(paths: Iterable[Path]) -> tuple[int, int]:
    file_count = 0
    total_size = 0
    pending = list(paths)
    visited: set[str] = set()
    while pending:
        path = pending.pop()
        try:
            key = str(path.resolve(strict=False)).casefold()
            if key in visited:
                continue
            visited.add(key)
            if path.is_file():
                file_count += 1
                total_size += path.stat().st_size
                continue
            if not path.is_dir():
                continue
            pending.extend(child for child in path.iterdir() if child.is_dir() or child.is_file())
        except OSError:
            continue
    return file_count, total_size


def _format_elapsed(seconds: float) -> str:
    total = max(0, int(seconds))
    minutes, seconds = divmod(total, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}" if hours else f"{minutes:02d}:{seconds:02d}"


def _format_bytes(value: int) -> str:
    if value >= 1024**3:
        return f"{value / 1024**3:.2f} GB"
    if value >= 1024**2:
        return f"{value / 1024**2:.1f} MB"
    if value >= 1024:
        return f"{value / 1024:.1f} KB"
    return f"{value} B"


def _installed_model_size(path: str | Path) -> str:
    value = str(path or "").strip()
    if not value:
        return ""
    _file_count, total_size = _cache_snapshot([Path(value)])
    return _format_bytes(total_size) if total_size else ""


def _format_percent(value: float) -> str:
    return f"{value:.0f}%"


def _missing_runtime_packages(packages: Iterable[str]) -> tuple[str, ...]:
    missing: list[str] = []
    for package in packages:
        try:
            if importlib.util.find_spec(package) is None:
                missing.append(package)
        except (ImportError, ModuleNotFoundError, ValueError):
            missing.append(package)
    return tuple(missing)


def _runtime_available(packages: Iterable[str]) -> bool:
    return not _missing_runtime_packages(packages)


def _runtime_detail(packages: Iterable[str]) -> str:
    missing = ", ".join(packages)
    return f"缺少本地模型依赖 {missing}；请先点击“安装本地模型支持”。"


def _normalise_directory(value: str | Path) -> Path | None:
    text = str(value or "").strip()
    if not text:
        return None
    return Path(text).expanduser().resolve(strict=False)


def firered_components_ready(
    model: ModelConfig,
    model_path: str | Path = "",
    *,
    model_cache_root: str | Path | None = None,
) -> tuple[bool, bool]:
    """Return whether FireRed CTC and the optional ct-punc cache are ready."""
    if model.engine != "firered":
        return False, False
    explicit = _normalise_directory(model_path)
    if explicit is not None:
        ctc_ready = all(
            (explicit / name).is_file() and (explicit / name).stat().st_size > 0
            for name in (FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE)
        )
    else:
        ctc_ready = find_alignment_model_path(
            FIRERED_ASR2_CTC_MODEL_ID,
            model_cache_root=model_cache_root,
        ) is not None
    return ctc_ready, _find_ct_punc_model(model_cache_root) is not None


def _explicit_path_mismatch(model: ModelConfig, path: Path) -> str:
    """Reject an obvious model-family mix-up without blocking custom folders."""
    value = str(path).casefold().replace("_", "-")
    if model.engine in {"qwen-asr", "qwen", "qwen3-asr", "moss", "whisper"}:
        if "funasr" in value or "paraformer" in value:
            return "当前目录看起来属于 FunASR / Paraformer，不是当前模型。"
        if model.engine == "moss" and ("qwen3-asr" in value or "forcedaligner" in value or "forced-aligner" in value):
            return "当前目录看起来属于 Qwen3-ASR，不是 MOSS。"
        if model.engine == "whisper" and (
            "qwen3-asr" in value
            or "forcedaligner" in value
            or "forced-aligner" in value
            or "transcribe-diarize" in value
        ):
            return "当前目录看起来属于 Qwen3-ASR 或 MOSS，不是 Faster-Whisper。"
    if model.engine in {"funasr", "fun-asr"}:
        if "qwen3-asr" in value or "forcedaligner" in value or "forced-aligner" in value:
            return "当前目录看起来属于 Qwen3-ASR，不是 FunASR / Paraformer。"
        if "faster-whisper" in value or "faster_whisper" in value:
            return "当前目录看起来属于 Faster-Whisper，不是 FunASR / Paraformer。"
    return ""


_HF_EXPLICIT_ENGINES = frozenset({"qwen-asr", "qwen", "qwen3-asr", "moss", "whisper"})

# HF 模型目录必须能从 config.json 指认出模型家族；关键词按引擎收窄，
# 用于拒绝「选了 runtime / 缓存根目录」这类明显误选。匹配保持宽松：
# config.json 缺少可判字段时放行，避免挡掉合法的自定义模型目录。
_HF_ENGINE_CONFIG_KEYWORDS: dict[str, tuple[str, ...]] = {
    "qwen-asr": ("qwen",),
    "qwen": ("qwen",),
    "qwen3-asr": ("qwen",),
    "moss": ("moss",),
    "whisper": ("whisper",),
}

_RUNTIME_ROOT_HINT = "所选目录看起来不是该模型的模型目录（可能选了运行时/缓存根目录）"


def _explicit_directory_structure_error(engine: str, path: Path) -> str:
    """Return a detail string when a user-picked folder lacks the engine's model markers.

    v1.9.0 反馈：把整个 runtime 根目录选进「已有模型目录」会被嵌套的
    杂散权重文件误判为已安装。检查只认顶层（及 snapshots/<修订>/ 一层）
    的引擎标志文件，不递归找权重，因此多模型共存的根目录过不了校验。
    """
    if engine == "firered":
        return ""  # firered 分支已有自己的文件清单校验
    if engine in {"funasr", "fun-asr"}:
        return _funasr_explicit_structure_error(path)
    if engine in _HF_EXPLICIT_ENGINES:
        return _hf_explicit_structure_error(engine, path)
    return ""


def _config_marker_candidates(path: Path, name: str) -> list[Path]:
    """Top-level marker first, then one snapshot revision deep (hub cache layout)."""
    candidates = [path / name]
    snapshots = path / "snapshots"
    if snapshots.is_dir():
        try:
            revisions = sorted(
                (item for item in snapshots.iterdir() if item.is_dir()),
                key=lambda item: (item.stat().st_mtime, item.name),
                reverse=True,
            )
        except OSError:
            revisions = []
        candidates.extend(revision / name for revision in revisions)
    return candidates


def _hf_explicit_structure_error(engine: str, path: Path) -> str:
    config_path = next(
        (candidate for candidate in _config_marker_candidates(path, "config.json") if candidate.is_file()),
        None,
    )
    if config_path is None:
        return f"{_RUNTIME_ROOT_HINT}：未找到 Hugging Face 模型必需的 config.json。"
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, ValueError):
        return f"{_RUNTIME_ROOT_HINT}：config.json 无法解析为 JSON。"
    if not isinstance(config, dict):
        return f"{_RUNTIME_ROOT_HINT}：config.json 不是有效的模型配置。"
    keywords = _HF_ENGINE_CONFIG_KEYWORDS.get(engine, ())
    model_type = str(config.get("model_type") or "")
    architectures = config.get("architectures")
    if isinstance(architectures, (list, tuple)):
        architectures = " ".join(str(item) for item in architectures)
    else:
        architectures = str(architectures or "")
    fingerprint = f"{model_type} {architectures}".casefold()
    if not keywords or not fingerprint.strip():
        # 无法判别家族时不拦，保守兼容 sharded / 非标准布局。
        return ""
    if not any(keyword in fingerprint for keyword in keywords):
        found = model_type or architectures
        return f"{_RUNTIME_ROOT_HINT}：config.json 的模型类型「{found}」与当前引擎不匹配。"
    return ""


def _funasr_explicit_structure_error(path: Path) -> str:
    config_yaml = next(
        (candidate for candidate in _config_marker_candidates(path, "config.yaml") if candidate.is_file()),
        None,
    )
    if config_yaml is not None:
        mapping = _read_yaml_mapping(config_yaml)
        if mapping is not None and not str(mapping.get("model") or "").strip():
            return f"{_RUNTIME_ROOT_HINT}：config.yaml 缺少 model 配置。"
        return ""
    if any(candidate.is_file() for candidate in _config_marker_candidates(path, "configuration.json")):
        return ""
    return f"{_RUNTIME_ROOT_HINT}：未找到 FunASR 模型必需的 config.yaml 或 configuration.json。"


def _read_yaml_mapping(path: Path) -> dict | None:
    """Best-effort YAML read; None means "cannot judge", never a rejection."""
    try:
        import yaml
    except ImportError:
        return None
    try:
        loaded = yaml.safe_load(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - yaml.YAMLError 等一律按「读不到」处理
        return None
    return loaded if isinstance(loaded, dict) else None


_EXPLICIT_ENGINE_MARKERS: dict[str, tuple[str, ...]] = {
    **{engine: ("config.json",) for engine in _HF_EXPLICIT_ENGINES},
    "funasr": ("config.yaml", "configuration.json"),
    "fun-asr": ("config.yaml", "configuration.json"),
}


def _explicit_model_dir_with_marker(engine: str, path: Path) -> Path | None:
    """Return the directory that carries the engine marker AND usable weights.

    权重探测会递归，hub 缓存仓库根（snapshots 的上一级）能通过；但
    loader（resolve_engine_model_source）原样使用显式目录，需要的是
    snapshots/<修订>/ 那一层，状态行 path 指到仓库根会表现为「已安装
    但加载失败」。候选目录必须同时通过权重检查：中断下载常留下只有
    config.json 的新修订，跳过它继续找次新的完整修订。所有候选都缺
    权重时返回 None，由调用方报 path_invalid——宁可报错不给死路径。
    """
    markers = _EXPLICIT_ENGINE_MARKERS.get(engine, ())
    if not markers:
        return path
    for marker in markers:
        for candidate in _config_marker_candidates(path, marker):
            if candidate.is_file() and _model_directory_has_file(candidate.parent, require_weight=True):
                return candidate.parent
    return None


def _find_model_paths(
    model: ModelConfig,
    model_cache_root: str | Path | None = None,
) -> tuple[Path, list[str]] | None:
    if model.engine == "firered":
        ctc_path = find_alignment_model_path(FIRERED_ASR2_CTC_MODEL_ID, model_cache_root=model_cache_root)
        punc_path = _find_ct_punc_model(model_cache_root)
        if ctc_path is None and punc_path is None:
            return None
        missing: list[str] = []
        if ctc_path is None:
            missing.append("FireRedASR2-CTC")
        if punc_path is None:
            missing.append("FunASR ct-punc（自动标点）")
        return (ctc_path or punc_path, missing)
    if model.engine in {"qwen-asr", "qwen", "qwen3-asr", "moss", "whisper"}:
        # 全部走 HF → MS 双缓存发现：MOSS / Faster-Whisper / Qwen 对齐器
        # 的回退下载会落在 ModelScope 缓存里，同样视为已安装。
        main = _find_hub_model(model.model_ref, model_cache_root)
        if main is None:
            return None
        missing = [
            ref for ref in model.required_model_refs
            if _find_hub_model(ref, model_cache_root) is None
        ]
        return main, missing
    if model.engine in {"funasr", "fun-asr"}:
        for ref in (model.model_ref, *model.cache_refs):
            main = _find_modelscope_model(ref, model_cache_root)
            if main is not None:
                return main, []
        return None
    return None


def _find_ct_punc_model(model_cache_root: str | Path | None) -> Path | None:
    return _find_modelscope_model(CT_PUNC_MODEL_REF, model_cache_root)


def _modelscope_ref_candidates(model_ref: str) -> list[str]:
    """HF 仓库 ID 及其 ModelScope 镜像 ID（不同名时返回两者）。"""
    refs = [model_ref]
    mapped = modelscope_repo_id(model_ref)
    if mapped != model_ref:
        refs.append(mapped)
    return refs


def _find_huggingface_model(
    model_ref: str,
    model_cache_root: str | Path | None = None,
) -> Path | None:
    if not model_ref or "/" not in model_ref:
        return None
    for repo in _huggingface_repo_paths(model_ref, model_cache_root):
        snapshot_root = repo / "snapshots"
        candidates = (
            [path for path in snapshot_root.iterdir() if path.is_dir() and _model_directory_has_file(path, require_weight=True)]
            if snapshot_root.is_dir()
            else []
        )
        if candidates:
            return max(candidates, key=lambda path: path.stat().st_mtime)
        if repo.is_dir() and _model_directory_has_file(repo, require_weight=True):
            return repo
    return None


def _find_hub_model(model_ref: str, model_cache_root: str | Path | None = None) -> Path | None:
    return _find_huggingface_model(model_ref, model_cache_root) or _find_modelscope_model(model_ref, model_cache_root)


def _huggingface_repo_paths(
    model_ref: str,
    model_cache_root: str | Path | None = None,
) -> list[Path]:
    if not model_ref or "/" not in model_ref:
        return []
    owner, name = model_ref.split("/", 1)
    repo_dir_name = f"models--{owner}--{name}"
    return _unique_paths(root / repo_dir_name for root in _huggingface_cache_roots(model_cache_root))


def _find_modelscope_model(
    model_ref: str,
    model_cache_root: str | Path | None = None,
) -> Path | None:
    model_name = model_ref.strip()
    if not model_name:
        return None
    # HF 回退下载可能落在组织名不同的 ModelScope 镜像仓库（如 MOSS）。
    refs = [model_name]
    mapped = modelscope_repo_id(model_name)
    if mapped != model_name:
        refs.append(mapped)
    for ref in refs:
        parts = [part for part in ref.split("/") if part]
        for root in _modelscope_cache_roots(model_cache_root):
            for candidate in _modelscope_repo_candidates(root, parts):
                resolved = _modelscope_snapshot_dir(candidate)
                if resolved is not None:
                    return resolved
            for parent in (root, root / "models", root / "hub"):
                if not parent.is_dir():
                    continue
                try:
                    for candidate in parent.iterdir():
                        if candidate.is_dir() and ref.lower() in candidate.name.lower():
                            resolved = _modelscope_snapshot_dir(candidate)
                            if resolved is not None:
                                return resolved
                except OSError:
                    continue
    return None


def _modelscope_repo_candidates(root: Path, parts: list[str]) -> list[Path]:
    """Cover both the legacy ``<owner>/<name>`` and the hub-style ``<owner>--<name>`` layouts."""
    candidates = [root.joinpath(*parts), root / "models" / Path(*parts), root / "hub" / Path(*parts)]
    if len(parts) == 2:
        joined = "--".join(parts)
        candidates.extend([root / joined, root / "models" / joined, root / "hub" / joined])
    if len(parts) == 1:
        candidates.extend([root / "iic" / parts[0], root / "damo" / parts[0]])
    return candidates


def _modelscope_snapshot_dir(candidate: Path) -> Path | None:
    """Return the newest snapshot of a hub-style ModelScope repo, else the repo dir itself."""
    if not candidate.is_dir():
        return None
    snapshots = candidate / "snapshots"
    if snapshots.is_dir():
        revisions = [
            path for path in snapshots.iterdir()
            if path.is_dir() and _model_directory_has_file(path, require_weight=True)
        ]
        if revisions:
            return max(revisions, key=lambda path: path.stat().st_mtime)
    return candidate if _model_directory_has_file(candidate, require_weight=True) else None


def _model_directory_has_file(path: Path, *, require_weight: bool = False) -> bool:
    """Return whether a model directory contains a non-empty usable file."""
    pending = [path]
    visited: set[str] = set()
    while pending:
        current = pending.pop()
        try:
            key = str(current.resolve(strict=False)).casefold()
            if key in visited:
                continue
            visited.add(key)
            children = list(current.iterdir())
        except OSError:
            continue
        for child in children:
            try:
                if child.is_file():
                    if child.stat().st_size <= 0:
                        continue
                    if not require_weight or child.suffix.casefold() in _MODEL_WEIGHT_SUFFIXES:
                        return True
                elif child.is_dir():
                    pending.append(child)
            except OSError:
                continue
    return False


def _huggingface_cache_roots(model_cache_root: str | Path | None = None) -> list[Path]:
    env = os.environ
    roots: list[Path] = []
    for key in ("HF_HUB_CACHE", "HUGGINGFACE_HUB_CACHE"):
        if env.get(key):
            roots.append(Path(env[key]).expanduser())
    if env.get("HF_HOME"):
        roots.append(Path(env["HF_HOME"]).expanduser() / "hub")
    managed_root = resolve_model_cache_root(model_cache_root)
    roots.append(managed_root / "huggingface" / "hub")
    # 兼容直接落在缓存根本体的 hub 布局（faster-whisper 早期版本曾把
    # download_root 指到裸根）：已下载的权重仍可被发现，无需重新下载。
    roots.append(managed_root)
    roots.append(Path.home() / ".cache" / "huggingface" / "hub")
    return _unique_paths(roots)


def _modelscope_cache_roots(model_cache_root: str | Path | None = None) -> list[Path]:
    env = os.environ
    roots: list[Path] = []
    for key in ("MODELSCOPE_CACHE", "MODELSCOPE_HOME"):
        if env.get(key):
            roots.append(Path(env[key]).expanduser())
    managed_root = resolve_model_cache_root(model_cache_root)
    roots.append(managed_root / "modelscope")
    roots.append(Path.home() / ".cache" / "modelscope" / "hub")
    return _unique_paths(roots)


def _unique_paths(paths: Iterable[Path]) -> list[Path]:
    result: list[Path] = []
    seen: set[str] = set()
    for path in paths:
        resolved = str(path.resolve(strict=False)).casefold()
        if resolved not in seen:
            seen.add(resolved)
            result.append(path)
    return result


__all__ = ["LocalModelStatus", "inspect_local_model", "local_model_payload", "prepare_local_model"]
