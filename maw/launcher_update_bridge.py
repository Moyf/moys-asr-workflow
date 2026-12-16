"""Opt-in native update controller. Production has no updater trust anchor yet."""

from __future__ import annotations

import ctypes
import re
import socket
from threading import Event, Lock
from types import MethodType

from maw import launcher_lite_update as updates, windows_update_host as host


# Do not configure from preferences, environment, CLI, release JSON or JS. A
# separate reviewed change must pin the actual publisher *after* signed N→N+1
# installation, cancellation, rollback and data-retention tests on Windows.
_REHEARSED_SIGNER_SHA256: str | None = None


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


def _idle(api) -> bool:
    # Completed jobs keep their last key/snapshot. Use live workers + admission
    # locks, not stale _model_start_key or _recording_preparation alone.
    if (api.get_prepare_plan_busy()["busy"]
            or (api.ocr_runtime_worker and api.ocr_runtime_worker.is_alive())
            or (api._recording_preparation and api._recording_preparation.thread.is_alive())
            or api.media_tool_cancel_event is not None
            or api._postprocess_operations or api._native_burn_host is not None
            or getattr(api, "_desktop_editor_busy", lambda: False)()):
        return False
    if any(lock.locked() for lock in (api._asr_start_lock, api._ocr_start_lock, api._alignment_server_lock,
            api._media_tool_lock, api._postprocess_operations_lock, api._stop_server_lock)):
        return False
    if any(child is not None and child.poll() is None
           for child in (api.server_process, api.alignment_process, api.media_tool_process)):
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
    """Track *all* in-flight bridge calls, including preflight, saves and jobs without an operationId."""

    def __init__(self, api, signer: str) -> None:
        self._api = api
        self._signer = signer
        self._lock = Lock()
        self._calls = 0
        self._closing = False
        self._downloading: Event | None = None
        self._pending: updates.Staged | None = None
        self._approved: updates.Staged | None = None
        # pywebview exposes bound public methods by inspection. Restrict this
        # instance to the Launcher's existing payload endpoints; never expose
        # shutdown, the native file-drop handler, or objects reached via fields.
        for name, method in vars(type(api)).items():
            if callable(method) and not name.startswith("_") and name not in {"shutdown", "handle_drop_paths"}:
                setattr(self, name, self._forward(getattr(api, name)))

    def _forward(self, method):
        def forward(_bridge, payload=None):
            with self._lock:
                if self._closing:
                    return {"ok": False}
                self._calls += 1
            try:
                result = method(payload)
                if method.__name__ == "get_config":
                    return {**result, "canInstallUpdate": True}
                return result
            finally:
                with self._lock:
                    self._calls -= 1

        return MethodType(forward, self)

    def release_installer(self, payload):
        if not self._api._is_trusted_launcher_source() or not isinstance(payload, dict):
            return {"ok": False}
        with self._lock:
            if self._closing:
                return {"ok": False}
            if payload == {"action": "cancel"}:
                if self._downloading:
                    self._downloading.set()
                pending, self._pending = self._pending, None
                if pending:
                    pending.discard()
                return {"ok": True}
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
            if not self._api._is_trusted_launcher_source() or not _idle(self._api):
                return {"ok": False}
            with self._lock:
                if cancel.is_set() or self._closing or self._calls:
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
        if pending:
            pending.discard()

    def _on_closing(self):
        with self._lock:
            if self._closing:
                return False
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
            if not self._api._is_trusted_launcher_source() or not pending.valid():
                _notice("安装包已失效。请在版本更新中取消更新，重新下载。")
                return False
            if not _confirm(f"退出 MAW 并打开 Lite {pending.package.version} 安装程序？取消将保留当前窗口。"):
                return False
            if not self._api._is_trusted_launcher_source() or not _idle(self._api):
                return False
            if self._api._shutdown_for_install() is False:
                return False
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
        staged, self._approved = self._approved, None
        if staged is None:
            return
        if not closed:
            staged.discard()
            return
        try:
            if host.handoff(staged, self._signer):
                return
        except Exception:
            pass
        staged.discard()
        _notice("无法启动安装程序。请重新打开 MAW 后重试，或在发布页手动下载。")
