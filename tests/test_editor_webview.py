from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.error import URLError
from urllib.request import urlopen

import maw_gui
from maw.editor_webview import EditorAlreadyOpenError, editor_instance
from maw.gui_web import LauncherApi, LauncherPaths


class EditorWebviewTests(unittest.TestCase):
    def test_existing_editor_lock_rejects_second_launch_and_allows_reopen(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "editor.lock"
            with editor_instance(path):
                with self.assertRaises(EditorAlreadyOpenError), editor_instance(path):
                    self.fail("Second editor acquired the lock")
            with editor_instance(path):
                self.assertTrue(path.exists())

    def test_webview_entry_serves_the_real_editor_without_a_browser_or_native_bridge(self) -> None:
        window = mock.Mock()
        view = SimpleNamespace(settings={}, create_window=mock.Mock(return_value=window), start=mock.Mock())

        def start(**_kwargs: object) -> None:
            url = view.create_window.call_args.kwargs["url"]
            self.assertRegex(url, r"^http://127\.0\.0\.1:\d+/\?lang=en&maw-webview=1$")
            status_url = url.split("?", 1)[0] + "api/startup-status"
            with urlopen(status_url, timeout=3) as response:
                self.assertEqual(json.load(response)["status"], "ready")
            with urlopen(url, timeout=10) as response:
                self.assertEqual(response.status, 200)

        view.start.side_effect = start
        with tempfile.TemporaryDirectory() as temp, mock.patch.dict(
            os.environ, {"MAW_APP_DATA_ROOT": temp},
        ), mock.patch.dict(sys.modules, {"webview": view}), mock.patch("webbrowser.open") as browser:
            self.assertEqual(maw_gui.main(["--desktop-editor", "--blank", "--lang", "en"]), 0)
            browser.assert_not_called()

        kwargs = view.create_window.call_args.kwargs
        self.assertTrue(kwargs["confirm_close"])
        self.assertNotIn("js_api", kwargs)
        self.assertTrue(view.settings["ALLOW_DOWNLOADS"])
        with self.assertRaises(URLError), urlopen(kwargs["url"], timeout=1):
            self.fail("Server survived the Editor window")

    def test_launcher_opt_in_spawns_detached_editor_with_selected_project_and_media(self) -> None:
        with mock.patch("maw.gui_web.run_app") as launcher:
            self.assertEqual(maw_gui.main(["--webview-editor"]), 0)
            launcher.assert_called_once_with(debug=False, devtools=False, server_port=None, webview_editor=True)

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = root / "project with spaces.mosp"
            media = root / "media with spaces.mp4"
            project.touch()
            media.touch()
            paths = LauncherPaths(root=root, env_path=root / ".env", launcher_html=root / "launcher.html")
            payload = {"jsonPath": str(project), "mediaPath": str(media), "rememberMedia": True, "guiLang": "en"}
            with mock.patch("maw.gui_web._independent_app_child_environment", return_value={}), mock.patch(
                "maw.gui_web.subprocess.Popen",
            ) as popen:
                self.assertFalse(LauncherApi(paths=paths).open_webview_editor(payload)["ok"])
                api = LauncherApi(paths=paths, webview_editor=True)
                popen.return_value.poll.return_value = None
                self.assertEqual(api.open_webview_editor(payload), {"ok": True})
                self.assertEqual(api.open_webview_editor(payload)["code"], "webview_editor_already_open")
                popen.assert_called_once()
                command = popen.call_args.args[0]
                self.assertEqual(command[2:], [
                    "--desktop-editor", "--lang", "en", "--media", str(media.resolve()),
                    "--remember-media", "--", str(project.resolve()),
                ])
