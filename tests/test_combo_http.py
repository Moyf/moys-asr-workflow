import copy
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from maw.gui_web import LauncherApi, LauncherPaths
from maw.postprocess_io import read_project
from maw.project_tracks import get_main_track


class ComboHttpTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "source.mosp"
        rows = [{"id": f"id{i}", "text": f"欧卡{i}号", "start": i * 1000, "end": i * 1000 + 900} for i in range(84)]
        self.source.write_text(json.dumps({"segments": rows}, ensure_ascii=False), encoding="utf-8")
        self.source_bytes = self.source.read_bytes()
        self.seen = []
        self.policy = "ok"
        self.started = threading.Event()
        self.release = threading.Event()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                owner.seen.append(body)
                if isinstance(owner.policy, int) or (owner.policy == "later429" and len(owner.seen) == 2):
                    status = owner.policy if isinstance(owner.policy, int) else 429
                    data = b'{"error":{"message":"fixture error"}}'
                    self.send_response(status)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                if owner.policy == "block":
                    self.wfile.write(b'data: {"choices":[{"delta":{"content":"{"}}]}\n\n')
                    self.wfile.flush()
                    owner.started.set()
                    owner.release.wait(4)
                    return
                data = json.loads(body["messages"][-1]["content"])[0]
                rows = copy.deepcopy(data["atoms"])
                for row in rows:
                    row["text"] = row["text"].replace("欧卡", "Orca")
                if owner.policy == "missing" and len(owner.seen) == 1:
                    rows.pop(1)
                response = json.dumps({"atoms": rows}, ensure_ascii=False)
                packet = json.dumps({"choices": [{"delta": {"content": response}}]}, ensure_ascii=False).encode("utf-8")
                self.wfile.write(b"data: " + packet + b"\n\ndata: [DONE]\n\n")
                self.wfile.flush()

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)
        endpoint = f"http://127.0.0.1:{self.server.server_port}/v1"
        values = {"apiKey": "", "baseUrl": endpoint, "model": "fake", "reasoningMode": "off"}
        for item in (patch("maw.gui_web._sync_local_runtime_root"), patch("maw.gui_web._postprocess_values", return_value=values)):
            item.start()
            self.addCleanup(item.stop)
        self.api = LauncherApi(paths=LauncherPaths(self.root, self.root / "unused-config", self.root / "index.html"), window_getter=lambda: None)
        self.api.pump.start = lambda: None
        self.api._emit = lambda event: None

    def stop_server(self):
        self.release.set()
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(3)

    def payload(self):
        return {"operation": "combo", "operationId": "http-test", "projectPath": str(self.source), "providerId": "custom", "outputMode": "both", "customPrompt": "", "comboOptions": {"proofread": True, "resegment": False, "bold": False}}

    def test_auth_address_and_rate_limit_stop_without_more_requests(self):
        for status in (401, 403, 404, 429):
            with self.subTest(status=status):
                self.policy = status
                self.seen.clear()
                result = self.api.run_llm_postprocess(self.payload())
                self.assertFalse(result["ok"])
                self.assertEqual(result["httpStatus"], status)
                self.assertEqual(len(self.seen), 1)
                self.assertEqual(result["stats"], {"batches": 3, "successful": 0, "failed": 1, "unattempted": 2, "requests": 1})
                self.assertFalse([path for path in self.root.glob("source*.mosp") if path != self.source])
                self.assertEqual(self.source.read_bytes(), self.source_bytes)

    def test_later_rate_limit_preserves_rest_and_counts_unattempted(self):
        self.policy = "later429"
        result = self.api.run_llm_postprocess(self.payload())
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.seen), 2)
        self.assertEqual(result["stats"], {"batches": 3, "successful": 1, "failed": 1, "unattempted": 1, "requests": 2})
        cues = get_main_track(read_project(Path(result["projectPath"])))["segments"]
        self.assertEqual(sum("Orca" in row["text"] for row in cues), 40)
        self.assertTrue(any("未请求" in warning for warning in result["warnings"]))
        self.assertEqual(self.source.read_bytes(), self.source_bytes)

    def test_missing_id_accepts_only_complete_cues_without_retry(self):
        self.policy = "missing"
        result = self.api.run_llm_postprocess(self.payload())
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(self.seen), 3)
        cues = get_main_track(read_project(Path(result["projectPath"])))["segments"]
        self.assertEqual(sum("Orca" in row["text"] for row in cues), 83)
        self.assertEqual(cues[1]["text"], "欧卡1号")
        self.assertTrue(any("第 2 条" in warning for warning in result["warnings"]))

    def test_http_stream_cancel_closes_and_writes_nothing(self):
        self.policy = "block"
        result = []
        worker = threading.Thread(target=lambda: result.append(self.api.run_llm_postprocess(self.payload())), daemon=True)
        worker.start()
        try:
            self.assertTrue(self.started.wait(3))
            self.assertTrue(self.api.cancel_postprocess({"operationId": "http-test"})["cancelled"])
            worker.join(3)
            self.assertFalse(worker.is_alive())
            self.assertEqual(result[0]["code"], "postprocess_cancelled")
            self.assertEqual(len(self.seen), 1)
            self.assertEqual(self.source.read_bytes(), self.source_bytes)
            self.assertFalse([path for path in self.root.glob("source*.mosp") if path != self.source])
        finally:
            self.release.set()
            worker.join(3)


if __name__ == "__main__":
    unittest.main()
