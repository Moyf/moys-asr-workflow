from __future__ import annotations

import array
import hashlib
import http.client
import json
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock
from urllib.parse import urlencode

from maw import preview_audio
from tests.test_local_editor_server import server_editor


@unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "needs FFmpeg and FFprobe")
class PreviewAudioTests(unittest.TestCase):
    def setUp(self):
        self.temp = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(self.temp)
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

    def test_audio_only_keeps_selected_track_and_waveform_can_be_disabled(self):
        audio = self.root / "multi-audio.m4a"
        self.ffmpeg("-i", str(self.media), "-map", "0:a", "-c", "copy", str(audio))
        project = server_editor.ServerProject({}, self.project.json_path, audio, None, [], source_media_path=audio)
        self.server.no_waveform = True
        with self.server.settings_lock:
            self.server._bind_project_locked(project)
        self.binding = self.read_binding()
        job = self.wait(self.submit(1))
        self.assertIsNone(self.request("GET", job["waveformUrl"])[2]["waveform"])
        # Reproduce hosts whose MIME database maps the generated .m4a to LATM.
        with mock.patch.object(server_editor.mimetypes, "guess_type", return_value=("audio/mp4a-latm", None)):
            status, headers, payload = self.request("GET", job["mediaUrl"], raw=True)
            self.assertEqual(status, 200)
            self.assertEqual(headers["Content-Type"], "audio/mp4")
            status, headers, body = self.request("HEAD", job["mediaUrl"], raw=True)
            self.assertEqual((status, headers["Content-Type"], headers["Content-Length"], body),
                             (200, "audio/mp4", str(len(payload)), b""))
            status, headers, body = self.request("GET", job["mediaUrl"], headers={"Range": "bytes=0-63"}, raw=True)
            self.assertEqual((status, headers["Content-Type"], headers["Content-Range"], body),
                             (206, "audio/mp4", f"bytes 0-63/{len(payload)}", payload[:64]))
        variant = self.root / "switched.m4a"
        variant.write_bytes(payload)
        info = json.loads(subprocess.check_output(
            ["ffprobe", "-v", "error", "-show_entries", "format=format_name:stream=codec_type,codec_name",
             "-of", "json", str(variant)], timeout=20,
        ))
        self.assertIn("mp4", info["format"]["format_name"].split(","))
        self.assertEqual(info["streams"], [{"codec_name": "aac", "codec_type": "audio"}])
        self.assertTrue(self.ffmpeg("-i", str(variant), "-map", "0:a:0", "-f", "s16le", "-"))
        # Disappearing source cannot leave a stale preview available.
        audio.unlink()
        self.assertEqual(self.request("GET", job["mediaUrl"], raw=True)[0], 409)
