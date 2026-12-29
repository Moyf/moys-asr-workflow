from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from maw import app_paths, gui_config  # noqa: E402


class GuiConfigTests(unittest.TestCase):
    def test_window_style_platform_defaults_and_native_fallback(self) -> None:
        for platform in ("win32", "darwin", "linux"):
            with self.subTest(platform=platform), mock.patch.object(sys, "platform", platform):
                style = gui_config.window_style
                self.assertEqual(style(None), "integrated" if platform == "win32" else "native")
                self.assertEqual(style("native"), "native")
                self.assertEqual(style("invalid"), "native")
                self.assertEqual(style("integrated"), "native" if platform == "linux" else "integrated")

    def test_zoom_percent_defaults_and_clamps_to_five_point_bounds(self) -> None:
        self.assertEqual(gui_config.normalize_zoom_percent(None), 100)
        self.assertEqual(gui_config.normalize_zoom_percent("NaN"), 100)
        self.assertEqual(gui_config.normalize_zoom_percent("79"), 80)
        self.assertEqual(gui_config.normalize_zoom_percent("151"), 150)
        self.assertEqual(gui_config.normalize_zoom_percent("105"), 105)

    def test_effective_config_reads_zoom_percent(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("MAW_GUI_ZOOM_PERCENT=115\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {}, clear=True):
                resolved = gui_config.effective_config(env_path)

        self.assertEqual(resolved.zoom_percent, 115)

    def test_effective_config_reads_and_normalizes_theme(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("MAW_GUI_THEME=dark\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {}, clear=True):
                resolved = gui_config.effective_config(env_path)

        self.assertEqual(resolved.theme, "dark")

        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("MAW_GUI_THEME=unexpected\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {}, clear=True):
                resolved = gui_config.effective_config(env_path)

        self.assertEqual(resolved.theme, "system")

    def test_effective_config_distinguishes_automatic_and_saved_gui_language(self) -> None:
        """Given absent or saved language preferences, When resolved, Then preserve that distinction."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"

            with mock.patch.dict(os.environ, {}, clear=True):
                automatic = gui_config.effective_config(env_path)

            _ = env_path.write_text("MAW_GUI_LANG=en\n", encoding="utf-8")
            with mock.patch.dict(os.environ, {}, clear=True):
                saved = gui_config.effective_config(env_path)

        self.assertEqual(automatic.gui_lang, "")
        self.assertEqual(saved.gui_lang, "en")

    def test_ui_preferences_do_not_change_the_asr_input_language(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir, mock.patch.dict(os.environ, {}, clear=True):
            env_path = Path(temp_dir) / ".env"
            for tag, expected in (("system", "system"), ("zh-Hans", "zh"), ("zh-Hant-HK", "zh-TW"),
                                  ("ja-JP", "ja"), ("en-GB", "en"), ("fr-FR", "")):
                with self.subTest(tag=tag):
                    env_path.write_text(f"MAW_GUI_LANG={tag}\nDASHSCOPE_DEFAULT_LANGUAGE=de\n", encoding="utf-8")
                    self.assertEqual(gui_config.effective_config(env_path).gui_lang, expected)
                    self.assertEqual(gui_config.effective_config(env_path).language, "de")

    def test_default_env_path_keeps_repo_root_for_source_on_macos(self) -> None:
        with mock.patch.object(app_paths.sys, "platform", "darwin"):
            self.assertEqual(gui_config.default_env_path(), ROOT / ".env")

    def test_default_env_path_keeps_repo_root_when_running_from_source(self) -> None:
        """Given 源码运行（非冻结）的 Linux, When 解析, Then 保持仓库根 .env 不变。"""
        with mock.patch.object(app_paths.sys, "platform", "linux"):
            self.assertFalse(getattr(app_paths.sys, "frozen", False))
            self.assertEqual(gui_config.default_env_path(), ROOT / ".env")

    def test_default_env_path_frozen_prefers_file_beside_executable(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            app_dir = Path(temp_dir) / "MAW"
            app_dir.mkdir()
            adjacent = app_dir / ".env"
            adjacent.write_text("CONFIG_SOURCE=adjacent\n", encoding="utf-8")
            with mock.patch.object(app_paths.sys, "platform", "win32"), mock.patch.object(
                app_paths.sys, "frozen", True, create=True
            ), mock.patch.object(app_paths.sys, "executable", str(app_dir / "MAW.exe")):
                with mock.patch.dict(
                    os.environ,
                    {"LOCALAPPDATA": str(Path(temp_dir) / "LocalAppData"), "MAW_ENV_FILE": ""},
                    clear=True,
                ):
                    self.assertEqual(gui_config.default_env_path(), adjacent.resolve())

    def test_default_env_path_frozen_falls_back_to_shared_app_data(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            app_dir = Path(temp_dir) / "MAW"
            app_dir.mkdir()
            local_app_data = Path(temp_dir) / "LocalAppData"
            with mock.patch.object(app_paths.sys, "platform", "win32"), mock.patch.object(
                app_paths.sys, "frozen", True, create=True
            ), mock.patch.object(app_paths.sys, "executable", str(app_dir / "MAW.exe")):
                with mock.patch.dict(
                    os.environ,
                    {"LOCALAPPDATA": str(local_app_data), "MAW_ENV_FILE": ""},
                    clear=True,
                ):
                    self.assertEqual(
                        gui_config.default_env_path(),
                        (local_app_data / "MAW-Starlight" / ".env").resolve(),
                    )

    def test_default_env_path_keeps_windows_at_repo_root(self) -> None:
        """Given Windows, When resolving, Then it stays at the repository root (unchanged)."""
        with mock.patch.object(app_paths.sys, "platform", "win32"):
            with mock.patch.object(gui_config.Path, "home", return_value=Path("C:\\Users\\test-user")):
                self.assertEqual(gui_config.default_env_path(), ROOT / ".env")

    def test_save_env_preserves_comments_order_and_other_values(self) -> None:
        """Given an existing env file, When keys are saved, Then only those keys change."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("# heading\nDASHSCOPE_API_KEY=old\nKEEP_ME=yes\n\n# tail\n", encoding="utf-8", newline="\n")

            gui_config.save_env(env_path, {"DASHSCOPE_API_KEY": "new", "MAW_GUI_LANG": "en"})

            self.assertEqual(
                env_path.read_text(encoding="utf-8"),
                "# heading\nDASHSCOPE_API_KEY=new\nKEEP_ME=yes\n\n# tail\nMAW_GUI_LANG=en\n",
            )

    def test_save_env_creates_missing_parent_directories(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / "Library" / "Application Support" / "Moy" / "MAW" / ".env"

            gui_config.save_env(env_path, {"FFMPEG_PATH": "/opt/homebrew/bin"})

            self.assertEqual(gui_config.load_env(env_path)["FFMPEG_PATH"], "/opt/homebrew/bin")

    def test_save_env_rejects_control_characters_without_modifying_file(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("KEEP_ME=yes\n", encoding="utf-8")

            separators = ("\r", "\n", "\x00", "\x0b", "\x0c", "\x1c", "\x1d", "\x1e", "\x85", "\u2028", "\u2029")
            for separator in separators:
                with self.subTest(separator=ascii(separator)):
                    with self.assertRaises(ValueError):
                        gui_config.save_env(env_path, {"MODEL": f"safe{separator}FFMPEG_PATH=payload.exe"})

                    self.assertEqual(env_path.read_text(encoding="utf-8"), "KEEP_ME=yes\n")

    def test_save_env_allows_empty_values(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("", encoding="utf-8")

            gui_config.save_env(env_path, {"MAW_GUI_LAST_LANGUAGE": ""})

            self.assertEqual(env_path.read_text(encoding="utf-8"), "MAW_GUI_LAST_LANGUAGE=\n")

    def test_save_env_creates_from_example_when_absent(self) -> None:
        """Given no env file, When saving, Then the local example is copied first."""
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            _ = (root / ".env.example").write_text("# sample\nDASHSCOPE_REGION=beijing\n", encoding="utf-8")

            gui_config.save_env(root / ".env", {"DASHSCOPE_REGION": "singapore"})

            self.assertEqual((root / ".env").read_text(encoding="utf-8"), "# sample\nDASHSCOPE_REGION=singapore\n")

    def test_effective_config_prefers_system_environment_over_env_file(self) -> None:
        """Given env file and process env differ, When resolved, Then process env wins."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text(
                "DASHSCOPE_API_KEY=file-key\nDASHSCOPE_REGION=singapore\nDASHSCOPE_WORKSPACE_ID=file-ws\nDASHSCOPE_DEFAULT_LANGUAGE=zh\nMAW_GUI_LANG=en\nSTICKER_DIR=file-stickers\nMAW_GUI_LAST_MODEL=file-model\nMAW_GUI_LAST_LANGUAGE=\n",
                encoding="utf-8",
            )

            with mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": "system-key", "DASHSCOPE_REGION": "beijing", "STICKER_DIR": "system-stickers", "MAW_GUI_LAST_MODEL": "system-model", "MAW_GUI_LAST_LANGUAGE": "en"}, clear=True):
                resolved = gui_config.effective_config(env_path)

            self.assertEqual(resolved.api_key, "system-key")
            self.assertEqual(resolved.region, "beijing")
            self.assertEqual(resolved.workspace_id, "file-ws")
        self.assertEqual(resolved.language, "zh")
        self.assertEqual(resolved.gui_lang, "en")
        self.assertEqual(resolved.sticker_dir, "system-stickers")
        self.assertEqual(resolved.last_model, "system-model")
        self.assertEqual(resolved.last_language, "en")

    def test_effective_config_preserves_empty_last_language_from_env_file(self) -> None:
        """Given GUI language memory is empty, When resolved, Then empty means auto not absent."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("DASHSCOPE_DEFAULT_LANGUAGE=zh\nMAW_GUI_LAST_LANGUAGE=\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {}, clear=True):
                resolved = gui_config.effective_config(env_path)

        self.assertEqual(resolved.language, "zh")
        self.assertEqual(resolved.last_language, "")

    def test_effective_config_last_language_absent_is_none(self) -> None:
        """Given no GUI language memory, When resolved, Then absence is distinct from auto."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("DASHSCOPE_DEFAULT_LANGUAGE=zh\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {}, clear=True):
                resolved = gui_config.effective_config(env_path)

        self.assertIsNone(resolved.last_language)

    def test_effective_config_reads_sticker_dir_from_env_file(self) -> None:
        """Given only .env defines stickers, When resolved, Then sticker_dir is populated."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            stickers = Path(temp_dir) / "stickers"
            _ = env_path.write_text(f"STICKER_DIR={stickers}\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {}, clear=True):
                resolved = gui_config.effective_config(env_path)

        self.assertEqual(resolved.sticker_dir, str(stickers))

    def test_masked_secret_never_returns_full_key(self) -> None:
        """Given a saved key, When status text is built, Then only a prefix and suffix remain."""
        masked = gui_config.masked_secret("sk-very-secret-abcd")

        self.assertEqual(masked, "sk-…abcd")
        self.assertNotIn("very-secret", masked)

    def test_model_registry_resolves_env_key_and_shape(self) -> None:
        """Given the v1 registry, When inspected, Then model metadata is complete."""
        self.assertEqual(len(gui_config.MODELS), 4)
        model = gui_config.MODELS[0]

        self.assertEqual(model.id, "qwen-audio-3.0-asr-flash-filetrans")
        self.assertEqual(model.env_key, "DASHSCOPE_API_KEY")
        self.assertTrue(model.label)
        self.assertTrue(model.supports_speaker)
        self.assertTrue(model.supports_context)
        self.assertTrue(model.supports_hotwords)
        self.assertTrue(model.supports_vocabulary)
        self.assertFalse(model.supports_keep_dialect)
        self.assertIn("热词", model.note)
        self.assertIn(("yue", "粤语 / Cantonese"), model.languages)
        model_31 = gui_config.MODELS[1]
        self.assertEqual(model_31.id, "qwen-audio-3.1-asr-flash-filetrans")
        self.assertEqual(model_31.env_key, "DASHSCOPE_API_KEY")
        self.assertTrue(model_31.supports_speaker)
        self.assertTrue(model_31.supports_context)
        self.assertTrue(model_31.supports_hotwords)
        self.assertTrue(model_31.supports_vocabulary)
        self.assertTrue(model_31.supports_keep_dialect)
        self.assertEqual(model_31.label, "qwen-audio-3.1-asr（方言 / 热词 / 上下文）")
        self.assertIn(("yue", "粤语 / Cantonese"), model_31.languages)
        funasr = gui_config.MODELS[2]
        self.assertEqual(funasr.id, "fun-asr")
        self.assertEqual(funasr.env_key, "DASHSCOPE_API_KEY")
        self.assertTrue(funasr.supports_speaker)
        self.assertIn(("zh", "中文 / Chinese"), funasr.languages)
        self.assertEqual(len(funasr.languages), 32)
        qwen3 = gui_config.MODELS[3]
        self.assertEqual(qwen3.id, "qwen3-asr-flash-filetrans")
        self.assertEqual(qwen3.env_key, "DASHSCOPE_API_KEY")
        self.assertFalse(qwen3.supports_speaker)
        self.assertEqual(
            [model.id for model in gui_config.LEGACY_MODELS],
            ["qwen3-asr-flash-filetrans"],
        )

    def test_provider_registry_contains_qwen_defaults_and_key_url(self) -> None:
        """Given the provider registry, When inspected, Then Qwen owns model settings."""
        provider = gui_config.PROVIDERS[0]

        self.assertEqual(provider.id, "qwen")
        self.assertEqual(provider.label, "阿里云百炼（推荐 / 千问）")
        self.assertEqual(provider.key_url, "https://platform.qianwenai.com/home/")
        self.assertEqual(provider.key_label, "千问AI平台")
        self.assertEqual(provider.models[0].id, "qwen-audio-3.0-asr-flash-filetrans")
        self.assertEqual(provider.regions[0][0], "beijing")
        self.assertEqual(provider.languages[0][0], "")
        self.assertTrue(provider.supports_speaker)
        self.assertEqual([model.id for model in provider.models], [
            "qwen-audio-3.0-asr-flash-filetrans",
            "qwen-audio-3.1-asr-flash-filetrans",
            "fun-asr",
            "qwen3-asr-flash-filetrans",
        ])
        self.assertTrue(provider.models[0].supports_speaker)
        self.assertTrue(provider.models[1].supports_speaker)
        self.assertTrue(provider.models[2].supports_speaker)
        self.assertFalse(provider.models[3].supports_speaker)
        self.assertIn("0.00022", provider.models[0].price_note)

    def test_provider_registry_contains_soniox_with_speaker_support(self) -> None:
        """Given the provider registry, When inspected, Then Soniox is registered with speaker support and no regions."""
        provider = gui_config.provider_by_id("soniox")

        self.assertEqual(provider.label, "Soniox STT（海外 / 小语种）")
        self.assertIn("console.soniox.com", provider.key_url)
        self.assertEqual(provider.models[0].id, "stt-async-v6")
        self.assertEqual([model.id for model in provider.models], ["stt-async-v6", "stt-async-v5"])
        self.assertEqual(provider.models[0].env_key, "SONIOX_API_KEY")
        self.assertEqual(provider.regions, ())
        self.assertTrue(provider.supports_speaker)
        self.assertTrue(provider.multi_language)
        self.assertTrue(provider.models[0].supports_context)
        self.assertTrue(provider.models[1].supports_context)
        self.assertIn("0.10", provider.models[0].price_note)

    def test_provider_registry_contains_tencent_recording_recognition(self) -> None:
        provider = gui_config.provider_by_id("tencent")

        self.assertEqual(provider.key_url, "https://console.cloud.tencent.com/tokenhub/apikey")
        self.assertTrue(provider.hidden)
        self.assertEqual(provider.models[0].id, "16k_zh_en_2.0")
        self.assertEqual(provider.models[0].env_key, "TENCENT_SECRET_ID")
        self.assertEqual(provider.regions, ())
        self.assertIn("SECRET_KEY", provider.note)
        self.assertIn("0.8", provider.models[0].price_note)

    def test_provider_registry_contains_doubao_api_key_url(self) -> None:
        provider = gui_config.provider_by_id("doubao")

        self.assertEqual(provider.label, "火山引擎（豆包）")
        self.assertEqual(provider.key_url, "https://console.volcengine.com/speech/new/setting/apikeys")
        self.assertTrue(provider.divider_before)

    def test_provider_registry_contains_moss_cloud_transcription(self) -> None:
        provider = gui_config.provider_by_id("moss")

        self.assertEqual(provider.label, "MOSS（模思智能 / 说话人分离）")
        self.assertEqual(provider.key_url, "https://platform.moss.cn/app/api-keys")
        # Launcher Key 提示：主链接显示「MOSS 控制台」，次链接指向积分领取页
        self.assertEqual(provider.key_label, "MOSS 控制台")
        self.assertEqual(provider.secondary_key_url, "https://create.moss.cn/")
        self.assertEqual(provider.models[0].id, "moss-transcribe-diarize-pro")
        self.assertEqual(provider.models[0].env_key, "MOSS_API_KEY")
        self.assertEqual(provider.regions, ())
        self.assertTrue(provider.supports_speaker)
        # MOSS 官方接口不接受语言参数：模型自动识别语言
        self.assertFalse(provider.supports_language)
        self.assertTrue(provider.models[0].supports_speaker)
        self.assertTrue(provider.models[0].supports_keywords)
        self.assertIn("1.20", provider.models[0].price_note)
        self.assertIn("60 分钟", provider.note)

    def test_provider_registry_groups_main_providers_before_divider(self) -> None:
        """Given the provider registry, When read in order, Then main entries precede the divider and niche ones follow."""
        visible = [item for item in gui_config.PROVIDERS if not item.hidden]
        divider_index = next(index for index, item in enumerate(visible) if item.divider_before)

        self.assertEqual([item.id for item in visible[:divider_index]], ["qwen", "openai", "local"])
        self.assertEqual([item.id for item in visible[divider_index:]], ["doubao", "moss", "soniox", "bcut", "deepseek"])

    def test_custom_llm_slots_are_three_parallel_presets(self) -> None:
        """Given the post-process presets, When custom slots are read, Then three parallel slots exist."""
        from maw import postprocess_llm

        custom_slots = [preset for preset in postprocess_llm.PRESETS if postprocess_llm.is_custom_slot(preset.id)]

        self.assertEqual([preset.id for preset in custom_slots], ["custom", "custom2", "custom3"])
        self.assertEqual(
            [preset.env_prefix for preset in custom_slots],
            ["MAW_POSTPROCESS_CUSTOM", "MAW_POSTPROCESS_CUSTOM2", "MAW_POSTPROCESS_CUSTOM3"],
        )
        self.assertTrue(all(preset.base_url == "" and preset.model == "" for preset in custom_slots))
        self.assertFalse(postprocess_llm.is_custom_slot("deepseek"))
        self.assertEqual(postprocess_llm.preset_by_id("custom3").id, "custom3")

    def test_provider_registry_contains_deepseek_easter_egg_placeholder(self) -> None:
        """Given the provider registry, When DeepSeek is inspected, Then it is a non-transcribable placeholder."""
        provider = gui_config.provider_by_id("deepseek")

        self.assertEqual(provider.label, "DeepSeek（？）")
        # 与必剪之间的分隔线已移除（261011 反馈）：两项紧挨成「非转写/实验性」分组。
        self.assertFalse(provider.divider_before)
        self.assertFalse(provider.requires_api_key)
        self.assertFalse(provider.supports_language)
        # 2026-11 DeepSeek 上线 ASR 后文案更新：只回纯文本、做不了字幕（不再是「文本模型」）。
        self.assertIn("纯文本", provider.note)
        self.assertIn("AI处理", provider.note)
        self.assertIn("\n", provider.note)  # 两行提示：第一行说明，第二行指向 AI 处理

    def test_is_deepseek_base_url_matches_official_hosts(self) -> None:
        """Given custom OpenAI-compatible base URLs, When checked, Then only DeepSeek hosts are flagged."""
        self.assertTrue(gui_config.is_deepseek_base_url("https://api.deepseek.com"))
        self.assertTrue(gui_config.is_deepseek_base_url("https://api.deepseek.com/v1"))
        self.assertTrue(gui_config.is_deepseek_base_url("api.deepseek.com"))
        self.assertFalse(gui_config.is_deepseek_base_url("https://api.openai.com/v1"))
        self.assertFalse(gui_config.is_deepseek_base_url(""))
        self.assertFalse(gui_config.is_deepseek_base_url("https://deepseek.com.example.com/v1"))

    def test_provider_registry_contains_custom_openai_compatible_asr(self) -> None:
        provider = gui_config.provider_by_id("openai")

        self.assertEqual(provider.label, "OpenAI 格式通用接口")
        self.assertEqual(gui_config.OPENAI_ASR_DEFAULT_BASE_URL, "https://api.openai.com/v1")
        self.assertEqual(gui_config.OPENAI_ASR_DEFAULT_MODEL, "whisper-1")
        self.assertEqual(provider.key_url, "https://platform.openai.com/api-keys")
        self.assertEqual(provider.secondary_key_url, "https://openrouter.ai/keys")
        self.assertEqual(
            [model.id for model in provider.models],
            [
                "whisper-1",
                "gpt-4o-transcribe",
                "gpt-4o-mini-transcribe",
                "gpt-transcribe",
                "gpt-4o-transcribe-diarize",
                "whisper-large-v3-turbo",
                "whisper-large-v3",
                "custom-asr",
            ],
        )
        self.assertEqual(provider.models[-1].label, "自定义（Custom）")
        self.assertEqual(provider.models[0].env_key, "MAW_OPENAI_ASR_API_KEY")
        self.assertEqual(provider.regions, ())
        self.assertIn("OpenAI 官方服务", provider.note)
        self.assertIn("OpenRouter", provider.note)
        self.assertIn("自定义（Custom）", provider.note)
        self.assertIn("OpenRouter", provider.models[0].openrouter_note)
        self.assertIn("0.006", provider.models[0].price_note)
        self.assertTrue(provider.models[0].supports_prompt)
        self.assertTrue(provider.models[3].supports_prompt)
        self.assertTrue(provider.models[3].supports_keywords)
        self.assertTrue(provider.models[4].supports_diarization)
        self.assertTrue(provider.models[4].supports_speaker)
        self.assertIn("不支持", provider.models[4].openrouter_note)

    def test_openrouter_prefixes_builtin_openai_models_only(self) -> None:
        self.assertTrue(gui_config.is_openrouter_base_url("https://openrouter.ai/api/v1"))
        self.assertTrue(gui_config.is_openrouter_base_url("openrouter.ai/v1"))
        self.assertTrue(gui_config.is_openrouter_base_url("https://www.openrouter.ai"))
        self.assertFalse(gui_config.is_openrouter_base_url("https://relay.example/v1"))

        self.assertEqual(
            gui_config.openai_model_for_base_url("https://openrouter.ai/api/v1", "whisper-1"),
            "openai/whisper-1",
        )
        self.assertEqual(
            gui_config.openai_model_for_base_url("https://openrouter.ai/api/v1", "gpt-transcribe"),
            "openai/gpt-transcribe",
        )
        self.assertEqual(
            gui_config.openai_model_for_base_url("https://api.openai.com/v1", "whisper-1"),
            "whisper-1",
        )
        self.assertEqual(
            gui_config.openai_model_for_base_url("https://openrouter.ai/api/v1", "relay/custom-model"),
            "relay/custom-model",
        )

    def test_provider_registry_contains_local_models_without_api_key(self) -> None:
        provider = gui_config.provider_by_id("local")

        self.assertEqual(provider.kind, "local")
        self.assertFalse(provider.requires_api_key)
        self.assertEqual(
            [model.id for model in provider.models],
            [
                "qwen3-asr-local",
                "qwen3-asr-1.7b-local",
                "fun-asr-nano-local",
                "funasr-local",
                "sensevoice-small-local",
                "moss-transcribe-diarize-local",
                "firered-asr2-ctc-local",
                "whisper-large-v3-local",
            ],
        )
        self.assertEqual(
            [model.label for model in provider.models],
            [
                "Qwen3-ASR 0.6B（推荐）",
                "Qwen3-ASR 1.7B",
                "Fun-ASR-Nano 2512（GPU）",
                "FunASR paraformer-zh",
                "SenseVoice Small",
                "MOSS Transcribe-Diarize 0.9B",
                "FireRedASR2",
                "Faster-Whisper large-v3（实验）",
            ],
        )
        qwen06 = provider.models[0]
        self.assertEqual(qwen06.model_ref, "Qwen/Qwen3-ASR-0.6B")
        self.assertIn("Qwen/Qwen3-ForcedAligner-0.6B", qwen06.required_model_refs)
        qwen17 = provider.models[1]
        self.assertEqual(qwen17.model_ref, "Qwen/Qwen3-ASR-1.7B")
        self.assertIn("Qwen/Qwen3-ForcedAligner-0.6B", qwen17.required_model_refs)
        nano = provider.models[2]
        self.assertEqual(nano.model_ref, "FunAudioLLM/Fun-ASR-Nano-2512")
        self.assertTrue(nano.hidden)
        paraformer = provider.models[3]
        self.assertTrue(paraformer.hidden)
        sensevoice = provider.models[4]
        self.assertEqual(sensevoice.model_ref, "iic/SenseVoiceSmall")
        self.assertIn("funasr", sensevoice.requires_runtime)
        moss = provider.models[-3]
        self.assertEqual(moss.engine, "moss")
        self.assertTrue(moss.supports_speaker)
        self.assertIn("transformers", moss.requires_runtime)
        # MOSS 输出契约只有段级时间戳（docs/user/LOCAL_ASR.md），说明里必须提前提醒。
        self.assertIn("仅段级时间码", moss.note)
        firered = provider.models[-2]
        self.assertEqual(firered.engine, "firered")
        self.assertEqual(firered.model_ref, "firered-asr2-ctc")
        self.assertIn("funasr", firered.requires_runtime)
        self.assertIn("sherpa_onnx", firered.requires_runtime)
        self.assertIn("soundfile", firered.requires_runtime)
        self.assertIn("ct-punc", firered.note)
        self.assertEqual(qwen06.device_support, "cpu_gpu")
        self.assertEqual(qwen06.resource_level, "medium")
        self.assertEqual(qwen06.estimated_size, "1.7G+")
        self.assertEqual(moss.device_support, "gpu_preferred")
        self.assertEqual(firered.device_support, "cpu")
        whisper = provider.models[-1]
        self.assertEqual(whisper.engine, "whisper")
        self.assertEqual(whisper.model_ref, "Systran/faster-whisper-large-v3")
        self.assertIn("faster_whisper", whisper.requires_runtime)
        self.assertFalse(whisper.supports_speaker)
        self.assertEqual(
            whisper.note,
            "多语种识别；原生词级时间码；CPU/GPU 均可运行；GPU 速度更佳；无说话人分离",
        )
        self.assertEqual(gui_config.api_key_for_provider("local"), "")

    def test_qwen_languages_single_select_with_auto_and_documented_28(self) -> None:
        """Given Qwen docs allow exactly one language, When registry read, Then auto + 27 codes are offered."""
        qwen = gui_config.provider_by_id("qwen")

        self.assertFalse(qwen.multi_language)
        self.assertEqual(qwen.languages[0], ("", "自动识别"))
        self.assertEqual(len(qwen.languages), 28)
        codes = {code for code, _label in qwen.languages}
        for expected in ("zh", "yue", "en", "fil", "is", "sv"):
            self.assertIn(expected, codes)

    def test_soniox_languages_multi_select_60_without_auto_entry(self) -> None:
        """Given Soniox language_hints is a list, When registry read, Then 60 codes and no auto placeholder."""
        soniox = gui_config.provider_by_id("soniox")

        self.assertEqual(len(soniox.languages), 60)
        codes = [code for code, _label in soniox.languages]
        self.assertTrue(all(codes))
        self.assertEqual(codes[0], "zh")
        self.assertNotIn("yue", codes)  # Soniox 文档的 60 语言表不含粤语独立代码
        for expected in ("en", "ja", "ko", "cy", "ur", "sw"):
            self.assertIn(expected, codes)

    def test_provider_common_languages_are_sensible_subsets_under_ten(self) -> None:
        """Given less common languages are hidden, When common sets read, Then common language sets stay compact."""
        qwen = gui_config.provider_by_id("qwen")
        soniox = gui_config.provider_by_id("soniox")

        for provider in (qwen, soniox):
            codes = {code for code, _label in provider.languages}
            self.assertTrue(set(provider.common_languages).issubset(codes))
            self.assertLess(len(provider.common_languages), len(provider.languages))
            for expected in ("zh", "en", "ja", "ko"):
                self.assertIn(expected, provider.common_languages)

        self.assertIn("", qwen.common_languages)
        self.assertIn("yue", qwen.common_languages)
        self.assertEqual(len(set(qwen.common_languages) - {""}), 9)
        self.assertEqual(len(set(soniox.common_languages) - {""}), 8)
        for less_common in ("da", "fil", "is", "sv"):
            self.assertNotIn(less_common, qwen.common_languages)
        for less_common in ("da", "cy", "ur", "sw"):
            self.assertNotIn(less_common, soniox.common_languages)

    def test_effective_config_parses_show_rare_langs_toggle(self) -> None:
        """Given the rare-language toggle in .env, When resolved, Then it becomes a boolean flag."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("MAW_GUI_SHOW_RARE_LANGS=true\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertTrue(gui_config.effective_config(env_path).show_rare_langs)

            _ = env_path.write_text("MAW_GUI_SHOW_RARE_LANGS=false\n", encoding="utf-8")
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertFalse(gui_config.effective_config(env_path).show_rare_langs)

            _ = env_path.write_text("", encoding="utf-8")
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertFalse(gui_config.effective_config(env_path).show_rare_langs)

    def test_effective_config_file_output_flags_defaults_and_env_values(self) -> None:
        """Given 文件输出 flags unset or set in .env, When resolved, Then defaults and values apply."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            with mock.patch.dict(os.environ, {}, clear=True):
                config = gui_config.effective_config(env_path)
            self.assertTrue(config.output_subfolder)
            self.assertFalse(config.per_video_subfolder)
            self.assertFalse(config.attach_model_name)

            _ = env_path.write_text(
                "MAW_GUI_OUTPUT_SUBFOLDER=true\n"
                "MAW_GUI_PER_VIDEO_SUBFOLDER=1\n"
                "MAW_GUI_ATTACH_MODEL_NAME=off\n",
                encoding="utf-8",
            )
            with mock.patch.dict(os.environ, {}, clear=True):
                config = gui_config.effective_config(env_path)
            self.assertTrue(config.output_subfolder)
            self.assertTrue(config.per_video_subfolder)
            self.assertFalse(config.attach_model_name)

    def test_effective_config_parses_notify_on_complete_default_off(self) -> None:
        """Given the completion-notification toggle, When resolved, Then it defaults off and follows env."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"

            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertFalse(gui_config.effective_config(env_path).notify_on_complete)

            _ = env_path.write_text("MAW_GUI_NOTIFY_ON_COMPLETE=false\n", encoding="utf-8")
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertFalse(gui_config.effective_config(env_path).notify_on_complete)

            _ = env_path.write_text("MAW_GUI_NOTIFY_ON_COMPLETE=on\n", encoding="utf-8")
            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertTrue(gui_config.effective_config(env_path).notify_on_complete)

    def test_effective_config_file_output_flags_prefer_system_environment(self) -> None:
        """Given process env differs from .env, When resolved, Then process env wins."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text(
                "MAW_GUI_OUTPUT_SUBFOLDER=true\nMAW_GUI_ATTACH_MODEL_NAME=false\n",
                encoding="utf-8",
            )

            with mock.patch.dict(
                os.environ,
                {"MAW_GUI_OUTPUT_SUBFOLDER": "false", "MAW_GUI_ATTACH_MODEL_NAME": "true"},
                clear=True,
            ):
                config = gui_config.effective_config(env_path)
            self.assertFalse(config.output_subfolder)
            self.assertTrue(config.attach_model_name)

    def test_effective_config_file_output_flags_invalid_values_fall_back_to_defaults(self) -> None:
        """Given 无法识别的布尔取值, When resolved, Then 按默认值处理。"""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text(
                "MAW_GUI_OUTPUT_SUBFOLDER=bogus\nMAW_GUI_ATTACH_MODEL_NAME=bogus\n",
                encoding="utf-8",
            )

            with mock.patch.dict(os.environ, {}, clear=True):
                config = gui_config.effective_config(env_path)
            self.assertTrue(config.output_subfolder)
            self.assertFalse(config.attach_model_name)

    def test_model_by_label_searches_all_providers(self) -> None:
        """Given a Soniox model id, When resolved, Then its env key comes from the Soniox entry."""
        model = gui_config.model_by_label("stt-async-v6")

        self.assertEqual(model.env_key, "SONIOX_API_KEY")
        self.assertEqual(gui_config.model_by_label("stt-async-v5").env_key, "SONIOX_API_KEY")
        self.assertEqual(gui_config.model_by_label("no-such-model").id, "qwen-audio-3.0-asr-flash-filetrans")

    def test_provider_for_model_maps_soniox_model(self) -> None:
        """Given a Soniox model id, When provider resolved, Then it maps to the soniox provider."""
        self.assertEqual(gui_config.provider_for_model("stt-async-v6").id, "soniox")
        self.assertEqual(gui_config.provider_for_model("stt-async-v5").id, "soniox")
        self.assertEqual(gui_config.provider_for_model("qwen3-asr-flash-filetrans").id, "qwen")

    def test_api_key_for_provider_reads_each_provider_env_key(self) -> None:
        """Given both keys in .env, When resolved per provider, Then each gets its own key and system env wins."""
        with tempfile.TemporaryDirectory() as temp_dir:
            env_path = Path(temp_dir) / ".env"
            _ = env_path.write_text("DASHSCOPE_API_KEY=file-qwen\nSONIOX_API_KEY=file-soniox\n", encoding="utf-8")

            with mock.patch.dict(os.environ, {"SONIOX_API_KEY": "system-soniox"}, clear=True):
                self.assertEqual(gui_config.api_key_for_provider("soniox", env_path), "system-soniox")
                self.assertEqual(gui_config.api_key_for_provider("qwen", env_path), "file-qwen")

            with mock.patch.dict(os.environ, {}, clear=True):
                self.assertEqual(gui_config.api_key_for_provider("soniox", env_path), "file-soniox")


class ApiKeyNormalizationTests(unittest.TestCase):
    def test_whitespace_system_key_uses_saved_key_or_remains_missing(self):
        from maw.gui_config import api_key_for_provider
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / ".env"
            self.assertEqual(api_key_for_provider("qwen", path, {"DASHSCOPE_API_KEY": "  "}), "")
            path.write_text("DASHSCOPE_API_KEY=test-only-saved-token\n", encoding="utf-8")
            self.assertEqual(api_key_for_provider("qwen", path, {"DASHSCOPE_API_KEY": "  "}),
                             "test-only-saved-token")
            self.assertEqual(api_key_for_provider("qwen", path, {"DASHSCOPE_API_KEY": "  test-only-system-token  "}),
                             "test-only-system-token")

    def test_explicit_empty_environment_does_not_read_host_credentials(self):
        from maw.gui_config import api_key_for_provider
        with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ, {"DASHSCOPE_API_KEY": "host-only-token"}):
            self.assertEqual(api_key_for_provider("qwen", Path(directory) / ".env", {}), "")


if __name__ == "__main__":
    _ = unittest.main()
