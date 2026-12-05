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

## 2026-12-03 独立盲审与处置

范围：PR 头 `e71b035e`，实时目标 `2.0dev@c50ad32e`。本地合并 `c7bfa650` 保留该父提交顺序。GitHub 唯一行内线程（启动错误）已解决；[紧凑断言评论](https://github.com/Moyf/moys-asr-workflow/pull/484#issuecomment-7340599817)另行回应并修复。

| 发现 | 处置与验证 |
| --- | --- |
| P1：两个宿主能用旧工程快照覆盖磁盘上的新编辑 | 本地服务在同一应用数据目录的写锁内校验已加载文件版本。不匹配返回冲突，保留页面改动和磁盘文件；另存为不同文件仍可使用。双服务回归验证首个保存成功、过期保存失败、之后仍可另存。 |
| P1：与目标分支冲突 | 唯一冲突是 Launcher 交互测试的工程页定位器变量命名。沿用目标分支的命名及新功能提示隔离，Launcher 与迁移相关 Chromium 组合 91/91。 |
| P2：整份设置旧快照覆盖偏好、工作区或历史 | 各项设置更新先在应用数据文件锁内读取最新设置，再应用当前操作。双服务回归验证自动恢复偏好、两个工作区和两条最近工程同时保留。 |
| P2：WebView 打开的工程没有进入 Launcher 主历史 | WebView 子进程确认加载后用 Launcher 同一历史库记录，遵循记录开关；Launcher 回焦刷新列表。实际服务测试验证记录时机和关闭记录，Chromium 验证回焦界面。 |
| P2：没有安全选择器时旧工程编辑无法安全带出 | 打开时提示；已绑定工程通过现有排他保存接口，在原文件旁显式创建 v2 文件。Chromium 验证取消、拒绝覆盖、新文件保留编辑、后续继续保存及原文件不变。无选择器且未绑定本机文件时，在编辑前提示换用浏览器。 |
| P2：Windows 可能回退至不支持 ESM 的 MSHTML | 检查 pywebview 实际选用的 Windows 渲染器，非 WebView2 在建窗前失败，复用诊断与浏览器回退提示。定向测试模拟 MSHTML 并确认不会建窗。 |
| P2：上次启动的异步失败串入重试 | 请求与退出事件使用同一请求 ID。Chromium 覆盖丢弃旧请求事件、当前失败先于桥接回执时仍保留提示。 |
| Minor：启动日志测试违反紧凑断言规则 | 使用现有 `CompactContainerAssertions`，保留两条内容断言；全局巡检修前 3/4、修后通过。 |

分流：`2.0 only`。本轮对应 2.0 ESM 编辑器和 Launcher 试验入口。

## 2026-12-05 浏览器旧工程导出复核

- 基线：PR 头 `9583ade4`，实际目标 `2.0dev@6df5c706` 已包含在 PR 头中，合并树与 PR 头一致。启动诊断行内线程已解决，紧凑断言和旧合并冲突均已关闭。
- [Major：浏览器导出会改变后续保存目标](https://github.com/Moyf/moys-asr-workflow/pull/484#issuecomment-7429116981)。在基线点击导出，Chromium 收到真实服务端保存响应，没有触发下载。修复后在同一入口下载含当前编辑的 v2 副本，保留原工程名称、绑定和未保存状态；显式保存仍要求另存新文件，后续保存写回新文件，源文件与下载副本不变。已绑定 WebView 的旧工程另存方式和未绑定旧工程的私有副本仍由原流程处理。
- Windows Chromium 定向 69/69，覆盖迁移、双窗口过期保存、草稿恢复、Launcher 最近工程、保存交互和快捷键；Node 保存与迁移 69/69，Python WebView／恢复／迁移／文档与发布定向 85/85。两套 bundle 构建和新鲜度、TypeScript、文档检查通过。未运行原生 WebView、安装包和全量 Chromium。
