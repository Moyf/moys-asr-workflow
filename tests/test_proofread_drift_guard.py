"""Offline synthetic regressions for proofreading ID drift."""

import json
import tempfile
import unittest
from pathlib import Path

from maw.postprocess import LlmPostprocessRequest, OutputMode, run_llm_postprocess
from maw.postprocess_io import read_project
from maw.proofread_guard import review_signals
from maw.postprocess_llm_diagnostics import LlmFailureTrace, record_raw_response
from tests.compact_assertions import CompactContainerAssertions


class ProofreadDriftGuardTests(CompactContainerAssertions, unittest.TestCase):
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
            self.assertEqual([s["text"] for s in result["segments"]], texts)
            self.assertEqual([len(c) for c in calls], [4, 2, 2])
            self.assertEqual(len(result["markers"]["items"]), 4)
            self.assertTrue(all(m["review"]["status"] == "pending" for m in result["markers"]["items"]))
            self.assertIn("空结果", artifact.comparison_path.read_text(encoding="utf-8"))

    def test_permanent_missing_result_preserves_original(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "source.mosp"
            path.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "原文です"}]}), encoding="utf-8")
            artifact = run_llm_postprocess(LlmPostprocessRequest(
                project_path=path, srt_path=None, output_mode=OutputMode.JSON,
                operation="proofread", custom_prompt=""), complete=lambda _p, _c: {"groups": []})
            result = read_project(artifact.project_path)
            self.assertEqual(result["segments"][0]["text"], "原文です")
            self.assertEqual(result["markers"]["items"][0]["review"]["status"], "pending")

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
            self.assertEqual([s["text"] for s in result["segments"]], texts)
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
            self.assertEqual(result["segments"][0]["text"], "原句在这里")
            self.assertEqual(result["markers"]["items"][0]["review"]["status"], "pending")
            self.assertIn("疑似 ID 漂移", artifact.comparison_path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
