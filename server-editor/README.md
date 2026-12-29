# 本机编辑器 Server

Server 从 `web/` 渲染 MAWE，并提供媒体 Range 请求、受限工程保存与本机设置。只监听 `127.0.0.1`。交互式启动直接打开 WebView，脚本仅需 HTTP 服务时使用 `--no-open`。日常编辑操作见 [编辑器指南](../docs/user/EDITOR_GUIDE.md)，打包应用的服务管理见 [CLI](../docs/user/CLI.md)。

## 源码启动

在仓库根目录完成 `uv sync` 后：

```sh
# 工程与关联媒体
uv run --no-sync python server-editor/serve.py "project.mosp"

# 覆盖已失效的媒体引用；表情包目录可选
uv run --no-sync python server-editor/serve.py "project.mosp" -m "video.mp4" -s "stickers"

# 不带工程时恢复上次明确打开的工程
uv run --no-sync python server-editor/serve.py

# 本次强制空白启动
uv run --no-sync python server-editor/serve.py --blank

# 指定端口且不打开 MAWE 桌面窗口
uv run --no-sync python server-editor/serve.py "project.mosp" --port 8350 --no-open
```

源码入口省略端口时从 8350 起寻找空闲端口，终端打印实际地址；显式端口被占用会报错，`--port 0` 由系统分配。公开 `MAW-Starlight-Portable.exe --server` 的端口规则不同，不支持 0。

启动后先提供准备页面，再加载工程、媒体和波形；出错时保留具体原因。终端 Ctrl+C 停止。

## Windows 手动注册 `maw://`

便携包和源码环境可在当前 Windows 用户下注册协议，无需管理员权限。先在注册表编辑器检查 `HKEY_CURRENT_USER\Software\Classes\maw` 和 `HKEY_LOCAL_MACHINE\Software\Classes\maw`。如果已有处理程序，先确认它属于要替换的 MAW，不要直接覆盖其他应用的关联。

将下方内容保存为 `.reg` 文件（UTF-16 LE、带 BOM），把示例路径换成解压后 `MAW-Starlight-Portable.exe` 的绝对路径。保留双反斜杠、转义的引号及最后的 `\"%1\"`。核对后再用注册表编辑器导入。

```reg
Windows Registry Editor Version 5.00

[HKEY_CURRENT_USER\Software\Classes\maw]
@="URL:MAW Protocol"
"URL Protocol"=""

[HKEY_CURRENT_USER\Software\Classes\maw\shell\open\command]
@="\"D:\\Apps\\MAW-Starlight\\MAW-Starlight-Portable.exe\" --protocol-uri \"%1\""
```

源码环境需先准备好可正常启动的 Launcher 和 Editor；将最后一行换成下面的形式，分别填写已配置的 Python 解释器和 `maw_gui.py` 的绝对路径：

```reg
@="\"D:\\Source\\MAW\\.venv\\Scripts\\pythonw.exe\" \"D:\\Source\\MAW\\maw_gui.py\" --protocol-uri \"%1\""
```

导入后，可在 Windows「运行」中输入 `maw://launcher` 验证 Launcher 入口。移动便携包或源码目录后，需要更新命令中的路径。

| 链接 | 行为 |
| --- | --- |
| `maw://launcher` | 启动 Launcher。 |
| `maw://editor` | 打开空白编辑器，或提示切回已运行的本机编辑器。 |
| `maw://editor?file=D%3A%5CProjects%5Cclip.mosp&time=12500` | 确认后打开工程并跳到源时间轴 12.5 秒；`time` 可省略。 |
| `maw://editor?time=12500` | 跳到当前工程的对应位置。未打开工程时提示先打开工程后重新点击链接。 |

`file` 支持盘符绝对路径和标准 UNC 路径，例如 `\\server\share\clip.mosp`，只接受 `.mosp` 文件。参数值使用 UTF-8 百分号编码，空格写作 `%20`。`time` 使用非负整数毫秒。指定工程时始终先在 Editor 确认；当前有修改时可保存后打开，取消或保存失败时保留当前工程。已有 MAWE 窗口时，在原窗口中处理链接。

浏览器中新建、导入、另存或从草稿恢复的本地工程收到纯时间链接时，确认后在当前工程定位，取消或按 Esc 不跳转。旧页面的绑定失效时，该页面不再反复弹窗，可切回有效页面处理同一链接。

对已确认的本地时间跳转，如果页面暂时失焦或媒体尚未就绪，编辑器会在同一工程重新获得焦点且原媒体就绪后定位；期间切换工程或媒体会取消该待执行跳转，媒体读取失败或等待 10 秒仍未就绪时会提示。工程的关联媒体无法由服务器接管时，确认后的跳转仍只作用于浏览器中的工程。

## 媒体与工程接管

Server 根据工程 `media` 引用或 `-m` 加载媒体；相对引用以工程目录为基准，保存时优先写相对路径（包括 `../clip.mp4`），跨盘才使用绝对路径。旧 `_maw` / `*_maw` 工程在原路径及同目录匹配失败后，只尝试父目录中的原引用完整文件名，不递归扫描。

`-m` 默认只覆盖本次运行；源码入口加 `--remember-media` 可在工程成功加载后只将媒体关联写回原文件，并保留 `.bak`，写回失败在准备页面显示错误。Launcher 的「记住关联，更新工程文件」默认勾选，会使用这个入口；取消后仍可在编辑器主动保存关联。该选项不是公开 `MAW-Starlight-Portable.exe --server` CLI 参数。

Windows 独立编辑器中，通过工具栏、命令面板的「打开工程」或拖入 `.mosp`、`.json`，都由本地服务直接读取原件。打开或另存为成功后，「最近工程」会立即更新。每次可拖入一个工程及一个配套音视频，原片缺失时仍可编辑字幕。打开失败可取消或改开副本，副本需导出保存。选择「使用工程字幕作为副字幕」只导入字幕，不切换保存目标。

浏览器拖入工程时拿不到真实文件路径。Server 只能根据工程的绝对媒体引用定位同目录同名工程，并验证内容一致后接管。相对引用、媒体已移动或文件不一致会回退到浏览器导入，需要选择媒体并导出保存。

浏览器「新建工程」使用文件句柄保存，不经过 Server，不进入 Server 最近列表；取消对话框不改变当前工程。新建成功解除旧 Server 绑定，防止写错文件。

## 保存与设置

Server 绑定的工程可以原子保存，覆盖前保留 `<文件名>.mosp.bak` 或 `.json.bak`。另存为只接受当前目录内的 `.mosp` / `.json` 文件名，拒绝路径、盘符与上级目录。

浏览器授权文件句柄与下载式保存的区别、自动保存及多版本 `.mosp-bak` 恢复，统一见 [编辑器保存说明](../docs/user/EDITOR_GUIDE.md#5-保存另存为与备份)。无媒体或仅 SRT 的工程也可保存，不会因此扫描同名媒体。

最近 10 个明确打开的工程、恢复开关、工作区库及引导状态在 MAW 用户数据目录的 `server-editor-settings.json`：

| 系统 | 默认目录 |
| --- | --- |
| Windows | `%LOCALAPPDATA%/MAW` |
| macOS | `~/Library/Application Support/MAW` |
| Linux | `$XDG_DATA_HOME/MAW`，缺省 `~/.local/share/MAW` |

损坏或失效的最近记录会提示并回到空白页面，不扫描目录。`--blank` 优先于恢复设置。Windows 旧设置路径只在新文件不存在时读取，保存始终写新路径。

浏览器偏好仍可能按 localhost 端口隔离；Server 引导状态、命名工作区及 ASS 样式库使用用户级文件。数据边界见 [开发概览](../docs/engineering/DEVELOPMENT.md)。

## 前端维护

修改编辑器 JavaScript、入口或构建配置后，先运行 `pnpm run build:editor` 再刷新页面；持续调试可另开 `pnpm run watch:editor`。提交前运行 `pnpm run check:editor`；bundle 与 `.meta.json` 是构建产物，不提交。CSS 和模板修改仍只需刷新。`web/editor/boot/editor-entry.mjs` 定义启动顺序；Server 读取构建产物，发行包内置，最终用户不需要 Node。

日常不要重生成 `blank-editor.html`；仅在 1.x 发布检查或维护者明确要求更新该版本便携产物时运行 `uv run --no-sync python edit.py --blank`。2.0 起停止生成、打包与部署独立 HTML / 在线编辑器，历史文件保留；本地 Server 继续维护。服务不提供任意本地文件浏览或任意路径写入接口。
