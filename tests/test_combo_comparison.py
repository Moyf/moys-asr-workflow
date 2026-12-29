import copy
import json
import unittest

from maw.inline_bold import make_inline_bold
from maw.inline_color import make_inline_color
from maw.output_naming import operation_suffix
from maw.postprocess_comparison import comparison_data, render_comparison
from maw.project_tracks import make_project
from maw.review_workbench import review_candidate


def cue(id_, start, end, text, ranges=()):
    result = {"id": id_, "start": start, "end": end, "text": text}
    if ranges:
        result["inline_bold"] = make_inline_bold(text, ranges)
    return result


class ComboComparisonTests(unittest.TestCase):
    def test_style_only_repeated_word_emoji_and_existing_style(self):
        text = "🪄点收藏，再点收藏才保存"
        source = [cue("a", 0, 1000, text), cue("b", 1100, 2000, "已有粗体", [(2, 4)])]
        output = copy.deepcopy(source)
        output[0]["inline_bold"] = make_inline_bold(text, [(7, 9)])
        data = comparison_data(make_project(source), make_project(output), "combo")
        first, second = data["rows"]
        self.assertTrue(first["styleChanged"])
        self.assertTrue(data["boldChanged"])
        self.assertEqual(first["decision"], "changed")
        self.assertEqual([r["text"] for r in first["afterRuns"] if r["bold"]], ["收藏"])
        self.assertFalse(second["styleChanged"])
        self.assertEqual(second["decision"], "keep")
        self.assertFalse(comparison_data(make_project(source), make_project(source), "combo")["boldChanged"])
        self.assertEqual([r["text"] for r in data["afterRuns"] if r["bold"]], ["收藏", "粗体"])

    def test_splits_merges_stale_and_html_escaping(self):
        source = [cue("a", 0, 1000, "🪄<词&词>"), cue("b", 1000, 2000, "第二句")]
        output = [cue("a", 0, 500, "🪄<词", [(2, 3)]), cue("a2", 500, 1000, "&词>", [(1, 2)]),
                  cue("b", 1000, 2000, "第二句", [(0, 2)])]
        output[2]["text"] += "改"  # fingerprint no longer matches
        data = comparison_data(make_project(source), make_project(output), "combo")
        self.assertEqual(data["rows"][0]["after"], "🪄<词\n&词>")
        self.assertEqual([r["text"] for r in data["rows"][0]["afterRuns"] if r["bold"]], ["词", "词"])
        self.assertFalse(any(r["bold"] for r in data["rows"][1]["afterRuns"]))
        html = render_comparison(data)
        self.assertIn(r"\u003c", html)
        self.assertIn(r"\u0026", html)
        self.assertNotIn("🪄<词", html)
        merged = [cue("m", 0, 2000, "🪄<词&词>第二句", [(4, 5)])]
        data = comparison_data(make_project(source), make_project(merged), "combo")
        self.assertEqual([r["text"] for r in data["rows"][0]["afterRuns"] if r["bold"]], ["词"])
        self.assertEqual(data["rows"][1]["after"], merged[0]["text"])

    def test_reviewed_colors_cross_existing_bold_and_reopen_offline(self):
        text = "🐳词和词"
        row = cue("a", 0, 1000, text, [(2, 4)])
        row["inline_color"] = make_inline_color(text, [(1, 2, "#123456")])
        source = make_project([row])
        answer = {"action": "apply", "decisions": [{"id": "g1", "choice": "edit", "rows": [
            {"text": text, "colors": [[1, 3, "#168a69"]]},
        ]}]}
        reviewed, _, _ = review_candidate(source, source, operation="proofread", review=lambda view: answer)
        html = render_comparison(comparison_data(source, reviewed, "proofread"))
        payload = html.split('<script id="comparison-data" type="application/json">', 1)[1].split('</script>', 1)[0]
        data = json.loads(payload)
        result = data["rows"][0]
        self.assertEqual(result["decision"], "changed")
        self.assertTrue(result["styleChanged"])
        self.assertTrue(data["colorChanged"])
        self.assertFalse(data["boldChanged"])
        self.assertEqual(result["beforeRuns"][1]["color"], "#123456")
        self.assertEqual(result["afterRuns"][2], {"text": "和", "bold": True, "color": "#168A69"})
        self.assertEqual(data["afterRuns"], result["afterRuns"])
        self.assertEqual(data["before"], data["after"])

    def test_equivalent_colors_overlap_and_removal(self):
        a = cue("a", 0, 1000, "甲乙")
        a["inline_color"] = make_inline_color("甲乙", [(0, 2, "#AB1234")])
        before = [a, cue("b", 1000, 1400, "乙丙")]
        after = copy.deepcopy(before)
        after[0]["inline_color"]["ranges"] = [[1, 2, "#ab1234"], [0, 1, "#AB1234"]]
        unchanged = comparison_data(make_project(before), make_project(after), "custom")
        self.assertFalse(unchanged["colorChanged"])
        self.assertEqual([row["decision"] for row in unchanged["rows"]], ["keep", "keep"])
        del after[0]["inline_color"]
        changed = comparison_data(make_project(before), make_project(after), "combo")
        self.assertTrue(changed["colorChanged"])
        self.assertEqual([row["styleChanged"] for row in changed["rows"]], [True, False])

    def test_split_and_merge_use_each_cues_own_color_offsets(self):
        whole = cue("a", 0, 1000, "🐳词和词")
        whole["inline_color"] = make_inline_color(whole["text"], [(3, 4, "#ABCDEF")])
        first, second = cue("b", 0, 500, "🐳词"), cue("c", 500, 1000, "和词", [(0, 2)])
        first["inline_color"] = make_inline_color(first["text"], [(1, 2, "#123456")])
        second["inline_color"] = make_inline_color(second["text"], [(1, 2, "#654321")])
        split = comparison_data(make_project([whole]), make_project([first, second]), "resegment")
        self.assertEqual(split["after"], "🐳词\n和词")
        self.assertEqual([run.get("color") for run in split["rows"][0]["afterRuns"] if run["text"] == "词"],
                         ["#123456", "#654321"])
        self.assertTrue(split["afterRuns"][-1]["bold"])
        merged = comparison_data(make_project([first, second]), make_project([whole]), "combo")
        self.assertEqual(merged["beforeRuns"], split["afterRuns"])
        self.assertEqual(merged["afterRuns"], split["beforeRuns"])

    def test_invalid_metadata_cannot_create_style_or_markup(self):
        text = "e\u0301</script><img onerror=alert(1)>"
        row = cue("a", 0, 1000, text)
        valid = make_inline_color(text, [(0, 2, "#ABCDEF")])
        for bad in ({"schema": "future"}, {"text_crc32": "stale"}, {"ranges": [[0, 1, "#abcdef"]]},
                    {"ranges": [[0, 2, "#000000;background:url(bad)"]]}, {"ranges": [[0, 3, "#123456"], [1, 4, "#abcdef"]]}):
            invalid = {**row, "inline_color": {**valid, **bad}, "inline_bold": {"schema": "unknown"}}
            for left, right in ((invalid, row), (row, invalid)):
                data = comparison_data(make_project([left]), make_project([right]), "combo")
                self.assertFalse(data["colorChanged"] or data["boldChanged"] or data["rows"][0]["styleChanged"])
                self.assertEqual(data["beforeRuns"], [{"text": text, "bold": False}])
                html = render_comparison(data)
                self.assertNotIn("</script><img", html)
                self.assertNotIn("url(bad)", html)

    def test_reviewable_operations_and_localized_names(self):
        source = make_project([cue("a", 0, 1000, "文字")])
        output = make_project([cue("a", 0, 1000, "文字", [(0, 1)])])
        for operation in ("proofread", "custom", "resegment", "translate_en"):
            row = comparison_data(source, output, operation)["rows"][0]
            self.assertTrue(row["styleChanged"])
            self.assertEqual(row["decision"], "changed")
        self.assertNotIn("styleChanged", comparison_data(source, source, "proofread")["rows"][0])
        self.assertEqual(operation_suffix("combo", "zh"), ".AI 组合处理")
        self.assertEqual(operation_suffix("combo", "en"), ".ai-combined-processing")
        self.assertEqual(operation_suffix("combo-comparison", "zh"), ".AI 组合处理对比")
        self.assertEqual(operation_suffix("combo-comparison", "en"), ".ai-combined-processing-comparison")

    def test_four_source_cues_split_into_five_with_three_changes(self):
        source = [cue("a", 0, 1000, "欧卡字幕"), cue("b", 1000, 2000, "一次完成校对"),
                  cue("c", 2000, 3000, "保存工作流"), cue("d", 3000, 4000, "下次再用")]
        output = [cue("a", 0, 1000, "Orca字幕", [(0, 4)]), cue("b", 1000, 1500, "一次", [(0, 2)]),
                  cue("b2", 1500, 2000, "完成校对"), cue("c", 2000, 3000, "保存工作流", [(2, 5)]),
                  cue("d", 3000, 4000, "下次再用")]
        data = comparison_data(make_project(source), make_project(output), "combo")
        self.assertEqual(len(data["rows"]), 4)
        self.assertEqual(sum(r["before"] != r["after"] or r["styleChanged"] for r in data["rows"]), 3)
        self.assertEqual([r["text"] for r in data["afterRuns"] if r["bold"]], ["Orca", "一次", "工作流"])


if __name__ == "__main__":
    unittest.main()
