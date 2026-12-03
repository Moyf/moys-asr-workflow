---
name: pr-tracker
description: "维护 MAW 的 GitHub 开放 PR 滚动跟踪 Issue。用户说更新 PR 跟踪页（例如更新 #420）、看哪些 PR 可以合并、核对最新 head/冲突/CI 或整理已合并归档时使用。Issue 编号可更换；单条 PR 的代码审查、测试反馈分诊和实际合并不是本技能。"
---

# PR 滚动跟踪

1. 先确认目标跟踪 Issue，用户给出的编号/URL 优先；在专用 Orca 工作区可用它关联的 Issue。没有明确入口时询问，不猜代号。
2. 阅读[维护规范](../../../docs/engineering/PR_TRACKER.md)。从仓库根运行只读采集器（Python 3.11+、已登录的 `gh`，无额外依赖）：

   ```powershell
   python .agents/skills/pr-tracker/scripts/preview.py --repo Moyf/moys-asr-workflow --issue 420
   ```

   首次接管可加 `--since YYYY-MM-DD` 补查历史。输出在 `.artifacts/pr-tracker/` 的独立目录：`changes.md` 是变化和建议核对项，`issue.md` / `archive.md` 是预览稿；`snapshot.json` 有检查、原输入摘要和归档评论 ID。`archive.md` 无新增时不要更新归档。
3. 先读变化和异常，再定向核对最新 head 的评审、CI 和目标分支策略。不要把脚本表格当合并建议或直接替代已有主帖。#420 的可见格式保留 emoji 准备度图例、1.x / 2.0 分区、各自表格及折叠详情；人工布局模式下用 `open-prs.md` 对照更新 `issue.md` 的可见内容，不能只发布新隐藏基线。其他跟踪 Issue 已有约定格式时同样沿用。
4. 只读问题直接答复。明确要求更新时，按规范补人工判断、验原稿未被改动、以文件发布并回读。更新同一天已有评论，不重复发；无变化不搅动归档。该流程不合并 PR，不开自动任务。
