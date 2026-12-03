from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock
from urllib.error import URLError
from urllib.request import urlopen

import maw_gui
from maw.editor_webview import EditorAlreadyOpenError, editor_instance, run_editor_window
from maw.gui_web import LauncherApi, LauncherPaths
from maw.launcher_recent import RecentProjects
from tests.compact_assertions import CompactContainerAssertions
from tests.test_local_editor_server import server_editor


class EditorWebviewTests(CompactContainerAssertions, unittest.TestCase):
    def test_two_servers_cannot_overwrite_a_newer_project_from_a_stale_binding(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": directory}):
            path = Path(directory) / "shared.mosp"
            make_project = server_editor.make_project
            original = make_project([{"id": "cue", "start": 0, "end": 100, "text": "original"}])
            path.write_text(json.dumps(original), encoding="utf-8")
            args = (path, None, None)
            first = server_editor.load_project(*args, no_waveform=True, peaks_per_second=1)
            second = server_editor.load_project(*args, no_waveform=True, peaks_per_second=1)
            with (
                server_editor.EditorServer(("127.0.0.1", 0), first) as browser,
                server_editor.EditorServer(("127.0.0.1", 0), second) as desktop,
            ):
                edited = make_project([{"id": "cue", "start": 0, "end": 100, "text": "browser edit"}])
                browser.save_project(edited)
                latest = path.read_bytes()
                with self.assertRaises(server_editor.ProjectBindingChangedError):
                    desktop.save_project(original)
                self.assertEqual(path.read_bytes(), latest)
                desktop.save_project(original, "separate.mosp")
                browser.save_project(edited)  # Its own previous write is the new baseline.

    def test_two_servers_update_only_their_own_settings_fields(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "settings.json"
            blank = server_editor.load_blank_project(None)
            with (
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as browser,
                server_editor.EditorServer(("127.0.0.1", 0), blank, settings_path=path) as desktop,
            ):
                browser.set_auto_open_last_project(False)
                browser.save_workspace("Browser", {"navigation": {}}, overwrite=False)
                desktop.remember_project(root / "desktop.mosp")
                desktop.save_workspace("Desktop", {"navigation": {}}, overwrite=False)
                browser.remember_project(root / "browser.mosp")
                saved = server_editor.read_server_settings(path)
                self.assertFalse(saved.auto_open_last_project)
                self.assertEqual(set(saved.saved_workspaces), {"Browser", "Desktop"})
                self.assertEqual([project.name for project in saved.recent_projects], ["browser.mosp", "desktop.mosp"])

    def test_webview_updates_launcher_history_after_project_load_if_enabled(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": directory}):
            root = Path(directory)
            project = root / "project.mosp"
            project.write_text(json.dumps(server_editor.make_project([])), encoding="utf-8")
            history = RecentProjects(root / "launcher-recent-projects.json")

            def start(server: server_editor.EditorServer, _lang: str) -> None:
                self.assertEqual(history.get()["entries"], [])
                self.assertTrue(server.start_project_load())
                server.startup_thread.join(timeout=5)
                self.assertEqual(server.startup_status, "ready")

            args = ["--desktop-editor", "--no-waveform", str(project)]
            with mock.patch("maw.editor_webview.run_editor_window", side_effect=start):
                history.update({"action": "enabled", "enabled": False})
                self.assertEqual(maw_gui.main(args), 0)
                self.assertEqual(history.get()["entries"], [])
                history.update({"action": "enabled", "enabled": True})
                self.assertEqual(maw_gui.main(args), 0)
            self.assertEqual([entry["path"] for entry in history.get()["entries"]], [str(project)])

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
        platforms = SimpleNamespace(winforms=SimpleNamespace(renderer="edgechromium"))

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
        ), mock.patch.dict(sys.modules, {"webview": view, "webview.platforms": platforms}), mock.patch("webbrowser.open") as browser:
            previous = Path(temp) / "previous.mosp"
            previous.touch()
            server_editor.write_server_settings(
                server_editor.default_settings_path(),
                server_editor.ServerSettings(recent_projects=(server_editor.RecentProject(previous, previous.name),)),
            )
            self.assertEqual(maw_gui.main(["--desktop-editor", "--blank", "--lang", "en"]), 0)
            browser.assert_not_called()

        kwargs = view.create_window.call_args.kwargs
        self.assertTrue(kwargs["confirm_close"])
        self.assertNotIn("js_api", kwargs)
        self.assertTrue(view.settings["ALLOW_DOWNLOADS"])
        with self.assertRaises(URLError), urlopen(kwargs["url"], timeout=1):
            self.fail("Server survived the Editor window")

    def test_windows_rejects_mshtml_before_creating_a_window(self) -> None:
        view = SimpleNamespace(create_window=mock.Mock(), start=mock.Mock())
        platforms = SimpleNamespace(winforms=SimpleNamespace(renderer="mshtml"))
        with mock.patch("maw.editor_webview.sys.platform", "win32"), mock.patch.dict(
            sys.modules, {"webview": view, "webview.platforms": platforms},
        ):
            with self.assertRaisesRegex(RuntimeError, "WebView2.*browser"):
                run_editor_window(mock.Mock(), "en")
        view.create_window.assert_not_called()
        view.start.assert_not_called()

    def test_launcher_opt_in_spawns_detached_editor_with_selected_project_and_media(self) -> None:
        with mock.patch("maw.gui_web.run_app") as launcher:
            self.assertEqual(maw_gui.main(["--webview-editor"]), 0)
            launcher.assert_called_once_with(debug=False, devtools=False, server_port=None, webview_editor=True)

        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            project = root / "project with spaces.mosp"
            media = root / "media with spaces.mp4"
            project.write_text("{}", encoding="utf-8")
            media.touch()
            paths = LauncherPaths(root=root, env_path=root / ".env", launcher_html=root / "launcher.html")
            payload = {"jsonPath": str(project), "mediaPath": str(media), "rememberMedia": True, "guiLang": "en"}
            with mock.patch("maw.gui_web._independent_app_child_environment", return_value={}), mock.patch(
                "maw.gui_web.subprocess.Popen",
            ) as popen:
                self.assertFalse(LauncherApi(paths=paths).open_webview_editor(payload)["ok"])
                api = LauncherApi(paths=paths, webview_editor=True)
                popen.return_value.poll.return_value = None
                popen.return_value.wait.return_value = 0
                self.assertEqual(api.open_webview_editor(payload), {"ok": True})
                self.assertEqual(api.open_webview_editor(payload)["code"], "webview_editor_already_open")
                popen.assert_called_once()
                command = popen.call_args.args[0]
                self.assertEqual(command[2:], [
                    "--desktop-editor", "--lang", "en", "--media", str(media.resolve()),
                    "--remember-media", "--", str(project.resolve()),
                ])
                popen.return_value.poll.return_value = 0
                self.assertEqual(api.open_webview_editor({"blank": True, "guiLang": "en"}), {"ok": True})
                self.assertEqual(popen.call_args.args[0][2:], ["--desktop-editor", "--lang", "en", "--blank"])

    def test_launcher_validates_project_and_media_before_spawning_webview(self) -> None:
        with tempfile.TemporaryDirectory() as temp, mock.patch("maw.gui_web.subprocess.Popen") as popen:
            root = Path(temp)
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), webview_editor=True)
            invalid = root / "invalid.mosp"
            invalid.write_text("[]", encoding="utf-8")
            unbound = root / "unbound.mosp"
            unbound.write_text("{}", encoding="utf-8")

            for path, field, code in [
                ("", "jsonPath", "server_project_required"),
                (root / "missing.mosp", "jsonPath", "json_not_found"),
                (invalid, "jsonPath", "server_project_unreadable"),
                (unbound, "serverMediaPath", "server_media_missing"),
            ]:
                with self.subTest(code=code):
                    result = api.open_webview_editor({"jsonPath": str(path)})
                    self.assertFalse(result["ok"])
                    self.assertEqual((result["field"], result["code"]), (field, code))
            popen.assert_not_called()

    def test_launcher_rejects_unsupported_explicit_media_and_keeps_valid_overrides(self) -> None:
        with tempfile.TemporaryDirectory() as temp, mock.patch(
            "maw.gui_web._independent_app_child_environment", return_value={},
        ), mock.patch("maw.gui_web.subprocess.Popen") as popen:
            root = Path(temp)
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), webview_editor=True)
            project = root / "project.mosp"
            project.write_text('{"media": "existing.wav"}', encoding="utf-8")
            (root / "existing.wav").touch()
            (root / "readme.txt").touch()
            payload = {"jsonPath": str(project), "rememberMedia": True}

            for name in ("readme.txt", "missing.mp4"):
                with self.subTest(media=name):
                    result = api.open_webview_editor({**payload, "mediaPath": str(root / name)})
                    self.assertFalse(result["ok"])
                    self.assertEqual((result["field"], result["code"]), ("serverMediaPath", "server_media_missing"))
            popen.assert_not_called()

            popen.return_value.poll.return_value = 0
            popen.return_value.wait.return_value = 0
            for name in ("override.wav", "convert.FLV"):
                with self.subTest(media=name):
                    media = root / name
                    media.touch()
                    result = api.open_webview_editor({**payload, "mediaPath": str(media)})
                    self.assertEqual(result, {"ok": True})
                    self.assertEqual(popen.call_args.args[0][-5:], [
                        "--media", str(media.resolve()), "--remember-media", "--", str(project.resolve()),
                    ])
            self.assertEqual(popen.call_count, 2)

    def test_missing_editor_bundle_writes_repair_instructions_without_a_console(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(
            os.environ, {"MAW_APP_DATA_ROOT": directory, "HOME": directory, "USERPROFILE": directory}, clear=True,
        ), mock.patch.dict(sys.modules, {"serve": server_editor}), mock.patch.object(
            server_editor, "ROOT", Path(directory),
        ), mock.patch.object(sys, "stderr", None), mock.patch.object(server_editor, "open_editor_server") as open_server:
            self.assertEqual(maw_gui.main(["--desktop-editor", "--blank"]), 1)
            open_server.assert_not_called()
            log, = (Path(directory) / "logs").glob("maw-*.log")
            diagnostics = log.read_text(encoding="utf-8")
            self.assertIn("[webview-editor]", diagnostics)
            self.assertIn("pnpm run build:editor", diagnostics)

    def test_native_window_exception_is_logged_without_a_console(self) -> None:
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(
            os.environ, {"MAW_APP_DATA_ROOT": directory},
        ), mock.patch.object(sys, "stderr", None), mock.patch(
            "maw.editor_webview.run_editor_window", side_effect=ModuleNotFoundError("native WebView unavailable"),
        ):
            with self.assertRaisesRegex(ModuleNotFoundError, "native WebView unavailable"):
                maw_gui.main(["--desktop-editor", "--blank"])
            log, = (Path(directory) / "logs").glob("maw-*.log")
            self.assertIn("native WebView unavailable", log.read_text(encoding="utf-8"))

    def test_launcher_reports_nonzero_editor_exit_asynchronously(self) -> None:
        release_editor = threading.Event()
        reported = threading.Event()
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), webview_editor=True)
            process = mock.Mock()
            process.poll.return_value = None

            def wait() -> int:
                return 1 if release_editor.wait(5) else 0

            def emit(event: dict[str, object]) -> None:
                api.pump.enqueue(event)
                reported.set()

            process.wait.side_effect = wait
            with mock.patch("maw.gui_web.subprocess.Popen", return_value=process), mock.patch.object(api, "_emit", side_effect=emit):
                try:
                    self.assertEqual(api.open_webview_editor({"blank": True, "requestId": "editor-request"}), {"ok": True})
                    self.assertFalse(reported.is_set())
                finally:
                    release_editor.set()
                self.assertTrue(reported.wait(5))
            self.assertEqual(api.pump.events, [{
                "type": "webviewEditorExited", "exitCode": 1, "requestId": "editor-request",
            }])
