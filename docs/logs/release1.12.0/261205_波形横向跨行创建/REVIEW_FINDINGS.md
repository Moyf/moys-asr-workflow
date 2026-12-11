# 波形横向跨行创建独立审查

结论：基线 `main` 为 `18d3ca27`。新增修复已复审，无未处置的 Blocker 或 Major。

## Major：短末行会阻止返回上一完整行

- 定位：[`web/editor/media/waveform/input.js`](../../../../web/editor/media/waveform/input.js) 的 `beginCreateCueDrag`。初版先检查当前行宽度，导致鼠标已进入上一条完整行时仍沿用短末行的几何。
- 独立对照：通过 Node 调用 `beginCreateCueDrag` 并派发 `pointermove` / `pointerup`。23 秒媒体、10 秒一行，从末行 21.5 秒拖到第二行的 19 秒；初版错误提交 `[21500, 23000]`，修复后提交 `[19000, 21500]`。
- 处置：先按纵坐标找目标行，再用目标行的宽度校验指针位置；不在目标行内时，仍按上一有效行的横向坐标延伸。新增 Chromium 回归覆盖短末行场景。

独立对照也确认普通 Ctrl/Cmd 与文本打轴都能横向越界创建，单行和同轨碰撞规则不变。未在 macOS/Linux 真机实测。
