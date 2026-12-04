# 多轨拖动反馈 · 独立审查处置

- 日期：2026-12-01
- 分支：`Moyf/maw-multitrack-drag-feedback`，基线 `origin/main@31b500d1`
- 范围：Issue [#462](https://github.com/Moyf/moys-asr-workflow/issues/462) 第一批；本记录处置独立审查指出的小窗口提示截断。

## F1 · 已处置 · 明细被裁切时无法得知受影响字幕总数

- 发现：`web/waveform.css:366–374` 限高并裁切反馈面板，`web/editor/media/waveform/cue-blocks.js:1005` 原先只逐条列出影响。1280×520 下真实拖动一次移除 26 条译文，面板高 316 px、内容高 564 px，只完整显示前 14 条；用户无法从面板得知其余 12 条。独立复现命令：`python scripts/run_check.py --timeout 120 -- node .artifacts/review-feedback-overflow.mjs`；日志 `20261201T011652Z-acee57d6`。
- 处置：在可见面板顶部优先显示「将影响 N 条字幕」，同一字幕同时移除和解绑仍只计一次。单条提示和逐条波形标记沿用原展示；面板仍不接收指针事件。
- 旧版对照：`python scripts/run_check.py --timeout 120 -- pnpm test multi-subtitle-drag-feedback.spec.mjs --output .artifacts/drag-overflow-red -g 'small waveform clips'`，新增用例在找不到总数摘要处失败（`20261201T011823Z-f7d52556`）。
- 最终复验：`MAW_DRAG_FEEDBACK_SCREENSHOTS=1 python scripts/run_check.py --timeout 240 -- pnpm test multi-subtitle-drag-feedback.spec.mjs --output .artifacts/drag-overflow-final`，6 项通过（`20261201T011955Z-f0d5fb7b`）。同样视口下面板高 316 px、内容高 595 px，13 条明细完整可见；摘要完整可见，距工具栏 12 px、距首条明细 8 px。截图 `.artifacts/drag-feedback-overflow-fixed.png` 已自查。
- 新用例核对中英文摘要均为 26 条，保留 26 个波形范围标记。松手实际移除 26 条并解除 1 项绑定，撤销一次复原；拖回和 Escape 也会恢复工程并清除预览。单条影响不出现摘要。
- `pnpm run build:editor`、`pnpm run check:editor`、`pnpm typecheck`、`node --test tests/test_editor_utils.mjs`（374 项）及 `uv run --no-sync python scripts/check_docs.py` 通过。文档检查仍提示既有日志索引警告；本轮未跑完整跨平台矩阵。

## F2 · 关闭重叠时的 Shift 拖动

- 独立审查复现：合法主轨 `[1000, 2503]`、`[6007, 7500]` 上，先按邻居边界夹住再按 10 ms 写回，向两侧拖动都能造成 3 ms 重叠，服务端保存校验拒绝。
- 处置：关闭「重叠」时，Shift 仍关闭吸附；相邻字幕夹住位移后，直接用同一个整数毫秒位移移动主字幕和字词。帧模式继续用帧适配器。Chromium 回归覆盖两个方向、字词、撤销和序列化时间，并先点击建立锚点后检查 Shift 点击的完整选区。
- 最终复验：`multi-subtitle-drag-feedback.spec.mjs` 与 `overlay-track.spec.mjs` 36/36；独立探针和本地保存实测均确认右拖停在 6007 ms，左拖停在 2503 ms，服务器接受写入。

## F3 · 拖动中保存与错误提示宽度

- 原始回归：按住 Shift 拖动主副绑定字幕，自动保存实际发出 `POST /api/project`，服务器以副轨顺序非法返回 400（Chromium 记录 `20261201T122656Z-77be93ff`）。同一记录中 558 px 视口的 440 px 错误卡片撑破 380 px 的提示栈。
- 处置：普通静默保存等待拖动提交或取消；周期性备份跳过未提交预览；显式保存先结束拖动。错误卡片跟随提示栈宽度，长内容换行。独立复核了 Ctrl+S、文件句柄、周期备份、Escape 后的既有未保存编辑，以及 558/320 px 的 380/288 px 提示栈、关闭按钮和无横向滚动。
- 独立审查追加复现：Shift 尚按住时按 Ctrl+S 实际进入 Ctrl+Shift+S「另存为」；原另存为仍会保存未归序的临时副轨。原生选择器已打开后开始拖动也存在同类风险。两个场景的修复前 Chromium 对照均失败（`20261201T124152Z-e6d1bef3`）。
- 另存为在开始时和实际写入前都使用同一个拖动收口逻辑，覆盖普通下载及选择器／写流等待期间的新拖动。试图确认旧工程时仍先做原有绑定和加载代数校验。
- 最终复验：`multi-subtitle-drag-feedback.spec.mjs` 与 `editor-i18n-save.spec.mjs` 27/27（`20261201T124244Z-bba505e7`）。两条另存为回归检查写入时拖动已结束、副轨已归序，放开鼠标不会提交第二次，撤销可恢复。Editor build/check、TypeScript、`git diff --check` 通过。
