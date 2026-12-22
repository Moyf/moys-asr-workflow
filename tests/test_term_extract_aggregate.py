"""term_extract.aggregate：事件聚合、变体分组与模板抽取。"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "term-extract"))

from term_extract.aggregate import (  # noqa: E402
    aggregate_events,
    extract_candidates,
    group_variants,
)


def block(text: str, t_ms: int, score: float = 0.9, box: tuple[int, int, int, int] = (10, 10, 100, 30), frame: str | None = None) -> dict[str, object]:
    return {"text": text, "score": score, "box": list(box), "tMs": t_ms, "frame": frame}


class EventTests(unittest.TestCase):
    def test_same_screen_boxes_do_not_inflate_sample_count(self) -> None:
        events = aggregate_events([
            block("星核", 0, score=0.8),
            block("星核", 0, score=1.0, box=(200, 10, 300, 30)),
            block("星核", 1000, score=0.6),
        ], fps=1.0)
        self.assertEqual(events[0]["hits"], 2)
        self.assertEqual(events[0]["rawBlockHits"], 3)
        self.assertEqual(events[0]["avgConf"], 0.8)

    def test_contiguous_hits_collapse_into_one_event(self) -> None:
        events = aggregate_events(
            [block("前往星核", 10_000), block("前往星核", 11_000), block("前往星核", 12_000)],
            fps=1.0,
        )
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["hits"], 3)
        self.assertEqual(events[0]["startMs"], 10_000)
        self.assertEqual(events[0]["endMs"], 12_000)

    def test_far_apart_hits_are_separate_events(self) -> None:
        events = aggregate_events(
            [block("真希", 10_000), block("真希", 600_000)],
            fps=1.0,
        )
        self.assertEqual(len(events), 2)
        self.assertEqual(events[0]["hits"], 1)

    def test_moved_position_stays_one_event(self) -> None:
        # 位置框变化不拆分事件：弹幕滚动/画面轻微变化仍是同一连续显示时段。
        events = aggregate_events(
            [block("任务栏", 10_000, box=(0, 0, 100, 20)), block("任务栏", 11_000, box=(500, 500, 620, 530))],
            fps=1.0,
        )
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["hits"], 2)

    def test_scrolling_danmaku_is_one_event(self) -> None:
        # 弹幕横向滚动：每帧位置都不同，时间连续即同一事件，不虚增独立事件数。
        blocks = [
            block("好可爱", t, box=(1_600 - t // 20, 40, 1_700 - t // 20, 80))
            for t in range(10_000, 14_000, 1_000)
        ]
        events = aggregate_events(blocks, fps=1.0)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["hits"], 4)

    def test_short_keys_are_dropped(self) -> None:
        events = aggregate_events([block("是", 1_000), block("B", 2_000)], fps=1.0)
        self.assertEqual(events, [])


class VariantTests(unittest.TestCase):
    def test_near_writings_grouped_with_all_variants_kept(self) -> None:
        blocks = [block("星核", t) for t in range(0, 9_000, 1_000)] + [block("星孩", 20_000), block("星孩", 21_000)]
        events = aggregate_events(blocks, fps=1.0)
        groups = group_variants(events)
        self.assertEqual(len(groups), 1)
        canonical = groups[0]["canonical"]
        variants = groups[0]["members"]
        self.assertEqual(canonical["text"], "星核")
        self.assertEqual(len(variants), 2)

    def test_distinct_models_not_merged(self) -> None:
        events = aggregate_events(
            [block("LJ-84", 1_000), block("LJ-85", 2_000), block("LJ-84", 3_000)],
            fps=1.0,
        )
        groups = group_variants(events)
        self.assertEqual(len(groups), 2)


class CandidateTests(unittest.TestCase):
    def test_obtained_rotating_template_terms_share_one_group_and_event(self) -> None:
        from term_extract.score import score_candidate

        words = ["AB1", "AC1", "AD1"]
        blocks = [block("获得" + words[i % 3], i * 1000, 0.9,
                        frame=f"frame-{i}.jpg") for i in range(12)]
        terms = extract_candidates(blocks, 1.0)
        self.assertEqual(len(terms), 1)
        candidate = terms[0]
        self.assertEqual(candidate["eventCount"], 1)
        self.assertEqual(candidate["hitCount"], 12)
        self.assertEqual(candidate["rawBlockHits"], 12)
        self.assertEqual(len(candidate["events"][0]["frames"]), 12)
        self.assertEqual(len(candidate["events"][0]["evidence"]), 12)
        self.assertEqual({t["term"] for t in candidate["templates"]}, set(words))
        self.assertEqual({v["text"]: v["count"] for v in candidate["variants"]},
                         {word: 4 for word in words if word != candidate["word"]})
        reason_keys = {r["key"] for r in score_candidate(candidate)["reasons"]}
        self.assertFalse({"event_count", "hit_count"} & reason_keys)

    def test_obtain_template_consumes_le_before_term(self) -> None:
        # 「获得了」优先当完整提示词消费：「获得了你的喵！」抽出「你的喵」，
        # 不再生出「了你的喵」；「获得/取得/拾取」原样保留。
        blocks = [
            block("获得了你的喵！", 0),
            block("获得白银", 5000),
            block("取得钥匙", 10_000),
            block("拾取火把", 15_000),
        ]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        self.assertEqual(set(candidates), {"你的喵", "白银", "钥匙", "火把"})
        self.assertEqual(candidates["你的喵"]["templates"],
                         [{"name": "obtain", "type": "道具", "term": "你的喵", "source": "获得了你的喵！"}])

    def test_direct_canonical_keeps_variant_template_time_and_evidence(self) -> None:
        blocks = [block("AB1", 0, 0.8, frame="direct.jpg"),
                  block("获得AC1", 1000, 0.6, frame="template.jpg")]
        terms = extract_candidates(blocks, 1.0)
        self.assertEqual(len(terms), 1)
        candidate = terms[0]
        self.assertEqual(candidate["word"], "AB1")
        self.assertEqual(candidate["eventCount"], 1)
        self.assertEqual(candidate["hitCount"], 2)
        self.assertEqual(candidate["avgConf"], 0.7)
        self.assertEqual(candidate["events"][0]["endMs"], 1000)
        self.assertEqual(candidate["events"][0]["frames"], ["direct.jpg", "template.jpg"])
        self.assertEqual(candidate["variants"], [{"text": "AC1", "count": 1}])
        self.assertEqual(candidate["templates"], [{"name": "obtain", "type": "道具",
                                                  "term": "AC1", "source": "获得AC1"}])
        self.assertIn("获得AC1", candidate["contexts"])

    def test_variant_template_is_retained_when_variant_already_has_direct_event(self) -> None:
        blocks = [block("AB1", 0), block("AB1", 1000), block("AC1", 2000),
                  block("获得AC1", 3000, frame="variant.jpg")]
        terms = [c for c in extract_candidates(blocks, 1.0) if c["word"] in ("AB1", "AC1")]
        self.assertEqual(len(terms), 1)
        self.assertEqual(terms[0]["hitCount"], 4)
        self.assertEqual(terms[0]["events"][0]["endMs"], 3000)
        self.assertEqual(terms[0]["events"][0]["frames"], ["variant.jpg"])
        self.assertEqual(terms[0]["templates"][0]["term"], "AC1")

    def test_context_prefixes_same_term_preserve_unique_sampling_and_sources(self) -> None:
        blocks = [block("前往星核", 0, frame="goto.jpg"),
                  block("获得星核", 0, frame="obtain.jpg"),
                  block("与星核交谈", 1000, frame="talk.jpg")]
        terms = [c for c in extract_candidates(blocks, 1.0) if c["word"] == "星核"]
        self.assertEqual(len(terms), 1)
        self.assertEqual(terms[0]["hitCount"], 2)
        self.assertEqual(terms[0]["rawBlockHits"], 3)
        self.assertEqual({t["type"] for t in terms[0]["templates"]}, {"地点", "道具", "人物"})
        self.assertEqual(set(terms[0]["events"][0]["frames"]), {"goto.jpg", "obtain.jpg", "talk.jpg"})

    def test_late_template_same_key_keeps_evidence_after_direct_sample_cap(self) -> None:
        blocks = [block("AB1", t * 1000, frame="direct.jpg") for t in range(4)]
        blocks.append(block("获得AB1", 4000, frame="late-template.jpg"))
        term = [c for c in extract_candidates(blocks, 1.0) if c["word"] == "AB1"][0]
        self.assertEqual(term["hitCount"], 5)
        self.assertIn({"frame": "late-template.jpg", "box": [10, 10, 100, 30], "tMs": 4000, "sourceText": "获得AB1"},
                      term["events"][0]["evidence"])

    def test_template_model_variants_do_not_expand_similarity_boundary(self) -> None:
        words = {"LJ-84", "LJ-85"}
        terms = [c for c in extract_candidates([block("获得LJ-84", 0), block("获得LJ-85", 1000)], 1.0)
                 if c["word"] in words]
        self.assertEqual({c["word"] for c in terms}, words)
        self.assertTrue(all(c["variants"] == [] for c in terms))

    def test_normalized_spelling_variations_are_preserved(self) -> None:
        candidate = [c for c in extract_candidates([block("AB1", 0), block("获得ab1", 1000)], 1.0)
                     if c["word"] in ("AB1", "ab1")][0]
        self.assertEqual(candidate["hitCount"], 2)
        self.assertEqual(candidate["variants"], [{"text": "ab1", "count": 1}])

    def test_alternating_variants_form_one_display_event(self) -> None:
        from term_extract.score import score_candidate

        words = ["星核", "星孩", "星珂"]
        blocks = [block(words[index % 3], index * 1000, score=0.6,
                        frame=f"frame-{index}.jpg") for index in range(12)]
        candidate = extract_candidates(blocks, fps=1.0)[0]
        self.assertEqual(candidate["eventCount"], 1)
        self.assertEqual(candidate["hitCount"], 12)
        self.assertEqual(candidate["events"][0]["startMs"], 0)
        self.assertEqual(candidate["events"][0]["endMs"], 11_000)
        self.assertEqual(len(candidate["events"][0]["frames"]), 12)
        self.assertEqual(len(candidate["events"][0]["evidence"]), 12)
        self.assertEqual({v["text"]: v["count"] for v in candidate["variants"]},
                         {word: 4 for word in words if word != candidate["word"]})
        reason_keys = {reason["key"] for reason in score_candidate(candidate)["reasons"]}
        self.assertFalse({"event_count", "hit_count"} & reason_keys)

    def test_variant_overlap_counts_unique_frames_and_weighted_confidence(self) -> None:
        blocks = [block("星核", 0, 0.9), block("星核", 1000, 0.9),
                  block("星孩", 1000, 0.6), block("星孩", 2000, 0.6)]
        candidate = extract_candidates(blocks, fps=1.0)[0]
        self.assertEqual(candidate["eventCount"], 1)
        self.assertEqual(candidate["hitCount"], 3)
        self.assertEqual(candidate["rawBlockHits"], 4)
        self.assertEqual(candidate["events"][0]["hits"], 3)
        self.assertEqual(candidate["avgConf"], 0.75)
        self.assertEqual(candidate["events"][0]["avgConf"], 0.75)

    def test_variant_counts_are_distinct_across_separate_events(self) -> None:
        blocks = [block("星核", t) for t in range(0, 5_000, 1000)]
        blocks += [block("星孩", 10_000), block("星孩", 20_000)]
        candidate = extract_candidates(blocks, fps=1.0)[0]
        self.assertEqual(candidate["word"], "星核")
        self.assertEqual(candidate["eventCount"], 3)
        self.assertEqual(candidate["variants"], [{"text": "星孩", "count": 2}])

    def test_batch_variants_use_source_local_time_and_sampling_rate(self) -> None:
        blocks = [
            {**block(word, t), "sourceId": source}
            for source in ("slow", "fast")
            for word, t in (("星核", 0), ("星核", 500), ("星孩", 3000))
        ]
        candidate, = extract_candidates(blocks, fps={"slow": .5, "fast": 2.})
        self.assertEqual(candidate["word"], "星核")
        self.assertEqual(candidate["hitCount"], 6)
        self.assertEqual(candidate["variants"], [{"text": "星孩", "count": 2}])
        self.assertEqual(
            [(e["sourceId"], e["startMs"], e["endMs"], e["hits"]) for e in candidate["events"]],
            [("slow", 0, 3000, 3), ("fast", 0, 500, 2), ("fast", 3000, 3000, 1)],
        )

    def test_template_source_dedup_retains_distinct_boxes_and_frame_times(self) -> None:
        blocks = [
            block("解锁技能「热情似火」", 0, frame="frame-a.jpg"),
            block("解锁技能「热情似火」", 0, box=(200, 10, 300, 30), frame="frame-a.jpg"),
            block("解锁技能「热情似火」", 1000, frame="frame-a.jpg"),
        ]
        candidate = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}["热情似火"]
        self.assertEqual(candidate["eventCount"], 1)
        self.assertEqual(candidate["hitCount"], 2)
        self.assertEqual(candidate["rawBlockHits"], 3)
        self.assertEqual(len(candidate["events"][0]["evidence"]), 3)

    def test_template_extraction_attaches_type_and_context(self) -> None:
        blocks = [
            block("前往星核", 10_000),
            block("与真希交谈", 20_000),
            block("获得 LJ-84", 30_000),
            block('解锁技能「热情似火」', 40_000),
            block("想要保存更改吗", 50_000),
        ]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        self.assertIn("星核", candidates)
        self.assertEqual(candidates["星核"]["typeGuess"], "地点")
        self.assertIn("真希", candidates)
        self.assertEqual(candidates["真希"]["typeGuess"], "人物")
        self.assertIn("LJ-84", candidates)
        self.assertEqual(candidates["LJ-84"]["typeGuess"], "型号")
        self.assertIn("热情似火", candidates)
        self.assertEqual(candidates["热情似火"]["typeGuess"], "技能")
        # 完整对白句也会成为候选（供人工/AI 排除），但保留上下文供筛选。
        self.assertTrue(candidates["想要保存更改吗"]["contexts"])

    def test_candidate_keeps_event_evidence(self) -> None:
        blocks = [
            block("星核", 10_000, frame="frame-a.jpg"),
            block("星核", 11_000, frame="frame-a.jpg"),
            block("星核", 300_000, frame="frame-b.jpg"),
        ]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        candidate = candidates["星核"]
        self.assertEqual(candidate["eventCount"], 2)
        self.assertEqual(candidate["hitCount"], 3)
        frames = {frame for event in candidate["events"] for frame in event["frames"]}
        self.assertEqual(frames, {"frame-a.jpg", "frame-b.jpg"})
        # 证据条目按 (帧, 文字框) 成对保留，确认页据此画框；同帧多次命中各留一条。
        self.assertEqual(
            candidate["events"][0]["evidence"],
            [
                {"frame": "frame-a.jpg", "box": [10, 10, 100, 30], "tMs": 10_000, "sourceText": "星核"},
                {"frame": "frame-a.jpg", "box": [10, 10, 100, 30], "tMs": 11_000, "sourceText": "星核"},
            ],
        )
        self.assertEqual(
            candidate["events"][1]["evidence"],
            [{"frame": "frame-b.jpg", "box": [10, 10, 100, 30], "tMs": 300_000, "sourceText": "星核"}],
        )

    def test_template_only_candidate_keeps_source_evidence(self) -> None:
        blocks = [block("前往虚空回廊", 5_000, frame="frame-c.jpg")]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        candidate = candidates["虚空回廊"]
        self.assertEqual(candidate["events"][0]["evidence"], [
            {"frame": "frame-c.jpg", "box": [10, 10, 100, 30], "tMs": 5000, "sourceText": "前往虚空回廊"},
        ])

    def test_template_dedup_same_block_matched_by_multiple_templates(self) -> None:
        # 「解锁技能「热情似火」」同时命中 unlock-skill 与 quoted 两个模板，
        # 同一来源块只算一次出现，不虚增伪事件数。
        blocks = [
            block("解锁技能「热情似火」", 18_000, frame="frame-d.jpg"),
            block("解锁技能「热情似火」", 19_000, frame="frame-e.jpg"),
        ]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        candidate = candidates["热情似火"]
        self.assertEqual(candidate["eventCount"], 1)
        self.assertEqual(candidate["hitCount"], 2)


class RuleExclusionTests(unittest.TestCase):
    def test_pure_numbers_and_times_never_become_candidates(self) -> None:
        # 纯数字与「数字:数字」时间（归一化后即纯数字键）不进候选列表。
        blocks = [
            block("150", 0), block("23", 1000), block("50", 2000),
            block("777", 3000), block("12:30", 4000), block("9:10", 5000),
        ]
        self.assertEqual({c["word"] for c in extract_candidates(blocks, fps=1.0)}, set())

    def test_alphanumeric_model_words_are_kept(self) -> None:
        # 字母数字混合词形不受纯数字排除影响（用户验收反例）。
        blocks = [block("12:30E车", 0), block("LJ-84", 1000), block("E5", 2000)]
        words = {c["word"] for c in extract_candidates(blocks, fps=1.0)}
        self.assertIn("12:30E车", words)
        self.assertIn("LJ-84", words)
        self.assertIn("E5", words)

    def test_pure_number_template_terms_are_excluded(self) -> None:
        # 模板抽出的纯数字同样不进候选；被模板吸收的整行也不再独立成候选。
        blocks = [block("获得 150", 0), block("获得7", 5000)]
        self.assertEqual({c["word"] for c in extract_candidates(blocks, fps=1.0)}, set())


class PrefixSuffixVariantTests(unittest.TestCase):
    def test_unconfirmed_and_ambiguous_truncations_stay_separate(self) -> None:
        for texts, expected in (
            (["痛镇", "苦痛镇"], {"痛镇", "苦痛镇"}),
            (["白银", "获得白银钥匙", "获得白银矿石"], {"白银", "白银钥匙", "白银矿石"}),
        ):
            with self.subTest(texts=texts):
                candidates = extract_candidates([block(text, i * 5000) for i, text in enumerate(texts)], fps=1.0)
                self.assertEqual({c["word"] for c in candidates}, expected)

    def test_fuzzy_canonical_cannot_bridge_two_confirmed_nested_terms(self) -> None:
        blocks = [block("青玉珠", 0), block("青玉珠", 1000),
                  block("获得青玉", 5000), block("获得青玉石", 10_000)]
        candidates = extract_candidates(blocks, fps=1.0)
        self.assertEqual({c["word"]: [t["term"] for t in c["templates"]] for c in candidates},
                         {"青玉": ["青玉"], "青玉石": ["青玉石"]})

    def test_truncated_suffix_joins_full_word_group(self) -> None:
        # 「痛镇」是「苦痛镇」丢首字截断，「欢迎来到苦痛镇」整行由模板抽出地名：
        # 两者都并入苦痛镇的组，不再独立成候选。
        blocks = [
            block("苦痛镇", 0, frame="banner-a.jpg"),
            block("苦痛镇", 600_000, frame="banner-b.jpg"),
            block("痛镇", 300_000),
            block("欢迎来到苦痛镇", 900_000, frame="welcome.jpg"),
        ]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        self.assertEqual(set(candidates), {"苦痛镇"})
        target = candidates["苦痛镇"]
        self.assertEqual(target["eventCount"], 4)
        self.assertIn({"text": "痛镇", "count": 1}, target["variants"])
        self.assertEqual(
            target["templates"],
            [{"name": "welcome", "type": "地名", "term": "苦痛镇", "source": "欢迎来到苦痛镇"}],
        )

    def test_model_number_remainder_is_not_merged(self) -> None:
        # 余段只剩 ASCII 字母数字时更像另一个型号（LJ-8/LJ-84、AB1/AB12），不合并。
        blocks = [
            block("LJ-8", 0), block("LJ-84", 600_000),
            block("AB1", 1_200_000), block("AB12", 1_800_000),
        ]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        self.assertEqual(set(candidates), {"LJ-8", "LJ-84", "AB1", "AB12"})

    def test_infix_substring_is_not_merged(self) -> None:
        # 「来到」在「远行来到边界镇」中间：前后缀规则不吸收中缀，避免并吞动词。
        blocks = [block("来到", 0), block("远行来到边界镇", 600_000)]
        words = {c["word"] for c in extract_candidates(blocks, fps=1.0)}
        self.assertEqual(words, {"来到", "远行来到边界镇"})

    def test_welcome_template_extracts_place_name(self) -> None:
        blocks = [
            block("欢迎来到苦痛镇", 10_000, frame="welcome.jpg"),
            block("欢迎来到虚空回廊……", 20_000),
        ]
        candidates = {c["word"]: c for c in extract_candidates(blocks, fps=1.0)}
        self.assertEqual(set(candidates), {"苦痛镇", "虚空回廊"})
        target = candidates["苦痛镇"]
        self.assertEqual(target["typeGuess"], "地名")
        self.assertEqual(target["templates"][0]["name"], "welcome")
        self.assertEqual(target["events"][0]["frames"], ["welcome.jpg"])


class WelcomeBoundaryTests(unittest.TestCase):
    def test_colon_and_semicolon_split_welcome_dialogue(self) -> None:
        # 中英文冒号/分号是对白分隔：只截取其前的地名，不把后半句带进热词。
        for punctuation in ("：", ":", "；", ";"):
            with self.subTest(punctuation=punctuation):
                blocks = [block(f"欢迎来到新城{punctuation}快跑！", i * 5000) for i in range(2)]
                candidates = extract_candidates(blocks, fps=1.0)
                self.assertEqual([c["word"] for c in candidates], ["新城"])
                self.assertEqual(candidates[0]["templates"][0]["name"], "welcome")

    def test_abbreviated_english_place_name_keeps_original_line(self) -> None:
        # 「St. Denis」的缩写点不是句读：不自动截成「St」，整行保留供人工复核。
        blocks = [block("欢迎来到St. Denis!", i * 5000) for i in range(2)]
        candidates = extract_candidates(blocks, fps=1.0)
        self.assertEqual([c["word"] for c in candidates], ["欢迎来到St. Denis!"])
        self.assertEqual(candidates[0]["templates"], [])
        for variant in ("欢迎来到St.Denis!", "欢迎来到Dr. Who?"):
            with self.subTest(variant=variant):
                words = {c["word"] for c in extract_candidates([block(variant, 0)], fps=1.0)}
                self.assertNotIn("St", words)
                self.assertNotIn("Dr", words)

    def test_trailing_period_still_extracts_place_name(self) -> None:
        # 行尾的英文句点与中文句号仍是句读；中文句号后接正文也不受影响。
        for text, expected in (
            ("欢迎来到王城.", "王城"),
            ("欢迎来到王城. ", "王城"),
            ("欢迎来到苦痛镇。欢迎回来", "苦痛镇"),
        ):
            with self.subTest(text=text):
                candidates = extract_candidates([block(text, 0)], fps=1.0)
                self.assertEqual([c["word"] for c in candidates], [expected])


if __name__ == "__main__":
    _ = unittest.main()
