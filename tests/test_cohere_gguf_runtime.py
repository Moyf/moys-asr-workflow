from __future__ import annotations

import hashlib
import io
import json
import wave
import subprocess
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest import mock

from maw import cohere_gguf_runtime as runtime
from maw import cohere_gguf_worker as worker
from maw.local_asr import LocalAsrError
from maw.runtimes.local_spec import LocalRuntimeCancelled, LocalRuntimeError


class CohereGgufTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_pinned_download_integrity_and_cancel(self):
        response = b"GGUF" + b"x" * 20
        digest = hashlib.sha256(response).hexdigest()
        with mock.patch.object(runtime.urllib.request, "urlopen", side_effect=lambda *a, **k: io.BytesIO(response)):
            runtime._fetch("https://test.invalid/model", self.root / "ok", len(response), digest, lambda *a: None, None)
            self.assertEqual((self.root / "ok").read_bytes(), response)
            with self.assertRaisesRegex(LocalRuntimeError, "校验失败"):
                runtime._fetch("https://test.invalid/model", self.root / "bad", len(response), "f" * 64, lambda *a: None, None)
            cancel = threading.Event()
            def progress(done, total):
                if done:
                    cancel.set()
            with self.assertRaises(LocalRuntimeCancelled):
                runtime._fetch("https://test.invalid/model", self.root / "stop", len(response), digest, progress, cancel)

    def test_extracts_exact_bundle_and_excludes_path_traversal(self):
        archive = self.root / "official.zip"
        with zipfile.ZipFile(archive, "w") as z:
            z.writestr(f"{runtime.ARCHIVE_STEM}/crispasr.exe", b"EXE")
            z.writestr("../../escaped.exe", b"bad")
        with mock.patch.object(runtime, "BUNDLE", {"crispasr.exe": 3}):
            runtime._unpack(archive, self.root)
        self.assertEqual((self.root / "crispasr.exe").read_bytes(), b"EXE")
        self.assertEqual({p.name for p in self.root.iterdir()}, {"official.zip", "crispasr.exe"})

    def test_installer_refuses_missing_dll_or_wrong_version(self):
        exe = self.root / "crispasr.exe"
        with mock.patch.object(runtime.subprocess, "run") as run:
            run.return_value = subprocess.CompletedProcess([], -1073741515, "", "")
            with self.assertRaisesRegex(LocalRuntimeError, "C0000135.*Visual C"):
                runtime._verify_executable(exe)
            run.return_value = subprocess.CompletedProcess([], 0, "", f"crispasr {runtime.VERSION} [backends: cpu]")
            runtime._verify_executable(exe)
            self.assertEqual(run.call_args.args[0], [str(exe), "--version"])
            build_info = (
                "=== build info ===\n"
                "  version       : 0.8.57\n"
                "  git sha       : 328e046a\n"
                "  os            : windows\n"
                "  arch          : x86_64\n"
                "  ggml backends : cpu\n"
            )
            run.return_value = subprocess.CompletedProcess([], 0, build_info, "")
            runtime._verify_executable(exe)
            for output in (build_info.replace("0.8.57", "0.8.570"),
                           build_info.replace("0.8.57", "0.8.58"),
                           "crispasr 0.8.570 [backends: cpu]",
                           "git subject : release-_bump_VERSION_to_0.8.57",
                           ""):
                with self.subTest(output=output):
                    run.return_value = subprocess.CompletedProcess([], 0, output, "")
                    with self.assertRaisesRegex(LocalRuntimeError, "版本不匹配"):
                        runtime._verify_executable(exe)
            run.return_value = subprocess.CompletedProcess([], 1, build_info, "")
            with self.assertRaisesRegex(LocalRuntimeError, "00000001"):
                runtime._verify_executable(exe)

    def test_prepare_uses_explicit_gguf_file_not_cuda_snapshot(self):
        with (
            mock.patch.object(runtime, "_supported", return_value=True),
            mock.patch.object(runtime, "MODEL_SIZE", 8),
            mock.patch.object(runtime, "_fetch", side_effect=lambda _, p, *a: p.write_bytes(b"GGUF" + b"test")) as fetch,
        ):
            self.assertFalse(runtime.cached_nano_model(self.root))
            path = runtime.prepare_nano_model("", model_cache_root=self.root)
            self.assertIn("cohere-nano-gguf", path)
            self.assertEqual(runtime.prepare_nano_model("", model_cache_root=self.root), path)
            fetch.assert_called_once()

    def test_existing_folder_resolves_only_exact_gguf_filename(self):
        exact = self.root / runtime.MODEL_FILE
        (self.root / "unrelated.gguf").write_bytes(b"GGUFtest")
        with mock.patch.object(runtime, "MODEL_SIZE", 8):
            self.assertFalse(runtime.is_nano_model(self.root))
            exact.write_bytes(b"GGUFtest")
            self.assertTrue(runtime.is_nano_model(self.root))
            executable = self.root / "crispasr.exe"
            audio = self.root / "audio.wav"
            output = self.root / "result.json"
            with mock.patch.object(runtime, "_recognize") as recognize:
                runtime.recognize(executable, self.root, audio, output)
                recognize.assert_called_once_with(executable, exact, audio, output, on_event=None)

    def test_long_digital_silence_skips_only_quiet_span_and_keeps_media_offset(self):
        audio = self.root / "gap.wav"
        exe = self.root / "exe"
        model = self.root / "model"
        output = self.root / "out.json"
        exe.touch()
        model.touch()
        with wave.open(str(audio), "wb") as handle:
            handle.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
            # Use the faintest possible nonzero samples; no amplitude VAD.
            handle.writeframes(b"\1\0" * 16_000 + bytes(32_000 * 89) + b"\1\0" * 16_000)
        with mock.patch.object(worker, "_decode", return_value=[{
            "text": "甲", "words": [{"text": "甲", "offsets": {"from": 300, "to": 450}}],
        }]) as decode:
            worker.recognize(exe, model, audio, output)
        self.assertEqual(decode.call_count, 2)
        payload = json.loads(output.read_text(encoding="utf-8"))
        self.assertEqual(payload["text"], "甲甲")
        self.assertEqual(payload["items"][1]["start"], 90_050)

    def test_rounded_final_gguf_timecode_allows_only_one_frame(self):
        audio = self.root / "speech.wav"
        exe, model, output = (self.root / name for name in ("exe", "model", "result.json"))
        exe.touch()
        model.touch()
        with wave.open(str(audio), "wb") as handle:
            handle.setparams((1, 2, 16_000, 0, "NONE", "not compressed"))
            handle.writeframes(b"\1\0" * 16_000)
        word = {"text": "甲", "offsets": {"from": 995, "to": 1010}}
        with mock.patch.object(worker, "_decode", return_value=[{"text": "甲", "words": [word]}]):
            worker.recognize(exe, model, audio, output)
            self.assertEqual(json.loads(output.read_text(encoding="utf-8"))["items"][-1]["end"], 1000)
            word["offsets"]["to"] = 1011
            with self.assertRaisesRegex(LocalAsrError, "超出"):
                worker.recognize(exe, model, audio, output)

    def test_offline_cli_uses_cpu_and_keep_text_independent_of_words(self):
        args = worker._command(self.root / "crispasr.exe", self.root / "nano.gguf", self.root / "你好.wav", self.root / "out")
        self.assertIn("--no-gpu", args)
        self.assertIn("--require-word-timestamps", args)
        self.assertNotIn("--auto-download", args)
        self.assertEqual(args[args.index("-l") + 1], "zh")
        res = worker._normalize([{
            "text": "你好，Orca！", "words": [
                {"text": "你", "t0": 1, "t1": 31, "offsets": {"from": 10, "to": 310}},
                {"text": "Orca", "t0": 50, "t1": 100, "offsets": {"from": 500, "to": 1000}},
            ],
        }])
        self.assertEqual(res["text"], "你好，Orca！")
        self.assertEqual(res["items"], [
            {"text": "你", "start": 10, "end": 310}, {"text": "Orca", "start": 500, "end": 1000},
        ])
        with self.assertRaisesRegex(LocalAsrError, "原生"):
            worker._normalize([{"text": "缺时间码"}])
        self.assertEqual(worker._normalize([{"text": ""}]), {"text": "", "items": []})
