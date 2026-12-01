from __future__ import annotations

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

import requests

from maw import soniox
from maw.project import validate_project
from tests.track_helpers import main_segments, main_track
from tests.compact_assertions import CompactContainerAssertions

BASE = "https://api.soniox.com"
KEY = "test-key"


def _token(text, start, end, speaker=None, language=None):
    token = {"text": text, "start_ms": start, "end_ms": end}
    if speaker is not None:
        token["speaker"] = speaker
    if language is not None:
        token["language"] = language
    return token


def _response(payload, status=200):
    resp = mock.Mock()
    resp.ok = status < 400
    resp.status_code = status
    resp.json.return_value = payload
    resp.text = json.dumps(payload, ensure_ascii=False)
    return resp


def _segment(start, end, text, speaker=None):
    seg = {
        "start": start,
        "end": end,
        "text": text,
        "items": [{"text": text, "start": start, "end": end}],
    }
    if speaker is not None:
        seg["speaker"] = speaker
    return seg


class TokenMappingTests(unittest.TestCase):
    def test_tokens_to_items_preserves_ms_text_and_speaker(self) -> None:
        tokens = [
            _token("大", 0, 300, speaker="1"),
            _token("家", 300, 620, speaker="1"),
            _token("好", 620, 1000, speaker="2"),
        ]

        items = soniox.tokens_to_items(tokens)

        self.assertEqual(
            items,
            [
                {"text": "大", "start": 0, "end": 300, "speaker": "1"},
                {"text": "家", "start": 300, "end": 620, "speaker": "1"},
                {"text": "好", "start": 620, "end": 1000, "speaker": "2"},
            ],
        )

    def test_tokens_to_items_defends_missing_or_inverted_timestamps(self) -> None:
        tokens = [
            _token("a", 100, 200),
            {"text": "b"},  # 缺时间戳 → 跳过，不能伪造零宽 item
            {"text": "c", "start_ms": 500, "end_ms": 400},  # 倒挂 → 跳过
            _token("d", True, True),
            _token("e", -1, -1),
            {"text": ""},  # 空文本跳过
        ]

        items = soniox.tokens_to_items(tokens)

        self.assertEqual(items, [{"text": "a", "start": 100, "end": 200}])

    def test_tokens_to_items_omits_blank_speaker(self) -> None:
        items = soniox.tokens_to_items([_token("a", 0, 100, speaker="  ")])

        self.assertNotIn("speaker", items[0])

    def test_majority_language_skips_non_mapping_tokens(self) -> None:
        self.assertEqual(
            soniox.majority_language([None, _token("a", 0, 100, language="en")]),
            "en",
        )


class WordFragmentMergeTests(unittest.TestCase):
    def test_standalone_whitespace_separates_words_without_extending_their_times(self) -> None:
        for separator in (" ", "\n\n"):
            with self.subTest(separator=separator):
                tokens = [
                    _token("on", 0, 100),
                    _token(separator, 100, 150),
                    _token("right", 150, 250),
                ]

                items = soniox.tokens_to_items(soniox.merge_word_fragments(tokens))

                self.assertEqual(items, [
                    {"text": "on", "start": 0, "end": 100},
                    {"text": " right", "start": 150, "end": 250},
                ])

    def test_zero_width_continuation_preserves_previous_fragment_end(self) -> None:
        tokens = [_token("hel", 100, 220), _token("lo", 100, 100)]

        items = soniox.tokens_to_items(soniox.merge_word_fragments(tokens))

        self.assertEqual(items, [{"text": "hello", "start": 100, "end": 220}])

    def test_merges_subword_fragments_by_leading_space(self) -> None:
        # 实测契约：词首片段带前导空格，续段无空格（" edit"+"ing" → " editing"）
        tokens = [
            _token("The", 3870, 3930),
            _token(" edit", 4050, 4110),
            _token("ing", 4290, 4350),
            _token(" process", 4470, 4530),
            _token(".", 4890, 4950),
            _token(" Now", 5130, 5190),
        ]

        merged = soniox.merge_word_fragments(tokens)

        self.assertEqual([t["text"] for t in merged],
                         ["The", " editing", " process.", " Now"])
        # start 取词首、end 取词尾
        self.assertEqual((merged[1]["start_ms"], merged[1]["end_ms"]), (4050, 4350))
        self.assertEqual((merged[2]["start_ms"], merged[2]["end_ms"]), (4470, 4950))

    def test_merges_three_fragment_word(self) -> None:
        tokens = [_token(" w", 6030, 6090), _token("r", 6090, 6150), _token("ong,", 6210, 6270)]

        merged = soniox.merge_word_fragments(tokens)

        self.assertEqual([t["text"] for t in merged], [" wrong,"])
        self.assertEqual((merged[0]["start_ms"], merged[0]["end_ms"]), (6030, 6270))

    def test_cjk_tokens_stay_character_level(self) -> None:
        tokens = [_token("今", 0, 300), _token("天", 300, 600), _token("好", 600, 900)]

        merged = soniox.merge_word_fragments(tokens)

        self.assertEqual([t["text"] for t in merged], ["今", "天", "好"])

    def test_mixed_cjk_and_english(self) -> None:
        tokens = [
            _token("今", 0, 300),
            _token("天", 300, 600),
            _token(" weath", 700, 1000),
            _token("er", 1000, 1300),
            _token(" good", 1500, 1800),
        ]

        merged = soniox.merge_word_fragments(tokens)

        self.assertEqual([t["text"] for t in merged],
                         ["今", "天", " weather", " good"])

    def test_first_token_punctuation_becomes_standalone_item(self) -> None:
        merged = soniox.merge_word_fragments([_token(",", 5310, 5370), _token(" don", 5550, 5610), _token("'t", 5610, 5670)])

        self.assertEqual([t["text"] for t in merged], [",", " don't"])

    def test_merged_items_join_matches_segment_text_and_validates(self) -> None:
        tokens = [
            _token("The", 3870, 3930, speaker="1"),
            _token(" edit", 4050, 4110, speaker="1"),
            _token("ing", 4290, 4350, speaker="1"),
            _token(" process", 4470, 4530, speaker="1"),
            _token(".", 4890, 4950, speaker="1"),
        ]
        items = soniox.tokens_to_items(soniox.merge_word_fragments(tokens))

        self.assertEqual("".join(it["text"] for it in items), "The editing process.")
        segments = soniox.build_segments(items, max_len=21, min_len=5, gap_split_ms=1500)

        result = validate_project({"segments": segments})
        self.assertTrue(result.ok, msg=str([e.to_json() for e in result.errors]))
        self.assertEqual(segments[0]["text"], "The editing process.")


class SpeakerSplitTests(unittest.TestCase):
    def test_split_items_by_speaker_hard_splits_on_change(self) -> None:
        items = [
            {"text": "a", "start": 0, "end": 100, "speaker": "1"},
            {"text": "b", "start": 100, "end": 200, "speaker": "1"},
            {"text": "c", "start": 200, "end": 300, "speaker": "2"},
            {"text": "d", "start": 300, "end": 400, "speaker": "1"},
        ]

        runs = soniox.split_items_by_speaker(items)

        self.assertEqual([len(run) for run in runs], [2, 1, 1])

    def test_split_items_by_speaker_missing_speaker_follows_previous(self) -> None:
        items = [
            {"text": "a", "start": 0, "end": 100, "speaker": "1"},
            {"text": "b", "start": 100, "end": 200},  # 缺 speaker → 跟随 "1"
            {"text": "c", "start": 200, "end": 300, "speaker": "2"},
        ]

        runs = soniox.split_items_by_speaker(items)

        self.assertEqual([len(run) for run in runs], [2, 1])

    def test_split_items_by_speaker_no_speaker_single_run(self) -> None:
        items = [{"text": "a", "start": 0, "end": 100}]

        runs = soniox.split_items_by_speaker(items)

        self.assertEqual(len(runs), 1)


class BuildSegmentsTests(unittest.TestCase):
    FIXTURE = [
        _token("大", 0, 300, speaker="1"),
        _token("家", 300, 600, speaker="1"),
        _token("好", 600, 900, speaker="1"),
        _token("。", 900, 1000, speaker="1"),
        _token("你", 2000, 2300, speaker="2"),
        _token("好", 2300, 2600, speaker="2"),
        _token("。", 2600, 2700, speaker="2"),
    ]

    def test_build_segments_splits_by_speaker_and_tags_segments(self) -> None:
        items = soniox.tokens_to_items(self.FIXTURE)

        segments = soniox.build_segments(
            items, max_len=21, min_len=5, gap_split_ms=1500
        )

        self.assertEqual(len(segments), 2)
        self.assertEqual(segments[0]["speaker"], "1")
        self.assertEqual(segments[1]["speaker"], "2")
        self.assertEqual(segments[0]["text"], "大家好。")
        self.assertEqual(segments[1]["text"], "你好。")

    def test_build_segments_output_passes_project_validation(self) -> None:
        items = soniox.tokens_to_items(self.FIXTURE)
        segments = soniox.build_segments(
            items, max_len=21, min_len=5, gap_split_ms=1500
        )
        project = {"media": "clip.wav", "language": "zh", "segments": segments}

        result = validate_project(project)

        self.assertTrue(result.ok, msg=str([e.to_json() for e in result.errors]))

    def test_build_segments_without_speaker_leaves_segments_untagged(self) -> None:
        items = soniox.tokens_to_items([
            _token("你", 0, 300),
            _token("好", 300, 600),
        ])

        segments = soniox.build_segments(
            items, max_len=21, min_len=5, gap_split_ms=1500
        )

        self.assertNotIn("speaker", segments[0])

    def test_build_segments_western_run_validates(self) -> None:
        tokens = [
            _token("The", 3870, 3930, speaker="1"),
            _token(" edit", 4050, 4110, speaker="1"),
            _token("ing", 4290, 4350, speaker="1"),
            _token(" process", 4470, 4530, speaker="1"),
            _token(".", 4890, 4950, speaker="1"),
            _token(" Now", 5130, 5190, speaker="1"),
            _token(",", 5310, 5370, speaker="1"),
            _token(" don", 5550, 5610, speaker="1"),
            _token("'t", 5610, 5670, speaker="1"),
        ]
        items = soniox.tokens_to_items(soniox.merge_word_fragments(tokens))
        segments = soniox.build_segments(items, max_len=21, min_len=5, gap_split_ms=1500)

        result = validate_project({"segments": segments})
        self.assertTrue(result.ok, msg=str([e.to_json() for e in result.errors]))
        self.assertEqual([s["text"] for s in segments], ["The editing process.", " Now, don't"])
        self.assertTrue(all(s["speaker"] == "1" for s in segments))


class SpeakerColorTests(unittest.TestCase):
    def test_colors_snapshot_head_and_ref(self) -> None:
        segments = [
            _segment(0, 100, "a", speaker="1"),
            _segment(100, 200, "b", speaker="1"),
            _segment(200, 300, "c", speaker="2"),
        ]

        stats = soniox.apply_speaker_colors(segments)

        self.assertEqual(segments[0]["color"], {
            "name": "yellow", "value": "#f9ca1f", "start": 0, "end": 200,
        })
        self.assertEqual(segments[1]["color_ref"], {"name": "yellow", "headIdx": 0})
        self.assertEqual(segments[2]["color"], {
            "name": "green", "value": "#66bb6a", "start": 200, "end": 300,
        })
        self.assertEqual(stats["speakers"], ["1", "2"])
        self.assertEqual(stats["colored_segments"], 3)
        self.assertFalse(stats["overflow"])

        result = validate_project({"segments": segments})
        self.assertTrue(result.ok, msg=str([e.to_json() for e in result.errors]))

    def test_colors_repeat_speaker_gets_new_head_each_block(self) -> None:
        segments = [
            _segment(0, 100, "a", speaker="1"),
            _segment(100, 200, "b", speaker="2"),
            _segment(200, 300, "c", speaker="1"),
        ]

        soniox.apply_speaker_colors(segments)

        # A B A 三个块各自成 head；同一 speaker 复用同一颜色名
        self.assertEqual(segments[0]["color"]["name"], "yellow")
        self.assertEqual(segments[1]["color"]["name"], "green")
        self.assertEqual(segments[2]["color"]["name"], "yellow")
        self.assertNotIn("color_ref", segments[2])

        result = validate_project({"segments": segments})
        self.assertTrue(result.ok, msg=str([e.to_json() for e in result.errors]))

    def test_colors_overflow_cycles_palette_and_flags(self) -> None:
        segments = [
            _segment(i * 100, i * 100 + 100, f"s{i}", speaker=str(i + 1))
            for i in range(6)
        ]

        stats = soniox.apply_speaker_colors(segments)

        self.assertTrue(stats["overflow"])
        self.assertEqual(len(stats["speakers"]), 6)
        # 第 6 个 speaker 循环回第 1 个颜色
        self.assertEqual(segments[5]["color"]["name"], segments[0]["color"]["name"])

    def test_colors_no_speakers_is_noop(self) -> None:
        segments = [_segment(0, 100, "a")]

        stats = soniox.apply_speaker_colors(segments)

        self.assertEqual(stats["speakers"], [])
        self.assertNotIn("color", segments[0])


class MajorityLanguageTests(unittest.TestCase):
    def test_majority_language_picks_most_common(self) -> None:
        tokens = [
            _token("a", 0, 1, language="zh"),
            _token("b", 1, 2, language="en"),
            _token("c", 2, 3, language="zh"),
        ]

        self.assertEqual(soniox.majority_language(tokens), "zh")

    def test_majority_language_empty_without_tags(self) -> None:
        self.assertEqual(soniox.majority_language([_token("a", 0, 1)]), "")


class DefaultModelTests(unittest.TestCase):
    def test_default_model_is_current_v6(self) -> None:
        """Given no SONIOX_MODEL override, When config loads, Then the current v6 model is used."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            with mock.patch.object(soniox, "ENV_FILE", env_path), mock.patch.dict(os.environ, {}, clear=True):
                config = soniox.load_config()

        self.assertEqual(config["model"], "stt-async-v6")

    def test_deprecated_v5_stays_selectable(self) -> None:
        """Given an explicit v5 override, When config loads, Then the deprecated model is honored."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("SONIOX_MODEL=stt-async-v5\n", encoding="utf-8")
            with mock.patch.object(soniox, "ENV_FILE", env_path), mock.patch.dict(os.environ, {}, clear=True):
                config = soniox.load_config()

        self.assertEqual(config["model"], "stt-async-v5")


class ApiClientTests(unittest.TestCase):
    def test_build_soniox_context_supports_all_documented_sections(self) -> None:
        context = soniox.build_soniox_context(
            general="domain=Healthcare\ntopic=Diabetes management",
            text="A consultation about a patient's treatment plan.",
            terms="MRI\nAmoxicillin, Qwen",
            translation_terms="MRI => 核磁共振\nSt John's => St John's",
        )

        self.assertEqual(
            context,
            {
                "general": [
                    {"key": "domain", "value": "Healthcare"},
                    {"key": "topic", "value": "Diabetes management"},
                ],
                "text": "A consultation about a patient's treatment plan.",
                "terms": ["MRI", "Amoxicillin", "Qwen"],
                "translation_terms": [
                    {"source": "MRI", "target": "核磁共振"},
                    {"source": "St John's", "target": "St John's"},
                ],
            },
        )

    def test_build_soniox_context_accepts_documented_json_sections(self) -> None:
        context = soniox.parse_soniox_context_json(
            '{"general":[{"key":"domain","value":"Healthcare"}],"terms":["MRI"]}'
        )

        self.assertEqual(
            context,
            {"general": [{"key": "domain", "value": "Healthcare"}], "terms": ["MRI"]},
        )

    def test_build_soniox_context_rejects_malformed_structured_input(self) -> None:
        with self.assertRaises(soniox.SonioxContextError) as raised:
            soniox.build_soniox_context(general="domain without separator")

        self.assertEqual(raised.exception.field, "sonioxContextGeneral")
        self.assertEqual(raised.exception.code, "soniox_context_invalid")

    def test_build_soniox_context_rejects_context_over_documented_approximation(self) -> None:
        with self.assertRaises(soniox.SonioxContextError) as raised:
            soniox.build_soniox_context(text="x" * (soniox.SONIOX_CONTEXT_MAX_CHARS + 1))

        self.assertEqual(raised.exception.code, "soniox_context_too_long")

    def test_create_transcription_payload(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.post.return_value = _response({"id": "t1"}, status=201)

            tid = soniox.create_transcription(
                BASE, KEY,
                model="stt-async-v5", file_id="f1",
                language_hints=["zh"], enable_speaker_diarization=True,
            )

        self.assertEqual(tid, "t1")
        payload = req.post.call_args.kwargs["json"]
        self.assertEqual(payload["model"], "stt-async-v5")
        self.assertEqual(payload["file_id"], "f1")
        self.assertNotIn("audio_url", payload)  # file_id 与 audio_url 互斥
        self.assertEqual(payload["language_hints"], ["zh"])
        self.assertIs(payload["enable_speaker_diarization"], True)
        self.assertIs(payload["enable_language_identification"], True)

    def test_create_transcription_payload_includes_context(self) -> None:
        context = {"general": [{"key": "domain", "value": "Healthcare"}], "terms": ["MRI"]}
        with mock.patch("maw.soniox.requests") as req:
            req.post.return_value = _response({"id": "t1"}, status=201)

            soniox.create_transcription(
                BASE,
                KEY,
                model="stt-async-v5",
                file_id="f1",
                context=context,
            )

        payload = req.post.call_args.kwargs["json"]
        self.assertEqual(payload["context"], context)

    def test_create_transcription_omits_optional_flags_by_default(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.post.return_value = _response({"id": "t1"}, status=201)

            soniox.create_transcription(BASE, KEY, model="stt-async-v5", file_id="f1")

        payload = req.post.call_args.kwargs["json"]
        self.assertNotIn("language_hints", payload)
        self.assertNotIn("enable_speaker_diarization", payload)

    def test_poll_transcription_returns_on_completed(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.get.side_effect = [
                _response({"status": "queued"}),
                _response({"status": "processing"}),
                _response({"status": "completed"}),
            ]
            statuses = []

            soniox.poll_transcription(
                BASE, KEY, "t1", interval=0, timeout=60,
                on_status=statuses.append,
            )

        self.assertEqual(req.get.call_count, 3)
        self.assertTrue(any("completed" in s for s in statuses))

    @mock.patch("maw.soniox.time.monotonic", side_effect=[0, 0, 16, 16])
    def test_poll_transcription_reports_heartbeat_when_status_does_not_change(self, _monotonic: mock.Mock) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.get.side_effect = [
                _response({"status": "processing"}),
                _response({"status": "processing"}),
                _response({"status": "completed"}),
            ]
            statuses: list[str] = []

            soniox.poll_transcription(
                BASE, KEY, "t-heartbeat", interval=0, timeout=60,
                on_status=statuses.append,
            )

        self.assertTrue(any("任务仍在处理中" in status for status in statuses))

    def test_poll_transcription_raises_on_error_state(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.get.return_value = _response({
                "status": "error",
                "error_type": "invalid_request",
                "error_message": "bad audio",
            })

            with self.assertRaises(RuntimeError) as raised:
                soniox.poll_transcription(BASE, KEY, "t1", interval=0, timeout=60)

        self.assertIn("invalid_request", str(raised.exception))
        self.assertIn("bad audio", str(raised.exception))

    def test_poll_transcription_raises_on_failed_state_defensively(self) -> None:
        # 通用错误文档把失败终态写作 failed（与 API Reference 的 error 不一致）
        with mock.patch("maw.soniox.requests") as req:
            req.get.return_value = _response({"status": "failed"})

            with self.assertRaises(RuntimeError):
                soniox.poll_transcription(BASE, KEY, "t1", interval=0, timeout=60)

    def test_poll_transcription_raises_on_unknown_state(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.get.return_value = _response({"status": "melted"})

            with self.assertRaises(RuntimeError) as raised:
                soniox.poll_transcription(BASE, KEY, "t1", interval=0, timeout=60)

        self.assertIn("未知任务状态", str(raised.exception))

    def test_raise_for_status_surfaces_structured_error(self) -> None:
        resp = _response(
            {"error_type": "unauthenticated", "message": "Incorrect API key provided."},
            status=401,
        )

        with self.assertRaises(RuntimeError) as raised:
            soniox._raise_for_status(resp)

        self.assertIn("401", str(raised.exception))
        self.assertIn("unauthenticated", str(raised.exception))
        self.assertIn("Incorrect API key", str(raised.exception))

    def test_poll_transcription_retries_transient_network_errors(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.get.side_effect = [
                requests.exceptions.ReadTimeout("boom"),
                requests.exceptions.ConnectionError("boom"),
                _response({"status": "completed"}),
            ]
            warnings = []

            soniox.poll_transcription(
                BASE, KEY, "t1", interval=0, timeout=60,
                on_status=warnings.append,
            )

        self.assertEqual(req.get.call_count, 3)
        self.assertTrue(any("重试" in w for w in warnings))

    def test_poll_transcription_raises_after_consecutive_network_failures(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.get.side_effect = requests.exceptions.ReadTimeout("boom")

            with self.assertRaises(RuntimeError) as raised:
                soniox.poll_transcription(BASE, KEY, "t1", interval=0, timeout=60)

        self.assertIn("连续", str(raised.exception))
        self.assertEqual(req.get.call_count, soniox.MAX_CONSECUTIVE_NETWORK_ERRORS)

    def test_transcribe_does_not_delete_remote_task_on_network_failure(self) -> None:
        config = {"api_key": KEY, "base_url": BASE, "model": "stt-async-v5",
                  "poll_interval": 0, "poll_timeout": 60}
        messages = []
        with mock.patch.object(soniox, "upload_file", return_value="f1"), \
             mock.patch.object(soniox, "create_transcription", return_value="t1"), \
             mock.patch.object(soniox, "poll_transcription",
                               side_effect=requests.exceptions.ReadTimeout("boom")), \
             mock.patch.object(soniox, "delete_transcription") as delete:
            with self.assertRaises(requests.exceptions.ReadTimeout):
                soniox.transcribe("audio.wav", config, on_status=messages.append)

        delete.assert_not_called()
        self.assertTrue(any("t1" in m and "手动删除" in m for m in messages))

    def test_transcribe_deletes_remote_task_on_terminal_failure(self) -> None:
        config = {"api_key": KEY, "base_url": BASE, "model": "stt-async-v5",
                  "poll_interval": 0, "poll_timeout": 60}
        with mock.patch.object(soniox, "upload_file", return_value="f1"), \
             mock.patch.object(soniox, "create_transcription", return_value="t1"), \
             mock.patch.object(soniox, "poll_transcription",
                               side_effect=soniox.TranscriptionFailedError("bad audio")), \
             mock.patch.object(soniox, "delete_transcription") as delete:
            with self.assertRaises(soniox.TranscriptionFailedError):
                soniox.transcribe("audio.wav", config, on_status=lambda _m: None)

        delete.assert_called_once_with(BASE, KEY, "t1", on_status=mock.ANY)

    def test_transcribe_deletes_remote_task_on_success(self) -> None:
        config = {"api_key": KEY, "base_url": BASE, "model": "stt-async-v5",
                  "poll_interval": 0, "poll_timeout": 60}
        transcript = {
            "text": "大家好",
            "tokens": [
                _token("大", 0, 300, speaker="1", language="zh"),
                _token("家", 300, 600, speaker="1", language="zh"),
                _token("好", 600, 900, speaker="1", language="zh"),
            ],
        }
        with mock.patch.object(soniox, "upload_file", return_value="f1"), \
             mock.patch.object(soniox, "create_transcription", return_value="t1"), \
             mock.patch.object(soniox, "poll_transcription", return_value=None), \
             mock.patch.object(soniox, "get_transcript", return_value=transcript), \
             mock.patch.object(soniox, "delete_transcription") as delete:
            result = soniox.transcribe(
                "audio.wav", config, capture_raw=True, on_status=lambda _m: None
            )

        delete.assert_called_once_with(BASE, KEY, "t1", on_status=mock.ANY)
        self.assertEqual(result["text"], "大家好")
        self.assertEqual(main_track(result)['language'], "zh")
        self.assertEqual(len(result["items"]), 3)
        self.assertEqual(result["items"][0]["speaker"], "1")
        self.assertEqual(result["_raw_response"], transcript)

    def test_transcribe_derives_text_even_when_a_token_timestamp_is_invalid(self) -> None:
        config = {"api_key": KEY, "base_url": BASE, "model": "stt-async-v5",
                  "poll_interval": 0, "poll_timeout": 60}
        transcript = {
            "tokens": [
                _token("hello", 0, 300, language="en"),
                {"text": " broken", "language": "en"},
                _token(" world", 600, 900, language="en"),
            ],
        }
        with mock.patch.object(soniox, "upload_file", return_value="f1"), \
             mock.patch.object(soniox, "create_transcription", return_value="t1"), \
             mock.patch.object(soniox, "poll_transcription", return_value=None), \
             mock.patch.object(soniox, "get_transcript", return_value=transcript), \
             mock.patch.object(soniox, "delete_transcription"):
            result = soniox.transcribe(
                "audio.wav", config, on_status=lambda _m: None
            )

        self.assertEqual(result["text"], "hello broken world")
        self.assertEqual(result["items"], [])
        self.assertEqual(main_track(result)['timestamp_granularity'], "segment")

    def test_delete_transcription_is_best_effort(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.delete.side_effect = requests.RequestException("boom")

            # 不抛异常，只警告
            soniox.delete_transcription(BASE, KEY, "t1", on_status=lambda _m: None)

    def test_delete_transcription_uses_documented_endpoint(self) -> None:
        with mock.patch("maw.soniox.requests") as req:
            req.delete.return_value = _response({}, status=204)

            soniox.delete_transcription(BASE, KEY, "t1", on_status=lambda _m: None)

        self.assertEqual(req.delete.call_args.args[0], f"{BASE}/v1/transcriptions/t1")


class SonioxCliExitContractTests(CompactContainerAssertions, unittest.TestCase):
    def test_transcript_with_zero_width_word_writes_multiple_word_timed_cues(self) -> None:
        from maw.asr.soniox import main

        config = {"api_key": KEY, "base_url": BASE, "model": "stt-async-v5",
                  "poll_interval": 0, "poll_timeout": 60}
        transcript = {"tokens": [
            _token("Then", 100, 200, language="en"),
            _token(" I", 200, 200, language="en"),
            _token(" can", 320, 450, language="en"),
            _token(" go", 450, 550, language="en"),
            _token(" ", 550, 600),
            _token("right.", 600, 720, language="en"),
            _token(" See", 1500, 1600, language="en"),
            _token(" you", 1600, 1750, language="en"),
            _token(" soon.", 1750, 1900, language="en"),
        ]}
        with tempfile.TemporaryDirectory() as tmp_dir:
            media = Path(tmp_dir) / "speech.wav"
            media.touch()
            output = media.with_suffix(".srt")
            with mock.patch("sys.argv", ["maw.asr.soniox", str(media), "-o", str(output),
                                         "--json", "--no-html", "--keep-punct"]), \
                 mock.patch("maw.asr.soniox.load_config", return_value=config), \
                 mock.patch("maw.asr.soniox.get_duration_sec", return_value=2.0), \
                 mock.patch.object(soniox, "upload_file", return_value="f1"), \
                 mock.patch.object(soniox, "create_transcription", return_value="t1"), \
                 mock.patch.object(soniox, "poll_transcription"), \
                 mock.patch.object(soniox, "get_transcript", return_value=transcript), \
                 mock.patch.object(soniox, "delete_transcription"), \
                 redirect_stdout(io.StringIO()):
                main()

            project = json.loads(output.with_suffix(".mosp").read_text(encoding="utf-8"))
            srt = output.read_text(encoding="utf-8")

        self.assertEqual(main_track(project)["timestamp_granularity"], "word")
        self.assertEqual(len(main_segments(project)), 2)
        self.assertTrue(validate_project(project).ok)
        first = main_segments(project)[0]
        self.assertEqual(first["text"], "Then I can go right.")
        self.assertEqual(first["items"][1], {"text": " I", "start": 200, "end": 300})
        self.assertIn("Then I can go right.", srt)
        self.assertIn("See you soon.", srt)

    def test_missing_input_exits_nonzero(self) -> None:
        """缺失输入文件属于调用方错误，必须以非零退出码失败。"""
        from maw.asr.soniox import main

        with redirect_stderr(io.StringIO()), \
             mock.patch("sys.argv", ["maw.asr.soniox", "does-not-exist.mp3"]):
            with self.assertRaises(SystemExit) as raised:
                main()
        self.assertEqual(raised.exception.code, 1)


class SonioxCliOutputNamingTests(unittest.TestCase):
    """Soniox CLI 的 --no-model-tag 命名与 MAW_STAT。"""

    def _run(self, extra_args):
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            media = root / "20-走廊.mp3"
            media.write_bytes(b"media")
            result = {"text": "测试", "language": "zh", "items": []}
            stdout = io.StringIO()
            stderr = io.StringIO()
            values = [1000.0, 1123.0]

            def fake_perf():
                return values.pop(0) if values else 0.0

            with mock.patch(
                "sys.argv", ["maw.asr.soniox", str(media), *extra_args]
            ), mock.patch(
                "maw.asr.soniox.load_config",
                return_value={"model": "stt-async-v5"},
            ), mock.patch("maw.asr.soniox.get_duration_sec", return_value=1000.0), \
                 mock.patch("maw.asr.soniox.shutil.copy2"), \
                 mock.patch("maw.asr.soniox.transcribe", return_value=result), \
                 mock.patch("maw.asr.soniox.time.perf_counter", side_effect=fake_perf), \
                 redirect_stdout(stdout), redirect_stderr(stderr):
                from maw.asr.soniox import main

                main()
                names = sorted(path.name for path in root.glob("*.srt"))
            return names, stdout.getvalue()

    @staticmethod
    def _stat_line(stdout):
        for line in stdout.splitlines():
            if line.startswith("MAW_STAT rtf="):
                return line
        return None

    def test_default_name_has_no_speed_segment(self) -> None:
        import re as _re

        names, stdout = self._run([])

        self.assertEqual(len(names), 1)
        self.assertIsNotNone(_re.fullmatch(r"\[\d{10}\]20-走廊\.soniox\.srt", names[0]))
        self.assertEqual(self._stat_line(stdout), "MAW_STAT rtf=0.123")

    def test_no_model_tag_omits_provider_segment(self) -> None:
        import re as _re

        names, _ = self._run(["--no-model-tag"])
        self.assertEqual(len(names), 1)
        self.assertIsNotNone(_re.fullmatch(r"\[\d{10}\]20-走廊\.srt", names[0]))


if __name__ == "__main__":
    unittest.main()
