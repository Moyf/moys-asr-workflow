"""1.x and Starlight must not act on one another's settings or live editor."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from unittest import mock

from maw import app_paths, cli, gui_web, starlight
from maw.recent_projects import load_recent_projects


class StarlightCoexistTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.old = self.root / "MAW"
        self.old.mkdir()
        self.preview = self.root / "MAW-Starlight"
        self.installed = self.root / "Programs" / "MAW-Starlight"
        self.installed.mkdir(parents=True)
        self.enterContext(mock.patch.object(app_paths.sys, "platform", "win32"))
        self.enterContext(mock.patch.object(app_paths.sys, "frozen", True, create=True))
        self.enterContext(mock.patch.object(app_paths.sys, "executable", str(self.installed / "MAW-Starlight.exe")))
        self.enterContext(mock.patch.dict(os.environ, {"LOCALAPPDATA": str(self.root)}, clear=True))

    def test_installed_does_not_reuse_generic_overrides_or_portable_file(self) -> None:
        os.environ.update(MAW_APP_DATA_ROOT=str(self.old), MAW_ENV_FILE=str(self.old / ".env"))
        (self.installed / ".env").write_text("MAW_GUI_LANG=zh\n", encoding="utf-8")
        self.assertEqual(app_paths.default_app_data_root(), self.preview)
        self.assertEqual(app_paths.default_env_path(), self.preview / ".env")
        self.assertEqual(app_paths.default_log_directory(), self.preview / "logs")
        self.assertFalse(self.preview.exists())

    def test_installed_profile_refuses_a_hard_link_to_old_preferences(self) -> None:
        self.assertTrue(starlight.profile_is_separate())
        self.preview.mkdir()
        old = self.old / ".env"
        old.write_text("MAW_GUI_LANG=zh", encoding="utf-8")
        (self.preview / ".env").hardlink_to(old)
        self.assertFalse(starlight.profile_is_separate())
        self.assertEqual(old.read_text("utf-8"), "MAW_GUI_LANG=zh")

    def test_portable_retains_adjacent_file_and_explicit_profile(self) -> None:
        os.environ["MAW_APP_DATA_ROOT"] = str(self.root / "custom")
        adjacent = self.installed / ".env"
        adjacent.write_text("MAW_GUI_LANG=zh", encoding="utf-8")
        exe = self.installed / "MAW-Starlight-Portable.exe"
        with mock.patch.object(app_paths.sys, "executable", str(exe)):
            self.assertFalse(app_paths.installed_preview())
            self.assertEqual(app_paths.default_app_data_root(), self.root / "custom")
            self.assertEqual(app_paths.default_env_path(), adjacent)

    def test_new_profile_does_not_open_legacy_projects(self) -> None:
        for directory in (self.old, self.root / "Moy" / "moys-asr-workflow"):
            directory.mkdir(parents=True, exist_ok=True)
            (directory / "server-editor-settings.json").write_text(
                json.dumps({"recent_projects": [{"path": "unrelated.mosp"}]}), encoding="utf-8",
            )
        self.assertEqual(load_recent_projects(), [])
        self.assertFalse(self.preview.exists())

    def test_import_is_explicit_appearance_only_and_never_overwrites(self) -> None:
        legacy = self.old / ".env"
        contents = ("MAW_GUI_LANG=en\nMAW_GUI_THEME=dark\nMAW_GUI_SHOW_RARE_LANGS=true\n"
                    "PRIVATE_VALUE=never-copy\nMODEL_ROOT=unrelated\n")
        legacy.write_text(contents, encoding="utf-8", newline="\n")
        preview = app_paths.default_env_path()
        self.assertFalse(preview.exists())
        self.assertTrue(starlight.import_appearance())
        self.assertEqual(preview.read_text(encoding="utf-8"), contents.partition("PRIVATE_VALUE")[0])
        preview.write_text("new-user-preference", encoding="utf-8")
        self.assertFalse(starlight.import_appearance())
        self.assertEqual(preview.read_text(encoding="utf-8"), "new-user-preference")
        self.assertEqual(legacy.read_bytes(), contents.encode())

    def test_import_rejects_arbitrary_values_and_portable_mode(self) -> None:
        legacy = self.old / ".env"
        legacy.write_text("MAW_GUI_LANG=not-language\nMAW_GUI_THEME=dark;other\n", encoding="utf-8")
        self.assertFalse(starlight.import_appearance())
        self.assertFalse(self.preview.exists())
        legacy.write_text("MAW_GUI_LANG=en\n", encoding="utf-8")
        with mock.patch.object(app_paths.sys, "executable", str(self.installed / "MAW.exe")):
            self.assertFalse(starlight.import_appearance())
        self.assertFalse(self.preview.exists())

    def test_frozen_mac_app_uses_its_own_data_instead_of_generic_overrides(self) -> None:
        os.environ.update(MAW_APP_DATA_ROOT=str(self.old), MAW_ENV_FILE=str(self.old / ".env"))
        exe = self.root / "MAW-Starlight.app" / "Contents" / "MacOS" / "MAW"
        with mock.patch.object(app_paths.sys, "platform", "darwin"), \
                mock.patch.object(app_paths.sys, "executable", str(exe)), \
                mock.patch.object(app_paths.Path, "home", return_value=self.root):
            expected = self.root / "Library" / "Application Support" / "MAW-Starlight"
            self.assertEqual(app_paths.default_app_data_root(), expected)
            self.assertEqual(app_paths.default_env_path(), expected / ".env")


class EditorIsolationTests(unittest.TestCase):
    def test_frozen_launcher_passes_open_with_path_and_ephemeral_port_to_editor(self) -> None:
        import maw_gui

        args = ["--port", "0", "--", r"D:\work files\工程.mosp"]
        with mock.patch.object(maw_gui, "_run_internal_serve", return_value=0) as serve:
            self.assertEqual(maw_gui.main(["--serve", *args]), 0)
            serve.assert_called_once_with(args)

    def test_no_reuse_or_shutdown_of_live_1x_editor(self) -> None:
        posts = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"ok":true,"status":"ready","service":"maw-editor"}')

            def do_POST(self) -> None:  # noqa: N802
                posts.append(self.path)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"ok":true,"service":"maw-editor"}')

            def log_message(self, *args: object) -> None:
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{server.server_port}/"
                with mock.patch.object(gui_web, "_listening_process_id", return_value=42), \
                        mock.patch.object(gui_web, "_process_command_line", return_value='"Z:\\MAW.exe" --serve'), \
                        mock.patch.object(gui_web.subprocess, "run") as run:
                    running = gui_web._is_editor_listener(url, server.server_port)
                    stopped = cli._request_server_shutdown(server.server_port)
                    externally_stopped = gui_web._stop_external_maw_server(server.server_port)
                    self.assertFalse(running)
                    self.assertFalse(stopped)
                    self.assertFalse(externally_stopped)
                    self.assertEqual(posts, [])
                    run.assert_not_called()
            finally:
                server.shutdown()
                thread.join(2)

    def test_server_default_does_not_collide_with_1x(self) -> None:
        self.assertEqual(cli.DEFAULT_SERVER_PORT, 8350)
        self.assertEqual(gui_web._port({}), 8350)
