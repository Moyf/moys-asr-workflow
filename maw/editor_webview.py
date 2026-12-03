"""Experimental standalone window for the existing loopback editor."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from contextlib import ExitStack, contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from maw.file_mutex import file_mutex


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


def run_editor_window(server: ThreadingHTTPServer, lang: str) -> None:
    import webview

    gui = None
    if sys.platform == "win32":
        # pywebview's explicit engine selection can still fall back to MSHTML.
        from webview.platforms import winforms

        gui = "edgechromium"
        if winforms.renderer != gui:
            raise RuntimeError("Microsoft Edge WebView2 is unavailable. Open the editor in your browser instead.")

    port = server.server_address[1]
    url = f"http://127.0.0.1:{port}/?lang={lang}&maw-webview=1"
    webview.settings["ALLOW_DOWNLOADS"] = True
    window = webview.create_window(
        "MAW Editor · WebView",
        url=url,
        width=1280,
        height=860,
        min_size=(760, 540),
        text_select=True,
        # WebViews don't consistently send beforeunload when the native window closes.
        confirm_close=True,
        localization={
            "global.quitConfirmation": (
                "Close the editor? Unsaved changes may be lost."
                if lang == "en" else "关闭编辑器？未保存的更改可能会丢失。"
            ),
        },
    )
    if window is None:
        raise RuntimeError("Could not create the Editor window.")
    worker = Thread(target=server.serve_forever, name="maw-webview-editor-server", daemon=True)
    worker.start()
    try:
        webview.start(gui=gui)
    finally:
        server.shutdown()
        worker.join()
