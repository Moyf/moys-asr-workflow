from __future__ import annotations

import io
import json
import os
import shutil
import sys
import tempfile
import unittest
import wave
from contextlib import ExitStack, redirect_stdout
from pathlib import Path
from unittest import mock

from maw import cohere_nano_worker
from maw.asr.local import main as local_cli
from maw.cohere_asr import COHERE_ENGINE, COHERE_MODEL, CohereNanoEngine
from maw.local_asr import LocalAsrError, create_local_engine
from maw.timestamp_alignment import TimedToken


def fixture(path: Path, frames: int) -> None:
    with wave.open(str(path), "wb") as audio:
        audio.setparams((1, 2, 16_000, frames, "NONE", "not compressed"))
        audio.writeframes(b"\0\0" * frames)


class CohereBeta(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        self.wav = self.root / "short.wav"
        self.model = self.root / "nano"
        self.aligner = self.root / "aligner"
        self.model.mkdir()
        self.aligner.mkdir()
        (self.aligner / "config.json").write_text("{}")
        (self.aligner / "model.safetensors").write_bytes(b"fixture")
        self.stack.enter_context(mock.patch.dict(os.environ, {"MAW_COHERE_PYTHON": sys.executable}))
        self.stack.enter_context(mock.patch("maw.cohere_platform.backend", return_value="cuda"))
        self.stack.enter_context(mock.patch("maw.cohere_asr.importlib.util.find_spec", return_value=True))
        self.kwargs = dict(model_path=self.model, forced_aligner=self.aligner, model_cache_root=self.root)

    def test_registry_requires_two_runtimes_and_only_mandarin_and_cuda(self):
        engine = create_local_engine(COHERE_ENGINE, **self.kwargs)
        self.assertIsInstance(engine, CohereNanoEngine)
        for options in (dict(language="en"), dict(hotwords=["测试"])):
            with self.assertRaisesRegex(LocalAsrError, "只支持普通话"):
                engine.transcribe(self.wav, **options)
        with self.assertRaisesRegex(LocalAsrError, "设备选自动"):
            create_local_engine(COHERE_ENGINE, device="cpu", **self.kwargs).transcribe(self.wav)
        with mock.patch.dict(os.environ, {"MAW_COHERE_PYTHON": ""}):
            with self.assertRaisesRegex(LocalAsrError, "独立"):
                engine.transcribe(self.wav)
        with mock.patch("maw.cohere_asr.importlib.util.find_spec", return_value=None):
            with self.assertRaisesRegex(LocalAsrError, "Qwen.*运行环境"):
                engine.transcribe(self.wav)

    def test_missing_aligner_fails_before_recognition_without_downloading(self):
        with (
            mock.patch("maw.cohere_asr._recognize") as child,
            mock.patch("maw.hub_download.prepare_hub_snapshot") as hub,
            mock.patch("maw.alignment_models.find_alignment_model_path", return_value=None),
        ):
            with self.assertRaisesRegex(LocalAsrError, "下载对齐模型"):
                CohereNanoEngine(model_path=self.model, model_cache_root=self.root).transcribe(self.wav)
            with self.assertRaisesRegex(LocalAsrError, "下载 Cohere"):
                CohereNanoEngine(model_cache_root=self.root).transcribe(self.wav)
            child.assert_not_called()
            hub.assert_not_called()

    def test_pinned_offline_cli_cache_supports_launcher_and_hub(self):
        sha = cohere_nano_worker.MODEL_REVISION
        local = self.root / "cohere-nano" / sha
        hub = self.root / "huggingface" / "hub" / ("models--" + COHERE_MODEL.replace("/", "--")) / "snapshots" / sha
        engine = CohereNanoEngine(model_cache_root=self.root)
        with mock.patch("maw.cohere_nano_download.is_nano_model", side_effect=lambda p: (p / "ready").exists()):
            for path in (hub, local):
                path.mkdir(parents=True)
                self.assertNotEqual(engine._cached_model(), path.resolve())
                (path / "ready").touch()
                self.assertEqual(engine._cached_model(), path.resolve())

    def test_2b_or_unrelated_config_is_rejected_before_tensor_load(self):
        (self.model / "config.json").write_text('{"model_type":"cohere_asr_v2","encoder_config":{"hidden_size":1280}}')
        with self.assertRaisesRegex(ValueError, "不是 2B"):
            cohere_nano_worker.load_recognizer(self.model)

    def _models(self, transcripts, timings):
        calls = []
        def recognize(python, model, audio, result, seconds, emit):
            self.assertEqual(model, self.model)
            self.assertEqual(python, Path(sys.executable))
            self.assertLessEqual(seconds, 30)
            iterator = iter(transcripts)
            def decode(raw):
                calls.append(("nano", len(raw) // 2))
                return next(iterator)
            cohere_nano_worker.transcribe_windows(audio, result, seconds, decode)
        def align(span, text, *, language):
            self.assertEqual(language, "zh")
            with wave.open(str(span), "rb") as audio:
                calls.append(("qwen", text, audio.getnframes()))
            return timings[text]
        self.stack.enter_context(mock.patch("maw.cohere_asr._recognize", side_effect=recognize))
        qwen = self.stack.enter_context(mock.patch("maw.cohere_asr.QwenForcedAlignerBackend"))
        qwen.return_value.align.side_effect = align
        return calls

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "CLI fixture requires FFmpeg")
    def test_cli_writes_mosp_complete_text_and_offsets_after_minute_of_silence(self):
        fixture(self.wav, 91 * 16_000)
        a, b = "你好，Orca！", "尾。"
        calls = self._models(
            [a, "", "", b],
            {a: [TimedToken("你", 210, 340), TimedToken("好", 340, 500), TimedToken("orca", 1910, 2230)],
             b: [TimedToken("尾", 35, 150)]},
        )
        output = self.root / "output.srt"
        with redirect_stdout(io.StringIO()):
            status = local_cli([
                str(self.wav), "--engine", COHERE_ENGINE, "--model-path", str(self.model),
                "--forced-aligner", str(self.aligner), "--json", "--no-html", "-o", str(output),
            ])
        self.assertEqual(status, 0)
        self.assertEqual([row[0] for row in calls], ["nano"] * 4 + ["qwen"] * 2)
        self.assertEqual(calls[-1], ("qwen", b, 16_000))
        project = json.loads(output.with_suffix(".mosp").read_text(encoding="utf-8"))
        self.assertEqual(project["model"], COHERE_MODEL)
        self.assertEqual(project["timestamp_granularity"], "char")
        self.assertEqual("".join(s["text"] for s in project["segments"]), a + b)
        self.assertEqual(project["segments"][-1]["items"], [{"text": b, "start": 90_035, "end": 90_150}])
        self.assertIn(b, output.read_text(encoding="utf-8"))

    def test_incomplete_qwen_alignment_does_not_lose_source_characters_silently(self):
        fixture(self.wav, 16_000)
        self._models(["甲乙丙"], {"甲乙丙": [TimedToken("甲", 0, 100), TimedToken("丙", 200, 300)]})
        with self.assertRaisesRegex(LocalAsrError, "未覆盖完整 Nano 原文"):
            CohereNanoEngine(**self.kwargs).transcribe(self.wav)

    def test_token_cap_without_eos_fails_before_decode(self):
        with self.assertRaisesRegex(RuntimeError, "未完整解码"):
            cohere_nano_worker.check_eos([[4, 16, 27]], 3)
        cohere_nano_worker.check_eos([[4, 16, 27, 3]], [2, 3])

    def test_out_of_window_and_entirely_pointlike_alignment_are_rejected(self):
        fixture(self.wav, 16_000)
        text = "甲"
        timings = {text: [TimedToken(text, 790, 1030)]}
        self._models([text], timings)
        for start, end, error in [(790, 1030, "超出"), (410, 410, "未覆盖")]:
            with self.subTest(start=start):
                timings[text] = [TimedToken(text, start, end)]
                with self.assertRaisesRegex(LocalAsrError, error):
                    CohereNanoEngine(**self.kwargs).transcribe(self.wav)
        timings[text] = [TimedToken(text, 900, 1001)]
        self.assertEqual(CohereNanoEngine(**self.kwargs).transcribe(self.wav).items[-1]["end"], 1000)

    def test_truncated_worker_output_fails(self):
        fixture(self.wav, 16_000)
        with mock.patch("maw.cohere_asr._recognize", side_effect=lambda _p, _m, _a, r, *_: r.write_text("")):
            with self.assertRaisesRegex(LocalAsrError, "音频末尾"):
                CohereNanoEngine(**self.kwargs).transcribe(self.wav)


if __name__ == "__main__":
    unittest.main()
