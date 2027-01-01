from pathlib import Path
import json
import tempfile
import unittest
import wave
from unittest import mock

from maw.postprocess_ocr import _resolve_video_path
from maw.script_recording_workflow import RecordingWorkflowError, load_recording_inputs
from maw.timestamp_alignment import TimestampAlignmentRequest, TimestampAlignmentError, run_timestamp_alignment


class SourceConfirmationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.project = self.root / "take.mosp"
        self.script = self.root / "script.txt"
        self.script.write_text("原文", encoding="utf-8")
        self.wrong = self.root / "take.wav"
        self.original = self.root / "original.wav"
        for i, path in enumerate((self.wrong, self.original)):
            with wave.open(str(path), "wb") as sound:
                sound.setparams((1, 2, 16000, 0, "NONE", ""))
                sound.writeframes(bytes([i, 0]) * 16000)
        self.records = [
            {"browser_media_reference": {"name": "take.wav", "needs_relink": True}},
        ]

    def write_source(self, metadata):
        project = {"media": self.wrong.name, "segments": [{"start": 0, "end": 900, "text": "原文"}], **metadata}
        self.project.write_text(json.dumps(project), encoding="utf-8")

    def test_launcher_distinguishes_an_automatic_path_from_a_user_choice(self):
        from types import SimpleNamespace
        from maw.gui_web import LauncherApi, LauncherPaths

        self.write_source(self.records[0])
        paths = LauncherPaths(root=self.root, env_path=self.root / "unused", launcher_html=self.root / "launcher.html")
        api = LauncherApi(paths=paths, window_getter=lambda: None)
        with (
            mock.patch.object(api, "_local_runtime_status", return_value=SimpleNamespace(ready=True, python_path="python")),
            mock.patch("maw.gui_web.effective_config", return_value=SimpleNamespace(model_cache_root="")),
            mock.patch("maw.gui_web.inspect_alignment_model", return_value=SimpleNamespace(status="ready", installed=True)),
            mock.patch("maw.gui_web.run_timestamp_alignment_in_runtime", return_value={"artifact": {}, "report": {}}) as worker,
        ):
            request = {"modelId": "qwen", "projectPath": str(self.project), "mediaPath": str(self.original)}
            api.run_timestamp_alignment({**request, "mediaPathAuto": True})
            self.assertIsNone(worker.call_args.kwargs["media_path"])
            api.run_timestamp_alignment({**request, "mediaPathAuto": False})
            self.assertEqual(worker.call_args.kwargs["media_path"], self.original)

    def test_timestamp_does_not_open_an_unconfirmed_recording(self):
        for metadata in self.records:
            self.write_source(metadata)
            with self.subTest(metadata=metadata), mock.patch("maw.timestamp_alignment.align_project") as align:
                with self.assertRaisesRegex(TimestampAlignmentError, "选择"):
                    run_timestamp_alignment(TimestampAlignmentRequest(self.project, None, None, "test"))
                align.assert_not_called()

    def test_selected_recording_is_retained_in_the_timestamp_output_only(self):
        from maw.postprocess_io import read_project
        for metadata in self.records:
            self.write_source(metadata)
            before = self.project.read_bytes()
            with self.subTest(metadata=metadata), mock.patch("maw.timestamp_alignment.align_project") as align:
                align.return_value.failed_segments = 0
                align.return_value.warnings = ()
                artifact, _ = run_timestamp_alignment(
                    TimestampAlignmentRequest(self.project, None, self.original, "test", output_mode="json")
                )
                result = read_project(artifact.project_path)
                self.assertEqual((artifact.project_path.parent / result["media"]).resolve(), self.original)
                self.assertNotIn("browser_media_reference", result)
                self.assertFalse(result.get("media_metadata", {}).get("source_confirmation_required"))
                self.assertEqual(self.project.read_bytes(), before)

    def test_recording_review_requires_explicit_original_even_with_a_namesake(self):
        for metadata in self.records:
            self.write_source(metadata)
            with self.subTest(metadata=metadata):
                with self.assertRaisesRegex(RecordingWorkflowError, "选择"):
                    load_recording_inputs(self.project, self.script)
                loaded, _, media = load_recording_inputs(self.project, self.script, self.original)
                self.assertNotIn("browser_media_reference", loaded)
                self.assertFalse(loaded.get("media_metadata", {}).get("source_confirmation_required"))
                self.assertEqual(Path(loaded["media"]), self.original)
                self.assertEqual(media, self.original)

    def test_ocr_does_not_use_a_namesake_or_launcher_fallback(self):
        wrong = self.root / "take.mp4"
        original = self.root / "original.mp4"
        wrong.touch()
        original.touch()
        for metadata in self.records:
            data = {"media": wrong.name, **metadata}
            with self.subTest(metadata=metadata):
                with self.assertRaisesRegex(ValueError, "选择"):
                    _resolve_video_path(None, wrong, data, self.project)
                self.assertEqual(_resolve_video_path(original, wrong, data, self.project), original)

    def test_verified_browser_filename_is_used_without_trimming(self):
        from maw.media import browser_media_sample
        original = self.root / " take.mp4"
        original.write_bytes(b"original")
        (self.root / "take.mp4").write_bytes(b"namesake")
        data = {"media": original.name, "browser_media_reference": {"name": original.name, **browser_media_sample(original)}}
        self.assertEqual(_resolve_video_path(None, None, data, self.project), original)
