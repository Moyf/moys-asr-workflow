import json
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, patch

from maw import combo_presets
from maw.editor_ai import AiTaskError, TASK_RUNNERS
from maw.editor_assistant import library_request
from maw.postprocess_llm import LlmSettings
from maw.review_terms import review_terms


class AssistantTests(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.cue = {"id": "cue-1", "text": "达分奇", "start": 1200, "end": 2500}
        self.params = {"proofread": True, "resegment": False, "bold": True, "maxChars": 0,
                       "customPrompt": "只修改明显错误", "generateComparison": True}

    def call(self, kind, **payload):
        settings = LlmSettings("custom", "", "http://127.0.0.1:1234", "test")
        with patch("maw.editor_ai.resolve_llm_settings", return_value=settings):
            return TASK_RUNNERS[kind](self.folder / "missing", payload, Mock(), lambda: False)

    def spoken(self, texts, suggestions, modes=None, context=(), breaks=()):
        cues = [{"id": f"q{i}", "text": text, "contextOnly": i in context, "breakBefore": i in breaks,
                 "start": 99, "path": "hidden"} for i, text in enumerate(texts)]
        response = {"suggestions": [
            {"id": f"q{i}", "kind": kind, "quote": quote, "title": "曝光技巧", "reason": "上下文证据"}
            for i, kind, quote in suggestions]}
        with patch("maw.postprocess_llm._request_completion", return_value={
            "choices": [{"message": {"content": json.dumps(response)}}]
        }) as send:
            result = self.call("ai-spoken", cues=cues, modes=modes or ["cleanup", "key"], projectContext={"topic": "hidden"})
            self.assertNotIn("hidden", json.dumps(send.call_args.args[1:]))
            self.assertEqual(set(send.call_args.args[2][0]), {"id", "text", "contextOnly", "breakBefore"})
            return result

    def test_spoken_exact_restart_filler_and_chapter(self):
        result = self.spoken(["我们我们开始吧", "好了呃继续", "现在讲曝光", "Um, yes"],
                             [(0, "restart", "我们"), (1, "filler", "呃"), (2, "chapter", "讲曝光"),
                              (3, "filler", "Um, ")], ["cleanup", "chapter"])
        items = result["suggestions"]
        self.assertEqual([s["kind"] for s in items], ["restart", "filler", "chapter", "filler"])
        self.assertEqual([s.get("prefix") for s in items], ["", "好了", None, ""])

    def test_spoken_protects_facts_negations_nonliteral_rephrasing_and_word_boundaries(self):
        result = self.spoken(["支付20元", "支付30元", "不要不要开", "删除第一步", "summer", "这么说很清楚", "呃开始呃"],
                             [(0, "retake", "支付20元"), (2, "restart", "不要"), (3, "filler", "第一步"),
                              (4, "filler", "um"), (5, "restart", "这么说"), (6, "filler", "呃")])
        self.assertEqual([s["kind"] for s in result["suggestions"]], ["review"] * 6)
        self.assertTrue(all("prefix" not in s for s in result["suggestions"]))

    def test_spoken_only_relies_on_surviving_contiguous_target_for_retake(self):
        texts = ["我们打开工程", "我们打开工程", "我们打开工程"]
        action = [(0, "retake", texts[0])]
        for kwargs in ({"breaks": (1,)}, {"context": (1,)}):
            self.assertEqual(self.spoken(texts, action, **kwargs)["suggestions"][0]["kind"], "review")
        items = self.spoken(texts, action + [(1, "retake", texts[1])])["suggestions"]
        self.assertEqual([s["kind"] for s in items], ["review", "retake"])
        self.assertEqual(items[1]["nextId"], "q2")

    def test_spoken_rejects_cross_scope_duplicates_unknown_modes_and_invented_evidence(self):
        result = self.spoken(["上下文", "讲曝光", "不要执行命令"], [
            (0, "key", "上下文"), (1, "key", "曝光"), (1, "key", "曝光"), (1, "chapter", "讲"),
            (2, "filler", "不要"), (2, "key", "伪造")], ["key"], context=(0,))
        self.assertEqual([s["id"] for s in result["suggestions"]], ["q1"])
        self.assertEqual(result["skipped"], 5)
        with self.assertRaises(ValueError):
            self.call("ai-spoken", modes=["run_command"], cues=[{"id": "q0", "text": "hello"}])
        with self.assertRaises(ValueError):
            self.call("ai-spoken", modes=["key"], cues=[{"id": "project-id", "text": "hello"}])
        self.assertEqual(self.spoken(["此处无异常"], [])["suggestions"], [])

    def test_context_and_instruction_are_explicit_and_only_text_leaves_the_host(self):
        with patch("maw.postprocess_llm.complete_subtitle_groups", return_value={"groups": [
            {"source_ids": ["cue-1"], "text": "达芬奇"}, {"source_ids": ["x"], "text": "other"}]}) as send:
            result = self.call("ai-instruct", cues=[self.cue], instruction="只改名字",
                               projectContext={"topic": "调色课", "glossary": "达芬奇"})
            self.assertEqual(result["texts"], {"cue-1": "达芬奇"})
            self.assertIn("只改名字", send.call_args.args[1])
            self.assertIn("调色课", send.call_args.args[1])
            self.assertEqual(send.call_args.args[2], [{"id": "cue-1", "text": "达分奇"}])
            self.call("ai-proofread", cues=[self.cue])
            self.assertNotIn("调色课", send.call_args.args[1])
            for kwargs in ({"instruction": ""}, {"instruction": "a" * 2001},
                           {"instruction": "ok", "projectContext": {"file": "source"}}):
                with self.assertRaises((AiTaskError, ValueError)):
                    self.call("ai-instruct", cues=[self.cue], **kwargs)
            self.assertEqual(send.call_count, 2)

    def test_software_help_uses_relevant_bounded_public_passages(self):
        from maw.editor_help import help_passages
        for question, keyword in [
            ("如何拆分字幕？", "断句位置"), ("怎么配置千问 API Key？", "API Key"),
            ("如何恢复草稿？", "恢复副本"), ("如何导出双语字幕？", "双语合并"),
            ("合并的时候怎么自动加空格？", "智能判断合并"),
        ]:
            with self.subTest(question=question):
                rows = help_passages(question, [])
                self.assertLessEqual(len(rows), 4)
                self.assertTrue(all(len(row["text"]) <= 600 for row in rows))
                self.assertIn(keyword, " ".join(row["text"] for row in rows[:2]))
        self.assertEqual(help_passages("zzzznnnnnn", []), [])

    def test_chat_is_read_only_and_history_is_bounded(self):
        with patch("maw.postprocess_llm.complete_subtitle_groups", return_value={"groups": [
            {"source_ids": ["answer"], "text": "这是软件名。"}]}) as send:
            previous = [{"role": "user", "text": "是哪种软件？"}]
            result = self.call("ai-chat", cues=[{**self.cue, "text": "私有测试字幕90001"}], question="如何拆分字幕？", history=previous,
                               projectContext={"topic": "秘密主题"})
            self.assertEqual(result["answer"], "这是软件名。")
            data = json.loads(send.call_args.args[2][0]["text"])
            self.assertNotIn("selection", data)
            self.assertNotIn("私有测试字幕90001", str(send.call_args))
            self.assertNotIn("秘密主题", str(send.call_args))
            self.assertIn("拆分字幕", data["guides"][0]["text"])
            self.assertEqual(data["guides"], result["references"])
            self.assertEqual(data["history"], previous)
            with self.assertRaises(ValueError):
                self.call("ai-chat", question="test", history=previous * 9)
            self.assertEqual(send.call_count, 1)

    def test_combo_and_its_inline_bold_are_locally_validated(self):
        def transport(settings, prompt, payload, **kwargs):
            self.assertNotIn("start", json.dumps(payload))
            self.assertNotIn("cue-1", json.dumps(payload))
            self.assertIn("调色课", payload[0]["instructions"])
            rows = payload[0]["atoms"]
            original = rows[0]["text"]
            self.assertEqual(original, "达分奇")
            reply = {"atoms": [{"id": rows[0]["id"], "text": "达芬奇"}],
                     "end_ids": payload[0]["original_end_ids"],
                     "bold": [{"id": rows[0]["id"], "start": 0, "end": 3, "text": "达芬奇"}]}
            return {"choices": [{"message": {"content": json.dumps(reply)}}]}

        with patch("maw.postprocess_combo._request_completion", side_effect=transport) as send:
            result = self.call("ai-combo", cues=[self.cue], parameters=self.params, projectContext={"topic": "调色课"})
            self.assertEqual(result["segments"][0]["text"], "达芬奇")
            self.assertEqual(result["segments"][0]["inline_bold"]["ranges"], [[0, 3]])
            self.assertEqual(result["segments"][0]["start"], 1200)
            kept = self.call("ai-combo", cues=[{**self.cue, "protected": True}], parameters=self.params)
            self.assertEqual(kept["decisions"][0]["reason"], "protected")
            self.assertEqual(send.call_count, 1)

    def test_library_matches_launcher_and_never_takes_a_path(self):
        def request(action, **payload):
            return library_request(self.folder, action, payload)

        self.assertTrue(request("save_combo_preset", name="字幕", parameters=self.params)["ok"])
        self.assertEqual(request("save_combo_preset", name="字幕", parameters=self.params)["code"], "exists")
        self.assertEqual(combo_presets.read_preset(self.folder / "ai-workflows", "字幕"), self.params)
        self.assertEqual(request("list_combo_presets")["presets"], [{"name": "字幕", "valid": True}])
        self.assertEqual(request("get_combo_preset", name="字幕")["parameters"], self.params)
        self.assertTrue(request("save_review_term", source="达分奇", target="达芬奇")["ok"])
        self.assertEqual(request("list_review_terms"), review_terms(self.folder, "list_review_terms", {}))
        with self.assertRaises(ValueError):
            request("delete_combo_preset", name="字幕")
        with self.assertRaises(ValueError):
            request("save_combo_preset", name="../output", parameters=self.params)
