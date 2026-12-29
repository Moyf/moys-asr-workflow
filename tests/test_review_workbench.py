import copy
import json
import unittest

from maw.inline_bold import make_inline_bold, valid_inline_bold
from maw.inline_color import make_inline_color, valid_inline_color
from maw.postprocess_annotations import marker_state, write_annotations
from maw.postprocess_llm import LlmClientError
from maw.project_tracks import get_main_track, make_project
from maw.review_workbench import review_candidate


def cue(key, start, end, text, **extra):
    return dict(id=key, start=start, end=end, text=text, **extra)


def main(project):
    return get_main_track(project)["segments"]


def accept(key):
    return {"id": key, "choice": "accept"}


def edit(*rows):
    return {"id": "g1", "choice": "edit", "rows": list(rows)}


def apply(*decisions):
    return {"action": "apply", "decisions": list(decisions)}


class ReviewWorkbenchTests(unittest.TestCase):
    def setUp(self):
        self.source = make_project([cue("private-id", 0, 500, "原文", vendor={"data": "private-meta"})])
        self.target = make_project([cue("private-id", 0, 500, "候选")])

    def run_review(self, answer, operation="combo", **kwargs):
        def review(view):
            self.view = view
            return answer

        return review_candidate(self.source, self.target, operation=operation, review=review, **kwargs)

    def test_partial_split_merge_preserves_source_order_and_metadata(self):
        self.source = make_project([cue("a", 0, 500, "甲乙", vendor=1), cue("b", 500, 700, "丙"),
                                    cue("c", 700, 900, "丁"), cue("d", 950, 1000, "戊")])
        self.target = make_project([cue("a", 0, 250, "甲"), cue("x", 250, 500, "乙"),
                                    cue("b", 500, 900, "丙丁"), cue("d", 950, 1000, "戊")])
        for keys, ids, expected in (
            (["g1"], ["a", "x", "b", "c", "d"], ["resegment", "", "", ""]),
            (["g2"], ["a", "b", "d"], ["", "resegment", "resegment", ""]),
            (["g2", "g1"], ["a", "x", "b", "d"], ["resegment", "resegment", "resegment", ""]),
        ):
            result, decisions, _ = self.run_review(apply(*map(accept, keys)), "resegment")
            self.assertEqual([s["id"] for s in main(result)], ids)
            self.assertTrue(all(s["vendor"] == 1 for s in main(result) if s["id"] in ("a", "x")))
            self.assertEqual([action for action, _ in decisions], expected)
            self.assertTrue(all(bool(action) != bool(reason) for action, reason in decisions))
            self.assertEqual(decisions[-1], ("", "unchanged"))
            self.assertFalse(self.view["groups"][-1]["changed"])

    def test_repeated_words_and_codepoint_offsets(self):
        text = "🐳词和词"
        main(self.source)[0]["text"] = text
        main(self.target)[0].update(text=text, inline_bold=make_inline_bold(text, [[3, 4]]))
        result, decisions, _ = self.run_review(apply(accept("g1")))
        self.assertEqual(self.view["groups"][0]["suggested"][0]["bold"], [[3, 4]])
        self.assertEqual(valid_inline_bold(main(result)[0]), ((3, 4),))
        self.assertEqual(decisions, (("inline_bold", ""),))
        result, _, _ = self.run_review(apply(edit(dict(text=text, bold=[[1, 2]], colors=[]))))
        self.assertEqual(valid_inline_bold(main(result)[0]), ((1, 2),))

    def test_manual_edit_drops_stale_ranges_and_unmappable_words(self):
        main(self.source)[0]["items"] = [dict(start=0, end=500, text="原文")]
        main(self.target)[0].update(inline_bold=make_inline_bold("候选", [[1, 2]]),
                                    items=[dict(start=0, end=500, text="候选")])
        result, decisions, _ = self.run_review(apply(edit({"text": "无关"})))
        row = main(result)[0]
        self.assertNotIn("items", row)
        self.assertNotIn("inline_bold", row)
        self.assertEqual(row["vendor"], {"data": "private-meta"})
        self.assertEqual(decisions, (("replace_text", ""),))

    def test_word_clock_speaker_and_item_metadata_survive_split(self):
        speaker = {"id": "s1", "name": "甲方", "color": "#123456"}
        first = dict(start=0, end=220, text="甲", extra=1)
        second = dict(start=240, end=500, text="乙", extra=2)
        self.source = make_project([cue("a", 0, 500, "甲乙", items=[first, second], speaker="s1")],
                                   project_fields={"speakers": [speaker]})
        self.target = make_project([cue("a", 0, 220, "甲", items=[first]),
                                    cue("new", 240, 500, "乙", items=[second])])
        main(self.target)[1]["items"][0].pop("extra")
        result, decisions, _ = self.run_review(apply(accept("g1")))
        self.assertEqual(self.view["groups"][0]["speaker"], "甲方")
        self.assertEqual([s["speaker"] for s in main(result)], ["s1", "s1"])
        self.assertEqual([s["items"][0] for s in main(result)], [first, second])
        self.assertEqual(decisions, (("resegment", ""),))
        main(self.target)[1]["items"][0]["start"] = 250
        with self.assertRaises(ValueError):
            self.run_review(apply(accept("g1")))

    def test_reverting_text_with_color_restores_words_even_if_candidate_lost_them(self):
        items = [dict(text=c, start=i * 100, end=i * 100 + 80, extra={"index": i})
                 for i, c in enumerate("北京欢迎")]
        self.source = make_project([cue("a", 0, 500, "北京欢迎", items=items)])
        self.target = make_project([cue("a", 0, 500, "上海欢迎",
                                        inline_bold=make_inline_bold("上海欢迎", [[0, 2]]))])
        result, decisions, _ = self.run_review(apply(edit(dict(
            text="北京欢迎", styleText="北京欢迎", colors=[[0, 2, "#168a69"]],
        ))), "proofread")
        row, = main(result)
        self.assertEqual(row["items"], items)
        self.assertEqual(valid_inline_color(row), ((0, 2, "#168A69"),))
        self.assertNotIn("inline_bold", row)
        self.assertEqual(decisions, (("inline_color", ""),))

    def test_reverting_with_style_never_revives_unaligned_source_words(self):
        self.source = make_project([cue("a", 0, 500, "北京", items=[dict(text="过期", start=0, end=500)])])
        self.target = make_project([cue("a", 0, 500, "上海")])
        result, _, _ = self.run_review(apply(edit(dict(text="北京", bold=[[0, 2]]))))
        self.assertNotIn("items", main(result)[0])

    def test_unknown_inline_color_preserved_but_cannot_be_added(self):
        main(self.target)[0]["inline_colors"] = {"schema": "future"}
        with self.assertRaises(ValueError):
            self.run_review(apply(accept("g1")))
        main(self.source)[0]["inline_colors"] = {"schema": "future"}
        self.assertEqual(self.run_review(apply())[0], self.source)

    def test_expired_v1_styles_unlock_without_rebinding_on_return_to_old_text(self):
        styles = dict(inline_bold=make_inline_bold("Hello", [[0, 5]]),
                      inline_color=make_inline_color("Hello", [[2, 5, "#ABCDEF"]]))
        self.source = make_project([cue("a", 0, 500, "Welcome", **styles)])
        self.target = make_project([cue("a", 0, 500, "Hello", **styles)])
        saved = copy.deepcopy((self.source, self.target))
        self.assertEqual(self.run_review(apply())[0], self.source)
        group = self.view["groups"][0]
        self.assertFalse(group["locked"])
        for row in group["source"] + group["suggested"]:
            self.assertEqual((row["bold"], row["colors"]), ([], []))
        result, decisions, _ = self.run_review(apply(accept("g1")))
        self.assertEqual(main(result), [cue("a", 0, 500, "Hello")])
        self.assertEqual(decisions, (("replace_text", ""),))
        self.assertEqual((self.source, self.target), saved)

        self.target = copy.deepcopy(self.source)
        result, _, _ = self.run_review(apply(edit(dict(text="Hello"))))
        self.assertEqual(main(result), [cue("a", 0, 500, "Hello")])
        result, _, _ = self.run_review(apply(edit(dict(text="Hello", bold=[[0, 5]]))))
        self.assertEqual(valid_inline_bold(main(result)[0]), ((0, 5),))
        self.assertNotIn("inline_color", main(result)[0])

    def test_expired_styles_on_split_do_not_block_or_transfer_to_children(self):
        styles = dict(inline_bold=make_inline_bold("乙", [[0, 1]]),
                      inline_color=make_inline_color("乙", [[0, 1, "#ABCDEF"]]))
        self.source = make_project([cue("a", 0, 500, "甲乙", **styles)])
        self.target = make_project([cue("a", 0, 250, "甲", **styles), cue("x", 250, 500, "乙", **styles)])
        result, decisions, _ = self.run_review(apply(accept("g1")), "resegment")
        self.assertEqual(main(result), [cue("a", 0, 250, "甲"), cue("x", 250, 500, "乙")])
        self.assertEqual(decisions, (("resegment", ""),))

    def test_expired_style_preserves_other_live_style_and_protections(self):
        row = main(self.source)[0]
        row.update(inline_bold=make_inline_bold("原文", [[0, 1]]),
                   inline_color=make_inline_color("旧文", [[0, 2, "#123456"]]))
        self.target = copy.deepcopy(self.source)
        result, _, _ = self.run_review(apply(edit(dict(text="原文", colors=[[1, 2, "#456789"]]))))
        self.assertEqual(main(result)[0]["inline_bold"], row["inline_bold"])
        self.assertEqual(valid_inline_color(main(result)[0]), ((1, 2, "#456789"),))
        self.assertEqual(self.run_review(apply(), protected_ids=[row["id"]])[0], self.source)
        self.assertTrue(self.view["groups"][0]["locked"])

    def test_malformed_or_extended_styles_stay_protected_even_with_old_crc(self):
        bold = make_inline_bold("旧文", [[0, 1]])
        color = make_inline_color("旧文", [[0, 1, "#123456"]])
        for key, payload in (
            ("inline_bold", dict(bold, ranges=[[False, 1]])),
            ("inline_bold", dict(bold, ranges=[[0, 2], [1, 2]])),
            ("inline_bold", dict(bold, schema="future")),
            ("inline_color", dict(color, extra=True)),
            ("inline_color", dict(color, text_crc32="bad")),
            ("inline_color", dict(color, ranges=[[0, 1, "red"]])),
            ("inline_color", dict(make_inline_color("原文", []), ranges=[[0, 3, "#123456"]])),
        ):
            with self.subTest(key=key, payload=payload):
                self.source = make_project([cue("a", 0, 500, "原文", **{key: payload})])
                self.target = make_project([cue("a", 0, 500, "候选")])
                self.assertEqual(self.run_review(apply())[0], self.source)
                self.assertTrue(self.view["groups"][0]["locked"])
                self.source, self.target = self.target, self.source
                with self.assertRaises(ValueError):
                    self.run_review(apply(accept("g1")))

    def test_color_only_edit_normalizes_and_counts_once(self):
        text = "🐳词与词"
        self.source = make_project([cue("a", 0, 500, text, inline_bold=make_inline_bold(text, [[3, 4]]))])
        self.target = copy.deepcopy(self.source)
        colors = [[3, 4, "#168a69"], [1, 2, "#168A69"], [2, 3, "#168a69"], [3, 4, "#168A69"]]
        result, decisions, _ = self.run_review(apply(edit(dict(text=text, colors=colors))))
        self.assertEqual(decisions, (("inline_color", ""),))
        self.assertEqual(main(result)[0]["inline_color"], make_inline_color(text, [[1, 4, "#168A69"]]))
        self.assertEqual(valid_inline_bold(main(result)[0]), ((3, 4),))
        self.target = result
        accepted, decisions, _ = self.run_review(apply(accept("g1")))
        self.assertEqual(accepted, result)
        self.assertEqual(decisions, (("inline_color", ""),))
        self.assertEqual(self.view["groups"][0]["kinds"], ["style"])
        self.assertEqual(self.view["groups"][0]["suggested"][0]["colors"], [[1, 4, "#168A69"]])
        self.assertEqual(self.run_review(apply())[0], self.source)
        self.assertEqual(main(self.run_review({"action": "markers"})[0]), main(self.source))
        self.source = copy.deepcopy(result)
        removed, decisions, _ = self.run_review(apply(edit(dict(text=text, colors=[]))))
        self.assertNotIn("inline_color", main(removed)[0])
        self.assertEqual(decisions, (("inline_color", ""),))

    def test_color_and_bold_are_bound_to_the_edited_text(self):
        text = "猫和狗"
        colors = [[0, 1, "#168A69"]]
        self.source = self.target = make_project([cue(
            "a", 0, 500, text, inline_bold=make_inline_bold(text, [[0, 1]]),
            inline_color=make_inline_color(text, colors),
        )])
        for data in (dict(text="鱼和狗"), dict(text="鱼和狗", colors=colors, bold=[[0, 1]])):
            result, _, _ = self.run_review(apply(edit(data)))
            self.assertNotIn("inline_color", main(result)[0])
            self.assertNotIn("inline_bold", main(result)[0])
        result, _, _ = self.run_review(apply(edit(dict(text="🐳猫和狗", colors=[[1, 2, "#168a69"]]))))
        self.assertEqual(valid_inline_color(main(result)[0]), ((1, 2, "#168A69"),))
        self.assertNotIn("inline_bold", main(result)[0])
        main(self.source)[0]["inline_color"]["vendor"] = True
        self.assertEqual(self.run_review(apply())[0], self.source)
        self.assertTrue(self.view["groups"][0]["locked"])

    def test_explicit_final_text_can_rebind_the_same_style_after_correction(self):
        text = "阿莫"
        bold, colors = [[0, 2]], [[0, 2, "#168A69"]]
        self.source = make_project([cue("a", 0, 500, text)])
        self.target = make_project([cue("a", 0, 500, text, inline_bold=make_inline_bold(text, bold),
                                        inline_color=make_inline_color(text, colors))])
        for style in (dict(bold=bold), dict(colors=colors), dict(bold=bold, colors=colors)):
            with self.subTest(style=style):
                stale, _, _ = self.run_review(apply(edit(dict(text="阿墨", **style))))
                self.assertFalse(valid_inline_bold(main(stale)[0]))
                self.assertFalse(valid_inline_color(main(stale)[0]))
                result, decisions, warnings = self.run_review(apply(edit(dict(text="阿墨", styleText="阿墨", **style))))
                row, = main(result)
                self.assertEqual(valid_inline_bold(row), ((0, 2),) if "bold" in style else ())
                self.assertEqual(valid_inline_color(row), ((0, 2, "#168A69"),) if "colors" in style else ())
                self.assertEqual(decisions, (("replace_text", ""),))
                self.assertNotIn("styleText", json.dumps([result, self.view, warnings]))

    def test_final_style_binding_rejects_mismatch_empty_or_invalid_ranges(self):
        for data in (
            dict(styleText="阿莫", bold=[[0, 2]]), dict(styleText=None, bold=[[0, 2]]),
            dict(styleText="阿墨"), dict(styleText="阿墨", bold=[], colors=[]),
            dict(styleText="阿墨", bold=[[0, 3]]), dict(styleText="阿墨", colors=[[0, 2, "#fff"]]),
            dict(styleText="阿墨", bold=[[0, 2]], colors=[[0, 2, "#123456"], [1, 2, "#345678"]]),
        ):
            with self.subTest(data=data), self.assertRaises(ValueError):
                self.run_review(apply(edit(dict(text="阿墨", **data))))

    def test_multiline_same_layout_accepts_style_change(self):
        text = "前一行\n后一行"
        self.source = self.target = make_project([cue("a", 0, 500, text)])
        data = dict(text=text, colors=[[4, 7, "#abcdef"]])
        result, _, _ = self.run_review(apply(edit(data)))
        self.assertEqual(valid_inline_color(main(result)[0]), ((4, 7, "#ABCDEF"),))
        self.assertEqual(main(result)[0]["text"], text)
        with self.assertRaises(ValueError):
            self.run_review(apply(edit(dict(text="前一行\n后\n一行"))))

    def test_multiline_whitespace_is_checked_in_both_directions(self):
        text = "甲\r\n \n乙"
        self.source = self.target = make_project([cue("a", 0, 500, text)])
        valid = "甲改\r\n\t\n乙改"
        result, _, _ = self.run_review(apply(edit(dict(text=valid))))
        self.assertEqual(main(result)[0]["text"], valid)
        for invalid in ("甲\r\n中\n乙", "甲\r\n \n ", " \r\n \n乙", "甲\n \n乙"):
            with self.subTest(text=invalid), self.assertRaises(ValueError):
                self.run_review(apply(edit(dict(text=invalid))))

    def test_view_only_exposes_nonzero_normalized_maximum(self):
        self.run_review(apply())
        self.assertNotIn("maxChars", self.view)
        self.run_review(apply(), max_chars="5")
        self.assertEqual(self.view["maxChars"], 5)
        self.assertIs(type(self.view["maxChars"]), int)

    def test_inherited_stale_color_cannot_move_to_new_text_or_block_other_groups(self):
        color = make_inline_color("甲乙", [[0, 1, "#123456"]])
        self.source = make_project([cue("a", 0, 500, "甲乙", inline_color=color), cue("b", 500, 800, "丙")])
        self.target = make_project([cue("a", 0, 500, "丁乙", inline_color=color), cue("b", 500, 800, "丙")])
        result, _, _ = self.run_review(apply(accept("g1")))
        self.assertNotIn("inline_color", main(result)[0])
        self.target = make_project([cue("a", 0, 250, "甲", inline_color=color),
                                    cue("x", 250, 500, "乙", inline_color=color), cue("b", 500, 800, "丁")])
        result, _, _ = self.run_review(apply(accept("g2")))
        self.assertTrue(self.view["groups"][0]["locked"])
        self.assertEqual(main(result)[0], main(self.source)[0])
        self.assertEqual(main(result)[1]["text"], "丁")

    def test_view_detached_and_no_project_leak(self):
        saved = copy.deepcopy((self.source, self.target))

        def review(view):
            self.assertNotIn("private", json.dumps(view))
            view["groups"][0]["suggested"][0].update(text="篡改", start=300)
            return apply(accept("g1"))

        result, _, _ = review_candidate(self.source, self.target, operation="proofread", review=review)
        self.assertEqual(main(result)[0]["text"], "候选")
        self.assertEqual(main(result)[0]["start"], 0)
        self.assertEqual((self.source, self.target), saved)

        def stale(view):
            main(self.source)[0]["text"] = "后来修改"
            return apply(accept("g1"))

        with self.assertRaises(ValueError):
            review_candidate(self.source, self.target, operation="proofread", review=stale)

    def test_invalid_answers_rejected_atomically(self):
        saved = copy.deepcopy((self.source, self.target))
        for answer in (
            {}, {"action": "markers", "project": {}}, {"action": "apply"},
            apply(accept("g2")), apply(accept("g1"), accept("g1")), apply({**accept("g1"), "rows": []}),
            apply(edit()), apply(edit({"text": "甲"}, {"text": "乙"})), apply(edit({"text": " "})),
            apply(edit({"text": "甲", "start": 1})), apply(edit({"text": "甲", "file": "bad"})),
            *(apply(edit({"text": "a\u0301字", "colors": spans})) for spans in (
                [[0, 1, "#17a369"]], [[False, 2, "#17a369"]], [[0, 4, "#17a369"]], [[0, 2, "red"]],
                [[0, 3, "#17a369"], [2, 3, "#123456"]], [[0, 2, "#aaaaaa00"]], None,
            )),
            *(apply(edit({"text": "a\u0301字", "bold": spans})) for spans in (
                [[0, 1]], [[False, 2]], [[0, 4]], [[0, 2], [0, 2]], [[0, 3], [2, 3]], [[2, 2]], None,
            )),
        ):
            with self.subTest(answer=answer), self.assertRaises(ValueError):
                self.run_review(answer)
        with self.assertRaises(ValueError):
            self.run_review(apply(edit({"text": "超过限制"})), max_chars=2)
        self.assertEqual((self.source, self.target), saved)

    def test_cancel_or_disconnected_never_applies(self):
        for answer in (None, {"action": "cancel"}):
            with self.assertRaises(LlmClientError) as error:
                self.run_review(answer)
            self.assertEqual(error.exception.category, "cancelled")

    def test_crossed_ids_and_protected_rows_cannot_be_forced(self):
        for target in ([cue("b", 0, 500, "乙"), cue("a", 500, 900, "甲")],
                       [cue("a", 0, 600, "甲"), cue("b", 600, 900, "乙")]):
            self.source = make_project([cue("a", 0, 500, "甲"), cue("b", 500, 900, "乙")])
            self.target = make_project(target)
            self.assertEqual(self.run_review(apply())[0], self.source)
            self.assertTrue(all(g["locked"] for g in self.view["groups"]))
            with self.assertRaises(ValueError):
                self.run_review(apply(accept("g1")))
        self.target = copy.deepcopy(self.source)
        with self.assertRaises(ValueError):
            self.run_review(apply(edit({"text": "改"})), protected_ids=["a"])

    def test_translation_atomic_and_identity_bound(self):
        self.source = make_project([cue("a", 0, 500, "甲"), cue("b", 500, 900, "乙")])
        self.target = make_project([cue("a", 0, 500, "A"), cue("b", 500, 900, "B")])
        for answer in (apply(accept("g1")), apply({"id": "g1", "choice": "keep"}, accept("g2")),
                       apply(edit({"text": " "}), accept("g2")), {"action": "markers"}):
            with self.assertRaises(ValueError):
                self.run_review(answer, "translate_en")
        answer = apply(accept("g2"), edit({"text": "Alpha"}))
        result, decisions, _ = self.run_review(answer, "translate_en")
        self.assertEqual([s["text"] for s in main(result)], ["Alpha", "B"])
        self.assertEqual(decisions, (("translate", ""), ("translate", "")))
        main(self.target)[0]["id"] = "wrong"
        with self.assertRaises(ValueError):
            self.run_review(answer, "translate_zh")

    def test_translation_prefilter_requires_accept_and_exact_blanks(self):
        self.source = make_project([cue("a", 0, 100, "  ", vendor=True),
                                    cue("b", 100, 200, "OK"), cue("c", 200, 300, "你好")])
        self.target = make_project([cue("a", 0, 100, "  "), cue("b", 100, 200, "OK"),
                                    cue("c", 200, 300, "Hi")])

        def confirm(*choices):
            return self.run_review(apply(*choices), "translate_en", protected_ids={"a", "b"})

        answers = [accept(key) for key in ("g1", "g2", "g3")]
        result, decisions, _ = confirm(*answers)
        self.assertEqual(main(result)[:2], main(self.source)[:2])
        self.assertEqual(decisions, (("", "protected"), ("", "protected"), ("translate", "")))
        self.assertTrue(all(g["locked"] and not g["changed"] for g in self.view["groups"][:2]))
        for index in (0, 1):
            for choice in ({"choice": "keep"}, {"choice": "edit", "rows": [{"text": "填空"}]}):
                invalid = answers.copy()
                invalid[index] = {**answers[index], **choice}
                with self.assertRaises(ValueError):
                    confirm(*invalid)
        with self.assertRaises(ValueError):
            confirm(*answers[1:])
        for index, text in ((0, " "), (0, "填空"), (1, "OK!"), (2, " ")):
            row = main(self.target)[index]
            original = row["text"]
            row["text"] = text
            with self.assertRaises(ValueError):
                confirm(*answers)
            row["text"] = original

    def test_risks_default_keep_and_annotations_only(self):
        main(self.source)[0]["text"] = "Orca 10公斤"
        main(self.target)[0]["text"] = "Orka 10克"
        self.source["markers"] = {"schema": "moy.asr.markers.v1", "items": [{"id": "user", "note": "保留"}]}
        self.assertEqual(self.run_review(apply())[0], self.source)
        write_annotations(self.target, {"a": main(self.source)[0]},
                          [{"source_ids": ["a"], "kind": "review", "message": "核对名称"}], "combo")
        result, decisions, _ = self.run_review({"action": "markers"})
        self.assertEqual(main(result), main(self.source))
        self.assertFalse(decisions[0][0])
        self.assertTrue({"number", "term", "review"} <= set(self.view["groups"][0]["kinds"]))
        old, marker = result["markers"]["items"]
        self.assertEqual(old, self.source["markers"]["items"][0])
        self.assertEqual(marker["ai"]["task"], "combo")
        self.assertEqual(marker["review"]["status"], "pending")
        self.assertIn("核对名称", marker["note"])
        self.assertIn("单位", marker["note"])

    def test_obvious_quantity_changes(self):
        for old, new in (("-2.50%", "+2.50%"), ("-0.25", "-0.75"), ("￥１００", "$100"),
                         ("每秒３０帧", "每秒３０秒"), ("20℃", "20℉"), ("0.5kg", "0.5g"),
                         ("2千瓦", "2千瓦时"), ("2千瓦时", "2千"), ("二千瓦", "二千瓦时"),
                         ("2万", "2万元"), ("2万元", "2万美元"), ("2千米", "2千克"),
                         ("3 MB/s", "3 MB"), ("3 km/h", "3 km"), ("one hour", "two hours"),
                         ("3 dollars", "3 pounds"), ("负三度", "三度"), ("三点半", "三点"),
                         ("时间 07:35 PM", "时间 07:35 AM"), ("2026-12-25", "2026-12-26"),
                         ("12时30分", "12时35分"), ("12月25号", "12月26号"),
                         ("v1.2.3-beta.1", "v1.2.3-rc.1"), ("负三", "三"),
                         ("10–20 kg", "10–21 kg"), ("v2.0.13", "v2.0.14"),
                         ("2 台", "2 件"), ("12 年", "12 月"), ("-5 ~ -2 ℃", "-5 ~ 2 ℃"),
                         ("百分之五", "百分之六"), ("80%", "80")):
            with self.subTest(old=old, new=new):
                main(self.source)[0]["text"] = old
                main(self.target)[0]["text"] = new
                self.assertEqual(self.run_review(apply())[0], self.source)
                self.assertIn("number", self.view["groups"][0]["kinds"])
        main(self.source)[0]["text"] = "－２．５％"
        main(self.target)[0]["text"] = "-2.5%"
        self.run_review(apply())
        self.assertNotIn("number", self.view["groups"][0]["kinds"])

    def test_number_risk_is_only_for_changed_quantities(self):
        for old, new in (
            ("检查 30 fps", "再检查 30 fps"), ("日期 2026-12-25", "日期 2026-12-25"),
            ("一起看看", "共同看看"), ("一直如此", "始终如此"), ("千万别错过", "不要错过"),
            ("3 new files", "3 other files"), ("3 kg", "3kg"),
        ):
            with self.subTest(old=old, new=new):
                main(self.source)[0]["text"] = old
                main(self.target)[0]["text"] = new
                self.run_review(apply())
                self.assertNotIn("number", self.view["groups"][0]["kinds"])

    def test_numbers_on_opposite_cue_edges_stay_independent(self):
        self.source = make_project([cue("a", 0, 200, "12"), cue("b", 200, 500, "34")])
        self.target = make_project([cue("a", 0, 500, "1234")])
        result, _, _ = self.run_review(apply(), "resegment")
        self.assertEqual(result, self.source)
        self.assertIn("number", self.view["groups"][0]["kinds"])
        main(self.target)[0]["text"] = "12 34"
        self.run_review(apply())
        self.assertNotIn("number", self.view["groups"][0]["kinds"])
        self.source = make_project([cue("a", 0, 500, "温度 12 度，风速 34 km/h")])
        self.target = make_project([cue("a", 0, 200, "温度 12 度，"), cue("b", 200, 500, "风速 34 km/h")])
        self.run_review(apply(), "resegment")
        self.assertNotIn("number", self.view["groups"][0]["kinds"])

    def test_markers_only_typo_preserves_edits_and_no_duplicates(self):
        main(self.source)[0]["text"] = "阿莫"
        main(self.target)[0]["text"] = "阿墨"
        answer = {"action": "markers"}
        result, _, _ = self.run_review(answer, "proofread")
        self.assertEqual(main(result), main(self.source))
        marker, = result["markers"]["items"]
        self.assertIn("阿墨", marker["note"])
        self.assertEqual(marker["review"]["status"], "pending")
        self.assertEqual(marker["ai"]["task"], "proofread")
        self.source = result
        self.assertEqual(self.run_review(answer, "proofread")[0], result)
        marker.update(note="已人工核对", review={"status": "resolved"})
        self.assertEqual(self.run_review(answer, "proofread")[0], result)
        self.target = copy.deepcopy(result)
        self.assertEqual(self.run_review(answer, "proofread")[0], result)

    def test_markers_only_single_range_for_merge_no_changes_no_marker(self):
        self.source = make_project([cue("a", 0, 500, "今天"), cue("b", 500, 800, "下雨")])
        self.target = make_project([cue("a", 0, 800, "今天下雨")])
        answer = {"action": "markers"}
        result, decisions, _ = self.run_review(answer, "resegment")
        self.assertEqual(main(result), main(self.source))
        self.assertTrue(all(not action for action, _ in decisions))
        marker, = result["markers"]["items"]
        self.assertEqual((marker["start"], marker["end"]), (0, 800))
        self.assertIn("断句", marker["note"])
        self.target = copy.deepcopy(self.source)
        self.assertEqual(self.run_review(answer, "resegment")[0], self.source)

    def price_review(self, message="检查人名"):
        self.source = make_project([cue("a", 0, 500, "价格10元")])
        write_annotations(self.source, {"a": main(self.source)[0]},
                          [{"source_ids": ["a"], "kind": "review", "message": message}], "proofread")
        self.target = copy.deepcopy(self.source)
        main(self.target)[0]["text"] = "价格20元"
        return self.source["markers"]["items"][0]

    def test_existing_pending_review_merges_new_price_risk_once(self):
        original = self.price_review()
        original["vendor"] = {"keep": True}
        answer = {"action": "markers"}
        result, _, _ = self.run_review(answer, "proofread")
        marker, = result["markers"]["items"]
        self.assertEqual(marker["id"], original["id"])
        self.assertEqual(marker["vendor"], original["vendor"])
        self.assertEqual(marker["ai"]["generated"], marker_state(marker))
        self.assertEqual(marker["review"]["reason"].count("检查人名"), 1)
        self.assertEqual(marker["review"]["reason"].count("数字或单位"), 1)
        self.assertIn("数字或单位", marker["note"])
        self.assertEqual(original["review"]["reason"], "检查人名")
        self.assertEqual(main(result), main(self.source))
        self.source = result
        self.assertEqual(self.run_review(answer, "proofread")[0], result)

    def test_existing_edited_or_confirmed_review_is_protected_from_new_price_risk(self):
        for change in ({"note": "人工补充"}, {"review": {"status": "confirmed", "reason": "检查人名"}},
                       {"start": 5}, {"color": "#123456"}):
            with self.subTest(change=change):
                old = self.price_review()
                old.update(change)
                result, _, _ = self.run_review({"action": "markers"}, "proofread")
                self.assertEqual(result, self.source)

    def test_full_length_pending_reason_keeps_old_note_and_separate_new_risk(self):
        old = self.price_review("名" * 300)
        answer = {"action": "markers"}
        result, _, _ = self.run_review(answer, "proofread")
        previous, extra = result["markers"]["items"]
        self.assertEqual(previous, old)
        self.assertIn("数字或单位", extra["note"])
        self.assertNotEqual(previous["id"], extra["id"])
        self.source = result
        self.assertEqual(self.run_review(answer, "proofread")[0], result)

    def test_full_reason_supplement_accepts_new_suggestions_once(self):
        old = self.price_review("名" * 300)
        answer = {"action": "markers"}
        self.source, _, warnings = self.run_review(answer, "proofread")
        self.assertFalse(warnings)
        extra = self.source["markers"]["items"][1]
        extra["vendor"] = {"keep": True}
        self.target = copy.deepcopy(self.source)
        main(self.target)[0]["text"] = "售价10元"
        result, _, warnings = self.run_review(answer, "proofread")
        self.assertFalse(warnings)
        previous, updated = result["markers"]["items"]
        self.assertEqual(previous, old)
        self.assertEqual(main(result), main(self.source))
        self.assertEqual(updated["id"], extra["id"])
        self.assertEqual(updated["vendor"], extra["vendor"])
        self.assertEqual(updated["ai"]["key"], extra["ai"]["key"])
        self.assertEqual(updated["ai"]["generated"], marker_state(updated))
        self.assertEqual(updated["review"]["reason"].count("数字或单位"), 1)
        self.assertEqual(updated["review"]["reason"].count("售价10元"), 1)
        self.assertIn("售价10元", updated["note"])
        self.assertNotIn("售价10元", extra["note"])
        self.source = result
        for price in ("售价10元", "价格20元"):
            main(self.target)[0]["text"] = price
            self.target.pop("markers", None)
            again, _, warnings = self.run_review(answer, "proofread")
            self.assertEqual(again, result)
            self.assertFalse(warnings)

    def test_full_or_protected_supplement_warns_and_preserves_both_markers(self):
        self.price_review("名" * 300)
        answer = {"action": "markers"}
        first, _, _ = self.run_review(answer, "proofread")
        for state in ("full", "confirmed", "edited"):
            with self.subTest(state=state):
                self.source = copy.deepcopy(first)
                extra = self.source["markers"]["items"][1]
                if state == "confirmed":
                    extra["review"]["status"] = "confirmed"
                elif state == "edited":
                    extra["note"] = "人工核对"
                else:
                    extra["review"]["reason"] = "字" * 300
                    extra["note"] = "[AI] 待核查：" + "字" * 300
                    extra["ai"]["generated"] = marker_state(extra)
                self.target = make_project([cue("a", 0, 500, "售价10元")])
                result, _, warnings = self.run_review(answer, "proofread")
                self.assertEqual(result, self.source)
                self.assertEqual(len(warnings), 1)
                self.assertIn("0 毫秒", warnings[0])
                self.assertIn("未追加新疑点", warnings[0])

    def test_replaying_same_model_note_does_not_add_a_fallback_suggestion(self):
        self.price_review("请检查售价")
        self.source.pop("markers")
        main(self.target)[0]["text"] = "售价10元"
        answer = {"action": "markers"}
        self.source, _, _ = self.run_review(answer, "proofread")
        again, _, warnings = self.run_review(answer, "proofread")
        self.assertEqual(again, self.source)
        self.assertFalse(warnings)
        self.assertEqual(again["markers"]["items"][0]["review"]["reason"], "请检查售价")

    def test_long_new_model_reason_cannot_truncate_same_run_risk(self):
        self.price_review("名" * 300)
        self.source.pop("markers")
        answer = {"action": "markers"}
        result, _, warnings = self.run_review(answer, "proofread")
        self.assertFalse(warnings)
        note, risk = result["markers"]["items"]
        self.assertEqual(note["review"]["reason"], "名" * 300)
        self.assertIn("数字或单位", risk["note"])
        self.source = result
        self.assertEqual(self.run_review(answer, "proofread")[0], result)

    def test_secondary_binding_and_user_metadata_survive(self):
        self.source["tracks"].insert(0, dict(id="secondary", name="副轨", role="secondary", enabled=True,
                                             segments=[cue("s", 20, 560, "保留")]))
        self.source["bilingual"]["active_track_id"] = "secondary"
        self.source["bindings"] = [dict(id="bind", source=dict(track_id="main", segment_id="private-id"),
                                        target=dict(track_id="secondary", segment_id="s"),
                                        start_offset_ms=20, end_offset_ms=60, vendor="preserve")]
        self.source["gap_remove"] = {"schema": "moy.asr.gap_remove.v1", "gaps": [{"start": 700, "end": 800}]}
        result, _, _ = self.run_review(apply(accept("g1")))
        self.assertEqual(result["tracks"][0], self.source["tracks"][0])
        self.assertEqual(result["bindings"], self.source["bindings"])
        self.assertEqual(result["gap_remove"], self.source["gap_remove"])
        self.target = make_project([cue("private-id", 0, 200, "原"), cue("new", 200, 500, "文")])
        with self.assertRaises(ValueError):
            self.run_review(apply(accept("g1")))
