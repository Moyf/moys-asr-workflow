"""Exercise the standalone proxy without contacting TypeSafe."""
import base64
import importlib.util
import struct
import json
import unittest
from pathlib import Path
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "tools/jev-eval/serve.py"
spec = importlib.util.spec_from_file_location("jev_eval", path)
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class JevEvalTests(unittest.TestCase):
    def setUp(self):
        self.connect = self.enterContext(patch.object(server.http.client, "HTTPSConnection"))
        self.connection = self.connect.return_value
        self.response = self.connection.getresponse.return_value
        self.response.status = 200
        self.payload = {
            "model": "jev-latest", "state": {"left": "上", "right": "海"},
            "questions": {"spacing": {
                "type": "choice", "instructions": "Select", "criteria": {"join": "Join directly"},
            }},
        }

    def evaluate(self, **extra):
        return server.evaluate({**self.payload, **extra}, "Bearer fake-test-only")

    def test_one_request_and_only_normalized_answer(self):
        self.response.read.return_value = json.dumps({
            "answers": {"spacing": {"choice": "join", "confidence": .98, "detail": "irrelevant"}},
        }).encode()
        self.assertEqual(self.evaluate(reference="join"), (200, {"choice": "join", "confidence": .98}))
        self.connect.assert_called_once_with("api.typesafe.ai", timeout=25)
        method, route, body, headers = self.connection.request.call_args.args
        self.assertEqual((method, route), ("POST", "/v1/systemone"))
        self.assertEqual(json.loads(body), self.payload)
        self.assertEqual(headers["Authorization"], "Bearer fake-test-only")
        self.connection.close.assert_called_once()

    def test_no_redirect_no_retry_or_provider_details(self):
        for code in [301, 401, 403, 429, 500]:
            self.response.status = code
            self.assertEqual(self.evaluate(), (502 if code == 301 else code, {}))
        self.response.read.assert_not_called()
        self.assertEqual(self.connect.call_count, 5)

    def test_missing_confidence_and_invalid_choices(self):
        for value in [None, "0.9", True, 85, -1]:
            self.response.read.return_value = json.dumps({
                "answers": {"spacing": {"choice": "join", "confidence": value}},
            }).encode()
            self.assertEqual(self.evaluate(), (200, {"choice": "join", "confidence": None}))
        for data in [b"not json", b"{}", b'{"answers":{"spacing":{"choice":"invalid"}}}']:
            self.response.read.return_value = data
            self.assertEqual(self.evaluate(), (502, {}))

    def test_reject_multiple_questions_and_non_jev_models(self):
        for payload in [{"questions": {"a": {}, "b": {}}}, {"model": "invalid"}]:
            with self.assertRaises(ValueError):
                self.evaluate(**payload)
        self.connect.assert_not_called()

    def test_bailian_routes_only_to_known_regional_hosts(self):
        payload = {**self.payload, "model": "decision-model"}
        self.response.read.return_value = b'{"answers":{"spacing":{"choice":"join","confidence":0.82}}}'
        for region, workspace, host in [
            ("beijing", "", "trial.cn-beijing.maas.aliyuncs.com"),
            ("beijing", "llm-sample", "llm-sample.cn-beijing.maas.aliyuncs.com"),
            ("singapore", "llm-sample", "llm-sample.ap-southeast-1.maas.aliyuncs.com"),
        ]:
            code, answer = server.evaluate(payload, "Bearer fake-bailian", bailian=(region, workspace))
            self.assertEqual((code, answer), (200, {"choice": "join", "confidence": .82}))
            self.connect.assert_called_with(host, timeout=25)
            method, route, data, headers = self.connection.request.call_args.args
            self.assertEqual((method, route), ("POST", "/compatible-mode/v1/systemone"))
            self.assertEqual(headers["Authorization"], "Bearer fake-bailian")
            self.assertEqual(json.loads(data), payload)
        self.response.status = 403
        self.assertEqual(server.evaluate(payload, "Bearer fake", bailian=("beijing","")), (403, {}))
        self.assertEqual(self.connect.call_count, 4)

    def test_bailian_rejects_host_injection_or_model_mismatch_before_network(self):
        payload = {**self.payload, "model": "decision-model"}
        for params in [("beijing", "evil.com/"), ("singapore", ""), ("cn", "test"),
                       ("beijing", "llm@other"), ("beijing", "sk-fake"), None]:
            with self.assertRaises(ValueError):
                server.evaluate(payload, "Bearer fake", bailian=params)
        with self.assertRaises(ValueError):
            server.evaluate(self.payload, "Bearer fake", bailian=("beijing", ""))
        self.connect.assert_not_called()

    def test_bailian_routes_only_to_known_regional_hosts(self):
        payload = {**self.payload, "model": "decision-model"}
        self.response.read.return_value = b'{"answers":{"spacing":{"choice":"join","confidence":0.82}}}'
        for region, workspace, host in [
            ("beijing", "", "trial.cn-beijing.maas.aliyuncs.com"),
            ("beijing", "llm-sample", "llm-sample.cn-beijing.maas.aliyuncs.com"),
            ("singapore", "llm-sample", "llm-sample.ap-southeast-1.maas.aliyuncs.com"),
        ]:
            code, answer = server.evaluate(payload, "Bearer fake-bailian", bailian=(region, workspace))
            self.assertEqual((code, answer), (200, {"choice": "join", "confidence": .82}))
            self.connect.assert_called_with(host, timeout=25)
            method, route, data, headers = self.connection.request.call_args.args
            self.assertEqual((method, route), ("POST", "/compatible-mode/v1/systemone"))
            self.assertEqual(headers["Authorization"], "Bearer fake-bailian")
            self.assertEqual(json.loads(data), payload)
        self.response.status = 403
        self.assertEqual(server.evaluate(payload, "Bearer fake", bailian=("beijing","")), (403, {}))
        self.assertEqual(self.connect.call_count, 4)

    def test_bailian_rejects_host_injection_or_model_mismatch_before_network(self):
        payload = {**self.payload, "model": "decision-model"}
        for params in [("beijing", "evil.com/"), ("singapore", ""), ("cn", "test"),
                       ("beijing", "llm@other"), ("beijing", "sk-fake"), None]:
            with self.assertRaises(ValueError):
                server.evaluate(payload, "Bearer fake", bailian=params)
        with self.assertRaises(ValueError):
            server.evaluate(self.payload, "Bearer fake", bailian=("beijing", ""))
        self.connect.assert_not_called()

    def audio_input(self, model):
        wav = struct.pack('<4sI8sIHHIIHH4sI', b'RIFF', 38, b'WAVEfmt ', 16, 1, 1,
                          16000, 32000, 2, 16, b'data', 2) + bytes(2)
        return {"model": model, "question": "Listen to audio_0.",
                "audio": base64.b64encode(wav).decode(), "criteria": {"a": "First", "b": "Second"}}

    def test_gradio_upload_queue_and_event_stream(self):
        for model, route in [("Qwen-Audio-3.1-Jev-Tiny", "decide_tiny"), ("Qwen-Audio-3.1-Jev", "decide")]:
            self.connection.reset_mock()
            self.response.read.side_effect = [b'["/tmp/clip.wav"]', b'{"event_id":"abc123"}']
            self.response.readline.side_effect = [
                b'event: heartbeat', b'data: null', b'event: complete',
                b'data: [{"confidences":[{"label":"b","confidence":0.7},{"label":"a","confidence":0.3}]},"skip"]',
            ]
            code, data = server.evaluate_audio(self.audio_input(model))
            self.assertEqual((code, data["choice"], data["confidence"]), (200, "b", .7))
            upload, job, result = [call.args for call in self.connection.request.call_args_list]
            self.assertEqual(upload[:2], ("POST", "/gradio_api/upload"))
            self.assertIn(b'filename="clip.wav"', upload[2])
            self.assertEqual(job[:2], ("POST", "/gradio_api/call/" + route))
            args = json.loads(job[2])["data"]
            self.assertEqual(args[2]["path"], "/tmp/clip.wav")
            self.assertEqual(args[3], "a=First\nb=Second")
            self.assertEqual(result[:2], ("GET", job[1] + "/abc123"))
            for call in (upload, job, result):
                self.assertNotIn("Authorization", call[3])
            self.assertEqual(self.connection.close.call_count, 3)

    def test_audio_limits_and_untrusted_results(self):
        payload = self.audio_input("Qwen-Audio-3.1-Jev-Tiny")
        with self.assertRaises(ValueError):
            server.evaluate_audio({**payload, "audio": "AAAA"})
        self.connect.assert_not_called()
        self.response.status = 429
        self.assertEqual(server.evaluate_audio(payload), (429, {}))
        self.response.status = 200
        self.response.read.side_effect = [b'["clip.wav"]', b'{"event_id":"../../unknown"}']
        self.assertEqual(server.evaluate_audio(payload), (502, {}))
        self.assertEqual(self.connect.call_count, 3)
