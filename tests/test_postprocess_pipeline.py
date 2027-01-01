from __future__ import annotations

from tests.compact_assertions import CompactContainerAssertions

import json
import errno
import tempfile
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest import mock

from maw.gui_web import LauncherApi, LauncherPaths, _request_from_payload, _transcribe_strip_tail_punct
from maw.postprocess import LlmPostprocessRequest
from maw.postprocess_io import SubtitleArtifact, read_project
from maw.postprocess_llm import LlmClientError
from maw.postprocess_ocr import OcrDedupArtifact
from maw.postprocess_pipeline import (
    POSTPROCESS_PLAN_VERSION,
    PostprocessCancelled,
    PostprocessPipelineError,
    default_postprocess_plan,
    is_llm_verified,
    load_postprocess_config,
    normalize_plan,
    record_llm_verification,
    run_postprocess_pipeline,
    save_postprocess_plan,
    snapshot_postprocess_llm_settings,
    _create_run_directory,
    _publish_final,
    _attach_translation_track,
    validate_plan,
)
from tests.track_helpers import main_segments
from tests.track_helpers import extension_tracks


class PostprocessPipelineTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.env_path = self.root / ".env"
        self.media = self.root / "clip.mp3"
        self.media.write_bytes(b"audio")
        self.project = self.root / "clip.mosp"
        self.srt = self.root / "clip.srt"
        # run 目录布局用例隔离真实 .env 的输出目录开关
        prefs_patcher = mock.patch("maw.output_naming.subfolder_prefs", return_value=(False, False))
        prefs_patcher.start()
        self.addCleanup(prefs_patcher.stop)
        project = {"segments": [{"start": 0, "end": 1000, "text": "错字"}, {"start": 1100, "end": 2000, "text": "保留"}]}
        self.project.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        self.srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n错字\n\n2\n00:00:01,100 --> 00:00:02,000\n保留\n",
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def plan(self, *steps: dict[str, object], retain: bool = False) -> dict[str, object]:
        plan = default_postprocess_plan()
        plan["enabled"] = True
        plan["retainIntermediate"] = retain
        plan["steps"] = list(steps)
        return plan

    def replace_step(self, enabled: bool = True) -> dict[str, object]:
        return {"id": "replace", "enabled": enabled, "replacements": [{"source": "错", "target": "正"}], "conversion": "off"}

    def conversion_step(self, mode: str = "to_traditional") -> dict[str, object]:
        return {"id": "replace", "enabled": True, "replacements": [], "conversion": mode}

    def test_comparison_survives_discarding_intermediate_artifacts(self) -> None:
        def fake_process(request, **_kwargs):
            directory = request.output_directory
            project = directory / "processed.mosp"
            srt = directory / "processed.srt"
            comparison = directory / "comparison.html"
            project.write_bytes(request.project_path.read_bytes())
            srt.write_bytes(request.srt_path.read_bytes())
            comparison.write_text("<!doctype html><title>对比</title>", encoding="utf-8")
            self.assertTrue(request.generate_comparison)
            return SubtitleArtifact(request.project_path, request.srt_path, project, srt, comparison_path=comparison)
        step = {"id": "proofread", "enabled": True, "providerId": "deepseek", "generateComparison": True}
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_process):
            result = run_postprocess_pipeline(self.plan(step), media_path=self.media, project_path=self.project, srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}})
        self.assertFalse(result.run_directory.exists())
        comparisons = list(self.root.glob("*.html"))
        self.assertEqual(len(comparisons), 1)
        self.assertIn("对比", comparisons[0].read_text(encoding="utf-8"))
        self.assertTrue(result.project_path.is_file())
        self.assertTrue(result.srt_path.is_file())

    def test_proofread_review_and_diagnostics_survive_in_manifest(self) -> None:
        def complete(_settings, _prompt, cues, *, is_cancelled):
            return {"groups": []}
        settings = {"deepseek": {"apiKey": "secret-test-token", "baseUrl": "https://example.test", "model": "demo-model", "verified": "1"}}
        step = {"id": "proofread", "enabled": True, "providerId": "deepseek", "generateComparison": True}
        with mock.patch("maw.postprocess_pipeline.complete_subtitle_groups", side_effect=complete):
            result = run_postprocess_pipeline(self.plan(step, retain=True), media_path=self.media, project_path=self.project,
                srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings=settings)
        manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
        entry = manifest["steps"][0]
        self.assertTrue(entry["reviewRequired"])
        self.assertIn("空结果", entry["reviewWarnings"][0])
        diagnostic = Path(entry["diagnosticPath"]).read_text(encoding="utf-8")
        self.assertNotIn("secret-test-token", diagnostic)
        self.assertNotIn("错字", diagnostic)
        self.assertIn("demo-model", diagnostic)
        self.assertIn("空结果", Path(entry["comparisonPath"]).read_text(encoding="utf-8"))

    def test_partial_provider_failure_marks_proofread_manifest_for_review(self) -> None:
        failure = LlmClientError("rate limited", category="provider_response", status_code=429)
        def fail():
            raise failure

        kept = {"groups": [{"id": "c0002", "text": "保留"}]}
        settings = {"deepseek": {"apiKey": "test", "baseUrl": "https://example.test", "model": "demo", "verified": "1"}}
        step = {"id": "proofread", "enabled": True, "providerId": "deepseek"}
        with mock.patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1), mock.patch(
            "maw.postprocess_pipeline.complete_subtitle_groups",
            side_effect=lambda settings, prompt, rows, **kwargs: kept if rows[0]["id"] == "c0002" else fail(),
        ) as send:
            result = run_postprocess_pipeline(self.plan(step, retain=False), media_path=self.media, project_path=self.project,
                srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings=settings)
        entry = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))["steps"][0]
        self.assertEqual(send.call_count, 3)
        self.assertTrue(entry["reviewRequired"])
        self.assertTrue(result.proofread_review)
        self.assertTrue(Path(entry["projectPath"]).is_file())
        self.assertIn("网络/服务请求失败", entry["reviewWarnings"][0])

    def test_only_valid_current_proofread_review_annotations_keep_the_workspace(self) -> None:
        settings = {"deepseek": {"apiKey": "test", "baseUrl": "https://example.test", "model": "demo", "verified": "1"}}
        original = json.loads(self.project.read_text(encoding="utf-8"))
        original["markers"] = {"items": [{"id": "old", "start": 0, "end": 1000, "name": "旧标记",
                                          "review": {"status": "pending", "reason": "旧备注"}}]}
        self.project.write_text(json.dumps(original), encoding="utf-8")
        for kind, cue, required in [("review", "c0001", True), ("note", "c0001", False), ("review", "unknown", False)]:
            reply = {"groups": [{"id": "c0001", "text": "错字"}, {"id": "c0002", "text": "保留"}],
                     "annotations": [{"source_ids": [cue], "kind": kind, "message": "人名需确认"}]}
            with self.subTest(kind=kind, cue=cue), mock.patch("maw.postprocess_pipeline.complete_subtitle_groups", return_value=reply):
                result = run_postprocess_pipeline(self.plan({"id": "proofread", "enabled": True}, retain=False),
                    media_path=self.media, project_path=self.project, srt_path=self.srt, env_path=self.env_path,
                    ffmpeg_path=None, cancel_event=Event(), llm_settings=settings)
                self.assertIs(result.proofread_review, required)
                self.assertEqual(result.run_directory.exists(), required)
                if required:
                    manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
                    marked = Path(manifest["steps"][0]["projectPath"])
                    markers = json.loads(marked.read_text(encoding="utf-8"))["markers"]["items"]
                    self.assertTrue(any(marker.get("review") == {"status": "pending", "reason": "人名需确认"}
                                        for marker in markers))
                    self.assertNotIn("人名需确认", str(manifest["steps"][0]["reviewWarnings"]))

    def test_proofread_diagnostic_does_not_prevent_normal_cleanup(self) -> None:
        settings = {"deepseek": {"apiKey": "secret-test-token", "baseUrl": "https://example.test", "model": "demo-model", "verified": "1"}}
        with mock.patch("maw.postprocess_pipeline.complete_subtitle_groups", side_effect=lambda _s, _p, cues, *, is_cancelled: {"groups": [{"id": c["id"], "text": c["text"]} for c in cues]}):
            result = run_postprocess_pipeline(self.plan({"id": "proofread", "enabled": True}), media_path=self.media,
                project_path=self.project, srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None,
                cancel_event=Event(), llm_settings=settings)
        self.assertFalse(result.run_directory.exists())
        self.assertTrue(result.project_path.exists())
    def test_resegment_summary_compares_only_retained_files_from_the_right_step(self):
        settings = {"deepseek": {"apiKey": "test", "baseUrl": "https://example.test", "model": "mock", "verified": "1"}}
        for previous, retain, report in [(False, False, False), (True, False, False),
                                          (True, True, False), (True, False, True)]:
            with self.subTest(previous=previous, retain=retain, report=report):
                events = []
                step = {"id": "resegment", "enabled": True, "generateComparison": report}
                with mock.patch("maw.postprocess_boundary_edits.default_app_data_root", return_value=self.root), \
                     mock.patch("maw.postprocess_pipeline.complete_boundaries", return_value={"draft": '{"cuts":[]}'}):
                    result = run_postprocess_pipeline(
                        self.plan(self.replace_step(previous), step, retain=retain), media_path=self.media,
                        project_path=self.project, srt_path=self.srt, env_path=self.env_path,
                        ffmpeg_path=None, cancel_event=Event(), llm_settings=settings, on_event=events.append,
                    )
                summary = events[-1]["resegmentSummary"]
                self.assertEqual(result.resegment_summary, summary)
                self.assertEqual((summary["stats"]["sourceCues"], summary["stats"]["outputCues"]), (2, 1))
                self.assertEqual(summary["stats"]["aiChanges"], 1)
                if report:
                    self.assertTrue(Path(summary["comparisonPath"]).is_file())
                    self.assertNotIn("paths", summary)
                elif retain:
                    before, after = [main_segments(read_project(Path(p))) for p in summary["paths"]]
                    self.assertEqual([s["text"] for s in before], ["正字", "保留"])
                    self.assertEqual([s["text"] for s in after], ["正字保留"])
                elif previous:
                    self.assertNotIn("paths", summary)
                else:
                    self.assertEqual(summary["paths"], [str(self.srt), str(result.srt_path)])
                    self.assertTrue(all(Path(p).is_file() for p in summary["paths"]))

    def match_step(self, enabled: bool = True) -> dict[str, object]:
        script = self.root / "script.txt"
        script.write_text("正字\n保留\n", encoding="utf-8")
        return {"id": "match", "enabled": enabled, "scriptPath": str(script)}

    def test_success_has_no_record_and_review_is_forwarded(self):
        def fake_process(request, **_kwargs):
            self.assertTrue(request.review_enabled)
            return SubtitleArtifact(request.project_path, request.srt_path, request.project_path, request.srt_path)
        with mock.patch("maw.postprocess_pipeline.run_ai_cleanup", side_effect=fake_process):
            result = run_postprocess_pipeline(self.plan({"id": "cleanup", "enabled": True, "reviewEnabled": True}), media_path=self.media, project_path=self.project, srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}})
        self.assertFalse(result.run_directory.exists())
        self.assertFalse(list(self.root.glob("*.md")))
        self.assertFalse(any("阶段记录" in warning for warning in result.warnings))

    def test_multistep_comparisons_survive_all_translation_wrappers(self) -> None:
        settings = {"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}}
        for mode in ("track", "bilingual", "backfill"):
            for retain in (False, True):
                with self.subTest(mode=mode, retain=retain):
                    events = []
                    def fake_process(request, **_kwargs):
                        project = json.loads(request.project_path.read_text(encoding="utf-8"))
                        if request.operation.startswith("translate"):
                            main_segments(project)[0]["text"] = "Translation"
                        stem = request.operation
                        output_project = request.output_directory / f"{stem}.mosp"
                        output_srt = request.output_directory / f"{stem}.srt"
                        comparison = request.output_directory / f"{stem}.html"
                        output_project.write_text(json.dumps(project), encoding="utf-8")
                        output_srt.write_bytes(request.srt_path.read_bytes())
                        comparison.write_text(f"report-{stem}", encoding="utf-8")
                        return SubtitleArtifact(request.project_path, request.srt_path, output_project, output_srt, comparison_path=comparison)
                    steps = (
                        {"id": "proofread", "enabled": True, "generateComparison": True},
                        {"id": "translate", "enabled": True, "target": "en", "generateComparison": True,
                         "mergeBilingual": mode == "bilingual", "embedTranslations": mode == "backfill"},
                        {"id": "burn", "enabled": True},
                    )
                    video = self.root / "burned.mp4"
                    video.write_bytes(b"video")
                    ffmpeg = self.root / "ffmpeg.exe"
                    ffmpeg.write_bytes(b"fake ffmpeg")
                    with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_process), mock.patch(
                        "maw.postprocess_pipeline.run_burn_subtitles", return_value=SimpleNamespace(media_path=video)
                    ):
                        result = run_postprocess_pipeline(self.plan(*steps, retain=retain), media_path=self.media,
                            project_path=self.project, srt_path=self.srt, env_path=self.env_path,
                            ffmpeg_path=ffmpeg, cancel_event=Event(), llm_settings=settings, on_event=events.append)
                    paths = events[-1]["comparisonPaths"]
                    self.assertEqual(len(paths), 2)
                    self.assertTrue(all(Path(path).is_file() for path in paths))
                    self.assertEqual([Path(path).read_text(encoding="utf-8") for path in paths], ["report-proofread", "report-translate_en"])
                    self.assertEqual(events[-1]["outputDirectory"], str(result.srt_path.parent))
                    self.assertEqual(result.run_directory.exists(), retain)
                    self.assertTrue(result.project_path.is_file())
                    self.assertTrue(result.srt_path.is_file())
                    if retain:
                        manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
                        self.assertEqual([item["comparisonPath"] for item in manifest["steps"][:2]], paths)

    def test_majority_backfill_skips_but_publishes_translation_and_report(self) -> None:
        events = []
        def fake_process(request, **_kwargs):
            project = json.loads(request.project_path.read_text(encoding="utf-8"))
            for segment in main_segments(project):
                segment["text"] = "Translated " + segment["text"]
            output_project = request.output_directory / "translated.mosp"
            output_srt = request.output_directory / "translated.srt"
            comparison = request.output_directory / "translated.html"
            output_project.write_text(json.dumps(project), encoding="utf-8")
            output_srt.write_text("independent translation", encoding="utf-8")
            comparison.write_text("translation review", encoding="utf-8")
            return SubtitleArtifact(request.project_path, request.srt_path, output_project, output_srt, comparison_path=comparison)
        for retain in (False, True):
            with self.subTest(retain=retain), mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_process):
                result = run_postprocess_pipeline(self.plan({"id": "translate", "enabled": True, "target": "en", "embedTranslations": True}, retain=retain),
                    media_path=self.media, project_path=self.project, srt_path=self.srt, env_path=self.env_path,
                    ffmpeg_path=None, cancel_event=Event(), on_event=events.append,
                    llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}}, ui_language="en")
                self.assertNotIn("backfill", result.srt_path.name)
                self.assertEqual(result.srt_path.read_text(encoding="utf-8"), "independent translation")
                self.assertTrue(all(segment["text"].startswith("Translated ") for segment in main_segments(json.loads(result.project_path.read_text(encoding="utf-8")))))
                self.assertIn("2/2", "\n".join(result.warnings))
                self.assertTrue(Path(events[-1]["comparisonPaths"][0]).is_file())
                step_done = next(event for event in reversed(events) if event["stage"] == "step_done")
                self.assertIn("请关闭回填", "\n".join(step_done["warnings"]))
                if retain:
                    manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
                    self.assertFalse(manifest["steps"][0]["backfillApplied"])

    def test_failed_comparison_publication_keeps_run_source(self) -> None:
        from maw import postprocess_pipeline
        events = []
        def fake_process(request, **_kwargs):
            project = request.output_directory / "processed.mosp"
            srt = request.output_directory / "processed.srt"
            comparison = request.output_directory / "comparison.html"
            project.write_bytes(request.project_path.read_bytes())
            srt.write_bytes(request.srt_path.read_bytes())
            comparison.write_text("only report", encoding="utf-8")
            return SubtitleArtifact(request.project_path, request.srt_path, project, srt, comparison_path=comparison)
        original_copy = postprocess_pipeline._copy_atomic
        def copy(source, destination, **kwargs):
            if destination.suffix == ".html":
                raise PermissionError("destination unavailable")
            return original_copy(source, destination, **kwargs)
        with mock.patch.object(postprocess_pipeline, "run_llm_postprocess", side_effect=fake_process), mock.patch.object(
            postprocess_pipeline, "_copy_atomic", side_effect=copy
        ), self.assertRaises(OSError):
            run_postprocess_pipeline(self.plan({"id": "proofread", "enabled": True}), media_path=self.media,
                project_path=self.project, srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None,
                cancel_event=Event(), on_event=events.append,
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}})
        run_directory = Path(events[0]["runDirectory"])
        self.assertEqual((run_directory / "comparison.html").read_text(encoding="utf-8"), "only report")
        self.assertEqual(json.loads((run_directory / "manifest.json").read_text(encoding="utf-8"))["status"], "failed")

    def test_skipped_backfill_retry_keeps_normal_translation_naming(self) -> None:
        translated = self.root / "translated.mosp"
        translated.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "First"}, {"start": 1100, "end": 2000, "text": "Second"}]}), encoding="utf-8")
        translated_srt = self.root / "translated.srt"
        translated_srt.write_text("independent translation", encoding="utf-8")
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.write_bytes(b"fake ffmpeg")
        video = self.root / "burned.mp4"
        video.write_bytes(b"video")
        def fake_process(request, **_kwargs):
            project = request.output_directory / "translated.mosp"
            srt = request.output_directory / "translated.srt"
            project.write_bytes(translated.read_bytes())
            srt.write_bytes(translated_srt.read_bytes())
            return SubtitleArtifact(request.project_path, request.srt_path, project, srt)
        plan = self.plan({"id": "translate", "enabled": True, "target": "en", "embedTranslations": True}, {"id": "burn", "enabled": True})
        settings = {"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}}
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_process), mock.patch(
            "maw.postprocess_pipeline.run_burn_subtitles", side_effect=RuntimeError("burn failed")
        ), self.assertRaises(PostprocessPipelineError) as failed:
            run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project, srt_path=self.srt,
                env_path=self.env_path, ffmpeg_path=ffmpeg, cancel_event=Event(), llm_settings=settings)
        error = failed.exception
        with mock.patch("maw.postprocess_pipeline.run_burn_subtitles", return_value=SimpleNamespace(media_path=video)):
            result = run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project, srt_path=self.srt,
                env_path=self.env_path, ffmpeg_path=ffmpeg, cancel_event=Event(), llm_settings=settings,
                resume_directory=error.run_directory, resume_from=error.failed_index,
                resume_project_path=error.current_project, resume_srt_path=error.current_srt, ui_language="en")
        self.assertNotIn("backfill", result.srt_path.name)
        self.assertEqual(result.srt_path.read_text(encoding="utf-8"), "independent translation")
        self.assertFalse(result.run_directory.exists())

    def test_resegment_limit_survives_plan_and_request_and_invalid_field_validation(self) -> None:
        settings = {"deepseek": {"apiKey": "test-key", "baseUrl": "https://example.test/v1", "model": "test", "verified": "1"}}
        plan = self.plan({"id": "resegment", "enabled": True, "providerId": "deepseek", "maxChars": "18"})
        normalized, errors = validate_plan(plan, env_path=self.env_path, media_path=self.media, llm_settings=settings)
        self.assertFalse(errors)
        self.assertEqual(next(s for s in normalized["steps"] if s["id"] == "resegment")["maxChars"], 18)
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", return_value=SubtitleArtifact(self.project, self.srt, self.project, self.srt)) as process:
            run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project, srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings=settings)
        self.assertEqual(process.call_args.args[0].max_chars, 18)
        plan["steps"][0]["maxChars"] = "-1"
        _, errors = validate_plan(plan, env_path=self.env_path, media_path=self.media, llm_settings=settings)
        self.assertEqual(errors[0]["field"], "postprocessResegmentMaxChars")

    def test_resegment_plan_remembers_limit_mode_and_migrates_existing_count(self) -> None:
        from maw.postprocess_pipeline import normalize_plan, enabled_steps
        for values, expected in [
            ({}, "inherit"), ({"maxChars": 0}, "inherit"), ({"maxChars": "24"}, "custom"),
            ({"limitMode": "unlimited"}, "unlimited"), ({"limitMode": "inherit", "maxChars": 20}, "inherit"),
        ]:
            with self.subTest(values=values):
                plan = self.plan({"id": "resegment", "enabled": True, **values})
                step, = enabled_steps(normalize_plan(normalize_plan(plan)))
                self.assertEqual(step["limitMode"], expected)
        settings = {"deepseek": {"apiKey": "test-key", "baseUrl": "https://example.test/v1", "model": "test", "verified": "1"}}
        for values in [{"limitMode": "custom", "maxChars": ""}, {"limitMode": "invalid"}]:
            _, errors = validate_plan(self.plan({"id": "resegment", "enabled": True, **values}),
                                      env_path=self.env_path, media_path=self.media, llm_settings=settings)
            self.assertEqual(errors[0]["field"], "postprocessResegmentMaxChars")

    def test_translation_prefilter_default_and_false_survive_plan_and_request(self) -> None:
        settings = {"deepseek": {"apiKey": "test-key", "baseUrl": "https://example.test/v1", "model": "test", "verified": "1"}}
        for option, expected in (({}, True), ({"skipTargetLanguage": True}, True), ({"skipTargetLanguage": False}, False)):
            with self.subTest(option=option):
                plan = self.plan({"id": "translate", "enabled": True, "target": "zh", **option})
                normalized = normalize_plan(plan)
                self.assertEqual(next(s for s in normalized["steps"] if s["id"] == "translate")["skipTargetLanguage"], expected)
                with mock.patch("maw.postprocess_pipeline.run_llm_postprocess",
                                return_value=SubtitleArtifact(self.project, self.srt, self.project, self.srt)) as process:
                    run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project, srt_path=self.srt,
                                             env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings=settings)
                self.assertEqual(process.call_args.args[0].skip_target_language, expected)

    def test_ai_cleanup_notes_survive_plan_normalization_and_request(self) -> None:
        step = self.match_step()
        step.update(aiCleanup=True, aiCleanupNotes="  保留所有数字  ")
        plan = normalize_plan(self.plan(step))
        self.assertFalse(plan["steps"][0]["enabled"])
        self.assertEqual(plan["steps"][1]["customPrompt"], "保留所有数字")
        with mock.patch("maw.postprocess_pipeline.run_ai_cleanup",
                        return_value=SubtitleArtifact(self.project, self.srt, self.project, self.srt)) as cleanup:
            run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project,
                                     srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None,
                                     cancel_event=Event(), llm_settings={"deepseek": {
                                         "apiKey": "fake", "baseUrl": "https://example.test", "model": "fake", "verified": "1"}})
        self.assertEqual(cleanup.call_args.args[0].notes, "保留所有数字")

    def test_verified_loopback_slots_allow_empty_api_key_in_auto_steps(self) -> None:
        for slot in ("custom", "custom2", "custom3"):
            for endpoint in ("http://127.0.0.1:1234/v1", "http://localhost:11434/v1", "http://[::1]:1234/v1"):
                settings = {slot: {"apiKey": "", "baseUrl": endpoint, "model": "local", "verified": "1"}}
                for step_id in ("proofread", "resegment", "translate", "match"):
                    with self.subTest(slot=slot, endpoint=endpoint, step=step_id):
                        step = self.match_step() if step_id == "match" else {"id": step_id, "enabled": True}
                        step.update(providerId=slot, aiCleanup=True)
                        _, errors = validate_plan(self.plan(step), env_path=self.env_path, media_path=self.media, llm_settings=settings)
                        self.assertEqual(errors, ())
                settings[slot]["verified"] = ""
                _, errors = validate_plan(self.plan({"id": "proofread", "enabled": True, "providerId": slot}), env_path=self.env_path, media_path=self.media, llm_settings=settings)
                self.assertEqual(errors[0]["field"], "llmModel")

    def test_auto_steps_still_require_keys_for_remote_or_builtin_providers(self) -> None:
        for slot, endpoint in (("custom", "https://example.test/v1"), ("deepseek", "http://localhost:1234/v1")):
            with self.subTest(slot=slot):
                settings = {slot: {"apiKey": "", "baseUrl": endpoint, "model": "local", "verified": "1"}}
                _, errors = validate_plan(self.plan({"id": "proofread", "enabled": True, "providerId": slot}), env_path=self.env_path, media_path=self.media, llm_settings=settings)
                self.assertEqual(errors[0]["field"], "llmApiKey")

    def test_default_plan_is_disabled_and_ordered(self) -> None:
        plan = default_postprocess_plan()

        self.assertFalse(plan["enabled"])
        self.assertTrue(plan["retainIntermediate"])
        self.assertEqual([step["id"] for step in plan["steps"]], ["match", "cleanup", "replace", "proofread", "resegment", "ocr", "translate", "burn"])
        self.assertEqual(plan["steps"][2]["conversion"], "off")
        translate_step = next(step for step in plan["steps"] if step["id"] == "translate")
        self.assertFalse(translate_step["mergeBilingual"])
        self.assertEqual(plan["steps"][0]["matchMode"], "script")
        self.assertEqual(plan["steps"][0]["extraSplitPunctuation"], ["，", "。", "？", "！", "；", ",", ".", ";", "?", "!"])
        self.assertEqual(plan["steps"][0]["preservePunctuation"], ["？", "！", "?", "!"])
        self.assertFalse(plan["steps"][0]["cleanMarkdownSymbols"])
        self.assertEqual(plan["steps"][-1]["videoEncoder"], "auto")

    def test_normalize_plan_migrates_legacy_preserved_question_marks(self) -> None:
        plan = default_postprocess_plan()
        plan["version"] = 1
        plan["steps"][0]["extraSplitPunctuation"] = []
        plan["steps"][0]["preservePunctuation"] = ["？", "！"]

        normalized = normalize_plan(plan)

        self.assertEqual(normalized["steps"][0]["extraSplitPunctuation"], ["？", "！", "，", "。", "；", ",", ".", ";", "?", "!"])

    def test_normalize_plan_migrates_v1_plan_to_full_default_split_symbols(self) -> None:
        # v1 计划依赖隐式基础断句集（，。,.）；迁移把默认清单一次性并入，
        # 用户自定义符号顺序保持在前、缺失的默认符号追加在后。
        raw = {
            "version": 1,
            "enabled": False,
            "steps": [
                {
                    "id": "match",
                    "enabled": True,
                    "extraSplitPunctuation": ["？", "！", ","],
                    "preservePunctuation": ["？", "！"],
                },
            ],
        }

        normalized = normalize_plan(raw)

        self.assertEqual(
            normalized["steps"][0]["extraSplitPunctuation"],
            ["？", "！", ",", "，", "。", "；", ".", ";", "?", "!"],
        )

    def test_normalize_plan_keeps_customized_current_plan_split_symbols(self) -> None:
        raw = {
            "version": POSTPROCESS_PLAN_VERSION,
            "enabled": False,
            "steps": [
                {
                    "id": "match",
                    "enabled": True,
                    "extraSplitPunctuation": ["~"],
                    "preservePunctuation": [],
                },
            ],
        }

        normalized = normalize_plan(raw)

        self.assertEqual(normalized["steps"][0]["extraSplitPunctuation"], ["~"])

    def test_normalize_plan_defaults_retain_intermediate_for_legacy_plan(self) -> None:
        normalized = normalize_plan({"enabled": True, "steps": []})

        self.assertTrue(normalized["retainIntermediate"])

        normalized = normalize_plan({"enabled": True, "retainIntermediate": False, "steps": []})

        self.assertFalse(normalized["retainIntermediate"])

    def test_normalize_plan_preserves_ocr_video_path_mode(self) -> None:
        plan = default_postprocess_plan()
        plan["steps"] = [{"id": "ocr", "enabled": True, "videoPath": "D:\\Media\\manual.mov", "videoPathMode": "manual"}]

        normalized = normalize_plan(plan)

        ocr = next(step for step in normalized["steps"] if step["id"] == "ocr")
        self.assertEqual(ocr["videoPath"], "D:\\Media\\manual.mov")
        self.assertEqual(ocr["videoPathMode"], "manual")

        plan["steps"][0]["videoPathMode"] = "invalid"
        normalized = normalize_plan(plan)
        ocr = next(step for step in normalized["steps"] if step["id"] == "ocr")
        self.assertEqual(ocr["videoPathMode"], "")

    def test_normalize_plan_sanitizes_bilingual_line_order(self) -> None:
        plan = default_postprocess_plan()
        plan["steps"] = [{"id": "translate", "enabled": True, "target": "zh", "bilingualLineOrder": "sideways"}]

        normalized = normalize_plan(plan)

        translate = next(step for step in normalized["steps"] if step["id"] == "translate")
        self.assertEqual(translate["bilingualLineOrder"], "")

        plan["steps"][0]["bilingualLineOrder"] = "original_first"
        normalized = normalize_plan(plan)
        translate = next(step for step in normalized["steps"] if step["id"] == "translate")
        self.assertEqual(translate["bilingualLineOrder"], "original_first")

    def test_match_mode_is_preserved_when_normalizing_plan(self) -> None:
        plan = default_postprocess_plan()
        plan["enabled"] = True
        script = self.root / "script.txt"
        script.write_text("正字\n保留\n", encoding="utf-8")
        plan["steps"] = [{"id": "match", "enabled": True, "scriptPath": str(script), "matchMode": "text"}]

        normalized, errors = validate_plan(plan, env_path=self.env_path, media_path=self.media, ffmpeg_path=None)

        self.assertEqual(errors, ())
        self.assertEqual(normalized["steps"][0]["matchMode"], "text")
        self.assertEqual(normalized["steps"][0]["scriptSourceMode"], "file")

    def test_auto_match_uses_only_selected_manuscript_source(self) -> None:
        step = {**self.match_step(), "scriptSourceMode": "text", "scriptText": " \n"}
        _, errors = validate_plan(self.plan(step), env_path=self.env_path, media_path=self.media)
        self.assertEqual([error["field"] for error in errors], ["postprocessScriptText"])

        step["scriptText"] = "错字。\n保留！"
        step["scriptPath"] = str(self.root / "missing.txt")
        step["matchMode"] = "text"
        plan, errors = validate_plan(self.plan(step), env_path=self.env_path, media_path=self.media)
        self.assertEqual(errors, ())
        self.assertEqual(plan["steps"][0]["scriptText"], step["scriptText"])
        result = run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project,
            srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event())
        project = json.loads(result.project_path.read_text(encoding="utf-8"))
        self.assertEqual([segment["text"] for segment in main_segments(project)], ["错字。", "保留！"])

    def test_markdown_cleanup_setting_is_preserved_when_normalizing_plan(self) -> None:
        plan = default_postprocess_plan()
        plan["steps"] = [{"id": "match", "enabled": True, "cleanMarkdownSymbols": False}]

        normalized = normalize_plan(plan)

        self.assertFalse(normalized["steps"][0]["cleanMarkdownSymbols"])

    def test_validation_allows_conversion_without_replacement_rules(self) -> None:
        plan, errors = validate_plan(self.plan(self.conversion_step()), env_path=self.env_path, media_path=self.media, ffmpeg_path=None)

        self.assertEqual(errors, ())
        self.assertEqual(plan["steps"][2]["conversion"], "to_traditional")

    def test_validation_preserves_taiwan_traditional_conversion_mode(self) -> None:
        plan, errors = validate_plan(self.plan(self.conversion_step("to_traditional_twp")), env_path=self.env_path, media_path=self.media, ffmpeg_path=None)

        self.assertEqual(errors, ())
        self.assertEqual(plan["steps"][2]["conversion"], "to_traditional_twp")

    def test_validation_preserves_hong_kong_traditional_conversion_mode(self) -> None:
        plan, errors = validate_plan(self.plan(self.conversion_step("to_traditional_hk")), env_path=self.env_path, media_path=self.media, ffmpeg_path=None)

        self.assertEqual(errors, ())
        self.assertEqual(plan["steps"][2]["conversion"], "to_traditional_hk")

    def test_pipeline_runs_conversion_before_translation_steps(self) -> None:
        self.project.write_text(
            json.dumps({"segments": [{"id": "main-001", "start": 0, "end": 1000, "text": "软件"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        self.srt.write_text("1\n00:00:00,000 --> 00:00:01,000\n软件\n", encoding="utf-8")
        translation_input: list[str] = []

        def fake_translate(request: LlmPostprocessRequest, *, complete: object, on_status: object, is_cancelled) -> SubtitleArtifact:
            del complete, on_status
            project_path = request.project_path
            output_directory = request.output_directory
            if not isinstance(project_path, Path) or not isinstance(output_directory, Path):
                raise AssertionError("translation request should contain project paths")
            payload = json.loads(project_path.read_text(encoding="utf-8"))
            translation_input.append(main_segments(payload)[0]["text"])
            main_segments(payload)[0]["text"] = "Translation"
            translated_project = output_directory / "translated.mosp"
            translated_srt = output_directory / "translated.srt"
            translated_project.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
            translated_srt.write_text("1\n00:00:00,000 --> 00:00:01,000\nTranslation\n", encoding="utf-8")
            return SubtitleArtifact(project_path, request.srt_path, translated_project, translated_srt)

        translate_step = {"id": "translate", "enabled": True, "providerId": "deepseek", "target": "en", "customPrompt": ""}
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_translate):
            result = run_postprocess_pipeline(
                self.plan(self.conversion_step(), translate_step),
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=None,
                cancel_event=Event(),
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}},
            )

        self.assertEqual(translation_input, ["軟件"])
        self.assertIsNotNone(result.translated_srt_path)
        self.assertIn("Translation", result.translated_srt_path.read_text(encoding="utf-8"))

    def test_translation_keeps_main_track_and_adds_extension_track(self) -> None:
        source_payload = {
            "segments": [
                {"id": "main-001", "start": 0, "end": 1000, "text": "原文一", "items": [{"text": "原文一", "start": 0, "end": 1000}]},
                {"id": "main-002", "start": 1100, "end": 2000, "text": "原文二"},
            ],
        }
        translated_payload = {
            "segments": [
                {"id": "main-001", "start": 0, "end": 1000, "text": "Translation one"},
                {"id": "main-002", "start": 1100, "end": 2000, "text": "Translation two"},
            ],
        }
        self.project.write_text(json.dumps(source_payload, ensure_ascii=False), encoding="utf-8")
        translated_project = self.root / "translated.mosp"
        translated_srt = self.root / "translated.srt"
        translated_project.write_text(json.dumps(translated_payload, ensure_ascii=False), encoding="utf-8")
        translated_srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nTranslation one\n\n2\n00:00:01,100 --> 00:00:02,000\nTranslation two\n",
            encoding="utf-8",
        )

        result = _attach_translation_track(
            source_project_path=self.project,
            source_srt_path=self.srt,
            translated_artifact=SubtitleArtifact(self.project, self.srt, translated_project, translated_srt),
            target="en",
            output_directory=self.root / "run",
            media_path=self.media,
        )
        combined = json.loads(result.project_path.read_text(encoding="utf-8"))

        self.assertEqual((result.project_path.parent / combined["media"]).resolve(), self.media.resolve())
        self.assertEqual([segment["text"] for segment in main_segments(combined)], ["原文一", "原文二"])
        self.assertEqual(main_segments(combined)[0]["items"][0]["text"], "原文一")
        self.assertTrue(extension_tracks(combined)[0]["enabled"])
        track = extension_tracks(combined)[0]
        self.assertEqual(track["language"], "en")
        self.assertEqual([segment["text"] for segment in track["segments"]], ["Translation one", "Translation two"])
        self.assertEqual(len(combined["bindings"]), 2)
        self.assertIn("原文一", result.srt_path.read_text(encoding="utf-8"))
        self.assertNotIn("Translation one", result.srt_path.read_text(encoding="utf-8"))
        self.assertEqual(result.translated_srt_path.read_text(encoding="utf-8").count("Translation"), 2)

        final_project, final_srt, final_translated_srt = _publish_final(
            self.project,
            self.srt,
            result.project_path,
            result.srt_path,
            translated_srt=result.translated_srt_path,
            translation_target="en",
            ui_language="en",
        )
        self.assertEqual(final_project.name, "clip.postprocess.mosp")
        self.assertEqual(final_srt.name, "clip.postprocess.srt")
        self.assertEqual(final_translated_srt.name, "clip.postprocess.translate-en.srt")
        self.assertIn("Translation one", final_translated_srt.read_text(encoding="utf-8"))

        localized_project, localized_srt, localized_translated_srt = _publish_final(
            self.project,
            self.srt,
            result.project_path,
            result.srt_path,
            translated_srt=result.translated_srt_path,
            translation_target="en",
            ui_language="zh",
        )
        self.assertEqual(localized_project.name, "clip.后处理.mosp")
        self.assertEqual(localized_srt.name, "clip.后处理.srt")
        self.assertEqual(localized_translated_srt.name, "clip.后处理.翻译为英文.srt")
        self.assertIn("Translation one", localized_translated_srt.read_text(encoding="utf-8"))

    def test_publish_final_localizes_translated_srt_name_by_ui_language(self) -> None:
        translated_project = self.root / "translated.mosp"
        translated_srt = self.root / "translated.srt"
        translated_project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "译文"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        translated_srt.write_text("1\n00:00:00,000 --> 00:00:01,000\n译文\n", encoding="utf-8")

        zh = _publish_final(
            self.project,
            self.srt,
            translated_project,
            translated_srt,
            translated_srt=translated_srt,
            translation_target="zh",
            ui_language="zh",
        )
        self.assertEqual(zh[2].name, "clip.后处理.翻译为中文.srt")

        en_source = self.root / "clip-en.srt"
        en_source.write_text(self.srt.read_text(encoding="utf-8"), encoding="utf-8")
        en_project = self.root / "clip-en.mosp"
        en_project.write_text(self.project.read_text(encoding="utf-8"), encoding="utf-8")
        en = _publish_final(
            en_project,
            en_source,
            translated_project,
            translated_srt,
            translated_srt=translated_srt,
            translation_target="en",
            ui_language="en",
        )
        self.assertEqual(en[2].name, "clip-en.postprocess.translate-en.srt")
        self.assertIn("译文", en[2].read_text(encoding="utf-8"))

    def test_pipeline_keeps_blank_strict_translation_cue_in_place(self) -> None:
        self.project.write_text(
            json.dumps({
                "segments": [
                    {"id": "main-001", "start": 0, "end": 1000, "text": "第一句"},
                    {"id": "main-002", "start": 1100, "end": 2000, "text": ""},
                    {"id": "main-003", "start": 2100, "end": 3000, "text": "第三句"},
                ],
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        self.srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n第一句\n\n"
            "2\n00:00:01,100 --> 00:00:02,000\n\n"
            "3\n00:00:02,100 --> 00:00:03,000\n第三句\n",
            encoding="utf-8",
        )
        requested_cues: list[list[str]] = []

        def fake_complete(_settings: object, _prompt: str, cues: list[dict[str, object]], *, is_cancelled) -> dict[str, object]:
            requested_cues.append([str(cue["id"]) for cue in cues])
            return {
                "groups": [
                    {"id": str(cue["id"]), "text": f"译文 {cue['id']}"}
                    for cue in cues
                ],
            }

        translate_step = {"id": "translate", "enabled": True, "providerId": "deepseek", "target": "en", "customPrompt": ""}
        with mock.patch("maw.postprocess_pipeline.complete_subtitle_groups", side_effect=fake_complete):
            result = run_postprocess_pipeline(
                self.plan(translate_step, retain=True),
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=None,
                cancel_event=Event(),
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}},
            )

        self.assertEqual(requested_cues, [["c0001", "c0003"]])
        combined = json.loads(result.project_path.read_text(encoding="utf-8"))
        track = extension_tracks(combined)[0]
        self.assertEqual([segment["start"] for segment in track["segments"]], [0, 1100, 2100])
        self.assertEqual([segment["end"] for segment in track["segments"]], [1000, 2000, 3000])
        self.assertEqual([segment["text"] for segment in track["segments"]][0::2], ["译文 c0001", "译文 c0003"])
        self.assertFalse(str(track["segments"][1]["text"]).strip())
        self.assertEqual(
            [binding["source"]["segment_id"] for binding in combined["bindings"]],
            ["main-001", "main-002", "main-003"],
        )

    def test_failed_translation_is_skipped_without_fake_bilingual_output(self):
        step = {"id": "translate", "enabled": True, "target": "en", "mergeBilingual": True}
        provider_error = LlmClientError("HTTP 400: invalid request", category="provider_response", status_code=400)
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=provider_error):
            result = run_postprocess_pipeline(self.plan(step), media_path=self.media, project_path=self.project,
                srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(),
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}})
        self.assertEqual(result.skipped_steps, ("translate",))
        self.assertEqual(result.completed_steps, ())
        self.assertTrue(result.run_directory.is_dir())
        self.assertNotIn("双语", result.project_path.name)
        self.assertIsNone(result.translated_srt_path)
        self.assertIn("HTTP 400", "\n".join(result.warnings))
        manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["steps"][0]["status"], "skipped")
        self.assertEqual(manifest["steps"][0]["category"], "provider_response")
        self.assertEqual(manifest["steps"][0]["httpStatus"], 400)

    def test_ai_failures_use_last_successful_input_and_keep_failure_files(self):
        from maw.postprocess_pipeline import _run_step
        calls = []
        events = []
        ai_steps = [{"id": name, "enabled": True} for name in ("cleanup", "proofread", "resegment", "translate")]
        def run(step, **kwargs):
            calls.append((step["id"], main_segments(json.loads(kwargs["project_path"].read_text(encoding="utf-8")))[0]["text"]))
            if step["id"] != "replace":
                (kwargs["output_directory"] / (step["id"] + "-partial.txt")).write_text("failed output", encoding="utf-8")
                raise LlmClientError("invalid model response", category="protocol")
            return _run_step(step, **kwargs)
        with mock.patch("maw.postprocess_pipeline._run_step", side_effect=run):
            result = run_postprocess_pipeline(self.plan(*ai_steps, self.replace_step()), media_path=self.media,
                project_path=self.project, srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None,
                cancel_event=Event(), on_event=events.append,
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}})
        self.assertEqual(calls, [("cleanup", "错字"), ("replace", "错字"), ("proofread", "正字"), ("resegment", "正字"), ("translate", "正字")])
        self.assertEqual(result.completed_steps, ("replace",))
        self.assertEqual(result.skipped_steps, ("cleanup", "proofread", "resegment", "translate"))
        self.assertIn("正字", result.srt_path.read_text(encoding="utf-8"))
        self.assertEqual(main_segments(json.loads(self.project.read_text(encoding="utf-8")))[0]["text"], "错字")
        self.assertEqual(len(list(result.run_directory.glob("*-partial.txt"))), 4)
        failures = sorted(result.run_directory.glob("failed-*"))
        self.assertEqual(len(failures), 4)
        self.assertEqual(main_segments(json.loads((failures[0] / "input.mosp").read_text(encoding="utf-8")))[0]["text"], "错字")
        self.assertFalse((failures[1] / "input.mosp").exists())
        self.assertFalse((failures[1] / "input.srt").exists())
        self.assertTrue(all((folder / "failure.md").is_file() for folder in failures))
        self.assertTrue(all((folder / "input.srt").is_file() for folder in (failures[0], *failures[2:])))
        self.assertEqual(events[-1]["skippedSteps"], list(result.skipped_steps))
        self.assertEqual(len(events[-1]["warnings"]), 4)

    def test_ai_cancel_and_file_errors_still_stop_the_pipeline(self):
        for failure, expected in ((LlmClientError("cancel", category="cancelled"), PostprocessCancelled), (OSError("disk full"), PostprocessPipelineError)):
            with self.subTest(failure=type(failure).__name__), mock.patch("maw.postprocess_pipeline._run_step", side_effect=failure) as run:
                with self.assertRaises(expected):
                    run_postprocess_pipeline(self.plan({"id": "cleanup", "enabled": True}, self.replace_step()),
                        media_path=self.media, project_path=self.project, srt_path=self.srt, env_path=self.env_path,
                        ffmpeg_path=None, cancel_event=Event(),
                        llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}})
                self.assertEqual(run.call_count, 1)

    def test_resume_preserves_a_previously_skipped_ai_step(self):
        settings = {"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}}
        plan = self.plan({"id": "cleanup", "enabled": True}, self.replace_step())
        def fail(step, **_kwargs):
            if step["id"] == "cleanup":
                raise LlmClientError("bad reply", category="protocol")
            raise OSError("disk unavailable")
        with mock.patch("maw.postprocess_pipeline._run_step", side_effect=fail):
            with self.assertRaises(PostprocessPipelineError) as caught:
                run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project, srt_path=self.srt,
                    env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings=settings)
        error = caught.exception
        result = run_postprocess_pipeline(plan, media_path=self.media, project_path=self.project, srt_path=self.srt,
            env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(), llm_settings=settings,
            resume_directory=error.run_directory, resume_from=error.failed_index,
            resume_project_path=error.current_project, resume_srt_path=error.current_srt)
        self.assertEqual(result.skipped_steps, ("cleanup",))
        self.assertEqual(result.completed_steps, ("replace",))
        self.assertIn("bad reply", "\n".join(result.warnings))
        self.assertTrue(result.run_directory.exists())

    def test_failed_bilingual_combination_keeps_translation_artifacts_but_burns_original(self):
        calls = []
        def run(step, **kwargs):
            calls.append((step["id"], kwargs["srt_path"]))
            if step["id"] == "translate":
                project, srt = kwargs["output_directory"] / "partial.mosp", kwargs["output_directory"] / "partial.srt"
                project.write_bytes(self.project.read_bytes())
                srt.write_text("not applied", encoding="utf-8")
                return SubtitleArtifact(self.project, self.srt, project, srt)
            return SubtitleArtifact(self.project, self.srt, None, None)
        settings = {"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}}
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.touch()
        with mock.patch("maw.postprocess_pipeline._run_step", side_effect=run), mock.patch("maw.postprocess_pipeline._merge_bilingual_subtitles", side_effect=ValueError("invalid translation mapping")):
            result = run_postprocess_pipeline(self.plan({"id": "translate", "enabled": True, "target": "en", "mergeBilingual": True}, {"id": "burn", "enabled": True}),
                media_path=self.media, project_path=self.project, srt_path=self.srt, env_path=self.env_path,
                ffmpeg_path=ffmpeg, cancel_event=Event(), llm_settings=settings)
        self.assertEqual(calls, [("translate", self.srt), ("burn", self.srt)])
        self.assertNotIn("双语", result.project_path.name)
        self.assertTrue(any(path.read_text(encoding="utf-8") == "not applied" for path in result.run_directory.glob("*.srt")))

    def test_translation_merge_preserves_editable_tracks_and_translation_intermediate(self) -> None:
        translated_project = self.root / "translated.mosp"
        translated_srt = self.root / "translated.srt"
        translated_project.write_text(
            json.dumps({
                "segments": [
                    {"start": 0, "end": 1000, "text": "Translation one"},
                    {"start": 1100, "end": 2000, "text": "Translation two"},
                ]
            }),
            encoding="utf-8",
        )
        translated_srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nTranslation one\n\n2\n00:00:01,100 --> 00:00:02,000\nTranslation two\n",
            encoding="utf-8",
        )

        def fake_translate(request: LlmPostprocessRequest, *, complete: object, on_status: object, is_cancelled) -> SubtitleArtifact:
            del complete, on_status
            output_directory = request.output_directory
            if not isinstance(output_directory, Path):
                raise AssertionError("translation request should contain an output directory")
            output_project = output_directory / translated_project.name
            output_srt = output_directory / translated_srt.name
            output_project.write_text(translated_project.read_text(encoding="utf-8"), encoding="utf-8")
            output_srt.write_text(translated_srt.read_text(encoding="utf-8"), encoding="utf-8")
            return SubtitleArtifact(request.project_path, request.srt_path, output_project, output_srt)

        translate_step = {
            "id": "translate",
            "enabled": True,
            "providerId": "deepseek",
            "target": "en",
            "mergeBilingual": True,
            "customPrompt": "",
        }
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_translate):
            result = run_postprocess_pipeline(
                self.plan(translate_step, retain=True),
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=None,
                cancel_event=Event(),
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}},
                ui_language="en",
            )

        merged = json.loads(result.project_path.read_text(encoding="utf-8"))
        self.assertEqual([segment["text"] for segment in main_segments(merged)], ["错字", "保留"])
        self.assertEqual([s["text"] for s in extension_tracks(merged)[-1]["segments"]], ["Translation one", "Translation two"])
        self.assertIn("错字\nTranslation one", result.srt_path.read_text(encoding="utf-8"))
        self.assertIsNone(result.translated_srt_path)
        self.assertEqual(result.project_path.name, "clip.postprocess.bilingual.mosp")
        self.assertEqual(result.srt_path.name, "clip.postprocess.bilingual.srt")
        # zh 界面终稿双语命名本地化：.后处理.双语合一（en 保持 .postprocess.bilingual）。
        zh_project, zh_srt, zh_translated = _publish_final(
            self.project,
            self.srt,
            result.project_path,
            result.srt_path,
            translated_srt=None,
            translation_target="en",
            bilingual=True,
            ui_language="zh",
        )
        self.assertEqual(zh_project.name, "clip.后处理.双语合一.mosp")
        self.assertEqual(zh_srt.name, "clip.后处理.双语合一.srt")
        self.assertIsNone(zh_translated)
        self.assertTrue(result.run_directory.is_dir())
        initial_project = result.run_directory / "clip.postprocess.0.original.mosp"
        initial_srt = result.run_directory / "clip.postprocess.0.original.srt"
        intermediate_project = result.run_directory / "clip.postprocess.1.translate-en.mosp"
        intermediate_srt = result.run_directory / "clip.postprocess.1.translate-en.srt"
        merged_project = result.run_directory / "clip.postprocess.2.bilingual.mosp"
        merged_srt = result.run_directory / "clip.postprocess.2.bilingual.srt"
        for path in (initial_project, initial_srt, intermediate_project, intermediate_srt, merged_project, merged_srt):
            self.assertTrue(path.is_file(), path)
        self.assertEqual(initial_project.read_text(encoding="utf-8"), self.project.read_text(encoding="utf-8"))
        self.assertEqual(initial_srt.read_text(encoding="utf-8"), self.srt.read_text(encoding="utf-8"))
        self.assertIn("Translation one", intermediate_srt.read_text(encoding="utf-8"))
        self.assertFalse((result.run_directory / translated_project.name).exists())
        self.assertFalse((result.run_directory / translated_srt.name).exists())
        self.assertTrue(extension_tracks(json.loads(result.project_path.read_text(encoding="utf-8"))))
        self.assertFalse((self.root / "clip.postprocess.translate-en.srt").exists())
        manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["initialProjectPath"], str(initial_project.resolve()))
        self.assertEqual(manifest["initialSrtPath"], str(initial_srt.resolve()))
        self.assertNotIn("finalTranslatedSrtPath", manifest)
        step_manifest = manifest["steps"][0]
        self.assertEqual(step_manifest["translationIntermediateProjectPath"], str(intermediate_project.resolve()))
        self.assertEqual(step_manifest["translationIntermediateSrtPath"], str(intermediate_srt.resolve()))
        self.assertEqual(step_manifest["projectPath"], str(merged_project.resolve()))
        self.assertEqual(step_manifest["srtPath"], str(merged_srt.resolve()))

    def test_translation_embed_publishes_single_track_and_keeps_translation_intermediate(self) -> None:
        # 回填单语：译文替换对应原文（与主字幕相同的句子逐字节保留），最终只
        # 发布单条字幕；独立翻译产物保留为中间产物。
        translated_project = self.root / "translated.mosp"
        translated_srt = self.root / "translated.srt"
        translated_project.write_text(
            json.dumps({
                "segments": [
                    {"start": 0, "end": 1000, "text": "Translation one"},
                    {"start": 1100, "end": 2000, "text": "保留"},
                ]
            }),
            encoding="utf-8",
        )
        translated_srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nTranslation one\n\n2\n00:00:01,100 --> 00:00:02,000\n保留\n",
            encoding="utf-8",
        )

        def fake_translate(request: LlmPostprocessRequest, *, complete: object, on_status: object, is_cancelled) -> SubtitleArtifact:
            del complete, on_status
            output_directory = request.output_directory
            if not isinstance(output_directory, Path):
                raise AssertionError("translation request should contain an output directory")
            output_project = output_directory / translated_project.name
            output_srt = output_directory / translated_srt.name
            output_project.write_text(translated_project.read_text(encoding="utf-8"), encoding="utf-8")
            output_srt.write_text(translated_srt.read_text(encoding="utf-8"), encoding="utf-8")
            return SubtitleArtifact(request.project_path, request.srt_path, output_project, output_srt)

        translate_step = {
            "id": "translate",
            "enabled": True,
            "providerId": "deepseek",
            "target": "en",
            "embedTranslations": True,
            "customPrompt": "",
        }
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_translate):
            result = run_postprocess_pipeline(
                self.plan(translate_step, retain=True),
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=None,
                cancel_event=Event(),
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}},
                ui_language="en",
            )

        embedded = json.loads(result.project_path.read_text(encoding="utf-8"))
        self.assertEqual([segment["text"] for segment in main_segments(embedded)], ["Translation one", "保留"])
        self.assertNotIn("multi_subtitle", embedded)
        self.assertIsNone(result.translated_srt_path)
        self.assertEqual(result.project_path.name, "clip.postprocess.backfill.mosp")
        self.assertEqual(result.srt_path.name, "clip.postprocess.backfill.srt")
        # zh 界面终稿回填命名本地化：.后处理.回填（en 保持 .postprocess.backfill）。
        zh_project, zh_srt, zh_translated = _publish_final(
            self.project,
            self.srt,
            result.project_path,
            result.srt_path,
            translated_srt=None,
            translation_target="en",
            backfill=True,
            ui_language="zh",
        )
        self.assertEqual(zh_project.name, "clip.后处理.回填.mosp")
        self.assertEqual(zh_srt.name, "clip.后处理.回填.srt")
        self.assertIsNone(zh_translated)
        intermediate_srt = result.run_directory / "clip.postprocess.1.translate-en.srt"
        backfill_srt = result.run_directory / "clip.postprocess.2.backfill.srt"
        self.assertTrue(intermediate_srt.is_file())
        self.assertTrue(backfill_srt.is_file())
        self.assertFalse((result.run_directory / translated_srt.name).exists())
        manifest = json.loads((result.run_directory / "manifest.json").read_text(encoding="utf-8"))
        self.assertNotIn("finalTranslatedSrtPath", manifest)
        step_manifest = manifest["steps"][0]
        self.assertEqual(step_manifest["translationIntermediateProjectPath"], str((result.run_directory / "clip.postprocess.1.translate-en.mosp").resolve()))
        self.assertEqual(step_manifest["translationIntermediateSrtPath"], str(intermediate_srt.resolve()))
        self.assertEqual(step_manifest["projectPath"], str((result.run_directory / "clip.postprocess.2.backfill.mosp").resolve()))
        self.assertEqual(step_manifest["srtPath"], str(backfill_srt.resolve()))

    def test_attach_translation_track_skips_extension_segments_identical_to_main(self) -> None:
        # 副轨去重：译文与主字幕相同的句子不再重复进入副轨与绑定。
        source_ids = [segment["id"] for segment in main_segments(read_project(self.project))]
        translated_project = self.root / "translated.mosp"
        translated_srt = self.root / "translated.srt"
        translated_project.write_text(
            json.dumps({
                "segments": [
                    {"id": source_ids[0], "start": 0, "end": 1000, "text": "Translation one"},
                    {"id": source_ids[1], "start": 1100, "end": 2000, "text": "保留"},
                ]
            }),
            encoding="utf-8",
        )
        translated_srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\nTranslation one\n\n2\n00:00:01,100 --> 00:00:02,000\n保留\n",
            encoding="utf-8",
        )
        artifact = SubtitleArtifact(self.project, self.srt, translated_project, translated_srt)

        result = _attach_translation_track(
            source_project_path=self.project,
            source_srt_path=self.srt,
            translated_artifact=artifact,
            target="en",
            output_directory=self.root,
        )

        combined = json.loads(result.project_path.read_text(encoding="utf-8"))
        track = extension_tracks(combined)[0]
        self.assertEqual([segment["text"] for segment in track["segments"]], ["Translation one"])
        self.assertEqual([binding["source"]["segment_id"] for binding in combined["bindings"]], [source_ids[0]])
        self.assertIn("未重复添加", "\n".join(result.warnings))

    def test_validation_rejects_bilingual_and_embed_together(self) -> None:
        translate_step = {
            "id": "translate",
            "enabled": True,
            "providerId": "deepseek",
            "target": "en",
            "mergeBilingual": True,
            "embedTranslations": True,
            "customPrompt": "",
        }
        _plan, errors = validate_plan(
            self.plan(translate_step),
            env_path=self.env_path,
            media_path=self.media,
            ffmpeg_path=None,
            llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}},
        )

        self.assertEqual([error["field"] for error in errors], ["autoTranslateMergeBilingual"])

    def test_chinese_translation_merge_puts_translation_first(self) -> None:
        translated_project = self.root / "translated.mosp"
        translated_srt = self.root / "translated.srt"
        translated_project.write_text(
            json.dumps({
                "segments": [
                    {"start": 0, "end": 1000, "text": "中文一"},
                    {"start": 1100, "end": 2000, "text": "中文二"},
                ]
            }),
            encoding="utf-8",
        )
        translated_srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n中文一\n\n2\n00:00:01,100 --> 00:00:02,000\n中文二\n",
            encoding="utf-8",
        )

        def fake_translate(request: LlmPostprocessRequest, *, complete: object, on_status: object, is_cancelled) -> SubtitleArtifact:
            del complete, on_status
            output_directory = request.output_directory
            if not isinstance(output_directory, Path):
                raise AssertionError("translation request should contain an output directory")
            output_project = output_directory / translated_project.name
            output_srt = output_directory / translated_srt.name
            output_project.write_text(translated_project.read_text(encoding="utf-8"), encoding="utf-8")
            output_srt.write_text(translated_srt.read_text(encoding="utf-8"), encoding="utf-8")
            return SubtitleArtifact(request.project_path, request.srt_path, output_project, output_srt)

        translate_step = {
            "id": "translate",
            "enabled": True,
            "providerId": "deepseek",
            "target": "zh",
            "mergeBilingual": True,
            "customPrompt": "",
        }
        with mock.patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=fake_translate):
            result = run_postprocess_pipeline(
                self.plan(translate_step, retain=True),
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=None,
                cancel_event=Event(),
                llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}},
                ui_language="en",
            )

        merged = json.loads(result.project_path.read_text(encoding="utf-8"))
        self.assertEqual([segment["text"] for segment in main_segments(merged)], ["错字", "保留"])
        self.assertEqual([s["text"] for s in extension_tracks(merged)[-1]["segments"]], ["中文一", "中文二"])
        self.assertEqual(result.project_path.name, "clip.postprocess.bilingual.mosp")
        self.assertEqual(result.srt_path.name, "clip.postprocess.bilingual.srt")
        self.assertIn("中文一\n错字", result.srt_path.read_text(encoding="utf-8"))

    def test_validation_requires_a_step_and_checks_ocr_dependencies(self) -> None:
        empty_plan = default_postprocess_plan()
        empty_plan["enabled"] = True
        _, empty_errors = validate_plan(empty_plan, env_path=self.env_path, media_path=self.media, ffmpeg_path=None)
        self.assertEqual(empty_errors[0]["field"], "autoPostprocessEnabled")

        ocr = {"id": "ocr", "enabled": True, "videoPath": str(self.root / "clip.mp4"), "regionMode": "custom", "regionX1": 80, "regionY1": 0, "regionX2": 20, "regionY2": 100, "threshold": 0.5}
        _, errors = validate_plan(self.plan(ocr), env_path=self.env_path, media_path=self.media, ffmpeg_path=None)
        fields = [error["field"] for error in errors]
        self.assertEqual(fields[0], "ocrVideoPath")
        self.assertIn("ocrRegionX2", fields)
        self.assertIn("ocrVideoPath", fields)

    def test_validation_checks_burn_video_and_ffmpeg_dependencies(self) -> None:
        # 自动流程的烧录直接使用转写原媒体：媒体不必是视频（音频按绿幕处理），
        # 但文件必须存在；FFmpeg 缺失仍然独立报错。
        video = self.root / "clip.mp4"
        video.write_bytes(b"video")
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.write_bytes(b"ffmpeg")
        burn = {"id": "burn", "enabled": True}

        _, errors = validate_plan(self.plan(burn), env_path=self.env_path, media_path=self.root / "missing.mp4", ffmpeg_path=None)
        self.assertEqual([error["field"] for error in errors], ["mediaPath", "mediaPath"])

        _, errors = validate_plan(self.plan(burn), env_path=self.env_path, media_path=self.media, ffmpeg_path=None)
        self.assertEqual([error["field"] for error in errors], ["mediaPath"])

        _, errors = validate_plan(self.plan(burn), env_path=self.env_path, media_path=self.media, ffmpeg_path=ffmpeg)
        self.assertEqual(errors, ())

        _, errors = validate_plan(self.plan(burn), env_path=self.env_path, media_path=video, ffmpeg_path=ffmpeg)
        self.assertEqual(errors, ())

    def test_llm_verification_is_fingerprinted_without_storing_key(self) -> None:
        self.env_path.write_text(
            "MAW_POSTPROCESS_CUSTOM_API_KEY=sk-private\n"
            "MAW_POSTPROCESS_CUSTOM_BASE_URL=https://example.test/v1\n"
            "MAW_POSTPROCESS_CUSTOM_MODEL=demo\n",
            encoding="utf-8",
        )
        self.assertFalse(is_llm_verified(self.env_path, "custom"))
        record_llm_verification(self.env_path, "custom")
        self.assertTrue(is_llm_verified(self.env_path, "custom"))
        config_text = (self.root / "maw-postprocess.json").read_text(encoding="utf-8")
        self.assertNotIn("sk-private", config_text)
        self.assertNotIn("https://example.test", config_text)
        self.assertIn("verification", config_text)

        self.env_path.write_text(
            "MAW_POSTPROCESS_CUSTOM_API_KEY=sk-new\n"
            "MAW_POSTPROCESS_CUSTOM_BASE_URL=https://example.test/v1\n"
            "MAW_POSTPROCESS_CUSTOM_MODEL=demo\n",
            encoding="utf-8",
        )
        self.assertFalse(is_llm_verified(self.env_path, "custom"))

    def test_save_plan_keeps_only_versioned_plan_and_verification(self) -> None:
        plan = save_postprocess_plan(self.env_path, self.plan(self.replace_step()))
        config = load_postprocess_config(self.root / "maw-postprocess.json")

        self.assertEqual(plan["version"], 2)
        self.assertTrue(config["plan"]["enabled"])
        self.assertNotIn("apiKey", json.dumps(config, ensure_ascii=False))

    def test_llm_run_snapshot_is_immutable_and_contains_no_plan_secret(self) -> None:
        self.env_path.write_text(
            "MAW_POSTPROCESS_CUSTOM_API_KEY=sk-private\n"
            "MAW_POSTPROCESS_CUSTOM_BASE_URL=https://example.test/v1\n"
            "MAW_POSTPROCESS_CUSTOM_MODEL=demo\n",
            encoding="utf-8",
        )
        record_llm_verification(self.env_path, "custom")
        plan = self.plan({"id": "proofread", "enabled": True, "providerId": "custom"})

        snapshot = snapshot_postprocess_llm_settings(self.env_path, plan)
        self.assertEqual(snapshot["custom"]["apiKey"], "sk-private")
        self.assertEqual(snapshot["custom"]["baseUrl"], "https://example.test/v1")
        self.assertEqual(snapshot["custom"]["model"], "demo")
        self.assertEqual(snapshot["custom"]["verified"], "1")

        self.env_path.write_text(
            "MAW_POSTPROCESS_CUSTOM_API_KEY=sk-changed\n"
            "MAW_POSTPROCESS_CUSTOM_BASE_URL=https://changed.test/v1\n"
            "MAW_POSTPROCESS_CUSTOM_MODEL=changed\n",
            encoding="utf-8",
        )
        _normalized, errors = validate_plan(
            plan,
            env_path=self.env_path,
            media_path=self.media,
            ffmpeg_path=None,
            llm_settings=snapshot,
        )
        self.assertEqual(errors, ())
        self.assertNotIn("apiKey", json.dumps(plan, ensure_ascii=False))

    def test_pipeline_publishes_final_and_removes_successful_workspace_by_default(self) -> None:
        events: list[dict[str, object]] = []
        result = run_postprocess_pipeline(
            self.plan(self.replace_step()),
            media_path=self.media,
            project_path=self.project,
            srt_path=self.srt,
            env_path=self.env_path,
            ffmpeg_path=None,
            cancel_event=Event(),
            on_event=events.append,
            ui_language="zh",
        )

        self.assertTrue(result.project_path.is_file())
        self.assertTrue(result.srt_path.is_file())
        self.assertIsNone(result.translated_srt_path)
        self.assertFalse(result.run_directory.exists())
        # 中间产物清理后，只为这次运行而建的「后处理」根目录也一并移除。
        self.assertFalse((self.root / "_maw" / "后处理").exists())
        self.assertIn('"text": "错字"', self.project.read_text(encoding="utf-8"))
        self.assertIn("正字", result.srt_path.read_text(encoding="utf-8"))
        self.assertEqual([event["stage"] for event in events if event["stage"] in {"step_start", "step_done"}], ["step_start", "step_done"])

    def test_pipeline_skips_replace_step_when_nothing_is_enabled(self) -> None:
        result = run_postprocess_pipeline(
            self.plan({"id": "replace", "enabled": True, "replacements": [], "conversion": "off"}),
            media_path=self.media,
            project_path=self.project,
            srt_path=self.srt,
            env_path=self.env_path,
            ffmpeg_path=None,
            cancel_event=Event(),
            ui_language="zh",
        )

        # 步骤被跳过：不产出带后缀的新文件，链路继续用上一步的产物发布最终结果。
        self.assertTrue(result.project_path.is_file())
        self.assertFalse((self.root / "clip.批量替换.srt").exists())
        self.assertFalse((self.root / "clip.replace.srt").exists())
        self.assertTrue(any("跳过" in warning for warning in result.warnings))
        self.assertFalse((self.root / "_maw" / "后处理").exists())

    def test_validation_allows_replace_step_with_no_rules(self) -> None:
        plan, errors = validate_plan(
            self.plan({"id": "replace", "enabled": True, "replacements": [], "conversion": "off"}),
            env_path=self.env_path,
            media_path=self.media,
            ffmpeg_path=None,
        )

        self.assertEqual(errors, ())
        self.assertEqual([step["id"] for step in plan["steps"] if step["id"] == "replace"], ["replace"])

    def test_pipeline_accepts_ocr_as_the_last_step(self) -> None:
        video = self.root / "clip.mp4"
        ffmpeg = self.root / "ffmpeg.exe"
        video.write_bytes(b"video")
        ffmpeg.write_bytes(b"ffmpeg")
        ocr_project = self.root / "ocr-output.mosp"
        ocr_srt = self.root / "ocr-output.srt"
        ocr_project.write_text(self.project.read_text(encoding="utf-8"), encoding="utf-8")
        ocr_srt.write_text(self.srt.read_text(encoding="utf-8"), encoding="utf-8")
        artifact = OcrDedupArtifact(
            source_project_path=self.project,
            source_srt_path=self.srt,
            project_path=ocr_project,
            srt_path=ocr_srt,
            report_path=None,
        )
        plan = self.plan({
            "id": "ocr",
            "enabled": True,
            "videoPath": str(video),
            "regionMode": "full",
            "threshold": 0.5,
        })

        with mock.patch("maw.postprocess_pipeline.run_ocr_dedup", return_value=artifact):
            result = run_postprocess_pipeline(
                plan,
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=ffmpeg,
                cancel_event=Event(),
            )

        self.assertEqual(result.completed_steps, ("ocr",))
        self.assertIsNone(result.translated_srt_path)
        self.assertTrue(result.project_path.is_file())
        self.assertTrue(result.srt_path.is_file())

    def test_pipeline_burns_the_current_srt_and_reports_new_video(self) -> None:
        video = self.root / "clip.mp4"
        video.write_bytes(b"video")
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.write_bytes(b"ffmpeg")
        burned = self.root / "clip.压字幕.mp4"
        plan = self.plan({"id": "burn", "enabled": True, "videoEncoder": "amf"})

        with mock.patch(
            "maw.postprocess_pipeline.run_burn_subtitles",
            return_value=SimpleNamespace(media_path=burned),
        ) as run_burn:
            result = run_postprocess_pipeline(
                plan,
                media_path=video,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=ffmpeg,
                cancel_event=Event(),
            )

        request = run_burn.call_args.args[0]
        self.assertEqual(request.media_path, video)
        self.assertEqual(request.subtitle_path, self.srt)
        self.assertEqual(request.video_encoder, "amf")
        self.assertEqual(result.media_path, burned)
        self.assertEqual(result.completed_steps, ("burn",))

    def test_pipeline_uses_managed_ocr_runtime_when_runtime_root_is_supplied(self) -> None:
        video = self.root / "clip.mp4"
        ffmpeg = self.root / "ffmpeg.exe"
        video.write_bytes(b"video")
        ffmpeg.write_bytes(b"ffmpeg")
        ocr_project = self.root / "managed-ocr-output.mosp"
        ocr_srt = self.root / "managed-ocr-output.srt"
        ocr_project.write_text(self.project.read_text(encoding="utf-8"), encoding="utf-8")
        ocr_srt.write_text(self.srt.read_text(encoding="utf-8"), encoding="utf-8")
        plan = self.plan({
            "id": "ocr",
            "enabled": True,
            "videoPath": str(video),
            "regionMode": "full",
            "threshold": 0.5,
        })
        worker_result = {
            "sourceProjectPath": str(self.project),
            "sourceSrtPath": str(self.srt),
            "projectPath": str(ocr_project),
            "srtPath": str(ocr_srt),
            "reportPath": "",
            "warnings": ["managed OCR"],
            "newlyDisabledCount": 1,
            "existingDisabledCount": 0,
            "processedCount": 2,
            "skippedCount": 0,
            "failedCount": 0,
        }

        with (
            mock.patch("maw.postprocess_pipeline.run_ocr_in_runtime", return_value=worker_result) as run_runtime,
            mock.patch("maw.postprocess_pipeline.run_ocr_dedup") as run_direct,
        ):
            result = run_postprocess_pipeline(
                plan,
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=ffmpeg,
                ocr_runtime_root=self.root / "ocr-runtime",
                cancel_event=Event(),
            )

        run_runtime.assert_called_once()
        self.assertEqual(run_runtime.call_args.kwargs["runtime_root"], self.root / "ocr-runtime")
        run_direct.assert_not_called()
        self.assertEqual(result.completed_steps, ("ocr",))
        self.assertEqual(result.warnings, ("managed OCR",))
        self.assertTrue(result.project_path.is_file())
        self.assertTrue(result.srt_path.is_file())

    def test_pipeline_accepts_legacy_ocr_artifact_without_translation_field(self) -> None:
        video = self.root / "clip.mp4"
        ffmpeg = self.root / "ffmpeg.exe"
        video.write_bytes(b"video")
        ffmpeg.write_bytes(b"ffmpeg")
        ocr_project = self.root / "legacy-ocr-output.mosp"
        ocr_srt = self.root / "legacy-ocr-output.srt"
        ocr_project.write_text(self.project.read_text(encoding="utf-8"), encoding="utf-8")
        ocr_srt.write_text(self.srt.read_text(encoding="utf-8"), encoding="utf-8")
        legacy_artifact = SimpleNamespace(
            source_project_path=self.project,
            source_srt_path=self.srt,
            project_path=ocr_project,
            srt_path=ocr_srt,
            warnings=(),
        )
        plan = self.plan({
            "id": "ocr",
            "enabled": True,
            "videoPath": str(video),
            "regionMode": "full",
            "threshold": 0.5,
        })

        with mock.patch("maw.postprocess_pipeline.run_ocr_dedup", return_value=legacy_artifact):
            result = run_postprocess_pipeline(
                plan,
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=ffmpeg,
                cancel_event=Event(),
            )

        self.assertEqual(result.completed_steps, ("ocr",))
        self.assertIsNone(result.translated_srt_path)

    def test_pipeline_retains_workspace_and_can_resume_after_failure(self) -> None:
        plan = self.plan(self.replace_step(), self.match_step(), retain=True)
        original_replace = __import__("maw.postprocess_pipeline", fromlist=["run_fixed_process"]).run_fixed_process
        with mock.patch("maw.postprocess_pipeline.run_fixed_process", side_effect=RuntimeError("mock replace failure")):
            with self.assertRaises(PostprocessPipelineError) as raised:
                run_postprocess_pipeline(
                    plan,
                    media_path=self.media,
                    project_path=self.project,
                    srt_path=self.srt,
                    env_path=self.env_path,
                    ffmpeg_path=None,
                    cancel_event=Event(),
                )
        error = raised.exception
        self.assertEqual(error.failed_index, 1, str(error))
        self.assertTrue(error.run_directory.is_dir())
        self.assertTrue(error.current_project.is_file())

        with mock.patch("maw.postprocess_pipeline.run_fixed_process", side_effect=original_replace):
            result = run_postprocess_pipeline(
                plan,
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=None,
                cancel_event=Event(),
                resume_directory=error.run_directory,
                resume_from=error.failed_index,
                resume_project_path=error.current_project,
                resume_srt_path=error.current_srt,
            )
        self.assertTrue(result.run_directory.is_dir())
        self.assertTrue(result.project_path.is_file())
        self.assertIn("正字", result.srt_path.read_text(encoding="utf-8"))

    def test_pipeline_keeps_workspace_when_cancelled(self) -> None:
        cancel = Event()
        cancel.set()
        with self.assertRaises(PostprocessCancelled):
            run_postprocess_pipeline(
                self.plan(self.replace_step()),
                media_path=self.media,
                project_path=self.project,
                srt_path=self.srt,
                env_path=self.env_path,
                ffmpeg_path=None,
                cancel_event=cancel,
                ui_language="zh",
            )
        workspace = self.root / "_maw" / "后处理"
        self.assertTrue(workspace.is_dir())
        self.assertEqual(len(tuple(workspace.iterdir())), 1)

    def test_per_video_workspace_and_same_time_run_isolation(self) -> None:
        with (
            mock.patch("maw.output_naming.subfolder_prefs", return_value=(True, True)),
            mock.patch("maw.postprocess_pipeline.datetime") as clock,
        ):
            clock.now.return_value.strftime.return_value = "20261004-120000"
            first = _create_run_directory(self.media, lang="en")
            second = _create_run_directory(self.media, lang="en")
        self.assertEqual(first.parent, (self.root / "clip_maw" / "postprocess").resolve())
        self.assertEqual(first.name, "clip-20261004-120000")
        self.assertEqual(second.name, "clip-20261004-120000-2")
        self.assertTrue(first.is_dir() and second.is_dir())

    def test_long_intermediate_path_reports_rename_guidance_before_processing(self) -> None:
        from maw.file_errors import IntermediateFileError, file_error_code
        failure = OSError(errno.ENAMETOOLONG, "File name too long")
        with (
            mock.patch("maw.postprocess_pipeline.tempfile.mkstemp", side_effect=failure),
            mock.patch("maw.postprocess_pipeline._run_step") as run_step,
        ):
            with self.assertRaises(IntermediateFileError) as caught:
                run_postprocess_pipeline(
                    self.plan(self.replace_step()), media_path=self.media, project_path=self.project,
                    srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(),
                )
        self.assertEqual(file_error_code(caught.exception), "intermediate_path_too_long")
        self.assertIn("缩短原文件名", str(caught.exception))
        self.assertIs(caught.exception.__cause__, failure)
        run_step.assert_not_called()
        self.assertTrue(self.project.is_file() and self.srt.is_file())

    def test_secondary_manifest_failure_preserves_step_error_and_recovery(self) -> None:
        from maw.file_errors import IntermediateFileError
        from maw.postprocess_pipeline import _write_manifest
        failure = IntermediateFileError(OSError(errno.ENOSPC, "disk full"))

        def write_manifest(directory, payload):
            if payload.get("status") == "failed":
                raise PermissionError("secondary manifest failure")
            return _write_manifest(directory, payload)

        with (
            mock.patch("maw.postprocess_pipeline._write_manifest", side_effect=write_manifest),
            mock.patch("maw.postprocess_pipeline.run_fixed_process", side_effect=failure),
        ):
            with self.assertRaises(PostprocessPipelineError) as caught:
                run_postprocess_pipeline(
                    self.plan(self.replace_step()), media_path=self.media, project_path=self.project,
                    srt_path=self.srt, env_path=self.env_path, ffmpeg_path=None, cancel_event=Event(),
                )
        self.assertIs(caught.exception.__cause__, failure)
        self.assertTrue(caught.exception.run_directory.is_dir())
        self.assertTrue(self.project.is_file() and self.srt.is_file())

    def test_new_run_directories_live_under_localized_workspace(self) -> None:
        chinese_media = self.root / "我的视频.mp3"
        chinese_media.write_bytes(b"audio")

        zh_run = _create_run_directory(chinese_media, lang="zh")
        self.assertEqual(zh_run.parent, (self.root / "_maw" / "后处理").resolve())
        self.assertTrue(zh_run.name.startswith("我的视频-"))

        en_run = _create_run_directory(self.media, lang="en")
        self.assertEqual(en_run.parent, (self.root / "_maw" / "postprocess").resolve())
        self.assertTrue(en_run.name.startswith("clip-"))

    def test_resume_still_accepts_an_explicit_legacy_workspace_path(self) -> None:
        old_run = self.root / "MAW-Postprocess" / "run-20260101-120000"
        old_run.mkdir(parents=True)
        current_project = old_run / "current.mosp"
        current_srt = old_run / "current.srt"
        current_project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "正字"}, {"start": 1100, "end": 2000, "text": "保留"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        current_srt.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n正字\n\n2\n00:00:01,100 --> 00:00:02,000\n保留\n",
            encoding="utf-8",
        )
        (old_run / "manifest.json").write_text(
            json.dumps({
                "version": 1,
                "mediaPath": str(self.media),
                "sourceProjectPath": str(self.project),
                "sourceSrtPath": str(self.srt),
                "retainIntermediate": True,
                "steps": [
                    {"id": "replace", "status": "done", "projectPath": str(current_project), "srtPath": str(current_srt)},
                    {"id": "match", "status": "pending"},
                ],
            }, ensure_ascii=False),
            encoding="utf-8",
        )

        result = run_postprocess_pipeline(
            self.plan(self.replace_step(), self.match_step(), retain=True),
            media_path=self.media,
            project_path=self.project,
            srt_path=self.srt,
            env_path=self.env_path,
            ffmpeg_path=None,
            cancel_event=Event(),
            resume_directory=old_run,
            resume_from=1,
            resume_project_path=current_project,
            resume_srt_path=current_srt,
        )

        self.assertEqual(result.run_directory, old_run.resolve())
        self.assertTrue(old_run.is_dir())
        self.assertTrue((old_run / "manifest.json").is_file())
        self.assertTrue(result.srt_path.is_file())
        self.assertIn("正字", result.srt_path.read_text(encoding="utf-8"))
        self.assertFalse((self.root / "_maw").exists())


class PostprocessPreflightTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.env_path = self.root / ".env"
        self.media = self.root / "clip.mp3"
        self.media.write_bytes(b"audio")
        self.paths = LauncherPaths(root=self.root, env_path=self.env_path, launcher_html=self.root / "launcher.html")
        self.api = LauncherApi(paths=self.paths, window_getter=lambda: None)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_preflight_returns_step_for_frontend_focus(self) -> None:
        plan = default_postprocess_plan()
        plan["enabled"] = True
        plan["steps"] = [{"id": "match", "enabled": True, "scriptPath": str(self.root / "missing.txt")}]

        result = self.api.start_transcription({
            "providerId": "qwen",
            "modelId": "qwen-audio-3.0-asr-flash-filetrans",
            "apiKey": "sk-asr",
            "mediaPath": str(self.media),
            "srtPath": str(self.root / "out.srt"),
            "autoPostprocess": plan,
        })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_config_invalid")
        self.assertEqual(result["postprocessStep"], "match")
        self.assertEqual(result["field"], "postprocessScriptPath")

    def test_saved_llm_settings_are_verified_only_after_a_real_connection_check(self) -> None:
        with mock.patch("maw.gui_web.test_llm_connection") as check_connection:
            saved = self.api.save_postprocess_settings({
                "providerId": "custom",
                "apiKey": "sk-private",
                "baseUrl": "https://example.test/v1",
                "model": "demo",
            })
            self.assertFalse(saved["verified"])
            checked = self.api.test_postprocess_connection({
                "providerId": "custom",
                "apiKey": "sk-private",
                "baseUrl": "https://example.test/v1",
                "model": "demo",
            })

        self.assertTrue(checked["ok"])
        self.assertTrue(checked["verified"])
        check_connection.assert_called_once()
        config_text = (self.root / "maw-postprocess.json").read_text(encoding="utf-8")
        self.assertNotIn("sk-private", config_text)
        self.assertNotIn("example.test", config_text)

    def test_preflight_keeps_valid_auto_plan_in_request(self) -> None:
        script = self.root / "script.txt"
        script.write_text("字幕", encoding="utf-8")
        plan = default_postprocess_plan()
        plan["enabled"] = True
        plan["steps"] = [{"id": "match", "enabled": True, "scriptPath": str(script)}]

        request = _request_from_payload({
            "providerId": "qwen",
            "modelId": "qwen-audio-3.0-asr-flash-filetrans",
            "apiKey": "sk-asr",
            "mediaPath": str(self.media),
            "srtPath": str(self.root / "out.srt"),
            "autoPostprocess": plan,
        }, self.env_path)

        self.assertIsNotNone(request.postprocess_plan)
        self.assertEqual(request.postprocess_plan["steps"][0]["id"], "match")

    def test_default_plan_preserves_questions_and_exclamations_for_transcription(self) -> None:
        self.assertEqual(
            default_postprocess_plan()["steps"][0]["preservePunctuation"],
            ["？", "！", "?", "!"],
        )
        # 新设置剥除逗号、句号和分号，已存配置仍按用户列表派生。
        self.assertEqual(_transcribe_strip_tail_punct(self.env_path), "，。；,.;")

    def test_transcribe_strip_tail_punct_follows_saved_preserve_symbols(self) -> None:
        plan = default_postprocess_plan()
        plan["steps"][0]["preservePunctuation"] = ["。"]
        save_postprocess_plan(self.env_path, plan)

        self.assertEqual(_transcribe_strip_tail_punct(self.env_path), "，？！；,.;?!")

        plan["steps"][0]["preservePunctuation"] = ["。", "，"]
        save_postprocess_plan(self.env_path, plan)

        self.assertEqual(_transcribe_strip_tail_punct(self.env_path), "？！；,.;?!")

    def test_saved_old_default_preserve_list_is_not_guessed_or_replaced(self) -> None:
        plan = default_postprocess_plan()
        plan["steps"][0]["preservePunctuation"] = ["？", "！"]
        save_postprocess_plan(self.env_path, plan)
        self.assertEqual(normalize_plan(plan)["steps"][0]["preservePunctuation"], ["？", "！"])
        self.assertEqual(_transcribe_strip_tail_punct(self.env_path), "，。；,.;?!")
        plan["steps"][0]["preservePunctuation"] = []
        save_postprocess_plan(self.env_path, plan)
        self.assertEqual(_transcribe_strip_tail_punct(self.env_path), "，。？！；,.;?!")
