from __future__ import annotations

import unittest

from maw.project_tracks import get_main_track, get_tracks_by_role, make_project

from maw.project import (
    PROJECT_SCHEMA,
    ProjectValidationFailed,
    normalize_project,
    repair_project_timing_ranges,
    repair_segment_durations,
    validate_project,
)


class ProjectContractTests(unittest.TestCase):
    def test_timed_text_edit_view_round_trips_and_rejects_invalid_values(self) -> None:
        for view in ("rows", "single"):
            with self.subTest(view=view):
                self.assertEqual(normalize_project({"segments": [], "timed_text_edit_view": view})[
                    "timed_text_edit_view"], view)
        self.assertNotIn("timed_text_edit_view", normalize_project({"segments": []}))
        for view in (None, True, 1, "", "grid", [], {}):
            with self.subTest(view=view):
                result = validate_project({"segments": [], "timed_text_edit_view": view})
                self.assertFalse(result.ok)
                self.assertIn("$.timed_text_edit_view", {error.path for error in result.errors})

    def test_punctuation_policy_is_optional_boolean_and_round_trips(self) -> None:
        project = {"preserve_punctuation": True, "segments": [{"start": 0, "end": 1000, "text": "你好，世界。"}]}
        self.assertTrue(get_main_track(normalize_project(project))["preserve_punctuation"])
        self.assertEqual(project["segments"][0]["text"], "你好，世界。")
        for bad in ("true", 1, None):
            with self.subTest(bad=bad):
                result = validate_project({**project, "preserve_punctuation": bad})
                self.assertFalse(result.ok)
                self.assertIn("$.tracks[0].preserve_punctuation", {error.path for error in result.errors})

    def test_project_ass_mode_and_speaker_export_flags_round_trip_and_validate(self) -> None:
        project = {
            "segments": [],
            "preview": {"ass_mode": True, "subtitle": {
                "x": 0.1, "y": 0.7, "width": 0.8, "height": 0.2,
                "speaker_labels": {"export_enabled": True},
            }},
        }
        result = validate_project(project)
        self.assertTrue(result.ok, result.errors)
        self.assertTrue(result.project["preview"]["ass_mode"])
        self.assertTrue(result.project["preview"]["subtitle"]["speaker_labels"]["export_enabled"])
        project["preview"]["ass_mode"] = "true"
        project["preview"]["subtitle"]["speaker_labels"]["export_enabled"] = 1
        result = validate_project(project)
        self.assertEqual({error.path for error in result.errors}, {
            "$.preview.ass_mode", "$.preview.subtitle.speaker_labels.export_enabled",
        })

    def test_normalize_project_upgrades_unversioned_legacy_project_to_current_schema(self) -> None:
        project = {"segments": [{"start": 0, "end": 1000, "text": "legacy"}]}

        normalized = normalize_project(project)

        self.assertEqual(normalized["schema"], PROJECT_SCHEMA)

    def test_validate_project_accepts_current_schema(self) -> None:
        result = validate_project(make_project([{ "start": 0, "end": 1000, "text": "current" }]))

        self.assertTrue(result.ok, msg=str([error.to_json() for error in result.errors]))

    def test_validate_project_rejects_unknown_project_schema(self) -> None:
        result = validate_project({
            "schema": "moy.asr.project.v4",
            "segments": [{"start": 0, "end": 1000, "text": "future"}],
        })

        self.assertFalse(result.ok)
        self.assertIn("$.schema", {error.path for error in result.errors})

    def test_validate_project_rejects_non_string_project_schema(self) -> None:
        result = validate_project({
            "schema": None,
            "segments": [{"start": 0, "end": 1000, "text": "invalid"}],
        })

        self.assertFalse(result.ok)
        self.assertIn("$.schema", {error.path for error in result.errors})

    def test_validate_project_accepts_transcription_metadata(self) -> None:
        result = validate_project({
            "language": "en",
            "language_source": "detected",
            "split_mode": "word",
            "asr_limits": {"max_len": 24, "max_words": 11},
            "timestamp_granularity": "segment",
            "segments": [{"start": 0, "end": 1000, "text": "hello"}],
        })

        self.assertTrue(result.ok, msg=str([error.to_json() for error in result.errors]))

    def test_validate_project_rejects_invalid_asr_limits(self) -> None:
        for limits, path in [
            ("18", "$.asr_limits"),
            ({"max_len": 18}, "$.asr_limits.max_words"),
            ({"max_len": 0, "max_words": 12}, "$.asr_limits.max_len"),
            ({"max_len": 18, "max_words": True}, "$.asr_limits.max_words"),
        ]:
            result = validate_project({"asr_limits": limits, "segments": [{"start": 0, "end": 500, "text": "はい"}]})
            self.assertIn(path, {err.path for err in result.errors})

    def test_validate_project_rejects_unknown_transcription_metadata_values(self) -> None:
        result = validate_project({
            "language_source": "model_guess",
            "split_mode": "characters",
            "timestamp_granularity": "sentence",
            "segments": [{"start": 0, "end": 1000, "text": "hello"}],
        })

        paths = {error.path for error in result.errors}
        self.assertEqual(
            paths & {"$.tracks[0].language_source", "$.tracks[0].split_mode", "$.tracks[0].timestamp_granularity"},
            {"$.tracks[0].language_source", "$.tracks[0].split_mode", "$.tracks[0].timestamp_granularity"},
        )

    def test_normalize_project_generates_stable_main_ids_for_legacy_projects(self) -> None:
        project = {"segments": [{"start": 0, "end": 1000, "text": "hello"}]}

        normalized = normalize_project(project)

        self.assertNotIn("items", get_main_track(normalized)["segments"][0])
        self.assertEqual(get_main_track(normalized)["segments"][0]["id"], "main-cue-1")
        self.assertNotIn("multi_subtitle", normalized)

    def test_generated_main_ids_reserve_later_explicit_ids(self) -> None:
        project = {
            "segments": [
                {"start": 0, "end": 1000, "text": "generated"},
                {"id": "main-cue-1", "start": 1000, "end": 2000, "text": "explicit"},
                {"start": 2000, "end": 3000, "text": "next"},
            ],
        }

        normalized = normalize_project(project)

        self.assertEqual(
            [segment["id"] for segment in get_main_track(normalized)["segments"]],
            ["main-cue-1-2", "main-cue-1", "main-cue-3"],
        )

    def test_validate_project_accepts_optional_multi_subtitle_items(self) -> None:
        project = {
            "segments": [
                {"start": 1000, "end": 3000, "text": "主字幕"},
            ],
            "multi_subtitle": {
                "enabled": True,
                "display_mode": "both",
                "main_split_mode": "word",
                "tracks": [{
                    "id": "translation",
                    "language": "English",
                    "split_mode": "word",
                    "source_name": "translation.srt",
                    "segments": [{
                        "id": "translation-a",
                        "start": 1100,
                        "end": 2900,
                        "text": "Extended subtitle",
                        "items": [{"text": "wrong source", "start": 1100, "end": 2900}],
                    }],
                }],
                "bindings": [{
                    "id": "binding-a",
                    "track_id": "translation",
                    "main_segment_ids": ["main-001"],
                    "extension_segment_ids": ["translation-a"],
                }],
            },
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertIsNotNone(result.project)
        self.assertEqual(get_main_track(result.project)["segments"][0]["id"], "main-cue-1")
        extension = get_tracks_by_role(result.project, "secondary")[0]["segments"][0]
        self.assertEqual(
            extension["items"],
            [{"text": "wrong source", "start": 1100, "end": 2900}],
        )
        binding = result.project["bindings"][0]
        self.assertEqual(binding["start_offset_ms"], 100)
        self.assertEqual(binding["end_offset_ms"], -100)

    def test_validate_project_accepts_parallel_frame_timebase(self) -> None:
        project = {
            "timebase": {"unit": "frames", "fps": 29.97},
            "segments": [{
                "start": 1000,
                "end": 3000,
                "start_frame": 30,
                "end_frame": 90,
                "text": "主字幕",
                "items": [{
                    "text": "主字幕",
                    "start": 1000,
                    "end": 3000,
                    "start_frame": 30,
                    "end_frame": 90,
                }],
            }],
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(result.project["timebase"], {"unit": "frames", "fps": 29.97})
        self.assertEqual(get_main_track(result.project)["segments"][0]["start_frame"], 30)
        self.assertEqual(get_main_track(result.project)["segments"][0]["items"][0]["end_frame"], 90)

    def test_validate_project_reports_invalid_timebase_and_frame_pairs(self) -> None:
        project = {
            "timebase": {"unit": "frames", "fps": 300},
            "segments": [{
                "start": 0,
                "end": 1000,
                "start_frame": 30,
                "end_frame": 20,
                "text": "主字幕",
                "items": [{
                    "text": "主字幕",
                    "start": 0,
                    "end": 1000,
                    "start_frame": 30,
                }],
            }],
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.timebase.fps", paths)
        self.assertIn("$.tracks[0].segments[0].end_frame", paths)
        self.assertIn("$.tracks[0].segments[0].items[0]", paths)

    def test_validate_project_accepts_optional_source_video_fps_metadata(self) -> None:
        project = {
            "media_metadata": {
                "video_fps": 30000 / 1001,
                "video_fps_ratio": "30000/1001",
                "video_width": 3840,
                "video_height": 2160,
            },
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(result.project["media_metadata"], project["media_metadata"])

    def test_validate_project_accepts_video_dimensions_without_video_fps(self) -> None:
        project = {
            "media_metadata": {"video_width": 1920, "video_height": 1080},
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(result.project["media_metadata"], project["media_metadata"])

    def test_validate_project_reports_invalid_video_dimensions(self) -> None:
        project = {
            "media_metadata": {"video_width": 0, "video_height": "1080"},
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.media_metadata.video_width", paths)
        self.assertIn("$.media_metadata.video_height", paths)

    def test_validate_project_requires_video_dimensions_as_a_pair(self) -> None:
        project = {
            "media_metadata": {"video_width": 1920},
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)

        self.assertFalse(result.ok)
        self.assertIn("$.media_metadata.video_height", {error.path for error in result.errors})

    def test_validate_project_accepts_audio_track_inventory_without_video_fps(self) -> None:
        project = {
            "media_metadata": {
                "audio_tracks": [{
                    "audio_index": 0,
                    "stream_index": 1,
                    "codec": "aac",
                    "channels": 2,
                    "sample_rate": 48000,
                    "language": "zh",
                    "title": "中文",
                    "default": True,
                }],
            },
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(result.project["media_metadata"], project["media_metadata"])

    def test_validate_project_reports_invalid_audio_track_inventory(self) -> None:
        project = {
            "media_metadata": {
                "audio_tracks": [{"stream_index": -1, "channels": 0, "default": "yes"}],
            },
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.media_metadata.audio_tracks[0].stream_index", paths)
        self.assertIn("$.media_metadata.audio_tracks[0].channels", paths)
        self.assertIn("$.media_metadata.audio_tracks[0].default", paths)

    def test_validate_project_accepts_persisted_selected_audio_track(self) -> None:
        project = {
            "media_metadata": {"selected_audio_track": 2},
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(result.project["media_metadata"]["selected_audio_track"], 2)

    def test_validate_project_reports_invalid_selected_audio_track(self) -> None:
        project = {
            "media_metadata": {"selected_audio_track": -1},
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.media_metadata.selected_audio_track", paths)

    def test_validate_project_reports_invalid_source_video_fps_metadata(self) -> None:
        project = {
            "media_metadata": {
                "video_fps": 300,
                "video_fps_ratio": "",
            },
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.media_metadata.video_fps", paths)
        self.assertIn("$.media_metadata.video_fps_ratio", paths)

    def test_validate_project_reports_multi_subtitle_contract_errors(self) -> None:
        project = {
            "segments": [{"id": "main-a", "start": 0, "end": 1000, "text": "主"}],
            "multi_subtitle": {
                "enabled": True,
                "main_split_mode": "invalid",
                "tracks": [{
                    "id": "translation",
                    "split_mode": "invalid",
                    "segments": [{"id": "translation-a", "start": 100, "end": 900, "text": "扩"}],
                }],
                "bindings": [{
                    "track_id": "translation",
                    "main_segment_ids": ["main-a", "main-extra"],
                    "extension_segment_ids": ["translation-a"],
                    "start_offset_ms": 0,
                    "end_offset_ms": 0,
                }],
            },
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.tracks[1].split_mode", paths)
        self.assertIn("$.tracks[0].split_mode_override", paths)
        self.assertIn("$.multi_subtitle.bindings[0].main_segment_ids", paths)

    def test_validate_project_accepts_head_refs_speakers_and_preview_clamps(self) -> None:
        project = {
            "media": "clip.mp4",
            "segments": [
                {
                    "start": 0,
                    "end": 1000,
                    "text": "猫",
                    "items": [{"text": "猫", "start": 0, "end": 1000}],
                    "speaker": "S1",
                    "sticker": {"name": "cat"},
                    "color": {"name": "red"},
                },
                {
                    "start": 1200,
                    "end": 2200,
                    "text": "狗",
                    "items": [{"text": "狗", "start": 1200, "end": 2200}],
                    "sticker_ref": {"name": "cat", "headIdx": 0},
                    "color_ref": {"name": "red", "headIdx": 0},
                },
            ],
        }

        result = validate_project(project, preview_duration_ms=1500)

        self.assertTrue(result.ok)
        self.assertEqual(result.errors, ())
        self.assertIsNotNone(result.project)
        self.assertIsNotNone(result.preview)
        self.assertEqual(get_main_track(result.preview)["segments"][1]["end"], 1500)
        self.assertEqual(get_main_track(result.project)["segments"][1]["end"], 2200)

    def test_validate_project_accepts_optional_sticker_dimensions(self) -> None:
        project = {
            "segments": [{
                "start": 0,
                "end": 1000,
                "text": "猫",
                "sticker": {"name": "cat", "width": 1920, "height": 1080},
            }],
        }

        result = validate_project(project)

        self.assertTrue(result.ok)

    def test_validate_project_reports_path_qualified_errors(self) -> None:
        project = {
            "segments": [
                {"start": 0, "end": 1000, "text": "ok", "sticker": {"name": "head"}},
                {
                    "start": 900,
                    "end": 1200,
                    "text": "bad",
                    "items": [{"text": "x", "start": 850, "end": 1300}],
                    "speaker": " ",
                    "sticker_ref": {"name": "head", "headIdx": 99},
                },
                {"start": "1200", "end": 1300, "text": 123},
            ],
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.tracks[0].segments[1].start", paths)
        self.assertIn("$.tracks[0].segments[1].items[0].start", paths)
        self.assertIn("$.tracks[0].segments[1].items[0].end", paths)
        self.assertIn("$.tracks[0].segments[1].speaker", paths)
        self.assertIn("$.tracks[0].segments[1].sticker_ref.headIdx", paths)
        self.assertIn("$.tracks[0].segments[2].start", paths)
        self.assertIn("$.tracks[0].segments[2].text", paths)

    def test_normalize_project_raises_path_qualified_failure(self) -> None:
        project = {"segments": [{"start": 0, "end": 0, "text": "bad"}]}

        with self.assertRaises(ProjectValidationFailed) as raised:
            normalize_project(project)

        self.assertIn("$.tracks[0].segments[0].end", str(raised.exception))

    def test_repair_segment_durations_widens_zero_length_item_and_segment(self) -> None:
        """Given a zero-length trailing item, When repaired, Then it keeps at least 100ms."""
        segments = [
            {
                "start": 17790,
                "end": 20340,
                "text": "用卫星拍照片 能得到什么？",
                "items": [
                    {"text": "用卫星拍照片 能得到", "start": 17790, "end": 20340},
                    {"text": "什么？", "start": 20340, "end": 20340},
                ],
            },
        ]

        fixed = repair_segment_durations(segments)

        self.assertGreaterEqual(fixed, 1)
        segment = segments[0]
        self.assertEqual(segment["end"], 20440)
        self.assertEqual(segment["items"][1]["end"], 20440)
        normalize_project({"segments": segments})

    def test_repair_segment_durations_widens_zero_segment_and_cascades(self) -> None:
        """Given a zero-length segment, When repaired, Then following segments stay ordered."""
        segments = [
            {"start": 0, "end": 1000, "text": "第一句"},
            {"start": 1000, "end": 1000, "text": "嗯"},
            {"start": 1000, "end": 2000, "text": "第二句"},
        ]

        fixed = repair_segment_durations(segments)

        self.assertGreaterEqual(fixed, 2)
        self.assertEqual((segments[1]["start"], segments[1]["end"]), (1000, 1100))
        self.assertEqual(segments[2]["start"], 1100)
        normalize_project({"segments": segments})

    def test_repair_segment_durations_leaves_genuine_short_timings_untouched(self) -> None:
        """Given valid sub-100ms timings, When repaired, Then nothing changes."""
        segments = [
            {
                "start": 0,
                "end": 300,
                "text": "The end.",
                "items": [
                    {"text": "The", "start": 0, "end": 60},
                    {"text": " end.", "start": 60, "end": 300},
                ],
            },
            {"start": 400, "end": 460, "text": "嗯"},
        ]

        fixed = repair_segment_durations(segments)

        self.assertEqual(fixed, 0)
        self.assertEqual(segments[0]["items"][0]["end"], 60)
        self.assertEqual((segments[1]["start"], segments[1]["end"]), (400, 460))

    def test_repair_project_timing_ranges_fixes_one_ms_item_overlap_in_all_tracks(self) -> None:
        project = {
            "segments": [{
                "start": 65000,
                "end": 67000,
                "text": "非常",
                "items": [
                    {"text": "非", "start": 65000, "end": 66051},
                    {"text": "常", "start": 66050, "end": 66130},
                ],
            }],
            "multi_subtitle": {
                "tracks": [{
                    "segments": [{
                        "start": 65000,
                        "end": 67000,
                        "text": "very",
                        "items": [
                            {"text": "very", "start": 65000, "end": 66001},
                            {"text": "", "start": 66000, "end": 66100},
                        ],
                    }],
                }],
            },
        }

        fixed = repair_project_timing_ranges(project)

        self.assertEqual(fixed, 2)
        self.assertEqual(project["segments"][0]["items"][1]["start"], 66051)
        self.assertEqual(project["multi_subtitle"]["tracks"][0]["segments"][0]["items"][1]["start"], 66001)
        normalize_project(project)

    def test_validate_project_rejects_forward_head_refs_and_name_mismatch(self) -> None:
        project = {
            "segments": [
                {"start": 0, "end": 1000, "text": "early", "sticker_ref": {"name": "later", "headIdx": 1}},
                {"start": 1000, "end": 2000, "text": "head", "sticker": {"name": "later"}},
                {"start": 2000, "end": 3000, "text": "mismatch", "sticker_ref": {"name": "other", "headIdx": 1}},
            ],
        }

        result = validate_project(project)
        errors = {(error.path, error.message) for error in result.errors}

        self.assertIn(("$.tracks[0].segments[0].sticker_ref.headIdx", "must point to an earlier head segment"), errors)
        self.assertIn(("$.tracks[0].segments[2].sticker_ref.name", "must match referenced head name"), errors)

    def test_validate_project_accepts_absent_preview_as_legacy(self) -> None:
        project = {"segments": [{"start": 0, "end": 1000, "text": "hi"}]}

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertNotIn("preview", result.project)

    def test_validate_project_accepts_overlay_track_overlapping_main_track(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 2000, "text": "主字幕"}],
            "overlay_track": {
                "enabled": True,
                "segments": [{"start": 500, "end": 1500, "text": "叠加字幕"}],
            },
        }

        result = validate_project(project)

        self.assertTrue(result.ok, msg=str([error.to_json() for error in result.errors]))
        self.assertEqual(get_tracks_by_role(result.project, "overlay")[0]["segments"][0]["id"], "overlay-cue-1")

    def test_validate_project_rejects_overlay_track_internal_overlap(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 2000, "text": "主字幕"}],
            "overlay_track": {
                "segments": [
                    {"start": 0, "end": 1200, "text": "第一条"},
                    {"start": 1000, "end": 1800, "text": "第二条"},
                ],
            },
        }

        result = validate_project(project)

        self.assertFalse(result.ok)
        self.assertIn(
            ("$.tracks[1].segments[1].start", "must be >= previous segment end"),
            {(error.path, error.message) for error in result.errors},
        )

    def test_validate_project_scopes_overlay_color_reference_to_overlay_track(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "主字幕"}],
            "overlay_track": {
                "segments": [
                    {"start": 0, "end": 1000, "text": "叠加头", "color": {"name": "red"}},
                    {
                        "start": 1000,
                        "end": 2000,
                        "text": "叠加从属",
                        "color_ref": {"name": "red", "headIdx": 0},
                    },
                ],
            },
        }

        result = validate_project(project)

        self.assertTrue(result.ok, msg=str([error.to_json() for error in result.errors]))

    def test_validate_project_accepts_valid_preview_subtitle_geometry(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {"x": 0.0, "y": 0.76, "width": 1.0, "height": 0.16,
                                        "font_size": 32, "font_family": "yahei",
                                        "background_color": "#1A2b3C", "background_alpha": 0,
                                        "color": "#ffffff", "color_style": "stroke"},
                        "extension_subtitle": {"font_size": 16, "font_family": "sans", "color": "#ffd34d"}},
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(result.project["preview"]["subtitle"]["y"], 0.76)
        self.assertEqual(result.project["preview"]["subtitle"]["font_family"], "yahei")
        self.assertEqual(result.project["preview"]["subtitle"]["background_color"], "#1A2b3C")
        self.assertEqual(result.project["preview"]["subtitle"]["background_alpha"], 0)
        self.assertEqual(result.project["preview"]["subtitle"]["color_style"], "stroke")
        self.assertEqual(result.project["preview"]["extension_subtitle"]["color"], "#ffd34d")

    def test_validate_project_accepts_preview_speaker_label_settings(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {
                "x": 0.1, "y": 0.76, "width": 0.8, "height": 0.16,
                "speaker_labels": {
                    "mapping_enabled": True,
                    "enabled": True,
                    "separator": "：",
                    "names": {
                        "yellow": "Host",
                        "green": "",
                        "red": "Guest",
                        "purple": "Editor",
                        "blue": "Narrator",
                    },
                },
            }},
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(
            result.project["preview"]["subtitle"]["speaker_labels"]["names"]["green"],
            "",
        )
        self.assertEqual(
            result.project["preview"]["subtitle"]["speaker_labels"]["separator"],
            "：",
        )
        self.assertTrue(
            result.project["preview"]["subtitle"]["speaker_labels"]["mapping_enabled"],
        )

    def test_validate_project_accepts_extension_color_refs(self) -> None:
        project = {
            "segments": [{"id": "main-001", "start": 0, "end": 1000, "text": "main"}],
            "multi_subtitle": {
                "enabled": True,
                "tracks": [{
                    "id": "translation",
                    "segments": [
                        {
                            "id": "translation-001",
                            "start": 0,
                            "end": 1000,
                            "text": "副字幕",
                            "color": {
                                "name": "yellow",
                                "value": "#c4a019",
                                "start": 0,
                                "end": 2000,
                            },
                        },
                        {
                            "id": "translation-002",
                            "start": 1100,
                            "end": 2000,
                            "text": "副字幕二",
                            "color": None,
                            "color_ref": {"name": "yellow", "headIdx": 0},
                        },
                    ],
                }],
                "bindings": [],
            },
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        segments = get_tracks_by_role(result.project, "secondary")[0]["segments"]
        self.assertEqual(segments[1]["color_group_id"], segments[0]["color_group_id"])
        group = next(group for group in result.project["subtitle_groups"]["color"]
                     if group["id"] == segments[1]["color_group_id"])
        self.assertEqual(group["value"], {"name": "yellow", "value": "#c4a019"})
        self.assertNotIn("color_ref", segments[1])

    def test_validate_project_rejects_invalid_preview_speaker_label_settings(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {
                "x": 0.1, "y": 0.76, "width": 0.8, "height": 0.16,
                "speaker_labels": {
                    "mapping_enabled": "yes",
                    "enabled": "yes",
                    "separator": "s" * 17,
                    "names": {
                        "yellow": "x" * 65,
                        "green": "line\nbreak",
                        "red": 42,
                    },
                },
            }},
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.preview.subtitle.speaker_labels.mapping_enabled", paths)
        self.assertIn("$.preview.subtitle.speaker_labels.enabled", paths)
        self.assertIn("$.preview.subtitle.speaker_labels.separator", paths)
        self.assertIn("$.preview.subtitle.speaker_labels.names.yellow", paths)
        self.assertIn("$.preview.subtitle.speaker_labels.names.green", paths)
        self.assertIn("$.preview.subtitle.speaker_labels.names.red", paths)

    def test_validate_project_accepts_custom_preview_subtitle_font_family(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {"x": 0.0, "y": 0.76, "width": 1.0, "height": 0.16,
                                        "font_family": "Noto Sans CJK SC"}},
        }

        result = validate_project(project)

        self.assertTrue(result.ok)
        self.assertEqual(result.project["preview"]["subtitle"]["font_family"], "Noto Sans CJK SC")

    def test_validate_project_rejects_preview_subtitle_out_of_range(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {"x": -0.1, "y": 0.5, "width": 1.5, "height": 0.2}},
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.preview.subtitle.x", paths)
        self.assertIn("$.preview.subtitle.width", paths)

    def test_validate_project_rejects_preview_subtitle_box_outside_player(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {"x": 0.8, "y": 0.8, "width": 0.5, "height": 0.5}},
        }

        result = validate_project(project)
        messages = {error.message for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("x + width must be <= 1", messages)
        self.assertIn("y + height must be <= 1", messages)

    def test_validate_project_rejects_preview_subtitle_wrong_type_and_missing_field(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {"x": "0.5", "y": 0.5, "width": 0.5}},
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.preview.subtitle.x", paths)
        self.assertIn("$.preview.subtitle.height", paths)

    def test_validate_project_rejects_preview_subtitle_style_out_of_range(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {
                "x": 0.0, "y": 0.76, "width": 1.0, "height": 0.16,
                "font_size": 100, "font_family": "", "background_color": "black", "background_alpha": 1.1,
                "color_style": "both",
            }},
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertIn("$.preview.subtitle.font_size", paths)
        self.assertIn("$.preview.subtitle.font_family", paths)
        self.assertIn("$.preview.subtitle.background_color", paths)
        self.assertIn("$.preview.subtitle.background_alpha", paths)
        self.assertIn("$.preview.subtitle.color_style", paths)

    def test_validate_project_accepts_current_and_legacy_color_styles(self) -> None:
        # CSS 预览 color_style：underline / text / stroke（shadow 兼容读取）；
        # ASS 的 ass_color_style：text / speaker / stroke / none。
        for color_style in ("underline", "text", "stroke", "shadow"):
            project = {
                "segments": [{"start": 0, "end": 1000, "text": "hi"}],
                "preview": {"subtitle": {
                    "x": 0.1, "y": 0.76, "width": 0.8, "height": 0.16,
                    "color_style": color_style,
                }},
            }

            result = validate_project(project)

            self.assertTrue(result.ok, color_style)
            self.assertEqual(result.project["preview"]["subtitle"]["color_style"], color_style)
        for ass_color_style in ("text", "speaker", "stroke", "none"):
            project = {
                "segments": [{"start": 0, "end": 1000, "text": "hi"}],
                "preview": {"subtitle": {
                    "x": 0.1, "y": 0.76, "width": 0.8, "height": 0.16,
                    "ass_color_style": ass_color_style,
                }},
            }

            result = validate_project(project)

            self.assertTrue(result.ok, ass_color_style)
            self.assertEqual(
                result.project["preview"]["subtitle"]["ass_color_style"], ass_color_style,
            )

    def test_validate_project_rejects_invalid_ass_color_style(self) -> None:
        # ass_color_style 只接受 text / speaker / stroke / none；CSS 预览的历史值 underline
        # 不属于 ASS 语义，必须拒绝。
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"subtitle": {
                "x": 0.1, "y": 0.76, "width": 0.8, "height": 0.16,
                "ass_color_style": "underline",
            }},
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertIn("$.preview.subtitle.ass_color_style", paths)

    def test_validate_project_rejects_non_object_preview(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": "not-an-object",
        }

        result = validate_project(project)

        self.assertFalse(result.ok)
        self.assertIn("$.preview", {error.path for error in result.errors})

    def test_validate_project_rejects_invalid_extension_subtitle_style(self) -> None:
        project = {
            "segments": [{"start": 0, "end": 1000, "text": "hi"}],
            "preview": {"extension_subtitle": {"font_size": 10, "color": "yellow"}},
        }

        result = validate_project(project)
        paths = {error.path for error in result.errors}

        self.assertFalse(result.ok)
        self.assertIn("$.preview.extension_subtitle.font_size", paths)
        self.assertIn("$.preview.extension_subtitle.color", paths)


if __name__ == "__main__":
    unittest.main()
