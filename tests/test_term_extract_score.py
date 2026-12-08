"""term_extract.score：可解释评分、忽略词与推荐线。"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "term-extract"))

from term_extract.score import (  # noqa: E402
    apply_scoring,
    is_ignored,
    load_ignore_words,
    score_candidate,
)


def candidate(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "word": "星核",
        "typeGuess": "地点",
        "variants": [],
        "events": [
            {"startMs": i, "endMs": i + 1, "hits": 4, "avgConf": 0.9, "frames": [], "evidence": []}
            for i in range(0, 50_000, 10_000)
        ],
        "eventCount": 5,
        "hitCount": 40,
        "avgConf": 0.93,
        "contexts": ["前往星核"],
        "templates": [{"name": "goto", "type": "地点", "term": "星核", "source": "前往星核"}],
    }
    base.update(overrides)
    return base


class ScoringTests(unittest.TestCase):
    def test_reasons_explain_each_delta(self) -> None:
        verdict = score_candidate(candidate())
        keys = {reason["key"] for reason in verdict["reasons"]}
        self.assertIn("length_fit", keys)
        self.assertIn("event_count", keys)
        self.assertIn("hit_count", keys)
        self.assertIn("high_confidence", keys)
        self.assertIn("template_hit", keys)
        self.assertEqual(verdict["score"], 12 + 15 + 6 + 6 + 10)

    def test_high_confidence_and_template_bonus(self) -> None:
        templates = [{"name": "obtain", "source": text} for text in ("获得星核", "取得星核", "拾取星核")]
        for confidence in (0.8999, 0.90):
            with self.subTest(confidence=confidence):
                verdict = score_candidate(candidate(avgConf=confidence, templates=templates))
                reasons = {reason["key"]: reason for reason in verdict["reasons"]}
                self.assertEqual(reasons["template_hit"]["delta"], 10)
                self.assertEqual(reasons["template_hit"]["detail"], "命中专名上下文模板（obtain）")
                if confidence >= 0.90:
                    self.assertEqual(reasons["high_confidence"]["delta"], 6)
                else:
                    self.assertNotIn("high_confidence", reasons)

    def test_ignore_word_penalty_and_flag(self) -> None:
        verdict = score_candidate(candidate(word="设置", avgConf=0.95, eventCount=9, templates=[], typeGuess=""))
        self.assertTrue(verdict["ignored"])
        self.assertLess(int(verdict["score"]), 0)
        self.assertTrue(is_ignored("保存", {"保存"}))

    def test_model_shape_bonus(self) -> None:
        verdict = score_candidate(candidate(word="LJ-84", templates=[], typeGuess="型号", eventCount=1, avgConf=0.8))
        keys = {reason["key"] for reason in verdict["reasons"]}
        self.assertIn("model_shape", keys)
        self.assertNotIn("event_count", keys)

    def test_low_confidence_penalty(self) -> None:
        verdict = score_candidate(candidate(avgConf=0.5, eventCount=9))
        keys = {reason["key"] for reason in verdict["reasons"]}
        self.assertIn("low_confidence", keys)

    def test_long_display_single_event_does_not_earn_hit_bonus(self) -> None:
        # 常驻 UI 停留 40 帧（1 个事件）不再刷满命中加分：每事件最多计 4。
        single_long_event = [{"startMs": 0, "endMs": 40_000, "hits": 40, "avgConf": 0.9, "frames": [], "evidence": []}]
        verdict = score_candidate(
            candidate(word="任务追踪", templates=[], typeGuess="", eventCount=1, hitCount=40, events=single_long_event)
        )
        keys = {reason["key"] for reason in verdict["reasons"]}
        self.assertNotIn("hit_count", keys)
        self.assertNotIn("event_count", keys)

    def test_long_sentence_gets_length_over_penalty(self) -> None:
        verdict = score_candidate(candidate(word="当时赶时间没来得及试玩游戏", avgConf=1.0))
        keys = {reason["key"] for reason in verdict["reasons"]}
        self.assertNotIn("length_fit", keys)
        self.assertIn("length_over", keys)
        # 长度惩罚 −20 抵消事件/命中/置信度/模板的加分后仍明显低于推荐线。
        self.assertEqual(verdict["score"], -20 + 15 + 6 + 6 + 10)

    def test_unexportable_word_never_recommended(self) -> None:
        scored = apply_scoring(
            [candidate(word="这个词条远远超过了热词允许的十五个字符上限", eventCount=9, avgConf=0.95)],
            min_score=-100,
        )
        self.assertFalse(scored[0]["recommended"])
        self.assertNotIn("export", scored[0])  # export 标记仍由 CLI 层附加

    def test_apply_scoring_marks_recommended_and_sorts(self) -> None:
        scored = apply_scoring(
            [candidate(word="保存", templates=[]), candidate()],
            min_score=45,
        )
        self.assertEqual(scored[0]["word"], "星核")
        self.assertTrue(scored[0]["recommended"])
        self.assertFalse(scored[1]["recommended"])

    def test_event_count_bonus_threshold_is_two(self) -> None:
        self.assertIn("event_count", {r["key"] for r in score_candidate(candidate(eventCount=2))["reasons"]})
        self.assertNotIn("event_count", {r["key"] for r in score_candidate(candidate(eventCount=1))["reasons"]})

    def test_long_display_bonus_tiers_use_longest_single_event_span(self) -> None:
        # 按最长单段现有事件取一档，不累计多段；理由展示时长与分档。
        def verdict_with_spans(*spans_ms: int) -> dict[str, object]:
            events = [
                {"startMs": i * 1_000_000, "endMs": i * 1_000_000 + span, "hits": 4,
                 "avgConf": 0.9, "frames": [], "evidence": []}
                for i, span in enumerate(spans_ms)
            ]
            return score_candidate(candidate(eventCount=len(events), events=events))

        long_reason = next(r for r in verdict_with_spans(136_000)["reasons"] if r["key"] == "long_display")
        self.assertEqual(int(long_reason["delta"]), 5)
        self.assertIn("136.0 秒", str(long_reason["detail"]))
        # 只取一档：最长段落在 10–30 秒间时 +3，再多短段也不累计升档。
        mid = verdict_with_spans(12_000, 12_000, 12_000)
        self.assertEqual(next(int(r["delta"]) for r in mid["reasons"] if r["key"] == "long_display"), 3)
        # 临界值：30 秒整 +5；999ms 差一档 +3；10 秒整 +3；差一档不加分。
        self.assertEqual(int(verdict_with_spans(30_000)["score"] - verdict_with_spans(29_999)["score"]), 2)
        for span, bonus in ((30_000, 5), (29_999, 3), (10_000, 3), (9_999, 0)):
            with self.subTest(span=span):
                verdict = verdict_with_spans(span)
                self.assertEqual(int(verdict.get("durationBonus", 0)), bonus)
        # 时长字段随评分落盘，供确认页例外与指标展示。
        applied = apply_scoring([candidate(eventCount=1, events=[
            {"startMs": 0, "endMs": 35_000, "hits": 4, "avgConf": 0.9, "frames": [], "evidence": []}])],
            min_score=60,
        )
        self.assertEqual(applied[0]["durationBonus"], 5)
        self.assertEqual(applied[0]["longestDisplayMs"], 35_000)
        # 无事件（如合成夹具）不加分。
        self.assertEqual(score_candidate(candidate(events=[], eventCount=0))["durationBonus"], 0)

    def test_length_fit_bonus_descends_with_length(self) -> None:
        def length_reason(word: str) -> dict[str, object]:
            verdict = score_candidate(
                candidate(word=word, eventCount=0, events=[], avgConf=0.7, templates=[], typeGuess="")
            )
            return next(reason for reason in verdict["reasons"] if reason["key"] == "length_fit")

        self.assertEqual(length_reason("星核")["delta"], 12)
        self.assertEqual(length_reason("苦痛镇")["delta"], 11)
        self.assertEqual(length_reason("虚空回廊地图")["delta"], 8)
        self.assertEqual(length_reason("abcdefghijkl")["delta"], 2)
        # 理由文案体现具体长度。
        self.assertIn("3 字", str(length_reason("苦痛镇")["detail"]))

    def test_punctuated_sentence_gets_sentence_like_penalty(self) -> None:
        verdict = score_candidate(candidate(word="冠军！"))
        keys = {reason["key"] for reason in verdict["reasons"]}
        self.assertIn("sentence_like", keys)
        sentence = next(reason for reason in verdict["reasons"] if reason["key"] == "sentence_like")
        self.assertEqual(int(sentence["delta"]), -40)
        self.assertLess(int(verdict["score"]), 60)
        self.assertNotIn("sentence_like", {reason["key"] for reason in score_candidate(candidate())["reasons"]})

    def test_punctuated_dialogue_stays_below_recommend_line(self) -> None:
        # 用户验收例：标点结尾的对白句必须被压到推荐线（60）之外。
        for word, events in (("别犹豫了，说出你的答案，", 4), ("告诉他你还会回来的。", 7), ("回家吧.", 3)):
            verdict = score_candidate(candidate(word=word, eventCount=events))
            self.assertIn("sentence_like", {reason["key"] for reason in verdict["reasons"]}, word)
            self.assertLess(int(verdict["score"]), 60, word)

    def test_ignore_extra_file_extends_list(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as temp:
            extra = Path(temp) / "ignore-extra.txt"
            extra.write_text("# 注释\n回城\n\n传送\n", encoding="utf-8")
            words = load_ignore_words(extra)
            self.assertIn("回城", words)
            self.assertIn("传送", words)
            self.assertIn("继续", words)  # 内置仍在


if __name__ == "__main__":
    _ = unittest.main()
