"""Exercise the standalone proxy without contacting TypeSafe."""
import base64
import importlib.util
import struct
import json
import unittest
from tests.compact_assertions import CompactContainerAssertions

import tempfile
import threading
import http.client
from datetime import datetime
from pathlib import Path
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "tools/jev-eval/serve.py"
spec = importlib.util.spec_from_file_location("jev_eval", path)
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class BenchmarkBoundaries(unittest.TestCase):
    def test_only_offer_a_timed_safe_boundary(self):
        spec = importlib.util.spec_from_file_location("boundaries", path.with_name("boundaries.py"))
        boundaries = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(boundaries)

        def propose(left, right, gap):
            return boundaries.propose({
                "text": left + right, "start": 0, "end": 3000,
                "items": [{"text": left, "start": 0, "end": 1000},
                          {"text": right, "start": 1000 + gap, "end": 3000}],
            })

        self.assertEqual(propose("请先保存，", "再关闭窗口。", 80),
                         ({"left": "请先保存，", "right": "再关闭窗口。", "gapMs": 80}, True))
        self.assertIsNone(propose("请先保存", "再关闭窗口。", 80))
        self.assertIsNone(propose("需要等待120", "分钟才能完成。", 350))
        self.assertIsNone(propose("打开工作Space", "Bar查看历史。", 350))
        self.assertIsNone(propose("请先保存，", "再关闭窗口。", -40))


class JevEvalTests(CompactContainerAssertions, unittest.TestCase):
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

    @unittest.skipIf(server.KEY_DIR is None, "Windows DPAPI required")
    def test_dpapi_storage_is_provider_scoped(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(server, "KEY_DIR", Path(directory)):
            server.save_key("openai", "dummy-local-key")
            path = server.key_path("openai")
            self.assertNotIn(b"dummy-local-key", path.read_bytes())
            self.assertEqual(server.saved_providers(), "openai")
            self.assertEqual(server.load_key("openai"), "dummy-local-key")
            server.key_path("bailian").write_bytes(path.read_bytes())
            with self.assertRaises(OSError):
                server.load_key("bailian")
            with self.assertRaises(ValueError):
                server.key_path("../outside")

    @unittest.skipIf(server.KEY_DIR is None, "Windows DPAPI required")
    def test_local_key_use_requires_matching_provider_session_and_success(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.object(server, "KEY_DIR", Path(directory)))
        evaluate = self.enterContext(patch.object(server, "evaluate"))
        local = self.enterContext(server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler))
        local.host = f"127.0.0.1:{local.server_port}"
        thread = threading.Thread(target=local.serve_forever, kwargs={"poll_interval": .05}, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(local.shutdown)

        def send(route, action, key="", session=server.KEY_SESSION):
            headers = {"Content-Type": "application/json", "Origin": "http://" + local.host,
                       "X-Jev-Key": action, "X-Jev-Session": session, "X-Bailian-Region": "beijing"}
            if key:
                headers["Authorization"] = "Bearer " + key
            conn = http.client.HTTPConnection(local.host, timeout=3)
            try:
                conn.request("POST", "/api/" + route, b'{"provider":"openai"}', headers)
                response = conn.getresponse()
                body = response.read()
                self.assertNotIn(b"fake-local", body)
                return response.status
            finally:
                conn.close()

        evaluate.return_value = (401, {})
        self.assertEqual(send("luna", "remember", "fake-local"), 401)
        self.assertEqual(server.saved_providers(), "")
        evaluate.return_value = (200, {"choice": "join"})
        self.assertEqual(send("luna", "remember", "fake-local"), 200)
        self.assertEqual(send("luna", "use", session="wrong"), 403)
        self.assertEqual(send("systemone", "use"), 409)
        self.assertEqual(send("bailian", "use"), 409)
        self.assertEqual(send("audio-jev", "use"), 403)
        self.assertEqual(send("luna", "use"), 200)
        self.assertEqual(evaluate.call_args.args[1], "Bearer fake-local")
        self.assertTrue(evaluate.call_args.kwargs["luna"])
        self.assertEqual(send("forget", "forget"), 200)
        self.assertEqual(send("luna", "use"), 409)

    def test_luna_usage_includes_writes_once_and_no_extra_reasoning_charge(self):
        usage = {"input_tokens": 1000, "input_tokens_details": {"cached_tokens": 400, "cache_write_tokens": 200},
                 "output_tokens": 100, "output_tokens_details": {"reasoning_tokens": 80}}
        bill = server.pricing({"usage": usage}, "gpt-6-luna", 0)
        self.assertEqual((bill["currency"], bill["nano"]), ("USD", 119000))
        for invalid in [None, {}, dict(usage, input_tokens=300), dict(usage, output_tokens=-4)]:
            self.assertIsNone(server.pricing({"usage": invalid}, "gpt-6-luna", 0))

    def test_deepseek_uses_beijing_clock_and_weekday_holidays(self):
        def peak(local):
            return server.deepseek_peak(datetime.fromisoformat(local + "+08:00").timestamp())
        for at in ("09:00", "11:59", "14:00", "17:59"):
            self.assertTrue(peak("2026-12-28T" + at))
        for at in ("08:59", "12:00", "13:59", "18:00"):
            self.assertFalse(peak("2026-12-28T" + at))
        self.assertFalse(peak("2026-12-27T10:00"))
        self.assertFalse(peak("2027-01-01T10:00"))

    def test_deepseek_validates_destination_effort_json_and_price(self):
        payload = dict(self.payload, model="deepseek-flash", reference="hidden")
        message = {"message": {"content": '{"choice":"join"}', "reasoning_content": "hidden"}, "finish_reason": "stop"}
        usage = {"prompt_tokens": 1000, "prompt_cache_hit_tokens": 600, "completion_tokens": 100}
        for model, nano in [("deepseek-flash", 812000), ("deepseek-v4-pro", 3240000)]:
            payload["model"] = model
            for level in ("none", "low", "high", "max"):
                payload["reasoning"] = {"effort": level}
                for hour, factor in [(9, 2), (18, 1)]:
                    created = int(datetime.fromisoformat(f"2026-12-28T{hour:02}:00+08:00").timestamp())
                    response = {"choices": [message], "usage": usage, "created": created}
                    self.response.read.return_value = json.dumps(response).encode()
                    code, result = server.evaluate(payload, "Bearer dummy", deepseek=True)
                    self.assertEqual((code, result["choice"], result["confidence"]), (200, "join", None))
                    self.assertNotIn("hidden", str(result))
                    self.assertEqual((result["bill"]["nano"], result["bill"]["currency"]), (nano*factor, "CNY"))
                    self.connect.assert_called_with("api.deepseek.com", timeout=180)
                    method, route, body, _ = self.connection.request.call_args.args
                    self.assertEqual((method, route), ("POST", "/chat/completions"))
                    request = json.loads(body)
                    self.assertEqual(request["thinking"]["type"], "disabled" if level == "none" else "enabled")
                    self.assertEqual(request.get("reasoning_effort"), None if level == "none" else level)
                    self.assertEqual(json.loads(request["messages"][1]["content"]),
                                     {k: payload[k] for k in ("state", "questions")})
        for bad in (dict(message, finish_reason="length"), dict(message, message={"content": '{"choice":"bad"}'})):
            self.response.read.return_value = json.dumps({"choices": [bad]}).encode()
            self.assertEqual(server.evaluate(payload, "Bearer dummy", deepseek=True), (502, {}))
        for bad in (dict(payload, model="gpt-6-luna"), dict(payload, reasoning={"effort": "medium"})):
            with self.assertRaises(ValueError):
                server.evaluate(bad, "Bearer dummy", deepseek=True)

    def test_luna_is_fixed_to_responses_and_does_not_invent_confidence(self):
        payload = dict(self.payload, model="gpt-6-luna", reference="hidden")
        response = {"status": "completed", "output": [
            {"type": "reasoning"}, {"type": "message", "content": [
                {"type": "output_text", "text": json.dumps({"choice": "join"})}]}]}
        self.response.read.return_value = json.dumps(response).encode()
        for effort in server.EFFORTS:
            payload["reasoning"] = {"effort": effort}
            self.assertEqual(server.evaluate(payload, "Bearer dummy", luna=True),
                             (200, {"choice": "join", "confidence": None}))
            self.connect.assert_called_with("api.openai.com", timeout=180)
            method, route, body, headers = self.connection.request.call_args.args
            self.assertEqual((method, route), ("POST", "/v1/responses"))
            request = json.loads(body)
            self.assertFalse(request["store"])
            self.assertEqual(request["reasoning"], {"effort": effort})
            self.assertEqual(request["text"]["format"]["schema"]["properties"]["choice"]["enum"], ["join"])
            self.assertEqual(json.loads(request["input"]), {k: payload[k] for k in ("state", "questions")})
        for invalid in ({"status": "incomplete"}, {"status": "completed", "output": []},
                        {"status": "completed", "output": [{"type": "message", "content": [{"type": "refusal"}]}]}):
            self.response.read.return_value = json.dumps(invalid).encode()
            self.assertEqual(server.evaluate(payload, "Bearer dummy", luna=True), (502, {}))
        with self.assertRaises(ValueError):
            server.evaluate(dict(payload, reasoning={"effort": "arbitrary"}), "Bearer dummy", luna=True)
        with self.assertRaises(ValueError):
            server.evaluate(self.payload, "Bearer dummy", luna=True)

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

    def test_custom_choice_keeps_question_name_and_case_but_not_local_metadata(self):
        body = {"state": {"text": "example", "A": "ex｜ample", "gapMs": 0},
                "questions": {"my_Split2": {"type": "choice", "instructions": "Select one",
                                           "criteria": {"A": "Split", "keep": "Keep"}}}}
        self.response.read.return_value = b'{"answers":{"my_Split2":{"choice":"A"}}}'
        code, result = self.evaluate(**body, origin={"cue": 100}, expected="keep")
        self.assertEqual((code, result["choice"]), (200, "A"))
        self.assertEqual(json.loads(self.connection.request.call_args.args[2]), {"model": "jev-latest", **body})

    def test_reject_unexpected_choice_fields_before_network(self):
        spec = self.payload["questions"]["spacing"]
        for update in [{"instructions": ""}, {"criteria": {}}, {"criteria": {"A": None}},
                       {"type": "text"}, {"expected": "join"}]:
            with self.assertRaises(ValueError):
                self.evaluate(questions={"case_1": {**spec, **update}})
        self.connect.assert_not_called()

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
