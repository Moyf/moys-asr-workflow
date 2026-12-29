import copy
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from maw.inline_bold import checked_ranges, make_inline_bold, text_crc32, valid_inline_bold
from maw.postprocess import LlmPostprocessRequest, OutputMode
from maw.postprocess_combo import Atom, Options, parse_response, run_file
from maw.postprocess_io import read_project, render_srt
from maw.postprocess_llm import LlmSettings
from maw.project_ass_export import render_project_ass
from maw.project_tracks import get_main_track, make_project


class InlineBoldTests(unittest.TestCase):
    def test_color_group_event_restores_its_actual_bold(self):
        text = "前重点后"
        row = {"id": "main", "text": text, "start": 30, "end": 940, "color_group_id": "red-group",
               "inline_bold": make_inline_bold(text, [(1, 3)])}
        for color_style in ("stroke", "text"):
            project = make_project([row], project_fields={
                "subtitle_groups": {"next_id": 3, "color": [{"id": "red-group", "value": {"name": "red", "value": "#eb4d4b"}}], "sticker": []},
                "preview": {"subtitle": {"x": 0.1, "y": 0.76, "width": 0.8, "height": 0.16, "ass_color_style": color_style}},
            })
            output = render_project_ass(project, title="fixture", play_resolution=(1920, 1080))
            event = next(line for line in output.splitlines() if line.startswith("Dialogue:"))
            name = event.split(",")[3]
            style = next(line for line in output.splitlines() if line.startswith(f"Style: {name},"))
            bold = style.split(",")[7] != "0"
            self.assertEqual(bold, color_style == "stroke")
            self.assertEqual(r"\b0" in event, not bold)

    def test_repeated_keyword_emoji_and_stale_text(self):
        text = "🪄点收藏，再点收藏才保存"
        row = {"id": "a", "start": 0, "end": 1000, "text": text, "inline_bold": make_inline_bold(text, [(7, 9)])}
        project = {"segments": [row]}
        ass = render_project_ass(project, title="fixture", play_resolution=(1920, 1080))
        self.assertIn(r"🪄点收藏，再点{\b1}收藏{\b0}才保存", ass)
        self.assertEqual(valid_inline_bold(row), ((7, 9),))
        self.assertEqual(text_crc32(text), "72ee4385")
        self.assertIn(text, render_srt(project))
        self.assertNotIn("**", render_srt(project))
        changed = {**row, "text": text + "。"}
        self.assertEqual(valid_inline_bold(changed), ())
        self.assertNotIn(r"{\b1}", render_project_ass({"segments": [changed]}, title="fixture", play_resolution=(1920, 1080)))

    def test_base_bold_is_not_reset_and_corrupt_ranges_are_ignored(self):
        text = "文本样例"
        row = {"id": "a", "start": 0, "end": 1000, "text": text, "inline_bold": make_inline_bold(text, [(1, 3)]),
               "assStyle": {"id": "cue", "fontName": "Arial", "bold": True, "italic": True, "primaryColor": "#123456"}}
        content = render_project_ass({"segments": [row]}, title="fixture", play_resolution=(1920, 1080))
        self.assertNotIn(r"{\b0}", content)
        self.assertNotIn(r"{\b1}", content)
        for ranges in ([[0, 3], [2, 4]], [[0, 99]], [[0, True]], [[0, 1], [0, 1]]):
            bad = copy.deepcopy(row)
            bad["inline_bold"]["ranges"] = ranges
            self.assertEqual(valid_inline_bold(bad), ())

    def test_grapheme_boundaries_and_adjacent_ranges(self):
        for word in ("👩‍💻", "❤️", "e\u0301", "👩🏽", "🇨🇳"):
            with self.subTest(word=word):
                text = word + "OK"
                for cut in range(1, len(word)):
                    self.assertIsNone(checked_ranges(text, [(0, cut)]))
                    atom = Atom("a", text)
                    with self.assertRaises(ValueError):
                        parse_response([atom], ["a"], ["a"], Options(bold=True), {"bold": [{"id": "a", "start": 0, "end": cut, "text": text[:cut]}]})
                self.assertEqual(checked_ranges(text, [(0, len(word))]), ((0, len(word)),))
                self.assertEqual(checked_ranges(text, [(0, 1), (1, len(word))]), ((0, len(word)),))

    def test_fingerprint_is_not_trusted_as_ass_markup(self):
        text = r"a{\b1}b"
        row = {"id": "a", "start": 0, "end": 500, "text": text, "inline_bold": make_inline_bold(text, [(1, 6)])}
        ass = render_project_ass({"segments": [row]}, title="fixture", play_resolution=(1920, 1080))
        self.assertIn(r"\{\\b1\}", ass)
        self.assertNotIn("text_crc32", ass)

    def test_speaker_prefix_is_not_bolded(self):
        text = "你好"
        project = make_project([{"id": "a", "start": 0, "end": 1000, "text": text, "speaker": "p1", "inline_bold": make_inline_bold(text, [(1, 2)])}], project_fields={
            "speakers": [{"id": "p1", "name": "Alice", "color": "#123456"}], "annotation_mode": "speaker",
            "preview": {"subtitle": {"x": 0, "y": 0, "width": 1, "height": 1, "speaker_labels": {"export_enabled": True, "separator": ": "}}},
        })
        content = render_project_ass(project, title="fixture", play_resolution=(1920, 1080))
        self.assertIn(r"Alice: 你{\b1}好{\b0}", content)

    def test_srt_to_project_to_ass_round_trip(self):
        text = "🪄点收藏，再点收藏才保存"
        with tempfile.TemporaryDirectory() as folder:
            source = Path(folder) / "source.srt"
            source.write_text(f"1\n00:00:00,100 --> 00:00:02,000\n{text}\n", encoding="utf-8")
            before = source.read_bytes()
            def fake(settings, prompt, payload, **kwargs):
                atom = payload[0]["atoms"][0]
                answer = {"bold": [{"id": atom["id"], "start": 7, "end": 9, "text": "收藏"}]}
                return {"choices": [{"message": {"content": json.dumps(answer, ensure_ascii=False)}}]}
            request = LlmPostprocessRequest(None, source, OutputMode.BOTH, "combo", "")
            with patch("maw.postprocess_combo._request_completion", side_effect=fake) as call:
                result = run_file(request, Options(bold=True), LlmSettings("custom", "", "http://127.0.0.1:1", "fake"))
            project = read_project(result.project_path)
            self.assertEqual(call.call_count, 1)
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(valid_inline_bold(get_main_track(project)["segments"][0]), ((7, 9),))
            self.assertIn(text, result.srt_path.read_text(encoding="utf-8-sig"))
            ass = render_project_ass(project, title="fixture", play_resolution=(1920, 1080))
            self.assertIn(r"🪄点收藏，再点{\b1}收藏{\b0}才保存", ass)


if __name__ == "__main__":
    unittest.main()
