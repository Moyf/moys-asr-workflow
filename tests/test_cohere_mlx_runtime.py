import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from maw import cohere_mlx_runtime as runtime
from maw import cohere_mlx_worker as worker
from maw.runtimes.local_spec import LocalRuntimeCancelled, LocalRuntimeError


class CohereMlxRuntimeTests(unittest.TestCase):
    def test_unsupported_and_cancelled_never_spawn_installer(self):
        with patch.object(runtime, "_supported", return_value=False), patch.object(runtime, "_run") as run:
            self.assertFalse(runtime.managed_runtime_status().ready)
            with self.assertRaisesRegex(LocalRuntimeError, "macOS 14"):
                runtime.install_local_runtime()
            run.assert_not_called()
        event = Event()
        event.set()
        with patch.object(runtime, "_supported", return_value=True), patch.object(runtime, "_run") as run:
            with self.assertRaises(LocalRuntimeCancelled):
                runtime.install_local_runtime(cancel_event=event)
            run.assert_not_called()

    def test_install_verifies_before_ready_and_remains_separate(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(runtime, "default_app_data_root", return_value=Path(temp)), \
             patch.object(runtime, "_supported", return_value=True), patch.object(runtime.shutil, "which", return_value="/opt/bin/uv"):
            calls = []
            def fake_run(command, *_args):
                calls.append(command)
                if "venv" in command:
                    exe = runtime.runtime_python_path()
                    exe.parent.mkdir(parents=True)
                    exe.touch()
                elif "verify" in command:
                    self.assertFalse(runtime.managed_runtime_status().ready)
            with patch.object(runtime, "_run", side_effect=fake_run):
                status = runtime.install_local_runtime()
            self.assertTrue(status.ready)
            self.assertEqual(3, len(calls))
            self.assertIn("local-runtime-cohere-mlx", status.python_path)
            self.assertIn("--only-binary", calls[1])
            self.assertIn("-I", calls[2])

    def test_download_checks_digest_before_publishing_file(self):
        content = b"abc"
        with tempfile.TemporaryDirectory() as temp, patch.dict(worker.FILES, {
            "model.safetensors": (3, hashlib.sha256(content).hexdigest()),
        }, clear=True):
            scratch = Path(temp)
            target = scratch / "model"
            target.mkdir()
            with patch.object(worker.urllib.request, "urlopen", return_value=io.BytesIO(b"BAD")):
                with self.assertRaisesRegex(ValueError, "checksum"):
                    worker.download(target, scratch)
            self.assertFalse((target / "model.safetensors").exists())
            with patch.object(worker.urllib.request, "urlopen", return_value=io.BytesIO(content)) as urlopen:
                worker.download(target, scratch)
                worker.download(target, scratch)
                self.assertEqual(1, urlopen.call_count)
                self.assertIn(worker.REVISION, urlopen.call_args.args[0])

    def test_model_variant_and_extra_shard_guard(self):
        config = {"model_type": "cohere_asr_v2", "encoder_config": {"hidden_size": 768},
                  "decoder_config": {"num_hidden_layers": 4}}
        with tempfile.TemporaryDirectory() as temp, patch.dict(worker.FILES, {
            "model.safetensors": (2, ""),
        }, clear=True):
            target = Path(temp)
            (target / "config.json").write_text(json.dumps(config))
            (target / "model.safetensors").write_bytes(b"xx")
            self.assertTrue(runtime.is_nano_model(target))
            (target / "unexpected.safetensors").touch()
            self.assertFalse(runtime.is_nano_model(target))

    def test_worker_uses_true_text_and_absolute_ms_not_segment_estimates(self):
        upstream = SimpleNamespace(text="你漏好。", segments=[
            {"start": 0, "end": 1, "text": "不要从片段凑字",
             "words": [{"word": "你", "start": .018, "end": .103},
                       {"word": "好", "start": .206, "end": 1.008}]},
        ])
        expected = {"text": "你漏好。", "items": [
            {"text": "你", "start": 18, "end": 103}, {"text": "好", "start": 206, "end": 1000},
        ]}
        # A higher-level shared layer may reject text gaps. This adapter must
        # preserve the literal decoded text so the layer can see that gap.
        self.assertEqual(expected, worker.result_payload(upstream, 1000))
        upstream.segments[0]["words"][1]["end"] = 1.041
        with self.assertRaisesRegex(ValueError, "outside the audio"):
            worker.result_payload(upstream, 1000)
        upstream.segments[0]["words"][0]["start"] = float("nan")
        with self.assertRaisesRegex(ValueError, "invalid word"):
            worker.result_payload(upstream, 1000)


if __name__ == "__main__":
    unittest.main()
