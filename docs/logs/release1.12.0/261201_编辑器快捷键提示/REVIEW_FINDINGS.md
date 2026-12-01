# 编辑器图标按钮与平台快捷键提示

- 分支：`Moyf/maw-platform-shortcut-hints`；基线：`origin/main` 的 `31b500d1`。
- 范围：只将搜索命令、撤销、重做改为纯图标按钮。快捷键提示覆盖工具栏、命令面板、保存／另存为、波形选择和行高、拆分设置和右键复制拆分、静音空隙、相邻字幕联动、叠加字幕提示，以及字幕／表情包预览的可访问名称。
- 按键处理未改：可显示为 Cmd 的入口接受 `ctrlKey || metaKey`；Option 对应同一个 `altKey`。重做以 `Ctrl/Cmd+Shift+Z` 为主提示，并保留 `Ctrl/Cmd+Y`。微调帮助将临时反转联动说明移到方向键所在行，因为 macOS 上 Option 加字母可能产生另一字符，而方向键可按现有处理器工作。
- 剩余的固定拼写是平台替换的源标签、键名／语言映射、配置值、注释和跨平台文档。独立文稿对照页和历史记录不在本次编辑器 UI 范围内。

## 独立审查

未参与实现的审查者检查了完整 diff，并用隔离的 Chromium 对照探针核对平台标签、原文和焦点。未发现 blocker；下列发现已处理。

| 发现和证据 | 处置与复验 |
| --- | --- |
| 波形字幕原文被复制到共享气泡后，i18n 再次翻译。探针中，字幕 `撤销 ({mod}+Z)` 在英文界面误成 `Undo (Cmd+Z)`（`web/shared/tooltip.js`、`web/shared/editor-i18n.js`）。 | 气泡复用 `data-title` 已确定的文案，不二次翻译；`editor-i18n-save.spec.mjs` 验证中英文均保留该字面字幕。 |
| Tab 聚焦搜索命令时没有气泡，辅助技术只能读到名称（`web/editor-template.html`、`web/shared/tooltip.js`）。 | 三个图标按钮通过键盘焦点显示提示，并提供 `aria-keyshortcuts`；三平台探针验证焦点显示、Esc 隐藏和焦点恢复。 |
| 英文共享边界状态的默认中缝模式保留中文后缀（`web/editor/media/waveform/controls.js`）。 | 补足默认模式译文；Node 回归覆盖默认与传统模式。 |
| 两条共享边界 e2e 只认 `Alt`；macOS 探针实际显示 `Option`（`tests/e2e/keyboard-timing.spec.mjs`）。 | 断言按测试平台取预期名称；两条 Chromium 手势用例通过。 |
| 叠加字幕提示把空白时间与波形空白区域混为一谈；实际指针探针对未占用时间创建主字幕（`web/editor/media/waveform/cue-blocks.js`）。 | 提示明确说明应在已有主字幕的时间范围内，从波形空白区域开始拖动。 |

## 验证

| 检查 | 结果 |
| --- | --- |
| Chromium：`editor-i18n-save.spec.mjs` 与 `editor-command-palette.spec.mjs` | 32 通过。Win32、Linux x86_64、MacIntel 平台模拟各跑中文 → 英文 → 中文，验证静态与动态提示、切换拆分按键、右键菜单、焦点和键盘／按钮触发。原始基线上的 Windows 图标断言因按钮带文字而失败，macOS 英文波形提示因仍显示 `Ctrl(Cmd)` 和 `Alt` 而失败。 |
| 工具栏截图 | 已查阅中英文截图；搜索命令按钮为 36 × 30 px，距上一工具栏 9 px，与右侧按钮相距 8 px。撤销／重做保留禁用样式。截图和测量报告留在本地 `.artifacts/`。 |
| 相关回归 | 共享边界拖动 Chromium 用例 2 通过；设置与帮助 Chromium 用例 4 通过；相关 Node 单测 402 通过；编辑器资产 Python 测试 29 通过；类型检查、编辑器 bundle 新鲜度、文档结构、官网预览构建和发布说明检查通过。 |
| 全量 Node 单测 | 1339 通过，18 失败；同样的失败在隔离的 `31b500d1` 重现：ASS 位置 1 项、ASS 字体等待 11 项、时间戳对比 1 项、Launcher 反馈 4 项、Launcher 分词偏好 1 项。 |

平台与语言矩阵在 Windows Chromium 上通过注入 `navigator.platform` 验证；未运行 macOS 或 Linux 原生浏览器及完整辅助矩阵。
