# 热词提取规则调优：审查修复与复验

## Major

- [原审查](https://github.com/Moyf/moys-asr-workflow/pull/491#issuecomment-7333544532)：独立模板命中的「白银」「白银钥匙」分别导出；唯一有模板支持的「苦痛镇」保留作主词，「痛镇」只作为变体。用公开 `--resume --no-ai` 验证；旧实现缺失「白银钥匙」「苦痛镇」。
- 原审查：离线工具说明过期；从旧头解出干净副本运行 `node scripts/build-tool-docs.mjs --check` 失败，重建后通过。Chromium 离线弹窗读到两次事件加分及独立道具说明。
- 独立复核：两个完整地名各有截断证据，不代表地名本身不同。旧修补分别导出「苦疼镇」「苦痛镇」；复验 `test_resume_keeps_fuzzy_place_variants_in_one_exported_candidate` 只导出「苦痛镇」，保留其他三种写法作为变体。
- 独立复核：`欢迎来到新城,快跑！` 曾导出「新城,快跑」，`欢迎来到New Avalon!` 曾导出「New」。复验 `test_resume_does_not_export_welcome_dialogue_or_partial_place_names` 通过；两种逗号都只导出「新城」，多词地名不自动截成首词。

## 小项与边界

- `回家吧.` 与全角句号同样降权；`获得7` 与 `获得 150` 同样不回落为候选。两条扩展用例均有失败对照。
- 首次提交的真实缓存数据已标为历史快照；最终规则未复跑原录像缓存或在线 AI。截断归组依赖唯一模板长词的启发式证据，不等同于 OCR 真值。
