"""Launcher prepare worker: FunASR imports the ModelScope downloader inside its loader."""

import io
import sys
import unittest
from contextlib import redirect_stdout
from types import ModuleType
from unittest import mock

from maw.hub_download import reporting_snapshot_progress
from maw.local_models import model_worker_progress
from maw.local_runtime_worker import main
from tests.compact_assertions import CompactContainerAssertions


class FunAsrDownloadProgressTests(CompactContainerAssertions, unittest.TestCase):
    def test_prepare_reports_primary_and_auxiliary_files_without_rewriting_sdk_request(self):
        sdk = ModuleType("modelscope.hub.snapshot_download")
        calls = []
        previous_callback = mock.Mock()

        def snapshot_download(model, *, revision, user_agent, progress_callbacks=None):
            calls.append((model, revision, user_agent))
            for callback in progress_callbacks or ():
                cb = callback(model + "/model.pt", 140)
                cb.update(100)
                cb.end()
            return model

        sdk.snapshot_download = snapshot_download

        def auto_model(*, model, vad_model, **_kwargs):
            # Same import site as FunASR's get_or_download_model_dir. Let the
            # SDK, not the MAW progress adapter, resolve component IDs/revisions.
            from modelscope.hub.snapshot_download import snapshot_download as download
            self.assertEqual(model, "iic/SenseVoiceSmall")
            self.assertEqual(vad_model, "fsmn-vad")
            for resolved_id in (model, "iic/resolved-vad"):
                result = download(resolved_id, revision="sdk-revision", user_agent="sdk-agent",
                                  progress_callbacks=[previous_callback])
                self.assertEqual(result, resolved_id)
            return object()

        funasr = ModuleType("funasr")
        funasr.AutoModel = auto_model
        output = io.StringIO()
        with mock.patch.dict(sys.modules, {"funasr": funasr, sdk.__name__: sdk}), \
                redirect_stdout(output):
            self.assertEqual(main(["prepare", "--engine", "fun-asr", "--model", "iic/SenseVoiceSmall",
                                   "--device", "cpu"]), 0)
        records = [r for line in output.getvalue().splitlines() if (r := model_worker_progress(line))]
        self.assertEqual([(r["source"], r["component"]) for r in records],
                         [("ModelScope", "model.pt"), ("ModelScope", "model.pt")])
        self.assertTrue(all(r["kind"] == "file" and "currentBytes" not in r for r in records))
        self.assertEqual(calls, [(i, "sdk-revision", "sdk-agent") for i in ("iic/SenseVoiceSmall", "iic/resolved-vad")])
        self.assertEqual(previous_callback.call_count, 2)
        self.assertIs(sdk.snapshot_download, snapshot_download)

    def test_older_sdk_and_prepare_failure_leave_original_downloader_intact(self):
        sdk = ModuleType("modelscope.hub.snapshot_download")

        def older(model):
            return model

        sdk.snapshot_download = older
        with mock.patch.dict(sys.modules, {sdk.__name__: sdk}):
            with reporting_snapshot_progress(self.fail, funasr=True):
                self.assertIs(sdk.snapshot_download, older)
                self.assertEqual(sdk.snapshot_download("cached"), "cached")

            def failed(model, *, progress_callbacks=None):
                raise RuntimeError("cancelled")

            sdk.snapshot_download = failed
            with self.assertRaisesRegex(RuntimeError, "cancelled"):
                with reporting_snapshot_progress(self.fail, funasr=True):
                    sdk.snapshot_download("cold")
            self.assertIs(sdk.snapshot_download, failed)


if __name__ == "__main__":
    unittest.main()
