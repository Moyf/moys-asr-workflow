import ctypes
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from uuid import uuid4

import maw_gui
from maw import windows_lite_install as lite


class InstalledLiteTests(unittest.TestCase):
    def test_mutex_guard_is_an_exact_platform_skip_only(self):
        from scripts import test_policy

        test = ("tests.test_windows_lite_install.InstalledLiteTests."
                "test_windows_presence_survives_until_each_process_exits_and_setup_blocks_new_launches")
        with mock.patch.object(test_policy.os, "name", "posix"):
            self.assertTrue(test_policy.allowed_platform_skip(test, "Win32 named objects"))
            self.assertFalse(test_policy.allowed_platform_skip(test, "missing dependency"))
            self.assertFalse(test_policy.allowed_platform_skip(test + "other", "Win32 named objects"))
        with mock.patch.object(test_policy.os, "name", "nt"):
            self.assertFalse(test_policy.allowed_platform_skip(test, "Win32 named objects"))

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.local = Path(folder.name).resolve()
        self.root = self.local / "Programs" / "MAW"
        self.app = self.root / lite.BUNDLED_APP_VERSION
        self.app.mkdir(parents=True)
        self.exe = self.app / "MAW.exe"
        self.exe.touch()
        self.marker = self.app / "maw-install.json"
        self.fields = {"schema": 1, "channel": "lite", "platform": "windows-x64", "installer": "inno",
                       "version": lite.BUNDLED_APP_VERSION, "app_id": lite.APP_ID}
        self.marker.write_text(json.dumps(self.fields), "utf-8")
        self.enterContext(mock.patch.object(sys, "platform", "win32"))
        self.enterContext(mock.patch.object(sys, "frozen", True, create=True))
        self.enterContext(mock.patch.object(sys, "executable", str(self.exe)))
        self.enterContext(mock.patch.object(lite, "_local_app_data", return_value=self.local))
        self.bundle = self.enterContext(mock.patch.object(lite, "bundled_ffmpeg_directory", return_value=None))

    def test_only_frozen_matching_lite_installs_participate(self):
        self.assertEqual(lite.installed_root(), self.root)
        with mock.patch.object(lite, "_register_running", return_value=False) as gate:
            for attr, value in (("platform", "darwin"), ("platform", "linux"), ("frozen", False),
                                ("executable", str(self.local / "MAW.exe")), ("executable", str(self.app / "other.exe"))):
                with self.subTest(attr=attr, value=value), mock.patch.object(sys, attr, value):
                    self.assertTrue(lite.allow_launch())
            with mock.patch.object(lite, "_local_app_data", return_value=None):
                self.assertTrue(lite.allow_launch())
            self.bundle.return_value = self.app / "ffmpeg"
            self.assertTrue(lite.allow_launch())
            gate.assert_not_called()

    def test_metadata_must_be_exact_even_in_the_expected_directory(self):
        for key, value in (("schema", True), ("schema", 2), ("installer", "portable"),
                           ("channel", "full"), ("platform", "windows-arm64"), ("version", "0.0.1"),
                           ("app_id", "other"), ("arguments", "/SILENT")):
            with self.subTest(key=key):
                self.marker.write_text(json.dumps({**self.fields, key: value}), "utf-8")
                self.assertIsNone(lite.installed_root())
        for invalid in ("", " " * 1025 + json.dumps(self.fields), '{"schema": 1,' + json.dumps(self.fields)[1:]):
            self.marker.write_text(invalid, "utf-8")
            self.assertIsNone(lite.installed_root())

    def test_entrypoint_stops_before_running_a_child_during_setup(self):
        with mock.patch.object(lite, "_register_running", return_value=False), \
             mock.patch.object(maw_gui, "_run_internal_serve") as serve, \
             mock.patch.object(maw_gui, "configure_utf8_stdio"), mock.patch.object(sys, "stderr", None):
            self.assertEqual(maw_gui.main(["--serve"]), 1)
            serve.assert_not_called()

    @unittest.skipUnless(sys.platform == "win32", "Win32 named objects")
    def test_windows_presence_survives_until_each_process_exits_and_setup_blocks_new_launches(self):
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateMutexW.restype = kernel.OpenMutexW.restype = ctypes.c_void_p
        kernel.CloseHandle.argtypes = (ctypes.c_void_p,)
        running = "Local\\MAW-test-running-" + uuid4().hex
        setup = "Local\\MAW-test-setup-" + uuid4().hex
        code = (
            "import sys; from maw import windows_lite_install as m; "
            "m.RUNNING_MUTEX, m.SETUP_MUTEX = sys.argv[1:]; "
            "print(m._register_running(), flush=True); sys.stdin.readline()"
        )
        original_python = self._python
        with subprocess.Popen([original_python, "-c", code, running, setup], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, text=True) as child:
            try:
                self.assertEqual(child.stdout.readline().strip(), "True")
                handle = kernel.OpenMutexW(0x100000, False, running)
                self.assertTrue(handle)
                kernel.CloseHandle(handle)
                before = subprocess.run([original_python, "-c", code, running, setup], input="\n",
                                        capture_output=True, text=True, timeout=10, check=True)
                self.assertEqual(before.stdout.strip(), "True")
                guard = kernel.CreateMutexW(None, False, setup)
                self.assertTrue(guard)
                try:
                    with mock.patch.object(lite, "SETUP_MUTEX", setup), mock.patch.object(lite, "RUNNING_MUTEX", running):
                        self.assertFalse(lite.allow_launch())
                finally:
                    kernel.CloseHandle(guard)
            finally:
                child.communicate(input="\n", timeout=10)
        self.assertEqual(child.returncode, 0)
        self.assertFalse(kernel.OpenMutexW(0x100000, False, running))
        self.assertEqual(ctypes.get_last_error(), 2)

    _python = sys.executable
