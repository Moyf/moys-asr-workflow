# AGENTS.md

## 核心原则

- **不要默认用户提出的问题定义就是正确的**。你先分析用户真正想解决的底层需求，判断有没有把症状误认为原因、把手段误认为目标。如果存在更值得解决的问题，直接指出来。
- **先读再改**：以当前工作树为准，读相关实现、直接调用方与现有测试，找最小正确改动。
- **优先复用**：沿用现有模块与约定；够用就不加依赖、不为假设需求新增抽象、不顺手重构。最小改动不能削弱安全、防数据丢失、可访问性或用户明确要求。
- **验证变化**：先判断改动影响什么。行为变化用能覆盖实际场景的测试或实测验证，已有结果仍适用就复用。证据充分即可停止，仍有具体疑点再[按影响扩大验证](docs/engineering/DEBUG_WORKFLOW.md#按变化选择测试层)。
- **本地提交与交付分开**：本地 commit 可保存未完成或尚未验证的工作。留意误带的文件和隐私信息，无需逐笔跑测试、独立审查或同步上游。

## 项目目标

`moys-asr-workflow`（简称 **MAW**）是一个刻意收窄的、可公开分发的 ASR 工作流。正式主流程仍是 Qwen ASR API；当前分支另提供 Launcher 与 CLI 的实验性本地模型入口，具体模型和运行环境见本分支用户指南：

```text
本地媒体 -> ASR API 或实验性本地模型 -> SRT + .mosp 工程 -> 本地浏览器编辑 -> 导出
```

它不是完整的 ASR 平台。不要在没有明确需求时继续引入其他识别引擎、模型下载管理器、剪辑软件脚本、比较工具或任何个人工作流资产。

## 文档

以当前工作树的规则和正文为准。已知目标时直接阅读；查找资料用[文档索引](docs/INDEX.md)。

用户用法维护在 `docs/user/`，工程说明维护在 `docs/engineering/`。相关变更更新已有正文；说明仍准确时保留原状即可。

## Agent 技能

`.agents/skills/` 存放面向 Agent 的一体化流程技能，当前有 `maw-subtitle-pipeline`（长视频切分 → 转写 → 硬字幕烧录，含首次 key 配置、GPU 编码器选择与耗时/费用基准）。替用户执行这类批量出片任务时直接按该技能操作，不要临时拼 ffmpeg 与内部模块调用。

维护开放 PR 的滚动跟踪 Issue（状态、合并就绪度、归档）时使用 [`pr-tracker`](.agents/skills/pr-tracker/SKILL.md)。采集和预览只读；编辑跟踪页与实际合并分别授权。

生成或维护 GitHub #420 的交互看板时，使用开发者工具技能 [`maw-pr-board-visual`](.agents/skills/maw-pr-board-visual/SKILL.md)。模板跟随仓库维护，生成的快照留在本地。

共享计划放 `docs/plans/`，有共享排查价值的记录放 `docs/logs/`，本地临时输出放 `.artifacts/`。历史日志用于追溯当时经过。

新共享日志按 `docs/logs/INDEX.md` 的当前基线放入 `docs/logs/release<version>/<YYMMDD>_<主题>/`，表示该版本之后的开发；子文件夹用 6 位日期前缀 + 下划线 + 可读主题命名（2026-10-15 起）。个人待办、本机开发范围和原始输出留在本地。关键文档仍必须登记主索引；日志索引漏登记只提示。确认发布成功后更新日志目录提示，后续记录归于新版本之后的开发。

新建、移动、退役或分类有疑问时，查阅[文档约定](docs/README.md#doc-policy)。交付评审时同步相关入口、引用，并按改动范围完成对应检查。

## 先读这些文件

先读根规则，再按本次变更范围选择相关文件。

```text
README.md                          # 新用户的安装和最短路径
docs/user/WORKFLOW.md              # 全流程、参数、排错
docs/engineering/JSON_SCHEMA.md    # JSON 工程契约
maw_gui.py + maw/cli.py            # 公开 CLI 与命令分派（指南见 docs/user/CLI.md）
maw/asr/qwen.py                    # API 转写入口（高级命令：python -m maw.asr.qwen）
edit.py + maw/waveform.py          # 单文件编辑器生成和波形缓存
server-editor/serve.py             # 推荐的 localhost 编辑器
web/editor-scripts.txt             # 编辑器源码装配顺序
web/editor/ + web/shared/          # 编辑器领域模块与共享能力
web/launcher/                      # Launcher 前端
docs/user/LOCAL_ASR.md             # 本地 Qwen3-ASR / FunASR CLI
```

`web/` 是编辑器和 Launcher 的前端源码目录。页面从 bundle 加载主脚本；改了 JS、装配清单或构建配置，先重建受影响的 bundle，再检查新鲜度：

- 新功能卡片改动（注册、文案、演示、动作、入口或分页）先看[新功能卡片编写与验收指南](docs/engineering/NEW_FEATS_AUTHORING.md)，并用 Editor / Launcher 的受影响入口复核。
- 编辑器：`pnpm run build:editor`，再 `pnpm run check:editor`。装配与领域分工见[编辑器源码地图](docs/engineering/DEVELOPMENT.md#编辑器源码地图)；新业务写进所属领域，不扩大入口。
- Launcher：`pnpm run build:launcher`，再 `pnpm run check:launcher`。装配顺序见 `web/launcher-scripts.txt`；`batch.js` / `postprocess.js` 独立加载，经 `window.MAWLauncher` 接入。

bundle 与 `.meta.json` 不入 Git。源码入口会校验并自动重建过期产物（需要 Node 与 `pnpm install`）；发布包预先构建，运行不需要 Node。CSS 与 HTML 模板仍在渲染时读取；开发时可用 [dev / watcher 命令](docs/engineering/DEBUG_WORKFLOW.md#开发入口与-bundle)。

**但现行约定是：除非维护者主动要求，不要生成 `blank-editor.html`。**
它是生成产物、体积大，且每次重生成都会带来上百行噪声 diff，review 时淹没真实改动。
改了 `web/` 就提交源码（esbuild 产物不进 Git，无需提交），并在 PR 描述里注明「内联副本待发布前统一重生成」；
发布检查时再一次性重生成，并核对 `git diff --stat blank-editor.html` 符合预期。

便携单 HTML（`file://`）形态已弃维护，计划在 2.0 移除；不再为该形态专属行为投入修复，相关测试按具体覆盖范围处理并记录证据，见 [便携模式回归分析](docs/logs/release1.10.0-beta.2/261106_便携模式回归弃维护/回归分析.md)。

```powershell
uv run python edit.py --blank
```

不要手改 `blank-editor.html` 内联副本。所有文本文件必须保持 UTF-8 与 LF（`\n`）换行，包括 Windows 上编辑的 `.py`、`.js`、`.html`、`.md`、`.yml`、`.ps1` 等文件；禁止提交 CRLF（`\r\n`）。不要依赖开发者机器的 `core.autocrlf`，以仓库 `.gitattributes` 的 `eol=lf` 规则为准。

## 开发与验证

环境准备、检查命令和发布前要跑的开发测试见[开发检查](docs/engineering/DEVELOPMENT.md#开发检查)；Agent 按[有界输出与分层调试](docs/engineering/DEBUG_WORKFLOW.md)执行：

- 自动化用 `uv run --no-sync`；测试通过 `python scripts/run_check.py --timeout <秒> -- <命令>`，保留完整日志，只读有界摘要和必要失败片段。按本次范围设预算，连续两轮同类失败先分析，不循环重跑。
- diff 先看范围再读选定源码，不整份读取生成物。长驻服务必须独立启动、用完终止；禁止用 Bash 后台 `&` 启动服务。

### 浏览器验证

- 交互变化要在真实浏览器里操作受影响的入口并核对结果（手动或相关 Playwright 用例）。只启动服务、跑单测或检查 DOM 存在不算交互验证。
- Launcher / 编辑器布局变化要截图自查并实测受影响的间距或尺寸，见 [UI 间距约定](#ui-间距约定)；截图不替代交互验证。
- 若环境受限或浏览器检查反复卡住，保留其他验证结果，将未完成的浏览器检查标为「未验证」，给出原因及人工复核的操作和预期；不反复重跑，不报通过。

### Playwright e2e 运行纪律（防长命令挂起）

优先跑受影响的 spec；全量 Chromium e2e ≤ 15 分钟，单 spec ≤ 10 分钟。中断或失败后重跑前按 [E2E 排查与清理](docs/engineering/E2E_SERVER_HANG.md#清理)核对并清理残留，只清本 worktree 的进程。

## 日常 CI 与辅助巡检

- PR/main 的日常合并结论以 `Change acceptance` 所选阻塞检查为准；不得把它表述为完整测试全部通过。
- 完整双平台矩阵保留每周/手动辅助巡检，Windows预览按打包/启动/运行时相关变化或手动请求；不因保守而恢复每个PR/main的完整Node、Python、媒体或E2E叠加执行。
- 辅助任务失败须保留首次证据并据实说明，但不要求无关PR顺带修复全部历史红灯。与当前改动直接相关的失败、已知安全或数据损失风险仍须明确处置，不能凭“辅助”自动免责。
- 所选阻塞项缺报告、错SHA、取消或意外skip仍失败；发布仍遵循原Windows阻断与辅助平台警告政策。不得擅自修改远端分支规则或批量更新其他PR。
- 策略、准入与验收见[开发概览](docs/engineering/DEVELOPMENT.md)和[CI门禁纠偏方案](docs/plans/CI_GATE_CORRECTION.md)。

## 测试反馈任务的持久化流程（显式启用）

`feedback-issue-triage` 仅在用户明确启动测试反馈收集时启用，固定口令为「测试反馈」；明确说「记录到反馈账本」「整理测试反馈」「按 triage 处理」或直接调用技能也启用。口令须表达当前操作意图，引用、讨论触发词或否定请求不触发。日常问答、报错解释、只读调查、「帮我看看」「查一下」「是不是 bug」「用户反馈了个问题」、日志/截图以及一次询问多个问题，都不因此建账本、写调查文档或改索引。泛称「记录一下」「收口」「发 Issue」只按其明确范围处理，不自动扩展为 triage；只有其他明确授权的文档任务或适用的开发/发布要求，才另行落盘。

同一已启用任务的后续条目无需重复口令；结束、退出或换话题后不继承。用户说「只回答，不记录」时停止记录。附件说明和启用流程都不授予实现、提交或创建 Issue 的权限。启用后按 [feedback-issue-triage](.opencode/skills/feedback-issue-triage/SKILL.md) 先记账后调查、按主题分账，验证按层记录；证据不足不报已修复。

## PR 自审与报告

提 PR 前按改动范围审查完整差异，关注正确性、边界、回归、测试有效性及适用的跨平台和仓库约定。复杂或高风险改动必须由未参与实现的审查者复核；普通小改动可按风险自审。审查发现应有可核查的依据。阶段性本地提交不受此门槛限制。

- 改动官网源文档、映射或配图时，提 PR 前完成适用的[官网文档一致性检查](docs/README.md#提交与验证)；检查和构建在隔离目录从当前工作树生成，无需提交生成副本。
- 测试应验证实际行为；对关键回归可按风险选择旧逻辑对照等方法，不要求所有新增测试回退验证或一律运行 E2E。
- 真实缺陷修复并复验；未处理的问题和接受的风险在报告中说明。仅有共享追踪价值时写入日志，不为 nit 强制建账。
- 在 PR 正文或紧接着的评论中给出自审结论和验证证据。说明实际测了什么、结果如何，区分失败和未测。相关测试未跑时，写清原因、尚未确认的行为和补验方法，方便维护者接手。未跑全量不妨碍提 PR。未解决的严重问题须明确标出，不应作为可合并成果交付。

详细步骤与分诊标准见[开发概览的 PR 自审](docs/engineering/DEVELOPMENT.md#pr-自审)。

## 批量改动的人工核查清单

多条目、需维护者逐项实测时，按 [verification-checklist](.opencode/skill/verification-checklist/SKILL.md) 写 Markdown 清单，不在对话罗列。Agent 只写 Markdown，不手写 HTML；源清单须校验，生成页须用浏览器打开且不入库；不为单次清单改模板。

## Codegraph 使用注意

- 在本仓库调用 `codegraph_explore` **必须显式传 `projectPath="<工程路径>"`**。省略时使用会话默认项目，可能落到父级混合索引，返回其他仓库的代码并造成误改。
- 主仓库索引不能代替当前 worktree 源码；索引核对与复用见 [Codegraph 排查](docs/engineering/DEBUG_WORKFLOW.md#codegraph-排查)。

## 代码与安全约束

- 人类贡献者使用自己的 Git 身份，首次配置或切换身份时确认即可。署名遵守仓库 CLA。Agent 不得擅自将自身、其他 AI 或自动化工具列为作者、共同作者或贡献者，包括自动添加此类 `Co-authored-by` 尾注、署名或推广链接。
- `.env` 只存本机 Key；绝不读取、打印、提交或放进测试夹具。
- 不加入媒体、识别结果、波形 sidecar、截图或个人绝对路径。
- 引用报错、日志原文时同样必须脱敏本机路径，用户名就藏在 `C:\Users\<名>\…` 里：路径截断为 `…\npm-cache\…`、`<用户目录>\AppData\…` 这类形式。
- 记录验证 / 复现位置（worktree、复现环境）用分支名 + 短哈希或泛称（如「另一干净 HEAD 工作树」），不写本机绝对路径。
- 准备 PR 时，在推送前集中[核对待共享的历史和最终差异](docs/engineering/DEVELOPMENT.md#pr-提交前检查)。提前推送开发分支时，也应在内容首次离开本地前排除敏感信息。后续只需关注新增或变动的部分。
- 本地服务器必须只监听 `127.0.0.1`；不可改成任意本地文件浏览或任意路径写入接口。
- JSON 的 `segments[*].start/end/items[*].start/end` 都是整数毫秒。修改 schema 必须同步更新 `docs/engineering/JSON_SCHEMA.md`、测试与 changelog。
- `waveform` 是可重建缓存，不能变成工程唯一真源；`segments` 才是字幕真源。
- 删除文件时移入回收站，绝不使用 `rm -rf`。
- 共享工作区操作前后检查状态，只改本任务文件；不用 `git reset` / `git clean` 覆盖他人 WIP。

## UI 间距约定

- 新增按钮、输入框、提示行等 UI 元素时，必须与上下相邻元素保持垂直间隔（用 `margin` 或父容器 `gap`），不得紧贴；移动、新增一行按钮或区块后，要检查它与上方元素的间距。
- 注意本项目 `.field` 只有 `margin-top`（没有下边距）、`.hint` 是 `margin: 0`：紧跟在 `.field` 后面的提示行 / 按钮行 / 独立区块必须自带 `margin-top`，不能指望对方留白。
- 间距验收必须记录实测数据（如 `getComputedStyle` 的 `marginTop`、相邻元素的实际像素距离 ≥ 8px），不能只看截图。
- 改 `tools/` 浏览器工具页（含脚本生成页）前，必须先读并遵循 [工具页规范](tools/TOOL_PAGE_GUIDE.md)，按文末清单自查。工具页文字不得小于 **11px**；Markdown 展示复用 `tools/shared/` 的 Marked + DOMPurify 封装；新增或调整工具后同步相关 README 与 `tools/catalog.js`，用生成脚本更新并检查离线说明副本。

## 双线 PR 分流

合并前在 PR 正文或审查结论中写明一个去向：`2.0 only`（仅 `2.0dev`）、`1.x only`（仅 `main`）、`两线都要`。以改动是否适用于另一条线为依据；PR 的当前 base 只表示本次合入目标。

标为 `两线都要` 的修复，在验收本次修复时同步建好并链接另一条线的对应 PR；如果另一线已经有等价修复，就记录对应 PR 或提交及验证证据。不把这项判断留到下一轮跨线盘点。

## PR 描述：先让 reviewer 看懂

正文写整体改动，不复述 commit 流水账。
涉及可见改动时，把实际前后对比或演示放在 PR 正文，见[视觉证据约定](docs/engineering/DEVELOPMENT.md#pr-视觉证据)。

提 PR 前确认目标分支（base branch），fetch 最新目标分支并检查冲突；需要时解决冲突，不得固定使用 main 或擅自更改 PR 目标。在 PR 正文或紧接着的评论中报告检查的目标分支、是否有冲突及其处理结果；无法检查时说明原因。无需为每次本地提交同步或合并目标分支。

修复现有 PR 的 CI 回归或审查指出的问题时，完成相关验证后可直接同步目标分支、提交修复并普通推送至该 PR 的现有分支，不必逐次确认。


1. **先说问题和结果**：标题写用户可感知的修复；开头两句交代触发场景、旧行为与期望行为。路径、布局或数据问题优先用一个最小前后对照，不铺背景。
2. **正文默认四段**：「为什么改」→「改了什么」→「验证」→「边界 / 待确认」。目标是首屏能判断目的与风险；每段 2–4 条，每组最多 5 条。简单 PR 可合并小节，不为凑模板加内容。
3. **只留审查必要信息**：改动按行为归纳；复杂链路最多列 3 个关键入口与审查点，不逐文件解释。原始日志、调试经过、完整命令矩阵放关联记录或折叠详情，不塞主文；关键命令应可复制，远端 reviewer 无法访问的本地路径不能作为唯一证据。
4. **验证说实话且不刷屏**：按层简述验证结果，只列与改动相关的失败和缺口，写明影响及下一步。局部重跑通过不等于整组通过，本地通过不等于 CI 或人工通过；影响判断没有证据时不要写「无关」。
5. **收尾给明确边界**：只写本次重要限制、不包含的工作及必要验收步骤（通常 1–3 步）；无待确认就省略。涉及前端源码时注明「内联副本待发布前统一重生成」。长正文用 UTF-8 文件提交并回读核对，沿用提交署名与个人路径约束。
6. **GitHub 文本不用 `#数字` 作条目序号**：Issue/PR 正文与评论里 `#数字` 会被自动链接成同仓库引用，条目序号用「条目 N」等文字形式；真实的 issue/PR 引用才用 `#`。

## 发布检查

有明显用户感知的改动必须写进 CHANGELOG，按 PR 或 branch 的整体结果汇总。小节归属：行为与体验改进进【✨ 提升】，问题修复进【🐛 修复】，行为与默认值变化进【🔄 变更】；只有完整的新能力才进【🚀 全新特性】，不确定时放提升，由维护者上调。开发期间为完成某特性产生的内部修复并入该特性，不单列；已发布版本不回改。

日常 PR 把新条目写入 `CHANGELOG.md` 顶部的 `## [未发布]`。发布后若该区尚未建立，就按这个标题原样补上。发布脚本只识别 `未发布`，会把 `## [Unreleased]` 当成无效版本，导致 `Blocking / release` 失败。凡改动 CHANGELOG，提 PR 前运行 `uv run --no-sync python scripts/prepare_release_notes.py --check-all`，并报告结果。

条目面向用户，默认一句话「**简短标题** ： 结果」。不写实现细节、根因、重试过程、测试与边缘情况；操作步骤和限制放用户指南，技术细节放工程文档或日志。

发布前确认：版本号、`CHANGELOG.md`、README 命令与 `blank-editor.html` 相互一致；含 `web/` 或模板变更时此时才运行 `uv run python edit.py --blank`；跑完上述测试；扫描 `.env`、媒体与个人路径；确认 `LICENSE` 与 `THIRD_PARTY_NOTICES.md` 仍正确。新增远端、发布相关的推送、打 tag 或创建 GitHub Release 均需维护者明确授权；日常更新已开启的 PR 按上节执行。

Release 正文只从 CL 生成；[正式版归档与校验](docs/releases/README.md#正式版归档)是发布门槛，beta / rc 不新增归档，补丁版本须声明系列基础版本。正式版分别核验 [GitHub Release 和官网](docs/releases/README.md#正式版收尾门槛)；仅官网失败则报告「安装包已发布，官网待同步」，只重试 Pages，不重打包、不撤回 Release、不移动 tag。

## 上游关系

MAW 从一开始就是独立项目。需要引入外部代码时，逐项审查、补测试并更新文档；不要整目录覆盖或带入开发者机器上的配置、缓存与辅助工具。

## 代码协作

有时候多个 Agents 会同时开工，遇到文件变动的情况不用慌张。
