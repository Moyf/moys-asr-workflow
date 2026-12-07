"""The explicit probe checks only a model-scoped upload policy, never inference."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import requests

from maw.gui_web import LauncherApi, LauncherPaths


class AsrKeyProbeTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.env = root / ".env"
        self.env.write_text("DASHSCOPE_API_KEY=previous-key\n", encoding="utf-8")
        self.api = LauncherApi(paths=LauncherPaths(root=root, env_path=self.env, launcher_html=root / "launcher.html"))
        self.api._trusted_launcher_source = lambda: True
        self.get = self.enterContext(patch("maw.asr_key_probe.requests.get"))
        self.payload = dict(providerId="qwen", modelId="fun-asr", apiKey="sk-test-not-real", region="singapore", workspaceId="ws-test")
        self.policy = dict(policy="tmp-policy", signature="tmp-signature", oss_access_key_id="temporary-access",
                           upload_host="https://unused.invalid", upload_dir="unused-dir")

    def response(self, status, body):
        self.get.return_value = Mock(status_code=status)
        self.get.return_value.json.return_value = body

    def test_policy_only_and_save_entered_credentials(self):
        for model, region, ws, host in (
            ("fun-asr", "singapore", "ws-test", "ws-test.ap-southeast-1.maas.aliyuncs.com"),
            ("qwen-audio-3.1-asr-flash-filetrans", "beijing", "", "dashscope.aliyuncs.com"),
        ):
            with self.subTest(model=model):
                self.get.reset_mock()
                self.response(200, {"data": self.policy})
                self.api.save_prefs({"guiLang": "en"})
                result = self.api.test_and_save_asr_settings(dict(self.payload, modelId=model, region=region, workspaceId=ws, guiLang="zh"))
                self.get.assert_called_once_with("https://" + host + "/api/v1/uploads", params={"action": "getPolicy", "model": model},
                                                 headers={"Authorization": "Bearer sk-test-not-real"}, timeout=(4, 8), allow_redirects=False)
                self.assertEqual(result, {"ok": True, "maskedApiKey": "sk-…real"})
                self.assertIn("DASHSCOPE_API_KEY=sk-test-not-real\n", self.env.read_text(encoding="utf-8"))
                self.assertIn("MAW_GUI_LANG=en\n", self.env.read_text(encoding="utf-8"))

    def test_provider_diagnostics_never_overwrite_settings_or_echo_secrets(self):
        cases = [
            (403, {"code": "InvalidApiKey"}, "probe_auth"),
            (401, {"code": "Workspace.AccessDenied"}, "probe_workspace"),
            (403, {"code": "access_denied", "message": "Access denied by API-Key restrictions."}, "probe_model_access"),
            (403, {"code": "Model.AccessDenied"}, "probe_model_access"),
            (404, {"error": {"code": "model_not_found"}}, "probe_model_unavailable"),
            (400, {"code": "Arrearage"}, "probe_balance"),
            (403, {"code": "AllocationQuota.FreeTierOnly"}, "probe_free_quota"),
            (429, {"code": "Throttling.RateQuota"}, "probe_throttled"),
            (429, {"code": "Throttling.AllocationQuota"}, "probe_quota"),
            (403, {"code": "other"}, "probe_denied"),
            (500, {}, "probe_service"),
            (302, {"data": self.policy}, "probe_unexpected"),
            (200, {"output": {"code": "Arrearage"}}, "probe_balance"),
            (200, {"data": {"policy": "orphaned"}}, "probe_unexpected"),
            (200, ["invalid"], "probe_unexpected"),
        ]
        before = self.env.read_bytes()
        for status, body, code in cases:
            with self.subTest(status=status, code=code):
                if isinstance(body, dict):
                    body["request_id"] = "sk-test-not-real"
                    body["internal_debug"] = self.policy
                self.response(status, body)
                self.assertEqual(self.api.test_and_save_asr_settings(self.payload), {"ok": False, "errorCode": code, "field": "apiKey"})
                self.assertEqual(before, self.env.read_bytes())

    def test_rejects_bad_form_and_non_launcher_calls_before_network(self):
        for change, error in (
            ({"providerId": "openai"}, "probe_unsupported"), ({"modelId": "other"}, "probe_model_unavailable"),
            ({"apiKey": ""}, "api_key_missing"), ({"apiKey": "key\nnext"}, "api_key_invalid_format"),
            ({"workspaceId": ""}, "probe_workspace"), ({"workspaceId": "evil.invalid/path"}, "probe_workspace"),
            ({"workspaceId": "host@evil.invalid"}, "probe_workspace"), ({"region": "other"}, "probe_workspace"),
        ):
            with self.subTest(change=change):
                result = self.api.test_and_save_asr_settings(dict(self.payload, **change))
                self.assertEqual(result["errorCode"], error)
        self.api._trusted_launcher_source = lambda: False
        self.assertFalse(self.api.test_and_save_asr_settings(self.payload)["ok"])
        self.get.assert_not_called()
        self.assertEqual(self.env.read_text(encoding="utf-8"), "DASHSCOPE_API_KEY=previous-key\n")

    def test_network_timeout_and_disk_failure_are_not_reported_as_success(self):
        for error, code in [(requests.Timeout, "probe_timeout"), (requests.ConnectionError, "probe_network")]:
            self.get.side_effect = error("sk-test-not-real")
            self.assertEqual(self.api.test_and_save_asr_settings(self.payload)["errorCode"], code)
        self.get.side_effect = None
        self.response(200, {"data": self.policy})
        with patch("maw.gui_web.save_env", side_effect=OSError("secret diagnostic")):
            self.assertEqual(self.api.test_and_save_asr_settings(self.payload),
                             {"ok": False, "errorCode": "config_save_failed", "field": ""})
        self.assertEqual(self.env.read_text(encoding="utf-8"), "DASHSCOPE_API_KEY=previous-key\n")
