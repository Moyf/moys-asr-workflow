from __future__ import annotations

import hashlib
import json
import mmap
import os
import struct
import subprocess
import tempfile
import time
import unittest
import wave
from pathlib import Path
from unittest import mock

from maw import output_naming
from maw.media import (
    MediaConversionError,
    MediaStatus,
    _media_stem,
    convert_media_for_browser,
    probe_audio_tracks,
    probe_video_fps,
    read_bwf_time_reference,
    resolve_project_media,
)
from maw.media_identity import BLOCK_SIZE, file_revision, source_fingerprint


def _patch_shared_maw() -> mock.patch:
    """固定输出目录开关，避免默认转换路径依赖开发者机器的 .env。"""
    return mock.patch.object(output_naming, "subfolder_prefs", return_value=(False, False))


def _write_bwf_wav(path: Path, sample_rate: int, time_reference_samples: int) -> None:
    fmt = struct.pack('<HHIIHH', 1, 1, sample_rate, sample_rate * 2, 2, 16)
    bext = bytearray(346)
    bext[338:346] = struct.pack('<II', time_reference_samples & 0xFFFFFFFF, time_reference_samples >> 32)
    data = bytes(4)
    chunks = (
        b'fmt ' + struct.pack('<I', len(fmt)) + fmt
        + b'bext' + struct.pack('<I', len(bext)) + bext
        + b'data' + struct.pack('<I', len(data)) + data
    )
    path.write_bytes(b'RIFF' + struct.pack('<I', 4 + len(chunks)) + b'WAVE' + chunks)


class MediaResolutionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name).resolve()
        self.project = self.root / "take.qwen3-asr-api.mosp"

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_legacy_browser_sample_does_not_grant_v2_source_association(self) -> None:
        candidate = self.root / "same.wav"
        candidate.write_bytes(b"new recording")
        self.project.with_suffix(".wav").write_bytes(b"other recording")
        for reference in (None, {}, {"needs_relink": True}, {"name": candidate.name, "size": 12}):
            data = {"browser_media_reference": reference, "media": candidate.name}
            for preflight in (True, False):
                with self.subTest(reference=reference, preflight=preflight):
                    found = resolve_project_media(self.project, data, preflight=preflight)
                    self.assertFalse(found.loadable)
                    self.assertIn(candidate, found.candidates)
                    explicit = resolve_project_media(self.project, data, str(candidate), preflight=preflight)
                    self.assertEqual(explicit.resolved_path, candidate)

    def test_equal_sample_and_restored_mtime_never_authorize_other_bytes(self) -> None:
        path = self.root / "same.mp4"
        content = bytearray(BLOCK_SIZE * 2 + 463)
        path.write_bytes(content)
        original = path.stat()
        first = source_fingerprint(path)

        def sample():
            digest = hashlib.sha256(len(content).to_bytes(8, "big"))
            for offset in (0, (len(content) - 65536) // 2, len(content) - 65536):
                digest.update(content[offset:offset + 65536])
            return "sample-v1:" + digest.hexdigest()

        weak = sample()
        project = {"media": path.name, "media_metadata": {"source_fingerprint": weak}}
        self.assertFalse(resolve_project_media(self.project, project).loadable)
        # Same inode + basename + length + timestamps + three former sample
        # slices. Only a non-sampled region of the first block is different.
        content[172923] = 65
        path.write_bytes(content)
        os.utime(path, ns=(original.st_atime_ns, original.st_mtime_ns))
        self.assertEqual(sample(), weak)
        self.assertNotEqual(source_fingerprint(path), first)
        for reference in (path.name, "other/" + path.name, "C:/foreign/" + path.name):
            for evidence in (weak, first):
                project = {"media": reference, "media_metadata": {"source_fingerprint": evidence}}
                result = resolve_project_media(self.project, project)
                self.assertFalse(result.loadable)
                self.assertIn(path, result.candidates)
                self.assertEqual(resolve_project_media(self.project, project, str(path)).resolved_path, path)

    def test_full_verification_is_bounded_cancellable_and_never_caches_partial_blocks(self) -> None:
        path = self.root / "same.mp4"
        content = bytes(2 * BLOCK_SIZE + 117)
        path.write_bytes(content)
        digest = hashlib.sha256(len(content).to_bytes(8, "big"))
        for i in range(0, len(content), BLOCK_SIZE):
            digest.update(hashlib.sha256(content[i:i + BLOCK_SIZE]).digest())
        expected = "content-v1:" + digest.hexdigest()
        project = {"media": path.name, "media_metadata": {"source_fingerprint": expected}}
        with mock.patch("maw.media.source_fingerprint", side_effect=AssertionError("Launcher did heavy I/O")):
            preflight = resolve_project_media(self.project, project, preflight=True)
        self.assertEqual(preflight.status, MediaStatus.VERIFICATION_NEEDED)
        self.assertFalse(preflight.loadable)

        def cancel(percent):
            if percent > 0:
                raise RuntimeError("cancel")

        with self.assertRaisesRegex(RuntimeError, "cancel"):
            resolve_project_media(self.project, project, progress=cancel)
        events = []
        # Exercise cache hits once the source's change timestamp has settled.
        with mock.patch("time.time_ns", return_value=time.time_ns() + 5_000_000_000):
            self.assertEqual(source_fingerprint(path, progress=events.append), expected)
            self.assertEqual(len(events), 4)
            self.assertEqual((events[0], events[-1]), (0, 100))
            self.assertEqual(events, sorted(events))
            events.clear()
            self.assertTrue(resolve_project_media(self.project, project, progress=events.append).loadable)
        stamp = file_revision(path)
        if stamp[0] and stamp[1] and stamp[-1] and not path.drive.startswith("\\\\"):
            self.assertEqual(events, [])
        with mock.patch("maw.media_identity._change_time", return_value=0):
            events.clear()
            self.assertEqual(source_fingerprint(path, progress=events.append), expected)
            self.assertEqual(len(events), 4)

    def test_two_writes_in_one_filesystem_tick_do_not_share_cached_identity(self) -> None:
        clip = self.root / "fresh.mp4"
        clip.write_bytes(b"one")
        now = time.time_ns()
        change = now // 100 + 116444736000000000 if os.name == "nt" else now
        stamp = (1, 2, 3, now, change)
        if os.name == "nt":
            stamp += (1234,)
            self.enterContext(mock.patch("maw.media_identity._windows_usn", return_value=1234))
        with mock.patch("maw.media_identity._revision", return_value=stamp):
            with mock.patch("time.time_ns", return_value=now):
                first = source_fingerprint(clip)
                clip.write_bytes(b"two")
                second = source_fingerprint(clip)
            with mock.patch("time.time_ns", return_value=now + 5_000_000_000):
                self.assertNotEqual(first, second)
                self.assertEqual(source_fingerprint(clip), second)

    def test_equal_timestamps_without_a_windows_journal_cannot_authorize_other_bytes(self) -> None:
        path = self.root / "clip.wav"
        path.write_bytes(b"first")
        # A Windows volume without a USN reports zero even for a valid file.
        stamp = (*file_revision(path)[:5], 0)
        with mock.patch("maw.media_identity._revision", return_value=stamp):
            proof = source_fingerprint(path)
            self.assertIsNotNone(proof)
            path.write_bytes(b"other")
            project = {"media": path.name, "media_metadata": {"source_fingerprint": proof}}
            self.assertFalse(resolve_project_media(self.project, project).loadable)
            self.assertIsNotNone(source_fingerprint(path))

    def test_mapped_overwrite_requires_relink_even_outside_the_sampled_regions(self) -> None:
        path = self.root / "clip.wav"
        with wave.open(str(path), "wb") as writer:
            writer.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
            writer.writeframes(bytes(2 * BLOCK_SIZE + 116))
        original = source_fingerprint(path)
        self.assertIsNotNone(original)
        project = {"media": path.name, "media_metadata": {"source_fingerprint": original}}
        self.assertTrue(resolve_project_media(self.project, project).loadable)
        offset = BLOCK_SIZE + 128 * 1024
        with path.open("r+b") as writer, mmap.mmap(writer.fileno(), 0) as view:
            view[offset] = 1
            view.flush()
            changed = source_fingerprint(path)
            # More writes through the same view need not advance the file's clocks.
            view[offset] = 2
            view.flush()
            latest = source_fingerprint(path)
        self.assertFalse(resolve_project_media(self.project, project).loadable)
        self.assertIsNotNone(changed)
        self.assertIsNotNone(latest)
        self.assertNotEqual(changed, original)
        self.assertNotEqual(latest, changed)
        self.assertEqual(source_fingerprint(path), latest)
        self.assertEqual(resolve_project_media(self.project, project, str(path)).resolved_path, path)

    def test_mapped_edits_with_a_reader_kept_open_do_not_share_a_digest(self) -> None:
        path = self.root / "recording.wav"
        path.write_bytes(bytes(4096))
        with path.open("rb", buffering=0) as listener:
            for value in (1, 2):
                with path.open("r+b") as writer, mmap.mmap(writer.fileno(), 0) as view:
                    view[100] = value
                    view.flush()
                listener.seek(100)
                self.assertEqual(listener.read(1), bytes([value]))
                expected = hashlib.sha256((4096).to_bytes(8, "big") + hashlib.sha256(path.read_bytes()).digest())
                self.assertEqual(source_fingerprint(path), "content-v1:" + expected.hexdigest())

    def test_digest_checks_middle_and_tail_and_survives_file_copy(self) -> None:
        clip = self.root / "clip.mp4"
        clip.write_bytes(b"0" * (1024 * 1024))
        identity = source_fingerprint(clip)
        self.assertRegex(identity, r"^content-v1:[0-9a-f]{64}$")
        moved = self.root / "移动后.mp4"
        moved.write_bytes(clip.read_bytes())
        self.assertEqual(source_fingerprint(moved), identity)
        with moved.open("r+b") as handle:
            for offset in (0, 512 * 1024, 1024 * 1024 - 1):
                handle.seek(offset)
                handle.write(b"1")
                handle.flush()
                self.assertNotEqual(source_fingerprint(moved), identity)
                handle.seek(offset)
                handle.write(b"0")
        self.assertEqual(source_fingerprint(moved), identity)

    def test_same_filename_size_and_duration_do_not_identify_an_unrelated_take(self) -> None:
        path = self.root / "同名录音.wav"

        def write_recording(level: int) -> int:
            with wave.open(str(path), "wb") as writer:
                writer.setparams((1, 2, 48000, 0, "NONE", "not compressed"))
                writer.writeframes(struct.pack("<h", level) * 48000)
            return path.stat().st_size

        original_size = write_recording(46)
        evidence = source_fingerprint(path)
        self.assertIsNotNone(evidence)
        data = {"media": path.name, "media_metadata": {"source_fingerprint": evidence}}
        self.assertEqual(resolve_project_media(self.project, data).resolved_path, path)
        self.assertEqual(write_recording(72), original_size)
        self.assertIsNone(resolve_project_media(self.project, data).resolved_path)

    def test_project_media_field_has_priority(self) -> None:
        media = self.root / "elsewhere.mp4"
        media.write_bytes(b"media")
        result = resolve_project_media(self.project, {"media": str(media)})
        self.assertEqual(result.status, MediaStatus.SUCCESS)
        self.assertEqual(result.resolved_path, media)

    def test_relative_media_path_moves_with_project_directory(self) -> None:
        bundle = self.root / "成片"
        bundle.mkdir()
        project = bundle / "处理后.mosp"
        media = bundle / "处理后.mp4"
        media.write_bytes(b"media")
        moved = self.root / "已移动的成片"
        bundle.rename(moved)

        result = resolve_project_media(moved / project.name, {"media": media.name})

        self.assertEqual(result.status, MediaStatus.SUCCESS)
        self.assertEqual(result.resolved_path, moved / media.name)

    def test_renamed_project_and_media_require_source_evidence(self) -> None:
        project = self.root / "新名字.mosp"
        media = self.root / "新名字.mp4"
        media.write_bytes(b"media")

        data = {"media": r"D:\old\旧名字.mp4"}
        unresolved = resolve_project_media(project, data)
        self.assertEqual(unresolved.status, MediaStatus.CONFLICT)
        self.assertEqual(unresolved.candidates, (media,))
        data["media_metadata"] = {"source_fingerprint": source_fingerprint(media)}
        self.assertEqual(resolve_project_media(project, data).resolved_path, media)

    def test_reads_bwf_time_reference_from_wav(self) -> None:
        media = self.root / 'recording.wav'
        time_reference_samples = (2 << 32) + 8895762
        _write_bwf_wav(media, 48000, time_reference_samples)

        self.assertEqual(
            read_bwf_time_reference(media),
            {
                'sample_rate': 48000,
                'time_reference_samples': time_reference_samples,
            },
        )

    def test_ignores_non_bwf_wav_and_non_wav_files(self) -> None:
        wav = self.root / 'plain.wav'
        wav.write_bytes(b'RIFF' + bytes(4) + b'WAVE')
        mp3 = self.root / 'recording.mp3'
        mp3.write_bytes(b'not wav')

        self.assertIsNone(read_bwf_time_reference(wav))
        self.assertIsNone(read_bwf_time_reference(mp3))

    def test_probes_video_fps_and_preserves_ffprobe_ratio(self) -> None:
        media = self.root / "take.mp4"
        media.write_bytes(b"video")
        ffprobe = self.root / "ffprobe.exe"
        ffprobe.write_bytes(b"exe")
        completed = type(
            "Completed",
            (),
            {"stdout": '{"streams":[{"width":3840,"height":2160,"avg_frame_rate":"30000/1001","r_frame_rate":"30/1"}]}'}
        )()

        with mock.patch("maw.media.find_ffprobe", return_value=ffprobe):
            with mock.patch("maw.media.subprocess.run", return_value=completed) as process:
                metadata = probe_video_fps(media)

        self.assertIsNotNone(metadata)
        self.assertAlmostEqual(metadata["video_fps"], 30000 / 1001)
        self.assertEqual(metadata["video_fps_ratio"], "30000/1001")
        self.assertEqual(metadata["video_width"], 3840)
        self.assertEqual(metadata["video_height"], 2160)
        command = process.call_args.args[0]
        self.assertIn("-select_streams", command)
        self.assertIn("v:0", command)
        self.assertIn("stream=width,height,avg_frame_rate,r_frame_rate", command)
        self.assertIn("-of", command)
        self.assertIn("json", command)

    def test_probes_r_frame_rate_when_average_rate_is_unavailable(self) -> None:
        media = self.root / "take.mkv"
        media.write_bytes(b"video")
        completed = type(
            "Completed",
            (),
            {"stdout": '{"streams":[{"avg_frame_rate":"N/A","r_frame_rate":"24/1"}]}'}
        )()

        with mock.patch("maw.media.find_ffprobe", return_value=Path("ffprobe")):
            with mock.patch("maw.media.subprocess.run", return_value=completed):
                self.assertEqual(
                    probe_video_fps(media),
                    {"video_fps": 24.0, "video_fps_ratio": "24/1"},
                )

    def test_probes_dimensions_even_when_frame_rate_is_unavailable(self) -> None:
        media = self.root / "take.mp4"
        media.write_bytes(b"video")
        completed = type(
            "Completed",
            (),
            {"stdout": '{"streams":[{"width":"1920","height":"1080",'
                       '"avg_frame_rate":"N/A","r_frame_rate":"N/A"}]}'},
        )()

        with mock.patch("maw.media.find_ffprobe", return_value=Path("ffprobe")):
            with mock.patch("maw.media.subprocess.run", return_value=completed):
                self.assertEqual(
                    probe_video_fps(media),
                    {"video_width": 1920, "video_height": 1080},
                )

    def test_probes_audio_tracks_and_keeps_container_stream_indices(self) -> None:
        media = self.root / "take.mp4"
        media.write_bytes(b"video")
        completed = type(
            "Completed",
            (),
            {"stdout": '{"streams":['
                '{"index":1,"codec_name":"aac","channels":2,"sample_rate":"48000",'
                '"tags":{"language":"zh","title":"中文"},"disposition":{"default":1}},'
                '{"index":4,"codec_name":"aac","channels":1,"sample_rate":"44100",'
                '"tags":{"language":"en"},"disposition":{"default":0}}]}'},
        )()

        with mock.patch("maw.media.find_ffprobe", return_value=Path("ffprobe")):
            with mock.patch("maw.media.subprocess.run", return_value=completed) as process:
                tracks = probe_audio_tracks(media)

        self.assertEqual(
            tracks,
            [
                {
                    "audio_index": 0,
                    "stream_index": 1,
                    "codec": "aac",
                    "channels": 2,
                    "sample_rate": 48000,
                    "language": "zh",
                    "title": "中文",
                    "default": True,
                },
                {
                    "audio_index": 1,
                    "stream_index": 4,
                    "codec": "aac",
                    "channels": 1,
                    "sample_rate": 44100,
                    "language": "en",
                    "title": "",
                    "default": False,
                },
            ],
        )
        command = process.call_args.args[0]
        self.assertEqual(command[command.index("-select_streams") + 1], "a")
        self.assertTrue(any(
            value.startswith("stream=index,codec_name,channels,sample_rate")
            for value in command
        ))

    def test_audio_track_probe_is_best_effort_when_ffprobe_is_unavailable(self) -> None:
        media = self.root / "take.mp4"
        media.write_bytes(b"video")
        with mock.patch("maw.media.find_ffprobe", return_value=None):
            with mock.patch("maw.media.subprocess.run") as process:
                self.assertIsNone(probe_audio_tracks(media))
        process.assert_not_called()

    def test_malformed_audio_streams_are_inconclusive_not_missing_or_renumbered(self) -> None:
        media = self.root / 'take.mkv'
        media.write_bytes(b'video')
        for streams in ([{}], [None], [{'index': 1}, {}], []):
            completed = mock.Mock(stdout=json.dumps({'streams': streams}))
            with mock.patch('maw.media.find_ffprobe', return_value=Path('ffprobe')), \
                    mock.patch('maw.media.subprocess.run', return_value=completed):
                result = probe_audio_tracks(media)
            self.assertEqual(result, None if streams else [])

    def test_video_fps_probe_is_best_effort_when_tool_or_rate_is_unavailable(self) -> None:
        media = self.root / "take.mp4"
        media.write_bytes(b"video")
        with mock.patch("maw.media.find_ffprobe", return_value=None):
            with mock.patch("maw.media.subprocess.run") as process:
                self.assertIsNone(probe_video_fps(media))
        process.assert_not_called()

        completed = type("Completed", (), {"stdout": '{"streams":[]}'})()
        with mock.patch("maw.media.find_ffprobe", return_value=Path("ffprobe")):
            with mock.patch("maw.media.subprocess.run", return_value=completed):
                self.assertIsNone(probe_video_fps(media))

        audio = self.root / "take.wav"
        audio.write_bytes(b"audio")
        with mock.patch("maw.media.find_ffprobe", return_value=Path("ffprobe")):
            with mock.patch("maw.media.subprocess.run") as process:
                self.assertIsNone(probe_video_fps(audio))
        process.assert_not_called()

    def test_probe_process_failures_return_unknown_information(self) -> None:
        media = self.root / "broken.mp4"
        media.write_bytes(b"not a media container")
        for probe in (probe_video_fps, probe_audio_tracks):
            for error in (
                subprocess.CalledProcessError(1, ["ffprobe"], stderr="invalid data"),
                subprocess.TimeoutExpired(["ffprobe"], 10),
                OSError("cannot start ffprobe"),
            ):
                with self.subTest(probe=probe.__name__, error=type(error).__name__):
                    with mock.patch("maw.media.find_ffprobe", return_value=Path("ffprobe")), \
                            mock.patch("maw.media.subprocess.run", side_effect=error) as process:
                        self.assertIsNone(probe(media))
                    process.assert_called_once()

    def test_probe_invalid_json_returns_unknown_information(self) -> None:
        media = self.root / "broken.mp4"
        media.write_bytes(b"not a media container")
        for probe in (probe_video_fps, probe_audio_tracks):
            for output in ("", "{truncated"):
                with self.subTest(probe=probe.__name__, output=output):
                    with mock.patch("maw.media.find_ffprobe", return_value=Path("ffprobe")), \
                            mock.patch("maw.media.subprocess.run", return_value=mock.Mock(stdout=output)) as process:
                        self.assertIsNone(probe(media))
                    process.assert_called_once()

    def test_missing_source_must_not_bind_single_same_name_candidate(self) -> None:
        media = self.root / "take.flv"
        media.write_bytes(b"media")
        result = resolve_project_media(self.project, {"media": r"D:\old\take.mp4"})
        self.assertEqual(result.status, MediaStatus.CONFLICT)
        self.assertIsNone(result.resolved_path)
        self.assertEqual(result.candidates, (media,))

    def test_flv_rejects_unverified_adjacent_mp4(self) -> None:
        flv = self.root / "take.flv"
        mp4 = self.root / "take.mp4"
        flv.write_bytes(b"flv")
        mp4.write_bytes(b"mp4")

        for explicit in (None, str(flv)):
            result = resolve_project_media(self.project, {"media": str(flv)}, explicit)
            self.assertEqual(result.status, MediaStatus.CONVERSION_NEEDED)
            self.assertEqual(result.requested_path, flv)
            self.assertEqual(result.resolved_path, flv)
        self.assertEqual(resolve_project_media(self.project, {"media": str(flv)}, str(mp4)).resolved_path, mp4)

    def test_multiple_same_name_candidates_report_conflict(self) -> None:
        (self.root / "take.mp4").write_bytes(b"mp4")
        (self.root / "take.wav").write_bytes(b"wav")
        result = resolve_project_media(self.project, {"media": "D:/old/take.mp4"})
        self.assertEqual(result.status, MediaStatus.CONFLICT)
        self.assertEqual([path.name for path in result.candidates], ["take.mp4", "take.wav"])

    def test_unknown_existing_extension_is_unsupported(self) -> None:
        media = self.root / "take.xyz"
        media.write_bytes(b"media")
        result = resolve_project_media(self.project, {"media": str(media)})
        self.assertEqual(result.status, MediaStatus.UNSUPPORTED)
        self.assertIsNone(result.resolved_path)

    def test_no_media_is_missing_without_scanning_other_stems(self) -> None:
        (self.root / "other.mp4").write_bytes(b"media")
        result = resolve_project_media(self.project, {"segments": []})
        self.assertEqual(result.status, MediaStatus.MISSING)
        self.assertFalse(result.candidates)

    def test_media_stem_strips_localized_operation_suffixes(self) -> None:
        # 两套语言的操作后缀都识别（小写匹配；中文不随 lower 变化）
        for name in (
            "clip.后处理.mp4",
            "clip.postprocess.mp4",
            "clip.OCR去重.mp4",
            "clip.ocr去重.mp4",
            "clip.ocr-dedup.mp4",
            "clip.文稿匹配.mp4",
            "clip.批量替换.mp4",
            "clip.转简体.mp4",
            "clip.转繁体.mp4",
            "clip.校对文本.mp4",
            "clip.重新断句.mp4",
            "clip.自定义.mp4",
            "clip.replace.mp4",
            "clip.replace.traditional.mp4",
            "clip.批量替换.转繁体.mp4",
            "clip.simplified.mp4",
            "clip.traditional.mp4",
            "clip.proofread.mp4",
            "clip.resegment.mp4",
            "clip.custom.mp4",
            "clip.匹配.wav",
            "clip.match.mp4",
            "Clip.PostProcess.mkv",
        ):
            self.assertEqual(_media_stem(name), "clip", name)
        # 中段形式的操作标记也截断（后处理中间产物常带双语等后缀）
        self.assertEqual(_media_stem("clip.后处理.双语.mp4"), "clip")
        self.assertEqual(_media_stem("clip.postprocess.bilingual.mp4"), "clip")
        # ASR 引擎既有标记只按中段截断（与历史语义一致），末段不误剥
        self.assertEqual(_media_stem("take.qwen3-asr.mp4"), "take.qwen3-asr")
        self.assertEqual(_media_stem("take.qwen3-asr-api.mosp"), "take.qwen3-asr-api")
        self.assertEqual(_media_stem("x.qwen3-asr.srt.mp4"), "x")
        # .translate- 不是操作后缀，不识别
        self.assertEqual(_media_stem("Take.translate.mp4"), "take.translate")
        # zh 界面翻译段（翻译为中文 / 翻译为英文）剥回原始主名，
        # 中段与 bilingual/combined 组合、紧跟主名的纯段都覆盖
        self.assertEqual(_media_stem("clip.翻译为中文.mosp"), "clip")
        self.assertEqual(_media_stem("clip.翻译为中文.bilingual.mosp"), "clip")
        self.assertEqual(_media_stem("clip.翻译为中文.combined.srt"), "clip")
        self.assertEqual(_media_stem("clip.翻译为英文.srt"), "clip")
        self.assertEqual(_media_stem("clip.后处理.翻译为中文.srt"), "clip")
        # zh 界面本地化组合标记（双语合一 / 整合 / 回填）同样剥回原始主名：
        # 作为中段、紧跟翻译段后、或直接顶在扩展名前都覆盖。
        self.assertEqual(_media_stem("clip.翻译为中文.双语合一.mosp"), "clip")
        self.assertEqual(_media_stem("clip.翻译为中文.整合.srt"), "clip")
        self.assertEqual(_media_stem("clip.翻译为中文.回填.srt"), "clip")
        self.assertEqual(_media_stem("clip.后处理.双语合一.mosp"), "clip")
        self.assertEqual(_media_stem("clip.双语合一.mosp"), "clip")
        self.assertEqual(_media_stem("clip.整合.srt"), "clip")
        self.assertEqual(_media_stem("clip.回填.srt"), "clip")
        self.assertEqual(_media_stem("clip.双语合一.翻译为中文.srt"), "clip")
        # 英文界面 / 旧版 .translate-* 命名保持不识别（与改动前一致）
        self.assertEqual(_media_stem("clip.translate-zh.mosp"), "clip.translate-zh")
        self.assertEqual(_media_stem("clip.translate-en-bilingual.srt"), "clip.translate-en-bilingual")
        # 标签要求有点边界：postprocess-foo 不会误剥
        self.assertEqual(_media_stem("clip.postprocess-foo.mp4"), "clip.postprocess-foo")

    def test_resolve_project_media_finds_localized_operation_named_media(self) -> None:
        """OCR 去重产物 clip.OCR去重.mp4 应能被同主名查找命中为 clip。"""
        media = self.root / "clip.OCR去重.mp4"
        media.write_bytes(b"media")
        result = resolve_project_media(self.project, {
            "media": "D:/old/clip.mp4", "media_metadata": {"source_fingerprint": source_fingerprint(media)},
        })
        self.assertEqual(result.status, MediaStatus.SUCCESS)
        self.assertEqual(result.resolved_path, media)

    def test_flv_conversion_uses_ffmpeg_and_caches_result(self) -> None:
        source = self.root / "take.flv"
        source.write_bytes(b"flv")
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.write_bytes(b"exe")
        cache = self.root / "cache"

        def run(command, **kwargs):
            output = Path(command[-1])
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_bytes(b"mp4")
            return type("Completed", (), {"returncode": 0, "stderr": "", "stdout": ""})()

        with mock.patch("maw.media.subprocess.run", side_effect=run) as process:
            result = convert_media_for_browser(source, ffmpeg_path=ffmpeg, cache_dir=cache)
            again = convert_media_for_browser(source, ffmpeg_path=ffmpeg, cache_dir=cache)

        self.assertEqual(result, again)
        self.assertEqual(result.read_bytes(), b"mp4")
        process.assert_called_once()

    def test_flv_conversion_defaults_to_maw_cache(self) -> None:
        source = self.root / "take.flv"
        source.write_bytes(b"flv")
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.write_bytes(b"exe")
        expected = self.root / "_maw" / ".maw-proxy-v1"

        def run(command, **kwargs):
            output = Path(command[-1])
            output.write_bytes(b"mp4")
            return type("Completed", (), {"returncode": 0, "stderr": "", "stdout": ""})()

        with _patch_shared_maw():
            with mock.patch("maw.media.subprocess.run", side_effect=run) as process:
                result = convert_media_for_browser(source, ffmpeg_path=ffmpeg)

        self.assertTrue(result.is_relative_to(expected))
        self.assertTrue(result.is_file())
        self.assertFalse(list(self.root.glob("take.part-*.mp4")))
        self.assertFalse(list((self.root / "_maw").glob("take.part-*.mp4")))
        self.assertEqual(Path(process.call_args.args[0][-1]), result)
        process.assert_called_once()

    def test_proxy_binding_checks_both_files_and_never_touches_legacy_names(self) -> None:
        source = self.root / "take.flv"
        source.write_bytes(b"flv1")
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.write_bytes(b"exe")
        (self.root / "_maw").mkdir()
        untouched = [self.root / name for name in ("take.mp4", "take.part-0.mp4", "_maw/take.mp4")]
        for path in untouched:
            path.write_bytes(b"legacy")

        def run(command, **kwargs):
            Path(command[-1]).write_bytes(b"proxy" + source.read_bytes())
            return subprocess.CompletedProcess(command, 0)

        with _patch_shared_maw(), mock.patch("maw.media.subprocess.run", side_effect=run) as process:
            original = convert_media_for_browser(source, ffmpeg_path=ffmpeg)
            self.assertEqual(original.read_bytes(), b"proxyflv1")
            self.assertEqual(convert_media_for_browser(source, ffmpeg_path=ffmpeg), original)
            original.write_bytes(b"wrongflv1")
            restored = convert_media_for_browser(source, ffmpeg_path=ffmpeg)
            self.assertEqual(restored.read_bytes(), b"proxyflv1")
            self.assertNotEqual(original, restored)
            source.write_bytes(b"flv2")
            replacement = convert_media_for_browser(source, ffmpeg_path=ffmpeg)
            self.assertEqual(replacement.read_bytes(), b"proxyflv2")
            self.assertEqual(process.call_count, 3)
        self.assertEqual(original.read_bytes(), b"wrongflv1")
        self.assertTrue(all(path.read_bytes() == b"legacy" for path in untouched))

    def test_source_replaced_during_conversion_does_not_publish(self) -> None:
        source = self.root / "take.flv"
        source.write_bytes(b"first")
        cache = self.root / "cache"

        def run(command, **kwargs):
            Path(command[-1]).write_bytes(b"partial")
            source.write_bytes(b"other")
            return subprocess.CompletedProcess(command, 0)

        with mock.patch("maw.media.find_ffmpeg", return_value="ffmpeg"), mock.patch(
                "maw.media.subprocess.run", side_effect=run):
            with self.assertRaisesRegex(MediaConversionError, "原片已更改"):
                convert_media_for_browser(source, cache_dir=cache)
        self.assertFalse(any(path.is_file() for path in cache.rglob("*")))

    def test_flv_conversion_rejects_nonzero_ffmpeg_output_and_cleans_temp(self) -> None:
        source = self.root / "take.flv"
        source.write_bytes(b"flv")
        ffmpeg = self.root / "ffmpeg.exe"
        ffmpeg.write_bytes(b"exe")

        def run(command, **kwargs):
            Path(command[-1]).write_bytes(b"partial")
            return type("Completed", (), {"returncode": 1, "stderr": "bad input", "stdout": ""})()

        with _patch_shared_maw():
            with mock.patch("maw.media.subprocess.run", side_effect=run) as process:
                with self.assertRaisesRegex(MediaConversionError, "退出码 1"):
                    convert_media_for_browser(source, ffmpeg_path=ffmpeg)

        self.assertFalse((self.root / "take.mp4").exists())
        self.assertFalse((self.root / "_maw" / "take.mp4").exists())
        self.assertFalse(list(self.root.glob("take.part-*.mp4")))
        self.assertFalse(list((self.root / "_maw").glob("take.part-*.mp4")))
        self.assertFalse(list((self.root / "_maw").rglob("*.mp4")))
        self.assertEqual(process.call_count, 2)

    def test_flv_conversion_reports_missing_ffmpeg(self) -> None:
        source = self.root / "take.flv"
        source.write_bytes(b"flv")
        with mock.patch("maw.media.find_ffmpeg", return_value=None):
            with self.assertRaises(MediaConversionError):
                convert_media_for_browser(source, cache_dir=self.root / "cache")


if __name__ == "__main__":
    unittest.main()
