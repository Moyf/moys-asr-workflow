# 波形标记双击创建 · 独立审查

- **范围**：以 `main` 的 `84c5b714` 为基线，独立审查者通读产品及测试的 7 个文件差异；`git diff --check` 通过。未发现需处置的问题。
- **手势**：`web/editor/media/waveform/markers.js` 的轨道双击处理器只在已启用且直接命中空白时添加标记。未达到拖动阈值的松手不再添加；短拖和创建区段仍走原路径。现有标记的定位和快速编辑入口保持原逻辑。
- **双向回归**：`tests/e2e/marker-editing-gate.spec.mjs` 在未修复的基线上因单击意外新增了 `2100 ms` 的标记而失败；修复后 Windows Chromium 的同一 spec 共 4 项通过，覆盖双击只新增一个、现有标记快速编辑、区段拖动、关闭和拖动中取消。浏览器结果来自实现者运行；独立审查者未重跑。
- **文案与构建**：空状态中英文说明、样式注释和未发布变更条目一致；编辑器 bundle 构建与新鲜度、TypeScript 检查和发布文档校验通过。未运行全量测试或其他浏览器。

## 复审反馈：短拖动不应新增单点

- [原反馈](https://github.com/Moyf/moys-asr-workflow/pull/493#issuecomment-7340531430) 的纵向 5 像素真实鼠标操作在修复前误新增单点。移除短拖动的单点回退：不足 150 ms 不新增标记；空白处双击仍创建单点，合格的横向拖动仍创建区段。
- 同一真实鼠标断言修复前失败、修复后通过。`marker-editing-gate.spec.mjs` 与 `markers-batch.spec.mjs` 在 Windows Chromium 合计 18 项通过。
