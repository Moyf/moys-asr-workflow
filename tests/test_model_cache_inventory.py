import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from maw.gui_config import provider_by_id
from maw.gui_web import LauncherApi, LauncherPaths
from maw.model_cache_inventory import cache_entries


class CacheInventoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        # Windows runners may hand TemporaryDirectory a short 8.3 path.
        # The inventory returns the resolved spelling used for cache identity.
        self.root = Path(temp.name).resolve()
        self.env = mock.patch.dict(os.environ, {"HOME": str(self.root / "home"), "USERPROFILE": str(self.root / "home"),
                                                 "HF_HOME": str(self.root / "external"), "HF_HUB_CACHE": "",
                                                 "HUGGINGFACE_HUB_CACHE": "", "MODELSCOPE_CACHE": "", "MODELSCOPE_HOME": ""})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.model = next(m for m in provider_by_id("local").models if m.model_ref == "Qwen/Qwen3-ASR-0.6B")
        self.repo = self.root / "huggingface/hub/models--Qwen--Qwen3-ASR-0.6B"
        self.snapshot = self.repo / "snapshots" / ("a" * 40)
    def seed(self):
        self.snapshot.mkdir(parents=True)
        (self.snapshot / "model.safetensors").write_bytes(b"abc")
    def entries(self, saved=None):
        return cache_entries(self.model, self.root, saved or {})

    def test_managed_revision_and_custom_directory(self):
        self.seed()
        row, = self.entries()
        self.assertEqual((row["source"], row["version"], row["path"], row["sizeBytes"]),
                         ("Hugging Face", "a" * 40, str(self.snapshot), 3))
        custom = self.root / "user"
        custom.mkdir()
        custom_row = self.entries({self.model.id: str(custom)})[0]
        self.assertEqual(custom_row["source"], "custom")
        self.assertIsNone(custom_row["sizeBytes"])
    def test_no_unverified_mirror_revision_and_shared_aligner_protected(self):
        self.seed()
        mirror = self.root / "modelscope/Qwen/Qwen3-ASR-0.6B"
        mirror.mkdir(parents=True)
        (mirror / "model.safetensors").write_bytes(b"ab")
        aligner = self.root / "huggingface/hub/models--Qwen--Qwen3-ForcedAligner-0.6B/snapshots" / ("b" * 40)
        aligner.mkdir(parents=True)
        rows = self.entries()
        self.assertTrue(any(r["path"] == str(mirror) and r["source"] == "ModelScope" and not r["version"]
                             for r in rows))
        self.assertTrue(any(r["path"] == str(aligner)  for r in rows))


    def test_nano_lists_only_selected_backend_cache_without_shared_qwen_on_native(self):
        model = next(m for m in provider_by_id("local").models if m.engine == "cohere-transcribe-nano")
        from maw import cohere_gguf_runtime as gguf
        target = gguf.model_cache_file(self.root)
        target.parent.mkdir(parents=True)
        target.write_bytes(b"GGUFtest")
        (target.parent / "not-a-weight").write_bytes(b"not counted")
        unrelated = self.root / "huggingface/hub/models--Qwen--Qwen3-ForcedAligner-0.6B"
        unrelated.mkdir(parents=True)
        with (mock.patch("maw.cohere_platform.backend", return_value="gguf"),
              mock.patch.object(gguf, "MODEL_SIZE", 8)):
            row, = cache_entries(model, self.root, {})
            self.assertEqual((row["ref"], row["path"], row["sizeBytes"], row["version"]),
                             ("GGUF / CPU", str(target), 8, gguf.MODEL_REVISION))
            target.unlink()
            try:
                target.symlink_to(target.parent / "not-a-weight")
            except OSError:
                return  # Link creation may be restricted on Windows.
            with mock.patch.object(gguf, "is_nano_model") as inspect:
                self.assertEqual(cache_entries(model, self.root, {}), [])
                inspect.assert_not_called()

    def test_links_only_count_repo_blobs_never_external(self):
        self.seed()
        blob = self.repo / "blobs" / "example"
        blob.parent.mkdir()
        blob.write_bytes(b"1234")
        try:
            (self.snapshot / "weights").symlink_to(blob)
        except OSError:
            self.skipTest("File symlinks unavailable")
        self.assertEqual(self.entries()[0]["sizeBytes"], 7)
        other = self.root / "private"
        other.write_bytes(b"secret")
        (self.snapshot / "outside").symlink_to(other)
        self.assertIsNone(self.entries()[0]["sizeBytes"])

    def test_trusted_bridge_and_rescan(self):
        self.seed()
        api = LauncherApi(paths=LauncherPaths(root=self.root, env_path=self.root / ".test-config",
                                              launcher_html=self.root / "launcher.html"))
        payload = {"modelId": self.model.id}
        with (mock.patch("maw.gui_web.effective_config", return_value=SimpleNamespace(model_cache_root=str(self.root))),
              mock.patch("maw.gui_web._local_model_paths_config", return_value={})):
            self.assertFalse(api.inspect_model_cache(payload)["ok"])
            api._trusted_launcher_source = lambda: True
            self.assertEqual(api.inspect_model_cache(payload)["rows"][0]["sizeBytes"], 3)
            (self.snapshot / "model.safetensors").write_bytes(b"new size")
            self.assertEqual(api.inspect_model_cache(payload)["rows"][0]["sizeBytes"], 8)
