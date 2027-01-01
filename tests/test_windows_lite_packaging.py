"""Portable-safe packaging invariants; real setup tests use a fresh hosted Windows profile."""
import hashlib
import json
import runpy
import subprocess
import sys
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from maw import windows_lite_install as runtime
from scripts.packaging import smoke_editor, windows_lite as build
from tests.compact_assertions import CompactContainerAssertions


class WindowsLitePackageTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        self.tmp = self.enterContext(tempfile.TemporaryDirectory())
        self.stage = Path(self.tmp) / "stage"
        self.stage.mkdir()
        self.bundle = Path(self.tmp) / "MAW 体验版"
        for name in build.REQUIRED:
            path = self.bundle / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(name.encode("utf-8"))

    def test_upgrade_probe_distinguishes_sharing_violations_from_other_errors(self):
        with patch.dict("sys.modules", {"smoke_editor": smoke_editor, "windows_lite": build}):
            probe = runpy.run_path(str(build.ROOT / "scripts/packaging/smoke_windows_lite.py"))["read_blocked_by_lock"]
        sample = self.bundle / "MAW.exe"
        api = Mock()
        with patch.dict("sys.modules", {"_winapi": api}):
            for code in (32, 5):
                error = PermissionError()
                error.winerror = code
                api.CreateFile.side_effect = error
                if code == 32:
                    self.assertTrue(probe(sample))
                else:
                    with self.assertRaises(PermissionError):
                        probe(sample)
            api.CloseHandle.assert_not_called()
            api.CreateFile.side_effect = None
            self.assertFalse(probe(sample))
            api.CloseHandle.assert_called_once_with(api.CreateFile.return_value)

        if sys.platform != "win32":
            return
        import _winapi

        self.assertFalse(probe(sample))
        # Mirror HoldVersion in windows_lite.iss, including FILE_SHARE_DELETE.
        handle = _winapi.CreateFile(str(sample), 0xC0000000, 4, 0, 3, 0x80, 0)
        try:
            self.assertTrue(probe(sample))
        finally:
            _winapi.CloseHandle(handle)
        self.assertFalse(probe(sample))
        with self.assertRaises(FileNotFoundError):
            probe(self.stage / "missing")

    def test_smoke_reports_only_safe_payload_diagnostics_and_checks_the_block_reason(self):
        with patch.dict("sys.modules", {"smoke_editor": smoke_editor, "windows_lite": build}):
            smoke = runpy.run_path(str(build.ROOT / "scripts/packaging/smoke_windows_lite.py"))
        log = self.stage / "fixture.log"
        for encoding in ("utf-8-sig", "utf-16"):
            for event in ("ok 653", "digest 1", "missing 17", "link 3", "count 7/8", "exception", "unreadable", "empty"):
                log.write_text(f"private path\n12:00   MAW-LITE-CHECK: {event}\n", encoding=encoding)
                self.assertEqual(smoke["payload_check"](log), event)
        log.write_text("MAW-LITE-CHECK: digest 1 private path\nMAW-LITE-CHECK: secret", encoding="utf-8")
        self.assertEqual(smoke["payload_check"](log), "no marker")

        def setup(command, **kwargs):
            target = Path(next(a[5:] for a in command if a.startswith("/LOG=")))
            target.write_text(f"private path\nMAW-LITE-CHECK: {reason}\n", encoding="utf-8")
            return subprocess.CompletedProcess(command, code)

        with patch.object(subprocess, "run", side_effect=setup), patch("builtins.print") as output:
            code, reason = 0, "ok 653"
            smoke["run"](Path("test-Setup.exe"))
            output.assert_called_with("Lite payload: ok 653", flush=True)
            code, reason = 7, "digest 1"
            smoke["run"](Path("test-Setup.exe"), f"/LOG={log}", blocked=True, corrupt=True)
            output.assert_called_with("Lite payload: digest 1", flush=True)
            with self.assertRaisesRegex(RuntimeError, "unexpected exit 7"):
                smoke["run"](Path("test-Setup.exe"))
            for code, reason in ((7, "missing 1"), (7, "digest 2"), (1, "digest 1"), (0, "ok 653")):
                with self.assertRaises(RuntimeError):
                    smoke["run"](Path("test-Setup.exe"), blocked=True, corrupt=True)

    def test_smoke_keeps_user_log_flags_and_does_not_expose_unreadable_paths(self):
        with patch.dict("sys.modules", {"smoke_editor": smoke_editor, "windows_lite": build}):
            smoke = runpy.run_path(str(build.ROOT / "scripts/packaging/smoke_windows_lite.py"))
        with patch.object(Path, "read_bytes", side_effect=PermissionError("private path")) as read_log, \
             patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as setup, \
             patch("builtins.print") as output:
            smoke["run"](Path("test-Setup.exe"), "/log")
            flags = setup.call_args.args[0][1:]
            self.assertEqual([flag for flag in flags if flag.upper().startswith("/LOG")], ["/log"])
            read_log.assert_not_called()
            output.assert_not_called()

            path = self.stage / "secret.log"
            setup.return_value = subprocess.CompletedProcess([], 7)
            with self.assertRaisesRegex(RuntimeError, r"unexpected exit 7.*; log unavailable$"):
                smoke["run"](Path("test-Setup.exe"), f"/LOG={path}")
            read_log.assert_called_once()
            output.assert_called_once_with("Lite payload: log unavailable", flush=True)

    def test_supported_versions_are_safe_paths_and_compare_numerically(self):
        versions = ("1.13.99", "1.14.0-beta.2", "1.14.0-beta.10", "1.14.0-rc.1", "1.14.0", "1.14.1")
        numbers = [tuple(map(int, build.windows_version(v).split("."))) for v in versions]
        self.assertTrue(all(a < b for a, b in zip(numbers, numbers[1:])))
        for invalid in ("2.0.0", "1.01.2", "1.2.3-rc.0", "v1.2.3", "1.2.3-beta.001", "1.2.3/../z", "1.2.3\n"):
            with self.subTest(version=invalid), self.assertRaises(ValueError):
                build.windows_version(invalid)

    def test_manifest_preserves_unicode_paths_in_both_directories(self):
        for i in range(70):
            (self.bundle / "_internal" / f"000-{i}.txt").write_bytes(b"fixture")
        name = "FAQ-常见问题.txt"
        for parent in (self.bundle, self.bundle / "_internal"):
            (parent / name).write_bytes(b"faq")
        build.prepare(self.bundle, build.project_version(), self.stage)
        raw = (self.stage / "payload.sha256").read_bytes()
        self.assertTrue(raw.startswith(b"\xef\xbb\xbf"))
        self.assertTrue(raw.endswith(b"\n"))
        self.assertGreater(raw.index(("_internal\\" + name).encode("utf-8")), 4096)
        rows = raw.decode("utf-8-sig").removesuffix("\n").split("\n")
        self.assertCountEqual([row[65:] for row in rows if name in row], ["_internal\\" + name, name])
        setup = (build.ROOT / "scripts/packaging/windows_lite.iss").read_text("utf-8")
        self.assertNotIn("Copy(Manifest[I], 66", setup)
        self.assertIn("FileName := Manifest[I];", setup)
        self.assertIn("Delete(FileName, 1, 65);", setup)
        self.assertIn("Extracted <> GetArrayLength(Manifest)", setup)
        self.assertIn("GetSHA256OfFile(FileName)", setup)

    def test_marker_matches_runtime_and_is_not_backfilled_into_the_zip(self):
        version = build.project_version()
        sample = self.bundle / "docs/常见问题.txt"
        sample.parent.mkdir()
        sample.write_text("test", encoding="utf-8")
        build.prepare(self.bundle, version, self.stage)
        self.assertFalse((self.bundle / build.MARKER).exists())
        self.assertEqual(version, runtime.BUNDLED_APP_VERSION)
        self.assertEqual(json.loads((self.stage / build.MARKER).read_text("utf-8")),
                         {"schema": 1, "channel": "lite", "platform": "windows-x64", "installer": "inno",
                          "version": version, "app_id": runtime.APP_ID})
        lines = (self.stage / "payload.sha256").read_text("utf-8-sig").splitlines()
        expected = {path.relative_to(self.bundle).as_posix(): path for path in self.bundle.rglob("*") if path.is_file()}
        expected[build.MARKER] = self.stage / build.MARKER
        hashes = {line[65:].replace("\\", "/"): line[:64] for line in lines}
        self.assertEqual(hashes, {name: hashlib.sha256(path.read_bytes()).hexdigest() for name, path in expected.items()})
        self.assertNotIn("*", (self.stage / "files.iss").read_text("utf-8-sig"))

    def test_user_files_full_tools_and_links_are_rejected_before_hashing(self):
        for name in ("ffmpeg", "_internal/ffProbe.EXE", "maw-install.json", "asr-presets", "docs/demo.mosp",
                     "docs/.private", "_internal/test.key", "docs/{#unsafe}.txt"):
            with self.subTest(path=name):
                path = self.bundle / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.touch()
                with patch.object(hashlib, "file_digest", side_effect=AssertionError), self.assertRaises(ValueError):
                    build.prepare(self.bundle, build.project_version(), self.stage)
                path.unlink()

    def test_invalid_payload_links_and_missing_required_files_fail_closed(self):
        with self.assertRaises(ValueError):
            build.payload_files(self.stage)
        link = self.bundle / "_internal/alias"
        try:
            link.symlink_to(self.stage, target_is_directory=True)
        except OSError:
            # Windows without Developer Mode cannot create symlinks.
            return
        with self.assertRaises(ValueError):
            build.payload_files(self.bundle)

    def test_signer_failure_cannot_expose_an_unsigned_installer(self):
        output = self.stage / "out"
        version = build.project_version()

        def mock_compiler_or_verifier(command, **kwargs):
            if command[0] == "powershell.exe":
                raise subprocess.CalledProcessError(1, command)
            self.assertIn("/DSignRelease=1", command)
            destination = Path(next(arg[2:] for arg in command if arg.startswith("/O")))
            (destination / f"MAW-lite-Windows-x64-v{version}-Setup.exe").write_bytes(b"not signed")

        with patch.object(build, "build_selector", return_value="0" * 64), \
             patch.object(subprocess, "run", side_effect=mock_compiler_or_verifier), \
             self.assertRaises(subprocess.CalledProcessError):
            build.compile_setup(Path("ISCC"), self.bundle, self.stage, output, version, sign=True)
        self.assertFalse(list(output.glob("*.exe")))

    def test_activation_uses_one_selector_and_never_replaces_the_old_shortcut(self):
        source = (build.ROOT / "scripts/packaging/WindowsLiteSelector.cs").read_text("utf-8")
        setup = (build.ROOT / "scripts/packaging/windows_lite.iss").read_text("utf-8")
        self.assertIn(runtime.APP_ID, source)
        self.assertIn('key.GetValue("DisplayVersion")', source)
        self.assertIn("UseShellExecute = false", source)
        self.assertIn("not FileExists(LinkPath)", setup)
        self.assertIn('Filename: "{app}\\MAW-Lite.exe"', setup)
        activation = setup.split("function RegisterAndActivate", 1)[1].split("procedure CurStepChanged", 1)[0]
        last = activation.index("RegWriteStringValue(HKCU, UninstallKey, 'DisplayVersion'")
        for prerequisite in ("ValidShortcut", "ValidSelector", "MatchesManifest", "UninstallString"):
            self.assertLess(activation.index(prerequisite), last)

    def test_preview_cannot_publish_or_force_close(self):
        setup = (build.ROOT / "scripts/packaging/windows_lite.iss").read_text("utf-8")
        for required in ("PrivilegesRequired=lowest", "CloseApplications=no", "RestartApplications=no",
                         "CreateUninstallRegKey=no", "Check: MissingShortcut", "function HoldVersion",
                         "PlainAncestry(LinkPath)", "PlainAncestry(Root)", "PendingVersion",
                         runtime.SETUP_MUTEX, runtime.RUNNING_MUTEX, "#ifdef SignRelease\nSignTool=maw"):
            self.assertIn(required, setup)
        for forbidden in ("[InstallDelete]", "[UninstallDelete]", "[Run]", "restartreplace", "taskkill"):
            self.assertNotIn(forbidden, setup)
        workflow = (build.ROOT / ".github/workflows/pr-release-windows.yml").read_text("utf-8")
        self.assertIn("test_lite_installer:\n", workflow)
        rehearsal = workflow.split("  test-lite-installer:\n", 1)[1]
        self.assertIn("github.event_name == 'workflow_dispatch' && inputs.test_lite_installer", rehearsal)
        self.assertIn("smoke_windows_lite.py", rehearsal)
        for forbidden in ("upload-artifact", "secrets.", "--sign", "gh release"):
            self.assertNotIn(forbidden, rehearsal)
        self.assertNotIn("windows_lite", (build.ROOT / ".github/workflows/release.yml").read_text("utf-8"))
