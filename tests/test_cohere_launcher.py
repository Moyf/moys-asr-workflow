"""Launcher contract for the optional, two-interpreter Nano → Qwen pipeline."""
from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock, patch

from maw import cohere_platform, local_runtime
from maw.gui_config import provider_by_id
from maw.gui_web import PreflightError, _request_from_payload
from maw.gui_workflow import _child_environment, build_transcribe_command
from maw.local_models import inspect_local_model, prepare_local_model


ENGINE = "cohere-transcribe-nano"
MODEL = next(model for model in provider_by_id("local").models if model.id == ENGINE)


class CohereLauncherTests(unittest.TestCase):
    def test_old_nvidia_driver_routes_install_to_gguf_before_downloading_cuda(self):
        self.addCleanup(cohere_platform._cuda_fallback_reason.cache_clear)
        cohere_platform._cuda_fallback_reason.cache_clear()
        with (
            patch.object(cohere_platform.sys, "platform", "win32"),
            patch.object(cohere_platform.platform, "machine", return_value="AMD64"),
            patch.object(cohere_platform.shutil, "which", return_value="nvidia-smi"),
            patch.object(cohere_platform.subprocess, "check_output", side_effect=lambda args, **_: (
                "8.6, 576.80\n" if args[1] == "--query-gpu=compute_cap,driver_version" else "8.6\n"
            )) as probe,
            patch("maw.cohere_runtime.install_local_runtime") as cuda,
            patch("maw.cohere_gguf_runtime.install_local_runtime") as gguf,
        ):
            # Inspect the same Nano status the Launcher displays before installation.
            status = inspect_local_model(MODEL, runtime_status=SimpleNamespace(ready=False, detail=""))
            self.assertIn("GGUF / CPU", status.detail)
            self.assertIn("576.80", status.detail)
            self.assertIn("580.88", status.detail)
            self.assertEqual(status.required_model_refs, ())
            self.assertIs(local_runtime.install_local_runtime(engine=ENGINE), gguf.return_value)
            cuda.assert_not_called()
            gguf.assert_called_once()
            self.assertEqual(probe.call_count, 1)

    def test_masked_host_and_child_choose_same_backend_without_cuda_install(self):
        self.addCleanup(cohere_platform._cuda_fallback_reason.cache_clear)
        cohere_platform._cuda_fallback_reason.cache_clear()
        mask = {"CUDA_VISIBLE_DEVICES": "-1", "CUDA_DEVICE_ORDER": "PCI_BUS_ID"}
        with (
            patch.dict(os.environ, mask),
            patch.object(cohere_platform.sys, "platform", "win32"),
            patch.object(cohere_platform.platform, "machine", return_value="AMD64"),
            patch.object(cohere_platform.subprocess, "check_output") as probe,
            patch("maw.cohere_runtime.install_local_runtime") as cuda,
            patch("maw.cohere_gguf_runtime.install_local_runtime") as gguf,
        ):
            status = inspect_local_model(MODEL, runtime_status=SimpleNamespace(ready=False, detail=""))
            self.assertIn("GGUF / CPU", status.detail)
            self.assertIn("CUDA_VISIBLE_DEVICES", status.detail)
            self.assertEqual(status.required_model_refs, ())
            self.assertIs(local_runtime.install_local_runtime(engine=ENGINE), gguf.return_value)
            env = _child_environment({**mask, "MAW_COHERE_PYTHON": "old-cuda"}, "", provider="local", engine=ENGINE)
            self.assertEqual({key: env[key] for key in mask}, mask)
            self.assertNotIn("MAW_COHERE_PYTHON", env)
            self.assertEqual(cohere_platform.backend(env), "gguf")
            cuda.assert_not_called()
            probe.assert_not_called()

    def test_explicit_pci_order_selects_supported_gpu_for_launcher_and_child(self):
        mask = {"CUDA_VISIBLE_DEVICES": "1,0", "CUDA_DEVICE_ORDER": "PCI_BUS_ID"}
        rows = (
            "GPU-12345678-1234-1234-1234-123456789abc, 00000000:02:00.0, 8.6, 580.88\n"
            "GPU-87654321-4321-4321-4321-abcdef123456, 00000000:01:00.0, 6.1, 580.88"
        )
        self.addCleanup(cohere_platform._cuda_fallback_reason.cache_clear)
        cohere_platform._cuda_fallback_reason.cache_clear()
        with (
            patch.dict(os.environ, mask),
            patch.object(cohere_platform.sys, "platform", "win32"),
            patch.object(cohere_platform.platform, "machine", return_value="AMD64"),
            patch.object(cohere_platform.shutil, "which", return_value="nvidia-smi"),
            patch.object(cohere_platform.subprocess, "check_output", return_value=rows),
            patch("maw.cohere_runtime.install_local_runtime") as cuda,
            patch("maw.cohere_gguf_runtime.install_local_runtime") as gguf,
            patch("maw.local_runtime.runtime_python_path", return_value=Path("nano-python")),
            patch("maw.gui_workflow.default_runtime_root", return_value=Path("shared-runtime")),
        ):
            status = inspect_local_model(MODEL, runtime_status=SimpleNamespace(ready=False, detail=""))
            self.assertIn("NVIDIA CUDA + Qwen", status.detail)
            self.assertTrue(status.required_model_refs)
            self.assertIs(local_runtime.install_local_runtime(engine=ENGINE), cuda.return_value)
            env = _child_environment(mask, "", provider="local", engine=ENGINE)
            self.assertEqual({key: env[key] for key in mask}, mask)
            self.assertEqual(env["MAW_COHERE_PYTHON"], "nano-python")
            self.assertEqual(cohere_platform.backend(env), "cuda")
            gguf.assert_not_called()

    def test_model_selection_is_offline_and_distinguishes_both_runtimes_and_weights(self):
        nano = SimpleNamespace(ready=True, python_path="nano-python", detail="")
        shared = SimpleNamespace(ready=False, python_path="qwen-python", detail="")
        with (
            patch("maw.cohere_platform.backend", return_value="cuda"),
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
            patch("maw.cohere_platform.backend", return_value="cuda"),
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
                patch("maw.cohere_platform.backend", return_value="cuda"),
                patch("maw.gui_web.inspect_local_model", return_value=ready),
                patch("maw.gui_web.find_alignment_model_path", return_value=Path("qwen-weights")),
            ):
                request = _request_from_payload(payload, root / ".env")
                command = build_transcribe_command(request, frozen=False)
                self.assertEqual(command[0], "qwen-python")
                for flag, expected in [("--language", "zh"), ("--model-path", "nano-weights"), ("--forced-aligner", "qwen-weights")]:
                    self.assertEqual(command[command.index(flag) + 1], expected)
                self.assertNotIn("--alignment-model", command)
                self.assertEqual(request.device, "auto")
                with self.assertRaises(PreflightError):
                    _request_from_payload({**payload, "language": "en"}, root / ".env")
            with (
                patch("maw.cohere_platform.backend", return_value="cuda"),
                patch("maw.local_runtime.runtime_python_path", return_value=Path("isolated-nano-python")),
                patch("maw.gui_workflow.default_runtime_root", return_value=root / "shared") as shared,
            ):
                environment = _child_environment({}, "", provider="local", engine=ENGINE)
                self.assertEqual(environment["MAW_COHERE_PYTHON"], "isolated-nano-python")
                shared.assert_called_once_with("")


    def test_nano_ignores_stale_generic_aligner_in_direct_and_batch_requests(self):
        # The main branch now checks generic aligners only after filtering
        # batch-only post-processing. Nano must keep its hardware-specific
        # alignment instead of adopting that generic selection.
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            media = root / "sample.wav"
            media.touch()
            payload = {
                "providerId": "local", "modelId": ENGINE, "language": "zh",
                "mediaPath": str(media), "srtPath": str(root / "output.srt"),
                "device": "cuda", "alignmentModel": "firered-asr2-ctc",
                "alignmentModelPath": str(root / "stale-aligner"),
                "forcedAligner": "stale-forced-aligner",
            }
            for selected in ("cuda", "gguf", "mlx"):
                for srt_only in (False, True):
                    ready = SimpleNamespace(
                        status="installed", runtime_python="qwen-python" if selected == "cuda" else "",
                        path="nano-weights",
                    )
                    with (
                        self.subTest(selected=selected, srt_only=srt_only),
                        patch("maw.cohere_platform.backend", return_value=selected),
                        patch("maw.gui_web.inspect_local_model", return_value=ready),
                        patch("maw.gui_web.inspect_alignment_model") as generic_aligner,
                        patch("maw.gui_web.find_alignment_model_path", return_value=Path("qwen-weights")) as qwen,
                    ):
                        request = _request_from_payload({**payload, "batchSrtOnly": srt_only}, root / ".env")
                        self.assertEqual(request.device, "auto")
                        self.assertEqual(request.alignment_model, "")
                        self.assertEqual(request.alignment_model_path, "")
                        self.assertEqual(request.forced_aligner, "qwen-weights" if selected == "cuda" else "")
                        generic_aligner.assert_not_called()
                        self.assertEqual(qwen.call_count, int(selected == "cuda"))

    def test_preparation_uses_only_the_hardware_variant_and_never_qwen_for_native(self):
        for selected in ("gguf", "mlx"):
            with (
                self.subTest(selected=selected),
                patch("maw.cohere_platform.backend", return_value=selected),
                patch("maw.cohere_platform.adapter") as adapter,
                patch("maw.local_models.managed_runtime_status", return_value=SimpleNamespace(ready=True)) as status,
                patch("maw.local_models.find_alignment_model_path") as aligner,
                patch("maw.local_models.prepare_alignment_model_in_runtime") as download_aligner,
                patch("maw.local_runtime.runtime_python_path", return_value=Path("selected-runtime")),
            ):
                runtime = adapter.return_value
                runtime.cached_nano_model.side_effect = ["", "", f"{selected}-weights"]
                self.assertFalse(inspect_local_model(MODEL).installed)
                runtime.prepare_nano_model.assert_not_called()
                progress = Mock()
                ready = prepare_local_model(MODEL, on_progress=progress)
                self.assertTrue(ready.installed)
                self.assertEqual(ready.runtime_python, "")
                self.assertEqual(ready.required_model_refs, ())
                self.assertEqual(ready.path, f"{selected}-weights")
                self.assertIs(runtime.prepare_nano_model.call_args.kwargs["progress_callback"], progress)
                adapter.assert_called_with(selected)
                self.assertTrue(all(call.kwargs.get("engine") == ENGINE for call in status.call_args_list))
                aligner.assert_not_called()
                download_aligner.assert_not_called()
                env = _child_environment({"MAW_COHERE_PYTHON": "old-cuda"}, "", provider="local", engine=ENGINE)
                self.assertNotIn("MAW_COHERE_PYTHON", env)
