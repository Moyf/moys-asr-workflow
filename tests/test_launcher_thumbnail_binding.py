from __future__ import annotations

import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

from maw.gui_web import LauncherApi, LauncherPaths


class LauncherThumbnailBindingTests(unittest.TestCase):
    def test_explicit_project_never_silently_reuses_another_editors_media(self):
        self._assert_refused({"service": "maw-starlight-editor"}, "server_media_busy")

    def test_untagged_older_editor_is_an_unrelated_listener(self):
        self._assert_refused({}, "server_port_occupied")

    def _assert_refused(self, identity, expected_code):
        class ExistingEditor(BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps({"ok": True, "status": "ready", "stage": "ready",
                                   "progress": 100, "error": "", **identity}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args):
                pass

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            paths = LauncherPaths(root=root, env_path=root / "unused.env", launcher_html=root / "launcher.html")
            api = LauncherApi(paths=paths, window_getter=lambda: None)
            server = ThreadingHTTPServer(("127.0.0.1", 0), ExistingEditor)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                port = server.server_address[1]
                with mock.patch("maw.gui_web.popen_process_tree") as spawn:
                    result = api.start_server({"jsonPath": str(root / "new-project.mosp"), "port": port})
                    self.assertFalse(result["ok"])
                    self.assertEqual(result["code"], expected_code)
                    self.assertNotIn("url", result)
                    spawn.assert_not_called()
                    # Without a selected project, the launcher must not reuse that server either.
                    existing = api.start_server({"port": port})
                    self.assertFalse(existing["ok"])
                    self.assertEqual(existing["code"], "server_project_required")
                    self.assertNotIn("url", existing)
                    spawn.assert_not_called()
            finally:
                server.shutdown()
                thread.join(3)
                server.server_close()
