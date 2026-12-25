# #511 外部 AI 协作独立审查与处置

2026-12-25 · 2.0 only · [离线报告](maw-ai-report.html) · [使用指南](../../../user/EXTERNAL_AI.md) · [协议 v1](../../../engineering/EDITOR_AGENT_PROTOCOL.md)

四轮均以 `2.0dev` 的 `25c413e0` 为基线，分支 `Moyf/maw-external-agent-bridge` 的 HEAD 为 `8403186b`。下列冻结树均为本地过程树，标识与行号仅作历史定位。复验请在待审代码上使用文末的测试路径与用例名。

| 轮次 | 冻结树 | 相对基线的文件数 | 相对上一轮的文件数 |
| --- | --- | --- | --- |
| 首轮 | `fcb689d60275c8be8989abe30df1e0c158e371c9` | 67 | — |
| 第二轮 | `f55daa7f6c831663046bab3a08e3cda8be5d4e40` | 70 | 48 |
| 第三轮 | `c2555474ca70597884f7014c70825312d664c22c` | 80 | 33 |
| 第四轮 | `3f7caad3cc1de0c0bd676f591c58b8b83d58fc0b` | 83 | 16 |

## 首轮发现与第二轮复验

首轮四个独立范围共报告 27 条，分为 **1 blocker、7 major、18 minor、1 nit**。其中 3 组重复，合并后共 24 项。保留各自编号和等级。

| 来源 | 审查范围 | 首轮依据 |
| --- | --- | --- |
| 接口 | 启动器、窗口授权、服务转发、会话和客户端 | 12 项 Node、55 项 Python 测试通过。另用合成字幕、真实页面会话及内存转发复现越界和交付问题。 |
| 编辑 | 六类操作、Gap、素材、批次、历史和内置文字任务 | 102 项 Node 测试通过。另用历史和资源夹具复现跨句撤销、原因截断等问题。 |
| 交互 | 编辑器、启动器、双语文案与交付文档 | 20 项 Node 测试通过。另用共享存储和模拟界面检查核对、预览及多轨目标。 |
| 测试 | 17 个测试相关文件及选测入口 | 实跑其中 3 个文件，13 项 Node、11 项 Python 通过。另以生产控制器和模拟界面核对测试断言。 |

各组用例有重叠，不相加。以下证据行号属于首轮。处置列按第二轮独立复验填写，23 项原触发路径已修，测试 8 部分处理。这组离线复验未覆盖真实浏览器、原生窗口、剪贴板、完整媒体导出或跨平台环境。独立实测另列。

### 授权与任务

本节及下文中，`ai/`、`io/`、`state/`、`cues/` 相对 `web/editor/`。测试文件相对 `tests/`。

| 来源与等级 | 冻结版证据和影响 | 处置与复验 |
| --- | --- | --- |
| 接口 R1 · blocker | `ai/editor-agent-session-core.js:40–88` 按 ID 固定选区。替换导入的首句复用原 ID 时，新旧读接口都读到了新句，还能给它加标记。 | 按工程、轨道角色和字幕身份校验。替换导入后旧读失败，新读、入队和旧快照写入均为 `inactive`。同句改字与保留身份的历史还原仍可读。 |
| 接口 R2 · major，测试 7 · minor | `ai/editor-agent-session-core.js:190–207` 混选两轨时不传副轨 ID 只交付主轨，仍可回空数组结束整个任务。 | 漏传和误传副轨均为 `secondary_mismatch`，任务仍在排队。更正后一次交付两句，方可用空建议结束。 |
| 接口 R3 · minor | `ai/editor-agent-session-core.js:118–119,241` 只查当前素材库。无贴纸的旧快照可以使用新快照取得的素材 ID。 | 快照记录可用素材。旧快照跨用新 ID 被跳过并返回 `not_authorized`，新快照可用。跨窗口换库另见第二轮接口 N1。 |
| 接口 R4 · minor，测试 5 · minor | `ai/editor-agent-session-core.js:98–120` 和 `maw/editor_agent_bridge.py:502–509` 限制不同。4001 字符单句在页面已领取，转发校验却返回 400，客户端等到 504。 | 字幕和词项均在生成上下文时预检。4000 码元可领取，4001 返回 `context_limit`，任务仍未领取。 |
| 编辑 Minor 1 · minor | `io/editor-sticker-root.js:62–102` 保留失败的异步结果。目录读取失败后，授权贴纸的改字任务也无法领取。 | 目录队列和失败缓存已调整。模拟目录请求失败，原库可确认时保留素材，恢复前后都能读取上下文并领取改字任务。 |
| 测试 3 · minor | `test_editor_agent_session.mjs:28–31,64–85` 替身自行返回跳过，掩盖真实控制器先返回待核对和原因的行为。未发现越权写入。 | 接入真实批次控制器。三项先待审，越界和未授权项带原因，确认后仅首项应用。固定身份失效另见第二轮测试 B。 |

### 草稿与历史

| 来源与等级 | 冻结版证据和影响 | 处置与复验 |
| --- | --- | --- |
| 编辑 Major 1 · major | `cues/editor-wiring-cue-panel.js:167–204` 与 `ai/editor-ai-batch.js:188–220` 交叉保存历史。手改 A 时直接改 B，撤销一次两句都回退，第二次反而恢复手改。 | 面板事务中返回 `busy`，未增加历史。手改提交后重试成功，两次撤销依次回退 AI 和手改，两次重做与记录一致。 |
| 编辑 Major 2 · major | `state/editor-commands.js:161–165` 触发整表刷新，可能覆盖尚未触发 change 的起点或时长输入。首轮为源码追踪。 | 起点、时长框聚焦时均返回 `busy`，历史深度为零。浏览器光标及失焦后实际数值另验。 |
| 测试 1 · major | `ai/editor-ai-batch.js:59–76` 只拦同一目标。混批另一项生效时模拟列表重建一次，行内编辑仍引用旧节点，有丢字风险。 | 主副轨草稿期间跨句混批都返回 `busy`，未执行刷新命令。结束编辑后用新请求 ID 重试，仅写一次。 |
| 交互 m1 · minor | `ai/editor-ai-batch.js:151–165` 首次遇到草稿时把建议显示为空。解除冲突后刷新反而报无效。 | 草稿阻塞核对时可重试。已有核对行保留原文与建议，用户手动清空后不自动回填。 |
| 测试 4 · minor | `ai/editor-ai-batch.js:138–143,193–199` 同句先改字再复核会误判本批写入为外部冲突，反序却成功。 | 两种顺序均先按原文加复核再改字，两项均应用。回执顺序不变，整批可一次撤销。 |
| 测试 8 · minor | `ai/editor-ai-text-tasks.js:540–545` 逐句重建索引。20 句发起阶段读空隙数据 20 次，单独测试 reader 无法覆盖实际调用。 | **部分处理**。内置任务与批次复查路径已修，20 句共用一次全局深拷贝。Gap 核对界面仍逐项复制，计入第二轮测试 A。 |

### 操作与核对

| 来源与等级 | 冻结版证据和影响 | 处置与复验 |
| --- | --- | --- |
| 测试 2 · major | `ai/editor-ai-gap.js:3,43–49` 只识别 ASCII 词界，允许仅移除 café 的 caf 或 привет 的 при。 | 按字素及词界双检。文字和词项 ID 两种半词请求均不产生区间或标记，整词与完整中文词项仍可选。 |
| 交互 M1 · major | `io/editor-agent-bridge.js:21–25` 两窗设置不同步。A 显示开启，B 关闭后 A 实际直接写入。 | 同源偏好同步，发起和提交任一开启均核对。双上下文模拟确认另一窗关闭后同步，清空存储后恢复核对。 |
| 交互 M2 · major | `ai/editor-ai-review.js:266–275,307–328` 未看效果也能应用，筛选后仍可提交隐藏项，贴纸加载失败未阻止应用。 | 筛选混批会先展示未看效果，贴纸延迟、加载失败均不能提前应用，正常项仍可选。真实图片显示另验。 |
| 编辑 Minor 2 · minor，测试 6 · minor | `maw/editor_agent_bridge.py:415` 接收 500 字符，`web/shared/utils/markers.js:90–101` 只保留 300，回执成功但尾字丢失。 | 统一上限为 300 个 UTF-16 码元，300 的尾字完整，301 和 500 被拒。已覆盖非 BMP 字符。 |
| 编辑 Minor 3 · minor | `ai/editor-ai-operations.js:278` 和 `ai/editor-ai-gap.js:73–76` 直接追加，300 ms 标记出现在 900 ms 后面。 | 按起点稳定排序。300 ms 的新复核排在 900 ms 之前，覆盖普通、复核与 Gap 同时点次序和重开。 |
| 编辑 Minor 4 · minor | `ai/editor-ai-text-tasks.js:567–598` 未识别已有 AI 清理范围，无法应用的建议反复可选。 | 内置加粗和 Emoji 核对复用操作检查。含局部清理、超长和正常建议时，核对与直接模式均只有正常行应用。 |
| 交互 m2 · minor | `ai/editor-ai-review.js:222–246` 同起点同原文的主副轨卡片难以区分，容易改错轨道。 | 模拟卡片显示轨道与字幕 ID，同起点同原文可区分。实际多轨导出另验。 |
| 交互 m3 · minor | `ai/editor-ai-review.js:130–142` 按主轨渲染副轨色，关闭颜色预览时也着色，与播放器不符。 | 模拟核对按副轨基础色、关闭预览与 ASS 设置分别说明标注效果。播放器像素另验。 |
| 交互 m4 · minor | `ai/editor-ai-text-tasks.js:585–605` 未逐条拦截超长建议，单条 4001 字符使整批被拒。 | 两种模式逐行过滤，超长行不影响正常行。缩短后可重新选择。 |

### 入口与说明

| 来源与等级 | 冻结版证据和影响 | 处置与复验 |
| --- | --- | --- |
| 交互 m5 · minor | `web/launcher/index.html:720,731–761` 配对按钮在模态框外，按指南点普通打开后已启动的服务无法就地配对。 | 弹窗增加配对次级按钮。离线用例区分普通、最近工程和配对启动，指南写明两条路径。原生窗口及间距另验。 |
| 交互 m6 · minor | `examples/orca_editor_agent.md:73–83` 混排两类快照会触发 `task_mismatch`，`examples/orca_editor_agent.py:293–322` 按请求管道受系统编码影响。 | 分别使用任务和自主快照。模拟非 UTF-8 系统管道，显式 UTF-8 后中文和 Emoji 双向一致。实际终端另验。 |
| 交互 n1 · nit | `CHANGELOG.md:9,63,69` 重复介绍配对，另列出基线已有的主副轨互换修复。 | 相对基线只新增一条外部 AI 特性及小节，保留其他记录。 |

## 第二轮新增与剩余问题

第二轮共 **2 major、6 minor**，含首轮测试 8 剩余的 1 项，不再另计。四个独立审查组在第二轮冻结树上的定向测试均通过，接口组为 29 项 Node、57 项 Python，编辑组为 150 项 Node，交互组为 59 项 Node，测试组为 164 项 Node、12 项 Python。各组有重叠。下表行号属于第二轮。两项 major 在前两轮均可复现，第三轮离线复验时原问题均未再出现。交互 R1 的弹窗问题已修，连接页余项见第三轮。

| 来源与等级 | 第二轮证据和影响 | 第三轮复验与回归入口 |
| --- | --- | --- |
| 编辑 · major | `media/waveform/word-blocks.js:330–368`、`ai/editor-ai-batch.js:21–24,279`。拖动 A 的字词期间 B 改字成功，取消拖动却把 B 恢复，记录仍显示成功。撤销还会带回 A 的临时预览。 | 离线实测拖动时 `busy`、无历史。松手后可重试，手改和 AI 分步撤销。取消后重读再应用，只撤销 AI 修改。浏览器用例 `word boundary drag blocks AI` 的期望值见下文。 |
| 接口 N1 · major | `server-editor/serve.py:2258–2264,3676–3701`、`ai/editor-ai-review.js:158–174`。A 窗口预览后 B 在同一服务换库，旧建议仍可应用。离线解析烧录输入得到新库的同名图，未实际烧录。 | 换库后旧项冲突并跳过，文字可重新确认。离线处理器拒绝过期图片和导出请求（409），未进入烧录解析。浏览器用例 `a second window changing the sticker library`。未测同路径原地覆盖。 |
| 接口 N2 · minor | `ai/editor-agent-session-core.js:304–319`、`maw/editor_agent_bridge.py:338,515–519`。81 个非 BMP 字符的合法工程 ID 被新限制拒绝，旧快照暂存返回 400，客户端最终收到 504。 | 无选区整轨配对后，旧读取经内存转发成功，新上下文仍受限。见 `legacy snapshots support long Unicode IDs` 和下方 Python 用例。配对前已选中时另见第三轮。 |
| 交互 R1 · minor | `ai/editor-ai-batch.js:176–182`、`ai/editor-ai-review.js:427–447`。固定字幕被替换后，重新打开延后核对会在取消批次后尝试显示已移除的对话框。模拟界面证实调用顺序，未发现越权。 | 模拟重开时整批取消，未再显示已移除的对话框。见 `authorization loss during reopen`、`reopening a deferred review`。连接页失效提示仍有遗漏，单列于第三轮。 |
| 交互 R2 · minor | `web/editor-template.html:1920`、`ai/editor-wiring-ai.js:66–72`。开关声称隐藏所有 AI 入口，实际仍可发送外部任务，易误判授权已停止。 | 源码已核对中英文开关和提示，仅控制内置功能。外部任务独立，停止访问须撤销授权。浏览器用例 `editor sends selected cues with built-in AI off`。 |
| 交互 R3 · minor | `ai/editor-ai-review.js:21–60,270–271`、`io/editor-agent-bridge.js:175,190`。手改冲突和 Gap 边界失败显示内部原因码，记录还可能重复显示。 | 模拟核对和记录已显示本地化原因，未知码有回退，回执不变。见 `review explains known reasons` 和 `record and review reason text`。 |
| 测试 A · minor | `ai/editor-ai-review.js:81–85,335–338`。首轮测试 8 的剩余路径。模拟 20 行 Gap 核对，打开、刷新、应用、确认后全局序列化累计 20、40、60、80 次。未测大工程耗时。 | 改为只读当前句。相同四步完整序列化次数均为 0，词项变化会使原确认失效。见 `20 Gap rows`。 |
| 测试 B · minor | `test_editor_agent_session.mjs:77–107,234–274`。替身漏接固定身份检查，同 ID 替换只判单项无权，真实接线取消整批。未发现实际越权。 | 接入生产身份检查后，刷新无行、关闭一次、记录取消、后续读取为 `inactive`。见 `real operations keep authorized draft`。 |

## 独立实测与测试夹具

- **第二轮冻结树**。Chromium 以单个测试进程串行运行三份生产入口测试文件，初跑 **37/39**，无跳过。桥接 14/14、内置核对 4/4、外部编辑 19/21。起点和时长框默认隐藏，两例在输入前超时。单独显式开启后第二轮 2/2 通过，首轮同条件两例都在期望 `busy` 时收到 `applied`。对照结果不替代初跑。
- **授权与媒体**。600 秒租约在第 595 秒仍可读，第 602 秒旧凭据返回 403。中英、明暗、两种窗口尺寸共 8 组预览，均未改字幕或增加撤销步骤。7.008 秒合成原片在 2.500–3.000 秒跳过「乙」，普通 SRT 和去空隙 SRT 均保留「甲丙」，下一句分别从 4.000 秒和 3.500 秒开始。实际播放跳转随撤销消失、随重做恢复。生产烧录结果为 6.508 秒，ffprobe 识别 H.264/AAC，ffmpeg 全解码通过，抽帧可读「甲丙」。
- **显示与报告**。第二轮离线报告在 375、768、1280 像素宽度下无横向溢出，A4 打印一页。编辑器英文默认标题仍为中文，Gap 记录把跳过的片段显示成改字结果，800×640 下延后核对浮钮持续遮挡字幕和搜索。第三轮源码已改用本地化标题、跳过词项与实际起止时段，并将「查看 AI 建议」移入主工具栏。另见 800 像素宽时长通知临时遮挡控件，关闭后恢复。新版页面和报告实测另记。
- **后续浏览器初跑**。正式用例改从真实设置开启时间框，两个时间项均通过。该次共 **42/43**，松手分支的预期数据未同步更新 `start_frame`、`end_frame`。第四轮已调整夹具。
- **第四轮冻结树**。生产 QA 原样运行三份 Chromium 测试文件，首组 5/5、其余 40/40，合计 **45/45**。首组覆盖固定选区和整轨两种预选长字幕 ID、客户端查询前清除失效凭据，以及字词拖动取消和松手。此结果不含后续新增的标记草稿和无关叠加轨场景。

## 第三轮新增观察与剩余问题

四个范围均未报告 blocker 或 major。编辑、接口、交互、测试分别报告 1、1、2、4 条 minor，合计 8 条。长 ID 配对问题由三方重复报告，合并为 **6 项**，含第二轮交互 R1 的连接页余项。行号指第三轮冻结树。**六项原触发路径均通过第四轮离线复验**，含上轮失败的五个用例。

定向检查按组统计，互有重叠。编辑 167/167、接口 119/119、交互 115/115、测试 152/157。测试组 5 个失败来自下表测试 1 和 2，不能由此判定实际导出失败或必需 CI 失败。第四轮冻结树上，四个独立审查组按上述顺序分别通过 58、31、85、87 项离线定向测试。生产 QA 结果另列。

| 来源与等级 | 第三轮证据和影响 | 第四轮离线复验 |
| --- | --- | --- |
| 编辑 · minor | `ai/editor-agent-session-core.js:262–264`。取消字词拖动后恢复整轨对象，已授权的另一句用旧快照重试得到 `skipped` / `not_authorized`。同一连接重读后可应用。 | 旧快照安全跳过且无历史。中英文提示均说明两种可能，记录与回执一致。同一授权重读后可应用并独立撤销、重做。 |
| 接口 N2 相邻路径 · minor，交互 N1 · minor，测试 3 · minor | `ai/editor-agent-session-core.js:39–44,179`。第二、三轮均可复现。配对前已选 81 个非 BMP 字符组成的合法字幕 ID，两种范围都无法建立会话。配对后改选又会把任务超限误报为要求长度错误。 | 两种范围均可配对和旧读。80 个时新读取正常，81 个时混发被拒且未入队，单发短 ID 可领取。见 `preselected legacy Unicode IDs`，浏览器入口为 `preselected non-BMP ID`。 |
| 交互 R1 余项 · minor | `io/editor-agent-bridge.js:122–149,278–279`。固定身份失效且批次已取消，客户端未查结果时仍显示已连接，旧凭据可复制。未发现越权。 | 模拟延后核对及连接窗口，在查询结果前已清空凭据、提示重配、禁用复制和发任务。失效只通知一次。见 `confirmed pinned identity loss`。 |
| 测试 1 · minor | `test_burn_toast.mjs:184–288`。模拟环境缺少贴纸版本函数，4/10 在准备字幕时提前失败。换回上一轮烧录模块则 10/10 通过。 | 注入实际纯函数后 10/10 通过，含原先四个失败场景。 |
| 测试 2 · minor | `test_editor_assets.py:344–357`。仍要求旧内联解析表达式，便携 OTIO 断言失败。换回上一轮模块则通过。 | Python 断言已按解析和请求字段更新并通过。`portable export sends the parsed timeline` 用模拟请求验证元数据、版本及冲突提示。 |
| 测试 4 · minor | `test_editor_ai_batch.mjs:311–316,343–345`。替身把缺词项的 Gap 写成成功，真实操作返回 `skipped` / `not_applied`，记录无详情。未发现产品误写。 | `real operations reject forcibly selected untimed gap` 强选确认后仍跳过，无详情、工程改动或历史。有效计时与异常替身分开验证。 |

## 第四轮新增问题与提交前复验

四组独立审查新增 **1 项 minor**。生产 QA 随后在同一冻结树上另行确认 **1 项提交前必修**。以下两项的修复均在冻结树之后，单测结果与生产复验分开记录。

- **测试 · minor · 无关叠加轨阻塞读取**。第三、四轮均可复现。`ai/editor-agent-session-core.js:85–106` 在过滤目标前先校验所有可读轨道 ID。只选主轨一句，另有 ID 含 81 个非 BMP 字符的叠加轨时，固定选区读取和两种授权下的指定任务领取均返回 `context_limit`，任务仍排队。80 个字符时正常。修订后限定范围只省略不含目标的超限轨道，整轨读取和实际超限目标仍拒绝。会话单测 24 项通过。复验入口为 `test_editor_agent_session.mjs` 的 `unrelated oversized overlay`、`selected oversized overlay` 及浏览器的 `an unselected oversized overlay ID`。
- **生产 QA · 提交前必修 · 标记草稿与 AI 共用撤销步骤**。把「原备注」改为「保留草稿甲乙」，选区为 `[4,6]`。焦点未移开时，外部修改第二句收到 `applied`，文本框被移除，焦点落到 `BODY`。界面显示原备注，导出数据已含新备注。标记名称或备注与 `replace_text` 或 `add_marker` 交叉时均有复现。手改和 AI 随一次 Ctrl+Z 同时撤销，一次 Ctrl+Y 同时恢复，第二次均无独立步骤。先按 Tab 提交手改再让 AI 应用，两次撤销和重做互相独立。

标记列表重绘移除输入框时触发 `change`（`markers/editor-markers-panel.js:353,426,680–703`）。`markers/editor-marker-editing.js:66–67` 先写 `DATA.markers`，再推送历史。此时 AI 批次仍持有历史锁，页面报错 `History is locked by an AI batch`（`web/shared/utils/history.js:93`）。修订后，标记编辑区的输入框或文本框有焦点时拦截批次写入。批次相关单测 42 项通过，见 `test_editor_ai_batch.mjs` 的 `focused marker editor fields` 等用例。新版仍须用浏览器用例 `focused marker note blocks direct AI edits until Tab` 和标记名称等交叉场景复验，检查 `busy` 时节点、焦点和选区保留，失焦回调无页面异常，重试后显示与导出一致且历史独立。

## 复验入口与结论

在项目根目录用仓库的有界入口运行。下列命令可重跑相关定向测试。文中列出的英文用例名片段可用于筛选。

```powershell
python -B scripts/run_check.py --timeout 60 -- node --test --test-concurrency=1 tests/test_editor_agent_session.mjs tests/test_editor_ai_batch.mjs tests/test_editor_ai_history.mjs tests/test_editor_ai_operations.mjs tests/test_editor_ai_review.mjs tests/test_editor_sticker_export_revision.mjs tests/test_burn_toast.mjs
python -B scripts/run_check.py --timeout 30 -- python -B -m unittest tests.test_editor_agent_bridge_protocol.ProtocolTests.test_legacy_unicode_id_uses_codepoints_new_context_uses_utf16 tests.test_editor_assets.EditorAssetContractTests.test_sticker_otio_exposes_portable_mode_and_relative_metadata
```

三份浏览器用例位于 `tests/e2e/`，分别为 `editor-agent-edit.spec.mjs`、`editor-agent-bridge.spec.mjs` 和 `editor-ai-text-review.spec.mjs`。首轮的 Gap、偏好、内置任务、启动器和客户端还可分别查 `tests/test_editor_ai_gap.mjs`、`tests/test_editor_ai_preferences.mjs`、`tests/test_editor_ai_tasks.mjs`、`tests/test_launcher_agent_pairing.mjs` 和 `tests/test_orca_editor_agent.py`。

**待补**　第四轮两项修订的新版生产复验（标记历史问题须在提交前确认）、更新后的界面与报告实测、终版全量和远端检查结论。启动器原生确认使用替身，未实测本机系统弹窗、真实剪贴板或其他平台。本记录不作为合并或发布确认。
