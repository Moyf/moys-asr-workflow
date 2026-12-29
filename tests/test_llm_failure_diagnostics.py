from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import requests

from maw.postprocess import LlmPostprocessRequest, OutputMode, PostprocessStepError, run_llm_postprocess
from maw.postprocess_llm import (
    MAX_PROBE_RESPONSE_CHARS, LlmClientError, LlmSettings, complete_subtitle_groups,
    list_llm_models, test_llm_connection as check_llm_connection,
)
from tests.compact_assertions import CompactContainerAssertions


class ProbeResponseTests(CompactContainerAssertions, unittest.TestCase):
    settings = LlmSettings("custom", "candidate-secret", "https://example.test/v1", "demo")

    def failed_probe(self, action, body, *, status=400, request_id="req_0123"):
        response = requests.Response()
        response.status_code = status
        response.encoding = "utf-8"
        response.headers.update({"x-request-id": request_id, "Set-Cookie": "session=header-private"})
        response._content = (body if isinstance(body, str) else json.dumps(body)).encode()
        with mock.patch("maw.postprocess_llm.requests.Session") as factory:
            session = factory.return_value
            session.__enter__.return_value = session
            session.post.return_value = session.get.return_value = response
            with self.assertRaises(LlmClientError) as raised:
                action(self.settings)
        return raised.exception

    def test_probe_retains_nested_reason_separately_from_summary_and_log_text(self):
        body = {
            "error": {
                "message": "Invalid parameter",
                "param": "max_tokens",
                "details": [{"reason": "参数无效" * 100 + " (only max_completion_tokens is supported)"}],
                "metadata": {"authorization": "auth-private", "refresh_token": ["other-private"]},
            },
            "request_id": "provider-id",
            "request": {"body": "request-private"},
            "debug": [self.settings.api_key, "https://example.test/v1?signature=query-private",
                      r"C:\Users\Private Person\config", "/home/local-private/secret"],
        }
        for action in (check_llm_connection, list_llm_models):
            with self.subTest(action=action.__name__):
                error = self.failed_probe(action, body)
                probe = error.probe_response
                self.assertFalse(probe.truncated)
                self.assertEqual(probe.request_id, "req_0123")
                result = json.loads(probe.body)
                self.assertEqual(result["error"]["details"], body["error"]["details"])
                self.assertEqual(result["request_id"], "provider-id")
                self.assertNotIn("max_completion_tokens", str(error))
                self.assertNotIn("max_completion_tokens", repr(error))
                self.assertNotIn("req_0123", repr(error))
                for private in (self.settings.api_key, "example.test", "-private", "Private Person"):
                    self.assertNotIn(private, probe.body + str(error))

    def test_plain_text_keeps_lines_and_masks_untrusted_credentials_and_paths(self):
        body = (
            "Bad gateway\nTry another model\nAuthorization: Bearer token-private\n"
            "Cookie: auth=cookie-private; session=other-private\n"
            "Local file: D:\\Test Folder\\path-private\n"
            "Error at /Users/posix-private/data\napi_key=key-private"
        )
        for action in (check_llm_connection, list_llm_models):
            with self.subTest(action=action.__name__):
                error = self.failed_probe(action, body, status=502, request_id=self.settings.api_key)
                self.assertIn("Bad gateway\nTry another model", error.probe_response.body)
                self.assertNotIn("-private", error.probe_response.body + str(error))
                self.assertFalse(error.probe_response.request_id)

    def test_route_suggestion_survives_redaction_of_nested_credentials(self):
        hint = "Use /v1/chat/completions instead of /v1/completions for chat models. Or try /v1/responses."
        body = {
            "message": hint,
            "metadata": {"raw": json.dumps({"Set-Cookie": "session=nested-private"})},
            "file": "/models/local-private/weights",
        }
        error = self.failed_probe(check_llm_connection, body)
        self.assertEqual(json.loads(error.probe_response.body)["message"], hint)
        self.assertNotIn("-private", error.probe_response.body)

    def test_probe_masks_a_key_echoed_as_a_json_number(self):
        self.settings = LlmSettings("custom", "12345678", "https://example.test/v1", "demo")
        error = self.failed_probe(list_llm_models, {"value": 12345678, "status": 400})
        self.assertEqual(json.loads(error.probe_response.body), {"value": "[REDACTED]", "status": 400})

    def test_http_200_error_envelopes_retain_details_but_other_success_bodies_stay_private(self):
        for action in (check_llm_connection, list_llm_models):
            with self.subTest(action=action.__name__):
                body = {"error": {"message": "No access", "code": "provider_code"}}
                error = self.failed_probe(action, body, status=200)
                self.assertEqual(error.status_code, 200)
                self.assertEqual(json.loads(error.probe_response.body), body)
                malformed = self.failed_probe(action, {"unrelated": "body-private"}, status=200)
                self.assertIsNone(malformed.probe_response)
        error = self.failed_probe(list_llm_models, {"data": [], "error": "No access"}, status=200)
        self.assertIn("model list is empty", str(error))
        self.assertIn("No access", error.probe_response.body)

    def test_probe_truncates_after_redacting_and_ignores_non_identifier_header(self):
        size = MAX_PROBE_RESPONSE_CHARS
        error = self.failed_probe(check_llm_connection, "x" * (size - 5) + self.settings.api_key + "tail",
                                  request_id="Bearer header-private")
        self.assertTrue(error.probe_response.truncated)
        self.assertEqual(len(error.probe_response.body), size)
        self.assertNotIn("candi", error.probe_response.body)
        self.assertFalse(error.probe_response.request_id)

    def test_regular_completion_has_no_probe_response(self):
        def run(settings):
            complete_subtitle_groups(settings, "Return JSON.", [{"id": "c1", "text": "test"}])
        error = self.failed_probe(run, {"error": {"message": "Invalid model"}, "extra": "body-private"})
        self.assertEqual(error.status_code, 400)
        self.assertIsNone(error.probe_response)
        self.assertNotIn("body-private", repr(error))


class LlmFailureDiagnosticsTests(CompactContainerAssertions, unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "input.mosp"
        self.source.write_text(json.dumps({"segments": [{"start": 0, "end": 1000, "text": "你好"}]}, ensure_ascii=False), encoding="utf-8")
        self.request = LlmPostprocessRequest(project_path=self.source, srt_path=None, operation="proofread", output_mode=OutputMode.BOTH, custom_prompt="", output_directory=self.root)

    def test_success_leaves_no_record(self):
        artifact = run_llm_postprocess(self.request, complete=lambda _p, _r: {"groups": [{"id": "c0001", "text": "你好"}]})
        self.assertTrue(artifact.project_path.is_file())
        self.assertFalse(list(self.root.glob("*.md")))

    def test_invalid_json_retries_are_summarized_without_raw_text(self):
        replies = iter(["first-broken", "second-broken token=private-token"])
        settings = LlmSettings("custom", "", "http://127.0.0.1:1234/v1", "test")
        with mock.patch("maw.postprocess_llm._request_completion", side_effect=lambda *_a, **_k: {"choices": [{"message": {"content": next(replies)}}]}):
            with self.assertRaises(PostprocessStepError) as caught:
                run_llm_postprocess(self.request, complete=lambda prompt, rows: complete_subtitle_groups(settings, prompt, rows))
        self.assertIn("校对脱敏诊断记录：", str(caught.exception))
        report = next(self.root.glob("*.json")).read_text(encoding="utf-8")
        self.assertNotIn("first-broken", report)
        self.assertNotIn("second-broken", report)
        self.assertNotIn("private-token", report)
        self.assertEqual(report.count("unparseable"), 2)
        self.assertFalse(list(self.root.glob("*.srt")))

    def test_record_write_failure_preserves_provider_classification(self):
        def fail(_p, _r):
            raise LlmClientError("HTTP 401", category="provider_response", status_code=401)
        with mock.patch("maw.postprocess_llm_diagnostics._atomic_write", side_effect=OSError("disk full")):
            with self.assertRaises(PostprocessStepError) as caught:
                run_llm_postprocess(self.request, complete=fail)
        self.assertEqual(caught.exception.status_code, 401)
        self.assertEqual(caught.exception.category, "provider_response")
        self.assertIn("记录保存失败", str(caught.exception))
