# pyright: reportAny=false, reportUnusedCallResult=false

from __future__ import annotations

import html
import json
import locale
import os
import queue
import subprocess
import sys
import threading
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from threading import Event
from typing import BinaryIO, Final, TextIO, final

from maw.project_tracks import get_main_track
from maw.editor_entry_policy import require_standalone_editor, should_generate_standalone_editor
from maw.console import configure_utf8_environment
from maw.asr.common import parse_duration
from maw.audio_diagnostics import empty_transcription_error, is_empty_transcription_error
from maw.ffmpeg import MACOS_FFMPEG_CANDIDATE_DIRECTORIES, bundled_ffmpeg_directory, ffmpeg_search_path, resolve_ffmpeg_tools
from maw.gui_config import QWEN_AUDIO_31_MODEL_ID, QWEN_AUDIO_MODEL_ID, DEFAULT_MODEL_ID, DEFAULT_ENV_PATH, effective_config, load_env
from maw.gui_platform import asset_path, popen_process_tree, process_group_kwargs, release_process_tree, restore_host_library_path, terminate_process_tree
from maw.media import read_bwf_time_reference
from maw.output_naming import debug_artifact_path, maw_root
from maw.qwen_audio import split_qwen_audio_hotwords
from maw.local_runtime import default_runtime_root, model_cache_environment
from maw.local_debug import local_debug_manifest_path
from maw.runtimes import LOCAL

# 快速测试（testRun）只转写媒体开头一小段：音频侧经 ``--length-limit`` 截断，
# 画面缓存经 ``MAW_MEDIA_KEYFRAMES_LIMIT`` 共用同一上限，两处数值必须同源。
TEST_RUN_LENGTH_LIMIT: Final = "2m"
TEST_RUN_KEYFRAME_LIMIT_SEC: Final = int(parse_duration(TEST_RUN_LENGTH_LIMIT))


def _test_run_limit_label() -> str:
    seconds = TEST_RUN_KEYFRAME_LIMIT_SEC
    return f"{seconds // 60} 分钟" if seconds % 60 == 0 else f"{seconds} 秒"


@dataclass(frozen=True, slots=True)
class OutputPaths:
    srt: Path
    json: Path
    html: Path


@dataclass(frozen=True, slots=True)
class TranscriptionRequest:
    media_path: Path
    srt_path: Path
    model: str = DEFAULT_MODEL_ID
    language: str = ""
    api_key: str = ""
    length_limit: str = ""
    test_run: bool = False
    max_len: str = ""
    min_len: str = ""
    gap_split: str = ""
    strip_tail_punct: str = "，。；,.;"
    extra_strong_punct: str = ""
    qwen_audio_context: str = ""
    qwen_audio_hotwords: str = ""
    qwen_audio_hotwords_file: str = ""
    qwen_audio_vocabulary_id: str = ""
    qwen_audio_hotword_weight: str = ""
    qwen_keep_dialect: bool = False
    soniox_context: dict[str, object] | None = None
    region: str = ""
    workspace_id: str = ""
    provider: str = "qwen"
    base_url: str = ""
    speaker_colors: bool = False
    generate_spectral: bool = False
    generate_keyframes: bool = True
    generate_thumbnails: bool = False
    ui_language: str = "zh"
    generate_html: bool = True
    srt_only: bool = False
    debug_raw: bool = False
    engine: str = ""
    firered_punc: str = "ct-punc"
    model_path: str = ""
    model_cache_root: str = ""
    device: str = "auto"
    forced_aligner: str = ""
    alignment_model: str = ""
    alignment_model_path: str = ""
    openai_prompt: str = ""
    openai_keywords: tuple[str, ...] = ()
    openai_diarize: bool = False
    moss_keyterms: tuple[str, ...] = ()
    runtime_python: str = ""
    postprocess_plan: dict[str, object] | None = None
    postprocess_llm_settings: dict[str, dict[str, str]] | None = None
    audio_track: int = 0
    default_audio_track: int | None = None
    max_words: str = ""
    min_words: str = ""
    audio_track_count: int | None = None
    omit_srt: bool = False
    transcript: bool = False
    transcript_edits: dict | None = None
    burn_output: bool = False
    output_names: dict[str, str] | None = None
    hotword_scope: dict | None = None


@dataclass(frozen=True, slots=True)
class TranscriptionResult:
    srt_path: Path
    json_path: Path
    html_path: Path | None
    raw_path: Path | None = None
    variants: Mapping[str, Path] | None = None
    incomplete: bool = False


ProgressCallback = Callable[[str], None]
ProcessStartCallback = Callable[[int], None]


@final
class TranscriptionCancelledError(Exception):
    """Raised after a user requests cancellation."""

    def __init__(self) -> None:
        super().__init__("Transcription cancelled")


@final
class TranscriptionProcessError(Exception):
    """Raised when the transcription subprocess exits unsuccessfully."""

    exit_code: int
    output: tuple[str, ...]

    def __init__(self, exit_code: int, output: Sequence[str] = ()) -> None:
        self.exit_code = exit_code
        self.output = tuple(output)
        detail = _tail_output(self.output)
        message = f"Transcription failed with exit code {exit_code}"
        hint = _native_crash_hint(exit_code)
        if hint:
            message += f" {hint}"
        if detail:
            message += f": {detail}"
        super().__init__(message)


_WINDOWS_ACCESS_VIOLATION = 0xC0000005


def _native_crash_hint(exit_code: int) -> str:
    """识别 Windows 原生崩溃退出码，给出可操作的排查提示。

    子进程被 OS 直接终止（而非 Python 异常退出）时，returncode 是
    NTSTATUS 码；0xC0000005（访问冲突）最常见于本地 GPU 引擎在显卡驱动
    CUDA 初始化阶段原生崩溃。机器无恙时表现为偶发，驱动状态损坏时逐次
    复现，重启或更新驱动后恢复。
    """
    if (exit_code & 0xFFFFFFFF) != _WINDOWS_ACCESS_VIOLATION:
        return ""
    return (
        "（0xC0000005：子进程原生访问冲突，常见于显卡驱动 CUDA 初始化失败。"
        "请重启电脑后重试；仍崩溃时更新 NVIDIA 驱动，或把设备改为 CPU 再试一次。）"
    )


def _tail_output(output: Sequence[str], limit: int = 1) -> str:
    """取子进程失败输出的最后若干行，用于透传具体失败原因。"""
    lines = [line.strip() for line in output if line.strip()]
    if not lines:
        return ""
    return " | ".join(lines[-limit:])


@final
class MissingOutputError(Exception):
    """Raised when a successful child process omits a promised artifact."""

    label: str
    path: Path

    def __init__(self, label: str, path: Path) -> None:
        self.label = label
        self.path = path
        super().__init__(f"{label} output was not created: {path}")


def build_output_paths(srt_path: Path, media_path: Path | None = None) -> OutputPaths:
    """展开 srt 及其工程/HTML 副本路径。

    ``media_path`` 缺省时保持旧行为：HTML 与 srt 同目录。传入媒体路径后，
    HTML 属于「其余文件」，一律落入 ``output_naming.maw_root(media_path)``。
    """
    srt = Path(srt_path).expanduser().resolve()
    if media_path is None:
        html = srt.with_suffix(".edit.html")
    else:
        html = maw_root(media_path) / f"{srt.stem}.edit.html"
    return OutputPaths(srt=srt, json=srt.with_suffix(".mosp"), html=html)


def raw_response_path(srt_path: Path, media_path: Path | None = None) -> Path:
    output = Path(srt_path).expanduser().resolve()
    if media_path is None:
        return output.with_suffix(".asr-response.json")
    return debug_artifact_path(
        media_path,
        output,
        ".asr-response.json",
        explicit_output=True,
    )


def unique_output_path(srt_path: Path, media_path: Path | None = None) -> Path:
    """为已有输出及其工程副本选择一个不会覆盖文件的新路径。"""
    original = Path(srt_path).expanduser()

    def occupied(candidate: Path) -> bool:
        paths = build_output_paths(candidate, media_path)
        return any(path.exists() for path in (paths.srt, paths.json, paths.html))

    if not occupied(original):
        return original

    index = 1
    while True:
        candidate = original.with_name(f"{original.stem}-{index}{original.suffix}")
        if not occupied(candidate):
            return candidate
        index += 1


PROVIDER_SRT_TAGS: Final = {
    "qwen": ".qwen3-asr-api",
    "soniox": ".soniox",
    "doubao": ".doubao",
    "moss": ".moss-pro",
    "local": ".qwen-asr-local",
    "bcut": ".bcut",
    "tencent": ".tencent-asr",
    "openai": ".custom-asr",
}


def with_test_suffix(path: Path) -> Path:
    """Append the test marker before the extension without duplicating it."""
    path = Path(path)
    if path.stem.lower().endswith("-test"):
        return path
    return path.with_name(f"{path.stem}-test{path.suffix}")


def _srt_model_tag(provider: str, model: str) -> str:
    """返回带前导点的模型/供应商文件名段（local 细分引擎；qwen 细分音频模型）。"""
    if provider == "qwen" and model.startswith("fun-asr"):
        return ".fun-asr"
    if provider == "qwen" and model in (QWEN_AUDIO_MODEL_ID, QWEN_AUDIO_31_MODEL_ID):
        return ".qwen-audio"
    if provider == "local":
        local_model = model.casefold()
        if "sensevoice" in local_model:
            return ".sensevoice-local"
        if "funasr" in local_model or "fun-asr" in local_model:
            return ".funasr-local"
        if "qwen3-asr-1.7b" in local_model:
            return ".qwen3-asr-1.7b-local"
        if "moss" in local_model:
            return ".moss-local"
        if "firered" in local_model or "fire-red" in local_model:
            return ".firered-local"
        if "whisper" in local_model:
            return ".whisper-local"
        return ".qwen-asr-local"
    return PROVIDER_SRT_TAGS.get(provider, PROVIDER_SRT_TAGS["qwen"])


def default_srt_path(
    media_path: Path,
    provider: str = "qwen",
    model: str = DEFAULT_MODEL_ID,
    test_run: bool = False,
    *,
    attach_model_name: bool | None = None,
    subfolder: bool | None = None,
) -> Path:
    """媒体对应的默认 SRT 输出路径。

    - ``attach_model_name``：为 None 时读取用户配置（默认不附加模型/供应商段）；
      False 产出 ``<stem>.srt``。
    - ``subfolder``：为 None 时读取用户配置；True 时落入
      ``output_naming.maw_root(media)``（共享 ``_maw`` 或每视频子目录）。
    """
    media = Path(media_path).expanduser()
    config = effective_config()
    if attach_model_name is None:
        attach_model_name = bool(config.attach_model_name)
    if subfolder is None:
        subfolder = bool(config.output_subfolder)
    tag = _srt_model_tag(provider, model) if attach_model_name else ""
    if subfolder:
        output = maw_root(media) / f"{media.stem}{tag}.srt"
    else:
        output = media.with_name(f"{media.stem}{tag}.srt")
    return with_test_suffix(output) if test_run else output


def build_transcribe_command(
    request: TranscriptionRequest,
    *,
    executable: Path | str | None = None,
    frozen: bool | None = None,
) -> list[str]:
    exe = str(executable or sys.executable)
    is_frozen = bool(getattr(sys, "frozen", False) if frozen is None else frozen)
    is_soniox = request.provider == "soniox"
    is_tencent = request.provider == "tencent"
    is_bcut = request.provider == "bcut"
    is_openai = request.provider == "openai"
    is_doubao = request.provider == "doubao"
    is_moss = request.provider == "moss"
    is_local = request.provider == "local"
    provider = request.provider if request.provider in {
        "local", "soniox", "doubao", "bcut", "tencent", "openai", "moss",
    } else "qwen"
    module_name = f"maw.asr.{provider}"
    if is_local and request.runtime_python:
        # Embedded Python ignores cwd/PYTHONPATH; the local entrypoint bootstraps
        # the copied package root before loading the optional model libraries.
        script = (
            asset_path("local-runtime/maw/asr/local.py") if is_frozen
            else Path(__file__).resolve().parent / "asr" / "local.py"
        )
        command = [request.runtime_python, str(script)]
    elif is_frozen:
        if is_local:
            command = [exe, "--transcribe-local"]
        elif is_bcut:
            command = [exe, "--transcribe-bcut"]
        elif is_tencent:
            command = [exe, "--transcribe-tencent"]
        elif is_openai:
            command = [exe, "--transcribe-openai"]
        elif is_doubao:
            command = [exe, "--transcribe-doubao"]
        elif is_moss:
            command = [exe, "--transcribe-moss"]
        else:
            command = [exe, "--transcribe-soniox" if is_soniox else "--transcribe"]
    else:
        command = [exe, "-m", module_name]
    command.append(str(request.media_path))
    command.extend(["--output", str(build_output_paths(request.srt_path).srt), "--json", "--no-html"])
    if not request.srt_only or request.generate_spectral:
        command.append("--with-waveform")
    command.extend(["--audio-track", str(request.audio_track)])
    if request.default_audio_track is not None:
        command.extend(["--default-audio-track", str(request.default_audio_track)])
    if request.generate_spectral:
        command.append("--with-spectral")
    if request.debug_raw:
        command.append("--debug-raw")
    if is_local:
        _append_option(command, "--engine", request.engine or "qwen-asr")
        _append_option(command, "--model", request.model)
        _append_option(command, "--model-path", request.model_path)
        _append_option(command, "--device", request.device)
        _append_option(command, "--forced-aligner", request.forced_aligner)
        # MOSS runs in its own Transformers 5.x environment.  The shared
        # Qwen/FireRed aligner belongs to the normal local runtime, so MOSS is
        # aligned by the Launcher after its coarse project has been written.
        # Keeping the flags out of the MOSS child prevents it from importing a
        # conflicting qwen-asr installation before the hand-off.
        local_engine = str(request.engine or "").strip().casefold()
        if local_engine == "firered":
            _append_option(command, "--firered-punc", request.firered_punc)
        if local_engine != "moss":
            _append_option(command, "--alignment-model", request.alignment_model)
            _append_option(command, "--alignment-model-path", request.alignment_model_path)
        if request.speaker_colors and local_engine == "moss":
            command.append("--speaker-colors")
    elif is_soniox:
        _append_option(command, "--model", request.model if request.model != DEFAULT_MODEL_ID else "")
        if request.speaker_colors:
            command.append("--speaker-colors")
        _append_option(command, "--language", request.language)
        if request.soniox_context:
            _append_option(
                command,
                "--context-json",
                json.dumps(request.soniox_context, ensure_ascii=False, separators=(",", ":")),
            )
    elif is_tencent:
        _append_option(command, "--model", request.model)
        _append_option(command, "--language", request.language)
        if request.speaker_colors:
            command.append("--speaker-colors")
    elif is_doubao:
        _append_option(command, "--model", request.model)
        _append_option(command, "--language", request.language)
        if request.speaker_colors:
            command.append("--speaker-colors")
    elif is_moss:
        _append_option(command, "--model", request.model)
        # MOSS 自动识别语言，不下发 --language；说话人分离为模型固有输出。
        for keyterm in request.moss_keyterms:
            command.extend(["--keyterm", keyterm])
        if request.speaker_colors:
            command.append("--speaker-colors")
    elif is_bcut:
        # 必剪接口无语言/模型/说话人参数，这里一律不下发
        pass
    elif is_openai:
        _append_option(command, "--base-url", request.base_url)
        _append_option(command, "--model", request.model)
        _append_option(command, "--language", request.language)
        _append_option(command, "--prompt", request.openai_prompt)
        for keyword in request.openai_keywords:
            _append_option(command, "--keyword", keyword)
        if request.openai_diarize:
            command.append("--diarize")
    else:
        _append_option(command, "--model", request.model or DEFAULT_MODEL_ID)
        _append_option(command, "--region", request.region)
        if request.speaker_colors and (
            request.model.startswith("fun-asr")
            or request.model in (QWEN_AUDIO_MODEL_ID, QWEN_AUDIO_31_MODEL_ID)
        ):
            command.append("--speaker-colors")
        _append_option(command, "--language", request.language)
    # 空串也是有效设置：不使用标点断句，不回退到各入口的默认值。
    command.append(f"--extra-strong-punct={request.extra_strong_punct}")
    _append_option(command, "--length-limit", request.length_limit)
    _append_option(command, "--max-len", request.max_len)
    _append_option(command, "--min-len", request.min_len)
    _append_option(command, "--max-words", request.max_words)
    _append_option(command, "--min-words", request.min_words)
    _append_option(command, "--gap-split", request.gap_split)
    # 始终显式下发（含空串）：空串表示共享保留符号配置要求完全不剥尾。
    command.extend(["--strip-tail-punct", request.strip_tail_punct])
    if request.provider == "qwen" and request.model in (QWEN_AUDIO_MODEL_ID, QWEN_AUDIO_31_MODEL_ID):
        _append_option(command, "--vocabulary-id", request.qwen_audio_vocabulary_id)
        _append_option(command, "--hotword-weight", request.qwen_audio_hotword_weight)
        _append_option(command, "--context", request.qwen_audio_context)
        if request.qwen_keep_dialect and request.model == QWEN_AUDIO_31_MODEL_ID:
            command.append("--keep-dialect")
        if request.qwen_audio_hotwords_file:
            _append_option(command, "--hotword-file", request.qwen_audio_hotwords_file)
        else:
            for hotword in split_qwen_audio_hotwords(request.qwen_audio_hotwords):
                command.extend(["--hotword", hotword])
    return command


def build_serve_command(
    json_path: Path | None,
    media_path: Path | None,
    port: int,
    *,
    executable: Path | str | None = None,
    frozen: bool | None = None,
    remember_media: bool = False,
) -> list[str]:
    exe = str(executable or sys.executable)
    is_frozen = bool(getattr(sys, "frozen", False) if frozen is None else frozen)
    script = Path(__file__).resolve().parents[1] / "server-editor" / "serve.py"
    command = [exe, "--serve"] if is_frozen else [exe, str(script)]
    if json_path is None:
        # 不传位置参数也不加 --blank：由服务器按「自动打开上次工程」设置
        # 决定恢复最近工程或启动空白编辑器（无记录时同样回落为空白）。
        pass
    else:
        command.append(str(json_path))
        if media_path:
            command.extend(["-m", str(media_path)])
            if remember_media:
                command.append("--remember-media")
    command.extend(["--port", str(port)])
    return command


def build_alignment_serve_command(
    project_path: Path,
    script_path: Path,
    media_path: Path | None,
    port: int,
    *,
    gap_remove: Mapping[str, object] | None = None,
    auto_mark_silence: bool = True,
    executable: Path | str | None = None,
    frozen: bool | None = None,
) -> list[str]:
    """Build the command for the standalone speech-alignment server."""
    exe = str(executable or sys.executable)
    is_frozen = bool(getattr(sys, "frozen", False) if frozen is None else frozen)
    script = Path(__file__).resolve().parents[1] / "server-align" / "serve.py"
    command = [exe, "--serve-alignment"] if is_frozen else [exe, str(script)]
    command.extend([str(project_path), str(script_path)])
    if media_path:
        command.extend(["--media", str(media_path)])
    if not auto_mark_silence:
        command.append("--no-auto-mark-silence")
    for option, name in (
        ("--gap-minimum-ms", "minimum_ms"),
        ("--gap-threshold-db", "threshold_db"),
        ("--gap-hysteresis-db", "hysteresis_db"),
        ("--gap-lead-in-ms", "lead_in_ms"),
        ("--gap-lead-out-ms", "lead_out_ms"),
    ):
        if gap_remove is not None and name in gap_remove:
            command.extend([option, str(gap_remove[name])])
    command.extend(["--port", str(port)])
    return command


def run_transcription(
    request: TranscriptionRequest,
    *,
    on_event: ProgressCallback | None = None,
    cancel_event: Event | None = None,
    executable: Path | str | None = None,
    frozen: bool | None = None,
    on_process_start: ProcessStartCallback | None = None,
    managed_workspace: Path | None = None,
) -> TranscriptionResult:
    if cancel_event and cancel_event.is_set():
        raise TranscriptionCancelledError
    paths = build_output_paths(request.srt_path, request.media_path)
    paths.srt.parent.mkdir(parents=True, exist_ok=True)
    env = _child_environment(
        os.environ,
        request.api_key,
        request.workspace_id,
        request.provider,
        request.model_cache_root,
        request.engine,
        request.base_url,
        generate_keyframes=request.generate_keyframes,
        generate_thumbnails=request.generate_thumbnails,
        test_run=request.test_run,
    )
    env.pop("MAW_INTERNAL_RECOGNITION_STAGE", None)
    env.pop("MAW_INTERNAL_TRANSCRIPT", None)
    transcript = None
    if managed_workspace is not None:
        if managed_workspace.resolve(strict=True) != paths.srt.parent:
            raise ValueError("Invalid recognition workspace")
        env["MAW_INTERNAL_RECOGNITION_STAGE"] = str(paths.srt.parent)
        if request.transcript:
            transcript = paths.srt.with_suffix(".txt")
            env["MAW_INTERNAL_TRANSCRIPT"] = transcript.name
    if request.test_run and request.generate_keyframes and on_event is not None:
        # 快速测试的画面缓存与音频截断同范围，提前一句说明，避免用户把
        # 「画面带只有前几分钟的帧」当成缺陷。
        on_event(f"[info] 快速测试模式：画面缓存只生成前 {_test_run_limit_label()}")
    if request.provider == "local" and request.runtime_python:
        # 本地引擎子进程跑在托管 venv 的宿主解释器上（见 build_transcribe_command），
        # 与冻结包内更旧的 libexpat / libssl 不兼容，需要还原系统动态库搜索路径。
        env = restore_host_library_path(env)
    command = build_transcribe_command(request, executable=executable, frozen=frozen)
    process = popen_process_tree(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        env=env,
        cwd=str(Path(__file__).resolve().parents[1]),
        **process_group_kwargs(),
    )
    if on_process_start is not None:
        on_process_start(process.pid)
    collected: list[str] = []

    def forward(line: str) -> None:
        collected.append(line)
        if on_event:
            on_event(line)

    try:
        _stream_process(process, forward, cancel_event)
    finally:
        release_process_tree(process)
    if process.returncode != 0:
        if is_empty_transcription_error(collected):
            if cancel_event and cancel_event.is_set():
                raise TranscriptionCancelledError
            raise empty_transcription_error(
                request.audio_track_count, audio_track=request.audio_track,
                detail=str(TranscriptionProcessError(process.returncode, output=collected)),
            )
        raise TranscriptionProcessError(process.returncode, output=collected)
    _require_output(paths.srt, "SRT")
    _require_output(paths.json, "JSON")
    try:
        from maw.project import normalize_project
        generated = json.loads(paths.json.read_text(encoding="utf-8"))
        project = normalize_project(generated)
    except (OSError, UnicodeError, ValueError):
        # Preserve existing optional-HTML handling for unreadable projects;
        # malformed output is not evidence of an empty ASR response.
        project = None
    segments = get_main_track(project)["segments"] if isinstance(project, dict) else None
    if isinstance(segments, list) and not any(
        isinstance(segment, dict) and str(segment.get("text") or "").strip() for segment in segments
    ):
        error = empty_transcription_error(request.audio_track_count, audio_track=request.audio_track)
        if cancel_event and cancel_event.is_set():
            raise TranscriptionCancelledError
        raise error
    if request.hotword_scope is not None and not request.srt_only:
        # Bind before checkpointing or running post-processing. Preserve the
        # child writer's media paths, timings, and optional metadata verbatim.
        from maw.project_io import write_serialized_mosp
        if project is None:
            raise ValueError("无法为转写结果关联专题热词。")
        generated["hotword_scope"] = request.hotword_scope
        write_serialized_mosp(paths.json, json.dumps(generated, ensure_ascii=False, indent=2) + "\n")
    raw_path = (
        local_debug_manifest_path(
            paths.srt,
            media_path=request.media_path,
            explicit_output=True,
        )
        if request.debug_raw and request.provider == "local"
        else (
            raw_response_path(paths.srt, request.media_path)
            if request.debug_raw
            else None
        )
    )
    if raw_path is not None:
        if managed_workspace is not None:
            raw_path = paths.srt.parent / raw_path.name
        _require_output(raw_path, "debug response/artifact manifest")
    html_path = None
    if should_generate_standalone_editor(request.generate_html):
        try:
            # HTML 落 media 对应的 _maw 根；该目录可能尚未创建（srt 仍在媒体旁时）。
            paths.html.parent.mkdir(parents=True, exist_ok=True)
            html_path = render_editor_html(paths.json, request.media_path, paths.html, request.ui_language)
        except Exception as error:  # HTML is optional; preserve successful SRT/JSON outputs.
            (on_event or _ignore)(f"[warning] 编辑器 HTML 生成失败，SRT/JSON 已保留：{error}")
    if transcript:
        _require_output(transcript, "TXT")
    return TranscriptionResult(
        variants={"txtPath": transcript} if transcript else None,
        srt_path=paths.srt,
        json_path=paths.json,
        html_path=html_path,
        raw_path=raw_path,
    )


def render_editor_html(json_path: Path, media_path: Path, html_path: Path, ui_language: str = "zh") -> Path | None:
    require_standalone_editor()
    try:
        from edit import get_app_version, media_tag, render_editor_page
        from maw.project import normalize_project
    except ImportError:
        return None

    project = json.loads(Path(json_path).read_text(encoding="utf-8"))
    normalized = normalize_project(project)
    media = Path(media_path).expanduser().resolve()
    normalized.pop("media_time_reference", None)
    media_time_reference = read_bwf_time_reference(media)
    if media_time_reference is not None:
        normalized["media_time_reference"] = media_time_reference
    try:
        media_url = media.relative_to(Path(html_path).parent.resolve()).as_posix()
    except ValueError:
        media_url = media.as_uri()
    content = render_editor_page(
        title=f"MAWE - {Path(json_path).name}",
        media_html=media_tag(media, media_url),
        data_json=json.dumps(normalized, ensure_ascii=False),
        filename_base_json=json.dumps(Path(json_path).stem, ensure_ascii=False),
        stickers_json="[]",
        sticker_root_json="null",
        ui_language_json=json.dumps("en" if ui_language == "en" else "zh"),
        app_version=html.escape(f"v{get_app_version()}"),
        json_display=html.escape(Path(json_path).name),
        json_name_class="",
        media_name_display=html.escape(media.name),
        media_name_title=html.escape(str(media)),
        media_name_class="",
    )
    Path(html_path).write_text(content, encoding="utf-8", newline="\n")
    return Path(html_path)


def _stream_process(process: subprocess.Popen[bytes], on_event: ProgressCallback, cancel_event: Event | None) -> None:
    lines: queue.Queue[str | None] = queue.Queue()
    reader = threading.Thread(target=_read_process_lines, args=(process.stdout, lines), daemon=True)
    reader.start()
    while True:
        if cancel_event and cancel_event.is_set():
            _terminate(process)
            raise TranscriptionCancelledError
        try:
            line = lines.get(timeout=0.1)
        except queue.Empty:
            if process.poll() is not None and not reader.is_alive():
                break
            continue
        if line is None:
            break
        text = line.rstrip("\r\n")
        if text:
            on_event(text)
    process.wait()


def _decode_process_output(value: bytes | str) -> str:
    if isinstance(value, str):
        return value
    if value.startswith(b"\xef\xbb\xbf"):
        value = value[3:]
    utf8 = value.decode("utf-8", errors="replace")
    if "\ufffd" not in utf8:
        return utf8
    # On an English Windows runner, ``mbcs`` may decode GBK bytes as Latin-1
    # mojibake without replacement characters. Prefer the explicit GBK codec
    # before the locale-dependent Windows ANSI codec.
    encodings = ["cp936", "mbcs", locale.getpreferredencoding(False)]
    candidates = []
    for encoding in encodings:
        try:
            candidates.append(value.decode(encoding, errors="replace"))
        except (LookupError, UnicodeError):
            continue
    return min(candidates or [utf8], key=lambda text: text.count("\ufffd"))


def _read_process_lines(stdout: BinaryIO | TextIO | None, lines: queue.Queue[str | None]) -> None:
    if stdout is not None:
        for line in stdout:
            lines.put(_decode_process_output(line))
    lines.put(None)


def _child_environment(
    parent: Mapping[str, str],
    api_key: str,
    workspace_id: str = "",
    provider: str = "qwen",
    model_cache_root: str = "",
    engine: str = "",
    base_url: str = "",
    generate_keyframes: bool = True,
    generate_thumbnails: bool = True,
    test_run: bool = False,
) -> dict[str, str]:
    env = dict(parent)
    # The bundled local-runtime Python is not itself PyInstaller-frozen, so
    # pass the parent process's resolved configuration file explicitly.
    env["MAW_ENV_FILE"] = str(DEFAULT_ENV_PATH)
    env["PYTHONUNBUFFERED"] = "1"
    if not generate_keyframes:
        # 「生成缩略图」开关经子进程环境变量穿透转写管线：关闭时跳过整个画面
        # 缓存阶段（关键帧底图与高精度网格都不生成），与 MAW_MEDIA_THUMBNAILS
        # 同一套穿透模式。
        env["MAW_MEDIA_KEYFRAMES"] = "0"
    if not generate_thumbnails:
        # 「生成视频缩略图」开关经子进程环境传给 embed_media_caches，
        # 免去在每个 provider CLI 的长参数签名里逐一透传。
        env["MAW_MEDIA_THUMBNAILS"] = "0"
    if test_run:
        # 快速测试与音频侧截断（length_limit）同源：画面缓存只生成前 N 秒，
        # 与转写范围一致；开关语义（MAW_MEDIA_KEYFRAMES/THUMBNAILS）不受影响。
        env["MAW_MEDIA_KEYFRAMES_LIMIT"] = str(TEST_RUN_KEYFRAME_LIMIT_SEC)
    configure_utf8_environment(env)
    configured_path = parent.get("FFMPEG_PATH") or load_env(DEFAULT_ENV_PATH).get("FFMPEG_PATH", "")
    lookup_path = _ffmpeg_search_path(env.get("PATH", "")) or ""
    tools = resolve_ffmpeg_tools(
        configured_path=configured_path or None,
        environment=env,
        search_path=lookup_path,
        platform=sys.platform,
        macos_directories=MACOS_FFMPEG_CANDIDATE_DIRECTORIES,
    )
    # Put the exact directories selected by the shared resolver in front of
    # the inherited PATH. This keeps a child CLI's independent resolution
    # aligned with the Launcher process, including bundled and Homebrew tools.
    for executable in (tools.ffprobe, tools.ffmpeg):
        if executable is not None:
            _prepend_ffmpeg_path(env, str(executable.parent))
    final_path = _ffmpeg_search_path(env.get("PATH", ""))
    if final_path:
        env["PATH"] = final_path
    if provider == "soniox":
        if api_key:
            env["SONIOX_API_KEY"] = api_key
    elif provider == "doubao":
        if api_key:
            env["VOLC_API_KEY"] = api_key
    elif provider == "moss":
        if api_key:
            env["MOSS_API_KEY"] = api_key
    elif provider == "bcut":
        pass  # 必剪为非官方免 Key 接口，无需注入凭据
    elif provider == "tencent":
        if api_key:
            env["TENCENT_SECRET_ID"] = api_key
        secret_key = parent.get("TENCENT_SECRET_KEY") or load_env(DEFAULT_ENV_PATH).get("TENCENT_SECRET_KEY", "")
        if secret_key:
            env["TENCENT_SECRET_KEY"] = secret_key
    elif provider == "openai":
        if api_key:
            env["MAW_OPENAI_ASR_API_KEY"] = api_key
        if base_url:
            env["MAW_OPENAI_ASR_BASE_URL"] = base_url
    else:
        if api_key:
            env["DASHSCOPE_API_KEY"] = api_key
        if workspace_id:
            env["DASHSCOPE_WORKSPACE_ID"] = workspace_id
    if provider == "local":
        env.update(model_cache_environment(model_cache_root))
        # 托管 runtime 依赖目录按平台安装模式解析：Windows 打包/源码为
        # <runtime-root>/site-packages；unix 打包为宿主 venv 的
        # lib/python3.x/site-packages。打包版的嵌入式 Python 由 python*._pth
        # 自带该路径（且 _pth 模式忽略 PYTHONPATH，写上无副作用）；源码模式
        # 复用开发环境解释器，必须显式前置，否则转写子进程 import 托管依赖
        # （moss_transcribe_diarize 等）失败。
        site_packages = LOCAL.site_packages(default_runtime_root(engine))
        if site_packages.is_dir():
            existing = env.get("PYTHONPATH", "")
            env["PYTHONPATH"] = f"{site_packages}{os.pathsep}{existing}" if existing else str(site_packages)
    return env


def _prepend_ffmpeg_path(env: dict[str, str], configured_path: str) -> bool:
    if not configured_path.strip():
        return False
    candidate = Path(configured_path.strip()).expanduser()
    directory = candidate if candidate.is_dir() else candidate.parent
    if not directory.exists():
        return False
    old_path = env.get("PATH", "")
    entries = old_path.split(os.pathsep) if old_path else []
    directory_text = str(directory)
    if entries and entries[0] == directory_text and entries.count(directory_text) == 1:
        return False
    # 已在 PATH 后段的目录也必须移到最前，确保子进程使用解析器选中的工具。
    # ffprobe 和 ffmpeg 同目录时只保留一份。
    env["PATH"] = os.pathsep.join([directory_text, *(entry for entry in entries if entry != directory_text)])
    return True


def _ffmpeg_search_path(path: str | None = None) -> str | None:
    """Add common macOS Homebrew directories after the inherited PATH."""
    return ffmpeg_search_path(
        path,
        platform=sys.platform,
        macos_directories=MACOS_FFMPEG_CANDIDATE_DIRECTORIES,
    )


def _bundled_ffmpeg_directory() -> Path | None:
    return bundled_ffmpeg_directory(
        executable=sys.executable,
        frozen=bool(getattr(sys, "frozen", False)),
        candidates=(asset_path("ffmpeg/bin"),),
    )


def _terminate(process: subprocess.Popen[bytes]) -> None:
    terminate_process_tree(process)


def _require_output(path: Path, label: str) -> None:
    if not path.exists():
        raise MissingOutputError(label=label, path=path)


def _append_option(command: list[str], name: str, value: str) -> None:
    if value.strip():
        command.extend([name, value.strip()])


def _ignore(_message: str) -> None:
    return None
