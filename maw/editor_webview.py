"""Experimental standalone window for the existing loopback editor."""

from __future__ import annotations

import errno
import os
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread


class EditorAlreadyOpenError(RuntimeError):
    pass


@contextmanager
def editor_instance(path: Path) -> Iterator[None]:
    """One experimental Editor per app-data root; the OS releases the lock on exit."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt

                # Windows can lock a byte beyond EOF; never truncate or unlink the lock file.
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            if error.errno not in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                raise
            raise EditorAlreadyOpenError("编辑器已打开，请先保存并关闭现有窗口。") from error
        yield


def run_editor_window(server: ThreadingHTTPServer, lang: str) -> None:
    import webview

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
        webview.start(gui="edgechromium" if sys.platform == "win32" else None)
    finally:
        server.shutdown()
        worker.join()
