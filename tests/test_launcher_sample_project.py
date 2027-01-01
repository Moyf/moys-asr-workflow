from __future__ import annotations

import tempfile
import unittest
import socket
import threading
from pathlib import Path
from unittest import mock

from maw.gui_web import LauncherApi, LauncherPaths
from maw.postprocess_io import read_project


ROOT = Path(__file__).resolve().parents[1]
SAMPLE = ROOT / "assets" / "sample-project"


class LauncherSampleProjectTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.app_data = Path(directory.name)
        paths = LauncherPaths(ROOT, self.app_data / "test.env", ROOT / "web" / "launcher" / "index.html")
        self.api = LauncherApi(paths=paths)
        self.api._trusted_launcher_source = lambda: True

    def test_opens_temporary_copy_with_builtin_media_and_cleans_up(self) -> None:
        original = (SAMPLE / "sample.mosp").read_bytes()
        legacy = self.app_data / "sample-projects" / "maw-sample-old" / "sample.mosp"
        legacy.parent.mkdir(parents=True)
        legacy.write_text("old user edits", encoding="utf-8")
        with (
            mock.patch("maw.gui_web.default_app_data_root", return_value=self.app_data),
            mock.patch.object(self.api, "_start_server", return_value={"ok": True, "url": "http://127.0.0.1:9876/?lang=en"}) as start,
        ):
            first = self.api.start_sample_project({"port": 9876, "guiLang": "en", "mediaPath": "ignored.mp4"})
            project = Path(str(first["projectPath"]))
            start.assert_called_once_with({"jsonPath": str(project), "mediaPath": str(project.parent / "sample.mp4"),
                                           "port": 9876, "guiLang": "en"}, replace_running=False, sample_session=True)
            self.assertEqual((project.parent / "sample.mp4").read_bytes(), (SAMPLE / "sample.mp4").read_bytes())
            data = read_project(project)
            self.assertTrue(all(cue["items"] for cue in data["segments"]))
            self.api._stop_owned_server()
            self.assertFalse(project.exists())
            second = self.api.start_sample_project({"port": 9876})
        self.assertNotEqual(first["projectPath"], second["projectPath"])
        self.assertEqual(Path(str(second["projectPath"])).read_bytes(), original)
        self.assertFalse(project.exists())
        self.api._stop_owned_server()
        self.assertEqual(legacy.read_text(encoding="utf-8"), "old user edits")
        self.assertEqual((SAMPLE / "sample.mosp").read_bytes(), original)

    def test_shutdown_does_not_block_gui_during_server_start(self) -> None:
        entered = threading.Event()
        release = threading.Event()

        def hold_start_lock() -> None:
            with self.api._stop_server_lock:
                entered.set()
                release.wait(5)

        worker = threading.Thread(target=hold_start_lock, daemon=True)
        worker.start()
        try:
            self.assertTrue(entered.wait(2))
            with mock.patch.object(self.api, "_emit") as emit:
                self.assertIs(self.api.shutdown(), False)
                emit.assert_called_once_with({"type": "editorShutdownPending"})
            self.assertFalse(self.api._editor_quitting)
            self.assertTrue(worker.is_alive(), "shutdown must not wait for the start lock")
        finally:
            release.set()
            worker.join(2)

    def test_sample_trust_lookup_precedes_start_lock(self) -> None:
        observed = []

        def check_source() -> bool:
            def probe() -> None:
                acquired = self.api._stop_server_lock.acquire(blocking=False)
                observed.append(acquired)
                if acquired:
                    self.api._stop_server_lock.release()

            worker = threading.Thread(target=probe, daemon=True)
            worker.start()
            worker.join(2)
            return False

        self.api._trusted_launcher_source = check_source
        result = self.api.start_sample_project({})
        self.assertEqual(observed, [True])
        self.assertEqual(result["code"], "sample_project_unavailable")

    def test_start_exception_releases_temporary_copy(self) -> None:
        with mock.patch.object(self.api, "_start_server", side_effect=OSError("log unavailable")) as start:
            result = self.api.start_sample_project({})
        self.assertEqual(result["code"], "sample_project_unavailable")
        self.assertFalse(Path(start.call_args.args[0]["jsonPath"]).parent.exists())

    def test_shutdown_discards_owned_temporary_sample_and_rejects_late_launch(self) -> None:
        with mock.patch.object(self.api, "_start_server", return_value={"ok": True}):
            result = self.api.start_sample_project({})
        self.assertTrue(result["ok"], result)
        project = Path(result["projectPath"])
        process = mock.Mock()
        process.poll.return_value = None
        self.api.server_process = process
        with (
            mock.patch("maw.gui_web.terminate_process_tree") as terminate,
            mock.patch("maw.gui_web.release_process_tree"),
        ):
            self.api.shutdown()
        terminate.assert_called_once_with(process)
        self.assertFalse(project.parent.exists())
        with mock.patch.object(self.api, "_start_server") as start:
            self.assertFalse(self.api.start_sample_project({})["ok"])
            self.assertFalse(self.api.start_server({"allowBlank": True})["ok"])
            start.assert_not_called()

    def test_burn_and_explicit_files_survive_sample_cleanup(self) -> None:
        from maw.gui_web import _pick_burn_target

        directory = self.app_data / "session"
        directory.mkdir()
        with (
            mock.patch("maw.gui_web.tempfile.mkdtemp", return_value=str(directory)),
            mock.patch.object(self.api, "_start_server", return_value={"ok": True}),
        ):
            self.api.start_sample_project({})
        source = directory / "sample.mp4"
        window = mock.Mock()
        window.create_file_dialog.return_value = None
        _pick_burn_target(window, "output.mp4", source, "en", api=self.api)
        self.assertNotEqual(Path(window.create_file_dialog.call_args.kwargs["directory"]), directory)
        for name in ("output.mp4", "kept.mosp"):
            (directory / name).write_bytes(b"user export")
        replacement = directory / "different.mosp"
        replacement.write_bytes(b"external changes")
        replacement.replace(directory / "sample.mosp")
        self.api._stop_owned_server()
        self.assertFalse(source.exists())
        self.assertEqual((directory / "sample.mosp").read_bytes(), b"external changes")
        for name in ("output.mp4", "kept.mosp"):
            self.assertEqual((directory / name).read_bytes(), b"user export")

    def test_running_editor_is_left_untouched(self) -> None:
        process = mock.Mock()
        process.poll.return_value = None
        self.api.server_process = process
        with mock.patch.object(self.api, "_start_server") as start:
            result = self.api.start_sample_project({})
        self.assertEqual(result["code"], "sample_project_editor_active")
        self.assertIs(self.api.server_process, process)
        start.assert_not_called()
        process.terminate.assert_not_called()
        self.assertFalse((self.app_data / "sample-projects").exists())

    def test_failed_start_does_not_keep_failed_copy(self) -> None:
        with (
            mock.patch("maw.gui_web.default_app_data_root", return_value=self.app_data),
            mock.patch.object(self.api, "_start_server", return_value={"ok": False, "code": "server_media_busy"}) as start,
        ):
            result = self.api.start_sample_project({})
        self.assertEqual(result["code"], "server_media_busy")
        self.assertFalse(Path(start.call_args.args[0]["jsonPath"]).parent.exists())
        self.assertFalse((self.app_data / "sample-projects").exists())

    def test_real_server_stop_and_reopen_discards_temporary_session(self) -> None:
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        with mock.patch.dict("os.environ", {"MAW_APP_DATA_ROOT": str(self.app_data)}):
            try:
                first = self.api.start_sample_project({"port": port})
                self.assertTrue(first.get("ok"), first)
                old_path = Path(str(first["projectPath"]))
                self.assertEqual(self.api.start_sample_project({"port": port})["code"], "sample_project_editor_active")
                self.assertTrue(self.api.stop_server({"port": port})["ok"])
                self.assertFalse(old_path.exists())
                second = self.api.start_sample_project({"port": port})
                self.assertTrue(second.get("ok"), second)
                new_path = Path(str(second["projectPath"]))
                self.assertNotEqual(old_path, new_path)
                self.assertEqual(new_path.read_bytes(), (SAMPLE / "sample.mosp").read_bytes())
            finally:
                self.api._stop_owned_server()
