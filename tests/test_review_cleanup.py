"""Manual cleanup review uses fake completions and isolated local inputs."""

import json
import tempfile
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import Mock

from tests.compact_assertions import CompactContainerAssertions

from maw.launcher_review import ReviewGate
from maw.postprocess import OutputMode
from maw.postprocess_ai_cleanup import AiCleanupRequest, _build_gap_remove, run_ai_cleanup
from maw.postprocess_ai_cleanup_items import scoped_item_ranges
from maw.postprocess_io import SourceChangedError, read_project
from maw.postprocess_llm import LlmClientError
from maw.project_tracks import get_main_track, make_project


def cue(index, text):
    start = index * 2000
    return {
        "id": f"original-{index}", "start": start, "end": start + 1800, "text": text,
        "items": [{"text": char, "start": start + 113 * i, "end": start + 113 * i + 81}
                  for i, char in enumerate(text)],
    }


def accept(key):
    return {"action": "apply", "decisions": [{"id": key, "choice": "accept"}], "confirmCuts": True}


class CleanupReviewTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "input.mosp"
        self.project = make_project([cue(0, "我们嗯今天开始"), cue(1, "再来一遍"), cue(2, "嗯")])
        self.save()
        self.model = Mock(return_value={"timeline": "[c001] 我们~~嗯~~今天开始\n[c002] ~~再来一遍~~\n[c003] ~~嗯~~"})

    def save(self):
        self.source.write_text(json.dumps(self.project), encoding="utf-8")

    def request(self, callback, **options):
        return AiCleanupRequest(self.source, None, None, OutputMode.BOTH, review=callback, **options)

    def test_only_explicit_choice_commits_immutable_word_plan(self):
        views = []

        def review(view):
            views.append(view)
            view["groups"][0]["suggested"][0].update(text="伪造", start=1)
            return accept("g1")

        gate = ReviewGate(review, Event(), "ai_cleanup")
        result = run_ai_cleanup(self.request(gate), complete=self.model, begin_commit=gate.begin_commit)
        self.model.assert_called_once()
        view, = views
        self.assertEqual(view["operation"], "ai_cleanup")
        first, second, last = view["groups"]
        self.assertEqual(first["kinds"], ["cut", "filler"])
        self.assertIn("嗯", "".join(first["notes"]))
        self.assertEqual(second["suggested"], [])
        self.assertEqual(last["kinds"], ["review"])
        self.assertTrue(last["locked"])
        self.assertEqual(last["suggested"], last["source"])
        output = read_project(result.project_path)
        self.assertEqual(output["tracks"], read_project(self.source)["tracks"])
        cut, = output["gap_remove"]["provenance"]["sources"]["ai_cleanup"]
        self.assertEqual((cut["start"], cut["end"]), (226, 307))
        self.assertEqual(cut["cleanup_scope"], {
            "segment_id": "original-0", "item_start": 2, "item_end": 3, "text": "嗯",
        })
        srt = result.srt_path.read_text(encoding="utf-8-sig")
        self.assertIn("我们今天开始", srt)
        self.assertIn("再来一遍", srt)
        self.assertNotIn("伪造", srt)

    def test_whole_cut_preserves_bound_secondary_and_original_items(self):
        self.project["tracks"].append({
            "id": "sub", "role": "secondary", "enabled": True, "name": "译文",
            "segments": [{"id": "sub1", "start": 2000, "end": 3800, "text": "Again"}],
        })
        self.project["bilingual"]["active_track_id"] = "sub"
        self.project["bindings"].append({
            "id": "link", "source": {"track_id": "main", "segment_id": "original-1"},
            "target": {"track_id": "sub", "segment_id": "sub1"}, "start_offset_ms": 0, "end_offset_ms": 0,
        })
        self.save()
        result = run_ai_cleanup(self.request(lambda _: accept("g2")), complete=self.model)
        output = read_project(result.project_path)
        original = read_project(self.source)
        self.assertEqual(output["tracks"][1], original["tracks"][1])
        self.assertEqual(output["bindings"], original["bindings"])
        self.assertEqual(output["bilingual"], original["bilingual"])
        self.assertEqual(get_main_track(output)["segments"][1], {
            **get_main_track(original)["segments"][1], "disabled": True,
        })
        cut, = output["gap_remove"]["provenance"]["sources"]["ai_cleanup"]
        self.assertEqual((cut["start"], cut["end"]), (2000, 3800))
        self.assertNotIn("再来一遍", result.srt_path.read_text(encoding="utf-8-sig"))

    def test_prior_scope_and_new_indices_use_original_clock(self):
        self.project = make_project([cue(0, "呃我们嗯今天开始")])
        segment, = get_main_track(self.project)["segments"]
        self.project["gap_remove"] = _build_gap_remove(self.project, scoped_item_ranges(segment, [0]))
        self.save()
        review = Mock(return_value=accept("g1"))
        result = run_ai_cleanup(self.request(review), complete=lambda *_: {"timeline": "[c001] 我们嗯今天开始"})
        group, = review.call_args.args[0]["groups"]
        self.assertEqual(group["source"][0]["text"], "呃我们嗯今天开始")
        self.assertEqual(group["suggested"][0]["text"], "我们今天开始")
        self.assertIn("已有空隙", "".join(group["notes"]))
        output = read_project(result.project_path)
        old, new = output["gap_remove"]["provenance"]["sources"]["ai_cleanup"]
        self.assertEqual(old, self.project["gap_remove"]["provenance"]["sources"]["ai_cleanup"][0])
        self.assertEqual(new["cleanup_scope"]["item_start"], 3)
        self.assertEqual(new["start"], segment["items"][3]["start"])

    def test_manual_restore_blocks_new_cut_and_keep_preserves_history(self):
        self.project = make_project([cue(0, "我们嗯今天开始")])
        gap = _build_gap_remove(self.project, [])
        gap["provenance"]["manual_overrides"] = [
            {"id": "restore", "start": 226, "end": 307, "removed": False},
        ]
        self.project["gap_remove"] = gap
        self.project["gap_remove"] = _build_gap_remove(self.project, [])
        self.save()
        review = Mock(return_value={"action": "apply", "decisions": []})
        result = run_ai_cleanup(self.request(review), complete=lambda *_: {"timeline": "[c001] 我们~~嗯~~今天开始"})
        group, = review.call_args.args[0]["groups"]
        self.assertEqual(group["kinds"], ["review"])
        self.assertTrue(group["locked"])
        self.assertEqual(read_project(result.project_path)["gap_remove"], read_project(self.source)["gap_remove"])

    def test_forged_or_unconfirmed_actions_never_reach_commit(self):
        valid = accept("g1")
        decision, = valid["decisions"]
        for answer in (
            {"action": "apply", "decisions": [decision]},
            {**valid, "confirmCuts": 1}, {**valid, "confirmCuts": False},
            {**valid, "decisions": []}, {**valid, "decisions": [decision, decision]},
            {**valid, "decisions": [{**decision, "start": 0}]},
            {**valid, "decisions": [{**decision, "choice": "edit", "rows": [{"text": "改写"}]}]},
            {**valid, "decisions": [{**decision, "choice": "keep"}]},
            accept("g3"), accept("unknown"), {"action": "markers", "confirmCuts": True},
        ):
            with self.subTest(answer=answer):
                commit = Mock(return_value=True)

                def forged(view):
                    view["groups"][2].update(locked=False, changed=True, kinds=["cut"])
                    return answer

                with self.assertRaises((ValueError, LlmClientError)):
                    run_ai_cleanup(self.request(forged), complete=self.model, begin_commit=commit)
                commit.assert_not_called()
                self.assertEqual(list(self.root.iterdir()), [self.source])

    def test_markers_only_preserves_text_and_adds_mosp(self):
        request = AiCleanupRequest(self.source, None, None, OutputMode.SRT, review=lambda _: {"action": "markers"})
        result = run_ai_cleanup(request, complete=self.model)
        self.assertTrue(any("MOSP" in warning for warning in result.warnings))
        output = read_project(result.project_path)
        self.assertEqual(output["tracks"], read_project(self.source)["tracks"])
        self.assertNotIn("gap_remove", output)
        markers = output["markers"]["items"]
        self.assertEqual(len(markers), 3)
        self.assertTrue(all(m["review"]["status"] == "pending" and "cleanup_action" not in m for m in markers))

    def test_no_word_clock_no_model_or_cut(self):
        source = self.root / "speech.srt"
        source.write_text("1\n00:00:00,000 --> 00:00:01,000\n我们嗯今天开始\n", encoding="utf-8")
        review = Mock(return_value={"action": "markers"})
        request = AiCleanupRequest(None, source, None, OutputMode.SRT, review=review)
        result = run_ai_cleanup(request, complete=self.model)
        self.model.assert_not_called()
        group, = review.call_args.args[0]["groups"]
        self.assertTrue(group["locked"])
        self.assertEqual(group["kinds"], ["review"])
        self.assertNotIn("gap_remove", read_project(result.project_path))

    def test_audit_objection_precedes_one_human_review(self):
        self.project = make_project([cue(0, "我们嗯今天开始")])
        self.save()
        model = Mock(side_effect=[
            {"timeline": "[c001] 我们~~嗯~~今天开始"}, {"timeline": "[c001] 我们嗯今天开始"},
            {"reviews": [{"id": "c001", "reason": "需回听"}]},
        ])
        review = Mock(return_value={"action": "apply", "decisions": []})
        result = run_ai_cleanup(self.request(review, review_enabled=True), complete=model)
        self.assertEqual(model.call_count, 3)
        review.assert_called_once()
        group, = review.call_args.args[0]["groups"]
        self.assertEqual(group["kinds"], ["review"])
        self.assertIn("需回听", group["notes"])
        self.assertNotIn("gap_remove", read_project(result.project_path))

    def test_cancel_close_or_lost_commit_never_writes_diagnostics(self):
        for callback, commit in (
            (Mock(return_value={"action": "cancel"}), True),
            (Mock(side_effect=RuntimeError("私密对话")), True),
            (Mock(return_value=accept("g1")), False),
        ):
            self.model.reset_mock()
            with self.assertRaises(LlmClientError) as caught:
                run_ai_cleanup(self.request(callback), complete=self.model, begin_commit=lambda: commit)
            self.assertEqual(caught.exception.category, "cancelled")
            self.assertNotIn("私密对话", str(caught.exception))
            self.model.assert_called_once()
            callback.assert_called_once()
            self.assertEqual(list(self.root.iterdir()), [self.source])

    def test_changed_project_or_reference_aborts_before_commit(self):
        script = self.root / "reference.txt"
        script.write_text("今天开始", encoding="utf-8")
        for target in (script, self.source):
            def change(_):
                target.write_text("已替换", encoding="utf-8")
                return {"action": "markers"}

            request = AiCleanupRequest(self.source, None, script, OutputMode.JSON, review=change)
            commit = Mock(return_value=True)
            with self.assertRaises(SourceChangedError):
                run_ai_cleanup(request, complete=self.model, begin_commit=commit)
            commit.assert_not_called()
            self.assertEqual(set(self.root.iterdir()), {self.source, script})
