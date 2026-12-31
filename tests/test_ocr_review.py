from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from maw.ocr_review import OcrCheckRequest, OcrReviewApi, ReviewSource, run_ocr_check


class Frame:
    width = 960
    height = 540

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return None

    def load(self):
        pass

    def crop(self, _box):
        return self

    def convert(self, _mode):
        return self


class OcrReviewTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)

    def review(self, path, source):
        request = OcrCheckRequest(path, self.root)
        rows = [{"index": index, "frames": [{"evidence": False}]} for index in range(len(source.cues))]
        return OcrReviewApi(source, {"rows": rows, "total": len(rows), "video": "demo.mp4",
                                     "digest": source.digest}, request, "en")

    def test_mosp_warns_before_writing_and_confirmation_is_bound_to_edits(self):
        path = self.root / "demo.mosp"
        project = {
            "segments": [{"id": "one", "start": 0, "end": 400, "text": "Go go now",
                          "items": [{"start": 0, "end": 100, "text": "Go "},
                                    {"start": 110, "end": 200, "text": "go "},
                                    {"start": 210, "end": 400, "text": "now"}]},
                         {"start": 500, "end": 650, "text": "Keep", "disabled": True}],
            "gap_remove": {"provenance": {"sources": {"ai_cleanup": [
                {"start": 0, "end": 100,
                 "cleanup_scope": {"segment_id": "one", "item_start": 0, "item_end": 1, "text": "Go "}}
            ]}}},
            "extra": {"opaque": [True, "keep"]},
        }
        before = json.dumps(project).encode()
        path.write_bytes(before)
        api = self.review(path, ReviewSource(path))
        self.assertTrue(api.export_review({"edits": [[0, "Go now"]]})["ok"])
        payload = {"edits": [[0, "Completely replaced"]]}
        result = api.export_review(payload)
        self.assertEqual(result["conflicts"], [0])
        self.assertEqual(len(list(self.root.glob("*.mosp"))), 2)
        self.assertEqual(api.export_review({"edits": [[0, "Another replacement"]],
                                           "confirmation": result["confirmation"]})["conflicts"], [0])
        result = api.export_review({**payload, "confirmation": result["confirmation"]})
        output = Path(result["path"])
        self.assertEqual(output.name, "demo.ocr-check-2.mosp")
        edited = json.loads(output.read_bytes())
        self.assertEqual(edited["segments"][0], {"id": "one", "start": 0, "end": 400,
                                                "text": "Completely replaced"})
        self.assertEqual(edited["segments"][1], project["segments"][1])
        self.assertEqual(edited["gap_remove"], project["gap_remove"])
        self.assertEqual(edited["extra"], project["extra"])
        self.assertEqual(path.read_bytes(), before)
        path.write_bytes(before + b"\n")
        self.assertFalse(api.export_review({"edits": [[0, "Go now"]]})["ok"])

    def test_mosp_keeps_only_unique_whole_item_matches(self):
        path = self.root / "demo.mosp"
        items = [
            {"start": 0, "end": 80, "text": "go "},
            {"start": 90, "end": 150, "text": "go "},
            {"start": 200, "end": 270, "text": "back ", "extra": "keep"},
            {"start": 300, "end": 400, "text": "now"},
        ]
        cue = {"start": 0, "end": 400, "text": "go go back now", "items": items}
        path.write_text(json.dumps({"segments": [cue]}), encoding="utf-8")
        api = self.review(path, ReviewSource(path))
        for text, expected in [
            ("go back now", None),     # Either of the two timed "go " items could remain.
            ("go go go back now", None),  # Inserted words have no source timing.
            ("go go back no", None),  # Deleting part of an item cannot keep the old item intact.
            ("go go back later", None),
            ("go go now", [items[0], items[1], items[3]]),
            ("back now", items[2:]),
        ]:
            with self.subTest(text=text):
                result = api.export_review({"edits": [[0, text]]})
                self.assertTrue(result["ok"], result)
                exported = json.loads(Path(result["path"]).read_bytes())["segments"][0]
                self.assertEqual((exported["start"], exported["end"], exported["text"]), (0, 400, text))
                if expected is None:
                    self.assertNotIn("items", exported)
                else:
                    self.assertEqual(exported["items"], expected)

    def test_mosp_drops_timing_if_item_boundaries_allow_two_mappings(self):
        path = self.root / "demo.mosp"
        items = [{"start": i * 100, "end": (i + 1) * 100, "text": word}
                 for i, word in enumerate(("ab", "a", "b"))]
        path.write_text(json.dumps({"segments": [{"start": 0, "end": 300, "text": "abab", "items": items}]}),
                        encoding="utf-8")
        api = self.review(path, ReviewSource(path))
        result = api.export_review({"edits": [[0, "ab"]]})
        exported = json.loads(Path(result["path"]).read_bytes())["segments"][0]
        self.assertNotIn("items", exported)

    def test_srt_copies_headers_newlines_and_unedited_cues_verbatim(self):
        path = self.root / "demo.srt"
        original = (b"\xef\xbb\xbf4\r\n00:00:01,100 --> 00:00:02,200 X1:1\r\nOld\r\nline\r\n\r\n"
                    b"12\r\n00:00:01,500 --> 00:00:02,300\r\nOther\r\n")
        path.write_bytes(original)
        api = self.review(path, ReviewSource(path))
        self.assertFalse(api.export_review({"edits": [[0, "bad\n\ncue"]]})["ok"])
        for text in ("Old\nline", "Old\r\nline"):
            with self.subTest(text=text):
                self.assertEqual(api.export_review({"edits": [[0, text]]}),
                                 {"ok": False, "error": "No changes to export."})
                self.assertEqual(list(self.root.glob("*.srt")), [path])
        result = api.export_review({"edits": [[0, "New\nline"]]})
        self.assertEqual(Path(result["path"]).read_bytes(), original.replace(b"Old", b"New"))
        self.assertEqual(path.read_bytes(), original)

    def test_short_cue_offset_and_per_frame_statuses(self):
        path = self.root / "demo.srt"
        path.write_bytes(b"1\r\n00:00:00,100 --> 00:00:00,200\r\nOld\r\n\r\n"
                         b"2\r\n00:00:00,300 --> 00:00:00,400\r\nNext\r\nline\r\n")
        video = self.root / "demo.mp4"
        video.touch()
        frames = []
        rows = []

        def extract(_ffmpeg, _video, timestamp, target):
            frames.append(timestamp)
            if timestamp == .225:
                return False
            target.write_bytes(b"evidence")
            return True

        matching = [("Next", 1), ("line", 1)]
        candidates = iter([None, [], matching, [("Word", 1), ("Line", 1)], matching])

        def recognize(_image):
            value = next(candidates)
            if value is None:
                raise RuntimeError("recognition failed")
            return value

        request = OcrCheckRequest(path, self.root, video, offset_ms=50)
        summary = run_ocr_check(request, ffmpeg_path=Path("ffmpeg"), model_type="tiny", on_segment=rows.append,
                                recognizer=recognize, extract=extract, load=lambda _: Frame())
        self.assertEqual(frames, [.175, .2, .225, .375, .4, .425])
        self.assertEqual([frame["status"] for frame in rows[0]["frames"]],
                         ["ocr_failed", "no_text", "frame_failed"])
        self.assertEqual([frame["status"] for frame in rows[1]["frames"]], ["match", "diff", "match"])
        self.assertEqual(rows[1]["frames"][1]["text"], "Word\nLine")
        self.assertEqual((rows[0]["start"], rows[0]["end"]), (100, 200))
        api = OcrReviewApi(ReviewSource(path), {**summary, "rows": rows}, request, "zh")
        row = api.review_data()["rows"][1]
        self.assertEqual(row["text"], "Next\nline")
        self.assertEqual(row["text"], row["frames"][0]["text"])
        self.assertTrue(api.evidence(0, 0).startswith("data:image/jpeg;base64,"))
        self.assertEqual(api.evidence(0, 2), "")

    def test_video_replaced_during_extraction_aborts_scan(self):
        path = self.root / "demo.srt"
        path.write_text("1\n00:00:00,100 --> 00:00:00,200\nOld\n\n"
                        "2\n00:00:00,300 --> 00:00:00,400\nNext\n", encoding="utf-8")
        video = self.root / "demo.mp4"
        video.write_bytes(b"A")
        frames = []
        rows = []

        def extract(_ffmpeg, reference, timestamp, target):
            frames.append(timestamp)
            target.write_bytes(reference.read_bytes())
            reference.write_bytes(b"B B")
            return True

        with self.assertRaisesRegex(ValueError, "Reference video changed"):
            run_ocr_check(OcrCheckRequest(path, self.root, video), ffmpeg_path=Path("ffmpeg"),
                          model_type="tiny", on_segment=rows.append, recognizer=lambda _: [],
                          extract=extract, load=lambda _: Frame())
        self.assertEqual(len(frames), 1)
        self.assertEqual(rows, [])

    def test_video_content_check_rejects_change_even_with_stable_metadata(self):
        path = self.root / "demo.srt"
        path.write_text("1\n00:00:00,100 --> 00:00:00,200\nOld\n", encoding="utf-8")
        video = self.root / "demo.mp4"
        video.write_bytes(b"A")
        rows = []

        def recognize(_image):
            video.write_bytes(b"B")
            return [("New", 1)]

        # Simulate a filesystem whose metadata did not detect a same-size edit.
        # The second digest must still reject the scan before a summary exists.
        with mock.patch("maw.ocr_review._video_identity", return_value=(0, 0, 1, 0, 0)):
            with self.assertRaisesRegex(ValueError, "Reference video changed"):
                run_ocr_check(OcrCheckRequest(path, self.root, video, points=1), ffmpeg_path=Path("ffmpeg"),
                              model_type="tiny", on_segment=rows.append, recognizer=recognize,
                              extract=lambda *_: True, load=lambda _: Frame())

    def test_explicit_reference_video_is_independent_and_hashed_twice(self):
        path = self.root / "demo.mosp"
        source_video = self.root / "source.mp4"
        reference_video = self.root / "reference.mp4"
        source_video.write_bytes(b"original")
        reference_video.write_bytes(b"reference")
        path.write_text(json.dumps({"media": str(source_video),
                                    "segments": [{"start": 100, "end": 200, "text": "Old"}]}), encoding="utf-8")
        rows = []
        frames = []

        def extract(_ffmpeg, reference, timestamp, target):
            self.assertEqual(reference, reference_video)
            frames.append(timestamp)
            target.write_bytes(b"evidence")
            return True

        request = OcrCheckRequest(path, self.root, reference_video, points=5)
        with mock.patch("maw.ocr_review.hashlib.file_digest", wraps=hashlib.file_digest) as digest:
            summary = run_ocr_check(request, ffmpeg_path=Path("ffmpeg"), model_type="tiny", on_segment=rows.append,
                                    recognizer=lambda _: [("New", 1)], extract=extract, load=lambda _: Frame())
            self.assertEqual(digest.call_count, 2)
        self.assertEqual(len(frames), 5)
        api = OcrReviewApi(ReviewSource(path), {**summary, "rows": rows}, request, "en")
        self.assertEqual(api.review_data()["video"], reference_video.name)
        self.assertEqual(api.review_data()["rows"][0]["frames"][0]["status"], "diff")
