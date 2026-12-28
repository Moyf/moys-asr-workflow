"""Offline proofread -> resegment regressions with synthetic subtitle text."""

from __future__ import annotations

import copy
import json
from pathlib import Path
import tempfile
import unittest

from maw.postprocess import LlmPostprocessRequest, OutputMode, _unsafe_proofread_merge, run_llm_postprocess
from maw.postprocess_io import read_project
from maw.postprocess_resegment import source_units
from maw.project_tracks import get_main_track, make_project


def synthetic_project():
    texts = ["今天我们一起", "检查字幕", "保留断点", "方便后续", "继续重新编辑时间。"]
    ranges = [(0, 1400), (1600, 2800), (3960, 5300), (5500, 6800), (7000, 9200)]
    return {"segments": [
        {"id": f"original-{index}", "start": start, "end": end, "text": text,
         "items": [
             {"start": start + (end - start) * offset // len(text),
              "end": start + (end - start) * (offset + 1) // len(text), "text": char}
             for offset, char in enumerate(text)
         ]}
        for index, (text, (start, end)) in enumerate(zip(texts, ranges), 1)
    ]}


class ProofreadMergedItemsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "synthetic.mosp"

    def proofread(self, project, text):
        self.path.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        original = self.path.read_bytes()
        snapshot = copy.deepcopy(project)
        result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=self.path, srt_path=None, output_mode=OutputMode.JSON,
                operation="proofread", custom_prompt="",
            ),
            complete=lambda _prompt, cues: {"groups": [
                {"source_ids": [cue["id"] for cue in cues], "text": text},
            ]},
        )
        self.assertIsNotNone(result.project_path)
        self.assertNotEqual(result.project_path, self.path)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(project, snapshot)
        return result, get_main_track(read_project(result.project_path))["segments"]

    def test_allowed_merge_edits_retain_real_breakpoints_through_normal_entry(self):
        project = synthetic_project()
        original_text = "".join(seg["text"] for seg in project["segments"])
        self.assertEqual(len(original_text), 27)
        original_items = [item for seg in project["segments"] for item in seg["items"]]
        for text in (original_text, original_text.replace("。", "！"),
                     original_text.replace("检查", "查看"), original_text + "请复核。"):
            with self.subTest(text=text):
                result, output = self.proofread(project, text)
                self.assertEqual(len(output), 1)
                merged = output[0]
                self.assertEqual((merged["id"], merged["start"], merged["end"]),
                                 ("original-1", 0, 9200))
                self.assertEqual(merged["text"], text)
                self.assertGreater(len(merged.get("items", [])), 20)
                self.assertEqual("".join(item["text"] for item in merged["items"]), text)
                expected_ranges = [(item["start"], item["end"]) for item in original_items]
                if "查看" in text:
                    # The existing diff maps 检查 -> 查看 as delete/insert
                    # around 查, coalescing that insertion's adjacent item too.
                    expected_ranges[6:9] = [(1600, 2500)]
                self.assertEqual([(item["start"], item["end"]) for item in merged["items"]],
                                 expected_ranges)
                self.assertEqual(merged["items"][:6], original_items[:6])
                self.assertNotIn("无法可靠对齐", "".join(result.warnings))
                received = []

                def split(_prompt, cues):
                    atoms = [item for cue in cues for item in cue["items"]]
                    received.extend(atoms)
                    return {"draft": "\n".join(f"[{item['id']}]" for item in atoms)}

                split_result = run_llm_postprocess(
                    LlmPostprocessRequest(
                        project_path=result.project_path, srt_path=None, output_mode=OutputMode.JSON,
                        operation="resegment", custom_prompt="",
                    ), complete=split,
                )
                pieces = get_main_track(read_project(split_result.project_path))["segments"]
                self.assertEqual(len(received), len(expected_ranges))
                self.assertEqual("".join(seg["text"] for seg in pieces), text)
                self.assertTrue(any(seg["end"] == 2800 for seg in pieces))
                self.assertTrue(any(seg["start"] == 3960 for seg in pieces))
                self.assertEqual([(seg["start"], seg["end"]) for seg in pieces],
                                 expected_ranges)
                self.assertEqual(len({seg["id"] for seg in pieces}), len(pieces))

    def test_unreliable_merges_drop_items_and_warn_only_when_existing_items_are_lost(self):
        for failure in ("partial", "all_missing", "incomplete_text", "rewrite"):
            with self.subTest(failure=failure):
                project = synthetic_project()
                text = "".join(seg["text"] for seg in project["segments"]).replace("。", "！")
                if failure == "partial":
                    project["segments"][2].pop("items")
                elif failure == "all_missing":
                    for seg in project["segments"]:
                        seg.pop("items")
                elif failure == "incomplete_text":
                    project["segments"][2]["items"].pop()
                else:
                    text = "风雨过后山谷显得格外宁静。"
                result, output = self.proofread(project, text)
                if failure == "rewrite":
                    self.assertTrue(any("长度异常" in warning for warning in result.warnings))
                    self.assertTrue(all("review" in marker for marker in read_project(result.project_path)["markers"]["items"]))
                    continue
                self.assertEqual(len(output), 1)
                self.assertNotIn("items", output[0])
                self.assertEqual(output[0]["text"], text)
                self.assertEqual(len(source_units(output[0], 0)), 1)
                self.assertEqual("无法可靠对齐" in "".join(result.warnings), failure != "all_missing")

    def test_resegment_max_chars_can_cut_an_edited_merge_at_original_item_boundaries(self):
        project = synthetic_project()
        text = "".join(seg["text"] for seg in project["segments"]).replace("。", "！")
        result, _ = self.proofread(project, text)
        split_result = run_llm_postprocess(
            LlmPostprocessRequest(
                project_path=result.project_path, srt_path=None, output_mode=OutputMode.JSON,
                operation="resegment", custom_prompt="", max_chars=6,
            ), complete=lambda _prompt, cues: {"draft": f"[{cues[-1]['items'][-1]['id']}]"},
        )
        pieces = get_main_track(read_project(split_result.project_path))["segments"]
        starts = {item["start"] for seg in project["segments"] for item in seg["items"]}
        ends = {item["end"] for seg in project["segments"] for item in seg["items"]}
        self.assertGreater(len(pieces), 1)
        self.assertEqual("".join(seg["text"] for seg in pieces), text)
        self.assertTrue(all(len(seg["text"]) <= 6 for seg in pieces))
        self.assertTrue(all(seg["start"] in starts and seg["end"] in ends for seg in pieces))

    def test_punctuation_inserted_at_source_boundary_keeps_both_original_ranges(self):
        for gap in (0, 500, 1999):
            for separator in ("", "。", "， ", "！\n"):
                with self.subTest(gap=gap, separator=separator):
                    project = {"segments": [
                        {"id": "first", "start": 0, "end": 1000, "text": "你好",
                         "items": [{"start": 0, "end": 1000, "text": "你好"}]},
                        {"id": "second", "start": 1000 + gap, "end": 2000 + gap, "text": "再见",
                         "items": [{"start": 1000 + gap, "end": 2000 + gap, "text": "再见"}]},
                    ]}
                    text = f"你好{separator}再见"
                    result, output = self.proofread(project, text)
                    self.assertEqual(output[0]["items"], [
                        {"start": 0, "end": 1000, "text": f"你好{separator}"},
                        {"start": 1000 + gap, "end": 2000 + gap, "text": "再见"},
                    ])
                    self.assertNotIn("无法可靠对齐", "".join(result.warnings))
                    split_result = run_llm_postprocess(
                        LlmPostprocessRequest(
                            project_path=result.project_path, srt_path=None, output_mode=OutputMode.JSON,
                            operation="resegment", custom_prompt="", max_chars=3,
                        ), complete=lambda _prompt, cues: {"draft": f"[{cues[-1]['items'][-1]['id']}]"},
                    )
                    pieces = get_main_track(read_project(split_result.project_path))["segments"]
                    self.assertEqual([(seg["start"], seg["end"]) for seg in pieces],
                                     [(0, 1000), (1000 + gap, 2000 + gap)])
                    self.assertEqual("".join(seg["text"] for seg in pieces).replace("\n", "").replace(" ", ""),
                                     text.replace("\n", "").replace(" ", ""))

    def test_edits_cannot_coalesce_word_times_across_a_source_boundary(self):
        for text, reliable in (("您好拜拜", True), ("你好呀再见", False), ("你拜拜", False)):
            with self.subTest(text=text):
                project = {"segments": [
                    {"id": "first", "start": 0, "end": 1000, "text": "你好",
                     "items": [{"start": 0, "end": 1000, "text": "你好"}]},
                    {"id": "second", "start": 1500, "end": 2500, "text": "再见",
                     "items": [{"start": 1500, "end": 2500, "text": "再见"}]},
                ]}
                result, output = self.proofread(project, text)
                if text in ("您好拜拜", "你拜拜"):
                    self.assertEqual([segment["text"] for segment in output], ["你好", "再见"])
                    self.assertTrue(any("疑似 ID 漂移" in warning for warning in result.warnings))
                    continue
                if reliable:
                    self.assertEqual([(item["start"], item["end"]) for item in output[0]["items"]],
                                     [(0, 1000), (1500, 2500)])
                else:
                    self.assertNotIn("items", output[0])
                    self.assertIn("无法可靠对齐", "".join(result.warnings))

    def test_merge_reconciles_punctuation_and_whitespace_omitted_from_raw_items(self):
        project = {"segments": [
            {"id": "first", "start": 0, "end": 1000, "text": "你好。 ",
             "items": [{"start": 0, "end": 500, "text": "你"},
                       {"start": 500, "end": 1000, "text": "好"}]},
            {"id": "second", "start": 1500, "end": 2500, "text": "再见！",
             "items": [{"start": 1500, "end": 2000, "text": "再"},
                       {"start": 2000, "end": 2500, "text": "见"}]},
        ]}
        _, output = self.proofread(project, "您好。 再见！")
        self.assertEqual(output[0]["items"], [
            {"start": 0, "end": 500, "text": "您"},
            {"start": 500, "end": 1000, "text": "好。 "},
            {"start": 1500, "end": 2000, "text": "再"},
            {"start": 2000, "end": 2500, "text": "见！"},
        ])
        self.assertEqual(len(source_units(output[0], 0)), 4)

    def test_normal_entry_repairs_nonmonotonic_items_and_keeps_original_file(self):
        project = synthetic_project()
        canonical = make_project(project["segments"])
        get_main_track(canonical)["segments"][0]["items"][1]["start"] = 0
        self.path.write_text(json.dumps(canonical, ensure_ascii=False), encoding="utf-8")
        original = self.path.read_bytes()
        repaired = get_main_track(read_project(self.path))["segments"][0]["items"]
        self.assertLessEqual(repaired[0]["end"], repaired[1]["start"])
        self.proofread(project=canonical, text="".join(cue["text"] for cue in project["segments"]))
        self.assertEqual(self.path.read_bytes(), original)

    def test_zero_duration_punctuation_must_not_become_a_timed_spoken_word(self):
        project = {"segments": [
            {"id": "first", "start": 0, "end": 1000, "text": "你好。",
             "items": [{"start": 0, "end": 500, "text": "你好"},
                       {"start": 500, "end": 500, "text": "。"}]},
            {"id": "second", "start": 1500, "end": 2500, "text": "再见！",
             "items": [{"start": 1500, "end": 2500, "text": "再见！"}]},
        ]}
        result, output = self.proofread(project, "你好吧再见！")
        self.assertNotIn("items", output[0])
        self.assertIn("无法可靠对齐", "".join(result.warnings))

    def test_gap_and_original_duration_limits_still_restore_original_cues(self):
        for case, blocked in (("gap1999", False), ("gap2000", True),
                              ("span10000", False), ("span10001", True)):
            with self.subTest(case=case):
                if case.startswith("gap"):
                    gap = int(case[3:])
                    ranges = [(0, 1000), (1000 + gap, 2000 + gap)]
                elif case.startswith("span"):
                    end = int(case[4:])
                    ranges = [(0, 5000), (5000, end)]
                project = {"segments": [
                    {"id": f"stable-{index}", "start": start, "end": end, "text": text,
                     "items": [{"start": start, "end": end, "text": text}]}
                    for index, ((start, end), text) in enumerate(zip(ranges, ("合成前句", "合成后句。")))
                ]}
                result, output = self.proofread(project, "合成前句合成后句！")
                if blocked:
                    self.assertEqual(output, get_main_track(read_project(self.path))["segments"])
                    self.assertIn("已保留原文和时间码", "".join(result.warnings))
                    self.assertNotIn("无法可靠对齐", "".join(result.warnings))
                else:
                    self.assertEqual(len(output), 1)
                    self.assertEqual(output[0]["id"], "stable-0")
                    self.assertNotIn("已保留原文与时间码", "".join(result.warnings))

    def test_guard_does_not_reject_an_already_long_source_range(self):
        # The guard itself supports overlapping ranges; normal project loading
        # rejects overlaps before this point. Do not weaken that input check.
        self.assertFalse(_unsafe_proofread_merge([
            {"start": 0, "end": 12000}, {"start": 11000, "end": 12000},
        ]))


if __name__ == "__main__":
    unittest.main()
