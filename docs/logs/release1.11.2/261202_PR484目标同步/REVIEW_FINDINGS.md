# PR 484 目标同步复核

- 基线：原 PR 头 `1f0b5414`，实际目标 `2.0dev@ef70e4e9`（已合入 #476）；独立首审快照 `dc82fac7`。
- 两种 Launcher 入口共用工程、媒体校验。浏览器的显式空白入口沿用旧实例复用和自动恢复设置；WebView 的显式空白入口跳过自动恢复。WebView 的启动请求只确认已生成子进程，Launcher 不据此记入最近工程；编辑器成功加载后的持久化与 Launcher 回焦刷新仍走原通路。

## 发现与处置

| 发现 | 实证 | 处置 |
| --- | --- | --- |
| P2：WebView 会用不支持的显式媒体启动 | `maw/gui_web.py:2285`（首审快照）只校验文件存在。有效工程指定已存在的 `readme.txt` 时，媒体解析返回 `unsupported`，但首审快照实测调用了一次 `Popen`。同一回归 `test_launcher_rejects_unsupported_explicit_media_and_keeps_valid_overrides` 在修复前失败。 | 启动前经 `check_server_media` 调用编辑器共用的 `resolve_project_media`，在 `serverMediaPath` 返回结构化错误。测试确认 `.txt` 与不存在的 `.mp4` 不启动，`.wav` 与需转换的 `.FLV` 仍透传原路径及记住媒体参数。 |
| 三个目标分支的 Launcher 回归仍使用改版后隐藏的控件 | `tests/e2e/launcher-interactions.spec.mjs`：必填工程提示、断开和重启不重开；首次组合运行 94/97 通过，三项在可见性等待超时。 | 换到正常工程页可见入口，保留首个用例从转写页触发的导航检查。随后定向 3/3、完整组合 97/97。 |
| 自动合并把实验入口写进 1.12.0 已发布区块 | `prepare_release_notes.py --check-all` 报 1.12.0 归档陈旧。 | 条目移到未发布，历史区块和已生成文档保持实际目标原文；22 份归档通过。 |

## 验证与边界

- Python 定向组合 465 项，464 通过；Windows 按平台跳过一项非 Windows 打开器测试。Node 定向组合 66/66，Chromium 启动、Launcher 和 v2 保存组合 97/97。Launcher 截图已查看，WebView 请求提示和最近工程区均通过相邻间距至少 8px 的断言。
- 双 bundle 构建及新鲜度、TypeScript、Python Ruff、归档和文档检查通过。缺 bundle 的持久诊断与非零退出卡分别在 Python 和 Chromium 验证。
- 未实测真实原生 WebView 窗口与冻包。人工核验可用 `uv run --no-sync python maw_gui.py --webview-editor`，分别打开有效工程、显式空白编辑器，并在缺 Editor bundle 的冻包上确认 Launcher 错误卡和日志可打开。
