---
layout: "../../layouts/DocLayout.astro"
title: "ASR 服务与配置"
description: "服务商选择、API Key、费用和隐私边界。"
source: "docs/user/PROVIDERS.md"
---

<!-- Generated from docs/user/PROVIDERS.md. Run pnpm run sync:docs to refresh. -->

MAW 不托管转写服务。云端方式把音频直接交给所选服务商，本地方式在本机推理。以下描述 MAW 当前适配范围；服务可用性、额度和限制以账户控制台为准。

## 配置速查

| 方式 | 本机配置字段 | MAW 中的入口与边界 |
| --- | --- | --- |
| 阿里云 Qwen / Fun-ASR | `DASHSCOPE_API_KEY` | 默认 Qwen-Audio 3.0；可选 3.1、Qwen3-ASR、Fun-ASR。模型间的热词、上下文与说话人能力不同。 |
| Soniox | `SONIOX_API_KEY` | 多语言、说话人和结构化 context。 |
| 豆包（火山引擎） | `VOLC_API_KEY` | 单 Key；支持热词、说话人，使用压缩音频 Base64 提交。 |
| MOSS（模思智能） | `MOSS_API_KEY` | 说话人分离转写（Pro）；Keyterms 热词、自动识别语言，异步任务 ≤60 分钟。 |
| 腾讯云录音文件识别 | `TENCENT_SECRET_ID`、`TENCENT_SECRET_KEY` | 默认 `16k_zh_en_2.0`；大文件使用公网 / COS URL。 |
| OpenAI 兼容 ASR | `MAW_OPENAI_ASR_API_KEY`、`MAW_OPENAI_ASR_BASE_URL`、`MAW_OPENAI_ASR_MODEL` | multipart 转写接口，必须返回字幕时间戳；默认地址 `https://api.openai.com/v1`，默认模型 `whisper-1`。 |
| 必剪 | 无需 Key | 实验性非公开接口，仅用于中文体验，可能限流或失效。 |
| 本地模型 | 无需云端 Key | 实验入口，需独立运行环境与权重，见 [LOCAL_ASR](../local-asr/)。 |

## 保存与读取配置

在 Launcher 选择服务并保存配置，或从 `.env.example` 创建自己的 `.env`。Key 只存本机，不写工程，不应出现在命令行、日志、截图或对话中。

- Windows 安装版和 macOS 应用从 2.0 的用户数据目录读取 `.env`，不沿用 1.x 的密钥文件。
- Windows 便携版优先使用可执行文件旁已有的 `.env`，否则使用 2.0 用户数据目录下的 `.env`。源码运行默认使用仓库根目录下的 `.env`。
- 2.0 的用户数据目录在 Windows 为 `%LOCALAPPDATA%/MAW-Starlight`，在 macOS 为 `~/Library/Application Support/MAW-Starlight`，在 Linux 为 `$XDG_DATA_HOME/MAW-Starlight`（未设置时为 `~/.local/share/MAW-Starlight`）。
- 源码和便携版可通过 `MAW_ENV_FILE`、`MAW_APP_DATA_ROOT` 分别指定密钥文件和用户数据目录。Windows 安装版和 macOS 应用忽略这两项设置。
- 环境变量优先于 `.env`。修改文件却不生效时，检查是否有同名环境变量覆盖。

获取密钥：[阿里云百炼](https://platform.qianwenai.com/home/)、[Soniox Console](https://console.soniox.com)、[火山引擎 API Key](https://console.volcengine.com/speech/new/setting/apikeys)、[腾讯云密钥管理](https://console.cloud.tencent.com/tokenhub/apikey)、[OpenAI Platform](https://platform.openai.com/api-keys)、[OpenRouter](https://openrouter.ai/keys)、[MOSS 开放平台](https://platform.moss.cn/app/api-keys)。

## 阿里云：地域、模型与提示

Qwen 与 Fun-ASR 共用 Key。北京默认 `DASHSCOPE_REGION=beijing`，Workspace ID 可选；新加坡设为 `singapore` 并填写 `DASHSCOPE_WORKSPACE_ID`。Key、地域和业务空间必须匹配。Launcher 的 AI 模型配置提供对应设置。

在转写的 Key 输入框旁点「测试并保存」，Launcher 会为当前选中的百炼模型申请一次临时上传凭证。它不上传文件、不启动转写；只有拿到凭证才写入本机配置，失败保留原配置。普通「保存」不联网检查。

拿到凭证说明当前 Key 能通过这一步验证，不保证正式任务一定有权限或额度。若百炼返回 Key、地域或工作空间、模型权限、欠费、配额等信息，Launcher 会给出相应处理建议。具体以[百炼错误码](https://help.aliyun.com/zh/model-studio/error-code)、[地域与可用模型](https://help.aliyun.com/zh/model-studio/regions/)和账户控制台为准。

| 模型 | 当前 MAW 适配 |
| --- | --- |
| `qwen-audio-3.0-asr-flash-filetrans` | 默认；即时热词、上下文和说话人分离。 |
| `qwen-audio-3.1-asr-flash-filetrans` | 同类增强设置，另支持保留方言表达。 |
| `qwen3-asr-flash-filetrans` | 字词时间码；不支持通用说话人开关。 |
| `fun-asr` | 字词时间码和说话人分离；词表配置独立于 Qwen-Audio。 |

上下文提供背景或前文，即时热词提供短术语，二者可以同时使用。Qwen-Audio context 最多发送 400 字符；热词文件支持每行一个词或 `词: 权重`。CLI 权重支持 1–5 或 50，单词条可以覆盖全局权重；不符合限制的词条会提示并忽略。预编译词表必须为目标模型创建，Launcher 不提供词表 ID 输入，底层 CLI / `.env` 仍支持。

参数和示例集中在 [CLI](../cli/)，权限或地域报错看 [FAQ](../faq/)。

## 「测试并保存」检查什么？

Launcher 的两个 API Key 输入框（转写和全局设置中的 AI 后处理）右侧都有「测试并保存」和原来的「保存」。测试失败不替换原配置。不会把服务商原始 ASR 错误正文回显到界面，提示中有处理建议和文档入口。

| 转写服务 | 测试范围 |
| --- | --- |
| 百炼 Qwen / Fun-ASR | 申请临时上传凭证，不上传媒体，不转写。 |
| [Soniox](https://docs.soniox.com/api-reference/stt/get_models)、[MOSS](https://platform.moss.cn/docs/reference/models/)、OpenAI 官方 | 用 Key 读取模型列表，检查所选模型是否在列。查询权限不等于转写权限。 |
| [OpenRouter](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key) | 调用当前 Key 信息接口，不用公开的模型目录冒充鉴权。成功不验证所选模型的转写权限。 |
| [豆包](https://docs.volcengine.com/docs/doubao-voice/task-submission-http-1?lang=zh)、其他 OpenAI 兼容 ASR | 单独确认后才向界面显示的服务发送一秒合成静音，可能按服务商最低单位计费。不读取工程或用户媒体，不重试；豆包只确认任务被接收。取消不请求、不保存。 |
| 本地 ASR、必剪、DeepSeek ASR 占位 | 无 Key 输入，不显示密钥按钮。腾讯双凭据当前仅 CLI 支持，不是 Launcher 的可选项。 |

AI 后处理（DeepSeek、智谱、百炼和三个自定义槽位）的测试向所选模型发送一句固定文本，不含字幕或文稿，云端可能计费。需要服务返回有效的对话响应才保存；HTML 登录页或返回错误对象不会被当作成功。

余额、模型权限或限流提示只根据本次请求明确返回的信息判断；仅收到模糊的拒绝响应时，不会断言密钥错误。

## 其他云端服务

### Soniox

语言提示可用 `zh,en` 等逗号分隔值。context 分为 `general`、`text`、`terms`、`translation_terms`，Launcher 提供文本输入，公开 CLI 用 `--soniox-context-json`。转写结束后程序尝试删除云端文件与转写记录；删除动作不能代替服务商的数据政策。

默认模型为 `stt-async-v6`（2026-11 新增）；旧版 `stt-async-v5` 仍可在 Launcher 下拉框和 `SONIOX_MODEL` / `--model` 中选用，官方将在 2026-12-15 移除它并自动转接到 v6，接口无变化。v6 把价格、编号等写成口语原样（如 `15 dollars and 20 cents`），不再自动补 `$15.20` 这类格式。

### 豆包

模型通过 `VOLC_ASR_RESOURCE_ID` 或 CLI `--model` 指定，默认 `volc.seedasr.auc`。MAW 提取 Ogg / Opus 单声道压缩音频后提交；当前通道按 25 MB / 120 分钟限制处理，未接入 Files API 大文件通道。使用 `--hotword` 添加术语；该入口不接受 Qwen 的地域、词表 ID 或 file-url 参数。

### MOSS（模思智能）

模型固定为 `moss-transcribe-diarize-pro`（`MOSS_MODEL` 或 CLI `--model` 可覆盖），说话人分离是模型固有输出，`speaker` 标签直接写入工程。标准转写模型 `moss-transcribe-1.0` 只返回纯文本、没有时间码，未接入。

MAW 提取 Ogg / Opus 单声道压缩音频后经异步任务提交（`async=true` + 轮询），单次任务需 ≤60 分钟；模型自动识别语言，不支持指定语言。热词用 Keyterms（Launcher「热词（Keyterms）」每行一个，CLI `--keyterm`，公开 CLI `--hotword` 等价）：最多 20 个、每个 ≤30 字符。该入口不接受 Qwen 的地域、词表 ID 或 file-url 参数。

模型只返回段级时间码：超长句段会按断句设置（标点 / 最大字数）自动二次拆分，段内切点为文本占比插值并吸附语音能量谷，可在编辑器微调；MAW 不伪造字词级 `items`，需要精确字词时间码时在 Launcher 用对齐模型补齐。

API Key 在 [MOSS 控制台](https://platform.moss.cn/app/api-keys) 获取；新用户可在 [MOSS Create](https://create.moss.cn/) 领取免费积分（Launcher 的 Key 输入框下方有直达链接）。

### 腾讯云

本地直传通道按 5 MB 限制处理，较大输入需先提供公网 / COS URL，并使用 `--file-url`。字词时间码映射为工程 `items`；支持的引擎可以通过 `--speaker` 请求匿名说话人标签。

### OpenAI 兼容接口

Base URL 可填写根地址、`/v1` 地址或完整 `/audio/transcriptions` 地址。服务必须接受 multipart 请求，普通模式返回 `segments` 或 `words` 的 `start/end`；仅返回 `text` 的接口会被拒绝。

Launcher 为 OpenRouter 的内置模型自动补完整 `openai/...` ID，公开 CLI 不猜测前缀。其他兼容服务请选自定义模型并填写其实际 ID。Launcher 的模型列表表示程序已有适配，不保证每个账户或中转站都提供对应服务。

Prompt、Keywords 和 diarized JSON 按模型能力使用。Launcher 与底层 `python -m maw.asr.openai` 模块命令提供这些增强入口，公开 `MAW-Starlight-Portable.exe` CLI 当前仅提供基础兼容转写参数；不要把底层模块命令参数直接传给它。说话人模式不能与 Prompt / Keywords 混用。

## 费用与数据政策

价格、免费额度、计费单位和数据保留会变化。Launcher 的参考价与日志估算用于初步判断，不代表实际账单；本文不重复保存固定价格表。

请查当前官方说明：[阿里云定价](https://help.aliyun.com/zh/model-studio/model-pricing)、[Soniox 定价](https://soniox.com/pricing)、[火山引擎控制台](https://console.volcengine.com/speech/new/experience/asr)、[腾讯云计费](https://cloud.tencent.com/document/product/1093/35686)、[OpenAI 定价](https://openai.com/api/pricing/)、[OpenRouter 模型目录](https://openrouter.ai/models)、[MOSS 开放平台定价](https://platform.moss.cn/app/pricing)。本地推理不产生云端转写费，但需要下载、存储与计算资源。

编辑和保存默认在本机。LLM 后处理发送临时 cue ID 与字幕文字，AI 整理另发送文稿文字，不发送媒体、时间码或路径；协议见 [LLM_POSTPROCESS_PROTOCOL](../llm-postprocess/)。使用云端服务前应确认该服务的数据保留和训练使用政策。
