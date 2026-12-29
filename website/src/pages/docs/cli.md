---
layout: "../../layouts/DocLayout.astro"
title: "命令行 CLI"
description: "Release 包的转写参数、Server 管理、退出码和自动化调用模板。"
source: "docs/user/CLI.md"
---

<!-- Generated from docs/user/CLI.md. Run pnpm run sync:docs to refresh. -->

以下示例使用 2.0 Windows 便携版的 `MAW-Starlight-Portable.exe`。使用 Windows 安装版时替换为 `MAW-Starlight.exe`，源码运行时替换为 `uv run --no-sync python maw_gui.py`。下面的 Windows 示例使用 PowerShell，其他系统请使用实际的可执行文件路径。

先运行 `--help` 确认所用版本支持的参数。帮助不会调用 ASR。配置字段与 `.env` 位置统一见 [服务商配置](../providers/)。

## 入口与输出

| 入口 | 行为 |
| --- | --- |
| 无参数 | 启动 Launcher。 |
| `-dbg` / `--debug`，且无转写参数 | 启动 Launcher 调试。 |
| `-dt` / `--devtools` | 启动 Launcher 并打开 DevTools。 |
| `-i INPUT` | 转写，默认生成 SRT 与 `.mosp`。 |
| `--burn SUBTITLE -i MEDIA` | 把字幕烧录进视频，输出 `<原名>.压字幕.mp4`；跳过 ASR。 |
| `--align-script SCRIPT -i MEDIA` | 文稿与录音直接生成 SRT 与字词时间码工程，跳过 ASR；详见[使用指南](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/user/SCRIPT_DRIVEN_ALIGNMENT.md)。 |
| `--align-script SCRIPT -i MEDIA --alignment-check` | 无需模型，先检查输入 / 音轨与分块；输出 JSON，不生成字幕。 |
| `--compare FILE [FILE ...]` | 在同一个转写对比窗口预载最多 10 份本地字幕或工程。 |
| `--inspect-subtitles FILE` | 检查 SRT / MOSP / JSON，输出结构摘要，不打开界面或写文件（2.0）。 |
| `--shift-subtitles FILE --offset-ms MS` | 整份 SRT / v2 MOSP 字幕平移；预检或另存新文件（2.0）。 |
| `--upgrade-project FILE` | 显式转换 v1 / v1.5 MOSP 为 v2；预检或另存新文件（2.0）。 |
| `--server` / `--stop-server` | 启动或停止本机编辑器。 |
| `--mcp` | 由本机 MCP 客户端通过 stdio 启动，连接已启用配对的编辑器。见[用户 MCP 指南](#maw-mcp)。 |

公开 CLI 只选择云端供应商和实验性必剪；本地 ASR 使用独立模块命令，见 [LOCAL_ASR](../local-asr/)。`--transcribe*`、`--serve` 是内部兼容入口，不用于新自动化。

```powershell
.\MAW-Starlight-Portable.exe --help
.\MAW-Starlight-Portable.exe -i "D:\Videos\clip.mp4" -o "D:\Output\clip.srt" -ll 2m
```

- `-o SRT [MOSP]` 最多接受两个路径；只给 SRT 时生成同名 `.mosp`。
- `--mosp PATH` 可单独指定工程位置，与 `-o` 的第二个路径互斥。
- 未给 `-o` 时按媒体、供应商与模型命名；自动化应显式指定路径。
- 输出父目录会创建。不要假设所有入口都有 Launcher 的防覆盖规则，应使用新的输出路径。
- 默认不生成 HTML；1.x 的 `--html` 可额外生成 `.edit.html`，2.0（含预发布版）起该参数在转写前报退役错误，改用 `--server`；`--json` 是历史兼容参数，公开 CLI 已默认生成工程。

`-ll 2m` 只处理前两分钟；完整转写时移除该参数。不要默默截断用户要求的完整媒体。

## 直接打开转写对比

```powershell
.\MAW-Starlight-Portable.exe --compare "before.mosp" "after.srt"
```

按参数顺序载入最多 10 份 `.mosp`、`.srt` 或字幕工程 `.json`，不修改输入或调用转写服务。关闭对比窗口后，命令退出；这不是双文件「时间码对比」或机器可读差异接口。

## 本地字幕检查与批量时间平移

以下本地字幕文件命令面向 2.0。每次处理一个文件；批量平移指该文件里的所有字幕，不是一次传多份文件。不用模型或 API Key。

```powershell
.\MAW-Starlight-Portable.exe --inspect-subtitles "cut.mosp"
.\MAW-Starlight-Portable.exe --shift-subtitles "cut.mosp" --offset-ms -250 --dry-run
.\MAW-Starlight-Portable.exe --shift-subtitles "cut.mosp" --offset-ms -250 -o "cut.earlier.mosp"
.\MAW-Starlight-Portable.exe --shift-subtitles "captions.srt" --offset-ms 500 -o "captions.later.srt"
```

- 毫秒偏移是整数。正值让字幕变晚，负值提前。不剪掉超界字幕，不改写原文件。除预检外，只接受一个新输出路径，目录须已存在；不覆盖其他文件。
- UTF-8 SRT 保留正文、序号、行尾、BOM（若有）和时间行后面的定位参数。检测到疑似缺少分隔空行导致的歧义时间行时会报错，不会只平移部分字幕。
- MOSP 移动所有主、副、叠加字幕及字词码，保持绑定的相对偏移；标记和空隙决定仍在原来的源媒体时间。另存到其他目录时会为适用的相对媒体引用保留关联。不会读取媒体探测时长，仅当工程已有正整数 `media_metadata.duration_ms` 时使用该值检查结束时间；没有这个字段的常见工程不检查媒体尾部。
- 检查命令能读取可验证的旧工程；平移只支持原生 v2 毫秒模式工程。旧工程请先转换，帧模式请在编辑器处理。负时间、超出已知媒体时长和不合法工程均失败，不发布部分结果。
- 成功时 stdout 是一个 JSON 对象，含 `operation`（`inspect` / `shift`）、`format`（`srt` / `mosp`）、`written` 和 `tracks`。轨道条目含 `role`、`enabled`、`cues`、`cues_with_timed_items`、`first_start_ms`、`last_end_ms`；空轨的时间范围为 `null`。工程额外有 `schema` 与轨道 `id`；平移另有 `offset_ms`，范围表示平移后的结果。不输出字幕原文。错误在 stderr：1 表示数据或文件失败，2 表示用法错误。

## 将旧 MOSP 显式转换到 v2

```powershell
.\MAW-Starlight-Portable.exe --upgrade-project "old.mosp" --dry-run
.\MAW-Starlight-Portable.exe --upgrade-project "old.mosp" -o "converted.mosp"
```

- 接受 v1、v1.5 以及未标注 schema 的旧 MOSP/JSON；拒绝已是 v2 或未知格式。在 2.0 CLI 中运行，不是 1.x 更新，也不会在检查工程时自动写回。
- 使用与编辑器相同的 v2 迁移规则，转换旧轨道、绑定和分组，补齐缺少的身份或设置。默认不修补时间码；无法无歧义地保持正文、句界、字词码和绑定时拒绝转换，并保留输入。
- 预检不写文件，判断输入可否转换；不预检目标目录。两种模式的成功 JSON 均含 `operation: "upgrade"`、`source_schema`、目标 `schema`、轨道摘要、`warnings` 和仅列出字段路径与变更类型的 `changes`。`repairs` 为空；无原文或字段值。写到从未存在的新路径后才报告 `written: true`，输出通过严格 v2 检查。

## Agent 快速选择

| 要做什么 | 用哪个入口 | 如何核对 |
| --- | --- | --- |
| 从音视频识别文字和时间 | `-i MEDIA -o NEW.srt NEW.mosp` | 确认供应商和费用预期，再检查两个输出。 |
| 已有准确文稿，给它生成时间码 | `--align-script SCRIPT -i MEDIA` | 先用 `--alignment-check` 检查分块；MOSP 有字词码，SRT 只有句级，仍需听审。 |
| 保留已有 MOSP 的原句界并补字词码 | Launcher「口播对齐」中的「补充 ASR 字词码」 | 暂无等价公开 CLI。不要把纯文稿重建当作原工程补码。 |
| 查轨道、范围或判断是否有字词码 | `--inspect-subtitles FILE` | 解析单个 JSON 摘要；不会打开界面或调用模型。 |
| 全部字幕统一提前或推迟 | `--shift-subtitles FILE --offset-ms MS --dry-run` | 检查预计范围，再用 `-o` 另存。 |
| 将 1.x 工程另存为 2.0 | `--upgrade-project FILE --dry-run` | 先看变更与警告，再用 `-o` 另存；保留 1.x 原件。 |
| 用界面对比或编辑 | `--compare` 或 `--server` | 前者是窗口，后者是常驻本机服务，不是一次性 JSON 命令。 |
| 读取正在编辑的字幕、领取任务或提建议 | [`--mcp`](#maw-mcp) | 先由用户授权目标窗口，再核对每项回执。 |
| 把字幕烧录进视频 | `--burn SUBTITLE -i MEDIA` | 检查成片，不会重跑 ASR。 |

自动化先用目标版本的 `--help` 做能力确认，不要把设置、密钥或字幕上传给无关服务，也不要把安装包内部参数当成公开接口。

## 公开转写参数

### 输入与通用处理

| 参数 | 含义 |
| --- | --- |
| `-h` / `--help` | 显示帮助。 |
| `-i` / `--input PATH` | 输入音频或视频，转写必填。 |
| `-o` / `--output SRT [MOSP]` | 输出路径。 |
| `--mosp PATH` | 单独指定工程输出。 |
| `--provider VALUE` | `qwen`（默认）、`soniox`、`doubao`、`moss`、`tencent`、`openai`、`bcut`。 |
| `--model MODEL` | 覆盖模型；各供应商默认值见 [PROVIDERS](../providers/)。 |
| `--language VALUE` | 语言提示；Soniox 可用 `zh,en`；必剪与 MOSS 不支持（MOSS 自动识别语言）。 |
| `--max-len N` / `--min-len N` | 字符型最大长度/短句阈值，默认 18 / 5。只计正文，标点和空白不占字数；超长时优先在配置的标点处补切，并尽量减少孤立短尾。 |
| `--max-words N` / `--min-words N` | 单词型最大长度/短句阈值，默认 13 / 3；已生效的标点切点不因短句而撤销。 |
| `--gap-split MS` | 停顿切句阈值，默认 500 毫秒。 |
| `--keep-punct` | 保留全部句尾标点，覆盖 `--strip-tail-punct` 删除设置。 |
| `--strip-tail-punct CHARS` | 指定剥除的句尾标点，默认 `，。；,.;`；传空字符串或使用 `--keep-punct` 可保留全部标点。 |
| `--extra-strong-punct CHARS` | 所有转写供应商通用；逐字符替换默认断句符号。传空串时不按标点断句，仍按换行、停顿和长度整理。 |
| `--speaker` / `--speaker-colors` | 请求说话人分离；后者同时启用按真实身份着色，无需重复前者。单次结果超过五人自动扩九色，身份独立于分类颜色。能力取决于模型。 |
| `-ll` / `--length-limit VALUE` | 限制处理时长，支持 `90`、`20s`、`2m`、`1h`。 |
| `--json` | 兼容旧调用；输出仍为 `.mosp`。 |
| `--with-waveform` | 提前生成外置波形缓存，工程落盘不内嵌缓存。 |
| `--with-spectral` | 额外生成频谱层，要求 `--with-waveform`。 |
| `--html` / `--no-html` | 1.x 可选便携 HTML；2.0 起 `--html` 提示退役，`--no-html` 保留为兼容参数。 |
| `--debug` | 输出 API 调试信息。 |
| `-s` / `--stickers PATH` | 表情包目录，也可用于 Server。 |

Qwen3-ASR 不支持说话人开关；必剪不支持模型、语言或说话人参数。MOSS 的说话人分离是模型固有输出，`--speaker` 为兼容保留（恒为开）。OpenAI 兼容接口的说话人模式需要 Launcher 或高级模块命令的专用入口，不通过公开 CLI 的 `--speaker` 请求。

### 服务商专用参数

| 参数 | 供应商 | 含义 |
| --- | --- | --- |
| `--region REGION` | Qwen | 百炼地域，默认读取配置，缺省北京。 |
| `--workspace-id ID` | Qwen | Workspace ID；新加坡必填。 |
| `--file-url URL` | Qwen、腾讯云 | 已上传的 OSS / 公网文件；仍需 `-i` 参与本地输出流程。 |
| `--vocabulary-id ID` | Qwen | 为目标模型创建的预编译词表。 |
| `--hotword WORD` | Qwen、豆包、MOSS | 即时热词，可重复；MOSS 最多 20 个、每个 ≤30 字符。 |
| `--hotword-file PATH` | Qwen | UTF-8 热词文件；空行与 `#` 注释忽略，支持 `词: 权重`。 |
| `--hotword-weight VALUE` | Qwen | 1–5 或 50，单项权重可覆盖。 |
| `--context TEXT` / `--context-file PATH` | Qwen | 二选一，Qwen-Audio 最多发送 400 字符。 |
| `--keep-dialect` | Qwen-Audio 3.1 | 保留方言表达，其他模型会拒绝该组合。 |
| `--soniox-context-json JSON` | Soniox | context 对象：general / text / terms / translation_terms。 |
| `--base-url URL` | OpenAI 兼容 | 接口根地址、`/v1` 或完整转写地址。 |

不同供应商的参数不能随意混用，不支持的组合会报错。完整配置与限制见 [PROVIDERS](../providers/)。

## 常用命令

Qwen-Audio 热词、上下文和说话人颜色：

```powershell
.\MAW-Starlight-Portable.exe -i "D:\Videos\interview.mp4" -o "D:\Output\interview.srt" --speaker-colors --hotword "专有名词" --context-file "D:\Config\context.txt"
```

Fun-ASR、Soniox、豆包和腾讯云：

```powershell
.\MAW-Starlight-Portable.exe --model fun-asr -i "clip.mp4" -o "clip-funasr.srt" --speaker
.\MAW-Starlight-Portable.exe --provider soniox -i "clip.mp4" -o "clip-soniox.srt" --language zh,en --speaker
.\MAW-Starlight-Portable.exe --provider doubao -i "clip.mp4" -o "clip-doubao.srt" --hotword "专有名词"
.\MAW-Starlight-Portable.exe --provider moss -i "clip.mp4" -o "clip-moss.srt" --speaker-colors --hotword "专有名词"
.\MAW-Starlight-Portable.exe --provider tencent -i "clip.mp4" -o "clip-tencent.srt" --file-url "https://example.com/clip.wav"
```

OpenAI 兼容服务与实验必剪：

```powershell
.\MAW-Starlight-Portable.exe --provider openai --model whisper-1 -i "clip.mp4" -o "clip-openai.srt"
.\MAW-Starlight-Portable.exe --provider openai --base-url "https://openrouter.ai/api/v1" --model "openai/whisper-1" -i "clip.mp4" -o "clip-router.srt"
.\MAW-Starlight-Portable.exe --provider bcut -i "clip.mp4" -o "clip-bcut.srt" -ll 2m
```

CLI 不为 OpenRouter 模型自动补前缀，必须填服务商实际模型 ID。兼容接口只返回纯文本时不能生成字幕。以上 URL 示例需替换为真实、可访问且允许提交的地址。

## 烧录字幕

```powershell
.\MAW-Starlight-Portable.exe --burn "clip.srt" -i "clip.mp4" --encoder amf
```

- `--burn SUBTITLE` 接受 SRT/ASS/SSA 或 `.mosp`/`.json` 工程，与工具箱「烧录字幕」共用转换和编码流程。SRT 使用样式库的烧录样式，ASS/SSA 使用文件内嵌样式。
- 直接烧录工程时，默认使用主轨和已启用导出的叠加轨，读取工程中的轨道样式和单句样式。需要副轨、完整动画或逐句定位时，先从编辑器导出 ASS，再将该文件传给 `--burn`。
- 输出写入媒体同目录 `<原名>.压字幕.mp4`，重名自动避让；默认 CRF 21、预设 medium、音频 192k，保留全部音轨，需要自定义编码参数时改用工具箱。
- `--encoder` 可选 `auto`（默认，硬件编码失败自动回退 CPU）、`cpu`、`nvenc`、`amf`、`qsv`；自动模式只尝试当前 FFmpeg 列出的硬件编码器。需要指定编码器时按实际硬件选择。
- `--burn` 不能与转写、Server 或文稿对齐参数混用；字幕缺字或编码失败时退出码非零，stderr 说明原因。

### 让 Agent 批量处理本地视频

在已配置的 MAW 源码环境，可按[批量出片技能](https://github.com/Moyf/moys-asr-workflow/blob/2.0dev/.agents/skills/maw-subtitle-pipeline/SKILL.md)切分、转写、烧录或核验成片，也可只做其中一步。转写第一条音轨和烧录可用公开 CLI。指定其他转写音轨时，技能使用下节的 Qwen 源码模块；烧录保留全部音轨。

## 高级模块命令与公开 CLI 的区别

源码高级 ASR 入口使用 Python 模块命令，旧根目录 `generate_subtitle_*.py` 脚本已移除；对应参数保持不变。模块入口为 `python -m maw.asr.qwen`、`python -m maw.asr.soniox`、`python -m maw.asr.doubao`、`python -m maw.asr.bcut`、`python -m maw.asr.tencent`、`python -m maw.asr.openai` 和 `python -m maw.asr.local`。各模块使用位置参数输入媒体，通常通过 `--json` 请求工程；HTML 默认值与公开 CLI 不完全相同，需要时明确加 `--no-html`。可在对应命令后加 `--help` 查看参数。

```sh
uv run --no-sync python -m maw.asr.qwen "clip.mp4" -o "clip.srt" --json --no-html
```

| 参数 | 仅在对应高级模块命令使用 |
| --- | --- |
| `--prompt`、`--keyword`、`--diarize` | `maw.asr.openai`；公开 CLI 未提供。说话人模式与 prompt/keyword 互斥。 |
| `--engine`、`--device`、`--firered-punc` 等 | `maw.asr.local`，见 [本地 ASR](../local-asr/)。 |
| `--audio-track` | 支持该参数的模块入口；公开 CLI 未提供。 |
| `--debug-raw`、`--no-model-tag` | 模块入口调试与命名参数；公开 CLI 未提供。 |

模块命令的默认输出命名因供应商而异，不能统一假设带时间戳或模型名。在线 `--debug-raw` 保存原始响应，本地保存阶段文件与 `.local-debug.json` 清单，可能包含原始字幕，应按素材隐私要求处理。

成功日志包含耗时与实时率，`MAW_STAT rtf=0.123` 可供脚本解析。RTF 是耗时/媒体时长，越小越快；费用估算使用程序参考配置，不代替服务商账单。

## Server 管理

```powershell
.\MAW-Starlight-Portable.exe --server --port 8350 "D:\Projects\clip.mosp" --media "D:\Videos\clip.mp4" --no-open
.\MAW-Starlight-Portable.exe --stop-server --port 8350
```

| 参数 | 含义 |
| --- | --- |
| `--server [PORT]` | 前台启动 MAWE 桌面窗口，默认端口 8350。也可把工程路径放在该参数后。 |
| `--stop-server [PORT]` | 停止指定端口的 MAW Server，默认 8350。 |
| `--port PORT` | 显式端口，公开 CLI 接受 1–65535。 |
| `PROJECT` | 启动时打开 `.mosp` / `.json`，只能与 `--server` 同用。 |
| `--media PATH` | 覆盖媒体引用，需指定工程。 |
| `--no-open` | 只启动本机服务，适用于脚本与自动化。 |
| `--no-waveform` | 跳过启动波形预计算。 |
| `--waveform-peaks-per-second N` | 波形峰值密度。 |
| `-s` / `--stickers PATH` | 表情包目录。 |

Server 只监听 `127.0.0.1`，转写参数不能与 Server 模式混用。`--server` 是持续运行的前台进程；自动化需自行后台启动并等待服务可用。源码 `server-editor/serve.py` 另支持 `--blank`、自动顺延端口和 `--port 0`，这些不是公开 CLI 参数，见 [Server README](https://github.com/Moyf/moys-asr-workflow/blob/main/server-editor/README.md)。

桌面编辑器请通过 MAWE 窗口关闭，按提示处理未保存修改。`--stop-server` 仅请求停止无窗口服务。Windows 安装版也可用 `MAW-Starlight.exe --open-project "clip.mosp"` 直接打开工程。

## 自动化验收与退出码

1. 确认程序路径与版本，先读取 `--help`。
2. 为含空格路径加引号；指定新的输入/输出绝对路径，避免覆盖已有结果。
3. Key 由环境变量或本机 `.env` 提供，不放命令行。
4. 同时检查退出码与 SRT / MOSP 文件；仅出现进度信息不算成功。

```powershell
$maw = "D:\Apps\MAW-Starlight\MAW-Starlight-Portable.exe"
$srtPath = "D:\Output\clip.srt"
$mospPath = "D:\Output\clip.mosp"
& $maw -i "D:\Videos\clip.mp4" -o $srtPath $mospPath
if ($LASTEXITCODE -ne 0) { throw "MAW 转写失败" }
if (-not (Test-Path -LiteralPath $srtPath) -or -not (Test-Path -LiteralPath $mospPath)) {
    throw "MAW 未生成预期产物"
}
```

| 结果 | 退出码与处理 |
| --- | --- |
| 帮助或转写成功 | `0`；转写还需检查产物。 |
| 公开 CLI 参数错误 | 通常 `2`，修正命令再运行。 |
| 媒体、配置、网络或模型失败 | 非零，保留具体 stderr；高级模块命令可能用 `2` 表示空识别。 |
| 生成器返回成功但缺少文件 | `1`。 |
| 没有可安全停止的 Server | `1`，确认端口与状态。 |

启动或配置排错见 [FAQ](../faq/)；编辑和保存见 [EDITOR_GUIDE](../editor-guide/)。

<a name="maw-mcp"></a>
## 用户 MCP 指南

适用于 `--help` 列出 `--mcp` 的 MAW 2.0 构建。用支持本机 **stdio** 的 MCP 客户端连接一个 MAWE 窗口，即可读取已授权的字幕、领取编辑器任务、提交建议和查询回执。MAW 不会因此启动模型、打开工程或新增监听端口。转写、烧录仍用[公开 CLI](#入口与输出)。

### 配置一次客户端

在可信的本机客户端添加一个 stdio 服务，命令填 MAW 可执行文件的绝对路径，参数填 `--mcp`。下面是采用 `mcpServers` 格式的示例，按实际安装位置替换路径。

```json
{
  "mcpServers": {
    "maw": {
      "command": "D:\\Apps\\MAW\\MAW-Starlight-Portable.exe",
      "args": ["--mcp"]
    }
  }
}
```

源码运行时，`command` 填本工程虚拟环境的 Python 绝对路径，`args` 填 `["D:\\示例目录\\maw_gui.py", "--mcp"]`，换成实际路径。编辑器端口默认 `8350`，若用了其他端口，在参数数组末尾追加 `"--port", "8250"` 并改为实际端口。端口指向本机编辑器。不要在客户端配置、命令行、聊天或日志中放批准码、配对 JSON 或密钥。

### 第一次连接

1. 在启动器「工程」页选「启用外部 AI 配对并打开」。普通服务默认关闭配对，已有服务的处理方法见[启动支持配对的编辑器](../external-ai/#启动支持配对的编辑器)。
2. 在 MAWE 选中几句，按 Ctrl/Cmd+K 搜 `MCP`，打开「外部 Agent 连接与配对」。输入启动器提供的**本机批准码**，明确选择「仅限当前选中的字幕（授权时固定）」。只读时不勾操作，准备校对时可勾「修改字幕文字」。点「授权此窗口」，核对「已授权范围」和剩余时间。[整轨、选区与双语轨的区别](../external-ai/#只授权需要的范围)。
3. 请客户端「调用 MAW 的 `get_context`，显示 MCP 连接码，等我确认」。首次返回 `pairing_required` 属于正常流程。只把这次调用返回的 **MCP 连接码** 填到编辑器，点「连接 MCP」。它在两分钟内有效，过期后重新调用即可。无需复制配对 JSON，切勿输入字幕、网页或陌生人提供的码。
4. 回到**同一客户端进程**，请它「再读一次选区，只纠正错别字，把建议发回 MAWE」。在编辑器核对后选择应用或取消。已应用的修改可整批撤销，保存工程仍由你决定。即使本机连接，客户端也可能把字幕发送给外部模型，先确认其数据处理方式。

每次窗口授权最长 10 分钟，只连接一个 MCP 进程。固定选区在配对后保持不变。需要改范围时，点「重新授权…」确认新范围，再重新配对。换工程或客户端重启后也需重新配对。若原连接被拒绝，先确认端口、窗口授权与双语轨，再调用 `get_context` 获取新码。连接不自动续期。

### 四个工具

| 工具 | 用法 |
| --- | --- |
| `get_context` | 取得 `snapshotId`、`permissions`、`tracks` 与 `selection.refs`。时间是源媒体毫秒。 |
| `get_task` | 领取在编辑器右键「交给外部 AI…」发出的任务。没有任务时返回 `idle`。不会自动唤醒聊天，发送后需让客户端主动领取。 |
| `propose` | 传 `snapshotId` 和 `operations`。任务模式使用领取时的 `context.snapshotId` 并传同次 `taskId`。只有已领取的任务能用空数组答复无需修改。 |
| `get_result` | 传 `batchId` 查看逐项结果。`pending` 表示等待人工核对。回执记录当时的执行结果，无法证明已保存或之后没有撤销。 |

例如，取 `get_context` 返回的快照 ID 和第一条目标引用，替换下例中的示例值后调用 `propose`。

```json
{
  "snapshotId": "example",
  "operations": [
    { "id": "fix1", "action": "replace_text", "target": { "track_id": "main", "segment_id": "cue1" }, "text": "今天开会。" }
  ]
}
```

支持[改字、上色、复核、标记、空隙和贴纸建议](../external-ai/#能提出哪些建议)，不提供通知工具。读取指定双语轨时，在 `get_context` 或 `get_task` 和对应 `propose` 参数中传入同一个 `secondaryTrackId`。默认先核对，关闭外部核对后部分建议可直接应用。写入中断时先查编辑器记录，已知批次号就用 `get_result`，不要自动重发。
