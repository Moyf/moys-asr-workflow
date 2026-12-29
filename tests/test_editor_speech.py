import shutil
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import Mock, patch

from maw.editor_speech import recognition_models, run_speech_range
from maw.gui_workflow import TranscriptionRequest, TranscriptionResult
from maw.project_io import serialize_mosp
from maw.project_tracks import make_project


class EditorSpeechTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.media = self.folder / "source.wav"
        with wave.open(str(self.media), "wb") as output:
            output.setnchannels(1)
            output.setsampwidth(2)
            output.setframerate(16000)
            output.writeframes(b"\0\0" * 16000 + b"\x11\x11" * 16000 + b"\0\0" * 16000)
        self.payload = {**recognition_models()[0], "ffmpegPath": shutil.which("ffmpeg"), "confirmed": True,
                        "startMs": 1000, "endMs": 2000, "audioTrack": 0, "mediaPath": str(self.media),
                        "hotwords": "菲林", "checkBinding": Mock()}

    def call(self, **options):
        return run_speech_range(self.folder / "empty", {**self.payload, **options}, Mock(), lambda: False)

    def test_models_and_invalid_ranges(self):
        self.assertFalse(any("apiKey" in entry or entry["providerId"] == "deepseek" for entry in recognition_models()))
        with patch("maw.editor_speech._extract") as extract:
            for args in ({"startMs": True}, {"startMs": -1}, {"startMs": 2001}, {"endMs": 1000},
                         {"confirmed": 1}, {"hotwords": "x" * 4097}):
                with self.assertRaises(ValueError):
                    self.call(**args)
            extract.assert_not_called()

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg required")
    def test_only_selected_audio_reaches_asr_and_words_return_to_source_ms(self):
        paths = []

        def settings(provider, model, env, *, media, output, terms):
            self.assertEqual(terms, ["菲林"])
            return TranscriptionRequest(media, output)

        def transcribe(request, *, cancel_event, managed_workspace):
            self.assertFalse(cancel_event.is_set())
            self.assertNotEqual(request.media_path, self.media)
            paths.append(request.media_path)
            with wave.open(str(request.media_path), "rb") as clip:
                self.assertEqual(clip.getnframes(), 16000)
                self.assertEqual(clip.readframes(16000), b"\x11\x11" * 16000)
            path = managed_workspace / "result.mosp"
            project = make_project([{"id": "c0", "start": 50, "end": 1080, "text": "菲林",
                                     "items": [{"text": "菲", "start": 50, "end": 330},
                                               {"text": "林", "start": 330, "end": 1060}]}],
                                   project_fields={"media": "selection.wav"})
            path.write_text(serialize_mosp(project), encoding="utf-8")
            return TranscriptionResult(request.srt_path, path, None)

        with patch("maw.gui_web.saved_recognition_request", side_effect=settings), \
                patch("maw.editor_speech.run_transcription", side_effect=transcribe):
            result = self.call()
        self.assertEqual(result["segments"], [{"start": 1050, "end": 2000, "text": "菲林",
                                              "items": [{"start": 1050, "end": 1330, "text": "菲"},
                                                        {"start": 1330, "end": 2000, "text": "林"}]}])
        self.assertFalse(paths[0].exists())

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg required")
    def test_alignment_uses_the_selected_audio_channel_and_preserves_source_time(self):
        from maw.timestamp_alignment import TimedToken, TimestampAlignmentRequest, run_timestamp_alignment

        # First stream is silent. The second contains a distinctive middle second.
        both = self.folder / "tracks.mka"
        subprocess.run([self.payload["ffmpegPath"], "-nostdin", "-v", "error", "-i", str(self.media),
                        "-filter_complex", "[0:a]volume=0[silence]", "-map", "[silence]", "-map", "0:a",
                        "-c:a", "pcm_s16le", str(both)], check=True, timeout=12)
        path = self.folder / "source.mosp"
        original = make_project([{"id": "spoken", "start": 1000, "end": 2000, "text": "测试"}],
                                project_fields={"media": both.name, "media_metadata": {"selected_audio_track": 1}})
        path.write_text(serialize_mosp(original), encoding="utf-8")
        samples = []

        def align(audio, text, **kwargs):
            with wave.open(str(audio), "rb") as stream:
                samples.append(stream.readframes(16000))
            return [TimedToken(text, 0, 1000)]

        with patch("maw.timestamp_alignment.create_alignment_backend", return_value=Mock(align=align)):
            _, report = run_timestamp_alignment(TimestampAlignmentRequest(
                project_path=path, srt_path=None, media_path=both, model_id="qwen3-forced-aligner-0.6b", output_mode="json",
            ), ffmpeg_path=self.payload["ffmpegPath"])
        self.assertEqual(report.aligned_segments, 1)
        self.assertEqual(samples, [b"\x11\x11" * 16000])

    def test_stale_media_during_extraction_stops_upload(self):
        check = Mock(side_effect=[None, ValueError("stale")])
        with patch("maw.editor_speech._extract"), patch("maw.editor_speech.run_transcription") as asr:
            with self.assertRaisesRegex(ValueError, "stale"):
                self.call(checkBinding=check)
            asr.assert_not_called()
