---
layout: "../../layouts/DocLayout.astro"
title: "从零完成一次字幕工程"
description: "从安装依赖、配置 API Key 到转写、编辑和导出的完整工作流。"
source: "docs/user/WORKFLOW.md"
---

<!-- Generated from docs/user/WORKFLOW.md. Run pnpm run sync:docs to refresh. -->

这份指南只讲一次完整操作：安装 → 配置 → 转写 → 编辑 → 交付。高级设置见 [Launcher 指南](../launcher/)，完整参数见 [CLI](../cli/)。

<img src="../../docs-assets/docs/assets/guides/workflow.svg" alt="从选择媒体、ASR 转写到保存 MOSP 工程和导出字幕的五步流程" loading="lazy" decoding="async" />

*流程示意：校对后先保存工程，再导出字幕；后续修改继续从工程开始。*

## 1. 安装并启动

### 使用图形包

从 [Releases](https://github.com/Moyf/moys-asr-workflow/releases/latest) 下载对应系统和架构的附件，解压完整目录后启动 `MAW-Starlight-Portable.exe`（Windows）或 `MAW-Starlight.app`（macOS 标准版，精简版为 `MAW-Starlight-Lite.app`）。具体可用平台以该版本附件为准。

- 完整版 `MAW` 包含 Python 运行时及 FFmpeg / FFprobe，无需另外安装。
- `MAW-lite` 不含 FFmpeg / FFprobe，需要系统提供这两个工具。
- 不要只复制可执行文件；保留随包文件和运行时目录。

Launcher 是转写与工具箱入口；MAWE 是编辑器。当前日常编辑使用本机 Server，MOSE 桌面目录的定位见 [MOSE](../mose/)。

### 从源码运行

需要 Python 3.11+、[uv 0.13.4+](https://docs.astral.sh/uv/)、Node.js 22.23.4+（22.x）、24.22.1+（24.x）或 26.12.1+、pnpm 和 FFmpeg / FFprobe。在仓库根目录执行：

```sh
python --version
uv --version
ffmpeg -version
ffprobe -version
uv sync
pnpm install --frozen-lockfile
uv run --no-sync python maw_gui.py
```

`pnpm install` 会构建编辑器与 Launcher 的前端产物；后续源码入口在产物缺失或过期时自动重建。发布包已经包含产物，无需安装 Node 或 pnpm。Python 环境安装完成后，后续命令使用 `--no-sync`，避免每次启动重新同步依赖。普通源码安装不包含本地 ASR 与 OCR 的可选依赖。开发检查见 [DEVELOPMENT](../development/)。

## 2. 配置转写方式

在 Launcher 选择供应商与模型，填入自己的 API Key。默认云端模型为 `qwen-audio-3.0-asr-flash-filetrans`；Fun-ASR 与 Qwen 模型共用百炼 Key。其他云端服务以及实验本地模型分别见 [服务商配置](../providers/) 和 [本地 ASR](../local-asr/)。

点击保存配置会写入本机 `.env`。源码 CLI 可在仓库根目录复制 `.env.example` 为 `.env`，只填写需要的服务；环境变量优先于文件。不要把密钥放入命令行或工程。

Qwen 北京地域默认可直接使用；新加坡需要同时配置地域和 Workspace ID。Key、地域与业务空间须匹配。

## 3. 转写并检查产物

选择音频或视频，确认输出目录。多音轨视频还需确认「声音轨道」。首次配置可将快速测试时长设为 `2m`，点击生成后检查日志和实际字幕；处理完整素材前清除时长限制。

也可以使用公开 CLI。以下路径以 Windows PowerShell 为例，含空格时必须加引号：

```powershell
.\MAW-Starlight-Portable.exe -i "D:\Videos\example.mp4" -o "D:\Output\example.srt" -ll 2m
```

源码中相同入口为：

```sh
uv run --no-sync python maw_gui.py -i "example.mp4" -o "example.srt" -ll 2m
```

公开 CLI 默认同时生成 SRT 与同名 `.mosp`，不生成 HTML。Launcher 默认把产物放入媒体旁的 `_maw`；目录和命名规则见 [Launcher 指南](../launcher/)。

| 文件 | 用途 |
| --- | --- |
| `.mosp` | 继续编辑的工程，包含字幕、可用的字词时间码与工程设置；必须保留。 |
| `.srt` | 通用字幕交付，可从工程重新导出。 |
| `.json` | 兼容旧工程；内容格式与 `.mosp` 相同，已有文件无需迁移。 |
| `.mopeaks` / `.quapeaks` | 可重建波形缓存，不能代替工程。 |
| `.mothumbs` | 原视频的基础画面缓存，图片不存进工程，可由 Launcher 重建。 |
| `.edit.html` | 仅 1.x 的旧便携编辑页面；2.0 起停止生成。历史副本可保留，不承诺兼容新版工程。 |

进程退出码为 `0` 且预期文件存在才表示成功。识别为空、上传失败或配置错误时查看具体日志；排错见 [FAQ](../faq/)。

## 4. 打开工程并编辑

在 Launcher 选好工程后点击「打开编辑器」；转写完成后会自动填入生成的工程。源码可以直接启动：

```sh
uv run --no-sync python server-editor/serve.py "example.mosp"
```

Server 只监听 `127.0.0.1`，会根据工程的 `media` 引用加载媒体，并显示工程、媒体和波形准备进度。媒体已移动时，用 `-m` 指定新位置：

```sh
uv run --no-sync python server-editor/serve.py "example.mosp" -m "moved-video.mp4"
```

没有现成工程，从 Launcher 的「工具箱 → 生成波形」可以用媒体创建工程，无需转写。源码也可先打开空白编辑器，再新建工程或拖入媒体、SRT：

```sh
uv run --no-sync python server-editor/serve.py --blank
```

检查文字、起止时间和较长字幕。双击文本修改，拖动波形块或边缘调整时间；拆分、合并、双语字幕与空隙操作见 [编辑器指南](../editor-guide/)。保存时用 `Ctrl+S`，macOS 用 `Cmd+S`。

「工程设置」集中时间单位 / FPS、语言、双语与重叠、ASS 模式与字幕样式、说话人和工程表情包目录；这些属性随工程保存。「全局设置」管理本机操作偏好，功能区页可打开局部面板并保留全局窗口。跳过静音空隙位于「播放预览 → 播放与定位」，默认表情包目录可在全局表情包页直接配置，工程覆盖目录优先。

FPS 来源随工程保存。在「工程设置 → 时间」输入 FPS 后按 Enter，即使数值仍为 30 也会记为用户指定，保存重开后不会自动采用媒体 FPS。尚未指定 FPS 的工程仍在切入帧模式时采用当前媒体帧率；换媒体本身不会重算字幕。旧工程保持原有兼容推断。


需要核对细粒度时间时，在波形区 ⚙️ 设置中开启「字词时间码」：查看并在句内调整已有字词块。一个块可包含多个共享范围的字词，新增文字不代表重新对齐音频；没有时间码的位置不会自动补建。

波形设置的「显示」中可关闭「悬浮时显示完整文本」，适用于字幕块和字词块；默认开启，选择会保存在本机。

以下生成命令仅供仍使用 1.x 的用户过渡（媒体仍需单独携带）。2.0（含预发布版）起停止生成 `.edit.html` / `blank-editor.html`，在线编辑器也停止生成与部署；请使用上述本地应用 / Server 入口。旧发行附件和用户副本不会被删除，但不承诺兼容 2.0 及后续工程：

```sh
uv run --no-sync python edit.py "example.mosp" -m "example.mp4"
```

## 5. 保存与交付

先保存工程，再导出交付文件：普通字幕用 SRT，需要样式用 ASS。ASS 的样式和预览见 [ASS 样式](../ass-styles/)；去空隙素材、OTIO 与 FFconcat 的配套导出见 [编辑器指南](../editor-guide/)。

保留原媒体和工程，波形缓存可按需重建。浏览器新建、Server 接管和下载式保存的区别，以及版本备份恢复步骤，也在编辑器指南中说明。

## 下一步

- 多文件处理、识别预设和输出设置：[Launcher 指南](../launcher/)。
- 文稿匹配、翻译、烧录字幕或提取音频：[工具箱](../toolbox/)。
- 转写后自动执行处理链：[转写后自动处理](../postprocess-pipeline/)。
- 写批处理或让自动化工具调用：[CLI](../cli/)。
- 启动、API、媒体和保存问题：[FAQ](../faq/)。

## 标点保留与主动删除

新设置下，转写、文稿匹配与 Editor 手动拆分默认剥除中英文逗号、句号和分号，保留问号和感叹号；单词型拆分的词间连接符切点仍保留连接符。打开旧工程或外部工程不自动修改 text 或字词文字。切句规则保持，拆分仍修剪边界空白。已有 Launcher 和 Editor 设置继续生效，不会因为与旧默认相同而重置。

需要调整时，可配置 Launcher 的句尾保留清单或 Editor 的拆分边界删除符号，也可使用固定替换 / 批量替换。Editor 的拆分符号「恢复默认」会恢复为删除中英文逗号、句号和分号；合并仍使用当前字符型 / 单词型连接符设置。
