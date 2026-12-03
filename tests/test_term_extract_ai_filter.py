"""term_extract.ai_filter：协议校验、重试与失败路径（假 LLM，无网络）。"""

from __future__ import annotations

import json
import os
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "term-extract"))

from maw.postprocess_llm import LlmSettings  # noqa: E402
from term_extract.ai_filter import (  # noqa: E402
    AI_REQUEST_DATA_BYTES,
    TermAiFilterError,
    _parse_verdicts,
    _strip_json_fence,
    build_settings,
    filter_candidates,
    request_data_size,
)

SETTINGS = LlmSettings(
    provider_id="custom",
    api_key="test-key",
    base_url="http://127.0.0.1:9",
    model="test-model",
)


def candidate(word: str, **overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "word": word,
        "typeGuess": "",
        "variants": [],
        "eventCount": 2,
        "hitCount": 9,
        "avgConf": 0.9,
        "contexts": [f"前往{word}"],
    }
    base.update(overrides)
    return base


def response(*items: dict[str, str]) -> str:
    return json.dumps({"terms": list(items)}, ensure_ascii=False)


class ParseTests(unittest.TestCase):
    def test_valid_response_parsed(self) -> None:
        verdicts = _parse_verdicts(
            response(
                {"word": "星核", "verdict": "keep", "type": "地名", "reason": "地点名"},
                {"word": "保存", "verdict": "reject", "type": "非术语", "reason": "界面词"},
            ),
            ["星核", "保存"],
        )
        self.assertEqual(verdicts["星核"]["verdict"], "keep")
        self.assertEqual(verdicts["保存"]["type"], "非术语")

    def test_missing_word_raises_protocol_error(self) -> None:
        with self.assertRaises(Exception):
            _parse_verdicts(response({"word": "星核", "verdict": "keep", "type": "地名", "reason": ""}), ["星核", "保存"])

    def test_bad_verdict_raises(self) -> None:
        with self.assertRaises(Exception):
            _parse_verdicts(
                response({"word": "星核", "verdict": "maybe", "type": "地名", "reason": ""}),
                ["星核"],
            )

    def test_duplicate_word_is_rejected_even_when_final_keys_match(self) -> None:
        with self.assertRaisesRegex(Exception, "重复"):
            _parse_verdicts(response(
                {"word": "星核", "verdict": "keep", "type": "地名", "reason": "first"},
                {"word": "星核", "verdict": "reject", "type": "非术语", "reason": "last"},
            ), ["星核"])

    def test_fence_and_prose_stripped(self) -> None:
        fenced = "```json\n" + response({"word": "星核", "verdict": "keep", "type": "地名", "reason": "ok"}) + "\n```"
        self.assertIn("星核", _strip_json_fence(fenced))


class FilterTests(unittest.TestCase):
    def test_additions_must_quote_a_contiguous_part_of_provided_ocr_text(self) -> None:
        source = "白赤练的记忆之花"
        verdict = {"word": source, "verdict": "reject", "type": "非术语", "reason": "整块包含人名和道具名"}
        valid = {"word": "记忆之花", "source": source, "type": "道具", "reason": "具名任务物品"}
        answer = json.dumps({"terms": [verdict], "additions": [
            valid, {**valid, "word": "记忆花"}, {**valid, "source": "未发送的记忆之花"},
        ]}, ensure_ascii=False)
        additions = []
        result = filter_candidates([candidate(source)], SETTINGS, complete=lambda _s, _r: answer, additions=additions)
        self.assertEqual(result[source]["verdict"], "reject")
        self.assertEqual(additions, [valid])

    def test_nonpositive_batch_size_rejected(self) -> None:
        for size in (0, -1, 61, True, 1.5):
            with self.subTest(size=size), self.assertRaises(ValueError):
                filter_candidates([candidate("星核")], SETTINGS, complete=lambda _s, _r: "", batch_size=size)

    def test_retry_recovers_from_protocol_error(self) -> None:
        calls: list[str] = []

        def complete(system_prompt: str, rows: list[dict[str, object]]) -> str:
            calls.append(system_prompt)
            if len(calls) == 1:
                return "not-json"
            return response(
                *(
                    {"word": str(row["word"]), "verdict": "keep", "type": "其他专名", "reason": "ok"}
                    for row in rows
                )
            )

        verdicts = filter_candidates([candidate("星核"), candidate("真希")], SETTINGS, complete=complete)
        self.assertEqual(len(calls), 2)
        self.assertIn("违反协议", calls[1])
        self.assertEqual(verdicts["真希"]["verdict"], "keep")

    def test_persistent_failure_raises_after_one_retry(self) -> None:
        def complete(_system: str, rows: list[dict[str, object]]) -> str:
            return response()  # 永远漏词

        with self.assertRaises(TermAiFilterError):
            filter_candidates([candidate("星核")], SETTINGS, complete=complete)

    def test_batches_respect_default_and_overridden_term_caps(self) -> None:
        seen_sizes: list[int] = []

        def complete(_system: str, rows: list[dict[str, object]]) -> str:
            seen_sizes.append(len(rows))
            return response(
                *(
                    {"word": str(row["word"]), "verdict": "reject", "type": "非术语", "reason": "x"}
                    for row in rows
                )
            )

        candidates = [candidate(f"词{index}") for index in range(31)]
        filter_candidates(candidates, SETTINGS, complete=complete)
        self.assertEqual(seen_sizes, [30, 1])
        seen_sizes.clear()
        filter_candidates(candidates[:7], SETTINGS, complete=complete, batch_size=3)
        self.assertEqual(seen_sizes, [3, 3, 1])

    def test_context_byte_limit_splits_without_truncating_or_dropping_sources(self) -> None:
        batches = []
        source = "画" * 4100

        def complete(_system, rows):
            batches.append(rows)
            return response(*(
                {"word": row["word"], "verdict": "keep", "type": "道具", "reason": "fixture"}
                for row in rows
            ))

        rows = [candidate(word, contexts=[source]) for word in ("甲派", "乙派")]
        self.assertEqual(set(filter_candidates(rows, SETTINGS, complete=complete)), {"甲派", "乙派"})
        self.assertEqual([len(batch) for batch in batches], [1, 1])
        self.assertTrue(all(request_data_size(batch) <= AI_REQUEST_DATA_BYTES for batch in batches))
        self.assertEqual([batch[0]["contexts"] for batch in batches], [[source], [source]])
        batches.clear()
        with self.assertRaisesRegex(TermAiFilterError, "24 KiB"):
            filter_candidates([rows[0], candidate("超长", contexts=[source * 3])], SETTINGS, complete=complete)
        self.assertEqual(batches, [])

    def test_five_additions_per_request_stays_independent_of_term_cap(self) -> None:
        word = "白赤练的月芒赤铃黑甲尘叶"
        items = [
            {"word": added, "source": word, "type": "道具", "reason": "fixture"}
            for added in ("白赤", "月芒", "赤铃", "黑甲", "尘叶", "白赤练")
        ]
        answer = json.dumps({"terms": [
            {"word": word, "verdict": "keep", "type": "人物", "reason": "fixture"},
        ], "additions": items})
        additions = []
        filter_candidates([candidate(word)], SETTINGS, batch_size=1, complete=lambda *_: answer, additions=additions)
        self.assertEqual(additions, items[:5])


class RowScoreTests(unittest.TestCase):
    def test_candidate_rows_carry_score_and_reason_summary(self) -> None:
        # SPEC §3.5：AI 输入含规则分数，让模型能把整句噪声与专名分开。
        rows: list[dict[str, object]] = []

        def complete(_system: str, batch: list[dict[str, object]]) -> str:
            rows.extend(batch)
            return response(
                *(
                    {"word": str(row["word"]), "verdict": "keep", "type": "地名", "reason": "ok"}
                    for row in batch
                )
            )

        enriched = candidate("星核")
        enriched["score"] = 64
        enriched["reasons"] = [{"key": "template_hit", "delta": 20, "detail": "命中模板"}]
        filter_candidates([enriched], SETTINGS, complete=complete)
        self.assertEqual(rows[0]["score"], 64)
        self.assertEqual(
            rows[0]["reasons"],
            [{"key": "template_hit", "delta": 20, "detail": "命中模板"}],
        )


class SettingsTests(unittest.TestCase):
    def test_preset_with_env_key(self) -> None:
        env = {"MAW_POSTPROCESS_ZHIPU_API_KEY": "zk"}
        with mock.patch.dict(os.environ, env, clear=False):
            settings = build_settings(preset_id="zhipu")
        self.assertEqual(settings.provider_id, "zhipu")
        self.assertEqual(settings.api_key, "zk")
        self.assertEqual(settings.model, "glm-5.2")

    def test_explicit_overrides_beat_preset(self) -> None:
        settings = build_settings(preset_id="zhipu", model="glm-5.3", api_key="k")
        self.assertEqual(settings.model, "glm-5.3")

    def test_missing_everything_raises(self) -> None:
        env = {key: "" for key in ("MAW_TERMS_LLM_API_KEY", "MAW_POSTPROCESS_ZHIPU_API_KEY")}
        with mock.patch.dict(os.environ, env, clear=False):
            with self.assertRaises(ValueError):
                build_settings(preset_id="zhipu")

    def test_no_preset_needs_base_url_and_model(self) -> None:
        with self.assertRaises(ValueError):
            build_settings(api_key="k")


if __name__ == "__main__":
    _ = unittest.main()
