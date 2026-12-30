"""Offline contracts for the series workflow. Never use the live user library."""
import json
import tempfile
import threading
import unittest
from concurrent.futures import Future
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from maw import series_review as review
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
            terms = review.discover(self.project, [], {}, "", Mock(), "角色背景", threading.Event(), Mock())
        self.assertEqual([(t["n"], t["g"]) for t in terms], [("真希", "ask")])
        terms[0]["g"] = "yes"
        with patch("maw.series_review.complete_subtitle_groups", return_value={
            "groups": [{"source_ids": ["0"], "text": "这里真希出场了"}]}) as client:
            changes = review.proofread(self.project, terms, "", Mock(), threading.Event(), Mock())
        self.assertEqual(changes[0]["after"], "这里真希出场了")
        self.assertIn("珍惜", client.call_args.args[1])

    def test_parallel_sources_draft_restore_and_library_commit(self):
        gate = threading.Barrier(2, timeout=3)
        def asr(form, *, delivery):
            gate.wait()
            delivery.set_result({"jsonPath": str(self.source)})
            return {"ok": True, "taskId": "t"}
        def scan(_):
            gate.wait()
            return {"ok": True, "candidates": [{"word": "真希", "recommended": True, "events": []}],
                    "scan": {}, "generation": "test", "sourceId": "test"}
        self.host._start_transcription.side_effect = asr
        self.host.run_ocr_terms.side_effect = scan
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
