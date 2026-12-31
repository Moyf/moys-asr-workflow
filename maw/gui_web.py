# pyright: reportAny=false, reportAttributeAccessIssue=false, reportMissingImports=false, reportUnknownMemberType=false, reportUnknownVariableType=false, reportUnusedCallResult=false

from __future__ import annotations

import errno
import json
import logging
import os
import platform
import sqlite3
import re
import secrets
import shlex
import shutil
import socket
import subprocess
import sys
import threading
import tempfile
import time
import webbrowser
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urlsplit
from urllib.request import urlopen
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import Future
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path, PureWindowsPath
from threading import Event, Lock
from typing import TYPE_CHECKING, BinaryIO, Final, final

from send2trash import send2trash

from maw import ai_batches
from maw.project_tracks import get_main_track, make_project
from maw.editor_entry_policy import RETIREMENT_MESSAGE, standalone_editor_supported
from maw.app_paths import DEFAULT_EDITOR_PORT, EDITOR_SERVICE, application_directory, default_app_data_root, default_server_settings_path
from maw.supporters import SupporterDirectory
from maw.web_build import BundlePreflightError, ensure_bundle
from maw.asr_presets import (
    MAX_NAME_LENGTH,
    create_preset,
    inspect_migration,
    list_presets,
    migrate_presets,
    preset_path,
    read_preset_document,
    rename_preset,
    validate_options,
    write_preset,
)
from maw import jev
from maw.ui_errors import failure_fields, failure_id, ui_error
from maw.asr_errors import api_key_error_code, asr_error_code, redact_asr_text
from maw.ass_styles import find_ass_style, load_ass_style_library
from maw.ffmpeg import MACOS_FFMPEG_CANDIDATE_DIRECTORIES, FfmpegTools, bundled_ffmpeg_directory, ffmpeg_search_path, media_duration_seconds, resolve_ffmpeg_tools
from maw.github_star import check_maw_starred, star_maw
from maw.model_cache_inventory import cache_entries
from maw.media_cache import embed_media_caches
from maw.prepare_recovery import attempt_marker, mark_pending, recovery_info, try_prepare_lease
from maw.gui_config import (
    DEFAULT_ENV_PATH,
    DEFAULT_MODEL_ID,
    LAUNCHER_STARTUP_PAGES,
    MODELS,
    OPENAI_ASR_MODEL_ID,
    OPENAI_ASR_DEFAULT_BASE_URL,
    OPENAI_ASR_DEFAULT_MODEL,
    PROVIDERS,
    SEGMENTATION_FIELDS,
    SEGMENTATION_PREFS_KEY,
    ModelConfig,
    ProviderConfig,
    _gui_theme,
    api_key_for_provider,
    effective_config,
    is_deepseek_base_url,
    is_openrouter_base_url,
    load_env,
    masked_secret,
    model_by_label,
    openai_model_for_base_url,
    provider_by_id,
    provider_for_model,
    save_env,
)
from maw.sample_project import SampleSession, render_sample_media
from maw.window_frame import WindowFrame
from maw.gui_platform import SUBPROCESS_LEASE, asset_path, creationflags, popen_process_tree, process_group_kwargs, release_process_tree, restore_host_library_path, startupinfo, terminate_process_tree
from maw.gui_workflow import TEST_RUN_LENGTH_LIMIT, TranscriptionCancelledError, TranscriptionProcessError, TranscriptionRequest, TranscriptionResult, _child_environment, _ffmpeg_search_path, build_alignment_serve_command, build_serve_command, default_srt_path, raw_response_path, run_transcription, unique_output_path, with_test_suffix
from maw.launcher_batch import BatchItem, batch_artifact_paths, run_batch
from maw.launcher_review import OPERATIONS as REVIEW_OPERATIONS, LauncherReview, ReviewGate, ReviewInputs
from maw.launcher_task_workflow import ManagedOutput, may_bill, resume_plan
from maw.task_ledger import TASK, TaskBusy, TaskLedger, TaskReviewBilling, TaskRun, TaskUnavailable
from maw.task_publication import (
    PublicationCancelled, artifact_stem, directory_identity, output_filenames, raw_filename, result_directory,
)
from maw.launcher_release_feed import fetch_release_json
from maw.gui_workflow import TEST_RUN_KEYFRAME_LIMIT_SEC
from maw.thumbnail_jobs import LauncherThumbnailQueue
from maw.launcher_recent import RecentProjects
from maw.output_naming import DASHSCOPE_PRICE_PER_SECOND, format_elapsed, maw_root
from maw.ui_locale import UI_LOCALES, normalize_ui_preference, ui_message
from maw.local_log import LocalLogSink, TeeWriter, default_log_directory, install_stdio_tee, redact_sensitive_text
from maw.diagnostics import app_version, error_context
from maw.file_errors import file_error_code
from maw.local_debug import local_debug_manifest_path
from maw.alignment_models import ALIGNMENT_MODELS, alignment_model_by_id, alignment_models_payload, inspect_alignment_model, normalize_alignment_model_id
from maw.local_runtime import (
    LocalRuntimeCancelled,
    LocalRuntimeError,
    LocalRuntimeStatus,
    install_local_runtime,
    local_runtime_inventory,
    managed_runtime_status,
    prepare_alignment_model_in_process,
    prepare_alignment_model_in_runtime,
    recover_local_runtime_install,
    resolve_model_cache_root,
    run_timestamp_alignment_in_runtime,
)
from maw.local_models import (
    firered_components_ready,
    inspect_local_model,
    local_model_payload,
    model_worker_progress,
    prepare_local_model as prepare_model,
)
from maw.local_prepare_plan import model_prepare_plan, usable_cached_main, vad_path
from maw.script_match_review import ScriptMatchReview, ScriptMatchReviewApi
from maw.tool_windows import open_comparison_window, timestamp_compare_payload, transcript_compare_payload
from maw.media import MediaStatus, probe_audio_tracks, project_mp3_m4a, requires_source_confirmation, resolve_project_media
from maw.native_burn_host import BurnDialogBusy, BurnHost
from maw.native_burn_output import BurnDestination
from maw.notify import send_system_notification
from maw.postprocess import FixedProcessRequest, LlmPostprocessRequest, OutputMode, PostprocessStepError, Replacement, run_fixed_process as process_fixed_process, run_llm_postprocess as process_llm_postprocess
from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH, PostprocessFileError, SourceChangedError, read_project, read_srt
from maw.project_io import write_mosp
from maw.project import ProjectValidationFailed, normalize_project
from maw.project_boundary import prepare_project
from maw.recent_projects import load_recent_projects, workbench_history_enabled
from maw.postprocess_ai_cleanup import AiCleanupError, AiCleanupRequest, llm_complete, run_ai_cleanup as process_ai_cleanup
from maw.postprocess_ffmpeg import (
    AUDIO_BITRATES,
    MAX_BURN_CRF,
    MIN_BURN_CRF,
    X264_PRESETS,
    BurnSubtitleRequest,
    ExtractAudioRequest,
    MediaToolCancelled,
    MediaToolError,
    FfconcatRequest,
    probe_audio_tracks as inspect_audio_tracks,
    run_burn_subtitles as process_burn_subtitles,
    run_extract_audio as process_extract_audio,
    run_ffconcat_rebuild as process_ffconcat_rebuild,
)
from maw.postprocess_match import DEFAULT_EXTRA_SPLIT_PUNCTUATION, DEFAULT_PRESERVE_PUNCTUATION, SCRIPT_EXTENSIONS, MatchCancelledError, MatchCoverageError, ScriptMatchRequest, ScriptMatchTrace, SubtitleMatchError, match_script_project, processed_script_text, read_match_script, run_script_match as process_script_match
from maw.postprocess_ocr import OcrDedupRequest, OcrRegion
from maw.postprocess_llm import DEFAULT_REASONING_MODE, LlmClientError, LlmSettings, PRESETS as POSTPROCESS_PRESETS, complete_subtitle_groups, connection_service, is_custom_slot, list_llm_models, loopback_base_url, normalize_reasoning_mode, postprocess_api_key_required as _postprocess_api_key_required, preset_by_id, test_llm_connection
from maw.postprocess_pipeline import (
    PostprocessCancelled,
    default_postprocess_plan,
    enabled_steps,
    invalidate_llm_verification_if_changed,
    normalize_plan,
    VIDEO_EXTENSIONS,
    is_llm_verified,
    load_postprocess_plan,
    record_llm_verification,
    run_postprocess_pipeline,
    save_postprocess_plan,
    snapshot_postprocess_llm_settings,
    validate_plan,
)
from maw.postprocess_pipeline import PostprocessPipelineError
from maw.timestamp_alignment import (
    TimestampAlignmentCancelled,
    TimestampAlignmentError,
    TimestampAlignmentRequest,
    run_timestamp_alignment as process_timestamp_alignment,
)
from maw.script_alignment import normalize_gap_remove_settings
from maw.text_conversion import TextConversionUnavailable, normalize_text_conversion_mode
from maw.ocr_runtime import OCR_MODEL_ID, OCR_MODEL_IDS, OCR_MODEL_LABELS, OCR_MODEL_TYPES, OcrRuntimeCancelled, OcrRuntimeError, install_ocr_runtime, managed_ocr_runtime_status, ocr_model_type, ocr_models_payload, recover_ocr_runtime_install, run_ocr_in_runtime
from maw.waveform import is_waveform_payload
from maw.project_preview import JsonValue
from maw.soniox import SonioxContextError, build_soniox_context
from maw.moss import MAX_KEYTERM_CHARS, MAX_KEYTERMS

if TYPE_CHECKING:
    from webview import Window


OPEN_DIALOG = 10
SAVE_DIALOG = 30
FOLDER_DIALOG = 20
_FILE_DIALOG_LOCK = Lock()
MEDIA_EXTS: Final = frozenset({".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".ts", ".m4v", ".mp3", ".wav", ".m4a", ".flac", ".aac", ".ogg"})
# 服务端先监听再在后台准备工程；这里的窗口只负责兜底探测进程是否已响应。
SERVER_START_TIMEOUT: Final = 30.0
SERVER_DIAGNOSTIC_LOG_LINES: Final = 12
SERVER_DIAGNOSTIC_LOG_CHARS: Final = 2000
# 编辑器健康检查探测轻量 JSON 端点：首页渲染会把全量工程数据内联进页面，
# 大工程（长媒体内嵌波形）单次渲染可达数秒，不能作为就绪判据。
EDITOR_HEALTH_PROBE_PATH: Final = "/api/startup-status"
# 单次探测超时与总超时分离：后台加载工程期间 GIL 繁忙，轻量端点也可能
# 短暂超过默认 0.25s，但仍远小于 SERVER_START_TIMEOUT 的总预算。
EDITOR_HEALTH_PROBE_TIMEOUT: Final = 2.0
MAX_POSTPROCESS_OPERATION_ID_LENGTH: Final = 128


ERROR_MESSAGES: Final[dict[str, str]] = {
    "json_not_found": "Project file does not exist.",
    "media_not_found": "Media file does not exist.",
    "server_media_missing": "Project media is missing, unsupported, or ambiguous. Choose media manually.",
    "api_key_missing": "API key is required.",
    "api_key_invalid_format": "Paste only the API key, without whitespace, quotes, a URL or an Authorization prefix.",
    "custom_asr_model_missing": "请填写自定义 ASR 模型名。",
    "custom_asr_base_url_missing": "请填写自定义 ASR Base URL。",
    "local_runtime_missing": "本地模型运行时未安装。",
    "local_runtime_install_failed": "本地模型运行环境安装失败。",
    "local_runtime_cancelled": "本地模型运行环境安装已取消。",
    "local_model_missing": "尚未检测到本地模型，请先下载或选择模型目录。",
    "local_model_incomplete": "本地模型不完整，请先准备所需模型组件。",
    "local_model_path_invalid": "本地模型目录不存在，或所选路径不是文件夹。",
    "local_model_path_mismatch": "当前模型目录看起来属于另一种本地模型。",
    "model_cache_path_invalid": "模型缓存目录不能是一个文件。",
    "local_prepare_running": "本地模型正在准备中。",
    "local_prepare_failed": "本地模型准备失败。",
    "alignment_model_missing": "对齐模型尚未安装，请先下载对齐模型。",
    "alignment_model_incomplete": "对齐模型不完整，请重新下载或选择正确目录。",
    "alignment_model_path_invalid": "对齐模型目录不存在，或所选路径不是有效目录。",
    "alignment_prepare_running": "对齐模型正在准备中。",
    "alignment_prepare_failed": "对齐模型准备失败。",
    "alignment_failed": "字词时间码生成失败。",
    "ocr_runtime_missing": "OCR 支持尚未安装，请打开设置下载安装。",
    "ocr_runtime_install_failed": "OCR 运行环境安装失败。",
    "ocr_runtime_cancelled": "OCR 运行环境安装已取消。",
    "ocr_model_missing": "OCR 模型尚未安装，请打开设置下载安装。",
    "ocr_runtime_path_invalid": "OCR 运行环境路径不能是一个文件。",
    "workspace_missing": "Workspace ID is required for Singapore region.",
    "output_missing": "SRT output path is required.",
    "segmentation_invalid": "Subtitle segmentation settings are invalid.",
    "ffmpeg_missing": "FFmpeg and FFprobe were not found.",
    "ffmpeg_start_failed": "FFmpeg failed to start.",
    "ffprobe_start_failed": "FFprobe failed to start.",
    "transcription_failed": "Transcription failed.",
    "transcription_cancelled": "转写已取消。",
    "context_too_long": "Qwen-Audio context is limited to 400 characters.",
    "soniox_context_too_long": "Soniox context is limited to approximately 10,000 characters.",
    "soniox_context_invalid": "Soniox context format is invalid.",
    "hotwords_file_missing": "Choose an existing UTF-8 .txt hotword file.",
    "server_no_response": "Editor server did not respond.",
    "server_start_failed": "Editor server failed to start.",
    "webview_editor_already_open": "Close the current WebView editor before opening another one.",
    "alignment_project_invalid": "Speech alignment requires a valid .mosp or .json project.",
    "alignment_script_missing": "Speech alignment requires a valid script file.",
    "alignment_media_invalid": "The selected speech-alignment media file does not exist or is unsupported.",
    "alignment_server_no_response": "Speech-alignment server did not respond.",
    "alignment_server_start_failed": "Speech-alignment server failed to start.",
    "server_port_occupied": "Another service is using this port. Choose another port.",
    "server_stop_not_maw": "The process using this port is not a MAW editor server.",
    "server_stop_failed": "Unable to stop the MAW editor server.",
    "server_stop_pending": "The editor has not finished shutting down. Wait a moment and retry.",
    "sticker_dir_invalid": "Sticker directory does not exist.",
    "config_save_failed": "Local configuration could not be saved.",
    "burn_settings_invalid": "压制参数无效：CRF 需为 0–51 整数，预设与音频码率需从列表中选择。",
    "custom_prompt_required": "A custom prompt is required.",
    "postprocess_config_invalid": "自动后处理配置不完整。",
    "postprocess_failed": "转写已完成，但自动后处理失败。",
    "intermediate_path_too_long": "中间文件创建失败：文件名或路径过长，请缩短原文件名或目录路径，重新选择文件后重试。",
    "file_path_too_long": "文件名或路径过长，请缩短原文件名或目录路径，重新选择文件后重试。",
    "intermediate_file_failed": "中间文件创建或写入失败，请检查目录权限、磁盘空间和文件占用。",
    "file_write_failed": "文件创建或写入失败，请检查目录权限、磁盘空间和文件占用。",
    "subtitle_invalid": "Subtitle or project could not be parsed.",
    "script_invalid": "Script could not be parsed.",
    "match_too_low": "Script and subtitle match coverage is too low.",
    "match_invalid": "Script matching could not be completed.",
    "postprocess_provider_response": "LLM provider returned an HTTP error; this is not a network outage.",
    "postprocess_cancelled": "自动后处理已取消，原始转写产物仍然保留。",
    "waveform_unavailable": "Waveform data could not be embedded.",
    "waveform_generation_failed": "Waveform project generation failed.",
    "media_tool_busy": "Another media operation is already running.",
    "media_tool_cancelled": "Media operation cancelled.",
    "media_tool_failed": "Media operation failed.",
    "audio_track_invalid": "The selected audio track is invalid.",
    "audio_tracks_missing": "No audio tracks were found in this media.",
    "audio_tracks_unavailable": "Audio tracks could not be inspected.",
}


class _PostprocessOperation:
    """Cancellation state for one Launcher matching or AI request."""

    def __init__(self, operation_id: str) -> None:
        self.operation_id = operation_id
        self.cancel_event = Event()
        self._lifecycle_lock = Lock()
        self._committing = False
        self._response_lock = Lock()
        self._responses: dict[object, object] = {}

    def observe_response(self, response: object | None, *, slot=None) -> None:
        close_response: object | None = None
        with self._response_lock:
            if response is None:
                self._responses.pop(slot, None)
            elif self.cancel_event.is_set():
                close_response = response
            else:
                self._responses[slot] = response
        if close_response is not None:
            self._close(close_response)

    def cancel(self) -> bool:
        with self._lifecycle_lock:
            if self._committing:
                return False
            self.cancel_event.set()
        with self._response_lock:
            responses = list(self._responses.values())
        for response in responses:
            self._close(response)
        return True

    def begin_commit(self) -> bool:
        """Atomically choose whether cancellation or artifact writing wins."""
        with self._lifecycle_lock:
            if self.cancel_event.is_set():
                return False
            self._committing = True
            return True

    @staticmethod
    def _close(response: object) -> None:
        close = getattr(response, "close", None)
        if callable(close):
            def close_response() -> None:
                try:
                    close()
                except Exception:  # noqa: BLE001 - cancellation is best effort.
                    pass

            # A Requests response can be blocked in urllib3's read lock while
            # iter_lines waits for the next SSE bytes. Closing it here would
            # make the cancel bridge wait on that same lock. The transport
            # worker observes cancellation independently; this best-effort
            # close is deliberately detached from the bridge call.
            try:
                threading.Thread(
                    target=close_response,
                    name="maw-postprocess-response-close",
                    daemon=True,
                ).start()
            except RuntimeError:
                # Cancellation must stay prompt even if a closer thread cannot
                # be started. The bounded Requests timeout remains the fallback.
                pass


def _app_version(paths: object) -> str:
    """Read project.version from pyproject.toml for the hero wordmark; fall back to the bundled release."""
    return app_version(getattr(paths, "root", None))


def _launcher_release_target() -> dict[str, str]:
    # Match only packages we can identify. A system FFmpeg (PATH) must not
    # turn a Lite installation into an apparent full installation.
    system = {"win32": "windows", "darwin": "macos", "linux": "linux"}.get(sys.platform, "")
    machine = platform.machine().lower()
    arch = {"amd64": "x64", "x86_64": "x64", "arm64": "arm64", "aarch64": "arm64"}.get(machine, "")
    variant = ""
    if getattr(sys, "frozen", False):
        if bundled_ffmpeg_directory(frozen=True) is not None:
            variant = "full"
        elif system in {"windows", "macos"}:
            variant = "lite"
    return {"platform": system, "arch": arch, "variant": variant}


def _is_ffprobe_start_failure(lines: Sequence[str]) -> bool:
    """Recognise the Windows loader failure emitted by a nested ffprobe process."""
    detail = "\n".join(lines).lower()
    return "ffprobe" in detail and any(
        marker in detail for marker in ("3221225794", "0xc0000142", "c0000142")
    )


def _is_ffmpeg_start_failure(lines: Sequence[str]) -> bool:
    """Recognise the same Windows loader failure when FFmpeg is the child tool."""
    detail = "\n".join(lines).lower()
    return "ffmpeg" in detail and any(
        marker in detail for marker in ("3221225794", "0xc0000142", "c0000142")
    )


def _is_ffmpeg_missing_failure(lines: Sequence[str]) -> bool:
    """Recognise missing FFmpeg tools without mistaking a missing media file."""
    detail = "\n".join(lines).casefold()
    explicit = any(
        marker in detail
        for marker in (
            "找不到 ffmpeg",
            "ffmpeg / ffprobe",
            "ffmpeg and ffprobe were not found",
            "ffmpeg not found",
            "ffprobe not found",
        )
    )
    legacy_winerror = any(
        marker in detail for marker in ("[winerror 2]", "系统找不到指定的文件")
    ) and any(
        marker in detail for marker in ("ffmpeg", "ffprobe", "get_duration_sec")
    )
    return explicit or legacy_winerror


@final
class EventPump:
    def __init__(self, *, window_getter: Callable[[], object | None], interval: float = 0.1) -> None:
        self.window_getter = window_getter
        self.interval = interval
        self.events: list[Mapping[str, object]] = []
        self.stop_event = threading.Event()
        self.thread: threading.Thread | None = None
        self.lock = threading.Lock()

    def start(self) -> None:
        with self.lock:
            if self.stop_event.is_set() or (self.thread and self.thread.is_alive()):
                return
            self.thread = threading.Thread(target=self._run, daemon=True)
            self.thread.start()

    def enqueue(self, event: Mapping[str, object]) -> None:
        with self.lock:
            if not self.stop_event.is_set():
                self.events.append(dict(event))

    def flush(self) -> None:
        with self.lock:
            if not self.events:
                return
            batch, self.events = self.events, []
        window = self.window_getter()
        if window is None:
            return
        payload = json.dumps(batch, ensure_ascii=False)
        script = f"document.dispatchEvent(new CustomEvent('maw:backend-events', {{detail: {payload}}}))"
        if not self.stop_event.is_set():
            window.evaluate_js(script)

    def shutdown(self) -> None:
        with self.lock:
            self.stop_event.set()
            self.events.clear()

    def _run(self) -> None:
        while not self.stop_event.wait(self.interval):
            self.flush()


@dataclass(frozen=True, slots=True)
class LauncherPaths:
    root: Path
    env_path: Path
    launcher_html: Path


ASR_PRESET_ROOT_ENV = "MAW_ASR_PRESET_ROOT"
LEGACY_ASR_PRESET_DIRECTORY_ENV = "MAW_ASR_PRESET_DIRECTORY"


def _default_asr_preset_directory() -> Path:
    return default_app_data_root() / "asr-presets"


def _asr_preset_directory(env_path: Path) -> tuple[Path, bool]:
    values = load_env(env_path)
    configured = os.environ.get(ASR_PRESET_ROOT_ENV, "").strip() or values.get(ASR_PRESET_ROOT_ENV, "").strip()
    if configured:
        return Path(configured).expanduser().resolve(strict=False), True
    if ASR_PRESET_ROOT_ENV in values or ASR_PRESET_ROOT_ENV in os.environ:
        return _default_asr_preset_directory().resolve(strict=False), True
    return _default_asr_preset_directory().resolve(strict=False), False


def _legacy_asr_preset_directory(env_path: Path) -> Path | None:
    values = load_env(env_path)
    for value in (
        os.environ.get(LEGACY_ASR_PRESET_DIRECTORY_ENV, "") or values.get(LEGACY_ASR_PRESET_DIRECTORY_ENV, ""),
        str(application_directory() / "asr-presets"),
    ):
        if not value.strip():
            continue
        candidate = Path(value).expanduser()
        if candidate.is_dir():
            return candidate.resolve()
    return None


def _writable_existing_directory(value: object) -> Path:
    text = str(value or "").strip()
    path = Path(text).expanduser().resolve(strict=True) if text else _default_asr_preset_directory().resolve(strict=False)
    if not path.is_dir():
        raise ValueError("Preset folder is not a directory")
    with tempfile.TemporaryFile(dir=path):
        pass
    return path


def default_paths() -> LauncherPaths:
    # 冻结（PyInstaller / AppImage）时资源在 sys._MEIPASS（如 dist/MAW/_internal），
    # 源码运行时在仓库根；与 maw.gui_platform.asset_path 的取法保持一致。
    root = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
    return LauncherPaths(root=root, env_path=DEFAULT_ENV_PATH, launcher_html=root / "web" / "launcher" / "index.html")


def _copy_agent_approval_windows(window: object, value: str) -> None:
    """Use only the confirmed Launcher's WinForms HWND as clipboard owner."""
    import ctypes
    from ctypes import wintypes

    try:
        form = window.native
        if not form.IsHandleCreated:
            raise OSError("Launcher window unavailable")
        hwnd = form.Handle.ToInt64()
    except Exception:
        raise OSError("Launcher window unavailable") from None
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    user = ctypes.WinDLL("user32")
    user.IsWindow.argtypes = [wintypes.HWND]
    user.IsWindow.restype = wintypes.BOOL
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.GetWindowThreadProcessId.restype = wintypes.DWORD
    pid = wintypes.DWORD()
    if (not hwnd or not user.IsWindow(hwnd)
            or not user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid)) or pid.value != os.getpid()):
        raise OSError("Invalid Launcher window")
    kernel.GlobalAlloc.restype = wintypes.HGLOBAL
    kernel.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
    kernel.GlobalLock.restype = ctypes.c_void_p
    kernel.GlobalLock.argtypes = [wintypes.HGLOBAL]
    kernel.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
    kernel.GlobalUnlock.restype = wintypes.BOOL
    kernel.GlobalFree.argtypes = [wintypes.HGLOBAL]
    kernel.GlobalFree.restype = wintypes.HGLOBAL
    user.OpenClipboard.argtypes = [wintypes.HWND]
    user.OpenClipboard.restype = wintypes.BOOL
    user.EmptyClipboard.argtypes = []
    user.EmptyClipboard.restype = wintypes.BOOL
    user.CloseClipboard.argtypes = []
    user.CloseClipboard.restype = wintypes.BOOL
    user.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
    user.SetClipboardData.restype = wintypes.HANDLE
    data = (value + "\0").encode("utf-16-le")
    handle = kernel.GlobalAlloc(2, len(data))
    if not handle:
        raise OSError("Clipboard allocation failed")
    try:
        pointer = kernel.GlobalLock(handle)
        if not pointer:
            raise OSError("Clipboard lock failed")
        try:
            ctypes.memmove(pointer, data, len(data))
        finally:
            # A final unlock returns zero with NO_ERROR.
            if kernel.GlobalUnlock(handle) or ctypes.get_last_error():
                raise OSError("Clipboard unlock failed")
        if not user.OpenClipboard(hwnd):
            raise OSError("Clipboard unavailable")
        try:
            if not user.EmptyClipboard() or not user.SetClipboardData(13, handle):
                raise OSError("Clipboard write failed")
            handle = None  # Clipboard now owns the allocation.
        finally:
            if not user.CloseClipboard():
                raise OSError("Clipboard close failed")
    finally:
        if handle:
            kernel.GlobalFree(handle)


def _independent_app_child_environment() -> dict[str, str]:
    """为独立运行的 MAW 子进程构建环境。

    PyInstaller 6.9+ 默认把通过同一冻结程序启动的进程当作 worker。
    编辑器 Server 是独立 MAW 实例，必须重置 bootloader 环境；源码模式
    和外部 Python 解释器维持原行为。
    """
    environment = _child_environment(os.environ, "", provider="")
    environment.pop("MAW_EDITOR_AGENT_APPROVAL", None)
    if getattr(sys, "frozen", False):
        environment["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    return environment


def _alignment_server_child_environment() -> dict[str, str]:
    from maw.ffmpeg import _ALIGNMENT_ORIGINAL_PATH_ENV

    environment = _independent_app_child_environment()
    environment[_ALIGNMENT_ORIGINAL_PATH_ENV] = os.environ.get("PATH", "")
    return environment


def _launcher_title(lang: str) -> str:
    return ui_message(
        lang, zh="墨嗷字幕", traditional="墨嗷字幕",
        ja="MAW ランチャー", en="Moy's ASR Workflow",
    )


def _launcher_icon_path() -> Path:
    """返回当前平台的 Launcher 图标，避免 macOS 使用 Windows ICO。"""

    if sys.platform == "darwin":
        if getattr(sys, "frozen", False):
            return Path(sys.executable).resolve().parent.parent / "Resources" / "maw.icns"
        return asset_path("assets/maw.icns")
    return asset_path("assets/maw.ico")


def _transcription_stage(line: str, provider: str) -> str:
    """Convert only known child-process milestones to fixed UI identifiers."""
    if line.startswith("转写开始:"):
        if provider == "qwen":
            return ""  # FileTrans reports its own upload and queue milestones.
        return "server" if provider in {"local", "soniox", "moss"} else "asr"
    if line.startswith(("[filetrans] 任务状态: RUNNING", "[soniox] 任务状态: processing",
                        "[moss] 任务仍在处理中")):
        return "asr"
    if line.startswith(("[filetrans] 任务已提交", "[filetrans] 任务状态: PENDING",
                        "[soniox] 任务已提交", "[soniox] 任务状态: queued", "[moss] 任务仍在排队中")):
        return "queued"
    if line.startswith(("[upload]", "[soniox] 上传文件")):
        return "upload"
    if line.startswith(("[filetrans] 本地媒体准备完成", "[filetrans] 提交", "[local] loading",
                        "[soniox] 本地媒体准备完成", "[moss] 本地媒体准备完成")):
        return "server"
    if line.startswith(("[解析]", "[filetrans] 正在下载", "转写结束:")):
        return "parse"
    if line.startswith(("[openai-asr] 请求", "[moss] 任务已提交", "[local] transcribing",
                        "[local] 正在识别", "[local] FireRedASR2-CTC 正在识别", "[local] MOSS-Transcribe-Diarize loaded")):
        return "asr"
    if line.startswith("字词时间码对齐开始"):
        return "align"
    if line.startswith(("[waveform] 正在生成", "[reapeaks] 正在生成")):
        return "waveform"
    if line.startswith("[waveform] 未生成可用波形缓存"):
        return "waveform_skipped"
    if line.startswith(("[输出] 正在生成 SRT", "[输出] 正在写入工程", "字幕已保存到:")):
        return "write"
    return ""


@final
class LauncherApi:
    def __init__(
        self,
        *,
        paths: LauncherPaths | None = None,
        window_getter: Callable[[], object | None] | None = None,
        default_server_port: int | None = None,
        startup_media: Path | None = None,
        log_sink: LocalLogSink | None = None,
        webview_editor: bool = False,
        editor_debug: bool = False,
        editor_devtools: bool = False,
        task_ledger: TaskLedger | None = None,
    ) -> None:
        self.paths = paths or default_paths()
        self.window_getter = window_getter or _active_window
        self.default_server_port = default_server_port
        self._startup_media = startup_media
        self._log_sink = log_sink
        self._webview_editor = webview_editor
        self._editor_debug = editor_debug
        self._editor_devtools = editor_devtools
        self._webview_editor_lock = Lock()
        self._webview_editor_process: subprocess.Popen[bytes] | None = None
        self._attached_editors: dict[int, Window] = {}
        self._task_ledger = task_ledger
        # 每个 ledger 只有一个执行租约。画面扫描不能占用转写的租约。
        self._term_ledger = TaskLedger(task_ledger.directory / "ocr-terms") if task_ledger else None
        self._supporter_directory: SupporterDirectory | None = None
        self._supporter_directory_lock = Lock()
        self.cancel_event: Event | None = None
        self.worker: threading.Thread | None = None
        self.batch_worker: threading.Thread | None = None
        self.batch_cancel_event: Event | None = None
        # pywebview can dispatch multiple bridge calls on different threads. Share
        # admission across every writer of the ASR/preparation worker slots.
        self._asr_start_lock = Lock()
        self._ocr_start_lock = Lock()
        self._model_start_key: tuple | None = None
        self.local_prepare_cancel_event: Event | None = None
        self.local_prepare_worker: threading.Thread | None = None
        self.alignment_prepare_cancel_event: Event | None = None
        self.alignment_prepare_worker: threading.Thread | None = None
        self.local_runtime_cancel_event: Event | None = None
        self.local_runtime_worker: threading.Thread | None = None
        self.local_runtime_worker_engine = ""
        self.ocr_runtime_cancel_event: Event | None = None
        self.ocr_runtime_worker: threading.Thread | None = None
        self.server_process: subprocess.Popen[str] | None = None
        self._stop_server_lock = Lock()
        self._server_start_lock = Lock()
        self._sample_session_dir: SampleSession | None = None
        self._editor_closing = False
        self.server_log_file: BinaryIO | None = None
        self._native_burn_picker: Callable[[str, Path, str], BurnDestination | None] | None = None
        self._trusted_launcher_source: Callable[[], bool] | None = None
        self._webview2_drop = False
        self._frame: WindowFrame | None = None
        self._native_burn_host: BurnHost | None = None
        self._native_burn_port: int | None = None
        self._recording_preparation = None
        self.alignment_process: subprocess.Popen[str] | None = None
        self.alignment_log_file: BinaryIO | None = None
        self.alignment_server_port: int | None = None
        self.alignment_project_path: Path | None = None
        self.alignment_script_path: Path | None = None
        self.alignment_manuscript: tempfile.TemporaryDirectory[str] | None = None
        self.alignment_media_path: Path | None = None
        self.alignment_gap_remove: dict[str, int | float] | None = None
        self._media_tool_lock = Lock()
        self._term_evidence = None
        self._term_live = None
        self._term_checkpoint = None
        self.launcher_recent_projects = RecentProjects(
            default_app_data_root() / "launcher-recent-projects.json", load_recent_projects,
            editor_settings=default_server_settings_path(),
        )
        self.media_tool_process: subprocess.Popen[str] | None = None
        self.media_tool_cancel_event: Event | None = None
        self._media_operation_id = ""
        self.result: TranscriptionResult | None = None
        self._managed_result: Mapping[str, str] | None = None
        self.alignment_retry_request: TranscriptionRequest | None = None
        self.postprocess_retry_context: dict[str, object] | None = None
        self.postprocess_workspace_directory: Path | None = None
        self._workspace_identity: tuple[int, int] | None = None
        self.postprocess_translation_srt_path: Path | None = None
        self.postprocess_media_path: Path | None = None
        self._last_postprocess_progress_at = 0.0
        self._last_media_tool_log_at = 0.0
        self._postprocess_operations_lock = Lock()
        self._postprocess_operations: dict[str, _PostprocessOperation] = {}
        self._combo_lock = Lock()
        self._combo_retry = None
        self._ai_review = LauncherReview()
        self.pump = EventPump(window_getter=self.window_getter)
        self.thumbnail_queue = LauncherThumbnailQueue(lambda message: self._emit({"type": "log", "message": message}))
        _sync_local_runtime_root(self.paths.env_path)

    def _review_available(self) -> bool:
        return not self._ai_review.closed.is_set() and self._is_trusted_launcher_source()

    def get_ai_review(self, payload: Mapping[str, object]) -> dict[str, object]:
        result = self._ai_review.poll(payload)
        if result.get("pending") and not self._review_available():
            self._ai_review.close()
            return {"ok": True, "pending": False}
        return result

    def submit_ai_review(self, payload: Mapping[str, object]) -> dict[str, object]:
        if not self._review_available():
            return {"ok": False, "code": "review_unavailable", "detail": "核验会话不可用。"}
        return self._ai_review.submit(payload)

    def review_draft(self, payload: Mapping[str, object]) -> dict[str, object]:
        if not self._review_available() or not isinstance(payload, dict):
            return {"ok": False, "code": "review_unavailable"}
        try:
            return self._ai_review.draft(default_app_data_root(), payload)
        except (OSError, TypeError, ValueError, RecursionError):
            return {"ok": False, "code": "draft_failed"}

    def _review_terms(self, method: str, payload: Mapping[str, object]) -> dict[str, object]:
        if not self._review_available():
            return {"ok": False, "code": "review_unavailable", "detail": "核验词库不可用。"}
        if not isinstance(payload, Mapping):
            return {"ok": False, "code": "invalid_review_terms", "detail": "核验词库请求无效。"}
        try:
            from maw.review_terms import review_terms

            return review_terms(default_app_data_root(), method, payload)
        except Exception:  # Never expose local paths or terms through a bridge traceback.
            return {"ok": False, "code": "review_terms_failed", "detail": "无法访问本机核验词库。"}

    def get_hotwords(self, payload: dict) -> dict:
        from maw.assistant_memory import personal_document

        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        return personal_document(default_app_data_root(), "hotwords", payload)

    def save_hotwords(self, payload: dict) -> dict:
        from maw.assistant_memory import personal_document

        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        return personal_document(default_app_data_root(), "hotwords", payload, save=True)

    def get_episode_words(self, payload: dict) -> dict:
        from maw.assistant_memory import episode_words

        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        return episode_words(default_app_data_root(), payload)

    def save_episode_words(self, payload: dict) -> dict:
        from maw.assistant_memory import episode_words

        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        return episode_words(default_app_data_root(), payload, save=True)

    def list_review_terms(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._review_terms("list_review_terms", payload)

    def save_review_term(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._review_terms("save_review_term", payload)

    def delete_review_term(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._review_terms("delete_review_term", payload)

    def _review_preflight(self, plan: object) -> dict[str, object] | None:
        if not isinstance(plan, Mapping):
            return None
        if any(not isinstance(plan.get(key, False), bool) for key in ("manualReview", "reviewBold")):
            return _error_result("manualReview", "invalid_review", "核验开关必须为布尔值。")
        if plan.get("enabled") and plan.get("manualReview") and not self._review_available():
            return _error_result("manualReview", "review_unavailable", "人工核验需要可交互的启动器窗口。")
        return None

    def _run_launcher_pipeline(self, plan, *, cancel_event: Event, **kwargs):
        if plan.get("manualReview") is True:
            if not self._review_available():
                cancel_event.set()
                raise PostprocessCancelled("核验会话不可用，后处理已取消。")
            kwargs["review"] = partial(self._ai_review.wait, cancel=cancel_event)
        return run_postprocess_pipeline(plan, cancel_event=cancel_event, **kwargs)

    def _run_reviewed_batch_item(self, plan, *, cancel_event: Event, **kwargs):
        try:
            return self._run_launcher_pipeline(plan, cancel_event=cancel_event, **kwargs)
        except SourceChangedError:
            if plan.get("manualReview"):
                cancel_event.set()
            raise
        except PostprocessPipelineError as error:
            # Batch normally isolates item failures. Keep this item's failure,
            # but do not start another paid item after an unapproved step.
            if plan.get("manualReview") and error.failed_step in {"cleanup", "proofread", "resegment", "combo", "translate"}:
                cancel_event.set()
            raise

    def _begin_postprocess_operation(
        self, payload: Mapping[str, object]
    ) -> _PostprocessOperation | None:
        operation_id = str(payload.get("operationId") or "").strip()
        if len(operation_id) > MAX_POSTPROCESS_OPERATION_ID_LENGTH:
            return None
        operation = _PostprocessOperation(operation_id)
        if not operation_id:
            return operation
        with self._postprocess_operations_lock:
            if operation_id in self._postprocess_operations:
                return None
            self._postprocess_operations[operation_id] = operation
        return operation

    def _finish_postprocess_operation(self, operation: _PostprocessOperation) -> None:
        if not operation.operation_id:
            return
        with self._postprocess_operations_lock:
            if self._postprocess_operations.get(operation.operation_id) is operation:
                del self._postprocess_operations[operation.operation_id]

    def _run_postprocess_operation(
        self,
        payload: Mapping[str, object],
        *,
        run: Callable[[_PostprocessOperation], dict[str, object]],
        cancelled_detail: str,
    ) -> dict[str, object]:
        # Register and announce before reading settings. The UI enables Stop
        # only after this admission, including while preparation is blocked.
        operation = self._begin_postprocess_operation(payload)
        if operation is None:
            return _error_result("postprocessInput", "postprocess_operation_conflict", "This post-processing operation is already active or has an invalid operation id.")
        try:
            if operation.operation_id:
                self.pump.start()
                self._emit({
                    "type": "postprocess_status",
                    "key": "toolbox_status_starting",
                    "stage": "admitted",
                    "operationId": operation.operation_id,
                })
            result = run(operation)
            if not operation.cancel_event.is_set():
                return result
        except Exception:  # noqa: BLE001 - cancellation also wins preparation errors.
            if not operation.cancel_event.is_set():
                raise
        finally:
            self._finish_postprocess_operation(operation)
        return _launcher_error("postprocess_cancelled", detail=cancelled_detail)

    def cancel_postprocess(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Cancel one active match / AI operation by its opaque UI id."""

        operation_id = str(payload.get("operationId") or "").strip()
        if not operation_id or len(operation_id) > MAX_POSTPROCESS_OPERATION_ID_LENGTH:
            return {"ok": False, "active": False}
        with self._postprocess_operations_lock:
            operation = self._postprocess_operations.get(operation_id)
        if operation is None:
            return {"ok": True, "active": False, "cancelled": False}
        accepted = operation.cancel()
        return {"ok": True, "active": True, "cancelled": accepted}

    def _ocr_runtime_status(self):
        runtime_root = effective_config_value(self.paths.env_path, "MAW_OCR_RUNTIME_ROOT")
        status = managed_ocr_runtime_status(runtime_root)
        worker = self.ocr_runtime_worker
        if getattr(status, "status", "") == "installing" and not (worker and worker.is_alive()):
            if self._task_ledger is None:
                recover_ocr_runtime_install(runtime_root)
            else:
                self._task_ledger.repair_when_idle(lambda: recover_ocr_runtime_install(runtime_root))
            status = managed_ocr_runtime_status(runtime_root)
        return status

    def _local_runtime_status(self, model_cache_root: str, engine: str = "") -> LocalRuntimeStatus:
        """带「安装中断自愈」的 local/MOSS 运行时状态（与 _ocr_runtime_status 对称，#127）。

        install() 一开始就把 runtime.json 写成 installing；安装线程已死（上次
        失败/取消/退出残留）而标记没人回写时，状态会永远停在 installing，
        UI 既不能取消也不能重装。读取前先把陈旧标记改写为 broken 再返回。
        """
        status = managed_runtime_status(model_cache_root, engine=engine)
        worker = self.local_runtime_worker
        requested_is_moss = str(engine or "").strip().casefold() == "moss"
        worker_engine = str(getattr(self, "local_runtime_worker_engine", "") or "").strip().casefold()
        worker_is_for_runtime = bool(worker and worker.is_alive()) and (
            (worker_engine == "moss") == requested_is_moss
        )
        if getattr(status, "status", "") == "installing" and not worker_is_for_runtime:
            if self._task_ledger is None:
                recover_local_runtime_install(engine)
            else:
                self._task_ledger.repair_when_idle(lambda: recover_local_runtime_install(engine))
            status = managed_runtime_status(model_cache_root, engine=engine)
        return status

    def get_config(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        if _payload and _payload.get("postprocessOnly") is True:
            return {"postprocessProviders": _postprocess_provider_payloads(self.paths.env_path), "jev": jev.settings(self.paths.env_path)}
        config = effective_config(self.paths.env_path)
        visible_providers = tuple(item for item in PROVIDERS if not item.hidden)
        default_provider = visible_providers[0] if visible_providers else PROVIDERS[0]
        remembered_model = config.last_model or MODELS[0].id
        provider = provider_for_model(remembered_model)
        if provider.hidden:
            provider = default_provider
        visible_models = tuple(item for item in provider.models if not item.hidden)
        selected_model = next(
            (item for item in visible_models if item.id == remembered_model),
            visible_models[0] if visible_models else MODELS[0],
        )
        selected_api_key = api_key_for_provider(provider.id, self.paths.env_path)
        stored_env = load_env(self.paths.env_path)
        asr_preset_root, asr_preset_root_configured = _asr_preset_directory(self.paths.env_path)
        ocr_runtime_root = effective_config_value(self.paths.env_path, "MAW_OCR_RUNTIME_ROOT")
        # Do not inspect managed runtimes or model caches on the critical
        # get_config request.  A large Hugging Face/ModelScope cache can make
        # recursive status detection take seconds before the Launcher is
        # allowed to paint its first usable frame.  The dedicated status
        # endpoints below perform the real checks after the shell is visible.
        local_runtime = {
            "status": "checking",
            "ready": False,
            "path": "",
            "pythonPath": "",
            "modelCachePath": config.model_cache_root,
            "detail": "",
        }
        ocr_runtime = {
            "status": "checking",
            "ready": False,
            "path": ocr_runtime_root,
            "pythonPath": "",
            "detail": "",
            "runtimeVersion": "",
            "modelId": OCR_MODEL_ID,
            "modelLabel": OCR_MODEL_LABELS.get(OCR_MODEL_ID, ""),
            "modelInstalled": False,
            "modelPath": "",
        }
        ocr_models = [
            {
                "id": model_id,
                "label": OCR_MODEL_LABELS[model_id],
                "modelType": OCR_MODEL_TYPES[model_id],
                "status": "checking",
                "installed": False,
                "path": "",
                "detail": "",
            }
            for model_id in OCR_MODEL_IDS
        ]
        alignment_models = [
            {
                "id": model.id,
                "modelId": model.id,
                "engine": model.engine,
                "modelRef": model.model_ref,
                "label": model.label,
                "note": model.note,
                "estimatedSize": model.estimated_size,
                "deviceSupport": model.device_support,
                "resourceLevel": model.resource_level,
                "supportsWordTimestamps": model.supports_word_timestamps,
                "languages": list(model.languages),
                "status": "checking",
                "runtimeAvailable": False,
                "installed": False,
                "path": "",
                "detail": "",
                "installedSize": "",
            }
            for model in ALIGNMENT_MODELS
        ]
        return {
            "platform": sys.platform,
            "webview2Drop": self._webview2_drop,
            "webviewEditor": self._webview_editor,
            "projectAssociation": _project_association_registered(),
            "providerId": provider.id,
            "modelId": selected_model.id,
            "apiKey": selected_api_key,
            "maskedApiKey": masked_secret(selected_api_key),
            "region": config.region,
            "workspaceId": config.workspace_id,
            "openaiBaseUrl": os.environ.get("MAW_OPENAI_ASR_BASE_URL") or stored_env.get("MAW_OPENAI_ASR_BASE_URL", OPENAI_ASR_DEFAULT_BASE_URL),
            "openaiModel": os.environ.get("MAW_OPENAI_ASR_MODEL") or stored_env.get("MAW_OPENAI_ASR_MODEL", OPENAI_ASR_DEFAULT_MODEL),
            "language": config.language,
            "guiLang": config.gui_lang,
            # The Launcher persists its initial language on first open, including
            # when the user skips setup. Respect preferences from earlier builds.
            "firstLauncherRun": not (
                config.gui_lang or config.last_model or selected_api_key
                or any(key.startswith("MAW_GUI_") and value for key, value in stored_env.items())
            ),
            "appVersion": _app_version(self.paths),
            "releaseTarget": _launcher_release_target(),
            "autoCheckUpdates": config.auto_check_updates,
            "includeBetaUpdates": config.include_beta_updates,
            "standaloneEditorSupported": standalone_editor_supported(),
            "asrPresetRoot": str(asr_preset_root),
            "dashscopePricePerSecond": DASHSCOPE_PRICE_PER_SECOND,
            "asrPresetRootConfigured": asr_preset_root_configured,
            "stickerDir": config.sticker_dir,
            "showRareLangs": config.show_rare_langs,
            "outputSubfolder": config.output_subfolder,
            "perVideoSubfolder": config.per_video_subfolder,
            "attachModelName": config.attach_model_name,
            "gapSplit": config.gap_split,
            "minLen": config.min_len,
            "maxLen": config.max_len,
            "minWords": config.min_words,
            "maxWords": config.max_words,
            "lastModel": config.last_model,
            "lastLanguage": config.last_language,
            "theme": config.theme,
            "windowStyle": config.window_style,
            "startupPage": config.startup_page,
            "startupMedia": str(self._startup_media) if self._startup_media and self._is_trusted_launcher_source() else "",
            "notifyOnComplete": config.notify_on_complete,
            "localRuntime": local_runtime,
            "ocrRuntime": ocr_runtime,
            "ocrModels": ocr_models,
            "ocrModelId": OCR_MODEL_ID,
            "alignmentModels": alignment_models,
            "modelCacheRoot": config.model_cache_root,
            "localModelPaths": _local_model_paths_config(self.paths.env_path),
            "models": [
                _model_payload(
                    item,
                    model_cache_root=config.model_cache_root,
                    include_local_status=False,
                )
                for item in provider.models
            ],
            "regions": [{"id": value, "label": label} for value, label in provider.regions],
            "languages": [{"id": value, "label": label} for value, label in provider.languages],
            "providers": [
                _provider_payload(
                    item,
                    self.paths.env_path,
                    config.model_cache_root,
                    include_local_status=False,
                )
                for item in visible_providers
            ],
            "postprocessProviders": _postprocess_provider_payloads(self.paths.env_path),
            "jev": jev.settings(self.paths.env_path),
            "postprocessAutoPlan": load_postprocess_plan(self.paths.env_path),
            "zoomPercent": config.zoom_percent,
            "serverPort": self.default_server_port,
        }

    def get_postprocess_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Return the selected provider's effective settings for the local form.

        The bulk config deliberately exposes only masked keys. This explicit
        provider read is used to refill the password input without putting raw
        keys into the provider registry payload.
        """

        preset = preset_by_id(str(payload.get("providerId") or "deepseek"))
        values = _postprocess_values(self.paths.env_path, preset.env_prefix)
        return {
            "ok": True,
            "providerId": preset.id,
            **ai_batches.preferences(load_env(self.paths.env_path), preset.env_prefix),
            "apiKey": values["apiKey"],
            "maskedApiKey": masked_secret(values["apiKey"]),
            "baseUrl": values["baseUrl"] or preset.base_url,
            "model": values["model"] or preset.model,
            "reasoningMode": values["reasoningMode"] or DEFAULT_REASONING_MODE,
            "displayName": values["displayName"] if is_custom_slot(preset.id) else "",
        }

    def default_output(self, payload: Mapping[str, object]) -> dict[str, object]:
        media_text = str(payload.get("mediaPath") or "").strip()
        provider_id = str(payload.get("providerId") or "qwen")
        model_id = str(payload.get("modelId") or DEFAULT_MODEL_ID)
        test_run = bool(payload.get("testRun"))
        requested = (
            default_srt_path(Path(media_text), provider=provider_id, model=model_id, test_run=test_run)
            if media_text else Path()
        )
        selected = unique_output_path(requested, Path(media_text)) if media_text else requested
        return {
            "ok": bool(media_text),
            "path": str(selected) if media_text else "",
            "filename": requested.name if media_text else "",
            "outputStem": artifact_stem(selected) if media_text else "",
            "renamed": bool(media_text and selected != requested),
        }

    def save_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        api_key = str(payload.get("apiKey") or "").strip()
        provider = provider_by_id(str(payload.get("providerId") or "qwen"))
        model_id = str(payload.get("modelId") or "")
        model = next((item for item in provider.models if model_id in (item.id, item.label)), provider.models[0] if provider.models else model_by_label(model_id))
        updates: dict[str, str] = {}
        _update_ui_preference(payload, updates)
        if "modelCacheRoot" in payload:
            model_cache_root = str(payload.get("modelCacheRoot") or "").strip()
            if model_cache_root:
                candidate = Path(model_cache_root).expanduser().resolve(strict=False)
                if candidate.exists() and not candidate.is_dir():
                    return _error_result("localModelCachePath", "model_cache_path_invalid", str(candidate))
                updates["MAW_MODEL_CACHE_ROOT"] = str(candidate)
            else:
                updates["MAW_MODEL_CACHE_ROOT"] = ""
        if provider.requires_api_key and model.env_key:
            if api_key and api_key_error_code(api_key):
                return _error_result("apiKey", "api_key_invalid_format")
            updates[model.env_key] = api_key
        if provider.id == "qwen":
            updates["DASHSCOPE_REGION"] = str(payload.get("region") or "beijing")
            updates["DASHSCOPE_DEFAULT_LANGUAGE"] = str(payload.get("language") or "")
            updates["DASHSCOPE_WORKSPACE_ID"] = str(payload.get("workspaceId") or "").strip()
        elif provider.id == "openai":
            updates["MAW_OPENAI_ASR_BASE_URL"] = str(payload.get("openaiBaseUrl") or OPENAI_ASR_DEFAULT_BASE_URL).strip()
            updates["MAW_OPENAI_ASR_MODEL"] = (
                model.id
                if model.id != OPENAI_ASR_MODEL_ID
                else str(payload.get("openaiModel") or "").strip()
            )
        try:
            save_env(self.paths.env_path, updates)
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("", "config_save_failed", f"{self.paths.env_path}: {error}")
        return {
            "ok": True,
            "maskedApiKey": masked_secret(api_key),
            "modelCacheRoot": updates.get("MAW_MODEL_CACHE_ROOT", effective_config(self.paths.env_path).model_cache_root),
            "message": "settings saved",
        }

    def test_and_save_asr_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw.asr_key_probe import verified_key_updates

        def probe_failure(code: str, field: str = "") -> dict[str, object]:
            # Only public codes can cross this boundary, never vendor diagnostics.
            return ui_error(code, code, message_id=f"key_{code}", field=field, errorCode=code)

        if not self._is_trusted_launcher_source() or not isinstance(payload, Mapping):
            return probe_failure("probe_unsupported")
        error, updates = verified_key_updates(payload)
        if error:
            return probe_failure(error, "apiKey")
        key = str(payload["apiKey"]).strip()
        # The request may outlive a UI language change. Save only verified credentials.
        try:
            save_env(self.paths.env_path, updates)
        except (OSError, UnicodeError, ValueError):
            return probe_failure("config_save_failed")
        return {"ok": True, "maskedApiKey": masked_secret(key) if len(key) > 7 else "…"}

    def new_feature_preferences(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw import new_features

        if not isinstance(payload, Mapping) or not self._is_trusted_launcher_source():
            return {"ok": False}
        try:
            result = (
                new_features.update_preferences("launcher", payload["patch"])
                if "patch" in payload else new_features.read_preferences("launcher")
            )
        except new_features.STORAGE_ERRORS:
            return {"ok": False}
        return {"ok": True, "preferences": result}

    def window_frame(self, action: str):
        if self._frame and self._is_trusted_launcher_source():
            return self._frame.dispatch(action)
        return None

    def launcher_title_locale(self, locale: str) -> None:
        language = normalize_ui_preference(locale)
        if language in UI_LOCALES:
            window = self.window_getter()
            if window is not None:
                window.set_title(_launcher_title(language))

    def save_prefs(self, payload: Mapping[str, object]) -> dict[str, object]:
        updates: dict[str, str] = {}
        if "localModelPaths" in payload:
            paths = payload["localModelPaths"]
            valid_ids = {model.id for model in provider_by_id("local").models}
            if not isinstance(paths, dict) or any(
                model_id not in valid_ids or not isinstance(path, str) or "\x00" in path or "\n" in path or "\r" in path
                for model_id, path in paths.items()
            ):
                return _error_result("localModelPath", "config_save_failed", "Invalid local model paths")
            updates["MAW_GUI_LOCAL_MODEL_PATHS"] = json.dumps(
                {model_id: path.strip() for model_id, path in paths.items() if path.strip()},
                ensure_ascii=False,
                separators=(",", ":"),
            )
        _update_ui_preference(payload, updates)
        if "modelId" in payload:
            updates["MAW_GUI_LAST_MODEL"] = str(payload.get("modelId") or "")
        if "language" in payload:
            updates["MAW_GUI_LAST_LANGUAGE"] = str(payload.get("language") or "")
        if "showRareLangs" in payload:
            updates["MAW_GUI_SHOW_RARE_LANGS"] = "true" if payload.get("showRareLangs") else "false"
        for payload_key, env_key in (
            ("outputSubfolder", "MAW_GUI_OUTPUT_SUBFOLDER"),
            ("perVideoSubfolder", "MAW_GUI_PER_VIDEO_SUBFOLDER"),
            ("attachModelName", "MAW_GUI_ATTACH_MODEL_NAME"),
            ("notifyOnComplete", "MAW_GUI_NOTIFY_ON_COMPLETE"),
        ):
            if payload_key in payload:
                updates[env_key] = "true" if payload.get(payload_key) else "false"
        for payload_key, env_key in (
            ("autoCheckUpdates", "MAW_GUI_AUTO_CHECK_UPDATES"),
            ("includeBetaUpdates", "MAW_GUI_INCLUDE_BETA_UPDATES"),
        ):
            if payload_key in payload:
                value = payload[payload_key]
                if not isinstance(value, bool):
                    return _error_result(payload_key, "config_save_failed", "Expected a boolean preference")
                updates[env_key] = "true" if value else "false"
        # 断句与标点五字段持久化（issue #355）：单 JSON 键存储，先例
        # MAW_GUI_LOCAL_MODEL_PATHS。前端提交 5 字段全量快照；值 trim 后存，
        # 空串剔除表示清除（跟随模型默认）。非法数值不在此校验——任务提交时
        # 由 validateSegmentation 拦截，这里只存原样 trim 字符串。
        if any(key in payload for key in SEGMENTATION_FIELDS):
            updates[SEGMENTATION_PREFS_KEY] = json.dumps(
                {
                    key: value
                    for key in SEGMENTATION_FIELDS
                    if (value := "" if payload.get(key) is None else str(payload.get(key)).strip())
                },
                ensure_ascii=False,
                separators=(",", ":"),
            )
        if "theme" in payload:
            updates["MAW_GUI_THEME"] = _gui_theme(str(payload.get("theme") or "")) or "system"
        if "windowStyle" in payload:
            style = payload["windowStyle"]
            if style not in ("integrated", "native"):
                return _error_result("windowStyle", "config_save_failed", "Invalid window style")
            updates["MAW_GUI_WINDOW_STYLE"] = style
        if "startupPage" in payload:
            page = payload["startupPage"]
            if not isinstance(page, str) or page not in LAUNCHER_STARTUP_PAGES:
                return _error_result("startupPage", "config_save_failed", "Invalid Launcher startup page")
            updates["MAW_GUI_STARTUP_PAGE"] = page
        if "zoomPercent" in payload:
            from maw.gui_config import normalize_zoom_percent

            zoom_percent = normalize_zoom_percent(payload.get("zoomPercent"))
            updates["MAW_GUI_ZOOM_PERCENT"] = str(zoom_percent)
        else:
            zoom_percent = effective_config(self.paths.env_path).zoom_percent
        if updates:
            try:
                save_env(self.paths.env_path, updates)
            except (OSError, UnicodeError, ValueError) as error:
                return _error_result("", "config_save_failed", f"{self.paths.env_path}: {error}")
        return {"ok": True, "zoomPercent": zoom_percent}

    def send_notification(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Trigger one native desktop notification on behalf of the Launcher page.

        The frontend owns the copy and the enable/disable preference; this bridge
        only performs the platform call and never surfaces notification failures
        as task errors.
        """
        title = str(payload.get("title") or "")
        message = str(payload.get("message") or "")
        return {"ok": True, "sent": send_system_notification(title, message)}

    def save_jev_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        try:
            return {"ok": True, "jev": jev.save_settings(self.paths.env_path, payload)}
        except (ValueError, OSError):
            return {"ok": False}

    def save_postprocess_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        preset = preset_by_id(str(payload.get("providerId") or "deepseek"))
        file_values = _postprocess_values(self.paths.env_path, preset.env_prefix)
        previous_values = {
            "apiKey": file_values["apiKey"],
            "baseUrl": file_values["baseUrl"] or preset.base_url,
            "model": file_values["model"] or preset.model,
            "reasoningMode": file_values["reasoningMode"],
        }
        api_key = str(payload.get("apiKey") or "").strip() or file_values["apiKey"]
        if api_key and api_key_error_code(api_key):
            return _error_result("postprocessApiKey", "api_key_invalid_format")
        display_name = str(payload.get("displayName") or "").strip()
        try:
            reasoning_mode = normalize_reasoning_mode(
                payload.get("reasoningMode") if "reasoningMode" in payload else file_values["reasoningMode"]
            )
        except ValueError as error:
            return _error_result("postprocessReasoningMode", "invalid_reasoning_mode", error)
        updates = {
            f"{preset.env_prefix}_API_KEY": api_key,
            f"{preset.env_prefix}_BASE_URL": str(payload.get("baseUrl") or file_values["baseUrl"] or preset.base_url).strip(),
            f"{preset.env_prefix}_MODEL": str(payload.get("model") or file_values["model"] or preset.model).strip(),
            f"{preset.env_prefix}_REASONING_MODE": reasoning_mode,
            "MAW_POSTPROCESS_LAST_PROVIDER": preset.id,
        }
        if is_custom_slot(preset.id):
            updates[f"{preset.env_prefix}_DISPLAY_NAME"] = display_name
        try:
            updates.update(ai_batches.updates(payload, preset.env_prefix))
            save_env(self.paths.env_path, updates)
        except (OSError, UnicodeError, ValueError) as error:
            field = "postprocessApiKey"
            for key, candidate in (
                (f"{preset.env_prefix}_API_KEY", "postprocessApiKey"),
                (f"{preset.env_prefix}_BASE_URL", "postprocessBaseUrl"),
                (f"{preset.env_prefix}_MODEL", "postprocessModel"),
                (f"{preset.env_prefix}_DISPLAY_NAME", "postprocessDisplayName"),
            ):
                if str(error).startswith(f"{key}:"):
                    field = candidate
                    break
            return _error_result(field, "config_save_failed", f"{self.paths.env_path}: {error}")
        invalidate_llm_verification_if_changed(
            self.paths.env_path,
            preset.id,
            previous_values,
            {
                "apiKey": api_key,
                "baseUrl": updates[f"{preset.env_prefix}_BASE_URL"],
                "model": updates[f"{preset.env_prefix}_MODEL"],
                "reasoningMode": reasoning_mode,
            },
        )
        return {
            "ok": True,
            "providerId": preset.id,
            **ai_batches.preferences(load_env(self.paths.env_path), preset.env_prefix),
            "label": display_name if is_custom_slot(preset.id) and display_name else preset.label,
            "displayName": display_name if is_custom_slot(preset.id) else "",
            "maskedApiKey": masked_secret(api_key),
            "apiKeyRequired": _postprocess_api_key_required(preset.id, updates[f"{preset.env_prefix}_BASE_URL"]),
            "baseUrl": updates[f"{preset.env_prefix}_BASE_URL"],
            "model": updates[f"{preset.env_prefix}_MODEL"],
            "reasoningMode": reasoning_mode,
            "verified": is_llm_verified(self.paths.env_path, preset.id),
        }

    def save_postprocess_plan(self, payload: Mapping[str, object]) -> dict[str, object]:
        try:
            plan = save_postprocess_plan(self.paths.env_path, payload.get("plan"))
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("autoPostprocess", "config_save_failed", error)
        return {"ok": True, "plan": plan}

    def list_combo_presets(self, _payload: Mapping[str, object]) -> dict[str, object]:
        from maw.combo_presets import list_presets
        try:
            return {"ok": True, "presets": list_presets(default_app_data_root() / "ai-workflows")}
        except (OSError, ValueError):
            return _error_result("comboPreset", "combo_preset_failed", "Unable to read workflow storage.")

    def get_combo_preset(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw.combo_presets import read_preset
        try:
            return {"ok": True, "parameters": read_preset(default_app_data_root() / "ai-workflows", payload.get("name"))}
        except (OSError, UnicodeError, ValueError):
            return _error_result("comboPreset", "combo_preset_failed", "Workflow is missing or invalid.")

    def save_combo_preset(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw.combo_presets import save_preset
        try:
            name = save_preset(default_app_data_root() / "ai-workflows", payload.get("name"), payload.get("parameters"), overwrite=payload.get("overwrite", False))
        except FileExistsError:
            return _error_result("comboPreset", "combo_preset_exists", "Workflow name already exists; confirm replacement.")
        except (OSError, UnicodeError, ValueError):
            return _error_result("comboPreset", "combo_preset_failed", "Workflow parameters or storage are invalid.")
        return {"ok": True, "name": name}

    def delete_combo_preset(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw.combo_presets import delete_preset
        try:
            delete_preset(default_app_data_root() / "ai-workflows", payload.get("name"), confirmed=payload.get("confirmed") is True)
        except (OSError, UnicodeError, ValueError):
            return _error_result("comboPreset", "combo_preset_failed", "Workflow deletion was not confirmed or failed.")
        return {"ok": True}

    def rename_combo_preset(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw.combo_presets import rename_preset
        try:
            name = rename_preset(default_app_data_root() / "ai-workflows", payload.get("oldName"), payload.get("newName"))
        except FileExistsError:
            return _error_result("comboPreset", "combo_preset_exists", "Workflow name already exists.")
        except (OSError, UnicodeError, ValueError):
            return _error_result("comboPreset", "combo_preset_failed", "Workflow rename failed; check the workflow list.")
        return {"ok": True, "name": name}

    def preview_postprocess_plan(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw.postprocess_pipeline import preview_steps
        try:
            return {"ok": True, "steps": preview_steps(payload.get("plan"))}
        except ValueError:
            return {"ok": False, "code": "incompatible_plan"}

    def validate_postprocess_plan(self, payload: Mapping[str, object]) -> dict[str, object]:
        media = Path(str(payload.get("mediaPath") or "")).expanduser()
        plan = payload.get("plan", default_postprocess_plan())
        ffmpeg = _postprocess_ffmpeg(self.paths.env_path)
        try:
            normalized, errors = validate_plan(plan, env_path=self.paths.env_path, media_path=media, ffmpeg_path=ffmpeg)
        except ValueError as error:
            return {"ok": False, "errors": [{"step": "", "field": "manualReview", "message": str(error)}]}
        return {"ok": not errors, "plan": normalized, "errors": list(errors)}

    def test_postprocess_connection(self, payload: Mapping[str, object]) -> dict[str, object]:
        preset = preset_by_id(str(payload.get("providerId") or "deepseek"))
        file_values = _postprocess_values(self.paths.env_path, preset.env_prefix)
        try:
            reasoning_mode = _postprocess_reasoning_mode(payload, file_values)
        except ValueError as error:
            return _error_result("postprocessReasoningMode", "invalid_reasoning_mode", error)
        settings = LlmSettings(
            provider_id=preset.id,
            api_key=str(payload.get("apiKey") or "").strip() or file_values["apiKey"],
            base_url=str(payload.get("baseUrl") or "").strip() or file_values["baseUrl"] or preset.base_url,
            model=str(payload.get("model") or "").strip() or file_values["model"] or preset.model,
            reasoning_mode=reasoning_mode,
        )
        if not settings.api_key and _postprocess_api_key_required(preset.id, settings.base_url):
            return _error_result("postprocessApiKey", "api_key_missing", "Post-processing API key is required.")
        if settings.api_key and api_key_error_code(settings.api_key):
            return _error_result("postprocessApiKey", "api_key_invalid_format")
        if not settings.base_url or not settings.model:
            detail = "LLM API URL and model are required."
            return _launcher_error("postprocess_connection_failed", field="postprocessProvider", detail=detail)
        try:
            test_llm_connection(settings)
        except LlmClientError as error:
            result = _llm_error_result(
                "postprocessProvider",
                "postprocess_connection_failed",
                error,
                provider_id=preset.id,
                operation="connection test",
                preserve_provider_response_code=False,
            )
            result["connectionService"] = connection_service(settings.base_url)
            if error.connection_hint:
                result["connectionHint"] = error.connection_hint
            if error.connection_param:
                result["connectionParam"] = error.connection_param
            if error.connection_code:
                result["connectionCode"] = error.connection_code
            return result
        if bool(payload.get("save")):
            saved = self.save_postprocess_settings({
                **{key: payload[key] for key in ("defaultParallelism", "providerParallelism", "reduceOnLimit")
                   if key in payload},
                "providerId": preset.id,
                "apiKey": settings.api_key,
                "baseUrl": settings.base_url,
                "model": settings.model,
                "reasoningMode": reasoning_mode,
                "displayName": str(payload.get("displayName") or "").strip(),
            })
            if not saved.get("ok"):
                return saved
            record_llm_verification(self.paths.env_path, preset.id, {
                "apiKey": settings.api_key,
                "baseUrl": settings.base_url,
                "model": settings.model,
                "reasoningMode": settings.reasoning_mode,
            })
            return {
                **saved,
                "saved": True,
                "verified": True,
            }
        stored = _postprocess_values(self.paths.env_path, preset.env_prefix)
        if (
            stored["apiKey"] == settings.api_key
            and (stored["baseUrl"] or preset.base_url) == settings.base_url
            and (stored["model"] or preset.model) == settings.model
            and (stored["reasoningMode"] or DEFAULT_REASONING_MODE) == settings.reasoning_mode
        ):
            record_llm_verification(self.paths.env_path, preset.id, {
                "apiKey": settings.api_key,
                "baseUrl": settings.base_url,
                "model": settings.model,
                "reasoningMode": settings.reasoning_mode,
            })
        return {"ok": True, "providerId": preset.id, "verified": is_llm_verified(self.paths.env_path, preset.id)}

    def get_postprocess_models(self, payload: Mapping[str, object]) -> dict[str, object]:
        preset = preset_by_id(str(payload.get("providerId") or "deepseek"))
        file_values = _postprocess_values(self.paths.env_path, preset.env_prefix)
        settings = LlmSettings(
            provider_id=preset.id,
            api_key=str(payload.get("apiKey") or "").strip() or file_values["apiKey"],
            base_url=str(payload.get("baseUrl") or "").strip() or file_values["baseUrl"] or preset.base_url,
            model=str(payload.get("model") or "").strip() or file_values["model"] or preset.model,
        )
        if not settings.api_key and _postprocess_api_key_required(preset.id, settings.base_url):
            return _error_result("postprocessApiKey", "api_key_missing", "Post-processing API key is required.")
        if settings.api_key and api_key_error_code(settings.api_key):
            return _error_result("postprocessApiKey", "api_key_invalid_format")
        try:
            efforts: dict[str, list[str]] = {}
            models = list_llm_models(settings, reasoning_efforts=efforts)
        except LlmClientError as error:
            result = _llm_error_result(
                "postprocessModel",
                "postprocess_models_failed",
                error,
                provider_id=preset.id,
                operation="model list",
                preserve_provider_response_code=False,
            )
            result["connectionService"] = connection_service(settings.base_url)
            return result
        return {"ok": True, "providerId": preset.id, "models": models, "reasoningEfforts": efforts}

    def run_fixed_process(self, payload: Mapping[str, object]) -> dict[str, object]:
        self._emit_postprocess_status("toolbox_status_reading")
        try:
            replacements = tuple(
                Replacement(source=str(item.get("source") or ""), target=str(item.get("target") or ""))
                for item in _mapping_list(payload.get("replacements"))
            )
            self._emit_postprocess_status("toolbox_status_fixed_processing")
            result = process_fixed_process(
                FixedProcessRequest(
                    project_path=_optional_path(payload.get("projectPath")),
                    srt_path=_optional_path(payload.get("srtPath")),
                    output_mode=_output_mode(payload.get("outputMode")),
                    replacements=replacements,
                    media_path=_optional_path(payload.get("mediaPath")),
                    conversion=normalize_text_conversion_mode(payload.get("conversion")),
                )
            )
            self._emit_postprocess_status("toolbox_status_writing")
        except (OSError, UnicodeError, ValueError, TextConversionUnavailable) as error:
            return _launcher_error(
                file_error_code(error) or "toolbox_failed",
                field="postprocessInput",
                detail=error,
            )
        return _subtitle_artifact_result(result)

    def check_script_alignment(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Input/chunk check runs in the main runtime; no model is needed."""
        from maw.script_timestamp_alignment import ScriptAlignmentRequest, check_script_alignment

        media_path = _optional_path(payload.get("mediaPath"))
        inline = _inline_manuscript(payload)
        field = "toolboxTimestampScriptText" if inline is not None else "toolboxTimestampScriptPath"
        if not media_path or (not _optional_path(payload.get("scriptPath")) and inline is None):
            return _error_result(field, "alignment_failed", "文稿驱动对齐需要文稿与媒体文件。")
        self._emit_postprocess_status("toolbox_status_reading")
        temporary = None
        try:
            script_path = _optional_path(payload.get("scriptPath"))
            if inline is not None:
                temporary, script_path = _stage_inline_manuscript(inline)
            tools = _postprocess_ffmpeg_tools(self.paths.env_path)
            report = check_script_alignment(
                ScriptAlignmentRequest(media_path=media_path, script_path=script_path, **self._script_alignment_options(payload)),
                ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe,
            )
            return {"ok": True, "report": report.to_payload()}
        except (OSError, UnicodeError, ValueError, RuntimeError) as error:
            return _error_result(field, "alignment_failed", error)
        finally:
            if temporary is not None:
                temporary.cleanup()

    @staticmethod
    def _script_alignment_options(payload: Mapping[str, object]) -> dict[str, object]:
        track = str(payload.get("audioTrack") if payload.get("audioTrack") is not None else "").strip()
        return {
            "language": str(payload.get("language") or "zh"),
            "silence_db": float(str(payload.get("silenceDb", -35))),
            "silence_ms": int(str(payload.get("silenceMs", 500))),
            "anchors_path": (_optional_path(payload.get("anchorsPath")).expanduser().resolve()
                             if _optional_path(payload.get("anchorsPath")) is not None else None),
            "audio_track": int(track) if track else None,
        }

    def run_timestamp_alignment(self, payload: Mapping[str, object]) -> dict[str, object]:
        script_mode = str(payload.get("alignmentMode") or "fill") == "script"
        model_id = normalize_alignment_model_id(str(payload.get("modelId") or ""))
        try:
            model = alignment_model_by_id(model_id)
        except ValueError as error:
            return _error_result("alignmentModel", "alignment_model_missing", error)
        project_path = _optional_path(payload.get("projectPath"))
        srt_path = _optional_path(payload.get("srtPath"))
        media_path = _optional_path(payload.get("mediaPath"))
        script_path = _optional_path(payload.get("scriptPath")) if script_mode else None
        inline = _inline_manuscript(payload) if script_mode else None
        script_field = "toolboxTimestampScriptText" if inline is not None else "toolboxTimestampScriptPath"
        if script_mode:
            if model.engine != "qwen":
                return _error_result("toolboxTimestampModel", "alignment_failed", "文稿驱动对齐仅支持 Qwen ForcedAligner（不调用 ASR）。")
            if not media_path or (not script_path and inline is None):
                return _error_result(script_field, "alignment_failed", "文稿驱动对齐需要文稿与媒体文件。")
        model_cache_root = effective_config(self.paths.env_path).model_cache_root
        runtime = self._local_runtime_status(model_cache_root)
        status = inspect_alignment_model(
            model.id,
            str(payload.get("modelPath") or "").strip(),
            model_cache_root=model_cache_root,
            runtime_available=True if runtime.ready else None,
            runtime_source="managed" if runtime.ready else "current",
            runtime_python=runtime.python_path if runtime.ready else "",
        )
        if status.status == "path_invalid":
            return _error_result("alignmentModelPath", "alignment_model_path_invalid", status.detail)
        if not status.installed:
            code = "local_runtime_missing" if not status.runtime_available else "alignment_model_missing"
            return _error_result("alignmentModel", code, status.detail)
        self._emit_postprocess_status("toolbox_status_reading")
        temporary = None
        try:
            if not script_mode and project_path and media_path and payload.get("mediaPathAuto") is True:
                project = read_project(project_path)
                if requires_source_confirmation(project):
                    media_path = None
            self._emit_postprocess_status("toolbox_status_aligning")
            alignment_mode = str(payload.get("alignmentMode") or "fill")
            # 字词时间码只存在于工程 items；SRT 没有字词字段，产出内容与
            # 输入完全相同。时间码工具固定只更新工程，忽略共享输出选择。
            output_mode = OutputMode.JSON.value
            requested_model_path = _optional_path(payload.get("modelPath"))
            script_options = {}
            output_directory = _optional_path(payload.get("outputDirectory"))
            if script_mode:
                assert media_path is not None
                media_path = media_path.expanduser().resolve()
                if output_directory is not None:
                    output_directory = output_directory.expanduser().resolve()
                if inline is not None:
                    temporary, script_path = _stage_inline_manuscript(inline, f"{media_path.stem}.txt")
                    output_directory = output_directory or media_path.parent
                elif script_path is not None:
                    script_path = script_path.expanduser().resolve()
                script_options = {"script_path": script_path, **self._script_alignment_options(payload)}
            if runtime.ready:
                worker_result = run_timestamp_alignment_in_runtime(
                    project_path=project_path,
                    srt_path=srt_path,
                    media_path=media_path,
                    model_id=model.id,
                    output_mode=output_mode,
                    alignment_mode=alignment_mode,
                    model_path=requested_model_path,
                    output_directory=output_directory,
                    device=str(payload.get("device") or "auto"),
                    model_cache_root=model_cache_root,
                    ffmpeg_path=effective_config_value(self.paths.env_path, "FFMPEG_PATH") or None,
                    on_event=lambda line: self._emit({"type": "log", "message": line}),
                    **script_options,
                )
                artifact_result = worker_result.get("artifact")
                report_result = worker_result.get("report")
                if not isinstance(artifact_result, Mapping) or not isinstance(report_result, Mapping):
                    raise LocalRuntimeError("本地字词时间码命令返回了无效结果。")
                self._emit_postprocess_status("toolbox_status_writing")
                return {"ok": True, **dict(artifact_result), "report": dict(report_result)}
            if script_mode:
                from maw.script_timestamp_alignment import ScriptAlignmentRequest, run_script_alignment

                tools = _postprocess_ffmpeg_tools(self.paths.env_path)
                artifact, report = run_script_alignment(ScriptAlignmentRequest(
                    media_path=media_path,
                    model_path=requested_model_path,
                    model_cache_root=Path(model_cache_root) if model_cache_root else None,
                    device=str(payload.get("device") or "auto"),
                    output_directory=output_directory,
                    **script_options,
                ), ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe)
                self._emit_postprocess_status("toolbox_status_writing")
                return {**_subtitle_artifact_result(artifact), "report": report.to_payload()}
            artifact, report = process_timestamp_alignment(
                TimestampAlignmentRequest(
                    project_path=project_path,
                    srt_path=srt_path,
                    media_path=media_path,
                    model_id=model.id,
                    output_mode=output_mode,
                    mode=alignment_mode,
                    model_path=requested_model_path,
                    model_cache_root=Path(model_cache_root) if model_cache_root else None,
                    device=str(payload.get("device") or "auto"),
                    output_directory=output_directory,
                ), ffmpeg_path=_postprocess_ffmpeg(self.paths.env_path)
            )
            self._emit_postprocess_status("toolbox_status_writing")
        except (OSError, UnicodeError, ValueError, RuntimeError, TimestampAlignmentError) as error:
            return _error_result(script_field if script_mode else "postprocessInput", "alignment_failed", error)
        finally:
            if temporary is not None:
                temporary.cleanup()
        return {**_subtitle_artifact_result(artifact), "report": report.to_payload()}

    def run_fixed_replacement(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Compatibility bridge for callers using the old toolbox method name."""

        return self.run_fixed_process(payload)

    def run_script_match(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._run_postprocess_operation(
            payload,
            run=lambda operation: self._run_script_match(payload, operation),
            cancelled_detail="Script matching was cancelled.",
        )

    def _run_script_match(
        self, payload: Mapping[str, object], operation: _PostprocessOperation
    ) -> dict[str, object]:
        script_path = _optional_path(payload.get("scriptPath"))
        inline = _inline_manuscript(payload)
        field = "postprocessScriptText" if inline is not None else "postprocessScriptPath"
        if script_path is None and inline is None:
            return _error_result(field, "script_invalid", "A manuscript is required.")
        project_path = _optional_path(payload.get("projectPath"))
        srt_path = _optional_path(payload.get("srtPath"))
        def emit_status(key: str) -> None:
            self._emit_postprocess_status(key, operation_id=operation.operation_id)

        try:
            result = process_script_match(
                ScriptMatchRequest(
                    project_path=project_path,
                    srt_path=srt_path,
                    script_path=script_path,
                    output_mode=_output_mode(payload.get("outputMode")),
                    media_path=_optional_path(payload.get("mediaPath")),
                    extra_split_punctuation=tuple(str(value) for value in payload.get("extraSplitPunctuation", DEFAULT_EXTRA_SPLIT_PUNCTUATION) if str(value)),
                    preserve_punctuation=tuple(str(value) for value in payload.get("preservePunctuation", DEFAULT_PRESERVE_PUNCTUATION) if str(value)),
                    match_mode=str(payload.get("matchMode") or "script"),
                    clean_markdown_symbols=payload.get("cleanMarkdownSymbols", True) is not False,
                    script_text=inline,
                ),
                is_cancelled=operation.cancel_event.is_set,
                begin_commit=operation.begin_commit,
                on_status=emit_status,
            )
        except MatchCancelledError:
            return _launcher_error("postprocess_cancelled", detail="Script matching was cancelled.")
        except MatchCoverageError as error:
            return _match_coverage_error_result(field, error)
        except PostprocessFileError as error:
            code = _script_match_input_error_code(
                error,
                script_path=script_path,
                project_path=project_path,
                srt_path=srt_path,
            )
            return _error_result(field, code, error)
        except ProjectValidationFailed as error:
            return _error_result(field, "subtitle_invalid", error)
        except SubtitleMatchError as error:
            return _error_result(field, "subtitle_invalid", error)
        except (OSError, UnicodeError, ValueError) as error:
            return _launcher_error(
                "script_invalid" if inline is not None else (file_error_code(error) or "toolbox_failed"),
                field=field,
                detail=error,
            )
        return _subtitle_artifact_result(result)

    def _toolbox_review_gate(self, payload: Mapping[str, object], cancel: Event, operation: str,
                             *, combo_resegment: bool = False) -> ReviewGate | None:
        if payload.get("manualReview") is not True:
            return None
        inputs = ReviewInputs()
        for key in ("projectPath", "srtPath"):
            path = _optional_path(payload.get(key))
            if path is not None:
                inputs.bind(path)
        return ReviewGate(partial(self._ai_review.wait, cancel=cancel), cancel, operation,
                          combo_resegment=combo_resegment, inputs=inputs)

    def run_ai_cleanup(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Recording-first AI spoken-word cleanup behind the toolbox toggle."""

        if error := self._review_preflight({"enabled": True, "manualReview": payload.get("manualReview", False)}):
            return error
        return self._run_postprocess_operation(
            payload,
            run=lambda operation: self._run_ai_cleanup(payload, operation),
            cancelled_detail="AI cleanup was cancelled.",
        )

    def _run_ai_cleanup(
        self, payload: Mapping[str, object], operation: _PostprocessOperation
    ) -> dict[str, object]:
        script_path = _optional_path(payload.get("scriptPath"))
        project_path = _optional_path(payload.get("projectPath"))
        srt_path = _optional_path(payload.get("srtPath"))
        preset = preset_by_id(str(payload.get("providerId") or "deepseek"))
        file_values = _postprocess_values(self.paths.env_path, preset.env_prefix)
        if operation.cancel_event.is_set():
            return _launcher_error("postprocess_cancelled", detail="AI cleanup was cancelled.")
        try:
            reasoning_mode = _postprocess_reasoning_mode(payload, file_values)
        except ValueError as error:
            return _error_result("postprocessReasoningMode", "invalid_reasoning_mode", error)
        settings = LlmSettings(
            batches=ai_batches.policy(self.paths.env_path, preset.id),
            provider_id=preset.id,
            api_key=str(payload.get("apiKey") or "").strip() or file_values["apiKey"],
            base_url=str(payload.get("baseUrl") or "").strip() or file_values["baseUrl"] or preset.base_url,
            model=str(payload.get("model") or "").strip() or file_values["model"] or preset.model,
            reasoning_mode=reasoning_mode,
        )
        if not settings.matches_preview(payload):
            return _error_result("postprocessProvider", "llm_config_changed", "AI 配置已更新，请确认后重试。")
        if not settings.api_key and _postprocess_api_key_required(preset.id, settings.base_url):
            return _error_result("postprocessApiKey", "api_key_missing", "Post-processing API key is required.")
        if not settings.base_url or not settings.model:
            return _launcher_error(
                "toolbox_failed",
                field="postprocessProvider",
                detail="LLM API URL and model are required.",
            )
        def emit_status(key: str, details: Mapping[str, int] | None = None) -> None:
            self._emit_postprocess_status(key, details, operation_id=operation.operation_id)

        from itertools import count
        sequence = count(1)

        def complete(prompt: str, cues: list[dict[str, str]]) -> Mapping[str, object]:
            if operation.cancel_event.is_set():
                raise LlmClientError("操作已取消。", category="cancelled", operation="completion")
            number = next(sequence)

            def emit_delta(kind: str, text: str) -> None:
                if operation.cancel_event.is_set():
                    raise LlmClientError("操作已取消。", category="cancelled", operation="completion")
                self._emit_postprocess_stream(kind, text, number, operation_id=operation.operation_id)

            transport = llm_complete(
                settings, on_delta=emit_delta, is_cancelled=operation.cancel_event.is_set,
                on_response=partial(operation.observe_response, slot=object()),
            )
            return transport(prompt, cues)

        self._emit_postprocess_status("toolbox_status_reading")
        try:
            emit_status("toolbox_status_ai_cleanup")
            gate = self._toolbox_review_gate(payload, operation.cancel_event, "ai_cleanup")
            result = process_ai_cleanup(
                AiCleanupRequest(
                    batches=settings.batches,
                    project_path=project_path,
                    srt_path=srt_path,
                    script_path=script_path,
                    output_mode=_output_mode(payload.get("outputMode")),
                    media_path=_optional_path(payload.get("mediaPath")),
                    clean_markdown_symbols=payload.get("cleanMarkdownSymbols", True) is not False,
                    notes=str(payload.get("notes") or "").strip(),
                    generate_comparison=bool(payload.get("generateComparison")),
                    review_enabled=bool(payload.get("reviewEnabled", False)),
                    **({"review": gate} if gate is not None else {}),
                ),
                complete=complete,
                on_status=emit_status,
                is_cancelled=operation.cancel_event.is_set,
                begin_commit=operation.begin_commit if gate is None else lambda: gate.begin_commit() and operation.begin_commit(),
            )
            if gate is not None:
                gate.begin_commit()
            if operation.cancel_event.is_set():
                return _launcher_error("postprocess_cancelled", detail="AI cleanup was cancelled.")
            emit_status("toolbox_status_writing")
        except PostprocessFileError as error:
            code = _script_match_input_error_code(
                error,
                script_path=script_path,
                project_path=project_path,
                srt_path=srt_path,
            )
            return _error_result("postprocessCleanupScriptPath", code, error)
        except ProjectValidationFailed as error:
            return _error_result("postprocessCleanupScriptPath", "subtitle_invalid", error)
        except LlmClientError as error:
            if error.category == "cancelled" or operation.cancel_event.is_set():
                return _launcher_error("postprocess_cancelled", detail="AI cleanup was cancelled.")
            return _llm_error_result("postprocessCleanupScriptPath", "postprocess_failed", error)
        except AiCleanupError as error:
            return _llm_error_result("postprocessCleanupScriptPath", "postprocess_failed", error)
        except (OSError, UnicodeError, ValueError) as error:
            return _launcher_error(
                file_error_code(error) or "postprocess_failed",
                field="postprocessCleanupScriptPath",
                detail=error,
            )
        return _subtitle_artifact_result(result)

    def run_ocr_dedup(self, payload: Mapping[str, object]) -> dict[str, object]:
        runtime = self._ocr_runtime_status()
        if not runtime.ready:
            return _error_result("ocrModel", "ocr_runtime_missing", runtime.detail)
        if self.ocr_runtime_worker and self.ocr_runtime_worker.is_alive():
            return _error_result("ocrModel", "ocr_runtime_install_failed", "OCR 运行环境正在安装中。")
        model_id = str(payload.get("modelId") or OCR_MODEL_ID)
        try:
            _ = ocr_model_type(model_id)
        except ValueError as error:
            return _error_result("ocrModel", "ocr_model_missing", error)
        ffmpeg = _postprocess_ffmpeg(self.paths.env_path)
        if ffmpeg is None:
            return _launcher_error("toolbox_failed", field="ocrVideoPath", detail="找不到 FFmpeg，无法抽取视频画面。")
        self._emit_postprocess_status("toolbox_status_reading")
        try:
            raw_threshold = payload.get("threshold")
            request = OcrDedupRequest(
                project_path=_optional_path(payload.get("projectPath")),
                srt_path=_optional_path(payload.get("srtPath")),
                video_path=_optional_path(payload.get("videoPath")),
                output_mode=_output_mode(payload.get("outputMode")),
                fallback_video_path=_optional_path(payload.get("fallbackVideoPath")),
                media_path=_optional_path(payload.get("mediaPath")),
                region=_ocr_region(payload),
                threshold=float(str(raw_threshold if raw_threshold is not None else "0.5")),
                report=bool(payload.get("report")),
            )
            result = run_ocr_in_runtime(
                request,
                ffmpeg_path=ffmpeg,
                runtime_root=runtime.path,
                model_id=model_id,
                on_status=self._emit_postprocess_status,
            )
        except OcrRuntimeCancelled as error:
            return _error_result("ocrModel", "ocr_runtime_cancelled", error)
        except (OSError, UnicodeError, ValueError, OcrRuntimeError) as error:
            return _launcher_error(
                file_error_code(error) or "toolbox_failed",
                field="ocrVideoPath",
                detail=error,
            )
        return {"ok": True, **result}

    def run_llm_postprocess(self, payload: Mapping[str, object]) -> dict[str, object]:
        if error := self._review_preflight({"enabled": True, "manualReview": payload.get("manualReview", False)}):
            return error
        if payload.get("manualReview") and str(payload.get("operation") or "proofread") not in REVIEW_OPERATIONS - {"ai_cleanup"}:
            return _error_result("manualReview", "review_unavailable", "此操作不支持人工核验。")
        return self._run_postprocess_operation(
            payload,
            run=lambda operation: self._run_llm_postprocess(payload, operation),
            cancelled_detail="AI post-processing was cancelled.",
        )

    def _run_llm_postprocess(
        self, payload: Mapping[str, object], operation_state: _PostprocessOperation
    ) -> dict[str, object]:
        if payload.get("operation") != "combo":
            if "retryId" in payload:
                return _error_result("postprocessInput", "invalid_combo_retry", "重试只适用于组合处理。")
            return self._execute_llm(payload, operation_state)
        if not self._combo_lock.acquire(blocking=False):
            return _error_result("postprocessInput", "toolbox_failed", "组合处理正在运行。")
        try:
            retry = None
            if "retryId" in payload:
                if not self._combo_retry or payload["retryId"] != self._combo_retry[0]:
                    return _error_result("postprocessInput", "invalid_combo_retry", "上次组合处理已失效。")
                retry = self._combo_retry[1]
            else:
                self._combo_retry = None
            return self._execute_llm(payload, operation_state, retry)
        finally:
            self._combo_lock.release()

    def _execute_llm(self, payload, operation_state, retry=None):
        preset = preset_by_id(str(payload.get("providerId") or "deepseek"))
        operation = str(payload.get("operation") or "proofread")
        from maw.postprocess_resegment import complete_boundaries, fallback_limit, limit_mode, normalize_max_chars
        try:
            combo_raw = payload.get("comboOptions")
            use_maximum = operation == "resegment" or (operation == "combo" and isinstance(combo_raw, dict) and combo_raw.get("resegment") is True)
            max_chars = normalize_max_chars(payload.get("maxChars")) if use_maximum else 0
            mode = limit_mode(payload.get("limitMode"), max_chars) if use_maximum else ""
        except ValueError as error:
            return _error_result("postprocessResegmentMaxChars", "invalid_max_chars", error)
        combo_options = None
        if operation == "combo":
            from maw.combo_presets import validate_parameters
            from maw.postprocess_combo import Options
            raw = payload.get("comboOptions")
            if not isinstance(raw, dict) or set(raw) != {"proofread", "resegment", "bold"}:
                return _error_result("postprocessInput", "invalid_combo_options", "Invalid workflow switches.")
            try:
                values = validate_parameters({**raw, "maxChars": max_chars, "customPrompt": payload.get("customPrompt", ""), "generateComparison": payload.get("generateComparison", False)})
            except ValueError as error:
                return _error_result("postprocessInput", "invalid_combo_options", error)
            combo_options = Options(values["proofread"], values["resegment"], values["bold"])
        custom_prompt = str(payload.get("customPrompt") or "").strip()
        if operation == "custom" and not custom_prompt:
            return _error_result("postprocessPrompt", "custom_prompt_required")
        file_values = _postprocess_values(self.paths.env_path, preset.env_prefix)
        if operation_state.cancel_event.is_set():
            return _launcher_error("postprocess_cancelled", detail="AI post-processing was cancelled.")
        try:
            reasoning_mode = _postprocess_reasoning_mode(payload, file_values)
        except ValueError as error:
            return _error_result("postprocessReasoningMode", "invalid_reasoning_mode", error)
        settings = LlmSettings(
            batches=ai_batches.policy(self.paths.env_path, preset.id),
            provider_id=preset.id,
            api_key=str(payload.get("apiKey") or "").strip() or file_values["apiKey"],
            base_url=str(payload.get("baseUrl") or "").strip() or file_values["baseUrl"] or preset.base_url,
            model=str(payload.get("model") or "").strip() or file_values["model"] or preset.model,
            reasoning_mode=reasoning_mode,
        )
        if not settings.matches_preview(payload):
            return _error_result("postprocessProvider", "llm_config_changed", "AI 配置已更新，请确认后重试。")
        restoring = payload.get("restoreDraft") is True
        if ("discardDraft" in payload and not restoring) or (restoring and (not payload.get("manualReview") or retry)):
            return _error_result("manualReview", "draft_failed", "请使用原核验任务恢复草稿。")
        batch_number = 0

        def emit_status(key: str, details: Mapping[str, int] | None = None) -> None:
            nonlocal batch_number, request_attempt
            if operation in {"resegment", "combo"} and key == "toolbox_status_llm_batch" and details:
                batch_number = int(details.get("current", 0))
                request_attempt = int(details.get("attempt", 1))
            self._emit_postprocess_status(key, details, operation_id=operation_state.operation_id)

        request_attempt = 1
        def emit_delta(kind: str, text: str, batch: int) -> None:
            if operation_state.cancel_event.is_set():
                raise LlmClientError("操作已取消。", category="cancelled", operation="completion")
            extra = {"attempt": request_attempt} if operation == "resegment" else {}
            self._emit_postprocess_stream(kind, text, batch, operation_id=operation_state.operation_id, **extra)

        def complete(prompt: str, cues: list[dict[str, JsonValue]]) -> dict[str, JsonValue]:
            nonlocal batch_number
            if operation_state.cancel_event.is_set():
                raise LlmClientError("操作已取消。", category="cancelled", operation="completion")
            current_batch = ai_batches.batch_number.get()
            if not current_batch:
                if operation != "resegment" or not batch_number:
                    batch_number += 1
                current_batch = batch_number
            completion = complete_boundaries if operation == "resegment" else complete_subtitle_groups
            def send():
                return completion(
                    settings, prompt, cues,
                    on_delta=lambda kind, text: emit_delta(kind, text, current_batch),
                    is_cancelled=operation_state.cancel_event.is_set,
                    on_response=partial(operation_state.observe_response, slot=object()),
                )
            if journal is None:
                return send()
            previous = None
            if restoring and operation == "proofread":
                from maw.postprocess import PROOFREAD_INSTRUCTION
                from maw.postprocess_annotations import ANNOTATION_PROMPT
                # Old drafts predate merge boundaries. Replay only the exact previous
                # request, then validate its suggestions and the full view as usual.
                suffix = PROOFREAD_INSTRUCTION + ANNOTATION_PROMPT
                if prompt.endswith(suffix):
                    previous = [prompt.removesuffix(suffix) + ANNOTATION_PROMPT,
                                [{"id": row["id"], "text": row["text"]} for row in cues]]
            return journal.complete(prompt, cues, send, previous=previous)

        journal = None
        try:
            emit_status("toolbox_status_reading")
            gate = self._toolbox_review_gate(payload, operation_state.cancel_event, operation,
                                             combo_resegment=bool(combo_options and combo_options.resegment))
            if gate is not None and retry is None:
                from maw.review_drafts import ReviewDraft
                identity = [gate.inputs.fingerprint(), operation, combo_raw, max_chars, custom_prompt,
                            payload.get("taskPrompt"), payload.get("skipTargetLanguage", True)]
                root = default_app_data_root()
                current = identity
                if operation == "resegment":
                    current = [*identity, mode, payload.get("asrMaxLen"), payload.get("asrMaxWords")]
                journal = ReviewDraft(root, current)
                if not journal.load() and operation == "resegment":
                    # Before length modes the key stopped at maxChars and the task options.
                    # Keep the original checks on every batch and the reconstructed view.
                    legacy = ReviewDraft(root, identity)
                    if legacy.load():
                        journal = legacy
                if journal.saved is not None and not restoring:
                    return {"ok": False, "code": "review_draft_available"}
                if "discardDraft" in payload:
                    if journal.revision is None or payload["discardDraft"] != journal.revision.hex():
                        return _error_result("manualReview", "draft_failed", "这份草稿已变化，请重新检查。")
                    if not operation_state.begin_commit():
                        return {"ok": False, "code": "postprocess_cancelled"}
                    journal.discard()
                    return {"ok": True, "discarded": True}
                if restoring:
                    journal.resume()
                gate.review = partial(self._ai_review.wait, cancel=operation_state.cancel_event, draft=journal)
            if not restoring and not settings.api_key and _postprocess_api_key_required(preset.id, settings.base_url):
                return _error_result("postprocessApiKey", "api_key_missing", "Post-processing API key is required.")
            if not restoring and (not settings.base_url or not settings.model):
                return _error_result("postprocessProvider", "toolbox_failed", "LLM API URL and model are required.")

            def begin_commit() -> bool:
                return (gate is None or gate.begin_commit()) and operation_state.begin_commit()

            request = LlmPostprocessRequest(
                    batches=ai_batches.BatchPolicy() if restoring else settings.batches,
                    project_path=_optional_path(payload.get("projectPath")),
                    srt_path=_optional_path(payload.get("srtPath")),
                    output_mode=_output_mode(payload.get("outputMode")),
                    operation=operation,
                    custom_prompt=custom_prompt,
                    task_prompt=(str(payload.get("taskPrompt") or "") if "taskPrompt" in payload else None),
                    media_path=_optional_path(payload.get("mediaPath")),
                    merge_bilingual=bool(payload.get("mergeBilingual")),
                    embed_translations=bool(payload.get("embedTranslations")),
                    bilingual_line_order=str(payload.get("bilingualLineOrder") or ""),
                    skip_target_language=payload.get("skipTargetLanguage") is not False,
                    generate_comparison=bool(payload.get("generateComparison")),
                    max_chars=max_chars,
                    limit_mode=mode,
                    asr_max_len=fallback_limit(payload.get("asrMaxLen"), 18),
                    asr_max_words=fallback_limit(payload.get("asrMaxWords"), 13),
                    boundary_profile=(settings.provider_id, settings.model, settings.base_url, settings.reasoning_mode)
                    if operation == "resegment" else (),
                    **({"review": gate} if gate is not None else {}),
                )
            if operation == "combo":
                from maw.postprocess_combo import run_file
                partial_results = []
                result = run_file(request, combo_options, settings, on_status=emit_status,
                                  retry=retry, on_partial=partial_results.append, journal=journal,
                                  is_cancelled=operation_state.cancel_event.is_set, begin_commit=begin_commit,
                                  on_delta=lambda kind, text: emit_delta(kind, text, batch_number), on_response=operation_state.observe_response)
            else:
                result = process_llm_postprocess(request, complete=complete, on_status=emit_status,
                                                 is_cancelled=operation_state.cancel_event.is_set, begin_commit=begin_commit)
            if gate is not None:
                gate.begin_commit()
            if journal is not None:
                try:
                    journal.discard()
                except ValueError:
                    result = replace(result, warnings=(*result.warnings, "核验已完成，本机草稿未清除。"))
            if operation_state.cancel_event.is_set():
                return _launcher_error("postprocess_cancelled", detail="AI post-processing was cancelled.")
        except (LlmClientError, PostprocessStepError, OSError, UnicodeError, ValueError, RuntimeError) as error:
            if journal is not None and journal.incompatible:
                return {"ok": False, "code": "review_draft_incompatible", "draftRevision": journal.revision.hex()}
            if isinstance(error, (LlmClientError, PostprocessStepError)):
                if error.category == "cancelled" or operation_state.cancel_event.is_set():
                    return _launcher_error("postprocess_cancelled", detail="AI post-processing was cancelled.")
                result = _llm_error_result("postprocessInput", "toolbox_failed", error)
            else:
                result = {"ok": False, "field": "postprocessInput", "code": file_error_code(error) or "toolbox_failed", "detail": str(error), "error": str(error)}
            if operation == "combo" and isinstance(getattr(error, "stats", None), Mapping):
                result["stats"] = dict(error.stats)
            return result
        response = _subtitle_artifact_result(result)
        if operation == "combo":
            self._combo_retry = None
            if partial_results:
                snapshot = partial_results[0]
                token = secrets.token_urlsafe(24)
                self._combo_retry = (token, snapshot)
                response["comboPartial"] = {"retryId": token, "completed": snapshot.completed,
                                            "total": snapshot.total, "pending": len(snapshot.pending)}
        return response

    def run_ffconcat_rebuild(self, payload: Mapping[str, object]) -> dict[str, object]:
        ffmpeg = _postprocess_ffmpeg(self.paths.env_path)
        if ffmpeg is None:
            return _launcher_error("toolbox_failed", field="postprocessFfconcat", detail="FFmpeg was not found.")
        self._emit_postprocess_status("toolbox_status_validating_media")
        try:
            self._emit_postprocess_status("toolbox_status_rebuilding_media")
            result = process_ffconcat_rebuild(
                FfconcatRequest(
                    media_path=Path(str(payload.get("mediaPath") or "")),
                    ffconcat_path=Path(str(payload.get("ffconcatPath") or "")),
                ),
                ffmpeg_path=ffmpeg,
            )
        except (OSError, ValueError, RuntimeError) as error:
            return _launcher_error(
                file_error_code(error) or "toolbox_failed",
                field="postprocessFfconcat",
                detail=error,
            )
        return {
            "ok": True,
            "sourceMediaPath": str(result.source_media_path),
            "mediaPath": str(result.media_path),
            "ffconcatPath": str(result.ffconcat_path),
        }

    def get_ocr_term_frame(self, payload: Mapping[str, object]) -> dict[str, object]:
        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        evidence = self._term_evidence
        if evidence:
            try:
                image = evidence.image(str(payload.get("sourceId")), str(payload.get("generation")),
                                       str(payload.get("frame")))
                return {"ok": True, "image": image}
            except (OSError, ValueError, RuntimeError):
                pass
        return {"ok": False, "code": "ocr_term_frame_unavailable"}

    def _term_cache_root(self) -> Path:
        root = default_app_data_root()
        try:
            parent = Path((root / "ocr-terms-location.txt").read_text(encoding="utf-8").strip())
        except FileNotFoundError:
            parent = root
        if not parent.is_absolute():
            raise ValueError("Invalid cache location")
        return parent / "ocr-terms"

    def get_ocr_term_live(self, payload) -> dict[str, object]:
        if not self._is_trusted_launcher_source():
            return {"ok": False}
        live = self._term_live
        if live is None or live.operation_id != payload.get("operationId"):
            return {"ok": False}
        return {"ok": True, **live.read(payload.get("visible") is not False)}

    def prepare_ocr_term_model(self, payload) -> dict[str, object]:
        from maw.ocr_runtime import prepare_offline_ocr_model

        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        model = payload.get("modelId")
        if model not in OCR_MODEL_IDS or payload.get("confirmed") is not True:
            return {"ok": False}
        cancel = self._begin_media_tool(operation_id=str(payload.get("operationId") or "")[:64])
        if cancel is None:
            return {"ok": False, "code": "media_tool_busy"}
        try:
            status = self._ocr_runtime_status()
            if not status.ready:
                return {"ok": False, "code": "ocr_runtime_missing"}
            prepare_offline_ocr_model(status, model, cancel)
            return {"ok": True}
        except (OSError, RuntimeError, ValueError):
            return {"ok": False, "code": "media_tool_cancelled" if cancel.is_set() else "ocr_download_failed"}
        finally:
            self._finish_media_tool(cancel)

    def get_ocr_term_options(self, payload=None) -> dict[str, object]:
        """只允许使用原生目录选择器返回的位置。每个位置下单独创建 ocr-terms。"""
        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        from maw.postprocess_io import _atomic_write
        from maw.terms.service import has_cached_scan

        action = (payload or {}).get("action")
        try:
            if action in ("choose", "reset"):
                root = default_app_data_root()
                parent = root
                if action == "choose":
                    chosen = _folder_dialog()
                    if not chosen:
                        return {"ok": False, "cancelled": True}
                    parent = Path(chosen[0]).resolve(strict=True)
                    if not parent.is_dir() or "\n" in str(parent) or "\r" in str(parent):
                        return {"ok": False}
                _atomic_write(root / "ocr-terms-location.txt", str(parent))
            cache = self._term_cache_root()
            providers = [
                {key: item[key] for key in ("id", "label", "model", "baseUrl", "selected",
                                            "defaultParallelism", "providerParallelism") if key in item}
                for item in _postprocess_provider_payloads(self.paths.env_path)
                if item["verified"] and item["hasBaseUrl"] and item["hasModel"]
                and (item["hasApiKey"] or not item["apiKeyRequired"])
            ]
            video = str((payload or {}).get("mediaPath") or "")
            return {"ok": True, "cacheRoot": str(cache), "providers": providers,
                    "hasCache": bool(video) and has_cached_scan(Path(video), cache)}
        except (OSError, ValueError):
            return {"ok": False}

    def run_ocr_terms(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._run_ocr_terms(payload)

    def _run_ocr_terms(self, payload, *, register=None):
        """桥接线程独立运行。仅主动提取进入后台任务历史。"""
        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        if self._term_ledger is None or (payload.get("cacheOnly") is True and not payload.get("aiProvider")):
            return self._extract_terms(payload, None, register)
        try:
            task = self._term_ledger.claim("ocr-terms")
            token = SUBPROCESS_LEASE.set(task.lease)
            try:
                task.update("prepare", details={"mediaPath": Path(str(payload.get("mediaPath") or "")).name})
                result = self._extract_terms(payload, task, register)
                if result["ok"]:
                    scan = result["scan"]
                    partial_scan = scan["framesFailed"] or scan["truncated"] or result.get("aiStatus") in {"failed", "partial"}
                    state = "partial" if partial_scan else "succeeded"
                else:
                    state = "cancelled" if result.get("code") == "media_tool_cancelled" else "failed"
                task.update("complete", state=state)
                return {**result, "taskId": task.id}
            finally:
                SUBPROCESS_LEASE.reset(token)
                task.close()
        except (TaskBusy, TaskUnavailable, OSError, ValueError, sqlite3.Error) as error:
            return self._background_error(error)

    def _extract_terms(self, payload: Mapping[str, object], task: TaskRun | None, register=None) -> dict[str, object]:
        from maw.terms.ai_filter import FilterCheckpoint
        from maw.terms.live import TermLive
        from maw.terms.service import RescanRequired, extract_video_terms

        field = "toolboxUtilityMediaPath"
        identity = {"taskId": task.id} if task else {}
        if payload.get("operationId"):
            identity["operationId"] = str(payload["operationId"])[:64]
        cancel = self._begin_media_tool(task.cancel if task else None, identity.get("operationId", ""))
        if cancel is None:
            return _error_result(field, "media_tool_busy")
        try:
            if register:
                register(cancel)
            if cancel.is_set():
                return _error_result(field, "media_tool_cancelled")
            self._term_live = TermLive(identity["operationId"]) if "operationId" in identity else None
            cache_only = payload.get("cacheOnly") is True
            tools = runtime = None
            if not cache_only:
                if self.ocr_runtime_worker and self.ocr_runtime_worker.is_alive():
                    return _error_result("ocrModel", "ocr_runtime_install_failed", "OCR 运行环境正在安装中。")
                runtime = self._ocr_runtime_status()
                if not runtime.ready:
                    return _error_result("ocrModel", "ocr_runtime_missing", runtime.detail)
                tools = _postprocess_ffmpeg_tools(self.paths.env_path)
                if not tools.ffmpeg or not tools.ffprobe:
                    return _error_result(field, "ffmpeg_missing", "找不到 FFmpeg 或 FFprobe。")
            self.pump.start()
            cache_root = self._term_cache_root()
            if payload.get("cacheRoot", str(cache_root)) != str(cache_root):
                return _error_result(field, "ocr_terms_location_changed")
            ai = None
            if payload.get("aiProvider"):
                preset = preset_by_id(str(payload["aiProvider"]))
                values = _postprocess_values(self.paths.env_path, preset.env_prefix)
                ai = LlmSettings(
                    batches=ai_batches.policy(self.paths.env_path, preset.id),
                    provider_id=preset.id, api_key=values["apiKey"],
                    base_url=values["baseUrl"] or preset.base_url, model=values["model"] or preset.model,
                    reasoning_mode=values["reasoningMode"],
                )
                if (preset.id != payload["aiProvider"] or not is_llm_verified(self.paths.env_path, preset.id)
                        or not payload.get("expectedModel") or not payload.get("expectedBaseUrl")
                        or not ai.matches_preview(payload)
                        or (not ai.api_key and _postprocess_api_key_required(preset.id, ai.base_url))):
                    return _error_result(field, "llm_config_changed")
                if (payload.get("lowReasoning") is True and preset.id == "zhipu"
                        and ai.model.lower().startswith("glm-5.3")):
                    ai = replace(ai, reasoning_mode="low")
            parallelism = payload.get("aiParallelism", ai.batches.limit if ai else 1)
            if ai and type(parallelism) is int and ai.batches.limit < parallelism <= ai_batches.MAX:
                parallelism = ai.batches.limit
            if self._term_checkpoint is None:
                self._term_checkpoint = FilterCheckpoint()
            result = extract_video_terms(
                Path(str(payload.get("mediaPath") or "")),
                cache_root=cache_root, tools=tools, runtime_root=runtime.path if runtime else None, ai_settings=ai,
                model_id=str(payload.get("modelId") or OCR_MODEL_ID), region=_ocr_region(payload),
                fps=payload.get("fps", 1.0), max_frames=payload.get("maxFrames", 20000),
                min_score=payload.get("minScore", 60), rescan=payload.get("rescan", False),
                cache_only=cache_only, live=self._term_live, checkpoint=self._term_checkpoint,
                parallelism=parallelism,
                on_evidence=lambda evidence: setattr(self, "_term_evidence", evidence),
                on_status=lambda key, details: self._emit({"type": "ocr_terms_status", "key": key, **identity, **details}),
                cancel_event=cancel,
            )
            return {"ok": True, **result}
        except RescanRequired as error:
            return _error_result(field, "ocr_terms_rescan_required", str(error))
        except (OSError, RuntimeError, ValueError) as error:
            if cancel.is_set() or isinstance(error, OcrRuntimeCancelled):
                return _error_result(field, "media_tool_cancelled")
            return _error_result(field, "media_tool_failed", str(error))
        finally:
            self._term_live = None
            self._finish_media_tool(cancel)

    def probe_audio_tracks(self, payload: Mapping[str, object]) -> dict[str, object]:
        tools = _postprocess_ffmpeg_tools(self.paths.env_path)
        if tools.ffprobe is None:
            return _error_result("toolboxUtilityMediaPath", "ffmpeg_missing", "FFprobe was not found.")
        try:
            tracks = inspect_audio_tracks(
                Path(str(payload.get("mediaPath") or "")),
                ffprobe_path=tools.ffprobe,
            )
        except (MediaToolError, OSError, ValueError) as error:
            return _error_result("toolboxUtilityMediaPath", "media_tool_failed", error)
        return {
            "ok": True,
            "mediaPath": str(Path(str(payload.get("mediaPath") or "")).expanduser().resolve()),
            "tracks": [_audio_track_payload(track) for track in tracks],
        }

    def get_audio_tracks(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Inspect the main transcription media and expose its audio streams."""
        media_text = str(payload.get("mediaPath") or "").strip()
        media_path = Path(media_text).expanduser().resolve() if media_text else None
        if media_path is None or media_path.suffix.lower() not in MEDIA_EXTS or not media_path.is_file():
            return _error_result("mediaPath", "media_not_found", media_text)
        tools = _postprocess_ffmpeg_tools(self.paths.env_path)
        if tools.ffprobe is None:
            return _error_result("mediaPath", "ffmpeg_missing", "FFprobe was not found.")
        try:
            metadata = {}
            if payload.get("includeMetadata") is True:
                metadata["sizeBytes"] = media_path.stat().st_size
                tracks = inspect_audio_tracks(media_path, ffprobe_path=tools.ffprobe, metadata=metadata)
            else:
                tracks = inspect_audio_tracks(media_path, ffprobe_path=tools.ffprobe)
        except (MediaToolError, OSError, RuntimeError, ValueError) as error:
            return _error_result("mediaPath", "audio_tracks_unavailable", error)
        return {
            "ok": True,
            "mediaPath": str(media_path),
            **({"metadata": metadata} if metadata else {}),
            "tracks": [_audio_track_payload(track) for track in tracks],
        }

    def run_burn_subtitles(self, payload: Mapping[str, object]) -> dict[str, object]:
        tools = _postprocess_ffmpeg_tools(self.paths.env_path)
        if tools.ffmpeg is None:
            return _error_result("toolboxBurnSubtitlePath", "ffmpeg_missing", "FFmpeg was not found.")
        cancel_event = self._begin_media_tool()
        if cancel_event is None:
            return _error_result("toolboxBurnSubtitlePath", "media_tool_busy", "Another media operation is already running.")
        self._emit_postprocess_status("toolbox_status_burning")
        try:
            style_library = load_ass_style_library()
            assignments = style_library.get("assignments")
            style_id = assignments.get("srtBurnStyleId") if isinstance(assignments, Mapping) else "default"
            srt_style = find_ass_style(style_library, style_id)
            result = process_burn_subtitles(
                BurnSubtitleRequest(
                    media_path=Path(str(payload.get("mediaPath"))) if payload.get("mediaPath") else None,
                    subtitle_path=Path(str(payload.get("subtitlePath") or "")),
                    green_screen=payload.get("greenScreen") is True,
                    green_screen_size=str(payload.get("greenScreenSize") or ""),
                    green_screen_include_audio=payload.get("greenScreenIncludeAudio") is True,
                    srt_style=srt_style,
                    video_encoder=str(payload.get("videoEncoder") or "auto"),
                    crf=_burn_crf_override(payload.get("crf")),
                    preset=str(payload.get("preset") or "").strip() or None,
                    audio_bitrate=str(payload.get("audioBitrate") or "").strip() or None,
                ),
                ffmpeg_path=tools.ffmpeg,
                ffprobe_path=tools.ffprobe,
                cancel_event=cancel_event,
                on_process=self._set_media_tool_process,
                on_progress=lambda details: self._emit_media_tool_progress("toolbox_status_burning", details),
            )
        except MediaToolCancelled as error:
            return _error_result("toolboxBurnSubtitlePath", "media_tool_cancelled", error)
        except (MediaToolError, OSError, ValueError) as error:
            return _error_result("toolboxBurnSubtitlePath", "media_tool_failed", error)
        finally:
            self._finish_media_tool(cancel_event)
        return {
            "ok": True,
            "sourceMediaPath": str(result.source_media_path) if result.source_media_path else "",
            "subtitlePath": str(result.subtitle_path),
            "mediaPath": str(result.media_path),
            "videoEncoder": str(getattr(result, "video_encoder", "auto") or "auto"),
            "srtStyleName": str(srt_style.get("name") or "SRT 渲染样式"),
            "warnings": list(getattr(result, "warnings", ()) or ()),
        }

    def get_burn_subtitle_settings(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        """Return the saved toolbox burn-subtitle encoding defaults."""

        return {
            "ok": True,
            "crf": effective_config_value(self.paths.env_path, "MAW_GUI_BURN_CRF").strip(),
            "preset": effective_config_value(self.paths.env_path, "MAW_GUI_BURN_PRESET").strip(),
            "audioBitrate": effective_config_value(self.paths.env_path, "MAW_GUI_BURN_AUDIO_BITRATE").strip(),
        }

    def save_burn_subtitle_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Persist the toolbox burn-subtitle encoding defaults to user-level config."""

        crf_text = str(payload.get("crf") or "").strip()
        preset = str(payload.get("preset") or "").strip()
        audio_bitrate = str(payload.get("audioBitrate") or "").strip()
        try:
            crf = int(crf_text)
        except ValueError:
            crf = MIN_BURN_CRF - 1
        if not MIN_BURN_CRF <= crf <= MAX_BURN_CRF:
            return _error_result("toolboxBurnCrf", "burn_settings_invalid", f"invalid CRF value: {crf_text}")
        if preset and preset not in X264_PRESETS:
            return _error_result("toolboxBurnPreset", "burn_settings_invalid", f"unsupported x264 preset: {preset}")
        if audio_bitrate and audio_bitrate not in AUDIO_BITRATES:
            return _error_result("toolboxBurnAudioBitrate", "burn_settings_invalid", f"unsupported audio bitrate: {audio_bitrate}")
        try:
            save_env(self.paths.env_path, {
                "MAW_GUI_BURN_CRF": crf_text,
                "MAW_GUI_BURN_PRESET": preset,
                "MAW_GUI_BURN_AUDIO_BITRATE": audio_bitrate,
            })
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("", "config_save_failed", f"{self.paths.env_path}: {error}")
        return {"ok": True, "message": "burn subtitle settings saved"}

    def get_ass_style_library(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        """Expose the shared style library to Launcher UI integrations."""

        return {"ok": True, **load_ass_style_library()}

    def run_extract_audio(self, payload: Mapping[str, object]) -> dict[str, object]:
        tools = _postprocess_ffmpeg_tools(self.paths.env_path)
        if tools.ffmpeg is None or tools.ffprobe is None:
            return _error_result("toolboxUtilityMediaPath", "ffmpeg_missing", "FFmpeg and FFprobe were not found.")
        try:
            audio_index = int(str(payload.get("audioIndex") if payload.get("audioIndex") is not None else "0"))
        except (TypeError, ValueError):
            return _error_result("toolboxAudioTrack", "audio_track_invalid", "The selected audio track is invalid.")
        cancel_event = self._begin_media_tool()
        if cancel_event is None:
            return _error_result("toolboxAudioTrack", "media_tool_busy", "Another media operation is already running.")
        self._emit_postprocess_status("toolbox_status_extracting")
        try:
            result = process_extract_audio(
                ExtractAudioRequest(
                    media_path=Path(str(payload.get("mediaPath") or "")),
                    audio_index=audio_index,
                ),
                ffmpeg_path=tools.ffmpeg,
                ffprobe_path=tools.ffprobe,
                cancel_event=cancel_event,
                on_process=self._set_media_tool_process,
                on_progress=lambda details: self._emit_media_tool_progress("toolbox_status_extracting", details),
            )
        except MediaToolCancelled as error:
            return _error_result("toolboxAudioTrack", "media_tool_cancelled", error)
        except (MediaToolError, OSError, ValueError) as error:
            return _error_result("toolboxUtilityMediaPath", "media_tool_failed", error)
        finally:
            self._finish_media_tool(cancel_event)
        return {
            "ok": True,
            "sourceMediaPath": str(result.source_media_path),
            "mediaPath": str(result.media_path),
            "audioTrack": _audio_track_payload(result.audio_track),
        }

    def cancel_media_tool(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        with self._media_tool_lock:
            if _payload and _payload.get("operationId") and _payload["operationId"] != self._media_operation_id:
                return {"ok": True, "cancelling": False}
            cancel_event = self.media_tool_cancel_event
            process = self.media_tool_process
        active = cancel_event is not None
        if cancel_event is not None:
            cancel_event.set()
        if process is not None and process.poll() is None:
            # Do not make the pywebview API call wait for taskkill/process.wait.
            # The worker also observes the event, while this daemon thread
            # interrupts a potentially blocked stdout.readline().
            threading.Thread(
                target=self._terminate_media_tool_process,
                args=(process,),
                name="maw-media-tool-cancel",
                daemon=True,
            ).start()
        return {"ok": True, "cancelling": active}

    def _begin_media_tool(self, event: Event | None = None, operation_id: str = "") -> Event | None:
        with self._media_tool_lock:
            if self.media_tool_cancel_event is not None:
                return None
            cancel_event = event if event is not None else Event()
            self.media_tool_cancel_event = cancel_event
            self._media_operation_id = operation_id
            self.media_tool_process = None
            self._last_media_tool_log_at = 0.0
            return cancel_event

    def _set_media_tool_process(self, process: subprocess.Popen[str]) -> None:
        cancel_requested = False
        with self._media_tool_lock:
            cancel_event = self.media_tool_cancel_event
            if cancel_event is not None:
                self.media_tool_process = process
                cancel_requested = cancel_event.is_set()
        if cancel_requested:
            # Cancellation can arrive between Popen() and this callback. In
            # that window cancel_media_tool has no process to terminate.
            self._terminate_media_tool_process(process)

    @staticmethod
    def _terminate_media_tool_process(process: subprocess.Popen[str]) -> None:
        if process.poll() is None:
            try:
                terminate_process_tree(process)
            except (OSError, subprocess.TimeoutExpired):
                # The worker will still observe the cancellation event and
                # convert the operation into the normal cancelled result.
                pass

    def _finish_media_tool(self, cancel_event: Event) -> None:
        with self._media_tool_lock:
            if self.media_tool_cancel_event is cancel_event:
                self.media_tool_cancel_event = None
                self._media_operation_id = ""
                self.media_tool_process = None

    def _emit_media_tool_progress(self, key: str, _details: Mapping[str, str]) -> None:
        now = time.monotonic()
        if now - self._last_postprocess_progress_at >= 0.8:
            self._last_postprocess_progress_at = now
            self._emit_postprocess_status(key)
        self._emit_media_tool_log(_details)

    def _emit_media_tool_log(self, details: Mapping[str, object]) -> None:
        now = time.monotonic()
        if now - self._last_media_tool_log_at < 0.8 and str(details.get("progress") or "") != "end":
            return
        self._last_media_tool_log_at = now
        message = _format_media_tool_progress(details)
        if message:
            self._emit({"type": "media_tool_log", "message": message})

    def _active_asr_preset_root(self, *, create_default: bool = False) -> Path:
        root, configured = _asr_preset_directory(self.paths.env_path)
        if not configured and create_default:
            root.mkdir(parents=True, exist_ok=True)
        if not root.is_dir():
            raise ValueError(f"Preset folder does not exist: {root}")
        return root.resolve(strict=True)

    def _asr_preset_migration_source(self) -> Path | None:
        root, configured = _asr_preset_directory(self.paths.env_path)
        if configured:
            return root if root.is_dir() else None
        legacy = _legacy_asr_preset_directory(self.paths.env_path)
        if legacy is not None:
            return legacy
        return root if root.is_dir() else None

    def asr_preset_library(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        try:
            root = self._active_asr_preset_root(create_default=True)
            return {"ok": True, "root": str(root), "items": list_presets(root)}
        except (OSError, UnicodeError, ValueError) as error:
            return _launcher_error("preset_failed", detail=error)

    def asr_preset_migration_preview(self, payload: Mapping[str, object]) -> dict[str, object]:
        try:
            path_text = str(payload.get("path") or "").strip()
            if path_text:
                target = _writable_existing_directory(path_text)
            else:
                target = _default_asr_preset_directory().resolve(strict=False)
                target.mkdir(parents=True, exist_ok=True)
                target = _writable_existing_directory(target)
            source = self._asr_preset_migration_source()
            if source is None:
                return {"ok": True, "root": str(target), "source": "", "files": [], "conflicts": []}
            plan = inspect_migration(source, target)
            return {"ok": True, "root": str(target), **plan}
        except (OSError, UnicodeError, ValueError) as error:
            return _launcher_error("preset_failed", detail=error)

    def set_asr_preset_root(self, payload: Mapping[str, object]) -> dict[str, object]:
        path_text = str(payload.get("path") or "").strip()
        reset_default = not path_text
        copied: list[str] = []
        unmigrated: list[str] = []
        source: Path | None = None
        target: Path | None = None
        try:
            if reset_default:
                target = _default_asr_preset_directory().resolve(strict=False)
                target.mkdir(parents=True, exist_ok=True)
                target = _writable_existing_directory(target)
            else:
                target = _writable_existing_directory(path_text)
            source = self._asr_preset_migration_source()
            if payload.get("migrate") is True and source is not None:
                plan = inspect_migration(source, target)
                if plan["conflicts"]:
                    raise FileExistsError("Preset name conflicts: " + ", ".join(plan["conflicts"]))
                result = migrate_presets(source, target, recycle_sources=False)
                copied = list(result["migrated"])
                unmigrated = list(result["sourceRemaining"])
            try:
                save_env(self.paths.env_path, {ASR_PRESET_ROOT_ENV: "" if reset_default else str(target)})
            except (OSError, UnicodeError, ValueError):
                for name in copied:
                    try:
                        send2trash(str(target / name))
                    except OSError:
                        pass
                raise
            source_remaining: list[str] = list(unmigrated)
            if payload.get("migrate") is True and source is not None and target != source:
                for name in copied:
                    try:
                        send2trash(str(source / name))
                    except OSError:
                        source_remaining.append(name)
            return {
                "ok": True,
                "root": str(target),
                "configured": True,
                "migrated": copied,
                "sourceRemaining": source_remaining,
            }
        except (OSError, UnicodeError, ValueError) as error:
            return _launcher_error("preset_failed", detail=error)

    def open_asr_preset_folder(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        try:
            root, configured = _asr_preset_directory(self.paths.env_path)
            if not configured:
                root.mkdir(parents=True, exist_ok=True)
            if not root.is_dir():
                raise ValueError(f"Preset folder does not exist: {root}")
            return _open_existing_path(root.resolve(strict=True))
        except (OSError, ValueError) as error:
            return _launcher_error("preset_failed", error=error)

    def open_asr_preset_file(self, payload: Mapping[str, object]) -> dict[str, object]:
        try:
            root = self._active_asr_preset_root()
            return _open_existing_path(preset_path(root, payload.get("name")))
        except (OSError, UnicodeError, ValueError) as error:
            return _launcher_error("preset_failed", error=error)

    def recognition_presets(self, payload: Mapping[str, object]) -> dict[str, object]:
        try:
            root = self._active_asr_preset_root(create_default=True)
            action = str(payload.get("action") or "")
            name = payload.get("name")
            if action == "create":
                safe_name = create_preset(root, name, payload.get("options"), payload.get("description", ""),
                                          binding=payload.get("binding"))
                return {"ok": True, "name": safe_name}
            if action == "preview":
                path = preset_path(root, name)
                document = read_preset_document(path)
                return {"ok": True, "name": path.stem, "options": document["options"], "binding": document["binding"]}
            if action == "load":
                path = preset_path(root, name)
                document = read_preset_document(path)
                options = document["options"]
                hotwords = str(options.get("qwenAudioHotwordsFile", "")) if options.get("qwenAudioHotwordsMode") == "file" else ""
                return {
                    "ok": True,
                    "name": path.stem,
                    "description": document["description"],
                    "binding": document["binding"],
                    "options": options,
                    "missingHotwords": bool(hotwords and not Path(hotwords).is_file()),
                }
            if action in {"save_info", "update", "bind", "copy", "delete"}:
                path = preset_path(root, name)
                if action == "delete":
                    send2trash(str(path))
                    return {"ok": True, "name": path.stem}
                document = read_preset_document(path)
                if action == "save_info":
                    safe_name = rename_preset(root, name, payload.get("newName"), payload.get("description", ""))
                    return {"ok": True, "name": safe_name}
                if action in {"bind", "update"}:
                    options = document["options"] if action == "bind" else validate_options(payload.get("options"))
                    binding = payload.get("binding", document["binding"])
                    write_preset(path, options, document["description"], binding=binding)
                    return {"ok": True, "name": path.stem}
                if action == "copy":
                    requested_name = payload.get("newName")
                    if requested_name:
                        safe_name = create_preset(root, requested_name, document["options"], document["description"], binding=document["binding"])
                    else:
                        suffix = str(payload.get("suffix") or "copy")
                        if suffix not in {"copy", "副本"}:
                            suffix = "copy"
                        base = f"{path.stem[:MAX_NAME_LENGTH - len(suffix) - 1].rstrip()} {suffix}"
                        safe_name = ""
                        counter = 1
                        while not safe_name:
                            candidate = base if counter == 1 else f"{base[:MAX_NAME_LENGTH - len(f' ({counter})')].rstrip()} ({counter})"
                            if not any(item.name.casefold() == f"{candidate}.json".casefold() for item in root.iterdir()):
                                safe_name = create_preset(root, candidate, document["options"], document["description"], binding=document["binding"])
                            else:
                                counter += 1
                    return {"ok": True, "name": safe_name}
            raise ValueError("Invalid preset action")
        except (OSError, UnicodeError, ValueError) as error:
            return _launcher_error("preset_failed", detail=error)

    def choose_file(self, payload: Mapping[str, object]) -> dict[str, object]:
        kind = str(payload.get("kind") or "media")
        lang = _gui_lang(payload)
        file_types = _localized_file_types(kind, lang)
        multiple = bool(payload.get("multiple"))
        chosen = _file_dialog(open_dialog=True, file_types=file_types, multiple=multiple)
        return _dialog_result(chosen, include_paths=multiple)

    def read_hotword_file(self, payload: Mapping[str, object]) -> dict[str, object]:
        value = str(payload.get("path") or "").strip()
        path = Path(value).expanduser()
        if not value or not path.is_file() or path.suffix.lower() != ".txt":
            return _error_result("qwenAudioHotwordsFile", "hotwords_file_missing", value)
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError) as error:
            return _error_result("qwenAudioHotwordsFile", "hotwords_file_missing", error)
        return {"ok": True, "path": str(path), "text": text}

    def read_script_preview(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Return the bounded, processed manuscript preview used by matching."""

        inline = _inline_manuscript(payload)
        field = "postprocessScriptText" if inline is not None else "postprocessScriptPath"
        try:
            path, script_text = read_match_script(_optional_path(payload.get("scriptPath") or payload.get("path")), inline)
            match_mode = str(payload.get("matchMode") or "script")
            extra_split = tuple(str(value) for value in payload.get("extraSplitPunctuation", DEFAULT_EXTRA_SPLIT_PUNCTUATION) if str(value))
            preserve = tuple(str(value) for value in payload.get("preservePunctuation", DEFAULT_PRESERVE_PUNCTUATION) if str(value))
            text = processed_script_text(
                script_text,
                match_mode=match_mode,
                extra_split_punctuation=extra_split,
                preserve_punctuation=preserve,
                clean_markdown_symbols=payload.get("cleanMarkdownSymbols", True) is not False,
            )
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result(field, "script_invalid", error)
        preview_limit = 240
        preview = text.replace("\r\n", "\n").replace("\r", "\n")[:preview_limit]
        return {"ok": True, "path": str(path) if path else "", "preview": preview, "truncated": len(text) > preview_limit}

    def open_compare_tool(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Open a maintained comparison page preloaded with local files."""
        tool = str(payload.get("tool") or "")
        lang = "en" if payload.get("lang") == "en" else "zh"
        paths: list[Path] = []
        for value in payload.get("paths") or ():
            text = str(value or "").strip()
            if text:
                candidate = Path(text).expanduser()
                if candidate not in paths:
                    paths.append(candidate)
        if not paths:
            detail = "没有可对比的文件。" if lang != "en" else "No files to compare."
            return _launcher_error("compare_failed", detail=detail)
        titles = {
            "transcript": ("MAW 转写对比", "MAW Transcript Compare"),
            "timestamp": ("MAW 时间码对比", "MAW Timestamp Compare"),
        }
        if tool not in titles:
            return _launcher_error("unknown_tool", detail=f"Unknown comparison tool: {tool}")
        try:
            if tool == "transcript":
                preload = transcript_compare_payload(paths, lang=lang)
                page = self.paths.root / "tools" / "compare.html"
            else:
                preload = timestamp_compare_payload(paths, lang=lang)
                page = self.paths.root / "tools" / "timestamp-compare.html"
            if not preload["files"]:
                detail = "没有可对比的工程文件。" if lang != "en" else "No comparable project files."
                return _launcher_error("compare_failed", detail=f"{detail}{preload['warning']}")
            open_comparison_window(self.paths.root, page=page, title=titles[tool][lang == "en"], payload=preload)
            return {"ok": True}
        except (OSError, RuntimeError, ValueError) as error:
            return _launcher_error("compare_failed", detail=error)

    def open_series_review(self, payload: dict) -> dict:
        from maw.series_window import open_review

        if not self._is_trusted_launcher_source():
            return {"ok": False, "code": "untrusted"}
        return open_review(self, payload)

    def preview_script_match(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._preview_script_match(payload, open_review=False)

    def open_script_match_review(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._preview_script_match(payload, open_review=True)

    def _preview_script_match(self, payload: Mapping[str, object], *, open_review: bool) -> dict[str, object]:
        project_path = _optional_path(payload.get("projectPath"))
        srt_path = _optional_path(payload.get("srtPath"))
        script_path = _optional_path(payload.get("scriptPath"))
        inline = _inline_manuscript(payload)
        if (script_path is None and inline is None) or (project_path is None and srt_path is None):
            return _launcher_error("missing_source", preview="", legacy_code=True)
        try:
            try:
                project = read_project(project_path) if project_path is not None else read_srt(srt_path, strict=True)
            except (PostprocessFileError, ProjectValidationFailed) as error:
                return _launcher_error("subtitle_invalid", preview="", detail=error, legacy_code=True)
            try:
                script_path, script_text = read_match_script(script_path, inline)
            except (OSError, ValueError) as error:
                return _launcher_error("script_invalid", preview="", detail=error, legacy_code=True)
            match_mode = str(payload.get("matchMode") or "script")
            extra_split = tuple(str(value) for value in payload.get("extraSplitPunctuation", DEFAULT_EXTRA_SPLIT_PUNCTUATION) if str(value))
            preserve = tuple(str(value) for value in payload.get("preservePunctuation", DEFAULT_PRESERVE_PUNCTUATION) if str(value))
            clean_markdown_symbols = payload.get("cleanMarkdownSymbols", True) is not False
            request = ScriptMatchRequest(
                project_path, srt_path, script_path, OutputMode.JSON,
                media_path=_optional_path(payload.get("mediaPath")),
                extra_split_punctuation=extra_split, preserve_punctuation=preserve, match_mode=match_mode,
                clean_markdown_symbols=clean_markdown_symbols,
                script_text=inline,
            )
            trace = ScriptMatchTrace() if open_review else None
            matched, warnings = match_script_project(project, project_path is not None, script_text, request, trace=trace)
            if trace is not None:
                source_path = project_path or srt_path
                assert source_path is not None
                review = ScriptMatchReview(
                    project, matched, trace, source_path, script_path, warnings, match_mode,
                    media=request.media_path, lang=_gui_lang({**payload, "uiLocale": payload.get("lang")}),
                )
                _open_script_match_review(self.paths.root, review)
                return {"ok": True}
            segments = get_main_track(matched)["segments"]
            preview = "\n".join(
                f"{index + 1}. {segment.get('text', '')}"
                for index, segment in enumerate(segments)
                if isinstance(segment, dict) and segment.get("text")
            )
            match_rate = next(
                (
                    int(match.group(1))
                    for warning in warnings
                    if (match := re.search(r"文稿匹配度：([0-9]+)%", warning))
                ),
                None,
            )
            original_segment_count = sum(
                1 for segment in get_main_track(project)["segments"] if isinstance(segment, dict) and segment.get("text")
            )
            matched_segment_count = sum(
                1 for segment in segments if isinstance(segment, dict) and segment.get("text")
            )
            return {
                "ok": True,
                "preview": preview,
                "matchRate": match_rate,
                "originalSegmentCount": original_segment_count,
                "matchedSegmentCount": matched_segment_count,
                "truncated": False,
            }
        except MatchCoverageError as error:
            return _launcher_error(
                "match_too_low",
                preview="",
                detail=error,
                matchRate=round(error.coverage * 100),
                minimumMatchRate=round(error.minimum_coverage * 100),
                legacy_code=True,
            )
        except SubtitleMatchError as error:
            return _launcher_error("subtitle_invalid", preview="", detail=error, legacy_code=True)
        except ValueError as error:
            return _launcher_error("match_invalid", preview="", detail=error, legacy_code=True)
        except (OSError, UnicodeError, RuntimeError) as error:
            return _launcher_error("preview_failed", preview="", detail=error, legacy_code=True)

    def choose_folder(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        chosen = _folder_dialog()
        return _dialog_result(chosen)

    def choose_save_srt(self, payload: Mapping[str, object]) -> dict[str, object]:
        current = str(payload.get("currentPath") or "").strip()
        media = str(payload.get("mediaPath") or "").strip()
        filename = Path(current or str(default_srt_path(Path(media or "output.mp3")))).name
        chosen = _file_dialog(open_dialog=False, save_filename=filename, file_types=("SRT (*.srt)",))
        return _dialog_result(chosen)

    def _is_trusted_launcher_source(self) -> bool:
        source = self._trusted_launcher_source
        if source is None:
            return False
        try:
            return bool(source())
        except Exception:
            return False

    def github_star_status(self, payload: Mapping[str, object]) -> dict[str, object]:
        return {"starred": check_maw_starred() if payload == {} and self._is_trusted_launcher_source() else None}

    def release_update_json(self, payload: Mapping[str, object]) -> dict[str, object]:
        if not isinstance(payload, Mapping) or not self._is_trusted_launcher_source():
            return {"ok": False}
        return fetch_release_json(payload.get("url"))

    def github_star(self, payload: Mapping[str, object]) -> dict[str, object]:
        starred = payload == {} and self._is_trusted_launcher_source() and star_maw()
        return {"starred": True if starred else None}

    def _get_supporter_directory(self) -> SupporterDirectory:
        with self._supporter_directory_lock:
            if self._supporter_directory is None:
                self._supporter_directory = SupporterDirectory()
            return self._supporter_directory

    def get_supporters(self, payload: Mapping[str, object] | None = None) -> dict[str, object]:
        directory = self._get_supporter_directory()
        if payload and payload.get("refresh") is True:
            directory.refresh(automatic=payload.get("automatic") is True)
        return directory.snapshot()

    def open_project_defaults(self, _payload: Mapping[str, object]) -> dict[str, object]:
        if not self._is_trusted_launcher_source() or not _project_association_registered():
            return {"ok": False}
        try:
            os.startfile("ms-settings:defaultapps?registeredAppUser=MAW.Starlight")
        except OSError:
            return {"ok": False}
        return {"ok": True}

    def open_url(self, payload: Mapping[str, object]) -> dict[str, object]:
        url = str(payload.get("url") or "").strip()
        if not url.startswith(("https://", "http://")):
            return _launcher_error("url_invalid", error="Invalid URL.")
        if payload.get("editor") is not True:
            _open_external(url)
            return {"ok": True}
        try:
            parts = urlsplit(url)
            port = parts.port
            if (not port or (parts.scheme, parts.netloc, parts.path, parts.fragment)
                    != ("http", f"127.0.0.1:{port}", "/", "")
                    or not self._is_trusted_launcher_source()
                    or not _is_editor_listener(f"http://127.0.0.1:{port}/", port)):
                return _error_result("port", "server_no_response")
            # Only attach to a running local service. Never expose the Launcher
            # API or native file privileges to a process identified by a port.
            from maw.editor_protocol import focus_desktop_editor

            if focus_desktop_editor(port):
                return {"ok": True}
            existing = self._attached_editors.get(port)
            if existing is not None and not existing.events.closed.is_set():
                existing.restore()
                existing.show()
                return {"ok": True}
            host, process = self._native_burn_host, self.server_process
            if host and port == self._native_burn_port and process and process.poll() is None:
                if not host.owns_editor(port):
                    return _error_result("port", "server_no_response", url)
                try:
                    grant = host.launch_grant()
                except PermissionError:
                    return _error_result("port", "server_stop_pending")
                url = parts._replace(fragment=f"maw-burn-host={grant}").geturl()
            import webview

            from maw.editor_webview import editor_window_localization, editor_window_title

            lang = _gui_lang(payload)
            window = webview.create_window(
                editor_window_title(lang), url=url, width=1920, height=1080,
                min_size=(760, 540), text_select=True, confirm_close=True,
                localization=editor_window_localization(lang),
            )
            if window is None:
                return {"ok": False, "code": "editor_window_failed"}
            self._attached_editors[port] = window

            def closed():
                if self._attached_editors.get(port) is window:
                    self._attached_editors.pop(port, None)

            window.events.closed += closed
        except (ValueError, OSError, RuntimeError):
            return {"ok": False, "code": "editor_window_failed"}
        return {"ok": True}

    def open_file(self, payload: Mapping[str, object]) -> dict[str, object]:
        path = Path(str(payload.get("path") or "").strip()).expanduser()
        if not path.is_file():
            return _launcher_error("file_missing", error=f"File does not exist: {path}")
        return _open_existing_path(path)

    def _mark_sample_projects(self, result: dict[str, object]) -> dict[str, object]:
        sample_root = (default_app_data_root() / "sample-projects").resolve()
        for project in result.get("entries", []):
            path = Path(str(project["path"]))
            if path.parent.parent == sample_root and path.match("maw-sample-?*/sample.mosp"):
                project["isSample"] = True
        return result

    def get_recent_projects(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        return self._mark_sample_projects(self.launcher_recent_projects.get())

    def update_recent_projects(self, payload: Mapping[str, object]) -> dict[str, object]:
        try:
            return self._mark_sample_projects(self.launcher_recent_projects.update(dict(payload)))
        except (OSError, ValueError) as error:
            return _error_result("recentProjectStatus", "recent_projects_failed", error)

    def open_containing_folder(self, payload: Mapping[str, object]) -> dict[str, object]:
        path = Path(str(payload.get("path") or "").strip()).expanduser()
        if not path.is_file():
            return _launcher_error("file_missing", error=f"File does not exist: {path}")
        return _open_existing_path(path.resolve().parent)

    def open_webview_editor(self, payload: Mapping[str, object]) -> dict[str, object]:
        if not self._webview_editor:
            return _error_result("port", "server_start_failed")
        project = _optional_path(payload.get("jsonPath"))
        media = None
        if project is None:
            if payload.get("blank") is not True:
                return _error_result("jsonPath", "server_project_required")
        else:
            project = project.expanduser()
            media = _optional_path(payload.get("mediaPath"))
            media_state = self.check_server_media({"jsonPath": str(project), "mediaPath": str(media or "")})
            if media_state.get("field") == "jsonPath":
                return media_state
            if not (media_state["ok"] or media_state.get("canEditWithoutMedia")
                    or media_state.get("status") == MediaStatus.VERIFICATION_NEEDED.value):
                detail = str(media_state.get("detail") or media_state.get("mediaPath") or "")
                return _error_result("serverMediaPath", "server_media_missing", detail)

        command = [sys.executable]
        if not getattr(sys, "frozen", False):
            # A Windows venv launcher can spawn a second, console-enabled interpreter.
            if os.name == "nt" and Path(sys.executable).name.lower() == "python.exe":
                pythonw = Path(sys.executable).with_name("pythonw.exe")
                if pythonw.is_file():
                    command[0] = str(pythonw)
            command.append(str(self.paths.root / "maw_gui.py"))
        command.append("--desktop-editor")
        if self._editor_devtools:
            command.append("--devtools")
        elif self._editor_debug:
            command.append("--debug")
        if normalize_ui_preference(payload.get("guiLang")) == "system":
            command.append("--follow-system-language")
        command.extend(["--lang", _gui_lang(payload)])
        if media is not None:
            command.extend(["--media", str(media.expanduser().resolve())])
            if payload.get("rememberMedia") is True:
                command.append("--remember-media")
        if project is not None:
            command.extend(["--", str(project.resolve())])
        else:
            command.append("--blank")

        with self._webview_editor_lock:
            process = self._webview_editor_process
            if process is not None and process.poll() is None:
                return _error_result("port", "webview_editor_already_open")
            try:
                process = subprocess.Popen(
                    command,
                    cwd=self.paths.root,
                    env=_independent_app_child_environment(),
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    # The Editor must survive the Launcher; don't register it as an owned worker.
                    creationflags=(
                        subprocess.CREATE_NEW_PROCESS_GROUP | creationflags() if os.name == "nt" else 0
                    ),
                    start_new_session=os.name != "nt",
                )
            except OSError as error:
                return _error_result("port", "server_start_failed", redact_sensitive_text(str(error)))
            self._webview_editor_process = process
            threading.Thread(
                target=self._watch_webview_editor, args=(process, str(payload.get("requestId") or "")),
                name="maw-webview-editor-watch", daemon=True,
            ).start()
        return {"ok": True}

    def _watch_webview_editor(self, process: subprocess.Popen[bytes], request_id: str) -> None:
        exit_code = process.wait()
        # A normal close also releases the Launcher's single-editor controls.
        with self._webview_editor_lock:
            if self._webview_editor_process is process:
                self._emit({"type": "webviewEditorExited", "exitCode": exit_code, "requestId": request_id})

    def start_sample_project(self, payload: Mapping[str, object]) -> dict[str, object]:
        # The URL lookup may synchronously dispatch to the GUI thread.
        if not isinstance(payload, Mapping) or not self._is_trusted_launcher_source():
            return _error_result("", "sample_project_unavailable")
        with self._server_start_lock:
            if self._editor_closing:
                return _error_result("port", "server_stop_pending")
            return self._start_sample_project_locked(payload)

    def _start_sample_project_locked(self, payload: Mapping[str, object]) -> dict[str, object]:
        process = self.server_process
        if process is not None and process.poll() is None:
            return _error_result("", "sample_project_editor_active")

        template = self.paths.root / "assets" / "sample-project"
        temporary: SampleSession | None = None
        try:
            temporary = SampleSession()
            copy_dir = temporary.directory
            shutil.copyfile(template / "sample.mosp", copy_dir / "sample.mosp")
            packaged = template / "sample.mp4"
            if packaged.is_file():
                shutil.copyfile(packaged, copy_dir / "sample.mp4")
            else:
                ffmpeg = _postprocess_ffmpeg(self.paths.env_path)
                if not ffmpeg:
                    raise FileNotFoundError("FFmpeg")
                render_sample_media(ffmpeg, copy_dir / "sample.mp4")
            temporary.ready()
            project_path = copy_dir / "sample.mosp"
            result = self._start_server(
                {"jsonPath": str(project_path), "mediaPath": str(copy_dir / "sample.mp4"),
                 "port": _port(payload), "guiLang": _launch_ui_preference(payload)},
                replace_running=False,
                sample_session=True,
            )
            if not result.get("ok"):
                return result
            self._sample_session_dir = temporary
            return {**result, "projectPath": str(project_path)}
        except (OSError, subprocess.SubprocessError) as error:
            return _error_result("", "sample_project_unavailable", error)
        finally:
            if temporary is not None and self._sample_session_dir is not temporary:
                temporary.cleanup()

    def start_workbench_blank(self, payload: Mapping[str, object]) -> dict[str, object]:
        if not isinstance(payload, Mapping) or not self._is_trusted_launcher_source():
            return _error_result("", "sample_project_unavailable")
        # Do not use the requested project path; this route is for importing captions into a clean session.
        with self._server_start_lock:
            if self._editor_closing:
                return _error_result("port", "server_stop_pending")
            return self._start_server({"allowBlank": True, "port": _port(payload),
                                       "guiLang": _launch_ui_preference(payload)}, replace_running=False)

    def start_server(self, payload: Mapping[str, object]) -> dict[str, object]:
        with self._server_start_lock:
            if self._editor_closing:
                return _error_result("port", "server_stop_pending")
            # Only an explicit, confirmed switch may replace a running project with a blank one.
            replace = payload.get("blank") is not True or payload.get("replaceOpenProject") is True
            return self._start_server(payload, replace_running=replace)

    def start_server_with_agent(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Require a native confirmation; never return the approval code to JavaScript."""
        if not isinstance(payload, Mapping) or not self._is_trusted_launcher_source():
            return {"ok": False, "agentPairingError": "unavailable"}
        if self.server_process is not None and self.server_process.poll() is None:
            return {"ok": False, "agentPairingError": "running"}
        en = _gui_lang(payload) == "en"
        title = "External AI pairing" if en else "外部 AI 配对"
        prompt = ("Start a new editor with external AI pairing enabled? Only approve agents you trust."
                  if en else "为新启动的编辑器启用外部 AI 配对？请只授权你信任的 Agent。")
        try:
            window = self.window_getter()
            confirm = window.create_confirmation_dialog
            accepted = confirm(title, prompt)
        except Exception:
            return {"ok": False, "agentPairingError": "unavailable"}
        if accepted is not True:
            return {"ok": False, "agentPairingError": "cancelled"}
        if not self._is_trusted_launcher_source():
            return {"ok": False, "agentPairingError": "unavailable"}
        approval = secrets.token_urlsafe(32)
        with self._server_start_lock:
            if self._editor_closing:
                return _error_result("port", "server_stop_pending")
            result = self._start_server(payload, replace_running=False, agent_approval=approval)
        if not result.get("ok"):
            return result
        if result.get("serverAlreadyRunning"):
            return {"ok": False, "agentPairingError": "running"}
        if not self._is_trusted_launcher_source():
            return {**result, "agentPairingError": "display_failed"}

        grouped = " ".join(approval[i:i + 4] for i in range(0, len(approval), 4))
        message = (f"Approval code (case-sensitive, omit spaces):\n{grouped}\nFor manual entry, write it down before closing."
                   if en else f"批准码（区分大小写，输入时去掉空格）：\n{grouped}\n如需手动输入，请在关闭前记录。")
        try:
            if sys.platform != "win32":
                if type(confirm(title, message)) is not bool:
                    return {**result, "agentPairingError": "display_failed"}
                return result
            question = ("OK copies the code to the clipboard. Cancel keeps pairing enabled without copying."
                        if en else "确定将批准码复制到剪贴板。取消则不复制，仍可手动输入。")
            while True:
                decision = confirm(title, f"{message}\n{question}")
                if decision is False:
                    break
                if decision is not True:
                    return {**result, "agentPairingError": "display_failed"}
                if not self._is_trusted_launcher_source():
                    return {**result, "agentPairingError": "display_failed"}
                try:
                    _copy_agent_approval_windows(window, approval)
                    break
                except Exception:
                    question = ("Copy failed. OK retries. Cancel closes without retrying."
                                if en else "复制失败。确定重试，取消关闭此窗口。")
        except Exception:
            # A native exception may include the complete dialog text.
            return {**result, "agentPairingError": "display_failed"}
        return result

    def _start_server(self, payload: Mapping[str, object], *, replace_running: bool = True, sample_session: bool = False, agent_approval: str | None = None) -> dict[str, object]:
        json_text = str(payload.get("jsonPath") or "").strip()
        if not json_text and payload.get("allowBlank") is not True:
            return _error_result("jsonPath", "server_project_required")
        port = _port(payload)
        url = f"http://127.0.0.1:{port}/"
        launch_url = f"{url}?lang={_launch_ui_preference(payload)}"

        owned_server_running = self.server_process is not None and self.server_process.poll() is None
        if agent_approval is not None and owned_server_running:
            return {"ok": False, "agentPairingError": "running"}
        if _wait_for_server(
            url,
            timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
            probe_path=EDITOR_HEALTH_PROBE_PATH,
            probe_timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
            retry=False,
        ):
            if agent_approval is not None:
                return {"ok": False, "agentPairingError": "running"}
            if not _is_editor_listener(url, port):
                return _error_result("port", "server_port_occupied", url)
            if not replace_running:
                return _error_result("", "sample_project_editor_active")
            if not json_text and payload.get("blank") is not True:
                return {"ok": True, "url": launch_url, "serverAlreadyRunning": True}
            if not owned_server_running:
                return _error_result("port", "server_media_busy", "")
        if not json_text:
            command = build_serve_command(None, None, port)
            if not replace_running or payload.get("blank") is True:
                command.append("--blank")
        else:
            json_path = Path(json_text).expanduser()
            media_text = str(payload.get("mediaPath") or "").strip()
            media_path = Path(media_text).expanduser() if media_text else None
            media_state = self.check_server_media({"jsonPath": str(json_path), "mediaPath": media_text})
            if media_state.get("field") == "jsonPath":
                return media_state
            if not (media_state["ok"] or media_state.get("canEditWithoutMedia")
                    or media_state.get("status") == MediaStatus.VERIFICATION_NEEDED.value):
                return _error_result("serverMediaPath", "server_media_missing", str(media_state.get("mediaPath") or ""))
            command = build_serve_command(json_path, media_path, port, remember_media=payload.get("rememberMedia") is True)
            if sample_session:
                command.extend(["--sample-session", "--sample-export-media", str(json_path.parent / "sample.mp4")])
        if not sample_session:
            command.append("--from-launcher")
        command.append("--no-open")
        if replace_running:
            if self._stop_owned_server() is None:
                return _error_result("port", "server_stop_pending")
        elif self.server_process is not None:
            # A normal Editor launch may have arrived during preparation.
            if self.server_process.poll() is None:
                if agent_approval is not None:
                    return {"ok": False, "agentPairingError": "running"}
                return _error_result("", "sample_project_editor_active")
            if self._stop_owned_server() is None:
                return _error_result("port", "server_stop_pending")
        # Never forward a paired child's startup output to JS or persisted diagnostics.
        self.server_log_file = tempfile.TemporaryFile(mode="w+b") if agent_approval is None else None
        try:
            environment = _independent_app_child_environment()
            if agent_approval is not None:
                environment["MAW_EDITOR_AGENT_APPROVAL"] = agent_approval
            picker = self._native_burn_picker
            if picker is not None:
                self._native_burn_host = BurnHost(picker)
                self._native_burn_port = port
                environment.update(self._native_burn_host.environment())
            launched_process = popen_process_tree(
                command,
                stdout=self.server_log_file if self.server_log_file is not None else subprocess.DEVNULL,
                stderr=subprocess.STDOUT,
                text=True,
                env=environment,
                cwd=str(self.paths.root),
                **process_group_kwargs(),
            )
            self.server_process = launched_process
            if self._native_burn_host is not None:
                process, host = launched_process, self._native_burn_host

                def close_burn_host_after_exit() -> None:
                    process.wait()
                    host.close()

                threading.Thread(target=close_burn_host_after_exit, name="maw-burn-host-watch", daemon=True).start()
        except OSError as error:
            _ = self._stop_owned_server()
            detail = f"{url} | {error}" if agent_approval is None else url
            context = self._persist_start_failure("server_start_failed", detail)
            return _error_result("port", "server_start_failed", detail, context=context)
        responding = _wait_for_server(
            url,
            timeout=SERVER_START_TIMEOUT,
            probe_path=EDITOR_HEALTH_PROBE_PATH,
            probe_timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
        )
        if agent_approval is not None and self.server_process is not launched_process:
            return _error_result("port", "server_start_failed", url)
        if not responding:
            exit_code = self.server_process.poll() if self.server_process else None
            if exit_code is not None:
                detail = redact_sensitive_text(self._read_server_log())
                detail = f"{url} | 进程退出码 {exit_code}" + (f"：{detail}" if detail else "")
                context = self._persist_start_failure("server_start_failed", detail)
                _ = self._stop_owned_server()
                return _error_result("port", "server_start_failed", detail, context=context)
            diagnostics = self._server_no_response_diagnostics(
                url,
                probe_path=EDITOR_HEALTH_PROBE_PATH,
                probe_timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
            )
            detail = f"{url} | 启动超时 {int(SERVER_START_TIMEOUT)} 秒"
            startup_log = str(diagnostics.get("startupLogTail") or "")
            detail += f"：{startup_log}" if startup_log else "：子进程未输出日志"
            context = self._persist_start_failure("server_no_response", detail)
            _ = self._stop_owned_server(close_log=False)
            self._close_server_log()
            result = _error_result("port", "server_no_response", url, context=context)
            result["diagnostics"] = diagnostics
            return result
        if agent_approval is not None and (
            self.server_process is None or self.server_process.poll() is not None
            or (self._native_burn_host is not None and not self._native_burn_host.owns_editor(port))
        ):
            self._stop_owned_server()
            return _error_result("port", "server_start_failed", url)
        if not _is_editor_listener(url, port):
            self._stop_owned_server()
            return _error_result("port", "server_port_occupied", url)
        self._close_server_log()
        return {"ok": True, "url": launch_url}

    def start_alignment_server(self, payload: Mapping[str, object]) -> dict[str, object]:
        auto_mark_silence = payload.get("autoMarkSilence") is not False
        gap_remove = normalize_gap_remove_settings(payload.get("gapRemove")) if auto_mark_silence else None
        project_path = _optional_path(payload.get("projectPath"))
        if project_path is None:
            return _error_result(
                "toolboxAlignmentProjectPath",
                "alignment_project_invalid",
                "",
            )
        project_path = project_path.expanduser()
        if not project_path.is_file():
            return _error_result("toolboxAlignmentProjectPath", "alignment_project_invalid", str(project_path))
        project_path = project_path.resolve()
        if project_path.suffix.lower() not in {".mosp", ".json"}:
            return _error_result(
                "toolboxAlignmentProjectPath",
                "alignment_project_invalid",
                str(project_path),
            )
        try:
            project = read_project(project_path)
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("toolboxAlignmentProjectPath", "alignment_project_invalid", error)

        script_path = _optional_path(payload.get("scriptPath"))
        inline = _inline_manuscript(payload)
        script_field = "toolboxAlignmentScriptText" if inline is not None else "toolboxAlignmentScriptPath"
        try:
            script_path, _inline_bytes = _validate_recording_manuscript(script_path, inline)
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result(script_field, "alignment_script_missing", error)

        media_path = _optional_path(payload.get("mediaPath"))
        if payload.get("mediaPathAuto") is True and requires_source_confirmation(project):
            media_path = None
        if media_path is not None:
            media_path = media_path.expanduser()
            if not media_path.is_file() or media_path.suffix.lower() not in MEDIA_EXTS:
                return _error_result("toolboxUtilityMediaPath", "alignment_media_invalid", str(media_path))
            media_path = media_path.resolve()

        existing_process = self.alignment_process
        if existing_process is not None and existing_process.poll() is None:
            same_inputs = (
                self.alignment_project_path == project_path
                and self.alignment_script_path == script_path
                and self.alignment_media_path == media_path
                and self.alignment_gap_remove == gap_remove
                and self.alignment_server_port is not None
            )
            if same_inputs:
                url = f"http://127.0.0.1:{self.alignment_server_port}/"
                if _wait_for_server(url, timeout=0.25):
                    return {
                        "ok": True,
                        "url": f"{url}?lang={_launch_ui_preference(payload)}",
                        "serverAlreadyRunning": True,
                        "projectPath": str(project_path),
                        "scriptPath": str(script_path),
                        "mediaPath": str(media_path or ""),
                        "gapRemove": gap_remove,
                    }
            _ = self._stop_owned_alignment_server()
        elif existing_process is not None:
            _ = self._stop_owned_alignment_server()

        try:
            port = _free_local_port()
        except OSError as error:
            return _error_result("", "alignment_server_start_failed", error)
        url = f"http://127.0.0.1:{port}/"
        launch_url = f"{url}?lang={_launch_ui_preference(payload)}"
        environment = _alignment_server_child_environment()
        temporary = None
        if inline is not None:
            from maw.script_timestamp_alignment import INLINE_MANUSCRIPT_PATH_ENV
            try:
                temporary, script_path = _stage_inline_manuscript(inline)
            except (OSError, UnicodeError, ValueError) as error:
                return _error_result(script_field, "alignment_script_missing", error)
            environment[INLINE_MANUSCRIPT_PATH_ENV] = str(script_path)
        assert script_path is not None
        command = build_alignment_serve_command(
            project_path,
            script_path,
            media_path,
            port,
            gap_remove=gap_remove,
            auto_mark_silence=auto_mark_silence,
        )
        command.append("--no-open")
        self.alignment_log_file = tempfile.TemporaryFile(mode="w+b")
        try:
            self.alignment_process = popen_process_tree(
                command,
                stdout=self.alignment_log_file,
                stderr=subprocess.STDOUT,
                text=True,
                env=environment,
                cwd=str(self.paths.root),
                **process_group_kwargs(),
            )
            self.alignment_server_port = port
            self.alignment_project_path = project_path
            self.alignment_script_path = script_path
            self.alignment_manuscript = temporary
            self.alignment_media_path = media_path
            self.alignment_gap_remove = gap_remove
        except OSError as error:
            self._close_alignment_log()
            self.alignment_process = None
            self.alignment_server_port = None
            self.alignment_project_path = None
            self.alignment_script_path = None
            if temporary is not None:
                temporary.cleanup()
            self.alignment_manuscript = None
            self.alignment_media_path = None
            self.alignment_gap_remove = None
            detail = f"{url} | {error}"
            context = self._persist_start_failure("alignment_server_start_failed", detail)
            return _error_result("", "alignment_server_start_failed", detail, context=context)

        if not _wait_for_server(url, timeout=SERVER_START_TIMEOUT):
            exit_code = self.alignment_process.poll() if self.alignment_process else None
            if exit_code is not None:
                detail = redact_sensitive_text(self._read_alignment_log())
                detail = f"{url} | process exited with code {exit_code}" + (f": {detail}" if detail else "")
                context = self._persist_start_failure("alignment_server_start_failed", detail)
                _ = self._stop_owned_alignment_server()
                return _error_result("", "alignment_server_start_failed", detail, context=context)
            _ = self._stop_owned_alignment_server(close_log=False)
            child_log = redact_sensitive_text(self._read_alignment_log())
            self._close_alignment_log()
            detail = f"{url} | 启动超时 {int(SERVER_START_TIMEOUT)} 秒"
            detail += f"：{child_log}" if child_log else "：子进程未输出日志"
            context = self._persist_start_failure("alignment_server_no_response", detail)
            return _error_result("", "alignment_server_no_response", detail, context=context)
        self._close_alignment_log()
        return {
            "ok": True,
            "url": launch_url,
            "port": port,
            "projectPath": str(project_path),
            "scriptPath": str(script_path),
            "mediaPath": str(media_path or ""),
            "gapRemove": gap_remove,
        }

    def get_server_status(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Report a responding MAW server on the currently selected localhost port."""
        port = _port(payload)
        url = f"http://127.0.0.1:{port}/"
        if not _wait_for_server(
            url,
            timeout=0.25,
            probe_path=EDITOR_HEALTH_PROBE_PATH,
            probe_timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
        ):
            return {"ok": True, "running": False, "url": url}
        pid = _maw_server_process_id(port)
        status = _server_startup_status(url)
        return {
            "ok": True, "running": bool(status) or pid is not None, "url": url, "pid": pid,
            "startupStatus": status,
        }

    def recent_projects(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        """Expose the editor's persisted recent projects for the Launcher card.

        Read-only view of ``server-editor-settings.json``; a missing or malformed file simply
        yields an empty list so the card stays hidden.
        """
        projects = load_recent_projects()
        sample_root = (default_app_data_root() / "sample-projects").resolve()
        for project in projects:
            path = Path(str(project["path"]))
            if path.parent.parent == sample_root and path.match("maw-sample-?*/sample.mosp"):
                project["isSample"] = True
        return {"ok": True, "projects": projects, "workbenchHistoryEnabled": workbench_history_enabled()}

    def check_server_media(self, payload: Mapping[str, object]) -> dict[str, object]:
        json_text = str(payload.get("jsonPath") or "").strip()
        no_media = {"hasMedia": False, "mediaPath": "", "mediaExists": False}
        if not json_text:
            return {**no_media, **_error_result("jsonPath", "server_project_required")}
        json_path = Path(json_text).expanduser()
        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, NotADirectoryError):
            return {**no_media, **_error_result("jsonPath", "json_not_found", str(json_path))}
        except (OSError, ValueError) as error:
            return {**no_media, **_error_result("jsonPath", "server_project_unreadable", error)}
        if not isinstance(data, dict):
            return {**no_media, **_error_result("jsonPath", "server_project_unreadable", "Project file must contain a JSON object.")}
        explicit_media = str(payload.get("mediaPath") or "").strip()
        resolution = resolve_project_media(json_path, data, explicit_media or None, preflight=True)
        # A missing source can be left offline. Never accept a rejected manual choice,
        # a conflicting same-name candidate or an unreadable project as subtitle-only.
        offline = not explicit_media and resolution.status == MediaStatus.MISSING
        if offline:
            try:
                imported = prepare_project(data)
                if imported.validation.project is None:
                    raise ProjectValidationFailed(imported.validation.errors)
            except (TypeError, ValueError) as error:
                return {**no_media, **_error_result("jsonPath", "server_project_unreadable", error)}
        resolved = resolution.resolved_path
        requested = resolution.requested_path
        return {
            "ok": resolution.loadable,
            "canEditWithoutMedia": offline,
            "status": resolution.status.value,
            "hasMedia": bool(requested or resolved or resolution.candidates),
            "mediaPath": str(resolved or requested or ""),
            "mediaExists": resolved is not None,
            "candidates": [str(path) for path in resolution.candidates],
            "detail": resolution.message,
        }

    def _stop_owned_server(self, *, close_log: bool = True) -> bool | None:
        """Stop an owned editor, or return None while native cleanup may still be running."""
        with self._stop_server_lock:
            process, host, port = self.server_process, self._native_burn_host, self._native_burn_port
            stopped = process is not None and process.poll() is None
            if stopped and port in self._attached_editors:
                return None
            stopped_gracefully = False
            if stopped and host is not None:
                may_be_saving = host.stop_issuing_grants()
                acknowledged = port is not None and host.request_editor_shutdown(port)
                if acknowledged or may_be_saving:
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        # Receipt (or a lost ACK) cannot confirm save cleanup.
                        if may_be_saving:
                            return None
                    else:
                        stopped_gracefully = True
            self.server_process = None
            self._native_burn_host = None
            self._native_burn_port = None
            try:
                if stopped and not stopped_gracefully:
                    terminate_process_tree(process)
                return stopped
            finally:
                if process is not None:
                    release_process_tree(process)
                if host is not None:
                    host.close()
                if close_log:
                    self._close_server_log()
                temporary, self._sample_session_dir = self._sample_session_dir, None
                if temporary is not None:
                    temporary.cleanup()

    def _read_server_log(self) -> str:
        log_file = self.server_log_file
        if log_file is None:
            return ""
        try:
            log_file.flush()
            log_file.seek(0)
            return log_file.read().decode("utf-8", errors="replace").strip()
        except (OSError, ValueError):
            return ""

    def _server_no_response_diagnostics(
        self,
        url: str,
        *,
        probe_path: str = EDITOR_HEALTH_PROBE_PATH,
        probe_timeout: float = EDITOR_HEALTH_PROBE_TIMEOUT,
    ) -> dict[str, object]:
        """Collect bounded diagnostics while the still-running child is observable."""
        diagnostics: dict[str, object] = {"processState": "running"}
        process = self.server_process
        pid = getattr(process, "pid", None)
        if isinstance(pid, int) and pid > 0:
            diagnostics["pid"] = pid

        _ready, probe_detail = _probe_server(url, probe_path=probe_path, probe_timeout=probe_timeout)
        if probe_detail:
            diagnostics["lastProbe"] = probe_detail

        log_tail = _diagnostic_tail(self._read_server_log())
        if log_tail:
            diagnostics["startupLogTail"] = log_tail
        return diagnostics

    def _close_server_log(self) -> None:
        log_file = self.server_log_file
        self.server_log_file = None
        if log_file is not None:
            try:
                log_file.close()
            except OSError:
                pass

    def _stop_owned_alignment_server(self, *, close_log: bool = True) -> bool:
        process = self.alignment_process
        self.alignment_process = None
        self.alignment_server_port = None
        self.alignment_project_path = None
        self.alignment_script_path = None
        manuscript = self.alignment_manuscript
        self.alignment_manuscript = None
        self.alignment_media_path = None
        self.alignment_gap_remove = None
        stopped = False
        try:
            if process and process.poll() is None:
                terminate_process_tree(process)
                stopped = True
            return stopped
        finally:
            if process is not None:
                release_process_tree(process)
            if manuscript is not None:
                manuscript.cleanup()
            if close_log:
                self._close_alignment_log()

    def _persist_start_failure(self, code: str, detail: str) -> dict[str, str]:
        context = error_context()
        if self._log_sink is not None:
            self._log_sink.append({"type": "error", "code": code, "detail": detail, "errorContext": context})
        return context

    def _read_alignment_log(self) -> str:
        log_file = self.alignment_log_file
        if log_file is None:
            return ""
        try:
            log_file.flush()
            log_file.seek(0)
            return log_file.read().decode("utf-8", errors="replace").strip()
        except (OSError, ValueError):
            return ""

    def _close_alignment_log(self) -> None:
        log_file = self.alignment_log_file
        self.alignment_log_file = None
        if log_file is not None:
            try:
                log_file.close()
            except OSError:
                pass

    def stop_server(self, payload: Mapping[str, object] | None = None) -> dict[str, object]:
        # A new editor on the same port must not be mistaken for an external
        # server between checking ownership and completing the external stop.
        with self._server_start_lock:
            return self._stop_server_locked(payload)

    def _stop_server_locked(self, payload: Mapping[str, object] | None) -> dict[str, object]:
        if _port(payload or {}) in self._attached_editors:
            return _error_result("port", "webview_editor_already_open")
        stopped = self._stop_owned_server()
        if stopped is None:
            return _error_result("port", "server_stop_pending")
        if stopped:
            return {"ok": True, "stopped": True}
        port = _port(payload or {})
        url = f"http://127.0.0.1:{port}/"
        if not _wait_for_server(
            url,
            timeout=0.25,
            probe_path=EDITOR_HEALTH_PROBE_PATH,
            probe_timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
        ):
            return {"ok": True, "stopped": False}
        if _stop_external_maw_server(port):
            return {"ok": True, "stopped": True}
        if _maw_server_process_id(port) is None:
            return _error_result("port", "server_stop_not_maw", url)
        return _error_result("port", "server_stop_failed", url)

    def stop_alignment_server(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        if self._stop_owned_alignment_server():
            return {"ok": True, "stopped": True}
        return {"ok": True, "stopped": False}

    def _asr_start_conflict(self, *, check_prepare: bool = True) -> dict[str, object] | None:
        """Caller must recheck under _asr_start_lock before publishing a worker.

        Model requests resolve duplicate prepares themselves using their exact key.
        Cancellation and status reads never wait for a preflight or a download.
        """
        worker, batch = self.worker, self.batch_worker
        if worker and worker.is_alive():
            return _launcher_error("transcription_busy", error="Transcription is already running.")
        if batch and batch.is_alive():
            return _launcher_error("batch_busy", error="A batch transcription is already running.")
        runtime = self.local_runtime_worker
        if runtime and runtime.is_alive():
            return _error_result("model", "local_runtime_install_failed", "本地运行环境正在安装中。")
        if check_prepare:
            local, alignment = self.local_prepare_worker, self.alignment_prepare_worker
            if local and local.is_alive():
                return _error_result("model", "local_prepare_running")
            if alignment and alignment.is_alive():
                return _error_result("alignmentModel", "alignment_prepare_running")
        return None

    def _claim_background(self, kind: str, *, task_id: str | None = None, media=(), confirmed=False) -> TaskRun | None:
        if self._task_ledger is None:
            return None
        return self._task_ledger.claim(kind, resume_id=task_id, media=media, confirmed=confirmed is True)

    def _background_error(self, error: Exception) -> dict[str, object]:
        if isinstance(error, TaskReviewBilling):
            return _error_result("", "background_billing_unknown", "Check the previous cloud request before starting a new task.")
        code = "background_task_busy" if isinstance(error, TaskBusy) else "background_task_unavailable"
        return _error_result("", code, "Another background task is active." if isinstance(error, TaskBusy)
                             else "Task storage is unavailable or the selected step cannot safely resume.")

    def _background_exit(self, task, stage, *, cancelled: bool) -> None:
        """Release the originating controls even if the journal is inaccessible."""
        status = "cancelled" if cancelled else "failed"
        code = "transcription_cancelled" if cancelled else "background_task_unavailable"
        event = {"type": "error", "code": code, "taskId": task.id, "taskKind": task.kind}
        if stage is not None:  # The resume action uses the single-task controls for all kinds.
            if task.kind == "recording":
                job = self._recording_preparation
                if job is not None and job.cancel is task.cancel:
                    with job.lock:
                        job.status.update(status="cancelled" if cancelled else "error",
                                          message="ASR 准备已取消。" if cancelled else "无法访问该后台任务。")
                return
            if task.kind == "batch":
                event.update(type="batch_done", status=status, outcomes=[])
            downloads = {
                "model": ("localPrepareCancelled", "local_prepare_failed"),
                "alignment-model": ("alignmentPrepareCancelled", "alignment_prepare_failed"),
                "runtime": ("localRuntimeCancelled", "local_runtime_install_failed"),
                "ocr-runtime": ("ocrRuntimeCancelled", "ocr_runtime_install_failed"),
            }
            if task.kind in downloads:
                stopped, failed = downloads[task.kind]
                if cancelled:
                    event["type"] = stopped
                    event.pop("code")
                else:
                    event["code"] = failed
        self.pump.enqueue(event)

    def _background_worker(self, task, target, args, stage):
        token = TASK.set(task)
        lease_token = SUBPROCESS_LEASE.set(task.lease)
        try:
            if stage is not None:
                task.update(stage)
            if task.cancel.is_set():
                task.finish_if_active("cancelled")
                self._background_exit(task, stage, cancelled=True)
                return
            outcome = target(*args)
            if task.cancel.is_set():
                task.finish_if_active("cancelled")
            else:
                # Worker methods that handle errors locally record completion
                # from their existing terminal events. No event is not success.
                task.finish_if_active("failed")
            return outcome
        except Exception:  # noqa: BLE001 - never expose ledger paths or credentials
            try:
                task.finish_if_active("cancelled" if task.cancel.is_set() else "failed")
            except (OSError, ValueError, sqlite3.Error, TaskUnavailable):
                pass
            self._background_exit(task, stage, cancelled=False)
        finally:
            SUBPROCESS_LEASE.reset(lease_token)
            TASK.reset(token)
            task.close()
            self.pump.flush()

    def _start_background(self, task, slot: str, cancel_slot: str, target, args: tuple, *, stage: str,
                          name: str | None = None, delivery=None, register=None) -> dict[str, str]:
        cancel = task.cancel if task is not None else Event()
        setattr(self, cancel_slot, cancel)
        try:
            if register:
                register(cancel)
            self.pump.start()
            run, arguments = target, (*args, cancel)
            if task is not None:
                run, arguments = self._background_worker, (task, target, arguments, stage)
            if delivery is not None:
                def deliver(*worker_args):
                    result = None
                    try:
                        if task is not None or not cancel.is_set():
                            result = run(*worker_args)
                    finally:
                        # Also complete when admission was cancelled before target ran.
                        delivery.set_result(result)

                worker = threading.Thread(target=deliver, args=arguments, daemon=True, name=name)
            else:
                worker = threading.Thread(target=run, args=arguments, daemon=True, name=name)
            setattr(self, slot, worker)
            worker.start()
        except BaseException:
            if task is not None:
                try:
                    task.finish_if_active("failed")
                finally:
                    task.close()
            raise
        return {"taskId": task.id} if task is not None else {}

    def _cancel_background(self, payload, kind: str | None, legacy) -> dict[str, object]:
        if self._task_ledger is None:
            if legacy is not None:
                legacy.set()
            return {"ok": True, "cancelling": legacy is not None}
        task_id = payload.get("taskId") if isinstance(payload, Mapping) else None
        if not self._is_trusted_launcher_source() or not isinstance(task_id, str):
            return {"ok": False, "code": "background_task_unavailable"}
        try:
            cancelled = self._task_ledger.cancel(task_id, kind=kind)
            if not cancelled and kind is None and self._term_ledger:
                cancelled = self._term_ledger.cancel(task_id, kind="ocr-terms")
            return {"ok": cancelled, "cancelling": cancelled}
        except Exception:
            return {"ok": False, "code": "background_task_unavailable"}

    def get_background_tasks(self, _payload=None) -> dict[str, object]:
        if self._task_ledger is None:
            return {"ok": True, "tasks": []}
        if not self._is_trusted_launcher_source():
            return {"ok": False}
        try:
            tasks = self._task_ledger.recent()
            if self._term_ledger:
                tasks.extend(self._term_ledger.recent())
                tasks.sort(key=lambda item: item["updatedAt"], reverse=True)
            return {"ok": True, "tasks": tasks}
        except (OSError, ValueError, sqlite3.Error) as error:
            return self._background_error(error)

    def cancel_background_task(self, payload=None) -> dict[str, object]:
        if self._task_ledger is None or not isinstance(payload, Mapping) or set(payload) != {"taskId"}:
            return {"ok": False}
        return self._cancel_background(payload, None, None)

    def start_recording_review(self, payload: Mapping[str, object]) -> dict[str, object]:
        from maw.recording_preparation import RecordingPreparation
        from maw.script_timestamp_alignment import read_script_lines
        if conflict := self._asr_start_conflict():
            return conflict
        temporary = None
        try:
            script, inline = _validate_recording_manuscript(
                _optional_path(payload.get("scriptPath")), _inline_manuscript(payload),
            )
            if inline is not None:
                temporary, script = _stage_inline_manuscript(_inline_manuscript(payload) or "")
            assert script is not None
            read_script_lines(script)
            config = payload.get("transcription")
            if not isinstance(config, Mapping):
                raise ValueError("缺少所选 ASR 配置。")
            request = _request_from_payload({**dict(config), "testRun": False,
                                            "autoPostprocess": None}, self.paths.env_path)
            ffmpeg_error = _frozen_ffmpeg_preflight(self.paths.env_path)
            if ffmpeg_error:
                return ffmpeg_error
            job = RecordingPreparation(request, script)
            with self._asr_start_lock:
                if conflict := self._asr_start_conflict():
                    return conflict
                try:
                    task = self._claim_background("recording", media=(request.media_path,) if may_bill(request) else (),
                                                  confirmed=payload.get("confirmNewRecognition"))
                except (TaskBusy, TaskReviewBilling, OSError, ValueError, sqlite3.Error) as error:
                    return self._background_error(error)
                # Keep the winning worker's manuscript alive. A concurrent preflight
                # may only clean up the temporary file it staged itself.
                previous = getattr(self, "_recording_manuscript", None)
                prior_job = self._recording_preparation
                try:
                    if task is not None:
                        job.cancel = task.cancel
                        job.thread = threading.Thread(target=self._background_worker,
                                                      args=(task, job._run, (), "admitted"), daemon=True)
                        job.status.update(taskId=task.id)
                    self._recording_preparation = job
                    job.thread.start()
                except BaseException:
                    self._recording_preparation = prior_job
                    if task is not None:
                        try:
                            task.finish_if_active("failed")
                        finally:
                            task.close()
                    raise
                self.worker = job.thread
                self._recording_manuscript = temporary
                temporary = previous
        except (OSError, ValueError, PreflightError) as error:
            return _launcher_error("recording_failed", error=error)
        finally:
            if temporary is not None:
                temporary.cleanup()
        return {"ok": True, **job.snapshot()}

    def recording_review_status(self, payload: Mapping[str, object] | None = None) -> dict[str, object]:
        job = self._recording_preparation
        status = job.snapshot() if job else {"status": "idle"}
        if payload is not None and (not isinstance(payload, Mapping)
                                    or payload.get("taskId") != status.get("taskId")):
            return {"ok": False, "code": "background_task_unavailable"}
        return {"ok": True, **status}

    def cancel_recording_review(self, payload=None) -> dict[str, object]:
        job = self._recording_preparation
        return self._cancel_background(payload, "recording", job.cancel if job else None)

    def start_transcription(self, payload: Mapping[str, object]) -> dict[str, object]:
        return self._start_transcription(payload)

    def _start_transcription(self, payload, *, delivery=None, register=None):
        if conflict := self._asr_start_conflict():
            return conflict
        if error := self._review_preflight(payload.get("autoPostprocess")):
            return error
        try:
            payload = _linked_hotwords(payload)
            request = _request_from_payload(payload, self.paths.env_path)
            multi = _recognition_plan(payload, request, self.paths.env_path)
        except PreflightError as error:
            return error.as_result()
        ffmpeg_error = _frozen_ffmpeg_preflight(self.paths.env_path)
        if ffmpeg_error is not None:
            return ffmpeg_error
        selected_output = unique_output_path(request.srt_path, request.media_path)
        output_renamed = selected_output != request.srt_path
        if output_renamed:
            request = replace(request, srt_path=selected_output)
        with self._asr_start_lock:
            if conflict := self._asr_start_conflict():
                return conflict
            try:
                task = self._claim_background("transcription", media=(request.media_path,) if multi or may_bill(request) else (),
                                              confirmed=payload.get("confirmNewRecognition"))
            except (TaskBusy, TaskReviewBilling, OSError, ValueError, sqlite3.Error) as error:
                return self._background_error(error)
            self.result = None
            self._managed_result = None
            self.alignment_retry_request = None
            self.postprocess_retry_context = None
            self.postprocess_workspace_directory = None
            self._workspace_identity = None
            self.postprocess_translation_srt_path = None
            self.postprocess_media_path = None
            self._last_postprocess_progress_at = 0.0
            worker = partial(self._worker_main, multi=multi) if multi else self._worker_main
            task_info = self._start_background(
                task, "worker", "cancel_event", worker, (request,), stage="admitted",
                **({"delivery": delivery, "register": register} if delivery is not None else {}),
            )
            srt_name = (request.output_names or {}).get("srtPath", artifact_stem(request.srt_path) + ".srt")
            predicted = (result_directory(request.srt_path, task.id) / srt_name
                         if task is not None else request.srt_path)
        raw = None
        if request.debug_raw:
            if task is not None:
                raw = predicted.parent / raw_filename(request.srt_path, local=request.provider == "local")
            elif request.provider == "local":
                raw = local_debug_manifest_path(request.srt_path, media_path=request.media_path, explicit_output=True)
            else:
                raw = raw_response_path(request.srt_path, request.media_path)
        return {
            "ok": True,
            **task_info,
            "outputPath": str(predicted),
            "outputRenamed": output_renamed,
            "rawPath": str(raw or ""),
        }

    def start_batch_transcription(self, payload: Mapping[str, object]) -> dict[str, object]:
        if conflict := self._asr_start_conflict():
            return conflict
        raw_items = payload.get("items")
        if not isinstance(raw_items, Sequence) or isinstance(raw_items, (str, bytes)) or not raw_items:
            return _launcher_error("batch_items_required", field="items", error="Batch items are required.")
        shared = payload.get("settings")
        settings = dict(shared) if isinstance(shared, Mapping) else {key: value for key, value in payload.items() if key != "items"}
        if error := self._review_preflight(settings.get("autoPostprocess")):
            return error
        try:
            settings = _linked_hotwords(settings)
        except PreflightError as error:
            return error.as_result()
        items: list[BatchItem] = []
        reserved: set[Path] = set()
        for index, raw_item in enumerate(raw_items):
            item_id = str(raw_item.get("id") or index) if isinstance(raw_item, Mapping) else str(index)
            try:
                if not isinstance(raw_item, Mapping):
                    raise PreflightError("items", "batch_item_invalid", f"Batch item {index + 1} is invalid.")
                item_payload = {
                    **settings,
                    "mediaPath": raw_item.get("mediaPath"),
                    "srtPath": raw_item.get("srtPath") or raw_item.get("outputPath"),
                }
                merged = dict(item_payload)
                # Track metadata belongs to each item, never the single-file form.
                merged["audioTrackCount"] = raw_item.get("audioTrackCount")
                media_text = str(merged.get("mediaPath") or "").strip()
                raw_audio_track = merged.get("audioTrack")
                if media_text and (raw_audio_track is None or not str(raw_audio_track).strip()):
                    raw_default = merged.get("defaultAudioTrack")
                    explicit_default = (
                        None
                        if raw_default is None or not str(raw_default).strip()
                        else _payload_audio_track(merged, field="defaultAudioTrack")
                    )
                    if raw_default is not None and str(raw_default).strip() and explicit_default is None:
                        raise PreflightError(
                            "defaultAudioTrack",
                            "audio_track_invalid",
                            "默认音频轨道必须是非负整数。",
                        )
                    default_audio_track = explicit_default
                    if default_audio_track is None:
                        # Reuse the original default-track preflight probe for the hint.
                        tracks = probe_audio_tracks(
                            Path(media_text).expanduser().resolve(),
                            ffprobe_path=_postprocess_ffmpeg_tools(self.paths.env_path).ffprobe,
                        )
                        default_audio_track = next((track["audio_index"] for track in tracks or [] if track.get("default")), 0)
                        merged["audioTrackCount"] = len(tracks) if tracks is not None else None
                    merged["audioTrack"] = default_audio_track
                    merged["defaultAudioTrack"] = default_audio_track
                if media_text and not str(merged.get("srtPath") or "").strip():
                    merged["srtPath"] = str(
                        default_srt_path(
                            Path(media_text),
                            provider=str(merged.get("providerId") or "qwen"),
                            model=str(merged.get("modelId") or DEFAULT_MODEL_ID),
                        )
                    )
                raw_plan = merged.get("autoPostprocess")
                if isinstance(raw_plan, Mapping):
                    merged["autoPostprocess"] = _batch_postprocess_plan(raw_plan)
                request = _request_from_payload(merged, self.paths.env_path, batch=True)
                selected = _batch_unique_output_path(request.srt_path, reserved, request.media_path)
                items.append(BatchItem(str(raw_item.get("id") or index), replace(request, srt_path=selected)))
                reserved.update(batch_artifact_paths(selected, request.media_path))
            except PreflightError as error:
                items.append(BatchItem(item_id, None, error.message, error.code))
            except (OSError, ValueError) as error:
                items.append(BatchItem(item_id, None, str(error), "batch_item_invalid"))
        manifest_text = str(payload.get("manifestPath") or "").strip()
        first_request = next((item.request for item in items if item.request is not None), None)
        if first_request is None:
            details = "; ".join(
                f"{item.item_id}: {item.preflight_error}"
                for item in items
                if item.preflight_error
            )
            shared_code = items[0].preflight_code
            if shared_code == "audio_tracks_missing" and all(
                item.preflight_code == shared_code for item in items
            ):
                return _error_result("items", shared_code, details)
            if shared_code in {"api_key_missing", "api_key_invalid_format"} and all(
                item.preflight_code == shared_code for item in items
            ):
                return _error_result("apiKey", shared_code, details)
            return _launcher_error(
                "batch_items_invalid",
                field="items",
                error="No valid batch items were provided.",
                detail=details,
            )
        ffmpeg_error = _frozen_ffmpeg_preflight(self.paths.env_path)
        if ffmpeg_error is not None:
            return ffmpeg_error
        if manifest_text:
            manifest_path = Path(manifest_text).expanduser()
        else:
            # 批量清单属于「其余文件」：默认落在媒体对应的 _maw 根目录。
            manifest_root = maw_root(first_request.media_path)
            manifest_root.mkdir(parents=True, exist_ok=True)
            manifest_path = _unique_batch_manifest_path(manifest_root)
        with self._asr_start_lock:
            if conflict := self._asr_start_conflict():
                return conflict
            try:
                if self._task_ledger is not None and os.path.lexists(manifest_path):
                    return _error_result("", "background_output_exists", "The batch manifest already exists.")
                task = self._claim_background("batch", media=tuple(item.request.media_path for item in items
                                              if item.request is not None and may_bill(item.request)),
                                              confirmed=payload.get("confirmNewRecognition"))
            except (TaskBusy, TaskReviewBilling, OSError, ValueError, sqlite3.Error) as error:
                return self._background_error(error)
            info = self._start_background(task, "batch_worker", "batch_cancel_event", self._batch_main,
                                          (tuple(items), settings, manifest_path.resolve()), stage="items")
            return {"ok": True, **info, "itemCount": len(items), **({"manifestPath": str(manifest_path)} if task is None else {})}

    def cancel_batch_transcription(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        return self._cancel_background(_payload, "batch", self.batch_cancel_event)

    def _batch_main(self, items: Sequence[BatchItem], settings: Mapping[str, object], manifest_path: Path, cancel_event: Event) -> None:
        try:
            run_batch(
                items,
                settings=settings,
                manifest_path=manifest_path,
                cancel_event=cancel_event,
                on_event=self._emit,
                stage_for_line=_transcription_stage,
                transcribe=self._transcribe_with_background_thumbnails,
                align=self._align_transcription_result,
                **({"postprocess": self._run_reviewed_batch_item} if any(
                    item.request and (item.request.postprocess_plan or {}).get("manualReview") for item in items
                ) else {}),
                env_path=self.paths.env_path,
                ffmpeg_path=_postprocess_ffmpeg(self.paths.env_path),
                ocr_runtime_root=self._ocr_runtime_status().path,
                **({"task": TASK.get()} if TASK.get() is not None else {}),
            )
        # The background GUI boundary must unlock the batch controls after any failure.
        except Exception as error:  # noqa: BLE001
            self._emit(
                {
                    "type": "batch_done",
                    "status": "failed",
                    "error": str(error),
                    "outcomes": [],
                    "total": len(items),
                    "manifestPath": str(manifest_path),
                }
            )
        finally:
            if self.batch_worker is threading.current_thread():
                self.batch_worker = None
            self.pump.flush()

    def generate_waveform_project(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Create a media-only project containing embedded waveform caches."""
        media_text = str(payload.get("mediaPath") or "").strip()
        media_path = Path(media_text).expanduser().resolve() if media_text else None
        if media_path is None or media_path.suffix.lower() not in MEDIA_EXTS or not media_path.is_file():
            return _error_result("mediaPath", "media_not_found", media_text)
        audio_track = _payload_audio_track(payload, field="audioTrack")
        if audio_track is None:
            return _error_result(
                "audioTrack",
                "audio_track_invalid",
                "音频轨道必须是非负整数。",
            )
        default_audio_track = _payload_audio_track(payload, field="defaultAudioTrack")
        if default_audio_track is None:
            return _error_result(
                "defaultAudioTrack",
                "audio_track_invalid",
                "默认音频轨道必须是非负整数。",
            )

        output_seed = unique_output_path(media_path.with_suffix(".waveform.srt"))
        project_path = output_seed.with_suffix(".mosp")
        original_media = media_path
        try:
            ffmpeg_tools = _postprocess_ffmpeg_tools(self.paths.env_path)
            ffmpeg_path = ffmpeg_tools.ffmpeg
            media_path = project_mp3_m4a(media_path, project_path.parent, ffmpeg_path=ffmpeg_path)
            project = make_project([], project_fields={"media": str(media_path)})
            cached = embed_media_caches(
                project,
                media_path,
                source_media_path=media_path,
                generate_spectral=bool(payload.get("generateSpectral")),
                generate_thumbnails=bool(payload.get("generateThumbnails")),
                ffmpeg_bin=str(ffmpeg_path) if ffmpeg_path is not None else None,
                audio_track=audio_track,
                default_audio_track=default_audio_track,
            )
            normalized = normalize_project(cached.project)
            waveform = normalized.get("waveform")
            if not is_waveform_payload(waveform) or int(waveform["peak_count"]) <= 0:
                detail = str(
                    cached.waveform_error
                    or "FFmpeg did not return any decodable audio samples."
                )
                return _error_result("mediaPath", "waveform_unavailable", detail)
            write_mosp(
                project_path,
                normalized,
                media_path=media_path,
                ffprobe_path=ffmpeg_tools.ffprobe,
                selected_audio_track=audio_track,
            )
        except (OSError, TypeError, ValueError) as error:
            return _error_result("mediaPath", "waveform_generation_failed", error)

        warnings: list[str] = []
        if media_path != original_media:
            warnings.append(f"MP3 已转为 M4A：{media_path.name}")
        if cached.reapeaks_path is None:
            warnings.append("reapeaks cache was not generated.")
        return {
            "ok": True,
            "mediaPath": str(media_path),
            "projectPath": str(project_path),
            "warnings": warnings,
            "reapeaksPath": str(cached.reapeaks_path) if cached.reapeaks_path else "",
        }

    def get_local_prepare_plan(self, payload: Mapping[str, object]) -> dict[str, object]:
        model = next((item for item in provider_by_id("local").models
                      if item.id == payload.get("modelId") and not item.hidden), None)
        if model is None:
            return _error_result("model", "local_model_missing")
        root = effective_config(self.paths.env_path).model_cache_root
        try:
            plan = model_prepare_plan(model, payload, root, self._local_runtime_status)
        except (ValueError, OSError) as error:
            return _error_result("model", "local_prepare_failed", error)
        return plan | self.get_prepare_plan_busy()

    def get_prepare_plan_busy(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        return {"ok": True, "busy": any(worker and worker.is_alive() for worker in (
            self.worker, self.batch_worker, self.local_runtime_worker, self.local_prepare_worker, self.alignment_prepare_worker))}

    def open_local_prepare_resource(self, payload: Mapping[str, object]) -> dict[str, object]:
        """Resolve a visible plan row from trusted configuration, never a supplied path."""
        if not isinstance(payload, Mapping) or not self._is_trusted_launcher_source():
            return _launcher_error("resource_unavailable", error="Resource unavailable")
        model_id = payload.get("modelId")
        model = next((item for item in provider_by_id("local").models
                      if item.id == model_id and not item.hidden), None)
        index = payload.get("resourceIndex")
        if model is None or type(index) is not int or index < 0:
            return _launcher_error("resource_unavailable", error="Resource unavailable")
        values = {key: payload.get(key) for key in ("alignmentModel", "fireredPunc", "device")}
        values["modelPath"] = _local_model_paths_config(self.paths.env_path).get(model.id, "")
        if str(payload.get("modelPath") or "").strip() != values["modelPath"]:
            return _launcher_error("resource_changed", error="Resource selection changed")
        try:
            root = self._prepare_cache_root(payload)
            if root is None:
                return _launcher_error("resource_changed", error="Resource selection changed")
            plan = model_prepare_plan(model, values, root, self._local_runtime_status)
            rows = plan["rows"]
            if index >= len(rows):
                return _launcher_error("resource_unavailable", error="Resource unavailable")
            row = rows[index]
            if row["kind"] != payload.get("kind") or row["label"] != payload.get("label") or not row["ready"] or not row["path"]:
                return _launcher_error("resource_unavailable", error="Resource unavailable")
            directory = Path(str(row["path"]))
            if row["kind"] == "runtime" and directory.is_file():
                directory = directory.parent
            if not directory.is_dir():
                return _launcher_error("folder_missing", error="Resource folder is unavailable")
            return _open_existing_path(directory.resolve())
        except (ValueError, OSError, KeyError, TypeError):
            return _launcher_error("resource_unavailable", error="Resource unavailable")

    def _prepare_cache_root(self, payload: Mapping[str, object]) -> str | None:
        configured = effective_config(self.paths.env_path).model_cache_root
        if "expectedCacheRoot" not in payload:
            return configured  # Individual controls do not run from a checklist.
        # Only the host chooses the directory. Pass this same snapshot to the worker.
        actual = str(resolve_model_cache_root(configured))
        return actual if payload["expectedCacheRoot"] == actual else None

    def get_local_models(self, payload: Mapping[str, object] | None = None) -> dict[str, object]:
        provider = provider_by_id("local")
        model_cache_root = effective_config(self.paths.env_path).model_cache_root
        selected_id = str((payload or {}).get("modelId") or "")
        selected_path = str((payload or {}).get("modelPath") or "").strip()
        saved_paths = _local_model_paths_config(self.paths.env_path)
        requested_paths = (payload or {}).get("modelPaths")
        if isinstance(requested_paths, dict):
            valid_ids = {model.id for model in provider.models}
            saved_paths.update({
                model_id: path.strip()
                for model_id, path in requested_paths.items()
                if model_id in valid_ids and isinstance(path, str)
            })
        visible_models = tuple(item for item in provider.models if not item.hidden)
        selected_model = next((item for item in visible_models if item.id == selected_id), visible_models[0])
        runtime_by_engine: dict[str, LocalRuntimeStatus] = {}
        for model in visible_models:
            if model.engine not in runtime_by_engine:
                runtime_by_engine[model.engine] = self._local_runtime_status(model_cache_root, engine=model.engine)
        return {
            "ok": True,
            "runtime": runtime_by_engine[selected_model.engine].to_payload(),
            "models": [
                _model_payload(
                    model,
                    model_path=selected_path if model.id == selected_id else saved_paths.get(model.id, ""),
                    model_cache_root=model_cache_root,
                    runtime_status=runtime_by_engine[model.engine],
                )
                for model in visible_models
            ],
        }

    def inspect_model_cache(self, payload: Mapping[str, object]) -> dict[str, object]:
        if not isinstance(payload, Mapping) or not self._is_trusted_launcher_source():
            return {"ok": False}
        model = next((m for m in provider_by_id("local").models if m.id == payload.get("modelId")), None)
        if model is None:
            return _launcher_error("unknown_model", error="unknown-model")
        root = effective_config(self.paths.env_path).model_cache_root
        # The selected path can be newer than the debounced preference write.
        # An explicit empty string clears the custom path for this scan only.
        selected = payload.get("modelPath")
        saved = ({model.id: selected.strip()} if isinstance(selected, str)
                 else _local_model_paths_config(self.paths.env_path))
        try:
            return {"ok": True, "rows": cache_entries(model, root, saved)}
        except (OSError, ValueError, RuntimeError):
            return _launcher_error("cache_unavailable", error="cache-unavailable")

    def get_alignment_models(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        model_cache_root = effective_config(self.paths.env_path).model_cache_root
        runtime = self._local_runtime_status(model_cache_root)
        # When the host process does not contain optional packages, the managed
        # runtime is still a valid preparation/inference source.
        use_managed = bool(runtime.ready)
        return {
            "ok": True,
            "runtime": runtime.to_payload(),
            "modelCacheRoot": model_cache_root,
            "models": alignment_models_payload(
                model_cache_root,
                runtime_available=True if use_managed else None,
                runtime_source="managed" if use_managed else "current",
                runtime_python=runtime.python_path if use_managed else "",
            ),
        }

    def _model_prepare_inflight(self, key: tuple, field: str, code: str) -> dict[str, object] | None:
        for worker, event in ((self.local_prepare_worker, self.local_prepare_cancel_event),
                              (self.alignment_prepare_worker, self.alignment_prepare_cancel_event)):
            if worker and worker.is_alive():
                if self._model_start_key == key and event and not event.is_set():
                    task = getattr(event, "run", None)
                    return {"ok": True, "preparing": True, "alreadyPreparing": True, "modelId": key[1],
                            **({"taskId": task.id} if task is not None else {})}
                return _error_result(field, code)
        return None

    def _launch_model_prepare(self, key, model, cache_root, model_path, field, entry, *args):
        kind = key[0]
        try:
            lease = try_prepare_lease(cache_root)
            if lease is None:
                return _error_result(field, f"{kind}_prepare_running")
            task = None
            try:
                task = self._claim_background("model" if kind == "local" else "alignment-model")
                mark_pending(attempt_marker(model, cache_root, model_path))
                event = task.cancel if task is not None else Event()

                def run() -> None:
                    try:
                        if task is None:
                            entry(*args, event)
                        else:
                            self._background_worker(task, entry, (*args, event), "prepare")
                    finally:
                        lease.close()

                worker = threading.Thread(target=run, daemon=True, name=f"maw-{kind}-prepare")
                if kind == "local":
                    self.local_prepare_cancel_event, self.local_prepare_worker = event, worker
                else:
                    self.alignment_prepare_cancel_event, self.alignment_prepare_worker = event, worker
                self._model_start_key = key
                self.pump.start()
                worker.start()
            except BaseException:
                lease.close()
                if task is not None:
                    try:
                        task.finish_if_active("failed")
                    finally:
                        task.close()
                raise
        except (TaskBusy, TaskUnavailable, ValueError, sqlite3.Error) as error:
            return self._background_error(error)
        except OSError as error:
            return _error_result(field, f"{kind}_prepare_failed", error)
        return {"ok": True, "preparing": True, "modelId": model.id,
                **({"taskId": task.id} if task is not None else {})}

    def cancel_alignment_model(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        event = self.alignment_prepare_cancel_event
        worker = self.alignment_prepare_worker
        active = bool(event and worker and worker.is_alive())
        if self._task_ledger is not None:
            return self._cancel_background(_payload, "alignment-model", event)
        if active:
            event.set()
        return {"ok": True, "cancelling": active}

    def prepare_alignment_model(self, payload: Mapping[str, object]) -> dict[str, object]:
        with self._asr_start_lock:
            return self._start_alignment_model(payload)

    def _start_alignment_model(self, payload: Mapping[str, object]) -> dict[str, object]:
        if conflict := self._asr_start_conflict(check_prepare=False):
            return conflict
        requested = str(payload.get("modelId") or "").strip()
        try:
            model_id = normalize_alignment_model_id(requested)
            model = alignment_model_by_id(model_id)
        except ValueError as error:
            return _error_result("alignmentModel", "alignment_model_missing", error)
        model_cache_root = self._prepare_cache_root(payload)
        if model_cache_root is None:
            return _error_result("localModelCachePath", "plan_changed")
        runtime = self._local_runtime_status(model_cache_root)
        model_path = str(payload.get("modelPath") or "").strip()
        key = ("alignment", model.id, str(model_cache_root), model_path)
        busy = self._model_prepare_inflight(key, "alignmentModel", "alignment_prepare_running")
        if busy is not None:
            return busy
        status = inspect_alignment_model(
            model.id,
            str(payload.get("modelPath") or "").strip(),
            model_cache_root=model_cache_root,
            runtime_available=True if runtime.ready else None,
            runtime_source="managed" if runtime.ready else "current",
            runtime_python=runtime.python_path if runtime.ready else "",
        )
        if status.status == "installed" and not recovery_info(model, model_cache_root, model_path):
            return {"ok": True, "alreadyInstalled": True, "modelId": model.id, "status": status.to_payload()}
        if not status.runtime_available:
            return _error_result("alignmentModel", "local_runtime_missing", status.detail)
        if status.status == "path_invalid":
            return _error_result("alignmentModelPath", "alignment_model_path_invalid", status.detail)
        return self._launch_model_prepare(
            key, model, model_cache_root, model_path, "alignmentModel", self._alignment_prepare_main,
            model.id, model_path, model_cache_root, runtime.ready,
        )

    def get_local_runtime(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        model_cache_root = effective_config(self.paths.env_path).model_cache_root
        requested_model = str((_payload or {}).get("modelId") or "")
        model = next((item for item in provider_by_id("local").models if item.id == requested_model), None)
        engine = model.engine if model else ""
        return {"ok": True, **self._local_runtime_status(model_cache_root, engine=engine).to_payload()}

    def get_local_runtime_inventory(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        """Return the non-MOSS local runtime inventory for the settings panel."""
        model_cache_root = effective_config(self.paths.env_path).model_cache_root
        status = self._local_runtime_status(model_cache_root)
        return {
            "ok": True,
            **status.to_payload(),
            "inventory": local_runtime_inventory(model_cache_root),
        }

    def get_ocr_runtime(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        status = self._ocr_runtime_status()
        models = ocr_models_payload(status)
        if _payload and _payload.get("offlineOnly") is True:
            from maw.ocr_runtime import offline_ocr_models

            available = offline_ocr_models(status)
            for model in models:
                model["offlineReady"] = model["id"] in available
        return {
            "ok": True,
            **status.to_payload(),
            "models": models,
        }

    def save_ocr_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        value = str(payload.get("runtimePath") or payload.get("path") or "").strip()
        candidate = Path(value).expanduser().resolve(strict=False) if value else None
        if candidate is not None and candidate.exists() and not candidate.is_dir():
            return _error_result("ocrRuntimePath", "ocr_runtime_path_invalid", str(candidate))
        try:
            save_env(self.paths.env_path, {"MAW_OCR_RUNTIME_ROOT": str(candidate) if candidate else ""})
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("ocrRuntimePath", "config_save_failed", f"{self.paths.env_path}: {error}")
        status = self._ocr_runtime_status()
        return {"ok": True, "runtimePath": status.path, "runtime": status.to_payload()}

    def save_local_settings(self, payload: Mapping[str, object]) -> dict[str, object]:
        """保存本地（非 MOSS）运行环境根目录：.env 持久化 + 进程环境变量即时生效。

        托管 runtime 的根目录解析链是「显式配置 -> 进程级 MAW_LOCAL_RUNTIME_ROOT ->
        默认 app-data」；这里不改动任何调用方签名，只负责维护 .env 与进程环境变量。
        """
        value = str(payload.get("runtimePath") or payload.get("path") or "").strip()
        candidate = Path(value).expanduser().resolve(strict=False) if value else None
        if candidate is not None and candidate.exists() and not candidate.is_dir():
            return _error_result("localRuntimePath", "local_runtime_path_invalid", str(candidate))
        try:
            save_env(self.paths.env_path, {"MAW_LOCAL_RUNTIME_ROOT": str(candidate) if candidate else ""})
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("localRuntimePath", "config_save_failed", f"{self.paths.env_path}: {error}")
        if candidate is None:
            os.environ.pop("MAW_LOCAL_RUNTIME_ROOT", None)
        else:
            os.environ["MAW_LOCAL_RUNTIME_ROOT"] = str(candidate)
        status = self._local_runtime_status(effective_config(self.paths.env_path).model_cache_root)
        return {"ok": True, "runtimePath": status.path, "runtime": status.to_payload()}

    def install_ocr_runtime(self, payload: Mapping[str, object] | None = None) -> dict[str, object]:
        repair = bool((payload or {}).get("repair"))
        runtime_root = effective_config_value(self.paths.env_path, "MAW_OCR_RUNTIME_ROOT")
        with self._ocr_start_lock:
            if self.ocr_runtime_worker and self.ocr_runtime_worker.is_alive():
                return _error_result("ocrModel", "ocr_runtime_install_failed", "OCR 运行环境正在安装中。")
            try:
                task = self._claim_background("ocr-runtime")
            except (TaskBusy, OSError, ValueError, sqlite3.Error) as error:
                return self._background_error(error)
            info = self._start_background(task, "ocr_runtime_worker", "ocr_runtime_cancel_event",
                                          self._ocr_runtime_main, (repair, runtime_root), stage="install")
            return {"ok": True, **info, "installing": True, "repair": repair}

    def cancel_ocr_runtime(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        return self._cancel_background(_payload, "ocr-runtime", self.ocr_runtime_cancel_event)

    def install_local_runtime(self, payload: Mapping[str, object] | None = None) -> dict[str, object]:
        if conflict := self._asr_start_conflict():
            return conflict
        repair = bool((payload or {}).get("repair"))
        model_cache_root = self._prepare_cache_root(payload or {})
        if model_cache_root is None:
            return _error_result("localModelCachePath", "plan_changed")
        requested_model = str((payload or {}).get("modelId") or "")
        model = next((item for item in provider_by_id("local").models if item.id == requested_model), None)
        engine = model.engine if model else ""
        with self._asr_start_lock:
            if conflict := self._asr_start_conflict():
                return conflict
            try:
                task = self._claim_background("runtime")
            except (TaskBusy, OSError, ValueError, sqlite3.Error) as error:
                return self._background_error(error)
            self.local_runtime_worker_engine = engine
            info = self._start_background(task, "local_runtime_worker", "local_runtime_cancel_event",
                                          self._local_runtime_main, (repair, model_cache_root, engine), stage="install")
            return {"ok": True, **info, "installing": True, "repair": repair}

    def cancel_local_runtime(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        return self._cancel_background(_payload, "runtime", self.local_runtime_cancel_event)

    def open_runtime_folder(self, payload: Mapping[str, object] | None = None) -> dict[str, object]:
        """打开托管 Runtime 的相关文件夹。

        出于安全边界（只允许 127.0.0.1、不提供任意路径浏览/写入），
        这里不接收前端传来的任意路径：kind 只支持 ``runtime`` /
        ``model-cache`` 白名单，目录统一由后端按当前配置解析。
        """
        values = payload or {}
        kind = str(values.get("kind") or "").strip()
        if kind == "model-cache":
            directory = resolve_model_cache_root(effective_config(self.paths.env_path).model_cache_root)
        elif kind == "ocr-runtime":
            directory = Path(self._ocr_runtime_status().path)
        elif kind == "runtime":
            model_cache_root = effective_config(self.paths.env_path).model_cache_root
            requested_model = str(values.get("modelId") or "")
            model = next((item for item in provider_by_id("local").models if item.id == requested_model), None)
            engine = model.engine if model else ""
            directory = Path(self._local_runtime_status(model_cache_root, engine=engine).path)
        else:
            return _launcher_error("runtime_directory_invalid", error="未知的运行时目录类型。")
        if not directory.is_dir():
            return _launcher_error("folder_missing", error=f"该文件夹尚未创建：{directory}")
        return _open_existing_path(directory)

    def cancel_local_model(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        event = getattr(self, "local_prepare_cancel_event", None)
        worker = getattr(self, "local_prepare_worker", None)
        active = bool(event and worker and worker.is_alive())
        if self._task_ledger is not None:
            return self._cancel_background(_payload, "model", event)
        if active:
            event.set()
        return {"ok": True, "cancelling": active}

    def prepare_local_model(self, payload: Mapping[str, object]) -> dict[str, object]:
        with self._asr_start_lock:
            return self._start_local_model(payload)

    def _start_local_model(self, payload: Mapping[str, object]) -> dict[str, object]:
        if conflict := self._asr_start_conflict(check_prepare=False):
            return conflict
        provider = provider_by_id("local")
        model_cache_root = self._prepare_cache_root(payload)
        if model_cache_root is None:
            return _error_result("localModelCachePath", "plan_changed")
        requested_model = str(payload.get("modelId") or "")
        model = next((item for item in provider.models if requested_model in (item.id, item.label)), provider.models[0])
        model_path = str(payload.get("modelPath") or "").strip()
        key = ("local", model.id, str(model_cache_root), model_path, str(payload.get("device") or "auto"),
               str(payload.get("forcedAligner") or "").strip(), str(payload.get("fireredPunc") or ""))
        busy = self._model_prepare_inflight(key, "model", "local_prepare_running")
        if busy is not None:
            return busy
        status = inspect_local_model(model, model_path, model_cache_root=model_cache_root)
        if status.status == "runtime_missing":
            return _error_result("model", "local_runtime_missing", status.detail)
        if status.status == "path_invalid":
            return _error_result("localModelPath", "local_model_path_invalid", status.detail)
        if status.status == "path_mismatch":
            return _error_result("localModelPath", "local_model_path_mismatch", status.detail)
        ctc_ready, punc_ready = firered_components_ready(
            model,
            model_path,
            model_cache_root=model_cache_root,
        )
        # A valid ASR snapshot is not proof that its SDK-managed VAD exists.
        missing_planned_vad = (payload.get("prepareVad") is True and model.engine == "funasr"
                               and vad_path(model_cache_root) is None)
        incomplete_cached_main = (payload.get("verifyComponents") is True and not model_path
                                  and model.engine != "firered" and status.installed
                                  and not usable_cached_main(model.engine, status.path))
        if (status.status == "installed" and not missing_planned_vad and not incomplete_cached_main
                and not recovery_info(model, model_cache_root, model_path)
                and not (model.engine == "firered" and ctc_ready and not punc_ready)):
            return {"ok": True, "alreadyInstalled": True, "modelId": model.id}
        return self._launch_model_prepare(
            key, model, model_cache_root, model_path, "model", self._local_prepare_main,
            model, model_path, str(payload.get("device") or "auto"),
            str(payload.get("forcedAligner") or "").strip(), model_cache_root,
        )

    def cancel_transcription(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        run = getattr(self.cancel_event, "run", None)
        return self._cancel_background(_payload, run.kind if run is not None else "transcription", self.cancel_event)

    def retry_postprocess(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        if self._task_ledger is not None:
            return self.resume_background_task(_payload)
        with self._asr_start_lock:
            if conflict := self._asr_start_conflict():
                return conflict
            context = self.postprocess_retry_context
            alignment = self.alignment_retry_request
            result = self.result
            if result is None or (alignment is None and not context):
                return _launcher_error("resume_missing", canRetry=False, error="没有可恢复的任务。")
            if alignment is not None and not result.json_path.is_file():
                return _launcher_error("json_not_found", canRetry=False, error="原始工程已移动或删除。")
            if alignment is not None and not result.srt_path.is_file():
                return _launcher_error("resume_transcript_missing", error="原始转写文件已移动或删除，不能从此步骤继续。")
            if alignment is not None and not alignment.media_path.is_file():
                return _launcher_error("resume_media_missing", error="原始媒体已移动或删除，不能继续对齐。")
            plan = alignment.postprocess_plan if alignment is not None else context.get("plan")
            if error := self._review_preflight(plan):
                return error
            self.cancel_event = Event()
            self._last_postprocess_progress_at = 0.0
            self.pump.start()
            if alignment is not None:
                # Already have ASR output: never enter _worker_main on this route.
                self.worker = threading.Thread(
                    target=self._finish_saved_transcription, args=(alignment, result, self.cancel_event), daemon=True,
                )
            else:
                self.worker = threading.Thread(
                    target=self._retry_postprocess_main, args=(context, self.cancel_event), daemon=True,
                )
            self.worker.start()
        return {"ok": True, "retrying": True}

    def resume_background_task(self, payload=None) -> dict[str, object]:
        if (self._task_ledger is None or not self._is_trusted_launcher_source() or not isinstance(payload, Mapping)
                or set(payload) != {"taskId", "confirmed"} or payload.get("confirmed") is not True
                or not isinstance(payload.get("taskId"), str)):
            return {"ok": False, "code": "background_task_unavailable"}
        try:
            self._task_ledger.recover()
            task_id = payload["taskId"]
            existing = self._task_ledger.snapshot(task_id)
            if not existing or existing["kind"] not in {"transcription", "batch-item", "recording", "batch"}:
                raise TaskUnavailable("No supported checkpoint")
            task = self._claim_background(existing["kind"], task_id=task_id)
            assert task is not None
        except (TaskBusy, TaskUnavailable, OSError, ValueError, sqlite3.Error) as error:
            return self._background_error(error)
        self.result = None
        self._managed_result = None
        self.postprocess_workspace_directory = None
        self._workspace_identity = None
        info = self._start_background(task, "worker", "cancel_event", self._resume_managed_task, (), stage=None)
        return {"ok": True, **info, "retrying": True}

    def _resume_managed_task(self, cancel_event: Event) -> None:
        from maw.postprocess_pipeline import managed_resume_inputs

        task = TASK.get()
        assert task is not None
        try:
            if task.kind == "batch":
                from maw.task_batch_receipt import publish_batch_intent

                stage, saved = task.checkpoint()
                if stage != "batch-publish":
                    raise TaskUnavailable("No saved batch completion report.")
                path = publish_batch_intent(task, saved)
                task.update("complete", state=saved["batchFinishState"], details={"manifestPath": str(path)}, resumable=False)
                self._emit({"type": "background_task_finished", "taskState": saved["batchFinishState"]})
                return
            output, stage, saved = ManagedOutput.reopen(task)
            if stage == "publish":
                committed = output.resume_publication(saved)
            else:
                media, project, srt = output.read_recognition(saved)
                if saved.get("pendingAlignment"):
                    result = output.align_saved(
                        TranscriptionRequest(media, output.requested, provider="local", engine="moss",
                                             alignment_model=str(saved["alignmentModel"]),
                                             alignment_model_path=str(saved.get("alignmentModelPath") or ""),
                                             device=str(saved.get("device") or "auto")),
                        TranscriptionResult(srt, project, None, output.raw), self._align_transcription_result,
                    )
                    project, srt = result.json_path, result.srt_path
                if saved.get("planDigest"):
                    plan = load_postprocess_plan(self.paths.env_path)
                    if task.kind == "batch-item":
                        plan = _batch_postprocess_plan(plan)
                    if "burnOutput" in saved:
                        plan = _output_plan(plan, saved["burnOutput"])
                    plan = resume_plan(plan, saved["planDigest"], project=project)
                    checkpoint = Path(str(saved["runDirectory"])) if saved.get("runDirectory") else None
                    if checkpoint is not None and (checkpoint != output.work / "postprocess"
                                                   or not (checkpoint / "manifest.json").is_file()):
                        raise TaskUnavailable("The post-processing checkpoint is missing.")
                    resume = managed_resume_inputs(output, plan, project, srt)
                    # A restored older manifest can still have valid files and hashes.
                    # Never let it replay a completed or explicitly skipped paid step.
                    if resume.get("resume_from", 0) < saved.get("nextStage", 0):
                        raise TaskUnavailable("Post-processing checkpoint is older than the task record.")
                    self._run_launcher_pipeline(
                        plan, media_path=media, project_path=project, srt_path=srt,
                        env_path=self.paths.env_path, ffmpeg_path=_postprocess_ffmpeg(self.paths.env_path),
                        ocr_runtime_root=self._ocr_runtime_status().path, cancel_event=cancel_event,
                        on_event=self._handle_postprocess_pipeline_event, managed=output,
                        **resume,
                    )
                    committed = task.ledger.snapshot(task.id)["result"]
                else:
                    committed = output.commit(project, srt)
            self._managed_done(output, committed, task.ledger.snapshot(task.id)["state"])
        except (PostprocessCancelled, PublicationCancelled, TranscriptionCancelledError):
            self._emit({"type": "error", "code": "postprocess_cancelled"})
        except TaskUnavailable:
            self._emit({"type": "error", "code": "background_checkpoint_unavailable"})
        except Exception as error:  # noqa: BLE001 - do not leak local paths, source data or provider credentials
            if ARTIFACT_PAIR_PARTIAL_PUBLISH in str(error):
                self._emit({"type": "error", "code": "alignment_output_incomplete"})
            else:
                self._emit({"type": "error", "code": "postprocess_failed"})
        finally:
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()

    def _managed_done(self, output: ManagedOutput, delivered: Mapping[str, str], state: str) -> None:
        self._managed_result = delivered
        if delivered.get("jsonPath"):
            project = Path(delivered["jsonPath"])
            self.result = TranscriptionResult(Path(delivered["srtPath"]) if "srtPath" in delivered else project.with_suffix(".srt"),
                                              project, None)
        result = dict(delivered)
        if state == "succeeded" and output.intermediate_ids:
            self.postprocess_workspace_directory = None
            self._workspace_identity = None
        elif self._remember_workspace(output.task):
            result["postprocessRunDirectory"] = str(self.postprocess_workspace_directory)
        self._emit({"type": "done", "result": result, "taskState": state})

    def _remember_workspace(self, task: TaskRun) -> bool:
        # A worker supplies only the task ID. Do not open a path read from
        # a bridge payload, a provider event or a recovered step manifest.
        directory = task.ledger.directory.resolve() / "work" / task.id / "postprocess"
        self.postprocess_workspace_directory = None
        self._workspace_identity = None
        try:
            identity = directory_identity(directory)
            if not (directory / "manifest.json").is_file():
                return False
        except (OSError, ValueError):
            return False
        self.postprocess_workspace_directory = directory
        self._workspace_identity = identity
        return True

    def open_output_folder(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        if self._managed_result and self._managed_result.get("completionManifestPath"):
            return _open_existing_path(Path(self._managed_result["completionManifestPath"]).parent)
        if self.result:
            return _open_existing_path(self.result.srt_path.parent)
        return _launcher_error("result_missing", error="No result yet.")

    def open_postprocess_folder(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        directory = self.postprocess_workspace_directory
        if self._task_ledger is not None:
            if directory is None and not _payload:
                return self.open_output_folder()
            try:
                if (directory is not None and (not _payload or _payload.get("directory") == str(directory))
                        and directory_identity(directory) == self._workspace_identity):
                    return _open_existing_path(directory)
            except (OSError, ValueError):
                pass
            return {"ok": False, "code": "background_checkpoint_unavailable"}
        if directory is None and self.postprocess_retry_context:
            value = self.postprocess_retry_context.get("runDirectory")
            if value:
                directory = Path(str(value)).expanduser().resolve()
        if (directory is None or not directory.is_dir()) and self.result is not None:
            directory = self.result.srt_path.parent
        if directory is None:
            return _launcher_error("intermediate_missing", error="没有可打开的自动后处理中间产物。")
        return _open_existing_path(directory)

    def open_log_folder(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        directory = self._log_sink.directory if self._log_sink is not None else default_log_directory()
        try:
            directory.mkdir(parents=True, exist_ok=True)
        except OSError as error:
            return _launcher_error("intermediate_open_failed", error=error)
        return _open_existing_path(directory)

    def open_html(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        if not standalone_editor_supported():
            return _launcher_error("standalone_retired", error=RETIREMENT_MESSAGE)
        if self.result and self.result.html_path and self.result.html_path.exists():
            return _open_existing_path(self.result.html_path)
        return _launcher_error("editor_missing", error="No editor HTML yet.")

    def open_blank_html(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        if not standalone_editor_supported():
            return _launcher_error("standalone_retired", error=RETIREMENT_MESSAGE)
        path = self.paths.root / "blank-editor.html"
        if not path.exists():
            frozen_path = asset_path("blank-editor.html")
            path = frozen_path if frozen_path.exists() else path
        if not path.exists():
            return _launcher_error("file_missing", error=f"blank-editor.html not found: {path}")
        return _open_existing_path(path)

    def open_faq(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        path = self.paths.root / "docs" / "FAQ-常见问题.txt"
        if not path.is_file():
            path = self.paths.root / "FAQ-常见问题.txt"
        if not path.is_file():
            path = self.paths.root / "docs" / "user" / "FAQ-常见问题.txt"
        if not path.is_file():
            path = Path(sys.executable).resolve().parent / "docs" / "FAQ-常见问题.txt"
        if not path.is_file():
            path = Path(sys.executable).resolve().parent / "FAQ-常见问题.txt"
        if not path.is_file():
            return _launcher_error("file_missing", error=f"FAQ-常见问题.txt not found: {path}")
        return _open_existing_path(path)

    def check_ffmpeg(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        return _check_ffmpeg(self.paths.env_path)

    def save_ffmpeg_path(self, payload: Mapping[str, object]) -> dict[str, object]:
        value = str(payload.get("path") or "").strip()
        try:
            save_env(self.paths.env_path, {"FFMPEG_PATH": value})
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("ffmpegPath", "config_save_failed", f"{self.paths.env_path}: {error}")
        result = _check_ffmpeg(self.paths.env_path, override=value)
        result["ok"] = bool(result["found"])
        return result

    def save_sticker_dir(self, payload: Mapping[str, object]) -> dict[str, object]:
        value = str(payload.get("path") or "").strip()
        path = Path(value).expanduser()
        if not value or not path.is_dir():
            return _error_result("stickerDir", "sticker_dir_invalid", value)
        try:
            save_env(self.paths.env_path, {"STICKER_DIR": str(path)})
        except (OSError, UnicodeError, ValueError) as error:
            return _error_result("stickerDir", "config_save_failed", f"{self.paths.env_path}: {error}")
        return {"ok": True, "stickerDir": str(path)}

    def open_sticker_folder(self, _payload: Mapping[str, object] | None = None) -> dict[str, object]:
        """Open the configured sticker root after rechecking that it is a directory."""
        value = str(effective_config(self.paths.env_path).sticker_dir or "").strip()
        if not value:
            return _error_result("", "sticker_dir_invalid")
        directory = Path(value).expanduser()
        if not directory.is_dir():
            return _error_result("", "sticker_dir_invalid", str(directory))
        return _open_existing_path(directory.resolve())

    def shutdown(self) -> bool | None:
        series = getattr(self, "_series", None)
        if series and series._window and not series._window.events.closed.is_set():
            self._emit({"type": "seriesShutdownPending"})
            return False
        if self._attached_editors:
            self._emit({"type": "editorShutdownPending", "windowOpen": True})
            return False
        # A server launch may itself need the GUI thread. Defer closing instead of waiting here.
        if not self._server_start_lock.acquire(blocking=False):
            self._emit({"type": "editorShutdownPending"})
            return False
        try:
            native_editor = self._native_burn_host is not None
            if native_editor and self._stop_owned_server() is None:
                # An in-flight native save may veto closure until its writer unwinds.
                self._emit({"type": "editorShutdownPending"})
                return False
            self._editor_closing = True
        finally:
            self._server_start_lock.release()
        # closing runs on the GUI thread. Stop UI delivery before cancellation
        # wakes workers. Joining a worker here could block the GUI thread.
        self._ai_review.close()
        self.pump.shutdown()
        self.thumbnail_queue.close()
        if self._recording_preparation:
            self._recording_preparation.cancel.set()
        for cancel in (self.cancel_event, self.batch_cancel_event):
            if cancel is not None:
                cancel.set()
        self.cancel_media_tool()
        if self.local_prepare_cancel_event:
            self.local_prepare_cancel_event.set()
        if self.alignment_prepare_cancel_event:
            self.alignment_prepare_cancel_event.set()
        if self.local_runtime_cancel_event:
            self.local_runtime_cancel_event.set()
        if self.ocr_runtime_cancel_event:
            self.ocr_runtime_cancel_event.set()
        if not native_editor:
            _ = self.stop_server()
        _ = self.stop_alignment_server()
        if self._log_sink is not None:
            for stream in (sys.stdout, sys.stderr):
                if isinstance(stream, TeeWriter) and stream._sink is self._log_sink:
                    stream.flush()
            self._log_sink.close()

    def _transcribe_with_background_thumbnails(
        self, request: TranscriptionRequest, *, on_frames: Callable[[str], None] | None = None, **kwargs,
    ) -> TranscriptionResult:
        result = run_transcription(replace(request, generate_keyframes=False, generate_thumbnails=False), **kwargs)
        if (request.generate_keyframes and os.environ.get("MAW_MEDIA_KEYFRAMES", "1") != "0"
                and not (kwargs.get("cancel_event") and kwargs["cancel_event"].is_set())):
            try:
                ffmpeg = _postprocess_ffmpeg(self.paths.env_path)
                if on_frames:
                    on_frames("queued")
                queued = self.thumbnail_queue.submit(
                    request.media_path, on_state=on_frames, ffmpeg_path=str(ffmpeg) if ffmpeg else None,
                    exact=request.generate_thumbnails and os.environ.get("MAW_MEDIA_THUMBNAILS", "1") != "0",
                    duration_limit_sec=TEST_RUN_KEYFRAME_LIMIT_SEC if request.test_run else None,
                )
                if not queued:
                    if on_frames:
                        on_frames("skipped")
                    self._emit({"type": "log", "message": "[thumbnails] 后台队列已满或已关闭；可在编辑器中按需补帧。"})
            except Exception as error:  # noqa: BLE001 - optional cache must not hide saved subtitles
                if on_frames:
                    on_frames("failed")
                self._emit({"type": "log", "message": f"[thumbnails] 无法安排后台画面缓存：{error}"})
        return result

    def _worker_main(self, request: TranscriptionRequest, cancel_event: Event, *, multi=None):
        child_output: list[str] = []
        flow_t0 = time.perf_counter()

        run_id = str(time.monotonic_ns())
        last_stage = ""
        align = ""
        if request.alignment_model:
            align = "after_write" if str(request.engine or "").strip().casefold() == "moss" else "before_cache"

        def stage(name: str, **details: object) -> None:
            nonlocal last_stage
            if name and name != last_stage:
                last_stage = name
                self._emit({"type": "transcription_stage", "runId": run_id, "stage": name, **details})

        def frames(status: str) -> None:
            self._emit({"type": "transcription_frames", "runId": run_id, "status": status})

        def on_child_event(line: str) -> None:
            stage(_transcription_stage(line, request.provider))
            child_output.append(line)
            self._emit({"type": "log", "message": redact_asr_text(line, request.api_key)})

        managed = None
        def on_started(pid):
            self._emit({"type": "log", "message": f"[info] 转写进程已启动 (pid {pid})"})
        try:
            stage("prepare", local=request.provider == "local", align=align,
                  frames=request.generate_keyframes and os.environ.get("MAW_MEDIA_KEYFRAMES", "1") != "0",
                  exact=request.generate_thumbnails and os.environ.get("MAW_MEDIA_THUMBNAILS", "1") != "0",
                  srtOnly=request.srt_only, omitSrt=request.omit_srt, postprocess=bool(request.postprocess_plan))
            recognize = self._transcribe_with_background_thumbnails
            if multi:
                from maw.asr_consensus import run_multiple

                def recognize(primary, *, cancel_event, managed_workspace=None, on_frames=None, **_):
                    return run_multiple(primary, multi, transcribe=self._transcribe_with_background_thumbnails,
                                        cancel_event=cancel_event, managed_workspace=managed_workspace, on_frames=on_frames,
                                        emit=lambda message: self._emit({"type": "log", "message": message}))
            if task := TASK.get():
                managed = ManagedOutput.create(task, request)
                managed, result = managed.recognize(request, recognize, multi_billable=bool(multi),
                                                    on_frames=frames, on_event=on_child_event, on_process_start=on_started)
            else:
                result = recognize(
                    request, on_frames=frames, on_event=on_child_event, cancel_event=cancel_event, on_process_start=on_started,
                )
        except TranscriptionCancelledError as error:
            self._emit({"type": "error", "code": "transcription_cancelled", "detail": redact_asr_text(error, request.api_key), **failure_fields(error)})
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        except TranscriptionProcessError as error:
            if _is_ffmpeg_missing_failure(child_output):
                self._emit({
                    "type": "error",
                    "code": "ffmpeg_missing",
                    "detail": redact_asr_text(error, request.api_key),
                })
            elif _is_ffprobe_start_failure(child_output):
                self._emit({
                    "type": "error",
                    "code": "ffprobe_start_failed",
                    "detail": redact_asr_text(error, request.api_key),
                })
            elif _is_ffmpeg_start_failure(child_output):
                self._emit({
                    "type": "error",
                    "code": "ffmpeg_start_failed",
                    "detail": redact_asr_text(error, request.api_key),
                })
            else:
                self._emit({"type": "error", "code": file_error_code(error) or asr_error_code(error, provider=request.provider) or "transcription_failed", "detail": redact_asr_text(error, request.api_key), **failure_fields(error)})
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        # The pywebview worker boundary must report every backend failure to JS.
        except Exception as error:  # noqa: BLE001
            self._emit({"type": "error", "code": file_error_code(error) or asr_error_code(error, provider=request.provider) or "transcription_failed", "detail": redact_asr_text(error, request.api_key), **failure_fields(error)})
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        if align == "after_write":
            stage("align")
        return self._finish_saved_transcription(request, result, cancel_event, flow_t0, managed)

    def _finish_saved_transcription(
        self,
        request: TranscriptionRequest,
        result: TranscriptionResult,
        cancel_event: Event,
        flow_t0: float | None = None,
        managed: ManagedOutput | None = None,
    ) -> Mapping[str, object] | None:
        if managed is None:
            self.result = result  # Even an alignment failure leaves usable segment-level subtitles.
        self.alignment_retry_request = None
        try:
            if cancel_event.is_set():
                raise TranscriptionCancelledError()
            if request.alignment_model and str(request.engine or "").strip().casefold() == "moss":
                if managed is not None:
                    result = managed.align_saved(request, result, self._align_transcription_result)
                else:
                    aligned_result = self._align_transcription_result(request, result, cancel_event)
                    if cancel_event.is_set():
                        raise TranscriptionCancelledError()
                    result = aligned_result
        except TaskUnavailable:
            self._emit({"type": "error", "code": "background_checkpoint_unavailable"})
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        except (TranscriptionCancelledError, LocalRuntimeCancelled, TimestampAlignmentError,
                LocalRuntimeError, OSError, ValueError) as error:
            if isinstance(error, (TranscriptionCancelledError, LocalRuntimeCancelled, TimestampAlignmentCancelled)) or cancel_event.is_set():
                self._emit({
                    "type": "error",
                    "code": "transcription_cancelled",
                    "detail": str(error),
                    "originalProjectPath": str(result.json_path),
                    "originalSrtPath": str(result.srt_path),
                })
            else:
                # Once any alignment output was published, do not automatically
                # retry or delete it. Managed runtime errors retain the marker;
                # keep the original project available.
                can_retry = ARTIFACT_PAIR_PARTIAL_PUBLISH not in str(error)
                if managed is None and can_retry:
                    self.alignment_retry_request = replace(request, api_key="")
                self._emit({
                    "type": "error",
                    "code": (file_error_code(error) or "alignment_failed") if can_retry else "alignment_output_incomplete",
                    "failedStep": "alignment",
                    "canRetry": can_retry,
                    "detail": str(error),
                    "originalProjectPath": str(result.json_path),
                    "originalSrtPath": str(result.srt_path),
                })
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        if managed is None:
            self.result = result
        transcription_elapsed = time.perf_counter() - flow_t0 if flow_t0 is not None else 0.0
        self.postprocess_retry_context = None
        self._last_postprocess_progress_at = 0.0
        auto_run_directory: Path | None = None
        if request.postprocess_plan:
            try:
                auto_result = self._run_launcher_pipeline(
                    request.postprocess_plan,
                    media_path=request.media_path,
                    project_path=result.json_path,
                    srt_path=result.srt_path,
                    env_path=self.paths.env_path,
                    ffmpeg_path=_postprocess_ffmpeg(self.paths.env_path),
                    ocr_runtime_root=self._ocr_runtime_status().path,
                    cancel_event=cancel_event,
                    on_event=self._handle_postprocess_pipeline_event,
                    llm_settings=request.postprocess_llm_settings,
                    **({"managed": managed} if managed is not None else {}),
                )
                auto_run_directory = auto_result.run_directory
                self.postprocess_translation_srt_path = auto_result.translated_srt_path
                self.postprocess_media_path = auto_result.media_path
                if managed is None:
                    self.result = replace(result, srt_path=auto_result.srt_path, json_path=auto_result.project_path)
            except (PostprocessCancelled, PublicationCancelled) as error:
                self._emit({
                    "type": "error",
                    "code": "postprocess_cancelled",
                    "detail": str(error),
                    "postprocessRunDirectory": str(self.postprocess_workspace_directory or ""),
                    "originalProjectPath": str(result.json_path),
                    "originalSrtPath": str(result.srt_path),
                })
                if self.worker is threading.current_thread():
                    self.worker = None
                self.pump.flush()
                return
            except PostprocessPipelineError as error:
                self.postprocess_retry_context = None if managed is not None or error.review_completed else {
                    "plan": request.postprocess_plan,
                    "mediaPath": str(request.media_path),
                    "sourceProjectPath": str(result.json_path),
                    "sourceSrtPath": str(result.srt_path),
                    "runDirectory": str(error.run_directory),
                    "failedIndex": error.failed_index,
                    "currentProject": str(error.current_project),
                    "currentSrt": str(error.current_srt),
                    "llmSettings": request.postprocess_llm_settings,
                }
                self._emit(_postprocess_pipeline_error_event(
                    error,
                    original_project_path=result.json_path,
                    original_srt_path=result.srt_path,
                    can_retry=self.postprocess_retry_context is not None,
                ))
                if self.worker is threading.current_thread():
                    self.worker = None
                self.pump.flush()
                return
            except Exception as error:  # noqa: BLE001 - postprocess boundary reports separately from ASR.
                self._emit({
                    "type": "error",
                    "code": file_error_code(error) or "postprocess_failed",
                    "detail": str(error),
                    "canRetry": False,
                    "postprocessRunDirectory": str(self.postprocess_workspace_directory or ""),
                    **({"originalProjectPath": str(result.json_path), "originalSrtPath": str(result.srt_path)}
                       if managed is None else {}),
                })
                if self.worker is threading.current_thread():
                    self.worker = None
                self.pump.flush()
                return
        elif managed is not None:
            try:
                managed.commit(result.json_path, result.srt_path)
            except (OSError, ValueError, RuntimeError) as error:
                self._emit({
                    "type": "error",
                    "code": "transcription_cancelled" if cancel_event.is_set() else "postprocess_failed",
                    "detail": redact_asr_text(error, request.api_key),
                })
                if self.worker is threading.current_thread():
                    self.worker = None
                self.pump.flush()
                return
        if request.postprocess_plan and flow_t0 is not None:
            total_elapsed = time.perf_counter() - flow_t0
            postprocess_elapsed = max(0.0, total_elapsed - transcription_elapsed)
            self._emit({"type": "log", "message": f"[计时] 全程总用时: {format_elapsed(total_elapsed)}"})
            self._emit({
                "type": "log",
                "message": (
                    f"[计时] 耗时汇总: 转写 {format_elapsed(transcription_elapsed)}"
                    f" / 后处理 {format_elapsed(postprocess_elapsed)}"
                ),
            })
            media_duration = media_duration_seconds(request.media_path)
            if media_duration is not None and media_duration > 0 and total_elapsed > 0:
                self._emit({
                    "type": "log",
                    "message": f"[计时] 全程耗时为媒体时长的 {total_elapsed / media_duration:.2f} 倍",
                })
        if managed is not None:
            snapshot = managed.task.ledger.snapshot(managed.task.id)
            self._managed_done(managed, snapshot["result"], snapshot["state"])
            delivered = snapshot["result"]
        else:
            result = self.result
            assert result is not None
            delivered = {"jsonPath": str(result.json_path), **(result.variants or {})}
            self.postprocess_workspace_directory = (
                auto_run_directory if auto_run_directory.is_dir() else result.srt_path.parent
            ) if auto_run_directory is not None else None
            self._emit({"type": "done", "taskState": "partial" if result.incomplete else "succeeded",
                        "result": {"srtPath": str(result.srt_path), "translatedSrtPath": str(self.postprocess_translation_srt_path or ""),
                                   "jsonPath": str(result.json_path), "htmlPath": str(result.html_path or ""),
                                   "rawPath": str(result.raw_path or ""), "videoPath": str(self.postprocess_media_path or ""),
                                   "postprocessRunDirectory": str(self.postprocess_workspace_directory or ""),
                                   **{key: str(path) for key, path in (result.variants or {}).items()}}})
        if self.worker is threading.current_thread():
            self.worker = None
        self.pump.flush()
        return delivered

    def _align_transcription_result(
        self,
        request: TranscriptionRequest,
        result: TranscriptionResult,
        cancel_event: Event,
    ) -> TranscriptionResult:
        """Run a shared aligner after a segment-only local engine completes."""
        model_cache_root = effective_config(self.paths.env_path).model_cache_root
        runtime = self._local_runtime_status(model_cache_root)
        self._emit_postprocess_status("toolbox_status_aligning")
        self._emit({
            "type": "log",
            "message": f"[aligner] MOSS 已完成段级转写，开始使用 {request.alignment_model} 补齐字词时间码。",
        })
        if runtime.ready:
            worker_result = run_timestamp_alignment_in_runtime(
                project_path=result.json_path,
                srt_path=result.srt_path,
                media_path=request.media_path,
                model_id=request.alignment_model,
                output_mode="both",
                alignment_mode="fill",
                skip_output_on_total_failure=True,
                model_path=request.alignment_model_path or None,
                device=request.device,
                model_cache_root=model_cache_root,
                ffmpeg_path=effective_config_value(self.paths.env_path, "FFMPEG_PATH") or None,
                cancel_event=cancel_event,
                on_event=lambda line: self._emit({"type": "log", "message": line}),
            )
            artifact = worker_result.get("artifact")
            report = worker_result.get("report")
            if not isinstance(artifact, Mapping) or not isinstance(report, Mapping):
                raise LocalRuntimeError("本地字词时间码命令返回了无效结果。")
        else:
            artifact_obj, report_obj = process_timestamp_alignment(
                TimestampAlignmentRequest(
                    project_path=result.json_path,
                    srt_path=result.srt_path,
                    media_path=request.media_path,
                    model_id=request.alignment_model,
                    output_mode="both",
                    mode="fill",
                    skip_output_on_total_failure=True,
                    model_path=Path(request.alignment_model_path) if request.alignment_model_path else None,
                    model_cache_root=Path(model_cache_root) if model_cache_root else None,
                    device=request.device,
                ), ffmpeg_path=_postprocess_ffmpeg(self.paths.env_path), cancel_event=cancel_event,
            )
            artifact = {
                "projectPath": str(artifact_obj.project_path or ""),
                "srtPath": str(artifact_obj.srt_path or ""),
            }
            report = report_obj.to_payload()
        aligned_segments = report.get("alignedSegments", 0)
        skipped_segments = report.get("skippedSegments", 0)
        failed_segments = report.get("failedSegments", 0)
        self._emit({
            "type": "log",
            "message": f"[aligner] 已对齐 {aligned_segments} 段，跳过 {skipped_segments} 段，失败 {failed_segments} 段。",
        })
        if aligned_segments == 0 and type(failed_segments) is int and failed_segments > 0:
            raise TimestampAlignmentError(f"本次未能生成字词时间码（{failed_segments} 段对齐失败），已保留原字幕。")
        project_path = Path(str(artifact.get("projectPath") or ""))
        srt_path = Path(str(artifact.get("srtPath") or ""))
        if not project_path.is_file() or not srt_path.is_file():
            raise LocalRuntimeError("字词时间码产物未生成完整的 SRT / MOSP 文件。")
        warnings = artifact.get("warnings")
        for warning in warnings if isinstance(warnings, list) else ():
            self._emit({"type": "log", "message": f"[aligner] [warning] {warning}"})
        return replace(result, srt_path=srt_path, json_path=project_path)

    def _retry_postprocess_main(self, context: Mapping[str, object], cancel_event: Event) -> None:
        result = self.result
        if result is None:
            self._emit({"type": "error", "code": "postprocess_failed", "detail": "原始转写结果已不可用。"})
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        try:
            auto_result = self._run_launcher_pipeline(
                context.get("plan") if isinstance(context.get("plan"), Mapping) else default_postprocess_plan(),
                media_path=Path(str(context.get("mediaPath") or "")),
                project_path=Path(str(context.get("sourceProjectPath") or result.json_path)),
                srt_path=Path(str(context.get("sourceSrtPath") or result.srt_path)),
                env_path=self.paths.env_path,
                ffmpeg_path=_postprocess_ffmpeg(self.paths.env_path),
                ocr_runtime_root=self._ocr_runtime_status().path,
                cancel_event=cancel_event,
                on_event=self._handle_postprocess_pipeline_event,
                llm_settings=context.get("llmSettings") if isinstance(context.get("llmSettings"), Mapping) else None,
                resume_directory=Path(str(context.get("runDirectory") or "")),
                resume_from=int(context.get("failedIndex") or 0),
                resume_project_path=Path(str(context.get("currentProject") or result.json_path)),
                resume_srt_path=Path(str(context.get("currentSrt") or result.srt_path)),
            )
        except PostprocessCancelled as error:
            self._emit({
                "type": "error",
                "code": "postprocess_cancelled",
                "detail": str(error),
                "postprocessRunDirectory": str(self.postprocess_workspace_directory or ""),
                "originalProjectPath": str(context.get("sourceProjectPath") or result.json_path),
                "originalSrtPath": str(context.get("sourceSrtPath") or result.srt_path),
            })
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        except PostprocessPipelineError as error:
            self.postprocess_retry_context = None if error.review_completed else {
                **dict(context),
                "runDirectory": str(error.run_directory),
                "failedIndex": error.failed_index,
                "currentProject": str(error.current_project),
                "currentSrt": str(error.current_srt),
            }
            self._emit(_postprocess_pipeline_error_event(
                error,
                original_project_path=Path(str(context.get("sourceProjectPath") or result.json_path)),
                original_srt_path=Path(str(context.get("sourceSrtPath") or result.srt_path)),
                can_retry=self.postprocess_retry_context is not None,
            ))
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        except Exception as error:  # noqa: BLE001 - retry boundary reports to the Launcher.
            self._emit({
                "type": "error",
                "code": file_error_code(error) or "postprocess_failed",
                "detail": str(error),
                "canRetry": True,
                "postprocessRunDirectory": str(self.postprocess_workspace_directory or ""),
                "originalProjectPath": str(context.get("sourceProjectPath") or result.json_path),
                "originalSrtPath": str(context.get("sourceSrtPath") or result.srt_path),
            })
            if self.worker is threading.current_thread():
                self.worker = None
            self.pump.flush()
            return
        self.result = replace(result, srt_path=auto_result.srt_path, json_path=auto_result.project_path)
        self.postprocess_translation_srt_path = auto_result.translated_srt_path
        self.postprocess_media_path = auto_result.media_path
        self.postprocess_retry_context = None
        self.postprocess_workspace_directory = auto_result.run_directory if auto_result.run_directory.is_dir() else auto_result.srt_path.parent
        self._emit({"type": "done", "result": {"srtPath": str(self.result.srt_path), "translatedSrtPath": str(self.postprocess_translation_srt_path or ""), "jsonPath": str(self.result.json_path), "htmlPath": str(self.result.html_path or ""), "rawPath": str(self.result.raw_path or ""), "videoPath": str(self.postprocess_media_path or ""), "postprocessRunDirectory": str(self.postprocess_workspace_directory or "")}})
        if self.worker is threading.current_thread():
            self.worker = None
        self.pump.flush()

    def _emit_postprocess_status(
        self,
        key: str,
        details: Mapping[str, int] | None = None,
        *,
        operation_id: str = "",
    ) -> None:
        self.pump.start()
        event: dict[str, object] = {"type": "postprocess_status", "key": key}
        if operation_id:
            event["operationId"] = operation_id
        if details:
            event.update(details)
        self._emit(event)

    def _emit_postprocess_stream(
        self, kind: str, text: str, batch: int, *, operation_id: str = "", attempt: int = 1
    ) -> None:
        if kind != "reset" and not text:
            return
        self.pump.start()
        event: dict[str, object] = {
            "type": "postprocess_stream",
            "kind": kind,
            "text": text,
            "batch": batch,
        }
        if operation_id:
            event["operationId"] = operation_id
        if attempt > 1:
            event["attempt"] = attempt
        self._emit(event)

    def _handle_postprocess_pipeline_event(self, event: Mapping[str, object]) -> None:
        run_directory = str(event.get("runDirectory") or "").strip()
        if run_directory:
            if task := TASK.get():
                self._remember_workspace(task)
            else:
                self.postprocess_workspace_directory = Path(run_directory).expanduser().resolve()
        payload = {"type": "postprocess_pipeline", **dict(event)}
        if TASK.get() is not None:
            payload.pop("runDirectory", None)
        self._emit(payload)
        stage = str(event.get("stage") or "")
        labels = {
            "match": "文稿匹配",
            "cleanup": "AI 口播整理",
            "replace": "固定替换",
            "proofread": "LLM 校对",
            "resegment": "重新断句",
            "combo": "AI 组合处理",
            "ocr": "OCR 字幕去重",
            "translate": "翻译",
            "burn": "烧录字幕",
        }
        step = labels.get(str(event.get("step") or ""), str(event.get("step") or "后处理"))
        if stage == "start":
            self._emit({"type": "log", "message": f"[后处理] 已开始，共 {event.get('total', 0)} 步"})
        elif stage == "step_start":
            if str(event.get("step") or "") == "burn":
                self._last_media_tool_log_at = 0.0
            self._emit({"type": "log", "message": f"[后处理 {event.get('index', '?')}/{event.get('total', '?')}] {step}：开始"})
        elif stage == "step_skipped":
            self._emit({"type": "log", "message": f"[后处理] {event.get('warning', '')}"})
        elif stage == "step_done":
            artifacts = " / ".join(
                name
                for name in (str(event.get("projectName") or ""), str(event.get("srtName") or ""), str(event.get("translatedSrtName") or ""), str(event.get("mediaName") or ""))
                if name
            )
            suffix = f"（{artifacts}）" if artifacts else ""
            self._emit({"type": "log", "message": f"[后处理 {event.get('index', '?')}/{event.get('total', '?')}] {step}：完成{suffix}"})
            for warning in event.get("warnings", ()):
                self._emit({"type": "log", "message": f"[后处理] {warning}"})
        elif stage == "done":
            artifacts = " / ".join(
                name
                for name in (str(event.get("projectName") or ""), str(event.get("srtName") or ""), str(event.get("translatedSrtName") or ""), str(event.get("mediaName") or ""))
                if name
            )
            skipped = event.get("skippedSteps") or []
            fallback = event.get("fallbackBatches") or 0
            details = []
            if skipped:
                details.append(f"跳过 {len(skipped)} 个失败的 AI 步骤")
            if fallback:
                details.append(f"重新断句有 {fallback} 批改用本地规则，请复核")
            summary = "部分完成，" + "，".join(details) if details else "全部完成"
            self._emit({"type": "log", "message": f"[后处理] {summary}：{artifacts}"})
            for warning in event.get("warnings") or []:
                self._emit({"type": "log", "message": f"[后处理报告] {warning}"})
            for comparison_path in event.get("comparisonPaths", ()):
                self._emit({"type": "log", "message": f"[后处理] 处理前后对比：{comparison_path}"})
        elif stage == "cancelled":
            self._emit({"type": "log", "message": "[后处理] 已取消；原始转写产物仍然保留。"})
        elif stage == "failed":
            self._emit({"type": "log", "message": "[后处理] 失败；原始转写产物和中间产物已保留。"})
        elif stage == "detail":
            key = str(event.get("key") or "")
            if key == "toolbox_status_burning":
                self._emit_media_tool_log(event)
            elif key in {"toolbox_status_llm_batch", "toolbox_status_ocr_frame"}:
                now = time.monotonic()
                current = event.get("current")
                total = event.get("total")
                if now - self._last_postprocess_progress_at >= 1.0 or current == total:
                    self._last_postprocess_progress_at = now
                    self._emit({"type": "log", "message": f"[后处理] {step} 进度 {current}/{total}"})

    def _local_runtime_main(
        self,
        repair: bool,
        model_cache_root: str,
        engine: str,
        cancel_event: Event,
    ) -> None:
        def on_progress(message: str, percent: int | None, stage: str) -> None:
            if cancel_event.is_set():
                return
            self._emit({
                "type": "localRuntimeProgress",
                "message": message,
                "percent": percent,
                "stage": stage,
            })
            self._emit({"type": "log", "message": f"[runtime] {message}"})

        try:
            status = install_local_runtime(
                on_event=on_progress,
                cancel_event=cancel_event,
                repair=repair,
                model_cache_root=model_cache_root,
                engine=engine,
            )
            if cancel_event.is_set():
                self._emit({"type": "localRuntimeCancelled"})
                return
            self._emit({"type": "localRuntimeReady", "runtime": status.to_payload()})
        except LocalRuntimeCancelled as error:
            if cancel_event.is_set():
                recover_local_runtime_install(engine)
                self._emit({"type": "localRuntimeCancelled"})
            else:
                self._emit({"type": "error", "code": "local_runtime_cancelled", "field": "model", "detail": str(error)})
        except (LocalRuntimeError, OSError) as error:
            recover_local_runtime_install(engine)
            if cancel_event.is_set():
                self._emit({"type": "localRuntimeCancelled"})
            else:
                self._emit({"type": "error", "code": "local_runtime_install_failed", "field": "model", "detail": str(error), "downloadHint": _download_error_hint(error), **failure_fields(error)})
        finally:
            self.pump.flush()

    def _ocr_runtime_main(
        self,
        repair: bool,
        runtime_root: str,
        cancel_event: Event,
    ) -> None:
        def on_progress(message: str, percent: int | None, stage: str) -> None:
            if cancel_event.is_set():
                return
            self._emit({
                "type": "ocrRuntimeProgress",
                "message": message,
                "percent": percent,
                "stage": stage,
            })
            self._emit({"type": "log", "message": f"[ocr-runtime] {message}"})

        try:
            status = install_ocr_runtime(
                on_event=on_progress,
                cancel_event=cancel_event,
                repair=repair,
                runtime_root=runtime_root,
            )
            if cancel_event.is_set():
                self._emit({"type": "ocrRuntimeCancelled"})
                return
            self._emit({
                "type": "ocrRuntimeReady",
                "runtime": status.to_payload(),
                "models": ocr_models_payload(status),
            })
        except OcrRuntimeCancelled as error:
            if cancel_event.is_set():
                recover_ocr_runtime_install(runtime_root)
                self._emit({"type": "ocrRuntimeCancelled"})
            else:
                self._emit({"type": "error", "code": "ocr_runtime_cancelled", "field": "ocrModel", "detail": str(error)})
        except (OcrRuntimeError, OSError) as error:
            recover_ocr_runtime_install(runtime_root)
            if cancel_event.is_set():
                self._emit({"type": "ocrRuntimeCancelled"})
            else:
                self._emit({"type": "error", "code": "ocr_runtime_install_failed", "field": "ocrModel", "detail": str(error), "downloadHint": _download_error_hint(error), **failure_fields(error)})
        finally:
            self.pump.flush()

    def _local_prepare_main(
        self,
        model: ModelConfig,
        model_path: str,
        device: str,
        forced_aligner: str,
        model_cache_root: str,
        cancel_event: Event,
    ) -> None:
        def on_event(message: str) -> None:
            if not cancel_event.is_set():
                progress = model_worker_progress(message)
                self._emit({"type": "log", "message": progress["message"] if progress else message})
                if progress or message.startswith(("[local]", "[hub]", "[aligner]")):
                    self._emit({"type": "modelProgress", **(progress or {"message": message})})

        def on_progress(progress: Mapping[str, object]) -> None:
            if cancel_event.is_set():
                return
            message = str(progress.get("message") or "")
            self._emit({"type": "modelProgress", **dict(progress)})
            if message:
                self._emit({"type": "log", "message": message})

        try:
            status = prepare_model(
                model,
                model_path=model_path,
                device=device,
                forced_aligner=forced_aligner,
                model_cache_root=model_cache_root,
                on_event=on_event,
                on_progress=on_progress,
                cancel_event=cancel_event,
            )
            if cancel_event.is_set():
                self._emit({"type": "localPrepareCancelled", "modelId": model.id})
                return
            if status.installed:
                attempt_marker(model, model_cache_root, model_path).unlink(missing_ok=True)
            self._emit({
                "type": "modelPrepared",
                "modelId": model.id,
                "status": local_model_payload(model, model_path, model_cache_root=model_cache_root) | {"status": status.status},
            })
        # Optional runtime setup failures are converted into a user-facing status.
        except Exception as error:  # noqa: BLE001
            if cancel_event.is_set():
                self._emit({"type": "localPrepareCancelled", "modelId": model.id})
            else:
                self._emit({"type": "error", "code": "local_prepare_failed", "field": "model", "detail": str(error), "downloadHint": _download_error_hint(error), **failure_fields(error)})
        finally:
            self.pump.flush()

    def _alignment_prepare_main(
        self,
        model_id: str,
        model_path: str,
        model_cache_root: str,
        use_managed_runtime: bool,
        cancel_event: Event,
    ) -> None:
        def on_event(message: str) -> None:
            if not cancel_event.is_set():
                progress = model_worker_progress(message)
                self._emit({"type": "log", "message": progress["message"] if progress else message})
                if progress or message.startswith(("[local]", "[hub]", "[aligner]")):
                    self._emit({"type": "alignmentModelProgress", **(progress or {"message": message})})

        try:
            if use_managed_runtime:
                prepare_alignment_model_in_runtime(
                    model_id=model_id,
                    model_path=model_path,
                    model_cache_root=model_cache_root,
                    on_event=on_event,
                    cancel_event=cancel_event,
                )
            else:
                prepare_alignment_model_in_process(
                    model_id=model_id,
                    model_path=model_path,
                    model_cache_root=model_cache_root,
                    on_event=on_event,
                    cancel_event=cancel_event,
                )
            if cancel_event.is_set():
                self._emit({"type": "alignmentPrepareCancelled", "modelId": model_id})
                return
            runtime = self._local_runtime_status(model_cache_root)
            status = inspect_alignment_model(
                model_id,
                model_path,
                model_cache_root=model_cache_root,
                runtime_available=True if use_managed_runtime else None,
                runtime_source="managed" if use_managed_runtime else "current",
                runtime_python=runtime.python_path if use_managed_runtime else "",
            )
            if status.installed:
                attempt_marker(alignment_model_by_id(model_id), model_cache_root, model_path).unlink(missing_ok=True)
            self._emit({
                "type": "alignmentModelPrepared",
                "modelId": model_id,
                "status": status.to_payload(),
            })
        except Exception as error:  # noqa: BLE001 - optional runtime boundary
            if cancel_event.is_set():
                self._emit({"type": "alignmentPrepareCancelled", "modelId": model_id})
            else:
                self._emit({
                    "type": "error",
                    "code": "alignment_prepare_failed",
                    "downloadHint": _download_error_hint(error),
                    "field": "alignmentModel",
                    "detail": str(error),
                })
        finally:
            self.pump.flush()

    def _emit(self, event: Mapping[str, object]) -> None:
        result = event.get("result")
        if event.get("type") == "done" and isinstance(result, Mapping):
            count = _delivered_cue_count(result.get("srtPath"))
            if count is not None:
                event = {**event, "result": {**result, "segmentCount": count}}
        if task := TASK.get():
            kind = event.get("type")
            if kind in {"localRuntimeReady", "ocrRuntimeReady", "modelPrepared", "alignmentModelPrepared"}:
                task.update("complete", state="succeeded")
            elif kind in {"localRuntimeCancelled", "ocrRuntimeCancelled", "localPrepareCancelled", "alignmentPrepareCancelled"}:
                task.finish_if_active("cancelled")
            elif kind == "error":
                task.finish_if_active("cancelled" if task.cancel.is_set() else "failed")
            snapshot = task.ledger.snapshot(task.id) if kind == "error" else None
            event = {"taskId": task.id, "taskKind": task.kind, **event}
            if kind == "error" and snapshot is not None:
                # Workspace files aren't committed output and must never be
                # activated through the generic open-original action.
                event = {key: value for key, value in event.items() if key not in {
                    "originalProjectPath", "originalSrtPath", "postprocessRunDirectory",
                }}
                if event.get("code") == "alignment_output_incomplete":
                    event["code"] = "alignment_workspace_incomplete"
                    event.pop("detail", None)  # The raw error refers to a public output folder.
                event = {**event, "canRetry": snapshot["canResume"], "taskState": snapshot["state"],
                         "billingUnknown": snapshot["billingUnknown"]}
        if event.get("type") == "error":
            if event.get("code") in {"postprocess_failed", "transcription_failed"}:
                code = file_error_code(str(event.get("detail") or ""))
                if code:
                    event = {**event, "code": code}
            if event.get("code") in {"file_path_too_long", "intermediate_path_too_long"}:
                event = {**event, "canRetry": False}
            event = {**event, "errorContext": error_context(event.get("errorContext"))}
        if self._log_sink is not None:
            # Step receipts belong to the live result, not the flattened daily log.
            if event.get("type") == "postprocess_pipeline" and "aiReceipt" in event:
                self._log_sink.append({k: v for k, v in event.items() if k != "aiReceipt"})
            else:
                self._log_sink.append(event)
        self.pump.enqueue(event)

    def handle_drop_paths(
        self, paths: Sequence[str], *, file_count: int | None = None, target_id: str | None = None,
    ) -> None:
        """Route native drops with the same batch/target facts as browser drops."""
        nonempty_paths = [path for path in paths if path]
        media_paths = [path for path in paths if path and _route_dropped_path(path).get("type") == "dropMedia"]
        if file_count is None and target_id is None and len(media_paths) > 1 and len(media_paths) == len(nonempty_paths):
            self._emit({"type": "dropMediaBatch", "paths": media_paths})
            self.pump.flush()
            return
        count = len(paths) if file_count is None else max(0, file_count)
        for path in paths:
            if path:
                event = _route_dropped_path(path)
                if file_count is not None or target_id is not None:
                    event = {**event, "fileCount": count, "targetId": target_id or ""}
                self._emit(event)
                self.pump.flush()


def _download_error_hint(error: BaseException) -> dict[str, str]:
    """Diagnose only recognizable failures; pip temp/cache and target can be on different disks."""
    cause: BaseException | None = error
    seen: set[int] = set()
    while cause is not None and id(cause) not in seen:
        seen.add(id(cause))
        if isinstance(cause, OSError) and (cause.errno == errno.ENOSPC or getattr(cause, "winerror", None) in {39, 112}):
            hint = {"reason": "disk"}
            if isinstance(cause.filename, str) and os.path.isabs(cause.filename):
                hint["path"] = cause.filename
            return hint
        cause = cause.__cause__ or cause.__context__
    detail = str(error)
    if re.search(r"no space left on device|not enough space on the disk|\bENOSPC\b|\[(?:Errno 28|WinError (?:39|112))\]|磁盘空间不足", detail, re.I):
        return {"reason": "disk"}
    if isinstance(error, (TimeoutError, ConnectionError)) or re.search(
        r"timed?\s*out|connection (?:reset|refused|aborted)|network is unreachable|连接超时|连接被重置", detail, re.I
    ):
        return {"reason": "network"}
    return {}


def _open_script_match_review(root: Path, review: ScriptMatchReview) -> None:
    import webview

    page = root / "web" / "launcher" / "script-match-review" / "index.html"
    if not page.is_file():
        raise OSError("Script match review page is missing.")
    window: Window | None = None

    def pick() -> Path | None:
        if window is None or not _FILE_DIALOG_LOCK.acquire(blocking=False):
            raise ValueError(ui_message(review.lang, zh="文件选择窗口正在使用。",
                                        en="A file dialog is already open.", traditional="檔案選擇視窗已開啟。",
                                        ja="ファイル選択画面がすでに開いています。"))
        try:
            suffix = "reviewed" if review.lang == "en" else "文稿核对"
            selected = window.create_file_dialog(
                SAVE_DIALOG, directory=str(review.source.parent),
                save_filename=f"{review.source.stem}.{suffix}.mosp", file_types=("MOSP (*.mosp)",),
            )
            return Path(selected[0]) if selected else None
        finally:
            _FILE_DIALOG_LOCK.release()

    title = ui_message(review.lang, zh="MAW 文稿匹配对照", en="MAW Script Match Review",
                       traditional="MAW 文稿比對核對", ja="MAW 原稿照合レビュー")
    window = webview.create_window(
        title, url=page.resolve().as_uri(), js_api=ScriptMatchReviewApi(review, pick),
        width=1240, height=830, min_size=(480, 520), background_color="#1c1c20", text_select=True,
    )
    if window is None:
        raise RuntimeError("Could not open the script match review window.")


def _pick_cocoa_burn_path(window: Window, name: str, directory: Path, lang: str) -> str | None:
    import AppKit
    from Foundation import NSURL
    from PyObjCTools import AppHelper

    result: Future[str | None] = Future()

    def present() -> None:
        try:
            parent = window.native
            if parent.attachedSheet() is not None:
                raise BurnDialogBusy
            if parent.isMiniaturized():
                parent.deminiaturize_(None)
                parent.makeKeyAndOrderFront_(None)
            panel = AppKit.NSSavePanel.savePanel()
            panel.setTitle_(ui_message(lang, zh="保存烧录视频", en="Save Burned Video",
                                       traditional="儲存燒錄影片", ja="字幕を焼き込んだ動画を保存"))
            panel.setDirectoryURL_(NSURL.fileURLWithPath_(str(directory)))
            panel.setNameFieldStringValue_(name)

            def complete(response: int) -> None:
                try:
                    path = str(panel.URL().path()) if response == AppKit.NSModalResponseOK else None
                    panel.orderOut_(None)
                except Exception as error:
                    result.set_exception(error)
                else:
                    result.set_result(path)

            panel.beginSheetModalForWindow_completionHandler_(parent, complete)
        except Exception as error:
            result.set_exception(error)

    # Only the BurnHost request thread waits. Cocoa keeps its normal event loop.
    AppHelper.callAfter(present)
    return result.result()


def _pick_burn_target(window: Window, name: str, source: Path, lang: str, *, api: LauncherApi | None = None) -> BurnDestination | None:
    if not _FILE_DIALOG_LOCK.acquire(blocking=False):
        raise BurnDialogBusy
    try:
        sample = api._sample_session_dir if api is not None else None
        directory = source.parent
        if sample is not None and directory.resolve() == sample.directory.resolve():
            directory = Path.home()
        window.show()
        if getattr(window.gui, "__name__", "") == "webview.platforms.cocoa":
            path = _pick_cocoa_burn_path(window, name, directory, lang)
        else:
            selected = window.create_file_dialog(SAVE_DIALOG, directory=str(directory),
                                                 save_filename=name, file_types=("MP4 (*.mp4)",))
            path = selected[0] if selected else None
        if not path:
            return None
        target = BurnDestination.capture(Path(path), source)
        if target.original is not None:
            # The picker reports a path, with no identity or overwrite decision.
            # Confirm the captured file explicitly, including on GTK backends.
            title = ui_message(lang, zh="覆盖视频？", en="Overwrite video?",
                               traditional="覆寫影片？", ja="動画を上書きしますか？")
            path_label = repr(str(target.path))
            message = ui_message(lang, zh="是否覆盖已有文件 {path}？",
                                 en="Overwrite the existing file {path}?",
                                 traditional="是否覆寫現有檔案 {path}？",
                                 ja="既存のファイル {path} を上書きしますか？").format(path=path_label)
            if window.create_confirmation_dialog(title, message) is not True:
                return None
            target.validate()
        return target
    finally:
        _FILE_DIALOG_LOCK.release()


def _launcher_url_matches(current: str | None, expected: str | None) -> bool:
    if not current or not expected:
        return False
    if current == expected:
        return True
    # WebView2 exposes the display form of System.Uri, which may unescape
    # spaces in file paths. Keep loopback URLs and all other URLs exact.
    current_url, expected_url = urlsplit(current), urlsplit(expected)
    return (
        current_url.scheme == expected_url.scheme == "file"
        and current_url.netloc == expected_url.netloc
        and current_url.query == expected_url.query
        and current_url.fragment == expected_url.fragment
        and unquote(current_url.path, errors="strict") == unquote(expected_url.path, errors="strict")
    )


def run_app(
    *, debug: bool = False, devtools: bool = False, server_port: int | None = None, webview_editor: bool = True,
    startup_media: Path | None = None,
) -> None:
    import webview

    if sys.platform == "win32":
        from maw.webview_startup import require_webview2

        require_webview2()

    # pywebview opens DevTools automatically in debug mode when this setting is
    # enabled. Keep debug mode and automatic DevTools opening independently
    # controllable so normal development does not force an extra window.
    webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = devtools
    paths = default_paths()
    # 事件流与进程内 print/traceback 共用同一个 sink：单锁单文件。
    log_sink = LocalLogSink()
    log_sink.write_text("MAW v" + _app_version(paths), label="session")
    # bundle 是构建产物（不入库）：加载 launcher 页面前确保与源码一致，必要时
    # 自动重建。合成路径（测试用的临时 LauncherPaths）没有 web/ 源码树，跳过。
    if (paths.root / "web").is_dir():
        try:
            ensure_bundle(paths.root, "launcher", allow_build=not getattr(sys, "frozen", False))
        except BundlePreflightError as error:
            log_sink.write_text(str(error), label="session")
            raise SystemExit(f"MAW Launcher 无法启动：{error}") from error
    ledger = TaskLedger(default_app_data_root() / "launcher-tasks-v1")
    api = LauncherApi(
        paths=paths, default_server_port=server_port, log_sink=log_sink, webview_editor=webview_editor,
        editor_debug=debug, editor_devtools=devtools, task_ledger=ledger, startup_media=startup_media,
    )
    install_stdio_tee(log_sink)
    launcher_url = paths.launcher_html.resolve().as_uri()
    config = effective_config(paths.env_path)
    title = _launcher_title(config.gui_lang)
    window = webview.create_window(
        title,
        url=launcher_url,
        js_api=api,
        width=1080,
        height=880,
        min_size=(760, 640),
        background_color="#f4f4f5" if config.theme == "light" else "#1c1c20",
        text_select=True,
    )
    if window is not None:
        # Keep native pairing prompts bound to the same window as the URL check.
        api.window_getter = lambda: window
        api._native_burn_picker = partial(_pick_burn_target, window, api=api)
        api._frame = WindowFrame(window, config.window_style, config.theme, flush_top=True)
        api._frame.bind_close(api.shutdown)
        window.events.before_show += api._frame.prepare

        def _prepare_drop() -> None:
            if sys.platform == "win32":
                api._webview2_drop = _bind_webview2_drop(window, launcher_url)

        window.events.before_show += _prepare_drop

        def _on_loaded() -> None:
            api.pump.start()
            # pywebview clears its DOM listeners when the page reloads.
            if not api._webview2_drop and _trusted_launcher_page():
                bind_launcher_drop(window, api)

        def _trusted_launcher_page() -> bool:
            # pywebview may serve a file through its private loopback server.
            current = window.get_current_url()
            return window.original_url == launcher_url and _launcher_url_matches(
                str(current) if current else None, window.real_url
            )

        api._trusted_launcher_source = _trusted_launcher_page
        window.events.loaded += _on_loaded
    icon = _launcher_icon_path()
    handler = None
    if sys.platform == "win32":
        from maw.webview_startup import InitializationLogHandler

        def report_initialization_failure() -> None:
            import ctypes

            ctypes.windll.user32.MessageBoxW(
                None,
                "WebView2 初始化失败。请检查或重新安装 Microsoft Edge WebView2 Runtime。\n"
                f"详细错误可查看日志目录（如日志成功写入）：{log_sink.directory}\n\n"
                "https://developer.microsoft.com/microsoft-edge/webview2/",
                "MAW 启动失败", 0x10,
            )

        handler = InitializationLogHandler(log_sink, report_initialization_failure)
        logging.getLogger("pywebview").addHandler(handler)
    try:
        webview.start(
            debug=debug or devtools,
            icon=str(icon) if icon.exists() else None,
            **({"gui": "edgechromium"} if sys.platform == "win32" else {}),
        )
    finally:
        if handler is not None:
            logging.getLogger("pywebview").removeHandler(handler)


def _bind_webview2_drop(window, launcher_url: str) -> bool:
    """Read native files directly, without pywebview serializing the entire drop document."""

    def receive(_sender, args) -> None:
        try:
            # Share pywebview's event envelope. Its DOM dispatcher ignores this
            # private node, and we can correlate late replies even after reload.
            message = json.loads(args.get_WebMessageAsJson())
            if not isinstance(message, list) or len(message) != 3 or message[0] != "pywebviewEventHandler":
                return
            _, payload, request_id = message
            if not isinstance(request_id, str) or not request_id or len(request_id) > 64:
                return
            if json.loads(payload) != {"nodeId": "maw-launcher-drop", "event": {"type": "maw-launcher-drop"}}:
                return
            if (
                window.original_url != launcher_url
                or not _launcher_url_matches(str(args.Source), window.real_url)
                or not _launcher_url_matches(str(view.Source), window.real_url)
            ):
                return
            files = list(args.get_AdditionalObjects() or ())
            paths = [str(item.Path) for item in files if type(item).__name__ == "CoreWebView2File"]
            if len(paths) != len(files) or not all(Path(path).is_absolute() for path in paths):
                paths = []
            reply = {"type": "maw-launcher-drop", "requestId": request_id, "paths": paths}
            view.CoreWebView2.PostWebMessageAsJson(json.dumps(reply))
        except Exception:
            # The view can close during a drop. The page times out a missing reply.
            return

    try:
        view = window.native.webview
        view.WebMessageReceived += receive
    except (AttributeError, TypeError):
        return False
    return True


def bind_launcher_drop(window: object | None, api: LauncherApi) -> None:
    if window is None:
        return
    try:
        from webview.dom import DOMEventHandler
    except ImportError:
        return

    def on_drop(event: Mapping[str, object]) -> None:
        paths = _drop_paths_from_event(event)
        api.handle_drop_paths(
            paths,
            file_count=_drop_file_count_from_event(event),
            target_id=_drop_target_id_from_event(event),
        )

    window.dom.document.events.drop += DOMEventHandler(on_drop, True, True)


@dataclass(frozen=True, slots=True)
class PreflightError(Exception):
    field: str
    code: str
    message: str
    postprocess_step: str = ""

    def as_result(self) -> dict[str, object]:
        result = _error_result(self.field, self.code, self.message)
        if self.postprocess_step:
            result["postprocessStep"] = self.postprocess_step
        return result


def _segmentation_option(
    payload: Mapping[str, object],
    *,
    field: str,
    label: str,
    minimum: int,
) -> str:
    text = str(payload.get(field) or "").strip()
    if not text:
        return ""
    try:
        value = int(text)
    except (TypeError, ValueError) as error:
        raise PreflightError(field, "segmentation_invalid", f"{label}必须是整数。") from error
    if value < minimum:
        raise PreflightError(field, "segmentation_invalid", f"{label}不能小于 {minimum}。")
    return str(value)


def _match_step_symbols(env_path: Path, key: str) -> list[str]:
    """读取共享后处理 plan 里 match 步骤的符号列表配置。"""
    plan = load_postprocess_plan(env_path)
    steps = plan.get("steps")
    values: list[str] = []
    if isinstance(steps, Sequence) and not isinstance(steps, (str, bytes)):
        for step in steps:
            if isinstance(step, Mapping) and step.get("id") == "match":
                value = step.get(key)
                if isinstance(value, Sequence) and not isinstance(value, (str, bytes)):
                    values = [str(item) for item in value if str(item)]
                break
    return values


def _transcribe_strip_tail_punct(env_path: Path) -> str:
    """Derive transcription tail-strip set from the shared 断句符号 settings.

    The ⚙️ settings section edits the same postprocess plan (`match` step) as
    the 文稿匹配 toolbox.  Symbols configured as break symbols are stripped
    from cue tails unless listed as preserved; only single-character symbols
    participate (rstrip works per character).
    """
    extra = _match_step_symbols(env_path, "extraSplitPunctuation")
    preserved = set(_match_step_symbols(env_path, "preservePunctuation"))
    return "".join(symbol for symbol in extra if len(symbol) == 1 and symbol not in preserved)


def _transcribe_extra_strong_punct(env_path: Path) -> str:
    """Derive the transcription strong-punct set from the shared 断句符号 settings."""
    return "".join(_match_step_symbols(env_path, "extraSplitPunctuation"))


def _linked_hotwords(payload):
    """Resolve the reviewed library once per run, including all batch items."""
    if "hotwordScope" not in payload:
        return payload
    from maw.assistant_memory import hotword_scope, scoped_library, selected_references

    try:
        scope = hotword_scope(payload["hotwordScope"])
        library = selected_references({"hotwords": payload.get("hotwordRevision")}).get("hotwords", "")
    except ValueError as error:
        raise PreflightError("topicWordsOpen", "topic_words_invalid", "请打开「专题热词」重新核对词库和本期补充词。") from error
    words = [line.split("|", 1)[0].strip() for line in scoped_library(library, scope).splitlines()]
    resolved = {**payload, "hotwordScope": scope}
    if isinstance(payload.get("multiAsr"), dict):
        plan = payload["multiAsr"]
        combined = dict.fromkeys([*_shared_asr_words(plan), *words])
        resolved["multiAsr"] = {**plan, "hotwords": "\n".join(combined)}
    else:
        provider = provider_by_id(str(payload.get("providerId") or "qwen"))
        requested = payload.get("modelId")
        model = next((m for m in provider.models if requested in (m.id, m.label)), provider.models[0])
        resolved = _with_recognition_words(resolved, provider, model, words)
    return resolved


def _shared_asr_words(plan):
    raw = plan.get("hotwords", "") if isinstance(plan, dict) else ""
    if not isinstance(raw, str) or len(raw) > 2000:
        raise PreflightError("model", "multi_asr_invalid", "参考热词最多 2000 字。")
    words = tuple(dict.fromkeys(word.strip() for word in re.split(r"[,，、;；\n]", raw) if word.strip()))
    if len(words) > 100 or any(len(word) > 80 for word in words):
        raise PreflightError("model", "multi_asr_invalid", "热词最多 100 个，每个不超过 80 字符。")
    return words


def _with_recognition_words(payload, provider, model, terms):
    """Merge the shared list into one model's request, without sharing provider-specific data."""
    if not terms:
        return payload
    if provider.id == "qwen" and model.supports_hotwords:
        if str(payload.get("qwenAudioHotwordsMode") or "").strip().lower() == "file":
            return payload  # The CLI accepts inline words or a file, never both.
        key = "qwenAudioHotwords"
    elif provider.id == "soniox" and model.supports_context:
        key = "sonioxContextTerms"
    elif model.supports_keywords:
        key = "mossKeyterms" if provider.id == "moss" else "openaiKeywords"
    else:
        return payload
    current = str(payload.get(key) or "").strip().splitlines()
    if key == "qwenAudioHotwords":
        from maw.qwen_audio import split_qwen_audio_hotwords
        existing = {re.sub(r"\s*[:：]\s*[0-9]+$", "", word) for word in split_qwen_audio_hotwords("\n".join(current))}
        terms = [word for word in terms if word not in existing]
    return {**payload, key: "\n".join(dict.fromkeys([*current, *terms]))}


def saved_recognition_request(provider_id, model_id, env_path, *, media, output, shared=None, terms=()):
    """Only use the selected model's own saved settings. Never forward the primary service's key or URL."""
    provider = next((p for p in PROVIDERS if p.id == provider_id and not p.hidden and p.id != "deepseek"), None)
    model = next((m for m in provider.models if m.id == model_id and not m.hidden), None) if provider else None
    if not provider or not model:
        raise PreflightError("model", "multi_asr_invalid", "请选择可用的转写模型。")
    config = effective_config(env_path)
    payload = {"providerId": provider.id, "modelId": model.id, "mediaPath": str(media), "srtPath": str(output),
               "region": config.region, "workspaceId": config.workspace_id, "generateKeyframes": False,
               "localModelPath": _local_model_paths_config(env_path).get(model.id, "") if provider.kind == "local" else ""}
    if shared:
        for name in ("audioTrack", "audioTrackCount", "defaultAudioTrack", "testRun", "lengthLimit", "maxLen",
                     "minLen", "gapSplit", "minWords", "maxWords", "uiLanguage", "device"):
            if name in shared:
                payload[name] = shared[name]
        if provider.id == shared.get("providerId"):
            for name in ("region", "workspaceId", "apiKey", "openaiBaseUrl"):
                if name in shared:
                    payload[name] = shared[name]
        if shared.get("language") in {value for value, _ in (model.languages or provider.languages)}:
            payload["language"] = shared["language"]
    return _request_from_payload(_with_recognition_words(payload, provider, model, terms), env_path)


def _recognition_plan(payload, request, env_path):
    from maw.asr_consensus import MAX_SOURCES, RecognitionPlan

    plan = payload.get("multiAsr")
    if plan is None:
        return None
    invalid = PreflightError("model", "multi_asr_invalid", f"请确认 2–{MAX_SOURCES} 个不同模型及其转写费用。")
    if not isinstance(plan, dict) or plan.get("confirmed") is not True:
        raise invalid
    models = plan.get("models")
    if not isinstance(models, list) or not 1 <= len(models) < MAX_SOURCES:
        raise invalid
    words = _shared_asr_words(plan)
    others = []
    seen = {(request.provider, request.engine, request.model)}
    for spec in models:
        if not isinstance(spec, dict) or set(spec) != {"providerId", "modelId"}:
            raise invalid
        try:
            other = saved_recognition_request(spec["providerId"], spec["modelId"], env_path, media=request.media_path,
                                              output=request.srt_path, shared=payload, terms=words)
        except PreflightError as error:
            raise PreflightError("model", "multi_asr_invalid", f"ASR {len(others)+2} · {error.message}") from error
        key = (other.provider, other.engine, other.model)
        if key in seen:
            raise invalid
        seen.add(key)
        others.append(other)
    referee = None
    if plan.get("referee") != "off":
        preset = next((item for item in POSTPROCESS_PRESETS if item.id == plan.get("referee")), None)
        if not preset:
            raise invalid
        values = _postprocess_values(env_path, preset.env_prefix)
        referee = LlmSettings(preset.id, values["apiKey"], values["baseUrl"] or preset.base_url,
                              values["model"] or preset.model, _postprocess_reasoning_mode({}, values))
        if not referee.matches_preview(plan):
            raise PreflightError("model", "llm_config_changed", "AI 配置已更新，请确认后重试。")
        if (not referee.base_url or not referee.model or (referee.api_key and api_key_error_code(referee.api_key))
                or (not referee.api_key and _postprocess_api_key_required(preset.id, referee.base_url))):
            raise PreflightError("model", "multi_asr_invalid", "请先在 AI 模型设置中配置用于判断分歧的模型。")
    return RecognitionPlan(tuple(others), referee, words)


def _output_plan(raw: object, burn: bool) -> dict:
    """One final burn, even when automatic post-processing was off."""
    plan = normalize_plan(raw)
    if not plan["enabled"]:
        plan = normalize_plan(None)
    for step in plan["steps"]:
        if step["id"] == "burn":
            step["enabled"] = burn
    plan["enabled"] = bool(enabled_steps(plan))
    return plan


def _request_from_payload(payload: Mapping[str, object], env_path: Path, *, batch: bool = False) -> TranscriptionRequest:
    media_text = str(payload.get("mediaPath") or "").strip()
    srt_text = str(payload.get("srtPath") or "").strip()
    media = Path(media_text).expanduser()
    srt = Path(srt_text).expanduser()
    test_run = bool(payload.get("testRun"))
    if test_run:
        srt = with_test_suffix(srt)
    provider = provider_by_id(str(payload.get("providerId") or "qwen"))
    if provider.id == "deepseek":
        raise PreflightError(
            "provider",
            "deepseek_transcribe_unsupported",
            "🐳 蓝色大肥鱼的语音识别只回纯文本（无时间码），做不了字幕！请在「AI处理」中使用它来翻译。",
        )
    requested_model = str(payload.get("modelId") or "")
    model = next(
        (item for item in provider.models if requested_model in (item.id, item.label)),
        provider.models[0],
    )
    if payload.get("multiAsr") is not None:
        # A billed comparison may only use the exact services the user confirmed.
        if (provider.hidden or provider.id != payload.get("providerId")
                or model.hidden or model.id != requested_model):
            raise PreflightError("model", "multi_asr_invalid", "基准转写模型不可用，请重新选择并核对。")
        payload = _with_recognition_words(payload, provider, model, _shared_asr_words(payload["multiAsr"]))
    custom_model = ""
    custom_base_url = ""
    if provider.id == "openai":
        stored_openai = load_env(env_path)
        if model.id == OPENAI_ASR_MODEL_ID:
            custom_model = (
                str(payload.get("openaiModel") or "").strip()
                or (os.environ.get("MAW_OPENAI_ASR_MODEL") or stored_openai.get("MAW_OPENAI_ASR_MODEL", "")).strip()
            )
        else:
            custom_model = model.id
        custom_base_url = (
            str(payload.get("openaiBaseUrl") or "").strip()
            or (os.environ.get("MAW_OPENAI_ASR_BASE_URL")
                or stored_openai.get("MAW_OPENAI_ASR_BASE_URL", OPENAI_ASR_DEFAULT_BASE_URL)).strip()
        )
        if model.id != OPENAI_ASR_MODEL_ID:
            custom_model = openai_model_for_base_url(custom_base_url, custom_model)
        if model.id == OPENAI_ASR_MODEL_ID and not custom_model:
            raise PreflightError("openaiModel", "custom_asr_model_missing", "请填写自定义 ASR 模型名。")
        if not custom_base_url:
            raise PreflightError("openaiBaseUrl", "custom_asr_base_url_missing", "请填写自定义 ASR Base URL。")
        if is_deepseek_base_url(custom_base_url):
            raise PreflightError(
                "openaiBaseUrl",
                "deepseek_transcribe_unsupported",
                "🐳 蓝色大肥鱼的语音识别只回纯文本（无时间码），做不了字幕！请在「AI处理」中使用它来翻译。",
            )
    openai_prompt = ""
    openai_keywords: tuple[str, ...] = ()
    openai_diarize = False
    if provider.id == "openai":
        if model.supports_prompt:
            openai_prompt = str(payload.get("openaiPrompt") or "").strip()
        if model.supports_keywords:
            raw_keywords = str(payload.get("openaiKeywords") or "")
            openai_keywords = tuple(
                keyword.strip()
                for keyword in raw_keywords.splitlines()
                if keyword.strip()
            )
            if any("<" in keyword or ">" in keyword for keyword in openai_keywords):
                raise PreflightError(
                    "openaiKeywords",
                    "openai_keywords_invalid",
                    "OpenAI Keywords 不能包含 < 或 >。",
                )
        if model.supports_diarization:
            if is_openrouter_base_url(custom_base_url):
                raise PreflightError(
                    "model",
                    "openai_diarize_openrouter_unsupported",
                    "OpenRouter 不支持 gpt-4o-transcribe-diarize，请改用 OpenAI 官方 Base URL。",
                )
            openai_diarize = True
    moss_keyterms: tuple[str, ...] = ()
    if provider.id == "moss" and model.supports_keywords:
        raw_keyterms = str(payload.get("mossKeyterms") or "")
        moss_keyterms = tuple(
            keyterm.strip()
            for keyterm in raw_keyterms.splitlines()
            if keyterm.strip()
        )
        # keyterms 官方限制（提交前拦截，避免任务建好才被 400 打回）。
        if len(moss_keyterms) > MAX_KEYTERMS:
            raise PreflightError(
                "mossKeyterms",
                "moss_keyterms_too_many",
                f"MOSS keyterms 最多 {MAX_KEYTERMS} 个（当前 {len(moss_keyterms)} 个）；请删减后再试。",
            )
        for keyterm in moss_keyterms:
            if len(keyterm) > MAX_KEYTERM_CHARS:
                raise PreflightError(
                    "mossKeyterms",
                    "moss_keyterm_too_long",
                    f"MOSS keyterm 不能超过 {MAX_KEYTERM_CHARS} 字符：「{keyterm[:MAX_KEYTERM_CHARS]}…」请拆分或精简。",
                )
    api_key = str(payload.get("apiKey") or "").strip() or api_key_for_provider(provider.id, env_path)
    region = str(payload.get("region") or "beijing") if provider.id == "qwen" else ""
    workspace_id = str(payload.get("workspaceId") or "").strip()
    runtime_python = ""
    if not media_text or not media.exists():
        raise PreflightError("mediaPath", "media_not_found", "Media file does not exist.")
    if not srt_text or not srt.name:
        raise PreflightError("srtPath", "output_missing", "SRT output path is required.")
    raw_audio_track_count = payload.get("audioTrackCount")
    audio_track_count = (
        raw_audio_track_count
        if isinstance(raw_audio_track_count, int)
        and not isinstance(raw_audio_track_count, bool)
        and raw_audio_track_count >= 0 else None
    )
    if audio_track_count == 0:
        raise PreflightError("mediaPath", "audio_tracks_missing", "No audio tracks were found in this media.")
    audio_track = _payload_audio_track(payload, field="audioTrack")
    if audio_track is None:
        raise PreflightError(
            "audioTrack",
            "audio_track_invalid",
            "音频轨道必须是非负整数。",
        )
    raw_default_audio_track = payload.get("defaultAudioTrack")
    default_audio_track = (
        None
        if raw_default_audio_track is None or not str(raw_default_audio_track).strip()
        else _payload_audio_track(payload, field="defaultAudioTrack")
    )
    if (
        raw_default_audio_track is not None
        and str(raw_default_audio_track).strip()
        and default_audio_track is None
    ):
        raise PreflightError(
            "defaultAudioTrack",
            "audio_track_invalid",
            "默认音频轨道必须是非负整数。",
        )
    max_len = _segmentation_option(payload, field="maxLen", label="最大字数", minimum=1)
    min_len = _segmentation_option(payload, field="minLen", label="短句合并阈值", minimum=1)
    max_words = _segmentation_option(payload, field="maxWords", label="英文最大单词数", minimum=1)
    min_words = _segmentation_option(payload, field="minWords", label="英文短句合并阈值（单词）", minimum=1)
    gap_split = _segmentation_option(payload, field="gapSplit", label="停顿切句阈值", minimum=0)
    strip_tail_punct = _transcribe_strip_tail_punct(env_path)
    extra_strong_punct = _transcribe_extra_strong_punct(env_path)
    if max_len and min_len and int(max_len) < int(min_len):
        raise PreflightError(
            "maxLen",
            "segmentation_invalid",
            "最大字数不能小于短句合并阈值。",
        )
    if max_words and min_words and int(max_words) < int(min_words):
        raise PreflightError(
            "maxWords",
            "segmentation_invalid",
            "英文最大单词数不能小于英文短句合并阈值。",
        )
    local_model_path = str(payload.get("localModelPath") or "").strip()
    device = str(payload.get("device") or "auto").strip().lower()
    model_cache_root = ""
    firered_punc = "ct-punc"
    if provider.kind == "local" and model.engine == "firered":
        firered_punc = (
            "none"
            if str(payload.get("fireredPunc") or "ct-punc").strip().casefold() == "none"
            else "ct-punc"
        )
    if provider.kind == "local":
        model_cache_root = effective_config(env_path).model_cache_root
        local_status = inspect_local_model(
            model,
            local_model_path,
            model_cache_root=model_cache_root,
        )
        if local_status.status == "path_invalid":
            raise PreflightError("localModelPath", "local_model_path_invalid", local_status.detail)
        if local_status.status == "path_mismatch":
            raise PreflightError("localModelPath", "local_model_path_mismatch", local_status.detail)
        if local_status.status == "runtime_missing":
            raise PreflightError("model", "local_runtime_missing", local_status.detail)
        if local_status.status == "missing":
            raise PreflightError("model", "local_model_missing", local_status.detail)
        if local_status.status == "partial":
            raise PreflightError("model", "local_model_incomplete", local_status.detail)
        if local_model_path and local_status.status == "installed" and local_status.path:
            # Explicit cache roots may resolve to a snapshot; pass the checked
            # directory to the engine even if the UI refresh has not finished.
            local_model_path = local_status.path
        if model.engine == "firered" and firered_punc == "ct-punc":
            _ctc_ready, punc_ready = firered_components_ready(
                model,
                local_model_path,
                model_cache_root=model_cache_root,
            )
            if not punc_ready:
                raise PreflightError(
                    "model",
                    "local_model_incomplete",
                    "FireRedASR2 的 FunASR ct-punc 尚未准备，请选择“不使用”或先下载 ct-punc。",
                )
        runtime_python = local_status.runtime_python
        allowed_devices = {"auto", "cpu", "cuda"}
        if sys.platform == "darwin" and model.engine == "qwen-asr":
            allowed_devices.add("mps")
        if device not in allowed_devices:
            raise PreflightError(
                "device", "local_model_path_invalid",
                "设备必须是 auto、cpu、cuda 或 mps。" if "mps" in allowed_devices
                else "设备必须是 auto、cpu 或 cuda。",
            )
    if provider.requires_api_key:
        key_error = api_key_error_code(api_key)
        if key_error:
            raise PreflightError("apiKey", key_error, ERROR_MESSAGES[key_error])
    if provider.id == "qwen" and region == "singapore" and not workspace_id:
        raise PreflightError("workspaceId", "workspace_missing", "Workspace ID is required for Singapore region.")
    qwen_audio_context = (
        str(payload.get("qwenAudioContext") or "").strip()
        if provider.id == "qwen" and model.supports_context else ""
    )
    if len(qwen_audio_context) > 400:
        raise PreflightError(
            "qwenAudioContext",
            "context_too_long",
            "Qwen-Audio context is limited to 400 characters.",
        )
    soniox_context = None
    if provider.id == "soniox" and model.supports_context:
        try:
            soniox_context = build_soniox_context(
                general=str(payload.get("sonioxContextGeneral") or ""),
                text=str(payload.get("sonioxContextText") or ""),
                terms=str(payload.get("sonioxContextTerms") or ""),
                translation_terms=str(payload.get("sonioxContextTranslationTerms") or ""),
            )
        except SonioxContextError as error:
            raise PreflightError(error.field, error.code, str(error)) from error
    qwen_audio_hotwords_mode = str(payload.get("qwenAudioHotwordsMode") or "text").strip().lower()
    qwen_audio_hotwords_file = ""
    qwen_audio_hotwords = ""
    if model.supports_hotwords and qwen_audio_hotwords_mode == "file":
        hotwords_file_text = str(payload.get("qwenAudioHotwordsFile") or "").strip()
        hotwords_file = Path(hotwords_file_text).expanduser()
        if not hotwords_file.is_file() or hotwords_file.suffix.lower() != ".txt":
            raise PreflightError(
                "qwenAudioHotwordsFile",
                "hotwords_file_missing",
                "Qwen-Audio hotword source must be an existing .txt file.",
            )
        qwen_audio_hotwords_file = str(hotwords_file)
    elif model.supports_hotwords:
        qwen_audio_hotwords = str(payload.get("qwenAudioHotwords") or "").strip()
    auto_plan: dict[str, object] | None = None
    auto_llm_settings: dict[str, dict[str, str]] | None = None
    raw_auto_plan = payload.get("autoPostprocess")
    formats = payload.get("outputFormats")
    no_project = bool(payload.get("batchSrtOnly"))
    omit_srt = transcript = burn = False
    transcript_edits = None
    output_names = None
    if formats is not None:
        if not isinstance(formats, list) or not formats or any(
            not isinstance(item, str) or item not in {"mosp", "srt", "txt", "video"} for item in formats
        ):
            raise PreflightError("outputFormats", "outputs_invalid", "请至少选择一种有效的输出格式。")
        try:
            output_names = output_filenames(payload.get("outputNames", {}), formats, srt, batch=batch)
        except ValueError as error:
            raise PreflightError("outputFormats", "output_name_invalid", str(error)) from error
        no_project, omit_srt = "mosp" not in formats, "srt" not in formats
        transcript = "txt" in formats
        burn = "video" in formats and media.suffix.lower() in VIDEO_EXTENSIONS
        if no_project and omit_srt and not transcript and not burn:
            raise PreflightError("outputFormats", "video_required", "音频无法生成带字幕视频，请选择其他输出格式。")
        try:
            raw_auto_plan = _output_plan(raw_auto_plan, burn)
        except ValueError as error:
            raise PreflightError("autoPostprocess", "postprocess_config_invalid", str(error)) from error
        if transcript:
            transcript_edits = {"steps": [step for step in enabled_steps(raw_auto_plan) if step["id"] == "replace"]}
            if omit_srt and no_project and not burn:
                raw_auto_plan = None
    else:
        burn = bool(isinstance(raw_auto_plan, Mapping) and raw_auto_plan.get("enabled")
                    and any(step["id"] == "burn" for step in enabled_steps(raw_auto_plan)))
    if isinstance(raw_auto_plan, Mapping):
        candidate_plan, plan_errors = validate_plan(
            raw_auto_plan,
            env_path=env_path,
            media_path=media,
            ffmpeg_path=_postprocess_ffmpeg(env_path),
        )
        if bool(candidate_plan.get("enabled")):
            active_auto_steps = enabled_steps(candidate_plan)
            if plan_errors and (active_auto_steps or plan_errors[0].get("field") == "autoReviewBold"):
                first_error = plan_errors[0]
                raise PreflightError(
                    str(first_error.get("field") or "autoPostprocess"),
                    "postprocess_config_invalid",
                    str(first_error.get("message") or "自动后处理配置不完整。"),
                    str(first_error.get("step") or ""),
                )
            if active_auto_steps:
                # Each batch preset's actual limits travel in the recognized project.
                # Keep the saved plan stable for a subsequent task-ledger resume.
                for step in candidate_plan["steps"]:
                    if not batch and step["enabled"] and step["id"] == "resegment" and step["limitMode"] == "inherit":
                        step["asrMaxLen"] = int(max_len or 18)
                        step["asrMaxWords"] = int(max_words or 13)
                auto_plan = candidate_plan
                auto_llm_settings = snapshot_postprocess_llm_settings(env_path, candidate_plan)
                expected = payload.get("expectedAiModels")
                if isinstance(expected, Mapping) and any(
                    expected.get(pid) != item["model"] for pid, item in auto_llm_settings.items()
                ):
                    raise PreflightError("autoPostprocess", "llm_config_changed", "AI 配置已更新，请确认后重试。")
    alignment_model = ""
    alignment_model_path = str(payload.get("alignmentModelPath") or "").strip()
    # Plain MOSS SRT has no word timings. Decide after batch-only steps have been filtered.
    if provider.kind == "local" and not (model.engine == "moss" and no_project and not auto_plan):
        alignment_model = normalize_alignment_model_id(str(payload.get("alignmentModel") or ""))
        if alignment_model:
            # MOSS has a deliberately isolated runtime.  Alignment status must
            # be checked against the shared local runtime (or this process),
            # never against MOSS's Transformers 5.x environment.
            alignment_runtime = managed_runtime_status(model_cache_root)
            try:
                alignment_status = inspect_alignment_model(
                    alignment_model,
                    alignment_model_path,
                    model_cache_root=model_cache_root,
                    runtime_available=True if alignment_runtime.ready else None,
                    runtime_source="managed" if alignment_runtime.ready else "current",
                    runtime_python=alignment_runtime.python_path if alignment_runtime.ready else "",
                )
            except ValueError as error:
                raise PreflightError("alignmentModel", "alignment_model_missing", str(error)) from error
            if alignment_status.status == "path_invalid":
                raise PreflightError("alignmentModelPath", "alignment_model_path_invalid", alignment_status.detail)
            if not alignment_status.runtime_available:
                raise PreflightError("alignmentModel", "local_runtime_missing", alignment_status.detail)
            if not alignment_status.installed:
                raise PreflightError("alignmentModel", "alignment_model_missing", alignment_status.detail)
    return TranscriptionRequest(
        media_path=media,
        srt_path=srt,
        audio_track=audio_track,
        default_audio_track=default_audio_track,
        audio_track_count=audio_track_count,
        model=custom_model if provider.id == "openai" else (model.model_ref or model.id),
        language=str(payload.get("language") or ""),
        api_key=api_key,
        length_limit=TEST_RUN_LENGTH_LIMIT if test_run else str(payload.get("lengthLimit") or "").strip(),
        test_run=test_run,
        max_len=max_len,
        min_len=min_len,
        max_words=max_words,
        min_words=min_words,
        gap_split=gap_split,
        strip_tail_punct=strip_tail_punct,
        extra_strong_punct=extra_strong_punct,
        qwen_audio_context=qwen_audio_context,
        qwen_audio_hotwords=qwen_audio_hotwords,
        qwen_audio_hotwords_file=qwen_audio_hotwords_file,
        qwen_audio_vocabulary_id=(
            str(payload.get("qwenAudioVocabularyId") or "").strip()
            if model.supports_vocabulary else ""
        ),
        qwen_audio_hotword_weight=(
            str(payload.get("qwenAudioHotwordWeight") or "").strip()
            if model.supports_hotwords else ""
        ),
        qwen_keep_dialect=bool(payload.get("qwenKeepDialect")) and model.supports_keep_dialect,
        soniox_context=soniox_context,
        region=region,
        workspace_id=workspace_id,
        provider=provider.id,
        speaker_colors=bool(payload.get("speakerColors")) and model.supports_speaker,
        generate_spectral=not no_project and bool(payload.get("generateSpectral")),
        generate_keyframes=not no_project and bool(payload.get("generateKeyframes", True)),
        generate_thumbnails=not no_project and bool(payload.get("generateThumbnails")),
        ui_language=_gui_lang(payload),
        generate_html=bool(payload.get("generateHtml")) and not no_project,
        srt_only=no_project, omit_srt=omit_srt, transcript=transcript,
        transcript_edits=transcript_edits, burn_output=burn, output_names=output_names,
        hotword_scope=payload.get("hotwordScope"),
        debug_raw=bool(payload.get("debugRaw")),
        engine=model.engine if provider.kind == "local" else "",
        firered_punc=firered_punc,
        model_path=local_model_path if provider.kind == "local" else "",
        model_cache_root=model_cache_root,
        device=device,
        forced_aligner=str(payload.get("forcedAligner") or "").strip(),
        alignment_model=alignment_model,
        alignment_model_path=alignment_model_path,
        base_url=custom_base_url,
        openai_prompt=openai_prompt,
        openai_keywords=openai_keywords,
        moss_keyterms=moss_keyterms,
        openai_diarize=openai_diarize,
        runtime_python=runtime_python,
        postprocess_plan=auto_plan,
        postprocess_llm_settings=auto_llm_settings,
    )


_FILE_TYPE_LABELS = {
    "project": ("MAW 工程", "MAW projects", "MAW 專案", "MAW プロジェクト"),
    "subtitle": ("字幕文件", "Subtitle files", "字幕檔案", "字幕ファイル"),
    "video": ("视频文件", "Video files", "影片檔案", "動画ファイル"),
    "ffconcat": ("FFconcat 脚本", "FFconcat scripts", "FFconcat 指令碼", "FFconcat スクリプト"),
    "script": ("文稿文件", "Script files", "文稿檔案", "原稿ファイル"),
    "text": ("文本文件", "Text files", "文字檔案", "テキストファイル"),
    "media": ("媒体文件", "Media files", "媒體檔案", "メディアファイル"),
    "all": ("所有文件", "All files", "所有檔案", "すべてのファイル"),
}
_VIDEO_FILE_PATTERNS = "*.mp4;*.mkv;*.avi;*.mov;*.wmv;*.flv;*.webm;*.ts;*.m4v"
_FILE_TYPE_PATTERNS = {
    "json": ("project", "*.mosp;*.json", False),
    "subtitle": ("subtitle", "*.mosp;*.json;*.srt", False),
    "subtitle-burn": ("subtitle", "*.srt;*.ass;*.ssa;*.mosp;*.json", True),
    "video": ("video", _VIDEO_FILE_PATTERNS, True),
    "ffconcat": ("ffconcat", "*.ffconcat", False),
    "script": ("script", "*.txt;*.md;*.markdown", True),
    "hotwords": ("text", "*.txt", True),
    "media": ("media", _VIDEO_FILE_PATTERNS + ";*.mp3;*.wav;*.m4a;*.flac;*.aac;*.ogg", True),
}


def _localized_file_types(kind: str, locale: str) -> tuple[str, ...]:
    def label(identifier: str) -> str:
        zh, en, traditional, ja = _FILE_TYPE_LABELS[identifier]
        return ui_message(locale, zh=zh, en=en, traditional=traditional, ja=ja)

    identifier, patterns, allow_all = _FILE_TYPE_PATTERNS.get(kind, _FILE_TYPE_PATTERNS["media"])
    primary = f"{label(identifier)} ({patterns})"
    return (primary, f"{label('all')} (*.*)") if allow_all else (primary,)


def _file_dialog(*, open_dialog: bool, file_types: tuple[str, ...], save_filename: str = "", multiple: bool = False, directory: str = "") -> tuple[str, ...] | None:
    import webview

    if not webview.windows:
        return None
    dialog_type = OPEN_DIALOG if open_dialog else SAVE_DIALOG
    extra = {"directory": directory} if directory else {}
    with _FILE_DIALOG_LOCK:
        selected = webview.windows[0].create_file_dialog(dialog_type, save_filename=save_filename, file_types=file_types, allow_multiple=multiple, **extra)
    return tuple(selected) if selected else None


def _folder_dialog() -> tuple[str, ...] | None:
    import webview

    if not webview.windows:
        return None
    with _FILE_DIALOG_LOCK:
        selected = webview.windows[0].create_file_dialog(FOLDER_DIALOG)
    return tuple(selected) if selected else None


def _dialog_result(selected: tuple[str, ...] | None, *, include_paths: bool = False) -> dict[str, object]:
    if not selected:
        return {"ok": False, "path": ""}
    result: dict[str, object] = {"ok": True, "path": selected[0]}
    if include_paths:
        result["paths"] = list(selected)
    return result


def _batch_unique_output_path(path: Path, reserved: set[Path], media_path: Path | None = None) -> Path:
    candidate = unique_output_path(path, media_path)
    counter = 1
    while batch_artifact_paths(candidate, media_path) & reserved:
        candidate = path.with_name(f"{path.stem}-{counter}{path.suffix}")
        counter += 1
    return candidate


def _unique_batch_manifest_path(directory: Path) -> Path:
    candidate = directory / "maw-batch-manifest.json"
    counter = 1
    while candidate.exists():
        candidate = directory / f"maw-batch-manifest-{counter}.json"
        counter += 1
    return candidate


def _batch_postprocess_plan(plan: Mapping[str, object]) -> dict[str, object]:
    steps = plan.get("steps")
    if not isinstance(steps, Sequence) or isinstance(steps, (str, bytes)):
        return dict(plan)
    sanitized: dict[str, object] = {
        **dict(plan),
        "steps": [
            {**dict(step), "enabled": False}
            if isinstance(step, Mapping) and str(step.get("id") or "") in {"match", "cleanup"}
            else step
            for step in steps
        ],
    }
    if bool(sanitized.get("enabled")) and not enabled_steps(sanitized):
        sanitized["enabled"] = False
    return sanitized


def _active_window() -> object | None:
    import webview

    return webview.windows[0] if webview.windows else None


def _gui_lang(payload: Mapping[str, object]) -> str:
    for key in ("uiLocale", "guiLang"):
        locale = normalize_ui_preference(payload.get(key))
        if locale in UI_LOCALES:
            return locale
    return "zh"


def _launch_ui_preference(payload: Mapping[str, object]) -> str:
    # Pass the preference rather than freezing a system-resolved locale in a URL.
    return normalize_ui_preference(payload.get("guiLang")) or "system"


def _update_ui_preference(payload: Mapping[str, object], updates: dict[str, str]) -> None:
    preference = normalize_ui_preference(payload.get("guiLang"))
    if preference:
        updates["MAW_GUI_LANG"] = preference


def _port(payload: Mapping[str, object]) -> int:
    try:
        value = int(str(payload.get("port") or DEFAULT_EDITOR_PORT))
    except ValueError:
        return DEFAULT_EDITOR_PORT
    return min(65535, max(1, value))


def _free_local_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _launcher_error(code: str, *, error: str | Exception = "", detail: str | Exception = "", legacy_code: bool = False,
                    **fields: object) -> dict[str, object]:
    """Keep errorCode for existing preview clients."""
    if legacy_code:
        fields["errorCode"] = code
    cause = detail if isinstance(detail, Exception) else error
    message_id = f"err.{code}"
    if isinstance(cause, Exception):
        message_id = failure_id(cause, message_id)
    return ui_error(code, str(error or detail or code), message_id=message_id,
                    detail=str(detail), **fields)


def _error_result(field: str, code: str, detail: str | Exception = "", *, context: object = None) -> dict[str, object]:
    return _launcher_error(code, error=ERROR_MESSAGES.get(code, str(detail or code)),
                           field=field, detail=detail, errorContext=error_context(context))


_loopback_base_url = loopback_base_url


def _burn_crf_override(raw: object) -> int | None:
    """Parse an optional CRF override from a bridge payload, raising ValueError."""

    text = str(raw if raw is not None else "").strip()
    if not text:
        return None
    try:
        return int(text)
    except ValueError as error:
        raise ValueError(f"invalid CRF value: {text}") from error


def _script_match_input_error_code(
    error: PostprocessFileError,
    *,
    script_path: Path | None,
    project_path: Path | None,
    srt_path: Path | None,
) -> str:
    error_path = error.path.expanduser().resolve(strict=False)
    if script_path is not None and error_path == script_path.expanduser().resolve(strict=False):
        return "script_invalid"
    input_paths = tuple(path.expanduser().resolve(strict=False) for path in (project_path, srt_path) if path is not None)
    if error_path in input_paths:
        return "subtitle_invalid"
    return "toolbox_failed"


def _match_coverage_error_result(field: str, error: MatchCoverageError) -> dict[str, object]:
    result = _error_result(field, "match_too_low", error)
    result.update(
        matchRate=round(error.coverage * 100),
        minimumMatchRate=round(error.minimum_coverage * 100),
    )
    return result


def _llm_error_result(
    field: str,
    fallback_code: str,
    error: LlmClientError | PostprocessStepError,
    *,
    provider_id: str = "",
    operation: str = "",
    preserve_provider_response_code: bool = True,
) -> dict[str, object]:
    """Return a safe bridge error while preserving provider classification metadata."""

    category = str(getattr(error, "category", "") or "")
    code = (
        "postprocess_provider_response"
        if preserve_provider_response_code and category == "provider_response"
        else fallback_code
    )
    result = _launcher_error(code, field=field, detail=error)
    status_code = getattr(error, "status_code", None)
    if isinstance(status_code, int):
        result["httpStatus"] = status_code
        if provider_id:
            result["providerId"] = provider_id
        result["operation"] = str(getattr(error, "operation", "") or operation)
    diagnostic = str(getattr(error, "diagnostic", "") or "")
    if diagnostic:
        result["diagnostic"] = diagnostic
    # Only these settings methods return display-only details. Keep completion
    # errors and their event/log payloads on the short diagnostic path.
    probe = error.probe_response if isinstance(error, LlmClientError) else None
    if probe is not None and operation in ("connection test", "model list"):
        if probe.body:
            result["providerResponse"] = probe.body
        if probe.truncated:
            result["providerResponseTruncated"] = True
        if probe.request_id:
            result["requestId"] = probe.request_id
    return result


def _postprocess_pipeline_error_event(
    error: PostprocessPipelineError,
    *,
    original_project_path: Path,
    original_srt_path: Path,
    can_retry: bool,
) -> dict[str, object]:
    """Expose retry state and original transcription paths without provider secrets."""

    category = str(getattr(error, "category", "") or "")
    code = file_error_code(error) or ("postprocess_provider_response" if category == "provider_response" else "postprocess_failed")
    event: dict[str, object] = {
        "type": "error",
        "code": code,
        "detail": str(error),
        "canRetry": can_retry and not code.endswith("path_too_long"),
        "postprocessRunDirectory": str(error.run_directory),
        "failedStep": error.failed_step,
        "failedIndex": error.failed_index,
        "completedSteps": list(error.completed_steps),
        "currentProjectPath": str(error.current_project),
        "currentSrtPath": str(error.current_srt),
        "originalProjectPath": str(original_project_path),
        "originalSrtPath": str(original_srt_path),
    }
    event.update(failure_fields(error))
    status_code = getattr(error, "status_code", None)
    if isinstance(status_code, int):
        event["httpStatus"] = status_code
    diagnostic = str(getattr(error, "diagnostic", "") or "")
    if diagnostic:
        event["diagnostic"] = diagnostic
    return event

def _inline_manuscript(payload: Mapping[str, object]) -> str | None:
    value = payload.get("scriptText")
    return value if isinstance(value, str) else None


def _validate_recording_manuscript(path: Path | None, inline: str | None) -> tuple[Path | None, bytes | None]:
    """Validate a file or direct manuscript without exposing a private temporary path."""
    if inline is None:
        source = path.expanduser().resolve() if path is not None else None
        if source is None or not source.is_file() or source.suffix.lower() not in SCRIPT_EXTENSIONS:
            raise ValueError(str(source or ""))
        text = source.read_text(encoding="utf-8-sig")
    else:
        source, text = None, inline.removeprefix("\ufeff")
    if not text.strip():
        raise ValueError("文稿没有非空行。")
    return source, inline.encode("utf-8") if inline is not None else None


def _stage_inline_manuscript(text: str, filename: str = "manuscript.txt") -> tuple[tempfile.TemporaryDirectory[str], Path]:
    """Give file-based aligners an isolated UTF-8 snapshot, cleaned up by the caller."""
    if not text.removeprefix("\ufeff").strip():
        raise ValueError("文稿没有非空行。")
    temporary = tempfile.TemporaryDirectory(prefix="maw-manuscript-")
    try:
        path = (Path(temporary.name) / filename).resolve()
        path.write_text(text, encoding="utf-8", newline="\n")
    except (OSError, ValueError):
        temporary.cleanup()
        raise
    return temporary, path


def _optional_path(value: object) -> Path | None:
    text = str(value or "").strip()
    return Path(text) if text else None


def _payload_audio_track(payload: Mapping[str, object], *, field: str) -> int | None:
    """Parse a zero-based audio-track index from a Launcher payload."""
    raw = payload.get(field)
    if raw is None or not str(raw).strip():
        return 0
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return None
    return value if value >= 0 else None


def _output_mode(value: object) -> OutputMode:
    try:
        return OutputMode(str(value or OutputMode.BOTH.value))
    except ValueError:
        return OutputMode.BOTH


def _ocr_region(payload: Mapping[str, object]) -> OcrRegion:
    mode = str(payload.get("regionMode") or "full")
    if mode != "custom":
        return OcrRegion(mode=mode)

    def percent(field: str) -> float:
        raw = payload.get(field)
        if raw is None or not str(raw).strip():
            raise ValueError(f"OCR 自定义区域的 {field} 必须是数字")
        try:
            return float(str(raw)) / 100.0
        except ValueError as error:
            raise ValueError(f"OCR 自定义区域的 {field} 必须是数字") from error

    return OcrRegion(
        mode="custom",
        x1=percent("regionX1"),
        y1=percent("regionY1"),
        x2=percent("regionX2"),
        y2=percent("regionY2"),
    )


def _mapping_list(value: object) -> tuple[Mapping[str, object], ...]:
    if not isinstance(value, Sequence) or isinstance(value, (str, bytes)):
        return ()
    return tuple(item for item in value if isinstance(item, Mapping))


def _postprocess_values(env_path: Path, prefix: str) -> dict[str, str]:
    from maw.gui_config import load_env

    values = load_env(env_path)
    api_key = os.environ.get(f"{prefix}_API_KEY") or values.get(f"{prefix}_API_KEY", "")
    if prefix == "MAW_POSTPROCESS_QWEN" and not api_key:
        api_key = os.environ.get("DASHSCOPE_API_KEY") or values.get("DASHSCOPE_API_KEY", "")
    return {
        "apiKey": api_key,
        "baseUrl": os.environ.get(f"{prefix}_BASE_URL") or values.get(f"{prefix}_BASE_URL", ""),
        "model": os.environ.get(f"{prefix}_MODEL") or values.get(f"{prefix}_MODEL", ""),
        "displayName": os.environ.get(f"{prefix}_DISPLAY_NAME") or values.get(f"{prefix}_DISPLAY_NAME", ""),
        "reasoningMode": os.environ.get(f"{prefix}_REASONING_MODE") or values.get(f"{prefix}_REASONING_MODE", DEFAULT_REASONING_MODE),
    }


def _postprocess_reasoning_mode(payload: Mapping[str, object], file_values: Mapping[str, str]) -> str:
    value = payload.get("reasoningMode") if "reasoningMode" in payload else file_values.get("reasoningMode")
    return normalize_reasoning_mode(value)


def _postprocess_provider_payloads(env_path: Path) -> list[dict[str, object]]:
    from maw.gui_config import load_env

    file_values = load_env(env_path)
    providers: list[dict[str, object]] = []
    for preset in POSTPROCESS_PRESETS:
        values = _postprocess_values(env_path, preset.env_prefix)
        display_name = values["displayName"] if is_custom_slot(preset.id) else ""
        providers.append({
            "id": preset.id,
            "label": display_name or preset.label,
            **ai_batches.preferences(file_values, preset.env_prefix),
            "defaultLabel": preset.label,
            "displayName": display_name,
            "baseUrl": values["baseUrl"] or preset.base_url,
            "model": values["model"] or preset.model,
            "reasoningMode": values["reasoningMode"] or DEFAULT_REASONING_MODE,
            "maskedApiKey": masked_secret(values["apiKey"]),
            "selected": file_values.get("MAW_POSTPROCESS_LAST_PROVIDER", "deepseek") == preset.id,
            "verified": is_llm_verified(env_path, preset.id),
            "hasApiKey": bool(values["apiKey"]),
            "apiKeyRequired": _postprocess_api_key_required(preset.id, values["baseUrl"] or preset.base_url),
            "hasBaseUrl": bool(values["baseUrl"] or preset.base_url),
            "hasModel": bool(values["model"] or preset.model),
        })
    return providers


def _subtitle_artifact_result(result: object) -> dict[str, object]:
    stats = getattr(result, "stats", None)
    receipt = getattr(result, "ai_receipt", None)
    return {
        "ok": True,
        **({"aiReceipt": receipt} if receipt is not None else {}),
        "sourceProjectPath": str(getattr(result, "source_project_path", None) or ""),
        "sourceSrtPath": str(getattr(result, "source_srt_path", None) or ""),
        "projectPath": str(getattr(result, "project_path", None) or ""),
        "srtPath": str(getattr(result, "srt_path", None) or ""),
        "translatedSrtPath": str(getattr(result, "translated_srt_path", None) or ""),
        "comparisonPath": str(getattr(result, "comparison_path", None) or ""),
        "diagnosticPath": str(getattr(result, "diagnostic_path", None) or ""),
        "warnings": list(getattr(result, "warnings", ())),
        "stats": dict(stats) if isinstance(stats, Mapping) else None,
    }


def _route_dropped_path(path: str) -> dict[str, object]:
    suffix = Path(path).suffix.lower()
    if suffix in {".json", ".mosp"}:
        return {"type": "dropJson", "path": path}
    if suffix == ".srt":
        return {"type": "dropSubtitle", "path": path}
    if suffix == ".txt":
        return {"type": "dropHotwordFile", "path": path}
    if suffix == ".ffconcat":
        return {"type": "dropFfconcat", "path": path}
    if suffix in MEDIA_EXTS:
        return {"type": "dropMedia", "path": path}
    return {"type": "dropReject", "path": path}


def _drop_paths_from_event(event: Mapping[str, object]) -> list[str]:
    data_transfer = event.get("dataTransfer")
    if not isinstance(data_transfer, Mapping):
        return []
    files = data_transfer.get("files")
    if not isinstance(files, Sequence) or isinstance(files, (str, bytes)):
        return []
    paths: list[str] = []
    for file_item in files:
        if not isinstance(file_item, Mapping):
            continue
        value = file_item.get("pywebviewFullPath")
        if isinstance(value, str) and value:
            paths.append(value)
    return paths


def _drop_file_count_from_event(event: Mapping[str, object]) -> int:
    data_transfer = event.get("dataTransfer")
    files = data_transfer.get("files") if isinstance(data_transfer, Mapping) else None
    return len(files) if isinstance(files, Sequence) and not isinstance(files, (str, bytes)) else 0


def _drop_target_id_from_event(event: Mapping[str, object]) -> str:
    target = event.get("target")
    if isinstance(target, Mapping) and isinstance(target.get("id"), str):
        return target["id"]
    target_id = event.get("targetId")
    return target_id if isinstance(target_id, str) else ""


def _diagnostic_tail(value: str) -> str:
    text = redact_sensitive_text(value).strip()
    if not text:
        return ""
    lines = text.splitlines()
    if len(lines) > SERVER_DIAGNOSTIC_LOG_LINES:
        lines = lines[-SERVER_DIAGNOSTIC_LOG_LINES:]
    text = "\n".join(lines)
    if len(text) > SERVER_DIAGNOSTIC_LOG_CHARS:
        text = text[-SERVER_DIAGNOSTIC_LOG_CHARS:]
    return text


def _probe_server(
    url: str,
    *,
    probe_path: str = "/",
    probe_timeout: float = 0.25,
) -> tuple[bool, str]:
    """Probe one local server URL and return readiness plus a concise reason."""
    probe_url = f"{url.rstrip('/')}" + (probe_path if probe_path.startswith("/") else f"/{probe_path}")
    try:
        with urlopen(probe_url, timeout=max(0.01, probe_timeout)) as response:
            status = getattr(response, "status", None)
            if isinstance(status, int) and 200 <= status < 500:
                return True, f"HTTP {status}"
            return False, f"HTTP {status if status is not None else 'unknown'}"
    except HTTPError as error:
        # urllib raises HTTPError for 4xx responses even though they prove that
        # the HTTP server is reachable and ready to serve requests.
        if 400 <= error.code < 500:
            return True, f"HTTP {error.code}"
        return False, f"HTTP {error.code}: {error.reason}"
    except (OSError, URLError) as error:
        reason = getattr(error, "reason", None)
        detail = str(reason or error).strip() or error.__class__.__name__
        return False, f"{error.__class__.__name__}: {detail}"


def _server_startup_status(url: str, *, timeout: float = 0.25) -> str:
    """Only the Starlight service can be reused by this Launcher."""
    try:
        with urlopen(f"{url.rstrip('/')}/api/startup-status", timeout=timeout) as response:
            payload = json.loads(response.read(4096))
        if not isinstance(payload, dict) or payload.get("ok") is not True:
            return ""
        if payload.get("service") != EDITOR_SERVICE:
            return ""
        status = payload.get("status")
        return status if status in ("loading", "ready", "error") else ""
    except (OSError, URLError, ValueError):
        return ""


def _is_editor_listener(url: str, port: int) -> bool:
    return bool(_server_startup_status(url, timeout=EDITOR_HEALTH_PROBE_TIMEOUT)) or _maw_server_process_id(port) is not None


def _wait_for_server(
    url: str,
    *,
    timeout: float,
    probe_path: str = "/",
    probe_timeout: float = 0.25,
    retry: bool = True,
) -> bool:
    deadline = time.monotonic() + max(0.0, timeout)
    request_budget = max(0.01, probe_timeout)
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        ready, _detail = _probe_server(
            url,
            probe_path=probe_path,
            probe_timeout=min(request_budget, remaining),
        )
        if ready:
            return True
        if not retry:
            return False
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return False
        time.sleep(min(0.1, remaining))


def _listening_process_id(port: int) -> int | None:
    """Return the PID listening on one IPv4 loopback port on Windows."""
    if os.name != "nt":
        return None
    try:
        result = subprocess.run(
            ["netstat", "-ano", "-p", "TCP"], capture_output=True,
            encoding="mbcs", errors="replace", check=False,
            startupinfo=startupinfo(), creationflags=creationflags(),
        )
    except OSError:
        return None
    pattern = re.compile(rf"^\s*TCP\s+127\.0\.0\.1:{port}\s+\S+\s+LISTENING\s+(\d+)\s*$", re.IGNORECASE)
    for line in result.stdout.splitlines():
        match = pattern.match(line)
        if match:
            return int(match.group(1))
    return None


def _process_command_line(pid: int) -> str:
    """Read one Windows process command line. The PID is parsed internally, never user input."""
    if os.name != "nt":
        return ""
    command = f"(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = {pid}').CommandLine"
    try:
        result = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", command],
            capture_output=True, encoding="mbcs", errors="replace", check=False,
            startupinfo=startupinfo(), creationflags=creationflags(),
        )
    except OSError:
        return ""
    return result.stdout.strip()


def _maw_server_process_id(port: int) -> int | None:
    """Recognise MAW's server entrypoints, including a protocol-started Editor."""
    pid = _listening_process_id(port)
    if pid is None:
        return None
    command = _process_command_line(pid).lower()
    if "--protocol-uri" in command:
        try:
            argv = [arg.strip('"') for arg in shlex.split(command, posix=False)]
        except ValueError:
            return None
        if "--protocol-uri" in argv:
            if len(argv) not in (3, 4) or argv[-2] != "--protocol-uri" or argv[-1].partition("?")[0] != "maw://editor":
                return None
            executable = PureWindowsPath(argv[0]).name
            source = (len(argv) == 4 and executable in {"python.exe", "pythonw.exe"}
                      and PureWindowsPath(argv[1]).name == "maw_gui.py")
            return pid if source or (len(argv) == 3 and executable in {"maw-starlight.exe", "maw-starlight-portable.exe"}) else None
    command = command.replace("/", "\\")
    if re.match(r'^(?:"(?:[^"]*\\)?maw-starlight(?:-portable)?\.exe"|(?:[^\s"]*\\)?maw-starlight(?:-portable)?\.exe)\s+'
                r'--(?:serve|server)(?:\s|$)', command):
        return pid
    return None


def _stop_external_maw_server(port: int) -> bool:
    """A different local process may control this port. Only request a cooperative stop."""
    from maw.cli import _request_server_shutdown

    return _request_server_shutdown(port)


def _project_association_registered() -> bool:
    if sys.platform != "win32" or not getattr(sys, "frozen", False):
        return False
    from maw.app_paths import installed_preview

    if not installed_preview():
        return False
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\RegisteredApplications") as key:
            target, _ = winreg.QueryValueEx(key, "MAW.Starlight")
            return target == r"Software\Classes\Moyf.MAW.Starlight.Project\Capabilities"
    except OSError:
        return False


def _open_external(target: str) -> bool:
    if sys.platform == "linux" and getattr(sys, "frozen", False):
        env = restore_host_library_path(os.environ.copy())
        subprocess.Popen(["xdg-open", target], env=env)
        return True
    return webbrowser.open(target)


def _open_existing_path(path: Path) -> dict[str, object]:
    target = Path(path).expanduser()
    if not target.exists():
        return _launcher_error("path_missing", error=f"Path does not exist: {target}")
    if os.name == "nt":
        os.startfile(str(target))
    else:
        _open_external(target.resolve().as_uri())
    return {"ok": True}


def _postprocess_ffmpeg(env_path: Path) -> Path | None:
    return _postprocess_ffmpeg_tools(env_path).ffmpeg


def _format_media_tool_progress(details: Mapping[str, object]) -> str:
    fields = (
        ("frame", "frame"),
        ("fps", "fps"),
        ("out_time", "time"),
        ("speed", "speed"),
        ("bitrate", "bitrate"),
        ("total_size", "size"),
    )
    parts: list[str] = []
    for key, label in fields:
        value = details.get(key)
        text = "" if value is None else str(value).strip()
        if text and text.lower() not in {"n/a", "nan"}:
            parts.append(f"{label}={text}")
    if parts:
        return " ".join(parts)
    progress = str(details.get("progress") or "").strip()
    return f"progress={progress}" if progress else ""


def _postprocess_ffmpeg_tools(env_path: Path) -> FfmpegTools:
    configured = effective_config_value(env_path, "FFMPEG_PATH")
    return resolve_ffmpeg_tools(
        configured_path=configured or None,
        platform=sys.platform,
        search_path=_ffmpeg_search_path() or "",
    )


def _delivered_cue_count(output: object) -> int | None:
    """Count timing lines in the final generated SRT, including postprocessing edits."""
    if not isinstance(output, str) or not output.lower().endswith(".srt"):
        return None
    path = Path(output)
    try:
        # Cosmetic metadata must never hold up delivery or reopen a large project.
        if not path.is_file() or path.stat().st_size > 8 * 1024 * 1024:
            return None
        timing = re.compile(rb"^\d{2,}:\d\d:\d\d,\d{3} --> \d{2,}:\d\d:\d\d,\d{3}\s*$")
        with path.open("rb") as lines:
            count = sum(1 for line in lines if timing.match(line))
        return count or None
    except (OSError, ValueError):
        return None


def _audio_track_payload(track: object) -> dict[str, object]:
    return {
        "audioIndex": int(getattr(track, "audio_index", 0)),
        "streamIndex": int(getattr(track, "stream_index", 0)),
        "codec": str(getattr(track, "codec_name", "") or ""),
        "channels": getattr(track, "channels", None),
        "sampleRate": getattr(track, "sample_rate", None),
        "language": str(getattr(track, "language", "") or ""),
        "title": str(getattr(track, "title", "") or ""),
        "default": bool(getattr(track, "default", False)),
    }


def _frozen_ffmpeg_preflight(env_path: Path) -> dict[str, object] | None:
    """Stop release tasks before spawning a child when both media tools are absent."""
    if not getattr(sys, "frozen", False):
        return None
    result = _check_ffmpeg(env_path)
    if result.get("found"):
        return None
    return _error_result(
        "ffmpegPath",
        "ffmpeg_missing",
        "One or both required tools (ffmpeg and ffprobe) were not found in this MAW package, FFMPEG_PATH, or PATH.",
    )


def _check_ffmpeg(env_path: Path, override: str = "") -> dict[str, object]:
    configured_value = override.strip() or os.environ.get("FFMPEG_PATH", "") or effective_config_value(env_path, "FFMPEG_PATH")
    tools = resolve_ffmpeg_tools(
        configured_path=configured_value or None,
        platform=sys.platform,
        # 候选目录读取当前模块全局而非依赖默认参数（默认参数在函数定义时
        # 绑定，测试 patch maw.ffmpeg.MACOS_FFMPEG_CANDIDATE_DIRECTORIES
        # 才能生效），搜索路径由同一份候选列表推导，保证二者一致。
        macos_directories=MACOS_FFMPEG_CANDIDATE_DIRECTORIES,
        search_path=ffmpeg_search_path(platform=sys.platform, macos_directories=MACOS_FFMPEG_CANDIDATE_DIRECTORIES) or "",
        strict_config=bool(override.strip()),
    )
    ffmpeg_path = str(tools.ffmpeg) if tools.ffmpeg is not None else ""
    ffprobe_path = str(tools.ffprobe) if tools.ffprobe is not None else ""
    return {
        "ok": True,
        "found": tools.complete,
        "ffmpeg": ffmpeg_path,
        "ffprobe": ffprobe_path,
        "directory": str(tools.ffmpeg.parent) if tools.ffmpeg is not None else "",
    }


def effective_config_value(env_path: Path, key: str) -> str:
    from maw.gui_config import load_env

    return os.environ.get(key) or load_env(env_path).get(key, "")


def _local_model_paths_config(env_path: Path) -> dict[str, str]:
    try:
        saved = json.loads(effective_config_value(env_path, "MAW_GUI_LOCAL_MODEL_PATHS") or "{}")
    except (TypeError, ValueError):
        return {}
    if not isinstance(saved, dict):
        return {}
    valid_ids = {model.id for model in provider_by_id("local").models}
    return {
        model_id: path.strip()
        for model_id, path in saved.items()
        if model_id in valid_ids and isinstance(path, str) and path.strip()
    }


def _sync_local_runtime_root(env_path: Path) -> None:
    """启动时把 .env 持久化的本地运行环境根目录回填进进程环境变量。

    托管 runtime 的 resolve_root 只读进程级 ``MAW_LOCAL_RUNTIME_ROOT``；
    不回填的话，重启后 .env 里的自定义目录会被忽略。进程里已显式设置时
    以外部环境变量优先，与 resolve_root 的优先级一致。
    """
    override = effective_config_value(env_path, "MAW_LOCAL_RUNTIME_ROOT")
    if override and not os.environ.get("MAW_LOCAL_RUNTIME_ROOT"):
        os.environ["MAW_LOCAL_RUNTIME_ROOT"] = override


def _provider_payload(
    provider: ProviderConfig,
    env_path: Path,
    model_cache_root: str = "",
    *,
    include_local_status: bool = True,
) -> dict[str, object]:
    api_key = api_key_for_provider(provider.id, env_path)
    return {
        "id": provider.id,
        "label": provider.label,
        "keyButtonLabel": provider.key_label,
        "kind": provider.kind,
        "keyUrl": provider.key_url,
        "secondaryKeyUrl": provider.secondary_key_url,
        "requiresApiKey": provider.requires_api_key,
        "apiKey": api_key,
        "maskedApiKey": masked_secret(api_key),
        "supportsSpeaker": provider.supports_speaker,
        "multiLanguage": provider.multi_language,
        "supportsLanguage": provider.supports_language,
        "dividerBefore": provider.divider_before,
        "note": provider.note,
        "commonLanguages": list(provider.common_languages),
        "models": [
            _model_payload(
                item,
                model_cache_root=model_cache_root,
                include_local_status=include_local_status,
            )
            for item in provider.models
            if not item.hidden
        ],
        "regions": [{"id": value, "label": label} for value, label in provider.regions],
        "languages": [{"id": value, "label": label} for value, label in provider.languages],
    }


def _model_payload(
    model: ModelConfig,
    *,
    model_path: str = "",
    model_cache_root: str = "",
    include_local_status: bool = True,
    runtime_status: LocalRuntimeStatus | None = None,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "id": model.id,
        "label": model.label,
        "envKey": model.env_key,
        "note": model.note,
        "openrouterNote": model.openrouter_note,
        "priceNote": model.price_note,
        "supportsSpeaker": model.supports_speaker,
        "supportsPrompt": model.supports_prompt,
        "supportsKeywords": model.supports_keywords,
        "supportsDiarization": model.supports_diarization,
        "supportsContext": model.supports_context,
        "supportsHotwords": model.supports_hotwords,
        "supportsVocabulary": model.supports_vocabulary,
        "supportsKeepDialect": model.supports_keep_dialect,
        "supportsWordTimestamps": model.supports_word_timestamps,
        "deviceSupport": model.device_support,
        "resourceLevel": model.resource_level,
        "estimatedSize": model.estimated_size,
        "kind": model.kind,
        "engine": model.engine,
        "modelRef": model.model_ref,
        "requiredModelRefs": list(model.required_model_refs),
        "languages": [
            {"id": value, "label": label}
            for value, label in model.languages
        ],
    }
    if model.kind == "local":
        if include_local_status:
            payload["localStatus"] = local_model_payload(
                model,
                model_path,
                model_cache_root=model_cache_root,
                runtime_status=runtime_status,
            )
        else:
            payload["localStatus"] = {
                "status": "checking",
                "runtimeAvailable": False,
                "installed": False,
                "path": "",
                "detail": "",
                "installedSize": "",
                "runtimeSource": "checking",
                "runtimePython": "",
                "engine": model.engine,
                "modelRef": model.model_ref,
                "requiredModelRefs": list(model.required_model_refs),
                "canPrepare": False,
                "ctcReady": False,
                "puncReady": False,
            }
    return payload
