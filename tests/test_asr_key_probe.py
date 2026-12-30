"""The explicit probe uses synthetic keys and mocked provider responses only."""

import io
import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch

import requests

from maw.gui_web import LauncherApi, LauncherPaths


class AsrKeyProbeTests(unittest.TestCase):
    @staticmethod
    def probe_failure(code, field="apiKey"):
        # Exact allowlist: never return provider data or exception diagnostics.
        return {"ok": False, "code": code, "errorCode": code, "field": field, "error": code,
                "messageId": f"key_{code}", "args": []}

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
            (401, {"code": "InvalidApiKey"}, "probe_auth"),
            (401, {"error": {"code": "invalid_api_key"}}, "probe_auth"),
            (401, {"code": "unknown"}, "probe_unauthenticated"),
            (403, {"code": "AccessDenied.Unpurchased"}, "probe_inactive"),
            (200, {"data": {"code": "Model.AccessDenied"}}, "probe_model_access"),
            (400, {"code": "unknown"}, "probe_unexpected"),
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
                self.assertEqual(self.api.test_and_save_asr_settings(self.payload), self.probe_failure(code))
                self.assertEqual(before, self.env.read_bytes())

    def test_rejects_bad_form_and_non_launcher_calls_before_network(self):
        for change, error in (
            ({"providerId": "local"}, "probe_unsupported"), ({"modelId": "other"}, "probe_model_unavailable"),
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
                             self.probe_failure("config_save_failed", ""))
        self.assertEqual(self.env.read_text(encoding="utf-8"), "DASHSCOPE_API_KEY=previous-key\n")

    def test_interrupted_write_keeps_complete_config_visible_to_concurrent_readers(self):
        self.response(200, {"data": self.policy})
        before = self.env.read_bytes()
        original_open = io.open
        observed = []

        def interrupt_write(*args, **kwargs):
            stream = original_open(*args, **kwargs)
            if "w" in stream.mode:
                write = stream.write

                def partial(text):
                    write(text[:4])
                    stream.flush()
                    observed.append(reader.submit(self.env.read_bytes).result(timeout=5))
                    raise OSError(28, "disk full")

                stream.write = partial
            return stream

        with ThreadPoolExecutor(max_workers=1) as reader, patch("io.open", interrupt_write):
            result = self.api.test_and_save_asr_settings(self.payload)
        self.assertEqual(result["errorCode"], "config_save_failed")
        self.assertEqual(observed, [before])
        self.assertEqual(self.env.read_bytes(), before)
        self.assertEqual(list(self.env.parent.iterdir()), [self.env])

    def test_failed_config_replace_keeps_original_and_cleans_staging_file(self):
        self.response(200, {"data": self.policy})
        before = self.env.read_bytes()
        with patch.object(os, "replace", side_effect=PermissionError("locked")):
            result = self.api.test_and_save_asr_settings(self.payload)
        self.assertFalse(result["ok"])
        self.assertEqual(self.env.read_bytes(), before)
        self.assertEqual(list(self.env.parent.iterdir()), [self.env])

    def test_catalogs_require_authenticated_usable_model_and_only_update_provider(self):
        for provider, model, name, env in (
            ("soniox", "stt-async-v6", "models", "SONIOX_API_KEY"),
            ("moss", "moss-transcribe-diarize-pro", "data", "MOSS_API_KEY"),
            ("openai", "whisper-1", "data", "MAW_OPENAI_ASR_API_KEY"),
        ):
            with self.subTest(provider=provider):
                payload = dict(self.payload, providerId=provider, modelId=model)
                self.response(200, {name: [{"id": model}]})
                self.assertTrue(self.api.test_and_save_asr_settings(payload)["ok"])
                self.assertIn(env + "=sk-test-not-real", self.env.read_text())
                self.assertIn("DASHSCOPE_API_KEY=previous-key", self.env.read_text())
                before = self.env.read_bytes()
                self.response(200, {name: [{"id": "other"}]})
                self.assertEqual(self.api.test_and_save_asr_settings(payload)["errorCode"], "probe_model_unavailable")
                self.assertEqual(self.env.read_bytes(), before)
                self.assertIs(self.get.call_args.kwargs["allow_redirects"], False)

    def test_recognizes_vendor_errors_never_echoes_raw_details(self):
        for provider, model, status, body, expected in (
            ("soniox", "stt-async-v6", 402, {"error_type": "organization_monthly_budget_exhausted"}, "probe_quota"),
            ("moss", "moss-transcribe-diarize-pro", 400, {"error": {"code":"insufficient_credits"}}, "probe_balance"),
            ("openai", "whisper-1", 429, {"error": {"code":"insufficient_quota"}}, "probe_quota"),
            ("openai", "whisper-1", 429, {"error": {"code":"rate_limit_exceeded"}}, "probe_throttled"),
            ("moss", "moss-transcribe-diarize-pro", 403, {"error":{"type":"permission_error"}}, "probe_denied"),
        ):
            with self.subTest(expected=expected):
                self.response(status, dict(body, message="sk-secret-bad"))
                self.get.return_value.headers = {}
                result = self.api.test_and_save_asr_settings(dict(self.payload, providerId=provider, modelId=model))
                self.assertEqual(result, self.probe_failure(expected))
                self.assertEqual(self.env.read_text(),"DASHSCOPE_API_KEY=previous-key\n")

    def test_openrouter_does_not_use_unauthenticated_catalog(self):
        self.response(200, {"data":{"label":"sample"}})
        payload = dict(self.payload, providerId="openai", modelId="custom-asr", openaiModel="my-asr",
                       openaiBaseUrl="https://openrouter.ai/api/v1")
        self.assertTrue(self.api.test_and_save_asr_settings(payload)["ok"])
        self.assertEqual(self.get.call_args.args, ("https://openrouter.ai/api/v1/key",))
        self.assertIn("MAW_OPENAI_ASR_MODEL=my-asr", self.env.read_text())

    def test_official_equivalent_urls_use_read_only_probe(self):
        with patch("maw.asr_key_probe.requests.post") as post:
            for url, body, suffix in (
                ("https://API.OPENAI.COM:443/v1", {"data": [{"id": "whisper-1"}]}, "/models"),
                ("https://OpenRouter.AI:443/api/v1", {"data": {"label": "sample"}}, "/key"),
            ):
                with self.subTest(url=url):
                    self.response(200, body)
                    payload = dict(self.payload, providerId="openai", modelId="whisper-1", openaiBaseUrl=url)
                    self.assertTrue(self.api.test_and_save_asr_settings(payload)["ok"])
                    self.assertEqual(self.get.call_args.args, (url + suffix,))
            post.assert_not_called()

    def test_non_official_paths_and_ports_require_consent(self):
        for url in ("https://api.openai.com:444/v1", "https://api.openai.com/other/v1",
                    "https://openrouter.ai/v1", "https://openrouter.ai:444/api/v1"):
            with self.subTest(url=url):
                payload = dict(self.payload, providerId="openai", modelId="whisper-1", openaiBaseUrl=url)
                self.assertEqual(self.api.test_and_save_asr_settings(payload)["errorCode"], "probe_consent")
        self.get.assert_not_called()

    def test_doubao_and_custom_gateway_use_only_generated_audio_after_confirmation(self):
        import base64
        from io import BytesIO
        import wave
        with patch("maw.asr_key_probe.requests.post") as post:
            for provider, model in (("doubao","volc.seedasr.auc"), ("openai","custom-asr")):
                with self.subTest(provider=provider):
                    payload = dict(self.payload, providerId=provider, modelId=model, openaiModel="custom-model",
                                   openaiBaseUrl="https://gateway.example/v1", mediaPath="/DO-NOT-USE/private.mp3")
                    post.reset_mock()
                    self.assertEqual(self.api.test_and_save_asr_settings(payload)["errorCode"], "probe_consent")
                    post.assert_not_called()
                    self.get.assert_not_called()
                    post.return_value = Mock(status_code=200, headers={"X-Api-Status-Code":"20000000"})
                    post.return_value.json.return_value = {"text":""}
                    self.assertTrue(self.api.test_and_save_asr_settings(dict(payload,allowSampleRequest=True))["ok"])
                    kw = post.call_args.kwargs
                    sample = base64.b64decode(kw["json"]["audio"]["data"]) if provider == "doubao" else kw["files"]["file"][1]
                    with wave.open(BytesIO(sample)) as wav:
                        self.assertEqual(wav.getnframes(),wav.getframerate())
                        self.assertFalse(any(wav.readframes(wav.getnframes())))
                    self.assertNotIn("private.mp3",str(kw))
                    self.assertIs(kw["allow_redirects"],False)
                    post.return_value.status_code = 403
                    post.return_value.headers = {"X-Api-Status-Code":"45000001","X-Api-Message":"requested resource not granted"}
                    self.assertEqual(self.api.test_and_save_asr_settings(dict(payload,allowSampleRequest=True))["errorCode"],"probe_model_access")

    def test_refuses_unsafe_custom_endpoints_before_credentials_leave_launcher(self):
        with patch("maw.asr_key_probe.requests.post") as post:
            for url in ("http://remote.example/v1","https://user@api.example/v1","https://api.example/v1?key=x",
                        "ftp://example.com","https://example.com:bad/v1","https://example.com\\@host/v1"):
                result = self.api.test_and_save_asr_settings(dict(self.payload, providerId="openai", modelId="whisper-1",
                                                                  openaiBaseUrl=url,allowSampleRequest=True))
                self.assertEqual(result["errorCode"], "probe_endpoint", url)
            post.assert_not_called()
            self.get.assert_not_called()

    def test_ui_language_write_and_verified_key_write_both_survive(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Event
        from maw import gui_config
        # Pause the language save AFTER reading the previous snapshot. Allow the
        # verified-key save to enter its write path before releasing that snapshot.
        first_read, second_save, second_finished = Event(), Event(), Event()
        read_env = gui_config._initial_env_text
        save_env = gui_config.save_env
        def read(path):
            old = read_env(path)
            if not first_read.is_set():
                first_read.set()
                self.assertTrue(second_save.wait(5))
                second_finished.wait(0.15)
            return old
        def save(path, updates):
            if "DASHSCOPE_API_KEY" in updates:
                second_save.set()
                try:
                    return save_env(path, updates)
                finally:
                    second_finished.set()
            return save_env(path, updates)
        self.response(200, {"data":self.policy})
        with patch.object(gui_config, "_initial_env_text", side_effect=read), patch("maw.gui_web.save_env", side_effect=save), ThreadPoolExecutor(2) as ex:
            lang = ex.submit(self.api.save_prefs, {"guiLang":"en"})
            self.assertTrue(first_read.wait(5))
            key = ex.submit(self.api.test_and_save_asr_settings, self.payload)
            self.assertTrue(lang.result(timeout=5)["ok"])
            self.assertTrue(key.result(timeout=5)["ok"])
        persisted = gui_config.load_env(self.env)
        self.assertEqual(persisted["DASHSCOPE_API_KEY"],self.payload["apiKey"])
        self.assertEqual(persisted["MAW_GUI_LANG"],"en")
