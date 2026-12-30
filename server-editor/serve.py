"""MAWE 的本地 HTTP 字幕编辑器。

与 edit.py 生成的 file:// 自包含 HTML 共用 web/ 下的同一份模板、样式和脚本，
但通过 localhost 提供媒体的 HTTP Range 响应，方便浏览器调试和精确 seek。
"""

from __future__ import annotations

import argparse
import base64
import copy
import errno
import html
import io
import json
import math
import mimetypes
import os
import hashlib
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
import re
from contextlib import contextmanager, nullcontext
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field, replace
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from pathlib import Path, PureWindowsPath
from typing import TYPE_CHECKING, BinaryIO, NamedTuple
from hashlib import sha256
from hmac import compare_digest
from urllib.parse import parse_qs, quote, unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

NINJA_SFX_ROOT = ROOT / "web" / "sfx"
NINJA_SFX_NAMES = frozenset(
    f"sfx_katana_slash_{index:02d}.opus"
    for index in range(1, 5)
) | frozenset(f"sfx_merge_forge_{index:02d}.opus" for index in range(1, 4))
# 界面静态资源（如关于页装饰图）：只允许白名单内的文件名，不开放任意读取。
EDITOR_ASSET_ROOT = ROOT / "web" / "assets"
EDITOR_ASSET_NAMES = frozenset({"moi_dancing.gif", "moy_pride.png", "moy-idea.webp"})
mimetypes.add_type("audio/ogg", ".opus")

import edit  # noqa: E402
from maw.ui_errors import editor_error, exception_payload, failure_id, ui_error  # noqa: E402
from maw.console import configure_utf8_stdio  # noqa: E402
from maw import quapeaks  # noqa: E402
from maw.audio_loudness import LoudnessAnalyzer, validate_gain_db, volume_filter  # noqa: E402
from maw.thumbnail_jobs import ThumbnailJobManager, launcher_thumbnails_pending  # noqa: E402
from maw.project_backups import backup_directory_candidates, write_backup_content  # noqa: E402
from maw.project_disk import (  # noqa: E402
    DiskRevision, ProjectRevisionConflict, ProjectWriteBusy, PublishedProject,
    project_write_lock, publish_project, read_project_snapshot,
)
from maw.app_paths import DEFAULT_EDITOR_PORT, EDITOR_SERVICE, EDITOR_SHUTDOWN_ROUTE, default_app_data_root, default_server_settings_path  # noqa: E402
from maw.file_mutex import file_mutex  # noqa: E402
from maw.editor_recovery_drafts import DraftConflict, DraftPrivacyError, RecoveryDrafts  # noqa: E402
from maw.launcher_recent import RecentProjects  # noqa: E402
from maw import new_features  # noqa: E402
from maw.web_build import BundlePreflightError, ensure_bundle  # noqa: E402
from maw.ass_font_coverage import font_coverage_payload, refresh_font_inventory  # noqa: E402
from maw.ass_fonts import font_alias_payload, normalize_ass_text_fontnames  # noqa: E402
from maw.fcp7_png_api import handle_fcp7_png  # noqa: E402
from maw.ass_styles import AssStyleConflict, read_ass_style_backup, read_ass_style_state, save_ass_style_state  # noqa: E402
from maw.text_processing_presets import ProcessingConflict, load_library as load_text_presets, save_library as save_text_presets  # noqa: E402
from maw.ffmpeg import resolve_ffmpeg_tools  # noqa: E402
from maw.github_star import check_maw_starred, star_maw  # noqa: E402
from maw.preview_audio import (  # noqa: E402
    PREVIEW_AUDIO_URL, PreviewAudioCapacity, PreviewAudioError, PreviewAudioManager,
    PreviewAudioMissing, PreviewAudioSource, PreviewAudioStale,
)
from maw.burn_diagnostics import burn_error_kind, ffmpeg_diagnostic, ffmpeg_failure_kind, ffmpeg_version  # noqa: E402
from maw.html_subtitle_burn import HtmlSubtitleFrames, MAX_HTML_FRAME_BYTES, decoded_video_size  # noqa: E402
from maw.diagnostics import app_version  # noqa: E402
from maw.editor_agent_bridge import (  # noqa: E402
    AGENT_BEARER, EDITOR_ACTION_FIELDS, MAX_REPLY_BYTES, PREFIX as AGENT_BRIDGE_PREFIX,
    BridgeError, EditorAgentBridge, denied, invalid,
)
from maw.media_jobs import (  # noqa: E402
    MEDIA_JOB_ADMISSION_TTL, MEDIA_JOB_DOWNLOAD_WRITE_TIMEOUT_S, MediaJob, MediaJobBusy, MediaJobCancelled,
    MediaJobManager, MediaJobUnavailable,
)
from maw.native_burn_api import (  # noqa: E402
    SESSION_HEADER, NativeBurnJobs, check_native_origin, handle_native_burn,
    native_host_proof, require_native_job_session,
)
from maw.editor_protocol import EditorProtocolInbox, editor_protocol_inbox  # noqa: E402
from maw.native_burn_host import BURN_JOBS, BurnHostClient, BurnSessions  # noqa: E402
from maw.protocol_uri import ProtocolUriError, parse_protocol_uri, protocol_project_path  # noqa: E402
from maw.media_export_audio import rebuild_gap_removed_audio  # noqa: E402
from maw.media_export_video import (  # noqa: E402
    VideoNoOutput, VideoTimelineError, packet_filter, prepare_video_copy, verify_video_packets,
)
from maw.gui_config import DEFAULT_ENV_PATH, load_env  # noqa: E402
from maw.gui_platform import creationflags, restore_host_library_path, startupinfo  # noqa: E402
from maw.postprocess_ffmpeg import (  # noqa: E402
    ASS_FALLBACK_PLAY_RESOLUTION, DEFAULT_BURN_AUDIO_BITRATE, DEFAULT_BURN_CRF, DEFAULT_BURN_PRESET,
    MediaToolError, convert_srt_to_ass, libass_missing_glyphs, normalize_burn_encoding_settings,
    normalize_video_encoder, video_encoder_attempts, video_encoder_options,
    _green_screen_input, _green_screen_size_resolution,
)
from maw.project_boundary import import_project, prepare_project  # noqa: E402
from maw.project import (  # noqa: E402
    PROJECT_SCHEMA,
    ProjectValidationFailed,
    normalize_project,
)
from maw.project_tracks import get_main_track, make_project  # noqa: E402
from maw.project_io import (  # noqa: E402
    confirm_source,
    isolate_source_caches,
    default_audio_track_from_metadata,
    update_confirmed_media,
    enrich_project_media_metadata,
    selected_audio_track_from_metadata,
)
from maw.recent_projects import workbench_history_policy  # noqa: E402
from maw.local_http import LocalHTTPServer  # noqa: E402
from maw.media import (  # noqa: E402
    MEDIA_EXTENSIONS,
    VIDEO_EXTENSIONS,
    MediaConversionError,
    MediaResolutionError,
    MediaStatus,
    convert_media_for_browser,
    project_mp3_m4a,
    encode_mp3_m4a,
    mp3_seek_risk,
    read_bwf_time_reference,
    requires_source_confirmation,
    resolve_project_media,
)
from maw.media_identity import FileRevision, file_revision, reliable_revision, source_fingerprint  # noqa: E402
from maw.project_io import INLINE_CACHE_KEYS, rebase_project_media, serialize_project_snapshot  # noqa: E402
from maw.waveform import (  # noqa: E402
    audio_track_from_payloads,
    waveform_matches_media,
)
from maw.lottie_glyphs import LottieGlyphError, vectorize_lottie_animation  # noqa: E402


MAX_RECENT_PROJECTS = 10
MAX_ASS_STYLE_LIBRARY_BYTES = 512 * 1024
# 单帧预览和烧录携带整份 ASS。说话人底框可能将一条事件拆成两条并增加透明度标签。
MAX_ASS_TEXT_BYTES = 24 * 1024 * 1024
MAX_ASS_REQUEST_BYTES = 2 * MAX_ASS_TEXT_BYTES
MAX_SRT_BURN_TEXT_BYTES = 8 * 1024 * 1024
MAX_UNVERIFIED_ASS_REQUEST_BYTES = 16 * 1024 * 1024
# 间隔列表由浏览器传入，仅含毫秒边界；限制数量避免不必要的 JSON/FFmpeg 清单负载。
MAX_GAP_REMOVED_INTERVALS = 100_000
# 烧录叠加的表情包输入数上限：每张唯一图片一个 FFmpeg 输入，防止误操作
# 把滤镜图撑到不可用；正常工程用到的表情包远小于该值。
MAX_BURN_STICKER_INPUTS = 32
# 方案二按 (表情包, 字幕句) 产生 placement，每个 placement 一个 overlay 节点
# （同一图片经 split 复用一个输入）；上限防误操作把滤镜图撑到不可用。
MAX_BURN_STICKER_PLACEMENTS = 1000
# 静态位图用 -loop 1 提供连续帧；GIF/动态 WebP 按自带循环播放，不做静态化处理。
BURN_STICKER_LOOP_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".bmp"})
# overlay 的 shortest=1 在「任一输入终止」时截断输出，因此每个表情包输入都必须
# 无限化，让主视频恒为最短输入：
# - 静态位图用 -loop 1 提供无限帧；
# - GIF demuxer 默认 ignore_loop=1（忽略文件循环元数据播一遍就停），动图表情包
#   需要遵循自带循环次数（0 = 无限）与浏览器预览一致；再叠加 -stream_loop -1
#   兜底有限循环（loop=N）GIF 的文件 EOF，避免成为短输入；
# - WebP demuxer 没有循环机制（静态单帧即 EOF），用 -stream_loop -1 无限重放。
BURN_STICKER_GIF_EXTENSION = ".gif"
# FFmpeg 的 webp demuxer 不支持动画：动画 WebP 解码 0 帧会让 overlay 拿不到
# 次输入帧、输出空文件。_is_animated_webp 按 RIFF chunk 结构读 VP8X 动画标志，
# 命中即拒绝并提示改格式。
BURN_STICKER_WEBP_EXTENSION = ".webp"
STICKER_WEBP_PROBE_BYTES = 64 * 1024
MAX_SAFE_JSON_INTEGER = 9_007_199_254_740_991
# libass 单帧渲染是交互动作，超时视为环境异常而不是让请求挂起。
ASS_FRAME_RENDER_TIMEOUT_SEC = 120
BUILTIN_WORKSPACE_IDS = frozenset({"classic", "wave-right", "three-fold", "cinema"})
ONBOARDING_STATUSES = frozenset({"completed", "skipped"})
PRPROJ_CAPABILITY = {
    "ok": False,
    "capability": "prproj",
    "supported": False,
    "reason": "no_pinned_writer_or_profile",
    "profile": None,
    "route": "/api/prproj",
}
STICKER_IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"})

# 省略 --port 时从这里开始找空闲端口；连续这么多个都不可用属于异常环境，给出明确报错。
EDITOR_PORT_ATTEMPTS = 64


class ByteRange(NamedTuple):
    start: int
    end: int


@dataclass(frozen=True)
class ServerProject:
    data: dict
    json_path: Path | None
    media_path: Path | None
    sticker_root: Path | None
    stickers: list[dict]
    source_media_path: Path | None = None
    workbench_resume_key: str = ""
    reapeaks_path: Path | None = None
    audio_track: int = 0
    default_audio_track: int = 0
    import_changes: tuple[dict, ...] = ()
    source_schema: str = PROJECT_SCHEMA
    requires_identity_upgrade: bool = False
    requires_cue_style_upgrade: bool = False
    waveform_pending: bool = False
    disk_revision: DiskRevision | None = None
    mp3_conversion: str = ""
    # Runtime pins are independent of a save payload and change only on load.
    media_revisions: tuple[tuple[Path, FileRevision], ...] = ()

    def require_current_media(self) -> None:
        # Never perform a multi-GB validation under the server's settings lock.
        # A transport with no trustworthy change stamp must fail closed.
        if any(not reliable_revision(stamp) for _, stamp in self.media_revisions):
            raise ProjectBindingChangedError("当前磁盘无法核对文件变更，请复制原片到本地磁盘后重新关联")
        try:
            if all(file_revision(path) == stamp for path, stamp in self.media_revisions):
                return
        except OSError:
            pass
        raise ProjectBindingChangedError("原片或播放缓存已变化，请重新打开工程并确认媒体")

    def retain_source_for_save(self, incoming: dict) -> bool:
        """A browser-local replacement is not permission to serve a new path.

        Keep the original evidence when an older client only updates words.
        Even at the same basename, a different digest revokes the bound media.
        """
        if self.media_path is None:
            return True
        if self.data.get("media") != incoming.get("media"):
            return False
        previous_metadata = self.data.get("media_metadata") or {}
        previous = previous_metadata.get("source_fingerprint")
        metadata = incoming.get("media_metadata") or {}
        if requires_source_confirmation(incoming):
            return False
        if previous_metadata.get("cache_policy") == "content-v1" and "cache_policy" not in metadata:
            metadata = incoming["media_metadata"] = {**metadata, "cache_policy": "content-v1"}
        if previous and "source_fingerprint" not in metadata:
            incoming["media_metadata"] = {**metadata, "source_fingerprint": previous}
            return True
        return previous == metadata.get("source_fingerprint")

    @property
    def requires_migration_save_as(self) -> bool:
        return self.source_schema != PROJECT_SCHEMA or self.requires_identity_upgrade or self.requires_cue_style_upgrade


ProjectLoadProgressCallback = Callable[[str, int], None]
ProjectLoader = Callable[[ProjectLoadProgressCallback], ServerProject]


@dataclass(frozen=True)
class RecentProject:
    """A project explicitly opened by the local editor; never a scanned file."""

    path: Path
    name: str

    def to_json(self) -> dict[str, object]:
        payload: dict[str, object] = {"path": str(self.path), "name": self.name}
        if not self.path.is_file():
            payload["exists"] = False
        return payload


# Only personal editor preferences are portable between local WebView origins.
# Project history, media, recovery data, API keys and authorization stay in their own stores.
WEBVIEW_PREFERENCE_KEYS = frozenset({
    "mawe.language", "moy.asr.editor.settings.v1", "moy.asr.editor.shortcuts.v1",
    "mawe-command-palette-recents", "moy.asr.editor.ai.prompts.v1",
    "mawe.ai.assistant.mode", "mawe.ai.personal", "mawe.ai.review.internal", "mawe.ai.review.external", "mawe.burnVideoEncoding",
    "moy.asr.editor.sticker-root.v1", "mawe-filmstrip-mode", "mawe-filmstrip-decode",
    "moy.asr.waveform.settings.v1", "mawe.waveform.dragMode.v1",
    "moy.asr.editor.settings.window.v1", "moy.asr.editor.settings.window_size.v1",
    "moy.asr.editor.settings.window_tab.v1", "moy.asr.project.settings.tab.v1",
    "moy.asr.project.settings.position.v1", "moy.asr.gap_remove.advanced_open.v1",
    "moy.asr.gap_remove.disable_open.v1", "moy.asr.gap_remove.panel.v1",
    "moy.asr.help.panel.v1", "moy.asr.help.panel.size.v1", "moy.asr.markers.panel.v1",
    "moy.asr.auto_merge.panel.v2", "moy.asr.subtitle_extend.panel.v1",
    "moy.asr.editor.text-cut-panel.v1", "moy.asr.ass_style.window.v1",
    "moy.asr.ass_frame.window.v1", "moy.asr.editor.textTimingPanelPosition.v1",
    "mawe.audioProcessingPanelPosition",
})


def _webview_preferences(data: object) -> dict[str, str]:
    if not isinstance(data, dict):
        return {}
    return {key: value for key, value in data.items()
            if key in WEBVIEW_PREFERENCE_KEYS and isinstance(value, str) and len(value) <= 256 * 1024}


@dataclass(frozen=True)
class ServerSettings:
    auto_open_last_project: bool = True
    recent_projects: tuple[RecentProject, ...] = field(default_factory=tuple)
    saved_workspaces: dict[str, dict[str, object]] = field(default_factory=dict)
    preset_workspaces: dict[str, dict[str, object]] = field(default_factory=dict)
    active_workspace_name: str = ""
    onboarding_status: str = ""
    ai_preferences: dict[str, bool] = field(default_factory=dict)
    webview_preferences: dict[str, str] = field(default_factory=dict)


class SaveProjectError(ValueError):
    """A client attempted a save outside the server's explicit project scope."""

    def __init__(self, message: str, message_id: str):
        super().__init__(message)
        self.message_id = message_id


class RecentProjectError(ValueError):
    """A client attempted to open a project that was not explicitly remembered."""


class AttachProjectError(ValueError):
    """A browser-opened project could not be bound to its on-disk file."""


class ProjectMutationInProgressError(RuntimeError):
    """Another project create/save operation currently owns the mutation lock."""


class StickerExportInProgressError(RuntimeError):
    """Another portable sticker export currently owns the sticker lock."""


class StickerRevisionChangedError(ValueError):
    pass


def check_sticker_revision(request: dict, revision: str) -> None:
    if "stickerRevision" in request and (not isinstance(request["stickerRevision"], str)
            or not request["stickerRevision"].isascii() or not request["stickerRevision"]
            or not secrets.compare_digest(request["stickerRevision"], revision)):
        raise StickerRevisionChangedError("sticker_revision_changed")


def timeline_has_stickers(value) -> bool:
    pending = [value]
    while pending:
        item = pending.pop()
        if isinstance(item, dict):
            metadata = item.get("metadata")
            moy = metadata.get("moy") if isinstance(metadata, dict) else None
            if item.get("OTIO_SCHEMA") == "Clip.2" and isinstance(moy, dict) and isinstance(moy.get("sticker_rel"), str) and moy["sticker_rel"].strip():
                return True
            pending.extend(item.values())
        elif isinstance(item, list):
            pending.extend(item)
    return False


class TimelineOtiozExportInProgressError(RuntimeError):
    """Another timeline OTIOZ export currently owns the timeline lock."""


class LottieExportInProgressError(RuntimeError):
    """Another dynamic-caption export currently owns the Lottie lock."""


class OgrafExportInProgressError(RuntimeError):
    """Another dynamic-caption export currently owns the OGraf lock."""


def default_settings_path() -> Path:
    """Return a per-user app-data path, outside the project and browser storage."""
    return default_server_settings_path()


def load_default_server_settings() -> ServerSettings:
    """A fresh preview does not auto-open a 1.x project."""
    return read_server_settings(default_settings_path())


def read_server_settings(path: Path, *, for_update: bool = False) -> ServerSettings:
    """Startup can use defaults. A failed re-read must never authorize overwriting settings."""
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        if for_update:
            raise
        return ServerSettings()
    if not isinstance(payload, dict):
        if for_update:
            raise ValueError("编辑器配置无效，已保留原文件")
        return ServerSettings()

    projects: list[RecentProject] = []
    seen: set[Path] = set()
    values = payload.get("recent_projects", [])
    if isinstance(values, list):
        for value in values:
            if not isinstance(value, dict) or not isinstance(value.get("path"), str):
                continue
            try:
                project_path = Path(value["path"]).expanduser().resolve()
            except OSError:
                continue
            if project_path in seen:
                continue
            seen.add(project_path)
            name = value.get("name")
            projects.append(RecentProject(
                path=project_path,
                name=name if isinstance(name, str) and name else project_path.name,
            ))
            if len(projects) == MAX_RECENT_PROJECTS:
                break
    saved_workspaces: dict[str, dict[str, object]] = {}
    raw_workspaces = payload.get("saved_workspaces", {})
    if isinstance(raw_workspaces, dict):
        for name, workspace in raw_workspaces.items():
            if isinstance(name, str) and 1 <= len(name) <= 60 and isinstance(workspace, dict):
                saved_workspaces[name] = copy.deepcopy(workspace)
    preset_workspaces: dict[str, dict[str, object]] = {}
    raw_preset_workspaces = payload.get("preset_workspaces", {})
    if isinstance(raw_preset_workspaces, dict):
        for name, workspace in raw_preset_workspaces.items():
            if name in BUILTIN_WORKSPACE_IDS and isinstance(workspace, dict):
                preset_workspaces[name] = copy.deepcopy(workspace)
    active_workspace_name = payload.get("active_workspace_name")
    onboarding_status = payload.get("onboarding_status")
    ai_preferences = payload.get("ai_preferences")
    if not isinstance(ai_preferences, dict):
        ai_preferences = {}
    return ServerSettings(
        webview_preferences=_webview_preferences(payload.get("webview_preferences")),
        ai_preferences={name: ai_preferences[name] for name in ("aiEnabled", "aiAssistant")
                        if isinstance(ai_preferences.get(name), bool)},
        auto_open_last_project=payload.get("auto_open_last_project") is not False,
        recent_projects=tuple(projects),
        saved_workspaces=saved_workspaces,
        preset_workspaces=preset_workspaces,
        active_workspace_name=active_workspace_name if active_workspace_name in saved_workspaces else "",
        onboarding_status=(
            onboarding_status
            if isinstance(onboarding_status, str) and onboarding_status in ONBOARDING_STATUSES
            else ""
        ),
    )


def write_server_settings(path: Path, settings: ServerSettings) -> None:
    """Atomically persist the local list with LF line endings."""
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "version": 1,
        "auto_open_last_project": settings.auto_open_last_project,
        "recent_projects": [project.to_json() for project in settings.recent_projects],
        "saved_workspaces": settings.saved_workspaces,
        "preset_workspaces": settings.preset_workspaces,
        "active_workspace_name": settings.active_workspace_name,
        "onboarding_status": settings.onboarding_status,
        "ai_preferences": settings.ai_preferences,
        "webview_preferences": settings.webview_preferences,
    }
    fd, temp_name = tempfile.mkstemp(prefix=f".{path.stem}.", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as output:
            json.dump(payload, output, ensure_ascii=False, indent=2)
            output.write("\n")
        os.replace(temp_name, path)
    except Exception:
        # 保留未完成的临时文件以便排障；不要静默删除用户可恢复的文件。
        raise


def remember_project(settings: ServerSettings, project_path: Path) -> ServerSettings:
    """Move one explicitly opened project to the front, retaining only ten entries."""
    if project_path.name.lower().endswith('.mosp-bak'):
        return settings
    resolved = project_path.expanduser().resolve()
    recent = [RecentProject(resolved, resolved.name)]
    recent.extend(item for item in settings.recent_projects if item.path != resolved)
    return replace(settings, recent_projects=tuple(recent[:MAX_RECENT_PROJECTS]))


def parse_byte_range(value: str | None, size: int) -> ByteRange | None:
    """Parse one RFC 7233 bytes range; raise ValueError for an invalid range."""
    if not value:
        return None
    if size <= 0 or not value.startswith("bytes="):
        raise ValueError("unsupported range")
    spec = value[6:].strip()
    if not spec or "," in spec or "-" not in spec:
        raise ValueError("invalid range")
    start_text, end_text = (part.strip() for part in spec.split("-", 1))
    if not start_text:
        if not end_text or not end_text.isdigit():
            raise ValueError("invalid suffix range")
        length = int(end_text)
        if length <= 0:
            raise ValueError("invalid suffix length")
        return ByteRange(max(0, size - length), size - 1)
    if not start_text.isdigit() or (end_text and not end_text.isdigit()):
        raise ValueError("invalid range")
    start = int(start_text)
    if start >= size:
        raise ValueError("range starts after file")
    end = min(int(end_text), size - 1) if end_text else size - 1
    if end < start:
        raise ValueError("range end before start")
    return ByteRange(start, end)


def resolve_media_path(json_path: Path, data: dict, explicit_media: str | None) -> Path:
    resolution = resolve_project_media(json_path, data, explicit_media)
    if not resolution.loadable:
        raise MediaResolutionError(resolution)
    assert resolution.resolved_path is not None
    return resolution.resolved_path


class AssFrameError(ValueError):
    """单帧 ASS 实际画面渲染失败（缺少 FFmpeg、libass 滤镜或视频画面）。"""

    def __init__(self, message: str, *, code: str = "ASS_FRAME_RENDER_FAILED") -> None:
        super().__init__(message)
        self.code = code


class WorkbenchMediaProbeError(ValueError):
    """Bound video source is absent, unreadable, or ambiguous."""


def probe_workbench_source(path: Path, ffprobe_path: Path) -> dict:
    """Inspect the same single ordinary video stream used by the exporters."""
    command = [
        str(ffprobe_path), "-v", "error", "-show_entries",
        "stream=codec_type,width,height,avg_frame_rate,r_frame_rate,channels,sample_rate"
        ":stream_disposition=attached_pic:stream_tags=timecode:format=duration:format_tags=timecode",
        "-of", "json", str(path),
    ]
    try:
        completed = subprocess.run(
            command, capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=10, check=True, startupinfo=startupinfo(), creationflags=creationflags(),
        )
        payload = json.loads(completed.stdout)
        streams = payload["streams"]
        raw_duration = payload["format"]["duration"]
        if not isinstance(raw_duration, str):
            raise ValueError("invalid source duration")
        seconds = Decimal(raw_duration)
        if (not isinstance(streams, list) or not all(isinstance(stream, dict) for stream in streams)
                or not seconds.is_finite() or not 0 < seconds < 9_000_000_000_000):
            raise ValueError("invalid source stream metadata")
    except (OSError, subprocess.SubprocessError, KeyError, TypeError, ValueError, InvalidOperation) as error:
        raise WorkbenchMediaProbeError("source-probe-unavailable") from error

    video = [stream for stream in streams if stream.get("codec_type") == "video"]
    disposition = video[0].get("disposition") if len(video) == 1 else None
    if not isinstance(disposition, dict) or disposition.get("attached_pic") != 0:
        raise WorkbenchMediaProbeError("not-single-video")

    def ratio(value) -> Fraction | None:
        if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]{0,8}/[1-9][0-9]{0,8}", value):
            return Fraction(value)
        return None

    def positive(value) -> int | None:
        if type(value) is int and 0 < value <= 10_000_000:
            return value
        if isinstance(value, str) and re.fullmatch(r"[1-9][0-9]{0,6}", value):
            return int(value)
        return None

    stream = video[0]
    average, nominal = [ratio(stream.get(field)) for field in ("avg_frame_rate", "r_frame_rate")]
    observed = average or nominal
    metadata = {}
    if observed is not None:
        metadata.update(video_fps=float(observed), video_fps_ratio=f"{observed.numerator}/{observed.denominator}")
    width, height = [positive(stream.get(field)) for field in ("width", "height")]
    if width and height:
        metadata.update(video_width=width, video_height=height)
    metadata["audio_tracks"] = [
        {"audio_index": index, "channels": positive(audio.get("channels")), "sample_rate": positive(audio.get("sample_rate"))}
        for index, audio in enumerate(stream for stream in streams if stream.get("codec_type") == "audio")
    ]
    # Container rate fields are useful evidence but not a frame-by-frame CFR
    # proof. An agreeing pair still requires confirmation before XML export.
    disagreement = average is not None and nominal is not None and average != nominal
    timecode_tags = [entry.get("tags") for entry in [*streams, payload["format"]]]
    nonzero_timecode = any(
        isinstance(tags, dict) and isinstance(value, str)
        and re.fullmatch(r"[0-9]{2}:[0-9]{2}:[0-9]{2}[:;][0-9]{2}", value.strip())
        and value.strip() not in {"00:00:00:00", "00:00:00;00"}
        for tags in timecode_tags if isinstance(tags, dict)
        for key, value in tags.items() if key.lower() == "timecode"
    )
    return {"mediaMetadata": metadata, "durationMs": int(seconds * 1000),
            "nonzeroTimecode": nonzero_timecode,
            "rateEvidence": "rates-disagree" if disagreement else "cadence-not-verified"}


class GapRemovedVideoExportError(ValueError):
    """The gap-removed video request or its FFmpeg output is invalid."""

    def __init__(self, message: str, *, details: object = None) -> None:
        super().__init__(message)
        self.details = str(details).strip()[-4000:] if details else None


class GapRemovedVideoExportInProgressError(RuntimeError):
    """Another gap-removed video export is currently using FFmpeg."""


class BurnVideoExportError(ValueError):
    """ASS burn-in request or its FFmpeg output is invalid."""

    def __init__(self, message: str, *, details: object = None, kind: str | None = None) -> None:
        super().__init__(message)
        self.details = str(details).strip()[-4000:] if details else None
        self.kind = kind


class ProjectBindingChangedError(RuntimeError):
    """The client export snapshot belongs to an obsolete project binding."""


class GapRemovedMediaSource(NamedTuple):
    path: Path
    kind: str
    audio_track: int

    @property
    def output_extension(self) -> str:
        return ".wav" if self.kind == "audio" else self.path.suffix.lower()


GAP_REMOVED_MEDIA_MIMES = {
    ".wav": "audio/wav", ".mp4": "video/mp4", ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo", ".mov": "video/quicktime", ".wmv": "video/x-ms-wmv",
    ".flv": "video/x-flv", ".webm": "video/webm", ".ts": "video/mp2t", ".m4v": "video/x-m4v",
}


def gap_removed_export_error_payload(error: Exception) -> dict:
    """Keep diagnostics available without presenting raw tool output as a toast."""
    return exception_payload(error, errorDetails=getattr(error, "details", None))


def gap_removed_job_snapshot(job: MediaJob) -> dict:
    with job.manager.lock:
        snapshot = job.snapshot()
        timeline = getattr(job, "video_timeline", None)
        if timeline is not None:
            snapshot["videoTimeline"] = timeline
        return snapshot


class GapRemovedVideoStream(NamedTuple):
    codec_signature: tuple[object, ...]
    disposition: tuple[str, ...]
    language: str | None
    title: str | None
    handler_name: str | None


class GapRemovedVideoProbe(NamedTuple):
    streams: tuple[GapRemovedVideoStream, ...]
    start_time: Decimal
    stream_metadata: tuple[dict, ...] = ()
    format_name: str = ""


def normalize_gap_removed_intervals(value: object) -> list[tuple[int, int]]:
    """Validate ordered half-open source-media intervals in integer milliseconds."""
    if not isinstance(value, list) or not value:
        raise GapRemovedVideoExportError("去空隙保留区间为空或格式不正确")
    if len(value) > MAX_GAP_REMOVED_INTERVALS:
        raise GapRemovedVideoExportError("去空隙保留区间数量过多")
    intervals: list[tuple[int, int]] = []
    previous_end = -1
    for index, interval in enumerate(value):
        if not isinstance(interval, dict):
            raise GapRemovedVideoExportError(f"第 {index + 1} 个保留区间格式不正确")
        start = interval.get("startMs")
        end = interval.get("endMs")
        if (
            isinstance(start, bool) or not isinstance(start, int)
            or isinstance(end, bool) or not isinstance(end, int)
            or not 0 <= start < end <= MAX_SAFE_JSON_INTEGER
        ):
            raise GapRemovedVideoExportError(f"第 {index + 1} 个保留区间时间无效")
        if start < previous_end:
            raise GapRemovedVideoExportError("去空隙保留区间必须按时间排序且不能重叠")
        intervals.append((start, end))
        previous_end = end
    return intervals


def _probe_gap_removed_video(
    path: Path, ffprobe_path: Path, *, job: MediaJob | None = None, require_video: bool = True,
) -> GapRemovedVideoProbe:
    command = [
        str(ffprobe_path), "-v", "error", "-show_entries",
        "stream=codec_type,codec_name,profile,codec_tag_string,width,height,channels,sample_rate,channel_layout,nal_length_size"
        ":stream_disposition:stream_tags:format=start_time,format_name",
        "-of", "json", str(path),
    ]
    try:
        completed = job.run_command(command) if job else subprocess.run(
            command, capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=120, check=False, startupinfo=startupinfo(), creationflags=creationflags(),
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise GapRemovedVideoExportError("无法读取视频信息，请检查源文件及媒体工具", details=error) from error
    if completed.returncode != 0:
        raise GapRemovedVideoExportError("无法读取视频信息，源文件或导出结果可能损坏", details=completed.stderr)
    try:
        payload = json.loads(completed.stdout)
    except (TypeError, json.JSONDecodeError) as error:
        raise GapRemovedVideoExportError("无法读取媒体信息，请检查源文件后重试") from error
    streams = payload.get("streams") if isinstance(payload, dict) else None
    if not isinstance(streams, list) or not streams:
        raise GapRemovedVideoExportError("媒体中没有可重组的流")
    signature_fields = (
        "codec_type", "codec_name", "profile", "codec_tag_string", "width", "height",
        "channels", "sample_rate", "channel_layout",
    )
    signature: list[GapRemovedVideoStream] = []
    for stream in streams:
        if not isinstance(stream, dict) or not isinstance(stream.get("codec_type"), str):
            raise GapRemovedVideoExportError("无法读取媒体信息，请检查源文件后重试")
        dispositions = stream.get("disposition") or {}
        tags = stream.get("tags") or {}
        if not isinstance(dispositions, dict) or not isinstance(tags, dict):
            raise GapRemovedVideoExportError("无法读取媒体信息，请检查源文件后重试")
        metadata = {
            key.lower(): value for key, value in tags.items()
            if isinstance(key, str) and isinstance(value, str) and value
        }
        signature.append(GapRemovedVideoStream(
            tuple(stream.get(field) for field in signature_fields),
            tuple(sorted(key for key, value in dispositions.items() if isinstance(key, str) and value == 1)),
            metadata.get("language"),
            # MOV/MP4 exposes the track title as "name"; Matroska uses "title".
            metadata.get("title") or metadata.get("name"),
            metadata.get("handler_name"),
        ))
    if require_video and not any(item.codec_signature[0] == "video" for item in signature):
        raise GapRemovedVideoExportError("当前媒体没有视频流")
    format_info = payload.get("format", {})
    if not isinstance(format_info, dict):
        raise GapRemovedVideoExportError("视频包含无效的媒体起始时间，请检查源文件后重试")
    raw_start_time = format_info.get("start_time")
    # FFprobe omits an unavailable start time. An explicit malformed or
    # non-finite value must fail instead of silently shifting the kept regions.
    if raw_start_time is None:
        start_time = Decimal(0)
    else:
        if isinstance(raw_start_time, bool) or not isinstance(raw_start_time, (str, int, float)):
            raise GapRemovedVideoExportError("视频包含无效的媒体起始时间，请检查源文件后重试")
        try:
            start_time = Decimal(str(raw_start_time))
        except InvalidOperation as error:
            raise GapRemovedVideoExportError("视频包含无效的媒体起始时间，请检查源文件后重试") from error
        # FFmpeg timestamps use signed 64-bit microseconds. Reject impossible
        # finite magnitudes before arithmetic/formatting can overflow.
        if not start_time.is_finite() or start_time.copy_abs() > Decimal("9223372036854.775807"):
            raise GapRemovedVideoExportError("视频包含无效的媒体起始时间，请检查源文件后重试")
    stream_metadata = tuple({"codec_name": stream.get("codec_name"), "nal_length_size": stream.get("nal_length_size")}
                            for stream in streams)
    return GapRemovedVideoProbe(tuple(signature), start_time, stream_metadata, str(format_info.get("format_name") or ""))


def _gap_removed_video_streams_match(
    source: tuple[GapRemovedVideoStream, ...],
    output: tuple[GapRemovedVideoStream, ...],
) -> bool:
    if len(source) != len(output):
        return False
    for original, rebuilt in zip(source, output):
        if original.codec_signature != rebuilt.codec_signature or original.disposition != rebuilt.disposition:
            return False
        for metadata_key in ("language", "title", "handler_name"):
            expected = getattr(original, metadata_key)
            if expected is not None and expected != getattr(rebuilt, metadata_key):
                return False
    return True


def rebuild_gap_removed_video(
    source_path: Path,
    intervals: list[tuple[int, int]],
    output_path: Path,
    *,
    ffmpeg_path: Path,
    ffprobe_path: Path,
    job: MediaJob | None = None,
) -> Path:
    """Stream-copy all source streams for the kept intervals into a private output file."""
    try:
        source = source_path.expanduser().resolve(strict=True)
    except OSError as error:
        raise GapRemovedVideoExportError("当前工程的源媒体文件不存在") from error
    if not source.is_file() or source.suffix.lower() not in VIDEO_EXTENSIONS:
        raise GapRemovedVideoExportError("当前工程绑定的媒体不是受支持的视频文件")
    if output_path.suffix.lower() != source.suffix.lower():
        raise GapRemovedVideoExportError("输出容器扩展名必须与源视频一致")
    if not intervals:
        raise GapRemovedVideoExportError("去空隙保留区间为空")

    if job:
        job.update("preparing")
    input_probe = _probe_gap_removed_video(source, ffprobe_path, job=job)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    def run(command, *, timeout=120, duration_ms=None):
        return job.run_command(command, timeout=timeout, duration_ms=duration_ms) if job else subprocess.run(
            command, capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=timeout, check=False, startupinfo=startupinfo(), creationflags=creationflags())

    # File-backed packet indexes bound memory; private plans are disposed with
    # the export, including cancellation and a failed verification.
    with tempfile.TemporaryDirectory(prefix="video-plan-", dir=output_path.parent) as temporary:
        try:
            return _copy_gap_removed_video(source, intervals, output_path, input_probe,
                ffmpeg_path, ffprobe_path, Path(temporary), run, job)
        except VideoTimelineError as error:
            output_path.unlink(missing_ok=True)
            raise GapRemovedVideoExportError(str(error), details=error.details) from error


def _copy_gap_removed_video(source, intervals, output_path, input_probe, ffmpeg_path,
                            ffprobe_path, directory, run, job):
    input_signature = input_probe.streams
    kinds = ["attachment" if "attached_pic" in stream.disposition else stream.codec_signature[0]
             for stream in input_signature]
    check_cancelled = job.check_cancelled if job else lambda: None
    plan = prepare_video_copy(source, intervals, kinds, input_probe.start_time,
                              directory, ffprobe_path, run, check_cancelled,
                              stream_metadata=input_probe.stream_metadata, container_name=input_probe.format_name)
    if job:
        with job.manager.lock:
            job.video_timeline = plan.timeline
    if plan.timeline.get("actualRemovedMs") == 0:
        raise VideoNoOutput(plan.timeline)
    command = [str(ffmpeg_path), "-y", "-nostdin", "-hide_banner", "-loglevel", "warning",
               "-copyts", "-i", str(source), "-map", "0", "-c", "copy", "-avoid_negative_ts", "disabled"]
    # Restore track metadata explicitly so the muxer cannot choose a different
    # default audio track or normalize away a source track title.
    for index, stream in enumerate(input_signature):
        # Rebuild HEVC parameter sets from Annex B before the muxer writes its
        # container header. Some source hvcC arrays are accepted for decoding
        # but cannot survive a direct MP4 stream copy. Target each output stream
        # separately so mixed codecs and multiple video streams remain intact.
        filters = packet_filter(plan.windows[index], kinds[index] == "video", subtitle=kinds[index] == "subtitle") if kinds[index] != "attachment" else "null"
        if plan.initial_dts[index] is not None:
            filters = f"setts=pts=PTS:dts='if(eq(DTS,NOPTS),{plan.initial_dts[index]}/TB+N*DURATION,DTS)'," + filters
        if stream.codec_signature[:2] == ("video", "hevc"):
            filters = "hevc_mp4toannexb," + filters
        # Short plans work with older FFmpeg command parsers. Large plans load
        # options from files instead of overflowing Windows argv.
        if len(filters) < 4000 and sum(len(part) + 3 for part in command) + len(filters) < 24000:
            command.extend((f"-bsf:{index}", filters))
        else:
            filter_path = directory / f"stream-{index}.bsf"
            filter_path.write_text(filters, encoding="utf-8")
            command.extend((f"-/bsf:{index}", str(filter_path)))
        command.extend((f"-disposition:{index}", "+".join(stream.disposition) or "0"))
        for metadata_key in ("language", "title", "handler_name"):
            value = getattr(stream, metadata_key)
            if value is not None:
                command.extend((f"-metadata:s:{index}", f"{metadata_key}={value}"))
    if job:
        command.extend(("-progress", "pipe:1", "-nostats"))
        job.update("rebuilding")
    command.append(str(output_path))
    if source.suffix.lower() == ".ts":
        command[-1:-1] = ["-muxdelay", "0", "-muxpreload", "0"]
    try:
        completed = run(command, timeout=86_400,
            duration_ms=plan.timeline["intervals"][-1]["outputEndMs"])
    except subprocess.TimeoutExpired as error:
        output_path.unlink(missing_ok=True)
        raise GapRemovedVideoExportError("视频重组超时") from error
    except OSError as error:
        output_path.unlink(missing_ok=True)
        raise GapRemovedVideoExportError("无法启动视频重组，请检查媒体工具", details=error) from error
    if completed.returncode != 0:
        output_path.unlink(missing_ok=True)
        if "Unrecognized option '/bsf" in completed.stderr:
            raise GapRemovedVideoExportError("当前 FFmpeg 版本不支持较多切点的流复制，请更新 FFmpeg 后重试")
        raise GapRemovedVideoExportError("视频重组失败，请检查源文件或缩短保留区间后重试", details=completed.stderr)
    if "Non-monoton" in completed.stderr:
        output_path.unlink(missing_ok=True)
        raise GapRemovedVideoExportError("导出结果出现解码时间冲突，未保存结果")
    if not output_path.is_file() or output_path.stat().st_size <= 0:
        output_path.unlink(missing_ok=True)
        raise GapRemovedVideoExportError("没有生成有效的视频文件，请检查源文件或保留区间后重试")
    try:
        if job:
            job.update("verifying")
        output_signature = _probe_gap_removed_video(output_path, ffprobe_path, job=job).streams
    except GapRemovedVideoExportError as error:
        output_path.unlink(missing_ok=True)
        raise GapRemovedVideoExportError("导出的视频未通过校验，请检查源文件或更换保留区间后重试",
                                        details=error.details or str(error)) from error
    if not _gap_removed_video_streams_match(input_signature, output_signature):
        output_path.unlink(missing_ok=True)
        raise GapRemovedVideoExportError("导出结果的媒体流与源视频不一致，未保存结果；请避免过短的保留区间")
    verify_video_packets(plan, output_path, kinds, directory, ffprobe_path, run, check_cancelled)
    return output_path


def _probe_media_duration_ms(path: Path, ffprobe_path: Path, *, job: MediaJob | None = None) -> int | None:
    """Read the container duration for FFmpeg progress; None keeps the bar indeterminate."""
    command = [
        str(ffprobe_path), "-v", "error", "-show_entries", "format=duration",
        "-of", "json", str(path),
    ]
    try:
        completed = job.run_command(command) if job else subprocess.run(
            command, capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=120, check=False, startupinfo=startupinfo(), creationflags=creationflags(),
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise BurnVideoExportError("无法读取视频时长，请检查源文件及媒体工具", details=error) from error
    if completed.returncode != 0:
        raise BurnVideoExportError("无法读取视频时长，源文件可能损坏", details=completed.stderr)
    try:
        payload = json.loads(completed.stdout)
    except (TypeError, json.JSONDecodeError) as error:
        raise BurnVideoExportError("无法读取视频时长，请检查源文件后重试") from error
    raw = payload.get("format", {}).get("duration") if isinstance(payload, dict) else None
    if raw is None:
        return None
    if isinstance(raw, bool) or not isinstance(raw, (str, int, float)):
        raise BurnVideoExportError("视频包含无效的时长信息，请检查源文件后重试")
    try:
        seconds = Decimal(str(raw))
    except InvalidOperation as error:
        raise BurnVideoExportError("视频包含无效的时长信息，请检查源文件后重试") from error
    if not seconds.is_finite() or seconds < 0:
        raise BurnVideoExportError("视频包含无效的时长信息，请检查源文件后重试")
    return min(int(seconds * 1000), 9_007_199_254_740_991)


def _burn_seconds(ms: int) -> str:
    """Format milliseconds as fixed-point seconds for FFmpeg filter expressions."""
    return format(Decimal(ms).scaleb(-3), "f")


def _fit_contain_box(box: dict, image_size: tuple[int, int] | None, align: str = "center") -> dict:
    """Compute the final on-video rectangle for one sticker inside its target box.

    contain 语义与预览层 CSS 一致：按图片纵横比缩小适配目标框（不放大）。
    fixed（方案一）框内居中；cue-left（方案二）框内右对齐 + 垂直居中——
    目标框右缘贴着字幕墨盒的间隙，图片窄于目标框时也必须贴住右缘，宽窄
    都不能移动这个右缘。图片尺寸不可读时退化为整框拉伸（罕见损坏文件）。
    """
    box_w, box_h = box["width"], box["height"]
    if image_size is None or image_size[0] < 1 or image_size[1] < 1:
        return {"x": box["x"], "y": box["y"], "width": box_w, "height": box_h}
    scale = min(box_w / image_size[0], box_h / image_size[1], 1.0)
    width = max(1, round(image_size[0] * scale))
    height = max(1, round(image_size[1] * scale))
    x = box["x"] + (box_w - width) if align == "right" else box["x"] + (box_w - width) // 2
    return {"x": x, "y": box["y"] + (box_h - height) // 2,
            "width": width, "height": height}


def _parse_burn_sticker_background(raw_background: object) -> dict | None:
    """Parse and validate the optional custom sticker background of one request.

    ``{"color": "#RRGGBB", "opacity": 0~1}``，缺省 / None 表示无自定义背景
    （保持历史行为：成片不画底衬）。颜色只收 6 位 hex，透明度收 0~1 的开区间
    左端（0 等效于不画，前端直接不发），避免歧义。
    """
    if raw_background is None:
        return None
    if not isinstance(raw_background, dict):
        raise ValueError("表情包背景参数无效")
    color = raw_background.get("color")
    opacity = raw_background.get("opacity")
    if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        raise ValueError("表情包背景颜色无效")
    if type(opacity) not in (int, float) or isinstance(opacity, bool) or not 0 < opacity <= 1:
        raise ValueError("表情包背景不透明度无效")
    return {"color": color.lower(), "opacity": float(opacity)}


def _parse_burn_sticker_inputs(raw_stickers: object, root: Path | None) -> list[dict]:
    """Parse and validate sticker overlay entries of one burn-video request.

    接受两种载荷： placements 列表（老格式，等同 fixed 模式），或
    ``{"mode": "fixed"|"cue-left", "placements": [...], "background"?}`` 对象。
    每项 placement ``{rel, x, y, width, height, intervals:[{start,end}], align?}``：
    几何是前端按视频分辨率与排版计划换算好的像素目标框，服务端读取图片尺寸做
    contain 适配——对齐取 placement 自己的 ``align``（cue-left 贴字幕段为
    ``right``、回退段为 ``center``），缺省按 mode 推断。方案二下同一 ``rel``
    会有多个 placement（每句一个），FFmpeg 输入按 ``rel`` 去重，overlay 节点
    经 split 复用同一输入。可选 ``background``（``_parse_burn_sticker_background``）
    校验后挂到每个 placement，滤镜链据此画自定义底衬。
    """
    if raw_stickers is None:
        return []
    if isinstance(raw_stickers, dict):
        mode = raw_stickers.get("mode")
        if mode not in ("fixed", "cue-left"):
            raise ValueError("表情包烧录模式无效")
        raw_placements = raw_stickers.get("placements")
        default_align = "right" if mode == "cue-left" else "center"
    else:
        raw_placements = raw_stickers
        default_align = "center"
    if raw_placements is None:
        return []
    if not isinstance(raw_placements, list):
        raise ValueError("表情包烧录参数无效")
    if not raw_placements:
        return []
    # 只有对象载荷带 background；裸列表（老格式）没有该字段，保持无底衬。
    background = _parse_burn_sticker_background(
        raw_stickers.get("background") if isinstance(raw_stickers, dict) else None)
    if len(raw_placements) > MAX_BURN_STICKER_PLACEMENTS:
        raise ValueError(f"表情包烧录条目超过上限（{MAX_BURN_STICKER_PLACEMENTS} 条）")
    if root is None:
        raise ValueError("当前工程没有激活的表情包目录，无法烧录表情包")
    placements: list[dict] = []
    seen_rels: dict[str, Path] = {}
    for item in raw_placements:
        if not isinstance(item, dict):
            raise ValueError("表情包烧录参数无效")
        rel = item.get("rel")
        if not isinstance(rel, str) or not rel.strip():
            raise ValueError("表情包烧录缺少相对路径")
        box: list[int] = []
        for key in ("x", "y", "width", "height"):
            value = item.get(key)
            # 上界防误操作：客户端发超大几何会让 FFmpeg 申请巨帧白跑一轮编码尝试
            # （65535 已覆盖全部现实分辨率，且是多数滤镜/编码器的安全上限）。
            if type(value) is not int or not 0 <= value <= 65535:
                raise ValueError(f"表情包几何参数无效：{key}")
            box.append(value)
        if box[2] < 1 or box[3] < 1:
            raise ValueError("表情包几何尺寸无效")
        raw_intervals = item.get("intervals")
        if not isinstance(raw_intervals, list) or not raw_intervals:
            raise ValueError("表情包显示区间为空")
        intervals = []
        for interval in raw_intervals:
            if not isinstance(interval, dict):
                raise ValueError("表情包显示区间无效")
            start, end = interval.get("start"), interval.get("end")
            if type(start) is not int or type(end) is not int or start < 0 or end < start:
                raise ValueError("表情包显示区间无效")
            if end > start:
                intervals.append((start, end))
        if not intervals:
            continue
        item_align = item.get("align")
        if item_align not in ("center", "right"):
            item_align = default_align
        rel = rel.strip()
        path = seen_rels.get(rel)
        if path is None:
            path = _sticker_rel_path(rel, root)
            if rel.casefold().endswith(".webp") and _is_animated_webp(path):
                raise ValueError(
                    f"表情包「{rel}」是动画 WebP，当前 FFmpeg 无法解码，暂不支持烧录；"
                    "请改用 GIF 格式（编辑器预览不受影响）。")
            seen_rels[rel] = path
        try:
            image_size = edit.image_dimensions(path)
        except (OSError, ValueError):
            image_size = None
        placed = _fit_contain_box(
            {"x": box[0], "y": box[1], "width": box[2], "height": box[3]}, image_size, item_align)
        placements.append({"rel": rel, "path": path, **placed, "intervals": intervals,
                           **({"background": background} if background else {})})
    for placement in placements:
        placement["intervals"].sort()
    # 唯一图片数上限按实际参与烧录的条目统计（区间全空被跳过的条目不计）。
    unique_paths = {str(placement["path"]) for placement in placements}
    if len(unique_paths) > MAX_BURN_STICKER_INPUTS:
        raise ValueError(f"表情包烧录的图片数量超过上限（{MAX_BURN_STICKER_INPUTS} 张）")
    return placements


def _burn_sticker_background_args(background: dict | None) -> str:
    """Format one drawbox color/alpha pair for the custom sticker background."""
    alpha = format(Decimal(str(background["opacity"])), "f")
    return f"0x{background['color'][1:]}@{alpha}"


def _burn_sticker_chain_lines(stickers: list[dict], entry_label: str, *, subtitle_filter=None) -> list[str]:
    """Overlay sticker inputs between the video entry and the ass filter.

    坐标是解析阶段按图片尺寸静态算好的 contain 显示矩形（整数）——不用
    overlay 的 W/H 表达式：表达式坐标在 -stream_loop 输入下会被静默丢弃
    （FFmpeg 实测行为），纯数字坐标可靠。同一图片的多个 placement（方案二
    逐句贴放）经 split 复用一个输入，每个 placement 一个 scale + overlay
    节点；enable 取各自的显示区间。placement 自带可选 ``background`` 底衬：
    overlay 前对主画面画同矩形 drawbox（t=fill），enable 相同——底衬只盖
    图片 contain 后的实际矩形，贴纸透明区域透出底衬颜色。
    """
    input_index: dict[str, int] = {}
    unique: list[str] = []
    for sticker in stickers:
        key = str(sticker["path"])
        if key not in input_index:
            input_index[key] = len(unique)
            unique.append(key)
    counts = [0] * len(unique)
    for sticker in stickers:
        counts[input_index[str(sticker["path"])]] += 1
    lines: list[str] = []
    for index in range(len(unique)):
        source = f"[{index + 1}:v]"
        if counts[index] > 1:
            branches = "".join(f"[burn_raw{index}_{part}]" for part in range(counts[index]))
            lines.append(f"{source}split={counts[index]}{branches}")
        else:
            lines.append(f"{source}null[burn_raw{index}_0]")
    previous = entry_label
    used = [0] * len(unique)
    for placement_index, sticker in enumerate(stickers):
        input_no = input_index[str(sticker["path"])]
        raw_label = f"[burn_raw{input_no}_{used[input_no]}]"
        used[input_no] += 1
        image_label = f"[burn_stick{placement_index}]"
        output_label = f"[burn_ovl{placement_index}]"
        lines.append(f"{raw_label}scale=w={sticker['width']}:h={sticker['height']}{image_label}")
        # 半开区间 [S, E)：libass 字幕事件与视频 select 都是半开语义；用闭区间
        # between 时相邻 placement 共享的句界毫秒一旦撞上输出帧 PTS（整数秒
        # 边界在 25/30fps 下必然如此），同一帧里同一张表情包会同时命中两个
        # 位置各渲染一次。
        enable = "+".join(f"gte(t,{_burn_seconds(start)})*lt(t,{_burn_seconds(end)})"
                          for start, end in sticker["intervals"])
        # shortest=1：主视频 EOF 即终止输出；所有表情包输入都已被无限化，
        # 主视频恒为最短输入，缺省 shortest=0 会让 FFmpeg 永不退出。
        background = sticker.get("background")
        if background is not None:
            # drawbox 支持时间线 enable：底衬与贴纸共用同一显示区间，矩形用
            # 与 overlay 相同的 contain 显示矩形（贴纸透明区域透出底衬）。
            lines.append(
                f"{previous}drawbox=x={sticker['x']}:y={sticker['y']}"
                f":w={sticker['width']}:h={sticker['height']}"
                f":color={_burn_sticker_background_args(background)}:t=fill"
                f":enable='{enable}'[burn_bg{placement_index}]")
            previous = f"[burn_bg{placement_index}]"
        lines.append(f"{previous}{image_label}overlay="
                     f"x={sticker['x']}:y={sticker['y']}"
                     f":enable='{enable}':shortest=1{output_label}")
        previous = output_label
    final_filter = subtitle_filter or "ass=filename='burn.ass'"
    lines.append(f"{previous}{final_filter}[burn_video]")
    return lines


def _is_animated_webp(path: Path) -> bool:
    """Walk the RIFF chunk list and read the VP8X animation flag.

    不能在整个文件里搜 ANMF 字节：静态 WebP 的元数据或压缩数据可能恰好
    含这四个字节而被误判。动画标志在 VP8X chunk 的 flags 字节（bit 1），
    按规范动画 WebP 必有 VP8X；无 VP8X 的简单 lossy/lossless 文件非动画。
    """
    try:
        with path.open("rb") as handle:
            data = handle.read(STICKER_WEBP_PROBE_BYTES)
    except OSError:
        return False
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return False
    offset = 12
    while offset + 8 <= len(data):
        fourcc = data[offset:offset + 4]
        size = int.from_bytes(data[offset + 4:offset + 8], "little")
        if fourcc == b"VP8X":
            # 实测布局（与 edit.py 的 canvas 读取一致）：chunk data 第 0 字节是
            # flags（bit 1 = Animation），第 4-9 字节是画布宽高 -1（24-bit LE）。
            flags = data[offset + 8] if offset + 9 <= len(data) else 0
            return bool(flags & 0x02)
        # int.from_bytes 无符号，size 不会为负；chunk 声明超出文件长度（截断文件）
        # 时自然跳出循环返回 False——截断文件随后也会在 FFmpeg 解码阶段失败，
        # 无需在此伪造专门错误。
        offset += 8 + size + (size & 1)  # chunk 按偶数对齐
    return False


def _burn_sticker_input_args(stickers: list[dict]) -> list[str]:
    """Build FFmpeg input arguments: one infinitely-supplied input per unique sticker image."""
    args: list[str] = []
    seen: set[str] = set()
    for sticker in stickers:
        path = sticker["path"]
        key = str(path)
        if key in seen:
            continue
        seen.add(key)
        suffix = path.suffix.casefold()
        if suffix in BURN_STICKER_LOOP_EXTENSIONS:
            args.extend(("-loop", "1", "-i", str(path)))
        elif suffix == BURN_STICKER_GIF_EXTENSION:
            args.extend(("-stream_loop", "-1", "-ignore_loop", "0", "-i", str(path)))
        elif suffix == BURN_STICKER_WEBP_EXTENSION:
            args.extend(("-stream_loop", "-1", "-i", str(path)))
        else:
            args.extend(("-loop", "1", "-i", str(path)))
    return args


def _burn_interval_filter(
    intervals: list[tuple[int, int]],
    audio_count: int,
    stickers: list[dict] | None = None,
    audio_gain_db: float = 0,
) -> str:
    """Decode once; keep only requested frames and map both clocks to kept time.

    Video selection avoids duplicating long decoded frame queues per interval.
    Audio is trimmed at sample boundaries and padded to each requested span;
    it is concatenated separately so a rounded video frame cannot extend a join.
    表情包 overlay 挂在收缩时间轴之后、ass 之前：enable 与字幕共用同一收缩时钟，
    z-order 与编辑器预览一致（字幕显示在表情包之上）。
    """
    selected = '+'.join(f'gte(t,{_burn_seconds(start)})*lt(t,{_burn_seconds(end)})' for start, end in intervals)
    shifts = [_burn_seconds(intervals[0][0])]
    for (_, previous_end), (start, _) in zip(intervals, intervals[1:]):
        shifts.append(f'if(gte(T,{_burn_seconds(start)}),{_burn_seconds(start - previous_end)},0)')
    head = f"[0:v:0]select='{selected}',settb=AVTB,setpts='PTS-({'+'.join(shifts)})/TB'"
    if stickers:
        graph = [head + '[burn_base]'] + _burn_sticker_chain_lines(stickers, '[burn_base]')
    else:
        graph = [head + ",ass=filename='burn.ass'[burn_video]"]
    for audio in range(audio_count):
        graph.extend(_burn_audio_interval_lines(intervals, 0, audio, audio_gain_db))
    return ';\n'.join(graph) + '\n'


def _burn_audio_interval_lines(
    intervals: list[tuple[int, int]], input_index: int, audio: int, audio_gain_db: float,
) -> list[str]:
    """Select a source audio stream into the same compressed clock as captions."""
    inputs = [f'cut_audio_{audio}_{index}' for index in range(len(intervals))]
    base = f'base_audio_{audio}'
    graph = [f'[{input_index}:a:{audio}]aresample=async=1:first_pts=0,apad[{base}]']
    if len(intervals) > 1:
        graph.append(f'[{base}]asplit={len(intervals)}' + ''.join(f'[{name}]' for name in inputs))
    else:
        inputs = [base]
    outputs = []
    for index, ((start, end), name) in enumerate(zip(intervals, inputs)):
        output = f'kept_audio_{audio}_{index}'
        outputs.append(f'[{output}]')
        graph.append(f'[{name}]atrim=start={_burn_seconds(start)}:end={_burn_seconds(end)},'
                     f'asetpts=PTS-{_burn_seconds(start)}/TB[{output}]')
    gain = f',{volume_filter(audio_gain_db)}' if audio_gain_db else ''
    graph.append(''.join(outputs) + f'concat=n={len(intervals)}:v=0:a=1{gain}[burn_audio_{audio}]')
    return graph


def burn_ass_video(
    source_path: Path,
    intervals: list[tuple[int, int]],
    ass_text: str,
    output_path: Path,
    *,
    ffmpeg_path: Path,
    ffprobe_path: Path,
    job: MediaJob | None = None,
    stickers: list[dict] | None = None,
    green_screen: bool = False,
    include_audio: bool = False,
    audio_track: int = 0,
    subtitle_format: str = "ass",
    html_frames: HtmlSubtitleFrames | None = None,
    audio_gain_db: float = 0,
    crf: int = DEFAULT_BURN_CRF,
    preset: str = DEFAULT_BURN_PRESET,
    audio_bitrate: str = DEFAULT_BURN_AUDIO_BITRATE,
) -> Path:
    """Burn ASS, or convert SRT using the library's burn style before encoding.

    与「实际画面预览」和 Launcher 烧录共用约定：ASS 写入输出目录、滤镜参数
    只带文件名、进程 cwd 指向该目录，规避盘符冒号等路径转义差异。给定时
    区间时在解码后选择视频帧、按采样裁剪音轨，再映射到同一收缩时间轴；
    不把 ffconcat 的解码预滚帧当作用户保留内容。表情包 overlay 与 ass 在同
    一张滤镜图串联：单次解码单次编码，字幕渲染在表情包之上（与预览 z-order
    一致），enable 区间使用与 ass 相同的时间轴。
    """
    audio_gain_db = validate_gain_db(audio_gain_db)
    if job:
        with job.manager.lock:
            job.burn_diagnostic = {
                "mode": "green-screen" if green_screen else "gap-removed" if intervals else "full",
                "ffmpegVersion": None, "encoder": None, "attempts": [],
            }
        try:
            version_result = job.run_command([str(ffmpeg_path), "-version"], timeout=3, cwd=output_path.parent)
            version = ffmpeg_version(version_result.stdout or "") if version_result.returncode == 0 else None
            with job.manager.lock:
                job.burn_diagnostic["ffmpegVersion"] = version
        except MediaJobCancelled:
            raise
        except (OSError, subprocess.SubprocessError, RuntimeError):
            pass  # Diagnostic metadata must not prevent a normal burn.
    try:
        source = source_path.expanduser().resolve(strict=True)
    except OSError as error:
        raise BurnVideoExportError("当前工程的源媒体文件不存在") from error
    if not source.is_file() or source.suffix.lower() not in (MEDIA_EXTENSIONS if green_screen else VIDEO_EXTENSIONS):
        raise BurnVideoExportError("当前工程绑定的媒体不是受支持的视频文件")
    if subtitle_format not in {"ass", "srt", "html"}:
        raise BurnVideoExportError("不支持的字幕格式")
    if subtitle_format == "html":
        if not job or not html_frames or intervals or green_screen:
            raise BurnVideoExportError("HTML 字幕仅支持整段源视频烧录")
    elif not isinstance(ass_text, str) or not ass_text.strip():
        raise BurnVideoExportError("缺少字幕内容")
    if intervals and any(end <= start for start, end in intervals):
        raise BurnVideoExportError("去空隙保留区间无效")
    stickers = list(stickers or [])
    if intervals:
        intervals = normalize_gap_removed_intervals([
            {"startMs": start, "endMs": end} for start, end in intervals
        ])
    if green_screen and stickers:
        # 绿幕画布是固定尺寸档位，而表情包 placements 按源视频分辨率换算，
        # 直接烧会整体错位；正确支持需要前端按绿幕档位重新生成几何，先明确拒绝。
        # 若未来放开：表情包 overlay 仍应在 ass
        # 之前，保持字幕显示在表情包之上、与编辑器预览 z-order 一致。
        raise BurnVideoExportError("绿幕视频暂不支持表情包烧录")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    ass_path = output_path.with_name("burn.ass")
    probe = None
    if subtitle_format == "srt":
        probe = _probe_gap_removed_video(source, ffprobe_path, job=job)
        video = next((stream for stream in probe.streams
                      if stream.codec_signature[0] == "video" and "attached_pic" not in stream.disposition), None)
        if video is None:
            raise BurnVideoExportError("当前工程没有可用的视频画面")
        # Width/height are part of the existing stream signature, after codec/tag.
        width, height = video.codec_signature[4:6]
        resolution = (width, height) if all(type(value) is int and value > 0 for value in (width, height)) else ASS_FALLBACK_PLAY_RESOLUTION
        if job:
            job.update("subtitles")
        srt_path = output_path.with_name("burn.srt")
        srt_path.write_text(ass_text, encoding="utf-8", newline="\n")

        def run_conversion(command, *, cwd):
            return job.run_command(command, cwd=cwd) if job else subprocess.run(
                command, capture_output=True, text=True, encoding="utf-8", errors="replace",
                timeout=120, check=False, cwd=cwd, startupinfo=startupinfo(), creationflags=creationflags(),
            )

        try:
            converted = convert_srt_to_ass(srt_path, ffmpeg_path=ffmpeg_path, srt_style=None,
                                           play_resolution=resolution, run_command=run_conversion)
            converted.replace(ass_path)
            ass_text = ass_path.read_text(encoding="utf-8-sig")
        except (MediaToolError, OSError, subprocess.SubprocessError) as error:
            raise BurnVideoExportError("SRT 字幕转换失败，请检查字幕和样式", details=error) from error
    # 最终任务副本也统一归一化：旧客户端或异步字体表尚未就绪时，不能
    # 依赖前端改写；SRT 转换产物同样经过这里，保留事件和内联样式原文。
    if html_frames is None:
        if job:
            job.update("subtitles")
        ass_text, _ = normalize_ass_text_fontnames(ass_text)
        ass_path.write_text(ass_text, encoding="utf-8", newline="\n")
    sticker_input_args = _burn_sticker_input_args(stickers)
    input_args = ["-i", str(source), *sticker_input_args]
    if green_screen and intervals:
        # 字幕已按保留区间压缩；绿幕画布直接使用压缩时钟，只有可选音轨需裁剪。
        duration_ms = sum(end - start for start, end in intervals)
        duration = _burn_seconds(duration_ms)
        width, height = _green_screen_size_resolution("1080p")
        input_args = ["-f", "lavfi", "-i", f"color=c=0x00ff00:s={width}x{height}:r=30:d={duration}"]
        filter_args = ["-map", "0:v:0", "-vf", "ass=filename='burn.ass'", "-t", duration]
        if include_audio:
            if job:
                job.update("preparing")
            probe = probe or _probe_gap_removed_video(source, ffprobe_path, job=job, require_video=False)
            audio_count = sum(stream.codec_signature[0] == "audio" for stream in probe.streams)
        else:
            audio_count = 0
        if 0 <= audio_track < audio_count:
            seek_start, seek_end = intervals[0][0], intervals[-1][1]
            input_args.extend(("-ss", _burn_seconds(seek_start), "-t", _burn_seconds(seek_end - seek_start),
                               "-i", str(source)))
            relative_intervals = [(start - seek_start, end - seek_start) for start, end in intervals]
            graph_path = output_path.with_suffix(".filters")
            graph_path.write_text(';\n'.join(_burn_audio_interval_lines(
                relative_intervals, 1, audio_track, audio_gain_db)) + '\n', encoding="utf-8", newline="\n")
            filter_args.extend(("-/filter_complex", str(graph_path), "-map", f"[burn_audio_{audio_track}]"))
        else:
            filter_args.append("-an")
    elif green_screen:
        # 绿幕：lavfi 绿色画布生成纯字幕视频，源媒体仅在 include_audio 时提供
        # 音轨。互斥检查已拒绝表情包与去空隙组合，因此这里保持主线简单的
        # -vf 形状；表情包若未来放开，再以 filter_complex 形式挂在 ass 之前。
        input_args, _ = _green_screen_input(ass_path, _green_screen_size_resolution("1080p"))
        duration = input_args[-1].rsplit("d=", 1)[1]
        duration_ms = round(float(duration) * 1000)
        filter_args = ["-map", "0:v:0", "-vf", "ass=filename='burn.ass'", "-t", duration]
        if include_audio:
            input_args.extend(("-i", str(source)))
            filter_args.extend(("-map", f"1:a:{audio_track}?"))
        else:
            filter_args.append("-an")
    elif intervals:
        if probe is None:
            if job:
                job.update("preparing")
            probe = _probe_gap_removed_video(source, ffprobe_path, job=job)
        if job:
            job.update("filters")
        audio_streams = [stream for stream in probe.streams if stream.codec_signature[0] == "audio"]
        audio_count = len(audio_streams)
        # Input-side accurate seeking bounds decoding to the requested hull;
        # FFmpeg still decodes keyframe preroll before discarding it. All filter
        # clocks below are relative to this seek origin, including audio delay.
        seek_start, seek_end = intervals[0][0], intervals[-1][1]
        input_args = ["-ss", format(Decimal(seek_start).scaleb(-3), "f"),
                      "-t", format(Decimal(seek_end - seek_start).scaleb(-3), "f"),
                      "-i", str(source), *sticker_input_args]
        relative_intervals = [(start - seek_start, end - seek_start) for start, end in intervals]
        graph_path = output_path.with_suffix(".filters")
        graph_path.write_text(_burn_interval_filter(relative_intervals, audio_count, stickers, audio_gain_db),
                              encoding="utf-8", newline="\n")
        duration_ms = sum(end - start for start, end in intervals)
        # A video frame can straddle the end of an interval. Independent audio
        # concatenation and explicit output duration keep it from moving joins.
        filter_args = ["-/filter_complex", str(graph_path), "-map", "[burn_video]"]
        for audio, stream in enumerate(audio_streams):
            filter_args.extend(("-map", f"[burn_audio_{audio}]",
                                f"-map_metadata:s:a:{audio}", f"0:s:a:{audio}",
                                f"-disposition:a:{audio}", "+".join(stream.disposition) or "0"))
        duration = _burn_seconds(duration_ms)
        # Older FFmpeg clears frame duration in setpts. Infer missing packet
        # durations from decode spacing so MP4 retains the final visible frame.
        # Bound the estimate by the remaining cut time, including one-frame cuts.
        remaining = f'{duration}/TB-PTS'
        spacing = f'if(gt(NEXT_DTS,DTS),NEXT_DTS-DTS,if(N,DTS-PREV_INDTS,{remaining}))'
        packet_duration = f'if(gt(DURATION,0),DURATION,max(1,min({remaining},{spacing})))'
        filter_args.extend(("-fps_mode", "vfr", "-bsf:v",
                            f"setts=pts=PTS:dts=DTS:duration='{packet_duration}'", "-t", duration))
    elif html_frames is not None:
        manifest = html_frames.await_manifest(job)
        job.update("preparing")
        duration_ms = _probe_media_duration_ms(source, ffprobe_path, job=job)
        width, height = decoded_video_size(ffprobe_path, job)
        job.update("filters")
        # All concat entries are private server-generated numeric names.
        input_args.extend(("-f", "concat", "-safe", "0", "-protocol_whitelist", "file", "-i", str(manifest)))
        layer = 1 + len({str(sticker["path"]) for sticker in stickers})
        layer_label = f"[{layer}:v]"
        graph = []
        # Canvas follows the browser's display pixels. Anamorphic sources need
        # that layer resampled to FFmpeg's decoded raster before compositing.
        if html_frames.size != (width, height):
            graph.append(f"{layer_label}scale={width}:{height}[burn_html]")
            layer_label = "[burn_html]"
        overlay = f"{layer_label}overlay=eof_action=pass:repeatlast=0:alpha=straight"
        graph.extend(_burn_sticker_chain_lines(stickers, "[0:v:0]", subtitle_filter=overlay))
        graph_path = output_path.with_suffix(".filters")
        graph_path.write_text(";\n".join(graph) + "\n", encoding="utf-8", newline="\n")
        filter_args = ["-/filter_complex", str(graph_path), "-map", "[burn_video]", "-map", "0:a?",
                       "-fps_mode", "passthrough"]
    elif stickers:
        if job:
            job.update("preparing")
        duration_ms = _probe_media_duration_ms(source, ffprobe_path, job=job)
        if job:
            job.update("filters")
        graph_path = output_path.with_suffix(".filters")
        graph_path.write_text(';\n'.join(_burn_sticker_chain_lines(stickers, "[0:v:0]")) + '\n',
                              encoding="utf-8", newline="\n")
        filter_args = ["-/filter_complex", str(graph_path), "-map", "[burn_video]", "-map", "0:a?"]
    else:
        if job:
            job.update("preparing")
        duration_ms = _probe_media_duration_ms(source, ffprobe_path, job=job)
        filter_args = ["-map", "0:v:0", "-map", "0:a?", "-vf", "ass=filename='burn.ass'"]

    # Complex interval outputs already contain gain after each audio concat.
    # Simple audio filters also cover all mapped tracks with sticker-only video graphs.
    if audio_gain_db and not intervals and (not green_screen or include_audio):
        filter_args.extend(("-af", volume_filter(audio_gain_db)))
    requested_encoder = normalize_video_encoder(None)
    attempts = video_encoder_attempts(ffmpeg_path, requested_encoder)
    common_command = [
        str(ffmpeg_path), "-y", "-nostdin", "-hide_banner", "-loglevel", "warning",
        *input_args, *filter_args, "-map_metadata", "-1" if green_screen else "0",
        "-sws_flags", "spline+accurate_rnd+full_chroma_int",
    ]
    last_error: BurnVideoExportError | None = None
    for encoder in attempts:
        if job:
            job.begin_burn_attempt(encoder)
        output_path.unlink(missing_ok=True)
        command = [
            *common_command,
            *video_encoder_options(encoder, crf, preset),
            "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", audio_bitrate,
            "-movflags", "+faststart",
        ]
        if job:
            command.extend(("-progress", "pipe:1", "-nostats"))
        command.append(str(output_path))
        glyph_tail = ""
        def inspect_glyphs(chunk):
            nonlocal glyph_tail
            # Match warnings split across run_command's bounded reads, without
            # retaining an unbounded FFmpeg line or depending on the log tail.
            glyph_tail = (glyph_tail + chunk)[-8192:]
            missing = libass_missing_glyphs(glyph_tail)
            if missing:
                glyph, family = missing[0]
                raise BurnVideoExportError(
                    f"字幕字体「{family}」缺少字形{glyph}，已中止烧录以避免输出方框；"
                    "请在字幕样式中更换可用字体。", details=glyph_tail)
        try:
            def run_encode(args):
                if not job:
                    return subprocess.run(args, capture_output=True, text=True, encoding="utf-8", errors="replace",
                                          timeout=86_400, check=False, cwd=output_path.parent,
                                          startupinfo=startupinfo(), creationflags=creationflags())
                started = time.monotonic()
                attempt = {"encoder": encoder, "exitCode": None}
                try:
                    result = job.run_command(args, timeout=86_400, duration_ms=duration_ms,
                                             cwd=output_path.parent, on_stderr=inspect_glyphs)
                    attempt["exitCode"] = result.returncode
                    attempt.update(ffmpeg_diagnostic(result.stderr or ""))
                    return result
                except MediaJobCancelled:
                    raise
                except Exception as error:
                    attempt["exception"] = type(error).__name__
                    if isinstance(error, BurnVideoExportError):
                        attempt.update(ffmpeg_diagnostic(error.details or ""))
                    raise
                finally:
                    if not job.cancelled.is_set():
                        attempt["elapsedMs"] = round((time.monotonic() - started) * 1000)
                        job.record_burn_attempt(attempt)
            completed = run_encode(command)
            # FFmpeg 9 removed filter_complex_script. Older installations that
            # predate option-file syntax may still use it; retry only a parser
            # rejection, before any media was decoded or encoded.
            if (completed.returncode != 0 and "-/filter_complex" in command
                    and "Unrecognized option '/filter_complex'" in (completed.stderr or "")):
                command[command.index("-/filter_complex")] = "-filter_complex_script"
                completed = run_encode(command)
        except BurnVideoExportError:
            output_path.unlink(missing_ok=True)
            raise
        except subprocess.TimeoutExpired as error:
            output_path.unlink(missing_ok=True)
            raise BurnVideoExportError("视频烧录超时") from error
        except OSError as error:
            output_path.unlink(missing_ok=True)
            raise BurnVideoExportError("无法启动视频烧录，请检查媒体工具", details=error) from error
        stderr = completed.stderr or ""
        # 缺字时宁可中止也不产出方框画面；该错误不参与编码器回退。
        missing = list(libass_missing_glyphs(stderr))
        if missing:
            glyph, family = missing[0]
            output_path.unlink(missing_ok=True)
            raise BurnVideoExportError(
                f"字幕字体「{family}」缺少字形{glyph}，已中止烧录以避免输出方框；"
                "请在字幕样式中更换可用字体。", details=stderr)
        if completed.returncode != 0:
            kind = ffmpeg_failure_kind(stderr)
            message = {
                "disk-full": "源媒体所在盘空间不足，请释放空间后重试",
                "permission": "无法访问烧录文件，请检查文件权限",
                "media-decode": "无法解码源媒体，请检查源文件能否正常播放",
            }.get(kind, "FFmpeg 编码异常退出")
            last_error = BurnVideoExportError(message, details=stderr, kind=kind)
            if kind or requested_encoder != "auto" or encoder == "cpu":
                # The job manager cleans partial output and reports cleanup
                # failures separately from the original FFmpeg error.
                if not job:
                    output_path.unlink(missing_ok=True)
                raise last_error
            continue
        break
    else:
        output_path.unlink(missing_ok=True)
        raise last_error or BurnVideoExportError("没有可用的视频编码器。")
    if not output_path.is_file() or output_path.stat().st_size <= 0:
        output_path.unlink(missing_ok=True)
        raise BurnVideoExportError("没有生成有效的视频文件，请检查源文件后重试")
    return output_path


def editor_ffmpeg_binary() -> Path | None:
    """Resolve the FFmpeg binary the same way project media loading does."""
    return editor_ffmpeg_tools().ffmpeg


def editor_ffmpeg_tools():
    """Resolve the FFmpeg/FFprobe pair used for verified video export."""
    configured_ffmpeg = os.environ.get("FFMPEG_PATH") or load_env(DEFAULT_ENV_PATH).get("FFMPEG_PATH", "")
    return resolve_ffmpeg_tools(configured_path=configured_ffmpeg or None)


def ffmpeg_supports_libass(ffmpeg: Path) -> bool:
    """Probe ``ffmpeg -filters`` for the libass ``ass`` filter.

    发行版构建（如 Homebrew 默认 ffmpeg）可能不编译 libass；结果由调用方
    缓存，避免每次单帧预览都多启动一个探测进程。
    """
    try:
        probe = subprocess.run(
            [str(ffmpeg), "-hide_banner", "-loglevel", "error", "-filters"],
            capture_output=True, text=True, timeout=30,
            startupinfo=startupinfo(), creationflags=creationflags(),
        )
    except (OSError, subprocess.SubprocessError):
        return False
    for line in probe.stdout.splitlines():
        columns = line.split()
        if len(columns) >= 3 and columns[1] == "ass" and columns[2].startswith("V->"):
            return True
    return False


def render_ass_frame_png(
    media_path: Path | None,
    ass_text: str,
    time_ms: int,
    ffmpeg: Path,
) -> tuple[bytes, list[str]]:
    """Render ASS on one video frame, or a 1080P green canvas without media.

    与烧录管线共用同一套调用约定：ASS 写入临时目录、滤镜参数只带文件名、
    进程 cwd 指向该目录，规避盘符冒号等路径转义差异。返回 PNG 字节与
    libass 字体回退 warning 列表（缺字形时画面可能出现方框）。
    """
    seconds = max(0, int(time_ms)) / 1000
    with tempfile.TemporaryDirectory(prefix="maw-ass-frame-") as tmp:
        # libass 只按 nameID1 匹配字体：写 frame.ass 前把 Style 行的 Fontname
        # 归一化成本机 canonical 名，并带回替换/未找到两类告警。表不可用或
        # 没有 Style 行时归一化原样返回，行为与旧版一致。
        ass_text, font_notices = normalize_ass_text_fontnames(ass_text)
        ass_path = Path(tmp) / "frame.ass"
        with ass_path.open("w", encoding="utf-8", newline="\n") as handle:
            handle.write(ass_text)
        green_screen = media_path is None
        input_args = ["-f", "lavfi", "-i", "color=c=0x00ff00:s=1920x1080:r=30"] if green_screen else [
            # 输入侧 -ss 是快速 seek；不加 -copyts 时 ffmpeg 会把时间戳重置为
            # 从 0 开始，libass 会按错误时间判断事件是否活动，导致字幕不渲染。
            "-ss", f"{seconds:.3f}", "-copyts",
            "-i", str(media_path),
        ]
        command = [
            str(ffmpeg), "-hide_banner", "-nostdin", "-loglevel", "warning",
            *input_args,
            # Pick the first real video stream, never a large embedded cover.
            "-map", "0:v:0" if green_screen else "0:V:0",
            # Render coloured glyphs after conversion to full-resolution RGB;
            # drawing on YUV420 first subsamples their chroma before PNG encoding.
            "-sws_flags", "spline+accurate_rnd+full_chroma_int",
            # 绿幕直接把首帧 PTS 放到播放头位置，避免从 0 解码空白帧，也保持动画时钟。
            "-vf", (f"settb=1/1000,setpts={max(0, int(time_ms))}," if green_screen else "") + "format=rgb24,ass=filename='frame.ass'",
            "-frames:v", "1",
            "-c:v", "png", "-pix_fmt", "rgb24", "-f", "image2pipe", "pipe:1",
        ]
        try:
            result = subprocess.run(  # noqa: S603 - 固定参数的单帧渲染
                command, cwd=tmp, capture_output=True, timeout=ASS_FRAME_RENDER_TIMEOUT_SEC,
                startupinfo=startupinfo(), creationflags=creationflags(),
            )
        except subprocess.TimeoutExpired as error:
            raise AssFrameError("渲染当前帧超时；请重试，或检查媒体文件是否异常。") from error
        except OSError as error:
            raise AssFrameError(f"无法启动 FFmpeg：{error}") from error
        stderr = (result.stderr or b"").decode("utf-8", errors="replace")
        if result.returncode != 0 or not result.stdout:
            detail_lines = stderr.strip().splitlines()
            detail = detail_lines[-1].strip() if detail_lines else "没有输出画面"
            raise AssFrameError(
                "未能渲染当前帧：媒体可能没有视频画面（纯音频工程），或时间已超出媒体时长。"
                f"（{detail[-300:]}）"
            )
        warnings = []
        for glyph, family in libass_missing_glyphs(stderr):
            character = ""
            if glyph:
                codepoint = int(glyph.removeprefix(" U+"), 16)
                if 0 <= codepoint <= 0x10FFFF:
                    value = chr(codepoint)
                    if value.isprintable():
                        character = f"（{value}）"
            warnings.append(
                f"字幕字体「{family}」缺少字形{glyph}{character}，实际画面可能显示方框。"
            )
        # 字体名归一化结果（替换说明 + 未找到告警）追加在缺字形告警之后。
        warnings.extend(font_notices)
        return result.stdout, warnings


def _verified_cache_options(data: dict) -> dict[str, str]:
    metadata = data.get("media_metadata") or {}
    if metadata.get("cache_policy") == "content-v1":
        return {"source_identity": metadata.get("source_fingerprint") or ""}
    return {}


def load_project(
    json_path: Path,
    explicit_media: str | None,
    stickers_dir: str | None,
    *,
    no_waveform: bool,
    load_reapeaks: bool = True,
    defer_waveform: bool = False,
    peaks_per_second: int,
    progress: ProjectLoadProgressCallback | None = None,
    remember_media: bool = False,
    allow_missing_media: bool = False,
    attach_expected: dict | None = None,
) -> ServerProject:
    def report(stage: str, progress_value: int) -> None:
        if progress is not None:
            progress(stage, progress_value)

    json_path = json_path.resolve()
    report("reading_project", 5)
    if not json_path.exists():
        raise FileNotFoundError(f"JSON 文件不存在 - {json_path}")
    raw_bytes, disk_revision = read_project_snapshot(json_path)
    raw_data = json.loads(raw_bytes.decode("utf-8"))
    del raw_bytes
    imported = prepare_project(raw_data)
    if imported.validation.project is None:
        raise ProjectValidationFailed(imported.validation.errors)
    data = imported.validation.project
    source_schema = raw_data.get("schema", "moy.asr.project.v1")
    requires_identity_upgrade = not isinstance(raw_data.get("speakers"), list)
    requires_cue_style_upgrade = source_schema == PROJECT_SCHEMA and any(
        "assStyle" in cue for track in raw_data["tracks"] for cue in track["segments"]
    )
    if attach_expected is not None and not _attach_segments_match(data, attach_expected):
        raise AttachProjectError("媒体同目录的同名工程与打开的副本内容不一致，未接管")
    # A desktop open can return a subtitle-only page before resolving media.
    # Do not derive even the audio track from an unconfirmed source's peaks.
    if requires_source_confirmation(data):
        isolate_source_caches(data)
    payload_audio_track = audio_track_from_payloads(
        data.get("waveform"),
        data.get("spectral"),
        data.get("waveform_reapeaks"),
    )
    report("validating_project", 20)
    sticker_source = data.get("sticker_root")
    sticker_root: Path | None = None
    stickers: list[dict] = []
    if isinstance(sticker_source, str) and sticker_source.strip():
        try:
            sticker_root, stickers = validate_sticker_root(sticker_source)
        except (OSError, ValueError):
            sticker_root = None
    if sticker_root is None:
        fallback_source = stickers_dir or edit.get_default_sticker_dir()
        if fallback_source:
            fallback_path = Path(fallback_source).resolve()
            root_text, stickers = edit.scan_stickers(fallback_path)
            sticker_root = Path(root_text) if root_text else None

    report("preparing_media", 35)
    media_value = data.get("media")

    def verify(percent: int) -> None:
        report("verifying_media", 35 + percent // 20)

    caption_only = explicit_media is None and (not isinstance(media_value, str) or not media_value.strip())
    resolution = None if caption_only else resolve_project_media(json_path, data, explicit_media, progress=verify)
    # Preserve the reference for a future relink. Ambiguous or unverified sources
    # must still pass identity checks. Pure subtitle projects need no media work.
    if resolution is None or (allow_missing_media and explicit_media is None and resolution.status == MediaStatus.MISSING):
        if attach_expected is not None and (not allow_missing_media or requires_source_confirmation(attach_expected)):
            raise AttachProjectError("同名工程的原片或处理音轨不同，未接管")
        report("finalizing", 95)
        media_metadata = data.get("media_metadata")
        selected_audio_track = selected_audio_track_from_metadata(media_metadata)
        audio_track = payload_audio_track if selected_audio_track is None else selected_audio_track
        default_audio_track = default_audio_track_from_metadata(media_metadata)
        return ServerProject(
            data,
            json_path,
            None,
            sticker_root,
            stickers,
            source_media_path=None,
            reapeaks_path=None,
            audio_track=audio_track,
            default_audio_track=default_audio_track,
            import_changes=imported.changes,
            source_schema=source_schema,
            requires_identity_upgrade=requires_identity_upgrade, requires_cue_style_upgrade=requires_cue_style_upgrade,
            disk_revision=disk_revision,
        )

    if not resolution.loadable:
        raise MediaResolutionError(resolution)
    assert resolution.resolved_path is not None
    source_media_path = resolution.resolved_path
    pins = [(source_media_path, file_revision(source_media_path))]
    # The file could have been replaced between resolving a name and pinning
    # its runtime revision. Re-check the proof once on the pinned source.
    evidence = (data.get("media_metadata") or {}).get("source_fingerprint")
    identity = source_fingerprint(source_media_path, progress=verify)
    selected_proof = pins[0][1], identity
    if not explicit_media and evidence and identity != evidence:
        raise ValueError("原片已变化，请重新打开工程并确认媒体")
    if explicit_media:
        confirm_source(data, source_media_path, identity=identity)
    if identity:
        data["media_metadata"] = {**(data.get("media_metadata") or {}), "source_fingerprint": identity}
    if attach_expected is not None:
        # Check the file selected by the user before conversion can create
        # anything or replace the original identity with the M4A identity.
        browser_metadata = attach_expected.get("media_metadata") or {}
        server_metadata = data.get("media_metadata") or {}
        if (requires_source_confirmation(attach_expected)
                or (attach_expected.get("media") and source_media_path != Path(attach_expected["media"]).resolve())
                or any(key in browser_metadata and browser_metadata[key] != server_metadata.get(key)
                       for key in ("source_fingerprint", "selected_audio_track"))):
            raise AttachProjectError("同名工程的原片或处理音轨不同，未接管")
    media_path = source_media_path
    ffmpeg_path = editor_ffmpeg_binary()
    mp3_conversion = ""
    if source_media_path.suffix.lower() == ".mp3":
        try:
            media_path = project_mp3_m4a(source_media_path, json_path.parent, ffmpeg_path=ffmpeg_path)
        except (OSError, MediaConversionError) as error:
            mp3_conversion = "failed"
            print(f"[media] MP3 转 M4A 失败，保留原音频：{error}")
        if media_path != source_media_path:
            mp3_conversion = "converted"
            if file_revision(source_media_path) != selected_proof[0]:
                raise ValueError("转换期间原片已变化，请重新关联媒体")
            # The new M4A is persisted as the source. A playback proxy (FLV)
            # instead keeps both the original and the proxy pinned.
            source_media_path = media_path
            pins = [(source_media_path, file_revision(source_media_path))]
            identity = source_fingerprint(source_media_path, progress=verify)
            data["media_metadata"] = {"selected_audio_track": 0}
            confirm_source(data, source_media_path, identity=identity)
            payload_audio_track = 0
    if resolution.status is MediaStatus.CONVERSION_NEEDED:
        print("[media] flv 无法预览，将会自动转换成 mp4 格式")
        try:
            media_path = convert_media_for_browser(source_media_path, ffmpeg_path=ffmpeg_path, progress=verify)
        except MediaConversionError as error:
            raise MediaConversionError(f"{error}（源文件：{source_media_path}）") from error
        pins.append((media_path, file_revision(media_path)))
        print(f"[media] 已为浏览器准备播放缓存: {media_path}")
    # Keep a verified absolute reference across subsequent edits. Rebase
    # legacy, relocated and relative references against the project directory.
    if not (evidence and evidence == identity and media_value == str(source_media_path)):
        data["media"] = rebase_project_media({}, json_path, media_path=source_media_path)["media"]
    if (resolution.requested_path != source_media_path
            or (explicit_media and data["media"] != media_value)
            or _verified_cache_options(data)):
        isolate_source_caches(data)
    verified_cache = _verified_cache_options(data)
    # 旧工程可能没有源音轨清单；在加载时补探测，确保 OTIO 导出不会只
    # 看见容器中的第一条音频流。探测失败时继续按旧工程兼容路径导出。
    data = normalize_project(enrich_project_media_metadata(data, media_path=source_media_path))
    media_metadata = data.get("media_metadata")
    selected_audio_track = selected_audio_track_from_metadata(media_metadata)
    audio_track = payload_audio_track if selected_audio_track is None else selected_audio_track
    default_audio_track = default_audio_track_from_metadata(media_metadata)
    # Playback derivatives and rejected same-name candidates never own this cache.
    reapeaks_base = source_media_path
    if defer_waveform and not no_waveform:
        existing = data.get("waveform")
        if not waveform_matches_media(existing, source_media_path, audio_track=audio_track) or existing["peaks_per_second"] != peaks_per_second:
            data.pop("waveform", None)
    elif not no_waveform:
        report("loading_waveform_cache", 40)

        def report_waveform_progress(stage: str) -> None:
            if stage == "generating":
                report("generating_waveform", 50)

        try:
            # 波形 sidecar 是"源媒体身份"的缓存：以 source_media_path（工程里
            # data["media"] 记的就是它）为键，_maw 由 waveform_sidecar_path 按
            # maw_root 计算。不能传转换后的播放缓存（可能在 _maw 里），否则会
            # 在 _maw/_maw 下重复嵌套一层。
            waveform, extracted = edit.load_or_extract_waveform(
                data.get("waveform"),
                source_media_path,
                peaks_per_second=peaks_per_second,
                ffmpeg_bin=str(ffmpeg_path) if ffmpeg_path is not None else None,
                audio_track=audio_track,
                default_audio_track=default_audio_track,
                on_progress=report_waveform_progress,
                **verified_cache,
            )
            data["waveform"] = waveform
            state = "已提取" if extracted else "使用缓存"
            print(f"[waveform] {state}: {waveform['peak_count']} peaks ({waveform['peaks_per_second']}/秒)")
            report("waveform_ready", 60)
        except (edit.WaveformError, ValueError) as error:
            data.pop("waveform", None)
            print(f"[waveform] 警告: {error}；编辑器仍可正常使用")
            report("waveform_unavailable", 60)

        if load_reapeaks and not verified_cache:
            report("loading_spectral_cache", 70)
            # 频谱缓存：源媒体旁存在 .ReaPeaks 时读取并内联下发，供波形染色。
            # 缺失/损坏/无 spectral 层一律静默降级，不影响编辑器。
            spectral = quapeaks.load_spectral_payload(
                reapeaks_base,
                peaks_per_second=peaks_per_second,
                audio_track=audio_track,
                default_audio_track=default_audio_track,
            )
            if spectral is not None:
                data["spectral"] = spectral
                print(f"[spectral] 已加载 {spectral['peak_count']} 频谱点 (div={spectral['division']})")

            report("loading_reapeaks_waveform", 82)
            # reapeaks 波形层：最细 wave 层作为可选的波形形状来源（编辑器设置里切换）。
            reapeaks_wave = quapeaks.load_waveform_payload(
                reapeaks_base,
                audio_track=audio_track,
                default_audio_track=default_audio_track,
            )
            if reapeaks_wave is not None:
                data["waveform_reapeaks"] = reapeaks_wave
                print(
                    f"[reapeaks-wave] 已加载 {reapeaks_wave['peak_count']} peaks "
                    f"({reapeaks_wave['peaks_per_second']}/秒)"
                )

            report("loading_loudness_stats", 86)
            # 响度统计：整文件几个标量，用来给波形定垂直缩放（详见
            # quapeaks.extract_loudness_stats）。它是 .quapeaks 响度层的派生
            # 缓存，缺失/损坏一律静默降级，编辑器沿用用户原来的手动振幅。
            loudness = quapeaks.load_loudness_stats(
                reapeaks_base,
                audio_track=audio_track,
                default_audio_track=default_audio_track,
            )
            if loudness is not None:
                data["loudness"] = loudness
                print(
                    f"[loudness] {loudness['bin_count']} 桶 "
                    f"p95={loudness['p95']:.4f} max={loudness['max']:.4f}"
                )
    else:
        report("waveform_skipped", 60)

    report("finalizing", 95)
    if any(file_revision(path) != stamp for path, stamp in pins):
        raise ValueError("加载期间原片或播放缓存已变化，请重新关联媒体")
    if remember_media and explicit_media is not None:
        # For legacy projects the converted file belongs to Save As. An
        # explicit relink can remember the selected MP3, never that derivative.
        reference = data["media"]
        stamp = pins[0][1]
        if mp3_conversion == "converted" and (source_schema != PROJECT_SCHEMA or requires_identity_upgrade or requires_cue_style_upgrade):
            reference = rebase_project_media({}, json_path, media_path=resolution.resolved_path)["media"]
            stamp, identity = selected_proof
            if (reference == media_value and not evidence
                    and not requires_source_confirmation(raw_data)):
                reference = None
        if reference is not None:
            if not identity:
                raise ValueError("无法确认媒体内容，请重新选择完整文件")
            disk_revision = remember_project_media(
                json_path, reference, expected_revision=disk_revision, expected_source=(stamp, identity),
            )
    resume_key = ""
    # Never transfer a position to a fallback file, a relink or a different take.
    if identity and explicit_media is None and resolution.requested_path == resolution.resolved_path:
        binding = [str(json_path.resolve()), str(source_media_path.resolve()), pins[0][1], identity]
        resume_key = sha256(json.dumps(binding).encode("utf-8")).hexdigest()
    return ServerProject(
        data,
        json_path,
        media_path,
        sticker_root,
        stickers,
        source_media_path=source_media_path,
        media_revisions=tuple(pins),
        workbench_resume_key=resume_key,
        reapeaks_path=reapeaks_base,
        audio_track=audio_track,
        default_audio_track=default_audio_track,
        import_changes=imported.changes,
        source_schema=source_schema,
        requires_identity_upgrade=requires_identity_upgrade,
        requires_cue_style_upgrade=requires_cue_style_upgrade,
        mp3_conversion=mp3_conversion,
        waveform_pending=defer_waveform and not no_waveform and "waveform" not in data,
        disk_revision=disk_revision,
    )


def load_blank_project(stickers_dir: str | None) -> ServerProject:
    source = stickers_dir or edit.get_default_sticker_dir()
    sticker_root = Path(source).resolve() if source else None
    root_text, stickers = edit.scan_stickers(sticker_root) if sticker_root else ("", [])
    return ServerProject(
        make_project([], main_fields={"language": "", "model": ""}, project_fields={"media": ""}),
        None,
        None,
        Path(root_text) if root_text else None,
        stickers,
        reapeaks_path=None,
    )


def without_deferred_reapeaks(project: ServerProject) -> ServerProject:
    """Keep the self-generated waveform while omitting optional reapeaks layers.

    reapeaks can contain millions of decoded points.  The editor must be able
    to render the project before those optional layers are parsed; they are
    fetched from ``/api/waveform`` after the server starts listening.
    """
    data = dict(project.data)
    data.pop("spectral", None)
    data.pop("waveform_reapeaks", None)
    data.pop("loudness", None)
    return replace(project, data=data)


def build_server_page(
    project: ServerProject,
    settings: ServerSettings | None = None,
    request_token: str = "",
    startup_status: dict[str, object] | None = None,
    *,
    defer_reapeaks: bool = True,
    project_binding: dict[str, object] | None = None,
    native_burn: bool = False,
    sample_session: bool = False,
    sample_export_media: str | None = None,
    agent_bridge: bool = False,
    protocol_links: bool = False,
    sticker_revision: str = "",
    webview: bool = False,
) -> bytes:
    """Render with current web/ assets on every page request to prevent UI drift.

    ``defer_reapeaks`` 开启时（默认）频谱 / reapeaks 波形层不内联进页面：
    前端就绪后会经 ``/api/waveform`` 拉取（页面数据里内联这些层会让大工程
    每次渲染都多序列化数 MB，显著拖慢首页响应）。``--no-waveform`` 等关闭
    延迟加载的场景没有该端点兜底，仍需保留内联层。
    """
    # bundle 是构建产物（不入库）：每次渲染前校验与源码的一致性（改 JS 后刷新
    # 即生效），缺失或过期时自动调用仓库内 esbuild 重建，无需手动跑构建。
    ensure_bundle(ROOT, "editor", allow_build=not getattr(sys, "frozen", False))
    settings = settings or ServerSettings()
    workbench_history, workbench_history_revision = workbench_history_policy()
    startup_status = startup_status or {
        "status": "ready",
        "stage": "ready",
        "progress": 100,
        "error": "",
    }
    if project.media_path:
        media_html = edit.media_tag(project.media_path, "/media")
        source_media = project.source_media_path or project.media_path
        title = html.escape(f"MAWE（本地服务器）- {source_media.name}")
        filename_base = project.json_path.stem if project.json_path else source_media.stem
        json_display = project.json_path.name if project.json_path else "未加载工程"
        media_display = source_media.name
        media_title = f"点击复制媒体名：{source_media.name}"
        json_class = "" if project.json_path else "empty"
        media_class = ""
    else:
        media_html = '<audio id="player" preload="metadata" style="width:100%;display:block;"></audio>'
        title = html.escape(
            f"MAWE（本地服务器）- {project.json_path.name}"
            if project.json_path
            else "MAWE（本地服务器）- 用「打开工程」加载 JSON"
        )
        filename_base = project.json_path.stem if project.json_path else "untitled"
        json_display = project.json_path.name if project.json_path else "未加载工程"
        media_display = "未导入媒体"
        media_title = ""
        json_class = "" if project.json_path else "empty"
        media_class = "empty"

    gap_video_source = project.source_media_path or project.media_path
    gap_media_kind = ("video" if gap_video_source.suffix.lower() in VIDEO_EXTENSIONS else "audio") if gap_video_source else None
    can_gap_media_export = bool(project.json_path is not None and gap_video_source is not None
                               and gap_video_source.suffix.lower() in MEDIA_EXTENSIONS)
    gap_audio_track = selected_audio_track_from_metadata(project.data.get("media_metadata"))
    if gap_audio_track is None:
        gap_audio_track = default_audio_track_from_metadata(project.data.get("media_metadata"))
    page_data = copy.deepcopy(project.data)
    page_data.pop("media_time_reference", None)
    if defer_reapeaks:
        page_data.pop("spectral", None)
        page_data.pop("waveform_reapeaks", None)
        page_data.pop("loudness", None)
    if project.media_path:
        media_time_reference = read_bwf_time_reference(
            project.source_media_path or project.media_path,
        )
        if media_time_reference is not None:
            page_data["media_time_reference"] = media_time_reference
    if isinstance(page_data.get("workspace"), dict):
        page_data["workspace"].pop("navigation", None)
    project_workspace = page_data.get("workspace")
    project_selected_workspace = project_workspace.get("selectedPreset") if isinstance(project_workspace, dict) else None
    active_workspace = settings.saved_workspaces.get(settings.active_workspace_name)
    if active_workspace is not None and not project_selected_workspace:
        page_data["workspace"] = copy.deepcopy(active_workspace)
        page_data["workspace"].pop("navigation", None)
        page_data["workspace"]["selectedPreset"] = f"saved:{settings.active_workspace_name}"
    page = edit.render_editor_page(
        title=title,
        media_html=media_html,
        data_json=json.dumps(page_data, ensure_ascii=False),
        filename_base_json=json.dumps(filename_base, ensure_ascii=False),
        stickers_json=json.dumps(project.stickers, ensure_ascii=False),
        sticker_root_json=json.dumps(project.sticker_root.as_posix() if project.sticker_root else "", ensure_ascii=False),
        sticker_url_prefix_json=json.dumps("/stickers", ensure_ascii=False),
        ninja_sfx_base_url_json=json.dumps("/sfx/", ensure_ascii=False),
        editor_loading_hidden="" if startup_status.get("status") == "loading" else " hidden",
        webview_preferences_json=json.dumps({
            key: settings.webview_preferences.get(key) for key in sorted(WEBVIEW_PREFERENCE_KEYS)
        } if webview else None, ensure_ascii=False),
        server_config_json=json.dumps({
            "saveUrl": "/api/project",
            "recoveryDraftUrl": "/api/project/recovery",
            "requestToken": request_token,
            "agentBridge": agent_bridge,
            "protocolLinks": protocol_links,
            "githubStarUrl": "/api/github-star",
            "projectSwitchPageId": secrets.token_urlsafe(24),
            "stickerRootUrl": "/api/stickers/root",
            "stickerRevision": sticker_revision,
            "portableStickerExportUrl": "/api/exports/sticker-otio",
            "otiozStickerExportUrl": "/api/exports/sticker-otioz",
            "otiozTimelineExportUrl": "/api/exports/timeline-otioz",
        "gapRemovedVideoExportUrl": "/api/exports/gap-removed-video",
        "gapRemovedVideoSourceName": gap_video_source.name if gap_video_source else None,
        "canGapRemovedVideoExport": bool(
            project.json_path is not None
            and gap_video_source is not None
            and gap_video_source.suffix.lower() in VIDEO_EXTENSIONS
        ),
        "gapRemovedVideoJobsUrl": "/api/exports/gap-removed-video/jobs",
        "canGapRemovedMediaExport": can_gap_media_export,
        "burnVideoJobsUrl": BURN_JOBS,
        "burnVideoAppVersion": app_version(),
        "nativeBurnAvailable": native_burn,
        "fcp7PngJobsUrl": "/api/exports/fcp7-png/jobs",
        "canBurnVideoExport": bool(
            project.json_path is not None
            and gap_video_source is not None
            and gap_media_kind == "video"
        ),
        "canGreenScreenExport": bool(project.json_path is not None and can_gap_media_export),
        "burnVideoSourceName": gap_video_source.name if gap_video_source else None,
        "gapRemovedMediaKind": gap_media_kind if can_gap_media_export else None,
        "gapRemovedMediaSourceName": gap_video_source.name if gap_video_source else None,
        "gapRemovedMediaAudioTrack": gap_audio_track if can_gap_media_export and gap_media_kind == "audio" else None,
        "gapRemovedMediaOutputExtension": (
            ".wav" if gap_media_kind == "audio" else gap_video_source.suffix.lower()
        ) if can_gap_media_export else None,
        "gapRemovedMediaOutputMime": (
            "audio/wav" if gap_media_kind == "audio" else GAP_REMOVED_MEDIA_MIMES.get(gap_video_source.suffix.lower())
        ) if can_gap_media_export else None,
            **(project_binding or {}),
            "lottieExportUrl": "/api/exports/lottie",
            "ografExportUrl": "/api/exports/ograf",
            "waveformUrl": "/api/waveform",
            "previewAudioUrl": PREVIEW_AUDIO_URL,
            "thumbnailUrls": {"status": "/api/thumbnails", "demand": "/api/thumbnails/demand",
                              "asset": "/api/thumbnails/asset/", "release": "/api/thumbnails/release"},
            "startupStatusUrl": "/api/startup-status",
            "startupStatus": startup_status.get("status", "ready"),
            "startupStage": startup_status.get("stage", "ready"),
            "startupProgress": startup_status.get("progress", 100),
            "startupError": startup_status.get("error", ""),
            "canSave": project.json_path is not None,
            "sampleSession": sample_session,
            "sampleExportMedia": sample_export_media if sample_session else None,
            # 只随受信任 localhost 首页的启动配置下发；前端据此在仍绑定
            # 本地工程时复制完整路径。其他接口不回传该本机路径。
            "projectFilePath": str(project.json_path) if project.json_path is not None else None,
            "projectImportChanges": list(project.import_changes),
            "requiresMigrationSaveAs": project.requires_migration_save_as,
            "canPortableStickerExport": project.json_path is not None,
            "canOtozStickerExport": project.json_path is not None,
            "canOtozTimelineExport": project.json_path is not None,
            "initialStickerCount": len(project.stickers),
            "canLottieExport": project.json_path is not None,
            "canOgrafExport": project.json_path is not None,
            "mp3Conversion": project.mp3_conversion,
            "autoLoadedMediaName": (project.source_media_path or project.media_path).name if project.media_path else None,
            "autoLoadedMediaPath": str(project.source_media_path or project.media_path) if project.media_path else None,
            "workbenchHistoryEnabled": workbench_history,
            "workbenchHistoryRevision": workbench_history_revision,
            "workbenchResumeKey": project.workbench_resume_key if workbench_history else "",
            "recentProjectsUrl": "/api/recent-projects/open",
            "attachUrl": "/api/project/attach",
            "settingsUrl": "/api/settings",
            "aiPreferences": settings.ai_preferences,
            "recentProjects": [item.to_json() for item in settings.recent_projects],
            "recentProjectsLimit": MAX_RECENT_PROJECTS,
            "assStylesUrl": "/api/ass-styles",
            "textProcessingPresetsUrl": "/api/text-processing-presets",
            "assFrameUrl": "/api/ass-frame",
            "assFontAliasesUrl": "/api/ass-font-aliases",
            "assFontCoverageUrl": "/api/ass-font-coverage",
            "autoOpenLastProject": settings.auto_open_last_project,
            "savedWorkspaces": settings.saved_workspaces,
            "presetWorkspaces": settings.preset_workspaces,
            "activeWorkspaceName": settings.active_workspace_name,
            "onboardingStatus": settings.onboarding_status,
        }, ensure_ascii=False),
        app_version=html.escape(f"v{edit.get_app_version()}"),
        json_display=html.escape(json_display),
        json_name_class=json_class,
        media_name_display=html.escape(media_display),
        media_name_title=html.escape(media_title),
        media_name_class=media_class,
    )
    return page.encode("utf-8")


def _mp3_import_proof(path: Path) -> SourceProof:
    # Read the generated file before taking the binding lock, not during Save.
    stamp = file_revision(path)
    identity = source_fingerprint(path)
    if path.is_symlink() or not reliable_revision(stamp) or not identity or file_revision(path) != stamp:
        raise ValueError("无法核对转换的 M4A，请重新导入 MP3")
    return stamp, identity


def _attach_segments_match(server_project: dict, browser_project: dict) -> bool:
    """Compare stable subtitle content while tolerating legacy frame projections.

    The browser normalizes legacy millisecond projects on load and adds optional
    ``start_frame``/``end_frame`` projections.  Those projections are derived
    from the millisecond ranges and are not present in older files, so they
    must not make an otherwise identical on-disk project fail takeover.
    Frame-mode projects keep their frame fields significant and are compared as
    supplied.
    """
    if any(server_project.get(field) != browser_project.get(field)
           for field in ("speakers", "annotation_mode", "palette_size", "speaker_shortcuts")):
        return False
    server_segments = copy.deepcopy(get_main_track(server_project)["segments"])
    browser_segments = copy.deepcopy(get_main_track(browser_project)["segments"])
    if not isinstance(server_segments, list) or not isinstance(browser_segments, list):
        return server_segments == browser_segments

    def resolved_cue_styles(project, segments):
        styles = {
            entry["id"]: {field: value for field, value in entry.items() if field != "id"}
            for entry in project.get("cue_styles", [])
        }
        return [styles.get(cue.pop("cue_style_id", None)) for cue in segments]

    # Both copies have validated references, but migration can group equal
    # legacy numbers differently (e.g. 42 and 42.0) and assign different IDs.
    if resolved_cue_styles(server_project, server_segments) != resolved_cue_styles(browser_project, browser_segments):
        return False

    timebase = browser_project.get("timebase")
    frame_mode = isinstance(timebase, dict) and timebase.get("unit") == "frames"
    if not frame_mode:
        for segments in (server_segments, browser_segments):
            for segment in segments:
                if not isinstance(segment, dict):
                    continue
                segment.pop("start_frame", None)
                segment.pop("end_frame", None)
                for item in segment.get("items") or []:
                    if isinstance(item, dict):
                        item.pop("start_frame", None)
                        item.pop("end_frame", None)
    return server_segments == browser_segments


if TYPE_CHECKING:
    from maw.editor_ai import AiTaskManager


class EditorServer(LocalHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        address: tuple[str, int],
        project: ServerProject,
        *,
        settings: ServerSettings | None = None,
        settings_path: Path | None = None,
        stickers_dir: str | None = None,
        no_waveform: bool = False,
        defer_reapeaks: bool = True,
        peaks_per_second: int = edit.DEFAULT_PEAKS_PER_SECOND,
        project_loader: ProjectLoader | None = None,
        sample_path: Path | None = None,
        sample_export_media: str | None = None,
    ):
        self.defer_reapeaks = defer_reapeaks and not no_waveform
        if self.defer_reapeaks:
            project = without_deferred_reapeaks(project)
        self.project = project
        self.sample_path = sample_path.resolve() if sample_path is not None else None
        self.sample_export_media = sample_export_media
        self.sticker_revision = secrets.token_urlsafe(24)
        self.settings = settings or ServerSettings()
        self.settings_path = settings_path
        self.launcher_history: RecentProjects | None = None
        self.stickers_dir = stickers_dir
        self.no_waveform = no_waveform
        self.peaks_per_second = peaks_per_second
        self.request_token = secrets.token_urlsafe(32)
        self.agent_bridge = EditorAgentBridge(
            os.environ.get("MAW_EDITOR_AGENT_APPROVAL", "") if address[0] == "127.0.0.1" else "",
        )
        self.mp3_import_lock = threading.Lock()
        self.mp3_imports: dict[str, tuple[Path, SourceProof]] = {}
        self.save_lock = threading.Lock()
        self.sticker_lock = threading.Lock()
        self.timeline_otioz_lock = threading.Lock()
        self.lottie_lock = threading.Lock()
        self.ograf_lock = threading.Lock()
        self.settings_lock = threading.Lock()
        # Same-page intent ordering is independent of the published binding.
        self.project_switch_generations: dict[str, int] = {}
        self._project_drop: tuple[str, Path, Path | None] | None = None
        self._draft_save: tuple[str, Path] | None = None
        self.binding_generation = 1
        self.last_save_receipt: tuple[str, str | None, dict] | None = None
        self.project_write_generation = 0
        self.source_media_id = secrets.token_urlsafe(24)
        self.preview_audio = PreviewAudioManager()
        self.preview_audio.bind((self.binding_generation, self.source_media_id))
        self.reapeaks_lock = threading.Lock()
        self.ass_frame_lock = threading.Lock()
        self.workbench_probe_lock = threading.Lock()
        self.gap_removed_video_lock = threading.Lock()
        self.media_jobs = MediaJobManager(self.gap_removed_video_lock)
        self.native_burn: NativeBurnJobs | None = None
        self.protocol_inbox: EditorProtocolInbox | None = None
        self.protocol_open_result: tuple[str, dict] | None = None
        self.thumbnail_jobs = ThumbnailJobManager()
        self._ai_tasks: AiTaskManager | None = None
        self.loudness_analyzer = LoudnessAnalyzer()
        self.thumbnail_jobs.bind(project.source_media_path or project.media_path,
                                 f"{self.binding_generation}:{self.source_media_id}")
        self.libass_supported: bool | None = None
        self.libass_binary_signature: tuple[object, ...] | None = None
        self.reapeaks_generation = 0
        self.reapeaks_binding_generation = 0
        self.reapeaks_media_key: tuple[str, int | None] | None = None
        self.reapeaks_status = "pending" if self.defer_reapeaks else "disabled"
        self.reapeaks_payload: dict[str, dict] = {}
        self.reapeaks_thread: threading.Thread | None = None
        self.waveform_process: subprocess.Popen[bytes] | None = None
        self.waveform_jobs_closed = False
        self.media_cancelled = threading.Event()
        self.startup_lock = threading.Lock()
        self.project_loader = project_loader
        self.startup_thread: threading.Thread | None = None
        self.startup_status = "loading" if project_loader is not None else "ready"
        self.startup_stage = "starting" if project_loader is not None else "ready"
        self.startup_progress = 0 if project_loader is not None else 100
        self.startup_error = ""
        super().__init__(address, EditorRequestHandler)

    @property
    def ai_tasks(self) -> AiTaskManager:
        """Start one AI worker on demand; ordinary editor routes do not load its client."""
        from maw.editor_ai import AiTaskManager

        with self.settings_lock:
            if self._ai_tasks is None:
                self._ai_tasks = AiTaskManager(DEFAULT_ENV_PATH, usage_path=default_app_data_root() / "editor-ai-usage.sqlite3")
            return self._ai_tasks

    def shutdown(self) -> None:
        self.media_cancelled.set()
        try:
            self._close_waveform_jobs()
            self.preview_audio.close()
            self.loudness_analyzer.close()
            self.media_jobs.close()
            self.thumbnail_jobs.close()
        finally:
            super().shutdown()

    def server_close(self) -> None:
        self.media_cancelled.set()
        try:
            self._close_waveform_jobs()
            self.preview_audio.close()
            self.loudness_analyzer.close()
            self.media_jobs.close()
            self.thumbnail_jobs.close()
        finally:
            super().server_close()

    @contextmanager
    def _edit_settings_locked(self) -> Iterator[None]:
        """Update only after reading the latest settings under the interprocess lock."""
        path = self.settings_path
        if path is None:
            yield
            return
        with file_mutex(path.with_suffix(".lock"), timeout=5):
            try:
                self.settings = read_server_settings(path, for_update=True)
            except FileNotFoundError:
                # The first settings write has no previous file.
                pass
            previous = self.settings
            try:
                yield
                self.persist_settings()
            except BaseException:
                self.settings = previous
                raise

    def persist_settings(self) -> None:
        if self.settings_path:
            write_server_settings(self.settings_path, self.settings)

    def _bind_project_locked(self, project: ServerProject) -> None:
        """Publish a new binding while settings_lock is held, even on reopen."""
        self.agent_bridge.revoke_all()
        self.loudness_analyzer.invalidate()
        with self.media_jobs.lock:
            if self.media_jobs.active:
                self.media_jobs.cancel(self.media_jobs.active.id)
        if self.native_burn is not None:
            self.native_burn.targets.clear()
        if (self.project.sticker_root, self.project.stickers) != (project.sticker_root, project.stickers):
            self.sticker_revision = secrets.token_urlsafe(24)
        self.mp3_imports.clear()
        self.project = project
        self.binding_generation += 1
        self._project_drop = None
        self._draft_save = None
        self.last_save_receipt = None
        self.source_media_id = secrets.token_urlsafe(24)
        self.preview_audio.bind((self.binding_generation, self.source_media_id))
        self.thumbnail_jobs.bind(project.source_media_path or project.media_path,
                                 f"{self.binding_generation}:{self.source_media_id}")

    def _project_binding_payload_locked(self) -> dict[str, object]:
        pending = launcher_thumbnails_pending(self.thumbnail_jobs.path)
        base_ready = self._thumbnail_base_ready()
        return {
            "bindingGeneration": self.binding_generation,
            "sourceMediaId": self.source_media_id,
            "contentRevision": self.project.disk_revision.token if self.project.disk_revision else None,
            "requiresMigrationSaveAs": self.project.requires_migration_save_as,
            "thumbnailBinding": f"{self.binding_generation}:{self.source_media_id}",
            # A valid persisted base cache means the Launcher stage ran with
            # thumbnails enabled; without one the editor keeps its display
            # toggle off by default so opening a project never starts decoding.
            "thumbnailBaseReady": base_ready,
            "thumbnailAutoPending": pending and not base_ready,
        }

    def _thumbnail_base_ready(self) -> bool:
        from maw import thumbnail_cache
        path = self.thumbnail_jobs.path
        if not path:
            return False
        try:
            return thumbnail_cache.has_cached_frames(path)
        except (OSError, ValueError):
            return False

    def project_binding_payload(self) -> dict[str, object]:
        with self.settings_lock:
            return self._project_binding_payload_locked()

    def _check_project_binding_locked(self, binding: dict | None) -> None:
        if binding is None:  # Internal callers already own a server instance.
            return
        if (type(binding.get("bindingGeneration")) is not int
                or binding.get("bindingGeneration") != self.binding_generation
                or not isinstance(binding.get("sourceMediaId"), str)
                or binding.get("sourceMediaId") != self.source_media_id):
            raise ProjectBindingChangedError("工程绑定已变更，请重新打开工程后操作")

    def advance_project_switch(self, request: dict) -> None:
        page_id = request.get("switchPageId")
        generation = request.get("switchGeneration")
        if (not isinstance(page_id, str) or not 1 <= len(page_id) <= 128
                or type(generation) is not int or not 0 <= generation <= 9007199254740991):
            raise ValueError("工程切换标识无效")
        with self.settings_lock:
            previous = self.project_switch_generations.get(page_id, -1)
            if generation < previous:
                raise ProjectBindingChangedError("工程切换已过期")
            self.project_switch_generations[page_id] = generation

    def _check_project_switch_locked(self, request: dict | None) -> None:
        if request is None:  # Internal callers retain their existing contract.
            return
        page_id = request.get("switchPageId")
        generation = request.get("switchGeneration")
        if (not isinstance(page_id, str) or type(generation) is not int
                or self.project_switch_generations.get(page_id) != generation):
            raise ProjectBindingChangedError("工程切换已过期，请重新打开工程")

    def preview_audio_source(self, request: dict) -> tuple[tuple[int, str], PreviewAudioSource]:
        with self.settings_lock:
            self._check_project_binding_locked(request)
            project = self.project
            project.require_current_media()
            source = project.source_media_path or project.media_path
            if source is None or project.media_path is None or source.suffix.lower() not in MEDIA_EXTENSIONS:
                raise PreviewAudioMissing("当前工程没有可预览的本地音视频。")
            return (self.binding_generation, self.source_media_id), PreviewAudioSource(
                source, project.media_path, project.media_path.suffix.lower() in VIDEO_EXTENSIONS,
                project.default_audio_track, None if self.no_waveform else self.peaks_per_second,
            )

    def gap_removed_video_source_snapshot(self, request: dict) -> Path:
        """Compatibility wrapper for callers which only need the source path."""
        return self.gap_removed_media_source_snapshot(request).path

    def gap_removed_media_source_snapshot(self, request: dict) -> GapRemovedMediaSource:
        """Validate and pin the source atomically; never hold the lock for FFmpeg."""
        with self.settings_lock:
            generation = request.get("bindingGeneration")
            source_id = request.get("sourceMediaId")
            if (type(generation) is not int or generation != self.binding_generation
                    or not isinstance(source_id, str) or source_id != self.source_media_id):
                raise ProjectBindingChangedError("工程或媒体绑定已变更，请重新打开工程后导出")
            project = self.project
            project.require_current_media()
            source = project.source_media_path or project.media_path
            if project.json_path is None:
                raise GapRemovedVideoExportError("当前服务器没有绑定工程文件")
            if source is None or source.suffix.lower() not in MEDIA_EXTENSIONS:
                raise GapRemovedVideoExportError("当前工程没有可重组的音频或视频，请先绑定源文件")
            metadata = project.data.get("media_metadata")
            audio_track = selected_audio_track_from_metadata(metadata)
            if audio_track is None:
                audio_track = default_audio_track_from_metadata(metadata)
            if source.suffix.lower() not in VIDEO_EXTENSIONS and "selectedAudioTrack" in request:
                requested_track = request["selectedAudioTrack"]
                if type(requested_track) is not int or requested_track < 0:
                    raise GapRemovedVideoExportError("选择的音轨无效，请重新加载工程后再试")
                if requested_track != audio_track:
                    raise ProjectBindingChangedError("工程或所选音轨已变更，请重新选择导出文件")
            return GapRemovedMediaSource(source,
                "video" if source.suffix.lower() in VIDEO_EXTENSIONS else "audio", audio_track)

    @staticmethod
    def workbench_source_revision(source: Path, source_id: str) -> str:
        # This is an ephemeral check for one bound export, not persisted media
        # identity. Read only stat data and do not expose source paths or IDs.
        stat = source.stat()
        evidence = (source_id, stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns)
        return sha256(repr(evidence).encode("utf-8")).hexdigest()

    def ensure_libass_supported(self, ffmpeg: Path) -> bool:
        """Probe and cache whether this FFmpeg build can render libass frames."""
        with self.ass_frame_lock:
            resolved = ffmpeg.resolve()
            try:
                stat = resolved.stat()
                signature = (str(resolved), stat.st_mtime_ns, stat.st_size, stat.st_ino)
            except OSError:
                signature = (str(resolved),)
            if self.libass_supported is None or signature != self.libass_binary_signature:
                self.libass_supported = ffmpeg_supports_libass(ffmpeg)
                self.libass_binary_signature = signature
            return self.libass_supported

    def _switch_progress(self, binding: dict | None, switch_intent: dict | None) -> ProjectLoadProgressCallback:
        def check_current(_stage: str, _percent: int) -> None:
            if self.media_cancelled.is_set():
                raise ProjectBindingChangedError("媒体核对已取消")
            with self.settings_lock:
                self._check_project_switch_locked(switch_intent)
                self._check_project_binding_locked(binding)
        return check_current

    def update_startup_progress(self, stage: str, progress: int) -> None:
        if self.media_cancelled.is_set():
            raise ProjectBindingChangedError("媒体核对已取消")
        with self.startup_lock:
            if self.startup_status != "loading":
                return
            self.startup_stage = stage
            self.startup_progress = max(0, min(99, int(progress)))

    def startup_status_payload(self) -> dict[str, object]:
        with self.startup_lock:
            return {
                "ok": True,
                "service": EDITOR_SERVICE,
                "status": self.startup_status,
                "stage": self.startup_stage,
                "progress": self.startup_progress,
                "error": self.startup_error,
            }

    def start_project_load(self) -> bool:
        """Start the initial project load after the listening socket is ready."""
        with self.startup_lock:
            loader = self.project_loader
            if loader is None:
                return False
            self.project_loader = None
        thread = threading.Thread(
            target=self._load_initial_project,
            args=(loader,),
            daemon=True,
            name="maw-load-project",
        )
        self.startup_thread = thread
        thread.start()
        return True

    def _load_initial_project(self, loader: ProjectLoader) -> None:
        try:
            project = loader(self.update_startup_progress)
            if self.defer_reapeaks:
                project = without_deferred_reapeaks(project)
            with self.settings_lock:
                self._bind_project_locked(project)
            if project.json_path is not None and project.json_path.resolve() != self.sample_path:
                try:
                    self.remember_project(project.json_path)
                except OSError as error:
                    print(f"[settings] 后台保存最近工程失败: {error}", file=sys.stderr)
            with self.startup_lock:
                self.startup_status = "ready"
                self.startup_stage = "ready"
                self.startup_progress = 100
                self.startup_error = ""
            if project.json_path is not None:
                print(f"已加载工程: {project.json_path}")
            self.start_deferred_reapeaks_load()
        except Exception as error:  # noqa: BLE001 - keep the health server alive for UI diagnostics
            detail = str(error) or error.__class__.__name__
            print(f"[project] 后台加载失败: {detail}", file=sys.stderr)
            with self.reapeaks_lock:
                self.reapeaks_status = "disabled"
            with self.startup_lock:
                self.startup_status = "error"
                self.startup_stage = "error"
                self.startup_progress = 0
                self.startup_error = detail

    def set_sticker_root(self, raw_path: str) -> tuple[Path | None, list[dict]]:
        """Scan a root before atomically making it the active sticker scope."""
        with self.sticker_lock:
            root, stickers = validate_sticker_root(raw_path) if raw_path else (None, [])
            with self.settings_lock:
                if (self.project.sticker_root, self.project.stickers) != (root, stickers):
                    self.sticker_revision = secrets.token_urlsafe(24)
                self.project = replace(self.project, sticker_root=root, stickers=stickers)
            return root, stickers

    @staticmethod
    def _waveform_media_key(project: ServerProject) -> tuple[str, int | None]:
        track = selected_audio_track_from_metadata(project.data.get("media_metadata"))
        return str(project.data.get("media") or ""), project.audio_track if track is None else track

    def start_deferred_reapeaks_load(self) -> None:
        """Load audio peaks after publishing the current editor binding."""
        if not self.defer_reapeaks:
            return
        with self.reapeaks_lock:
            with self.settings_lock:
                project = self.project
                binding_generation = self.binding_generation
            if self.waveform_jobs_closed or self.reapeaks_binding_generation == binding_generation:
                return
            self._cancel_waveform_process_locked()
            self.reapeaks_generation += 1
            generation = self.reapeaks_generation
            self.reapeaks_binding_generation = binding_generation
            self.reapeaks_media_key = self._waveform_media_key(project)
            self.reapeaks_status = "loading"
            self.reapeaks_payload = {}
        thread = threading.Thread(
            target=self._load_deferred_reapeaks,
            args=(project, generation, binding_generation),
            daemon=True,
            name="maw-load-reapeaks",
        )
        self.reapeaks_thread = thread
        thread.start()

    @staticmethod
    def _kill_waveform_process(process: subprocess.Popen[bytes]) -> None:
        try:
            process.kill()
        except ProcessLookupError:
            pass


    def _cancel_waveform_process_locked(self) -> None:
        if self.waveform_process is not None:
            self._kill_waveform_process(self.waveform_process)
            self.waveform_process = None

    def _close_waveform_jobs(self) -> None:
        with self.reapeaks_lock:
            self.waveform_jobs_closed = True
            self._cancel_waveform_process_locked()

    def _load_deferred_reapeaks(self, project: ServerProject, generation: int, binding_generation: int | None = None) -> None:
        def track_process(process: subprocess.Popen[bytes]) -> None:
            with self.reapeaks_lock:
                if self.waveform_jobs_closed or generation != self.reapeaks_generation:
                    self._kill_waveform_process(process)
                else:
                    self.waveform_process = process

        waveform = None
        source = project.source_media_path or project.media_path
        verified_cache = _verified_cache_options(project.data)
        if project.waveform_pending and source is not None:
            try:
                ffmpeg = editor_ffmpeg_binary()
                waveform, extracted = edit.load_or_extract_waveform(
                    None,
                    source,
                    peaks_per_second=self.peaks_per_second,
                    ffmpeg_bin=str(ffmpeg) if ffmpeg is not None else None,
                    audio_track=project.audio_track,
                    default_audio_track=project.default_audio_track,
                    on_process=track_process,
                    **verified_cache,
                )
                state = "已提取" if extracted else "使用缓存"
                print(f"[waveform] {state}: {waveform['peak_count']} peaks ({waveform['peaks_per_second']}/秒)")
            except (edit.WaveformError, ValueError, OSError) as error:
                print(f"[waveform] 警告: {error}；编辑器仍可正常使用")
        with self.reapeaks_lock:
            if self.waveform_jobs_closed or generation != self.reapeaks_generation:
                return
            self.waveform_process = None

        spectral = None
        reapeaks_wave = None
        loudness = None
        try:
            reapeaks_base = project.reapeaks_path or project.source_media_path or project.media_path
            if reapeaks_base is not None and not verified_cache:
                spectral = quapeaks.load_spectral_payload(
                    reapeaks_base, peaks_per_second=self.peaks_per_second,
                    audio_track=project.audio_track,
                    default_audio_track=project.default_audio_track,
                )
                if spectral is not None:
                    print(f"[spectral] 后台加载 {spectral['peak_count']} 频谱点 (div={spectral['division']})")
                reapeaks_wave = quapeaks.load_waveform_payload(
                    reapeaks_base,
                    audio_track=project.audio_track,
                    default_audio_track=project.default_audio_track,
                )
                if reapeaks_wave is not None:
                    print(
                        f"[reapeaks-wave] 后台加载 {reapeaks_wave['peak_count']} peaks "
                        f"({reapeaks_wave['peaks_per_second']}/秒)"
                    )
                loudness = quapeaks.load_loudness_stats(
                    reapeaks_base,
                    audio_track=project.audio_track,
                    default_audio_track=project.default_audio_track,
                )
                if loudness is not None:
                    print(
                        f"[loudness] 后台加载 {loudness['bin_count']} 桶 "
                        f"p95={loudness['p95']:.4f} max={loudness['max']:.4f}"
                    )
        except (OSError, ValueError, IndexError, struct.error) as error:
            print(f"[reapeaks] 后台加载失败: {error}", file=sys.stderr)

        with self.reapeaks_lock:
            if self.waveform_jobs_closed or generation != self.reapeaks_generation:
                return
            # Serialize replacement with binding publication: cache updates must
            # not restore an old project's source after another tab rebinds.
            with self.settings_lock:
                if binding_generation is not None and binding_generation != self.binding_generation:
                    return
                current_project = self.project
                try:
                    current_project.require_current_media()
                except ProjectBindingChangedError:
                    self.reapeaks_status = "ready"
                    return
                data = dict(current_project.data)
                if self._waveform_media_key(current_project) != self._waveform_media_key(project):
                    self.reapeaks_status = "ready"
                    return
                if waveform is not None:
                    data["waveform"] = waveform
                if spectral is None:
                    data.pop("spectral", None)
                else:
                    data["spectral"] = spectral
                if reapeaks_wave is None:
                    data.pop("waveform_reapeaks", None)
                else:
                    data["waveform_reapeaks"] = reapeaks_wave
                if loudness is None:
                    data.pop("loudness", None)
                else:
                    data["loudness"] = loudness
                self.project = replace(current_project, data=data, waveform_pending=False)
            self.reapeaks_payload = {
                key: value for key, value in {
                    "waveform": waveform,
                    "spectral": spectral,
                    "waveform_reapeaks": reapeaks_wave,
                    "loudness": loudness,
                }.items() if value is not None
            }
            self.reapeaks_status = "ready"

    def serve_forever(self, poll_interval: float = 0.5) -> None:
        """Start optional cache loading immediately before serving requests."""
        if not self.start_project_load():
            self.start_deferred_reapeaks_load()
        super().serve_forever(poll_interval)

    def reapeaks_status_payload(self) -> dict[str, object]:
        with self.reapeaks_lock:
            with self.settings_lock:
                binding_generation = self.binding_generation
                media_key = self._waveform_media_key(self.project)
            if self.reapeaks_status != "disabled" and binding_generation != self.reapeaks_binding_generation:
                return {"ok": True, "status": "pending", "bindingGeneration": binding_generation}
            return {
                "ok": True,
                "status": self.reapeaks_status,
                "bindingGeneration": binding_generation,
                **(self.reapeaks_payload if self.reapeaks_media_key == media_key else {}),
            }

    def remember_project(self, project_path: Path) -> None:
        with self.settings_lock:
            self._remember_project_locked(project_path, opened=True)

    def _remember_project_locked(self, project_path: Path, *, opened: bool = False) -> None:
        try:
            with self._edit_settings_locked():
                self.settings = remember_project(self.settings, project_path)
        except (OSError, ValueError):
            if not opened:
                raise  # The save receipt reports the optional history failure.
            print("[settings] 无法更新最近工程，已保留原设置。", file=sys.stderr)
        if opened and self.launcher_history is not None:
            try:
                self.launcher_history.update({"action": "opened", "path": str(project_path)})
            except (OSError, ValueError) as error:
                print(f"[settings] Launcher 最近工程记录失败: {error}", file=sys.stderr)

    def set_auto_open_last_project(self, enabled: bool) -> None:
        with self.settings_lock, self._edit_settings_locked():
            self.settings = replace(self.settings, auto_open_last_project=enabled)

    def save_workspace(self, name: str, workspace: dict[str, object], *, overwrite: bool) -> None:
        with self.settings_lock, self._edit_settings_locked():
            workspaces = copy.deepcopy(self.settings.saved_workspaces)
            if name in workspaces and not overwrite:
                raise ValueError("同名工作区已存在")
            if name not in workspaces and len(workspaces) >= 20:
                raise ValueError("最多保存 20 个自定义工作区")
            workspaces[name] = copy.deepcopy(workspace)
            self.settings = replace(self.settings, saved_workspaces=workspaces, active_workspace_name=name)

    def delete_workspace(self, name: str) -> None:
        with self.settings_lock, self._edit_settings_locked():
            workspaces = copy.deepcopy(self.settings.saved_workspaces)
            if name not in workspaces:
                raise ValueError("工作区不存在")
            del workspaces[name]
            self.settings = replace(
                self.settings,
                saved_workspaces=workspaces,
                active_workspace_name="" if self.settings.active_workspace_name == name else self.settings.active_workspace_name,
            )

    def save_preset_workspace(self, preset: str, workspace: dict[str, object]) -> None:
        if preset not in BUILTIN_WORKSPACE_IDS:
            raise ValueError("不是可保存的内置工作区")
        with self.settings_lock, self._edit_settings_locked():
            workspaces = copy.deepcopy(self.settings.preset_workspaces)
            existing = workspaces.get(preset, {})
            preserved_nav = existing.get("navigation") if isinstance(existing, dict) else None
            workspaces[preset] = copy.deepcopy(workspace)
            if preserved_nav is not None and isinstance(workspaces[preset], dict):
                workspaces[preset]["navigation"] = preserved_nav
            self.settings = replace(self.settings, preset_workspaces=workspaces, active_workspace_name="")

    def reset_preset_workspace(self, preset: str) -> None:
        if preset not in BUILTIN_WORKSPACE_IDS:
            raise ValueError("不是可重置的内置工作区")
        with self.settings_lock, self._edit_settings_locked():
            workspaces = copy.deepcopy(self.settings.preset_workspaces)
            workspaces.pop(preset, None)
            self.settings = replace(self.settings, preset_workspaces=workspaces, active_workspace_name="")

    def set_active_workspace(self, name: str) -> None:
        with self.settings_lock, self._edit_settings_locked():
            if name and name not in self.settings.saved_workspaces:
                raise ValueError("工作区不存在")
            self.settings = replace(self.settings, active_workspace_name=name)

    def set_webview_preferences(self, patch: object) -> None:
        accepted = _webview_preferences(patch)
        if not accepted or accepted != patch:
            raise ValueError("编辑器偏好设置不正确")
        with self.settings_lock, self._edit_settings_locked():
            self.settings = replace(self.settings, webview_preferences={**self.settings.webview_preferences, **accepted})

    def set_ai_preferences(self, patch: object) -> None:
        if not isinstance(patch, dict) or not patch or any(
            name not in ("aiEnabled", "aiAssistant") or not isinstance(value, bool) for name, value in patch.items()
        ):
            raise ValueError("AI 开关设置不正确")
        with self.settings_lock, self._edit_settings_locked():
            self.settings = replace(self.settings, ai_preferences={**self.settings.ai_preferences, **patch})

    def set_onboarding_status(self, status: str) -> None:
        if not isinstance(status, str) or status not in ONBOARDING_STATUSES:
            raise ValueError("新手引导状态不正确")
        with self.settings_lock, self._edit_settings_locked():
            if status == "skipped" and self.settings.onboarding_status == "completed":
                return
            self.settings = replace(self.settings, onboarding_status=status)

    def update_workspace_navigation(
        self,
        *,
        name: str | None,
        preset: str | None,
        navigation: dict[str, object],
    ) -> None:
        if (name is None) == (preset is None):
            raise ValueError("必须指定一个工作区名称或内置工作区")
        with self.settings_lock, self._edit_settings_locked():
            if name is not None:
                if name not in self.settings.saved_workspaces:
                    raise ValueError("工作区不存在")
                workspaces = copy.deepcopy(self.settings.saved_workspaces)
            else:
                assert preset is not None
                if preset not in BUILTIN_WORKSPACE_IDS:
                    raise ValueError("内置工作区覆盖不存在")
                workspaces = copy.deepcopy(self.settings.preset_workspaces)
                if preset not in workspaces:
                    workspaces[preset] = {}
            workspace = workspaces[name if name is not None else preset]
            current_navigation = workspace.get("navigation", {})
            if not isinstance(current_navigation, dict):
                current_navigation = {}
            current_navigation.update(navigation)
            workspace["navigation"] = current_navigation
            if len(json.dumps(workspaces, ensure_ascii=False)) > 256 * 1024:
                raise ValueError("工作区不能超过 256 KB")
            if name is not None:
                self.settings = replace(self.settings, saved_workspaces=workspaces)
            else:
                self.settings = replace(self.settings, preset_workspaces=workspaces)

    def open_recent_project(self, project_path: str, *, binding: dict | None = None, binding_result: dict | None = None, switch_intent: dict | None = None) -> ServerProject:
        candidate = Path(project_path).expanduser().resolve()
        with self.settings_lock:
            self._check_project_switch_locked(switch_intent)
            self._check_project_binding_locked(binding)
            known = next((item for item in self.settings.recent_projects if item.path == candidate), None)
            if not known:
                raise RecentProjectError("该工程不在本机最近打开记录中")
        return self._switch_to_project(known.path, binding, binding_result, switch_intent)

    def _switch_to_project(
        self, path: Path, binding: dict | None, binding_result: dict | None, switch_intent: dict | None,
        *, protocol_link: tuple[str, int | None] | None = None, paired_media: Path | None = None,
    ) -> ServerProject:
        with self.settings_lock:
            write_generation = self.project_write_generation
        project = load_project(
            path,
            str(paired_media) if paired_media is not None else None,
            self.stickers_dir,
            allow_missing_media=protocol_link is None and paired_media is None,
            no_waveform=self.no_waveform,
            load_reapeaks=not self.defer_reapeaks,
            defer_waveform=self.defer_reapeaks,
            peaks_per_second=self.peaks_per_second,
            progress=self._switch_progress(binding, switch_intent),
        )
        if self.defer_reapeaks:
            project = without_deferred_reapeaks(project)
        with self.settings_lock:
            self._check_project_switch_locked(switch_intent)
            self._check_project_binding_locked(binding)
            if self.project_write_generation != write_generation and self.project.json_path == project.json_path:
                raise ProjectBindingChangedError("工程在打开期间已保存，请重新打开。")
            self._remember_project_locked(project.json_path, opened=True)
            self._bind_project_locked(project)
            if binding_result is not None:
                binding_result.update(self._project_binding_payload_locked())
            if protocol_link is not None:
                request_id, time_ms = protocol_link
                self.protocol_open_result = (request_id, {
                    "timeMs": time_ms, "bindingGeneration": self.binding_generation, "sourceMediaId": self.source_media_id,
                })
        self.start_deferred_reapeaks_load()
        return project

    def stage_draft_save(self, path: Path) -> str:
        """Only the native Save dialog grants a single create-only destination."""
        if not path.is_absolute() or path.suffix.lower() != ".mosp":
            raise SaveProjectError("请选择新的 .mosp 工程文件", "editor.save.new_project")
        safe_project_filename(path.parent, path.name)
        ticket = secrets.token_urlsafe(24)
        with self.settings_lock:
            self._draft_save = (ticket, path)
        return ticket

    def stage_project_drop(self, path: Path, media: Path | None) -> str:
        """Only the desktop host can register paths. A newer drop replaces the pending one."""
        if not path.is_absolute() or path.suffix.lower() not in {".mosp", ".json"}:
            raise AttachProjectError("拖入的工程路径无效")
        if media is not None and (not media.is_absolute() or media.suffix.lower() not in MEDIA_EXTENSIONS):
            raise AttachProjectError("拖入的媒体路径无效")
        ticket = secrets.token_urlsafe(24)
        with self.settings_lock:
            self._project_drop = (ticket, path, media)
        return ticket

    @staticmethod
    def _browser_project_paths(candidate: Path, browser_project: dict) -> tuple[Path, Path]:
        # A browser File only has a basename. Retain the existing sibling-file checks.
        media_value = browser_project.get("media")
        if not isinstance(media_value, str) or not media_value.strip():
            raise AttachProjectError("工程没有记录媒体路径，无法由服务器接管")
        media_path = Path(media_value).expanduser()
        if not media_path.is_absolute():
            raise AttachProjectError("工程记录的媒体路径不是绝对路径，无法由服务器接管")
        try:
            media_path = media_path.resolve(strict=True)
        except OSError:
            raise AttachProjectError("工程记录的媒体文件不存在或已移动")
        if media_path.suffix.lower() not in MEDIA_EXTENSIONS:
            raise AttachProjectError("工程记录的媒体不是可识别的音视频文件")
        project_path = media_path.parent / candidate.name
        if not project_path.is_file():
            raise AttachProjectError("媒体同目录下没有同名工程文件，无法绑定保存")
        return project_path, media_path

    def attach_project(self, file_name: str, browser_project: dict | None, *, binding: dict | None = None, binding_result: dict | None = None, switch_intent: dict | None = None) -> ServerProject:
        """Open a native drop directly, or verify a browser copy before binding.

        A desktop drop identifies the actual file even for a subtitle-only
        project. Ordinary browsers must locate it through the recorded media.
        """
        drop = None
        with self.settings_lock:
            self._check_project_switch_locked(switch_intent)
            self._check_project_binding_locked(binding)
            if binding is not None and "dropTicket" in binding:
                drop = self._project_drop
                if drop is None or binding["dropTicket"] != drop[0]:
                    raise AttachProjectError("本次选择已过期，请重新选择工程。")
                self._project_drop = None
        candidate = Path(file_name)
        if (
            not file_name
            or candidate.name != file_name
            or candidate.suffix.lower() not in {".json", ".mosp"}
            or file_name in {".", ".."}
        ):
            raise AttachProjectError("工程文件名不正确")
        if drop is not None:
            _, project_path, media_path = drop
            if file_name != project_path.name:
                raise AttachProjectError("拖入的工程文件名不一致")
            if media_path is not None:
                media_path = media_path.resolve(strict=True)
            if browser_project is None:
                # Only the native host registered these paths. As with a recent
                # project, the file on disk is the sole source of project data.
                return self._switch_to_project(
                    project_path, binding, binding_result, switch_intent, paired_media=media_path,
                )
        else:
            if browser_project is None:
                raise AttachProjectError("工程内容必须是对象")
            project_path, media_path = self._browser_project_paths(candidate, browser_project)

        # 防止同目录同名旧文件掉包：段落内容与浏览器打开的副本一致才接管。
        browser_data = copy.deepcopy(browser_project)
        try:
            normalized_browser = import_project(browser_data)
        except ProjectValidationFailed as error:
            raise AttachProjectError(f"打开的工程内容无效：{error}") from error
        project = load_project(
            project_path,
            str(media_path) if drop is not None and media_path is not None else None,
            self.stickers_dir,
            # A native drop identifies the project independently of its media.
            # Never substitute an unverified file or ignore a failed paired drop.
            allow_missing_media=drop is not None and media_path is None,
            attach_expected={**normalized_browser, "media": str(media_path) if media_path else ""},
            no_waveform=self.no_waveform,
            load_reapeaks=not self.defer_reapeaks,
            defer_waveform=self.defer_reapeaks,
            peaks_per_second=self.peaks_per_second,
            progress=self._switch_progress(binding, switch_intent),
        )
        if self.defer_reapeaks:
            project = without_deferred_reapeaks(project)
        with self.settings_lock:
            self._check_project_switch_locked(switch_intent)
            self._check_project_binding_locked(binding)
            self._bind_project_locked(project)
            if binding_result is not None:
                binding_result.update(self._project_binding_payload_locked())
            self._remember_project_locked(project_path, opened=True)
        self.start_deferred_reapeaks_load()
        return project

    def save_project(self, project_data: dict, filename: str | None = None, *, create_new: bool = False, backup_limit: int | None = None, backup_only: bool = False, binding: dict | None = None, binding_result: dict | None = None) -> tuple[Path, Path | None]:
        if not self.save_lock.acquire(blocking=False):
            raise ProjectMutationInProgressError("另一个工程保存操作正在进行")
        binding_changed = False
        try:
            # Keep destination validation and disk writes atomic with binding
            # publication, so a stale page cannot write into a newly opened file.
            with self.settings_lock:
                self._check_project_binding_locked(binding)
                generation = self.binding_generation
                previous_source = self.source_media_id
                try:
                    draft_target = None
                    if binding is not None and "draftSaveTicket" in binding:
                        pending = self._draft_save
                        if not pending or pending[0] != binding["draftSaveTicket"]:
                            raise SaveProjectError("请重新选择工程保存位置", "editor.save.location")
                        self._draft_save = None
                        self._check_project_switch_locked(binding)
                        if (not create_new or filename != pending[1].name or backup_only or backup_limit is not None
                                or not binding.get("saveRequestId") or binding.get("contentRevision") is not None):
                            raise SaveProjectError("草稿需保存为新工程", "editor.save.draft")
                        draft_target = pending[1]
                    revision = self.project.disk_revision if draft_target is None else None
                    if binding is not None and draft_target is None and self.project.json_path is not None and (
                            revision is None or binding.get("contentRevision") != revision.token):
                        raise ProjectRevisionConflict()
                    request_id = binding.get("saveRequestId") if binding is not None else None
                    if request_id is not None and (not isinstance(request_id, str) or not 1 <= len(request_id) <= 128):
                        raise SaveProjectError("保存标识无效", "editor.save.ticket")
                    warnings = []
                    if create_new and draft_target is None and (not filename or not self.project.json_path or
                                       safe_project_filename(self.project.json_path.parent, filename) == self.project.json_path):
                        raise SaveProjectError("另存为需要新的文件名", "editor.save.name")
                    result = self._save_project_locked(
                        project_data, filename, backup_limit=backup_limit, backup_only=backup_only,
                        warnings=warnings, draft_target=draft_target,
                        preserve_absolute_media=binding is not None and binding.get("preserveAbsoluteMedia") is True,
                    )
                    # A sibling Save As or a browser media replacement can change the
                    # binding. Only the exact initiating request can adopt its receipt.
                    rebound = (not backup_only and request_id and (revision or draft_target)
                               and self.binding_generation == generation + 1
                               and (create_new or filename is None))
                    if binding_result is not None:
                        target, backup = result
                        if rebound:
                            binding_result["sourceDetached"] = self.project.media_path is None
                            binding_result["createdNew"] = create_new
                            binding_result["previousBinding"] = {
                                "bindingGeneration": generation, "sourceMediaId": previous_source,
                                "contentRevision": revision.token if revision else None,
                            }
                        binding_result.update(self._project_binding_payload_locked())
                        binding_result.update(ok=True, committed=not backup_only, warnings=warnings,
                                              filename=target.name, backup=backup.name if backup else None)
                        if request_id:
                            binding_result["saveRequestId"] = request_id
                    # Keep only the last confirmed receipt, never the project body.
                    if not backup_only and (generation == self.binding_generation or rebound):
                        self.last_save_receipt = (
                            (request_id, revision.token if revision else None, binding_result.copy())
                            if request_id and binding_result and (revision or draft_target) else None
                        )
                    return result
                finally:
                    binding_changed = generation != self.binding_generation
        finally:
            self.save_lock.release()
            if binding_changed:
                self.start_deferred_reapeaks_load()

    def confirm_project_save(self, request: dict) -> dict | None:
        """Read-only recovery for a lost acknowledgement. Never replay a write."""
        with self.settings_lock:
            receipt = self.last_save_receipt
            if not receipt or receipt[:2] != (request.get("saveRequestId"), request.get("contentRevision")):
                return None
            self._check_project_binding_locked(receipt[2])
            previous = receipt[2].get("previousBinding")
            if previous:
                if (type(request.get("bindingGeneration")) is not int
                        or any(request.get(key) != value for key, value in previous.items())):
                    return None
            else:
                self._check_project_binding_locked(request)
            revision = self.project.disk_revision
            if not revision or not self.project.json_path or revision.token != receipt[2]["contentRevision"]:
                return None
            read_project_snapshot(self.project.json_path, revision)
            return receipt[2].copy()

    def _save_project_locked(self, project_data: dict, filename: str | None, *, backup_limit: int | None,
                             backup_only: bool, warnings: list[str], draft_target: Path | None = None,
                             preserve_absolute_media: bool = False) -> tuple[Path, Path | None]:
        if self.sample_path is not None and self.project.json_path is not None and self.project.json_path.resolve() == self.sample_path:
            raise SaveProjectError("示例工程不会保存，请使用另存为保留修改", "editor.save.sample")
        # A detached draft must never inherit the previous project's paths, media or caches.
        base = self.project if draft_target is None else ServerProject(
            {}, None, None, self.project.sticker_root, self.project.stickers,
        )
        if draft_target is None and not base.json_path:
            raise SaveProjectError("当前服务器没有绑定工程文件；请先导出 .mosp 工程，再重新打开该文件", "editor.save.unbound")
        if backup_limit is not None and (type(backup_limit) is not int or not 1 <= backup_limit <= 1000):
            raise SaveProjectError("最大保存版本数必须为 1–1000 的整数", "editor.save.versions")
        if backup_only and (backup_limit is None or filename is not None):
            raise SaveProjectError("备份必须使用当前绑定工程与有效的版本数", "editor.save.backup")
        if not isinstance(project_data, dict):
            raise SaveProjectError("工程必须是 JSON 对象", "editor.save.object")
        if (base.source_schema == PROJECT_SCHEMA and not base.requires_identity_upgrade
                and isinstance(base.data.get("speakers"), list) and not isinstance(project_data.get("speakers"), list)):
            raise SaveProjectError("$.speakers: 保存请求缺少工程身份表，请使用支持说话人身份的编辑器重新打开工程", "editor.save.speakers")
        try:
            normalized_project = normalize_project(project_data)
        except ProjectValidationFailed as error:
            raise SaveProjectError(str(error), "editor.save.validation") from error

        source = base.json_path
        if draft_target is not None:
            target = draft_target
        else:
            assert source is not None
            target = safe_project_filename(source.parent, filename) if filename is not None else source
        new_target = target != source
        requires_migration = base.requires_migration_save_as
        if requires_migration and (not new_target or backup_only):
            raise SaveProjectError("旧格式工程需要另存为新的 v2 工程文件，原文件不会被覆盖", "editor.save.legacy")
        expected = base.disk_revision
        if draft_target is None and expected is None:
            raise ProjectRevisionConflict()
        # This only affects serialization. A path in a save request never grants
        # permission to read or serve a new source in the current editor.
        media = normalized_project.get("media")
        imported = self.mp3_imports.get(media) if draft_target is None and not backup_only else None
        keep_absolute = preserve_absolute_media or media == base.data.get("media")
        if not (keep_absolute and isinstance(media, str) and Path(media).is_absolute()):
            normalized_project = rebase_project_media(normalized_project, target, source_project_path=source)
        keep_source = not imported and base.retain_source_for_save(normalized_project)
        # Only a conversion registered for this binding may become /media.
        check_audio = None
        if imported:
            audio, proof = imported

            def check_audio():
                if audio.is_symlink() or not audio.is_file() or file_revision(audio) != proof[0]:
                    raise SaveProjectError("转换的 M4A 已变更或丢失，请重新导入 MP3", "editor.save.m4a")
                _check_confirmed_source(audio, proof)

            check_audio()
            normalized_project["media_metadata"] = {"source_fingerprint": proof[1], "selected_audio_track": 0}
            isolate_source_caches(normalized_project)
        content = serialize_project_snapshot(normalized_project)
        with project_write_lock(target):
            if backup_only:
                read_project_snapshot(source, expected)
                return target, write_backup_content(target, content, backup_limit)

            # The serialized snapshot excludes runtime caches. Restore them only in memory.
            if keep_source:
                _restore_runtime_inline_caches(base.data, normalized_project)
            try:
                published = publish_project(
                    target, content.encode("utf-8"), None if new_target else expected, before_publish=check_audio,
                )
            except FileExistsError as error:
                raise SaveProjectError("目标文件已存在，请选择新的文件名", "editor.save.exists") from error
            self.project_write_generation += 1
            # The commit point has passed. Publish the exact receipt and runtime
            # state before optional version history or recent-project I/O.
            saved_project = replace(base, data=normalized_project, json_path=target,
                                    disk_revision=published.revision, import_changes=(),
                                    source_schema=PROJECT_SCHEMA, requires_identity_upgrade=False,
                                    requires_cue_style_upgrade=False,
                                    mp3_conversion="failed" if keep_source and base.mp3_conversion == "failed" else "")
            if imported:
                saved_project = replace(
                    saved_project, media_path=audio, source_media_path=audio, reapeaks_path=audio,
                    audio_track=0, default_audio_track=0, waveform_pending=not self.no_waveform,
                    media_revisions=((audio, proof[0]),),
                )
            elif not keep_source:
                saved_project = replace(saved_project, media_path=None, source_media_path=None, reapeaks_path=None,
                                        media_revisions=(), waveform_pending=False)
            if not keep_source or new_target:
                saved_project = replace(saved_project, workbench_resume_key="")
                self._bind_project_locked(saved_project)
            else:
                self.project = saved_project
            backup = published.backup
            if backup_limit is not None:
                try:
                    backup = write_backup_content(target, content, backup_limit)
                except Exception:
                    # Third-party recycle-bin backends can raise non-OSError failures.
                    warnings.append("backup_failed")
                    backup = None
        try:
            self._remember_project_locked(target)
        except (OSError, ValueError):
            warnings.append("recent_projects_failed")
        return target, backup


def safe_project_filename(directory: Path, filename: str) -> Path:
    candidate = Path(filename)
    if (
        not filename
        or any(char in filename for char in ("\\", "/", ":", "\0"))
        or candidate.name != filename
        or re.search(r'[<>:"/\\|?*\x00-\x1f]', filename)
        or PureWindowsPath(filename).is_reserved()
        or candidate.suffix.lower() not in {".json", ".mosp"}
        or filename in {".", ".."}
    ):
        raise SaveProjectError("另存为只能使用当前工程目录内的 .mosp 或 .json 文件名", "editor.save.path")
    return directory / candidate.name


def validate_sticker_root(raw_path: str) -> tuple[Path, list[dict]]:
    """Validate and scan one native absolute sticker directory."""
    candidate = Path(raw_path).expanduser()
    if not candidate.is_absolute():
        raise ValueError("表情包根目录必须是绝对路径")
    root = candidate.resolve(strict=True)
    if not root.is_dir():
        raise ValueError("表情包根目录不是文件夹")
    root_text, stickers = edit.scan_stickers(root)
    if not root_text:
        raise ValueError("表情包根目录无法扫描")
    return Path(root_text), stickers


def _sticker_rel_path(raw_rel: str, root: Path) -> Path:
    """Resolve a submitted sticker-relative path without crossing the root."""
    if not raw_rel or "\\" in raw_rel:
        raise ValueError("表情包相对路径不安全")
    relative = Path(raw_rel)
    if relative.is_absolute() or any(part in {"", ".", ".."} for part in relative.parts):
        raise ValueError("表情包相对路径不安全")
    if relative.suffix.casefold() not in STICKER_IMAGE_EXTENSIONS:
        raise ValueError("表情包格式不受支持")
    try:
        source = (root / relative).resolve(strict=True)
    except FileNotFoundError as error:
        raise ValueError("表情包源文件不存在") from error
    try:
        source.relative_to(root)
    except ValueError as error:
        raise ValueError("表情包路径超出根目录") from error
    if not source.is_file():
        raise ValueError("表情包源文件不存在")
    return source


def export_sticker_otio(project: ServerProject, kind: str, timeline: dict, root: Path) -> tuple[Path, str, int]:
    """Build and atomically publish a portable sticker-only OTIO package."""
    if project.json_path is None:
        raise ValueError("当前服务器没有绑定工程文件")
    if timeline.get("OTIO_SCHEMA") != "Timeline.1":
        raise ValueError("OTIO 必须是 Timeline")
    if kind not in {"stickers", "gap-removed-stickers"}:
        raise ValueError("不支持的表情包 OTIO 类型")
    stem = project.json_path.stem
    package_base = f"{stem}_stickers_otio" if kind == "stickers" else f"{stem}_gap-removed-stickers_otio"
    otio_name = f"{stem}_stickers.otio" if kind == "stickers" else f"{stem}_gap-removed-stickers.otio"
    parent = project.json_path.parent
    package = parent / package_base
    suffix = 1
    while package.exists():
        suffix += 1
        package = parent / f"{package_base}-{suffix}"
    used: dict[Path, str] = {}
    used_names: set[str] = set()
    clip_count = 0

    def visit(value: dict) -> None:
        nonlocal clip_count
        if value.get("OTIO_SCHEMA") == "Clip.2" and isinstance(value.get("media_references"), dict):
            clip_count += 1
        metadata = value.get("metadata")
        moy = metadata.get("moy") if isinstance(metadata, dict) else None
        sticker_rel = moy.get("sticker_rel") if isinstance(moy, dict) else None
        if value.get("OTIO_SCHEMA") == "Clip.2" and isinstance(value.get("media_references"), dict) and (
            not isinstance(sticker_rel, str) or not sticker_rel.strip()
        ):
            raise ValueError("表情包 Clip 缺少 sticker_rel")
        if isinstance(sticker_rel, str) and sticker_rel.strip():
            source = _sticker_rel_path(sticker_rel, root)
            if source not in used:
                filename = source.name
                stem, extension = source.stem, source.suffix
                candidate_name = filename
                collision = 1
                while candidate_name.casefold() in used_names:
                    collision += 1
                    candidate_name = f"{stem}-{collision}{extension}"
                used[source] = candidate_name
                used_names.add(candidate_name.casefold())
            references = value.get("media_references")
            if isinstance(references, dict):
                for reference in references.values():
                    if isinstance(reference, dict) and isinstance(reference.get("target_url"), str):
                        reference["target_url"] = "stickers/" + quote(used[source], safe="")
        for child in value.values():
            if isinstance(child, dict):
                visit(child)
            elif isinstance(child, list):
                for item in child:
                    if isinstance(item, dict):
                        visit(item)

    payload = copy.deepcopy(timeline)
    visit(payload)
    if clip_count == 0 or not used:
        raise ValueError("表情包 OTIO 没有可导出的表情包")
    temporary = Path(tempfile.mkdtemp(prefix=f".{package.name}-", dir=parent))
    try:
        stickers_dir = temporary / "stickers"
        stickers_dir.mkdir()
        for source, filename in used.items():
            shutil.copy2(source, stickers_dir / filename)
        (temporary / otio_name).write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n",
        )
        os.replace(temporary, package)
    except (OSError, ValueError):
        shutil.rmtree(temporary, ignore_errors=True)
        raise
    return package, otio_name, len(used)


def export_sticker_otioz(project: ServerProject, kind: str, timeline: dict, root: Path) -> tuple[bytes, str, int]:
    """Build a standard .otioz zip (content.otio + version.txt + media/*) in memory."""
    if project.json_path is None:
        raise ValueError("当前服务器没有绑定工程文件")
    if timeline.get("OTIO_SCHEMA") != "Timeline.1":
        raise ValueError("OTIO 必须是 Timeline")
    if kind not in {"stickers", "gap-removed-stickers"}:
        raise ValueError("不支持的表情包 OTIO 类型")
    stem = project.json_path.stem
    otio_name = f"{stem}_stickers.otio" if kind == "stickers" else f"{stem}_gap-removed-stickers.otio"
    used: dict[Path, str] = {}
    used_names: set[str] = set()
    clip_count = 0

    def visit(value: dict) -> None:
        nonlocal clip_count
        if value.get("OTIO_SCHEMA") == "Clip.2" and isinstance(value.get("media_references"), dict):
            clip_count += 1
        metadata = value.get("metadata")
        moy = metadata.get("moy") if isinstance(metadata, dict) else None
        sticker_rel = moy.get("sticker_rel") if isinstance(moy, dict) else None
        if value.get("OTIO_SCHEMA") == "Clip.2" and isinstance(value.get("media_references"), dict) and (
            not isinstance(sticker_rel, str) or not sticker_rel.strip()
        ):
            raise ValueError("表情包 Clip 缺少 sticker_rel")
        if isinstance(sticker_rel, str) and sticker_rel.strip():
            source = _sticker_rel_path(sticker_rel, root)
            if source not in used:
                filename = source.name
                stem, extension = source.stem, source.suffix
                candidate_name = filename
                collision = 1
                while candidate_name.casefold() in used_names:
                    collision += 1
                    candidate_name = f"{stem}-{collision}{extension}"
                used[source] = candidate_name
                used_names.add(candidate_name.casefold())
            references = value.get("media_references")
            if isinstance(references, dict):
                for reference in references.values():
                    if isinstance(reference, dict) and isinstance(reference.get("target_url"), str):
                        # Resolve treats OTIOZ target_url as a package path and
                        # does not reliably URI-decode its final component.
                        reference["target_url"] = "media/" + used[source]
        references = value.get("media_references")
        if isinstance(references, dict):
            fps = 60
            source_range = value.get("source_range")
            if isinstance(source_range, dict):
                duration = source_range.get("duration")
                if isinstance(duration, dict) and isinstance(duration.get("rate"), (int, float)):
                    fps = duration["rate"]
            for reference in references.values():
                if isinstance(reference, dict) and isinstance(reference.get("OTIO_SCHEMA"), str) and reference["OTIO_SCHEMA"] == "ExternalReference.1" and not isinstance(reference.get("available_range"), dict):
                    reference["available_range"] = {
                        "OTIO_SCHEMA": "TimeRange.1",
                        "duration": {"OTIO_SCHEMA": "RationalTime.1", "rate": fps, "value": 1.0},
                        "start_time": {"OTIO_SCHEMA": "RationalTime.1", "rate": fps, "value": 0.0},
                    }
        for child in value.values():
            if isinstance(child, dict):
                visit(child)
            elif isinstance(child, list):
                for item in child:
                    if isinstance(item, dict):
                        visit(item)

    payload = copy.deepcopy(timeline)
    visit(payload)
    if clip_count == 0 or not used:
        raise ValueError("表情包 OTIO 没有可导出的表情包")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(
            "content.otio",
            json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8") + b"\n",
            compress_type=zipfile.ZIP_DEFLATED,
        )
        archive.writestr("version.txt", "1.0.0".encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
        for source, filename in used.items():
            archive.writestr(f"media/{filename}", source.read_bytes(), compress_type=zipfile.ZIP_STORED)
    return buffer.getvalue(), otio_name, len(used)


def export_timeline_otioz(
    project: ServerProject,
    kind: str,
    timeline: dict,
    sticker_root: Path | None = None,
) -> tuple[bytes, str]:
    """Build an OTIOZ archive containing the bound project's source media.

    时间线里合并的表情包轨（带 ``moy.sticker_rel`` 的 Clip）会把图片一并打包，
    并把对应 target_url 重写为包内路径；普通媒体引用仍只允许绑定工程的单源媒体。
    """
    if project.json_path is None:
        raise ValueError("当前服务器没有绑定工程文件")
    if timeline.get("OTIO_SCHEMA") != "Timeline.1":
        raise ValueError("OTIO 必须是 Timeline")
    if kind not in {"source", "gap-removed"}:
        raise ValueError("不支持的时间线 OTIOZ 类型")
    source = project.source_media_path or project.media_path
    if source is None:
        raise ValueError("当前工程没有可打包的媒体文件")
    try:
        source = source.resolve(strict=True)
    except OSError as error:
        raise ValueError("当前工程的媒体文件不存在") from error
    if not source.is_file():
        raise ValueError("当前工程的媒体路径不是文件")

    # Keep the original UTF-8 name. The zip member and target_url must be
    # exactly the same string for Resolve's OTIOZ relinker.
    media_target = "media/" + source.name
    payload = copy.deepcopy(timeline)
    reference_count = 0
    target_urls: set[str] = set()
    sticker_files: dict[Path, str] = {}
    # 预占媒体名：表情包扩展名与视频不同，正常不会冲突，防御性兜底。
    used_names: set[str] = {source.name.casefold()}

    def add_sticker_file(sticker_source: Path) -> str:
        filename = sticker_source.name
        stem, extension = sticker_source.stem, sticker_source.suffix
        candidate_name = filename
        collision = 1
        while candidate_name.casefold() in used_names:
            collision += 1
            candidate_name = f"{stem}-{collision}{extension}"
        used_names.add(candidate_name.casefold())
        sticker_files[sticker_source] = candidate_name
        return candidate_name

    def visit(value: dict) -> None:
        nonlocal reference_count
        if value.get("OTIO_SCHEMA") == "Clip.2":
            metadata = value.get("metadata")
            moy = metadata.get("moy") if isinstance(metadata, dict) else None
            sticker_rel = moy.get("sticker_rel") if isinstance(moy, dict) else None
            if isinstance(sticker_rel, str) and sticker_rel.strip():
                references = value.get("media_references")
                if not isinstance(references, dict) or not references:
                    raise ValueError("表情包 Clip 缺少媒体引用")
                if sticker_root is None:
                    raise ValueError("尚未验证表情包根目录，无法打包表情包")
                sticker_source = _sticker_rel_path(sticker_rel.strip(), sticker_root)
                if sticker_source not in sticker_files:
                    add_sticker_file(sticker_source)
                packed_name = sticker_files[sticker_source]
                fps = 60
                source_range = value.get("source_range")
                if isinstance(source_range, dict):
                    duration = source_range.get("duration")
                    if isinstance(duration, dict) and isinstance(duration.get("rate"), (int, float)):
                        fps = duration["rate"]
                for reference in references.values():
                    if not isinstance(reference, dict):
                        continue
                    if isinstance(reference.get("target_url"), str):
                        # Resolve treats OTIOZ target_url as a package path and
                        # does not reliably URI-decode its final component.
                        reference["target_url"] = "media/" + packed_name
                    if reference.get("OTIO_SCHEMA") == "ExternalReference.1" and not isinstance(reference.get("available_range"), dict):
                        reference["available_range"] = {
                            "OTIO_SCHEMA": "TimeRange.1",
                            "duration": {"OTIO_SCHEMA": "RationalTime.1", "rate": fps, "value": 1.0},
                            "start_time": {"OTIO_SCHEMA": "RationalTime.1", "rate": fps, "value": 0.0},
                        }
                return
        if value.get("OTIO_SCHEMA") == "ExternalReference.1":
            target_url = value.get("target_url")
            if not isinstance(target_url, str) or not target_url.strip():
                raise ValueError("时间线 OTIO 缺少媒体引用")
            target_urls.add(unquote(target_url.strip().replace("\\", "/")).casefold())
            # Never trust client-supplied paths: every reference in this
            # endpoint is rewritten to the server's bound project media.
            value["target_url"] = media_target
            reference_count += 1
        for child in value.values():
            if isinstance(child, dict):
                visit(child)
            elif isinstance(child, list):
                for item in child:
                    if isinstance(item, dict):
                        visit(item)

    visit(payload)
    if reference_count == 0:
        raise ValueError("时间线 OTIO 没有可打包的媒体引用")
    if len(target_urls) > 1:
        raise ValueError("当前 MAW 工程只绑定一个源媒体，无法导出含多个媒体文件的 OTIOZ")
    suffix = "_gap-removed" if kind == "gap-removed" else ""
    otio_name = f"{project.json_path.stem}{suffix}.otio"
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "content.otio",
            json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8") + b"\n",
            compress_type=zipfile.ZIP_DEFLATED,
        )
        archive.writestr("version.txt", "1.0.0".encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
        archive.writestr(media_target, source.read_bytes(), compress_type=zipfile.ZIP_STORED)
        for sticker_source, packed_name in sticker_files.items():
            archive.writestr(f"media/{packed_name}", sticker_source.read_bytes(), compress_type=zipfile.ZIP_STORED)
    return buffer.getvalue(), otio_name


def export_lottie(project: ServerProject, animation: dict) -> tuple[bytes, str]:
    """Build a single-resource dotLottie v2 archive for Resolve 21 and later."""
    if project.json_path is None:
        raise ValueError("当前服务器没有绑定工程文件")
    if not isinstance(animation, dict):
        raise ValueError("Lottie 动画必须是 JSON 对象")
    for field_name in ("v", "fr", "ip", "op", "w", "h", "layers"):
        if field_name not in animation:
            raise ValueError(f"Lottie 动画缺少字段：{field_name}")
    if not isinstance(animation["v"], str) or not animation["v"].strip():
        raise ValueError("Lottie 版本格式不正确")
    if isinstance(animation["fr"], bool) or not isinstance(animation["fr"], (int, float)) or animation["fr"] <= 0:
        raise ValueError("Lottie 帧率格式不正确")
    for field_name in ("ip", "op"):
        value = animation[field_name]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(f"Lottie {field_name} 格式不正确")
    if animation["op"] <= animation["ip"]:
        raise ValueError("Lottie 时间范围必须为正")
    for field_name in ("w", "h"):
        value = animation[field_name]
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value <= 0:
            raise ValueError(f"Lottie {field_name} 格式不正确")
    if not isinstance(animation["layers"], list):
        raise ValueError("Lottie layers 必须是数组")
    assets = animation.get("assets")
    if assets not in (None, []):
        raise ValueError("当前 Lottie 导出暂不支持外部图片资源")
    render_mode = animation.get("meta", {}).get("renderMode", "text") if isinstance(animation.get("meta"), dict) else "text"
    if render_mode not in {"text", "glyph"}:
        raise ValueError("Lottie 文字渲染模式不正确")
    if render_mode == "glyph":
        try:
            animation = vectorize_lottie_animation(animation)
        except LottieGlyphError:
            raise
        except Exception as error:
            raise ValueError(f"Lottie 矢量字形生成失败：{error}") from error
    try:
        animation_body = json.dumps(animation, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ValueError(f"Lottie JSON 不可序列化：{error}") from error
    if len(animation_body) > 32 * 1024 * 1024:
        raise ValueError("Lottie 动画超过 32 MB")

    animation_id = "maw-caption"
    manifest = {
        "version": "2",
        "generator": f"moys-asr-workflow {edit.get_app_version()}",
        "initial": {"animation": animation_id},
        "animations": [{"id": animation_id}],
    }
    manifest_body = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("manifest.json", manifest_body)
        archive.writestr(f"a/{animation_id}.json", animation_body)
    return buffer.getvalue(), f"{project.json_path.stem}_dynamic-caption.lottie"


def export_ograf(project: ServerProject, graphic: dict) -> tuple[bytes, str]:
    """Build an OGraf package containing its .ograf.json manifest and JS sidecar."""
    if project.json_path is None:
        raise ValueError("当前服务器没有绑定工程文件")
    if not isinstance(graphic, dict):
        raise ValueError("OGraf 图形必须是 JSON 对象")
    manifest = graphic.get("manifest")
    main_source = graphic.get("mainSource")
    manifest_filename = graphic.get("manifestFilename")
    main_filename = graphic.get("mainFilename")
    if not isinstance(manifest, dict):
        raise ValueError("OGraf manifest 必须是 JSON 对象")
    if not isinstance(main_source, str) or not main_source.strip():
        raise ValueError("OGraf 主脚本不能为空")
    if not isinstance(manifest_filename, str) or not manifest_filename.endswith(".ograf.json"):
        raise ValueError("OGraf manifest 文件名必须以 .ograf.json 结尾")
    if not isinstance(main_filename, str) or not main_filename.endswith((".mjs", ".js")):
        raise ValueError("OGraf 主脚本文件名必须以 .mjs 或 .js 结尾")
    for filename in (manifest_filename, main_filename):
        if not filename or filename in {".", ".."} or "/" in filename or "\\" in filename:
            raise ValueError("OGraf 文件名不能包含目录")
    required_fields = ("$schema", "id", "name", "main", "supportsRealTime", "supportsNonRealTime")
    for field_name in required_fields:
        if field_name not in manifest:
            raise ValueError(f"OGraf manifest 缺少字段：{field_name}")
    if manifest["$schema"] != "https://ograf.ebu.io/v1/specification/json-schemas/graphics/schema.json":
        raise ValueError("OGraf manifest 的 $schema 不正确")
    for field_name in ("id", "name", "main"):
        if not isinstance(manifest[field_name], str) or not manifest[field_name].strip():
            raise ValueError(f"OGraf manifest 的 {field_name} 格式不正确")
    if "/" in manifest["id"] or manifest["main"] != main_filename:
        raise ValueError("OGraf manifest 的 id 或 main 格式不正确")
    if any(not isinstance(manifest[field_name], bool) for field_name in ("supportsRealTime", "supportsNonRealTime")):
        raise ValueError("OGraf manifest 的渲染能力字段格式不正确")
    if manifest.get("schema") is not None and not isinstance(manifest["schema"], dict):
        raise ValueError("OGraf manifest 的 schema 必须是 JSON 对象")
    if "extends HTMLElement" not in main_source or "export default" not in main_source:
        raise ValueError("OGraf 主脚本必须导出 HTMLElement Web Component")
    if manifest["supportsNonRealTime"] and (
        "goToTime" not in main_source or "setActionsSchedule" not in main_source
    ):
        raise ValueError("OGraf 非实时脚本缺少 goToTime 或 setActionsSchedule")
    try:
        manifest_body = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        main_body = main_source.encode("utf-8")
    except (UnicodeEncodeError, TypeError, ValueError) as error:
        raise ValueError(f"OGraf 文件不可序列化：{error}") from error
    if len(manifest_body) + len(main_body) > 32 * 1024 * 1024:
        raise ValueError("OGraf 图形超过 32 MB")

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(manifest_filename, manifest_body)
        archive.writestr(main_filename, main_body)
    return buffer.getvalue(), f"{project.json_path.stem}_dynamic-caption.ograf.zip"


# A digest alone cannot tell that the user-selected object was swapped while
# the project was loading. Keep its load-time revision until publication.
SourceProof = tuple[FileRevision, str]


def _check_confirmed_source(path: Path, expected: SourceProof) -> None:
    stamp, identity = expected
    if not reliable_revision(stamp):
        raise ValueError("当前磁盘无法核对文件变更，请复制原片到本地磁盘后重新关联")
    if file_revision(path) != stamp or source_fingerprint(path) != identity:
        raise ValueError("原片已变化，请重新关联媒体")


def remember_project_media(target: Path, media_reference: str, *,
                           expected_revision: DiskRevision | None = None,
                           expected_source: SourceProof | None = None) -> DiskRevision:
    """Only an explicit relink may update the source in its existing format."""
    try:
        with project_write_lock(target):
            raw, current = read_project_snapshot(target, expected_revision)
            original = json.loads(raw.decode("utf-8-sig"))
            if not isinstance(original, dict):
                raise ValueError("工程必须是 JSON 对象")
            if expected_source is not None:
                _check_confirmed_source(target.parent / media_reference, expected_source)
            if not update_confirmed_media(original, target, media_reference,
                                          identity=expected_source[1] if expected_source else None):
                return current
            return write_project_json(target, original, strip_caches=False, preserve_format=True,
                                      expected_revision=current, expected_source=expected_source).revision
    except (OSError, ValueError, ProjectWriteBusy) as error:
        raise ValueError(f"已找到媒体，但无法记住关联；原工程未更新：{error}") from error


def write_project_json(target: Path, project_data: dict, *, strip_caches: bool = True, preserve_format: bool = False,
                       expected_revision: DiskRevision | None = None,
                       expected_source: SourceProof | None = None) -> PublishedProject:
    """Atomically write LF JSON and retain the immediately previous file as .bak.

    落盘前剥掉内联波形缓存：磁盘工程的波形真源在媒体旁的 ``.quapeaks`` /
    ``.mopeaks``，写进工程只会被 base64 撑大并在下次加载时"复活"内联。
    序列化时保留调用方持有的运行态缓存。
    """
    if preserve_format:
        imported = prepare_project(project_data)
        if imported.validation.project is None:
            raise ProjectValidationFailed(imported.validation.errors)
        validated = imported.validation.project
    else:
        validated = normalize_project(project_data)
    portable = rebase_project_media(project_data if preserve_format else validated, target)
    content = serialize_project_snapshot(portable) if strip_caches else json.dumps(portable, ensure_ascii=False, indent=2) + "\n"
    if expected_revision is None:
        target.parent.mkdir(parents=True, exist_ok=True)

    def check_source() -> None:
        _check_confirmed_source(target.parent / portable["media"], expected_source)

    if expected_source is not None:
        check_source()
    return publish_project(target, content.encode("utf-8"), expected_revision,
                           before_publish=check_source if expected_source is not None else None)


def _restore_runtime_inline_caches(previous: dict | None, incoming: dict) -> None:
    """把运行态里仍属于当前媒体、当前所选音轨的波形缓存合并回保存后的工程。

    浏览器保存不再携带这些缓存，磁盘副本由 :func:`write_project_json` 剥离；
    但运行态若跟着磁盘副本一起丢缓存，保存→刷新后原生波形会被清空，进而被
    ``/api/waveform`` 的 REAPER 峰静默顶替。仅在同一媒体、同一所选音轨时
    恢复：媒体或音轨变了，缓存描述的就是另一个对象，必须失效。incoming
    已携带同名键时不覆盖（以提交内容为准）。
    """
    if not isinstance(previous, dict):
        return
    if str(previous.get("media") or "") != str(incoming.get("media") or ""):
        return
    if requires_source_confirmation(incoming):
        return
    previous_id = (previous.get("media_metadata") or {}).get("source_fingerprint")
    incoming_id = (incoming.get("media_metadata") or {}).get("source_fingerprint")
    if incoming_id is not None and incoming_id != previous_id:
        return
    previous_track = selected_audio_track_from_metadata(previous.get("media_metadata"))
    if previous_track is None:
        previous_track = audio_track_from_payloads(
            previous.get("waveform"),
            previous.get("spectral"),
            previous.get("waveform_reapeaks"),
        )
    incoming_track = selected_audio_track_from_metadata(incoming.get("media_metadata"))
    if incoming_track is not None and incoming_track != previous_track:
        return
    for key in INLINE_CACHE_KEYS:
        value = previous.get(key)
        if key not in incoming and isinstance(value, dict):
            incoming[key] = value


def persist_sample_media(source: Path, *, expected_source: str | None = None,
                         before_publish: Callable[[], None] | None = None) -> Path:
    """Publish a content-addressed copy without overwriting existing files."""
    directory = default_app_data_root() / "sample-media"
    directory.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        digest = hashlib.sha256()
        with source.open("rb") as stream, tempfile.NamedTemporaryFile(dir=directory, prefix=".sample-", delete=False) as output:
            temporary = Path(output.name)
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        if expected_source is not None and source_fingerprint(temporary) != expected_source:
            raise ValueError("示例媒体已变化，请重新打开示例工程")
        if before_publish is not None:
            before_publish()
        target = directory / (digest.hexdigest() + ".mp4")
        try:
            os.link(temporary, target)
        except FileExistsError:
            if target.is_symlink() or not target.is_file():
                raise OSError("示例媒体目标不是普通文件")
            with target.open("rb") as existing:
                actual = hashlib.file_digest(existing, "sha256").hexdigest()
            if actual != digest.hexdigest():
                raise OSError("示例媒体库存在内容不匹配的文件")
        except OSError as error:
            if error.errno not in {errno.EPERM, errno.EACCES, errno.EINVAL, errno.ENOSYS, errno.EOPNOTSUPP, errno.EXDEV}:
                raise
            if target.exists() or target.is_symlink():
                if target.is_symlink() or not target.is_file():
                    raise OSError("示例媒体目标不是普通文件")
                with target.open("rb") as existing:
                    if hashlib.file_digest(existing, "sha256").hexdigest() != digest.hexdigest():
                        raise OSError("示例媒体库存在内容不匹配的文件")
                return target.resolve()
            # The filesystem cannot publish hard links. A unique O_EXCL file
            # remains private until complete; never overwrite a shared target.
            prefix = digest.hexdigest() + "-"
            for existing in directory.glob(prefix + "*.mp4"):
                marker = existing.with_suffix(".ready")
                if existing.is_symlink() or not existing.is_file() or marker.is_symlink() or not marker.is_file():
                    continue
                with existing.open("rb") as stream:
                    if hashlib.file_digest(stream, "sha256").hexdigest() == digest.hexdigest():
                        return existing.resolve()
            fallback = None
            marker = None
            try:
                with tempfile.NamedTemporaryFile(dir=directory, prefix=prefix, suffix=".mp4", delete=False) as output:
                    fallback = Path(output.name)
                    with temporary.open("rb") as stream:
                        shutil.copyfileobj(stream, output)
                    output.flush()
                    os.fsync(output.fileno())
                marker = fallback.with_suffix(".ready")
                with marker.open("xb"):
                    pass
                target = fallback
            except BaseException:
                if fallback is not None:
                    fallback.unlink(missing_ok=True)
                raise
        return target.resolve()
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


class EditorRequestHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def end_headers(self) -> None:
        instance = os.environ.get("MAW_SERVER_INSTANCE_ID", "")
        if instance.isascii() and instance.isalnum():
            self.send_header("X-MAW-Instance", instance)
        super().end_headers()

    def handle(self) -> None:
        """Ignore a browser closing a keep-alive connection while reading it.

        Media elements routinely cancel an old Range request while seeking or
        replacing a source. ``send_file`` handles a disconnect during the
        response body, but the client can also close the socket before
        ``BaseHTTPRequestHandler`` starts reading the next keep-alive request.
        In that case CPython raises from ``handle_one_request`` instead.
        """
        try:
            super().handle()
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            return

    @property
    def editor_server(self) -> EditorServer:
        return self.server  # type: ignore[return-value]

    def do_GET(self) -> None:  # noqa: N802
        if not self.reject_agent_credentials(include_body=True):
            self.handle_request(include_body=True)

    def do_HEAD(self) -> None:  # noqa: N802
        if not self.reject_agent_credentials(include_body=False):
            self.handle_request(include_body=False)

    def do_POST(self) -> None:  # noqa: N802
        path = urlsplit(self.path).path
        if path.startswith(AGENT_BRIDGE_PREFIX):
            self.agent_bridge_request(path.removeprefix(AGENT_BRIDGE_PREFIX))
        elif self.reject_agent_credentials(include_body=True):
            return
        elif path in ("/api/thumbnails/demand", "/api/thumbnails/release"):
            self.thumbnail_request(path, mutate=True)
        elif path == EDITOR_SHUTDOWN_ROUTE:
            self.shutdown_server()
        elif path == "/api/media/mp3-m4a":
            self.import_mp3()
        elif path == "/api/project":
            self.save_project()
        elif path == "/api/project/sample-media":
            self.prepare_sample_media()
        elif path == "/api/project/recovery":
            self.recovery_drafts_request()
        elif path == "/api/project/backups/open":
            self.open_backup_directory()
        elif path == "/api/project/binding":
            self.read_project_binding()
        elif path == "/api/project/save-status":
            self.read_project_save_status()
        elif path == "/api/project/switch-intent":
            self.advance_project_switch()
        elif path == "/api/project/attach":
            self.attach_project()
        elif path == "/api/project/protocol-link":
            self.protocol_link()
        elif path == "/api/recent-projects/open":
            self.open_recent_project()
        elif path == "/api/settings":
            self.update_settings()
        elif path == "/api/new-features":
            self.new_features_request(write=True)
        elif path in ("/api/github-star/status", "/api/github-star"):
            self.github_star_request(write=path == "/api/github-star")
        elif path == "/api/ai/settings":
            self.update_ai_settings()
        elif path == "/api/ai/task":
            self.start_ai_task()
        elif path == "/api/ai/task/cancel":
            self.cancel_ai_task()
        elif path == "/api/ai/models":
            self.list_ai_models()
        elif path == "/api/ai/library":
            self.ai_library()
        elif path == "/api/ass-styles":
            self.update_ass_styles()
        elif path == "/api/ass-font-aliases":
            self.refresh_ass_font_aliases()
        elif path == "/api/text-processing-presets":
            self.update_text_processing_presets()
        elif path == "/api/ass-frame":
            self.render_ass_frame()
        elif path == PREVIEW_AUDIO_URL:
            self.preview_audio_request(path, mutate=True)
        elif path == "/api/audio/loudness":
            self.measure_audio_loudness()
        elif path == "/api/prproj":
            # Consume a small, complete request before refusing it. Leaving a
            # POST body unread can corrupt the next keep-alive request or reset
            # the response when a Windows client closes the connection.
            consumed = self.discard_unsupported_request_body()
            self.send_json(HTTPStatus.NOT_IMPLEMENTED, PRPROJ_CAPABILITY,
                           close_connection=not consumed)
        elif path == "/api/stickers/root":
            self.set_sticker_root()
        elif path == "/api/exports/sticker-otio":
            self.export_sticker_otio()
        elif path == "/api/exports/sticker-otioz":
            self.export_sticker_otioz()
        elif path == "/api/exports/timeline-otioz":
            self.export_timeline_otioz()
        elif path == "/api/exports/workbench-source":
            self.read_workbench_source()
        elif path == "/api/exports/gap-removed-video":
            self.export_gap_removed_video()
        elif path == "/api/exports/gap-removed-video/jobs":
            self.start_gap_removed_video_job()
        elif path == "/api/exports/gap-removed-video/jobs/cancel-admission":
            self.cancel_gap_removed_video_admission()
        elif path.startswith("/api/exports/gap-removed-video/jobs/"):
            self.gap_removed_video_job_request(path, cancel=True)
        elif path == BURN_JOBS:
            self.start_burn_video_job()
        elif path == BURN_JOBS + "/cancel-admission":
            self.cancel_burn_video_admission()
        elif path.startswith(BURN_JOBS + "/"):
            if path.rsplit("/", 1)[-1] == "html-frame":
                self.upload_html_burn_frame(path)
            elif path.rsplit("/", 1)[-1] in {"native-session", "native-target", "native-save", "native-open"}:
                try:
                    handle_native_burn(self, path)
                except ProjectBindingChangedError as error:
                    self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            else:
                self.burn_video_job_request(path, cancel=True)
        elif path == "/api/exports/fcp7-png/jobs" or path.startswith("/api/exports/fcp7-png/jobs/"):
            handle_fcp7_png(self, path, mutate=True, tools_factory=editor_ffmpeg_tools)
        elif path == "/api/exports/lottie":
            self.export_lottie()
        elif path == "/api/exports/ograf":
            self.export_ograf()
        else:
            self.send_localized_error(HTTPStatus.NOT_FOUND, "未知 API")

    def preview_audio_request(self, path: str, *, mutate: bool = False, include_body: bool = True) -> None:
        body_consumed = not mutate

        def media_binding(query):
            if (query.keys() != {"bindingGeneration", "sourceMediaId"}
                    or any(len(values) != 1 for values in query.values())):
                raise ValueError("音轨预览只接受当前工程绑定。")
            return {"bindingGeneration": int(query["bindingGeneration"][0]),
                    "sourceMediaId": query["sourceMediaId"][0]}

        def send(status, payload):
            self.send_json(status, payload, include_body=include_body, close_connection=not body_consumed)

        try:
            port = self.editor_server.server_address[1]
            hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
            host = self.headers.get_all("Host", [])
            origin = self.headers.get("Origin")
            if (len(host) != 1 or host[0].lower() not in hosts
                    or (origin and origin != f"http://{host[0]}")
                    or self.headers.get("Sec-Fetch-Site") in {"cross-site", "same-site"}):
                raise PermissionError("请求来源无效")
            if path == "/media":
                query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
                if "previewAudio" not in query:
                    # Another tab may have rebound /media while this player
                    # was auditioning a different track. Pin the original too.
                    _, source = self.editor_server.preview_audio_source(media_binding(query))
                    self.send_file(source.player, include_body, private=True)
                    return
                values = query["previewAudio"]
                if len(query) != 1 or len(values) != 1:
                    raise PreviewAudioMissing("音轨预览已失效，请重新选择。")
                with self.editor_server.preview_audio.media(values[0]) as asset:
                    self.send_file(asset, include_body, private=True)
                return
            self._check_request_token({"requestToken": self.headers.get("X-MAW-Request-Token")})
            if path == PREVIEW_AUDIO_URL:
                if mutate:
                    request = self.read_json_request(max_bytes=1024)
                    body_consumed = True
                    if request.keys() != {"bindingGeneration", "sourceMediaId", "audioTrack"}:
                        raise ValueError("音轨预览只接受当前工程绑定和音轨编号。")
                else:
                    request = media_binding(parse_qs(urlsplit(self.path).query, keep_blank_values=True))
                binding, source = self.editor_server.preview_audio_source(request)
                tools = editor_ffmpeg_tools()
                if tools.ffprobe is None or tools.ffmpeg is None:
                    raise PreviewAudioError("切换预览音轨需要 FFmpeg 和 FFprobe。")
                manager = self.editor_server.preview_audio
                payload = (manager.start(binding, source, request["audioTrack"], tools.ffmpeg, tools.ffprobe)
                           if mutate else manager.list_tracks(binding, source, tools.ffprobe))
                send(HTTPStatus.OK, payload)
                return
            parts = path[len(PREVIEW_AUDIO_URL) + 1:].split("/")
            if len(parts) == 1:
                payload = self.editor_server.preview_audio.status(parts[0])
            elif len(parts) == 2 and parts[1] == "waveform":
                payload = self.editor_server.preview_audio.waveform(parts[0])
            else:
                raise PreviewAudioMissing("音轨预览已失效，请重新选择。")
            send(HTTPStatus.OK, payload)
        except PermissionError as error:
            send(HTTPStatus.FORBIDDEN, exception_payload(error))
        except (ProjectBindingChangedError, PreviewAudioStale) as error:
            send(HTTPStatus.CONFLICT, exception_payload(error))
        except PreviewAudioMissing as error:
            send(HTTPStatus.NOT_FOUND, exception_payload(error))
        except PreviewAudioCapacity as error:
            send(HTTPStatus.SERVICE_UNAVAILABLE, exception_payload(error))
        except (ValueError, UnicodeError):
            send(HTTPStatus.BAD_REQUEST, editor_error("preview_invalid", "音轨预览请求无效。"))
        except PreviewAudioError as error:
            send(HTTPStatus.SERVICE_UNAVAILABLE, exception_payload(error))

    def reject_agent_credentials(self, *, include_body: bool) -> bool:
        for value in self.headers.get_all("Authorization", []):
            parts = value.lower().split()
            if len(parts) >= 2 and parts[0] == "bearer" and parts[1].startswith(AGENT_BEARER):
                self.send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "forbidden"},
                               include_body=include_body, close_connection=True)
                return True
        return False

    def agent_bridge_request(self, route: str) -> None:
        bridge = self.editor_server.agent_bridge
        port = self.editor_server.server_address[1]
        authorities = {f"127.0.0.1:{port}"}
        if port == 80:
            # Browsers serialize the default HTTP port without an explicit port.
            authorities.add("127.0.0.1")
        hosts = self.headers.get_all("Host", [])
        allowed_origins = {f"http://{authority}" for authority in authorities}
        previous_timeout = self.connection.gettimeout()
        try:
            if (not bridge.enabled or self.client_address[0] != "127.0.0.1"
                    or len(hosts) != 1 or hosts[0] not in authorities or self.path != AGENT_BRIDGE_PREFIX + route):
                raise denied()
            authorization = self.headers.get_all("Authorization", [])
            origins = self.headers.get_all("Origin", [])
            agent = route in ("agent/request", "agent/connect-mcp")
            channel, _, action = route.partition("/")
            if agent:
                if (origins or any(name.lower().startswith("sec-fetch-") for name in self.headers)
                        or len(authorization) != 1 or not authorization[0].startswith("Bearer " + AGENT_BEARER)):
                    raise denied()
            else:
                if (authorization or len(origins) != 1 or origins[0] not in allowed_origins
                        or self.headers.get_all("Sec-Fetch-Site", []) not in ([], ["same-origin"])):
                    raise denied()
                tokens = self.headers.get_all("X-MAW-Request-Token", [])
                if len(tokens) != 1:
                    raise denied()
                self._check_request_token({"requestToken": tokens[0]})
                if channel != "editor" or (action != "register" and action not in EDITOR_ACTION_FIELDS):
                    raise denied()
            if (self.headers.get_all("Content-Type") != ["application/json"]
                    or self.headers.get("Transfer-Encoding") is not None
                    or len(self.headers.get_all("Content-Length", [])) != 1):
                raise invalid()
            self.connection.settimeout(3)
            body = self.read_json_request(max_bytes=MAX_REPLY_BYTES if action in ("reply", "request") else 4096)
            if route == "agent/connect-mcp":
                result = bridge.connect_mcp(authorization[0].removeprefix("Bearer "), body)
                self.send_json(HTTPStatus.OK, result)
                return
            if agent:
                def send_result(receipt):
                    try:
                        self.send_json(HTTPStatus.OK, receipt)
                    except TimeoutError:
                        self.close_connection = True  # A partly written receipt cannot be replaced.

                bridge.request(authorization[0].removeprefix("Bearer "), body, send_result)
                return
            elif action == "register":
                result = bridge.register(body)
            else:
                result = bridge.editor(action, body)
            self.send_json(HTTPStatus.OK, result)
        except BridgeError as error:
            self.send_json(error.status, {"ok": False, "error": str(error)}, close_connection=True)
        except PermissionError:
            self.send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "forbidden"}, close_connection=True)
        except (ValueError, TimeoutError, RecursionError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "invalid_request"}, close_connection=True)
        finally:
            self.connection.settimeout(previous_timeout)

    def github_star_request(self, *, write: bool) -> None:
        """Accept only a local authenticated request; repo and command are fixed server-side."""
        try:
            check_native_origin(self)
            request = self.read_json_request(max_bytes=1024)
            self._check_request_token(request)
            if request.keys() != {"requestToken"}:
                raise ValueError("Unexpected GitHub Star request fields")
        except PermissionError:
            self.send_json(HTTPStatus.FORBIDDEN, {"starred": None}, close_connection=True)
            return
        except ValueError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"starred": None}, close_connection=True)
            return
        starred = (True if star_maw() else None) if write else check_maw_starred()
        self.send_json(HTTPStatus.OK, {"starred": starred})

    def recovery_drafts_request(self) -> None:
        status = HTTPStatus.OK
        try:
            host = self.headers.get("Host")
            port = self.editor_server.server_address[1]
            if host not in (f"127.0.0.1:{port}", f"localhost:{port}") or self.headers.get("Origin") != f"http://{host}":
                raise PermissionError
            self._check_request_token({"requestToken": self.headers.get("X-MAW-Request-Token")})
            request = self.read_json_request()
            store = RecoveryDrafts(default_app_data_root() / "editor-recovery")
            action = request.pop("action", None)
            if action in ("ai-read", "ai-save", "ai-delete"):
                from maw.editor_suggestion_drafts import SuggestionDrafts

                server = self.editor_server
                with server.settings_lock:
                    binding = request.pop("binding", None)
                    if not isinstance(binding, dict):
                        raise ValueError
                    server._check_project_binding_locked(binding)
                    project = server.project
                if not project.json_path:
                    raise DraftConflict("请先保存工程")
                project.require_current_media()
                media = project.source_media_path or project.media_path
                result = SuggestionDrafts(default_app_data_root() / "editor-ai-suggestions").exchange(
                    project.json_path, media, project.audio_track, dict(project.media_revisions).get(media),
                    action, request,
                )
            elif action == "list" and not request:
                result = {"drafts": store.list()}
            elif action == "load" and request.keys() == {"draft_id", "revision"}:
                result = {"draft": store.load(**request)}
            elif action == "delete" and request.keys() == {"draft_id", "revision"}:
                store.delete(**request)
                result = {}
            elif action == "export" and request.keys() == {"project"}:
                result = {"path": str(store.export_project(request["project"]))}
            elif action == "save" and request.keys() in (
                {"draft_id", "revision", "name", "owner", "project"},
                {"draft_id", "revision", "name", "owner", "project", "requiresMigrationSaveAs"},
            ):
                result = {"id": store.save(**request)}
            else:
                raise ValueError("无效的草稿操作")
        except PermissionError:
            status, result = HTTPStatus.FORBIDDEN, editor_error("draft_denied", "草稿访问未获授权")
        except DraftPrivacyError:
            status, result = HTTPStatus.FORBIDDEN, editor_error("draft_privacy", "草稿目录或文件无法保证隐私")
        except FileNotFoundError:
            status, result = HTTPStatus.CONFLICT, editor_error("draft_missing", "草稿已删除，请重新查看")
        except (DraftConflict, ProjectBindingChangedError):
            status, result = HTTPStatus.CONFLICT, editor_error("draft_changed", "工程或草稿已变化，请重新查看")
        except (ValueError, TypeError, KeyError, ProjectValidationFailed):
            status, result = HTTPStatus.BAD_REQUEST, editor_error("draft_invalid", "草稿内容无效或保存位置不安全")
        except OSError:
            status, result = HTTPStatus.SERVICE_UNAVAILABLE, editor_error("draft_unavailable", "草稿暂时无法读写")
        self.send_json(status, {"ok": status == HTTPStatus.OK, **result}, close_connection=status != HTTPStatus.OK)

    def thumbnail_request(self, path: str, *, mutate: bool = False, include_body: bool = True) -> None:
        """Opaque assets and current binding only; client paths are never accepted."""
        manager = self.editor_server.thumbnail_jobs
        body_pending = mutate

        def send(status, payload):
            # A rejected POST may still have unread bytes. Close rather than
            # treating those bytes as the next request on this connection.
            self.send_json(status, payload, include_body=include_body, close_connection=body_pending)
        try:
            host = self.headers.get("Host", "")
            port = self.editor_server.server_address[1]
            if host not in (f"127.0.0.1:{port}", f"localhost:{port}"):
                raise PermissionError("invalid thumbnail host")
            origin = self.headers.get("Origin")
            if origin and origin != f"http://{host}":
                raise PermissionError("invalid thumbnail origin")
            if mutate:
                length = int(self.headers.get("Content-Length", "0"))
                if length > 65536:
                    raise ValueError("thumbnail request too large")
                request = self.read_json_request(max_bytes=65536)
                body_pending = False
                self._check_request_token(request)
                if "path" in request or "media_path" in request or "source_media_path" in request:
                    raise ValueError("thumbnail client paths are forbidden")
                if path.endswith("/release"):
                    manager.release(request.get("binding"), request.get("lease"), client=request.get("client_id", ""), view=request.get("view"))
                    send(HTTPStatus.OK, {"ok": True})
                else:
                    send(HTTPStatus.OK, manager.demand(request))
                return
            query = parse_qs(urlsplit(self.path).query)
            binding = query.get("binding", [""])[0]
            if path.startswith("/api/thumbnails/asset/"):
                asset = unquote(path[len("/api/thumbnails/asset/"):])
                if len(asset) > 128 or "/" in asset or "\\" in asset or ".." in asset:
                    raise ValueError("invalid thumbnail asset")
                jpeg = manager.read_asset(binding, asset, query.get("revision", [""])[0])
                if jpeg is None:
                    send(HTTPStatus.NOT_FOUND, {"error": "thumbnail asset unavailable"})
                    return
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(jpeg)))
                self.send_header("Cache-Control", "private, max-age=60")
                self.end_headers()
                if include_body:
                    self.wfile.write(jpeg)
            else:
                payload = manager.status(binding, lease=query.get("lease", [None])[0],
                    client=query.get("client_id", [""])[0], view=int(query.get("view", ["0"])[0]))
                send(HTTPStatus.OK, payload)
        except PermissionError as error:
            send(HTTPStatus.FORBIDDEN, exception_payload(error))
        except (ValueError, UnicodeError, TypeError) as error:
            status = HTTPStatus.CONFLICT if "stale" in str(error) or "source changed" in str(error) else HTTPStatus.BAD_REQUEST
            send(status, exception_payload(error))
        except (OSError, RuntimeError) as error:
            send(HTTPStatus.SERVICE_UNAVAILABLE, exception_payload(error, state="error"))

    def send_localized_error(self, status: HTTPStatus, detail: str) -> None:
        """Send a localized error body without putting non-Latin-1 text in the status line."""
        super().send_error(status, status.phrase, detail)

    def shutdown_server(self) -> None:
        """Stop this loopback-only server from the MAW CLI."""
        port = self.editor_server.server_address[1]
        if (self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}")
                or self.headers.get("Origin") is not None or self.headers.get("Sec-Fetch-Site") is not None):
            self.send_json(HTTPStatus.FORBIDDEN, {"ok": False}, close_connection=True)
            return
        if getattr(self.editor_server, "desktop_window", False):
            # Stopping only the HTTP worker would strand an unsaved desktop project.
            self.send_json(HTTPStatus.CONFLICT, editor_error("close_in_window", "请在 MAWE 窗口中关闭工程。"), close_connection=True)
            return
        try:
            self.send_json(HTTPStatus.OK, {"ok": True, "service": EDITOR_SERVICE}, close_connection=True)
        finally:
            threading.Thread(target=self.editor_server.shutdown, daemon=True).start()

    def prepare_sample_media(self) -> None:
        try:
            port = self.editor_server.server_address[1]
            allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
            if port == 80:
                allowed.update(("127.0.0.1", "localhost"))
            hosts = self.headers.get_all("Host", [])
            tokens = self.headers.get_all("X-MAW-Request-Token", [])
            if (len(hosts) != 1 or hosts[0].lower() not in allowed
                    or self.headers.get_all("Origin", []) != [f"http://{hosts[0].lower()}"]
                    or len(tokens) != 1):
                raise PermissionError("无效的编辑器来源")
            self._check_request_token({"requestToken": tokens[0]})
            request = self.read_json_request(max_bytes=4096)
            if not isinstance(request, dict) or set(request) != {"bindingGeneration", "sourceMediaId"}:
                raise ValueError("请求格式错误")
            with self.editor_server.settings_lock:
                self.editor_server._check_project_binding_locked(request)
                project = self.editor_server.project
                if (self.editor_server.sample_path is None or project.json_path is None
                        or project.json_path.resolve() != self.editor_server.sample_path
                        or not self.editor_server.sample_export_media):
                    raise PermissionError("当前不是示例工程")
                source = Path(self.editor_server.sample_export_media)
                project.require_current_media()
                identity = (project.data.get("media_metadata") or {}).get("source_fingerprint")
                if not identity:
                    raise ValueError("无法确认示例媒体的内容，请重新打开示例工程")

            def check_sample() -> None:
                with self.editor_server.settings_lock:
                    self.editor_server._check_project_binding_locked(request)
                    project.require_current_media()

            target = persist_sample_media(source, expected_source=identity, before_publish=check_sample)
            check_sample()
            self.send_json(HTTPStatus.OK, {"ok": True, "mediaPath": str(target)})
        except (ValueError, PermissionError, OSError, ProjectBindingChangedError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))

    def save_project(self) -> None:
        def reject(status, code, message):
            message_id = {
                "backup_failed": "ui.backup.failed.the.project.file.was.not.changed",
                "disk_full": "ui.not.enough.disk.space.the.project.was.not.saved",
                "write_failed": "ui.write.failed.the.project.was.not.saved",
            }.get(code, "")
            if isinstance(message, SaveProjectError):
                message_id = message.message_id
            elif isinstance(message, Exception):
                message_id = failure_id(message, message_id)
            args = (str(message),) if message_id == "editor.save.validation" else ()
            self.send_json(status, ui_error(code, str(message), committed=False, message_id=message_id, args=args))

        backup_only = False
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length <= 0 or length > 64 * 1024 * 1024:
                raise SaveProjectError("保存内容为空或超过 64 MB", "editor.save.size")
            request = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(request, dict) or type(request.get("backupOnly", False)) is not bool:
                raise SaveProjectError("工程保存请求格式不正确", "editor.save.format")
            backup_only = request.get("backupOnly") is True
            filename = request.get("filename")
            if filename is not None and not isinstance(filename, str):
                raise SaveProjectError("文件名格式不正确", "editor.save.filename")
            create_new = request.get("createNew") is True
            if "draftSaveTicket" in request:
                try:
                    self._check_request_token(request)
                except PermissionError as error:
                    return reject(HTTPStatus.FORBIDDEN, "invalid_token", error)
            if create_new and not filename:
                raise SaveProjectError("另存为需要新的文件名", "editor.save.name")
            binding_result = {}
            self.editor_server.save_project(
                request.get("project"), filename,
                create_new=create_new,
                backup_limit=request.get("backupLimit"),
                backup_only=backup_only,
                binding=request,
                binding_result=binding_result,
            )
        except (ProjectRevisionConflict, ProjectBindingChangedError) as error:
            return reject(HTTPStatus.CONFLICT, "revision_conflict", error)
        except (ProjectMutationInProgressError, ProjectWriteBusy) as error:
            return reject(HTTPStatus.CONFLICT, "save_busy", error)
        except (UnicodeDecodeError, json.JSONDecodeError, SaveProjectError, ValueError) as error:
            return reject(HTTPStatus.BAD_REQUEST, "invalid_project", error)
        except OSError as error:
            if backup_only:
                return reject(HTTPStatus.INTERNAL_SERVER_ERROR, "backup_failed", "备份失败，未写入工程。")
            if error.errno == errno.ENOSPC:
                return reject(HTTPStatus.INSUFFICIENT_STORAGE, "disk_full", "磁盘空间不足，工程未保存。")
            return reject(HTTPStatus.INTERNAL_SERVER_ERROR, "write_failed", "写入失败，工程未保存。")
        self.send_json(HTTPStatus.OK, binding_result)

    def read_project_save_status(self) -> None:
        try:
            request = self.read_json_request(max_bytes=8192)
            self._check_request_token(request)
            receipt = self.editor_server.confirm_project_save(request)
        except PermissionError:
            return self.send_json(HTTPStatus.FORBIDDEN, {"ok": False})
        except (ValueError, ProjectBindingChangedError, OSError):
            receipt = None
        if receipt is None:
            return self.send_json(HTTPStatus.CONFLICT, {"ok": False, "code": "outcome_unknown"})
        self.send_json(HTTPStatus.OK, receipt)

    def _check_request_token(self, request: dict) -> None:
        token = request.get("requestToken")
        if not isinstance(token, str) or not token.isascii() or not compare_digest(token, self.editor_server.request_token):
            raise PermissionError("请求令牌无效")

    def import_mp3(self) -> None:
        """Convert browser-selected bytes only. Neither path is supplied by the client."""
        host = self.headers.get("Host", "")
        port = self.editor_server.server_address[1]
        try:
            if host not in (f"127.0.0.1:{port}", f"localhost:{port}") or self.headers.get("Origin") != f"http://{host}":
                raise PermissionError("无效的编辑器来源")
            self._check_request_token({"requestToken": self.headers.get("X-MAW-Request-Token")})
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get("Transfer-Encoding") or not 0 < length <= 512 * 1024 * 1024:
                raise ValueError("请选择不超过 512 MB 的 MP3")
        except (PermissionError, ValueError) as error:
            status = HTTPStatus.FORBIDDEN if isinstance(error, PermissionError) else HTTPStatus.BAD_REQUEST
            self.send_json(status, exception_payload(error), close_connection=True)
            return
        lock = self.editor_server.mp3_import_lock
        if not lock.acquire(blocking=False):
            self.send_json(HTTPStatus.CONFLICT, editor_error("mp3_busy", "正在转换其他 MP3，请稍后再试"), close_connection=True)
            return
        previous_timeout = self.connection.gettimeout()
        try:
            with tempfile.TemporaryDirectory(prefix="maw-import-") as work:
                source = Path(work) / "input.mp3"
                output = Path(work) / "audio.m4a"
                self.connection.settimeout(30)
                with source.open("wb") as stream:
                    while length:
                        chunk = self.rfile.read(min(length, 1024 * 1024))
                        if not chunk:
                            raise ValueError("MP3 文件未接收完整")
                        stream.write(chunk)
                        length -= len(chunk)
                if not mp3_seek_risk(source):
                    raise ValueError("未找到 MP3 变码率标记")
                server = self.editor_server
                generation = self.headers.get("X-MAW-Binding-Generation")
                if generation is not None:
                    binding = {"bindingGeneration": int(generation), "sourceMediaId": self.headers.get("X-MAW-Source-Id")}
                    with server.settings_lock:
                        server._check_project_binding_locked(binding)
                        project_path = server.project.json_path
                    if project_path is None:
                        raise ValueError("未绑定工程")
                    directory = project_path.parent
                    if server.sample_path is not None and project_path.resolve() == server.sample_path:
                        # The sample directory disappears when the session ends.
                        # A converted recording can outlive it in a saved copy.
                        directory = default_app_data_root() / "sample-media"
                    output = project_mp3_m4a(source, directory, ffmpeg_path=editor_ffmpeg_binary())
                    proof = _mp3_import_proof(output)
                    with server.settings_lock:
                        server._check_project_binding_locked(binding)
                        server.mp3_imports[output.name] = (output, proof)
                else:
                    encode_mp3_m4a(source, output, editor_ffmpeg_binary())
                try:
                    self.send_file(output, include_body=True, imported=generation is not None, private=True)
                except OSError:
                    self.close_connection = True
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error), close_connection=True)
        except (ValueError, OSError, MediaConversionError) as error:
            message = str(error) if isinstance(error, ValueError) else "无法转换 MP3，请检查磁盘空间和 FFmpeg"
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": message}, close_connection=True)
        finally:
            lock.release()
            self.connection.settimeout(previous_timeout)

    def refresh_ass_font_aliases(self) -> None:
        try:
            request = self.read_json_request(max_bytes=8192)
            self._check_request_token(request)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, refresh_font_inventory())

    def measure_audio_loudness(self) -> None:
        """Poll analysis of the current preview, never a client-supplied path."""
        try:
            request = self.read_json_request(max_bytes=8192)
            self._check_request_token(request)
            force = request.get("force", False)
            if type(force) is not bool:
                raise ValueError("重新测量选项必须是布尔值")
            tools = editor_ffmpeg_tools()
            if tools.ffmpeg is None or tools.ffprobe is None:
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE,
                    editor_error("loudness_tools", "响度测量需要可用的 FFmpeg 和 FFprobe"))
                return
            server = self.editor_server
            with server.settings_lock:
                binding = (server.binding_generation, server.source_media_id)
                if (type(request.get("bindingGeneration")) is not int
                        or (request.get("bindingGeneration"), request.get("sourceMediaId")) != binding):
                    raise ProjectBindingChangedError("工程或媒体绑定已变更，请重新测量")
                server.project.require_current_media()
                media = server.project.media_path
                if media is None:
                    raise ValueError("当前工程没有可测量的预览媒体")
                result = server.loudness_analyzer.request(media, binding, tools.ffmpeg, tools.ffprobe, force=force)
            self.send_json(HTTPStatus.ACCEPTED if result["status"] == "measuring" else HTTPStatus.OK, result)
        except PermissionError:
            self.send_json(HTTPStatus.FORBIDDEN, editor_error("media_denied", "请求令牌无效或媒体不可读"))
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
        except (ValueError, UnicodeDecodeError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
        except OSError:
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, editor_error("preview_unreadable", "无法读取当前预览媒体"))

    def read_project_binding(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, {"ok": True, **self.editor_server.project_binding_payload()})

    def advance_project_switch(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            self.editor_server.advance_project_switch(request)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, {"ok": True})

    def open_backup_directory(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            project = self.editor_server.project.json_path
            if project is None:
                raise ValueError("当前服务器没有绑定工程文件")
            candidates = backup_directory_candidates(project)
            directory = next((candidate for candidate in candidates if candidate.is_dir()), candidates[0])
            directory.mkdir(parents=True, exist_ok=True)
            if directory.is_symlink() or directory.resolve() != directory.absolute():
                raise ValueError("备份目录不能通过链接指向其他位置")
            if sys.platform == "win32":
                os.startfile(str(directory))
            else:
                # open/xdg-open 是宿主桌面程序：继承包内 LD_LIBRARY_PATH 可能
                # 被旧动态库破坏，先用宿主路径再启动（见 restore_host_library_path）。
                subprocess.Popen(
                    ["open" if sys.platform == "darwin" else "xdg-open", str(directory)],
                    env=restore_host_library_path(os.environ.copy()),
                )
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (OSError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, {"ok": True})

    def set_sticker_root(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            if "checkRevision" in request:
                if request.keys() != {"requestToken", "checkRevision"}:
                    raise ValueError("invalid_request")
                with self.editor_server.settings_lock:
                    revision = self.editor_server.sticker_revision
                    check_sticker_revision({"stickerRevision": request["checkRevision"]}, revision)
                self.send_json(HTTPStatus.OK, {"ok": True, "stickerRevision": revision})
                return
            path = request.get("path")
            if not isinstance(path, str):
                raise ValueError("表情包根目录格式不正确")
            activate = request.get("activate", True)
            if not isinstance(activate, bool):
                raise ValueError("表情包目录应用方式格式不正确")
            if activate:
                root, stickers = self.editor_server.set_sticker_root(path)
                with self.editor_server.settings_lock:
                    revision = self.editor_server.sticker_revision
                    if (self.editor_server.project.sticker_root, self.editor_server.project.stickers) != (root, stickers):
                        raise StickerRevisionChangedError("sticker_revision_changed")
            else:
                root, stickers = validate_sticker_root(path) if path else (None, [])
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except StickerRevisionChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, OSError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, {
            "ok": True,
            "root": root.as_posix() if root else "",
            "count": len(stickers),
            "stickers": stickers,
            **({"stickerRevision": revision} if activate else {}),
        })

    def export_sticker_otio(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            kind = request.get("kind")
            timeline = request.get("timeline")
            if not isinstance(kind, str) or not isinstance(timeline, dict):
                raise ValueError("表情包 OTIO 请求格式不正确")
            if not self.editor_server.sticker_lock.acquire(blocking=False):
                raise StickerExportInProgressError("另一个表情包导出操作正在进行")
            try:
                with self.editor_server.settings_lock:
                    check_sticker_revision(request, self.editor_server.sticker_revision)
                    project = self.editor_server.project
                root = project.sticker_root
                if root is None:
                    raise ValueError("尚未验证表情包根目录")
                package, otio_name, sticker_count = export_sticker_otio(
                    project, kind, timeline, root,
                )
            finally:
                self.editor_server.sticker_lock.release()
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (StickerExportInProgressError, StickerRevisionChangedError) as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error("sticker_export", "表情包导出失败：{0}", error))
            return
        self.send_json(HTTPStatus.OK, {
            "ok": True,
            "folderName": package.name,
            "folderPath": str(package.resolve()),
            "otioName": otio_name,
            "stickerCount": sticker_count,
        })

    def export_sticker_otioz(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            kind = request.get("kind")
            timeline = request.get("timeline")
            if not isinstance(kind, str) or not isinstance(timeline, dict):
                raise ValueError("表情包 OTIOZ 请求格式不正确")
            if not self.editor_server.sticker_lock.acquire(blocking=False):
                raise StickerExportInProgressError("另一个表情包导出操作正在进行")
            try:
                with self.editor_server.settings_lock:
                    check_sticker_revision(request, self.editor_server.sticker_revision)
                    project = self.editor_server.project
                root = project.sticker_root
                if root is None:
                    raise ValueError("尚未验证表情包根目录")
                zip_bytes, otio_name, sticker_count = export_sticker_otioz(
                    project, kind, timeline, root,
                )
            finally:
                self.editor_server.sticker_lock.release()
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (StickerExportInProgressError, StickerRevisionChangedError) as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error("sticker_export", "表情包导出失败：{0}", error))
            return
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", f'attachment; filename="{otio_name[:-5]}.otioz"')
        self.send_header("Content-Length", str(len(zip_bytes)))
        self.end_headers()
        self.wfile.write(zip_bytes)

    def export_timeline_otioz(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            kind = request.get("kind")
            timeline = request.get("timeline")
            if not isinstance(kind, str) or not isinstance(timeline, dict):
                raise ValueError("时间线 OTIOZ 请求格式不正确")
            if not self.editor_server.timeline_otioz_lock.acquire(blocking=False):
                raise TimelineOtiozExportInProgressError("另一个时间线 OTIOZ 导出操作正在进行")
            try:
                with self.editor_server.settings_lock:
                    if timeline_has_stickers(timeline):
                        check_sticker_revision(request, self.editor_server.sticker_revision)
                    project = self.editor_server.project
                zip_bytes, otio_name = export_timeline_otioz(
                    project, kind, timeline, project.sticker_root,
                )
            finally:
                self.editor_server.timeline_otioz_lock.release()
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (TimelineOtiozExportInProgressError, StickerRevisionChangedError) as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error(
                "otioz_export",
                "时间线 OTIOZ 导出失败：{0}",
                error,
            ))
            return
        download_name = f"{otio_name[:-5]}.otioz"
        ascii_name = ''.join(
            char if 32 <= ord(char) < 127 and char not in (chr(34), chr(92), ';') else '_'
            for char in download_name
        ) or "maw_gap-removed.otioz"
        disposition = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(download_name, safe='')}"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", disposition)
        self.send_header("Content-Length", str(len(zip_bytes)))
        self.end_headers()
        self.wfile.write(zip_bytes)

    def start_gap_removed_video_job(self) -> None:
        job = None
        try:
            request = self.read_json_request(max_bytes=8 * 1024 * 1024)
            self._check_request_token(request)
            admission_token = request.get("admissionToken")
            if "admissionToken" in request:
                self.editor_server.media_jobs.validate_admission_token(admission_token)
                # The cancellation memory outlives the client deadline. A POST
                # delayed beyond that memory must never start forgotten work.
                deadline = request.get("admissionDeadline")
                now = time.time() * 1000
                if type(deadline) is not int or not now < deadline <= now + MEDIA_JOB_ADMISSION_TTL * 1000:
                    raise MediaJobCancelled("媒体重组已停止")
            intervals = normalize_gap_removed_intervals(request.get("intervals"))
            source_snapshot = self.editor_server.gap_removed_media_source_snapshot(request)
            keep_to_source_end = request.get('keepToSourceEnd', False)
            editor_duration_ms = request.get('editorDurationMs')
            if (not isinstance(keep_to_source_end, bool)
                    or (keep_to_source_end and editor_duration_ms is None)
                    or (editor_duration_ms is not None and (type(editor_duration_ms) is not int or editor_duration_ms <= 0))
                    or (source_snapshot.kind != 'audio' and (keep_to_source_end or editor_duration_ms is not None))):
                raise ValueError('Invalid audio end selection')
            source = source_snapshot.path
            tools = editor_ffmpeg_tools()
            if tools.ffmpeg is None or tools.ffprobe is None:
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, editor_error(
                    "rebuild_tools",
                    "媒体重组需要可用的 FFmpeg 和 FFprobe",
                    message_id="ui.media.reconstruction.requires.working.ffmpeg.and.ffprobe.tools",
                ))
                return
            binding = (request["bindingGeneration"], request["sourceMediaId"])

            def rebuild(job: MediaJob) -> None:
                if source_snapshot.kind == "audio":
                    rebuild_gap_removed_audio(job.source, list(job.intervals), job.output,
                        ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe, job=job,
                        audio_track=source_snapshot.audio_track, keep_to_source_end=keep_to_source_end,
                        editor_duration_ms=editor_duration_ms)
                else:
                    try:
                        rebuild_gap_removed_video(job.source, list(job.intervals), job.output,
                            ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe, job=job)
                    except VideoNoOutput:
                        job.complete_without_output()

            # Admission and the snapshot use the same binding generation. A
            # rebind between snapshot and admission must not launch stale work.
            with self.editor_server.settings_lock:
                if admission_token is not None and time.time() * 1000 >= deadline:
                    raise MediaJobCancelled("媒体重组已停止")
                if binding != (self.editor_server.binding_generation, self.editor_server.source_media_id):
                    raise ProjectBindingChangedError("工程或媒体绑定已变更，请重新打开工程后导出")
                job = self.editor_server.media_jobs.start(source, binding, intervals, rebuild,
                    output_extension=source_snapshot.output_extension, admission_token=admission_token)
            self.send_json(HTTPStatus.ACCEPTED, gap_removed_job_snapshot(job))
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
        except (ProjectBindingChangedError, MediaJobBusy) as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
        except MediaJobCancelled as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error, cleanupComplete=True))
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, gap_removed_export_error_payload(error))
        except (OSError, MediaJobUnavailable) as error:
            if job is not None:
                self.editor_server.media_jobs.cancel(job.id)
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, exception_payload(error))

    def cancel_gap_removed_video_admission(self) -> None:
        self._cancel_media_job_admission()

    def cancel_burn_video_admission(self) -> None:
        self._cancel_media_job_admission(burn=True)

    def _cancel_media_job_admission(self, *, burn: bool = False) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            def authorize(job: MediaJob) -> None:
                if job.native_burn is not None:
                    if not burn:
                        raise PermissionError("烧录任务取消请求无效")
                    check_native_origin(self)
                    require_native_job_session(self.editor_server, job, request.get("nativeSession"))

            snapshot = self.editor_server.media_jobs.cancel_admission(request.get("admissionToken"), authorize=authorize)
            self.send_json(HTTPStatus.OK, snapshot)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
        except MediaJobBusy as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))

    def read_workbench_source(self) -> None:
        try:
            # Bound, same-origin read only. A request never supplies a file path.
            check_native_origin(self)
            request = self.read_json_request(max_bytes=8192)
            self._check_request_token(request)
            if set(request) - {"requestToken", "bindingGeneration", "sourceMediaId", "sourceRevision"}:
                raise ValueError("unexpected workbench source fields")
            server = self.editor_server
            source = server.gap_removed_media_source_snapshot(request)
            if source.kind != "video":
                raise ValueError("no-bound-video")
            source_id = request["sourceMediaId"]
            revision = server.workbench_source_revision(source.path, source_id)
            expected = request.get("sourceRevision")
            if expected is not None:
                if expected != revision or server.gap_removed_media_source_snapshot(request) != source:
                    raise ProjectBindingChangedError("project-changed")
                self.send_json(HTTPStatus.OK, {"ok": True})
                return

            if not server.workbench_probe_lock.acquire(blocking=False):
                self.send_json(HTTPStatus.CONFLICT, {"ok": False, "code": "source-probe-busy"})
                return
            try:
                tools = editor_ffmpeg_tools()
                if tools.ffprobe is None:
                    raise OSError("ffprobe unavailable")
                evidence = probe_workbench_source(source.path, tools.ffprobe)
                if (server.gap_removed_media_source_snapshot(request) != source
                        or revision != server.workbench_source_revision(source.path, source_id)):
                    raise ProjectBindingChangedError("project-changed")
            finally:
                server.workbench_probe_lock.release()
            self.send_json(HTTPStatus.OK, {"ok": True, "revision": revision, **evidence})
        except PermissionError:
            self.send_json(HTTPStatus.FORBIDDEN, {"ok": False, "code": "no-bound-video"})
        except ProjectBindingChangedError:
            self.send_json(HTTPStatus.CONFLICT, {"ok": False, "code": "project-changed"})
        except WorkbenchMediaProbeError as error:
            status = HTTPStatus.BAD_REQUEST if str(error) == "not-single-video" else HTTPStatus.SERVICE_UNAVAILABLE
            self.send_json(status, {"ok": False, "code": str(error)})
        except OSError:
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "code": "source-probe-unavailable"})
        except (ValueError, UnicodeDecodeError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "code": "no-bound-video"})

    def start_burn_video_job(self) -> None:
        """Burn the current project's ASS subtitles into a private MP4 export."""
        job = None
        try:
            request = self.read_ass_render_request()
            self._check_request_token(request)
            native_request = "nativeTarget" in request or "nativeSession" in request
            if native_request:
                check_native_origin(self)
                if self.editor_server.native_burn is None:
                    raise PermissionError("启动器编辑器会话无效，请从启动器重新打开")
            audio_gain_db = validate_gain_db(request.get("audioGainDb", 0))
            encoding = {}
            if "encoding" in request:
                raw_encoding = request["encoding"]
                if not isinstance(raw_encoding, dict):
                    raise ValueError("视频编码参数必须是对象")
                try:
                    crf, preset, audio_bitrate = normalize_burn_encoding_settings(
                        raw_encoding.get("crf"), raw_encoding.get("preset"), raw_encoding.get("audioBitrate"),
                    )
                except MediaToolError as error:
                    raise ValueError(str(error)) from error
                encoding = {"crf": crf, "preset": preset, "audio_bitrate": audio_bitrate}
            admission_token = request.get("admissionToken")
            if "admissionToken" in request:
                self.editor_server.media_jobs.validate_admission_token(admission_token)
                deadline = request.get("admissionDeadline")
                now = time.time() * 1000
                if type(deadline) is not int or not now < deadline <= now + MEDIA_JOB_ADMISSION_TTL * 1000:
                    raise MediaJobCancelled("视频烧录已停止")
            if sum(key in request for key in ("ass", "srt", "htmlFrames")) > 1:
                raise ValueError("一次只能提供一种烧录字幕格式")
            html_frames = HtmlSubtitleFrames(request["htmlFrames"]) if "htmlFrames" in request else None
            subtitle_format = "html" if html_frames is not None else "srt" if "srt" in request else "ass"
            ass_text = request.get(subtitle_format, "")
            if html_frames is None:
                if not isinstance(ass_text, str) or not ass_text.strip():
                    raise ValueError("缺少字幕内容")
                limit = MAX_SRT_BURN_TEXT_BYTES if subtitle_format == "srt" else MAX_ASS_TEXT_BYTES
                if len(ass_text.encode("utf-8")) > limit:
                    raise ValueError(f"{subtitle_format.upper()} 字幕内容超过 {limit // (1024 * 1024)} MB")
            with self.editor_server.settings_lock:
                if request.get("stickers"):
                    check_sticker_revision(request, self.editor_server.sticker_revision)
                stickers = _parse_burn_sticker_inputs(
                    request.get("stickers"), self.editor_server.project.sticker_root)
            raw_intervals = request.get("intervals")
            if raw_intervals is None:
                intervals = []
            else:
                intervals = normalize_gap_removed_intervals(raw_intervals)
                if not intervals:
                    raise ValueError("去空隙保留区间为空")
            source_snapshot = self.editor_server.gap_removed_media_source_snapshot(request)
            green_screen = request.get("greenScreen", False)
            include_audio = request.get("includeAudio", False)
            if type(green_screen) is not bool or type(include_audio) is not bool:
                raise ValueError("绿幕视频和附带音轨选项必须是布尔值")
            if html_frames is not None and (intervals or green_screen):
                raise ValueError("HTML 字幕仅支持整段源视频烧录")
            if green_screen and stickers:
                raise ValueError("绿幕视频暂不支持表情包烧录")
            if source_snapshot.kind != "video" and not green_screen:
                raise BurnVideoExportError("当前工程绑定的是音频，烧录视频需要视频源")
            source = source_snapshot.path
            workbench_revision = request.get("workbenchSourceRevision")
            if workbench_revision is not None and workbench_revision != self.editor_server.workbench_source_revision(
                source, request["sourceMediaId"],
            ):
                raise ProjectBindingChangedError("源视频在预检后已变更，请重新预检。")
            tools = editor_ffmpeg_tools()
            if tools.ffmpeg is None or tools.ffprobe is None:
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, editor_error(
                    "media-tools-missing",
                    "视频烧录需要可用的 FFmpeg 和 FFprobe",
                    message_id="ui.video.burn.requires.a.working.ffmpeg.and.ffprobe",
                ))
                return
            if html_frames is None and not self.editor_server.ensure_libass_supported(tools.ffmpeg):
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, editor_error(
                    "libass-missing",
                    "当前 FFmpeg 未编译 libass（ass 滤镜），无法烧录字幕；请安装完整版 FFmpeg（如 macOS 的 ffmpeg-full）或将 FFMPEG_PATH 指向带 libass 的构建。",
                    message_id="ui.the.current.ffmpeg.build.lacks.libass.the.ass.filter",
                ))
                return
            binding = (request["bindingGeneration"], request["sourceMediaId"])

            def burn(job: MediaJob) -> None:
                if workbench_revision is not None and workbench_revision != self.editor_server.workbench_source_revision(
                    job.source, request["sourceMediaId"],
                ):
                    raise ProjectBindingChangedError("源视频在预检后已变更，请重新预检。")
                options = ({"green_screen": True, "include_audio": include_audio,
                            "audio_track": source_snapshot.audio_track} if green_screen else {})
                burn_ass_video(job.source, list(job.intervals), ass_text, job.output,
                    ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe, job=job,
                    subtitle_format=subtitle_format, stickers=stickers, audio_gain_db=audio_gain_db,
                    **({"html_frames": html_frames} if html_frames is not None else {}),
                    **encoding, **options)

            with self.editor_server.settings_lock:
                if admission_token is not None and time.time() * 1000 >= deadline:
                    raise MediaJobCancelled("视频烧录已停止")
                if binding != (self.editor_server.binding_generation, self.editor_server.source_media_id):
                    raise ProjectBindingChangedError("工程或媒体绑定已变更，请重新打开工程后导出")
                native = self.editor_server.native_burn if native_request else None
                target = native.require_target(request, binding, source) if native else None
                with self.editor_server.media_jobs.lock:
                    job = self.editor_server.media_jobs.start(source, binding, intervals, burn,
                        # The source is resolved from the bound server project, never from
                        # a browser-supplied path.  Keep large intermediate burn output on
                        # the source volume instead of silently filling the system temp disk.
                        output_extension=".mp4", admission_token=admission_token,
                        temp_root=source.parent.resolve())
                    job.native_burn = target
                    job.html_subtitle_frames = html_frames
                if target is not None:
                    del native.targets[request["nativeTarget"]]
            self.send_json(HTTPStatus.ACCEPTED, job.snapshot())
        except PermissionError as error:
            if error.errno is None:
                self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error, code="burn-authorization"),
                               close_connection=True)
            else:
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, editor_error("permission", "无法创建烧录任务，请检查源媒体目录的写入权限"))
        except (ProjectBindingChangedError, MediaJobBusy, StickerRevisionChangedError) as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
        except MediaJobCancelled as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error, cleanupComplete=True))
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, gap_removed_export_error_payload(error))
        except (OSError, MediaJobUnavailable) as error:
            if job is not None:
                self.editor_server.media_jobs.cancel(job.id)
            kind = burn_error_kind(error)
            message = {
                "disk-full": "源媒体所在盘空间不足，请释放空间后重试",
                "permission": "无法创建烧录任务，请检查源媒体目录的写入权限",
            }.get(kind, "无法创建烧录任务，请检查源媒体目录")
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {
                "ok": False, "code": kind or "burn-admission-unavailable", "error": message,
            })

    def gap_removed_video_job_request(self, path: str, *, cancel: bool = False, include_body: bool = True) -> None:
        self._media_job_request(path, prefix="/api/exports/gap-removed-video/jobs",
            cancel=cancel, include_body=include_body,
            download_name=lambda job: f"{job.source.stem}_gap-removed{job.output.suffix.lower()}")

    def upload_html_burn_frame(self, path: str) -> None:
        try:
            job_id, suffix = path.removeprefix(BURN_JOBS + "/").split("/")
            if suffix != "html-frame":
                raise ValueError("未知 HTML 字幕图层 API")
            self._check_request_token({"requestToken": self.headers.get("X-MAW-Request-Token")})
            job = self.editor_server.media_jobs.get(job_id)
            frames = job.html_subtitle_frames
            if frames is None:
                raise ValueError("当前任务不接收 HTML 字幕图层")
            if job.native_burn is not None:
                check_native_origin(self)
                require_native_job_session(self.editor_server, job, self.headers.get(SESSION_HEADER))
            self.editor_server.gap_removed_media_source_snapshot({
                "bindingGeneration": job.binding[0], "sourceMediaId": job.binding[1],
            })
            lengths = self.headers.get_all("Content-Length", [])
            if (len(lengths) != 1 or self.headers.get("Transfer-Encoding") is not None
                    or self.headers.get("Content-Type") != "image/png"):
                raise ValueError("HTML 字幕图层请求格式无效")
            length = int(lengths[0])
            index = int(self.headers.get("X-MAW-Frame-Index", "-1"))
            if not 33 <= length <= MAX_HTML_FRAME_BYTES or not 0 <= index < frames.count:
                raise ValueError("HTML 字幕图层过大或序号无效")
            previous_timeout = self.connection.gettimeout()
            deadline = time.monotonic() + 30
            data = bytearray()
            try:
                while len(data) < length:
                    job.check_cancelled()
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise TimeoutError
                    self.connection.settimeout(remaining)
                    chunk = self.rfile.read1(min(65536, length - len(data)))
                    if not chunk:
                        raise ValueError("HTML 字幕图层传输不完整")
                    data.extend(chunk)
            finally:
                self.connection.settimeout(previous_timeout)
            frames.write(job, index, data)
        except PermissionError:
            self.send_json(HTTPStatus.FORBIDDEN, editor_error("layer_write", "无法写入字幕图层"), close_connection=True)
        except (MediaJobCancelled, MediaJobUnavailable, ProjectBindingChangedError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error), close_connection=True)
        except OSError:
            self.send_json(HTTPStatus.SERVICE_UNAVAILABLE,
                           editor_error("layer_upload", "HTML 字幕图层传输或写入失败，请重试"), close_connection=True)
        else:
            self.send_json(HTTPStatus.OK, {"ok": True})

    def burn_video_job_request(self, path: str, *, cancel: bool = False, include_body: bool = True) -> None:
        self._media_job_request(path, prefix=BURN_JOBS,
            cancel=cancel, include_body=include_body,
            download_name=lambda job: f"{job.source.stem}_subtitled{job.output.suffix.lower()}")

    def _media_job_request(self, path: str, *, prefix: str, cancel: bool = False, include_body: bool = True,
                           download_name: Callable[[MediaJob], str]) -> None:
        parts = path.removeprefix(prefix + "/").split("/")
        expected_suffix = "cancel" if cancel else "download"
        if len(parts) not in {1, 2} or (len(parts) == 2 and parts[1] != expected_suffix) or (cancel and len(parts) != 2):
            self.send_json(HTTPStatus.NOT_FOUND, editor_error("media_api_unknown", "未知媒体任务 API"))
            return
        try:
            request = self.read_json_request() if cancel else {"requestToken": self.headers.get("X-MAW-Request-Token")}
            self._check_request_token(request)
            manager = self.editor_server.media_jobs
            job = manager.get(parts[0])
            if job.native_burn is not None:
                if prefix != BURN_JOBS or (len(parts) == 2 and not cancel):
                    raise PermissionError("任务需要使用启动器保存")
                if cancel:
                    check_native_origin(self)
                require_native_job_session(self.editor_server, job, request.get("nativeSession") if cancel
                                           else self.headers.get(SESSION_HEADER))
            if cancel:
                self.send_json(HTTPStatus.OK, manager.cancel(job.id))
                return
            if job.native_burn_output is None:
                try:
                    self.editor_server.gap_removed_media_source_snapshot({
                        "bindingGeneration": job.binding[0], "sourceMediaId": job.binding[1],
                    })
                except ProjectBindingChangedError:
                    manager.cancel(job.id)
                    raise
            if len(parts) == 1:
                self.send_json(HTTPStatus.OK, gap_removed_job_snapshot(job))
                return
            if not include_body:
                self.send_json(HTTPStatus.METHOD_NOT_ALLOWED, editor_error("media_get_required", "媒体下载需要 GET 请求"))
                return
            with self.editor_server.settings_lock:
                if job.binding != (self.editor_server.binding_generation, self.editor_server.source_media_id):
                    manager.cancel(job.id)
                    raise ProjectBindingChangedError("工程或媒体绑定已变更，请重新打开工程后导出")
                manager.begin_download(job.id,
                    abort_download=lambda: self.connection.shutdown(socket.SHUT_RDWR))
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except MediaJobUnavailable as error:
            self.send_json(HTTPStatus.NOT_FOUND if len(parts) == 1 else HTTPStatus.CONFLICT,
                           exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        success = False
        try:
            success = self.send_video_attachment(job.output, download_name(job), job=job)
        finally:
            manager.finish_download(job, success=success)

    def export_gap_removed_video(self) -> None:
        """Rebuild the bound source media without accepting client paths."""
        try:
            request = self.read_json_request(max_bytes=8 * 1024 * 1024)
            self._check_request_token(request)
            intervals = normalize_gap_removed_intervals(request.get("intervals"))
            source_snapshot = self.editor_server.gap_removed_media_source_snapshot(request)
            keep_to_source_end = request.get('keepToSourceEnd', False)
            editor_duration_ms = request.get('editorDurationMs')
            if (not isinstance(keep_to_source_end, bool)
                    or (keep_to_source_end and editor_duration_ms is None)
                    or (editor_duration_ms is not None and (type(editor_duration_ms) is not int or editor_duration_ms <= 0))
                    or (source_snapshot.kind != 'audio' and (keep_to_source_end or editor_duration_ms is not None))):
                raise ValueError('Invalid audio end selection')
            source = source_snapshot.path
            if not self.editor_server.gap_removed_video_lock.acquire(blocking=False):
                raise GapRemovedVideoExportInProgressError("另一个媒体导出任务正在进行，请完成或停止后再试")
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, GapRemovedVideoExportError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except (GapRemovedVideoExportInProgressError, ProjectBindingChangedError) as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return

        try:
            tools = editor_ffmpeg_tools()
            if tools.ffmpeg is None or tools.ffprobe is None:
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, editor_error(
                    "rebuild_tools",
                    "媒体重组需要可用的 FFmpeg 和 FFprobe",
                    message_id="ui.media.reconstruction.requires.working.ffmpeg.and.ffprobe.tools",
                ))
                return
            with tempfile.TemporaryDirectory(prefix="maw-gap-removed-") as temp_dir:
                output_path = Path(temp_dir) / f"restructured{source_snapshot.output_extension}"
                try:
                    if source_snapshot.kind == "audio":
                        rebuild_gap_removed_audio(source, intervals, output_path,
                            ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe,
                            audio_track=source_snapshot.audio_track, keep_to_source_end=keep_to_source_end,
                            editor_duration_ms=editor_duration_ms)
                    else:
                        rebuild_gap_removed_video(source, intervals, output_path,
                            ffmpeg_path=tools.ffmpeg, ffprobe_path=tools.ffprobe)
                except VideoNoOutput as result:
                    self.send_json(HTTPStatus.OK, {"ok": True, "noOutput": True,
                        "stage": "no-output", "videoTimeline": result.timeline})
                    return
                except ValueError as error:
                    self.send_json(HTTPStatus.UNPROCESSABLE_ENTITY, gap_removed_export_error_payload(error))
                    return
                download_name = f"{source.stem}_gap-removed{source_snapshot.output_extension}"
                self.send_video_attachment(output_path, download_name)
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error(
                "rebuild_failed",
                "媒体重组失败，请检查临时目录是否可用后重试",
                message_id="ui.media.reconstruction.failed.check.that.the.temporary.folder.is",
                errorDetails=str(error)[-4000:],
            ))
        finally:
            self.editor_server.gap_removed_video_lock.release()

    def export_lottie(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            animation = request.get("animation")
            if not isinstance(animation, dict):
                raise ValueError("Lottie 请求格式不正确")
            if not self.editor_server.lottie_lock.acquire(blocking=False):
                raise LottieExportInProgressError("另一个动态字幕导出操作正在进行")
            try:
                lottie_bytes, lottie_name = export_lottie(self.editor_server.project, animation)
            finally:
                self.editor_server.lottie_lock.release()
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except LottieExportInProgressError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error("dynamic_export", "动态字幕导出失败：{0}", error))
            return
        ascii_name = ''.join(
            char if 32 <= ord(char) < 127 and char not in {'"', '\\', ';'} else '_'
            for char in lottie_name
        ) or "maw_dynamic-caption.lottie"
        disposition = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(lottie_name, safe='')}"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/zip+dotlottie")
        self.send_header("Content-Disposition", disposition)
        self.send_header("Content-Length", str(len(lottie_bytes)))
        self.end_headers()
        self.wfile.write(lottie_bytes)

    def export_ograf(self) -> None:
        try:
            request = self.read_json_request()
            self._check_request_token(request)
            graphic = request.get("graphic")
            if not isinstance(graphic, dict):
                raise ValueError("OGraf 请求格式不正确")
            if not self.editor_server.ograf_lock.acquire(blocking=False):
                raise OgrafExportInProgressError("另一个 OGraf 动态字幕导出操作正在进行")
            try:
                ograf_bytes, ograf_name = export_ograf(self.editor_server.project, graphic)
            finally:
                self.editor_server.ograf_lock.release()
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except OgrafExportInProgressError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error(
                "ograf_export",
                "OGraf 动态字幕导出失败：{0}",
                error,
            ))
            return
        ascii_name = ''.join(
            char if 32 <= ord(char) < 127 and char not in {'"', '\\', ';'} else '_'
            for char in ograf_name
        ) or "maw_dynamic-caption.ograf.zip"
        disposition = f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(ograf_name, safe='')}"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/zip")
        self.send_header("Content-Disposition", disposition)
        self.send_header("Content-Length", str(len(ograf_bytes)))
        self.end_headers()
        self.wfile.write(ograf_bytes)

    def discard_unsupported_request_body(self) -> bool:
        """Drain only a bounded body, without interpreting paths or writing data."""
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") is not None or len(lengths) > 1:
            return False
        try:
            length = int(lengths[0]) if lengths else 0
        except ValueError:
            return False
        if not 0 <= length <= 65536:
            return False
        if not length:
            return True
        previous_timeout = self.connection.gettimeout()
        deadline = time.monotonic() + 2.0
        remaining = length
        try:
            while remaining:
                budget = deadline - time.monotonic()
                if budget <= 0:
                    return False
                self.connection.settimeout(budget if previous_timeout is None else min(previous_timeout, budget))
                # read1 makes at most one underlying read, so a slow drip cannot
                # repeatedly reset a per-recv timeout inside BufferedReader.read.
                chunk = self.rfile.read1(min(remaining, 8192))
                if not chunk:
                    return False
                remaining -= len(chunk)
            return time.monotonic() <= deadline
        except OSError:
            return False
        finally:
            self.connection.settimeout(previous_timeout)

    def read_json_request(self, *, max_bytes: int = 64 * 1024 * 1024) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > max_bytes:
            if max_bytes % (1024 * 1024) == 0:
                limit = f"{max_bytes // (1024 * 1024)} MB"
            else:
                limit = f"{max_bytes // 1024} KB"
            raise ValueError(f"请求内容为空或超过 {limit}")
        request = json.loads(self.rfile.read(length).decode("utf-8"))
        if not isinstance(request, dict):
            raise ValueError("请求内容必须是对象")
        return request

    def read_ass_render_request(self) -> dict:
        # Existing clients can put the token in the JSON body. Verify the
        # header first before accepting a body beyond the old size limit.
        if int(self.headers.get("Content-Length", "0")) > MAX_UNVERIFIED_ASS_REQUEST_BYTES:
            self._check_request_token({"requestToken": self.headers.get("X-MAW-Request-Token")})
        return self.read_json_request(max_bytes=MAX_ASS_REQUEST_BYTES)

    def open_recent_project(self) -> None:
        try:
            request = self.read_json_request()
            project_path = request.get("path")
            if not isinstance(project_path, str) or not project_path:
                raise RecentProjectError("工程路径格式不正确")
            binding_result = {}
            project = self.editor_server.open_recent_project(project_path, binding=request, binding_result=binding_result, switch_intent=request)
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except FileNotFoundError as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error, missing=True))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, RecentProjectError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error("project_load", "加载工程失败：{0}", error))
            return
        self.send_json(HTTPStatus.OK, {
            "ok": True,
            "name": project.json_path.name if project.json_path else "",
            "mediaName": (project.source_media_path or project.media_path).name if project.media_path else "",
            **binding_result,
        })

    def protocol_link(self) -> None:
        server = self.editor_server
        inbox = server.protocol_inbox
        if inbox is None:
            self.send_json(HTTPStatus.NOT_FOUND, {"ok": False}, close_connection=True)
            return
        host = self.headers.get("Host")
        port = server.server_address[1]
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            hosts.update(("127.0.0.1", "localhost"))
        if (host not in hosts or self.headers.get_all("Host") != [host]
                or self.headers.get_all("Origin") != [f"http://{host}"]):
            self.send_json(HTTPStatus.FORBIDDEN, {"ok": False}, close_connection=True)
            return
        try:
            request = self.read_json_request(max_bytes=2048)
            self._check_request_token(request)
            action = request.get("action")
            allowed = {"action", "requestToken"}
            if action in ("dismiss", "seek", "open", "result", "local-seek", "local-dismiss"):
                allowed.add("requestId")
            if action in ("open", "seek", "local-seek", "local-dismiss"):
                allowed.update(("bindingGeneration", "sourceMediaId"))
            if action in ("open", "result", "local-seek", "local-dismiss"):
                allowed.update(("switchPageId", "switchGeneration"))
            if request.keys() != allowed or action not in ("peek", "dismiss", "seek", "open", "result", "local-seek", "local-dismiss"):
                raise ProtocolUriError("MAW 链接请求格式不正确。")
            if action == "peek":
                pending = inbox.peek()
                link = None
                if pending:
                    request_id, uri = pending
                    _, parameters = parse_protocol_uri(uri)
                    file = parameters.get("file")
                    link = {
                        "id": request_id,
                        "file": str(protocol_project_path(file)) if file else None,
                        "timeMs": int(parameters["time"]) if "time" in parameters else None,
                    }
                self.send_json(HTTPStatus.OK, {"ok": True, "link": link})
                return
            request_id = request["requestId"]
            if not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9]{32}", request_id):
                raise ProtocolUriError("MAW 链接请求标识无效。")
            if action in ("local-seek", "local-dismiss"):
                with server.settings_lock:
                    server._check_project_binding_locked(request)
                    server._check_project_switch_locked(request)
                    pending = inbox.peek()
                    if pending is None or pending[0] != request_id:
                        raise ProjectBindingChangedError("MAW 链接已处理或过期，请重新点击链接。")
                    _, parameters = parse_protocol_uri(pending[1])
                    if "file" in parameters or "time" not in parameters:
                        raise ProtocolUriError("MAW 链接操作与请求不匹配。")
                    if inbox.consume(request_id) is None:
                        raise ProjectBindingChangedError("MAW 链接已处理或过期，请重新点击链接。")
                self.send_json(HTTPStatus.OK, {"ok": True, "timeMs": int(parameters["time"])})
                return
            if action == "result":
                with server.settings_lock:
                    server._check_project_switch_locked(request)
                    # Fence a lost request which may still be preparing the project.
                    next_generation = request["switchGeneration"] + 1
                    server.project_switch_generations[request["switchPageId"]] = next_generation
                    receipt = server.protocol_open_result
                    binding = {"bindingGeneration": server.binding_generation, "sourceMediaId": server.source_media_id}
                    result = {"ok": True, "applied": False, "switchGeneration": next_generation, **binding}
                    if receipt and receipt[0] == request_id and receipt[1]["sourceMediaId"] == server.source_media_id:
                        result.update({"applied": True, **receipt[1]})
                self.send_json(HTTPStatus.OK, result)
                return
            if action in ("open", "seek"):
                with server.settings_lock:
                    server._check_project_binding_locked(request)
                    if action == "open":
                        server._check_project_switch_locked(request)
                    uri = inbox.consume(request_id)
            else:
                uri = inbox.consume(request_id)
            if uri is None:
                raise ProjectBindingChangedError("MAW 链接已处理或过期，请重新点击链接。")
            if action == "dismiss":
                self.send_json(HTTPStatus.OK, {"ok": True})
                return
            _, parameters = parse_protocol_uri(uri)
            file = parameters.get("file")
            time_ms = int(parameters["time"]) if "time" in parameters else None
            binding_result = {}
            if action == "open" and file:
                candidate = Path(str(protocol_project_path(file))).resolve(strict=True)
                if candidate.suffix.lower() != ".mosp" or not candidate.is_file():
                    raise ProtocolUriError("链接目标不是可打开的 .mosp 工程。")
                server._switch_to_project(candidate, request, binding_result, request, protocol_link=(request_id, time_ms))
            elif action != "seek" or file or time_ms is None:
                raise ProtocolUriError("MAW 链接操作与请求不匹配。")
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            raise
        except PermissionError:
            self.send_json(HTTPStatus.FORBIDDEN, editor_error(
                "link_denied",
                "链接请求未获授权或工程无法读取。",
                message_id="ui.the.link.request.is.unauthorized.or.the.project.cannot.be",
            ))
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
        except ProtocolUriError as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
        except (ValueError, OSError, RuntimeError):
            self.send_json(HTTPStatus.BAD_REQUEST, editor_error(
                "link_invalid",
                "无法打开链接中的 .mosp 工程，请检查文件是否有效、可读取。",
                message_id="ui.unable.to.open.the.linked.mosp.project.check.that.it",
            ))
        else:
            self.send_json(HTTPStatus.OK, {"ok": True, "timeMs": time_ms, **binding_result})

    def attach_project(self) -> None:
        request = None
        try:
            request = self.read_json_request()
            file_name = request.get("fileName")
            if not isinstance(file_name, str) or not file_name:
                raise AttachProjectError("工程文件名格式不正确")
            project_data = request.get("project")
            native_open = "dropTicket" in request and "project" not in request
            if not native_open and not isinstance(project_data, dict):
                raise AttachProjectError("工程内容必须是对象")
            binding_result = {}
            project = self.editor_server.attach_project(file_name, project_data, binding=request, binding_result=binding_result, switch_intent=request)
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except AttachProjectError as error:
            proof = {}
            try:
                self._check_request_token(request or {})
                with self.editor_server.settings_lock:
                    self.editor_server._check_project_switch_locked(request)
                    self.editor_server._check_project_binding_locked(request)
                    proof = {"notApplied": True, **self.editor_server._project_binding_payload_locked()}
            except (PermissionError, ProjectBindingChangedError):
                pass
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error, **proof))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, FileNotFoundError, ValueError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except OSError as error:
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, editor_error("project_takeover", "接管工程失败：{0}", error))
            return
        self.send_json(HTTPStatus.OK, {
            "ok": True,
            "name": project.json_path.name if project.json_path else "",
            "mediaName": (project.source_media_path or project.media_path).name if project.media_path else "",
            **binding_result,
        })

    def new_features_request(self, *, write: bool = False, include_body: bool = True) -> None:
        try:
            if write:
                request = self.read_json_request(max_bytes=4096)
                self._check_request_token(request)
                result = new_features.update_preferences("editor", request.get("patch"))
            else:
                result = new_features.read_preferences("editor")
        except PermissionError:
            # Token errors and unreadable stores must both fail closed.
            self.send_json(HTTPStatus.FORBIDDEN, {"ok": False}, include_body=include_body, close_connection=write)
        except new_features.STORAGE_ERRORS:
            self.send_json(HTTPStatus.BAD_REQUEST, {"ok": False}, include_body=include_body, close_connection=write)
        else:
            self.send_json(HTTPStatus.OK, result, include_body=include_body)

    def update_settings(self) -> None:
        try:
            request = self.read_json_request()
            applied = self._apply_settings_request(request)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        if not applied:
            self.send_json(HTTPStatus.BAD_REQUEST, editor_error("settings_missing", "缺少可更新的设置"))
            return
        settings = self.editor_server.settings
        self.send_json(HTTPStatus.OK, {
            "ok": True,
            "autoOpenLastProject": settings.auto_open_last_project,
            "savedWorkspaces": settings.saved_workspaces,
            "presetWorkspaces": settings.preset_workspaces,
            "activeWorkspaceName": settings.active_workspace_name,
            "onboardingStatus": settings.onboarding_status,
        })

    def update_ai_settings(self) -> None:
        """读写与 Launcher 共享的编辑器 LLM 设置；api_key 只存不回。"""
        from maw.editor_ai import write_settings

        try:
            request = self.read_json_request(max_bytes=65536)
            self._check_request_token(request)
            payload = write_settings(DEFAULT_ENV_PATH, request)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, payload)

    def ai_library(self) -> None:
        from maw.editor_assistant import library_request

        try:
            # The shared hotword list accepts 20,000 characters, including
            # multibyte UTF-8 and JSON escapes. Each action validates its own fields.
            request = self.read_json_request(max_bytes=128 * 1024)
            self._check_request_token(request)
            action, payload = request.get("action"), request.get("payload", {})
            if not isinstance(action, str) or not isinstance(payload, dict):
                raise ValueError
            result = library_request(default_app_data_root(), action, payload)
        except PermissionError:
            self.send_json(HTTPStatus.FORBIDDEN, editor_error("workflow_denied", "访问 AI 工作流被拒绝。"))
            return
        except (OSError, ValueError, UnicodeError):
            self.send_json(HTTPStatus.BAD_REQUEST, editor_error("workflow_invalid", "请检查工作流名称、内容和本机存储。"))
            return
        self.send_json(HTTPStatus.OK, result)

    def _inject_timecode_media(self, payload: dict, kind: str) -> None:
        """时间码对齐任务的媒体/FFmpeg 路径由服务端从当前工程绑定解析。

        前端只回传 bindingGeneration/sourceMediaId 做提交时一致性校验；客户端
        提供的任何路径字段都会被覆盖，避免该任务变成任意文件路径入口。
        """
        if kind not in {"ai-timecode-items", "asr-range"}:
            return
        server = self.editor_server
        with server.settings_lock:
            binding = (server.binding_generation, server.source_media_id)
            if (type(payload.get("bindingGeneration")) is not int
                    or (payload.get("bindingGeneration"), payload.get("sourceMediaId")) != binding):
                raise ProjectBindingChangedError("工程或媒体绑定已变更，请重新执行" + ("选区转写" if kind == "asr-range" else "时间码对齐"))
            server.project.require_current_media()
            media = server.project.source_media_path or server.project.media_path
            track = server.project.audio_track
            payload["audioTrack"] = track
            if kind == "asr-range":
                def check_binding():
                    with server.settings_lock:
                        if (binding != (server.binding_generation, server.source_media_id)
                                or (server.project.source_media_path or server.project.media_path) != media
                                or server.project.audio_track != track):
                            raise ProjectBindingChangedError("工程、媒体或音轨已变更，请重新选择转写范围。")
                        server.project.require_current_media()

                payload["checkBinding"] = check_binding
        if media is None:
            raise ValueError("当前工程没有可用于选区转写的媒体" if kind == "asr-range" else "当前工程没有可用于时间码对齐的媒体")
        tools = editor_ffmpeg_tools()
        payload["mediaPath"] = str(media)
        payload["ffmpegPath"] = str(tools.ffmpeg) if tools.ffmpeg else ""

    def start_ai_task(self) -> None:
        """提交一个 AI 后台任务；立即返回 queued 快照供进度轮询。"""
        from maw.editor_ai import AiTaskError

        try:
            request = self.read_json_request(max_bytes=2 * 1024 * 1024)
            self._check_request_token(request)
            kind = request.get("kind")
            if not isinstance(kind, str) or not kind.strip():
                raise ValueError("缺少 AI 任务类型")
            payload = request.get("payload")
            if payload is not None and not isinstance(payload, dict):
                raise ValueError("AI 任务负载必须是对象")
            payload = dict(payload or {})
            self._inject_timecode_media(payload, kind.strip())
            snapshot = self.editor_server.ai_tasks.submit(kind.strip(), payload)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except ProjectBindingChangedError as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except AiTaskError as error:
            self.send_json(HTTPStatus.BAD_REQUEST, error.response)
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        # 成功也走 ok 包络：前端 begin() 以 body.ok + body.task 识别提交结果，
        # 与轮询接口的 {ok, tasks} 保持同一契约。
        self.send_json(HTTPStatus.OK, {"ok": True, "task": snapshot})

    def cancel_ai_task(self) -> None:
        try:
            request = self.read_json_request(max_bytes=65536)
            self._check_request_token(request)
            task_id = request.get("id")
            if not isinstance(task_id, str) or not task_id:
                raise ValueError("缺少任务 ID")
            cancelled = self.editor_server.ai_tasks.cancel(task_id)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, {"ok": cancelled})

    def list_ai_models(self) -> None:
        """拉取当前供应商的模型列表；网络失败按 400 返回可读错误。"""
        from maw.editor_ai import list_models
        from maw.postprocess_llm import LlmClientError

        try:
            request = self.read_json_request(max_bytes=65536)
            self._check_request_token(request)
            provider_id = request.get("providerId")
            if provider_id is not None and not isinstance(provider_id, str):
                raise ValueError("providerId 必须是字符串")
            efforts: dict[str, list[str]] = {}
            models = list_models(DEFAULT_ENV_PATH, provider_id or None, reasoning_efforts=efforts)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except LlmClientError as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, {"ok": True, "models": models, "reasoningEfforts": efforts})

    def update_ass_styles(self) -> None:
        """Persist the shared user-level style library used by Editor and Launcher."""
        try:
            request = self.read_json_request(max_bytes=MAX_ASS_STYLE_LIBRARY_BYTES)
            # 共享样式库会覆盖用户级配置；与其它状态变更接口一样要求页面请求令牌，
            # 防止任意网页用 CORS-safelisted POST 直接改写本机 ass-styles.json。
            self._check_request_token(request)
            library = save_ass_style_state(request, request.get("_revision"), backup=request.get("_backup") is True)
        except AssStyleConflict as error:
            self.send_json(HTTPStatus.CONFLICT, exception_payload(error))
            return
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, library)

    def update_text_processing_presets(self) -> None:
        try:
            request = self.read_json_request(max_bytes=1024 * 1024 + 8192)
            self._check_request_token(request)
            library = save_text_presets(request)
        except ProcessingConflict as error:
            self.send_json(HTTPStatus.CONFLICT, {"current": error.current})
            return
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error))
            return
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        self.send_json(HTTPStatus.OK, library)

    def render_ass_frame(self) -> None:
        """Render the current project's media at one timestamp with libass.

        接收编辑器导出的完整 ASS 文本与播放头毫秒，返回烧录后的单帧 PNG
        （base64）。只渲染服务器当前绑定的媒体；页面令牌与其它状态接口一致。
        """
        try:
            request = self.read_ass_render_request()
            self._check_request_token(request)
            ass_text = request.get("ass")
            if not isinstance(ass_text, str) or not ass_text.strip():
                raise ValueError("缺少 ASS 字幕内容")
            if len(ass_text.encode("utf-8")) > MAX_ASS_TEXT_BYTES:
                raise ValueError(f"ASS 字幕内容超过 {MAX_ASS_TEXT_BYTES // (1024 * 1024)} MB")
            time_ms = request.get("timeMs")
            if (isinstance(time_ms, bool) or not isinstance(time_ms, int)
                    or not 0 <= time_ms <= 9_007_199_254_740_991):
                raise ValueError("时间格式不正确")
            media_path = self.editor_server.project.media_path
            green_screen = request.get("greenScreen", False)
            if type(green_screen) is not bool:
                raise ValueError("绿幕预览选项必须是布尔值")
            green_screen = (green_screen or media_path is None or not media_path.is_file()
                            or media_path.suffix.lower() not in VIDEO_EXTENSIONS)
            if green_screen:
                media_path = None
            ffmpeg = editor_ffmpeg_binary()
            if ffmpeg is None:
                raise AssFrameError("未找到 FFmpeg，无法渲染实际画面；请安装 FFmpeg 或配置 FFMPEG_PATH。",
                                    code="ASS_FRAME_FFMPEG_MISSING")
            if not self.editor_server.ensure_libass_supported(ffmpeg):
                raise AssFrameError(
                    "当前 FFmpeg 未编译 libass（ass 滤镜），无法渲染实际画面；"
                    "请安装完整版 FFmpeg（如 macOS 的 ffmpeg-full）或将 FFMPEG_PATH 指向带 libass 的构建。",
                    code="ASS_FRAME_LIBASS_UNAVAILABLE",
                )
            png_bytes, warnings = render_ass_frame_png(media_path, ass_text, time_ms, ffmpeg)
        except PermissionError as error:
            self.send_json(HTTPStatus.FORBIDDEN, exception_payload(error), close_connection=True)
            return
        except (UnicodeDecodeError, json.JSONDecodeError, AssFrameError, ValueError, OSError) as error:
            self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error, code=getattr(error, "code", "")))
            return
        self.send_json(HTTPStatus.OK, {
            "ok": True,
            "image": base64.b64encode(png_bytes).decode("ascii"),
            "timeMs": time_ms,
            "warnings": warnings,
            "greenScreen": green_screen,
        })

    def _apply_settings_request(self, request: dict[str, object]) -> bool:
        """Apply at most one settings action; returns False when nothing was requested."""
        if "webviewPreferences" in request:
            self._check_request_token(request)
            self.editor_server.set_webview_preferences(request["webviewPreferences"])
            return True
        if "aiPreferences" in request:
            self._check_request_token(request)
            self.editor_server.set_ai_preferences(request["aiPreferences"])
            return True
        enabled = request.get("autoOpenLastProject")
        if enabled is not None:
            if not isinstance(enabled, bool):
                raise ValueError("autoOpenLastProject 必须是布尔值")
            self.editor_server.set_auto_open_last_project(enabled)
            return True
        save_workspace = request.get("saveWorkspace")
        if save_workspace is not None:
            if not isinstance(save_workspace, dict):
                raise ValueError("saveWorkspace 必须是对象")
            name = save_workspace.get("name")
            workspace = save_workspace.get("workspace")
            if not isinstance(name, str) or not (1 <= len(name.strip()) <= 60) or not isinstance(workspace, dict):
                raise ValueError("工作区名称或内容不正确")
            if len(json.dumps(workspace, ensure_ascii=False)) > 256 * 1024:
                raise ValueError("工作区不能超过 256 KB")
            self.editor_server.save_workspace(name.strip(), workspace, overwrite=save_workspace.get("overwrite") is True)
            return True
        save_preset = request.get("savePresetWorkspace")
        if save_preset is not None:
            if not isinstance(save_preset, dict):
                raise ValueError("savePresetWorkspace 必须是对象")
            preset = save_preset.get("preset")
            workspace = save_preset.get("workspace")
            if not isinstance(preset, str) or not isinstance(workspace, dict):
                raise ValueError("内置工作区名称或内容不正确")
            if len(json.dumps(workspace, ensure_ascii=False)) > 256 * 1024:
                raise ValueError("工作区不能超过 256 KB")
            self.editor_server.save_preset_workspace(preset, workspace)
            return True
        delete_workspace_name = request.get("deleteWorkspaceName")
        if delete_workspace_name is not None:
            if not isinstance(delete_workspace_name, str):
                raise ValueError("deleteWorkspaceName 必须是字符串")
            self.editor_server.delete_workspace(delete_workspace_name)
            return True
        reset_preset = request.get("resetPresetWorkspace")
        if reset_preset is not None:
            if not isinstance(reset_preset, str):
                raise ValueError("resetPresetWorkspace 必须是字符串")
            self.editor_server.reset_preset_workspace(reset_preset)
            return True
        active_workspace_name = request.get("activeWorkspaceName")
        if active_workspace_name is not None:
            if not isinstance(active_workspace_name, str):
                raise ValueError("activeWorkspaceName 必须是字符串")
            self.editor_server.set_active_workspace(active_workspace_name)
            return True
        onboarding_status = request.get("onboardingStatus")
        if onboarding_status is not None:
            if not isinstance(onboarding_status, str):
                raise ValueError("onboardingStatus 必须是字符串")
            self.editor_server.set_onboarding_status(onboarding_status)
            return True
        update_navigation = request.get("updateWorkspaceNavigation")
        if update_navigation is not None:
            if not isinstance(update_navigation, dict):
                raise ValueError("updateWorkspaceNavigation 必须是对象")
            name = update_navigation.get("name")
            preset = update_navigation.get("preset")
            navigation = update_navigation.get("navigation")
            if name is not None and (not isinstance(name, str) or not name.strip()):
                raise ValueError("工作区名称格式不正确")
            if preset is not None and not isinstance(preset, str):
                raise ValueError("内置工作区名称格式不正确")
            if not isinstance(navigation, dict) or not navigation:
                raise ValueError("导航状态必须是非空对象")
            allowed = {"cueListScrollTop", "waveformTopEdgeMs"}
            if set(navigation) - allowed:
                raise ValueError("导航状态包含未知字段")
            for key, value in navigation.items():
                if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                    raise ValueError(f"{key} 必须是有限数字")
                if value < 0 or (isinstance(value, float) and not value.is_integer()):
                    raise ValueError(f"{key} 必须是非负整数")
                if isinstance(value, float):
                    navigation[key] = int(value)
            self.editor_server.update_workspace_navigation(
                name=name.strip() if isinstance(name, str) else None,
                preset=preset,
                navigation=navigation,
            )
            return True
        return False

    def handle_request(self, *, include_body: bool) -> None:
        url = urlsplit(self.path)
        path = url.path
        if (path == PREVIEW_AUDIO_URL or path.startswith(PREVIEW_AUDIO_URL + "/")
                or (path == "/media" and {"previewAudio", "bindingGeneration", "sourceMediaId"}
                    .intersection(parse_qs(url.query, keep_blank_values=True)))):
            self.preview_audio_request(path, include_body=include_body)
            return
        if path == "/api/new-features":
            self.new_features_request(include_body=include_body)
            return
        if path.startswith("/api/exports/fcp7-png/jobs/"):
            handle_fcp7_png(self, path, include_body=include_body, tools_factory=editor_ffmpeg_tools)
            return
        if path == "/api/thumbnails" or path.startswith("/api/thumbnails/asset/"):
            self.thumbnail_request(path, include_body=include_body)
            return
        if path.startswith("/api/exports/gap-removed-video/jobs/"):
            self.gap_removed_video_job_request(path, include_body=include_body)
            return
        if path == BURN_JOBS + "/host-proof":
            native_host_proof(self, include_body=include_body)
            return
        if path.startswith(BURN_JOBS + "/"):
            self.burn_video_job_request(path, include_body=include_body)
            return
        if path == "/api/prproj-capability":
            self.send_json(HTTPStatus.OK, PRPROJ_CAPABILITY)
            return
        if path == "/api/startup-status":
            self.send_json(HTTPStatus.OK, self.editor_server.startup_status_payload())
            return
        if path == "/api/waveform":
            self.send_json(HTTPStatus.OK, self.editor_server.reapeaks_status_payload())
            return
        if path == "/api/ass-styles-backup":
            try:
                self.send_json(HTTPStatus.OK, read_ass_style_backup())
            except (OSError, ValueError, UnicodeError) as error:
                self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        if path == "/api/ass-styles":
            try:
                self.send_json(HTTPStatus.OK, read_ass_style_state())
            except (OSError, ValueError, UnicodeError) as error:
                self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        if path == "/api/ai/asr-models":
            from maw.editor_speech import recognition_models

            self.send_json(HTTPStatus.OK, {"ok": True, "models": recognition_models(DEFAULT_ENV_PATH)})
            return
        if path == "/api/ai/settings":
            from maw.editor_ai import read_settings

            self.send_json(HTTPStatus.OK, read_settings(DEFAULT_ENV_PATH))
            return
        if path == "/api/ai/usage":
            import sqlite3
            from maw.editor_ai_usage import read_usage

            try:
                calls = read_usage(default_app_data_root() / "editor-ai-usage.sqlite3")
                self.send_json(HTTPStatus.OK, {"ok": True, "calls": calls})
            except (sqlite3.Error, OSError):
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False})
            return
        if path == "/api/ai/tasks":
            self.send_json(HTTPStatus.OK, self.editor_server.ai_tasks.snapshot())
            return
        if path == "/api/text-processing-presets":
            try:
                self.send_json(HTTPStatus.OK, load_text_presets())
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError, OSError) as error:
                self.send_json(HTTPStatus.BAD_REQUEST, exception_payload(error))
            return
        if path == "/api/ass-font-coverage":
            self.send_json(HTTPStatus.OK, font_coverage_payload() or {
                "schema": "moy.asr.font_coverage.v1", "faces": [], "cmaps": [],
                "fallbacks": [], "complete": False,
            })
            return
        if path == "/api/ass-font-aliases":
            self.send_json(HTTPStatus.OK, font_alias_payload())
            return
        if path == "/":
            # 启动页含请求令牌及本机工程/媒体路径，不能因任意 Host 头回显。
            port = self.editor_server.server_address[1]
            hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
            if port == 80:
                hosts.update(("127.0.0.1", "localhost"))
            host = self.headers.get_all("Host", [])
            if len(host) != 1 or host[0].lower() not in hosts:
                self.send_json(
                    HTTPStatus.FORBIDDEN,
                    {"ok": False, "error": "invalid editor host"},
                    include_body=include_body,
                )
                return
            with self.editor_server.settings_lock:
                settings_path = self.editor_server.settings_path
                if settings_path and settings_path.is_file():
                    self.editor_server.settings = read_server_settings(settings_path)
                project = self.editor_server.project
                settings = self.editor_server.settings
                project_binding = self.editor_server._project_binding_payload_locked()
                sticker_revision = self.editor_server.sticker_revision
            page = build_server_page(
                project,
                settings,
                self.editor_server.request_token,
                self.editor_server.startup_status_payload(),
                defer_reapeaks=self.editor_server.defer_reapeaks,
                project_binding=project_binding,
                agent_bridge=self.editor_server.agent_bridge.enabled,
                sticker_revision=sticker_revision,
                webview=parse_qs(url.query).get("maw-webview") == ["1"],
                native_burn=self.editor_server.native_burn is not None,
                sample_session=bool(project.json_path is not None and self.editor_server.sample_path is not None
                                    and project.json_path.resolve() == self.editor_server.sample_path),
                sample_export_media=self.editor_server.sample_export_media,
                protocol_links=self.editor_server.protocol_inbox is not None,
            )
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(page)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            if include_body:
                self.wfile.write(page)
            return
        if path == "/media":
            project = self.editor_server.project
            try:
                project.require_current_media()
            except ProjectBindingChangedError as error:
                self.send_localized_error(HTTPStatus.CONFLICT, str(error))
                return
            media_path = project.media_path
            if media_path:
                self.send_file(media_path, include_body)
            else:
                self.send_localized_error(HTTPStatus.NOT_FOUND, "没有预加载媒体")
            return
        if path.startswith("/sfx/"):
            sfx_path = self.ninja_sfx_path(path[len("/sfx/"):])
            if sfx_path:
                self.send_file(sfx_path, include_body)
            else:
                self.send_localized_error(HTTPStatus.NOT_FOUND, "刀光音效不存在")
            return
        if path.startswith("/assets/"):
            asset_path = self.editor_asset_path(path[len("/assets/"):])
            if asset_path:
                self.send_file(asset_path, include_body)
            else:
                self.send_localized_error(HTTPStatus.NOT_FOUND, "资源不存在")
            return
        if path.startswith("/stickers/"):
            query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
            try:
                with self.editor_server.settings_lock:
                    if "stickerRevision" in query:
                        values = query["stickerRevision"]
                        if len(values) != 1:
                            raise StickerRevisionChangedError("sticker_revision_changed")
                        check_sticker_revision({"stickerRevision": values[0]}, self.editor_server.sticker_revision)
                    sticker_path = self.sticker_path(path[len("/stickers/"):])
            except StickerRevisionChangedError as error:
                self.send_json(HTTPStatus.CONFLICT, exception_payload(error), include_body=include_body)
                return
            if sticker_path:
                self.send_file(sticker_path, include_body)
            else:
                self.send_localized_error(HTTPStatus.NOT_FOUND, "表情包不存在")
            return
        if path == "/favicon.ico":
            self.send_response(HTTPStatus.NO_CONTENT)
            self.end_headers()
            return
        self.send_localized_error(HTTPStatus.NOT_FOUND, "未知资源")

    def send_json(self, status: HTTPStatus, payload: dict, *, include_body: bool = True,
                  close_connection: bool = False) -> None:
        # Unclassified exceptions keep their original diagnostic. Leave empty denials alone.
        if status >= 400 and isinstance(payload, dict) and isinstance(payload.get("error"), str):
            payload = {"ok": False, "code": f"http_{int(status)}", **payload}
            if not payload.get("messageId") and not getattr(self, "path", "").startswith(AGENT_BRIDGE_PREFIX):
                fallback = {
                    400: "invalid", 403: "denied", 404: "missing", 408: "timeout", 409: "changed",
                    413: "large", 503: "service", 504: "timeout", 507: "space",
                }.get(status, "unexpected")
                payload.update(messageId=f"system.{fallback}", args=[])
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        if close_connection:
            self.close_connection = True
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        if include_body:
            self.wfile.write(body)

    def send_video_attachment(self, path: Path, filename: str, *, job: MediaJob | None = None) -> bool:
        """Stream verified temporary media and keep it alive until the response ends."""
        mime = GAP_REMOVED_MEDIA_MIMES.get(path.suffix.lower(), "application/octet-stream")
        ascii_name = "".join(
            char if 32 <= ord(char) < 127 and char not in {'"', "\\", ";"} else "_"
            for char in filename
        ) or "gap-removed-media"
        disposition = f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quote(filename, safe="")} '
        previous_timeout = self.connection.gettimeout()
        if job:
            # 取消主路径是 abort_download 立即 shutdown socket，「停止」的响应速度
            # 不受此超时影响；它只是客户端异常消失时的兜底，容忍慢速磁盘/杀软
            # 造成的短暂写停顿，避免浏览器写盘慢时被服务端主动断流。
            self.connection.settimeout(MEDIA_JOB_DOWNLOAD_WRITE_TIMEOUT_S)
        try:
            # Keep the source-adjacent job directory pinned while opening and
            # streaming; stat the same descriptor we send, never a later path.
            with (job.hold_directory() if job else nullcontext()):
                if job:
                    job.check_cancelled()
                with path.open("rb") as source:
                    size = os.fstat(source.fileno()).st_size
                    if size <= 0:
                        raise OSError("重组媒体文件为空")
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", mime)
                    self.send_header("Content-Disposition", disposition.rstrip())
                    self.send_header("Content-Length", str(size))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    while chunk := source.read(128 * 1024):
                        if job:
                            job.check_cancelled()
                        self.wfile.write(chunk)
            return True
        except (OSError, ValueError, MediaJobUnavailable, MediaJobCancelled):
            self.close_connection = True
            return False
        finally:
            if job:
                self.connection.settimeout(previous_timeout)

    def sticker_path(self, relative_url: str) -> Path | None:
        root = self.editor_server.project.sticker_root
        if not root:
            return None
        candidate = (root / unquote(relative_url)).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            return None
        return candidate if candidate.is_file() else None

    def ninja_sfx_path(self, relative_url: str) -> Path | None:
        """Resolve one bundled slash sound without exposing arbitrary project files."""
        root = NINJA_SFX_ROOT.resolve()
        candidate = (root / unquote(relative_url)).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            return None
        if candidate.name not in NINJA_SFX_NAMES:
            return None
        return candidate if candidate.is_file() else None

    def editor_asset_path(self, relative_url: str) -> Path | None:
        """Resolve one whitelisted UI asset without exposing arbitrary files."""
        root = EDITOR_ASSET_ROOT.resolve()
        candidate = (root / unquote(relative_url)).resolve()
        try:
            candidate.relative_to(root)
        except ValueError:
            return None
        if candidate.name not in EDITOR_ASSET_NAMES:
            return None
        return candidate if candidate.is_file() else None

    def send_file(self, path: Path, include_body: bool, *, imported: bool = False, private: bool = False) -> None:
        try:
            size = path.stat().st_size
            selected_range = parse_byte_range(self.headers.get("Range"), size)
        except FileNotFoundError:
            self.send_localized_error(HTTPStatus.NOT_FOUND, "文件不存在")
            return
        except ValueError:
            self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            self.send_header("Content-Range", f"bytes */{path.stat().st_size}")
            self.end_headers()
            return

        start, end = selected_range if selected_range else (0, size - 1)
        length = end - start + 1
        self.send_response(HTTPStatus.PARTIAL_CONTENT if selected_range else HTTPStatus.OK)
        # Windows MIME tables can identify M4A files as LATM instead of MP4 audio.
        content_type = "audio/mp4" if path.suffix.lower() == ".m4a" else mimetypes.guess_type(path.name)[0]
        self.send_header("Content-Type", content_type or "application/octet-stream")
        if imported:
            self.send_header("X-MAW-Import-Name", quote(path.name))
            self.send_header("X-MAW-Import-Path", quote(str(path)))
        self.send_header("Accept-Ranges", "bytes")
        if private:
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(length))
        if selected_range:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if not include_body:
            return
        with path.open("rb") as media_file:
            media_file.seek(start)
            remaining = length
            try:
                while remaining:
                    chunk = media_file.read(min(128 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
                # Browser media elements commonly cancel an old Range request while seeking.
                return

    # 轮询端点按心跳频率命中（startup-status 由前端就绪/自动保存轮询、
    # thumbnails/demand 由画面带按需取帧轮询），200 响应刷屏无信息量；
    # 命中路径且状态码恰为 200 时跳过打印，非 200 响应与其他端点日志
    # 保持原样（含 send_error 经 log_error 进来的其他格式，解析不出
    # request 日志形态就不静默）。
    _QUIET_HTTP_LOG_PATHS = ("/api/startup-status", "/api/thumbnails/demand", "/api/project/protocol-link")

    def _is_quiet_poll_response(self, message: str) -> bool:
        if urlsplit(getattr(self, "path", "") or "").path not in self._QUIET_HTTP_LOG_PATHS:
            return False
        # log_request 的消息格式是 '"<requestline>" <code> <size>'：requestline
        # 自身含空格，状态码只能从右侧取第二段；解析不出该形态就不静默。
        parts = message.rsplit(" ", 2)
        if len(parts) != 3:
            return False
        return parts[1] == "200"

    def log_message(self, format: str, *args: object) -> None:
        if getattr(self, "path", "").startswith(AGENT_BRIDGE_PREFIX):
            return
        message = format % args
        path = urlsplit(getattr(self, "path", "") or "")
        if path.path.startswith(PREVIEW_AUDIO_URL + "/") or (
                path.path == "/media" and path.query):
            # The opaque URL is a read capability for a media element, not a
            # token to be copied into local logs for every Range request.
            message = message.replace(self.path, "/[preview-audio]")
        if self._is_quiet_poll_response(message):
            return
        print(f"[http] {self.address_string()} - {message}")


def _windows_port_is_free(host: str, port: int) -> bool:
    """Probe with an exclusive bind because Windows permits duplicate SO_REUSEADDR binds."""
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        probe.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        probe.close()


def open_editor_server(
    host: str,
    requested_port: int | None,
    project: ServerProject,
    *,
    settings: ServerSettings | None = None,
    settings_path: Path | None = None,
    stickers_dir: str | None = None,
    no_waveform: bool = False,
    defer_reapeaks: bool = True,
    peaks_per_second: int = edit.DEFAULT_PEAKS_PER_SECOND,
    project_loader: ProjectLoader | None = None,
    sample_path: Path | None = None,
    sample_export_media: str | None = None,
) -> tuple[EditorServer, bool]:
    """Bind the editor server and report whether the port had to be advanced.

    省略 --port 时从 DEFAULT_EDITOR_PORT 起，用 _port_is_free 逐个跳过被占用端口，
    直到找到空闲端口或耗尽 EDITOR_PORT_ATTEMPTS。显式 --port 保持“必须监听该端口”：
    探测发现被占用立即抛 OSError，--port 0 仍由系统任选。
    """
    base_port = DEFAULT_EDITOR_PORT if requested_port is None else requested_port
    attempts = EDITOR_PORT_ATTEMPTS if requested_port is None else 1
    scan = requested_port is None
    last_error: OSError | None = None
    for offset in range(attempts):
        port = base_port + offset
        # POSIX lets the server bind with SO_REUSEADDR after the old listener
        # closes, even while accepted connections remain in TIME_WAIT.
        if os.name == "nt" and port != 0 and not _windows_port_is_free(host, port):
            last_error = OSError(f"端口 {host}:{port} 已被其他程序占用")
            if not scan:
                break
            continue
        try:
            return (
                EditorServer(
                    (host, port),
                    project,
                    settings=settings,
                    settings_path=settings_path,
                    stickers_dir=stickers_dir,
                    no_waveform=no_waveform,
                    defer_reapeaks=defer_reapeaks,
                    peaks_per_second=peaks_per_second,
                    project_loader=project_loader,
                    sample_path=sample_path,
                    sample_export_media=sample_export_media,
                ),
                offset > 0,
            )
        except OSError as error:
            last_error = error
            if not scan:
                break
            continue
    assert last_error is not None
    raise last_error


def main(*, protocol_uri: str | None = None, protocol_launch_lock: BinaryIO | None = None,
         window_runner: Callable[[EditorServer, str], None] | None = None) -> int:
    from maw.editor_webview import EditorAlreadyOpenError

    try:
        return _serve(protocol_uri, protocol_launch_lock, window_runner)
    except EditorAlreadyOpenError as error:
        print(str(error), file=sys.stderr)
        return 1


def _serve(protocol_uri: str | None, protocol_launch_lock: BinaryIO | None,
           window_runner: Callable[[EditorServer, str], None] | None) -> int:
    configure_utf8_stdio()
    native_host = BurnHostClient.from_environment(os.environ)
    parser = argparse.ArgumentParser(
        description="启动 MAWE localhost 编辑器（与自包含 HTML 共用 web/ 源码，支持媒体 Range seek）",
    )
    parser.add_argument("json_path", nargs="?", help="字幕工程 JSON；省略时默认尝试恢复上次打开的工程")
    parser.add_argument("-m", "--media", help="媒体文件路径（默认按 JSON.media / 同目录探测）")
    parser.add_argument("--remember-media", action="store_true", help="加载成功后将 -m 媒体关联写回工程（保留备份）")
    parser.add_argument("-s", "--stickers", help="表情包目录（默认读取 .env 的 STICKER_DIR）")
    parser.add_argument("--blank", action="store_true", help="启动空白编辑器，之后在页面中选择 JSON 与媒体")
    parser.add_argument(
        "-p", "--port", type=int, default=None,
        help=f"监听端口（省略时从 {DEFAULT_EDITOR_PORT} 起自动跳过被占用端口；显式指定则必须可用，0=系统选择）",
    )
    parser.add_argument("--no-open", action="store_true", help="只启动服务，不打开 MAWE 桌面窗口")
    parser.add_argument("--no-waveform", action="store_true", help="跳过 ffmpeg 波形预计算")
    parser.add_argument("--from-launcher", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--sample-session", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--sample-export-media", help=argparse.SUPPRESS)
    parser.add_argument(
        "--waveform-peaks-per-second", type=int, default=edit.DEFAULT_PEAKS_PER_SECOND,
        help=f"波形峰值密度（默认: {edit.DEFAULT_PEAKS_PER_SECOND}/秒）",
    )
    from maw.ui_locale import UI_LOCALES
    parser.add_argument("--lang", choices=UI_LOCALES, default="zh")
    if window_runner is not None:
        parser.set_defaults(port=0)
    args = parser.parse_args()
    desktop = window_runner is not None or not args.no_open
    if args.blank and args.json_path:
        parser.error("--blank 不能与 json_path 同时使用")
    if args.sample_session and not args.json_path:
        parser.error("--sample-session 需要工程路径")
    if args.remember_media and (not args.json_path or not args.media):
        parser.error("--remember-media 需要 json_path 与 --media")

    settings_path = default_settings_path()
    settings = load_default_server_settings()
    defer_reapeaks = not args.no_waveform
    project = load_blank_project(args.stickers)
    project_loader: ProjectLoader | None = None
    if args.json_path:
        json_path = Path(args.json_path)

        def load_requested_project(progress: ProjectLoadProgressCallback) -> ServerProject:
            return load_project(
                json_path, args.media, args.stickers,
                no_waveform=args.no_waveform,
                load_reapeaks=not defer_reapeaks,
                defer_waveform=defer_reapeaks,
                peaks_per_second=args.waveform_peaks_per_second,
                progress=progress,
                remember_media=args.remember_media,
                allow_missing_media=args.from_launcher or desktop,
            )

        project_loader = load_requested_project
    elif not args.blank and settings.auto_open_last_project and settings.recent_projects:
        last_project = settings.recent_projects[0]

        def load_last_project(progress: ProjectLoadProgressCallback) -> ServerProject:
            project = load_project(
                last_project.path, None, args.stickers,
                allow_missing_media=args.from_launcher or desktop,
                no_waveform=args.no_waveform,
                load_reapeaks=not defer_reapeaks,
                defer_waveform=defer_reapeaks,
                peaks_per_second=args.waveform_peaks_per_second,
                progress=progress,
            )
            print(f"已恢复上次打开的工程: {project.json_path}")
            return project

        project_loader = load_last_project

    # bundle 是构建产物（不入库）：启动服务前先确保产物存在且与源码一致，
    # 无法自动重建时给出可操作的修复指引，而不是让页面加载到 404 的脚本。
    try:
        # frozen 包内没有 scripts/ 构建器脚本，只做存在性检查（allow_build=False）。
        ensure_bundle(ROOT, "editor", allow_build=not getattr(sys, "frozen", False))
    except BundlePreflightError as error:
        print(str(error), file=sys.stderr)
        return 1

    try:
        server, port_advanced = open_editor_server(
            "127.0.0.1",
            args.port,
            project,
            settings=settings,
            settings_path=settings_path,
            stickers_dir=args.stickers,
            no_waveform=args.no_waveform,
            defer_reapeaks=defer_reapeaks,
            peaks_per_second=args.waveform_peaks_per_second,
            project_loader=project_loader,
            sample_path=Path(args.json_path) if args.sample_session else None,
            sample_export_media=args.sample_export_media if args.sample_session else None,
        )
    except OSError as error:
        if args.port is None:
            last_port = DEFAULT_EDITOR_PORT + EDITOR_PORT_ATTEMPTS - 1
            print(f"端口 {DEFAULT_EDITOR_PORT}～{last_port} 均无法监听：{error}", file=sys.stderr)
        else:
            print(f"指定的端口 {args.port} 无法监听：{error}", file=sys.stderr)
        return 1
    if port_advanced:
        print(f"[serve] 端口 {DEFAULT_EDITOR_PORT} 已被占用，已改用 {server.server_address[1]}")
    host, port = server.server_address[:2]
    url = f"http://{host}:{port}/"

    # The explicit --desktop-editor entry already holds the instance lock.
    instance = nullcontext()
    if desktop and window_runner is None:
        from maw.editor_webview import editor_instance, run_editor_window

        instance = editor_instance(default_app_data_root() / "webview-editor.lock")
        window_runner = run_editor_window
    with server, instance, editor_protocol_inbox(port, protocol_uri, protocol_launch_lock, desktop=desktop) as inbox:
        server.protocol_inbox = inbox
        server.desktop_window = desktop
        if (window_runner is not None or args.from_launcher) and not args.sample_session:
            server.launcher_history = RecentProjects(default_app_data_root() / "launcher-recent-projects.json")
        if window_runner is not None:
            window_runner(server, args.lang)
            return 0
        if native_host is not None:
            server.native_burn = NativeBurnJobs(BurnSessions(native_host))
        print("MAWE 已启动（仅本机可访问）")
        print(f"地址: {url}")
        print("按 Ctrl+C 停止服务；修改 web/ 下源码后刷新页面即可看到最新界面。")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nMAWE 已停止")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
