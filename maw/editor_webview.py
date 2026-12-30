"""Experimental standalone window for the existing loopback editor."""

from __future__ import annotations

import json
import stat
import sys
import time
import uuid
import webbrowser
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Event, Lock, Thread

from maw.file_mutex import file_mutex
from maw.gui_platform import asset_path
from maw.media import MEDIA_EXTENSIONS
from maw.preview_window import PreviewWindow
from maw.ui_locale import UI_LOCALES, normalize_ui_preference, ui_message
from maw.window_frame import editor_frame

# Destinations of the Editor About links. Never forward arbitrary navigation
# or query parameters to the OS and never load an external page in this window.
_HELP_LINKS = frozenset({
    "https://moyf.github.io/moys-asr-workflow/",
    "https://moyf.github.io/moys-asr-workflow/docs/",
    "https://moyf.github.io/moys-asr-workflow/releases/",
    "https://github.com/Moyf/moys-asr-workflow",
    "https://www.bilibili.com/video/BV1S9bZ6pEHg",
    "https://qm.qq.com/q/4YtxZIpzxC",
    "https://discord.gg/6gupuGA6qR",
})

_CLOSE_HEARTBEAT_INTERVAL = 1.0
_CLOSE_HEARTBEAT_TIMEOUT = 12.0


class _CloseController:
    """Keep only the current close request eligible to destroy the window."""

    def __init__(self, window, trusted, timeout=_CLOSE_HEARTBEAT_TIMEOUT, interval=_CLOSE_HEARTBEAT_INTERVAL):
        self.window, self.trusted = window, trusted
        self.timeout, self.interval = timeout, interval
        self.lock = Lock()
        self.current = None
        self.confirmed = False
        self.confirmed_token = None
        self.stopped = False

    def closing(self):
        with self.lock:
            if self.confirmed:
                return True
            if self.stopped or self.current is not None:
                return False
            token = uuid.uuid4().hex
            self.current = {"token": token, "heartbeat": time.monotonic()}
        Thread(target=self._request, args=(token,), daemon=True, name="maw-webview-close").start()
        Thread(target=self._monitor, args=(token,), daemon=True, name="maw-webview-close-watchdog").start()
        return False

    def _is_current(self, token):
        return not self.stopped and self.current is not None and self.current["token"] == token

    def _cancel(self, token):
        with self.lock:
            if not self._is_current(token):
                return
            self.current = None
        self._notify_cancel(token)

    def _notify_cancel(self, token):
        def notify():
            try:
                self.window.evaluate_js(f"window.MAWE_WINDOW_CLOSE?.cancel({json.dumps(token)})")
            except Exception:
                pass
        Thread(target=notify, daemon=True, name="maw-webview-close-cancel").start()

    def navigation_started(self):
        with self.lock:
            token = self.current["token"] if self.current else self.confirmed_token
            self.current = None
            self.confirmed = False
            self.confirmed_token = None
        if token:
            self._notify_cancel(token)

    def _request(self, token):
        try:
            if not self.trusted():
                self._cancel(token)
                return
            self.window.evaluate_js(
                f"Promise.resolve().then(() => window.MAWE_WINDOW_CLOSE.request({json.dumps(token)})).catch(() => false)",
                callback=lambda result: self._decided(token, result),
            )
        except Exception:
            self._cancel(token)

    def _decided(self, token, result):
        if result is not True:
            self._cancel(token)
            return
        # URL inspection can itself block; the watchdog must still invalidate it.
        def verify():
            try:
                trusted = self.trusted()
            except Exception:
                trusted = False
            with self.lock:
                if not self._is_current(token):
                    return
                if not trusted:
                    pass
                else:
                    self.confirmed = True
                    self.confirmed_token = token
                    self.current = None
            if not trusted:
                self._cancel(token)
                return
            try:
                self.window.destroy()
            except Exception:
                with self.lock:
                    self.confirmed = False
                    self.confirmed_token = None
                try:
                    self.window.evaluate_js(f"window.MAWE_WINDOW_CLOSE?.cancel({json.dumps(token)})")
                except Exception:
                    pass
        Thread(target=verify, daemon=True, name="maw-webview-close-verify").start()

    def _monitor(self, token):
        while True:
            time.sleep(self.interval)
            with self.lock:
                if not self._is_current(token):
                    return
                expired = time.monotonic() - self.current["heartbeat"] >= self.timeout
            if expired:
                self._cancel(token)
                return
            def ping():
                def alive(value):
                    if value is True:
                        with self.lock:
                            if self._is_current(token):
                                self.current["heartbeat"] = time.monotonic()
                try:
                    self.window.evaluate_js(
                        f"Promise.resolve().then(() => window.MAWE_WINDOW_CLOSE?.ping({json.dumps(token)}) === true).catch(() => false)",
                        callback=alive,
                    )
                except Exception:
                    pass
            Thread(target=ping, daemon=True, name="maw-webview-close-ping").start()

    def stop(self):
        with self.lock:
            self.stopped = True
            self.current = None


class EditorAlreadyOpenError(RuntimeError):
    pass


@contextmanager
def editor_instance(path: Path) -> Iterator[None]:
    """One experimental Editor per app-data root; the OS releases the lock on exit."""
    with ExitStack() as stack:
        try:
            stack.enter_context(file_mutex(path))
        except TimeoutError as error:
            raise EditorAlreadyOpenError("编辑器已打开，请先保存并关闭现有窗口。") from error
        yield


def editor_window_title(lang: str) -> str:
    return ui_message(
        lang, zh="墨嗷字幕编辑器", traditional="墨嗷字幕編輯器",
        ja="MAWE 字幕エディター", en="MAWE Subtitle Editor",
    )


def editor_window_localization(lang: str) -> dict[str, str]:
    return {
        "global.quitConfirmation": ui_message(
            lang,
            zh="关闭编辑器？未保存的更改可能会丢失。",
            traditional="關閉編輯器？尚未儲存的變更可能會遺失。",
            ja="エディターを閉じますか？保存していない変更が失われる可能性があります。",
            en="Close the editor? Unsaved changes may be lost.",
        ),
    }


def _bind_project_drop(view, server, allowed_pages, guarded):
    """Receive WebView2's native File objects, never a path supplied by page script."""
    def receive(_sender, args):
        try:
            # pywebview uses this message for WebView2 drops. Read the original
            # objects, not its process-wide cache of paths matched by basename.
            if not guarded.is_set() or args.get_WebMessageAsJson() != '"FilesDropped"':
                return
            if str(args.Source) not in allowed_pages or str(view.Source) not in allowed_pages:
                return
            files = list(args.get_AdditionalObjects() or ())
            if len(files) not in (1, 2) or any(type(item).__name__ != "CoreWebView2File" for item in files):
                return
            first = Path(files[0].Path)
            if len(files) == 1 and first.is_absolute() and first.suffix.lower() in MEDIA_EXTENSIONS:
                # The file picker and drop handler both send the original File.
                # Only return its path to this editor, without rebinding the project.
                info = first.stat()
                if stat.S_ISREG(info.st_mode):
                    view.CoreWebView2.PostWebMessageAsJson(json.dumps({
                        "type": "mawe-media-file", "path": str(first), "name": first.name,
                        "size": info.st_size, "lastModified": info.st_mtime_ns // 1_000_000,
                    }))
                return
            project = first
            media = Path(files[1].Path) if len(files) == 2 else None
            ticket = server.stage_project_drop(project, media)
            view.CoreWebView2.PostWebMessageAsJson(json.dumps({
                "type": "mawe-project-drop", "name": project.name, "ticket": ticket,
            }))
        except Exception:
            # Unavailable native file support must not disable browser imports.
            return

    view.WebMessageReceived += receive


def run_editor_window(
    server: ThreadingHTTPServer, lang: str, *, follow_system: bool = False,
    debug: bool = False, devtools: bool = False,
) -> None:
    import webview

    gui = None
    if sys.platform == "win32":
        # pywebview's explicit engine selection can still fall back to MSHTML.
        from webview.platforms import winforms

        gui = "edgechromium"
        if winforms.renderer != gui:
            raise RuntimeError("Microsoft Edge WebView2 is unavailable. Install or repair the WebView2 Runtime.")
    port = server.server_address[1]
    preference = "system" if follow_system else lang
    url = f"http://127.0.0.1:{port}/?lang={preference}&maw-webview=1"
    allowed_pages = {url, f"http://127.0.0.1:{port}/?maw-webview=1"}
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = devtools
    guarded = Event()
    close_ready = Event()
    window = None

    def trusted():
        return guarded.is_set() and window is not None and str(window.get_current_url()) in allowed_pages

    protected_host = sys.platform == "win32"
    previous_settings = {}
    if protected_host:
        previous_settings = {key: (key in webview.settings, webview.settings.get(key))
                             for key in ("ALLOW_FILE_URLS", "OPEN_EXTERNAL_LINKS_IN_BROWSER")}
        webview.settings["ALLOW_FILE_URLS"] = False
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = False

    def restore_settings():
        for key, (existed, value) in previous_settings.items():
            if existed:
                webview.settings[key] = value
            else:
                webview.settings.pop(key, None)
    try:
        window = webview.create_window(
            editor_window_title(lang),
            url=url,
            width=1920,
            height=1080,
            min_size=(760, 540),
            text_select=True,
            confirm_close=True,
            localization=editor_window_localization(lang),
        )
    except Exception:
        restore_settings()
        raise
    if window is None:
        restore_settings()
        raise RuntimeError("Could not create the Editor window.")

    def serve_window():
        worker = Thread(target=server.serve_forever, name="maw-webview-editor-server", daemon=True)
        worker.start()
        try:
            if protected_host:
                webview.start(gui=gui, icon=str(asset_path("assets/mose.ico")), debug=debug or devtools)
            else:
                webview.start(gui=gui, debug=debug or devtools)
        finally:
            server.shutdown()
            worker.join()

    if not protected_host:
        if sys.platform == "darwin":
            mac_frame = editor_frame(window)
            if mac_frame.style == "integrated":
                window.events.before_show += mac_frame.prepare
        serve_window()
        return
    def editor_close_available():
        try:
            return bool(trusted())
        except Exception:
            return False

    def editor_close_ready():
        # Navigation protection alone does not mean the editor finished booting.
        if editor_close_available():
            close_ready.set()

    def editor_title_locale(locale):
        language = normalize_ui_preference(locale)
        if language in UI_LOCALES and editor_close_available():
            # WinForms retains the dictionary created when the window opened.
            window.localization.update(editor_window_localization(language))
            window.set_title(editor_window_title(language))

    frame = editor_frame(window)
    preview = PreviewWindow(window, allowed_pages, lang)

    def configure_video_preview(options):
        return editor_close_available() and preview.configure(options)

    def window_frame(action):
        if editor_close_available():
            return frame.dispatch(action)
        return None

    def editor_pick_draft_save(suggested):
        if not editor_close_available():
            return None
        # The page may suggest a basename, never a path or a directory.
        if (not isinstance(suggested, str) or len(suggested) > 180 or not suggested.lower().endswith(".mosp")
                or any(ch in suggested for ch in '\\/:*?"<>|\0') or not suggested[:-5].strip()):
            suggested = "Untitled.mosp"
        try:
            selected = window.create_file_dialog(webview.FileDialog.SAVE, save_filename=suggested,
                                                 file_types=("MAW Project (*.mosp)",))
            if not selected or not editor_close_available():
                return None
            target = Path(selected[0])
            if not target.suffix:
                target = target.with_suffix(".mosp")
            ticket = server.stage_draft_save(target)
            return {"name": target.name, "path": str(target), "ticket": ticket}
        except Exception:
            return {"error": True}

    def editor_pick_sticker_root():
        if not editor_close_available():
            return None
        try:
            selected = window.create_file_dialog(webview.FileDialog.FOLDER)
            if not selected or not editor_close_available():
                return None
            return {"path": str(selected[0])}
        except Exception:
            return {"error": True}

    # Individually exposed functions avoid giving pywebview an object whose
    # arbitrary dotted attributes can be resolved by the JS API dispatcher.
    try:
        window.expose(
            editor_close_available, editor_title_locale, window_frame, editor_pick_draft_save, editor_pick_sticker_root,
            configure_video_preview, editor_close_ready,
        )
    except Exception:
        restore_settings()
        serve_window()
        return
    controller = _CloseController(window, trusted)

    def guard_navigation(_sender, args):
        # Set the veto before invalidating the decision so an unexpected
        # invalidation error cannot let an untrusted navigation through.
        args.Cancel = True
        target = str(args.Uri)
        if target in allowed_pages:
            close_ready.clear()
            args.Cancel = False
        elif target in _HELP_LINKS and editor_close_available():
            webbrowser.open(target)
            return
        controller.navigation_started()

    def configure_navigation():
        try:
            window.native.webview.NavigationStarting += guard_navigation
            guarded.set()
        except Exception:
            # Preserve the original native confirmation if this backend lacks the hook.
            guarded.clear()
            window.confirm_close = True
            restore_settings()
            return
        try:
            _bind_project_drop(window.native.webview, server, allowed_pages, guarded)
        except (AttributeError, TypeError):
            # The navigation guard and close confirmation work independently.
            pass
        frame.prepare()
        preview.prepare()

    window.events.before_show += configure_navigation

    def closing():
        # WinForms reads confirm_close after this callback returns. Only the UI
        # thread may select the confirmation path for this particular request.
        use_editor = guarded.is_set() and close_ready.is_set()
        window.confirm_close = not use_editor
        return controller.closing() if use_editor else True

    frame.bind_close(closing)
    try:
        serve_window()
    finally:
        controller.stop()
        restore_settings()
