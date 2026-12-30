---
layout: "../../layouts/DocLayout.astro"
title: "开发概览"
description: "维护者使用的代码边界、数据持久化和发布前检查清单。"
source: "docs/engineering/DEVELOPMENT.md"
---

<!-- Generated from docs/engineering/DEVELOPMENT.md. Run pnpm run sync:docs to refresh. -->

本页说明当前代码与数据边界；贡献流程见 [CONTRIBUTING](https://github.com/Moyf/moys-asr-workflow/blob/main/CONTRIBUTING.md)，仓库约束与发布规则以 [AGENTS](https://github.com/Moyf/moys-asr-workflow/blob/main/AGENTS.md) 为准。用户文档入口见 [文档索引](../documentation-index/)。

## 代码入口

按本次操作查对应行。涉及具体字段、页面装配或 CI 时，再读本页相应章节或链接的契约。

| 位置 | 职责 |
| --- | --- |
| `maw_gui.py`、`maw/cli.py` | Launcher 启动、公开转写 CLI 与 Server 管理。 |
| `maw/asr/{qwen,soniox,doubao,bcut,tencent,openai,local}.py` | 七个高级 ASR 模块入口；Qwen 入口也处理 Fun-ASR。 |
| `maw/asr/common.py`、`maw/asr/segmentation.py` | 服务商共享的媒体、SRT、断句与时间码修复，不依赖云端入口。 |
| `maw/local_asr.py` | 实验本地模型与统一字幕输出。 |
| `maw/gui_web.py`、`maw/gui_workflow.py`、`web/launcher/` | 图形桥接、任务快照、单文件及批量任务。 |
| `maw/runtimes/`、`maw/local_models.py` | 独立运行环境与模型准备；MOSS 依赖单独声明。 |
| `edit.py`、`web/` | 本地编辑器页面渲染、共享前端源码与 1.x 的历史便携入口。 |
| `maw/waveform.py`、`maw/quapeaks.py`、`maw/mopeaks.py`、`maw/media_cache.py` | 波形提取、容器与缓存编排。 |
| 编辑器打开旧工程、保存与另存 | 先读 [v2 保存约束](../json-schema/#当前目标v2-统一字幕轨道)。`web/editor/io/editor-project-save.js` 处理另存，成功写入前保持待迁移状态。`editor-project-load.js` 标记浏览器导入的旧工程，`editor-server-save.js` 管保存状态。`server-editor/serve.py` 标记从 Server 打开的旧工程，并保护 Server 写入目标。前端先选 `tests/test_v2_migration_save.mjs`，Server 先选 `tests/test_v2_migration_save.py`，交互加 `tests/e2e/v2-migration-save.spec.mjs`。 |
| 烧录字幕与视频导出 | 编辑器 `web/editor/io/editor-wiring-burn-video.js` 走 `server-editor/serve.py` 的烧录作业，先分清原视频和移除空隙后的时间轴，查 `tests/test_burn_video_export.py`。Launcher 工具箱由 `web/launcher/postprocess.js` 经 `maw/gui_web.py` 调用 `maw/postprocess_ffmpeg.py`，查 `tests/test_gui_web.py` 或 `tests/test_postprocess.py`。公开 CLI 的 `--burn` 从 `maw/cli.py` 调用同一烧录实现，参数与调用见 `tests/test_cli.py`。Editor 与 Launcher 共用部分编码和字幕转换逻辑。 |
| `server-editor/serve.py` | 仅 loopback 的媒体 Range、受限保存、最近工程与本机设置。 |
| `desktop/` | Electron MOSE 桌面壳；Tauri 实验已移除，决策见 [desktop README](https://github.com/Moyf/moys-asr-workflow/blob/main/desktop/README.md)。 |
| `website/` | Astro 官网与源文档的静态副本。 |

当前日常编辑以 Server 为主。底层生成器与公开 CLI 的参数、默认输出不同，不应据某个生成器的帮助推断所有入口；区别见 [CLI](../cli/)。

## 独立编辑入口的版本边界

`maw/editor_entry_policy.py` 以 `pyproject.toml` 的应用主版本为准，打包环境缺少元数据时使用随发行同步的 `maw/diagnostics.py` 版本。1.x 保留过渡生成能力；从 2.0 的首个预发布版本开始，`.edit.html` / `blank-editor.html` 和在线编辑器停止生成、打包与维护。不能仅升级 UI 的版本文字；发布前运行版本同步检查。无法识别的版本按不支持独立入口处理。

- `edit.py` 命令和 `build_blank_html()`、`render_editor_html()` 拒绝生成；公开 CLI 的显式 `--html` 在调用 ASR 前退出。生成器隐式生成及旧 Launcher 配置跳过 HTML，保留正常 SRT / 工程输出；`--no-html` 和 `--json` 继续接受。
- `MAW.spec` 在 2.0+ 不收录仓库的 `blank-editor.html`；Windows、macOS、AppImage 共用这一清单。收集前校验元数据与全部 bundled 版本标记，防止源码已切换、安装包却按旧 fallback 启用入口；不一致时先运行 `python scripts/sync_launcher_version.py --write`，再重建 bundle 和打包。仓库旧文件留作历史，不自动删改，不再要求 2.0 发布重生成。
- Pages 在网站构建后执行 `scripts/prepare_editor_pages.py`：1.x 可生成在线页面，2.0+ 不生成 `/editor/`，发现残留目录时失败，避免上传混合版本。此脚本不删除历史文件；重新构建网站后再执行。网站推荐入口集中到本地应用。
- `render_editor_page()`、模板、bundle、文件导入、下载式保存降级、Server 保存、备份恢复和媒体导出供本地应用共用，继续保留。HTML 对比报告、人工核验页也不属于此次退役范围。

切换实现不代表发布验收完成。发布 2.0 前仍需在最终集成版本验证：本地应用打开旧工程及媒体、新建/保存/取消/失败保护、备份恢复、字幕与媒体导出，以及三个平台安装包和 Pages 实际产物。历史 HTML 不承诺兼容新版工程；历史发行附件与用户副本保持原样。

1.x 仅在发布检查或维护者明确要求时运行 `uv run --no-sync python edit.py --blank` 并核对 diff，禁止手改生成物。1.x 前端 PR 注明内联副本待发布前重生成。仅 `file://` 的行为已停止维护，按实际覆盖记录相关测试。

## 数据与持久化

| 数据 | 真源 / 位置 | 边界 |
| --- | --- | --- |
| v2 字幕及轨道 | `.mosp` / 兼容 `.json` 的 `tracks[*].segments` | 旧格式顶层 `segments` 从导入边界转换。字幕及字词时间为源媒体整数毫秒。 |
| 波形、频谱 | `.quapeaks` / `.mopeaks` 等缓存 | 可重建，当前工程落盘剥离内联缓存；仍兼容旧内嵌工程。 |
| `workspace` | 可选工程字段 | 随工程携带的布局。 |
| 最近工程与命名工作区 | 用户级 `server-editor-settings.json` | Server 本机状态，活动工作区可覆盖页面布局。 |
| Launcher 后台任务 | 用户数据目录下的 `launcher-tasks-v1/tasks.sqlite3`，与同目录的活跃任务锁配合 | 记录阶段、状态和恢复所需的最少路径／文件摘要。不是后台提交队列，不保存 API Key、工程文本或请求／错误原文。 |
| 编辑器偏好 | 浏览器存储 | origin/端口隔离，file:// 不承诺共享。 |
| ASS 样式库 | 用户级 `ass-styles.json`，便携版浏览器副本 | Launcher 与 localhost Editor 共用，不写入工程。 |
| Key 与路径配置 | 本机 `.env` / 环境变量 | 不进入工程、日志或测试夹具。 |

目录与配置优先级由 `maw/app_paths.py` 统一决定，用户侧说明集中在 [PROVIDERS](../providers/)。工程序列化边界由 `maw/project_io.py` 定义；波形运行态仍可内嵌，不能将“落盘剥离”误读为整个运行态没有 waveform。

覆盖工程先保留 `.mosp.bak` / `.json.bak`；多版本备份使用 `.mosp-bak`。两者与 `.workspace.json`、交换 JSON 的用途不同，恢复操作见 [编辑器指南](../editor-guide/)。

正式字段与迁移契约集中在 [JSON_SCHEMA](../json-schema/)，不在本页维护另一份 JSON 示例。修改字段必须同步契约、测试和 changelog。

### Launcher 管理任务与成组交付

- 转写、批量处理、口播准备、运行时安装和模型准备共用本机原子领取。取消绑定到任务 ID；从另一个 Launcher 查看状态不会把正在安装的运行时误标为损坏。编辑器本地 HTTP 服务不暴露任务历史或任意路径写入。
- 关闭重开不会自动启动任务。在转写页「后台任务」明确点击「继续未完成步骤」才会读取旧检查点；已完成的阶段不重跑。后处理方案须保持原样。计费不明确的请求不会续发；核实账单后可明确确认创建一项不同的新任务。
- 领取任务时在工作线程计算完整源媒体的 SHA-256；继续对齐或后处理前同时核对大小、修改时间和内容摘要。源文件被替换时先还原原件再继续。缺少摘要的旧任务只能继续交付已核验的成品或批量报告，不会重新识别。
- 选定的输出名和目录仍是交付命名依据。Launcher 管理的字幕和关联文件以一个新目录交付，目录中的 `completion.json` 使用 `schemaVersion: 1`，记录 `taskId`、`state: committed`、`partial` 和每件产物的角色、相对文件名、字节数及 SHA-256。跨重启先检查已提交的清单和摘要，不覆盖原文件、旧成品或另一进程刚创建的目录。
- 按步骤顺序登记对比页，第一份沿用 `comparisonPath`，其余使用 `comparisonPath2` 至 `comparisonPath8`。恢复时核对每一份的归属与摘要。处理完成后，交付重试只读取已登记的文件，交付状态以任务记录和 `completion.json` 为准。
- 关闭保留选项后，完整交付才清理任务目录内已登记且身份和版本均未改变的后处理中间文件。跳过步骤、失败、取消或发现文件已被替换时保留对应资料。此规则不清理交付目录、识别原始检查点或其他用户文件。
- 该发布合同只覆盖 Launcher 管理流程；CLI 显式输出参数、手动工具箱的一次性导出和编辑器已有媒体流不变。末尾的批量报告另有本机提交记录；中断后可核对已有报告或重新交付报告，不重跑批量条目。
- 未完成的中间文件留在本机任务目录供恢复，不当作可交付结果。一次交付最多留下两份以 .maw-incomplete- 开头的暂存；为避免把被更换的目录误删，不自动清理。重复失败时先在目标目录移开对应的暂存目录，再尝试继续。文件系统不支持原子无覆盖提交时明确报错，不回退为逐件覆盖。

## 工作区维护

工作区 schema 为 `moy.asr.editor.workspace.v1`，控制 player、panel、cues、wave 四个模块。`web/editor/media/waveform/layout.js` 的 `normalizeLayoutData()` 负责容错和迁移；新增模块或修改树规则需同步拖放逻辑、schema 与相关测试。

Server 的内置预设覆盖、命名工作区和活动名称保存在本机设置。启动时先复制工程，再应用活动工作区；不直接写回原文件。便携页面通过 `.workspace.json` 迁移布局，不使用 Server 工作区库。

## 编辑器源码地图

`web/editor/boot/editor-entry.mjs` 是生产入口。它用静态 import 连接源码，按运行时、领域服务、事件接线和最终启动的顺序调用初始化。新增功能沿所属域接入。Editor 入口覆盖由实际 import 图检查。旧清单仅存在于历史 Git 修订，重演使用对应历史检出。Server 和 Electron 注入同一个 `web/editor/boot/editor-bundle.js`。发布包自带 bundle，运行无需 Node。

Editor 或 Launcher 的 JS、清单或构建配置变化后，先运行对应的 `pnpm run build:editor` 或 `pnpm run build:launcher`，再运行同端的 `check:editor` 或 `check:launcher`。产物及 `.meta.json` 由构建器生成并留在 Git 之外。源码启动可重建过期产物，CSS 和模板仍在渲染时读取。Launcher 按 `web/launcher-scripts.txt` 装配，主脚本将同一个运行时实例传给 `batch.js` 与 `postprocess.js` 的模块初始化函数，保留桌面端的本地文件入口。原生后端经 `maw:backend-events` 文档事件传递事件批次。开发命令见[开发入口与 bundle](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/engineering/DEBUG_WORKFLOW.md#开发入口与-bundle)。实施与实验沿革见 [ESM 迁移台账](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/logs/unversioned/undated/ESM_MIGRATION.md)。

Editor 跨模块通信使用静态 import 与工厂注入。共享工具、i18n 和领域服务在各自初始化位置建立实例，通过模块绑定向调用方提供访问。调色板作为页面 JSON 数据装载。生产入口已移除 Editor 服务及状态的浏览器全局别名。需要检查内部状态的浏览器用例通过测试专用 bundle 注入探针，生产入口用例独立检查真实产物及全局对象。

新增界面文案使用稳定的翻译键。润色时保留键名，更新简中、繁中、英文和日文词条，保持各语言的占位符一致。

- Editor 在 `web/shared/locales/editor/` 维护词条。业务代码调用 `MAWE_I18N.t(id, ...values)`，按 `{0}`、`{1}` 传入动态值。字幕、工程名和路径按原样显示。按原文查翻译仅用于兼容旧代码。
- Launcher 在 `web/launcher/i18n/` 维护词条，调用 `t(id)`。两端模板用 `data-i18n` 标记正文，用 `data-i18n-title`、`data-i18n-placeholder`、`data-i18n-aria-label` 标记属性。同步更新模板中的中文回退文案。Editor 元素含多个直接文本节点时，按非空节点顺序用空格分隔键名，跳过的节点写 `-`。
- 动态创建且常驻的控件要在切换语言后刷新，尤其要检查带平台快捷键的提示和无障碍标签。运行 `node --test tests/test_editor_locale_catalogs.mjs tests/test_launcher_locale_catalog.mjs` 检查词表和调用。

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

领域模块可发布模块级门面绑定供具名 import。入口调用 `editor-wiring-*.js` 的 init 时创建事件监听和会话状态。非连续的同领域接线仍为独立文件，保持监听器顺序。新业务代码进入所属领域模块。

`shared/editor-utils.js` 与 `media/waveform.js` 只初始化领域工厂并重建原有 `AsrEditorUtils` / `AsrWaveform` 出口。跨领域依赖由装配门面显式传入，工厂内部不去查其他领域的命名空间。工厂的可变状态只属于该次实例，应用只装配一次；拆分符号与调色板的后续更新通过同一实例的函数共享。

波形类的构造器留在门面，方法按职责放在 `waveform/`。通过 `Object.getOwnPropertyDescriptors` / `Object.defineProperty` 复制方法与 getter，保持原来非枚举、可写和可配置属性；不能使用 `Object.assign` 复制类方法。新方法加入相应工厂并同步装配顺序；有 `super`、私有字段或继承需求时应重新评估这个组合边界。

`boot/editor-host.js` 在业务模块加载前装配 `MaweHost`。宿主工厂接收环境对象或独立的 storage / files / server / runtime 服务；当前用浏览器实现，未来 Electron 入口可传入替代服务。写入服务接收 Blob 构造回调，在取得 writable 后才构造正文，保留原有新建 / 另存为取值时机。文件取消、写入失败、保存指纹与脏状态判断仍由业务模块处理；响应校验也由调用者处理，传输层只负责 URL 解析和 fetch。Canvas 与播放帧仍走原 DOM / rAF 路径，不经通用状态广播。

`MaweState` 持有模板注入的原工程对象；偏好、播放器、面板、行内编辑和选择状态均不写入工程。选择集对外提供实时只读视图，增删 / 重排 / 锚点写入只经过 owner。旧 `MaweCoreState` / `MaweSelection` / `MaweCuePanelState` 的状态访问器转发同一个 owner，待现有消费者迁移后再退役。新手引导仍使用现有窄桥接。

字幕写入使用 `MaweCommands.run(label, mutate, options)`；长交互使用 `begin()` 后在确认时 `commit()`，取消时 `cancel()`。暂存不会清空 redo；成功且实际有变化才发布一次历史。同步事务中先完成数据写入，再提交和刷新视图；提交后只处理选中结果、提示与焦点。异常在提交前回滚，提交之后的视图错误不视为数据事务失败。文本输入框保留浏览器原生撤销；面板连续输入 / 波形预览只暂存一个事务，保存可确认输入而不移动光标。

`MaweViewUpdates.invalidate()` 明确列表、波形（`none` / `overlay` / `full`）、滚动锚点、预览与保存范围；命令提交统一调度保存。行内标签和播放帧等高频局部更新仍直接操作原组件，避免每次输入或播放帧重建整个列表。布局、空隙和预览几何保留各自历史快照，未强行并入字幕快照。成功保存记录实际写入的字幕指纹；字幕撤销 / 重做只重新判断本编辑域与最后写入内容的差异，不回滚其它域的脏标记，也不把波形缓存作为字幕真源。

重构阶段的审计方式与已验证范围见 [日志索引](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/logs/INDEX.md)中的职责拆分、状态与命令重构账本。不要把早期机械拆分的 AST 一致性结论用于后续行为变更。所有重构工具应通过装配清单枚举源码。

## 界面语言

启动器与编辑器支持 `zh`（简体中文）、`zh-TW`（繁體中文）、`ja` 和 `en`。
`system` 是保存的偏好，不是翻译目录：按 WebView 或浏览器报告的首选语言顺序选择支持的语言，
可识别中文的 Hans/Hant 与地区别名，列表无匹配时使用英文。启动器传给编辑器的 `?lang=`
只在该次打开时使用，不写入编辑器持久设置；手动切换后保存的是用户选择，而非当前解析结果。

新增界面文案应进入所属模块的目录，保留占位符、快捷键、路径、扩展名、型号及状态代码。
独立翻译完整提示，不拼接词序依赖语言的片段。只有产品控制的文本可翻译；
不得翻译用户字幕、媒体与工程文件名、轨道名、模型 ID 或上游日志。
翻译界面不迁移现有工程，不重命名 `_maw`、`备份`、`backups` 或改动识别/翻译目标语言。
Windows/macOS 原生对话框的系统按钮由操作系统语言控制，不由 MAW 字典覆盖。

## 开发检查

Agent 调试与测试使用[有界输出与分层调试](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/engineering/DEBUG_WORKFLOW.md)中的入口：默认按模块依赖与功能选择消费者，完整日志落盘并保留退出码。维护目标和验收准则见[2.0dev 测试治理](https://github.com/Moyf/moys-asr-workflow/blob/2.0dev/docs/engineering/TEST_GOVERNANCE.md)。

环境准备以当前分支的 [Node 和 pnpm 配置](https://github.com/Moyf/moys-asr-workflow/blob/main/package.json)与锁文件为准，使用 `pnpm install --frozen-lockfile`。开发者用 `uv sync --group dev` 准备 Python 开发依赖。涉及真实媒体夹具时加 `--group test` 准备 NumPy。Agent 使用已准备环境并给 `uv run` 加 `--no-sync`。以下命令按需选用。Python 测试示例只运行指定模块，省略目标会运行完整测试集。

```sh
uv run --no-sync ruff check
pnpm run check:editor
node --test tests/test_editor_entry.mjs
node --test tests/test_editor_utils.mjs tests/test_waveform_js.mjs
node --test tests/test_editor_state.mjs tests/test_editor_commands.mjs
pnpm run typecheck
uv run --no-sync python scripts/run_tests.py tests/test_docs_check.py
git diff --check
```

交互改动只实测受影响的入口与操作，如拖动、播放、跳转或保存。若影响编辑器，可用 `uv run --no-sync python server-editor/serve.py --blank` 启动验证；只影响 Launcher 时可用 `pnpm run launcher`，不必另测编辑器。新增界面文字保持可读字号，元素垂直间隔至少 8px；截图与像素实测按本分支根 `AGENTS.md` 的 UI 验证规则。无法完成的验证逐项标为未验证，注明原因、人工验收操作和预期结果。文本统一 UTF-8 / LF。

### PR 提交前检查

按[根 AGENTS 的 PR 规则](https://github.com/Moyf/moys-asr-workflow/blob/main/AGENTS.md)确认操作授权、推送去向和 PR 实际目标分支，获取最新目标引用并报告冲突检查结果。本地阶段性提交无需先同步。

准备 PR 时，在推送前集中回看将要共享的提交，留意误加的文件、个人路径和其他敏感信息。后续提交删除了某一行，早先的提交仍会保留它。发现误带内容时，可在本地重写自己尚未共享的提交，移除误带内容后只需复核受影响的部分。已推送的内容可能已被他人获取，改写共享历史前先协调。

按需选择检查方式。以已获取的目标引用 `upstream/2.0dev` 为例，`python scripts/check_personal_paths.py --diff-ref upstream/2.0dev` 扫描分支相对共同祖先最终新增的行。要回看中间提交，可用 `git log -p upstream/2.0dev..HEAD` 查看相关补丁。路径脚本不带参数时只查暂存区新增行，适合可选的 pre-commit 检查。

### 日常变更准入与手动辅助检查（2.0dev）

`scripts/ci_impact.py` 对 PR 使用事件目标 base 到合并结果的整个 diff（要求第一父提交与事件 base 一致），对 `main` / `2.0dev` push 使用事件 before/after。不只看最后一个提交；重命名同时审查旧/新路径。无法确认的 diff、shared 或未知代码只扩大到有限准入集合，不触发全量 Node/Python、浏览器或真实 FFmpeg。

普通工程说明、计划、日志只做文档检查；真实官网源文档以 `website/scripts/sync-maw-docs.mjs` 的 curated map 为准（其中部分工程说明仍是网站消费者），用户指南/网站、发布正文、工具说明/核对清单分别选择对应消费者。夹具、data 目录及非说明程序输入不因 `.md` 扩展名降级；离线 FAQ 是安装包输入。网站同步后验证已跟踪副本未被悄悄覆盖，再做 check/build。

唯一汇总门禁为 **Change acceptance**，仅依赖 selection 与所选 checks。`scripts/ci_acceptance.py` 是明确的文件/测试 ID 准入清单，不等于整个 Node 集合或 Python common：数据契约、序列化、v2 独占写入失败保护；保存/状态/命令 VM 单测；打包路径安全及 schema 写入拒绝等低成本已有契约优先。Node 文件和静态名称清单在 `scripts/ci-node-admission.json`，每组只执行一次 JUnit，不用名称过滤伪装成无执行发现。Python 与 Node 报告、集合、命令结果及日志按摘要绑定到 receipt；运输后 gate 实际重读，Python 重新发现 ID，Node 对照静态名称，拒绝漏报告、篡改、错 SHA、取消、异常 skip、失败及不一致计划。直接保存相关组和 gate 仅安装锁定哈希的 Send2Trash，不同步整个应用环境。清单没有宣称历史稳定率，也不覆盖完整 Host/Origin/HTTP 路由、真实磁盘恢复、浏览器交互或媒体行为。

既有完整 Editor Node/E2E/媒体与 Windows Python/E2E/缓存/打包检查分别保留在 `full-checks-manual.yml` 与 `windows-full-manual.yml`，**仅 workflow_dispatch**，没有新增每周频率或平台矩阵。它们与 `Windows release preview (advisory)` 不传播到 Change acceptance；失败仍红灯并需分诊，不能当作全部测试通过。Windows 预览只为打包/启动/runtime 输入或手动运行申请 Windows runner；坏 diff 只告警并扩大有限 checks，不额外启动 Windows 包。预览保留构建、真实 exe 启动 smoke 与归档上传，不再附带完整 Python/E2E。Ruff 保留独立检查，但只安装 Ruff，不同步应用环境。

由维护者核对 GitHub 分支保护的必需检查是否包含 `Change acceptance`，并按需移除旧 Editor / Windows 必需状态。发布 `release.yml` 完全不使用此调度，保持本分支原有发布与 2.0 独立 HTML 停止生成边界。执行证据和未测范围见[本分支实施记录](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/logs/release1.11.2/261117_2devCI门禁纠偏/实施记录.md)。

### 浏览器回归

`tests/e2e/helpers.mjs` 默认用 `uv run --no-sync python` 启动服务并清理继承的 `PYTHONPATH`。用 `MAW_E2E_PYTHON` 指定已准备的解释器时沿用显式解释器的环境。不同 spec 的夹具可能有自己的启动方式，排障时以对应入口为准。

通用 helpers 与 cue-scroll 的进程边界见 [E2E 服务排障](https://github.com/Moyf/moys-asr-workflow/blob/main/docs/engineering/E2E_SERVER_HANG.md)。

Windows 使用 `scripts/run-e2e.ps1`，脚本检查 quapeaks，并在需要时按 lockfile 准备临时隔离环境。浏览器受限时可设置 `MAW_E2E_CHROMIUM_PATH` 指向已安装的 Chromium 系浏览器。

```powershell
.\scripts\run-e2e.ps1 tests/e2e/ass-export.spec.mjs --reporter=line
```

语法/单元、Server 契约、浏览器、打包与 CI 是不同验证层，报告时分别说明。

<a id="提交前自审"></a>

### PR 自审

提 PR 前按改动范围审查和验证；本地阶段性提交不受自审门槛限制。复杂或高风险改动必须由未参与实现的审查者复核，普通小改动可按风险自审。已验证的内容未受后续改动影响时，直接复用结果。

1. 核对目标分支与完整改动。已提交部分用 `git diff <实际目标引用>...<PR 头>`；工作区待纳入 PR 的已跟踪文件另用 `git diff HEAD -- <本次路径>`，并从 `git status --short --untracked-files=all` 中检查本次未跟踪文件。核对暂存与未暂存可分别用 `git diff --cached` 和 `git diff`。同一文件混有他人改动时先协调或隔离，避免覆盖；快照变化后复核新增差异。
2. 从实际使用场景判断哪些行为可能改变，现有证据能否说明结果。修复缺陷后复验受影响的行为，必要时与旧行为对照。
3. 在 PR 正文或紧接着的评论中说明自审结论、冲突检查和验证证据。给出相关用例、实测结果或 CI 链接即可。区分已失败和未运行的检查。未跑相关测试时，说明原因、尚未确认的行为，以及可复现的操作和预期结果或补验命令。只写与改动有关的缺口。只有长期需要追踪的发现才另建日志。

例如，修复字幕保存问题后可以写「保存与重开用例通过，重开后文字与时间码一致。当前环境无法启动浏览器，未测手动取消另存。可在编辑器修改一条字幕，另存时取消，确认原文件未被覆盖、修改仍可继续编辑。」

## 文档与发布

README 只保留入口；主线放 WORKFLOW，高级操作放专题，字段放 [JSON_SCHEMA](../json-schema/)。反馈和开发进度写任务账本。官网文档由 [同步脚本](https://github.com/Moyf/moys-asr-workflow/blob/main/website/docs/CONTENT_SYNC.md) 生成，不手改副本。

软件版本、发布正文和上线验收见[版本与发布入口](../documentation-index/#engineering-releases)。涉及打包或 Pages 时核对[独立编辑入口的版本边界](#独立编辑入口的版本边界)。提交、远端操作、tag 与发布按[根 AGENTS](https://github.com/Moyf/moys-asr-workflow/blob/main/AGENTS.md)取得对应授权。
