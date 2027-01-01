"""Real artifact and pipeline boundaries, with only provider calls replaced."""

import json
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from threading import Event
from unittest.mock import Mock, patch

from tests.compact_assertions import CompactContainerAssertions

from maw.ai_task import plan_ai_task
from maw.launcher_ai_task import LauncherTask
from maw.postprocess import LlmPostprocessRequest, OutputMode, run_llm_postprocess
from maw.postprocess_combo import Options, run_file
from maw.postprocess_io import SourceChangedError, read_project, render_srt
from maw.postprocess_llm import LlmClientError, LlmSettings
from maw.postprocess_pipeline import (
    PostprocessPipelineError, _attach_translation_track, _embed_translated_subtitles,
    _merge_bilingual_subtitles, default_postprocess_plan, run_postprocess_pipeline,
)
from maw.postprocess_translation import attach_translation_project
from maw.project_tracks import get_main_track, make_project


def project(*texts):
    return make_project([
        {"start": i * 1000, "end": (i + 1) * 1000, "text": text}
        for i, text in enumerate(texts)
    ])


def cues(path):
    return get_main_track(read_project(path))["segments"]


class LauncherAiTaskTest(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch("maw.output_naming.subfolder_prefs", return_value=(False, False)))
        self.source = self.root / "input.mosp"
        self.save(project("首句", "中间", "末句"))
        self.settings = LlmSettings("deepseek", "fixture", "https://example.invalid", "fake")

    def save(self, data):
        self.source.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def request(self, operation):
        return LlmPostprocessRequest(self.source, None, OutputMode.BOTH, operation, "")

    def test_partial_file_and_bridge_are_scoped(self):
        from maw.gui_web import _subtitle_artifact_result

        original = cues(self.source)
        complete = Mock(return_value={"groups": [
            {"id": "c0001", "text": "首句。"}, {"id": "c0003", "text": "末句。"},
        ]})
        artifact = run_llm_postprocess(self.request("proofread"), complete=complete)
        # The missing middle cue now causes bounded verification of both halves.
        self.assertEqual(complete.call_count, 5)
        self.assertEqual(complete.call_args_list[0].args[1], [
            {"id": f"c{i:04d}", "text": row["text"]} for i, row in enumerate(original, 1)
        ])
        after = cues(artifact.project_path)
        self.assertEqual([s["text"] for s in after], ["首句。", "中间", "末句。"])
        self.assertEqual(after[1], original[1])
        self.assertEqual(cues(self.source), original)
        self.assertIn("中间", artifact.srt_path.read_text(encoding="utf-8"))
        receipt = _subtitle_artifact_result(artifact)["aiReceipt"]
        self.assertEqual((receipt["host"], receipt["source"], receipt["trigger"], receipt["policy"]),
                         ("launcher", "internal", "direct", "partial"))
        self.assertEqual(receipt["appliedCount"], 2)
        self.assertEqual(receipt["results"], [
            {"id": "c0001", "status": "applied"},
            {"id": "c0002", "status": "skipped", "reason": "not_processed"},
            {"id": "c0003", "status": "applied"},
        ])
        for key in ("taskId", "snapshotId", "batchId"):
            self.assertRegex(receipt[key], r"^[0-9a-f]{32}$")
            self.assertNotIn(receipt[key], artifact.project_path.read_text(encoding="utf-8"))
        for private in ("首句", "中间", "首句。", "input.mosp", "apiKey", "prompt", "targets", "context"):
            self.assertNotIn(private, json.dumps(receipt, ensure_ascii=False))

    def test_rejected_merge_retains_both_sources_and_keeps_other_edit(self):
        reply = {"groups": [
            {"source_ids": ["c0001", "c0002"], "text": "拟合并"},
            {"id": "c0002", "text": "冲突"}, {"id": "c0003", "text": "末句。"},
        ]}
        artifact = run_llm_postprocess(self.request("proofread"), complete=Mock(return_value=reply))
        self.assertEqual([s["text"] for s in cues(artifact.project_path)], ["首句", "中间", "末句。"])
        self.assertEqual(artifact.ai_receipt["appliedCount"], 1)
        self.assertEqual(artifact.ai_receipt["skippedCount"], 2)
        self.assertIn("校对未采用结果已保留原文并标记待核查：2 条。", artifact.warnings)

    def test_empty_and_prefiltered_inputs_do_not_dispatch_or_commit(self):
        for operation, rows in [("proofread", ()), ("translate_en", ("", "123"))]:
            with self.subTest(operation=operation):
                self.save(project(*rows))
                complete = Mock()
                with (
                    patch("maw.postprocess._write") as write,
                    patch("maw.launcher_ai_task.finish_ai_task") as finish,
                    self.assertRaisesRegex(ValueError, "未写出输出产物"),
                ):
                    run_llm_postprocess(self.request(operation), complete=complete)
                complete.assert_not_called()
                write.assert_not_called()
                finish.assert_not_called()

    def test_conflicted_merge_and_missing_rows_are_marked_for_review(self):
        conflict = [
            {"source_ids": ["c0001", "c0002"], "text": "合并"},
            {"id": "c0002", "text": "冲突"},
        ]
        for rows, groups in [
            (("甲", "乙"), conflict),
            (("甲", "乙", ""), conflict),
            (("甲", "乙", "丙"), conflict + [{"id": "c0003", "text": " "}]),
        ]:
            with self.subTest(rows=rows):
                self.save(project(*rows))
                before = self.source.read_bytes()
                artifact = run_llm_postprocess(self.request("proofread"), complete=Mock(return_value={"groups": groups}))
                self.assertEqual([cue["text"] for cue in cues(artifact.project_path)], list(rows))
                self.assertEqual(artifact.ai_receipt["appliedCount"], 0)
                self.assertEqual(artifact.ai_receipt["skippedCount"], len(rows))
                self.assertTrue(any("校对需人工核查" in warning for warning in artifact.warnings))
                self.assertEqual(self.source.read_bytes(), before)

    def test_srt_proofread_uses_rendered_text_only_for_single_cue_edits(self):
        self.save(project(" Alpha ", "Beta\n\nGamma", "末句"))
        original = read_project(self.source)
        reply = {"groups": [
            {"id": "c0001", "text": "Alpha"}, {"id": "c0002", "text": "Beta\nGamma"},
            {"id": "c0003", "text": "末句"},
        ]}
        request = self.request("proofread")
        srt = run_llm_postprocess(replace(request, output_mode=OutputMode.SRT), complete=Mock(return_value=reply))
        self.assertIsNone(srt.project_path)
        self.assertEqual(srt.srt_path.read_text(encoding="utf-8-sig"), render_srt(original))
        self.assertEqual(srt.ai_receipt["status"], "skipped")
        self.assertEqual([row["reason"] for row in srt.ai_receipt["results"]], ["unchanged"] * 3)
        both = run_llm_postprocess(request, complete=Mock(return_value=reply))
        self.assertEqual(both.ai_receipt["appliedCount"], 2)
        self.assertEqual([s["text"] for s in cues(both.project_path)], ["Alpha", "Beta\nGamma", "末句"])
        merged = run_llm_postprocess(replace(request, output_mode=OutputMode.SRT), complete=Mock(return_value={
            "groups": [{"source_ids": ["c0001", "c0002"], "text": "Alpha Beta Gamma"}, {"id": "c0003", "text": "末句。"}],
        }))
        self.assertEqual(merged.ai_receipt["appliedCount"], 3)

    def test_merge_and_split_count_input_cues(self):
        reply = {"groups": [
            {"source_ids": ["c0001", "c0002"], "text": "首句，中间"},
            {"id": "c0003", "text": "末"}, {"id": "c0003", "text": "句"},
        ]}
        artifact = run_llm_postprocess(self.request("proofread"), complete=Mock(return_value=reply))
        self.assertEqual([s["text"] for s in cues(artifact.project_path)], ["首句，中间", "末", "句"])
        self.assertEqual(artifact.ai_receipt["appliedCount"], 3)

    def test_identical_translation_clears_bound_and_unbound_old_cues(self):
        original = attach_translation_project(project("Orca", "123"), project("Old", "Other"), target="en")
        original["bindings"].pop()
        self.save(original)
        before = self.source.read_bytes()
        complete = Mock(return_value={"groups": [{"id": "c0001", "text": "Orca"}]})
        artifact = run_llm_postprocess(self.request("translate_en"), complete=complete)
        self.assertEqual(complete.call_args.args[1], [{"id": "c0001", "text": "Orca"}])
        receipt = artifact.ai_receipt
        self.assertEqual((receipt["status"], receipt["appliedCount"]), ("applied", 0))
        self.assertEqual([r["reason"] for r in receipt["results"]], ["unchanged", "not_processed"])
        self.assertEqual(receipt["output"], {"mode": "secondary", "secondaryAction": "cleared",
                                             "secondaryBefore": 2, "secondaryAfter": 0, "mainChanged": 0})
        output = read_project(artifact.project_path)
        self.assertEqual([t["segments"] for t in output["tracks"] if t["role"] == "secondary"], [[]])
        self.assertEqual(self.source.read_bytes(), before)

    def test_pipeline_translation_warning_counts_blank_cues_separately(self):
        for source, replies, expected_track, changed, warning in [
            (("Alpha", ""), ["Alpha"], [""], 0,
             "副字幕中有 0 条译文与主字幕不同，另保留 1 条空字幕。与主字幕相同的 1 条未重复添加。"),
            (("Alpha", "  "), ["译文"], ["译文", "  "], 1,
             "副字幕中有 1 条译文与主字幕不同，另保留 1 条空字幕。与主字幕相同的 0 条未重复添加。"),
            (("Alpha", "Beta"), ["Alpha", "译文"], ["译文"], 1,
             "副字幕仅包含与主字幕不同的 1 条译文；与主字幕相同的 1 条未重复添加。"),
        ]:
            with self.subTest(source=source, replies=replies):
                self.save(project(*source))
                intermediate = run_llm_postprocess(
                    replace(self.request("translate_zh"), trigger="pipeline", skip_target_language=False),
                    complete=Mock(return_value={"groups": [
                        {"id": f"c{i:04d}", "text": text} for i, text in enumerate(replies, 1)
                    ]}),
                )
                result = _attach_translation_track(
                    source_project_path=self.source, source_srt_path=self.source.with_suffix(".srt"),
                    translated_artifact=intermediate, target="zh", output_directory=self.root,
                )
                self.assertEqual(result.warnings[-1], warning)
                self.assertEqual(result.ai_receipt["appliedCount"], changed)
                output = result.ai_receipt["output"]
                self.assertEqual((output["secondaryBefore"], output["secondaryAfter"]), (0, len(expected_track)))
                track = next(t for t in read_project(result.project_path)["tracks"] if t["role"] == "secondary")
                self.assertEqual([cue["text"] for cue in track["segments"]], expected_track)

    def test_translation_whitespace_and_backfill_follow_written_output(self):
        self.save(attach_translation_project(project(" Orca ", "123"), project("Old", "123"), target="en"))
        complete = Mock(return_value={"groups": [{"id": "c0001", "text": "Orca"}]})
        request = self.request("translate_en")
        srt = run_llm_postprocess(replace(request, output_mode=OutputMode.SRT), complete=complete)
        self.assertIsNone(srt.project_path)
        self.assertEqual(srt.ai_receipt["output"], {"mode": "srt_only"})
        self.assertEqual(srt.ai_receipt["status"], "skipped")
        intermediate = run_llm_postprocess(replace(request, trigger="pipeline"), complete=complete)
        self.assertEqual(intermediate.ai_receipt["appliedCount"], 0)
        self.assertEqual(intermediate.ai_receipt["output"]["secondaryAction"], "cleared")
        result = _embed_translated_subtitles(
            source_project_path=self.source, source_srt_path=srt.srt_path, translated_artifact=intermediate,
            target="en", output_directory=self.root,
        )
        self.assertEqual(cues(self.source)[0]["text"], " Orca ")
        self.assertEqual(cues(result.project_path)[0]["text"], "Orca")
        self.assertEqual(result.ai_receipt["output"], {"mode": "backfill", "secondaryAction": "removed",
                                                      "secondaryBefore": 1, "secondaryAfter": 0, "mainChanged": 1})
        self.assertEqual((result.ai_receipt["status"], result.ai_receipt["appliedCount"]), ("applied", 0))

    def test_final_translation_rejects_replaced_source_in_all_modes(self):
        original = attach_translation_project(project("Alpha"), project("旧译文"), target="zh")
        self.save(original)
        intermediate = run_llm_postprocess(
            replace(self.request("translate_zh"), trigger="pipeline", skip_target_language=False),
            complete=Mock(return_value={"groups": [{"id": "c0001", "text": "Alpha"}]}),
        )
        self.assertEqual(intermediate.ai_receipt["results"][0]["reason"], "unchanged")
        self.assertNotIn(intermediate.translation_source_digest, json.dumps(intermediate.ai_receipt))
        self.assertNotIn(intermediate.translation_source_digest, repr(intermediate))
        get_main_track(original)["segments"][0]["text"] = "Bravo"
        self.save(original)
        edited = self.source.read_bytes()
        for compose in (_attach_translation_track, _merge_bilingual_subtitles, _embed_translated_subtitles):
            with (
                self.subTest(compose=compose.__name__),
                patch("maw.postprocess_pipeline.read_project") as read,
                patch("maw.postprocess_pipeline.write_artifacts") as write,
                self.assertRaisesRegex(SourceChangedError, "发生变化"),
            ):
                compose(source_project_path=self.source, source_srt_path=self.source.with_suffix(".srt"),
                        translated_artifact=intermediate, target="zh", output_directory=self.root)
            read.assert_not_called()
            write.assert_not_called()
            self.assertEqual(self.source.read_bytes(), edited)

    def test_translation_source_checked_after_reread_and_after_render(self):
        from maw.project_io import serialize_normalized_mosp

        self.save(project("Alpha"))
        before = self.source.read_bytes()
        intermediate = run_llm_postprocess(
            replace(self.request("translate_zh"), trigger="pipeline", skip_target_language=False),
            complete=Mock(return_value={"groups": [{"id": "c0001", "text": "译文"}]}),
        )
        for location, original in [
            ("maw.postprocess_pipeline.read_project", read_project),
            ("maw.project_io.serialize_normalized_mosp", serialize_normalized_mosp),
        ]:
            def change_during_call(*args, **kwargs):
                result = original(*args, **kwargs)
                self.save(project("Bravo"))
                return result

            self.source.write_bytes(before)
            with (
                self.subTest(location=location),
                patch(location, side_effect=change_during_call),
                patch("maw.postprocess_io._atomic_write") as write,
                self.assertRaisesRegex(SourceChangedError, "发生变化"),
            ):
                _attach_translation_track(
                    source_project_path=self.source, source_srt_path=self.source.with_suffix(".srt"),
                    translated_artifact=intermediate, target="zh", output_directory=self.root,
                )
            write.assert_not_called()
            self.assertEqual(cues(self.source)[0]["text"], "Bravo")

    def test_pipeline_stale_translation_fails_without_publication_or_done_receipt(self):
        self.save(project("Alpha"))
        media = self.root / "clip.mp3"
        media.write_bytes(b"fixture")
        srt = self.source.with_suffix(".srt")
        srt.write_text(render_srt(read_project(self.source)), encoding="utf-8")
        events = []
        plan = {**default_postprocess_plan(), "enabled": True, "retainIntermediate": True, "steps": [
            {"id": "translate", "target": "zh", "enabled": True, "skipTargetLanguage": False},
        ]}

        def edit_after_intermediate(*args, **kwargs):
            artifact = run_llm_postprocess(*args, **kwargs)
            self.save(project("Bravo"))
            return artifact

        with (
            patch("maw.postprocess_pipeline.complete_subtitle_groups",
                  return_value={"groups": [{"id": "c0001", "text": "Alpha"}]}),
            patch("maw.postprocess_pipeline.run_llm_postprocess", side_effect=edit_after_intermediate),
            patch("maw.postprocess_pipeline._publish_final") as publish,
            self.assertRaisesRegex(PostprocessPipelineError, "发生变化") as failure,
        ):
            run_postprocess_pipeline(
                plan, media_path=media, project_path=self.source, srt_path=srt, cancel_event=Event(),
                env_path=self.root / "unused", ffmpeg_path=None, on_event=events.append,
                llm_settings={"deepseek": {"apiKey": "fixture", "baseUrl": "https://example.invalid",
                                           "model": "fake", "verified": "1"}},
            )
        publish.assert_not_called()
        self.assertEqual(events[-1]["stage"], "failed")
        self.assertFalse(any(e["stage"] in {"step_done", "step_skipped", "done"} or "aiReceipt" in e for e in events))
        self.assertEqual(failure.exception.failed_index, 0)
        self.assertEqual(cues(self.source)[0]["text"], "Bravo")
        manifest = (failure.exception.run_directory / "manifest.json").read_text(encoding="utf-8")
        self.assertEqual(json.loads(manifest)["status"], "failed")
        self.assertNotIn("translation_source_digest", manifest)

    def test_translation_failure_leaves_existing_track_and_no_new_subtitles(self):
        self.save(attach_translation_project(read_project(self.source), project("一", "二", "三"), target="zh"))
        before = self.source.read_bytes()
        complete = Mock(side_effect=lambda _, rows: {"groups": [
            {"id": r["id"], "text": "translated"} for r in rows if r["id"] != "c0002"
        ]})
        with patch("maw.launcher_ai_task.finish_ai_task") as finish, self.assertRaisesRegex(ValueError, "遗漏"):
            run_llm_postprocess(self.request("translate_en"), complete=complete)
        finish.assert_not_called()
        self.assertEqual(complete.call_count, 3)  # Original request + existing single-cue repair budget.
        self.assertEqual(self.source.read_bytes(), before)
        self.assertEqual(list(self.root.glob("*.mosp")), [self.source])
        self.assertFalse(list(self.root.glob("*.srt")))

    def test_core_denial_stale_source_and_cancellation_never_finish(self):
        complete = Mock(return_value={"groups": [{"id": "c0001", "text": "首句。"}, {"id": "c0002", "text": "中间"}, {"id": "c0003", "text": "末句"}]})
        with patch("maw.launcher_ai_task.finish_ai_task") as finish, patch("maw.postprocess._write") as write:
            with patch("maw.launcher_ai_task.plan_ai_task", return_value={"acceptedIds": []}):
                with self.assertRaisesRegex(ValueError, "未核准"):
                    run_llm_postprocess(self.request("proofread"), complete=complete)
            with self.assertRaises(LlmClientError):
                run_llm_postprocess(self.request("proofread"), complete=complete, begin_commit=lambda: False)

            def edit():
                self.save(project("手改"))
                return True

            with self.assertRaisesRegex(ValueError, "发生变化"):
                run_llm_postprocess(self.request("proofread"), complete=complete, begin_commit=edit)
            finish.assert_not_called()
            write.assert_not_called()

    def test_pipeline_receipts_are_transient_and_skip_prefiltered_rows(self):
        self.save(project("首句", "", "123"))
        media = self.root / "clip.mp3"
        media.write_bytes(b"fixture")
        srt = self.source.with_suffix(".srt")
        srt.write_text(render_srt(read_project(self.source)), encoding="utf-8")
        events = []
        plan = {**default_postprocess_plan(), "enabled": True, "retainIntermediate": True, "steps": [
            {"id": "proofread", "enabled": True}, {"id": "translate", "target": "en", "enabled": True},
        ]}
        def answer(settings, prompt, rows, **kwargs):
            translated = len(rows) == 1 and rows[0]["text"] == "首句。"
            return {"groups": [
                {"id": row["id"], "text": "translation" if translated else "首句。" if row["id"] == "c0001" else row["text"]}
                for row in rows if row["text"]
            ]}

        with patch("maw.postprocess_pipeline.complete_subtitle_groups", side_effect=answer) as complete:
            result = run_postprocess_pipeline(
                plan, media_path=media, project_path=self.source, srt_path=srt, cancel_event=Event(),
                env_path=self.root / "unused", ffmpeg_path=None, on_event=events.append,
                llm_settings={"deepseek": {"apiKey": "fixture", "baseUrl": "https://example.invalid",
                                           "model": "fake", "verified": "1"}},
            )
        self.assertEqual(complete.call_count, 2)  # One proofread request and one translation.
        self.assertEqual(complete.call_args.args[2], [{"id": "c0001", "text": "首句。"}])
        receipts = [e["aiReceipt"] for e in events if e["stage"] == "step_done"]
        self.assertEqual([(r["trigger"], r["policy"], r["appliedCount"]) for r in receipts],
                         [("pipeline", "partial", 1), ("pipeline", "atomic", 1)])
        self.assertNotEqual(receipts[0]["snapshotId"], receipts[1]["snapshotId"])
        self.assertEqual([s["text"] for s in cues(result.project_path)], ["首句。", "", "123"])
        manifest = (result.run_directory / "manifest.json").read_text(encoding="utf-8")
        self.assertNotIn("aiReceipt", manifest)
        self.assertNotIn(receipts[1]["batchId"], manifest)

    def test_pipeline_event_keeps_receipt_out_of_log(self):
        from maw.gui_web import LauncherApi

        api = Mock()
        event = {"type": "postprocess_pipeline", "stage": "step_done", "step": "translate"}
        payload = {**event, "aiReceipt": {"taskId": "transient"}}
        LauncherApi._emit(api, payload)
        api._log_sink.append.assert_called_once_with(event)
        api.pump.enqueue.assert_called_once_with(payload)
        self.assertIn("aiReceipt", payload)

    def test_combo_bold_only_counts_changed_targets_and_keeps_protected_rows(self):
        data = read_project(self.source)
        get_main_track(data)["segments"][1]["disabled"] = True
        self.save(data)

        def answer(_settings, _prompt, payload, **kwargs):
            self.assertEqual(set(payload[0]), {"atoms", "original_end_ids", "legal_end_ids",
                                               "required_end_ids", "options", "instructions"})
            atoms = payload[0]["atoms"]
            self.assertEqual([a["text"] for a in atoms], ["首句", "末句"])
            reply = {"bold": [{"id": atoms[0]["id"], "text": "首", "start": 0, "end": 1}]}
            return {"choices": [{"message": {"content": json.dumps(reply)}}]}

        with patch("maw.postprocess_combo._request_completion", side_effect=answer) as complete:
            artifact = run_file(self.request("combo"), Options(bold=True), self.settings)
        complete.assert_called_once()
        self.assertIn("inline_bold", cues(artifact.project_path)[0])
        self.assertEqual(cues(artifact.project_path)[1:], cues(self.source)[1:])
        self.assertEqual(artifact.ai_receipt["appliedCount"], 1)
        self.assertEqual([row.get("reason") for row in artifact.ai_receipt["results"]],
                         [None, "protected", "unchanged"])

    def test_protected_merge_does_not_cancel_independent_edit(self):
        data = read_project(self.source)
        get_main_track(data)["segments"][0]["disabled"] = True
        self.save(data)
        reply = {"groups": [
            {"source_ids": ["c0001", "c0002"], "text": "首句，中间"},
            {"id": "c0003", "text": "末句。"},
        ]}
        artifact = run_llm_postprocess(self.request("proofread"), complete=Mock(return_value=reply))
        self.assertEqual(cues(artifact.project_path)[:2], cues(self.source)[:2])
        self.assertEqual(cues(artifact.project_path)[2]["text"], "末句。")
        self.assertEqual([r.get("reason") for r in artifact.ai_receipt["results"]],
                         ["protected", "protected", None])

    def test_combo_no_changes_no_applied_ids(self):
        response = {"choices": [{"message": {"content": '{"bold":[]}'}}]}
        with patch("maw.postprocess_combo._request_completion", return_value=response) as complete:
            artifact = run_file(self.request("combo"), Options(bold=True), self.settings)
        complete.assert_called_once()
        self.assertEqual(cues(artifact.project_path), cues(self.source))
        self.assertEqual(artifact.ai_receipt["status"], "skipped")
        self.assertEqual(artifact.ai_receipt["appliedCount"], 0)

    def test_atomic_gate_rejects_incomplete_change_set_before_write(self):
        reply = {"groups": [{"id": f"c{i:04d}", "text": f"edited {i}"} for i in range(1, 4)]}
        with (
            patch("maw.launcher_ai_task.plan_ai_task", return_value={"acceptedIds": ["c0001"]}),
            patch("maw.postprocess._write") as write,
            self.assertRaisesRegex(ValueError, "未核准"),
        ):
            run_llm_postprocess(self.request("translate_en"), complete=Mock(return_value=reply))
        write.assert_not_called()

    def test_snapshot_aliases_are_unique_and_bounded(self):
        rows = [{"id": "😀" * 100}, {"id": "c0001"}, {"id": "c0001"}, {}] + [{} for _ in range(100)]
        task = LauncherTask(rows)
        with patch("maw.launcher_ai_task.plan_ai_task", wraps=plan_ai_task) as gate:
            task.authorize({"c0002": "replace_text"}, {k: "unchanged" for k in task.sources if k != "c0002"})
        refs = gate.call_args.args[0]["targets"]
        self.assertEqual(len({(r["track_id"], r["segment_id"]) for r in refs}), len(rows))
        receipt = task.committed()
        self.assertTrue(receipt["truncated"])
        self.assertEqual((receipt["total"], receipt["appliedCount"], len(receipt["results"])), (104, 1, 100))
