import copy
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from maw.gui_web import LauncherApi, LauncherPaths
from maw.postprocess_io import read_project
from maw.postprocess_llm import LlmClientError
from maw.project_tracks import get_main_track


class ComboLauncherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.data = self.root / "user-data"
        self.paths = LauncherPaths(root=self.root, env_path=self.root / "unused-config", launcher_html=self.root / "index.html")
        root_patch = patch("maw.gui_web.default_app_data_root", return_value=self.data)
        runtime_patch = patch("maw.gui_web._sync_local_runtime_root")
        values_patch = patch("maw.gui_web._postprocess_values", return_value={"apiKey": "", "baseUrl": "http://127.0.0.1:1234/v1", "model": "fake", "reasoningMode": "", "displayName": ""})
        for item in (root_patch, runtime_patch, values_patch):
            item.start()
            self.addCleanup(item.stop)
        self.api = self.make_api()
        self.parameters = {"proofread": True, "resegment": False, "bold": True, "maxChars": 0, "customPrompt": "专有名词保留", "generateComparison": False}

    def make_api(self):
        api = LauncherApi(paths=self.paths, window_getter=lambda: None)
        api.pump.start = lambda: None
        api._emit = lambda event: None
        return api

    def payload(self, source):
        return {"operation": "combo", "operationId": "task-1", "providerId": "custom", "baseUrl": "http://127.0.0.1:1234/v1", "model": "fake",
                "srtPath": str(source), "outputMode": "both", "comboOptions": {"proofread": True, "resegment": True, "bold": True},
                "maxChars": "20", "customPrompt": "", "generateComparison": False}

    def source(self):
        path = self.root / "source.srt"
        path.write_text("1\n00:00:00,000 --> 00:00:01,000\n字幕\n", encoding="utf-8")
        return path

    @staticmethod
    def transport(settings, prompt, payload, **kwargs):
        data = payload[0]
        if kwargs.get("on_delta"):
            kwargs["on_delta"]("content", "partial")
        rows = copy.deepcopy(data["atoms"])
        result = {"atoms": rows, "end_ids": data["original_end_ids"], "bold": [{"id": rows[0]["id"], "start": 0, "end": 1, "text": rows[0]["text"][0]}]}
        return {"choices": [{"message": {"content": json.dumps(result, ensure_ascii=False)}}]}

    def test_bridge_combined_one_request_and_validation(self):
        source = self.source()
        payload = self.payload(source)
        payload["generateComparison"] = True
        events = []
        self.api._emit = events.append
        with patch("maw.postprocess_combo._request_completion", side_effect=self.transport) as call:
            result = self.api.run_llm_postprocess(payload)
        self.assertTrue(result["ok"], result)
        self.assertEqual(call.call_count, 1)
        self.assertEqual(call.call_args.args[0].model, "fake")
        self.assertTrue(any(e.get("key") == "toolbox_status_llm_batch" and e.get("current") == 1 and e.get("operationId") == "task-1" for e in events))
        self.assertTrue(any(e.get("type") == "postprocess_stream" and e.get("batch") == 1 and e.get("operationId") == "task-1" for e in events))
        self.assertEqual(result["stats"]["requests"], 1)
        self.assertNotIn("combo", Path(result["projectPath"]).name.lower())
        self.assertNotIn("combo", Path(result["comparisonPath"]).name.lower())
        self.assertIn('"styleChanged": true', Path(result["comparisonPath"]).read_text(encoding="utf-8"))
        self.assertTrue(get_main_track(read_project(Path(result["projectPath"])))["segments"][0]["inline_bold"])
        options = payload["comboOptions"]
        for bad in ({"proofread": False, "resegment": False, "bold": False}, {"proofread": 1, "resegment": False, "bold": True}, {"proofread": True, "resegment": False, "bold": True, "path": "x"}):
            with self.subTest(bad=bad):
                self.assertFalse(self.api.run_llm_postprocess({**payload, "comboOptions": bad})["ok"])
        self.assertFalse(self.api.run_llm_postprocess({**payload, "comboOptions": options, "maxChars": True})["ok"])
        self.assertFalse(self.api.run_llm_postprocess({**payload, "customPrompt": ["bad"]})["ok"])
        self.assertFalse(self.api.run_llm_postprocess({**payload, "customPrompt": "读取 C:\\private\\file"})["ok"])
        self.assertEqual(self.api.run_llm_postprocess({**payload, "providerId": "deepseek", "baseUrl": "https://example.invalid/v1"})["code"], "api_key_missing")

    def test_provider_failure_preserves_diagnostics(self):
        source = self.source()
        error = LlmClientError("provider unavailable", category="provider_response", status_code=503, diagnostic="provider diagnostic")
        with patch("maw.postprocess_combo._request_completion", side_effect=error):
            result = self.api.run_llm_postprocess(self.payload(source))
        self.assertFalse(result["ok"])
        self.assertEqual(result.get("code"), "postprocess_provider_response")
        self.assertEqual(result.get("httpStatus"), 503)
        self.assertFalse(list(self.root.glob("source*.mosp")))

    def test_sensitive_requirements_blocked_at_bridge_and_preset(self):
        source = self.source()
        for prompt in ("请参考C:\\工作\\示例词库.txt", "附件为/Users/test/data.txt", "请参考sk-" + "x" * 24,
                       '{"api_key":"fixture"}', "'apiKey': 'fixture'", "“token”：“fixture”",
                       "请参考/工作/术语表.txt", "请参考./资料/热词.txt", "请参考..\\资料\\客户名单.txt",
                       "请参考.\\资料\\热词.txt", "参考资料\\热词.txt"):
            with self.subTest(prompt=prompt), patch("maw.postprocess_combo._request_completion") as call:
                result = self.api.run_llm_postprocess({**self.payload(source), "customPrompt": prompt})
                self.assertFalse(result["ok"])
                self.assertNotIn(prompt, str(result))
                call.assert_not_called()
                saved = self.api.save_combo_preset({"name": "unsafe", "parameters": {**self.parameters, "customPrompt": prompt}})
                self.assertFalse(saved["ok"])
                self.assertNotIn(prompt, str(saved))

    def test_noncanonical_preset_filename_cannot_target_another_preset(self):
        self.assertTrue(self.api.save_combo_preset({"name": "A", "parameters": self.parameters})["ok"])
        directory = self.data / "ai-workflows"
        canonical, malformed = directory / "A.json", directory / " A.json"
        malformed.write_bytes(canonical.read_bytes())
        before = canonical.read_bytes(), malformed.read_bytes()
        listed = {item["name"]: item["valid"] for item in self.api.list_combo_presets({})["presets"]}
        self.assertTrue(listed["A"])
        self.assertFalse(listed[" A"])
        with patch("maw.combo_presets.send2trash") as trash:
            self.assertFalse(self.api.get_combo_preset({"name": " A"})["ok"])
            self.assertFalse(self.api.rename_combo_preset({"oldName": " A", "newName": "B"})["ok"])
            self.assertFalse(self.api.delete_combo_preset({"name": " A", "confirmed": True})["ok"])
            self.assertFalse(self.api.save_combo_preset({"name": " A", "parameters": self.parameters, "overwrite": True})["ok"])
            trash.assert_not_called()
        self.assertEqual((canonical.read_bytes(), malformed.read_bytes()), before)
        self.assertFalse((directory / "B.json").exists())

    def test_unicode_prompt_limit_uses_codepoints(self):
        prompt = "文" * 1999 + "🪄"
        result = self.api.save_combo_preset({"name": "Unicode", "parameters": {**self.parameters, "customPrompt": prompt}})
        self.assertTrue(result["ok"], result)
        self.assertEqual(self.make_api().get_combo_preset({"name": "Unicode"})["parameters"]["customPrompt"], prompt)
        self.assertFalse(self.api.save_combo_preset({"name": "long", "parameters": {**self.parameters, "customPrompt": prompt + "文"}})["ok"])

    def test_disabled_resegment_ignores_invalid_maximum(self):
        source = self.source()
        payload = {**self.payload(source), "comboOptions": {"proofread": True, "resegment": False, "bold": True}}
        for value in ("bad", "999999", True):
            with self.subTest(value=value), patch("maw.postprocess_combo._request_completion", side_effect=self.transport):
                result = self.api.run_llm_postprocess({**payload, "maxChars": value})
                self.assertTrue(result["ok"], result)

    def test_cancel_closes_response_and_preserves_source(self):
        source = self.source()
        before = source.read_bytes()
        admitted, closed = threading.Event(), threading.Event()
        class Response:
            def close(self):
                closed.set()
        def blocked(settings, prompt, payload, **kwargs):
            kwargs["on_response"](Response())
            admitted.set()
            if not closed.wait(3):
                raise RuntimeError("response did not close")
            raise LlmClientError("cancelled", category="cancelled")
        result = []
        with patch("maw.postprocess_combo._request_completion", side_effect=blocked):
            thread = threading.Thread(target=lambda: result.append(self.api.run_llm_postprocess(self.payload(source))))
            thread.start()
            self.assertTrue(admitted.wait(3))
            cancelled = self.api.cancel_postprocess({"operationId": "task-1"})
            thread.join(4)
        self.assertFalse(thread.is_alive())
        self.assertTrue(cancelled["cancelled"])
        self.assertTrue(closed.is_set())
        self.assertEqual(result[0]["code"], "postprocess_cancelled")
        self.assertEqual(source.read_bytes(), before)
        self.assertFalse(list(self.root.glob("source*.mosp")))

    def test_preset_create_restart_update_save_as_rename_delete(self):
        def save(name, **extra):
            return self.api.save_combo_preset({"name": name, "parameters": self.parameters, **extra})
        self.assertTrue(save("工作流")["ok"])
        self.assertEqual(save("工作流")["code"], "combo_preset_exists")
        self.assertFalse(save("工作流", overwrite="true")["ok"])
        self.parameters["maxChars"] = 30
        self.assertTrue(save("工作流", overwrite=True)["ok"])
        self.assertTrue(save("副本")["ok"])
        restarted = self.make_api()
        self.assertEqual(restarted.get_combo_preset({"name": "工作流"})["parameters"]["maxChars"], 30)
        self.assertEqual(len(restarted.list_combo_presets({})["presets"]), 2)
        self.assertFalse(restarted.delete_combo_preset({"name": "副本"})["ok"])
        trash = self.root / "trash"
        trash.mkdir()
        def move_to_trash(path):
            Path(path).rename(trash / (Path(path).stem + "-" + str(len(list(trash.iterdir()))) + ".json"))
        with patch("maw.combo_presets.send2trash", side_effect=move_to_trash):
            self.assertTrue(restarted.rename_combo_preset({"oldName": "副本", "newName": "改名"})["ok"])
            self.assertTrue(restarted.delete_combo_preset({"name": "改名", "confirmed": True})["ok"])
        self.assertEqual([p["name"] for p in restarted.list_combo_presets({})["presets"]], ["工作流"])

    def test_preset_safety_and_corrupt_file_preservation(self):
        for name in ("../escape", "__proto__", "<script>"):
            self.assertFalse(self.api.save_combo_preset({"name": name, "parameters": self.parameters})["ok"])
        for change in ({"apiKey": "secret"}, {"proofread": 1}, {"customPrompt": "C:\\private\\file"}, {"customPrompt": "/etc/passwd"}, {"customPrompt": "~/private/file"}, {"customPrompt": "api_key=secret"}, {"customPrompt": "token=secret"}, {"proofread": False, "bold": False}):
            self.assertFalse(self.api.save_combo_preset({"name": "bad", "parameters": {**self.parameters, **change}})["ok"])
        directory = self.data / "ai-workflows"
        directory.mkdir(parents=True)
        damaged = directory / "broken.json"
        damaged.write_text("{bad", encoding="utf-8")
        self.assertFalse(self.api.list_combo_presets({})["presets"][0]["valid"])
        self.assertFalse(self.api.save_combo_preset({"name": "broken", "parameters": self.parameters, "overwrite": True})["ok"])
        self.assertFalse(self.api.delete_combo_preset({"name": "broken", "confirmed": True})["ok"])
        self.assertEqual(damaged.read_text(encoding="utf-8"), "{bad")
        nested = directory / "nested.json"
        nested.write_text("[" * 3000 + "0" + "]" * 3000, encoding="utf-8")
        listed = self.api.list_combo_presets({})
        self.assertTrue(listed["ok"])
        self.assertEqual({item["name"]: item["valid"] for item in listed["presets"]}, {"broken": False, "nested": False})


if __name__ == "__main__":
    unittest.main()
