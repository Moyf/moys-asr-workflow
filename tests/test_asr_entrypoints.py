"""Exercise source and frozen-dispatch ASR routes without network or models."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
PROVIDERS = ("qwen", "soniox", "doubao", "bcut", "tencent", "openai", "moss", "local")


class AsrEntrypointTests(unittest.TestCase):
    def test_providers_read_their_own_config_path_with_literal_values(self) -> None:
        from maw import bcut, doubao, soniox
        from maw.asr import qwen

        with tempfile.TemporaryDirectory() as directory:
            for provider in (bcut, doubao, soniox, qwen):
                path = Path(directory) / (provider.__name__ + ".txt")
                with self.subTest(provider=provider.__name__), mock.patch.object(provider, "ENV_FILE", path):
                    self.assertEqual(provider._load_env_file(), {})
                    path.write_text(' # ignored\nbad line\nname=first\n name = 字=a \nempty=\nquoted="x" # y\n',
                                    encoding="utf-8")
                    self.assertEqual(provider._load_env_file(), {"name": "字=a", "empty": "", "quoted": '"x" # y'})

    def assert_help(self, command: list[str]) -> None:
        result = subprocess.run(
            [sys.executable, *command, "--help"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr[-2000:])
        self.assertIn("usage:", result.stdout.lower())
        self.assertIn("--audio-track", result.stdout)

    def test_source_modules_accept_provider_arguments(self) -> None:
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                self.assert_help(["-m", f"maw.asr.{provider}"])

    def test_internal_transcription_handlers_accept_provider_arguments(self) -> None:
        for provider in PROVIDERS:
            with self.subTest(provider=provider):
                handler = "_run_internal_transcribe" + ("" if provider == "qwen" else f"_{provider}")
                # The GUI parser owns --help; exercise its transcription handler
                # directly in a fresh interpreter, as the frozen branch does.
                driver = (
                    "import sys; import maw_gui; "
                    f"raise SystemExit(maw_gui.{handler}(sys.argv[1:]))"
                )
                self.assert_help(["-c", driver])


if __name__ == "__main__":
    unittest.main()
