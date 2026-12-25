from __future__ import annotations

import codecs
import copy
import json
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

from maw.cli_subtitles import _publish_new_file
from maw.media import resolve_project_media
from maw.project_tracks import make_project, validate_tracks_project


ROOT = Path(__file__).resolve().parents[1]
SRT = codecs.BOM_UTF8 + (
    "5\r\n00:00:00,250 --> 00:00:01.250 X1:10 X2:50\r\n测试\r\n00:00:00,001 --> 00:00:00,002\r\n"
    "\r\n8\r\n00:00:01,000 --> 00:00:02,000\r\nOverlapping <i>cue</i>\r\n"
).encode()


class SubtitleCliTests(unittest.TestCase):
    def setUp(self) -> None:
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.folder = Path(root.name)
        self.srt = self.folder / "字幕 源.srt"
        self.srt.write_bytes(SRT)

    def cli(self, *args: str | Path) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(ROOT / "maw_gui.py"), *(str(arg) for arg in args)],
            cwd=self.folder, capture_output=True, encoding="utf-8", timeout=10, check=False,
        )

    def result(self, response: subprocess.CompletedProcess[str]) -> dict:
        self.assertEqual(response.returncode, 0, response.stderr)
        self.assertEqual(response.stderr, "")
        return json.loads(response.stdout)

    def write_project(self, project: dict, filename: str = "原工程.mosp") -> Path:
        source = self.folder / filename
        source.write_text(json.dumps(project, ensure_ascii=False), encoding="utf-8")
        return source

    def portability_paths(self) -> tuple[Path, Path, Path]:
        source = self.folder / "project" / "input.mosp"
        media = source.parent / "media" / "样片.wav"
        media.parent.mkdir(parents=True)
        output = self.folder / "review" / "output.mosp"
        output.parent.mkdir()
        with wave.open(str(media), "wb") as audio:
            audio.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
            audio.writeframes(b"\x10\x00" * 8000)
        return source, media, output

    def test_shift_across_directories_reopens_same_real_media_and_is_create_only(self) -> None:
        source, media, output = self.portability_paths()
        project = make_project([{"start": 50, "end": 500, "text": "测试"}])
        project.update(media="media/样片.wav", extension_sentinel={"start": 12, "abc": [True, "保留"]})
        raw = json.dumps(project, ensure_ascii=False, separators=(",", ":")).encode()
        source.write_bytes(raw)
        audio_bytes = media.read_bytes()
        self.assertEqual(resolve_project_media(source, project).resolved_path, media.resolve())

        self.result(self.cli("--shift-subtitles", source, "--offset-ms", "20", "-o", output))
        output_bytes = output.read_bytes()
        reopened = json.loads(output_bytes)
        self.assertTrue(validate_tracks_project(reopened).ok)
        resolution = resolve_project_media(output, reopened)
        self.assertTrue(resolution.loadable)
        self.assertEqual(resolution.resolved_path, media.resolve())
        self.assertEqual(resolution.resolved_path.read_bytes(), audio_bytes)
        self.assertEqual(reopened["extension_sentinel"], project["extension_sentinel"])
        self.assertEqual(reopened["tracks"][0]["segments"][0]["start"], 70)

        refused = self.cli("--shift-subtitles", source, "--offset-ms", "30", "-o", output)
        self.assertEqual(refused.returncode, 1)
        self.assertIn("不会覆盖", refused.stderr)
        self.assertEqual(source.read_bytes(), raw)
        self.assertEqual(output.read_bytes(), output_bytes)

    def test_inspect_dry_run_boundary_and_lossless_srt(self) -> None:
        inspect = self.result(self.cli("--inspect-subtitles", self.srt))
        self.assertEqual(inspect, {"operation": "inspect", "format": "srt", "written": False,
            "tracks": [{"role": "srt", "enabled": True, "cues": 2, "cues_with_timed_items": 0,
                        "first_start_ms": 250, "last_end_ms": 2000}]})
        dry = self.result(self.cli("--shift-subtitles", self.srt, "--offset-ms", "-250", "--dry-run"))
        self.assertFalse(dry["written"])
        self.assertEqual(dry["tracks"][0]["first_start_ms"], 0)
        self.assertEqual(list(self.folder.iterdir()), [self.srt])
        output = self.folder / "shifted.srt"
        actual = self.result(self.cli("--shift-subtitles", self.srt, "--offset-ms", "-250", "-o", output))
        self.assertEqual(actual, {**dry, "written": True})
        self.assertEqual(self.srt.read_bytes(), SRT)
        self.assertEqual(output.read_bytes(), SRT.replace(
            b"00:00:00,250 --> 00:00:01.250", b"00:00:00,000 --> 00:00:01.000",
        ).replace(b"00:00:01,000 --> 00:00:02,000", b"00:00:00,750 --> 00:00:01,750"))

    def test_underflow_and_existing_targets_fail_without_writing(self) -> None:
        missing = self.folder / "new.srt"
        err = self.cli("--shift-subtitles", self.srt, "--offset-ms=-251", "-o", missing)
        self.assertEqual(err.returncode, 1, err.stderr)
        self.assertIn("超出有效毫秒范围", err.stderr)
        self.assertFalse(missing.exists())
        existing = self.folder / "existing.srt"
        existing.write_bytes(b"preexisting")
        for path, contents in ((self.srt, SRT), (existing, b"preexisting")):
            with self.subTest(path=path):
                err = self.cli("--shift-subtitles", self.srt, "--offset-ms", "50", "-o", path)
                self.assertEqual(err.returncode, 1)
                self.assertIn("不会覆盖", err.stderr)
                self.assertEqual(path.read_bytes(), contents)
        with self.assertRaisesRegex(ValueError, "不会覆盖"):
            _publish_new_file(existing, b"replacement")
        self.assertEqual(existing.read_bytes(), b"preexisting")
        self.assertEqual(set(self.folder.iterdir()), {self.srt, existing})

    def test_cues_without_blank_line_fail_closed_with_or_without_numbers(self) -> None:
        output = self.folder / "shifted.srt"
        for first in (b"", b"1\n"):
            for second in (b"", b"2\n"):
                data = (first + b"00:00:00,250 --> 00:00:01,000\nOne\n"
                        + second + b"00:00:01,250 --> 00:00:02,000\nTwo\n")
                self.srt.write_bytes(data)
                for args in (("--inspect-subtitles", self.srt),
                             ("--shift-subtitles", self.srt, "--offset-ms", "100", "-o", output)):
                    with self.subTest(first=first, second=second, command=args[0]):
                        err = self.cli(*args)
                        self.assertEqual(err.returncode, 1, err.stderr)
                        self.assertIn("缺少空行", err.stderr)
                        self.assertEqual(err.stdout, "")
                        self.assertEqual(self.srt.read_bytes(), data)
                        self.assertFalse(output.exists())

    def legacy_fixture(self) -> dict:
        fixture = ROOT / "tests/fixtures/project-tracks/legacy-three-tracks.input.json"
        return json.loads(fixture.read_text(encoding="utf-8"))

    def test_upgrade_legacy_fixture_and_reopen_in_production_reader(self) -> None:
        from tests.test_local_editor_server import server_editor

        source, media, output = self.portability_paths()
        project = self.legacy_fixture()
        project["media"] = "media/样片.wav"
        project["segments"][0]["items"] = [
            {"start": 1000, "end": 2000, "text": "甲", "vendor_item": False},
        ]
        raw = json.dumps(project, ensure_ascii=False, separators=(",", ":")).encode()
        source.write_bytes(raw)
        report = self.result(self.cli("--upgrade-project", source, "--dry-run"))
        self.assertEqual(report["source_schema"], "moy.asr.project.v1")
        self.assertEqual(report["schema"], "moy.asr.project.v2")
        self.assertEqual(report["repairs"], [])
        self.assertTrue(report["changes"])
        self.assertTrue(report["warnings"])
        self.assertFalse(report["written"])
        self.assertNotIn("甲", json.dumps(report, ensure_ascii=False))
        self.assertFalse(output.exists())

        real = self.result(self.cli("--upgrade-project", source, "-o", output))
        self.assertTrue(real["written"])
        self.assertIn({"path": "$.media", "kind": "replace"}, real["changes"])
        published = output.read_bytes()
        reopened = server_editor.load_project(output, None, str(self.folder), no_waveform=True, peaks_per_second=100)
        self.assertEqual(reopened.source_schema, "moy.asr.project.v2")
        self.assertFalse(reopened.import_changes)
        loaded = reopened.data
        self.assertTrue(validate_tracks_project(loaded).ok)
        self.assertEqual(resolve_project_media(output, loaded).resolved_path, media.resolve())
        self.assertEqual(loaded["custom_project"], project["custom_project"])
        by_role = {track["role"]: track for track in loaded["tracks"]}
        self.assertEqual(by_role["main"]["segments"][0]["items"], project["segments"][0]["items"])
        self.assertEqual(by_role["secondary"]["segments"][0]["items"], project["multi_subtitle"]["tracks"][0]["segments"][0]["items"])
        self.assertFalse(by_role["overlay"]["enabled"])
        self.assertEqual(len(loaded["bindings"]), 1)
        self.assertEqual(loaded["bindings"][0]["start_offset_ms"], 50)
        self.assertEqual(loaded["bindings"][0]["custom_binding"], [])
        for target in (source, output):
            err = self.cli("--upgrade-project", source, "-o", target)
            self.assertEqual(err.returncode, 1)
            self.assertIn("不会覆盖", err.stderr)
        self.assertEqual(source.read_bytes(), raw)
        self.assertEqual(output.read_bytes(), published)

    def test_upgrade_fails_closed_on_needing_timing_repair_future_or_existing_v2(self) -> None:
        bad = self.legacy_fixture()
        bad["segments"][0]["start"] = -1
        cases = [bad, {**bad, "schema": "version-9000"}, make_project([])]
        output = self.folder / "shifted.mosp"
        for index, project in enumerate(cases):
            source = self.write_project(project, f"case-{index}.mosp")
            original = source.read_bytes()
            for extra in (("--dry-run",), ("-o", output)):
                err = self.cli("--upgrade-project", source, *extra)
                self.assertEqual(err.returncode, 1, err.stderr)
                self.assertEqual(err.stdout, "")
                self.assertNotIn("Traceback", err.stderr)
                self.assertFalse(output.exists())
                self.assertEqual(source.read_bytes(), original)

    def test_legacy_inspect_and_conversion_modes_but_not_in_place_shift(self) -> None:
        for schema in (None, "moy.asr.project.v1", "moy.asr.project.v1.5"):
            with self.subTest(schema=schema):
                project = {"segments": [{"start": 120, "end": 520, "text": "Test"}]}
                if schema is not None:
                    project["schema"] = schema
                if schema == "moy.asr.project.v1.5":
                    project["segments"][0]["id"] = "cue"
                    project["subtitle_groups"] = {"color": [], "sticker": []}
                source = self.write_project(project)
                self.assertEqual(self.result(self.cli("--inspect-subtitles", source))["schema"], schema)
                self.assertEqual(self.result(self.cli("--upgrade-project", source, "--dry-run"))["source_schema"],
                                 schema or "moy.asr.project.v1")
                err = self.cli("--shift-subtitles", source, "--offset-ms", "100", "--dry-run")
                self.assertEqual(err.returncode, 1, err.stderr)
                self.assertIn("原生 v2", err.stderr)

    def test_shift_all_roles_preserves_binding_and_timed_item_metadata(self) -> None:
        legacy = self.legacy_fixture()
        source = self.write_project(legacy)
        converted = self.folder / "first.mosp"
        self.result(self.cli("--upgrade-project", source, "-o", converted))
        project = json.loads(converted.read_text(encoding="utf-8"))
        moved_file = self.folder / "moved.mosp"
        self.result(self.cli("--shift-subtitles", converted, "--offset-ms", "200", "-o", moved_file))
        expected = copy.deepcopy(project)
        for track in expected["tracks"]:
            for cue in track["segments"]:
                for timed in (cue, *cue.get("items", [])):
                    timed["start"] += 200
                    timed["end"] += 200
        self.assertEqual(json.loads(moved_file.read_text(encoding="utf-8")), expected)
        self.assertEqual(json.loads(converted.read_text(encoding="utf-8")), project)

    def test_frame_and_known_over_duration_projects_are_rejected(self) -> None:
        for fields, message in (
            ({"timebase": {"unit": "frames", "fps": 25}}, "帧模式"),
            ({"media_metadata": {"duration_ms": 530}}, "媒体时长"),
        ):
            project = make_project([{"id": "cue", "start": 120, "end": 520, "text": "test"}])
            project.update(fields)
            source = self.write_project(project)
            err = self.cli("--shift-subtitles", source, "--offset-ms", "11", "--dry-run")
            self.assertEqual(err.returncode, 1, err.stderr)
            self.assertIn(message, err.stderr)

    def test_invalid_json_is_rejected_by_every_file_command(self) -> None:
        project = {"schema": "moy.asr.project.v1", "segments": [{"start": 120, "end": 520, "text": "test"}]}
        source = self.folder / "invalid.mosp"
        output = self.folder / "shifted.mosp"
        original = json.dumps(project)
        cases = (
            ('{"unknown": {"same": 1, "same": 2},' + original[1:], "重复字段"),
            ('{"unknown": NaN,' + original[1:], "非有限数字"),
            ('{"unknown": 1e999,' + original[1:], "非有限数字"),
            ('{"timebase": {"unit": "frames", "fps": 1' + "0" * 399 + '},' + original[1:], "超出可表示范围"),
        )
        for content, expected in cases:
            source.write_text(content, encoding="utf-8")
            for args in (
                ("--inspect-subtitles", source),
                ("--shift-subtitles", source, "--offset-ms", "100", "-o", output),
                ("--upgrade-project", source, "-o", output),
            ):
                with self.subTest(expected=expected, operation=args[0]):
                    err = self.cli(*args)
                    self.assertEqual(err.returncode, 1, err.stderr)
                    self.assertIn(expected, err.stderr)
                    self.assertNotIn("Traceback", err.stderr)
                    self.assertEqual(err.stdout, "")
                    self.assertEqual(source.read_text(encoding="utf-8"), content)
                    self.assertFalse(output.exists())

    def test_empty_subtitle_file_never_starts_transcription(self) -> None:
        from unittest import mock
        from maw import cli

        for option in ("--inspect-subtitles", "--shift-subtitles", "--upgrade-project"):
            for value in ("", "   "):
                with self.subTest(option=option, value=value), mock.patch.object(cli, "_run_transcription") as transcribe, \
                        mock.patch.object(cli, "prepare_cli_stdio"), mock.patch("sys.stderr"):
                    with self.assertRaises(SystemExit) as exit_error:
                        cli.main([option, value, "-i", "fixture.wav"])
                    self.assertEqual(exit_error.exception.code, 2)
                    transcribe.assert_not_called()

    def test_bad_parameters_do_not_fall_through_to_transcription(self) -> None:
        out = self.folder / "new.srt"
        for args in (
            ("--offset-ms", "20"),
            ("--inspect-subtitles", self.srt, "--dry-run"),
            ("--shift-subtitles", self.srt, "--offset-ms", "20"),
            ("--shift-subtitles", self.srt, "-o", out),
            ("--shift-subtitles", self.srt, "--offset-ms", "20", "--dry-run", "-o", out),
            ("--shift-subtitles", self.srt, "--offset-ms", "20", "--dry-run", "-i", "clip.wav"),
            ("--upgrade-project", "old.mosp", "--offset-ms", "20", "--dry-run"),
            ("--upgrade-project", "old.mosp", "--dry-run", "-o", "new.mosp"),
        ):
            with self.subTest(args=args):
                err = self.cli(*args)
                self.assertEqual(err.returncode, 2, err.stderr)
                self.assertEqual(err.stdout, "")


    def test_upgrade_refuses_a_nonlossless_cue_split(self) -> None:
        project = {"schema": "moy.asr.project.v1", "segments": [{
            "id": "mixed", "start": 0, "end": 200, "text": "甲乙",
            "items": [{"text": "甲", "start": 0, "end": 100, "speaker": "source-A"},
                      {"text": "乙", "start": 100, "end": 200, "speaker": "source-B"}],
        }]}
        source = self.write_project(project)
        before = source.read_bytes()
        output = self.folder / "would-split.mosp"
        err = self.cli("--upgrade-project", source, "-o", output)
        self.assertEqual(err.returncode, 1, err.stderr)
        self.assertIn("转换会改变字幕正文、句界或字词码", err.stderr)
        self.assertEqual(source.read_bytes(), before)
        self.assertFalse(output.exists())
