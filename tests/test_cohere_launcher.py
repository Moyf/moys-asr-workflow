"""Launcher contract for the optional, two-interpreter Nano → Qwen pipeline."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from maw.gui_config import provider_by_id
from maw.gui_web import PreflightError, _request_from_payload
from maw.gui_workflow import _child_environment, build_transcribe_command
from maw.local_models import inspect_local_model, prepare_local_model


ENGINE = "cohere-transcribe-nano"
MODEL = next(model for model in provider_by_id("local").models if model.id == ENGINE)


class CohereLauncherTests(unittest.TestCase):
    def test_model_selection_is_offline_and_distinguishes_both_runtimes_and_weights(self):
        nano = SimpleNamespace(ready=True, python_path="nano-python", detail="")
        shared = SimpleNamespace(ready=False, python_path="qwen-python", detail="")
        with (
            patch("maw.local_models.sys.platform", "win32"),
            patch("maw.local_models.managed_runtime_status", return_value=shared),
            patch("maw.cohere_runtime.cached_nano_model", return_value="") as cached,
            patch("maw.local_models.find_alignment_model_path", return_value=None) as aligner,
            patch("maw.cohere_runtime.prepare_nano_model") as download,
        ):
            missing = inspect_local_model(MODEL, runtime_status=nano)
            self.assertEqual(missing.status, "runtime_missing")
            self.assertIn("共享", missing.detail)
            shared.ready = True
            self.assertEqual(inspect_local_model(MODEL, runtime_status=nano).status, "missing")
            cached.return_value = "nano-weights"
            partial = inspect_local_model(MODEL, runtime_status=nano)
            self.assertEqual(partial.status, "partial")
            self.assertIn("Qwen3-ForcedAligner", partial.detail)
            aligner.return_value = "qwen-weights"
            installed = inspect_local_model(MODEL, runtime_status=nano)
            self.assertTrue(installed.installed)
            self.assertEqual(installed.runtime_python, "qwen-python")
            self.assertEqual(installed.path, "nano-weights")
            download.assert_not_called()

    def test_preparation_reuses_existing_nano_and_only_fetches_missing_aligner(self):
        with (
            patch("maw.local_models.sys.platform", "win32"),
            patch("maw.local_models.managed_runtime_status", return_value=SimpleNamespace(ready=True, python_path="python")),
            patch("maw.cohere_runtime.cached_nano_model", return_value="nano-weights"),
            patch("maw.cohere_runtime.prepare_nano_model") as nano_download,
            patch("maw.local_models.find_alignment_model_path", side_effect=[None, None, "qwen-weights"]),
            patch("maw.local_models.prepare_alignment_model_in_runtime") as aligner_download,
        ):
            event = Event()
            self.assertTrue(prepare_local_model(MODEL, model_cache_root="cache", cancel_event=event).installed)
            nano_download.assert_not_called()
            self.assertIs(aligner_download.call_args.kwargs["cancel_event"], event)
            self.assertEqual(aligner_download.call_args.kwargs["model_id"], "qwen3-forced-aligner-0.6b")
            self.assertEqual(aligner_download.call_args.kwargs["model_cache_root"], "cache")

    def test_gui_launches_qwen_and_passes_nano_only_to_the_recognition_child(self):
        ready = SimpleNamespace(status="installed", runtime_python="qwen-python", path="nano-weights")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            media = root / "sample.wav"
            media.touch()
            payload = {"providerId": "local", "modelId": ENGINE, "language": "zh",
                       "mediaPath": str(media), "srtPath": str(root / "output.srt"), "device": "cuda",
                       "alignmentModel": "firered-asr2-ctc", "forcedAligner": "not-the-shared-aligner"}
            with (
                patch("maw.gui_web.sys.platform", "win32"),
                patch("maw.gui_web.inspect_local_model", return_value=ready),
                patch("maw.gui_web.find_alignment_model_path", return_value=Path("qwen-weights")),
            ):
                request = _request_from_payload(payload, root / ".env")
                command = build_transcribe_command(request, frozen=False)
                self.assertEqual(command[0], "qwen-python")
                for flag, expected in [("--language", "zh"), ("--model-path", "nano-weights"), ("--forced-aligner", "qwen-weights")]:
                    self.assertEqual(command[command.index(flag) + 1], expected)
                self.assertNotIn("--alignment-model", command)
                with self.assertRaises(PreflightError):
                    _request_from_payload({**payload, "device": "cpu"}, root / ".env")
            with (
                patch("maw.local_runtime.runtime_python_path", return_value=Path("isolated-nano-python")),
                patch("maw.gui_workflow.default_runtime_root", return_value=root / "shared") as shared,
            ):
                environment = _child_environment({}, "", provider="local", engine=ENGINE)
                self.assertEqual(environment["MAW_COHERE_PYTHON"], "isolated-nano-python")
                shared.assert_called_once_with("")
