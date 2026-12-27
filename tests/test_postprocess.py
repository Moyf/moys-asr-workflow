# pyright: reportAny=false, reportImplicitOverride=false, reportPrivateUsage=false, reportUninitializedInstanceVariable=false, reportUnusedCallResult=false

from __future__ import annotations

from collections.abc import Iterable, Mapping
import json
import os
import subprocess
import tempfile
from threading import Event, Lock, Thread
import time
import unittest
from io import StringIO
from pathlib import Path
from types import SimpleNamespace
from typing import TextIO, final
from unittest import mock

from requests.exceptions import HTTPError, RequestException

from maw import gui_config
from maw import output_naming
from maw.postprocess import (
    FixedProcessRequest,
    LlmPostprocessRequest,
    MAX_TRANSLATION_REPAIR_REQUESTS_PER_BATCH,
    OutputMode,
    PostprocessStepError,
    Replacement,
    ReplacementRequest,
    _is_already_target_language,
    _release_changed_main_bindings,
    run_fixed_process,
    apply_llm_groups,
    merge_bilingual_project,
    run_fixed_replacement,
    run_llm_postprocess,
)
from maw.postprocess_ffmpeg import AudioTrack, BurnSubtitleRequest, ExtractAudioRequest, FfconcatRequest, MediaToolError, _rewrite_ass_default_style, parse_ffconcat, probe_audio_tracks, render_project_ass, run_burn_subtitles, run_extract_audio, run_ffconcat_rebuild
from maw.postprocess_io import PostprocessFileError, _atomic_write, read_project, read_srt, render_srt
from maw.postprocess_llm import MAX_PROVIDER_DIAGNOSTIC_CHARS, LlmClientError, LlmSettings, _chat_endpoint, _models_endpoint, _reasoning_parameters, complete_subtitle_groups, list_llm_models, normalize_reasoning_mode, test_llm_connection as check_llm_connection
from maw.project_preview import JsonDict, JsonValue
from maw.project import normalize_project
from maw.project_tracks import make_project
from maw.text_conversion import TextConversion
from tests.compact_assertions import CompactContainerAssertions
from tests.track_helpers import main_segments, main_track, overlay_track
from tests.track_helpers import extension_tracks


def sample_project(media: Path) -> JsonDict:
    return {
        "media": str(media),
        "language": "zh",
        "language_source": "detected",
        "segments": [
            {
                "start": 100,
                "end": 900,
                "text": "酒很好喝",
                "items": [
                    {"start": 100, "end": 300, "text": "酒"},
                    {"start": 300, "end": 900, "text": "很好喝"},
                ],
                "speaker": "speaker-1",
            },
            {
                "start": 1200,
                "end": 2200,
                "text": "下一句",
                "color": {"name": "蓝色", "value": "#3366ff"},
            },
        ],
    }


def project_segments(project: JsonDict) -> list[JsonDict]:
    raw_segments = main_segments(project)
    if not isinstance(raw_segments, list):
        raise AssertionError("project must contain a segment array")
    segments: list[JsonDict] = []
    for segment in raw_segments:
        if not isinstance(segment, dict):
            raise AssertionError("all project segments must be objects")
        segments.append(segment)
    return segments


def translation_segments(project: JsonDict) -> list[JsonDict]:
    """Read the translation projection from the actual editable MOSP."""
    main = project_segments(project)
    track = next(track for track in project["tracks"] if track["id"] == project["bilingual"]["active_track_id"])
    extensions = {s["id"]: s for s in track["segments"]}
    result = []
    targets = {binding["source"]["segment_id"]: binding["target"]["segment_id"]
               for binding in project["bindings"] if binding["target"]["track_id"] == track["id"]}
    for index, source in enumerate(main, 1):
        extension = extensions.get(targets.get(source["id"]))
        translated = dict(source)
        if extension is not None:
            translated["text"] = extension["text"]
            if extension["text"] != source["text"]:
                translated.pop("items", None)
        result.append(translated)
    return result


def segment_items(segment: JsonDict) -> list[JsonDict]:
    raw_items = segment.get("items")
    if not isinstance(raw_items, list):
        raise AssertionError("segment must contain an item array")
    items: list[JsonDict] = []
    for item in raw_items:
        if not isinstance(item, dict):
            raise AssertionError("all segment items must be objects")
        items.append(item)
    return items


@final
class PostprocessTests(unittest.TestCase):
    temp_dir: tempfile.TemporaryDirectory[str]
    root: Path
    media: Path
    project_path: Path

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.media = self.root / "clip.mp4"
        _ = self.media.write_bytes(b"media")
        self.project_path = self.root / "clip.mosp"
        _ = self.project_path.write_text(
            json.dumps(sample_project(self.media), ensure_ascii=False),
            encoding="utf-8",
        )
        # 让本类所有命名断言在确定性的 en 界面下运行（不依赖开发者 .env）：
        # 工具箱 operation（下划线 base）的 en 文件名保持改动前 legacy ASCII，
        # 现有断言（clip.translate-en-bilingual.* 等）因此继续逐字节成立。
        self._language_patch = mock.patch.object(
            gui_config,
            "effective_config",
            return_value=SimpleNamespace(gui_lang="en"),
        )
        self._language_patch.start()
        self.addCleanup(self._language_patch.stop)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_resegment_releases_only_changed_bindings_for_custom_main_track_id(self) -> None:
        project = make_project([
            {"id": "spoken-1", "start": 0, "end": 1000, "text": "第一句"},
            {"id": "spoken-2", "start": 1000, "end": 2000, "text": "第二句"},
        ], main_fields={"id": "spoken-main"})
        project["tracks"].append({
            "id": "translation", "role": "secondary", "name": "English", "enabled": True,
            "segments": [
                {"id": "translation-1", "start": 0, "end": 1000, "text": "One"},
                {"id": "translation-2", "start": 1000, "end": 2000, "text": "Two"},
            ],
        })
        project["bilingual"]["active_track_id"] = "translation"
        project["bindings"] = [
            {"id": "binding-1", "source": {"track_id": "spoken-main", "segment_id": "spoken-1"},
             "target": {"track_id": "translation", "segment_id": "translation-1"},
             "start_offset_ms": 0, "end_offset_ms": 0},
            {"id": "binding-2", "source": {"track_id": "spoken-main", "segment_id": "spoken-2"},
             "target": {"track_id": "translation", "segment_id": "translation-2"},
             "start_offset_ms": 0, "end_offset_ms": 0},
        ]
        project = normalize_project(project)
        replacement = [dict(item) for item in project["tracks"][0]["segments"]]
        replacement[0]["end"] = 900
        warnings: list[str] = []

        _release_changed_main_bindings(project["tracks"][0]["segments"], replacement, project, warnings)

        self.assertEqual([binding["id"] for binding in project["bindings"]], ["binding-2"])
        self.assertEqual(project["bindings"][0]["source"]["track_id"], "spoken-main")
        self.assertIn("1 组", "\n".join(warnings))

    def test_proofread_keeps_original_cues_when_model_merges_different_groups(self) -> None:
        for kind in ("color", "sticker"):
            with self.subTest(kind=kind):
                value = {"name": "red"} if kind == "color" else {"name": "star"}
                source = {"segments": [
                    {"start": 0, "end": 200, "text": "甲", kind: value,
                     "items": [{"start": 0, "end": 200, "text": "甲"}]},
                    {"start": 200, "end": 400, "text": "乙", f"{kind}_ref": {"name": value["name"], "headIdx": 0},
                     "items": [{"start": 200, "end": 400, "text": "乙"}]},
                    {"start": 400, "end": 600, "text": "丙"},
                ]}
                self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                before = self.project_path.read_bytes()
                original = main_segments(read_project(self.project_path))
                calls = []
                def complete(_prompt, rows):
                    calls.append([row["text"] for row in rows])
                    return {"groups": [{"source_ids": [row["id"] for row in rows],
                                        "text": "".join(str(row["text"]) for row in rows)}]}
                result = run_llm_postprocess(LlmPostprocessRequest(self.project_path, None, OutputMode.BOTH,
                                                                   "proofread", ""), complete=complete)
                segments = main_segments(read_project(result.project_path))
                self.assertEqual(calls, [["甲", "乙", "丙"]])
                self.assertEqual(segments, original)
                self.assertIn("跨越颜色或贴纸组", "\n".join(result.warnings))
                self.assertEqual(self.project_path.read_bytes(), before)

    def test_group_fallback_preserves_original_ids_after_an_earlier_split(self) -> None:
        source = {"segments": [
            {"id": "foo", "start": 0, "end": 400, "text": "甲乙"},
            {"id": "foo-part-002", "start": 400, "end": 600, "text": "丙", "color": {"name": "red"}},
            {"id": "last", "start": 600, "end": 800, "text": "丁"},
        ]}
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        result = run_llm_postprocess(LlmPostprocessRequest(self.project_path, None, OutputMode.BOTH,
                                                           "proofread", ""),
            complete=lambda _prompt, _rows: {"groups": [
                {"source_ids": ["c0001"], "text": "甲"},
                {"source_ids": ["c0001"], "text": "乙"},
                {"source_ids": ["c0002", "c0003"], "text": "丙丁"},
            ]})
        segments = main_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in segments], ["甲", "乙", "丙", "丁"])
        ids = [segment["id"] for segment in segments]
        self.assertEqual((ids[0], ids[2], ids[3]), ("foo", "foo-part-002", "last"))
        self.assertEqual(len(set(ids)), len(ids))
        self.assertIn("未应用这些模型文本", "\n".join(result.warnings))

    def test_group_fallback_keeps_other_proofread_results(self) -> None:
        source = {"segments": [
            {"id": "first", "start": 0, "end": 200, "text": "甲", "color": {"name": "red"}},
            {"id": "second", "start": 200, "end": 400, "text": "乙", "color_ref": {"name": "red", "headIdx": 0}},
            {"id": "third", "start": 400, "end": 600, "text": "丙"},
        ]}
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        result = run_llm_postprocess(LlmPostprocessRequest(self.project_path, None, OutputMode.BOTH,
                                                           "proofread", ""),
            complete=lambda _prompt, _rows: {"groups": [
                {"source_ids": ["c0001"], "text": "甲的校对"},
                {"source_ids": ["c0002", "c0003"], "text": "乙丙的校对"},
            ]})
        segments = main_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in segments], ["甲的校对", "乙", "丙"])
        self.assertEqual([segment["id"] for segment in segments], ["first", "second", "third"])
        self.assertIn("未应用这些模型文本", "\n".join(result.warnings))

    def test_fixed_replacement_preserves_timing_and_creates_chainable_outputs(self) -> None:
        request = ReplacementRequest(
            project_path=self.project_path,
            srt_path=None,
            output_mode=OutputMode.BOTH,
            replacements=(Replacement(source="酒", target="8+1"),),
        )

        first = run_fixed_replacement(request)
        if first.project_path is None or first.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        second = run_fixed_replacement(
            ReplacementRequest(
                project_path=first.project_path,
                srt_path=first.srt_path,
                output_mode=OutputMode.BOTH,
                replacements=(Replacement(source="很好喝", target="饮用提示"),),
            )
        )

        first_segments = project_segments(read_project(first.project_path))
        source_segments = project_segments(read_project(self.project_path))
        self.assertEqual(first_segments[0]["text"], "8+1很好喝")
        self.assertEqual(first_segments[0]["start"], 100)
        self.assertEqual(first_segments[0]["end"], 900)
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(first_segments[0])],
            [("8+1", 100, 300), ("很好喝", 300, 900)],
        )
        self.assertEqual(first_segments[0]["speaker"], source_segments[0]["speaker"])
        self.assertEqual(first_segments[1]["color_group_id"], source_segments[1]["color_group_id"])
        self.assertEqual(source_segments[0]["text"], "酒很好喝")
        self.assertTrue(first.srt_path.is_file())
        self.assertIn("00:00:00,100 --> 00:00:00,900", first.srt_path.read_text(encoding="utf-8"))
        self.assertEqual(second.source_project_path, first.project_path)
        self.assertNotEqual(second.project_path, first.project_path)

    def test_fixed_process_skips_when_nothing_is_enabled(self) -> None:
        result = run_fixed_process(FixedProcessRequest(
            project_path=self.project_path,
            srt_path=None,
            output_mode=OutputMode.BOTH,
            replacements=(),
            conversion=TextConversion.OFF,
        ))

        self.assertIsNone(result.project_path)
        self.assertIsNone(result.srt_path)
        self.assertTrue(any("跳过" in warning for warning in result.warnings))
        self.assertEqual(
            sorted(path.name for path in self.root.glob("clip.*")),
            ["clip.mosp", "clip.mp4"],
        )

    def test_fixed_process_suffix_reflects_enabled_parts(self) -> None:
        with mock.patch.object(output_naming, "resolve_lang", return_value="zh"):
            replacement_only = run_fixed_process(FixedProcessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.SRT,
                replacements=(Replacement(source="酒", target="饮料"),),
                conversion=TextConversion.OFF,
            ))
            conversion_only = run_fixed_process(FixedProcessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.SRT,
                replacements=(),
                conversion=TextConversion.TO_SIMPLIFIED,
            ))
            both = run_fixed_process(FixedProcessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.SRT,
                replacements=(Replacement(source="酒", target="饮料"),),
                conversion=TextConversion.TO_TRADITIONAL,
            ))

        if replacement_only.srt_path is None or conversion_only.srt_path is None or both.srt_path is None:
            self.fail("enabled fixed processing must create output files")
        self.assertEqual(replacement_only.srt_path.name, "clip.批量替换.srt")
        self.assertEqual(conversion_only.srt_path.name, "clip.转简体.srt")
        self.assertEqual(both.srt_path.name, "clip.批量替换.转繁体.srt")

    def test_fixed_process_applies_batch_replacements_then_traditional_conversion(self) -> None:
        project = {
            "segments": [{
                "start": 0,
                "end": 1000,
                "text": "旧软件里面",
                "items": [
                    {"start": 0, "end": 200, "text": "旧"},
                    {"start": 200, "end": 500, "text": "软件"},
                    {"start": 500, "end": 1000, "text": "里面"},
                ],
            }],
        }
        _ = self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_fixed_process(FixedProcessRequest(
            project_path=self.project_path,
            srt_path=None,
            output_mode=OutputMode.JSON,
            replacements=(
                Replacement(source="旧", target="新"),
                Replacement(source="软件", target="软体"),
            ),
            conversion=TextConversion.TO_TRADITIONAL,
        ))

        if result.project_path is None:
            self.fail("project output mode must create a project file")
        converted = project_segments(read_project(result.project_path))[0]
        self.assertEqual(converted["text"], "新軟體裏面")
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(converted)],
            [("新", 0, 200), ("軟體", 200, 500), ("裏面", 500, 1000)],
        )

    def test_fixed_process_can_run_conversion_without_replacement_rules(self) -> None:
        project = {
            "segments": [{
                "start": 0,
                "end": 1000,
                "text": "軟件",
                "items": [{"start": 0, "end": 500, "text": "軟"}, {"start": 500, "end": 1000, "text": "件"}],
            }],
        }
        _ = self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_fixed_process(FixedProcessRequest(
            project_path=self.project_path,
            srt_path=None,
            output_mode=OutputMode.JSON,
            replacements=(),
            conversion=TextConversion.TO_SIMPLIFIED,
        ))

        if result.project_path is None:
            self.fail("project output mode must create a project file")
        converted = project_segments(read_project(result.project_path))[0]
        self.assertEqual(converted["text"], "软件")
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(converted)],
            [("软", 0, 500), ("件", 500, 1000)],
        )

    def test_fixed_process_rechunks_equal_length_phrase_conversion_items(self) -> None:
        project = {
            "segments": [{
                "start": 0,
                "end": 1000,
                "text": "一只猫",
                "items": [
                    {"start": 0, "end": 200, "text": "一"},
                    {"start": 200, "end": 400, "text": "只"},
                    {"start": 400, "end": 1000, "text": "猫"},
                ],
            }],
        }
        _ = self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_fixed_process(FixedProcessRequest(
            project_path=self.project_path,
            srt_path=None,
            output_mode=OutputMode.JSON,
            replacements=(),
            conversion=TextConversion.TO_TRADITIONAL,
        ))

        if result.project_path is None:
            self.fail("JSON output mode must create a project file")
        converted = project_segments(read_project(result.project_path))[0]
        self.assertEqual(converted["text"], "一隻貓")
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(converted)],
            [("一", 0, 200), ("隻", 200, 400), ("貓", 400, 1000)],
        )

    def test_fixed_process_supports_taiwan_traditional_conversion_modes(self) -> None:
        project = {"segments": [{"start": 0, "end": 1000, "text": "软件里面", "items": [{"start": 0, "end": 500, "text": "软件"}, {"start": 500, "end": 1000, "text": "里面"}]}]}
        _ = self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        for mode in (TextConversion.TO_TRADITIONAL_TW, TextConversion.TO_TRADITIONAL_TWP, TextConversion.TO_TRADITIONAL_HK):
            with self.subTest(mode=mode):
                result = run_fixed_process(FixedProcessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    replacements=(),
                    conversion=mode,
                ))
                if result.project_path is None:
                    self.fail("JSON output mode must create a project file")
                converted = project_segments(read_project(result.project_path))[0]
                expected = {
                    TextConversion.TO_TRADITIONAL_TW: "軟件裡面",
                    TextConversion.TO_TRADITIONAL_TWP: "軟體裡面",
                    TextConversion.TO_TRADITIONAL_HK: "軟件裏面",
                }[mode]
                self.assertEqual(converted["text"], expected)
                self.assertEqual(len(segment_items(converted)), 2)

    def test_srt_only_output_is_the_authoritative_next_input(self) -> None:
        first = run_fixed_replacement(
            ReplacementRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.SRT,
                replacements=(Replacement(source="酒", target="饮料"),),
            )
        )
        if first.srt_path is None:
            self.fail("SRT output mode must create an SRT file")

        second = run_fixed_replacement(
            ReplacementRequest(
                project_path=None,
                srt_path=first.srt_path,
                output_mode=OutputMode.SRT,
                replacements=(Replacement(source="饮料", target="茶"),),
            )
        )

        if second.srt_path is None:
            self.fail("SRT output mode must create an SRT file")
        self.assertIn("茶很好喝", second.srt_path.read_text(encoding="utf-8"))
        self.assertNotIn("酒很好喝", second.srt_path.read_text(encoding="utf-8"))

    def test_fixed_replacement_keeps_item_boundaries_for_equal_length_change(self) -> None:
        project = sample_project(self.media)
        first = project_segments(project)[0]
        first["text"] = "药理很好"
        first["items"] = [
            {"start": 100, "end": 180, "text": "药"},
            {"start": 180, "end": 300, "text": "理"},
            {"start": 300, "end": 900, "text": "很好"},
        ]
        self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_fixed_replacement(
            ReplacementRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                replacements=(Replacement(source="药理", target="要理"),),
            )
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project file")
        output = project_segments(read_project(result.project_path))[0]
        self.assertEqual(output["text"], "要理很好")
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(output)],
            [("要", 100, 180), ("理", 180, 300), ("很好", 300, 900)],
        )

    def test_fixed_replacement_merges_affected_items_for_length_change(self) -> None:
        project = sample_project(self.media)
        first = project_segments(project)[0]
        first["text"] = "药理很好"
        first["items"] = [
            {"start": 100, "end": 180, "text": "药"},
            {"start": 180, "end": 300, "text": "理"},
            {"start": 300, "end": 900, "text": "很好"},
        ]
        self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_fixed_replacement(
            ReplacementRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                replacements=(Replacement(source="药理", target="药理学"),),
            )
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project file")
        output = project_segments(read_project(result.project_path))[0]
        self.assertEqual(output["text"], "药理学很好")
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(output)],
            [("药理学", 100, 300), ("很好", 300, 900)],
        )

    def test_llm_srt_input_preserves_the_active_media_path_in_project_output(self) -> None:
        srt_path = self.root / "captions.srt"
        srt_path.write_text(
            "1\n00:00:00,000 --> 00:00:00,900\n原文\n",
            encoding="utf-8",
        )

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=None,
                srt_path=srt_path,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
                media_path=self.media,
            ),
            complete=lambda _prompt, _cues: {"groups": [{"id": "c0001", "text": "Source"}]},
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        self.assertEqual((result.project_path.parent / read_project(result.project_path)["media"]).resolve(), self.media.resolve())

    def test_media_path_fallback_does_not_override_existing_project_media(self) -> None:
        other_media = self.root / "other.mp4"
        other_media.write_bytes(b"other")

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="proofread",
                custom_prompt="",
                media_path=other_media,
            ),
            complete=lambda _prompt, _cues: {"groups": [{"id": "c0001", "text": "酒很好喝"}, {"id": "c0002", "text": "下一句"}]},
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        self.assertEqual((result.project_path.parent / read_project(result.project_path)["media"]).resolve(), self.media.resolve())

    def test_llm_network_failure_degrades_batch_to_original_text(self) -> None:
        calls: list[list[dict[str, JsonValue]]] = []

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            calls.append(cues)
            if len(calls) == 1:
                raise LlmClientError("LLM network request failed: connection reset", category="network")
            return {"groups": [{"id": cue["id"], "text": f"改写{cue['text']}"} for cue in cues]}

        with mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
            result = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="proofread",
                    custom_prompt="",
                ),
                complete=complete,
            )

        self.assertEqual(len(calls), 2)
        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        output_texts = [segment["text"] for segment in project_segments(read_project(result.project_path))]
        self.assertEqual(output_texts, ["酒很好喝", "改写下一句"])
        self.assertIn("网络/服务请求失败，该批字幕保留原文", "\n".join(result.warnings))
        self.assertNotIn("已跳过", "\n".join(result.warnings))

    def test_translation_network_failure_preserves_entire_source_batch(self) -> None:
        calls = 0
        original = project_segments(read_project(self.project_path))[0]

        def complete(_prompt, cues):
            nonlocal calls
            calls += 1
            if calls == 1:
                raise LlmClientError('timeout', category='network')
            return {'groups': [{'id': cue['id'], 'text': 'Next sentence'} for cue in cues]}

        with mock.patch('maw.postprocess.MAX_LLM_CUES_PER_REQUEST', 1):
            with self.assertRaisesRegex(ValueError, '翻译批次未全部成功'):
                run_llm_postprocess(LlmPostprocessRequest(
                    project_path=self.project_path, srt_path=None, output_mode=OutputMode.JSON,
                    operation='translate_en', custom_prompt=''), complete=complete)
        self.assertEqual(project_segments(read_project(self.project_path))[0], original)
        self.assertEqual(list(self.root.glob('*.mosp')), [self.project_path])

    def test_resegment_network_failure_preserves_source_with_both_success_protocols(self) -> None:
        for mode, failed_batch in [(mode, batch) for mode in ["cues", "atoms"] for batch in [1, 2]]:
            with self.subTest(mode=mode, failed_batch=failed_batch):
                project = sample_project(self.media)
                project_segments(project)[0]['custom_metadata'] = {'keep': True}
                project_segments(project)[1]['items'] = [
                    {'start': 1200, 'end': 1600, 'text': '下'},
                    {'start': 1600, 'end': 2200, 'text': '一句'},
                ]
                self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding='utf-8')
                originals = project_segments(read_project(self.project_path))
                original = originals[failed_batch - 1]
                calls = 0

                def complete(_prompt, cues):
                    nonlocal calls
                    calls += 1
                    if calls == failed_batch:
                        raise LlmClientError('timeout', category='network')
                    if mode == 'cues':
                        return {'groups': [{'id': cue['id'], 'text': text} for cue in cues
                                           for text in [cue['text'][:1], cue['text'][1:]]]}
                    return {'groups': [{'atom_ids': [item['id']]} for cue in cues for item in cue['items']]}

                with mock.patch('maw.postprocess.MAX_LLM_CUES_PER_REQUEST', 1):
                    result = run_llm_postprocess(LlmPostprocessRequest(
                        project_path=self.project_path, srt_path=None, output_mode=OutputMode.JSON,
                        operation='resegment', custom_prompt=''), complete=complete)
                output = project_segments(read_project(result.project_path))
                preserved_index = 0 if failed_batch == 1 else len(output) - 1
                self.assertEqual(output[preserved_index], original)
                changed = [segment for index, segment in enumerate(output) if index != preserved_index]
                self.assertEqual(''.join(segment['text'] for segment in changed), originals[2 - failed_batch]['text'])

    def test_translation_repair_network_failure_preserves_the_whole_batch(self) -> None:
        source = read_project(self.project_path)
        main_segments(source).append({"id": "third", "start": 2500, "end": 3000, "text": "最后一句"})
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        original = project_segments(read_project(self.project_path))
        calls = 0

        def complete(_prompt, cues):
            nonlocal calls
            calls += 1
            if calls == 1:
                return {"groups": [{"id": cues[0]["id"], "text": "Good wine"}]}
            if calls == 2:
                raise LlmClientError("repair timeout", category="network")
            return {"groups": [{"id": cue["id"], "text": "Last sentence"} for cue in cues]}

        with mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 2):
            with self.assertRaisesRegex(ValueError, "翻译批次未全部成功"):
                run_llm_postprocess(LlmPostprocessRequest(
                    project_path=self.project_path, srt_path=None, output_mode=OutputMode.JSON,
                    operation="translate_en", custom_prompt=""), complete=complete)
        self.assertEqual(project_segments(read_project(self.project_path)), original)
        self.assertEqual(list(self.root.glob('*.mosp')), [self.project_path])
        self.assertEqual(calls, 3)

    def test_failed_batch_and_unusable_response_do_not_write_output(self) -> None:
        calls = 0
        before = {path for path in self.root.iterdir() if not path.name.endswith(".md")}

        def complete(_prompt, cues):
            nonlocal calls
            calls += 1
            if calls == 1:
                raise LlmClientError("timeout", category="network")
            return {"groups": [{"id": cues[0]["id"], "text": ""}]}

        with mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
            with self.assertRaisesRegex(ValueError, "没有生成可用字幕"):
                run_llm_postprocess(LlmPostprocessRequest(
                    project_path=self.project_path, srt_path=None, output_mode=OutputMode.JSON,
                    operation="proofread", custom_prompt=""), complete=complete)
        self.assertEqual({path for path in self.root.iterdir() if not path.name.endswith(".md")}, before)

    def test_llm_transient_provider_status_degrades_batch_to_original_text(self) -> None:
        # 429 / 5xx 是长任务中最常见的中途失败，与网络中断同等对待。
        calls: list[list[dict[str, JsonValue]]] = []

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            calls.append(cues)
            if len(calls) == 1:
                raise LlmClientError(
                    "LLM provider returned HTTP 503: upstream unavailable",
                    category="provider_response",
                    status_code=503,
                )
            return {"groups": [{"id": cue["id"], "text": f"改写{cue['text']}"} for cue in cues]}

        with mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
            result = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="proofread",
                    custom_prompt="",
                ),
                complete=complete,
            )

        self.assertEqual(len(calls), 2)
        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        output_texts = [segment["text"] for segment in project_segments(read_project(result.project_path))]
        self.assertEqual(output_texts, ["酒很好喝", "改写下一句"])
        self.assertIn("网络/服务请求失败，该批字幕保留原文", "\n".join(result.warnings))

    def test_llm_auth_failure_still_aborts_the_run(self) -> None:
        # 鉴权 / 配置类 4xx 不降级：降级会静默写出未处理的结果，掩盖配置问题。

        def complete(_prompt: str, _cues: list[dict[str, JsonValue]]) -> JsonDict:
            raise LlmClientError(
                "LLM provider returned HTTP 401: invalid api key",
                category="provider_response",
                status_code=401,
            )

        with mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
            with self.assertRaises(PostprocessStepError):
                run_llm_postprocess(
                    LlmPostprocessRequest(
                        project_path=self.project_path,
                        srt_path=None,
                        output_mode=OutputMode.JSON,
                        operation="proofread",
                        custom_prompt="",
                    ),
                    complete=complete,
                )

    def test_llm_network_failure_on_every_batch_writes_nothing(self) -> None:
        def complete(_prompt: str, _cues: list[dict[str, JsonValue]]) -> JsonDict:
            raise LlmClientError("LLM network request failed: timeout", category="network")

        before = {path for path in self.root.iterdir() if not path.name.endswith(".md")}
        for operation in ["proofread", "translate_en", "resegment", "custom"]:
            with self.subTest(operation=operation), mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
                with self.assertRaises(ValueError):
                    run_llm_postprocess(
                        LlmPostprocessRequest(
                            project_path=self.project_path,
                            srt_path=None,
                            output_mode=OutputMode.JSON,
                            operation=operation,
                            custom_prompt="",
                        ),
                        complete=complete,
                    )
            self.assertEqual({path for path in self.root.iterdir() if not path.name.endswith(".md")}, before)

    def test_llm_protocol_failure_still_aborts_the_run(self) -> None:
        def complete(_prompt: str, _cues: list[dict[str, JsonValue]]) -> JsonDict:
            raise LlmClientError("LLM response violates the JSON protocol after retry", category="protocol")

        with mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
            with self.assertRaises(PostprocessStepError):
                run_llm_postprocess(
                    LlmPostprocessRequest(
                        project_path=self.project_path,
                        srt_path=None,
                        output_mode=OutputMode.JSON,
                        operation="proofread",
                        custom_prompt="",
                    ),
                    complete=complete,
                )

    def test_llm_groups_can_redistribute_text_but_not_timing(self) -> None:
        project = sample_project(self.media)
        groups: JsonDict = {
            "groups": [
                {"id": "c0001", "text": "This belongs first", "start": 999999},
                {"id": "c0002", "text": "and this belongs second", "end": 1},
            ]
        }

        processed = apply_llm_groups(project, groups)

        source_segments = project_segments(normalize_project(project))
        result_segments = project_segments(processed)
        self.assertEqual(
            [(segment["start"], segment["end"]) for segment in result_segments],
            [(segment["start"], segment["end"]) for segment in source_segments],
        )
        self.assertEqual(result_segments[0]["text"], "This belongs first")
        self.assertNotIn("items", result_segments[0])
        self.assertEqual(result_segments[1]["color_group_id"], source_segments[1]["color_group_id"])

    def test_llm_groups_reject_missing_reordered_or_unknown_ids(self) -> None:
        project = sample_project(self.media)
        invalid_outputs: tuple[JsonDict, ...] = (
            {"groups": [{"id": "c0001", "text": "only one"}]},
            {"groups": [{"id": "c0002", "text": "two"}, {"id": "c0001", "text": "one"}]},
            {"groups": [{"id": "c0001", "text": "one"}, {"id": "c9999", "text": "bad"}]},
        )

        for output in invalid_outputs:
            with self.subTest(output=output):
                with self.assertRaises(ValueError):
                    _ = apply_llm_groups(project, output)

    def test_llm_split_groups_receive_distinct_stable_segment_ids(self) -> None:
        processed = apply_llm_groups(sample_project(self.media), {
            "groups": [
                {"source_ids": ["c0001"], "text": "酒"},
                {"source_ids": ["c0001"], "text": "很好喝"},
                {"id": "c0002", "text": "下一句"},
            ]
        })

        output = project_segments(processed)
        ids = [str(segment["id"]) for segment in output]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual([segment["text"] for segment in output], ["酒", "很好喝", "下一句"])
        self.assertEqual([(segment["start"], segment["end"]) for segment in output], [(100, 500), (500, 900), (1200, 2200)])

    def test_llm_noop_preserves_word_timings_and_segment_metadata(self) -> None:
        project = sample_project(self.media)
        first_segment = project_segments(project)[0]
        first_segment["note"] = "keep this"
        groups: JsonDict = {
            "groups": [
                {"id": "c0001", "text": "酒很好喝"},
                {"id": "c0002", "text": "下一句"},
            ]
        }

        processed = apply_llm_groups(project, groups)

        result = project_segments(processed)[0]
        self.assertEqual(result["items"], first_segment["items"])
        self.assertEqual(result["note"], "keep this")

    def test_llm_resegment_uses_atom_boundaries_and_preserves_item_timing(self) -> None:
        project = sample_project(self.media)
        project_segments(project)[1]["speaker"] = project_segments(project)[0]["speaker"]
        project_segments(project)[1].pop("color", None)
        project_segments(project)[1]["items"] = [
            {"start": 1200, "end": 1600, "text": "下"},
            {"start": 1600, "end": 2200, "text": "一句"},
        ]
        self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        received: list[tuple[str, list[dict[str, JsonValue]]]] = []

        def complete(system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            received.append((system_prompt, cues))
            return {
                "groups": [
                    {"atom_ids": ["c0001a0001"]},
                    {"atom_ids": ["c0001a0002", "c0002a0001"]},
                    {"atom_ids": ["c0002a0002"]},
                ]
            }

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="resegment",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        output = project_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in output], ["酒", "很好喝下", "一句"])
        self.assertEqual(
            [(segment["start"], segment["end"]) for segment in output],
            [(100, 300), (300, 1600), (1600, 2200)],
        )
        self.assertEqual(
            [[item["text"] for item in segment_items(segment)] for segment in output],
            [["酒"], ["很好喝", "下"], ["一句"]],
        )
        self.assertEqual(len({str(segment["id"]) for segment in output}), 3)
        self.assertIn("按字词时间码", "".join(result.warnings))
        self.assertIn("atom ID", received[0][0])
        self.assertEqual(segment_items(received[0][1][0])[0]["id"], "c0001a0001")

    def test_llm_resegment_maps_legacy_cue_groups_to_existing_word_boundaries(self) -> None:
        project = sample_project(self.media)
        project_segments(project)[1]["items"] = [
            {"start": 1200, "end": 1600, "text": "下"},
            {"start": 1600, "end": 2200, "text": "一句"},
        ]
        self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="resegment",
                custom_prompt="",
            ),
            complete=lambda _prompt, cues: {
                "groups": [{"id": str(cue["id"]), "text": str(cue["text"])} for cue in cues]
            },
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        output = project_segments(read_project(result.project_path))
        self.assertTrue(all("items" in segment for segment in output))
        self.assertEqual([segment["text"] for segment in output], ["酒很好喝", "下一句"])

    def test_llm_text_edit_preserves_unknown_metadata_and_untouched_word_timings(self) -> None:
        project = sample_project(self.media)
        first_segment = project_segments(project)[0]
        first_segment["note"] = "keep this"

        processed = apply_llm_groups(project, {
            "groups": [
                {"id": "c0001", "text": "酒很适合饮用"},
                {"id": "c0002", "text": "下一句"},
            ]
        })

        result = project_segments(processed)[0]
        self.assertEqual(result["note"], "keep this")
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(result)],
            [("酒", 100, 300), ("很适合饮用", 300, 900)],
        )

    def test_llm_equal_length_text_edit_reuses_word_timings(self) -> None:
        project = sample_project(self.media)
        processed = apply_llm_groups(project, {
            "groups": [
                {"id": "c0001", "text": "洒很好喝"},
                {"id": "c0002", "text": "下一句"},
            ]
        })

        result = project_segments(processed)[0]
        self.assertEqual([item["text"] for item in result["items"]], ["洒", "很好喝"])
        self.assertEqual(
            [(item["start"], item["end"]) for item in result["items"]],
            [(100, 300), (300, 900)],
        )

    def test_mosp_resegment_uses_atom_boundaries_and_preserves_word_timings(self) -> None:
        project = sample_project(self.media)
        # This fixture tests regrouped word timing within one identity; identity
        # boundaries have separate rejection and batching regressions.
        project_segments(project)[1]["speaker"] = project_segments(project)[0]["speaker"]
        project_segments(project)[1].pop("color", None)
        project_segments(project)[1]["items"] = [
            {"start": 1200, "end": 1600, "text": "下"},
            {"start": 1600, "end": 2200, "text": "一句"},
        ]
        _ = self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        received: list[tuple[str, list[dict[str, object]]]] = []

        def complete(system_prompt: str, cues: list[dict[str, object]]) -> JsonDict:
            received.append((system_prompt, cues))
            return {
                "groups": [
                    {"atom_ids": ["c0001a0001"]},
                    {"atom_ids": ["c0001a0002", "c0002a0001"]},
                    {"atom_ids": ["c0002a0002"]},
                ]
            }

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="resegment",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project file")
        output_segments = project_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in output_segments], ["酒", "很好喝下", "一句"])
        self.assertEqual(
            [(segment["start"], segment["end"]) for segment in output_segments],
            [(100, 300), (300, 1600), (1600, 2200)],
        )
        self.assertEqual(
            [[item["text"] for item in segment["items"]] for segment in output_segments],
            [["酒"], ["很好喝", "下"], ["一句"]],
        )
        self.assertIn("字词时间码", "\n".join(result.warnings))
        self.assertEqual(len(received), 1)
        self.assertIn("atom ID", received[0][0])
        self.assertEqual(received[0][1][0]["items"][0]["id"], "c0001a0001")

    def test_mosp_resegment_assigns_unique_ids_when_one_cue_splits(self) -> None:
        project = sample_project(self.media)
        segments = project_segments(project)
        segments[1]["speaker"] = segments[0]["speaker"]
        segments[0]["id"] = "source-first"
        segments[1]["id"] = "source-second"
        segments[1]["items"] = [
            {"start": 1200, "end": 1600, "text": "下"},
            {"start": 1600, "end": 2200, "text": "一句"},
        ]
        self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="resegment",
                custom_prompt="",
            ),
            complete=lambda _prompt, cues: {"groups": [
                group for cue in cues for group in (
                    [{"atom_ids": [item["id"]]} for item in cue["items"]]
                    if cue["id"] == "c0001" else [{"atom_ids": [item["id"] for item in cue["items"]]}]
                )
            ]},
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project file")
        output = project_segments(read_project(result.project_path))
        ids = [str(segment["id"]) for segment in output]
        self.assertEqual((ids[0], ids[2]), ("source-first", "source-second"))
        self.assertEqual(len(ids), len(set(ids)))

    def test_llm_regroup_preserves_stable_groups_and_unaffected_word_timings(self) -> None:
        project = sample_project(self.media)
        segments = project_segments(project)
        segments[1]["speaker"] = segments[0]["speaker"]
        segments[0]["color"] = {"name": "黄色", "value": "#ffcc00"}
        segments[1].pop("color", None)
        segments[1]["color_ref"] = {"headIdx": 0}
        segments[0]["sticker"] = {"name": "intro", "start": 100, "end": 3000}
        segments[1]["sticker_ref"] = {"headIdx": 0}
        segments.append({
            "start": 2400,
            "end": 3000,
            "text": "第三句",
            "items": [{"start": 2400, "end": 3000, "text": "第三句"}],
            "sticker_ref": {"headIdx": 0},
        })
        main_track(project)["segments"] = list[JsonValue](segments)

        processed = apply_llm_groups(project, {
            "groups": [
                {"source_ids": ["c0001", "c0002"], "text": "合并前两句"},
                {"id": "c0003", "text": "第三句"},
            ]
        })

        result = project_segments(processed)
        self.assertEqual([(item["start"], item["end"]) for item in result], [(100, 2200), (2400, 3000)])
        self.assertNotIn("items", result[0])
        self.assertEqual(
            [(item["text"], item["start"], item["end"]) for item in segment_items(result[1])],
            [("第三句", 2400, 3000)],
        )
        for segment in result:
            self.assertNotIn("color", segment)
            self.assertNotIn("color_ref", segment)
            self.assertNotIn("sticker", segment)
            self.assertNotIn("sticker_ref", segment)

    def test_llm_rejects_merging_enabled_and_disabled_cues(self) -> None:
        project = sample_project(self.media)
        project_segments(project)[1]["disabled"] = True
        # Keep both cues in the same visual group so the disabled-state guard
        # is exercised rather than the cross-group fallback.
        project_segments(project)[1].pop("color", None)

        with self.assertRaisesRegex(ValueError, "enabled and disabled"):
            _ = apply_llm_groups(project, {
                "groups": [{"source_ids": ["c0001", "c0002"], "text": "不可混合"}]
            })

    def test_srt_output_keeps_text_after_blank_lines(self) -> None:
        first_segment = project_segments(sample_project(self.media))[0]
        first_segment["text"] = "第一段\n\n第二段"
        _ = self.project_path.write_text(
            json.dumps(sample_project(self.media), ensure_ascii=False),
            encoding="utf-8",
        )
        project = read_project(self.project_path)
        project_segments(project)[0]["text"] = "第一段\n\n第二段"
        _ = self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")

        result = run_fixed_replacement(
            ReplacementRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.SRT,
                # 空规则现在会跳过固定替换；这里用一条不命中的规则驱动 SRT 输出路径。
                replacements=(Replacement(source="不会出现的字", target="x"),),
            )
        )

        if result.srt_path is None:
            self.fail("SRT output mode must create an SRT file")
        segments = project_segments(read_srt(result.srt_path))
        self.assertEqual(segments[0]["text"], "第一段\n第二段")

    def test_srt_export_omits_disabled_cues_and_renumbers_visible_cues(self) -> None:
        project = sample_project(self.media)
        segments = project_segments(project)
        segments[0]["disabled"] = True
        segments.append({"start": 2400, "end": 3000, "text": " \n"})

        rendered = render_srt(project)

        self.assertNotIn("酒很好喝", rendered)
        self.assertIn("1\n00:00:01,200 --> 00:00:02,200\n下一句", rendered)
        self.assertNotIn("\n2\n", rendered)
        self.assertNotIn("00:00:02,400 --> 00:00:03,000", rendered)

    def test_srt_output_is_written_as_utf8_with_bom(self) -> None:
        target = self.root / "captions.srt"

        _atomic_write(target, "1\n字幕\n")

        self.assertEqual(target.read_bytes()[:3], b"\xef\xbb\xbf")
        self.assertEqual(target.read_text(encoding="utf-8-sig"), "1\n字幕\n")

    def test_srt_reader_rejects_a_block_without_timing(self) -> None:
        malformed = self.root / "malformed.srt"
        _ = malformed.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nfirst\n\n2\nnot a timestamp\nmissing\n",
            encoding="utf-8",
        )

        with self.assertRaisesRegex(PostprocessFileError, "cue 2 has no timing line"):
            _ = read_srt(malformed)

    def test_srt_reader_places_overlapping_cues_in_overlay_track(self) -> None:
        source = self.root / "overlap.srt"
        _ = source.write_text(
            "1\n00:00:00,000 --> 00:00:02,000\n主\n\n"
            "2\n00:00:00,500 --> 00:00:01,500\n叠\n",
            encoding="utf-8",
        )

        project = read_srt(source)

        self.assertEqual([segment["text"] for segment in main_segments(project)], ["主"])
        self.assertEqual(
            [segment["text"] for segment in overlay_track(project)["segments"]],
            ["叠"],
        )

    def test_srt_reader_rejects_a_third_overlapping_layer(self) -> None:
        source = self.root / "three-layers.srt"
        _ = source.write_text(
            "1\n00:00:00,000 --> 00:00:03,000\n一\n\n"
            "2\n00:00:00,500 --> 00:00:02,500\n二\n\n"
            "3\n00:00:01,000 --> 00:00:02,000\n三\n",
            encoding="utf-8",
        )

        with self.assertRaisesRegex(PostprocessFileError, "cue 3 cannot fit"):
            _ = read_srt(source)

    def test_render_srt_merges_main_and_overlay_tracks_by_time(self) -> None:
        project = {
            "segments": [
                {"start": 0, "end": 1000, "text": "主一"},
                {"start": 2000, "end": 3000, "text": "主二"},
            ],
            "overlay_track": {
                "enabled": True,
                "segments": [
                    {"start": 500, "end": 1500, "text": "叠一"},
                    {"start": 2000, "end": 2500, "text": "叠二"},
                    {"start": 3000, "end": 3500, "text": "已禁用", "disabled": True},
                ],
            },
        }

        rendered = render_srt(project)

        self.assertEqual(
            rendered,
            "1\n00:00:00,000 --> 00:00:01,000\n主一\n\n"
            "2\n00:00:00,500 --> 00:00:01,500\n叠一\n\n"
            "3\n00:00:02,000 --> 00:00:03,000\n主二\n\n"
            "4\n00:00:02,000 --> 00:00:02,500\n叠二\n",
        )

    def test_atomic_write_removes_temporary_file_after_encoding_failure(self) -> None:
        target = self.root / "result.json"

        with self.assertRaises(UnicodeEncodeError):
            _atomic_write(target, "invalid surrogate: \ud800")

        self.assertEqual(list(self.root.glob(".result.json.*.tmp")), [])

    def test_llm_api_rejects_plain_http_except_for_loopback(self) -> None:
        self.assertEqual(_chat_endpoint("http://127.0.0.1:11434/v1"), "http://127.0.0.1:11434/v1/chat/completions")
        self.assertEqual(_chat_endpoint("http://localhost:11434/v1"), "http://localhost:11434/v1/chat/completions")
        with self.assertRaises(LlmClientError):
            _ = _chat_endpoint("http://example.com/v1")

    def test_llm_http_400_is_provider_response_with_bounded_redacted_diagnostic(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        response = mock.Mock()
        response.status_code = 400
        response.json.return_value = {
            "error": {
                "message": "invalid request: Bearer bearer-example-secret sk-example-secret " + ("detail " * 100),
                "code": "invalid_request_error",
                "prompt": "full subtitle payload that must not be retained",
            },
        }
        response.raise_for_status.side_effect = HTTPError("400 Client Error")
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.return_value = response

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            with self.assertRaises(LlmClientError) as raised:
                _ = complete_subtitle_groups(settings, "Return JSON.", [{"id": "c0001", "text": "原文"}])

        error = raised.exception
        self.assertEqual(error.category, "provider_response")
        self.assertEqual(error.status_code, 400)
        self.assertIn("HTTP 400", str(error))
        self.assertIn("not a network outage", str(error))
        self.assertIn("invalid request", error.diagnostic)
        self.assertNotIn("bearer-example-secret", error.diagnostic)
        self.assertNotIn("sk-example-secret", error.diagnostic)
        self.assertNotIn("full subtitle payload", error.diagnostic)
        self.assertLessEqual(len(error.diagnostic), MAX_PROVIDER_DIAGNOSTIC_CHARS)
        session.post.assert_called_once()

    def test_llm_network_error_redacts_endpoint_and_authorization(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="api-key-secret",
            base_url="https://api.example.test/v1",
            model="custom-model",
        )
        transport_error = RequestException(
            "request failed for https://api.example.test/v1/chat/completions?api_key=query-secret "
            "Authorization: Bearer bearer-secret token=token-secret"
        )
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.side_effect = transport_error

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            with self.assertRaises(LlmClientError) as raised:
                _ = complete_subtitle_groups(settings, "Return JSON.", [{"id": "c0001", "text": "原文"}])

        error = raised.exception
        self.assertEqual(error.category, "network")
        for secret in (
            "api-key-secret",
            "https://api.example.test/v1/chat/completions?api_key=query-secret",
            "query-secret",
            "bearer-secret",
            "token-secret",
        ):
            self.assertNotIn(secret, str(error))
            self.assertNotIn(secret, error.diagnostic)
        self.assertIn("network request failed", str(error))
        session.post.assert_called_once()

    def test_reasoning_modes_normalize_and_map_by_provider(self) -> None:
        self.assertEqual(LlmSettings("custom", "key", "https://example.com", "local").reasoning_mode, "off")
        self.assertEqual(normalize_reasoning_mode(None), "off")
        self.assertEqual(normalize_reasoning_mode("default"), "off")
        self.assertEqual(normalize_reasoning_mode("disabled"), "off")
        self.assertEqual(
            _reasoning_parameters(LlmSettings("qwen", "key", "https://example.com", "qwen3.7-plus", "low")),
            {"enable_thinking": True, "thinking_budget": 4096},
        )
        self.assertEqual(
            _reasoning_parameters(LlmSettings("zhipu", "key", "https://example.com", "glm-5.2", "off")),
            {"thinking": {"type": "disabled"}},
        )
        self.assertEqual(
            _reasoning_parameters(LlmSettings("deepseek", "key", "https://example.com", "deepseek-v4-flash", "high")),
            {"thinking": {"type": "enabled"}, "reasoning_effort": "high"},
        )
        self.assertEqual(_reasoning_parameters(LlmSettings("custom", "key", "https://example.com", "local", "off")), {})
        self.assertEqual(_reasoning_parameters(LlmSettings("custom", "key", "https://example.com", "local", "auto")), {})
        with self.assertRaises(ValueError):
            _ = normalize_reasoning_mode("maximum")

    def test_reasoning_effort_uses_service_dialect_and_preserves_model_default(self) -> None:
        for host, model, mode, expected in (
            ("api.openai.com", "gpt-6.3-astra", "xhigh", {"reasoning_effort": "xhigh"}),
            ("api.openai.com", "gpt-5.4", "none", {"reasoning_effort": "none"}),
            ("api.openai.com", "gpt-5", "minimal", {"reasoning_effort": "minimal"}),
            ("openrouter.ai", "vendor/model", "max", {"reasoning": {"effort": "max"}}),
            ("openrouter.ai", "vendor/model", "auto", {}),
            ("openrouter.ai.invalid", "vendor/model", "high", {"reasoning_effort": "high"}),
            ("api.deepseek.com", "deepseek-flash", "low", {"thinking": {"type": "enabled"}, "reasoning_effort": "low"}),
            ("api.deepseek.com", "deepseek-v4-pro", "max", {"thinking": {"type": "enabled"}, "reasoning_effort": "max"}),
            ("api.deepseek.com", "deepseek-v4-pro", "medium", {"thinking": {"type": "enabled"}, "reasoning_effort": "high"}),
            ("dashscope.aliyuncs.com", "qwen3.8-max", "xhigh", {"enable_thinking": True, "reasoning_effort": "xhigh"}),
            ("dashscope.aliyuncs.com", "qwen3.8-max", "high", {"enable_thinking": True, "reasoning_effort": "xhigh"}),
            ("dashscope.aliyuncs.com", "qwen4-max", "high", {"enable_thinking": True, "reasoning_effort": "high"}),
            ("open.bigmodel.cn", "glm-5.3-flash", "off", {}),
            ("open.bigmodel.cn", "glm-5.2", "max", {"thinking": {"type": "enabled"}, "reasoning_effort": "max"}),
        ):
            with self.subTest(host=host, model=model, mode=mode):
                settings = LlmSettings("custom", "test-only", f"https://{host}/v1", model, mode)
                self.assertEqual(_reasoning_parameters(settings), expected)

    def test_reasoning_endpoint_overrides_the_original_slot_for_service_aliases(self) -> None:
        settings = LlmSettings("deepseek", "test-only", "https://maas.aliyuncs.com/v1", "qwen3.8-max", "xhigh")
        self.assertEqual(_reasoning_parameters(settings), {"enable_thinking": True, "reasoning_effort": "xhigh"})

    def test_llm_model_list_extracts_only_declared_reasoning_efforts(self) -> None:
        settings = LlmSettings("custom", "test-only", "https://openrouter.ai/api/v1", "vendor/chat")
        efforts = {}
        with mock.patch("maw.postprocess_llm.requests.Session") as factory:
            response = factory.return_value.__enter__.return_value.get.return_value
            response.json.return_value = {"data": [
                {"id": "a", "reasoning": {"supported_efforts": ["low", "max", "low", "secret", {}, None]}},
                {"id": "b", "supported_parameters": ["reasoning"]},
                {"id": "c", "reasoning": {"supported_efforts": []}},
                {"id": "d", "reasoning": {"supported_efforts": "high"}},
                {"id": "e", "reasoning": {"supported_efforts": ["unknown"]}},
                {"id": "f", "reasoning": {"supported_efforts": ["none", "minimal", "xhigh"]}},
                "plain",
            ]}
            models = list_llm_models(settings, reasoning_efforts=efforts)
        self.assertEqual(models, ["a", "b", "c", "d", "e", "f", "plain"])
        self.assertEqual(efforts, {"a": ["low", "max"], "c": [], "f": ["none", "minimal", "xhigh"]})

    def test_llm_completion_retries_invalid_json_once(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        first = mock.Mock()
        first.json.return_value = {
            "choices": [{"message": {"content": '{"groups":[{"id":"c0001","text":"坏'}}]
        }
        second = mock.Mock()
        second.json.return_value = {
            "choices": [{"message": {"content": '{"groups":[{"id":"c0001","text":"完成"}]}'}}]
        }
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.side_effect = [first, second]

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            result = complete_subtitle_groups(settings, "Return JSON.", [{"id": "c0001", "text": "原文"}])

        self.assertEqual(result, {"groups": [{"id": "c0001", "text": "完成"}]})
        self.assertEqual(session.post.call_count, 2)
        retry_prompt = session.post.call_args_list[1].kwargs["json"]["messages"][0]["content"]
        self.assertIn("上一次输出未通过本地协议校验", retry_prompt)

    def test_llm_completion_retries_empty_group_once(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        first = mock.Mock()
        first.json.return_value = {
            "choices": [{"message": {"content": '{"groups":[{"id":"c0001","text":""}]}'}}]
        }
        second = mock.Mock()
        second.json.return_value = {
            "choices": [{"message": {"content": '{"groups":[{"id":"c0001","text":"完成"}]}'}}]
        }
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.side_effect = [first, second]

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            result = complete_subtitle_groups(settings, "Return JSON.", [{"id": "c0001", "text": "原文"}])

        self.assertEqual(result, {"groups": [{"id": "c0001", "text": "完成"}]})
        self.assertEqual(session.post.call_count, 2)

    def test_llm_completion_accepts_atom_boundary_response(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        response = mock.Mock()
        response.json.return_value = {
            "choices": [{"message": {"content": '{"groups":[{"atom_ids":["c0001a0001"]}]}'}}]
        }
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.return_value = response

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            result = complete_subtitle_groups(
                settings,
                "Return atom boundaries.",
                [{"id": "c0001", "text": "原文", "items": [{"id": "c0001a0001", "text": "原文"}]}],
            )

        self.assertEqual(result, {"groups": [{"atom_ids": ["c0001a0001"]}]})
        self.assertEqual(session.post.call_count, 1)

    def test_llm_streaming_separates_reasoning_and_json_content(self) -> None:
        settings = LlmSettings(
            provider_id="qwen",
            api_key="sk-test",
            base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
            model="qwen3.7-plus",
            reasoning_mode="medium",
        )
        response = mock.Mock()
        response.iter_lines.return_value = [
            "data: " + json.dumps({'choices': [{'delta': {'reasoning_content': '先检查字幕'}}]}, ensure_ascii=False),
            "data: " + json.dumps({'choices': [{'delta': {'content': '{\"groups\":['}}]}, ensure_ascii=False),
            "data: " + json.dumps({'choices': [{'delta': {'content': '{\"id\":\"c0001\",\"text\":\"完成\"}]'}}]}, ensure_ascii=False),
            "data: " + json.dumps({'choices': [{'delta': {'content': '}'}}]}, ensure_ascii=False),
            "data: [DONE]",
        ]
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.return_value = response
        deltas: list[tuple[str, str]] = []

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            result = complete_subtitle_groups(
                settings,
                "Return JSON.",
                [{"id": "c0001", "text": "原文"}],
                on_delta=lambda kind, text: deltas.append((kind, text)),
            )

        self.assertEqual(result, {"groups": [{"id": "c0001", "text": "完成"}]})
        self.assertEqual(deltas[0], ("reasoning", "先检查字幕"))
        self.assertEqual("".join(text for kind, text in deltas if kind == "content"), '{"groups":[{"id":"c0001","text":"完成"}]}')
        request = session.post.call_args
        self.assertTrue(request.kwargs["stream"])
        self.assertEqual(request.kwargs["headers"]["X-DashScope-SSE"], "enable")
        self.assertTrue(request.kwargs["json"]["stream"])
        self.assertEqual(request.kwargs["json"]["thinking_budget"], 16384)
        response.close.assert_called_once_with()

    def test_llm_streaming_decodes_sse_bytes_as_utf8_without_charset(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        content_json = json.dumps({"groups": [{"id": "c0001", "text": "进入"}]}, ensure_ascii=False)
        payload = json.dumps({"choices": [{"delta": {"content": content_json}}]}, ensure_ascii=False)
        raw = f"data: {payload}\n\ndata: [DONE]\n\n".encode("utf-8")
        self.assertIn(0x85, raw)  # 0x85 inside 进/入 becomes NEL when mis-decoded as Latin-1.

        def fake_iter_lines(*, decode_unicode: bool) -> list[bytes] | list[str]:
            if decode_unicode:
                # Simulates requests' ISO-8859-1 fallback for text/* without charset.
                return raw.decode("latin-1").splitlines()
            return raw.splitlines()

        response = mock.Mock()
        response.iter_lines.side_effect = fake_iter_lines
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.return_value = response
        deltas: list[tuple[str, str]] = []

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            result = complete_subtitle_groups(
                settings,
                "Return JSON.",
                [{"id": "c0001", "text": "原文"}],
                on_delta=lambda kind, text: deltas.append((kind, text)),
            )

        response.iter_lines.assert_called_once_with(decode_unicode=False)
        self.assertEqual(result, {"groups": [{"id": "c0001", "text": "进入"}]})
        self.assertEqual(deltas, [("content", content_json)])
        response.close.assert_called_once_with()

    def test_llm_cancel_while_waiting_for_headers_returns_promptly_and_closes_late_response(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        request_started = Event()
        release_headers = Event()
        late_response_closed = Event()
        late_response_ready = Event()
        response = mock.Mock()
        response.close.side_effect = late_response_closed.set
        session = mock.MagicMock()
        session.__enter__.return_value = session

        def delayed_post(*_args: object, **_kwargs: object) -> mock.Mock:
            request_started.set()
            if not release_headers.wait(5):
                raise AssertionError("test did not release the delayed response")
            late_response_ready.set()
            return response

        session.post.side_effect = delayed_post
        cancelled = Event()
        observer_calls: list[object | None] = []
        results: list[object] = []
        result_ready = Event()

        request = LlmPostprocessRequest(
            project_path=self.project_path,
            srt_path=None,
            output_mode=OutputMode.JSON,
            operation="proofread",
            custom_prompt="",
        )

        def observe_response(value: object | None) -> None:
            observer_calls.append(value)

        def complete(prompt: str, cues: list[dict[str, JsonValue]]) -> dict[str, JsonValue]:
            return complete_subtitle_groups(
                settings,
                prompt,
                cues,
                on_delta=lambda _kind, _text: None,
                is_cancelled=cancelled.is_set,
                on_response=observe_response,
            )

        def run_postprocess() -> None:
            try:
                results.append(
                    run_llm_postprocess(
                        request, complete=complete, is_cancelled=cancelled.is_set
                    )
                )
            except BaseException as error:  # Captured for assertions in the test thread.
                results.append(error)
            finally:
                result_ready.set()

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            worker = Thread(target=run_postprocess, daemon=True)
            worker.start()
            try:
                self.assertTrue(request_started.wait(1), "request should reach the provider")
                started_at = time.monotonic()
                cancelled.set()
                self.assertTrue(
                    result_ready.wait(1),
                    "cancellation should release the bridge caller while headers are pending",
                )
                cancel_elapsed = time.monotonic() - started_at
                self.assertLess(cancel_elapsed, 0.5)
                self.assertEqual(len(results), 1)
                self.assertIsInstance(results[0], LlmClientError)
                self.assertEqual(results[0].category, "cancelled")  # type: ignore[union-attr]
                self.assertFalse(late_response_ready.is_set())

                # Requests cannot reliably abort a socket read before a Response
                # exists; releasing the fake transport models headers arriving late.
                release_headers.set()
                self.assertTrue(late_response_closed.wait(1), "late Response must be closed")
                self.assertTrue(late_response_ready.is_set())
                response.raise_for_status.assert_not_called()
                response.json.assert_not_called()
                response.iter_lines.assert_not_called()
                self.assertEqual(session.post.call_count, 1, "cancellation must not retry")
                self.assertEqual(observer_calls, [], "late Response must not reach the parser")
                self.assertEqual(
                    sorted(path.name for path in self.root.iterdir() if path.suffix != ".md"),
                    ["clip.mosp", "clip.mp4"],
                    "cancelled work must not write subtitle artifacts; failure records are allowed",
                )
            finally:
                release_headers.set()
                worker.join(timeout=1)
                self.assertFalse(worker.is_alive())

    def test_llm_cancel_interrupts_a_stalled_sse_stream_without_retry_or_artifacts(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        stream_paused = Event()
        release_stream = Event()
        cancelled = Event()
        response = mock.Mock()
        response.close.side_effect = release_stream.set

        first_chunk = json.dumps(
            {"choices": [{"delta": {"content": '{"groups":['}}]}
        ).encode("utf-8")
        late_chunk = json.dumps(
            {"choices": [{"delta": {"content": '{"id":"c0001","text":"迟到"}]}'}}]}
        ).encode("utf-8")

        def paused_lines(*, decode_unicode: bool) -> Iterable[bytes]:
            self.assertFalse(decode_unicode)
            yield b"data: " + first_chunk
            stream_paused.set()
            if not release_stream.wait(5):
                raise AssertionError("test did not release the stalled stream")
            # A chunk that arrives after close/cancel must be discarded before
            # JSON parsing or delta delivery.
            yield b"data: " + late_chunk
            yield b"data: [DONE]"

        response.iter_lines.side_effect = paused_lines
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.return_value = response
        observer_lock = Lock()
        active_response: object | None = None
        deltas: list[tuple[str, str]] = []
        results: list[object] = []
        result_ready = Event()

        request = LlmPostprocessRequest(
            project_path=self.project_path,
            srt_path=None,
            output_mode=OutputMode.JSON,
            operation="proofread",
            custom_prompt="",
        )

        def observe_response(value: object | None) -> None:
            nonlocal active_response
            with observer_lock:
                if value is None:
                    active_response = None
                elif cancelled.is_set():
                    value.close()  # type: ignore[attr-defined]
                else:
                    active_response = value

        def complete(prompt: str, cues: list[dict[str, JsonValue]]) -> dict[str, JsonValue]:
            return complete_subtitle_groups(
                settings,
                prompt,
                cues,
                on_delta=lambda kind, text: deltas.append((kind, text)),
                is_cancelled=cancelled.is_set,
                on_response=observe_response,
            )

        def run_postprocess() -> None:
            try:
                results.append(
                    run_llm_postprocess(
                        request, complete=complete, is_cancelled=cancelled.is_set
                    )
                )
            except BaseException as error:  # Captured for assertions in the test thread.
                results.append(error)
            finally:
                result_ready.set()

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            worker = Thread(target=run_postprocess, daemon=True)
            worker.start()
            try:
                self.assertTrue(stream_paused.wait(1), "stream should pause after its first chunk")
                started_at = time.monotonic()
                cancelled.set()
                with observer_lock:
                    current_response = active_response
                self.assertIsNotNone(current_response)
                current_response.close()  # type: ignore[union-attr]
                cancel_elapsed = time.monotonic() - started_at
                self.assertLess(cancel_elapsed, 0.5, "closing a stalled response must return promptly")
                self.assertTrue(result_ready.wait(1), "stream cancellation should release the caller")
                self.assertEqual(len(results), 1)
                self.assertIsInstance(results[0], LlmClientError)
                self.assertEqual(results[0].category, "cancelled")  # type: ignore[union-attr]
                self.assertEqual(deltas, [("content", '{"groups":[')])
                self.assertEqual(session.post.call_count, 1, "cancelled stream must not retry")
                self.assertGreaterEqual(response.close.call_count, 1)
                self.assertEqual(
                    sorted(path.name for path in self.root.iterdir() if path.suffix != ".md"),
                    ["clip.mosp", "clip.mp4"],
                    "cancelled work must not write subtitle artifacts; failure records are allowed",
                )
            finally:
                release_stream.set()
                worker.join(timeout=1)
                self.assertFalse(worker.is_alive())

    def test_openai_chat_probe_and_subtitle_request_use_compatible_parameters(self) -> None:
        for host, model, official in (
            ("api.openai.com", "gpt-6.3-astra", True),
            ("api.openai.com", "gpt-4o", True),
            ("api.openai.com.example.com", "gpt-6.3-astra", False),
        ):
            with self.subTest(host=host, model=model):
                settings = LlmSettings("custom", "test-only", f"https://{host}/v1", model, "auto")
                with mock.patch("maw.postprocess_llm.requests.Session") as factory:
                    factory.return_value.__enter__.return_value = factory.return_value
                    post = factory.return_value.post
                    post.return_value.status_code = 200
                    post.return_value.json.return_value = {
                        "choices": [{"message": {"content": '{"groups":[{"id":"c1","text":"OK"}]}'}}]
                    }
                    check_llm_connection(settings)
                    complete_subtitle_groups(settings, "Return JSON.", [{"id": "c1", "text": "OK"}])
                probe, task = [call.kwargs["json"] for call in post.call_args_list]
                self.assertEqual(probe["max_completion_tokens" if official else "max_tokens"], 1)
                self.assertNotIn("max_tokens" if official else "max_completion_tokens", probe)
                self.assertNotIn("reasoning_effort", probe)
                self.assertEqual(task.get("temperature"), None if official and model == "gpt-6.3-astra" else 0.1)

    def test_llm_connection_sends_minimal_request(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="custom-model",
        )
        response = mock.Mock(status_code=200)
        response.json.return_value = {"choices": [{"message": {"content": "OK"}}]}
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.post.return_value = response

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            check_llm_connection(settings)

        session.post.assert_called_once_with(
            "https://example.com/v1/chat/completions",
            headers={"Authorization": "Bearer sk-test"},
            json={
                "model": "custom-model",
                "messages": [{"role": "user", "content": "Reply with OK."}],
                "max_tokens": 1,
            },
            timeout=(10, 30),
            allow_redirects=False,
        )
        response.json.assert_called_once_with()

    def test_llm_connection_http_errors_keep_status_without_echoing_request_details(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="test-only-key",
            base_url="https://example.com/v1",
            model="custom-model",
        )

        for status_code in (401, 403):
            with self.subTest(status_code=status_code):
                response = mock.Mock(status_code=status_code)
                response.raise_for_status.side_effect = HTTPError(
                    f"HTTP {status_code} for url: https://example.com/v1?api_key=test-only-key",
                    response=response,
                )
                session = mock.MagicMock()
                session.__enter__.return_value = session
                session.post.return_value = response

                with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
                    with self.assertRaises(LlmClientError) as context:
                        check_llm_connection(settings)

                self.assertEqual(context.exception.status_code, status_code)
                self.assertEqual(context.exception.operation, "connection test")
                self.assertIn(f"HTTP {status_code}", str(context.exception))
                self.assertNotIn("test-only-key", str(context.exception))
                self.assertNotIn("https://example.com", str(context.exception))

    def test_llm_model_listing_parses_openai_compatible_response(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="sk-test",
            base_url="https://example.com/v1",
            model="manual-model",
        )
        response = mock.Mock()
        response.json.return_value = {
            "data": [
                {"id": "model-b"},
                {"id": "model-a"},
                {"id": "model-b"},
            ]
        }
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.get.return_value = response

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            models = list_llm_models(settings)

        self.assertEqual(models, ["model-b", "model-a"])
        self.assertEqual(_models_endpoint("https://example.com/v1"), "https://example.com/v1/models")
        session.get.assert_called_once_with(
            "https://example.com/v1/models",
            headers={"Authorization": "Bearer sk-test"},
            timeout=(10, 30),
        )
        response.raise_for_status.assert_called_once_with()

    def test_llm_model_listing_http_errors_keep_status_without_echoing_request_details(self) -> None:
        settings = LlmSettings(
            provider_id="custom",
            api_key="test-only-key",
            base_url="https://example.com/v1",
            model="manual-model",
        )

        for status_code in (404, 429):
            with self.subTest(status_code=status_code):
                response = mock.Mock(status_code=status_code)
                response.raise_for_status.side_effect = HTTPError(
                    f"HTTP {status_code} for url: https://example.com/v1?api_key=test-only-key",
                    response=response,
                )
                session = mock.MagicMock()
                session.__enter__.return_value = session
                session.get.return_value = response

                with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
                    with self.assertRaises(LlmClientError) as context:
                        list_llm_models(settings)

                self.assertEqual(context.exception.status_code, status_code)
                self.assertEqual(context.exception.operation, "model list")
                self.assertIn(f"HTTP {status_code}", str(context.exception))
                self.assertNotIn("test-only-key", str(context.exception))
                self.assertNotIn("https://example.com", str(context.exception))

    def test_invalid_llm_key_never_reaches_http_headers(self) -> None:
        settings = LlmSettings("custom", "sk-demo中文", "https://example.com/v1", "demo")
        with mock.patch("maw.postprocess_llm.requests.Session") as session:
            for action in (list_llm_models, check_llm_connection):
                with self.assertRaises(LlmClientError) as caught:
                    action(settings)
                self.assertNotIn(settings.api_key, str(caught.exception))
            session.return_value.__enter__.return_value.get.assert_not_called()
            session.return_value.__enter__.return_value.post.assert_not_called()

    def test_llm_model_listing_accepts_models_name_shape_and_rejects_empty(self) -> None:
        settings = LlmSettings("custom", "sk-test", "https://example.com/v1/chat/completions", "manual-model")
        response = mock.Mock()
        response.json.return_value = {"models": [{"name": "named-model"}, "string-model"]}
        session = mock.MagicMock()
        session.__enter__.return_value = session
        session.get.return_value = response

        with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
            self.assertEqual(list_llm_models(settings), ["named-model", "string-model"])
            response.json.return_value = {"data": []}
            with self.assertRaisesRegex(LlmClientError, "model list is empty"):
                _ = list_llm_models(settings)

    def test_llm_runner_batches_large_projects_before_provider_call(self) -> None:
        project = sample_project(self.media)
        main_track(project)["segments"] = [
            {"start": index * 1000, "end": (index + 1) * 1000, "text": f"cue {index}"}
            for index in range(301)
        ]
        _ = self.project_path.write_text(json.dumps(project), encoding="utf-8")
        batches: list[list[dict[str, JsonValue]]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            batches.append(cues)
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": cue["text"]}
                for cue in cues
            )}

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="proofread",
                custom_prompt="",
            ),
            complete=complete,
        )

        self.assertEqual([len(batch) for batch in batches], [40, 40, 40, 40, 40, 40, 40, 21])
        self.assertIn("分批", "".join(result.warnings))
        self.assertIn("8 批", "".join(result.warnings))

    def test_llm_runner_splits_batches_by_input_text_length(self) -> None:
        project = sample_project(self.media)
        main_track(project)["segments"] = [
            {"start": index * 1000, "end": (index + 1) * 1000, "text": "字" * 2500}
            for index in range(3)
        ]
        _ = self.project_path.write_text(json.dumps(project), encoding="utf-8")
        batches: list[list[dict[str, JsonValue]]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            batches.append(cues)
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": cue["text"]}
                for cue in cues
            )}

        _ = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="proofread",
                custom_prompt="",
            ),
            complete=complete,
        )

        self.assertEqual([len(batch) for batch in batches], [1, 1, 1])

    def test_llm_runner_adds_batch_range_to_completion_error(self) -> None:
        project = sample_project(self.media)
        main_track(project)["segments"] = [
            {"start": index * 1000, "end": (index + 1) * 1000, "text": "字" * 3000}
            for index in range(2)
        ]
        _ = self.project_path.write_text(json.dumps(project), encoding="utf-8")

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            if cues[0]["id"] == "c0002":
                raise LlmClientError("LLM returned invalid JSON after retry: char 4408")
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": cue["text"]}
                for cue in cues
            )}

        with self.assertRaisesRegex(RuntimeError, r"第 2/2 批（c0002–c0002）处理失败：.*char 4408"):
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="proofread",
                    custom_prompt="",
                ),
                complete=complete,
            )

    def test_llm_translation_repair_preserves_provider_error_metadata(self) -> None:
        provider_error = LlmClientError(
            "LLM provider returned HTTP 401: unauthorized. This is a provider response, not a network outage.",
            category="provider_response",
            status_code=401,
            diagnostic="unauthorized",
            operation="completion",
        )
        calls = 0

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            nonlocal calls
            calls += 1
            if calls == 1:
                return {"groups": [{"id": "c0001", "text": "第一句"}]}
            raise provider_error

        with self.assertRaises(PostprocessStepError) as raised:
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="translate_en",
                    custom_prompt="",
                ),
                complete=complete,
            )

        error = raised.exception
        self.assertEqual(error.category, "provider_response")
        self.assertEqual(error.status_code, 401)
        self.assertEqual(error.diagnostic, "unauthorized")
        self.assertEqual(error.operation, "completion")
        self.assertIn("c0002", str(error))

    def test_llm_runner_reports_progress_stages(self) -> None:
        statuses: list[tuple[str, dict[str, int]]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": cue["text"]}
                for cue in cues
            )}

        _ = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="proofread",
                custom_prompt="",
            ),
            complete=complete,
            on_status=lambda key, details: statuses.append((key, dict(details))),
        )

        self.assertEqual(
            [key for key, _details in statuses],
            [
                "toolbox_status_reading",
                "toolbox_status_preparing_llm",
                "toolbox_status_llm_batch",
                "toolbox_status_llm_batch_done",
                "toolbox_status_reorganizing",
                "toolbox_status_writing",
            ],
        )
        self.assertEqual(statuses[2][1], {"current": 1, "total": 1})

    def test_llm_runner_uses_visible_task_prompt_and_keeps_custom_prompt(self) -> None:
        prompts: list[str] = []

        def complete(system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            prompts.append(system_prompt)
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": cue["text"]}
                for cue in cues
            )}

        _ = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="proofread",
                custom_prompt="保留口语表达。",
                task_prompt="只修正品牌名，不要翻译。",
            ),
            complete=complete,
        )

        self.assertEqual(len(prompts), 1)
        self.assertIn("任务：只修正品牌名，不要翻译。", prompts[0])
        self.assertIn("用户附加要求：保留口语表达。", prompts[0])

    def test_llm_translation_preserves_source_boundaries(self) -> None:
        prompts: list[str] = []

        def complete(system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            prompts.append(system_prompt)
            return {
                "groups": [
                    {"id": cues[0]["id"], "text": "The wine is delicious."},
                    {"id": cues[1]["id"], "text": "The next sentence."},
                ]
            }

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.BOTH,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        source_segments = project_segments(read_project(self.project_path))
        translated_segments = translation_segments(read_project(result.project_path))
        self.assertEqual(len(translated_segments), len(source_segments))
        self.assertEqual(
            [(segment["start"], segment["end"]) for segment in translated_segments],
            [(segment["start"], segment["end"]) for segment in source_segments],
        )
        self.assertEqual(
            [segment["text"] for segment in translated_segments],
            ["The wine is delicious.", "The next sentence."],
        )
        self.assertNotIn("items", translated_segments[0])
        self.assertEqual(translated_segments[0]["speaker"], source_segments[0]["speaker"])
        self.assertEqual(translated_segments[1]["color_group_id"], source_segments[1]["color_group_id"])
        self.assertIn("规范格式中每个 group", prompts[0])
        self.assertIn("多个 source_ids 一律无效", prompts[0])

    def test_llm_translation_prefilters_cues_already_in_target_language(self) -> None:
        # 混合语言工程翻译到中文：中文句不再发送给模型，逐字节保留（含逐词
        # 时间码）；英文句正常翻译。
        source = read_project(self.project_path)
        main_segments(source)[1]["text"] = "This line is English."
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        requested_cues: list[list[str]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            requested_cues.append([str(cue["id"]) for cue in cues])
            return {
                "groups": [
                    {"id": cue["id"], "text": f"译文 {cue['id']}"}
                    for cue in cues
                ]
            }

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.BOTH,
                operation="translate_zh",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("output mode must create a project")
        self.assertEqual(requested_cues, [["c0002"]])
        translated = translation_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in translated], ["酒很好喝", "译文 c0002"])
        self.assertEqual(
            segment_items(translated[0]),
            segment_items(project_segments(read_project(self.project_path))[0]),
        )
        self.assertIn("已是中文的字幕；这些字幕未发送给模型", "\n".join(result.warnings))

    def test_llm_translation_sends_latin_cues_when_translating_to_english(self) -> None:
        source = read_project(self.project_path)
        main_segments(source)[1]["text"] = "This line is English."
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        requested_cues: list[list[str]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            requested_cues.append([str(cue["id"]) for cue in cues])
            return {
                "groups": [
                    {"id": cue["id"], "text": f"Translation {cue['id']}"}
                    for cue in cues
                ]
            }

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        self.assertEqual(requested_cues, [["c0001", "c0002"]])
        translated = translation_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in translated], ["Translation c0001", "Translation c0002"])
        self.assertNotIn("已是英文的字幕", "\n".join(result.warnings))

    def test_llm_chinese_translation_sends_ambiguous_han_cues(self) -> None:
        # 汉字不是中文的充分证据：日/韩文工程、仅脚本推断或无来源的旧工程、
        # 无语言元数据的 SRT 都必须真的发请求并生成译文，不能全量误拦截。
        cases = (
            ("ja", "detected"), ("Japanese", "hint"), ("ko", "detected"),
            ("zh", "inferred"), ("zh", "unknown"), ("zh", None), (None, None),
        )
        for language, language_source in cases:
            with self.subTest(language=language, language_source=language_source):
                source = sample_project(self.media)
                if language is None:
                    source.pop("language")
                else:
                    main_track(source)['language'] = language
                if language_source is None:
                    source.pop("language_source")
                else:
                    main_track(source)['language_source'] = language_source
                for segment, text in zip(main_segments(source), ("今日", "東京")):
                    segment["text"] = text
                    segment.pop("items", None)
                self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                self._assert_han_cues_are_translated(project_path=self.project_path, srt_path=None)

        srt_path = self.root / "japanese.srt"
        srt_path.write_text("1\n00:00:00,100 --> 00:00:00,900\n今日\n\n2\n00:00:01,200 --> 00:00:02,200\n東京\n", encoding="utf-8")
        self._assert_han_cues_are_translated(project_path=None, srt_path=srt_path)

    def _assert_han_cues_are_translated(self, *, project_path: Path | None, srt_path: Path | None) -> None:
        requested: list[list[str]] = []

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            requested.append([str(cue["text"]) for cue in cues])
            return {"groups": [{"id": cue["id"], "text": f"译文 {cue['id']}"} for cue in cues]}

        result = run_llm_postprocess(
            LlmPostprocessRequest(project_path=project_path, srt_path=srt_path,
                                  output_mode=OutputMode.BOTH, operation="translate_zh", custom_prompt=""),
            complete=complete,
        )
        self.assertEqual(requested, [["今日", "東京"]])
        if result.project_path is None or result.srt_path is None:
            self.fail("both translation outputs must be created")
        saved = read_project(result.project_path)
        self.assertEqual([segment["text"] for segment in project_segments(saved)], ["今日", "東京"])
        translated = translation_segments(saved)
        self.assertEqual([segment["text"] for segment in translated], ["译文 c0001", "译文 c0002"])
        self.assertEqual([(segment["start"], segment["end"]) for segment in translated], [(100, 900), (1200, 2200)])
        self.assertEqual([segment["text"] for segment in project_segments(read_srt(result.srt_path))],
                         ["译文 c0001", "译文 c0002"])
        self.assertNotIn("已是中文的字幕", "\n".join(result.warnings))

    def test_llm_chinese_translation_uses_whole_input_script_evidence(self) -> None:
        # 即便错误/过期的元数据说中文，也不能跳过同一日/韩文输入里的纯汉字句。
        for foreign_text in ("これは日本語です", "ﾄｳｷｮｳ", "\U0001b001", "한국어", "한글", "\uffbe\uffc2"):
            with self.subTest(foreign_text=foreign_text):
                source = sample_project(self.media)
                main_segments(source)[0]["text"] = "今日"
                main_segments(source)[0].pop("items", None)
                main_segments(source)[1]["text"] = foreign_text
                self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                requested: list[list[str]] = []

                def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
                    requested.append([str(cue["text"]) for cue in cues])
                    return {"groups": [{"id": cue["id"], "text": "译文"} for cue in cues]}

                result = run_llm_postprocess(
                    LlmPostprocessRequest(project_path=self.project_path, srt_path=None,
                                          output_mode=OutputMode.JSON, operation="translate_zh", custom_prompt=""),
                    complete=complete,
                )
                self.assertEqual(requested, [["今日", foreign_text]])
                self.assertIsNotNone(result.project_path)

    def test_llm_translation_prefilters_with_explicit_chinese_hint_alias(self) -> None:
        source = sample_project(self.media)
        main_track(source)['language'] = "zh-Hant"
        main_track(source)['language_source'] = "hint"
        main_segments(source)[1]["text"] = "This line is English."
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        requested: list[list[str]] = []

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            requested.append([str(cue["id"]) for cue in cues])
            return {"groups": [{"id": cue["id"], "text": "译文"} for cue in cues]}

        result = run_llm_postprocess(
            LlmPostprocessRequest(project_path=self.project_path, srt_path=None,
                                  output_mode=OutputMode.JSON, operation="translate_zh", custom_prompt=""),
            complete=complete,
        )
        self.assertEqual(requested, [["c0002"]])
        if result.project_path is None:
            self.fail("project output must be created")
        self.assertEqual(project_segments(read_project(result.project_path))[0], project_segments(read_project(self.project_path))[0])

    def test_llm_translation_can_disable_target_language_prefilter(self) -> None:
        for operation in ("translate_zh", "translate_en"):
            with self.subTest(operation=operation):
                source = sample_project(self.media)
                main_segments(source)[1]["text"] = "3.5"
                main_segments(source).append({"start": 2300, "end": 2600, "text": ""})
                self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                requested: list[list[str]] = []

                def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
                    requested.append([str(cue["text"]) for cue in cues])
                    return {"groups": [{"id": cue["id"], "text": f"译文 {cue['id']}"} for cue in cues]}

                result = run_llm_postprocess(
                    LlmPostprocessRequest(project_path=self.project_path, srt_path=None,
                                          output_mode=OutputMode.JSON, operation=operation, custom_prompt="",
                                          skip_target_language=False),
                    complete=complete,
                )
                self.assertEqual(requested, [["酒很好喝", "3.5"]])
                if result.project_path is None:
                    self.fail("project output must be created")
                self.assertEqual([segment["text"] for segment in translation_segments(read_project(result.project_path))],
                                 ["译文 c0001", "译文 c0002", ""])
                self.assertNotIn("已是中文的字幕", "\n".join(result.warnings))

    def test_llm_translation_errors_when_every_cue_is_already_target_language(self) -> None:
        def complete(_prompt: str, _cues: list[dict[str, JsonValue]]) -> JsonDict:
            self.fail("no request should be sent when every cue is already in the target language")

        before = set(self.root.iterdir())
        with self.assertRaisesRegex(ValueError, "所有非空字幕已经是中文"):
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="translate_zh",
                    custom_prompt="",
                ),
                complete=complete,
            )
        self.assertEqual(set(self.root.iterdir()), before)

    def test_is_already_target_language_script_heuristics(self) -> None:
        cases: tuple[tuple[str, str, bool], ...] = (
            ("你好，世界。", "translate_zh", True),
            ("hello world", "translate_zh", False),
            ("你好 hello", "translate_zh", False),
            ("你好 hello world foo bar", "translate_zh", False),
            ("3.5", "translate_zh", True),
            ("これは日本語です", "translate_zh", False),
            ("hello Привет", "translate_zh", False),
            ("hello world", "translate_en", False),
            ("Hola como estas", "translate_en", False),
            ("你好", "translate_en", False),
            ("你好 hello", "translate_en", False),
            ("3.5", "translate_en", True),
            ("こんにちは", "translate_en", False),
        )
        for text, operation, expected in cases:
            with self.subTest(text=text, operation=operation):
                self.assertEqual(_is_already_target_language(text, operation, source_is_chinese=True), expected)
        # 缺少明确中文来源时，即便全是汉字也不能直接认作中文。
        self.assertFalse(_is_already_target_language("今日", "translate_zh"))

    def test_llm_translation_can_merge_source_and_translation_into_one_subtitle(self) -> None:
        source = read_project(self.project_path)
        source["tracks"].append({"id": "old-extension", "role": "secondary", "name": "Old", "enabled": True, "segments": []})
        source["bilingual"]["active_track_id"] = "old-extension"
        source["extensionSegments"] = [{"start": 100, "end": 900, "text": "旧版副轨"}]
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.BOTH,
                operation="translate_en",
                custom_prompt="",
                merge_bilingual=True,
            ),
            complete=lambda _prompt, _cues: {
                "groups": [
                    {"id": "c0001", "text": "The wine is delicious."},
                    {"id": "c0002", "text": "The next sentence."},
                ]
            },
        )

        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        merged = project_segments(read_project(result.project_path))
        self.assertEqual(
            [segment["text"] for segment in merged],
            ["酒很好喝", "下一句"],
        )
        saved = read_project(result.project_path)
        self.assertEqual(merged, project_segments(read_project(self.project_path)))
        self.assertEqual(extension_tracks(saved)[0]["id"], "old-extension")
        self.assertEqual([s["text"] for s in translation_segments(saved)], ["The wine is delicious.", "The next sentence."])
        self.assertEqual(merged[0]["speaker"], project_segments(read_project(self.project_path))[0]["speaker"])
        self.assertEqual(merged[1]["color_group_id"], project_segments(read_project(self.project_path))[1]["color_group_id"])
        self.assertIsNone(result.translated_srt_path)
        self.assertEqual(result.project_path.name, "clip.translate-en-bilingual.mosp")
        self.assertEqual(result.srt_path.name, "clip.translate-en-bilingual.srt")
        self.assertIn("酒很好喝\nThe wine is delicious.", result.srt_path.read_text(encoding="utf-8"))
        self.assertIn("已将原始文本和翻译文本合并", "\n".join(result.warnings))

    def test_bilingual_merge_output_names_localize_in_zh_ui(self) -> None:
        # 工具箱双语产物在 zh 界面命名 .翻译为中文.双语合一（operation 保持
        # translate_zh-bilingual 内部 ID，仅文件名显示本地化）。
        source = read_project(self.project_path)
        main_segments(source)[0]["text"] = "The wine is delicious."
        main_segments(source)[1]["text"] = "The next sentence."
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        with mock.patch.object(
            gui_config,
            "effective_config",
            return_value=SimpleNamespace(gui_lang="zh"),
        ):
            result = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.BOTH,
                    operation="translate_zh",
                    custom_prompt="",
                    merge_bilingual=True,
                ),
                complete=lambda _prompt, _cues: {
                    "groups": [
                        {"id": "c0001", "text": "红酒非常美味。"},
                        {"id": "c0002", "text": "这是下一句。"},
                    ]
                },
            )
        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        self.assertEqual(result.project_path.name, "clip.翻译为中文.双语合一.mosp")
        self.assertEqual(result.srt_path.name, "clip.翻译为中文.双语合一.srt")
        self.assertIn("红酒非常美味。\nThe wine is delicious.", result.srt_path.read_text(encoding="utf-8"))

    def test_bilingual_merge_drops_empty_cues_and_legacy_extension_segments(self) -> None:
        source = {
            "segments": [
                {"id": "main-1", "start": 0, "end": 1000, "text": "原文一"},
                {"id": "main-2", "start": 1000, "end": 2000, "text": " "},
                {"id": "main-3", "start": 2000, "end": 3000, "text": "仅原文"},
                {"id": "main-4", "start": 3000, "end": 4000, "text": ""},
            ],
            "extensionSegments": [{"start": 0, "end": 1000, "text": "旧版副轨"}],
            "multi_subtitle": {"enabled": True, "tracks": [], "bindings": []},
        }
        translated = {
            "segments": [
                {"id": "main-1", "start": 0, "end": 1000, "text": "译文一"},
                {"id": "main-2", "start": 1000, "end": 2000, "text": ""},
                {"id": "main-3", "start": 2000, "end": 3000, "text": " "},
                {"id": "main-4", "start": 3000, "end": 4000, "text": "仅译文"},
            ],
        }

        merged = merge_bilingual_project(source, translated, translation_target="zh")

        segments = project_segments(merged)
        self.assertEqual(
            [segment["text"] for segment in segments],
            ["译文一\n原文一", "仅原文", "仅译文"],
        )
        self.assertNotIn("multi_subtitle", merged)
        self.assertNotIn("extensionSegments", merged)
        rendered = render_srt(merged)
        self.assertEqual(rendered.count("-->"), 3)
        self.assertNotIn("\n\n\n", rendered)

    def test_bilingual_merge_keeps_single_copy_when_translation_equals_source(self) -> None:
        # 目标语言预过滤保留的句子（翻译与原文相同）在双语合并时不产生重复行。
        source = {
            "segments": [
                {"id": "main-1", "start": 0, "end": 1000, "text": "原文一"},
                {"id": "main-2", "start": 1000, "end": 2000, "text": "原文二"},
            ],
        }
        translated = {
            "segments": [
                {"id": "main-1", "start": 0, "end": 1000, "text": "译文一"},
                {"id": "main-2", "start": 1000, "end": 2000, "text": "原文二"},
            ],
        }

        merged = merge_bilingual_project(source, translated, translation_target="zh")

        segments = project_segments(merged)
        self.assertEqual(
            [segment["text"] for segment in segments],
            ["译文一\n原文一", "原文二"],
        )

    def test_bilingual_merge_line_order_overrides_target_default(self) -> None:
        source = {"segments": [{"id": "main-1", "start": 0, "end": 1000, "text": "原文"}]}
        translated = {"segments": [{"id": "main-1", "start": 0, "end": 1000, "text": "译文"}]}

        # 空行序跟随历史默认：中文目标译文在上，英文目标原文在上。
        self.assertEqual(
            project_segments(merge_bilingual_project(source, translated, translation_target="zh"))[0]["text"],
            "译文\n原文",
        )
        self.assertEqual(
            project_segments(merge_bilingual_project(source, translated, translation_target="en"))[0]["text"],
            "原文\n译文",
        )
        self.assertEqual(
            project_segments(merge_bilingual_project(source, translated, translation_target="zh", line_order="original_first"))[0]["text"],
            "原文\n译文",
        )
        self.assertEqual(
            project_segments(merge_bilingual_project(source, translated, translation_target="en", line_order="translation_first"))[0]["text"],
            "译文\n原文",
        )
        with self.assertRaisesRegex(ValueError, "双语行序"):
            _ = merge_bilingual_project(source, translated, translation_target="zh", line_order="sideways")

    def test_llm_translation_can_backfill_translations_into_one_subtitle(self) -> None:
        # 回填模式：7中3英 → 翻译成中文 → 单条 10 句全中文（这里等价的最小
        # 用例：中文句逐字节保留并保留逐词时间码，英文句替换为译文）。
        source = read_project(self.project_path)
        main_segments(source)[1]["text"] = "This line is English."
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.BOTH,
                operation="translate_zh",
                custom_prompt="",
                embed_translations=True,
            ),
            complete=lambda _prompt, cues: {
                "groups": [
                    {"id": cue["id"], "text": f"译文 {cue['id']}"}
                    for cue in cues
                ]
            },
        )

        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        embedded = project_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in embedded], ["酒很好喝", "译文 c0002"])
        self.assertEqual(
            segment_items(embedded[0]),
            segment_items(project_segments(read_project(self.project_path))[0]),
        )
        self.assertTrue(all("items" not in segment for segment in embedded[1:]))
        self.assertNotIn("multi_subtitle", read_project(result.project_path))
        self.assertEqual(result.project_path.name, "clip.translate-zh-backfill.mosp")
        self.assertEqual(result.srt_path.name, "clip.translate-zh-backfill.srt")
        self.assertIn("已将翻译结果回填进原字幕", "\n".join(result.warnings))
        self.assertIn("已是中文的字幕", "\n".join(result.warnings))

    def test_llm_translation_backfill_output_names_localize_in_zh_ui(self) -> None:
        source = read_project(self.project_path)
        main_segments(source)[1]["text"] = "This line is English."
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        with mock.patch.object(
            gui_config,
            "effective_config",
            return_value=SimpleNamespace(gui_lang="zh"),
        ):
            result = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.SRT,
                    operation="translate_zh",
                    custom_prompt="",
                    embed_translations=True,
                ),
                complete=lambda _prompt, cues: {
                    "groups": [
                        {"id": cue["id"], "text": f"译文 {cue['id']}"}
                        for cue in cues
                    ]
                },
            )

        self.assertIsNotNone(result.srt_path)
        self.assertEqual(result.srt_path.name, "clip.翻译为中文.回填.srt")

    def test_llm_translation_majority_backfill_outputs_normal_translation(self) -> None:
        result = run_llm_postprocess(
            LlmPostprocessRequest(project_path=self.project_path, srt_path=None,
                output_mode=OutputMode.BOTH, operation="translate_en", custom_prompt="",
                embed_translations=True, generate_comparison=True),
            complete=lambda _prompt, cues: {"groups": [{"id": cue["id"], "text": f"Translation {cue['id']}"} for cue in cues]},
        )
        self.assertNotIn("backfill", result.project_path.name)
        self.assertEqual([segment["text"] for segment in translation_segments(read_project(result.project_path))], ["Translation c0001", "Translation c0002"])
        self.assertTrue(result.comparison_path.is_file())
        self.assertIn("2/2", "\n".join(result.warnings))
        self.assertIn("请关闭回填", "\n".join(result.warnings))

    def test_llm_translation_rejects_merge_bilingual_and_backfill_together(self) -> None:
        with self.assertRaisesRegex(ValueError, "不能同时启用"):
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="translate_zh",
                    custom_prompt="",
                    merge_bilingual=True,
                    embed_translations=True,
                ),
                complete=lambda _prompt, _cues: self.fail("互斥选项不应请求翻译模型"),
            )

    def test_bilingual_project_output_retranslates_main_into_the_same_secondary_track(self) -> None:
        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.BOTH,
                operation="translate_en",
                custom_prompt="",
                merge_bilingual=True,
            ),
            complete=lambda _prompt, cues: {
                "groups": [{"id": cue["id"], "text": f"Translation {cue['id']}"} for cue in cues]
            },
        )

        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        self.assertEqual(result.project_path.name, "clip.translate-en-bilingual.mosp")
        self.assertEqual(result.srt_path.name, "clip.translate-en-bilingual.srt")
        requested = []
        def complete(_prompt, cues):
            requested.extend(row['text'] for row in cues)
            return {"groups": [{"id": row["id"], "text": f"New {row['id']}"} for row in cues]}
        repeated = run_llm_postprocess(LlmPostprocessRequest(
            result.project_path, None, OutputMode.JSON, "translate_zh", "", skip_target_language=False,
        ), complete=complete)
        saved = read_project(repeated.project_path)
        self.assertEqual(requested, ["酒很好喝", "下一句"])
        self.assertEqual(main_segments(saved), main_segments(read_project(self.project_path)))
        self.assertEqual(len(extension_tracks(saved)), 1)
        self.assertEqual(extension_tracks(saved)[0]["id"], extension_tracks(read_project(result.project_path))[0]["id"])
        self.assertEqual([s["text"] for s in translation_segments(saved)], ["New c0001", "New c0002"])

    def test_bilingual_srt_input_blocks_retranslation_and_marks_bilingual_suffix(self) -> None:
        source_srt = self.root / "captions.srt"
        source_srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n原文\n",
            encoding="utf-8",
        )
        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=None,
                srt_path=source_srt,
                output_mode=OutputMode.BOTH,
                operation="translate_en",
                custom_prompt="",
                media_path=self.media,
                merge_bilingual=True,
            ),
            complete=lambda _prompt, cues: {
                "groups": [{"id": cue["id"], "text": "Translation"} for cue in cues]
            },
        )

        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        self.assertEqual(result.project_path.name, "captions.translate-en-bilingual.mosp")
        self.assertEqual(result.srt_path.name, "captions.translate-en-bilingual.srt")
        with self.assertRaisesRegex(ValueError, "双语字幕命名规则"):
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=None,
                    srt_path=result.srt_path,
                    output_mode=OutputMode.SRT,
                    operation="translate_zh",
                    custom_prompt="",
                ),
                complete=lambda _prompt, _cues: self.fail("bilingual SRT must not be translated again"),
            )

    def test_bilingual_marker_does_not_match_a_longer_filename_token(self) -> None:
        source = self.root / "captions.bilingualish.srt"
        source.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n原文\n",
            encoding="utf-8",
        )

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=None,
                srt_path=source,
                output_mode=OutputMode.SRT,
                operation="translate_en",
                custom_prompt="",
                merge_bilingual=True,
            ),
            complete=lambda _prompt, cues: {
                "groups": [{"id": cue["id"], "text": "Translation"} for cue in cues]
            },
        )

        self.assertIsNotNone(result.srt_path)
        self.assertEqual(result.srt_path.name, "captions.bilingualish.translate-en-bilingual.srt")

    def test_llm_chinese_translation_is_first_when_bilingual_subtitles_are_merged(self) -> None:
        source = read_project(self.project_path)
        main_segments(source)[0]["text"] = "The wine is delicious."
        main_segments(source)[1]["text"] = "The next sentence."
        self.project_path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_zh",
                custom_prompt="",
                merge_bilingual=True,
            ),
            complete=lambda _prompt, _cues: {
                "groups": [
                    {"id": "c0001", "text": "酒很好喝"},
                    {"id": "c0002", "text": "下一句"},
                ]
            },
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        merged = project_segments(read_project(result.project_path))
        self.assertEqual(
            [segment["text"] for segment in merged],
            ["The wine is delicious.", "The next sentence."],
        )
        saved = read_project(result.project_path)
        self.assertEqual([s["text"] for s in translation_segments(saved)], ["酒很好喝", "下一句"])

    def test_llm_translation_does_not_write_when_every_group_is_invalid(self) -> None:
        def complete(_system_prompt: str, _cues: list[dict[str, JsonValue]]) -> JsonDict:
            return {"groups": [{"source_ids": ["c0001", "c0002"], "text": "Merged translation"}]}

        before = {path for path in self.root.iterdir() if not path.name.endswith(".md")}
        with self.assertRaisesRegex(ValueError, "没有生成可用字幕") as raised:
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="translate_en",
                    custom_prompt="",
                ),
                complete=complete,
            )
        self.assertIn("c0001", str(raised.exception))
        self.assertIn("c0002", str(raised.exception))
        self.assertEqual({path for path in self.root.iterdir() if not path.name.endswith(".md")}, before)

    def test_llm_translation_retries_only_omitted_cues_before_writing(self) -> None:
        calls: list[list[str]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            calls.append([str(cue["id"]) for cue in cues])
            if len(calls) == 1:
                return {
                    "groups": [
                        {"id": "c0001", "text": ""},
                        {"id": "c0002", "text": "Keep this line."},
                    ]
                }
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": "Translate this line."}
                for cue in cues
            )}

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.BOTH,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        segments = translation_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in segments], ["Translate this line.", "Keep this line."])
        self.assertEqual(calls, [["c0001", "c0002"], ["c0001"]])

    def test_llm_translation_accepts_single_source_id_groups_without_retry(self) -> None:
        calls: list[list[str]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            calls.append([str(cue["id"]) for cue in cues])
            return {
                "groups": [
                    {"source_ids": [cue["id"]], "text": f"Translation {cue['id']}"}
                    for cue in cues
                ]
            }

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        segments = translation_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in segments], ["Translation c0001", "Translation c0002"])
        self.assertEqual(calls, [["c0001", "c0002"]])

    def test_llm_translation_accepts_mixed_id_and_single_source_ids(self) -> None:
        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=lambda _prompt, _cues: {
                "groups": [
                    {"id": "c0001", "text": "First line."},
                    {"source_ids": ["c0002"], "text": "Second line."},
                ]
            },
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        segments = translation_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in segments], ["First line.", "Second line."])

    def test_llm_translation_repairs_duplicate_id(self) -> None:
        calls: list[list[str]] = []

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            ids = [str(cue["id"]) for cue in cues]
            calls.append(ids)
            if len(calls) == 1:
                return {
                    "groups": [
                        {"id": "c0001", "text": "First line."},
                        {"id": "c0001", "text": "Duplicate line."},
                        {"id": "c0002", "text": "Second line."},
                    ]
                }
            return {"groups": [{"id": "c0001", "text": "Repaired first line."}]}

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        segments = translation_segments(read_project(result.project_path))
        self.assertEqual(
            [segment["text"] for segment in segments],
            ["Repaired first line.", "Second line."],
        )
        self.assertEqual(calls, [["c0001", "c0002"], ["c0001"]])

    def test_llm_translation_repairs_unknown_id_as_a_missing_expected_id(self) -> None:
        calls: list[list[str]] = []

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            ids = [str(cue["id"]) for cue in cues]
            calls.append(ids)
            if len(calls) == 1:
                return {
                    "groups": [
                        {"id": "c0001", "text": "First line."},
                        {"id": "c9999", "text": "Unknown line."},
                    ]
                }
            return {"groups": [{"id": "c0002", "text": "Repaired second line."}]}

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        segments = translation_segments(read_project(result.project_path))
        self.assertEqual(
            [segment["text"] for segment in segments],
            ["First line.", "Repaired second line."],
        )
        self.assertEqual(calls, [["c0001", "c0002"], ["c0002"]])

    def test_llm_translation_adaptively_splits_merged_model_reply(self) -> None:
        calls: list[list[str]] = []

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            ids = [str(cue["id"]) for cue in cues]
            calls.append(ids)
            if len(cues) > 1:
                return {"groups": [{"source_ids": list[JsonValue](ids), "text": "Merged translation"}]}
            return {"groups": [{"id": cues[0]["id"], "text": f"Translation {cues[0]['id']}"}]}

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        segments = translation_segments(read_project(result.project_path))
        self.assertEqual([segment["text"] for segment in segments], ["Translation c0001", "Translation c0002"])
        self.assertEqual(calls, [["c0001", "c0002"], ["c0001"], ["c0002"]])

    def test_llm_translation_preserves_blank_cues_without_sending_them_to_model(self) -> None:
        project = sample_project(self.media)
        blank_segment: JsonDict = {
            "start": 950,
            "end": 960,
            "text": " ",
            "items": [{"start": 950, "end": 960, "text": " "}],
        }
        main_track(project)["segments"] = [project_segments(project)[0], blank_segment, project_segments(project)[1]]
        _ = self.project_path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        calls: list[list[str]] = []

        def complete(_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            calls.append([str(cue["id"]) for cue in cues])
            return {"groups": [
                {"id": cue["id"], "text": f"Translated {cue['id']}"}
                for cue in cues
            ]}

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="translate_en",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None:
            self.fail("JSON output mode must create a project")
        segments = translation_segments(read_project(result.project_path))
        self.assertEqual(calls, [["c0001", "c0003"]])
        self.assertEqual([segment["text"] for segment in segments], [
            "Translated c0001", " ", "Translated c0003",
        ])
        self.assertEqual(segment_items(segments[1]), blank_segment["items"])
        self.assertIn("原样保留 1 条空字幕", "\n".join(result.warnings))

    def test_llm_translation_rejects_an_all_blank_project_before_calling_model(self) -> None:
        project = sample_project(self.media)
        main_track(project)["segments"] = [{"start": 100, "end": 110, "text": " "}]
        _ = self.project_path.write_text(json.dumps(project), encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "没有可翻译的非空字幕"):
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="translate_en",
                    custom_prompt="",
                ),
                complete=lambda _prompt, _cues: self.fail("空工程不应请求翻译模型"),
            )

    def test_llm_translation_rejects_a_previous_translation_as_input(self) -> None:
        translated_path = self.root / "source.translate-en.mosp"
        translated_path.write_text(json.dumps(sample_project(self.media), ensure_ascii=False), encoding="utf-8")

        with self.assertRaisesRegex(ValueError, "请选择最初的原字幕工程"):
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=translated_path,
                    srt_path=None,
                    output_mode=OutputMode.JSON,
                    operation="translate_en",
                    custom_prompt="",
                ),
                complete=lambda _prompt, _cues: {"groups": []},
            )

    def test_llm_translation_rejects_chinese_named_previous_translation_as_input(self) -> None:
        # zh 界面产出的 .翻译为中文 / .翻译为英文 命名再次翻译时同样被拦截，
        # 含本地化组合标记（.双语合一 / .整合）的新命名。
        for name, operation in (
            ("source.翻译为中文.mosp", "translate_zh"),
            ("source.翻译为中文.bilingual.mosp", "translate_zh"),
            ("source.翻译为中文.双语合一.mosp", "translate_zh"),
            ("source.翻译为中文.整合.mosp", "translate_zh"),
            ("source.翻译为中文.回填.mosp", "translate_zh"),
            ("source.翻译为英文.mosp", "translate_en"),
            ("source.翻译为中文.combined.mosp", "translate_zh"),
            ("source.translate-zh-backfill.mosp", "translate_zh"),
        ):
            with self.subTest(name=name):
                translated_path = self.root / name
                translated_path.write_text(json.dumps(sample_project(self.media), ensure_ascii=False), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "请选择最初的原字幕工程"):
                    _ = run_llm_postprocess(
                        LlmPostprocessRequest(
                            project_path=translated_path,
                            srt_path=None,
                            output_mode=OutputMode.JSON,
                            operation=operation,
                            custom_prompt="",
                        ),
                        complete=lambda _prompt, _cues: self.fail("已翻译文件不应再请求翻译模型"),
                    )

    def test_llm_translation_guard_blocks_localized_bilingual_marker_for_any_target(self) -> None:
        # 双语合一标记（本地化 zh 命名）与旧 bilingual 标记一样，在任意翻译方向
        # 都触发「双语字幕命名规则」拦截（不依赖目标语言段）。
        for name, operation in (
            ("source.翻译为中文.双语合一.mosp", "translate_zh"),
            ("source.翻译为中文.双语合一.mosp", "translate_en"),
            ("source.翻译为英文.双语合一.mosp", "translate_zh"),
            ("source.translate-zh.bilingual.mosp", "translate_en"),
        ):
            with self.subTest(name=name):
                translated_path = self.root / name
                translated_path.write_text(json.dumps(sample_project(self.media), ensure_ascii=False), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "双语字幕命名规则"):
                    _ = run_llm_postprocess(
                        LlmPostprocessRequest(
                            project_path=translated_path,
                            srt_path=None,
                            output_mode=OutputMode.JSON,
                            operation=operation,
                            custom_prompt="",
                        ),
                        complete=lambda _prompt, _cues: self.fail("双语产物不应再请求翻译模型"),
                    )

    def test_llm_translation_guard_also_matches_old_english_names_in_zh_interface(self) -> None:
        # 旧英文命名（历史 / 他人分享）在任意界面下对同方向翻译都被拦截：
        # .translate-zh 纯段与带 bilingual 组合变体。
        for name, operation in (
            ("source.translate-zh.mosp", "translate_zh"),
            ("source.translate-zh.bilingual.mosp", "translate_zh"),
        ):
            with self.subTest(name=name):
                translated_path = self.root / name
                translated_path.write_text(json.dumps(sample_project(self.media), ensure_ascii=False), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "请选择最初的原字幕工程"):
                    _ = run_llm_postprocess(
                        LlmPostprocessRequest(
                            project_path=translated_path,
                            srt_path=None,
                            output_mode=OutputMode.JSON,
                            operation=operation,
                            custom_prompt="",
                        ),
                        complete=lambda _prompt, _cues: self.fail("旧英文命名的已翻译文件也应被拦截"),
                    )

    def test_llm_translation_does_not_write_partial_output_after_missing_cue_retries(self) -> None:
        before = {path for path in self.root.iterdir() if not path.name.endswith(".md")}

        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": cue["text"]}
                for cue in cues[:-1]
            )}

        with self.assertRaisesRegex(ValueError, "翻译结果仍有遗漏，未写出输出产物") as raised:
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.BOTH,
                    operation="translate_en",
                    custom_prompt="",
                ),
                complete=complete,
            )
        self.assertIn("c0002", str(raised.exception))
        self.assertEqual({path for path in self.root.iterdir() if not path.name.endswith(".md")}, before)

    def test_llm_translation_all_failure_has_a_bounded_repair_budget(self) -> None:
        project = sample_project(self.media)
        main_track(project)["segments"] = list[JsonValue](
            {
                "start": index * 1000,
                "end": (index + 1) * 1000,
                "text": f"第 {index + 1} 句",
            }
            for index in range(40)
        )
        _ = self.project_path.write_text(json.dumps(project), encoding="utf-8")
        calls = 0

        def complete(_prompt: str, _cues: list[dict[str, JsonValue]]) -> JsonDict:
            nonlocal calls
            calls += 1
            return {"groups": []}

        before = {path for path in self.root.iterdir() if not path.name.endswith(".md")}
        with self.assertRaisesRegex(ValueError, "翻译补救请求已达到上限") as raised:
            _ = run_llm_postprocess(
                LlmPostprocessRequest(
                    project_path=self.project_path,
                    srt_path=None,
                    output_mode=OutputMode.BOTH,
                    operation="translate_en",
                    custom_prompt="",
                ),
                complete=complete,
            )

        self.assertEqual(calls, 1 + MAX_TRANSLATION_REPAIR_REQUESTS_PER_BATCH)
        self.assertIn("c0001", str(raised.exception))
        self.assertIn("c0040", str(raised.exception))
        self.assertEqual({path for path in self.root.iterdir() if not path.name.endswith(".md")}, before)

    def test_llm_custom_operation_has_no_preset_task_prompt(self) -> None:
        prompts: list[str] = []

        def complete(system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            prompts.append(system_prompt)
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": cue["text"]}
                for cue in cues
            )}

        _ = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.JSON,
                operation="custom",
                custom_prompt="只保留口语表达。",
                task_prompt="",
            ),
            complete=complete,
        )

        self.assertEqual(len(prompts), 1)
        self.assertNotIn("\n任务：", prompts[0])
        self.assertIn("用户附加要求：只保留口语表达。", prompts[0])

    def test_llm_runner_writes_project_and_matching_srt(self) -> None:
        def complete(_system_prompt: str, cues: list[dict[str, JsonValue]]) -> JsonDict:
            return {"groups": list[JsonValue](
                {"id": cue["id"], "text": f"校对：{cue['text']}"}
                for cue in cues
            )}

        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.project_path,
                srt_path=None,
                output_mode=OutputMode.BOTH,
                operation="proofread",
                custom_prompt="",
            ),
            complete=complete,
        )

        if result.project_path is None or result.srt_path is None:
            self.fail("both output mode must create project and SRT files")
        segments = project_segments(read_project(result.project_path))
        self.assertEqual(segments[0]["text"], "校对：酒很好喝")
        self.assertIn("校对：酒很好喝", result.srt_path.read_text(encoding="utf-8"))
        self.assertEqual(segments[0]["start"], 100)


@final
class FfconcatTests(unittest.TestCase):
    temp_dir: tempfile.TemporaryDirectory[str]
    root: Path
    media: Path
    concat: Path

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.media = self.root / "clip.mp4"
        _ = self.media.write_bytes(b"media")
        # 媒体工具产物后缀断言按英文原样运行，隔离真实 .env 的界面语言
        lang_patcher = mock.patch("maw.output_naming.resolve_lang", return_value="en")
        lang_patcher.start()
        self.addCleanup(lang_patcher.stop)
        self.concat = self.root / "clip_gap-removed.ffconcat"
        normalized = self.media.as_posix().replace("'", "'\\''")
        concat_text = "".join(
            (
                f"ffconcat version 1.0\nfile '{normalized}'\ninpoint 0.100\noutpoint 0.900\n",
                f"file '{normalized}'\ninpoint 1.200\noutpoint 2.200\n",
            )
        )
        _ = self.concat.write_text(
            concat_text,
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_ffconcat_accepts_only_configured_media_and_known_directives(self) -> None:
        parse_ffconcat(self.concat, self.media)

        outside = self.root / "other.mp4"
        _ = outside.write_bytes(b"media")
        _ = self.concat.write_text(
            f"ffconcat version 1.0\nfile '{outside.as_posix()}'\n",
            encoding="utf-8",
        )
        with self.assertRaises(ValueError):
            _ = parse_ffconcat(self.concat, self.media)

        _ = self.concat.write_text(
            "ffconcat version 1.0\noption protocol_whitelist file,http\n",
            encoding="utf-8",
        )
        with self.assertRaises(ValueError):
            _ = parse_ffconcat(self.concat, self.media)

    def test_ffconcat_rebuild_uses_argument_vector_and_suffixed_output(self) -> None:
        completed = mock.Mock(returncode=0, stderr="")

        def create_output(command: list[str], **_kwargs: object) -> mock.Mock:
            _ = Path(command[-1]).write_bytes(b"rebuilt")
            return completed

        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", side_effect=create_output) as run:
            result = run_ffconcat_rebuild(
                FfconcatRequest(media_path=self.media, ffconcat_path=self.concat),
                ffmpeg_path=Path("ffmpeg"),
            )

        command = run.call_args.args[0]
        self.assertIsInstance(command, list)
        self.assertIn("-safe", command)
        self.assertIn(str(self.concat.resolve()), command)
        self.assertEqual(result.media_path.name, "clip.gap-removed.mp4")

    def test_ffconcat_output_suffix_localizes_for_chinese_ui(self) -> None:
        """中文界面下媒体重组产物后缀为「去空隙」。"""
        completed = mock.Mock(returncode=0, stderr="")

        def create_output(command: list[str], **_kwargs: object) -> mock.Mock:
            _ = Path(command[-1]).write_bytes(b"rebuilt")
            return completed

        with (
            mock.patch("maw.output_naming.resolve_lang", return_value="zh"),
            mock.patch("maw.postprocess_ffmpeg.subprocess.run", side_effect=create_output),
        ):
            result = run_ffconcat_rebuild(
                FfconcatRequest(media_path=self.media, ffconcat_path=self.concat),
                ffmpeg_path=Path("ffmpeg"),
            )

        self.assertEqual(result.media_path.name, "clip.去空隙.mp4")

    def test_ffconcat_rebuild_rejects_success_without_output_file(self) -> None:
        completed = mock.Mock(returncode=0, stderr="")

        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=completed):
            with self.assertRaisesRegex(RuntimeError, "did not produce"):
                _ = run_ffconcat_rebuild(
                    FfconcatRequest(media_path=self.media, ffconcat_path=self.concat),
                    ffmpeg_path=Path("ffmpeg"),
                )

    def test_ffconcat_timeout_removes_partial_output_and_returns_domain_error(self) -> None:
        def timeout(command: list[str], **_kwargs: object) -> None:
            _ = Path(command[-1]).write_bytes(b"partial")
            raise subprocess.TimeoutExpired(command, 86_400)

        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", side_effect=timeout):
            with self.assertRaisesRegex(RuntimeError, "timed out"):
                _ = run_ffconcat_rebuild(
                    FfconcatRequest(media_path=self.media, ffconcat_path=self.concat),
                    ffmpeg_path=Path("ffmpeg"),
                )

        self.assertFalse((self.root / "clip.gap-removed.part.mp4").exists())


@final
class MediaToolTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.media = self.root / "clip.mp4"
        self.subtitle = self.root / "clip.srt"
        _ = self.media.write_bytes(b"media")
        _ = self.subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
        # 媒体工具产物后缀断言按英文原样运行，隔离真实 .env 的界面语言
        lang_patcher = mock.patch("maw.output_naming.resolve_lang", return_value="en")
        lang_patcher.start()
        self.addCleanup(lang_patcher.stop)
        # 烧录 PlayRes 的视频探测统一打桩：单测不真实调用 ffprobe，默认走
        # 1080p 回退；需要具体分辨率的测试在用例内自行覆盖此桩。
        probe_patcher = mock.patch("maw.postprocess_ffmpeg.probe_video_fps", return_value=None)
        probe_patcher.start()
        self.addCleanup(probe_patcher.stop)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    @staticmethod
    def _fake_process(command: list[str], **_kwargs: object):
        class FakeProcess:
            pid = None

            def __init__(self) -> None:
                self.stdout = StringIO("out_time_ms=100000\nprogress=end\n")
                self.stderr = StringIO("")

            def poll(self) -> int:
                return 0

            def wait(self) -> int:
                return 0

        process = FakeProcess()
        output = Path(command[-1])
        if output.suffix.lower() == ".ass":
            _ = output.write_text(
                "[Script Info]\n"
                "ScriptType: v4.00+\n"
                "PlayResX: 384\n"
                "PlayResY: 288\n\n"
                "[V4+ Styles]\n"
                "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
                "Style: Default,Arial,16,&Hffffff,&Hffffff,&H0,&H0,0,0,0,0,100,100,0,0,1,1,0,2,10,10,10,1\n\n"
                "[Events]\n"
                "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
                "Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,你好\n",
                encoding="utf-8",
            )
        else:
            _ = output.write_bytes(b"encoded")
        return process

    def test_probe_audio_tracks_parses_stream_metadata_and_default_flag(self) -> None:
        completed = mock.Mock(
            returncode=0,
            stderr="",
            stdout=json.dumps({
                "streams": [
                    {"index": 1, "codec_name": "aac", "channels": 2, "sample_rate": "48000", "tags": {"language": "zh", "title": "中文"}, "disposition": {"default": 1}},
                    {"index": 2, "codec_name": "aac", "channels": 2, "sample_rate": "44100", "tags": {"language": "en", "name": "Voice"}, "disposition": {"default": 0}},
                ],
            }),
        )

        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=completed) as run:
            tracks = probe_audio_tracks(self.media, ffprobe_path=Path("ffprobe"))

        self.assertEqual(tracks, (
            AudioTrack(0, 1, "aac", 2, 48000, "zh", "中文", True),
            AudioTrack(1, 2, "aac", 2, 44100, "en", "Voice", False),
        ))
        command = run.call_args.args[0]
        self.assertIn("-select_streams", command)
        self.assertIn("a", command)
        self.assertIn(
            "stream=index,codec_name,channels,sample_rate:stream_tags=language,title,name,handler_name:stream_disposition=default",
            command,
        )
        self.assertIn(str(self.media.resolve()), command)

    def test_probe_audio_tracks_falls_back_from_title_to_name_and_handler_name(self) -> None:
        completed = mock.Mock(
            returncode=0,
            stderr="",
            stdout=json.dumps({
                "streams": [
                    {"index": 1, "tags": {"name": "Mix"}, "disposition": {"default": 1}},
                    {"index": 2, "tags": {"handler_name": "OriginSound"}, "disposition": {"default": 0}},
                ],
            }),
        )

        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=completed):
            tracks = probe_audio_tracks(self.media, ffprobe_path=Path("ffprobe"))

        self.assertEqual([track.title for track in tracks], ["Mix", "OriginSound"])

    def test_probe_empty_tracks_require_valid_metadata_not_failure_or_corruption(self) -> None:
        completed = mock.Mock(returncode=0, stderr="", stdout=json.dumps({"streams": []}))
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=completed) as run:
            self.assertEqual(probe_audio_tracks(self.media, ffprobe_path=Path("ffprobe")), ())
        run.assert_called_once()
        for payload in ({}, [], {"streams": None}, {"streams": [None]},
                        {"streams": [{"codec_name": "aac"}]}, {"streams": [{"index": -1}]},
                        {"streams": [{"index": True}]}, {"streams": [{"index": 1}, None]}):
            with self.subTest(payload=payload):
                completed.stdout = json.dumps(payload)
                with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=completed):
                    with self.assertRaises(MediaToolError):
                        probe_audio_tracks(self.media, ffprobe_path=Path("ffprobe"))
        completed.returncode = 1
        completed.stdout = json.dumps({"streams": []})
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=completed):
            with self.assertRaises(MediaToolError):
                probe_audio_tracks(self.media, ffprobe_path=Path("ffprobe"))

    def test_burn_subtitles_reencodes_to_new_mp4_and_uses_subtitles_filter(self) -> None:
        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

        convert_command = popen.call_args_list[0].args[0]
        command = popen.call_args_list[-1].args[0]
        self.assertIn("-c:s", convert_command)
        self.assertIn("ass", convert_command)
        self.assertIn("-vf", command)
        self.assertIn("ass=filename='.clip.maw-burn-", command[command.index("-vf") + 1])
        self.assertNotIn("clip.srt'", command[command.index("-vf") + 1])
        self.assertIn("libx264", command)
        self.assertEqual(command[command.index("-preset") + 1], "medium")
        self.assertEqual(command[command.index("-crf") + 1], "21")
        self.assertEqual(command[command.index("-b:a") + 1], "192k")
        self.assertEqual(len(popen.call_args_list), 2)
        self.assertFalse(list(self.root.glob(".*.ass")))
        self.assertEqual(result.media_path.name, "clip.subtitled.mp4")
        self.assertTrue(result.media_path.read_bytes())
        self.assertEqual(self.media.read_bytes(), b"media")

    def test_burn_subtitles_exports_project_input_to_temporary_ass(self) -> None:
        project = self.root / "demo.mosp"
        _ = project.write_text(json.dumps({
            "segments": [{"id": "a", "start": 0, "end": 1500, "text": "工程字幕"}],
            "preview": {"subtitle": {"x": 0, "y": 0, "width": 1, "height": 1, "font_family": "yahei", "font_size": 20, "color": "#123456"}},
        }), encoding="utf-8")
        captured: dict[str, object] = {}
        real_render = render_project_ass

        def record_render(document: object, *, title: str, play_resolution: tuple[int, int]) -> str:
            captured["title"] = title
            captured["play_resolution"] = play_resolution
            return real_render(document, title=title, play_resolution=play_resolution)  # type: ignore[arg-type]

        # probe 返回 4K：工程导出的 PlayRes/字号按 3840×2160 换算（20×4×2=160）。
        with mock.patch(
            "maw.postprocess_ffmpeg.probe_video_fps",
            return_value={"video_width": 3840, "video_height": 2160},
        ), mock.patch(
            "maw.postprocess_ffmpeg.render_project_ass", side_effect=record_render,
        ), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=project, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

        # 工程输入不走 FFmpeg 字幕转换，只有一次烧录调用。
        self.assertEqual(len(popen.call_args_list), 1)
        command = popen.call_args_list[-1].args[0]
        self.assertIn("ass=filename='.demo.maw-burn-", command[command.index("-vf") + 1])
        self.assertEqual(captured["title"], "demo")
        self.assertEqual(captured["play_resolution"], (3840, 2160))
        self.assertFalse(list(self.root.glob(".*.ass")))
        # 匹配渲染端规范化路径（Windows TEMP 8.3 别名 / macOS /var 符号链接）。
        self.assertEqual(result.subtitle_path, project.resolve())
        self.assertEqual(result.media_path.name, "clip.subtitled.mp4")

    def test_burn_subtitles_rejects_invalid_project_input(self) -> None:
        project = self.root / "broken.mosp"
        _ = project.write_text("{broken", encoding="utf-8")
        with mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ) as popen:
            with self.assertRaises(MediaToolError) as ctx:
                run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=project, video_encoder="cpu"),
                    ffmpeg_path=Path("ffmpeg"),
                )
        self.assertEqual(popen.call_args_list, [])
        self.assertIn("JSON", str(ctx.exception))
        self.assertFalse(list(self.root.glob(".*.ass")))

    def test_burn_subtitles_removes_project_ass_after_failed_write(self) -> None:
        project = self.root / "demo.mosp"
        project.write_text(json.dumps({
            "segments": [{"start": 0, "end": 1500, "text": "工程字幕"}],
        }), encoding="utf-8")
        real_fdopen = os.fdopen

        class FailedWrite:
            def __init__(self, handle: TextIO) -> None:
                self.handle = handle

            def __enter__(self) -> FailedWrite:
                return self

            def __exit__(self, *_args: object) -> None:
                self.handle.close()

            def write(self, _content: str) -> None:
                raise OSError("write failed")

        def failing_fdopen(descriptor: int, mode: str, *, encoding: str, newline: str) -> FailedWrite:
            return FailedWrite(real_fdopen(descriptor, mode, encoding=encoding, newline=newline))

        with mock.patch("maw.postprocess_ffmpeg.os.fdopen", side_effect=failing_fdopen), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ) as popen:
            with self.assertRaisesRegex(MediaToolError, "无法创建临时 ASS 字幕"):
                run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=project, video_encoder="cpu"),
                    ffmpeg_path=Path("ffmpeg"),
                )
        self.assertEqual(popen.call_args_list, [])
        self.assertFalse(list(self.root.glob(".*.ass")))

    def test_burn_subtitles_rewrites_converted_ass_to_video_playres(self) -> None:
        rewritten: list[str] = []
        real_rewrite = _rewrite_ass_default_style

        def record_rewrite(ass_path: Path, srt_style: Mapping[str, object] | None, **kwargs: object) -> None:
            real_rewrite(ass_path, srt_style, **kwargs)
            rewritten.append(ass_path.read_text(encoding="utf-8"))

        # probe 返回 4K 视频尺寸：PlayRes 归一到 3840×2160，库字号 86（1080p
        # 参考）按高度等比换算为 172，与编辑器预览同一约定。
        with mock.patch(
            "maw.postprocess_ffmpeg.probe_video_fps",
            return_value={"video_width": 3840, "video_height": 2160},
        ), mock.patch(
            "maw.postprocess_ffmpeg._rewrite_ass_default_style", side_effect=record_rewrite,
        ), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ):
            _ = run_burn_subtitles(
                BurnSubtitleRequest(
                    media_path=self.media,
                    subtitle_path=self.subtitle,
                    srt_style={"fontName": "Microsoft YaHei", "fontSize": 86},
                    video_encoder="cpu",
                ),
                ffmpeg_path=Path("ffmpeg"),
            )

        self.assertEqual(len(rewritten), 1)
        self.assertIn("PlayResX: 3840", rewritten[0])
        self.assertIn("PlayResY: 2160", rewritten[0])
        self.assertIn("Style: Default,Microsoft YaHei,172,", rewritten[0])

    def test_burn_subtitles_falls_back_to_1080p_playres_without_probe(self) -> None:
        rewritten: list[str] = []
        real_rewrite = _rewrite_ass_default_style

        def record_rewrite(ass_path: Path, srt_style: Mapping[str, object] | None, **kwargs: object) -> None:
            real_rewrite(ass_path, srt_style, **kwargs)
            rewritten.append(ass_path.read_text(encoding="utf-8"))

        # setUp 默认把 probe_video_fps 打桩为 None：ffprobe 缺失或探测失败时
        # 回退 1080p 参考坐标系，库字号不缩放。
        with mock.patch(
            "maw.postprocess_ffmpeg._rewrite_ass_default_style", side_effect=record_rewrite,
        ), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ):
            _ = run_burn_subtitles(
                BurnSubtitleRequest(
                    media_path=self.media,
                    subtitle_path=self.subtitle,
                    srt_style={"fontName": "Microsoft YaHei", "fontSize": 86},
                    video_encoder="cpu",
                ),
                ffmpeg_path=Path("ffmpeg"),
            )

        self.assertEqual(len(rewritten), 1)
        self.assertIn("PlayResX: 1920", rewritten[0])
        self.assertIn("PlayResY: 1080", rewritten[0])
        self.assertIn("Style: Default,Microsoft YaHei,86,", rewritten[0])

    def test_green_screen_burn_uses_subtitle_timing_without_source_video(self) -> None:
        subtitle = self.root / "green.ass"
        subtitle.write_text(
            "[Script Info]\nPlayResX: 321\nPlayResY: 181\n"
            "[Events]\nFormat: Layer, Start, End, Style, Name, Text\n"
            "Dialogue: 0,0:00:00.00,0:00:02.00,Default,,Hello\n",
            encoding="utf-8",
        )
        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=None, subtitle_path=subtitle,
                                    green_screen=True, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )
        command = popen.call_args.args[0]
        # 画布尺寸来自所选尺寸档位（默认 4K），ASS 自身 PlayRes 不再决定画布。
        self.assertIn("color=c=0x00ff00:s=3840x2160:r=30:d=2.500", command)
        self.assertIn("-an", command)
        self.assertNotIn(str(self.media), command)
        self.assertEqual(result.source_media_path, None)
        self.assertEqual(result.media_path.name, "green.green-screen.mp4")
        self.assertTrue(result.media_path.is_file())

        self.subtitle.write_text("1\n00:00:00,000 --> 00:00:03,250\nHello\n", encoding="utf-8")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=None, subtitle_path=self.subtitle,
                                    green_screen=True, green_screen_size="1080p", video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )
        self.assertIn("color=c=0x00ff00:s=1920x1080:r=30:d=3.767", popen.call_args.args[0])
        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=None, subtitle_path=self.subtitle,
                                    green_screen=True, green_screen_size="2k", video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )
        self.assertIn("color=c=0x00ff00:s=2560x1440:r=30:d=3.767", popen.call_args.args[0])
        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=None, subtitle_path=self.subtitle,
                                    green_screen=True, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )
        self.assertIn("color=c=0x00ff00:s=3840x2160:r=30:d=3.767", popen.call_args.args[0])

    def test_green_screen_burn_exports_project_before_reading_timing(self) -> None:
        for suffix in (".mosp", ".json"):
            with self.subTest(suffix=suffix):
                project = self.root / f"green-project{suffix}"
                project.write_text(json.dumps({
                    "segments": [{"start": 0, "end": 2000, "text": "工程字幕"}],
                    "preview": {"subtitle": {"x": 0, "y": 0, "width": 1, "height": 1, "font_size": 20}},
                }), encoding="utf-8")
                with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
                    result = run_burn_subtitles(
                        BurnSubtitleRequest(
                            media_path=None, subtitle_path=project, green_screen=True,
                            green_screen_size="2k", video_encoder="cpu",
                        ),
                        ffmpeg_path=Path("ffmpeg"),
                    )
                command = popen.call_args.args[0]
                self.assertEqual(len(popen.call_args_list), 1)
                self.assertIn("color=c=0x00ff00:s=2560x1440:r=30:d=2.500", command)
                self.assertIn("ass=filename='.green-project.maw-burn-", command[command.index("-vf") + 1])
                # 匹配渲染端规范化路径（Windows TEMP 8.3 别名 / macOS /var 符号链接）。
                self.assertEqual(result.subtitle_path, project.resolve())
                self.assertFalse(list(self.root.glob(".*.ass")))

    def test_green_screen_rejects_unknown_size_preset(self) -> None:
        self.subtitle.write_text("1\n00:00:00,000 --> 00:00:03,250\nHello\n", encoding="utf-8")
        with self.assertRaisesRegex(MediaToolError, "不支持的绿幕视频尺寸"):
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=None, subtitle_path=self.subtitle,
                                    green_screen=True, green_screen_size="8k", video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

    def test_green_screen_can_map_optional_audio_and_caps_output_to_canvas(self) -> None:
        self.subtitle.write_text("1\n00:00:00,000 --> 00:00:02,000\nHello\n", encoding="utf-8")
        # Match the renderer's canonical path, including Windows TEMP 8.3 aliases.
        audio = (self.root / "voice.mp3").resolve()
        audio.write_bytes(b"audio")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(
                    media_path=audio, subtitle_path=self.subtitle, green_screen=True,
                    green_screen_include_audio=True, green_screen_size="1080p", video_encoder="cpu",
                ),
                ffmpeg_path=Path("ffmpeg"),
            )
        command = popen.call_args.args[0]
        self.assertLess(command.index("color=c=0x00ff00:s=1920x1080:r=30:d=2.500"), command.index(str(audio)))
        self.assertIn(str(audio), command)
        self.assertIn("1:a?", command)
        self.assertIn("-c:a", command)
        self.assertIn("aac", command)
        self.assertEqual(command[command.index("-t") + 1], "2.500")
        self.assertNotIn("-shortest", command)
        self.assertEqual(result.source_media_path, audio)

    def test_green_screen_audio_rejects_unsupported_media_extension(self) -> None:
        self.subtitle.write_text("1\n00:00:00,000 --> 00:00:02,000\nHello\n", encoding="utf-8")
        unsupported = self.root / "voice.txt"
        unsupported.write_text("audio", encoding="utf-8")
        with self.assertRaisesRegex(MediaToolError, "媒体文件格式不支持：.txt"):
            run_burn_subtitles(
                BurnSubtitleRequest(
                    media_path=unsupported, subtitle_path=self.subtitle,
                    green_screen=True, green_screen_include_audio=True, video_encoder="cpu",
                ),
                ffmpeg_path=Path("ffmpeg"),
            )

    def test_green_screen_srt_burn_scales_style_to_selected_size(self) -> None:
        rewritten: list[str] = []
        real_rewrite = _rewrite_ass_default_style

        def record_rewrite(ass_path: Path, srt_style: Mapping[str, object] | None, **kwargs: object) -> None:
            real_rewrite(ass_path, srt_style, **kwargs)
            rewritten.append(ass_path.read_text(encoding="utf-8"))

        self.subtitle.write_text("1\n00:00:00,000 --> 00:00:03,250\nHello\n", encoding="utf-8")
        with mock.patch(
            "maw.postprocess_ffmpeg._rewrite_ass_default_style", side_effect=record_rewrite,
        ), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ):
            _ = run_burn_subtitles(
                BurnSubtitleRequest(media_path=None, subtitle_path=self.subtitle,
                                    green_screen=True,
                                    srt_style={"fontName": "Microsoft YaHei", "fontSize": 86},
                                    video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

        self.assertEqual(len(rewritten), 1)
        # 绿幕默认 4K：转换后的 ASS 坐标系与画布一致，库字号按高度等比换算，
        # 与编辑器按 4K 视频分辨率预览的效果一致。
        self.assertIn("PlayResX: 3840", rewritten[0])
        self.assertIn("PlayResY: 2160", rewritten[0])
        self.assertIn("Style: Default,Microsoft YaHei,172,", rewritten[0])

    def test_green_screen_rejects_subtitles_without_timing(self) -> None:
        subtitle = self.root / "empty.ass"
        subtitle.write_text("[Events]\nFormat: Layer, Start, End, Text\n", encoding="utf-8")
        with self.assertRaisesRegex(MediaToolError, "没有可用的结束时间"):
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=None, subtitle_path=subtitle, green_screen=True, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

    def test_burn_subtitles_applies_selected_srt_style_to_converted_ass(self) -> None:
        generated = self.root / "generated.ass"
        generated.write_text(
            "[Script Info]\nPlayResX: 384\nPlayResY: 288\n"
            "[V4+ Styles]\nStyle: Default,Arial,16,old\n",
            encoding="utf-8",
        )

        _rewrite_ass_default_style(generated, {"fontName": "Microsoft YaHei", "fontSize": 24})

        contents = generated.read_text(encoding="utf-8")
        self.assertIn("Style: Default,Microsoft YaHei,24", contents)
        # FFmpeg 生成的 384×288 头被归一到 1080p 参考坐标系。
        self.assertIn("PlayResX: 1920", contents)
        self.assertIn("PlayResY: 1080", contents)

    def test_rewrite_ass_default_style_scales_fontsize_to_target_playres(self) -> None:
        generated = self.root / "generated-4k.ass"
        generated.write_text("[V4+ Styles]\nStyle: Default,Arial,16,old\n", encoding="utf-8")

        _rewrite_ass_default_style(
            generated, {"fontName": "Microsoft YaHei", "fontSize": 24}, play_resolution=(3840, 2160),
        )

        contents = generated.read_text(encoding="utf-8")
        self.assertIn("Style: Default,Microsoft YaHei,48", contents)
        self.assertIn("PlayResX: 3840", contents)
        self.assertIn("PlayResY: 2160", contents)
        # 原文件没有 [Script Info] 段：补写完整段头，PlayRes 仍位于样式段之前。
        self.assertIn("[Script Info]", contents)
        self.assertLess(contents.index("[Script Info]"), contents.index("[V4+ Styles]"))

    def test_rewrite_ass_default_style_rounds_half_up_like_preview(self) -> None:
        # 540p 参考下库字号 33 → 16.5：前端 Math.round 为 half-up 写 17，
        # Python round 的银行家舍入会写 16；烧录必须与预览一致。
        generated = self.root / "generated-540p.ass"
        generated.write_text("[V4+ Styles]\nStyle: Default,Arial,16,old\n", encoding="utf-8")

        _rewrite_ass_default_style(
            generated, {"fontName": "Microsoft YaHei", "fontSize": 33}, play_resolution=(960, 540),
        )

        self.assertIn("Style: Default,Microsoft YaHei,17,", generated.read_text(encoding="utf-8"))

    def test_burn_subtitles_keeps_existing_ass_input_without_conversion(self) -> None:
        subtitle = self.root / "clip.ass"
        _ = subtitle.write_text("[Script Info]\n", encoding="utf-8")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            _ = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=subtitle, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

        self.assertEqual(len(popen.call_args_list), 1)
        command = popen.call_args.args[0]
        self.assertEqual(command[command.index("-vf") + 1], "ass=filename='clip.ass'")

    def test_burn_subtitles_normalizes_user_ass_fontnames_into_temp_copy(self) -> None:
        subtitle = self.root / "clip.ass"
        original = "[Script Info]\nStyle: Default,Smiley Sans,86,&H00FFFFFF\n"
        subtitle.write_text(original, encoding="utf-8")
        normalized = "[Script Info]\nStyle: Default,得意黑,86,&H00FFFFFF\n"
        notices = ["字体「Smiley Sans」已按本机字体匹配为「得意黑」"]
        with mock.patch(
            "maw.postprocess_ffmpeg.normalize_ass_text_fontnames",
            return_value=(normalized, notices),
        ) as normalize, mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=subtitle, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

        normalize.assert_called_once_with(original)
        command = popen.call_args.args[0]
        # 滤镜指向归一化临时副本（同目录、隐藏 .maw-fontfix 前缀），不是原文件。
        filter_arg = command[command.index("-vf") + 1]
        self.assertTrue(filter_arg.startswith("ass=filename='.clip.maw-fontfix-"), filter_arg)
        self.assertFalse(filter_arg.startswith("ass=filename='clip.ass'"))
        # 用户原文件保持原样；归一化副本已随 finally 清理。
        self.assertEqual(subtitle.read_text(encoding="utf-8"), original)
        self.assertEqual(list(result.warnings), notices)
        self.assertFalse(list(self.root.glob(".clip.maw-fontfix-*")))

    def test_burn_subtitles_reports_missing_font_without_touching_user_file(self) -> None:
        subtitle = self.root / "clip.ass"
        original = "[Script Info]\n"
        subtitle.write_text(original, encoding="utf-8")
        notices = ["字体「Foo」未在本机找到，实际画面将回退为其他字体"]
        with mock.patch(
            "maw.postprocess_ffmpeg.normalize_ass_text_fontnames",
            return_value=(original, notices),
        ), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process,
        ) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=subtitle, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

        # 无改写时不产生临时副本，滤镜继续指向原文件；告警仍随结果带回。
        command = popen.call_args.args[0]
        self.assertEqual(command[command.index("-vf") + 1], "ass=filename='clip.ass'")
        self.assertEqual(subtitle.read_text(encoding="utf-8"), original)
        self.assertEqual(list(result.warnings), notices)

    def test_burn_subtitles_skips_playres_probe_for_ass_subtitles(self) -> None:
        # ASS/SSA 沿用自身样式，PlayRes 重写不会发生，不应启动 ffprobe。
        subtitle = self.root / "clip.ass"
        _ = subtitle.write_text("[Script Info]\n", encoding="utf-8")
        with mock.patch(
            "maw.postprocess_ffmpeg.probe_video_fps",
            side_effect=AssertionError("ASS 烧录不应探测 PlayRes"),
        ), mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process):
            _ = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=subtitle, video_encoder="cpu"),
                ffmpeg_path=Path("ffmpeg"),
            )

    def test_burn_subtitles_skips_playres_probe_when_already_cancelled(self) -> None:
        # 取消请求先于探测：跳过 ffprobe，直接进入取消路径。
        cancel_event = Event()
        cancel_event.set()

        def cancelled_process(command: list[str], **_kwargs: object):
            class CancelledProcess:
                pid = None

                def __init__(self) -> None:
                    self.stdout = StringIO("")
                    self.stderr = StringIO("")

                def poll(self) -> int:
                    return 0

                def wait(self, timeout: float | None = None) -> int:
                    return 0

            return CancelledProcess()

        with mock.patch(
            "maw.postprocess_ffmpeg.probe_video_fps",
            side_effect=AssertionError("已取消时不应探测"),
        ), mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=cancelled_process):
            with self.assertRaises(MediaToolError):
                _ = run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="cpu"),
                    ffmpeg_path=Path("ffmpeg"),
                    cancel_event=cancel_event,
                )

    def test_burn_subtitles_aborts_when_libass_reports_a_missing_glyph(self) -> None:
        subtitle = self.root / "clip.ass"
        _ = subtitle.write_text("[Script Info]\n", encoding="utf-8")
        warning = (
            "[Parsed_ass_0 @ 0x123] fontselect: failed to find any fallback "
            "with glyph 0x4E2D for font: (PingFang SC, 700, 0)\n"
        )

        def missing_glyph_process(command: list[str], **kwargs: object):
            process = self._fake_process(command, **kwargs)
            process.stderr = StringIO(warning)
            return process

        with mock.patch(
            "maw.postprocess_ffmpeg._video_encoder_attempts", return_value=("nvenc", "cpu"),
        ), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=missing_glyph_process,
        ) as popen:
            with self.assertRaisesRegex(MediaToolError, r"PingFang SC.*U\+4E2D.*方框"):
                run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=subtitle, video_encoder="auto"),
                    ffmpeg_path=Path("ffmpeg"),
                )

        command = popen.call_args.args[0]
        self.assertEqual(command[command.index("-loglevel") + 1], "warning")
        self.assertEqual(popen.call_count, 1)
        self.assertFalse(list(self.root.glob("*.part.mp4")))
        self.assertFalse((self.root / "clip.subtitled.mp4").exists())

    def test_burn_subtitles_supports_amd_amf_encoder(self) -> None:
        encoders = mock.Mock(returncode=0, stdout=" V....D h264_amf AMD AMF H.264 Encoder\n", stderr="")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=encoders), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process
        ) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="amf"),
                ffmpeg_path=Path("ffmpeg"),
            )

        command = popen.call_args.args[0]
        self.assertIn("h264_amf", command)
        self.assertIn("cqp", command)
        self.assertEqual(result.video_encoder, "amf")

    def test_burn_subtitles_does_not_retry_file_failures(self) -> None:
        subtitle = self.root / "clip.ass"
        _ = subtitle.write_text("[Script Info]\n", encoding="utf-8")
        for stderr, message in (
            ("[out#0/mp4] Error muxing a packet: No space left on device", "输出目录空间"),
            ("Error opening output file demo.mp4: Permission denied", "输出目录权限"),
            ("[mov] moov atom not found", "无法解码源媒体"),
        ):
            with self.subTest(stderr=stderr):
                def failed_process(command, **kwargs):
                    process = self._fake_process(command, **kwargs)
                    process.stderr = StringIO(stderr)
                    process.wait = lambda: 1
                    return process

                with mock.patch("maw.postprocess_ffmpeg._video_encoder_attempts", return_value=("nvenc", "cpu")), \
                     mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=failed_process) as popen:
                    with self.assertRaisesRegex(MediaToolError, message):
                        run_burn_subtitles(
                            BurnSubtitleRequest(media_path=self.media, subtitle_path=subtitle),
                            ffmpeg_path=Path("ffmpeg"),
                        )
                self.assertEqual(popen.call_count, 1)
                self.assertFalse(list(self.root.glob("*.part.mp4")))

    def test_srt_preparation_reports_disk_full_without_a_private_path(self) -> None:
        import errno

        with mock.patch(
            "maw.postprocess_ffmpeg.tempfile.mkstemp",
            side_effect=OSError(errno.ENOSPC, "No space left on device", "private-source.srt"),
        ):
            with self.assertRaisesRegex(MediaToolError, "输出目录空间") as context:
                run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="cpu"),
                    ffmpeg_path=Path("ffmpeg"),
                )
        self.assertNotIn("private-source", str(context.exception))

    def test_srt_conversion_reports_disk_full_without_a_private_path(self) -> None:
        def failed_conversion(command, **kwargs):
            process = self._fake_process(command, **kwargs)
            process.stderr = StringIO("Error opening output file private-source.ass: No space left on device\n")
            process.wait = lambda: 1
            return process

        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=failed_conversion) as popen:
            with self.assertRaisesRegex(MediaToolError, "输出目录空间") as context:
                run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="cpu"),
                    ffmpeg_path=Path("ffmpeg"),
                )
        self.assertEqual(popen.call_count, 1)
        self.assertNotIn("private-source", str(context.exception))
        self.assertFalse(list(self.root.glob("*.ass")))

    def test_srt_conversion_preserves_subtitle_input_errors(self) -> None:
        def failed_conversion(command, **kwargs):
            process = self._fake_process(command, **kwargs)
            process.stderr = StringIO("Error opening input: Invalid data found when processing input\n")
            process.wait = lambda: 1
            return process

        with mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=failed_conversion):
            with self.assertRaisesRegex(MediaToolError, "Error opening input"):
                run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="cpu"),
                    ffmpeg_path=Path("ffmpeg"),
                )

    def test_auto_burn_prefers_an_available_hardware_encoder(self) -> None:
        encoders = mock.Mock(returncode=0, stdout=" V....D h264_amf AMD AMF H.264 Encoder\n", stderr="")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=encoders), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process
        ) as popen:
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle),
                ffmpeg_path=Path("ffmpeg"),
            )

        self.assertIn("h264_amf", popen.call_args.args[0])
        self.assertEqual(result.video_encoder, "amf")

    def test_explicit_hardware_encoder_reports_when_ffmpeg_does_not_provide_it(self) -> None:
        encoders = mock.Mock(returncode=0, stdout=" V....D libx264 H.264\n", stderr="")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=encoders):
            with self.assertRaisesRegex(MediaToolError, "h264_amf"):
                run_burn_subtitles(
                    BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="amf"),
                    ffmpeg_path=Path("ffmpeg"),
                )

    def test_burn_subtitles_maps_crf_override_to_hardware_quality(self) -> None:
        encoders = mock.Mock(returncode=0, stdout=" V....D h264_amf AMD AMF H.264 Encoder\n", stderr="")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=encoders), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process
        ) as popen:
            _ = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, video_encoder="amf", crf=23),
                ffmpeg_path=Path("ffmpeg"),
            )

        command = popen.call_args.args[0]
        self.assertEqual(command[command.index("-qp_i") + 1], "23")
        self.assertEqual(command[command.index("-qp_p") + 1], "23")

    def test_burn_subtitles_applies_crf_preset_and_audio_bitrate_overrides(self) -> None:
        # 默认 auto 编码器会先探测硬件编码器；这里让它探测不到、走 CPU 分支。
        encoders = mock.Mock(returncode=1, stdout="", stderr="")
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=encoders), mock.patch(
            "maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process
        ) as popen:
            _ = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, crf=23, preset="fast", audio_bitrate="128k"),
                ffmpeg_path=Path("ffmpeg"),
            )

        command = popen.call_args.args[0]
        self.assertEqual(command[command.index("-preset") + 1], "fast")
        self.assertEqual(command[command.index("-crf") + 1], "23")
        self.assertEqual(command[command.index("-b:a") + 1], "128k")

    def test_burn_subtitles_rejects_invalid_encoding_overrides(self) -> None:
        with self.assertRaises(MediaToolError):
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, crf=99),
                ffmpeg_path=Path("ffmpeg"),
            )
        with self.assertRaises(MediaToolError):
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, preset="nope"),
                ffmpeg_path=Path("ffmpeg"),
            )
        with self.assertRaises(MediaToolError):
            run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=self.subtitle, audio_bitrate="500k"),
                ffmpeg_path=Path("ffmpeg"),
            )

    def test_burn_stage_reports_actual_fallback_and_output_commit(self) -> None:
        subtitle = self.root / "clip.ass"
        subtitle.write_text("[Script Info]\n", encoding="utf-8")
        stages = []
        def report(stage, encoder):
            if stage == "output_commit":
                self.assertFalse((self.root / "clip.subtitled.mp4").exists())
            stages.append((stage, encoder))

        def process(command, **kwargs):
            result = self._fake_process(command, **kwargs)
            if "h264_nvenc" in command:
                result.stderr = StringIO("Encoder unavailable")
                result.wait = lambda: 1
            return result

        with mock.patch("maw.postprocess_ffmpeg._video_encoder_attempts", return_value=("nvenc", "cpu")), \
             mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=process):
            result = run_burn_subtitles(
                BurnSubtitleRequest(media_path=self.media, subtitle_path=subtitle),
                ffmpeg_path=Path("ffmpeg"), on_stage=report,
            )
        self.assertEqual(stages, [
            ("encoder_probe", ""), ("subtitle_prep", ""), ("encoding", "nvenc"),
            ("encoding_retry", "cpu"), ("output_commit", ""),
        ])
        self.assertTrue(result.media_path.is_file())
        self.assertEqual(result.video_encoder, "cpu")

    def test_extract_audio_probes_selected_stream_and_writes_m4a(self) -> None:
        stages = []
        probe_result = mock.Mock(
            returncode=0,
            stderr="",
            stdout=json.dumps({"streams": [{"index": 1, "codec_name": "aac", "channels": 2, "sample_rate": "48000", "disposition": {"default": 1}}, {"index": 2, "codec_name": "aac", "channels": 2, "sample_rate": "48000", "disposition": {"default": 0}}]}),
        )
        with mock.patch("maw.postprocess_ffmpeg.subprocess.run", return_value=probe_result), mock.patch("maw.postprocess_ffmpeg.subprocess.Popen", side_effect=self._fake_process) as popen:
            result = run_extract_audio(
                ExtractAudioRequest(media_path=self.media, audio_index=1),
                ffmpeg_path=Path("ffmpeg"),
                ffprobe_path=Path("ffprobe"),
                on_stage=lambda stage, encoder: stages.append(stage),
            )

        self.assertEqual(stages, ["media_probe", "extracting", "output_commit"])
        command = popen.call_args.args[0]
        self.assertEqual(command[command.index("-map") + 1], "0:2")
        self.assertEqual(result.media_path.name, "clip.audio.m4a")
        self.assertEqual(result.audio_track.stream_index, 2)


if __name__ == "__main__":
    _ = unittest.main()
