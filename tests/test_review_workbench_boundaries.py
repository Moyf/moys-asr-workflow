import copy
import unittest

from maw.inline_bold import make_inline_bold, valid_inline_bold
from maw.inline_color import make_inline_color, valid_inline_color
from maw.project_tracks import get_main_track, make_project
from maw.review_workbench import review_candidate


def cue(key, items):
    return dict(id=key, text="".join(i["text"] for i in items), start=items[0]["start"],
                end=items[-1]["end"], items=items, vendor={"retain": True})


def words(*texts):
    return [dict(text=text, start=i * 500, end=i * 500 + 250, original=i) for i, text in enumerate(texts)]


def choose(option, group="g1", **extras):
    return dict(action="apply", decisions=[dict(id=group, choice="alternative", alternativeId=option, **extras)])


class ReviewBoundariesTests(unittest.TestCase):
    def setUp(self):
        self.items = words("今天", "下雨，", "所以", "回家")
        self.items[1]["end"] = 550
        self.source = make_project([cue("a", self.items)])
        self.target = copy.deepcopy(self.source)

    def review(self, callback=None, operation="resegment", **kwargs):
        def confirm(view):
            self.group = view["groups"][0]
            self.options = self.group.get("alternatives", [])
            return callback(view) if callback else dict(action="apply", decisions=[])

        return review_candidate(self.source, self.target, operation=operation, review=confirm, **kwargs)

    def pick(self, kind):
        return choose(next(o["id"] for o in self.options if o["type"] == kind))

    def edit_option(self, kind="split"):
        option = next(o for o in self.options if o["type"] == kind)
        rows = [{k: s[k] for k in ("text", "bold", "colors")} for s in option["rows"]]
        return dict(id="g1", choice="edit", alternativeId=option["id"], rows=rows)

    def test_edit_split_preserves_timing_and_uses_local_style_offsets(self):
        def select(view):
            self.assertEqual(view["maxChars"], 5)
            change = self.edit_option()
            first, last = change["rows"]
            first.update(text="明天下雨，", styleText="明天下雨，", bold=[[0, 2]])
            last.update(colors=[[2, 4, "#168a69"]])
            return dict(action="apply", decisions=[change])

        result, decisions, _ = self.review(select, operation="combo", allow_boundaries=True, max_chars=5)
        first, last = get_main_track(result)["segments"]
        self.assertEqual((first["text"], first["end"], last["start"]), ("明天下雨，", 550, 1000))
        self.assertEqual(valid_inline_bold(first), ((0, 2),))
        self.assertNotIn("styleText", first)
        self.assertEqual(valid_inline_color(last), ((2, 4, "#168A69"),))
        self.assertEqual(last["items"], self.items[2:])
        self.assertEqual(decisions, (("resegment", ""),))

    def test_edit_split_restores_original_timed_characters_without_stale_style(self):
        items = words(*"北京欢迎")
        items[0]["vendor"] = {"confidence": 0.89}
        original = cue("a", items)
        original.update(start=0, end=2000)
        candidate = cue("a", words(*"上海欢迎"))
        candidate.update(end=2000, inline_bold=make_inline_bold("上海欢迎", [[0, 2]]))
        self.source, self.target = make_project([original]), make_project([candidate])

        def select(_):
            option = next(o for o in self.options if [r["text"] for r in o["rows"]] == ["上海", "欢迎"])
            change = dict(id="g1", choice="edit", alternativeId=option["id"], rows=[
                dict(text="北京", styleText="北京", colors=[[0, 2, "#168A69"]]), dict(text="欢迎"),
            ])
            return dict(action="apply", decisions=[change])

        result, decisions, _ = self.review(select, operation="combo", allow_boundaries=True)
        first, last = get_main_track(result)["segments"]
        self.assertEqual(first["items"], items[:2])
        self.assertEqual(last["items"], items[2:])
        self.assertEqual((first["end"], last["start"], last["end"]), (750, 1000, 2000))
        self.assertEqual(valid_inline_color(first), ((0, 2, "#168A69"),))
        self.assertNotIn("inline_bold", first)
        self.assertEqual(decisions, (("resegment", ""),))

    def test_edit_split_repeated_text_never_borrows_the_other_occurrence(self):
        items = words(*"北京北京")
        self.source = make_project([cue("a", items)])
        self.target = make_project([cue("a", words(*"上海广州"))])

        def select(_):
            option = next(o for o in self.options if [r["text"] for r in o["rows"]] == ["上海", "广州"])
            change = dict(id="g1", choice="edit", alternativeId=option["id"],
                          rows=[dict(text="南京"), dict(text="北京")])
            return dict(action="apply", decisions=[change])

        result, _, _ = self.review(select, operation="combo", allow_boundaries=True)
        first, last = get_main_track(result)["segments"]
        self.assertNotIn("items", first)
        self.assertEqual(last["items"], items[2:])

    def test_edit_split_does_not_restore_words_on_unproven_boundary(self):
        self.source = make_project([cue("a", words(*"北京欢迎"))])
        first = cue("a", words("上", "海"))
        first["end"] += 100  # AI edge is in a gap, not the original word edge.
        last = cue("b", words(*"上海欢迎")[2:])
        self.target = make_project([first, last])
        change = dict(id="g1", choice="edit", rows=[dict(text="北京"), dict(text="欢迎")])
        result, _, _ = self.review(lambda _: dict(action="apply", decisions=[change]), operation="combo")
        self.assertNotIn("items", get_main_track(result)["segments"][0])

    def test_edit_join_uses_joined_row_and_preserves_original_structure_receipt(self):
        self.target = make_project([cue("a", self.items[:1]), cue("x", self.items[1:])])

        def select(_):
            change = self.edit_option("join")
            row, = change["rows"]
            row["colors"] = [[7, 9, "#168A69"]]
            return dict(action="apply", decisions=[change])

        result, decisions, _ = self.review(select)
        row, = get_main_track(result)["segments"]
        self.assertEqual(valid_inline_color(row), ((7, 9, "#168A69"),))
        self.assertEqual(decisions, (("inline_color", ""),))
        self.assertEqual(row["items"], self.items)

    def test_edit_option_rejects_stale_duplicates_and_untrusted_rows(self):
        self.review()
        old = self.edit_option()
        with self.assertRaises(ValueError):
            self.review(lambda _: dict(action="apply", decisions=[old]))

        def invalid(mutate):
            def answer(_):
                decision = self.edit_option()
                mutate(decision)
                return dict(action="apply", decisions=[decision])
            with self.assertRaises(ValueError):
                self.review(answer, max_chars=5)

        invalid(lambda d: d.update(alternativeId=None))
        invalid(lambda d: d.update(alternativeId="fake"))
        invalid(lambda d: d.update(index=0))
        invalid(lambda d: d["rows"].pop())
        for data in (dict(text=""), dict(text="超过五个字了"), dict(text="不\n行"), dict(start=1),
                     dict(index=0), dict(colors=[[0, 5, "#239073"]]), dict(bold=[[0, 6]])):
            with self.subTest(data=data):
                invalid(lambda d: d["rows"][1].update(data))
        with self.assertRaises(ValueError):
            self.review(lambda _: dict(action="apply", decisions=[self.edit_option(), self.edit_option()]))
        for op in ("combo", "proofread", "translate_zh", "ai_cleanup"):
            with self.subTest(op=op), self.assertRaises(ValueError):
                self.review(lambda _: dict(action="apply", decisions=[old]), operation=op)
        with self.assertRaises(ValueError):
            self.review(lambda _: dict(action="apply", decisions=[old]), protected_ids={"a"})

    def test_edit_option_never_uses_other_groups_base(self):
        other = [{**i, "start": i["start"] + 2000, "end": i["end"] + 2000} for i in self.items]
        self.target = self.source = make_project([cue("a", self.items), cue("b", other)])
        with self.assertRaises(ValueError):
            self.review(lambda _: dict(action="apply", decisions=[{**self.edit_option(), "id": "g2"}]))

    def test_split_projection_and_aliases(self):
        source = copy.deepcopy(self.source)

        def select(view):
            option = self.options[0]
            self.assertEqual(option["type"], "split")
            self.assertIn("450 毫秒", option["reason"])
            self.assertEqual(set(option["rows"][0]), {"text", "start", "end", "bold", "colors"})
            self.assertTrue({"break", "pause"} <= set(self.group["kinds"]))
            option["rows"][0].update(start=99999, text="篡改")
            return choose(option["id"])

        result, decisions, _ = self.review(select)
        rows = get_main_track(result)["segments"]
        self.assertEqual(decisions, (("resegment", ""),))
        self.assertEqual([s["text"] for s in rows], ["今天下雨，", "所以回家"])
        self.assertEqual((rows[0]["end"], rows[1]["start"]), (550, 1000))
        self.assertEqual(rows[0]["id"], "a")
        self.assertNotEqual(rows[1]["id"], "a")
        self.assertEqual([i for s in rows for i in s["items"]], self.items)
        self.assertTrue(all(s["vendor"] == {"retain": True} for s in rows))
        self.assertEqual(self.source, source)
        self.assertEqual(self.target, source)

    def test_join_returns_to_original_shift_uses_word_clock(self):
        self.target = make_project([cue("a", self.items[:1]), cue("x", self.items[1:])])
        result, decisions, _ = self.review(lambda _: self.pick("join"))
        self.assertEqual(result, self.source)
        self.assertEqual(decisions, (("", "unchanged"),))
        result, decisions, _ = self.review(lambda _: self.pick("shift"))
        rows = get_main_track(result)["segments"]
        self.assertEqual([s["text"] for s in rows], ["今天下雨，", "所以回家"])
        self.assertEqual(decisions, (("resegment", ""),))
        self.review(max_chars=5)
        self.assertNotIn("join", [o["type"] for o in self.options])
        self.assertTrue(all(len(s["text"]) <= 5 for o in self.options for s in o["rows"]))

    def test_stale_foreign_or_augmented_option_rejected(self):
        self.review()
        stale = self.options[0]["id"]
        with self.assertRaises(ValueError):
            self.review(lambda _: choose(stale))
        for extra in ({"rows": []}, {"start": 1}, {"index": 0}):
            with self.assertRaises(ValueError):
                self.review(lambda _: choose(self.options[0]["id"], **extra))
        other = [{**i, "start": i["start"] + 2000, "end": i["end"] + 2000} for i in self.items]
        self.target = self.source = make_project([cue("a", self.items), cue("b", other)])
        with self.assertRaises(ValueError):
            self.review(lambda _: choose(self.options[0]["id"], group="g2"))

    def test_gates_and_existing_protections(self):
        for op in ("proofread", "translate_en", "custom", "combo"):
            def confirm(view):
                self.assertNotIn("alternatives", self.group)
                return dict(action="apply", decisions=[dict(id="g1", choice="accept")])
            self.review(confirm, operation=op)
        self.review(operation="combo", allow_boundaries=True)
        self.assertTrue(self.options)
        self.review(protected_ids=["a"])
        self.assertNotIn("alternatives", self.group)
        for field in ({"start_frame": 0, "end_frame": 40}, {"inline_colors": {"extension": 1}}):
            self.source = self.target = make_project([{**cue("a", self.items), **field}])
            self.review()
            self.assertFalse(self.options)
        for data in ({"vendor": {"segment_id": "a"}},
                     {"gap_remove": {"schema": "moy.asr.gap_remove.v1", "gaps": [
                         {"start": 5, "end": 30, "cleanup_scope": {"segment_id": "a"}}]}}):
            self.source = self.target = make_project([cue("a", self.items)], project_fields=data)
            self.review()
            self.assertFalse(self.options)

    def test_split_projects_new_bold_existing_color_and_derived_frames(self):
        source = cue("a", copy.deepcopy(self.items))
        for part in [source, *source["items"]]:
            part.update(start_frame=part["start"] // 50, end_frame=part["end"] // 50)
        source["inline_color"] = make_inline_color(source["text"], [[4, 7, "#168a69"]])
        self.source = make_project([source], project_fields={"timebase": {"unit": "milliseconds", "fps": 20}})
        self.target = copy.deepcopy(self.source)
        target = get_main_track(self.target)["segments"][0]
        target["inline_bold"] = make_inline_bold(target["text"], [[2, 8]])
        result, decisions, _ = self.review(lambda _: self.pick("split"), operation="combo", allow_boundaries=True)
        first, last = get_main_track(result)["segments"]
        self.assertEqual((first["start_frame"], first["end_frame"]), (0, 11))
        self.assertEqual((last["start_frame"], last["end_frame"]), (20, 35))
        self.assertEqual(first["items"] + last["items"], source["items"])
        self.assertEqual(valid_inline_bold(first), ((2, 5),))
        self.assertEqual(valid_inline_bold(last), ((0, 3),))
        self.assertEqual(valid_inline_color(first), ((4, 5, "#168A69"),))
        self.assertEqual(valid_inline_color(last), ((0, 2, "#168A69"),))
        self.assertEqual(decisions, (("resegment", ""),))
        for project in (self.source, self.target):
            get_main_track(project)["segments"][0]["end_frame"] += 1
        self.review()
        self.assertFalse(self.options)

    def test_join_uses_position_for_repeated_styled_words(self):
        items = words("重复", "重复")
        self.source = make_project([cue("a", items)])
        left, right = cue("a", items[:1]), cue("x", items[1:])
        right["inline_bold"] = make_inline_bold("重复", [[0, 2]])
        right["inline_color"] = make_inline_color("重复", [[1, 2, "#aabbcc"]])
        self.target = make_project([left, right])
        result, decisions, _ = self.review(lambda _: self.pick("join"), operation="combo", allow_boundaries=True)
        row, = get_main_track(result)["segments"]
        self.assertEqual(valid_inline_bold(row), ((2, 4),))
        self.assertEqual(valid_inline_color(row), ((3, 4, "#AABBCC"),))
        self.assertEqual(decisions, (("inline_bold", ""),))

    def test_no_guessing_or_cutting_glued_tokens(self):
        for tokens in (("Or", "ca"), ("don", "'t"), ("1", ".", "25", "kg"), ("３", "公斤"), ("a", "\u0301b"),
                       ("9", "%"), ("￥", "10"), ("１２", "帧"), ("3", "毫", "秒"),
                       ("2026年", "12月", "25日"), ("12时", "30分"), ("v1.", "2.3"),
                       ("10", "–", "20", "kg"), ("3", "km/h"), ("one ", "hour")):
            with self.subTest(tokens=tokens):
                self.source = self.target = make_project([cue("a", words(*tokens))])
                self.review()
                self.assertFalse(self.options)
        self.source = self.target = make_project([dict(id="a", text="没有词码", start=0, end=500)])
        self.review()
        self.assertFalse(self.options)

    def test_split_does_not_borrow_ids_or_revert_verified_combo_text(self):
        other = dict(id="a-part-2", start=2000, end=3000, text="其他")
        for project in (self.source, self.target):
            get_main_track(project)["segments"].append(copy.deepcopy(other))
        target = get_main_track(self.target)["segments"][0]
        target["items"][0]["text"] = "明天"
        target["text"] = "明天下雨，所以回家"
        result, receipts, _ = self.review(lambda _: self.pick("split"), operation="combo", allow_boundaries=True)
        first, second, last = get_main_track(result)["segments"]
        self.assertEqual(first["text"], "明天下雨，")
        self.assertEqual(first["items"][0]["text"], "明天")
        self.assertNotEqual(second["id"], other["id"])
        self.assertEqual(last, other)
        self.assertEqual(receipts, (("resegment", ""), ("", "unchanged")))

    def test_limited_proposals_and_no_op_markers(self):
        self.source = self.target = make_project([cue("a", words(*(["你好"] * 20)))])
        result, _, _ = self.review(lambda _: {"action": "markers"})
        self.assertEqual(len(self.options), 8)
        self.assertNotIn("markers", result)
        self.source = self.target = make_project([cue("a", words(*(["你好"] * 256)))])
        self.review()
        self.assertFalse(self.options)
