"""Synthetic user data only. No profile, API keys or network."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from maw.assistant_memory import relevant_hotwords, selected_references
from maw.editor_ai import read_settings, task_llm_settings, write_settings
from maw.editor_assistant import library_request, run_chat, run_memory_review
from maw.gui_web import LauncherApi
from maw.postprocess_llm import LlmClientError


class PersonalContextTests(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.memory = self.root / "xiaomo" / "Memory.md"
        self.enterContext(patch.dict(os.environ, {"MAW_APP_DATA_ROOT": str(self.root)}))

    def request(self, action, **payload):
        return library_request(self.root, action, payload)

    def test_no_implicit_creation_or_custom_paths_and_no_stale_overwrite(self):
        empty = self.request("get_memory")
        self.assertEqual(empty["text"], "")
        for invalid in [{"text": "hello"}, {"text": "hello", "revision": empty["revision"], "path": "bad"},
                        {"text": "https://example.invalid", "revision": empty["revision"]},
                        {"text": "a" * 2001, "revision": empty["revision"]}]:
            self.assertFalse(self.request("save_memory", **invalid)["ok"])
        self.assertFalse(self.memory.parent.exists())
        saved = self.request("save_memory", text="# 偏好\r\n- 保留口头禅", revision=empty["revision"])
        self.assertEqual(self.memory.read_bytes(), "# 偏好\n- 保留口头禅\n".encode())
        self.assertEqual(self.request("get_memory"), saved)
        self.assertEqual(selected_references({"memory": saved["revision"]}), {"memory": saved["text"]})
        self.memory.write_text("其他窗口", encoding="utf-8")
        self.assertEqual(self.request("save_memory", text="新内容", revision=saved["revision"])["code"], "stale")
        with self.assertRaisesRegex(ValueError, "重新确认"):
            selected_references({"memory": saved["revision"]})
        self.assertEqual(self.memory.read_text(encoding="utf-8"), "其他窗口")
        with self.assertRaises(ValueError):
            selected_references({"arbitrary": "text"})

    def test_hotwords_shared_with_trusted_launcher_without_exposing_personal_notes(self):
        api = object.__new__(LauncherApi)
        api._trusted_launcher_source = lambda: False
        self.assertFalse(api.get_hotwords({})["ok"])
        self.assertFalse(api.save_hotwords({})["ok"])
        api._trusted_launcher_source = lambda: True
        empty = api.get_hotwords({})
        self.assertFalse(api.get_hotwords({"kind": "memory"})["ok"])
        words = api.save_hotwords({"text": " MAW \r\n\n阿墨\nMAW\nMaw", "revision": empty["revision"]})
        self.assertEqual(words["text"], "MAW\n阿墨\nMaw")
        self.assertEqual(self.request("get_hotwords"), words)
        updated = self.request("save_hotwords", revision=words["revision"], text="剪辑")
        self.assertEqual(api.get_hotwords({}), updated)
        self.assertEqual(api.save_hotwords({"text": "", "revision": words["revision"]})["code"], "stale")
        self.assertEqual(selected_references({"hotwords": updated["revision"]}), {"hotwords": "剪辑"})
        self.assertFalse(self.memory.exists())

    def test_model_scope_and_unapproved_files(self):
        config = self.root / "settings.txt"
        def scope(model, port):
            settings = write_settings(config, {"providerId": "custom", "model": model,
                                               "baseUrl": f"http://127.0.0.1:{port}/v1"})
            return next(item["personalScope"] for item in settings["providers"] if item["id"] == "custom")
        self.assertEqual(len({scope("a", 9001), scope("a", 9002), scope("b", 9002)}), 3)
        note = self.request("save_memory", text="个人偏好", revision=self.request("get_memory")["revision"])
        self.assertIsNone(task_llm_settings(config, {}).personal_context)
        payload = {"personalRevisions": {"memory": note["revision"]}, "expectedModel": "b"}
        settings = task_llm_settings(config, payload)
        self.assertNotIn("个人偏好", repr(settings))
        self.assertEqual(settings.personal_context, {"memory": "个人偏好"})
        with self.assertRaisesRegex(ValueError, "AI 配置已更新"):
            task_llm_settings(config, {**payload, "expectedModel": "a"})

    def test_invalid_file_or_link_is_not_read_or_replaced(self):
        self.memory.parent.mkdir()
        self.memory.write_bytes(b"\xff")
        self.assertFalse(self.request("get_memory")["ok"])
        self.assertFalse(self.request("save_memory", text="", revision="")["ok"])
        self.assertEqual(self.memory.read_bytes(), b"\xff")
        (self.root / "other").hardlink_to(self.memory)
        self.memory.write_text("private", encoding="utf-8")
        self.assertFalse(self.request("get_memory")["ok"])

    def test_large_library_is_filtered_per_batch_without_aliases_or_metadata(self):
        initial = self.request("get_hotwords")
        words = "[游戏] 芙宁娜 | 福宁娜 | 其他别名\nMAW\nAI\n" + "\n".join(f"Brand{i}" for i in range(1900))
        saved = self.request("save_hotwords", text=words, revision=initial["revision"])
        self.assertTrue(saved["ok"])
        self.assertEqual(self.request("get_hotwords"), saved)
        path = self.root / "config"
        base = {"personalRevisions": {"hotwords": saved["revision"]}}
        match = task_llm_settings(path, {**base, "cues": [{"text": "给福宁娜配队，用 maw。"}]})
        self.assertEqual(set(match.personal_context["hotwords"].splitlines()), {"芙宁娜", "MAW"})
        self.assertIsNone(task_llm_settings(path, {**base, "cues": [{"text": "mail, maws"}]}).personal_context)
        self.assertIsNone(task_llm_settings(path, {**base, "question": "怎么导出", "history": [
            {"role": "user", "text": "MAW"}]}, "chat").personal_context)
        terms = relevant_hotwords(words, " ".join(f"Brand{i}" for i in range(25)))
        self.assertEqual(len(terms.splitlines()), 12)
        self.assertLessEqual(len(terms), 480)
        self.assertFalse(self.request("save_hotwords", text="y" * 20001, revision=saved["revision"])["ok"])

    def test_optional_phonetics_only_returns_whole_matching_syllables(self):
        library = "达芬奇\n其他\n已经命中"
        text = "达分奇已经命中"
        with patch.dict("sys.modules", {"pypinyin": None}):
            self.assertEqual(relevant_hotwords(library, text), "已经命中")
        readings = {"达芬奇": ["da", "fen", "qi"], "其他": ["qi", "ta"],
                    text: ["da", "fen", "qi", "yi", "jing", "ming", "zhong"]}
        with patch.dict("sys.modules", {"pypinyin": SimpleNamespace(lazy_pinyin=readings.__getitem__)}):
            self.assertEqual(relevant_hotwords(library, text), "已经命中\n达芬奇")

    def test_task_profile_does_not_change_other_tasks_or_credentials(self):
        path = self.root / "config"
        write_settings(path, {"providerId": "custom", "baseUrl": "http://127.0.0.1:8100/v1", "model": "original"})
        default = write_settings(path, {"providerId": "deepseek", "model": "normal"})
        profile = {"providerId": "custom", "model": "fast", "reasoningMode": "low"}
        result = write_settings(path, {"purpose": "chat", "profile": profile})
        self.assertEqual(result["providers"], default["providers"])
        self.assertEqual(result["providerId"], "deepseek")
        self.assertEqual(task_llm_settings(path, {}).model, "normal")
        self.assertEqual(task_llm_settings(path, {}, "memory").model, "normal")
        self.assertEqual(task_llm_settings(path, {}, "chat").model, "fast")
        self.assertEqual(task_llm_settings(path, {}, "chat").reasoning_mode, "low")
        for args in [{"providerId": "deepseek"}, {"expectedReasoningMode": "high"}, {"expectedModel": "other"}]:
            with self.assertRaisesRegex(ValueError, "配置已更新"):
                task_llm_settings(path, args, "chat")
        with self.assertRaises(ValueError):
            write_settings(path, {"purpose": "edit", "profile": {**profile, "baseUrl": "other"}})
        with self.assertRaises(ValueError):
            write_settings(path, {"purpose": "edit", "profile": {**profile, "model": "m\nINJECT=1"}})
        self.assertEqual(result, read_settings(path))
        self.assertEqual(write_settings(path, {"purpose": "chat", "profile": None}), default)

    def test_memory_review_is_suggestion_only_and_rejects_unknown_ids(self):
        path = self.root / "config"
        write_settings(path, {"providerId": "custom", "baseUrl": "http://127.0.0.1:8100/v1", "model": "test"})
        edit = {"before": "福宁娜", "after": "芙宁娜", "count": 2}
        data = {"edits": [edit], "projectContext": {"topic": "private"}, "personalRevisions": {"memory": "do not use"}}
        with patch("maw.postprocess_llm.complete_subtitle_groups") as send:
            def review():
                return run_memory_review(path, data, lambda *_: None, lambda: False)
            send.return_value = {"groups": [{"source_ids": ["0"], "text": "hotword"}]}
            self.assertEqual(review()["suggestions"], [{"kind": "hotword"}])
            settings, prompt, cues = send.call_args.args
            self.assertIsNone(settings.personal_context)
            self.assertEqual(json.loads(cues[0]["text"]), edit)
            self.assertNotIn("private", prompt)
            self.assertFalse(self.memory.parent.exists())
            send.return_value = {"groups": [{"source_ids": ["0"], "text": "memory|统一用芙宁娜"}]}
            self.assertEqual(review()["suggestions"], [{"kind": "memory", "note": "统一用芙宁娜"}])
            data["edits"] = [{**edit, "count": 1}]
            self.assertEqual(review()["suggestions"], [{"kind": "ignore"}])
            for ids in (["0", "1"], ["1"], [{}]):
                send.return_value = {"groups": [{"source_ids": ids, "text": "memory|假设"}]}
                with self.assertRaises(LlmClientError):
                    review()
            send.reset_mock()
            data["edits"] = [{**edit, "after": "password=test"}]
            with self.assertRaises(ValueError):
                review()
            send.assert_not_called()

    def test_chat_actions_are_literal_and_must_be_in_this_turn(self):
        path = self.root / "config"
        write_settings(path, {"providerId": "custom", "baseUrl": "http://127.0.0.1:8100/v1", "model": "test"})
        def ask(*fields):
            groups = [{"source_ids": [k], "text": v} for k, v in [("answer", "预览"), *fields]]
            with patch("maw.postprocess_llm.complete_subtitle_groups", return_value={"groups": groups}):
                return run_chat(path, {"question": "把小莫改为小墨"}, lambda *_: None, lambda: False).get("action")
        find = ("find", "小莫")
        self.assertEqual(ask(find), {"type": "find", "find": "小莫"})
        self.assertEqual(ask(find, ("replace_selection", "小墨")),
                         {"type": "replace", "scope": "selection", "find": "小莫", "replacement": "小墨"})
        for key, value in (("run", "小墨"), ("replace_all", "未出现"), ("replace_all", ""), ("find", "小墨")):
            self.assertIsNone(ask(find, (key, value)))
