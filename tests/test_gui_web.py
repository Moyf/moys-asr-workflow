# pyright: reportAny=false, reportArgumentType=false, reportAttributeAccessIssue=false, reportImplicitOverride=false, reportIndexIssue=false, reportPrivateUsage=false, reportUnannotatedClassAttribute=false, reportUninitializedInstanceVariable=false, reportUnknownArgumentType=false, reportUnknownMemberType=false, reportUnusedCallResult=false, reportUnusedParameter=false

from __future__ import annotations


from tests.compact_assertions import CompactContainerAssertions
from tests.launcher_sources import launcher_sources_dedented, launcher_sources_text

import json
import os
import re
import sys
import tempfile
import threading
import time
import unittest
from collections.abc import Mapping
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from typing import final
from unittest import mock
from urllib.error import HTTPError, URLError


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def _canonical_test_path(value: str | os.PathLike[str]) -> str:
    """Compare paths after resolving platform-specific aliases and symlinks."""
    return os.path.normcase(os.path.realpath(os.fspath(value)))

from maw.gui_web import EDITOR_HEALTH_PROBE_PATH, EDITOR_HEALTH_PROBE_TIMEOUT, EventPump, LauncherApi, LauncherPaths, PreflightError, SERVER_START_TIMEOUT, _format_media_tool_progress, _is_ffmpeg_missing_failure, _is_ffmpeg_start_failure, _is_ffprobe_start_failure, _launcher_icon_path, _open_existing_path, _open_external, _port, _request_from_payload, _route_dropped_path, _wait_for_server, default_paths, run_app  # noqa: E402
from maw.gui_workflow import TranscriptionCancelledError, TranscriptionProcessError, TranscriptionRequest, TranscriptionResult  # noqa: E402
from maw.ffmpeg import FfmpegTools  # noqa: E402
from maw.local_log import LocalLogSink, TeeWriter  # noqa: E402
from maw.local_debug import local_debug_manifest_path  # noqa: E402
from maw.local_models import LocalModelStatus  # noqa: E402
from maw.local_runtime import LocalRuntimeCancelled, LocalRuntimeError  # noqa: E402
from maw.ocr_runtime import OcrRuntimeCancelled  # noqa: E402
from maw.postprocess import PostprocessStepError  # noqa: E402
from maw.postprocess_io import read_project  # noqa: E402
from maw.postprocess_llm import LlmClientError  # noqa: E402
from maw.postprocess_pipeline import PostprocessPipelineError, save_postprocess_plan  # noqa: E402
from maw.project_tracks import get_main_track, make_project  # noqa: E402
from maw.runtime_manifest import STATUS_INSTALLING, write_runtime_manifest  # noqa: E402
from maw.runtimes import LOCAL, OCR  # noqa: E402
from maw.runtimes.base import RuntimeStatus  # noqa: E402


class FakeWindow:
    def __init__(self) -> None:
        self.scripts: list[str] = []

    def evaluate_js(self, script: str) -> None:
        self.scripts.append(script)


@final
class GuiWebBridgeTests(CompactContainerAssertions, unittest.TestCase):
    def test_supporter_bridge_reads_snapshot_without_implicitly_refreshing(self) -> None:
        with mock.patch("maw.gui_web.SupporterDirectory") as directory:
            directory.return_value.snapshot.return_value = {"ok": True, "supporters": []}
            self.assertEqual(self.api.get_supporters(), {"ok": True, "supporters": []})
            self.api.get_supporters()
        directory.assert_called_once_with()
        directory.return_value.refresh.assert_not_called()

    def test_supporter_bridge_distinguishes_automatic_and_manual_refresh(self) -> None:
        with mock.patch("maw.gui_web.SupporterDirectory") as directory:
            self.api.get_supporters({"refresh": True, "automatic": True})
            self.api.get_supporters({"refresh": True})
        self.assertEqual(directory.return_value.refresh.call_args_list, [mock.call(automatic=True), mock.call(automatic=False)])

    def test_open_postprocess_folder_falls_back_after_intermediate_cleanup(self) -> None:
        self.api.postprocess_workspace_directory = self.root / "deleted-run"
        self.api.result = SimpleNamespace(srt_path=self.root / "final.srt")
        with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as opened:
            self.assertEqual(self.api.open_postprocess_folder(), {"ok": True})
        opened.assert_called_once_with(self.root)

    def test_partial_resegment_does_not_log_full_success(self) -> None:
        with mock.patch.object(self.api, "_emit") as emit:
            self.api._handle_postprocess_pipeline_event({"stage": "done", "fallbackBatches": 2})
        messages = [call.args[0].get("message", "") for call in emit.call_args_list]
        self.assertTrue(any("部分完成" in m and "2 批" in m for m in messages))
        self.assertFalse(any("全部完成" in m for m in messages))

    def test_pipeline_done_logs_final_comparison_paths(self) -> None:
        with mock.patch.object(self.api, "_emit") as emit:
            self.api._handle_postprocess_pipeline_event({
                "stage": "done", "skippedSteps": ["cleanup"],
                "warnings": ["AI 整理失败并保留输入"],
                "comparisonPaths": ["final/proofread.html", "final/translate.html"],
            })
        messages = [call.args[0].get("message", "") for call in emit.call_args_list]
        self.assertTrue(any("跳过 1 个失败的 AI 步骤" in message for message in messages))
        self.assertIn("[后处理报告] AI 整理失败并保留输入", messages)
        self.assertIn("[后处理] 处理前后对比：final/proofread.html", messages)
        self.assertIn("[后处理] 处理前后对比：final/translate.html", messages)

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.env_path = self.root / ".env"
        self.example_path = self.root / ".env.example"
        _ = self.example_path.write_text("DASHSCOPE_API_KEY=\nDASHSCOPE_REGION=beijing\n", encoding="utf-8")
        self.paths = LauncherPaths(root=self.root, env_path=self.env_path, launcher_html=self.root / "launcher.html")
        self.window = FakeWindow()
        self.api = LauncherApi(paths=self.paths, window_getter=lambda: self.window)
        # 输出布局与命名设置默认按「全部关」运行，避免读取开发者机器的真实 .env；
        # 各设置项用例在测试内部自行覆盖（见 test_default_output_honours_*）。
        gui_config_patcher = mock.patch(
            "maw.gui_workflow.effective_config",
            return_value=SimpleNamespace(output_subfolder=False, per_video_subfolder=False, attach_model_name=True),
        )
        gui_config_patcher.start()
        self.addCleanup(gui_config_patcher.stop)
        prefs_patcher = mock.patch("maw.output_naming.subfolder_prefs", return_value=(False, False))
        prefs_patcher.start()
        self.addCleanup(prefs_patcher.stop)

    def test_jev_is_shared_separately_without_echoing_the_key(self) -> None:
        from maw import editor_ai

        with mock.patch.dict(os.environ, {"MAW_JEV_API_KEY": "", "MAW_JEV_MODEL": ""}):
            before = editor_ai.read_settings(self.env_path)
            saved = self.api.save_jev_settings({"model": "jev-latest", "apiKey": "fake-verified"})
            self.assertTrue(saved["ok"])
            self.assertEqual(saved["jev"]["provider"], "typesafe")
            self.assertEqual(saved["jev"]["model"], "jev-latest")
            self.assertTrue(saved["jev"]["hasApiKey"])
            editor = editor_ai.read_settings(self.env_path)
            self.assertEqual(editor["jev"], saved["jev"])
            self.assertEqual(before["model"], editor["model"])
            self.assertNotIn("fake-verified", str(editor))
            editor_ai.write_settings(self.env_path, {"jev": {"model": "jev-next", "apiKey": ""}})
            launcher = self.api.get_config({"postprocessOnly": True})
            self.assertEqual(launcher["jev"]["model"], "jev-next")
            self.assertTrue(launcher["jev"]["hasApiKey"])
            self.assertNotIn("fake-verified", str(launcher))
            editor_ai.write_settings(self.env_path, {"jev": {"model": "jev-next", "clearApiKey": True}})
            self.assertFalse(self.api.get_config()["jev"]["hasApiKey"])

    def test_bailian_decision_shares_asr_credentials_and_preserves_typesafe(self) -> None:
        from maw import editor_ai

        with mock.patch.dict(os.environ, {"MAW_JEV_API_KEY": "", "MAW_JEV_MODEL": "",
                                          "DASHSCOPE_API_KEY": "fake-asr", "DASHSCOPE_REGION": "beijing",
                                          "DASHSCOPE_WORKSPACE_ID": "llm-example"}):
            self.api.save_jev_settings({"model": "jev-next", "apiKey": "fake-verified"})
            saved = self.api.save_jev_settings({"provider": "bailian"})
            editor = editor_ai.read_settings(self.env_path)["jev"]
            self.assertEqual(editor, saved["jev"])
            self.assertEqual(editor["model"], "decision-model")
            self.assertTrue(editor["hasApiKey"])
            self.assertNotIn("fake-", str(editor))
            self.assertNotIn("fake-asr", self.env_path.read_text(encoding="utf-8"))
            editor_ai.write_settings(self.env_path, {"jev": {"provider": "typesafe", "model": editor["typeSafeModel"]}})
            current = self.api.get_config({"postprocessOnly": True})["jev"]
            self.assertEqual(current["model"], "jev-next")
            self.assertTrue(current["hasApiKey"])

    def test_launcher_and_editor_share_effective_model_without_exposing_key(self) -> None:
        from maw import editor_ai

        provider = {"providerId": "custom", "baseUrl": "http://127.0.0.1:9001/v1"}
        self.assertTrue(self.api.save_postprocess_settings({
            **provider, "displayName": "Local", "model": "from-launcher",
        })["ok"])
        editor = editor_ai.read_settings(self.env_path)
        self.assertEqual(editor["providerId"], "custom")
        self.assertEqual(editor["model"], "from-launcher")
        self.assertEqual(next(p["label"] for p in editor["providers"] if p["selected"]), "Local")
        editor_ai.write_settings(self.env_path, {**provider, "model": "from-editor"})
        refreshed = self.api.get_config({"postprocessOnly": True})
        self.assertEqual(set(refreshed), {"postprocessProviders", "jev"})
        current = next(p for p in refreshed["postprocessProviders"] if p["selected"])
        self.assertEqual(current["model"], "from-editor")
        self.assertNotIn("apiKey", current)

    def test_ai_model_change_stops_toolbox_submission(self) -> None:
        for run in (self.api.run_ai_cleanup, self.api.run_llm_postprocess):
            result = run({"providerId": "deepseek", "expectedModel": "stale-model"})
            self.assertEqual(result["code"], "llm_config_changed")

    def test_ai_cleanup_notes_reach_the_manual_request(self) -> None:
        with mock.patch("maw.gui_web.process_ai_cleanup", return_value=SimpleNamespace()) as cleanup:
            result = self.api.run_ai_cleanup({"scriptPath": str(self.root / "script.txt"),
                                             "apiKey": "fake", "providerId": "deepseek",
                                             "notes": "  保留所有数字  "})
        self.assertTrue(result["ok"])
        self.assertEqual(cleanup.call_args.args[0].notes, "保留所有数字")
        self.assertFalse(cleanup.call_args.args[0].review_enabled)
        with mock.patch("maw.gui_web.process_ai_cleanup", return_value=SimpleNamespace()) as cleanup:
            self.api.run_ai_cleanup({"providerId": "deepseek", "apiKey": "fake", "reviewEnabled": True})
        self.assertTrue(cleanup.call_args.args[0].review_enabled)

    def test_ai_cleanup_stream_cancel_closes_response_and_writes_no_artifact(self) -> None:
        project = self.root / "cancel-cleanup.mosp"
        script = self.root / "cancel-cleanup.txt"
        project.write_text(
            json.dumps({
                "schema": "moy.asr.project.v1",
                "segments": [{
                    "id": "seg-1",
                    "start": 0,
                    "end": 1000,
                    "text": "你好",
                    "items": [
                        {"text": "你", "start": 0, "end": 500},
                        {"text": "好", "start": 500, "end": 1000},
                    ],
                }],
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        script.write_text("你好", encoding="utf-8")
        response = mock.Mock()
        response_closed = threading.Event()
        response.close.side_effect = response_closed.set

        def request_completion(_settings, _prompt, cues, *, on_delta, is_cancelled, on_response, **_kwargs):
            on_response(response)
            decisions = [
                {
                    "id": cue["id"],
                    "decision": "keep",
                    "reason": "与文稿对应",
                    "scriptLine": cue["scriptLine"],
                }
                for cue in cues
                if cue.get("contextOnly") != "true"
            ]
            content = json.dumps({"decisions": decisions}, ensure_ascii=False)
            try:
                on_delta("content", content)
                return {"choices": [{"message": {"content": content}}]}
            finally:
                on_response(None)

        emit_stream = self.api._emit_postprocess_stream

        def emit_then_cancel(kind, text, batch, *, operation_id=""):
            emit_stream(kind, text, batch, operation_id=operation_id)
            if kind == "content":
                cancelled = self.api.cancel_postprocess({"operationId": operation_id})
                self.assertEqual(cancelled, {"ok": True, "active": True, "cancelled": True})

        with (
            mock.patch("maw.postprocess_ai_cleanup._request_completion", side_effect=request_completion),
            mock.patch.object(self.api, "_emit_postprocess_stream", side_effect=emit_then_cancel),
        ):
            result = self.api.run_ai_cleanup({
                "projectPath": str(project),
                "scriptPath": str(script),
                "outputMode": "json",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "operationId": "ai-cleanup-cancel-test",
            })

        self.api.pump.flush()
        self.api.pump.shutdown()
        scripts = "\n".join(self.window.scripts)
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_cancelled")
        self.assertTrue(response_closed.wait(1), "response close runs asynchronously")
        response.close.assert_called_once_with()
        self.assertIn('"type": "postprocess_stream"', scripts)
        self.assertIn('"operationId": "ai-cleanup-cancel-test"', scripts)
        self.assertEqual(
            sorted(path.name for path in self.root.iterdir()),
            [".env.example", "cancel-cleanup.ai-cleanup-record.md", "cancel-cleanup.mosp", "cancel-cleanup.txt"],
        )

    def test_ai_cleanup_streams_each_batch_and_review_with_retry_reset(self) -> None:
        project = self.root / "stream-cleanup.mosp"
        script = self.root / "stream-cleanup.txt"
        project.write_text(
            json.dumps({
                "schema": "moy.asr.project.v1",
                "segments": [
                    {
                        "id": "trial",
                        "start": 0,
                        "end": 2000,
                        "text": "试麦试麦听得到吗",
                        "items": [
                            {"text": "试麦", "start": 0, "end": 500},
                            {"text": "试麦", "start": 500, "end": 1000},
                            {"text": "听得到吗", "start": 1000, "end": 2000},
                        ],
                    },
                    {
                        "id": "kept",
                        "start": 2000,
                        "end": 3000,
                        "text": "你好",
                        "items": [
                            {"text": "你", "start": 2000, "end": 2500},
                            {"text": "好", "start": 2500, "end": 3000},
                        ],
                    },
                ],
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        script.write_text("你好", encoding="utf-8")
        events: list[tuple[str, str, int, str]] = []
        request_count = 0

        def request_completion(_settings, prompt, cues, *, on_delta, on_response, **_kwargs):
            nonlocal request_count
            request_count += 1
            on_response(None)
            if request_count == 1:
                # Missing strings cannot be repaired by closing containers;
                # keep this a syntax retry within the same transport batch.
                content = '{"decisions":"unfinished'
            elif "第二道工序" in prompt:
                content = json.dumps({"reviews": []}, ensure_ascii=False)
            else:
                lines = []
                for cue in cues:
                    if cue.get("contextOnly") == "true":
                        continue
                    if cue["id"] == "c001":
                        lines.append(f"[{cue['id']}] ~~{cue['asrText']}~~ %删除：试麦%")
                    else:
                        lines.append(cue["sourceLine"])
                content = "\n".join(lines)
            on_delta("content", content)
            return {"choices": [{"message": {"content": content}}]}

        emit_stream = self.api._emit_postprocess_stream

        def record_stream(kind, text, batch, *, operation_id=""):
            events.append((kind, text, batch, operation_id))
            emit_stream(kind, text, batch, operation_id=operation_id)

        with (
            mock.patch("maw.postprocess_ai_cleanup.CLIPS_PER_REQUEST", 1),
            mock.patch("maw.postprocess_ai_cleanup._request_completion", side_effect=request_completion),
            mock.patch.object(self.api, "_emit_postprocess_stream", side_effect=record_stream),
        ):
            result = self.api.run_ai_cleanup({
                "projectPath": str(project),
                "scriptPath": str(script),
                "outputMode": "json",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "operationId": "ai-cleanup-batches-test",
                "reviewEnabled": True,
            })

        self.api.pump.shutdown()
        self.assertTrue(result["ok"])
        self.assertEqual(request_count, 5)  # Two initial batches, retry, and readthrough.
        self.assertEqual({event[2] for event in events}, {1, 2, 3, 4, 5})
        self.assertEqual(
            [(kind, batch) for kind, _text, batch, _operation in events if kind == "reset"],
            [("reset", 1), ("reset", 2), ("reset", 3), ("reset", 4), ("reset", 5)],
        )
        self.assertEqual(
            {batch for kind, _text, batch, _operation in events if kind == "content"},
            {1, 2, 3, 4, 5},
        )
        self.assertTrue(all(event[3] == "ai-cleanup-batches-test" for event in events))

    def test_ai_cleanup_loopback_stream_cancel_returns_promptly_and_discards_late_delta(self) -> None:
        import requests

        project = self.root / "cancel-loopback.mosp"
        script = self.root / "cancel-loopback.txt"
        project.write_text(
            json.dumps({
                "schema": "moy.asr.project.v1",
                "segments": [{
                    "id": "seg-1",
                    "start": 0,
                    "end": 1000,
                    "text": "你好",
                    "items": [
                        {"text": "你", "start": 0, "end": 500},
                        {"text": "好", "start": 500, "end": 1000},
                    ],
                }],
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        script.write_text("你好", encoding="utf-8")

        request_received = threading.Event()
        release_stream = threading.Event()
        late_chunk_sent = threading.Event()
        handler_finished = threading.Event()
        response_closed = threading.Event()
        first_delta = threading.Event()
        late_delta = threading.Event()
        stream_events: list[tuple[str, str, int, str]] = []
        stream_events_lock = threading.Lock()
        results: list[object] = []
        run_finished = threading.Event()

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, _format: str, *_args: object) -> None:
                return

            def do_POST(self) -> None:
                content_length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(content_length)
                try:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Transfer-Encoding", "chunked")
                    self.end_headers()

                    def write_chunk(payload: bytes) -> None:
                        self.wfile.write(f"{len(payload):X}\r\n".encode("ascii"))
                        self.wfile.write(payload + b"\r\n")
                        self.wfile.flush()

                    def event(content: str) -> bytes:
                        data = json.dumps(
                            {"choices": [{"delta": {"content": content}}]},
                            ensure_ascii=False,
                        ).encode("utf-8")
                        # requests.iter_lines uses 512-byte chunks by default;
                        # padding makes each event readable while the next is stalled.
                        return b"data: " + data + b"\n\n:" + b"x" * 600 + b"\n\n"

                    write_chunk(event("取消前已到达"))
                    request_received.set()
                    if not release_stream.wait(5):
                        return
                    write_chunk(event("取消后迟到内容"))
                    late_chunk_sent.set()
                    write_chunk(b"data: [DONE]\n\n:" + b"x" * 600 + b"\n\n")
                    self.wfile.write(b"0\r\n\r\n")
                    self.wfile.flush()
                except OSError:
                    # A successful cancellation may close the peer before all
                    # buffered chunks can be sent; cleanup remains bounded.
                    pass
                finally:
                    handler_finished.set()

        class QuietServer(ThreadingHTTPServer):
            def handle_error(self, _request, _client_address) -> None:
                # The client may close an intentionally stalled stream while
                # the handler is returning to read its next HTTP/1.1 request.
                return

        server = QuietServer(("127.0.0.1", 0), Handler)
        server.daemon_threads = True
        server_thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        server_thread.start()

        original_post = requests.Session.post

        def tracking_post(session, *args, **kwargs):
            response = original_post(session, *args, **kwargs)
            original_close = response.close

            def close_response() -> None:
                try:
                    original_close()
                finally:
                    response_closed.set()

            response.close = close_response
            return response

        emit_stream = self.api._emit_postprocess_stream

        def record_stream(kind, text, batch, *, operation_id=""):
            with stream_events_lock:
                stream_events.append((kind, text, batch, operation_id))
            emit_stream(kind, text, batch, operation_id=operation_id)
            if kind == "content" and "取消前已到达" in text:
                first_delta.set()
            if kind == "content" and "取消后迟到内容" in text:
                late_delta.set()

        operation_id = "loopback-stalled-sse-cancel"

        def run_cleanup() -> None:
            try:
                results.append(self.api.run_ai_cleanup({
                    "projectPath": str(project),
                    "scriptPath": str(script),
                    "outputMode": "json",
                    "providerId": "deepseek",
                    "apiKey": "sk-test",
                    "baseUrl": f"http://127.0.0.1:{server.server_port}/v1",
                    "model": "deepseek-chat",
                    "operationId": operation_id,
                }))
            except BaseException as error:
                results.append(error)
            finally:
                run_finished.set()

        runner = threading.Thread(target=run_cleanup, daemon=True)
        try:
            with (
                mock.patch.object(requests.Session, "post", new=tracking_post),
                mock.patch.object(self.api, "_emit_postprocess_stream", side_effect=record_stream),
            ):
                runner.start()
                self.assertTrue(request_received.wait(2), "loopback provider should send its first SSE chunk")
                self.assertTrue(first_delta.wait(2), "the first streamed delta should reach the bridge")

                cancel_started = time.monotonic()
                cancelled = self.api.cancel_postprocess({"operationId": operation_id})
                cancel_elapsed = time.monotonic() - cancel_started
                self.assertEqual(cancelled, {"ok": True, "active": True, "cancelled": True})
                self.assertLess(cancel_elapsed, 0.5, "cancel bridge must not wait on the blocked response close")
                self.assertTrue(run_finished.wait(1), "cancelled cleanup should return without waiting for SSE read")
                self.assertEqual(len(results), 1)
                self.assertIsInstance(results[0], dict)
                self.assertEqual(results[0]["code"], "postprocess_cancelled")  # type: ignore[index]

                # Resume only after cancellation. Late SSE content must be
                # discarded before delta delivery or artifact writing.
                release_stream.set()
                self.assertTrue(late_chunk_sent.wait(2), "server should send the delayed SSE event")
                self.assertTrue(handler_finished.wait(2), "loopback handler should finish within the bound")
                self.assertTrue(response_closed.wait(2), "async response close should eventually finish")
                self.assertFalse(late_delta.is_set(), "late SSE content must not be emitted after cancel")
                with stream_events_lock:
                    self.assertEqual(
                        [text for kind, text, _batch, _operation in stream_events if kind == "content"],
                        ["取消前已到达"],
                    )
                self.assertEqual(
                    sorted(path.name for path in self.root.iterdir()),
                    [".env.example", "cancel-loopback.ai-cleanup-record.md", "cancel-loopback.mosp", "cancel-loopback.txt"],
                    "cancelled streaming cleanup keeps only its trace and source inputs",
                )
        finally:
            release_stream.set()
            server.shutdown()
            server.server_close()
            server_thread.join(timeout=1)
            runner.join(timeout=1)
            self.api.pump.shutdown()
            self.assertFalse(server_thread.is_alive())
            self.assertFalse(runner.is_alive())
            _ = handler_finished.wait(1)

    def test_ai_cleanup_cancel_after_first_artifact_write_begins_is_rejected(self) -> None:
        import maw.postprocess_ai_cleanup as cleanup_core

        project = self.root / "commit-cleanup.mosp"
        script = self.root / "commit-cleanup.txt"
        project.write_text(
            json.dumps({"segments": [{"id": "seg-1", "start": 0, "end": 1000, "text": "你好"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        script.write_text("你好", encoding="utf-8")

        def request_completion(_settings, _prompt, cues, **_kwargs):
            return {"decisions": [
                {"id": cue["id"], "decision": "keep", "reason": "与文稿对应", "scriptLine": cue["scriptLine"]}
                for cue in cues
                if cue.get("contextOnly") != "true"
            ]}

        original_write = cleanup_core.write_artifacts

        def cancel_after_commit_starts(*args, **kwargs):
            cancelled = self.api.cancel_postprocess({"operationId": "ai-cleanup-commit-test"})
            self.assertEqual(cancelled, {"ok": True, "active": True, "cancelled": False})
            return original_write(*args, **kwargs)

        with (
            mock.patch("maw.postprocess_ai_cleanup._request_completion", side_effect=request_completion),
            mock.patch("maw.postprocess_ai_cleanup.write_artifacts", side_effect=cancel_after_commit_starts),
        ):
            result = self.api.run_ai_cleanup({
                "projectPath": str(project),
                "scriptPath": str(script),
                "outputMode": "json",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "operationId": "ai-cleanup-commit-test",
            })

        self.assertTrue(result["ok"])
        output_project = Path(str(result["projectPath"]))
        self.assertTrue(output_project.is_file())
        self.assertNotEqual(output_project, project)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_launcher_first_run_uses_existing_language_and_preferences(self) -> None:
        home = {key: str(self.root) for key in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA")}
        with mock.patch.dict(os.environ, home, clear=True):
            initial = self.api.get_config()
            self.assertTrue(initial["firstLauncherRun"])
            self.assertFalse(any(p["apiKey"] or p["maskedApiKey"] for p in initial["providers"]))
            self.assertTrue(self.api.save_prefs({"guiLang": "zh"})["ok"])
            self.assertFalse(self.api.get_config()["firstLauncherRun"])
            for setting in ("MAW_GUI_LAST_MODEL=fun-asr", "MAW_GUI_ZOOM_PERCENT=110", "DASHSCOPE_API_KEY=example"):
                with self.subTest(setting=setting):
                    self.env_path.write_text(setting + "\n", encoding="utf-8")
                    self.assertFalse(self.api.get_config()["firstLauncherRun"])

    def test_startup_media_only_reaches_the_trusted_launcher(self) -> None:
        video = self.root / "clip.mp4"
        api = LauncherApi(paths=self.paths, startup_media=video)
        self.assertEqual(api.get_config()["startupMedia"], "")
        api._trusted_launcher_source = lambda: True
        self.assertEqual(api.get_config()["startupMedia"], str(video))
        self.assertNotIn("startupMedia", api.get_config({"postprocessOnly": True}))
        self.assertEqual(self.api.get_config()["startupMedia"], "")

    def test_get_config_returns_registry_and_masked_key_when_env_exists(self) -> None:
        """Given local config, When JS asks for config, Then secrets are masked and registries return."""
        _ = self.env_path.write_text("DASHSCOPE_API_KEY=sk-secret-abcd\nDASHSCOPE_REGION=singapore\nMAW_GUI_LANG=en\n", encoding="utf-8")

        # 系统环境变量优先于 .env；置空相关变量，保证断言的是 .env 里的值。
        # lastModel/lastLanguage 走 pick_optional：只要键存在就返回（空串也算），
        # 必须移除宿主键，否则断言 None 会被宿主键破坏（mock.patch.dict 的
        # delete 参数在部分 Python 版本不可用，这里在补丁块内直接 pop）。
        with mock.patch.dict(
            os.environ,
            {"DASHSCOPE_API_KEY": "", "DASHSCOPE_REGION": "", "MAW_GUI_LANG": "", "STICKER_DIR": ""},
            clear=False,
        ):
            for key in ("MAW_GUI_LAST_MODEL", "MAW_GUI_LAST_LANGUAGE"):
                os.environ.pop(key, None)
            config = self.api.get_config()

        self.assertEqual(config["apiKey"], "sk-secret-abcd")
        self.assertEqual(config["maskedApiKey"], "sk-…abcd")
        self.assertEqual(config["region"], "singapore")
        self.assertEqual(config["guiLang"], "en")
        self.assertEqual(config["providerId"], "qwen")
        self.assertEqual(config["modelId"], "qwen-audio-3.0-asr-flash-filetrans")
        self.assertIsNone(config["lastModel"])
        self.assertIsNone(config["lastLanguage"])
        self.assertEqual(config["stickerDir"], "")
        self.assertEqual(config["localRuntime"]["status"], "checking")
        self.assertEqual(config["ocrRuntime"]["status"], "checking")
        self.assertEqual([model["id"] for model in config["ocrModels"]], ["pp-ocrv6-tiny", "pp-ocrv6-small"])
        self.assertEqual(config["providers"][0]["keyUrl"], "https://platform.qianwenai.com/home/")
        self.assertEqual(config["providers"][0]["label"], "阿里云百炼（推荐 / 千问）")
        self.assertEqual(config["providers"][0]["keyButtonLabel"], "千问AI平台")
        self.assertNotIn("tencent", [provider["id"] for provider in config["providers"]])
        self.assertEqual(len(config["providers"][0]["commonLanguages"]), 10)
        soniox = next(provider for provider in config["providers"] if provider["id"] == "soniox")
        self.assertEqual(len(soniox["commonLanguages"]), 8)
        self.assertIn("0.00022", config["providers"][0]["models"][0]["priceNote"])
        self.assertIn("Token", config["providers"][0]["models"][1]["priceNote"])
        self.assertIn("0.10", soniox["models"][0]["priceNote"])
        openai = next(provider for provider in config["providers"] if provider["id"] == "openai")
        self.assertEqual(openai["secondaryKeyUrl"], "https://openrouter.ai/keys")
        self.assertEqual(
            [model["id"] for model in openai["models"]],
            [
                "whisper-1",
                "gpt-4o-transcribe",
                "gpt-4o-mini-transcribe",
                "gpt-transcribe",
                "gpt-4o-transcribe-diarize",
                "whisper-large-v3-turbo",
                "whisper-large-v3",
                "custom-asr",
            ],
        )
        self.assertIn("OpenRouter", openai["models"][0]["openrouterNote"])
        self.assertIn("0.006", openai["models"][0]["priceNote"])
        self.assertTrue(openai["models"][0]["supportsPrompt"])
        self.assertTrue(openai["models"][3]["supportsKeywords"])
        self.assertIn("0.0045", openai["models"][3]["openrouterNote"])
        self.assertTrue(openai["models"][4]["supportsDiarization"])
        self.assertEqual(config["models"][0]["id"], "qwen-audio-3.0-asr-flash-filetrans")
        self.assertEqual(config["models"][1]["id"], "qwen-audio-3.1-asr-flash-filetrans")
        self.assertEqual(config["models"][2]["id"], "fun-asr")
        self.assertEqual(config["models"][3]["id"], "qwen3-asr-flash-filetrans")
        self.assertTrue(config["models"][0]["supportsSpeaker"])
        self.assertTrue(config["models"][0]["supportsContext"])
        self.assertTrue(config["models"][0]["supportsHotwords"])
        self.assertFalse(config["models"][0]["supportsKeepDialect"])
        self.assertTrue(config["models"][1]["supportsKeepDialect"])
        self.assertEqual(config["models"][0]["languages"][0]["id"], "")
        self.assertFalse(config["models"][3]["supportsSpeaker"])
        self.assertEqual(config["languages"][0]["id"], "")

    def test_get_ocr_runtime_recovers_a_stale_install_marker(self) -> None:
        runtime_root = self.root / "ocr-runtime"
        python = OCR.python_path(runtime_root)
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"python")
        write_runtime_manifest(
            runtime_root,
            status=STATUS_INSTALLING,
            runtime_version=OCR.spec.runtime_version,
            python_version=OCR.spec.python_version,
        )

        with mock.patch.dict(os.environ, {"MAW_OCR_RUNTIME_ROOT": str(runtime_root)}):
            result = self.api.get_ocr_runtime()

        self.assertEqual(result["status"], "broken")

    def test_ocr_runtime_cancel_cleans_marker_before_emitting_cancelled(self) -> None:
        runtime_root = self.root / "ocr-runtime"
        python = OCR.python_path(runtime_root)
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"python")
        write_runtime_manifest(
            runtime_root,
            status=STATUS_INSTALLING,
            runtime_version=OCR.spec.runtime_version,
            python_version=OCR.spec.python_version,
        )
        cancel_event = threading.Event()
        cancel_event.set()

        with mock.patch("maw.gui_web.install_ocr_runtime", side_effect=OcrRuntimeCancelled("cancelled")):
            self.api._ocr_runtime_main(False, str(runtime_root), cancel_event)

        manifest = json.loads((runtime_root / "runtime.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["status"], "broken")
        self.assertIn("ocrRuntimeCancelled", "".join(self.window.scripts))

    def test_get_local_runtime_recovers_a_stale_install_marker(self) -> None:
        """#127 缺陷 1：安装线程已死而标记残留时，状态查询要自愈出可操作状态。"""
        runtime_root = self.root / "local-runtime"
        python = LOCAL.python_path(runtime_root)
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"python")
        write_runtime_manifest(
            runtime_root,
            status=STATUS_INSTALLING,
            runtime_version=LOCAL.spec.runtime_version,
            python_version=LOCAL.spec.python_version,
        )

        with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(runtime_root)}):
            result = self.api.get_local_runtime({"modelId": "qwen3-asr-local"})

        self.assertEqual(result["status"], "broken")

    def test_get_local_runtime_inventory_reports_versions_and_missing_components(self) -> None:
        runtime_root = self.root / "local-runtime"
        site_packages = runtime_root / "site-packages"
        site_packages.mkdir(parents=True)
        for name in LOCAL.spec.package_dirs[:-1]:
            (site_packages / name).mkdir()
        write_runtime_manifest(
            runtime_root,
            status="ready",
            runtime_version=LOCAL.spec.runtime_version,
            python_version=LOCAL.spec.python_version,
        )

        with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(runtime_root)}):
            result = self.api.get_local_runtime_inventory()

        self.assertEqual(result["status"], "broken")
        inventory = result["inventory"]
        self.assertEqual(inventory["runtimeVersionExpected"], LOCAL.spec.runtime_version)
        self.assertEqual(inventory["runtimeVersionInstalled"], LOCAL.spec.runtime_version)
        self.assertEqual(inventory["pythonVersionInstalled"], LOCAL.spec.python_version)
        components = {item["name"]: item for item in inventory["components"]}
        self.assertTrue(components[LOCAL.spec.package_dirs[0]]["installed"])
        self.assertFalse(components[LOCAL.spec.package_dirs[-1]]["installed"])

    def test_local_runtime_recovery_distinguishes_live_other_engine_worker(self) -> None:
        """MOSS 安装存活时，不应阻止恢复另一个运行时的陈旧标记。"""
        runtime_root = self.root / "local-runtime"
        python = LOCAL.python_path(runtime_root)
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"python")
        write_runtime_manifest(
            runtime_root,
            status=STATUS_INSTALLING,
            runtime_version=LOCAL.spec.runtime_version,
            python_version=LOCAL.spec.python_version,
        )
        self.api.local_runtime_worker_engine = "moss"
        self.api.local_runtime_worker = mock.Mock()
        self.api.local_runtime_worker.is_alive.return_value = True

        with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(runtime_root)}):
            result = self.api.get_local_runtime({"modelId": "qwen3-asr-local"})

        self.assertEqual(result["status"], "broken")

    def test_local_runtime_status_stays_installing_for_live_same_engine_worker(self) -> None:
        """正在安装本运行时期间，状态查询不能提前把 manifest 改成 broken。"""
        runtime_root = self.root / "local-runtime"
        python = LOCAL.python_path(runtime_root)
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"python")
        write_runtime_manifest(
            runtime_root,
            status=STATUS_INSTALLING,
            runtime_version=LOCAL.spec.runtime_version,
            python_version=LOCAL.spec.python_version,
        )
        self.api.local_runtime_worker_engine = "qwen-asr"
        self.api.local_runtime_worker = mock.Mock()
        self.api.local_runtime_worker.is_alive.return_value = True

        with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(runtime_root)}):
            result = self.api.get_local_runtime({"modelId": "qwen3-asr-local"})

        self.assertEqual(result["status"], "installing")

    def test_local_runtime_cancel_cleans_marker_before_emitting_cancelled(self) -> None:
        runtime_root = self.root / "local-runtime"
        python = LOCAL.python_path(runtime_root)
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"python")
        write_runtime_manifest(
            runtime_root,
            status=STATUS_INSTALLING,
            runtime_version=LOCAL.spec.runtime_version,
            python_version=LOCAL.spec.python_version,
        )
        cancel_event = threading.Event()
        cancel_event.set()

        with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(runtime_root)}):
            with mock.patch("maw.gui_web.install_local_runtime", side_effect=LocalRuntimeCancelled("cancelled")):
                self.api._local_runtime_main(False, str(self.root / "models"), "qwen-asr", cancel_event)

        manifest = json.loads((runtime_root / "runtime.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["status"], "broken")
        self.assertIn("localRuntimeCancelled", "".join(self.window.scripts))

    def test_late_runtime_cancellation_always_notifies_launcher(self) -> None:
        cancelled = threading.Event()
        cancelled.set()
        for method, run, expected in (
            ("install_local_runtime", lambda: self.api._local_runtime_main(False, "", "qwen-asr", cancelled), "localRuntimeCancelled"),
            ("install_ocr_runtime", lambda: self.api._ocr_runtime_main(False, str(self.root / "ocr-runtime"), cancelled), "ocrRuntimeCancelled"),
        ):
            for failure in (None, OSError("connection interrupted")):
                with self.subTest(method=method, failure=failure), mock.patch(
                    f"maw.gui_web.{method}", side_effect=failure
                ), mock.patch("maw.gui_web.recover_local_runtime_install"), mock.patch(
                    "maw.gui_web.recover_ocr_runtime_install"
                ), mock.patch.object(self.api, "_emit") as emit:
                    run()
                    emit.assert_called_once_with({"type": expected})

    def test_download_diagnostics_do_not_guess_disk_from_install_target(self) -> None:
        import errno
        from maw.gui_web import _download_error_hint

        path = str(self.root / "temporary-wheel")
        wrapper = RuntimeError("download failed")
        wrapper.__cause__ = OSError(errno.ENOSPC, "no space", path)
        self.assertEqual(_download_error_hint(wrapper), {"reason": "disk", "path": path})
        self.assertEqual(_download_error_hint(RuntimeError("pip: [Errno 28] no space left on device")), {"reason": "disk"})
        self.assertEqual(_download_error_hint(RuntimeError("HTTPS read timed out")), {"reason": "network"})
        self.assertEqual(_download_error_hint(ValueError("bad archive")), {})

    def test_local_runtime_failure_cleans_marker_before_emitting_error(self) -> None:
        """#127 缺陷 1：安装失败必须回写标记，否则 UI 永远卡在「正在安装中」。"""
        runtime_root = self.root / "local-runtime"
        python = LOCAL.python_path(runtime_root)
        python.parent.mkdir(parents=True, exist_ok=True)
        python.write_bytes(b"python")
        write_runtime_manifest(
            runtime_root,
            status=STATUS_INSTALLING,
            runtime_version=LOCAL.spec.runtime_version,
            python_version=LOCAL.spec.python_version,
        )

        with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(runtime_root)}):
            with mock.patch("maw.gui_web.install_local_runtime", side_effect=LocalRuntimeError("boom")):
                self.api._local_runtime_main(False, str(self.root / "models"), "qwen-asr", threading.Event())

        manifest = json.loads((runtime_root / "runtime.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["status"], "broken")
        self.assertIn("local_runtime_install_failed", "".join(self.window.scripts))

    def test_get_config_falls_back_from_hidden_tencent_provider(self) -> None:
        _ = self.env_path.write_text("MAW_GUI_LAST_MODEL=16k_zh_en_2.0\n", encoding="utf-8")

        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MAW_GUI_LAST_MODEL", None)
            config = self.api.get_config()

        self.assertEqual(config["providerId"], "qwen")
        self.assertEqual(config["modelId"], "qwen-audio-3.0-asr-flash-filetrans")
        self.assertNotIn("tencent", [provider["id"] for provider in config["providers"]])

    def test_get_config_exposes_local_provider_and_runtime_status(self) -> None:
        config = self.api.get_config()
        self.assertEqual(config["platform"], sys.platform)

        local = next(provider for provider in config["providers"] if provider["id"] == "local")
        self.assertFalse(local["requiresApiKey"])
        self.assertEqual(local["kind"], "local")
        self.assertEqual(local["models"][0]["id"], "qwen3-asr-local")
        self.assertEqual(local["models"][1]["id"], "qwen3-asr-1.7b-local")
        visible_ids = [model["id"] for model in local["models"]]
        self.assertNotIn("fun-asr-nano-local", visible_ids)
        self.assertNotIn("funasr-local", visible_ids)
        self.assertEqual(local["models"][2]["modelRef"], "iic/SenseVoiceSmall")
        self.assertEqual(local["models"][3]["id"], "moss-transcribe-diarize-local")
        self.assertEqual(local["models"][4]["id"], "firered-asr2-ctc-local")
        self.assertEqual(local["models"][4]["engine"], "firered")
        self.assertTrue(local["models"][0]["supportsWordTimestamps"])
        self.assertFalse(local["models"][3]["supportsWordTimestamps"])
        self.assertTrue(local["models"][4]["supportsWordTimestamps"])
        self.assertEqual(local["models"][0]["deviceSupport"], "cpu_gpu")
        self.assertEqual(local["models"][0]["resourceLevel"], "medium")
        self.assertEqual(local["models"][0]["estimatedSize"], "1.7G+")
        self.assertEqual(local["models"][3]["deviceSupport"], "gpu_preferred")
        self.assertEqual(local["models"][4]["deviceSupport"], "cpu")
        whisper = local["models"][-1]
        self.assertEqual(whisper["id"], "whisper-large-v3-local")
        self.assertTrue(whisper["supportsWordTimestamps"])
        self.assertIn("原生词级时间码", whisper["note"])
        self.assertIn("GPU 速度更佳", whisper["note"])
        self.assertEqual(local["models"][0]["localStatus"]["status"], "checking")
        self.assertEqual(config["modelCacheRoot"], "")

    def test_get_config_does_not_scan_managed_runtime_or_model_caches(self) -> None:
        with (
            mock.patch("maw.gui_web.managed_runtime_status") as runtime_status,
            mock.patch.object(self.api, "_ocr_runtime_status") as ocr_status,
            mock.patch("maw.gui_web.local_model_payload") as model_payload,
            mock.patch("maw.gui_web.ocr_models_payload") as ocr_models,
        ):
            config = self.api.get_config()

        runtime_status.assert_not_called()
        ocr_status.assert_not_called()
        model_payload.assert_not_called()
        ocr_models.assert_not_called()
        self.assertEqual(config["localRuntime"]["status"], "checking")
        self.assertEqual(config["ocrRuntime"]["status"], "checking")

    def test_get_local_models_scans_visible_models_and_reuses_runtime_status_by_engine(self) -> None:
        calls: list[str] = []

        def runtime_status(_cache_root: str, *, engine: str) -> RuntimeStatus:
            calls.append(engine)
            return RuntimeStatus("missing", False, "", "", "missing", "1", "")

        with (
            mock.patch("maw.gui_web.managed_runtime_status", side_effect=runtime_status),
            mock.patch("maw.local_models.managed_runtime_status") as model_runtime_status,
            mock.patch("maw.local_models.importlib.util.find_spec", return_value=None),
        ):
            result = self.api.get_local_models({"modelId": "qwen3-asr-local"})

        self.assertEqual(calls, ["qwen-asr", "funasr", "moss", "firered", "whisper"])
        self.assertEqual(
            [model["id"] for model in result["models"]],
            [
                "qwen3-asr-local",
                "qwen3-asr-1.7b-local",
                "sensevoice-small-local",
                "moss-transcribe-diarize-local",
                "firered-asr2-ctc-local",
                "whisper-large-v3-local",
            ],
        )
        model_runtime_status.assert_not_called()

    def test_get_config_uses_environment_override_for_initial_ocr_runtime_path(self) -> None:
        file_runtime = self.root / "ocr-from-file"
        env_runtime = self.root / "ocr-from-environment"
        self.env_path.write_text(
            f"MAW_OCR_RUNTIME_ROOT={file_runtime}\n",
            encoding="utf-8",
        )

        with mock.patch.dict(os.environ, {"MAW_OCR_RUNTIME_ROOT": str(env_runtime)}, clear=False):
            config = self.api.get_config()

        self.assertEqual(config["ocrRuntime"]["path"], str(env_runtime))

    def test_save_settings_accepts_custom_model_cache_root(self) -> None:
        cache_root = self.root / "models"

        result = self.api.save_settings({"modelCacheRoot": str(cache_root)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["modelCacheRoot"], str(cache_root.resolve()))
        self.assertEqual(self.api.get_config()["modelCacheRoot"], str(cache_root.resolve()))
        self.assertIn(f"MAW_MODEL_CACHE_ROOT={cache_root.resolve()}", self.env_path.read_text(encoding="utf-8"))

    def test_ocr_settings_save_runtime_path_and_report_status(self) -> None:
        runtime_root = self.root / "ocr-runtime"

        result = self.api.save_ocr_settings({"runtimePath": str(runtime_root)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["runtimePath"], str(runtime_root.resolve()))
        self.assertIn(f"MAW_OCR_RUNTIME_ROOT={runtime_root.resolve()}", self.env_path.read_text(encoding="utf-8"))
        self.assertEqual(self.api.get_ocr_runtime()["path"], str(runtime_root.resolve()))

    def test_ocr_settings_reject_file_runtime_path(self) -> None:
        runtime_file = self.root / "ocr-runtime.txt"
        runtime_file.write_text("not a directory", encoding="utf-8")

        result = self.api.save_ocr_settings({"runtimePath": str(runtime_file)})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "ocrRuntimePath")
        self.assertEqual(result["code"], "ocr_runtime_path_invalid")

    def test_save_local_settings_persists_runtime_root_and_rescans_status(self) -> None:
        runtime_root = self.root / "local-runtime"

        with mock.patch.dict(os.environ, {}, clear=False):
            result = self.api.save_local_settings({"runtimePath": str(runtime_root)})

            self.assertTrue(result["ok"])
            self.assertEqual(result["runtimePath"], str(runtime_root.resolve()))
            self.assertEqual(result["runtime"]["path"], str(runtime_root.resolve()))
            self.assertEqual(os.environ["MAW_LOCAL_RUNTIME_ROOT"], str(runtime_root.resolve()))
            self.assertEqual(self.api.get_local_runtime()["path"], str(runtime_root.resolve()))

        self.assertIn(f"MAW_LOCAL_RUNTIME_ROOT={runtime_root.resolve()}", self.env_path.read_text(encoding="utf-8"))

    def test_save_local_settings_rejects_file_runtime_path(self) -> None:
        runtime_file = self.root / "local-runtime.txt"
        runtime_file.write_text("not a directory", encoding="utf-8")

        with mock.patch.dict(os.environ, {}, clear=False):
            result = self.api.save_local_settings({"runtimePath": str(runtime_file)})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "localRuntimePath")
        self.assertEqual(result["code"], "local_runtime_path_invalid")

    def test_save_local_settings_empty_path_falls_back_to_default_root(self) -> None:
        with mock.patch.dict(os.environ, {"MAW_LOCAL_RUNTIME_ROOT": str(self.root / "custom")}, clear=False):
            result = self.api.save_local_settings({"runtimePath": ""})

            self.assertTrue(result["ok"])
            self.assertNotIn("MAW_LOCAL_RUNTIME_ROOT", os.environ)

        self.assertIn("MAW_LOCAL_RUNTIME_ROOT=\n", self.env_path.read_text(encoding="utf-8"))

    def test_local_runtime_root_from_env_file_is_synced_on_api_start(self) -> None:
        runtime_root = self.root / "local-from-env"
        self.env_path.write_text(
            f"MAW_MODEL_CACHE_ROOT=\nMAW_LOCAL_RUNTIME_ROOT={runtime_root}\n",
            encoding="utf-8",
        )

        # 本机系统环境可能真设了 MAW_LOCAL_RUNTIME_ROOT（系统环境优先于 env
        # 文件）；移除后才能验证 env 文件这一路。
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MAW_LOCAL_RUNTIME_ROOT", None)
            api = LauncherApi(paths=LauncherPaths(root=self.root, env_path=self.env_path, launcher_html=self.root / "launcher.html"), window_getter=lambda: None)
            self.assertEqual(_canonical_test_path(os.environ["MAW_LOCAL_RUNTIME_ROOT"]), _canonical_test_path(runtime_root))
            self.assertEqual(_canonical_test_path(api.get_local_runtime()["path"]), _canonical_test_path(runtime_root))

    def test_local_runtime_supports_a_custom_root_directory(self) -> None:
        """Given OCR-like custom folder support, When configuring local runtime, Then the same settings flow exists."""
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        backend = (ROOT / "maw" / "gui_web.py").read_text(encoding="utf-8")
        env_example = (ROOT / ".env.example").read_text(encoding="utf-8")

        self.assertIn('id="localRuntimePath"', page)
        self.assertIn('id="pickLocalRuntimePath"', page)
        self.assertIn('data-i18n="local_runtime_path_label"', page)
        self.assertIn('id="localRuntimePathError"', page)
        self.assertIn('bridge("save_local_settings", { runtimePath: value })', script)
        self.assertIn('$("pickLocalRuntimePath").addEventListener("click", async () => { const result = await bridge("choose_folder", { kind: "runtime" });', script)
        self.assertIn('bindDropField("localRuntimePath", "localRuntime")', script)
        self.assertIn('localRuntime: ["localRuntimePath", "change"]', script)
        self.assertIn('local_runtime_path_invalid: "The local runtime path cannot point to a file."', script)
        self.assertIn('if (value && /[^\\x00-\\x7F]/.test(value)) {', script)
        self.assertIn('setError("localRuntimePath", errText("local_runtime_path_non_ascii", ""));', script)
        self.assertIn('local_runtime_path_non_ascii: "路径包含中文或其他非 ASCII 字符，本地运行时无法在该目录安装；请改用纯英文、数字的路径。"', script)
        self.assertIn('local_runtime_path_non_ascii: "The path contains non-ASCII characters (such as Chinese); the local runtime cannot be installed there. Use a path with ASCII characters only."', script)
        self.assertIn('local_runtime_path_hint: "默认安装到用户目录，可换盘。路径仅限 ASCII 字符。"', script)
        self.assertIn('先安装运行时（首次下载约 2–3 GB），再下载模型。两者分开存放。', script)
        self.assertIn("def save_local_settings(", backend)
        self.assertIn('_error_result("localRuntimePath", "local_runtime_path_invalid", str(candidate))', backend)
        self.assertIn('save_env(self.paths.env_path, {"MAW_LOCAL_RUNTIME_ROOT": str(candidate) if candidate else ""})', backend)
        self.assertIn("_sync_local_runtime_root(self.paths.env_path)", backend)
        self.assertIn("MAW_LOCAL_RUNTIME_ROOT=", env_example)
        # 模型缓存链接行跟随主页面「模型文件夹」说明，而非设置运行时区块。
        self.assertIn('id="localModelCachePathLine"', page)
        self.assertGreater(page.index('id="localModelCachePathLine"'), page.index('data-i18n="local_model_cache_path_hint"'))
        self.assertIn("function renderLocalModelCachePathLine(runtime)", script)
        self.assertIn("renderLocalModelCachePathLine(runtime);", script)
        self.assertNotIn('{ label: t("local_model_cache_path"), path: runtime.modelCachePath || "", payload: { kind: "model-cache" } },', script)

    def test_save_settings_rejects_file_as_model_cache_root(self) -> None:
        cache_file = self.root / "models.txt"
        cache_file.write_text("not a directory", encoding="utf-8")

        result = self.api.save_settings({"modelCacheRoot": str(cache_file)})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "localModelCachePath")
        self.assertEqual(result["code"], "model_cache_path_invalid")

    def test_save_settings_for_local_provider_does_not_write_a_fake_api_key(self) -> None:
        result = self.api.save_settings({"providerId": "local", "modelId": "qwen3-asr-local", "apiKey": "", "guiLang": "zh"})

        self.assertTrue(result["ok"])
        self.assertEqual(result["maskedApiKey"], "")
        self.assertIn("DASHSCOPE_API_KEY=\n", self.env_path.read_text(encoding="utf-8"))

    def test_save_settings_writes_env_without_echoing_key(self) -> None:
        """Given form values, When saved, Then .env is updated and response masks the key."""
        result = self.api.save_settings({
            "modelId": "qwen3-asr-flash-filetrans",
            "apiKey": "sk-super-secret-9999",
            "region": "singapore",
            "language": "zh",
            "workspaceId": "ws-1",
            "guiLang": "en",
        })

        text = self.env_path.read_text(encoding="utf-8")
        self.assertIn("DASHSCOPE_API_KEY=sk-super-secret-9999", text)
        self.assertIn("DASHSCOPE_WORKSPACE_ID=ws-1", text)
        self.assertEqual(result["maskedApiKey"], "sk-…9999")
        self.assertNotIn("super-secret", result["message"])

    def test_custom_openai_asr_settings_and_request_are_forwarded(self) -> None:
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")
        result = self.api.save_settings({
            "providerId": "openai",
            "modelId": "custom-asr",
            "apiKey": "sk-relay",
            "openaiBaseUrl": "https://relay.example/v1",
            "openaiModel": "relay-asr-model",
            "guiLang": "zh",
        })

        self.assertTrue(result["ok"])
        env_text = self.env_path.read_text(encoding="utf-8")
        self.assertIn("MAW_OPENAI_ASR_API_KEY=sk-relay", env_text)
        self.assertIn("MAW_OPENAI_ASR_BASE_URL=https://relay.example/v1", env_text)
        self.assertIn("MAW_OPENAI_ASR_MODEL=relay-asr-model", env_text)

        request = _request_from_payload({
            "providerId": "openai",
            "modelId": "custom-asr",
            "mediaPath": str(media),
            "srtPath": str(self.root / "clip.srt"),
            "apiKey": "sk-relay",
            "openaiBaseUrl": "https://relay.example/v1",
            "openaiModel": "relay-asr-model",
            "generateHtml": False,
        }, self.env_path)

        self.assertEqual(request.provider, "openai")
        self.assertEqual(request.base_url, "https://relay.example/v1")
        self.assertEqual(request.model, "relay-asr-model")
        self.assertEqual(request.api_key, "sk-relay")

    def test_official_openai_model_uses_the_selected_model(self) -> None:
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")

        request = _request_from_payload({
            "providerId": "openai",
            "modelId": "gpt-4o-transcribe",
            "mediaPath": str(media),
            "srtPath": str(self.root / "clip.srt"),
            "apiKey": "sk-openai",
            "openaiBaseUrl": "https://api.openai.com/v1",
            "openaiModel": "stale-custom-value",
            "generateHtml": False,
        }, self.env_path)

        self.assertEqual(request.provider, "openai")
        self.assertEqual(request.model, "gpt-4o-transcribe")

    def test_openai_advanced_options_are_forwarded_for_supported_models(self) -> None:
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")

        request = _request_from_payload({
            "providerId": "openai",
            "modelId": "gpt-transcribe",
            "mediaPath": str(media),
            "srtPath": str(self.root / "clip.srt"),
            "apiKey": "sk-openai",
            "openaiBaseUrl": "https://api.openai.com/v1",
            "openaiPrompt": "A product meeting.",
            "openaiKeywords": "OpenAI\nMAW\n",
            "generateHtml": False,
        }, self.env_path)

        self.assertEqual(request.openai_prompt, "A product meeting.")
        self.assertEqual(request.openai_keywords, ("OpenAI", "MAW"))
        self.assertFalse(request.openai_diarize)

    def test_openai_diarize_is_forwarded_and_rejected_for_openrouter(self) -> None:
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")
        payload = {
            "providerId": "openai",
            "modelId": "gpt-4o-transcribe-diarize",
            "mediaPath": str(media),
            "srtPath": str(self.root / "clip.srt"),
            "apiKey": "sk-openai",
            "openaiBaseUrl": "https://api.openai.com/v1",
            "speakerColors": True,
            "generateHtml": False,
        }

        request = _request_from_payload(payload, self.env_path)
        self.assertTrue(request.openai_diarize)
        self.assertTrue(request.speaker_colors)

        with self.assertRaises(PreflightError) as context:
            _request_from_payload(
                {**payload, "openaiBaseUrl": "https://openrouter.ai/api/v1"},
                self.env_path,
            )
        self.assertEqual(context.exception.code, "openai_diarize_openrouter_unsupported")

    def test_moss_keyterms_are_forwarded_and_validated(self) -> None:
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")
        payload = {
            "providerId": "moss",
            "modelId": "moss-transcribe-diarize-pro",
            "mediaPath": str(media),
            "srtPath": str(self.root / "clip.srt"),
            "apiKey": "moss-key",
            "mossKeyterms": "MOSS\n模思智能\n\n",
            "speakerColors": True,
            "generateHtml": False,
        }

        request = _request_from_payload(payload, self.env_path)

        self.assertEqual(request.provider, "moss")
        self.assertEqual(request.model, "moss-transcribe-diarize-pro")
        self.assertEqual(request.moss_keyterms, ("MOSS", "模思智能"))
        self.assertTrue(request.speaker_colors)

        with self.assertRaises(PreflightError) as context:
            _request_from_payload(
                {**payload, "mossKeyterms": "\n".join(f"词{i}" for i in range(21))},
                self.env_path,
            )
        self.assertEqual(context.exception.code, "moss_keyterms_too_many")

        with self.assertRaises(PreflightError) as context:
            _request_from_payload(
                {**payload, "mossKeyterms": "字" * 31},
                self.env_path,
            )
        self.assertEqual(context.exception.code, "moss_keyterm_too_long")

    def test_deepseek_provider_is_rejected_before_transcription(self) -> None:
        """Given the DeepSeek placeholder provider, When starting transcription, Then preflight rejects it."""
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")

        with self.assertRaises(PreflightError) as context:
            _request_from_payload({
                "providerId": "deepseek",
                "modelId": "deepseek-not-an-asr",
                "mediaPath": str(media),
                "srtPath": str(self.root / "clip.srt"),
            }, self.env_path)
        self.assertEqual(context.exception.code, "deepseek_transcribe_unsupported")

    def test_custom_openai_base_url_pointing_at_deepseek_is_rejected(self) -> None:
        """Given a custom OpenAI base URL on DeepSeek, When starting transcription, Then preflight rejects it."""
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")

        with self.assertRaises(PreflightError) as context:
            _request_from_payload({
                "providerId": "openai",
                "modelId": "whisper-1",
                "mediaPath": str(media),
                "srtPath": str(self.root / "clip.srt"),
                "apiKey": "sk-deepseek",
                "openaiBaseUrl": "https://api.deepseek.com/v1",
            }, self.env_path)
        self.assertEqual(context.exception.code, "deepseek_transcribe_unsupported")

    def test_openrouter_prefixes_builtin_openai_model_but_preserves_custom_model(self) -> None:
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")

        request = _request_from_payload({
            "providerId": "openai",
            "modelId": "whisper-1",
            "mediaPath": str(media),
            "srtPath": str(self.root / "clip.srt"),
            "apiKey": "sk-openrouter",
            "openaiBaseUrl": "https://openrouter.ai/api/v1",
            "openaiModel": "stale-custom-value",
            "generateHtml": False,
        }, self.env_path)

        self.assertEqual(request.model, "openai/whisper-1")

        custom_request = _request_from_payload({
            "providerId": "openai",
            "modelId": "custom-asr",
            "mediaPath": str(media),
            "srtPath": str(self.root / "custom.srt"),
            "apiKey": "sk-openrouter",
            "openaiBaseUrl": "https://openrouter.ai/api/v1",
            "openaiModel": "relay/custom-model",
            "generateHtml": False,
        }, self.env_path)

        self.assertEqual(custom_request.model, "relay/custom-model")

    def test_save_settings_persists_the_selected_official_openai_model(self) -> None:
        result = self.api.save_settings({
            "providerId": "openai",
            "modelId": "gpt-4o-mini-transcribe",
            "apiKey": "sk-openai",
            "openaiBaseUrl": "https://api.openai.com/v1",
            "openaiModel": "stale-custom-value",
            "guiLang": "zh",
        })

        self.assertTrue(result["ok"])
        self.assertIn(
            "MAW_OPENAI_ASR_MODEL=gpt-4o-mini-transcribe",
            self.env_path.read_text(encoding="utf-8"),
        )

    def test_save_prefs_writes_only_gui_memory_keys(self) -> None:
        self.env_path.write_text("# keep\nDASHSCOPE_REGION=beijing\nSTICKER_DIR=stickers\n", encoding="utf-8")

        result = self.api.save_prefs({"modelId": "stt-async-v5", "language": ""})

        self.assertTrue(result["ok"])
        self.assertEqual(
            self.env_path.read_text(encoding="utf-8"),
            "# keep\nDASHSCOPE_REGION=beijing\nSTICKER_DIR=stickers\nMAW_GUI_LAST_MODEL=stt-async-v5\nMAW_GUI_LAST_LANGUAGE=\n",
        )

    def test_local_model_directories_persist_per_model_and_scan_unselected_models(self) -> None:
        paths = {
            "qwen3-asr-local": "/models/qwen-0.6b",
            "qwen3-asr-1.7b-local": "/models/qwen-1.7b",
        }
        self.assertTrue(self.api.save_prefs({"localModelPaths": paths})["ok"])
        self.assertEqual(self.api.get_config()["localModelPaths"], paths)

        inspected: dict[str, str] = {}

        def model_payload(model: object, *, model_path: str = "", **_kwargs: object) -> dict[str, object]:
            inspected[model.id] = model_path
            return {"id": model.id, "localStatus": {"installed": bool(model_path)}}

        with (
            mock.patch.object(self.api, "_local_runtime_status") as runtime_status,
            mock.patch("maw.gui_web._model_payload", side_effect=model_payload),
        ):
            runtime_status.return_value.to_payload.return_value = {}
            result = self.api.get_local_models({"modelId": "qwen3-asr-local", "modelPath": paths["qwen3-asr-local"]})

        self.assertTrue(result["ok"])
        self.assertEqual(inspected["qwen3-asr-local"], paths["qwen3-asr-local"])
        self.assertEqual(inspected["qwen3-asr-1.7b-local"], paths["qwen3-asr-1.7b-local"])

        with (
            mock.patch.object(self.api, "_local_runtime_status") as runtime_status,
            mock.patch("maw.gui_web._model_payload", side_effect=model_payload),
        ):
            runtime_status.return_value.to_payload.return_value = {}
            self.api.get_local_models({
                "modelId": "qwen3-asr-local",
                "modelPath": paths["qwen3-asr-local"],
                "modelPaths": {"qwen3-asr-1.7b-local": "/models/new-1.7b"},
            })
        self.assertEqual(inspected["qwen3-asr-1.7b-local"], "/models/new-1.7b")

        self.assertTrue(self.api.save_prefs({"localModelPaths": {"qwen3-asr-1.7b-local": paths["qwen3-asr-1.7b-local"]}})["ok"])
        self.assertEqual(self.api.get_config()["localModelPaths"], {"qwen3-asr-1.7b-local": paths["qwen3-asr-1.7b-local"]})

    def test_save_prefs_persists_gui_language(self) -> None:
        result = self.api.save_prefs({"guiLang": "en"})

        self.assertTrue(result["ok"])
        self.assertIn("MAW_GUI_LANG=en", self.env_path.read_text(encoding="utf-8"))

    def test_launcher_update_preferences_default_and_survive_new_api_instance(self) -> None:
        initial = self.api.get_config()
        self.assertIs(initial["autoCheckUpdates"], True)
        self.assertIs(initial["includeBetaUpdates"], False)
        self.assertTrue(self.api.save_prefs({"autoCheckUpdates": False})["ok"])
        self.assertTrue(self.api.save_prefs({"includeBetaUpdates": True})["ok"])
        self.assertFalse(self.api.save_prefs({"includeBetaUpdates": "false"})["ok"])
        restored = LauncherApi(paths=self.paths).get_config()
        self.assertIs(restored["autoCheckUpdates"], False)
        self.assertIs(restored["includeBetaUpdates"], True)

    def test_launcher_update_target_only_labels_actual_packaged_variant(self) -> None:
        with (
            mock.patch("maw.gui_web.sys.platform", "win32"),
            mock.patch("maw.gui_web.platform.machine", return_value="AMD64"),
            mock.patch("maw.gui_web.sys.frozen", True, create=True),
            mock.patch("maw.gui_web.bundled_ffmpeg_directory", return_value=None) as bundled,
        ):
            self.assertEqual(self.api.get_config()["releaseTarget"], {"platform": "windows", "arch": "x64", "variant": "lite"})
            bundled.return_value = self.root / "ffmpeg" / "bin"
            self.assertEqual(self.api.get_config()["releaseTarget"], {"platform": "windows", "arch": "x64", "variant": "full"})
            with mock.patch("maw.gui_web.sys.frozen", False):
                self.assertEqual(self.api.get_config()["releaseTarget"], {"platform": "windows", "arch": "x64", "variant": ""})

    def test_launcher_update_bridge_requires_the_trusted_launcher(self) -> None:
        url = "https://moyf.github.io/moys-asr-workflow/releases/index.json"
        with mock.patch("maw.gui_web.fetch_release_json", return_value={"ok": True, "data": {}, "next": False}) as fetch:
            self.assertEqual(self.api.release_update_json({"url": url}), {"ok": False})
            fetch.assert_not_called()
            self.api._trusted_launcher_source = lambda: True
            self.assertEqual(self.api.release_update_json({"url": url}), {"ok": True, "data": {}, "next": False})
            fetch.assert_called_once_with(url)

    def test_system_ui_choice_is_saved_without_freezing_the_effective_locale(self) -> None:
        for preference, effective in (("system", "ja"), ("zh-TW", "zh-TW"), ("ja", "ja")):
            with self.subTest(preference=preference):
                self.assertTrue(self.api.save_prefs({"guiLang": preference, "uiLocale": effective})["ok"])
                self.assertEqual(self.api.get_config()["guiLang"], preference)
                self.assertTrue(self.api.save_prefs({"uiLocale": "en"})["ok"])
                self.assertEqual(self.api.get_config()["guiLang"], preference)

    def test_native_file_picker_translates_labels_not_file_patterns(self) -> None:
        with mock.patch("maw.gui_web._file_dialog", return_value=None) as picker:
            self.api.choose_file({"kind": "subtitle-burn", "uiLocale": "ja"})
            self.assertEqual(picker.call_args.kwargs["file_types"],
                             ("字幕ファイル (*.srt;*.ass;*.ssa;*.mosp;*.json)", "すべてのファイル (*.*)"))
            self.api.choose_file({"kind": "json", "uiLocale": "zh-TW"})
            self.assertEqual(picker.call_args.kwargs["file_types"], ("MAW 專案 (*.mosp;*.json)",))

    def test_save_prefs_persists_file_output_flags_and_get_config_restores_them(self) -> None:
        """Given 文件输出 toggles, When saved, Then .env and bulk config reflect them."""
        for key in ("MAW_GUI_OUTPUT_SUBFOLDER", "MAW_GUI_PER_VIDEO_SUBFOLDER", "MAW_GUI_ATTACH_MODEL_NAME"):
            os.environ.pop(key, None)
        result = self.api.save_prefs({
            "outputSubfolder": True,
            "perVideoSubfolder": False,
            "attachModelName": False,
        })

        self.assertTrue(result["ok"])
        text = self.env_path.read_text(encoding="utf-8")
        self.assertIn("MAW_GUI_OUTPUT_SUBFOLDER=true", text)
        self.assertIn("MAW_GUI_PER_VIDEO_SUBFOLDER=false", text)
        self.assertIn("MAW_GUI_ATTACH_MODEL_NAME=false", text)
        config = self.api.get_config()
        self.assertTrue(config["outputSubfolder"])
        self.assertFalse(config["perVideoSubfolder"])
        self.assertFalse(config["attachModelName"])

    def test_get_config_defaults_file_output_flags_without_env(self) -> None:
        """Given no file-output keys anywhere, When config resolved, Then documented defaults hold."""
        for key in ("MAW_GUI_OUTPUT_SUBFOLDER", "MAW_GUI_PER_VIDEO_SUBFOLDER", "MAW_GUI_ATTACH_MODEL_NAME"):
            os.environ.pop(key, None)

        config = self.api.get_config()

        self.assertTrue(config["outputSubfolder"])
        self.assertFalse(config["perVideoSubfolder"])
        self.assertFalse(config["attachModelName"])

    def test_save_prefs_persists_segmentation_and_get_config_restores_it(self) -> None:
        """Given 断句与标点 fields, When saved, Then the single JSON key round-trips; blank clears a field; corrupt JSON falls back to defaults."""
        os.environ.pop("MAW_GUI_SEGMENTATION", None)
        fields = ("gapSplit", "minLen", "maxLen", "minWords", "maxWords")
        self.assertEqual([self.api.get_config()[key] for key in fields], [""] * 5)

        self.assertTrue(self.api.save_prefs({"gapSplit": " 500 ", "maxLen": "18"})["ok"])
        self.assertIn("MAW_GUI_SEGMENTATION=", self.env_path.read_text(encoding="utf-8"))
        config = self.api.get_config()
        self.assertEqual(config["gapSplit"], "500")
        self.assertEqual(config["maxLen"], "18")
        self.assertEqual(config["minLen"], "")

        # 空串清除单个字段，其余字段保留。
        self.assertTrue(self.api.save_prefs({"gapSplit": "", "maxLen": "18"})["ok"])
        config = self.api.get_config()
        self.assertEqual(config["gapSplit"], "")
        self.assertEqual(config["maxLen"], "18")

        # 环境变量优先于文件值（与 effective_config 的 pick 语义一致）；env 空串回退文件值。
        self.assertTrue(self.api.save_prefs({"gapSplit": "300"})["ok"])
        with mock.patch.dict(os.environ, {"MAW_GUI_SEGMENTATION": '{"gapSplit":"999"}'}):
            self.assertEqual(self.api.get_config()["gapSplit"], "999")
        with mock.patch.dict(os.environ, {"MAW_GUI_SEGMENTATION": ""}):
            self.assertEqual(self.api.get_config()["gapSplit"], "300")

        # 坏 JSON / 非对象回退默认；未知键剔除、已知键保留。
        for raw, expected_gap_split in (("{not json", ""), ("[]", ""), ('{"gapSplit":"500","alien":"x"}', "500")):
            self.env_path.write_text(f"MAW_GUI_SEGMENTATION={raw}\n", encoding="utf-8")
            config = self.api.get_config()
            self.assertEqual(config["gapSplit"], expected_gap_split)
            self.assertEqual([config[key] for key in fields if key != "gapSplit"], [""] * 4)

    def test_startup_page_defaults_to_transcribe_and_accepts_only_supported_pages(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MAW_GUI_STARTUP_PAGE", None)
            self.assertEqual(self.api.get_config()["startupPage"], "transcribe")
            self.assertTrue(self.api.save_prefs({"startupPage": "workbench"})["ok"])
            self.assertEqual(self.api.get_config()["startupPage"], "workbench")
            for invalid in ("projects", "ai", "", None, ["transcribe"]):
                with self.subTest(invalid=invalid):
                    self.assertFalse(self.api.save_prefs({"startupPage": invalid})["ok"])
            self.assertEqual(self.api.get_config()["startupPage"], "workbench")
            self.assertTrue(self.api.save_prefs({"startupPage": "transcribe"})["ok"])
            self.assertEqual(self.api.get_config()["startupPage"], "transcribe")
            os.environ["MAW_GUI_STARTUP_PAGE"] = "unknown"
            self.assertEqual(self.api.get_config()["startupPage"], "transcribe")

    def test_notify_preference_defaults_off_and_round_trips(self) -> None:
        """Given the completion-notification toggle, When saved, Then .env and config reflect it."""
        os.environ.pop("MAW_GUI_NOTIFY_ON_COMPLETE", None)
        self.assertFalse(self.api.get_config()["notifyOnComplete"])

        result = self.api.save_prefs({"notifyOnComplete": True})

        self.assertTrue(result["ok"])
        self.assertIn("MAW_GUI_NOTIFY_ON_COMPLETE=true", self.env_path.read_text(encoding="utf-8"))
        self.assertTrue(self.api.get_config()["notifyOnComplete"])

    def test_send_notification_delegates_to_platform_helper(self) -> None:
        """Given a completion message, When the page asks for a notification, Then it is sent once."""
        with mock.patch("maw.gui_web.send_system_notification", return_value=True) as sender:
            result = self.api.send_notification({"title": "完成", "message": "已生成 a.srt"})

        self.assertEqual(result, {"ok": True, "sent": True})
        sender.assert_called_once_with("完成", "已生成 a.srt")

    def test_save_prefs_persists_theme_and_get_config_restores_it(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MAW_GUI_THEME", None)
            result = self.api.save_prefs({"theme": "dark"})

            self.assertTrue(result["ok"])
            self.assertIn("MAW_GUI_THEME=dark", self.env_path.read_text(encoding="utf-8"))
            self.assertEqual(self.api.get_config()["theme"], "dark")

            result = self.api.save_prefs({"theme": "unsupported"})

            self.assertTrue(result["ok"])
            self.assertIn("MAW_GUI_THEME=system", self.env_path.read_text(encoding="utf-8"))
            self.assertEqual(self.api.get_config()["theme"], "system")

    def test_window_style_round_trip_and_trusted_frame_only(self) -> None:
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("MAW_GUI_WINDOW_STYLE", None)
            self.assertEqual(self.api.get_config()["windowStyle"], "integrated" if sys.platform == "win32" else "native")
            self.assertTrue(self.api.save_prefs({"windowStyle": "native"})["ok"])
            self.assertFalse(self.api.save_prefs({"windowStyle": "bad"})["ok"])
            self.assertEqual(self.api.get_config()["windowStyle"], "native")
        self.api._frame = mock.Mock()
        self.api._trusted_launcher_source = lambda: False
        self.assertIsNone(self.api.window_frame("close"))
        self.api._frame.dispatch.assert_not_called()
        self.api._trusted_launcher_source = lambda: True
        self.api.window_frame("light")
        self.api._frame.dispatch.assert_called_once_with("light")

    def test_zoom_preference_round_trips_normalized_through_config(self) -> None:
        result = self.api.save_prefs({"zoomPercent": 115})

        self.assertEqual(result, {"ok": True, "zoomPercent": 115})
        self.assertEqual(self.api.get_config()["zoomPercent"], 115)
        self.assertIn("MAW_GUI_ZOOM_PERCENT=115", self.env_path.read_text(encoding="utf-8"))

    def test_zoom_preference_normalizes_malformed_and_out_of_range_values(self) -> None:
        for value, expected in (("NaN", 100), (79, 80), (151, 150)):
            with self.subTest(value=value):
                result = self.api.save_prefs({"zoomPercent": value})
                self.assertEqual(result, {"ok": True, "zoomPercent": expected})
                self.assertEqual(self.api.get_config()["zoomPercent"], expected)

    def test_postprocess_config_masks_keys_and_saves_provider_settings(self) -> None:
        self.env_path.write_text(
            "MAW_POSTPROCESS_DEEPSEEK_API_KEY=sk-deepseek-secret\n"
            "MAW_POSTPROCESS_DEEPSEEK_MODEL=deepseek-reasoner\n",
            encoding="utf-8",
        )

        # 宿主环境变量优先于 .env；置空 DEEPSEEK 相关变量，保证断言的是 .env 里的值。
        with mock.patch.dict(os.environ, {
            "MAW_POSTPROCESS_DEEPSEEK_MODEL": "",
            "MAW_POSTPROCESS_DEEPSEEK_BASE_URL": "",
            "MAW_POSTPROCESS_DEEPSEEK_REASONING_MODE": "",
        }, clear=False):
            config = self.api.get_config()
            result = self.api.save_postprocess_settings({
                "providerId": "qwen",
                "apiKey": "sk-qwen-private",
                "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "model": "qwen-plus",
                "reasoningMode": "medium",
            })

        raw_providers = config["postprocessProviders"]
        if not isinstance(raw_providers, list):
            self.fail("postprocessProviders must be a list")
        providers = {provider["id"]: provider for provider in raw_providers if isinstance(provider, dict)}
        self.assertEqual(providers["deepseek"]["maskedApiKey"], "sk-…cret")
        self.assertNotIn("apiKey", providers["deepseek"])
        self.assertEqual(providers["deepseek"]["model"], "deepseek-reasoner")
        self.assertEqual(result["maskedApiKey"], "sk-…vate")
        self.assertNotIn("qwen-private", str(result))
        self.assertIn("MAW_POSTPROCESS_QWEN_API_KEY=sk-qwen-private", self.env_path.read_text(encoding="utf-8"))
        self.assertIn("MAW_POSTPROCESS_QWEN_REASONING_MODE=medium", self.env_path.read_text(encoding="utf-8"))
        self.assertEqual(result["reasoningMode"], "medium")
        self.assertEqual(providers["deepseek"]["reasoningMode"], "off")

    def test_qwen_postprocess_reuses_dashscope_api_key(self) -> None:
        self.env_path.write_text("DASHSCOPE_API_KEY=sk-dashscope-shared\n", encoding="utf-8")

        with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": ""}, clear=False):
            config = self.api.get_config()
            providers = {item["id"]: item for item in config["postprocessProviders"]}
            self.assertEqual(providers["qwen"]["maskedApiKey"], "sk-…ared")
            self.assertTrue(providers["qwen"]["hasApiKey"])

            with mock.patch("maw.gui_web.test_llm_connection") as check_connection:
                result = self.api.test_postprocess_connection({
                    "providerId": "qwen",
                    "apiKey": "",
                    "baseUrl": "",
                    "model": "",
                })

        self.assertTrue(result["ok"])
        settings = check_connection.call_args.args[0]
        self.assertEqual(settings.api_key, "sk-dashscope-shared")

    def test_postprocess_settings_keep_saved_key_when_key_field_is_blank(self) -> None:
        self.env_path.write_text(
            "MAW_POSTPROCESS_DEEPSEEK_API_KEY=sk-keep-this-key\n"
            "MAW_POSTPROCESS_DEEPSEEK_MODEL=deepseek-chat\n",
            encoding="utf-8",
        )

        result = self.api.save_postprocess_settings({
            "providerId": "deepseek",
            "apiKey": "",
            "baseUrl": "https://api.deepseek.com/v1",
            "model": "deepseek-reasoner",
        })

        saved = self.env_path.read_text(encoding="utf-8")
        self.assertTrue(result["ok"])
        self.assertIn("MAW_POSTPROCESS_DEEPSEEK_API_KEY=sk-keep-this-key", saved)
        self.assertIn("MAW_POSTPROCESS_DEEPSEEK_MODEL=deepseek-reasoner", saved)
        self.assertEqual(result["maskedApiKey"], "sk-…-key")

    def test_ai_batch_settings_round_trip_between_launcher_and_editor(self) -> None:
        from maw import ai_batches, editor_ai

        self.assertTrue(self.api.save_postprocess_settings({
            "providerId": "deepseek", "model": "deepseek-chat", "baseUrl": "https://example.test",
            "defaultParallelism": 8, "providerParallelism": 2, "reduceOnLimit": False,
        })["ok"])
        provider = next(p for p in editor_ai.provider_payloads(self.env_path) if p["id"] == "deepseek")
        self.assertEqual(provider["providerParallelism"], 2)
        self.assertEqual(ai_batches.policy(self.env_path, "deepseek").limit, 2)
        self.assertEqual(ai_batches.policy(self.env_path, "zhipu").limit, 8)
        self.assertFalse(ai_batches.policy(self.env_path, "zhipu").reduce)
        editor_ai.write_settings(self.env_path, {
            "providerId": "deepseek", "defaultParallelism": 1, "providerParallelism": 0, "reduceOnLimit": True,
        })
        result = self.api.get_postprocess_settings({"providerId": "deepseek"})
        self.assertTrue(result["reduceOnLimit"])
        self.assertEqual(result["defaultParallelism"], 1)
        self.assertEqual(result["providerParallelism"], 0)
        self.assertEqual(ai_batches.policy(self.env_path, "deepseek").limit, 1)

    def test_get_postprocess_settings_returns_raw_key_for_explicit_provider_read(self) -> None:
        self.env_path.write_text(
            "MAW_POSTPROCESS_DEEPSEEK_API_KEY=sk-read-this-key\n",
            encoding="utf-8",
        )

        with mock.patch.dict(os.environ, {"MAW_POSTPROCESS_DEEPSEEK_API_KEY": ""}, clear=False):
            result = self.api.get_postprocess_settings({"providerId": "deepseek"})

        self.assertTrue(result["ok"])
        self.assertEqual(result["apiKey"], "sk-read-this-key")
        self.assertEqual(result["maskedApiKey"], "sk-…-key")

    def test_postprocess_provider_presets_include_zhipu_coding_plan(self) -> None:
        config = self.api.get_config()
        raw_providers = config["postprocessProviders"]
        if not isinstance(raw_providers, list):
            self.fail("postprocessProviders must be a list")
        providers = {provider["id"]: provider for provider in raw_providers if isinstance(provider, dict)}

        self.assertEqual(providers["deepseek"]["model"], "deepseek-flash")
        self.assertEqual(providers["zhipu"]["label"], "智谱 Coding Plan")
        self.assertEqual(providers["zhipu"]["baseUrl"], "https://open.bigmodel.cn/api/coding/paas/v4")
        self.assertEqual(providers["zhipu"]["model"], "glm-5.2")

        result = self.api.save_postprocess_settings({
            "providerId": "zhipu",
            "apiKey": "sk-zhipu-private",
            "baseUrl": "https://open.bigmodel.cn/api/coding/paas/v4",
            "model": "glm-5.2",
        })
        self.assertTrue(result["ok"])
        self.assertNotIn("zhipu-private", str(result))
        self.assertIn("MAW_POSTPROCESS_ZHIPU_API_KEY=sk-zhipu-private", self.env_path.read_text(encoding="utf-8"))

    def test_postprocess_settings_return_field_error_for_injected_line_separator(self) -> None:
        result = self.api.save_postprocess_settings({
            "providerId": "custom",
            "apiKey": "sk-safe",
            "baseUrl": "https://example.com/v1",
            "model": "safe\u2028FFMPEG_PATH=payload",
        })

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "postprocessModel")
        self.assertEqual(result["code"], "config_save_failed")
        self.assertFalse(self.env_path.exists())

    def test_postprocess_settings_reject_invalid_reasoning_mode(self) -> None:
        result = self.api.save_postprocess_settings({
            "providerId": "deepseek",
            "apiKey": "sk-safe",
            "baseUrl": "https://api.deepseek.com",
            "model": "deepseek-flash",
            "reasoningMode": "maximum",
        })

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "postprocessReasoningMode")
        self.assertEqual(result["code"], "invalid_reasoning_mode")
        self.assertFalse(self.env_path.exists())

    def test_three_custom_slots_expose_independent_settings(self) -> None:
        """Given three custom slots, When the second one is saved, Then only it carries the display name."""
        result = self.api.save_postprocess_settings({
            "providerId": "custom2",
            "apiKey": "sk-local",
            "baseUrl": "http://127.0.0.1:11434/v1",
            "model": "qwen3:8b",
            "displayName": "本地 Ollama",
        })

        self.assertTrue(result["ok"])
        env_text = self.env_path.read_text(encoding="utf-8")
        self.assertIn("MAW_POSTPROCESS_CUSTOM2_BASE_URL=http://127.0.0.1:11434/v1", env_text)
        self.assertIn("MAW_POSTPROCESS_CUSTOM2_DISPLAY_NAME=本地 Ollama", env_text)
        providers = {item["id"]: item for item in self.api.get_config()["postprocessProviders"]}
        self.assertEqual(
            [item for item in providers if item.startswith("custom")],
            ["custom", "custom2", "custom3"],
        )
        self.assertEqual(providers["custom2"]["label"], "本地 Ollama")
        self.assertEqual(providers["custom2"]["displayName"], "本地 Ollama")
        self.assertEqual(providers["custom"]["displayName"], "")
        self.assertTrue(providers["custom2"]["hasBaseUrl"] and providers["custom2"]["hasModel"])
        self.assertFalse(providers["custom3"]["hasBaseUrl"] or providers["custom3"]["hasModel"])

    def test_custom_postprocess_display_name_is_saved_and_returned(self) -> None:
        result = self.api.save_postprocess_settings({
            "providerId": "custom",
            "apiKey": "sk-custom",
            "baseUrl": "https://example.com/v1",
            "model": "custom-model",
            "displayName": "本地模型",
        })

        self.assertTrue(result["ok"])
        self.assertEqual(result["label"], "本地模型")
        self.assertIn("MAW_POSTPROCESS_CUSTOM_DISPLAY_NAME=本地模型", self.env_path.read_text(encoding="utf-8"))
        providers = {item["id"]: item for item in self.api.get_config()["postprocessProviders"]}
        self.assertEqual(providers["custom"]["label"], "本地模型")
        self.assertEqual(providers["custom"]["displayName"], "本地模型")

    def test_postprocess_connection_uses_form_values_without_writing_config(self) -> None:
        with mock.patch("maw.gui_web.test_llm_connection") as check_connection:
            result = self.api.test_postprocess_connection({
                "providerId": "custom",
                "apiKey": "sk-entered",
                "baseUrl": "https://example.com/v1",
                "model": "custom-model",
            })

        self.assertTrue(result["ok"])
        settings = check_connection.call_args.args[0]
        self.assertEqual(settings.provider_id, "custom")
        self.assertEqual(settings.api_key, "sk-entered")
        self.assertEqual(settings.base_url, "https://example.com/v1")
        self.assertEqual(settings.model, "custom-model")
        self.assertFalse(self.env_path.exists())

    def test_llm_verification_follows_the_saved_effort(self) -> None:
        form = {"providerId": "custom", "apiKey": "test-only", "baseUrl": "https://api.openai.com/v1",
                "model": "gpt-6.3-astra", "reasoningMode": "xhigh", "save": True}
        with mock.patch("maw.gui_web.test_llm_connection") as check:
            result = self.api.test_postprocess_connection(form)
        self.assertTrue(result["verified"])
        self.assertEqual(check.call_args.args[0].reasoning_mode, "xhigh")
        self.assertTrue(self.api.save_postprocess_settings(form)["verified"])
        self.assertFalse(self.api.save_postprocess_settings({**form, "reasoningMode": "medium"})["verified"])

    def test_postprocess_connection_saves_only_after_successful_check(self) -> None:
        events: list[tuple[str, bool]] = []

        def check_connection(_settings) -> None:
            events.append(("tested", self.env_path.exists()))

        with mock.patch("maw.gui_web.test_llm_connection", side_effect=check_connection):
            result = self.api.test_postprocess_connection({
                "providerId": "custom",
                "apiKey": "sk-tested",
                "baseUrl": "https://example.com/v1",
                "model": "custom-model",
                "save": True,
            })

        self.assertTrue(result["ok"])
        self.assertTrue(result["saved"])
        self.assertTrue(result["verified"])
        self.assertEqual(events, [("tested", False)])
        self.assertIn("MAW_POSTPROCESS_CUSTOM_API_KEY=sk-tested", self.env_path.read_text(encoding="utf-8"))

    def test_postprocess_connection_returns_effective_saved_or_default_fields(self) -> None:
        for provider_id, stored_url, stored_model, expected_url, expected_model in (
            ("custom2", "http://127.0.0.1:1234/v1", "local-model", "http://127.0.0.1:1234/v1", "local-model"),
            ("deepseek", "", "", "https://api.deepseek.com", "deepseek-flash"),
        ):
            with self.subTest(provider=provider_id):
                self.api.save_postprocess_settings({
                    "providerId": provider_id, "apiKey": "sk-fallback-secret",
                    "baseUrl": stored_url, "model": stored_model,
                })
                with mock.patch("maw.gui_web.test_llm_connection") as check_connection:
                    result = self.api.test_postprocess_connection({
                        "providerId": provider_id, "apiKey": "", "baseUrl": "", "model": "", "save": True,
                    })
                self.assertTrue(result["ok"])
                self.assertTrue(result["verified"])
                self.assertEqual(result["baseUrl"], expected_url)
                self.assertEqual(result["model"], expected_model)
                settings = check_connection.call_args.args[0]
                self.assertEqual((settings.base_url, settings.model), (result["baseUrl"], result["model"]))
                self.assertNotIn("apiKey", result)
                self.assertNotIn("sk-fallback-secret", str(result))

    def test_postprocess_connection_does_not_save_when_check_fails(self) -> None:
        with mock.patch(
            "maw.gui_web.test_llm_connection",
            side_effect=LlmClientError("connection failed"),
        ):
            result = self.api.test_postprocess_connection({
                "providerId": "custom",
                "apiKey": "sk-not-saved",
                "baseUrl": "https://example.com/v1",
                "model": "custom-model",
                "save": True,
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_connection_failed")
        self.assertFalse(self.env_path.exists())

    def test_postprocess_connection_http_failure_returns_non_secret_guidance_metadata(self) -> None:
        error = LlmClientError(
            "LLM connection test request failed (HTTP 401)",
            status_code=401,
            operation="connection test",
        )
        with mock.patch("maw.gui_web.test_llm_connection", side_effect=error):
            result = self.api.test_postprocess_connection({
                "providerId": "custom",
                "apiKey": "test-only-key",
                "baseUrl": "https://example.com/v1",
                "model": "custom-model",
                "save": True,
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_connection_failed")
        self.assertEqual(result["httpStatus"], 401)
        self.assertEqual(result["messageId"], "system.auth")
        self.assertEqual(result["providerId"], "custom")
        self.assertEqual(result["operation"], "connection test")
        self.assertNotIn("test-only-key", str(result))
        self.assertFalse(self.env_path.exists())

    def test_llm_probe_recognizes_provider_failures_without_replacing_key(self) -> None:
        original = "EXISTING=yes\n"
        self.env_path.write_text(original, encoding="utf-8")
        # Same HTTP 429, different actionable results. Include a malicious echo
        # and verify neither the response text nor a caller-supplied link escapes.
        secret = "test-only-candidate"
        cases = [
            ("deepseek", "https://api.deepseek.com", 402, "", "balance", "deepseek"),
            ("zhipu", "https://open.bigmodel.cn/api/coding/paas/v4", 429, "1113", "balance", "zhipu"),
            ("zhipu", "https://open.bigmodel.cn/api/coding/paas/v4", 429, "1302", "throttle", "zhipu"),
            ("zhipu", "https://open.bigmodel.cn/api/coding/paas/v4", 429, "1310", "plan_limit", "zhipu"),
            ("zhipu", "https://open.bigmodel.cn/api/coding/paas/v4", 429, "1311", "permission", "zhipu"),
            ("qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1", 403, "Arrearage", "balance", "qwen"),
            ("qwen", "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", 403, "AllocationQuota.FreeTierOnly", "free_tier", "qwen"),
            ("custom", "https://api.openai.com/v1", 429, "insufficient_quota", "quota", "openai"),
            ("custom", "https://openrouter.ai/api/v1", 402, "402", "balance", "openrouter"),
            ("custom2", "https://example.com/v1", 200, "error", "response", ""),
            ("custom3", "http://127.0.0.1:1111/v1", 200, None, "response", ""),
        ]
        for provider, base_url, status, code, hint, service in cases:
            with self.subTest(provider=provider, code=code):
                session = mock.MagicMock()
                session.__enter__.return_value = session
                response = session.post.return_value
                response.status_code = status
                if code is None:
                    response.json.side_effect = ValueError("HTML login page")
                else:
                    response.json.return_value = {"error": {"code": code, "message": secret + " https://bad.invalid/"}}
                with mock.patch("maw.postprocess_llm.requests.Session", return_value=session):
                    result = self.api.test_postprocess_connection({
                        "providerId": provider, "apiKey": secret, "model": "candidate-model",
                        "baseUrl": base_url, "save": True,
                    })
                self.assertFalse(result["ok"])
                self.assertEqual((result["connectionHint"], result["connectionService"]), (hint, service))
                self.assertNotIn(secret, str(result))
                self.assertNotIn("bad.invalid", str(result))
                self.assertEqual(self.env_path.read_text(encoding="utf-8"), original)

    def test_postprocess_connection_exposes_only_known_rejected_parameters(self) -> None:
        for param, code, expected in (
            ("reasoning_effort", "unsupported_value", "reasoning_effort"),
            ("max_tokens", "unsupported_parameter", "max_tokens"),
            ("test-only-secret", "test-only-secret", None),
            (["model"], {"code": "bad"}, None),
        ):
            with self.subTest(param=param), mock.patch("maw.postprocess_llm.requests.Session") as factory:
                response = factory.return_value.__enter__.return_value.post.return_value
                response.status_code = 400
                response.json.return_value = {"error": {"param": param, "code": code, "message": "test-only-secret"}}
                result = self.api.test_postprocess_connection({
                    "providerId": "custom", "apiKey": "test-only-secret", "model": "gpt-6.3-astra",
                    "baseUrl": "https://api.openai.com/v1", "save": True,
                })
                self.assertEqual(result.get("connectionParam"), expected)
                self.assertEqual(result.get("connectionCode"), code if expected else None)
                self.assertNotIn("test-only-secret", str(result))

    def test_llm_settings_return_response_details_only_to_the_failed_probe(self) -> None:
        form = {"providerId": "custom", "apiKey": "test-only-secret", "model": "demo",
                "baseUrl": "https://api.openai.com/v1", "save": True}
        with mock.patch("maw.postprocess_llm.requests.Session") as factory, mock.patch.object(self.api, "_emit") as emit:
            session = factory.return_value.__enter__.return_value
            for action, response in ((self.api.test_postprocess_connection, session.post.return_value),
                                     (self.api.get_postprocess_models, session.get.return_value)):
                with self.subTest(action=action.__name__):
                    response.status_code = 200
                    response.headers = {"X-Request-Id": "req_42", "Set-Cookie": "cookie-private"}
                    response.json.return_value = {"error": {"message": "test-only-secret", "details": ["more info"]}}
                    result = action(form)
                    self.assertFalse(result["ok"])
                    self.assertEqual(result["httpStatus"], 200)
                    self.assertEqual(result["connectionService"], "openai")
                    self.assertEqual(result["requestId"], "req_42")
                    self.assertEqual(json.loads(result["providerResponse"])["error"]["details"], ["more info"])
                    self.assertNotIn("more info", result["detail"])
                    self.assertNotIn("test-only-secret", str(result))
                    self.assertNotIn("cookie-private", str(result))
                    self.assertNotIn("providerResponseTruncated", result)
            emit.assert_not_called()
        self.assertFalse(self.env_path.exists())

    def test_llm_settings_mark_truncation_and_omit_empty_response_details(self) -> None:
        with mock.patch("maw.postprocess_llm.requests.Session") as factory:
            response = factory.return_value.__enter__.return_value.post.return_value
            response.status_code = 400
            response.json.side_effect = ValueError("plain text")
            response.headers = {}
            form = {"providerId": "custom", "apiKey": "test-only-secret", "model": "demo",
                    "baseUrl": "https://example.test/v1"}
            response.text = "reason " * 6000
            result = self.api.test_postprocess_connection(form)
            self.assertTrue(result["providerResponseTruncated"])
            self.assertTrue(result["providerResponse"].startswith("reason "))
            response.text = ""
            result = self.api.test_postprocess_connection(form)
            self.assertNotIn("providerResponse", result)
            self.assertNotIn("providerResponseTruncated", result)
            self.assertNotIn("requestId", result)
            response.headers = {"Request-Id": "req_empty_body"}
            result = self.api.test_postprocess_connection(form)
            self.assertEqual(result["requestId"], "req_empty_body")
            self.assertNotIn("providerResponse", result)

    def test_invalid_llm_key_is_rejected_before_request_or_save(self) -> None:
        key = "sk-demo请在此填写密钥"
        with mock.patch("maw.gui_web.list_llm_models", return_value=[]) as listing, \
                mock.patch("maw.gui_web.test_llm_connection") as probe:
            for action in (self.api.get_postprocess_models, self.api.test_postprocess_connection,
                           self.api.save_postprocess_settings):
                with self.subTest(action=action.__name__):
                    result = action({"providerId": "custom", "apiKey": key, "model": "demo",
                                     "baseUrl": "https://example.com/v1"})
                    self.assertFalse(result["ok"])
                    self.assertEqual(result["field"], "postprocessApiKey")
                    self.assertEqual(result["code"], "api_key_invalid_format")
                    self.assertNotIn(key, str(result))
            listing.assert_not_called()
            probe.assert_not_called()
        self.assertFalse(self.env_path.exists())

    def test_postprocess_models_use_form_values_without_writing_config(self) -> None:
        with mock.patch("maw.gui_web.list_llm_models", return_value=["model-a", "model-b"]) as list_models:
            result = self.api.get_postprocess_models({
                "providerId": "custom",
                "apiKey": "sk-entered",
                "baseUrl": "https://example.com/v1",
                "model": "custom-model",
            })

        self.assertTrue(result["ok"])
        self.assertEqual(result["models"], ["model-a", "model-b"])
        settings = list_models.call_args.args[0]
        self.assertEqual(settings.provider_id, "custom")
        self.assertEqual(settings.api_key, "sk-entered")
        self.assertEqual(settings.base_url, "https://example.com/v1")
        self.assertEqual(settings.model, "custom-model")
        self.assertFalse(self.env_path.exists())

    def test_postprocess_models_http_failure_returns_non_secret_status_metadata(self) -> None:
        error = LlmClientError(
            "LLM model list request failed (HTTP 404)",
            status_code=404,
            operation="model list",
        )
        with mock.patch("maw.gui_web.list_llm_models", side_effect=error):
            result = self.api.get_postprocess_models({
                "providerId": "custom",
                "apiKey": "test-only-key",
                "baseUrl": "https://example.com/v1",
                "model": "custom-model",
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_models_failed")
        self.assertEqual(result["httpStatus"], 404)
        self.assertEqual(result["providerId"], "custom")
        self.assertEqual(result["operation"], "model list")
        self.assertEqual(result["connectionService"], "")
        self.assertNotIn("providerResponse", result)
        self.assertNotIn("test-only-key", str(result))
        self.assertFalse(self.env_path.exists())

    def test_legacy_setting_bridges_return_structured_errors_for_invalid_values(self) -> None:
        settings = self.api.save_settings({
            "providerId": "qwen",
            "modelId": "qwen-audio-3.0-asr-flash-filetrans",
            "apiKey": "safe\x1cFFMPEG_PATH=payload",
        })
        prefs = self.api.save_prefs({"language": "safe\x85FFMPEG_PATH=payload"})
        ffmpeg = self.api.save_ffmpeg_path({"path": "safe\u2029FFMPEG_PATH=payload"})

        for result, code in ((settings, "api_key_invalid_format"), (prefs, "config_save_failed"), (ffmpeg, "config_save_failed")):
            with self.subTest(result=result):
                self.assertFalse(result["ok"])
                self.assertEqual(result["code"], code)
                self.assertEqual(result["messageId"], f"err.{code}")
                self.assertEqual(result["args"], [])
        self.assertFalse(self.env_path.exists())

    def test_fixed_replacement_bridge_returns_chainable_project_and_srt_paths(self) -> None:
        project = self.root / "clip.mosp"
        project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "错字"}]}, ensure_ascii=False),
            encoding="utf-8",
        )

        result = self.api.run_fixed_replacement({
            "projectPath": str(project),
            "srtPath": "",
            "outputMode": "both",
            "replacements": [{"source": "错", "target": "正"}],
        })

        self.assertTrue(result["ok"])
        output_project = Path(str(result["projectPath"]))
        output_srt = Path(str(result["srtPath"]))
        self.assertTrue(output_project.is_file())
        self.assertTrue(output_srt.is_file())
        self.assertEqual(get_main_track(json.loads(output_project.read_text(encoding="utf-8")))["segments"][0]["text"], "正字")

    def test_fixed_process_bridge_supports_conversion_without_rules(self) -> None:
        project = self.root / "clip.mosp"
        project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "軟件"}]}, ensure_ascii=False),
            encoding="utf-8",
        )

        result = self.api.run_fixed_process({
            "projectPath": str(project),
            "srtPath": "",
            "outputMode": "both",
            "replacements": [],
            "conversion": "to_simplified",
        })

        self.assertTrue(result["ok"])
        self.assertEqual(get_main_track(json.loads(Path(str(result["projectPath"])).read_text(encoding="utf-8")))["segments"][0]["text"], "软件")

    def test_generate_waveform_project_creates_media_only_embedded_project(self) -> None:
        """Given media, When generating waveform, Then a normalized project without inline caches is written."""
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")
        embedded = {
            "segments": [],
            "media": str(media.resolve()),
            "waveform": {
                "schema": "moy.asr.waveform.v1",
                "encoding": "i8-minmax-base64",
                "peak_count": 2,
                "peaks_per_second": 1,
                "duration_ms": 2000,
                "data": "AQIDBA==",
            },
        }

        ffmpeg = self.root / "ffmpeg.exe"
        with (
            mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(
                ffmpeg=ffmpeg,
                ffprobe=None,
            )),
            mock.patch("maw.gui_web.embed_media_caches", return_value=SimpleNamespace(project=embedded, waveform_error=None, reapeaks_path=None)) as embed,
        ):
            result = self.api.generate_waveform_project({
                "mediaPath": str(media),
                "generateSpectral": True,
                "audioTrack": "2",
                "defaultAudioTrack": "1",
            })

        self.assertTrue(result["ok"])
        project_path = Path(str(result["projectPath"]))
        self.assertTrue(project_path.is_file())
        self.assertEqual(project_path.name, "clip.waveform.mosp")
        project = json.loads(project_path.read_text(encoding="utf-8"))
        self.assertEqual(project["schema"], "moy.asr.project.v2")
        self.assertEqual(get_main_track(project)["segments"], [])
        self.assertEqual((project_path.parent / project["media"]).resolve(), media.resolve())
        # 工程去内联：波形缓存不再写进工程文件，只保留在 embed 结果的运行态里。
        self.assertNotIn("waveform", project)
        self.assertNotIn("spectral", project)
        self.assertNotIn("waveform_reapeaks", project)
        embed.assert_called_once_with(
            make_project([], project_fields={"media": str(media.resolve())}),
            media.resolve(),
            source_media_path=media.resolve(),
            generate_spectral=True,
            generate_thumbnails=False,
            ffmpeg_bin=str(ffmpeg),
            audio_track=2,
            default_audio_track=1,
        )

    def test_generate_waveform_project_binds_converted_audio_before_collecting_peaks(self) -> None:
        source = self.root / "recording.mp3"
        source.write_bytes(b"original")
        converted = self.root / "recording.m4a"
        converted.write_bytes(b"converted")
        embedded = {"segments": [], "media": str(converted), "waveform": {
            "schema": "moy.asr.waveform.v1", "encoding": "i8-minmax-base64",
            "peak_count": 1, "peaks_per_second": 1, "duration_ms": 1000, "data": "AQI=",
        }}
        with (mock.patch("maw.gui_web.project_mp3_m4a", return_value=converted),
              mock.patch("maw.gui_web.embed_media_caches", return_value=SimpleNamespace(
                  project=embedded, waveform_error=None, reapeaks_path=None)) as embed):
            result = self.api.generate_waveform_project({"mediaPath": str(source)})
        self.assertTrue(result["ok"])
        self.assertEqual(embed.call_args.kwargs["source_media_path"], converted)
        self.assertIn("MP3 已转为 M4A", result["warnings"][0])
        self.assertEqual(json.loads(Path(result["projectPath"]).read_text(encoding="utf-8"))["media"], converted.name)
        self.assertEqual(source.read_bytes(), b"original")

    def test_generate_waveform_project_rejects_invalid_embedded_waveform(self) -> None:
        """Given unusable cache output, When generating waveform, Then no project is published."""
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")
        embedded = {"segments": [], "media": str(media.resolve()), "waveform": {"peak_count": 2}}

        with mock.patch("maw.gui_web.embed_media_caches", return_value=SimpleNamespace(project=embedded, waveform_error=RuntimeError("decode failed"), reapeaks_path=None)):
            result = self.api.generate_waveform_project({"mediaPath": str(media)})

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "waveform_unavailable")
        self.assertEqual(result["detail"], "decode failed")
        self.assertFalse((self.root / "clip.waveform.mosp").exists())

    def test_generate_waveform_project_uses_collision_safe_project_name(self) -> None:
        """Given an existing waveform project, When generating again, Then the original is preserved."""
        media = self.root / "clip.wav"
        media.write_bytes(b"audio")
        original = self.root / "clip.waveform.mosp"
        original.write_text("original\n", encoding="utf-8", newline="\n")
        embedded = {
            "segments": [],
            "media": str(media.resolve()),
            "waveform": {
                "schema": "moy.asr.waveform.v1",
                "encoding": "i8-minmax-base64",
                "peak_count": 1,
                "peaks_per_second": 1,
                "duration_ms": 1000,
                "data": "AQI=",
            },
        }

        with mock.patch("maw.gui_web.embed_media_caches", return_value=SimpleNamespace(project=embedded, waveform_error=None, reapeaks_path=None)):
            result = self.api.generate_waveform_project({"mediaPath": str(media)})

        self.assertTrue(result["ok"])
        self.assertEqual(Path(str(result["projectPath"])).name, "clip.waveform-1.mosp")
        self.assertEqual(original.read_text(encoding="utf-8"), "original\n")

    def test_generate_waveform_project_rejects_missing_media_structured(self) -> None:
        """Given a missing media path, When generating waveform, Then the bridge returns an error result."""
        result = self.api.generate_waveform_project({"mediaPath": str(self.root / "missing.wav")})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "mediaPath")

    def test_launcher_waveform_contract_uses_utility_media_and_no_subtitle_requirement(self) -> None:
        """Given launcher assets, When checking waveform mode, Then it uses Utilities media and exposes both actions."""
        html = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        self.assertIn('data-i18n="toolbox_waveform"', html)
        self.assertIn('data-tool-action="waveform"', html)
        waveform_action = html.index('data-tool-action="waveform"')
        self.assertGreater(waveform_action, html.index('class="toolbox-footer"'))
        self.assertIn("generate_waveform_project", script)
        self.assertIn('const mediaPath = $("toolboxUtilityMediaPath").value.trim()', script)
        self.assertIn('id="toolboxGenerateSpectral" class="auto-head-switch" type="checkbox" role="switch"', html)
        self.assertIn('generateSpectral: $("toolboxGenerateSpectral").checked', script)
        self.assertIn("audioTrack: selectedToolboxAudioTrack()", script)
        self.assertIn("defaultAudioTrack: defaultToolboxAudioTrack()", script)
        self.assertNotIn('generateSpectral: $("generateSpectral").checked', script)
        self.assertIn('id="generateWaveform"', html)
        self.assertIn('id="runWaveform"', html)
        self.assertIn('toolbox_run_waveform: "生成波形并打开编辑器"', launcher_sources_text(ROOT))
        self.assertIn("async function generateWaveformProject(openEditor)", script)
        self.assertIn('setResult(postprocessErrorText(result), "error")', script)
        self.assertNotIn("t(result.code)", script)
        self.assertIn("if (openEditor) {", script)
        self.assertIn("await launcherRuntime.openServerEditor()", script)

    def test_launcher_toolbox_uses_primary_tabs_for_postprocessing_and_utilities(self) -> None:
        """Given Launcher assets, When rendering Toolbox, Then primary tabs split subtitle and media workflows."""
        html = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        strings = launcher_sources_text(ROOT)
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        header = html.index('class="toolbox-header"')
        primary_tabs = html.index('id="toolboxPrimaryTabList"')
        postprocess_view = html.index('id="toolboxPostprocessView"')
        utilities_view = html.index('id="toolboxUtilitiesView"')
        postprocess_html = html[postprocess_view:utilities_view]
        utilities_html = html[utilities_view:html.index('class="toolbox-footer"')]
        utilities_content = html.index('id="toolboxUtilitiesContent"')
        utility_panels = html.index('class="toolbox-utility-panels"', utilities_content)
        alignment_panel = html.index('id="toolboxAlignmentPanel"', utility_panels)
        alignment_close = html.index("</section>", alignment_panel)
        ffconcat_panel = html.index('id="toolboxFfconcatPanel"', alignment_panel)

        self.assertLess(header, primary_tabs)
        self.assertLess(primary_tabs, postprocess_view)
        self.assertIn('id="toolboxPostprocessPrimaryTab"', html)
        self.assertIn('id="toolboxUtilitiesPrimaryTab"', html)
        self.assertIn('data-i18n="toolbox_group_postprocess"', html)
        self.assertIn('data-i18n="toolbox_group_utilities"', html)
        self.assertIn('id="toolboxPostprocessView" class="toolbox-primary-view" role="tabpanel"', html)
        self.assertIn('id="toolboxUtilitiesView" class="toolbox-primary-view hidden" role="tabpanel"', html)
        self.assertIn('id="toolboxUtilitiesContent" class="toolbox-utilities-content hidden"', utilities_html)
        self.assertNotIn('aria-orientation="vertical"', utilities_html)
        self.assertLess(utility_panels, alignment_panel)
        self.assertLess(alignment_close, ffconcat_panel)
        for tab_id in ("toolboxMatchTab", "toolboxOcrTab", "toolboxLlmTab", "toolboxReplaceTab", "toolboxTimestampsTab"):
            self.assertIn(f'id="{tab_id}"', postprocess_html)
        for tab_id in ("toolboxWaveformTab", "toolboxFfconcatTab", "toolboxScriptAlignmentTab", "toolboxAlignmentTab", "toolboxBurnSubtitleTab", "toolboxExtractAudioTab"):
            self.assertIn(f'id="{tab_id}"', utilities_html)
        self.assertLess(html.index('id="toolboxScriptAlignmentTab"'), html.index('id="toolboxBurnSubtitleTab"'))
        self.assertLess(html.index('id="toolboxBurnSubtitleTab"'), html.index('id="toolboxFfconcatTab"'))
        self.assertLess(html.index('id="toolboxFfconcatTab"'), html.index('id="toolboxAlignmentTab"'))
        self.assertLess(html.index('id="toolboxAlignmentTab"'), html.index('id="toolboxExtractAudioTab"'))
        self.assertLess(html.index('id="toolboxExtractAudioTab"'), html.index('id="toolboxWaveformTab"'))
        # 媒体工具记住上次选择的工具；从未选择时回退到第一项（文稿匹配）。
        self.assertIn(
            'toolboxSectionForTool(tab.dataset.tool) === section',
            script,
        )
        self.assertIn(
            'return $("toolboxToolNav");',
            script,
        )
        self.assertNotIn('id="toolboxWaveformTab"', postprocess_html)
        self.assertNotIn('id="toolboxFfconcatTab"', postprocess_html)
        self.assertIn('toolbox_title: "工具箱"', strings)
        self.assertIn('toolbox_title: "Toolbox"', strings)
        self.assertIn('toolbox_group_postprocess: "字幕处理"', strings)
        self.assertIn('toolbox_group_utilities: "媒体工具"', strings)
        self.assertIn('toolbox_utility_media: "媒体文件"', strings)
        self.assertIn('toolbox_utility_media: "Media file"', strings)
        self.assertIn('toolbox_burn_subtitle: "烧录字幕"', strings)
        self.assertIn('id="configureAutoBurn"', html)
        self.assertIn('id="configureAutoBurn" class="inline-link"', html)
        self.assertIn('id="toolboxBurnVideoEncoder"', html)
        self.assertIn('id="toolboxBurnVideoEncoderField" class="field"', html)
        self.assertIn('data-i18n="toolbox_burn_notice"', html)
        self.assertIn('toolbox_burn_notice:', strings)
        self.assertIn('toolbox_video_encoder_amf: "AMD AMF"', strings)
        self.assertIn('toolbox_extract_audio: "Extract audio"', strings)
        self.assertIn('toolbox_timestamps: "生成时间码"', strings)
        self.assertIn('toolbox_timestamps: "Generate timestamps"', strings)
        self.assertEqual(html.count('role="tablist"'), 5)
        self.assertIn('id="toolboxPostprocessTabList"', html)
        self.assertIn('id="toolboxUtilitiesTabList"', html)
        self.assertIn('<div class="toolbox-tab-list toolbox-tab-list-5">', postprocess_html)
        self.assertIn('data-i18n="toolbox_group_timestamp_media">媒体来源</h3>', html)
        timestamp_panel = html[html.index('id="toolboxTimestampsPanel"'):]
        self.assertLess(timestamp_panel.index('data-i18n="toolbox_group_timestamp_media"'), timestamp_panel.index('data-i18n="toolbox_group_alignment_model"'))
        self.assertIn('id="toolboxAlignmentModelHint" class="hint toolbox-settings-hint toolbox-alignment-model-hint"', timestamp_panel)
        self.assertIn('<span data-i18n="toolbox_timestamp_model_hint">', timestamp_panel)
        self.assertIn('id="openAlignmentModelSettings" class="inline-link"', timestamp_panel)
        self.assertNotIn('<p class="hint" data-i18n="toolbox_timestamp_model_hint">', timestamp_panel)
        self.assertNotIn('工程有可用视频时自动使用；独立 SRT 会回退到当前 Launcher 视频；如果当前媒体是音频或无视频，必须选择视频。', html)
        self.assertNotIn('SRT 没有媒体路径；工程若已记录媒体可留空，否则请选择原始音频/视频。', html)
        self.assertIn('id="toolboxMatchTab" class="toolbox-tab active" type="button" role="tab" tabindex="0"', html)
        self.assertIn('id="toolboxWaveformTab" class="toolbox-tab" type="button" role="tab" tabindex="-1"', html)
        self.assertIn('id="toolboxUtilityMediaPath"', utilities_html)
        self.assertIn('id="pickToolboxUtilityMedia"', utilities_html)
        self.assertIn('function selectToolboxSection(section)', script)
        self.assertIn('function moveToolFocus(event)', script)
        self.assertIn('launcherRuntime.showPage("toolbox");', script)
        self.assertIn('mediaPathAuto:', script)
        self.assertIn('$("toolboxUtilityMediaPath").value = $("mediaPath").value.trim();', script)
        self.assertIn('bridge("choose_file", { kind: "media" })', script)
        self.assertIn('bridge("run_timestamp_alignment"', script)

    def test_launcher_exposes_separate_speech_alignment_toolbox_contract(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)
        postprocess_script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        styles = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        for element_id in (
            "toolboxAlignmentTab",
            "toolboxAlignmentPanel",
            "toolboxAlignmentInputs",
            "toolboxAlignmentProjectDropZone",
            "toolboxAlignmentProjectPath",
            "pickToolboxAlignmentProject",
            "toolboxAlignmentScriptDropZone",
            "toolboxAlignmentScriptPath",
            "pickToolboxAlignmentScript",
            "toolboxAlignmentGapSettings",
            "toolboxAlignmentGapMinimum",
            "toolboxAlignmentGapThreshold",
            "toolboxAlignmentGapLeadIn",
            "toolboxAlignmentGapLeadOut",
            "runToolboxAlignment",
            "stopToolboxAlignment",
        ):
            self.assertIn(f'id="{element_id}"', page)
        self.assertIn('id="toolboxAlignmentProjectPath"', page)
        self.assertIn('data-i18n="toolbox_alignment_input_project">MAW 工程</label>', page)
        self.assertIn('data-i18n="toolbox_alignment_input_script">校对文稿</label>', page)
        self.assertNotIn('id="toolboxAlignmentMediaDropZone"', page)
        self.assertNotIn('id="toolboxAlignmentMediaPath"', page)
        self.assertEqual(page.count('id="toolboxUtilityMediaDropZone"'), 1)
        self.assertGreater(page.index('id="toolboxAlignmentInputs"'), page.index('class="toolbox-content"'))
        self.assertGreater(page.index('id="toolboxAlignmentGapSettings"'), page.index('id="toolboxAlignmentInputs"'))
        self.assertIn('<span data-i18n="toolbox_alignment_gap_heading">自动标记静音</span>', page)
        self.assertIn('id="toolboxAlignmentGapMinimum" type="number" min="100" max="60000" step="50" value="400"', page)
        self.assertIn('id="toolboxAlignmentGapThreshold" type="number" min="-96" max="0" step="1" value="-28"', page)
        self.assertIn('id="toolboxAlignmentGapLeadIn" type="number" min="0" max="2000" step="10" value="120"', page)
        self.assertIn('id="toolboxAlignmentGapLeadOut" type="number" min="0" max="2000" step="10" value="80"', page)
        self.assertNotIn('id="toolboxAlignmentGapHysteresis"', page)
        self.assertLess(page.index('id="toolboxUtilityMediaDropZone"'), page.index('id="toolboxUtilitiesTabList"'))
        self.assertLess(page.index('id="toolboxBurnSubtitleDropZone"'), page.index('id="toolboxGreenScreen"'))
        self.assertLess(page.index('id="toolboxGreenScreen"'), page.index('id="toolboxBurnVideoEncoderField"'))
        self.assertIn('data-tool="alignment"', page)
        alignment_tab = page.index('id="toolboxAlignmentTab"')
        self.assertLess(alignment_tab, page.index('id="toolboxWaveformTab"'))
        self.assertGreater(alignment_tab, page.index('id="toolboxFfconcatTab"'))
        self.assertIn('data-tool-action="alignment"', page)
        self.assertIn('toolbox_alignment: "口播对齐"', launcher_script)
        self.assertIn('toolbox_alignment: "Speech alignment"', launcher_script)
        self.assertIn('bridge("start_alignment_server"', postprocess_script)
        self.assertIn('bridge("stop_alignment_server")', postprocess_script)
        self.assertIn('target === "toolboxAlignmentProject"', launcher_script)
        self.assertIn('target === "toolboxAlignmentScript"', launcher_script)
        self.assertNotIn('target === "toolboxAlignmentMedia"', launcher_script)
        self.assertIn('return ["ocrTerms", "scriptAlignment", "alignment", "waveform", "ffconcat", "burnSubtitle", "extractAudio"].includes(tool)', postprocess_script)
        self.assertIn('"scriptAlignment", "alignment", "burnSubtitle", "extractAudio", "waveform"', postprocess_script)
        self.assertIn('function syncUtilityMediaFieldState()', postprocess_script)
        self.assertIn('$("toolboxUtilityMediaPath").disabled = disabled', postprocess_script)
        self.assertIn('mediaPath: $("toolboxUtilityMediaPath").value.trim()', postprocess_script)
        self.assertNotIn("toolboxAlignmentMediaPath", postprocess_script)
        self.assertIn('const ALIGNMENT_GAP_REMOVE_KEY = "maw.launcher.alignment.gap_remove";', postprocess_script)
        self.assertIn("function initializeAlignmentGapRemove()", postprocess_script)
        self.assertIn("saveAlignmentGapRemove(alignmentGapRemove);", postprocess_script)
        self.assertIn('const autoMarkSilence = alignmentAutoMarkSilence();', postprocess_script)
        self.assertIn(
            'const gapRemove = autoMarkSilence ? alignmentGapRemoveFromControls({ normalizeFields: true }) : undefined;',
            postprocess_script,
        )
        self.assertIn('...inputs, autoMarkSilence, ...(gapRemove ? { gapRemove } : {}),', postprocess_script)
        self.assertIn('.toolbox-alignment-inputs {\n  display: grid;\n  gap: 10px;\n}', styles)
        self.assertIn('.toolbox-panel .toolbox-alignment-gap-settings {\n  margin-top: 12px;\n}', styles)
        self.assertIn('.toolbox-utilities-content {\n  display: grid;\n  gap: 12px;', styles)
        self.assertIn('.toolbox-output-action {\n  display: flex;\n  flex: 1 1 auto;\n  gap: 8px;', styles)
        self.assertIn('.toolbox-tab-list-5 {\n  grid-template-columns: repeat(5, minmax(0, 1fr));\n}', styles)
        self.assertIn('$("toolboxPanel").classList.toggle("toolbox-utilities-active", section === "utilities")', postprocess_script)
        self.assertNotIn('"alignment"', postprocess_script[postprocess_script.index("const AUTO_STEP_ORDER"):postprocess_script.index("let autoPlanSaveTimer")])

    def test_deepseek_note_links_to_toolbox_ai_processing(self) -> None:
        """Given the DeepSeek easter-egg note, When rendered, Then the AI-processing link opens the toolbox tab."""
        launcher_script = launcher_sources_text(ROOT)
        postprocess_script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        needles = {
            "launcher.js": [
                "function renderProviderNote(providerItem)",
                'link.dataset.i18n = "toolbox_llm";',
                "launcherRuntime?.openToolboxAiProcessing?.()",
            ],
            "postprocess.js": [
                "launcherRuntime.openToolboxAiProcessing = () => {",
                'selectTool("llm");',
            ],
        }
        missing = [needle for needle in needles["launcher.js"] if needle not in launcher_script]
        missing += [needle for needle in needles["postprocess.js"] if needle not in postprocess_script]
        self.assertEqual(missing, [], f"缺少彩蛋链接契约：{missing}")

    def test_llm_provider_is_remembered_per_task(self) -> None:
        """Given the AI-processing panel, When tasks and providers change, Then each task keeps its own provider."""
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        needles = [
            'const LLM_PROVIDER_BY_TASK_KEY = "maw.launcher.llm.provider_by_task";',
            'translate_zh: "translate"',
            'translate_en: "translate"',
            "function providerIdForTask(operation)",
            "function rememberProviderForTask(operation, providerId)",
            "restoreProviderForTask(next);",
            'rememberProviderForTask($("postprocessOperation").value, $("postprocessProvider").value)',
            'providerId: stepProviderId("proofread")',
            'providerId: stepProviderId("resegment")',
            'providerId: stepProviderId("translate")',
        ]
        missing = [needle for needle in needles if needle not in script]
        self.assertEqual(missing, [], f"缺少按任务记忆契约：{missing}")

    def test_loopback_base_url_accepts_common_local_endpoints(self) -> None:
        """Given local LLM endpoints, When checking loopback detection, Then scheme-less forms still match."""
        from maw import gui_web

        for base_url in (
            "http://127.0.0.1:1234/v1",
            "127.0.0.1:1234/v1",
            "http://localhost:11434",
            "localhost:8080/api",
            "http://[::1]:1234/v1",
        ):
            self.assertTrue(gui_web._loopback_base_url(base_url), base_url)
        for base_url in ("https://api.deepseek.com", "example.com/v1", "", "http://0.0.0.0:1234"):
            self.assertFalse(gui_web._loopback_base_url(base_url), base_url or "<empty>")

    def test_toolbox_hides_unconfigured_custom_slots(self) -> None:
        """Given custom slots #2/#3 without a base URL, When rendering provider selects, Then only the toolbox hides them.

        工具箱下拉隐藏未填 URL 的自定义接口 #2/#3；设置页保留全部槽位作为补填入口。
        设置页切换供应商时直接以 llmProvider 的值渲染，不得先把值同步给工具箱下拉——
        未配置槽位在工具箱没有对应 option，直同步会复现跳回第一项问题（261011 反馈 #33/#36）。
        """
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)

        needles = [
            'function isCustomSlot(item) { return ["custom", "custom2", "custom3"].includes(String(item?.id || "")); }',
            "function customSlotVisibleInToolbox(item)",
            'if (select.id !== "llmProvider" && !customSlotVisibleInToolbox(item)) return;',
            "fillProviderSelects(selectedProvider);",
            "fillProviderSelects(item.id);",
            # 设置页 change 直接渲染 llmProvider 的值；工具箱保持自身选中项。
            'renderProvider($("llmProvider").value, { syncToolbox: false })',
        ]
        missing = [needle for needle in needles if needle not in script]
        self.assertEqual(missing, [], f"postprocess.js 缺少：{missing}")
        self.assertNotIn('$("postprocessProvider").value = $("llmProvider").value', script)

        label_keys = ["llm_custom_provider_2", "llm_custom_provider_3"]
        missing_keys = [key for key in label_keys if key not in launcher_script]
        self.assertEqual(missing_keys, [], f"launcher.js 缺少槽位文案：{missing_keys}")

    def test_custom_provider_label_mentions_local_models(self) -> None:
        """Given the custom LLM provider, When labeled, Then its name and the local-model hint are present."""
        launcher_script = launcher_sources_text(ROOT)
        html = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")

        missing = [needle for needle in [
            'llm_custom_provider: "自定义接口（或本地模型）"',
            "llm_local_model_hint:",
        ] if needle not in launcher_script]
        if 'data-i18n="llm_local_model_hint"' not in html:
            missing.append('index.html 缺少本地模型提示')
        if "OpenAI 通用接口" in launcher_script:
            missing.append("launcher.js 仍残留旧称谓")
        for spec in (ROOT / "tests" / "e2e").glob("launcher*.spec.mjs"):
            if "OpenAI 通用接口" in spec.read_text(encoding="utf-8"):
                missing.append(f"{spec.name} 仍断言旧称谓")
        self.assertEqual(missing, [], f"更名契约缺失：{missing}")

    def test_toolbox_close_returns_to_transcribe_and_ffconcat_marks_its_input(self) -> None:
        """Given Toolbox source, When leaving the page or validating FFconcat, Then navigation and invalid state stay accessible."""
        html = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        self.assertIn('} else if (launcherRuntime.getActivePage() === "toolbox") {\n      launcherRuntime.navigateTo("transcribe");', script)
        self.assertIn('$("toolboxBackToTranscribe").classList.toggle("hidden", toolboxOpenMode !== "auto-config");', script)
        self.assertIn('id="postprocessFfconcatPath"', html)
        self.assertIn('id="postprocessFfconcatPathError"', html)
        self.assertIn('id="toolboxFfconcatDropZone"', html)
        self.assertIn('setFieldError("postprocessFfconcatPath", t("toolbox_need_ffconcat"))', script)

    def test_toolbox_presentation_and_ffconcat_drop_contracts(self) -> None:
        """Given Launcher assets, When rendering Toolbox utilities, Then feedback, drop targets, and labels stay scoped."""
        html = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        styles = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertNotIn('class="toolbox-beta"', html)
        self.assertNotIn('toolboxIssuesLink', html)
        self.assertIn('.toolbox-result {\n  margin-top: 16px;', styles)
        self.assertNotIn('.toolbox-content > .toolbox-result', styles)
        self.assertIn('bindDropField("toolboxFfconcatDropZone", "toolboxFfconcat", "toolboxFfconcatDropZone")', script)
        self.assertIn('target === "toolboxFfconcat"', script)
        self.assertIn('event.type === "dropFfconcat"', script)

    def test_script_match_bridge_returns_chainable_project_and_srt_paths(self) -> None:
        project = self.root / "clip.mosp"
        script = self.root / "script.txt"
        project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "旧句"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        script.write_text("旧句。", encoding="utf-8")

        result = self.api.run_script_match({
            "projectPath": str(project),
            "scriptPath": str(script),
            "outputMode": "both",
            "extraSplitPunctuation": ["，", "。", "？", "！", "；", ",", "."],
            "preservePunctuation": ["？", "！"],
        })

        self.assertTrue(result["ok"])
        output_project = Path(str(result["projectPath"]))
        output_srt = Path(str(result["srtPath"]))
        self.assertTrue(output_project.is_file())
        self.assertTrue(output_srt.is_file())
        self.assertTrue(output_project.name.startswith("clip.文稿匹配"))
        self.assertEqual(get_main_track(json.loads(output_project.read_text(encoding="utf-8")))["segments"][0]["text"], "旧句")
        self.assertNotIn("旧句。", output_srt.read_text(encoding="utf-8"))

    def test_script_preview_returns_bounded_utf8_text(self) -> None:
        script = self.root / "preview.txt"
        script.write_text("甲" * 300, encoding="utf-8")

        result = self.api.read_script_preview({"path": str(script)})

        self.assertTrue(result["ok"])
        self.assertEqual(len(str(result["preview"])), 240)
        self.assertTrue(result["truncated"])

    def test_markdown_script_preview_omits_front_matter_and_heading_markers(self) -> None:
        script = self.root / "preview.md"
        script.write_text(
            "---\n"
            "title: 测试文稿\n"
            "tags: []\n"
            "---\n\n"
            "# 标题\n"
            "正文\n",
            encoding="utf-8",
        )

        result = self.api.read_script_preview({"path": str(script)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["preview"], "标题\n正文")
        self.assertFalse(result["truncated"])

    def test_markdown_script_preview_can_clean_inline_symbols(self) -> None:
        script = self.root / "inline-preview.md"
        script.write_text("**粗体**\n==高亮==\n", encoding="utf-8")

        cleaned = self.api.read_script_preview({"path": str(script)})
        preserved = self.api.read_script_preview({"path": str(script), "cleanMarkdownSymbols": False})

        self.assertEqual(cleaned["preview"].rstrip("\n"), "粗体\n高亮")
        self.assertEqual(preserved["preview"].rstrip("\n"), "**粗体**\n==高亮==")

    def test_script_preview_uses_processed_split_and_tail_punctuation(self) -> None:
        script = self.root / "processed-preview.txt"
        script.write_text("第一句，第二句？第三句。", encoding="utf-8")

        result = self.api.read_script_preview({
            "path": str(script),
            "extraSplitPunctuation": ["，", "。", "？", "！", "；", ",", "."],
            "preservePunctuation": ["？", "！"],
        })

        self.assertTrue(result["ok"])
        self.assertEqual(result["preview"], "第一句\n第二句？\n第三句")

    def test_script_preview_and_match_default_to_stripping_terminal_punctuation(self) -> None:
        project = self.root / "default-punctuation.mosp"
        script = self.root / "default-punctuation.txt"
        project.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "你好世界"}]}), encoding="utf-8")
        script.write_text("你好，世界。", encoding="utf-8")
        preview = self.api.read_script_preview({"path": str(script)})
        self.assertEqual(preview["preview"], "你好\n世界")
        match_preview = self.api.preview_script_match({"projectPath": str(project), "scriptPath": str(script)})
        self.assertEqual(match_preview["preview"], "1. 你好\n2. 世界")
        result = self.api.run_script_match({"projectPath": str(project), "scriptPath": str(script), "outputMode": "project"})
        self.assertTrue(result["ok"])
        self.assertEqual("".join(segment["text"] for segment in get_main_track(read_project(Path(result["projectPath"])))["segments"]), "你好世界")

    def test_script_match_bridge_forwards_markdown_cleanup_setting(self) -> None:
        project = self.root / "clip.mosp"
        script = self.root / "inline-match.md"
        project.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "这样"}]}), encoding="utf-8")
        script.write_text("**这样**", encoding="utf-8")

        preserved = self.api.run_script_match({
            "projectPath": str(project),
            "scriptPath": str(script),
            "outputMode": "project",
            "cleanMarkdownSymbols": False,
        })

        self.assertTrue(preserved["ok"])
        self.assertIn("**这样**", get_main_track(read_project(Path(preserved["projectPath"])))["segments"][0]["text"])

    def test_script_match_preview_returns_split_text(self) -> None:
        project = self.root / "clip.mosp"
        script = self.root / "preview.txt"
        project.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "甲乙"}]}), encoding="utf-8")
        script.write_text("**甲**\n==乙==", encoding="utf-8")

        result = self.api.preview_script_match({"projectPath": str(project), "scriptPath": str(script)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["preview"], "1. 甲\n2. 乙")
        self.assertEqual(result["matchRate"], 100)
        self.assertEqual(result["originalSegmentCount"], 1)
        self.assertEqual(result["matchedSegmentCount"], 2)

        preserved = self.api.preview_script_match({
            "projectPath": str(project),
            "scriptPath": str(script),
            "cleanMarkdownSymbols": False,
        })

        self.assertTrue(preserved["ok"])
        self.assertEqual(preserved["preview"], "1. **甲**\n2. ==乙==")

    def test_match_preview_distinguishes_invalid_subtitle_from_low_match(self) -> None:
        malformed = self.root / "malformed.srt"
        malformed.write_text(
            "1\n00:00:00,000 --> 00:00:01,000\n甲\n\n2\n00:00:00,900 --> 00:00:02,000\n乙\n",
            encoding="utf-8",
        )
        script = self.root / "valid.txt"
        script.write_text("甲乙", encoding="utf-8")

        result = self.api.preview_script_match({"srtPath": str(malformed), "scriptPath": str(script)})

        self.assertFalse(result["ok"])
        self.assertEqual(result["errorCode"], "subtitle_invalid")

        run_result = self.api.run_script_match({
            "srtPath": str(malformed),
            "scriptPath": str(script),
            "outputMode": "both",
        })
        self.assertFalse(run_result["ok"])
        self.assertEqual(run_result["code"], "subtitle_invalid")

    def test_script_match_bridge_returns_structured_low_match_error(self) -> None:
        project = self.root / "low-match.mosp"
        script = self.root / "low-match.txt"
        project.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "字幕甲乙丙"}]}), encoding="utf-8")
        script.write_text("文稿丁戊己", encoding="utf-8")

        result = self.api.run_script_match({
            "projectPath": str(project),
            "scriptPath": str(script),
            "outputMode": "both",
        })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "match_too_low")
        self.assertEqual(result["minimumMatchRate"], 55)

    def test_ocr_dedup_bridge_forwards_video_region_threshold_and_report(self) -> None:
        project = self.root / "clip.mosp"
        video = self.root / "clip.mp4"
        ffmpeg = self.root / "ffmpeg.exe"
        video.write_bytes(b"video")
        ffmpeg.write_bytes(b"ffmpeg")
        project.write_text(
            json.dumps({"media": str(video), "segments": [{"start": 0, "end": 1000, "text": "字幕"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        fake = SimpleNamespace(
            source_project_path=project,
            source_srt_path=None,
            project_path=self.root / "clip.ocr-dedup.mosp",
            srt_path=self.root / "clip.ocr-dedup.srt",
            report_path=self.root / "clip.ocr-dedup.csv",
            warnings=("done",),
            newly_disabled_count=1,
            existing_disabled_count=0,
            processed_count=1,
            skipped_count=0,
            failed_count=0,
        )

        runtime = SimpleNamespace(ready=True, path=str(self.root / "ocr-runtime"), detail="")
        with mock.patch("maw.gui_web.managed_ocr_runtime_status", return_value=runtime):
            with mock.patch("maw.gui_web._postprocess_ffmpeg", return_value=ffmpeg) as resolve_ffmpeg:
                with mock.patch("maw.gui_web.run_ocr_in_runtime", return_value={
                    "sourceProjectPath": str(project),
                    "sourceSrtPath": "",
                    "projectPath": str(fake.project_path),
                    "srtPath": str(fake.srt_path),
                    "reportPath": str(fake.report_path),
                    "warnings": list(fake.warnings),
                    "newlyDisabledCount": fake.newly_disabled_count,
                    "existingDisabledCount": fake.existing_disabled_count,
                    "processedCount": fake.processed_count,
                    "skippedCount": fake.skipped_count,
                    "failedCount": fake.failed_count,
                }) as process:
                    result = self.api.run_ocr_dedup({
                        "projectPath": str(project),
                        "outputMode": "both",
                        "modelId": "pp-ocrv6-small",
                        "videoPath": str(video),
                        "fallbackVideoPath": str(self.root / "current.mp4"),
                        "regionMode": "custom",
                        "regionX1": 5,
                        "regionY1": 60,
                        "regionX2": 95,
                        "regionY2": 100,
                        "threshold": 0,
                        "report": True,
                    })

        self.assertTrue(result["ok"])
        self.assertEqual(result["reportPath"], str(fake.report_path))
        resolve_ffmpeg.assert_called_once_with(self.env_path)
        request = process.call_args.args[0]
        self.assertEqual(request.video_path, video)
        self.assertEqual(request.fallback_video_path, self.root / "current.mp4")
        self.assertEqual(request.region.mode, "custom")
        self.assertEqual(request.region.y1, 0.6)
        self.assertEqual(request.threshold, 0.0)
        self.assertTrue(request.report)
        self.assertEqual(process.call_args.kwargs["model_id"], "pp-ocrv6-small")

    def test_resegment_bridge_uses_boundary_transport_and_forwards_max_chars(self) -> None:
        project = self.root / "resegment.mosp"
        project.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "介绍方法", "items": [{"start": 0, "end": 400, "text": "介绍"}, {"start": 400, "end": 1000, "text": "方法"}]}]}, ensure_ascii=False), encoding="utf-8")
        with mock.patch("maw.postprocess_resegment.complete_boundaries", return_value={"draft": '{"add":[],"remove":[]}'}) as complete:
            result = self.api.run_llm_postprocess({"projectPath": str(project), "outputMode": "both", "operation": "resegment", "providerId": "deepseek", "apiKey": "test-key", "baseUrl": "https://example.test/v1", "model": "test", "maxChars": "2"})
        self.assertTrue(result["ok"], result)
        self.assertEqual([s["text"] for s in get_main_track(json.loads(Path(result["projectPath"]).read_text(encoding="utf-8")))["segments"]], ["介绍", "方法"])
        self.assertIn("最多 2", complete.call_args.args[1])
        with mock.patch("maw.gui_web.process_llm_postprocess") as process:
            invalid = self.api.run_llm_postprocess({"operation": "resegment", "maxChars": "-1"})
        process.assert_not_called()
        self.assertEqual(invalid["field"], "postprocessResegmentMaxChars")

    def test_llm_bridge_uses_stored_key_without_echoing_it(self) -> None:
        project = self.root / "clip.mosp"
        project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "待校对"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        self.env_path.write_text("MAW_POSTPROCESS_DEEPSEEK_API_KEY=sk-stored-secret\n", encoding="utf-8")

        with mock.patch("maw.gui_web.complete_subtitle_groups", return_value={"groups": [{"id": "c0001", "text": "已校对"}]}) as complete:
            result = self.api.run_llm_postprocess({
                "projectPath": str(project),
                "outputMode": "json",
                "operation": "proofread",
                "providerId": "deepseek",
                "apiKey": "",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "reasoningMode": "high",
                "customPrompt": "",
            })

        settings = complete.call_args.args[0]
        self.assertEqual(settings.api_key, "sk-stored-secret")
        self.assertEqual(settings.reasoning_mode, "high")
        self.assertTrue(result["ok"])
        self.assertNotIn("stored-secret", str(result))

    def test_llm_bridge_forwards_stream_deltas_to_event_pump(self) -> None:
        project = self.root / "clip.mosp"
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "待处理"}]}, ensure_ascii=False),
            encoding="utf-8",
        )

        def complete(_settings, _prompt, _cues, *, on_delta, is_cancelled=None, on_response=None):
            on_delta("reset", "")
            on_delta("reasoning", "先检查")
            on_delta("content", '{"groups":[')
            on_delta("content", '{"id":"c0001","text":"完成"}]}')
            return {"groups": [{"id": "c0001", "text": "完成"}]}

        with mock.patch("maw.gui_web.complete_subtitle_groups", side_effect=complete):
            result = self.api.run_llm_postprocess({
                "projectPath": str(project),
                "mediaPath": str(media),
                "outputMode": "json",
                "operation": "proofread",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "reasoningMode": "medium",
                "customPrompt": "",
                "operationId": "llm-stream-test",
            })

        self.api.pump.flush()
        self.api.pump.shutdown()
        scripts = "\n".join(self.window.scripts)
        self.assertTrue(result["ok"])
        output_project = Path(str(result["projectPath"]))
        self.assertEqual((output_project.parent / json.loads(output_project.read_text(encoding="utf-8"))["media"]).resolve(), media.resolve())
        self.assertIn('"type": "postprocess_stream"', scripts)
        self.assertIn('"kind": "reset"', scripts)
        self.assertIn('"kind": "reasoning"', scripts)
        self.assertIn('"kind": "content"', scripts)
        self.assertIn('"operationId": "llm-stream-test"', scripts)

    def test_llm_bridge_cancel_closes_active_response_and_writes_no_artifact(self) -> None:
        project = self.root / "cancel-me.mosp"
        project.write_text(
            json.dumps({"segments": [{"start": 0, "end": 1000, "text": "待处理"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        response = mock.Mock()
        response_closed = threading.Event()
        response.close.side_effect = response_closed.set

        def complete(_settings, _prompt, _cues, *, on_delta, is_cancelled, on_response):
            on_response(response)
            cancelled = self.api.cancel_postprocess({"operationId": "llm-cancel-test"})
            self.assertEqual(cancelled, {"ok": True, "active": True, "cancelled": True})
            self.assertTrue(is_cancelled())
            self.assertTrue(response_closed.wait(1), "response close runs asynchronously")
            response.close.assert_called_once_with()
            on_response(None)
            return {"groups": [{"id": "c0001", "text": "不应写出"}]}

        with mock.patch("maw.gui_web.complete_subtitle_groups", side_effect=complete):
            result = self.api.run_llm_postprocess({
                "projectPath": str(project),
                "outputMode": "json",
                "operation": "proofread",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "customPrompt": "",
                "operationId": "llm-cancel-test",
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_cancelled")
        self.assertEqual(sorted(path.name for path in self.root.iterdir() if path.suffix != ".md"), [".env.example", "cancel-me.mosp"])

    def test_llm_cancel_after_first_artifact_write_begins_is_rejected(self) -> None:
        import maw.postprocess as postprocess_core

        project = self.root / "commit-llm.mosp"
        project.write_text(
            json.dumps({"segments": [{"id": "seg-1", "start": 0, "end": 1000, "text": "原文"}]}, ensure_ascii=False),
            encoding="utf-8",
        )
        original_write = postprocess_core._write

        def cancel_after_commit_starts(*args, **kwargs):
            cancelled = self.api.cancel_postprocess({"operationId": "llm-commit-test"})
            self.assertEqual(cancelled, {"ok": True, "active": True, "cancelled": False})
            return original_write(*args, **kwargs)

        with (
            mock.patch(
                "maw.gui_web.complete_subtitle_groups",
                return_value={"groups": [{"id": "c0001", "text": "改正"}]},
            ),
            mock.patch("maw.postprocess._write", side_effect=cancel_after_commit_starts),
        ):
            result = self.api.run_llm_postprocess({
                "projectPath": str(project),
                "outputMode": "json",
                "operation": "proofread",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "customPrompt": "",
                "operationId": "llm-commit-test",
            })

        self.assertTrue(result["ok"])
        output_project = Path(str(result["projectPath"]))
        self.assertTrue(output_project.is_file())
        self.assertNotEqual(output_project, project)

    def test_ai_postprocess_admission_precedes_settings_and_can_cancel_preparation(self) -> None:
        emit = self.api._emit
        for method_name, process_name in (
            ("run_ai_cleanup", "process_ai_cleanup"),
            ("run_llm_postprocess", "process_llm_postprocess"),
        ):
            with self.subTest(method=method_name):
                operation_id = f"admit-{method_name}"
                events: list[dict[str, object]] = []

                def record_event(event):
                    events.append(dict(event))
                    emit(event)

                def read_settings(*_args):
                    self.assertIn(operation_id, self.api._postprocess_operations)
                    self.assertEqual(events, [{
                        "type": "postprocess_status",
                        "key": "toolbox_status_starting",
                        "stage": "admitted",
                        "operationId": operation_id,
                    }])
                    self.assertEqual(
                        self.api.cancel_postprocess({"operationId": operation_id}),
                        {"ok": True, "active": True, "cancelled": True},
                    )
                    return {"apiKey": "sk-test", "baseUrl": "", "model": "", "reasoningMode": "off"}

                with (
                    mock.patch.object(self.api, "_emit", side_effect=record_event),
                    mock.patch("maw.gui_web._postprocess_values", side_effect=read_settings),
                    mock.patch(f"maw.gui_web.{process_name}") as process,
                ):
                    result = getattr(self.api, method_name)({
                        "operationId": operation_id,
                        "scriptPath": str(self.root / "unused.txt"),
                    })
                self.assertEqual(result["code"], "postprocess_cancelled")
                process.assert_not_called()
                self.assertEqual(self.api._postprocess_operations, {})

    def test_ai_postprocess_conflicting_operation_is_not_admitted(self) -> None:
        operation = self.api._begin_postprocess_operation({"operationId": "already-active"})
        self.assertIsNotNone(operation)
        try:
            with mock.patch.object(self.api, "_emit") as emit:
                for method_name in ("run_ai_cleanup", "run_llm_postprocess"):
                    result = getattr(self.api, method_name)({"operationId": "already-active"})
                    self.assertEqual(result["code"], "postprocess_operation_conflict")
                emit.assert_not_called()
        finally:
            self.api._finish_postprocess_operation(operation)

    def test_ai_postprocess_cancel_while_loading_settings_does_not_run(self) -> None:
        import maw.gui_web as gui_web

        load_values = gui_web._postprocess_values
        for method_name, process_name in (
            ("run_ai_cleanup", "process_ai_cleanup"),
            ("run_llm_postprocess", "process_llm_postprocess"),
        ):
            for read_error in (False, True):
                with self.subTest(method=method_name, read_error=read_error):
                    reading = threading.Event()
                    release = threading.Event()
                    results: list[object] = []
                    operation_id = f"prepare-{method_name}-{read_error}"

                    def delayed_values(*args):
                        reading.set()
                        if not release.wait(5):
                            raise AssertionError("test did not release settings read")
                        if read_error:
                            raise OSError("settings read failed after cancellation")
                        return load_values(*args)

                    def run() -> None:
                        try:
                            results.append(getattr(self.api, method_name)({
                                "operationId": operation_id,
                                "projectPath": str(self.root / "unused.mosp"),
                                "scriptPath": str(self.root / "unused.txt"),
                                "apiKey": "sk-test",
                            }))
                        except BaseException as error:
                            results.append(error)

                    with (
                        mock.patch("maw.gui_web._postprocess_values", side_effect=delayed_values),
                        mock.patch(f"maw.gui_web.{process_name}") as process,
                    ):
                        runner = threading.Thread(target=run, daemon=True)
                        runner.start()
                        try:
                            self.assertTrue(reading.wait(1), "operation should read settings")
                            self.assertEqual(
                                self.api.cancel_postprocess({"operationId": operation_id}),
                                {"ok": True, "active": True, "cancelled": True},
                            )
                            release.set()
                            runner.join(timeout=1)
                            self.assertFalse(runner.is_alive())
                            self.assertEqual(len(results), 1)
                            self.assertIsInstance(results[0], dict)
                            self.assertEqual(results[0]["code"], "postprocess_cancelled")  # type: ignore[index]
                            process.assert_not_called()
                            self.assertEqual(self.api._postprocess_operations, {})
                        finally:
                            release.set()
                            runner.join(timeout=2)

    def test_ai_postprocess_preparation_errors_release_operation(self) -> None:
        for method_name, payload, expected_code in (
            ("run_ai_cleanup", {}, "api_key_missing"),
            ("run_llm_postprocess", {"operation": "custom"}, "custom_prompt_required"),
        ):
            with self.subTest(method=method_name, stage="validation"):
                result = getattr(self.api, method_name)({"operationId": "prepare-error", **payload})
                self.assertEqual(result["code"], expected_code)
                self.assertEqual(self.api._postprocess_operations, {})
            with self.subTest(method=method_name, stage="settings"):
                with mock.patch("maw.gui_web._postprocess_values", side_effect=OSError("settings unavailable")):
                    with self.assertRaisesRegex(OSError, "settings unavailable"):
                        getattr(self.api, method_name)({
                            "operationId": "prepare-error",
                            "scriptPath": str(self.root / "unused.txt"),
                        })
                self.assertEqual(self.api._postprocess_operations, {})

    def test_llm_translation_and_repair_cancel_are_reported_as_cancelled(self) -> None:
        for operation, text in (("translate_zh", "hello"), ("translate_en", "你好")):
            project = self.root / f"cancel-{operation}.mosp"
            project.write_text(json.dumps({
                "segments": [{"id": "seg-1", "start": 0, "end": 1000, "text": text}],
            }, ensure_ascii=False), encoding="utf-8")
            for repair in (False, True):
                for cancel_via_api in (False, True):
                    with self.subTest(operation=operation, repair=repair, cancel_via_api=cancel_via_api):
                        requests = 0
                        operation_id = f"cancel-{operation}-{repair}-{cancel_via_api}"

                        def complete(*_args, **_kwargs):
                            nonlocal requests
                            requests += 1
                            if repair and requests == 1:
                                return {"groups": []}
                            if cancel_via_api:
                                self.assertEqual(
                                    self.api.cancel_postprocess({"operationId": operation_id}),
                                    {"ok": True, "active": True, "cancelled": True},
                                )
                            raise LlmClientError("操作已取消。", category="cancelled", operation="completion")

                        with (
                            mock.patch("maw.gui_web.complete_subtitle_groups", side_effect=complete),
                            mock.patch("maw.postprocess._write") as write,
                        ):
                            result = self.api.run_llm_postprocess({
                                "projectPath": str(project),
                                "outputMode": "json",
                                "operation": operation,
                                "apiKey": "sk-test",
                                "operationId": operation_id,
                            })
                        self.assertFalse(result["ok"])
                        self.assertEqual(result["code"], "postprocess_cancelled")
                        self.assertEqual(requests, 2 if repair else 1)
                        write.assert_not_called()
                        self.assertEqual(self.api._postprocess_operations, {})

    def test_llm_bridge_forwards_bilingual_merge_option(self) -> None:
        artifact = SimpleNamespace(
            source_project_path=None,
            source_srt_path=None,
            project_path=None,
            srt_path=None,
            translated_srt_path=None,
            warnings=(),
        )
        with mock.patch("maw.gui_web.process_llm_postprocess", return_value=artifact) as process:
            result = self.api.run_llm_postprocess({
                "operation": "translate_en",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "customPrompt": "",
                "mergeBilingual": True,
            })

        self.assertTrue(result["ok"])
        request = process.call_args.args[0]
        self.assertTrue(request.merge_bilingual)

    def test_llm_bridge_forwards_backfill_embed_option(self) -> None:
        artifact = SimpleNamespace(
            source_project_path=None,
            source_srt_path=None,
            project_path=None,
            srt_path=None,
            translated_srt_path=None,
            warnings=(),
        )
        with mock.patch("maw.gui_web.process_llm_postprocess", return_value=artifact) as process:
            result = self.api.run_llm_postprocess({
                "operation": "translate_zh",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "customPrompt": "",
                "embedTranslations": True,
            })

        self.assertTrue(result["ok"])
        request = process.call_args.args[0]
        self.assertTrue(request.embed_translations)
        self.assertFalse(request.merge_bilingual)

    def test_llm_bridge_forwards_target_language_prefilter_with_enabled_default(self) -> None:
        artifact = SimpleNamespace(source_project_path=None, source_srt_path=None,
                                   project_path=None, srt_path=None, translated_srt_path=None, warnings=())
        for option, expected in (({}, True), ({"skipTargetLanguage": True}, True), ({"skipTargetLanguage": False}, False)):
            with self.subTest(option=option), mock.patch("maw.gui_web.process_llm_postprocess", return_value=artifact) as process:
                result = self.api.run_llm_postprocess({
                    "operation": "translate_zh", "providerId": "deepseek", "apiKey": "sk-test",
                    "baseUrl": "https://api.deepseek.com", "model": "deepseek-chat", **option,
                })
                self.assertTrue(result["ok"])
                self.assertEqual(process.call_args.args[0].skip_target_language, expected)

    def test_llm_bridge_classifies_provider_http_error_without_exposing_secrets(self) -> None:
        provider_error = LlmClientError(
            "LLM provider returned HTTP 400: invalid request. This is a provider response, not a network outage.",
            category="provider_response",
            status_code=400,
            diagnostic="invalid request",
        )
        with mock.patch("maw.gui_web.process_llm_postprocess", side_effect=provider_error):
            result = self.api.run_llm_postprocess({
                "operation": "proofread",
                "providerId": "deepseek",
                "apiKey": "sk-test",
                "baseUrl": "https://api.deepseek.com",
                "model": "deepseek-chat",
                "customPrompt": "",
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_provider_response")
        self.assertEqual(result["httpStatus"], 400)
        self.assertEqual(result["diagnostic"], "invalid request")
        self.assertIn("not a network outage", str(result["detail"]))
        self.assertNotIn("sk-test", str(result))

    def test_llm_bridge_classifies_wrapped_provider_http_error(self) -> None:
        provider_error = PostprocessStepError(
            "第 1/1 批（c0001–c0001）处理失败：LLM provider returned HTTP 429: quota exhausted.",
            category="provider_response",
            status_code=429,
            diagnostic="quota exhausted",
            operation="completion",
        )
        with mock.patch("maw.gui_web.process_llm_postprocess", side_effect=provider_error):
            result = self.api.run_llm_postprocess({
                "operation": "proofread",
                "providerId": "custom",
                "apiKey": "sk-test",
                "baseUrl": "https://example.com/v1",
                "model": "custom-model",
                "customPrompt": "",
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "postprocess_provider_response")
        self.assertEqual(result["httpStatus"], 429)
        self.assertEqual(result["operation"], "completion")
        self.assertEqual(result["diagnostic"], "quota exhausted")

    def test_llm_network_bridge_redacts_endpoint_and_authorization(self) -> None:
        provider_error = LlmClientError(
            "LLM network request failed for https://api.example.test/v1/chat/completions?api_key=query-secret "
            "Authorization: Bearer bearer-secret token=token-secret",
            category="network",
            diagnostic="https://api.example.test/v1?api_key=query-secret Bearer bearer-secret token=token-secret",
        )
        with mock.patch("maw.gui_web.process_llm_postprocess", side_effect=provider_error):
            result = self.api.run_llm_postprocess({
                "operation": "proofread",
                "providerId": "custom",
                "apiKey": "api-key-secret",
                "baseUrl": "https://api.example.test/v1?api_key=query-secret",
                "model": "custom-model",
                "customPrompt": "",
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "toolbox_failed")
        for secret in (
            "api-key-secret",
            "https://api.example.test/v1/chat/completions?api_key=query-secret",
            "https://api.example.test/v1?api_key=query-secret",
            "query-secret",
            "bearer-secret",
            "token-secret",
        ):
            self.assertNotIn(secret, str(result))
        self.assertEqual(result["detail"], result["error"])

    def test_llm_custom_bridge_rejects_empty_prompt_before_provider_call(self) -> None:
        with mock.patch("maw.gui_web.complete_subtitle_groups") as complete:
            result = self.api.run_llm_postprocess({
                "operation": "custom",
                "providerId": "deepseek",
                "customPrompt": "  \n",
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "postprocessPrompt")
        self.assertEqual(result["code"], "custom_prompt_required")
        complete.assert_not_called()

    def test_ffconcat_bridge_uses_configured_ffmpeg_and_returns_new_media_only(self) -> None:
        media = self.root / "clip.mp4"
        concat = self.root / "clip.ffconcat"
        ffmpeg_name = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
        ffprobe_name = "ffprobe.exe" if os.name == "nt" else "ffprobe"
        ffmpeg = self.root / ffmpeg_name
        ffprobe = self.root / ffprobe_name
        _ = media.write_bytes(b"media")
        _ = ffmpeg.write_bytes(b"exe")
        _ = ffprobe.write_bytes(b"exe")
        _ = concat.write_text(f"ffconcat version 1.0\nfile '{media.as_posix()}'\n", encoding="utf-8")
        _ = self.env_path.write_text(f"FFMPEG_PATH={self.root}\n", encoding="utf-8")

        with mock.patch("maw.gui_web.process_ffconcat_rebuild") as rebuild:
            rebuild.return_value = mock.Mock(
                source_media_path=media.resolve(),
                media_path=(self.root / "clip.gap-removed.mp4").resolve(),
                ffconcat_path=concat.resolve(),
            )
            result = self.api.run_ffconcat_rebuild({"mediaPath": str(media), "ffconcatPath": str(concat)})

        self.assertTrue(result["ok"])
        self.assertEqual(rebuild.call_args.kwargs["ffmpeg_path"], ffmpeg.resolve())
        self.assertEqual(result["mediaPath"], str((self.root / "clip.gap-removed.mp4").resolve()))
        self.assertNotIn("projectPath", result)

    def test_ffconcat_bridge_falls_back_to_bundled_ffmpeg(self) -> None:
        media = self.root / "clip.mp4"
        concat = self.root / "clip.ffconcat"
        bundled = self.root / "bundled"
        ffmpeg = bundled / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        _ = bundled.mkdir()
        _ = media.write_bytes(b"media")
        _ = ffmpeg.write_bytes(b"exe")
        _ = concat.write_text(f"ffconcat version 1.0\nfile '{media.as_posix()}'\n", encoding="utf-8")

        with mock.patch(
            "maw.gui_web.resolve_ffmpeg_tools",
            return_value=FfmpegTools(ffmpeg=ffmpeg, ffprobe=None),
        ) as resolve_ffmpeg:
            with mock.patch("maw.gui_web.process_ffconcat_rebuild") as rebuild:
                rebuild.return_value = mock.Mock(
                    source_media_path=media.resolve(),
                    media_path=(self.root / "clip.gap-removed.mp4").resolve(),
                    ffconcat_path=concat.resolve(),
                )
                result = self.api.run_ffconcat_rebuild({"mediaPath": str(media), "ffconcatPath": str(concat)})

        self.assertTrue(result["ok"])
        self.assertEqual(rebuild.call_args.kwargs["ffmpeg_path"], ffmpeg)
        resolve_ffmpeg.assert_called_once()

    def test_burn_subtitle_bridge_uses_ffmpeg_and_returns_new_media(self) -> None:
        media = self.root / "clip.mp4"
        subtitle = self.root / "clip.srt"
        ffmpeg = self.root / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        _ = media.write_bytes(b"media")
        _ = subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
        _ = ffmpeg.write_bytes(b"exe")
        output = self.root / "clip.subtitled.mp4"

        library = {
            "styles": [{"id": "default", "name": "SRT 默认", "fontName": "Microsoft YaHei", "fontSize": 24}],
            "assignments": {"srtBurnStyleId": "default"},
        }
        with mock.patch("maw.gui_web.load_ass_style_library", return_value=library):
            with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=ffmpeg, ffprobe=None)):
                with mock.patch("maw.gui_web.process_burn_subtitles") as burn:
                    burn.return_value = SimpleNamespace(source_media_path=media.resolve(), subtitle_path=subtitle.resolve(), media_path=output.resolve(), video_encoder="auto")
                    result = self.api.run_burn_subtitles({"mediaPath": str(media), "subtitlePath": str(subtitle)})

        self.assertTrue(result["ok"])
        self.assertEqual(burn.call_args.kwargs["ffmpeg_path"], ffmpeg)
        self.assertIsNone(burn.call_args.kwargs["ffprobe_path"])
        self.assertEqual(burn.call_args.args[0].srt_style["fontName"], "Microsoft YaHei")
        self.assertEqual(burn.call_args.args[0].video_encoder, "auto")
        self.assertIsNone(burn.call_args.args[0].crf)
        self.assertIsNone(burn.call_args.args[0].preset)
        self.assertIsNone(burn.call_args.args[0].audio_bitrate)
        self.assertEqual(result["srtStyleName"], "SRT 默认")
        self.assertEqual(result["videoEncoder"], "auto")
        self.assertIsInstance(burn.call_args.kwargs["cancel_event"], threading.Event)
        self.assertEqual(result["mediaPath"], str(output.resolve()))

    def test_green_screen_burn_bridge_does_not_require_media_path(self) -> None:
        subtitle = self.root / "green.ass"
        subtitle.write_text("[Events]\nFormat: Layer, Start, End, Text\n", encoding="utf-8")
        ffmpeg = self.root / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        ffmpeg.write_bytes(b"exe")
        output = self.root / "green.green-screen.mp4"
        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=ffmpeg, ffprobe=None)):
            with mock.patch("maw.gui_web.process_burn_subtitles") as burn:
                burn.return_value = SimpleNamespace(source_media_path=None, subtitle_path=subtitle,
                                                    media_path=output, video_encoder="cpu")
                result = self.api.run_burn_subtitles(
                    {"subtitlePath": str(subtitle), "greenScreen": True, "greenScreenSize": "1080p"})
        self.assertTrue(result["ok"])
        self.assertIsNone(burn.call_args.args[0].media_path)
        self.assertTrue(burn.call_args.args[0].green_screen)
        self.assertEqual(burn.call_args.args[0].green_screen_size, "1080p")
        self.assertFalse(burn.call_args.args[0].green_screen_include_audio)
        self.assertEqual(result["sourceMediaPath"], "")
        self.assertEqual(result["mediaPath"], str(output))

    def test_green_screen_burn_bridge_passes_size_selection_through(self) -> None:
        subtitle = self.root / "green.srt"
        subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
        ffmpeg = self.root / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        ffmpeg.write_bytes(b"exe")
        output = self.root / "green.green-screen.mp4"
        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=ffmpeg, ffprobe=None)):
            with mock.patch("maw.gui_web.process_burn_subtitles") as burn:
                burn.return_value = SimpleNamespace(source_media_path=None, subtitle_path=subtitle,
                                                    media_path=output, video_encoder="cpu")
                result = self.api.run_burn_subtitles({"subtitlePath": str(subtitle), "greenScreen": True})
        self.assertTrue(result["ok"])
        # 未选择尺寸时桥接透传空串；默认档位（4K）由后端统一裁决。
        self.assertEqual(burn.call_args.args[0].green_screen_size, "")

    def test_green_screen_burn_bridge_forwards_selected_audio_media(self) -> None:
        subtitle = self.root / "green.srt"
        media = self.root / "voice.mp3"
        subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
        media.write_bytes(b"audio")
        ffmpeg = self.root / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        ffmpeg.write_bytes(b"exe")
        output = self.root / "green.green-screen.mp4"
        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=ffmpeg, ffprobe=None)):
            with mock.patch("maw.gui_web.process_burn_subtitles") as burn:
                burn.return_value = SimpleNamespace(source_media_path=media, subtitle_path=subtitle,
                                                    media_path=output, video_encoder="cpu")
                result = self.api.run_burn_subtitles({
                    "mediaPath": str(media), "subtitlePath": str(subtitle),
                    "greenScreen": True, "greenScreenIncludeAudio": True,
                })
        self.assertTrue(result["ok"])
        request = burn.call_args.args[0]
        self.assertEqual(request.media_path, media)
        self.assertTrue(request.green_screen_include_audio)

    def test_media_tool_progress_is_compact_and_latest_message_ready(self) -> None:
        self.assertEqual(
            _format_media_tool_progress({"frame": "42", "fps": "24.0", "out_time": "00:00:01.75", "speed": "1.2x"}),
            "frame=42 fps=24.0 time=00:00:01.75 speed=1.2x",
        )

    def test_media_tool_cancellation_terminates_a_process_registered_after_cancel(self) -> None:
        cancel_event = self.api._begin_media_tool()
        self.assertIsNotNone(cancel_event)
        assert cancel_event is not None
        cancel_event.set()
        process = mock.Mock()
        process.poll.return_value = None

        with mock.patch("maw.gui_web.terminate_process_tree") as terminate:
            self.api._set_media_tool_process(process)

        terminate.assert_called_once_with(process)
        self.api._finish_media_tool(cancel_event)

    def test_burn_subtitle_bridge_forwards_encoding_overrides(self) -> None:
        media = self.root / "clip.mp4"
        subtitle = self.root / "clip.srt"
        ffmpeg = self.root / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        _ = media.write_bytes(b"media")
        _ = subtitle.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
        _ = ffmpeg.write_bytes(b"exe")
        output = self.root / "clip.subtitled.mp4"

        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=ffmpeg, ffprobe=None)):
            with mock.patch("maw.gui_web.process_burn_subtitles") as burn:
                burn.return_value = SimpleNamespace(source_media_path=media.resolve(), subtitle_path=subtitle.resolve(), media_path=output.resolve())
                result = self.api.run_burn_subtitles({"mediaPath": str(media), "subtitlePath": str(subtitle), "crf": "23", "preset": "fast", "audioBitrate": "128k"})

        self.assertTrue(result["ok"])
        self.assertEqual(burn.call_args.args[0].crf, 23)
        self.assertEqual(burn.call_args.args[0].preset, "fast")
        self.assertEqual(burn.call_args.args[0].audio_bitrate, "128k")

    def test_save_and_get_burn_subtitle_settings_round_trip(self) -> None:
        # 系统环境变量优先于 .env；置空相关键，保证断言的是本次写入的值。
        with mock.patch.dict(
            os.environ,
            {"MAW_GUI_BURN_CRF": "", "MAW_GUI_BURN_PRESET": "", "MAW_GUI_BURN_AUDIO_BITRATE": ""},
            clear=False,
        ):
            result = self.api.save_burn_subtitle_settings({"crf": "20", "preset": "slow", "audioBitrate": "160k"})
            self.assertTrue(result["ok"])
            stored = self.api.get_burn_subtitle_settings({})
            self.assertEqual(stored, {"ok": True, "crf": "20", "preset": "slow", "audioBitrate": "160k"})

            invalid = self.api.save_burn_subtitle_settings({"crf": "99", "preset": "slow", "audioBitrate": "160k"})
            self.assertFalse(invalid["ok"])
            self.assertEqual(invalid["code"], "burn_settings_invalid")
            self.assertEqual(invalid["field"], "toolboxBurnCrf")
            invalid_preset = self.api.save_burn_subtitle_settings({"crf": "20", "preset": "nope", "audioBitrate": "160k"})
            self.assertFalse(invalid_preset["ok"])
            invalid_bitrate = self.api.save_burn_subtitle_settings({"crf": "20", "preset": "slow", "audioBitrate": "500k"})
            self.assertFalse(invalid_bitrate["ok"])

    def test_launcher_exposes_shared_ass_style_library(self) -> None:
        library = {
            "schema": "moy.asr.ass_styles.v1",
            "styles": [{"id": "default", "name": "SRT 默认"}],
            "assProfiles": [{"id": "ass", "name": "ASS"}],
            "assignments": {"srtBurnStyleId": "default", "assExportProfileId": "ass"},
        }
        with mock.patch("maw.gui_web.load_ass_style_library", return_value=library):
            result = self.api.get_ass_style_library()

        self.assertTrue(result["ok"])
        self.assertEqual(result["assignments"]["srtBurnStyleId"], "default")
        self.assertEqual(result["styles"][0]["name"], "SRT 默认")

    def test_probe_audio_tracks_bridge_returns_normalized_track_payload(self) -> None:
        media = self.root / "clip.mkv"
        ffprobe = self.root / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
        _ = media.write_bytes(b"media")
        _ = ffprobe.write_bytes(b"exe")
        track = SimpleNamespace(audio_index=0, stream_index=3, codec_name="aac", channels=2, sample_rate=48000, language="zh", title="中文", default=True)

        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=None, ffprobe=ffprobe)):
            with mock.patch("maw.gui_web.inspect_audio_tracks", return_value=(track,)) as inspect:
                result = self.api.probe_audio_tracks({"mediaPath": str(media)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["tracks"], [{"audioIndex": 0, "streamIndex": 3, "codec": "aac", "channels": 2, "sampleRate": 48000, "language": "zh", "title": "中文", "default": True}])
        self.assertEqual(inspect.call_args.kwargs["ffprobe_path"], ffprobe)

    def test_get_audio_tracks_bridge_returns_normalized_track_payload(self) -> None:
        media = self.root / "clip.mp4"
        ffprobe = self.root / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
        _ = media.write_bytes(b"media")
        _ = ffprobe.write_bytes(b"exe")
        track = SimpleNamespace(audio_index=0, stream_index=1, codec_name="aac", channels=2, sample_rate=48000, language="zho", title="Mix", default=True)

        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=None, ffprobe=ffprobe)):
            with mock.patch("maw.gui_web.inspect_audio_tracks", return_value=(track,)) as inspect:
                result = self.api.get_audio_tracks({"mediaPath": str(media)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["mediaPath"], str(media.resolve()))
        self.assertEqual(result["tracks"], [{"audioIndex": 0, "streamIndex": 1, "codec": "aac", "channels": 2, "sampleRate": 48000, "language": "zho", "title": "Mix", "default": True}])
        inspect.assert_called_once_with(media.resolve(), ffprobe_path=ffprobe)

    def test_get_audio_tracks_bridge_reports_probe_failure(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")

        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=None, ffprobe=Path("ffprobe"))):
            with mock.patch("maw.gui_web.inspect_audio_tracks", side_effect=RuntimeError("probe failed")):
                result = self.api.get_audio_tracks({"mediaPath": str(media)})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "mediaPath")
        self.assertEqual(result["code"], "audio_tracks_unavailable")

    def test_get_audio_tracks_successful_empty_probe_remains_distinct(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffprobe=Path("ffprobe"))), \
                mock.patch("maw.gui_web.inspect_audio_tracks", return_value=()) as probe:
            result = self.api.get_audio_tracks({"mediaPath": str(media)})
        self.assertTrue(result["ok"])
        self.assertEqual(result["tracks"], [])
        probe.assert_called_once()

    def test_extract_audio_bridge_uses_selected_track_and_returns_m4a(self) -> None:
        media = self.root / "clip.mp4"
        ffmpeg = self.root / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        ffprobe = self.root / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
        _ = media.write_bytes(b"media")
        _ = ffmpeg.write_bytes(b"exe")
        _ = ffprobe.write_bytes(b"exe")
        output = self.root / "clip.audio.m4a"
        track = SimpleNamespace(audio_index=1, stream_index=3, codec_name="aac", channels=2, sample_rate=48000, language="en", title="English", default=False)

        with mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffmpeg=ffmpeg, ffprobe=ffprobe)):
            with mock.patch("maw.gui_web.process_extract_audio") as extract:
                extract.return_value = SimpleNamespace(source_media_path=media.resolve(), media_path=output.resolve(), audio_track=track)
                result = self.api.run_extract_audio({"mediaPath": str(media), "audioIndex": 1})

        self.assertTrue(result["ok"])
        self.assertEqual(extract.call_args.args[0].audio_index, 1)
        self.assertEqual(extract.call_args.kwargs["ffmpeg_path"], ffmpeg)
        self.assertEqual(extract.call_args.kwargs["ffprobe_path"], ffprobe)
        self.assertEqual(result["audioTrack"]["streamIndex"], 3)

    def test_get_config_exposes_last_language_empty_vs_absent(self) -> None:
        self.env_path.write_text("MAW_GUI_LAST_MODEL=stt-async-v5\nMAW_GUI_LAST_LANGUAGE=\n", encoding="utf-8")

        # pick_optional 按“键是否存在”读取：宿主同名键（即使是空串）会盖过 .env，
        # 必须移除宿主键，让 .env 的 stt-async-v5/空值生效（mock.patch.dict 的
        # delete 参数在部分 Python 版本不可用，这里在补丁块内直接 pop）。
        with mock.patch.dict(os.environ, {}, clear=False):
            for key in ("MAW_GUI_LAST_MODEL", "MAW_GUI_LAST_LANGUAGE"):
                os.environ.pop(key, None)
            remembered = self.api.get_config()
            self.env_path.write_text("DASHSCOPE_DEFAULT_LANGUAGE=zh\n", encoding="utf-8")
            absent = self.api.get_config()

        self.assertEqual(remembered["lastModel"], "stt-async-v5")
        self.assertEqual(remembered["lastLanguage"], "")
        self.assertIsNone(absent["lastLanguage"])
        self.assertEqual(absent["language"], "zh")

    def test_start_server_builds_command_and_returns_localhost_url(self) -> None:
        """Given a project json, When server starts, Then it returns the localhost URL for the launcher link."""
        project = self.root / "project.json"
        media = self.root / "clip.mp4"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        media.write_bytes(b"media")

        class FakeProcess:
            returncode = None

            def poll(self) -> int | None:
                return None

            def terminate(self) -> None:
                self.returncode = -15

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode or 0

        with mock.patch("maw.gui_web.subprocess.Popen", return_value=FakeProcess()) as popen:
            with mock.patch("maw.gui_web._wait_for_server", side_effect=[False, True]) as wait_for_server, \
                    mock.patch("maw.gui_web._server_startup_status", return_value="loading"):
                result = self.api.start_server({
                    "jsonPath": str(project),
                    "mediaPath": str(media),
                    "port": "9876",
                    "guiLang": "en",
                    "rememberMedia": True,
                })

        command = popen.call_args.args[0]
        self.assertIn("serve.py", command[1])
        self.assertEqual(command[2], str(project))
        self.assertEqual(command[command.index("-m") + 1], str(media))
        self.assertIn("--remember-media", command)
        self.assertEqual(command[command.index("--port") + 1], "9876")
        self.assertEqual(result["url"], "http://127.0.0.1:9876/?lang=en")
        self.assertEqual(
            wait_for_server.call_args_list,
            [
                mock.call(
                    "http://127.0.0.1:9876/",
                    timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
                    probe_path=EDITOR_HEALTH_PROBE_PATH,
                    probe_timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
                    retry=False,
                ),
                mock.call(
                    "http://127.0.0.1:9876/",
                    timeout=SERVER_START_TIMEOUT,
                    probe_path=EDITOR_HEALTH_PROBE_PATH,
                    probe_timeout=EDITOR_HEALTH_PROBE_TIMEOUT,
                ),
            ],
        )
        self.assertNotIn("serverAlreadyRunning", result)

    def test_start_alignment_server_builds_standalone_command_and_returns_localhost_url(self) -> None:
        project = self.root / "project.mosp"
        script = self.root / "script.txt"
        media = self.root / "clip.wav"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        script.write_text("第一句\n第二句\n", encoding="utf-8")
        media.write_bytes(b"media")

        class FakeProcess:
            returncode = None

            def poll(self) -> int | None:
                return None

            def terminate(self) -> None:
                self.returncode = -15

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode or 0

        with mock.patch("maw.gui_web.subprocess.Popen", return_value=FakeProcess()) as popen:
            with mock.patch("maw.gui_web._free_local_port", return_value=9877):
                with mock.patch("maw.gui_web._wait_for_server", return_value=True) as wait_for_server:
                    result = self.api.start_alignment_server({
                        "projectPath": str(project),
                        "scriptPath": str(script),
                        "mediaPath": str(media),
                        "gapRemove": {
                            "minimum_ms": 400,
                            "threshold_db": -28,
                            "hysteresis_db": 2,
                            "lead_in_ms": 120,
                            "lead_out_ms": 80,
                        },
                        "guiLang": "en",
                    })

        command = popen.call_args.args[0]
        self.assertIn("server-align", command[1])
        self.assertIn("serve.py", command[1])
        self.assertEqual(command[2:4], [str(project.resolve()), str(script.resolve())])
        self.assertEqual(command[command.index("--media") + 1], str(media.resolve()))
        self.assertEqual(command[command.index("--gap-minimum-ms") + 1], "400")
        self.assertEqual(command[command.index("--gap-threshold-db") + 1], "-28.0")
        self.assertEqual(command[command.index("--gap-hysteresis-db") + 1], "2.0")
        self.assertEqual(command[command.index("--gap-lead-in-ms") + 1], "120")
        self.assertEqual(command[command.index("--gap-lead-out-ms") + 1], "80")
        self.assertEqual(command[command.index("--port") + 1], "9877")
        self.assertEqual(command[-1], "--no-open")
        self.assertEqual(result["url"], "http://127.0.0.1:9877/?lang=en")
        self.assertEqual(result["gapRemove"]["minimum_ms"], 400)
        self.assertEqual(result["gapRemove"]["threshold_db"], -28)
        self.assertEqual(result["gapRemove"]["lead_in_ms"], 120)
        self.assertEqual(wait_for_server.call_args, mock.call("http://127.0.0.1:9877/", timeout=SERVER_START_TIMEOUT))
        self.assertTrue(self.api.stop_alignment_server()["stopped"])

    def test_packaged_alignment_child_resets_pyinstaller_environment(self) -> None:
        project = self.root / "project.mosp"
        script = self.root / "script.txt"
        executable = self.root / "MAW"
        project.write_text('{"segments": []}\n', encoding="utf-8")
        script.write_text("第一句\n", encoding="utf-8")
        executable.write_bytes(b"app")

        class FakeProcess:
            def poll(self) -> int | None:
                return None

        with mock.patch.object(sys, "frozen", True, create=True):
            with mock.patch.object(sys, "executable", str(executable)):
                with mock.patch("maw.gui_web.subprocess.Popen", return_value=FakeProcess()) as popen:
                    with mock.patch("maw.gui_web._free_local_port", return_value=9877):
                        with mock.patch("maw.gui_web._wait_for_server", return_value=True):
                            result = self.api.start_alignment_server({
                                "projectPath": str(project),
                                "scriptPath": str(script),
                            })

        self.assertTrue(result["ok"])
        self.assertEqual(popen.call_args.args[0][:2], [str(executable), "--serve-alignment"])
        self.assertEqual(
            popen.call_args.kwargs["env"]["PYINSTALLER_RESET_ENVIRONMENT"],
            "1",
        )

    def test_alignment_timeout_returns_child_startup_log(self) -> None:
        project = self.root / "project.mosp"
        script = self.root / "script.txt"
        project.write_text('{"segments": []}\n', encoding="utf-8")
        script.write_text("第一句\n", encoding="utf-8")

        class FakeProcess:
            returncode = None

            def poll(self) -> int | None:
                return self.returncode

            def terminate(self) -> None:
                self.returncode = -15

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode or 0

        def spawn(*_args, **kwargs):
            kwargs["stdout"].write(b"alignment child stalled\n")
            kwargs["stdout"].flush()
            return FakeProcess()

        with mock.patch("maw.gui_web.subprocess.Popen", side_effect=spawn):
            with mock.patch("maw.gui_web._free_local_port", return_value=9877):
                with mock.patch("maw.gui_web._wait_for_server", return_value=False):
                    result = self.api.start_alignment_server({
                        "projectPath": str(project),
                        "scriptPath": str(script),
                    })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "alignment_server_no_response")
        self.assertIn("启动超时", result["detail"])
        self.assertIn("alignment child stalled", result["detail"])

    def test_start_alignment_server_validates_project_script_and_media_inputs(self) -> None:
        script = self.root / "script.txt"
        project = self.root / "project.json"
        bad_script = self.root / "script.srt"
        script.write_text("第一句\n", encoding="utf-8")
        bad_script.write_text("1\n00:00:00,000 --> 00:00:01,000\n第一句\n", encoding="utf-8")
        project.write_text('{"segments": []}\n', encoding="utf-8")

        missing_project = self.api.start_alignment_server({"projectPath": str(self.root / "missing.mosp"), "scriptPath": str(script)})
        self.assertFalse(missing_project["ok"])
        self.assertEqual(missing_project["code"], "alignment_project_invalid")
        self.assertEqual(missing_project["field"], "toolboxAlignmentProjectPath")

        invalid_script = self.api.start_alignment_server({"projectPath": str(project), "scriptPath": str(bad_script)})
        self.assertFalse(invalid_script["ok"])
        self.assertEqual(invalid_script["code"], "alignment_script_missing")
        self.assertEqual(invalid_script["field"], "toolboxAlignmentScriptPath")

        invalid_media = self.api.start_alignment_server({
            "projectPath": str(project),
            "scriptPath": str(script),
            "mediaPath": str(self.root / "missing.mp4"),
        })
        self.assertFalse(invalid_media["ok"])
        self.assertEqual(invalid_media["code"], "alignment_media_invalid")
        self.assertEqual(invalid_media["field"], "toolboxUtilityMediaPath")

    def test_start_alignment_server_reuses_owned_server_for_same_inputs(self) -> None:
        project = self.root / "project.mosp"
        script = self.root / "script.md"
        project.write_text('{"segments": []}\n', encoding="utf-8")
        script.write_text("第一句\n", encoding="utf-8")

        class RunningProcess:
            def poll(self) -> int | None:
                return None

        process = RunningProcess()
        self.api.alignment_process = process
        self.api.alignment_server_port = 9878
        self.api.alignment_project_path = project.resolve()
        self.api.alignment_script_path = script.resolve()
        self.api.alignment_media_path = None
        self.api.alignment_gap_remove = {
            "minimum_ms": 400,
            "threshold_db": -28,
            "hysteresis_db": 2,
            "lead_in_ms": 120,
            "lead_out_ms": 80,
        }

        with mock.patch("maw.gui_web._wait_for_server", return_value=True) as wait_for_server:
            with mock.patch("maw.gui_web.subprocess.Popen") as popen:
                result = self.api.start_alignment_server({
                    "projectPath": str(project),
                    "scriptPath": str(script),
                    "gapRemove": {
                        "minimum_ms": 400,
                        "threshold_db": -28,
                        "hysteresis_db": 2,
                        "lead_in_ms": 120,
                        "lead_out_ms": 80,
                    },
                    "guiLang": "zh",
                })

        self.assertTrue(result["ok"])
        self.assertTrue(result["serverAlreadyRunning"])
        self.assertEqual(result["url"], "http://127.0.0.1:9878/?lang=zh")
        wait_for_server.assert_called_once_with("http://127.0.0.1:9878/", timeout=0.25)
        popen.assert_not_called()
        self.api.alignment_process = None
        self.api.alignment_server_port = None
        self.api.alignment_project_path = None
        self.api.alignment_script_path = None
        self.api.alignment_gap_remove = None

    def test_open_url_uses_external_opener(self) -> None:
        with mock.patch("maw.gui_web._open_external") as open_external:
            result = self.api.open_url({"url": "https://example.com/docs"})

        self.assertEqual(result, {"ok": True})
        open_external.assert_called_once_with("https://example.com/docs")

    def test_open_external_restores_original_library_path_for_frozen_linux(self) -> None:
        parent_env = {
            "LD_LIBRARY_PATH": "/app/_internal",
            "LD_LIBRARY_PATH_ORIG": "/run/current-system/sw/lib",
            "MAW_TEST": "preserved",
        }
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", True, create=True):
                with mock.patch.dict(os.environ, parent_env, clear=True):
                    with mock.patch("maw.gui_web.subprocess.Popen") as popen:
                        _open_external("https://example.com/docs")
                    self.assertEqual(dict(os.environ), parent_env)

        popen.assert_called_once()
        self.assertEqual(popen.call_args.args[0], ["xdg-open", "https://example.com/docs"])
        child_env = popen.call_args.kwargs["env"]
        self.assertEqual(child_env["LD_LIBRARY_PATH"], "/run/current-system/sw/lib")
        self.assertEqual(child_env["LD_LIBRARY_PATH_ORIG"], "/run/current-system/sw/lib")
        self.assertEqual(child_env["MAW_TEST"], "preserved")

    def test_open_external_removes_library_path_without_original_for_frozen_linux(self) -> None:
        parent_env = {"LD_LIBRARY_PATH": "/app/_internal", "MAW_TEST": "preserved"}
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", True, create=True):
                with mock.patch.dict(os.environ, parent_env, clear=True):
                    with mock.patch("maw.gui_web.subprocess.Popen") as popen:
                        _open_external("file:///tmp/example.html")
                    self.assertEqual(dict(os.environ), parent_env)

        child_env = popen.call_args.kwargs["env"]
        self.assertNotIn("LD_LIBRARY_PATH", child_env)
        self.assertEqual(child_env["MAW_TEST"], "preserved")

    def test_open_external_uses_webbrowser_when_not_frozen(self) -> None:
        with mock.patch.object(sys, "platform", "linux"):
            with mock.patch.object(sys, "frozen", False, create=True):
                with mock.patch("maw.gui_web.subprocess.Popen") as popen:
                    with mock.patch("maw.gui_web.webbrowser.open") as open_browser:
                        _open_external("https://example.com/docs")

        open_browser.assert_called_once_with("https://example.com/docs")
        popen.assert_not_called()

    @unittest.skipIf(os.name == "nt", "Non-Windows paths use the external opener")
    def test_open_existing_path_uses_external_opener_for_file_and_folder(self) -> None:
        artifact = self.root / "clip.edit.html"
        directory = self.root / "output"
        artifact.write_text("<!doctype html>\n", encoding="utf-8")
        directory.mkdir()

        with mock.patch("maw.gui_web._open_external") as open_external:
            file_result = _open_existing_path(artifact)
            folder_result = _open_existing_path(directory)

        self.assertEqual(file_result, {"ok": True})
        self.assertEqual(folder_result, {"ok": True})
        self.assertEqual(
            open_external.call_args_list,
            [
                mock.call(artifact.resolve().as_uri()),
                mock.call(directory.resolve().as_uri()),
            ],
        )

    def test_open_file_opens_existing_chain_artifact(self) -> None:
        artifact = self.root / "clip.llm.mosp"
        artifact.write_text("{}\n", encoding="utf-8")

        with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as open_path:
            result = self.api.open_file({"path": str(artifact)})

        self.assertTrue(result["ok"])
        open_path.assert_called_once_with(artifact)

    def test_open_file_rejects_missing_chain_artifact(self) -> None:
        with mock.patch("maw.gui_web._open_existing_path") as open_path:
            result = self.api.open_file({"path": str(self.root / "missing.mosp")})

        self.assertFalse(result["ok"])
        self.assertIn("File does not exist", result["error"])
        open_path.assert_not_called()

    def test_open_containing_folder_opens_resolved_parent_for_existing_file(self) -> None:
        artifact = self.root / "nested" / "clip.mosp"
        artifact.parent.mkdir()
        artifact.write_text("{}\n", encoding="utf-8")

        with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as open_path:
            result = self.api.open_containing_folder({"path": str(artifact)})

        self.assertEqual(result, {"ok": True})
        open_path.assert_called_once_with(artifact.parent.resolve())

    def test_open_containing_folder_rejects_missing_file(self) -> None:
        with mock.patch("maw.gui_web._open_existing_path") as open_path:
            result = self.api.open_containing_folder({"path": str(self.root / "missing.mosp")})

        self.assertFalse(result["ok"])
        self.assertIn("File does not exist", result["error"])
        open_path.assert_not_called()

    def test_open_containing_folder_rejects_directory_input(self) -> None:
        directory = self.root / "artifacts"
        directory.mkdir()

        with mock.patch("maw.gui_web._open_existing_path") as open_path:
            result = self.api.open_containing_folder({"path": str(directory)})

        self.assertFalse(result["ok"])
        self.assertIn("File does not exist", result["error"])
        open_path.assert_not_called()

    def test_start_server_reports_failure_when_port_never_responds(self) -> None:
        """Given child starts but port stays closed, When starting server, Then browser is not opened."""
        project = self.root / "project.json"
        media = self.root / "clip.mp4"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        media.write_bytes(b"media")

        class FakeProcess:
            returncode = None

            def poll(self) -> int | None:
                return None

            def terminate(self) -> None:
                self.returncode = -15

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode or 0

        log_directory = self.root / "logs"
        api = LauncherApi(
            paths=self.paths,
            window_getter=lambda: self.window,
            log_sink=LocalLogSink(directory=log_directory),
        )

        def spawn(*_args, **kwargs):
            kwargs["stdout"].write(b"child stalled before binding port\n")
            kwargs["stdout"].flush()
            return FakeProcess()

        with mock.patch("maw.gui_web.subprocess.Popen", side_effect=spawn):
            with mock.patch("maw.gui_web._wait_for_server", return_value=False):
                with mock.patch("maw.gui_web.webbrowser.open") as open_browser:
                    result = api.start_server({"jsonPath": str(project), "mediaPath": str(media), "port": "9876"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "port")
        self.assertEqual(result["code"], "server_no_response")
        self.assertEqual(result["detail"], "http://127.0.0.1:9876/")
        self.assertEqual(result["diagnostics"]["startupLogTail"], "child stalled before binding port")
        persisted_log = next(log_directory.glob("maw-*.log")).read_text(encoding="utf-8")
        self.assertIn("server_no_response", persisted_log)
        self.assertIn("child stalled before binding port", persisted_log)
        open_browser.assert_not_called()

    def test_start_server_includes_bounded_diagnostics_when_process_stays_alive(self) -> None:
        project = self.root / "project.json"
        media = self.root / "clip.mp4"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        media.write_bytes(b"media")

        class RunningProcess:
            pid = 4321
            returncode = None

            def poll(self) -> int | None:
                return None

            def terminate(self) -> None:
                self.returncode = -15

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode or 0

        def spawn(*_args, **kwargs):
            kwargs["stdout"].write((
                "MAWE 已启动\n"
                "[project] 等待工程加载\n"
                "Authorization: Bearer secret-token\n"
            ).encode("utf-8"))
            kwargs["stdout"].flush()
            return RunningProcess()

        with mock.patch("maw.gui_web.subprocess.Popen", side_effect=spawn):
            with mock.patch("maw.gui_web._wait_for_server", return_value=False):
                with mock.patch("maw.gui_web._probe_server", return_value=(False, "Connection refused")):
                    with mock.patch("maw.gui_web.terminate_process_tree"):
                        with mock.patch("maw.gui_web.release_process_tree"):
                            result = self.api.start_server({"jsonPath": str(project), "mediaPath": str(media), "port": "9876"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "server_no_response")
        self.assertEqual(result["detail"], "http://127.0.0.1:9876/")
        self.assertEqual(
            result["diagnostics"],
            {
                "processState": "running",
                "pid": 4321,
                "lastProbe": "Connection refused",
                "startupLogTail": "MAWE 已启动\n[project] 等待工程加载\nAuthorization: Bearer [REDACTED]",
            },
        )

    def test_packaged_server_child_resets_pyinstaller_environment(self) -> None:
        project = self.root / "project.json"
        media = self.root / "clip.mp4"
        executable = self.root / "MAW"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        media.write_bytes(b"media")
        executable.write_bytes(b"app")

        class FakeProcess:
            def poll(self) -> int | None:
                return None

        with mock.patch.object(sys, "frozen", True, create=True):
            with mock.patch.object(sys, "executable", str(executable)):
                with mock.patch("maw.gui_web.subprocess.Popen", return_value=FakeProcess()) as popen:
                    with mock.patch("maw.gui_web._wait_for_server", side_effect=[False, True]), \
                            mock.patch("maw.gui_web._server_startup_status", return_value="ready"):
                        result = self.api.start_server({
                            "jsonPath": str(project),
                            "mediaPath": str(media),
                            "port": "9876",
                        })

        self.assertTrue(result["ok"])
        self.assertEqual(popen.call_args.args[0][:2], [str(executable), "--serve"])
        self.assertEqual(
            popen.call_args.kwargs["env"]["PYINSTALLER_RESET_ENVIRONMENT"],
            "1",
        )

    def test_start_server_exposes_child_startup_log_when_process_exits(self) -> None:
        project = self.root / "project.json"
        media = self.root / "clip.mp4"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        media.write_bytes(b"media")

        class FailedProcess:
            def poll(self) -> int:
                return 2

        def spawn(*_args, **kwargs):
            kwargs["stdout"].write(b"Traceback: FLV conversion failed\nTOKEN=server-secret\nffmpeg is unavailable\n")
            kwargs["stdout"].flush()
            return FailedProcess()

        with mock.patch("maw.gui_web.subprocess.Popen", side_effect=spawn):
            with mock.patch("maw.gui_web._wait_for_server", return_value=False):
                result = self.api.start_server({"jsonPath": str(project), "mediaPath": str(media), "port": "9876"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "server_start_failed")
        self.assertIn("进程退出码 2", result["detail"])
        self.assertIn("FLV conversion failed", result["detail"])
        self.assertNotIn("server-secret", result["detail"])

    def test_start_server_reports_code_when_project_json_is_missing(self) -> None:
        """Given missing project JSON, When starting server, Then json_not_found code is returned."""
        # 预探测必须隔离本机环境：开发者机器上该端口可能有无关进程应答，
        # 会被误判为「服务器已在运行」而跳过 JSON 校验。
        with mock.patch("maw.gui_web._wait_for_server", return_value=False):
            result = self.api.start_server({"jsonPath": str(self.root / "missing.json"), "mediaPath": "", "port": "8765"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "jsonPath")
        self.assertEqual(result["code"], "json_not_found")

    def test_start_server_returns_url_after_wait_helper_passes(self) -> None:
        """Given wait helper passes, When starting server, Then it returns the URL after waiting."""
        project = self.root / "project.json"
        media = self.root / "clip.mp4"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        media.write_bytes(b"media")
        calls: list[str] = []

        class FakeProcess:
            returncode = None

            def poll(self) -> int | None:
                return None

            def terminate(self) -> None:
                self.returncode = -15

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode or 0

        def wait(_url: str, *, timeout: float, probe_path: str = "/", probe_timeout: float = 0.25,
                 retry: bool = True) -> bool:
            calls.append("wait")
            return len(calls) > 1

        with mock.patch("maw.gui_web.subprocess.Popen", return_value=FakeProcess()):
            with mock.patch("maw.gui_web._wait_for_server", side_effect=wait), \
                    mock.patch("maw.gui_web._server_startup_status", return_value="ready"):
                result = self.api.start_server({"jsonPath": str(project), "mediaPath": str(media), "port": "9876"})

        self.assertTrue(result["ok"])
        self.assertEqual(calls, ["wait", "wait"])

    def test_server_probe_treats_http_client_errors_as_reachable(self) -> None:
        from maw.gui_web import _probe_server

        error = HTTPError("http://127.0.0.1:9876/", 404, "Not found", {}, None)
        with mock.patch("maw.gui_web.urlopen", side_effect=error):
            ready, detail = _probe_server("http://127.0.0.1:9876/")

        self.assertTrue(ready)
        self.assertEqual(detail, "HTTP 404")

    def test_start_server_requires_a_project_before_probing_or_spawning(self) -> None:
        with mock.patch("maw.gui_web._wait_for_server") as probe, \
                mock.patch("maw.gui_web.popen_process_tree") as spawn:
            result = self.api.start_server({"jsonPath": "  ", "port": "9876"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "jsonPath")
        self.assertEqual(result["code"], "server_project_required")
        probe.assert_not_called()
        spawn.assert_not_called()

    def test_start_server_allows_explicit_blank_entry_without_project_probe(self) -> None:
        process = mock.Mock()
        process.poll.return_value = None
        with mock.patch("maw.gui_web._wait_for_server", side_effect=[False, True]), \
                mock.patch("maw.gui_web._is_editor_listener", return_value=True), \
                mock.patch("maw.gui_web.build_serve_command", return_value=["MAW.exe", "--server-editor"]) as build, \
                mock.patch("maw.gui_web.popen_process_tree", return_value=process), \
                mock.patch.object(self.api, "_stop_owned_server", return_value=False), \
                mock.patch.object(self.api, "check_server_media") as media:
            result = self.api.start_server({"jsonPath": "", "port": "9876", "allowBlank": True})
        self.assertTrue(result["ok"], result)
        build.assert_called_once_with(None, None, 9876)
        media.assert_not_called()

    def test_start_server_explicit_blank_entry_reuses_existing_editor(self) -> None:
        with mock.patch("maw.gui_web._wait_for_server", return_value=True), \
                mock.patch("maw.gui_web._is_editor_listener", return_value=True), \
                mock.patch("maw.gui_web.popen_process_tree") as spawn:
            result = self.api.start_server({"jsonPath": "", "port": "9876", "allowBlank": True})
        self.assertTrue(result["ok"], result)
        self.assertTrue(result["serverAlreadyRunning"])
        spawn.assert_not_called()

    def test_blank_editor_only_replaces_an_owned_project_after_confirmation(self) -> None:
        payload = {"jsonPath": "", "port": "9876", "allowBlank": True, "blank": True}
        process = mock.Mock()
        process.poll.return_value = None
        with (
            mock.patch("maw.gui_web._wait_for_server", return_value=True),
            mock.patch("maw.gui_web._is_editor_listener", return_value=True),
            mock.patch("maw.gui_web.popen_process_tree", return_value=process) as spawn,
            mock.patch.object(self.api, "_stop_owned_server", return_value=True) as stop,
        ):
            confirmed = {**payload, "replaceOpenProject": True}
            self.assertFalse(self.api.start_server(confirmed)["ok"])  # External editor.
            self.api.server_process = process
            self.assertFalse(self.api.start_server(payload)["ok"])
            stop.assert_not_called()
            spawn.assert_not_called()
            self.assertTrue(self.api.start_server(confirmed)["ok"])
            stop.assert_called_once()
            self.assertIn("--blank", spawn.call_args.args[0])

    def test_start_server_accepts_slow_editor_identity_after_launch(self) -> None:
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                time.sleep(0.4)
                self.send_response(HTTPStatus.OK)
                self.end_headers()
                try:
                    self.wfile.write(b'{"ok":true,"service":"maw-starlight-editor","status":"ready"}')
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass

            def log_message(self, *args: object) -> None:
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        process = mock.Mock()
        process.poll.return_value = None

        def spawn(*_args: object, **_kwargs: object) -> object:
            thread.start()
            return process

        try:
            with mock.patch("maw.gui_web._maw_server_process_id", return_value=None), \
                    mock.patch("maw.gui_web.popen_process_tree", side_effect=spawn), \
                    mock.patch.object(self.api, "_stop_owned_server") as stop, \
                    mock.patch.object(self.api, "check_server_media", return_value={"ok": True, "hasMedia": True, "mediaExists": True}):
                result = self.api.start_server({"jsonPath": str(self.root / "captions.mosp"), "port": str(server.server_port)})
            self.assertTrue(result["ok"], result)
            self.assertEqual(stop.call_count, 1)  # Only the pre-launch cleanup.
        finally:
            if thread.is_alive():
                server.shutdown()
                thread.join()
            server.server_close()

    def test_start_server_accepts_slow_existing_editor_identity(self) -> None:
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                time.sleep(0.4)
                self.send_response(HTTPStatus.OK)
                self.end_headers()
                try:
                    self.wfile.write(b'{"ok":true,"service":"maw-starlight-editor","status":"loading"}')
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass

            def log_message(self, *args: object) -> None:
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        try:
            with mock.patch("maw.gui_web._maw_server_process_id", return_value=None), \
                    mock.patch("maw.gui_web.popen_process_tree", side_effect=AssertionError("unexpected launch")) as spawn:
                result = self.api.start_server({"jsonPath": str(self.root / "captions.mosp"), "port": str(server.server_port)})
            self.assertFalse(result["ok"], result)
            self.assertEqual(result["code"], "server_media_busy")
            spawn.assert_not_called()
        finally:
            server.shutdown()
            thread.join()
            server.server_close()

    def test_start_server_does_not_silently_ignore_manual_media_on_another_server(self) -> None:
        with mock.patch("maw.gui_web._wait_for_server", return_value=True), \
                mock.patch("maw.gui_web._server_startup_status", return_value="ready"), \
                mock.patch("maw.gui_web.subprocess.Popen") as popen:
            result = self.api.start_server({
                "jsonPath": str(self.root / "captions.mosp"),
                "mediaPath": str(self.root / "clip.mp4"),
                "rememberMedia": True,
                "port": "9876",
            })
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "server_media_busy")
        popen.assert_not_called()

    def test_stop_owned_server_releases_completed_process_tree_handle(self) -> None:
        process = mock.Mock()
        process.poll.return_value = 0
        self.api.server_process = process

        with mock.patch("maw.gui_web.release_process_tree") as release:
            self.assertFalse(self.api._stop_owned_server())

        release.assert_called_once_with(process)

    def test_start_server_restarts_owned_server_for_a_new_project(self) -> None:
        """Given an owned server, When another project opens, Then the server is rebound to that project."""
        project = self.root / "second.json"
        media = self.root / "second.mp4"
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")
        media.write_bytes(b"media")

        class RunningProcess:
            returncode = None

            def poll(self) -> int | None:
                return self.returncode

            def terminate(self) -> None:
                self.returncode = -15

            def wait(self, timeout: float | None = None) -> int:
                return self.returncode or 0

        previous_process = RunningProcess()
        replacement_process = RunningProcess()
        self.api.server_process = previous_process

        with mock.patch("maw.gui_web.subprocess.Popen", return_value=replacement_process) as popen:
            with mock.patch("maw.gui_web._wait_for_server", side_effect=[True, True]), \
                    mock.patch("maw.gui_web._server_startup_status", return_value="ready"):
                result = self.api.start_server({
                    "jsonPath": str(project),
                    "port": "9876",
                    "guiLang": "zh",
                })

        self.assertTrue(result["ok"])
        self.assertEqual(previous_process.returncode, -15)
        self.assertIs(self.api.server_process, replacement_process)
        self.assertEqual(popen.call_args.args[0][2], str(project))
        self.assertNotIn("serverAlreadyRunning", result)

    def test_server_status_reports_only_a_verified_maw_server(self) -> None:
        with mock.patch("maw.gui_web._wait_for_server", return_value=True):
            with mock.patch("maw.gui_web._maw_server_process_id", return_value=4321):
                result = self.api.get_server_status({"port": "9876"})

        self.assertTrue(result["ok"])
        self.assertTrue(result["running"])
        self.assertEqual(result["pid"], 4321)
        self.assertEqual(result["url"], "http://127.0.0.1:9876/")

    def test_server_stop_keeps_start_lock_until_external_stop_completes(self) -> None:
        def probe(*args, **kwargs):
            self.assertTrue(self.api._server_start_lock.locked())
            return True

        with mock.patch("maw.gui_web._wait_for_server", side_effect=probe), \
                mock.patch("maw.gui_web._stop_external_maw_server", side_effect=probe) as stop:
            self.assertTrue(self.api.stop_server({"port": "9876"})["stopped"])
        stop.assert_called_once_with(9876)
        self.assertFalse(self.api._server_start_lock.locked())

    def test_stop_server_can_stop_a_verified_external_maw_process(self) -> None:
        with mock.patch("maw.gui_web._wait_for_server", return_value=True):
            with mock.patch("maw.gui_web._stop_external_maw_server", return_value=True) as stop_external:
                result = self.api.stop_server({"port": "9876"})

        self.assertTrue(result["ok"])
        self.assertTrue(result["stopped"])
        stop_external.assert_called_once_with(9876)

    def test_server_status_reports_project_loading_separately_from_liveness(self) -> None:
        for status in ("loading", "ready", "error"):
            with self.subTest(status=status), \
                    mock.patch("maw.gui_web._wait_for_server", return_value=True), \
                    mock.patch("maw.gui_web._maw_server_process_id", return_value=4321), \
                    mock.patch("maw.gui_web.urlopen") as request:
                response = request.return_value.__enter__.return_value
                response.read.return_value = json.dumps({"ok": True, "status": status, "stage": status,
                                                         "service": "maw-starlight-editor",
                                                         "progress": 50, "error": ""}).encode()
                result = self.api.get_server_status({"port": "9876"})
                self.assertTrue(result["running"])
                self.assertEqual(result["startupStatus"], status)
                request.assert_called_once_with("http://127.0.0.1:9876/api/startup-status", timeout=0.25)
                response.read.assert_called_once_with(4096)

    def test_other_http_services_on_editor_port_are_not_opened_or_replaced(self) -> None:
        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                self.send_response(response_code)
                self.end_headers()
                self.wfile.write(response_body)

            def log_message(self, *args: object) -> None:
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        thread.start()
        payload = {"jsonPath": str(self.root / "captions.mosp"), "port": str(server.server_port)}
        try:
            with mock.patch("maw.gui_web._maw_server_process_id", return_value=None), \
                    mock.patch("maw.gui_web.popen_process_tree") as spawn:
                for response_code, response_body in [(404, b"missing"), (200, b"other service"),
                                                     (200, b'{"ok":true,"status":"ready"}')]:
                    with self.subTest(response_code=response_code, body=response_body):
                        result = self.api.start_server(payload)
                        self.assertFalse(result["ok"])
                        self.assertEqual(result["code"], "server_port_occupied")
                        self.assertNotIn("url", result)
                        self.assertFalse(self.api.get_server_status(payload)["running"])
                response_code, response_body = 200, b'{"ok":true,"service":"maw-starlight-editor","status":"loading"}'
                busy = self.api.start_server(payload)
                self.assertFalse(busy["ok"])
                self.assertEqual(busy["code"], "server_media_busy")
                self.assertEqual(self.api.get_server_status(payload)["startupStatus"], "loading")
                response_body = b'{"ok":true,"service":"maw-starlight-editor","status":"ready","stage":"ready","progress":100,"error":""}'
                busy = self.api.start_server(payload)
                self.assertFalse(busy["ok"])
                self.assertEqual(busy["code"], "server_media_busy")
                spawn.assert_not_called()
        finally:
            server.shutdown()
            thread.join()
            server.server_close()

    def test_missing_or_malformed_startup_status_does_not_mark_live_server_offline(self) -> None:
        for payload in (b"not json", b"[]", b'{"status":"unexpected"}', b"\xff"):
            with self.subTest(payload=payload), \
                    mock.patch("maw.gui_web._wait_for_server", return_value=True), \
                    mock.patch("maw.gui_web._maw_server_process_id", return_value=4321), \
                    mock.patch("maw.gui_web.urlopen") as request:
                request.return_value.__enter__.return_value.read.return_value = payload
                result = self.api.get_server_status({"port": "9876"})
                self.assertTrue(result["running"])
                self.assertEqual(result["startupStatus"], "")
        with mock.patch("maw.gui_web._wait_for_server", return_value=True), \
                mock.patch("maw.gui_web._maw_server_process_id", return_value=4321), \
                mock.patch("maw.gui_web.urlopen", side_effect=URLError("timed out")):
            self.assertTrue(self.api.get_server_status({"port": "9876"})["running"])

    def test_stop_server_refuses_a_non_maw_external_listener(self) -> None:
        with mock.patch("maw.gui_web._wait_for_server", return_value=True):
            with mock.patch("maw.gui_web._stop_external_maw_server", return_value=False):
                with mock.patch("maw.gui_web._maw_server_process_id", return_value=None):
                    result = self.api.stop_server({"port": "9876"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "server_stop_not_maw")

    def test_maw_server_pid_verifies_the_frozen_serve_command(self) -> None:
        with mock.patch("maw.gui_web._listening_process_id", return_value=4321):
            with mock.patch("maw.gui_web._process_command_line", return_value='"D:\\Tools\\MAW-Starlight.exe" --serve --port 9876'):
                from maw.gui_web import _maw_server_process_id
                self.assertEqual(_maw_server_process_id(9876), 4321)

    def test_maw_server_pid_verifies_the_public_server_command(self) -> None:
        with mock.patch("maw.gui_web._listening_process_id", return_value=4321):
            with mock.patch("maw.gui_web._process_command_line", return_value='"D:\\Tools\\MAW-Starlight.exe" --server 9876'):
                from maw.gui_web import _maw_server_process_id
                self.assertEqual(_maw_server_process_id(9876), 4321)

    def test_maw_server_pid_rejects_other_frozen_commands(self) -> None:
        from maw.gui_web import _maw_server_process_id

        for flag in ("--serve-alignment", "--server-other"):
            with self.subTest(flag=flag), \
                    mock.patch("maw.gui_web._listening_process_id", return_value=4321), \
                    mock.patch("maw.gui_web._process_command_line", return_value=f'"D:\\Tools\\MAW-Starlight.exe" {flag} --port 9876'):
                self.assertIsNone(_maw_server_process_id(9876))

    def test_maw_server_pid_verifies_only_editor_protocol_invocations(self) -> None:
        from maw.gui_web import _maw_server_process_id

        for command, expected in (
            (r'"D:\Apps\MAW-Starlight.exe" --protocol-uri "MAW://editor?time=625"', 4321),
            (r'"D:\Apps\MAW-Starlight-Portable.exe" --protocol-uri "maw://editor"', 4321),
            (r'"D:\Apps\MAW.exe" --protocol-uri "MAW://editor?time=625"', None),
            (r'"D:\Tools\pythonw.exe" "D:\Source\maw_gui.py" --protocol-uri "maw://editor"', 4321),
            (r'"D:\Apps\MAW-Starlight.exe" --protocol-uri "maw://launcher"', None),
            (r'"D:\Apps\other.exe" --protocol-uri "maw://editor"', None),
            (r'"D:\Tools\pythonw.exe" "D:\Source\other.py" --protocol-uri "maw://editor"', None),
            (r'"D:\Apps\other.exe" "D:\Source\maw_gui.py" --protocol-uri "maw://editor"', None),
        ):
            with (self.subTest(command=command),
                  mock.patch("maw.gui_web._listening_process_id", return_value=4321),
                  mock.patch("maw.gui_web._process_command_line", return_value=command)):
                self.assertEqual(_maw_server_process_id(9876), expected)

    def test_check_server_media_reports_existing_project_media(self) -> None:
        """Given JSON embeds existing media, When checked, Then media is usable."""
        media = self.root / "clip.mp4"
        project = self.root / "project.json"
        media.write_bytes(b"media")
        project.write_text(json.dumps({"media": str(media), "segments": []}), encoding="utf-8")

        result = self.api.check_server_media({"jsonPath": str(project)})

        self.assertTrue(result["hasMedia"])
        self.assertTrue(result["mediaExists"])
        self.assertEqual(Path(result["mediaPath"]).resolve(), media.resolve())

    def test_check_server_media_leaves_large_sources_to_the_editor_worker(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(bytes(5 * 1024 * 1024))
        project = self.root / "project.mosp"
        project.write_text(json.dumps({"media": media.name, "segments": [],
                           "media_metadata": {"source_fingerprint": "content-v1:" + "b" * 64}}), encoding="utf-8")
        with mock.patch("maw.media.source_fingerprint", side_effect=AssertionError("UI must not hash a movie")):
            result = self.api.check_server_media({"jsonPath": str(project)})
        self.assertEqual(result["status"], "verification_needed")
        self.assertTrue(result["hasMedia"])
        self.assertFalse(result["mediaExists"])
        self.assertFalse(result["ok"])

    def test_check_server_media_reports_missing_or_absent_media(self) -> None:
        """Missing and unbound media may both be left offline in a readable project."""
        project = self.root / "project.json"
        project.write_text('{"media": "D:/missing.mp4", "segments": []}\n', encoding="utf-8")

        missing = self.api.check_server_media({"jsonPath": str(project)})
        project.write_text('{"segments": []}\n', encoding="utf-8")
        absent = self.api.check_server_media({"jsonPath": str(project)})

        self.assertTrue(missing["hasMedia"])
        self.assertFalse(missing["mediaExists"])
        self.assertFalse(absent["hasMedia"])
        for result in (missing, absent):
            self.assertTrue(result["canEditWithoutMedia"])

    def test_check_server_media_handles_malformed_json(self) -> None:
        """Given malformed project JSON, When checked, Then result is structured not raised."""
        project = self.root / "bad.json"
        project.write_text("{bad", encoding="utf-8")

        result = self.api.check_server_media({"jsonPath": str(project)})

        self.assertFalse(result["ok"])
        self.assertFalse(result["hasMedia"])

    def test_start_server_keeps_missing_manual_media_blocking(self) -> None:
        project = self.root / "project.json"
        project.write_text('{"segments": []}\n', encoding="utf-8")
        with mock.patch("maw.gui_web._wait_for_server", return_value=False):
            result = self.api.start_server({"jsonPath": str(project), "mediaPath": str(self.root / "missing.mp4"), "port": "8765"})
        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "serverMediaPath")
        self.assertEqual(result["code"], "server_media_missing")

    def test_launcher_can_hand_off_caption_only_projects_to_either_editor(self) -> None:
        project = self.root / "captions.mosp"
        payload = {"jsonPath": str(project), "port": "8765"}
        self.api._webview_editor = True
        for media in ("", "moved.wav"):
            project.write_text(json.dumps({"media": media, "segments": []}), encoding="utf-8")
            with self.subTest(media=media), mock.patch("maw.gui_web._wait_for_server", return_value=False), \
                    mock.patch("maw.gui_web.subprocess.Popen", side_effect=OSError("stop before launch")) as start:
                self.api.start_server(payload)
                browser = start.call_args.args[0]
                self.assertIn("--from-launcher", browser)
                self.assertIn(str(project), browser)
                self.assertNotIn("-m", browser)
                start.reset_mock()
                self.api.open_webview_editor(payload)
                self.assertEqual(start.call_args.args[0][-2:], ["--", str(project.resolve())])

    @mock.patch("maw.editor_entry_policy.app_version", new=lambda: "1.9.0")
    def test_open_blank_html_opens_repo_template_when_present(self) -> None:
        """Given blank editor exists, When opened, Then browser receives its file URL."""
        blank = self.root / "blank-editor.html"
        blank.write_text("<!doctype html>\n", encoding="utf-8")

        with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as open_path:
            result = self.api.open_blank_html()

        self.assertTrue(result["ok"])
        open_path.assert_called_once_with(blank)

    @mock.patch("maw.editor_entry_policy.app_version", new=lambda: "1.9.0")
    def test_open_blank_html_reports_missing_template_without_raising(self) -> None:
        """Given blank editor is missing, When opened, Then JS receives structured failure."""
        with mock.patch("maw.gui_web.asset_path", return_value=self.root / "missing-blank-editor.html"):
            result = self.api.open_blank_html()

        self.assertFalse(result["ok"])
        self.assertIn("blank-editor.html", result["error"])

    def test_open_faq_uses_source_documentation_location(self) -> None:
        faq = self.root / "docs" / "user" / "FAQ-常见问题.txt"
        faq.parent.mkdir(parents=True)
        faq.write_text("source help\n", encoding="utf-8")

        with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as open_path:
            result = self.api.open_faq()

        self.assertTrue(result["ok"])
        open_path.assert_called_once_with(faq)

    def test_open_faq_uses_bundled_troubleshooting_file(self) -> None:
        faq = self.root / "docs" / "FAQ-常见问题.txt"
        faq.parent.mkdir(exist_ok=True)
        faq.write_text("help\n", encoding="utf-8")

        with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as open_path:
            result = self.api.open_faq()

        self.assertTrue(result["ok"])
        open_path.assert_called_once_with(faq)

    def test_open_faq_uses_frozen_resource_root_before_executable_directory(self) -> None:
        faq = self.root / "FAQ-常见问题.txt"
        faq.write_text("help\n", encoding="utf-8")
        executable_faq = self.root / "exe" / "FAQ-常见问题.txt"
        executable_faq.parent.mkdir()
        executable_faq.write_text("fallback\n", encoding="utf-8")

        with mock.patch("maw.gui_web.sys.executable", str(self.root / "exe" / "MAW.exe")), mock.patch(
            "maw.gui_web._open_existing_path", return_value={"ok": True}
        ) as open_path:
            result = self.api.open_faq()

        self.assertTrue(result["ok"])
        open_path.assert_called_once_with(faq)

    def test_open_faq_falls_back_to_executable_directory_when_frozen_root_is_missing(self) -> None:
        executable_faq = self.root / "exe" / "FAQ-常见问题.txt"
        executable_faq.parent.mkdir()
        executable_faq.write_text("fallback\n", encoding="utf-8")

        with mock.patch("maw.gui_web.sys.executable", str(self.root / "exe" / "MAW.exe")), mock.patch(
            "maw.gui_web._open_existing_path", return_value={"ok": True}
        ) as open_path:
            result = self.api.open_faq()

        self.assertTrue(result["ok"])
        # open_faq 内部对 sys.executable 做 resolve，Windows 8.3 短路径下会展开成长路径。
        open_path.assert_called_once_with(executable_faq.resolve())

    def test_open_faq_returns_structured_failure_when_both_release_locations_are_missing(self) -> None:
        with mock.patch("maw.gui_web.sys.executable", str(self.root / "exe" / "MAW.exe")):
            result = self.api.open_faq()

        self.assertFalse(result["ok"])
        self.assertIn("FAQ-常见问题.txt not found", result["error"])
        self.assertIn(str((self.root / "exe").resolve()), result["error"])

    def test_check_ffmpeg_reports_found_when_both_tools_exist(self) -> None:
        ffmpeg = self.root / "bin" / "ffmpeg.exe"
        ffprobe = self.root / "bin" / "ffprobe.exe"
        ffmpeg.parent.mkdir()
        ffmpeg.write_bytes(b"exe")
        ffprobe.write_bytes(b"exe")

        def which(name: str, *, path: str | None = None) -> str:
            return str(ffmpeg if Path(name).stem == "ffmpeg" else ffprobe)

        # which 只应在 mock 的搜索路径上找：真实 PATH / macOS Homebrew 候选目录
        # 在装了 FFmpeg 的机器（如 Homebrew 的 /opt/homebrew）上会泄漏真实路径。
        # _check_ffmpeg 的搜索路径由 ffmpeg_search_path 从候选列表推导，
        # 因此只需隔离候选目录列表（空元组）。
        with mock.patch("maw.gui_web.MACOS_FFMPEG_CANDIDATE_DIRECTORIES", ()), \
                mock.patch("maw.ffmpeg.shutil.which", side_effect=which):
            result = self.api.check_ffmpeg()

        self.assertTrue(result["found"])
        self.assertEqual(result["directory"], str(ffmpeg.parent.resolve()))
        self.assertEqual(result["ffmpeg"], str(ffmpeg.resolve()))
        self.assertEqual(result["ffprobe"], str(ffprobe.resolve()))

    def test_check_ffmpeg_falls_back_to_bundled_tools(self) -> None:
        ffmpeg_dir = self.root / "ffmpeg" / "bin"
        ffmpeg_dir.mkdir(parents=True)
        ffmpeg = ffmpeg_dir / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
        ffprobe = ffmpeg_dir / ("ffprobe.exe" if os.name == "nt" else "ffprobe")
        ffmpeg.write_bytes(b"exe")
        ffprobe.write_bytes(b"exe")

        with mock.patch("maw.gui_web.resolve_ffmpeg_tools") as resolve_ffmpeg:
            resolve_ffmpeg.return_value = FfmpegTools(ffmpeg=ffmpeg, ffprobe=ffprobe)
            result = self.api.check_ffmpeg()

        self.assertTrue(result["found"])
        self.assertEqual(result["ffmpeg"], str(ffmpeg))
        self.assertEqual(result["ffprobe"], str(ffprobe))

    def test_check_ffmpeg_uses_macos_candidate_directories(self) -> None:
        ffmpeg_dir = self.root / "homebrew" / "bin"
        ffmpeg_dir.mkdir(parents=True)
        (ffmpeg_dir / "ffmpeg.exe").write_bytes(b"exe")
        (ffmpeg_dir / "ffprobe.exe").write_bytes(b"exe")

        def which(name: str, *, path: str | None = None) -> str:
            assert path is not None
            self.assertIn(str(ffmpeg_dir), path.split(os.pathsep))
            return str(ffmpeg_dir / ("ffmpeg.exe" if Path(name).stem == "ffmpeg" else "ffprobe.exe"))

        # 候选目录会先做真实文件系统探测，必须把真实 Homebrew 路径隔离掉，
        # 否则在装了 FFmpeg 的 macOS 机器上真实 /opt/homebrew 会抢先命中。
        with mock.patch.object(sys, "platform", "darwin"):
            with mock.patch("maw.gui_web.MACOS_FFMPEG_CANDIDATE_DIRECTORIES", (str(ffmpeg_dir),)):
                with mock.patch("maw.ffmpeg.shutil.which", side_effect=which):
                    result = self.api.check_ffmpeg()

        self.assertTrue(result["found"])
        self.assertEqual(result["directory"], str(ffmpeg_dir.resolve()))

    def test_save_ffmpeg_path_invalid_stays_missing(self) -> None:
        result = self.api.save_ffmpeg_path({"path": str(self.root / "missing")})

        self.assertFalse(result["ok"])
        self.assertFalse(result["found"])

    def test_save_ffmpeg_path_reports_configuration_write_failure(self) -> None:
        with mock.patch("maw.gui_web.save_env", side_effect=PermissionError("read-only app bundle")):
            result = self.api.save_ffmpeg_path({"path": "/opt/homebrew/bin"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "ffmpegPath")
        self.assertEqual(result["code"], "config_save_failed")
        self.assertIn("read-only app bundle", result["detail"])

    def test_save_ffmpeg_path_accepts_a_directory_with_both_macos_tools(self) -> None:
        ffmpeg_dir = self.root / "bin"
        ffmpeg_dir.mkdir()
        ffmpeg_name = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
        ffprobe_name = "ffprobe.exe" if os.name == "nt" else "ffprobe"
        (ffmpeg_dir / ffmpeg_name).write_bytes(b"executable")
        (ffmpeg_dir / ffprobe_name).write_bytes(b"executable")

        result = self.api.save_ffmpeg_path({"path": str(ffmpeg_dir)})

        self.assertTrue(result["ok"])
        self.assertTrue(result["found"])
        self.assertEqual(result["directory"], str(ffmpeg_dir.resolve()))
        self.assertIn(f"FFMPEG_PATH={ffmpeg_dir}", self.env_path.read_text(encoding="utf-8"))

    def test_save_sticker_dir_rejects_missing_directory(self) -> None:
        result = self.api.save_sticker_dir({"path": str(self.root / "missing-stickers")})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "stickerDir")
        self.assertEqual(result["code"], "sticker_dir_invalid")

    def test_save_sticker_dir_writes_valid_directory_to_env(self) -> None:
        stickers = self.root / "stickers"
        stickers.mkdir()

        result = self.api.save_sticker_dir({"path": str(stickers)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["stickerDir"], str(stickers))
        self.assertIn(f"STICKER_DIR={stickers}", self.env_path.read_text(encoding="utf-8"))

    def test_open_sticker_folder_opens_the_configured_directory(self) -> None:
        stickers = self.root / "stickers"
        stickers.mkdir()
        with mock.patch("maw.gui_web.effective_config", return_value=SimpleNamespace(sticker_dir=str(stickers))):
            with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as opener:
                result = self.api.open_sticker_folder()

        self.assertEqual(result, {"ok": True})
        opener.assert_called_once_with(stickers.resolve())

    def test_open_sticker_folder_rejects_a_missing_configured_directory(self) -> None:
        missing = self.root / "missing-stickers"
        with mock.patch("maw.gui_web.effective_config", return_value=SimpleNamespace(sticker_dir=str(missing))):
            with mock.patch("maw.gui_web._open_existing_path") as opener:
                result = self.api.open_sticker_folder()

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "sticker_dir_invalid")
        opener.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "os.startfile 仅 Windows 可用；os.name 补丁会让 pathlib 选择 WindowsPath")
    def test_open_output_folder_uses_startfile_on_windows(self) -> None:
        folder = self.root / "out"
        folder.mkdir()
        self.api.result = mock.Mock(srt_path=folder / "a.srt", html_path=None)

        with mock.patch("maw.gui_web.os.name", "nt"):
            with mock.patch("maw.gui_web.os.startfile", create=True) as startfile:
                result = self.api.open_output_folder()

        self.assertTrue(result["ok"])
        startfile.assert_called_once_with(str(folder))

    def test_open_html_missing_path_does_not_open(self) -> None:
        self.api.result = mock.Mock(srt_path=self.root / "a.srt", html_path=self.root / "missing.edit.html")

        with mock.patch("maw.gui_web.webbrowser.open") as open_browser:
            result = self.api.open_html()

        self.assertFalse(result["ok"])
        open_browser.assert_not_called()

    def test_cancel_transcription_sets_event(self) -> None:
        """Given a running cancellation token, When cancel is called, Then the event is set."""
        self.api.cancel_event = threading.Event()

        result = self.api.cancel_transcription()

        self.assertTrue(self.api.cancel_event.is_set())
        self.assertTrue(result["ok"])

    def test_cancel_local_model_sets_event_for_active_worker(self) -> None:
        self.api.local_prepare_cancel_event = threading.Event()
        self.api.local_prepare_worker = mock.Mock(is_alive=mock.Mock(return_value=True))

        result = self.api.cancel_local_model()

        self.assertTrue(self.api.local_prepare_cancel_event.is_set())
        self.assertTrue(result["ok"])
        self.assertTrue(result["cancelling"])

    def test_start_transcription_rejects_missing_media(self) -> None:
        """Given missing media, When transcription starts, Then validation fails before subprocess."""
        result = self.api.start_transcription({"mediaPath": str(self.root / "missing.mp3"), "srtPath": str(self.root / "out.srt")})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "mediaPath")
        self.assertEqual(result["code"], "media_not_found")
        self.assertIn("media", result["error"].lower())

    def test_batch_invalid_items_returns_preflight_details(self) -> None:
        result = self.api.start_batch_transcription({
            "items": [{"id": "missing", "mediaPath": str(self.root / "missing.mp3")}],
            "apiKey": "sk-test",
        })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "batch_items_invalid")
        self.assertIn("missing", result["detail"])

    def test_batch_uses_each_media_default_audio_track_when_selection_is_omitted(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        worker = mock.Mock()
        worker.is_alive.return_value = False

        ffprobe = self.root / "ffprobe.exe"
        with (
            mock.patch("maw.gui_web._postprocess_ffmpeg_tools", return_value=FfmpegTools(ffprobe=ffprobe)),
            mock.patch("maw.gui_web.probe_audio_tracks", return_value=[{'audio_index': 0}, {'audio_index': 1}, {'audio_index': 2, 'default': True}]) as resolve_default,
            mock.patch("maw.gui_web.threading.Thread", return_value=worker) as thread,
        ):
            result = self.api.start_batch_transcription({
                "items": [{"id": "clip", "mediaPath": str(media)}],
                "settings": {"apiKey": "sk-test"},
            })

        self.assertTrue(result["ok"])
        batch_items = thread.call_args.kwargs["args"][0]
        request = batch_items[0].request
        self.assertIsNotNone(request)
        assert request is not None
        self.assertEqual(request.audio_track, 2)
        self.assertEqual(request.default_audio_track, 2)
        self.assertEqual(request.audio_track_count, 3)
        resolve_default.assert_called_once_with(
            media.resolve(),
            ffprobe_path=ffprobe,
        )

    def test_batch_preserves_an_explicit_zero_audio_track(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        worker = mock.Mock()
        worker.is_alive.return_value = False

        with (
            mock.patch("maw.gui_web.probe_audio_tracks") as resolve_default,
            mock.patch("maw.gui_web.threading.Thread", return_value=worker) as thread,
        ):
            result = self.api.start_batch_transcription({
                "items": [{"id": "clip", "mediaPath": str(media)}],
                "settings": {
                    "apiKey": "sk-test",
                    "audioTrack": 0,
                    "defaultAudioTrack": 2,
                    "audioTrackCount": 99,
                },
            })

        self.assertTrue(result["ok"])
        request = thread.call_args.kwargs["args"][0][0].request
        self.assertIsNotNone(request)
        assert request is not None
        self.assertEqual(request.audio_track, 0)
        self.assertEqual(request.default_audio_track, 2)
        self.assertIsNone(request.audio_track_count)
        resolve_default.assert_not_called()

    def test_batch_reuses_existing_probe_to_skip_missing_tracks_but_not_failed_probe(self) -> None:
        for index, tracks in enumerate(([], None)):
            media = self.root / f"clip{index}.mp4"
            media.write_bytes(b"media")
        worker = mock.Mock()
        worker.is_alive.return_value = False
        with mock.patch("maw.gui_web.probe_audio_tracks", side_effect=[[], None]) as probe, \
                mock.patch("maw.gui_web.threading.Thread", return_value=worker) as thread:
            result = self.api.start_batch_transcription({
                "items": [{"id": str(i), "mediaPath": str(self.root / f"clip{i}.mp4")} for i in range(2)],
                "settings": {"apiKey": "sk-test", "audioTrackCount": 0},
            })
        self.assertTrue(result["ok"])
        items = thread.call_args.kwargs["args"][0]
        self.assertIsNone(items[0].request)
        self.assertEqual(items[0].preflight_code, "audio_tracks_missing")
        self.assertIsNotNone(items[1].request)
        self.assertIsNone(items[1].request.audio_track_count)
        self.assertEqual(probe.call_count, 2)

    def test_batch_all_missing_tracks_returns_specific_error_without_worker(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        with mock.patch("maw.gui_web.probe_audio_tracks", return_value=[]) as probe, \
                mock.patch("maw.gui_web.threading.Thread") as thread:
            result = self.api.start_batch_transcription({
                "items": [{"id": "clip", "mediaPath": str(media)}], "settings": {"apiKey": "sk-test"},
            })
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "audio_tracks_missing")
        probe.assert_called_once()
        thread.assert_not_called()

    def test_start_blocks_known_zero_tracks_without_new_probe_or_worker(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        with mock.patch("maw.gui_web.probe_audio_tracks") as probe, \
                mock.patch("maw.gui_web.inspect_audio_tracks") as inspect, \
                mock.patch("maw.gui_web.threading.Thread") as thread:
            result = self.api.start_transcription({
                "mediaPath": str(media), "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-test", "audioTrackCount": 0,
            })
        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "audio_tracks_missing")
        probe.assert_not_called()
        inspect.assert_not_called()
        thread.assert_not_called()

    def test_local_request_skips_api_key_and_carries_engine_options(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        status = LocalModelStatus(
            model_id="qwen3-asr-local",
            engine="qwen-asr",
            model_ref="Qwen/Qwen3-ASR-0.6B",
            status="installed",
            runtime_available=True,
            installed=True,
            path=str(self.root / "qwen"),
            detail="ready",
            runtime_source="managed",
            runtime_python=str(self.root / "runtime" / "Scripts" / "python.exe"),
        )

        with mock.patch("maw.gui_web.inspect_local_model", return_value=status):
            request = _request_from_payload({
                "providerId": "local",
                "modelId": "qwen3-asr-local",
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "device": "cpu",
                "language": "zh",
            }, self.env_path)

        self.assertEqual(request.provider, "local")
        self.assertEqual(request.engine, "qwen-asr")
        self.assertEqual(request.model, "Qwen/Qwen3-ASR-0.6B")
        self.assertEqual(request.device, "cpu")
        self.assertEqual(request.api_key, "")
        self.assertEqual(request.model_path, "")
        self.assertEqual(request.runtime_python, str(self.root / "runtime" / "Scripts" / "python.exe"))

    def test_local_request_allows_mps_only_for_qwen_on_mac(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        payload = {
            "providerId": "local",
            "modelId": "qwen3-asr-local",
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "device": "mps",
        }
        status = LocalModelStatus(
            model_id="qwen3-asr-local", engine="qwen-asr", model_ref="Qwen/Qwen3-ASR-0.6B",
            status="installed", runtime_available=True, installed=True,
            path=str(self.root / "qwen"), detail="ready", runtime_source="managed",
            runtime_python=str(self.root / "runtime" / "Scripts" / "python.exe"),
        )
        with mock.patch("maw.gui_web.inspect_local_model", return_value=status):
            with mock.patch("maw.gui_web.sys.platform", "darwin"):
                self.assertEqual(_request_from_payload(payload, self.env_path).device, "mps")
            with mock.patch("maw.gui_web.sys.platform", "win32"):
                with self.assertRaises(PreflightError):
                    _request_from_payload(payload, self.env_path)

    def test_local_request_uses_resolved_snapshot_for_explicit_cache_root(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        repository = self.root / "models--Qwen--Qwen3-ASR-0.6B"
        snapshot = repository / "snapshots" / "revision"
        snapshot.mkdir(parents=True)
        (snapshot / "config.json").write_text(json.dumps({"model_type": "qwen3_asr"}), encoding="utf-8")
        (snapshot / "model.safetensors").write_bytes(b"weights")
        with mock.patch("maw.local_models.importlib.util.find_spec", return_value=mock.Mock()):
            request = _request_from_payload({
                "providerId": "local",
                "modelId": "qwen3-asr-local",
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "localModelPath": str(repository),
            }, self.env_path)

        self.assertEqual(Path(request.model_path).resolve(), snapshot.resolve())

    def test_firered_request_can_skip_optional_ct_punc(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        status = LocalModelStatus(
            model_id="firered-asr2-ctc-local",
            engine="firered",
            model_ref="sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25",
            status="installed",
            runtime_available=True,
            installed=True,
            path=str(self.root / "firered"),
            detail="CTC ready",
            runtime_source="managed",
            runtime_python=str(self.root / "runtime" / "Scripts" / "python.exe"),
        )

        with (
            mock.patch("maw.gui_web.inspect_local_model", return_value=status),
            mock.patch("maw.gui_web.firered_components_ready", return_value=(True, False)),
        ):
            request = _request_from_payload({
                "providerId": "local",
                "modelId": "firered-asr2-ctc-local",
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "fireredPunc": "none",
            }, self.env_path)

        self.assertEqual(request.engine, "firered")
        self.assertEqual(request.firered_punc, "none")

    def test_firered_request_requires_ct_punc_when_selected(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        status = LocalModelStatus(
            model_id="firered-asr2-ctc-local",
            engine="firered",
            model_ref="sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25",
            status="installed",
            runtime_available=True,
            installed=True,
            path=str(self.root / "firered"),
            detail="CTC ready",
            runtime_source="managed",
            runtime_python=str(self.root / "runtime" / "Scripts" / "python.exe"),
        )

        with (
            mock.patch("maw.gui_web.inspect_local_model", return_value=status),
            mock.patch("maw.gui_web.firered_components_ready", return_value=(True, False)),
        ):
            with self.assertRaises(PreflightError) as raised:
                _request_from_payload({
                    "providerId": "local",
                    "modelId": "firered-asr2-ctc-local",
                    "mediaPath": str(media),
                    "srtPath": str(self.root / "out.srt"),
                    "fireredPunc": "ct-punc",
                }, self.env_path)

        self.assertEqual(raised.exception.code, "local_model_incomplete")

    def test_start_transcription_returns_local_debug_manifest_path(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.mp3",
            srt_path=self.root / "clip.srt",
            provider="local",
            debug_raw=True,
        )
        request.media_path.write_bytes(b"media")
        worker = mock.Mock()
        worker.is_alive.return_value = False

        with (
            mock.patch("maw.gui_web._request_from_payload", return_value=request),
            mock.patch("maw.gui_web._frozen_ffmpeg_preflight", return_value=None),
            mock.patch("maw.gui_web.threading.Thread", return_value=worker),
            mock.patch.object(self.api.pump, "start"),
        ):
            result = self.api.start_transcription({})

        self.assertTrue(result["ok"])
        self.assertEqual(result["rawPath"], str(local_debug_manifest_path(request.srt_path)))

    def test_start_transcription_routes_local_debug_manifest_to_debug_directory(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.mp3",
            srt_path=self.root / "clip.srt",
            provider="local",
            debug_raw=True,
        )
        request.media_path.write_bytes(b"media")
        worker = mock.Mock()
        worker.is_alive.return_value = False

        with (
            mock.patch("maw.gui_web._request_from_payload", return_value=request),
            mock.patch("maw.gui_web._frozen_ffmpeg_preflight", return_value=None),
            mock.patch("maw.gui_web.threading.Thread", return_value=worker),
            mock.patch("maw.output_naming.subfolder_prefs", return_value=(True, True)),
            mock.patch("maw.output_naming.resolve_lang", return_value="zh"),
            mock.patch.object(self.api.pump, "start"),
        ):
            result = self.api.start_transcription({})

        self.assertTrue(result["ok"])
        self.assertEqual(
            _canonical_test_path(result["rawPath"]),
            _canonical_test_path(self.root / "clip_maw" / "调试" / "clip.local-debug.json"),
        )

    def test_local_request_rejects_missing_model_before_subprocess(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        status = LocalModelStatus(
            model_id="qwen3-asr-local",
            engine="qwen-asr",
            model_ref="Qwen/Qwen3-ASR-0.6B",
            status="missing",
            runtime_available=True,
            installed=False,
            detail="missing",
        )

        with mock.patch("maw.gui_web.inspect_local_model", return_value=status):
            result = self.api.start_transcription({
                "providerId": "local",
                "modelId": "qwen3-asr-local",
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
            })

        self.assertFalse(result["ok"])
        self.assertEqual(result["code"], "local_model_missing")
        self.assertEqual(result["field"], "model")

    def test_start_transcription_rejects_empty_resolved_api_key(self) -> None:
        """Given media and output but no key anywhere, When starting, Then API key blocks."""
        media = self.root / "clip.mp3"
        _ = media.write_bytes(b"media")

        # 置空系统环境变量，保证“任何位置都没有 Key”的前提成立。
        with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": ""}, clear=False):
            result = self.api.start_transcription({"mediaPath": str(media), "srtPath": str(self.root / "out.srt"), "apiKey": ""})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "apiKey")
        self.assertEqual(result["code"], "api_key_missing")

    def test_credentials_block_single_and_batch_before_network_or_worker_start(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        for key, expected in (("", "api_key_missing"), ("   ", "api_key_missing"),
                              ("Bearer test-only-private-123", "api_key_invalid_format"),
                              ("中文密钥说明", "api_key_invalid_format")):
            with self.subTest(key=key), mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": ""}), \
                 mock.patch("maw.gui_web.threading.Thread") as thread, \
                 mock.patch("requests.sessions.Session.request", side_effect=AssertionError("Credential checks must stay offline")) as network:
                payload = {"mediaPath": str(media), "srtPath": str(self.root / "out.srt"), "apiKey": key}
                result = self.api.start_transcription(payload)
                self.assertFalse(result["ok"])
                self.assertEqual(result["code"], expected)
                self.assertEqual(result["field"], "apiKey")
                if key.strip():
                    self.assertNotIn(key, json.dumps(result, ensure_ascii=False))
                batch = self.api.start_batch_transcription({
                    "items": [{"id": "a", "mediaPath": str(media), "srtPath": str(self.root / "out.srt")}],
                    "settings": {"apiKey": key, "audioTrack": 0, "defaultAudioTrack": 0},
                })
                self.assertFalse(batch["ok"])
                self.assertEqual(batch["code"], expected)
                self.assertEqual(batch["field"], "apiKey")
                thread.assert_not_called()
                network.assert_not_called()
                self.assertIsNone(self.api.worker)
                self.assertIsNone(self.api.batch_worker)

    def test_whitespace_system_key_no_longer_bypasses_start_checks(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": "   "}), \
             mock.patch("maw.gui_web.threading.Thread") as thread:
            result = self.api.start_transcription({"mediaPath": str(media), "srtPath": str(self.root / "out.srt")})
        self.assertEqual(result["code"], "api_key_missing")
        thread.assert_not_called()

    def test_saved_or_system_key_format_is_checked_without_disclosing_it(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        key = "Bearer test-only-private-456"
        for source in ("file", "system"):
            with self.subTest(source=source):
                self.env_path.write_text(f"DASHSCOPE_API_KEY={key if source == 'file' else ''}\n", encoding="utf-8")
                with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": key if source == "system" else ""}):
                    result = self.api.start_transcription({"mediaPath": str(media), "srtPath": str(self.root / "out.srt")})
                self.assertEqual(result["code"], "api_key_invalid_format")
                self.assertNotIn(key, json.dumps(result))

    def test_saving_invalid_key_stays_offline_and_preserves_existing_config(self) -> None:
        original = "DASHSCOPE_API_KEY=test-only-saved-token\n"
        self.env_path.write_text(original, encoding="utf-8")
        with mock.patch("requests.sessions.Session.request", side_effect=AssertionError("No key probe")) as network:
            result = self.api.save_settings({"providerId": "qwen", "apiKey": "Bearer test-only-private-789"})
        self.assertEqual(result["code"], "api_key_invalid_format")
        self.assertEqual(self.env_path.read_text(encoding="utf-8"), original)
        self.assertNotIn("test-only-private-789", json.dumps(result))
        network.assert_not_called()

    def test_worker_classifies_api_failure_and_preserves_original_detail(self) -> None:
        key = "test-only-opaque-credential"
        request = TranscriptionRequest(media_path=self.root / "clip.wav", srt_path=self.root / "clip.srt",
                                       provider="qwen", api_key=key)
        detail = f"RuntimeError: 获取上传凭证失败 (HTTP 401): code=InvalidApiKey | request_id=test-request | provided: {key}"
        self.api._log_sink = LocalLogSink(directory=self.root / "logs")

        def transcribe(*args, on_event, **kwargs):
            on_event(detail)
            raise TranscriptionProcessError(1, [detail])

        with mock.patch("maw.gui_web.run_transcription", side_effect=transcribe):
            self.api._worker_main(request, threading.Event())
        event_script = self.window.scripts[-1]
        self.assertIn('"code": "asr_auth_failed"', event_script)
        self.assertIn("InvalidApiKey", event_script)
        self.assertIn("test-request", event_script)
        self.assertNotIn(key, "".join(self.window.scripts))
        disk_log = next((self.root / "logs").glob("*.log")).read_text(encoding="utf-8")
        self.assertIn("test-request", disk_log)
        self.assertNotIn(key, disk_log)

    def test_worker_empty_audio_diagnosis_is_friendly_and_never_emits_done(self) -> None:
        from maw.audio_diagnostics import AudioInputError
        request = TranscriptionRequest(media_path=self.root / 'clip.mkv', srt_path=self.root / 'clip.srt', provider='local')
        error = AudioInputError('asr_empty_result_multitrack', 'known_count=2, selected audio_index=0')
        with mock.patch('maw.gui_web.run_transcription', side_effect=error), \
                mock.patch('maw.gui_web.run_postprocess_pipeline') as postprocess:
            self.api._worker_main(request, threading.Event())
        script = self.window.scripts[-1]
        self.assertIn('"code": "asr_empty_result_multitrack"', script)
        self.assertIn('known_count=2', script)
        self.assertNotIn('"type": "done"', script)
        postprocess.assert_not_called()

    def test_worker_unknown_probe_reports_audio_extraction_possible_causes_without_reprobe(self) -> None:
        import subprocess
        request = TranscriptionRequest(media_path=self.root / 'clip.mkv', srt_path=self.root / 'clip.srt', provider='local')
        line = 'subprocess.CalledProcessError: ' + str(subprocess.CalledProcessError(
            1, ['ffmpeg', '-map', '0:a:0', '-vn', 'audio.wav']))
        error = TranscriptionProcessError(1, [line])
        with mock.patch('maw.gui_web.run_transcription', side_effect=error), \
                mock.patch('maw.gui_web.run_postprocess_pipeline') as postprocess, \
                mock.patch('maw.gui_web.probe_audio_tracks', side_effect=AssertionError('No new probe')), \
                mock.patch('maw.gui_web.inspect_audio_tracks', side_effect=AssertionError('No reinspection')):
            self.api._worker_main(request, threading.Event())
        script = self.window.scripts[-1]
        self.assertIn('"code": "audio_extraction_failed"', script)
        self.assertIn('CalledProcessError', script)
        self.assertNotIn('"type": "done"', script)
        postprocess.assert_not_called()

    def test_start_transcription_accepts_api_key_from_env_file(self) -> None:
        """Given saved API key, When field is empty, Then resolved key is used."""
        media = self.root / "clip.mp3"
        _ = media.write_bytes(b"media")
        self.env_path.write_text("DASHSCOPE_API_KEY=sk-from-env\n", encoding="utf-8")

        # 置空系统环境变量，保证解析到的 Key 确实来自 .env 而非宿主环境。
        with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": ""}, clear=False):
            with mock.patch("maw.gui_web.run_transcription"):
                result = self.api.start_transcription({"mediaPath": str(media), "srtPath": str(self.root / "out.srt"), "apiKey": ""})

        self.assertTrue(result["ok"])
        self.api.cancel_transcription()

    def test_frozen_launcher_rejects_missing_ffmpeg_before_worker(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        with mock.patch("maw.gui_web.sys.frozen", True, create=True):
            with mock.patch("maw.gui_web._check_ffmpeg", return_value={"ok": True, "found": False}):
                with mock.patch("maw.gui_web.threading.Thread") as worker:
                    result = self.api.start_transcription({
                        "mediaPath": str(media),
                        "srtPath": str(self.root / "out.srt"),
                        "apiKey": "sk-test",
                    })

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "ffmpegPath")
        self.assertEqual(result["code"], "ffmpeg_missing")
        worker.assert_not_called()

    def test_request_from_payload_treats_enabled_empty_postprocess_as_disabled(self) -> None:
        """Given an enabled plan with no selected steps, When building a request, Then transcription proceeds without a pipeline."""
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "autoPostprocess": {
                "enabled": True,
                "steps": [],
            },
        }, self.env_path)

        self.assertIsNone(request.postprocess_plan)

    def test_request_from_payload_reads_shared_extra_strong_punct(self) -> None:
        """共享断句配置的额外断句符号会下发给云端转写作为强断句符号。"""
        save_postprocess_plan(self.env_path, {
            "enabled": False,
            "steps": [{
                "id": "match",
                "enabled": True,
                "extraSplitPunctuation": ["?", "!", "", "——"],
                "preservePunctuation": ["~"],
            }],
        })
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
        }, self.env_path)

        self.assertEqual(request.extra_strong_punct, "?!——，。？！；,.;")
        # 无 version 的旧计划会并入默认断句清单（与保留符号互不影响剥尾集合）。
        self.assertIn("，", request.strip_tail_punct)

    def test_start_transcription_rejects_singapore_without_workspace(self) -> None:
        """Given Singapore region, When workspace is absent, Then workspace blocks."""
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        result = self.api.start_transcription({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "region": "singapore",
            "workspaceId": "",
        })

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "workspaceId")
        self.assertEqual(result["code"], "workspace_missing")

    def test_start_transcription_rejects_missing_output_path_with_code(self) -> None:
        """Given media but no output path, When transcription starts, Then output_missing blocks."""
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        result = self.api.start_transcription({"mediaPath": str(media), "srtPath": "", "apiKey": "sk-test"})

        self.assertFalse(result["ok"])
        self.assertEqual(result["field"], "srtPath")
        self.assertEqual(result["code"], "output_missing")

    def test_launcher_returns_transcription_without_waiting_for_thumbnail_builder(self) -> None:
        from maw.thumbnail_jobs import ThumbnailCoordinator

        video = self.root / "video.mp4"
        video.write_bytes(b"fixture")
        result = TranscriptionResult(srt_path=self.root / "video.srt", json_path=self.root / "video.mosp", html_path=None)
        result.srt_path.write_text("subtitle", encoding="utf-8")
        result.json_path.write_text("{}", encoding="utf-8")
        request = TranscriptionRequest(media_path=video, srt_path=result.srt_path, generate_keyframes=True, generate_thumbnails=True)
        self.api.thumbnail_queue.coordinator = ThumbnailCoordinator(self.root / "jobs.sqlite3")
        started = threading.Event()

        def build(_path, *, cancel, **kwargs):
            started.set()
            cancel.wait(5)

        with mock.patch("maw.thumbnail_jobs.cleanup_base_cache"), mock.patch(
            "maw.gui_web.run_transcription", return_value=result
        ) as transcribe, mock.patch(
            "maw.thumbnail_jobs.build_base", side_effect=build
        ):
            try:
                self.assertEqual(self.api._transcribe_with_background_thumbnails(request), result)
                self.assertTrue(started.wait(3))
                self.assertTrue(self.api.thumbnail_queue.thread.is_alive())
                self.assertFalse(transcribe.call_args.args[0].generate_keyframes)
                self.assertFalse(transcribe.call_args.args[0].generate_thumbnails)
            finally:
                thread = self.api.thumbnail_queue.thread
                self.api.thumbnail_queue.close()
                if thread:
                    thread.join(5)

    def test_default_output_avoids_existing_srt_and_reports_rename(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        output = self.root / "clip.qwen-audio.srt"
        output.write_text("existing", encoding="utf-8")

        result = self.api.default_output({"mediaPath": str(media), "providerId": "qwen", "modelId": "qwen-audio-3.0-asr-flash-filetrans"})

        self.assertTrue(result["renamed"])
        self.assertEqual(result["path"], str(self.root / "clip.qwen-audio-1.srt"))
        self.assertEqual(result["filename"], "clip.qwen-audio.srt")

    def test_default_output_honours_output_subfolder_setting(self) -> None:
        """Given subfolder enabled, When previewing, Then the SRT preview lands in _maw."""
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        config = SimpleNamespace(output_subfolder=True, per_video_subfolder=False, attach_model_name=True)
        with mock.patch("maw.gui_workflow.effective_config", return_value=config):
            result = self.api.default_output({"mediaPath": str(media), "providerId": "qwen", "modelId": "qwen-audio-3.0-asr-flash-filetrans"})

        self.assertTrue(result["ok"])
        self.assertFalse(result["renamed"])
        self.assertEqual(_canonical_test_path(result["path"]), _canonical_test_path(self.root / "_maw" / "clip.qwen-audio.srt"))

    def test_default_output_honours_attach_model_name_setting(self) -> None:
        """Given model-name attachment disabled, When previewing, Then the SRT filename carries no tag."""
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")
        config = SimpleNamespace(output_subfolder=False, per_video_subfolder=False, attach_model_name=False)
        with mock.patch("maw.gui_workflow.effective_config", return_value=config):
            result = self.api.default_output({"mediaPath": str(media), "providerId": "qwen", "modelId": "qwen-audio-3.0-asr-flash-filetrans"})

        self.assertTrue(result["ok"])
        self.assertEqual(result["path"], str(self.root / "clip.srt"))

    def test_start_transcription_rechecks_output_collision_before_worker(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        output = self.root / "out.srt"
        output.write_text("existing", encoding="utf-8")
        result = TranscriptionResult(srt_path=self.root / "out-1.srt", json_path=self.root / "out-1.mosp", html_path=None)

        with mock.patch("maw.gui_web.run_transcription", return_value=result):
            started = self.api.start_transcription({"mediaPath": str(media), "srtPath": str(output), "apiKey": "sk-test"})
            self.assertTrue(started["ok"])
            self.assertTrue(started["outputRenamed"])
            self.assertEqual(started["outputPath"], str(self.root / "out-1.srt"))
            if self.api.worker:
                self.api.worker.join(timeout=1)

    def test_request_from_payload_test_run_overrides_manual_length_limit(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "region": "beijing",
            "lengthLimit": "30m",
            "testRun": True,
            "debugRaw": True,
            "guiLang": "en",
        }, self.env_path)

        self.assertEqual(request.length_limit, "2m")
        self.assertTrue(request.test_run,
            "testRun 载荷要进入请求，供画面缓存限长与日志说明使用")
        self.assertEqual(request.srt_path.name, "out-test.srt")
        self.assertEqual(request.ui_language, "en")
        self.assertTrue(request.debug_raw)

    def test_request_from_payload_without_test_run_uses_manual_length_limit(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "region": "beijing",
            "lengthLimit": "30m",
            "testRun": False,
        }, self.env_path)

        self.assertEqual(request.length_limit, "30m")
        self.assertFalse(request.test_run)

    def test_request_from_payload_carries_selected_audio_track(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "audioTrack": "2",
        }, self.env_path)

        self.assertEqual(request.audio_track, 2)

    def test_request_from_payload_carries_default_audio_track(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "audioTrack": "0",
            "defaultAudioTrack": "2",
        }, self.env_path)

        self.assertEqual(request.audio_track, 0)
        self.assertEqual(request.default_audio_track, 2)

    def test_request_from_payload_carries_only_valid_track_counts_for_guidance(self) -> None:
        media = self.root / 'clip.mp4'
        media.write_bytes(b'media')
        for value, expected in ((None, None), (3, 3), (1, 1), (True, None), (False, None), ('3', None), ('0', None), (-1, None)):
            request = _request_from_payload({
                'mediaPath': str(media), 'srtPath': str(self.root / 'out.srt'),
                'apiKey': 'sk-test', 'audioTrackCount': value,
            }, self.env_path)
            self.assertEqual(request.audio_track_count, expected)

    def test_request_from_payload_leaves_missing_default_disposition_for_cli_probe(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
        }, self.env_path)

        self.assertIsNone(request.default_audio_track)

    def test_request_from_payload_treats_empty_default_audio_track_as_missing(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "defaultAudioTrack": "",
        }, self.env_path)

        self.assertIsNone(request.default_audio_track)

    def test_request_from_payload_rejects_negative_audio_track(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")

        with self.assertRaises(PreflightError) as raised:
            _request_from_payload({
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-test",
                "audioTrack": -1,
            }, self.env_path)

        self.assertEqual(raised.exception.field, "audioTrack")
        self.assertEqual(raised.exception.code, "audio_track_invalid")

    def test_request_from_payload_rejects_negative_default_audio_track(self) -> None:
        media = self.root / "clip.mp4"
        media.write_bytes(b"media")

        with self.assertRaises(PreflightError) as raised:
            _request_from_payload({
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-test",
                "defaultAudioTrack": -1,
            }, self.env_path)

        self.assertEqual(raised.exception.field, "defaultAudioTrack")
        self.assertEqual(raised.exception.code, "audio_track_invalid")

    def test_request_from_payload_passes_segmentation_options(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        request = _request_from_payload({
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "maxLen": "14",
            "minLen": "3",
            "maxWords": "11",
            "minWords": "2",
            "gapSplit": "800",
        }, self.env_path)

        self.assertEqual(request.max_len, "14")
        self.assertEqual(request.min_len, "3")
        self.assertEqual(request.max_words, "11")
        self.assertEqual(request.min_words, "2")
        self.assertEqual(request.gap_split, "800")

    def test_batch_preset_keeps_stored_plan_digest_even_when_limits_differ(self) -> None:
        from maw.launcher_task_workflow import plan_digest

        media = self.root / "preset.mp3"
        media.write_bytes(b"media")
        for enabled, mode, count in [(False, "inherit", 0), (True, "custom", 15), (True, "inherit", 0)]:
            plan = {"enabled": True, "steps": [
                {"id": "translate", "enabled": True},
                {"id": "resegment", "enabled": enabled, "limitMode": mode, "maxChars": count,
                 "asrMaxLen": 18, "asrMaxWords": 13},
            ]}
            with (self.subTest(enabled=enabled, mode=mode),
                  mock.patch("maw.postprocess_pipeline._llm_provider_error", return_value=None),
                  mock.patch("maw.gui_web.snapshot_postprocess_llm_settings", return_value={})):
                request = _request_from_payload({
                    "mediaPath": str(media), "srtPath": str(self.root / "out.srt"),
                    "apiKey": "sk-test", "maxLen": "24", "maxWords": "10", "autoPostprocess": plan,
                }, self.env_path, batch=True)
                self.assertEqual(plan_digest(request.postprocess_plan), plan_digest(plan))

    def test_request_captures_live_transcription_limits_for_automatic_resegment(self) -> None:
        media = self.root / "capture.mp3"
        media.write_bytes(b"media")
        plan = {"enabled": True, "steps": [{"id": "resegment", "enabled": True,
                                           "asrMaxLen": 77, "asrMaxWords": 66}]}
        with mock.patch("maw.postprocess_pipeline._llm_provider_error", return_value=None), \
             mock.patch("maw.gui_web.snapshot_postprocess_llm_settings", return_value={}):
            request = _request_from_payload({
                "mediaPath": str(media), "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-test", "maxLen": "22", "maxWords": "10", "autoPostprocess": plan,
            }, self.env_path)
        actual = next(s for s in request.postprocess_plan["steps"] if s["id"] == "resegment")
        self.assertEqual((actual["limitMode"], actual["asrMaxLen"], actual["asrMaxWords"]), ("inherit", 22, 10))
        self.assertEqual(plan["steps"][0]["asrMaxLen"], 77)

    def test_reopen_single_task_with_inherited_limits_uses_the_recognized_project(self) -> None:
        from maw.launcher_task_workflow import plan_digest, resume_plan
        from maw.task_ledger import TaskUnavailable

        media = self.root / "preset.mp3"
        media.write_bytes(b"media")
        plan = {"enabled": True, "steps": [{"id": "resegment", "enabled": True,
                                           "limitMode": "inherit", "asrMaxLen": 18, "asrMaxWords": 13}]}
        with mock.patch("maw.gui_web.snapshot_postprocess_llm_settings", return_value={}), \
             mock.patch("maw.postprocess_pipeline._llm_provider_error", return_value=None):
            request = _request_from_payload({
                "mediaPath": str(media), "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-test", "maxLen": "24", "maxWords": "10", "autoPostprocess": plan,
            }, self.env_path)
        project = self.root / "recognized.mosp"
        project.write_text(json.dumps({"asr_limits": {"max_len": 24, "max_words": 10},
                            "segments": [{"text": "一句", "start": 0, "end": 1000}]}), encoding="utf-8")
        expected = plan_digest(request.postprocess_plan)
        self.assertNotEqual(plan_digest(plan), expected)
        self.assertEqual(resume_plan(plan, expected, project=project), request.postprocess_plan)
        self.assertEqual(plan["steps"][0]["asrMaxLen"], 18)
        with self.assertRaises(TaskUnavailable):
            resume_plan({**plan, "manualReview": True}, expected, project=project)

    def test_request_from_payload_rejects_invalid_segmentation_options(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        base = {
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
        }

        with self.assertRaises(PreflightError) as raised:
            _request_from_payload({**base, "maxLen": "2", "minLen": "3"}, self.env_path)

        self.assertEqual(raised.exception.field, "maxLen")
        self.assertEqual(raised.exception.code, "segmentation_invalid")

        with self.assertRaises(PreflightError) as raised:
            _request_from_payload({**base, "maxWords": "2", "minWords": "3"}, self.env_path)

        self.assertEqual(raised.exception.field, "maxWords")
        self.assertEqual(raised.exception.code, "segmentation_invalid")

    def test_request_from_payload_only_generates_html_when_requested(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        payload = {
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
        }

        self.assertFalse(_request_from_payload(payload, self.env_path).generate_html)
        self.assertTrue(_request_from_payload({**payload, "generateHtml": True}, self.env_path).generate_html)

    def test_request_from_payload_controls_spectral_generation(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        payload = {
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
        }

        self.assertFalse(_request_from_payload(payload, self.env_path).generate_spectral)
        self.assertTrue(
            _request_from_payload({**payload, "generateSpectral": True}, self.env_path).generate_spectral
        )

    def test_request_from_payload_controls_keyframe_generation(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        payload = {
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
        }

        self.assertTrue(_request_from_payload(payload, self.env_path).generate_keyframes,
            "旧载荷缺省该字段时按默认开启处理")
        self.assertFalse(
            _request_from_payload({**payload, "generateKeyframes": False}, self.env_path).generate_keyframes
        )

    def test_request_from_payload_controls_thumbnail_generation(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        payload = {
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
        }

        self.assertFalse(_request_from_payload(payload, self.env_path).generate_thumbnails,
            "旧载荷缺省该字段时按默认关闭处理")
        self.assertTrue(
            _request_from_payload({**payload, "generateThumbnails": True}, self.env_path).generate_thumbnails
        )
        self.assertFalse(
            _request_from_payload({**payload, "generateThumbnails": False}, self.env_path).generate_thumbnails
        )

    def test_request_from_payload_enables_speaker_colors_only_for_selected_model(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        base = {
            "providerId": "qwen",
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "region": "beijing",
            "speakerColors": True,
        }

        qwen = _request_from_payload(
            {**base, "modelId": "qwen3-asr-flash-filetrans"},
            self.env_path,
        )
        funasr = _request_from_payload(
            {**base, "modelId": "fun-asr"},
            self.env_path,
        )

        self.assertFalse(qwen.speaker_colors)
        self.assertTrue(funasr.speaker_colors)

    def test_request_from_payload_passes_qwen_audio_options_without_persisting_them(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        request = _request_from_payload({
            "providerId": "qwen",
            "modelId": "qwen-audio-3.0-asr-flash-filetrans",
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "region": "beijing",
            "qwenAudioContext": "产品名和专业术语",
            "qwenAudioHotwords": "张三\n李四,阿里云",
            "qwenAudioVocabularyId": "vocab-qwen-audio",
            "qwenAudioHotwordWeight": "50",
        }, self.env_path)

        self.assertEqual(request.qwen_audio_context, "产品名和专业术语")
        self.assertEqual(request.qwen_audio_hotwords, "张三\n李四,阿里云")
        self.assertEqual(request.qwen_audio_vocabulary_id, "vocab-qwen-audio")
        self.assertEqual(request.qwen_audio_hotword_weight, "50")

    def test_request_from_payload_passes_keep_dialect_only_for_qwen_audio_31(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        base = {
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "region": "beijing",
            "qwenKeepDialect": True,
        }
        request_31 = _request_from_payload({
            **base,
            "providerId": "qwen",
            "modelId": "qwen-audio-3.1-asr-flash-filetrans",
        }, self.env_path)
        request_30 = _request_from_payload({
            **base,
            "providerId": "qwen",
            "modelId": "qwen-audio-3.0-asr-flash-filetrans",
        }, self.env_path)

        self.assertTrue(request_31.qwen_keep_dialect)
        self.assertFalse(request_30.qwen_keep_dialect)

    def test_request_from_payload_builds_soniox_context(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        request = _request_from_payload({
            "providerId": "soniox",
            "modelId": "stt-async-v5",
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-soniox-test",
            "sonioxContextGeneral": "domain=Healthcare\ntopic=Diabetes management",
            "sonioxContextText": "A treatment consultation.",
            "sonioxContextTerms": "MRI\nAmoxicillin",
            "sonioxContextTranslationTerms": "MRI => 核磁共振",
        }, self.env_path)

        self.assertEqual(
            request.soniox_context,
            {
                "general": [
                    {"key": "domain", "value": "Healthcare"},
                    {"key": "topic", "value": "Diabetes management"},
                ],
                "text": "A treatment consultation.",
                "terms": ["MRI", "Amoxicillin"],
                "translation_terms": [{"source": "MRI", "target": "核磁共振"}],
            },
        )

    def test_request_from_payload_rejects_invalid_soniox_context(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        with self.assertRaises(PreflightError) as raised:
            _request_from_payload({
                "providerId": "soniox",
                "modelId": "stt-async-v5",
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-soniox-test",
                "sonioxContextGeneral": "not a key value pair",
            }, self.env_path)

        self.assertEqual(raised.exception.field, "sonioxContextGeneral")
        self.assertEqual(raised.exception.code, "soniox_context_invalid")

    def test_request_from_payload_passes_qwen_audio_hotword_file_mode(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")
        hotwords = self.root / "hotwords.txt"
        hotwords.write_text("张三\n阿里云\n", encoding="utf-8")
        request = _request_from_payload({
            "providerId": "qwen",
            "modelId": "qwen-audio-3.0-asr-flash-filetrans",
            "mediaPath": str(media),
            "srtPath": str(self.root / "out.srt"),
            "apiKey": "sk-test",
            "region": "beijing",
            "qwenAudioHotwordsMode": "file",
            "qwenAudioHotwordsFile": str(hotwords),
            "qwenAudioHotwords": "不会被使用",
        }, self.env_path)

        self.assertEqual(request.qwen_audio_hotwords_file, str(hotwords))
        self.assertEqual(request.qwen_audio_hotwords, "")

    def test_request_from_payload_rejects_missing_qwen_audio_hotword_file(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        with self.assertRaisesRegex(PreflightError, "\\.txt"):
            _request_from_payload({
                "providerId": "qwen",
                "modelId": "qwen-audio-3.0-asr-flash-filetrans",
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-test",
                "region": "beijing",
                "qwenAudioHotwordsMode": "file",
                "qwenAudioHotwordsFile": str(self.root / "missing.txt"),
            }, self.env_path)

    def test_read_hotword_file_returns_utf8_text(self) -> None:
        hotwords = self.root / "hotwords.txt"
        hotwords.write_text("张三\n阿里云\n", encoding="utf-8")

        result = self.api.read_hotword_file({"path": str(hotwords)})

        self.assertTrue(result["ok"])
        self.assertEqual(result["path"], str(hotwords))
        self.assertEqual(result["text"], "张三\n阿里云\n")

    def test_request_from_payload_rejects_qwen_audio_context_over_400_characters(self) -> None:
        media = self.root / "clip.mp3"
        media.write_bytes(b"media")

        with self.assertRaisesRegex(PreflightError, "400"):
            _request_from_payload({
                "providerId": "qwen",
                "modelId": "qwen-audio-3.0-asr-flash-filetrans",
                "mediaPath": str(media),
                "srtPath": str(self.root / "out.srt"),
                "apiKey": "sk-test",
                "region": "beijing",
                "qwenAudioContext": "x" * 401,
            }, self.env_path)

    def test_event_pump_batches_events_and_preserves_order(self) -> None:
        pump = EventPump(window_getter=lambda: self.window)
        pump.enqueue({"type": "log", "message": "one"})
        pump.enqueue({"type": "log", "message": "two"})

        pump.flush()

        self.assertEqual(len(self.window.scripts), 1)
        self.assertIn("dispatchEvent(new CustomEvent('maw:backend-events'", self.window.scripts[0])
        self.assertLess(self.window.scripts[0].index("one"), self.window.scripts[0].index("two"))

    def test_ffprobe_start_failure_is_recognised_from_child_output(self) -> None:
        self.assertTrue(_is_ffprobe_start_failure([
            "subprocess.CalledProcessError: Command ['ffprobe', ...]",
            "returned non-zero exit status 3221225794.",
        ]))
        self.assertFalse(_is_ffprobe_start_failure([
            "subprocess.CalledProcessError: Command ['ffprobe', ...]",
            "returned non-zero exit status 1.",
        ]))

    def test_missing_ffmpeg_is_recognised_from_friendly_and_legacy_output(self) -> None:
        self.assertTrue(_is_ffmpeg_missing_failure([
            "错误：找不到 FFmpeg / FFprobe。请下载不带 lite 的完整 MAW。",
        ]))
        self.assertTrue(_is_ffmpeg_missing_failure([
            "File maw/asr/common.py, line 83, in get_duration_sec",
            "FileNotFoundError: [WinError 2] 系统找不到指定的文件。",
        ]))
        self.assertFalse(_is_ffmpeg_missing_failure([
            "FileNotFoundError: [WinError 2] input.mp3",
        ]))

    def test_ffmpeg_start_failure_is_recognised_from_child_output(self) -> None:
        self.assertTrue(_is_ffmpeg_start_failure([
            "Traceback: Command ['ffmpeg', '-i', 'clip.mp4']",
            "returned non-zero exit status 3221225794.",
        ]))
        self.assertFalse(_is_ffmpeg_start_failure([
            "Command ['ffmpeg', ...]",
            "returned non-zero exit status 1.",
        ]))

    def test_launcher_shutdown_stops_event_delivery_before_cancelling_tasks(self) -> None:
        def cancel_and_flush() -> None:
            self.api._emit({"type": "log", "message": "cancelled"})
            self.api.pump.flush()

        self.api._emit({"type": "log", "message": "queued"})
        with mock.patch.object(self.api, "cancel_recording_review", side_effect=cancel_and_flush):
            self.api.shutdown()

        self.api.pump.start()
        self.api._emit({"type": "log", "message": "late event"})
        self.api.pump.flush()

        self.assertEqual(self.window.scripts, [])
        self.assertIsNone(self.api.pump.thread)

    def test_event_pump_skips_delivery_if_window_lookup_overlaps_shutdown(self) -> None:
        def close_during_lookup() -> FakeWindow:
            pump.shutdown()
            return self.window

        pump = EventPump(window_getter=close_during_lookup)
        pump.enqueue({"type": "log", "message": "queued"})

        pump.flush()

        self.assertEqual(self.window.scripts, [])

    def test_worker_emits_done_with_json_when_optional_html_is_missing(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.wav",
            srt_path=self.root / "clip.srt",
        )
        result = TranscriptionResult(
            srt_path=self.root / "clip.srt",
            json_path=self.root / "clip.json",
            html_path=None,
        )

        with mock.patch("maw.gui_web.run_transcription", return_value=result):
            self.api._worker_main(request, threading.Event())

        self.assertEqual(self.api.result, result)
        self.assertTrue(self.window.scripts)
        event_script = self.window.scripts[-1]
        self.assertIn('"type": "done"', event_script)
        self.assertIn(str(result.json_path).replace("\\", "\\\\"), event_script)
        self.assertIn('"htmlPath": ""', event_script)
        self.assertIn('"rawPath": ""', event_script)

    def test_worker_emits_retryable_error_for_ffprobe_start_failure(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.wav",
            srt_path=self.root / "clip.srt",
        )

        def fail_with_ffprobe_output(*_args: object, **kwargs: object) -> None:
            callback = kwargs["on_event"]
            assert callable(callback)
            callback("subprocess.CalledProcessError: Command ['ffprobe', ...]")
            callback("returned non-zero exit status 3221225794.")
            raise TranscriptionProcessError(1)

        with mock.patch("maw.gui_web.run_transcription", side_effect=fail_with_ffprobe_output):
            self.api._worker_main(request, threading.Event())

        self.assertTrue(self.window.scripts)
        event_script = self.window.scripts[-1]
        self.assertIn('"code": "ffprobe_start_failed"', event_script)
        self.assertIn('"detail": "Transcription failed with exit code 1"', event_script)

    def test_worker_emits_specific_error_when_ffmpeg_is_missing(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.wav",
            srt_path=self.root / "clip.srt",
        )

        def fail_without_ffmpeg(*_args: object, **kwargs: object) -> None:
            callback = kwargs["on_event"]
            assert callable(callback)
            callback("错误：找不到 FFmpeg / FFprobe。请下载不带 lite 的完整 MAW。")
            raise TranscriptionProcessError(1)

        with mock.patch("maw.gui_web.run_transcription", side_effect=fail_without_ffmpeg):
            self.api._worker_main(request, threading.Event())

        self.assertTrue(self.window.scripts)
        self.assertIn('"code": "ffmpeg_missing"', self.window.scripts[-1])

    def test_worker_emits_cancellation_error_for_cancelled_transcription(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.wav",
            srt_path=self.root / "clip.srt",
        )

        with mock.patch("maw.gui_web.run_transcription", side_effect=TranscriptionCancelledError()):
            self.api._worker_main(request, threading.Event())

        self.assertTrue(self.window.scripts)
        event_script = self.window.scripts[-1]
        self.assertIn('"type": "error"', event_script)
        self.assertIn('"code": "transcription_cancelled"', event_script)
        self.assertNotIn('"code": "transcription_failed"', event_script)

    def test_worker_reports_intermediate_creation_failure_before_first_step(self) -> None:
        import errno
        from maw.file_errors import IntermediateFileError
        request = TranscriptionRequest(
            media_path=self.root / "clip.wav", srt_path=self.root / "clip.srt",
            postprocess_plan={"enabled": True},
        )
        result = TranscriptionResult(self.root / "clip.srt", self.root / "clip.mosp", None)
        failure = IntermediateFileError(OSError(errno.ENAMETOOLONG, "File name too long"))
        with (
            mock.patch("maw.gui_web.run_transcription", return_value=result),
            mock.patch("maw.gui_web.run_postprocess_pipeline", side_effect=failure),
        ):
            self.api._worker_main(request, threading.Event())
        event_script = self.window.scripts[-1]
        self.assertIn('"code": "intermediate_path_too_long"', event_script)
        self.assertIn('"canRetry": false', event_script)
        self.assertIn('"originalSrtPath":', event_script)
        self.assertIn('"errorContext":', event_script)
        self.assertIs(self.api.result, result)

    def test_worker_stage_order_during_local_load_alignment_and_cloud_upload(self) -> None:
        from maw.gui_web import _transcription_stage

        for provider, line, stage in (
            ("local", "转写开始: 2026-01-01", "server"),
            ("local", "[local] loading FireRedASR2-CTC: model", "server"),
            ("local", "[local] FireRedASR2-CTC 正在识别：audio.wav", "asr"),
            ("local", "字词时间码对齐开始：model", "align"),
            ("local", "[waveform] 未生成可用波形缓存", "waveform_skipped"),
            ("soniox", "[soniox] 上传文件: audio.wav", "upload"),
            ("soniox", "[soniox] 任务状态: queued", "queued"),
            ("soniox", "[soniox] 任务状态: processing", "asr"),
        ):
            with self.subTest(line=line):
                self.assertEqual(_transcription_stage(line, provider), stage)

    def test_worker_emits_scoped_transcription_stages_without_provider_output(self) -> None:
        request = TranscriptionRequest(media_path=self.root / "demo.mp4", srt_path=self.root / "out.srt",
                                       generate_keyframes=False)
        events = []

        def transcribe(_request, *, on_event, **kwargs):
            for line in ("[媒体] 正在准备输入媒体: demo.mp4", "[filetrans] 本地媒体准备完成，开始连接云端...",
                         "转写开始: 2026-01-01", "[upload] bucket=private", "[filetrans] 任务已提交: task_id=private",
                         "[filetrans] 任务状态: RUNNING", "[filetrans] 任务状态: RUNNING",
                         "[解析] 正在整理字幕", "[waveform] 正在生成波形缓存...",
                         "[reapeaks] 正在生成波形和频谱缓存", "[输出] 正在写入工程文件..."):
                on_event(line)
            raise RuntimeError("stop fixture")

        with mock.patch.object(self.api, "_emit", side_effect=events.append), mock.patch(
            "maw.gui_web.run_transcription", side_effect=transcribe
        ):
            self.api._worker_main(request, threading.Event())
        stages = [event for event in events if event["type"] == "transcription_stage"]
        self.assertEqual([event["stage"] for event in stages],
                         ["prepare", "server", "upload", "queued", "asr", "parse", "waveform", "write"])
        self.assertEqual(len({event["runId"] for event in stages}), 1)
        self.assertNotIn("private", str(stages))
        self.assertFalse(stages[0]["frames"])
        self.assertEqual(events[-1]["type"], "error")

    def test_worker_reports_long_path_from_transcription_subprocess(self) -> None:
        request = TranscriptionRequest(media_path=self.root / "clip.wav", srt_path=self.root / "clip.srt")
        failure = TranscriptionProcessError(1, ["OSError: [WinError 206] filename too long"])
        with mock.patch("maw.gui_web.run_transcription", side_effect=failure):
            self.api._worker_main(request, threading.Event())
        self.assertIn('"code": "file_path_too_long"', self.window.scripts[-1])

    def test_long_path_events_never_offer_retry_with_stale_paths(self) -> None:
        self.api._emit({
            "type": "error", "code": "intermediate_path_too_long",
            "detail": "source must be renamed", "canRetry": True,
        })
        self.api.pump.flush()
        self.assertIn('"canRetry": false', self.window.scripts[-1])

    def test_resume_alignment_uses_saved_asr_then_continues_the_original_plan(self) -> None:
        original = TranscriptionResult(self.root / "raw.srt", self.root / "raw.mosp", None)
        aligned = TranscriptionResult(self.root / "aligned.srt", self.root / "aligned.mosp", None)
        media = self.root / "clip.wav"
        for path in (original.srt_path, original.json_path, aligned.srt_path, aligned.json_path, media):
            path.write_bytes(b"unchanged")
        request = TranscriptionRequest(media, original.srt_path, engine="moss", alignment_model="aligner",
                                       postprocess_plan={"enabled": True})
        output = SimpleNamespace(srt_path=aligned.srt_path, project_path=aligned.json_path, run_directory=self.root,
                                 translated_srt_path=None, media_path=None)
        with (
            mock.patch.object(self.api, "_transcribe_with_background_thumbnails", return_value=original) as asr,
            mock.patch.object(self.api, "_align_transcription_result", side_effect=[LocalRuntimeError("offline"), aligned]) as align,
            mock.patch("maw.gui_web.run_postprocess_pipeline", return_value=output) as postprocess,
            mock.patch.object(self.api.pump, "start"), mock.patch.object(self.api.pump, "flush"),
            mock.patch.object(self.api, "_emit") as emit,
        ):
            self.api._worker_main(request, threading.Event())
            self.assertIs(self.api.result, original)
            failure = next(call.args[0] for call in emit.call_args_list if call.args[0]["type"] == "error")
            self.assertEqual((failure["failedStep"], failure["canRetry"]), ("alignment", True))
            stages = [call.args[0] for call in emit.call_args_list if call.args[0]["type"] == "transcription_stage"]
            self.assertEqual([event["stage"] for event in stages], ["prepare", "align"])
            self.assertEqual(stages[0]["runId"], stages[1]["runId"])
            self.assertEqual(failure["originalProjectPath"], str(original.json_path))
            postprocess.assert_not_called()
            original.json_path.rename(self.root / "moved.mosp")
            missing = self.api.retry_postprocess()
            self.assertEqual((missing["ok"], missing["code"], missing["canRetry"]), (False, "json_not_found", False))
            (self.root / "moved.mosp").rename(original.json_path)
            original.srt_path.rename(self.root / "moved.srt")
            self.assertFalse(self.api.retry_postprocess()["ok"])
            (self.root / "moved.srt").rename(original.srt_path)
            with mock.patch.object(self.api, "local_runtime_worker") as busy, mock.patch("maw.gui_web.threading.Thread") as blocked:
                busy.is_alive.return_value = True
                self.assertFalse(self.api.retry_postprocess()["ok"])
                blocked.assert_not_called()
                self.assertIs(self.api.result, original)
                self.assertIsNotNone(self.api.alignment_retry_request)
            with mock.patch("maw.gui_web.threading.Thread") as thread:
                self.assertTrue(self.api.retry_postprocess()["ok"])
                target = thread.call_args.kwargs
                target["target"](*target["args"])
            asr.assert_called_once()
            self.assertEqual(align.call_count, 2)
            self.assertIs(align.call_args.args[1], original)
            self.assertEqual(postprocess.call_args.kwargs["project_path"], aligned.json_path)
            self.assertEqual(postprocess.call_args.kwargs["srt_path"], aligned.srt_path)
            self.assertEqual(original.srt_path.read_bytes(), b"unchanged")
            self.assertEqual(original.json_path.read_bytes(), b"unchanged")
            self.assertTrue(any(call.args[0]["type"] == "done" for call in emit.call_args_list))
            self.assertIsNone(self.api.alignment_retry_request)

    def test_stopping_after_alignment_returns_success_does_not_publish_or_continue(self) -> None:
        original = TranscriptionResult(self.root / "raw.srt", self.root / "raw.mosp", None)
        aligned = TranscriptionResult(self.root / "aligned.srt", self.root / "aligned.mosp", None)
        for plan in (None, {"enabled": True}):
            with self.subTest(plan=plan):
                request = TranscriptionRequest(self.root / "clip.wav", original.srt_path, engine="moss",
                                               alignment_model="aligner", postprocess_plan=plan)
                cancel = threading.Event()

                def stop_during_alignment(*_args):
                    cancel.set()
                    return aligned

                with (
                    mock.patch.object(self.api, "_align_transcription_result", side_effect=stop_during_alignment),
                    mock.patch("maw.gui_web.run_postprocess_pipeline") as postprocess,
                    mock.patch.object(self.api, "_emit") as emit,
                ):
                    self.api._finish_saved_transcription(request, original, cancel)
                postprocess.assert_not_called()
                self.assertIs(self.api.result, original)
                events = [call.args[0] for call in emit.call_args_list]
                self.assertEqual([event["type"] for event in events], ["error"])
                self.assertEqual(events[-1]["code"], "transcription_cancelled")
                self.assertEqual(events[-1]["originalProjectPath"], str(original.json_path))
                self.assertEqual(events[-1]["originalSrtPath"], str(original.srt_path))

    def test_retried_moss_alignment_writes_only_the_successful_pair(self) -> None:
        from contextlib import redirect_stdout
        from io import StringIO

        from maw import local_runtime_worker
        from maw.output_naming import operation_suffix
        from maw.timestamp_alignment import TimedToken

        def run_worker(command, *, on_line, **_kwargs):
            # Exercise the real command/argument/report boundary, without loading a model.
            with redirect_stdout(StringIO()) as stdout, mock.patch.object(local_runtime_worker, "configure_utf8_stdio"):
                self.assertEqual(local_runtime_worker.main(command[2:]), 0)
            for line in stdout.getvalue().splitlines():
                on_line(line)

        for managed in (False, True):
            with self.subTest(managed=managed):
                folder = self.root / ("managed" if managed else "in-process")
                folder.mkdir()
                media = folder / "clip.wav"
                media.write_bytes(b"audio")
                original = TranscriptionResult(folder / "raw.srt", folder / "raw.mosp", None)
                original.srt_path.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
                original.json_path.write_text('{"segments":[{"start":0,"end":1000,"text":"你好"}]}', encoding="utf-8")
                if managed:
                    for suffix in (".srt", ".mosp"):
                        (folder / f"raw{operation_suffix('timestamps')}{suffix}").write_bytes(b"prior result")
                existing = {p: p.read_bytes() for p in folder.iterdir()}
                request = TranscriptionRequest(media, original.srt_path, engine="moss",
                                               alignment_model="qwen3-forced-aligner-0.6b")
                status = SimpleNamespace(ready=managed, python_path=sys.executable)
                with (
                    mock.patch.object(self.api, "_local_runtime_status", return_value=status),
                    mock.patch("maw.local_runtime.managed_runtime_status", return_value=status),
                    mock.patch("maw.local_runtime._run_process", side_effect=run_worker) as worker,
                    mock.patch("maw.timestamp_alignment.create_alignment_backend") as backend,
                    mock.patch("maw.timestamp_alignment._extract_audio_span"),
                    mock.patch.object(self.api.pump, "start"), mock.patch.object(self.api.pump, "flush"),
                    mock.patch.object(self.api, "_emit") as emit,
                    mock.patch("maw.gui_web.threading.Thread") as thread,
                ):
                    thread.return_value.is_alive.return_value = False
                    backend.return_value.align.side_effect = [
                        [], [TimedToken("你", 0, 500)], [TimedToken("你", 0, 500), TimedToken("好", 500, 1000)],
                    ]
                    self.api._finish_saved_transcription(request, original, threading.Event())
                    for _ in range(2):
                        failure = emit.call_args.args[0]
                        self.assertEqual(failure["code"], "alignment_failed")
                        self.assertTrue(failure["canRetry"])
                        self.assertIs(self.api.result, original)
                        self.assertEqual(set(folder.iterdir()), set(existing))
                        self.assertTrue(self.api.retry_postprocess()["ok"])
                        target = thread.call_args.kwargs
                        target["target"](*target["args"])

                self.assertEqual(worker.call_count, 3 if managed else 0)
                self.assertEqual(emit.call_args.args[0]["type"], "done")
                result = self.api.result
                # Windows TEMP can use an 8.3 alias while the reported paths are resolved.
                created = set(folder.iterdir()) - set(existing)
                self.assertEqual(len(created), 2)
                self.assertEqual({p.name for p in created}, {result.srt_path.name, result.json_path.name})
                self.assertEqual((result.srt_path.suffix, result.json_path.suffix), (".srt", ".mosp"))
                self.assertFalse(result.srt_path.samefile(result.json_path))
                for output in (result.srt_path, result.json_path):
                    self.assertTrue((folder / output.name).samefile(output))
                self.assertEqual([i["text"] for i in get_main_track(read_project(result.json_path))["segments"][0]["items"]], ["你", "好"])
                for path, content in existing.items():
                    self.assertEqual(path.read_bytes(), content)

    def test_retry_alignment_after_srt_write_failure_does_not_leave_orphan_or_overwrite_existing(self) -> None:
        from contextlib import redirect_stdout
        from io import StringIO
        from maw import local_runtime_worker, postprocess_io
        from maw.file_errors import FileWriteError
        from maw.output_naming import operation_suffix
        from maw.timestamp_alignment import TimedToken

        def run_worker(command, *, on_line, **_kwargs):
            with redirect_stdout(StringIO()) as stdout, mock.patch.object(local_runtime_worker, "configure_utf8_stdio"):
                try:
                    self.assertEqual(local_runtime_worker.main(command[2:]), 0)
                except OSError as error:  # Mirror the real child failure boundary.
                    raise LocalRuntimeError(str(error)) from error
            for line in stdout.getvalue().splitlines():
                on_line(line)

        for managed in (False, True):
            with self.subTest(managed=managed):
                folder = self.root / ("managed-disk" if managed else "local-disk")
                folder.mkdir()
                media = folder / "clip.wav"
                media.write_bytes(b"audio")
                original = TranscriptionResult(folder / "raw.srt", folder / "raw.mosp", None)
                original.srt_path.write_text("1\n00:00:00,000 --> 00:00:01,000\n你好\n", encoding="utf-8")
                original.json_path.write_text('{"segments":[{"start":0,"end":1000,"text":"你好"}]}', encoding="utf-8")
                # Only MOSP already exists: both new outputs must use -2,
                # never leave the pre-existing unpaired file overwritten.
                (folder / f"raw{operation_suffix('timestamps')}.mosp").write_bytes(b"prior result")
                existing = {path: path.read_bytes() for path in folder.iterdir()}
                request = TranscriptionRequest(media, original.srt_path, engine="moss", alignment_model="qwen3-forced-aligner-0.6b")
                status = SimpleNamespace(ready=managed, python_path=sys.executable)
                real_write = postprocess_io._atomic_write
                failed = False

                def fail_second_once(path, text):
                    nonlocal failed
                    if path.suffix == ".srt" and not failed:
                        failed = True
                        raise FileWriteError(OSError("injected SRT disk failure"))
                    return real_write(path, text)

                with (
                    mock.patch.object(self.api, "_local_runtime_status", return_value=status),
                    mock.patch("maw.local_runtime.managed_runtime_status", return_value=status),
                    mock.patch("maw.local_runtime._run_process", side_effect=run_worker) as worker,
                    mock.patch("maw.timestamp_alignment.create_alignment_backend") as backend,
                    mock.patch("maw.timestamp_alignment._extract_audio_span"),
                    mock.patch.object(postprocess_io, "_atomic_write", side_effect=fail_second_once),
                    mock.patch.object(self.api.pump, "start"), mock.patch.object(self.api.pump, "flush"),
                    mock.patch.object(self.api, "_emit") as emit,
                    mock.patch("maw.gui_web.threading.Thread") as thread,
                ):
                    thread.return_value.is_alive.return_value = False
                    backend.return_value.align.return_value = [TimedToken("你", 0, 500), TimedToken("好", 500, 1000)]
                    self.api._finish_saved_transcription(request, original, threading.Event())
                    failure = emit.call_args.args[0]
                    self.assertTrue(failure["canRetry"])
                    self.assertEqual(failure["code"], "file_write_failed")
                    self.assertEqual(failure["originalProjectPath"], str(original.json_path))
                    self.assertIs(self.api.result, original)
                    self.assertEqual({path: path.read_bytes() for path in folder.iterdir()}, existing)
                    self.assertTrue(self.api.retry_postprocess()["ok"])
                    target = thread.call_args.kwargs
                    target["target"](*target["args"])
                self.assertEqual(worker.call_count, 2 if managed else 0)
                self.assertEqual(emit.call_args.args[0]["type"], "done")
                result = self.api.result
                self.assertEqual(result.srt_path.stem, result.json_path.stem)
                self.assertTrue(result.srt_path.stem.endswith("-2"))
                self.assertEqual({path.name for path in folder.iterdir() if path not in existing},
                                 {result.srt_path.name, result.json_path.name})
                for path, content in existing.items():
                    self.assertEqual(path.read_bytes(), content)

    def test_partial_alignment_publication_disables_retry_but_keeps_original_project(self) -> None:
        from maw.file_errors import FileWriteError
        from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH
        original = TranscriptionResult(self.root / "raw.srt", self.root / "raw.mosp", None)
        for path in (original.srt_path, original.json_path):
            path.write_bytes(b"original")
        request = TranscriptionRequest(self.root / "clip.wav", original.srt_path, engine="moss", alignment_model="aligner")
        wrapped = FileWriteError(OSError(ARTIFACT_PAIR_PARTIAL_PUBLISH))
        for error in (wrapped, LocalRuntimeError(str(wrapped))):
            with (
                self.subTest(error=type(error).__name__),
                mock.patch.object(self.api, "_align_transcription_result", side_effect=error),
                mock.patch.object(self.api.pump, "flush"), mock.patch.object(self.api, "_emit") as emit,
            ):
                self.api._finish_saved_transcription(request, original, threading.Event())
                failure = emit.call_args.args[0]
                self.assertFalse(failure["canRetry"])
                self.assertEqual(failure["code"], "alignment_output_incomplete")
                self.assertIn(ARTIFACT_PAIR_PARTIAL_PUBLISH, failure["detail"])
                self.assertEqual(failure["originalProjectPath"], str(original.json_path))
                self.assertIsNone(self.api.alignment_retry_request)
                self.assertIs(self.api.result, original)

    def test_worker_keeps_asr_when_alignment_artifacts_contain_only_failed_segments(self) -> None:
        original = TranscriptionResult(self.root / "raw.srt", self.root / "raw.mosp", None)
        aligned = TranscriptionResult(self.root / "aligned.srt", self.root / "aligned.mosp", None)
        for path in (original.srt_path, original.json_path, aligned.srt_path, aligned.json_path):
            path.write_bytes(b"original" if path in (original.srt_path, original.json_path) else b"aligned")
        request = TranscriptionRequest(self.root / "clip.wav", original.srt_path, engine="moss",
                                       alignment_model="aligner", postprocess_plan={"enabled": True})
        report = {"artifact": {"projectPath": str(aligned.json_path), "srtPath": str(aligned.srt_path)},
                  "report": {"alignedSegments": 0, "skippedSegments": 0, "failedSegments": 3}}
        with (
            mock.patch.object(self.api, "_local_runtime_status", return_value=SimpleNamespace(ready=True)),
            mock.patch("maw.gui_web.run_timestamp_alignment_in_runtime", return_value=report),
            mock.patch("maw.gui_web.run_postprocess_pipeline") as postprocess,
            mock.patch.object(self.api, "_emit") as emit,
        ):
            self.api._finish_saved_transcription(request, original, threading.Event())
        postprocess.assert_not_called()
        self.assertIs(self.api.result, original)
        events = [call.args[0] for call in emit.call_args_list]
        self.assertFalse(any(event["type"] == "done" for event in events))
        failure = events[-1]
        self.assertEqual(failure["code"], "alignment_failed")
        self.assertEqual(failure["failedStep"], "alignment")
        self.assertTrue(failure["canRetry"])
        self.assertEqual(failure["originalProjectPath"], str(original.json_path))
        self.assertEqual(original.json_path.read_bytes(), b"original")

    def test_worker_exposes_retry_and_original_transcription_for_provider_failure(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.wav",
            srt_path=self.root / "clip.srt",
            postprocess_plan={"enabled": True},
            postprocess_llm_settings={"deepseek": {"apiKey": "key", "baseUrl": "https://example.test", "model": "model", "verified": "1"}},
        )
        result = TranscriptionResult(
            srt_path=self.root / "clip.srt",
            json_path=self.root / "clip.mosp",
            html_path=None,
        )
        failure = PostprocessPipelineError(
            "处理步骤 translate 失败：LLM provider returned HTTP 400: invalid request. This is a provider response, not a network outage.",
            run_directory=self.root / "MAW-Postprocess" / "run",
            failed_index=0,
            current_project=result.json_path,
            current_srt=result.srt_path,
            completed_steps=(),
            failed_step="translate",
            cause=LlmClientError(
                "LLM provider returned HTTP 400: invalid request. This is a provider response, not a network outage.",
                category="provider_response",
                status_code=400,
                diagnostic="invalid request",
            ),
        )

        with (
            mock.patch("maw.gui_web.run_transcription", return_value=result),
            mock.patch("maw.gui_web.run_postprocess_pipeline", side_effect=failure),
        ):
            self.api._worker_main(request, threading.Event())

        self.assertTrue(self.window.scripts)
        event_script = self.window.scripts[-1]
        self.assertIn('"code": "postprocess_provider_response"', event_script)
        self.assertIn('"canRetry": true', event_script)
        self.assertIn('"failedStep": "translate"', event_script)
        self.assertIn('"httpStatus": 400', event_script)
        self.assertIn(str(result.json_path).replace("\\", "\\\\"), event_script)
        self.assertIn(str(result.srt_path).replace("\\", "\\\\"), event_script)

    def test_worker_emits_retryable_error_for_ffmpeg_start_failure(self) -> None:
        request = TranscriptionRequest(
            media_path=self.root / "clip.mp4",
            srt_path=self.root / "clip.srt",
        )

        def fail_with_ffmpeg_output(*_args: object, **kwargs: object) -> None:
            callback = kwargs["on_event"]
            assert callable(callback)
            callback("Traceback: Command ['ffmpeg', '-i', 'clip.mp4']")
            callback("returned non-zero exit status 3221225794.")
            raise TranscriptionProcessError(1)

        with mock.patch("maw.gui_web.run_transcription", side_effect=fail_with_ffmpeg_output):
            self.api._worker_main(request, threading.Event())

        self.assertTrue(self.window.scripts)
        event_script = self.window.scripts[-1]
        self.assertIn('"code": "ffmpeg_start_failed"', event_script)
        self.assertIn('"detail": "Transcription failed with exit code 1"', event_script)

    def test_route_dropped_path_routes_json_media_and_hotword_file(self) -> None:
        """Given dropped paths, When routed, Then event type mirrors launcher drop behavior."""
        media = _route_dropped_path(r"D:\Videos\clip.MP4")
        project = _route_dropped_path(r"D:\Videos\clip.json")
        mosp_project = _route_dropped_path(r"D:\Videos\clip.mosp")
        subtitle = _route_dropped_path(r"D:\Videos\clip.srt")
        hotwords = _route_dropped_path(r"D:\Videos\clip.txt")
        ffconcat = _route_dropped_path(r"D:\Videos\clip.ffconcat")

        self.assertEqual(media, {"type": "dropMedia", "path": r"D:\Videos\clip.MP4"})
        self.assertEqual(project, {"type": "dropJson", "path": r"D:\Videos\clip.json"})
        self.assertEqual(mosp_project, {"type": "dropJson", "path": r"D:\Videos\clip.mosp"})
        self.assertEqual(subtitle, {"type": "dropSubtitle", "path": r"D:\Videos\clip.srt"})
        self.assertEqual(hotwords, {"type": "dropHotwordFile", "path": r"D:\Videos\clip.txt"})
        self.assertEqual(ffconcat, {"type": "dropFfconcat", "path": r"D:\Videos\clip.ffconcat"})

    def test_native_drop_keeps_actual_target_and_batch_size(self) -> None:
        """Native pywebview events must preserve MOSP routing facts for the real listener."""
        self.api.handle_drop_paths(
            [r"D:\Videos\incoming.mosp", r"D:\Videos\other.wav"],
            file_count=2,
            target_id="mediaPath",
        )
        self.assertTrue(self.window.scripts)
        payload = self.window.scripts[-1]
        self.assertIn('"fileCount": 2', payload)
        self.assertIn('"targetId": "mediaPath"', payload)
        self.assertIn('"type": "dropMedia"', payload)

    def test_native_media_batch_preserves_redesigned_queue(self) -> None:
        self.api.handle_drop_paths(
            [r"D:\Videos\first.wav", r"D:\Videos\second.mp4"],
        )
        payload = self.window.scripts[-1]
        self.assertIn('"type": "dropMediaBatch"', payload)
        self.assertIn("first.wav", payload)
        self.assertIn("second.mp4", payload)

    def test_native_targeted_media_drop_keeps_facts_without_generic_batch(self) -> None:
        self.api.handle_drop_paths(
            [r"D:\Videos\first.wav", r"D:\Videos\second.mp4"],
            file_count=2,
            target_id="mediaPath",
        )
        payload = self.window.scripts[-1]
        self.assertNotIn('"type": "dropMediaBatch"', payload)
        self.assertIn('"type": "dropMedia"', payload)
        self.assertIn('"fileCount": 2', payload)
        self.assertIn('"targetId": "mediaPath"', payload)


@final
class LauncherLogSinkTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.env_path = self.root / ".env"
        _ = self.env_path.write_text("", encoding="utf-8")
        self.paths = LauncherPaths(root=self.root, env_path=self.env_path, launcher_html=self.root / "launcher.html")
        self.window = FakeWindow()

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_emit_forwards_events_to_log_sink(self) -> None:
        sink = _FakeLogSink()
        api = LauncherApi(paths=self.paths, window_getter=lambda: self.window, log_sink=sink)
        api._emit({"type": "log", "message": "hello"})
        api._emit({"type": "error", "code": "transcription_failed", "detail": "boom"})
        self.assertEqual(sink.events[0], {"type": "log", "message": "hello"})
        context = sink.events[1]["errorContext"]
        self.assertIn("occurredAt", context)
        self.assertIn("version", context)
        self.assertEqual(sink.events[1], {"type": "error", "code": "transcription_failed", "detail": "boom", "errorContext": context})

    def test_emit_without_sink_does_not_crash(self) -> None:
        api = LauncherApi(paths=self.paths, window_getter=lambda: self.window)
        api._emit({"type": "log", "message": "hello"})

    def test_shutdown_closes_log_sink(self) -> None:
        sink = _FakeLogSink()
        api = LauncherApi(paths=self.paths, window_getter=lambda: self.window, log_sink=sink)
        api.shutdown()
        self.assertTrue(sink.closed)

    def test_shutdown_flushes_partial_stdio_line_before_closing_sink(self) -> None:
        directory = self.root / "logs"
        sink = LocalLogSink(directory=directory)
        api = LauncherApi(paths=self.paths, window_getter=lambda: self.window, log_sink=sink)
        writer = TeeWriter(sink, None, label="stdout")
        writer.write("tail")

        with mock.patch.object(sys, "stdout", writer):
            api.shutdown()

        log_files = list(directory.glob("maw-*.log"))
        self.assertEqual(len(log_files), 1)
        self.assertIn("tail", log_files[0].read_text(encoding="utf-8"))

    def test_open_log_folder_creates_directory_and_opens_it(self) -> None:
        directory = self.root / "logs"
        api = LauncherApi(
            paths=self.paths,
            window_getter=lambda: self.window,
            log_sink=LocalLogSink(directory=directory),
        )
        with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as opener:
            result = api.open_log_folder()
        self.assertEqual(result, {"ok": True})
        self.assertTrue(directory.is_dir())
        opener.assert_called_once_with(directory)


class _FakeLogSink:
    def __init__(self) -> None:
        self.events: list[dict[str, object]] = []
        self.closed = False

    def append(self, event: Mapping[str, object]) -> None:
        self.events.append(dict(event))

    def close(self) -> None:
        self.closed = True


class _FakeEventHook:
    def __init__(self) -> None:
        self.callbacks: list[object] = []

    def __iadd__(self, callback: object) -> "_FakeEventHook":
        self.callbacks.append(callback)
        return self

    def fire(self) -> None:
        for callback in self.callbacks:
            callback()


class _FakeLauncherWindow:
    def __init__(self) -> None:
        self.events = SimpleNamespace(
            closing=_FakeEventHook(), shown=_FakeEventHook(), loaded=_FakeEventHook(), before_show=_FakeEventHook(),
        )
        self.loaded_urls: list[str] = []
        self.original_url: str | None = None
        self.real_url: str | None = None
        self.current_url: str | None = None

    def get_current_url(self) -> str | None:
        return self.current_url

    def load_url(self, url: str) -> None:
        self.loaded_urls.append(url)


@final
class LauncherRuntimeTests(unittest.TestCase):
    def test_webview2_drop_uses_only_native_files_from_the_launcher(self) -> None:
        from maw.gui_web import _bind_webview2_drop

        class CoreWebView2File:
            def __init__(self, path):
                self.Path = str(path)

        window = _FakeLauncherWindow()
        url = window.original_url = window.real_url = "file:///demo/MAW%20Launcher/index.html"
        view = SimpleNamespace(
            Source=url.replace("%20", " "), WebMessageReceived=_FakeEventHook(), CoreWebView2=mock.Mock(),
        )
        window.native = SimpleNamespace(webview=view)
        self.assertTrue(_bind_webview2_drop(window, url))
        receive, = view.WebMessageReceived.callbacks
        post = view.CoreWebView2.PostWebMessageAsJson
        paths = [str(Path.cwd() / sub / "样例%20.wav") for sub in ("one", "two")]
        files = [CoreWebView2File(path) for path in paths]
        payload = {"nodeId": "maw-launcher-drop", "event": {"type": "maw-launcher-drop"}}
        message = ["pywebviewEventHandler", json.dumps(payload), "request-1"]
        args = SimpleNamespace(
            Source=url, get_WebMessageAsJson=lambda: json.dumps(message), get_AdditionalObjects=lambda: files,
        )
        other = "https://example.invalid/"
        for sender, current in ((url, other), (other, url)):
            args.Source, view.Source = sender, current
            receive(view, args)
        args.Source, view.Source = url, url.replace("%20", " ")
        window.original_url = other
        receive(view, args)
        window.original_url = url
        receive(view, SimpleNamespace(get_WebMessageAsJson=lambda: '"unrelated"'))
        message[2] = ""
        receive(view, args)
        message[2] = "request-1"
        message[1] = json.dumps({"nodeId": "document", "event": {"type": "drop"}})
        receive(view, args)
        message[1] = json.dumps(payload)
        post.assert_not_called()
        receive(view, args)
        self.assertEqual(json.loads(post.call_args.args[0]), {
            "type": "maw-launcher-drop", "requestId": "request-1", "paths": paths,
        })
        for invalid in (SimpleNamespace(Path=paths[0]), CoreWebView2File("only-a-name.wav")):
            files[0] = invalid
            post.reset_mock()
            receive(view, args)
            post.assert_called_once()
            self.assertEqual(json.loads(post.call_args.args[0])["paths"], [])

    def test_windows_rejects_missing_webview_before_creating_window(self) -> None:
        from maw.webview_startup import WebView2Unavailable

        fake_webview = mock.Mock()
        with (
            mock.patch.dict(sys.modules, {"webview": fake_webview}),
            mock.patch("maw.gui_web.sys.platform", "win32"),
            mock.patch("maw.webview_startup.require_webview2", side_effect=WebView2Unavailable("missing")),
        ):
            with self.assertRaises(WebView2Unavailable):
                run_app()
        fake_webview.create_window.assert_not_called()
        fake_webview.start.assert_not_called()

    def test_windows_launcher_forces_edge_and_cleans_diagnostic_handler(self) -> None:
        import logging
        from maw.webview_startup import InitializationLogHandler

        paths = LauncherPaths(root=Path("launcher-root"), env_path=Path("launcher-root/.env"),
                              launcher_html=Path("launcher-root/launcher.html"))
        logger = logging.getLogger("pywebview")
        original_handlers = list(logger.handlers)
        for mode in ("success", "callback_failure", "startup_failure"):
            with self.subTest(mode=mode):
                fake_webview = mock.Mock()
                fake_webview.settings = {"OPEN_DEVTOOLS_IN_DEBUG": False}
                fake_webview.create_window.return_value = None
                message_box = mock.Mock()
                ctypes = SimpleNamespace(windll=SimpleNamespace(user32=SimpleNamespace(MessageBoxW=message_box)))
                sink = mock.Mock(directory=Path("logs"))

                def start(*_args, **kwargs):
                    self.assertEqual(kwargs["gui"], "edgechromium")
                    self.assertEqual(kwargs["debug"], True)
                    handlers = [handler for handler in logger.handlers if handler not in original_handlers]
                    self.assertEqual(len(handlers), 1)
                    self.assertIsInstance(handlers[0], InitializationLogHandler)
                    ordinary = logging.LogRecord("pywebview", logging.ERROR, "", 0, "ordinary error", (), None)
                    handlers[0].handle(ordinary)
                    message_box.assert_not_called()
                    if mode == "callback_failure":
                        record = logging.LogRecord("pywebview", logging.ERROR, "", 0,
                                                   "WebView2 initialization failed with exception: synthetic", (), None)
                        handlers[0].handle(record)
                        handlers[0].handle(record)
                    if mode == "startup_failure":
                        raise RuntimeError("synthetic start failure")

                fake_webview.start.side_effect = start
                with (
                    mock.patch.dict(sys.modules, {"webview": fake_webview, "ctypes": ctypes}),
                    mock.patch("maw.gui_web.sys.platform", "win32"),
                    mock.patch("maw.gui_web.default_paths", return_value=paths),
                    mock.patch("maw.gui_web.LauncherApi"),
                    mock.patch("maw.gui_web.LocalLogSink", return_value=sink),
                    mock.patch("maw.gui_web.install_stdio_tee"),
                    mock.patch("maw.gui_web.asset_path", return_value=Path("missing.ico")),
                    mock.patch("maw.webview_startup.require_webview2") as require,
                ):
                    if mode == "startup_failure":
                        with self.assertRaisesRegex(RuntimeError, "synthetic start failure"):
                            run_app(debug=True, devtools=True)
                    else:
                        run_app(debug=True, devtools=True)
                require.assert_called_once_with()
                fake_webview.create_window.assert_called_once()
                fake_webview.start.assert_called_once()
                self.assertEqual(logger.handlers, original_handlers)
                self.assertTrue(fake_webview.settings["OPEN_DEVTOOLS_IN_DEBUG"])
                if mode == "callback_failure":
                    message_box.assert_called_once()
                    sink.write_text.assert_any_call("WebView2 initialization failed with exception: synthetic", label="webview2")
                else:
                    message_box.assert_not_called()

    def test_launcher_icon_uses_bundle_icns_in_frozen_macos_app(self) -> None:
        """打包版 macOS Launcher 使用 App 内的 ICNS 图标。"""

        executable = "/Applications/MAW.app/Contents/MacOS/MAW"
        with (
            mock.patch("maw.gui_web.sys.platform", "darwin"),
            mock.patch.object(sys, "frozen", True, create=True),
            mock.patch.object(sys, "executable", executable),
        ):
            icon = _launcher_icon_path()

        self.assertEqual(icon, Path(executable).resolve().parent.parent / "Resources" / "maw.icns")

    def test_launcher_icon_keeps_platform_specific_source_assets(self) -> None:
        """源码运行时 macOS 使用 ICNS，其他平台继续使用 ICO。"""

        with mock.patch("maw.gui_web.asset_path", side_effect=lambda relative: Path(relative)):
            with mock.patch("maw.gui_web.sys.platform", "darwin"):
                self.assertEqual(_launcher_icon_path(), Path("assets/maw.icns"))
            with mock.patch("maw.gui_web.sys.platform", "win32"):
                self.assertEqual(_launcher_icon_path(), Path("assets/maw.ico"))

    def test_run_app_passes_debug_and_controls_automatic_devtools(self) -> None:
        paths = LauncherPaths(
            root=Path("launcher-root"),
            env_path=Path("launcher-root/.env"),
            launcher_html=Path("launcher-root/launcher.html"),
        )

        for debug, devtools in ((False, False), (True, False), (True, True)):
            fake_webview = mock.Mock()
            fake_webview.settings = {"OPEN_DEVTOOLS_IN_DEBUG": True}
            fake_webview.create_window.return_value = None
            fake_webview.start.return_value = None
            with (
                mock.patch.dict(sys.modules, {"webview": fake_webview}),
                mock.patch("maw.gui_web.default_paths", return_value=paths),
                mock.patch("maw.gui_web.LauncherApi") as launcher_api_cls,
                mock.patch("maw.gui_web.install_stdio_tee") as install_tee,
                mock.patch("maw.gui_web.asset_path", return_value=Path("missing.ico")),
                mock.patch("maw.webview_startup.require_webview2"),
            ):
                run_app(debug=debug, devtools=devtools)

            self.assertEqual(fake_webview.settings["OPEN_DEVTOOLS_IN_DEBUG"], devtools)
            self.assertEqual(fake_webview.start.call_args.kwargs["debug"], debug or devtools)
            self.assertEqual(launcher_api_cls.call_args.kwargs["editor_debug"], debug)
            self.assertEqual(launcher_api_cls.call_args.kwargs["editor_devtools"], devtools)
            api_sink = launcher_api_cls.call_args.kwargs["log_sink"]
            self.assertIsInstance(api_sink, LocalLogSink)
            # 事件流与 stdout/stderr tee 必须共享同一个 sink 实例（单锁单文件）。
            install_tee.assert_called_once_with(api_sink)
            fake_webview.reset_mock()

    def test_launcher_title_tracks_resolved_ui_locale(self) -> None:
        window = mock.Mock()
        api = LauncherApi(window_getter=lambda: window)
        for locale, title in (("zh", "墨嗷字幕"), ("zh-TW", "墨嗷字幕"),
                              ("ja", "MAW ランチャー"), ("en", "Moy's ASR Workflow")):
            api.launcher_title_locale(locale)
            window.set_title.assert_called_with(title)
        api.launcher_title_locale("arbitrary text")
        self.assertEqual(window.set_title.call_count, 4)

    def test_run_app_loads_launcher_directly_without_boot_page(self) -> None:
        paths = LauncherPaths(
            root=Path("launcher-root"),
            env_path=Path("launcher-root/.env"),
            launcher_html=Path("launcher-root/launcher.html"),
        )
        fake_window = _FakeLauncherWindow()
        fake_webview = mock.Mock()
        fake_webview.settings = {"OPEN_DEVTOOLS_IN_DEBUG": True}
        fake_webview.create_window.return_value = fake_window
        fake_webview.start.return_value = None

        with (
            mock.patch.dict(sys.modules, {"webview": fake_webview}),
            mock.patch("maw.gui_web.default_paths", return_value=paths),
            mock.patch("maw.gui_web.LauncherApi") as launcher_api_cls,
            mock.patch("maw.gui_web.install_stdio_tee"),
            mock.patch("maw.gui_web.asset_path", return_value=Path("missing.ico")),
            mock.patch("maw.webview_startup.require_webview2"),
        ):
            run_app()

        create_kwargs = fake_webview.create_window.call_args.kwargs
        self.assertEqual(create_kwargs["width"], 1080)
        self.assertEqual(create_kwargs["url"], paths.launcher_html.resolve().as_uri())
        self.assertNotIn("html", create_kwargs)
        trust = launcher_api_cls.return_value._trusted_launcher_source
        fake_window.original_url = fake_window.real_url = create_kwargs["url"]
        fake_window.current_url = fake_window.real_url.replace("MAW%20Editor", "MAW Editor")
        self.assertTrue(trust())
        for current in ("https://example.test/launcher.html", fake_window.current_url + "?other", None):
            fake_window.current_url = current
            self.assertFalse(trust())
        fake_window.real_url = fake_window.current_url = "http://127.0.0.1:1234/launcher.html"
        self.assertTrue(trust())
        fake_window.current_url = "http://127.0.0.1:4321/launcher.html"
        self.assertFalse(trust())
        fake_window.events.shown.fire()
        fake_window.events.loaded.fire()
        launcher_api_cls.return_value.pump.start.assert_called_once_with()


@final
class OpenRuntimeFolderTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.env_path = self.root / ".env"
        self.paths = LauncherPaths(root=self.root, env_path=self.env_path, launcher_html=self.root / "launcher.html")
        self.api = LauncherApi(paths=self.paths, window_getter=lambda: FakeWindow())

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_open_runtime_folder_opens_model_cache_directory_from_backend_config(self) -> None:
        """Given the model-cache kind, When opening, Then backend resolves the dir and no raw path is trusted."""
        with mock.patch("maw.gui_web.resolve_model_cache_root", return_value=self.root) as resolver:
            with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as opener:
                result = self.api.open_runtime_folder({"kind": "model-cache"})

        self.assertTrue(result["ok"])
        resolver.assert_called_once()
        opener.assert_called_once_with(self.root)

    def test_open_runtime_folder_resolves_managed_runtime_by_selected_model_engine(self) -> None:
        """Given the runtime kind, When opening, Then the managed runtime root is resolved server-side."""
        with mock.patch("maw.gui_web.effective_config", return_value=SimpleNamespace(model_cache_root="")):
            with mock.patch(
                "maw.gui_web.managed_runtime_status",
                return_value=RuntimeStatus(status="broken", ready=False, path=str(self.root), python_path="", detail="", runtime_version="1"),
            ) as status:
                with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as opener:
                    result = self.api.open_runtime_folder({"kind": "runtime", "modelId": "moss-local"})

        self.assertTrue(result["ok"])
        status.assert_called_once()
        opener.assert_called_once_with(self.root)

    def test_open_runtime_folder_resolves_ocr_runtime_from_backend_config(self) -> None:
        runtime = SimpleNamespace(status="ready", path=str(self.root))
        with mock.patch("maw.gui_web.managed_ocr_runtime_status", return_value=runtime) as status:
            with mock.patch("maw.gui_web._open_existing_path", return_value={"ok": True}) as opener:
                result = self.api.open_runtime_folder({"kind": "ocr-runtime"})

        self.assertTrue(result["ok"])
        status.assert_called_once()
        opener.assert_called_once_with(self.root)

    def test_open_runtime_folder_rejects_unknown_kind_and_missing_directories(self) -> None:
        """Given an unknown kind or non-existent directory, Then no filesystem access happens."""
        result = self.api.open_runtime_folder({"kind": "../escape"})
        self.assertFalse(result["ok"])

        missing = self.root / "not-created"
        with mock.patch("maw.gui_web.resolve_model_cache_root", return_value=missing):
            result = self.api.open_runtime_folder({"kind": "model-cache"})
        self.assertFalse(result["ok"])
        self.assertIn("尚未创建", str(result.get("error")))


@final
class LauncherAssetContractTests(CompactContainerAssertions, unittest.TestCase):
    def test_launcher_exposes_chainable_postprocess_toolbox(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        for control in (
            "navToolbox",
            "pageToolbox",
            "toolboxPanel",
            "toolboxBackToTranscribe",
            "toolboxInputDropZone",
            "toolboxInputName",
            "toolboxInputPath",
            "pickToolboxInput",
            "toolboxChain",
            "toolboxChainList",
            "toolboxMatchPanel",
            "toolboxTimestampsPanel",
            "toolboxScriptAlignmentPanel",
            "toolboxOcrPanel",
            "toolboxLlmPanel",
            "toolboxReplacePanel",
            "postprocessConversion",
            "postprocessMergeBilingual",
            "autoTranslateMergeBilingual",
            "toolboxFfconcatPanel",
            "postprocessScriptPath",
            "postprocessProvider",
            "postprocessPrompt",
            "postprocessOutputMode",
            "postprocessFfconcatPath",
            "llmProvider",
            "llmApiKey",
            "llmBaseUrl",
            "llmModel",
            "llmModelOptions",
            "llmModelChoicesToggle",
            "llmModelStatus",
            "llmReasoningMode",
            "llmCustomDisplayName",
            "testLlmConnection",
            "getLlmModels",
            "llmSettingsSaveStatus",
            "openLlmSettings",
        ):
            self.assertIn(f'id="{control}"', page)
        self.assertIn('id="postprocessPromptError"', page)
        self.assertNotIn('id="postprocessApiKey"', page)
        self.assertNotIn('id="postprocessBaseUrl"', page)
        self.assertNotIn('id="postprocessModel"', page)
        self.assertIn('bridge("run_script_match"', script)
        self.assertIn('bridge("run_ocr_dedup"', script)
        self.assertIn("fallbackVideoPath", script)
        self.assertIn('mediaPath: $("mediaPath").value.trim()', script)
        self.assertIn('bridge("run_llm_postprocess"', script)
        self.assertIn('mergeBilingual: Boolean($("postprocessMergeBilingual")?.checked)', script)
        self.assertIn('mergeBilingual: Boolean($("autoTranslateMergeBilingual")?.checked)', script)
        self.assertIn('embedTranslations: Boolean($("postprocessBackfill")?.checked)', script)
        self.assertIn('embedTranslations: Boolean($("autoTranslateBackfill")?.checked)', script)
        self.assertIn('bilingualLineOrder: $("postprocessBilingualOrder")?.value', script)
        self.assertIn('bilingualLineOrder: $("autoTranslateBilingualOrder")?.value', script)
        self.assertIn('id="postprocessBilingualOrder"', page)
        self.assertIn('id="autoTranslateBilingualOrder"', page)
        self.assertIn('data-i18n="toolbox_backfill_subtitles"', page)
        self.assertIn('data-i18n="auto_backfill_subtitles"', page)
        self.assertIn('bridge("run_fixed_process"', script)
        self.assertIn('value="to_traditional_tw"', page)
        self.assertIn('value="to_traditional_twp"', page)
        self.assertIn('value="to_traditional_hk"', page)
        self.assertIn('bridge("run_ffconcat_rebuild"', script)
        self.assertIn('bridge("save_postprocess_settings"', script)
        self.assertIn('bridge("test_postprocess_connection"', script)
        self.assertIn('bridge("get_postprocess_settings"', script)
        self.assertIn('bridge("get_postprocess_models"', script)
        self.assertIn('toolbox_stop_media: "停止媒体处理"', launcher_script)
        self.assertIn('stop.textContent = t(mediaToolCancelling ? "toolbox_status_cancelling" : "toolbox_stop_media")', script)
        self.assertIn('class="primary"', page)
        self.assertIn('llm_models_loaded: "已获取 {count} 个模型"', launcher_script)
        self.assertIn('role="combobox"', page)
        self.assertIn('role="listbox"', page)
        self.assertNotIn(">⌄</button>", page)
        self.assertIn('class="llm-model-row"', page)
        self.assertIn('id="llmVerification"', page)
        self.assertNotIn('id="llmModelQuick"', page)
        self.assertNotIn("<datalist", page)
        self.assertIn('llm_reasoning_model">按模型匹配可用档位。自动跟随模型默认值。</p>', page)
        settings_grid = page.index('<div class="toolbox-grid settings-grid">')
        settings_actions = page.index('id="getLlmModels"')
        self.assertLess(page.index('id="llmModel"'), settings_actions)
        self.assertLess(page.index('id="llmBaseUrl"'), page.index('id="llmReasoningMode"'))
        model_status = page.index('id="llmModelStatus"')
        api_key = page.index('id="llmApiKey"')
        self.assertLess(settings_grid, settings_actions)
        self.assertLess(settings_actions, model_status)
        self.assertLess(api_key, settings_grid)
        self.assertIn('displayName: isCustomSlot(item) ? $("llmCustomDisplayName").value.trim() : ""', script)
        self.assertIn('bridge("choose_file", { kind: "script" })', script)
        self.assertIn('bridge("choose_file", { kind: "subtitle" })', script)
        self.assertIn('bridge("choose_file", { kind: "video" })', script)
        self.assertIn('$("toolboxInputName").addEventListener("change"', script)
        self.assertIn('$("toolboxInputPath").addEventListener("input"', script)
        self.assertIn('setFieldError("toolboxInputPath", "");\n    syncOcrVideo();\n    syncInputName();', script)
        for trigger in ("openLlmSettings", "toolboxPostprocessSettings"):
            self.assertIn(f'$("{trigger}").addEventListener("click", autoApi.openForTool)', script)
        self.assertIn('$("jsonPath").value = result.projectPath', script)
        self.assertIn('$("srtPath").value = result.srtPath', script)
        self.assertIn('$("toolboxUtilityMediaPath").value = result.mediaPath', script)
        self.assertIn(".toolbox-page {", stylesheet)
        self.assertNotIn(".toolbox-fab", stylesheet)
        self.assertNotIn(".toolbox-drawer", stylesheet)
        self.assertIn(".toolbox-content", stylesheet)
        self.assertIn("max-height: 360px", stylesheet)
        self.assertIn("overflow-y: auto", stylesheet)
        self.assertIn('bindDropField("toolboxInputDropZone", "toolboxInput", "toolboxInputDropZone")', launcher_script)
        self.assertIn("addChainResult", script)
        self.assertIn("selectChainPath", script)
        self.assertIn('bridge("open_file", { path })', script)
        self.assertIn('addEventListener("dblclick"', script)
        self.assertIn('toolbox_chain_llm_translate: "[AI 处理/翻译]"', launcher_script)
        self.assertNotIn("toolbox_chain_llm_translate: \"（AI 处理/翻译）翻译产物\"", launcher_script)
        self.assertIn('data-tool-action="match"', page)
        self.assertIn('data-tool-action="ocr"', page)
        self.assertIn('data-tool-action="llm"', page)
        self.assertIn('data-tool-action="replace"', page)
        self.assertIn('class="toolbox-footer"', page)
        self.assertNotIn("toolbox-output-hint", page)
        self.assertNotIn("toolbox_beta_notice_prefix", page)
        self.assertIn('class="hint toolbox-panel-hint"', page)
        self.assertIn('document.querySelectorAll("[data-tool-action]")', script)
        self.assertIn('event.type === "postprocess_status"', launcher_script)
        self.assertIn('event.type === "postprocess_stream"', launcher_script)
        self.assertIn("onPostprocessStatus", launcher_script)
        self.assertIn("onPostprocessStream", script)
        self.assertIn('id="toolboxStreamOutput"', page)
        self.assertIn('id="toolboxThinkingOutput"', page)
        self.assertIn('id="toolboxModelOutput"', page)
        self.assertIn("function renderPostprocessStatus(event)", script)
        self.assertIn('event.kind === "reset"', script)
        self.assertIn('taskPrompt: taskPromptText(operation, true)', script)
        self.assertIn('const prompt = taskPromptText(operation)', script)
        self.assertIn('const customPrompt = $("postprocessPrompt").value.trim()', script)
        self.assertIn("const TASK_PROMPT_KEYS", script)

    def test_launcher_reveals_form_after_initialization_without_a_boot_page(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertNotIn('id="launcherBoot"', page)
        # 首屏底色与 launcher.css 暗色 --bg-base、maw/gui_web.py 窗口 background_color 一致。
        self.assertIn('background: #1c1c20;', page)
        self.assertIn('background_color="#1c1c20"', (ROOT / "maw" / "gui_web.py").read_text(encoding="utf-8"))
        self.assertIn('--bg-base: #1c1c20;', stylesheet)
        self.assertIn('html[data-theme="light"]', page)
        self.assertIn('pointer-events: none;', page)
        self.assertIn('<main class="shell" inert aria-busy="true">', page)
        self.assertIn('body:not(.launcher-ready) .shell', stylesheet)
        self.assertIn('pointer-events: none;', stylesheet)
        self.assertIn('function revealLauncher()', script)
        self.assertIn('shell?.removeAttribute("inert")', script)
        self.assertIn('function refreshStartupState()', script)
        self.assertIn('["default output", syncDefaultOutput()]', script)
        self.assertIn('["FFmpeg", refreshFfmpeg()]', script)
        self.assertIn('["server", checkExistingServer()]', script)
        self.assertIn('["local models", refreshLocalModels()]', script)
        self.assertNotIn('["local runtime", refreshLocalRuntime()]', script)
        self.assertIn('let ocrRuntimeRequest = 0;', script)
        self.assertIn('if (requestId !== ocrRuntimeRequest) return result;', script)
        self.assertIn('let localRuntimeRequest = 0;', script)
        self.assertIn('let localModelsRequest = 0;', script)
        self.assertIn('statusRequestId !== localStatusRequest', script)
        self.assertIn('Promise.allSettled', script)
        self.assertIn(
            'revealLauncher();\ninitializeLauncherOnboarding();\nwindow.dispatchEvent(new CustomEvent("mawlauncherready"));\n'
            'initializeLauncherWorkflow();\ninitializeLauncherProjects();\ninitializeLauncherWorkbench();\n'
            'refreshStartupState();',
            launcher_sources_dedented(ROOT),
        )
        self.assertIn('void init().catch((error) => {', script)

    def test_custom_llm_task_requires_a_prompt(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        self.assertIn('id="postprocessPromptError"', page)
        self.assertIn('operation === "custom" && !customPrompt', script)
        self.assertIn('const message = t("toolbox_custom_prompt_required")', script)
        self.assertIn('setFieldError("postprocessPrompt", message)', script)
        self.assertIn('$("postprocessPrompt").addEventListener("input"', script)

    def test_llm_task_prompt_order_and_switch_contract(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        values = ("translate_zh", "translate_en", "proofread", "resegment", "custom")
        positions = [page.index(f'<option value="{value}"') for value in values]
        self.assertEqual(positions, sorted(positions))
        self.assertIn('id="postprocessTaskPrompt"', page)
        self.assertIn('data-i18n="toolbox_preset_prompt"', page)
        self.assertIn('data-i18n="toolbox_prompt_hint"', page)
        self.assertIn('data-i18n="toolbox_merge_bilingual"', page)
        self.assertIn('data-i18n="auto_merge_bilingual"', page)
        self.assertIn('id="autoPostprocessOptions" class="auto-postprocess-options hidden"', page)
        self.assertIn('id="autoPostprocessStepsCard" class="sub-accordion"', page)
        # 头部合并总开关后，行结构是「圆形编号 | 名称 | 配置 | 开关」。
        self.assertIn('class="auto-step-num" aria-hidden="true"', page)
        self.assertIn('id="autoPostprocessEnabled" type="checkbox" class="auto-head-switch"', page)
        self.assertNotIn('id="autoPostprocessStepsToggle"', page)
        for step_id in ("Match", "Replace", "Proofread", "Resegment", "Ocr", "Translate"):
            self.assertIn(f'id="autoStep{step_id}Hint"', page)
        self.assertIn('$("postprocessOperation").addEventListener("change", () => switchLlmOperation($("postprocessOperation").value))', script)
        self.assertIn("const LLM_PROMPTS_KEY", script)
        self.assertIn("function getLlmPrompt", script)
        self.assertIn("customPrompt: getLlmPrompt(\"resegment\")", script)
        self.assertIn("customPrompt: getLlmPrompt(autoLlmOperation(\"translate\"))", script)
        self.assertIn("function renderTaskPrompt(operation", script)

    def test_empty_auto_postprocess_plan_guides_step_selection(self) -> None:
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)

        self.assertIn('auto_summary_empty: "请在「处理步骤」中勾选工序。"', launcher_script)
        self.assertIn('"asr_summary_empty": "请选择处理步骤"', launcher_script)
        self.assertIn('summary.textContent = t(batchMode ? "auto_summary_empty" : "asr_summary_empty")', script)
        self.assertIn('if ($("autoPostprocessEnabled").checked) setAutoStepsExpanded(true);', script)
        self.assertIn('if (plan.enabled && !AUTO_STEP_ORDER.some((stepId) => $(AUTO_STEP_CHECKBOXES[stepId]).checked)) setAutoStepsExpanded(true);', script)

    def test_toolbox_tabs_stay_above_scrollable_panels(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        sticky = page.index('class="toolbox-sticky"')
        input_drop_zone = page.index('id="toolboxInputDropZone"')
        chain = page.index('id="toolboxChain"')
        chain_list = page.index('id="toolboxChainList"')
        primary_tabs = page.index('id="toolboxPrimaryTabList"')
        postprocess_view = page.index('id="toolboxPostprocessView"')
        utilities_view = page.index('id="toolboxUtilitiesView"')
        postprocess_tabs = page.index('id="toolboxPostprocessTabList"')
        utilities_tabs = page.index('id="toolboxUtilitiesTabList"')
        content = page.index('class="toolbox-content"')
        progress = page.index('<div id="toolboxProgress"')
        result = page.index('<div id="toolboxResult"')
        match_panel = page.index('id="toolboxMatchPanel"')
        llm_panel = page.index('id="toolboxLlmPanel"')
        ffconcat_panel = page.index('id="toolboxFfconcatPanel"')
        ffconcat_end = page.index("</section>", ffconcat_panel)
        footer = page.index('class="toolbox-footer"')
        drawer_end = page.index('</section>', page.index('class="toolbox-footer"'))

        self.assertLess(sticky, input_drop_zone)
        self.assertLess(input_drop_zone, chain)
        self.assertLess(chain, chain_list)
        self.assertLess(sticky, primary_tabs)
        self.assertLess(primary_tabs, postprocess_view)
        self.assertLess(utilities_view, utilities_tabs)
        self.assertLess(utilities_tabs, content)
        self.assertLess(primary_tabs, utilities_view)
        self.assertLess(postprocess_view, utilities_view)
        self.assertLess(postprocess_tabs, content)
        self.assertLess(content, progress)
        self.assertLess(progress, result)
        self.assertIn('id="toolboxResult" class="toolbox-result hidden"', page)
        self.assertIn('function syncSharedOutputVisibility()', script)
        self.assertIn('toolboxResultTool = resultOwningTool()', script)
        self.assertLess(result, match_panel)
        self.assertLess(utilities_tabs, match_panel)
        self.assertLess(match_panel, llm_panel)
        self.assertLess(ffconcat_end, footer)
        self.assertLess(footer, drawer_end)

        # 输出选择与各工具执行按钮固定在工具箱页底部，不随面板滚动。
        footer_html = page[footer:drawer_end]
        self.assertIn('id="postprocessOutputMode"', footer_html)
        for tool in ("match", "ocr", "llm", "replace", "ffconcat", "burnSubtitle", "extractAudio"):
            self.assertIn(f'data-tool-action="{tool}"', footer_html)
        for button in ("runScriptMatch", "runOcrDedup", "runLlmPostprocess", "runFixedProcess", "runFfconcatRebuild", "runBurnSubtitle", "runExtractAudio", "stopToolboxMedia"):
            self.assertIn(f'id="{button}"', footer_html)
        self.assertIn('id="stopToolboxMedia" class="ghost hidden" type="button" data-i18n="toolbox_stop_media">', footer_html)
        self.assertIn('id="generateWaveform"', footer_html)

        # 工具箱是导航页面（改版阶段 2）：不再有悬浮按钮、抽屉尺寸与拖拽把手。
        self.assertIn('id="pageToolbox" class="page hidden" data-page="toolbox"', page)
        self.assertNotIn('id="toolboxResizeY"', page)
        self.assertNotIn('id="toolboxResizeX"', page)
        self.assertIn('id="toolboxMatchTab" class="toolbox-tab active"', page)
        self.assertIn('id="toolboxFfconcatTab" class="toolbox-tab hidden"', page)
        self.assertIn("overflow-y: auto", stylesheet)
        self.assertNotIn("resize: both", stylesheet)
        self.assertIn(".toolbox-footer", stylesheet)
        self.assertNotIn(".toolbox-resize-", stylesheet)
        self.assertIn(".toolbox-grid > .field", stylesheet)
        self.assertIn(".toolbox-input.drag-over", stylesheet)
        self.assertIn("grid-template-columns: repeat(4", stylesheet)
        self.assertNotIn("maw.launcher.toolbox.size", script)
        self.assertNotIn("restoreToolboxSize", script)

    def test_toolbox_panels_are_grouped_into_titled_cards(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        for key in (
            "toolbox_group_ocr_video",
            "toolbox_group_ocr_region",
            "toolbox_group_ocr_output",
            "toolbox_group_llm_prompt",
        ):
            self.assertIn(f'data-i18n="{key}"', page)
        self.assertIn('for="postprocessProvider" data-i18n="settings_tab_llm"', page)
        self.assertIn('id="postprocessProvider" aria-describedby="postprocessKeyStatus"', page)
        self.assertIn('toolbox_group_ocr_video: "视频来源"', launcher_script)
        self.assertIn('toolbox_group_ocr_output: "判定与输出"', launcher_script)
        self.assertIn('toolbox_group_llm_prompt: "Prompts"', launcher_script)
        self.assertIn('id="ocrModel"', page)
        self.assertIn('toolbox_ocr_model_small: "PP-OCRv6 small（CPU）"', launcher_script)
        self.assertIn('id="openOcrSettings"', page)
        self.assertIn('class="field-spacer"', page)
        self.assertIn(".toolbox-static-value {\n  height: 34px;", stylesheet)
        self.assertIn(".field-spacer {\n  visibility: hidden;", stylesheet)
        self.assertIn(".toolbox-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 10px;\n  align-items: start;\n}", stylesheet)
        # 文稿匹配保持单字段；固定替换按批量替换和简繁转换分组。
        match_panel = page[page.index('id="toolboxMatchPanel"'):page.index('id="toolboxTimestampsPanel"')]
        replace_panel = page[page.index('id="toolboxReplacePanel"'):page.index('class="toolbox-footer"')]
        self.assertNotIn("adv-group", match_panel)
        self.assertIn('data-i18n="toolbox_group_fixed_replacements"', replace_panel)
        self.assertIn('data-i18n="toolbox_group_fixed_conversion"', replace_panel)

    def test_llm_save_feedback_is_local_and_transient(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn('id="llmSettingsSaveStatus"', page)
        self.assertIn('setSettingsSaveStatus(t("toolbox_saved"), "success")', script)
        self.assertNotIn("toolbox_saved_test_hint", script)
        self.assertNotIn("toolbox_saved_test_hint", launcher_script)
        self.assertIn("window.setTimeout(() => setSettingsSaveStatus(\"\"), timeoutMs)", script)
        self.assertIn('toolbox_saved: "LLM 设置已保存。"', launcher_script)
        self.assertIn('toolbox_saved: "LLM settings saved."', launcher_script)
        self.assertIn('llm_connection_saved: "连接成功（已自动保存到本地环境）"', launcher_script)
        self.assertIn('llm_connection_saved: "Connection successful (saved to local environment automatically)."', launcher_script)
        self.assertIn('llm_http_unauthorized:', launcher_script)
        self.assertIn('llm_http_unauthorized_builtin:', launcher_script)
        self.assertIn('llm_http_unauthorized_custom:', launcher_script)
        self.assertIn('llm_http_forbidden:', launcher_script)
        self.assertIn('llm_http_not_found:', launcher_script)
        self.assertIn('llm_http_rate_limited:', launcher_script)
        self.assertIn('llm_builtin_provider_key_guidance:', launcher_script)
        self.assertIn('function llmBuiltInProviderKeyGuidance(context = {})', launcher_script)
        self.assertIn('["deepseek", "zhipu", "qwen"].includes(providerId)', launcher_script)
        self.assertIn('官方控制台获取的 API Key', launcher_script)
        self.assertIn('第三方平台，请选择“自定义接口（或本地模型）”', launcher_script)
        self.assertIn('当前供应商：{provider}。请核对供应商 API URL、API Key 是否来自同一服务商', launcher_script)
        self.assertIn('llm_custom_provider: "自定义接口（或本地模型）"', launcher_script)
        self.assertIn('llm_custom_provider: "Custom API (or local model)"', launcher_script)
        self.assertIn('llm_local_model_hint:', launcher_script)
        self.assertIn('toolbox_key_loaded: "已从本地环境读取密钥 {key}"', launcher_script)
        self.assertIn('toolbox_key_loaded: "Loaded key from local environment: {key}"', launcher_script)
        self.assertIn('errorText: errText', launcher_script)
        self.assertIn('field.value = result.apiKey || "";', script)
        self.assertIn('void loadPostprocessApiKey(item.id, item.maskedApiKey || "");', script)
        self.assertIn('function postprocessErrorText(result)', script)
        self.assertIn('launcherRuntime.errorText(result?.code || "", detail, result)', script)
        self.assertIn('function postprocessFieldId(field)', script)
        self.assertIn('function renderSettingsError(result)', script)
        self.assertIn('setSettingsSaveStatus("");\n      setFieldError(field, message);', script)
        self.assertIn('function clearSettingsErrors()', script)
        self.assertIn('postprocessApiKey: "llmApiKey"', script)
        self.assertIn('context?.httpStatus', launcher_script)
        self.assertIn('Compare the provider, API URL, and the issuer of the API key', launcher_script)
        self.assertIn('save: true,', script)
        self.assertIn('setSettingsSaveStatus(result.saved ? t("llm_connection_saved") : t("llm_connection_success"), "success");', script)
        self.assertNotIn("autoTest", script)
        self.assertIn('$("saveLlmSettings").addEventListener("click", () => { void runLlmAction(saveSettings); });', script)
        pending_step = script[script.index("function maybeEnablePendingAutoStep("):script.index("function applyAutoPostprocessPlan")]
        self.assertNotIn("closeSettings", pending_step)
        self.assertNotIn("setOpen(true)", pending_step)
        self.assertIn("font-size: 14px;", stylesheet)
        self.assertIn("font-size: 13px;", stylesheet)
        # 窄屏演示标记和队列角标使用 11px，正文仍不能缩小。
        self.assertNotIn("font-size: 11px", re.sub(r"(?:\.nav-badge|\.topbar \.demo-badge)\s*\{[^}]*\}", "", stylesheet))
        self.assertNotIn("font: 11px", stylesheet)
        self.assertIn(".local-status-row > button", stylesheet)

    def test_legacy_auto_postprocess_plan_defaults_to_retaining_intermediate(self) -> None:
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        self.assertIn("retainIntermediate: true,", script)
        self.assertIn(
            "plan.retainIntermediate === undefined ? true : Boolean(plan.retainIntermediate)",
            script,
        )

    def test_launcher_message_url_stops_before_closing_punctuation(self) -> None:
        script = launcher_sources_text(ROOT)

        expected = r'''const urlPattern = /https?:\/\/[^\s<>"'|)\]}，。；：！？）】》」』]+/gi;'''
        self.assertIn(expected, script)

    def test_launcher_punctuation_defaults_match_the_shared_settings_copy(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn(
            '{ id: "match", enabled: false, scriptPath: "", scriptSourceMode: "file", scriptText: "", matchMode: "script", extraSplitPunctuation: ["，", "。", "？", "！", "；", ",", ".", ";", "?", "!"], preservePunctuation: ["？", "！", "?", "!"], cleanMarkdownSymbols: false },',
            script,
        )
        self.assertIn('subtitle_invalid: (detail) => `字幕或工程解析失败：', launcher_script)
        self.assertIn('match_too_low: (_detail, context) => `文稿与字幕匹配度过低', launcher_script)
        self.assertIn('else setResult(postprocessErrorText(result), "error");', script)
        self.assertIn('void refreshScriptPreview();', script)
        self.assertIn(
            'settings_punctuation_hint: "转写和文稿匹配共用断句与句尾标点规则。"',
            launcher_script,
        )
        self.assertIn(
            'settings_punctuation_hint: "Transcription and script matching share these split and punctuation rules."',
            launcher_script,
        )
        self.assertIn('class="hint settings-punctuation-hint" data-i18n="settings_punctuation_hint">转写和文稿匹配共用断句与句尾标点规则。</p>', page)
        self.assertIn('data-i18n="toolbox_extra_split_punctuation">断句符号</label>', page)
        self.assertIn('data-i18n="toolbox_preserve_punctuation">句尾保留符号</label>', page)
        self.assertIn('toolbox_extra_split_punctuation_hint: "每行一个符号。移除后不再按它断句或从句尾删除。换行始终断句。"', launcher_script)
        self.assertIn('toolbox_preserve_punctuation_hint: "只保留列出的句尾断句符号，其余删除。"', launcher_script)
        self.assertIn('.settings-punctuation-hint {\n  margin-bottom: 10px;\n}', stylesheet)

    def test_launcher_match_markdown_cleanup_is_shared_by_previews_and_runs(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        self.assertIn('<input id="postprocessCleanMarkdownSymbols" type="checkbox" role="switch">', page)
        self.assertIn("cleanMarkdownSymbols: $(\"postprocessCleanMarkdownSymbols\").checked", script)
        self.assertIn("cleanMarkdownSymbols: Boolean($(\"postprocessCleanMarkdownSymbols\")?.checked)", script)
        self.assertIn('$("postprocessCleanMarkdownSymbols").addEventListener("input"', script)

    def test_launcher_uses_bundled_favicon_and_workbench_navigation(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")

        self.assertIn('<link rel="icon" href="../../assets/show.webp"', page)
        self.assertTrue((ROOT / "assets" / "show.webp").is_file())
        self.assertIn('<use href="#i-workbench">', page[page.index('id="navWorkbench"'):page.index('id="navTranscribe"')])
        self.assertNotIn('class="hero', page)

    def test_launcher_reports_media_drop_rejection_and_output_collision(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertIn('id="srtPathNotice" class="hint warn hidden"', page)
        self.assertIn("drop_reject_media", script)
        self.assertIn('drop_reject_media: "仅支持以下媒体文件类型：\\n{extensions}"', script)
        self.assertIn('function appendMessageText(container, text)', script)
        self.assertIn('setError("mediaPath", mediaDropError())', script)
        self.assertIn('output_collision: "检测到同名输出文件', script)
        self.assertIn("result.outputRenamed", script)

    def test_launcher_file_path_inputs_have_drop_routes(self) -> None:
        """Given Launcher path inputs, When checking drag/drop wiring, Then every file/path target is bound."""
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        for field, target in (
            ("mediaPath", "media"),
            ("serverMediaPath", "serverMedia"),
            ("localModelCachePath", "localModelCache"),
            ("localModelPath", "localModel"),
            ("ocrRuntimePath", "ocrRuntime"),
            ("ffmpegPath", "ffmpeg"),
            ("stickerDir", "stickerDir"),
        ):
            self.assertIn(f'id="{field}"', page)
            self.assertIn(f'bindDropField("{field}", "{target}")', script)

        self.assertIn('if (target === "serverMedia")', script)
        self.assertIn('setServerMedia(value)', script)
        self.assertIn('!state.dropTarget && launcherRuntime?.onBatchDrop', script)
        self.assertIn("#serverMediaPath.drag-over", stylesheet)

    def test_launcher_exposes_segmentation_controls_and_payload_fields(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        for control in ("segmentationField", "maxLen", "minLen", "maxWords", "minWords", "gapSplit"):
            self.assertIn(f'id="{control}"', page)
        self.assertIn('id="generateSpectral" type="checkbox"', page)
        self.assertIn('id="generateSpectralField"', page)
        self.assertIn('id="generateThumbnails" type="checkbox"', page)
        self.assertIn('id="generateThumbnailsField"', page)
        self.assertRegex(page, r'id="generateKeyframes" type="checkbox"[^>]*\bchecked\b')
        self.assertIn('id="generateKeyframesField"', page)
        self.assertLess(page.index('id="generateKeyframesField"'), page.index('id="generateThumbnailsField"'),
            "基础缩略图开关位于高精度开关之前，级联隐藏时保持视觉顺序")
        keyframes_block = page[page.index('id="generateKeyframesField"'):page.index('id="generateThumbnailsField"')]
        self.assertIn("checked", keyframes_block, "生成缩略图默认勾选")
        thumbnails_start = page.index('id="generateThumbnails"')
        thumbnails_block = page[thumbnails_start:page.index('>', thumbnails_start)]
        self.assertNotIn("checked", thumbnails_block, "生成高精度画面预览图默认不勾选")
        self.assertIn('class="segmentation-row segmentation-character-row"', page)
        self.assertIn('class="segmentation-row segmentation-word-row"', page)
        self.assertIn('data-i18n="english_segmentation_hint"', page)
        self.assertIn('data-i18n="min_len">短句合并（字数）</label>', page)
        self.assertIn('data-i18n="max_len">单句上限（字数）</label>', page)
        self.assertIn('data-i18n="max_words">英文单句上限（单词数）</label>', page)
        self.assertLess(page.index('class="segmentation-row segmentation-character-row"'), page.index('class="segmentation-row segmentation-word-row"'))
        self.assertLess(page.index('id="gapSplit"'), page.index('id="minLen"'))
        self.assertLess(page.index('id="minLen"'), page.index('id="maxLen"'))
        self.assertLess(page.index('id="minWords"'), page.index('id="maxWords"'))
        self.assertLess(page.index('id="settingsProcessingPanel"'), page.index('id="segmentationSettingsSection"'))
        self.assertLess(page.index('id="segmentationSettingsSection"'), page.index('id="punctuationSettingsSection"'))
        self.assertNotIn('id="segmentationField"', page[page.index('id="recognitionCard"'):page.index('id="pageSettings"')])
        self.assertIn('maxLen: $("maxLen").value.trim()', script)
        self.assertIn('minLen: $("minLen").value.trim()', script)
        self.assertIn('maxWords: $("maxWords").value.trim()', script)
        self.assertIn('minWords: $("minWords").value.trim()', script)
        self.assertIn('gapSplit: $("gapSplit").value.trim()', script)
        self.assertIn('generateSpectral: $("generateSpectral").checked', script)
        self.assertIn('generateKeyframes: $("generateKeyframes").checked', script)
        self.assertIn('generateThumbnails: $("generateThumbnails").checked', script)
        self.assertIn('$("generateKeyframes").addEventListener("change", syncThumbnailFields)', script)
        self.assertIn('$("generateThumbnailsField").classList.toggle("hidden", audioOnly || !baseOn)', script)
        self.assertIn('syncDefaultOutput(); syncThumbnailFields(); scheduleAudioTrackProbe(', script,
            "mediaPath 输入联动：手输路径即时切换缩略图开关禁用态")
        self.assertIn('syncDefaultOutput(); syncThumbnailFields(); void refreshAudioTracks(path)', script,
            "setMedia（选择/拖入媒体）联动同一禁用逻辑")
        self.assertIn('checkbox.disabled = audioOnly', script)
        self.assertIn('const audioOnly = Boolean(media) && !VIDEO_EXTS.has(ext(media));', script,
            "音频输入判定沿用音轨探测同一套视频扩展名集合")
        self.assertIn('#generateKeyframesField.unavailable .misc-option-label', stylesheet,
            "音频禁用态有清晰置灰样式")
        self.assertIn('generate_keyframes: "生成缩略图"', script)
        self.assertIn('generate_keyframes: "Generate thumbnails"', script)
        self.assertIn('generate_spectral: "生成频谱数据"', script)
        self.assertIn('generate_spectral: "Generate spectral data"', script)
        self.assertIn('segmentation: "断句"', script)
        self.assertIn('english_segmentation_hint: "在生成英文字幕时，会启用该配置。"', script)
        self.assertIn('english_segmentation_hint: "This configuration is used when generating English subtitles."', script)
        self.assertIn('if (settingsSection?.id) openSettings(settingsSection.id, field);', script)
        self.assertIn(".segmentation-row", stylesheet)
        self.assertIn(".segmentation-word-row", stylesheet)
        self.assertIn(".segmentation-settings-fields", stylesheet)

    def test_sticker_picker_saves_immediately_without_a_separate_button(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        backend = (ROOT / "maw" / "gui_web.py").read_text(encoding="utf-8")

        self.assertNotIn('id="saveStickerDir"', page)
        self.assertIn('if (result.ok) await saveStickerDirectory(result.path);', script)
        self.assertIn('id="stickerCurrent" class="inline-link runtime-path-link"', page)
        self.assertIn('$("stickerCurrent").addEventListener("click", async () => { const result = await bridge("open_sticker_folder")', script)
        self.assertIn('button.disabled = !path', script)
        self.assertIn('def open_sticker_folder(', backend)

    def test_ffmpeg_save_distinguishes_write_failure_from_missing_tools(self) -> None:
        script = launcher_sources_text(ROOT)

        self.assertIn("config_save_failed", script)
        self.assertIn("result.found === false", script)
        self.assertIn("if (!result.ok) { const message = ffmpegSaveError(result);", script)

    def test_default_editor_port_is_8350(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")

        self.assertEqual(_port({}), 8350)
        self.assertEqual(_port({"port": "invalid"}), 8350)
        self.assertIn('id="port" type="number" min="1" max="65535" value="8350"', page)
        self.assertIn('id="refreshServerStatus"', page)

    def test_single_file_editor_controls_are_opt_in_and_contextual(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertIn('id="generateHtml" type="checkbox"', page)
        self.assertIn('id="debugRaw" type="checkbox"', page)
        self.assertIn('aria-describedby="debugRawHint"', page)
        self.assertIn('id="debugRawHint" class="hint" data-i18n="asr_debug_hint"', page)
        self.assertIn('data-i18n="test_run">快速测试', page)
        self.assertIn('aria-describedby="testRunHint"', page)
        self.assertIn('data-i18n="asr_test_hint">只转写媒体的前 2 分钟', page)
        self.assertGreater(page.index('id="debugRaw"'), page.index('id="speakerColorsField"'))
        self.assertGreater(page.index('id="debugRawField"'), page.index('id="advancedOptionsGrid"'))
        self.assertIn('data-i18n-title="generate_html_title"', page)
        self.assertIn('id="openHtml" class="hidden"', page)
        self.assertIn('generateHtml: $("generateHtml").checked', script)
        self.assertIn('debugRaw: $("debugRaw").checked', script)
        self.assertIn('test_run: "快速测试"', script)
        self.assertIn('test_run: "Quick test"', script)
        self.assertIn('function syncHtmlMenu()', script)
        self.assertIn('$("openHtml").classList.toggle("hidden", !enabled)', script)
        self.assertIn('$("openHtml").disabled = enabled && !state.result?.htmlPath', script)

    def test_launcher_batch_and_single_stop_controls_are_wired(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        batch_script = (ROOT / "web" / "launcher" / "batch.js").read_text(encoding="utf-8")

        self.assertIn('id="stop" class="ghost server-stop hidden"', page)
        self.assertIn('data-i18n="batch_start">开始批量生成', page)
        self.assertIn('id="batchMosp" type="checkbox"', page)
        self.assertIn('bridge("cancel_transcription", taskPayload("transcription"))', script)
        self.assertIn('const taskId = state.taskId;', batch_script)
        self.assertIn('callBackend("cancel_batch_transcription", { taskId })', batch_script)
        self.assertIn('state.taskId !== taskId', batch_script)
        batch_settings = (ROOT / "web" / "launcher" / "forms" / "launcher-batch-settings.js").read_text(encoding="utf-8")
        self.assertIn('batchSrtOnly', batch_settings)
        self.assertIn('batchSettings.prepare()', batch_script)
        self.assertIn('launcherRuntime.confirm(t("batch_skip_completed_confirm"))', batch_script)
        self.assertIn('data-i18n="batch_confirm_yes">是', page)
        self.assertIn('data-i18n="batch_confirm_no">否', page)
        self.assertIn('batchDropNotice', page)
        self.assertIn('launcherRuntime.appendLog?.(`[${message}]`, { inline: true })', batch_script)
        self.assertIn('launcherRuntime.backend === "real"', batch_script)
        self.assertLess(batch_script.index('if (launcherRuntime.backend === "real") return;'), batch_script.index('event.stopImmediatePropagation();'))

    def test_server_status_uses_clickable_link_and_independent_stop_control(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertIn('function setServerStatus(url, alreadyRunning = false, prefix = "")', script)
        self.assertIn('bridge("open_url", { url })', script)
        self.assertIn('server_already_running', script)
        self.assertIn('get_server_status', script)
        self.assertIn('id="stopServer" class="ghost server-stop hidden"', page)
        self.assertIn('$("stopServer").addEventListener("click", stopEditorServer)', script)
        self.assertIn('bridge("stop_server", serverPayload())', script)
        self.assertIn('const completionLabel = event.taskState === "partial" ? "background_status_partial" : "done";', script)
        self.assertIn('void checkExistingServer(t(matches ? completionLabel : "ready"));', script)
        self.assertIn('id="refreshServerStatus"', page)
        self.assertIn("SERVER_STATUS_MONITOR_INTERVAL_MS", script)
        self.assertIn("SERVER_STATUS_MONITOR_FAILURE_THRESHOLD", script)
        self.assertIn("async function monitorServerStatus()", script)
        self.assertIn('server_disconnected', script)
        self.assertNotIn('state.serverRunning ? t("server_stop")', script)

    def test_segmentation_preferences_persist_and_refill(self) -> None:
        """Given 断句与标点 fields, When launcher sources are read, Then wiring, refill and preset-apply all persist them (issue #355)."""
        wiring = (ROOT / "web" / "launcher" / "boot" / "launcher-notify-backend.js").read_text(encoding="utf-8")
        startup = (ROOT / "web" / "launcher" / "boot" / "launcher-settings-startup.js").read_text(encoding="utf-8")
        presets = (ROOT / "web" / "launcher" / "presets" / "launcher-presets.js").read_text(encoding="utf-8")
        media_form = (ROOT / "web" / "launcher" / "forms" / "launcher-media-form.js").read_text(encoding="utf-8")
        mock_api = (ROOT / "web" / "launcher" / "boot" / "launcher-mock-api.js").read_text(encoding="utf-8")

        # 快照组装：五字段全量快照由 media-form 域模块提供。
        self.assertIn("function segmentationPrefsPayload()", media_form)
        snapshot_body = media_form.split("function segmentationPrefsPayload()")[1].split("}")[0]
        for field in ("gapSplit", "minLen", "maxLen", "minWords", "maxWords"):
            self.assertIn(f'"{field}"', snapshot_body)

        # 字段监听：input 与 change 都触发防抖保存，并同步 state.config（openSettings 回填以此为源）；
        # 非法值由任务提交校验拦截。
        self.assertIn('const segmentationInputs = ["gapSplit", "minLen", "maxLen", "minWords", "maxWords"]', wiring)
        self.assertIn('$("resetSegmentation").addEventListener("click"', wiring)
        self.assertIn("const snapshot = segmentationPrefsPayload();", wiring)
        self.assertIn("savePrefsDebounced(snapshot);", wiring)
        self.assertIn('$(field).addEventListener("input", persist)', wiring)
        self.assertIn('$(field).addEventListener("change", persist)', wiring)
        self.assertIn("Object.assign(state.config, snapshot)", wiring)

        # 启动（init）与设置面板打开都回填；空值留空，占位符不受影响。五字段同构守护。
        for field in ("gapSplit", "minLen", "maxLen", "minWords", "maxWords"):
            self.assertEqual(startup.count(f'$("{field}").value = state.config.{field} || "";'), 2)

        # 预设覆盖字段后显式持久化（value 赋值不触发 input 事件），并同步 state.config。
        self.assertIn("const segmentationSnapshot = segmentationPrefsPayload();", presets)
        self.assertIn("savePrefsDebounced(segmentationSnapshot);", presets)
        self.assertIn("Object.assign(state.config, segmentationSnapshot);", presets)

        # 浏览器 mock 与真实后端同构：config 载荷与 save_prefs 都支持五键。
        self.assertIn('["gapSplit", "minLen", "maxLen", "minWords", "maxWords"]', mock_api)
        self.assertIn('gapSplit: saved.gapSplit || ""', mock_api)

    def test_launcher_help_menu_and_topbar_links(self) -> None:
        """Given the redesigned shell, When reading the nav, Then GitHub/tutorial live in the help menu and support stays in the top bar."""
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        help_menu = page[page.index('id="helpMenu"'):page.index('id="settingsButton"')]
        self.assertIn('id="helpButton" class="nav-item" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="helpMenu"', page)
        for item in ("helpWhatsNew", "helpGuide", "tutorialVideoLink", "helpReportIssue", "homeLink"):
            self.assertIn(f'id="{item}" type="button" role="menuitem"', help_menu)
        self.assertLess(help_menu.index('id="helpWhatsNew"'), help_menu.index('id="helpGuide"'))
        self.assertLess(help_menu.index('id="helpGuide"'), help_menu.index('id="tutorialVideoLink"'))
        self.assertLess(help_menu.index('id="tutorialVideoLink"'), help_menu.index('id="helpReportIssue"'))
        self.assertLess(help_menu.index('id="helpReportIssue"'), help_menu.index('id="homeLink"'))
        # 第一版只做 UI：新功能与报告问题禁用并标「即将推出」，其余三项可点。
        self.assertIn('id="helpWhatsNew" type="button" role="menuitem">', help_menu)
        self.assertIn('id="helpReportIssue" type="button" role="menuitem" disabled>', help_menu)
        self.assertEqual(help_menu.count('data-i18n="help_coming_soon"'), 1)
        self.assertIn('help_coming_soon: "即将推出"', script)
        self.assertIn('help_coming_soon: "Coming soon"', script)
        self.assertIn('const GUIDE_URL = "https://moyf.github.io/moys-asr-workflow/docs/";', script)
        self.assertIn('$("helpGuide").addEventListener("click", () => bridge("open_url", { url: GUIDE_URL }));', script)
        self.assertIn('$("homeLink").addEventListener("click", () => bridge("open_url", { url: HOME_URL }));', script)
        self.assertIn('const WEBSITE_URL = "https://moyf.github.io/moys-asr-workflow/";', script)
        self.assertIn('$(\"websiteLink\").addEventListener(\"click\", () => bridge(\"open_url\", { url: WEBSITE_URL }));', script)
        topbar = page[page.index('<header class="topbar">'):page.index('</header>', page.index('<header class="topbar">'))]
        self.assertIn('id="supportLink" class="topbar-link" type="button"', topbar)
        self.assertIn('id="themeToggle" class="topbar-icon" type="button"', topbar)
        self.assertNotIn('id="homeLink"', topbar)
        self.assertIn('support_maw: "支持 MAW"', script)
        self.assertIn('support_maw: "Support MAW"', script)
        self.assertIn('id="supportModal" class="modal hidden"', page)
        self.assertIn('src="../../assets/support-qr.png"', page)
        self.assertIn('support_desc: "如果 MAW 对你有帮助，可以前往B站小店赞助！"', script)

    def test_workspace_requests_sync_server_config_from_response(self) -> None:
        script = (ROOT / "web" / "editor/ui/editor-workspaces.js").read_text(encoding="utf-8")

        self.assertIn('async function updateServerWorkspaceSettings(payload)', script)
        self.assertIn('body: JSON.stringify(payload)', script)
        self.assertIn('MaweBoot.SERVER_CONFIG.savedWorkspaces = result.savedWorkspaces || {};', script)
        self.assertIn("MaweBoot.SERVER_CONFIG.activeWorkspaceName = result.activeWorkspaceName || '';", script)
        self.assertIn('MaweBoot.SERVER_CONFIG.autoOpenLastProject = result.autoOpenLastProject !== false;', script)

    def test_saved_workspace_is_kept_in_the_current_select_list(self) -> None:
        script = (ROOT / "web" / "editor/ui/editor-workspaces.js").read_text(encoding="utf-8")

        self.assertIn("MaweBoot.SERVER_CONFIG.savedWorkspaces = { ...getSavedServerWorkspaces(), [name]: workspace };", script)
        self.assertIn("workspacePresetSelect.querySelector('optgroup[data-saved-workspaces]')?.remove();", script)
        self.assertNotIn("当前服务器版本不支持保存布局", script)

    def test_workspace_select_is_owned_by_editor_not_waveform(self) -> None:
        script = (ROOT / "web" / "editor/ui/editor-workspaces.js").read_text(encoding="utf-8")
        media = ROOT / "web/editor/media"
        waveform = "\n".join(path.read_text(encoding="utf-8") for path in [
            media / "waveform.js", *sorted((media / "waveform").glob("*.js")),
        ])

        self.assertNotIn('layoutPresetSelect', waveform)
        self.assertRegex(script, r"const workspacePresetSelect = [^\n]*document\.getElementById\('workspace-preset'\)")
        self.assertIn("workspacePresetSelect?.addEventListener('change', () => applyWorkspaceSelection(workspacePresetSelect.value));", script)

    def test_builtin_workspace_save_uses_its_visible_name(self) -> None:
        script = (ROOT / "web" / "editor/ui/editor-workspaces.js").read_text(encoding="utf-8")

        self.assertIn('function currentWorkspaceDisplayName()', script)
        self.assertIn('const displayName = saveAs ? name : currentWorkspaceDisplayName();', script)
        self.assertIn('已保存工作区：${displayName}', script)
        self.assertIn('[currentBuiltinWorkspaceName]: workspace };', script)

    def test_html_editor_menu_uses_current_labels_and_closes_outside_the_menu(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertIn("用便携编辑器打开", page)
        self.assertIn("打开空白编辑器", page)
        self.assertIn('event.target.closest(".split-wrap")', script)

    def test_launcher_uses_server_as_default_and_hides_mose_in_menu(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        editor_button = page.split('id="openMawe"', 1)[1].split("</button>", 1)[0]
        self.assertIn('class="ghost split-main" type="button"', editor_button)
        self.assertIn('<span data-i18n="start_server_editor">打开编辑器</span>', editor_button)
        self.assertNotIn('id="openMose"', page)
        self.assertNotIn("在 MOSE 中打开", page)
        self.assertIn('$("openMawe").addEventListener("click", () => { void openServerEditor({ resumeLast: true }); })', script)
        self.assertNotIn("openMose", script)
        self.assertNotIn("open_mose", script)
        self.assertFalse(hasattr(LauncherApi, 'open_mose'))
        self.assertIn('async function openServerEditor(', script)
        self.assertIn('bridge("start_server"', script)

    def _assert_retired_tauri_entrypoints_absent(self, root: Path) -> None:
        # Local target/binaries caches are not maintained source or build inputs.
        # Do not require their parent directory to vanish to prove retirement.
        tauri = root / "desktop" / "src-tauri"
        for name in ("src", "Cargo.toml", "Cargo.lock", "build.rs", "tauri.conf.json", "tauri.conf.json5", "Tauri.toml"):
            self.assertFalse((tauri / name).exists(), f"Retired Tauri entrypoint is still present: {name}")
        if tauri.is_dir():
            self.assertEqual(list(tauri.glob("tauri.*.conf.json")), [])
        for package_path in (root / "package.json", root / "desktop" / "package.json"):
            if not package_path.is_file():
                continue
            package = json.loads(package_path.read_text(encoding="utf-8"))
            for command in package.get("scripts", {}).values():
                self.assertNotIn("tauri", command.lower())
            for group in ("dependencies", "devDependencies"):
                self.assertFalse(any(name.startswith("@tauri-apps/") for name in package.get(group, {})))

    def test_retired_tauri_source_and_build_entrypoints_are_absent(self) -> None:
        self._assert_retired_tauri_entrypoints_absent(ROOT)

    def test_tauri_retirement_check_allows_build_residue_but_rejects_active_entrypoints(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            tauri = root / "desktop" / "src-tauri"
            (tauri / "target").mkdir(parents=True)
            (tauri / "binaries").mkdir()
            self._assert_retired_tauri_entrypoints_absent(root)
            (tauri / "Cargo.toml").write_text('[package]\nname = "retired"\n', encoding="utf-8")
            with self.assertRaises(AssertionError):
                self._assert_retired_tauri_entrypoints_absent(root)

    def test_project_change_marks_server_editor_action_for_rebinding(self) -> None:
        script = launcher_sources_text(ROOT)

        self.assertIn('function setJsonPath(path)', script)
        self.assertIn('$("openMawe").classList.add("attention")', script)
        self.assertIn('state.serverProjectPath', script)

    def test_language_filter_hint_is_available_to_single_language_providers(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn('id="languageFilterHint"', page)
        self.assertIn('id="openLanguageSettings"', page)
        self.assertIn('language_filter_hint_prefix: "默认仅显示常用语言', script)
        self.assertIn('language_filter_hint_link: "设置"', script)
        self.assertIn('language_filter_hint_suffix: "中开启。"', script)
        self.assertIn('id="settingsLanguageSection"', page)
        self.assertLess(page.index('id="settingsLanguageSection"'), page.index('data-i18n="settings_file_output"'))
        self.assertNotIn('data-i18n="interface_language_hint"', page)
        self.assertIn('data-i18n="show_rare_langs_hint"', page)
        self.assertIn('show_rare_langs_hint: "显示服务商支持的全部语言。关闭时只显示 8 种常用语言。', script)
        self.assertIn(".settings-language-switch {\n  margin-bottom: 14px;", stylesheet)
        self.assertIn('$("openLanguageSettings").addEventListener("click", () => openSettings("settingsLanguageSection"));', script)
        self.assertIn('$("languageFilterHint").classList.toggle("hidden", showRare || commons.length === 0);', script)
        self.assertIn("const selectedModel = () =>", script)
        self.assertIn("applyProviderLanguages(provider(), selectedModel())", script)

    def test_qwen_audio_launcher_exposes_one_shot_context_and_hotwords_only(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        for field in ("qwenAudioContext", "qwenAudioHotwordsMode", "qwenAudioHotwords", "qwenAudioHotwordsFile", "qwenAudioHotwordWeight"):
            self.assertIn(f'id="{field}"', page)
        self.assertIn('qwenAudioContext: $("qwenAudioContext").value.trim()', script)
        self.assertIn('qwenAudioHotwords: $("qwenAudioHotwords").value.trim()', script)
        self.assertIn('qwenAudioHotwordsMode: $("qwenAudioHotwordsMode").value', script)
        self.assertIn('qwenAudioHotwordsFile: $("qwenAudioHotwordsFile").value.trim()', script)
        self.assertIn('kind: "hotwords"', script)
        self.assertIn('read_hotword_file', script)
        self.assertIn('qwenAudioContextCount', page)
        self.assertIn('classList.toggle("over-limit", count > 400)', script)
        self.assertIn('qwenAudioHotwordsWarning', page)
        self.assertIn('qwen_audio_hotwords_weight_override_hint', script)
        self.assertIn('parseHotwordEntry', script)
        self.assertIn('MAX_SUPER_HOTWORDS = 50', script)
        self.assertNotIn('id="qwenAudioVocabularyId"', page)
        self.assertNotIn("qwenAudioVocabularyId", script)
        self.assertIn('supportsContext', script)

    def test_soniox_launcher_exposes_documented_context_sections(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        for field in (
            "sonioxContextGeneral",
            "sonioxContextText",
            "sonioxContextTerms",
            "sonioxContextTranslationTerms",
        ):
            self.assertIn(f'id="{field}"', page)
        self.assertIn('sonioxContextGeneral: $("sonioxContextGeneral").value.trim()', script)
        self.assertIn('sonioxContextTranslationTerms: $("sonioxContextTranslationTerms").value.trim()', script)
        self.assertIn("soniox_context_count", script)
        self.assertIn("soniox_context_too_long", script)
        self.assertIn('id="sonioxContextCount"', page)
        self.assertNotIn('id="sonioxContextTextCount"', page)
        self.assertNotIn('$("sonioxContextTextCount")', script)
        self.assertIn('soniox_context_text_hint: "适合会议摘要、脚本或参考文档。"', script)
        self.assertIn('soniox_context_text_hint: "Use for summaries, scripts, or reference documents."', script)
        self.assertIn('href="https://soniox.com/docs/stt/concepts/context"', page)
        self.assertIn('soniox_context_docs_link: "查看 context 文档 ↗"', script)
        self.assertIn(
            ".soniox-context-options-grid > .field:first-child {\n  margin-top: 10px;\n}",
            stylesheet,
        )
        self.assertIn(
            ".soniox-context-count {\n  margin-top: 10px;\n}",
            stylesheet,
        )

    def test_multilanguage_launcher_uses_full_width_language_layout(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn('class="language-layout"', page)
        self.assertIn('class="language-side"', page)
        self.assertIn('id="languageGroup" class="adv-group"', page)
        self.assertIn(
            ".adv-group {\n  grid-column: 1 / -1;\n  display: grid;",
            stylesheet,
        )
        self.assertIn(
            ".grid-two:not(.single-language) #languageField .language-layout {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) minmax(220px, .8fr);",
            stylesheet,
        )
        self.assertIn(
            ".grid-two:not(.single-language) #languageField #language {\n  height: 132px;\n  max-height: 132px;\n}",
            stylesheet,
        )

    def test_advanced_options_are_grouped_into_titled_cards(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn('id="segmentationField" class="segmentation-settings-fields"', page)
        self.assertIn('id="advancedParamsGroup" class="adv-group"', page)
        self.assertIn("function syncAdvancedParamsGroup()", script)
        self.assertIn("syncAdvancedParamsGroup();", script)
        self.assertIn('id="qwenAudioOptions" class="adv-group qwen-audio-options hidden"', page)
        self.assertIn('id="sonioxContextOptions" class="adv-group soniox-context-options hidden"', page)
        self.assertIn('data-i18n="asr_local"', page)
        self.assertIn('role="group" data-i18n-aria-label="asr_options"', page)
        self.assertIn('data-i18n="qwen_audio_options_title"', page)
        self.assertIn('id="maxLen" type="number"', page)
        self.assertIn('placeholder="18"', page)
        self.assertIn('id="maxWords" type="number"', page)
        self.assertIn('placeholder="13"', page)
        self.assertIn('id="minWords" type="number"', page)
        self.assertIn('placeholder="3"', page)
        self.assertIn('id="gapSplit" type="number"', page)
        self.assertIn('placeholder="500"', page)
        self.assertIn('advanced_params: "识别参数"', script)
        self.assertIn('advanced_misc: "其他"', script)
        self.assertIn('qwen_audio_options_title: "热词与提示"', script)
        self.assertIn('max_len_placeholder: "默认 18"', script)
        self.assertIn('max_len_placeholder: "Default: 18"', script)
        self.assertIn('max_words_placeholder: "默认 13"', script)
        self.assertIn('max_words_placeholder: "Default: 13"', script)
        self.assertIn('min_words_placeholder: "默认 3"', script)
        self.assertIn('min_words_placeholder: "Default: 3"', script)
        self.assertIn('gap_split_placeholder: "默认 500"', script)
        self.assertIn('gap_split_placeholder: "Default: 500"', script)
        self.assertIn("各语言按停顿时长断句，自动合并短句，超长强制断句。", script)
        self.assertIn("Split at pauses by language. Merge short lines and split lines over the limit.", script)
        self.assertIn('english_segmentation_hint: "在生成英文字幕时，会启用该配置。"', script)
        self.assertIn('english_segmentation_hint: "This configuration is used when generating English subtitles."', script)
        self.assertIn('$("languageGroup").classList.toggle("hidden", current.supportsLanguage === false)', script)
        self.assertIn(".advanced-col {\n  display: grid;\n  grid-template-columns: 1fr 1fr;", stylesheet)
        self.assertIn(".advanced-col #dashscopeRegionHint {\n  grid-column: 1 / -1;\n}", stylesheet)
        self.assertNotRegex(stylesheet, r"\.advanced-col\b[^{}]*\{[^}]*display:\s*contents")

    def test_qwen_regional_settings_live_at_bottom_of_llm_with_advanced_link(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        llm_panel = page.index('data-settings-panel="llm"')
        dashscope_panel = page.index('id="dashscopeRegionPanel"')
        processing_panel = page.index('data-settings-panel="processing"')
        runtime_panel = page.index('data-settings-panel="runtime"')
        ocr_section = page.index('id="ocrSettingsSection"')
        llm_panel_end = page.index('</section>', dashscope_panel)

        self.assertLess(llm_panel, dashscope_panel)
        self.assertLess(dashscope_panel, llm_panel_end)
        self.assertLess(dashscope_panel, processing_panel)
        self.assertLess(runtime_panel, ocr_section)
        self.assertIn('id="regionField" class="field"', page)
        self.assertIn('id="workspaceField" class="field"', page)
        self.assertIn('id="saveDashscopeRegionSettings"', page)
        self.assertIn('data-i18n="settings_dashscope_region">阿里云百炼 地域设置</strong>', page)
        self.assertIn("北京地域选填（推荐），新加坡地域必填。", page)
        self.assertIn('id="dashscopeRegionHint"', page)
        self.assertIn('id="openDashscopeRegionSettings"', page)
        self.assertIn('data-i18n="dashscope_region_hint_link">百炼高级设置</button>', page)
        self.assertIn('<details id="dashscopeRegionOptions">', page)
        self.assertIn('data-i18n="region_warning">切换地域后，现有密钥可能无法使用。中国大陆服务请选择北京（默认），再保存。</p>', page)
        self.assertNotIn('data-i18n="dashscope_region_hint_advanced"', page)
        self.assertIn('$("dashscopeRegionPanel").classList.toggle("hidden", current.id !== "qwen");', script)
        self.assertIn('$("dashscopeRegionHint").classList.toggle("hidden", current.id !== "qwen");', script)
        self.assertIn('$("openDashscopeRegionSettings").addEventListener("click", () => { $("dashscopeRegionOptions").open = true; openSettings("dashscopeRegionPanel"); });', script)
        self.assertRegex(script, r'\$\("saveDashscopeRegionSettings"\)\.addEventListener\("click", async \(\) => \{\s*const payload = \{ \.\.\.formPayload\(\), apiKey: provider\(\)\.apiKey \|\| "" \};\s*await saveKeySettings\(payload,')
        self.assertNotIn("SHOW_REGIONAL_FIELDS", script)
        self.assertNotIn("syncWorkspace", script)
        self.assertIn('data.region === "singapore" && !data.workspaceId', script)

    def test_length_limit_is_not_exposed_in_launcher_ui(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertNotIn('id="lengthLimitField"', page)
        self.assertNotIn('id="lengthLimit"', page)
        self.assertIn('lengthLimit: $("lengthLimit")?.value.trim() || ""', script)
        self.assertIn('if (lengthLimit) lengthLimit.disabled = $("testRun").checked;', script)
        self.assertIn('$("lengthLimitField")?.classList.toggle("hidden", !SHOW_LENGTH_LIMIT_FIELD);', script)

    def test_launcher_language_setting_uses_saved_or_system_preference(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertNotIn('id="langToggle"', page)
        self.assertIn('id="settingsButton" class="nav-item" type="button" data-nav-page="settings"', page)
        self.assertIn('data-i18n="nav_settings"', page)
        languages = page.split('<select id="interfaceLanguage">', 1)[1].split("</select>", 1)[0]
        for preference in ("system", "zh", "zh-TW", "ja", "en"):
            self.assertIn(f'<option value="{preference}"', languages)
        self.assertIn('$("interfaceLanguage").value = state.langPreference', script)
        self.assertIn('$("interfaceZoom").value = String(zoomPercent)', script)
        self.assertIn("refreshLanguagePreference(state.config.guiLang)", script)
        self.assertIn('bridge("save_prefs", { guiLang: preference })', script)
        self.assertNotIn('bridge("save_prefs", { guiLang: state.lang })', script)
        self.assertIn("languagechange", script)

    def test_launcher_section_titles_share_emoji_numbering_and_size(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        # 序号徽章是 SVG keycap（index.html 顶部 sprite 提供 symbol），不再依赖彩色
        # emoji 字体；标题文本由内层 span 的 data-i18n 接管（renderLanguage 用
        # textContent 覆写，会清掉 h2 直接子节点）。
        self.assertNotIn("1️⃣", page)
        for number, expected in (
            ("1", "选择媒体"),
            ("2", "识别设置"),
            ("3", "自动后处理"),
            ("4", "日志"),
        ):
            self.assertIn(f'<use href="#keycap-{number}"></use>', page)
            self.assertIn(f">{expected}</span>", page)
        # 编辑器卡片移到「工程」页（改版阶段 2），不再带转写流程的序号徽章。
        self.assertNotIn('<use href="#keycap-5"></use>', page)
        projects = page[page.index('id="pageProjects"'):page.index('id="pageToolbox"')]
        self.assertIn('id="serverCard" class="card"', projects)
        self.assertIn('<h2 id="serverTitle" data-i18n="project_open_other">打开其他工程</h2>', projects)
        self.assertIn('id="keycap-1"', page)
        # 改版令牌：卡片标题 15px、主文字色（docs/plans/LAUNCHER_REDESIGN.md 字号规则）。
        self.assertIn(".card h2 {\n  margin: 0 0 12px;\n  color: var(--text-primary);\n  font-size: 15px;", stylesheet)

    def test_launcher_theme_round_trips_through_local_config(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        backend = (ROOT / "maw" / "gui_web.py").read_text(encoding="utf-8")

        self.assertIn('id="themeDark"', page)
        self.assertIn('function readStoredTheme()', script)
        self.assertIn('void bridge("save_prefs", { theme: pref })', script)
        self.assertIn('if (isThemePreference(state.config.theme)) { state.theme = state.config.theme;', script)
        self.assertIn('"theme": config.theme', backend)
        self.assertIn('updates["MAW_GUI_THEME"]', backend)

    def test_server_start_button_exposes_disabled_starting_state(self) -> None:
        script = launcher_sources_text(ROOT)

        self.assertIn('const SERVER_STARTING_TEXT', script)
        self.assertIn('SERVER_STARTING_TEXT[state.lang]', script)
        self.assertIn("const editorOpen = Boolean(state.webviewEditorRequestId) && !resumeBrowser;", script)
        self.assertIn("button.disabled = state.serverStarting || editorOpen;", script)
        self.assertIn("state.serverStarting = true;", script)
        self.assertIn("state.serverStarting = false;", script)
        self.assertIn("serverStopping: false", script)
        self.assertIn("if (state.serverStopping) return;", script)
        self.assertIn("state.serverStopping = true;", script)
        self.assertIn("state.serverStopping = false;", script)
        self.assertIn('$("stopServer").disabled = state.serverStarting || state.serverStopping;', script)
        self.assertIn("guiLang: state.langPreference, uiLocale: state.lang", script)

    def test_launcher_log_and_server_notice_layout(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertIn('id="openLogFolder" class="inline-link" type="button" data-i18n="open_log_folder">打开日志文件夹', page)
        self.assertNotIn("📁 打开日志文件夹", page)
        self.assertLess(page.index('<pre id="log"'), page.index('id="openLogFolder"'))
        self.assertRegex(page, r'<div class="project-port">\s*<label for="port"')
        self.assertLess(page.index('id="serverCard"'), page.index('id="port"'))
        self.assertIn('data-i18n="error_open_faq">查看常见问题', page)
        self.assertIn('data-i18n="error_open_issue">打开项目主页', page)
        self.assertIn('error_open_faq: "View FAQ"', script)
        self.assertIn('error_open_issue: "Open project homepage"', script)
        self.assertIn(".error-notice {\n  position: relative;\n  display: flex;\n  flex-direction: column;", stylesheet)
        # Check the responsive footer's declarations, not their order in the stylesheet.
        footer_rules = {
            ".error-notice-footer": ("display: flex", "align-items: center", "flex-wrap: wrap"),
            ".error-notice-actions": ("display: flex", "align-items: center", "justify-content: flex-end", "flex-wrap: wrap", "margin-inline-start: auto"),
            ".error-notice-actions .small": ("width: auto", "min-height: 30px", "max-width: 100%", "white-space: normal", "overflow-wrap: anywhere"),
        }
        for selector, expected in footer_rules.items():
            with self.subTest(selector=selector):
                blocks = re.findall(rf"^{re.escape(selector)}\s*\{{([^{{}}]*)\}}", stylesheet, re.MULTILINE)
                self.assertEqual(len(blocks), 1)
                declarations = {part.strip() for part in blocks[0].split(";")}
                for declaration in expected:
                    self.assertIn(declaration, declarations)
        self.assertIn(".error-notice-close {\n  position: absolute;\n  top: 13px;\n  right: 14px;", stylesheet)
        self.assertNotIn("grid-template-columns: minmax(0, 1fr) minmax(0, 250px) 26px;", stylesheet)
        self.assertNotIn(".error-notice-actions {\n  display: grid;", stylesheet)
        self.assertIn("  margin-bottom: 12px;", stylesheet)

    def test_local_model_preparation_exposes_progress_events_and_cache_heartbeat(self) -> None:
        script = launcher_sources_text(ROOT)
        local_models = (ROOT / "maw" / "local_models.py").read_text(encoding="utf-8")
        backend = (ROOT / "maw" / "gui_web.py").read_text(encoding="utf-8")

        self.assertIn('event.type === "modelProgress"', script)
        self.assertIn('event.type === "localPrepareCancelled"', script)
        self.assertIn("localProgressMessage", script)
        self.assertIn('stopDownload("model", "cancel_local_model", renderLocalModelStatus)', script)
        self.assertIn("已等待", local_models)
        self.assertIn("_prepare_progress_payload", local_models)
        self.assertIn("cacheBytes", local_models)
        self.assertIn('"type": "modelProgress"', backend)
        self.assertIn('"type": "localPrepareCancelled"', backend)

    def test_local_model_paths_are_scoped_to_the_selected_model(self) -> None:
        script = launcher_sources_text(ROOT)

        self.assertIn("localModelPaths", script)
        self.assertIn("syncLocalModelPath(model)", script)
        self.assertIn('status.status === "path_mismatch"', script)

    def test_local_runtime_installation_has_separate_progress_and_repair_controls(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        backend = (ROOT / "maw" / "gui_web.py").read_text(encoding="utf-8")

        self.assertIn('id="installLocalRuntime"', page)
        self.assertIn('id="localRuntimeProgressBar"', page)
        self.assertIn('id="localModelProgress"', page)
        self.assertIn('id="localModelProgressBar"', page)
        # 路径块（可点击打开文件夹）位于状态行上方；detail 与修复按钮同行。
        self.assertIn('id="localRuntimePaths"', page)
        self.assertLess(page.index('id="localRuntimePaths"'), page.index('id="localRuntimeStatus"'))
        self.assertIn('<div class="repair-row">', page)
        self.assertIn('bridge("open_runtime_folder"', script)
        self.assertIn('def open_runtime_folder(', backend)
        self.assertIn("repair: state.config.ocrRuntime?.status === \"broken\"", script)
        self.assertIn('repair: Boolean(runtime.status && runtime.status !== "missing")', script)
        self.assertIn('event.type === "localRuntimeProgress"', script)
        self.assertIn('event.type === "localRuntimeReady"', script)
        self.assertIn('def install_local_runtime(', backend)
        self.assertIn('def cancel_local_runtime(', backend)

    def test_local_runtime_lives_in_settings_runtime_tab_with_advanced_check_link(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        runtime_tab_panel = page.index('data-settings-panel="runtime"')
        runtime_panel = page.index('id="localRuntimePanel"')
        ocr_section = page.index('id="ocrSettingsSection"')
        model_tab_panel = page.index('data-settings-panel="llm"')
        llm_section = page.index('id="llmSettingsSection"')
        local_model_section = page.index('id="localAsrModelSettingsSection"')
        alignment_section = page.index('id="alignmentModelSettingsSection"')
        alignment_section_end = page.index("</section>", alignment_section)
        alignment_section_html = page[alignment_section:alignment_section_end]
        # 本地运行环境仍在 Runtime 页；本地转写和对齐模型共用管理页。
        self.assertLess(runtime_tab_panel, runtime_panel)
        self.assertLess(runtime_tab_panel, ocr_section)
        self.assertLess(ocr_section, runtime_panel)
        # 对齐工具与云端 ASR 共存，Runtime 面板不再受识别方式限制。
        self.assertNotIn('id="localModelRuntimeHintSection"', page)
        self.assertIn('<details id="localRuntimePanel" class="runtime-component">', page)
        self.assertIn('<details id="ocrSettingsSection" class="runtime-component">', page)
        self.assertIn('if (component) component.open = true;', script)
        self.assertNotIn('$("localRuntimePanel").classList.toggle("hidden", !local);', script)
        self.assertLess(model_tab_panel, llm_section)
        self.assertLess(llm_section, page.index('id="settingsModelsPanel"'))
        self.assertLess(page.index('id="settingsModelsPanel"'), local_model_section)
        self.assertLess(local_model_section, alignment_section)
        self.assertIn('data-i18n="settings_local_runtime"', page)
        self.assertIn('id="localRuntimeCheckField"', page)
        self.assertLess(page.index('class="provider-row"'), page.index('id="localRuntimeCheckField"'))
        self.assertLess(page.index('id="modelField"'), page.index('id="localRuntimeCheckField"'))
        self.assertLess(page.index('id="localRuntimeCheckField"'), page.index('id="asrContext"'))
        self.assertIn('data-i18n="settings_local_asr_models"', page)
        self.assertIn('data-i18n="settings_alignment_models"', page)
        self.assertIn('settings_alignment_models: "对齐模型"', script)
        self.assertIn('settings_alignment_models: "Alignment models"', script)
        self.assertIn('id="localModelSettingsEntry"', page)
        self.assertIn('id="openLocalModelSettings"', page)
        self.assertIn('data-i18n="local_model_settings_hint_prefix"', page)
        self.assertIn('data-i18n="local_model_settings_hint_suffix"', page)
        self.assertIn('local_model_settings_hint_prefix: "本地模型的下载和缓存可以在 "', script)
        self.assertIn('local_model_settings_open: "本地转写模型"', script)
        self.assertIn('local_model_settings_hint_suffix: " 中管理。"', script)
        self.assertIn('id="localModelList"', page)
        self.assertLess(page.index('id="localModelPanel"'), page.index('id="localModelList"'))
        self.assertLess(page.index('id="localModelCachePath"'), page.index('id="localModelList"'))
        self.assertLess(page.index('id="localModelList"'), page.index('id="localModelDetails"'))
        self.assertLess(page.index('id="localModelList"'), page.index('id="localModelStatus"'))
        self.assertLess(page.index('id="localModelPath"'), page.index('id="localModelStatus"'))
        self.assertIn('data-i18n="local_model_path">已有模型目录（可选）</label>', page)
        self.assertNotIn('id="localModelHint"', page)
        self.assertIn('id="openLocalRuntimeSettings"', page)
        self.assertIn('settings_local_runtime: "本地运行环境"', script)
        self.assertIn('settings_local_runtime: "Local runtime"', script)
        self.assertIn('local_runtime_configure_prefix: "打开 "', script)
        self.assertIn('local_runtime_configure: "本地运行环境"', script)
        self.assertIn('local_runtime_configure_suffix: " 进行配置"', script)
        self.assertIn('local_runtime_configure_prefix: "open "', script)
        self.assertIn('local_runtime_configure: "Local runtime"', script)
        self.assertIn('local_runtime_configure_suffix: " to configure"', script)
        self.assertIn('id="toggleLocalRuntimeInventory"', page)
        self.assertIn('id="localRuntimeInventory"', page)
        self.assertLess(page.index('id="toggleLocalRuntimeInventory"'), page.index('id="refreshLocalRuntime"'))
        self.assertIn('local_runtime_inventory: "查看运行时清单"', script)
        self.assertIn('local_runtime_inventory: "View runtime inventory"', script)
        self.assertIn('bridge("get_local_runtime_inventory")', script)
        self.assertIn('runtime-inventory-item', stylesheet)
        self.assertIn('local_runtime_view_settings: "在 ⚙️ 设置中查看"', script)
        self.assertIn('local_runtime_view_settings: "View in ⚙️ Settings"', script)
        self.assertIn('function renderLocalRuntimeMissingHint(target)', script)
        self.assertIn('function localRuntimeUpgradeInfo', script)
        self.assertIn('local_runtime_upgrade_action: "升级并验证运行环境"', script)
        self.assertIn('alignment_model_ready: "已下载"', script)
        self.assertIn('alignment_model_missing: "未下载"', script)
        self.assertIn('alignment_model_dependencies_missing: "缺少依赖"', script)
        self.assertIn('function renderAlignmentModelStatus(target, model, status, needsSetup = false)', script)
        self.assertIn('appendAlignmentRuntimeLink(target, false);', script)
        self.assertIn('appendAlignmentRuntimeLink(target, true);', script)
        self.assertIn('openSettings("localRuntimePanel");', script)
        self.assertIn('$("openLocalRuntimeSettings").addEventListener("click", () => { openSettings("localRuntimePanel"); void refreshLocalRuntime(); });', script)
        self.assertIn('openSettings("localAsrModelSettingsSection");', script)
        self.assertIn('local_runtime_ready_prefix: "本地运行环境已就绪，可前往 "', script)
        self.assertIn('local_runtime_ready_link: "本地识别模型"', script)
        self.assertIn('local_runtime_ready_suffix: " 查看和安装本地模型。"', script)
        self.assertIn('function renderLocalRuntimeHint(runtime)', script)
        self.assertIn('renderLocalRuntimeHint(runtime);', script)
        self.assertIn('runtimeHintText(runtime, "local_runtime_ready_hint", "local_runtime_hint")', script)
        self.assertIn('const detail = runtime.detail;', script)
        self.assertIn('data-i18n="settings_ocr_hint"', page)
        self.assertNotIn('localModelHintText(status)', script)
        self.assertNotIn('local_prepare_hint', script)
        self.assertIn('function renderLocalModelList()', script)
        self.assertIn('const models = localModels().filter(model => !model.hidden);', script)
        self.assertIn('button.title = note;', script)
        self.assertIn('noteElement.title = note;', script)
        self.assertIn('button.classList.toggle("ready", ready);', script)
        self.assertIn('status.textContent = ready ? "✓" : "";', script)
        self.assertIn('syncLocalModelPath(model);', script)
        self.assertIn('local_model_list_label: "本地模型列表"', script)
        self.assertIn('local_model_list_label: "Local model list"', script)
        self.assertIn('function localModelBadgeDescriptors(model)', script)
        self.assertIn('function compactModelSize(value)', script)
        self.assertIn('className = "local-model-list-size"', script)
        self.assertIn('className = "local-model-list-title"', script)
        self.assertIn('if (resourceKey) badges.push({ key: resourceKey, kind: "resource", resourceLevel: model?.resourceLevel });', script)
        self.assertIn('low: "resource-low"', script)
        self.assertIn('medium: "resource-medium"', script)
        self.assertIn('high: "resource-high"', script)
        self.assertIn('local_model_badge_word_timestamps', script)
        self.assertNotIn('local_model_badge_size', script)
        self.assertNotIn('local_model_badge_installed_size', script)
        self.assertNotIn('local_model_badge_segment_timestamps', script)
        self.assertIn('appendLocalModelBadges(main, model);', script)
        self.assertIn('className = "local-model-list-meta"', script)
        self.assertIn('status.textContent = ready ? "✓" : "";', script)
        self.assertIn('id="recognitionAlignmentModelField"', page)
        self.assertIn('id="recognitionAlignmentModel"', page)
        self.assertIn('data-i18n="recognition_alignment_model_hint"', page)
        self.assertIn('data-i18n="recognition_alignment_model"', page)
        self.assertLess(page.index('id="asrModelSheet"'), page.index('id="recognitionAlignmentModelField"'))
        self.assertIn('id="localAlignmentModelList"', page)
        self.assertIn('id="localAlignmentModelDetails"', page)
        self.assertIn('class="local-model-list"', alignment_section_html)
        self.assertNotIn('alignment_model_none', alignment_section_html)
        self.assertNotIn('id="localAlignmentModel"', page)
        self.assertIn('alignmentModel: isLocalProvider() ? $("recognitionAlignmentModel").value : ""', script)
        self.assertIn('state.alignmentModelSelection', script)
        self.assertIn('state.alignmentModelManagementId', script)
        self.assertIn('function renderLocalAlignmentModelList(models)', script)
        alignment_management = script[script.index('function renderLocalAlignmentModel()'):script.index('async function refreshLocalRuntime()')]
        self.assertIn('section?.classList.remove("hidden");', alignment_management)
        self.assertNotIn('isLocalProvider()', alignment_management)
        self.assertIn('const needsAlignmentModel = isLocalProvider() && !modelProvidesWordTimestamps();', script)
        self.assertNotIn('section?.classList.toggle("hidden", !needsAlignmentModel);', script)

    def test_launcher_deep_link_scrolls_only_the_settings_container(self) -> None:
        """Given a settings deep link, When opening a section, Then only .settings-scroll moves."""
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")

        self.assertIn('section?.closest(".settings-scroll")', script)
        self.assertIn("section.getBoundingClientRect().top - scroll.getBoundingClientRect().top", script)
        self.assertIn("scroll.scrollTop + viewportPixelsToPage(distance)", script)
        self.assertIn('scroll.scrollTo({ top: Math.max(0, top), behavior: "smooth" })', script)
        self.assertIn(".hint-callout {", stylesheet)
        self.assertNotIn('local_beta_note', page)
        self.assertIn('id="providerNote" class="hint warn hint-callout hidden"', page)
        self.assertIn('background: color-mix(in srgb, var(--amber) 10%, transparent);', stylesheet)
        self.assertIn('grid-template-columns: repeat(2, minmax(0, 1fr));', stylesheet)
        self.assertIn('margin: 12px 0 10px;', stylesheet)
        self.assertIn('.local-model-list-item.ready {', stylesheet)
        self.assertIn('.local-model-list-status.ready {', stylesheet)
        self.assertIn('.local-model-list-meta {', stylesheet)
        self.assertIn('.local-model-list-badges {', stylesheet)
        self.assertIn('.local-model-list-size {', stylesheet)
        self.assertIn('.local-model-list-title {', stylesheet)
        self.assertIn('.local-model-badge.hardware {', stylesheet)
        self.assertIn('.local-model-badge.resource-low {', stylesheet)
        self.assertIn('.local-model-badge.resource-medium {', stylesheet)
        self.assertIn('.local-model-badge.resource-high {', stylesheet)
        self.assertIn('color: #8ecf9b;', stylesheet)
        self.assertIn('color: #d49a4a;', stylesheet)
        self.assertIn('color: #e07a7a;', stylesheet)
        self.assertNotIn('.local-model-badge.size {', stylesheet)
        self.assertIn('.settings-panel {\n  display: flex;\n  flex-direction: column;\n  gap: 12px;', stylesheet)
        self.assertNotIn('.modal-card .settings-section.hidden + .settings-section', stylesheet)

    def test_launcher_modal_and_scroll_fade_visual_updates(self) -> None:
        """Given the beta7 visual feedback, When styling modals, Then cards widen and settings scroll fades at edges."""
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        # 弹窗卡片统一加宽；设置已从弹窗改为页面（改版阶段 2），不再限制弹窗块高。
        self.assertIn("width: min(720px, calc(100vw - 32px));", stylesheet)
        self.assertNotIn("min-block-size: min(680px, calc(100dvh - 36px));", stylesheet)
        # hero 与本地模型面板不再铺渐变底色。
        self.assertNotIn("background: linear-gradient(135deg, var(--accent-tint), transparent 58%), var(--bg-panel);", stylesheet)
        self.assertNotIn("background: linear-gradient(135deg, var(--accent-tint), transparent 75%), var(--bg-input);", stylesheet)
        # 设置滚动区复用工具箱的 scroll-driven 边缘渐隐。
        self.assertIn("@property --settings-top-fade", stylesheet)
        self.assertIn("@property --settings-bottom-fade", stylesheet)
        self.assertEqual(stylesheet.count("animation-timeline: scroll(self), scroll(self);"), 2)

    def test_launcher_localizes_backend_config_labels_in_english_mode(self) -> None:
        """Given backend config labels arrive in Chinese, When the GUI is English, Then ids map to English labels."""
        script = launcher_sources_text(ROOT)
        backend = (ROOT / "maw" / "gui_config.py").read_text(encoding="utf-8")

        self.assertIn('note="轻量多语种识别；原生字词级时间码；可复用 Qwen3-ForcedAligner"', backend)
        self.assertIn('"qwen3-asr-local": "Qwen3-ASR 0.6B (recommended)"', script)
        self.assertIn('"qwen3-asr-local": "Lightweight multilingual recognition with native word/character timestamps; shares the Qwen3-ForcedAligner cache."', script)
        self.assertIn('local: "Local models (Beta)"', script)
        self.assertIn('openai: "OpenAI is used by default; OpenRouter automatically gets the openai/ prefix for built-in models.', script)
        self.assertIn('secondaryKeyUrl', script)
        self.assertIn('openrouterNote', script)
        self.assertIn('priceNote', script)
        self.assertIn('MODEL_PRICING_NOTES_EN', script)
        self.assertIn('"": "Auto detect"', script)
        self.assertIn('function localizedSelectLabel(selectId, item)', script)
        self.assertIn('new Option(localizedSelectLabel(id, item), item.id)', script)
        self.assertIn('function providerNoteText(', script)
        self.assertIn('function modelNoteText(modelItem)', script)
        self.assertIn('function renderModelNote()', script)
        self.assertIn('syncLocalModelPath(model); syncLocalDeviceOptions(model); renderModelNote();', script)
        self.assertIn('"price-note"', script)
        self.assertIn('renderProviderNote(current);', script)
        self.assertIn('renderServerButton(); refillSelectLabels();', script)

    def test_launcher_ignores_runtime_event_payloads_until_fresh_status_is_loaded(self) -> None:
        script = launcher_sources_text(ROOT)

        self.assertIn('const requestId = ++ocrRuntimeRequest;', script)
        self.assertIn('if (requestId !== ocrRuntimeRequest) return result;', script)
        self.assertIn('if (state.localRuntimeInstalling || runtime.status === "installing") {', script)
        self.assertIn('if (!status.status || status.status === "checking")', script)
        self.assertIn('if (state.localRuntimeInstalling || runtime.status === "installing")', script)
        self.assertNotIn('state.config.localRuntime = event.runtime || { status: "ready", ready: true };', script)
        self.assertNotIn('state.config.ocrRuntime = event.runtime || { status: "ready", ready: true };', script)

    def test_ocr_runtime_ready_hint_uses_a_clickable_directory_link(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        backend = (ROOT / "maw" / "gui_web.py").read_text(encoding="utf-8")

        self.assertIn('id="ocrRuntimeHint"', page)
        self.assertIn("function renderOcrRuntimeHint(runtime)", script)
        self.assertIn('bridge("open_runtime_folder", { kind: "ocr-runtime" })', script)
        self.assertIn('elif kind == "ocr-runtime"', backend)

    def test_model_cache_path_saves_without_a_separate_button(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)

        self.assertNotIn('id="saveLocalModelCache"', page)
        self.assertIn('$("localModelCachePath").addEventListener("change"', script)
        self.assertIn('saveLocalModelCache($("localModelCachePath").value)', script)

    def test_attention_button_keeps_amber_hover_style(self) -> None:
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn(".ghost.attention:hover:not(:disabled)", stylesheet)
        self.assertIn("border-color: var(--amber-hover);", stylesheet)

    def test_launcher_guides_auto_llm_setup_to_test_connection(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn('openAutoStep(stepId, "", { highlightConnection: true });', script)
        self.assertIn('function setTestConnectionAttention(attention)', script)
        self.assertIn('setTestConnectionAttention(Boolean(hasApiKey && hasBaseUrl && hasModel && !item?.verified));', script)
        self.assertIn('setTestConnectionAttention(false);', script)
        self.assertIn('id="testLlmConnection"', page)
        self.assertIn('.primary.attention', stylesheet)
        self.assertIn('animation: attention-pulse 1.6s ease-out infinite;', stylesheet)
        self.assertIn('@media (prefers-reduced-motion: reduce)', stylesheet)

    def test_launcher_separates_auto_translation_hints_from_toolbox_hints(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)
        postprocess_script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        self.assertIn('data-i18n="settings_tab_language_models">大语言模型</span></button>', page)
        self.assertIn('settings_tab_llm: "AI 模型"', launcher_script)
        self.assertIn('data-i18n="auto_backfill_subtitles_hint">只把少量外文语句翻译成目标语言。</p>', page)
        self.assertIn('auto_backfill_subtitles_hint: "只把少量外文语句翻译成目标语言。"', launcher_script)
        self.assertIn('data-i18n="backfill_subtitles_hint">适用于仅有少量语音需要翻译的情况', page)
        self.assertIn('$("autoTranslateMergeHint")?.classList.toggle("hidden", !(translateEnabled && !mergeBilingual));', postprocess_script)
        self.assertIn('$("autoTranslateBilingualOrder")?.classList.toggle("hidden", !(translateEnabled && mergeBilingual));', postprocess_script)

    def test_launcher_refreshes_auto_postprocess_state_after_ocr_install(self) -> None:
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")

        self.assertIn('launcherRuntime.onOcrRuntimeChanged = () => {', script)
        self.assertIn('renderAutoPostprocessState();', script)
        self.assertIn('maybeEnablePendingAutoStep();', script)

    def test_launcher_settings_and_toolbox_pages_scroll_independently(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = (ROOT / "web" / "launcher" / "postprocess.js").read_text(encoding="utf-8")
        launcher_script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        # 设置与工具箱都是导航页面：各自滚动区，不再有关闭按钮或抽屉滚轮拦截。
        self.assertIn('<div class="settings-scroll">', page)
        self.assertNotIn('id="toolboxClose"', page)
        self.assertNotIn('id="settingsClose"', page)
        self.assertNotIn('id="settingsModal"', page)
        self.assertNotIn('addEventListener("wheel"', script)
        self.assertIn('settings-scroll', launcher_script)
        self.assertIn('.settings-scroll {', stylesheet)
        self.assertIn('.toolbox-content {', stylesheet)
        self.assertIn('overscroll-behavior: contain;', stylesheet)

    def test_launcher_settings_use_tabs_and_preserve_deep_links(self) -> None:
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        self.assertIn('id="settingsTabList" class="settings-tabs" role="tablist" aria-orientation="vertical"', page)
        for tab, panel in (
            ("settingsGeneralTab", "settingsGeneralPanel"),
            ("settingsLlmTab", "settingsLlmPanel"),
            ("settingsModelsTab", "settingsModelsPanel"),
            ("settingsProcessingTab", "settingsProcessingPanel"),
            ("settingsRuntimeTab", "settingsRuntimePanel"),
            ("settingsAboutTab", "settingsAboutPanel"),
        ):
            self.assertIn(f'id="{tab}"', page)
            self.assertIn(f'aria-controls="{panel}"', page)
            self.assertIn(f'id="{panel}"', page)
        # 运行环境在通用设置组，语言模型和本地模型在 AI 组。
        tabs = page[page.index('id="settingsTabList"'):page.index('id="settingsAboutTab"')]
        order = [tabs.index(f'id="{tab}"') for tab in ("settingsGeneralTab", "settingsProcessingTab", "settingsRuntimeTab", "settingsLlmTab", "settingsModelsTab")]
        self.assertEqual(order, sorted(order))
        self.assertIn('data-i18n="settings_group_about"', tabs)
        self.assertIn('function selectSettingsTab(tabName)', script)
        self.assertIn('function settingsTabForSection(sectionId)', script)
        self.assertIn('selectSettingsTab(settingsTabForSection(sectionId) || activeSettingsTab);', script)
        self.assertIn('showPage("settings");', script)
        self.assertIn('id="pageSettings" class="page hidden" data-page="settings"', page)
        self.assertIn('.settings-tabs {', stylesheet)
        self.assertIn('.settings-tab.active {', stylesheet)
        self.assertIn('.settings-page {', stylesheet)
        self.assertNotIn('.settings-modal-card {', stylesheet)
        self.assertIn('scrollbar-gutter: stable;', stylesheet)
        self.assertIn('settings_tab_llm: "AI 模型"', script)
        self.assertIn('settings_tab_about: "关于与支持"', script)
        self.assertIn('settings_tab_about: "About & support"', script)

    def test_launcher_left_nav_switches_pages(self) -> None:
        """Given the redesigned shell, When reading nav markup and wiring, Then each nav item maps to a page."""
        page = (ROOT / "web" / "launcher" / "index.html").read_text(encoding="utf-8")
        script = launcher_sources_text(ROOT)
        stylesheet = (ROOT / "web" / "launcher" / "launcher.css").read_text(encoding="utf-8")

        nav = page[page.index('id="appNav"'):page.index('</nav>', page.index('id="appNav"'))]
        for nav_id, target in (("navTranscribe", "transcribe"), ("navBatch", "batch"), ("navToolbox", "toolbox"), ("navAI", "ai"), ("navProjects", "projects"), ("settingsButton", "settings")):
            self.assertIn(f'id="{nav_id}" class="nav-item', nav)
            self.assertIn(f'data-nav-page="{target}"', nav)
        self.assertLess(nav.index('id="helpButton"'), nav.index('id="settingsButton"'))
        for page_id, name in (("pageTranscribe", "transcribe"), ("pageProjects", "projects"), ("pageToolbox", "toolbox"), ("pageSettings", "settings")):
            self.assertIn(f'id="{page_id}" class="page', page)
            self.assertIn(f'data-page="{name}"', page)
        self.assertNotIn('id="toolboxFab"', page)
        self.assertIn('launcher/boot/launcher-navigation.js', (ROOT / "web" / "launcher-scripts.txt").read_text(encoding="utf-8"))
        self.assertIn('function showPage(page)', script)
        self.assertIn('function navigateTo(page)', script)
        self.assertIn('launcherRuntime?.setTranscribeMode?.(page === "batch" ? "batch" : "single");', script)
        close = script[script.index("function closeSettings()"):script.index("async function openServerEditor(")]
        self.assertIn('if (activePage !== "settings") return;', close)
        self.assertIn('if (leavingSettings) launcherRuntime?.onSettingsClosed?.();', script)
        self.assertIn('navigateTo(settingsReturnPage);', close)
        self.assertIn('function expandServer(field = "jsonPath")', script)
        # 窄屏导航保留文字，较长的翻译允许折行。
        self.assertRegex(stylesheet, r"@media \(max-width: 760px\) \{\s*\.app-nav \{\s*flex-basis: 64px;[^}]*\}\s*\.nav-item \{\s*width: 56px;")
        self.assertIn('.nav-item > span[data-i18n] { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }', stylesheet)
        for key in ("nav_transcribe", "nav_batch", "nav_toolbox", "nav_ai", "nav_projects", "nav_help", "nav_settings"):
            self.assertEqual(script.count(f"  {key}: "), 2, key)


@final
class DefaultPathsTests(unittest.TestCase):
    def test_default_paths_resolves_frozen_meipass_root(self) -> None:
        """Given PyInstaller 冻结环境, When 解析默认路径, Then 资源根为 _MEIPASS。"""
        with mock.patch.object(sys, "frozen", True, create=True), mock.patch.object(sys, "_MEIPASS", "/opt/app/_internal", create=True):
            paths = default_paths()
        self.assertEqual(paths.launcher_html, Path("/opt/app/_internal/web/launcher/index.html"))
        self.assertEqual(paths.root, Path("/opt/app/_internal"))

    def test_default_paths_uses_repo_root_when_not_frozen(self) -> None:
        """Given 源码运行, When 解析默认路径, Then 资源根为仓库根。"""
        self.assertFalse(getattr(sys, "frozen", False))
        paths = default_paths()
        self.assertEqual(paths.launcher_html, ROOT / "web" / "launcher" / "index.html")


@final
class WaitForServerProbeTests(unittest.TestCase):
    """健康检查必须探测配置的轻量端点，并把 5xx 视为未就绪。"""

    def test_wait_for_server_probes_configured_path(self) -> None:
        seen_paths: list[str] = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                seen_paths.append(self.path)
                self.send_response(HTTPStatus.OK)
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *args: object) -> None:
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}/"
            self.assertTrue(
                _wait_for_server(url, timeout=2.0, probe_path="/api/startup-status", probe_timeout=1.0),
            )
            self.assertEqual(seen_paths, ["/api/startup-status"])
        finally:
            server.shutdown()
            server.server_close()

    def test_wait_for_server_treats_5xx_as_not_ready(self) -> None:
        attempts: list[int] = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                attempts.append(1)
                self.send_response(HTTPStatus.INTERNAL_SERVER_ERROR)
                self.end_headers()

            def log_message(self, *args: object) -> None:
                return

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True).start()
        try:
            url = f"http://127.0.0.1:{server.server_address[1]}/"
            self.assertFalse(_wait_for_server(url, timeout=0.35, probe_timeout=0.2))
            self.assertGreaterEqual(len(attempts), 1)
        finally:
            server.shutdown()
            server.server_close()

    def test_wait_for_server_treats_http_4xx_as_ready(self) -> None:
        error = HTTPError(
            "http://127.0.0.1:8250/api/startup-status",
            HTTPStatus.NOT_FOUND,
            "not found",
            None,
            None,
        )
        with mock.patch("maw.gui_web.urlopen", side_effect=error):
            self.assertTrue(
                _wait_for_server(
                    "http://127.0.0.1:8250/",
                    timeout=0.1,
                    probe_path=EDITOR_HEALTH_PROBE_PATH,
                )
            )

    def test_wait_for_server_caps_probe_timeout_to_remaining_budget(self) -> None:
        probe_timeouts: list[float] = []

        def fail_probe(_url: str, *, timeout: float) -> None:
            probe_timeouts.append(timeout)
            raise URLError("not ready")

        with mock.patch("maw.gui_web.urlopen", side_effect=fail_probe):
            self.assertFalse(
                _wait_for_server(
                    "http://127.0.0.1:8250/",
                    timeout=0.12,
                    probe_timeout=2.0,
                )
            )
        self.assertTrue(probe_timeouts)
        # Allow a small scheduling/clock-resolution margin while ensuring the
        # 2-second per-probe default cannot escape the 120ms total budget.
        self.assertTrue(all(0 < value < 0.2 for value in probe_timeouts))


if __name__ == "__main__":
    unittest.main()
