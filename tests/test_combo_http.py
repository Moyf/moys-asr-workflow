import copy
import json
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from tests.compact_assertions import CompactContainerAssertions

from maw.gui_web import LauncherApi, LauncherPaths
from maw.postprocess_io import read_project
from maw.project_tracks import get_main_track


class ComboHttpTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source.mosp"
        rows = [{"id": f"id{i}", "text": f"欧卡{i}号", "start": i * 1000, "end": i * 1000 + 900} for i in range(84)]
        self.source.write_text(json.dumps({"segments": rows}, ensure_ascii=False), encoding="utf-8")
        self.source_bytes = self.source.read_bytes()
        self.seen = []
        self.policy = "ok"
        self.started = threading.Event()
        self.release = threading.Event()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                owner.seen.append(body)
                if isinstance(owner.policy, int) or (owner.policy == "later429" and len(owner.seen) == 2):
                    status = owner.policy if isinstance(owner.policy, int) else 429
                    data = b'{"error":{"message":"fixture error"}}'
                    self.send_response(status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                if owner.policy == "block":
                    self.wfile.write(b'data: {"choices":[{"delta":{"content":"{"}}]}\n\n')
                    self.wfile.flush()
                    owner.started.set()
                    owner.release.wait(4)
                    return
                data = json.loads(body["messages"][-1]["content"])[0]
                rows = copy.deepcopy(data["atoms"])
                for row in rows:
                    row["text"] = row["text"].replace("欧卡", "Orca")
                if owner.policy == "missing" and len(owner.seen) == 1:
                    rows.pop(1)
                result = {"atoms": rows}
                if data["options"]["resegment"]:
                    result["end_ids"] = data["original_end_ids"]
                response = json.dumps(result, ensure_ascii=False)
                packet = json.dumps({"choices": [{"delta": {"content": response}}]}, ensure_ascii=False).encode("utf-8")
                self.wfile.write(b"data: " + packet + b"\n\ndata: [DONE]\n\n")
                self.wfile.flush()

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)
        endpoint = f"http://127.0.0.1:{self.server.server_port}/v1"
        values = {"apiKey": "", "baseUrl": endpoint, "model": "fake", "reasoningMode": "off"}
        for item in (patch("maw.gui_web._sync_local_runtime_root"), patch("maw.gui_web._postprocess_values", return_value=values)):
            item.start()
            self.addCleanup(item.stop)
        self.api = LauncherApi(paths=LauncherPaths(self.root, self.root / "unused-config", self.root / "index.html"), window_getter=lambda: None)
        self.api.pump.start = lambda: None
        self.api._emit = lambda event: None

    def stop_server(self):
        self.release.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(3)

    def payload(self):
        return {"operation": "combo", "operationId": "http-test", "projectPath": str(self.source), "providerId": "custom", "outputMode": "both", "customPrompt": "", "comboOptions": {"proofread": True, "resegment": False, "bold": False}}

    def test_auth_address_and_rate_limit_stop_without_more_requests(self):
        for status in (401, 403, 404, 429):
            with self.subTest(status=status):
                self.policy = status
                self.seen.clear()
                result = self.api.run_llm_postprocess(self.payload())
                self.assertFalse(result["ok"])
                self.assertEqual(result["httpStatus"], status)
                self.assertEqual(len(self.seen), 1)
                self.assertEqual(result["stats"], {"batches": 3, "successful": 0, "failed": 1, "unattempted": 2, "requests": 1})
                self.assertFalse([path for path in self.root.glob("source*.mosp") if path != self.source])
                self.assertEqual(self.source.read_bytes(), self.source_bytes)

    def test_later_rate_limit_preserves_rest_and_counts_unattempted(self):
        self.policy = "later429"
        result = self.api.run_llm_postprocess(self.payload())
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.seen), 2)
        self.assertEqual(result["stats"], {"batches": 3, "successful": 1, "failed": 1, "unattempted": 1, "requests": 2})
        cues = get_main_track(read_project(Path(result["projectPath"])))["segments"]
        self.assertEqual(sum("Orca" in row["text"] for row in cues), 40)
        self.assertTrue(any("未请求" in warning for warning in result["warnings"]))
        self.assertEqual(self.source.read_bytes(), self.source_bytes)

    def test_retry_retains_successes_and_consumes_ticket_only_on_success(self):
        self.policy = "later429"
        result = self.api.run_llm_postprocess(self.payload())
        info = result["comboPartial"]
        self.assertEqual((info["completed"], info["pending"], info["total"]), (40, 44, 84))
        payload = {**self.payload(), "retryId": info["retryId"]}
        self.policy = 429
        self.assertFalse(self.api.run_llm_postprocess(payload)["ok"])
        self.policy = "ok"
        self.seen.clear()
        done = self.api.run_llm_postprocess(payload)
        self.assertTrue(done["ok"], done)
        self.assertNotIn("comboPartial", done)
        self.assertEqual(done["stats"], {"batches": 2, "successful": 2, "failed": 0, "unattempted": 0, "requests": 2})
        self.assertEqual(len(self.seen), 2)
        sent = [a["text"] for body in self.seen for a in json.loads(body["messages"][-1]["content"])[0]["atoms"]]
        self.assertEqual(sent, [f"欧卡{i}号" for i in range(40, 84)])
        rows = get_main_track(read_project(Path(done["projectPath"])))["segments"]
        self.assertEqual([r["text"] for r in rows], [f"Orca{i}号" for i in range(84)])
        self.assertNotEqual(result["projectPath"], done["projectPath"])
        self.assertFalse(self.api.run_llm_postprocess(payload)["ok"])
        self.assertEqual(len(self.seen), 2)

    def test_retry_checks_the_effective_inherited_limit_before_sending(self):
        self.policy = "later429"
        payload = {**self.payload(), "maxChars": "", "asrMaxLen": 18, "asrMaxWords": 12,
                   "comboOptions": {"proofread": True, "resegment": True, "bold": False}}
        first = self.api.run_llm_postprocess(payload)
        payload["retryId"] = first["comboPartial"]["retryId"]
        self.seen.clear()
        self.policy = "ok"
        changed = self.api.run_llm_postprocess({**payload, "asrMaxLen": 9})
        self.assertEqual(len(self.seen), 0)
        self.assertFalse(changed["ok"])
        # This continuous-text project does not use the word limit.
        result = self.api.run_llm_postprocess({**payload, "asrMaxWords": 9})
        self.assertTrue(result["ok"], result)
        self.assertTrue(self.seen)

    def test_retry_rejects_changed_inputs_and_only_requests_missing_cue(self):
        self.policy = "missing"
        result = self.api.run_llm_postprocess(self.payload())
        payload = {**self.payload(), "retryId": result["comboPartial"]["retryId"]}
        self.seen.clear()
        self.policy = "ok"
        self.assertFalse(self.api.run_llm_postprocess({**payload, "customPrompt": "changed"})["ok"])
        self.source.write_bytes(self.source_bytes + b" ")
        self.assertFalse(self.api.run_llm_postprocess(payload)["ok"])
        self.source.write_bytes(self.source_bytes)
        target = Path(result["projectPath"])
        original = target.read_bytes()
        target.write_bytes(original + b" ")
        self.assertFalse(self.api.run_llm_postprocess(payload)["ok"])
        target.write_bytes(original)
        self.assertFalse(self.seen)
        done = self.api.run_llm_postprocess(payload)
        self.assertTrue(done["ok"], done)
        self.assertEqual(len(self.seen), 1)
        atoms = json.loads(self.seen[0]["messages"][-1]["content"])[0]["atoms"]
        self.assertEqual([a["text"] for a in atoms], ["欧卡1号"])

    def test_preview_uses_execution_order_and_excludes_private_fields(self):
        steps = [{"id": key, "enabled": True, "customPrompt": "personal"}
                 for key in ("translate", "resegment", "proofread", "replace")]
        plan = {"enabled": True, "manualReview": True, "steps": steps}
        preview = self.api.preview_postprocess_plan({"plan": plan})
        self.assertEqual([s["id"] for s in preview["steps"]], ["replace", "combo", "translate"])
        self.assertEqual([s["review"] for s in preview["steps"]], [False, True, True])
        self.assertNotIn("personal", str(preview))
        steps[1]["providerId"] = "custom"
        self.assertEqual(len(self.api.preview_postprocess_plan({"plan": plan})["steps"]), 4)
        plan["reviewBold"] = True
        self.assertFalse(self.api.preview_postprocess_plan({"plan": plan})["ok"])

    def pending(self, api, future):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and not future.done():
            snapshot = api.get_ai_review({})
            if snapshot.get("pending"):
                return snapshot
            time.sleep(0.01)
        self.fail(future.result() if future.done() else "No review")

    def test_review_reopens_after_restart_without_resending_and_keeps_edits_on_retry(self):
        self.policy = "later429"
        payload = {**self.payload(), "manualReview": True, "customPrompt": "private instructions"}
        with patch("maw.gui_web.default_app_data_root", return_value=self.root), ThreadPoolExecutor(1) as workers:
            self.api._trusted_launcher_source = lambda: True
            future = workers.submit(self.api.run_llm_postprocess, payload)
            try:
                first = self.pending(self.api, future)
                token = first["reviewId"]
                key = first["view"]["groups"][0]["id"]
                state = {"focus": key, "changes": [{"id": key, "choice": "edit",
                         "rows": [{"text": "手改", "bold": [], "colors": []}]}]}
                self.assertTrue(self.api.review_draft({"action": "save", "reviewId": token, "state": state})["ok"])
            finally:
                self.api._ai_review.close()
            self.assertFalse(future.result(timeout=3)["ok"])
            self.assertEqual(len(self.seen), 2)
            # Drafts from 2.0lab use the whole system prompt in the batch key.
            self.assertTrue(self.seen[0]["messages"][0]["content"].endswith(
                " 校对只修正明显识别错误，不增删事实。自然断句保持意群和原字词；最大字数为 不限制（不计空白），无法安全满足时不要猜造时间。"
                " 加粗仅选择少量关键词，不改变文字、颜色或字号。"))
            files = list((self.root / "review-drafts").glob("*.json"))
            self.assertEqual(len(files), 1)
            saved = files[0].read_text(encoding="utf-8")
            for private in ("private instructions", "http://", "source.mosp", token):
                self.assertNotIn(private, saved)
            api = LauncherApi(paths=self.api.paths, window_getter=lambda: None)
            api._trusted_launcher_source = lambda: True
            api.pump.start = lambda: None
            api._emit = lambda event: None
            try:
                self.assertEqual(api.run_llm_postprocess(payload)["code"], "review_draft_available")
                resume = {**payload, "restoreDraft": True}
                self.source.write_bytes(self.source_bytes + b" ")
                self.assertFalse(api.run_llm_postprocess(resume)["ok"])
                self.source.write_bytes(self.source_bytes)
                job = workers.submit(api.run_llm_postprocess, resume)
                restored = self.pending(api, job)
                self.assertNotEqual(restored["reviewId"], token)
                self.assertFalse(api.review_draft({"action": "load", "reviewId": token})["ok"])
                current = restored["reviewId"]
                self.assertEqual(api.review_draft({"action": "load", "reviewId": current})["state"], state)
                def approve(review, edits):
                    decisions = [{"id": g["id"], "choice": "keep" if g["locked"] else "accept"}
                                 for g in review["view"]["groups"]]
                    decisions[:len(edits)] = edits
                    self.assertTrue(api.submit_ai_review({"reviewId": review["reviewId"],
                        "answer": {"action": "apply", "decisions": decisions}})["ok"])
                approve(restored, state["changes"])
                result = job.result(timeout=3)
                self.assertTrue(result["ok"], result)
                self.assertFalse(files[0].exists())
                self.assertEqual(len(self.seen), 2)
                self.assertEqual(result["stats"]["requests"], 0)
                self.policy = "ok"
                job = workers.submit(api.run_llm_postprocess, {**payload, "retryId": result["comboPartial"]["retryId"]})
                final = self.pending(api, job)
                self.assertTrue(final["view"]["groups"][0]["locked"])
                approve(final, [])
                result = job.result(timeout=3)
                self.assertTrue(result["ok"], result)
                rows = get_main_track(read_project(Path(result["projectPath"])))["segments"]
                self.assertEqual(rows[0]["text"], "手改")
                self.assertEqual(rows[-1]["text"], "Orca83号")
                self.assertEqual(len(self.seen), 4)
            finally:
                api._ai_review.close()

    def test_legacy_resegment_draft_stops_before_requesting_the_new_protocol(self):
        from maw.launcher_review import ReviewInputs
        from maw.review_drafts import ReviewDraft

        self.api._trusted_launcher_source = lambda: True
        inputs = ReviewInputs()
        inputs.bind(self.source)
        with (patch("maw.gui_web.default_app_data_root", return_value=self.root),
              patch("maw.postprocess_resegment.complete_boundaries", side_effect=AssertionError("paid call")) as send):
            for maximum, mode in [(0, "inherit"), (16, "custom")]:
                payload = {**self.payload(), "operation": "resegment", "manualReview": True,
                           "limitMode": mode, "maxChars": maximum, "asrMaxLen": "24", "asrMaxWords": 10}
                del payload["comboOptions"]
                draft = ReviewDraft(self.root, [inputs.fingerprint(), "resegment", None, maximum, "", None, True])
                draft.calls = [{"key": "old-boundary-request", "result": {"draft": "[c0001]"}}]
                draft.attach({"groups": [{"id": "g1"}]})
                draft.update({"groups": [{"id": "g1"}]}, {"action": "save", "reviewId": "old",
                             "state": {"focus": "g1", "changes": []}})
                self.assertEqual(self.api.run_llm_postprocess(payload)["code"], "review_draft_available")
                result = self.api.run_llm_postprocess({**payload, "restoreDraft": True})
                self.assertEqual(result["code"], "review_draft_incompatible")
                self.assertTrue(draft.path.exists())
            send.assert_not_called()

    def test_combo_blank_limit_uses_project_then_live_limits_and_custom_still_counts_characters(self):
        payload = {**self.payload(), "maxChars": "", "asrMaxLen": "21", "asrMaxWords": 12,
                   "comboOptions": {"proofread": True, "resegment": True, "bold": False}}
        for limits, maximum, expected in [({"max_len": 11, "max_words": 13}, "", "11 个正文字"), ({}, "", "21 个正文字"),
                                          ({"max_len": 11, "max_words": 13}, "7", "最大字数为 7")]:
            source = {"segments": [{"id": "id1", "text": "你好世界", "start": 0, "end": 900}]}
            if limits:
                source["asr_limits"] = limits
            self.source.write_text(json.dumps(source), encoding="utf-8")
            result = self.api.run_llm_postprocess({**payload, "maxChars": maximum})
            self.assertTrue(result["ok"], result)
            self.assertIn(expected, self.seen[-1]["messages"][0]["content"])

    def test_resegment_draft_restores_edits_with_fresh_alternative_ids_without_resending(self):
        self.api._trusted_launcher_source = lambda: True
        items = [dict(text=t, start=i * 500, end=i * 500 + 250)
                 for i, t in enumerate(("今天", "下雨，", "所以", "回家"))]
        items[1]["end"] = 550
        self.source.write_text(json.dumps({"segments": [
            dict(id="a", text="今天下雨，所以回家", start=0, end=1750, items=items)]}), encoding="utf-8")
        payload = {**self.payload(), "operation": "resegment", "manualReview": True}
        del payload["comboOptions"]
        with (patch("maw.gui_web.default_app_data_root", return_value=self.root),
              patch("maw.postprocess_boundary_edits.default_app_data_root", return_value=self.root),
              patch("maw.postprocess_resegment.complete_boundaries", return_value={"draft": '{"cuts":[]}'}) as send,
              ThreadPoolExecutor(1) as workers):
            try:
                def begin(restore):
                    job = workers.submit(self.api.run_llm_postprocess, {**payload, "restoreDraft": restore})
                    snapshot = self.pending(self.api, job)
                    group = snapshot["view"]["groups"][0]
                    option = next(o for o in group["alternatives"] if o["type"] == "split" and o["rows"][0]["end"] == 550)
                    return job, snapshot["reviewId"], option["id"]

                job, token, old = begin(False)
                change = {"id": "g1", "choice": "edit", "alternativeId": old, "rows": [
                    {"text": "今天下雨，", "bold": [[0, 2]], "colors": []},
                    {"text": "所以回家", "bold": [], "colors": []}]}
                state = {"focus": "g1", "changes": [change]}
                self.assertTrue(self.api.review_draft({"action": "save", "reviewId": token, "state": state})["ok"])
                self.api.submit_ai_review({"reviewId": token, "answer": {"action": "cancel"}})
                self.assertFalse(job.result(timeout=3)["ok"])
                job, token, current = begin(True)
                send.assert_called_once()
                self.assertNotEqual(current, old)
                restored = self.api.review_draft({"action": "load", "reviewId": token})["state"]
                self.assertEqual(restored["changes"], [{**change, "alternativeId": current}])
                stale = {"action": "apply", "decisions": [change]}
                self.assertFalse(self.api.submit_ai_review({"reviewId": token, "answer": stale})["ok"])
                answer = {"action": "apply", "decisions": restored["changes"]}
                self.assertTrue(self.api.submit_ai_review({"reviewId": token, "answer": answer})["ok"])
                result = job.result(timeout=3)
                self.assertTrue(result["ok"], result)
                rows = get_main_track(read_project(Path(result["projectPath"])))["segments"]
                self.assertEqual([row["end"] for row in rows], [550, 1750])
            finally:
                self.api._ai_review.close()

    def test_single_task_review_replays_through_original_validation_without_model(self):
        self.api._trusted_launcher_source = lambda: True
        self.source.write_text(json.dumps({"segments": [{"id": "orig", "text": "你好", "start": 0, "end": 500}]}),
                               encoding="utf-8")
        with (patch("maw.gui_web.default_app_data_root", return_value=self.root),
              patch("maw.gui_web.complete_subtitle_groups", return_value={
                  "groups": [{"source_ids": ["c0001"], "text": "Hello"}]}) as text,
              patch("maw.postprocess_boundary_edits.default_app_data_root", return_value=self.root),
              patch("maw.postprocess_resegment.complete_boundaries", return_value={"draft": '{"cuts":[]}'}) as breaks,
              ThreadPoolExecutor(1) as workers):
            try:
                for operation in ("proofread", "translate_en", "custom", "resegment"):
                    with self.subTest(operation=operation):
                        text.return_value["groups"][0]["text"] = "你好。" if operation == "proofread" else "Hello"
                        if operation == "resegment":
                            self.source.write_text(json.dumps({"segments": [
                                {"id": "one", "text": "New", "start": 0, "end": 500},
                                {"id": "two", "text": "York", "start": 500, "end": 1000},
                            ]}), encoding="utf-8")
                        payload = {**self.payload(), "operation": operation, "manualReview": True,
                                   "customPrompt": "short", "skipTargetLanguage": False}
                        del payload["comboOptions"]
                        for restore in (False, True):
                            future = workers.submit(self.api.run_llm_postprocess, {**payload, "restoreDraft": restore})
                            snapshot = self.pending(self.api, future)
                            token = snapshot["reviewId"]
                            state = {"focus": "g1", "changes": []}
                            if not restore:
                                self.assertTrue(self.api.review_draft({"reviewId": token, "action": "save", "state": state})["ok"])
                                attempts = (text.call_count, breaks.call_count)
                                answer = {"action": "cancel"}
                            else:
                                self.assertEqual((text.call_count, breaks.call_count), attempts)
                                self.assertEqual(self.api.review_draft({"reviewId": token, "action": "load"})["state"], state)
                                answer = {"action": "apply", "decisions": [{"id": "g1", "choice": "accept"}]}
                            self.assertTrue(self.api.submit_ai_review({"reviewId": token, "answer": answer})["ok"])
                            result = future.result(timeout=3)
                            self.assertEqual(result["ok"], restore, result)
                            if operation == "proofread" and not restore:
                                from maw.postprocess_annotations import ANNOTATION_PROMPT
                                from maw.review_drafts import _digest

                                # Recreate a pre-guard draft. Its original prompt and cue data
                                # must match exactly before replaying the parsed suggestions.
                                _, prompt, cues = text.call_args.args
                                older, guard, _ = prompt.partition("\n校对时优先逐条修正")
                                self.assertTrue(guard)
                                path, = (self.root / "review-drafts").glob("*.json")
                                document = json.loads(path.read_text(encoding="utf-8"))
                                document["calls"][0]["key"] = _digest([older + ANNOTATION_PROMPT, cues])
                                path.write_text(json.dumps(document), encoding="utf-8")
                        if operation == "resegment":
                            breaks.assert_called_once()
                            merged, = get_main_track(read_project(Path(result["projectPath"])))["segments"]
                            self.assertEqual(merged["text"], "New York")
            finally:
                self.api._ai_review.close()

    def test_failed_replay_preserves_draft_until_confirmed_for_the_same_revision(self):
        self.api._trusted_launcher_source = lambda: True
        payload = {**self.payload(), "manualReview": True}
        restore = {**payload, "restoreDraft": True}
        with patch("maw.gui_web.default_app_data_root", return_value=self.root), ThreadPoolExecutor(1) as workers:
            future = workers.submit(self.api.run_llm_postprocess, payload)
            try:
                snapshot = self.pending(self.api, future)
                token = snapshot["reviewId"]
                state = {"focus": "g1", "changes": []}
                self.assertTrue(self.api.review_draft({"reviewId": token, "action": "save", "state": state})["ok"])
                self.assertTrue(self.api.submit_ai_review({"reviewId": token, "answer": {"action": "cancel"}})["ok"])
                self.assertFalse(future.result(timeout=3)["ok"])
                requests = len(self.seen)
                path, = (self.root / "review-drafts").glob("*.json")
                original = json.loads(path.read_text(encoding="utf-8"))
                for mismatch in ("view", "calls"):
                    document = copy.deepcopy(original)
                    if mismatch == "view":
                        document["view"] = "older-preview"
                    else:
                        document["calls"][0]["key"] = "changed-batch"
                    path.write_text(json.dumps(document), encoding="utf-8")
                    result = self.api.run_llm_postprocess(restore)
                    self.assertEqual(result["code"], "review_draft_incompatible", result)
                    self.assertEqual(json.loads(path.read_text(encoding="utf-8")), document)
                    if mismatch == "view":
                        old = result["draftRevision"]
                self.assertFalse(self.api.run_llm_postprocess({**restore, "discardDraft": old})["ok"])
                self.assertTrue(path.exists())
                discard = {**restore, "discardDraft": result["draftRevision"]}
                self.assertFalse(self.api.run_llm_postprocess({**discard, "restoreDraft": False})["ok"])
                self.assertEqual(self.api.run_llm_postprocess(discard), {"ok": True, "discarded": True})
                self.assertFalse(path.exists())
                self.assertEqual(len(self.seen), requests)
                self.assertEqual(self.source.read_bytes(), self.source_bytes)
            finally:
                self.api._ai_review.close()

    def test_missing_id_accepts_only_complete_cues_without_retry(self):
        self.policy = "missing"
        result = self.api.run_llm_postprocess(self.payload())
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.seen), 3)
        cues = get_main_track(read_project(Path(result["projectPath"])))["segments"]
        self.assertEqual(sum("Orca" in row["text"] for row in cues), 83)
        self.assertEqual(cues[1]["text"], "欧卡1号")
        self.assertTrue(any("第 2 条" in warning for warning in result["warnings"]))

    def test_http_stream_cancel_closes_and_writes_nothing(self):
        self.policy = "block"
        result = []
        worker = threading.Thread(target=lambda: result.append(self.api.run_llm_postprocess(self.payload())), daemon=True)
        worker.start()
        try:
            self.assertTrue(self.started.wait(3))
            self.assertTrue(self.api.cancel_postprocess({"operationId": "http-test"})["cancelled"])
            worker.join(3)
            self.assertFalse(worker.is_alive())
            self.assertEqual(result[0]["code"], "postprocess_cancelled")
            self.assertEqual(len(self.seen), 1)
            self.assertEqual(self.source.read_bytes(), self.source_bytes)
            self.assertFalse([path for path in self.root.glob("source*.mosp") if path != self.source])
        finally:
            self.release.set()
            worker.join(3)


if __name__ == "__main__":
    unittest.main()
