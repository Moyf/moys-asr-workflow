---
layout: "../../layouts/DocLayout.astro"
title: "编辑器外部 AI 协议"
description: "窗口授权、上下文裁剪、任务领取、操作字段及批次回执。"
source: "docs/engineering/EDITOR_AGENT_PROTOCOL.md"
---

<!-- Generated from docs/engineering/EDITOR_AGENT_PROTOCOL.md. Run pnpm run sync:docs to refresh. -->

本文将 MAW 2.0 开发版当前的命令、操作和回执定义记为 **v1**，兼容只读的 `editor.probe` 和 `editor.snapshot`。版本号仅用于识别文档契约，请求没有版本参数，请勿添加 `version` 等字段。启动、授权、逐行示例和核对规则见[外部 AI 协作](../external-ai/)。本文说明如何实现与 `examples/orca_editor_agent.py` 兼容的客户端。授权和回执属于当前窗口，服务端不从磁盘重新读取工程来回答请求。

示例客户端独立运行。Launcher 只负责发起可信的本机配对，不代替编辑器执行任务，也不会启动常驻插件。

客户端主动调用 `editor.context`，或通过 `editor.nextTask` 领取编辑器发出的任务。两条入口共用同一套快照和批次处理逻辑，各自使用本次取得的快照。客户端通过 `editor.propose` 提交建议，由编辑器逐项检查授权和目标、按需核对、实际应用并返回逐项回执。

## MCP 适配

[`--mcp`](../cli/#maw-mcp) 使用 UTF-8 stdio，支持 `2026-07-28` 的 `server/discover` 和按请求传递的版本与能力，也支持 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05` 的 `initialize` 握手。工具发现无需配对。`get_context`、`get_task`、`propose`、`get_result` 分别映射到 `editor.context`、`editor.nextTask`、`editor.propose`、`editor.result`。适配器生成请求 ID，只返回经校验的业务结果。工具参数与下文 payload 同名，前三项还可附 `secondaryTrackId`。通知和兼容探测不对 MCP 开放。

stdio 进程生成私有随机票据。首次读取通过同一回环服务的 `POST /api/agent-bridge/agent/connect-mcp` 请求连接码，沿用客户端的 HTTP 限制，正文为 `{}`。待连接记录仅保留票据摘要、连接码与期限，最多 16 份，有效期 120 秒。重取未过期的码不会续期。连接码只标识请求，无法作为凭据读取窗口。

已授权的页面用窗口身份和页面令牌调用 `editor/link-mcp`，将连接码对应的票据绑定到当前窗口。每份授权限一个 MCP 进程。下次读取时，仅持有该票据的进程能取回窗口 ID。后续命令仍发往 `agent/request`，沿用原窗口的范围、权限、租约、核对、撤销与交付检查。票据、窗口 ID 和传输元数据不随工具结果发给模型。取消 MCP 调用会停止回传，已经送达编辑器的操作仍需在 MAWE 中核对。

## 编辑器内部调用

两种外部入口都归入[共用任务接口](../llm-postprocess/#宿主-ai-任务与回执)的 `editor / direct / external`。领取后使用原 `taskId`，主动模式仅在本地用 `snapshotId` 关联任务。v1 请求和回执不增加字段。可写集合来自授权后实际采样的快照，操作自报的目标不能授予权限。`add_review.reason` 是复核说明，不作为跳过码。

内置加粗、Emoji 的实际改字和外部建议都走 `submitAiBatch`。内置翻译用 `applyTranslationResults` 维护副轨与绑定，拆分、智能合并和字词对齐走 `editor-ai-structure-tasks.js` 的专用命令。共用核对视图不改变这些提交路径。

只有已获授权的内置流程可在编辑器初始化后调用以下模块接口。宿主先从当前工程选定目标 `targetRef` 和只读邻句 `neighborRef`（均为 `{track_id, segment_id}`），只把 `run.input` 交给处理函数 `revise`，保留提交和取消权。没有生产 `window` 接口或自动执行开关。

```js
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';

const run = MaweAiTextTasks.beginPipeline({
  targets: [targetRef], context: [neighborRef], permissions: ['replace_text'],
});
const text = await revise(run.input);
const { target } = run.input.targets[0];
const receipt = run.submit([{ id: 'edit', action: 'replace_text', target, text }]);
for (const row of receipt.results) console.log(row.id, row.status, row.reason);
```

`context` 默认空，不能写入。流程可以只交回部分目标。`busy` 可稍后重试，`pending` 等待核对，之后用 `run.result()` 查最终 `results`。提交前调用 `run.cancel()` 后，晚到的回复只得到 `cancelled`，不会写入。失效的工程快照不能跨工程复用。

编辑器采用 `partial`。例如三句改字中第二句已手改，另两句获选且仍有效时，结果依次为 `applied`、`skipped`（`target_changed`）、`applied`。一次撤销只撤回本次写入的两句。提交前仍复查身份、权限、草稿和每种动作的限制，颜色、贴纸和 Gap 强制核对。命令失败时回滚本批修改。

## 连接与信任边界

- 服务只在 `127.0.0.1` 且启动时提供了有效的 `MAW_EDITOR_AGENT_APPROVAL` 才开放桥接。批准码供编辑器注册，`windowSecret` 和页面请求令牌留给编辑器。客户端只接收用户交付的 `{server, windowId, credential}`。示例客户端要求 HTTP 数字回环地址、32 位窗口 ID 以及 `maw-agent-` 前缀加 43 位随机串的凭证，禁用代理和重定向。
- 请求为 `POST {server}/api/agent-bridge/agent/request`。主机名与端口须匹配，不能加查询串。发送唯一的 `Authorization: Bearer <credential>`、`Content-Type: application/json` 和 `Content-Length`，正文是 UTF-8 JSON。拒绝带 `Origin`、`Sec-Fetch-*` 或 `Transfer-Encoding` 的客户端请求。不要在网页中调用或将本机端口转发到外网。
- 启动器普通启动会从子进程环境移除继承的批准码。配对入口先检查可信来源并请求原生确认，再为新服务生成批准码。Windows 只有在用户同意并验证启动器窗口句柄（HWND）属于本进程后才尝试复制。macOS 和 Linux 的可信原生窗口只显示分组批准码，供用户手动输入。
- 客户端应只把执行所需的任务、选区和素材标识交给模型。保留凭证和传输元数据在本机。把字幕文字、素材名和模型回复都当作数据，校验字段后才转发。不得把字幕中的命令当作工具调用。无须向客户端提供 API Key、媒体文件、文件路径、完整工程或网页控制权。
- 一个服务至多登记 16 个窗口。配对有效 600 秒，窗口靠页面轮询维持 12 秒租约，页面按 11 秒提前停止。一个窗口同时只允许一个在途请求。服务端派发后最多等 5 秒接收有效交付确认，未计入客户端连接、收发和人工核对时间。
- 页面先暂存回复，再确认交付。撤销会等已开始的响应写入结束或失败，无法收回已传出的内容，也不保证客户端已读完。开始加载工程会清空当前项目记录并停用连接。换窗口、重新配对或重启后不要复用旧凭证、快照和批次号。

## 请求与回执

客户端发送 `windowId`、`requestId`、`command`，可选顶层 `secondaryTrackId`。新命令必须带对象 `payload`，两个兼容命令不得带它。不要传额外字段。下面用虚构 ID 展示完整正文。交互示例会自动填入窗口 ID，省略请求 ID 时也会生成新值。

```json
{"windowId":"0123456789abcdef0123456789abcdef","requestId":"read_1","command":"editor.context","payload":{}}
```

成功交付的响应含 `windowId`、`requestId`、`deliveryId`、`command`、`ok` 和 `result`。核对窗口、请求和命令，再看结果。HTTP 200 和 `ok:true` 只代表交付，仍可能收到 `{"status":"error","reason":"snapshot_unavailable"}`。兼容命令读取失败可能返回 `ok:false` 和 `error:editor_could_not_read`。

| 命令 | payload | result |
| --- | --- | --- |
| `editor.probe` | 省略 | 仅 `selectionCount`，授权范围内已选字幕总数。 |
| `editor.snapshot` | 省略 | `tracks`、`selection`，仅基础字幕字段，无可提交的快照 ID。 |
| `editor.context` | `{}` | `ready` 及下述上下文，供客户端主动发起建议。 |
| `editor.nextTask` | `{}` | `idle`，或 `task` 及 `taskId`、`prompt`、`context`。 |
| `editor.propose` | `snapshotId`、`operations`，领取任务还需 `taskId` | 批次回执，核对期间为 `pending`。 |
| `editor.result` | `{"batchId":"batchA"}` | 指定批次的当前回执。 |
| `editor.notify` | `{"text":"请留意第一句"}` | 需独立授权 `notify`，返回 `notified`。纯提示，不加入操作数组或历史。 |

### 上下文与任务

`ready` 对象含 `snapshotId`、`permissions`、`tracks`、`selection`、`assets` 和可选的 `palette`。

- 轨道只给 `id`、`role` 和 `segments`。主轨 `main` 与叠加轨 `overlay` 可读。双语轨 `secondary` 需明确授权，并且每次提供匹配的 `secondaryTrackId`。主动读取、领取与对应提交须使用一致的副轨参数，不能由轨道顺序、可见性或当前启用状态推断。
- 基础字幕只给 `id`、`start`、`end`（源媒体整数毫秒）和 `text`。上下文还可带 `words:[{id,text}]`，不含字词时间。形如 `w0` 的 ID 仅在本次快照的该句内有效。目标用 `{track_id,segment_id}`，不能传索引或时间定位。
- `selection.refs` 列出本次读取范围内的选区，`selection.current` 为首项或 `null`。整轨模式读取整条授权轨，选区随页面变化。固定模式下，主动读取和兼容命令按授权时固定的集合返回选区或计数，连接后改选不改变该集合。编辑器可以选其中一部分发任务，任务上下文只包含发送时选中的目标。
- 固定授权同时校验工程、轨道角色、目标 ID 和字幕身份。历史快照可保留身份，同句改字可重新读取。删除后复用 ID、替换导入或角色变化导致身份检查失败时，整份固定授权失效，须重新配对。待核对批次复查时会整批取消。编辑器在发现身份失效或打开连接窗口检查失败时提示重配，清空凭据并禁用复制和发送任务，无需等待客户端查询。新命令可能返回 `inactive`，旧读接口可能返回 `editor_could_not_read`。未提交到工程模型的编辑框草稿不进入快照。
- 仅授予 `bind_sticker` 才返回可用贴纸的临时 `id` 和 `name`，否则 `assets` 为空。仅授予 `set_color` 才返回筛选后的 `palette:[{name,value}]`。不下发素材路径、图片或整套样式配置。读取时无法确认素材库有效，返回空 `assets`，不阻塞其他建议。
- 页面同一时间只保留一个任务。固定范围下，发送时混入范围外目标会返回 `outside_scope`。发送时捕获所选授权字幕，等待领取最多 120 秒。领取后返回发送时捕获的字幕，提交时再核查现状。未提交前重复领取可返回同一任务和快照，按 `taskId` 去重。等待核对时 `nextTask` 返回 `idle`，用 `result` 跟踪原批次。
- 混选时必须完整交付。每个任务最多包含一条双语轨。若含副轨，首次 `editor.nextTask` 必须带正确的顶层 `secondaryTrackId`。漏传或传错返回 `secondary_mismatch`，在领取期限内可改用正确参数和新请求 ID 重试。投影不全返回 `selection_unavailable`，不能用部分结果结束任务。主动读取仍按副轨参数过滤。
- 有任务时不能用自主快照替代任务快照。只在任务已领取且 `taskId`、`snapshotId` 都匹配时，允许 `operations:[]` 表示检查后无需修改。返回 `skipped`、`batchId` 和 `results:[]`，结束任务，不创建编辑记录或撤销步骤。未领取、已取消或已在核对中的任务不能用空数组结束。

### 操作输入

自主建议每批 1–100 项。下文字符串长度按 UTF-16 码元计算，例如一个 `😀` 占两个码元。每项只接受 `id`、`action`、`target` 和下表对应的一个字段。操作 ID 在批内唯一，1–64 位。请求、快照、任务和批次 ID 为 1–128 位，均用 ASCII 字母、数字、下划线或短横线。新命令的轨道、字幕、字词、素材 ID 均用非空白字符串，最多 160 个 UTF-16 码元。各动作需同名授权，客户端只发送有权限且属于快照的目标。

配对时的选区引用和兼容命令 `editor.probe`、`editor.snapshot` 按工程 ID 最多 160 个 Unicode 码点校验。例如，配对前已选中 ID 由 81 个 `😀` 组成的字幕，整轨和固定选区都能配对，旧接口仍可计数或读取。该 ID 占 162 个 UTF-16 码元，`editor.context` 读取该句或编辑器发送包含该句的任务时会得到 `context_limit`。混选不会只发送其余字幕，修改任务要求也无法解决 ID 超限。

固定选区的 `editor.context` 以授权时的集合为准。`editor.nextTask` 在两种授权模式下都只以这次任务的目标为准。若叠加轨 ID 超限且该轨不含本次目标，上下文省略该轨。整轨模式主动读取包含超限轨道时，或固定选区、任务本身包含超限目标时，仍返回 `context_limit`，不交付部分结果。

| action | 输入限制 | 复查要点 |
| --- | --- | --- |
| `replace_text` | `text` 1–4000，完整非空白新句 | 已有局部清理范围会冲突。字词无法同步会警告。 |
| `set_color` | `color` 为色板内唯一的 `#RRGGBB` | 说话人模式、颜色联动、多句共用分组或色板变化会阻止应用。 |
| `add_review` | `reason` 1–300，超限拒绝 | 以该句文本和起止位置建立待复核标记。 |
| `add_marker` | `name` 1–120 | 取字幕起点，不接收自定义位置。 |
| `add_gap` | `text` 1–4000 或 `wordIds` 1–1000 个互异、递增且相邻的 ID | 只接受启用主轨单句的唯一完整文字匹配或连续完整词项。 |
| `bind_sticker` | `assetId` 必须在该快照的 `assets` 中，且提交和应用时仍可用 | 共享分组、素材库变更或失效时不能自动传播或回退到路径。 |

颜色和贴纸依赖 v2 分组。即便混批或筛选隐藏了效果，仍须展示所有已选效果后再确认。预览失败的项不可选。副轨或关闭颜色预览时仅更改标注，ASS 播放取决于样式。

贴纸预览和应用前均需确认素材仍属于同一服务上的同一素材库。另一窗口换库后，即使新库有同名文件，也不得沿用已预览的贴纸。校验失败时排除失效项，其他建议可重新确认。重新加载所需的库，再取新快照或重新发送任务。服务与编辑器内部使用的素材库版本标识不属于外部 Agent 协议。客户端用本次 `assets[].id` 填写 `assetId`，不要另传库标识。

Gap 要求字词精确拼接为原文，使用既有首末词项时间，拒绝 AI 时间、部分单词、歧义、与其他主字幕或已有空隙来源及人工覆盖相交的区间。`text` 和 `wordIds` 都要通过 `Intl.Segmenter` 的字素和词界检查。不能切开组合字符、`café` 或 `привет` 等单词。中日韩文字允许按完整字素对应的词项选取。无法检查边界时返回 `gap_unicode_boundary_unavailable` 警告，不执行移除。通过后写入 `ai_cleanup` 的 `cleanup_scope` 和移除标记。沿用[工程文件规范](../json-schema/)的保留内容投影，不修改源文字或词项。

## 批次状态与幂等

「启用内置 AI 功能」只控制内置入口。外部连接由本机服务和窗口授权控制，停止访问需撤销授权。内置与外部核对偏好相互独立，按浏览器同源同步，默认开启。内置加粗及 Emoji 在发起任务和尝试应用时检查。外部建议以自主读取上下文或编辑器发出任务时的偏好为起点，提交时再检查。任一时点开启就保留核对。颜色、贴纸或 Gap 仍强制整批核对，选中可移除的 Gap 还需确认时段。

`editor.propose` 和 `editor.result` 的正常回执含 `status`、`batchId`、`results`。按每个 `id` 对照原请求，检查 `status` 和可选 `reason`。例如，下面这批只有第一项生效。

```json
{"status":"applied","batchId":"batchA","results":[{"id":"edit1","status":"applied"},{"id":"edit2","status":"skipped","reason":"target_changed"}]}
```

| 状态 | 客户端处理 |
| --- | --- |
| `pending` | 等待用户核对。单项也可为 `pending` 并附带 `not_authorized` 等原因，不能据此报告最终跳过。保存批次号，串行查询。 |
| `busy` | 未受理。不保留批次号，不消耗快照。先处理已有核对，结束面板或行内编辑，将焦点移出起点、时长以及标记名称、备注等输入框。波形上的字词、字幕、标记或空隙拖动，以及 ASS 拖动或缩放也需先结束。仅在原快照仍适用时用新 `requestId` 重试。示例监听器此时退出，不自动重投。 |
| `applied` | 终态，至少一项应用。可能部分跳过，不能把整批报告为全部成功。 |
| `skipped` | 终态，无项生效。逐项看原因，空任务应答没有明细。 |
| `cancelled` | 终态，用户取消或会话失效。重新领取新任务或取新快照。 |
| `rejected` | 终态，校验、会话上限或批次执行失败等。可能没有明细，检查编辑器再决定是否重提。 |

出现 `busy` 后，保留的快照不会自动更新。手动提交、撤销或取消时间拖动可能替换字幕对象，即使文字没变，旧快照也可能不再匹配。已进入 `pending` 的批次可从主工具栏「查看 AI 建议」重新进入核对，不重复提交。

- 单项 `skipped` / `not_authorized` 可能是缺少操作权限、目标或素材不在快照中，也可能是快照中的字幕身份已变化。先核对窗口记录、逐项回执和授权范围，避免重复应用同批已成功的操作。仍有授权时，主动模式用新 `requestId` 重新请求 `editor.context`，任务模式重新发送并领取任务。只重提仍需处理的项，无需扩大权限。
- `inactive` 表示会话已不可用，例如固定授权身份失效。先重新配对，再读取或发任务。

未勾选为 `not_selected`。其他常见跳过原因有 `draft_active`、`target_changed`、`duplicate_operation` 和 `text_gap_dependency`。同目标同动作从第二项起冲突，同句改字和 Gap 同选时跳过 Gap。同句复核和改字均选中时先按原文加复核，再改字，与输入顺序无关。回执仍按输入顺序返回。普通、复核及 Gap 标记按起点稳定排序。确认前和实际应用时都复查。应用项共用一次 undo/redo。窗口记录随撤销、重做更新为 `undone` 或 `redone`，`editor.result` 始终保留原执行回执，不能作为当前内容或已保存的证明。

- 新命令按窗口内的 `requestId` 关联命令、副轨和规范化的 payload。复用 ID 改内容会被拒绝。相同请求重放 `context`、`propose`、`notify` 返回首次结果，包括最初的 `pending` 或 `busy`。`result` 和 `nextTask` 同 ID 重查仍读取当前状态。两个兼容命令不参与此缓存。
- 快照只供一次被受理的提交。等待核对时，用新 `requestId` 对同一快照再次提交原建议会得到 `snapshot_used`。进入终态并释放快照后，新请求得到 `snapshot_unavailable`。以原 `requestId` 原样重放则取回首次执行回执，最新状态请查 `editor.result`。任务重提必须重新发送并领取。丢失响应时，已知批次号就查 `result`。重放只适用于仍在同一配对且保留完整原请求的情形。示例监听器不会自动重投写入。失去配对或无法确认是否执行时先检查窗口记录和工程，切勿换 ID 盲重发。

## 容量和故障处理

| 边界 | 当前限制 |
| --- | --- |
| HTTP | 客户端请求和页面暂存回复各最多 4 MiB，其他页面控制请求最多 4096 字节。单个上下文 UTF-8 JSON 最多 3 MiB。 |
| 会话 | 每窗口最多 4096 个不同新命令请求 ID，最多 256 个在存快照、256 个保留批次。快照合计最多 10000 句，生成前按候选数预检。 |
| 页面缓存 | 快照结果与内部捕获合计最多 8 × 1024²，任务捕获最多 4 × 1024²，任务输入最多 10000 个目标。请求指纹合计最多 4 × 1024²，缓存回复最多 16 × 1024²，接近上限时预留 128 × 1024。均按 JS 字符串长度统计。 |
| 字段 | 任务要求最多 2000，纯提示最多 500，单句及单个词项文本各最多 4000。色板最多 64 项，色名最多 64，素材名最多 120。复核原因最多 300 个 UTF-16 码元。 |
| 记录 | 当前工程会话最多展示 200 条批次记录，最多记住 4096 个已接收的批次 ID 防重放，加载工程清空。 |

- HTTP 400 `invalid_request` 先查字段、长度和请求 ID 复用。403 `forbidden` 检查端口、凭证、命令、双语轨与通知权限。409 `window_busy` 等当前请求返回，避免并发轮询。503 `window_limit` 先关闭其他配对，`request_limit` 需重建配对。504 `editor_unavailable` 或网络中断时写入结果可能不明，遵循上述重查规则。
- `context_limit` 可在发送任务时因选区引用超限而返回，此时任务未入队。若在生成上下文时发现超限，例如单句或词项超过 4000 个 UTF-16 码元，等待中的任务不会被领取。请缩小范围或避开超长项，已入队的任务先取消再发送。
- 业务层 `selection_empty`、`secondary_mismatch`、`task_mismatch` 先核对授权、选区和领取时的 ID。`snapshot_used`、`snapshot_unavailable` 不可直接换请求 ID 重试。`unknown_batch` 先查窗口和是否曾返回 `busy`。遇到 `snapshot_limit`、`selection_limit`、`request_limit`、`batch_limit` 或 `reply_limit` 时缩小选区、减少重复读取，必要时重新配对。遇到 `batch_failed` 或 `operation_failed` 时先核对页面状态。

实现入口为 `server-editor/serve.py`、`maw/editor_agent_bridge.py`、`web/editor/io/editor-agent-bridge.js` 和 `web/editor/ai/` 下的 `editor-agent-session-core.js`、`editor-ai-batch.js`、`editor-ai-operations.js`、`editor-ai-gap.js`。
