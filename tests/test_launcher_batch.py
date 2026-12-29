from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from dataclasses import replace
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))


def _canonical_test_path(value: str | os.PathLike[str]) -> str:
    """Compare paths after resolving platform-specific aliases and symlinks."""
    return os.path.normcase(os.path.realpath(os.fspath(value)))

from maw.gui_web import LauncherApi, LauncherPaths  # noqa: E402
from maw.gui_workflow import TranscriptionRequest, TranscriptionResult, build_transcribe_command  # noqa: E402
from maw.launcher_batch import BatchItem, manifest_payload, run_batch  # noqa: E402
from maw.inline_bold import make_inline_bold  # noqa: E402
from maw.launcher_task_workflow import ManagedOutput  # noqa: E402
from maw.postprocess_io import read_project, render_srt  # noqa: E402
from maw.postprocess_pipeline import PipelineResult, PostprocessCancelled, run_postprocess_pipeline  # noqa: E402
from maw.project_tracks import get_main_track, make_project  # noqa: E402
from maw.task_ledger import TaskLedger  # noqa: E402


class BatchRunnerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        # Queue fixtures contain fake media bytes; their statistics duration is unknown.
        self.enterContext(mock.patch("maw.launcher_batch.media_duration_seconds", return_value=None))

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def _items(self, count: int = 3) -> tuple[BatchItem, ...]:
        items = []
        for index in range(count):
            media = self.root / f"clip-{index}.mp3"
            media.write_bytes(b"media")
            items.append(BatchItem(str(index), TranscriptionRequest(media, self.root / f"clip-{index}.srt")))
        return tuple(items)

    def test_moss_srt_only_without_effective_postprocessing_keeps_one_subtitle(self):
        item, = self._items(1)
        # Manuscript matching is skipped in batch mode, so nothing consumes word times.
        plan = {"enabled": True, "steps": [{"id": "match", "enabled": True}]}
        request = replace(item.request, engine="moss", alignment_model="fixture", srt_only=True, postprocess_plan=plan)
        original = request.srt_path.with_suffix(".mosp")
        original.write_bytes(b"existing project")

        def write_pair(path):
            path.write_bytes(b"subtitles")
            path.with_suffix(".mosp").write_bytes(b"project")
            return TranscriptionResult(path, path.with_suffix(".mosp"), None)

        align = mock.Mock(side_effect=lambda *args: write_pair(self.root / "words.srt"))
        output = run_batch([replace(item, request=request)], settings={}, manifest_path=self.root / "manifest.json",
                           cancel_event=threading.Event(), transcribe=lambda req, **kw: write_pair(req.srt_path), align=align)
        result = output["outcomes"][0]
        self.assertEqual(result["status"], "done")
        self.assertEqual(list(self.root.glob("*.srt")), [Path(result["srtPath"])])
        self.assertEqual(list(self.root.glob("*.mosp")), [original])
        self.assertEqual(original.read_bytes(), b"existing project")
        align.assert_not_called()

    def test_moss_batch_aligns_before_postprocessing_and_propagates_output(self):
        item, = self._items(1)
        plan = {"enabled": True, "steps": [{"id": "proofread", "enabled": True}]}
        request = replace(item.request, provider="local", engine="moss", alignment_model="fixture", postprocess_plan=plan, srt_only=True)
        before = TranscriptionResult(self.root / "before.srt", self.root / "before.mosp", None)
        aligned = TranscriptionResult(self.root / "words.srt", self.root / "words.mosp", None)
        recognize, align, process = mock.Mock(return_value=before), mock.Mock(return_value=aligned), mock.Mock(return_value=None)
        cancel = threading.Event()
        output = run_batch([replace(item, request=request)], settings={}, manifest_path=self.root / "manifest.json",
                           cancel_event=cancel, transcribe=recognize, align=align, postprocess=process)
        recognize.assert_called_once()
        align.assert_called_once_with(recognize.call_args.args[0], before, cancel)
        self.assertEqual(process.call_args.kwargs["project_path"], aligned.json_path)
        self.assertEqual(output["outcomes"][0]["srtPath"], str(aligned.srt_path))

    def test_failed_or_cancelled_moss_alignment_never_delivers_unaligned_subtitles(self):
        from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH
        from maw.timestamp_alignment import TimestampAlignmentCancelled

        item, = self._items(1)
        request = replace(item.request, provider="local", engine="moss", alignment_model="fixture")
        for error, status, code in [(OSError(ARTIFACT_PAIR_PARTIAL_PUBLISH), "failed", "alignment_output_incomplete"),
                                    (ValueError("failure"), "failed", "alignment_failed"),
                                    (TimestampAlignmentCancelled("stopped"), "cancelled", None)]:
            with self.subTest(status=status, code=code):
                before = TranscriptionResult(self.root / "before.srt", self.root / "before.mosp", None)
                output = run_batch([replace(item, request=request)], settings={}, manifest_path=self.root / "manifest.json",
                                   cancel_event=threading.Event(), transcribe=mock.Mock(return_value=before),
                                   align=mock.Mock(side_effect=error))
                row, = output["outcomes"]
                self.assertEqual((row["status"], row.get("code")), (status, code))
                self.assertNotIn("srtPath", row)

    def test_srt_only_proofread_review_is_visible_and_does_not_retry(self):
        item, = self._items(1)
        plan = {"enabled": True, "retainIntermediate": False, "steps": [{"id": "proofread", "enabled": True}]}
        request = replace(item.request, postprocess_plan=plan, srt_only=True)
        before = TranscriptionResult(self.root / "before.srt", self.root / "before.mosp", None)
        events = []
        process = mock.Mock(return_value=PipelineResult(self.root / "after.mosp", self.root / "after.srt",
                            self.root / "work", ("proofread",), warnings=("private diagnostic",), proofread_review=True))
        manifest = self.root / "batch.json"
        output = run_batch([replace(item, request=request)], settings={}, manifest_path=manifest,
                           cancel_event=threading.Event(), transcribe=mock.Mock(return_value=before),
                           postprocess=process, on_event=events.append)
        process.assert_called_once()
        row, = output["outcomes"]
        self.assertEqual((row["status"], row["postprocessStatus"], row["jsonPath"]), ("done", "partial", ""))
        saved = json.loads(manifest.read_text(encoding="utf-8"))["items"][0]
        self.assertTrue(saved["reviewRequired"])
        self.assertEqual(saved["postprocessRunDirectory"], str(self.root / "work"))
        logs = [event["message"] for event in events if "校对需人工核查" in event.get("message", "")]
        self.assertIn("/work", logs[0])
        self.assertNotIn(str(self.root), logs[0])
        self.assertNotIn("private diagnostic", str(events))

    def test_runner_is_fifo_and_never_overlaps(self) -> None:
        active = 0
        max_active = 0
        started: list[str] = []

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            started.append(request.media_path.stem)
            time.sleep(0.001)
            active -= 1
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        result = run_batch(self._items(), settings={"model": "shared"}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe)

        self.assertEqual(started, ["clip-0", "clip-1", "clip-2"])
        self.assertEqual(max_active, 1)
        self.assertEqual([item["status"] for item in result["outcomes"]], ["done"] * 3)

    def test_stage_events_are_scoped_to_the_item_and_exclude_child_output(self) -> None:
        events = []

        def transcribe(request, *, cancel_event, on_event):
            on_event("unknown diagnostic that must stay private")
            on_event("[upload] private media path")
            on_event("[upload] still working")
            on_event("[filetrans] 任务状态: RUNNING")
            on_event("[输出] 正在生成 SRT")
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        api = LauncherApi(paths=LauncherPaths(self.root, self.root / ".env", self.root / "launcher.html"),
                          window_getter=lambda: None)
        with mock.patch.object(api, "_emit", side_effect=events.append), \
                mock.patch.object(api, "_ocr_runtime_status", return_value=SimpleNamespace(path=self.root)), \
                mock.patch("maw.gui_web._postprocess_ffmpeg", return_value=None), \
                mock.patch("maw.gui_web.run_transcription", side_effect=transcribe):
            api._batch_main(self._items(2), {}, self.root / "batch.json", threading.Event())
        self.assertEqual(events[-1]["status"], "done")
        stages = [event for event in events if event["type"] == "batch_item_stage"]
        self.assertEqual([(stage["id"], stage["index"], stage["stage"]) for stage in stages],
                         [(str(i), i, key) for i in range(2) for key in ("prepare", "upload", "asr", "write")])
        self.assertNotIn("private", str(events))
        self.assertNotIn("batch_item_stage", (self.root / "batch.json").read_text(encoding="utf-8"))

    def test_failure_isolated_and_later_item_runs(self) -> None:
        started: list[str] = []

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            started.append(request.media_path.stem)
            if request.media_path.stem == "clip-1":
                raise RuntimeError("provider failed")
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        result = run_batch(self._items(), settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe)

        self.assertEqual(started, ["clip-0", "clip-1", "clip-2"])
        self.assertEqual([item["status"] for item in result["outcomes"]], ["done", "failed", "done"])
        self.assertEqual(result["outcomes"][1]["code"], "transcription_failed")
        self.assertEqual(result["outcomes"][1]["error"], "provider failed")

    def test_preparation_failure_before_request_snapshot_does_not_break_batch(self) -> None:
        def transcribe(request, *, cancel_event):
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)
        with mock.patch("maw.launcher_batch._batch_unique_output_path",
                        side_effect=[OSError("unexpected preparation failure"), self.root / "clip-1.srt"]):
            result = run_batch(self._items(2), settings={}, manifest_path=self.root / "manifest.json",
                               cancel_event=threading.Event(), transcribe=transcribe)
        self.assertEqual(result["outcomes"][0]["code"], "transcription_failed")
        self.assertIn("unexpected preparation failure", result["outcomes"][0]["error"])
        self.assertEqual(result["outcomes"][1]["status"], "done")

    def test_api_failure_in_one_item_is_classified_without_stopping_later_items(self) -> None:
        from maw.gui_workflow import TranscriptionProcessError
        detail = "获取上传凭证失败 (HTTP 401): code=InvalidApiKey | request_id=test-request"
        def transcribe(request, *, cancel_event):
            if request.media_path.stem == "clip-0":
                raise TranscriptionProcessError(1, [detail])
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)
        result = run_batch(self._items(2), settings={}, manifest_path=self.root / "manifest.json",
                           cancel_event=threading.Event(), transcribe=transcribe)
        self.assertEqual(result["outcomes"][0]["code"], "asr_auth_failed")
        self.assertIn(detail, result["outcomes"][0]["error"])
        self.assertEqual(result["outcomes"][1]["status"], "done")

    def test_empty_audio_item_skips_postprocess_preserves_diagnosis_and_continues(self) -> None:
        from maw.audio_diagnostics import AudioInputError
        events = []
        def transcribe(request, *, cancel_event):
            if request.media_path.stem == 'clip-0':
                raise AudioInputError('asr_empty_result_multitrack', 'known_count=2, selected audio_index=0')
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix('.mosp'), None)
        manifest = self.root / 'manifest.json'
        result = run_batch(self._items(2), settings={}, manifest_path=manifest,
                           cancel_event=threading.Event(), transcribe=transcribe, on_event=events.append)
        self.assertEqual(result['outcomes'][0]['code'], 'asr_empty_result_multitrack')
        self.assertEqual(result['outcomes'][1]['status'], 'done')
        self.assertIn('known_count=2', manifest.read_text(encoding='utf-8'))
        self.assertTrue(any(event.get('code') == 'asr_empty_result_multitrack' for event in events))

    def test_unknown_audio_probe_extraction_failure_is_friendly_and_batch_continues(self) -> None:
        import subprocess
        from maw.gui_workflow import TranscriptionProcessError
        line = 'subprocess.CalledProcessError: ' + str(subprocess.CalledProcessError(
            1, ['ffmpeg', '-map', '0:a:0', '-vn', 'audio.wav']))
        def transcribe(request, *, cancel_event):
            if request.media_path.stem == 'clip-0':
                raise TranscriptionProcessError(1, [line])
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix('.mosp'), None)
        result = run_batch(self._items(2), settings={}, manifest_path=self.root / 'manifest.json',
                           cancel_event=threading.Event(), transcribe=transcribe)
        self.assertEqual(result['outcomes'][0]['code'], 'audio_extraction_failed')
        self.assertEqual(result['outcomes'][1]['status'], 'done')

    def test_api_failure_does_not_leak_active_key_to_events_or_manifest(self) -> None:
        from dataclasses import replace
        from maw.gui_workflow import TranscriptionProcessError
        key = "test-only-opaque-credential"
        items = tuple(replace(item, request=replace(item.request, api_key=key)) for item in self._items(1))
        events = []
        def transcribe(request, *, cancel_event):
            raise TranscriptionProcessError(1, [f"HTTP 401 | InvalidApiKey | provided: {key} | request_id=test-request"])
        manifest_path = self.root / "manifest.json"
        result = run_batch(items, settings={"apiKey": key}, manifest_path=manifest_path,
                           cancel_event=threading.Event(), transcribe=transcribe, on_event=events.append)
        for text in (json.dumps(result), json.dumps(events), manifest_path.read_text(encoding="utf-8")):
            self.assertNotIn(key, text)
            self.assertIn("test-request", text)
        self.assertEqual(result["outcomes"][0]["code"], "asr_auth_failed")

    def test_file_failure_is_classified_and_later_items_continue(self) -> None:
        import errno
        from maw.file_errors import IntermediateFileError

        def transcribe(request, *, cancel_event):
            if request.media_path.stem == "clip-0":
                raise IntermediateFileError(OSError(errno.ENAMETOOLONG, "File name too long"))
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        result = run_batch(self._items(2), settings={}, manifest_path=self.root / "manifest.json",
                           cancel_event=threading.Event(), transcribe=transcribe)
        self.assertEqual(result["outcomes"][0]["code"], "intermediate_path_too_long")
        self.assertEqual(result["outcomes"][1]["status"], "done")

    def test_cancel_marks_remaining_items_without_running_them(self) -> None:
        cancel = threading.Event()
        started: list[str] = []

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            started.append(request.media_path.stem)
            cancel.set()
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        result = run_batch(self._items(), settings={}, manifest_path=self.root / "manifest.json", cancel_event=cancel, transcribe=transcribe)

        self.assertEqual(started, ["clip-0"])
        self.assertEqual([item["status"] for item in result["outcomes"]], ["done", "cancelled", "cancelled"])
        self.assertEqual(result["status"], "cancelled")

    def test_match_is_disabled_for_batch_postprocess(self) -> None:
        plan = {"enabled": True, "steps": [{"id": "match", "enabled": True}, {"id": "replace", "enabled": True}]}
        seen: list[dict[str, object]] = []

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        def postprocess(plan: dict[str, object], **_kwargs: object) -> None:
            seen.append(plan)

        item = BatchItem("0", TranscriptionRequest(self.root / "clip.mp3", self.root / "clip.srt", postprocess_plan=plan))
        item.request.media_path.write_bytes(b"media")
        run_batch((item,), settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe, postprocess=postprocess)

        steps = seen[0]["steps"]
        assert isinstance(steps, list)
        self.assertFalse(steps[0]["enabled"])
        self.assertTrue(steps[1]["enabled"])

    def test_match_sanitization_disables_empty_postprocess(self) -> None:
        plan = {"enabled": True, "steps": [{"id": "match", "enabled": True}]}
        called = False

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        def postprocess(plan: dict[str, object], **_kwargs: object) -> None:
            nonlocal called
            called = True

        item = BatchItem("0", TranscriptionRequest(self.root / "clip.mp3", self.root / "clip.srt", postprocess_plan=plan))
        item.request.media_path.write_bytes(b"media")
        result = run_batch((item,), settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe, postprocess=postprocess)

        self.assertFalse(called)
        self.assertEqual(result["outcomes"][0]["status"], "done")

    def test_postprocess_result_paths_are_reported(self) -> None:
        plan = {"enabled": True, "steps": [{"id": "replace", "enabled": True}]}
        final_srt = self.root / "final.srt"
        final_json = self.root / "final.mosp"
        final_video = self.root / "final.mp4"

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        def postprocess(plan: dict[str, object], **_kwargs: object) -> object:
            return mock.Mock(srt_path=final_srt, project_path=final_json, html_path=None, translated_srt_path=None, media_path=final_video)

        item = BatchItem("0", TranscriptionRequest(self.root / "clip.mp3", self.root / "clip.srt", postprocess_plan=plan))
        item.request.media_path.write_bytes(b"media")
        result = run_batch((item,), settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe, postprocess=postprocess)

        self.assertEqual(result["outcomes"][0]["srtPath"], str(final_srt))
        self.assertEqual(result["outcomes"][0]["jsonPath"], str(final_json))
        self.assertEqual(result["outcomes"][0]["videoPath"], str(final_video))

    def test_postprocess_cancellation_cancels_remaining_items_and_emits_each(self) -> None:
        events: list[dict[str, object]] = []
        plan = {"enabled": True, "steps": [{"id": "replace", "enabled": True}]}

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        def postprocess(plan: dict[str, object], **_kwargs: object) -> object:
            raise PostprocessCancelled("cancelled")

        result = run_batch(tuple(BatchItem(item.item_id, replace(item.request, postprocess_plan=plan)) for item in self._items()), settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), on_event=events.append, transcribe=transcribe, postprocess=postprocess)

        self.assertEqual([item["status"] for item in result["outcomes"]], ["cancelled", "cancelled", "cancelled"])
        item_events = [event for event in events if event["type"] == "batch_item" and event.get("status") == "cancelled"]
        self.assertEqual([event["id"] for event in item_events], ["0", "1", "2"])

    def _srt_review_batch(self, actions, *, task=None, manual=True):
        items = []
        for item, action in zip(self._items(len(actions)), actions, strict=True):
            step = "cleanup" if action == "cut" else "proofread"
            plan = {"enabled": True, "manualReview": manual, "steps": [{"id": step, "enabled": True}]}
            items.append(replace(item, request=replace(
                item.request, srt_only=True, postprocess_plan=plan,
                postprocess_llm_settings={"deepseek": {"apiKey": "", "model": "offline", "baseUrl": ""}},
            )))
        self.order = []

        def transcribe(request, **kwargs):
            self.order.append("asr")
            cue = dict(id="line", start=0, end=1000, text="今天开始")
            action = actions[self.order.count("asr") - 1]
            if action == "clear":
                cue["inline_bold"] = make_inline_bold(cue["text"], [[0, 2]])
            elif action == "cut":
                cue["text"] = "我们嗯今天开始"
                cue["items"] = [dict(text=c, start=i * 113, end=i * 113 + 81) for i, c in enumerate(cue["text"])]
            data = make_project([cue])
            project = request.srt_path.with_suffix(".mosp")
            project.write_text(json.dumps(data), encoding="utf-8")
            request.srt_path.write_text(render_srt(data), encoding="utf-8")
            return TranscriptionResult(request.srt_path, project, None)

        def review(view):
            self.order.append("review")
            action = actions[self.order.count("review") - 1]
            if action in ("cancel", "markers"):
                return {"action": action}
            decision = {"id": view["groups"][0]["id"], "choice": "accept"}
            if action == "cut":
                return {"action": "apply", "decisions": [decision], "confirmCuts": True}
            if action in ("style", "clear"):
                decision.update(choice="edit", rows=[{
                    "text": "今天开始", "bold": [[0, 2]] if action == "style" else [],
                }])
            if action == "invalid":
                decision["id"] = "unknown"
            return {"action": "apply", "decisions": [decision]}

        def complete(*args, **kwargs):
            self.order.append("model")
            if actions[self.order.count("model") - 1] == "cut":
                return {"timeline": "[c001] 我们~~嗯~~今天开始"}
            return {"groups": [{"source_ids": ["c0001"], "text": "今天开场"}]}

        with (mock.patch("maw.postprocess_pipeline._llm_provider_error", return_value=None),
              mock.patch("maw.postprocess_pipeline.llm_complete", return_value=complete),
              mock.patch("maw.postprocess_pipeline.complete_subtitle_groups", side_effect=complete)):
            return run_batch(
                items, settings={}, manifest_path=self.root / ("managed.json" if task else "legacy.json"),
                cancel_event=task.cancel if task else threading.Event(), task=task, transcribe=transcribe,
                postprocess=partial(run_postprocess_pipeline, review=review), env_path=self.root / "unused",
            )

    def test_srt_only_batch_keeps_project_only_for_review_state(self):
        for managed in (False, True):
            with self.subTest(managed=managed):
                task = TaskLedger(self.root / "ledger").claim("batch") if managed else None
                try:
                    result = self._srt_review_batch(["plain", "style", "clear", "markers", "cut"], task=task)
                finally:
                    if task:
                        task.close()
                self.assertEqual(self.order, ["asr", "model", "review"] * 5)
                plain, styled, cleared, marked, cut = result["outcomes"]
                self.assertTrue(all(row["status"] == "done" for row in result["outcomes"]))
                self.assertFalse(plain.get("jsonPath"))
                self.assertIn("今天开场", Path(plain["srtPath"]).read_text(encoding="utf-8-sig"))
                for item in (styled, cleared, marked, cut):
                    self.assertTrue(Path(item["jsonPath"]).is_file())
                    self.assertFalse(item.get("htmlPath"))
                self.assertIn("inline_bold", get_main_track(read_project(Path(styled["jsonPath"])))["segments"][0])
                self.assertNotIn("inline_bold", get_main_track(read_project(Path(cleared["jsonPath"])))["segments"][0])
                self.assertTrue(read_project(Path(marked["jsonPath"]))["markers"]["items"])
                self.assertTrue(read_project(Path(cut["jsonPath"]))["gap_remove"]["gaps"])
                self.assertIn("我们今天开始", Path(cut["srtPath"]).read_text(encoding="utf-8-sig"))
        automatic = self._srt_review_batch(["clear"], manual=False)
        self.assertEqual(self.order, ["asr", "model"])
        self.assertFalse(automatic["outcomes"][0].get("jsonPath"))

    def test_review_cancellation_or_invalid_choice_stops_next_recognition(self):
        for action, expected in (("cancel", "cancelled"), ("invalid", "failed")):
            with self.subTest(action=action):
                result = self._srt_review_batch([action, "plain"])
                self.assertEqual(self.order, ["asr", "model", "review"])
                self.assertEqual([item["status"] for item in result["outcomes"]], [expected, "cancelled"])

    def test_review_project_publication_resume_reuses_approved_inventory(self):
        ledger = TaskLedger(self.root / "ledger")
        with (closing(ledger.claim("batch")) as task,
              mock.patch("maw.launcher_task_workflow.publish", side_effect=PermissionError("interrupted"))):
            result = self._srt_review_batch(["style"], task=task)
        item, = result["outcomes"]
        self.assertEqual(item["status"], "failed")
        with closing(ledger.claim("batch-item", resume_id=item["taskId"])) as resumed:
            output, stage, data = ManagedOutput.reopen(resumed)
            self.assertEqual(stage, "publish")
            self.assertEqual(set(data["artifactDigests"]), {"srtPath", "jsonPath"})
            delivered = output.resume_publication(data)
        self.assertEqual(self.order, ["asr", "model", "review"])
        saved = read_project(Path(delivered["jsonPath"]))
        self.assertIn("inline_bold", get_main_track(saved)["segments"][0])

    def test_preflight_reservation_and_worker_disk_recheck_keep_their_naming_order(self) -> None:
        from maw import gui_web, launcher_batch

        requested = self.root / "clip.srt"
        reserved = {requested.with_suffix(".mosp")}
        (self.root / "clip-1.srt").touch()
        selected = gui_web._batch_unique_output_path(requested, reserved)
        self.assertEqual(selected.name, "clip-1.srt")
        # A historical HTML file can also appear while the item is queued.
        (self.root / "clip-1-1.edit.html").touch()
        actual = launcher_batch._batch_unique_output_path(selected, set())
        self.assertEqual(actual.name, "clip-1-2.srt")

    def test_batch_allocates_duplicate_requested_outputs(self) -> None:
        requested = self.root / "same.srt"
        items = tuple(BatchItem(str(index), TranscriptionRequest(self.root / f"clip-{index}.mp3", requested)) for index in range(2))
        for item in items:
            item.request.media_path.write_bytes(b"media")

        seen: list[Path] = []

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            seen.append(request.srt_path)
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        run_batch(items, settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe)

        self.assertEqual(len(set(seen)), 2)

    def test_manifest_excludes_secrets(self) -> None:
        manifest = manifest_payload(self._items(1), {"apiKey": "secret", "nested": {"token": "private", "model": "qwen"}})

        text = json.dumps(manifest)
        self.assertNotIn("secret", text)
        self.assertNotIn("private", text)
        self.assertIn("qwen", text)

    def test_manifest_records_per_item_outcomes_atomically(self) -> None:
        item = self._items(1)[0]
        result = run_batch((item,), settings={}, manifest_path=self.root / "nested" / "manifest.json", cancel_event=threading.Event(), transcribe=lambda request, *, cancel_event: TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None))

        manifest = json.loads((self.root / "nested" / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["status"], "done")
        self.assertEqual(manifest["outcomes"], result["outcomes"])
        self.assertEqual(list((self.root / "nested").glob("*.tmp")), [])

    def test_preflight_failure_isolated_to_one_item(self) -> None:
        valid = self._items(2)
        raw = (
            BatchItem("bad", None, "Media file does not exist.", "media_not_found"),
            valid[1],
        )
        started: list[str] = []

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            started.append(request.media_path.stem)
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        result = run_batch(raw, settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe)

        self.assertEqual(started, ["clip-1"])
        self.assertEqual([item["status"] for item in result["outcomes"]], ["failed", "done"])
        self.assertEqual(result["outcomes"][0]["code"], "media_not_found")

    def test_request_none_without_preflight_error_is_isolated(self) -> None:
        valid = self._items(1)[0]
        started: list[str] = []

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            started.append(request.media_path.stem)
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        result = run_batch((BatchItem("invalid", None), valid), settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), transcribe=transcribe)

        self.assertEqual(started, ["clip-0"])
        self.assertEqual([item["status"] for item in result["outcomes"]], ["failed", "done"])
        self.assertEqual(result["outcomes"][0]["code"], "batch_item_invalid")
        self.assertTrue(result["outcomes"][0]["error"])

    def test_timing_keeps_output_when_media_duration_is_known_or_unknown(self) -> None:
        for duration in (10.0, None):
            with self.subTest(duration=duration):
                item = self._items(1)[0]
                item = replace(item, request=replace(item.request, srt_only=True))
                events = []
                subtitle = "1\n00:00:00,000 --> 00:00:01,000\n你好\n"

                def transcribe(request, *, cancel_event):
                    request.srt_path.write_text(subtitle, encoding="utf-8")
                    return TranscriptionResult(request.srt_path, None, None)

                manifest = self.root / "timing-manifest.json"
                with mock.patch("maw.launcher_batch.media_duration_seconds", return_value=duration):
                    result = run_batch((item,), settings={}, manifest_path=manifest,
                        cancel_event=threading.Event(), on_event=events.append, transcribe=transcribe)
                self.assertEqual(result["outcomes"][0]["status"], "done")
                self.assertEqual(item.request.srt_path.read_text(encoding="utf-8"), subtitle)
                self.assertEqual(json.loads(manifest.read_text(encoding="utf-8"))["outcomes"][0]["status"], "done")
                messages = [event.get("message", "") for event in events if event.get("type") == "batch_item_log"]
                self.assertTrue(any("耗时汇总" in message for message in messages))
                self.assertEqual(any("全程耗时为媒体时长的" in message for message in messages), duration is not None)

    def test_partial_postprocess_keeps_outputs_with_actionable_batch_log(self):
        plan = {"enabled": True, "steps": [{"id": "resegment", "enabled": True}]}
        events = []
        path = self.root / "manifest.json"
        item = BatchItem("test", replace(self._items(1)[0].request, postprocess_plan=plan))

        def postprocess(plan, **kwargs):
            for detail in ({"attempt": 2}, {"wait": 2}, {"fallback": 1}, {"fallback": 1, "stopped": 1}):
                kwargs["on_event"]({"stage": "detail", "step": "resegment", "current": 2, "total": 5, **detail})
            return PipelineResult(self.root / "ok.mosp", self.root / "ok.srt", self.root,
                                  ("resegment",), fallback_batches=1, resegment_summary={"stats": {"aiChanges": 3}})

        result = run_batch(
            (item,), settings={}, manifest_path=path, cancel_event=threading.Event(),
            on_event=events.append, postprocess=postprocess,
            transcribe=lambda r, **kw: TranscriptionResult(r.srt_path, r.srt_path.with_suffix(".mosp"), None),
        )
        self.assertEqual(result["postprocessStatus"], "partial")
        self.assertEqual(result["outcomes"][0]["fallbackBatches"], 1)
        self.assertEqual(result["outcomes"][0]["resegmentSummary"]["stats"]["aiChanges"], 3)
        self.assertEqual(json.loads(path.read_text(encoding="utf8"))["items"][0]["postprocessStatus"], "partial")
        log = " ".join(e["message"] for e in events if e["type"] == "batch_item_log")
        for phrase in ("2/5", "第 2 次尝试", "2 秒后重试", "断点校验失败", "已停止新请求", "改用本地规则", "部分完成"):
            self.assertIn(phrase, log)

    def test_batch_passes_ocr_runtime_root_and_routes_pipeline_logs(self) -> None:
        plan = {"enabled": True, "steps": [{"id": "ocr", "enabled": True}]}
        events: list[dict[str, object]] = []
        seen: dict[str, object] = {}

        def transcribe(request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
            return TranscriptionResult(request.srt_path, request.srt_path.with_suffix(".mosp"), None)

        def postprocess(plan: dict[str, object], **kwargs: object) -> object:
            seen.update(kwargs)
            callback = kwargs["on_event"]
            assert callable(callback)
            callback({"message": "OCR progress"})
            return mock.Mock(srt_path=self.root / "final.srt", project_path=self.root / "final.mosp", html_path=None)

        item = BatchItem("item", replace(self._items(1)[0].request, postprocess_plan=plan))
        result = run_batch((item,), settings={}, manifest_path=self.root / "manifest.json", cancel_event=threading.Event(), on_event=events.append, transcribe=transcribe, postprocess=postprocess, ocr_runtime_root=self.root / "ocr-runtime")

        self.assertEqual(seen["ocr_runtime_root"], self.root / "ocr-runtime")
        self.assertTrue(any(event["type"] == "batch_item_log" and event["id"] == "item" for event in events))
        self.assertEqual(result["outcomes"][0]["srtPath"], str(self.root / "final.srt"))


class BatchApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        # This fixture owns no editor server; shutdown must not probe an unrelated local listener.
        self.enterContext(mock.patch("maw.gui_web._wait_for_server", return_value=False))
        self.enterContext(mock.patch("maw.gui_web.probe_audio_tracks", return_value=None))
        self.enterContext(mock.patch("maw.launcher_batch.media_duration_seconds", return_value=None))
        # 批量清单与输出路径用例隔离真实 .env 的输出目录开关
        config_patcher = mock.patch(
            "maw.gui_workflow.effective_config",
            return_value=SimpleNamespace(output_subfolder=False, per_video_subfolder=False, attach_model_name=True),
        )
        config_patcher.start()
        self.addCleanup(config_patcher.stop)
        prefs_patcher = mock.patch("maw.output_naming.subfolder_prefs", return_value=(False, False))
        prefs_patcher.start()
        self.addCleanup(prefs_patcher.stop)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    @staticmethod
    def _blocked_batch_runner(error: Exception | None = None) -> tuple[threading.Event, threading.Event, object]:
        started = threading.Event()
        release = threading.Event()

        def run_batch(*_args: object, **_kwargs: object) -> None:
            started.set()
            release.wait(timeout=5)
            if error is not None:
                raise error

        return started, release, run_batch

    def test_choose_file_returns_all_paths_for_multiple(self) -> None:
        api = LauncherApi(paths=LauncherPaths(Path("."), Path(".env"), Path("launcher.html")), window_getter=lambda: None)
        with mock.patch("maw.gui_web._file_dialog", return_value=("a.mp3", "b.mp3")):
            result = api.choose_file({"kind": "media", "multiple": True})
        self.assertEqual(result, {"ok": True, "path": "a.mp3", "paths": ["a.mp3", "b.mp3"]})
        api.shutdown()

    def test_start_and_cancel_batch_api_contract(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "clip.mp3"
            media.write_bytes(b"media")
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), window_getter=lambda: None)
            with mock.patch("maw.gui_web._request_from_payload") as request_from_payload:
                request_from_payload.return_value = TranscriptionRequest(media, root / "clip.srt")
                with mock.patch("maw.gui_web.run_batch") as run_batch:
                    run_batch.side_effect = lambda *args, **kwargs: None
                    result = api.start_batch_transcription({"items": [{"id": "a", "mediaPath": str(media), "srtPath": str(root / "clip.srt")}], "apiKey": "secret"})
                    self.assertTrue(result["ok"])
                    self.assertEqual(result["itemCount"], 1)
                    cancel_result = api.cancel_batch_transcription()
                    self.assertTrue(cancel_result["ok"])
            api.shutdown()

    def test_start_batch_derives_output_path_when_item_omits_srt_path(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "clip.mp3"
            media.write_bytes(b"media")
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), window_getter=lambda: None)
            started, release, runner = self._blocked_batch_runner()
            with mock.patch("maw.gui_web.run_batch", side_effect=runner) as run_batch:
                result = api.start_batch_transcription({"items": [{"id": "a", "mediaPath": str(media)}], "apiKey": "secret"})
                self.assertTrue(result["ok"])
                self.assertTrue(started.wait(timeout=5))
                worker = api.batch_worker
                self.assertIsNotNone(worker)
                release.set()
                assert worker is not None
                worker.join(timeout=5)
                items = run_batch.call_args.args[0]
                self.assertEqual(items[0].request.srt_path, root / "clip.qwen-audio.srt")
            api.shutdown()

    def test_srt_only_keeps_project_and_track_but_skips_waveform_and_spectrum(self) -> None:
        request = TranscriptionRequest(
            media_path=Path("clip.mp4"), srt_path=Path("clip.srt"), srt_only=True,
            audio_track=1, default_audio_track=0, generate_spectral=True,
        )
        for provider in ("qwen", "local", "openai", "doubao", "bcut", "soniox", "tencent", "moss"):
            with self.subTest(provider=provider):
                command = build_transcribe_command(replace(request, provider=provider), frozen=False)
                self.assertIn("--json", command)
                self.assertEqual(command[command.index("--audio-track") + 1], "1")
                self.assertEqual(command[command.index("--default-audio-track") + 1], "0")
                self.assertNotIn("--with-waveform", command)
                self.assertNotIn("--with-spectral", command)
                regular = build_transcribe_command(replace(request, provider=provider, srt_only=False), frozen=False)
                self.assertIn("--with-waveform", regular)
                self.assertIn("--with-spectral", regular)

    def test_only_project_jobs_queue_background_frames(self) -> None:
        request = TranscriptionRequest(
            media_path=Path("clip.mp4"), srt_path=Path("clip.srt"), srt_only=True,
            generate_keyframes=True, generate_thumbnails=True,
        )
        api = SimpleNamespace(thumbnail_queue=mock.Mock(), paths=SimpleNamespace(env_path=Path(".env")))
        with mock.patch("maw.gui_web.run_transcription") as transcribe, \
                mock.patch("maw.gui_web._postprocess_ffmpeg", return_value=None), \
                mock.patch.dict(os.environ, {"MAW_MEDIA_KEYFRAMES": "1", "MAW_MEDIA_THUMBNAILS": "1"}):
            result = LauncherApi._transcribe_with_background_thumbnails(api, request)
            self.assertIs(result, transcribe.return_value)
            self.assertTrue(transcribe.call_args.args[0].srt_only)
            api.thumbnail_queue.submit.assert_not_called()
            LauncherApi._transcribe_with_background_thumbnails(api, replace(request, srt_only=False))
            api.thumbnail_queue.submit.assert_called_once()
            self.assertTrue(api.thumbnail_queue.submit.call_args.kwargs["exact"])

    def test_moss_batch_checks_saved_aligner_only_when_word_times_are_used(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "clip.wav"
            media.write_bytes(b"fixture")
            api = LauncherApi(paths=LauncherPaths(root, root / "unused", root / "launcher.html"), window_getter=lambda: None)
            self.addCleanup(api.shutdown)
            settings = {"providerId": "local", "modelId": "moss-transcribe-diarize-local", "alignmentModel": "firered",
                        "autoPostprocess": {"enabled": True, "steps": [{"id": "match", "enabled": True}]}}
            payload = {"items": [{"id": "a", "mediaPath": str(media)}], "settings": settings}
            started, release, runner = self._blocked_batch_runner()
            with (mock.patch("maw.gui_web.inspect_local_model", return_value=SimpleNamespace(status="installed", runtime_python="")),
                  mock.patch("maw.gui_web.managed_runtime_status", return_value=SimpleNamespace(ready=False)),
                  mock.patch("maw.gui_web.inspect_alignment_model", side_effect=ValueError("missing aligner")) as inspect,
                  mock.patch("maw.gui_web.run_batch", side_effect=runner) as run):
                self.assertFalse(api.start_batch_transcription(payload)["ok"])
                inspect.assert_called_once()
                inspect.reset_mock()
                settings["batchSrtOnly"] = True
                steps = settings["autoPostprocess"]["steps"]
                steps.append({"id": "replace", "enabled": True, "replacements": [{"source": "a", "target": "b"}]})
                self.assertFalse(api.start_batch_transcription(payload)["ok"])
                inspect.assert_called_once()
                inspect.reset_mock()
                steps.pop()
                result = api.start_batch_transcription(payload)
                self.assertTrue(result["ok"], result)
                self.assertTrue(started.wait(timeout=5))
                worker = api.batch_worker
                release.set()
                worker.join(timeout=5)
                inspect.assert_not_called()
                self.assertEqual(run.call_args.args[0][0].request.alignment_model, "")

    def test_start_batch_srt_only_marks_requests_without_project_artifacts(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "clip.mp3"
            media.write_bytes(b"media")
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), window_getter=lambda: None)
            started, release, runner = self._blocked_batch_runner()
            with mock.patch("maw.gui_web.run_batch", side_effect=runner) as run_batch:
                result = api.start_batch_transcription({
                    "items": [{"id": "a", "mediaPath": str(media)}],
                    "settings": {"apiKey": "secret", "batchSrtOnly": True},
                })
                self.assertTrue(result["ok"])
                self.assertTrue(started.wait(timeout=5))
                worker = api.batch_worker
                self.assertIsNotNone(worker)
                release.set()
                assert worker is not None
                worker.join(timeout=5)
                request = run_batch.call_args.args[0][0].request
                self.assertTrue(request.srt_only)
                self.assertFalse(request.generate_html)
            api.shutdown()

    def test_run_batch_srt_only_omits_project_and_html_paths(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "clip.mp3"
            media.write_bytes(b"media")
            srt = root / "clip.srt"
            project = root / "clip.mosp"
            html = root / "clip.edit.html"
            srt.write_text("1\n00:00:00,000 --> 00:00:01,000\nhello\n", encoding="utf-8")
            project.write_text("{}", encoding="utf-8")
            html.write_text("html", encoding="utf-8")

            def transcribe(_request: TranscriptionRequest, *, cancel_event: threading.Event) -> TranscriptionResult:
                return TranscriptionResult(srt, project, html)

            item = BatchItem("a", TranscriptionRequest(media, srt, srt_only=True))
            result = run_batch(
                (item,),
                settings={},
                manifest_path=root / "manifest.json",
                cancel_event=threading.Event(),
                transcribe=transcribe,
            )

            self.assertEqual(result["outcomes"][0]["srtPath"], str(srt))
            self.assertEqual(result["outcomes"][0]["jsonPath"], "")
            self.assertEqual(result["outcomes"][0]["htmlPath"], "")
            self.assertTrue(srt.is_file())
            self.assertFalse(project.exists())
            self.assertFalse(html.exists())

    def test_batch_main_emits_done_event_when_runner_raises(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "clip.mp3"
            media.write_bytes(b"media")
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), window_getter=lambda: None)
            started, release, runner = self._blocked_batch_runner(RuntimeError("worker exploded"))
            with mock.patch.object(api, "_emit") as emit, mock.patch("maw.gui_web.run_batch", side_effect=runner):
                result = api.start_batch_transcription({"items": [{"id": "a", "mediaPath": str(media), "srtPath": str(root / "clip.srt")}], "apiKey": "secret"})
                self.assertTrue(result["ok"])
                self.assertTrue(started.wait(timeout=5))
                worker = api.batch_worker
                self.assertIsNotNone(worker)
                release.set()
                assert worker is not None
                worker.join(timeout=5)
                self.assertIsNone(api.batch_worker)
                failed_events = [call.args[0] for call in emit.call_args_list if call.args[0].get("type") == "batch_done" and call.args[0].get("status") == "failed"]
                self.assertTrue(failed_events)
                self.assertEqual(failed_events[-1]["total"], 1)
                self.assertIn("worker exploded", str(failed_events[-1].get("error")))
            api.shutdown()

    def test_batch_default_manifest_path_avoids_existing_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            media = root / "clip.mp3"
            media.write_bytes(b"media")
            manifest_root = root / "_maw"
            manifest_root.mkdir()
            existing = manifest_root / "maw-batch-manifest.json"
            existing.write_text("existing", encoding="utf-8")
            api = LauncherApi(paths=LauncherPaths(root, root / ".env", root / "launcher.html"), window_getter=lambda: None)
            with mock.patch("maw.gui_web._request_from_payload", return_value=TranscriptionRequest(media, root / "clip.srt")), mock.patch("maw.gui_web.run_batch"):
                result = api.start_batch_transcription({"items": [{"id": "a", "mediaPath": str(media), "srtPath": str(root / "clip.srt")}], "apiKey": "secret"})
            self.assertTrue(result["ok"])
            self.assertEqual(_canonical_test_path(result["manifestPath"]), _canonical_test_path(manifest_root / "maw-batch-manifest-1.json"))
            api.shutdown()


if __name__ == "__main__":
    unittest.main()
