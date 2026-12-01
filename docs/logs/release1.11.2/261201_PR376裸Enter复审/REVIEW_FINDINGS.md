# PR 376：裸 Enter 与联动拆分复审

范围：PR head `5a786d80`，目标 `2.0dev@fecbbf88`。原始证据为[评审评论](https://github.com/Moyf/moys-asr-workflow/pull/376#issuecomment-7297173385)和 [Targeted auxiliary tests (1/3)](https://github.com/Moyf/moys-asr-workflow/actions/runs/46428351516/job/141882209526) 作业日志。

| 发现 | 修复与证据 |
| --- | --- |
| 裸 Enter 可从激活字幕编辑区转给删除命令；工具栏按钮收到 Enter 时，命令面板无法打开。 | 录入时拒绝转移，保留激活字幕编辑区的 Enter。旧绑定逐项迁移，保留有效的同项组合、已转移的默认键和其他合法绑定。Chromium 验证旧版允许转移、工具栏未打开命令面板；修复后原生按钮、弹窗、文本输入、设置分组及 Space 行为通过。 |
| `split-style-markers` 的渐进与复制联动拆分改变了副轨文本。 | Windows 上以同一 Chromium、Node 和 Python 环境对照，旧 head 4/6、目标分支 6/6。PR 把主轨拆分模式用于联动副轨的预览与提交。修复后两项通过，副轨仍按切点拆分；独立副轨的渐进、复制和行内 Enter 行为通过原有浏览器用例。 |
| 独立复审发现拆分弹窗自己的捕获监听会在「取消」聚焦时用 Enter 提交拆分。 | 修复工作区与目标分支 `fecbbf88` 均用真实 Chromium 重现：焦点在「取消」，`甲乙丙丁` 被拆为 `甲乙`、`丙丁`。这是弹窗本地快捷键的既有问题，单列交维护者决定是否另修。 |

扩展浏览器验证发现一个旧用例在准备阶段直接将裸 Enter 分配给删除，按新规则失败。夹具改为从旧浏览器配置迁移，继续用 Tab 聚焦设置按钮并按 Enter，验证字幕数据和字词选区保留。

独立复审未发现本次改动引入的 blocker、major 或 minor。独立 Node 45/45、Chromium 定向 5/5。GitHub 作业使用 Ubuntu，修复提交尚未经过远端检查。
