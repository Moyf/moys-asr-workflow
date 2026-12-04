# MOSP 导入弹窗选中态与确认文案 · 提交前审查

- 日期：2026-12-01
- 分支：`Moyf/maw-mosp-import-choices`（基线 = origin/main `31b500d1`，无落后提交）
- 范围：已有工程时拖入 `.mosp` / `.json` 的导入弹窗——两个选项的选中态与右下角确认文案

## 问题与现象

当前工程已有副轨时拖入另一份工程，点「使用工程字幕作为副字幕」：

- 实际业务动作是替换副轨（`commitMultiSubtitleImport` 按 `existingTrackId` 判定），但 `aria-pressed` 亮在「打开工程」上；
- 再点「打开工程」，右下角确认按钮仍显示「导入」，看不出这次确认会替换整个工程。

根因：`prepareMultiSubtitleImport` 用 `existingTrackId ? 'replace-extension' : 'extension'` 写 `pending.choice`，
而按钮选中态又由 choice 的业务含义反推；工程导入的「作为副字幕」因此落到了左侧「打开工程」按钮上。
确认按钮文案此前从未随选择变化。

## 改动

- `web/editor/io/editor-multi-import.js`：新增 `syncMultiImportChoice`（选中态与确认文案的唯一写入点）与
  `selectMultiSubtitleImportChoice`（写 choice + 选对应预览 + 启用确认）。工程导入的「作为副字幕」固定为
  `extension`；SRT 路径仍由 `existingTrackId` 默认 `replace-extension` / `extension`。确认时分发与
  `commitMultiSubtitleImport` 的替换判定不变。
- `web/editor/media/editor-wiring-media-inputs.js`：两个选项按钮只提交行为，不再各自改 DOM。
- `web/shared/editor-i18n.js`：补 `使用工程字幕作为副字幕`、`替换副轨` 英文；确认按钮复用已有「打开 / 导入」。
- `docs/user/MULTI_SUBTITLE.md`、`CHANGELOG.md` 同步。

## 验证（实际执行）

- 双向红绿：先写 4 项 Chromium 用例跑旧代码——3 项失败（选中态错亮、确认文案仍是「导入」、英文缺词条），
  修复后 `tests/e2e/open-project-drop.spec.mjs` 11 passed。
- `tests/e2e/multi-subtitle.spec.mjs` 102 passed（SRT / LRC、无副轨与有副轨路径）；`overlay-track`、
  `editor-i18n-save`、`layout-feedback` 共 45 passed。
- `pnpm run check:editor`（fresh）、`pnpm run typecheck`、`node --test tests/*.mjs`：1356 项，19 项失败；
  stash 后在干净 HEAD 跑同一批 6 个失败文件仍为 18 项失败（ASS 逐字坐标 / 手动帧、对比工具、Launcher 反馈与
  断句偏好、文稿匹配浏览器用例），与本次改动无关。
- `scripts/prepare_release_notes.py --check-all`、`scripts/check_personal_paths.py --diff-ref origin/main`、
  `git diff --check` 均通过。

## 独立审查（子代理，只读）

结论：无未处置 blocker / major。核对了业务等价性（`existingTrackId` 判定不变）、空 pending、重复点击、
取消 / Escape / 背景点击、弹窗打开时切换语言、i18n 动态 `textContent` 的 MutationObserver 翻译路径、
LF 编码、个人路径与署名。

nit 处置：

| # | 内容 | 处置 |
| --- | --- | --- |
| 1 | `syncMultiImportChoice` 里 `replace-extension && projectImport` 分支当前不可达 | 接受：保留为防御，避免未来再次把副轨替换点亮到「打开工程」；注释已说明归属 |
| 2 | 用例只验证副轨内容被替换，未验证轨道身份保留 | 已处置：断言 `trackIds === ['extension-1']` 与 `bindings === 1`，用例通过 |
| 3 | 英文模式只覆盖切换选项，未覆盖取消后重开 | 已处置：用例补取消后重开，断言英文文案与确认禁用 |
| 4 | `CHANGELOG` 未发布区存在基线就有的重复「🐛 修复」标题 | 接受：基线遗留（`git show HEAD:CHANGELOG.md` 可见），不在本 PR 合并标题 |
| 5 | 官网副本 `website/src/pages/docs/multi-subtitle.md` 仍是旧说法 | 接受：按 `docs/README.md`，功能变更无需提交官网副本 |
| 6 | 英文长文案下的弹窗布局未验证 | 已处置：见下 |

布局实测（临时 Playwright 脚本，未入库，产物在 `.artifacts/maw-layout/`）：1280 / 900 / 760 / 500 px 视口下，
选项行宽 368.8 px（`scrollWidth === clientWidth`，无横向溢出），「Use project subtitles as secondary subtitles」
按钮单行 30 px 高；选项行→预览间距 8 px、预览→操作区 16 px；1280 px 截图 `mosp-import-en.png` 人工确认。

## 未验证 / 边界

- 预览区的统计句（如「工程字幕 N 条」「副字幕 N 条 · 自动绑定 M 条」）与工程导入的说明句仍无英文映射，
  这是本次之前就有的缺口，各模式一致；本 PR 只保证两个选项与确认按钮的英文可用。
- 弹窗标题仍是「导入字幕」，仅在确认按钮上区分「打开 / 导入」。
- 浏览器交互验证为 Chromium + 便携 `blank-editor.html`；未实测 Server 模式与 macOS。

## 后续验收反馈 · 分段槽与默认打开

- 复用 Launcher 工具箱的分段样式，移走通用操作按钮样式；首次焦点放到标题，仅实际 Tab 到选项时显示焦点描边。维护者已确认样式。
- 独立复核发现通用弹窗的 360 px 最小宽度会裁切 320 px 视口的外框；只覆盖此弹窗的最小宽度，新增断言检查整个弹窗入屏。
- MOSP/JSON 每次打开选择弹窗都默认选中「打开工程」，只有确认才会切换；取消重开不沿用「作为副字幕」。SRT 的原默认和选择行为保持。
- 红测 `20261201T124822Z-b895e16a` 复现默认选项和弹窗外框两处失败。最终 `open-project-drop` 与 `open-project-native` Chromium 14/14 通过（`20261201T124923Z-7e881922`），Editor 构建、新鲜度和 TypeScript 通过。
- 最终独立复核确认默认选择只更新待确认状态，切换仍只从确认事件执行；窄屏断言覆盖整个对话框，无待处置项。
