import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Event
from unittest import TestCase
from unittest.mock import patch

from maw.asr_consensus import RecognitionPlan, reconcile, run_multiple
from maw.gui_web import LauncherApi, LauncherPaths, PreflightError, _recognition_plan, _request_from_payload, _with_recognition_words
from maw.gui_workflow import TranscriptionCancelledError, TranscriptionRequest, TranscriptionResult
from maw.launcher_task_workflow import ManagedOutput
from maw.postprocess_io import read_project, render_srt
from maw.project_io import serialize_mosp
from maw.project_tracks import get_main_track, make_project
from maw.task_ledger import TaskLedger


def project(*items):
    return make_project([{"id": f"cue-{i}", "start": start, "end": end, "text": text}
                         for i, (start, end, text) in enumerate(items)], project_fields={"media": "source.wav"})


def judge(settings, system, rows, **kwargs):
    return {"groups": [{"source_ids": [row["id"]], "text": "2"} for row in rows]}


class MultiAsrTests(TestCase):
    def compare(self, *sources, complete=judge):
        return reconcile(sources, ["A", "B", "C"][:len(sources)], True, ("视频",), Event(), lambda x: None,
                         complete=complete)

    def test_only_disagreements_leave_the_host_and_reflow_uses_original_timing(self):
        calls = []

        def choose(settings, prompt, rows, **kwargs):
            self.assertIn("视频", prompt)
            self.assertEqual(rows, [{"id": "d1", "choices": {"1": "这个\n视屏好", "2": "这个视频好"}}])
            calls.append(1)
            return judge(settings, prompt, rows)

        first = project((0, 1200, "绝密"), (1200, 2100, "这个"), (2100, 3300, "视屏好"))
        second = project((50, 1250, "绝密。"), (1250, 3400, "这个视频好"))
        draft, report, failed = self.compare(first, second, complete=choose)
        self.assertEqual(calls, [1])
        self.assertFalse(failed)
        self.assertNotIn("绝密", report)
        self.assertEqual(get_main_track(draft)["segments"][-1]["text"], "视频好")
        self.assertEqual(get_main_track(draft)["segments"][-1]["start"], 2100)
        self.assertEqual(get_main_track(first)["segments"][-1]["text"], "视屏好")

    def test_protect_numbers_missing_spans_and_untrusted_html(self):
        a = project((0, 800, "价格 10 元"), (900, 1800, "不发送"), (2000, 2500, "原句"))
        b = project((0, 830, "价格 100 元"), (901, 1850, "发送"), (3000, 4100, "<script>alert(1)</script>"))
        draft, report, _ = self.compare(a, b)
        self.assertEqual(get_main_track(draft), get_main_track(a))
        self.assertEqual(len(draft["markers"]["items"]), 4)
        self.assertNotIn("<script>", report)
        self.assertIn("&lt;script&gt;", report)

    def test_ambiguous_malformed_or_unavailable_referee_cannot_write(self):
        a, b = project((100, 900, "原文")), project((100, 900, "候选"))
        vote = {"source_ids": ["d1"], "text": "2"}
        for responses in ([vote, vote], [{**vote, "text": "改写"}], [{**vote, "source_ids": ["other"]}]):
            draft, _, _ = self.compare(a, b, complete=lambda *_args, **kw: {"groups": responses})
            self.assertEqual(get_main_track(draft), get_main_track(a))
            self.assertTrue(draft["markers"]["items"])

        def interrupted(*args, **kwargs):
            raise TimeoutError("sensitive detail")

        draft, report, failed = self.compare(a, b, complete=interrupted)
        self.assertTrue(failed)
        self.assertNotIn("sensitive", report)
        self.assertEqual(get_main_track(draft), get_main_track(a))
        self.assertEqual(self.compare(a, a, complete=interrupted)[2], False)

    def test_facts_and_small_overlaps_remain_reviewable_even_when_referee_selects_an_option(self):
        for before, after in [("三百元", "三千元"), ("2 ms", "2 s"), ("第一期", "第二期"),
                              ("10 MB", "10 Mb"), ("We can’t", "We can"), ("版本 v1.0", "版本 v1.1")]:
            with self.subTest(before=before):
                a, b = project((100, 900, before)), project((100, 930, after))
                draft, report, _ = self.compare(a, b)
                self.assertEqual(get_main_track(a), get_main_track(draft))
                self.assertIn("数字、单位或否定词", report)
                self.assertIn("LLM 建议 2", report)
                self.assertEqual(draft["markers"]["items"][0]["review"]["status"], "pending")
        a, b = project((100, 3000, "这是一整句")), project((400, 650, "这一"))
        draft, report, _ = self.compare(a, b)
        self.assertEqual(get_main_track(a), get_main_track(draft))
        self.assertIn("断句或时间范围不匹配", report)

    def test_primary_words_remain_private_and_file_takes_precedence(self):
        from maw.gui_config import provider_by_id

        qwen = provider_by_id("qwen")
        with TemporaryDirectory() as tmp:
            media, env = Path(tmp) / "source.wav", Path(tmp) / "unused.env"
            media.touch()
            payload = {"providerId": "qwen", "modelId": qwen.models[0].id, "apiKey": "test-example-only",
                       "mediaPath": str(media), "srtPath": str(media.with_suffix(".srt")),
                       "qwenAudioHotwords": "单独词", "multiAsr": {"hotwords": "共享词、MAW", "confirmed": True,
                       "models": [{"providerId": "qwen", "modelId": qwen.models[1].id}], "referee": "off"}}
            with patch("maw.gui_web.api_key_error_code", return_value=""):
                primary = _request_from_payload(payload, env)
                plan = _recognition_plan(payload, primary, env)
            self.assertEqual(primary.qwen_audio_hotwords, "单独词\n共享词\nMAW")
            self.assertEqual(plan.alternatives[0].qwen_audio_hotwords, "共享词\nMAW")
            self.assertEqual(plan.hotwords, ("共享词", "MAW"))
            self.assertEqual(payload["qwenAudioHotwords"], "单独词")
            file_mode = {**payload, "qwenAudioHotwordsMode": "file"}
            self.assertEqual(_with_recognition_words(file_mode, qwen, qwen.models[0], ["共享词"]), file_mode)

    def test_validate_before_start_and_isolate_credentials(self):
        with TemporaryDirectory() as tmp:
            media, env = Path(tmp) / "source.wav", Path(tmp) / "unused.env"
            media.touch()
            primary = TranscriptionRequest(media, media.with_suffix(".srt"), api_key="primary")
            more = {"confirmed": True, "models": [{"providerId": "bcut", "modelId": "unknown"}],
                    "referee": "off", "hotwords": "Moy、MAW,Moy"}
            payload = {"multiAsr": more, "apiKey": "primary", "providerId": "qwen"}
            for bad in (more, {**more, "confirmed": False}, {**more, "models": []}):
                with self.assertRaises(PreflightError):
                    _recognition_plan({"multiAsr": bad}, primary, env)
            from maw.gui_config import provider_by_id
            more["models"][0]["modelId"] = provider_by_id("bcut").models[0].id
            plan = _recognition_plan(payload, primary, env)
            self.assertEqual(plan.alternatives[0].api_key, "")
            self.assertEqual(plan.hotwords, ("Moy", "MAW"))
            more["models"] *= 2
            with self.assertRaises(PreflightError):
                _recognition_plan(payload, primary, env)

    def test_unknown_primary_never_falls_back_and_saved_endpoint_matches_launcher(self):
        from maw.gui_config import provider_by_id
        from maw.gui_web import saved_recognition_request

        with TemporaryDirectory() as tmp:
            media, env = Path(tmp) / "source.wav", Path(tmp) / "prefs.txt"
            media.touch()
            output = media.with_suffix(".srt")
            primary = {"mediaPath": str(media), "srtPath": str(output), "multiAsr": {"confirmed": True}}
            for provider, model in (("qwen", "unknown"), ("unknown", provider_by_id("qwen").models[0].id)):
                with self.assertRaisesRegex(PreflightError, "基准转写模型不可用"):
                    _request_from_payload(dict(primary, providerId=provider, modelId=model), env)
            env.write_text("MAW_OPENAI_ASR_BASE_URL=http://127.0.0.1:1111/v1\nMAW_OPENAI_ASR_MODEL=old\n", encoding="utf-8")
            endpoint = "http://127.0.0.1:2222/v1"
            with patch.dict(os.environ, {"MAW_OPENAI_ASR_MODEL": "local-asr",
                                         "MAW_OPENAI_ASR_BASE_URL": endpoint,
                                         "MAW_OPENAI_ASR_API_KEY": "local-fixture"}):
                for shared in (None, {"providerId": "qwen", "openaiBaseUrl": "http://127.0.0.1:3333/v1"}):
                    saved = saved_recognition_request("openai", "custom-asr", env, media=media,
                                                      output=output, shared=shared)
                    self.assertEqual((saved.base_url, saved.model), (endpoint, "local-asr"))

    def test_parallel_recognition_group_commit_and_recovery(self):
        with TemporaryDirectory() as tmp:
            home = Path(tmp).resolve()
            media = home / "source.wav"
            media.write_bytes(b"audio")
            primary = TranscriptionRequest(media, home / "film.srt", provider="local")
            plan = RecognitionPlan(tuple(TranscriptionRequest(media, home / "film.srt", provider=p)
                                         for p in ("soniox", "qwen")), True, ())
            barrier = Barrier(3)
            logs = []

            def recognize(source, **options):
                barrier.wait(timeout=5)
                if source.provider == "qwen":
                    raise RuntimeError("private")
                data = project((100, 800, "原文" if source.provider == "local" else "候选"))
                data["media"] = str(media)
                srt = source.srt_path
                path = srt.with_suffix(".mosp")
                path.write_text(serialize_mosp(data), "utf-8")
                srt.write_text(render_srt(data), "utf-8")
                return TranscriptionResult(srt, path, None)

            ledger = TaskLedger(home / "ledger")
            task = ledger.claim("transcription", media=(media,))
            try:
                managed = ManagedOutput.create(task, primary)
                def run(req, **options):
                    return run_multiple(req, plan, transcribe=recognize, emit=logs.append, **options)

                with patch("maw.asr_consensus._judge", side_effect=self.force_vote):
                    managed, result = managed.recognize(primary, run, multi_billable=True)
                self.assertNotIn("private", str(logs))
                self.assertTrue(result.incomplete)
                recovered, _, checkpoint = ManagedOutput.reopen(task)
                recovered.read_recognition(checkpoint)
                output = recovered.commit(result.json_path, result.srt_path)
                self.assertEqual(ledger.snapshot(task.id)["state"], "partial")
                self.assertIn("候选", Path(output["srtPath"]).read_text("utf-8"))
                self.assertIn("原文", Path(output["asrSubtitle1Path"]).read_text("utf-8"))
                self.assertTrue(Path(output["asrReportPath"]).is_file())
                for key in ("jsonPath", "asrSource1Path", "asrSource2Path"):
                    path = Path(output[key])
                    self.assertEqual((path.parent / read_project(path)["media"]).resolve(), media)
                self.assertNotIn("private", json.dumps(ledger.recent()))
            finally:
                task.close()

    def test_launcher_keeps_originals_smart_and_final_when_fixed_processing_follows(self):
        from maw.gui_config import provider_by_id

        home = Path(self.enterContext(TemporaryDirectory())).resolve()
        media, prefs = home / "source.wav", home / "fixture-prefs.txt"
        media.write_bytes(b"synthetic")
        prefs.write_text("", "utf-8")
        self.enterContext(patch.dict(os.environ, {
            "MAW_POSTPROCESS_CUSTOM_MODEL": "fixture", "MAW_POSTPROCESS_CUSTOM_API_KEY": "",
            "MAW_POSTPROCESS_CUSTOM_BASE_URL": "http://127.0.0.1:1/v1",
        }))
        self.enterContext(patch("maw.gui_web._sync_local_runtime_root"))
        ledger = TaskLedger(home / "ledger")
        api = LauncherApi(paths=LauncherPaths(home, prefs, home / "launcher.html"), task_ledger=ledger)
        self.addCleanup(api.shutdown)
        barrier = Barrier(2)
        requests, messages, events = [], [], []
        done = Event()

        def record(event):
            events.append(event)
            if event["type"] in ("done", "error"):
                done.set()

        def recognize(req, **kwargs):
            requests.append(req)
            barrier.wait(timeout=6)
            text = "达分奇" if req.provider == "qwen" else "达芬奇"
            data = project((100, 800, text), (1200, 1850, "一致原文"))
            data["media"] = str(media)
            path = req.srt_path.with_suffix(".mosp")
            path.write_text(serialize_mosp(data), "utf-8")
            req.srt_path.write_text(render_srt(data), "utf-8")
            return TranscriptionResult(req.srt_path, path, None)

        def referee(settings, prompt, cues, **kwargs):
            messages.append((settings.model, prompt, cues))
            return {"choices": [{"message": {"content": json.dumps(judge(settings, prompt, cues))}}]}

        payload = {
            "mediaPath": str(media), "srtPath": str(home / "output.srt"),
            "providerId": "qwen", "modelId": provider_by_id("qwen").models[0].id,
            "apiKey": "fixture-only", "generateKeyframes": False,
            "multiAsr": {"confirmed": True, "hotwords": "达芬奇", "referee": "custom",
                         "models": [{"providerId": "bcut", "modelId": provider_by_id("bcut").models[0].id}]},
            "autoPostprocess": {"enabled": True, "steps": [{"id": "replace", "enabled": True,
                                "replacements": [{"source": "达芬奇", "target": "DaVinci Resolve"}]}]},
        }
        with patch.object(api, "_emit", side_effect=record), patch("maw.gui_web.media_duration_seconds", return_value=2), \
                patch("maw.gui_web.run_transcription", side_effect=recognize), \
                patch("maw.postprocess_llm._request_completion", side_effect=referee):
            submitted = api.start_transcription(payload)
            self.assertTrue(submitted["ok"], submitted)
            worker = api.worker
            self.assertTrue(done.wait(16), [e["type"] for e in events])
            if worker:
                worker.join(timeout=5)
                self.assertFalse(worker.is_alive())
        last = next(e for e in events if e["type"] in ("done", "error"))
        self.assertEqual(last["type"], "done", last)
        self.assertEqual(last["taskState"], "succeeded")
        self.assertEqual(len(requests), 2)
        self.assertTrue(all(r.postprocess_plan is None for r in requests))
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0][0], "fixture")
        self.assertIn("达芬奇", messages[0][1])
        self.assertNotIn("一致原文", str(messages))
        output = last["result"]
        self.assertTrue(Path(output["asrReportPath"]).is_file())
        for role, expected in [("asrSource1Path", "达分奇"), ("asrSource2Path", "达芬奇"),
                               ("asrSmartPath", "达芬奇"), ("jsonPath", "DaVinci Resolve")]:
            path = Path(output[role])
            data = read_project(path)
            self.assertEqual(get_main_track(data)["segments"][0]["text"], expected)
            self.assertEqual((path.parent / data["media"]).resolve(), media)
            self.assertIn(expected, path.with_suffix(".srt").read_text("utf-8"))
        self.assertEqual(ledger.snapshot(submitted["taskId"])["state"], "succeeded")

    @staticmethod
    def force_vote(rows, *_args):
        rows[0]["decision"] = "2"
        return True

    def test_cancelled_never_sends_to_referee(self):
        cancel = Event()
        cancel.set()
        with self.assertRaises(TranscriptionCancelledError):
            reconcile([project((0, 1000, text)) for text in ("a", "b")], ["A", "B"], True, (),
                      cancel, self.fail, complete=self.fail)
