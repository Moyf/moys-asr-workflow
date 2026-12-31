from __future__ import annotations

import subprocess
import unittest
from unittest.mock import patch

from maw import cohere_platform
from maw.cohere_native import verified_result
from maw.local_asr import LocalAsrError


class NanoPlatformTests(unittest.TestCase):
    def test_selection_does_not_probe_gpu_outside_supported_windows(self):
        for os, arch, nvidia, backend in (
            ("win32", "AMD64", True, "cuda"),
            ("win32", "AMD64", False, "gguf"),
            ("darwin", "arm64", False, "mlx"),
            ("darwin", "x86_64", False, ""),
            ("linux", "x86_64", True, ""),
            ("win32", "ARM64", True, ""),
        ):
            with (
                self.subTest(os=os, arch=arch, nvidia=nvidia),
                patch.object(cohere_platform.sys, "platform", os),
                patch.object(cohere_platform.platform, "machine", return_value=arch),
                patch.object(cohere_platform.platform, "mac_ver", return_value=("14.0", ("", "", ""), arch)),
                patch.object(cohere_platform, "cuda_fallback_reason", return_value="" if nvidia else "reason") as probe,
            ):
                self.assertEqual(cohere_platform.backend(), backend)
                if backend not in {"cuda", "gguf"}:
                    probe.assert_not_called()

    def test_windows_requires_a_driver_that_supports_the_locked_cuda_runtime(self):
        for output, expected in (
            ("8.6, 576.80", "gguf"),
            ("8.6, 580.87", "gguf"),
            ("8.6, 580.88", "cuda"),
            ("8.6, 580.100", "cuda"),
            ("8.6, 600.01", "cuda"),
            ("8.6, [N/A]", "gguf"),
            ("8.6, 999.fake", "gguf"),
            ("8.6", "gguf"),
            ("", "gguf"),
            ("7.5, 600.01\n8.6, 600.01", "gguf"),
        ):
            with (
                self.subTest(output=output),
                patch.object(cohere_platform.sys, "platform", "win32"),
                patch.object(cohere_platform.platform, "machine", return_value="AMD64"),
                patch.object(cohere_platform.shutil, "which", return_value="nvidia-smi"),
                patch.object(cohere_platform.subprocess, "check_output", side_effect=lambda args, **_: (
                    output if args[1] == "--query-gpu=compute_cap,driver_version" else output.split(",")[0]
                )),
            ):
                cohere_platform._cuda_fallback_reason.cache_clear()
                self.addCleanup(cohere_platform._cuda_fallback_reason.cache_clear)
                self.assertEqual(cohere_platform.backend(), expected)

    def test_cuda_mask_resolves_the_first_visible_gpu_without_guessing_nvml_order(self):
        # nvidia-smi does not promise CUDA ordinal order. Here NVML lists the
        # newer GPU first, while the older GPU has the lower PCI bus address.
        newer = "GPU-12345678-1234-1234-1234-123456789abc"
        older = "GPU-87654321-4321-4321-4321-abcdef123456"
        new_row = f"{newer}, 00000000:02:00.0, 8.6, 580.88"
        old_row = f"{older}, 00000000:01:00.0, 6.1, 580.88"
        rows = new_row + "\n" + old_row
        cases = (
            ("", "", rows, "gguf"),
            ("-1", "PCI_BUS_ID", rows, "gguf"),
            ("1", "", rows, "gguf"),  # fastest-first mapping uncertain
            ("0", "FASTEST_FIRST", rows, "gguf"),
            ("0", "PCI_BUS_ID", rows, "gguf"),
            ("1,0", "PCI_BUS_ID", rows, "cuda"),
            ("0,1", "PCI_BUS_ID", rows, "gguf"),
            ("2", "PCI_BUS_ID", rows, "gguf"),
            (newer, "", rows, "cuda"),
            (older, "PCI_BUS_ID", rows, "gguf"),
            ("GPU-12345678", "PCI_BUS_ID", rows, "gguf"),
            ("MIG-GPU-unknown", "", rows, "gguf"),
            ("0", "", new_row, "cuda"),
            ("1", "", new_row, "gguf"),
            ("0", "PCI_BUS_ID", new_row.replace("02:00.0", "N/A"), "gguf"),
        )
        self.addCleanup(cohere_platform._cuda_fallback_reason.cache_clear)
        for mask, order, output, expected in cases:
            cohere_platform._cuda_fallback_reason.cache_clear()
            with (
                self.subTest(mask=mask, order=order, output=output),
                patch.object(cohere_platform.sys, "platform", "win32"),
                patch.object(cohere_platform.platform, "machine", return_value="AMD64"),
                patch.object(cohere_platform.shutil, "which", return_value="nvidia-smi") as which,
                patch.object(cohere_platform.subprocess, "check_output", return_value=output) as probe,
            ):
                env = {"CUDA_VISIBLE_DEVICES": mask, "CUDA_DEVICE_ORDER": order}
                self.assertEqual(cohere_platform.backend(env), expected)
                if mask in ("", "-1"):
                    probe.assert_not_called()
                    which.assert_not_called()
                elif probe.called:
                    self.assertIn("uuid,pci.bus_id,compute_cap,driver_version", probe.call_args.args[0][1])

    def test_cuda_probe_cache_is_bound_to_visibility_and_does_not_reuse_old_gpu(self):
        self.addCleanup(cohere_platform._cuda_fallback_reason.cache_clear)
        cohere_platform._cuda_fallback_reason.cache_clear()
        with (
            patch.object(cohere_platform.shutil, "which", return_value="nvidia-smi"),
            patch.object(cohere_platform.subprocess, "check_output", side_effect=[
                "8.6, 580.88",
                "GPU-12345678-1234-1234-1234-123456789abc, 00000000:01:00.0, 8.6, 580.88",
            ]) as probe,
        ):
            self.assertEqual(cohere_platform.cuda_fallback_reason({}), "")
            self.assertEqual(cohere_platform.cuda_fallback_reason({}), "")
            self.assertIn("已隐藏", cohere_platform.cuda_fallback_reason({"CUDA_VISIBLE_DEVICES": "-1"}))
            self.assertEqual(cohere_platform.cuda_fallback_reason({"CUDA_VISIBLE_DEVICES": "0"}), "")
            self.assertEqual(probe.call_count, 2)

    def test_probe_timeout_falls_back_without_exposing_command_output(self):
        cohere_platform._cuda_fallback_reason.cache_clear()
        self.addCleanup(cohere_platform._cuda_fallback_reason.cache_clear)
        with (
            patch.object(cohere_platform.shutil, "which", return_value="nvidia-smi"),
            patch.object(cohere_platform.subprocess, "check_output", side_effect=subprocess.TimeoutExpired("nvidia-smi", 3)),
        ):
            self.assertEqual(cohere_platform.cuda_fallback_reason(), "无法确认 NVIDIA 显卡或驱动版本")

    def test_native_timecodes_restore_punctuation_and_reject_lost_text_or_out_of_range(self):
        items = [
            {"text": "甲", "start": 0, "end": 300},
            {"text": "乙", "start": 300, "end": 800},
        ]
        transcript = verified_result({"text": "甲，乙。", "items": items}, 800)
        self.assertEqual(transcript.text, "甲，乙。")
        self.assertEqual("".join(item["text"] for item in transcript.items), transcript.text)
        self.assertEqual(transcript.items[-1]["end"], 800)
        with self.assertRaisesRegex(LocalAsrError, "未覆盖"):
            verified_result({"text": "甲，乙。", "items": items[:1]}, 800)
        with self.assertRaisesRegex(LocalAsrError, "超出"):
            verified_result({"text": "甲，乙。", "items": items}, 799)
        with self.assertRaisesRegex(LocalAsrError, "时间码与原文不一致"):
            verified_result({"text": "甲", "items": [{"text": "甲", "start": 0, "end": 0}]}, 800)
        self.assertEqual(verified_result({"text": "", "items": []}, 300).items, [])


    def test_native_direct_punctuation_keeps_provider_times(self):
        items = [{"text": "甲", "start": 0, "end": 100},
                 {"text": "，", "start": 120, "end": 130},
                 {"text": "乙", "start": 300, "end": 700}]
        direct = verified_result({"text": "甲，乙", "items": items}, 800)
        self.assertEqual(direct.items, items)
        restored = verified_result({"text": "甲，乙。", "items": items}, 800)
        self.assertEqual(restored.items, [
            {"text": "甲，", "start": 0, "end": 100},
            {"text": "乙。", "start": 300, "end": 700},
        ])
