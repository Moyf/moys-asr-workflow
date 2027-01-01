# MAW 开发概览

本页说明当前代码与数据边界；贡献流程见 [CONTRIBUTING](../../CONTRIBUTING.md)，仓库约束与发布规则以 [AGENTS](../../AGENTS.md) 为准。用户文档入口见 [文档索引](../INDEX.md)。

## 代码入口

| 位置 | 职责 |
| --- | --- |
| `maw_gui.py`、`maw/cli.py` | Launcher 启动、公开转写 CLI 与 Server 管理。 |
| `maw/asr/{qwen,soniox,doubao,bcut,tencent,openai,local}.py` | 七个高级 ASR 模块入口；Qwen 入口也处理 Fun-ASR。 |
| `maw/asr/common.py`、`maw/asr/segmentation.py` | 服务商共享的媒体、SRT、断句与时间码修复，不依赖云端入口。 |
| `maw/local_asr.py` | 实验本地模型与统一字幕输出。 |
| `maw/gui_web.py`、`maw/gui_workflow.py`、`web/launcher/` | 图形桥接、任务快照、单文件及批量任务。 |
| `maw/runtimes/`、`maw/local_models.py` | 独立运行环境与模型准备；MOSS 依赖单独声明。 |
| `edit.py`、`web/` | 唯一编辑器前端源码及便携 HTML 渲染。 |
| `maw/waveform.py`、`maw/quapeaks.py`、`maw/mopeaks.py`、`maw/media_cache.py` | 波形提取、容器与缓存编排。 |
| `server-editor/serve.py` | 仅 loopback 的媒体 Range、受限保存、最近工程与本机设置。 |
| `desktop/` | Electron MOSE 桌面壳；Tauri 实验已移除，决策见 [desktop README](../../desktop/README.md)。 |
| `website/` | Astro 官网与源文档的静态副本。 |

当前日常编辑以 Server 为主。底层生成器与公开 CLI 的参数、默认输出不同，不应据某个生成器的帮助推断所有入口；区别见 [CLI](../user/CLI.md)。

## 数据与持久化

| 数据 | 真源 / 位置 | 边界 |
| --- | --- | --- |
| 字幕 `segments` 与可选轨道 | `.mosp` / 兼容 `.json` | UTF-8 JSON，字幕及 items 时间为整数毫秒。 |
| 波形、频谱 | `.quapeaks` / `.mopeaks` 等缓存 | 可重建，当前工程落盘剥离内联缓存；仍兼容旧内嵌工程。 |
| `workspace` | 可选工程字段 | 随工程携带的布局。 |
| 最近工程与命名工作区 | 用户级 `server-editor-settings.json` | Server 本机状态，活动工作区可覆盖页面布局。 |
| 编辑器偏好 | 浏览器存储 | origin/端口隔离，file:// 不承诺共享。 |
| ASS 样式库 | 用户级 `ass-styles.json`，便携版浏览器副本 | Launcher 与 localhost Editor 共用，不写入工程。 |
| Key 与路径配置 | 本机 `.env` / 环境变量 | 不进入工程、日志或测试夹具。 |

目录与配置优先级由 `maw/app_paths.py` 统一决定，用户侧说明集中在 [PROVIDERS](../user/PROVIDERS.md)。工程序列化边界由 `maw/project_io.py` 定义；波形运行态仍可内嵌，不能将“落盘剥离”误读为整个运行态没有 waveform。

覆盖工程先保留 `.mosp.bak` / `.json.bak`；多版本备份使用 `.mosp-bak`。两者与 `.workspace.json`、交换 JSON 的用途不同，恢复操作见 [编辑器指南](../user/EDITOR_GUIDE.md)。

正式字段与迁移契约集中在 [JSON_SCHEMA](JSON_SCHEMA.md)，不在本页维护另一份 JSON 示例。修改字段必须同步契约、测试和 changelog。

## 工作区维护

工作区 schema 为 `moy.asr.editor.workspace.v1`，控制 player、panel、cues、wave 四个模块。`web/editor/media/waveform/layout.js` 的 `normalizeLayoutData()` 负责容错和迁移；新增模块或修改树规则需同步拖放逻辑、schema 与相关测试。

Server 的内置预设覆盖、命名工作区和活动名称保存在本机设置。启动时先复制工程，再应用活动工作区；不直接写回原文件。便携页面通过 `.workspace.json` 迁移布局，不使用 Server 工作区库。

## 编辑器源码地图

`web/editor-scripts.txt` 是 esbuild 的源码执行顺序，也是 Server、便携 HTML 与 Electron 桌面壳共用的编辑器装配清单；条目数与 `web/editor-modules.json` 标注的 ESM 模块数随迁移变化，以 `pnpm run build:editor` 输出的 `Editor: N ESM factories / M sources` 为准（差值即仍保留 classic 共享作用域的条目），目录不决定顺序。构建器拒绝路径穿越、重复输入及符号链接越界。便携 HTML 与 localhost 都内联同一份 esbuild 产物 `web/editor/boot/editor-bundle.js`；产物不进 Git，发布包内自带，用户运行编辑器不需要 Node，从源码运行则由 Server 在每次渲染前自动构建（需要 Node 22.23.4+（22.x）、24.22.1+（24.x）或 26.12.1+ 与 `pnpm install`）。

编辑器 JS、清单或构建配置变化后执行 `pnpm run build:editor`（产物不入库；Server 渲染前也会自动重建）；`pnpm run check:editor` 只读检查新鲜度，不会自动修复。Server 调试时另开 `pnpm run watch:editor`，CSS 和模板仍按请求读取。构建和 Node 测试要求 Node 22.23.4+（22.x）、24.22.1+（24.x）或 26.12.1+；源码目录显式声明 `type: module`，不依赖语法自动检测。类型检查包括迁移的全部工厂与既有六文件范围。实施、实验及上游合并经验见 [ESM 迁移台账](../logs/unversioned/undated/ESM_MIGRATION.md)。

字幕域同域函数通过静态 import 接通；现阶段具名函数仍在调用时转发既有浏览器单例门面，不代表这些模块已能独立实例化。初始化只在清单原位执行一次，import 求值不注册。可变状态、常量与 DOM 句柄继续由既有门面按值访问，不应包装成可调用的函数导出。

| 位置 | 职责 |
| --- | --- |
| `web/shared/` | utils 兼容门面、i18n、编辑器与对齐页共用的空隙处理核心 |
| `web/shared/utils/` | 字幕 / 时间 / 设置 / 多轨 / ASS / 导出 / 文本 / 控制台反馈镜像等领域工厂；显式注入依赖 |
| `web/shared/host/` | 可替换的设置存储、文件选择 / 写入 / 下载与 Server 传输服务 |
| `web/editor/boot/` | 工程注入、运行时、加载守卫入口、启动、新手引导与全局类型声明 |
| `web/editor/state/` | 状态所有者、字幕修改事务、视图更新适配、设置与各编辑域历史 |
| `web/editor/cues/` | 字幕编辑、选择、搜索、拆分合并、绑定、文本工具与快捷键 |
| `web/editor/styles/` | 字体、ASS 样式库与预览、颜色、外观、说话人 |
| `web/editor/media/` | 波形兼容装配、播放、媒体加载、步进、几何与表情包预览 |
| `web/editor/media/waveform/` | 波形布局 / 解码 / 时间算法 / 绘制 / 指针 / 拖动 / 播放方法 |
| `web/editor/io/` | 工程导入保存、导出、服务连接、文件拖放与媒体设置输入 |
| `web/editor/ui/` | DOM、浮窗、帮助、菜单、工作区布局、提示与设置面板 |
| `web/launcher/`、`web/sfx/` | 独立 Launcher 与原位静态音效 |

领域模块主要发布已有命名空间；`editor-wiring-*.js` 保留原接线与剩余声明的全局作用域，不能视为可独立加载的 ES module。非连续的同领域接线仍为独立文件，保持监听器顺序。新业务代码进入所属领域模块，不扩大 `boot/editor.js`。

`shared/editor-utils.js` 与 `media/waveform.js` 只初始化领域工厂并重建原有 `AsrEditorUtils` / `AsrWaveform` 出口。跨领域依赖由装配门面显式传入，工厂内部不去查其他领域的命名空间。工厂的可变状态只属于该次实例，应用只装配一次；拆分符号与调色板的后续更新通过同一实例的函数共享。

波形类的构造器留在门面，方法按职责放在 `waveform/`。通过 `Object.getOwnPropertyDescriptors` / `Object.defineProperty` 复制方法与 getter，保持原来非枚举、可写和可配置属性；不能使用 `Object.assign` 复制类方法。新方法加入相应工厂并同步装配顺序；有 `super`、私有字段或继承需求时应重新评估这个组合边界。

`boot/editor-host.js` 在业务模块加载前装配 `MaweHost`。宿主工厂接收环境对象或独立的 storage / files / server / runtime 服务；当前用浏览器实现，未来 Electron 入口可传入替代服务。写入服务接收 Blob 构造回调，在取得 writable 后才构造正文，保留原有新建 / 另存为取值时机。文件取消、写入失败、保存指纹与脏状态判断仍由业务模块处理；响应校验也由调用者处理，传输层只负责 URL 解析和 fetch。Canvas 与播放帧仍走原 DOM / rAF 路径，不经通用状态广播。

`MaweState` 持有模板注入的原工程对象；偏好、播放器、面板、行内编辑和选择状态均不写入工程。选择集对外提供实时只读视图，增删 / 重排 / 锚点写入只经过 owner。旧 `MaweCoreState` / `MaweSelection` / `MaweCuePanelState` 的状态访问器转发同一个 owner，待现有消费者迁移后再退役。新手引导仍使用现有窄桥接。

字幕写入使用 `MaweCommands.run(label, mutate, options)`；长交互使用 `begin()` 后在确认时 `commit()`，取消时 `cancel()`。暂存不会清空 redo；成功且实际有变化才发布一次历史。同步事务中先完成数据写入，再提交和刷新视图；提交后只处理选中结果、提示与焦点。异常在提交前回滚，提交之后的视图错误不视为数据事务失败。文本输入框保留浏览器原生撤销；面板连续输入 / 波形预览只暂存一个事务，保存可确认输入而不移动光标。

`MaweViewUpdates.invalidate()` 明确列表、波形（`none` / `overlay` / `full`）、滚动锚点、预览与保存范围；命令提交统一调度保存。行内标签和播放帧等高频局部更新仍直接操作原组件，避免每次输入或播放帧重建整个列表。布局、空隙和预览几何保留各自历史快照，未强行并入字幕快照。成功保存记录实际写入的字幕指纹；字幕撤销 / 重做只重新判断本编辑域与最后写入内容的差异，不回滚其它域的脏标记，也不把波形缓存作为字幕真源。

重构阶段的审计方式与已验证范围见 [日志索引](../logs/INDEX.md)中的职责拆分、状态与命令重构账本。不要把早期机械拆分的 AST 一致性结论用于后续行为变更。所有重构工具应通过装配清单枚举源码。

## 开发检查

Agent 调试与测试使用[有界输出与分层调试](DEBUG_WORKFLOW.md)中的 `scripts/run_check.py`：完整日志落盘，只回显有限摘要并保留退出码。该文档也说明 worktree 环境复用、生成物搜索边界、超时清理限制与按变化选择验证范围。

开发者手动维护环境：`uv sync --group dev --group test`；`dev` 组提供 Pillow，`test` 组为真实媒体夹具补充 NumPy / soundfile，不需要为此安装 OCR 或本地模型组。前端验证工具使用根目录 `pnpm install --frozen-lockfile`。Agent 执行已安装环境中的命令时一律加 `--no-sync`。

以下命令按需选用。Python 测试示例只运行指定模块，省略目标会运行完整测试集。完整巡检按需或发布时运行。

```sh
uv run --no-sync ruff check
pnpm run check:editor
node --test tests/test_editor_script_syntax.mjs tests/test_editor_script_order.mjs
node --test tests/test_editor_utils.mjs tests/test_waveform_js.mjs
node --test tests/test_editor_state.mjs tests/test_editor_commands.mjs
pnpm run typecheck
uv run --no-sync python scripts/run_tests.py tests/test_docs_check.py
git diff --check
```

编辑器可用 `uv run --no-sync python server-editor/serve.py --blank` 启动；在实际入口验证受影响的操作，例如拖动、播放、Seek 或保存。交互、布局和无法完成浏览器验证时的交付要求，见根 [AGENTS 的浏览器验证](../../AGENTS.md#浏览器验证)与 [UI 间距约定](../../AGENTS.md#ui-间距约定)。文本统一 UTF-8 / LF。

### PR 提交前检查

提 PR 前确认实际目标分支，获取最新状态并检查冲突，必要时解决；在 PR 中报告检查和处理结果，不擅自更改目标分支。本地阶段性提交无需先同步。对外步骤见[贡献指南](../../CONTRIBUTING.md#提交-pr-前)。

准备 PR 时，在推送前集中回看将要共享的提交，留意误加的文件、个人路径和其他敏感信息。后续提交删除了某一行，早先的提交仍会保留它。可在本地重写自己尚未共享的提交，移除误带内容后只需复核受影响的部分。已推送的内容可能已被他人获取，改写共享历史前先协调。

按需选择检查方式。以已获取的实际目标引用 `upstream/main` 为例，`python scripts/check_personal_paths.py --diff-ref upstream/main` 扫描分支相对共同祖先最终新增的行。要回看中间提交，可用 `git log -p upstream/main..HEAD` 查看相关补丁。路径脚本不带参数时只查暂存区新增行，适合可选的 pre-commit 检查。

### PR / main 的改动检查

日常合并结论是 `Change acceptance`：只聚合计划生成与该计划明确选中的阻塞检查，不依赖完整辅助巡检或 Windows 预览包。它不是“全部测试通过”的声明。维护者还需审查与本次改动直接相关的辅助失败、已知风险和人工验证缺口。

PR 按经过校验的整个 PR 差异选测，不只看最后一笔提交；main push 按可信 before/after 差异选测。两者都允许普通工程文档、计划和日志走轻量检查。README、用户指南、发布说明、离线工具文档等实际输入先识别消费者，再决定是否需要网站、发布或工具契约检查；不能简单放行所有 Markdown，也不能让 main 文档提交因“非 PR”自动启动全量。

代码变化运行已审计的稳定基础与相关领域检查。共享、混合、未知代码和不可信差异扩大到稳定检查集合并报告覆盖边界，不自动升级为全部浏览器/媒体测试。领域映射、准入依据与精确集合以选择器及策略清单为准，不将 `common` 包、全部 Node 或整个浏览器目录直接视为可靠门禁。

唯一例外是 scoped 浏览器准入：仅当 `web/editor/io/editor-project-save.js` 或其旅程 spec（`tests/e2e/editor-save-recovery.spec.mjs`）变更时，`Blocking / editor` 任务额外安装服务端依赖与 Chromium，真实运行自动保存/恢复旅程并以 1/1 分片对（listing+执行）做 fail-closed 校验；其余改动（含不可信差异）不运行浏览器。

所选阻塞项失败、取消、意外跳过、缺报告、错 SHA 或回执不匹配，合并聚合必须失败；有意未选择不能冒充测试通过。选测和报告校验本身也有回归及故障注入。新增用例需要明确准入/观察角色和依据，不能静默落在完整发现以外。

### 完整巡检、预览包与发布

`.github/workflows/test-matrix.yml` 保留现有每周定时和手动完整巡检，不再随每次 PR 更新、main push 或 tag 追加常驻全量矩阵。完整巡检仍在 Windows / Ubuntu 各运行完整 Python、Node、required-media 和全部 Chromium 分片；真实退出码、首次失败、日志及严格报告校验保留。辅助失败保持红灯，不以 `continue-on-error`、扩大 skip 或重试改写为通过，但不传播为所有 PR 的合并阻塞。

Windows Preview 只在打包、启动、运行时等相关变化或手动请求时构建，保留实际打包与烟测能力，不为每个无关 PR 再执行完整 Python/浏览器与打包。确实相关的预览失败必须在该 PR 中明确处置；不以“辅助”自动认定可以合并。

发布工作流不使用日常选测替代完整验收：三平台完整 Python 报告、Windows 阻断与辅助平台警告的既有政策不变。本轮不自动新增或修改 GitHub 分支保护，实际远端规则需单独核对，不能从 job 名称中的 required 推定已配置必需状态。

已证实不稳定的具体用例可退出阻塞集合并继续观察，须保留原因、问题记录、复核与恢复条件；未知失败不自动标记 flaky。对当前 PR 的真实回归仍应修复，已知严重数据/安全风险仍可由维护者冻结相关合并或发布。完整巡检与合并检查分离的取舍及验收见[CI 门禁纠偏方案](../INDEX.md#plan-ci-gate-correction)。

#### Windows Lite 安装版预演（仅 1.x）

这是独立的安装测试，不是发布入口。沿用 `scripts/build-windows.ps1` 生成的干净 `dist/MAW`（尚未加入 FFmpeg），使用 Inno Setup 6.7.4 和系统自带的 x64 .NET Framework C# 编译器构建。例：`uv run --no-sync python scripts/packaging/windows_lite.py --iscc "<ISCC.exe 路径>"`。默认只在 `.artifacts/windows-lite-installer/` 生成未签名的本机测试包，不修改或替代 ZIP。可选 `--sign` 要求外部已配置 Inno 签名工具 `maw`，仓库不保存证书或密钥。

- 仅支持当前用户、Windows x64。安装到 `%LOCALAPPDATA%\Programs\MAW\<版本>\`，在开始菜单打开 MAW Lite。安装前提示 WebView2、FFmpeg/FFprobe 的检测结果；不擅自下载依赖、关闭进程或重启。自定义 FFmpeg 路径仍由启动器判断。
- 设置、密钥、模型沿用原用户目录及既有路径覆盖，不扫描或导入便携目录。便携版旁的 `.env` 需自行设置 `MAW_ENV_FILE`；如使用相对路径，请先改为绝对路径，避免切换工作目录后指向其他文件。
- 开始菜单只创建一次，固定指向根目录内的 `MAW-Lite.exe`。安装器验证新文件、快捷方式、启动入口和卸载记录后，才切换当前用户卸载项中的 `DisplayVersion`。复制后验证失败时继续使用旧版；重跑同一安装包可修复未激活的目录。
- 新旧程序分目录保存，占用空间随版本增加。需要临时回退时，关闭当前版本后直接启动上一版目录中的 `MAW.exe`；这不会回滚数据或改变开始菜单。卸载移除安装清单中的各版文件，不清空用户数据。

手动运行 **Windows release preview** 并勾选 `test_lite_installer` 才会在新的 GitHub 托管 Windows runner 上执行安装演练。使用校验过的历史 1.13.0 Lite 和本次预览 ZIP 分别制作安装包，检查占用保护、损坏包拒绝、复制后故障与重试、快捷方式实际解析、升级、旧版回退和卸载。不要在个人电脑运行该演练。正式发布工作流保持不变。未签名演练不能代替可信发布者锁定和真实签名升级验收。启用退出更新前，另需用两个签名版本验证独立 WebView2 编辑器的待保存与关闭取消能阻止交接，确认进程全部退出后才安装，并复核取消、回退与开始菜单指向。

### 浏览器回归

`tests/e2e/helpers.mjs` 默认以 `uv run --frozen python` 启动服务并清理继承的 PYTHONPATH；明确设置 `MAW_E2E_PYTHON` 时用指定解释器。Agent 已有环境时可设置该变量避免测试 helper 再同步依赖。

独立的 cue-scroll 源码夹具复用已准备环境，默认入口使用 `uv run --no-sync python`；Windows supervisor 与应用环境分开传递，测试进程仍归属于同一 Job，保留退出、超时及旁观进程保护契约。

Windows 使用 `scripts/run-e2e.ps1`，脚本检查 quapeaks，并在需要时按 lockfile 准备临时隔离环境。浏览器受限时可设置 `MAW_E2E_CHROMIUM_PATH` 指向已安装的 Chromium 系浏览器。

```powershell
.\scripts\run-e2e.ps1 tests/e2e/ass-export.spec.mjs --reporter=line
```

语法/单元、Server 契约、浏览器、打包与 CI 是不同验证层，报告时分别说明。

### PR 自审

提 PR 前按改动范围审查和验证；本地阶段性提交不受自审门槛限制。复杂或高风险改动必须由未参与实现的审查者复核，普通小改动可按风险自审。已验证的内容未受后续改动影响时，直接复用结果。

1. 核对目标分支与完整改动：已提交部分可用 `git diff <目标分支>...HEAD`；若工作区还有待纳入 PR 的修改，另查 `git diff HEAD`（包含暂存和未暂存的已跟踪文件）以及 `git status --short` 中的未跟踪文件。不要用仅含 HEAD 的 diff 冒充全部改动。
2. 从实际使用场景判断哪些行为可能改变，现有证据能否说明结果。修复缺陷后复验受影响的行为，必要时与旧行为对照。
3. 在 PR 正文或紧接着的评论中说明自审结论、冲突检查和验证证据。给出相关用例、实测结果或 CI 链接即可。区分已失败和未运行的检查。未跑相关测试时，说明原因、尚未确认的行为和补验方法。只有长期需要追踪的发现才另建日志。

例如，「保存与重开用例通过，重开后文字与时间码一致。当前环境无法启动浏览器，未测手动取消另存。可在编辑器修改一条字幕，另存时取消，确认原文件未被覆盖、修改仍可继续编辑。」

### PR 视觉证据

用户能看到的界面、排版、提示文案或交互反馈发生变化时，把能证明改动的素材直接放在 PR 正文里。

- **已有界面**：标注「改前 / 改后」，用同一入口、夹具和操作状态，尽量保持主题、语言、窗口尺寸与缩放一致；写清对比的版本或提交。**真正新增的界面**：放一张实际结果即可，注明没有旧入口，不伪造改前图。
- **交互或时序是重点**：附一小段演示，完整展示「触发 → 反馈 → 结果」。默认静音；只有声音本身影响验收时才保留必要片段。不用配乐或剪辑掩盖实际耗时。
- 用实际运行的目标入口取证，标明平台、构建或提交，以及源码运行、浏览器还是安装包。没测到的入口或平台写明原因、复验步骤和预期。设计稿或模拟不能代替实测，截图也不能代替操作验证。
- 优先用公开样例或合成数据；上传前逐张、逐帧检查，去掉密钥、账号、私人项目、本机路径及通知。用审阅者能打开的 PR 附件，不把取证素材提交到仓库。非视觉改动不要求配图，也不用装饰图占位。

## 文档与发布

README 只保留入口；主线放 WORKFLOW，高级操作放专题，字段放 [JSON_SCHEMA](JSON_SCHEMA.md)。反馈和开发进度写任务账本。官网文档由 [同步脚本](../../website/docs/CONTENT_SYNC.md) 生成，不手改副本。

日常改编辑器 JS 只重建 esbuild 产物，不重生成 `blank-editor.html`；PR 描述注明「内联副本待发布前统一重生成」，发布前统一处理，规则见根 [AGENTS](../../AGENTS.md)。

发布前检查、归档生成与网站核验见根 [AGENTS 的发布检查](../../AGENTS.md)与[发布管线](../INDEX.md#engineering-releases)。发布不等于只建 tag；远端、push、tag 和 Release 均需维护者明确要求。
