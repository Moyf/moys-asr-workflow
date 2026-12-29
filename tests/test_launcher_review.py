"""Offline checks for the Launcher review bridge and pipeline barriers."""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path
from threading import Event
from unittest.mock import Mock, patch

from maw import postprocess_pipeline as pipeline
from tests.compact_assertions import CompactContainerAssertions

from maw.gui_web import LauncherApi
from maw.launcher_ai_task import LauncherTask
from maw.launcher_task_workflow import plan_digest, resume_plan
from maw.task_ledger import TaskUnavailable
from maw.inline_bold import make_inline_bold, valid_inline_bold
from maw.inline_color import valid_inline_color
from maw.launcher_review import LauncherReview, ReviewGate, _public_view, _valid_answer
from maw.postprocess_annotations import append_markers
from maw.postprocess_combo import Options
from maw.postprocess_io import read_project, render_srt
from maw.project_tracks import get_main_track, get_track, make_project
from maw.review_workbench import review_candidate


def view(operation="proofread"):
    return {"operation": operation, "groups": [{
        "id": "g1", "source": [{"text": "原", "start": 0, "end": 500}],
        "suggested": [{"text": "新", "start": 0, "end": 500}], "locked": False,
    }]}


def answer(choice="accept", **extra):
    return {"action": "apply", "decisions": [{"id": "g1", "choice": choice, **extra}]}


class LauncherReviewTests(unittest.TestCase):
    def setUp(self):
        self.api = object.__new__(LauncherApi)
        self.api._ai_review = LauncherReview()
        self.api._trusted_launcher_source = lambda: True
        self.workers = ThreadPoolExecutor(max_workers=2)
        self.addCleanup(self.workers.shutdown)
        self.addCleanup(self.api._ai_review.close)

    def pending(self):
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline:
            result = self.api.get_ai_review({})
            if result.get("pending"):
                return result
            time.sleep(0.005)
        self.fail("review did not become visible")

    def submit(self, token, data):
        return self.api.submit_ai_review({"reviewId": token, "answer": data})

    def test_one_shot_isolation_and_display_projection(self):
        data = view()
        data.update(project={}, path="private")
        data["groups"][0]["source"][0]["metadata"] = "private"
        first = self.workers.submit(self.api._ai_review.wait, data, cancel=Event())
        result = self.pending()
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("project", result["view"])
        token = result["reviewId"]
        result["view"]["groups"].clear()
        second = self.workers.submit(self.api._ai_review.wait, view("combo"), cancel=Event())
        self.assertFalse(LauncherReview().submit({"reviewId": token, "answer": answer()})["ok"])
        self.assertTrue(self.submit(token, answer())["ok"])
        self.assertEqual(first.result(timeout=2), answer())
        next_review = self.pending()
        next_token = next_review["reviewId"]
        self.assertNotEqual(token, next_token)
        self.assertEqual(self.api.get_ai_review({"knownReviewId": token}), next_review)
        self.assertEqual(next_review["view"]["operation"], "combo")
        self.assertFalse(self.submit(token, {"action": "cancel"})["ok"])
        self.assertFalse(second.done())
        self.assertTrue(self.submit(next_token, {"action": "markers"})["ok"])
        self.assertEqual(second.result(timeout=2), {"action": "markers"})
        self.assertEqual(self.api.get_ai_review({}), {"ok": True, "pending": False})
        self.assertEqual(self.api.get_ai_review({"knownReviewId": next_token}), {"ok": True, "pending": False})

    def test_heartbeat_skips_copy_refreshes_timeout_and_allows_full_recovery(self):
        with patch("maw.launcher_review.monotonic", return_value=10) as clock:
            future = self.workers.submit(self.api._ai_review.wait, view(), cancel=Event())
            snapshot = self.pending()
            token = snapshot["reviewId"]
            heartbeat = {"knownReviewId": token}
            with patch("maw.launcher_review.deepcopy", side_effect=AssertionError("copied draft")):
                for now in (110, 210):
                    clock.return_value = now
                    self.assertEqual(self.api.get_ai_review(heartbeat), {
                        "ok": True, "pending": True, "reviewId": token, "unchanged": True,
                    })
            self.assertFalse(future.done())
            recovered = self.api.get_ai_review({})
            self.assertEqual(recovered, snapshot)
            recovered["view"]["groups"].clear()
            self.assertEqual(self.api.get_ai_review({}), snapshot)
            clock.return_value = 310
            for bad in (None, [], {"knownReviewId": token, "extra": False}, {"reviewId": token},
                        *({"knownReviewId": value} for value in (None, 1, True, [], {}, "", " ", token + "\n"))):
                self.assertEqual(self.api.get_ai_review(bad)["code"], "invalid_review")
            # Malformed requests did not renew the lease, and a late valid
            # heartbeat cannot revive the expired token.
            clock.return_value = 331
            self.assertEqual(self.api.get_ai_review(heartbeat), {"ok": True, "pending": False})
            self.assertEqual(future.result(timeout=2), {"action": "cancel"})
            self.assertFalse(self.submit(token, answer())["ok"])

    def test_heartbeat_still_checks_window_and_cancellation(self):
        for lose_trust in (False, True):
            cancel = Event()
            future = self.workers.submit(self.api._ai_review.wait, view(), cancel=cancel)
            token = self.pending()["reviewId"]
            if lose_trust:
                self.api._trusted_launcher_source = lambda: False
            else:
                cancel.set()
            heartbeat = {"knownReviewId": token}
            self.assertEqual(self.api.get_ai_review(heartbeat), {"ok": True, "pending": False})
            self.assertEqual(future.result(timeout=2), {"action": "cancel"})
            self.assertTrue(cancel.is_set())
            self.assertFalse(self.submit(token, answer())["ok"])
        self.assertTrue(self.api._ai_review.closed.is_set())
        self.assertEqual(self.api.get_ai_review(heartbeat), {"ok": True, "pending": False})

    def test_translation_rejects_incomplete_or_injected_edits_without_releasing_worker(self):
        future = self.workers.submit(self.api._ai_review.wait, view("translate_en"), cancel=Event())
        token = self.pending()["reviewId"]
        for bad in ({"action": "markers"}, {"action": "apply", "decisions": []}, answer("keep"),
                    answer("edit", rows=[]), answer("edit", rows=[{"text": " "}]),
                    answer("edit", rows=[{"text": "text", "start": 100}]),
                    answer("edit", rows=[{"text": "😀", "bold": [[0, 2]]}]),
                    answer("accept", path="ignored")):
            self.assertFalse(self.submit(token, bad)["ok"])
            self.assertFalse(future.done())
            self.assertEqual(self.pending()["reviewId"], token)
        valid = answer("edit", rows=[{"text": "😀", "bold": [[0, 1]], "colors": []}])
        self.assertTrue(self.submit(token, valid)["ok"])
        self.assertEqual(future.result(timeout=2), valid)

    def test_translation_accepts_only_unchanged_locked_blanks_and_target_language(self):
        data = view("translate_en")
        for key, text in (("g2", "  "), ("g3", "English")):
            row = {"text": text, "start": 500, "end": 700}
            data["groups"].append({"id": key, "source": [row], "suggested": [dict(row)], "locked": True})
        accepted = answer()
        accepted["decisions"].extend({"id": key, "choice": "accept"} for key in ("g2", "g3"))
        self.assertTrue(_valid_answer(data, accepted))
        self.assertFalse(_valid_answer(data, answer()))
        for index in (1, 2):
            for choice in ("keep", "edit"):
                changed = deepcopy(accepted)
                changed["decisions"][index]["choice"] = choice
                if choice == "edit":
                    changed["decisions"][index]["rows"] = [{"text": "new"}]
                self.assertFalse(_valid_answer(data, changed))
            changed = deepcopy(data)
            changed["groups"][index]["suggested"][0]["text"] = "new"
            self.assertFalse(_valid_answer(changed, accepted))
        data["groups"][1]["locked"] = False
        self.assertFalse(_valid_answer(data, accepted))

    def test_multiline_edits_reuse_one_review_after_rejected_text_and_styles(self):
        text = "前行\n\n后行"
        project = make_project([dict(id="a", text=text, start=0, end=500)])
        wait = Mock(side_effect=lambda v: self.api._ai_review.wait(v, cancel=Event()))
        future = self.workers.submit(review_candidate, project, deepcopy(project),
                                     operation="proofread", max_chars=8, review=wait)
        pending = self.pending()
        token = pending["reviewId"]
        self.assertEqual(pending["view"]["maxChars"], 8)
        for bad in (
            {"text": "前行\n后行"}, {"text": "前行\r\n\r\n后行"},
            {"text": "前行\n改\n后行"}, {"text": " \n\n后行"},
            {"text": "**前**\n\n后行"}, {"text": "前\x01\n\n后行"},
            {"text": "前行\n\n后行已经超过限制"},
            {"text": text, "inline_bold": {}}, {"text": text, "colors": [[0, 7, "#abcdef"]]},
            {"text": text, "colors": [[0, 2, "#123456"], [1, 2, "#abcdef"]]},
            {"text": "e\u0301\n\n后行", "colors": [[0, 1, "#abcdef"]]},
            {"text": text, "colors": [[0, 2, "red"]]}, {"text": text, "bold": [[True, 2]]},
        ):
            with self.subTest(row=bad):
                response = self.submit(token, answer("edit", rows=[bad]))
                self.assertEqual(response["code"], "invalid_review_answer")
                if "超过" in bad["text"]:
                    self.assertIn("8", response["detail"])
                self.assertFalse(future.done())
                self.assertEqual(self.pending(), pending)
        row = {"text": "首行\n\n末行", "bold": [[0, 2]], "colors": [[4, 6, "#abcdef"]]}
        self.assertTrue(self.submit(token, answer("edit", rows=[row]))["ok"])
        result, _, _ = future.result(timeout=2)
        saved = get_main_track(result)["segments"][0]
        self.assertEqual(saved["text"], row["text"])
        self.assertEqual(valid_inline_bold(saved), ((0, 2),))
        self.assertEqual(valid_inline_color(saved), ((4, 6, "#ABCDEF"),))
        wait.assert_called_once()

    def test_edited_split_uses_only_this_groups_host_rows_and_once(self):
        items = [dict(text=t, start=i * 500, end=i * 500 + 250)
                 for i, t in enumerate(("今天", "下雨，", "所以", "回家"))]
        items[1]["end"] = 550
        project = make_project([dict(id="a", text="今天下雨，所以回家", start=0, end=1750, items=items)])
        gate = ReviewGate(lambda v: self.api._ai_review.wait(v, cancel=Event()), Event(),
                          "combo", combo_resegment=True)
        future = self.workers.submit(review_candidate, project, deepcopy(project), operation="combo",
                                     max_chars=5, allow_boundaries=True, review=gate)
        pending = self.pending()
        token = pending["reviewId"]
        group = pending["view"]["groups"][0]
        option = next(o for o in group["alternatives"] if o["type"] == "split" and o["rows"][0]["end"] == 550)
        rows = [{"text": "今天下雪，", "bold": [[3, 4]]}, {"text": "所以回家", "colors": [[2, 4, "#abcdef"]]}]
        valid = answer("edit", alternativeId=option["id"], rows=rows)
        for bad in (
            answer(), answer("edit", rows=rows), answer("edit", alternativeId="other", rows=rows),
            answer("edit", alternativeId=option["id"], rows=rows[:1]),
            answer("edit", alternativeId=option["id"], rows=rows, index=0),
            {"action": "apply", "decisions": valid["decisions"] * 2},
            *(answer("edit", alternativeId=option["id"], rows=[{**rows[0], **extra}, rows[1]]) for extra in (
                {"end": 500}, {"text": "今天下大雪，"}, {"text": "今天\n下雪，"}, {"bold": [[0, 6]]},
            )),
        ):
            self.assertFalse(self.submit(token, bad)["ok"])
            self.assertFalse(future.done())
        for operation in ("proofread", "translate_en", "ai_cleanup"):
            self.assertFalse(_valid_answer({**pending["view"], "operation": operation}, valid))
        group["locked"] = True
        self.assertFalse(_valid_answer(pending["view"], valid))
        self.assertTrue(self.submit(token, valid)["ok"])
        result, _, _ = future.result(timeout=2)
        first, second = get_main_track(result)["segments"]
        self.assertEqual((first["text"], first["end"], second["start"]), ("今天下雪，", 550, 1000))
        self.assertEqual(valid_inline_bold(first), ((3, 4),))
        self.assertEqual(valid_inline_color(second), ((2, 4, "#ABCDEF"),))
        self.assertFalse(self.submit(token, valid)["ok"])

    def test_cancellation_and_window_loss_do_not_accept(self):
        for mode in ("cancel", "stop", "timeout", "close"):
            cancel = Event()
            future = self.workers.submit(self.api._ai_review.wait, view(), cancel=cancel)
            token = self.pending()["reviewId"]
            if mode == "cancel":
                self.assertTrue(self.submit(token, {"action": "cancel"})["ok"])
            elif mode == "stop":
                cancel.set()
            elif mode == "timeout":
                with patch("maw.launcher_review._POLL_TIMEOUT", 0):
                    self.assertFalse(self.submit(token, answer())["ok"])
            else:
                self.api._ai_review.close()
            self.assertEqual(future.result(timeout=2), {"action": "cancel"})
            self.assertTrue(cancel.is_set())
            self.assertFalse(self.submit(token, answer())["ok"])

    def test_only_host_alternatives_can_be_selected(self):
        data = view("combo")
        rows = [{"text": "原", "start": 0, "end": 200, "bold": [], "colors": []},
                {"text": "文", "start": 300, "end": 500, "bold": [], "colors": []}]
        group = data["groups"][0]
        group["suggested"][0]["text"] = "原文"
        group.update(start=0, end=500, alternatives=[
            {"id": "s1", "type": "split", "rows": rows, "reason": "词间停顿 100 毫秒"},
        ])
        with self.assertRaises(ValueError):
            ReviewGate(lambda _: answer(), Event(), "combo")(data)
        gate = ReviewGate(lambda v: self.api._ai_review.wait(v, cancel=Event()), Event(), "combo", combo_resegment=True)
        future = self.workers.submit(gate, data)
        pending = self.pending()
        self.assertEqual(pending["view"]["groups"][0]["alternatives"], group["alternatives"])
        token = pending["reviewId"]
        for extra in ({"rows": rows}, {"start": 0}, {"index": 0}, {"alternativeId": "unknown"}):
            invalid = answer("alternative", **{"alternativeId": "s1", **extra})
            self.assertFalse(self.submit(token, invalid)["ok"])
            self.assertFalse(future.done())
        selected = answer("alternative", alternativeId="s1")
        self.assertTrue(self.submit(token, selected)["ok"])
        self.assertEqual(future.result(timeout=2), selected)
        self.assertFalse(self.submit(token, selected)["ok"])
        self.assertTrue(_valid_answer(_public_view({**data, "operation": "resegment"}), selected))
        for op in ("proofread", "translate_en", "custom"):
            with self.assertRaises(ValueError):
                _public_view({**data, "operation": op})
        group["locked"] = True
        with self.assertRaises(ValueError):
            _public_view(data)
        group["locked"] = False
        rows[0]["path"] = "private"
        with self.assertRaises(ValueError):
            _public_view(data)

    def test_untrusted_client_rejected_before_settings_or_paid_work(self):
        self.api._trusted_launcher_source = None
        self.assertEqual(self.api.run_llm_postprocess({"manualReview": True})["code"], "review_unavailable")
        self.assertEqual(self.api.run_llm_postprocess({"manualReview": "true"})["code"], "invalid_review")
        self.assertEqual(self.api.run_ai_cleanup({"manualReview": True})["code"], "review_unavailable")
        self.assertEqual(self.api.run_ai_cleanup({"manualReview": "false"})["code"], "invalid_review")

    def test_local_draft_is_opt_in_bound_to_view_and_discarded_after_confirmation(self):
        with (tempfile.TemporaryDirectory() as directory,
              patch("maw.gui_web.default_app_data_root", return_value=Path(directory))):
            def begin(data):
                future = self.workers.submit(self.api._ai_review.wait, data, cancel=Event())
                return self.pending()["reviewId"], future

            token, task = begin(view())
            def draft(action="load", **extra):
                return self.api.review_draft({"action": action, "reviewId": token, **extra})

            self.assertIsNone(draft()["state"])
            self.assertFalse(list(Path(directory).iterdir()))
            state = {"focus": "g1", "changes": [{"id": "g1", "choice": "keep"}]}
            self.assertFalse(draft("save", state=state, path="private")["ok"])
            self.assertFalse(draft("save", state={**state, "focus": "missing"})["ok"])
            self.assertFalse(draft("save", state={**state, "changes": state["changes"] * 2})["ok"])
            self.api._trusted_launcher_source = lambda: False
            self.assertFalse(draft("save", state=state)["ok"])
            self.api._trusted_launcher_source = lambda: True
            self.assertTrue(draft("save", state=state)["ok"])
            self.submit(token, {"action": "cancel"})
            task.result(timeout=2)
            self.assertFalse(draft()["ok"])
            changed = view()
            changed["groups"][0]["suggested"][0]["text"] = "不同"
            token, task = begin(changed)
            self.assertIsNone(draft()["state"])
            self.submit(token, {"action": "cancel"})
            task.result(timeout=2)
            token, task = begin(view())
            self.assertEqual(draft()["state"], state)
            self.assertTrue(draft("delete")["ok"])
            self.assertIsNone(draft()["state"])
            self.assertTrue(draft("save", state=state)["ok"])
            self.submit(token, answer())
            task.result(timeout=2)
            self.assertFalse(list(Path(directory).rglob("*.json")))

    def test_local_draft_matches_option_content_but_uses_the_current_session_token(self):
        data = view("resegment")
        group = data["groups"][0]
        group["suggested"][0]["text"] = "原文"
        rows = [{"text": "原", "start": 0, "end": 200}, {"text": "文", "start": 300, "end": 500}]
        group.update(start=0, end=500, alternatives=[{"id": "first", "type": "split", "rows": rows, "reason": "停顿"}])
        with (tempfile.TemporaryDirectory() as directory,
              patch("maw.gui_web.default_app_data_root", return_value=Path(directory))):
            for option in ("first", "second", "changed"):
                group["alternatives"][0]["id"] = option
                if option == "changed":
                    rows[0]["end"] = 250
                job = self.workers.submit(self.api._ai_review.wait, data, cancel=Event())
                token = self.pending()["reviewId"]
                state = {"focus": "g1", "changes": [dict(id="g1", choice="alternative", alternativeId=option)]}
                if option == "first":
                    self.assertTrue(self.api.review_draft({"action": "save", "reviewId": token, "state": state})["ok"])
                loaded = self.api.review_draft({"action": "load", "reviewId": token})
                self.assertEqual(loaded["state"], None if option == "changed" else state)
                self.submit(token, {"action": "cancel"})
                job.result(timeout=2)

    def test_review_draft_preserves_recoverable_protocol_failure(self):
        from maw.review_drafts import ReviewDraft
        from maw.postprocess_llm import LlmClientError

        with tempfile.TemporaryDirectory() as directory:
            draft = ReviewDraft(Path(directory), ["proofread"])

            def invalid_reply():
                raise LlmClientError("invalid JSON", category="protocol")

            with self.assertRaises(LlmClientError):
                draft.complete("proofread", [], invalid_reply)
            draft.replay = True
            with self.assertRaises(LlmClientError) as replay:
                draft.complete("proofread", [], lambda: self.fail("must replay"))
            self.assertEqual(replay.exception.category, "protocol")

    def test_concurrent_draft_cannot_overwrite_or_delete_newer_edits(self):
        from maw.review_drafts import ReviewDraft

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            first, other = (ReviewDraft(root, ["same-input"]) for _ in range(2))
            data = _public_view(view())
            for session in (first, other):
                self.assertFalse(session.load())
                session.attach(data)
            save = {"action": "save", "reviewId": "only-in-memory",
                    "state": {"focus": "g1", "changes": [{"id": "g1", "choice": "keep"}]}}
            first.update(data, save)
            with self.assertRaises(ValueError):
                other.update(data, save)
            self.assertTrue(other.load())
            first.update(data, {**save, "state": {"focus": "g1", "changes": []}})
            with self.assertRaises(ValueError):
                other.discard()
            current = ReviewDraft(root, ["same-input"])
            self.assertTrue(current.load())
            current.attach(data)
            self.assertEqual(current.update(data, {"action": "load", "reviewId": "new"})["state"]["changes"], [])
            self.assertNotIn("only-in-memory", current.path.read_text(encoding="utf-8"))

    def test_review_terms_use_only_the_trusted_local_store_and_explicit_actions(self):
        pair = {"source": "阿莫", "target": "阿墨"}
        updated = {**pair, "target": "阿默"}
        with (tempfile.TemporaryDirectory() as root,
              patch("maw.gui_web.default_app_data_root", return_value=Path(root)),
              patch("maw.gui_web.llm_complete") as transport):
            future = self.workers.submit(self.api._ai_review.wait, view(), cancel=Event())
            pending = self.pending()
            self.assertEqual(self.api.list_review_terms({}), {"ok": True, "terms": []})
            self.assertEqual(self.api.save_review_term(pair), {"ok": True, "terms": [pair]})
            self.assertFalse(self.api.save_review_term(updated)["ok"])
            self.assertFalse(self.api.save_review_term({**updated, "overwrite": True})["ok"])
            change = {**updated, "overwrite": True, "previous": pair["target"]}
            self.assertEqual(self.api.save_review_term(change), {"ok": True, "terms": [updated]})
            self.assertFalse(self.api.save_review_term(change)["ok"])
            self.assertFalse(self.api.delete_review_term({**pair, "confirmed": True})["ok"])
            self.assertFalse(self.api.delete_review_term(updated)["ok"])
            self.assertFalse(self.api.list_review_terms({**updated, "method": "delete_review_term"})["ok"])
            self.assertEqual(self.pending(), pending)
            self.assertFalse(future.done())
            self.assertTrue(self.submit(pending["reviewId"], answer("keep"))["ok"])
            self.assertEqual(future.result(timeout=2), answer("keep"))
            self.assertEqual(self.api.list_review_terms({}), {"ok": True, "terms": [updated]})
            self.assertEqual(self.api.delete_review_term({**updated, "confirmed": True}), {"ok": True, "terms": []})
            transport.assert_not_called()

    def test_review_terms_deny_untrusted_or_closed_window_before_access(self):
        pair = {"source": "ORCA", "target": "Orca"}
        with (patch("maw.gui_web.default_app_data_root") as root,
              patch("maw.review_terms.review_terms") as store):
            for source, closed in ((None, False), (lambda: False, False),
                                   (Mock(side_effect=RuntimeError("private")), False), (lambda: True, True)):
                if closed:
                    self.api._ai_review.close()
                self.api._trusted_launcher_source = source
                self.assertFalse(self.api.list_review_terms({})["ok"])
                self.assertFalse(self.api.save_review_term(pair)["ok"])
                self.assertFalse(self.api.delete_review_term({**pair, "confirmed": True})["ok"])
            root.assert_not_called()
            store.assert_not_called()

    def test_review_terms_failure_does_not_echo_private_data(self):
        with (tempfile.TemporaryDirectory() as root,
              patch("maw.gui_web.default_app_data_root", return_value=Path(root)),
              patch("maw.review_terms.review_terms", side_effect=RuntimeError("private")) as store):
            payload = {"source": "private", "target": "example"}
            result = self.api.save_review_term(payload)
            store.assert_called_once_with(Path(root), "save_review_term", payload)
            self.assertFalse(result["ok"])
            self.assertNotIn("private", str(result))
            self.assertNotIn(root, str(result))

    def test_cleanup_requires_exact_cut_confirmation_and_never_allows_edit(self):
        candidate = view("ai_cleanup")
        group = candidate["groups"][0]
        group.update(changed=True, kinds=["cut", "filler"], suggested=[])
        candidate["groups"].append({**group, "id": "g2", "locked": True, "changed": False, "kinds": ["review"]})
        future = self.workers.submit(self.api._ai_review.wait, candidate, cancel=Event())
        token = self.pending()["reviewId"]
        accepted = {**answer(), "confirmCuts": True}
        for bad in (answer(), {**answer(), "confirmCuts": 1}, {**answer("keep"), "confirmCuts": True},
                    answer("edit", rows=[{"text": "改"}]), {**answer("accept", start=0), "confirmCuts": True},
                    {**accepted, "decisions": [{"id": "g2", "choice": "accept"}]}):
            self.assertFalse(self.submit(token, bad)["ok"])
            self.assertFalse(future.done())
        self.assertTrue(self.submit(token, accepted)["ok"])
        self.assertEqual(future.result(timeout=2), accepted)
        self.assertTrue(_valid_answer(candidate, {"action": "markers"}))
        self.assertTrue(_valid_answer(candidate, {"action": "apply", "decisions": []}))
        self.assertTrue(_valid_answer(candidate, answer("keep")))
        group["changed"] = False
        self.assertFalse(_valid_answer(candidate, accepted))
        group.update(changed=True, kinds=["review"])
        self.assertFalse(_valid_answer(candidate, accepted))

    def test_toolbox_cleanup_manual_and_model_review_are_independent(self):
        self.api.paths = Mock(env_path=Path("unused"))
        self.api._emit_postprocess_status = Mock()
        values = {"apiKey": "", "model": "offline", "baseUrl": "http://127.0.0.1:1234"}
        payload = {"providerId": "custom", "manualReview": True, "reviewEnabled": False}

        def cleanup(request, *, begin_commit, **_):
            if request.review is not None:
                request.review(view("ai_cleanup"))
            self.assertTrue(begin_commit())
            return pipeline.SubtitleArtifact(None, None, None, None)

        with (patch("maw.gui_web._postprocess_values", return_value=values),
              patch("maw.gui_web.llm_complete") as transport,
              patch("maw.gui_web.process_ai_cleanup", side_effect=cleanup) as engine):
            future = self.workers.submit(self.api.run_ai_cleanup, payload)
            token = self.pending()["reviewId"]
            request = engine.call_args.args[0]
            self.assertFalse(request.review_enabled)
            self.assertIsInstance(request.review, ReviewGate)
            self.assertTrue(self.submit(token, {"action": "markers"})["ok"])
            self.assertTrue(future.result(timeout=2)["ok"])
            self.assertTrue(self.api.run_ai_cleanup({**payload, "manualReview": False, "reviewEnabled": True})["ok"])
            request = engine.call_args.args[0]
            self.assertTrue(request.review_enabled)
            self.assertIsNone(request.review)
            transport.return_value.assert_not_called()

    def test_no_commit_before_decision(self):
        gate = ReviewGate(lambda _: answer(), Event(), "custom")
        with self.assertRaises(ValueError):
            gate.begin_commit()
        self.assertEqual(gate(view("custom")), answer())
        self.assertTrue(gate.begin_commit())
        with self.assertRaises(ValueError):
            gate(view("custom"))


class PipelineReviewTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        project, srt = self.pair("sample")
        self.plan = {"enabled": True, "manualReview": True, "steps": [
            {"id": name, "enabled": True} for name in ("proofread", "ocr", "translate", "burn")
        ]}
        self.kwargs = dict(media_path=self.root / "sample.mp4", project_path=project,
                           srt_path=srt, env_path=self.root / "unused",
                           ffmpeg_path=None, cancel_event=Event(), ui_language="zh")

    def pair(self, stem):
        project, srt = self.root / (stem + ".mosp"), self.root / (stem + ".srt")
        project.write_text(json.dumps(make_project([{"start": 0, "end": 500, "text": stem}])), encoding="utf-8")
        srt.write_text(f"1\n00:00:00,000 --> 00:00:00,500\n{stem}\n", encoding="utf-8")
        return project, srt

    def test_default_and_old_plan_hash(self):
        plan = pipeline.normalize_plan({})
        self.assertIs(plan["manualReview"], False)
        self.assertIs(plan["reviewBold"], False)
        self.assertEqual(json.dumps(plan, sort_keys=True), json.dumps(pipeline.normalize_plan(plan), sort_keys=True))
        self.assertEqual(plan_digest({}), plan_digest(plan))
        self.assertEqual(resume_plan(plan, plan_digest(plan)), plan)
        with self.assertRaises(TaskUnavailable):
            resume_plan(plan, plan_digest({**plan, "manualReview": True}))
        with self.assertRaises(ValueError):
            pipeline.normalize_plan({"manualReview": "false"})

    def test_resume_actual_pre_limit_task_formats(self):
        # Historical hashes from normalize_plan at e7078eb77 and 3ab2ad4de,
        # not a projection reconstructed by the code under test.
        translate = {"enabled": True, "steps": [{"id": "translate", "enabled": True}]}
        for digest in ("6a0efac1e220946b747d2391d5aa305d8b2781484a9b485d1fd3bef14cb6f524",
                       "5cc4fb2b3351ad07fa2d7298bc004297974bde70e9d4ceb3d6e23db73615f4cf"):
            self.assertEqual(pipeline.enabled_steps(resume_plan(translate, digest))[0]["id"], "translate")
            for change in ({"manualReview": True}, {"reviewBold": True}, {"enabled": False}):
                with self.assertRaises(TaskUnavailable):
                    resume_plan({**translate, **change}, digest)

        step = {"id": "resegment", "enabled": True}
        plan = {"enabled": True, "steps": [step]}
        digest = "ead38c5cbdd7ed4a3a676b3d26b68f6eee100854c5d65557b80959231f96078b"
        self.assertEqual(pipeline.enabled_steps(resume_plan(plan, digest))[0]["limitMode"], "unlimited")
        digest = "5d836d278e3e5a3de3f94502d85f9e2af7e60667ac36b96c80817010d2debf55"
        plan["manualReview"] = True
        step["maxChars"] = 15
        old = resume_plan(plan, digest)
        self.assertTrue(old["manualReview"])
        self.assertEqual(pipeline.enabled_steps(old)[0]["limitMode"], "custom")
        step["maxChars"] = 16
        with self.assertRaises(TaskUnavailable):
            resume_plan(plan, digest)

    def test_no_callback_refused_before_preflight(self):
        with patch.object(pipeline, "validate_plan") as validate, self.assertRaisesRegex(ValueError, "核验"):
            pipeline.run_postprocess_pipeline(self.plan, **self.kwargs)
        validate.assert_not_called()

    def test_combination_compatibility_and_legacy_resume(self):
        plan = {"enabled": True, "manualReview": True, "steps": [
            {"id": "proofread", "enabled": True}, {"id": "resegment", "enabled": True},
        ]}
        def ids(raw, manifest=None):
            return [step["id"] for step in pipeline._execution_steps(pipeline.normalize_plan(raw), manifest)]

        self.assertEqual(ids(plan), ["combo"])
        self.assertEqual(ids(plan, {"steps": plan["steps"]}), ["proofread", "resegment"])
        self.assertEqual(ids({**plan, "manualReview": False, "reviewBold": True}), ["proofread", "resegment"])
        for step in plan["steps"]:
            single = {**plan, "steps": [step], "reviewBold": True}
            self.assertEqual(ids(single), ["combo"])
        for extra in ({"providerId": "other"}, {"customPrompt": "keep names"}, {"taskPrompt": "specific task"}):
            different = deepcopy(plan)
            different["steps"][0].update(extra)
            self.assertEqual(ids(different), ["proofread", "resegment"])
            with patch.object(pipeline, "_llm_provider_error") as provider:
                _, errors = pipeline.validate_plan({**different, "reviewBold": True}, env_path=Path("unused"),
                                                   media_path=Path("clip.mp4"))
            provider.assert_not_called()
            self.assertEqual(errors[0]["field"], "autoReviewBold")

    def test_compiled_combo_keeps_resegment_limits(self):
        for bold in (False, True):
            limits = {"limitMode": "inherit", "maxChars": 0, "asrMaxWords": 6, "asrMaxLen": 15}
            plan = pipeline.normalize_plan({"manualReview": True, "reviewBold": bold, "steps": [
                {"id": "proofread", "enabled": not bold},
                {"id": "resegment", "enabled": True, **limits},
            ]})
            combo, = pipeline._execution_steps(plan)
            self.assertEqual(combo["id"], "combo")
            self.assertEqual({k: combo[k] for k in limits}, limits)

    def test_combo_review_before_translation_and_old_automatic_sequence(self):
        plan = {"enabled": True, "manualReview": True, "reviewBold": True, "steps": [
            {"id": "proofread", "enabled": True, "generateComparison": True},
            {"id": "resegment", "enabled": True, "maxChars": 18},
            {"id": "translate", "enabled": True, "target": "en"},
        ]}
        events, manifests, calls = [], [], []
        options = {"proofread": True, "resegment": True, "bold": True}
        settings = {"deepseek": {"model": "offline", "apiKey": "", "baseUrl": ""}}

        def engine(request, *args, **kwargs):
            op = request.operation
            calls.append(op)
            if op == "combo":
                self.assertEqual(args[0], Options(**options))
                self.assertEqual(request.trigger, "pipeline")
                self.assertIsNone(request.srt_path)
                self.assertEqual(request.max_chars, 18)
                self.assertTrue(request.generate_comparison)
            if request.review:
                if op == "translate_en":
                    self.assertEqual(request.project_path, self.root / "combo.mosp")
                self.assertEqual(request.review(view(op)), answer())
                self.assertTrue(kwargs["begin_commit"]())
            paths = self.pair(op)
            receipt = None
            if request.review:
                original = [{"id": "one", "text": "原句"}, {"id": "two", "text": "不改"}]
                task = LauncherTask(original, trigger="pipeline", translation=op == "translate_en")
                action = "translate" if op == "translate_en" else "replace_text"
                task.authorize_reviewed(((action, ""), ("", "unchanged")),
                                        [{"id": "one", "text": "手改正文"}, original[1]])
                receipt = task.committed()
                receipt["reviewId"] = "memory-only"
                receipt["results"][0]["context"] = "手改正文"
                receipt["answer"] = answer()
            return pipeline.SubtitleArtifact(request.project_path, request.srt_path, *paths, ai_receipt=receipt)

        def review(candidate):
            calls.append("approve:" + candidate["operation"])
            return answer()

        with (
            patch.object(pipeline, "_llm_provider_error", return_value=None),
            patch.object(pipeline, "_create_run_directory", return_value=self.root),
            patch.object(pipeline, "_ensure_initial_pipeline_artifacts", return_value=(Path("a"), Path("b"))),
            patch.object(pipeline, "_write_manifest", side_effect=lambda _, m: manifests.append(deepcopy(m))),
            patch.object(pipeline, "_write_failure_manifest"),
            patch.object(pipeline, "_number_pipeline_artifact", side_effect=lambda a, **k: (a, k["index"] + 1)),
            patch.object(pipeline, "_attach_translation_track", side_effect=lambda **k: k["translated_artifact"]),
            patch.object(pipeline, "_publish_final", return_value=(Path("out.mosp"), Path("out.srt"), None)),
            patch("maw.postprocess_combo.run_file", side_effect=engine) as combo,
            patch.object(pipeline, "run_llm_postprocess", side_effect=engine),
        ):
            result = pipeline.run_postprocess_pipeline(plan, **self.kwargs, review=review, on_event=events.append,
                                                       llm_settings=settings)
            self.assertEqual(calls, ["combo", "approve:combo", "translate_en", "approve:translate_en"])
            self.assertEqual(result.completed_steps, ("combo", "translate"))
            self.assertEqual(manifests[-1]["steps"][0]["comboOptions"], options)
            self.assertNotIn("memory-only", str((events, manifests)))
            self.assertNotIn("手改正文", str((events, manifests)))
            self.assertNotIn("aiReceipt", str(manifests))
            receipts = [e["aiReceipt"] for e in events if e["stage"] == "step_done"]
            self.assertEqual([r["policy"] for r in receipts], ["partial", "atomic"])
            for receipt in receipts:
                self.assertEqual((receipt["total"], receipt["appliedCount"], receipt["skippedCount"]), (2, 1, 1))
                self.assertEqual([item["status"] for item in receipt["results"]], ["applied", "skipped"])
                self.assertEqual(receipt["trigger"], "pipeline")
                self.assertNotIn("answer", receipt)
                self.assertNotIn("reviewId", receipt)
                self.assertNotIn(receipt["batchId"], str(manifests))
            api = Mock()
            delivered = {"type": "postprocess_pipeline", **next(e for e in events if e["stage"] == "step_done")}
            LauncherApi._emit(api, delivered)
            self.assertNotIn("aiReceipt", api._log_sink.append.call_args.args[0])
            self.assertEqual(api.pump.enqueue.call_args.args[0]["aiReceipt"], receipts[0])
            self.assertEqual([(e["step"], e["total"]) for e in events if e["stage"] == "step_start"],
                             [("combo", 2), ("translate", 2)])
            self.assertEqual([e["comboOptions"] for e in events if e.get("stage") in ("step_start", "step_done")
                              and e["step"] == "combo"], [options, options])
            saved = deepcopy(manifests[-1])
            saved["steps"][1]["status"] = "pending"
            calls.clear()
            with patch.object(pipeline, "_load_manifest", return_value=saved):
                pipeline.run_postprocess_pipeline(plan, **self.kwargs, review=review, llm_settings=settings,
                                                  resume_directory=self.root, resume_from=1,
                                                  resume_project_path=self.root / "combo.mosp",
                                                  resume_srt_path=self.root / "combo.srt")
            self.assertEqual(calls, ["translate_en", "approve:translate_en"])
            calls.clear()
            pipeline.run_postprocess_pipeline({**plan, "manualReview": False}, **self.kwargs, llm_settings=settings,
                                              review=review)
            self.assertEqual(calls, ["proofread", "resegment", "translate_en"])
            combo.assert_called_once()

    def test_managed_resume_does_not_repeat_approved_or_uncertain_combo(self):
        plan = {"enabled": True, "manualReview": True, "reviewBold": True, "steps": [
            {"id": name, "enabled": True} for name in ("proofread", "resegment", "translate")
        ]}
        output = Mock(work=Path("work").resolve())
        project, srt = Path("source.mosp"), Path("source.srt")
        row = {"id": "combo", "status": "done", "comboOptions": {"proofread": True, "resegment": True, "bold": True},
               "projectPath": "combo.mosp", "srtPath": "combo.srt", "projectSha256": "hash", "srtSha256": "hash"}
        manifest = {"sourceProjectPath": str(project), "sourceSrtPath": str(srt),
                    "steps": [row, {"id": "translate", "status": "pending"}]}
        with (
            patch.object(Path, "exists", return_value=True), patch.object(Path, "is_file", return_value=True),
            patch.object(Path, "resolve", lambda path, **_: path),
            patch.object(pipeline, "_load_manifest", return_value=manifest),
            patch.object(pipeline, "file_digest", return_value="hash"),
        ):
            saved = pipeline.managed_resume_inputs(output, plan, project, srt)
            self.assertEqual(saved["resume_from"], 1)
            self.assertEqual(saved["resume_project_path"], Path("combo.mosp"))
            row["status"] = "running"
            with self.assertRaisesRegex(ValueError, "paid step"):
                pipeline.managed_resume_inputs(output, plan, project, srt)

    def test_input_edits_during_and_between_reviews_stop_before_next_write(self):
        plan = {"enabled": True, "manualReview": True, "steps": [
            {"id": name, "enabled": True} for name in ("proofread", "resegment", "translate")
        ]}
        settings = {"deepseek": {"model": "offline", "apiKey": "", "baseUrl": ""}}
        for phase, filename, expected_calls, expected_writes in (
            ("combo", "sample.srt", ["combo"], []),
            ("between", "sample.mosp", ["combo"], ["combo"]),
            ("translate_zh", "sample.mosp", ["combo", "translate_zh"], ["combo"]),
            ("translate_zh", "combo.srt", ["combo", "translate_zh"], ["combo"]),
            ("publish", "sample.srt", ["combo", "translate_zh"], ["combo", "translate_zh"]),
            ("publish", "combo.mosp", ["combo", "translate_zh"], ["combo", "translate_zh"]),
        ):
            self.pair("sample")
            edited = self.root / filename
            calls, writes = [], []

            def review(candidate):
                if candidate["operation"] == phase:
                    edited.write_bytes(b"manual edit")
                return answer()

            def on_event(event):
                if event["stage"] == "step_done" and (phase, event["step"]) in {
                    ("between", "combo"), ("publish", "translate"),
                }:
                    edited.write_bytes(b"manual edit")

            def process(request, *_, begin_commit, **kwargs):
                calls.append(request.operation)
                request.review(view(request.operation))
                self.assertTrue(begin_commit())
                writes.append(request.operation)
                return pipeline.SubtitleArtifact(request.project_path, request.srt_path, *self.pair(request.operation))

            with (
                self.subTest(phase=phase, filename=filename),
                patch.object(pipeline, "_llm_provider_error", return_value=None),
                patch.object(pipeline, "_create_run_directory", return_value=self.root),
                patch.object(pipeline, "_ensure_initial_pipeline_artifacts", return_value=self.pair("initial")),
                patch.object(pipeline, "_number_pipeline_artifact", side_effect=lambda a, **k: (a, k["index"] + 1)),
                patch.object(pipeline, "_attach_translation_track", side_effect=lambda **k: k["translated_artifact"]),
                patch.object(pipeline, "_publish_final") as publish,
                patch("maw.postprocess_combo.run_file", side_effect=process),
                patch.object(pipeline, "run_llm_postprocess", side_effect=process),
            ):
                with self.assertRaises((pipeline.PostprocessPipelineError, pipeline.SourceChangedError)):
                    pipeline.run_postprocess_pipeline(plan, **self.kwargs, review=review, on_event=on_event,
                                                      llm_settings=settings)
                self.assertEqual(calls, expected_calls)
                self.assertEqual(writes, expected_writes)
                publish.assert_not_called()
                self.assertEqual(edited.read_bytes(), b"manual edit")
                self.assertNotIn("manual edit", (self.root / "manifest.json").read_text(encoding="utf-8"))

    def test_legacy_cleanup_waits_and_cancellation_blocks_proofread(self):
        plan = {"enabled": True, "manualReview": True, "steps": [
            {"id": "match", "enabled": True, "aiCleanup": True, "aiCleanupNotes": "notes"},
            {"id": "proofread", "enabled": True},
        ]}
        settings = {"deepseek": {"model": "offline", "apiKey": "", "baseUrl": ""}}
        operations = []

        def cleanup(request, **kwargs):
            self.assertIsInstance(request.review, ReviewGate)
            self.assertFalse(request.review_enabled)
            self.assertEqual(request.notes, "notes")
            self.assertEqual(request.review(view("ai_cleanup")), {"action": "cancel"})
            self.assertFalse(kwargs["begin_commit"]())

        def cancel(candidate):
            operations.append(candidate["operation"])
            return {"action": "cancel"}

        with (
            patch.object(pipeline, "_llm_provider_error", return_value=None),
            patch.object(pipeline, "_create_run_directory", return_value=self.root),
            patch.object(pipeline, "_ensure_initial_pipeline_artifacts", return_value=self.pair("initial")),
            patch.object(pipeline, "llm_complete"),
            patch.object(pipeline, "run_ai_cleanup", side_effect=cleanup) as engine,
            patch.object(pipeline, "run_llm_postprocess") as proofread,
            patch.object(pipeline, "_publish_final") as publish,
            self.assertRaises(pipeline.PostprocessCancelled),
        ):
            pipeline.run_postprocess_pipeline(plan, **self.kwargs, review=cancel, llm_settings=settings)
        self.assertEqual(operations, ["ai_cleanup"])
        engine.assert_called_once()
        proofread.assert_not_called()
        publish.assert_not_called()

    def test_reviewed_translation_projection_keeps_markers_styles_and_skips_blank_secondary(self):
        source = make_project([{"start": i * 500, "end": (i + 1) * 500, "text": text}
                               for i, text in enumerate(("原文", "", "English"))])
        translated = deepcopy(source)
        cue = get_main_track(translated)["segments"][0]
        cue["text"] = "New"
        cue["inline_bold"] = make_inline_bold("New", [[0, 2]])
        translated["markers"] = append_markers(None, [{"start": 0, "end": 500, "name": "核验", "note": "新增",
                                                        "color": "#17a369"}])
        artifact = pipeline.SubtitleArtifact(None, None, Path("translated.mosp"), Path("translated.srt"),
                                             translation_project=translated)
        for project in (pipeline._attach_translation_track, pipeline._merge_bilingual_subtitles,
                        pipeline._embed_translated_subtitles):
            with (patch.object(pipeline, "_read_translation_source", return_value=source),
                  patch.object(pipeline, "write_artifacts", return_value=artifact) as write):
                project(source_project_path=Path("source.mosp"), source_srt_path=Path("source.srt"),
                        target="en", translated_artifact=artifact, reviewed=True, output_directory=Path("unused"))
            result = write.call_args.args[0]
            self.assertEqual(result["markers"]["items"][0]["note"], "新增")
            main = get_main_track(result)["segments"]
            self.assertEqual([s["text"] for s in main[1:]], ["", "English"])
            if project is pipeline._embed_translated_subtitles:
                edited = main[0]
            else:
                track = get_track(result, result["bilingual"]["active_track_id"])
                self.assertEqual(len(track["segments"]), 1)
                edited = track["segments"][0]
            self.assertEqual(edited["text"], "New")
            self.assertEqual(edited["inline_bold"], cue["inline_bold"])
            if project is pipeline._attach_translation_track:
                self.assertIn("1 条原有空字幕", " ".join(write.call_args.kwargs["warnings"]))

    def _speech_pair(self, bound):
        cues = []
        for i, text in enumerate(("我们嗯今天开始", "再来一遍", "", "123")):
            start = i * 2000
            cue = dict(id=f"line-{i}", text=text, start=start, end=start + 1800)
            if i < 2:
                cue["items"] = [dict(text=c, start=start + j * 113, end=start + j * 113 + 81)
                                for j, c in enumerate(text)]
            cues.append(cue)
        source = make_project(cues)
        if bound:
            source["tracks"].append({
                "id": "sub", "role": "secondary", "enabled": True, "name": "旧译文",
                "segments": [dict(id="old", start=2000, end=3800, text="Old take")],
            })
            source["bilingual"]["active_track_id"] = "sub"
            source["bindings"].append({
                "id": "link", "source": {"track_id": "main", "segment_id": "line-1"},
                "target": {"track_id": "sub", "segment_id": "old"}, "start_offset_ms": 0, "end_offset_ms": 0,
            })
        self.kwargs["project_path"].write_text(json.dumps(source), encoding="utf-8")
        self.kwargs["srt_path"].write_text(render_srt(source), encoding="utf-8")
        return source

    def _speech_translation(self, review, model, events, **output):
        plan = {"enabled": True, "manualReview": True, "steps": [
            {"id": "cleanup", "enabled": True}, {"id": "translate", "target": "en", "enabled": True, **output},
        ]}
        cleanup = Mock(return_value={"timeline": "[c001] 我们~~嗯~~今天开始\n[c002] ~~再来一遍~~"})
        with (patch.object(pipeline, "_llm_provider_error", return_value=None),
              patch.object(pipeline, "llm_complete", return_value=cleanup),
              patch.object(pipeline, "complete_subtitle_groups", model)):
            result = pipeline.run_postprocess_pipeline(
                plan, **self.kwargs, review=review, on_event=events.append,
                llm_settings={"deepseek": {"model": "offline", "apiKey": "", "baseUrl": ""}},
            )
        cleanup.assert_called_once()
        return result

    def _published_review_packet(self, events, output):
        done, = [e for e in events if e["stage"] == "done"]
        report, = map(Path, done["comparisonPaths"])
        self.assertEqual(list(self.root.glob("*.html")), [report])
        html = report.read_text(encoding="utf-8")
        embedded = html.split('<script id="comparison-data" type="application/json">', 1)[1].split("</script>", 1)[0]
        packet = json.loads(json.loads(embedded)["translationReview"]["snapshot"])
        self.assertTrue(packet["reviewed"])
        self.assertEqual(packet["result"]["tracks"], output["tracks"])
        self.assertEqual(packet["result"]["bindings"], output["bindings"])
        return packet

    def test_reviewed_cleanup_then_translation_publication_and_receipt(self):
        for bound, mode in ((False, {}), (True, {}), (True, {"mergeBilingual": True}),
                            (True, {"embedTranslations": True, "generateComparison": True})):
            with self.subTest(bound=bound, mode=mode):
                source = self._speech_pair(bound)
                events, views = [], []
                model = Mock(return_value={"groups": [{"source_ids": ["c0001"], "text": "We begin today"}]})

                def review(candidate):
                    views.append(candidate)
                    decisions = [{"id": g["id"], "choice": "accept"} for g in candidate["groups"]]
                    if candidate["operation"] == "ai_cleanup":
                        return {"action": "apply", "decisions": decisions[:2], "confirmCuts": True}
                    decisions[0].update(choice="edit", rows=[{"text": "We start today", "bold": [[3, 8]]}])
                    return {"action": "apply", "decisions": decisions}

                result = self._speech_translation(review, model, events, **mode)
                self.assertEqual([v["operation"] for v in views], ["ai_cleanup", "translate_en"])
                self.assertEqual([g["locked"] for g in views[1]["groups"]], [False, True, True, True])
                model.assert_called_once()
                self.assertEqual([row["text"] for row in model.call_args.args[2]], ["我们今天开始"])
                self.assertNotIn("再来一遍", str(model.call_args))
                self.assertNotIn("Old take", str(model.call_args))
                output = read_project(result.project_path)
                main = get_main_track(output)["segments"]
                self.assertTrue(main[1]["disabled"])
                self.assertEqual([s["text"] for s in main[1:]], ["再来一遍", "", "123"])
                self.assertTrue(output["markers"]["items"])
                self.assertIn("ai_cleanup", output["gap_remove"]["provenance"]["sources"])
                receipt, = [e["aiReceipt"] for e in events if e["stage"] == "step_done" and e["step"] == "translate"]
                self.assertEqual(receipt["appliedCount"], 1)
                self.assertEqual(receipt["results"][1]["reason"], "not_processed")
                count = 0 if mode.get("embedTranslations") else 1 + int(bound)
                self.assertEqual(receipt["output"]["secondaryAfter"], count)
                if count:
                    secondary = get_track(output, output["bilingual"]["active_track_id"])["segments"]
                    self.assertEqual(len(secondary), count)
                    edited = secondary[0]
                    if bound:
                        self.assertIn(source["bindings"][0], output["bindings"])
                        self.assertEqual(secondary[1], {**source["tracks"][1]["segments"][0], "disabled": True})
                else:
                    self.assertFalse(output["bindings"])
                    packet = self._published_review_packet(events, output)
                    self.assertEqual(packet["mode"], "backfill")
                    self.assertEqual(packet["entries"][0]["source"], "我们今天开始")
                    self.assertEqual(packet["entries"][0]["translation"], "We start today")
                    self.assertFalse(packet["entries"][1]["editable"])
                    edited = main[0]
                self.assertEqual(edited["text"], "We start today")
                self.assertEqual(valid_inline_bold(edited), ((3, 8),))
                if not mode:
                    self.assertIn(f"副轨共 {count} 条字幕，主轨有 1 条停用字幕未翻译。", result.warnings)
                    self.assertNotIn("未重复添加", "".join(result.warnings))
                    self.assertIsNotNone(result.translated_srt_path)
                exported = result.srt_path.read_text(encoding="utf-8-sig")
                if result.translated_srt_path:
                    exported += result.translated_srt_path.read_text(encoding="utf-8-sig")
                self.assertIn("We start today", exported)
                self.assertIn("123", exported)
                for hidden in ("再来一遍", "Old take", "嗯"):
                    self.assertNotIn(hidden, exported)

    def test_manual_comparison_follows_majority_guard_without_a_second_call(self):
        plan = {"enabled": True, "manualReview": True, "steps": [
            {"id": "translate", "enabled": True, "target": "zh", "embedTranslations": True,
             "generateComparison": True},
        ]}
        events = []
        review = Mock(return_value=answer())
        response = {"groups": [{"source_ids": ["c0001"], "text": "样本"}]}
        with (patch.object(pipeline, "_llm_provider_error", return_value=None),
              patch.object(pipeline, "complete_subtitle_groups", return_value=response) as model):
            result = pipeline.run_postprocess_pipeline(
                plan, **self.kwargs, review=review, on_event=events.append,
                llm_settings={"deepseek": {"model": "offline", "apiKey": "", "baseUrl": ""}},
            )
        model.assert_called_once()
        review.assert_called_once()
        self.assertIn("已跳过回填", "".join(result.warnings))
        packet = self._published_review_packet(events, read_project(result.project_path))
        self.assertEqual(packet["mode"], "tracks")
        self.assertEqual(packet["entries"][0]["translation"], "样本")

    def test_cleanup_keep_allows_translation_but_approval_is_required_before_publication(self):
        self._speech_pair(False)
        model = Mock(return_value={"groups": [{"source_ids": ["c0001"], "text": "We start today"},
                                               {"source_ids": ["c0002"], "text": "Another take"}]})
        keep = {"action": "apply", "decisions": []}
        approve = {"action": "apply", "decisions": [{"id": f"g{i}", "choice": "accept"} for i in range(1, 5)]}
        result = self._speech_translation(Mock(side_effect=[keep, approve]), model, [])
        self.assertEqual([r["text"] for r in model.call_args.args[2]], ["我们嗯今天开始", "再来一遍"])
        self.assertIn("再来一遍", result.srt_path.read_text(encoding="utf-8-sig"))
        self.assertNotIn("停用字幕未翻译", "".join(result.warnings))
        with patch.object(pipeline, "_publish_final") as publish:
            model.reset_mock()
            with self.assertRaises(pipeline.PostprocessPipelineError):
                self._speech_translation(Mock(return_value=answer()), model, [])
            model.assert_not_called()
            with self.assertRaises(pipeline.PostprocessCancelled):
                self._speech_translation(Mock(side_effect=[keep, {"action": "cancel"}]), model, [])
            model.assert_called_once()
            publish.assert_not_called()

    def test_reviewed_pipeline_calls_each_engine_before_commit(self):
        reviewed = []

        def engine(request, *, begin_commit, **_):
            with self.assertRaises(ValueError):
                begin_commit()
            self.assertEqual(request.review(view(request.operation)), answer())
            self.assertTrue(begin_commit())
            return request.operation

        def review(candidate):
            reviewed.append(candidate["operation"])
            return answer()

        with patch.object(pipeline, "run_llm_postprocess", side_effect=engine):
            for step_id in ("proofread", "resegment", "translate"):
                cancel = Event()
                pipeline._run_step(
                    {"id": step_id, "target": "en"}, project_path=Path("source.mosp"),
                    srt_path=Path("source.srt"), media_path=Path("source.mp4"), env_path=Path("unused"),
                    output_directory=Path("unused"), cancel_event=cancel, ffmpeg_path=None,
                    ocr_runtime_root=None, on_event=None,
                    review=ReviewGate(review, cancel, "translate_en" if step_id == "translate" else step_id),
                    llm_settings={"deepseek": {"model": "offline", "apiKey": "", "baseUrl": ""}},
                )
        self.assertEqual(reviewed, ["proofread", "resegment", "translate_en"])

    def test_failed_or_cancelled_review_never_skips_to_ocr_or_publication(self):
        for error, expected in ((ValueError("invalid edit"), pipeline.PostprocessPipelineError),
                                (pipeline.PostprocessCancelled(), pipeline.PostprocessCancelled)):
            events = []
            with (
                patch.object(pipeline, "validate_plan", return_value=(pipeline.normalize_plan(self.plan), ())),
                patch.object(pipeline, "_create_run_directory", return_value=Path("unused")),
                patch.object(pipeline, "_ensure_initial_pipeline_artifacts", return_value=(Path("a"), Path("b"))),
                patch.object(pipeline, "_write_manifest"),
                patch.object(pipeline, "_write_failure_manifest"),
                patch.object(Path, "mkdir"),
                patch.object(pipeline, "_copy_atomic"),
                patch.object(pipeline, "_atomic_failure_report") as skip,
                patch.object(pipeline, "_publish_final") as publish,
                patch.object(pipeline, "_run_step", side_effect=error) as run,
                self.assertRaises(expected),
            ):
                pipeline.run_postprocess_pipeline(self.plan, **self.kwargs, on_event=events.append, review=lambda _: answer())
            run.assert_called_once()
            self.assertTrue(callable(run.call_args.kwargs["review"]))
            self.assertEqual([e["step"] for e in events if e["stage"] == "step_start"], ["proofread"])
            skip.assert_not_called()
            publish.assert_not_called()
