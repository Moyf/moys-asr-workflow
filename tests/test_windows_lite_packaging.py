"""Portable-safe packaging invariants; real setup tests use a fresh hosted Windows profile."""
import hashlib
import json
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from maw import windows_lite_install as runtime
from scripts.packaging import windows_lite as build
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

    def test_supported_versions_are_safe_paths_and_compare_numerically(self):
        versions = ("1.13.99", "1.14.0-beta.2", "1.14.0-beta.10", "1.14.0-rc.1", "1.14.0", "1.14.1")
        numbers = [tuple(map(int, build.windows_version(v).split("."))) for v in versions]
        self.assertTrue(all(a < b for a, b in zip(numbers, numbers[1:])))
        for invalid in ("2.0.0", "1.01.2", "1.2.3-rc.0", "v1.2.3", "1.2.3-beta.001", "1.2.3/../z", "1.2.3\n"):
            with self.subTest(version=invalid), self.assertRaises(ValueError):
                build.windows_version(invalid)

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
