from __future__ import annotations

import array
import base64
import hashlib
import http.client
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import urlencode

from maw import mopeaks, preview_audio, quapeaks, thumbnail_cache, waveform
from maw.media_identity import source_fingerprint
from maw.project_io import INLINE_CACHE_KEYS, write_mosp
from maw.media_export_audio import rebuild_gap_removed_audio
from tests.test_local_editor_server import _write_reapeaks_for, server_editor


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs FFmpeg and FFprobe")
class PreviewAudioTests(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(self.temp).resolve()
        self.media = self.root / "two-tracks.mp4"
        self.ffmpeg(
            "-f", "lavfi", "-i", "testsrc2=size=96x64:rate=12:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2",
            "-itsoffset", "0.25", "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1.5",
            "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "libx264", "-c:a", "aac",
            "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=zho",
            "-disposition:a:0", "default", "-disposition:a:1", "0", str(self.media),
        )
        self.project = server_editor.ServerProject({}, self.root / "two-tracks.mosp", self.media, None, [],
                                                  source_media_path=self.media, audio_track=1, default_audio_track=0)
        self.server = server_editor.EditorServer(("127.0.0.1", 0), self.project, defer_reapeaks=False)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.thread.join, 4)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_address[1]
        self.binding = self.read_binding()
        self.header = {"X-MAW-Request-Token": self.server.request_token}
        self.source_digest = hashlib.sha256(self.media.read_bytes()).digest()

    @staticmethod
    def ffmpeg(*args):
        return subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", *args],
                              capture_output=True, timeout=20, check=True).stdout

    def read_binding(self):
        state = self.server.project_binding_payload()
        return {key: state[key] for key in ("bindingGeneration", "sourceMediaId")}

    def request(self, method, target, payload=None, *, headers=None, raw=False):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        request_headers = self.header.copy() if headers is None else headers.copy()
        body = json.dumps(payload) if payload is not None else None
        if body is not None:
            request_headers["Content-Type"] = "application/json"
        try:
            conn.request(method, target, body=body, headers=request_headers)
            response = conn.getresponse()
            read = response.read()
            return response.status, dict(response.getheaders()), read if raw else json.loads(read)
        finally:
            conn.close()

    def submit(self, track):
        status, _, job = self.request("POST", preview_audio.PREVIEW_AUDIO_URL, {**self.binding, "audioTrack": track})
        self.assertEqual(status, 200, job)
        return job

    def wait(self, job):
        until = time.monotonic() + 10
        while job["status"] == "pending" and time.monotonic() < until:
            time.sleep(0.025)
            status, _, job = self.request("GET", f'{preview_audio.PREVIEW_AUDIO_URL}/{job["jobId"]}')
            self.assertEqual(status, 200, job)
        self.assertEqual(job["status"], "ready", job)
        return job

    def test_real_flv_never_uses_the_other_same_named_mp4_and_rejects_later_replacement(self):
        # Source only contains the second 880 Hz track. Its neighbour has a
        # 440 Hz default and should be untouched even on repeated opens.
        source = self.media.with_suffix(".flv")
        self.ffmpeg("-i", str(self.media), "-map", "0:v:0", "-map", "0:a:1", "-c", "copy", str(source))
        project = self.project.json_path
        body = json.dumps({"media": source.name, "segments": []}).encode()
        project.write_bytes(body)

        def load():
            return server_editor.load_project(project, None, str(self.root), no_waveform=True, peaks_per_second=100)

        loaded = load()
        self.assertEqual(loaded.source_media_path, source)
        self.assertNotEqual(loaded.media_path, self.media)
        self.assertEqual(load().media_path, loaded.media_path)
        self.assertEqual(hashlib.sha256(self.media.read_bytes()).digest(), self.source_digest)
        self.assertEqual(project.read_bytes(), body)
        pcm = self.ffmpeg("-i", str(loaded.media_path), "-ss", "0.5", "-t", "0.5", "-f", "s16le", "-")
        samples = array.array("h", pcm)
        self.assertAlmostEqual(sum(a <= 0 < b for a, b in zip(samples, samples[1:])), 440, delta=5)
        with self.server.settings_lock:
            self.server._bind_project_locked(loaded)
        binding = self.read_binding()
        self.assertEqual(self.server.gap_removed_media_source_snapshot(binding).path, source)
        source.write_bytes(b"different recording")
        with self.assertRaises(server_editor.ProjectBindingChangedError):
            self.server.gap_removed_media_source_snapshot(binding)
        self.assertEqual(self.request("GET", "/media", raw=True)[0], 409)
        self.assertEqual(self.request("POST", preview_audio.PREVIEW_AUDIO_URL, dict(binding, audioTrack=0))[0], 409)

    def test_preview_remuxes_selected_sound_without_writing_project_or_changing_video(self):
        self.assertFalse(self.server.preview_audio.jobs)
        status, _, index = self.request("GET", f"{preview_audio.PREVIEW_AUDIO_URL}?{urlencode(self.binding)}")
        self.assertEqual(status, 200)
        self.assertEqual(index["defaultTrack"], 0)
        self.assertEqual([(t["index"], t["language"]) for t in index["tracks"]], [(0, "eng"), (1, "zho")])
        job = self.wait(self.submit(1))
        self.assertEqual(self.submit(1)["jobId"], job["jobId"], "a cached variant is reused")
        self.assertEqual(self.request("GET", job["waveformUrl"])[2]["waveform"]["audio_track"], 1)
        status, headers, expected_head = self.request("GET", job["mediaUrl"], headers={"Range": "bytes=0-63"}, raw=True)
        self.assertEqual((status, len(expected_head), headers["Accept-Ranges"]), (206, 64, "bytes"))
        self.assertEqual(headers["Cross-Origin-Resource-Policy"], "same-origin")
        status, _, preview_bytes = self.request("GET", job["mediaUrl"], headers={}, raw=True)
        self.assertEqual(status, 200)
        self.assertEqual(preview_bytes[:64], expected_head)
        out = self.root / "preview.mp4"
        out.write_bytes(preview_bytes)
        self.assertEqual(
            self.ffmpeg("-i", str(out), "-map", "0:v:0", "-f", "framemd5", "-"),
            self.ffmpeg("-i", str(self.media), "-map", "0:v:0", "-f", "framemd5", "-"),
        )
        # Check both the selected tone and the original onset delay. Resampling
        # pads beginning silence so playback and peaks share the same clock.
        pcm = self.ffmpeg("-i", str(out), "-map", "0:a:0", "-c:a", "pcm_s16le", "-f", "s16le", "-")
        samples = array.array("h", pcm)
        self.assertLess(max(abs(x) for x in samples[:7200]), 128)
        self.assertGreaterEqual(len(samples), 96000)
        self.assertLess(max(abs(x) for x in samples[-2400:]), 128)
        second = samples[24000:48000]
        crossing = sum(a <= 0 < b for a, b in zip(second, second[1:]))
        self.assertTrue(430 < crossing < 450, f"expected ~440 crossings in a half-second at 880 Hz, got {crossing}")
        # Alternate previews do not change the default player URL or the
        # originally selected project/export track.
        self.assertEqual(self.request("GET", "/media", headers={}, raw=True)[2], self.media.read_bytes())
        self.assertEqual(self.server.project.audio_track, 1)
        self.assertFalse(self.project.json_path.exists())
        self.assertEqual(hashlib.sha256(self.media.read_bytes()).digest(), self.source_digest)

    def test_binding_security_range_pins_and_cache_limit(self):
        route = preview_audio.PREVIEW_AUDIO_URL
        req = dict(self.binding, audioTrack=1)
        self.assertEqual(self.request("POST", route, req, headers={})[0], 403)
        self.assertEqual(self.request("POST", route, {**req, "path": "another-file"})[0], 400)
        self.assertEqual(self.request("POST", route, dict(req, audioTrack=True))[0], 400)
        self.assertEqual(self.request("POST", route, dict(req, audioTrack=2))[0], 400)
        self.assertEqual(self.request("GET", "/media?previewAudio=", raw=True)[0], 404)
        with mock.patch.object(preview_audio, "MAX_VARIANTS", 1):
            job = self.wait(self.submit(1))
            self.assertEqual(self.request("POST", route, dict(req, audioTrack=0))[0], 503)
            self.assertEqual(self.request("GET", job["mediaUrl"], headers={"Range": "bytes=13-28"}, raw=True)[0], 206)
            self.assertEqual(self.request("GET", job["mediaUrl"], headers={"Origin": "https://other.invalid"}, raw=True)[0], 403)
            # A Range sender holds a reader lease. Rebind invalidates URL
            # immediately but releases its temp file after the admitted read.
            with self.server.preview_audio.media(job["jobId"]) as asset:
                with self.server.settings_lock:
                    self.server._bind_project_locked(self.project)
                self.assertTrue(asset.is_file())
                self.assertEqual(self.request("GET", job["mediaUrl"], raw=True)[0], 404)
                self.assertEqual(self.request("POST", route, req)[0], 409)
            self.assertFalse(asset.exists())

    def test_over_budget_job_does_not_publish_truncated_media(self):
        with mock.patch.object(preview_audio, "MAX_CACHE_BYTES", 4096):
            job = self.submit(1)
            until = time.monotonic() + 10
            while job["status"] == "pending" and time.monotonic() < until:
                time.sleep(0.025)
                status, _, job = self.request("GET", f'{preview_audio.PREVIEW_AUDIO_URL}/{job["jobId"]}')
                self.assertEqual(status, 200, job)
            self.assertEqual(job["status"], "failed", job)
            self.assertIn("缓存空间", job["error"])
            self.assertNotIn("mediaUrl", job)
            self.assertEqual(self.request("GET", f'/media?previewAudio={job["jobId"]}', raw=True)[0], 404)

    def test_relink_with_original_mtime_keeps_old_peaks_out_of_scan_and_export(self):
        source = self.root / "同名原片.wav"
        project = self.root / "relink.mosp"

        def recording(path, start):
            self.ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=8",
                        "-af", f"volume=0:enable='between(t,{start},{start + 1})'", "-c:a", "pcm_s16le", str(path))

        def load(explicit=False, remember=False, defer=False):
            return server_editor.load_project(
                project, str(source) if explicit else None, str(self.root), no_waveform=False,
                peaks_per_second=100, remember_media=remember, defer_waveform=defer, load_reapeaks=not defer,
            )

        recording(source, 1)
        previous = source.stat()
        first = source.read_bytes()
        old_signature = thumbnail_cache.source_signature(source)
        old_identity = source_fingerprint(source)
        old_peaks = waveform.extract_waveform(source, peaks_per_second=100)
        mo = mopeaks.save_mopeaks(old_peaks, source)
        container = quapeaks.generate_for_media(source, self_peaks=quapeaks.self_peaks_from_payload(old_peaks))
        self.assertIsNotNone(container)
        sidecars = {p: p.read_bytes() for p in (mo, container, _write_reapeaks_for(source))}
        write_mosp(project, {"segments": [{"start": 1100, "end": 1900, "text": "保留我的调整"}],
                             "media_metadata": {"selected_audio_track": 0}}, media_path=source)
        raw = json.loads(project.read_bytes())
        raw.update(waveform=old_peaks, waveform_reapeaks=old_peaks, spectral={"old": True},
                   loudness={"old": True}, vendor_note={"keep": True})
        project.write_text(json.dumps(raw), encoding="utf-8")
        original = project.read_bytes()
        second = self.root / "candidate.wav"
        recording(second, 5)
        replacement = second.read_bytes()
        self.assertEqual(len(first), len(replacement))
        for offset in (0, (len(first) - 65536) // 2, len(first) - 65536):
            self.assertEqual(first[offset:offset + 65536], replacement[offset:offset + 65536])
        source.write_bytes(replacement)
        os.utime(source, ns=(previous.st_atime_ns, previous.st_mtime_ns))
        self.assertNotEqual(old_signature, thumbnail_cache.source_signature(source))
        self.assertNotEqual(source_fingerprint(source), old_identity)
        self.assertTrue(waveform.waveform_matches_media(old_peaks, source, audio_track=0))
        with self.assertRaises(server_editor.MediaResolutionError):
            load()
        expected = waveform.extract_waveform(source, peaks_per_second=100)
        self.assertNotEqual(expected["data"], old_peaks["data"])
        temporary = load(explicit=True)
        self.assertEqual(temporary.data["waveform"]["data"], expected["data"])
        self.assertEqual(project.read_bytes(), original)
        self.assertEqual({p: p.read_bytes() for p in sidecars}, sidecars)
        load(explicit=True, remember=True)
        saved = json.loads(project.read_bytes())
        self.assertEqual(saved["tracks"], raw["tracks"])
        self.assertEqual(saved["vendor_note"], raw["vendor_note"])
        self.assertEqual(project.with_suffix(".mosp.bak").read_bytes(), original)
        self.assertFalse(set(INLINE_CACHE_KEYS) & saved.keys())
        self.assertEqual(saved["media_metadata"]["source_fingerprint"], source_fingerprint(source))
        self.assertEqual(saved["media_metadata"]["cache_policy"], "content-v1")
        reopened = load()
        self.assertEqual(reopened.data["waveform"]["data"], expected["data"])
        self.assertFalse({"waveform_reapeaks", "spectral", "loudness"} & reopened.data.keys())
        deferred = load(defer=True)
        self.assertTrue(deferred.waveform_pending)
        with server_editor.EditorServer(("127.0.0.1", 0), deferred, defer_reapeaks=True) as worker:
            worker._load_deferred_reapeaks(deferred, worker.reapeaks_generation)
            result = worker.project.data
            self.assertFalse({"waveform_reapeaks", "spectral", "loudness"} & result.keys())
            self.assertEqual(result["waveform"]["data"], expected["data"])
            peaks = array.array("b", base64.b64decode(result["waveform"]["data"]))
            self.assertTrue(any(peaks[2 * 120:2 * 180]))
            self.assertFalse(any(peaks[2 * 520:2 * 580]))
            snapshot = worker.gap_removed_media_source_snapshot(
                dict(worker.project_binding_payload(), selectedAudioTrack=0))
            output = rebuild_gap_removed_audio(
                snapshot.path, [(1200, 1800)], self.root / "relinked.wav", ffmpeg_path=Path(shutil.which("ffmpeg")),
                ffprobe_path=Path(shutil.which("ffprobe")), audio_track=snapshot.audio_track,
            )
        pcm = array.array("h", self.ffmpeg("-i", str(output), "-map", "0:a:0", "-f", "s16le", "-"))
        self.assertAlmostEqual(sum(a <= 0 < b for a, b in zip(pcm, pcm[1:])), 440 * .6, delta=5)
        self.assertEqual({p: p.read_bytes() for p in sidecars}, sidecars)

    def test_audio_only_keeps_selected_track_and_waveform_can_be_disabled(self):
        audio = self.root / "multi-audio.m4a"
        self.ffmpeg("-i", str(self.media), "-map", "0:a", "-c", "copy", str(audio))
        data = {"media": audio.name, "media_metadata": {"selected_audio_track": 0}}
        project = server_editor.ServerProject(data, self.project.json_path, audio, None, [], source_media_path=audio)
        self.server.no_waveform = True
        with self.server.settings_lock:
            self.server._bind_project_locked(project)
        self.binding = self.read_binding()

        def export(filename):
            source = self.server.gap_removed_media_source_snapshot(dict(self.binding, selectedAudioTrack=0))
            self.assertEqual((source.path, source.audio_track), (audio, 0))
            output = rebuild_gap_removed_audio(
                source.path, [(300, 1200)], self.root / filename, ffmpeg_path=Path(shutil.which("ffmpeg")),
                ffprobe_path=Path(shutil.which("ffprobe")), audio_track=source.audio_track,
            )
            return self.ffmpeg("-i", str(output), "-map", "0:a:0", "-f", "s16le", "-")

        original = export("before.wav")
        job = self.wait(self.submit(1))
        self.assertEqual(export("after.wav"), original)
        samples = array.array("h", original)
        crossings = sum(a <= 0 < b for a, b in zip(samples, samples[1:]))
        self.assertAlmostEqual(crossings, 440 * 0.9, delta=6)
        self.assertIsNone(self.request("GET", job["waveformUrl"])[2]["waveform"])
        status, headers, payload = self.request("GET", job["mediaUrl"], raw=True)
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "audio/mp4")
        variant = self.root / "switched.m4a"
        variant.write_bytes(payload)
        self.assertTrue(self.ffmpeg("-i", str(variant), "-map", "0:a:0", "-f", "s16le", "-"))
        # Disappearing source cannot leave a stale preview available.
        audio.unlink()
        self.assertEqual(self.request("GET", job["mediaUrl"], raw=True)[0], 409)
