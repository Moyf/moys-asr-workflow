import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from maw import jev
from maw.editor_ai import TASK_RUNNERS


class JevTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "settings"
        self.enterContext(patch.dict(os.environ, {jev.MODEL: "jev-latest", jev.KEY: "fake-verified"}))
        self.post = self.enterContext(patch.object(jev.requests, "post"))
        self.response = self.post.return_value.__enter__.return_value
        self.response.status_code = 200

    def run_choice(self, choice, cancel=lambda: False, **overrides):
        self.response.json.return_value = {"answers": {"spacing": {"choice": choice}}}
        payload = {"expectedModel": "jev-latest", "left": "New", "right": "York", "project": "private", **overrides}
        return TASK_RUNNERS["jev-spacing"](self.path, payload, Mock(), cancel)

    def test_default_deepseek_and_legacy_typesafe_selection(self):
        with patch.dict(os.environ, {}, clear=True):
            config = jev.settings(self.path)
            self.assertEqual((config["provider"], config["model"], config["hasApiKey"]),
                             ("deepseek", "deepseek-flash", False))
            jev.save_env(self.path, {"DASHSCOPE_API_KEY": "fake-dashscope"})
            config = jev.settings(self.path)
            self.assertFalse(config["hasApiKey"])
            self.assertTrue(config["hasBailianKey"])
            jev.save_env(self.path, {jev.KEY: "fake-legacy"})
            self.assertEqual(jev.settings(self.path)["provider"], "typesafe")
            config = jev.save_settings(self.path, {"provider": "bailian"})
            self.run_choice("space", expectedProvider="bailian", expectedModel="decision-model",
                            expectedHost=config["bailianHost"])
            self.assertEqual(self.post.call_args.kwargs["headers"]["Authorization"], "Bearer fake-dashscope")
            self.assertEqual(config["model"], "decision-model")
            self.assertEqual(jev.settings(self.path)["provider"], "bailian")
            self.assertTrue(jev.settings(self.path)["hasTypeSafeKey"])

    def test_shared_llm_is_scoped_to_saved_target_and_uses_only_separator(self):
        with patch.dict(os.environ, {}, clear=True):
            jev.save_env(self.path, {"MAW_POSTPROCESS_DEEPSEEK_API_KEY": "fake-shared",
                                    "MAW_POSTPROCESS_LAST_PROVIDER": "custom"})
            initial = jev.settings(self.path)
            self.assertFalse(initial["autoSpacing"])
            options = dict(provider="deepseek", model="deepseek-v4-flash", reasoningMode="low",
                           autoSpacing=True, expectedBaseUrl=initial["baseUrl"])
            config = jev.save_settings(self.path, options)
            self.assertNotIn("fake-shared", str(config))
            self.assertTrue(config["autoSpacing"])
            self.assertEqual(jev.load_env(self.path)["MAW_POSTPROCESS_LAST_PROVIDER"], "custom")
            payload = dict(expectedModel=options["model"], expectedProvider="deepseek", automatic=True,
                           expectedBaseUrl=initial["baseUrl"], expectedReasoningMode="low",
                           left="New", right="York", project="private")
            for result, expected in [("space", {"separator": " "}), ("join", {"separator": ""}),
                                     ("unsure", {"useLocal": True}), ("rewritten text", {"useLocal": True})]:
                self.response.json.return_value = {"choices": [{"message": {"content": result}}]}
                self.assertEqual(jev.run_spacing(self.path, payload, Mock(), lambda: False), expected)
            args, opts = self.post.call_args
            self.assertEqual(args, ("https://api.deepseek.com/chat/completions",))
            self.assertEqual(opts["headers"]["Authorization"], "Bearer fake-shared")
            self.assertEqual(opts["json"]["reasoning_effort"], "low")
            self.assertFalse(opts["allow_redirects"])
            self.assertNotIn("private", str(opts["json"]))
            self.assertEqual(jev.json.loads(opts["json"]["messages"][1]["content"]), {"left": "New", "right": "York"})
            jev.save_env(self.path, {"MAW_POSTPROCESS_DEEPSEEK_BASE_URL": "https://changed.invalid"})
            self.assertFalse(jev.settings(self.path)["autoSpacing"])
            with self.assertRaises(ValueError):
                jev.run_spacing(self.path, payload, Mock(), lambda: False)
            with self.assertRaises(ValueError):
                jev.save_settings(self.path, options)
            self.assertEqual(self.post.call_count, 4)

    def test_custom_local_llm_does_not_require_a_key(self):
        with patch.dict(os.environ, {}, clear=True):
            url = "http://127.0.0.1:4444/v1"
            jev.save_env(self.path, {"MAW_POSTPROCESS_CUSTOM_BASE_URL": url})
            saved = jev.save_settings(self.path, dict(provider="custom", model="local/test", autoSpacing=True,
                                                      expectedBaseUrl=url, reasoningMode="auto"))
            self.assertTrue(saved["ready"])
            self.assertFalse(saved["hasApiKey"])
            self.assertTrue(saved["autoSpacing"])
            self.assertFalse(jev.save_settings(self.path, dict(provider="custom", model="local/test",
                                                               expectedBaseUrl=url))["autoSpacing"])

    def test_only_boundary_fragments_leave_the_app(self):
        self.assertEqual(self.run_choice("space"), {"separator": " "})
        args, opts = self.post.call_args
        self.assertEqual(args, ("https://api.typesafe.ai/v1/systemone",))
        self.assertFalse(opts["allow_redirects"])
        self.assertEqual(opts["json"]["state"], {"left": "New", "right": "York"})
        self.assertNotIn("private", str(opts["json"]))
        self.assertEqual(opts["json"]["questions"]["spacing"]["type"], "choice")
        self.assertEqual(self.run_choice("join", left="上", right="海"), {"separator": ""})
        self.assertEqual(self.run_choice("space", left="New "), {"separator": ""})

    def test_unexpected_answers_or_http_errors_never_write_text(self):
        for choice in ["unsure", None, "rewrite", {"space": 1}]:
            with self.assertRaises(ValueError):
                self.run_choice(choice)
        for status in [401, 403, 429, 500]:
            self.response.status_code = status
            with self.assertRaises(ValueError):
                self.run_choice("space")

    def test_stale_model_invalid_input_and_cancellation(self):
        for payload in [{"expectedModel": "jev-stale"}, {"left": "a" * 49}, {"right": ""}]:
            with self.assertRaises(ValueError):
                self.run_choice("space", **payload)
        self.assertEqual(self.run_choice("space", cancel=lambda: True), {})
        self.post.assert_not_called()
        self.assertEqual(self.run_choice("space", cancel=Mock(side_effect=[False, True])), {})

    def test_automatic_spacing_is_opt_in_and_scoped_to_the_destination(self):
        with patch.dict(os.environ, {"DASHSCOPE_API_KEY": "fake-test", "DASHSCOPE_REGION": "beijing",
                                    "DASHSCOPE_WORKSPACE_ID": ""}):
            self.assertFalse(jev.settings(self.path)["autoSpacing"])
            with self.assertRaises(ValueError):
                self.run_choice("space", automatic=True)
            host = "trial.cn-beijing.maas.aliyuncs.com"
            payload = {"provider": "bailian", "autoSpacing": True, "expectedHost": host}
            self.assertTrue(jev.save_settings(self.path, payload)["autoSpacing"])
            options = dict(automatic=True, expectedProvider="bailian", expectedModel="decision-model", expectedHost=host)
            with patch.dict(os.environ, {"DASHSCOPE_WORKSPACE_ID": "llm-different"}):
                self.assertFalse(jev.settings(self.path)["autoSpacing"])
                with self.assertRaises(ValueError):
                    jev.save_settings(self.path, payload)
                with self.assertRaises(ValueError):
                    self.run_choice("join", **options)
            self.post.assert_not_called()
            self.assertEqual(self.run_choice("space", **options), {"separator": " "})
            self.assertFalse(jev.save_settings(self.path, {"provider": "bailian", "autoSpacing": False})["autoSpacing"])
            with self.assertRaises(ValueError):
                self.run_choice("space", **options)

    def test_automatic_spacing_falls_back_only_for_provider_failure(self):
        config = jev.save_settings(self.path, {"provider": "typesafe", "model": "jev-latest", "autoSpacing": True})
        self.assertTrue(config["autoSpacing"])
        self.assertEqual(self.run_choice("unsure", automatic=True), {"useLocal": True})
        self.response.status_code = 429
        self.assertEqual(self.run_choice("space", automatic=True), {"useLocal": True})
        self.post.side_effect = jev.requests.Timeout()
        self.assertEqual(self.run_choice("join", automatic=True), {"useLocal": True})
        self.assertEqual(self.run_choice("join", automatic=True, cancel=lambda: True), {})
        with self.assertRaises(ValueError):
            self.run_choice("join", automatic=True, expectedModel="jev-next")
        with self.assertRaises(ValueError):
            self.run_choice("join")

    def test_invalid_settings_never_persist(self):
        for model, key in [("chat", ""), ("jev-latest", "invalid key"), ("jev-latest", "trailing\n")]:
            with self.assertRaises(ValueError):
                jev.save_settings(self.path, {"model": model, "apiKey": key})
        self.assertFalse(self.path.exists())

    def test_bailian_reuses_asr_settings_without_fallback_or_key_copy(self):
        with patch.dict(os.environ, {"DASHSCOPE_API_KEY": "", "DASHSCOPE_REGION": "", "DASHSCOPE_WORKSPACE_ID": ""}):
            jev.save_env(self.path, {"DASHSCOPE_API_KEY": "fake-dashscope"})
            for region, workspace, host in [
                ("beijing", "", "trial.cn-beijing.maas.aliyuncs.com"),
                ("beijing", "llm-test", "llm-test.cn-beijing.maas.aliyuncs.com"),
                ("singapore", "llm-test", "llm-test.ap-southeast-1.maas.aliyuncs.com"),
            ]:
                jev.save_env(self.path, {"DASHSCOPE_REGION": region, "DASHSCOPE_WORKSPACE_ID": workspace})
                config = jev.save_settings(self.path, {"provider": "bailian"})
                self.assertEqual(config["bailianHost"], host)
                self.assertTrue(config["hasApiKey"])
                self.assertNotIn("fake-", str(config))
                self.assertEqual(self.path.read_text(encoding="utf-8").count("fake-dashscope"), 1)
                overrides = dict(expectedModel="decision-model", expectedProvider="bailian", expectedHost=host)
                self.assertEqual(self.run_choice("space", **overrides), {"separator": " "})
                args, opts = self.post.call_args
                self.assertEqual(args, ("https://" + host + "/compatible-mode/v1/systemone",))
                self.assertEqual(opts["headers"]["Authorization"], "Bearer fake-dashscope")
                self.assertEqual(opts["json"]["model"], "decision-model")
                self.assertEqual(opts["json"]["state"], {"left": "New", "right": "York"})
                self.assertFalse(opts["allow_redirects"])
            self.post.reset_mock()
            self.response.status_code = 403
            with self.assertRaisesRegex(ValueError, "决策模型权限"):
                self.run_choice("space", **overrides)
            self.post.assert_called_once()

    def test_bailian_rejects_missing_key_invalid_host_and_stale_consent(self):
        jev.save_env(self.path, {jev.PROVIDER: "unsupported"})
        self.assertFalse(jev.settings(self.path)["hasApiKey"])
        with self.assertRaises(ValueError):
            self.run_choice("join")
        config = jev.save_settings(self.path, {"provider": "bailian"})
        for region, workspace, key in [
            ("singapore", "", "fake"), ("invalid", "llm-a", "fake"),
            ("beijing", "evil.test/#", "fake"), ("beijing", "llm-b", "fake"),
            ("beijing", "llm-a", ""), ("beijing", "llm-a", "invalid key"),
        ]:
            with patch.dict(os.environ, {"DASHSCOPE_REGION": region, "DASHSCOPE_WORKSPACE_ID": workspace,
                                         "DASHSCOPE_API_KEY": key}):
                with self.assertRaises(ValueError):
                    self.run_choice("join", expectedModel=config["model"], expectedProvider="bailian",
                                    expectedHost="llm-a.cn-beijing.maas.aliyuncs.com")
        with self.assertRaises(ValueError):
            self.run_choice("join")
        for bad in [{"provider":"unknown"}, {"provider":"bailian","apiKey":"fake-other"},
                    {"provider":"bailian","clearApiKey":True}]:
            with self.assertRaises(ValueError):
                jev.save_settings(self.path, bad)
        self.post.assert_not_called()
