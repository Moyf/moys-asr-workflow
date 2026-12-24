import io
import tarfile
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

from maw.alignment_models import (
    FIRERED_ASR2_CTC_DIRECTORY,
    FIRERED_ASR2_CTC_MODEL_FILE,
    FIRERED_ASR2_CTC_TOKENS_FILE,
    QWEN_FORCED_ALIGNER_MODEL_ID,
    _download_firered,
    find_alignment_model_path,
    inspect_alignment_model,
    normalize_alignment_model_id,
)


class AlignmentModelRegistryTests(unittest.TestCase):
    def test_firered_reports_exact_transfer_separately_from_extraction(self) -> None:
        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode="w:bz2") as tf:
            for name in (FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE):
                item = tarfile.TarInfo(f"model/{name}")
                item.size = 1
                tf.addfile(item, io.BytesIO(b"x"))
        data = archive.getvalue()
        for header in (str(len(data)), "", "invalid"):
            with self.subTest(header=header), tempfile.TemporaryDirectory() as root:
                response = io.BytesIO(data)
                response.headers = {"Content-Length": header}
                events = []
                with mock.patch("maw.alignment_models.urlopen", return_value=response):
                    _download_firered(root, events.append, events.append, threading.Event())
                transfers = [entry for entry in events if isinstance(entry, dict) and entry.get("kind") == "transfer"]
                self.assertEqual(transfers[-1]["currentBytes"], len(data))
                if header.isdecimal():
                    self.assertEqual(transfers[-1]["totalBytes"], len(data))
                else:
                    self.assertNotIn("totalBytes", transfers[-1])
                    self.assertNotIn("percent", transfers[-1])
                self.assertTrue(any(isinstance(entry, str) and "正在解压" in entry for entry in events))
                self.assertLess(events.index(transfers[-1]), next(i for i,v in enumerate(events) if isinstance(v,str) and "正在解压" in v))

    def test_slow_disconnect_cancel_and_restart_preserve_only_valid_cache(self) -> None:
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        archive = io.BytesIO()
        with tarfile.open(fileobj=archive, mode="w:bz2") as tf:
            for name in (FIRERED_ASR2_CTC_MODEL_FILE, FIRERED_ASR2_CTC_TOKENS_FILE):
                item = tarfile.TarInfo(f"model/{name}")
                item.size = 1
                tf.addfile(item, io.BytesIO(b"x"))
        body = archive.getvalue()
        request_count = 0
        release_slow_response = threading.Event()

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                nonlocal request_count
                request_count += 1
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                cut = len(body) // 2
                if request_count == 1:
                    # Delay a genuine first increment beyond the sampling window.
                    release_slow_response.wait(0.65)
                self.wfile.write(body[:cut])
                self.wfile.flush()
                if request_count == 1:
                    release_slow_response.wait(3)  # held mid-transfer until the callback cancels
                    return
                if request_count != 2:  # second attempt loses its connection mid-file
                    self.wfile.write(body[cut:])

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        with tempfile.TemporaryDirectory() as root, mock.patch(
            "maw.alignment_models.FIRERED_ASR2_CTC_URL", f"http://127.0.0.1:{server.server_port}/model"
        ):
            preserved = Path(root) / "other-model.weights"
            preserved.write_bytes(b"complete cache")
            stop = threading.Event()
            records = []

            def cancel_after_data(record):
                records.append(record)
                if record.get("currentBytes", 0):
                    stop.set()
                    release_slow_response.set()

            with self.assertRaisesRegex(RuntimeError, "取消"):
                _download_firered(root, lambda _: None, cancel_after_data, stop)
            self.assertEqual(records[-1]["currentBytes"], len(body) // 2)
            self.assertGreater(records[-1]["bytesPerSecond"], 0)
            self.assertFalse(any(Path(root).rglob("*.part")))
            with self.assertRaisesRegex(RuntimeError, "下载中断"):
                _download_firered(root, lambda _: None, records.append, threading.Event())
            self.assertFalse(any(Path(root).rglob("*.part")))
            self.assertFalse((Path(root) / "aligners" / FIRERED_ASR2_CTC_DIRECTORY).exists())

            _download_firered(root, lambda _: None, records.append, threading.Event())
            self.assertTrue(any(r.get("phase") == "extract" for r in records))
            _download_firered(root, lambda _: None, records.append, threading.Event())
            self.assertEqual(request_count, 3)  # fully cached restart: no fourth HTTP request
            self.assertEqual(preserved.read_bytes(), b"complete cache")

    def test_aliases_are_normalized_to_stable_ids(self) -> None:
        self.assertEqual(normalize_alignment_model_id("Qwen/Qwen3-ForcedAligner-0.6B"), QWEN_FORCED_ALIGNER_MODEL_ID)
        self.assertEqual(normalize_alignment_model_id("fire-red"), "firered-asr2-ctc")
        self.assertEqual(normalize_alignment_model_id("off"), "")

    def test_qwen_forced_aligner_reuses_qwen_local_huggingface_cache(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            snapshot = (
                root
                / "huggingface"
                / "hub"
                / "models--Qwen--Qwen3-ForcedAligner-0.6B"
                / "snapshots"
                / "revision"
            )
            snapshot.mkdir(parents=True)
            (snapshot / "model.safetensors").write_bytes(b"weights")
            (snapshot / "config.json").write_text("{}", encoding="utf-8")

            found = find_alignment_model_path(QWEN_FORCED_ALIGNER_MODEL_ID, model_cache_root=root)

            self.assertEqual(found, snapshot.resolve())
            self.assertEqual(
                inspect_alignment_model(
                    QWEN_FORCED_ALIGNER_MODEL_ID,
                    model_cache_root=root,
                    runtime_available=True,
                ).status,
                "installed",
            )

    def test_qwen_forced_aligner_reuses_modelscope_fallback_cache(self) -> None:
        """HF 回退下载写入 <缓存根>/modelscope 的对齐模型同样有效，
        否则下载完成后会误报「未通过完整性检查」。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            snapshot = (
                root
                / "modelscope"
                / "models"
                / "Qwen--Qwen3-ForcedAligner-0.6B"
                / "snapshots"
                / "master"
            )
            snapshot.mkdir(parents=True)
            (snapshot / "model.safetensors").write_bytes(b"weights")
            (snapshot / "config.json").write_text("{}", encoding="utf-8")
            (snapshot / "preprocessor_config.json").write_text("{}", encoding="utf-8")
            (snapshot / "tokenizer_config.json").write_text("{}", encoding="utf-8")

            # 隔离开发机真实的 HF home 缓存，确保命中的是 ModelScope 快照。
            with mock.patch(
                "maw.alignment_models._huggingface_cache_roots",
                return_value=[],
            ):
                found = find_alignment_model_path(QWEN_FORCED_ALIGNER_MODEL_ID, model_cache_root=root)
                status = inspect_alignment_model(
                    QWEN_FORCED_ALIGNER_MODEL_ID,
                    model_cache_root=root,
                    runtime_available=True,
                ).status

            self.assertEqual(found, snapshot.resolve())
            self.assertEqual(status, "installed")

    def test_downloaded_aligner_remains_detected_when_runtime_dependencies_are_missing(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            snapshot = (
                root
                / "huggingface"
                / "hub"
                / "models--Qwen--Qwen3-ForcedAligner-0.6B"
                / "snapshots"
                / "revision"
            )
            snapshot.mkdir(parents=True)
            (snapshot / "model.safetensors").write_bytes(b"weights")
            (snapshot / "config.json").write_text("{}", encoding="utf-8")

            status = inspect_alignment_model(
                QWEN_FORCED_ALIGNER_MODEL_ID,
                model_cache_root=root,
                runtime_available=False,
            )

            self.assertEqual(status.status, "runtime_missing")
            self.assertFalse(status.runtime_available)
            self.assertTrue(status.installed)
            self.assertEqual(Path(status.path), snapshot.resolve())

    def test_firered_requires_both_onnx_model_and_tokens(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            model_dir = root / "aligners" / FIRERED_ASR2_CTC_DIRECTORY
            model_dir.mkdir(parents=True)
            (model_dir / FIRERED_ASR2_CTC_MODEL_FILE).write_bytes(b"onnx")

            incomplete = inspect_alignment_model("firered-asr2-ctc", model_cache_root=root, runtime_available=True)
            self.assertEqual(incomplete.status, "missing")
            self.assertFalse(incomplete.installed)

            (model_dir / FIRERED_ASR2_CTC_TOKENS_FILE).write_bytes(b"a 1\n")
            complete = inspect_alignment_model("firered-asr2-ctc", model_cache_root=root, runtime_available=True)
            self.assertEqual(complete.status, "installed")
            self.assertEqual(Path(complete.path), model_dir.resolve())
            self.assertEqual(complete.installed_size, "8 B")
            self.assertEqual(complete.to_payload()["installedSize"], "8 B")

if __name__ == "__main__":
    unittest.main()
