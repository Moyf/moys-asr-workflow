"""Contract checks complement (never replace) the disposable two-platform runner."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from scripts.packaging import starlight_windows as package
from tests.compact_assertions import CompactContainerAssertions


class StarlightPackagingTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.stage = self.root / "stage"
        self.stage.mkdir()
        self.portable = self.root / "MAW"
        for name in package.REQUIRED:
            path = self.portable / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"synthetic")
        self.script = (package.ROOT / "scripts/packaging/starlight_windows.iss").read_text("utf-8")

    def test_preview_cannot_be_built_as_a_stable_or_1x_installer(self) -> None:
        for version in ["1.13.0", "2.0.0", "2.0.0-beta.1\n", "v2.0.0", "2.00.0-rc.1", "2.1.0-rc.0"]:
            with self.subTest(version=version), self.assertRaises(ValueError):
                package.metadata(version)
        for version in ["2.0.0-beta.1", "2.1.2-rc.12"]:
            marker = json.loads(package.metadata(version))
            self.assertEqual(marker["app_id"], "{" + package.PRODUCT_ID + "}")
            self.assertFalse(marker["auto_install"])
            self.assertEqual(marker["channel"], "starlight-preview")

    def test_payload_stages_only_the_installed_copy_with_new_name(self) -> None:
        package.stage_files(self.portable, self.stage, "2.0.0-beta.1")
        entries = (self.stage / "files.iss").read_text("utf-8-sig").splitlines()
        self.assertEqual(len(entries), len(package.REQUIRED))
        self.assertEqual(sum('DestName: "MAW-Starlight.exe"' in row for row in entries), 1)
        self.assertTrue((self.stage / package.INSTALL_MARKER).exists())
        self.assertFalse((self.portable / package.INSTALL_MARKER).exists())
        self.assertEqual((self.portable / "MAW.exe").read_bytes(), b"synthetic")

    def test_build_rejects_private_data_mixed_packages_and_incomplete_inputs(self) -> None:
        for bad in [".env", "MAW-Starlight.exe", "_internal/secret.key", "_internal/some-project.mosp",
                    "_internal/ffmpeg.exe", "_internal/.env", "_internal/sub{app}", "_internal/user.env",
                    "bootstrap/maw-install.json", "_internal/server-editor-settings.json"]:
            with self.subTest(path=bad):
                path = self.portable / bad
                path.write_bytes(b"synthetic")
                with self.assertRaises(ValueError):
                    package.payload(self.portable)
                path.unlink()
        (self.portable / "MAW.exe").unlink()
        with self.assertRaises(ValueError):
            package.payload(self.portable)

    def test_fresh_installer_never_claims_the_default_extension_or_deletes_a_tree(self) -> None:
        self.assertIn(r"DefaultDirName={localappdata}\Programs\MAW-Starlight", self.script)
        self.assertIn("Flags: unchecked", self.script)
        self.assertIn("OwnedPaths(True)", self.script)
        self.assertIn("OwnedPaths(False)", self.script)
        self.assertIn(' --open-project ""%1""', self.script)
        rows = [line for line in self.script.splitlines() if line.startswith("Root:")]
        self.assertTrue(rows)
        self.assertTrue(all('Tasks: openwith' in line and (r"Software\Classes" in line or r"Software\RegisteredApplications" in line) for line in rows))
        self.assertTrue(all("{#ProgId}" in line for line in rows))
        self.assertTrue(all("OpenWithProgids" in line or "FileAssociations" in line for line in rows if ".mosp" in line))
        self.assertIn("ms-settings:defaultapps?registeredAppUser=MAW.Starlight", self.script)
        self.assertIn("postinstall shellexec nowait skipifsilent", self.script)
        self.assertIn("mose.ico", self.script)
        self.assertNotIn("UserChoice", "".join(rows))
        for unwanted in ("[UninstallDelete]", "DelTree(", "Root: HKLM", "uninsdeletekey;"):
            self.assertNotIn(unwanted, self.script)

    def test_real_install_harness_refuses_local_machine(self) -> None:
        harness = package.ROOT / "scripts/packaging/smoke_starlight_windows.py"
        result = subprocess.run([sys.executable, str(harness)], capture_output=True, text=True, timeout=15,
                                env={**os.environ, "GITHUB_ACTIONS": "false"})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Refusing to install outside", result.stderr)

    def test_legacy_setup_is_not_silently_substituted_by_the_coexistence_fixture(self) -> None:
        workflow = (package.ROOT / ".github/workflows/starlight-preview.yml").read_text("utf-8")
        harness = (package.ROOT / "scripts/packaging/smoke_starlight_windows.py").read_text("utf-8")
        fixture = (package.ROOT / "tests/fixtures/starlight_1x.iss").read_text("utf-8")
        self.assertEqual(workflow.count("671df20c8d894892f2a62203789e4da78d3d2d72"), 2)
        self.assertIn("legacy-installer:", workflow)
        self.assertIn("smoke_starlight_windows.py --check-1x", workflow)
        self.assertNotIn("continue-on-error", workflow)
        self.assertIn("lite.compile_setup(iscc", harness)
        self.assertIn("build_fixture(iscc, lite", harness)
        self.assertIn('f"/LOG={path}"', harness)
        self.assertIn("if path.exists():", harness)
        self.assertIn("github-hosted", fixture)
        self.assertIn("pull_request", fixture)
        self.assertNotIn("[UninstallDelete]", fixture)
        self.assertNotIn("[Run]", fixture)

    def test_manual_and_automatic_preview_stage_the_same_portable_zip(self) -> None:
        commands = [
            r"Rename-Item -LiteralPath 'dist\MAW\MAW.exe' -NewName 'MAW-Starlight-Portable.exe'",
            r"Rename-Item -LiteralPath 'dist\MAW' -NewName 'MAW-Starlight-Lite'",
            r"& ./scripts/packaging/compress-windows-archive.ps1 -Source 'dist\MAW-Starlight-Lite' -Destination $Archive",
        ]
        for name in ("windows-full-manual.yml", "pr-release-windows.yml"):
            with self.subTest(workflow=name):
                workflow = (package.ROOT / ".github/workflows" / name).read_text("utf-8")
                block = workflow.split("- name: Create MAW-lite release preview archive", 1)[1].split("- name:", 1)[0]
                actual = [line.strip() for line in block.splitlines() if line.strip().startswith(("Rename-Item ", "& "))]
                self.assertEqual(actual, commands)
                self.assertLess(workflow.index("scripts/packaging/smoke_editor.py $ExePath"), workflow.index(commands[0]))
                if name == "windows-full-manual.yml":
                    self.assertLess(block.index(commands[-1]), block.index(
                        ".getinfo('MAW-Starlight-Lite/MAW-Starlight-Portable.exe')"))

    def test_hosted_checks_do_not_publish_or_sign_with_production_material(self) -> None:
        workflow = (package.ROOT / ".github/workflows/starlight-preview.yml").read_text("utf-8")
        for required in ("contents: read", "macos-15", "windows-2022", "branches: [2.0dev]",
                         "scripts/packaging/starlight_macos.sh", "scripts/packaging/smoke_starlight_windows.py",
                         "MAW-Starlight.app", "codesign --verify --deep --strict", "ffmpeg/bin/ffprobe"):
            self.assertIn(required, workflow)
        for forbidden in ("pull_request_target", "secrets.", "contents: write", "gh release", "self-hosted"):
            self.assertNotIn(forbidden, workflow)
        release = (package.ROOT / ".github/workflows/release.yml").read_text("utf-8")
        for required in ("MAW-Starlight-Lite.app", "MAW-Starlight.app",
                         "NewName 'MAW-Starlight-Lite'", "NewName 'MAW-Starlight'"):
            self.assertIn(required, release)
        self.assertNotIn("smoke_starlight_windows.py", release)
        self.assertEqual(release.count("NewName 'MAW-Starlight-Portable.exe'"), 2)
        preview = (package.ROOT / ".github/workflows/pr-release-windows.yml").read_text("utf-8")
        self.assertIn("NewName 'MAW-Starlight-Portable.exe'", preview)
        spec = (package.ROOT / "scripts/packaging/MAW.spec").read_text("utf-8")
        self.assertIn("bundle_identifier='com.moy.mawsasrworkflow.starlight'", spec)
        self.assertIn("'MAWAutoInstallUpdates': False", spec)
