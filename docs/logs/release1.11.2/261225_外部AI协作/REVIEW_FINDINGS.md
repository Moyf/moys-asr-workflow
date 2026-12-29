# #511 外部 AI 协作独立审查与处置

2026-12-25 · 2.0 only · [离线报告](maw-ai-report.html) · [使用指南](../../../user/EXTERNAL_AI.md) · [协议 v1](../../../engineering/EDITOR_AGENT_PROTOCOL.md)

以下五轮记录来自 [#511](https://github.com/Moyf/moys-asr-workflow/pull/511) 功能分支，随 `f15cdead0` 归档。合流后的测试单独统计。

目标为 `2.0dev`。基线为 `25c413e0`，分支 `Moyf/maw-external-agent-bridge` 的开发起点为 `8403186b`。五轮冻结树是本地过程快照，短标识与行号仅作历史定位。以下数据按当轮代码记录，后续改动不回填首跑成绩。复验请使用待审分支和文末命令，无需获取这些快照。

| 轮次 | 冻结树 | 相对基线的文件数 | 相对上一轮的文件数 |
| --- | --- | --- | --- |
| 首轮 | `fcb689d6` | 67 | — |
| 第二轮 | `f55daa7f` | 70 | 48 |
| 第三轮 | `c2555474` | 80 | 33 |
| 第四轮 | `3f7caad3` | 83 | 16 |
| 第五轮 | `899b2e06` | 83 | 10 |

## 首轮发现与第二轮复验

首轮四个独立范围共报告 27 条，分为 **1 blocker、7 major、18 minor、1 nit**。其中 3 组重复，合并后共 24 项。保留各自编号和等级。

| 来源 | 审查范围 | 首轮依据 |
| --- | --- | --- |
| 接口 | 启动器、窗口授权、服务转发、会话和客户端 | 12 项 Node、55 项 Python 测试通过。另用合成字幕、真实页面会话及内存转发复现越界和交付问题。 |
| 编辑 | 六类操作、Gap、素材、批次、历史和内置文字任务 | 102 项 Node 测试通过。另用历史和资源夹具复现跨句撤销、原因截断等问题。 |
| 交互 | 编辑器、启动器、双语文案与交付文档 | 20 项 Node 测试通过。另用共享存储和模拟界面检查核对、预览及多轨目标。 |
| 测试 | 17 个测试相关文件及选测入口 | 实跑其中 3 个文件，13 项 Node、11 项 Python 通过。另以生产控制器和模拟界面核对测试断言。 |

各组用例有重叠，不相加。以下行号属于首轮。第二轮离线复验确认 23 项原触发路径已修，测试 8 剩余的 Gap 开销在第三轮复验通过。浏览器与媒体实测另列。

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
| 编辑 Major 2 · major | `state/editor-commands.js:161–165` 触发整表刷新，可能覆盖尚未触发 change 的起点或时长输入。首轮为源码追踪。 | 起点、时长框聚焦时均返回 `busy`，历史深度为零。生产页面复验了焦点、输入值、失焦提交和独立撤销。 |
| 测试 1 · major | `ai/editor-ai-batch.js:59–76` 只拦同一目标。混批另一项生效时模拟列表重建一次，行内编辑仍引用旧节点，有丢字风险。 | 主副轨草稿期间跨句混批都返回 `busy`，未执行刷新命令。结束编辑后用新请求 ID 重试，仅写一次。 |
| 交互 m1 · minor | `ai/editor-ai-batch.js:151–165` 首次遇到草稿时把建议显示为空。解除冲突后刷新反而报无效。 | 草稿阻塞核对时可重试。已有核对行保留原文与建议，用户手动清空后不自动回填。 |
| 测试 4 · minor | `ai/editor-ai-batch.js:138–143,193–199` 同句先改字再复核会误判本批写入为外部冲突，反序却成功。 | 两种顺序均先按原文加复核再改字，两项均应用。回执顺序不变，整批可一次撤销。 |
| 测试 8 · minor | `ai/editor-ai-text-tasks.js:540–545` 逐句重建索引。20 句发起阶段读空隙数据 20 次，单独测试 reader 无法覆盖实际调用。 | 第二轮内置任务与批次复查已改为 20 句共用一次全局深拷贝。Gap 核对的剩余开销见第二轮测试 A。 |

### 操作与核对

| 来源与等级 | 冻结版证据和影响 | 处置与复验 |
| --- | --- | --- |
| 测试 2 · major | `ai/editor-ai-gap.js:3,43–49` 只识别 ASCII 词界，允许仅移除 café 的 caf 或 привет 的 при。 | 按字素及词界双检。文字和词项 ID 两种半词请求均不产生区间或标记，整词与完整中文词项仍可选。 |
| 交互 M1 · major | `io/editor-agent-bridge.js:21–25` 两窗设置不同步。A 显示开启，B 关闭后 A 实际直接写入。 | 同源偏好同步，发起和提交任一开启均核对。双上下文模拟确认另一窗关闭后同步，清空存储后恢复核对。 |
| 交互 M2 · major | `ai/editor-ai-review.js:266–275,307–328` 未看效果也能应用，筛选后仍可提交隐藏项，贴纸加载失败未阻止应用。 | 筛选混批会先展示未看效果，贴纸延迟、加载失败均不能提前应用，正常项仍可选。生产页面另用合成透明贴纸核对显示。 |
| 编辑 Minor 2 · minor，测试 6 · minor | `maw/editor_agent_bridge.py:415` 接收 500 字符，`web/shared/utils/markers.js:90–101` 只保留 300，回执成功但尾字丢失。 | 统一上限为 300 个 UTF-16 码元，300 的尾字完整，301 和 500 被拒。已覆盖非 BMP 字符。 |
| 编辑 Minor 3 · minor | `ai/editor-ai-operations.js:278` 和 `ai/editor-ai-gap.js:73–76` 直接追加，300 ms 标记出现在 900 ms 后面。 | 按起点稳定排序。300 ms 的新复核排在 900 ms 之前，覆盖普通、复核与 Gap 同时点次序和重开。 |
| 编辑 Minor 4 · minor | `ai/editor-ai-text-tasks.js:567–598` 未识别已有 AI 清理范围，无法应用的建议反复可选。 | 内置加粗和 Emoji 核对复用操作检查。含局部清理、超长和正常建议时，核对与直接模式均只有正常行应用。 |
| 交互 m2 · minor | `ai/editor-ai-review.js:222–246` 同起点同原文的主副轨卡片难以区分，容易改错轨道。 | 模拟卡片显示轨道与字幕 ID，同起点同原文可区分。浏览器混选已核对双轨目标，未单测同文多轨导出。 |
| 交互 m3 · minor | `ai/editor-ai-review.js:130–142` 按主轨渲染副轨色，关闭颜色预览时也着色，与播放器不符。 | 模拟核对按副轨基础色、关闭预览与 ASS 设置分别说明标注效果。未逐像素比对副轨颜色。 |
| 交互 m4 · minor | `ai/editor-ai-text-tasks.js:585–605` 未逐条拦截超长建议，单条 4001 字符使整批被拒。 | 两种模式逐行过滤，超长行不影响正常行。缩短后可重新选择。 |

### 入口与说明

| 来源与等级 | 冻结版证据和影响 | 处置与复验 |
| --- | --- | --- |
| 交互 m5 · minor | `web/launcher/index.html:720,731–761` 配对按钮在模态框外，按指南点普通打开后已启动的服务无法就地配对。 | 弹窗增加配对次级按钮。离线用例区分普通、最近工程和配对启动，指南写明两条路径。原测试在空白页访问存储报错，改为直接重开启动器生产页，替身桥接 8 组通过，弹窗按钮间距 8 px。未操作原生窗口。 |
| 交互 m6 · minor | `examples/orca_editor_agent.md:73–83` 混排两类快照会触发 `task_mismatch`，`examples/orca_editor_agent.py:293–322` 按请求管道受系统编码影响。 | 分别使用任务和自主快照。模拟非 UTF-8 系统管道，显式 UTF-8 后中文和 Emoji 双向一致。另在实际 Orca 会话的 CP437 管道中复验通过。 |
| 交互 n1 · nit | `CHANGELOG.md:9,63,69` 重复介绍配对，另列出基线已有的主副轨互换修复。 | 相对基线只新增一条外部 AI 特性及小节，保留其他记录。 |

## 第二轮新增与剩余问题

第二轮共 **2 major、6 minor**，含首轮测试 8 剩余的 1 项，不再另计。四个独立审查组在第二轮冻结树上的定向测试均通过，接口组为 29 项 Node、57 项 Python，编辑组为 150 项 Node，交互组为 59 项 Node，测试组为 164 项 Node、12 项 Python。各组有重叠。下表行号属于第二轮。两项 major 在前两轮均可复现，第三轮离线复验时原问题均未再出现。交互 R1 的弹窗问题已修，连接页余项见第三轮。

| 来源与等级 | 第二轮证据和影响 | 第三轮复验与回归入口 |
| --- | --- | --- |
| 编辑 · major | `media/waveform/word-blocks.js:330–368`、`ai/editor-ai-batch.js:21–24,279`。拖动 A 的字词期间 B 改字成功，取消拖动却把 B 恢复，记录仍显示成功。撤销还会带回 A 的临时预览。 | 离线实测拖动时 `busy`、无历史。松手后可重试，手改和 AI 分步撤销。取消后重读再应用，只撤销 AI 修改。浏览器用例 `word boundary drag blocks AI` 的期望值见下文。 |
| 接口 N1 · major | `server-editor/serve.py:2258–2264,3676–3701`、`ai/editor-ai-review.js:158–174`。A 窗口预览后 B 在同一服务换库，旧建议仍可应用。离线解析烧录输入得到新库的同名图，未实际烧录。 | 换库后旧项冲突并跳过，文字可重新确认。离线处理器拒绝过期图片和导出请求（409），未进入烧录解析。浏览器用例 `a second window changing the sticker library`。未测同路径原地覆盖。 |
| 接口 N2 · minor | `ai/editor-agent-session-core.js:304–319`、`maw/editor_agent_bridge.py:338,515–519`。81 个非 BMP 字符的合法工程 ID 被新限制拒绝，旧快照暂存返回 400，客户端最终收到 504。 | 无选区整轨配对后，旧读取经内存转发成功，新上下文仍受限。见 `legacy snapshots support long Unicode IDs` 和下方 Python 用例。配对前已选中时另见第三轮。 |
| 交互 R1 · minor | `ai/editor-ai-batch.js:176–182`、`ai/editor-ai-review.js:427–447`。固定字幕被替换后，重新打开延后核对会在取消批次后尝试显示已移除的对话框。模拟界面证实调用顺序，未发现越权。 | 模拟重开时整批取消，未再显示已移除的对话框。见 `authorization loss during reopen`、`reopening a deferred review`。连接页余项见第三轮，第四轮已核对。 |
| 交互 R2 · minor | `web/editor-template.html:1920`、`ai/editor-wiring-ai.js:66–72`。开关声称隐藏所有 AI 入口，实际仍可发送外部任务，易误判授权已停止。 | 源码已核对中英文开关和提示，仅控制内置功能。外部任务独立，停止访问须撤销授权。浏览器用例 `editor sends selected cues with built-in AI off`。 |
| 交互 R3 · minor | `ai/editor-ai-review.js:21–60,270–271`、`io/editor-agent-bridge.js:175,190`。手改冲突和 Gap 边界失败显示内部原因码，记录还可能重复显示。 | 模拟核对和记录已显示本地化原因，未知码有回退，回执不变。见 `review explains known reasons` 和 `record and review reason text`。 |
| 测试 A · minor | `ai/editor-ai-review.js:81–85,335–338`。首轮测试 8 的剩余路径。模拟 20 行 Gap 核对，打开、刷新、应用、确认后全局序列化累计 20、40、60、80 次。未测大工程耗时。 | 改为只读当前句。相同四步完整序列化次数均为 0，词项变化会使原确认失效。见 `20 Gap rows`。 |
| 测试 B · minor | `test_editor_agent_session.mjs:77–107,234–274`。替身漏接固定身份检查，同 ID 替换只判单项无权，真实接线取消整批。未发现实际越权。 | 接入生产身份检查后，刷新无行、关闭一次、记录取消、后续读取为 `inactive`。见 `real operations keep authorized draft`。 |

## 独立实测与测试夹具

- **第二轮冻结树**。Chromium 以单个测试进程串行运行三份生产入口测试文件，初跑 **37/39**，无跳过。桥接 14/14、内置核对 4/4、外部编辑 19/21。起点和时长框默认隐藏，两例在输入前超时。单独显式开启后第二轮 2/2 通过，首轮同条件两例都在期望 `busy` 时收到 `applied`。对照结果不替代初跑。
- **授权与媒体**。600 秒租约在第 595 秒仍可读，第 602 秒旧凭据返回 403。中英、明暗、两种窗口尺寸共 8 组预览，均未改字幕或增加撤销步骤。7.008 秒合成原片在 2.500–3.000 秒跳过「乙」，普通 SRT 和去空隙 SRT 均保留「甲丙」，下一句分别从 4.000 秒和 3.500 秒开始。实际播放跳转随撤销消失、随重做恢复。生产烧录结果为 6.508 秒，ffprobe 识别 H.264/AAC，ffmpeg 全解码通过，抽帧可读「甲丙」。
- **显示与报告**。第二轮离线报告在 375、768、1280 像素宽度下无横向溢出，A4 打印一页。编辑器默认英文标题显示中文，Gap 记录把跳过片段显示成改字结果，800×640 下延后核对浮钮持续遮挡字幕和搜索。第三轮在 800×640、1440×960 的中英明暗 8 组中复验，工具栏「查看 AI 建议」不遮挡，英文标题及跳过「乙」的 2.500–3.000 秒均准确。4 项应用、1 项跳过的记录随撤销和重做同步。窄屏临时通知仍可能覆盖部分工具，可手动关闭或等它消失。
- **第三轮浏览器**。正式用例改从真实设置开启时间框，两项均过。初跑 **42/43**，松手用例预期漏改 `start_frame`、`end_frame`，隔离修正后通过。第二轮代码运行 4 条新增用例均失败，其中 3 条到达断言，1 条在新工具栏选择器处停止。改从旧浮钮进入另行复现 `InvalidStateError`。
- **第三轮换库**。另一窗口换成含同名贴纸的新库，旧取图、预检和四个导出或烧录入口均返回 409，无新文件。混批只应用文字，旧贴纸为 `skipped` / `asset_unavailable`。重读后逐字节核对便携 OTIO 与两种 OTIOZ，三包只含新图。新图烧录为 H.264/AAC，7 秒、24 fps、168 帧，只有第 120–141 帧命中新色（从 0 计）。另两条 ASS 实际帧用例在第二、三轮均超时，基线对照见下文。
- **第四轮浏览器**。三份文件 **45/45**（编辑 27、桥接 14、内置 4，44 项生产页面、1 项插桩），无跳过或重试。松手为 2597 ms、第 78 帧，Esc 恢复 2500 ms、第 75 帧。固定选区和整轨预选长 ID、查询前清除失效凭据这三例在第三轮代码均失败。800 像素宽中英文另验 6/6。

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

四组独立审查新增 **1 项 minor**。生产 QA 在同一冻结树上另行确认 **1 项提交前必修**。第五轮对照两项修订。

- **测试 · minor · 无关叠加轨阻塞读取**。第三、四轮均可复现。`ai/editor-agent-session-core.js:85–106` 在过滤目标前先校验所有可读轨道 ID。只选主轨一句，另有 ID 含 81 个非 BMP 字符的叠加轨时，固定选区读取和两种授权下的指定任务领取均返回 `context_limit`，任务仍排队。80 个字符时正常。修订后限定范围只省略不含目标的超限轨道，整轨读取和实际超限目标仍拒绝。会话单测 24 项通过。复验入口为 `test_editor_agent_session.mjs` 的 `unrelated oversized overlay`、`selected oversized overlay` 及浏览器的 `an unselected oversized overlay ID`。
- **生产 QA · 提交前必修 · 标记草稿与 AI 共用撤销步骤**。把「原备注」改为「保留草稿甲乙」，选区为 `[4,6]`。焦点未移开时，外部修改第二句收到 `applied`，文本框被移除，焦点落到 `BODY`。界面显示原备注，导出数据已含新备注。备注配合 `replace_text`、备注配合 `add_marker`、名称配合 `replace_text` 三种组合均复现。手改和 AI 随一次 Ctrl+Z 同时撤销，一次 Ctrl+Y 同时恢复，第二次均无独立步骤。先按 Tab 提交手改再让 AI 应用，两次撤销和重做互相独立。

标记列表重绘移除输入框时触发 `change`（`markers/editor-markers-panel.js:353,426,680–703`）。`markers/editor-marker-editing.js:66–67` 先写 `DATA.markers`，再推送历史。此时 AI 批次仍持有历史锁，页面报错 `History is locked by an AI batch`（`web/shared/utils/history.js:93`）。修订后，标记编辑区的输入框或文本框有焦点时拦截批次写入。批次相关单测 42 项通过，见 `test_editor_ai_batch.mjs` 的 `focused marker editor fields` 等用例。浏览器回归入口为 `focused marker note blocks direct AI edits until Tab`。

## 第五轮专项验收

编辑、接口、交互、测试四组独立复审分别通过 79、79、96、79 项定向测试，均未发现提交阻断项。独立测试覆盖 8 组长轨和 4 组手改标记场景。把同一组新增测试用于第四轮核心，8 项失败、2 项对照通过。各组有重叠，以下各层均不累加。

### 标记与叠加轨

第四、五轮分别核对 1,342 个文件及服务入口，两轮的 Editor、Launcher 构建、新鲜度和类型检查合计 10/10。第五轮会话与批次单测 66/66。三份 Chromium 用例 **47/47**（编辑 29、桥接 14、内置核对 4），无重试或跳过。46 项使用生产页面，隐藏双语轨选择一项使用插桩页面与真实 HTTP，内置 AI 提供方用替身。第四轮代码跑同版两条新增用例均失败，分别返回 `applied` 并触发历史锁错误、读取上下文返回 `error`。检测用的 12 个端口已释放。

- **标记 6/6**。名称和备注分别与改字、加标记交叉，另测起点从 100 改为 320。五个未提交场景均返回 `busy`，原节点、焦点和输入值保留，文本选区仍为 `[4,6]`。数字框不提供选区读数。按 Tab 后用原快照和新请求 ID 重试成功。含提前 Tab 对照，逐步导出核对两次撤销依次回退 AI、手改，两次重做反序恢复，无页面异常。
- **叠加轨 4/4**。未选中的 81 个非 BMP 字符长轨 ID 不再阻塞固定选区读取或指定短主句任务领取。80 个字符正常，实际目标超限和整轨读取遇到超限轨道仍拒绝。

### 本机双向协作

- **真实链路**。Orca 会话通过 `examples/orca_editor_agent.py --listen`、本机 EditorServer 和 Chromium 操作合成工程。取消后迟到回复被丢弃，空建议后仍可领取第三条，改「却认」为「确认」，页面核对、授权读回和撤销重做通过。跨页面隔离，断开后旧凭据被拒，新授权不能沿用旧批次或快照。另测主动读取、提示、提交和查询结果，CP437 环境的 UTF-8 管道中文与 Emoji 往返一致。
- **启动器**。LauncherApi 真实启动服务子进程，批准码通过内存交接，未进入启动参数或返回值。撤销后返回 403，关闭后子进程退出且端口释放。原生确认窗、系统打开与剪贴板用替身，未覆盖系统级端到端。
- **旧只读示例**。生产包、真实服务与无头 Chromium 下运行 `examples/orca_editor_read.py` 共 11 次，8 次成功、撤销后 3 次如期返回 403。按 Enter 应用但未存盘的中文可读。固定首句后改选第二句仍只读到首句及其引用，重新授权整轨才读到两句。该组未另测双语、隐藏输入交互或未按 Enter 的草稿。
- **两句校样**。初跑脚本配对后重复点选，双选丢失，清理进程等待超时。确认无残留后只调整脚本。沿用原选区后，原工程和 ZIP 解压版各通过一轮。校样包仅含 `demo.mosp`、8 秒静音 `demo.wav` 和 `README.txt`，仓库不附 ZIP。同批 `pending` → `applied`，核对并二次确认后保留「我我想说奥卡」原文，只跳过首个「我」（3.200–3.500 秒），并把「它能较对字幕」改为「它能校对字幕」。整批一次撤销、一次重做。普通 SRT 两条分别为 3.500–5.000 秒「我想说奥卡」、5.600–7.400 秒「它能校对字幕」。

## 全量首跑与基线对照

第五轮本地环境为 Windows、PowerShell 7.6、Python 3.11.14、Node v24.24.0，Playwright 1.62.0 使用 Chromium 1234。下列基线对照均使用 `25c413e0`，保留相同环境、原始测试和权限。额外诊断只在隔离副本进行。

| 检查 | 第五轮结果 | 对照和限制 |
| --- | --- | --- |
| 定向及构建 | Node 215、Python 121、媒体必测 42 项均通过。两端生产构建、新鲜度、类型、Ruff、个人路径和 Launcher 版本 `v2.0.0-beta.1` 校验通过。 | 官网同步无差异，检查通过，离线构建 48 页。文档 0 新断链、0 结构错误，两份归档同有 7 条日志导航警告。 |
| Node 全量 | **2,091 通过，1 个文件加载失败**。`test_ass_download_readiness.mjs:9` 的 Acorn 报 `'return' outside of function (1211:0)`，文件内 6 项未执行。 | 基线同错。仅诊断副本允许 `allowReturnOutsideFunction` 后 6/6，不计入正式成绩。 |
| Python 全量 | 212 个文件共 4,091 项，**4,049 通过、2 错误、40 跳过**。`test_runtime_winsecurity.py` 的 `WindowsSecurityIntegrationTests` 中 `test_atomic_private_creation_and_reuse`、`test_existing_world_writable_root_is_not_adopted_or_repaired` 因目录链权限抛错。 | 基线同错。跳过中 26 项要求 POSIX FFmpeg/FFprobe，12 项受平台限制，1 项缺 8.3 别名，1 项缺真实对齐样例。 |
| 本地准入模拟 | 83 个文件触发 10 组有限准入，Python 161、Node 120 项通过。影响映射提示有未知输入或未识别的使用方。 | 人工复核了 `.gitignore` 仅放开三个示例文件，以及客户端、网站映射、编辑器与启动器接线、协议、导出和历史风险。选中 144 个浏览器文件都在下述全量中，子集首跑 1,555 通过、11 失败。 |

**首轮实现配第五轮测试**。这是回归对照，单独统计。旧 Node 首跑 136 个报告项中 85 过、51 败，含文件级错误。贴纸等待停滞约 142 秒，仅终止已确认的测试子进程。单文件每例限时 6.5 秒后 17 过、7 败、1 超时取消，卡在 `whenReady` 的用例在第五轮定向和全量均约 4 秒通过。按第五轮通过的 215 个名称去重，首轮 86 过、40 断言失败、8 缺接口或回调、1 目录队列错误、1 超时，另 79 项因 5 个文件加载失败未执行。旧 Python 65 项中 55 过、8 断言失败、2 缺接口。

### Chromium 首跑与 19 项原样复跑

176 个文件分 10 片串行，每片 2 个 worker。1,818 个唯一用例中 **1,799 通过、19 失败**，无重试、跳过或未执行。上述协作三组 47 项在全量中也全部通过。第一片结束后额外出现的 PowerShell 模块缓存已归档，按原校验规则复核无已跟踪文件变更。

下表数字均为失败数。对首跑失败的 19 项，逐一核实两份归档的 10 个既有 spec 内容相同，在生产构建上用单 worker 原样复跑。第五轮 2 过 17 败，基线 1 过 18 败。**17 项两边同一步失败，1 项仅基线失败，1 项均通过**。未见仅第五轮失败，仍不能排除偶发问题。复跑不改首跑的 19 项失败。

| 文件（相对 `tests/e2e/`） | 首跑 | 第五轮复跑 | 基线复跑 | 首跑现象 |
| --- | ---: | ---: | ---: | --- |
| `custom-shortcuts.spec.mjs` | 1 | 1 | 1 | 点击媒体名，实际按命令优先复制完整路径，期望文件名。 |
| `editor-entry-retirement.spec.mjs` | 1 | 1 | 1 | 编辑入口响应为空。 |
| `launcher-error-context.spec.mjs` | 2 | 2 | 2 | 中文 900 和英文 760 像素宽时，纵向间距断言失败。 |
| `multi-subtitle.spec.mjs` | 1 | 0 | 1 | 拖动主副字幕前读取主字幕右边界，布局尚未就绪。 |
| `new-features.spec.mjs` | 1 | 1 | 1 | 启动器英文卡片实际显示 Comparison tools，与期望不同。 |
| `project-async-lifecycle.spec.mjs` | 2 | 2 | 2 | 第二次选媒体后未见错误提示或新波形来源。 |
| `script-timestamp-alignment.spec.mjs` | 6 | 6 | 6 | 新功能弹窗拦截文稿匹配工具入口。 |
| `sticker-preview-lifecycle.spec.mjs` | 2 | 2 | 2 | ASS 实际帧首个时间标签 5 秒内未出现，未到换库或滚动断言。 |
| `timed-text-save-shortcuts.spec.mjs` | 2 | 1 | 1 | 过期样式保存未读到按键记录。另一次刷新失败后再保存，未见第二个请求。 |
| `waveform-view-performance.spec.mjs` | 1 | 1 | 1 | 第二次打开设置等待 10 秒超时。 |
| **合计** | **19** | **17** | **18** | |

### 隔离诊断，不计入正式结果

首批 11 组辅助观察与后续时序探针均独立运行，不能据此还原每次首跑的原因。

- **入口和界面**。测试副本缺少官方 `assets/show.webp`，单独补齐后入口原例通过。间距两例实际同排，水平间隔约 249、75 px，控件不相交。仅在隔离环境关闭引导弹窗后，两版文稿匹配均 5 过、1 项后续文案不符。第五轮多字幕拖动复跑和观察都过，未捕获失败时具体缺失的布局值。波形绘制后首个动画帧约等了 13.49 秒，底层耗时来源未确定。
- **贴纸实际帧**。字体覆盖完成后 `/api/ass-frame` 返回 200，独立观察约 8.24、7.56 秒才出图。打开前等待字体覆盖就绪，原 Playwright 夹具保留行为断言 2/2。另用真实 EditorServer 加载生产包，从 DOM 读取播放器，2/2。首次观察器将 9 段动态 JSON 当作静态内容，自检失败，修正后逐段核对静态脚本并解析动态数据通过。换库后同名图像素为新图蓝色 `[0,0,255]`，滚动 80/40 px，0.500 和 0.700 秒的图层误差均为 0 px，换媒体后隐藏并清图。
- **媒体和保存时序**。两版相关的 6 个模块与两份 spec 内容相同。第五轮第二次选择 `invalid.wav` 或 `b.wav` 时，首次导入仍在静默保存。基线选择前者时也在处理中，选后者时已结束则通过。两版过期样式 Ctrl+S 均观察到先读出空数组，零延迟回调随后写入 `true`。刷新失败后重按 Ctrl+S 一例，两版原样复跑都过。另一次第五轮观察中首次保存尚未结束，基线在完成后按键发出第二次请求，未捕获基线同一步失败。

## 在待审分支复验

使用仓库已有开发依赖和 Chromium，从项目根目录执行。前两条重跑相关模块和协议边界，随后生成并检查两端生产包，再串行跑三份浏览器用例。可按表中英文用例名用 `-g` 筛选浏览器场景。

```powershell
python -B scripts/run_check.py --timeout 60 -- node --test --test-concurrency=1 tests/test_editor_agent_session.mjs tests/test_editor_ai_batch.mjs tests/test_editor_ai_history.mjs tests/test_editor_ai_operations.mjs tests/test_editor_ai_review.mjs tests/test_editor_sticker_export_revision.mjs tests/test_burn_toast.mjs
python -B scripts/run_check.py --timeout 30 -- python -B -m unittest tests.test_editor_agent_bridge_protocol.ProtocolTests.test_legacy_unicode_id_uses_codepoints_new_context_uses_utf16 tests.test_editor_assets.EditorAssetContractTests.test_sticker_otio_exposes_portable_mode_and_relative_metadata
python -B scripts/run_check.py --timeout 180 -- node scripts/build-editor.mjs --write
python -B scripts/run_check.py --timeout 180 -- node scripts/build-editor.mjs --check
python -B scripts/run_check.py --timeout 180 -- node scripts/build-launcher.mjs --write
python -B scripts/run_check.py --timeout 180 -- node scripts/build-launcher.mjs --check
python -B scripts/run_check.py --timeout 900 -- node node_modules/@playwright/test/cli.js test --config=tests/config/playwright.config.mjs --project=chromium --workers=1 --retries=0 --trace=off tests/e2e/editor-agent-edit.spec.mjs tests/e2e/editor-agent-bridge.spec.mjs tests/e2e/editor-ai-text-review.spec.mjs
```

1. **授权**。按[使用指南](../../../user/EXTERNAL_AI.md)用虚构两句的副本配对。默认无写权限。尚未手选范围时启用写权限会自动切到固定选区，也可按需手选整轨。固定两句后只选一句发任务，确认任务仅含一句，主动读取仍限原两句。双语轨需另行允许，客户端每次准确点名。仅打开文件选择器并在开始加载前取消应保持授权。一旦开始加载，即使失败也撤销。
2. **客户端与记录**。启动 `python -X utf8 -u examples/orca_editor_agent.py --listen`，按提示在本机输入配对凭据。依指南用任务 ID 和本次目标应答，依次核对取消后迟到回复、空建议后继续领取、改字后整批撤销和重做。记录只保留本次工程会话，撤销不改写原执行回执。
3. **交叉编辑与导出**。给两句分别准备重复词的可靠词级时间和错字，按上面的校样时段检查普通 SRT。另用缺可靠时间码的词项核对警告默认未勾选，强选后若仍无可靠边界应安全跳过。关闭外部核对后聚焦标记备注，向另一句提交改字，应收到 `busy`。按 Tab 再用新请求 ID 重试，逐步核对导出、焦点及独立历史。
4. **对照失败**。在独立基线副本和待审代码各自构建，用同一环境、相同测试和原始断言，将上面 Chromium 命令末尾三个路径替换为失败表中的对应文件。先保留原始超时和弹窗，再独立观察字体、布局和保存时序。Node 可单跑 `tests/test_ass_download_readiness.mjs`，Python 可单跑 `tests.test_runtime_winsecurity.WindowsSecurityIntegrationTests`，保留目录权限检查。

**验收边界**。未实测真实内置 AI 提供方、原生系统弹窗、系统打开、剪贴板、其他平台及其他 AI 宿主。以上为本地证据，远端准入以待审提交对应的 GitHub `Change acceptance`、辅助测试和复审结果为准。本记录不确认合并或发布。
