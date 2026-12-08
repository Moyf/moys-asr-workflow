---
name: maw-pr-board-visual
description: 为 MAW-PR维护制作用户专属的交互 PR Board。用户说「把 PR Board 可视化」「交互表格」「把 #420 做成看板」或调整其外观、配色、悬浮反馈及分组时使用。单独要求「刷新 PR Board」时按日更约定更新 GitHub Issue #420。
---

# MAW PR Board 可视化

1. **取当前只读快照。** 从仓库根目录运行 `python .agents/skills/pr-tracker/scripts/preview.py --repo Moyf/moys-asr-workflow --issue 420`，用生成的 `snapshot.json` 和当前 #420 正文整理下方模板数据。核对实际 base、最新 head 的必需 CI、草稿和冲突，并补查未 Resolve 的线程与独立审查普通评论。结合原帖回复区分「待修」「已修待 CI」和「已验证」。不要把旧 head 的结论套在新 head，或把辅助检查算成必需门禁。页首注明 GitHub 与 #420 各自的北京时间；可视化本身不写回 GitHub。
2. **首屏按目标分支分组。** 正式 PR 分成 `main`、`2.0dev`，默认按组内准备度排列，草稿统一放在底部。搜索、筛选、表格及说明放在默认展开的「PR 明细」容器，可从上下两处收起，顶部统计卡始终可见。搜索栏右侧的「复制」按显示顺序复制当前过滤结果中的 PR 编号，包含符合条件的草稿。
3. **统一标签。** 「通过」「可验收」用绿色边框；未处理的审查反馈叫「反馈待修」，用黄色边框。悬停或键盘聚焦时，反馈标签显示有数量、严重度和摘要的 tooltip，CI 标签显示逐项检查结果；均支持 Esc 关闭。点击 CI 标签打开 GitHub 检查页。反馈若只有一个原评论则直达原帖，多个则展开链接。每行隐藏独立详情入口。
4. **固定语义色，沿用 Orca 外壳。** 从 `assets/board.html` 生成。背景、正文、输入框跟 Orca 主题；状态边框由 `.board` 的 `--board-green`、`--board-yellow`、`--board-gray` 等独立 CSS 变量控制。用户指定品牌色时只改这些局部变量；不覆盖 Orca 的 `--chart-*` 或全局主题 token。颜色外仍保留文字。
5. **交付可交互 HTML。** 替换模板中的 `__DATA__` 为安全的 JSON（将 `<` 转义为 `\u003c`），生成新的独立 HTML 放到 `ORCA_CHAT_SCRATCH_DIR`，用 `::orca-visual{file="..." title="..."}` 内嵌。不依赖网络取数；外链只用于打开 GitHub。没有该目录时可交付本地 HTML 路径。检查组顺序、草稿区、绿／黄边框、悬浮摘要和评论链接。

## 模板数据

- `author` 填原始 GitHub login。作者胶囊显示在标题后，`jingkewsword`／`jingke` 显示「荆轲」，`drunkenQCat`／`drunkenQ` 显示「量子猫」，`HermesOfMoy` 显示「埃米」，其余显示原始 login。匹配忽略大小写，`Moyf`／`Moy` 及缺失作者不显示。搜索可用原始 login 或显示名，复制仍只输出 PR 编号。
- 必需门禁全部通过时显示「CI 通过」，等待时显示「CI 等待」，冲突显示「冲突」。人工核验显示「待人工核验」，悬停或键盘聚焦显示具体内容。标签换行时保持间距。

顶层含 `stamp`（数据时间）、`board`（Issue 正文时间）、`prs`（开放 PR 数组），可附 `footnote` 用于单列无 PR 的相关工作。每行使用 `number`、`title`、`short`、`url`、`head`、`author`、`base`、`note`、`draft`、`conflict`、`ready`、`priority`，可有 `item`。`ci` 含 `label` 和 `tone`（`ready`、`pending`、`fail`）；`state` 为 `[标签, 样式名]` 数组，不含草稿和待修标签；`feedback` 为 `[问题摘要, 原评论 URL]` 数组，只放待修反馈；`links` 和 `checks` 为 `[文字, URL]` 数组。

人工核验用 `["待人工核验", "pending", "具体核验内容"]`；旧快照的待核验描述也会显示为简短标签及提示。
