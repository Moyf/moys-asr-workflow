"""Synthetic OCR and fake completion coverage for the opt-in pair review."""

from __future__ import annotations

import json
import sys
import unittest
from collections import Counter
from itertools import product
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "term-extract"))

from term_extract import aggregate, ai_filter, phonetic_review as review  # noqa: E402
from tests.test_term_extract_ai_filter import SETTINGS  # noqa: E402


def candidate(word, *sources):
    return {"word": word, "contexts": [*sources, word]}


def pairs_of(batch):
    terms = {item["id"]: item for item in batch["terms"]}
    for pair in batch["pairs"]:
        yield pair, terms[pair["leftId"]], terms[pair["rightId"]]


def make_answer(batch, decide):
    decisions = []
    for pair, left, right in pairs_of(batch):
        verdict = decide(frozenset((left["word"], right["word"])))
        sources = pair.get("sharedSources", [left["sources"][0], right["sources"][0]])
        decisions.append({"pairId": pair["pairId"], "decision": verdict, "reason": "合成证据",
                          "leftSource": sources[0], "rightSource": sources[1]})
    return {"decisions": decisions}


class PhoneticReviewTests(unittest.TestCase):
    def test_labelled_ocr_fixture_measures_incremental_pair_recall_and_suggestion_volume(self):
        # Left/right are exact raw OCR lines containing the different spellings.
        # A same-tone real-word collision was observed in different contexts.
        labels = [
            ("真希", "珍惜", "与真希交谈", "与珍惜交谈", "review"),
            ("星核", "猩盒", "获得星核", "获得猩盒", "review"),
            ("璃月", "里月", "主线任务：护送璃月回到北门。", "主线任务：护送里月回到北门。", "review"),
            ("银翼", "银意", "获得银翼", "获得银意", "review"),  # already a fuzzy variant
            ("公式", "工事", "数学课：写出公式", "军事课：加固工事", "distinct"),
            ("新衣", "心依", "新衣", "心依", "uncertain"),
        ]
        rows = [
            {"text": text, "score": .97, "tMs": index * 1000}
            for index, text in enumerate(dict.fromkeys(
                text for left, right, a, b, _ in labels for text in (left, right, a, b)
            ))
        ]
        candidates = aggregate.extract_candidates(rows, 1)
        truth = {frozenset((left, right)): verdict for left, right, _, _, verdict in labels}
        positives = {key for key, value in truth.items() if value == "review"}
        baseline_found = {
            frozenset((c["word"], variant["text"]))
            for c in candidates for variant in c["variants"]
        } & positives
        self.assertEqual(baseline_found, {frozenset(("银翼", "银意"))})
        plan = review.plan_review(candidates, batch_size=30)
        proposed_pairs = {
            frozenset((left["word"], right["word"])) for batch in plan.batches for _, left, right in pairs_of(batch)
        }
        self.assertEqual(proposed_pairs, set(truth) - baseline_found)
        snapshot = json.dumps(candidates, ensure_ascii=False)
        result = review.review_pairs(
            plan, SETTINGS, complete=lambda _, rows: json.dumps(make_answer(rows[0], truth.__getitem__)),
        )
        self.assertEqual({frozenset(pair["words"]) for pair in result["suggestions"]}, positives - baseline_found)
        self.assertEqual((result["requestCount"], result["reviewedPairs"], result["distinctPairs"], result["uncertainPairs"]),
                         (1, 5, 1, 1))
        self.assertEqual(json.dumps(candidates, ensure_ascii=False), snapshot)

    def test_whole_syllables_default_polyphone_tone_and_exact_literals(self):
        words = [
            "行长", "杭掌", "型长",   # háng zhǎng, not xíng zhǎng
            "安A", "岸A", "a安", "A安",
            "西安A", "先A",          # xi + an, not xian
            "MK-7真希", "MK-7珍惜", "MK-8珍惜", "MK7珍惜", "mk-7珍惜", "MK-7珍惜！",
            "真希东", "珍惜",         # different whole term
            "ABC", "abc", "𱁬A",     # not eligible; unresolved Han never yields pinyin
        ]
        plan = review.plan_review([candidate(word) for word in words], batch_size=30)
        self.assertEqual(
            {frozenset((left["word"], right["word"])) for batch in plan.batches for _, left, right in pairs_of(batch)},
            {frozenset(("行长", "杭掌")), frozenset(("MK-7真希", "MK-7珍惜"))},
        )
        converter = review._load_readings()
        self.assertEqual(review._reading("行长", converter), (("han", "háng"), ("han", "zhǎng")))
        self.assertEqual(review._without_tone("lǜ"), "lü")
        self.assertNotEqual(review._without_tone("lǜ"), review._without_tone("lù"))
        self.assertEqual(review._reading("东西", converter), (("han", "dōng"), ("han", "xī")))

    def test_toneless_fallback_needs_specific_shared_exact_context_and_ranks_last(self):
        rows = [
            candidate("璃月", "请现在前往璃月，然后继续交谈吧！"),
            candidate("里月", "请现在前往里月，然后继续交谈吧！"),
            candidate("离月"),
        ]
        plan = review.plan_review(rows, batch_size=30)
        self.assertEqual([pair["match"] for pair in plan.batches[0]["pairs"]], ["tone"])
        rows[0]["contexts"].append("主线任务：护送璃月回到北门。")
        rows[1]["contexts"].append("主线任务：护送里月回到北门。")
        rows[2]["contexts"].append("支线任务：护送离月回到北门。")
        batch, = review.plan_review(rows, batch_size=30).batches
        self.assertEqual([pair["match"] for pair in batch["pairs"]], ["tone", "context"])
        pair = batch["pairs"][1]
        self.assertEqual(pair["sharedSources"], [rows[0]["contexts"][-1], rows[1]["contexts"][-1]])
        self.assertEqual((pair["leftId"], pair["rightId"]), (1, 2))

    def test_unique_term_cap_repeated_ids_no_transitive_or_duplicate_pairs(self):
        # Three tone matches require three requests with a term cap of 2.
        # A fourth word shares one contextual fallback but cannot inherit the
        # others; nor does any review verdict connect missing pairs.
        rows = [
            candidate("真希", "主线任务：护送真希回到北门。"),
            candidate("珍惜", "与珍惜交谈"),
            candidate("珍稀", "与珍稀交谈"),
            candidate("真喜", "主线任务：护送真喜回到北门。"),
        ]
        plan = review.plan_review(rows, batch_size=2)
        ids_by_batch = [{t["id"] for t in b["terms"]} for b in plan.batches]
        self.assertEqual(ids_by_batch, [{1, 2}, {1, 3}, {2, 3}, {1, 4}])
        pairs = [pair["pairId"] for batch in plan.batches for pair in batch["pairs"]]
        self.assertEqual(len(set(pairs)), 4)
        larger = review.plan_review(rows, batch_size=3)
        self.assertEqual(len(larger.batches[0]["terms"]), 3)
        self.assertEqual(len(larger.batches[0]["pairs"]), 3)
        clique, = review.plan_review(
            [candidate(word) for word in ("真希", "珍惜", "珍稀", "针烯")], batch_size=4,
        ).batches
        self.assertEqual((len(clique["terms"]), len(clique["pairs"])), (4, 6))
        result = review.review_pairs(plan, SETTINGS, complete=lambda _, rows: json.dumps(
            make_answer(rows[0], lambda _: "review")
        ))
        self.assertEqual([item["pairId"] for item in result["suggestions"]], ["1:2", "1:3", "2:3", "1:4"])

    def test_fanout_large_group_and_request_budgets_are_visible(self):
        tiny = [candidate("".join(chars)) for chars in product("工公攻", "示是事")]
        fanout = review.plan_review(tiny, batch_size=30)
        pairs = [pair for batch in fanout.batches for pair in batch["pairs"]]
        degree = Counter(term_id for pair in pairs for term_id in (pair["leftId"], pair["rightId"]))
        self.assertLessEqual(max(degree.values()), review.MAX_NEIGHBORS)
        self.assertGreater(fanout.skipped_pairs, 0)
        large = review.plan_review([candidate("".join(chars)) for chars in product("工公攻", repeat=3)], batch_size=30)
        self.assertEqual(len(large.batches[0]["pairs"]), review.MAX_PAIRS_PER_REQUEST)
        self.assertGreater(len(large.batches), 1)
        too_large = review.plan_review(
            [candidate("".join(chars)) for chars in product("工公攻", repeat=5)], batch_size=30,
        )
        result = review.review_pairs(too_large, SETTINGS, complete=mock.Mock(side_effect=AssertionError))
        self.assertEqual((result["status"], result["requestCount"], result["skippedGroups"]), ("limited", 0, 1))
        many = review.plan_review(
            [candidate(prefix + word) for prefix in "ABCDEFGHIJKLMNO" for word in ("真希", "珍惜")], batch_size=2,
        )
        self.assertEqual((len(many.batches), many.skipped_pairs), (12, 3))

    def test_large_context_keeps_pairs_intact_within_byte_budget(self):
        rows = [candidate(prefix + word, *(letter * 116 + prefix + word for letter in "北南西东"))
                for prefix in "ABCDEFGHIJKLMNO" for word in ("真希", "珍惜")]
        plan = review.plan_review(rows, batch_size=60)
        self.assertGreater(len(plan.batches), 1)
        self.assertEqual(sum(len(batch["pairs"]) for batch in plan.batches), 15)
        for batch in plan.batches:
            self.assertLessEqual(ai_filter.request_data_size([batch]), ai_filter.AI_REQUEST_DATA_BYTES)
            for _, left, right in pairs_of(batch):
                self.assertEqual((len(left["sources"]), len(right["sources"])), (5, 5))

    def test_structured_review_retries_only_once_and_rejects_bad_ids_and_quotes(self):
        plan = review.plan_review([candidate("真希", "跟随真希回营"), candidate("珍惜", "跟随珍惜回营")], batch_size=2)
        good = make_answer(plan.batches[0], lambda _: "review")["decisions"][0]
        for bad in ([], [good, good], [{**good, "pairId": "2:1"}], [{**good, "pairId": 1}],
                    [{**good, "pairId": "1:3"}], [{**good, "rightSource": good["leftSource"]}],
                    [{**good, "leftSource": "真希", "rightSource": "珍惜"}], [{**good, "decision": "merge"}],
                    [{**good, "reason": "  "}], [{**good, "word": "自造新词"}]):
            with self.subTest(bad=bad):
                invalid = json.dumps({"decisions": bad})
                complete = mock.Mock(return_value=invalid)
                with self.assertRaises(ai_filter.TermAiFilterError):
                    review.review_pairs(plan, SETTINGS, complete=complete)
                self.assertEqual(complete.call_count, 2)
                complete = mock.Mock(side_effect=[invalid, json.dumps({"decisions": [good]})])
                result = review.review_pairs(plan, SETTINGS, complete=complete)
                self.assertEqual(len(result["suggestions"]), 1)
                self.assertIn("违反协议", complete.call_args.args[0])
        duplicate = json.dumps({"decisions": [good]}).replace('"pairId":', '"pairId":"9:9","pairId":')
        with self.assertRaisesRegex(ai_filter.TermAiFilterError, "重复 JSON 字段"):
            review.review_pairs(plan, SETTINGS, complete=lambda *_: duplicate)

    def test_toneless_review_must_quote_the_corroborating_cue(self):
        rows = [
            candidate("璃月", "前往璃月", "主线任务：护送璃月回到北门。"),
            candidate("里月", "前往里月", "主线任务：护送里月回到北门。"),
        ]
        plan = review.plan_review(rows, batch_size=2)
        valid = make_answer(plan.batches[0], lambda _: "review")
        invalid = {"decisions": [{**valid["decisions"][0], "leftSource": "前往璃月", "rightSource": "前往里月"}]}
        with self.assertRaises(ai_filter.TermAiFilterError):
            review.review_pairs(plan, SETTINGS, complete=lambda *_: json.dumps(invalid))
        self.assertEqual(len(review.review_pairs(plan, SETTINGS, complete=lambda *_: json.dumps(valid))["suggestions"]), 1)

    def test_extracted_template_words_cannot_be_invented_as_standalone_ocr_quotes(self):
        rows = [
            {"word": "真希", "templates": [{"term": "真希", "source": "与真希交谈"}]},
            {"word": "珍惜", "contexts": ["与珍惜交谈"]},
            {"word": "针烯", "contexts": ["只见了与之无关的句子"]},
        ]
        plan = review.plan_review(rows, batch_size=30)
        batch, = plan.batches
        pair, = batch["pairs"]
        self.assertEqual([term["sources"] for term in batch["terms"]], [["与真希交谈"], ["与珍惜交谈"]])
        answer = make_answer(batch, lambda _: "review")
        answer["decisions"][0]["leftSource"] = "真希"
        self.assertEqual(answer["decisions"][0]["pairId"], pair["pairId"])
        with self.assertRaises(ai_filter.TermAiFilterError):
            review.review_pairs(plan, SETTINGS, complete=lambda *_: json.dumps(answer))
