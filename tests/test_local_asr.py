from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from collections.abc import Sequence
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from maw.asr.common import extract_audio
from maw.asr.local import build_parser, default_output_path, load_hotword_files
from maw.hub_download import HubSnapshot
from maw.local_asr import (
    FIRERED_DEFAULT_MODEL,
    FUNASR_DEFAULT_MODEL,
    MOSS_DEFAULT_MODEL,
    MOSS_DEFAULT_REVISION,
    MOSS_MAX_NEW_TOKENS,
    QWEN_DEFAULT_CHUNK_SECONDS,
    QWEN_DEFAULT_FORCED_ALIGNER,
    QWEN_DEFAULT_MODEL,
    WHISPER_DEFAULT_MODEL,
    WHISPER_DEFAULT_VAD_MIN_SILENCE_MS,
    FunAsrEngine,
    FireRedAsrEngine,
    LocalAsrError,
    LocalTranscription,
    QwenAsrEngine,
    WhisperEngine,
    _expand_coarse_item,
    build_local_segments,
    create_local_engine,
    funasr_output_to_transcription,
    items_from_timestamps,
    prepared_audio,
    resolve_device,
    resolve_engine_model_source,
    write_local_outputs,
)
from tests.track_helpers import main_track


class LocalAsrNormalizationTests(unittest.TestCase):
    def test_coarse_item_is_kept_when_span_cannot_fit_each_character(self) -> None:
        item = {
            "text": "时间太短",
            "start": 100,
            "end": 102,
            "speaker": "S01",
        }

        self.assertEqual(_expand_coarse_item(item), [item])

    def test_fun_asr_character_timestamps_preserve_text(self) -> None:
        result = funasr_output_to_transcription(
            [{
                "text": "你好。",
                "lang": "zh",
                "sentence_info": [{
                    "text": "你好。",
                    "start": 100,
                    "end": 500,
                    "timestamp": [[100, 220], [220, 400], [400, 500]],
                }],
            }],
            "paraformer-zh",
        )

        self.assertEqual(result.language, "zh")
        self.assertEqual(result.language_source, "detected")
        self.assertEqual(result.split_mode, "continuous")
        self.assertEqual(result.timestamp_granularity, "char")
        self.assertEqual("".join(item["text"] for item in result.items), "你好。")
        self.assertEqual(result.segments[0]["start"], 100)
        self.assertEqual(result.segments[0]["end"], 500)

    def test_fun_asr_unknown_timestamp_granularity_keeps_sentence_boundary(self) -> None:
        result = funasr_output_to_transcription(
            [{
                "text": "hello world",
                "sentence_info": [{
                    "text": "hello world",
                    "start": 0,
                    "end": 1000,
                    "timestamp": [[0, 500], [500, 1000], [1000, 1100]],
                }],
            }],
            "paraformer-zh",
        )

        self.assertEqual(result.items, [])
        self.assertNotIn("items", result.segments[0])
        self.assertEqual(result.timestamp_granularity, "segment")

    def test_fun_asr_zero_width_sentence_keeps_speaker_and_boundary(self) -> None:
        result = funasr_output_to_transcription({
            "text": "你好",
            "sentence_info": [
                {"text": "你", "start": 100, "end": 400, "spk": 1},
                {"text": "好", "start": 400, "end": 400, "spk": 2},
            ],
        }, "paraformer-zh")

        self.assertEqual(build_local_segments(result, duration_ms=2000), [
            {"text": "你", "start": 100, "end": 400, "speaker": "1"},
            {"text": "好", "start": 400, "end": 500, "speaker": "2"},
        ])

    def test_fun_asr_single_point_at_top_level_keeps_its_timestamp(self) -> None:
        result = funasr_output_to_transcription({
            "text": "嗯", "timestamp": [[500, 500]],
        }, "paraformer-zh")

        self.assertEqual(build_local_segments(result, duration_ms=2000), [
            {"text": "嗯", "start": 500, "end": 600},
        ])

    def test_sensevoice_sentence_field_is_normalized(self) -> None:
        result = funasr_output_to_transcription(
            [{
                "sentence_info": [{
                    "sentence": "Hello world.",
                    "start": 200,
                    "end": 1200,
                }],
                "lang": "en",
            }],
            "iic/SenseVoiceSmall",
        )

        self.assertEqual(result.text, "Hello world.")
        self.assertEqual(result.language, "en")
        self.assertEqual(result.language_source, "detected")
        self.assertEqual(result.split_mode, "word")
        self.assertEqual(result.timestamp_granularity, "segment")
        self.assertEqual(result.segments[0]["text"], "Hello world.")
        self.assertNotIn("items", result.segments[0])

    def test_fun_asr_mixed_timestamp_precision_keeps_sentence_fallback(self) -> None:
        result = funasr_output_to_transcription(
            [{
                "text": "你好。没有逐字时间码。",
                "lang": "zh",
                "sentence_info": [
                    {
                        "text": "你好。",
                        "start": 0,
                        "end": 500,
                        "timestamp": [[0, 150], [150, 300], [300, 500]],
                    },
                    {
                        "text": "没有逐字时间码。",
                        "start": 800,
                        "end": 1600,
                    },
                ],
            }],
            "paraformer-zh",
        )

        self.assertEqual(result.timestamp_granularity, "segment")
        self.assertEqual(len(result.items), 3)
        self.assertEqual(result.segments[0]["items"], result.items)
        self.assertNotIn("items", result.segments[1])
        self.assertEqual(
            [segment["text"] for segment in build_local_segments(result, strip_tail_punct="", duration_ms=2000)],
            ["你好。", "没有逐字时间码。"],
        )

    def test_fun_asr_mixed_invalid_timestamps_use_valid_sentence_range(self) -> None:
        result = funasr_output_to_transcription(
            [{
                "text": "你好。",
                "lang": "zh",
                "sentence_info": [{
                    "text": "你好。",
                    "timestamp": [[100, 220], [220, "invalid"], [400, 500]],
                }],
            }],
            "paraformer-zh",
        )

        self.assertEqual(result.items, [])
        self.assertEqual(result.timestamp_granularity, "segment")
        self.assertEqual(result.segments, [{
            "start": 100,
            "end": 500,
            "text": "你好。",
        }])

    def test_fun_asr_unranged_sentence_falls_back_without_dropping_text(self) -> None:
        result = funasr_output_to_transcription(
            [{
                "text": "有时间码。没有可用范围。",
                "lang": "zh",
                "sentence_info": [
                    {"text": "有时间码。", "start": 0, "end": 600},
                    {"text": "没有可用范围。", "start": 800},
                ],
            }],
            "paraformer-zh",
        )

        self.assertEqual(result.text, "有时间码。没有可用范围。")
        self.assertEqual(result.items, [])
        self.assertEqual(result.segments, [])
        self.assertEqual(result.timestamp_granularity, "unknown")
        self.assertEqual(
            build_local_segments(result, strip_tail_punct="", duration_ms=2000),
            [{"start": 0, "end": 2000, "text": "有时间码。没有可用范围。"}],
        )

    def test_items_from_timestamps_supports_word_units_with_spaces(self) -> None:
        items = items_from_timestamps("hello world", [[0, 400], [400, 900]])

        self.assertEqual([item["text"] for item in items], ["hello", " world"])
        self.assertEqual(items[-1]["end"], 900)

    def test_items_from_timestamps_keeps_a_zero_width_character(self) -> None:
        items = items_from_timestamps("你好", [[0, 400], [400, 400]])

        self.assertEqual(items[1], {"text": "好", "start": 400, "end": 400})

    def test_items_from_timestamps_keeps_word_end_before_zero_width_suffix(self) -> None:
        items = items_from_timestamps("Hi x", [[100, 220], [100, 100], [220, 220], [230, 340]])

        self.assertEqual(items[0], {"text": "Hi", "start": 100, "end": 220})

    def test_items_from_timestamps_accepts_end_time_as_millisecond_fallback(self) -> None:
        items = items_from_timestamps(
            "你好",
            [{"start": 100, "end_time": 220}, {"start": 220, "end_time": 500}],
        )

        self.assertEqual(
            [(item["start"], item["end"]) for item in items],
            [(100, 220), (220, 500)],
        )

    def test_build_segments_falls_back_to_one_segment_without_timestamps(self) -> None:
        result = LocalTranscription("没有时间戳", "zh", [], [], "test-model")

        segments = build_local_segments(result, duration_ms=1200)

        self.assertEqual(segments, [{
            "start": 0,
            "end": 1200,
            "text": "没有时间戳",
        }])


class LocalSegmentationTuningTests(unittest.TestCase):
    """切分设置作用于可重组的引擎分段。

    段级-only 输出按 split_mode 插值重切超长段：连续语言按标点，单词型
    按空白分词（词数上限/短句合并生效），切点不落入单词中间；结果不携带
    items（插值时间不得冒充词级精度）。
    """

    def test_segment_only_word_mode_resplits_by_word_count(self) -> None:
        text = "The editing process. Now, don't get me wrong, I really enjoy it."
        source = {
            "start": 1000,
            "end": 11500,
            "text": text,
            "speaker": "S01",
        }
        result = LocalTranscription(
            text,
            "",
            [],
            [source],
            "moss-test",
            "unknown",
            "word",
            "segment",
        )

        segments = build_local_segments(
            result,
            duration_ms=12_000,
            max_len=4,
            min_len=1,
            max_words=2,
            min_words=1,
            gap_split_ms=1,
            strip_tail_punct="",
        )

        self.assertGreater(len(segments), 1)
        for seg in segments:
            self.assertLessEqual(len(seg["text"].split()), 2)
            self.assertNotIn("items", seg)
            self.assertEqual(seg.get("speaker"), "S01")
        # 切点只落在单词边界：各段文本拼接必须还原原文（含空格）。
        self.assertEqual("".join(seg["text"] for seg in segments), text)
        self.assertEqual(segments[0]["start"], 1000)
        self.assertEqual(segments[-1]["end"], 11_500)
        for previous, current in zip(segments, segments[1:]):
            self.assertLessEqual(previous["end"], current["start"])
            self.assertLess(current["start"], current["end"])

    def test_segment_only_continuous_overlong_cue_resplits_at_punctuations(self) -> None:
        text = (
            "好的，各位亲爱的观众朋友们，大家下午好，欢迎来到比赛现场，"
            "感谢各位选手，我们今天的比赛正式开始，我是今天的解说"
        )
        source = {"start": 9340, "end": 23_650, "text": text, "speaker": "S01"}
        result = LocalTranscription(
            text,
            "zh",
            [],
            [source],
            "moss-test",
            "inferred",
            "continuous",
            "segment",
        )

        segments = build_local_segments(
            result,
            strip_tail_punct="",
            duration_ms=24_000,
            max_len=15,
            min_len=5,
            gap_split_ms=300,
        )

        self.assertGreater(len(segments), 1)
        self.assertTrue(all(len(seg["text"]) <= 15 for seg in segments))
        self.assertTrue(all(seg.get("speaker") == "S01" for seg in segments))
        # 插值时间是近似值，不得伪装成词级精度写进工程。
        self.assertTrue(all("items" not in seg for seg in segments))
        self.assertEqual(segments[0]["start"], 9340)
        self.assertEqual(segments[-1]["end"], 23_650)
        for previous, current in zip(segments, segments[1:]):
            self.assertLessEqual(previous["end"], current["start"])
            self.assertLess(current["start"], current["end"])
        # 重切仍保留原始文字与标点。
        self.assertEqual("".join(seg["text"] for seg in segments), text)

    def test_segment_only_continuous_short_cues_keep_effective_punctuation_cut(self) -> None:
        source = {"start": 1000, "end": 3000, "text": "嗯，好的。", "speaker": "S02"}
        result = LocalTranscription(
            "嗯，好的。",
            "zh",
            [],
            [source],
            "moss-test",
            "inferred",
            "continuous",
            "segment",
        )

        segments = build_local_segments(result, strip_tail_punct="", duration_ms=4000, max_len=15)

        self.assertEqual([seg["text"] for seg in segments], ["嗯，", "好的。"])
        self.assertEqual([(s["start"], s["end"]) for s in segments], [(1000, 1800), (1800, 3000)])
        self.assertTrue(all("items" not in s and s["speaker"] == "S02" for s in segments))

    def test_oversized_coarse_segment_resplits_within_max_len(self) -> None:
        text = "本地模型，AI校准和翻译，双语字幕，免费ASR，这些功能全都加上了。这么长一句话！"
        coarse = {
            "start": 1000,
            "end": 11500,
            "text": text,
            "items": [{"text": text, "start": 1000, "end": 11500, "speaker": "S01"}],
            "speaker": "S01",
        }
        result = LocalTranscription(text, "zh", [], [coarse], "moss-test")

        segments = build_local_segments(result, strip_tail_punct="", duration_ms=12_000, max_len=15, min_len=5, gap_split_ms=300)

        self.assertEqual([seg["text"] for seg in segments], [
            # 共享断句配置下全角逗号仍切句，默认保留所有句尾符号。
            "本地模型，",
            "AI校准和翻译，",
            "双语字幕，",
            "免费ASR，",
            "这些功能全都加上了。",
            "这么长一句话！",
        ])
        self.assertTrue(all(len(seg["text"]) <= 15 for seg in segments))
        self.assertTrue(all(seg.get("speaker") == "S01" for seg in segments))
        self.assertTrue(all(seg["items"] and seg["items"][0].get("speaker") == "S01" for seg in segments))
        # 块首尾真实时间保持不变，中间为整数毫秒单调插值且互不重叠。
        self.assertEqual(segments[0]["start"], 1000)
        self.assertEqual(segments[-1]["end"], 11_500)
        for previous, current in zip(segments, segments[1:]):
            self.assertLessEqual(previous["end"], current["start"])
            self.assertLess(current["start"], current["end"])

    def test_explicit_trailing_full_width_punct_is_stripped(self) -> None:
        text = "这是结尾。"
        coarse = {"start": 0, "end": 2000, "text": text, "items": [{"text": text, "start": 0, "end": 2000}]}
        result = LocalTranscription(text, "zh", [], [coarse], "test-model")

        segments = build_local_segments(result, duration_ms=2000, strip_tail_punct="，。")

        self.assertEqual(len(segments), 1)
        self.assertEqual(segments[0]["text"], "这是结尾")
        self.assertEqual(segments[0]["items"][-1]["text"], "这是结尾")

    def test_default_trailing_punctuation_and_explicit_keep(self) -> None:
        for mark in "，。；,.;？！?!":
            with self.subTest(mark=mark):
                text = "这是结尾" + mark
                coarse = {"start": 0, "end": 2000, "text": text, "items": [{"text": text, "start": 0, "end": 2000}]}
                result = LocalTranscription(text, "zh", [], [coarse], "test-model")
                segments = build_local_segments(result, duration_ms=2000)
                expected = "这是结尾" if mark in "，。；,.;" else text
                self.assertEqual(segments[0]["text"], expected)
                self.assertEqual(segments[0]["items"][-1]["text"], expected)
                kept = build_local_segments(result, duration_ms=2000, strip_tail_punct="")
                self.assertEqual(kept[0]["text"], text)

    def test_strip_tail_punct_empty_disables_stripping(self) -> None:
        # 共享保留符号配置把 ，。 全部保留时，转写侧剥尾整体禁用。
        text = "这是结尾，"
        coarse = {"start": 0, "end": 2000, "text": text, "items": [{"text": text, "start": 0, "end": 2000}]}
        result = LocalTranscription(text, "zh", [], [coarse], "test-model")

        segments = build_local_segments(result, duration_ms=2000, strip_tail_punct="")

        self.assertEqual(segments[0]["text"], "这是结尾，")

    def test_short_engine_segments_pass_through_without_resplit(self) -> None:
        short_a = {"start": 0, "end": 1200, "text": "你好呀", "items": [{"text": "你好呀", "start": 0, "end": 1200}]}
        short_b = {"start": 5000, "end": 6000, "text": "再见啦", "items": [{"text": "再见啦", "start": 5000, "end": 6000}]}
        result = LocalTranscription("你好呀再见啦", "zh", [], [short_a, short_b], "test-model")

        segments = build_local_segments(result, duration_ms=7000, max_len=15)

        self.assertEqual([seg["text"] for seg in segments], ["你好呀", "再见啦"])
        self.assertEqual([seg["start"] for seg in segments], [0, 5000])
        self.assertEqual([seg["end"] for seg in segments], [1200, 6000])

    def test_word_level_timestamps_are_kept_when_resplitting(self) -> None:
        text = "哈哈哈哈，呵呵呵呵"
        word_items = [
            {"text": "哈哈哈哈，", "start": 100, "end": 900},
            {"text": "呵呵呵呵", "start": 900, "end": 1800},
        ]
        coarse = {"start": 100, "end": 1800, "text": text, "items": word_items}
        result = LocalTranscription(text, "zh", [], [coarse], "test-model")

        segments = build_local_segments(result, strip_tail_punct="", duration_ms=2000, max_len=7)

        self.assertEqual([seg["text"] for seg in segments], ["哈哈哈哈，", "呵呵呵呵"])
        # 切分边界来自真实词级时间码，而不是字符插值估计。
        self.assertEqual(segments[0]["start"], 100)
        self.assertEqual(segments[0]["end"], 900)
        self.assertEqual(segments[1]["start"], 900)
        self.assertEqual(segments[1]["end"], 1800)

    def test_word_limit_applies_even_when_character_limit_is_not_reached(self) -> None:
        text = "one two three"
        word_items = [
            {"text": "one", "start": 0, "end": 300},
            {"text": " two", "start": 300, "end": 600},
            {"text": " three", "start": 600, "end": 900},
        ]
        source = {"start": 0, "end": 900, "text": text, "items": word_items}
        result = LocalTranscription(
            text,
            "en",
            [],
            [source],
            "test-model",
            "detected",
            "word",
            "word",
        )

        segments = build_local_segments(
            result,
            duration_ms=1000,
            max_len=100,
            min_len=1,
            max_words=2,
            min_words=1,
        )

        self.assertEqual([segment["text"] for segment in segments], ["one two", " three"])
        self.assertEqual([len(segment["items"]) for segment in segments], [2, 1])

    def test_max_len_setting_changes_output(self) -> None:
        text = "一句特别特别长的中文台词需要被整理"
        coarse = {"start": 0, "end": 4000, "text": text, "items": [{"text": text, "start": 0, "end": 4000}]}
        result = LocalTranscription(text, "zh", [], [coarse], "test-model")

        loose = build_local_segments(result, duration_ms=4000, max_len=40)
        strict = build_local_segments(result, duration_ms=4000, max_len=8)

        self.assertEqual([seg["text"] for seg in loose], [text])
        self.assertGreater(len(strict), 1)
        self.assertTrue(all(len(seg["text"]) <= 8 for seg in strict))


# CTranslate2 装载 CUDA 运行库失败时的上游报错原文（Windows cuBLAS 12）。
_CUDA_LIBRARY_LOAD_MESSAGE = "Library cublas64_12.dll is not found or cannot be loaded"


class _ScriptedWhisperRuntime:
    """WhisperModel 运行时替身：按脚本复现缺库失败与分段产出。

    ``call_error`` 在 ``transcribe()`` 调用时抛出；``iteration_error`` 配合
    ``fail_after`` 让生成器在产出指定数量的段之后抛出，模拟真实 faster-whisper
    只有迭代生成器时才触发 CUDA 推理（进而才暴露缺库）的语义。
    """

    def __init__(
        self,
        *,
        segments: Sequence[SimpleNamespace] = (),
        language: str = "zh",
        call_error: Exception | None = None,
        iteration_error: Exception | None = None,
        fail_after: int | None = None,
    ) -> None:
        self.segments = list(segments)
        self.language = language
        self.call_error = call_error
        self.iteration_error = iteration_error
        self.fail_after = fail_after
        self.transcribe_calls: list[dict[str, object]] = []

    def transcribe(self, audio: str, **kwargs: object):
        self.transcribe_calls.append(dict(kwargs))
        if self.call_error is not None:
            raise self.call_error

        def generate():
            for index, segment in enumerate(self.segments):
                if self.iteration_error is not None and index >= self.fail_after:
                    raise self.iteration_error
                yield segment

        return generate(), SimpleNamespace(language=self.language)


def _whisper_word_segment(text: str, start: float, end: float) -> SimpleNamespace:
    """构造带逐字时间戳的段，字符均分整段时长。"""
    span = (end - start) / max(len(text), 1)
    words = [
        SimpleNamespace(
            word=char,
            start=start + index * span,
            end=start + (index + 1) * span,
        )
        for index, char in enumerate(text)
    ]
    return SimpleNamespace(start=start, end=end, text=f" {text}", words=words)


def _fake_whisper_module(
    scripts: dict[str, object],
) -> tuple[list[dict[str, object]], SimpleNamespace]:
    """构造 faster_whisper 替身模块；``scripts`` 按设备给出异常或运行时替身。"""
    calls: list[dict[str, object]] = []

    def factory(model_ref: str, **kwargs: object) -> object:
        del model_ref
        calls.append(dict(kwargs))
        script = scripts[kwargs["device"]]
        if isinstance(script, Exception):
            raise script
        return script

    return calls, SimpleNamespace(WhisperModel=factory)


class LocalAsrFlowTests(unittest.TestCase):
    def test_extract_audio_passes_duration_limit_to_ffmpeg(self) -> None:
        with mock.patch("maw.asr.common.subprocess.run") as run:
            extract_audio("clip.mp4", "clip.wav", duration_limit=2.0, ffmpeg_path="ffmpeg")

        command = run.call_args.args[0]
        self.assertEqual(command[command.index("-t") + 1], "2.0")

    def test_length_limit_is_applied_during_initial_audio_extraction(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            input_path = Path(temp_dir) / "clip.mp4"
            input_path.write_bytes(b"video")
            calls: list[tuple[str, str, float | None]] = []

            def fake_extract(
                source: str,
                target: str,
                duration_limit: float | None = None,
                *,
                audio_track: int = 0,
            ) -> None:
                calls.append((source, target, duration_limit))
                Path(target).write_bytes(b"wav")

            with mock.patch("maw.local_asr.extract_audio", side_effect=fake_extract):
                with mock.patch("maw.local_asr.get_duration_sec", return_value=30.0):
                    with mock.patch("maw.local_asr.subprocess.run") as ffmpeg:
                        with prepared_audio(input_path, 2.0) as (_audio_path, duration_ms):
                            self.assertEqual(duration_ms, 2000)

            self.assertEqual(calls[0][2], 2.0)
            ffmpeg.assert_not_called()

    def test_prepared_audio_decodes_aac_before_probing_duration(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            input_path = Path(temp_dir) / "clip.AAC"
            input_path.write_bytes(b"aac")

            def fake_extract(source, target, **kwargs):
                self.assertEqual(source, str(input_path))
                self.assertIsNone(kwargs["duration_limit"])
                self.assertEqual(kwargs["audio_track"], 0)
                Path(target).write_bytes(b"wav")

            def fake_probe(path):
                return 184.122 if Path(path) == input_path else 243.968

            with mock.patch("maw.local_asr.extract_audio", side_effect=fake_extract) as extract:
                with mock.patch("maw.local_asr.get_duration_sec", side_effect=fake_probe) as probe:
                    with prepared_audio(input_path) as (audio_path, duration_ms):
                        self.assertEqual(duration_ms, 243968)
                        self.assertEqual(audio_path.suffix, ".wav")
                        self.assertEqual(audio_path.read_bytes(), b"wav")
                        probe.assert_called_once_with(str(audio_path))

            extract.assert_called_once()
            self.assertFalse(audio_path.exists())
            self.assertEqual(input_path.read_bytes(), b"aac")

    def test_prepared_audio_keeps_default_wav_input_without_reencoding(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            input_path = Path(temp_dir) / "clip.wav"
            input_path.touch()
            with mock.patch("maw.local_asr.extract_audio") as extract:
                with mock.patch("maw.local_asr.get_duration_sec", return_value=3.0):
                    with prepared_audio(input_path) as result:
                        self.assertEqual(result, (input_path, 3000))
            extract.assert_not_called()

    def test_prepared_audio_reports_model_preparation_after_extraction(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            input_path = Path(temp_dir) / "clip.mp4"
            input_path.write_bytes(b"video")
            events: list[str] = []

            def fake_extract(
                source: str,
                target: str,
                duration_limit: float | None = None,
                *,
                audio_track: int = 0,
            ) -> None:
                Path(target).write_bytes(b"wav")

            with mock.patch("maw.local_asr.extract_audio", side_effect=fake_extract):
                with mock.patch("maw.local_asr.get_duration_sec", return_value=30.0):
                    with prepared_audio(input_path, 2.0, on_event=events.append):
                        pass

            self.assertEqual(events, ["[local] 正在准备加载模型……"])

    def test_prepared_audio_passes_selected_track_to_video_extraction(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            input_path = Path(temp_dir) / "clip.mp4"
            input_path.write_bytes(b"video")
            tracks: list[int] = []

            def fake_extract(
                source: str,
                target: str,
                duration_limit: float | None = None,
                *,
                audio_track: int = 0,
            ) -> None:
                tracks.append(audio_track)
                Path(target).write_bytes(b"wav")

            with mock.patch("maw.local_asr.extract_audio", side_effect=fake_extract):
                with mock.patch("maw.local_asr.get_duration_sec", return_value=3.0):
                    with prepared_audio(input_path, audio_track=2):
                        pass

            self.assertEqual(tracks, [2])

    def test_qwen_seconds_timestamps_are_normalized_to_milliseconds(self) -> None:
        class FakeAlignResult:
            def __init__(self, items):
                self.items = items

            def __iter__(self):
                return iter(self.items)

        class FakeRuntime:
            def transcribe(self, **kwargs):
                self.kwargs = kwargs
                return [SimpleNamespace(
                    text="你好",
                    language="Chinese",
                    time_stamps=FakeAlignResult([
                        SimpleNamespace(text="你", start_time=0.123, end_time=0.456),
                        SimpleNamespace(text="好", start_time=0.456, end_time=0.9),
                    ]),
                )]

        engine = QwenAsrEngine(forced_aligner="test-aligner")
        runtime = FakeRuntime()
        engine._runtime = runtime

        result = engine.transcribe(Path("sample.wav"), language="zh")

        self.assertEqual([(item["start"], item["end"]) for item in result.items], [
            (123, 456),
            (456, 900),
        ])
        self.assertEqual(runtime.kwargs["audio"], "sample.wav")
        self.assertEqual(runtime.kwargs["language"], "Chinese")

    def test_qwen_missing_transcript_uses_alignment_text(self) -> None:
        class FakeRuntime:
            def transcribe(self, **kwargs):
                del kwargs
                return [SimpleNamespace(
                    language="Chinese",
                    time_stamps=[
                        SimpleNamespace(text="你", start_time=0.0, end_time=0.2),
                        SimpleNamespace(text="好", start_time=0.2, end_time=0.5),
                    ],
                )]

        engine = QwenAsrEngine(forced_aligner="test-aligner")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"), language="zh")

        self.assertEqual(result.text, "你好")
        self.assertEqual([item["text"] for item in result.items], ["你", "好"])

    def test_qwen_missing_text_and_language_infers_chinese_before_spacing(self) -> None:
        class FakeRuntime:
            def transcribe(self, **kwargs):
                del kwargs
                return [SimpleNamespace(
                    time_stamps=[
                        SimpleNamespace(text="你", start_time=0.0, end_time=0.2),
                        SimpleNamespace(text="好", start_time=0.2, end_time=0.5),
                    ],
                )]

        engine = QwenAsrEngine(forced_aligner="test-aligner")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.text, "你好")
        self.assertEqual(result.language, "zh")
        self.assertEqual(result.language_source, "inferred")
        self.assertEqual(result.split_mode, "continuous")
        self.assertEqual([item["text"] for item in result.items], ["你", "好"])

    def test_qwen_missing_text_and_language_keeps_word_spacing(self) -> None:
        class FakeRuntime:
            def transcribe(self, **kwargs):
                del kwargs
                return [SimpleNamespace(
                    time_stamps=[
                        SimpleNamespace(text="Hello", start_time=0.0, end_time=0.2),
                        SimpleNamespace(text="world", start_time=0.2, end_time=0.5),
                    ],
                )]

        engine = QwenAsrEngine(forced_aligner="test-aligner")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.text, "Hello world")
        self.assertEqual(result.language, "")
        self.assertEqual(result.language_source, "unknown")
        self.assertEqual(result.split_mode, "word")
        self.assertEqual([item["text"] for item in result.items], ["Hello", " world"])

    def test_qwen_invalid_alignment_without_sentence_range_uses_valid_alignment_range(self) -> None:
        class FakeRuntime:
            def transcribe(self, **kwargs):
                del kwargs
                return [SimpleNamespace(
                    text="有完整文本",
                    language="Chinese",
                    time_stamps=[
                        SimpleNamespace(text="有", start_time=0.0, end_time=0.2),
                        SimpleNamespace(text="完整", start_time=0.3, end_time=0.2),
                        SimpleNamespace(text="文本", start_time=0.4, end_time=0.6),
                    ],
                )]

        engine = QwenAsrEngine(forced_aligner="test-aligner")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.items, [])
        self.assertEqual(result.segments, [{
            "start": 0,
            "end": 600,
            "text": "有完整文本",
        }])
        self.assertEqual(
            build_local_segments(result, duration_ms=1200),
            [{"start": 0, "end": 600, "text": "有完整文本"}],
        )

    def test_qwen_zero_width_tokens_keep_text_and_sentence_splitting(self) -> None:
        words = ["Hello", "there", "world", "Next", "sentence", "works"]
        for zero_indices in ({0}, {1}, {5}, {0, 1}, {1, 2}, {0, 1, 2, 3, 4, 5}):
            with self.subTest(zero_indices=zero_indices):
                runtime = SimpleNamespace(transcribe=lambda **kwargs: [SimpleNamespace(
                    text="Hello there world. Next sentence works!",
                    language="English",
                    time_stamps=[SimpleNamespace(
                        text=word, start_time=index,
                        end_time=index if index in zero_indices else index + 1,
                    ) for index, word in enumerate(words)],
                )])
                engine = QwenAsrEngine(forced_aligner="test-aligner")
                result = engine._transcribe_one(
                    runtime, Path("sample.wav"), language="en", hotwords=[], on_event=None,
                )
                if len(zero_indices) == len(words):
                    self.assertEqual(result.items, [])
                    continue
                self.assertEqual("".join(item["text"] for item in result.items), result.text)
                self.assertTrue(all(item["end"] > item["start"] for item in result.items))
                segments = build_local_segments(result, duration_ms=6000, min_words=1, strip_tail_punct="")
                self.assertGreater(len(segments), 1)
                self.assertEqual("".join(segment["text"] for segment in segments), result.text)

    def test_qwen_zero_width_character_after_full_stop_stays_with_next_cue(self) -> None:
        words = [
            ("我昨天晚上去录音", 0.0, 2.24),
            ("了", 2.24, 2.32),
            ("我", 3.2, 3.2),
            ("昨", 3.2, 3.28),
            ("天晚上又去录歌了", 3.28, 6.0),
        ]
        text = "我昨天晚上去录音了。我昨天晚上又去录歌了。"
        runtime = SimpleNamespace(transcribe=lambda **kwargs: [SimpleNamespace(
            text=text, language="Chinese",
            time_stamps=[
                SimpleNamespace(text=word, start_time=start, end_time=end)
                for word, start, end in words
            ],
        )])
        result = QwenAsrEngine(forced_aligner="test-aligner")._transcribe_one(
            runtime, Path("sample.wav"), language="zh", hotwords=[], on_event=None,
        )
        segments = build_local_segments(result, strip_tail_punct="", duration_ms=6000)
        self.assertEqual(
            [(s["text"], s["start"], s["end"]) for s in segments],
            [("我昨天晚上去录音了。", 0, 2320), ("我昨天晚上又去录歌了。", 3200, 6000)],
        )
        self.assertEqual(result.items[2], {"text": "我昨", "start": 3200, "end": 3280})

    def test_qwen_zero_width_word_does_not_turn_long_audio_into_chunk_cues(self) -> None:
        text = "Hello there world. Next sentence works!"
        runtime = SimpleNamespace(transcribe=lambda **kwargs: [SimpleNamespace(
            text=text, language="English", time_stamps=[
                SimpleNamespace(text=word, start_time=index * 0.5,
                                end_time=index * 0.5 if index == 1 else (index + 1) * 0.5)
                for index, word in enumerate(["Hello", "there", "world", "Next", "sentence", "works"])
            ],
        )])
        engine = QwenAsrEngine(forced_aligner="test-aligner")
        engine._runtime = runtime
        with tempfile.TemporaryDirectory() as temp_dir:
            audio = Path(temp_dir) / "long.wav"
            audio.write_bytes(b"wav")
            with mock.patch("maw.local_asr.get_duration_sec", return_value=65.0), \
                    mock.patch("maw.local_asr.subprocess.run"):
                result = engine.transcribe(audio, language="en", ffmpeg_path="ffmpeg")
        segments = build_local_segments(result, duration_ms=65000, min_words=1, gap_split_ms=800, strip_tail_punct="")
        self.assertEqual(len(segments), 6)
        self.assertEqual([s["start"] for s in segments], [0, 1500, 30000, 31500, 60000, 61500])
        self.assertTrue(all(s["end"] - s["start"] < 3000 for s in segments))
        self.assertEqual("".join(s["text"] for s in segments).replace(" ", ""), text.replace(" ", "") * 3)

    def test_qwen_english_alignment_items_restore_spaces(self) -> None:
        class FakeRuntime:
            def transcribe(self, **kwargs):
                return [SimpleNamespace(
                    text="Hello, world. Next sentence works!",
                    language="English",
                    time_stamps=[
                        SimpleNamespace(text="Hello", start_time=0.0, end_time=0.4),
                        SimpleNamespace(text="world", start_time=0.4, end_time=0.9),
                        SimpleNamespace(text="Next", start_time=1.0, end_time=1.3),
                        SimpleNamespace(text="sentence", start_time=1.3, end_time=1.8),
                        SimpleNamespace(text="works", start_time=1.8, end_time=2.0),
                    ],
                )]

        engine = QwenAsrEngine(forced_aligner="test-aligner")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"), language="en")

        self.assertEqual(
            [item["text"] for item in result.items],
            ["Hello,", " world.", " Next", " sentence", " works!"],
        )
        self.assertEqual(
            [segment["text"] for segment in build_local_segments(result, strip_tail_punct="", duration_ms=2200)],
            # 默认保留全部标点，字词间空格不变。
            ["Hello, world.", " Next sentence works!"],
        )

    def test_qwen_chunk_tail_is_trimmed_only_if_it_overlaps_the_next_alignment(self) -> None:
        for next_start, expected_end in ((0.0, 30000), (0.160, 30080)):
            with self.subTest(next_start=next_start), tempfile.TemporaryDirectory() as temp_dir:
                path = Path(temp_dir) / "source.wav"
                path.touch()
                runtime = mock.Mock()
                runtime.transcribe.side_effect = [
                    [SimpleNamespace(text=text, language="English", time_stamps=[
                        SimpleNamespace(text=text, start_time=start, end_time=end),
                    ])]
                    for text, start, end in (("One.", 28.16, 30.08), ("Two.", next_start, 1.68))
                ]
                engine = QwenAsrEngine(forced_aligner="test-aligner")
                engine._runtime = runtime
                with mock.patch("maw.local_asr.get_duration_sec", return_value=60.0), mock.patch.object(
                    engine, "_extract_chunk"
                ):
                    result = engine.transcribe(path, language="en", batch_size_s=30)

                self.assertEqual(result.text, "One. Two.")
                self.assertEqual([(item["start"], item["end"]) for item in result.items],
                                 [(28160, expected_end), (30000 + round(next_start * 1000), 31680)])

    def test_qwen_long_audio_is_split_and_timestamps_are_shifted(self) -> None:
        class FakeRuntime:
            def __init__(self) -> None:
                self.calls: list[str] = []

            def transcribe(self, **kwargs):
                self.calls.append(kwargs["audio"])
                return [SimpleNamespace(
                    text="hello",
                    language="English",
                    time_stamps=[SimpleNamespace(text="hello", start_time=1.0, end_time=2.0)],
                )]

        with tempfile.TemporaryDirectory() as temp_dir:
            audio_path = Path(temp_dir) / "long.wav"
            audio_path.write_bytes(b"wav")
            runtime = FakeRuntime()
            events: list[str] = []
            engine = QwenAsrEngine(forced_aligner="test-aligner")
            engine._runtime = runtime

            with mock.patch("maw.local_asr.get_duration_sec", return_value=65.0):
                with mock.patch("maw.local_asr.subprocess.run") as run:
                    result = engine.transcribe(
                        audio_path,
                        language="en",
                        batch_size_s=QWEN_DEFAULT_CHUNK_SECONDS,
                        on_event=events.append,
                        ffmpeg_path="ffmpeg",
                    )

        self.assertEqual(len(runtime.calls), 3)
        self.assertEqual(run.call_count, 3)
        self.assertEqual(
            [(item["start"], item["end"]) for item in result.items],
            [(1000, 2000), (31000, 32000), (61000, 62000)],
        )
        self.assertEqual(result.text, "hello hello hello")
        self.assertTrue(any("将分为 3 段识别" in event for event in events))
        self.assertTrue(any("长音频分块识别完成" in event for event in events))

    def test_engine_factory_does_not_import_optional_runtime(self) -> None:
        qwen = create_local_engine("qwen-asr")
        funasr = create_local_engine("funasr")

        self.assertEqual(qwen.model, QWEN_DEFAULT_MODEL)
        self.assertEqual(qwen.forced_aligner, QWEN_DEFAULT_FORCED_ALIGNER)
        self.assertEqual(funasr.model, FUNASR_DEFAULT_MODEL)

    def test_engine_factory_supports_qwen_17b_and_funasr_model_defaults(self) -> None:
        qwen = create_local_engine("qwen-asr", model="Qwen/Qwen3-ASR-1.7B")
        sensevoice = create_local_engine("funasr", model="iic/SenseVoiceSmall")
        nano = create_local_engine("funasr", model="FunAudioLLM/Fun-ASR-Nano-2512")

        self.assertEqual(qwen.model, "Qwen/Qwen3-ASR-1.7B")
        self.assertEqual(qwen.forced_aligner, QWEN_DEFAULT_FORCED_ALIGNER)
        self.assertEqual(sensevoice.vad_model, "fsmn-vad")
        self.assertTrue(sensevoice.rich_postprocess)
        self.assertEqual(sensevoice.vad_max_single_segment_time, 30000)
        self.assertTrue(nano.trust_remote_code)
        self.assertEqual(nano.vad_model, "fsmn-vad")
        self.assertEqual(nano.vad_max_single_segment_time, 30000)

    def test_engine_factory_supports_moss(self) -> None:
        moss = create_local_engine("moss")

        self.assertEqual(moss.model, MOSS_DEFAULT_MODEL)

    def test_engine_factory_supports_firered_without_importing_sherpa(self) -> None:
        engine = create_local_engine("firered")

        self.assertIsInstance(engine, FireRedAsrEngine)
        self.assertEqual(engine.model, FIRERED_DEFAULT_MODEL)
        self.assertEqual(engine.model_path, "")

        custom = create_local_engine("fire-red", model_path="D:/models/firered")
        self.assertIsInstance(custom, FireRedAsrEngine)
        self.assertEqual(custom.model_path, "D:/models/firered")

    def test_firered_uses_cpu_when_shared_device_preference_is_cuda(self) -> None:
        engine = create_local_engine("firered", device="cuda")

        self.assertEqual(engine.requested_device, "cuda")
        self.assertEqual(engine.device, "cpu")

    def test_firered_can_disable_ct_punc(self) -> None:
        engine = create_local_engine("firered", use_punc=False)

        self.assertFalse(engine.use_punc)

    def test_firered_ct_punc_text_obeys_shared_split_configuration(self) -> None:
        from maw.asr.segmentation import configure_extra_strong_punct

        self.addCleanup(configure_extra_strong_punct, None)
        items = [{"text": "前面。", "start": 0, "end": 500}, {"text": "后面。", "start": 500, "end": 1000}]
        native = [{**item, "items": [item]} for item in items]
        backend = SimpleNamespace(decode=lambda _: SimpleNamespace(
            text="前面后面", tokens=["前", "面", "后", "面"],
            timestamps=[0.0, 0.25, 0.5, 0.75], duration_ms=1000,
        ))
        engine = FireRedAsrEngine()
        with mock.patch("maw.local_asr.punctuate_timed_tokens", return_value=native):
            result = engine._decode_one(backend, Path("sample.wav"), language="zh", on_event=None)
        configure_extra_strong_punct("")
        self.assertEqual([s["text"] for s in build_local_segments(result, duration_ms=1000)], ["前面。后面。"])
        configure_extra_strong_punct("。")
        self.assertEqual([s["text"] for s in build_local_segments(result, duration_ms=1000)], ["前面。", "后面。"])

    def test_engine_factory_supports_whisper(self) -> None:
        engine = create_local_engine("whisper")

        self.assertIsInstance(engine, WhisperEngine)
        self.assertEqual(engine.model, WHISPER_DEFAULT_MODEL)
        self.assertEqual(engine.model_path, WHISPER_DEFAULT_MODEL)

        local_dir = "D:/models/faster-whisper-large-v3-ct2"
        local = create_local_engine("whisper", model=local_dir)
        self.assertEqual(local.model, local_dir)
        self.assertEqual(local.model_path, local_dir)

    def test_whisper_runtime_import_is_lazy(self) -> None:
        engine = create_local_engine("whisper")

        with mock.patch.dict("sys.modules", {"faster_whisper": None}):
            with self.assertRaisesRegex(RuntimeError, "faster-whisper"):
                engine._load()

    def test_whisper_download_root_follows_cache_env_for_model_ids(self) -> None:
        captured: dict[str, object] = {}
        model_refs: list[str] = []

        def fake_whisper_model(model_ref: str, **kwargs: object) -> object:
            model_refs.append(model_ref)
            captured.update(kwargs)
            return object()

        faster_whisper_module = SimpleNamespace(WhisperModel=fake_whisper_model)
        with tempfile.TemporaryDirectory() as temp_dir:
            cache_root = Path(temp_dir) / "model-cache"
            cache_root.mkdir()
            hub_cache = cache_root / "huggingface" / "hub"
            with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
                with mock.patch("maw.local_asr.resolve_device", return_value="cpu"):
                    # 运行时环境同时注入两个变量（model_cache_environment）；
                    # 显式 download_root 必须与 HF_HUB_CACHE 的 hub 目录一致，
                    # 而不是 MAW_MODEL_CACHE_ROOT 裸根——否则 models--* 仓库
                    # 会落在缓存根本体，偏离统一的缓存发现布局。
                    with mock.patch.dict(os.environ, {
                        "MAW_MODEL_CACHE_ROOT": str(cache_root),
                        "HF_HUB_CACHE": str(hub_cache),
                    }):
                        create_local_engine("whisper")._load()
                        self.assertEqual(model_refs, [WHISPER_DEFAULT_MODEL])
                        self.assertEqual(captured.get("download_root"), str(hub_cache))

                    # 只注入裸根时按约定派生 hub 子目录。
                    with mock.patch.dict(os.environ, {
                        "MAW_MODEL_CACHE_ROOT": str(cache_root),
                        "HF_HUB_CACHE": "",
                        "HUGGINGFACE_HUB_CACHE": "",
                    }):
                        captured.clear()
                        create_local_engine("whisper")._load()
                        self.assertEqual(captured.get("download_root"), str(hub_cache))

                    captured.clear()
                    create_local_engine("whisper", model=str(cache_root))._load()
                    self.assertNotIn("download_root", captured)

    def test_whisper_auto_falls_back_to_cpu_when_cuda_runtime_is_unavailable(self) -> None:
        calls: list[dict[str, object]] = []
        events: list[str] = []

        def fake_whisper_model(model_ref: str, **kwargs: object) -> object:
            del model_ref
            calls.append(kwargs)
            if kwargs["device"] == "cuda":
                raise RuntimeError("Library cublas64_12.dll is not found or cannot be loaded")
            return object()

        faster_whisper_module = SimpleNamespace(WhisperModel=fake_whisper_model)
        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                runtime = create_local_engine("whisper", device="auto")._load(events.append)

        self.assertIsNotNone(runtime)
        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])
        self.assertEqual([call["compute_type"] for call in calls], ["float16", "int8"])
        self.assertTrue(any("自动回退到 CPU" in event for event in events))

    def test_whisper_explicit_cuda_does_not_fall_back(self) -> None:
        calls: list[dict[str, object]] = []

        def fake_whisper_model(model_ref: str, **kwargs: object) -> object:
            del model_ref
            calls.append(kwargs)
            raise RuntimeError("Library cublas64_12.dll is not found or cannot be loaded")

        faster_whisper_module = SimpleNamespace(WhisperModel=fake_whisper_model)
        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                with self.assertRaisesRegex(LocalAsrError, "模型加载失败") as ctx:
                    create_local_engine("whisper", device="cuda")._load()

        message = str(ctx.exception)
        # 保留原始报错并给出可操作指引（改选 CPU / 安装匹配运行库），而不是只报加载失败。
        self.assertIn("cublas64_12.dll", message)
        self.assertIn("明确设为 CPU", message)
        self.assertIn("CUDA 12", message)
        self.assertIn("cuDNN 9", message)
        self.assertEqual([call["device"] for call in calls], ["cuda"])

    def test_whisper_cuda_library_error_classification(self) -> None:
        from maw.local_asr import _is_missing_cuda_runtime_error

        missing = (
            "Library cublas64_12.dll is not found or cannot be loaded",
            "Library libcublas.so.12 is not found or cannot be loaded",
            "Library cublasLt64_12.dll is not found or cannot be loaded",
            "Library cudnn64_9.dll is not found or cannot be loaded",
            "Library libcudnn.so.9 is not found or cannot be loaded",
            "cuDNN is not loaded",
            "cuBLAS is not loaded",
        )
        for message in missing:
            with self.subTest(error=message):
                self.assertTrue(_is_missing_cuda_runtime_error(RuntimeError(message)))

        unrelated = (
            "CUDA out of memory. Tried to allocate 2.00 GiB",
            "CUDA error: invalid device function",
            "Unable to open file 'model.bin'",
            "Library foo.dll is not found or cannot be loaded",
            "Could not load model",
        )
        for message in unrelated:
            with self.subTest(error=message, expected=False):
                self.assertFalse(_is_missing_cuda_runtime_error(RuntimeError(message)))

    def test_whisper_auto_retries_on_cpu_when_transcribe_call_misses_cuda_library(self) -> None:
        cuda_runtime = _ScriptedWhisperRuntime(
            call_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
        )
        cpu_runtime = _ScriptedWhisperRuntime(segments=[
            _whisper_word_segment("你好。", 0.0, 1.0),
            _whisper_word_segment("世界。", 1.2, 2.0),
        ])
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": cuda_runtime,
            "cpu": cpu_runtime,
        })
        events: list[str] = []
        engine = create_local_engine("whisper", device="auto")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                result = engine.transcribe(
                    Path("sample.wav"),
                    language="zh",
                    hotwords=["MAW"],
                    on_event=events.append,
                )

        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])
        self.assertEqual([call["compute_type"] for call in calls], ["float16", "int8"])
        self.assertEqual(result.text, "你好。世界。")
        # CPU 重试沿用相同的语言与热词参数。
        self.assertEqual(cuda_runtime.transcribe_calls, cpu_runtime.transcribe_calls)
        self.assertEqual(cpu_runtime.transcribe_calls[0]["language"], "zh")
        self.assertEqual(cpu_runtime.transcribe_calls[0]["hotwords"], "MAW")
        self.assertTrue(any(
            "自动回退到 CPU" in event and "速度可能变慢" in event
            for event in events
        ))
        self.assertEqual(events.count("[local] transcribing: sample.wav"), 2)

    def test_whisper_auto_retries_on_cpu_when_first_iteration_misses_cuda_library(self) -> None:
        cuda_runtime = _ScriptedWhisperRuntime(
            segments=[_whisper_word_segment("你好。", 0.0, 1.0)],
            iteration_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
            fail_after=0,
        )
        cpu_runtime = _ScriptedWhisperRuntime(segments=[
            _whisper_word_segment("你好。", 0.0, 1.0),
            _whisper_word_segment("世界。", 1.2, 2.0),
        ])
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": cuda_runtime,
            "cpu": cpu_runtime,
        })
        engine = create_local_engine("whisper", device="auto")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                result = engine.transcribe(Path("sample.wav"))

        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])
        self.assertEqual(result.text, "你好。世界。")
        self.assertEqual(
            [item["text"] for item in result.items],
            ["你", "好", "。", "世", "界", "。"],
        )

    def test_whisper_auto_cpu_retry_discards_partial_gpu_segments(self) -> None:
        cuda_runtime = _ScriptedWhisperRuntime(
            segments=[
                _whisper_word_segment("GPU半段。", 0.0, 1.0),
                _whisper_word_segment("不会到达。", 1.2, 2.0),
            ],
            iteration_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
            fail_after=1,
        )
        cpu_runtime = _ScriptedWhisperRuntime(segments=[
            _whisper_word_segment("你好。", 0.0, 1.0),
            _whisper_word_segment("世界。", 1.2, 2.0),
        ])
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": cuda_runtime,
            "cpu": cpu_runtime,
        })
        engine = create_local_engine("whisper", device="auto")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                result = engine.transcribe(Path("sample.wav"))

        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])
        # 从头重试：结果只来自 CPU，不混入 GPU 已产出的半段，也不重复。
        self.assertEqual(result.text, "你好。世界。")
        self.assertNotIn("GPU半段", result.text)
        self.assertEqual(
            [item["text"] for item in result.items],
            ["你", "好", "。", "世", "界", "。"],
        )

    def test_whisper_releases_failed_runtime_before_starting_cpu(self) -> None:
        import weakref

        class UnavailableCuda:
            def transcribe(self, *args, **kwargs):
                raise RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE)

        previous = None
        def factory(model, *, device, **kwargs):
            nonlocal previous
            if device == "cuda":
                runtime = UnavailableCuda()
                previous = weakref.ref(runtime)
                return runtime
            self.assertIsNone(previous())
            return _ScriptedWhisperRuntime(segments=[_whisper_word_segment("好", 0.0, 1.0)])

        with mock.patch.dict("sys.modules", {"faster_whisper": SimpleNamespace(WhisperModel=factory)}), \
             mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
            result = create_local_engine("whisper", device="auto").transcribe(Path("sample.wav"))
        self.assertEqual(result.text, "好")

    def test_whisper_auto_cpu_retry_failure_reports_both_errors(self) -> None:
        cuda_runtime = _ScriptedWhisperRuntime(
            call_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
        )
        cpu_runtime = _ScriptedWhisperRuntime(call_error=RuntimeError("cpu int8 boom"))
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": cuda_runtime,
            "cpu": cpu_runtime,
        })
        engine = create_local_engine("whisper", device="auto")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                with self.assertRaises(LocalAsrError) as ctx:
                    engine.transcribe(Path("sample.wav"))

        message = str(ctx.exception)
        self.assertIn(_CUDA_LIBRARY_LOAD_MESSAGE, message)
        self.assertIn("cpu int8 boom", message)
        # 只重试一次：没有第三次构造，防止无限重试。
        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])

    def test_whisper_explicit_cuda_transcribe_library_error_is_actionable(self) -> None:
        cuda_runtime = _ScriptedWhisperRuntime(
            call_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
        )
        cpu_runtime = _ScriptedWhisperRuntime()
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": cuda_runtime,
            "cpu": cpu_runtime,
        })
        engine = create_local_engine("whisper", device="cuda")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                with self.assertRaises(LocalAsrError) as ctx:
                    engine.transcribe(Path("sample.wav"))

        message = str(ctx.exception)
        self.assertIn(_CUDA_LIBRARY_LOAD_MESSAGE, message)
        self.assertIn("明确设为 CPU", message)
        self.assertIn("CUDA 12", message)
        self.assertIn("cuDNN 9", message)
        self.assertIn("进程搜索路径", message)
        # 显式 CUDA 不自动降级。
        self.assertEqual([call["device"] for call in calls], ["cuda"])

    def test_whisper_auto_keeps_non_library_errors_at_transcribe(self) -> None:
        for message in (
            "CUDA out of memory. Tried to allocate 2.00 GiB",
            "Unable to open file 'model.bin'",
        ):
            with self.subTest(error=message):
                cuda_runtime = _ScriptedWhisperRuntime(call_error=RuntimeError(message))
                cpu_runtime = _ScriptedWhisperRuntime()
                calls, faster_whisper_module = _fake_whisper_module({
                    "cuda": cuda_runtime,
                    "cpu": cpu_runtime,
                })
                engine = create_local_engine("whisper", device="auto")

                with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
                    with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                        with self.assertRaises(RuntimeError) as ctx:
                            engine.transcribe(Path("sample.wav"))

                self.assertNotIsInstance(ctx.exception, LocalAsrError)
                self.assertIn(message, str(ctx.exception))
                self.assertEqual([call["device"] for call in calls], ["cuda"])

    def test_whisper_constructor_non_library_errors_do_not_fall_back(self) -> None:
        for message in (
            "CUDA out of memory. Tried to allocate 2.00 GiB",
            "Unable to open file 'model.bin'",
        ):
            with self.subTest(error=message):
                calls, faster_whisper_module = _fake_whisper_module({
                    "cuda": RuntimeError(message),
                    "cpu": _ScriptedWhisperRuntime(),
                })
                engine = create_local_engine("whisper", device="auto")

                with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
                    with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                        with self.assertRaisesRegex(LocalAsrError, "模型加载失败") as ctx:
                            engine._load()

                self.assertIn(message, str(ctx.exception))
                # 显存不足 / 模型损坏不是缺运行库：不自动回退 CPU。
                self.assertEqual([call["device"] for call in calls], ["cuda"])

    def test_whisper_explicit_cpu_does_not_retry(self) -> None:
        cpu_runtime = _ScriptedWhisperRuntime(
            call_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
        )
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": _ScriptedWhisperRuntime(),
            "cpu": cpu_runtime,
        })
        engine = create_local_engine("whisper", device="cpu")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cpu"):
                with self.assertRaises(RuntimeError) as ctx:
                    engine.transcribe(Path("sample.wav"))

        self.assertNotIsInstance(ctx.exception, LocalAsrError)
        self.assertIn(_CUDA_LIBRARY_LOAD_MESSAGE, str(ctx.exception))
        self.assertEqual([call["device"] for call in calls], ["cpu"])

    def test_whisper_reuses_cpu_runtime_after_inference_fallback(self) -> None:
        cuda_runtime = _ScriptedWhisperRuntime(
            call_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
        )
        cpu_runtime = _ScriptedWhisperRuntime(segments=[
            _whisper_word_segment("你好。", 0.0, 1.0),
        ])
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": cuda_runtime,
            "cpu": cpu_runtime,
        })
        engine = create_local_engine("whisper", device="auto")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                first = engine.transcribe(Path("sample.wav"))
                second = engine.transcribe(Path("sample.wav"))

        # 回退成功后缓存 CPU runtime：第二次调用不再构造模型。
        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])
        self.assertEqual(len(cpu_runtime.transcribe_calls), 2)
        self.assertEqual(first.text, second.text)

    def test_whisper_constructor_cpu_fallback_failure_reports_both_errors(self) -> None:
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
            "cpu": RuntimeError("cpu int8 construct boom"),
        })
        engine = create_local_engine("whisper", device="auto")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                with self.assertRaises(LocalAsrError) as ctx:
                    engine._load()

        message = str(ctx.exception)
        self.assertIn(_CUDA_LIBRARY_LOAD_MESSAGE, message)
        self.assertIn("cpu int8 construct boom", message)
        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])

    def test_whisper_after_constructor_fallback_transcribe_error_stays_raw(self) -> None:
        # 构造期已回退到 CPU 后，转写阶段再遇到缺库文案也不再触发第二次恢复。
        cpu_runtime = _ScriptedWhisperRuntime(
            call_error=RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
        )
        calls, faster_whisper_module = _fake_whisper_module({
            "cuda": RuntimeError(_CUDA_LIBRARY_LOAD_MESSAGE),
            "cpu": cpu_runtime,
        })
        engine = create_local_engine("whisper", device="auto")

        with mock.patch.dict("sys.modules", {"faster_whisper": faster_whisper_module}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cuda"):
                with self.assertRaises(RuntimeError) as ctx:
                    engine.transcribe(Path("sample.wav"))

        self.assertNotIsInstance(ctx.exception, LocalAsrError)
        self.assertIn(_CUDA_LIBRARY_LOAD_MESSAGE, str(ctx.exception))
        # 构造期一次 CUDA + 一次 CPU；转写失败后不再有第二次 CPU 重试。
        self.assertEqual([call["device"] for call in calls], ["cuda", "cpu"])


    def test_whisper_word_timestamps_are_normalized_to_milliseconds(self) -> None:
        class FakeRuntime:
            def __init__(self) -> None:
                self.audio = ""
                self.kwargs: dict[str, object] = {}

            def transcribe(self, audio: str, **kwargs: object):
                self.audio = audio
                self.kwargs = kwargs
                segment = SimpleNamespace(
                    start=0.1,
                    end=0.9,
                    text=" 你好。",
                    words=[
                        SimpleNamespace(word="你", start=0.123, end=0.456),
                        SimpleNamespace(word="好。", start=0.456, end=0.9),
                    ],
                )
                return [segment], SimpleNamespace(language="zh")

        engine = create_local_engine("whisper")
        runtime = FakeRuntime()
        engine._runtime = runtime

        result = engine.transcribe(Path("sample.wav"), language="zh", hotwords=["MAW"])

        self.assertEqual([(item["start"], item["end"]) for item in result.items], [
            (123, 456),
            (456, 900),
        ])
        self.assertEqual(result.text, "你好。")
        self.assertEqual(result.language, "zh")
        self.assertEqual(runtime.audio, "sample.wav")
        self.assertTrue(runtime.kwargs["word_timestamps"])
        self.assertTrue(runtime.kwargs["vad_filter"])
        self.assertFalse(runtime.kwargs["condition_on_previous_text"])
        self.assertEqual(
            runtime.kwargs["vad_parameters"],
            {"min_silence_duration_ms": WHISPER_DEFAULT_VAD_MIN_SILENCE_MS},
        )
        self.assertEqual(runtime.kwargs["language"], "zh")
        self.assertEqual(runtime.kwargs["hotwords"], "MAW")

    def test_whisper_english_items_keep_inter_word_spacing(self) -> None:
        class FakeRuntime:
            def transcribe(self, audio: str, **kwargs: object):
                segments = [
                    SimpleNamespace(
                        start=0.0,
                        end=0.9,
                        text="Hello, world.",
                        words=[
                            SimpleNamespace(word="Hello,", start=0.0, end=0.4),
                            SimpleNamespace(word="world.", start=0.4, end=0.9),
                        ],
                    ),
                    SimpleNamespace(
                        start=1.0,
                        end=2.0,
                        text="Next sentence works!",
                        words=[
                            SimpleNamespace(word="Next", start=1.0, end=1.0),
                            SimpleNamespace(word="sentence", start=1.3, end=1.6),
                            SimpleNamespace(word="works!", start=1.6, end=2.0),
                        ],
                    ),
                ]
                return segments, SimpleNamespace(language="en")

        engine = create_local_engine("whisper")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"))

        # 跨 Whisper 句段边界也要保留英文单词间的前导空格（与 Qwen 对齐路径一致）。
        self.assertEqual([item["text"] for item in result.items], [
            "Hello,", " world.", " Next", " sentence", " works!",
        ])
        self.assertEqual(result.text, "Hello, world. Next sentence works!")
        self.assertEqual(result.timestamp_granularity, "word")
        self.assertEqual(
            [segment["text"] for segment in build_local_segments(result, strip_tail_punct="", duration_ms=2000)],
            # 默认保留英文句尾句号。
            ["Hello, world.", " Next sentence works!"],
        )

    def test_whisper_segment_without_words_keeps_sentence_boundary(self) -> None:
        class FakeRuntime:
            def transcribe(self, audio: str, **kwargs: object):
                segments = [
                    SimpleNamespace(
                        start=0.0,
                        end=0.0,
                        text=" 只有句子级时间戳。",
                        words=None,
                    ),
                ]
                return segments, SimpleNamespace(language="zh")

        engine = create_local_engine("whisper")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.items, [])
        self.assertEqual(result.segments, [{
            "start": 0,
            "end": 0,
            "text": "只有句子级时间戳。",
        }])
        self.assertEqual(result.timestamp_granularity, "segment")
        self.assertEqual(build_local_segments(result, duration_ms=2000)[0]["end"], 100)

    def test_whisper_invalid_word_timestamps_do_not_claim_word_precision(self) -> None:
        class FakeRuntime:
            def transcribe(self, audio: str, **kwargs: object):
                del audio, kwargs
                return [
                    SimpleNamespace(
                        start=0.0,
                        end=1.0,
                        text="有精确字词。",
                        words=[
                            SimpleNamespace(word="有", start=0.0, end=0.2),
                            SimpleNamespace(word="精确", start=0.2, end=0.6),
                            SimpleNamespace(word="字词。", start=0.6, end=1.0),
                        ],
                    ),
                    SimpleNamespace(
                        start=1.2,
                        end=2.0,
                        text="只有句子级时间码。",
                        words=[SimpleNamespace(word="只有句子级时间码。", start=2.0, end=1.9)],
                    ),
                ], SimpleNamespace(language="zh")

        engine = create_local_engine("whisper")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.timestamp_granularity, "segment")
        self.assertEqual(result.segments[0]["items"][0]["text"], "有")
        self.assertNotIn("items", result.segments[1])
        self.assertEqual(
            [segment["text"] for segment in build_local_segments(result, strip_tail_punct="", duration_ms=2200)],
            ["有精确字词。", "只有句子级时间码。"],
        )

    def test_whisper_generator_words_are_not_consumed_and_can_supply_text(self) -> None:
        class FakeRuntime:
            def transcribe(self, audio: str, **kwargs: object):
                del audio, kwargs
                words = (
                    word for word in [
                        SimpleNamespace(word="你", start=0.0, end=0.2),
                        SimpleNamespace(word="好", start=0.2, end=0.5),
                    ]
                )
                return [SimpleNamespace(
                    start=0.0,
                    end=0.5,
                    text="",
                    words=words,
                )], SimpleNamespace(language="zh")

        engine = create_local_engine("whisper")
        engine._runtime = FakeRuntime()

        result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.text, "你好")
        self.assertEqual([item["text"] for item in result.items], ["你", "好"])
        self.assertEqual(result.timestamp_granularity, "char")

    def test_moss_default_revision_is_pinned(self) -> None:
        self.assertRegex(MOSS_DEFAULT_REVISION, r"^[0-9a-f]{40}$")

    def test_moss_default_revision_is_forwarded_to_snapshot_download(self) -> None:
        """默认模型的 commit pin 在快照下载阶段生效；加载阶段面向本地目录。"""
        engine = create_local_engine("moss")
        model = mock.Mock()
        model.to.return_value = model
        model.eval.return_value = model
        processor = object()
        auto_model = mock.Mock()
        auto_model.from_pretrained.return_value = model
        auto_processor = mock.Mock()
        auto_processor.from_pretrained.return_value = processor
        torch = SimpleNamespace(
            bfloat16="bfloat16",
            float32="float32",
            device=lambda value: SimpleNamespace(type=value),
        )
        attention = mock.Mock(return_value=(model, {}))
        snapshot = HubSnapshot(Path("/tmp/moss-snapshot"), "cache")
        with mock.patch.dict("sys.modules", {
            "torch": torch,
            "transformers": SimpleNamespace(
                AutoModelForCausalLM=auto_model,
                AutoProcessor=auto_processor,
            ),
            "moss_transcribe_diarize.attention": SimpleNamespace(
                load_model_with_attention_fallback=attention,
            ),
        }):
            with mock.patch("maw.local_asr.resolve_device", return_value="cpu"):
                with mock.patch(
                    "maw.local_asr.prepare_hub_snapshot",
                    return_value=snapshot,
                ) as prepare:
                    engine._load()

        self.assertEqual(prepare.call_args.args[0], MOSS_DEFAULT_MODEL)
        self.assertEqual(prepare.call_args.kwargs["revision"], MOSS_DEFAULT_REVISION)
        self.assertEqual(attention.call_args.args[0], str(snapshot.path))
        self.assertNotIn("model_loader", attention.call_args.kwargs)
        self.assertNotIn("revision", auto_processor.from_pretrained.call_args.kwargs)
        self.assertEqual(auto_processor.from_pretrained.call_args.args[0], str(snapshot.path))

    def test_moss_transcript_is_normalized_to_speaker_segments(self) -> None:
        class FakeModel:
            def parameters(self):
                return iter([SimpleNamespace(device="cpu", dtype="float32")])

        engine = create_local_engine("moss")
        engine._runtime = (FakeModel(), object(), {})
        parsed = [
            SimpleNamespace(start=0.5, end=1.25, speaker="S01", text="你好"),
            SimpleNamespace(start=1.5, end=1.5, speaker="S02", text="世界"),
        ]
        with mock.patch("maw.local_asr.get_duration_sec", return_value=2.0):
            with mock.patch.dict("sys.modules", {
                "moss_transcribe_diarize": SimpleNamespace(parse_transcript=mock.Mock(return_value=parsed)),
                "moss_transcribe_diarize.inference_utils": SimpleNamespace(
                    build_transcription_messages=mock.Mock(return_value=[]),
                    generate_transcription=mock.Mock(return_value={"text": "你好世界"}),
                ),
            }):
                with mock.patch("maw.local_asr.MossDiarizeEngine._load", return_value=engine._runtime):
                    result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.items, [])
        self.assertEqual(result.language, "zh")
        self.assertEqual(result.language_source, "inferred")
        self.assertEqual(result.split_mode, "continuous")
        self.assertEqual(result.timestamp_granularity, "segment")
        self.assertEqual([segment["speaker"] for segment in result.segments], ["S01", "S02"])
        self.assertTrue(all("items" not in segment for segment in result.segments))
        self.assertEqual([segment["speaker"] for segment in build_local_segments(
            result, duration_ms=2000,
        )], ["S01", "S02"])

    def test_moss_preserves_text_when_any_segment_has_invalid_time(self) -> None:
        class FakeModel:
            def parameters(self):
                return iter([SimpleNamespace(device="cpu", dtype="float32")])

        engine = create_local_engine("moss")
        engine._runtime = (FakeModel(), object(), {})
        parsed = [
            SimpleNamespace(start=-0.5, end=0.5, speaker="S01", text="负数"),
            SimpleNamespace(start=0.5, end=0.5, speaker="S01", text="零长"),
            SimpleNamespace(start=0.75, end=1.25, speaker="S01", text="有效"),
        ]
        with mock.patch("maw.local_asr.get_duration_sec", return_value=2.0):
            with mock.patch.dict("sys.modules", {
                "moss_transcribe_diarize": SimpleNamespace(parse_transcript=mock.Mock(return_value=parsed)),
                "moss_transcribe_diarize.inference_utils": SimpleNamespace(
                    build_transcription_messages=mock.Mock(return_value=[]),
                    generate_transcription=mock.Mock(return_value={"text": "负数零长有效"}),
                ),
            }):
                with mock.patch("maw.local_asr.MossDiarizeEngine._load", return_value=engine._runtime):
                    result = engine.transcribe(Path("sample.wav"))

        self.assertEqual(result.text, "负数零长有效")
        self.assertEqual(result.segments, [])
        self.assertEqual(
            build_local_segments(result, duration_ms=2000),
            [{"start": 0, "end": 2000, "text": "负数零长有效"}],
        )

    def test_moss_warns_when_generation_reaches_output_limit(self) -> None:
        class FakeModel:
            def parameters(self):
                return iter([SimpleNamespace(device="cpu", dtype="float32")])

        engine = create_local_engine("moss")
        engine._runtime = (FakeModel(), object(), {})
        events: list[str] = []
        with mock.patch("maw.local_asr.get_duration_sec", return_value=2.0):
            with mock.patch.dict("sys.modules", {
                "moss_transcribe_diarize": SimpleNamespace(parse_transcript=lambda _text: []),
                "moss_transcribe_diarize.inference_utils": SimpleNamespace(
                    build_transcription_messages=lambda _path: [],
                    generate_transcription=lambda *_args, **_kwargs: {
                        "text": "", "generated_tokens": MOSS_MAX_NEW_TOKENS,
                    },
                ),
            }):
                engine.transcribe(Path("sample.wav"), on_event=events.append)

        self.assertTrue(any("达到最大 token 数" in event for event in events))

    def test_moss_reports_generation_progress_when_runtime_supports_callbacks(self) -> None:
        class FakeModel:
            def parameters(self):
                return iter([SimpleNamespace(device="cpu", dtype="float32")])

        calls: dict[str, object] = {}

        def fake_generate(
            *_args: object,
            input_callback=None,
            token_callback=None,
            **_kwargs: object,
        ) -> dict[str, object]:
            calls["input_callback"] = input_callback
            calls["token_callback"] = token_callback
            if input_callback:
                input_callback(12)
            if token_callback:
                token_callback(32)
            return {"text": "", "generated_tokens": 32}

        engine = create_local_engine("moss")
        engine._runtime = (FakeModel(), object(), {})
        events: list[str] = []
        with mock.patch("maw.local_asr.get_duration_sec", return_value=2.0):
            with mock.patch.dict("sys.modules", {
                "moss_transcribe_diarize": SimpleNamespace(parse_transcript=lambda _text: []),
                "moss_transcribe_diarize.inference_utils": SimpleNamespace(
                    build_transcription_messages=lambda _path: [],
                    generate_transcription=fake_generate,
                ),
            }):
                engine.transcribe(Path("sample.wav"), on_event=events.append)

        self.assertIsNotNone(calls["input_callback"])
        self.assertIsNotNone(calls["token_callback"])
        self.assertTrue(any("音频特征已准备" in event for event in events))
        self.assertTrue(any("已生成 32 tokens" in event for event in events))
        self.assertTrue(any("生成完成：共 32 tokens" in event for event in events))

    def test_sensevoice_requests_sentence_timestamps_and_preserves_cues(self) -> None:
        class FakeRuntime:
            def generate(self, **kwargs):
                self.kwargs = kwargs
                return [{
                    "text": "First sentence. Second sentence.",
                    "lang": "en",
                    "sentence_info": [
                        {"sentence": "First sentence.", "start": 100, "end": 900},
                        {"sentence": "Second sentence.", "start": 1100, "end": 2100},
                    ],
                }]

        engine = create_local_engine("funasr", model="iic/SenseVoiceSmall")
        runtime = FakeRuntime()
        engine._runtime = runtime

        result = engine.transcribe(Path("sample.wav"), language="en")

        self.assertTrue(runtime.kwargs["sentence_timestamp"])
        self.assertTrue(runtime.kwargs["use_itn"])
        self.assertTrue(runtime.kwargs["merge_vad"])
        self.assertEqual(runtime.kwargs["merge_length_s"], 15)
        self.assertEqual([segment["text"] for segment in result.segments], [
            "First sentence.",
            "Second sentence.",
        ])

    def test_fun_asr_nano_uses_vad_and_splits_character_timestamps(self) -> None:
        class FakeRuntime:
            def generate(self, **kwargs):
                self.kwargs = kwargs
                text = "First sentence works here. Second sentence works too."
                return [{
                    "text": text,
                    "lang": "en",
                    "timestamps": [
                        {
                            "token": char,
                            "start_time": index * 0.05,
                            "end_time": (index + 1) * 0.05,
                        }
                        for index, char in enumerate(text)
                    ],
                }]

        engine = create_local_engine(
            "funasr",
            model="FunAudioLLM/Fun-ASR-Nano-2512",
        )
        runtime = FakeRuntime()
        engine._runtime = runtime

        result = engine.transcribe(Path("sample.wav"), language="en")

        self.assertEqual(runtime.kwargs["batch_size_s"], 300)
        self.assertTrue(runtime.kwargs["sentence_timestamp"])
        segments = build_local_segments(result, strip_tail_punct="", duration_ms=2000)
        self.assertEqual([segment["text"] for segment in segments], [
            # 默认保留英文句尾句号。
            "First sentence works here.",
            " Second sentence works too.",
        ])

    def test_fun_asr_runtime_import_is_lazy(self) -> None:
        engine = FunAsrEngine()

        with mock.patch.dict("sys.modules", {"funasr": None}):
            with self.assertRaisesRegex(RuntimeError, "funasr"):
                engine._load()

    def test_resolve_device_auto_without_torch_falls_back_to_cpu(self) -> None:
        with mock.patch.dict("sys.modules", {"torch": None}):
            self.assertEqual(resolve_device("auto"), "cpu")

    def test_resolve_device_auto_prefers_available_cuda(self) -> None:
        class FakeCuda:
            @staticmethod
            def is_available() -> bool:
                return True

        class FakeTorch:
            cuda = FakeCuda()

        with mock.patch.dict("sys.modules", {"torch": FakeTorch()}):
            self.assertEqual(resolve_device("auto"), "cuda")

    def test_resolve_device_auto_uses_cpu_when_mps_is_available(self) -> None:
        fake_torch = SimpleNamespace(
            cuda=SimpleNamespace(is_available=lambda: False),
            backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: True)),
        )

        with mock.patch.dict("sys.modules", {"torch": fake_torch}):
            self.assertEqual(resolve_device("auto", allow_mps=True), "cpu")
            self.assertEqual(resolve_device("auto"), "cpu")
            self.assertEqual(resolve_device("mps", allow_mps=True), "mps")
            with self.assertRaisesRegex(ValueError, "device must be one of"):
                resolve_device("mps")

    def test_qwen_cuda_inference_scope_surrounds_transcription_only(self) -> None:
        context = mock.MagicMock()
        inference_mode = mock.Mock(return_value=context)
        runtime = mock.Mock()

        def transcribe(**_kwargs):
            context.__enter__.assert_called_once_with()
            context.__exit__.assert_not_called()
            return [{"text": "hello", "language": "English"}]

        runtime.transcribe.side_effect = transcribe
        fake_torch = SimpleNamespace(float16="float16", inference_mode=inference_mode)
        fake_qwen = SimpleNamespace(Qwen3ASRModel=SimpleNamespace(from_pretrained=mock.Mock(return_value=runtime)))
        engine = QwenAsrEngine(model="test-model", device="cuda", forced_aligner=None)
        with (
            mock.patch.dict("sys.modules", {"torch": fake_torch, "qwen_asr": fake_qwen}),
            mock.patch("maw.local_asr.resolve_device", return_value="cuda"),
            mock.patch("maw.local_asr.resolve_engine_model_source", return_value="test-model"),
        ):
            loaded = engine._load()
            inference_mode.assert_not_called()
            result = engine._transcribe_one(loaded, Path("speech.wav"), language="English", hotwords=[], on_event=None)
        self.assertEqual(result.text, "hello")
        context.__exit__.assert_called_once_with(None, None, None)

    def test_qwen_explicit_mps_load_uses_float16_for_model_and_aligner(self) -> None:
        calls: list[dict[str, object]] = []

        class FakeModel:
            @classmethod
            def from_pretrained(cls, _model: str, **kwargs: object) -> object:
                calls.append(kwargs)
                return object()

        fake_torch = SimpleNamespace(
            cuda=SimpleNamespace(is_available=lambda: False),
            backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: True)),
            mps=SimpleNamespace(empty_cache=lambda: None),
            float16="float16",
            float32="float32",
        )
        fake_qwen = SimpleNamespace(Qwen3ASRModel=FakeModel)

        with (
            mock.patch("maw.local_asr.sys.platform", "darwin"),
            mock.patch.dict(os.environ, {}, clear=True),
            mock.patch.dict("sys.modules", {"torch": fake_torch, "qwen_asr": fake_qwen}),
        ):
            QwenAsrEngine(model="test-model", device="mps", forced_aligner="test-aligner")._load()
            self.assertEqual(os.environ["PYTORCH_ENABLE_MPS_FALLBACK"], "1")

        self.assertEqual(calls[0]["device_map"], "mps")
        self.assertEqual(calls[0]["dtype"], "float16")
        self.assertEqual(calls[0]["forced_aligner_kwargs"], {
            "dtype": "float16",
            "device_map": "mps",
        })

    def test_qwen_auto_load_uses_cpu_even_when_mps_is_available(self) -> None:
        calls: list[str] = []

        class FakeModel:
            @classmethod
            def from_pretrained(cls, _model: str, **kwargs: object) -> object:
                device_map = str(kwargs["device_map"])
                calls.append(device_map)
                return object()

        fake_torch = SimpleNamespace(
            cuda=SimpleNamespace(is_available=lambda: False),
            backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: True)),
            mps=SimpleNamespace(empty_cache=lambda: None),
            float16="float16",
            float32="float32",
        )
        fake_qwen = SimpleNamespace(Qwen3ASRModel=FakeModel)

        with (
            mock.patch("maw.local_asr.sys.platform", "darwin"),
            mock.patch.dict(os.environ, {}, clear=True),
            mock.patch.dict("sys.modules", {"torch": fake_torch, "qwen_asr": fake_qwen}),
        ):
            QwenAsrEngine(model="test-model", device="auto", forced_aligner="test-aligner")._load()
            self.assertNotIn("PYTORCH_ENABLE_MPS_FALLBACK", os.environ)

        self.assertEqual(calls, ["cpu"])

    def test_qwen_explicit_mps_requires_available_backend(self) -> None:
        fake_torch = SimpleNamespace(
            cuda=SimpleNamespace(is_available=lambda: False),
            backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: False)),
            float16="float16", float32="float32",
        )
        fake_qwen = SimpleNamespace(Qwen3ASRModel=SimpleNamespace(from_pretrained=mock.Mock()))
        with mock.patch.dict("sys.modules", {"torch": fake_torch, "qwen_asr": fake_qwen}):
            with self.assertRaisesRegex(ValueError, "MPS is not available"):
                QwenAsrEngine(model="test-model", device="mps")._load()
        fake_qwen.Qwen3ASRModel.from_pretrained.assert_not_called()

    def test_qwen_repo_id_sources_are_resolved_to_local_snapshots(self) -> None:
        """主模型与 Forced Aligner 的仓库 ID 都先解析为本地快照
        （HF 失败回退 ModelScope 后同样加载本地目录）。"""
        calls: list[tuple[object, object]] = []

        class FakeModel:
            @classmethod
            def from_pretrained(cls, model: object, **kwargs: object) -> object:
                calls.append((model, kwargs.get("forced_aligner")))
                return object()

        fake_torch = SimpleNamespace(
            cuda=SimpleNamespace(is_available=lambda: False),
            float16="float16",
            float32="float32",
        )
        fake_qwen = SimpleNamespace(Qwen3ASRModel=FakeModel)
        snapshots = [
            HubSnapshot(Path("/tmp/asr-snapshot"), "cache"),
            HubSnapshot(Path("/tmp/aligner-snapshot"), "modelscope"),
        ]

        with mock.patch.dict("sys.modules", {"torch": fake_torch, "qwen_asr": fake_qwen}):
            with mock.patch("maw.local_asr.resolve_device", return_value="cpu"):
                with mock.patch(
                    "maw.local_asr.prepare_hub_snapshot",
                    side_effect=snapshots,
                ) as prepare:
                    QwenAsrEngine(
                        model="Qwen/Qwen3-ASR-0.6B",
                        device="cpu",
                        forced_aligner="Qwen/Qwen3-ForcedAligner-0.6B",
                    )._load()

        self.assertEqual(
            calls,
            [(str(snapshots[0].path), str(snapshots[1].path))],
        )
        self.assertEqual(
            [call.args[0] for call in prepare.call_args_list],
            ["Qwen/Qwen3-ASR-0.6B", "Qwen/Qwen3-ForcedAligner-0.6B"],
        )

    def test_resolve_engine_model_source_passthrough_and_resolution(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            self.assertIsNone(resolve_engine_model_source(None))
            self.assertEqual(resolve_engine_model_source("large-v3"), "large-v3")
            self.assertEqual(
                resolve_engine_model_source(temp_dir),
                temp_dir,
            )
            with mock.patch(
                "maw.local_asr.prepare_hub_snapshot",
                return_value=HubSnapshot(Path("/tmp/hf-snapshot"), "huggingface"),
            ) as prepare:
                resolved = resolve_engine_model_source("Qwen/Qwen3-ASR-0.6B")
            self.assertEqual(resolved, str(Path("/tmp/hf-snapshot")))
            self.assertEqual(prepare.call_args.args[0], "Qwen/Qwen3-ASR-0.6B")

        with mock.patch(
            "maw.local_asr.prepare_hub_snapshot",
            return_value=HubSnapshot(Path("/tmp/ms-snapshot"), "modelscope"),
        ) as prepare:
            resolved = resolve_engine_model_source(
                "OpenMOSS-Team/MOSS-Transcribe-Diarize",
                revision="e8681d68",
            )
            self.assertEqual(resolved, str(Path("/tmp/ms-snapshot")))
            self.assertEqual(prepare.call_args.kwargs["revision"], "e8681d68")

    def test_default_output_uses_engine_tag(self) -> None:
        path = default_output_path(Path("D:/media/sample.mp4"), "funasr")

        self.assertEqual(path.name, "sample.funasr-local.srt")

        self.assertEqual(default_output_path(Path("D:/media/sample.mp4"), "moss").name, "sample.moss-local.srt")
        self.assertEqual(default_output_path(Path("D:/media/sample.mp4"), "firered").name, "sample.firered-local.srt")
        self.assertEqual(default_output_path(Path("D:/media/sample.mp4"), "whisper").name, "sample.whisper-local.srt")

    def test_write_local_outputs_writes_mosp_without_editing_media(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            media = root / "sample.wav"
            media.write_bytes(b"not decoded by this unit test")
            output = root / "sample.funasr-local.srt"
            result = LocalTranscription(
                "你好",
                "zh",
                [],
                [],
                "paraformer-zh",
                "detected",
                "continuous",
                "char",
            )
            segments = [{"start": 0, "end": 1000, "text": "你好", "items": []}]

            paths = write_local_outputs(
                input_path=media,
                output_srt=output,
                transcription=result,
                segments=segments,
                write_json=True,
                max_len=24,
                max_words=11,
                generate_html=False,
                with_waveform=False,
                audio_track=2,
            )

            self.assertEqual(paths.json, root / "sample.funasr-local.mosp")
            project = json.loads(paths.json.read_text(encoding="utf-8"))
            self.assertEqual(project["asr_limits"], {"max_len": 24, "max_words": 11})
            self.assertEqual(main_track(project)['model'], "paraformer-zh")
            self.assertEqual(project["media_metadata"]["selected_audio_track"], 2)
            self.assertEqual(
                {field: main_track(project)[field] for field in (
                    "language", "language_source", "split_mode", "timestamp_granularity"
                )},
                {
                    "language": "zh",
                    "language_source": "detected",
                    "split_mode": "continuous",
                    "timestamp_granularity": "char",
                },
            )
            self.assertEqual(media.read_bytes(), b"not decoded by this unit test")


class LocalCliParserTests(unittest.TestCase):
    def test_parser_accepts_explicit_mps_for_qwen(self) -> None:
        args = build_parser().parse_args(["sample.mp3", "--engine", "qwen-asr", "--device", "mps"])
        self.assertEqual(args.device, "mps")

    def test_parser_accepts_both_engines_and_local_options(self) -> None:
        args = build_parser().parse_args([
            "sample.mp4", "--engine", "funasr", "--device", "cpu",
            "--model", "paraformer-zh", "--hotword", "MAW", "--length-limit", "2m",
        ])

        self.assertEqual(args.engine, "funasr")
        self.assertEqual(args.length_limit, 120.0)
        self.assertEqual(args.hotword, ["MAW"])
        self.assertEqual(args.max_words, 13)
        self.assertEqual(args.min_words, 3)

    def test_parser_accepts_firered_punc_mode(self) -> None:
        args = build_parser().parse_args(["sample.mp4", "--engine", "firered", "--firered-punc", "none"])

        self.assertEqual(args.firered_punc, "none")

    def test_parser_accepts_whisper_engine(self) -> None:
        args = build_parser().parse_args(["sample.mp4", "--engine", "whisper"])

        self.assertEqual(args.engine, "whisper")

    def test_parser_accepts_alignment_model_and_mode(self) -> None:
        args = build_parser().parse_args([
            "sample.mp4",
            "--alignment-model", "qwen3-forced-aligner-0.6b",
            "--alignment-mode", "generate",
        ])

        self.assertEqual(args.alignment_model, "qwen3-forced-aligner-0.6b")
        self.assertEqual(args.alignment_mode, "generate")

    def test_hotword_files_support_comments_and_deduplication(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "terms.txt"
            path.write_text("\ufeff# comment\nMAW\n\nQwen3-ASR\nMAW\n", encoding="utf-8")

            self.assertEqual(load_hotword_files([str(path)]), ["MAW", "Qwen3-ASR"])


class LocalCliNamingAndStatTests(unittest.TestCase):
    """本地 CLI 的 --no-model-tag 命名与 MAW_STAT 行。"""

    DURATION_MS = 100_000  # 100 秒 → elapsed 12.3s 得 rtf 0.123

    def _run(self, extra_args, *, explicit_output=None):
        from maw.asr.local import main

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            media = root / "sample.wav"
            media.write_bytes(b"media")
            captured: dict = {}
            fake_engine = mock.Mock()
            fake_engine.transcribe.return_value = {"text": "你好", "language": "zh"}
            argv = [str(media), *extra_args]
            if explicit_output is not None:
                argv += ["-o", str(explicit_output)]
            stdout = io.StringIO()
            stderr = io.StringIO()
            values = [1000.0, 1012.3]

            def fake_perf():
                return values.pop(0) if values else 0.0

            def fake_wlo(**kwargs):
                captured["output_srt"] = kwargs["output_srt"]
                return SimpleNamespace(srt=kwargs["output_srt"], json=None, html=None)

            with mock.patch(
                "maw.asr.local.resolve_ffmpeg_tools",
                return_value=SimpleNamespace(ffmpeg="ffmpeg", ffprobe="ffprobe"),
            ), mock.patch("maw.asr.local.create_local_engine", return_value=fake_engine), \
                 mock.patch(
                     "maw.asr.local.build_local_segments",
                     return_value=[{"start": 0, "end": 1000, "text": "你好"}],
                 ), \
                 mock.patch("maw.asr.local.write_local_outputs", side_effect=fake_wlo), \
                 mock.patch("maw.asr.local.prepared_audio") as prepared, \
                 mock.patch("maw.asr.local.time.perf_counter", side_effect=fake_perf), \
                 redirect_stdout(stdout), redirect_stderr(stderr):
                prepared.return_value.__enter__.return_value = (
                    str(root / "audio.wav"),
                    self.DURATION_MS,
                )
                code = main(argv)

            self.assertEqual(code, 0)
            return captured["output_srt"], stdout.getvalue()

    @staticmethod
    def _stat_line(stdout):
        for line in stdout.splitlines():
            if line.startswith("MAW_STAT rtf="):
                return line
        return None

    def test_default_name_keeps_engine_tag_and_emits_stat(self) -> None:
        output_srt, stdout = self._run(["--engine", "funasr"])

        self.assertEqual(output_srt.name, "sample.funasr-local.srt")
        self.assertEqual(self._stat_line(stdout), "MAW_STAT rtf=0.123")

    def test_no_model_tag_omits_engine_tag(self) -> None:
        output_srt, _ = self._run(["--engine", "funasr", "--no-model-tag"])

        self.assertEqual(output_srt.name, "sample.srt")

    def test_explicit_output_is_not_tagged_but_stat_is_emitted(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp_dir:
            custom = Path(tmp_dir) / "out" / "custom.srt"
            output_srt, stdout = self._run(["--engine", "qwen-asr"], explicit_output=str(custom))

            self.assertEqual(output_srt, custom.resolve())
            self.assertEqual(self._stat_line(stdout), "MAW_STAT rtf=0.123")


if __name__ == "__main__":
    unittest.main()
