import unittest

from maw.inline_bold import make_inline_bold
from maw.inline_color import checked_color_ranges, make_inline_color, valid_inline_color
from maw.postprocess_io import render_srt
from maw.project_ass_export import render_project_ass
from maw.project_tracks import make_project


def cue(text, start, end):
    return {"id": "a", "start": 0, "end": 1000, "text": text,
            "inline_color": make_inline_color(text, [(start, end, "#168a69")])}


def export(project, mode="main"):
    return render_project_ass(project, title="fixture", play_resolution=(1920, 1080), mode=mode)


class InlineColorTests(unittest.TestCase):
    def test_canonical_ranges(self):
        ranges = [[2, 4, "#168a69"], [0, 2, "#168A69"], [2, 4, "#168A69"], [4, 5, "#abcdef"]]
        data = make_inline_color("abcde", ranges)
        self.assertEqual(data["ranges"], [[0, 4, "#168A69"], [4, 5, "#ABCDEF"]])
        for bad in (None, [None], [[0, 1]], [[0, True, "#123456"]], [[0, 6, "#123456"]],
                    [[1, 2, "#123456"], [0, 2, "#123456"]], [[0, 1, "#12345678"]], [[0, 1, "#123456}"]]):
            self.assertIsNone(checked_color_ranges("abcde", bad))
            self.assertEqual(valid_inline_color({"text": "abcde", "inline_color": {**data, "ranges": bad}}), ())

    def test_graphemes(self):
        for word in ("e\u0301", "👩‍💻", "🇨🇳", "❤️", "👩🏽", "\r\n"):
            for cut in range(1, len(word)):
                spans = [[0, cut, "#123456"], [cut, len(word), "#654321"]]
                self.assertIsNone(checked_color_ranges(word, spans))
                spans[1][2] = "#123456"
                self.assertEqual(checked_color_ranges(word, spans), ((0, len(word), "#123456"),))

    def test_repeated_word_stale_text_and_srt(self):
        text = "🪄点收藏，再点收藏才保存"
        row = cue(text, 7, 9)
        self.assertEqual(row["inline_color"]["text_crc32"], "72ee4385")
        project = make_project([row])
        self.assertIn(r"🪄点收藏，再点{\1c&H698A16&}收藏{\1c&HFFFFFF&}才保存", export(project))
        self.assertIn(text, render_srt(project))
        self.assertNotIn(r"\1c", render_srt(project))
        row["text"] = "改" + text[1:]
        self.assertNotIn("698A16", export(make_project([row])))

    def test_overlapping_bold_newline_and_cue_style(self):
        row = cue("甲乙\n丙丁", 1, 4)
        row["inline_bold"] = make_inline_bold(row["text"], [(0, 3)])
        row["assStyle"] = {"id": "cue", "bold": False, "primaryColor": "#123456", "outlineColor": "#ABCDEF"}
        ass = export({"segments": [row]})
        self.assertIn(r"{\b1}甲{\1c&H698A16&}乙\N{\b0}丙{\1c&H563412&}丁", ass)
        self.assertIn("&H00EFCDAB", ass)

    def test_actual_event_color_and_speaker_prefix(self):
        row = {**cue("甲乙丙", 1, 2), "speaker": "p1"}
        for mode, restored in (("text", "563412"), ("stroke", "FFFFFF"), ("speaker", "FFFFFF")):
            project = make_project([row], project_fields={
                "speakers": [{"id": "p1", "name": "Alice", "color": "#123456"}], "annotation_mode": "speaker",
                "preview": {"subtitle": {"x": 0, "y": 0, "width": 1, "height": 1, "ass_color_style": mode,
                                         "speaker_labels": {"export_enabled": True, "separator": ": "}}},
            })
            event = export(project).splitlines()[-1]
            self.assertLess(event.index("Alice: "), event.index("甲"))
            self.assertIn(r"甲{\1c&H698A16&}乙{\1c&H" + restored + "&}丙", event)

    def test_tracks_do_not_share_local_color(self):
        project = make_project([cue("甲乙丙", 1, 2)])
        project["bilingual"]["active_track_id"] = "sub"
        project["tracks"].append({"id": "sub", "role": "secondary", "name": "副字幕", "enabled": True,
                                  "segments": [{"id": "b", "start": 0, "end": 1000, "text": "甲乙丙"}]})
        events = [line for line in export(project, "all").splitlines() if line.startswith("Dialogue:")]
        self.assertEqual(len(events), 2)
        self.assertIn("698A16", events[0])
        self.assertNotIn("698A16", events[1])
