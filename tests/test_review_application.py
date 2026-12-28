"""File-level review gates with local fake model responses only."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from tests.compact_assertions import CompactContainerAssertions

from maw.inline_bold import valid_inline_bold
from maw.inline_color import make_inline_color, valid_inline_color
from maw.postprocess import LlmPostprocessRequest, OutputMode, run_llm_postprocess
from maw.postprocess_ai_cleanup import AiCleanupRequest, _build_gap_remove, run_ai_cleanup
from maw.postprocess_ai_cleanup_items import scoped_item_ranges
from maw.postprocess_comparison import comparison_data
from maw.postprocess_combo import Options, run_batch, run_file
from maw.postprocess_io import SourceChangedError, read_project
from maw.postprocess_llm import LlmClientError, LlmSettings
from maw.postprocess_translation import visible_translation_source
from maw.project_tracks import get_main_track, get_tracks_by_role, make_project


def groups(_prompt, batch):
    return {"groups": [{"source_ids": [row["id"]], "text": "候选42"} for row in batch]}

def punctuate(_prompt, batch):
    return {"groups": [{"source_ids": [row["id"]], "text": row["text"] + "。"} for row in batch]}



def accept(view):
    return {"action": "apply", "decisions": [
        {"id": g["id"], "choice": "accept"} for g in view["groups"]
    ]}


def edit(key, text):
    return {"id": key, "choice": "edit", "rows": [
        {"text": text, "bold": [[0, 1]], "colors": [[0, 1, "#168a69"]]},
    ]}


class ReviewApplicationTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "source.mosp"
        self.write("甲", "乙")

    def write(self, *texts):
        # Stable IDs deliberately collide with other rows' model aliases.
        project = make_project([
            {"id": f"c{len(texts) - i:04d}", "text": text, "start": i * 1000, "end": (i + 1) * 1000}
            for i, text in enumerate(texts)
        ])
        self.source.write_text(json.dumps(project), encoding="utf-8")

    def request(self, operation, review, **kwargs):
        return LlmPostprocessRequest(self.source, None, OutputMode.BOTH, operation, "", review=review, **kwargs)

    def test_once_after_batches_before_commit_and_comparison(self):
        order = []

        def model(prompt, batch):
            order.append("model")
            return punctuate(prompt, batch)

        def review(view):
            order.append("review")
            self.assertEqual(list(self.root.iterdir()), [self.source])
            self.assertEqual(len(view["groups"]), 2)
            return {"action": "apply", "decisions": [edit("g2", "人工定稿")]}

        with patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
            result = run_llm_postprocess(
                self.request("proofread", review, generate_comparison=True),
                complete=model, begin_commit=lambda: order.append("commit") is None,
            )
        self.assertEqual(order, ["model", "model", "review", "commit"])
        rows = get_main_track(read_project(result.project_path))["segments"]
        self.assertEqual([s["text"] for s in rows], ["甲", "人工定稿"])
        self.assertEqual(valid_inline_bold(rows[1]), ((0, 1),))
        self.assertEqual(result.ai_receipt["appliedCount"], 1)
        self.assertEqual(result.ai_receipt["results"][0]["status"], "skipped")
        for path in (result.srt_path, result.comparison_path):
            content = path.read_text(encoding="utf-8-sig")
            self.assertIn("人工定稿", content)
            self.assertNotIn("乙。", content)

    def test_cancel_disconnect_or_stale_snapshot_leave_no_artifacts(self):
        def changed(view):
            self.write("更新")
            return accept(view)

        def disconnect(_view):
            raise RuntimeError("private manuscript")

        for operation, review, error in (
            ("proofread", lambda _: {"action": "cancel"}, LlmClientError),
            ("resegment", lambda _: None, LlmClientError),
            ("custom", disconnect, LlmClientError),
            ("custom", changed, SourceChangedError),
        ):
            with self.subTest(operation=operation, error=error):
                self.write("甲", "乙")
                model = Mock(side_effect=punctuate if operation != "resegment" else lambda *_: {"draft": "[c0002]"})
                commit = Mock(return_value=True)
                with self.assertRaises(error) as caught:
                    run_llm_postprocess(self.request(operation, review, generate_comparison=True),
                                        complete=model, begin_commit=commit)
                self.assertNotIn("private manuscript", str(caught.exception))
                model.assert_called_once()
                commit.assert_not_called()
                self.assertEqual(list(self.root.iterdir()), [self.source])

    def test_translation_prefilter_and_review_before_secondary(self):
        self.write("", "123", "你好")
        sent = []

        def model(prompt, batch):
            sent.extend(row["id"] for row in batch)
            return groups(prompt, batch)

        def review(view):
            self.assertEqual([g["locked"] for g in view["groups"]], [True, True, False])
            answer = accept(view)
            answer["decisions"][-1] = edit("g3", "Hello")
            return answer

        result = run_llm_postprocess(self.request("translate_en", review), complete=model)
        self.assertEqual(sent, ["c0003"])
        project = read_project(result.project_path)
        self.assertEqual([s["text"] for s in get_main_track(project)["segments"]], ["", "123", "你好"])
        secondary, = get_tracks_by_role(project, "secondary")
        translated, = secondary["segments"]
        self.assertEqual(translated["text"], "Hello")
        self.assertEqual(valid_inline_bold(translated), ((0, 1),))
        self.assertEqual(valid_inline_color(translated), ((0, 1, "#168A69"),))
        self.assertEqual(get_main_track(result.translation_project)["segments"][-1]["text"], "Hello")
        self.assertEqual(result.ai_receipt["appliedCount"], 1)
        self.assertEqual([r["reason"] for r in result.ai_receipt["results"][:2]], ["not_processed"] * 2)

    def test_reviewed_translation_after_partial_and_whole_cleanup(self):
        def cue(key, start, text):
            return {"id": key, "text": text, "start": start, "end": start + 1800, "items": [
                {"text": char, "start": start + 113 * i, "end": start + 113 * i + 81}
                for i, char in enumerate(text)
            ]}

        project = make_project([cue("c0002", 0, "我们嗯今天开始"), cue("c0001", 2000, "再来一遍")])
        get_main_track(project)["segments"][1]["inline_color"] = make_inline_color("再来一遍", [[0, 2, "#168A69"]])
        # These IDs collide with the default IDs for the first new translation.
        project["tracks"].append({
            "id": "sub", "role": "secondary", "enabled": True, "name": "译文",
            "segments": [{**cue("sub-segment-001", 2000, "Again"),
                          "inline_color": make_inline_color("Again", [[0, 1, "#168A69"]])}],
        })
        project["bilingual"]["active_track_id"] = "sub"
        project["bindings"].append({
            "id": "translation-binding-001", "source": {"track_id": "main", "segment_id": "c0001"},
            "target": {"track_id": "sub", "segment_id": "sub-segment-001"}, "start_offset_ms": 0, "end_offset_ms": 0,
        })
        self.source.write_text(json.dumps(project), encoding="utf-8")
        cleanup = run_ai_cleanup(
            AiCleanupRequest(self.source, None, None, OutputMode.BOTH, review=lambda v: {**accept(v), "confirmCuts": True}),
            complete=lambda *_: {"timeline": "[c001] 我们~~嗯~~今天开始\n[c002] ~~再来一遍~~"},
        )
        source = read_project(cleanup.project_path)
        original = cleanup.project_path.read_bytes()
        first, second = get_main_track(source)["segments"]
        self.assertFalse(first.get("disabled"))
        self.assertTrue(second["disabled"])
        self.assertTrue(any("cleanup_scope" in cut for cut in source["gap_remove"]["provenance"]["sources"]["ai_cleanup"]))
        model = Mock(return_value={"groups": [{"source_ids": ["c0001"], "text": "We begin today"}]})
        review = Mock(side_effect=accept)
        result = run_llm_postprocess(LlmPostprocessRequest(
            cleanup.project_path, cleanup.srt_path, OutputMode.BOTH, "translate_en", "", trigger="pipeline",
            skip_target_language=False, review=review, generate_comparison=True,
        ), complete=model)
        model.assert_called_once()
        sent, = model.call_args.args[1]
        self.assertEqual(sent, {"id": "c0001", "text": "我们今天开始"})
        self.assertNotIn("再来一遍", str(model.call_args))
        review.assert_called_once()
        enabled, disabled = review.call_args.args[0]["groups"]
        self.assertFalse(enabled["locked"])
        self.assertEqual(enabled["source"][0]["text"], "我们今天开始")
        self.assertTrue(disabled["locked"])
        self.assertEqual(disabled["source"], disabled["suggested"])
        self.assertEqual(result.ai_receipt["appliedCount"], 1)
        self.assertEqual(result.ai_receipt["results"][1]["reason"], "not_processed")
        self.assertEqual(cleanup.project_path.read_bytes(), original)
        output = read_project(result.project_path)
        self.assertEqual(get_main_track(output), get_main_track(source))
        self.assertEqual(output["gap_remove"], source["gap_remove"])
        self.assertEqual(output["markers"], source["markers"])
        self.assertIn(source["bindings"][0], output["bindings"])
        track, = get_tracks_by_role(output, "secondary")
        self.assertEqual(track["segments"][0]["text"], "We begin today")
        self.assertEqual(track["segments"][1], {**source["tracks"][1]["segments"][0], "disabled": True})
        self.assertEqual(result.srt_path.read_text(encoding="utf-8-sig").strip().splitlines()[-1], "We begin today")

        self.assertTrue(result.comparison_path.is_file())
        data = comparison_data(source, output, "translate_en", translation=result.translation_project,
                               reviewed_translation=True)
        self.assertEqual((data["before"], data["after"]), ("我们今天开始", "We begin today"))
        packet = json.loads(data["translationReview"]["snapshot"])
        self.assertEqual(packet["entries"][0]["source"], "我们今天开始")
        self.assertFalse(packet["entries"][1]["editable"])
        self.assertEqual(get_main_track(packet["source"]), get_main_track(source))
        track["segments"][1]["text"] = "forged"
        with self.assertRaises(ValueError):
            comparison_data(source, output, "translate_en", translation=result.translation_project,
                            reviewed_translation=True)

    def clipped_source(self, *, restore=False, hide_all=False):
        cue = {"id": "clip", "text": "Hi, um Bob", "start": 0, "end": 1800, "items": [
            {"text": "Hi", "start": 100, "end": 300}, {"text": "um", "start": 500, "end": 700},
            {"text": "Bob", "start": 800, "end": 1500},
        ]}
        if hide_all:
            cue["text"] = "HiumBob"
        project = make_project([cue, {"id": "n", "text": "123", "start": 2000, "end": 3000}])
        gap = _build_gap_remove(project, scoped_item_ranges(cue, [0, 1, 2] if hide_all else [1]))
        if restore:
            gap["provenance"]["manual_overrides"] = [
                {"id": "restore", "start": 500, "end": 700, "removed": False},
            ]
            gap = _build_gap_remove({**project, "gap_remove": gap}, [])
        project["gap_remove"] = gap
        self.source.write_text(json.dumps(project), encoding="utf-8")
        return read_project(self.source)

    def test_clipped_english_visible_text_bilingual_and_manual_restore(self):
        for restore in (False, True):
            source = self.clipped_source(restore=restore)
            expected = "Hi, um Bob" if restore else "Hi,  Bob"
            model = Mock(return_value={"groups": [{"id": "c0001", "text": "你好，鲍勃"}]})
            result = run_llm_postprocess(self.request("translate_zh", accept, merge_bilingual=True,
                                                       generate_comparison=True), complete=model)
            self.assertEqual(model.call_args.args[1], [{"id": "c0001", "text": expected}])
            output = read_project(result.project_path)
            self.assertEqual(get_main_track(output), get_main_track(source))
            self.assertEqual(output["gap_remove"], source["gap_remove"])
            track, = get_tracks_by_role(output, "secondary")
            self.assertEqual(track["segments"][0]["text"], "你好，鲍勃")
            self.assertIn("你好，鲍勃\n" + expected, result.srt_path.read_text(encoding="utf-8-sig"))

    def test_same_visible_translation_omits_extension_and_preserves_reversible_backfill(self):
        source = self.clipped_source()
        for backfill in (False, True):
            result = run_llm_postprocess(
                self.request("translate_zh", accept, embed_translations=backfill, generate_comparison=True),
                complete=lambda _, batch: {"groups": batch},
            )
            output = read_project(result.project_path)
            self.assertEqual(get_main_track(output), get_main_track(source))
            self.assertEqual(output["gap_remove"], source["gap_remove"])
            self.assertEqual(result.ai_receipt["appliedCount"], 0)
            self.assertEqual(result.ai_receipt["output"]["secondaryAfter"], 0)
            self.assertNotIn("um", result.srt_path.read_text(encoding="utf-8-sig"))
            self.assertTrue(result.comparison_path.is_file())

    def test_reviewed_backfill_edit_matching_pre_cut_text_exports_approved_words(self):
        raw, shown = "我们嗯今天开始", "我们今天开始"
        cue = {"id": "a", "start": 0, "end": 1800, "text": raw, "items": [
            {"text": char, "start": i * 100, "end": i * 100 + 80} for i, char in enumerate(raw)
        ]}
        source = make_project([cue])
        source["gap_remove"] = _build_gap_remove(source, scoped_item_ranges(cue, [2]))
        self.source.write_text(json.dumps(source), encoding="utf-8")
        original = self.source.read_bytes()

        def review(view):
            group, = view["groups"]
            self.assertEqual(group["source"][0]["text"], shown)
            return {"action": "apply", "decisions": [
                {"id": group["id"], "choice": "edit", "rows": [{"text": raw}]},
            ]}

        result = run_llm_postprocess(
            self.request("translate_en", review, embed_translations=True, generate_comparison=True),
            complete=lambda *_: {"groups": [{"id": "c0001", "text": "We begin today"}]},
        )
        output = read_project(result.project_path)
        written, = get_main_track(output)["segments"]
        self.assertEqual(written, {k: v for k, v in cue.items() if k != "items"})
        self.assertEqual(output["gap_remove"], source["gap_remove"])
        self.assertEqual(self.source.read_bytes(), original)
        self.assertEqual(result.srt_path.read_text(encoding="utf-8-sig").splitlines()[2], raw)
        self.assertEqual(result.ai_receipt["appliedCount"], 1)
        self.assertEqual(result.ai_receipt["output"]["mode"], "backfill")
        self.assertEqual(result.ai_receipt["output"]["mainChanged"], 0)  # Stored strings still match.

        html = result.comparison_path.read_text(encoding="utf-8")
        payload = html.split('<script id="comparison-data" type="application/json">', 1)[1]
        data = json.loads(payload.split("</script>", 1)[0])
        self.assertEqual((data["before"], data["after"]), (shown, raw))
        packet = json.loads(data["translationReview"]["snapshot"])
        entry, = packet["entries"]
        self.assertEqual((entry["source"], entry["translation"]), (shown, raw))
        self.assertEqual(get_main_track(packet["result"]), get_main_track(output))
        self.assertEqual(get_main_track(packet["source"]), get_main_track(source))
        with self.assertRaisesRegex(ValueError, "局部剪辑"):
            visible_translation_source(output)
        with self.assertRaisesRegex(ValueError, "回填词项"):
            comparison_data(source, source, "translate_en-backfill", translation=result.translation_project,
                            reviewed_translation=True)

    def test_invalid_scope_and_fully_hidden_cue_are_not_sent(self):
        source = self.clipped_source()
        source["gap_remove"]["provenance"]["sources"]["ai_cleanup"][0]["cleanup_scope"]["text"] = "wrong"
        self.source.write_text(json.dumps(source), encoding="utf-8")
        model, review = Mock(), Mock()
        with self.assertRaisesRegex(ValueError, "局部剪辑"):
            run_llm_postprocess(self.request("translate_zh", review), complete=model)
        self.clipped_source(hide_all=True)
        with self.assertRaisesRegex(ValueError, "已启用字幕"):
            run_llm_postprocess(self.request("translate_zh", review), complete=model)
        model.assert_not_called()
        review.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.source])

    def test_disabled_translation_is_locked_and_never_synthesized(self):
        project = read_project(self.source)
        disabled, enabled = get_main_track(project)["segments"]
        disabled["disabled"] = True
        disabled["inline_color"] = make_inline_color(disabled["text"], [[0, 1, "#168A69"]])
        self.source.write_text(json.dumps(project), encoding="utf-8")
        for backfill in (False, True):
            with self.subTest(backfill=backfill):
                model = Mock(side_effect=groups)
                result = run_llm_postprocess(self.request("translate_en", accept, embed_translations=backfill), complete=model)
                self.assertEqual([row["id"] for row in model.call_args.args[1]], ["c0002"])
                output = read_project(result.project_path)
                self.assertEqual(get_main_track(output)["segments"][0], disabled)
                self.assertEqual(result.ai_receipt["results"][0]["reason"], "not_processed")
                if backfill:
                    self.assertEqual(result.ai_receipt["output"]["mode"], "backfill")
                    self.assertEqual(get_main_track(output)["segments"][1]["text"], "候选42")
                else:
                    binding, = output["bindings"]
                    self.assertEqual(binding["source"]["segment_id"], enabled["id"])
                    self.assertEqual(result.ai_receipt["output"]["secondaryAfter"], 1)

    def test_disabled_filter_does_not_relax_coverage_or_change_automatic_mode(self):
        project = read_project(self.source)
        first, last = get_main_track(project)["segments"]
        first["disabled"] = True
        self.source.write_text(json.dumps(project), encoding="utf-8")
        for decisions in ([{"id": "g1", "choice": "accept"}], [edit("g1", "改写"), {"id": "g2", "choice": "accept"}]):
            review = Mock(return_value={"action": "apply", "decisions": decisions})
            with self.assertRaises(ValueError):
                run_llm_postprocess(self.request("translate_en", review), complete=groups)
            review.assert_called_once()
            self.assertEqual(list(self.root.iterdir()), [self.source])

        last["disabled"] = True
        self.source.write_text(json.dumps(project), encoding="utf-8")
        model, review = Mock(side_effect=groups), Mock(side_effect=accept)
        with self.assertRaisesRegex(ValueError, "已启用字幕"):
            run_llm_postprocess(self.request("translate_en", review), complete=model)
        model.assert_not_called()
        review.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.source])
        run_llm_postprocess(self.request("translate_en", None), complete=model)
        self.assertEqual([row["id"] for row in model.call_args.args[1]], ["c0001", "c0002"])

    def test_partial_failure_locks_the_matching_stable_id(self):
        def model(prompt, batch):
            if batch[0]["id"] == "c0001":
                raise LlmClientError("offline", category="network")
            return punctuate(prompt, batch)

        def review(view):
            self.assertEqual([g["locked"] for g in view["groups"]], [True, False])
            return {"action": "apply", "decisions": [{"id": "g2", "choice": "accept"}]}

        with patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 1):
            result = run_llm_postprocess(self.request("proofread", review), complete=model)
        rows = get_main_track(read_project(result.project_path))["segments"]
        self.assertEqual([(r["id"], r["text"]) for r in rows], [("c0002", "甲"), ("c0001", "乙。")])
        self.assertEqual(result.ai_receipt["results"][0]["reason"], "not_processed")

    def test_review_keeps_drifted_row_locked_and_accepts_verified_sibling(self):
        def model(prompt, batch):
            answer = punctuate(prompt, batch)
            if batch[0]["id"] == "c0001":
                answer["groups"][0]["text"] = "乙"
            return answer

        def review(view):
            self.assertEqual([g["locked"] for g in view["groups"]], [True, False])
            return {"action": "apply", "decisions": [{"id": "g2", "choice": "accept"}]}

        complete = Mock(side_effect=model)
        result = run_llm_postprocess(self.request("proofread", review), complete=complete)
        self.assertEqual(complete.call_count, 3)  # Initial pair followed by one retry per row.
        rows = get_main_track(read_project(result.project_path))["segments"]
        self.assertEqual([(r["id"], r["text"]) for r in rows], [("c0002", "甲"), ("c0001", "乙。")])

    def test_reviewed_backfill_keeps_style_and_markers(self):
        self.write("123", "你好1")

        def review(view):
            answer = accept(view)
            answer["decisions"][-1] = edit("g2", "Hello2")
            return answer

        result = run_llm_postprocess(self.request("translate_en", review, embed_translations=True), complete=groups)
        project = read_project(result.project_path)
        self.assertEqual(result.ai_receipt["output"]["mode"], "backfill")
        self.assertTrue(project["markers"]["items"])
        self.assertEqual(valid_inline_bold(get_main_track(project)["segments"][1]), ((0, 1),))
        self.assertEqual(valid_inline_color(get_main_track(project)["segments"][1]), ((0, 1, "#168A69"),))

    def test_same_text_color_only_translation_is_applied(self):
        self.write("原文")
        before = self.source.read_bytes()
        answer = {"action": "apply", "decisions": [{"id": "g1", "choice": "edit", "rows": [
            {"text": "原文", "bold": [], "colors": [[1, 2, "#168a69"], [0, 1, "#168A69"], [0, 1, "#168a69"]]},
        ]}]}
        for backfill in (False, True):
            with self.subTest(backfill=backfill):
                request = LlmPostprocessRequest(self.source, None, OutputMode.SRT, "translate_en", "",
                                                embed_translations=backfill, review=lambda _: answer)
                result = run_llm_postprocess(request, complete=groups)
                self.assertEqual(self.source.read_bytes(), before)
                self.assertEqual(result.ai_receipt["appliedCount"], 1)
                self.assertEqual(result.ai_receipt["output"]["mainChanged"], 0)
                project = read_project(result.project_path)
                if backfill:
                    track = get_main_track(project)
                else:
                    track, = get_tracks_by_role(project, "secondary")
                    self.assertNotIn("inline_color", get_main_track(project)["segments"][0])
                cue, = track["segments"]
                self.assertEqual(cue["inline_color"], make_inline_color("原文", [[0, 2, "#168A69"]]))

    def test_translated_text_reuses_binding_without_reintroducing_removed_styles(self):
        self.write("原文")
        styled = {"action": "apply", "decisions": [edit("g1", "Hello")]}
        first = run_llm_postprocess(self.request("translate_en", lambda _: styled), complete=groups)
        source = read_project(first.project_path)
        self.source.write_text(json.dumps(source), encoding="utf-8")
        plain = {"action": "apply", "decisions": [{"id": "g1", "choice": "edit", "rows": [
            {"text": "Hello", "bold": [], "colors": []},
        ]}]}
        second = run_llm_postprocess(self.request("translate_en", lambda _: plain), complete=groups)
        result = read_project(second.project_path)
        self.assertEqual(source["bindings"], result["bindings"])
        self.assertEqual(get_main_track(source), get_main_track(result))
        track, = get_tracks_by_role(result, "secondary")
        cue, = track["segments"]
        self.assertEqual(cue["text"], "Hello")
        self.assertNotIn("inline_bold", cue)
        self.assertNotIn("inline_color", cue)

    def test_color_removal_needs_project_even_without_remaining_styles(self):
        self.write("原文")
        source = read_project(self.source)
        get_main_track(source)["segments"][0]["inline_color"] = make_inline_color("原文", [[0, 1, "#168A69"]])
        self.source.write_text(json.dumps(source), encoding="utf-8")
        answer = {"action": "apply", "decisions": [{"id": "g1", "choice": "edit", "rows": [
            {"text": "原文", "colors": []},
        ]}]}
        request = LlmPostprocessRequest(self.source, None, OutputMode.SRT, "proofread", "", review=lambda _: answer)
        result = run_llm_postprocess(request, complete=punctuate)
        self.assertEqual(result.ai_receipt["appliedCount"], 1)
        self.assertNotIn("inline_color", get_main_track(read_project(result.project_path))["segments"][0])
        self.assertTrue(any("MOSP" in warning for warning in result.warnings))
        answer["decisions"][0]["rows"][0]["text"] = "人工定稿"
        changed = run_llm_postprocess(request, complete=punctuate)
        row = get_main_track(read_project(changed.project_path))["segments"][0]
        self.assertEqual(row["text"], "人工定稿")
        self.assertNotIn("inline_color", row)
        self.assertTrue(any("MOSP" in warning for warning in changed.warnings))

    def test_translation_refuses_partial_review(self):
        model = Mock(side_effect=groups)
        with self.assertRaises(ValueError):
            run_llm_postprocess(self.request("translate_en", lambda _: {
                "action": "apply", "decisions": [{"id": "g1", "choice": "accept"}],
            }), complete=model)
        model.assert_called_once()
        self.assertEqual(list(self.root.iterdir()), [self.source])

    def test_snapshot_checked_before_review_and_after_commit_gate(self):
        def change():
            self.write("已替换")
            return True

        def model(prompt, batch):
            change()
            return punctuate(prompt, batch)

        review = Mock(side_effect=accept)
        with self.assertRaises(SourceChangedError):
            run_llm_postprocess(self.request("proofread", review), complete=model)
        review.assert_not_called()
        self.write("甲", "乙")
        with self.assertRaises(SourceChangedError):
            run_llm_postprocess(self.request("proofread", review), complete=punctuate, begin_commit=change)
        review.assert_called_once()
        self.assertEqual(list(self.root.iterdir()), [self.source])

    def test_resegment_keep_restores_whole_group(self):
        def review(view):
            group, = view["groups"]
            self.assertEqual((len(group["source"]), len(group["suggested"])), (2, 1))
            return {"action": "apply", "decisions": [{"id": group["id"], "choice": "keep"}]}

        result = run_llm_postprocess(self.request("resegment", review), complete=lambda *_: {"draft": "[c0002]"})
        self.assertEqual(get_main_track(read_project(result.project_path)), get_main_track(read_project(self.source)))
        self.assertEqual(result.ai_receipt["appliedCount"], 0)
        self.assertEqual(result.ai_receipt["skippedCount"], 2)

    def test_split_counts_one_source_and_preserves_padding_and_word_clock(self):
        self.source.write_text(json.dumps(make_project([{
            "id": "real-id", "start": 0, "end": 2000, "text": "你好。再见。",
            "items": [{"start": 100, "end": 900, "text": "你好。"},
                      {"start": 1100, "end": 1900, "text": "再见。"}],
        }])), encoding="utf-8")
        model = Mock(return_value={"draft": "[c0001a0001]\n[c0001a0002]"})
        result = run_llm_postprocess(self.request("resegment", accept), complete=model)
        model.assert_called_once()
        left, right = get_main_track(read_project(result.project_path))["segments"]
        self.assertEqual((left["start"], right["end"]), (0, 2000))
        self.assertEqual((left["items"][0]["start"], right["items"][0]["end"]), (100, 1900))
        self.assertEqual(result.ai_receipt["appliedCount"], 1)

    def test_markers_only_with_srt_input(self):
        path = self.root / "source.srt"
        path.write_text("1\n00:00:00,000 --> 00:00:01,000\n原文1\n", encoding="utf-8")
        request = LlmPostprocessRequest(None, path, OutputMode.SRT, "custom", "", review=lambda _: {"action": "markers"})
        result = run_llm_postprocess(request, complete=groups)
        self.assertIn("原文1", result.srt_path.read_text(encoding="utf-8-sig"))
        self.assertTrue(read_project(result.project_path)["markers"]["items"])
        self.assertTrue(any("MOSP" in w for w in result.warnings))
        self.assertEqual(result.ai_receipt["appliedCount"], 0)

    def test_resegment_and_combo_preserve_styles_and_never_revive_stale_color(self):
        color = make_inline_color("甲", [[0, 1, "#168A69"]])
        cues = [
            {"id": "styled", "start": 0, "end": 500, "text": "甲", "inline_color": color},
            {"id": "unknown", "start": 500, "end": 1000, "text": "乙", "inline_color": {**color, "extra": 1}},
            {"id": "stale", "start": 1000, "end": 2000, "text": "甲乙", "inline_color": color, "items": [
                {"text": "甲", "start": 1000, "end": 1500}, {"text": "乙", "start": 1500, "end": 2000},
            ]},
        ]
        self.source.write_text(json.dumps(make_project(cues)), encoding="utf-8")
        original = self.source.read_bytes()
        model = Mock(return_value={"draft": "[c0003a0001]\n[c0003a0002]"})
        result = run_llm_postprocess(self.request("resegment", None), complete=model)
        self.assertEqual([r["id"] for r in model.call_args.args[1]], ["c0003"])
        self.assertEqual(self.source.read_bytes(), original)

        def split(_settings, _prompt, payload, **_kwargs):
            return {"choices": [{"message": {"content": json.dumps({"end_ids": payload[0]["legal_end_ids"]})}}]}

        with patch("maw.postprocess_combo._request_completion", side_effect=split):
            combo = run_batch(cues, Options(resegment=True), LlmSettings("custom", "", "http://127.0.0.1:1234", "test"))
        for rows in (get_main_track(read_project(result.project_path))["segments"], list(combo.segments)):
            self.assertEqual(rows[:2], cues[:2])
            self.assertEqual([r["text"] for r in rows[2:]], ["甲", "乙"])
            self.assertTrue(all("inline_color" not in r for r in rows[2:]))

    def test_combo_one_review_after_all_batches(self):
        self.write("原文12", *(["原文"] * 40))
        original = self.source.read_bytes()
        first = get_main_track(read_project(self.source))["segments"][0]

        def transport(_settings, _prompt, payload, **_kwargs):
            data = payload[0]
            atom = data["atoms"][0]
            atoms = [{**a, "text": a["text"].replace("12", "13")} for a in data["atoms"]]
            value = {"atoms": atoms, "end_ids": data["original_end_ids"],
                     "bold": [{"id": atom["id"], "start": 0, "end": 1, "text": "原"}]}
            return {"choices": [{"message": {"content": json.dumps(value)}}]}

        review = Mock(return_value={"action": "apply", "decisions": [
            {"id": "g1", "choice": "keep"}, edit("g41", "终稿"),
        ]})
        with patch("maw.postprocess_combo._request_completion", side_effect=transport) as model:
            result = run_file(self.request("combo", review, trigger="pipeline"), Options(proofread=True, resegment=True, bold=True),
                              LlmSettings("custom", "", "http://127.0.0.1:1234", "test"))
        self.assertEqual(model.call_count, 2)
        review.assert_called_once()
        self.assertEqual(result.stats["requests"], 2)
        view = review.call_args.args[0]
        self.assertEqual(len(view["groups"]), 41)
        self.assertIn("number", view["groups"][0]["kinds"])
        self.assertEqual(self.source.read_bytes(), original)
        self.assertEqual(result.ai_receipt["trigger"], "pipeline")
        self.assertEqual(result.ai_receipt["appliedCount"], 1)
        rows = get_main_track(read_project(result.project_path))["segments"]
        self.assertEqual(rows[0], first)
        self.assertEqual(result.ai_receipt["results"][0]["status"], "skipped")
        self.assertEqual(result.ai_receipt["results"][-1]["status"], "applied")
        self.assertEqual(rows[-1]["text"], "终稿")
        self.assertEqual(valid_inline_color(rows[-1]), ((0, 1, "#168A69"),))
        self.assertFalse(valid_inline_bold(rows[-1]))  # Echoing the old offset cannot bold a different word.
