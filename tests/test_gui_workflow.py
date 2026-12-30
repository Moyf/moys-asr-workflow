from tests.compact_assertions import CompactContainerAssertions

# pyright: reportImplicitOverride=false, reportPrivateUsage=false, reportUnannotatedClassAttribute=false, reportUninitializedInstanceVariable=false, reportUnusedCallResult=false, reportUnusedParameter=false

import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from maw.gui_workflow import (  # noqa: E402
    OutputPaths,
    TranscriptionCancelledError,
    TranscriptionProcessError,
    TranscriptionRequest,
    build_alignment_serve_command,
    build_serve_command,
    build_output_paths,
    build_transcribe_command,
    raw_response_path,
    unique_output_path,
    _child_environment,
    _decode_process_output,
    render_editor_html,
    run_transcription,
)
from maw.local_debug import local_debug_manifest_path  # noqa: E402
from maw.gui_platform import terminate_process_tree  # noqa: E402
from maw_gui import _is_ffmpeg_missing_error, _startup_error_log_path, _write_startup_error_log  # noqa: E402


class TranscriptionProcessErrorMessageTests(unittest.TestCase):
    def test_access_violation_exit_code_appends_driver_hint(self) -> None:
        for code in (3221225477, -1073741819):
            with self.subTest(code=code):
                error = TranscriptionProcessError(code, output=["[local] 正在准备加载模型……"])
                self.assertEqual(error.exit_code, code)
                self.assertIn("0xC0000005", str(error))
                self.assertIn("重启电脑", str(error))
                self.assertIn("正在准备加载模型", str(error))

    def test_ordinary_exit_code_keeps_plain_message(self) -> None:
        error = TranscriptionProcessError(1, output=["错误: 未识别到任何内容"])
        self.assertNotIn("0xC0000005", str(error))
        self.assertIn("exit code 1", str(error))
        self.assertIn("未识别到任何内容", str(error))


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


class EmptyTranscriptionTests(unittest.TestCase):
    def setUp(self):
        from maw.audio_diagnostics import AudioInputError
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.request = TranscriptionRequest(self.root / 'clip.mkv', self.root / 'clip.srt', generate_html=False)
        self.error = AudioInputError('asr_empty_result_multitrack', 'selected audio_index=0; alternative audio_index=1')
        self.process = mock.Mock(returncode=0)
        self.popen = mock.patch('maw.gui_workflow.popen_process_tree', return_value=self.process).start()
        self.addCleanup(mock.patch.stopall)
        mock.patch('maw.gui_workflow.release_process_tree').start()
        mock.patch('maw.gui_workflow._child_environment', return_value={'PATH': ''}).start()
        self.stream = mock.patch('maw.gui_workflow._stream_process').start()
        self.empty_error = mock.patch('maw.gui_workflow.empty_transcription_error', return_value=self.error).start()
        mock.patch('maw.gui_workflow.build_output_paths', return_value=OutputPaths(
            self.request.srt_path, self.request.srt_path.with_suffix('.mosp'), self.root / 'clip.html')).start()

    def write_outputs(self, segments):
        self.request.srt_path.write_text('', encoding='utf-8')
        self.request.srt_path.with_suffix('.mosp').write_text(json.dumps({'segments': segments}), encoding='utf-8')

    def test_successful_child_with_empty_or_blank_segments_is_not_reported_done(self):
        for segments in ([], [{'start': 0, 'end': 1000, 'text': ' \n\t'}]):
            with self.subTest(segments=segments):
                self.write_outputs(segments)
                with self.assertRaises(type(self.error)) as caught:
                    run_transcription(self.request)
                self.assertEqual(caught.exception.code, 'asr_empty_result_multitrack')
                self.assertTrue(self.request.srt_path.with_suffix('.mosp').exists())

    def test_nonempty_result_does_not_scan_audio(self):
        self.write_outputs([{'start': 0, 'end': 1000, 'text': 'hello'}])
        self.assertEqual(run_transcription(self.request).srt_path, self.request.srt_path)
        self.empty_error.assert_not_called()

    def test_only_topic_references_and_episode_words_travel_with_output(self):
        from dataclasses import replace
        scope = {"include_global": False, "topics": ["游戏", "解说"], "words": "嘉宾"}
        segments = [{"start": 0, "end": 1000, "text": "原文"}]
        self.write_outputs(segments)
        request = replace(self.request, hotword_scope=scope, qwen_audio_hotwords="仅本地词库")
        result = run_transcription(request)
        self.assertEqual(json.loads(result.json_path.read_text("utf-8")), {"segments": segments, "hotword_scope": scope})

    def test_explicit_empty_failure_ignores_stale_nonempty_output(self):
        self.write_outputs([{'text': 'old result'}])
        self.process.returncode = 1
        self.stream.side_effect = lambda process, forward, cancel: forward('RuntimeError: ASR 返回内容为空，未生成字幕段。')
        with self.assertRaises(type(self.error)):
            run_transcription(self.request)
        self.empty_error.assert_called_once()

    def test_cloud_and_local_empty_messages_enter_the_same_diagnostic_path(self):
        self.process.returncode = 1
        for message in ('错误: 未识别到任何内容', '错误: 本地模型没有返回可用的转写文本'):
            self.stream.side_effect = lambda process, forward, cancel, line=message: forward(line)
            with self.assertRaises(type(self.error)):
                run_transcription(self.request)

    def test_api_failure_does_not_scan_or_reclassify_stale_empty_output(self):
        self.write_outputs([])
        self.process.returncode = 1
        self.stream.side_effect = lambda process, forward, cancel: forward('RuntimeError: HTTP 401')
        with self.assertRaises(TranscriptionProcessError):
            run_transcription(self.request)
        self.empty_error.assert_not_called()

    def test_earlier_mapping_failure_does_not_override_the_final_api_failure(self):
        self.process.returncode = 1
        def stream(process, forward, cancel):
            forward("Stream map '0:a:0' matches no streams.")
            forward('RuntimeError: HTTP 401')
        self.stream.side_effect = stream
        with self.assertRaises(TranscriptionProcessError):
            run_transcription(self.request)
        self.empty_error.assert_not_called()

    def test_ffmpeg_mapping_failure_stays_a_process_failure_without_new_probes(self):
        self.process.returncode = 1
        self.stream.side_effect = lambda process, forward, cancel: forward("Stream map '0:a:0' matches no streams.")
        with self.assertRaises(TranscriptionProcessError):
            run_transcription(self.request)
        self.empty_error.assert_not_called()

    def test_track_metadata_snapshot_controls_the_hint_for_blank_outputs(self):
        from dataclasses import replace
        from maw.audio_diagnostics import empty_transcription_error
        self.empty_error.side_effect = empty_transcription_error
        self.write_outputs([])
        for count, code in ((None, 'asr_empty_result'), (1, 'asr_empty_result'), (3, 'asr_empty_result_multitrack')):
            with self.assertRaises(type(self.error)) as caught:
                run_transcription(replace(self.request, audio_track_count=count))
            self.assertEqual(caught.exception.code, code)

    def test_cancel_during_diagnosis_does_not_report_a_failed_empty_result(self):
        self.write_outputs([])
        cancel = threading.Event()
        def diagnose(*args, **kwargs):
            cancel.set()
            return self.error
        self.empty_error.side_effect = diagnose
        with self.assertRaises(TranscriptionCancelledError):
            run_transcription(self.request, cancel_event=cancel)


class GuiWorkflowTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        # Windows CI may expose %TEMP% as an 8.3 short path while production code resolves it.
        self.root = Path(self.temp_dir.name).resolve()
        self.media_path = self.root / "clip.mp3"
        self.media_path.write_bytes(b"placeholder")
        self.srt_path = self.root / "out.srt"
        # 输出目录开关隔离真实 .env，路径用例一律按共享 _maw 布局断言
        prefs_patcher = mock.patch("maw.output_naming.subfolder_prefs", return_value=(False, False))
        prefs_patcher.start()
        self.addCleanup(prefs_patcher.stop)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_build_output_paths_derive_exact_json_and_html_paths(self) -> None:
        paths = build_output_paths(self.srt_path)

        self.assertEqual(paths.srt, self.srt_path)
        self.assertEqual(paths.json, self.root / "out.mosp")
        self.assertEqual(paths.html, self.root / "out.edit.html")

    def test_child_environment_forwards_resolved_env_path(self) -> None:
        env_path = self.root / "config.env"
        with mock.patch("maw.gui_workflow.DEFAULT_ENV_PATH", env_path):
            env = _child_environment({"PATH": ""}, api_key="")

        self.assertEqual(env["MAW_ENV_FILE"], str(env_path))

    def test_child_environment_disables_keyframe_base_when_requested(self) -> None:
        """Given the base thumbnail switch off, When building env, Then the child skips the whole picture-cache stage."""
        env = _child_environment({"PATH": ""}, api_key="", generate_keyframes=False)
        self.assertEqual(env["MAW_MEDIA_KEYFRAMES"], "0")
        self.assertNotIn("MAW_MEDIA_THUMBNAILS", env,
            "基础开关与高精度开关相互独立：只关基础层不注入高精度开关")

        default_env = _child_environment({"PATH": ""}, api_key="")
        self.assertNotIn("MAW_MEDIA_KEYFRAMES", default_env)
        self.assertNotIn("MAW_MEDIA_THUMBNAILS", default_env)

    def test_child_environment_test_run_bounds_keyframes_without_disabling(self) -> None:
        """Given quick-test mode, When building env, Then the picture cache is range-bounded, not disabled."""
        env = _child_environment({"PATH": ""}, api_key="", test_run=True)
        self.assertEqual(env["MAW_MEDIA_KEYFRAMES_LIMIT"], "120")
        self.assertNotIn("MAW_MEDIA_KEYFRAMES", env,
            "快速测试只限制生成范围，不得顺带关闭用户开关通道")
        self.assertNotIn("MAW_MEDIA_THUMBNAILS", env)

        default_env = _child_environment({"PATH": ""}, api_key="")
        self.assertNotIn("MAW_MEDIA_KEYFRAMES_LIMIT", default_env)

    def test_child_environment_prepends_managed_site_packages_for_local_provider(self) -> None:
        """Given source-mode local transcription, When building env, Then managed site-packages go first on PYTHONPATH."""
        runtime_root = self.root / "local-runtime-moss"
        (runtime_root / "site-packages").mkdir(parents=True, exist_ok=True)

        with mock.patch.dict(os.environ, {"MAW_MOSS_RUNTIME_ROOT": str(runtime_root)}):
            env = _child_environment(
                {"PATH": "", "PYTHONPATH": str(self.root / "dev-stubs")},
                api_key="",
                provider="local",
                engine="moss",
            )

        python_path = env["PYTHONPATH"].split(os.pathsep)
        self.assertEqual(python_path[0], str(runtime_root / "site-packages"))
        self.assertIn(str(self.root / "dev-stubs"), python_path)

    def test_child_environment_skips_missing_site_packages_and_non_local_providers(self) -> None:
        """Given no managed runtime installed (or cloud provider), Then PYTHONPATH stays untouched."""
        missing_root = self.root / "not-installed"
        with mock.patch.dict(os.environ, {"MAW_MOSS_RUNTIME_ROOT": str(missing_root)}):
            env = _child_environment(
                {"PATH": "", "PYTHONPATH": "keep-me"},
                api_key="",
                provider="local",
                engine="moss",
            )
        self.assertEqual(env["PYTHONPATH"], "keep-me")

        cloud = _child_environment(
            {"PATH": "", "PYTHONPATH": "keep-me"},
            api_key="",
            provider="qwen",
        )
        self.assertEqual(cloud["PYTHONPATH"], "keep-me")

    def test_unique_output_path_adds_suffix_for_existing_sidecar(self) -> None:
        self.srt_path.with_suffix(".mosp").write_text("{}", encoding="utf-8")

        self.assertEqual(unique_output_path(self.srt_path), self.root / "out-1.srt")

        self.srt_path.with_name("out-1.mosp").write_text("{}", encoding="utf-8")
        self.assertEqual(unique_output_path(self.srt_path), self.root / "out-2.srt")

    def test_build_transcribe_command_source_mode_uses_module_and_forces_json_no_html(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            model="qwen3-asr-flash-filetrans",
            language="zh",
            api_key="secret-key",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[0], "python.exe")
        self.assertEqual(command[1:3], ["-m", "maw.asr.qwen"])
        self.assertEqual(command[3], str(self.media_path))
        self.assertIn("--json", command)
        self.assertIn("--no-html", command)
        self.assertEqual(command[command.index("--output") + 1], str(self.srt_path))
        self.assertEqual(command[command.index("--model") + 1], "qwen3-asr-flash-filetrans")
        self.assertEqual(command[command.index("--language") + 1], "zh")
        self.assertEqual(command.count("--with-waveform"), 1)
        self.assertNotIn("--with-spectral", command)
        self.assertNotIn("secret-key", " ".join(command))

    def test_build_transcribe_command_passes_selected_audio_track(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            audio_track=2,
            default_audio_track=1,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--audio-track") + 1], "2")
        self.assertEqual(command[command.index("--default-audio-track") + 1], "1")

    def test_build_transcribe_command_enables_spectral_generation_when_requested(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            generate_spectral=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command.count("--with-waveform"), 1)
        self.assertEqual(command.count("--with-spectral"), 1)

    def test_build_transcribe_command_passes_segmentation_options(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            max_len="14",
            min_len="3",
            max_words="11",
            min_words="2",
            gap_split="800",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--max-len") + 1], "14")
        self.assertEqual(command[command.index("--min-len") + 1], "3")
        self.assertEqual(command[command.index("--max-words") + 1], "11")
        self.assertEqual(command[command.index("--min-words") + 1], "2")
        self.assertEqual(command[command.index("--gap-split") + 1], "800")

    def test_build_transcribe_command_always_sends_strip_tail_punct(self) -> None:
        # 空串也要显式下发：表示共享保留符号配置要求完全不剥尾。
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            strip_tail_punct="。",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--strip-tail-punct") + 1], "。")

        empty = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            strip_tail_punct="",
        )

        empty_command = build_transcribe_command(empty, executable=Path("python.exe"), frozen=False)

        self.assertEqual(empty_command[empty_command.index("--strip-tail-punct") + 1], "")

    def test_build_transcribe_command_sends_extra_strong_punct_when_configured(self) -> None:
        # 恒显式下发（含空串）：空配置 = 仅按换行断句，不回退到内置强标点。
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            extra_strong_punct="?!;",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertIn("--extra-strong-punct=?!;", command)

        empty = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            extra_strong_punct="",
        )

        empty_command = build_transcribe_command(empty, executable=Path("python.exe"), frozen=False)

        self.assertIn("--extra-strong-punct=", empty_command)

    def test_all_transcription_providers_receive_the_same_split_punctuation(self) -> None:
        for provider in ("qwen", "soniox", "doubao", "tencent", "openai", "bcut", "moss", "local"):
            for symbols in ("~", "", "-~"):
                with self.subTest(provider=provider, symbols=symbols):
                    request = TranscriptionRequest(
                        media_path=self.media_path, srt_path=self.srt_path,
                        provider=provider, extra_strong_punct=symbols,
                    )
                    command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)
                    self.assertIn(f"--extra-strong-punct={symbols}", command)

    def test_build_transcribe_command_debug_raw_saves_full_response(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            debug_raw=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertIn("--debug-raw", command)
        self.assertEqual(raw_response_path(self.srt_path), self.srt_path.with_suffix(".asr-response.json"))

    def test_raw_response_path_uses_debug_directory_when_output_subfolder_is_on(self) -> None:
        with mock.patch("maw.output_naming.subfolder_prefs", return_value=(True, False)):
            with mock.patch("maw.output_naming.resolve_lang", return_value="zh"):
                self.assertEqual(
                    raw_response_path(self.srt_path, self.media_path),
                    self.root / "_maw" / "调试" / "out.asr-response.json",
                )

    def test_build_transcribe_command_local_routes_debug_raw_to_local_artifacts(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            model="Qwen/Qwen3-ASR-0.6B",
            runtime_python="runtime-python",
            debug_raw=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertIn("--debug-raw", command)

    def test_run_transcription_local_debug_returns_artifact_manifest(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            engine="firered",
            model="firered-asr2-ctc-local",
            runtime_python="runtime-python",
            debug_raw=True,
            generate_html=False,
        )
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")
        manifest = local_debug_manifest_path(self.srt_path)
        manifest.write_text('{"schema": "moy.asr.local_debug.v1"}\n', encoding="utf-8")

        class FakeProcess:
            returncode = 0
            stdout = ["本地调试清单已保存\n"]

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()):
            result = run_transcription(request)

        self.assertEqual(result.raw_path, manifest)

    def test_build_transcribe_command_qwen_audio_passes_one_shot_context_hotwords_and_vocabulary(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            model="qwen-audio-3.0-asr-flash-filetrans",
            qwen_audio_context="产品名和专业术语",
            qwen_audio_hotwords="张三\n李四,阿里云",
            qwen_audio_vocabulary_id="vocab-qwen-audio",
            qwen_audio_hotword_weight="50",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--context") + 1], "产品名和专业术语")
        self.assertEqual(command[command.index("--vocabulary-id") + 1], "vocab-qwen-audio")
        self.assertEqual(command[command.index("--hotword-weight") + 1], "50")
        hotword_positions = [index for index, value in enumerate(command) if value == "--hotword"]
        self.assertEqual([command[index + 1] for index in hotword_positions], ["张三", "李四", "阿里云"])

    def test_build_transcribe_command_qwen_audio_31_passes_keep_dialect(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            model="qwen-audio-3.1-asr-flash-filetrans",
            qwen_audio_context="产品名和专业术语",
            qwen_audio_hotwords="张三",
            qwen_keep_dialect=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertIn("--keep-dialect", command)
        self.assertIn("--context", command)
        self.assertIn("--hotword", command)

    def test_build_transcribe_command_qwen_audio_31_without_keep_dialect_omits_flag(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            model="qwen-audio-3.1-asr-flash-filetrans",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertNotIn("--keep-dialect", command)

    def test_build_transcribe_command_qwen_audio_30_ignores_keep_dialect(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            model="qwen-audio-3.0-asr-flash-filetrans",
            qwen_keep_dialect=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertNotIn("--keep-dialect", command)

    def test_srt_model_tag_groups_both_qwen_audio_versions(self) -> None:
        from maw.gui_workflow import _srt_model_tag

        self.assertEqual(_srt_model_tag("qwen", "qwen-audio-3.1-asr-flash-filetrans"), ".qwen-audio")
        self.assertEqual(_srt_model_tag("qwen", "qwen-audio-3.0-asr-flash-filetrans"), ".qwen-audio")

    def test_build_transcribe_command_soniox_passes_context_json(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="soniox",
            soniox_context={
                "general": [{"key": "domain", "value": "Healthcare"}],
                "terms": ["MRI"],
            },
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertIn("--context-json", command)
        self.assertEqual(
            json.loads(command[command.index("--context-json") + 1]),
            request.soniox_context,
        )

    def test_build_transcribe_command_soniox_passes_debug_raw(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="soniox",
            debug_raw=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertIn("--debug-raw", command)

    def test_build_transcribe_command_openai_compatible_uses_custom_endpoint(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="openai",
            model="qwen3-asr-flash-filetrans",
            language="zh",
            base_url="https://relay.test/v1",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[1:3], ["-m", "maw.asr.openai"])
        self.assertEqual(command[command.index("--base-url") + 1], "https://relay.test/v1")
        self.assertEqual(command[command.index("--model") + 1], "qwen3-asr-flash-filetrans")
        self.assertEqual(command[command.index("--language") + 1], "zh")
        self.assertEqual(command[command.index("--strip-tail-punct") + 1], "，。；,.;")
        self.assertNotIn("secret-key", " ".join(command))

    def test_build_transcribe_command_openai_passes_advanced_options(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="openai",
            model="gpt-4o-transcribe-diarize",
            language="en",
            base_url="https://api.openai.com/v1",
            openai_prompt="A product meeting.",
            openai_keywords=("OpenAI", "MAW"),
            openai_diarize=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--prompt") + 1], "A product meeting.")
        keyword_positions = [index for index, value in enumerate(command) if value == "--keyword"]
        self.assertEqual([command[index + 1] for index in keyword_positions], ["OpenAI", "MAW"])
        self.assertIn("--diarize", command)

    def test_openai_gui_command_is_accepted_by_cli_parser(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "missing.wav",
            srt_path=self.srt_path,
            provider="openai",
            model="whisper-1",
            base_url="https://api.openai.com/v1",
            strip_tail_punct="",
        )
        command = build_transcribe_command(request, executable=sys.executable, frozen=False)

        result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, check=False)

        self.assertEqual(result.returncode, 1)
        self.assertIn("文件不存在", result.stderr)
        self.assertNotIn("unrecognized arguments", result.stderr)

    def test_build_transcribe_command_frozen_openai_compatible_dispatches_flag(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="openai",
            base_url="https://relay.test/v1",
            model="custom-model",
        )

        command = build_transcribe_command(request, executable=Path("MAW"), frozen=True)

        self.assertEqual(command[:3], ["MAW", "--transcribe-openai", str(self.media_path)])
        import maw_gui

        self.assertTrue(maw_gui._is_transcription_invocation(command[1:]))

    def test_child_environment_openai_compatible_uses_custom_key_and_base_url(self) -> None:
        env = _child_environment(
            {},
            "sk-custom",
            provider="openai",
            base_url="https://relay.test/v1",
        )

        self.assertEqual(env["MAW_OPENAI_ASR_API_KEY"], "sk-custom")
        self.assertEqual(env["MAW_OPENAI_ASR_BASE_URL"], "https://relay.test/v1")
        self.assertNotIn("DASHSCOPE_API_KEY", env)

    def test_soniox_generator_help_declares_debug_raw(self) -> None:
        result = subprocess.run(
            [sys.executable, "-m", "maw.asr.soniox", "--help"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(result.returncode, 0, msg=result.stderr)
        self.assertIn("--debug-raw", result.stdout)

    def test_build_transcribe_command_qwen_audio_uses_hotword_file_mode(self) -> None:
        hotwords_file = self.root / "hotwords.txt"
        hotwords_file.write_text("张三\n阿里云\n", encoding="utf-8")
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            model="qwen-audio-3.0-asr-flash-filetrans",
            qwen_audio_hotwords_file=str(hotwords_file),
            qwen_audio_hotwords="不会被使用",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--hotword-file") + 1], str(hotwords_file))
        self.assertNotIn("--hotword", command)

    def test_build_transcribe_command_frozen_mode_dispatches_same_executable(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path)

        command = build_transcribe_command(request, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[:3], ["MAW.exe", "--transcribe", str(self.media_path)])
        self.assertIn("--json", command)
        self.assertIn("--no-html", command)
        self.assertEqual(command.count("--with-waveform"), 1)

    def test_build_transcribe_command_uses_managed_runtime_for_frozen_local_asr(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            engine="funasr",
            model="paraformer-zh",
            model_path="C:\\Users\\Demo\\model-cache",
            runtime_python="C:\\Users\\Demo\\AppData\\Local\\MAW\\local-runtime\\Scripts\\python.exe",
        )

        command = build_transcribe_command(request, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[0], request.runtime_python)
        self.assertIn("local-runtime", command[1])
        self.assertTrue(Path(command[1]).as_posix().endswith("/maw/asr/local.py"))
        self.assertNotIn("--transcribe-local", command)
        self.assertIn("--engine", command)
        self.assertIn("funasr", command)

    def test_build_transcribe_command_passes_moss_speaker_colors(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            engine="moss",
            model="OpenMOSS-Team/MOSS-Transcribe-Diarize",
            runtime_python="moss-python",
            speaker_colors=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertIn("--speaker-colors", command)

    def test_run_transcription_passes_api_key_only_in_child_environment(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            api_key="secret-key",
            workspace_id="workspace-123",
            ui_language="en",
            generate_html=False,
        )
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")
        events: list[str] = []

        class FakeProcess:
            returncode = 0
            stdout = ["started\n", "done\n"]

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()) as popen:
            with mock.patch(
                "maw.gui_workflow.render_editor_html",
                return_value=self.root / "_maw" / "out.edit.html",
            ) as render_html:
                result = run_transcription(request, on_event=events.append)

        kwargs = popen.call_args.kwargs
        self.assertEqual(kwargs["env"]["DASHSCOPE_API_KEY"], "secret-key")
        self.assertEqual(kwargs["env"]["DASHSCOPE_WORKSPACE_ID"], "workspace-123")
        if sys.platform == "win32":
            self.assertTrue(kwargs["creationflags"] & subprocess.CREATE_NEW_PROCESS_GROUP)
        else:
            self.assertTrue(kwargs["start_new_session"])
        self.assertNotEqual(os.environ.get("DASHSCOPE_API_KEY"), "secret-key")
        self.assertEqual(events, ["started", "done"])
        self.assertEqual(result.srt_path, self.srt_path)
        self.assertEqual(result.json_path, self.srt_path.with_suffix(".mosp"))
        self.assertIsNone(result.html_path)
        render_html.assert_not_called()

    def _run_and_capture_env_and_events(self, request: TranscriptionRequest) -> tuple[dict[str, str], list[str]]:
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")

        class FakeProcess:
            returncode = 0
            stdout = ["done\n"]

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        events: list[str] = []
        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()) as popen:
            run_transcription(request, on_event=events.append)
        return popen.call_args.kwargs["env"], events

    def test_run_transcription_test_run_passes_keyframes_limit_to_child(self) -> None:
        """Given a quick-test request, When launching the child, Then the picture cache shares the audio trim range."""
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            test_run=True,
            generate_html=False,
        )
        env, events = self._run_and_capture_env_and_events(request)
        self.assertEqual(env["MAW_MEDIA_KEYFRAMES_LIMIT"], "120")
        self.assertNotEqual(env.get("MAW_MEDIA_KEYFRAMES"), "0",
            "快速测试只限范围，不得注入整体关闭开关")
        self.assertIn("[info] 快速测试模式：画面缓存只生成前 2 分钟", events)

    def test_run_transcription_without_test_run_keeps_full_media_cache(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            generate_html=False,
        )
        env, events = self._run_and_capture_env_and_events(request)
        self.assertNotIn("MAW_MEDIA_KEYFRAMES_LIMIT", env)
        self.assertFalse(any("快速测试" in line for line in events))

    def _run_local_transcription_and_capture_env(self) -> dict[str, str]:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            api_key="",
            provider="local",
            runtime_python="runtime-python",
            ui_language="en",
        )
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")

        class FakeProcess:
            returncode = 0
            stdout = ["done\n"]

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()) as popen:
            with mock.patch(
                "maw.gui_workflow.render_editor_html",
                return_value=self.root / "_maw" / "out.edit.html",
            ):
                run_transcription(request)
        return popen.call_args.kwargs["env"]

    def test_run_transcription_drops_bundled_library_path_for_host_runtime_python(self) -> None:
        """回归：本地引擎子进程跑在托管 venv 的宿主解释器上，不能用包内旧动态库。

        继承 ``_internal`` 会让宿主的 pyexpat / _ssl / _hashlib 导入失败，
        本地引擎连模型下载都起不来。
        """
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", True, create=True):
                with mock.patch.dict(os.environ, {"LD_LIBRARY_PATH": "/app/_internal"}):
                    env = self._run_local_transcription_and_capture_env()

        self.assertNotIn("LD_LIBRARY_PATH", env)

    def test_run_transcription_keeps_library_path_when_not_frozen(self) -> None:
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", False, create=True):
                with mock.patch.dict(os.environ, {"LD_LIBRARY_PATH": "/opt/cuda/lib64"}):
                    env = self._run_local_transcription_and_capture_env()

        self.assertEqual(env["LD_LIBRARY_PATH"], "/opt/cuda/lib64")

    def test_terminate_process_tree_uses_windows_taskkill_for_descendants(self) -> None:
        class FakeProcess:
            pid = 4321
            returncode: int | None = None

            def poll(self) -> int | None:
                return self.returncode

            def wait(self, timeout: float | None = None) -> int:
                self.returncode = 0
                return 0

            def terminate(self) -> None:
                self.returncode = -15

            def kill(self) -> None:
                self.returncode = -9

        fake = FakeProcess()
        with mock.patch("maw.gui_platform.sys.platform", "win32"):
            with mock.patch("maw.gui_platform.subprocess.run", return_value=mock.Mock(returncode=0)) as taskkill:
                terminate_process_tree(fake)

        taskkill.assert_called_once()
        self.assertEqual(taskkill.call_args.args[0], ["taskkill", "/PID", "4321", "/T", "/F"])

    def test_terminate_process_tree_reaps_an_already_exited_root(self) -> None:
        class FakeProcess:
            pid = 4321
            returncode: int | None = 0
            waited = False

            def poll(self) -> int | None:
                return self.returncode

            def wait(self, timeout: float | None = None) -> int:
                self.waited = True
                return 0

        fake = FakeProcess()
        with mock.patch("maw.gui_platform.sys.platform", "win32"):
            terminate_process_tree(fake)

        self.assertTrue(fake.waited)

    def test_terminate_registered_windows_job_closes_handle_after_kill(self) -> None:
        for prefer_job in (False, True):
            with self.subTest(prefer_job=prefer_job):
                process = mock.Mock(pid=4321, _maw_job_handle=123)
                process.poll.return_value = None
                calls = mock.Mock()
                calls.taskkill.return_value = True
                calls.kernel32.TerminateJobObject.return_value = 1
                with (mock.patch("maw.gui_platform.sys.platform", "win32"),
                      mock.patch("ctypes.WinDLL", return_value=calls.kernel32, create=True),
                      mock.patch("maw.gui_platform._taskkill_process_tree", calls.taskkill)):
                    if prefer_job:
                        terminate_process_tree(process, prefer_registered_job=True)
                    else:
                        terminate_process_tree(process)
                expected = [] if prefer_job else [mock.call.taskkill(4321)]
                expected.extend((mock.call.kernel32.TerminateJobObject(123, 1),
                                 mock.call.kernel32.CloseHandle(123)))
                self.assertEqual(calls.mock_calls, expected)
                process.wait.assert_called_once_with(timeout=5.0)
                self.assertIsNone(process._maw_job_handle)

    def test_decode_process_output_accepts_utf8_and_bom(self) -> None:
        self.assertEqual(_decode_process_output("已开始\n"), "已开始\n")
        self.assertEqual(
            _decode_process_output(b"\xef\xbb\xbf\xe5\xb7\xb2\xe5\xbc\x80\xe5\xa7\x8b\n"),
            "已开始\n",
        )

    def test_decode_process_output_falls_back_to_windows_gbk(self) -> None:
        value = "上传失败：文件格式不支持\n".encode("cp936")
        self.assertEqual(_decode_process_output(value), "上传失败：文件格式不支持\n")

    @mock.patch("maw.editor_entry_policy.app_version", new=lambda: "1.9.0")
    def test_legacy_html_pipeline_forwards_requested_gui_language(self) -> None:
        """Keep the old positive interface check scoped to the supported 1.x entry."""
        self.srt_path.write_text("1\n", encoding="utf-8")
        project = self.srt_path.with_suffix(".mosp")
        project.write_text('{"segments":[{"start":0,"end":1000,"text":"test"}]}', encoding="utf-8")

        class FakeProcess:
            returncode = 0
            stdout = []

            def poll(self):
                return 0

            def wait(self, timeout=None):
                return 0

        html = self.root / "_maw" / "out.edit.html"
        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()), \
             mock.patch("maw.gui_workflow.render_editor_html", return_value=html) as render:
            result = run_transcription(TranscriptionRequest(
                media_path=self.media_path, srt_path=self.srt_path, ui_language="en", generate_html=True))
        self.assertEqual(result.html_path, html)
        render.assert_called_once_with(project, self.media_path, html, "en")

    @mock.patch("maw.editor_entry_policy.app_version", new=lambda: "1.9.0")
    def test_render_editor_html_embeds_requested_gui_language(self) -> None:
        json_path = self.srt_path.with_suffix(".mosp")
        html_path = self.srt_path.with_suffix(".edit.html")
        json_path.write_text(json.dumps({"segments": []}), encoding="utf-8")

        result = render_editor_html(json_path, self.media_path, html_path, "en")

        self.assertEqual(result, html_path)
        page = html_path.read_text(encoding="utf-8")
        self.assertRegex(page, r'typeof\s*"en"')
        self.assertNotIn("__UI_LANGUAGE_JSON__", page)

    @mock.patch("maw.editor_entry_policy.app_version", new=lambda: "1.9.0")
    def test_render_editor_html_embeds_bwf_time_reference(self) -> None:
        json_path = self.srt_path.with_suffix('.mosp')
        html_path = self.srt_path.with_suffix('.edit.html')
        media_path = self.root / 'recording.wav'
        json_path.write_text(json.dumps({'segments': []}), encoding='utf-8')
        _write_bwf_wav(media_path, 48000, 8895762)

        result = render_editor_html(json_path, media_path, html_path)
        self.assertEqual(result, html_path)
        page = html_path.read_text(encoding='utf-8')
        self.assertIn('"sample_rate": 48000', page)
        self.assertIn('"time_reference_samples": 8895762', page)

    def test_child_environment_forces_unbuffered_python_stdout(self) -> None:
        env = _child_environment({"PYTHONUNBUFFERED": "0"}, "secret-key", "workspace-123")

        self.assertEqual(env["PYTHONUNBUFFERED"], "1")
        self.assertEqual(env["PYTHONUTF8"], "1")
        self.assertEqual(env["PYTHONIOENCODING"], "utf-8:replace")
        self.assertEqual(env["DASHSCOPE_API_KEY"], "secret-key")
        self.assertEqual(env["DASHSCOPE_WORKSPACE_ID"], "workspace-123")

    def test_child_environment_prepends_ffmpeg_path_directory(self) -> None:
        ffmpeg_dir = self.root / "ffmpeg" / "bin"
        ffmpeg_dir.mkdir(parents=True)
        ffmpeg_exe = ffmpeg_dir / "ffmpeg.exe"
        ffmpeg_exe.write_bytes(b"exe")

        env = _child_environment({"PATH": "C:\\Windows", "FFMPEG_PATH": str(ffmpeg_exe)}, "", "")

        self.assertEqual(env["PATH"].split(os.pathsep)[0], str(ffmpeg_dir))

    def test_child_environment_moves_configured_ffmpeg_directory_to_front(self) -> None:
        ffmpeg_dir = self.root / "ffmpeg" / "bin"
        ffmpeg_dir.mkdir(parents=True)
        (ffmpeg_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")).write_bytes(b"exe")
        (ffmpeg_dir / ("ffprobe.exe" if os.name == "nt" else "ffprobe")).write_bytes(b"exe")
        other_dir = self.root / "other"
        other_dir.mkdir()
        inherited_path = os.pathsep.join((str(other_dir), str(ffmpeg_dir), str(ffmpeg_dir)))

        with mock.patch("maw.gui_workflow.MACOS_FFMPEG_CANDIDATE_DIRECTORIES", ()):
            with mock.patch("maw.gui_workflow.load_env", return_value={}):
                env = _child_environment(
                    {"PATH": inherited_path, "FFMPEG_PATH": str(ffmpeg_dir)}, "", ""
                )

        self.assertEqual(env["PATH"].split(os.pathsep), [str(ffmpeg_dir), str(other_dir)])

    def test_child_environment_uses_bundled_ffmpeg_when_no_path_is_configured(self) -> None:
        ffmpeg_dir = self.root / "ffmpeg" / "bin"
        ffmpeg_dir.mkdir(parents=True)
        (ffmpeg_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")).write_bytes(b"exe")
        (ffmpeg_dir / ("ffprobe.exe" if os.name == "nt" else "ffprobe")).write_bytes(b"exe")

        with mock.patch("maw.ffmpeg.bundled_ffmpeg_directories", return_value=(ffmpeg_dir,)):
            with mock.patch("maw.gui_workflow.load_env", return_value={}):
                env = _child_environment({"PATH": "C:\\Windows"}, "", "")

        self.assertEqual(env["PATH"].split(os.pathsep)[0], str(ffmpeg_dir))

    def test_child_environment_uses_release_root_ffmpeg_in_frozen_mode(self) -> None:
        app_root = self.root / "MAW"
        ffmpeg_dir = app_root / "ffmpeg" / "bin"
        ffmpeg_dir.mkdir(parents=True)
        (ffmpeg_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")).write_bytes(b"exe")
        (ffmpeg_dir / ("ffprobe.exe" if os.name == "nt" else "ffprobe")).write_bytes(b"exe")

        with mock.patch("maw.gui_workflow.sys.frozen", True, create=True):
            with mock.patch("maw.gui_workflow.sys.executable", str(app_root / "MAW.exe")):
                with mock.patch("maw.gui_workflow.load_env", return_value={}):
                    env = _child_environment({"PATH": "C:\\Windows"}, "", "")

        self.assertEqual(env["PATH"].split(os.pathsep)[0], str(ffmpeg_dir))

    def test_child_environment_appends_macos_candidate_directories(self) -> None:
        # 本用例验证「继承 PATH + 追加 macOS 候选目录」的顺序语义；候选目录
        # 必须用不包含真实 ffmpeg 的临时目录。真实 Homebrew 路径在装了
        # FFmpeg 的机器上会被候选探测命中并前置进 PATH，断言随机器变化。
        homebrew = self.root / "homebrew" / "bin"
        local = self.root / "usr" / "local" / "bin"
        with mock.patch.object(sys, "platform", "darwin"):
                with mock.patch("maw.gui_workflow.MACOS_FFMPEG_CANDIDATE_DIRECTORIES", (str(homebrew), str(local))):
                    with mock.patch("maw.ffmpeg.shutil.which", return_value=None):
                        with mock.patch("maw.gui_workflow.load_env", return_value={}):
                            env = _child_environment({"PATH": "/usr/bin"}, "", "")

        self.assertEqual(
            env["PATH"].split(os.pathsep),
            ["/usr/bin", str(homebrew), str(local)],
        )

    def test_run_transcription_reports_child_pid_after_popen(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path, generate_html=False)
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")
        started: list[int] = []

        class FakeProcess:
            pid = 4321
            returncode = 0
            stdout = []

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()):
            with mock.patch("maw.gui_workflow.render_editor_html", return_value=None):
                run_transcription(request, on_process_start=started.append)

        self.assertEqual(started, [4321])

    def test_run_transcription_failure_carries_child_output(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path)
        events: list[str] = []

        class FakeProcess:
            pid = 4321
            returncode = 1
            stdout = ["[info] 提交任务...\n".encode(), "错误: 识别请求失败\n".encode()]

            def poll(self) -> int | None:
                return 1

            def wait(self, timeout: float | None = None) -> int:
                return 1

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()):
            with self.assertRaises(TranscriptionProcessError) as raised:
                run_transcription(request, on_event=events.append)

        self.assertEqual(raised.exception.exit_code, 1)
        self.assertTrue(any("识别请求失败" in line for line in raised.exception.output))
        self.assertIn("识别请求失败", str(raised.exception))
        self.assertTrue(any("提交任务" in event for event in events))

    @mock.patch("maw.editor_entry_policy.app_version", new=lambda: "1.9.0")
    def test_run_transcription_keeps_json_when_optional_html_render_fails(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path)
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")
        events: list[str] = []

        class FakeProcess:
            pid = 4321
            returncode = 0
            stdout = []

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()):
            with mock.patch("maw.gui_workflow.render_editor_html", side_effect=ValueError("invalid preview")):
                result = run_transcription(request, on_event=events.append)

        self.assertEqual(result.json_path, self.srt_path.with_suffix(".mosp"))
        self.assertIsNone(result.html_path)
        self.assertTrue(any("SRT/JSON 已保留" in event for event in events))

    def test_run_transcription_cancels_running_process(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path)
        cancel_event = Event()
        cancel_event.set()

        class FakeProcess:
            returncode = None
            stdout = []
            terminated = False

            def poll(self) -> int | None:
                return None

            def terminate(self) -> None:
                self.terminated = True

            def wait(self, timeout: float | None = None) -> int:
                self.returncode = -15
                return -15

            def kill(self) -> None:
                self.returncode = -9

        fake = FakeProcess()
        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=fake) as popen:
            with self.assertRaises(Exception) as raised:
                run_transcription(request, cancel_event=cancel_event)

        popen.assert_not_called()
        self.assertFalse(fake.terminated)
        self.assertIn("cancelled", str(raised.exception).lower())

    def test_run_transcription_cancels_quiet_process_promptly(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path)
        cancel_event = Event()
        outcome: list[BaseException] = []
        release_stdout = Event()

        class QuietStdout:
            def __iter__(self) -> "QuietStdout":
                return self

            def __next__(self) -> str:
                release_stdout.wait()
                raise StopIteration

        class QuietProcess:
            returncode = None
            stdout = QuietStdout()

            def poll(self) -> int | None:
                return self.returncode

            def wait(self, timeout: float | None = None) -> int:
                self.returncode = 0
                return 0

            def terminate(self) -> None:
                self.returncode = -15
                release_stdout.set()

            def kill(self) -> None:
                self.returncode = -9
                release_stdout.set()

        def run() -> None:
            try:
                run_transcription(request, cancel_event=cancel_event)
            except BaseException as exc:
                outcome.append(exc)

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=QuietProcess()):
            worker = threading.Thread(target=run)
            worker.start()
            time.sleep(0.2)
            cancel_event.set()
            worker.join(timeout=0.5)
            ignored_cancellation = worker.is_alive()
            release_stdout.set()
            worker.join(timeout=1)

        self.assertFalse(ignored_cancellation, "quiet subprocess ignored cancellation")
        self.assertEqual(len(outcome), 1)
        self.assertIn("cancelled", str(outcome[0]).lower())

    def test_build_transcribe_command_soniox_uses_soniox_script_without_region(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="soniox",
            model="stt-async-v5",
            language="zh",
            api_key="secret-key",
            speaker_colors=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[0], "python.exe")
        self.assertEqual(command[1:3], ["-m", "maw.asr.soniox"])
        self.assertEqual(command[3], str(self.media_path))
        self.assertIn("--json", command)
        self.assertIn("--no-html", command)
        self.assertIn("--speaker-colors", command)
        self.assertEqual(command[command.index("--output") + 1], str(self.srt_path))
        self.assertEqual(command[command.index("--model") + 1], "stt-async-v5")
        self.assertEqual(command[command.index("--language") + 1], "zh")
        self.assertEqual(command.count("--with-waveform"), 1)
        self.assertNotIn("--region", command)

    def test_build_transcribe_command_local_routes_to_local_cli(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            model="Qwen/Qwen3-ASR-0.6B",
            engine="qwen-asr",
            model_path="D:\\Models\\qwen",
            device="cpu",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[1:3], ["-m", "maw.asr.local"])
        self.assertIn("--engine", command)
        self.assertEqual(command[command.index("--model") + 1], "Qwen/Qwen3-ASR-0.6B")
        self.assertEqual(command[command.index("--model-path") + 1], "D:\\Models\\qwen")
        self.assertEqual(command[command.index("--device") + 1], "cpu")
        self.assertNotIn("--region", command)

    def test_build_transcribe_command_passes_optional_alignment_model_for_local_cli(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            model="Qwen/Qwen3-ASR-0.6B",
            engine="qwen-asr",
            alignment_model="qwen3-forced-aligner-0.6b",
            alignment_model_path="D:\\Models\\aligners",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--alignment-model") + 1], "qwen3-forced-aligner-0.6b")
        self.assertEqual(command[command.index("--alignment-model-path") + 1], "D:\\Models\\aligners")

    def test_build_transcribe_command_passes_firered_punc_mode_only_to_firered(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            model="firered-asr2-ctc",
            engine="firered",
            firered_punc="none",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[command.index("--firered-punc") + 1], "none")

        qwen = build_transcribe_command(
            TranscriptionRequest(
                media_path=self.media_path,
                srt_path=self.srt_path,
                provider="local",
                model="Qwen/Qwen3-ASR-0.6B",
                engine="qwen-asr",
            ),
            executable=Path("python.exe"),
            frozen=False,
        )
        self.assertNotIn("--firered-punc", qwen)

    def test_build_transcribe_command_defers_moss_alignment_to_shared_runtime(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="local",
            model="OpenMOSS-Team/MOSS-Transcribe-Diarize",
            engine="moss",
            alignment_model="qwen3-forced-aligner-0.6b",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertNotIn("--alignment-model", command)
        self.assertNotIn("--alignment-model-path", command)

    def test_build_transcribe_command_frozen_local_dispatches_local_flag(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path, provider="local")

        command = build_transcribe_command(request, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[:3], ["MAW.exe", "--transcribe-local", str(self.media_path)])
        self.assertNotIn("secret-key", " ".join(command))

    def test_build_transcribe_command_funasr_uses_dashscope_script_and_speaker_colors(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="qwen",
            model="fun-asr",
            language="zh",
            region="beijing",
            speaker_colors=True,
        )

        command = build_transcribe_command(
            request,
            executable=Path("python.exe"),
            frozen=False,
        )

        self.assertEqual(command[1:3], ["-m", "maw.asr.qwen"])
        self.assertEqual(command[command.index("--model") + 1], "fun-asr")
        self.assertEqual(command[command.index("--language") + 1], "zh")
        self.assertEqual(command[command.index("--region") + 1], "beijing")
        self.assertIn("--speaker-colors", command)

    def test_build_transcribe_command_soniox_omits_speaker_colors_and_leaked_qwen_model(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="soniox",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertNotIn("--speaker-colors", command)
        self.assertEqual(command.count("--with-waveform"), 1)
        # dataclass 默认 model 是 Qwen 的；泄漏到 soniox 请求时应省略 --model，
        # 让 CLI 回退到 SONIOX_MODEL / stt-async-v5
        self.assertNotIn("--model", command)

    def test_build_transcribe_command_frozen_soniox_dispatches_soniox_flag(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path, provider="soniox")

        command = build_transcribe_command(request, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[:3], ["MAW.exe", "--transcribe-soniox", str(self.media_path)])
        self.assertEqual(command.count("--with-waveform"), 1)

    def test_build_transcribe_command_frozen_tencent_dispatches_tencent_flag(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="tencent",
            model="16k_zh_en_2.0",
        )

        command = build_transcribe_command(request, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[:3], ["MAW.exe", "--transcribe-tencent", str(self.media_path)])
        self.assertIn("--model", command)

    def test_build_transcribe_command_moss_passes_model_keyterms_and_colors(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="moss",
            model="moss-transcribe-diarize-pro",
            moss_keyterms=("MOSS", "模思智能"),
            speaker_colors=True,
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[1:3], ["-m", "maw.asr.moss"])
        self.assertEqual(command[command.index("--model") + 1], "moss-transcribe-diarize-pro")
        self.assertEqual(command.count("--keyterm"), 2)
        self.assertEqual(command[command.index("--keyterm") + 1], "MOSS")
        self.assertIn("--speaker-colors", command)
        # MOSS 自动识别语言：不下发 --language
        self.assertNotIn("--language", command)

    def test_build_transcribe_command_moss_omits_optionals_by_default(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            provider="moss",
            model="moss-transcribe-diarize-pro",
        )

        command = build_transcribe_command(request, executable=Path("python.exe"), frozen=False)

        self.assertNotIn("--keyterm", command)
        self.assertNotIn("--speaker-colors", command)
        self.assertNotIn("--language", command)
        self.assertEqual(command.count("--with-waveform"), 1)

    def test_build_transcribe_command_frozen_moss_dispatches_moss_flag(self) -> None:
        request = TranscriptionRequest(media_path=self.media_path, srt_path=self.srt_path, provider="moss")

        command = build_transcribe_command(request, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[:3], ["MAW.exe", "--transcribe-moss", str(self.media_path)])

    def test_child_environment_moss_uses_moss_key_only(self) -> None:
        env = _child_environment({}, "secret-key", "workspace-123", "moss")

        self.assertEqual(env["MOSS_API_KEY"], "secret-key")
        self.assertNotIn("DASHSCOPE_API_KEY", env)
        self.assertNotIn("DASHSCOPE_WORKSPACE_ID", env)
        self.assertNotIn("VOLC_API_KEY", env)

    def test_child_environment_soniox_uses_soniox_key_only(self) -> None:
        env = _child_environment({}, "secret-key", "workspace-123", "soniox")

        self.assertEqual(env["SONIOX_API_KEY"], "secret-key")
        self.assertNotIn("DASHSCOPE_API_KEY", env)
        self.assertNotIn("DASHSCOPE_WORKSPACE_ID", env)
        self.assertEqual(env["PYTHONUNBUFFERED"], "1")

    def test_child_environment_tencent_injects_secret_id_and_system_secret_key(self) -> None:
        env = _child_environment(
            {"TENCENT_SECRET_KEY": "system-secret"}, "secret-id", provider="tencent"
        )

        self.assertEqual(env["TENCENT_SECRET_ID"], "secret-id")
        self.assertEqual(env["TENCENT_SECRET_KEY"], "system-secret")
        self.assertNotIn("DASHSCOPE_API_KEY", env)

    def test_default_srt_path_uses_provider_tag(self) -> None:
        from maw.gui_workflow import default_srt_path

        self.assertEqual(default_srt_path(Path("clip.mp4"), attach_model_name=True).name, "clip.qwen-audio.srt")
        self.assertEqual(
            default_srt_path(Path("clip.mp4"), model="fun-asr", attach_model_name=True).name,
            "clip.fun-asr.srt",
        )
        self.assertEqual(
            default_srt_path(Path("clip.mp4"), model="qwen3-asr-flash-filetrans", attach_model_name=True).name,
            "clip.qwen3-asr-api.srt",
        )
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="soniox", attach_model_name=True).name, "clip.soniox.srt")
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="moss", attach_model_name=True).name, "clip.moss-pro.srt")
        self.assertEqual(
            default_srt_path(Path("clip.mp4"), test_run=True, attach_model_name=True).name,
            "clip.qwen-audio-test.srt",
        )
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="local", model="qwen3-asr-local", attach_model_name=True).name, "clip.qwen-asr-local.srt")
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="local", model="qwen3-asr-1.7b-local", attach_model_name=True).name, "clip.qwen3-asr-1.7b-local.srt")
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="local", model="sensevoice-small-local", attach_model_name=True).name, "clip.sensevoice-local.srt")
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="local", model="fun-asr-nano-local", attach_model_name=True).name, "clip.funasr-local.srt")
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="local", model="funasr-local", attach_model_name=True).name, "clip.funasr-local.srt")
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="local", model="firered-asr2-ctc-local", attach_model_name=True).name, "clip.firered-local.srt")

    def test_default_srt_path_attach_model_name_off_drops_all_tags(self) -> None:
        from maw.gui_workflow import default_srt_path

        self.assertEqual(default_srt_path(Path("clip.mp4"), attach_model_name=False).name, "clip.srt")
        self.assertEqual(default_srt_path(Path("clip.mp4"), provider="soniox", attach_model_name=False).name, "clip.srt")
        self.assertEqual(
            default_srt_path(Path("clip.mp4"), provider="local", model="sensevoice-small-local", attach_model_name=False).name,
            "clip.srt",
        )
        self.assertEqual(default_srt_path(Path("clip.mp4"), test_run=True, attach_model_name=False).name, "clip-test.srt")

    def test_default_srt_path_reads_attach_model_name_from_config(self) -> None:
        from maw.gui_workflow import default_srt_path

        config = SimpleNamespace(attach_model_name=False, output_subfolder=False)
        with mock.patch("maw.gui_workflow.effective_config", return_value=config):
            self.assertEqual(default_srt_path(Path("clip.mp4")).name, "clip.srt")

        config = SimpleNamespace(attach_model_name=True, output_subfolder=False)
        with mock.patch("maw.gui_workflow.effective_config", return_value=config):
            self.assertEqual(default_srt_path(Path("clip.mp4")).name, "clip.qwen-audio.srt")

    def test_default_srt_path_output_subfolder_places_srt_into_maw_root(self) -> None:
        from maw.gui_workflow import default_srt_path

        media = self.root / "clip.mp4"
        config = SimpleNamespace(attach_model_name=True, output_subfolder=True)
        with mock.patch("maw.gui_workflow.effective_config", return_value=config):
            with mock.patch("maw.output_naming.subfolder_prefs", return_value=(True, False)):
                self.assertEqual(default_srt_path(media), self.root / "_maw" / "clip.qwen-audio.srt")
                self.assertEqual(default_srt_path(media, attach_model_name=False), self.root / "_maw" / "clip.srt")

    def test_default_srt_path_output_subfolder_per_video_uses_video_maw_root(self) -> None:
        from maw.gui_workflow import default_srt_path

        media = self.root / "clip.mp4"
        config = SimpleNamespace(attach_model_name=True, output_subfolder=True)
        with mock.patch("maw.gui_workflow.effective_config", return_value=config):
            with mock.patch("maw.output_naming.subfolder_prefs", return_value=(True, True)):
                self.assertEqual(default_srt_path(media), self.root / "clip_maw" / "clip.qwen-audio.srt")

    def test_run_transcription_ignores_maw_stat_and_keeps_transcribed_paths(self) -> None:
        # RTF 进文件名已撤销：即使子进程输出 MAW_STAT，转写产物路径也保持转写前
        # 唯一确定路径，不再重命名；MAW_STAT 行仍会随进度事件透传给上层日志。
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            ui_language="zh",
            generate_html=False,
        )
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")
        events: list[str] = []

        class FakeProcess:
            returncode = 0
            stdout = ["MAW_STAT rtf=0.123\n", "[info] 完成\n"]

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()):
            result = run_transcription(request, on_event=events.append)

        self.assertEqual(result.srt_path, self.srt_path)
        self.assertEqual(result.json_path, self.srt_path.with_suffix(".mosp"))
        self.assertIsNone(result.html_path)
        self.assertTrue(self.srt_path.exists())
        self.assertTrue(self.srt_path.with_suffix(".mosp").exists())
        self.assertFalse((self.root / "out.0.12x.srt").exists())
        self.assertFalse((self.root / "out.0.12x.mosp").exists())
        self.assertIn("MAW_STAT rtf=0.123", events)

    @mock.patch("maw.editor_entry_policy.app_version", new=lambda: "1.9.0")
    def test_run_transcription_html_stays_on_transcribed_stem_with_maw_stat_present(self) -> None:
        request = TranscriptionRequest(
            media_path=self.media_path,
            srt_path=self.srt_path,
            ui_language="zh",
        )
        self.srt_path.write_text("1\n", encoding="utf-8")
        self.srt_path.with_suffix(".mosp").write_text('{"segments": [{"start": 0, "end": 1000, "text": "test"}]}\n', encoding="utf-8")

        class FakeProcess:
            returncode = 0
            stdout = ["MAW_STAT rtf=0.25\n"]

            def poll(self) -> int | None:
                return 0

            def wait(self, timeout: float | None = None) -> int:
                return 0

        with mock.patch("maw.gui_workflow.subprocess.Popen", return_value=FakeProcess()):
            with mock.patch("maw.gui_workflow.render_editor_html", return_value=None) as render_html:
                result = run_transcription(request)

        self.assertEqual(result.srt_path, self.srt_path)
        render_html.assert_called_once_with(
            self.srt_path.with_suffix(".mosp"),
            self.media_path,
            self.root / "_maw" / "out.edit.html",
            "zh",
        )

    def test_entrypoint_transcribe_soniox_help_dispatches_soniox_script(self) -> None:
        import maw_gui

        with self.assertRaises(SystemExit) as raised:
            maw_gui.main(["--transcribe-soniox", "--help"])

        self.assertEqual(raised.exception.code, 0)

    def test_build_serve_command_source_mode_uses_server_script(self) -> None:
        project_path = self.root / "project.json"
        media_path = self.root / "clip.mp4"

        command = build_serve_command(
            project_path,
            media_path,
            9876,
            executable=Path("python.exe"),
            frozen=False,
        )

        self.assertEqual(command[0], "python.exe")
        self.assertIn("serve.py", command[1])
        self.assertEqual(command[2], str(project_path))
        self.assertEqual(command[command.index("-m") + 1], str(media_path))
        self.assertEqual(command[command.index("--port") + 1], "9876")

    def test_build_serve_command_frozen_mode_dispatches_same_executable(self) -> None:
        project_path = self.root / "project.json"

        command = build_serve_command(project_path, None, 8765, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[:3], ["MAW.exe", "--serve", str(project_path)])
        self.assertNotIn("-m", command)
        self.assertEqual(command[command.index("--port") + 1], "8765")

    def test_build_serve_command_remembers_only_explicit_media_when_requested(self) -> None:
        project = self.root / "project.mosp"
        media = self.root / "clip.mp4"
        for frozen in (False, True):
            for remember in (False, True):
                for selected_media in (None, media):
                    with self.subTest(frozen=frozen, remember=remember, media=selected_media):
                        command = build_serve_command(project, selected_media, 8765, frozen=frozen, remember_media=remember)
                        self.assertEqual("--remember-media" in command, remember and selected_media is not None)

    def test_build_alignment_serve_command_source_mode_uses_standalone_server(self) -> None:
        project_path = self.root / "project.mosp"
        script_path = self.root / "script.txt"
        media_path = self.root / "clip.wav"

        command = build_alignment_serve_command(
            project_path,
            script_path,
            media_path,
            9877,
            gap_remove={
                "minimum_ms": 400,
                "threshold_db": -28,
                "hysteresis_db": 2,
                "lead_in_ms": 120,
                "lead_out_ms": 80,
            },
            executable=Path("python.exe"),
            frozen=False,
        )

        self.assertEqual(command[0], "python.exe")
        self.assertIn("server-align", command[1])
        self.assertIn("serve.py", command[1])
        self.assertEqual(command[2:4], [str(project_path), str(script_path)])
        self.assertEqual(command[command.index("--media") + 1], str(media_path))
        self.assertEqual(command[command.index("--gap-minimum-ms") + 1], "400")
        self.assertEqual(command[command.index("--gap-threshold-db") + 1], "-28")
        self.assertEqual(command[command.index("--gap-hysteresis-db") + 1], "2")
        self.assertEqual(command[command.index("--gap-lead-in-ms") + 1], "120")
        self.assertEqual(command[command.index("--gap-lead-out-ms") + 1], "80")
        self.assertEqual(command[command.index("--port") + 1], "9877")

    def test_build_alignment_serve_command_frozen_mode_dispatches_same_executable(self) -> None:
        project_path = self.root / "project.mosp"
        script_path = self.root / "script.txt"

        command = build_alignment_serve_command(
            project_path,
            script_path,
            None,
            9877,
            executable=Path("MAW.exe"),
            frozen=True,
        )

        self.assertEqual(command[:4], ["MAW.exe", "--serve-alignment", str(project_path), str(script_path)])
        self.assertNotIn("--media", command)
        self.assertEqual(command[command.index("--port") + 1], "9877")

    def test_build_serve_command_without_project_leaves_restore_to_server(self) -> None:
        command = build_serve_command(None, None, 8765, executable=Path("python.exe"), frozen=False)

        self.assertEqual(command[0], "python.exe")
        self.assertIn("serve.py", command[1])
        self.assertNotIn("--blank", command)
        self.assertNotIn("-m", command)
        self.assertEqual(command[command.index("--port") + 1], "8765")

    def test_build_serve_command_without_project_frozen_uses_serve_flag(self) -> None:
        command = build_serve_command(None, None, 8765, executable=Path("MAW.exe"), frozen=True)

        self.assertEqual(command[:2], ["MAW.exe", "--serve"])
        self.assertNotIn("--blank", command)
        self.assertEqual(command[command.index("--port") + 1], "8765")

    def test_entrypoint_smoke_import_argument_does_not_open_window(self) -> None:
        import maw_gui

        with mock.patch("maw.gui_web.run_app") as run_app, mock.patch("maw_gui.configure_utf8_stdio") as configure:
            exit_code = maw_gui.main(["--smoke-import"])

        self.assertEqual(exit_code, 0)
        run_app.assert_not_called()
        configure.assert_called_once_with()

    def test_entrypoint_alignment_server_dispatches_to_internal_server(self) -> None:
        import maw_gui

        with mock.patch("maw_gui._run_internal_alignment_serve", return_value=0) as run_server:
            self.assertEqual(maw_gui.main(["--serve-alignment", "project.mosp", "script.txt"]), 0)

        run_server.assert_called_once_with(["project.mosp", "script.txt"])
    def test_startup_error_log_path_uses_shared_maw_log_directory(self) -> None:
        import maw_gui

        with mock.patch.object(maw_gui.sys, "platform", "win32"), mock.patch.object(
            maw_gui.sys, "executable", str(self.root / "MAW.exe")
        ), mock.patch.object(maw_gui.sys, "frozen", True, create=True), mock.patch.dict(
            os.environ,
            {"LOCALAPPDATA": str(self.root / "LocalAppData"), "MAW_APP_DATA_ROOT": ""},
            clear=False,
        ):
            self.assertEqual(
                _startup_error_log_path(),
                self.root / "LocalAppData" / "MAW-Starlight" / "logs" / "launcher-startup.log",
            )

    def test_startup_error_fallback_uses_shared_maw_log_directory(self) -> None:
        import maw_gui

        with mock.patch("maw.app_paths.sys.platform", "win32"), mock.patch.dict(
            os.environ,
            {"LOCALAPPDATA": str(self.root / "LocalAppData"), "MAW_APP_DATA_ROOT": ""},
            clear=False,
        ):
            self.assertEqual(
                maw_gui._startup_error_fallback_log_path(),
                self.root / "LocalAppData" / "MAW-Starlight" / "logs" / "launcher-startup.log",
            )

    def test_startup_error_log_redacts_secret_assignments(self) -> None:
        import maw_gui

        target = self.root / "launcher-startup.log"
        error = RuntimeError("DASHSCOPE_API_KEY=dash-secret Authorization: Bearer bearer-secret")
        with mock.patch.object(maw_gui, "_startup_error_log_path", return_value=target), mock.patch.object(
            maw_gui, "_startup_error_fallback_log_path", return_value=target
        ):
            self.assertEqual(_write_startup_error_log(error), target)

        content = target.read_text(encoding="utf-8")
        self.assertNotIn("dash-secret", content)
        self.assertNotIn("bearer-secret", content)
        self.assertIn("[REDACTED]", content)

    def test_bare_media_opens_launcher_without_transcribing(self) -> None:
        import maw_gui

        video = self.root / "测试 [上集] 01.MP4"
        video.touch()
        with mock.patch("maw.gui_web.run_app") as launch, mock.patch("maw.cli.main", return_value=0) as cli:
            for media in (video, self.media_path):
                self.assertEqual(maw_gui.main([str(media)]), 0)
                launch.assert_called_once_with(startup_media=media.resolve())
                launch.reset_mock()
            cli.assert_not_called()
            for args in (["-i", str(video)], [str(self.root / "absent.mp4")], [str(video), str(video)]):
                self.assertEqual(maw_gui.main(args), 0)
                cli.assert_called_once_with(args)
                cli.reset_mock()
            launch.assert_not_called()

    def test_entrypoint_debug_aliases_configure_launcher_debug_modes(self) -> None:
        import maw_gui

        for argv, expected in (
            (["-dbg"], mock.call(debug=True, devtools=False)),
            (["--debug"], mock.call(debug=True, devtools=False)),
            (["-dt"], mock.call(debug=True, devtools=True)),
            (["--devtools"], mock.call(debug=True, devtools=True)),
        ):
            with self.subTest(argv=argv), mock.patch("maw.gui_web.run_app") as run_app:
                self.assertEqual(maw_gui.main(argv), 0)
                run_app.assert_called_once_with(**expected.kwargs, server_port=None, webview_editor=True)

    def test_entrypoint_gui_failure_uses_friendly_startup_boundary(self) -> None:
        import maw_gui

        error = RuntimeError(
            r"Failed to resolve Python.Runtime.Loader.Initialize from C:\MAW\_internal\pythonnet\runtime\Python.Runtime.dll"
        )
        log_path = Path(r"C:\Temp\launcher-startup.log")
        with mock.patch("maw_gui.sys.platform", "win32"):
            with mock.patch("maw_gui.main", side_effect=error):
                with mock.patch("maw_gui._write_startup_error_log", return_value=log_path):
                    with mock.patch("maw_gui._show_startup_error") as show_error:
                        exit_code = maw_gui.run_entrypoint([])

        self.assertEqual(exit_code, 1)
        show_error.assert_called_once_with(error, log_path, context=mock.ANY)
        self.assertIn("occurredAt", show_error.call_args.kwargs["context"])
        message = maw_gui._startup_error_message(error, log_path)
        self.assertIn("解除锁定", message)
        self.assertIn("完整解压", message)
        self.assertNotIn("Traceback", message)

    def test_entrypoint_unknown_windows_gui_shows_hint_then_reraises(self) -> None:
        import maw_gui

        error = RuntimeError("unrelated GUI failure")
        with mock.patch("maw_gui.sys.platform", "win32"):
            with mock.patch("maw_gui.main", side_effect=error):
                with mock.patch("maw_gui._show_unknown_startup_hint") as show_hint:
                    with self.assertRaises(RuntimeError) as raised:
                        maw_gui.run_entrypoint([])

        self.assertIs(raised.exception, error)
        show_hint.assert_called_once_with(context=mock.ANY, log_path=mock.ANY)

    def test_entrypoint_python_runtime_marker_is_not_owned_on_non_windows(self) -> None:
        import maw_gui

        error = RuntimeError("Python.Runtime.Loader.Initialize failed: Python.Runtime.dll")
        with mock.patch("maw_gui.sys.platform", "linux"):
            with mock.patch("maw_gui.main", side_effect=error):
                with mock.patch("maw_gui._write_startup_error_log") as write_log:
                    with mock.patch("maw_gui._show_startup_error") as show_error:
                        with mock.patch("maw_gui._show_unknown_startup_hint") as show_hint:
                            with self.assertRaises(RuntimeError) as raised:
                                maw_gui.run_entrypoint([])

        self.assertIs(raised.exception, error)
        write_log.assert_not_called()
        show_error.assert_not_called()
        show_hint.assert_not_called()

    def test_entrypoint_internal_failure_prints_concise_ffmpeg_error(self) -> None:
        import maw_gui

        error = FileNotFoundError(2, "not found", "ffprobe.exe")
        with mock.patch("maw_gui.sys.platform", "win32"):
            with mock.patch("maw_gui.main", side_effect=error):
                with mock.patch("maw_gui._show_startup_error") as show_error:
                    with mock.patch("builtins.print") as print_message:
                        exit_code = maw_gui.run_entrypoint(["--transcribe"])

        self.assertEqual(exit_code, 1)
        show_error.assert_not_called()
        self.assertIn("找不到 FFmpeg / FFprobe", str(print_message.call_args.args[0]))

    def test_entrypoint_tencent_internal_failure_prints_concise_ffmpeg_error(self) -> None:
        import maw_gui

        error = FileNotFoundError(2, "not found", "ffprobe.exe")
        with mock.patch("maw_gui.sys.platform", "win32"):
            with mock.patch("maw_gui.main", side_effect=error):
                with mock.patch("maw_gui._show_startup_error") as show_error:
                    with mock.patch("builtins.print") as print_message:
                        exit_code = maw_gui.run_entrypoint(["--transcribe-tencent"])

        self.assertEqual(exit_code, 1)
        show_error.assert_not_called()
        self.assertIn("找不到 FFmpeg / FFprobe", str(print_message.call_args.args[0]))

    def test_entrypoint_unknown_gui_failure_is_reraised_unchanged(self) -> None:
        import maw_gui

        error = RuntimeError("unrelated GUI failure")
        with mock.patch("maw_gui.sys.platform", "win32"):
            with mock.patch("maw_gui.main", side_effect=error):
                with mock.patch("maw_gui._show_startup_error") as show_error:
                    with mock.patch("maw_gui._show_unknown_startup_hint") as show_hint:
                        with self.assertRaises(RuntimeError) as raised:
                            maw_gui.run_entrypoint([])

        self.assertIs(raised.exception, error)
        show_error.assert_not_called()
        show_hint.assert_called_once_with(context=mock.ANY, log_path=mock.ANY)

    def test_entrypoint_unknown_internal_failure_is_reraised_unchanged(self) -> None:
        import maw_gui

        error = RuntimeError("unrelated transcription failure")
        with mock.patch("maw_gui.main", side_effect=error):
            with mock.patch("builtins.print") as print_message:
                with self.assertRaises(RuntimeError) as raised:
                    maw_gui.run_entrypoint(["--transcribe"])

        self.assertIs(raised.exception, error)
        print_message.assert_called_once()
        self.assertIn("[MAW v", print_message.call_args.args[0])

    def test_entrypoint_serve_ffmpeg_failure_is_not_reclassified(self) -> None:
        import maw_gui

        error = FileNotFoundError(2, "not found", "ffmpeg.exe")
        with mock.patch("maw_gui.sys.platform", "win32"):
            with mock.patch("maw_gui.main", side_effect=error):
                with mock.patch("builtins.print") as print_message:
                    with self.assertRaises(FileNotFoundError) as raised:
                        maw_gui.run_entrypoint(["--serve"])

        self.assertIs(raised.exception, error)
        print_message.assert_not_called()

    def test_ffmpeg_missing_boundary_does_not_match_generic_file_error(self) -> None:
        with mock.patch("maw_gui.sys.platform", "win32"):
            self.assertTrue(_is_ffmpeg_missing_error(FileNotFoundError(2, "not found", "ffprobe.exe")))
            self.assertTrue(_is_ffmpeg_missing_error(RuntimeError("[WinError 2] ffmpeg.exe was not found")))
            self.assertFalse(_is_ffmpeg_missing_error(FileNotFoundError(2, "input media is missing", "clip.mp3")))
            self.assertFalse(_is_ffmpeg_missing_error(RuntimeError("[WinError 2] a configuration file was not found")))

    def test_debug_flag_with_transcription_arguments_remains_public_cli(self) -> None:
        import maw_gui

        with mock.patch("maw.cli.main", return_value=7) as cli_main:
            exit_code = maw_gui.main(["--debug", "--input", "clip.mp3"])

        self.assertEqual(exit_code, 7)
        cli_main.assert_called_once_with(["--debug", "--input", "clip.mp3"])

    def test_entrypoint_debug_port_is_forwarded_to_launcher(self) -> None:
        import maw_gui

        with mock.patch("maw.gui_web.run_app") as run_app:
            self.assertEqual(maw_gui.main(["-dbg", "--port", "8258"]), 0)

        run_app.assert_called_once_with(debug=True, devtools=False, server_port=8258, webview_editor=True)

    def test_entrypoint_help_subprocess_is_headless_safe(self) -> None:
        completed = subprocess.run(
            [sys.executable, str(ROOT / "maw_gui.py"), "--help"],
            check=False,
            capture_output=True,
            text=True,
        )

        self.assertEqual(completed.returncode, 0)
        self.assertIn("MAW 命令行", completed.stdout)
        self.assertIn("--server", completed.stdout)


if __name__ == "__main__":
    unittest.main()
