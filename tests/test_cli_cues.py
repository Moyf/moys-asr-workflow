from __future__ import annotations

import codecs
import copy
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

from maw.media import resolve_project_media
from maw.project_tracks import make_project, validate_tracks_project


ROOT = Path(__file__).resolve().parents[1]


class CueCliTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.source = self.folder / "source" / "输入.mosp"
        self.source.parent.mkdir()
        self.media = self.source.parent / "fixture" / "样本.wav"
        self.media.parent.mkdir()
        with wave.open(str(self.media), "wb") as audio:
            audio.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
            audio.writeframes(b"\x10\x00" * 8000)
        self.out = self.folder / "result" / "校对.mosp"
        self.out.parent.mkdir()
        self.project = make_project(
            [
                {"id": "prev", "start": 0, "end": 100, "text": "Previous"},
                {"id": "main-2", "start": 100, "end": 300, "text": "墨子",
                 "items": [{"text": "墨", "start": 105, "end": 180}, {"text": "子", "start": 205, "end": 280,
                           "vendor": {"value": 7}}], "vendor": {"nested": [True, 1, None]}},
                {"id": "next", "start": 300, "end": 400, "text": "END" * 350},
            ],
            project_fields={"media": "fixture/样本.wav", "vendor": {"kept": ["原样", False, 1.25]}},
        )
        self.project["tracks"].append({"id": "english", "name": "English", "role": "secondary", "enabled": False,
                                       "segments": [{"id": "en-2", "start": 120, "end": 290, "text": "Ink"}]})
        self.project["bilingual"]["active_track_id"] = "english"
        self.project["bindings"] = [
            {"id": "link-2", "source": {"track_id": "main", "segment_id": "main-2"},
             "target": {"track_id": "english", "segment_id": "en-2"}, "start_offset_ms": 20, "end_offset_ms": -10},
        ]
        self.original = self.write_source(self.project)

    def write_source(self, project: dict) -> bytes:
        data = codecs.BOM_UTF8 + (json.dumps(project, ensure_ascii=False, separators=(",", ":")) + "\r\n").encode()
        self.source.write_bytes(data)
        return data

    def cli(self, *args: str | Path) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(ROOT / "maw_gui.py"), *(str(arg) for arg in args)],
            cwd=self.folder, capture_output=True, encoding="utf-8", timeout=15, check=False,
        )

    def read(self, *args: str | Path) -> dict:
        result = self.cli(*args)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")
        return json.loads(result.stdout)

    def query(self, *extra: str) -> dict:
        return self.read("--list-cues", self.source, "--from-ms", "100", "--to-ms", "300", *extra)

    def edit_args(self, *extra: str | Path, cue: str = "main-2", revision: str | None = None) -> tuple:
        return ("--edit-cue", self.source, "--cue-id", cue, "--revision", revision or self.query()["revision"], *extra)

    def test_query_returns_only_intersecting_rows_and_exact_revision(self) -> None:
        result = self.query()
        self.assertEqual(result["revision"], "sha256:" + hashlib.sha256(self.original).hexdigest())
        self.assertFalse(result["written"])
        self.assertFalse(result["has_more"])
        self.assertEqual([r["id"] for r in result["cues"]], ["main-2", "en-2"])
        self.assertEqual(result["cues"][0]["text"], "墨子")
        self.assertEqual(result["cues"][0]["timed_items"], 2)
        self.assertFalse(result["cues"][1]["track_enabled"])
        self.assertNotIn("media", result)
        self.assertNotIn("vendor", result["cues"][0])
        self.assertTrue(self.query("--limit", "1")["has_more"])
        self.assertEqual([r["id"] for r in self.query("--track-id", "english")["cues"]], ["en-2"])
        long_cue = self.read("--list-cues", self.source, "--from-ms", "305", "--to-ms", "350")["cues"][0]
        self.assertEqual(len(long_cue["text"]), 512)
        self.assertTrue(long_cue["text_truncated"])

    def test_public_edit_remaps_one_item_and_reopens_with_same_media(self) -> None:
        args = self.edit_args("--new-text", "墨字")
        preview = self.read(*args, "--dry-run")
        self.assertEqual(preview["timing"], "remapped")
        self.assertFalse(preview["written"])
        self.assertFalse(self.out.exists())
        result = self.read(*args, "-o", self.out)
        self.assertTrue(result["written"])
        self.assertEqual(result["output_revision"], "sha256:" + hashlib.sha256(self.out.read_bytes()).hexdigest())
        self.assertFalse(result["requires_alignment"])
        self.assertEqual(self.source.read_bytes(), self.original)
        updated = json.loads(self.out.read_bytes())
        self.assertTrue(validate_tracks_project(updated).ok)
        self.assertEqual(resolve_project_media(self.out, updated).resolved_path, self.media.resolve())
        expected = copy.deepcopy(self.project)
        expected["media"] = updated["media"]
        expected["tracks"][0]["segments"][1]["text"] = "墨字"
        expected["tracks"][0]["segments"][1]["items"][1]["text"] = "字"
        self.assertEqual(updated, expected)
        from tests.test_local_editor_server import server_editor

        editor_project = server_editor.load_project(
            self.out, None, str(self.folder), no_waveform=True, peaks_per_second=100,
        )
        self.assertFalse(editor_project.import_changes)
        self.assertEqual(editor_project.source_media_path, self.media.resolve())
        self.assertEqual(editor_project.data["tracks"], expected["tracks"])
        opened = self.read("--list-cues", self.out, "--from-ms", "100", "--to-ms", "300")
        self.assertEqual(opened["revision"], result["output_revision"])
        self.assertEqual(opened["cues"][0]["text"], "墨字")

    def test_complex_edit_requires_permission_to_drop_only_target_items(self) -> None:
        args = self.edit_args("--new-text", "这段不一样")
        preview = self.read(*args, "--dry-run")
        self.assertEqual(preview["timing"], "requires_drop")
        self.assertTrue(preview["requires_alignment"])
        denied = self.cli(*args, "-o", self.out)
        self.assertEqual(denied.returncode, 1)
        self.assertIn("--drop-word-timing", denied.stderr)
        self.assertFalse(self.out.exists())
        ok = self.read(*args, "--drop-word-timing", "-o", self.out)
        self.assertEqual(ok["timing"], "dropped")
        self.assertEqual(ok["timed_items_after"], 0)
        expected = copy.deepcopy(self.project)
        output = json.loads(self.out.read_bytes())
        expected["media"] = output["media"]
        cue = expected["tracks"][0]["segments"][1]
        cue["text"] = "这段不一样"
        del cue["items"]
        self.assertEqual(output, expected)
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_implicit_media_stem_change_is_refused_without_attaching_wrong_recording(self) -> None:
        from tests.test_local_editor_server import server_editor

        del self.project["media"]
        before = self.write_source(self.project)
        # Direct server treats absent media as subtitle-only; Launcher resolver
        # can detect it by basename. Preserve both: no automatic attachment.
        self.source.with_suffix(".wav").write_bytes(self.media.read_bytes())
        self.out.with_suffix(".wav").write_bytes(self.media.read_bytes())
        self.assertEqual(resolve_project_media(self.source, self.project).resolved_path, self.source.with_suffix(".wav"))
        self.assertEqual(resolve_project_media(self.out, self.project).resolved_path, self.out.with_suffix(".wav"))

        args = self.edit_args("--new-text", "墨字")
        denied = self.cli(*args, "-o", self.out)
        self.assertEqual(denied.returncode, 1)
        self.assertIn("另存位置会改变关联媒体", denied.stderr)
        self.assertFalse(self.out.exists())

        # With the same basename and directory, an unused compatible extension
        # keeps automatic lookup identical and direct reopening subtitle-only.
        compatible = self.source.with_suffix(".json")
        self.read(*args, "-o", compatible)
        reopened = server_editor.load_project(compatible, None, str(self.folder), no_waveform=True, peaks_per_second=100)
        self.assertIsNone(reopened.source_media_path)
        self.assertNotIn("media", reopened.data)
        self.assertEqual(resolve_project_media(compatible, reopened.data).resolved_path, self.source.with_suffix(".wav"))
        self.assertEqual(self.source.read_bytes(), before)

    def test_resolved_explicit_fallback_is_pinned_and_reopens_same_recording(self) -> None:
        from tests.test_local_editor_server import server_editor

        self.project["media"] = "missing/指定.wav"
        before = self.write_source(self.project)
        original_audio = self.source.parent / "指定.wav"
        original_audio.write_bytes(self.media.read_bytes())
        unrelated = self.out.parent / original_audio.name
        with wave.open(str(unrelated), "wb") as audio:
            audio.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
            audio.writeframes(b"\x22\x00" * 8000)
        self.assertEqual(resolve_project_media(self.source, self.project).resolved_path, original_audio)
        self.assertEqual(resolve_project_media(self.out, self.project).resolved_path, unrelated)
        self.read(*self.edit_args("--new-text", "墨字"), "-o", self.out)
        updated = json.loads(self.out.read_bytes())
        reopened = server_editor.load_project(self.out, None, str(self.folder), no_waveform=True, peaks_per_second=100)
        self.assertEqual(reopened.source_media_path, original_audio)
        self.assertEqual(resolve_project_media(self.out, updated).resolved_path, original_audio)
        self.assertEqual(self.source.read_bytes(), before)

    def test_ai_cleanup_scope_cannot_silently_stop_hiding_previously_cut_text(self) -> None:
        from maw.script_alignment import project_cleanup_retained_segments

        cue = self.project["tracks"][0]["segments"][1]
        cue["text"] = "墨子去"
        cue["items"][1]["end"] = 270
        cue["items"].append({"text": "去", "start": 275, "end": 295})
        self.project["gap_remove"] = {"provenance": {"sources": {"ai_cleanup": [
            {"start": 205, "end": 270, "cleanup_scope": {
                "segment_id": "main-2", "item_start": 1, "item_end": 2, "text": "子",
            }},
        ]}}}
        before = self.write_source(self.project)

        def export_text(project: dict) -> str:
            cues = project_cleanup_retained_segments(project["tracks"][0]["segments"], project["gap_remove"])
            return cues[1]["text"]

        self.assertEqual(export_text(self.project), "墨去")
        revision = self.query()["revision"]
        for text, flag in [("墨字去", ()), ("重新整理文字", ("--drop-word-timing",))]:
            for mode in [("--dry-run",), ("-o", self.out)]:
                with self.subTest(text=text, mode=mode[0]):
                    response = self.cli(*self.edit_args("--new-text", text, *flag, revision=revision), *mode)
                    self.assertEqual(response.returncode, 1)
                    self.assertIn("AI 局部清理", response.stderr)
                    self.assertFalse(self.out.exists())
        self.assertEqual(self.source.read_bytes(), before)

        result = self.read(*self.edit_args("--new-text", "默子去", revision=revision), "-o", self.out)
        self.assertEqual(result["timing"], "remapped")
        output = json.loads(self.out.read_bytes())
        self.assertEqual(output["gap_remove"], self.project["gap_remove"])
        self.assertEqual(export_text(output), "默去")
        self.assertEqual(self.source.read_bytes(), before)

        # Restoring the cut today cannot authorize breaking its ability to be used later.
        self.project["gap_remove"]["provenance"]["manual_overrides"] = [
            {"start": 205, "end": 270, "removed": False},
        ]
        restored = self.write_source(self.project)
        self.assertEqual(export_text(self.project), "墨子去")
        response = self.cli(*self.edit_args("--new-text", "墨字去"), "--dry-run")
        self.assertEqual(response.returncode, 1)
        self.assertIn("AI 局部清理", response.stderr)
        self.assertEqual(self.source.read_bytes(), restored)

    def test_same_length_is_not_enough_when_existing_item_text_is_misaligned(self) -> None:
        self.project["tracks"][0]["segments"][1]["items"][1]["text"] = "甲"
        self.write_source(self.project)
        args = self.edit_args("--new-text", "墨字")
        result = self.read(*args, "--dry-run")
        self.assertEqual(result["timing"], "requires_drop")
        denied = self.cli(*args, "-o", self.out)
        self.assertEqual(denied.returncode, 1)
        self.assertFalse(self.out.exists())

    def test_multiline_text_file_edits_secondary_by_global_id_without_touching_main(self) -> None:
        text_file = self.folder / "新正文.txt"
        text_file.write_bytes(codecs.BOM_UTF8 + "一行（含  spaces）\r\n第二行！".encode())
        result = self.read(*self.edit_args("--new-text-file", text_file, cue="en-2"), "-o", self.out)
        self.assertEqual(result["track_id"], "english")
        updated = json.loads(self.out.read_bytes())
        expected = copy.deepcopy(self.project)
        expected["media"] = updated["media"]
        expected["tracks"][1]["segments"][0]["text"] = "一行（含  spaces）\n第二行！"
        self.assertEqual(updated, expected)

    def test_stale_revision_rejected_after_unrelated_change_and_never_writes(self) -> None:
        args = self.edit_args("--new-text", "墨字")
        self.project["tracks"][0]["segments"][0]["text"] = "Someone changed the other cue"
        current = self.write_source(self.project)
        self.assertNotEqual(current, self.original)
        refused = self.cli(*args, "-o", self.out)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("重新查询", refused.stderr)
        self.assertFalse(self.out.exists())
        self.assertEqual(self.source.read_bytes(), current)

    def test_source_and_existing_destinations_are_not_overwritten(self) -> None:
        args = self.edit_args("--new-text", "墨字")
        self.out.write_bytes(b"existing")
        for destination in (self.source, self.out):
            with self.subTest(destination=destination.name):
                refused = self.cli(*args, "-o", destination)
                self.assertEqual(refused.returncode, 1)
                self.assertIn("不会覆盖", refused.stderr)
        self.assertEqual(self.source.read_bytes(), self.original)
        self.assertEqual(self.out.read_bytes(), b"existing")

    def test_bad_ids_legacy_and_timing_are_refused_without_automatic_migration(self) -> None:
        unknown = self.cli(*self.edit_args("--new-text", "修改", cue="does-not-exist"), "-o", self.out)
        self.assertEqual(unknown.returncode, 1)
        self.assertFalse(self.out.exists())
        always = ("--list-cues", self.source, "--from-ms", "100", "--to-ms", "300")
        self.project["tracks"][1]["segments"][0]["id"] = "main-2"
        self.write_source(self.project)
        self.assertIn("unique project-wide cue ID", self.cli(*always).stderr)
        self.project["tracks"][1]["segments"][0]["id"] = "en-2"
        self.project["tracks"][0]["segments"][1]["items"][0]["start"] = 99
        self.write_source(self.project)
        self.assertIn("within segment bounds", self.cli(*always).stderr)
        self.write_source({"schema": "moy.asr.project.v1", "segments": []})
        self.assertIn("--upgrade-project", self.cli(*always).stderr)

    def test_invocation_rejects_bad_ranges_and_parameters_before_any_action(self) -> None:
        for args in [
            ("--list-cues", self.source, "--from-ms", "300", "--to-ms", "300"),
            ("--list-cues", self.source, "--from-ms", "100", "--to-ms", "300", "--limit", "0"),
            ("--list-cues", self.source, "--from-ms", "100", "--to-ms", "300", "--limit", "31"),
            ("--list-cues", self.source, "--from-ms", "100", "--to-ms", "300", "-o", self.out),
            ("--inspect-subtitles", self.source, "--from-ms", "100"),
            self.edit_args("--new-text", "文字", "-i", self.media, "--dry-run"),
            self.edit_args("--new-text", "文字", "--new-text-file", "", "--dry-run"),
            self.edit_args("--new-text", "文字", "--dry-run", "-o", self.out),
        ]:
            with self.subTest(args=args[0:4]):
                result = self.cli(*args)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertEqual(result.stdout, "")
        self.assertFalse(self.out.exists())
        self.assertEqual(self.source.read_bytes(), self.original)
