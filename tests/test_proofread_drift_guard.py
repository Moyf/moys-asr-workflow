"""Offline synthetic regressions for proofreading ID drift."""

import json
import tempfile
import unittest
from pathlib import Path

from maw.postprocess import LlmPostprocessRequest, OutputMode, PostprocessStepError, run_llm_postprocess
from maw.postprocess_llm import LlmClientError
from maw.postprocess_io import read_project, read_srt
from maw.proofread_guard import review_signals
from maw.postprocess_llm_diagnostics import LlmFailureTrace, record_raw_response
from tests.compact_assertions import CompactContainerAssertions
from maw.project_tracks import make_project
from tests.track_helpers import main_segments


class ProofreadDriftGuardTests(CompactContainerAssertions, unittest.TestCase):
    def test_v2_keeps_all_tracks_and_ids_after_incomplete_proofread(self):
        cues = [
            {"id": f"kept-{i}", "start": 2000*i, "end": 2000*i+900, "text": text,
             "items": [{"start": 2000*i, "end": 2000*i+900, "text": text}]}
            for i, text in enumerate(["今天下雨了", "花盆放好了", "准备出发", "可以走了"])
        ]
        source = make_project(cues)
        source["tracks"].append({"id": "en", "role": "secondary", "enabled": True,
                                 "name": "English", "segments": [
                                     {"id": "secondary-1", "start": 0, "end": 900, "text": "Rain"}]})
        source["bilingual"]["active_track_id"] = "en"
        source["bindings"] = [{"id": "linked", "source": {"track_id": "main", "segment_id": "kept-0"},
                                "target": {"track_id": "en", "segment_id": "secondary-1"},
                                "start_offset_ms": 0, "end_offset_ms": 0}]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
            original = read_project(path)
            saved = path.read_bytes()
            calls = []

            def complete(_prompt, rows):
                calls.append(len(rows))
                text = [row["text"] for row in rows]
                if len(rows) == 4:
                    text.pop(1)
                return {"groups": [{"source_ids": [row["id"]], "text": value}
                                   for row, value in zip(rows, text)]}

            result = run_llm_postprocess(LlmPostprocessRequest(
                path, None, OutputMode.BOTH, "proofread", ""), complete=complete)
            out = read_project(result.project_path)
            self.assertEqual(calls, [4, 2, 2])
            self.assertEqual(path.read_bytes(), saved)
            self.assertEqual(out["tracks"], original["tracks"])
            self.assertEqual(out["bindings"], original["bindings"])
            self.assertEqual(len(out["markers"]["items"]), 4)
            self.assertNotIn("segments", json.loads(result.project_path.read_text(encoding="utf-8")))

    def test_v2_adjacent_batch_swap_is_not_accepted_even_on_retry(self):
        from unittest.mock import patch

        rows = [{"id": f"c{i}", "start": i*1000, "end": i*1000+900, "text": text}
                for i, text in enumerate(["准备", "蓝色花瓣", "绿色花瓣", "结束"])]
        swap = {"蓝色花瓣": "绿色花瓣", "绿色花瓣": "蓝色花瓣"}
        with tempfile.TemporaryDirectory() as directory, patch("maw.postprocess.MAX_LLM_CUES_PER_REQUEST", 2):
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps(make_project(rows), ensure_ascii=False), encoding="utf-8")
            result = run_llm_postprocess(
                LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                complete=lambda _prompt, cues: {"groups": [
                    {"source_ids": [cue["id"]], "text": swap.get(cue["text"],cue["text"])} for cue in cues]},
            )
            project = read_project(result.project_path)
            self.assertEqual(main_segments(project), main_segments(read_project(path)))
            self.assertEqual(len(project["markers"]["items"]), 4)

    def test_missing_and_drift_discard_original_batch_and_mark_review(self):
        texts = ["赤い風船を見ました", "青い電車が通ります", "白い猫が眠っています", "緑の庭に花が咲く"]
        project = {"segments": [{"id": f"s{i}", "start": i * 2000, "end": (i + 1) * 2000,
                                  "text": text} for i, text in enumerate(texts)]}
        calls = []
        def complete(_prompt, cues):
            ids = [c["id"] for c in cues]
            calls.append(ids)
            if len(calls) == 1:
                return {"groups": [{"source_ids": [ids[0]], "text": "赤い風船を見ました！"},
                                   {"source_ids": [ids[1]], "text": texts[2]},
                                   {"source_ids": [ids[2]], "text": texts[3]}]}
            return {"groups": [{"source_ids": [c["id"]], "text": c["text"]} for c in cues]}

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
            artifact = run_llm_postprocess(LlmPostprocessRequest(
                project_path=path, srt_path=None, output_mode=OutputMode.JSON,
                operation="proofread", custom_prompt="", generate_comparison=True), complete=complete)
            result = read_project(artifact.project_path)
            self.assertEqual([s["text"] for s in main_segments(result)], texts)
            self.assertEqual([len(c) for c in calls], [4, 2, 2])
            self.assertEqual(len(result["markers"]["items"]), 4)
            self.assertTrue(all(m["review"]["status"] == "pending" for m in result["markers"]["items"]))
            self.assertIn("空结果", artifact.comparison_path.read_text(encoding="utf-8"))

    def test_forty_cues_with_wrong_ids_and_eight_missing_preserve_complete_timing(self):
        # Distinct source strings and timecodes make positional reuse visible.
        texts = [f"第{i:02d}条测试用字幕原文" for i in range(40)]
        source = {"segments": [{"id": f"original-{i}", "start": i * 1000, "end": i * 1000 + 900,
                                 "text": text, "items": [{"start": i * 1000, "end": i * 1000 + 900,
                                                          "text": text}]} for i, text in enumerate(texts)]}
        calls = []

        def complete(_prompt, cues):
            calls.append(len(cues))
            if len(cues) == 40:
                # Legal IDs, shifted content, and eight omitted cue IDs.
                return {"groups": [{"source_ids": [cue["id"]], "text": texts[i + 1]}
                                   for i, cue in enumerate(cues[:32])]}
            return {"groups": [{"source_ids": [cue["id"]], "text": cue["text"]} for cue in cues]}

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps(source, ensure_ascii=False), encoding="utf-8")
            original = read_project(path)
            original_bytes = path.read_bytes()
            artifact = run_llm_postprocess(LlmPostprocessRequest(
                path, None, OutputMode.BOTH, "proofread", "", generate_comparison=True), complete=complete)
            result = read_project(artifact.project_path)
            self.assertEqual(calls, [40, 20, 20])
            self.assertEqual(main_segments(result), main_segments(original))
            self.assertEqual(path.read_bytes(), original_bytes)
            self.assertEqual(len(result["markers"]["items"]), 40)
            self.assertEqual([(cue["start"], cue["end"], cue["text"]) for cue in main_segments(read_srt(artifact.srt_path))],
                             [(cue["start"], cue["end"], cue["text"]) for cue in main_segments(original)])

    def test_proofread_skips_blank_cues_without_retrying_or_merging_across_them(self):
        for merge in (False, True):
            with self.subTest(merge=merge), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "source.mosp"
                path.write_text(json.dumps({"segments": [
                    {"id": str(i), "start": i * 500, "end": (i + 1) * 500, "text": text}
                    for i, text in enumerate(("第一句", "  ", "第三句"))
                ]}), encoding="utf-8")
                calls = []

                def complete(_prompt, cues):
                    calls.append(cues)
                    if merge:
                        return {"groups": [{"source_ids": ["c0001", "c0003"], "text": "第一句第三句"}]}
                    return {"groups": [{"id": c["id"], "text": c["text"] + "。"} for c in cues if c["text"].strip()]}

                artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                                               complete=complete)
                self.assertEqual(len(calls), 1)
                self.assertEqual([c["id"] for c in calls[0]], ["c0001", "c0003"])
                self.assertTrue(calls[0][1]["no_merge_before"])
                self.assertEqual(artifact.ai_receipt["results"][1],
                                 {"id": "c0002", "status": "skipped", "reason": "not_processed"})
                self.assertEqual(artifact.ai_receipt["total"], 3)
                result = read_project(artifact.project_path)
                self.assertEqual([row["text"] for row in main_segments(result)],
                                 ["第一句", "  ", "第三句"] if merge else ["第一句。", "  ", "第三句。"])
                self.assertFalse(any("空结果" in warning for warning in artifact.warnings))

    def test_all_blank_proofread_never_calls_provider(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "empty.mosp"
            path.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": " "}]}), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "没有可校对"):
                run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                                    complete=lambda *_: self.fail("blank request"))

    def test_empty_normalized_text_cannot_erase_or_invent_words(self):
        cases = [("今天我们检查字幕内容。", "……", "今天我们检查字幕内容。", True),
                 ("……", "凭空出现的文字。", "……", True),
                 ("……", "！", "！", False)]
        for source, candidate, expected, review in cases:
            with self.subTest(source=source, candidate=candidate), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "source.mosp"
                path.write_text(json.dumps({"segments": [{"id": "original", "start": 0, "end": 1000,
                                                          "text": source}]}), encoding="utf-8")
                artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                    complete=lambda _prompt, cues: {"groups": [{"source_ids": [cues[0]["id"]], "text": candidate}]})
                result = read_project(artifact.project_path)
                self.assertEqual([(cue["id"], cue["start"], cue["end"], cue["text"]) for cue in main_segments(result)],
                                 [("original", 0, 1000, expected)])
                self.assertEqual(bool(result.get("markers", {}).get("items")), review)

    def _write_timed_source(self, directory, texts):
        path = Path(directory) / "source.mosp"
        path.write_text(json.dumps({"segments": [
            {"id": f"original-{i}", "start": i * 1000, "end": i * 1000 + 900,
             "text": text, "items": [{"start": i * 1000, "end": i * 1000 + 900, "text": text}]}
            for i, text in enumerate(texts)]}, ensure_ascii=False), encoding="utf-8")
        return path

    def test_declared_merge_cannot_omit_complete_source_and_lossless_merge_still_works(self):
        texts = ["先备份原始字幕文件。", "再另存工程。"]
        for lossless in (False, True):
            with self.subTest(lossless=lossless), tempfile.TemporaryDirectory() as directory:
                path = self._write_timed_source(directory, texts)
                original = main_segments(read_project(path))
                calls = []

                def complete(_prompt, cues):
                    calls.append(len(cues))
                    if len(cues) == 2:
                        return {"groups": [{"source_ids": [cue["id"] for cue in cues],
                                            "text": "".join(texts) if lossless else texts[0]}]}
                    return {"groups": [{"source_ids": [cue["id"]], "text": cue["text"]} for cue in cues]}

                artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                                               complete=complete)
                result = read_project(artifact.project_path)
                if lossless:
                    self.assertEqual(calls, [2])
                    self.assertEqual([(cue["start"], cue["end"], cue["text"]) for cue in main_segments(result)],
                                     [(0, 1900, "".join(texts))])
                    self.assertFalse(result.get("markers", {}).get("items"))
                else:
                    self.assertEqual(calls, [2, 1, 1])
                    self.assertEqual(main_segments(result), original)
                    self.assertEqual(len(result["markers"]["items"]), 2)
                    self.assertTrue(all("疑似整句遗漏" in m["review"]["reason"] for m in result["markers"]["items"]))

    def test_repeated_complete_source_groups_cannot_duplicate_cue(self):
        with tempfile.TemporaryDirectory() as directory:
            path = self._write_timed_source(directory, ["原始内容"])
            original = main_segments(read_project(path))
            calls = []

            def complete(_prompt, cues):
                calls.append(len(cues))
                return {"groups": [{"source_ids": [cues[0]["id"]], "text": cues[0]["text"]} for _ in range(2)]}

            artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                                           complete=complete)
            result = read_project(artifact.project_path)
            self.assertEqual(calls, [1])
            self.assertEqual(main_segments(result), original)
            self.assertIn("疑似整句重复", result["markers"]["items"][0]["review"]["reason"])

    def test_exact_short_neighbor_swap_is_flagged_but_identical_neighbours_are_not(self):
        for texts in (["蓝色花瓣", "绿色花瓣"], ["蓝色花瓣", "蓝色花瓣"]):
            with self.subTest(texts=texts), tempfile.TemporaryDirectory() as directory:
                path = self._write_timed_source(directory, texts)
                original = main_segments(read_project(path))
                calls = []

                def complete(_prompt, cues):
                    calls.append(len(cues))
                    if len(cues) == 2:
                        return {"groups": [{"source_ids": [cue["id"]], "text": text}
                                           for cue, text in zip(cues, reversed(texts))]}
                    return {"groups": [{"source_ids": [cue["id"]], "text": cue["text"]} for cue in cues]}

                artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                                               complete=complete)
                result = read_project(artifact.project_path)
                self.assertEqual(main_segments(result), original)
                markers = result.get("markers", {}).get("items", [])
                if texts[0] == texts[1]:
                    self.assertEqual(calls, [2])
                    self.assertFalse(markers)
                else:
                    self.assertEqual(calls, [2, 1, 1])
                    self.assertEqual(len(markers), 2)
                    self.assertTrue(all("疑似 ID 漂移" in marker["review"]["reason"] for marker in markers))

    def test_canonical_unicode_equivalents_do_not_trigger_drift(self):
        for source, candidate in (("が", "か\u3099"), ("한", "한")):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as directory:
                path = self._write_timed_source(directory, [source])
                artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                    complete=lambda _prompt, cues: {"groups": [{"source_ids": [cues[0]["id"]], "text": candidate}]})
                result = read_project(artifact.project_path)
                self.assertEqual(main_segments(result)[0]["text"], candidate)
                self.assertEqual((main_segments(result)[0]["start"], main_segments(result)[0]["end"]), (0, 900))
                self.assertFalse(result.get("markers", {}).get("items"))

    def test_split_retry_transient_child_preserves_verified_sibling_and_fatal_errors_abort(self):
        cases = [LlmClientError("temporary network timeout", category="network"),
                 LlmClientError("temporary server unavailable", category="provider_response", status_code=503),
                 LlmClientError("unauthorized", category="provider_response", status_code=401),
                 LlmClientError("operation cancelled", category="cancelled")]
        texts = ["先检查字幕。", "再保存副本。", "确认新文件。", "恢复初始内容。"]
        for error in cases:
            with self.subTest(category=error.category, code=error.status_code), tempfile.TemporaryDirectory() as directory:
                path = self._write_timed_source(directory, texts)
                original = main_segments(read_project(path))
                original_bytes = path.read_bytes()
                calls = []

                def complete(_prompt, cues):
                    calls.append(len(cues))
                    if len(calls) == 1:
                        return {"groups": []}
                    if len(calls) == 3:
                        raise error
                    return {"groups": [{"source_ids": [cue["id"]], "text": cue["text"].replace("。", "！")}
                                       for cue in cues]}

                request = LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", "")
                if error.status_code == 401 or error.category == "cancelled":
                    with self.assertRaises((LlmClientError, PostprocessStepError)) as caught:
                        run_llm_postprocess(request, complete=complete)
                    self.assertEqual(caught.exception.category, error.category)
                    self.assertEqual(list(Path(directory).glob("*.mosp")), [path])
                else:
                    artifact = run_llm_postprocess(request, complete=complete)
                    result = read_project(artifact.project_path)
                    self.assertEqual([cue["text"] for cue in main_segments(result)],
                                     [text.replace("。", "！") for text in texts[:2]] + texts[2:])
                    self.assertEqual(main_segments(result)[2:], original[2:])
                    self.assertEqual([(cue["id"], cue["start"], cue["end"]) for cue in main_segments(result)],
                                     [(cue["id"], cue["start"], cue["end"]) for cue in original])
                    self.assertIn("网络/服务请求失败", "\n".join(artifact.warnings))
                    self.assertTrue(any("网络/服务请求失败" in m["review"]["reason"] for m in result["markers"]["items"]))
                self.assertEqual(calls, [4, 2, 2])
                self.assertEqual(path.read_bytes(), original_bytes)

    def test_no_output_when_every_split_request_fails(self):
        for category in ("protocol", "network"):
            with self.subTest(category=category), tempfile.TemporaryDirectory() as directory:
                path = self._write_timed_source(directory, ["校队完成", "保留原句"])
                before = path.read_bytes()

                def complete(_prompt, cues):
                    if len(cues) > 1:
                        return {"groups": []}
                    raise LlmClientError("failure", category=category)

                with self.assertRaisesRegex(ValueError, "没有可用的校对结果"):
                    run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""), complete=complete)
                self.assertEqual(list(path.parent.glob("*.mosp")), [path])
                self.assertEqual(path.read_bytes(), before)

    def test_invalid_json_after_adapter_retry_preserves_verified_sibling(self):
        from unittest import mock
        from maw.postprocess_llm import LlmSettings, complete_subtitle_groups

        settings = LlmSettings(provider_id="custom", api_key="test", base_url="https://example.test/v1", model="demo")
        replies = ['{"groups":[{"id":"c0001","text":"校队完成"}]}',
                   '{"groups":[{"id":"c0001","text":"校对完成"}]}', "not-json", "still not-json"]
        with tempfile.TemporaryDirectory() as directory, mock.patch(
            "maw.postprocess_llm._request_completion",
            side_effect=[{"choices": [{"message": {"content": reply}}]} for reply in replies],
        ) as adapter:
            path = self._write_timed_source(directory, ["校队完成", "保留原句"])
            artifact = run_llm_postprocess(
                LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                complete=lambda prompt, cues: complete_subtitle_groups(settings, prompt, cues),
            )
            self.assertEqual(adapter.call_count, 4)
            result = read_project(artifact.project_path)
            self.assertEqual([cue["text"] for cue in main_segments(result)], ["校对完成", "保留原句"])
            self.assertIn("回复格式无效", "".join(artifact.warnings))

    def test_local_review_reason_survives_long_model_annotation(self):
        with tempfile.TemporaryDirectory() as directory:
            path = self._write_timed_source(directory, ["先校对原文。", "再核对时间。"])

            def complete(_prompt, cues):
                if len(cues) == 2:
                    return {"groups": []}
                cue = cues[0]
                return {"groups": [{"source_ids": [cue["id"]], "text": cue["text"]}],
                        "annotations": [{"source_ids": [cue["id"]], "kind": "review", "message": "注" * 300}]}

            artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                                           complete=complete)
            result = read_project(artifact.project_path)
            self.assertEqual(len(result["markers"]["items"]), 2)
            for marker in result["markers"]["items"]:
                self.assertTrue(marker["review"]["reason"].startswith("校对异常信号：空结果"))
                self.assertIn("注", marker["review"]["reason"])

    def test_lossless_three_way_split_preserves_output_and_time_windows(self):
        parts = ["先把原始工程备份，", "再检查校对结果，", "最后保存到新文件。"]
        calls = []

        def complete(_prompt, cues):
            calls.append(len(cues))
            return {"groups": [{"source_ids": [cues[0]["id"]], "text": part} for part in parts]}

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps({"segments": [{"start": 0, "end": 3000, "text": "".join(parts)}]}),
                            encoding="utf-8")
            artifact = run_llm_postprocess(
                LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""), complete=complete)
            result = read_project(artifact.project_path)
            self.assertEqual(calls, [1])
            self.assertEqual([(row["text"], row["start"], row["end"]) for row in main_segments(result)],
                             [(part, i * 1000, (i + 1) * 1000) for i, part in enumerate(parts)])
            self.assertFalse(result.get("markers", {}).get("items"))

    def test_review_markers_keep_their_batch_reasons(self):
        texts = [f"这是字幕第{i:02d}条" for i in range(41)]
        calls = []

        def complete(_prompt, cues):
            calls.append(len(cues))
            rows = [{"source_ids": [cue["id"]], "text": cue["text"]} for cue in cues]
            if len(cues) == 40:  # First top-level batch misses one; both halves retry cleanly.
                rows.pop()
            elif len(cues) == 1:  # Second top-level batch has unrelated length/drift signals.
                rows[0]["text"] *= 4
            return {"groups": rows}

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps({"segments": [{"start": i * 1000, "end": (i + 1) * 1000, "text": t}
                                                     for i, t in enumerate(texts)]}), encoding="utf-8")
            artifact = run_llm_postprocess(
                LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""), complete=complete)
            result = read_project(artifact.project_path)
            self.assertEqual(calls, [40, 20, 20, 1])
            self.assertEqual([s["text"] for s in main_segments(result)], texts)
            markers = result["markers"]["items"]
            self.assertEqual(len(markers), 41)
            for i, marker in enumerate(markers):
                self.assertEqual((marker["start"], marker["end"]), (i * 1000, (i + 1) * 1000))
                reason = marker["review"]["reason"]
                self.assertEqual("空结果" in reason, i < 40)
                self.assertEqual("长度异常" in reason, i == 40)
                self.assertEqual("疑似 ID 漂移" in reason, i == 40)

    def test_permanent_missing_result_preserves_original(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "原文です"}]}), encoding="utf-8")
            artifact = run_llm_postprocess(LlmPostprocessRequest(
                project_path=path, srt_path=None, output_mode=OutputMode.JSON,
                operation="proofread", custom_prompt=""), complete=lambda _p, _c: {"groups": []})
            result = read_project(artifact.project_path)
            self.assertEqual(main_segments(result)[0]["text"], "原文です")
            self.assertEqual(result["markers"]["items"][0]["review"]["status"], "pending")

    def test_existing_repetition_is_legal_and_invalid_note_is_reported(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            original = "好好好，等等"
            path.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": original}]}), encoding="utf-8")
            artifact = run_llm_postprocess(
                LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""),
                complete=lambda _p, cues: {
                    "groups": [{"id": cues[0]["id"], "text": original + "！"}],
                    "annotations": [{"source_ids": ["unknown"], "kind": "review", "message": "invalid"}],
                },
            )
            result = read_project(artifact.project_path)
            self.assertEqual(main_segments(result)[0]["text"], original + "！")
            self.assertFalse(result.get("markers", {}).get("items"))
            self.assertIn("AI 备注", "".join(artifact.warnings))

    def test_neighbor_and_undeclared_merge_signals(self):
        cues = [{"id": "c0001", "text": "赤い風船が空に浮かぶ"},
                {"id": "c0002", "text": "青い電車が駅に着く"},
                {"id": "c0003", "text": "白い猫が庭で眠る"}]
        def signals(ids, text):
            return review_signals({"groups": [{"source_ids": ids, "text": text}]}, cues, cues)
        self.assertFalse(signals(["c0001"], cues[0]["text"] + "。"))
        self.assertIn("疑似 ID 漂移", signals(["c0001"], cues[1]["text"]))
        self.assertIn("疑似 ID 漂移", signals(["c0001"], cues[0]["text"] + cues[1]["text"]))
        self.assertFalse(signals(["c0001", "c0002"], cues[0]["text"] + cues[1]["text"]))

    def test_bounded_retry_and_full_fallback(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            texts = [f"固有の原文番号{i}です" for i in range(20)]
            path.write_text(json.dumps({"segments": [{"start": i * 1000, "end": i * 1000 + 900, "text": t}
                                                       for i, t in enumerate(texts)]}), encoding="utf-8")
            calls = []
            def complete(_prompt, cues):
                calls.append(cues)
                return {"groups": []}
            artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", ""), complete=complete)
            result = read_project(artifact.project_path)
            self.assertEqual(len(calls), 15)
            self.assertEqual([s["text"] for s in main_segments(result)], texts)
            self.assertEqual(len(result["markers"]["items"]), len(texts))

    def test_diagnostic_redacts_free_text_and_secrets(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            def complete(prompt, rows):
                record_raw_response(prompt, '{"groups":[{"source_ids":["c0001"],"text":"private@example.com secret-token"}]}')
                return {"groups": [{"source_ids": ["c0001"], "text": "private@example.com secret-token"}]}
            trace = LlmFailureTrace(complete, path, Path(directory), "proofread")
            trace("private prompt", [{"id": "c0001", "text": "private input"}])
            diagnostic = trace.success(provider="test", model="secret-token", reasoning_mode="off", secret="secret-token")
            content = diagnostic.read_text(encoding="utf-8")
            self.assertNotIn("private", content)
            self.assertNotIn("secret-token", content)
            self.assertIn("c0001", content)

    def test_snapshot_compares_raw_adapter_and_cleaned_without_unknown_data(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            sentinel = "PRIVATE_SENTINEL_8347"
            def complete(prompt, rows):
                raw = {"groups": [{"source_ids": ["c0001", "c9999"], "text": sentinel,
                                   "unknown_field": sentinel}], "unknown_field": sentinel}
                record_raw_response(prompt, "not json " + sentinel)
                record_raw_response(prompt, json.dumps(raw))
                return raw
            trace = LlmFailureTrace(complete, path, Path(directory), "proofread")
            trace(sentinel, [{"id": "c0001", "text": sentinel}])
            trace.record_cleaned({"groups": [{"source_ids": ["c0001"], "text": sentinel}]}, set(), set())
            payload = json.loads(trace.success(provider="test", model="model", reasoning_mode="off").read_text(encoding="utf-8"))
            self.assertNotIn(sentinel, json.dumps(payload))
            self.assertNotIn("c9999", json.dumps(payload))
            self.assertNotIn("unknown_field", json.dumps(payload))
            call = payload["calls"][0]
            self.assertEqual(call["rawResponses"][0]["state"], "unparseable")
            raw = call["rawResponses"][1]["structure"]["groups"][0]
            self.assertEqual(raw["source_ids"], ["c0001", "[redacted]"])
            self.assertEqual(raw["text"]["token"], call["cleanedResponse"]["groups"][0]["text"]["token"])
            self.assertEqual(call["cleanedResponse"]["groups"][0]["source_ids"], ["c0001"])

    def test_failure_record_contains_no_raw_content(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            sentinel = "PRIVATE_SENTINEL_362"
            def fail(prompt, rows):
                record_raw_response(prompt, sentinel)
                raise ValueError(sentinel)
            trace = LlmFailureTrace(fail, path, Path(directory), "proofread")
            with self.assertRaises(ValueError) as error:
                trace(sentinel, [{"id": "c0001", "text": sentinel}])
            trace.failure(error.exception)
            content = next(Path(directory).glob("*.json")).read_text(encoding="utf-8")
            self.assertNotIn(sentinel, content)
            self.assertIn("unparseable", content)

    def test_low_similarity_candidate_requires_review(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "原句在这里"}]}), encoding="utf-8")
            artifact = run_llm_postprocess(LlmPostprocessRequest(path, None, OutputMode.JSON, "proofread", "", generate_comparison=True),
                complete=lambda _p, cues: {"groups": [{"id": cues[0]["id"], "text": "完全不同的句子"}]})
            result = read_project(artifact.project_path)
            self.assertEqual(main_segments(result)[0]["text"], "原句在这里")
            self.assertEqual(result["markers"]["items"][0]["review"]["status"], "pending")
            self.assertIn("疑似 ID 漂移", artifact.comparison_path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
