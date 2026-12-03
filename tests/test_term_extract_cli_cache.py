"""CLI/cache 回归：仅合成源文件与假 OCR/LLM，不读取凭据或调用网络。"""

from __future__ import annotations

import contextlib
import csv
import io
import json
import math
import os
import sys
import tempfile
import unittest
from pathlib import Path
from threading import Event
from unittest import mock

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "term-extract"))

from tests.compact_assertions import CompactContainerAssertions  # noqa: E402
from tests.test_term_extract_ai_filter import SETTINGS  # noqa: E402
from tests.test_term_extract_phonetic_review import make_answer  # noqa: E402
from term_extract import __main__ as cli, provider  # noqa: E402
from maw.postprocess_llm import LlmSettings  # noqa: E402
from maw.postprocess_ocr import OcrRegion  # noqa: E402
from maw.ocr_runtime import OcrRuntimeCancelled  # noqa: E402


def completion_envelope(payload: dict) -> dict:
    return {"choices": [{"message": {"content": json.dumps(payload, ensure_ascii=False)}}]}


def blocks() -> list[dict[str, object]]:
    return [{"text": "前往星核", "score": 0.95, "box": [0, 0, 100, 30], "tMs": t, "frame": None}
            for t in (0, 5000, 10000, 15000)]


class FakeProvider:
    def __init__(self, rows: list[dict[str, object]] | None = None, **summary: object):
        self.rows = blocks() if rows is None else rows
        self.calls: list[dict[str, object]] = []
        self.summary = summary

    def scan(self, video: Path, **kwargs: object) -> dict[str, object]:
        self.calls.append(kwargs)
        planned = math.ceil(kwargs["duration_ms"] * kwargs["fps"] / 1000)
        total = min(planned, kwargs["max_frames"])
        return {"framesTotal": total, "framesScanned": total, "framesSkippedDuplicate": 0,
                "framesFailed": 0, "blocksTotal": len(self.rows), "blocksRecognized": len(self.rows),
                "framesPlanned": planned, "truncated": planned > total,
                "sampledThroughMs": round((total - 1) * 1000 / kwargs["fps"]),
                "fps": kwargs["fps"], "durationMs": kwargs["duration_ms"], **self.summary, "blocks": self.rows}


class CliCacheTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.video = Path(self.temp.name) / "synthetic.mp4"
        self.video.write_bytes(b"not real media")
        self.out = Path(self.temp.name) / "out"
        self.out.mkdir()

    def args(self, *options: str):
        return cli.build_parser().parse_args([str(self.video), "--out", str(self.out), *options])

    def run_cli(self, *options: str, scan: object = None, **kwargs: object) -> tuple[int, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = cli.run_pipeline(self.args(*options), scan_provider=scan or FakeProvider(),
                                    duration_prober=lambda _v: 20_000, **kwargs)
        return code, output.getvalue()

    def payload(self, name: str = "candidates.json") -> dict:
        return json.loads((self.out / name).read_text(encoding="utf-8"))

    def fresh(self, *options: str) -> None:
        code, diagnostic = self.run_cli("--no-ai", "--fps", "0.2", "--model", "small", "--region", "bottom30", *options)
        self.assertEqual(code, 0, diagnostic)

    def test_max_frames_and_cancellation_reach_provider(self) -> None:
        rows = [{"text": "前往星核", "score": .95, "box": [0, 0, 100, 30], "tMs": t, "frame": None} for t in (0, 1000, 2000)]
        fake = FakeProvider(rows, framesScanned=6, framesFailed=1)
        cancel = Event()
        code, output = self.run_cli("--no-ai", "--max-frames", "7", scan=fake, cancel_event=cancel)
        self.assertEqual(code, 0, output)
        self.assertEqual(fake.calls[0]["max_frames"], 7)
        self.assertIs(fake.calls[0]["cancel_event"], cancel)
        self.assertTrue(self.payload()["scan"]["truncated"])
        self.assertIn("截断", output)
        self.assertIn("失败", output)

    def test_resume_uses_stored_fps_model_region_and_continuous_events(self) -> None:
        self.fresh()
        before = self.payload()
        fake = FakeProvider()
        code, output = self.run_cli("--no-ai", "--resume", scan=fake)
        self.assertEqual(code, 0, output)
        self.assertEqual(fake.calls, [])
        after = self.payload()
        self.assertEqual(after["fps"], 0.2)
        self.assertEqual(after["model"], "small")
        self.assertEqual(after["region"], {"mode": "bottom30", "x1": 0., "y1": .7, "x2": 1., "y2": 1.})
        self.assertEqual([(c["word"], c["eventCount"]) for c in after["candidates"]],
                         [(c["word"], c["eventCount"]) for c in before["candidates"]])
        self.assertEqual(next(c["eventCount"] for c in after["candidates"] if c["word"] == "星核"), 1)

    def test_resume_exports_independent_items_and_complete_place_name(self) -> None:
        labels = [
            (0, "获得白银", 4), (500, "获得白银钥匙", 4), (0, "痛镇", 5),
            (5000, "获得白银", 4), (5500, "获得白银钥匙", 4), (5000, "痛镇", 4),
            (10_000, "获得白银", 4), (10_500, "获得白银钥匙", 4), (10_000, "欢迎来到苦痛镇", 4),
        ]
        rows = [{"text": text, "score": .95, "box": [0, 0, 100, 30], "tMs": start + index * 500, "frame": None}
                for start, text, count in labels for index in range(count)]
        code, output = self.run_cli("--no-ai", "--fps", "2", scan=FakeProvider(rows))
        self.assertEqual(code, 0, output)

        scan = FakeProvider()
        code, output = self.run_cli("--resume", "--no-ai", "--min-score", "45", scan=scan)
        self.assertEqual(code, 0, output)
        self.assertEqual(scan.calls, [])
        candidates = {item["word"]: item for item in self.payload()["candidates"]}
        self.assertEqual(set(candidates), {"白银", "白银钥匙", "苦痛镇"})
        self.assertEqual({word: item["eventCount"] for word, item in candidates.items()},
                         {"白银": 3, "白银钥匙": 3, "苦痛镇": 3})
        self.assertEqual(candidates["苦痛镇"]["variants"], [{"text": "痛镇", "count": 9}])
        self.assertEqual(
            (self.out / "hotwords.txt").read_text(encoding="utf-8").splitlines(),
            ["白银", "苦痛镇", "白银钥匙"],
        )

    def test_resume_rejects_explicit_scan_parameter_conflicts(self) -> None:
        self.fresh()
        for option in (("--fps", "1"), ("--model", "tiny"), ("--region", "full"), ("--max-frames", "3")):
            with self.subTest(option=option):
                code, output = self.run_cli("--no-ai", "--resume", *option)
                self.assertEqual(code, 1)
                self.assertIn("冲突", output)

    def test_resume_publishes_ai_additions_with_deduplicated_ocr_evidence(self) -> None:
        blocks = [
            {"text": text, "score": .97, "box": [0, 0, 100, 30], "tMs": time, "frame": None}
            for time, text in ((0, "白赤练"), (0, "白赤练的记忆之花"), (0, "虚空的记忆之花"),
                               (1000, "记忆之花花瓣"), (10_000, "白赤练的记忆之花"))
        ]
        code, output = self.run_cli("--no-ai", "--fps", "1", scan=FakeProvider(blocks))
        self.assertEqual(code, 0, output)
        original = {row["word"]: row for row in self.payload()["candidates"]}

        def review(candidates, _settings, *, additions, **_kwargs):
            for word in ("记忆之花", "白赤练", "不存在"):
                additions.append({"word": word, "source": "白赤练的记忆之花", "type": "道具", "reason": "提议"})
            return {row["word"]: {"verdict": "keep", "type": "道具", "reason": "通过"} for row in candidates}

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=mock.Mock(model="test")), \
             mock.patch.object(cli.ai_filter, "filter_candidates", side_effect=review):
            code, output = self.run_cli("--resume", "--min-score", "0")
        self.assertEqual(code, 0, output)
        actual = {row["word"]: row for row in self.payload()["candidates"]}
        self.assertEqual(set(actual) - set(original), {"记忆之花"})
        added = actual["记忆之花"]
        self.assertEqual((added["eventCount"], added["hitCount"], added["rawBlockHits"]), (2, 3, 4))
        self.assertEqual(added["aiAddition"]["sources"], ["白赤练的记忆之花"])
        self.assertFalse(added["recommended"])
        self.assertEqual(actual["白赤练"]["eventCount"], original["白赤练"]["eventCount"])
        self.assertFalse(actual["白赤练"]["aiAddition"]["isNew"])
        self.assertNotIn("记忆之花", (self.out / "hotwords.txt").read_text(encoding="utf-8").splitlines())
        self.assertIn('id="ai-filter" role="switch"', (self.out / "report.html").read_text(encoding="utf-8"))

    def test_resume_keeps_fuzzy_place_variants_in_one_exported_candidate(self) -> None:
        terms = ("前往苦痛镇", "前往苦疼镇", "痛镇", "疼镇")
        self.assertEqual(self.resume_hotwords_for_labels(*terms), ["苦痛镇"])
        candidate, = self.payload()["candidates"]
        self.assertEqual({variant["text"] for variant in candidate["variants"]}, {"苦疼镇", "痛镇", "疼镇"})

    def test_resume_does_not_export_welcome_dialogue_or_partial_place_names(self) -> None:
        for punctuation in (",", "，", "：", ":"):
            with self.subTest(punctuation=punctuation):
                self.assertEqual(
                    self.resume_hotwords_for_labels(f"欢迎来到新城{punctuation}快跑！", "欢迎来到New Avalon!"),
                    ["新城"],
                )
                self.assertNotIn("New", {item["word"] for item in self.payload()["candidates"]})
                self.assertNotIn(f"新城{punctuation}快跑", {item["word"] for item in self.payload()["candidates"]})

    def test_resume_keeps_abbreviated_welcome_line_whole_and_exports_normal_places(self) -> None:
        # 「St. Denis」的缩写点不是句读：不导出「St」，整行保留供人工复核；
        # 正常地名（苦痛镇）与冒号/分号前的地名（新城）仍由模板抽出导出。
        self.assertEqual(
            self.resume_hotwords_for_labels(
                "欢迎来到苦痛镇", "欢迎来到St. Denis!", "欢迎来到新城：快跑！",
                "欢迎来到新城:快跑！", "欢迎来到新城；快跑！",
            ),
            ["新城", "苦痛镇"],
        )
        words = {item["word"] for item in self.payload()["candidates"]}
        self.assertNotIn("St", words)
        self.assertNotIn("新城：快跑", words)
        self.assertIn("欢迎来到St. Denis!", words)  # 缩写行不消失，留待人工复核

    def resume_hotwords_for_labels(self, *terms: str) -> list[str]:
        # Give the first label one extra frame per event so spelling selection
        # checks frequency, not the lexical tie-breaker.
        rows = [{"text": term, "score": .95, "box": [0, 0, 100, 30],
                 "tMs": start + offset * 500, "frame": None}
                for start in (0, 6000, 12_000) for term in terms for offset in range(5 if term == terms[0] else 4)]
        code, output = self.run_cli("--no-ai", "--fps", "2", scan=FakeProvider(rows))
        self.assertEqual(code, 0, output)
        scan = FakeProvider()
        code, output = self.run_cli("--resume", "--no-ai", "--min-score", "45", scan=scan)
        self.assertEqual(code, 0, output)
        self.assertEqual(scan.calls, [])
        return (self.out / "hotwords.txt").read_text(encoding="utf-8").splitlines()

    def test_resume_rejects_changed_or_different_video(self) -> None:
        self.fresh()
        original = self.video
        other = original.with_name("other.mp4")
        other.write_bytes(b"not real media")
        self.video = other
        code, output = self.run_cli("--no-ai", "--resume")
        self.assertEqual(code, 1)
        self.assertIn("身份不匹配", output)
        self.video = original
        original.write_bytes(b"changed synthetic contents")
        code, output = self.run_cli("--no-ai", "--resume")
        self.assertEqual(code, 1)
        self.assertIn("身份不匹配", output)

    def test_resume_rejects_mtime_change_without_size_change(self) -> None:
        self.fresh()
        stat = self.video.stat()
        os.utime(self.video, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
        code, output = self.run_cli("--no-ai", "--resume")
        self.assertEqual(code, 1)
        self.assertIn("身份不匹配", output)

    def test_matching_explicit_scan_parameters_are_accepted_on_resume(self) -> None:
        self.fresh()
        code, output = self.run_cli("--no-ai", "--resume", "--fps", "0.2", "--model", "small", "--region", "bottom30")
        self.assertEqual(code, 0, output)

    def test_legacy_cache_is_rejected_not_silently_migrated(self) -> None:
        self.fresh()
        payload = self.payload("ocr.json")
        del payload["source"]
        (self.out / "ocr.json").write_text(json.dumps(payload), encoding="utf-8")
        code, output = self.run_cli("--no-ai", "--resume")
        self.assertEqual(code, 1)
        self.assertIn("重新扫描", output)

    def test_resume_rejects_invalid_source_or_scan_metadata(self) -> None:
        self.fresh()
        valid = self.payload("ocr.json")
        mutations = [
            {"source": {**valid["source"], "size": str(valid["source"]["size"])}},
            {"scan": {**valid["scan"], "fps": 1.}},
            {"scan": {**valid["scan"], "sampledThroughMs": 20000}},
            {"region": {"mode": "bottom30", "x1": 0., "y1": 0., "x2": 1., "y2": 1.}},
        ]
        for fields in mutations:
            with self.subTest(fields=fields):
                (self.out / "ocr.json").write_text(json.dumps({**valid, **fields}), encoding="utf-8")
                code, output = self.run_cli("--no-ai", "--resume")
                self.assertEqual(code, 1)
                self.assertIn("[错误]", output)

    def test_malformed_cache_has_friendly_nonzero_exit(self) -> None:
        self.fresh()
        valid = self.payload("ocr.json")
        bad_payloads = ["{", "[]"]
        for field, value in (("blocks", {}), ("durationMs", "20000"), ("region", {}), ("fps", float("nan"))):
            bad_payloads.append(json.dumps({**valid, field: value}))
        for timestamp in (-1, 20000, 1.5, True):
            bad_payloads.append(json.dumps({**valid, "blocks": [{**valid["blocks"][0], "tMs": timestamp}]}))
        for content in bad_payloads:
            with self.subTest(content=content[:70]):
                (self.out / "ocr.json").write_text(content, encoding="utf-8")
                code, output = self.run_cli("--no-ai", "--resume")
                self.assertEqual(code, 1)
                self.assertIn("[错误]", output)
                self.assertNotIn("Traceback", output)

    def test_nonpositive_max_frames_fails_before_provider(self) -> None:
        for value in ("0", "-2"):
            fake = FakeProvider()
            code, output = self.run_cli("--no-ai", "--max-frames", value, scan=fake)
            self.assertEqual(code, 1)
            self.assertEqual(fake.calls, [])

    def test_missing_resume_cache_falls_back_to_fresh_defaults(self) -> None:
        fake = FakeProvider()
        code, output = self.run_cli("--no-ai", "--resume", scan=fake)
        self.assertEqual(code, 0, output)
        self.assertEqual(fake.calls[0]["fps"], 1.)
        self.assertEqual(fake.calls[0]["model"], "tiny")
        cache = self.payload("ocr.json")
        self.assertEqual(cache["source"]["name"], self.video.name)
        self.assertEqual(cache["source"]["size"], self.video.stat().st_size)
        self.assertEqual(cache["source"]["mtimeNs"], self.video.stat().st_mtime_ns)
        self.assertEqual(cache["maxFrames"], 20000)

    def test_empty_recommendations_clear_stale_hotwords(self) -> None:
        (self.out / "hotwords.txt").write_text("stale\n", encoding="utf-8")
        code, output = self.run_cli("--no-ai", scan=FakeProvider([]))
        self.assertEqual(code, 0, output)
        self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "")

    def test_scan_failure_is_nonzero_and_clears_previous_hotwords(self) -> None:
        (self.out / "hotwords.txt").write_text("stale\n", encoding="utf-8")
        fake = mock.Mock()
        fake.scan.side_effect = ValueError("all frames failed")
        code, output = self.run_cli("--no-ai", scan=fake)
        self.assertEqual(code, 1)
        self.assertIn("[错误]", output)
        self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "")
        code, _ = self.run_cli("--no-ai", scan=FakeProvider([], framesScanned=0, framesFailed=20))
        self.assertEqual(code, 1)

    def test_scan_runtime_cancellation_is_reported_as_cancelled(self) -> None:
        fake = mock.Mock()
        fake.scan.side_effect = OcrRuntimeCancelled("cancelled")
        code, output = self.run_cli("--no-ai", scan=fake)
        self.assertEqual(code, 130)
        self.assertIn("[中断]", output)
        self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "")

    def test_ai_reject_removes_rule_recommendation_and_keeps_manual_candidate(self) -> None:
        scored = [{"word": "星核", "score": 90, "recommended": True}, {"word": "真希", "score": 80, "recommended": True}]
        settings = LlmSettings(provider_id="custom", api_key="fake-key", base_url="http://127.0.0.1:9", model="fake")
        verdicts = {"星核": {"verdict": "reject", "type": "非术语", "reason": "not a name"},
                    "真希": {"verdict": "keep", "type": "人物", "reason": "name"}}
        with mock.patch.object(cli.score, "apply_scoring", return_value=scored), \
             mock.patch.object(cli.ai_filter, "build_settings", return_value=settings), \
             mock.patch.object(cli.ai_filter, "filter_candidates", return_value=verdicts):
            code, output = self.run_cli("--weight-by-score")
        self.assertEqual(code, 0, output)
        payload = self.payload()
        self.assertFalse(payload["candidates"][0]["recommended"])
        self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "真希: 5\n")
        self.assertEqual(payload["aiStatus"], "complete")
        self.assertTrue(payload["weightByScore"])
        self.assertTrue(payload["candidates"][0]["ruleRecommended"])

    def test_ai_failure_persists_current_candidates_before_call_and_sanitizes_error(self) -> None:
        (self.out / "hotwords.txt").write_text("stale\n", encoding="utf-8")
        (self.out / "candidates.json").write_text('{"stale":true}', encoding="utf-8")
        settings = LlmSettings(provider_id="custom", api_key="fake-secret", base_url="http://127.0.0.1:9", model="fake")

        def fail(_candidates, _settings, **_kwargs):
            pending = self.payload()
            self.assertNotIn("stale", pending)
            self.assertEqual(pending["aiStatus"], "pending")
            self.assertFalse(pending["aiEnabled"])
            self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "")
            raise RuntimeError(r"fake-secret failed in C:\Users\test\private.txt at http://127.0.0.1:9")

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=settings), \
             mock.patch.object(cli.ai_filter, "filter_candidates", side_effect=fail):
            code, output = self.run_cli()
        self.assertEqual(code, 2, output)
        self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "")
        self.assertNotIn("stale", self.payload())
        self.assertEqual(self.payload()["aiStatus"], "failed")
        failure = (self.out / "ai-failure-record.md").read_text(encoding="utf-8")
        self.assertNotIn("fake-secret", failure)
        self.assertNotIn("C:\\Users", failure)
        self.assertNotIn("127.0.0.1:9", failure)
        self.assertIn("仅含规则评分", failure)

    def test_ai_settings_error_also_records_rule_only_failure(self) -> None:
        with mock.patch.object(cli.ai_filter, "build_settings", side_effect=ValueError("missing key")):
            code, output = self.run_cli()
        self.assertEqual(code, 2, output)
        self.assertEqual(self.payload()["aiStatus"], "failed")
        self.assertFalse(self.payload()["aiEnabled"])
        self.assertTrue((self.out / "ai-failure-record.md").is_file())

    def test_missing_ai_verdict_is_failure_not_silent_recommendation(self) -> None:
        settings = LlmSettings(provider_id="custom", api_key="fake-key", base_url="http://127.0.0.1:9", model="fake")
        with mock.patch.object(cli.score, "apply_scoring", return_value=[{"word": "term", "score": 90, "recommended": True}]), \
             mock.patch.object(cli.ai_filter, "build_settings", return_value=settings), \
             mock.patch.object(cli.ai_filter, "filter_candidates", return_value={}):
            code, output = self.run_cli()
        self.assertEqual(code, 2, output)
        self.assertEqual(self.payload()["aiStatus"], "failed")
        self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "")

    def test_cli_batch_size_validation_and_no_ai_stays_offline(self) -> None:
        self.assertEqual(self.args().ai_batch_size, 30)
        self.assertEqual(self.args("--ai-batch-size", "60").ai_batch_size, 60)
        for options in (("--ai-batch-size", "0"), ("--ai-batch-size", "61"), ("--ai-batch-size", "1.5"),
                        ("--no-ai", "--phonetic-review")):
            with self.subTest(options=options), contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.args(*options)
        scan = FakeProvider()
        code, output = self.run_cli("--phonetic-review", "--ai-batch-size", "1", scan=scan)
        self.assertEqual(code, 1)
        self.assertIn("至少为 2", output)
        self.assertEqual(scan.calls, [])
        with mock.patch.object(cli, "find_spec", return_value=None):
            code, output = self.run_cli("--phonetic-review", scan=scan)
        self.assertEqual(code, 1)
        self.assertIn("uv sync --group term-phonetic", output)
        self.assertEqual(scan.calls, [])
        with mock.patch.object(cli.phonetic_review, "_load_readings", side_effect=AssertionError), \
             mock.patch.object(cli.ai_filter, "_request_completion", side_effect=AssertionError):
            code, output = self.run_cli("--no-ai", "--ai-batch-size", "1")
        self.assertEqual(code, 0, output)
        self.assertNotIn("phoneticReview", self.payload())

    def test_cross_batch_phonetic_review_is_opt_in_and_preserves_normal_outputs(self) -> None:
        lines = [f"ZX{i:02}" for i in range(29)] + ["与真希交谈", "与珍惜交谈"]
        rows = [{"text": text, "score": .95, "box": [0, 0, 100, 30], "tMs": t, "frame": None}
                for text in lines for t in ((0, 5000) if text.startswith("ZX") else (0,))]
        scans = FakeProvider(rows)
        screening = []
        phonetic = []

        def request(_settings, _system, data, **_kwargs):
            if "pairs" in data[0]:
                batch, = data
                phonetic.append(batch)
                self.assertEqual(self.payload()["phoneticReview"], {"status": "pending"})
                self.assertEqual(self.payload()["aiStatus"], "complete")
                return completion_envelope(make_answer(batch, lambda _: "review"))
            screening.append([row["word"] for row in data])
            return completion_envelope({"terms": [
                {"word": row["word"], "verdict": "keep", "type": "人物", "reason": "fixture"} for row in data
            ]})

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=SETTINGS), \
             mock.patch("maw.postprocess_llm._request_completion_once", side_effect=request):
            with mock.patch.object(cli.phonetic_review, "_load_readings", side_effect=AssertionError):
                code, output = self.run_cli("--min-score", "25", scan=scans)
            self.assertEqual(code, 0, output)
            self.assertEqual([len(batch) for batch in screening], [30, 1])
            self.assertEqual(screening[0][29], "珍惜")
            self.assertEqual(screening[1][0], "真希")
            self.assertFalse(phonetic)
            original = self.payload()
            hotwords = (self.out / "hotwords.txt").read_bytes()
            screening.clear()
            code, output = self.run_cli("--resume", "--min-score", "25", "--phonetic-review")
            self.assertEqual(code, 0, output)
            self.assertEqual([len(batch) for batch in screening], [30, 1])
            pair, = self.payload()["phoneticReview"]["suggestions"]
            self.assertEqual(pair["words"], ["珍惜", "真希"])
            self.assertEqual(pair["sources"], ["与珍惜交谈", "与真希交谈"])
            self.assertEqual(original["candidates"], self.payload()["candidates"])
            self.assertEqual(hotwords, (self.out / "hotwords.txt").read_bytes())
            screening.clear()
            code, output = self.run_cli("--resume", "--min-score", "25", "--ai-batch-size", "2", "--phonetic-review")
        self.assertEqual(code, 0, output)
        self.assertEqual([len(batch) for batch in screening], [2] * 15 + [1])
        self.assertEqual(self.payload()["aiBatchSize"], 2)
        self.assertEqual([len(batch["terms"]) for batch in phonetic], [2, 2])
        self.assertEqual(len(scans.calls), 1)

    def test_phonetic_failure_or_cancel_clears_old_suggestions_without_replacing_screening(self) -> None:
        rows = [{"text": text, "score": .95, "box": [0, 0, 100, 30], "tMs": 0, "frame": None}
                for text in ("与真希交谈", "与珍惜交谈")]
        cancelled = Event()
        mode = "success"

        def request(_settings, _system, data, *, is_cancelled, **_kwargs):
            if "pairs" in data[0]:
                if mode == "cancelled":
                    self.assertFalse(is_cancelled())
                    cancelled.set()
                if mode == "failed":
                    return completion_envelope({"decisions": []})
                return completion_envelope(make_answer(data[0], lambda _: "review"))
            if mode == "screening-failed":
                return completion_envelope({"terms": []})
            return completion_envelope({"terms": [
                {"word": row["word"], "verdict": "keep", "type": "人物", "reason": "fixture"} for row in data
            ]})

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=SETTINGS), \
             mock.patch("maw.postprocess_llm._request_completion_once", side_effect=request):
            code, output = self.run_cli("--phonetic-review", "--min-score", "25", scan=FakeProvider(rows))
            self.assertEqual(code, 0, output)
            hotwords = (self.out / "hotwords.txt").read_bytes()
            self.assertTrue(hotwords)
            for status, expected_code in (("cancelled", 130), ("failed", 2)):
                mode = status
                cancelled.clear()
                code, output = self.run_cli("--resume", "--phonetic-review", "--min-score", "25", cancel_event=cancelled)
                self.assertEqual(code, expected_code, output)
                self.assertEqual(self.payload()["aiStatus"], "complete")
                self.assertEqual(self.payload()["phoneticReview"]["status"], status)
                self.assertNotIn("suggestions", self.payload()["phoneticReview"])
                self.assertEqual((self.out / "hotwords.txt").read_bytes(), hotwords)
            mode = "screening-failed"
            code, output = self.run_cli("--resume", "--phonetic-review")
        self.assertEqual(code, 2, output)
        self.assertEqual(self.payload()["aiStatus"], "failed")
        self.assertEqual(self.payload()["phoneticReview"], {"status": "not-run"})
        self.assertEqual((self.out / "hotwords.txt").read_bytes(), b"")


class BatchCliTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.out = self.root / "combined"
        self.first = self.video("a", b"a")
        self.second = self.video("b", b"b")
        self.calls = []
        self.failure = None
        self.scan = mock.Mock()
        self.scan.scan.side_effect = self.scan_video

    def video(self, directory, content):
        path = self.root / directory / "same.mp4"
        path.parent.mkdir()
        path.write_bytes(content)
        return path

    def scan_video(self, video, **kwargs):
        self.calls.append((video, kwargs["fps"]))
        if video == self.failure:
            raise RuntimeError("synthetic source failure")
        frame = "frame-000000000000.jpg"
        Image.new("RGB", (20 if video == self.first else 40, 10), "red" if video == self.first else "blue").save(
            kwargs["frames_dir"] / frame
        )
        texts = ["前往星核", "初始记录有密钥石" if video == self.first else "另一个画面有密钥石"]
        return FakeProvider([
            {"text": text, "score": .95, "box": [0, 0, 20, 10], "tMs": 0, "frame": frame}
            for text in texts
        ]).scan(video, **kwargs)

    def run_batch(self, *extra, options=("--no-ai", "--min-score", "40"), cancel=None):
        args = [str(self.first), "--out", str(self.out), *options]
        for video in extra:
            args.extend(("--video", str(video)))
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = cli.run_pipeline(cli.build_parser().parse_args(args), scan_provider=self.scan,
                                    duration_prober=lambda _v: 3000, cancel_event=cancel)
        return code, output.getvalue()

    def results(self):
        return json.loads((self.out / "candidates.json").read_text(encoding="utf-8"))

    def test_combines_distinct_same_name_and_timestamp_and_deduplicates_copies(self):
        copy = self.video("copy", self.first.read_bytes())
        # Same size, name and mtime is not enough to consider two sources equal.
        os.utime(self.second, ns=(self.first.stat().st_atime_ns, self.first.stat().st_mtime_ns))
        code, output = self.run_batch(self.first, self.second, copy)
        self.assertEqual(code, 0, output)
        self.assertEqual(self.calls, [(self.first, 1), (self.second, 1)])
        self.assertIn("跳过内容相同", output)
        payload = self.results()
        sources = payload["sources"]
        self.assertEqual([s["label"] for s in sources], ["same.mp4（来源 1）", "same.mp4（来源 2）"])
        self.assertEqual(payload["scan"]["framesScanned"], 6)
        term = next(c for c in payload["candidates"] if c["word"] == "星核")
        self.assertEqual((term["eventCount"], term["hitCount"], term["rawBlockHits"]), (2, 2, 2))
        self.assertEqual([e["sourceId"] for e in term["events"]], [s["id"] for s in sources])
        for event, source, width in zip(term["events"], sources, (20, 40)):
            frame, = event["evidence"]
            self.assertEqual((event["startMs"], frame["tMs"], frame["sourceId"]), (0, 0, source["id"]))
            self.assertEqual((frame["sourceText"], frame["frameSize"], frame["rect"][2]),
                             ("前往星核", [width, 10], 20 / width))
            self.assertTrue((self.out / source["framesBaseDir"] / frame["frame"]).is_file())
        self.assertEqual((self.out / "hotwords.txt").read_text(encoding="utf-8"), "星核\n")
        with (self.out / "report.csv").open(encoding="utf-8-sig", newline="") as stream:
            row = next(r for r in csv.DictReader(stream) if r["word"] == "星核")
        self.assertEqual((row["firstSourceId"], row["firstTimeMs"]), (sources[0]["id"], "0"))

    def test_mixed_resume_and_ai_addition_with_source_bound_evidence(self):
        code, output = self.run_batch(self.first, options=("--no-ai", "--fps", ".2"))
        self.assertEqual(code, 0, output)
        first_source, = self.results()["sources"]
        cache_dir = self.out / "ocr-sources" / first_source["id"]
        original_cache = (cache_dir / "ocr.json").read_bytes()

        def filter_terms(candidates, _settings, *, additions, batch_size, **_kwargs):
            self.assertEqual(batch_size, 30)
            additions.append({"word": "密钥石", "source": "初始记录有密钥石", "type": "物品", "reason": "synthetic"})
            additions.append({"word": "星核", "source": "前往星核", "type": "地点", "reason": "synthetic"})
            return {c["word"]: {"verdict": "keep"} for c in candidates}

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=mock.Mock(model="test")), \
             mock.patch.object(cli.ai_filter, "filter_candidates", side_effect=filter_terms) as ai:
            code, output = self.run_batch(self.second, options=("--resume", "--min-score", "40"))
        self.assertEqual(code, 0, output)
        ai.assert_called_once()
        self.assertEqual(self.calls, [(self.first, .2), (self.second, 1)])
        self.assertEqual((cache_dir / "ocr.json").read_bytes(), original_cache)
        payload = self.results()
        self.assertEqual([s["fps"] for s in payload["sources"]], [.2, 1])
        terms = {c["word"]: c for c in payload["candidates"]}
        ids = [s["id"] for s in payload["sources"]]
        self.assertEqual([e["sourceId"] for e in terms["密钥石"]["events"]], ids)
        self.assertEqual([e["sourceId"] for e in terms["星核"]["aiAddition"]["events"]], ids)
        self.assertEqual(terms["星核"]["hitCount"], 2)
        self.assertFalse(terms["密钥石"]["recommended"])
        self.assertNotIn("密钥石", (self.out / "hotwords.txt").read_text(encoding="utf-8"))
        # In-place change with preserved size and mtime cannot hit a batch cache.
        saved = self.first.stat()
        self.first.write_bytes(b"z")
        os.utime(self.first, ns=(saved.st_atime_ns, saved.st_mtime_ns))
        code, output = self.run_batch(self.second, options=("--resume", "--no-ai"))
        self.assertEqual(code, 1, output)
        self.assertIn("缓存内容或路径身份不匹配", output)

    def test_batch_phonetic_quotes_resolve_overlapping_frame_names_to_each_video(self):
        frame = "frame-000000000000.jpg"

        def scan(video, **kwargs):
            first = video == self.first
            width = 20 if first else 40
            Image.new("RGB", (width, 10), "red" if first else "blue").save(kwargs["frames_dir"] / frame)
            text = "与真希交谈" if first else "与珍惜交谈"
            return FakeProvider([
                {"text": text, "score": .95, "box": [0, 0, 20, 10], "tMs": 0, "frame": frame}
            ]).scan(video, **kwargs)

        def request(_settings, _system, data, **_kwargs):
            if "pairs" in data[0]:
                return completion_envelope(make_answer(data[0], lambda _: "review"))
            return completion_envelope({"terms": [
                {"word": row["word"], "verdict": "keep", "type": "人物", "reason": "fixture"} for row in data
            ]})

        self.scan.scan.side_effect = scan
        with mock.patch.object(cli.ai_filter, "build_settings", return_value=SETTINGS), \
             mock.patch("maw.postprocess_llm._request_completion_once", side_effect=request):
            code, output = self.run_batch(self.second, options=("--phonetic-review", "--min-score", "25"))
        self.assertEqual(code, 0, output)
        payload = self.results()
        self.assertEqual(payload["aiBatchSize"], 30)
        sources = dict(zip(("真希", "珍惜"), payload["sources"], strict=True))
        pair, = payload["phoneticReview"]["suggestions"]
        self.assertEqual(set(pair["words"]), set(sources))
        for word, quote, evidence in zip(pair["words"], pair["sources"], pair["sourceEvidence"], strict=True):
            entry, = evidence
            source = sources[word]
            self.assertEqual((entry["sourceId"], entry["tMs"], entry["frame"]), (source["id"], 0, frame))
            self.assertEqual(quote, f"与{word}交谈")
            self.assertEqual(entry["frameSize"], [20 if word == "真希" else 40, 10])
            self.assertTrue((self.out / source["framesBaseDir"] / frame).is_file())
        self.assertEqual(
            set((self.out / "hotwords.txt").read_text(encoding="utf-8").splitlines()), set(sources),
        )

    def test_resume_rejects_foreign_frame_generation_without_replacing_report(self):
        self.assertEqual(self.run_batch(self.second)[0], 0)
        prior = (self.out / "candidates.json").read_bytes()
        sources = self.results()["sources"]
        for source, other in zip(sources, reversed(sources), strict=True):
            path = self.out / "ocr-sources" / source["id"] / "ocr.json"
            cache = json.loads(path.read_text(encoding="utf-8"))
            cache["framesDirectory"] = other["framesBaseDir"]
            path.write_text(json.dumps(cache), encoding="utf-8")
        code, output = self.run_batch(self.second, options=("--no-ai", "--resume"))
        self.assertEqual(code, 1, output)
        self.assertIn("证据目录与扫描代际不匹配", output)
        self.assertEqual((self.out / "candidates.json").read_bytes(), prior)

    def test_resume_rejects_an_older_frame_generation_of_the_same_source(self):
        self.assertEqual(self.run_batch(self.second)[0], 0)
        first = self.results()["sources"][0]
        self.first.write_bytes(b"new-content")
        self.assertEqual(self.run_batch(self.second)[0], 0)
        prior = (self.out / "candidates.json").read_bytes()
        path = self.out / "ocr-sources" / first["id"] / "ocr.json"
        cache = json.loads(path.read_text(encoding="utf-8"))
        cache["framesDirectory"] = first["framesBaseDir"]
        path.write_text(json.dumps(cache), encoding="utf-8")
        code, output = self.run_batch(self.second, options=("--no-ai", "--resume"))
        self.assertEqual(code, 1, output)
        self.assertIn("证据目录与扫描代际不匹配", output)
        self.assertEqual((self.out / "candidates.json").read_bytes(), prior)

    def test_final_publish_rejects_same_stat_video_mutation_during_screening(self):
        self.assertEqual(self.run_batch(self.second)[0], 0)
        prior = (self.out / "candidates.json").read_bytes()
        hotwords = (self.out / "hotwords.txt").read_bytes()
        old_stat = self.first.stat()

        def mutate(candidates, *_args, **_kwargs):
            self.first.write_bytes(b"x")
            os.utime(self.first, ns=(old_stat.st_atime_ns, old_stat.st_mtime_ns))
            return {c["word"]: {"verdict": "keep"} for c in candidates}

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=SETTINGS), \
             mock.patch.object(cli.ai_filter, "filter_candidates", side_effect=mutate):
            code, output = self.run_batch(self.second, options=("--resume",))
        self.assertEqual(code, 1, output)
        self.assertIn("内容已变更", output)
        self.assertEqual((self.out / "candidates.json").read_bytes(), prior)
        self.assertEqual((self.out / "hotwords.txt").read_bytes(), hotwords)

    def test_cancel_during_optional_publication_keeps_current_screening_without_suggestions(self):
        self.assertEqual(self.run_batch(self.second)[0], 0)
        cancel = Event()
        write_report = cli.report.write_report_html

        def cancel_after_report(*args):
            write_report(*args)
            cancel.set()

        def keep(candidates, *_args, **_kwargs):
            return {c["word"]: {"verdict": "keep"} for c in candidates}

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=SETTINGS), \
             mock.patch.object(cli.ai_filter, "filter_candidates", side_effect=keep), \
             mock.patch.object(cli.report, "write_report_html", side_effect=cancel_after_report):
            code, output = self.run_batch(
                self.second, options=("--resume", "--phonetic-review", "--min-score", "25"), cancel=cancel,
            )
        self.assertEqual(code, 130, output)
        payload = self.results()
        self.assertEqual(payload["aiStatus"], "complete")
        self.assertEqual(payload["phoneticReview"], {"status": "cancelled"})
        self.assertIn("星核", (self.out / "hotwords.txt").read_text(encoding="utf-8"))

    def test_failure_and_cancellation_preserve_published_batch_and_completed_caches(self):
        code, output = self.run_batch(self.first)
        self.assertEqual(code, 0, output)
        artifacts = ("candidates.json", "report.csv", "report.html", "hotwords.txt")
        prior = [(self.out / name).read_bytes() for name in artifacts]
        self.failure = self.second
        code, output = self.run_batch(self.second, options=("--no-ai", "--resume"))
        self.assertEqual(code, 1, output)
        self.assertNotIn("[done]", output)
        self.assertEqual([(self.out / name).read_bytes() for name in artifacts], prior)
        first_run_out = self.root / "new-output"
        previous_out = self.out
        self.out = first_run_out
        code, output = self.run_batch(self.second)
        self.assertEqual(code, 1, output)
        self.assertFalse(any((self.out / name).exists() for name in artifacts))
        self.assertEqual(len(list(self.out.glob("ocr-sources/*/ocr.json"))), 1)

        self.out = previous_out
        self.failure = None
        cancel = Event()

        def cancel_ai(*args, **kwargs):
            cancel.set()
            return {c["word"]: {"verdict": "keep"} for c in args[0]}

        with mock.patch.object(cli.ai_filter, "build_settings", return_value=mock.Mock(model="test")), \
             mock.patch.object(cli.ai_filter, "filter_candidates", side_effect=cancel_ai):
            code, output = self.run_batch(self.second, options=("--resume",), cancel=cancel)
        self.assertEqual(code, 130, output)
        self.assertNotIn("[done]", output)
        self.assertEqual([(self.out / name).read_bytes() for name in artifacts], prior)
        self.assertEqual(len(list(self.out.glob("ocr-sources/*/ocr.json"))), 2)
        with mock.patch.object(cli.ai_filter, "build_settings", side_effect=ValueError("fake AI failure")):
            code, output = self.run_batch(self.second, options=("--resume",))
        self.assertEqual(code, 2, output)
        self.assertEqual([(self.out / name).read_bytes() for name in artifacts], prior)
        self.assertTrue((self.out / "ai-failure-record.md").is_file())


class ProviderProtocolTests(unittest.TestCase):
    def test_runtime_provider_forwards_frame_limit_and_cancel_event(self) -> None:
        cancel = Event()
        with mock.patch.object(provider, "resolve_ffmpeg_tool", return_value="ffmpeg"), \
             mock.patch.object(provider, "run_ocr_scan_in_runtime", return_value={}) as run:
            provider.RuntimeScanProvider().scan(Path("synthetic.mp4"), duration_ms=1000, fps=1,
                                               region=OcrRegion(), model="small", frames_dir=Path("frames"),
                                               max_frames=7, cancel_event=cancel)
        self.assertEqual(run.call_args.kwargs["max_frames"], 7)
        self.assertIs(run.call_args.kwargs["cancel_event"], cancel)

    def test_local_provider_forwards_frame_limit_and_cancel_event(self) -> None:
        cancel = Event()
        with mock.patch.object(provider, "resolve_ffmpeg_tool", return_value="ffmpeg"), \
             mock.patch("maw.postprocess_ocr._RapidOcrRecognizer") as recognizer, \
             mock.patch("maw.ocr_scan.run_ocr_scan", return_value={}) as run:
            provider.LocalScanProvider().scan(Path("synthetic.mp4"), duration_ms=1000, fps=1,
                                             region=OcrRegion(), model="small", frames_dir=Path("frames"),
                                             max_frames=7, cancel_event=cancel)
        self.assertEqual(run.call_args.args[0].max_frames, 7)
        cancel.set()
        with self.assertRaises(KeyboardInterrupt):
            run.call_args.kwargs["on_status"]("ocr_scan_frame", {"current": 1, "total": 7})


if __name__ == "__main__":
    unittest.main()
