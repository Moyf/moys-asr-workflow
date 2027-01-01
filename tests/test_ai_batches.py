"""No real providers or user settings. Synchronize workers instead of timing them."""
from contextvars import ContextVar
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Event, get_ident
from types import SimpleNamespace
from unittest import TestCase, mock

from maw import ai_batches, editor_ai, postprocess, postprocess_llm
from maw.ai_batches import BatchPolicy, run_batches
from maw.postprocess_llm import LlmClientError
from maw.review_drafts import ReviewDraft


class BatchTests(TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)

    def test_ordered_replay_with_out_of_order_completion(self):
        journal = ReviewDraft(self.root, "sample")
        owner = get_ident()
        marker = ContextVar("marker")
        marker.set("shared")
        release = Event()
        published = []

        def worker(i):
            self.assertEqual(marker.get(), "shared")
            self.assertEqual(ai_batches.batch_number.get(), i + 1)
            if i == 0:
                self.assertTrue(release.wait(4))
            return journal.complete("test", [i], lambda: {"groups": [i]})

        def finished(i, result):
            self.assertEqual(get_ident(), owner)
            published.append(i)
            release.set()

        expected = [{"groups": [0]}, {"groups": [1]}]
        self.assertEqual(run_batches(range(2), worker, BatchPolicy(2), finished=finished), expected)
        self.assertEqual(published, [1, 0])
        journal.attach({"groups": []})
        journal.replay = True
        self.assertEqual([journal.complete("test", [i], self.fail) for i in range(2)], expected)

    def test_cancelled_header_wait_holds_provider_slot_until_worker_exits(self):
        policy = BatchPolicy(1, slots=self.root / "slots")
        cancelled, entered, release, closed = Event(), Event(), Event(), Event()

        def post(*args, **kwargs):
            entered.set()
            cancelled.set()
            release.wait(4)
            return mock.Mock()

        with mock.patch.object(postprocess_llm.requests, "Session") as session:
            session.return_value.post.side_effect = post
            session.return_value.close.side_effect = closed.set
            try:
                with self.assertRaises(LlmClientError) as error:
                    postprocess_llm._post_completion_request(
                        "https://example.test", batches=policy, headers={}, payload={},
                        streaming=True, is_cancelled=cancelled.is_set,
                    )
                self.assertEqual(error.exception.category, "cancelled")
                self.assertTrue(entered.is_set())
                checks = iter([False, True])
                with self.assertRaises(LlmClientError):
                    ai_batches.provider_slot(policy, lambda: next(checks)).close()
            finally:
                release.set()
            self.assertTrue(closed.wait(4))
            remaining = iter([False] * 20)
            ai_batches.provider_slot(policy, lambda: next(remaining, True)).close()

    def test_cancel_stops_queued_work(self):
        stop = Event()
        entered = []
        gate = Barrier(2)

        def worker(i):
            entered.append(i)
            gate.wait(timeout=4)
            stop.set()

        with self.assertRaises(LlmClientError):
            run_batches(range(5), worker, BatchPolicy(2), cancel=stop.is_set)
        self.assertCountEqual(entered, [0, 1])

    def test_throttle_retries_only_rejected_batch_once(self):
        calls = []
        reduced = []

        def worker(i):
            calls.append(i)
            if i == 1 and calls.count(i) == 1:
                raise LlmClientError("busy", category="provider_response", status_code=429)
            return i

        with mock.patch("maw.ai_batches.time.sleep"):
            self.assertEqual(run_batches(range(3), worker, BatchPolicy(2),
                throttled=lambda i, limit: reduced.append((i, limit))), [0, 1, 2])
        self.assertCountEqual(calls, [0, 1, 2, 1])
        self.assertEqual(reduced, [(1, 1)])
        calls.clear()
        with self.assertRaises(LlmClientError):
            run_batches(range(2), worker, BatchPolicy(2, reduce=False))
        self.assertEqual(calls.count(1), 1)

    def test_429_during_repair_never_resends_good_translations(self):
        calls = []

        def complete(prompt, batch):
            calls.append([entry["id"] for entry in batch])
            if len(batch) == 1:
                raise LlmClientError("busy", category="provider_response", status_code=429)
            return {"groups": [{"id": "a", "text": "Good"}]}

        def worker(i):
            if i == 0:
                return None
            return postprocess._complete_strict_translation_batch(
                complete, "translate", [{"id": "a", "text": "好"}, {"id": "b", "text": "嗯"}],
                batch_number=2, total_batches=2, repair_budget=postprocess._TranslationRepairBudget(("a", "b")),
            )

        with self.assertRaises(postprocess.PostprocessStepError):
            run_batches(range(2), worker, BatchPolicy(2))
        self.assertEqual(calls, [["a", "b"], ["b"]])

    def test_editor_window_publishes_each_part_under_original_index(self):
        gate = Barrier(2)

        def runner(path, payload, report, cancel):
            gate.wait(timeout=4)
            return {"texts": payload["cues"][0]}

        manager = editor_ai.AiTaskManager(self.root / "settings", runners={"ai-proofread": runner})
        with mock.patch.object(editor_ai, "task_llm_settings", return_value=SimpleNamespace(batches=BatchPolicy(2))):
            task = manager.submit("ai-proofread", {"cueBatches": [{"cues": [{"id": i}]} for i in ("a", "b")]})
            manager.wait_until_idle()
            seen = manager.snapshot(task["id"])
        self.assertEqual(seen["status"], "done", seen.get("error"))
        self.assertEqual(seen["result"]["parts"], {"0": {"texts": {"id": "a"}}, "1": {"texts": {"id": "b"}}})

    def test_limits_are_strict_and_inheritance_is_explicit(self):
        for invalid in (0, -1, 11, True, 2.5, "2"):
            with self.assertRaises(ValueError):
                ai_batches.updates({"defaultParallelism": invalid}, "TEST")
        self.assertEqual(ai_batches.preferences({}, "TEST")["defaultParallelism"], 5)
        self.assertEqual(ai_batches.updates({"providerParallelism": 0}, "TEST"), {"TEST_PARALLELISM": "0"})
