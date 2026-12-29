import itertools
import json
import unittest
import copy
import tempfile
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch

from maw.postprocess_combo import Atom, Options, build_request, parse_response, run_batch, run_file, valid_inline_bold, _gap_protected_ids
from maw.postprocess_llm import LlmClientError, LlmSettings
from maw.postprocess import LlmPostprocessRequest, OutputMode
from maw.postprocess_io import read_project, read_srt
from maw.project_tracks import get_main_track, make_project


class ComboProtocolTests(unittest.TestCase):
    def setUp(self):
        self.atoms = [Atom("c1a1", "错字"), Atom("c1a2", "词词"), Atom("c2a1", "结尾")]
        self.original = ["c1a2", "c2a1"]
        self.legal = ["c1a1", "c1a2", "c2a1"]
        self.response = {
            "atoms": [{"id": "c1a1", "text": "正字"}, {"id": "c1a2", "text": "词词"}, {"id": "c2a1", "text": "结尾"}],
            "end_ids": ["c1a1", "c2a1"],
            "bold": [{"id": "c1a2", "start": 1, "end": 2, "text": "词"}],
        }

    def parse(self, options, response=None):
        return parse_response(self.atoms, self.original, self.legal, options, self.response if response is None else response)

    def test_all_seven_combinations_and_empty(self):
        for values in itertools.product((False, True), repeat=3):
            options = Options(*values)
            with self.subTest(values=values):
                if not any(values):
                    with self.assertRaises(ValueError):
                        self.parse(options)
                    continue
                plan = self.parse(options)
                self.assertEqual(plan.atoms[0].text, "正字" if options.proofread else "错字")
                self.assertEqual(plan.end_ids, ("c1a1", "c2a1") if options.resegment else tuple(self.original))
                self.assertEqual(len(plan.bold), int(options.bold))
                if options.bold:
                    self.assertEqual((plan.bold[0].start, plan.bold[0].end), (1, 2))

    def test_request_contains_only_explicit_text_and_constraints(self):
        prompt, payload = build_request(self.atoms, self.original, self.legal, Options(True, True, True))
        self.assertTrue(prompt)
        self.assertEqual(payload["atoms"], [{"id": a.id, "text": a.text} for a in self.atoms])
        self.assertNotIn("start", json.dumps(payload))
        self.assertNotIn("path", json.dumps(payload))
        self.assertEqual(self.atoms[0], Atom("c1a1", "错字"))

    def test_whitespace_and_single_marker_injection_rejected(self):
        for text in ("  ", "正*字", "正_字", "正~字", "正\u0000字"):
            rows = copy.deepcopy(self.response["atoms"])
            rows[0]["text"] = text
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.parse(Options(proofread=True), {"atoms": rows})

    def test_proofread_rejects_missing_duplicate_unknown_and_reordered_ids(self):
        options = Options(proofread=True)
        rows = self.response["atoms"]
        for bad in (rows[:-1], [rows[0], rows[0], rows[2]], [rows[0], {"id": "unknown", "text": "x"}, rows[2]], list(reversed(rows))):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.parse(options, {"atoms": bad})

    def test_invalid_boundaries_are_rejected(self):
        for ends in (["c1a1"], ["c1a1", "c1a1", "c2a1"], ["c2a1", "c1a1"], ["unknown", "c2a1"]):
            with self.subTest(ends=ends), self.assertRaises(ValueError):
                self.parse(Options(resegment=True), {"end_ids": ends})
        with self.assertRaises(ValueError):
            parse_response(self.atoms, self.original, ["c1a2", "c2a1"], Options(resegment=True), {"end_ids": ["c1a1", "c2a1"]})

    def test_spans_use_corrected_text_and_are_exact(self):
        response = dict(self.response, bold=[{"id": "c1a1", "start": 0, "end": 1, "text": "正"}])
        self.assertEqual(self.parse(Options(True, False, True), response).bold[0].text, "正")
        with self.assertRaises(ValueError):
            self.parse(Options(False, False, True), response)
        for span in ({"id": "bad", "start": 0, "end": 1, "text": "词"}, {"id": "c1a2", "start": True, "end": 1, "text": "词"}, {"id": "c1a2", "start": 0, "end": 4, "text": "词"}):
            with self.subTest(span=span), self.assertRaises(ValueError):
                self.parse(Options(bold=True), {"bold": [span]})
        span = self.response["bold"][0]
        with self.assertRaises(ValueError):
            self.parse(Options(bold=True), {"bold": [span, span]})

    def test_format_injection_and_existing_style_are_not_rewritten(self):
        for text in ("**正字**", "<b>正字</b>", "{\\b1}正字"):
            rows = [dict(row) for row in self.response["atoms"]]
            rows[0]["text"] = text
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.parse(Options(proofread=True), {"atoms": rows})
        atoms = [Atom("a", "**原文**")]
        with self.assertRaises(ValueError):
            parse_response(atoms, ["a"], ["a"], Options(proofread=True), {"atoms": [{"id": "a", "text": "原文"}]})
        split_atoms = [Atom("a", "**"), Atom("b", "原文**")]
        with self.assertRaises(ValueError):
            parse_response(split_atoms, ["b"], ["a", "b"], Options(proofread=True), {"atoms": [{"id": "a", "text": "**"}, {"id": "b", "text": "修改**"}]})
        with self.assertRaises(ValueError):
            parse_response(split_atoms, ["b"], ["a", "b"], Options(bold=True), {"bold": [{"id": "b", "start": 0, "end": 2, "text": "原文"}]})

    def test_untrusted_timing_and_disabled_fields_have_no_effect(self):
        response = {"atoms": [{"id": "bad", "text": "bad", "start": 123}], "end_ids": ["bad"], "bold": [], "start": 999}
        plan = self.parse(Options(bold=True), response)
        self.assertEqual(plan.atoms, tuple(self.atoms))
        self.assertEqual(plan.end_ids, tuple(self.original))
        self.assertEqual(plan.bold, ())

    def test_json_fence_preserves_the_exact_combo_protocol(self):
        options = Options(True, True, True)
        raw = json.dumps(self.response, ensure_ascii=False)
        for tag in ("json", "JSON", ""):
            self.assertEqual(self.parse(options, f"```{tag}\n{raw}\n```"), self.parse(options))
        for invalid in (raw[:-1], raw + raw, '{"bold": [], "bold": []}', "note " + raw):
            with self.assertRaises(ValueError):
                self.parse(options, f"```json\n{invalid}\n```")

    def test_json_duplicate_keys_and_malformed_data_fail_closed(self):
        with self.assertRaises(ValueError):
            self.parse(Options(bold=True), '{"bold": [], "bold": []}')
        with self.assertRaises(ValueError):
            self.parse(Options(bold=True), "{")
        with self.assertRaises(ValueError):
            build_request([Atom("a", "x"), Atom("a", "y")], ["a"], ["a"], Options(bold=True))

    def test_multiline_structure_and_explicit_private_requirements(self):
        atom = Atom("a", "甲\n乙\n丙")
        with self.assertRaises(ValueError):
            parse_response([atom], ["a"], ["a"], Options(proofread=True), {"atoms": [{"id": "a", "text": "甲\n\n乙丙"}]})
        for text in ("请参考C:\\工作\\示例词库.txt", "附件为/Users/test/data.txt", "请参考sk-" + "x" * 24,
                     '{"api_key":"fixture"}', "“token”：“fixture”", "请参考/工作/术语表.txt", "请参考./资料/热词.txt",
                     "请参考..\\资料\\客户名单.txt", "请参考.\\资料\\热词.txt", "请参考资料\\热词.txt"):
            with self.subTest(text=text), self.assertRaises(ValueError):
                build_request([Atom("a", "好")], ["a"], ["a"], Options(proofread=True), instructions=text)
        build_request([Atom("a", "好")], ["a"], ["a"], Options(proofread=True), instructions="保留产品名 Orca 和 C++")
        for text in ("保留中文/English 互译格式", "标题 API/SDK 用大写", "保留中文/英文和 URL 术语", "字符只写 1/2", "中英文、v1.2 / 版本说明"):
            build_request([Atom("a", "好")], ["a"], ["a"], Options(proofread=True), instructions=text)

    def test_multiline_format_cannot_be_rewritten(self):
        for symbol in ("*", "~"):
            text = f"{symbol}甲\n乙{symbol}"
            with self.subTest(symbol=symbol), self.assertRaises(ValueError):
                parse_response([Atom("a", text)], ["a"], ["a"], Options(proofread=True),
                               {"atoms": [{"id": "a", "text": f"甲{symbol}\n{symbol}乙"}]})


class ComboBatchTests(unittest.TestCase):
    def setUp(self):
        self.settings = LlmSettings("custom", "", "http://127.0.0.1:1234", "test")
        self.segments = [
            {"id": "s1", "start": 0, "end": 1000, "text": "错词", "speaker": "A", "items": [{"text": "错", "start": 0, "end": 500}, {"text": "词", "start": 500, "end": 1000}]},
            {"id": "s2", "start": 1000, "end": 2000, "text": "词尾", "speaker": "A", "items": [{"text": "词", "start": 1000, "end": 1500}, {"text": "尾", "start": 1500, "end": 2000}]},
        ]

    def test_one_sided_fade_and_multiline_format_are_preserved(self):
        for text in (">>测试", "测试<<", ">测试", "测试<", "*甲\n乙*", "~甲\n乙~"):
            row = {"id": "a", "start": 0, "end": 1000, "text": text}
            with self.subTest(text=text), patch("maw.postprocess_combo._request_completion") as call:
                result = run_batch([row], Options(proofread=True, bold=True), self.settings)
                call.assert_not_called()
                self.assertEqual(result.segments, (row,))
                self.assertTrue(result.warnings)

    @staticmethod
    def transport(settings, prompt, payload, **kwargs):
        batch = payload[0]
        rows = copy.deepcopy(batch["atoms"])
        if batch["options"]["proofread"]:
            rows[0]["text"] = "正"
        response = {"atoms": rows, "end_ids": [rows[0]["id"], rows[-1]["id"]] if batch["options"]["resegment"] else batch["original_end_ids"], "bold": [{"id": rows[2]["id"], "start": 0, "end": 1, "text": "词"}] if batch["options"]["bold"] else []}
        return {"choices": [{"message": {"content": json.dumps(response, ensure_ascii=False)}}]}

    def test_all_combinations_use_one_request_and_preserve_source(self):
        before = copy.deepcopy(self.segments)
        for flags in itertools.product((False, True), repeat=3):
            if not any(flags):
                continue
            options = Options(*flags)
            with self.subTest(flags=flags), patch("maw.postprocess_combo._request_completion", side_effect=self.transport) as call:
                result = run_batch(self.segments, options, self.settings)
                self.assertEqual(call.call_count, 1)
                self.assertEqual(self.segments, before)
                args, kwargs = call.call_args
                self.assertFalse(kwargs["use_json_format"])
                payload = args[2][0]
                self.assertNotIn("start", json.dumps(payload))
                self.assertNotIn("path", json.dumps(payload))
                self.assertEqual(payload["required_end_ids"], ["c0002a0002"])
                self.assertEqual("".join(s["text"] for s in result.segments), ("正" if flags[0] else "错") + "词词尾")
                if flags[1]:
                    self.assertEqual([(s["start"], s["end"]) for s in result.segments], [(0, 500), (500, 2000)])
                    self.assertEqual(result.bold[1], ((1, 2),) if flags[2] else ())
                else:
                    self.assertEqual([(s["start"], s["end"]) for s in result.segments], [(0, 1000), (1000, 2000)])
                    self.assertEqual(result.bold[1], ((0, 1),) if flags[2] else ())
                self.assertEqual(result.segments[0]["items"][0]["text"], "正" if flags[0] else "错")

    def test_rejects_illegal_boundaries_maximum_and_gap_merges(self):
        with patch("maw.postprocess_combo._request_completion", side_effect=self.transport):
            with self.assertRaises(ValueError):
                run_batch(self.segments, Options(resegment=True), self.settings, max_chars=2)
            with self.assertRaises(ValueError):
                run_batch(self.segments, Options(resegment=True), self.settings, max_chars=-1)
            segments = copy.deepcopy(self.segments)
            segments[1]["start"] = 1100
            segments[1]["items"][0]["start"] = 1100
            with self.assertRaises(ValueError):
                run_batch(segments, Options(resegment=True), self.settings)
        def bad(settings, prompt, payload, **kwargs):
            return {"choices": [{"message": {"content": '{"end_ids":["bad"]}'}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=bad):
            with self.assertRaises(ValueError):
                run_batch(self.segments, Options(resegment=True), self.settings)

    def test_cancellation_before_and_after_transport(self):
        with patch("maw.postprocess_combo._request_completion", side_effect=self.transport) as call:
            with self.assertRaises(LlmClientError):
                run_batch(self.segments, Options(bold=True), self.settings, is_cancelled=lambda: True)
            self.assertEqual(call.call_count, 0)
            states = iter([False, True])
            with self.assertRaises(LlmClientError):
                run_batch(self.segments, Options(bold=True), self.settings, is_cancelled=lambda: next(states))
            self.assertEqual(call.call_count, 1)

    def test_generated_ids_do_not_collide_with_other_batches_or_tracks(self):
        with patch("maw.postprocess_combo._request_completion", side_effect=self.transport):
            result = run_batch(self.segments, Options(resegment=True), self.settings, reserved_ids=frozenset({"s1-combo-1"}))
        self.assertEqual(result.segments[1]["id"], "s1-combo-1-2")

    def test_literal_symbols_in_other_cue_do_not_prevent_bold(self):
        for literal in ("C++", "https://test.invalid", "A--B", "你好！"):
            segments = [{"id": "a", "text": literal, "start": 0, "end": 500}, {"id": "b", "text": "好", "start": 500, "end": 900}]
            def answer(settings, prompt, payload, **kwargs):
                last = payload[0]["atoms"][-1]["id"]
                return {"choices": [{"message": {"content": json.dumps({"bold": [{"id": last, "start": 0, "end": 1, "text": "好"}]})}}]}
            with self.subTest(literal=literal), patch("maw.postprocess_combo._request_completion", side_effect=answer):
                result = run_batch(segments, Options(bold=True), self.settings)
                self.assertEqual(result.bold[-1], ((0, 1),))

    def test_json_metadata_types_prevent_merge(self):
        segments = [{"id": "a", "text": "你", "start": 0, "end": 500, "vendor": {"v": 1}}, {"id": "b", "text": "好", "start": 500, "end": 900, "vendor": {"v": True}}]
        def answer(settings, prompt, payload, **kwargs):
            return {"choices": [{"message": {"content": json.dumps({"end_ids": [payload[0]["atoms"][-1]["id"]]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=answer):
            with self.assertRaises(ValueError):
                run_batch(segments, Options(resegment=True), self.settings)

    def test_proofread_partial_complete_cues_only_and_order_guard(self):
        segments = [{"id": f"s{i}", "text": "欧卡", "start": i * 1000, "end": i * 1000 + 900} for i in range(3)]
        def answer(settings, prompt, payload, **kwargs):
            rows = copy.deepcopy(payload[0]["atoms"])
            for row in rows:
                row["text"] = "Orca"
            del rows[1]
            return {"choices": [{"message": {"content": json.dumps({"atoms": rows})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=answer) as call:
            result = run_batch(segments, Options(proofread=True), self.settings)
        self.assertEqual(call.call_count, 1)
        self.assertEqual([s["text"] for s in result.segments], ["Orca", "欧卡", "Orca"])
        self.assertTrue(any("第 2 条" in w for w in result.warnings))
        def reordered(settings, prompt, payload, **kwargs):
            return {"choices": [{"message": {"content": json.dumps({"atoms": list(reversed(payload[0]["atoms"]))})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=reordered):
            with self.assertRaises(ValueError):
                run_batch(segments, Options(proofread=True), self.settings)

    def test_partial_does_not_apply_incomplete_word_timed_cue(self):
        segments = [{"id": "a", "text": "你好", "start": 0, "end": 1000,
                     "items": [{"text": "你", "start": 0, "end": 500}, {"text": "好", "start": 500, "end": 1000}]},
                    {"id": "b", "text": "欧卡", "start": 1100, "end": 2000}]
        before = copy.deepcopy(segments)
        def missing(settings, prompt, payload, **kwargs):
            atoms = copy.deepcopy(payload[0]["atoms"])
            atoms[1]["text"] = "棒"
            atoms[2]["text"] = "Orca"
            return {"choices": [{"message": {"content": json.dumps({"atoms": atoms[1:], "end_ids": payload[0]["original_end_ids"]}, ensure_ascii=False)}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=missing) as call:
            result = run_batch(segments, Options(proofread=True), self.settings)
            self.assertEqual(call.call_count, 1)
            self.assertEqual(result.segments[0], before[0])
            self.assertEqual(result.segments[1]["text"], "Orca")
            with self.assertRaises(ValueError):
                run_batch(segments, Options(proofread=True, resegment=True), self.settings)
        self.assertEqual(segments, before)

    def test_duplicate_id_preserves_its_cue_but_not_neighbors(self):
        segments = [{"id": f"s{i}", "text": "欧卡", "start": i * 1000, "end": i * 1000 + 900} for i in range(3)]
        def duplicate(settings, prompt, payload, **kwargs):
            rows = copy.deepcopy(payload[0]["atoms"])
            for row in rows:
                row["text"] = "Orca"
            rows.insert(1, copy.deepcopy(rows[0]))
            return {"choices": [{"message": {"content": json.dumps({"atoms": rows})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=duplicate):
            result = run_batch(segments, Options(proofread=True), self.settings)
        self.assertEqual([s["text"] for s in result.segments], ["欧卡", "Orca", "Orca"])
        self.assertTrue(any("重复" in warning for warning in result.warnings))

    def test_preserves_special_and_srt_without_guessing_times(self):
        segments = [{"id": "s1", "start": 0, "end": 1000, "text": "**原文**", "extra": 9}, {"id": "s2", "start": 1500, "end": 2000, "text": "字幕", "extra": 9}]
        def identity(settings, prompt, payload, **kwargs):
            data = payload[0]
            self.assertEqual(len(data["atoms"]), 1)
            return {"choices": [{"message": {"content": json.dumps({"atoms": data["atoms"], "end_ids": data["original_end_ids"], "bold": []})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=identity):
            result = run_batch(segments, Options(True, True, True), self.settings)
        self.assertEqual(result.segments, tuple(segments))
        self.assertTrue(result.warnings)

    def test_protected_and_invalid_items_are_not_sent(self):
        segments = copy.deepcopy(self.segments)
        segments[1]["items"][0]["start"] = -1
        with patch("maw.postprocess_combo._request_completion") as call:
            result = run_batch(segments, Options(bold=True), self.settings, protected_ids=frozenset({"s1"}))
        self.assertEqual(call.call_count, 0)
        self.assertEqual(result.segments, tuple(segments))
        self.assertEqual(len(result.warnings), 2)

    def test_stale_bold_is_not_revived_or_copied_to_split_cues(self):
        from maw.inline_bold import make_inline_bold
        cue = {"id": "a", "start": 0, "end": 1000, "text": "甲乙", "inline_bold": make_inline_bold("旧字幕", [(0, 1)]),
               "items": [{"text": "甲", "start": 0, "end": 500}, {"text": "乙", "start": 500, "end": 1000}]}
        before = copy.deepcopy(cue)
        def split(settings, prompt, payload, **kwargs):
            return {"choices": [{"message": {"content": json.dumps({"end_ids": payload[0]["legal_end_ids"]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=split):
            result = run_batch([cue], Options(resegment=True), self.settings)
        self.assertEqual(cue, before)
        self.assertEqual([row["text"] for row in result.segments], ["甲", "乙"])
        self.assertTrue(all("inline_bold" not in row for row in result.segments))
        empty = {"choices": [{"message": {"content": '{"bold":[]}'}}]}
        with patch("maw.postprocess_combo._request_completion", return_value=empty):
            result = run_batch([cue], Options(bold=True), self.settings)
        self.assertEqual(result.segments, (cue,))
        for metadata in ({**cue["inline_bold"], "vendor": {"retain": True}}, {**cue["inline_bold"], "schema": "future"}, make_inline_bold("甲乙", [(0, 1)])):
            protected = {**cue, "inline_bold": metadata}
            with patch("maw.postprocess_combo._request_completion") as call:
                result = run_batch([protected], Options(bold=True), self.settings)
            call.assert_not_called()
            self.assertEqual(result.segments, (protected,))
            self.assertTrue(result.warnings)
        with patch("maw.postprocess_combo._request_completion") as call:
            result = run_batch([cue], Options(bold=True), self.settings, protected_ids=frozenset({"a"}))
        call.assert_not_called()
        self.assertEqual(result.segments, (cue,))

    def test_frame_timed_item_is_preserved_without_model_call(self):
        segments = copy.deepcopy(self.segments[:1])
        segments[0]["items"][0].update(start_frame=0, end_frame=15)
        with patch("maw.postprocess_combo._request_completion") as call:
            result = run_batch(segments, Options(resegment=True), self.settings)
        self.assertEqual(call.call_count, 0)
        self.assertEqual(result.segments, tuple(segments))
        self.assertTrue(any("帧码" in warning for warning in result.warnings))

    def test_millisecond_derived_and_unframed_cues_cannot_merge(self):
        segments = [{"id": "a", "start": 0, "end": 1000, "text": "甲", "start_frame": 0, "end_frame": 30},
                    {"id": "b", "start": 1000, "end": 2000, "text": "乙"}]
        def merge(settings, prompt, payload, **kwargs):
            data = payload[0]
            self.assertEqual(data["required_end_ids"], data["original_end_ids"])
            return {"choices": [{"message": {"content": json.dumps({"end_ids": [data["atoms"][-1]["id"]]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=merge):
            with self.assertRaisesRegex(ValueError, "跨越"):
                run_batch(segments, Options(resegment=True), self.settings, timebase={"unit": "milliseconds", "fps": 30})

    def test_consistent_derived_cues_merge_with_updated_cue_frames(self):
        segments = [{"id": "a", "start": 0, "end": 1000, "text": "甲", "start_frame": 0, "end_frame": 30,
                     "items": [{"text": "甲", "start": 0, "end": 1000, "start_frame": 0, "end_frame": 30}]},
                    {"id": "b", "start": 1000, "end": 2000, "text": "乙", "start_frame": 30, "end_frame": 60,
                     "items": [{"text": "乙", "start": 1000, "end": 2000, "start_frame": 30, "end_frame": 60}]}]
        before = copy.deepcopy(segments)
        def merge(settings, prompt, payload, **kwargs):
            self.assertEqual(payload[0]["required_end_ids"], [payload[0]["atoms"][-1]["id"]])
            return {"choices": [{"message": {"content": json.dumps({"end_ids": [payload[0]["atoms"][-1]["id"]]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=merge):
            result = run_batch(segments, Options(resegment=True), self.settings, timebase={"unit": "milliseconds", "fps": 30})
        self.assertEqual(segments, before)
        self.assertEqual(len(result.segments), 1)
        row = result.segments[0]
        self.assertEqual((row["text"], row["start_frame"], row["end_frame"]), ("甲乙", 0, 60))
        self.assertEqual(row["items"], [before[0]["items"][0], before[1]["items"][0]])

    def test_bad_frame_pairs_and_missing_context_remain_protected(self):
        segment = {"id": "a", "start": 0, "end": 1000, "text": "甲乙", "start_frame": 0, "end_frame": 30,
                   "items": [{"text": "甲", "start": 0, "end": 500, "start_frame": 0, "end_frame": 15},
                             {"text": "乙", "start": 500, "end": 1000, "start_frame": 15, "end_frame": 30}]}
        for change, context in (({}, None), ({"end_frame": 31}, {"unit": "milliseconds", "fps": 30}),
                                ({}, {"unit": "frames", "fps": 30}), ({}, {"unit": "milliseconds"}),
                                ({}, {"unit": "milliseconds", "fps": True})):
            modified = copy.deepcopy(segment)
            modified["items"][0].update(change)
            with self.subTest(change=change, context=context), patch("maw.postprocess_combo._request_completion") as call:
                result = run_batch([modified], Options(resegment=True), self.settings, timebase=context)
                call.assert_not_called()
                self.assertEqual(result.segments, (modified,))
                self.assertTrue(result.warnings)
        segment["items"][0]["end_frame"] = 37
        with patch("maw.postprocess_combo._request_completion", return_value={"choices": [{"message": {"content": '{"bold":[]}'}}]}):
            result = run_batch([segment], Options(bold=True), self.settings, timebase={"unit": "frames", "fps": 30})
        self.assertEqual(result.segments, (segment,))
        del segment["items"][0]["end_frame"]
        with patch("maw.postprocess_combo._request_completion") as call:
            result = run_batch([segment], Options(resegment=True), self.settings, timebase={"unit": "milliseconds", "fps": 30})
        call.assert_not_called()
        self.assertEqual(result.segments, (segment,))

    def test_timed_word_corrections_preserve_spaces_and_punctuation(self):
        cases = [("欧卡，好用", "欧卡", "好用"), ("欧卡 好用", "欧卡", "好用"),
                 ("欧卡好用", " 欧卡", "好用"), ("Helo world", "Helo", "world"),
                 ("Helo world", "Helo ", "world"), ("Helo world", "Helo", " world"),
                 ("欧卡好用", "欧卡", "好用")]
        for text, left, right in cases:
            with self.subTest(text=text, left=left, right=right):
                segments = [{"id": "c1", "text": text, "start": 10, "end": 510,
                             "items": [{"start": 10, "end": 210, "text": left, "custom": 9}, {"start": 210, "end": 510, "text": right}]}]
                before = copy.deepcopy(segments)
                def correct(settings, prompt, payload, **kwargs):
                    atoms = copy.deepcopy(payload[0]["atoms"])
                    for atom in atoms:
                        atom["text"] = atom["text"].replace("欧卡", "Orca").replace("Helo", "Hello")
                    return {"choices": [{"message": {"content": json.dumps({"atoms": atoms}, ensure_ascii=False)}}]}
                with patch("maw.postprocess_combo._request_completion", side_effect=correct):
                    result = run_batch(segments, Options(proofread=True), self.settings)
                actual = result.segments[0]
                self.assertEqual(actual["text"], text.replace("欧卡", "Orca").replace("Helo", "Hello"))
                self.assertEqual(actual["items"][0], {**segments[0]["items"][0], "text": left.replace("欧卡", "Orca").replace("Helo", "Hello")})
                self.assertEqual(actual["items"][1], segments[0]["items"][1])
                self.assertEqual(segments, before)

    def test_timed_word_rejects_changed_unowned_punctuation(self):
        segment = {"id": "c1", "text": "欧卡，好用", "start": 0, "end": 1000,
                   "items": [{"start": 0, "end": 500, "text": "欧卡"}, {"start": 500, "end": 1000, "text": "好用"}]}
        before = copy.deepcopy(segment)
        def bad(settings, prompt, payload, **kwargs):
            atoms = copy.deepcopy(payload[0]["atoms"])
            atoms[0]["text"] = "Orca。"
            return {"choices": [{"message": {"content": json.dumps({"atoms": atoms}, ensure_ascii=False)}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=bad):
            with self.assertRaisesRegex(ValueError, "标点或空格"):
                run_batch([segment], Options(proofread=True), self.settings)
        self.assertEqual(segment, before)

    def test_request_does_not_offer_numeric_or_unit_breaks(self):
        segment = {"id": "n", "start": 0, "end": 400, "text": "1.5秒", "items": [{"text": text, "start": i * 100, "end": (i + 1) * 100} for i, text in enumerate("1.5秒")]}
        def check(settings, prompt, payload, **kwargs):
            self.assertEqual(payload[0]["legal_end_ids"], ["c0001a0004"])
            return {"choices": [{"message": {"content": json.dumps({"end_ids": ["c0001a0004"]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=check):
            run_batch([segment], Options(resegment=True), self.settings)

    def test_original_seams_preserve_glued_english_and_numbers(self):
        for left, right, required in (("12", "3.5元", True), ("Hello", "world", True),
                                      ("Hello ", "world", False), ("你好", "世界", False)):
            for items in (False, True):
                segments = []
                for i, text in enumerate((left, right)):
                    row = {"id": str(i), "start": i * 1000, "end": (i + 1) * 1000, "text": text}
                    if items:
                        row["items"] = [{"text": text, "start": row["start"], "end": row["end"]}]
                    segments.append(row)
                def response(settings, prompt, payload, **kwargs):
                    data = payload[0]
                    self.assertEqual(data["original_end_ids"][0] in data["required_end_ids"], required)
                    ends = data["original_end_ids"] if required else [data["original_end_ids"][-1]]
                    return {"choices": [{"message": {"content": json.dumps({"end_ids": ends})}}]}
                with self.subTest(left=left, right=right, items=items), patch("maw.postprocess_combo._request_completion", side_effect=response):
                    result = run_batch(segments, Options(resegment=True), self.settings)
                    self.assertEqual("".join(row["text"] for row in result.segments), left + right)
                    self.assertEqual(len(result.segments), 2 if required else 1)

    def test_corrected_seam_that_would_glue_cannot_be_merged(self):
        segments = [{"id": "a", "start": 0, "end": 1000, "text": "甲"}, {"id": "b", "start": 1000, "end": 2000, "text": "乙"}]
        def response(settings, prompt, payload, **kwargs):
            data = payload[0]
            rows = copy.deepcopy(data["atoms"])
            rows[0]["text"], rows[1]["text"] = "Hello", "world"
            return {"choices": [{"message": {"content": json.dumps({"atoms": rows, "end_ids": [rows[-1]["id"]]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=response):
            with self.assertRaisesRegex(ValueError, "粘连"):
                run_batch(segments, Options(proofread=True, resegment=True), self.settings)

    def test_disabled_resegment_does_not_validate_or_apply_maximum(self):
        def identity(settings, prompt, payload, **kwargs):
            return {"choices": [{"message": {"content": json.dumps({"atoms": payload[0]["atoms"]}, ensure_ascii=False)}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=identity):
            result = run_batch(self.segments, Options(proofread=True), self.settings, max_chars=9999)
        self.assertEqual(result.segments, tuple(self.segments))

    def test_request_omits_grapheme_and_newline_boundaries(self):
        cases = [("e", "\u0301音"), ("👩", "\u200d💻工作"), ("👍", "🏻好"),
                 ("🇨", "🇳旗帜"), ("A", "\ufe0f样式"), ("啊\n", "有"), ("甲", "\n乙")]
        for left, right in cases:
            segment = {"id": "a", "start": 0, "end": 1000, "text": left + right,
                       "items": [{"text": left, "start": 0, "end": 500}, {"text": right, "start": 500, "end": 1000}]}
            with self.subTest(left=left, right=right):
                def all_offered(settings, prompt, payload, **kwargs):
                    data = payload[0]
                    self.assertEqual(data["legal_end_ids"], [data["atoms"][-1]["id"]])
                    return {"choices": [{"message": {"content": json.dumps({"end_ids": data["legal_end_ids"]})}}]}
                with patch("maw.postprocess_combo._request_completion", side_effect=all_offered):
                    result = run_batch([segment], Options(resegment=True), self.settings)
                self.assertEqual([s["text"] for s in result.segments], [left + right])
                self.assertEqual(segment["text"], left + right)

    def test_valid_boundary_can_split_and_correction_must_revalidate(self):
        segment = {"id": "a", "start": 0, "end": 1000, "text": "甲乙",
                   "items": [{"text": "甲", "start": 0, "end": 500}, {"text": "乙", "start": 500, "end": 1000}]}
        def response(settings, prompt, payload, **kwargs):
            data = payload[0]
            self.assertEqual(len(data["legal_end_ids"]), 2)
            return {"choices": [{"message": {"content": json.dumps({"end_ids": data["legal_end_ids"]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=response):
            result = run_batch([segment], Options(resegment=True), self.settings)
        self.assertEqual([s["text"] for s in result.segments], ["甲", "乙"])
        atoms = [Atom("a", "甲"), Atom("b", "乙")]
        with self.assertRaisesRegex(ValueError, "可见字符"):
            parse_response(atoms, ["b"], ["a", "b"], Options(proofread=True, resegment=True),
                           {"atoms": [{"id": "a", "text": "甲"}, {"id": "b", "text": "\u0301乙"}], "end_ids": ["a", "b"]})
        with self.assertRaisesRegex(ValueError, "候选断点"):
            build_request([Atom("a", "e"), Atom("b", "\u0301")], ["b"], ["a", "b"], Options(resegment=True))

    def test_model_cannot_merge_across_format_marker_seam(self):
        segments = [{"id": "a", "start": 0, "end": 1, "text": "*"}, {"id": "b", "start": 1, "end": 2, "text": "*文"}]
        def merge(settings, prompt, payload, **kwargs):
            return {"choices": [{"message": {"content": json.dumps({"end_ids": [payload[0]["atoms"][-1]["id"]]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=merge) as call:
            with self.assertRaises(ValueError):
                run_batch(segments, Options(resegment=True), self.settings)
        self.assertEqual(call.call_count, 1)


class ComboFileTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.settings = LlmSettings("custom", "", "http://127.0.0.1:1234", "test")

    def request(self, path, mode=OutputMode.BOTH):
        return LlmPostprocessRequest(project_path=path if path.suffix == ".mosp" else None,
                                     srt_path=path if path.suffix == ".srt" else None,
                                     output_mode=mode, operation="combo", custom_prompt="")

    @staticmethod
    def identity(settings, prompt, payload, **kwargs):
        data = payload[0]
        rows = data["atoms"]
        response = {"atoms": rows, "end_ids": data["original_end_ids"], "bold": [{"id": rows[0]["id"], "start": 0, "end": 1, "text": rows[0]["text"][0]}]}
        return {"choices": [{"message": {"content": json.dumps(response, ensure_ascii=False)}}]}

    def test_combo_uses_recorded_limits_then_transcription_defaults(self):
        source = self.root / "source.mosp"
        for text, split, saved, label, accepted in [
            ("New York", "word", {"max_words": 2, "max_len": 18}, "2 个单词", True),
            ("New York City", "word", {"max_words": 2, "max_len": 18}, "2 个单词", False),
            ("编号，甲。", "continuous", {}, "3 个正文字", True),
            ("编号，甲乙。", "continuous", {}, "3 个正文字", False),
        ]:
            project = make_project([{"start": 0, "end": 1000, "text": text}])
            get_main_track(project)["split_mode"] = split
            if saved:
                project["asr_limits"] = saved
            source.write_text(json.dumps(project), encoding="utf-8")
            request = replace(self.request(source), trigger="pipeline", limit_mode="inherit", asr_max_len=3)
            with self.subTest(text=text), patch("maw.postprocess_combo._request_completion", side_effect=self.identity) as call:
                if accepted:
                    result = run_file(request, Options(resegment=True, bold=True), self.settings)
                    self.assertEqual(get_main_track(read_project(result.project_path))["segments"][0]["text"], text)
                else:
                    with self.assertRaisesRegex(ValueError, "超过最大"):
                        run_file(request, Options(resegment=True, bold=True), self.settings)
                call.assert_called_once()
                self.assertIn(label, call.call_args.args[1])

    def test_srt_round_trip_bold_mosp_and_stale_hash(self):
        source = self.root / "source.srt"
        source.write_text("1\n00:00:00,000 --> 00:00:01,000\n词词\n", encoding="utf-8")
        original = source.read_bytes()
        with patch("maw.postprocess_combo._request_completion", side_effect=self.identity) as call:
            result = run_file(self.request(source, OutputMode.SRT), Options(bold=True), self.settings)
        self.assertEqual(call.call_count, 1)
        self.assertEqual(source.read_bytes(), original)
        self.assertIsNotNone(result.project_path)
        self.assertNotIn("**", result.srt_path.read_text(encoding="utf-8-sig"))
        project = read_project(result.project_path)
        segment = get_main_track(project)["segments"][0]
        self.assertEqual(valid_inline_bold(segment), ((0, 1),))
        self.assertEqual(segment["inline_bold"]["schema"], "maw.inline-bold.v1")
        segment["text"] = "改词"
        self.assertEqual(valid_inline_bold(segment), ())
        self.assertEqual(result.stats["requests"], 1)

    def test_resegment_real_multiline_round_trip(self):
        text = "甲\n乙丙"
        source = self.root / "multiline.mosp"
        cue = {"id": "a", "start": 0, "end": 900, "text": text,
               "items": [{"text": value, "start": i * 300, "end": (i + 1) * 300}
                         for i, value in enumerate(("甲", "\n乙", "丙"))]}
        source.write_text(json.dumps(make_project([cue]), ensure_ascii=False), encoding="utf-8")
        before = source.read_bytes()
        def split(settings, prompt, payload, **kwargs):
            data = payload[0]
            return {"choices": [{"message": {"content": json.dumps({"end_ids": data["legal_end_ids"]})}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=split):
            artifact = run_file(self.request(source), Options(resegment=True), self.settings)
        self.assertEqual(source.read_bytes(), before)
        expected = ["甲\n乙", "丙"]
        self.assertEqual([s["text"] for s in get_main_track(read_project(artifact.project_path))["segments"]], expected)
        self.assertEqual([s["text"] for s in get_main_track(read_srt(artifact.srt_path))["segments"]], expected)
        self.assertEqual("".join(expected), text)

    def test_stale_bold_mosp_round_trip_after_manual_edit(self):
        from maw.inline_bold import make_inline_bold
        source = self.root / "stale.mosp"
        cue = {"id": "a", "start": 0, "end": 1000, "text": "手改字幕", "inline_bold": make_inline_bold("字幕手改", [(2, 4)])}
        source.write_text(json.dumps(make_project([cue]), ensure_ascii=False), encoding="utf-8")
        original = source.read_bytes()
        def response(settings, prompt, payload, **kwargs):
            atom = payload[0]["atoms"][0]
            body = {"bold": [{"id": atom["id"], "start": 0, "end": 2, "text": "手改"}]}
            return {"choices": [{"message": {"content": json.dumps(body, ensure_ascii=False)}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=response):
            artifact = run_file(self.request(source), Options(bold=True), self.settings)
        self.assertEqual(source.read_bytes(), original)
        actual = get_main_track(read_project(artifact.project_path))["segments"][0]
        self.assertEqual(actual["text"], "手改字幕")
        self.assertEqual(valid_inline_bold(actual), ((0, 2),))
        self.assertEqual(get_main_track(read_project(source))["segments"][0]["inline_bold"], cue["inline_bold"])

    def test_millisecond_derived_frames_round_trip_and_protected_frame_cases(self):
        cue = {"id": "a", "start": 0, "end": 2800, "text": "欧卡很好用", "start_frame": 0, "end_frame": 84,
               "items": [{"text": "欧卡", "start": 0, "end": 1050, "start_frame": 0, "end_frame": 32},
                         {"text": "很好用", "start": 1050, "end": 2800, "start_frame": 32, "end_frame": 84}]}
        def response(settings, prompt, payload, **kwargs):
            data = payload[0]
            self.assertNotIn("frame", json.dumps(data))
            atoms = copy.deepcopy(data["atoms"])
            atoms[0]["text"] = atoms[0]["text"].replace("欧卡", "Orca")
            return {"choices": [{"message": {"content": json.dumps({"atoms": atoms, "end_ids": data["legal_end_ids"], "bold": [{"id": atoms[0]["id"], "start": 0, "end": 2, "text": atoms[0]["text"][:2]}]}, ensure_ascii=False)}}]}
        for kind in ("word", "no-items", "offset", "frames"):
            item = copy.deepcopy(cue)
            if kind == "no-items":
                item.pop("items")
            if kind == "offset":
                item["items"][0]["end_frame"] = 37
            project = make_project([item], project_fields={"timebase": {"unit": "frames" if kind == "frames" else "milliseconds", "fps": 30}})
            source = self.root / f"{kind}.mosp"
            source.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
            original = source.read_bytes()
            with self.subTest(kind=kind), patch("maw.postprocess_combo._request_completion", side_effect=response) as call:
                if kind in ("offset", "frames"):
                    with self.assertRaisesRegex(ValueError, "没有成功"):
                        run_file(self.request(source), Options(True, True, True), self.settings)
                    call.assert_not_called()
                    self.assertEqual(list(self.root.glob(f"{kind}*.srt")), [])
                else:
                    artifact = run_file(self.request(source), Options(True, True, True), self.settings)
                    self.assertEqual(call.call_count, 1)
                    actual = get_main_track(read_project(artifact.project_path))["segments"]
                    if kind == "word":
                        self.assertEqual([(s["text"], s["start"], s["end"], s["start_frame"], s["end_frame"]) for s in actual], [("Orca", 0, 1050, 0, 32), ("很好用", 1050, 2800, 32, 84)])
                        self.assertEqual([(i["start"], i["end"], i["start_frame"], i["end_frame"]) for row in actual for i in row["items"]], [(0, 1050, 0, 32), (1050, 2800, 32, 84)])
                    else:
                        self.assertEqual(len(actual), 1)
                        self.assertEqual((actual[0]["start_frame"], actual[0]["end_frame"]), (0, 84))
                        self.assertEqual(actual[0]["text"], "Orca很好用")
                self.assertEqual(source.read_bytes(), original)

    def test_old_project_round_trip_and_source_change(self):
        source = self.root / "old.mosp"
        source.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "原文", "custom": "keep"}]}, ensure_ascii=False), encoding="utf-8")
        before = source.read_bytes()
        with patch("maw.postprocess_combo._request_completion", side_effect=self.identity):
            artifact = run_file(self.request(source), Options(bold=True), self.settings)
        self.assertEqual(source.read_bytes(), before)
        cue = get_main_track(read_project(artifact.project_path))["segments"][0]
        self.assertEqual(cue["custom"], "keep")
        self.assertEqual(valid_inline_bold(cue), ((0, 1),))
        def mutate(*args, **kwargs):
            source.write_bytes(before + b" ")
            return self.identity(*args, **kwargs)
        with patch("maw.postprocess_combo._request_completion", side_effect=mutate):
            with self.assertRaisesRegex(ValueError, "发生变化"):
                run_file(self.request(source), Options(bold=True), self.settings)
        self.assertEqual([p for p in self.root.glob("old*.mosp") if p != source], [artifact.project_path])

    def test_partial_batch_failure_and_all_failure(self):
        source = self.root / "many.srt"
        source.write_text("\n".join(f"{i + 1}\n00:00:{i:02d},000 --> 00:00:{i:02d},500\n字幕{i}\n" for i in range(41)), encoding="utf-8")
        count = 0
        def partial(*args, **kwargs):
            nonlocal count
            count += 1
            return self.identity(*args, **kwargs) if count == 1 else {"choices": [{"message": {"content": "{}"}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=partial):
            result = run_file(self.request(source), Options(bold=True), self.settings)
        self.assertEqual(result.stats, {"batches": 2, "successful": 1, "failed": 1, "unattempted": 0, "requests": 2})
        self.assertEqual(len(get_main_track(read_project(result.project_path))["segments"]), 41)
        self.assertTrue(any("第 2 批" in warning for warning in result.warnings))
        with patch("maw.postprocess_combo._request_completion", return_value={"choices": [{"message": {"content": "{}"}}]}):
            with self.assertRaisesRegex(ValueError, "没有成功"):
                run_file(self.request(source), Options(bold=True), self.settings)
        self.assertEqual(list(self.root.glob("many*.mosp")), [result.project_path])

    def test_cancel_before_write_produces_no_files(self):
        source = self.root / "cancel.srt"
        source.write_text("1\n00:00:00,000 --> 00:00:01,000\n字幕\n", encoding="utf-8")
        with patch("maw.postprocess_combo._request_completion", side_effect=self.identity):
            with self.assertRaises(LlmClientError):
                run_file(self.request(source), Options(bold=True), self.settings, begin_commit=lambda: False)
        self.assertEqual(list(self.root.glob("cancel*.mosp")), [])

    def test_v2_binding_is_preserved_and_not_sent(self):
        project = make_project([{"id": "bound", "start": 0, "end": 1000, "text": "绑定"}, {"id": "free", "start": 1100, "end": 2000, "text": "字幕"}])
        main_id = project["tracks"][0]["id"]
        project["tracks"].append({"id": "sub", "role": "secondary", "name": "Sub", "enabled": True, "segments": [{"id": "translated", "start": 0, "end": 1000, "text": "bound"}]})
        project["bilingual"]["active_track_id"] = "sub"
        project["bindings"] = [{"id": "b", "source": {"track_id": main_id, "segment_id": "bound"}, "target": {"track_id": "sub", "segment_id": "translated"}, "start_offset_ms": 0, "end_offset_ms": 0}]
        source = self.root / "dual.mosp"
        source.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        def check(settings, prompt, payload, **kwargs):
            self.assertEqual([a["text"] for a in payload[0]["atoms"]], ["字幕"])
            return self.identity(settings, prompt, payload, **kwargs)
        with patch("maw.postprocess_combo._request_completion", side_effect=check):
            result = run_file(self.request(source), Options(bold=True), self.settings)
        reopened = read_project(result.project_path)
        self.assertEqual(reopened["bindings"], project["bindings"])
        self.assertEqual(reopened["tracks"][1], project["tracks"][1])
        self.assertEqual(get_main_track(reopened)["segments"][0], project["tracks"][0]["segments"][0])

    def test_gap_removal_protects_entire_project(self):
        source = self.root / "gap.mosp"
        project = make_project([{"id": "a", "start": 0, "end": 1000, "text": "字幕"}])
        project["gap_remove"] = {"schema": "moy.asr.gap_remove.v1", "manual": [{"start": 200, "end": 400}]}
        source.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        with patch("maw.postprocess_combo._request_completion") as call:
            with self.assertRaises(ValueError):
                run_file(self.request(source), Options(bold=True), self.settings)
        self.assertEqual(call.call_count, 0)

    def test_literal_punctuation_and_emoji_are_not_format(self):
        for number, text in enumerate(("欧卡!", "欧卡涨了35%", "欧卡 2.0-beta", "欧卡在 1/5 发布", "欧卡👨‍💻")):
            with self.subTest(text=text):
                source = self.root / f"literal{number}.mosp"
                source.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": text}]}, ensure_ascii=False), encoding="utf-8")
                def correct(settings, prompt, payload, **kwargs):
                    rows = copy.deepcopy(payload[0]["atoms"])
                    rows[0]["text"] = rows[0]["text"].replace("欧卡", "Orca")
                    return {"choices": [{"message": {"content": json.dumps({"atoms": rows}, ensure_ascii=False)}}]}
                with patch("maw.postprocess_combo._request_completion", side_effect=correct) as call:
                    result = run_file(self.request(source), Options(proofread=True), self.settings)
                self.assertEqual(call.call_count, 1)
                self.assertEqual(get_main_track(read_project(result.project_path))["segments"][0]["text"], text.replace("欧卡", "Orca"))

    def test_empty_and_distant_gap_preserve_affected_segment_only(self):
        for number, gaps in enumerate(([], [{"start": 2100, "end": 2200, "removed": True}])):
            source = self.root / f"gap{number}.mosp"
            data = {"segments": [{"id": "first", "start": 0, "end": 1000, "text": "字幕"}, {"id": "second", "start": 2000, "end": 3000, "text": "保留"}], "gap_remove": {"schema": "moy.asr.gap_remove.v1", "gaps": gaps}}
            source.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
            with patch("maw.postprocess_combo._request_completion", side_effect=self.identity) as call:
                result = run_file(self.request(source), Options(bold=True), self.settings)
            self.assertEqual(call.call_count, 1)
            reopened = read_project(result.project_path)
            cues = get_main_track(reopened)["segments"]
            self.assertTrue(valid_inline_bold(cues[0]))
            if gaps:
                self.assertEqual(cues[1]["text"], "保留")
                self.assertNotIn("inline_bold", cues[1])
            self.assertEqual(reopened["gap_remove"], read_project(source)["gap_remove"])

    def test_frame_mode_proofread_and_item_frame_times_survive(self):
        source = self.root / "frames.mosp"
        cue = {"id": "a", "start": 0, "end": 1000, "start_frame": 0, "end_frame": 25, "text": "字幕", "items": [{"text": "字幕", "start": 0, "end": 1000, "start_frame": 0, "end_frame": 25}]}
        source.write_text(json.dumps({"segments": [cue], "timebase": {"unit": "frames", "fps": 25}}, ensure_ascii=False), encoding="utf-8")
        def correct(settings, prompt, payload, **kwargs):
            response = json.loads(self.identity(settings, prompt, payload, **kwargs)["choices"][0]["message"]["content"])
            response["atoms"][0]["text"] = "校对"
            response["bold"][0]["text"] = "校"
            return {"choices": [{"message": {"content": json.dumps(response, ensure_ascii=False)}}]}
        with patch("maw.postprocess_combo._request_completion", side_effect=correct) as call:
            result = run_file(self.request(source), Options(True, False, True), self.settings)
        self.assertEqual(call.call_count, 1)
        reopened = get_main_track(read_project(result.project_path))["segments"][0]
        self.assertEqual((reopened["start_frame"], reopened["end_frame"]), (0, 25))
        self.assertEqual(reopened["items"][0], {**cue["items"][0], "text": "校对"})
        self.assertTrue(valid_inline_bold(reopened))

    def test_long_id_splits_and_respects_global_reserved_ids(self):
        batch = ComboBatchTests()
        batch.setUp()
        segments = copy.deepcopy(batch.segments)
        segments[0]["id"] = "x" * 160
        with patch("maw.postprocess_combo._request_completion", side_effect=ComboBatchTests.transport):
            result = run_batch(segments, Options(resegment=True), self.settings)
        self.assertLessEqual(len(result.segments[1]["id"]), 160)
        self.assertNotEqual(result.segments[0]["id"], result.segments[1]["id"])
        source = self.root / "long.mosp"
        source.write_text(json.dumps(make_project(segments), ensure_ascii=False), encoding="utf-8")
        with patch("maw.postprocess_combo._request_completion", side_effect=ComboBatchTests.transport):
            artifact = run_file(self.request(source), Options(resegment=True), self.settings)
        reopened = get_main_track(read_project(artifact.project_path))["segments"]
        self.assertEqual(len(reopened), 2)
        self.assertTrue(all(len(cue["id"]) <= 160 for cue in reopened))

    def test_media_follows_rebased_output_and_srt_fallback(self):
        original_dir, dest = self.root / "original", self.root / "dest"
        original_dir.mkdir()
        dest.mkdir()
        media = original_dir / "clip.mp4"
        media.write_bytes(b"fixture")
        source = original_dir / "old.mosp"
        source.write_text(json.dumps({"media": "clip.mp4", "segments": [{"start": 0, "end": 1000, "text": "字幕"}]}), encoding="utf-8")
        with patch("maw.postprocess_combo._request_completion", side_effect=self.identity):
            result = run_file(replace(self.request(source), output_directory=dest), Options(bold=True), self.settings)
        raw = json.loads(result.project_path.read_text(encoding="utf-8"))
        self.assertEqual((dest / raw["media"]).resolve(), media.resolve())
        srt = original_dir / "source.srt"
        srt.write_text("1\n00:00:00,000 --> 00:00:01,000\n字幕\n", encoding="utf-8")
        with patch("maw.postprocess_combo._request_completion", side_effect=self.identity):
            result = run_file(replace(self.request(srt), output_directory=dest, media_path=media), Options(bold=True), self.settings)
        raw = json.loads(result.project_path.read_text(encoding="utf-8"))
        self.assertEqual((dest / raw["media"]).resolve(), media.resolve())

    def test_gap_provenance_protects_ranges_and_unknown_fails_closed(self):
        segments = [{"id": "a", "start": 0, "end": 1000}, {"id": "b", "start": 1100, "end": 2000}]
        gap = {"schema": "moy.asr.gap_remove.v1", "gaps": [], "provenance": {"schema": "moy.asr.gap_provenance.v1", "sources": {"text_cut": [{"start": 1200, "end": 1300, "cleanup_scope": {"segment_id": "b", "item_start": 0, "item_end": 1, "text": "词"}}]}, "manual_overrides": [], "legacy": []}}
        self.assertEqual(_gap_protected_ids(gap, segments), {"b"})
        gap["provenance"]["sources"]["unknown_layer"] = []
        self.assertEqual(_gap_protected_ids(gap, segments), {"a", "b"})


if __name__ == "__main__":
    unittest.main()
