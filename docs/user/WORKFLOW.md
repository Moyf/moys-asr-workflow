# 从零完成一次字幕工程

这份指南只讲一次完整操作：安装 → 配置 → 转写 → 编辑 → 交付。高级设置见 [Launcher 指南](LAUNCHER_GUIDE.md)，完整参数见 [CLI](CLI.md)。

![从选择媒体、ASR 转写到保存 MOSP 工程和导出字幕的五步流程](../assets/guides/workflow.svg)

*流程示意：校对后先保存工程，再导出字幕；后续修改继续从工程开始。*

## 1. 安装并启动

### 使用图形包

从 [Releases](https://github.com/Moyf/moys-asr-workflow/releases/latest) 下载对应系统和架构的附件，解压完整目录后启动 `MAW.exe`（Windows）或 `MAW.app`（macOS）。具体可用平台以该版本附件为准。

- 完整版 `MAW` 包含 Python 运行时及 FFmpeg / FFprobe，无需另外安装。
- `MAW-lite` 不含 FFmpeg / FFprobe，需要系统提供这两个工具。
- 不要只复制可执行文件；保留随包文件和运行时目录。

Launcher 是转写与工具箱入口；MAWE 是编辑器。当前日常编辑使用本机 Server，MOSE 桌面目录的定位见 [MOSE](../engineering/MOSE.md)。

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

`pnpm install` 会构建编辑器与 Launcher 的前端产物；后续源码入口在产物缺失或过期时自动重建。发布包已经包含产物，无需安装 Node 或 pnpm。Python 环境安装完成后，后续命令使用 `--no-sync`，避免每次启动重新同步依赖。普通源码安装不包含本地 ASR 与 OCR 的可选依赖。开发检查见 [DEVELOPMENT](../engineering/DEVELOPMENT.md)。

## 2. 配置转写方式

在 Launcher 选择供应商与模型，填入自己的 API Key。默认云端模型为 `qwen-audio-3.0-asr-flash-filetrans`；Fun-ASR 与 Qwen 模型共用百炼 Key。其他云端服务以及实验本地模型分别见 [服务商配置](PROVIDERS.md) 和 [本地 ASR](LOCAL_ASR.md)。

点击保存配置会写入本机 `.env`。源码 CLI 可在仓库根目录复制 `.env.example` 为 `.env`，只填写需要的服务；环境变量优先于文件。不要把密钥放入命令行或工程。

Qwen 北京地域默认可直接使用；新加坡需要同时配置地域和 Workspace ID。Key、地域与业务空间须匹配。

## 3. 转写并检查产物

选择音频或视频，确认输出目录。多音轨视频还需确认「声音轨道」。首次配置可将快速测试时长设为 `2m`，点击生成后检查日志和实际字幕；处理完整素材前清除时长限制。

也可以使用公开 CLI。以下路径以 Windows PowerShell 为例，含空格时必须加引号：

```powershell
.\MAW.exe -i "D:\Videos\example.mp4" -o "D:\Output\example.srt" -ll 2m
```

源码中相同入口为：

```sh
uv run --no-sync python maw_gui.py -i "example.mp4" -o "example.srt" -ll 2m
```

公开 CLI 默认同时生成 SRT 与同名 `.mosp`，不生成 HTML。Launcher 默认把产物放入媒体旁的 `_maw`；目录和命名规则见 [Launcher 指南](LAUNCHER_GUIDE.md)。

| 文件 | 用途 |
| --- | --- |
| `.mosp` | 继续编辑的工程，包含字幕、可用的字词时间码与工程设置；必须保留。 |
| `.srt` | 通用字幕交付，可从工程重新导出。 |
| `.json` | 兼容旧工程；内容格式与 `.mosp` 相同，已有文件无需迁移。 |
| `.mopeaks` / `.quapeaks` | 可重建波形缓存，不能代替工程。 |
| `.mothumbs` | 原视频的基础画面缓存，图片不存进工程，可由 Launcher 重建。 |
| `.edit.html` | 可选便携编辑页面，可从工程重新生成。 |

进程退出码为 `0` 且预期文件存在才表示成功。识别为空、上传失败或配置错误时查看具体日志；排错见 [FAQ](FAQ.md)。

## 4. 打开工程并编辑

**MP3 跳转同步**。转写生成工程、生成波形工程或在本地编辑器打开 MP3 工程时，如果检测到 Xing 或 VBRI 变码率标记，MAW 会在工程旁保存一份 M4A（AAC-LC，目标 192 kbps），保留原 MP3。旧工程请保存一次，让工程记住 M4A。移动工程时一起带上它。已有同一份转换结果时会复用。转换会再次有损编码，每分钟约需 1.45 MB。普通 CBR（Info）和缺少上述标记的 MP3 保持原样。

从 Launcher 打开的本地工程会自动把 M4A 放在工程旁。在浏览器里新建工程或单独导入时，请按提示选择工程所在文件夹；尚未保存工程时，随后把工程保存到同一文件夹。取消会停止导入。浏览器不支持文件夹写入或 MP3 超过 512 MB 时，请用 Launcher 的「生成波形工程」，再选择生成的 M4A。若本地转换失败，检查 FFmpeg、写入权限和可用空间，原 MP3 跳转仍可能不准。

在 Launcher 选好工程后点击「打开编辑器」；转写完成后会自动填入生成的工程。源码可以直接启动：

```sh
uv run --no-sync python server-editor/serve.py "example.mosp"
```

从 Launcher 打开的编辑器里，点击「打开工程」可用系统文件选择器选择 `.mosp` 或 `.json`。工程不必与媒体放在同一个目录：编辑器会解析工程的媒体引用；无法自动定位时，可以选择原始音视频继续打开。`Ctrl/Cmd+S` 写回选中的工程，并保存更新后的媒体引用。选好后如有未保存的改动，编辑器会先确认再切换；取消选择、拒绝切换或加载失败都保留当前工程。独立启动的编辑器仍使用浏览器文件选择器；拖放和字幕导入方式不变。

**Windows 独立窗口（Beta）**：在 Launcher 的「设置 → 通用 → 编辑器」勾选「使用独立窗口打开编辑器」。之后打开工程、最近工程或示例工程时，将使用同一个本机编辑器服务，不转换工程格式。默认不勾选，命令行的打开方式不变。

- 重复打开同一服务会回到已有独立窗口。切换工程、停止服务或退出 Launcher 前，请先保存并关闭独立窗口。关闭窗口不会停止服务，有未保存的修改时可选择保存并关闭、不保存或取消。
- 从浏览器换到独立窗口时，请先保存、关闭原标签页并在 Launcher 停止该服务，再打开工程。切回浏览器时先关闭独立窗口，取消勾选后重新打开即可。
- 独立窗口和浏览器共用工程文件与服务端的最近工程记录。编辑器本地偏好（例如「隐藏禁用项」）在同一端口会保留，但与浏览器或其他端口不互通。
- 独立窗口需要 Microsoft Edge WebView2 运行时。如窗口启动失败，可确认本次改用浏览器，或取消勾选以恢复默认。独立窗口不能接管其他启动器或命令行启动的服务。

Server 只监听 `127.0.0.1`，会根据工程的 `media` 引用加载媒体，并显示工程、媒体和波形准备进度。媒体已移动时，用 `-m` 指定新位置：

```sh
uv run --no-sync python server-editor/serve.py "example.mosp" -m "moved-video.mp4"
```

没有现成工程，从 Launcher 的「工具箱 → 生成波形」可以用媒体创建工程，无需转写。源码也可先打开空白编辑器，再新建工程或拖入媒体、SRT：

```sh
uv run --no-sync python server-editor/serve.py --blank
```

检查文字、起止时间和较长字幕。双击文本修改，拖动波形块或边缘调整时间；拆分、合并、双语字幕与空隙操作见 [编辑器指南](EDITOR_GUIDE.md)。保存时用 `Ctrl+S`，macOS 用 `Cmd+S`。

「工程设置」集中时间单位 / FPS、语言、双语与重叠、ASS 模式与字幕样式、说话人和工程表情包目录；这些属性随工程保存。「全局设置」管理本机操作偏好，功能区页可打开局部面板并保留全局窗口。跳过静音空隙位于「播放预览 → 播放与定位」，默认表情包目录可在全局表情包页直接配置，工程覆盖目录优先。

需要核对细粒度时间时，在波形区 ⚙️ 设置中开启「字词时间码」：查看并在句内调整已有字词块。一个块可包含多个共享范围的字词，新增文字不代表重新对齐音频；没有时间码的位置不会自动补建。

波形设置的「显示」中可关闭「悬浮时显示完整文本」，适用于字幕块和字词块；默认开启，选择会保存在本机。

需要便携 HTML 时可从已有工程生成（媒体仍需单独携带）：

```sh
uv run --no-sync python edit.py "example.mosp" -m "example.mp4"
```

## 5. 保存与交付

先保存工程，再导出交付文件：普通字幕用 SRT，需要样式用 ASS。ASS 的样式和预览见 [ASS 样式](ASS_STYLES.md)；去空隙素材、OTIO 与 FFconcat 的配套导出见 [编辑器指南](EDITOR_GUIDE.md)。

保留原媒体和工程，波形缓存可按需重建。浏览器新建、Server 接管和下载式保存的区别，以及版本备份恢复步骤，也在编辑器指南中说明。

## 下一步

- 多文件处理、识别预设和输出设置：[Launcher 指南](LAUNCHER_GUIDE.md)。
- 文稿匹配、翻译、烧录字幕或提取音频：[工具箱](TOOLBOX.md)。
- 转写后自动执行处理链：[转写后自动处理](POSTPROCESS_PIPELINE.md)。
- 写批处理或让自动化工具调用：[CLI](CLI.md)。
- 启动、API、媒体和保存问题：[FAQ](FAQ.md)。
