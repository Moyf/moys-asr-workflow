"""A separate Windows WebView2 for the existing Launcher-owned editor.

The two pipes are private to this child. No project path, launch token or
arbitrary URL on the command line; no Launcher API in the editor page.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import threading
from collections.abc import Callable
from pathlib import Path

from maw.app_paths import default_app_data_root
from maw.gui_platform import creationflags


_START_TIMEOUT = 20
_READY = b"ready\n"


def launch_editor_window(
    root: Path, environment: dict[str, str], port: int, lang: str, grant: str, still_owned: Callable[[], bool],
):
    """Do not let a slow child appear *after* the browser fallback was offered."""
    command = [sys.executable]
    if not getattr(sys, "frozen", False):
        command.append(str(root / "maw_gui.py"))
    child = subprocess.Popen(
        [*command, "--editor-window"], cwd=str(root), env=environment, creationflags=creationflags(),
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
    )
    ready = threading.Event()
    answer = b""

    def read_ready() -> None:
        nonlocal answer
        try:
            with child.stdout:
                answer = child.stdout.readline(32).replace(b"\r\n", b"\n")
        except OSError:
            pass
        finally:
            ready.set()

    threading.Thread(target=read_ready, name="maw-editor-startup", daemon=True).start()
    try:
        child.stdin.write(f"{port} {lang} {grant}\n".encode("ascii"))
        child.stdin.flush()
        if ready.wait(_START_TIMEOUT) and answer == _READY and child.poll() is None and still_owned():
            child.stdin.write(b"show\n")
            child.stdin.flush()
            return child
    except OSError:
        pass
    # The window is still hidden and cannot be shown without the acknowledgement.
    # Closing the pipe cancels admission, not the editor server or a user session.
    try:
        child.stdin.close()
    except OSError:
        pass
    threading.Thread(target=child.wait, name="maw-editor-cancelled", daemon=True).start()
    return None


def focus_editor_window(child: subprocess.Popen) -> None:
    try:
        child.stdin.write(b"focus\n")
        child.stdin.flush()
    except (ValueError, OSError):
        # Closing concurrently. Never create a second editable copy here.
        pass


def _editor_url(line: str) -> str:
    match = re.fullmatch(r"([1-9]\d{0,4}) (zh|en) (\d{1,12}\.[a-f0-9]{64}\.[a-f0-9]{64})\r?\n", line, re.ASCII)
    if not match or int(match[1]) > 65535:
        raise ValueError("Invalid editor handoff")
    return f"http://127.0.0.1:{match[1]}/?lang={match[2]}&maw-window=1#maw-burn-host={match[3]}"


def _run_window(webview, url: str) -> int:
    # These settings are process-wide in pywebview; never change the Launcher's.
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["ALLOW_FILE_URLS"] = False
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = False
    window = webview.create_window(
        "MAW Editor · Beta", url=url, width=1280, height=860, min_size=(760, 540),
        text_select=True, hidden=True, background_color="#1c1c20",
    )
    if window is None:
        return 1
    admitted = threading.Event()
    loading = threading.Lock()
    checking = threading.Lock()
    confirmed = threading.Event()
    guarded = threading.Event()
    page = url.partition("#")[0]
    # The editor consumes lang and the one-use grant with history.replaceState.
    pages = (url, page, page.partition("?")[0] + "?maw-window=1")

    def guard_navigation(_sender, args):
        # Reload and native project switching retain the same root + language.
        # The one-use launch fragment is removed by the editor on first load.
        if str(args.Uri) not in pages:
            args.Cancel = True

    def configure():
        window.native.webview.NavigationStarting += guard_navigation
        guarded.set()

    def check_close():
        # FormClosing runs on the UI thread; never block it waiting for WebView2.
        # A veto, failed save or rejected JS promise must leave the window alive.
        def decided(ok):
            try:
                if ok is True:
                    confirmed.set()
                    window.destroy()
            finally:
                checking.release()

        try:
            window.evaluate_js("Promise.resolve().then(() => window.MAWE_EDITOR_BRIDGE.requestWindowClose())",
                               callback=decided)
        except Exception:
            checking.release()

    def closing():
        if not admitted.is_set() or confirmed.is_set():
            return True
        if checking.acquire(blocking=False):
            threading.Thread(target=check_close, name="maw-editor-close", daemon=True).start()
        return False

    def load():
        if admitted.is_set() or not loading.acquire(blocking=False):
            return
        try:
            if not guarded.is_set() or str(window.get_current_url()) not in pages:
                return
            # Page load is not proof that the server accepted this launcher's
            # one-use grant. Wait for redemption without exposing the session.
            checked = threading.Event()
            verified = False

            def verify(result):
                nonlocal verified
                verified = result is True
                checked.set()

            window.evaluate_js(
                "Promise.resolve().then(() => window.MAWE_EDITOR_BRIDGE?.windowReady?.())", callback=verify,
            )
            if not checked.wait(_START_TIMEOUT) or not verified or str(window.get_current_url()) not in pages:
                return
            print("ready", flush=True)
            if sys.stdin.readline(16) != "show\n":
                return
            admitted.set()
            window.show()
            # Use unbuffered OS reads: a daemon reader must not hold Python's
            # buffered stdin lock during shutdown when the user closes the window.
            while os.read(sys.stdin.fileno(), 32):
                window.restore()
                window.show()
        finally:
            if not admitted.is_set():
                window.destroy()

    def expire():
        if not admitted.is_set():
            window.destroy()

    window.events.before_show += configure
    window.events.closing += closing
    window.events.loaded += lambda: threading.Thread(target=load, name="maw-editor-control", daemon=True).start()
    watchdog = threading.Timer(_START_TIMEOUT + 5, expire)
    watchdog.daemon = True
    watchdog.start()
    try:
        # Only this child owns this profile. Keep editor-local preferences
        # across launches without sharing the Launcher or browser's storage.
        profile = default_app_data_root() / "editor-webview2"
        profile.mkdir(parents=True, exist_ok=True)
        webview.start(gui="edgechromium", private_mode=False, storage_path=str(profile))
    finally:
        watchdog.cancel()
    return 0 if confirmed.is_set() else 1


def run_editor_window() -> int:
    if sys.platform != "win32" or sys.stdin is None or sys.stdout is None or sys.stdin.isatty():
        return 1
    try:
        url = _editor_url(sys.stdin.readline(200))
        import webview
        from webview.platforms import winforms

        # Explicit engine selection can still fall back to MSHTML.
        if winforms.renderer != "edgechromium":
            return 1
        return _run_window(webview, url)
    except Exception:
        # Never put the launch grant or an exception containing its URL in a log.
        return 1
