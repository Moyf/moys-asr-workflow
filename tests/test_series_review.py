"""Offline contracts for the series workflow. Never use the live user library."""
import json
import tempfile
import threading
import unittest
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from maw import series_review as review
from maw.postprocess_llm import LlmClientError, LlmSettings
from maw.assistant_memory import personal_document
from maw.gui_web import LauncherApi
from maw.postprocess_io import SourceChangedError, read_project
from maw.project_tracks import get_main_track
from maw.series_window import SeriesWindow


def entry(name, dest="", **kwargs):
    return {"id": 1, "n": name, "a": [], "b": [], "g": "yes", "dest": dest, **kwargs}


class SeriesTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "input.srt"
        self.source.write_text("1\n00:00:00,000 --> 00:00:01,500\n这里珍惜出场了\n", encoding="utf8")
        self.project, self.digest = review.read_input(self.source)
        self.scope = {"topics": ["系列"], "include_global": True, "words": "真希"}
        self.settings = LlmSettings("mock", "", "local", "model")
        self.host = Mock()
        self.host.get_hotwords.side_effect = lambda data: personal_document(self.root, "hotwords", data)
        self.host.save_hotwords.side_effect = lambda data: personal_document(self.root, "hotwords", data, save=True)
        self.host.get_ocr_term_options.return_value = {}
        self.media = self.root / "episode.mp4"
        self.media.touch()
        with patch("maw.series_window.default_app_data_root", return_value=self.root):
            self.window = SeriesWindow(self.host, {"mediaPath": str(self.media)}, "file:///series")
        self.window._window = SimpleNamespace(original_url="file:///series", real_url="file:///series",
                                               get_current_url=lambda: "file:///series")
        self.info = self.window.call("info", {})
        self.options = {"title": "系列", "topics": ["系列"], "words": "", "global": False,
                        "asr": "both", "ocr": True, "analyze": False, "cache": False,
                        "revision": self.info["library"]["revision"], "prompt": ""}

    def test_explicit_scope_and_no_alias_as_error(self):
        text, scope, added = review.plan_library("[旧]\n之前", [
            entry("角色", "topic:*", a=["称呼"], b=["误写"]), entry("频道", "*"),
            entry("一次"), entry("噪声", "*", g="no")], ["*"], True)
        self.assertEqual(added, {"*": ["角色 | 误写", "称呼"], "": ["频道"]})
        self.assertEqual(scope["words"], "一次")
        self.assertTrue(text.startswith("[旧]\n之前"))
        with self.assertRaises(review.ReviewError):
            review.plan_library(text, [entry("别的", "topic:*", b=["误写"])], ["*"], False)

    def test_real_files_and_selected_edits(self):
        suggestion = {"id": "0", "text": "这里珍惜出场了", "after": "这里真希出场了"}
        def export(selected):
            return review.export_review(self.source, self.digest, self.project, [suggestion], selected, self.scope)
        first, second = export([]), export(["0"])
        self.assertNotEqual(first.project_path, second.project_path)
        self.assertIn("珍惜", first.srt_path.read_text("utf8"))
        result = read_project(second.project_path)
        self.assertEqual(result["hotword_scope"], self.scope)
        cue = get_main_track(result)["segments"][0]
        self.assertEqual((cue["text"], cue["start"], cue["end"]), ("这里真希出场了", 0, 1500))
        self.assertIn("珍惜", self.source.read_text("utf8"))
        self.source.write_text("changed", encoding="utf8")
        with self.assertRaises(SourceChangedError):
            export(["0"])

    def test_export_links_selected_media_without_replacing_existing_project_media(self):
        w = self.window
        folder = self.root / "subtitles"
        folder.mkdir()
        source = folder / "import.srt"
        source.write_bytes(self.source.read_bytes())
        w._load_source(source)
        w._scope = self.scope
        result = w.call("export", {"ids": []})
        self.assertTrue(result["ok"], result)
        path = Path(result["project"])
        project, digest = review.read_input(path)
        self.assertEqual((path.parent / project["media"]).resolve(), self.media)
        other = self.root / "other.mp4"
        other.touch()
        saved = review.export_review(path, digest, project, [], [], self.scope, media_path=other)
        self.assertEqual((saved.project_path.parent / read_project(saved.project_path)["media"]).resolve(), self.media)
        self.media.write_bytes(b"changed")
        self.assertFalse(w.call("export", {"ids": []})["ok"])

    def test_import_identity_stays_fixed_if_file_changes_or_setup_is_rejected(self):
        w = self.window
        w._media_id = w._media = None
        w._load_source(self.source)
        key = w._key()
        w._options = dict(self.options, asr="none", ocr=False)
        w._terms = [entry("真希", "")]
        w._save(complete=True)
        final = w._root / (key + ".final.json")
        before = final.read_bytes()
        self.assertFalse(w.call("start", {"options": dict(self.options, asr="single", title="[invalid]")})["ok"])
        self.assertEqual(w._source, self.source)
        self.source.write_text("replacement", encoding="utf8")
        self.assertEqual(w._key(), key)
        self.assertFalse(w.call("draft", {"topics": [], "terms": []})["ok"])
        self.assertFalse(w.call("snapshot", {})["ok"])
        self.assertFalse(w.call("save", {"topics": [], "terms": [], "revision": self.options["revision"]})["ok"])
        self.assertEqual(final.read_bytes(), before)
        self.assertFalse((w._root / (review.identity(self.source) + ".json")).exists())

    def test_invalid_transcription_settings_preserve_import(self):
        w = self.window
        w._load_source(self.source)
        result = w.call("start", {"options": dict(self.options, asr="single", title="[invalid]")})
        self.assertFalse(result["ok"])
        self.assertEqual(w._source, self.source)
        self.assertEqual(w._digest, self.digest)
        w._options = self.options
        self.host._start_transcription.return_value = {"ok": False, "code": "multi_asr_invalid",
                                                       "detail": "热词最多 100 个，每个不超过 80 字符。"}
        with self.assertRaisesRegex(review.ReviewError, "减少关联专题"):
            w._form["seriesMulti"] = {"models": []}
            w._recognize()

    def test_resume_rechecks_only_changed_inherited_words(self):
        w = self.window
        w._options = self.options
        w._terms = [entry("保留", "existing", g="known"), entry("消失", "existing", g="known"),
                    entry("改写", "existing", g="known", b=["旧字"]), entry("手动", "")]
        w._save()
        self.host.save_hotwords({"text": "[系列]\n保留\n改写 | 新字", "revision": self.options["revision"]})
        result = w.call("resume", {})
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["changed"], 2)
        self.assertEqual([(row["g"], row["dest"]) for row in result["terms"]],
                         [("known", "existing"), ("ask", ""), ("ask", ""), ("yes", "")])
        self.assertEqual(result["options"]["revision"], result["library"]["revision"])

    def test_library_match_in_alternate_with_word_boundary(self):
        diff = [{"start": 12, "choices": {"1": "mail", "2": "MAW"}}]
        terms = review.discover(None, diff, {}, "AI\nmaw", None, "", threading.Event(), Mock())
        self.assertEqual([row["n"] for row in terms], ["maw"])
        self.assertEqual(terms[0]["asr"][0]["choices"]["2"], "MAW")

    def test_episode_revision_exclusion_and_global_destination(self):
        rows = review.discover(None, [], {}, "", None, "", threading.Event(), Mock(), "移除\n保留 | 误写")
        rows[0]["g"] = "no"
        rows.append(entry("频道", "*"))
        _, scope, changes = review.plan_library("", rows, [], False)
        self.assertEqual(changes, {"": ["频道"]})
        self.assertEqual(scope["words"], "保留 | 误写\n频道")

    def test_managed_asr_delivery_is_the_published_project(self):
        from maw.gui_web import LauncherPaths
        from maw.gui_workflow import TranscriptionRequest
        from maw.task_ledger import TaskLedger
        from tests.test_launcher_tasks import emit_result

        with patch("maw.gui_web._sync_local_runtime_root"):
            host = LauncherApi(paths=LauncherPaths(self.root, self.root / "prefs", self.root / "index.html"),
                               task_ledger=TaskLedger(self.root / "ledger"))
        host.pump = Mock()
        host._trusted_launcher_source = lambda: True
        w = self.window
        w._host = host
        w._options = dict(self.options, asr="single", ocr=False)
        request = TranscriptionRequest(self.media, self.root / "out.srt", provider="qwen")
        with (patch("maw.gui_web._request_from_payload", return_value=request),
              patch("maw.gui_web._frozen_ffmpeg_preflight", return_value=None),
              patch("maw.assistant_memory.default_app_data_root", return_value=self.root),
              patch.object(host, "_transcribe_with_background_thumbnails",
                           side_effect=lambda req, **kw: emit_result(req.srt_path, self.media))):
            w._recognize()
        self.assertTrue(w._source.is_file())
        self.assertEqual(review.cues(w._project)[0]["text"], "sample subtitle")

    def test_skip_format_and_edited_ranges(self):
        self.project["gap_remove"] = {"schema": "moy.asr.gap_remove.v1", "ranges": [{"start": 50, "end": 900}]}
        self.assertIn(0, review.protected(self.project))
        del self.project["gap_remove"]
        get_main_track(self.project)["segments"][0]["text"] = "<b>强调</b>"
        self.assertIn(0, review.protected(self.project))

    def test_grounded_terms_and_proofread(self):
        output = {"terms": [
            {"source": "0", "name": "真希", "type": "人物", "errors": ["珍惜"], "certain": True},
            {"source": "0", "name": "无中生有", "certain": True},
        ]}
        with patch("maw.terms.ai_filter._default_transport", return_value=lambda *_: json.dumps(output)):
            terms = review.discover(self.project, [], {}, "", self.settings, "角色背景", threading.Event(), Mock())
        self.assertEqual([(t["n"], t["g"]) for t in terms], [("真希", "ask")])
        terms[0]["g"] = "yes"
        with patch("maw.series_review.complete_subtitle_groups", return_value={
            "groups": [{"source_ids": ["0"], "text": "这里真希出场了"}]}) as client:
            changes = review.proofread(self.project, terms, "", self.settings, threading.Event(), Mock())
        self.assertEqual(changes[0]["after"], "这里真希出场了")
        self.assertIn("珍惜", client.call_args.args[1])

    def test_parallel_sources_draft_restore_and_library_commit(self):
        gate = threading.Barrier(2, timeout=3)
        def asr(form, *, delivery, register):
            gate.wait()
            delivery.set_result({"jsonPath": str(self.source)})
            return {"ok": True, "taskId": "t"}
        def scan(_, *, register):
            gate.wait()
            return {"ok": True, "candidates": [{"word": "真希", "recommended": True, "events": []}],
                    "scan": {}, "generation": "test", "sourceId": "test"}
        self.host._start_transcription.side_effect = asr
        self.host._run_ocr_terms.side_effect = scan
        w = self.window
        w._form["seriesMulti"] = {"models": [{"providerId": "other", "modelId": "test"}]}
        w._prepare(self.options)
        terms = w._analyze()["terms"]
        self.assertEqual(terms[0]["n"], "真希")
        terms[0].update(g="yes", dest="topic:系列")
        payload = {"terms": terms, "revision": self.options["revision"], "topics": ["系列"]}
        self.assertTrue(w.call("save", dict(payload, preview=True))["ok"])
        self.host.save_hotwords.assert_not_called()
        self.assertTrue(w.call("save", payload)["ok"])
        txt = w.call("txt", {})
        self.assertEqual((self.root / txt["name"]).read_text("utf8"), "真希\n")
        self.assertEqual(self.host.get_hotwords({})["text"], "[系列]\n真希")
        self.assertFalse(w.call("save", payload)["ok"])
        self.assertTrue(w.call("draft", {"terms": [], "topics": []})["ok"])
        self.assertEqual(w.call("resume", {"final": True})["terms"][0]["n"], "真希")
        self.assertEqual(w.call("resume", {})["terms"], [])
        self.assertEqual(w.call("info", {})["profiles"][0]["title"], "系列")

    def test_untrusted_and_no_overwrite(self):
        w = self.window
        w._options = self.options
        w._save()
        dest = self.root / "episode.mp4.hotwords.json"
        dest.write_text("keep", encoding="utf8")
        self.assertTrue(w.call("snapshot", {})["ok"])
        self.assertEqual(dest.read_text("utf8"), "keep")
        w._window.get_current_url = lambda: "file:///other"
        self.assertFalse(w.call("info", {})["ok"])

    def test_stop_before_admission(self):
        w = self.window
        w._options = dict(self.options, asr="single")
        w.call("stop", {})
        for work in (w._recognize, w._scan):
            with self.assertRaisesRegex(review.ReviewError, "已停止"):
                work()
        self.host._start_transcription.assert_not_called()
        self.host._run_ocr_terms.assert_not_called()

    def test_stop_during_registration_and_after_start(self):
        w = self.window
        api = LauncherApi()
        api.pump = Mock()
        api._term_cache_root = Mock(return_value=self.root)
        for kind in ("asr", "ocr"):
            for before in (True, False):
                w._stop.clear()
                w._children.clear()
                gate = threading.Barrier(2, timeout=5)
                seen = []

                def register(event):
                    seen.append(event)
                    if before:
                        gate.wait()
                        gate.wait()
                    w._register(event)

                def work(event):
                    gate.wait()
                    gate.wait()
                    return event.is_set()

                def start():
                    if kind == "asr":
                        future = Future()
                        api._start_background(None, "worker", "cancel_event", target, (), stage="admitted",
                                              delivery=future, register=register)
                        return future.result(timeout=5)
                    return api._extract_terms({"cacheOnly": True}, None, register)

                target = Mock(side_effect=work)
                with patch("maw.terms.service.extract_video_terms",
                           side_effect=lambda *a, **kw: {"stopped": target(kw["cancel_event"])}), ThreadPoolExecutor(1) as pool:
                    result = pool.submit(start)
                    gate.wait()
                    w.call("stop", {})
                    gate.wait()
                    outcome = result.result(timeout=6)
                self.assertTrue(seen[0].is_set())
                if before:
                    target.assert_not_called()
                else:
                    self.assertTrue(outcome if kind == "asr" else outcome["stopped"])

    def test_media_binding_relative_mismatch_and_audio(self):
        w = self.window
        w._load_source(self.source)
        path = review.export_review(self.source, self.digest, self.project, [], [], self.scope,
                                    media_path=self.media).project_path
        self.assertFalse(Path(read_project(path)["media"]).is_absolute())
        w._load_source(path)
        other = self.root / "other.mp4"
        other.touch()
        w._media, w._media_id = other, review.identity(other)
        with self.assertRaisesRegex(review.ReviewError, "关联的媒体"):
            w._load_source(path)
        with self.assertRaisesRegex(review.ReviewError, "关联的媒体"):
            w._prepare(dict(self.options, asr="none"))
        audio = self.root / "a.wav"
        audio.touch()
        w._media, w._media_id = audio, review.identity(audio)
        self.assertFalse(w._info()["video"])
        with self.assertRaisesRegex(review.ReviewError, "音频"):
            w._prepare(dict(self.options, asr="single"))
        w._prepare(dict(self.options, asr="single", ocr=False))

    def test_folded_conflicts_are_local_to_layer(self):
        for terms in ([entry("甲", b=["同音"]), entry("乙", b=["同音"])],
                      [entry("Orca"), entry("ｏrca")], [entry("甲", a=["Orca"]), entry("orca")]):
            with self.assertRaises(review.ReviewError):
                review.plan_library("", terms, [], True)
        with self.assertRaises(review.ReviewError):
            self.window._prepare(dict(self.options, asr="none", words="甲 | 同音\n乙 | 同音"))
        review.plan_library("乙 | 同音", [entry("甲", b=["同音"])], [], True)

    def test_final_failure_retries_without_rewriting_library(self):
        w = self.window
        w._prepare(dict(self.options, asr="none"))
        data = {"revision": self.options["revision"], "terms": [entry("真希", "*")], "topics": []}
        original = review._publish_text

        def publish(path, *args):
            if path.name.endswith(".final.json"):
                raise OSError("disk full")
            return original(path, *args)

        with patch.object(review, "_publish_text", side_effect=publish):
            self.assertIn("长期词库已更新", w.call("save", data)["detail"])
        self.assertFalse(w._saved()["complete"])
        self.assertFalse(w._saved()["final"])
        self.assertIsNone(w._scope)
        self.assertTrue(w.call("save", data)["ok"])
        self.assertTrue(w._saved()["complete"])
        self.assertTrue(w._saved()["final"])
        self.host.save_hotwords.assert_called_once()

    def test_stopped_discovery_resumes_without_asr_or_scan(self):
        w = self.window
        w._load_source(self.source)
        rows = get_main_track(w._project)["segments"]
        rows[:] = [dict(rows[0], id=i + 1) for i in range(61)]
        w._prepare(dict(self.options, asr="none", ocr=False, analyze=True))
        calls = []

        def client(prompt, batch):
            calls.append(batch[0]["id"])
            if len(calls) == 2:
                w.call("stop", {})
            return json.dumps({"terms": [{"source": batch[0]["id"], "name": "珍惜"}]})

        with patch("maw.terms.ai_filter._default_transport", return_value=client), \
                patch.object(w, "_settings", return_value=self.settings), \
                patch("maw.series_window.threading.Thread") as thread:
            w._launch(w._analyze)
            thread.call_args.kwargs["target"]()
            self.assertIn("已停止", w._status["failure"])
            self.assertTrue(w.call("retryAnalysis", {})["ok"])
            thread.call_args.kwargs["target"]()
        self.assertEqual(calls, ["0", "60", "60"])
        self.assertFalse(w._status["partial"])
        self.assertEqual(w._status["terms"][0]["n"], "珍惜")
        self.host._start_transcription.assert_not_called()
        self.host._run_ocr_terms.assert_not_called()

    def test_recover_validated_batches_only(self):
        rows = get_main_track(self.project)["segments"]
        rows[:] = [dict(rows[0], id=i+1) for i in range(61)]
        cancel = threading.Event()
        for proof in (True, False):
            checkpoint, warnings, calls = {}, [], []

            def client(prompt, batch):
                first = batch[0]["id"]
                calls.append(first)
                if first == "60":
                    if len(calls) == 2:
                        return {"groups": []} if proof else {"terms": [{"source": "99"}]}
                    if len(calls) == 3:
                        raise TimeoutError()
                if proof:
                    return {"groups": [{"source_ids": [r["id"]], "text": "修改"} for r in batch]}
                return {"terms": [{"source": first, "name": "真希" + first, "errors": ["珍惜"]}]}

            def run():
                warnings.clear()
                args = (self.settings, "", cancel, Mock())
                opts = dict(checkpoints=checkpoint, warnings=warnings)
                if proof:
                    return review.proofread(self.project, [], "", self.settings, cancel, Mock(), **opts)
                return review.discover(self.project, [], {}, "", *args, **opts)

            with patch("maw.terms.ai_filter._default_transport", return_value=lambda *a: json.dumps(client(*a))), \
                    patch.object(review, "complete_subtitle_groups", side_effect=lambda _, p, b, **kw: client(p, b)):
                self.assertEqual(len(run()), 60 if proof else 1)
                self.assertIn("1/2", warnings[0])
                cancel.set()
                with self.assertRaises(LlmClientError):
                    run()
                cancel.clear()
                self.assertEqual(len(run()), 60 if proof else 1)
                self.assertTrue(warnings)
                self.assertEqual(len(run()), 61 if proof else 2)
                self.assertFalse(warnings)
                self.assertEqual(len(run()), 61 if proof else 2)
                self.assertEqual(calls, ["0", "60", "60", "60"])

    def _five_series_batches(self, proof, settings, callback, checkpoint, warnings, cancel=None):
        rows = get_main_track(self.project)["segments"]
        rows[:] = [dict(rows[0], id=i + 1) for i in range(241)]
        cancel = cancel or threading.Event()
        with (patch("maw.terms.ai_filter._default_transport", return_value=lambda *a: json.dumps(callback(*a))),
              patch.object(review, "complete_subtitle_groups", side_effect=lambda _, p, b, **kw: callback(p, b))):
            opts = dict(checkpoints=checkpoint, warnings=warnings)
            if proof:
                return review.proofread(self.project, [], "", settings, cancel, Mock(), **opts)
            return review.discover(self.project, [], {}, "", settings, "", cancel, Mock(), **opts)

    @staticmethod
    def _valid_batch(proof, batch):
        if proof:
            return {"groups": [{"source_ids": [r["id"]], "text": "修改"} for r in batch]}
        return {"terms": [{"source": batch[0]["id"], "name": "真希" + batch[0]["id"], "errors": ["珍惜"]}]}

    def test_auth_failure_stops_serial_admission_and_retries_only_missing_batches(self):
        for proof in (True, False):
            for status, failed_id in ((401, "0"), (403, "60")):
                with self.subTest(proof=proof, status=status):
                    checkpoint, warnings, calls = {}, [], []
                    denied = True

                    def client(prompt, batch):
                        first = batch[0]["id"]
                        calls.append(first)
                        if denied and first == failed_id:
                            raise LlmClientError("fixture", category="provider_response", status_code=status)
                        return self._valid_batch(proof, batch)

                    result = self._five_series_batches(proof, self.settings, client, checkpoint, warnings)
                    expected = ["0"] if failed_id == "0" else ["0", "60"]
                    self.assertEqual(calls, expected)
                    self.assertEqual(len(result), 0 if failed_id == "0" else (60 if proof else 1))
                    self.assertIn(f"HTTP {status}", warnings[0])
                    self.assertIn("停止后续请求", warnings[0])
                    self.assertIn("核对密钥或模型权限", warnings[0])
                    denied = False
                    warnings.clear()
                    calls.clear()
                    result = self._five_series_batches(proof, self.settings, client, checkpoint, warnings)
                    self.assertEqual(calls, (["0"] if failed_id == "0" else []) + ["60", "120", "180", "240"])
                    self.assertEqual(len(result), 241 if proof else 5)
                    self.assertEqual(warnings, [])

    def test_auth_failure_drains_inflight_success_before_retry_without_new_admission(self):
        from maw.ai_batches import BatchPolicy

        original_scheduler = review.ai_batches.run_batches
        settings = replace(self.settings, batches=BatchPolicy(limit=2))
        for proof in (True, False):
            with self.subTest(proof=proof):
                checkpoint, warnings, calls = {}, [], []
                gate, fatal_observed = threading.Barrier(2, timeout=5), threading.Event()

                def client(prompt, batch):
                    first = batch[0]["id"]
                    calls.append(first)
                    gate.wait()
                    if first == "0":
                        raise LlmClientError("fixture", category="provider_response", status_code=401)
                    self.assertTrue(fatal_observed.wait(5), "scheduler did not observe the fatal error")
                    return self._valid_batch(proof, batch)

                def observed(*args, **kwargs):
                    predicate = kwargs["recover"]

                    def recover(error):
                        result = predicate(error)
                        if isinstance(error, LlmClientError) and error.status_code == 401 and not result:
                            fatal_observed.set()
                        return result

                    return original_scheduler(*args, **{**kwargs, "recover": recover})

                with patch.object(review.ai_batches, "run_batches", side_effect=observed):
                    result = self._five_series_batches(proof, settings, client, checkpoint, warnings)
                self.assertCountEqual(calls, ["0", "60"])
                self.assertEqual(len(result), 60 if proof else 1)
                self.assertIn("HTTP 401", warnings[0])
                self.assertIn(1, checkpoint)
                self.assertNotIn(0, checkpoint)
                calls.clear()
                warnings.clear()

                def retry(prompt, batch):
                    calls.append(batch[0]["id"])
                    return self._valid_batch(proof, batch)

                result = self._five_series_batches(proof, self.settings, retry, checkpoint, warnings)
                self.assertEqual(calls, ["0", "120", "180", "240"])
                self.assertEqual(len(result), 241 if proof else 5)
                self.assertEqual(warnings, [])

    def test_rate_limit_and_transient_batch_errors_remain_recoverable_but_cancel_propagates(self):
        for proof in (True, False):
            for error in (LlmClientError("rate", status_code=429), LlmClientError("server", status_code=500),
                          TimeoutError(), LlmClientError("cancel", category="cancelled")):
                with self.subTest(proof=proof, error=error):
                    checkpoint, warnings, calls = {}, [], []

                    def client(prompt, batch):
                        calls.append(batch[0]["id"])
                        if batch[0]["id"] == "0":
                            raise error
                        return self._valid_batch(proof, batch)

                    if isinstance(error, LlmClientError) and error.category == "cancelled":
                        with self.assertRaises(LlmClientError):
                            self._five_series_batches(proof, self.settings, client, checkpoint, warnings)
                        self.assertEqual(calls, ["0"])
                        self.assertEqual(warnings, [])
                    else:
                        result = self._five_series_batches(proof, self.settings, client, checkpoint, warnings)
                        self.assertEqual(calls, ["0", "60", "120", "180", "240"])
                        self.assertEqual(len(result), 181 if proof else 4)
                        self.assertIn("4/5", warnings[0])
                        self.assertNotIn("服务授权失败", warnings[0])

    def test_cancel_before_target_resolves_delivery(self):
        api = LauncherApi()
        api.pump = Mock()
        task = Mock()
        task.cancel = threading.Event()
        task.cancel.set()
        target = Mock()
        future = Future()
        api._start_background(task, "worker", "cancel_event", target, (), stage="admitted", delivery=future)
        self.assertIsNone(future.result(timeout=3))
        target.assert_not_called()
