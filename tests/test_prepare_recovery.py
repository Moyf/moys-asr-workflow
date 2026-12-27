"""Regressions for cancelled, duplicate and reopened model preparation."""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch

from maw.gui_config import provider_by_id
from maw.gui_web import LauncherApi, LauncherPaths
from maw.hub_download import _huggingface_snapshot_download, prepare_hub_snapshot, reporting_snapshot_progress
from maw.prepare_recovery import attempt_marker, recovery_info, snapshot_pending, try_prepare_lease


class PrepareRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.cache = self.root / "cache"
        self.enterContext(patch.dict(os.environ, {"MAW_MODEL_CACHE_ROOT": str(self.cache)}))
        self.paths = LauncherPaths(root=self.root, env_path=self.root / "unused.env", launcher_html=self.root / "index.html")
        self.model = next(m for m in provider_by_id("local").models if m.engine == "whisper")
        self.enterContext(patch("maw.local_models._huggingface_cache_roots", return_value=[self.cache / "hf"]))
        self.enterContext(patch("maw.local_models._modelscope_cache_roots", return_value=[self.cache / "ms"]))

    def launcher(self):
        api = LauncherApi(paths=self.paths, window_getter=lambda: None)
        api.pump = Mock()
        return api

    def test_reopen_reuses_valid_component_offline_but_incomplete_weights_reenter_sdk(self):
        complete_ref = "example/first"
        partial_ref = "example/second"
        def snapshot(ref, root, **kwargs):
            path = self.cache / "hf" / ("models--" + ref.replace("/", "--")) / "snapshots" / "rev"
            path.mkdir(parents=True, exist_ok=True)
            weight = path / "model.safetensors"
            if not weight.exists():
                weight.write_bytes(b"already downloaded")
            if ref == partial_ref and not kwargs.get("verify_interrupted"):
                raise ConnectionError("dropped after writing the first shard")
            (path / "config.json").write_text("{}")
            return path

        with reporting_snapshot_progress(lambda _: None), patch("maw.hub_download._huggingface_snapshot_download", side_effect=snapshot), patch(
            "maw.hub_download._modelscope_snapshot_download", side_effect=ConnectionError("offline")
        ):
            prepare_hub_snapshot(complete_ref, model_cache_root=self.cache)
            with self.assertRaisesRegex(RuntimeError, "offline"):
                prepare_hub_snapshot(partial_ref, model_cache_root=self.cache)
        self.assertFalse(snapshot_pending(self.cache, "huggingface", complete_ref))
        self.assertTrue(snapshot_pending(self.cache, "huggingface", partial_ref))
        with reporting_snapshot_progress(lambda _: None), patch("maw.hub_download._huggingface_snapshot_download", side_effect=snapshot) as hf:
            self.assertEqual(prepare_hub_snapshot(complete_ref, model_cache_root=self.cache).source, "cache")
            hf.assert_not_called()
            result = prepare_hub_snapshot(partial_ref, model_cache_root=self.cache)
            self.assertTrue((result.path / "config.json").is_file())
            hf.assert_called_once_with(partial_ref, self.cache, revision="", verify_interrupted=True)
        self.assertFalse(snapshot_pending(self.cache, "huggingface", partial_ref))

    def test_hf_sdk_offline_directory_fallback_is_not_proof_of_complete_inventory(self):
        # HF 0.36 returns an existing snapshot directory when offline; it can
        # already contain a weight, but not the other files of this revision.
        snapshot = self.cache / "snapshots" / ("a" * 40)
        snapshot.mkdir(parents=True)
        (snapshot / "first.bin").write_bytes(b"complete")
        sdk = ModuleType("huggingface_hub")
        sdk.snapshot_download = Mock(return_value=str(snapshot))
        sdk.HfApi = Mock()
        ls = sdk.HfApi.return_value.list_repo_files
        ls.return_value = ["first.bin", "missing.bin"]
        with patch.dict(sys.modules, {"huggingface_hub": sdk}):
            with self.assertRaisesRegex(RuntimeError, "缺少文件"):
                _huggingface_snapshot_download("demo/model", self.cache, verify_interrupted=True)
            ls.assert_called_once_with("demo/model", revision=snapshot.name)
            (snapshot / "missing.bin").write_bytes(b"complete")
            self.assertEqual(_huggingface_snapshot_download("demo/model", self.cache, verify_interrupted=True), snapshot)
            ls.side_effect = ConnectionError("offline")
            with self.assertRaisesRegex(ConnectionError, "offline"):
                _huggingface_snapshot_download("demo/model", self.cache, verify_interrupted=True)

    def test_two_clicks_attach_to_one_worker_cancel_then_reopen(self):
        api = self.launcher()
        started, finish = threading.Event(), threading.Event()
        calls = []
        def prepare(*args, **kwargs):
            calls.append(args)
            started.set()
            self.assertTrue(finish.wait(5))
            if kwargs["cancel_event"].is_set():
                raise RuntimeError("cancelled")
            return SimpleNamespace(installed=True, status="installed")

        model_status = SimpleNamespace(status="missing")
        with patch("maw.gui_web.inspect_local_model", return_value=model_status), patch(
            "maw.gui_web.prepare_model", side_effect=prepare
        ), patch("maw.gui_web.local_model_payload", return_value={}):
            payload = {"modelId": self.model.id}
            self.assertTrue(api.prepare_local_model(payload)["preparing"])
            self.assertTrue(started.wait(2))
            self.assertTrue(api.prepare_local_model(payload)["alreadyPreparing"])
            self.assertFalse(api.prepare_local_model(payload | {"device": "cpu"})["ok"])
            other = self.launcher()
            self.assertFalse(other.prepare_local_model(payload)["ok"])
            self.assertTrue(api.cancel_local_model()["cancelling"])
            self.assertFalse(api.prepare_local_model(payload)["ok"])
            finish.set()
            api.local_prepare_worker.join(3)
            self.assertFalse(api.local_prepare_worker.is_alive())
            self.assertEqual(len(calls), 1)
            self.assertEqual(recovery_info(self.model, self.cache)["mode"], "providerManaged")
            self.assertEqual(recovery_info(self.model, self.cache, self.root / "else"), {})
            self.assertTrue(other.prepare_local_model(payload)["preparing"])
            other.local_prepare_worker.join(3)
            self.assertEqual(len(calls), 2)
            self.assertEqual(recovery_info(self.model, self.cache), {})
            self.assertFalse(attempt_marker(self.model, self.cache).exists())

    def test_overlapping_runtime_installs_have_one_owner_and_can_be_retried(self):
        # Both bridge calls have passed their initial busy check before either can
        # publish its worker. No UI timing assumptions and no actual downloads.
        for kind in ("local", "ocr"):
            with self.subTest(kind=kind):
                api = self.launcher()
                ready = threading.Barrier(2)
                finish = threading.Event()
                entered = threading.Event()
                events = []
                is_local = kind == "local"
                field = "effective_config" if is_local else "effective_config_value"

                def config(*_):
                    ready.wait(5)
                    return SimpleNamespace(model_cache_root=str(self.cache)) if is_local else str(self.cache)

                def install(*args):
                    events.append(args[-1])
                    entered.set()
                    finish.wait(5)

                start = getattr(api, f"install_{kind}_runtime")
                with patch.object(api, f"_{kind}_runtime_main", side_effect=install):
                    try:
                        with patch("maw.gui_web." + field, side_effect=config), ThreadPoolExecutor(2) as pool:
                            replies = list(pool.map(start, [{}, {"repair": True}]))
                        self.assertEqual(sum(reply["ok"] for reply in replies), 1)
                        self.assertTrue(entered.wait(2))
                        old_worker = getattr(api, f"{kind}_runtime_worker")
                        old_event = getattr(api, f"{kind}_runtime_cancel_event")
                        getattr(api, f"cancel_{kind}_runtime")()
                        self.assertEqual(events, [old_event])
                        self.assertTrue(old_event.is_set())
                        self.assertFalse(start({})["ok"], "cancelling is not finished")
                    finally:
                        finish.set()
                    old_worker.join(3)
                    self.assertFalse(old_worker.is_alive())
                    self.assertTrue(start({})["ok"])
                    getattr(api, f"{kind}_runtime_worker").join(3)
                    self.assertEqual(len(events), 2)
                    self.assertIsNot(events[1], old_event)
                    self.assertFalse(events[1].is_set())

    def test_ongoing_install_rejects_transcription_that_started_preflight_earlier(self):
        from maw.gui_workflow import TranscriptionRequest

        api = self.launcher()
        validating, proceed, finish_install = (threading.Event() for _ in range(3))
        request = TranscriptionRequest(self.root / "clip.wav", self.root / "clip.srt")

        def preflight(*_):
            validating.set()
            self.assertTrue(proceed.wait(5))
            return request

        with patch("maw.gui_web._request_from_payload", side_effect=preflight), \
             patch.object(api, "_local_runtime_main", side_effect=lambda *_: finish_install.wait(5)), \
             patch.object(api, "_worker_main") as transcribe, ThreadPoolExecutor(1) as pool:
            pending = pool.submit(api.start_transcription, {})
            try:
                self.assertTrue(validating.wait(2))
                self.assertTrue(api.install_local_runtime({})["ok"])
                self.assertTrue(api.get_prepare_plan_busy()["busy"])
                self.assertFalse(api.prepare_alignment_model({})["ok"])
                self.assertFalse(api.prepare_local_model({})["ok"])
                proceed.set()
                self.assertEqual(pending.result(3)["code"], "local_runtime_install_failed")
                transcribe.assert_not_called()
            finally:
                proceed.set()
                finish_install.set()
                if api.local_runtime_worker:
                    api.local_runtime_worker.join(3)
            self.assertFalse(api.get_prepare_plan_busy()["busy"])

    def test_failed_install_releases_ownership_and_reports_failure(self):
        from maw.local_runtime import LocalRuntimeError

        api = self.launcher()
        status = SimpleNamespace(to_payload=lambda: {"ready": True})
        with patch("maw.gui_web.install_local_runtime", side_effect=[LocalRuntimeError("fixture"), status]), \
             patch("maw.gui_web.recover_local_runtime_install") as recover:
            self.assertTrue(api.install_local_runtime({})["ok"])
            api.local_runtime_worker.join(3)
            self.assertFalse(api.get_prepare_plan_busy()["busy"])
            recover.assert_called_once()
            reported = [call.args[0] for call in api.pump.enqueue.call_args_list]
            self.assertIn("local_runtime_install_failed", [e.get("code") for e in reported])
            self.assertTrue(api.install_local_runtime({"repair": True})["ok"])
            api.local_runtime_worker.join(3)
            self.assertIn("localRuntimeReady", [call.args[0]["type"] for call in api.pump.enqueue.call_args_list])

    def test_stale_batch_cancel_does_not_cancel_current_single_transcription(self):
        api = self.launcher()
        api.batch_cancel_event = threading.Event()
        api.cancel_event = threading.Event()
        self.assertTrue(api.cancel_batch_transcription()["ok"])
        self.assertTrue(api.batch_cancel_event.is_set())
        self.assertFalse(api.cancel_event.is_set())
        api.cancel_transcription()
        self.assertTrue(api.cancel_event.is_set())

    def test_firered_does_not_promise_partial_file_resume(self):
        from maw.alignment_models import alignment_model_by_id, FIRERED_ASR2_CTC_MODEL_ID
        from maw.prepare_recovery import mark_pending
        firered = alignment_model_by_id(FIRERED_ASR2_CTC_MODEL_ID)
        mark_pending(attempt_marker(firered, self.cache))
        self.assertEqual(recovery_info(firered, self.cache)["mode"], "restartFile")

    def test_os_lease_released_when_other_process_exits(self):
        prog = ("import sys; from maw.prepare_recovery import try_prepare_lease; "
                "lease=try_prepare_lease(sys.argv[1]); print('ready' if lease else 'busy',flush=True); sys.stdin.readline()")
        with subprocess.Popen([sys.executable, "-c", prog, str(self.cache)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as child:
            try:
                self.assertEqual(child.stdout.readline().strip(), "ready")
                self.assertIsNone(try_prepare_lease(self.cache))
            finally:
                child.terminate()
                child.wait(timeout=5)
        # Windows can signal process termination before completing file-lock
        # cleanup. Keep this bounded and still require actual acquisition.
        import time
        deadline = time.monotonic() + 2
        acquired = try_prepare_lease(self.cache)
        while acquired is None and time.monotonic() < deadline:
            time.sleep(0.02)
            acquired = try_prepare_lease(self.cache)
        self.assertIsNotNone(acquired, "OS never released the terminated worker's cache lease")
        with acquired:
            self.assertFalse(acquired.closed)


if __name__ == "__main__":
    unittest.main()
