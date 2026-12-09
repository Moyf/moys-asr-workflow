import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import patch

from maw import cohere_nano_download as transfer
from maw import cohere_runtime as runtime
from maw import local_runtime
from tests.compact_assertions import CompactContainerAssertions


class NanoRuntimeTests(CompactContainerAssertions, unittest.TestCase):
    def test_platform_guard_prevents_installation_or_cpu_fallback(self):
        with patch.object(sys, "platform", "linux"), patch.object(runtime.NANO, "install") as install:
            with self.assertRaisesRegex(local_runtime.LocalRuntimeError, "Windows x64"):
                local_runtime.install_local_runtime(engine=runtime.ENGINE)
            install.assert_not_called()

    def test_direct_cuda_install_rejects_failed_preflight_before_bootstrapping(self):
        with (
            patch.object(sys, "platform", "win32"),
            patch.object(runtime.platform, "machine", return_value="AMD64"),
            patch("maw.cohere_platform.cuda_fallback_reason", return_value="NVIDIA 驱动过旧"),
            patch.object(runtime, "default_runtime_root") as runtime_root,
            patch.object(runtime.NANO, "install") as install,
        ):
            with self.assertRaisesRegex(local_runtime.LocalRuntimeError, "NVIDIA 驱动过旧.*GGUF"):
                runtime.install_local_runtime()
            runtime_root.assert_not_called()
            install.assert_not_called()

    def test_cancellation_before_model_check_never_downloads(self):
        event = Event()
        event.set()
        with patch.object(runtime.NANO, "run") as run:
            with self.assertRaises(local_runtime.LocalRuntimeCancelled):
                runtime.prepare_nano_model("unused", cancel_event=event)
            run.assert_not_called()

    def test_runtime_paths_distinct_from_shared_and_moss(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, {
            "MAW_APP_DATA_ROOT": temp, "MAW_LOCAL_RUNTIME_ROOT": str(Path(temp) / "custom"),
            "MAW_MOSS_RUNTIME_ROOT": "", "MAW_COHERE_RUNTIME_ROOT": "",
        }), patch("maw.cohere_platform.backend", return_value="cuda"):
            root = local_runtime.default_runtime_root(runtime.ENGINE)
            self.assertEqual(Path(temp).resolve() / "custom-cohere-nano", root)
            self.assertTrue(local_runtime.runtime_python_path(engine=runtime.ENGINE).is_relative_to(root))
            for collides in ("custom", "custom/nested", "custom-moss"):
                with patch.dict(os.environ, {"MAW_COHERE_RUNTIME_ROOT": str(Path(temp) / collides)}):
                    with self.assertRaisesRegex(local_runtime.LocalRuntimeError, "分开"):
                        local_runtime.default_runtime_root(runtime.ENGINE)

    def test_transfer_pinned_checked_and_existing_file_reused(self):
        data = b"abc"
        with tempfile.TemporaryDirectory() as temp, patch.dict(transfer.FILES, {
            "model.safetensors": (len(data), hashlib.sha256(data).hexdigest())
        }, clear=True):
            root = Path(temp) / "model"
            with patch("urllib.request.urlopen", return_value=io.BytesIO(b"bad")):
                with self.assertRaisesRegex(ValueError, "integrity"):
                    transfer.download(root, Path(temp))
                self.assertFalse((root / "model.safetensors").exists())
            with patch("urllib.request.urlopen", return_value=io.BytesIO(data)) as get:
                transfer.download(root, Path(temp))
                transfer.download(root, Path(temp))
                self.assertEqual(1, get.call_count)
                self.assertIn("/resolve/" + transfer.REVISION + "/", get.call_args.args[0])

    def test_wrong_family_or_truncated_weights_not_ready(self):
        cfg = {"model_type": "cohere_asr_v2", "encoder_config": {"hidden_size": 768},
               "decoder_config": {"num_hidden_layers": 4}}
        with tempfile.TemporaryDirectory() as temp, patch.dict(transfer.FILES, {"model.safetensors": (2, "")}, clear=True):
            root = runtime._model_locations(temp)[0]
            root.mkdir(parents=True)
            (root / "config.json").write_text(json.dumps(cfg))
            (root / "model.safetensors").write_bytes(b"x")
            self.assertFalse(runtime.cached_nano_model(temp))
            (root / "model.safetensors").write_bytes(b"xx")
            self.assertEqual(str(root), runtime.cached_nano_model(temp))
            cfg["encoder_config"]["hidden_size"] = 1536
            (root / "config.json").write_text(json.dumps(cfg))
            self.assertFalse(runtime.cached_nano_model(temp))

    def test_nano_wheels_require_hashes_and_disable_index_fallback(self):
        lock = runtime.NANO.requirements_path().read_text(encoding="utf-8")
        self.assertIn("--no-index", lock.splitlines())
        requirements = [line for line in lock.splitlines() if line and not line.startswith(("#", "--"))]
        self.assertGreater(len(requirements), 30)
        for requirement in requirements:
            self.assertRegex(requirement, r" @ https://\S+\.whl --hash=sha256:[0-9a-f]{64}$")

    def test_frozen_worker_and_lock_are_lightweight_data(self):
        spec = (Path(__file__).resolve().parents[1] / "scripts/packaging/MAW.spec").read_text()
        with tempfile.TemporaryDirectory() as temp, patch.object(sys, "frozen", True, create=True), patch.object(
            sys, "_MEIPASS", temp, create=True
        ):
            for name in ("cohere_asr", "cohere_nano_worker", "cohere_nano_download", "cohere_runtime"):
                self.assertIn(f'(str(ROOT / "maw" / "{name}.py"), "local-runtime/maw")', spec)
                expected = Path(temp) / "local-runtime/maw" / f"{name}.py"
                self.assertEqual(expected, runtime.NANO.bundle_path("maw/" + name + ".py"))
            self.assertIn('"local-runtime/scripts/packaging"', spec)
            self.assertNotIn("model.safetensors", spec)
            # Never include CUDA/Torch or model weights in the default app.
            self.assertNotIn("cohere", (Path(__file__).resolve().parents[1] / "pyproject.toml").read_text().lower())


if __name__ == "__main__":
    unittest.main()
