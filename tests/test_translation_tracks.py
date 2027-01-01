from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import patch

from maw.postprocess import LlmPostprocessRequest, OutputMode, PostprocessStepError, run_llm_postprocess
from maw.postprocess_io import read_project
from maw.postprocess_llm import LlmClientError
from maw.postprocess_pipeline import PostprocessCancelled, default_postprocess_plan, run_postprocess_pipeline
from maw.project import normalize_project
from maw.project_tracks import get_main_track, get_tracks_by_role
from tests.compact_assertions import CompactContainerAssertions


def main_segments(project):
    return get_main_track(project)["segments"] if project.get("schema") == "moy.asr.project.v2" else project["segments"]


def secondary_state(project):
    return (get_tracks_by_role(project, "secondary"), project["bindings"], project["bilingual"])


class TranslationTracksTests(CompactContainerAssertions, unittest.TestCase):
    def source(self, text):
        return {
            "segments": [{"id": "source", "start": 0, "end": 1000, "text": text,
                          "items": [{"start": 0, "end": 1000, "text": text}],
                          "speaker": "speaker-1", "custom": {"keep": True}}],
            "user_metadata": {"keep": True},
        }

    def test_toolbox_translation_preserves_secondary_groups(self):
        with tempfile.TemporaryDirectory() as directory:
            source = self.existing_source(count=1)
            secondary = get_tracks_by_role(source, "secondary")[0]["segments"][0]
            source["subtitle_groups"]["color"].append({"id": "secondary-color", "value": {"name": "副轨颜色"}})
            secondary["color_group_id"] = "secondary-color"
            path = Path(directory) / "input.mosp"
            path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
            result = run_llm_postprocess(
                LlmPostprocessRequest(path, None, OutputMode.BOTH, "translate_zh", ""),
                complete=lambda _prompt, cues: {"groups": [{"id": cue["id"], "text": "新译文"} for cue in cues]},
            )
            saved = read_project(result.project_path)
            self.assertEqual(get_tracks_by_role(saved, "secondary")[0]["segments"][0]["color_group_id"], "secondary-color")
            self.assertNotEqual(main_segments(saved)[0]["color_group_id"], "secondary-color")

    def test_pipeline_keeps_editable_intermediate_and_final_projects(self):
        for original, target, translation in (
            ("今日はいい天気ですね。", "zh", "今天天气很好。"),
            ("The weather is nice today.", "zh", "今天天气很好。"),
            ("今天天气很好。", "en", "The weather is nice today."),
        ):
            for merge, order in ((False, ""), (True, "translation_first"), (True, "original_first")):
                with self.subTest(original=original, merge=merge, order=order), tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    source = self.source(original)
                    canonical_source = normalize_project(source)
                    project, srt, media = root / "input.mosp", root / "input.srt", root / "media.mp3"
                    project.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                    srt.write_text(f"1\n00:00:00,000 --> 00:00:01,000\n{original}\n", encoding="utf-8")
                    media.write_bytes(b"fixture")
                    plan = default_postprocess_plan()
                    plan.update(enabled=True, retainIntermediate=True, steps=[{
                        "id": "translate", "enabled": True, "target": target, "mergeBilingual": merge,
                        "bilingualLineOrder": order, "providerId": "deepseek", "generateComparison": True,
                    }])
                    def complete(_settings, _prompt, cues, *, is_cancelled):
                        self.assertFalse(is_cancelled())
                        return {"groups": [{"id": cue["id"], "text": translation} for cue in cues]}
                    with patch("maw.output_naming.subfolder_prefs", return_value=(False, False)), patch(
                        "maw.postprocess_pipeline.complete_subtitle_groups", side_effect=complete
                    ):
                        result = run_postprocess_pipeline(
                            plan, media_path=media, project_path=project, srt_path=srt,
                            env_path=root / "unused.env", ffmpeg_path=None, cancel_event=Event(), ui_language="en",
                            llm_settings={"deepseek": {"apiKey": "fixture", "baseUrl": "https://example.test", "model": "fixture", "verified": "1"}},
                        )
                    self.assertEqual(result.skipped_steps, ())
                    manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
                    stage = manifest["steps"][0]
                    for path in (result.project_path, Path(stage["projectPath"]), Path(stage["translationIntermediateProjectPath"])):
                        saved = read_project(path)
                        self.assertEqual(main_segments(saved), main_segments(canonical_source))
                        self.assertEqual(saved["speakers"], canonical_source["speakers"])
                        self.assertEqual(saved["speaker_shortcuts"], canonical_source["speaker_shortcuts"])
                        self.assertEqual(saved["user_metadata"], source["user_metadata"])
                        multi = saved
                        self.assertEqual(multi["bilingual"]["display_mode"], "both")
                        self.assertEqual([s["text"] for s in get_tracks_by_role(multi, "secondary")[-1]["segments"]], [translation])
                        translated_cue = get_tracks_by_role(multi, "secondary")[-1]["segments"][0]
                        self.assertEqual(translated_cue["speaker"], main_segments(canonical_source)[0]["speaker"])
                        self.assertIn(translated_cue["speaker"], {speaker["id"] for speaker in saved["speakers"]})
                        self.assertEqual(multi["bindings"][0]["source"], {"track_id": "main", "segment_id": "source"})
                    text = result.srt_path.read_text(encoding="utf-8-sig")
                    expected = (f"{translation}\n{original}" if order == "translation_first" else f"{original}\n{translation}") if merge else original
                    self.assertIn(expected, text)
                    intermediate_srt = Path(stage["translationIntermediateSrtPath"]).read_text(encoding="utf-8-sig")
                    self.assertIn(translation, intermediate_srt)
                    self.assertNotIn(original, intermediate_srt)

    def test_toolbox_review_replaces_fixed_track_and_preserves_source_and_binding_identity(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = self.source("今日はいい天気ですね。")
            source["multi_subtitle"] = {
                "enabled": True, "display_mode": "main",
                "tracks": [{"id": "translation-zh", "segments": [{"id": "old", "start": 0, "end": 1000, "text": "旧副轨"}]}],
                "bindings": [{"id": "old-binding", "track_id": "translation-zh", "main_segment_ids": ["source"], "extension_segment_ids": ["old"], "start_offset_ms": 0, "end_offset_ms": 0}],
            }
            source = normalize_project(source)
            original = copy.deepcopy(source)
            path = root / "input.mosp"
            path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
            artifact = run_llm_postprocess(LlmPostprocessRequest(
                path, None, OutputMode.BOTH, "translate_zh", "", merge_bilingual=True, generate_comparison=True,
            ), complete=lambda _prompt, cues: {"groups": [{"id": cue["id"], "text": "今天天气很好。"} for cue in cues]})
            saved = read_project(artifact.project_path)
            self.assertEqual(main_segments(saved), main_segments(original))
            self.assertEqual(len(get_tracks_by_role(saved, "secondary")), 1)
            self.assertEqual(get_tracks_by_role(saved, "secondary")[0]["id"], "translation-zh")
            self.assertEqual(get_tracks_by_role(saved, "secondary")[0]["segments"][0]["text"], "今天天气很好。")
            self.assertEqual(saved["bindings"][0]["id"], "old-binding")
            self.assertEqual(saved["bindings"][0]["source"], {"track_id": "main", "segment_id": "source"})
            html = artifact.comparison_path.read_text(encoding="utf-8")
            data = json.loads(html.split('<script id="comparison-data" type="application/json">', 1)[1].split('</script>', 1)[0])
            packet = json.loads(data["translationReview"]["snapshot"])
            self.assertEqual(packet["mode"], "tracks")
            self.assertEqual(packet["translationTrackId"], "translation-zh")
            self.assertEqual(packet["entries"][0]["targetId"], "old")
            self.assertEqual(main_segments(packet["result"]), main_segments(source))
            self.assertEqual(data["after"], "今天天气很好。")
            self.assertEqual(read_project(path), original)

    def existing_source(self, count=3):
        source = self.source("今日はいい天気ですね。")
        main_segments(source)[0]["color"] = {"name": "自定义", "value": "#3366ff"}
        source["multi_subtitle"] = {
            "enabled": True, "tracks": [{"id": "fixed-secondary", "name": "自定义译文", "presentation": {"color": "#abcdef"},
                "segments": [{"id": f"old-{i}", "start": i * 1200, "end": i * 1200 + 1000, "text": f"旧译文{i}"} for i in range(count)]}],
            "bindings": [{"id": "old-binding", "track_id": "fixed-secondary", "main_segment_ids": ["source"],
                          "extension_segment_ids": ["old-0"], "start_offset_ms": 0, "end_offset_ms": 0}],
        }
        return normalize_project(source)

    def test_retranslation_reads_main_and_overwrites_all_old_rows_without_adding_tracks(self):
        for old_count in (1, 3):
            with self.subTest(old_count=old_count), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = self.existing_source(old_count)
                if old_count == 1:
                    main_segments(source).append({"id": "source-2", "start": 1200, "end": 2200, "text": "次の文章です。"})
                source = normalize_project(source)
                path = root / "input.translate-zh-bilingual.mosp"
                path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                for translation in ("新译文", "再次翻译"):
                    requested = []
                    def complete(_prompt, cues):
                        requested.extend(row["text"] for row in cues)
                        return {"groups": [{"id": row["id"], "text": translation + row["id"]} for row in cues]}
                    result = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.BOTH, "translate_zh", "", merge_bilingual=True), complete=complete)
                    saved = read_project(result.project_path)
                    self.assertEqual(requested, [s["text"] for s in main_segments(source)])
                    self.assertEqual(main_segments(saved), main_segments(source))
                    multi = saved
                    self.assertEqual(len(get_tracks_by_role(multi, "secondary")), 1)
                    track = get_tracks_by_role(multi, "secondary")[0]
                    self.assertEqual(track["id"], "fixed-secondary")
                    self.assertEqual(track["presentation"], {"color": "#abcdef"})
                    self.assertEqual(len(track["segments"]), len(main_segments(source)))
                    self.assertTrue(all(s["text"].startswith(translation) for s in track["segments"]))
                    self.assertEqual(multi["bindings"][0]["id"], "old-binding")
                    self.assertEqual(main_segments(read_project(path)), main_segments(source))
                    path = result.project_path

    def test_failed_incomplete_and_cancelled_translations_leave_existing_track_untouched(self):
        for failure in ("network", "incomplete", "cancelled", "before-commit", "partial-network"):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = self.existing_source()
                if failure == "partial-network":
                    main_segments(source).append({"id": "source-2", "start": 1200, "end": 2200, "text": "次の文章です。"})
                path = root / "input.mosp"
                path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                before = path.read_bytes()
                calls = 0
                def complete(_prompt, cues):
                    nonlocal calls
                    calls += 1
                    if failure in ("network", "cancelled") or failure == "partial-network" and calls == 2:
                        raise LlmClientError("fixture", category="network" if failure == "partial-network" else failure)
                    return {"groups": [] if failure == "incomplete" else [{"id": row["id"], "text": "新译文"} for row in cues]}
                with patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
                    with self.assertRaises((ValueError, LlmClientError, PostprocessStepError)):
                        run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.BOTH, "translate_zh", ""),
                            complete=complete, begin_commit=(lambda: False) if failure == "before-commit" else None)
                self.assertEqual(path.read_bytes(), before)
                self.assertEqual(list(root.glob("*.mosp")), [path])

    def test_pipeline_failure_and_cancel_keep_old_secondary_in_source_and_snapshots(self):
        for cancelled in (False, True):
            with self.subTest(cancelled=cancelled), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = self.existing_source()
                project, srt, media = root / "input.mosp", root / "input.srt", root / "media.mp3"
                project.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
                srt.write_text("1\n00:00:00,000 --> 00:00:01,000\n原文\n", encoding="utf-8")
                media.write_bytes(b"fixture")
                event = Event()
                plan = default_postprocess_plan()
                plan.update(enabled=True, retainIntermediate=True, steps=[{"id": "translate", "enabled": True, "target": "zh", "providerId": "deepseek"}])
                def complete(*_args, is_cancelled):
                    self.assertFalse(is_cancelled())
                    if cancelled:
                        event.set()
                        self.assertTrue(is_cancelled())
                    raise LlmClientError("fixture", category="network")
                with patch("maw.output_naming.subfolder_prefs", return_value=(False, False)), patch("maw.postprocess_pipeline.complete_subtitle_groups", side_effect=complete):
                    def run():
                        return run_postprocess_pipeline(plan, media_path=media, project_path=project, srt_path=srt,
                            env_path=root / "unused.env", ffmpeg_path=None, cancel_event=event,
                            llm_settings={"deepseek": {"apiKey": "fixture", "baseUrl": "https://example.test", "model": "fixture", "verified": "1"}})
                    if cancelled:
                        with self.assertRaises(PostprocessCancelled):
                            run()
                    else:
                        result = run()
                        self.assertEqual(result.skipped_steps, ("translate",))
                        self.assertEqual(secondary_state(read_project(result.project_path)), secondary_state(source))
                self.assertEqual(secondary_state(read_project(project)), secondary_state(source))
