# 2.0lab 合流与 37 个来源 PR 核对

2026-12-29 · 2.0 only · [合流 PR #643](https://github.com/Moyf/moys-asr-workflow/pull/643) · [首轮联合验收](../261223_2.0实验分支/2.0lab.checklist.md) · [此前 1.x 补迁](../261229_双线迁移补漏/README.md)

## 合流结果

2026-12-29 13:47（UTC+8），`2.0lab` 已合入 `2.0dev`。**37 个来源 PR 均为 `MERGED`，无待关闭条目。** 此前已合入 15 个，剩余 22 个随 #643 合并由 GitHub 自动标为已合并，未手动关单或删除分支。

| 步骤 | 两个父提交 → 合并提交 | 最终检查 |
| --- | --- | --- |
| 补齐 lab · [#699](https://github.com/Moyf/moys-asr-workflow/pull/699) | [1b76b79cb](https://github.com/Moyf/moys-asr-workflow/commit/1b76b79cb776079c563fe55abca4114f4e471f28) ＋ [e61b763c7](https://github.com/Moyf/moys-asr-workflow/commit/e61b763c7d8435ab920de44a1e1a4dec74375c4c) → [a93699cb8](https://github.com/Moyf/moys-asr-workflow/commit/a93699cb842eb5df689c9930c50a59605fec57a3) | 21 项通过。[五组联测](https://github.com/Moyf/moys-asr-workflow/actions/runs/52454515369)保留 54 份文件、1,026 条浏览器用例。[Windows 预览](https://github.com/Moyf/moys-asr-workflow/actions/runs/52454515427)通过。 |
| 合入 dev · [#643](https://github.com/Moyf/moys-asr-workflow/pull/643) | [3e4619ba3](https://github.com/Moyf/moys-asr-workflow/commit/3e4619ba3a2223971c5647c97295661f24d2bc31) ＋ [a93699cb8](https://github.com/Moyf/moys-asr-workflow/commit/a93699cb842eb5df689c9930c50a59605fec57a3) → [dff3c7bf7](https://github.com/Moyf/moys-asr-workflow/commit/dff3c7bf73e0e0bce3b53247d28929c617fdd29b) | 19 项通过，1 项按计划跳过。[主门禁](https://github.com/Moyf/moys-asr-workflow/actions/runs/52456026253)、[Windows 预览](https://github.com/Moyf/moys-asr-workflow/actions/runs/52456026260)、[Starlight 并装和独立 1.x 安装器预检](https://github.com/Moyf/moys-asr-workflow/actions/runs/52456026264)、[合入后检查](https://github.com/Moyf/moys-asr-workflow/actions/runs/52459163921)通过。 |

合入后重新读取 37 个 PR 的目标、最新提交和 GitHub 记录的合并提交，与[来源表](#来源表)逐一一致。所有来源头都在 `dff3c7bf7` 的历史中，表中最右列可直接追到 GitHub 认定的合并提交。#585 仅提供 1.x 安装器预检所用的固定版本，不在本次清单中。

- 两次合并及各自的 CI 试合并都指向文件树 `349e3da464eabe1b54614881f1f55365e20520f5`。#643 对 dev 变更 818 个文件，影响面超出定向辅助选测范围，按仓库约定跳过该作业。它不计作通过，具体覆盖见 #699 同一文件树的联测和下方[验证记录](#验证记录)。
- GitHub 首次未能分配 macOS ARM64 机器，排队 15 分钟后取消。保持提交不变，单独[重跑 macOS 作业](https://github.com/Moyf/moys-asr-workflow/actions/runs/52456026264/job/162280129134)后通过。真实构建在 GitHub 执行。
- 本机 Node 全量 2,333 项、Windows 协议链接 13 项通过。Windows Python 自动测试 4,846 通过、59 跳过，另有 1 项需手动提供工程。最后调整五组分配时，相关 94 项测试通过。各次结果分开记录，存在重叠。

## 阅读顺序

查某个 PR，请在[来源表](#来源表)搜索编号。表中列出进 lab 的原提交、最后核对的来源提交和覆盖它的合并提交。若要定位行为变化，先看[九处冲突的处理](#九处冲突的处理)和[独立复核与修正](#独立复核与修正)。需要重跑时见[验证记录](#验证记录)。

## 合流路线

这次按维护者决定结束长期并行维护。先把剩余差异补入 `2.0lab`，再由 [#643](https://github.com/Moyf/moys-asr-workflow/pull/643) 合入 `2.0dev`，最后核对已覆盖的来源 PR。所有版本号指开发分支，本次不发布。共用的逐条编辑修复另走 1.x 配套 PR。

- [首轮快照](https://github.com/Moyf/moys-asr-workflow/commit/6a50db155df318dfdc8f8114be550fe77eac8fd3) 从 `d32ee6306` 出发，集成 37 个来源。之后 [#693](https://github.com/Moyf/moys-asr-workflow/pull/693) 将 dev 的迁移成果并回 lab，解决两条线已有的差异。[#696](https://github.com/Moyf/moys-asr-workflow/pull/696) 和 [#697](https://github.com/Moyf/moys-asr-workflow/pull/697) 同步了迁移记录和设计取舍约定。
- 这轮起点为 `2.0dev@3e4619ba3` 与 `2.0lab@5cf8e98c5`。15 个来源此前已经合入 dev，7 个完整来源已在 lab 的提交历史中。剩下 15 个需要更新到最新来源，其中 9 个会产生冲突，6 个可自动合并。这是对 lab 的比较，和 GitHub 显示的单个 PR 对 dev 的合并状态是两种口径。
- 在独立分支 `merge/lab-final-integration` 上逐个合入这 15 个来源。每次都将该 PR 的真实头提交作为第二父提交。保留空差异的合并提交，方便后续把来源和实际代码变更分开核对。来源分支、工作中的本地实验分支和原验收清单都未覆盖。
- 期间 lab 另有三笔更新，`d95fecb73` 新增口播整理与打标建议，`0372c4d78` 接入小墨和任务气泡，`1b76b79cb` 同步指南、契约和网站。它们归入本次合流，不计入 37 个来源 PR。

## 九处冲突的处理

| 来源 | 需要保留或补回的行为 | 如何验证 |
| --- | --- | --- |
| #509 协议链接 | 补回 `7a26a8a22`、`b3b3ac328`、`e17a1c01f`。本地时间链接先确认，工程链接保护未保存修改。保留 WebView 的一次性文件凭据、示例另存、草稿、时间 0 和显式定位优先级。新增文案进四种语言目录。 | [协议用例](../../../../tests/e2e/editor-protocol-links.spec.mjs) 覆盖取消、失焦、迟到回执、媒体失败、双标签和本地副本。另见下节。 |
| #511 外部 AI | lab 的 `fab5d2f60` 已含双向协作，之后又有 MCP、重新授权、部分应用和焦点恢复。保留这些实现，补入[原 PR 五轮审查](../261225_外部AI协作/REVIEW_FINDINGS.md)和[离线报告](../261225_外部AI协作/maw-ai-report.html)。 | 比较来源测试和现行测试，复跑授权、建议、撤销、过期及跨窗口。五轮验收数字属于源分支。 |
| #512 长工程 | 保留 lab 的双轨可见项查找和现有导出，补测跨渲染批次的 Shift 选择。 | [200 行双语工程](../../../../tests/e2e/v2-bound-list-render.spec.mjs) 筛选时选中 61 条可见字幕，清空筛选后重新扩选 141 条。 |
| #548 双语选择 | 保留分离选区和被动搭档，补测筛选、删除菜单及 `e96ce2caa` 中的跨轨组合。 | [多字幕](../../../../tests/e2e/multi-subtitle.spec.mjs) 按实际轨道和字幕核对选择，另验撤销后分组、搭档与字词恢复。 |
| #566 编辑性能 | 保留轻量的面板文字、标注及 AI 批次修改状态检查，用现行工程状态复核撤销。 | [编辑命令](../../../../tests/test_editor_commands.mjs) 验证撤销、重做及副轨草稿，不以快照大小推断功能。 |
| #596 旧窗口与保存 | 保留手势收尾、内联编辑提交、示例另存和副本命名。补测断线下载的实际正文。 | [断线保存](../../../../tests/e2e/editor-i18n-save.spec.mjs) 编辑后不失焦，模拟服务器拒绝连接，下载 `project_copy.mosp`，解析主轨首句验证已写入。 |
| #597 Starlight | 保留已验证的安装器夹具 `671df20c8`、当前工作流和工程页服务入口。 | [端口验证](../../../../tests/e2e/starlight-port.spec.mjs) 在工程页刷新前后均为 8350。打包契约与真机并装分开记录。 |
| #598 后台任务 | 保留四类下载分别等待领取回执、按 ID 取消、提前取消和线程启动失败时释放缓存。续跑要确认，旧版可凭原始输出恢复。 | [任务测试](../../../../tests/test_launcher_tasks.py)、[取消测试](../../../../tests/test_launcher_local_model_paths.mjs)和 [Launcher](../../../../tests/e2e/launcher-redesign.spec.mjs) 验证具体请求、ID 和次数。 |
| #623 快捷键 | 两边已含相同提示，差异为顺序。保留 lab 的按键冲突提示和转绑交互。测试发现纯文本拆行会重复插入句尾，另见下节。 | [快捷键](../../../../tests/e2e/custom-shortcuts.spec.mjs) 覆盖旧配置、保留键、行内确认、取消与文本编辑。 |

另 6 个来源中，#561 更新了[贴纸预览复查基线](../261212_浏览器启动与实际帧/REVIEW_FINDINGS.md)。#563、#565、#576、#634、#642 合并后文件树与其第一父相同。#642 的 Markdown 目标保护已有 `72e1df910` 与 `cc4949f76`，不重复改写。

## 独立复核与修正

对照 `3e4619ba3..9bfdc3485` 和 lab 侧差异，两位未参与实现的审查者分别复核了媒体、工程切换与权限，以及任务、跨窗口和打包。之后又分别复核了口播整理、工程重载及两线逐条输入修正，逐条编辑的复核覆盖到 `d55b1095b`，合流前增量另有复核。下列问题在本轮解决，复查未发现新的 P0 或 P1。该结论限于受审差异，不能代替各平台的真实安装与人工验收。

### 哪些窗口可以使用 MAW 链接

- 从草稿恢复、在空白页另存后，当前媒体可能属于本地副本。原来能绕过时间链接确认。补测先复现，再用现有文件句柄和服务端保存绑定判断。取消不改播放位置，后续链接仍可用。核对期间的失焦、播放器更换、源失败和旧回执分别验证。
- 旧窗口收到 HTTP 409 后曾反复弹出同一个确认框。现在仅该窗口跳过这个已失效的请求，保留其他窗口处理机会。打开不存在的链接工程后，服务端可能已推进切换序号。仅在服务端确认绑定没变且未切换时更新序号，恢复下一次本地时间定位。没有证明的迟到回复不能覆盖当前工程。
- 对应 [工程打开与本地确认修正](https://github.com/Moyf/moys-asr-workflow/commit/84792c71f33dff91efad0344e445efddc3ca0bd0)、[服务端](../../../../server-editor/serve.py)、[浏览器端](../../../../web/editor/io/editor-protocol-links.js)与[绑定测试](../../../../tests/test_project_binding_lifecycle.py)。没有给普通 SRT 导入增加网络等待。
- 同一工程从 1.25 秒重开并指定 0 秒时，测试偶尔读到旧播放器，复跑捕获了页面重载销毁执行环境的错误。[校准观测时机](https://github.com/Moyf/moys-asr-workflow/commit/a7869e69576010a3bea3b230b5cde325aba824bb)后等新页面加载和媒体就绪，保留严格等于 0 的断言。单项连续 8 次通过。之后打开纯字幕工程和冷启动工程也出现过导航超时。[统一等待新页面](https://github.com/Moyf/moys-asr-workflow/commit/533aca900622fda11c01b018b37f78ae53d12e9c)覆盖每次成功打开，保留拒绝保存、取消路径及全部工程名和时间断言。

### 续跑是否有可恢复的对象

失败事件只有 `canRetry`、没有任务 ID 或原始输出时，点击续跑无法确定要恢复哪次工作。先复现错误入口，再让 [Launcher](../../../../web/launcher/boot/launcher-notify-backend.js) 隐藏并禁用它。带任务 ID 的请求仍须确认，旧桥在有原始工程或字幕时仍可恢复。分别检查了模型下载的领取、取消和缓存释放。

### 口播整理是否留下完整的一遍

两遍都说“请支付两百元”，第二遍的“两百”已被剪掉。原逻辑仍可能建议剪掉完整的第一遍。还可能先打开核对页，再手动删掉第二遍的词。两种情形均先用模拟建议在 Chromium 复现。[修正后的处理](https://github.com/Moyf/moys-asr-workflow/commit/be566190e15e9bcdf940b364ecdb14f088463e5b)在生成建议及实际应用两个时间点沿用已有的删减区间和字词时间信息。第二遍缺词时转为复核，核对后有新剪辑时跳过受影响的移除。第二遍已经恢复、只剪掉可靠词码之间的静音，仍可移除第一遍。[四种情形](../../../../tests/e2e/editor-assistant.spec.mjs)全部通过。

### 逐条编辑按 Enter 后，下一次输入写到哪里

#623 联测中，快捷键测试偶尔只在第一条看到“第一行”。当时测试要求两行都留在第一个输入框，实际产品会把换行拆成两条草稿。用可控时钟在两条线上验证后发现，预览更新前，旧输入框仍保留后半句，继续打字会重复插入。预览刷新后，输入框重建又会丢掉焦点。

| 操作 | 复现结果 | 修正后的判定 |
| --- | --- | --- |
| “就是这颗”在“就是”后拆开，紧接着依次输入 A、B | 多出“A这颗”和“这颗”两行 | 只保留“就是”“AB这颗”和原下一条。刷新后接着输入 C，第二条为“ABC这颗”。 |
| 清空末行后立即拆首行 | 一增一减，行数相同，旧输入框仍会多插一次“这颗” | 草稿只含“就是”“A这颗”，第二行仍有焦点。 |
| 在末行末尾粘贴 X、换行、Y、换行，刷新后输入 Z | 末尾空行被裁去，Z 落到第一条字幕 | 第一条不动，后两条为“abcX”“YZ”。 |
| 在“未修改”筛选下拆句并立即输入 A | 新行被隐藏，A 没有写入 | 仅在筛选会隐藏目标行时解除筛选，第二条显示“A这颗”并保留光标。 |

[逐条输入处理](../../../../web/editor/cues/editor-wiring-text-tools.js)在实际拆出新行时同步刷新并把光标移到对应字符。普通输入沿用原来的延迟预览。[清空末行和粘贴](https://github.com/Moyf/moys-asr-workflow/commit/67adf8dd4ab69c09aaf5550a5227575900f25764)由独立复核指出，[筛选后的输入](https://github.com/Moyf/moys-asr-workflow/commit/d55b1095b8e5822db105670d3d7358f0756f4955)来自配套 PR 的审查意见，均先在两线复现再修正，见[可控时钟测试](../../../../tests/e2e/timed-text-edit.spec.mjs)。[1.x 配套 PR #698](https://github.com/Moyf/moys-asr-workflow/pull/698) 额外沿用 2.0 已有的焦点保护，避免窗口初次聚焦抢回首行。此项属于**两线都要**，其余合流工作均为 **2.0 only**。

### 另存后的 AI 核对草稿

[#643](https://github.com/Moyf/moys-asr-workflow/pull/643) 的复核指出，同一窗口完成另存后，草稿入口仍记着初始媒体与绑定代数。空白窗口在第一次保存前也没有接入草稿。两条用例在修正前可复现，见[草稿回归](../../../../tests/e2e/editor-suggestion-drafts.spec.mjs)。

[701eaa4a2](https://github.com/Moyf/moys-asr-workflow/commit/701eaa4a2fe195d0e733c470f17e0ffebc9b91d0) 只在本地服务确认新绑定后重新读取草稿。已生成的核对内容保留在界面，旧工程的自动保存随之停止，旧请求迟到也不能改写新工程的状态。新生成的建议可以存到新工程。浏览器本地媒体尚未绑定时，仍沿用原先的限制。

### 全部去重后的字幕能否恢复

复核还提出 OCR 清空字幕时可能误判交付失败。[4daa80e90](https://github.com/Moyf/moys-asr-workflow/commit/4daa80e9046b0b0fdaea8ebe3051cdd2a8853e4b) 用实际去重与 SRT 写出路径验证，全部禁用时工程仍保留字幕，SRT 只剩 UTF-8 BOM 三字节。交付中断后能从发布步骤恢复，转写、识别各运行一次。空文件和交付后遭截断的文件仍应拒绝。只补了[测试](../../../../tests/test_launcher_tasks.py)，保留生产检查。

### 首次 CI 的两项发现

[#699](https://github.com/Moyf/moys-asr-workflow/pull/699) 的[首轮检查](https://github.com/Moyf/moys-asr-workflow/actions/runs/52444895157)中，主门禁通过，两个浏览器辅助作业超时。按原计划的 47 份文件清点，共 960 条用例。

- 英文界面残留“AI 设置”。模型按钮整块被当成用户内容。[f3d127941](https://github.com/Moyf/moys-asr-workflow/commit/f3d1279410e35607b600fee29496136ff58b4ee0) 将原文保护限制在显示模型名的子元素，切换语言时只翻译按钮提示，覆盖英文、中文往返。
- 旧分组在 900 秒内分别进展到第 390/398 和 421/562 条。[d57ad4bb3](https://github.com/Moyf/moys-asr-workflow/commit/d57ad4bb34afe81d62c2c2663a8e2abc1dc10328) 将四组起点从 60 份下调到 47 份。按原清单重排为 230、187、168、375 条，无重复或遗漏。每组仍使用两个 worker、零重试和 900 秒上限。[第二轮检查](https://github.com/Moyf/moys-asr-workflow/actions/runs/52449299762)选中 54 份文件，包含首轮的全部文件和 7 份新增关联测试。按实际清单收集到 451、215、161、199 条用例，四组全部通过。Windows 文件锁协议测试另在本机运行。
- [第三轮检查](https://github.com/Moyf/moys-asr-workflow/actions/runs/52451586294)对应 PR 头 `5b8d984ab`，CI 试合并提交为 `f85f1f464`，选中同样的 54 份浏览器测试。其余三组通过，但最大一组到第 421/451 条时用满 900 秒。47–149 份文件调整为五组后，原两份计划的最大组分别为 273 和 327 条。54 份计划的分布为 237、102、327、202、158 条，合计仍为 1,026 条。

在 `9893ad631` 上，加入两条 OCR 测试后的 Windows 全量自动测试为 4,905 项，唯一失败是[保存用例清单](../../../../tests/test_impact_consumers.py)仍少一份文件。新的[草稿场景](../../../../tests/e2e/editor-suggestion-drafts.spec.mjs)直接调用 `saveProjectAsToFile()`，选测器已经正确识别。本轮补列该文件，保留逐项比对和重型用例排除断言。独立复核确认应纳入，模块 34 项复跑通过。在同一 Windows 隔离目录配置及锁定依赖下，全量重跑 4,905 项，4,846 通过、59 跳过，无失败或错误。另有一项需手动提供真实工程。

以上增量经独立复核，未发现阻断。2.0 的 AI 草稿、OCR 任务恢复和分组脚本不在本轮 1.x 修正范围。逐条编辑的 [#698](https://github.com/Moyf/moys-asr-workflow/pull/698) 已经[审查及检查](https://github.com/Moyf/moys-asr-workflow/actions/runs/52444603069)，以 [dcac32597](https://github.com/Moyf/moys-asr-workflow/commit/dcac3259705d7494746dcaed5e0babf4a7be6a8e) 合入 `main`，[合入后检查](https://github.com/Moyf/moys-asr-workflow/actions/runs/52445147074)通过。

## 验证记录

下表按风险列出本轮本地验证。多组用例有交集，不能加总。断言涉及真实浏览器、临时工程和本地服务，模型建议和远端故障由测试提供。原始输出及截图仅留本机。

| 范围 | 证据与结果 |
| --- | --- |
| 字幕、编辑、撤销 | #512 的 5 项长列表、#548 的 22 项跨轨交互、#566 的 18 项命令测试通过。 |
| 断线、打包、任务 | #596 的断线下载与 62 项 CI 契约测试通过。#597 的 64 项 Python 和 10 项浏览器联测通过。#598 的 45 项 Python、7 项 Node 和 15 项浏览器测试通过。 |
| AI 与协议 | #511 的 81 项 Python、179 项 Node 和 50 项浏览器测试通过。#509 修正后的 160 项 Python、13 项 Node 和 61 项浏览器联测通过。口播后续有 9 项 Python、69 项 Node 联测及 4 项专项浏览器测试通过。 |
| 桌面与布局 | Windows WebView2 实际加载本地编辑器，用模拟选择器回执验证取消、选目录、点击读取后才导入一张测试图。检查了链接确认及小墨面板截图，覆盖中英文确认、窄屏、明暗主题和相关控件间距至少 8 px 的断言。 |
| 全量 Node | `node --test --test-concurrency=2 tests/*.mjs` 于 `67adf8dd4` 通过 2,333 项。 |
| 交互联测 | 快捷键测试曾单跑连续通过 6 次，合跑仍重现不稳定输入。修正后，`67adf8dd4` 的快捷键、逐条编辑、保存、删除及扩选 137 项和协议与 AI 联测 66 项通过。追加筛选修正后，两线各通过 5 项专项测试，2.0 的逐条编辑及保存 53 项通过，1.x 的纯文本编辑 20 项通过。 |
| Windows Python | 追加两条 OCR 测试前，全自动入口选中 4,903 项，首轮 4,842 通过，59 跳过，两项 Windows 目录安全校验因默认用户目录权限报错。保留原检查，在独立测试父目录复跑权限模块 11 项通过，未修改已有目录权限。隔离目录全量复跑时上面两项通过，本地服务的 REAPER 波形延迟加载测试请求首页时超过 1 秒。保留原时限，在同一隔离配置下再跑全量，4,844 通过、59 跳过、零失败。另有一项需要真实个人工程的手动测试未入选。 |
| 另存与恢复 | 157 项关联 Node、11 项 Python 通过。小墨、AI 核对、国际化、保存完整性和首次保存共 80 项浏览器测试通过，已查看模型按钮截图。另用 Windows WebView2 测试入口，选择器返回临时文件名，真实本地服务先后写入两份工程。两次保存后从磁盘读回两条不同的模拟建议，原草稿未被覆盖。 |
| OCR、波形和 CI | OCR、任务恢复和批处理 160 项通过。用锁定的 `quapeaks 2026.0.1` 运行波形 121 项、编辑器服务 117 项通过。CI 选择、分组与用例发现 60 项通过。 |
| 构建与文档 | Editor、Launcher 构建与新鲜度、TypeScript、发布说明、22 项文档测试及官网检查通过，站点构建 48 页。文档校验无新增坏链或结构错误，另有 14 个已知历史链接及 8 个原有日志索引提示。 |
| 代码与历史 | `ruff check` 和两组基线的个人路径检查通过。额外的 `ruff format --check` 提示 249 个文件，未施加全仓格式化。相对 lab 改动的七份 Python 文件中，五份测试按项目配置排除，`server-editor/serve.py` 和 `scripts/ci_auxiliary.py` 在 lab 基线和候选上均有格式差异。历史扫描命中两处示例路径，核实为 Launcher 模拟接口，未带入个人素材、密钥或构建包。 |

复跑前先按[调试指南](../../../engineering/DEBUG_WORKFLOW.md)核对依赖，在对应提交用 `scripts/run_check.py --timeout` 包裹各命令，前端先按[开发指南](../../../engineering/DEVELOPMENT.md)生成并检查两个入口。可从下列测试开始。

```text
python scripts/run_tests.py --automated --report .artifacts/lab-tests.json --full-log .artifacts/lab-tests.txt
node --test --test-concurrency=2 tests/*.mjs
node node_modules/@playwright/test/cli.js test --config=tests/config/playwright.config.mjs --project=chromium --workers=2 tests/e2e/editor-protocol-links.spec.mjs tests/e2e/editor-assistant.spec.mjs
```

本轮没有以真实 API Key 调用计费模型，没有在用户系统重新注册协议、改动安装目录或做跨机共享目录实测。复验这些边界时，在独立 Windows 测试机分别检查稳定版与 Starlight 启动及回退、已注册链接的确认和拒绝、目录对话框取消和选择、共享目录拒绝后的原文件完整性。其他平台以各自 CI 的实测范围为准。早期联合验收清单继续保留当时的勾选状态。

## 设计取舍与备选

| 采用的做法 | 同时考虑过的方案及代价 |
| --- | --- |
| 在以远端 lab 为基线的独立分支逐笔合并来源，保留原提交及冲突决议。 | 只摘取补丁会让下一轮无法靠提交关系确认覆盖。直接在本地使用中的 lab 合并会打断在用工作树。 |
| 按现有日志索引记一份合流记录，原验收清单保持历史状态。 | 逐个新增 22 份日志会分散同一轮合流依据。把待验收勾选为通过会混淆代码核验和人工实测。 |
| 以 lab 的双轨批量查找、跨组扩选和撤销快照为实现，用来源行为补测。 | 整段回抄旧选择逻辑会丢失独立选区和单轨波形能力。只检查条数不能发现选错搭档。 |
| 断线保留 _copy 副本名，同时打开下载内容验证未失焦文字。 | 取旧的原文件名有覆盖风险，只验文件名不能证明内容保存成功。 |
| 直接在工程页刷新服务状态，沿用现有预检夹具与十路辅助分片。 | 照搬旧设置页路径和六路分片会回退现有流程，#693 已有超时记录。 |
| 有任务 ID 先确认再续跑，旧桥有原始输出才允许恢复，无任何标识时隐藏并禁用。 | 仅凭 canRetry 会误发请求，全面禁掉旧桥会使有原始输出的旧 Launcher 无法恢复。 |
| 验证现有四种下载各自的领取结果，并扩展已有真线程用例。 | 另建任务映射会与等待后端回执的现有机制重复，重复模拟同一个任务缺少真实取消证据。 |
| 保留 lab 已验过的授权、MCP、分批核对与撤销，把第五轮原验收按历史版本补回。 | 整体取 #511 会把 MCP 写回规划状态并回退后续交互。只取 lab 又会漏掉来源分支验收证据。 |
| 用现有文件句柄和服务端解绑状态识别本地副本，收到链接才查询当前切换凭据。 | 逐个入口做标记会漏掉草稿和空白页另存，也会让原本同步的字幕载入等待网络。全部直接跳转会跳过本地确认。 |
| 原绑定及请求代次均有效时才消费链接，409 或无法证明归属时仅当前窗口停止弹窗。 | 全局丢弃会抢掉有效窗口的请求，每秒重新确认则让旧窗口循环弹窗。 |
| 沿用 #509 的 10 秒媒体就绪上限，切换工程、播放器、媒体或出现读取错误时丢弃旧跳转。 | 只核对文件名可能在同名媒体误跳。无限等待会让失效链接随后作用在别的媒体上。 |
| 工程链接打开失败，只有服务端回执确认未切换且绑定一致时，页面才采用回执中的新切换序号。 | 继续复用原序号会使下次定位被拒绝。直接放松服务端检查会允许迟到请求覆盖新工程。 |
| 按来源 SHA 和合流后的实际行为验收，统一处理已覆盖的条目，保留分支。 | 批量按标题关单会漏掉同名新提交。逐个重新合入已迁移的版本可能覆盖后续修改。 |
| 只在建议删除重录第一遍时复核下一遍保留的字词，建议生成和应用时各检查一次。 | 只看整句文字会漏掉声音的删减。只要有间隙就禁止处理，会挡住恢复后的声音和词间静音。 |
| 同名工程等待页面真正重载，再核对新播放器。 | 加大等待秒数仍可能检查旧页面。放宽 0 秒断言会掩盖回到上次位置的回归。 |
| 只在输入确实拆出后续行时重建并按光标位置重新聚焦。 | 单看行数变化会漏掉一增一减。把所有按键都改为立即计算会增加长工程输入开销。测试只读取第一个文本框也会漏掉多余草稿。 |
| 沿用查找定位的规则，只有目标行不可见时才清除筛选。 | 每次都清除会打断仍匹配的筛选。只尝试聚焦隐藏行会丢掉下一次输入。 |
| 只在新绑定获确认后重读草稿，分开保留原工程与副本的建议。 | 强制刷新会打断编辑。自动搬走旧草稿会让原工程丢失恢复入口。 |
| 用真实导出结果验证空字幕，保留零字节检查。 | 放行任意空文件会误认中途截断的输出。新增特殊状态也无法提供更可靠的交付凭据。 |
| 仅把模型名标成原文，按钮沿用通用翻译。 | 翻译整个按钮会误改恰好同名的模型，给全局翻译器新增特例会扩大影响面。 |
| 在原有轮流分配方式下，47–149 份文件用五组。 | 四组仍超时。实测同一清单分六组时最大组为 318 条，只比五组少 9 条，须多启动一台机器。保留原超时、零重试和用例核对，避免另建调度器。 |
| 让保存选测清单明确包含新草稿场景。 | 只比较数量或改名避开自动发现，会让实际的保存回归失去覆盖。 |

## 来源表

37 个来源中，15 个已在 dev，其中 9 个直接合入，#560、#569、#602、#637、#638 经 [#660](https://github.com/Moyf/moys-asr-workflow/pull/660)（`381dbd01e`）汇入，#551 经 [#680](https://github.com/Moyf/moys-asr-workflow/pull/680)（`7d6f99e51`）汇入。7 个完整来源已在 lab，本轮补 6 个可直接合并的来源与 9 个冲突来源。下表按 PR 编号排列。“同左”指左栏最后一个来源提交。最右栏记录承接最新来源的提交，第一父差异可为空。合入历史只能证明提交已接入，冲突后的实际取舍和验证见上文。

- 检查指定来源是否仍在某个版本中，用 `git merge-base --is-ancestor <来源提交> <目标提交>`。返回 0 表示包含该提交。
- 查看本次合并相对接收分支实际改了什么，用 `git diff <合并提交>^1 <合并提交>`。比较原 PR 与合并后结果时，检查第二父差异并结合后续修复。
- 查看从基线到合流的主线，用 `git log --first-parent --oneline 3e4619ba3..<合流提交>`。需要排查单个行为时，从对应的测试路径和修复提交开始。

| 来源与用途 | 首轮接入的来源提交（依时间） | 最后核对的来源头 | 覆盖路径与提交 |
| --- | --- | --- | --- |
| [#437](https://github.com/Moyf/moys-asr-workflow/pull/437) ASS 样式跟随、固定与去重 | [5f9db4b3d](https://github.com/Moyf/moys-asr-workflow/commit/5f9db4b3d56c02c36e55bfa92abf74631853694a) | 同左 | lab 已含 · [b4042ce22](https://github.com/Moyf/moys-asr-workflow/commit/b4042ce22f17ca42659ff5922b51bc47ef3fdeb2) |
| [#484](https://github.com/Moyf/moys-asr-workflow/pull/484) WebView 桌面版 Editor | [588ae5931](https://github.com/Moyf/moys-asr-workflow/commit/588ae5931245f2d82d4ee8db3a7fc27c187da77a) | 同左 | lab 已含 · [89410c32e](https://github.com/Moyf/moys-asr-workflow/commit/89410c32e59442a10d38856f7aa84bf0cca34ec8) |
| [#507](https://github.com/Moyf/moys-asr-workflow/pull/507) HTML 字幕样式和视频烧录 | [89d051144](https://github.com/Moyf/moys-asr-workflow/commit/89d051144f317f8e39768d9182f636ccf661a697) | 同左 | lab 已含 · [310565d62](https://github.com/Moyf/moys-asr-workflow/commit/310565d624d4daa0ba77c0682d7ac575c00b615e) |
| [#509](https://github.com/Moyf/moys-asr-workflow/pull/509) Windows 协议链接 | [0f5d77e2e](https://github.com/Moyf/moys-asr-workflow/commit/0f5d77e2e9556066261dfaa801ec9077b3ceec2a) | [e17a1c01f](https://github.com/Moyf/moys-asr-workflow/commit/e17a1c01f50e4249ed5633a7306093f4f603666c) | 逐项解冲突 · [9bfdc3485](https://github.com/Moyf/moys-asr-workflow/commit/9bfdc3485e45813b379bb60b250b25fae52b8600) |
| [#511](https://github.com/Moyf/moys-asr-workflow/pull/511) 外部 AI 双向协作 | [8403186b5](https://github.com/Moyf/moys-asr-workflow/commit/8403186b56e231b53192327bafe47b8da0ca5749) | [f15cdead0](https://github.com/Moyf/moys-asr-workflow/commit/f15cdead09878af82067c7d677c035938726c2e2) | 逐项解冲突 · [befafa27b](https://github.com/Moyf/moys-asr-workflow/commit/befafa27b3021f3acf19908682175b2fe8bfca3c) |
| [#512](https://github.com/Moyf/moys-asr-workflow/pull/512) 大工程与波形读取 | [53147d4bf](https://github.com/Moyf/moys-asr-workflow/commit/53147d4bf37f62ec963e9e49ddf6ffea2afb55e6) | [8a14699bd](https://github.com/Moyf/moys-asr-workflow/commit/8a14699bd407e11643cefe6a2cfff0d1ec0fad3c) | 逐项解冲突 · [9140c5756](https://github.com/Moyf/moys-asr-workflow/commit/9140c57566f7115c52664bb16417d19c822e29a6) |
| [#547](https://github.com/Moyf/moys-asr-workflow/pull/547) 界面多语言 | [879501d3f](https://github.com/Moyf/moys-asr-workflow/commit/879501d3f94e63640a07d619f157178a8d04a0aa) | 同左 | lab 已含 · [be5f094a7](https://github.com/Moyf/moys-asr-workflow/commit/be5f094a7b60dc6c7aa0add2fc7b46a0eda444eb) |
| [#548](https://github.com/Moyf/moys-asr-workflow/pull/548) 双语扩选与删除 | [4f0f4c962](https://github.com/Moyf/moys-asr-workflow/commit/4f0f4c96291f3ad5d969a5c123a73bd8aef46549) | [8f422f6b7](https://github.com/Moyf/moys-asr-workflow/commit/8f422f6b7e9fcfbd0b9ddc0ca6e87d21443c38c3) | 逐项解冲突 · [a7f9712e0](https://github.com/Moyf/moys-asr-workflow/commit/a7f9712e08648074af1beb3c8d46d3635fa64099) |
| [#550](https://github.com/Moyf/moys-asr-workflow/pull/550) 提交与署名约定 | [eb6f61ef8](https://github.com/Moyf/moys-asr-workflow/commit/eb6f61ef8880cc3f4ff8ffe673faeadec302e297) | 同左 | 已入 dev · [e0b0009a0](https://github.com/Moyf/moys-asr-workflow/commit/e0b0009a0abb6cf0d7d27d8ae65085b72086a70f) |
| [#551](https://github.com/Moyf/moys-asr-workflow/pull/551) macOS FFmpeg 下载与打包 | [9baf4a892](https://github.com/Moyf/moys-asr-workflow/commit/9baf4a8922e33a0cccfcdd922d245aa26c69a324) | [cc2c11fec](https://github.com/Moyf/moys-asr-workflow/commit/cc2c11fecff7f79e9d272ef80def667d42af63af) | 已入 dev · [3ef3cf262](https://github.com/Moyf/moys-asr-workflow/commit/3ef3cf26200d3b12eee7ef7b06301a631e199098) |
| [#553](https://github.com/Moyf/moys-asr-workflow/pull/553) 跨工程保存回执 | [a05c42f6d](https://github.com/Moyf/moys-asr-workflow/commit/a05c42f6d7c86efd61385c9ca5ec965d12cfd0b1) | 同左 | 已入 dev · [5857ed66a](https://github.com/Moyf/moys-asr-workflow/commit/5857ed66a80b3b953e13356c5e969f95d17647dc) |
| [#554](https://github.com/Moyf/moys-asr-workflow/pull/554) 保存、另存与导出的字幕样式一致性 | [ef9a2ddb8](https://github.com/Moyf/moys-asr-workflow/commit/ef9a2ddb8636927cf48ee1678efd04e6a2beeb24) | 同左 | 已入 dev · [1ad74462b](https://github.com/Moyf/moys-asr-workflow/commit/1ad74462b029d9e71d0cd3707e0c87468eb7812d) |
| [#557](https://github.com/Moyf/moys-asr-workflow/pull/557) 多平台 UTF-8 测试 | [181365db5](https://github.com/Moyf/moys-asr-workflow/commit/181365db582541ebe61accb8aeb9a1060863539f) | [91e90a5fe](https://github.com/Moyf/moys-asr-workflow/commit/91e90a5fea707a880fa24194aee9dcf3ca0dd933) | 已入 dev · [715c80dbb](https://github.com/Moyf/moys-asr-workflow/commit/715c80dbbd2df147beb54371c25af0f260d6182c) |
| [#560](https://github.com/Moyf/moys-asr-workflow/pull/560) FCP7 批量参考帧 | [5590b2f26](https://github.com/Moyf/moys-asr-workflow/commit/5590b2f2638ab48673bbe272ad1fc57e8acfb686) | [480c7e353](https://github.com/Moyf/moys-asr-workflow/commit/480c7e353ca1d63ddb0dd10e4b1435377f569739) | 已入 dev · [928340410](https://github.com/Moyf/moys-asr-workflow/commit/9283404101f86e8f1cffba19e615fc9e719dd246) |
| [#561](https://github.com/Moyf/moys-asr-workflow/pull/561) 贴纸预览隔离与帧响应 | [7f087fe6f](https://github.com/Moyf/moys-asr-workflow/commit/7f087fe6f3aaf1597a57c72706353577e6649c83) | [0c14663eb](https://github.com/Moyf/moys-asr-workflow/commit/0c14663ebb5f37f54725ad0c4aff9b2fab51f6a4) | 同步来源 · [ab608cc55](https://github.com/Moyf/moys-asr-workflow/commit/ab608cc55a72a3749134ee7125822e40eb345e66) |
| [#563](https://github.com/Moyf/moys-asr-workflow/pull/563) 长字幕批量操作、匹配与导出 | [8efbdc13c](https://github.com/Moyf/moys-asr-workflow/commit/8efbdc13c6a575882adef1640b66ba83f60499c7) | [7a135b95d](https://github.com/Moyf/moys-asr-workflow/commit/7a135b95d8c8053cfce10e732636abd3b28810b3) | 同步来源 · [7f3e5c512](https://github.com/Moyf/moys-asr-workflow/commit/7f3e5c512a36c34b662df9b5909766e856ac069f) |
| [#565](https://github.com/Moyf/moys-asr-workflow/pull/565) 缩略图复用关键帧 | [d8c65baaf](https://github.com/Moyf/moys-asr-workflow/commit/d8c65baaf54ec4f3bc0966fbfd5cddd9bd44b071) | [31b607129](https://github.com/Moyf/moys-asr-workflow/commit/31b607129e0d3e41da83bbcc2e677520d8392dec) | 同步来源 · [756837a42](https://github.com/Moyf/moys-asr-workflow/commit/756837a42525f4a2f6f0e80ee8e51b6b4ab6d896) |
| [#566](https://github.com/Moyf/moys-asr-workflow/pull/566) 长工程编辑、撤销与保存 | [b6133683b](https://github.com/Moyf/moys-asr-workflow/commit/b6133683bc14c00faa154ac9c07e251d0563c01f) | [9198fd2a9](https://github.com/Moyf/moys-asr-workflow/commit/9198fd2a9bf97a983cce829e119d80e22c0901a2) | 逐项解冲突 · [2a8402e88](https://github.com/Moyf/moys-asr-workflow/commit/2a8402e884811eaf8f9d524eed216b132fb051f4) |
| [#567](https://github.com/Moyf/moys-asr-workflow/pull/567) ASS 和编辑器服务测试依赖 | [5de525b37](https://github.com/Moyf/moys-asr-workflow/commit/5de525b3791228bd9744aba21ae1dc1da851b7f1) | [f18c24099](https://github.com/Moyf/moys-asr-workflow/commit/f18c240990c9f5a449a60c0bb8413388a935705e) | 已入 dev · [2d12671df](https://github.com/Moyf/moys-asr-workflow/commit/2d12671dfba364d80dfbcf5d253676ea73eb7b7d) |
| [#569](https://github.com/Moyf/moys-asr-workflow/pull/569) ASS 分段时钟与斜体测试 | [869a24bb7](https://github.com/Moyf/moys-asr-workflow/commit/869a24bb70eba86eaa6adb2a7384fd4071a75094) | [356e3c3e8](https://github.com/Moyf/moys-asr-workflow/commit/356e3c3e89a1ee865bf7c131d0544ca164fd61a8) | 已入 dev · [85d028730](https://github.com/Moyf/moys-asr-workflow/commit/85d0287308d350b1f2d46dc2efd58e0d32cb32ee) |
| [#570](https://github.com/Moyf/moys-asr-workflow/pull/570) 固定工程启动时检查构建 | [fb4ac374f](https://github.com/Moyf/moys-asr-workflow/commit/fb4ac374fcc7b2dddc76344b28412777aba0fd9f) | [6d9967f9a](https://github.com/Moyf/moys-asr-workflow/commit/6d9967f9aa8ca40123be1c6a10f18ea8fca00dba) | 已入 dev · [cf96c11c8](https://github.com/Moyf/moys-asr-workflow/commit/cf96c11c8262e0be66e1edb2d4e2780d1929bc4b) |
| [#571](https://github.com/Moyf/moys-asr-workflow/pull/571) Node 媒体工具依赖 | [d416c012b](https://github.com/Moyf/moys-asr-workflow/commit/d416c012bbe562876779a512e1ac3486972115d2) | [6faa6e870](https://github.com/Moyf/moys-asr-workflow/commit/6faa6e8708d7c7ce918b59ff3088326a5cbdc062) | 已入 dev · [242cc04db](https://github.com/Moyf/moys-asr-workflow/commit/242cc04dbac6e2c228f93d50c8ef94cdb5319ee8) |
| [#572](https://github.com/Moyf/moys-asr-workflow/pull/572) AI 清理测试字体扫描 | [27a32a3a1](https://github.com/Moyf/moys-asr-workflow/commit/27a32a3a15ba62fab387dea9fec3f661ffb5789d) | [d85db66da](https://github.com/Moyf/moys-asr-workflow/commit/d85db66daba7ceefb6e8b4ce29c6888cb5909a15) | 已入 dev · [9990719a2](https://github.com/Moyf/moys-asr-workflow/commit/9990719a23d5d705c9638cf8ceb64d4abf673747) |
| [#575](https://github.com/Moyf/moys-asr-workflow/pull/575) 跨语言测试依赖 | [633d24831](https://github.com/Moyf/moys-asr-workflow/commit/633d248318e7301c9bf9f63be989ea5a49b811d4) | [c86779b9d](https://github.com/Moyf/moys-asr-workflow/commit/c86779b9d58ef04138aa5a1c8cf3221fbc6f7239) | 已入 dev · [bab42b0c8](https://github.com/Moyf/moys-asr-workflow/commit/bab42b0c8a2bacf97c522b4e05b20785a18e2d05) |
| [#576](https://github.com/Moyf/moys-asr-workflow/pull/576) 波峰与响度按需读取 | [a363f8785](https://github.com/Moyf/moys-asr-workflow/commit/a363f87851b434cf97d0925a7002c633c27ce45f) | [050c05264](https://github.com/Moyf/moys-asr-workflow/commit/050c05264f219fa6b6e30f18a8e2a59f3abaf21f) | 同步来源 · [adf346dcd](https://github.com/Moyf/moys-asr-workflow/commit/adf346dcdb68668bec6e69c825db1354a2cc613c) |
| [#595](https://github.com/Moyf/moys-asr-workflow/pull/595) 工作台与工程恢复 | [f61fd54d2](https://github.com/Moyf/moys-asr-workflow/commit/f61fd54d2ee20633b0e72c358b8c15be299bc538) | 同左 | lab 已含 · [226c90b3b](https://github.com/Moyf/moys-asr-workflow/commit/226c90b3b56f4188059d334c274cb511075fd962) |
| [#596](https://github.com/Moyf/moys-asr-workflow/pull/596) 防旧窗口覆盖、保存与备份反馈 | [355a11b14](https://github.com/Moyf/moys-asr-workflow/commit/355a11b14dc6c6ea0400b552a889f731415f0a24) | [b1360c6e2](https://github.com/Moyf/moys-asr-workflow/commit/b1360c6e28008d07cf1087b0ba12659134feff99) | 逐项解冲突 · [40182164c](https://github.com/Moyf/moys-asr-workflow/commit/40182164c7b9d1daf46b72c837f92b27fb8abfa9) |
| [#597](https://github.com/Moyf/moys-asr-workflow/pull/597) Starlight 并装与回退 | [57229f805](https://github.com/Moyf/moys-asr-workflow/commit/57229f80518031e2bc6195935c97d536d4499b5b) | [41064f73c](https://github.com/Moyf/moys-asr-workflow/commit/41064f73c00d286d700ca11ce45bcc5c1dd8a4ac) | 逐项解冲突 · [432cc0d1c](https://github.com/Moyf/moys-asr-workflow/commit/432cc0d1ce12338fc2ee545160ec8142a2400a77) |
| [#598](https://github.com/Moyf/moys-asr-workflow/pull/598) 后台任务、恢复与成组交付 | [94d87a4d4](https://github.com/Moyf/moys-asr-workflow/commit/94d87a4d4f7f7b95f3ba2f7898d7c5bb19c0e048) | [ab2c078bc](https://github.com/Moyf/moys-asr-workflow/commit/ab2c078bc1758c1df438eed075975311c5cbb308) | 逐项解冲突 · [3a31ff101](https://github.com/Moyf/moys-asr-workflow/commit/3a31ff101aba6750407efa6d7aaff34532f675f1) |
| [#600](https://github.com/Moyf/moys-asr-workflow/pull/600) 按交付目标导出 | [16d595112](https://github.com/Moyf/moys-asr-workflow/commit/16d59511297683b3595bb3eb395e2c9732c189f0) | 同左 | lab 已含 · [125649f23](https://github.com/Moyf/moys-asr-workflow/commit/125649f237e3bf39fa3cd6c05f6f5cfa880cfc07) |
| [#602](https://github.com/Moyf/moys-asr-workflow/pull/602) 原片、播放代理和试听媒体 | [1de0d1474](https://github.com/Moyf/moys-asr-workflow/commit/1de0d1474c0ad19c7a5f5a8237494eaaa5897318) | [3015fccd1](https://github.com/Moyf/moys-asr-workflow/commit/3015fccd13f16bf4e738c7b33b743d5778bcab93) | 已入 dev · [b5bde8a86](https://github.com/Moyf/moys-asr-workflow/commit/b5bde8a86fac4de2826e5246fe8ae902cc3b2383) |
| [#623](https://github.com/Moyf/moys-asr-workflow/pull/623) 快捷键行内转绑 | [e6a672e31](https://github.com/Moyf/moys-asr-workflow/commit/e6a672e317ed0828cc40d963248473e48201ab71) | [b22aaa4fe](https://github.com/Moyf/moys-asr-workflow/commit/b22aaa4fed9b411ec7ec42003d703e2bf61fe07a) | 逐项解冲突 · [53db4e1f5](https://github.com/Moyf/moys-asr-workflow/commit/53db4e1f51fda024aeecc95250b874b7bf484553) |
| [#634](https://github.com/Moyf/moys-asr-workflow/pull/634) CLI 检查、平移与升级 | [e4564c1e4](https://github.com/Moyf/moys-asr-workflow/commit/e4564c1e42e04020703f3debf3ce48e18f0a8258) | [fd6e32660](https://github.com/Moyf/moys-asr-workflow/commit/fd6e32660439f7a48889d8d4c614940de5c02ce0) | 同步来源 · [567c996a4](https://github.com/Moyf/moys-asr-workflow/commit/567c996a47cb85ff2864afd675ae790d94fd6bb1) |
| [#637](https://github.com/Moyf/moys-asr-workflow/pull/637) 示例工程、更新源与本地模型 | [99a3dffe0](https://github.com/Moyf/moys-asr-workflow/commit/99a3dffe082ced8235bc4079c1bce55b56ac35b1) → [42856188c](https://github.com/Moyf/moys-asr-workflow/commit/42856188c7b817e434dd4e1a9bbe3f6ab5703bcb) | [a35271689](https://github.com/Moyf/moys-asr-workflow/commit/a352716896d3529e84c7884c87b805373c0fed26) | 已入 dev · [cc172bec1](https://github.com/Moyf/moys-asr-workflow/commit/cc172bec1d66511ae893bc2781d9ef6ba73a3d78) |
| [#638](https://github.com/Moyf/moys-asr-workflow/pull/638) 文本打轴逐句编辑 | [131007d8d](https://github.com/Moyf/moys-asr-workflow/commit/131007d8de8c4140523a4ed7cb7567c645fb3550) | [a2388b5b3](https://github.com/Moyf/moys-asr-workflow/commit/a2388b5b3d3ceefc0db0bcbd821029e1efa8d459) | 已入 dev · [3f56b45e6](https://github.com/Moyf/moys-asr-workflow/commit/3f56b45e609c5c11ec940486c2ee5305cacde185) |
| [#639](https://github.com/Moyf/moys-asr-workflow/pull/639) 按词剪切填充词 | [006b6ff24](https://github.com/Moyf/moys-asr-workflow/commit/006b6ff24b0de22ed6a773bb69e4341b0072a40c) | 同左 | lab 已含 · [2c01caa56](https://github.com/Moyf/moys-asr-workflow/commit/2c01caa563c72f79667c85f35e2794cadc1c6857) |
| [#642](https://github.com/Moyf/moys-asr-workflow/pull/642) 字幕排版步骤 | [af3761835](https://github.com/Moyf/moys-asr-workflow/commit/af3761835981db0bc5c886725817e3c03bd7741e) → [1d414e181](https://github.com/Moyf/moys-asr-workflow/commit/1d414e1810912008d6e4ac97979fee2e4a13488f) → [2da25838e](https://github.com/Moyf/moys-asr-workflow/commit/2da25838e1cbee2456c59dce9e6c49a614617346) | [e74c97b7e](https://github.com/Moyf/moys-asr-workflow/commit/e74c97b7ee8aa4c3fe8339aa2e4860a2a8fbbcdb) | 同步来源 · [53552aa8e](https://github.com/Moyf/moys-asr-workflow/commit/53552aa8e5011023380ec59807573e7c63f8fe6f) |
