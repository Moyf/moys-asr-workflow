# pyright: reportAny=false

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final
from urllib.parse import urlparse

from maw.app_paths import SOURCE_ROOT, default_env_path
from maw.ui_locale import normalize_ui_preference


ROOT: Final = SOURCE_ROOT


DEFAULT_ENV_PATH: Final = default_env_path()
EXAMPLE_ENV_PATH: Final = ROOT / ".env.example"
QWEN_AUDIO_MODEL_ID: Final = "qwen-audio-3.0-asr-flash-filetrans"
QWEN_AUDIO_31_MODEL_ID: Final = "qwen-audio-3.1-asr-flash-filetrans"
QWEN3_ASR_MODEL_ID: Final = "qwen3-asr-flash-filetrans"
OPENAI_ASR_MODEL_ID: Final = "custom-asr"
OPENAI_ASR_DEFAULT_BASE_URL: Final = "https://api.openai.com/v1"
OPENAI_ASR_DEFAULT_MODEL: Final = "whisper-1"
OPENROUTER_ASR_KEY_URL: Final = "https://openrouter.ai/keys"
OPENAI_ASR_PRESET_MODEL_IDS: Final[tuple[str, ...]] = (
    "whisper-1",
    "gpt-transcribe",
    "gpt-4o-transcribe",
    "gpt-4o-mini-transcribe",
    "whisper-large-v3-turbo",
    "whisper-large-v3",
)
# qwen-audio-3.0 仍是各入口默认；3.1 为 2026-09 新增可选（默认模型待实测后再切换）。
DEFAULT_MODEL_ID: Final = QWEN_AUDIO_MODEL_ID


@dataclass(frozen=True, slots=True)
class ModelConfig:
    id: str
    label: str
    env_key: str
    note: str = ""
    openrouter_note: str = ""
    price_note: str = ""
    supports_speaker: bool = False
    supports_prompt: bool = False
    supports_keywords: bool = False
    supports_diarization: bool = False
    supports_context: bool = False
    supports_hotwords: bool = False
    supports_vocabulary: bool = False
    # 仅 qwen-audio-3.1-asr-flash-filetrans 支持的 keep_dialect：
    # 勾选后保留方言原文，否则方言转写为普通话文本。
    supports_keep_dialect: bool = False
    # 模型是否原生返回可用于字幕编辑的字词级时间码；为 False 时，
    # Launcher 可在本地模型设置中提供额外的对齐模型。
    supports_word_timestamps: bool = False
    # 本地模型列表中的用户向资源提示；不参与运行时判定。
    device_support: str = ""
    resource_level: str = ""
    estimated_size: str = ""
    languages: tuple[tuple[str, str], ...] = ()
    kind: str = "cloud"
    engine: str = ""
    model_ref: str = ""
    required_model_refs: tuple[str, ...] = ()
    requires_runtime: tuple[str, ...] = ()
    # 上游缓存中的实际模型 ID；当引擎用简写加载（如 FunASR paraformer-zh）
    # 而缓存目录使用完整 ID 时，扫描器靠它定位已下载的模型。
    cache_refs: tuple[str, ...] = ()
    # 暂时保留底层配置与 CLI 能力，但不在 Launcher 的模型列表中展示。
    hidden: bool = False


@dataclass(frozen=True, slots=True)
class ProviderConfig:
    id: str
    label: str
    key_url: str
    models: tuple[ModelConfig, ...]
    regions: tuple[tuple[str, str], ...]
    languages: tuple[tuple[str, str], ...]
    supports_speaker: bool = False
    multi_language: bool = False
    # 常用语言代码；为空表示不过滤（全部视为常用）。
    # 开启「显示相对小众的语言」前，GUI 只展示这些。
    common_languages: tuple[str, ...] = ()
    kind: str = "cloud"
    # 免 Key 供应商（如必剪）为 False：GUI 隐藏 API Key 输入并跳过校验。
    requires_api_key: bool = True
    # 接口不接受语言参数时为 False：GUI 隐藏语言选择。
    supports_language: bool = True
    # 供应商级风险提示（如非官方接口）；非空时 GUI 在供应商下方展示。
    note: str = ""
    secondary_key_url: str = ""
    # Launcher 供应商下拉列表中，在该供应商前插入一条禁用的分隔线，
    # 用于把主力入口与次要 / 实验性入口分组展示。
    divider_before: bool = False
    # Key 提示按钮展示名；为空时回退到 label（供应商列表名与获取 Key 的平台名不一致时使用）。
    key_label: str = ""
    # 暂时保留底层配置与 CLI 能力，但不在 Launcher 的供应商列表中展示。
    hidden: bool = False


def is_openrouter_base_url(base_url: str) -> bool:
    value = str(base_url or "").strip()
    if not value:
        return False
    try:
        parsed = urlparse(value if "://" in value else f"https://{value}")
        hostname = (parsed.hostname or "").casefold().rstrip(".")
    except ValueError:
        return False
    return hostname in {"openrouter.ai", "www.openrouter.ai"}


def is_deepseek_base_url(base_url: str) -> bool:
    value = str(base_url or "").strip()
    if not value:
        return False
    try:
        parsed = urlparse(value if "://" in value else f"https://{value}")
        hostname = (parsed.hostname or "").casefold().rstrip(".")
    except ValueError:
        return False
    return hostname in {"api.deepseek.com", "www.deepseek.com", "deepseek.com"}


def openai_model_for_base_url(base_url: str, model_id: str) -> str:
    model = str(model_id or "").strip()
    if is_openrouter_base_url(base_url) and model in OPENAI_ASR_PRESET_MODEL_IDS:
        return f"openai/{model}"
    return model


@dataclass(frozen=True, slots=True)
class EffectiveConfig:
    api_key: str
    region: str
    workspace_id: str
    language: str
    gui_lang: str
    sticker_dir: str
    show_rare_langs: bool = False
    # 输出文件目录与命名（Launcher「通用 → 文件输出」）：
    # output_naming.subfolder_prefs() 直接读取这两个字段。
    output_subfolder: bool = True
    per_video_subfolder: bool = False
    attach_model_name: bool = False
    last_model: str | None = None
    last_language: str | None = None
    model_cache_root: str = ""
    zoom_percent: int = 100
    theme: str | None = None
    window_style: str = "integrated" if sys.platform == "win32" else "native"
    # 任务完成后是否发送系统通知（Launcher「通用 → 完成通知」，默认关闭）。
    notify_on_complete: bool = False
    auto_check_updates: bool = True
    include_beta_updates: bool = False
    # 断句与标点（Launcher「设置 → 断句与标点」，单 JSON 键 MAW_GUI_SEGMENTATION）。
    # 空串表示跟随模型默认；这里只透传 trim 字符串，数值合法性由任务提交校验。
    gap_split: str = ""
    min_len: str = ""
    max_len: str = ""
    min_words: str = ""
    max_words: str = ""
    startup_page: str = "transcribe"


LAUNCHER_STARTUP_PAGES: Final = ("workbench", "transcribe")

REGIONS: Final[tuple[tuple[str, str], ...]] = (
    ("beijing", "北京（华北 2，默认）"),
    ("singapore", "新加坡（需要 Workspace ID）"),
)

# Qwen-ASR（qwen3-asr-flash 系列）官方文档：language 只能指定一个语种，
# 不指定即自动识别；取值如下（28 种 + 自动）。
# https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference
LANGUAGES: Final[tuple[tuple[str, str], ...]] = (
    ("", "自动识别"),
    ("zh", "中文 / Mandarin"),
    ("yue", "粤语 / Cantonese"),
    ("en", "英语 / English"),
    ("ja", "日语 / Japanese"),
    ("de", "德语 / German"),
    ("ko", "韩语 / Korean"),
    ("ru", "俄语 / Russian"),
    ("fr", "法语 / French"),
    ("pt", "葡萄牙语 / Portuguese"),
    ("ar", "阿拉伯语 / Arabic"),
    ("it", "意大利语 / Italian"),
    ("es", "西班牙语 / Spanish"),
    ("hi", "印地语 / Hindi"),
    ("id", "印尼语 / Indonesian"),
    ("th", "泰语 / Thai"),
    ("tr", "土耳其语 / Turkish"),
    ("uk", "乌克兰语 / Ukrainian"),
    ("vi", "越南语 / Vietnamese"),
    ("cs", "捷克语 / Czech"),
    ("da", "丹麦语 / Danish"),
    ("fil", "菲律宾语 / Filipino"),
    ("fi", "芬兰语 / Finnish"),
    ("is", "冰岛语 / Icelandic"),
    ("ms", "马来语 / Malay"),
    ("no", "挪威语 / Norwegian"),
    ("pl", "波兰语 / Polish"),
    ("sv", "瑞典语 / Swedish"),
)

FUNASR_LANGUAGES: Final[tuple[tuple[str, str], ...]] = (
    ("", "自动识别"),
    ("zh", "中文 / Chinese"),
    ("yue", "粤语 / Cantonese"),
    ("en", "英语 / English"),
    ("ja", "日语 / Japanese"),
    ("ko", "韩语 / Korean"),
    ("vi", "越南语 / Vietnamese"),
    ("th", "泰语 / Thai"),
    ("id", "印尼语 / Indonesian"),
    ("ms", "马来语 / Malay"),
    ("tl", "菲律宾语 / Filipino"),
    ("hi", "印地语 / Hindi"),
    ("ar", "阿拉伯语 / Arabic"),
    ("fr", "法语 / French"),
    ("de", "德语 / German"),
    ("es", "西班牙语 / Spanish"),
    ("pt", "葡萄牙语 / Portuguese"),
    ("ru", "俄语 / Russian"),
    ("it", "意大利语 / Italian"),
    ("nl", "荷兰语 / Dutch"),
    ("sv", "瑞典语 / Swedish"),
    ("da", "丹麦语 / Danish"),
    ("fi", "芬兰语 / Finnish"),
    ("no", "挪威语 / Norwegian"),
    ("el", "希腊语 / Greek"),
    ("pl", "波兰语 / Polish"),
    ("cs", "捷克语 / Czech"),
    ("hu", "匈牙利语 / Hungarian"),
    ("ro", "罗马尼亚语 / Romanian"),
    ("bg", "保加利亚语 / Bulgarian"),
    ("hr", "克罗地亚语 / Croatian"),
    ("sk", "斯洛伐克语 / Slovak"),
)

SENSEVOICE_LANGUAGES: Final[tuple[tuple[str, str], ...]] = (
    ("", "自动识别"),
    ("zh", "中文 / Chinese"),
    ("yue", "粤语 / Cantonese"),
    ("en", "英语 / English"),
    ("ja", "日语 / Japanese"),
    ("ko", "韩语 / Korean"),
)

FUN_ASR_NANO_LANGUAGES: Final[tuple[tuple[str, str], ...]] = (
    ("", "自动识别"),
    ("zh", "中文 / Chinese"),
    ("yue", "粤语 / Cantonese"),
    ("en", "英语 / English"),
    ("ja", "日语 / Japanese"),
)

# 关闭「显示相对小众的语言」时，Qwen 保留 9 种、Soniox 保留 8 种常用语言。
# Qwen 的空代码（自动识别）也始终显示。
QWEN_COMMON_LANGUAGES: Final[tuple[str, ...]] = (
    "", "zh", "yue", "en", "ja", "ko", "fr", "de", "es", "ru",
)

# Soniox 官方文档：language_hints 是列表（可多选，仅偏向不限制），
# 不提供即自动识别；支持 60 种语言（2026-07 文档）。
# https://soniox.com/docs/stt/concepts/supported-languages
SONIOX_LANGUAGES: Final[tuple[tuple[str, str], ...]] = (
    ("zh", "中文 / Mandarin"),
    ("en", "英语 / English"),
    ("ja", "日语 / Japanese"),
    ("ko", "韩语 / Korean"),
    ("af", "南非荷兰语 / Afrikaans"),
    ("sq", "阿尔巴尼亚语 / Albanian"),
    ("ar", "阿拉伯语 / Arabic"),
    ("az", "阿塞拜疆语 / Azerbaijani"),
    ("eu", "巴斯克语 / Basque"),
    ("be", "白俄罗斯语 / Belarusian"),
    ("bn", "孟加拉语 / Bengali"),
    ("bs", "波斯尼亚语 / Bosnian"),
    ("bg", "保加利亚语 / Bulgarian"),
    ("ca", "加泰罗尼亚语 / Catalan"),
    ("hr", "克罗地亚语 / Croatian"),
    ("cs", "捷克语 / Czech"),
    ("da", "丹麦语 / Danish"),
    ("nl", "荷兰语 / Dutch"),
    ("et", "爱沙尼亚语 / Estonian"),
    ("fi", "芬兰语 / Finnish"),
    ("fr", "法语 / French"),
    ("gl", "加利西亚语 / Galician"),
    ("de", "德语 / German"),
    ("el", "希腊语 / Greek"),
    ("gu", "古吉拉特语 / Gujarati"),
    ("he", "希伯来语 / Hebrew"),
    ("hi", "印地语 / Hindi"),
    ("hu", "匈牙利语 / Hungarian"),
    ("id", "印尼语 / Indonesian"),
    ("it", "意大利语 / Italian"),
    ("kn", "卡纳达语 / Kannada"),
    ("kk", "哈萨克语 / Kazakh"),
    ("lv", "拉脱维亚语 / Latvian"),
    ("lt", "立陶宛语 / Lithuanian"),
    ("mk", "马其顿语 / Macedonian"),
    ("ms", "马来语 / Malay"),
    ("ml", "马拉雅拉姆语 / Malayalam"),
    ("mr", "马拉地语 / Marathi"),
    ("no", "挪威语 / Norwegian"),
    ("fa", "波斯语 / Persian"),
    ("pl", "波兰语 / Polish"),
    ("pt", "葡萄牙语 / Portuguese"),
    ("pa", "旁遮普语 / Punjabi"),
    ("ro", "罗马尼亚语 / Romanian"),
    ("ru", "俄语 / Russian"),
    ("sr", "塞尔维亚语 / Serbian"),
    ("sk", "斯洛伐克语 / Slovak"),
    ("sl", "斯洛文尼亚语 / Slovenian"),
    ("es", "西班牙语 / Spanish"),
    ("sw", "斯瓦希里语 / Swahili"),
    ("sv", "瑞典语 / Swedish"),
    ("tl", "菲律宾语 / Tagalog"),
    ("ta", "泰米尔语 / Tamil"),
    ("te", "泰卢固语 / Telugu"),
    ("th", "泰语 / Thai"),
    ("tr", "土耳其语 / Turkish"),
    ("uk", "乌克兰语 / Ukrainian"),
    ("ur", "乌尔都语 / Urdu"),
    ("vi", "越南语 / Vietnamese"),
    ("cy", "威尔士语 / Welsh"),
)

# Soniox 60 种里的常用语言（GUI 默认只显示这些；开关打开后显示全部）
SONIOX_COMMON_LANGUAGES: Final[tuple[str, ...]] = (
    "zh", "en", "ja", "ko", "fr", "de", "es", "ru",
)

# 豆包 audio.language 显式支持的语种（官方文档）；中文与粤语不传 language
# 即自动识别（还覆盖上海话、闽南语、四川、陕西等方言），因此映射为空。
# https://www.volcengine.com/docs/6561/1354868
DOUBAO_LANGUAGES: Final[tuple[tuple[str, str], ...]] = (
    ("", "自动识别"),
    ("zh", "中文 / Mandarin"),
    ("yue", "粤语 / Cantonese"),
    ("en", "英语 / English"),
    ("ja", "日语 / Japanese"),
    ("ko", "韩语 / Korean"),
    ("de", "德语 / German"),
    ("fr", "法语 / French"),
    ("es", "西班牙语 / Spanish"),
    ("pt", "葡萄牙语 / Portuguese"),
    ("ar", "阿拉伯语 / Arabic"),
    ("id", "印尼语 / Indonesian"),
    ("ms", "马来语 / Malay"),
    ("th", "泰语 / Thai"),
    ("fil", "菲律宾语 / Filipino"),
)

DOUBAO_COMMON_LANGUAGES: Final[tuple[str, ...]] = (
    "", "zh", "yue", "en", "ja", "ko",
)

DOUBAO_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="volc.seedasr.auc",
        label="豆包录音文件识别 2.0（Seed-ASR）",
        env_key="VOLC_API_KEY",
        note="支持说话人分离与即时热词；2.0 准确率更高。",
        supports_speaker=True,
        languages=DOUBAO_LANGUAGES,
    ),
)

# MOSS（模思智能开放平台）云端转写：moss-transcribe-1.0 只回纯文本、没有
# 时间戳，对字幕工程无用，不接入；这里只提供带说话人分段的 diarize-pro。
# 模型自动识别语言（50+ 语种），接口不接受语言参数，故 supports_language=False。
MOSS_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="moss-transcribe-diarize-pro",
        label="MOSS 转写说话人分离（Pro）",
        env_key="MOSS_API_KEY",
        # 与本地 MOSS 引擎同一输出契约：仅段级时间码，MAW 不伪造 items；
        # 超长句段按标点/字数设置二次拆分（插值切点吸附能量谷），需要精确
        # 字词时间码时用对齐模型补齐。
        note="多人转写与说话人分离；超长句段按断句设置自动拆分，字词时间码可用对齐模型补齐。",
        price_note="MOSS 参考价：说话人分离转写促销价 ¥1.20 / 小时（原价 ¥2 / 小时）",
        supports_speaker=True,
        supports_keywords=True,
        languages=(),
    ),
)

QWEN_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id=QWEN_AUDIO_MODEL_ID,
        label="qwen-audio-3.0-asr（热词 / 上下文）",
        env_key="DASHSCOPE_API_KEY",
        note="支持即时热词、上下文与说话人分离。",
        price_note="阿里云百炼参考价：¥0.00022 / 秒（约 ¥0.792 / 小时）",
        supports_speaker=True,
        supports_context=True,
        supports_hotwords=True,
        supports_vocabulary=True,
        languages=FUNASR_LANGUAGES,
    ),
    ModelConfig(
        id=QWEN_AUDIO_31_MODEL_ID,
        label="qwen-audio-3.1-asr（方言 / 热词 / 上下文）",
        env_key="DASHSCOPE_API_KEY",
        note="支持即时热词、上下文与说话人分离；可选保留方言表达。",
        price_note="阿里云百炼参考价：按 Token 计费，输入 ¥0.8 / 百万 Token、输出 ¥2.7 / 百万 Token",
        supports_speaker=True,
        supports_context=True,
        supports_hotwords=True,
        supports_vocabulary=True,
        supports_keep_dialect=True,
        languages=FUNASR_LANGUAGES,
    ),
    ModelConfig(
        id="fun-asr",
        label="fun-asr（支持说话人）",
        env_key="DASHSCOPE_API_KEY",
        note="支持说话人分离与词级时间戳。",
        price_note="阿里云百炼参考价：¥0.00022 / 秒（约 ¥0.792 / 小时）",
        supports_speaker=True,
        languages=FUNASR_LANGUAGES,
    ),
    ModelConfig(
        id=QWEN3_ASR_MODEL_ID,
        label="qwen3-asr（准确率更高）",
        env_key="DASHSCOPE_API_KEY",
        price_note="阿里云百炼参考价：¥0.00022 / 秒（约 ¥0.792 / 小时）",
        languages=LANGUAGES,
    ),
)

OPENAI_ASR_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="whisper-1",
        label="whisper-1",
        env_key="MAW_OPENAI_ASR_API_KEY",
        note="支持 Prompt 提示词；Whisper 提示词最多 224 tokens。",
        openrouter_note="OpenRouter 参考价：$0.006 / 分钟。",
        price_note="OpenAI 官方参考价：$0.006 / 分钟（约 $0.36 / 小时）",
        supports_prompt=True,
        languages=LANGUAGES,
    ),
    ModelConfig(
        id="gpt-4o-transcribe",
        label="gpt-4o-transcribe",
        env_key="MAW_OPENAI_ASR_API_KEY",
        note="支持 Prompt 提示词。",
        openrouter_note="OpenRouter 参考价：输入 $2.50 / 1M tokens，输出 $10 / 1M tokens",
        price_note="OpenAI 官方参考价：输入 $2.50 / 1M audio tokens，输出 $10 / 1M audio tokens",
        supports_prompt=True,
        languages=LANGUAGES,
    ),
    ModelConfig(
        id="gpt-4o-mini-transcribe",
        label="gpt-4o-mini-transcribe",
        env_key="MAW_OPENAI_ASR_API_KEY",
        note="支持 Prompt 提示词。",
        openrouter_note="OpenRouter 参考价：输入 $1.25 / 1M tokens，输出 $5 / 1M tokens",
        price_note="OpenAI 官方参考价：输入 $1.25 / 1M audio tokens，输出 $5 / 1M audio tokens",
        supports_prompt=True,
        languages=LANGUAGES,
    ),
    ModelConfig(
        id="gpt-transcribe",
        label="gpt-transcribe（支持关键词）",
        env_key="MAW_OPENAI_ASR_API_KEY",
        note="OpenAI 官方推荐的文件转写模型；支持 Prompt 提示词和 Keywords。",
        openrouter_note="OpenRouter 参考价：$0.0045 / 分钟；支持 Prompt、Keywords 和 languages[]。",
        price_note="OpenAI 官方参考价：$0.0045 / 分钟（约 $0.27 / 小时）",
        supports_prompt=True,
        supports_keywords=True,
        languages=LANGUAGES,
    ),
    ModelConfig(
        id="gpt-4o-transcribe-diarize",
        label="gpt-4o-transcribe-diarize（说话人分离）",
        env_key="MAW_OPENAI_ASR_API_KEY",
        note="OpenAI 官方说话人分离模型；返回段级 speaker 与时间戳。",
        openrouter_note="OpenRouter 不支持 diarize；请改用 OpenAI 官方 Base URL。",
        price_note="OpenAI 官方参考价：输入 $2.50 / 1M audio tokens，输出 $10 / 1M audio tokens",
        supports_speaker=True,
        supports_diarization=True,
        languages=LANGUAGES,
    ),
    ModelConfig(
        id="whisper-large-v3-turbo",
        label="whisper-large-v3-turbo（OpenRouter）",
        env_key="MAW_OPENAI_ASR_API_KEY",
        openrouter_note="OpenRouter 参考价：$0.04 / 小时",
        languages=LANGUAGES,
    ),
    ModelConfig(
        id="whisper-large-v3",
        label="whisper-large-v3（OpenRouter）",
        env_key="MAW_OPENAI_ASR_API_KEY",
        openrouter_note="OpenRouter 参考价：$0.0015 / 分钟（约 $0.09 / 小时）",
        languages=LANGUAGES,
    ),
    ModelConfig(
        id=OPENAI_ASR_MODEL_ID,
        label="自定义（Custom）",
        env_key="MAW_OPENAI_ASR_API_KEY",
        note="选择后填写自定义 ASR 模型名。",
        languages=LANGUAGES,
    ),
)

SONIOX_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="stt-async-v6",
        label="Soniox Async STT（v6，上下文）",
        env_key="SONIOX_API_KEY",
        note="当前主力模型；支持提示词、说话人与字词时间码。",
        price_note="Soniox 参考价：异步文件转写约 $0.10 / 小时；按 token 计费，音频输入 $1.50 / 1M，输入文本 $3.50 / 1M。",
        supports_speaker=True,
        supports_context=True,
        languages=SONIOX_LANGUAGES,
    ),
    ModelConfig(
        id="stt-async-v5",
        label="Soniox Async STT（v5，旧版）",
        env_key="SONIOX_API_KEY",
        note="旧版模型，2026-12-15 移除后自动转 v6；支持提示词、说话人与字词时间码。",
        price_note="Soniox 参考价：异步文件转写约 $0.10 / 小时；按 token 计费，音频输入 $1.50 / 1M，输入文本 $3.50 / 1M。",
        supports_speaker=True,
        supports_context=True,
        languages=SONIOX_LANGUAGES,
    ),
)

TENCENT_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="16k_zh_en_2.0",
        label="腾讯云录音文件识别（大模型 2.0）",
        env_key="TENCENT_SECRET_ID",
        note="SecretId 写入此处；SecretKey 请在本机 .env 配置。",
        price_note="腾讯云参考价：录音文件识别大模型 2.0 后付费 ¥0.8 / 小时；60 小时预付包 ¥48。",
        supports_speaker=True,
        languages=LANGUAGES,
    ),
)

LOCAL_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="qwen3-asr-local",
        label="Qwen3-ASR 0.6B（推荐）",
        env_key="",
        note="轻量多语种识别；原生字词级时间码；可复用 Qwen3-ForcedAligner",
        languages=LANGUAGES,
        kind="local",
        engine="qwen-asr",
        model_ref="Qwen/Qwen3-ASR-0.6B",
        required_model_refs=("Qwen/Qwen3-ForcedAligner-0.6B",),
        requires_runtime=("qwen_asr", "torch"),
        supports_word_timestamps=True,
        device_support="cpu_gpu",
        resource_level="medium",
        estimated_size="1.7G+",
    ),
    ModelConfig(
        id="qwen3-asr-1.7b-local",
        label="Qwen3-ASR 1.7B",
        env_key="",
        note="更高识别质量；原生字词级时间码；可复用 Qwen3-ForcedAligner；资源占用更高",
        languages=LANGUAGES,
        kind="local",
        engine="qwen-asr",
        model_ref="Qwen/Qwen3-ASR-1.7B",
        required_model_refs=("Qwen/Qwen3-ForcedAligner-0.6B",),
        requires_runtime=("qwen_asr", "torch"),
        supports_word_timestamps=True,
        device_support="gpu_preferred",
        resource_level="high",
        estimated_size="4G+",
    ),
    ModelConfig(
        id="fun-asr-nano-local",
        label="Fun-ASR-Nano 2512（GPU）",
        env_key="",
        note="LLM-ASR 路线；默认配合 FSMN-VAD，中英日及中文方言，建议使用 CUDA",
        languages=FUN_ASR_NANO_LANGUAGES,
        kind="local",
        engine="funasr",
        model_ref="FunAudioLLM/Fun-ASR-Nano-2512",
        requires_runtime=("funasr", "torchaudio"),
        device_support="gpu_preferred",
        resource_level="high",
        estimated_size="5G+",
        hidden=True,
    ),
    ModelConfig(
        id="funasr-local",
        label="FunASR paraformer-zh",
        env_key="",
        note="中文识别兼容路线；使用 FunASR 上游模型缓存",
        languages=FUNASR_LANGUAGES,
        kind="local",
        engine="funasr",
        model_ref="paraformer-zh",
        requires_runtime=("funasr", "torchaudio"),
        # FunASR model zoo 把 paraformer-zh 解析为这个 ModelScope ID；
        # GUI 不能导入 FunASR，扫描缓存时需要显式的映射。
        cache_refs=("iic/speech_seaco_paraformer_large_asr_nat-zh-cn-16k-common-vocab8404-pytorch",),
        hidden=True,
        device_support="cpu_gpu",
        resource_level="medium",
        estimated_size="2G+",
    ),
    ModelConfig(
        id="sensevoice-small-local",
        label="SenseVoice Small",
        env_key="",
        note="多语种识别；默认配合 FSMN-VAD；CPU/GPU 均可运行；可用对齐模型补齐字词时间码",
        languages=SENSEVOICE_LANGUAGES,
        kind="local",
        engine="funasr",
        model_ref="iic/SenseVoiceSmall",
        requires_runtime=("funasr", "torchaudio"),
        device_support="cpu_gpu",
        resource_level="low",
        estimated_size="1G+",
    ),
    ModelConfig(
        id="moss-transcribe-diarize-local",
        label="MOSS Transcribe-Diarize 0.9B",
        env_key="",
        # 无字词级时间码是 MOSS 输出契约的硬限制；MAW 不伪造 items，也不对
        # 模型段做字数硬切，必须在模型说明里提前告知。
        note="多人转写与说话人分离；仅段级时间码，可用对齐模型补齐字词时间码；建议 GPU",
        supports_speaker=True,
        languages=LANGUAGES,
        kind="local",
        engine="moss",
        model_ref="OpenMOSS-Team/MOSS-Transcribe-Diarize",
        requires_runtime=("moss_transcribe_diarize", "transformers", "torch"),
        device_support="gpu_preferred",
        resource_level="high",
        estimated_size="1.7G+",
    ),
    ModelConfig(
        id="firered-asr2-ctc-local",
        label="FireRedASR2",
        env_key="",
        note="中英及多方言；CPU 可运行；字词时间码；可用 ct-punc 改善标点和断句",
        languages=(
            ("", "自动识别"),
            ("zh", "中文 / Chinese"),
            ("en", "英语 / English"),
        ),
        kind="local",
        engine="firered",
        model_ref="firered-asr2-ctc",
        requires_runtime=("funasr", "sherpa_onnx", "soundfile"),
        supports_word_timestamps=True,
        device_support="cpu",
        resource_level="low",
        estimated_size="2G+",
    ),
    ModelConfig(
        id="whisper-large-v3-local",
        label="Faster-Whisper large-v3（实验）",
        env_key="",
        note="多语种识别；原生词级时间码；CPU/GPU 均可运行；GPU 速度更佳；无说话人分离",
        languages=LANGUAGES,
        kind="local",
        engine="whisper",
        # Hugging Face Hub 上的官方 CTranslate2 转换版；词级时间戳由上游内部处理
        model_ref="Systran/faster-whisper-large-v3",
        requires_runtime=("faster_whisper",),
        supports_word_timestamps=True,
        device_support="cpu_gpu",
        resource_level="high",
        estimated_size="3G+",
    ),
)

# 必剪（B 站非官方免费接口）：仅中文、无语言参数，单文件上限见 maw/bcut.py
BCUT_LANGUAGES: Final[tuple[tuple[str, str], ...]] = (
    ("", "中文（自动识别）"),
)

BCUT_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="bcut-asr",
        label="必剪（免 Key / 仅中文）",
        env_key="",
        note="逐字毫秒时间戳；无需 API Key。",
        languages=BCUT_LANGUAGES,
    ),
)

# DeepSeek 彩蛋占位模型：仅供 UI 展示；后端会直接拦截，不发起任何转写请求。
DEEPSEEK_PLACEHOLDER_MODELS: Final[tuple[ModelConfig, ...]] = (
    ModelConfig(
        id="deepseek-not-an-asr",
        label="DeepSeek ASR 只生成纯文本，不带时间码，真不适合",
        env_key="",
        note="被问太多次了所以专门加上这个说明 _(:з」∠)_",
        languages=(),
    ),
)

PROVIDERS: Final[tuple[ProviderConfig, ...]] = (
    ProviderConfig(
        id="qwen",
        label="阿里云百炼（推荐 / 千问）",
        key_url="https://platform.qianwenai.com/home/",
        key_label="千问AI平台",
        models=QWEN_MODELS,
        regions=REGIONS,
        languages=LANGUAGES,
        supports_speaker=True,
        common_languages=QWEN_COMMON_LANGUAGES,
    ),
    ProviderConfig(
        id="openai",
        label="OpenAI 格式通用接口",
        key_url="https://platform.openai.com/api-keys",
        models=OPENAI_ASR_MODELS,
        regions=(),
        languages=LANGUAGES,
        common_languages=QWEN_COMMON_LANGUAGES,
        note="默认连接 OpenAI 官方服务；OpenRouter 会自动适配预设模型 ID。其他中转站请选择“自定义（Custom）”模型，并填写服务商提供的名称。",
        secondary_key_url=OPENROUTER_ASR_KEY_URL,
    ),
    ProviderConfig(
        id="local",
        label="本地模型（Beta）",
        key_url="",
        models=LOCAL_MODELS,
        regions=(),
        languages=LANGUAGES,
        supports_speaker=False,
        common_languages=QWEN_COMMON_LANGUAGES,
        kind="local",
        requires_api_key=False,
    ),
    ProviderConfig(
        id="doubao",
        label="火山引擎（豆包）",
        key_url="https://console.volcengine.com/speech/new/setting/apikeys",
        models=DOUBAO_MODELS,
        regions=(),
        languages=DOUBAO_LANGUAGES,
        supports_speaker=True,
        common_languages=DOUBAO_COMMON_LANGUAGES,
        divider_before=True,
        note=(
            "媒体会直接上传到火山引擎；单文件需 ≤25MB 且 ≤120 分钟。"
        ),
    ),
    ProviderConfig(
        id="moss",
        label="MOSS（模思智能 / 说话人分离）",
        key_url="https://platform.moss.cn/app/api-keys",
        key_label="MOSS 控制台",
        secondary_key_url="https://create.moss.cn/",
        models=MOSS_MODELS,
        regions=(),
        languages=(),
        supports_speaker=True,
        supports_language=False,
        common_languages=(),
        note=(
            "多人转写向云端服务：媒体会直接上传到 MOSS（模思智能开放平台）；"
            "单次任务需 ≤60 分钟；自动识别语言，不支持指定语言。"
        ),
    ),
    ProviderConfig(
        id="soniox",
        label="Soniox STT（海外 / 小语种）",
        key_url="https://console.soniox.com",
        models=SONIOX_MODELS,
        regions=(),
        languages=SONIOX_LANGUAGES,
        supports_speaker=True,
        multi_language=True,
        common_languages=SONIOX_COMMON_LANGUAGES,
    ),
    ProviderConfig(
        id="tencent",
        label="腾讯云录音文件识别",
        key_url="https://console.cloud.tencent.com/tokenhub/apikey",
        models=TENCENT_MODELS,
        regions=(),
        languages=LANGUAGES,
        common_languages=QWEN_COMMON_LANGUAGES,
        note="需要 TENCENT_SECRET_ID 与 TENCENT_SECRET_KEY；大于 5MB 的媒体请使用 COS URL",
        hidden=True,
    ),
    # 实验性供应商，置底展示：非官方接口，风险与上限见 note 与 maw/bcut.py
    ProviderConfig(
        id="bcut",
        label="必剪（非官方 / 免费 / 实验性）",
        key_url="https://github.com/SocialSisterYi/bcut-asr",
        models=BCUT_MODELS,
        regions=(),
        languages=BCUT_LANGUAGES,
        requires_api_key=False,
        supports_language=False,
        note=(
            "非官方免费接口：无需 API Key，仅支持中文，单文件上限 2 小时；"
            "接口可能随时变更、失效或触发限流，请勿高频调用。"
            "重要或批量任务建议使用上方正式供应商。"
        ),
    ),
    # 彩蛋占位：DeepSeek 已上线 ASR（2026-11），但只返回纯文本（无时间码、
    # 单次 ≤2 分钟），无法生成字幕，不接入转写；仅提示用户去后处理翻译使用。
    # 与必剪之间不再加分隔线：两项紧挨着更符合「非转写/实验性入口」的分组直觉。
    ProviderConfig(
        id="deepseek",
        label="DeepSeek（？）",
        key_url="https://platform.deepseek.com/api_keys",
        models=DEEPSEEK_PLACEHOLDER_MODELS,
        regions=(),
        languages=(),
        requires_api_key=False,
        supports_language=False,
        note=(
            "🐳 蓝色大肥鱼上线了语音识别，但只回纯文本：没有时间码、"
            "单次最长 2 分钟，做不了字幕！\n"
            "不过你可以在「AI处理」中使用它来翻译啥的。"
        ),
    ),
)

MODELS: Final[tuple[ModelConfig, ...]] = PROVIDERS[0].models
LEGACY_MODELS: Final[tuple[ModelConfig, ...]] = tuple(model for model in QWEN_MODELS if model.id == QWEN3_ASR_MODEL_ID)


def load_env(path: Path = DEFAULT_ENV_PATH) -> dict[str, str]:
    values: dict[str, str] = {}
    try:
        lines = Path(path).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return values
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


# 断句与标点偏好（Launcher「设置 → 断句与标点」）：单 JSON 键存储（先例
# MAW_GUI_LOCAL_MODEL_PATHS），值为 trim 后字符串；空串或缺键表示跟随模型默认。
SEGMENTATION_PREFS_KEY: Final = "MAW_GUI_SEGMENTATION"
SEGMENTATION_FIELDS: Final[tuple[str, str, str, str, str]] = (
    "gapSplit",
    "minLen",
    "maxLen",
    "minWords",
    "maxWords",
)


def segmentation_prefs(path: Path = DEFAULT_ENV_PATH, environ: Mapping[str, str] | None = None) -> dict[str, str]:
    """Read stored segmentation preferences; missing, corrupt or alien content falls back to defaults."""
    file_values = load_env(path)
    env = environ or os.environ
    raw = env.get(SEGMENTATION_PREFS_KEY) or file_values.get(SEGMENTATION_PREFS_KEY, "")
    try:
        parsed = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {
        key: value.strip()
        for key, value in parsed.items()
        if key in SEGMENTATION_FIELDS and isinstance(value, str) and value.strip()
    }


def normalize_zoom_percent(value: object) -> int:
    try:
        parsed = float(str(value))
    except (TypeError, ValueError):
        return 100
    if not parsed == parsed or parsed in (float("inf"), float("-inf")):
        return 100
    return min(150, max(80, round(parsed / 5) * 5))


def _env_bool(value: str, default: bool = False) -> bool:
    """解析 .env 布尔键；空值或非法值时返回传入的默认值。"""
    normalized = value.strip().lower()
    if normalized in ("1", "true", "yes", "on"):
        return True
    if normalized in ("0", "false", "no", "off"):
        return False
    if not normalized:
        return default
    return default


# Native WebView bridge methods run on separate threads. Keep each read/merge/write
# together, not the remote credential checks which can take seconds.
_ENV_WRITE_LOCK = threading.Lock()


def save_env(path: Path, updates: Mapping[str, str]) -> None:
    with _ENV_WRITE_LOCK:
        _merge_env(path, updates)


def _preserve_env_permissions(target: Path, temporary: Path) -> None:
    if not target.exists():
        return
    if os.name != "nt":
        # mkstemp is owner-only. Never grant a right the owner did not have.
        mode = target.stat().st_mode & 0o600
        if not mode & 0o200:
            raise PermissionError("Read-only configuration")
        temporary.chmod(mode)
        return

    # Windows chmod only toggles read-only. Copy the existing DACL before
    # writing credentials, including protection from parent ACL inheritance.
    import ctypes
    from ctypes import wintypes

    security = ctypes.WinDLL("advapi32", use_last_error=True)
    dacl = 0x00000004
    size = wintypes.DWORD()
    security.GetFileSecurityW(str(target), dacl, None, 0, ctypes.byref(size))
    if not size.value:
        raise ctypes.WinError(ctypes.get_last_error())
    descriptor = ctypes.create_string_buffer(size.value)
    if not security.GetFileSecurityW(str(target), dacl, descriptor, size.value, ctypes.byref(size)):
        raise ctypes.WinError(ctypes.get_last_error())
    control, revision = wintypes.WORD(), wintypes.DWORD()
    if not security.GetSecurityDescriptorControl(descriptor, ctypes.byref(control), ctypes.byref(revision)):
        raise ctypes.WinError(ctypes.get_last_error())
    if control.value & 0x1000:  # SE_DACL_PROTECTED
        dacl |= 0x80000000  # PROTECTED_DACL_SECURITY_INFORMATION
    if not security.SetFileSecurityW(str(temporary), dacl, descriptor):
        raise ctypes.WinError(ctypes.get_last_error())


def _merge_env(path: Path, updates: Mapping[str, str]) -> None:
    for key, value in updates.items():
        if "\x00" in value or (value and value.splitlines() != [value]):
            raise ValueError(f"{key}: value must not contain control characters")
    target = Path(path).resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    text = _initial_env_text(target)
    lines = text.splitlines()
    seen: set[str] = set()
    output: list[str] = []
    for line in lines:
        key = _env_key(line)
        if key is not None and key in updates:
            output.append(f"{key}={updates[key]}")
            seen.add(key)
        else:
            output.append(line)
    for key, value in updates.items():
        if key not in seen:
            output.append(f"{key}={value}")
    fd, name = tempfile.mkstemp(dir=target.parent, prefix=f".{target.name}.", suffix=".tmp")
    temporary = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as stream:
            _preserve_env_permissions(target, temporary)
            stream.write("\n".join(output).rstrip("\n") + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def effective_config(path: Path = DEFAULT_ENV_PATH, environ: Mapping[str, str] | None = None) -> EffectiveConfig:
    file_values = load_env(path)
    env = environ or os.environ

    def pick(key: str, default: str = "") -> str:
        return env.get(key) or file_values.get(key, default)

    def pick_optional(key: str) -> str | None:
        if key in env:
            return env[key]
        if key in file_values:
            return file_values[key]
        return None

    segmentation = segmentation_prefs(path, env)
    startup_page = pick("MAW_GUI_STARTUP_PAGE")

    return EffectiveConfig(
        api_key=pick(MODELS[0].env_key),
        region=pick("DASHSCOPE_REGION", "beijing").lower() or "beijing",
        workspace_id=pick("DASHSCOPE_WORKSPACE_ID"),
        language=pick("DASHSCOPE_DEFAULT_LANGUAGE"),
        gui_lang=_gui_language(pick("MAW_GUI_LANG", "")),
        sticker_dir=pick("STICKER_DIR"),
        show_rare_langs=pick("MAW_GUI_SHOW_RARE_LANGS").strip().lower() in ("1", "true", "yes", "on"),
        output_subfolder=_env_bool(pick("MAW_GUI_OUTPUT_SUBFOLDER"), default=True),
        per_video_subfolder=_env_bool(pick("MAW_GUI_PER_VIDEO_SUBFOLDER")),
        attach_model_name=_env_bool(pick("MAW_GUI_ATTACH_MODEL_NAME"), default=False),
        last_model=pick_optional("MAW_GUI_LAST_MODEL"),
        last_language=pick_optional("MAW_GUI_LAST_LANGUAGE"),
        model_cache_root=pick("MAW_MODEL_CACHE_ROOT").strip(),
        zoom_percent=normalize_zoom_percent(pick("MAW_GUI_ZOOM_PERCENT", "100")),
        theme=_gui_theme(pick_optional("MAW_GUI_THEME")),
        window_style=window_style(pick_optional("MAW_GUI_WINDOW_STYLE")),
        startup_page=startup_page if startup_page in LAUNCHER_STARTUP_PAGES else "transcribe",
        notify_on_complete=_env_bool(pick("MAW_GUI_NOTIFY_ON_COMPLETE"), default=False),
        auto_check_updates=_env_bool(pick("MAW_GUI_AUTO_CHECK_UPDATES"), default=True),
        include_beta_updates=_env_bool(pick("MAW_GUI_INCLUDE_BETA_UPDATES")),
        gap_split=segmentation.get("gapSplit", ""),
        min_len=segmentation.get("minLen", ""),
        max_len=segmentation.get("maxLen", ""),
        min_words=segmentation.get("minWords", ""),
        max_words=segmentation.get("maxWords", ""),
    )


def model_by_label(label: str) -> ModelConfig:
    for provider in PROVIDERS:
        for model in provider.models:
            if label == model.label or label == model.id:
                return model
    return MODELS[0]


def provider_by_id(provider_id: str) -> ProviderConfig:
    for provider in PROVIDERS:
        if provider.id == provider_id:
            return provider
    return PROVIDERS[0]


def provider_for_model(model_id: str) -> ProviderConfig:
    for provider in PROVIDERS:
        if any(model.id == model_id for model in provider.models):
            return provider
    return PROVIDERS[0]


def api_key_for_provider(provider_id: str, path: Path = DEFAULT_ENV_PATH, environ: Mapping[str, str] | None = None) -> str:
    """按供应商读取 API Key（系统环境变量优先，其次 .env）。"""
    provider = provider_by_id(provider_id)
    if not provider.requires_api_key:
        return ""
    if not provider.models:
        return ""
    env_key = provider.models[0].env_key
    env = environ if environ is not None else os.environ
    return str(env.get(env_key) or "").strip() or load_env(path).get(env_key, "").strip()


def region_label(region_id: str) -> str:
    for value, label in REGIONS:
        if value == region_id:
            return label
    return REGIONS[0][1]


def language_label(language_id: str) -> str:
    for value, label in LANGUAGES:
        if value == language_id:
            return label
    return LANGUAGES[0][1]


def value_from_label(options: tuple[tuple[str, str], ...], label: str) -> str:
    for value, option_label in options:
        if label == option_label or label == value:
            return value
    return options[0][0]


def masked_secret(secret: str) -> str:
    value = secret.strip()
    if not value:
        return ""
    if len(value) <= 4:
        return "…" + value
    return f"{value[:3]}…{value[-4:]}"


def _initial_env_text(path: Path) -> str:
    if path.exists():
        return path.read_text(encoding="utf-8")
    example = path.with_name(".env.example")
    if example.exists():
        return example.read_text(encoding="utf-8")
    if EXAMPLE_ENV_PATH.exists():
        return EXAMPLE_ENV_PATH.read_text(encoding="utf-8")
    return ""


def _env_key(line: str) -> str | None:
    stripped = line.strip()
    if not stripped or stripped.startswith("#") or "=" not in stripped:
        return None
    key, _value = stripped.split("=", 1)
    return key.strip()


def _gui_language(value: str) -> str:
    # Unset (legacy) and explicitly selected system mode are distinct.
    return normalize_ui_preference(value) or ""


def window_style(value: str | None) -> str:
    if sys.platform in ("win32", "darwin") and value in ("native", "integrated"):
        return value
    return "integrated" if sys.platform == "win32" and not value else "native"


def _gui_theme(value: str | None) -> str | None:
    if value is None or not value.strip():
        return None
    normalized = value.strip().lower()
    return normalized if normalized in {"light", "dark", "system"} else "system"
