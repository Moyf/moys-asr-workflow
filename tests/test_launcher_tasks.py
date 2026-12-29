
"""Isolated 2.x task acceptance. No credentials, GPUs, models or live APIs."""

from __future__ import annotations

from contextlib import closing
from dataclasses import replace
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
import wave
from unittest import mock

from maw import gui_platform
from maw import postprocess_llm as llm
from maw import postprocess_pipeline as pipeline
from maw import task_publication as publication
from maw.gui_web import LauncherApi, LauncherPaths, _request_from_payload, PreflightError
from maw.gui_workflow import TranscriptionCancelledError, TranscriptionRequest, TranscriptionResult
from maw.launcher_batch import BatchItem, run_batch
from maw.launcher_task_workflow import ManagedOutput, may_bill
from maw import task_batch_receipt
from maw.transcript import capture_transcript, format_transcript
from maw.project_io import rebase_project_media
from maw.task_ledger import TaskBusy, TaskLedger, TaskReviewBilling, TaskUnavailable
from tests.compact_assertions import CompactContainerAssertions


SRT = "1\n00:00:00,000 --> 00:00:01,000\nsample subtitle\n"


def emit_result(srt: Path, media: Path) -> TranscriptionResult:
    srt.parent.mkdir(parents=True, exist_ok=True)
    srt.write_text(SRT, encoding="utf-8")
    project = srt.with_suffix(".mosp")
    data = rebase_project_media({"segments": [{"start": 0, "end": 1000, "text": "sample subtitle"}]}, project, media_path=media)
    project.write_text(json.dumps(data), encoding="utf-8")
    return TranscriptionResult(srt, project, None)


class TaskAcceptance(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.ledger = TaskLedger(self.root / "ledger")
        self.media = self.root / "sample.wav"
        self.media.write_bytes(b"fixture placeholder not decoded")
        self.enterContext(mock.patch("maw.launcher_batch.media_duration_seconds", return_value=1.0))
        self.request = TranscriptionRequest(self.media, self.root / "output.srt", provider="qwen")
        self.transcribe = mock.Mock(side_effect=lambda request, **_: emit_result(request.srt_path, request.media_path))

    def claim(self, kind="transcription", **kwargs):
        task = self.ledger.claim(kind, **kwargs)
        self.addCleanup(task.close)
        return task

    def test_model_prepare_releases_cache_lease_when_task_already_cancelled(self):
        api = self._launcher()
        task = self.claim("model")
        task.cancel.set()
        lease = mock.Mock()
        target = mock.Mock()
        model = mock.Mock(id="example")
        with (mock.patch("maw.gui_web.try_prepare_lease", return_value=lease),
              mock.patch("maw.gui_web.attempt_marker"),
              mock.patch("maw.gui_web.mark_pending"),
              mock.patch.object(api, "_claim_background", return_value=task)):
            result = api._launch_model_prepare(("local", "example"), model, str(self.root), "", "model", target)
            api.local_prepare_worker.join(10)
        self.assertFalse(api.local_prepare_worker.is_alive())
        self.assertEqual(result["taskId"], task.id)
        target.assert_not_called()
        lease.close.assert_called_once_with()
        self.assertEqual(self.ledger.snapshot(task.id)["state"], "cancelled")

    def test_model_prepare_releases_cache_lease_when_thread_start_fails(self):
        api = self._launcher()
        task = self.claim("model")
        lease = mock.Mock()
        model = mock.Mock(id="example")
        with (mock.patch("maw.gui_web.try_prepare_lease", return_value=lease),
              mock.patch("maw.gui_web.attempt_marker"),
              mock.patch("maw.gui_web.mark_pending"),
              mock.patch.object(api, "_claim_background", return_value=task),
              mock.patch("maw.gui_web.threading.Thread.start", side_effect=RuntimeError("start failed"))):
            with self.assertRaisesRegex(RuntimeError, "start failed"):
                api._launch_model_prepare(("local", "example"), model, str(self.root), "", "model", mock.Mock())
        lease.close.assert_called_once_with()
        self.assertEqual(self.ledger.snapshot(task.id)["state"], "failed")

    def test_concurrent_launchers_allow_one_worker_and_cancel_only_exact_id(self):
        paths = LauncherPaths(self.root, self.root / "fixture-prefs.txt", self.root / "launcher.html")
        with mock.patch("maw.gui_web._sync_local_runtime_root"):
            apis = [LauncherApi(paths=paths, task_ledger=TaskLedger(self.root / "ledger")) for _ in range(3)]
        gate = threading.Event()
        started = threading.Event()
        winner = []
        barrier = threading.Barrier(3)

        def install(_repair, _root, _engine, cancel):
            winner.append(cancel.run)
            started.set()
            gate.wait(8)

        def recognize(_request, cancel):
            winner.append(cancel.run)
            started.set()
            gate.wait(8)

        responses = []
        with (mock.patch("maw.gui_web._request_from_payload", return_value=self.request),
              mock.patch("maw.gui_web._frozen_ffmpeg_preflight", return_value=None),
              mock.patch.object(LauncherApi, "_local_runtime_main", side_effect=install),
              mock.patch.object(LauncherApi, "_worker_main", side_effect=recognize)):
            for api in apis:
                api._trusted_launcher_source = lambda: True

            def invoke(api, action):
                barrier.wait(5)
                responses.append(getattr(api, action)({}))

            calls = [threading.Thread(target=invoke, args=(api, action)) for api, action in zip(
                apis, ["install_local_runtime", "install_local_runtime", "start_transcription"], strict=True)]
            try:
                for call in calls:
                    call.start()
                self.assertTrue(started.wait(5))
                for call in calls:
                    call.join(timeout=6)
                self.assertEqual(len(responses), 3)
                self.assertEqual(sum(bool(response["ok"]) for response in responses), 1)
                task, = winner
                mark = self.ledger.snapshot(task.id)
                self.assertFalse(self.ledger.cancel("c" * 32, kind=task.kind))
                other_kind = "runtime" if task.kind == "transcription" else "transcription"
                self.assertFalse(self.ledger.cancel(task.id, kind=other_kind))
                self.assertEqual(self.ledger.snapshot(task.id), mark)
                self.assertTrue(self.ledger.cancel(task.id, kind=task.kind))
                self.assertTrue(task.cancel.wait(2))
            finally:
                gate.set()
                for api in apis:
                    for worker in (api.worker, api.local_runtime_worker):
                        if worker:
                            worker.join(timeout=8)
        old_id = winner[0].id
        replacement = self.claim()
        self.assertFalse(self.ledger.cancel(old_id, kind="transcription"))
        self.assertFalse(replacement.cancel.is_set())
        self.assertEqual(self.ledger.snapshot(old_id)["state"], "cancelled")

    def test_actual_process_exit_with_unknown_charge_never_resubmits(self):
        program = """
import os, sys
from pathlib import Path
sys.path.insert(0, os.getcwd())
from maw.task_ledger import TaskLedger
task = TaskLedger(Path(sys.argv[1])).claim("transcription")
task.update("transcribe", billing_unknown=True, resumable=False)
print(task.id, flush=True)
input()
os._exit(9)
"""
        with subprocess.Popen([sys.executable, "-I", "-c", program, str(self.ledger.directory)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
            try:
                task_id = child.stdout.readline().strip()
                self.assertEqual(len(task_id), 32)
                with self.assertRaises(TaskBusy):
                    self.ledger.claim("runtime")
                self.ledger.recover()
                self.assertTrue(self.ledger.snapshot(task_id)["billingUnknown"])
                self.assertEqual(self.ledger.snapshot(task_id)["state"], "running")
            finally:
                child.communicate(input="\n", timeout=10)
        self.assertEqual(child.returncode, 9)
        [state] = self.ledger.recent()
        self.assertEqual(state["state"], "needs_attention")
        self.assertFalse(state["canResume"])
        with self.assertRaises(TaskUnavailable):
            self.ledger.claim("transcription", resume_id=task_id)

    def test_new_paid_run_with_uncertain_predecessor_requires_new_confirmation(self):
        prior = self.claim()
        prior.update("transcribe", billing_unknown=True, details={"mediaPath": str(self.media)})
        prior.finish_if_active("failed")
        prior.close()
        with self.assertRaises(TaskReviewBilling):
            self.ledger.claim("transcription", media=(self.media,))
        resumed = self.claim("batch", media=(self.media,), confirmed=True)
        self.assertNotEqual(prior.id, resumed.id)
        self.assertEqual(self.ledger.snapshot(prior.id)["state"], "needs_attention")
        potential = TranscriptionRequest(self.media, self.request.srt_path, provider="local",
                                         postprocess_plan={"enabled": True, "steps": [{"id": "translate", "enabled": True}]})
        self.assertTrue(may_bill(potential))
        self.assertFalse(may_bill(TranscriptionRequest(self.media, self.request.srt_path, provider="local")))

    def test_observer_never_repairs_live_install_metadata(self):
        task = self.claim("runtime")
        repair = mock.Mock()
        other = TaskLedger(self.ledger.directory)
        other.repair_when_idle(repair)
        repair.assert_not_called()
        task.close()
        other.repair_when_idle(repair)
        repair.assert_called_once_with()

    def _launcher(self):
        paths = LauncherPaths(self.root, self.root / "fixture-prefs.txt", self.root / "launcher.html")
        with mock.patch("maw.gui_web._sync_local_runtime_root"):
            api = LauncherApi(paths=paths, task_ledger=TaskLedger(self.ledger.directory))
        api._trusted_launcher_source = lambda: True
        api.pump = mock.Mock()
        return api

    def test_recording_bridge_polls_only_its_admitted_preparation(self):
        api = self._launcher()
        self.assertEqual(api.recording_review_status({})["status"], "idle")
        request = {"scriptText": "Sample line", "transcription": {}}
        with (mock.patch("maw.gui_web._request_from_payload", return_value=self.request),
              mock.patch("maw.gui_web._frozen_ffmpeg_preflight", return_value=None),
              mock.patch("maw.recording_preparation.run_transcription", self.transcribe)):
            accepted = api.start_recording_review(request)
            self.assertTrue(accepted["ok"], accepted)
            self.addCleanup(api._recording_manuscript.cleanup)
            api.worker.join(timeout=5)
            self.assertFalse(api.worker.is_alive())
        task_id = accepted["taskId"]
        status = api.recording_review_status({"taskId": task_id})
        self.assertEqual(status["status"], "ready")
        self.assertEqual(status["taskId"], task_id)
        self.assertEqual(status["projectPath"], self.ledger.snapshot(task_id)["result"]["jsonPath"])
        self.assertTrue(Path(status["projectPath"]).is_file())
        stale = api.recording_review_status({"taskId": "f" * 32 if task_id[0] != "f" else "e" * 32})
        self.assertFalse(stale["ok"])
        self.assertNotIn("projectPath", stale)

    def test_remote_cancel_cannot_slip_through_poll_cache_before_recognition_or_a_paid_step(self):
        for batch in (False, True):
            for before_asr in (True, False):
                with (self.subTest(batch=batch, before_asr=before_asr),
                      closing(self.claim("batch" if batch else "transcription", confirmed=True)) as owner):
                    task = owner.child() if batch else owner
                    output = ManagedOutput.create(task, self.request)
                    if not before_asr:
                        output, result = output.recognize(self.request, self.transcribe)
                    self.transcribe.reset_mock()
                    with mock.patch("maw.task_ledger.time.monotonic", return_value=1_000_000_000):
                        self.assertFalse(task.cancel.is_set())
                        self.assertTrue(TaskLedger(self.ledger.directory).cancel(owner.id))
                        if before_asr:
                            with self.assertRaises(TranscriptionCancelledError):
                                output.recognize(self.request, self.transcribe)
                            self.transcribe.assert_not_called()
                        else:
                            plan = {"enabled": True, "steps": [{"id": "cleanup", "enabled": True}]}
                            with (mock.patch.object(pipeline, "_llm_provider_error", return_value=None),
                                  mock.patch.object(pipeline, "_run_step", side_effect=AssertionError("unexpected call")) as run,
                                  self.assertRaises(pipeline.PostprocessCancelled)):
                                pipeline.run_postprocess_pipeline(
                                    plan, media_path=self.media, project_path=result.json_path, srt_path=result.srt_path,
                                    env_path=self.root / "fixture-prefs.txt", ffmpeg_path=None,
                                    cancel_event=task.cancel, managed=output)
                            run.assert_not_called()
                            saved = pipeline.managed_resume_inputs(output, plan, result.json_path, result.srt_path)
                            self.assertEqual(saved["resume_from"], 0)
                    self.assertFalse(self.ledger.snapshot(task.id)["billingUnknown"])

    def test_older_resumable_item_remains_visible_beyond_thirty_subsequent_items(self):
        first = self.claim()
        first.update("publish", state="failed", resumable=True)
        first.close()
        for _ in range(31):
            later = self.claim()
            later.update("complete", state="succeeded")
            later.close()
        recent = self.ledger.recent()
        self.assertEqual([row["taskId"] for row in recent if row["canResume"]], [first.id])
        self.assertLessEqual(len(recent), 31)

    def test_cancel_before_worker_entry_still_acknowledges_the_exact_launcher_task(self):
        api = self._launcher()
        for kind, terminal in (("transcription", "error"), ("model", "localPrepareCancelled"),
                               ("alignment-model", "alignmentPrepareCancelled"), ("runtime", "localRuntimeCancelled"),
                               ("ocr-runtime", "ocrRuntimeCancelled"), ("batch", "batch_done")):
            with self.subTest(kind=kind):
                task = self.claim(kind)
                task.cancel.set()
                work = mock.Mock()
                api.pump.reset_mock()
                api._background_worker(task, work, (), "admitted")
                work.assert_not_called()
                self.assertEqual(self.ledger.snapshot(task.id)["state"], "cancelled")
                api.pump.enqueue.assert_called_once()
                event = api.pump.enqueue.call_args.args[0]
                self.assertEqual((event["type"], event["taskId"]), (terminal, task.id))
                if kind == "transcription":
                    self.assertEqual(event["code"], "transcription_cancelled")

    def test_initial_storage_failure_unlocks_each_launcher_entry(self):
        api = self._launcher()
        for kind, terminal, code in (("transcription", "error", "background_task_unavailable"),
                                     ("model", "error", "local_prepare_failed"),
                                     ("alignment-model", "error", "alignment_prepare_failed"),
                                     ("runtime", "error", "local_runtime_install_failed"),
                                     ("ocr-runtime", "error", "ocr_runtime_install_failed"),
                                     ("batch", "batch_done", "background_task_unavailable"),
                                     ("recording", "", "")):
            with self.subTest(kind=kind):
                task = self.claim(kind)
                api.pump.reset_mock()
                if kind == "recording":
                    from maw.recording_preparation import RecordingPreparation
                    api._recording_preparation = job = RecordingPreparation(self.request, None)
                    job.cancel = task.cancel
                with mock.patch.object(task, "update", side_effect=OSError("private detail")):
                    api._background_worker(task, self.fail, (), "admitted")
                if kind == "recording":
                    self.assertEqual(api.recording_review_status()["status"], "error")
                else:
                    api.pump.enqueue.assert_called_once()
                    event = api.pump.enqueue.call_args.args[0]
                    self.assertEqual((event["type"], event["code"], event["taskId"]), (terminal, code, task.id))
                    self.assertNotIn("private detail", str(event))

    def test_model_prepare_claim_returns_same_id_yet_ignores_stale_cancel(self):
        api = self._launcher()
        model = mock.Mock(id="example")
        key = ("local", "example", str(self.root), "")
        gate = threading.Event()
        started = threading.Event()
        lease = mock.Mock()

        def prepare(cancel):
            started.set()
            if cancel.wait(4):
                gate.set()
            api._emit({"type": "localPrepareCancelled"})

        with (mock.patch("maw.gui_web.try_prepare_lease", return_value=lease),
              mock.patch("maw.gui_web.attempt_marker"), mock.patch("maw.gui_web.mark_pending")):
            accepted = api._launch_model_prepare(key, model, self.root, "", "model", prepare)
            self.assertTrue(started.wait(2))
            again = api._model_prepare_inflight(key, "model", "local_prepare_running")
            self.assertTrue(again["alreadyPreparing"])
            self.assertEqual(again["taskId"], accepted["taskId"])
            self.assertFalse(api.cancel_local_model({"taskId": "0" * 32})["ok"])
            self.assertFalse(gate.is_set())
            self.assertTrue(api.cancel_local_model({"taskId": accepted["taskId"]})["ok"])
            api.local_prepare_worker.join(5)
        self.assertTrue(gate.is_set())
        self.assertEqual(self.ledger.snapshot(accepted["taskId"])["state"], "cancelled")
        lease.close.assert_called_once()

    def _write_pcm(self, sample):
        with wave.open(str(self.media), "wb") as wav:
            wav.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
            wav.writeframes(sample * 8000)

    def _saved_source(self):
        self._write_pcm(b"\x10\x00")
        plan = {"enabled": True, "steps": [{"id": "replace", "enabled": True, "conversion": "simplified"}]}
        request = TranscriptionRequest(self.media, self.request.srt_path, provider="local", engine="moss",
                                       alignment_model="fixture", postprocess_plan=plan)
        task = self.claim()
        ManagedOutput.create(task, request).recognize(request, self.transcribe)
        task.close()  # interrupted just before alignment
        return task, plan

    def _replace_pcm(self):
        before = self.media.stat()
        self._write_pcm(b"\x20\x00")
        os.utime(self.media, ns=(before.st_atime_ns, before.st_mtime_ns))
        after = self.media.stat()
        self.assertEqual((before.st_size, before.st_mtime_ns), (after.st_size, after.st_mtime_ns))

    def _resume_in_launcher(self, task, plan):
        api = self._launcher()
        finished = threading.Event()
        worker = api._background_worker

        def run(*args):
            try:
                worker(*args)
            finally:
                finished.set()

        with (mock.patch.object(api, "_background_worker", side_effect=run),
              mock.patch.object(api, "_transcribe_with_background_thumbnails") as resend,
              mock.patch.object(api, "_ocr_runtime_status"),
              mock.patch("maw.gui_web._postprocess_ffmpeg", return_value=None),
              mock.patch("maw.gui_web.load_postprocess_plan", return_value=plan)):
            response = api.resume_background_task({"taskId": task.id, "confirmed": True})
            self.assertTrue(response["ok"])
            self.assertTrue(finished.wait(10))
            resend.assert_not_called()
            self.assertEqual(self.transcribe.call_count, 1)
            return api, self.ledger.snapshot(task.id)

    def _resume_source(self, task, plan, *, expect_forward, replace_during_alignment=False):
        def align_source(request, result, cancel):
            if replace_during_alignment:
                self._replace_pcm()
            return result

        def deliver(_plan, *, managed, media_path, project_path, srt_path, **kwargs):
            managed.commit(project_path, srt_path)

        with (mock.patch.object(LauncherApi, "_align_transcription_result", side_effect=align_source) as align,
              mock.patch("maw.gui_web.run_postprocess_pipeline", side_effect=deliver) as process):
            api, state = self._resume_in_launcher(task, plan)
            if expect_forward:
                align.assert_called_once()
                process.assert_called_once()
                self.assertEqual(process.call_args.kwargs["media_path"], self.media)
                self.assertEqual(state["state"], "succeeded")
                self.assertEqual(Path(state["result"]["srtPath"]).read_text(encoding="utf-8"), SRT)
            else:
                self.assertEqual(align.call_count, int(replace_during_alignment))
                process.assert_not_called()
                self.assertEqual(state["state"], "failed")
                self.assertEqual(state["result"], {})
                self.assertEqual(api.pump.enqueue.call_args.args[0]["code"], "background_checkpoint_unavailable")

    def test_partial_alignment_output_cannot_be_retried_or_opened_after_resume(self):
        from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH

        task, plan = self._saved_source()
        with mock.patch.object(LauncherApi, "_align_transcription_result", side_effect=OSError(ARTIFACT_PAIR_PARTIAL_PUBLISH)):
            api, state = self._resume_in_launcher(task, plan)
        self.assertEqual(state["state"], "failed")
        self.assertFalse(state["canResume"])
        self.assertFalse(state["result"])
        error = api.pump.enqueue.call_args.args[0]
        self.assertEqual(error["code"], "alignment_workspace_incomplete")
        self.assertNotIn("原转写仍可打开", error.get("detail", ""))
        self.assertFalse(error["canRetry"])
        self.assertNotIn("originalProjectPath", error)
        self.assertNotIn("originalSrtPath", error)

    def test_partial_alignment_first_attempt_keeps_original_private(self):
        from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH

        task = self.claim()
        api = self._launcher()
        request = TranscriptionRequest(self.media, self.request.srt_path, provider="local", engine="moss",
                                       alignment_model="fixture")
        managed, result = ManagedOutput.create(task, request).recognize(request, self.transcribe)
        with mock.patch.object(api, "_align_transcription_result", side_effect=OSError(ARTIFACT_PAIR_PARTIAL_PUBLISH + "，原转写仍可打开。")):
            api._background_worker(task, api._finish_saved_transcription, (request, result, task.cancel, None, managed), "align")
        state = self.ledger.snapshot(task.id)
        self.assertEqual(state["state"], "failed")
        self.assertFalse(state["canResume"])
        self.assertFalse(state["result"])
        self.assertTrue(result.json_path.exists())
        self.assertTrue(result.srt_path.exists())
        error = api.pump.enqueue.call_args.args[0]
        self.assertEqual(error["code"], "alignment_workspace_incomplete")
        self.assertNotIn("原转写仍可打开", error.get("detail", ""))
        self.assertFalse(error["canRetry"])
        self.assertNotIn("originalProjectPath", error)
        self.assertNotIn("originalSrtPath", error)

    def test_resume_rejects_replaced_pcm_even_when_size_and_mtime_match(self):
        task, plan = self._saved_source()
        self._replace_pcm()
        self._resume_source(task, plan, expect_forward=False)

    def test_changed_media_during_alignment_never_becomes_the_next_checkpoint(self):
        task, plan = self._saved_source()
        self._resume_source(task, plan, expect_forward=False, replace_during_alignment=True)
        retry = self.claim(resume_id=task.id)
        self.assertTrue(retry.checkpoint()[1]["pendingAlignment"])

    def test_cancelled_fingerprinting_never_admits_a_paid_step(self):
        task = self.claim()
        task.cancel.set()
        with self.assertRaises(TranscriptionCancelledError):
            ManagedOutput.create(task, self.request)
        self.assertFalse(self.ledger.snapshot(task.id)["billingUnknown"])

    def test_resume_accepts_unchanged_pcm_without_repeating_recognition(self):
        task, plan = self._saved_source()
        self._resume_source(task, plan, expect_forward=True)

    def _remove_media_digest(self, task):
        _, details = task.checkpoint()
        details.pop("mediaDigest", None)
        with self.ledger._db() as db:
            db.execute("UPDATE tasks SET details=? WHERE id=?", (json.dumps(details), task.id))

    def test_legacy_checkpoint_without_media_digest_cannot_resume_processing(self):
        task, _ = self._saved_source()
        self._remove_media_digest(task)
        self.ledger.recover()
        self.assertFalse(self.ledger.snapshot(task.id)["canResume"])
        with self.assertRaises(TaskUnavailable):
            self.ledger.claim("transcription", resume_id=task.id)
        self.assertEqual(self.transcribe.call_count, 1)

    def test_legacy_publication_can_still_deliver_verified_artifacts(self):
        task = self.claim()
        output, result = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        with mock.patch.object(publication, "_rename_no_replace", side_effect=PermissionError("interrupted")):
            with self.assertRaises(PermissionError):
                output.commit(result.json_path, result.srt_path)
        task.close()
        self._remove_media_digest(task)
        self.ledger.recover()
        self.assertTrue(self.ledger.snapshot(task.id)["canResume"])
        recovered, stage, saved = ManagedOutput.reopen(self.claim(resume_id=task.id))
        self.assertEqual(stage, "publish")
        with mock.patch("maw.launcher_task_workflow._media_digest") as read_media:
            delivered = recovered.resume_publication(saved)
        read_media.assert_not_called()
        self.assertEqual(Path(delivered["srtPath"]).read_text(encoding="utf-8"), SRT)
        self.assertEqual(self.transcribe.call_count, 1)

    def test_only_managed_posix_children_inherit_the_task_lease(self):
        api = self._launcher()
        task = self.claim("runtime")
        fd = task.lease.fileno()

        def spawn():
            gui_platform.popen_process_tree(["synthetic"], pass_fds=(99,))

        with (mock.patch.object(gui_platform, "os", new=mock.Mock()),
              mock.patch.object(gui_platform.subprocess, "Popen") as popen,
              mock.patch.object(gui_platform, "_register_process_job")):
            gui_platform.os.name = "posix"
            spawn()
            api._background_worker(task, spawn, (), "install")
            spawn()
        self.assertEqual([call.kwargs["pass_fds"] for call in popen.call_args_list], [(99,), (99, fd), (99,)])

    def output_request(self, formats, **kwargs):
        return _request_from_payload({
            "mediaPath": str(self.media), "srtPath": str(self.request.srt_path),
            "apiKey": "fixture", "audioTrackCount": 1, "outputFormats": formats, **kwargs,
        }, self.root / "unused")

    def emit_transcript(self, request, **kwargs):
        result = emit_result(request.srt_path, request.media_path)
        path = request.srt_path.with_suffix(".txt")
        with mock.patch.dict(os.environ, {"MAW_INTERNAL_RECOGNITION_STAGE": str(path.parent),
                                         "MAW_INTERNAL_TRANSCRIPT": path.name}):
            capture_transcript({"items": [{"text": "小明"}, {"text": "你好"}], "text": "小明，你好。"})
        return replace(result, variants={"txtPath": path})

    def test_output_names_are_validated_and_expanded_before_transcription(self):
        for value in ("", ".txt", "../evil", r"C:\bad", "CON", "LPT1.test", "a:b", "a\x00b", "bad|name"):
            with self.subTest(value=value), self.assertRaises(PreflightError):
                self.output_request(["txt"], outputNames={"txt": value})
        with self.assertRaises(PreflightError):
            self.output_request(["srt"], outputNames={"txt": "not-selected"})
        request = _request_from_payload({
            "mediaPath": str(self.media), "srtPath": str(self.request.srt_path),
            "apiKey": "fixture", "audioTrackCount": 1, "outputFormats": ["mosp", "txt"],
            "outputNames": {"mosp": "{name}-工程", "txt": "文稿-{name}.TXT"},
        }, self.root / "unused", batch=True)
        self.assertEqual(request.output_names, {"jsonPath": "output-工程.mosp", "txtPath": "文稿-output.txt"})

    def test_custom_names_survive_publication_retry_without_touching_intermediates(self):
        task = self.claim()
        video = self.media.with_suffix(".mp4")
        video.write_bytes(b"fixture")
        with mock.patch("maw.gui_web._postprocess_ffmpeg", return_value=self.media):
            request = self.output_request(["mosp", "txt", "video", "srt"], mediaPath=str(video), outputNames={
                "mosp": "访谈 初稿", "txt": "访谈.txt", "video": "最终成片", "srt": "output.translated",
            })
        output, original = ManagedOutput.create(task, request).recognize(request, self.emit_transcript)
        rendered = output.work / "burned.mp4"
        rendered.write_bytes(b"fixture")
        with mock.patch.object(publication, "_write_artifact", side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                output.commit(original.json_path, original.srt_path, video=rendered, translated=original.srt_path)
        task.close()
        self.ledger.recover()
        recovered, stage, saved = ManagedOutput.reopen(self.claim(resume_id=task.id))
        self.assertEqual(stage, "publish")
        result = recovered.resume_publication(saved)
        for role, name in {"jsonPath": "访谈 初稿.mosp", "txtPath": "访谈.txt", "videoPath": "最终成片.mp4",
                           "srtPath": "output.translated.srt", "translatedSrtPath": "output.translated-1.srt"}.items():
            self.assertEqual(Path(result[role]), output.base / name)
            self.assertTrue(Path(result[role]).is_file())
        self.assertTrue(original.srt_path.exists())
        self.assertEqual(publication.committed_result(output.base, task.id), result)

    def test_transcript_uses_speaker_and_pause_without_caption_breaks(self):
        cues = [{"text": "你好，", "speaker": 0, "end": 123},
                {"text": "世界！", "speaker": 0, "end": 1000},
                {"text": "Hello", "speaker": 0, "start": 1800},
                {"text": "there.", "speaker": 0},
                {"text": "好。", "speaker": 1}]
        self.assertEqual(format_transcript(cues), "你好，世界！\n\nHello there.\n\n好。\n")

    def test_local_transcript_preserves_unsplit_text_and_breaks_at_sentence_end(self):
        from maw.local_asr import LocalTranscription

        sentence = "这是一个完整的句子。"
        raw = LocalTranscription(text=sentence * 19, language="zh", model="fixture", items=[], segments=[])
        with mock.patch.dict(os.environ, {"MAW_INTERNAL_RECOGNITION_STAGE": str(self.root),
                                         "MAW_INTERNAL_TRANSCRIPT": "local.txt"}):
            capture_transcript(raw)
        self.assertEqual((self.root / "local.txt").read_text(encoding="utf-8"), sentence * 18 + "\n\n" + sentence + "\n")

    def test_output_plan_validates_before_recognition_and_burns_only_video(self):
        for formats in ([], ["unknown"], ["video"], "txt"):
            with self.assertRaises(PreflightError):
                self.output_request(formats)
        audio = self.output_request(["txt", "video"])
        self.assertTrue(audio.transcript and audio.omit_srt and audio.srt_only)
        self.assertIsNone(audio.postprocess_plan)
        video = self.media.with_suffix(".mp4")
        video.write_bytes(b"placeholder")
        with mock.patch("maw.gui_web._postprocess_ffmpeg", return_value=self.media):
            for enabled in (True, False):
                job = self.output_request(["video"], mediaPath=str(video), autoPostprocess={
                    "enabled": enabled, "steps": [{"id": "burn", "enabled": True}],
                })
                self.assertEqual([step["id"] for step in pipeline.enabled_steps(job.postprocess_plan)], ["burn"])
                self.assertTrue(job.omit_srt and job.srt_only)
        default = self.output_request(["srt", "mosp"])
        self.assertFalse(default.omit_srt or default.srt_only or default.transcript)
        only = self.output_request(["mosp"])
        task = self.claim()
        output, original = ManagedOutput.create(task, only).recognize(only, self.transcribe)
        result = output.commit(original.json_path, original.srt_path)
        self.assertEqual(set(result), {"jsonPath", "completionManifestPath"})

    def test_txt_only_batch_shares_fixed_edits_and_skips_subtitle_processing(self):
        request = self.output_request(["txt"], autoPostprocess={"enabled": True, "steps": [
            {"id": "replace", "enabled": True, "replacements": [{"source": "小明", "target": "明明"}]},
            {"id": "proofread", "enabled": True},
        ]})
        self.assertIsNone(request.postprocess_plan)
        task = self.claim("batch")
        result = run_batch([BatchItem("a", request), BatchItem("b", request)], settings={},
                           manifest_path=self.root / "batch.json", task=task, transcribe=self.emit_transcript,
                           cancel_event=task.cancel, env_path=self.root / "unused")
        self.assertEqual(len(result["outcomes"]), 2)
        for row in result["outcomes"]:
            self.assertEqual(row["status"], "done")
            self.assertNotIn("jsonPath", row)
            self.assertNotIn("srtPath", row)
            self.assertEqual(Path(row["txtPath"]).read_text(encoding="utf-8"), "明明，你好。\n")
        self.assertNotEqual(result["outcomes"][0]["txtPath"], result["outcomes"][1]["txtPath"])

    def test_txt_only_checkpoint_reopens_without_srt(self):
        request = self.output_request(["txt"])
        task = self.claim()
        output, original = ManagedOutput.create(task, request).recognize(request, self.emit_transcript)
        with mock.patch.object(publication, "_write_artifact", side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                output.commit(original.json_path, original.srt_path)
        task.close()
        self.ledger.recover()
        recovered, stage, saved = ManagedOutput.reopen(self.claim(resume_id=task.id))
        self.assertEqual(stage, "publish")
        result = recovered.resume_publication(saved)
        self.assertEqual(set(result), {"txtPath", "completionManifestPath"})
        self.assertEqual(publication.committed_result(output.base, task.id), result)

    def test_second_output_failure_hides_the_entire_group_and_resume_publishes_without_recognition(self):
        task = self.claim()
        output, original = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        self.request.srt_path.write_text("user file", encoding="utf-8")
        write = publication._write_artifact

        def fail_second(artifact, staged, final, cancel):
            if artifact.role == "jsonPath":
                raise PermissionError("injected second artifact failure")
            return write(artifact, staged, final, cancel)

        with mock.patch.object(publication, "_write_artifact", side_effect=fail_second):
            with self.assertRaises(PermissionError):
                output.commit(original.json_path, original.srt_path)
        self.assertFalse(output.base.exists())
        self.assertEqual(self.request.srt_path.read_text(encoding="utf-8"), "user file")
        self.assertEqual(len(list(self.root.glob(".maw-incomplete-*"))), 1)
        self.assertEqual(task.ledger.snapshot(task.id)["result"], {})
        task.close()  # simulate process lost between persisted publish intent and completion
        self.ledger.recover()
        self.assertTrue(self.ledger.snapshot(task.id)["canResume"])
        restarted = self.claim(resume_id=task.id)
        recovered, stage, saved = ManagedOutput.reopen(restarted)
        self.assertEqual(stage, "publish")
        result = recovered.resume_publication(saved)
        self.assertEqual(self.transcribe.call_count, 1)
        self.assertEqual(self.ledger.snapshot(task.id)["state"], "succeeded")
        self.assertEqual(publication.committed_result(output.base, task.id), result)
        project = Path(result["jsonPath"])
        self.assertEqual((project.parent / json.loads(project.read_text(encoding="utf-8"))["media"]).resolve(), self.media)
        self.assertEqual(Path(result["srtPath"]).read_text(encoding="utf-8"), SRT)
        self.assertEqual(self.request.srt_path.read_text(encoding="utf-8"), "user file")

    def test_publication_refuses_racing_foreign_destination(self):
        task = self.claim()
        output, original = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        rename = publication._rename_no_replace

        def race(staged, final):
            final.mkdir()
            # Even an empty late directory is not ours; no replacement.
            rename(staged, final)

        with mock.patch.object(publication, "_rename_no_replace", side_effect=race):
            with self.assertRaises(OSError):
                output.commit(original.json_path, original.srt_path)
        self.assertTrue(output.base.is_dir())
        self.assertEqual(list(output.base.iterdir()), [])
        self.assertEqual(len(list(self.root.glob(".maw-incomplete-*"))), 1)

    def test_restart_recovers_exact_receipt_after_rename_and_does_not_republish(self):
        task = self.claim()
        output, original = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        update = task.update

        def fail_terminal(stage, **kwargs):
            if stage == "complete":
                raise OSError("simulated exit before final ledger write")
            return update(stage, **kwargs)

        with mock.patch.object(task, "update", side_effect=fail_terminal):
            with self.assertRaises(OSError):
                output.commit(original.json_path, original.srt_path)
        receipt = output.base / publication.MANIFEST
        before = receipt.stat()
        task.close()
        recovered, _, data = ManagedOutput.reopen(self.claim(resume_id=task.id))
        with mock.patch.object(publication, "_rename_no_replace") as rename:
            self.assertEqual(recovered.resume_publication(data)["completionManifestPath"], str(receipt))
            rename.assert_not_called()
        self.assertEqual(receipt.stat().st_mtime_ns, before.st_mtime_ns)
        self.assertEqual(self.transcribe.call_count, 1)

    def test_stage_replacement_preserves_foreign_file_and_never_publishes(self):
        task = self.claim()
        output, original = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        write = publication._write_artifact
        victim = None

        def move_stage(artifact, staged, final, cancel):
            nonlocal victim
            result = write(artifact, staged, final, cancel)
            stage = staged.parent
            if victim is None:
                stage.rename(stage.with_name("moved-stage"))
                stage.mkdir()
                victim = stage / staged.name
                victim.write_text("belongs to somebody else", encoding="utf-8")
            return result

        with mock.patch.object(publication, "_write_artifact", side_effect=move_stage):
            with self.assertRaises(ValueError):
                output.commit(original.json_path, original.srt_path)
        self.assertEqual(victim.read_text(encoding="utf-8"), "belongs to somebody else")
        self.assertFalse(output.base.exists())

    def test_never_publish_video_or_comparison_from_outside_owned_workspace(self):
        task = self.claim()
        output, original = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        for options in ({"comparisons": [self.media]}, {"comparisons": [original.srt_path, self.media]}, {"video": self.media}):
            with self.assertRaises(ValueError):
                output.commit(original.json_path, original.srt_path, **options)
        self.assertFalse(output.base.exists())

    def test_moss_batch_aligns_before_review_and_keeps_private_evidence_for_srt(self):
        task = self.claim("batch")
        events = []
        manifest = self.root / "batch.json"
        plan = {"enabled": True, "retainIntermediate": False, "steps": [{"id": "proofread", "enabled": True}]}
        request = TranscriptionRequest(
            self.media, self.request.srt_path, provider="local", engine="moss", alignment_model="fixture",
            srt_only=True, postprocess_plan=plan,
            postprocess_llm_settings={"deepseek": {"apiKey": "fixture", "baseUrl": "https://example.invalid",
                                                   "model": "fake", "verified": "1"}},
        )

        def align(_request, source, cancel):
            return emit_result(source.srt_path.with_name("words.srt"), self.media)

        def process(plan, **kwargs):
            self.assertEqual(kwargs["project_path"].name, "words.mosp")
            self.assertFalse(kwargs["managed"].task.checkpoint()[1]["pendingAlignment"])
            return pipeline.run_postprocess_pipeline(plan, **kwargs)

        reply = {"groups": [{"id": "c0001", "text": "sample subtitle"}],
                 "annotations": [{"source_ids": ["c0001"], "kind": "review", "message": "Check name"}]}
        with mock.patch.object(pipeline, "complete_subtitle_groups", return_value=reply) as complete:
            result = run_batch([BatchItem("a", request)], settings={}, manifest_path=manifest, task=task,
                               transcribe=self.transcribe, align=align, postprocess=process, cancel_event=task.cancel,
                               stage_for_line=lambda *_: "", env_path=self.root / "unused", on_event=events.append)
        complete.assert_called_once()
        self.transcribe.assert_called_once()
        self.assertEqual([e["stage"] for e in events if e["type"] == "batch_item_stage"], ["prepare", "align", "post"])
        row, = result["outcomes"]
        self.assertEqual((result["status"], row["status"], row["postprocessStatus"]), ("partial", "partial", "partial"))
        self.assertTrue(row["reviewRequired"])
        self.assertFalse(self.ledger.snapshot(row["taskId"])["canResume"])
        self.assertNotIn("jsonPath", row)
        self.assertTrue(Path(row["srtPath"]).is_file())
        self.assertNotIn("postprocessRunDirectory", manifest.read_text(encoding="utf-8"))
        run = self.ledger.directory / "work" / row["taskId"] / "postprocess"
        step = json.loads((run / "manifest.json").read_text(encoding="utf-8"))["steps"][0]
        self.assertTrue(step["reviewRequired"])
        self.assertTrue(Path(step["projectPath"]).is_file())
        log = next(e["message"] for e in events if "校对需人工核查" in e.get("message", ""))
        self.assertIn(row["taskId"], log)
        self.assertNotIn(str(self.root), log)

    def test_moss_batch_partial_alignment_never_publishes_or_retries(self):
        from maw.postprocess_io import ARTIFACT_PAIR_PARTIAL_PUBLISH

        task = self.claim("batch")
        request = TranscriptionRequest(self.media, self.request.srt_path, provider="local",
                                       engine="moss", alignment_model="fixture")
        align = mock.Mock(side_effect=OSError(ARTIFACT_PAIR_PARTIAL_PUBLISH + "，原转写仍可打开。"))
        result = run_batch([BatchItem("a", request)], settings={}, manifest_path=self.root / "batch.json",
                           task=task, cancel_event=task.cancel, transcribe=self.transcribe, align=align)
        row, = result["outcomes"]
        self.assertEqual((row["status"], row["code"]), ("failed", "alignment_workspace_incomplete"))
        self.assertNotIn("原转写仍可打开", row["error"])
        state = self.ledger.snapshot(row["taskId"])
        self.assertFalse(state["canResume"])
        self.assertFalse(state["result"])
        self.transcribe.assert_called_once()
        align.assert_called_once()

    def test_managed_batch_records_item_outcomes_and_commits_only_successful_groups(self):
        task = self.claim("batch")
        target = self.root / "batch-completion.json"
        events = []
        items = [BatchItem("good", self.request), BatchItem("bad", self.request), BatchItem("invalid", None, "UI-only error detail")]

        def transcribe(request, **kwargs):
            if self.transcribe.call_count:
                raise RuntimeError("provider may have accepted the second call")
            return self.transcribe(request, **kwargs)

        result = run_batch(items, settings={"apiKey": "never-persisted"}, manifest_path=target,
                           cancel_event=task.cancel, on_event=events.append, transcribe=transcribe, task=task)
        self.assertEqual(result["status"], "partial")
        outcomes = result["outcomes"]
        self.assertEqual([item["status"] for item in outcomes], ["done", "failed", "failed"])
        good, bad, _ = [self.ledger.snapshot(item["taskId"]) for item in outcomes]
        self.assertEqual(good["parentTaskId"], task.id)
        self.assertIsNotNone(good["result"]["completionManifestPath"])
        self.assertEqual(bad["state"], "needs_attention")
        self.assertEqual(bad["result"], {})
        self.assertEqual(self.ledger.snapshot(task.id)["result"]["failed"], 2)
        self.assertNotIn("never-persisted", target.read_text(encoding="utf-8"))
        terminal = [event for event in events if event["type"] == "batch_item" and event["status"] != "running"]
        self.assertEqual([event["batchTaskId"] for event in terminal], [task.id] * len(items))
        self.assertEqual([event["taskId"] for event in terminal], [outcome["taskId"] for outcome in outcomes])
        self.assertEqual(events[-1]["outcomes"][2]["error"], "UI-only error detail")
        receipt = json.loads(target.read_text(encoding="utf-8"))
        for key in ("items", "outcomes"):
            self.assertNotIn("error", receipt[key][2])
            self.assertNotIn("UI-only error detail", str(receipt[key]))
        self.assertEqual(events[-1]["status"], "partial")
        self.assertEqual(len(list(self.root.glob("*-MAW-*"))), 1)

    def test_batch_restart_reconciles_exact_report_without_running_items(self):
        task = self.claim("batch")
        target = self.root / "finished.json"
        original = task.update

        def interrupt(stage, **kwargs):
            if stage == "complete":
                raise RuntimeError("exit before the final database write")
            return original(stage, **kwargs)

        with mock.patch.object(task, "update", side_effect=interrupt):
            with self.assertRaises(RuntimeError):
                run_batch([BatchItem("one", self.request)], settings={}, manifest_path=target,
                          cancel_event=task.cancel, transcribe=self.transcribe, task=task)
        self.assertTrue(target.is_file())
        self.assertNotIn("manifestPath", self.ledger.snapshot(task.id)["result"])
        task.close()
        report = next(row for row in self.ledger.recent() if row["taskId"] == task.id)
        self.assertEqual(report["state"], "succeeded")
        self.assertEqual(report["result"]["manifestPath"], str(target))
        self.assertFalse(report["canResume"])
        self.assertEqual(self.transcribe.call_count, 1)

    def test_batch_report_with_wrong_bytes_is_not_openable_or_overwritten(self):
        task = self.claim("batch")
        target = self.root / "finished.json"
        with mock.patch.object(task_batch_receipt, "_rename_no_replace", side_effect=PermissionError("injected")):
            result = run_batch([BatchItem("one", self.request)], settings={}, manifest_path=target,
                               cancel_event=task.cancel, transcribe=self.transcribe, task=task)
        self.assertEqual(result["status"], "partial")
        self.assertTrue(self.ledger.snapshot(task.id)["canResume"])
        target.write_text('{"version": 1, "taskId": "' + task.id + '"}', encoding="utf-8")
        before = target.read_bytes()
        task.close()
        self.ledger.recover()
        self.assertNotIn("manifestPath", self.ledger.snapshot(task.id)["result"])
        resumed = self.claim("batch", resume_id=task.id)
        _, checkpoint = resumed.checkpoint()
        with self.assertRaises(ValueError):
            task_batch_receipt.publish_batch_intent(resumed, checkpoint)
        self.assertEqual(target.read_bytes(), before)
        self.assertEqual(self.transcribe.call_count, 1)

    def test_cancellation_arriving_at_the_commit_boundary_never_publishes(self):
        task = self.claim()
        output, original = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        commit = task.begin_commit

        def cancel_before_commit(digest):
            self.assertTrue(self.ledger.cancel(task.id, kind="transcription"))
            return commit(digest)

        with mock.patch.object(task, "begin_commit", side_effect=cancel_before_commit):
            with self.assertRaises(publication.PublicationCancelled):
                output.commit(original.json_path, original.srt_path)
        self.assertFalse(output.base.exists())
        self.assertEqual(self.ledger.snapshot(task.id)["state"], "cancelling")

    def test_ledger_does_not_persist_arbitrary_payload_or_errors(self):
        task = self.claim()
        task.update("install", details={"apiKey": "sk-private", "text": "user script", "detail": "provider error",
                                        "mediaPath": str(self.media), "total": 2})
        raw = self.ledger.database.read_bytes()
        for secret in (b"sk-private", b"user script", b"provider error"):
            self.assertNotIn(secret, raw)
        self.assertIn("mediaName", self.ledger.snapshot(task.id))

    def test_old_manifest_cannot_replay_a_completed_paid_step(self):
        self._check_paid_step_rollback(skip=False)

    def test_old_manifest_cannot_replay_a_skipped_paid_step(self):
        self._check_paid_step_rollback(skip=True)

    def test_invalid_provider_response_still_requires_confirmation(self):
        self._check_paid_step_rollback(skip=True, failure="protocol")

    def test_stream_error_after_partial_output_still_requires_confirmation(self):
        self._check_paid_step_rollback(skip=True, failure="provider_response")

    def test_local_validation_after_paid_response_still_requires_confirmation(self):
        self._check_paid_step_rollback(skip=True, failure="validation")

    def test_local_validation_before_transport_does_not_require_confirmation(self):
        self._check_paid_step_rollback(skip=True, failure="predispatch")

    def _check_paid_step_rollback(self, *, skip, failure="network"):
        uncertain = skip and failure != "predispatch"
        task = self.claim()
        plan = {"enabled": True, "steps": [{"id": "cleanup", "enabled": True},
                                           {"id": "replace", "enabled": True, "conversion": "simplified"}]}
        request = TranscriptionRequest(self.media, self.request.srt_path, provider="local", postprocess_plan=plan)
        output, base = ManagedOutput.create(task, request).recognize(request, self.transcribe)
        target = output.work / "postprocess" / "manifest.json"
        write = pipeline._write_manifest
        first = []
        calls = []

        def capture(directory, manifest):
            write(directory, manifest)
            if not first:
                first.append(target.read_bytes())

        def step(row, **kwargs):
            calls.append(row["id"])
            if row["id"] == "cleanup" and skip:
                if failure == "network":
                    raise pipeline.PostprocessStepError("synthetic timeout", category="network")
                if failure == "predispatch":
                    raise ValueError("invalid local input, no completion requested")
                settings = llm.LlmSettings("custom", "", "https://fixture.invalid", "fixture")
                response = mock.Mock()
                response.json.return_value = {}
                response.iter_lines.return_value = [
                    b'data: {"choices":[{"delta":{"content":"partial"}}]}', b"",
                    b'data: {"error":{"message":"synthetic"}}' if failure == "provider_response" else b"data: invalid",
                    b"",
                ]
                with mock.patch.object(llm.requests.Session, "post", return_value=response) as post:
                    try:
                        llm._request_completion_once(settings, "", [], json_format=None,
                            on_delta=None if failure == "validation" else lambda *_: None)
                    finally:
                        post.assert_called_once()
                raise ValueError("synthetic post-response validation")
            if calls == ["cleanup", "replace"]:
                raise OSError("synthetic local interruption")
            result = emit_result(kwargs["output_directory"] / f"step-{len(calls)}.srt", self.media)
            return pipeline.SubtitleArtifact(kwargs["project_path"], kwargs["srt_path"], result.json_path, result.srt_path)

        with (mock.patch.object(pipeline, "_llm_provider_error", return_value=None),
              mock.patch.object(pipeline, "_run_step", side_effect=step),
              mock.patch.object(pipeline, "_write_manifest", side_effect=capture)):
            with self.assertRaises(pipeline.PostprocessPipelineError):
                pipeline.run_postprocess_pipeline(plan, media_path=self.media, project_path=base.json_path,
                    srt_path=base.srt_path, env_path=self.root / "fixture-prefs.txt", ffmpeg_path=None,
                    cancel_event=task.cancel, managed=output)
            task.finish_if_active("failed")
            task.close()
            # A fresh launcher may retry the local replace checkpoint but must
            # not silently submit the same media as a new paid task.
            self.ledger = TaskLedger(self.ledger.directory)
            self.ledger.recover()
            self.assertTrue(self.ledger.snapshot(task.id)["canResume"])
            if uncertain:
                with self.assertRaises(TaskReviewBilling):
                    self.ledger.claim("batch", media=(self.media,), confirmed=False)
            current = target.read_bytes()
            target.write_bytes(first[0])  # genuine earlier version of this very same task
            api, rejected = self._resume_in_launcher(task, plan)
            self.assertEqual(calls, ["cleanup", "replace"])
            self.assertEqual(rejected["state"], "failed")
            self.assertEqual(api.pump.enqueue.call_args.args[0]["code"], "background_checkpoint_unavailable")
            target.write_bytes(current)
            _, recovered = self._resume_in_launcher(task, plan)
            self.assertEqual(calls, ["cleanup", "replace", "replace"])
            self.assertEqual(recovered["state"], "partial" if skip else "succeeded")
            self.assertEqual(recovered["billingUnknown"], uncertain)
            self.assertTrue(recovered["result"]["completionManifestPath"])
            self.ledger = TaskLedger(self.ledger.directory)
            self.ledger.recover()
            if uncertain:
                with self.assertRaises(TaskReviewBilling):
                    self.ledger.claim("transcription", media=(self.media,), confirmed=False)
                self.claim(media=(self.root / "other.wav",)).close()
            self.claim(media=(self.media,), confirmed=uncertain).close()

    def _report_plan(self, retain=False):
        script = self.root / "fixture-lines.txt"
        script.write_text("Sample line", encoding="utf-8")
        return {"enabled": True, "retainIntermediate": retain, "steps": [
            {"id": "match", "enabled": True, "scriptPath": str(script)},
            {"id": "replace", "enabled": True, "conversion": "simplified"},
        ]}

    def _step_with_comparison(self, row, **kwargs):
        folder = kwargs["output_directory"]
        artifact = emit_result(folder / (row["id"] + ".srt"), self.media)
        report = folder / (row["id"] + ".html")
        report.write_text(row["id"], encoding="utf-8")
        return pipeline.SubtitleArtifact(kwargs["project_path"], kwargs["srt_path"],
                                         artifact.json_path, artifact.srt_path, comparison_path=report)

    def _run_report_steps(self, output, base, *, on_event=None, retain=False):
        with mock.patch.object(pipeline, "_run_step", side_effect=self._step_with_comparison):
            return pipeline.run_postprocess_pipeline(
                self._report_plan(retain), media_path=self.media, project_path=base.json_path, srt_path=base.srt_path,
                env_path=self.root / "fixture-prefs.txt", ffmpeg_path=None, cancel_event=output.task.cancel,
                managed=output, on_event=on_event,
            )

    def test_managed_reports_arrive_in_order_and_discard_only_after_completion(self):
        task = self.claim()
        output, base = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        events = []
        result = self._run_report_steps(output, base, on_event=events.append)
        delivered = publication.committed_result(output.base, task.id)
        self.assertGreaterEqual(len(publication.COMPARISON_ROLES), len(pipeline.STEP_ORDER))
        self.assertEqual(delivered, self.ledger.snapshot(task.id)["result"])
        paths = [Path(value) for value in events[-1]["comparisonPaths"]]
        self.assertEqual([p.read_text(encoding="utf-8") for p in paths], ["match", "replace"])
        self.assertEqual(paths, [Path(delivered["comparisonPath"]), Path(delivered["comparisonPath2"])])
        self.assertTrue(all(p.parent == output.base and any(str(p) in w for w in result.warnings) for p in paths))
        self.assertNotIn(str(output.work), str(result.warnings))
        self.assertFalse(result.run_directory.exists())

    def test_managed_cleanup_preserves_foreign_and_replaced_files(self):
        task = self.claim()
        output, base = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        folder = output.work / "postprocess"
        other = folder / "private.srt"
        replaced = []

        def change_one(event):
            if event.get("stage") == "step_done" and event["index"] == 2:
                other.write_text("user-added", encoding="utf-8")
                path = Path(pipeline._load_manifest(folder)["initialSrtPath"])
                new = folder / "new.srt"
                new.write_text("user-replaced", encoding="utf-8")
                new.replace(path)
                replaced.append(path)

        self._run_report_steps(output, base, on_event=change_one)
        self.assertEqual(other.read_text(encoding="utf-8"), "user-added")
        self.assertEqual(replaced[0].read_text(encoding="utf-8"), "user-replaced")
        self.assertEqual(set(folder.iterdir()), {other, *replaced})

    def test_resuming_managed_report_delivery_verifies_every_comparison(self):
        task = self.claim()
        output, base = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        with mock.patch("maw.launcher_task_workflow.publish", side_effect=OSError("blocked")), self.assertRaises(OSError):
            self._run_report_steps(output, base)
        folder = output.work / "postprocess"
        steps = pipeline._load_manifest(folder)["steps"]
        self.assertEqual([row["status"] for row in steps], ["done", "done"])
        first = Path(steps[0]["comparisonPath"])
        task.finish_if_active("failed")
        task.close()
        resumed = self.claim(resume_id=task.id)
        recovered, stage, saved = ManagedOutput.reopen(resumed)
        self.assertEqual(stage, "publish")
        first.write_text("changed", encoding="utf-8")
        with self.assertRaises(ValueError):
            pipeline.managed_resume_inputs(recovered, self._report_plan(), base.json_path, base.srt_path)
        with self.assertRaises(ValueError):
            recovered.resume_publication(saved)
        self.assertFalse(output.base.exists())
        first.write_text("match", encoding="utf-8")
        result = recovered.resume_publication(saved)
        self.assertEqual([Path(result[key]).read_text(encoding="utf-8") for key in ("comparisonPath", "comparisonPath2")],
                         ["match", "replace"])
        self.assertEqual(self.transcribe.call_count, 1)
        self.assertFalse(any(folder.glob("*.mosp")))
        self.assertFalse((folder / "manifest.json").exists())

    def test_retained_workspace_and_delivery_folder_are_distinct_for_managed_results(self):
        api = self._launcher()
        request = TranscriptionRequest(self.media, self.request.srt_path, provider="qwen",
                                       postprocess_plan=self._report_plan(retain=True))
        task = self.claim()
        with (mock.patch.object(api, "_transcribe_with_background_thumbnails", self.transcribe),
              mock.patch.object(api, "_ocr_runtime_status"), mock.patch("maw.gui_web._postprocess_ffmpeg"),
              mock.patch("maw.gui_web.media_duration_seconds", return_value=1.0),
              mock.patch.object(pipeline, "_run_step", side_effect=self._step_with_comparison)):
            api._background_worker(task, api._worker_main, (request, task.cancel), "admitted")
        snapshot = self.ledger.snapshot(task.id)
        self.assertEqual(snapshot["state"], "succeeded")
        delivered = Path(snapshot["result"]["srtPath"]).parent
        retained = self.ledger.directory / "work" / task.id / "postprocess"
        self.assertTrue((retained / "manifest.json").is_file())
        self.assertTrue(any(retained.glob("*.mosp")))
        with mock.patch("maw.gui_web._open_existing_path") as opened:
            api.open_output_folder()
            opened.assert_called_with(delivered)
            api.open_postprocess_folder()
            opened.assert_called_with(retained)
        done = next(call.args[0] for call in api.pump.enqueue.call_args_list if call.args[0]["type"] == "done")
        self.assertEqual(done["result"]["postprocessRunDirectory"], str(retained))

    def test_managed_debug_paths_match_published_local_and_cloud_files(self):
        for provider, suffix in (("local", ".local-debug.json"), ("qwen", ".asr-response.json")):
            with self.subTest(provider=provider):
                api = self._launcher()
                request = TranscriptionRequest(self.media, self.request.srt_path, provider=provider, debug_raw=True)

                def debug_result(staged, **kwargs):
                    result = emit_result(staged.srt_path, self.media)
                    raw = result.srt_path.with_suffix(suffix)
                    raw.write_text("{}", encoding="utf-8")
                    return TranscriptionResult(result.srt_path, result.json_path, None, raw)

                def start(task, slot, cancel_slot, target, args, *, stage):
                    api._background_worker(task, target, (*args, task.cancel), stage)
                    return {"taskId": task.id}

                with (mock.patch.object(api, "_transcribe_with_background_thumbnails", side_effect=debug_result),
                      mock.patch.object(api, "_start_background", side_effect=start),
                      mock.patch("maw.gui_web._request_from_payload", return_value=request),
                      mock.patch("maw.gui_web._frozen_ffmpeg_preflight", return_value=None)):
                    response = api.start_transcription({})
                self.assertTrue(response["ok"])
                result = self.ledger.snapshot(response["taskId"])["result"]
                expected = Path(response["outputPath"]).with_suffix(suffix)
                self.assertEqual(result["rawPath"], str(expected))
                self.assertEqual(response["rawPath"], str(expected))
                self.assertTrue(expected.is_file())

    def test_managed_ocr_can_resume_delivery_of_an_intentionally_empty_srt(self):
        from maw.postprocess_io import read_project
        from maw.postprocess_ocr import run_ocr_dedup
        from tests.test_postprocess_ocr import FakeImage
        from tests.track_helpers import main_segments

        task = self.claim()
        media = self.root / "sample.mp4"
        media.write_bytes(b"synthetic video")
        ffmpeg = self.root / "fake-ffmpeg"
        ffmpeg.touch()
        plan = {"enabled": True, "steps": [{"id": "ocr", "enabled": True}]}
        request = TranscriptionRequest(media, self.request.srt_path, provider="qwen", postprocess_plan=plan)
        output, base = ManagedOutput.create(task, request).recognize(request, self.transcribe)
        recognize = mock.Mock(return_value=[("sample subtitle", 0.99)])

        def dedup(request, **options):
            return run_ocr_dedup(request, **options, recognizer=recognize,
                                 frame_extractor=lambda *_: True, image_loader=lambda _: FakeImage())

        with (mock.patch.object(pipeline, "run_ocr_dedup", side_effect=dedup),
              mock.patch.object(publication, "_rename_no_replace", side_effect=OSError("interrupted delivery")),
              self.assertRaisesRegex(OSError, "interrupted delivery")):
            pipeline.run_postprocess_pipeline(plan, media_path=media, project_path=base.json_path,
                srt_path=base.srt_path, env_path=self.root / "fixture-prefs.txt", ffmpeg_path=ffmpeg,
                cancel_event=task.cancel, managed=output)
        self.assertFalse(output.base.exists())
        task.close()
        self.ledger.recover()
        restarted = self.claim(resume_id=task.id)
        recovered, stage, saved = ManagedOutput.reopen(restarted)
        self.assertEqual(stage, "publish")
        delivered = recovered.resume_publication(saved)
        self.assertEqual(self.transcribe.call_count, 1)
        self.assertEqual(recognize.call_count, 1)
        # All cues are disabled, but the exporter writes the SRT signature.
        self.assertEqual(Path(delivered["srtPath"]).read_bytes(), b"\xef\xbb\xbf")
        project = read_project(Path(delivered["jsonPath"]))
        self.assertTrue(main_segments(project)[0]["disabled"])
        self.assertEqual(publication.committed_result(output.base, task.id), delivered)
        Path(delivered["srtPath"]).write_bytes(b"")
        with self.assertRaises(ValueError):
            publication.committed_result(output.base, task.id)

    def test_empty_srt_still_fails_when_the_managed_project_has_exportable_text(self):
        task = self.claim()
        output, original = ManagedOutput.create(task, self.request).recognize(self.request, self.transcribe)
        original.srt_path.write_bytes(b"")
        with self.assertRaises(ValueError):
            output.commit(original.json_path, original.srt_path)
        self.assertFalse(output.base.exists())
        with self.assertRaises(ValueError):
            publication.file_digest(original.srt_path)

    def test_pipeline_resume_replays_local_failed_step_only(self):
        task = self.claim()
        script = self.root / "fixture-lines.txt"
        script.write_text("Sample line", encoding="utf-8")
        plan = {"enabled": True, "steps": [{"id": "match", "enabled": True, "scriptPath": str(script)},
                                           {"id": "replace", "enabled": True, "conversion": "simplified"}]}
        request = TranscriptionRequest(self.media, self.request.srt_path, provider="qwen", postprocess_plan=plan)
        output, base = ManagedOutput.create(task, request).recognize(request, self.transcribe)
        calls = []

        def step(row, **kwargs):
            calls.append(row["id"])
            if calls == ["match", "replace"]:
                raise OSError("fixture step failure")
            resolved = emit_result(kwargs["output_directory"] / f"step-{len(calls)}.srt", self.media)
            return pipeline.SubtitleArtifact(kwargs["project_path"], kwargs["srt_path"], resolved.json_path, resolved.srt_path)

        with mock.patch.object(pipeline, "_run_step", side_effect=step):
            with self.assertRaises(pipeline.PostprocessPipelineError):
                pipeline.run_postprocess_pipeline(plan, media_path=self.media, project_path=base.json_path, srt_path=base.srt_path,
                    env_path=self.root / "fixture-prefs.txt", ffmpeg_path=None, cancel_event=task.cancel, managed=output)
            self.assertEqual(calls, ["match", "replace"])
            self.assertFalse(output.base.exists())
            task.finish_if_active("failed")
            task.close()
            resumed = self.claim(resume_id=task.id)
            recovered, _, _ = ManagedOutput.reopen(resumed)
            outcome = pipeline.run_postprocess_pipeline(plan, media_path=self.media, project_path=base.json_path, srt_path=base.srt_path,
                env_path=self.root / "fixture-prefs.txt", ffmpeg_path=None, cancel_event=resumed.cancel, managed=recovered,
                **pipeline.managed_resume_inputs(recovered, plan, base.json_path, base.srt_path))
        self.assertEqual(calls, ["match", "replace", "replace"])
        self.assertEqual(self.transcribe.call_count, 1)
        self.assertIsNotNone(outcome.completion_manifest_path)
        self.assertEqual(self.ledger.snapshot(task.id)["state"], "succeeded")
