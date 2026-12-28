from __future__ import annotations

from tests.compact_assertions import CompactContainerAssertions

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from maw.media import resolve_default_audio_track
from maw.project import PROJECT_SCHEMA, ProjectValidationFailed
from maw.project_tracks import get_main_track
from maw.project_io import (
    INLINE_CACHE_KEYS,
    default_audio_track_from_metadata,
    enrich_project_media_metadata,
    selected_audio_track_from_metadata,
    serialize_mosp,
    strip_inline_caches,
    write_mosp,
)


class ProjectIoTests(CompactContainerAssertions, unittest.TestCase):
    def test_explicit_browser_relink_invalidates_caches_even_with_the_same_fingerprint(self) -> None:
        from maw.project_io import confirm_source
        from maw.project_tracks import make_project
        data = make_project([{"start": 0, "end": 900, "text": "原文"}])
        proof = "content-v1:" + "a" * 64
        data.update(browser_media_reference={"needs_relink": True}, waveform={"stale": True},
                    media_metadata={"source_fingerprint": proof, "video_fps": 12})
        self.assertTrue(confirm_source(data, Path("chosen.wav"), identity=proof))
        self.assertNotIn("browser_media_reference", data)
        self.assertNotIn("waveform", data)
        self.assertNotIn("video_fps", data["media_metadata"])
        self.assertEqual(data["media_metadata"]["source_fingerprint"], proof)

    def test_browser_record_is_not_replaced_by_probing_a_same_name_mp3(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "clip.mp3").write_bytes(b"unrelated")
            data = {"media": "clip.mp3", "browser_media_reference": {"needs_relink": True},
                    "segments": [{"start": 0, "end": 1000, "text": "Hello"}]}
            with mock.patch("maw.project_io.project_mp3_m4a") as mp3, \
                    mock.patch("maw.project_io.source_fingerprint") as identify, \
                    mock.patch("maw.project_io.probe_audio_tracks") as probe:
                path = write_mosp(root / "out.mosp", data)
            mp3.assert_not_called()
            identify.assert_not_called()
            probe.assert_not_called()
            result = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(result["browser_media_reference"], data["browser_media_reference"])
            self.assertNotIn("source_fingerprint", result.get("media_metadata", {}))

    def test_vbr_project_keeps_source_reuses_m4a_and_rechecks_content(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "clip.MP3"
            original = b"ID3\x04\x00\x00\x00\x00\x00\x04Info" + b"\xff\xfb\x50\x00" + bytes(32) + b"Xing"
            source.write_bytes(original)
            target = root / "clip.mosp"
            unrelated = root / "clip.m4a"
            unrelated.write_bytes(b"mine")
            project = {"media": source.name, "segments": [{"start": 12, "end": 98, "text": "sample"}]}
            def fake_encode(src, out, tool):
                out.write_bytes(bytes(4) + b"ftyp" + bytes(512) + src.read_bytes())

            with (mock.patch("maw.media.encode_mp3_m4a", side_effect=fake_encode) as encode,
                  mock.patch("maw.project_io.probe_video_fps", return_value=None),
                  mock.patch("maw.project_io.probe_audio_tracks", return_value=None)):
                write_mosp(target, project)
                saved = json.loads(target.read_text(encoding="utf8"))
                self.assertEqual([{k: s[k] for k in ("start", "end", "text")} for s in get_main_track(saved)["segments"]], project["segments"])
                audio = root / saved["media"]
                self.assertEqual(audio.suffix, ".m4a")
                self.assertTrue(audio.read_bytes().endswith(original))
                upload = root / "input.mp3"
                upload.write_bytes(original)
                write_mosp(target, project, media_path=upload)
                self.assertEqual(json.loads(target.read_text(encoding="utf8"))["media"], audio.name)
                self.assertEqual(encode.call_count, 1)
                self.assertEqual(source.read_bytes(), original)
                source.write_bytes(original + b"changed")
                write_mosp(target, project, media_path=source)
                self.assertEqual(encode.call_count, 2)
                self.assertNotEqual(json.loads(target.read_text(encoding="utf8"))["media"], saved["media"])
                self.assertTrue(audio.read_bytes().endswith(original))
                self.assertEqual(unrelated.read_bytes(), b"mine")

                nested = root / "new" / "subfolder" / target.name
                write_mosp(nested, project, media_path=source)
                media = json.loads(nested.read_text(encoding="utf8"))["media"]
                self.assertEqual(Path(media).suffix, ".m4a")
                self.assertTrue((nested.parent / media).read_bytes().endswith(source.read_bytes()))
                self.assertEqual(encode.call_count, 3)

    def test_empty_digest_named_file_is_not_accepted_as_converted_audio(self) -> None:
        from maw.media import _media_digest, project_mp3_m4a
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "clip.mp3"
            source.write_bytes(b"\xff\xfb\x50\x00" + bytes(32) + b"Xing")
            empty = root / f"clip.mp3-{_media_digest(source)}-e3b0c44298fc1c14.m4a"
            empty.touch()
            with mock.patch("maw.media.encode_mp3_m4a", side_effect=OSError("no space")) as encode:
                with self.assertRaises(OSError):
                    project_mp3_m4a(source, root)
            encode.assert_called_once()
            self.assertEqual(empty.read_bytes(), b"")

    def test_mp3_risk_marker_must_be_in_first_frame_and_not_cbr_info(self) -> None:
        from maw.media import mp3_seek_risk
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "clip.mp3"
            for marker, expected in ((b"Info", False), (b"Xing", True), (b"VBRI", True), (bytes(4), False)):
                source.write_bytes(b"ID3\x04\x00\x00\x00\x00\x00\x04Xing" + b"\xff\xfb\x50\x00" + bytes(32) + marker)
                self.assertEqual(mp3_seek_risk(source), expected, marker)
            source.write_bytes(b"\xff\xf3\x50\xc0" + bytes(9) + b"Xing" + bytes(30))
            self.assertTrue(mp3_seek_risk(source))

    def test_write_mosp_enriches_project_once_and_writes_utf8_lf(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            media = root / "clip.mp4"
            output = root / "nested" / "clip.mosp"
            ffprobe = root / "ffprobe.exe"
            project = {
                "media": str(media),
                "segments": [],
                "language": "中文",
            }
            metadata = {
                "video_fps": 30000 / 1001,
                "video_fps_ratio": "30000/1001",
            }

            with mock.patch("maw.project_io.probe_video_fps", return_value=metadata) as probe:
                result = write_mosp(
                    output,
                    project,
                    media_path=media,
                    ffprobe_path=ffprobe,
                )

            self.assertEqual(result, output)
            probe.assert_called_once_with(media, ffprobe_path=ffprobe)
            saved = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(saved["schema"], PROJECT_SCHEMA)
            self.assertEqual(saved["media"], "../clip.mp4")
            self.assertEqual(saved["media_metadata"], metadata)
            self.assertEqual(list(saved)[:3], ["schema", "media", "media_metadata"])
            raw = output.read_bytes()
            self.assertTrue(raw.endswith(b"\n"))
            self.assertNotIn(b"\r\n", raw)
            self.assertNotIn("media_metadata", project)

    def test_write_mosp_migrates_missing_schema_and_rejects_unknown_schema(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "project.mosp"

            write_mosp(output, {"segments": []})
            before = output.read_bytes()
            with self.assertRaises(ValueError):
                write_mosp(output, {"schema": "moy.asr.project.draft", "segments": []})
            self.assertEqual(output.read_bytes(), before)

            saved = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(saved["schema"], PROJECT_SCHEMA)
    def test_write_mosp_rejects_unknown_or_invalid_schema_without_overwriting(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "project.mosp"
            output.write_text("original", encoding="utf-8")
            for schema in ("moy.asr.project.v2", "moy.asr.project.v99", "moy.asr.project.draft", None):
                with self.subTest(schema=schema), self.assertRaises(ProjectValidationFailed):
                    write_mosp(output, {"schema": schema, "segments": []})
                self.assertEqual(output.read_text(encoding="utf-8"), "original")

    def test_write_mosp_migrates_v15_group_membership(self) -> None:
        source = {"schema": "moy.asr.project.v1.5",
                  "segments": [{"id": "source", "start": 0, "end": 1000, "text": "你好",
                                "color_group_id": "color-1"}],
                  "subtitle_groups": {"next_id": 2, "color": [{"id": "color-1", "value": {"name": "red"}}],
                                      "sticker": []}}
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "project.mosp"
            write_mosp(output, source)
            saved = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(saved["schema"], PROJECT_SCHEMA)
            self.assertEqual(get_main_track(saved)["segments"][0]["color_group_id"], "color-1")
            self.assertEqual(saved["subtitle_groups"], source["subtitle_groups"])
            self.assertEqual(source["schema"], "moy.asr.project.v1.5")

    def test_write_mosp_migrates_explicit_v1(self) -> None:
        source = {"schema": "moy.asr.project.v1", "segments": [
            {"id": "cue-1", "start": 0, "end": 1000, "text": "你好"},
        ]}
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "project.mosp"
            write_mosp(output, source)
            saved = json.loads(output.read_text(encoding="utf-8"))
        self.assertEqual(saved["schema"], PROJECT_SCHEMA)
        self.assertEqual(get_main_track(saved)["segments"], source["segments"])
        self.assertEqual(source["schema"], "moy.asr.project.v1")

    def test_write_mosp_persists_selected_audio_track_without_caches(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "project.mosp"

            with (
                mock.patch("maw.project_io.probe_video_fps", return_value=None),
                mock.patch("maw.project_io.probe_audio_tracks", return_value=None),
            ):
                write_mosp(
                    output,
                    {"media": "clip.mp4", "segments": []},
                    selected_audio_track=2,
                )

            saved = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(saved["media_metadata"]["selected_audio_track"], 2)

    def test_existing_media_metadata_is_preserved_without_reprobing(self) -> None:
        existing = {
            "video_fps": 24, "video_fps_ratio": "24/1",
            "video_width": 1920, "video_height": 1080,
        }
        project = {
            "media": "clip.mp4",
            "segments": [],
            "language": "en",
            "media_metadata": existing,
        }

        with mock.patch("maw.project_io.probe_video_fps") as probe:
            enriched = enrich_project_media_metadata(project, media_path="other.mp4")

        self.assertEqual(enriched["media_metadata"], existing)
        self.assertEqual(list(enriched), ["media", "segments", "language", "media_metadata"])
        self.assertIsNot(enriched, project)
        probe.assert_not_called()

    def test_project_media_is_used_when_no_explicit_media_path_is_given(self) -> None:
        project = {"media": "clip.mp4", "segments": []}
        metadata = {"video_fps": 25.0, "video_fps_ratio": "25/1"}

        with mock.patch("maw.project_io.probe_video_fps", return_value=metadata) as probe:
            enriched = enrich_project_media_metadata(project)

        self.assertEqual(enriched["media_metadata"], metadata)
        probe.assert_called_once_with("clip.mp4", ffprobe_path=None)

    def test_enriches_existing_video_metadata_with_audio_track_inventory(self) -> None:
        media = Path("clip.mp4")
        tracks = [{
            "audio_index": 0,
            "stream_index": 1,
            "codec": "aac",
            "channels": 2,
            "sample_rate": 48000,
            "language": "zh",
            "title": "中文",
            "default": True,
        }]
        project = {
            "media": str(media),
            "segments": [],
            "media_metadata": {
                "video_fps": 24.0, "video_fps_ratio": "24/1",
                "video_width": 1920, "video_height": 1080,
            },
        }

        with mock.patch("maw.project_io.probe_video_fps") as video_probe:
            with mock.patch("maw.project_io.probe_audio_tracks", return_value=tracks) as audio_probe:
                enriched = enrich_project_media_metadata(project, media_path=media, ffprobe_path="ffprobe")

        self.assertEqual(enriched["media_metadata"]["audio_tracks"], tracks)
        self.assertEqual(enriched["media_metadata"]["video_fps"], 24.0)
        video_probe.assert_not_called()
        audio_probe.assert_called_once_with(media, ffprobe_path="ffprobe")

    def test_audio_track_identity_uses_selected_and_default_metadata(self) -> None:
        metadata = {
            "selected_audio_track": 0,
            "audio_tracks": [
                {"audio_index": 0, "stream_index": 1, "default": False},
                {"audio_index": 1, "stream_index": 2, "default": True},
            ],
        }

        self.assertEqual(selected_audio_track_from_metadata(metadata), 0)
        self.assertEqual(default_audio_track_from_metadata(metadata), 1)

    def test_default_audio_track_without_disposition_is_zero(self) -> None:
        metadata = {
            "audio_tracks": [
                {"audio_index": 0, "stream_index": 1, "default": False},
                {"audio_index": 1, "stream_index": 2, "default": False},
            ],
        }

        self.assertEqual(default_audio_track_from_metadata(metadata), 0)

    def test_resolve_default_audio_track_probes_when_cli_value_is_missing(self) -> None:
        tracks = [
            {"audio_index": 0, "default": False},
            {"audio_index": 1, "default": True},
        ]

        with mock.patch("maw.media.probe_audio_tracks", return_value=tracks) as probe:
            result = resolve_default_audio_track(
                "clip.mp4",
                None,
                ffprobe_path="ffprobe",
            )

        self.assertEqual(result, 1)
        probe.assert_called_once_with("clip.mp4", ffprobe_path="ffprobe")

    def test_resolve_default_audio_track_uses_explicit_cli_value_without_probe(self) -> None:
        with mock.patch("maw.media.probe_audio_tracks") as probe:
            result = resolve_default_audio_track("clip.mp4", 2, ffprobe_path="ffprobe")

        self.assertEqual(result, 2)
        probe.assert_not_called()


class InlineCacheStripTests(CompactContainerAssertions, unittest.TestCase):
    """工程去内联：各层波形缓存（含响度统计）只活在运行态，落盘边界统一剥离。"""

    def test_strip_session_flags_in_legacy_and_canonical_projects(self) -> None:
        cue = {"id": "main-cue", "start": 0, "end": 100, "text": "a", "_dirty": True,
               "vendor": {"_dirty": "keep"}}
        legacy = {"segments": [cue], "_dirty": True,
                  "multi_subtitle": {"_dirty": True, "tracks": [
                      {"id": "secondary", "_dirty": True, "segments": [{**cue, "id": "secondary-cue"}]}]},
                  "overlay_track": {"_dirty": True, "segments": [{**cue, "id": "overlay-cue"}]},
                  "vendor": {"_dirty": "keep"}}
        original = json.loads(json.dumps(legacy))
        stripped = strip_inline_caches(legacy)
        self.assertNotIn("_dirty", stripped)
        self.assertNotIn("_dirty", stripped["multi_subtitle"])
        for track in (stripped, stripped["overlay_track"], stripped["multi_subtitle"]["tracks"][0]):
            self.assertNotIn("_dirty", track)
            self.assertNotIn("_dirty", track["segments"][0])
            self.assertEqual(track["segments"][0]["vendor"]["_dirty"], "keep")
        self.assertEqual(stripped["vendor"]["_dirty"], "keep")
        self.assertEqual(legacy, original)

        saved = json.loads(serialize_mosp(legacy))
        self.assertNotIn("_dirty", saved["bilingual"])
        for track in saved["tracks"]:
            self.assertNotIn("_dirty", track)
            self.assertNotIn("_dirty", track["segments"][0])
            self.assertEqual(track["segments"][0]["vendor"]["_dirty"], "keep")

    def test_session_flags_are_removed_at_all_save_boundaries_without_mutation(self) -> None:
        segment = {"id": "s", "start": 0, "end": 100, "text": "saved", "_dirty": True,
                   "assOverride": {"pos": {"x": -12, "y": 80}},
                   "vendor": {"_dirty": "extension value"}}
        project = {"segments": [segment], "_dirty": True,
                   "timebase": {"unit": "milliseconds", "fps": 30, "fps_source": "user"},
                   "multi_subtitle": {"_dirty": True, "tracks": [
                       {"id": "e", "_dirty": True, "segments": [{**segment, "id": "e-s"}]}]},
                   "overlay_track": {"_dirty": True, "segments": [{**segment, "id": "overlay-s"}]},
                   "vendor": {"_dirty": "extension value"}}
        original = json.loads(json.dumps(project))
        stripped = strip_inline_caches(project)
        saved = json.loads(serialize_mosp(project))
        self.assertNotIn("_dirty", stripped["multi_subtitle"])
        self.assertNotIn("_dirty", saved["bilingual"])
        for result, tracks in ((stripped, [stripped, stripped["overlay_track"], *stripped["multi_subtitle"]["tracks"]]),
                               (saved, saved["tracks"])):
            self.assertNotIn("_dirty", result)
            for track in tracks:
                self.assertNotIn("_dirty", track)
                self.assertNotIn("_dirty", track["segments"][0])
                self.assertEqual(track["segments"][0]["assOverride"], segment["assOverride"])
                self.assertEqual(track["segments"][0]["vendor"], segment["vendor"])
            self.assertEqual(result["vendor"], project["vendor"])
            self.assertEqual(result["timebase"], project["timebase"])
        self.assertEqual(project, original)

    def test_serialize_mosp_strips_inline_caches_and_keeps_input_intact(self) -> None:
        payload = {
            "schema": "moy.asr.waveform.v1",
            "encoding": "i8-minmax-base64",
            "data": "AAAA",
            "peak_count": 1,
            "peaks_per_second": 100,
            "duration_ms": 10,
        }
        loudness = {
            "schema": "moy.asr.loudness.v1",
            "bin_count": 81,
            "channels": 1,
            "audio_track": 0,
            "max": 0.3357,
            "mean": 0.3315,
            "rms": 0.3336,
            "p95": 0.3357,
            "source": {"name": "clip.wav", "size": 10, "modified_ms": 1700000000000},
        }
        project = {
            "media": "clip.mp4",
            "segments": [],
            "language": "zh",
            "waveform": payload,
            "spectral": payload,
            "waveform_reapeaks": payload,
            "loudness": loudness,
        }

        text = serialize_mosp(project)

        saved = json.loads(text)
        for key in INLINE_CACHE_KEYS:
            self.assertNotIn(key, saved, f"{key} 不得再写进工程文件")
            self.assertIn(key, project, "剥离必须发生在副本上，运行态工程不能被动到")
        self.assertEqual(get_main_track(saved)["segments"], [])
        self.assertEqual(saved["schema"], PROJECT_SCHEMA)

    def test_strip_inline_caches_returns_copy_without_touching_runtime(self) -> None:
        original = {"segments": [], "waveform": {"data": "AAAA"}}

        stripped = strip_inline_caches(original)

        self.assertNotIn("waveform", stripped)
        self.assertIn("waveform", original)
        self.assertEqual(stripped["segments"], original["segments"])

    def test_write_mosp_output_has_no_inline_caches(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            output = Path(temp_dir) / "clip.mosp"
            payload = {
                "schema": "moy.asr.waveform.v1",
                "encoding": "i8-minmax-base64",
                "data": "AAAA",
                "peak_count": 1,
                "peaks_per_second": 100,
                "duration_ms": 10,
            }
            project = {
                "media": "clip.mp4",
                "segments": [],
                "waveform": payload,
                "spectral": payload,
                "waveform_reapeaks": payload,
            }

            write_mosp(output, project)

            saved = json.loads(output.read_text(encoding="utf-8"))
            for key in INLINE_CACHE_KEYS:
                self.assertNotIn(key, saved)


if __name__ == "__main__":
    unittest.main()
