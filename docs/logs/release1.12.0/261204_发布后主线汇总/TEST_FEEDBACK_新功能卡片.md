# 测试反馈：新功能卡片

测试基线：`main@6a8655e6`，与 `origin/main` 一致；工作区已有本次主线核对清单及日志索引改动。状态：待处理 / 进行中 / 已修复 / 仅说明 / 阻塞。

| 条目 | 现象 / 请求 | 状态 | 核实结论 |
| --- | --- | --- | --- |
| 1 | Editor 已补了多张 1.14 卡片，但 Launcher 看着还只有初始卡片。先列可增补的项目。 | 仅说明 | 当前 Launcher 注册了介绍与转写对比两张，后者门槛为 1.14.0；当前源码版本仍为 1.13.0。优先补断句与标点、AI 校对合并保护；转写对比已有卡，可扩文案；OCR 热词是独立工具，AAC 仅是修复，不优先占卡。 |
| 2 | 给工具箱处理结果链的时间码对比、MOSP 工程对比入口一起加进 Launcher「新功能」卡片。 | 已修复 | 现有 Launcher 1.14 卡 `transcript-comparison` 的中英文均覆盖两个入口，稳定 ID 保留。时间码入口只预载 MAW 工程；SRT 可手动选。 |
| 3 | 「全部新功能」中的当前版本标签也统一加绿色。 | 已修复 | 两端共享 `gallery.js` 的同版本线判定、绿色样式和提示；不同版本线仍用原色。 |

## 调查结论

- `web/shared/new-feats/registry.js:7–24,59–63`：Editor 有七张 1.14 卡，Launcher 只有一张 1.14 卡（转写对比）。`web/launcher/boot/launcher-new-features.js:12–16` 取实际版本，`pyproject.toml:3` 为 1.13.0。以 Node 调用 `listFeatures` 核对：Launcher 在 1.13.0 返回 1 张，在 1.14.0 返回 2 张；Editor 分别 2 张与 9 张。未做原生窗口复测。
- 候选的实际入口见 `docs/user/LAUNCHER_GUIDE.md:16–28`（断句与标点）、`docs/user/TOOLBOX.md:101–109`（AI 校对）、`docs/user/CLI.md:16`（多文件转写对比）。本条只列清单，未改应用代码或派实现。
- 条目 2：已回读 `web/shared/new-feats/copy.js` 和 `tests/e2e/new-features.spec.mjs`。Launcher 构建与新鲜度、6 个 JS 单测、6 个 Python 偏好测试、2 个 Chromium 卡片和结果链用例通过；旧卡文案不能通过新增断言。额外独立对比工具测试 3/4，时间码工具的零差值文字断言失败，未据此宣称工具全绿；`test_tool_windows.py` 因本机缺 `send2trash` 未运行。未验原生 Launcher 安装包。
- 条目 3：两端 bundle 重建及新鲜度通过。当前/旧版本线与隔离预览覆盖通过，新增断言用旧逻辑复验失败。首次 Chromium 整组 7/8：偏好读取竞态用例默认依赖实际版本为 1.13；固定该用例的版本夹具、不弱化断言后，`tests/e2e/new-features.spec.mjs` Chromium 8/8。未实测其他浏览器。
