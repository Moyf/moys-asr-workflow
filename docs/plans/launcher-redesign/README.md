# Launcher 改版原型

静态原型 v4，用于和维护者确认 Launcher 现代化改版的布局、配色与交互。数据都是假的，不连后端；方案与已确认的决定见 [Launcher 现代化改版设计方案](../LAUNCHER_REDESIGN.md)，实施进度见[实施记录](../../logs/unversioned/2026-10-14/LAUNCHER_REDESIGN_IMPLEMENTATION.md)。

原型只是参考，不是实现：正式代码在 `web/launcher/`，以方案文档和实际代码为准。原型中的令牌值（`tokens.css`）是讨论阶段的版本，最终品牌色见方案第 3 节（亮色 `#c84545`、暗色 `#f09a50`）。

## 文件

| 文件 | 内容 |
| --- | --- |
| `prototype.html` | 原型页面，浏览器直接打开（file://）即可 |
| `prototype.js` | 页面切换、配置抽屉、「可用于自动后处理」开关等演示逻辑 |
| `tokens.css` / `base.css` / `components.css` / `pages.css` | 原型样式：令牌、基础、组件、页面 |
| `shoot.ps1` | 用 Edge headless 批量截图；输出到仓库根 `.artifacts/launcher-redesign/shots/`（Git 忽略） |
| `shots/*.webp` | 挑选后的参考截图（原型、阶段 1 实现、编辑器配色对齐） |

页面图标直接引用仓库 `assets/` 下的 `maw-icon-rounded.png` 与 `show.webp`，不另存副本。

## URL 参数

`prototype.html?page=&theme=&state=&sheet=&set=&tool=&prov=&collapsed=1&help=1`

- `page`：`transcribe`（默认）/ `batch` / `toolbox` / `projects` / `settings`
- `theme`：`dark`，缺省为亮色
- `state`：转写页状态 `empty` / `ready` / `running` / `done` / `nokey`
- `sheet`：打开配置抽屉并定位到某一步，例如 `proofread`、`translate`
- `set`：设置页分区，例如 `llm`、`runtime`
- `tool`：工具箱当前工具，例如 `translate`、`burn`
- `prov`：识别服务商，例如 `soniox`、`openai`、`local`、`tencent`
- `collapsed=1`：窄导航；`help=1`：展开帮助菜单

## Launcher 交互对照设计稿（WIP）

源码位于 [comparison/](comparison/)，可在三个版本之间切换。

安装仓库现有的 Node 和 Python 开发依赖后，在仓库根目录运行以下命令。最后一个参数指定项目的 Python 解释器，macOS 和 Linux 可改用 `.venv/bin/python`。

```sh
node docs/plans/launcher-redesign/comparison/build.mjs .venv/Scripts/python.exe
```

用浏览器打开 `.artifacts/launcher-comparison/launcher-review.html`。同目录下的 `launcher-welcome.html` 和 `launcher-ocr.html` 分别直达新手引导与 OCR 去重。预览使用模拟后端和虚构数据，只使用演示密钥。生成页可离线打开，修改源码后重新构建。

- **当前版**和**整合后**共用构建时的 Launcher 表单和模拟状态。切换后可以比较相同任务。布局和工具分组主要在 `changes.css`、`controls.js`、`workspace.js` 中调整。引导的演示逻辑和样式在 `guide.js`、`guide.css` 中。
- **之前的设计稿**使用独立的 `previous.html.in` 模板。`previous.mjs` 嵌入转写页面，`ai-cases.py` 生成演示数据。切换时尽量跟随当前任务，各自保留编辑状态。
- **改动说明**可重放首次打开流程和模拟验证失败。顶栏、切换及说明在 `review.html`，两侧导航映射在 `live-bridge.js` 和 `previous-bridge.js`。

这些文件仅供设计评审。构建器会在内存中修改 Launcher 源码，输出写入独立的临时目录。若 Launcher 的表单 ID 或初始化逻辑有调整，需同步核对构建脚本中的替换位置。
