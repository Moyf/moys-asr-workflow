"""Opt-in native update controller. Production has no updater trust anchor yet."""

from __future__ import annotations

import ctypes
import re
import socket
from threading import Event, Lock

from maw import launcher_lite_update as updates, windows_update_host as host


# Do not configure from preferences, environment, CLI, release JSON or JS. A
# separate reviewed change must pin the actual publisher *after* signed N→N+1
# installation, cancellation, rollback and data-retention tests on Windows.
_REHEARSED_SIGNER_SHA256: str | None = None

# Only endpoints used by the launcher UI. New public Python methods are not
# automatically callable. In particular, neither the updater nor LauncherApi
# is used as the webview object: hidden attributes are not a trust boundary.
_UI_ENDPOINTS = """
asr_preset_library asr_preset_migration_preview cancel_alignment_model cancel_batch_transcription
cancel_local_model cancel_local_runtime cancel_media_tool cancel_ocr_runtime cancel_postprocess
cancel_recording_review cancel_transcription check_ffmpeg check_script_alignment check_server_media
choose_file choose_folder default_output generate_waveform_project get_alignment_models
get_audio_tracks get_burn_subtitle_settings get_config get_local_models get_local_prepare_plan
get_local_runtime get_local_runtime_inventory get_ocr_runtime get_postprocess_models
get_postprocess_settings get_prepare_plan_busy get_server_status github_star github_star_status
inspect_model_cache install_local_runtime install_ocr_runtime new_feature_preferences
open_asr_preset_folder open_blank_html open_compare_tool open_containing_folder open_faq open_file
open_html open_log_folder open_output_folder open_runtime_folder open_script_match_review
open_sticker_folder open_url prepare_alignment_model prepare_local_model preview_script_match
probe_audio_tracks read_hotword_file read_script_preview recent_projects recognition_presets
recording_review_status release_update_json retry_postprocess run_ai_cleanup run_burn_subtitles
run_extract_audio run_ffconcat_rebuild run_fixed_process run_llm_postprocess run_ocr_dedup
run_script_match run_timestamp_alignment save_burn_subtitle_settings save_ffmpeg_path
save_local_settings save_ocr_settings save_postprocess_plan save_postprocess_settings save_prefs
save_settings save_sticker_dir send_notification set_asr_preset_root start_alignment_server
start_batch_transcription start_recording_review start_sample_project start_server start_transcription
stop_alignment_server stop_server test_and_save_asr_settings test_postprocess_connection
""".split()
_READ_ONLY = {"release_update_json", "get_server_status", "get_prepare_plan_busy", "github_star_status"}


def installed_bridge(api):
    pin = _REHEARSED_SIGNER_SHA256
    if not pin or not re.fullmatch("[a-f0-9]{64}", pin) or not updates.active_root():
        return None
    if ctypes.windll.shell32.IsUserAnAdmin():
        return None  # Never hand a per-user Setup an elevated access token.
    return UpdateBridge(api, pin)


def _notice(message):
    ctypes.windll.user32.MessageBoxW(None, message, "MAW Lite", 0x30)


def _confirm(message):
    # Native user gesture, default Cancel. A page cannot supply an affirmative answer.
    return ctypes.windll.user32.MessageBoxW(None, message, "MAW Lite", 0x121) == 1


def _editor_idle(api) -> bool:
    # The desktop-editor launcher uses an RLock here. RLock has no locked()
    # on Python 3.11, and waiting for editor startup on the UI thread can
    # deadlock. The editor window process and its server are separate owners.
    if not api._stop_server_lock.acquire(blocking=False):
        return False
    try:
        if (getattr(api, "_editor_quitting", False) or getattr(api, "_editor_starting", False)
                or getattr(api, "_desktop_editor_busy", lambda: False)()):
            return False
        window = getattr(api, "_desktop_window", None)
        host = api._native_burn_host
        return ((host is None or getattr(host, "_closed", False) is True)
                and (window is None or window.poll() == 0)
                and (api.server_process is None or api.server_process.poll() is not None))
    finally:
        api._stop_server_lock.release()


def _idle(api) -> bool:
    # Completed jobs keep their last key/snapshot. Use live workers + admission
    # locks, not stale _model_start_key or _recording_preparation alone.
    if (api.get_prepare_plan_busy()["busy"]
            or (api.ocr_runtime_worker and api.ocr_runtime_worker.is_alive())
            or (api._recording_preparation and api._recording_preparation.thread.is_alive())
            or api.media_tool_cancel_event is not None
            or api._postprocess_operations or not _editor_idle(api)):
        return False
    if any(lock.locked() for lock in (api._asr_start_lock, api._ocr_start_lock, api._alignment_server_lock,
            api._media_tool_lock, api._postprocess_operations_lock)):
        return False
    if any(child is not None and child.poll() is None
           for child in (api.alignment_process, api.media_tool_process)):
        return False
    thumbnails = api.thumbnail_queue
    if thumbnails.lock.locked() or thumbnails.pending or thumbnails.active is not None:
        return False
    # Never probe or stop an external server by sending it an HTTP command.
    for port in {8250, api.default_server_port or 8250}:
        try:
            with socket.socket() as probe:
                if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                    probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


class UpdateBridge:
    """Native controller. Only explicitly named, origin-checked callbacks go to the page."""

    def __init__(self, api, signer: str) -> None:
        self._api = api
        self._signer = signer
        self._lock = Lock()
        self._calls = 0
        self._closing = False
        self._downloading: Event | None = None
        self._pending: updates.Staged | None = None
        self._approved: updates.Staged | None = None

    def _expose(self, window):
        def release_installer(payload):
            return self.release_installer(payload)

        window.expose(release_installer, *(self._forward(name) for name in _UI_ENDPOINTS))

    def _forward(self, name):
        def forward(payload=None):
            if not self._api._is_trusted_launcher_source():
                return {"ok": False}
            with self._lock:
                if self._closing:
                    return {"ok": False}
                if name not in _READ_ONLY:
                    self._calls += 1
            try:
                result = getattr(self._api, name)(payload)
                if name == "get_config":
                    return {**result, "canInstallUpdate": True}
                return result
            finally:
                if name not in _READ_ONLY:
                    with self._lock:
                        self._calls -= 1

        forward.__name__ = name
        return forward

    def release_installer(self, payload):
        if not self._api._is_trusted_launcher_source() or not isinstance(payload, dict):
            return {"ok": False}
        with self._lock:
            if payload == {"action": "cancel"}:
                # A later native close handler might have vetoed the close.
                # An explicit cancel must still disarm such an approval.
                if self._closing and not self._approved:
                    return {"ok": False}
                self._approved = None
                self._closing = False
                if self._downloading:
                    self._downloading.set()
                pending, self._pending = self._pending, None
                if pending:
                    pending.discard()
                return {"ok": True}
            if self._closing:
                return {"ok": False}
            version = payload.get("version")
            if payload != {"action": "download", "version": version} or not updates.newer_stable(version):
                return {"ok": False}
            if self._downloading or self._calls or self._pending:
                return {"ok": False, "code": "busy"}
            self._downloading = cancel = Event()
        staged = None
        try:
            if not _idle(self._api):
                return {"ok": False, "code": "busy"}
            if not _confirm(f"下载并验证 MAW Lite {version} 安装包？退出 MAW 时会再次确认，不会自动安装。"):
                return {"ok": False, "code": "cancelled"}
            if cancel.is_set() or not self._api._is_trusted_launcher_source():
                return {"ok": False}
            staged = updates.stage(version, cancel)
            if cancel.is_set() or not host.verified(staged, self._signer):
                return {"ok": False}
            if not self._api._is_trusted_launcher_source():
                return {"ok": False}
            with self._lock:
                # User work admitted during the download is allowed. It
                # blocks closing later, not acceptance of a verified file.
                if cancel.is_set() or self._closing:
                    return {"ok": False}
                self._pending, staged = staged, None
                return {"ok": True, "version": version}
        except Exception:
            # Never echo response headers, download URLs or a local path to JS.
            return {"ok": False}
        finally:
            if staged:
                staged.discard()
            with self._lock:
                self._downloading = None

    def _on_navigation(self):
        # A reload also loses the page's cancellation controls. No plan from
        # the previous document may survive that transition, even on return.
        with self._lock:
            if self._downloading:
                self._downloading.set()
            pending, self._pending, self._approved = self._pending, None, None
            self._closing = False
        if pending:
            pending.discard()

    def _on_closing(self):
        with self._lock:
            if self._closing and self._approved is None:
                return False
            # Retrying after a later close veto always requires new consent.
            self._approved = None
            if self._downloading:
                self._downloading.set()
                return False
            self._closing = True
            pending = self._pending
        accepted = False
        try:
            if pending is None:
                accepted = self._api.shutdown() is not False
                return accepted
            if self._calls or not _idle(self._api):
                _notice("请先完成当前任务、保存并关闭编辑器，再退出安装。也可在版本更新中取消更新。")
                return False
            if not self._api._is_trusted_launcher_source():
                return False
            if not pending.valid():
                with self._lock:
                    if self._pending is pending:
                        self._pending = None
                pending.discard()
                self._api._emit({"type": "releaseInstallerInvalidated"})
                _notice("安装包已失效，未启动安装。请在版本更新中重新下载。")
                return False
            if not _confirm(f"退出 MAW 并打开 Lite {pending.package.version} 安装程序？取消将保留当前窗口。"):
                return False
            if not self._api._is_trusted_launcher_source() or not _idle(self._api):
                return False
            with self._lock:
                if self._pending is not pending or not self._closing or self._calls:
                    return False
                # This is provisional: another native callback may veto. Do
                # not stop delivery, close logs or touch jobs on a closing event.
                self._approved = pending
                accepted = True
            return True
        except Exception:
            # pywebview treats an exception from a closing callback as consent.
            return False
        finally:
            if not accepted:
                with self._lock:
                    self._closing = False

    def _after_webview(self, closed: bool) -> None:
        # Called only on normal return, never from atexit, finally or the JS API.
        with self._lock:
            staged, self._approved = self._approved, None
            if staged is not None:
                self._pending = None
        if staged is None:
            return
        if not closed:
            staged.discard()
            return
        try:
            if (not self._calls and _idle(self._api) and staged.valid()
                    and self._api._shutdown_for_install() is not False and host.handoff(staged, self._signer)):
                return
        except Exception:
            pass
        staged.discard()
        _notice("无法启动安装程序。请重新打开 MAW 后重试，或在发布页手动下载。")
