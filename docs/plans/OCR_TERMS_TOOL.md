# 视频术语提取工具（OCR → 热词）计划

目标：游戏录像经 OCR 提取专有术语候选，AI 语义筛选 + HTML 人工确认后汇总为热词表，供 ASR 转写与后续 AI 处理使用，减少「真希→珍惜」类同音错字。

- 2.0 进展：单视频提取已接入[工具箱](../user/TOOLBOX.md#画面热词提取)和[转写页](../user/LAUNCHER_GUIDE.md#进阶功能)，可将确认的候选带入本期补充，再复制到长期专题。共用实现位于 `maw/terms/`。
- 完整分支提交前复核补齐 AI 推荐、v3缓存/证据发布、扫描连续性与导出边界，实际验证及未测范围见 [独立复核](../logs/release1.11.0/261110_工具页规范同步/REVIEW_FINDINGS.md)。该记录仅覆盖 M1 独立工具。
- 完整规格、边界与合并预留点见 [tools/term-extract/SPEC.md](../../tools/term-extract/SPEC.md)。
- 依托现有能力：OCR runtime（PP-OCRv6 tiny/small）扩展 raw-blocks 通用 `scan` 模式；工具箱 AI 处理的 LLM 通道；热词校验规则。
- 多视频合并、HTML 确认页和 TXT 导出仍由独立工具提供。编辑器内的专名校对见[编辑器指南](../user/EDITOR_GUIDE.md#专题热词)。
