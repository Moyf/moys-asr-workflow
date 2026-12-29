# 第四轮双线迁移

[上一轮 #577](../261212_第三轮双线迁移/README.md) 盘点至 `main@a1f3e77d5`。本轮从 `2.0dev@ff0346507` 起步，按 `git log --first-parent --reverse a1f3e77d5..c9d6c01bf` 核对 2026-12-11 至 2026-12-27 的 45 笔提交，包括 40 个 PR 和 5 笔直接提交。以源提交计数，一笔含多项改动时只计一次。

目标为 **2.0dev**。本轮适配 21 笔，10 笔已有对应实现，7 笔交由现有独立 PR 承接，7 笔不迁移。已迁部分保留 2.0 的 ESM 入口、稳定字幕 ID、`tracks[*].segments` 和旧工程另存保护。未整体合并 main 或调整 2.0lab。以下去向以本轮核对时为准。

## 本轮适配（21）

| 1.x 来源 | main 提交 | 行为及去向 |
| --- | --- | --- |
| [#574](https://github.com/Moyf/moys-asr-workflow/pull/574) | [`d3eaea58e`](https://github.com/Moyf/moys-asr-workflow/commit/d3eaea58e) | 补齐跨轨 Z/X、颜色、包裹字符、字词格式、标记落点及跨行合并定位。Launcher 错误栏已有 [#622](https://github.com/Moyf/moys-asr-workflow/pull/622)，模型准备与密钥反馈见 [#637](https://github.com/Moyf/moys-asr-workflow/pull/637)，提示外观沿用 [#628](https://github.com/Moyf/moys-asr-workflow/pull/628)。 |
| [#579](https://github.com/Moyf/moys-asr-workflow/pull/579) | [`922146b7b`](https://github.com/Moyf/moys-asr-workflow/commit/922146b7b) | 检测变码率 MP3 的首帧标识，按需生成工程旁的 M4A。覆盖工程创建、编辑器导入、波形工程和已有工程，不改原 MP3 或强制改写旧工程。 |
| [#604](https://github.com/Moyf/moys-asr-workflow/pull/604) | [`ea8b66b35`](https://github.com/Moyf/moys-asr-workflow/commit/ea8b66b35) | 为实际发生的波形移动、批量文本处理、清色、移除表情包等绑定对应撤销记录。沿用 2.0 保存期间的保护。 |
| [#605](https://github.com/Moyf/moys-asr-workflow/pull/605) | [`e54e24f33`](https://github.com/Moyf/moys-asr-workflow/commit/e54e24f33) | 保留已完成的合并，仅撤去自动添加的分隔字符。检测到后续操作或工程变化时停用旧提示。 |
| [#606](https://github.com/Moyf/moys-asr-workflow/pull/606) | [`f05d504e6`](https://github.com/Moyf/moys-asr-workflow/commit/f05d504e6) | M4A 分段响应使用 audio/mp4，避免系统 MIME 表误判。缩略图拒绝请求的无正文测试已有等价保护，新增 MP3 请求测试同样处理。 |
| [#582](https://github.com/Moyf/moys-asr-workflow/pull/582) | [`7f4a4dfae`](https://github.com/Moyf/moys-asr-workflow/commit/7f4a4dfae) | 新功能列表按窗口高度分页，缩放后保留键盘焦点，从详情返回能找到原卡片。沿用 2.0 的卡片目录，不批量加入 1.14 的 12 个入口。 |
| [#617](https://github.com/Moyf/moys-asr-workflow/pull/617) | [`b5cfe5b27`](https://github.com/Moyf/moys-asr-workflow/commit/b5cfe5b27) | 修正字词模式整句双击、表情包移除及换工程后的旧弹窗、版本徽章。示例工程、更新源和本地模型管理由 [#637](https://github.com/Moyf/moys-asr-workflow/pull/637) 承接。未引入新音效素材。 |
| 直接提交 | [`520a623ba`](https://github.com/Moyf/moys-asr-workflow/commit/520a623ba) | 本地服务启动跳过回环地址的反向 DNS 查询，避免在部分 macOS 环境长时间等待。 |
| [#607](https://github.com/Moyf/moys-asr-workflow/pull/607) | [`a7530e329`](https://github.com/Moyf/moys-asr-workflow/commit/a7530e329) | 主副字幕局部换轨、互换绑定对、合并为主字幕。覆盖、解绑与字词时间损失在执行前提示。 |
| [#608](https://github.com/Moyf/moys-asr-workflow/pull/608) | [`fd6cfd628`](https://github.com/Moyf/moys-asr-workflow/commit/fd6cfd628) | 多选后批量设置 ASS 样式、位置和倍率，区分主动选择与联动高亮，支持撤销和保存重开。 |
| [#625](https://github.com/Moyf/moys-asr-workflow/pull/625) | [`f8dba355a`](https://github.com/Moyf/moys-asr-workflow/commit/f8dba355a) | 默认拖动字幕块停在相邻边界，可按 Alt / Option 临时覆盖或开启全局偏好。 |
| [#627](https://github.com/Moyf/moys-asr-workflow/pull/627) | [`f86ebbd5f`](https://github.com/Moyf/moys-asr-workflow/commit/f86ebbd5f) | 编辑器和 Launcher 按本端实际可用版本生成新功能筛选项，关闭后恢复全部。 |
| [#631](https://github.com/Moyf/moys-asr-workflow/pull/631) | [`34f336ff3`](https://github.com/Moyf/moys-asr-workflow/commit/34f336ff3) | 首次拖动真正受阻时，在松手后提示临时覆盖操作，取消或拖回不消耗提示。 |
| [#609](https://github.com/Moyf/moys-asr-workflow/pull/609) | [`9dba96ad8`](https://github.com/Moyf/moys-asr-workflow/commit/9dba96ad8) | 取消多选、筛选或切换轨道后不再沿用旧选区。撤销时按稳定 ID 恢复主动选择与联动高亮。 |
| [#615](https://github.com/Moyf/moys-asr-workflow/pull/615) | [`f7787b22b`](https://github.com/Moyf/moys-asr-workflow/commit/f7787b22b) | 预览及 ASS 字体搜索仅筛选候选，明确选择后才提交。支持确认输入自定义字体名称。 |
| [#616](https://github.com/Moyf/moys-asr-workflow/pull/616) | [`72910ce7f`](https://github.com/Moyf/moys-asr-workflow/commit/72910ce7f) | 合并相同字幕时可去重，支持隐藏并恢复工作区分区，拆分后可把半句并入邻句。 |
| [#611](https://github.com/Moyf/moys-asr-workflow/pull/611) | [`1ca935fa9`](https://github.com/Moyf/moys-asr-workflow/commit/1ca935fa9) | 全选遵循可见范围，键盘批量删除包含显式选中的叠加字幕。 |
| [#613](https://github.com/Moyf/moys-asr-workflow/pull/613) | [`07ab350a6`](https://github.com/Moyf/moys-asr-workflow/commit/07ab350a6) | 副轨与叠加轨右键按实际目标操作，过期菜单不改新选区。 |
| [#612](https://github.com/Moyf/moys-asr-workflow/pull/612) | [`8565943b3`](https://github.com/Moyf/moys-asr-workflow/commit/8565943b3) | 按所选副字幕批量对齐，裁短或删除冲突字幕前说明影响并请求确认。 |
| [#614](https://github.com/Moyf/moys-asr-workflow/pull/614) | [`31c712899`](https://github.com/Moyf/moys-asr-workflow/commit/31c712899) | 绑定并同步时长前预演覆盖与配对替换。取消确认时不改数据和历史。 |
| [#654](https://github.com/Moyf/moys-asr-workflow/pull/654) | [`c9d6c01bf`](https://github.com/Moyf/moys-asr-workflow/commit/c9d6c01bf) | 在「设置 → 关于与支持」加入致谢、前八位展示、完整名单搜索与离线缓存。首次进入再更新，处理下载中断、同日撤名及首次桥接失败。 |

## 已有实现或验证（10）

| 1.x 来源 | main 提交 | 行为及去向 |
| --- | --- | --- |
| [#580](https://github.com/Moyf/moys-asr-workflow/pull/580) | [`56c026663`](https://github.com/Moyf/moys-asr-workflow/commit/56c026663) | 编辑器消息提示按内容排版并区分类型。2.0 已有 [#628](https://github.com/Moyf/moys-asr-workflow/pull/628)。 |
| [#556](https://github.com/Moyf/moys-asr-workflow/pull/556) | [`5147dc7f4`](https://github.com/Moyf/moys-asr-workflow/commit/5147dc7f4) | 文稿、录音报告和轨道测试使用 UTF-8，已由 [#557](https://github.com/Moyf/moys-asr-workflow/pull/557) 处理。 |
| [#578](https://github.com/Moyf/moys-asr-workflow/pull/578) | [`69f860b09`](https://github.com/Moyf/moys-asr-workflow/commit/69f860b09) | 整段拖动后保留字词毫秒精度，已由 [#621](https://github.com/Moyf/moys-asr-workflow/pull/621) 处理。 |
| [#601](https://github.com/Moyf/moys-asr-workflow/pull/601) | [`aaefa2e01`](https://github.com/Moyf/moys-asr-workflow/commit/aaefa2e01) | PR 看板支持预览正文媒体，已由 [#635](https://github.com/Moyf/moys-asr-workflow/pull/635) 处理。 |
| [#603](https://github.com/Moyf/moys-asr-workflow/pull/603) | [`4550a13cf`](https://github.com/Moyf/moys-asr-workflow/commit/4550a13cf) | PR 正文媒体原位放大，已由 [#635](https://github.com/Moyf/moys-asr-workflow/pull/635) 处理。 |
| [#618](https://github.com/Moyf/moys-asr-workflow/pull/618) | [`b544f1ac0`](https://github.com/Moyf/moys-asr-workflow/commit/b544f1ac0) | 筛选后 Shift 选择不再包含隐藏字幕，已由 [#620](https://github.com/Moyf/moys-asr-workflow/pull/620) 处理。 |
| [#610](https://github.com/Moyf/moys-asr-workflow/pull/610) | [`089786b92`](https://github.com/Moyf/moys-asr-workflow/commit/089786b92) | 2.0 已有音频和时间线手势的历史回归测试，随全量 Node 重新验证。 |
| [#555](https://github.com/Moyf/moys-asr-workflow/pull/555) | [`ede715b61`](https://github.com/Moyf/moys-asr-workflow/commit/ede715b61) | 推送前的路径检查、署名与 PR 验证说明按 2.0 的 [#550](https://github.com/Moyf/moys-asr-workflow/pull/550) 及现行开发指南执行。 |
| [#651](https://github.com/Moyf/moys-asr-workflow/pull/651) | [`3746ee882`](https://github.com/Moyf/moys-asr-workflow/commit/3746ee882) | 双列可见行计数和隐藏选区已有 [#652](https://github.com/Moyf/moys-asr-workflow/pull/652)。 |
| [#653](https://github.com/Moyf/moys-asr-workflow/pull/653) | [`a0671212b`](https://github.com/Moyf/moys-asr-workflow/commit/a0671212b) | 副字幕单列清空后不留空行，已由 [#652](https://github.com/Moyf/moys-asr-workflow/pull/652) 一并处理。 |

## 初次盘点时由独立 PR 承接（7）

| 1.x 来源 | main 提交 | 行为及去向 |
| --- | --- | --- |
| [#552](https://github.com/Moyf/moys-asr-workflow/pull/552) | [`42ca79510`](https://github.com/Moyf/moys-asr-workflow/commit/42ca79510) | Launcher 任务归属、重复启动与取消由 [#637](https://github.com/Moyf/moys-asr-workflow/pull/637) 处理。 |
| [#559](https://github.com/Moyf/moys-asr-workflow/pull/559) | [`f4c0137bd`](https://github.com/Moyf/moys-asr-workflow/commit/f4c0137bd) | FCP7 图片导出测试批量生成参考帧，见 [#560](https://github.com/Moyf/moys-asr-workflow/pull/560)。 |
| [#568](https://github.com/Moyf/moys-asr-workflow/pull/568) | [`de3b4c900`](https://github.com/Moyf/moys-asr-workflow/commit/de3b4c900) | 复用 ASS 斜体和分段时钟测试渲染，见 [#569](https://github.com/Moyf/moys-asr-workflow/pull/569)。 |
| [#543](https://github.com/Moyf/moys-asr-workflow/pull/543) | [`87e3a395b`](https://github.com/Moyf/moys-asr-workflow/commit/87e3a395b) | 试听音轨切换由 [#602](https://github.com/Moyf/moys-asr-workflow/pull/602) 按原片、代理与处理轨拆分实现，需要单独验证媒体身份和缓存。 |
| [#518](https://github.com/Moyf/moys-asr-workflow/pull/518) | [`9e86812f8`](https://github.com/Moyf/moys-asr-workflow/commit/9e86812f8) | 连续文本打轴的跨行创建及预填基础已有 [#624](https://github.com/Moyf/moys-asr-workflow/pull/624)、[#626](https://github.com/Moyf/moys-asr-workflow/pull/626)。逐句消耗和撤销回填见 [#638](https://github.com/Moyf/moys-asr-workflow/pull/638)。 |
| [#619](https://github.com/Moyf/moys-asr-workflow/pull/619) | [`657a2080e`](https://github.com/Moyf/moys-asr-workflow/commit/657a2080e) | 打开新工程时清除示例会话状态，见 [#637](https://github.com/Moyf/moys-asr-workflow/pull/637)。 |
| [#636](https://github.com/Moyf/moys-asr-workflow/pull/636) | [`b19e7e0a0`](https://github.com/Moyf/moys-asr-workflow/commit/b19e7e0a0) | 示例清理保留成片、下载错误隔离和 Beta 更新源回退，见 [#637](https://github.com/Moyf/moys-asr-workflow/pull/637)。 |

## 五个承接 PR 的汇总记录（2026-12-28）

以 [#657](https://github.com/Moyf/moys-asr-workflow/pull/657) 的 [`5128e5383`](https://github.com/Moyf/moys-asr-workflow/commit/5128e5383d9a924cecf58076161598207d44d159) 为基线，汇总上表 7 笔来源。每个 PR 保留原提交，合并提交的第二父提交指向对应 PR 当时的版本。[#643](https://github.com/Moyf/moys-asr-workflow/pull/643) 继续独立验收，没有引入联验分支的其他提交。

| 2.0 PR | 核对的最新提交 | 汇总分支上的合并提交 | 回归入口 |
| --- | --- | --- | --- |
| [#560](https://github.com/Moyf/moys-asr-workflow/pull/560) | [`480c7e353`](https://github.com/Moyf/moys-asr-workflow/commit/480c7e353ca1d63ddb0dd10e4b1435377f569739) | [`a7fed7f77`](https://github.com/Moyf/moys-asr-workflow/commit/a7fed7f7792c03f33ba719b90459321a2ec8418d)、[`928340410`](https://github.com/Moyf/moys-asr-workflow/commit/9283404101f86e8f1cffba19e615fc9e719dd246) | FCP7 参考帧批处理 `test_fcp7_png.py` |
| [#569](https://github.com/Moyf/moys-asr-workflow/pull/569) | [`356e3c3e8`](https://github.com/Moyf/moys-asr-workflow/commit/356e3c3e89a1ee865bf7c131d0544ca164fd61a8) | [`6f2b8f163`](https://github.com/Moyf/moys-asr-workflow/commit/6f2b8f1633f3c4f6ad135dfee240f27a416860fd)、[`85d028730`](https://github.com/Moyf/moys-asr-workflow/commit/85d0287308d350b1f2d46dc2efd58e0d32cb32ee) | ASS 斜体和时钟采样 `ass-stacking-boundaries.spec.mjs` |
| [#638](https://github.com/Moyf/moys-asr-workflow/pull/638) | [`a2388b5b3`](https://github.com/Moyf/moys-asr-workflow/commit/a2388b5b3d3ceefc0db0bcbd821029e1efa8d459) | [`3f56b45e6`](https://github.com/Moyf/moys-asr-workflow/commit/3f56b45e609c5c11ec940486c2ee5305cacde185) | 逐句创建与撤销回填 `waveform-cue-quick-edit.spec.mjs` |
| [#602](https://github.com/Moyf/moys-asr-workflow/pull/602) | [`3015fccd1`](https://github.com/Moyf/moys-asr-workflow/commit/3015fccd13f16bf4e738c7b33b743d5778bcab93) | [`b5bde8a86`](https://github.com/Moyf/moys-asr-workflow/commit/b5bde8a86fac4de2826e5246fe8ae902cc3b2383) | 原片、代理与试听 `preview-audio-track.spec.mjs`、`test_project_binding_lifecycle.py` |
| [#637](https://github.com/Moyf/moys-asr-workflow/pull/637) | [`a35271689`](https://github.com/Moyf/moys-asr-workflow/commit/a352716896d3529e84c7884c87b805373c0fed26) | [`cc172bec1`](https://github.com/Moyf/moys-asr-workflow/commit/cc172bec1d66511ae893bc2781d9ef6ba73a3d78) | 示例、更新与任务取消 `launcher-sample-project.spec.mjs`、`test_launcher_release_feed.py`、`launcher-interactions.spec.mjs` |

[#560](https://github.com/Moyf/moys-asr-workflow/pull/560)、[#569](https://github.com/Moyf/moys-asr-workflow/pull/569) 在核对期间同步了基线。各自的第二次合并只移动审查记录在索引中的位置。要复查一次合并实际引入的改动，可运行 `git diff <合并提交>^1 <合并提交>`。要核对最新提交是否已经进入目标分支，可在同步远端引用后运行 `git merge-base --is-ancestor <最新提交> origin/2.0dev`，退出码 0 表示已包含。

联调修复单独保留。[`dc53ae7bd`](https://github.com/Moyf/moys-asr-workflow/commit/dc53ae7bd1194f22d3a0f56486ea4a9d9e4d59c7) 保护打轴时已有的整句和字词边界。[`a6f91b199`](https://github.com/Moyf/moys-asr-workflow/commit/a6f91b199b40e52198be9cbf9efe658fcf8f6a2e) 处理备份失败后的继续保存、跨页试听和换源后的对齐波形。[`d84a3a0a7`](https://github.com/Moyf/moys-asr-workflow/commit/d84a3a0a7b6f75a5f8e63b6e4df3fcafedb104b0) 让示例工程保存换入的 M4A，并在切换模型时保留当前下载的取消入口。

## 本次不迁移（7）

| 1.x 来源 | main 提交 | 行为及去向 |
| --- | --- | --- |
| [#599](https://github.com/Moyf/moys-asr-workflow/pull/599) | [`549c1f260`](https://github.com/Moyf/moys-asr-workflow/commit/549c1f260) | 1.x 的 PR 视觉证据模板和维护规则。2.0 按本分支 AGENTS.md 做界面实测，本次不改协作流程。 |
| [#594](https://github.com/Moyf/moys-asr-workflow/pull/594) | [`e0bb33ccd`](https://github.com/Moyf/moys-asr-workflow/commit/e0bb33ccd) | 1.14 的三项导览演示，首次盘点时完整文本打轴和试听切轨仍在独立 PR 中。卡片按功能可用性单独维护。 |
| 直接提交 | [`7a9e4331f`](https://github.com/Moyf/moys-asr-workflow/commit/7a9e4331f) | 整理 1.14 更新日志。 |
| 直接提交 | [`b124e8cac`](https://github.com/Moyf/moys-asr-workflow/commit/b124e8cac) | 发布 1.14.0 的版本和产物。 |
| 直接提交 | [`412662e1d`](https://github.com/Moyf/moys-asr-workflow/commit/412662e1d) | 更新 1.x 日志基线。 |
| 直接提交 | [`4cafffcc9`](https://github.com/Moyf/moys-asr-workflow/commit/4cafffcc9) | 调整 1.14.0 说明和截图排版。 |
| [#564](https://github.com/Moyf/moys-asr-workflow/pull/564) | [`f4180e15c`](https://github.com/Moyf/moys-asr-workflow/commit/f4180e15c) | 维护者核验清单工具的分类、图文与反馈页。与 2.0 应用运行无关，不替换本线工具。 |

## 复核入口

- 轨道与时间轴可查 `multi-subtitle.spec.mjs`、`editor-selection-safety.spec.mjs`、`editor-visible-selection.spec.mjs`、`editor-track-menus.spec.mjs`、`timeline-selected-drag.spec.mjs` 和 `keyboard-timing.spec.mjs`。多轨操作覆盖取消、确认、同 ID 切换工程、撤销重做和保存重开。
- 编辑反馈可查 `toast-undo.spec.mjs`、`merge-separator-undo.spec.mjs`、`editor-merge-layout-compound.spec.mjs`、`ass-batch-override.spec.mjs`、`ass-export.spec.mjs` 和 `overlay-track.spec.mjs`。
- 本地媒体可查 `mp3-seek.spec.mjs`、`test_project_io.py`、`test_gui_web.py` 与 `test_local_editor_server.py`。使用合成音频，分别检查变码率、固定码率、取消、写入失败、旧工程和并发换工程。
- 导览与名单可查 `new-features.spec.mjs`、`launcher-supporters.spec.mjs`、`test_supporters.py` 与 `test_packaging_contract.py`。名单使用合成数据，检查断流、并发撤名、缓存不可用和手动重试。
- 实际验证结果和本轮独立审查结论随 PR 提交。浏览器截图和运行日志保留在隔离工作树的 `.artifacts/` 下。
