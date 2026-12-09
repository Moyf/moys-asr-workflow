# 新功能卡片启动展示：实现与自审

## 第二轮候选（覆盖下方初轮结论）

- 盲审的三个 Major 已按第二轮候选处理：两宿主在页面头部启动 3 秒总截止，提前记录可信用户操作、失焦与隐藏；展示或错过时终结同标签启动机会，错过不写已读。Editor 服务端工程准备完成所需的自动重载沿用原截止，其他重载不重新授权。
- 同源 opener 新标签的 sessionStorage 可能从父标签复制；通过活跃 opener 的标签标记识别克隆，让新标签获得自己的机会。关闭开关、手动入口、卡内交互、Esc 与遮罩关闭保留。
- `disableOnboarding` 已恢复原义。因自动卡片确实挡住操作，点击行为、帮助入口和命令面板三个测试文件明确各自隔离；不能据此推断其他未跑的 spec 不需调整。
- 旧逻辑对照：基线 gallery 的同标签重载、慢偏好、晚就绪三项失败；延长观察期后，两宿主挂载前可信按键用例也失败，分别见 `.artifacts/checks/20261206T020442Z-46e43028/` 和 `.artifacts/checks/20261206T020546Z-b99b957c/`。新标签去除克隆识别时失败（`.artifacts/checks/20261206T021151Z-cd4bf8ea/`）；事件单元测试禁用可信事件处理时失败（`.artifacts/checks/20261206T021419Z-c9722c5a/`）。上述基线 gallery 对照使用 `HEAD`，不是复原盲审时的第一轮候选。
- Chromium 绿：最终启动路径 15 项（`.artifacts/checks/20261206T021226Z-98aa94e5/`），含两宿主、慢偏好、晚就绪、重载、工程切换、同源 opener 新标签、手动入口与遮罩。修正启动脚本前的完整卡片专项 21 项通过（`.artifacts/checks/20261206T020628Z-8339588e/`）；此后变更仅重跑了上述 15 项，不声称最终版本完整专项已重跑。新增事件 Node 测试 2 项通过（`.artifacts/checks/20261206T021434Z-7284693d/`）。
- 共享 helper 抽查发现点击行为、帮助入口、命令面板各一例被卡片遮挡，按文件显式隔离后相应代表用例通过；媒体布局和真实首次引导各一例不隔离也通过。未跑完整 Chromium 集合，其他测试是否需要单独隔离仍待 CI 或后续验证。
- 两套 bundle 重建及新鲜度检查通过；卡片原有 Node 测试 10 项通过；编辑器模板、打包及卡片 Python 契约合计 74 项通过（`.artifacts/checks/20261206T021856Z-b8965a95/`）；发行说明格式通过，文档检查无新增断链（有既有日志索引警告）。Node v22.16.0 低于仓库声明支持版本。
- 实机边界：浏览器键盘测试使用可信 Playwright 输入；窗口失焦与页面隐藏测试使用合成事件、属性覆盖或 Node 事件桩，未验证真实 OS 切窗和 WebView2。sessionStorage 禁用时无法保证跨重载记忆；无法访问跨源 opener 或 opener 已关闭的克隆场景未验证。
- 双线判断：远端 `main@ceedc532`、`2.0dev@6df5c706`；后者仍有 `checkIdle` / `lastActivity`，需另线适配，本轮未改动。内联副本待发布前统一重生成。

## 遮罩拖拽复审修订

- 第二轮独立复审发现从卡内按下拖到遮罩松开时，Chromium 将 `click` 目标定为 `dialog`，导致误关闭并记录当前卡片。本次只修这一项：可信主指针按下和松开均在卡片外遮罩空白，且属于同一指针，才允许该次点击关闭；取消、失焦和关闭清除手势状态。
- 两宿主定向先红：原实现下两项真实鼠标从卡内拖出均误关闭（`.artifacts/checks/20261206T022647Z-8620b91b/`）。最终绿：两项 Chromium 用例覆盖卡内拖出、遮罩拖入、卡内点击、取消、弹窗打开前已开始的拖拽、随后正常遮罩点击、不透传和 Esc（`.artifacts/checks/20261206T022850Z-c30e94af/`）；关闭前检查未记录已看，正常关闭后检查原有记录语义。
- 拖拽、点击及键盘使用 Playwright 真实浏览器输入；取消事件由测试显式合成，弹窗打开前的按下使用真实鼠标，入口聚焦由测试设置。首次复测一项焦点断言因改由工具栏打开而失配（`.artifacts/checks/20261206T022754Z-80b302fd/`），测试恢复从帮助入口检查焦点后通过。
- 仅重建并检查两个受影响 bundle，均新鲜；`git diff --check HEAD` 无错误。当前 Node v22.16.0 低于项目支持范围，原生 WebView2、真实设备指针取消和完整 Chromium 集合本轮未测；等待独立复审，不自行放行。

## 以下为初轮历史记录

以下描述的实现、自审接受项与测试结果保留历史，不代表第二轮当前状态。

基线 `main@ceedc532`，worktree `maw-startup-feature-cards`。改动：新功能卡片自动弹出改为启动阶段一次展示（前台就绪、无空闲等待、错过不补弹、同标签页重载视为延续），并支持点击遮罩空白关闭。

## 实现

- `web/shared/new-feats/gallery.js`：删除空闲轮询（`lastActivity` / 活动重置 / 1.5s 空闲阈值 / 500ms 轮询），改为启动窗口状态机：
  - 展示条件：偏好读取完成、自动开关开启、存在推荐未读卡、宿主 `readyAndIdle()`、页面 `document.hasFocus()` 且非 `hidden`、对话框未打开且无可见 tooltip；全部满足即展示，最多一次。
  - 错过条件（终态，不再补弹）：用户操作（keydown/input/pointerdown/wheel/dragover/drop，纯 pointermove 不算）、窗口失焦（曾获焦后）、页面隐藏、聚焦宽限（3s）内从未获焦、偏好读取失败 / 手动入口 / 开关变更（沿用 `deferred`）。
  - 会话延续：启动窗口未展示即结束时写入 `sessionStorage` 标记，同标签页重载（含工程切换触发的 `location.reload()`）不再获得新的启动机会；新标签页是新的页面生命。
  - 略过的卡片不写已读（`remember()` 仅在对话框交互时触发，与旧行为一致）。
  - 遮罩点击：原生 `<dialog>` 的 `::backdrop` 命中时 `click` 事件 target 即 dialog 本身，据此关闭并 `stopPropagation()`，点击不穿透到宿主控件（顶层模态本身也保证视觉遮挡）。
- 宿主接线（`editor-new-features.js` / `launcher-new-features.js`）未改动，`readyAndIdle` 语义保留。
- 测试：`tests/e2e/new-features.spec.mjs` 重构首个用例（去掉 clock 空闲快进），新增 9 个回归；`tests/e2e/helpers.mjs` 的 `disableOnboarding` 增加参数默认同时关闭自动卡片（其余编辑器 spec 模拟的「回访用户」本就已读完卡片，避免启动卡片遮挡这些用例），新功能卡片用例用 `{ newFeatures: false }` 显式保留自动弹出。

## 自审 findings

| # | 级别 | 结论 | 证据与处置 |
| --- | --- | --- | --- |
| 1 | 接受的风险 | 无头 Chromium 无法产生真实窗口失焦/后台标签（所有页面恒报 focused+visible），失焦/后台用例用与浏览器同一事件契约的合成 blur/visibilitychange 与 `document.hasFocus`/`hidden` 覆盖驱动 | 探针 spec 实测 `bringToFront`、跨 context、CDP focus emulation、`Page.setWebLifecycleState` 均无法改变 hasFocus，仅 `window.dispatchEvent(new Event('blur'))` 与实例属性覆盖生效；探针已删除。真实 OS 级切窗未验证，列入未验证边界 |
| 2 | 接受的风险 | 每个新标签页拥有独立启动机会：多开编辑器标签时下一张未读推荐卡会在新标签弹出 | `Editor shows the startup card again after an uninterrupted reload` 与 Whole-gap 用例的第二页面行为一致；卡片已读持久化跨页共享，读完后不再弹 |
| 3 | 接受的风险 | `disableOnboarding` 语义扩展为默认同时关闭自动卡片，属测试辅助的集中改动（替代在约 54 个编辑器 spec 各加两行路由） | `tests/e2e/helpers.mjs`；协调者停止未裁决，worker 自行定夺采用集中方案：跨 spec 行为确定性相同、diff 最小、新功能用例以 `{ newFeatures: false }` 显式保留自动弹出；备选的逐 spec 路由仍可在盲审阶段要求替换 |
| 4 | nit | 聚焦宽限计时器只在「其余条件齐备」时武装；就绪状态抖动时实际宽限可比 3s 略短 | `gallery.js` `focusTimer` 单次武装；边界场景（后台加载后就绪抖动），影响方向是更保守地不弹 |
| 5 | nit | 合成（非可信）事件也计入「用户操作」；宿主启动期无合成 keydown/pointer 派发 | `grep -rn "dispatchEvent(new (Keyboard|Pointer|Mouse|Input)" web/` 无结果；测试有意利用该契约驱动失焦/隐藏路径 |
| 6 | 已修复 | 首版测试在 `expect(page.evaluate(...))` 少写 `await`、launcher 重载后未释放读闸门，导致两用例假失败 | 修正后两用例通过；并回补对原始实现的「先红」证据 |

## 验证

- 先红后绿（对未改动 `gallery.js` 重放，新用例失败点均为旧行为弹出/不关闭）：
  - Editor：主流程重构用例（引导关闭后 2.2s 不补弹）、启动展示无空闲等待（指针持续移动中弹出）、失焦后不重放、后台打开不弹、操作后及同标签页重载保持安静，共 5 项红；「不间断重载再弹」与「设置关闭不弹」为保护性绿。
  - Launcher：遮罩关闭、操作后安静 + 重载安静、后台打开不弹共 3 项红（后两项在修正测试自身缺陷后回补红证据）。
  - 红证据日志：`.artifacts/checks/20261205T122124Z-918d983c/`、`.artifacts/checks/20261205T122823Z-250b40a6/`。
- 绿：`tests/e2e/new-features.spec.mjs` 17/17；受影响编辑器 spec（click-behavior、editor-help-srt-burn、editor-command-palette、warma-i18n/presets、marker-editing-gate、ass-frame-green-screen、editor-bundle、github-star、media-controls-layout、subtitle-import-format、open-project-attach/native、cue-color-filter、audio-processing、ass-export、ass-cue-position、ass-preview-geometry、bilingual-label-contrast、burn-video-binding、onboarding）除两条与本次无关的既有失败外全部通过。
- 既有失败（对干净 `main@ceedc532` 复放同样失败，证据 `.artifacts/checks/20261205T124420Z-63158ad9/`、`.artifacts/checks/20261205T135256Z-cc0344b4/`）：`editor-command-palette.spec.mjs:16`（`locator.evaluate` null）、`cue-color-filter.spec.mjs:411`（split-trim 输入值断言）。
- 单元：`node --test tests/test_new_features.mjs` 10/10；`uv run --no-sync python -m unittest tests.test_new_features` 6/6。
- 构建：`pnpm run build:editor` / `build:launcher` 后 `check:editor` / `check:launcher` 均 fresh；`check_docs.py` 无新增断链；`check_personal_paths.py --diff-ref main` 干净。
- CHANGELOG：`prepare_release_notes.py --check-all` 通过。

## 未验证边界

- 真实浏览器/WebView2 的 OS 级失焦、切标签与原生 Launcher 窗口行为（见 finding 1）；e2e 覆盖的是同一事件契约在 Chromium 的表现。
- `MAW_E2E_PYTHON` 相关及全量 1370 用例矩阵未在本机跑（本机全量需约 2 小时且部分 spec 依赖该环境变量），以受影响 spec 定向覆盖替代。
- `blank-editor.html` 内联副本未重生成，按仓库约定待发布前统一处理。

## 分流

`origin/2.0dev` 的 `web/shared/new-feats/gallery.js` 仍是同一套空闲轮询机制（`checkIdle` + `lastActivity`），问题同样存在；其 gallery 已大幅精简（挂载参数、卡片与样式不同），需适配移植。结论：两线都要，本轮以 main 为基线，2.0dev 待放行后另建对应 PR。
