"""Regression cases for #558. No live API, user data or credentials."""

import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from maw.postprocess import (
    LlmPostprocessRequest,
    OutputMode,
    PostprocessStepError,
    run_llm_postprocess,
)
from maw.postprocess_boundary_edits import BoundaryCheckpoint, decode_edits, resolve_edits
from maw.postprocess_io import read_project
from maw.postprocess_llm import LlmClientError
from tests.test_postprocess_resegment import timed
from tests.track_helpers import main_segments


KEEP = {"add": [], "remove": []}
SPLIT = {"add": [1], "remove": []}


def reply(edit):
    return {"draft": json.dumps(edit)}


# Original spoken passages. Each row is a complete reading group. The
# separator is a test-only item boundary, never part of the transcript.
JAPANESE_PASSAGES = (
    (
        "明日の|朝は|少し|早めに|起きて、",
        "駅の|近くで|友人と|待ち合わせ、",
        "始発の|電車に|乗る|予定です。",
        "もし|雨が|降って|いたら、",
        "海沿いの|道を|歩くのは|やめて、",
        "博物館で|展示を|見たあと、",
        "商店街の|小さな|喫茶店で、",
        "昼ご飯を|食べようと|思います。",
        "帰りの|切符も|予約しました。",
    ),
    (
        "録音が|終わったら、",
        "最初に|音声を|聞き直して、",
        "話し手が|変わる|ところや、",
        "少し|長い|間が|ある|ところに、",
        "目印を|付けて|おきます。",
        "そのあとで|字幕を|確認しながら、",
        "数字や|名前の|間違いを|直し、",
        "最後に|もう一度|映像を|再生して、",
        "読みやすいか|確かめて|ください。",
    ),
    (
        "来月から|始まる|改修工事に|伴い、",
        "図書館の|正面玄関が、",
        "しばらく|使えなくなるため、",
        "大きな|荷物を|お持ちの|方や、",
        "車椅子を|ご利用の|方は、",
        "建物の|裏側にある|階段を|避け、",
        "案内板の|矢印に|沿って、",
        "駐車場の|奥の|通路を|進み、",
        "東側の|扉から|お入り|ください。",
    ),
)


class BoundaryEditsTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.dict(os.environ, MAW_APP_DATA_ROOT=str(self.root)))
        self.src = self.root / "input.mosp"
        self.delay = self.enterContext(patch("maw.postprocess_resegment._backoff"))

    def process(
        self, segments, complete, *, packed=False, model="mock", cancelled=None, metadata=None, **options
    ):
        raw = json.dumps({"segments": segments, **(metadata or {})}, ensure_ascii=False)
        self.src.write_text(raw, encoding="utf8")
        request = LlmPostprocessRequest(
            self.src,
            None,
            OutputMode.BOTH,
            "resegment",
            "",
            boundary_profile=("test", model),
            pack_boundaries=packed,
            **options,
        )
        try:
            artifact = run_llm_postprocess(
                request, complete=complete, is_cancelled=cancelled
            )
        finally:
            self.assertEqual(self.src.read_text(encoding="utf8"), raw)
        return artifact, read_project(artifact.project_path)

    def blocks(self, n):
        rows = [timed(f"词{i}", ["词", str(i)], 3000 * i) for i in range(n)]
        for row in rows:
            row["items"][0]["end"] = row["items"][1]["start"] = row["start"] + 600
            row["end"] = row["items"][1]["end"] = row["start"] + 1200
        return rows

    def test_local_numbering_implicit_tail_final_cuts_and_word_times(self):
        segments = [
            timed("第一句", ["第一", "句"]),
            timed("第二句", ["第二", "句"], 500),
        ]

        def complete(prompt, blocks):
            self.assertNotIn("c000", json.dumps(blocks))
            self.assertEqual(blocks[0]["cuts"], [2])
            self.assertEqual(blocks[0]["marked"], "第一[1]句[2]第二[3]句")
            self.assertEqual(blocks[0]["text"], "第一句第二句")
            self.assertEqual(blocks[0]["allowed"], [1, 2, 3])
            return reply({"cuts": [3]})

        _, project = self.process(segments, complete)
        self.assertEqual([s["text"] for s in main_segments(project)], ["第一句第二", "句"])
        self.assertEqual(
            [i for s in main_segments(project) for i in s["items"]],
            [i for s in segments for i in s["items"]],
        )

    def test_strict_edits_and_complete_wrappers(self):
        block = {"cuts": [2], "units": [1, 2, 3, 4]}
        self.assertEqual(resolve_edits(block, {"cuts": []}), [4])
        self.assertEqual(resolve_edits(block, {"cuts": [2]}), [2, 4])
        for value in [None, "1", [1, 1], [True], [1.0], [0], [4], [3, 2]]:
            with self.assertRaises(ValueError):
                resolve_edits(block, {"cuts": value})
        self.assertEqual(resolve_edits(block, KEEP), [2, 4])
        for bad in [[True], [1.0], [0], [4], [2], [3, 1], [1, 1], ["1"]]:
            with self.assertRaises(ValueError):
                resolve_edits(block, {"add": bad, "remove": []})
        for bad in [{"remove": [3], "add": []}, {}, {**KEEP, "text": "改写"}]:
            with self.assertRaises(ValueError):
                resolve_edits(block, bad)
        for draft in ['{"add":[],"remove":[],"add":[1]}', '{"add":[]', "[]"]:
            with self.assertRaises(ValueError):
                decode_edits({"draft": draft}, 1)
        wrapped = chr(96) * 3 + 'json\n{"add":[],"remove":[]}\n' + chr(96) * 3
        self.assertEqual(decode_edits({"draft": wrapped}, 1)["1"], KEEP)

    def test_each_packed_block_has_its_own_implicit_tail_and_existing_cuts(self):
        def complete(prompt, blocks):
            self.assertEqual(len(blocks), 2)
            self.assertEqual(blocks[0]["marked"], "甲[1]乙")
            self.assertEqual(blocks[1]["marked"], "丙[1]丁")
            self.assertEqual([b["cuts"] for b in blocks], [[1], []])
            return reply({"1": {"cuts": []}, "2": {"cuts": [1]}})

        segments = [timed("甲", ["甲"]), timed("乙", ["乙"], 500), timed("丙丁", ["丙", "丁"], 3000)]
        artifact, project = self.process(segments, complete, packed=True)
        self.assertEqual(artifact.stats["requests"], 1)
        self.assertEqual([s["text"] for s in main_segments(project)], ["甲乙", "丙丁"])

    def test_redundant_additions_must_accompany_a_real_unambiguous_edit(self):
        block = {"cuts": [2], "units": [1, 2, 3, 4]}
        self.assertEqual(resolve_edits(block, {"add": [1, 2, 4], "remove": []}), [1, 2, 4])
        self.assertEqual(resolve_edits(block, {"add": [4], "remove": [2]}), [4])
        for add, remove in [
            ([2, 4], []), ([1, 2], [2]), ([1], [3]), ([1], [4]), ([1, 5], []),
            ([1, 4, 4], []), ([4, 1], []), ([True, 4], []), ([1, 4.0], []),
        ]:
            with self.subTest(add=add, remove=remove), self.assertRaises(ValueError):
                resolve_edits(block, {"add": add, "remove": remove})

    def test_duplicate_field_or_block_id_only_retries_the_ambiguous_decision(self):
        for draft in ('{"1":{"cuts":[1]},"2":{"cuts":[],"cuts":[1]}}',
                      '{"1":{"cuts":[1]},"2":{"cuts":[]},"2":{"cuts":[1]}}'):
            calls = []

            def complete(_, blocks):
                calls.append([block["text"] for block in blocks])
                return {"draft": draft} if len(calls) == 1 else reply(KEEP)

            art, project = self.process(self.blocks(2), complete, packed=True)
            self.assertEqual(calls, [["词0", "词1"], ["词1"]])
            self.assertEqual([s["text"] for s in main_segments(project)], ["词", "0", "词1"])
            self.assertEqual((art.stats["localChanges"], art.stats["aiChanges"]), (0, 1))

    def test_early_auth_failure_saves_valid_later_block_from_same_reply(self):
        def complete(_, blocks):
            if len(blocks) == 3:
                return reply({"1": SPLIT, "3": SPLIT})
            raise LlmClientError("invalid", category="provider_response", status_code=401)

        with self.assertRaises(PostprocessStepError):
            self.process(self.blocks(3), complete, packed=True)
        self.assertFalse(list(self.root.glob("*.srt")))
        art, project = self.process(self.blocks(3), lambda *_: reply(KEEP))
        self.assertEqual((art.stats["restoredBatches"], art.stats["requests"]), (2, 1))
        self.assertEqual([s["text"] for s in main_segments(project)], ["词", "0", "词1", "词", "2"])

    def test_separate_punctuation_keeps_english_words_and_word_limit(self):
        cues = [timed("Hello.", ["Hello", "."]), timed("Good morning", ["Good", "morning"], 500)]
        def complete(_, blocks):
            self.assertEqual(blocks[0]["text"], "Hello. Good morning")
            self.assertIn("] Good", blocks[0]["marked"])
            return reply({"cuts": []})

        for maximum in (3, 2):
            _, project = self.process(cues, complete, asr_max_words=maximum, metadata={"split_mode": "word"})
            result = main_segments(project)
            self.assertEqual([s["text"] for s in result],
                             ["Hello. Good morning"] if maximum == 3 else ["Hello.", "Good morning"])

    def test_english_sentence_ending_in_a_number_separates_the_next_word(self):
        cues = [timed("In 2024.", ["In", "2024", "."]), timed("Next", ["Next"], 700)]
        def complete(_, blocks):
            self.assertEqual(blocks[0]["text"], "In 2024. Next")
            return reply({"cuts": []})
        _, project = self.process(cues, complete)
        self.assertEqual([s["text"] for s in main_segments(project)], ["In 2024. Next"])

    def test_redundant_tail_does_not_bypass_word_guards_or_force_a_second_call(self):
        segments = [timed("60fps", ["60", "fps"]), timed("你好", ["你", "好"], 3000)]
        art, project = self.process(segments, lambda *_: reply({"add": [1, 2], "remove": []}))
        self.assertEqual(art.stats["requests"], 4)
        self.assertEqual(art.stats["fallbackBatches"], 1)
        self.assertEqual([s["text"] for s in main_segments(project)], ["60fps", "你好"])

    def test_final_retry_excludes_protected_positions_from_suggestions(self):
        prompts = []

        def complete(prompt, blocks):
            prompts.append(prompt)
            return reply(SPLIT if len(prompts) < 3 else {"add": [2], "remove": []})

        source = timed("60fps视频", ["60", "fps", "视频"])
        source["items"][-1]["end"] = source["end"] = 1200
        art, project = self.process([source], complete)
        self.assertEqual(art.stats["requests"], 3)
        self.assertIn("严禁在 [1]", prompts[-1])
        self.assertIn("cuts 编号范围仅限 [2]", prompts[-1])
        self.assertEqual([s["text"] for s in main_segments(project)], ["60fps", "视频"])

    def test_only_bad_block_retried_preserved_and_resumed(self):
        calls = []

        def complete(prompt, blocks):
            calls.append(blocks)
            if len(blocks) > 1:
                return reply({"1": SPLIT, "2": {"add": [2], "remove": []}, "3": SPLIT})
            return reply({"add": [2], "remove": []})

        segments = self.blocks(3)
        art, project = self.process(segments, complete, packed=True)
        self.assertEqual([len(b) for b in calls], [3, 1, 1])
        self.assertEqual(art.stats["fallbackBatches"], 1)
        self.assertEqual(art.stats["requests"], 3)
        self.assertEqual(
            [s["text"] for s in main_segments(project)], ["词", "0", "词1", "词", "2"]
        )
        self.assertEqual(main_segments(project)[2]["items"], segments[1]["items"])
        self.assertEqual(project["markers"]["items"][0]["review"]["status"], "pending")
        self.assertTrue(art.diagnostic_path.is_file())
        cache = next((self.root / "resegment").glob("*.json"))
        self.assertNotIn("词", cache.read_text(encoding="utf8"))
        art, project = self.process(segments, lambda *_: reply(SPLIT))
        self.assertEqual((art.stats["restoredBatches"], art.stats["requests"]), (2, 1))
        self.assertEqual(len(main_segments(project)), 6)
        self.assertEqual(json.loads(cache.read_text()), {})

    def test_cancel_after_reply_checkpoints_all_valid_blocks_without_output(self):
        cancelled = threading.Event()

        def complete(_, blocks):
            cancelled.set()
            return reply({"1": SPLIT, "2": SPLIT, "3": SPLIT})

        segments = self.blocks(3)
        with self.assertRaises(LlmClientError) as caught:
            self.process(segments, complete, packed=True, cancelled=cancelled.is_set)
        self.assertEqual(caught.exception.category, "cancelled")
        self.assertFalse(list(self.root.glob("*.srt")))
        art, project = self.process(segments, lambda *_: self.fail("all replies already paid"))
        self.assertEqual((art.stats["restoredBatches"], art.stats["requests"]), (3, 0))
        self.assertEqual([i for s in main_segments(project) for i in s["items"]],
                         [i for s in segments for i in s["items"]])

    def test_cancel_invalidates_changed_model_or_input_and_keeps_prior_batch(self):
        calls = []

        def complete(prompt, blocks):
            calls.append(1)
            if len(calls) == 2:
                raise LlmClientError("cancel", category="cancelled")
            return reply(SPLIT)

        segments = self.blocks(2)
        with self.assertRaises(LlmClientError):
            self.process(segments, complete)
        self.assertFalse(list(self.root.glob("*.srt")))
        for rows, model in [(self.blocks(3), "mock"), (segments, "new")]:
            art, _ = self.process(rows, lambda *_: reply(KEEP), model=model)
            self.assertEqual(art.stats["restoredBatches"], 0)
        art, _ = self.process(segments, lambda *_: reply(KEEP))
        self.assertEqual(art.stats["restoredBatches"], 1)

    def test_checkpoint_retries_one_write_without_repeating_a_model_call(self):
        from maw.postprocess_io import _atomic_write

        warnings = []
        checkpoint = BoundaryCheckpoint(("test",), "prompt", [], [], warnings)
        attempts = []

        def transient(path, text):
            attempts.append(text)
            if len(attempts) == 1:
                raise PermissionError("busy")
            _atomic_write(path, text)

        with patch("maw.postprocess_boundary_edits._atomic_write", side_effect=transient):
            checkpoint.save(1, SPLIT)
            checkpoint.save(2, KEEP)
        self.assertEqual(len(attempts), 3)
        self.assertEqual(warnings, [])
        self.assertEqual(json.loads(checkpoint.path.read_text()), {"1": SPLIT, "2": KEEP})
        with patch("maw.postprocess_boundary_edits._atomic_write", side_effect=OSError) as write:
            checkpoint.save(3, SPLIT)
            checkpoint.save(4, KEEP)
        self.assertEqual(write.call_count, 2)
        self.assertEqual(len(warnings), 1)
        restored = BoundaryCheckpoint(("test",), "prompt", [], [], warnings)
        self.assertEqual(restored.edits, {"1": SPLIT, "2": KEEP})

    def test_network_rate_limit_and_auth_have_distinct_policies(self):
        errors = [522, 429]

        def complete(prompt, blocks):
            if errors:
                raise LlmClientError(
                    "gateway", category="provider_response", status_code=errors.pop(0)
                )
            return reply(KEEP)

        art, _ = self.process(self.blocks(1), complete)
        self.assertEqual(art.stats["requests"], 3)
        self.assertEqual([c.args[0] for c in self.delay.call_args_list], [1, 10])
        errors.append(401)
        with self.assertRaises(PostprocessStepError):
            self.process(self.blocks(1), complete)
        self.assertEqual(self.delay.call_count, 2)

    def test_hundred_character_japanese_runs_with_and_without_punctuation(self):
        from maw.subtitle_segmentation import body_character_count
        for passage in JAPANESE_PASSAGES:
            for punctuated in (True, False):
                with self.subTest(passage=passage[0], punctuation=punctuated):
                    words = [word if punctuated else word.rstrip("、。")
                             for row in passage for word in row.split("|")]
                    source = timed("".join(words), words)
                    self.assertGreaterEqual(body_character_count(source["text"]), 100)
                    _, project = self.process([source], lambda *_: reply({"cuts": []}))
                    result = main_segments(project)
                    self.assertGreater(len(result), 1)
                    self.assertEqual(bool(project.get("markers", {}).get("items")), not punctuated)
                    self.assertEqual("".join(s["text"] for s in result), source["text"])
                    self.assertEqual([i for s in result for i in s["items"]], source["items"])
                    for cue in result:
                        self.assertLessEqual(body_character_count(cue["text"]), 18)
                        self.assertEqual((cue["start"], cue["end"]),
                                         (cue["items"][0]["start"], cue["items"][-1]["end"]))

    def test_japanese_pause_and_punctuation_are_preferred_to_arbitrary_cuts(self):
        for punctuated in (True, False):
            rows = JAPANESE_PASSAGES[0]
            words = []
            ends = []
            for row in rows:
                words.extend(w if punctuated else w.rstrip("、。") for w in row.split("|"))
                ends.append(len(words))
            source = timed("".join(words), words)
            if not punctuated:
                for i, item in enumerate(source["items"]):
                    delay = sum(end <= i for end in ends) * 500
                    item["start"] += delay
                    item["end"] += delay
                source["end"] = source["items"][-1]["end"]
            _, project = self.process([source], lambda *_: reply({"cuts": []}))
            self.assertFalse(project.get("markers", {}).get("items"))
            self.assertEqual([s["end"] for s in main_segments(project)],
                             [source["items"][e-1]["end"] for e in ends])

    def test_character_timed_japanese_no_punctuation_is_flagged_after_local_split(self):
        from maw.subtitle_segmentation import body_character_count
        for rows in JAPANESE_PASSAGES:
            text = "".join(rows).replace("|", "").replace("、", "").replace("。", "")
            source = timed(text, list(text))
            _, project = self.process([source], lambda *_: reply({"cuts": []}))
            cues = main_segments(project)
            self.assertEqual("".join(c["text"] for c in cues), text)
            self.assertTrue(all(body_character_count(c["text"]) <= 18 for c in cues))
            self.assertEqual([i for c in cues for i in c["items"]], source["items"])
            marker, = project["markers"]["items"]
            self.assertEqual((marker["start"], marker["end"]), (0, source["end"]))
            self.assertEqual(marker["review"]["status"], "pending")

    def test_partial_timing_keeps_original_and_flags_only_the_bad_cue(self):
        for partial in (True, False):
            with self.subTest(partial=partial):
                words = [w for line in JAPANESE_PASSAGES[1] for w in line.split("|")]
                broken = timed("".join(words), words)
                if partial:
                    del broken["items"][8]
                else:
                    del broken["items"]
                good = timed("".join(words), words, broken["end"] + 500)
                art, project = self.process([broken, good], lambda *_: reply({"cuts": []}))
                self.assertEqual(art.stats["requests"], 1)
                self.assertEqual(art.stats["localBatches"], 1)
                first, *rest = main_segments(project)
                for key in ("start", "end", "text", "items"):
                    self.assertEqual(first.get(key), broken.get(key))
                self.assertGreater(len(rest), 1)
                self.assertEqual("".join(c["text"] for c in rest), good["text"])
                marker, = project["markers"]["items"]
                self.assertEqual((marker["start"], marker["end"]), (0, broken["end"]))
                self.assertEqual(marker["review"]["status"], "pending")

    def test_oversized_merge_of_readable_cues_falls_back_without_retiming(self):
        segments = [timed(line.replace("|", ""), line.split("|"), i * 1300)
                    for i, line in enumerate(JAPANESE_PASSAGES[0])]
        for mode in ("inherit", "unlimited"):
            _, project = self.process(segments, lambda *_: reply({"cuts": []}), limit_mode=mode)
            self.assertEqual([(s["text"], s["start"], s["end"]) for s in main_segments(project)],
                             [(s["text"], s["start"], s["end"]) for s in segments])

    def test_inherited_limit_prefers_project_then_launcher_and_custom_can_override(self):
        from maw.subtitle_segmentation import body_character_count
        words = list("来週、新しい駅の前で待ち合わせをしましょう。")
        source = timed("".join(words), words)
        limits = {"asr_limits": {"max_len": 8, "max_words": 4}, "split_mode": "continuous"}
        for options, maximum in [
            ({"metadata": limits, "asr_max_len": 14}, 8),
            ({"asr_max_len": 14}, 14),
            ({"metadata": limits, "limit_mode": "custom", "max_chars": 5}, 5),
            ({"metadata": limits, "limit_mode": "unlimited"}, 0),
        ]:
            seen = []
            def complete(prompt, blocks):
                seen.append(prompt)
                return reply({"cuts": []})
            _, project = self.process([source], complete, **options)
            result = main_segments(project)
            if maximum:
                self.assertIn(f"最多 {maximum} ", seen[0])
                count = len if options.get("limit_mode") == "custom" else body_character_count
                self.assertTrue(all(count(s["text"]) <= maximum for s in result))
            else:
                self.assertEqual(len(result), 1)
        source = timed("はい、次です。", ["はい、", "次です。"])
        _, project = self.process([source], lambda *_: reply({"cuts": []}), asr_max_len=5)
        self.assertEqual(len(main_segments(project)), 1)

    def test_word_mode_uses_word_ceiling_and_preserves_source_tokens(self):
        words = ["Please", "save", "the", "file", "before", "you", "close", "the", "window."]
        source = timed(" ".join(words), words)
        meta = {"asr_limits": {"max_len": 2, "max_words": 4}, "split_mode": "word"}
        _, project = self.process([source], lambda *_: reply({"cuts": []}), metadata=meta)
        result = main_segments(project)
        self.assertTrue(all(len(s["text"].split()) <= 4 for s in result))
        self.assertEqual([i for s in result for i in s["items"]], source["items"])
        self.assertEqual(len(result), 3)

    def test_exhausted_model_falls_back_to_local_limit_and_reports_one_review_per_batch(self):
        words = [part for line in JAPANESE_PASSAGES[0] for part in line.split("|")]
        source = timed("".join(words), words)
        for options, maximum in [({"metadata": {"asr_limits": {"max_len": 14, "max_words": 6}}}, 14),
                                 ({"limit_mode": "custom", "max_chars": 12}, 12)]:
            art, project = self.process([source], lambda *_: {"draft": "invalid"}, **options)
            rows = main_segments(project)
            self.assertEqual("".join(s["text"] for s in rows), source["text"])
            self.assertEqual([i for s in rows for i in s["items"]], source["items"])
            self.assertTrue(all(len(s["text"].rstrip("、。")) <= maximum for s in rows))
            self.assertEqual((art.stats["sourceCues"], art.stats["outputCues"]), (1, len(rows)))
            self.assertEqual((art.stats["localChanges"], art.stats["aiChanges"]), (1, 0))
            self.assertEqual((art.stats["requests"], art.stats["fallbackBatches"], art.stats["reviewBatches"]), (3, 1, 1))
            self.assertTrue(art.diagnostic_path.is_file())
            self.assertEqual(project["markers"]["items"][0]["review"]["status"], "pending")

    def test_stop_sending_after_three_failures_still_limits_later_timed_cues(self):
        cues = [timed("字" * 24, ["字"] * 24, i * 8000) for i in range(5)]
        def offline(*_):
            raise LlmClientError("offline", category="network")
        art, project = self.process(cues, offline)
        self.assertEqual((art.stats["requests"], art.stats["fallbackBatches"]), (9, 5))
        self.assertEqual((art.stats["localChanges"], art.stats["aiChanges"], art.stats["reviewBatches"]), (5, 0, 5))
        rows = main_segments(project)
        self.assertEqual([w for s in rows for w in s["items"]], [w for s in cues for w in s["items"]])
        self.assertTrue(all(len(s["text"]) <= 18 for s in rows))

    def test_unlimited_repairs_dangling_kana_without_forcing_a_long_cue_to_split(self):
        words = list("これは長い字幕です" * 5)
        cues = [timed("デザ", ["デ", "ザ"]), timed("インです", ["イン", "です"], 450),
                timed("".join(words), words, 3000)]
        art, project = self.process(cues, lambda *_: reply(KEEP), limit_mode="unlimited")
        self.assertEqual([s["text"] for s in main_segments(project)], ["デザインです", "".join(words)])
        self.assertEqual((art.stats["localChanges"], art.stats["aiChanges"]), (1, 0))

    def test_adjustments_count_only_groups_retained_after_manual_review(self):
        cues = [timed("デザ", ["デ", "ザ"]), timed("インです", ["イン", "です"], 450),
                timed("次の", ["次の"], 900), timed("予定", ["予定"], 1200)]

        for accepted, expected in [(0, (0, 0)), (1, (1, 0)), (2, (0, 1)), ("markers", (0, 0))]:
            def review(view):
                if accepted == "markers":
                    return {"action": "markers"}
                return {"action": "apply", "decisions": [
                    {"id": group["id"], "choice": "accept" if index == accepted else "keep"}
                    for index, group in enumerate(view["groups"], 1)]}
            art, project = self.process(cues, lambda *_: reply({"cuts": [4]}), review=review)
            self.assertEqual((art.stats["localChanges"], art.stats["aiChanges"]), expected)
            self.assertEqual(len(main_segments(project)), 4 - sum(expected))

    def test_restoring_original_boundaries_with_a_color_edit_is_not_a_split(self):
        cue = timed("字词时间完全保留", list("字词时间完全保留"))

        def review(view):
            group, = view["groups"]
            join = next(a for a in group["alternatives"] if a["type"] == "join")
            return {"action": "apply", "decisions": [{
                "id": group["id"], "choice": "edit", "alternativeId": join["id"],
                "rows": [{"text": cue["text"], "colors": [[0, 2, "#168A69"]], "bold": []}],
            }]}

        art, project = self.process([cue], lambda *_: reply({"cuts": [4]}), review=review)
        self.assertEqual(len(main_segments(project)), 1)
        self.assertEqual((art.stats["localChanges"], art.stats["aiChanges"]), (0, 0))

    def test_local_and_ai_changes_are_counted_only_where_the_final_boundaries_changed(self):
        cues = [timed("デザ", ["デ", "ザ"]), timed("インです", ["イン", "です"], 450),
                timed("次の", ["次の"], 900), timed("予定", ["予定"], 1200)]
        for cuts, expected in [([2, 4, 5], (1, 0)), ([4], (1, 1)), ([], (0, 1))]:
            art, project = self.process(cues, lambda *_: reply({"cuts": cuts}))
            self.assertEqual((art.stats["localChanges"], art.stats["aiChanges"]), expected)
            self.assertEqual(art.stats["outputCues"], len(main_segments(project)))
            self.assertEqual(art.stats["reviewBatches"], 0)

    def test_stop_after_three_exhausted_blocks(self):
        calls = []

        def broken(prompt, blocks):
            calls.append(1)
            return {"draft": "invalid"}

        with self.assertRaisesRegex(ValueError, "连续 3 批"):
            self.process(self.blocks(10), broken)
        self.assertEqual(len(calls), 9)
        self.assertFalse(list(self.root.glob("*.srt")))

    def test_stop_saves_valid_fourth_block_from_paid_reply(self):
        segments = self.blocks(4)
        def complete(_, blocks):
            return reply({"4": {"cuts": [1]}} if len(blocks) == 4 else {})

        partial, output = self.process(segments, complete, packed=True)
        self.assertEqual(partial.stats["fallbackBatches"], 3)
        self.assertEqual(partial.stats["restoredBatches"], 0)
        self.assertEqual([s["text"] for s in main_segments(output)][-2:], ["词", "3"])
        cache = next((self.root / "resegment").glob("*.json"))
        self.assertEqual(json.loads(cache.read_text()), {"4": {"cuts": [1]}})
        art, project = self.process(segments, lambda *_: reply({"cuts": []}))
        self.assertEqual(art.stats["restoredBatches"], 1)
        self.assertEqual([s["text"] for s in main_segments(project)][-2:], ["词", "3"])

    def test_valid_reply_survives_disabled_checkpoint_storage(self):
        cp = BoundaryCheckpoint((), "", [], [], [])
        cp.save(4, KEEP)
        self.assertEqual(cp.edits, {"4": KEEP})

    def test_prefetch_cancellation_does_not_lose_pending_block_or_hide_original_error(self):
        from concurrent.futures import Future
        from types import SimpleNamespace
        from maw.postprocess_pipeline import PostprocessCancelled
        from maw.postprocess_resegment import _save_pending, source_units

        future = Future()
        future.set_exception(PostprocessCancelled("cancelled"))
        transport = SimpleNamespace(pending={1: SPLIT}, ahead=(2, [{}], future))
        cp = BoundaryCheckpoint((), "", [], [], [])
        units = source_units(self.blocks(1)[0], 0)
        batches = [[{"id": "c0001", "items": [{"text": u.text} for u in units]}]]
        _save_pending(transport, batches, {0: units}, cp)
        self.assertEqual(cp.edits, {"1": SPLIT})

    def test_dense_request_restarts_numbering_only_at_existing_sentence_ends(self):
        words = ["今日", "も", "元気", "です。"]
        segments = [timed("".join(words), words, i * 900) for i in range(24)]
        def complete(prompt, blocks):
            self.assertEqual(len(blocks), 4)
            for block in blocks:
                self.assertNotIn("packGroup", block)
                self.assertEqual(block["cuts"], [4, 8, 12, 16, 20])
                self.assertEqual(block["sentenceEnds"], block["cuts"])
            return reply({str(b["block"]): {"cuts": b["cuts"]} for b in blocks})
        art, project = self.process(segments, complete, packed=True)
        self.assertEqual(art.stats["requests"], 1)
        self.assertEqual([s["items"] for s in main_segments(project)], [s["items"] for s in segments])

    def test_unknown_speaker_cannot_bridge_dialogue(self):
        segments = [
            timed("はい", ["はい"], speaker="A"),
            timed("次", ["次"], 300),
            timed("いいえ", ["いいえ"], 600, speaker="B"),
        ]
        _, project = self.process(segments, lambda *_: self.fail("No editable boundary"))
        self.assertEqual([s.get("speaker") for s in main_segments(project)], ["spk-001", None, "spk-002"])

    def test_manual_main_track_split_mode_wins_over_asr_guess(self):
        source = timed("今日は駅まで歩きます", list("今日は駅まで歩きます"))
        metadata = {"split_mode": "word", "multi_subtitle": {"main_split_mode": "continuous"}}
        _, project = self.process([source], lambda *_: reply(KEEP), metadata=metadata, asr_max_len=6)
        self.assertGreater(len(main_segments(project)), 1)

    def test_regular_new_cuts_with_no_break_evidence_fall_back_for_review(self):
        text = "みんなで近くの公園まで歩きました"
        source = timed(text, list(text))
        # Each two-item group lasts 600 ms, above the flash protection threshold.
        for i, item in enumerate(source["items"]):
            item.update(start=i * 300, end=(i + 1) * 300)
        source["end"] = source["items"][-1]["end"]
        art, project = self.process([source], lambda *_: reply({"cuts": list(range(2, 15, 2))}))
        self.assertEqual([s["text"] for s in main_segments(project)], [text])
        self.assertTrue(any("固定词项" in w for w in art.warnings))
        self.assertEqual(project["markers"]["items"][0]["review"]["status"], "pending")

    def test_six_equal_interval_cuts_ignore_short_first_group(self):
        text = "みんなで近くの公園まで歩いて帰り道に店へ寄って飲み物を買いました"
        source = timed(text, list(text))
        for i, item in enumerate(source["items"]):
            item.update(start=i * 300, end=(i + 1) * 300)
        source["end"] = source["items"][-1]["end"]
        artifact, output = self.process([source], lambda *_: reply({"cuts": [3, 8, 13, 18, 23, 28]}),
                                        limit_mode="unlimited")
        self.assertEqual([s["text"] for s in main_segments(output)], [text])
        self.assertTrue(any("固定词项" in warning for warning in artifact.warnings))
        self.assertEqual(main_segments(output)[0]["items"], source["items"])

    def test_six_equal_interval_cuts_with_sentence_punctuation_are_allowed(self):
        phrases = ["はい。"] + ["そうです。"] * 6
        text = "".join(phrases)
        source = timed(text, list(text))
        artifact, output = self.process([source], lambda *_: reply({"cuts": [3, 8, 13, 18, 23, 28]}),
                                        limit_mode="unlimited")
        self.assertEqual([s["text"] for s in main_segments(output)], phrases)
        self.assertFalse(any("固定词项" in warning for warning in artifact.warnings))
        self.assertEqual([i for s in main_segments(output) for i in s["items"]], source["items"])

    def test_repeated_independent_sentences_keep_their_equal_width(self):
        text = "はい。" * 8
        _, project = self.process([timed(text, list(text))], lambda *_: reply({"cuts": list(range(3, 24, 3))}))
        self.assertEqual([s["text"] for s in main_segments(project)], ["はい。"] * 8)

    def test_japanese_pause_separates_closing_words_from_verb_ending(self):
        sources = [timed("発表", ["発", "表"]), timed("した", ["した"], 400), timed("以上", ["以上"], 1020)]
        _, project = self.process(sources, lambda *_: reply({"cuts": [2]}))
        self.assertEqual([(s["text"], s["start"], s["end"]) for s in main_segments(project)],
                         [("発表した", 0, 600), ("以上", 1020, 1220)])

    def test_japanese_ending_rebalanced_without_absorbing_next_sentence(self):
        words = ["明日の", "朝に", "荷物を", "発送"]
        first = timed("".join(words), words)
        tail = timed("した", ["した"], 800)
        next_cue = timed("次の話題に移ります", ["次の", "話題に", "移ります"], 1600)
        _, project = self.process([first, tail, next_cue], lambda *_: reply(KEEP), asr_max_len=10)
        self.assertEqual([s["text"] for s in main_segments(project)], ["明日の朝に", "荷物を発送した", "次の話題に移ります"])

    def test_many_flash_splits_revert_locally_but_distinct_replies_survive(self):
        segments = [
            timed("まだですよ", ["ま", "だ", "です", "よ"]),
            timed("はい。何？えっ！", ["はい。", "何？", "えっ！"], 900),
        ]
        _, project = self.process(segments, lambda *_: reply({"cuts": [1, 2, 3, 4, 5, 6]}))
        self.assertEqual([s["text"] for s in main_segments(project)], ["まだですよ", "はい。", "何？", "えっ！"])
        self.assertEqual(main_segments(project)[0]["items"], segments[0]["items"])

    def test_cross_cue_spacing_keeps_word_items(self):
        for left, right, expected in [
            ("We have", "3 apples", "We have 3 apples"), ("in 2024", "we went", "in 2024 we went"),
            ("3", "D", "3D"), ("New", "York", "New York"), ("Hello ", "world", "Hello world"),
            ("Café", "noir", "Café noir"), ("まだ", "です。", "まだです。"),
            ("今日の", "MAW", "今日のMAW"), ("don", "'t", "don't"),
        ]:
            with self.subTest(expected=expected):
                segments = [timed(left, [left]), timed(right, [right], 300)]
                def merge(prompt, blocks):
                    self.assertEqual(blocks[0]["text"], expected)
                    return reply({"cuts": []})
                _, project = self.process(segments, merge)
                result, = main_segments(project)
                self.assertEqual(result["text"], expected)
                self.assertEqual(result["items"], [s["items"][0] for s in segments])

    def test_multilingual_guards_match_prompt_validator_and_limit(self):
        from maw.postprocess_resegment import request_block, limit_groups, source_units, _edit_groups
        from maw.postprocess_boundary_edits import local_block
        for parts in [
            ["3", "時間"], ["15", "分間"], ["1500", "円"], ["20", "分鐘"],
            ["３", "．", "５", "キロ"], ["10", " hours"], ["30", " fpsで"],
            ["don", "'", "t"], ["l", "’", "été"], ["Caf", "é"], ["Cafe", "\u0301"],
            ["👩", "\u200d", "💻"], ["👍", "🏽"],
        ]:
            with self.subTest(parts=parts):
                row = timed("".join(parts), parts)
                units = source_units(row, 0)
                self.assertEqual(len(units), len(parts))
                self.assertEqual(request_block([row], 1)["allowed"], [])
                for i in range(1, len(parts)):
                    with self.assertRaises(ValueError):
                        _edit_groups(local_block([row], 1), {"cuts": [i]}, units)
                self.assertEqual(limit_groups(units, 1)[0], [units])

    def test_language_uncertainty_disables_language_specific_penalties(self):
        from maw.postprocess_resegment import _batch_language, boundary_penalty, source_units
        for text, hint, expected in [
            ("東京駅", "", ""), ("目的地", "", ""), ("これは本です", "zh", "ja"),
            ("因为下雨", "", "zh"), ("你好안녕", "zh", ""), ("Hallo", "", ""),
        ]:
            self.assertEqual(_batch_language(hint, source_units(timed(text, [text]), 0)), expected)
        self.assertEqual(boundary_penalty("的", "目的地", ""), 0)
        self.assertGreater(boundary_penalty("届き", "ました。", "ja"), 0)

    def test_translation_conflicts_do_not_pass_as_valid_ids(self):
        from maw.postprocess import _sanitize_llm_response
        from maw.postprocess_llm import _loads_with_trailing_repair
        from maw.postprocess_pipeline import enabled_steps, normalize_plan, validate_plan
        batch = [{"id": "c0001", "text": "駅"}, {"id": "c0002", "text": "出口"}]
        response = {"groups": [
            {"id": "c0001", "source_ids": ["c0002"], "text": "Station"},
            {"id": "c0002", "source_ids": ["c0002"], "text": "Exit"},
        ]}
        clean, skipped, _, _ = _sanitize_llm_response(
            response, batch, batch_number=1, strict_translation=True, item_aware_resegment=False,
        )
        self.assertEqual(skipped, {"c0001"})
        self.assertEqual(len(clean["groups"]), 1)
        for body in ['{"groups":[{"id":"1","id":"2"}]}', '{"groups":[{"id":"1","id":"2"}']:
            with self.assertRaises(json.JSONDecodeError):
                _loads_with_trailing_repair(body)
        plan = normalize_plan({"enabled": True, "steps": [{"id": "translate", "target": "ja", "enabled": True}]})
        self.assertEqual(enabled_steps(plan)[0]["target"], "ja")
        _, errors = validate_plan(plan, env_path=self.root / "absent", media_path=self.src, llm_settings={})
        self.assertTrue(any(e["field"] == "autoTranslateTarget" for e in errors))

    def test_retry_does_not_resend_prefetched_blocks(self):
        calls = []

        def complete(_, blocks):
            calls.append([b["text"] for b in blocks])
            if blocks[0]["text"] == "词4" and len(blocks) > 1:
                raise LlmClientError("gateway", category="provider_response", status_code=522)
            return reply(KEEP if len(blocks) == 1 else {str(b["block"]): KEEP for b in blocks})

        art, _ = self.process(self.blocks(12), complete, packed=True)
        self.assertEqual(art.stats["requests"], 5)
        self.assertEqual([c for c in calls if "词8" in c], [["词8", "词9", "词10", "词11"]])

    def test_empty_success_envelope_retries_only_the_failed_batch(self):
        from maw.postprocess_llm import LlmSettings
        from maw.postprocess_resegment import complete_boundaries

        settings = LlmSettings("custom", "", "http://127.0.0.1:8000/v1", "test")
        good = {"choices": [{"message": {"content": '{"cuts":[]}'}}]}
        with patch("maw.postprocess_llm._post_completion_request") as post:
            post.return_value.response.json.side_effect = [
                good, [], {"choices": []}, {"choices": [{"message": {"content": None}}]}, good,
            ]
            art, _ = self.process(
                self.blocks(3), lambda prompt, blocks: complete_boundaries(settings, prompt, blocks)
            )
        self.assertEqual(post.call_count, 5)
        self.assertEqual((art.stats["requests"], art.stats["fallbackBatches"]), (5, 1))

    def test_dense_automatic_checkpoint_is_reusable_in_toolbox(self):
        words = ["今日", "も", "元気", "です。"]
        segments = [timed("".join(words), words, i * 900) for i in range(24)]

        def incomplete(_, blocks):
            return reply({str(b["block"]): KEEP for b in blocks if b["block"] != 1})

        art, _ = self.process(segments, incomplete, packed=True)
        self.assertEqual(art.stats["fallbackBatches"], 1)
        art, _ = self.process(segments, lambda *_: reply(KEEP))
        self.assertEqual((art.stats["restoredBatches"], art.stats["requests"]), (3, 1))

    def test_oversize_fallback_never_isolates_zero_duration_punctuation(self):
        first = timed("開始。", ["開始", "。"])
        first["items"][0]["end"] = first["items"][1]["start"] = first["end"]
        long = "分割できない非常に長い単独の音声認識結果です"
        art, project = self.process([first, timed(long, [long], 500)], lambda *_: reply({"cuts": [1]}))
        self.assertTrue(art.warnings)
        self.assertTrue(all(s["start"] < s["end"] for s in main_segments(project)))

    def test_parallel_calls_limited_and_ordered(self):
        barrier = threading.Barrier(2, timeout=4)

        def complete(prompt, blocks):
            if blocks[0]["text"] in ("词4", "词8"):
                barrier.wait()
            return reply({str(b["block"]): SPLIT for b in blocks})

        art, project = self.process(self.blocks(12), complete, packed=True)
        self.assertEqual(art.stats["requests"], 3)
        self.assertEqual(
            [s["text"] for s in main_segments(project)][1::2], list(map(str, range(12)))
        )

    def test_partial_pipeline_keeps_intermediate_and_original_files(self):
        from maw.postprocess_pipeline import run_postprocess_pipeline

        self.src.write_text(json.dumps({"segments": self.blocks(3)}), encoding="utf8")
        srt = self.src.with_suffix(".srt")
        srt.write_text("original", encoding="utf8")
        original = self.src.read_bytes()
        media = self.src.with_suffix(".mp4")
        media.write_bytes(b"test")

        def complete(settings, prompt, blocks, **kwargs):
            if len(blocks) > 1:
                return reply({"1": SPLIT, "3": SPLIT})
            return reply({"add": [2], "remove": []})

        with patch(
            "maw.postprocess_pipeline.complete_boundaries", side_effect=complete
        ):
            result = run_postprocess_pipeline(
                {
                    "enabled": True,
                    "retainIntermediate": False,
                    "steps": [{"id": "resegment", "enabled": True}],
                },
                media_path=media,
                project_path=self.src,
                srt_path=srt,
                env_path=self.root / "unused",
                ffmpeg_path=None,
                cancel_event=threading.Event(),
                llm_settings={
                    "deepseek": {
                        "model": "test",
                        "apiKey": "fake",
                        "baseUrl": "https://example.test",
                        "verified": "1",
                    }
                },
            )
        self.assertEqual(self.src.read_bytes(), original)
        self.assertEqual(srt.read_text(), "original")
        self.assertEqual(result.fallback_batches, 1)
        self.assertEqual(len(main_segments(read_project(result.project_path))), 5)
        manifest = json.loads(
            (result.run_directory / "manifest.json").read_text(encoding="utf8")
        )
        self.assertEqual(manifest["fallbackBatches"], 1)
        self.assertEqual(manifest["steps"][0]["boundaryStats"]["requests"], 3)
        summary = result.resegment_summary
        self.assertEqual(summary["stats"]["reviewBatches"], 1)
        self.assertEqual(summary["stats"]["aiChanges"], 2)
        self.assertEqual([len(main_segments(read_project(Path(path)))) for path in summary["paths"]], [3, 5])
        self.assertEqual(manifest["skippedSteps"], [])

    def test_cancel_during_last_failed_request_wins_over_failure_notice(self):
        cancelled = threading.Event()
        calls = 0

        def complete(*_):
            nonlocal calls
            calls += 1
            if calls == 3:
                cancelled.set()
            raise LlmClientError("no reply", category="network")

        with self.assertRaises(LlmClientError) as raised:
            self.process(self.blocks(1), complete, cancelled=cancelled.is_set)
        self.assertEqual(raised.exception.category, "cancelled")
        self.assertEqual(calls, 3)
        self.assertEqual(list(self.root.glob("*.srt")), [])

    def test_backoff_cancel_does_not_send_another_request(self):
        cancelled = threading.Event()

        def complete(*_):
            raise LlmClientError("network", category="network")

        self.delay.side_effect = lambda *_: cancelled.set()
        with self.assertRaises(LlmClientError) as caught:
            self.process(self.blocks(2), complete, cancelled=cancelled.is_set)
        self.assertEqual(caught.exception.category, "cancelled")
        self.assertEqual(self.delay.call_count, 1)

    def test_unsafe_boundary_does_not_bypass_numeric_guards(self):
        segments = [timed("60fps", ["60", "fps"]), timed("你好", ["你", "好"], 3000)]
        art, project = self.process(segments, lambda *_: reply(SPLIT))
        self.assertEqual(art.stats["fallbackBatches"], 1)
        self.assertEqual(
            [s["text"] for s in main_segments(project)], ["60fps", "你好"]
        )
