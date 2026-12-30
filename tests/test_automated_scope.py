"""A file selection preserves manual ownership and exact platform exclusions."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

from scripts import test_policy

ROOT = Path(__file__).resolve().parents[1]


class AutomatedScopeTests(unittest.TestCase):
    def test_manual_input_is_reported_outside_automated_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "test_sample.py").write_text(
                "import unittest\nclass Case(unittest.TestCase):\n"
                "    def test_automated(self): pass\n"
                "    def test_real_mosp_keeps_only_real_take_boundaries(self): self.fail('requires private input')\n",
                encoding="utf-8", newline="\n")
            report = root / "report.json"
            command = [sys.executable, str(ROOT / "scripts/run_tests.py"), "--start-dir", str(root),
                       "--required", "--report", str(report)]
            before = subprocess.run(command, cwd=ROOT, capture_output=True, timeout=30)
            self.assertNotEqual(before.returncode, 0)
            actual = subprocess.run([*command, "--automated"], cwd=ROOT, capture_output=True, timeout=30)
            self.assertEqual(actual.returncode, 0, actual.stderr[-1000:])
            value = json.loads(report.read_text(encoding="utf-8"))
            self.assertEqual(value["run"], 1)
            self.assertEqual(len(value["selected_ids"]), 1)
            self.assertEqual(len(value["excluded"]), 1)
            self.assertTrue(value["excluded"][0]["id"].endswith("test_real_mosp_keeps_only_real_take_boundaries"))
            self.assertEqual(value["skips"], [])

    def test_missing_capability_is_still_a_required_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "test_sample.py").write_text(
                "import unittest\nclass Case(unittest.TestCase):\n"
                "    @unittest.skip('Missing real FFmpeg')\n    def test_media(self): pass\n",
                encoding="utf-8", newline="\n")
            result = subprocess.run([sys.executable, str(ROOT / "scripts/run_tests.py"), "--start-dir", str(root),
                                     "--required", "--automated"], cwd=ROOT, capture_output=True, timeout=30)
            self.assertNotEqual(result.returncode, 0)

    def test_posix_exclusion_is_exact_and_host_specific(self):
        identity = "tests.test_process_tree_posix.RealPosixGroupTests.test_exited_root_live_child_is_reclaimed"
        reason = "POSIX process groups require a POSIX host"
        with mock.patch.object(os, "name", "nt"):
            self.assertTrue(test_policy.allowed_platform_skip(identity, reason))
            self.assertFalse(test_policy.allowed_platform_skip(identity, "Missing FFmpeg"))
            self.assertFalse(test_policy.allowed_platform_skip(identity + "_new", reason))
        with mock.patch.object(os, "name", "posix"):
            self.assertFalse(test_policy.allowed_platform_skip(identity, reason))

    def test_windows_runtime_skip_requires_both_identity_and_reason(self):
        identity = "tests.test_runtime_winsecurity.WindowsSecurityIntegrationTests.test_atomic_private_creation_and_reuse"
        reason = "Actual Windows token and ACL APIs"
        with mock.patch.object(os, "name", "posix"):
            self.assertTrue(test_policy.allowed_platform_skip(identity, reason))
            self.assertFalse(test_policy.allowed_platform_skip(identity, "Missing dependency"))
            self.assertFalse(test_policy.allowed_platform_skip(identity + "_other", reason))
            self.assertFalse(test_policy.allowed_platform_skip(identity + "_other", None))
        with mock.patch.object(os, "name", "nt"):
            self.assertFalse(test_policy.allowed_platform_skip(identity, reason))

    def test_jev_key_storage_only_skips_for_windows_dpapi_on_other_platforms(self):
        reason = "Windows DPAPI required"
        for name in ("test_dpapi_storage_is_provider_scoped",
                     "test_local_key_use_requires_matching_provider_session_and_success"):
            identity = "tests.test_jev_eval.JevEvalTests." + name
            with mock.patch.object(os, "name", "posix"):
                self.assertTrue(test_policy.allowed_platform_skip(identity, reason))
                self.assertFalse(test_policy.allowed_platform_skip(identity, "Missing dependency"))
                self.assertFalse(test_policy.allowed_platform_skip(identity + "_other", reason))
            with mock.patch.object(os, "name", "nt"):
                self.assertFalse(test_policy.allowed_platform_skip(identity, reason))

    def test_windowed_python_skip_only_applies_outside_windows(self):
        identity = "tests.test_editor_webview.EditorWebviewTests.test_blank_editor_uses_windowed_python_and_no_console_fallback"
        with mock.patch.object(os, "name", "posix"):
            self.assertTrue(test_policy.allowed_platform_skip(identity, "Windows console handling"))
            self.assertFalse(test_policy.allowed_platform_skip(identity, "Missing dependency"))
            self.assertFalse(test_policy.allowed_platform_skip(identity + "_other", "Windows console handling"))
        with mock.patch.object(os, "name", "nt"):
            self.assertFalse(test_policy.allowed_platform_skip(identity, "Windows console handling"))

    def test_native_window_frame_skip_is_specific_to_non_windows(self):
        identity = "tests.test_window_frame.WindowFrameTests.test_top_border_and_resize_targets"
        with mock.patch.object(os, "name", "posix"):
            self.assertTrue(test_policy.allowed_platform_skip(identity, "Windows non-client frame"))
            self.assertFalse(test_policy.allowed_platform_skip(identity, "Missing dependency"))
            self.assertFalse(test_policy.allowed_platform_skip(identity + "_other", "Windows non-client frame"))
        with mock.patch.object(os, "name", "nt"):
            self.assertFalse(test_policy.allowed_platform_skip(identity, "Windows non-client frame"))

    def test_protocol_skip_only_applies_to_known_native_windows_cases(self):
        reason = "Windows file locks"
        for name in ("test_normal_editor_registration_waits_past_the_dispatch_deadline",
                     "test_shell_file_opens_directly_then_reuses_only_the_desktop_inbox"):
            identity = "tests.test_protocol_uri.EditorProtocolInboxTests." + name
            with self.subTest(name=name), mock.patch.object(os, "name", "posix"):
                self.assertTrue(test_policy.allowed_platform_skip(identity, reason))
                self.assertFalse(test_policy.allowed_platform_skip(identity, "Missing dependency"))
                self.assertFalse(test_policy.allowed_platform_skip(identity + "_other", reason))
            with mock.patch.object(os, "name", "nt"):
                self.assertFalse(test_policy.allowed_platform_skip(identity, reason))
        with mock.patch.object(os, "name", "posix"):
            self.assertFalse(test_policy.allowed_platform_skip(
                "tests.test_protocol_uri.ProtocolUriTests.test_unc_and_integer_millisecond_links", reason))

    def test_recovery_dacl_skip_is_exact_and_host_specific(self):
        identity = (
            "tests.test_editor_recovery_drafts.RecoveryDraftTests."
            "test_new_directory_does_not_inherit_read_access_from_its_parent"
        )
        reason = "Windows inherited DACLs"
        with mock.patch.object(os, "name", "posix"):
            self.assertTrue(test_policy.allowed_platform_skip(identity, reason))
            self.assertFalse(test_policy.allowed_platform_skip(identity, "icacls unavailable"))
            self.assertFalse(test_policy.allowed_platform_skip(identity + "_other", reason))
        with mock.patch.object(os, "name", "nt"):
            self.assertFalse(test_policy.allowed_platform_skip(identity, reason))


if __name__ == "__main__":
    unittest.main()
