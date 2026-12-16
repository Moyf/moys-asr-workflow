from __future__ import annotations

import os
import tempfile
import unittest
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
        patcher = mock.patch.dict(os.environ, {"MAW_APP_DATA_ROOT": str(self.app_data)})
        patcher.start()
        self.addCleanup(patcher.stop)
        paths = LauncherPaths(ROOT, self.app_data / "test.env", ROOT / "web" / "launcher" / "index.html")
        self.api = LauncherApi(paths=paths)
        self.api._trusted_launcher_source = lambda: True

    def test_opens_a_fresh_writable_copy_with_sibling_media(self) -> None:
        original = (SAMPLE / "sample.mosp").read_bytes()
        with (
            mock.patch("maw.gui_web.default_app_data_root", return_value=self.app_data),
            mock.patch.object(self.api, "_start_server", return_value={"ok": True, "url": "http://127.0.0.1:9876/?lang=en"}) as start,
        ):
            first = self.api.start_sample_project({"port": 9876, "guiLang": "en", "mediaPath": "ignored.mp4"})
            project = Path(str(first["projectPath"]))
            start.assert_called_once_with({"jsonPath": str(project), "port": 9876, "guiLang": "en"}, replace_running=False)
            media = project.parent / "sample.mp4"
            self.assertEqual(media.read_bytes(), (SAMPLE / media.name).read_bytes())
            self.assertEqual(self.api.check_server_media({"jsonPath": str(project)})["mediaPath"], str(media.resolve()))
            data = read_project(project)
            self.assertEqual(data["schema"], "moy.asr.project.v2")
            self.assertTrue(all(cue["items"] for cue in data["tracks"][0]["segments"]))
            project.write_text("local editing", encoding="utf-8")
            second = self.api.start_sample_project({"port": 9876})
        self.assertNotEqual(first["projectPath"], second["projectPath"])
        self.assertEqual(Path(str(second["projectPath"])).read_bytes(), original)
        self.assertEqual(project.read_text(encoding="utf-8"), "local editing")
        self.assertEqual((SAMPLE / "sample.mosp").read_bytes(), original)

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

    def test_blank_route_does_not_accept_any_project_path(self) -> None:
        with mock.patch.object(self.api, "_start_server", return_value={"ok": True}) as start:
            self.assertTrue(self.api.start_workbench_blank({"jsonPath": "unsafe.mosp", "port": 9876})["ok"])
        start.assert_called_once_with({"allowBlank": True, "port": 9876, "guiLang": "zh"}, replace_running=False)

    def test_failed_start_does_not_keep_failed_copy(self) -> None:
        with (
            mock.patch("maw.gui_web.default_app_data_root", return_value=self.app_data),
            mock.patch.object(self.api, "_start_server", return_value={"ok": False, "code": "server_media_busy"}),
        ):
            result = self.api.start_sample_project({})
        self.assertEqual(result["code"], "server_media_busy")
        self.assertEqual(list((self.app_data / "sample-projects").iterdir()), [])
