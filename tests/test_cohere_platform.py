from __future__ import annotations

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
                patch.object(cohere_platform, "_nvidia_bf16", return_value=nvidia) as probe,
            ):
                self.assertEqual(cohere_platform.backend(), backend)
                if backend not in {"cuda", "gguf"}:
                    probe.assert_not_called()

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
