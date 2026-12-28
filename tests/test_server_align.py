from __future__ import annotations

from tests.compact_assertions import CompactContainerAssertions

import importlib.util
import json
import os
import sys
import threading
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from maw.media_identity import source_fingerprint
from maw.project import PROJECT_SCHEMA
from maw.project_tracks import get_main_track, make_project
from maw.waveform import media_signature


ROOT = Path(__file__).resolve().parents[1]
SERVER_PATH = ROOT / "server-align" / "serve.py"
SPEC = importlib.util.spec_from_file_location("maw_server_align_serve", SERVER_PATH)
assert SPEC and SPEC.loader
SERVER = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = SERVER
SPEC.loader.exec_module(SERVER)


class ServerAlignTests(CompactContainerAssertions, unittest.TestCase):
    def test_unconfirmed_browser_import_cannot_offer_a_stale_waveform(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            media = root / "recording.wav"
            media.write_bytes(b"other")
            data = {"media": media.name, "browser_media_reference": {"needs_relink": True},
                    "waveform": {"stale": True}}
            self.assertIsNone(SERVER.resolve_media_path(root / "a.mosp", data, None))
            self.assertNotIn("waveform", data)
            self.assertEqual(data["media_metadata"]["cache_policy"], "content-v1")

    def test_alignment_ignores_replaced_source_until_explicit_relink(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            media = root / "片段.wav"
            media.write_bytes(b"first")
            data = {"media": media.name, "media_metadata": {"source_fingerprint": source_fingerprint(media)}}
            media.write_bytes(b"other")
            self.assertIsNone(SERVER.resolve_media_path(root / "a.mosp", data, None))
            self.assertEqual(SERVER.resolve_media_path(root / "a.mosp", data, Path(media.name)), media)

    def test_relinked_source_never_uses_old_path_sidecars_for_alignment(self) -> None:
        with TemporaryDirectory() as temporary:
            media = Path(temporary) / "clip.wav"
            media.write_bytes(b"other")
            data = {"media": media.name, "media_metadata": {"source_fingerprint": source_fingerprint(media),
                    "cache_policy": "content-v1"}, "waveform": {"wrong": True}, "loudness": {"wrong": True}}
            with mock.patch("maw.quapeaks.load_self_wave_payload", side_effect=AssertionError("stale sidecar")):
                SERVER._load_waveform_cache(data, media)
            self.assertNotIn("waveform", data)
            self.assertNotIn("loudness", data)
            self.assertEqual(data["media"], media.name)

    def test_alignment_isolates_weak_caches_on_same_path_replacement_and_relocation(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            media = root / "clip.wav"
            project = root / "a.mosp"
            script = root / "script.txt"
            script.write_text("hello", encoding="utf8")
            media.write_bytes(b"first")
            original = source_fingerprint(media)
            stat = media.stat()
            old_wave = {
                "schema": "moy.asr.waveform.v1", "encoding": "i8-minmax-base64", "data": "AIA=",
                "peaks_per_second": 100, "peak_count": 1, "duration_ms": 10, "source": media_signature(media),
            }
            media.write_bytes(b"other")
            os.utime(media, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            self.assertEqual(media_signature(media), old_wave["source"])
            for reference, proof, override in (
                ("clip.wav", original, Path("clip.wav")),
                ("missing/clip.wav", source_fingerprint(media), None),
            ):
                with self.subTest(reference=reference):
                    project.write_text(json.dumps({
                        "media": reference, "media_metadata": {"source_fingerprint": proof},
                        "waveform": old_wave, "loudness": {"stale": True},
                        "segments": [{"id": "a", "start": 0, "end": 1000, "text": "hello"}],
                    }), encoding="utf8")
                    before = project.read_bytes()
                    with (mock.patch.object(SERVER.quapeaks, "load_self_wave_payload") as load_self,
                          mock.patch.object(SERVER.quapeaks, "load_waveform_payload") as load_wave):
                        state = SERVER.load_state(project, script, override)
                    self.assertEqual(state.media_path, media)
                    self.assertNotIn("waveform", state.project)
                    self.assertNotIn("loudness", state.project)
                    self.assertEqual(state.project["media_metadata"]["source_fingerprint"], proof)
                    self.assertEqual(project.read_bytes(), before)
                    load_self.assert_not_called()
                    load_wave.assert_not_called()

    def test_load_state_reads_quapeaks_waveform_for_runtime_gap_detection(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            media_path = root / "recording.wav"
            media_path.write_bytes(b"media placeholder")
            project_path.write_text(json.dumps({
                "media": str(media_path),
                "media_metadata": {
                    "audio_tracks": [
                        {"audio_index": 0, "stream_index": 1, "default": True},
                        {"audio_index": 1, "stream_index": 2, "default": False},
                    ],
                    "selected_audio_track": 1,
                },
                "segments": [
                    {"id": "s1", "start": 0, "end": 1000, "text": "hello", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello\n", encoding="utf-8")
            waveform = {
                "schema": "moy.asr.waveform.v1",
                "encoding": "i8-minmax-base64",
                "peaks_per_second": 100,
                "peak_count": 1,
                "duration_ms": 10,
                "audio_track": 1,
                "data": "AIA=",
                "source": media_signature(media_path),
            }

            with (
                mock.patch.object(SERVER.quapeaks, "load_self_wave_payload", return_value=waveform) as load_self,
                mock.patch.object(SERVER.quapeaks, "load_waveform_payload") as load_wave,
            ):
                state = SERVER.load_state(project_path, script_path, None)

            self.assertEqual(state.project["waveform"], waveform)
            self.assertTrue(state.payload()["waveform"]["available"])
            load_self.assert_called_once_with(
                media_path.resolve(), audio_track=1, default_audio_track=0,
            )
            load_wave.assert_not_called()

    def test_load_state_falls_back_to_quapeaks_wave_layer(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            media_path = root / "recording.wav"
            media_path.write_bytes(b"media placeholder")
            project_path.write_text(json.dumps({
                "media": str(media_path),
                "segments": [
                    {"id": "s1", "start": 0, "end": 1000, "text": "hello", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello\n", encoding="utf-8")
            waveform = {
                "schema": "moy.asr.waveform.v1",
                "encoding": "i8-minmax-base64",
                "peaks_per_second": 300,
                "peak_count": 1,
                "duration_ms": 10,
                "audio_track": 0,
                "data": "AIA=",
                "source": media_signature(media_path),
            }

            with (
                mock.patch.object(SERVER.quapeaks, "load_self_wave_payload", return_value=None),
                mock.patch.object(SERVER.quapeaks, "load_waveform_payload", return_value=waveform) as load_wave,
            ):
                state = SERVER.load_state(project_path, script_path, None)

            self.assertEqual(state.project["waveform"], waveform)
            load_wave.assert_called_once_with(
                media_path.resolve(), audio_track=0, default_audio_track=0,
            )

    def test_write_project_does_not_persist_runtime_waveform_cache(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            source_path = root / "source.mosp"
            waveform = {
                "schema": "moy.asr.waveform.v1",
                "encoding": "i8-minmax-base64",
                "peaks_per_second": 100,
                "peak_count": 1,
                "duration_ms": 10,
                "data": "AIA=",
            }

            output_path = SERVER.write_project(
                source_path,
                make_project([], project_fields={"waveform": waveform}),
            )

            saved = json.loads(output_path.read_text(encoding="utf-8"))
            self.assertNotIn("waveform", saved)
            self.assertEqual(saved["schema"], PROJECT_SCHEMA)
            self.assertEqual(get_main_track(saved)["segments"], [])

    def test_write_project_rejects_future_schema_without_publishing_output(self) -> None:
        with TemporaryDirectory() as temporary:
            source = Path(temporary) / "source.mosp"
            source.write_text("original\n", encoding="utf-8")
            before = source.read_bytes()
            with self.assertRaises(ValueError):
                SERVER.write_project(source, {"schema": "moy.asr.project.v99", "tracks": []})
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(list(source.parent.iterdir()), [source])

    def test_rendered_page_inlines_gap_core_and_playback_contract(self) -> None:
        page = SERVER.render_page().decode("utf-8")
        self.assertNotIn("/* __GAP_REMOVE_CORE_JS__ */", page)
        self.assertIn("export const AsrGapRemoveCore = (() => {", page)
        self.assertNotIn("window.AsrGapRemoveCore", page)
        self.assertIn("function visibleGapEntries()", page)
        self.assertIn("const source = Array.isArray(gapRemoveConfig?.gaps)", page)
        self.assertIn("const GAP_DISPLAY_LABELS = Object.freeze({", page)
        self.assertIn("静音空隙（自动生成+手动调整）", page)
        self.assertIn("classes.push('protected')", page)
        self.assertIn("if (gap.removed === false) classes.push('restored');", page)
        self.assertIn("const stateText = gap.removed === false ? '空隙（未激活）' : '空隙';", page)
        self.assertIn("function commitGapProvenance(nextProvenance, message = '')", page)
        self.assertIn("const moveGapRemoveProvenance = GAP_REMOVE_CORE.moveGapRemoveProvenance;", page)
        self.assertIn("moveGapRemoveProvenance(\n", page)
        self.assertIn("resizeGapRemoveProvenanceBoundary(\n", page)
        self.assertIn("removeGapRemoveProvenanceRange(", page)
        self.assertIn("appendGapEntries(root, visibleGapEntries());", page)
        self.assertIn("const gap = Number.isInteger(index) ? visibleGapEntries()[index] : null;", page)
        self.assertIn("isPlaying: !player.paused", page)
        self.assertNotIn("isPreviewingGap(gap, now)", page)
        self.assertIn("let waveformMode = 'multi';", page)
        self.assertIn('data-waveform-mode="multi">多行</button>', page)
        self.assertIn("没有可用波形缓存（工程内嵌或媒体旁 .quapeaks）", page)
        self.assertIn("function previewGapAt(timeMs, gap = null)", page)
        self.assertIn("seekTimeline(time, current);", page)
        self.assertIn("if (event.button === 0 && event.altKey)", page)
        # 空隙 tooltip 的禁用提示按平台显示 Alt/Option（源码断言模板字面量）。
        self.assertIn("${ALT_KEY_LABEL}+点击切换禁用", page)
        self.assertIn("toggleCandidateDisabled(line.id, candidate.id)", page)
        self.assertIn("box-shadow: inset 0 0 0 4px rgba(65,174,207,.35);", page)
        self.assertIn("<span class=\"extra\">额外保留</span>", page)
        self.assertNotIn("播放时跳过 gap", page)
        self.assertNotIn("Gap 操作", page)

    def test_timeline_edge_labels_and_select_controls_do_not_overflow_or_close(self) -> None:
        page = SERVER.render_page().decode("utf-8")
        self.assertIn(".time-tick.edge-right span", page)
        self.assertIn("const rulerRight = Math.max(0, width - 1);", page)
        self.assertIn("tick.classList.toggle('edge-right', isEndTick);", page)
        self.assertIn(
            "const control = event.target?.closest?.('button, input[type=\"checkbox\"], input[type=\"radio\"], input[type=\"range\"], audio, video, label');",
            page,
        )
        self.assertNotIn(
            "active?.matches?.('button, input[type=\"checkbox\"], input[type=\"radio\"], input[type=\"range\"], select, audio, video')",
            page,
        )

    def test_candidate_rows_expose_waveform_jump_controls(self) -> None:
        page = SERVER.render_page().decode("utf-8")
        self.assertIn(".candidate-locate-row", page)
        self.assertIn(".candidate-waveform-jump", page)
        self.assertIn("function scrollTimelineToRange(startMs, endMs)", page)
        self.assertIn("button.dataset.action = 'jump-to-waveform';", page)
        self.assertIn("appendCandidateRow(list, row, candidate.start, candidate.end);", page)
        self.assertIn("appendCandidateRow(candidateList, row, candidate.start, candidate.end);", page)

    def test_preview_and_export_return_mawe_project(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            project_path.write_text(json.dumps({
                "media": "",
                "segments": [
                    {"id": "s1", "start": 0, "end": 500, "text": "hello", "items": []},
                    {"id": "s2", "start": 500, "end": 1000, "text": "world", "items": []},
                    {"id": "s3", "start": 1200, "end": 1700, "text": "hello", "items": []},
                    {"id": "s4", "start": 1700, "end": 2200, "text": "world", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello world\n", encoding="utf-8")
            state = SERVER.load_state(project_path, script_path, None)

            with SERVER.AlignmentServer(("127.0.0.1", 0), state) as server:
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                thread.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"
                with urlopen(f"{base}/api/state") as response:
                    state_payload = json.loads(response.read())
                self.assertIn("alignment", state_payload)

                selected = state.alignment["defaultSelection"]
                body = json.dumps({
                    "requestToken": server.request_token,
                    "selectedByLine": selected,
                    "candidateActions": {},
                    "extraActions": {},
                }).encode("utf-8")
                request = Request(
                    f"{base}/api/export",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(request) as response:
                    exported = json.loads(response.read())
                server.shutdown()

            self.assertTrue(exported["ok"])
            output = json.loads(Path(exported["path"]).read_text(encoding="utf-8"))
            self.assertEqual(output["schema"], PROJECT_SCHEMA)
            self.assertEqual(output["gap_remove"]["schema"], "moy.asr.gap_remove.v1")
            self.assertTrue(output["gap_remove"]["skip_playback"])
            self.assertEqual(output["gap_remove"]["operation_mode"], "boundary_drag")
            self.assertEqual(output["gap_remove"]["minimum_ms"], 400)
            self.assertEqual(output["gap_remove"]["threshold_db"], -28)
            self.assertEqual(output["gap_remove"]["hysteresis_db"], 2)
            self.assertEqual(output["gap_remove"]["lead_in_ms"], 120)
            self.assertEqual(output["gap_remove"]["lead_out_ms"], 80)
            self.assertIn("script_alignment", output)
            self.assertTrue(any(segment.get("disabled") is True for segment in get_main_track(output)["segments"]))
            reloaded = SERVER.read_project(Path(exported["path"]))
            self.assertEqual(reloaded["script_alignment"]["schema"], "moy.asr.script_alignment.v1")

    def test_preview_accepts_manual_incomplete_candidate_enable(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            project_path.write_text(json.dumps({
                "media": "",
                "segments": [
                    {"id": "s1", "start": 0, "end": 500, "text": "hello", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello world\n", encoding="utf-8")
            state = SERVER.load_state(project_path, script_path, None)
            candidate = state.alignment["candidatesByLine"][0][0]

            with SERVER.AlignmentServer(("127.0.0.1", 0), state) as server:
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                thread.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"
                body = json.dumps({
                    "requestToken": server.request_token,
                    "selectedByLine": state.alignment["defaultSelection"],
                    "candidateActions": {candidate["id"]: "keep"},
                    "extraActions": {},
                }).encode("utf-8")
                request = Request(
                    f"{base}/api/preview",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(request) as response:
                    preview = json.loads(response.read())
                server.shutdown()

            self.assertTrue(preview["ok"])
            self.assertTrue(preview["selection"]["readyForMediaTrim"])

    def test_launcher_gap_settings_are_used_when_request_omits_gap_state(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            project_path.write_text(json.dumps({
                "media": "",
                "segments": [
                    {"id": "s1", "start": 0, "end": 1000, "text": "hello", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello\n", encoding="utf-8")
            state = SERVER.load_state(
                project_path,
                script_path,
                None,
                {
                    "minimum_ms": 650,
                    "threshold_db": -35,
                    "hysteresis_db": 3.5,
                    "lead_in_ms": 55,
                    "lead_out_ms": 95,
                },
            )

            with SERVER.AlignmentServer(("127.0.0.1", 0), state) as server:
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                thread.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"
                body = json.dumps({
                    "requestToken": server.request_token,
                    "selectedByLine": state.alignment["defaultSelection"],
                    "candidateActions": {},
                    "extraActions": {},
                }).encode("utf-8")
                preview_request = Request(
                    f"{base}/api/preview",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(preview_request) as response:
                    preview = json.loads(response.read())
                export_request = Request(
                    f"{base}/api/export",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(export_request) as response:
                    exported = json.loads(response.read())
                server.shutdown()

            self.assertEqual(preview["gapRemove"]["minimum_ms"], 650)
            self.assertEqual(preview["gapRemove"]["threshold_db"], -35)
            self.assertEqual(preview["gapRemove"]["hysteresis_db"], 3.5)
            self.assertEqual(preview["gapRemove"]["lead_in_ms"], 55)
            self.assertEqual(preview["gapRemove"]["lead_out_ms"], 95)
            output = json.loads(Path(exported["path"]).read_text(encoding="utf-8"))
            self.assertEqual(output["gap_remove"]["minimum_ms"], 650)
            self.assertEqual(output["gap_remove"]["threshold_db"], -35)
            self.assertEqual(output["gap_remove"]["hysteresis_db"], 3.5)
            self.assertEqual(output["gap_remove"]["lead_in_ms"], 55)
            self.assertEqual(output["gap_remove"]["lead_out_ms"], 95)

    def test_preview_accepts_manual_complete_candidate_disable(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            project_path.write_text(json.dumps({
                "media": "",
                "segments": [
                    {"id": "s1", "start": 0, "end": 500, "text": "hello", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello\n", encoding="utf-8")
            state = SERVER.load_state(project_path, script_path, None)
            candidate = state.alignment["candidatesByLine"][0][0]

            with SERVER.AlignmentServer(("127.0.0.1", 0), state) as server:
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                thread.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"
                body = json.dumps({
                    "requestToken": server.request_token,
                    "selectedByLine": state.alignment["defaultSelection"],
                    "candidateActions": {candidate["id"]: "discard"},
                    "extraActions": {},
                }).encode("utf-8")
                request = Request(
                    f"{base}/api/preview",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(request) as response:
                    preview = json.loads(response.read())
                server.shutdown()

            self.assertTrue(preview["ok"])
            self.assertTrue(preview["selection"]["readyForMediaTrim"])
            self.assertEqual(
                preview["selection"]["manuallyDisabledCandidateIds"],
                [candidate["id"]],
            )
            self.assertEqual(
                preview["selection"]["candidateActions"],
                {candidate["id"]: "discard"},
            )

    def test_preview_and_export_preserve_manual_gap_state(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            project_path.write_text(json.dumps({
                "media": "",
                "segments": [
                    {"id": "s1", "start": 0, "end": 500, "text": "hello", "items": []},
                    {"id": "s2", "start": 500, "end": 1000, "text": "world", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello world\n", encoding="utf-8")
            state = SERVER.load_state(project_path, script_path, None)
            gap_remove = {
                "skip_playback": False,
                "operation_mode": "boundary_and_middle",
                "gaps": [
                    {"start": 100, "end": 250, "removed": False},
                    {"start": 200, "end": 300, "removed": False},
                    {"start": 500, "end": 700, "removed": True},
                    {"start": 650, "end": 800, "removed": True},
                ],
            }

            with SERVER.AlignmentServer(("127.0.0.1", 0), state) as server:
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                thread.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"
                body = json.dumps({
                    "requestToken": server.request_token,
                    "selectedByLine": state.alignment["defaultSelection"],
                    "candidateActions": {},
                    "extraActions": {},
                    "gapRemove": gap_remove,
                }).encode("utf-8")
                preview_request = Request(
                    f"{base}/api/preview",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(preview_request) as response:
                    preview = json.loads(response.read())
                export_request = Request(
                    f"{base}/api/export",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(export_request) as response:
                    exported = json.loads(response.read())
                server.shutdown()

            expected_gaps = [
                {"start": 100, "end": 300, "removed": False, "source": "manual", "origins": ["manual"]},
                {"start": 500, "end": 800, "removed": True, "source": "audio_gate", "origins": ["audio_gate"]},
            ]
            self.assertTrue(preview["ok"])
            self.assertEqual(preview["gapRemove"]["skip_playback"], False)
            self.assertEqual(preview["gapRemove"]["operation_mode"], "boundary_and_middle")
            self.assertEqual(preview["gapRanges"], expected_gaps)
            self.assertTrue(exported["ok"])
            output = json.loads(Path(exported["path"]).read_text(encoding="utf-8"))
            self.assertEqual(output["gap_remove"]["skip_playback"], False)
            self.assertEqual(output["gap_remove"]["operation_mode"], "boundary_and_middle")
            self.assertEqual(output["gap_remove"]["gaps"], expected_gaps)
            provenance = output["gap_remove"]["provenance"]
            self.assertEqual(provenance["legacy"], [])
            self.assertEqual(
                [(item["start"], item["end"], item["removed"])
                for item in provenance["sources"]["audio_gate"]],
                [(500, 800, True)],
            )
            self.assertEqual(
                [(item["start"], item["end"], item["removed"])
                for item in provenance["manual_overrides"]],
                [(100, 300, False)],
            )

    def test_export_rejects_requests_without_the_page_token(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            project_path.write_text(json.dumps({
                "media": "",
                "segments": [
                    {"id": "s1", "start": 0, "end": 500, "text": "hello", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello\n", encoding="utf-8")
            state = SERVER.load_state(project_path, script_path, None)

            with SERVER.AlignmentServer(("127.0.0.1", 0), state) as server:
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                thread.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"
                body = json.dumps({
                    "selectedByLine": state.alignment["defaultSelection"],
                    "candidateActions": {},
                    "extraActions": {},
                }).encode("utf-8")
                request = Request(
                    f"{base}/api/export",
                    data=body,
                    headers={"Content-Type": "text/plain"},
                    method="POST",
                )
                with self.assertRaises(HTTPError) as context:
                    urlopen(request)
                server.shutdown()

            self.assertEqual(context.exception.code, 403)
            self.assertFalse((root / "source.aligned.mosp").exists())

    def test_preview_rejects_requests_without_the_page_token(self) -> None:
        with TemporaryDirectory() as temporary:
            root = Path(temporary)
            project_path = root / "source.mosp"
            script_path = root / "script.txt"
            project_path.write_text(json.dumps({
                "media": "",
                "segments": [
                    {"id": "s1", "start": 0, "end": 500, "text": "hello", "items": []},
                ],
            }), encoding="utf-8")
            script_path.write_text("hello\n", encoding="utf-8")
            state = SERVER.load_state(project_path, script_path, None)

            with SERVER.AlignmentServer(("127.0.0.1", 0), state) as server:
                thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
                thread.start()
                base = f"http://127.0.0.1:{server.server_address[1]}"
                body = json.dumps({
                    "selectedByLine": state.alignment["defaultSelection"],
                    "candidateActions": {},
                    "extraActions": {},
                }).encode("utf-8")
                request = Request(
                    f"{base}/api/preview",
                    data=body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(HTTPError) as context:
                    urlopen(request)
                server.shutdown()

            self.assertEqual(context.exception.code, 403)


if __name__ == "__main__":
    unittest.main()
