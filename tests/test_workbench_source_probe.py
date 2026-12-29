"""Read-only export preflight must not interpret attached pictures as video."""

from __future__ import annotations

import json
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch

from tests.test_burn_video_export import server_editor


class WorkbenchSourceProbeTests(unittest.TestCase):
    VIDEO = {"codec_type": "video", "width": 192, "height": 108, "avg_frame_rate": "30000/1001",
             "r_frame_rate": "30000/1001", "disposition": {"attached_pic": 0}}
    AUDIO = {"codec_type": "audio", "channels": 1, "sample_rate": "44100"}

    def probe(self, streams, **tags):
        payload = {"format": {"duration": "4.004", "tags": tags}, "streams": streams}
        with patch.object(server_editor.subprocess, "run", return_value=subprocess.CompletedProcess(
            [], 0, stdout=json.dumps(payload),
        )) as run:
            result = server_editor.probe_workbench_source(Path("fixture.mp4"), Path("ffprobe"))
        self.assertEqual(run.call_args.kwargs["timeout"], 10)
        return result

    def test_single_stream_uses_exact_rate_and_does_not_claim_cfr(self):
        observed = self.probe([self.VIDEO, self.AUDIO, {**self.AUDIO, "sample_rate": "48000"}])
        self.assertEqual(observed["durationMs"], 4004)
        self.assertEqual(observed["mediaMetadata"]["video_fps_ratio"], "30000/1001")
        self.assertEqual(observed["mediaMetadata"]["audio_tracks"], [
            {"audio_index": 0, "channels": 1, "sample_rate": 44100},
            {"audio_index": 1, "channels": 1, "sample_rate": 48000},
        ])
        self.assertEqual(observed["rateEvidence"], "cadence-not-verified")
        self.assertFalse(observed["nonzeroTimecode"])

    def test_ambiguous_cadence_and_nonzero_camera_timecode_are_distinct(self):
        observed = self.probe([{**self.VIDEO, "avg_frame_rate": "9000/499"}], timecode="01:00:00;00")
        self.assertEqual(observed["rateEvidence"], "rates-disagree")
        self.assertTrue(observed["nonzeroTimecode"])

    def test_audio_only_attached_picture_or_multiple_videos_are_never_treated_as_single(self):
        for streams in ([self.AUDIO],
                        [self.AUDIO, {**self.VIDEO, "disposition": {"attached_pic": 1}}],
                        [self.VIDEO, self.VIDEO],
                        [{**self.VIDEO, "disposition": None}]):
            with self.subTest(streams=streams), self.assertRaisesRegex(server_editor.WorkbenchMediaProbeError, "not-single-video"):
                self.probe(streams)


if __name__ == "__main__":
    unittest.main()
