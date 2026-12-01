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
