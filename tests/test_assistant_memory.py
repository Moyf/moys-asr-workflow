"""Synthetic user data only. No profile, API keys or network."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from maw.assistant_memory import relevant_hotwords, selected_references
from maw.editor_ai import AiTaskError, read_settings, run_ai_text_task, task_llm_settings, write_settings
from maw.editor_assistant import library_request, run_chat, run_memory_review
from maw.gui_web import LauncherApi, PreflightError, _linked_hotwords, _request_from_payload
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
        with self.assertRaises(AiTaskError) as failure:
            task_llm_settings(self.root / "config", {"personalRevisions": {"memory": saved["revision"]}}, "chat")
        self.assertEqual(failure.exception.response["code"], "ai_personal_stale")
        self.assertEqual(failure.exception.response["messageId"], "ui.ai.personal.review")
        self.assertEqual(failure.exception.response["args"], [])
        self.assertEqual(self.memory.read_text(encoding="utf-8"), "其他窗口")
        with self.assertRaises(ValueError):
            selected_references({"arbitrary": "text"})

    def test_episode_drafts_follow_media_paths_across_launcher_instances(self):
        api = object.__new__(LauncherApi)
        api._trusted_launcher_source = lambda: False
        video = {"mediaPath": str(self.root / "A" / "测试上集.mp4")}
        other = {"mediaPath": str(self.root / "B" / "测试上集.mp4")}
        self.assertFalse(api.get_episode_words(video)["ok"])
        self.assertFalse(api.save_episode_words(video)["ok"])
        api._trusted_launcher_source = lambda: True
        empty = api.get_episode_words(video)
        self.assertEqual(empty["text"], "")
        self.assertFalse(self.memory.parent.exists())
        payload = dict(video, revision=empty["revision"], text="莱恩\n莱恩斯")
        self.assertFalse(api.save_episode_words(dict(payload, path="other.txt"))["ok"])
        self.assertFalse(api.save_episode_words(dict(payload, text="a" * 2001))["ok"])
        self.assertFalse(api.save_episode_words(dict(payload, text="https://example.invalid"))["ok"])
        saved = api.save_episode_words(payload)
        self.assertEqual(saved["text"], payload["text"])
        fresh = object.__new__(LauncherApi)
        fresh._trusted_launcher_source = lambda: True
        self.assertEqual(fresh.get_episode_words(video), saved)
        self.assertEqual(fresh.get_episode_words(other), empty)
        self.assertEqual(fresh.get_hotwords({})["text"], "")
        file, = (self.memory.parent / "episode-words").glob("*.txt")
        self.assertRegex(file.stem, "^[0-9a-f]{64}$")
        self.assertEqual(file.read_text(encoding="utf-8").strip(), payload["text"])
        self.assertEqual(api.save_episode_words(dict(payload, text=""))["code"], "stale")
        self.assertEqual(fresh.save_episode_words(dict(video, text="", revision=saved["revision"])), empty)
        self.assertEqual(api.get_episode_words(video), empty)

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

    def test_section_headings_survive_save_and_never_become_shared_words(self):
        text = ("Moy\nGitHub\n\n[AI 软件]\nOrca\nPaseo\nClaude Code\n\n[游戏]\nSans\n"
                "[剪辑] PR\nFrisk\nGitHub\n\n[AI 软件]\nGemini\n[]\n小墨\n[]\nObsidian")
        saved = self.request("save_hotwords", text=text.replace("Orca", "Orca\nOrca"),
                             revision=self.request("get_hotwords")["revision"])
        self.assertEqual(saved["text"], text)
        self.assertEqual(self.request("get_hotwords"), saved)
        config = self.root / "config"
        payload = {"personalRevisions": {"hotwords": saved["revision"]},
                   "question": "AI 软件 游戏 剪辑 Moy GitHub Orca Paseo Claude Code Sans PR Frisk Gemini 小墨 Obsidian"}
        for topic, expected in [(None, {"Moy", "GitHub", "小墨", "Obsidian"}),
                                ("AI 软件", {"Orca", "Paseo", "Claude Code", "Gemini"}),
                                ("游戏", {"Sans", "Frisk", "GitHub"}), ("剪辑", {"PR"})]:
            with self.subTest(topic=topic):
                data = dict(payload)
                if topic:
                    data["hotwordScope"] = {"include_global": False, "topics": [topic], "words": ""}
                words = task_llm_settings(config, data, "chat").personal_context["hotwords"]
                self.assertEqual(set(words.splitlines()), expected)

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
        base = {"personalRevisions": {"hotwords": saved["revision"]},
                "hotwordScope": {"include_global": True, "topics": ["游戏"], "words": ""}}
        match = task_llm_settings(path, {**base, "cues": [{"text": "给福宁娜配队，用 maw。"}]})
        self.assertEqual(set(match.personal_context["hotwords"].splitlines()), {"芙宁娜", "MAW"})
        self.assertIsNone(task_llm_settings(path, {**base, "cues": [{"text": "mail, maws"}]}).personal_context)
        self.assertIsNone(task_llm_settings(path, {**base, "question": "怎么导出", "history": [
            {"role": "user", "text": "MAW"}]}, "chat").personal_context)
        terms = relevant_hotwords(words, " ".join(f"Brand{i}" for i in range(25)))
        self.assertEqual(len(terms.splitlines()), 12)
        self.assertLessEqual(len(terms), 480)
        self.assertFalse(self.request("save_hotwords", text="y" * 20001, revision=saved["revision"])["ok"])

    def test_episode_library_takes_priority_and_unlinked_topics_are_isolated(self):
        library = "公共词\n通用版 | 重名\n[原神] 芙宁娜 | 福宁娜\n[原神] 游戏版 | 重名\n[解说] 片头\n[其他] 外部角色"
        saved = self.request("save_hotwords", text=library, revision=self.request("get_hotwords")["revision"])
        config = self.root / "config"
        base = {"personalRevisions": {"hotwords": saved["revision"]}, "question": "公共词，福宁娜，重名，片头，外部角色"}
        def resolve(scope=None):
            data = {**base, "hotwordScope": scope} if scope else base
            return set(task_llm_settings(config, data, "chat").personal_context["hotwords"].splitlines())
        scope = {"include_global": True, "topics": ["原神", "解说"], "words": ""}
        self.assertEqual(resolve(), {"公共词", "通用版"})
        self.assertEqual(resolve(scope), {"公共词", "游戏版", "芙宁娜", "片头"})
        scoped = {**scope, "include_global": False, "words": "本期版 | 重名"}
        self.assertEqual(resolve(scoped), {"本期版", "芙宁娜", "片头"})
        self.assertEqual(resolve({**scoped, "topics": ["已删除"]}), {"本期版"})
        self.assertIsNone(task_llm_settings(config, {"hotwordScope": scoped, "question": "重名"}, "chat").personal_context)

    def test_launcher_link_resolves_for_single_and_multi_asr_and_detects_changes(self):
        saved = self.request("save_hotwords", text="Moy\n[游戏]\n芙宁娜 | 福宁娜\n[别处]\n不外发",
                             revision=self.request("get_hotwords")["revision"])
        scope = {"include_global": True, "topics": ["游戏"], "words": "本期嘉宾"}
        media = self.root / "clip.wav"
        media.write_bytes(b"fixture")
        settings = dict(providerId="qwen", modelId="qwen-audio-3.0-asr-flash-filetrans", apiKey="fixture",
                        mediaPath=str(media), srtPath=str(self.root / "preview.srt"),
                        hotwordScope=scope, hotwordRevision=saved["revision"], qwenAudioHotwords="Moy: 5")
        actual = _linked_hotwords(settings)
        self.assertEqual(actual["qwenAudioHotwords"], "Moy: 5\n本期嘉宾\n芙宁娜")
        self.assertEqual(_request_from_payload(actual, self.root / "config", batch=True).hotword_scope, scope)
        self.assertEqual(_linked_hotwords({**settings, "qwenAudioHotwordsMode": "file"})["qwenAudioHotwords"], "Moy: 5")
        unsupported = _linked_hotwords({**settings, "modelId": "fun-asr", "qwenAudioHotwords": ""})
        self.assertEqual(unsupported["qwenAudioHotwords"], "")
        self.assertEqual(_request_from_payload(unsupported, self.root / "config").hotword_scope, scope)
        multi = _linked_hotwords({**settings, "multiAsr": {"hotwords": "Moy,另一个词"}})
        self.assertEqual(multi["multiAsr"]["hotwords"], "Moy\n另一个词\n本期嘉宾\n芙宁娜")
        self.request("save_hotwords", text="新词", revision=saved["revision"])
        with self.assertRaises(PreflightError):
            _linked_hotwords(settings)

    def test_optional_phonetics_only_returns_whole_matching_syllables(self):
        library = "达芬奇\n其他\n已经命中"
        text = "达分奇已经命中"
        with patch.dict("sys.modules", {"pypinyin": None}):
            self.assertEqual(relevant_hotwords(library, text), "已经命中")
        readings = {"达芬奇": ["da", "fen", "qi"], "其他": ["qi", "ta"], "已经命中": ["yi", "jing", "ming", "zhong"],
                    text: ["da", "fen", "qi", "yi", "jing", "ming", "zhong"]}
        with patch.dict("sys.modules", {"pypinyin": SimpleNamespace(lazy_pinyin=readings.__getitem__)}):
            self.assertEqual(relevant_hotwords(library, text), "已经命中\n达芬奇")

    def test_spelling_candidates_cover_asr_errors_without_saved_aliases(self):
        library = "Orca\nPaseo\nFigma\nOpenAI\nAI\nMAW"
        for source, name in [("OCA", "Orca"), ("Oka", "Orca"), ("ＯＣＡ", "Orca"),
                             ("passal", "Paseo"), ("Pascal", "Paseo"),
                             ("Figam", "Figma"), ("OpenAl", "OpenAI")]:
            with self.subTest(source=source):
                self.assertEqual(relevant_hotwords(library, f"试试{source}吧"), name)
        self.assertEqual(relevant_hotwords(library, "OCA_24 TeamPascal mail maws Figma7 1Oka"), "")
        self.assertEqual(relevant_hotwords("Paseo\nPastel", "Pascal"), "")
        self.assertEqual(relevant_hotwords("Paseo\nPascal", "Pascal"), "Pascal")
        self.assertEqual(relevant_hotwords("Paseo\nOther | Pascal", "Pascal"), "Other")
        self.assertEqual(relevant_hotwords("Claude Code\nCodex", "打开 Claude Code"), "Claude Code")
        self.assertEqual(relevant_hotwords("Claude Code\nCodex", "比较 T3 Code 和 Codxe"), "Codex")

    def test_candidate_budget_prefers_likely_errors_over_known_spellings(self):
        names = [f"Known{i}" for i in range(15)]
        query = " ".join(names) + " OCA 欧卡 Pascal"
        library = "\n".join([*names, "Orca | 欧卡", "Paseo"])
        pairs = {}
        selected = relevant_hotwords(library, query, spellings=pairs)
        self.assertEqual(len(selected.splitlines()), 12)
        self.assertLessEqual(len(selected), 480)
        self.assertEqual(selected.splitlines()[0], "Orca")
        self.assertEqual(set(pairs), {"oca", "欧卡"})
        self.assertNotIn("Paseo", selected)
        self.assertEqual(relevant_hotwords(library, "OCA Pascal", asr=False), "")

    def test_linked_topic_wins_over_correct_global_words_without_expanding_the_request(self):
        global_names = ("GitHub GitLab Figma Chrome Notion Blender Windows Whisper CapCut Photoshop "
                        "DaVinci Premiere TypeScript Python React Electron Docker Kubernetes Linux "
                        "Obsidian Discord Android Claude DeepSeek Gemini Codex Cursor VSCode").split()
        library = "\n".join([*global_names, "[软件]", "Orca", "Paseo"])
        doc = self.request("save_hotwords", text=library, revision=self.request("get_hotwords")["revision"])
        text = "、".join(global_names[:13]) + "，OCA 十七万，Pascal 两万七。"
        payload = {"personalRevisions": {"hotwords": doc["revision"]}, "cues": [{"id": "1", "text": text}]}
        scope = {"include_global": True, "topics": ["软件"], "words": ""}
        pairs = {}
        settings = task_llm_settings(self.root / "config", {**payload, "hotwordScope": scope}, spellings=pairs)
        terms = settings.personal_context["hotwords"].splitlines()
        self.assertEqual(terms[:2], ["Orca", "Paseo"])
        self.assertEqual(len(terms), 12)
        self.assertEqual(pairs["pascal"].name, "Paseo")
        self.assertTrue(pairs["pascal"].weak)
        self.assertNotIn("软件", str(settings.personal_context))
        unlinked = task_llm_settings(self.root / "config", payload, spellings={})
        self.assertTrue(set(unlinked.personal_context["hotwords"].splitlines()) <= set(global_names))
        empty = task_llm_settings(self.root / "config", {
            **payload, "hotwordScope": scope, "cues": [{"id": "2", "text": "一起吃饭吧"}],
        }, spellings={})
        self.assertIsNone(empty.personal_context)

    def test_scope_ranking_preserves_confirmed_aliases_and_the_character_budget(self):
        globals_ = [("Brand" + str(i)).ljust(90, "x") for i in range(6)]
        library = "\n".join([*globals_, "CapCut | 剪映", "[工具] Git", "[工具] Paseo", "GIT", "AI"])
        doc = self.request("save_hotwords", text=library, revision=self.request("get_hotwords")["revision"])
        text = " ".join([*globals_, "剪映", "Git", "Pascal", "AI"])
        payload = {"personalRevisions": {"hotwords": doc["revision"]},
                   "hotwordScope": {"include_global": True, "topics": ["工具"], "words": "AI"},
                   "cues": [{"id": "1", "text": text}], "question": text}
        for purpose in ("chat", "edit"):
            with self.subTest(purpose=purpose):
                settings = task_llm_settings(self.root / "config", payload, purpose,
                                             spellings={} if purpose == "edit" else None)
                words = settings.personal_context["hotwords"]
                self.assertLessEqual(len(words), 480)
                if purpose == "edit":
                    self.assertEqual(words.splitlines()[:4], ["CapCut", "AI", "Git", "Paseo"])
                else:
                    self.assertEqual(words.splitlines()[:2], ["AI", "Git"])
                    self.assertNotIn("Paseo", words)

    def test_transliteration_requires_whole_adjacent_syllables_and_unambiguous_readings(self):
        readings = {"欧卡": ["ou", "ka"], "欧卡车": ["ou", "ka", "che"], "偶开": ["ou", "kai"]}
        with patch.dict("sys.modules", {"pypinyin": SimpleNamespace(lazy_pinyin=readings.__getitem__)}):
            self.assertEqual(relevant_hotwords("Orca", "欧卡车"), "Orca")
            self.assertEqual(relevant_hotwords("Orca", "欧\n卡"), "")
            self.assertEqual(relevant_hotwords("Orca", "偶开"), "")
            self.assertEqual(relevant_hotwords("Orca\nOrka", "欧卡"), "")
        with patch.dict("sys.modules", {"pypinyin": None}):
            self.assertEqual(relevant_hotwords("Orca | 欧卡", "欧卡"), "Orca")
            self.assertEqual(relevant_hotwords("Orca", "欧卡"), "")

    def test_comparison_context_requires_distinct_candidates_in_the_same_cue(self):
        from maw.hotword_matching import Spelling, attach_spellings

        options = {"oca": Spelling("Orca"), "欧卡": Spelling("Orca"), "pascal": Spelling("Paseo", weak=True)}
        split = [{"id": "a", "text": "OCA 和欧卡"}, {"id": "b", "text": "Pascal 两万七"}]
        rows, comparison = attach_spellings(split, options)
        self.assertFalse(comparison)
        self.assertEqual(rows[1]["spellings"], "Pascal → Paseo")
        _, comparison = attach_spellings([{"id": "a", "text": "OCA 和 Pascal"}], options)
        self.assertTrue(comparison)

    def test_proofreading_only_sends_local_candidates_for_approved_cues(self):
        config = self.root / "config"
        write_settings(config, {"providerId": "custom", "baseUrl": "http://127.0.0.1:8100/v1", "model": "offline"})
        doc = self.request("save_hotwords", text="[工具] Orca | 欧卡 | 某个私有别名\n[工具] Paseo\n[其他] Figma\n"
                                                 "[工具] Blender\n[工具] CapCut\n全局词",
                           revision=self.request("get_hotwords")["revision"])
        cues = [{"id": "a", "text": "先说OCA，然后回到OCA。"}, {"id": "b", "text": "OCA 和 Pascal 的仓库"},
                {"id": "c", "text": "OCA_24 TeamPascal Figam 全局词"}, {"id": "d", "text": "欧卡。"},
                {"id": "e", "text": "Pascal 是一种语言。"}, {"id": "f", "text": "OCA 是十七万"},
                {"id": "g", "text": "Pascal 是两万七"}, {"id": "h", "text": "Pascal 是人名"}]
        base = {"cues": cues, "hotwordScope": {"include_global": False, "topics": ["工具"], "words": ""}}
        authorized = {**base, "personalRevisions": {"hotwords": doc["revision"]}}
        with patch("maw.postprocess_llm.complete_subtitle_groups") as send:
            def echo(_settings, _prompt, rows, **kwargs):
                return {"groups": [{"source_ids": [c["id"]], "text": c["text"]} for c in reversed(rows)]}

            send.side_effect = echo
            result = run_ai_text_task("ai-proofread", config, {
                **authorized, "cues": [*cues, {"text": "CapCat"}], "instruction": "Blendar",
            }, lambda *_: None, lambda: False)
            self.assertEqual(result["texts"], {c["id"]: c["text"] for c in cues})
            send.assert_called_once()
            settings, prompt, rows = send.call_args.args
            self.assertEqual(set(settings.personal_context["hotwords"].splitlines()), {"Orca", "Paseo"})
            self.assertEqual([r["id"] for r in rows], [str(i) for i in range(1, len(cues) + 1)])
            self.assertEqual([r["text"] for r in rows], [c["text"] for c in cues])
            self.assertEqual(rows[0]["alternative"], "先说Orca，然后回到Orca。")
            self.assertIn("Pascal", rows[1]["spellings"])
            self.assertEqual(rows[1]["alternative"], "Orca 和 Paseo 的仓库")
            self.assertIn("Orca", rows[3]["spellings"])
            self.assertEqual(rows[5]["alternative"], "Orca 是十七万")
            self.assertEqual(rows[6]["spellings"], "Pascal → Paseo")
            for i in (2, 4, 7):
                self.assertEqual(set(rows[i]), {"id", "text"})
            for private in ("某个私有别名", "Figma", "[工具]"):
                self.assertNotIn(private, str((settings.personal_context, prompt, rows)))
            self.assertNotIn("spellings", cues[0])
            send.side_effect = None
            send.return_value = {"groups": [{"source_ids": ["6"], "text": "Orca 是十七万"},
                                             {"source_ids": ["a"], "text": "无效结果"}]}
            partial = run_ai_text_task("ai-proofread", config, authorized, lambda *_: None, lambda: False)
            self.assertEqual(partial["texts"], {"f": "Orca 是十七万"})
            send.side_effect = echo
            run_ai_text_task("ai-proofread", config, base, lambda *_: None, lambda: False)
            self.assertIsNone(send.call_args.args[0].personal_context)
            self.assertEqual(send.call_args.args[2], cues)
            run_ai_text_task("ai-bold", config, authorized, lambda *_: None, lambda: False)
            self.assertEqual(send.call_args.args[2], cues)
        chat = task_llm_settings(config, {**authorized, "question": "OCA Pascal"}, "chat")
        self.assertIsNone(chat.personal_context)

    def test_proofread_drops_insertions_that_do_not_replace_a_candidate(self):
        from maw.hotword_matching import Spelling, check_spellings

        cues = [{"id": "a", "text": "Oracle 的 OCA 认证"}, {"id": "b", "text": "先看欧卡的数量"},
                {"id": "c", "text": "OCA 和欧卡"}, {"id": "d", "text": "常规校队"},
                {"id": "e", "text": "OCA_01 的标题"}, {"id": "f", "text": "账号 OCA_24"}]
        out = {"a": "Orca 的 OCA 认证", "b": "先看欧卡的数量 Orca 的数量", "c": "Orca 和Orca",
               "d": "常规校对", "e": "Orca 的标题", "f": "账号 Orca_24"}
        check_spellings(cues, out, {"oca": Spelling("Orca"), "欧卡": Spelling("Orca")})
        self.assertEqual(out, {"a": "Oracle 的 OCA 认证", "b": "先看欧卡的数量", "c": "Orca 和Orca",
                               "d": "常规校对", "e": "OCA_01 的标题", "f": "账号 OCA_24"})

    def test_proofread_rejects_runs_of_shifted_ids_but_allows_individual_repetitions(self):
        from maw.hotword_matching import Spelling, check_spellings

        original = {"a": "OCA 仓库", "b": "下面", "c": "看看", "d": "结果", "e": "仓库", "f": "苍库"}
        cues = [{"id": key, "text": text} for key, text in original.items()]
        for wrong in ({"b": "OCA 仓库", "c": "下面", "d": "看看"}, {"b": "看看", "c": "结果"}):
            out = {**original, **wrong, "a": "Orca 仓库", "f": "仓库"}
            check_spellings(cues, out, {"oca": Spelling("Orca")})
            self.assertEqual(out, {**original, "a": "Orca 仓库", "f": "仓库"})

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
            data["topics"] = ["原神"]
            for text, expected in [("topic|原神", {"kind": "topic", "topic": "原神"}),
                                   ("topic|别的游戏", {"kind": "ignore"}), ("project", {"kind": "project"})]:
                send.return_value = {"groups": [{"source_ids": ["0"], "text": text}]}
                self.assertEqual(review()["suggestions"], [expected])
                self.assertEqual(json.loads(send.call_args.args[2][0]["text"])["topics"], ["原神"])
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
