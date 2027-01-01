"""单视频桥接、缓存代际与失败恢复。所有路径和扫描均隔离。"""

import json
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest.mock import patch

from maw.ffmpeg import FfmpegTools
from maw.gui_web import LauncherApi, LauncherPaths
from maw.gui_workflow import TranscriptionRequest
from maw.ocr_runtime import OCR_SMALL_MODEL_ID
from maw.task_ledger import TaskLedger
from maw.terms import ai_filter, service
from maw.terms.live import TermLive
from maw.terms.output_lock import lock_output


class VideoTermsTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.video = self.root / "clip.mp4"
        self.video.write_bytes(b"clip")
        self.paths = LauncherPaths(root=self.root, env_path=self.root / "missing", launcher_html=self.root / "launcher.html")
        self.setup_launcher()
        self.enterContext(patch("maw.gui_web.default_app_data_root", return_value=self.root))
        self.tools = FfmpegTools(ffmpeg=self.root / "ffmpeg", ffprobe=self.root / "ffprobe")
        self.enterContext(patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=self.tools))
        self.probe = self.enterContext(patch.object(service, "probe_video", return_value=SimpleNamespace(duration_ms=3000)))
        self.scanner = self.enterContext(patch.object(service, "run_ocr_scan_in_runtime", side_effect=self.scan))

    def setup_launcher(self, ledger=None):
        self.api = LauncherApi(paths=self.paths, window_getter=lambda: None, task_ledger=ledger)
        self.api._trusted_launcher_source = lambda: True
        self.runtime = SimpleNamespace(ready=True, path=self.root / "runtime", detail="not installed")
        self.enterContext(patch.object(self.api, "_ocr_runtime_status", return_value=self.runtime))
        self.enterContext(patch.object(self.api.pump, "start"))
        self.emit = self.enterContext(patch.object(self.api, "_emit"))

    def scan(self, video, **args):
        self.assertTrue(args["offline_only"])
        self.assertEqual(args["ffmpeg_path"], self.tools.ffmpeg)
        self.assertEqual(args["runtime_root"], self.runtime.path)
        frame = "frame-000000000000.jpg"
        (args["frames_dir"] / frame).write_bytes(b"\xff\xd8evidence")
        total = min(3, args["max_frames"])
        args["on_status"]("ocr_scan_frame", {"current": 1, "total": total})
        return {
            "durationMs": 3000, "fps": 1.0, "framesTotal": total, "framesFailed": 1,
            "framesPlanned": 3, "framesScanned": total - 1, "framesSkippedDuplicate": 0,
            "sampledThroughMs": (total - 1) * 1000, "truncated": total < 3,
            "blocksTotal": 1, "blocksRecognized": 1,
            "blocks": [{"text": "前往星核城", "tMs": 0, "box": [0, 0, 80, 40], "score": .98, "frame": frame}],
        }

    def extract(self, **options):
        return self.api.run_ocr_terms({"mediaPath": str(self.video), **options})

    def manifest(self):
        return next((self.root / "ocr-terms").glob("*/ocr.json"))

    def test_background_scan_and_asr_have_independent_admission_and_cancellation(self):
        self.setup_launcher(TaskLedger(self.root / "tasks"))
        started, release = Event(), Event()

        def pause(video, **args):
            started.set()
            self.assertTrue(release.wait(8))
            args["cancel_event"].next_poll = 0
            return self.scan(video, **args)

        self.scanner.side_effect = pause
        request = TranscriptionRequest(self.video, self.root / "clip.srt", provider="qwen")
        with ThreadPoolExecutor(1) as pool:
            future = pool.submit(self.extract, operationId="scan")
            try:
                self.assertTrue(started.wait(5))
                scan, = self.api.get_background_tasks()["tasks"]
                self.assertEqual((scan["kind"], scan["mediaName"], scan["state"]), ("ocr-terms", "clip.mp4", "running"))
                self.assertFalse(self.api.cancel_media_tool({"operationId": "older"})["cancelling"])
                with (patch("maw.gui_web._request_from_payload", return_value=request),
                      patch("maw.gui_web._frozen_ffmpeg_preflight", return_value=None),
                      patch.object(self.api, "_start_background", side_effect=lambda task, *a, **kw: {"taskId": task.id}) as start):
                    response = self.api.start_transcription({})
                self.assertTrue(response["ok"], response)
                asr = start.call_args.args[0]
                self.addCleanup(asr.close)
                self.assertEqual({t["taskId"] for t in self.api.get_background_tasks()["tasks"]}, {asr.id, scan["taskId"]})
                self.assertTrue(self.api.cancel_background_task({"taskId": scan["taskId"]})["cancelling"])
                self.assertFalse(asr.cancel.is_set())
            finally:
                release.set()
            self.assertEqual(future.result()["code"], "media_tool_cancelled")
        self.assertEqual(self.api._term_ledger.snapshot(scan["taskId"])["state"], "cancelled")
        self.scanner.side_effect = self.scan
        result = self.extract()
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.api._term_ledger.snapshot(result["taskId"])["state"], "partial")
        self.assertTrue(self.extract(cacheOnly=True)["cacheHit"])
        self.assertEqual(len(self.api._term_ledger.recent()), 2)

    def test_json_must_be_complete_unique_and_cover_the_entire_batch(self):
        rows = [dict(id=1, word="前往星港城", contexts=[]), dict(id=2, word="到了吗", contexts=[])]
        valid = '{"keep":[],"reject":[1,2],"additions":[]}'
        wrapped = "<think>" + valid + "</think>\n```json\n" + valid + "\n```"
        self.assertEqual(len(ai_filter._parse_video(wrapped, rows, [])), 2)
        for broken in (valid[:-1], valid + valid, "<think>" + valid,
                       valid.replace('"keep":[]', '"keep":[],"keep":[]'),
                       *(valid.replace("[1,2]", x) for x in ("[1]", "[1,1]", "[1,3]", "[true,2]"))):
            with self.subTest(broken=broken), self.assertRaises(ai_filter._ProtocolError):
                ai_filter._parse_video(broken, rows, [])

    def test_template_word_and_kept_title_both_use_full_raw_context(self):
        rows = [
            dict(id=1, word="道具：风铃草", contexts=["获得道具：风铃草"]),
            dict(id=2, word="暮光航线", contexts=["我在玩《暮光航线》，里面有个叫霜鸦的怪物。"]),
        ]
        answer = dict(keep=[dict(id=2, type="其他专名", reason="作品")], reject=[1], additions=[
            dict(id=1, word="风铃草", type="道具", reason="道具名"),
            dict(id=2, word="霜鸦", type="人物", reason="怪物名"),
        ])
        added = []
        ai_filter._parse_video(json.dumps(answer), rows, added)
        self.assertEqual([p["source"] for p in added], [r["contexts"][0] for r in rows])
        answer["additions"][0]["word"] = 1
        with self.assertRaises(ai_filter._ProtocolError):
            ai_filter._parse_video(json.dumps(answer), rows, [])

    def test_nickname_counts_exclude_embedded_hits_but_preserve_independent_mentions(self):
        from maw.terms.aggregate import apply_ai_additions

        texts = ["莱恩斯·诺瓦。", "莱恩斯在等你", "请你带路莱恩，快出发吧！", "莱恩斯，莱恩！"]
        blocks = [dict(text=text, tMs=i * 10000, box=[0, 0, 90, 25], score=.98, frame=f"{i}.jpg")
                  for i, text in enumerate(texts)]
        candidates = [dict(word=name, ai={"verdict": "keep"}) for name in ("莱恩斯", texts[2])]
        rows = [dict(id=1, word="莱恩斯", contexts=[*texts[:3], texts[2]])]
        answer = dict(keep=[dict(id=1, type="人物", reason="人名")], reject=[], additions=[
            dict(id=1, word="莱恩", type="人物", reason="称呼"),
        ])
        proposals = []
        ai_filter._parse_video(json.dumps(answer), rows, proposals)
        self.assertEqual([p["source"] for p in proposals], texts[:3])
        short, = apply_ai_additions(candidates, proposals, blocks, 1, separate_nested=True)
        self.assertEqual(short["aiAddition"]["sources"], [texts[2]])
        self.assertEqual((short["rawBlockHits"], short["eventCount"]), (2, 2))
        self.assertEqual([e["startMs"] for e in short["events"]], [20000, 30000])
        self.assertFalse(apply_ai_additions(candidates, proposals[:2], blocks, 1, separate_nested=True))
        longer = dict(word="莱恩斯", source=texts[1], type="人物", reason="称呼")
        both = apply_ai_additions([], [*proposals, longer], blocks, 1, separate_nested=True)
        self.assertEqual({item["word"]: item["eventCount"] for item in both}, {"莱恩斯": 3, "莱恩": 2})

    def test_short_names_only_from_explicit_labels_and_exact_source(self):
        rows = [dict(id=1, word="我在玩星海传说，里面有个叫霜鸦的怪物", contexts=[])]
        for reason, expected in [("作品名星海传说", ["星海传说"]), ("角色名：霜鸦", ["霜鸦"]),
                                 ("人名霜雪", []), ("有人说霜鸦", [])]:
            proposed = []
            answer = dict(keep=[dict(id=1, type="其他专名", reason=reason)], reject=[], additions=[])
            parsed = ai_filter._parse_video(json.dumps(answer), rows, proposed)
            self.assertEqual(parsed[rows[0]["word"]]["verdict"], "reject" if expected else "keep")
            self.assertEqual([a["word"] for a in proposed], expected)

    def test_parallel_batches_resume_gaps_without_resending_validated_rows(self):
        settings = SimpleNamespace(provider_id="example", model="test", base_url="demo", reasoning_mode="low")
        checkpoint = ai_filter.FilterCheckpoint()
        inputs = [dict(word=f"第{i}个星港城", score=8, contexts=["前往星港城"], reasons=[dict(key="length")])
                  for i in range(1, 5)]
        options = dict(batch_size=1, extract_phrases=True, checkpoint=checkpoint)
        ready = Event()
        calls = []
        progress = []

        def respond(prompt, rows):
            number = rows[0]["id"]
            self.assertEqual(set(rows[0]), {"id", "word", "contexts", "score"})
            calls.append(number)
            if number == 1 and calls.count(1) == 1:
                self.assertTrue(ready.wait(3))
                raise ai_filter.LlmClientError("test failure", category="network")
            if number == 2:
                ready.set()
            return json.dumps(dict(keep=[], reject=[number], additions=[
                dict(id=number, word="星港城", type="地名", reason=str(number))]))

        with self.assertRaises(ai_filter.LlmClientError):
            ai_filter.filter_candidates(inputs, settings, complete=respond, parallelism=2,
                                        on_progress=lambda n, total: progress.append(n), **options)
        saved = set(checkpoint.additions)
        self.assertIn(2, saved)
        self.assertNotIn(1, saved)
        self.assertEqual(progress[-1], len(saved))
        added = []
        result = ai_filter.filter_candidates(inputs, settings, complete=respond, additions=added, **options)
        self.assertEqual(len(result), 4)
        self.assertEqual(sorted(calls), [1, 1, 2, 3, 4])
        self.assertEqual([a["reason"] for a in added], ["1", "2", "3", "4"])

    def test_parallel_limit_and_throttling(self):
        settings = SimpleNamespace()
        terms = [dict(word="甲"), dict(word="乙")]
        calls = []

        def respond(prompt, rows):
            number = rows[0]["id"]
            calls.append(number)
            if number == 1 and calls.count(1) == 1:
                raise ai_filter.LlmClientError("limited", status_code=429)
            return json.dumps(dict(keep=[], reject=[number], additions=[]))

        for invalid in (True, 0, 11, 1.5):
            with self.assertRaises(ValueError):
                ai_filter.filter_candidates(terms, settings, parallelism=invalid, complete=respond)
        with patch("maw.terms.ai_filter.Event") as timer:
            timer.return_value.wait.return_value = False
            result = ai_filter.filter_candidates(terms, settings, batch_size=1, extract_phrases=True,
                                                 parallelism=5, complete=respond)
        self.assertEqual(len(result), 2)
        self.assertEqual(sorted(calls), [1, 1, 2])

    def test_live_preview_streams_are_isolated_and_retry_discards_unverified_words(self):
        live = TermLive("example")
        a, b = live.begin(1), live.begin(2)
        a.batch(1, 2, 1, [dict(id=1, word="星岛", contexts=["星岛上的霜鸦"])])
        b.batch(2, 2, 1, [dict(id=2, word="白月城", contexts=[])])
        a.delta("reasoning", '{"keep":[{"id":1}]}')
        b.delta("content", '{"keep":[{"id":2},')
        self.assertEqual([s["preview"] for s in live.read()["streams"]], [[], ["白月城"]])
        a.delta("content", '{"keep":[{"id":1}],"reject":[],"additions":[{"id":1,"word":"霜')
        self.assertEqual(live.read()["preview"], ["星岛"])
        a.delta("content", '鸦"},{"id":1,"word":"虚构"},{"id":2,"word":"星岛"}')
        self.assertEqual(live.read()["preview"], ["星岛", "霜鸦"])
        live.finish(2, {"白月城":{"verdict":"keep"}}, [])
        a.batch(1, 2, 2)
        self.assertEqual(live.read()["verified"], ["白月城"])
        self.assertEqual(live.read()["preview"], [])

    def test_partial_ai_resumes_only_matching_batches(self):
        self.setup_launcher(TaskLedger(self.root / "tasks"))
        sources = ["星港城" + chr(0x4E30 + i) * 6 for i in range(32)]

        def scan(video, **args):
            data = self.scan(video, **args)
            data["blocks"] = [{**data["blocks"][0], "text": text} for text in sources]
            data.update(blocksTotal=len(sources), blocksRecognized=len(sources), framesScanned=3, framesFailed=0)
            return data

        calls = []

        def respond(prompt, rows):
            first = rows[0]["id"]
            calls.append(first)
            if first == 31 and len(calls) <= 3:
                return '{"keep":[],"reject":[31,32],"additions":['
            return json.dumps({
                "keep": [], "reject": [r["id"] for r in rows],
                "additions": [dict(id=first, word="星港城", type="地名", reason="城市")] if first == 1 else [],
            })

        self.scanner.side_effect = scan
        values = dict(apiKey="fixture", model="demo", baseUrl="http://127.0.0.1:9", reasoningMode="default")
        self.enterContext(patch("maw.gui_web.is_llm_verified", return_value=True))
        self.enterContext(patch("maw.gui_web._postprocess_values", return_value=values))
        self.enterContext(patch("maw.terms.ai_filter._default_transport", return_value=respond))
        options = dict(aiProvider="deepseek", expectedModel="demo", expectedBaseUrl=values["baseUrl"])
        partial = self.extract(**options)
        self.assertEqual((partial["aiStatus"], partial["aiProcessed"], partial["aiTotal"]), ("partial", 30, 32))
        self.assertEqual(sum("ai" not in c for c in partial["candidates"]), 2)
        self.assertEqual([c["word"] for c in partial["candidates"] if c.get("aiAddition")], ["星港城"])
        self.assertEqual(self.api._term_ledger.snapshot(partial["taskId"])["state"], "partial")
        resumed = self.extract(cacheOnly=True, **options)
        self.assertEqual(resumed["aiStatus"], "done")
        self.assertEqual(self.api._term_ledger.snapshot(resumed["taskId"])["state"], "succeeded")
        self.assertTrue(all("ai" in c for c in resumed["candidates"]))
        self.assertEqual([c["word"] for c in resumed["candidates"] if c.get("aiAddition")], ["星港城"])
        self.assertEqual(calls, [1, 31, 31, 31])
        calls.clear()
        self.assertEqual(self.extract(cacheOnly=True, **options)["aiStatus"], "partial")
        values["model"] = options["expectedModel"] = "different"
        self.assertEqual(self.extract(cacheOnly=True, **options)["aiStatus"], "done")
        self.assertEqual(calls, [1, 31, 31, 1, 31])
        self.assertEqual(self.scanner.call_count, 1)

    def test_ai_splits_sentences_with_grounded_evidence_and_retries_from_cache(self):
        sources = ["洛米娜，请把地图拿给我", "在星岛的故事中还有一位叫雾姬的船长"]

        def scan(video, **args):
            data = self.scan(video, **args)
            data["blocks"] = [{**data["blocks"][0], "text": text} for text in sources]
            data.update(blocksTotal=2, blocksRecognized=2)
            return data

        def respond(prompt, rows):
            self.assertIn("每句话可含多个专名", prompt)
            self.assertNotIn("frame-", json.dumps(rows))
            self.assertNotIn("clip.mp4", json.dumps(rows))
            return json.dumps({
                "keep": [], "reject": [r["id"] for r in rows],
                "additions": [dict(word=word, id=next(r["id"] for r in rows if r["word"] == sources[i]),
                                   type="人物", reason="人名")
                              for i, word in [(0, "洛米娜"), (1, "星岛"), (1, "雾姬"), (0, "虚构人名")]],
            })

        self.scanner.side_effect = scan
        model = dict(aiProvider="deepseek", expectedModel="demo", expectedBaseUrl="http://127.0.0.1:9")
        values = dict(apiKey="fixture", model=model["expectedModel"], baseUrl=model["expectedBaseUrl"],
                      reasoningMode="default")
        self.enterContext(patch("maw.gui_web.is_llm_verified", return_value=True))
        self.enterContext(patch("maw.gui_web._postprocess_values", return_value=values))
        transport = self.enterContext(patch("maw.terms.ai_filter._default_transport", return_value=respond))
        stale = self.extract(**{**model, "expectedModel": "other"})
        self.assertEqual(stale["code"], "llm_config_changed")
        transport.assert_not_called()
        result = self.extract(**model)
        self.assertEqual(result["aiStatus"], "done")
        added = {c["word"]: c for c in result["candidates"] if c.get("aiAddition")}
        self.assertEqual(set(added), {"洛米娜", "星岛", "雾姬"})
        self.assertEqual(added["雾姬"]["events"][0]["evidence"][0]["sourceText"], sources[1])
        self.assertFalse(any(c["recommended"] for c in result["candidates"]))
        transport.return_value = lambda *_: "{}"
        local = self.extract(**model, cacheOnly=True)
        self.assertEqual(local["aiStatus"], "failed")
        self.assertTrue(local["cacheHit"])
        self.assertEqual(self.extract(cacheOnly=True)["aiStatus"], "off")
        self.assertEqual(transport.call_count, 2)
        self.assertEqual(self.scanner.call_count, 1)

    def test_storage_picker_only_changes_future_scans(self):
        self.enterContext(patch("maw.gui_web._postprocess_provider_payloads", return_value=[]))
        base = self.root / "chosen"
        base.mkdir()
        original = self.api.get_ocr_term_options()["cacheRoot"]
        self.assertEqual(self.extract(cacheRoot=str(base))["code"], "ocr_terms_location_changed")
        self.assertTrue(self.extract()["ok"])
        with patch("maw.gui_web._folder_dialog", return_value=(str(base),)):
            chosen = self.api.get_ocr_term_options({"action": "choose"})
        self.assertEqual(Path(chosen["cacheRoot"]), base / "ocr-terms")
        self.assertFalse(self.extract()["cacheHit"])
        self.assertTrue(next((base / "ocr-terms").glob("*/ocr.json")).is_file())
        self.assertEqual(self.api.get_ocr_term_options({"action": "reset"})["cacheRoot"], original)
        self.assertTrue(self.extract()["cacheHit"])

    def test_review_changes_rescore_without_ocr_or_probe(self):
        first = self.extract(maxFrames=2)
        self.assertTrue(first["ok"], first)
        self.assertFalse(first["cacheHit"])
        self.assertEqual(first["scan"]["framesFailed"], 1)
        self.assertTrue(first["scan"]["truncated"])
        self.assertFalse(first["candidates"][0]["recommended"])
        self.emit.assert_any_call({"type": "ocr_terms_status", "key": "ocr_scan_frame", "current": 1, "total": 2})
        second = self.extract(maxFrames=2, minScore=0, topic="另一个专题")
        self.assertTrue(second["cacheHit"])
        self.assertEqual(second["generation"], first["generation"])
        term = second["candidates"][0]
        self.assertEqual(term["word"], "星核城")
        self.assertTrue(term["recommended"])
        self.assertTrue(term["events"][0]["evidence"])
        self.assertNotIn(str(self.root), json.dumps(second, ensure_ascii=False))
        self.assertEqual((self.scanner.call_count, self.probe.call_count), (1, 1))

    def test_explicit_rescan_required_on_mismatch(self):
        original = self.extract()
        for change in ({"modelId": OCR_SMALL_MODEL_ID}, {"fps": .5}, {"regionMode": "bottom30"}, {"maxFrames": 2}):
            with self.subTest(change=change):
                self.assertEqual(self.extract(**change)["code"], "ocr_terms_rescan_required")
        metadata = self.video.stat()
        self.video.write_bytes(b"edit")
        os.utime(self.video, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        self.assertEqual(self.extract()["code"], "ocr_terms_rescan_required")
        self.assertEqual(self.scanner.call_count, 1)
        updated = self.extract(rescan=True, modelId=OCR_SMALL_MODEL_ID)
        self.assertNotEqual(updated["generation"], original["generation"])
        self.assertTrue(self.extract(modelId=OCR_SMALL_MODEL_ID)["cacheHit"])
        self.assertEqual(self.scanner.call_count, 2)

    def test_same_name_independent_caches(self):
        other = self.root / "other" / self.video.name
        other.parent.mkdir()
        other.write_bytes(self.video.read_bytes())
        first = self.extract()
        second = self.extract(mediaPath=str(other))
        self.assertNotEqual(first["sourceId"], second["sourceId"])
        self.assertTrue(self.extract()["cacheHit"])
        self.assertEqual(self.scanner.call_count, 2)

    def test_reject_corrupt_manifest_and_missing_or_changed_evidence(self):
        self.extract()
        manifest = self.manifest()
        original = manifest.read_bytes()
        data = json.loads(original)
        frame = manifest.parent / data["framesDirectory"] / data["blocks"][0]["frame"]
        for damaged in (b"{", original.replace(b"frame-000000000000.jpg", b"../outside.jpg"),
                        original.replace(b'"frames/run-', b'"../frames/run-')):
            manifest.write_bytes(damaged)
            self.assertEqual(self.extract()["code"], "ocr_terms_rescan_required")
        manifest.write_bytes(original)
        frame.write_bytes(b"overlaid")
        self.assertEqual(self.extract()["code"], "ocr_terms_rescan_required")
        frame.rename(frame.with_suffix(".missing"))
        self.assertEqual(self.extract()["code"], "ocr_terms_rescan_required")
        self.assertEqual(self.scanner.call_count, 1)
        self.assertTrue(self.extract(rescan=True)["ok"])

    def test_cancel_failure_and_competing_tasks_preserve_last_generation(self):
        first = self.extract()
        manifest = self.manifest()
        original = manifest.read_bytes()

        def interrupt(video, **kwargs):
            self.assertEqual(self.extract()["code"], "media_tool_busy")
            self.assertTrue(self.api.cancel_media_tool()["cancelling"])
            return self.scan(video, **kwargs)

        self.scanner.side_effect = interrupt
        self.assertEqual(self.extract(rescan=True)["code"], "media_tool_cancelled")
        self.scanner.side_effect = RuntimeError("scanner failed")
        self.assertEqual(self.extract(rescan=True)["code"], "media_tool_failed")
        with lock_output(manifest.parent):
            self.assertFalse(self.extract()["ok"])
        self.assertEqual(manifest.read_bytes(), original)
        self.assertEqual(self.extract()["generation"], first["generation"])
        self.assertIsNone(self.api.media_tool_cancel_event)

    def test_cancel_or_write_failure_at_publication_preserves_only_previous_frames(self):
        first = self.extract()
        manifest = self.manifest()
        replace = os.replace

        def fail_index(source, destination):
            if destination == manifest:
                raise OSError("write failed")
            replace(source, destination)

        def cancel_after_move(source, destination):
            replace(source, destination)
            if destination.parent == manifest.parent / "frames":
                self.api.cancel_media_tool()

        for side_effect, code in ((fail_index, "media_tool_failed"), (cancel_after_move, "media_tool_cancelled")):
            with patch.object(os, "replace", side_effect=side_effect):
                self.assertEqual(self.extract(rescan=True)["code"], code)
            self.assertEqual([p.name for p in (manifest.parent / "frames").iterdir()], [first["generation"]])
            self.assertTrue(self.extract()["cacheHit"])

    def test_aggregate_cancellation_does_not_publish(self):
        def cancel_on_aggregate(event):
            if event.get("key") == "ocr_extract_candidates":
                self.api.cancel_media_tool()
        self.emit.side_effect = cancel_on_aggregate
        self.assertEqual(self.extract()["code"], "media_tool_cancelled")
        self.assertFalse(list((self.root / "ocr-terms").glob("*/ocr.json")))

    def test_only_verified_frames_from_current_generation_are_available(self):
        result = self.extract()
        request = {"sourceId": result["sourceId"], "generation": result["generation"],
                   "frame": "frame-000000000000.jpg"}
        get = self.api.get_ocr_term_frame
        self.assertTrue(get(request)["image"].startswith("data:image/jpeg;base64,"))
        for change in ({"sourceId": "wrong"}, {"generation": "stale"}, {"frame": "../ocr.json"}):
            self.assertFalse(get({**request, **change})["ok"])
        frame = next(self.manifest().parent.rglob("*.jpg"))
        frame.write_bytes(b"\xff\xd8changed")
        self.assertFalse(get(request)["ok"])
        self.assertTrue(self.extract(rescan=True)["ok"])
        self.assertFalse(get(request)["ok"])

    def _series_window(self, source):
        from maw.series_window import SeriesWindow

        self.enterContext(patch.object(self.api, "get_hotwords", return_value={"ok": True, "text": "", "revision": "fixture"}))
        self.enterContext(patch("maw.gui_web._postprocess_provider_payloads", return_value=[]))
        with patch("maw.series_window.default_app_data_root", return_value=self.root):
            window = SeriesWindow(self.api, {"mediaPath": str(self.video)}, "file:///series")
        window._window = SimpleNamespace(original_url="file:///series", real_url="file:///series",
                                         get_current_url=lambda: "file:///series")
        self.assertTrue(window.call("info", {})["ok"])
        window._load_source(source)
        return window

    def _series_record(self):
        source = self.root / "series.srt"
        source.write_text("1\n00:00:00,000 --> 00:00:01,000\n前往星核城\n", encoding="utf-8")
        window = self._series_window(source)
        window._options = {"title": "series", "topics": [], "global": False, "words": "",
                           "prompt": "", "revision": "fixture"}
        window._library_text = ""
        window._ocr = self.extract(minScore=0)
        self.assertTrue(window._ocr["ok"], window._ocr)
        window._frame = self.api._term_evidence
        terms = window._discover(None)["terms"]
        term = next(term for term in terms if term["pic"])
        term["g"] = "yes"
        reference = dict(term["pic"][0])
        window._save(complete=True)
        original = window.call("frame", {"frame": reference})
        self.assertTrue(original["ok"], original)
        return source, reference, original["image"]

    def test_series_cold_resume_restores_exact_evidence_without_new_scan(self):
        source, reference, original = self._series_record()
        for final in (False, True):
            self.setup_launcher()
            self.assertIsNone(self.api._term_evidence)
            window = self._series_window(source)
            resumed = window.call("resume", {"final": final})
            self.assertTrue(resumed["ok"], resumed)
            self.assertEqual(next(t for t in resumed["terms"] if t["pic"])["g"], "yes")
            with (patch.object(self.api, "_run_ocr_terms", side_effect=AssertionError),
                  patch.object(self.api, "get_ocr_term_frame", side_effect=AssertionError),
                  patch("maw.terms.ai_filter._default_transport", side_effect=AssertionError),
                  patch("maw.gui_web._postprocess_ffmpeg_tools", side_effect=AssertionError)):
                self.assertEqual(window.call("frame", {"frame": reference}), {"ok": True, "image": original})
                for changed in ({"frame": "frame-000000000001.jpg"}, {"sourceId": "different"}, {"generation": "run-old"}):
                    self.assertEqual(window.call("frame", {"frame": {**reference, **changed}}),
                                     {"ok": False, "code": "ocr_term_frame_unavailable"})
        self.assertEqual((self.scanner.call_count, self.probe.call_count), (1, 1))

    def test_cold_series_evidence_refuses_changed_media_frames_and_generation(self):
        source, reference, original = self._series_record()
        unavailable = {"ok": False, "code": "ocr_term_frame_unavailable"}

        def resume():
            self.setup_launcher()
            window = self._series_window(source)
            self.assertTrue(window.call("resume", {})["ok"])
            return window

        frame = next(self.manifest().parent.rglob("*.jpg"))
        original_frame = frame.read_bytes()
        frame.write_bytes(b"\xff\xd8changed")
        self.assertEqual(resume().call("frame", {"frame": reference}), unavailable)
        frame.write_bytes(original_frame)
        missing = frame.with_suffix(".missing")
        frame.rename(missing)
        self.assertEqual(resume().call("frame", {"frame": reference}), unavailable)
        missing.rename(frame)

        # The series key uses size/mtime, so a same-metadata replacement must
        # still be rejected by the cache's bound source content digest.
        metadata = self.video.stat()
        content = self.video.read_bytes()
        self.video.write_bytes(b"edit")
        os.utime(self.video, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        self.assertEqual(resume().call("frame", {"frame": reference}), unavailable)
        self.video.write_bytes(content)
        os.utime(self.video, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        window = resume()
        self.assertEqual(window.call("frame", {"frame": reference})["image"], original)
        self.assertEqual((self.scanner.call_count, self.probe.call_count), (1, 1))
        # An explicit rescan changes the current index; even an already
        # restored reader must not present the former generation as current.
        self.assertTrue(self.extract(rescan=True)["ok"])
        self.assertEqual(window.call("frame", {"frame": reference}), unavailable)
        self.assertEqual(resume().call("frame", {"frame": reference}), unavailable)
        self.assertEqual((self.scanner.call_count, self.probe.call_count), (2, 2))

    def test_restored_series_reader_rejects_video_replaced_after_first_frame(self):
        source, reference, original = self._series_record()
        unavailable = {"ok": False, "code": "ocr_term_frame_unavailable"}

        def restored():
            self.setup_launcher()
            window = self._series_window(source)
            self.assertTrue(window.call("resume", {})["ok"])
            self.assertEqual(window.call("frame", {"frame": reference})["image"], original)
            return window

        window = restored()
        metadata = self.video.stat()
        content = self.video.read_bytes()
        # POSIX ctime captures an in-place rewrite even with size/mtime preserved.
        # Windows may expose creation time instead; file replacement below is
        # the portable identity-change case.
        if os.name != "nt":
            self.video.write_bytes(b"edit")
            os.utime(self.video, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
            modified = self.video.stat()
            self.assertEqual((modified.st_size, modified.st_mtime_ns), (metadata.st_size, metadata.st_mtime_ns))
            self.assertNotEqual(modified.st_ctime_ns, metadata.st_ctime_ns)
            self.assertEqual(window.call("frame", {"frame": reference}), unavailable)
            self.video.write_bytes(content)
            os.utime(self.video, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
            window = restored()
            metadata = self.video.stat()

        other = self.video.with_name("replacement.mp4")
        other.write_bytes(b"edit")
        os.utime(other, ns=(metadata.st_atime_ns, metadata.st_mtime_ns))
        os.replace(other, self.video)
        replaced = self.video.stat()
        self.assertEqual((replaced.st_size, replaced.st_mtime_ns), (metadata.st_size, metadata.st_mtime_ns))
        self.assertNotEqual((replaced.st_dev, replaced.st_ino), (metadata.st_dev, metadata.st_ino))
        self.assertEqual(window.call("frame", {"frame": reference}), unavailable)
        self.assertEqual((self.scanner.call_count, self.probe.call_count), (1, 1))

    def test_cold_series_never_uses_foreign_host_evidence_even_if_saved_reference_is_changed(self):
        source, reference, _ = self._series_record()
        other = self.root / "other" / self.video.name
        other.parent.mkdir()
        other.write_bytes(self.video.read_bytes())
        self.setup_launcher()
        foreign = self.extract(mediaPath=str(other))
        self.assertTrue(foreign["ok"], foreign)
        window = self._series_window(source)
        resumed = window.call("resume", {})
        self.assertTrue(resumed["ok"], resumed)
        altered = {**reference, "sourceId": foreign["sourceId"], "generation": foreign["generation"]}
        # Even a reference already in the local editable record may not
        # access a different video's valid cache or the last host scan.
        terms = resumed["terms"]
        next(t for t in terms if t["pic"])["pic"] = [altered]
        self.assertTrue(window.call("draft", {"terms": terms, "topics": []})["ok"])
        self.assertTrue(window.call("resume", {})["ok"])
        unavailable = {"ok": False, "code": "ocr_term_frame_unavailable"}
        self.assertEqual(window.call("frame", {"frame": altered}), unavailable)
        # Also reject an unrelated reader captured from the host's last scan,
        # rather than trusting an edited reference that happens to match it.
        window._frame = self.api._term_evidence
        self.assertEqual(window.call("frame", {"frame": altered}), unavailable)
        self.assertEqual((self.scanner.call_count, self.probe.call_count), (2, 2))

    def test_untrusted_window_cannot_read_or_scan(self):
        self.api._trusted_launcher_source = lambda: False
        self.assertEqual(self.extract()["code"], "untrusted")
        self.assertEqual(self.api.get_ocr_term_frame({})["code"], "untrusted")
        self.scanner.assert_not_called()

    def test_reopening_a_missing_cache_cannot_start_a_new_scan(self):
        self.assertEqual(self.extract(cacheOnly=True)["code"], "ocr_terms_rescan_required")
        self.probe.assert_not_called()
        self.scanner.assert_not_called()

    def test_cold_cache_needs_neither_model_nor_ffmpeg(self):
        options = {"mediaPath": str(self.video)}
        self.enterContext(patch("maw.gui_web._postprocess_provider_payloads", return_value=[]))
        self.assertFalse(self.api.get_ocr_term_options(options)["hasCache"])
        original = self.extract(modelId=OCR_SMALL_MODEL_ID, maxFrames=2)
        self.setup_launcher()
        self.assertTrue(self.api.get_ocr_term_options(options)["hasCache"])
        with (patch.object(self.api, "_ocr_runtime_status", side_effect=AssertionError),
              patch("maw.gui_web._postprocess_ffmpeg_tools", side_effect=AssertionError)):
            cached = self.extract(cacheOnly=True)
            self.assertEqual(cached["modelId"], OCR_SMALL_MODEL_ID)
            self.assertEqual(cached["candidates"], original["candidates"])
            self.assertTrue(cached["cacheHit"])
            self.assertEqual(self.scanner.call_count, 1)

    def test_preview_pull_is_bounded_and_stream_resets_on_retry(self):
        live = self.api._term_live = TermLive("scan")
        live.scanning(self.root)
        marker = self.root / ".preview-request"
        with patch("maw.terms.live.time.monotonic", return_value=10) as clock:
            self.assertFalse(self.api.get_ocr_term_live({"operationId": "stale"})["ok"])
            self.assertFalse(marker.exists())
            self.api.get_ocr_term_live({"operationId": "scan"})
            self.assertTrue(marker.exists())
            marker.unlink()
            live.frame(100, "abc")
            self.assertEqual(live.read(), {})
            clock.return_value = 11
            self.assertEqual(live.read()["image"], "data:image/jpeg;base64,abc")
            live.read(False)
            self.assertFalse(marker.exists())
            live.scanning(None)
            live = live.begin(1)
            live.batch(1, 11, 1)
            live.delta("reasoning", "hidden")
            self.assertTrue(live.read()["receiving"])
            self.assertEqual(live.read()["text"], "")
            for chunk in ("<th", "ink>private", "</think>", "正文"):
                live.delta("content", chunk)
            self.assertEqual(live.read()["text"], "正文")
            self.assertEqual(live.read()["chunks"], 5)
            live.delta("content", "x" * 6000)
            self.assertEqual(len(live.read()["text"]), 4096)
            clock.return_value = 192
            self.assertTrue(live.stalled())
            live.batch(1, 11, 2)
            self.assertEqual(live.read()["attempt"], 2)
            self.assertEqual(live.read()["text"], "")
            self.assertFalse(live.stalled())

    def test_streams_before_validation_and_limits_low_effort_to_this_request(self):
        self.assertTrue(self.extract()["ok"])
        values = dict(apiKey="fixture", model="glm-5.3-flash", baseUrl="http://127.0.0.1:9", reasoningMode="auto")
        self.enterContext(patch("maw.gui_web.is_llm_verified", return_value=True))
        self.enterContext(patch("maw.gui_web._postprocess_values", return_value=values))
        modes = []

        def send(settings, prompt, rows, *, on_delta, **kwargs):
            modes.append(settings.reasoning_mode)
            on_delta("reasoning", "private")
            data = self.api.get_ocr_term_live({"operationId": "probe"})
            self.assertEqual((data["batch"], data["chunks"], data["text"]), (1, 1, ""))
            answer = json.dumps({"keep": [dict(id=row["id"], type="地名", reason="地名") for row in rows],
                                 "reject": [], "additions": []})
            on_delta("content", answer[:10])
            self.assertEqual(self.api.get_ocr_term_live({"operationId": "probe"})["text"], answer[:10])
            on_delta("content", answer[10:])
            return {"choices": [{"message": {"content": answer}}]}

        with patch("maw.terms.ai_filter._request_completion", side_effect=send):
            for low in (True, False):
                result = self.extract(cacheOnly=True, aiProvider="zhipu", operationId="probe", lowReasoning=low,
                                      expectedBaseUrl=values["baseUrl"], expectedModel=values["model"])
                self.assertEqual(result["aiStatus"], "done")
                self.assertFalse(self.api.get_ocr_term_live({"operationId": "probe"})["ok"])
        self.assertEqual(modes, ["low", "auto"])
        self.assertEqual(self.scanner.call_count, 1)

    def test_model_prepare_requires_trust_and_confirmation(self):
        with patch("maw.ocr_runtime.prepare_offline_ocr_model") as prepare:
            options = {"modelId": OCR_SMALL_MODEL_ID}
            self.assertFalse(self.api.prepare_ocr_term_model(options)["ok"])
            options["confirmed"] = True
            self.api._trusted_launcher_source = lambda: False
            self.assertFalse(self.api.prepare_ocr_term_model(options)["ok"])
            prepare.assert_not_called()
            self.api._trusted_launcher_source = lambda: True
            self.assertTrue(self.api.prepare_ocr_term_model(options)["ok"])
            prepare.assert_called_once()

    def test_preflight_and_retry(self):
        self.runtime.ready = False
        self.assertEqual(self.extract()["code"], "ocr_runtime_missing")
        self.runtime.ready = True
        self.assertFalse(self.extract(mediaPath=str(self.root / "absent.mp4"))["ok"])
        self.probe.return_value = None
        self.assertFalse(self.extract()["ok"])
        self.probe.return_value = SimpleNamespace(duration_ms=3000)
        for options in ({"maxFrames": -1}, {"fps": True}, {"rescan": "false"}, {"regionMode": "invalid"}):
            self.assertFalse(self.extract(**options)["ok"])
        self.scanner.assert_not_called()
        self.assertTrue(self.extract()["ok"])
