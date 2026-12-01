# 日志索引

<!-- log-release-baseline: 1.11.2 -->

新共享日志放在 `docs/logs/release1.11.2/<YYMMDD>_<主题>/`，表示 **1.11.2 之后的开发**。按根规则使用六位日期与可读主题组织同批记录；提交时间与演进通过 Git 历史追溯。目录不是声明这些记录已随该版本发布。

此表是可选的查阅入口，漏登记只提示；关键指南、方案和工程文档仍必须登记[主索引](../INDEX.md)。当前仍有参考价值或未决事项的记录可精选进 [CURRENT](CURRENT.md)。

确认发布成功后，将顶部基线和当前目录提示更新为新版本；后续日志归入新版本之后的开发。旧日志继续保留在原版本目录。完整步骤见[发布指南](../releases/README.md)。

以下旧目录保留原路径与当时语境，不要求批量迁移。跨版本记录只保留一份，范围见正文。

现行说明见[主题索引](../INDEX.md)，当前参考价值与未决事项见 [CURRENT](CURRENT.md)。截图、冻结 JSON、HTML 与源分段随所属记录保留；新生成的原始输出和预览进入根 `.artifacts/<task-id>/`。

| 版本 / 范围 | 任务日期 | 主题与原文 | 说明 |
| --- | --- | --- | --- |
| 1.11.2 之后；2.0dev | 2026-11-25 | [浏览器全局门面迁移](release1.11.2/261125_门面直引迁移/IMPLEMENTATION.md) · [提交前自审](release1.11.2/261125_门面直引迁移/REVIEW_FINDINGS.md) | 记录来源分支继承、生产入口与离线工具迁移、全局审计及上游合并预演 |
| 1.x → 2.0；#373 以后 | 2026-11-23 | [双基线产品迁移盘点](release1.11.2/261123_双基线维护/迁移盘点.md) · [独立复核](release1.11.2/261123_双基线维护/REVIEW_FINDINGS.md) · [人工核验](release1.11.2/261123_双基线维护/双基线迁移.checklist.md) | main 来源区间、逐项适配提交、2.0 的保护条件与验收结果 |
| 1.11.2 之后；2.0dev | 2026-11-23 | [工具箱校对、断句与文稿匹配复核](release1.11.2/261123_工具箱字幕时间与文稿匹配/REVIEW_FINDINGS.md) | 字词时间码、未匹配原句与静音边界的输入输出对照 |
| 1.11.2 之后；2.0dev | 2026-11-19 | [命令面板人工核验](release1.11.2/261119_命令面板/命令面板.checklist.md) / [独立审查](release1.11.2/261119_命令面板/REVIEW_FINDINGS.md) / [PR 410 有界跟进](release1.11.2/261119_命令面板/TEST_FEEDBACK_PR410跟进.md) | 首批 40 条命令；真实输入法、文件选择器、播放与窄屏验收；最新 CI 与评论核对 |
| 1.11.2 之后；2.0dev | 2026-11-22 | [Agent 文档整理自审](release1.11.2/261122_Agent文档整理/REVIEW_FINDINGS.md) | 汇总根规则、技能授权、共享工作树提交和快照边界的复核 |
| 1.11.2 之后；2.0dev | 2026-11-22 | [暂停预览与启动识别](release1.11.2/261122_预览与启动识别/预览与启动.checklist.md) / [合并前复核](release1.11.2/261122_预览与启动识别/REVIEW_FINDINGS.md) | 副轨清理恢复与撤销、端口占用和已有编辑器复用 |
| 1.11.2 之后；2.0dev | 2026-11-20 | [PR 349 合并前复核](release1.11.2/261120_PR349合并前核验/REVIEW_FINDINGS.md) / [人工验收](release1.11.2/261120_PR349合并前核验/工程样式与字体.checklist.md) | 轨道样式、字体覆盖及烧录验证 |
| 1.11.2 之后；2.0dev | 2026-11-20 | [ASS 样式库迁移复核](release1.11.2/261120_ASS样式库迁移2.0/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261120_ASS样式库迁移2.0/ASS样式库迁移.checklist.md) | 整库迁移、满额旧库和 v2 工程样式快照 |
| 1.11.2 之后；2.0 | 2026-11-15 | [波形保存与文本焦点](release1.11.2/261115_波形保存与文本焦点/TEST_FEEDBACK_波形保存与文本焦点.md) / [人工核验](release1.11.2/261115_波形保存与文本焦点/波形保存与文本焦点.checklist.md) / [独立审查](release1.11.2/261115_波形保存与文本焦点/REVIEW_FINDINGS.md) | 波形手势与保存交错保护；文本弹窗焦点及关闭重开定位 |
| 1.11.2 之后；2.0dev | 2026-11-22 | [共享浏览器回归验证](release1.11.2/261122_共享浏览器回归/验证记录.md) | 颜色组显式退出和 20 项 localhost Chromium 回归 |
| 1.11.2 之后；2.0dev | 2026-11-21 | [PR 412 辅助失败分诊](release1.11.2/261121_PR412辅助失败/TEST_FEEDBACK_PR412辅助失败.md) / [独立自审](release1.11.2/261121_PR412辅助失败/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261121_PR412辅助失败/辅助失败修复.checklist.md) | 规范 v2 夹具、双语合并契约、文本处理时序、可携字体夹具与拖动期间保存护栏（10 项）的跟进 |
| 1.11.2 之后；2.0dev | 2026-11-21 | [清理撤销／重做后的字幕预览](release1.11.2/261121_清理撤销字幕预览/TEST_FEEDBACK_清理撤销字幕预览.md) / [独立自审](release1.11.2/261121_清理撤销字幕预览/REVIEW_FINDINGS.md) | 暂停时预览刷新遗漏、旧回滚背景及浏览器回归验证 |
| 1.11.2 之后；2.0dev | 2026-11-20 | [Playwright 全量收集修复](release1.11.2/261120_Playwright全量收集修复/TEST_FEEDBACK_Playwright全量收集.md) / [基线失败分诊](release1.11.2/261120_Playwright全量收集修复/TEST_FEEDBACK_基线失败分诊.md) / [独立自审](release1.11.2/261120_Playwright全量收集修复/REVIEW_FINDINGS.md) | 收集阻塞解除（1261 项/133 文件）+ 39 项远端失败样本分诊：32/45 修复（fixture 迁 v2、主轨读取、契约断言更新、1 处有证据产品回归：timed_text_edit_view rows 省略）；自审无 blocker/major、6 nit 已处置；剩 multi-subtitle 11 + nested menus 2 + timed-text-edit 同类 3 待续 |
| 1.11.2 之后；2.0dev | 2026-11-21 | [G16 与 G17 Editor 迁移](release1.11.2/261121_G16剩余迁移/IMPLEMENTATION.md) / [独立审查](release1.11.2/261121_G16剩余迁移/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261121_G16剩余迁移/G16_EH.checklist.md) | 叠加轨与面板接线、ESM 入口、旧清单退役及发布验收 |
| 1.11.2 之后；2.0dev | 2026-11-20 | [G16-B/G/D 接线迁移](release1.11.2/261120_G16接线迁移/IMPLEMENTATION.md) / [独立自审](release1.11.2/261120_G16接线迁移/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261120_G16接线迁移/G16_BGD.checklist.md) | 播放消费者、媒体与导入事件、导出及烧录接线，含真实 Server 门槛与基线对照 |
| 1.11.2 之后；2.0dev | 2026-11-18 | [集中报错审阅](release1.11.2/261118_集中报错/REVIEW_FINDINGS.md) | 独立组继续、准备范围复核及失败证据 |
| 1.11.2 之后；2.0dev | 2026-11-18 | [模块依赖选测审阅](release1.11.2/261118_模块依赖选测/REVIEW_FINDINGS.md) | 共享影响计划、有限准入兼容、按需辅助消费者与过度选择清理；真实失败和后续集中报错边界单列 |
| 1.11.2 之后；2.0dev | 2026-11-17 | [CI 门禁纠偏实施](release1.11.2/261117_2devCI门禁纠偏/实施记录.md) / [审查边界](release1.11.2/261117_2devCI门禁纠偏/REVIEW_FINDINGS.md) / [远端核验](release1.11.2/261117_2devCI门禁纠偏/CI准入.checklist.md) | 已随 #398 合入，完整检查保留手动辅助入口。最终 PR head 的准入与工件已核对，远端分支保护待维护者确认。 |
| 2.0dev；P1收口 | 2026-11-16 | [P1收口与P2交接](release1.10.0-beta.2/261112_MAW2整合/P1整合记录.md#p1-closeout) | PR373已合入3b431e0b，最终head b6996f58的8项CI成功；P2待安排，人工/ACL/跨平台边界保留 |
| 1.11.2 之后；PR 373 | 2026-11-16 | [整合 PR 合并审阅](release1.11.2/261116_PR373合并审阅/REVIEW_FINDINGS.md) / [成组修复台账](release1.11.2/261116_PR373合并审阅/TEST_FEEDBACK_审阅修复.md) / [人工核验](release1.11.2/261116_PR373合并审阅/审阅修复.checklist.md) | 两项P1与绑定索引P2成组修复；已随PR373合入，历史审查结论按当时head保留，最新状态见收口记录 |
| 1.11.2 之后；PR 373 | 2026-11-13 | [审查评论与 CI 核对](release1.11.2/261113_PR373审查CI/TEST_FEEDBACK_PR373审查CI.md) / [独立复核](release1.11.2/261113_PR373审查CI/REVIEW_FINDINGS.md) | 主题等待超时及Windows长路径图片夹具已修，本地7工具页65/65；失败证据上传补齐，远端门禁另核对，不宣称完整审查放行 |
| 1.11.2 之后；2.0 P1 | 2026-11-13 | [MAW 2.0 人工反馈](release1.11.2/261113_MAW2人工反馈/TEST_FEEDBACK_MAW2人工反馈.md) / [独立审查](release1.11.2/261113_MAW2人工反馈/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261113_MAW2人工反馈/编辑器显示反馈.checklist.md) | 说话人九色与双击入口核对；紧凑菜单、标签、波形间距与副轨着色；主轨权威的绑定赋值及联动合并 |
| 2.0dev；1.10.0-beta.2 之后 | 2026-11-12 | [MAW 2.0 整合 P0 基线与决策](release1.10.0-beta.2/261112_MAW2整合/P0基线与决策.md) / [P1 整合记录](release1.10.0-beta.2/261112_MAW2整合/P1整合记录.md) / [独立审查](release1.10.0-beta.2/261112_MAW2整合/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261112_MAW2整合/P1整合.checklist.md) | 整合及反馈改进已本地提交，主轨权威契约同步总计划；维护者基本验收，交接目标2.0dev的新PR；逐项与环境边界保留 |
| 1.12.0 之后 | 2026-11-26 | [转写断句改进](release1.12.0/261126_转写断句改进/实施与验证.md) / [独立审查](release1.12.0/261126_转写断句改进/REVIEW_FINDINGS.md) | 符号配置、零时长归并、引语保护、字数口径、超长补切与极短逗号片段；含 PR 核对底稿 |
| 1.12.0 之后 | 2026-11-24 | [ASS 逐字换色底框独立审查](release1.12.0/261124_ASS逐字换色底框/REVIEW_FINDINGS.md) | 半透明底框分层、libass 像素对照与首次实际帧提示 |
| 1.12.0 之后 | 2026-11-24 | [统一去空隙导出独立审查](release1.12.0/261124_统一去空隙导出/REVIEW_FINDINGS.md) | 工具栏统一时间轴，涵盖双语字幕与带可选音轨的绿幕导出 |
| 1.12.0 之后 | 2026-11-24 | [Launcher 文稿输入独立审查](release1.12.0/261124_Launcher文稿输入/REVIEW_FINDINGS.md) | 三处文稿入口共用来源切换，含预览、分块检查、口播和旧版对照 |
| 1.11.4 之后 | 2026-11-23 | [编辑器原生选址核对清单](release1.11.4/261123_EditorNativePickers/editor-native-pickers.checklist.md) / [独立审查](release1.11.4/261123_EditorNativePickers/REVIEW_FINDINGS.md) | 媒体重定位与表情包文件夹选择；Draft 待定是否合入 main |
| 1.12.0 之后 | 2026-11-24 | [烧录失败提示审查](release1.12.0/261124_烧录失败提示/REVIEW_FINDINGS.md) | 区分临时盘和保存盘，保留首次失败原因，防止磁盘满后继续换编码器 |
| 1.12.0 之后 | 2026-11-24 | [达芬奇 OTIO 媒体链接独立审查](release1.12.0/261124_达芬奇OTIO媒体链接/REVIEW_FINDINGS.md) | 直接引用带特殊字符的媒体路径，macOS 导入实测，Windows 路径自动化验证 |
| 1.12.0 之后 | 2026-11-24 | [Soniox 词级时间码修复审查](release1.12.0/261124_Soniox词级时间码/REVIEW_FINDINGS.md) | 模拟云端返回经 CLI 写出 SRT 和 MOSP，覆盖零宽词、空白分隔及审查发现的边界 |
| 1.11.4 之后 | 2026-11-23 | [单句样式跟随样式库](release1.11.4/261123_单句样式跟随样式库/REVIEW_FINDINGS.md) / [人工清单](release1.11.4/261123_单句样式跟随样式库/单句样式跟随样式库.checklist.md) | 单句 ASS 样式改为快照 + 跟随：改库即跟、改名不分叉、旧句按钮一键更新；含 5000 句性能实测与独立审查（0 blocker/major，6 nit），人工核验待维护者 |
| 1.12.0 之后 | 2026-11-24 | [烧录保存与 OTIO 导出独立审查](release1.12.0/261124_烧录保存与OTIO导出/REVIEW_FINDINGS.md) | macOS 原生选址、POSIX 重启、烧录失败提示与 WebKit 配套下载。 |
| 1.12.0 之后 | 2026-11-24 | [macOS 跨平台快捷键](release1.12.0/261124_跨平台快捷键/REVIEW_FINDINGS.md) | 对照工具 Cmd+点击跳转修复、Alt→Option 提示适配与 Alt+拖动 e2e 回归；含独立审查与双向红绿证据 |
| 1.11.4 之后 | 2026-11-23 | [1.12.0 发布记录](release1.11.4/261123_1.12.0发布/发布记录.md) | minor 版本发布：CL 编辑器升格流程与两个小修复随版；macOS 编辑器子进程冷启动竞态修复后移动 tag 重发布，双层核验通过 |
| 1.11.4 之后 | 2026-11-23 | [GitHub Star 审查](release1.11.4/261123_GitHubStar/REVIEW_FINDINGS.md) / [人工核对](release1.11.4/261123_GitHubStar/GitHubStar.checklist.md) | Launcher 和本地编辑器星标入口，覆盖点击写入、回退及仓库导航；不调用真实 Star API |
| 1.11.4 之后 | 2026-11-22 | [口播与文稿匹配核验](release1.11.4/261122_口播与文稿匹配核验/口播与文稿匹配.checklist.md) / [独立审查与处置](release1.11.4/261122_口播与文稿匹配核验/REVIEW_FINDINGS.md) | 口播准备、运行环境升级交互、逐字差异和多字符断句保留字词码 |
| 1.11.4 之后 | 2026-11-22 | [缩略图后台化](release1.11.4/261122_缩略图后台化/缩略图后台化.checklist.md) / [独立审查](release1.11.4/261122_缩略图后台化/REVIEW_FINDINGS.md) | 编辑不等待缩略图，含抽帧测速与人工核验 |
| 1.11.4 之后 | 2026-11-23 | [字幕编辑与烧录人工核对](release1.11.4/261123_字幕编辑与烧录/字幕编辑与烧录.checklist.md) / [独立审查](release1.11.4/261123_字幕编辑与烧录/REVIEW_FINDINGS.md) | 副字幕批删、ASS 逐句坐标、编辑器烧录参数 |
| 1.11.4 之后 | 2026-11-19 | [MOSS 云端供应商](release1.11.4/261119_MOSS云端供应商/MOSS_API_SUPPORT.md) / [独立审查](release1.11.4/261119_MOSS云端供应商/REVIEW_FINDINGS.md) / [人工清单](release1.11.4/261119_MOSS云端供应商/MOSS云端供应商.checklist.md) | 新增 moss-transcribe-diarize-pro 供应商（说话人 + keyterms + 自动断句）；本地验证 + 维护者实测一轮，字词时间码仍待实测补齐 |
| 1.11.4 之后 | 2026-11-22 | [Launcher 最近工程展开与收起](release1.11.4/261122_Launcher最近工程/REVIEW_FINDINGS.md) | 默认 3 条、展开最多 10 条；含双向回归与审查结果 |
| 1.11.4 之后 | 2026-11-21 | [文稿匹配对照](release1.11.4/261121_文稿匹配对照/文稿匹配对照.checklist.md) / [提交前自审](release1.11.4/261121_文稿匹配对照/REVIEW_FINDINGS.md) | 修复吞停顿/碎片替换/重叠失败三处匹配缺陷；Launcher 预览入口、三栏对照、底部双轨时间线与完整 MOSP 另存；原生选址待人工验收 |
| 1.11.4 之后 | 2026-11-20 | [ASS 逐字换色独立审查](release1.11.4/261120_ASS逐字换色KTV/REVIEW_FINDINGS.md) / [方案](../plans/ASS_KTV_KARAOKE.md) | `\k` 卡拉 OK 全链路的提交前自审：无 blocker/major，libass 语义与分片重定基独立像素级复证，关闭态零回归 |
| 1.11.4 之后 | 2026-11-21 | [官网单一真源](release1.11.4/261121_官网单一真源/实施与验证.md) / [独立审查](release1.11.4/261121_官网单一真源/REVIEW_FINDINGS.md) / [候选复核与授权](release1.11.4/261121_官网单一真源/候选复核与后续授权.md) / [增量盲审修复](release1.11.4/261121_官网单一真源/增量盲审修复与验证.md) | 官网从工作树隔离生成；候选修复、staging 授权与验证边界见后续记录 |
| 1.11.4 之后 | 2026-11-20 | [faster-whisper 缺 CUDA 库反馈](release1.11.4/261120_faster-whisper缺CUDA库/TEST_FEEDBACK_faster-whisper.md) / [独立审查](release1.11.4/261120_faster-whisper缺CUDA库/REVIEW_FINDINGS.md) | cuBLAS 12 DLL 加载错误与运行环境/回退责任核对及实施；推理期缺库 auto 单次 CPU 回退与显式 CUDA 可操作报错，含红绿证据与审查处置 |
| 1.11.4 之后 | 2026-11-19 | [Issue 408 本地运行环境安装](release1.11.4/261119_Issue408/TEST_FEEDBACK_Issue408.md) / [独立审查](release1.11.4/261119_Issue408/REVIEW_FINDINGS.md) | 锁定依赖的镜像回退与设置内错误提示 |
| 1.11.3 之后 | 2026-11-18 | [1.11.4 发布记录](release1.11.3/261118_1.11.4发布/发布记录.md) | 补丁版本发布：macOS 缩略图测试竞态修复后移动 tag 重发布；含首次官网部署卡死与恢复、本机 winsecurity 环境问题定位 |
| 1.11.3 之后 | 2026-11-18 | [PR405 Windows 预览异常](release1.11.3/261118_PR405预览异常/TEST_FEEDBACK_PR405预览异常.md) / [独立审查](release1.11.3/261118_PR405预览异常/REVIEW_FINDINGS.md) | 夹具修复后 Windows lite 预览通过；合并审阅补齐非托管回退接口，含真实签名反向验证，完整版模型端到端仍未测 |
| 1.11.3 之后 | 2026-11-16 | [全屏预览测试同步](release1.11.3/261116_全屏预览测试同步/REVIEW_FINDINGS.md) | 受控延迟对照与独立审查，等待舞台和字幕覆盖层几何就绪 |
| 1.11.3 之后 | 2026-11-16 | [编辑器服务就绪探测](release1.11.3/261116_编辑器服务就绪探测/REVIEW_FINDINGS.md) | 轻量状态端点、受控慢首页对照与未确认的 CI 根因 |
| 1.11.3 之后 | 2026-11-17 | [CI门禁纠偏实施](release1.11.3/261117_CI门禁纠偏/TEST_FEEDBACK_CI门禁纠偏.md) / [覆盖撤回核对](release1.11.3/261117_CI门禁纠偏/COVERAGE_WITHDRAWAL_AUDIT.md) / [准入清单](release1.11.3/261117_CI门禁纠偏/ADMISSION.md) / [独立审查](release1.11.3/261117_CI门禁纠偏/REVIEW_FINDINGS.md) / [人工清单](release1.11.3/261117_CI门禁纠偏/CI门禁纠偏.checklist.md) / [方案](../plans/CI_GATE_CORRECTION.md) | 撤销PR/main自动覆盖扩张，区分稳定合并检查与完整辅助巡检；进度以账本为准 |
| 1.11.3 之后 | 2026-11-17 | [忍者拆分反馈测试](release1.11.3/261117_忍者反馈测试/REVIEW_FINDINGS.md) | 先观察实际刀光状态变化，保留短暂反馈与负向证据 |
| 1.11.3 之后 | 2026-11-17 | [缩略图缓存读取等待](release1.11.3/261117_缩略图缓存读取等待/REVIEW_FINDINGS.md) | 受控写事务下的读取回归、独立审查与 HTTP 未决边界 |
| 1.11.3 之后 | 2026-11-17 | [右键跳转播放验证](release1.11.3/261117_右键跳转播放验证/REVIEW_FINDINGS.md) | 同步记录原生 seek 位置并确认完成事件，避免播放推进后误判 |
| 1.11.3 之后 | 2026-11-17 | [试听手动定位竞态](release1.11.3/261117_试听手动定位竞态/REVIEW_FINDINGS.md) | 手动定位同步取消旧试听边界；受控复现，不等同 CI 唯一根因 |
| 1.11.3 之后 | 2026-11-16 | [PR377 字体就绪](release1.11.3/261116_PR377字体就绪/验证记录.md) / [人工核验](release1.11.3/261116_PR377字体就绪/字体就绪.checklist.md) / [独立审查](release1.11.3/261116_PR377字体就绪/REVIEW_FINDINGS.md) | 测试就绪契约、工程解绑与延迟预览取消，Windows 冷启动待验证 |
| 1.11.3 之后 | 2026-11-16 | [Filmstrip 稳定性候选](release1.11.3/261116_Filmstrip稳定性/验证记录.md) / [独立复审](release1.11.3/261116_Filmstrip稳定性/REVIEW_FINDINGS.md) | 子进程输出完整性及元数据复用对照；线上慢请求根因待确认 |
| 1.11.3 之后 | 2026-11-16 | [测试可靠性指南复审](release1.11.3/261116_测试可靠性指南/REVIEW_FINDINGS.md) | 用户流程、实际就绪、隔离与失败证据；未宣称 CI 全部修复 |
| 1.11.3 之后 | 2026-11-16 | [PR386 同步主线](release1.11.3/261116_PR386_同步主线/REVIEW_FINDINGS.md) | 摘要与失败证据、预算门禁兼容审查 |
| 1.11.3 之后 | 2026-11-16 | [PR384 输入焦点与截帧状态](release1.11.3/261116_PR384_输入焦点与截帧状态/REVIEW_FINDINGS.md) | 保留迟到预设加载时的输入焦点，确定性覆盖播放/结束截帧状态及失败证据 |
| 1.11.3 之后 | 2026-11-16 | [PR384 保存与字体同步](release1.11.3/261116_PR384_保存与字体同步/REVIEW_FINDINGS.md) | 修复持有边界时保存重放旧面板值，统一字号比较的字体就绪状态；CI 待验收 |
| 1.11.3 之后 | 2026-11-16 | [PR374 CI修复](release1.11.3/261116_PR374_CI修复/TEST_FEEDBACK_CI.md) / [ASS参照核对](release1.11.3/261116_PR374_CI修复/ASS参照核对.md) / [独立审查](release1.11.3/261116_PR374_CI修复/REVIEW_FINDINGS.md) | Ubuntu像素参照与Windows JKL停止采样，保留严格裁切/时钟语义及真实正负对照 |
| 1.11.3 之后 | 2026-11-15 | [ASS 样式库迁移复审](release1.11.3/261115_ASS样式库迁移/REVIEW_FINDINGS.md) / [人工核验](release1.11.3/261115_ASS样式库迁移/ASS样式库迁移.checklist.md) | 整库导入导出、历史格式、并发和恢复副本；跨机字体与 2.0 同步待验收 |
| 1.11.3 之后 | 2026-11-14 | [1.x 标点保留](release1.11.3/261114_1x标点保留/验证记录.md) / [审查](release1.11.3/261114_1x标点保留/REVIEW_FINDINGS.md) / [人工核验](release1.11.3/261114_1x标点保留/标点保留.checklist.md) | 取消启动隐式清理，独立回移默认保留语义及 2.0 集成演练 |
| 1.11.3 之后 | 2026-11-14 | [ASS 预览字体回退独立审查](release1.11.3/261114_ASS预览字体回退/REVIEW_FINDINGS.md) / [回退清单](release1.11.3/261114_ASS预览字体回退/fallback.checklist.md) | 保留字体别名并恢复系统回退顺序、Canvas / DOM 测量一致性及验证边界 |
| 1.11.3 之后 | 2026-11-13 | [测试治理三阶段实施](release1.11.3/261113_测试成本与稳定性/实施结果报告.md) / [实施账本](release1.11.3/261113_测试成本与稳定性/IMPLEMENTATION_PLAN.md) / [独立审查](release1.11.3/261113_测试成本与稳定性/REVIEW_FINDINGS_三阶段.md) / [核对清单](release1.11.3/261113_测试成本与稳定性/测试治理.checklist.md) / [浏览器成本](release1.11.3/261113_测试成本与稳定性/浏览器成本分析.md) | 稳定性回归、确定性去重、保守补充矩阵与严格报告门禁；最终状态以实施账本和报告为准 |
| 1.11.3 之后 | 2026-11-13 | [烧录、焦点与颜色测试修复](release1.11.3/261113_测试成本与稳定性/BROWSER_FIXES.md) / [独立审查](release1.11.3/261113_测试成本与稳定性/REVIEW_FINDINGS_浏览器回归.md) | 修复5项旧测试失败，补真实解绑、气泡/面板回退及明暗对比度验证；相关4个spec共94项通过，不含工具页任务 |
| 1.11.3 之后 | 2026-11-13 | [main 测试成本与稳定性分析](release1.11.3/261113_测试成本与稳定性/分析报告.md) / [核对账本](release1.11.3/261113_测试成本与稳定性/TEST_FEEDBACK_测试分析.md) / [工具页夹具复核](release1.11.3/261113_测试成本与稳定性/REVIEW_FINDINGS_工具页夹具.md) | 浏览器红灯、Python/Node实测、CI成本及8项优化候选；CHANGELOG测试固定夹具与空态回归，7个spec共63项通过；未删除测试 |
| 1.11.2 之后 | 2026-11-12 | [Actions 失败与测试隔离](release1.11.2/261112_Actions失败调查/TEST_FEEDBACK_Actions失败.md) / [独立审查](release1.11.2/261112_Actions失败调查/REVIEW_FINDINGS.md) | 测试配置隔离、缩略图连接探针与全量测试失败记录 |
| 1.11.2 之后 | 2026-11-12 | [1.11.3 发布准备独立审查](release1.11.2/261112_1.11.3发布/REVIEW_FINDINGS.md) | 版本、归档和便携页核对；记录补丁正文的既定展示范围 |
| 1.11.2 之后 | 2026-11-12 | [合并后副轨颜色引用损坏](release1.11.2/261112_合并后颜色引用损坏/TEST_FEEDBACK_合并后颜色引用损坏.md) / [独立自审](release1.11.2/261112_合并后颜色引用损坏/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261112_合并后颜色引用损坏/颜色引用修复.checklist.md) | 双语工程合并/删除/整理副轨时 `color_ref.headIdx` 不平移导致保存校验失败；补充跨组同色合并保色，含用户工程对照与保存/撤销回归 |
| 1.11.2 之后 | 2026-11-12 | [报错输出到控制台提交前自审](release1.11.2/261112_报错输出到控制台/REVIEW_FINDINGS.md) | 报错类 toast / 错误面板镜像到 DevTools 控制台；warning→warn 映射守住 e2e 零 error 契约，1 major（6 处 error 透传遗漏）已修复复验 |
| 1.11.2 之后 | 2026-11-12 | [OCR 路径回归补充](release1.11.2/261112_OCR路径回归/验证记录.md) / [独立自审](release1.11.2/261112_OCR路径回归/REVIEW_FINDINGS.md) | 发布故障注入命中断言、路径别名回归及精确平台 skip，不重复已合并修复 |
| 1.11.2 之后 | 2026-11-12 | [G12 标记领域 ESM](release1.11.2/261112_G12标记领域ESM/IMPLEMENTATION.md) / [独立复核](release1.11.2/261112_G12标记领域ESM/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261112_G12标记领域ESM/G12标记领域.checklist.md) | 编辑逻辑、面板和波形消费边迁移；classic 桥与人工验收边界记录 |
| 1.11.2 之后 | 2026-11-11 | [断句标点持久化独立盲审](release1.11.2/261111_断句标点持久化/REVIEW_FINDINGS.md) | 无 blocker/major；env 优先级补测试守护、mock 快照语义对齐，含 8 项变异反向验证 |
| 1.11.2 之后 | 2026-11-11 | [官网发布收尾](release1.11.2/261111_官网发布收尾/TEST_FEEDBACK_官网发布收尾.md) / [独立复核](release1.11.2/261111_官网发布收尾/REVIEW_FINDINGS.md) / [人工核验](release1.11.2/261111_官网发布收尾/官网发布收尾.checklist.md) | 有界等待、旧索引防护与发包收尾门槛 |
| 1.11.0 之后 | 2026-11-11 | [ASS 默认动画与 1.11.2 发布](release1.11.0/261111_ASS默认动画与1.11.2发布/TEST_FEEDBACK_ASS默认动画.md) / [独立复核](release1.11.0/261111_ASS默认动画与1.11.2发布/REVIEW_FINDINGS.md) / [人工核验](release1.11.0/261111_ASS默认动画与1.11.2发布/1.11.2.checklist.md) | 默认开关溯源、补丁 Release Notes 规则与发布核验 |
| 1.11.0 之后 | 2026-11-11 | [PR 359 审查修复](release1.11.0/261111_PR359_审查修复/修复记录.md) / [独立复核](release1.11.0/261111_PR359_审查修复/REVIEW_FINDINGS.md) / [人工核对](release1.11.0/261111_PR359_审查修复/PR359.checklist.md) | 合并演练、问题修复与验证 |
| 1.11.0 之后 | 2026-11-11 | [PR 358 审查修复](release1.11.0/261111_PR358_审查修复/修复记录.md) / [独立复核](release1.11.0/261111_PR358_审查修复/REVIEW_FINDINGS.md) / [人工核对](release1.11.0/261111_PR358_审查修复/PR358.checklist.md) | 合并演练、问题修复与验证 |
| 1.11.0 之后 | 2026-11-11 | [PR 357 审查修复](release1.11.0/261111_PR357_审查修复/修复记录.md) / [独立复核](release1.11.0/261111_PR357_审查修复/REVIEW_FINDINGS.md) / [人工核对](release1.11.0/261111_PR357_审查修复/PR357.checklist.md) | 合并演练、问题修复与验证 |
| 1.11.0 之后 | 2026-11-11 | [PR 356 审查修复](release1.11.0/261111_PR356_审查修复/修复记录.md) / [独立复核](release1.11.0/261111_PR356_审查修复/REVIEW_FINDINGS.md) / [人工核对](release1.11.0/261111_PR356_审查修复/PR356.checklist.md) | 合并演练、问题修复与验证 |
| 1.11.0 之后 | 2026-11-10 | [CL 编辑器 Markdown 核查](release1.11.0/261110_CL编辑器Markdown/TEST_FEEDBACK_CL编辑器Markdown.md) | 独立核对预览 / 对照 Markdown 覆盖与文本往返边界，未改 CL 编辑器 |
| 1.11.0 之后 | 2026-11-10 | [PR 看板 GitHub 配置同步核对](release1.11.0/261110_PR看板GitHub同步/TEST_FEEDBACK_PR看板GitHub同步.md) | 授权后读到 19 个字段，确认项目可更新；Priority / Status 等同步编辑待实施，未写远端数据 |
| 1.11.0 之后 | 2026-11-10 | [PR 正文预览反馈](release1.11.0/261110_PR正文预览/TEST_FEEDBACK_PR正文预览.md) / [独立审查](release1.11.0/261110_PR正文预览/REVIEW_FINDINGS.md) / [人工核验](release1.11.0/261110_PR正文预览/PR-preview-progress.checklist.md) | 增加安全 Markdown 预览与刷新进度，42 项回归及独立复验通过；真实服务已按要求重启 |
| 1.11.0 之后 | 2026-11-10 | [PR 343 合并审阅](release1.11.0/261110_PR343审阅/REVIEW_FINDINGS.md) | 字幕域 ESM 设计与组合回归、main 失败对照、CHANGELOG 收敛 |
| 1.11.0 之后 | 2026-11-10 | [工具页规范通用化与同步](release1.11.0/261110_工具页规范同步/IMPLEMENTATION.md) / [工具目录反馈](release1.11.0/261110_工具页规范同步/TEST_FEEDBACK_工具目录.md) / [独立复核](release1.11.0/261110_工具页规范同步/REVIEW_FINDINGS.md) / [人工核验](release1.11.0/261110_工具页规范同步/工具页同步.checklist.md) | 规范按场景分层，既有工具统一视觉与交互基线，保留各自任务和数据契约 |
| 1.11.0 之后 | 2026-11-10 | [视频术语提取测试反馈](release1.11.0/261109_术语提取反馈/TEST_FEEDBACK_术语提取.md) | OCR 术语提取确认页 20 条实测反馈：评分与去重口径、OCR 框标注、筛选、分组折叠、整页改版（Launcher 令牌、整行点击、精简显示）；结论沉淀为 [工具页规范](../../tools/TOOL_PAGE_GUIDE.md) |
| 1.10.0-beta.2 之后 | 2026-11-10 | [本地运行时非 ASCII 路径修复自审](release1.10.0-beta.2/261110_运行时非ASCII路径/REVIEW_FINDINGS.md) | Windows 中文用户名下 nagisa/DyNet 打不开模型文件；运行时根目录 8.3 短路径别名化 + 公共目录 fallback + verify 错误增强；2 major（Windows CI 测试红、override 多 Runtime 冲突）与 1 minor 已修复 |
| 1.11.0 之后 | 2026-11-10 | [G16-A/C Editor ESM 迁移](release1.11.0/261110_G16AC迁移/G16_AC_ESM.md) / [独立自审](release1.11.0/261110_G16AC迁移/REVIEW_FINDINGS.md) / [人工核验](release1.11.0/261110_G16AC迁移/G16_AC.checklist.md) | ASS 预览刷新与 DOM 面板接线迁移、回归验证和人工核验 |
| 1.11.0 之后 | 2026-11-10 | [G09 样式域 ESM 迁移](release1.11.0/261110_G09样式域ESM/G09_ASS_STYLE_ESM.md) / [独立自审](release1.11.0/261110_G09样式域ESM/REVIEW_FINDINGS.md) / [人工核验](release1.11.0/261110_G09样式域ESM/G09样式域ESM.checklist.md) | ASS 样式与预览静态依赖、classic 接线兼容与分层验证 |
| 1.11.0 之后 | 2026-11-10 | [G11 与 G16-F ESM 迁移](release1.11.0/261110_G11与G16F迁移/G11_G16F_ESM.md) / [独立自审](release1.11.0/261110_G11与G16F迁移/REVIEW_FINDINGS.md) / [人工核验](release1.11.0/261110_G11与G16F迁移/G11_G16F.checklist.md) | 导入导出、媒体控制与 ASS 预览接线的模块迁移和回归证据 |
| 1.10.0-beta.2 之后 | 2026-11-09 | [G08-b 播放头与 PR 反馈](release1.10.0-beta.2/261109_G08B播放头与PR反馈/TEST_FEEDBACK_G08B.md) / [独立自审](release1.10.0-beta.2/261109_G08B播放头与PR反馈/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261109_G08B播放头与PR反馈/G08B反馈.checklist.md) | 旧线清理、正确 PR 分支 rebase、字词转换误选修复；播放头归因为跳转目标设置 |
| 1.10.0-beta.2 之后 | 2026-11-09 | [字词码双击播放反馈](release1.10.0-beta.2/261109_字词码双击播放/TEST_FEEDBACK_字词码双击播放.md) · [波形显示设置反馈](release1.10.0-beta.2/261109_波形显示设置/TEST_FEEDBACK_波形显示设置.md) | 两项实测与处置记录 |
| 1.10.0-beta.2 之后 | 2026-11-08 | [FCP 7 导出界面改进](release1.10.0-beta.2/261108_FCP7WebP/EXPORT_UI_IMPROVEMENTS.md) / [复核](release1.10.0-beta.2/261108_FCP7WebP/REVIEW_UI_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261108_FCP7WebP/FCP7导出改进.checklist.md) | 进度、尺寸与弹窗布局；图片导出路径选择尚未实现 |
| 1.10.0-beta.2 之后 | 2026-11-08 | [PNG/WebP 格式反馈](release1.10.0-beta.2/261108_FCP7WebP/TEST_FEEDBACK_FORMATS.md) / [可选目标软件核验](release1.10.0-beta.2/261108_FCP7WebP/PNG-WebP.checklist.md) | PNG 默认保留、显式选择 WebP、FFmpeg 检测去重并移除图片字幕 Pillow 运行时；三端 fork CI 另列结果 |
| 1.10.0-beta.2 之后 | 2026-11-08 | [FCP 7 WebP 与通用入口](release1.10.0-beta.2/261108_FCP7WebP/IMPLEMENTATION.md) / [独立复审](release1.10.0-beta.2/261108_FCP7WebP/REVIEW_FINDINGS.md) | FFmpeg 双底恢复、无损 WebP 与 PR / VEGAS 通用引导；目标软件 WebP 导入另列边界 |
| 1.10.0-beta.2 之后 | 2026-11-08 | [波形字幕快速编辑气泡](release1.10.0-beta.2/261108_波形字幕快速编辑气泡/REVIEW_FINDINGS.md) / [PR 354 复核](release1.10.0-beta.2/261108_波形字幕快速编辑气泡/PR354_REVIEW.md) / [人工核验](release1.10.0-beta.2/261108_波形字幕快速编辑气泡/PR354.checklist.md) | 原位快速编辑气泡与快捷拆分、帮助和图片尺寸改进；三轨联动与滚动定位自动化通过，人工验收待完成 |
| 1.10.0-beta.2 之后 | 2026-11-07 | [烧录导出 network 错误反馈](release1.10.0-beta.2/261107_烧录导出network错误/TEST_FEEDBACK_烧录导出.md) / [提交前自审](release1.10.0-beta.2/261107_烧录导出network错误/REVIEW_FINDINGS.md) | 条目1「network error」= 下载连接 2s socket 超时被慢盘写停顿触发断流（Chromium 原文透传）；条目2 ffmpeg stderr 无任何出口。修复：写超时提为常量 10s 且 close() 预算跟随、友好文案+i18n、failed 态 console.error errorDetails、服务端 stdout 失败诊断；自动化全绿，独立审查无 blocker/major，待人工验收 |
| 1.10.0-beta.2 之后 | 2026-11-07 | [轨道样式真实基线适配](release1.10.0-beta.2/261107_轨道样式基线适配/REVIEW_FINDINGS.md) | 样式快照回收与单句样式断言复核 |
| 1.10.0-beta.2 之后 | 2026-11-06 | [便携模式回归分析](release1.10.0-beta.2/261106_便携模式回归弃维护/回归分析.md) | 核查 #336 与 #339 的提交及存储路径；记录 file:// 测试弃维护边界、CI 证据限制与本地复验 |
| 1.10.0-beta.2 之后 | 2026-11-06 | [FCP 7 图片字幕实施与验证](release1.10.0-beta.2/261106_FCP7图片字幕/IMPLEMENTATION.md) / [独立审查](release1.10.0-beta.2/261106_FCP7图片字幕/REVIEW_FINDINGS.md) / [目标应用核验](release1.10.0-beta.2/261106_FCP7图片字幕/FCP7图片字幕.checklist.md) | 动静分段、透明渲染、多轨 XML；VEGAS 14 原生导入与像素验证通过，缺图文件选择窗口待人工确认 |
| 1.10.0-beta.2 之后 | 2026-11-06 | [G08-b 重放与验证](release1.10.0-beta.2/261106_G08字幕域ESM/G08_B_REBASE.md) / [独立自审](release1.10.0-beta.2/261106_G08字幕域ESM/REVIEW_FINDINGS.md) / [人工核验清单](release1.10.0-beta.2/261106_G08字幕域ESM/G08字幕域ESM.checklist.md) | G08-a 合入后的重放、文本预设消费边补齐与分层验证 |
| 1.10.0-beta.2 之后 | 2026-11-06 | [PR44 同步 main 独立复核](release1.10.0-beta.2/261106_PR44同步main/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261106_PR44同步main/PR44同步main.checklist.md) | 三轨、贴纸、字体、波形与 Soniox 的真实流程待核验 |
| 1.10.0-beta.2 之后 | 2026-11-06 | [main 合入 2.0dev 独立复核](release1.10.0-beta.2/261106_main合入2dev/REVIEW_FINDINGS.md) | 三轨适配、处理配置扩展保留与验收边界 |
| 1.10.0-beta.2 之后 | 2026-11-05 | [文本处理弹窗反馈](release1.10.0-beta.2/261105_文本处理弹窗/TEST_FEEDBACK_文本处理弹窗.md) / [独立复核](release1.10.0-beta.2/261105_文本处理弹窗/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261105_文本处理弹窗/文本处理弹窗.checklist.md) | 双列预览、预设导入确认、工程预填和 MASS 分组 |
| 1.10.0-beta.2 之后 | 2026-11-05 | [编辑器处理配置复审](release1.10.0-beta.2/261105_编辑器处理配置/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261105_编辑器处理配置/编辑器处理配置.checklist.md) | 有序文本处理、用户默认与工程覆盖、旧库迁移 |
| 1.10.0-beta.2 之后 | 2026-11-04 | [音频导出与提示反馈](release1.10.0-beta.2/261104_音频导出与提示/TEST_FEEDBACK_音频导出与提示.md) / [独立复核](release1.10.0-beta.2/261104_音频导出与提示/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261104_音频导出与提示/音频导出与提示.checklist.md) | 波形缓存尾部取整导致音频导出越界；调整导出时长与提示颜色，待人工界面核验 |
| 1.10.0-beta.2 之后 | 2026-11-04 | [波形提取 stderr 死锁](release1.10.0-beta.2/261104_波形提取stderr死锁/排查记录.md) | 转写卡在「正在校验和修复时间码」实为波形提取把 ffmpeg stderr 留在管道里，4 KiB 缓冲写满后与 stdout 读取互等；stderr 改落临时文件，含矩阵探针与打包版端到端复验 |
| 1.10.0-beta.2 之后 | 2026-11-04 | [寒蝉字体名脏名与预览回退](release1.10.0-beta.2/261104_寒蝉字体名脏名/TEST_FEEDBACK_寒蝉活仿楷.md) / [独立审查](release1.10.0-beta.2/261104_寒蝉字体名脏名/REVIEW_FINDINGS.md) | 第三方字体损坏的 Macintosh 中文名混进下拉与样式：扫描按 Windows 记录优先清洗，存量脏名在导出/烧录/实机画面自愈改写；实测字形、像素比对与全套自动化通过，独立审查无 blocker/major |
| 1.10.0-beta.2 之后 | 2026-11-03 | [Warma 字幕预设开发](release1.10.0-beta.2/261103_Warma字幕预设/开发记录.md) / [独立复核](release1.10.0-beta.2/261103_Warma字幕预设/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261103_Warma字幕预设/Warma字幕预设.checklist.md) | 文本处理预设与单句 ASS 样式，待真实素材核验 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [表情包 cue-left 叠加字幕轨修复](release1.10.0-beta.2/261103_表情包cue-left叠加轨/REVIEW_FINDINGS.md) | cue-left 贴放候选集加入叠加轨（主轨优先、空窗兜底）；根因在 placement 计算，含提交前自审与双向回归 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [单行双语叠加轨回归反馈与修复](release1.10.0-beta.2/261103_单行双语叠加轨回归/TEST_FEEDBACK_单行双语叠加轨.md) / [提交前自审](release1.10.0-beta.2/261103_单行双语叠加轨回归/REVIEW_FINDINGS.md) | 单行（基础）波形开双语后叠加块跳离 50% 线、字词条带压块、气泡消失；根因 `e9a4fa8e`/`fa5ae60c`，分层判定收敛 `visibility.wordTimingFullLane` + CSS 单行双语行规则，多行不变；自动化与实机探针全绿，目视验收待人工 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [Gap 播放漏音修复](release1.10.0-beta.2/261103_AI口播恢复与Gap试听/排查记录.md) / [独立自审](release1.10.0-beta.2/261103_AI口播恢复与Gap试听/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261103_AI口播恢复与Gap试听/Gap播放.checklist.md) | 音频时钟门控与暂停交接排空旧 PCM；452 项回归、6 次真实音频采样通过，独立审查放行；原片人工实听待核验，标记恢复入口另行提交 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [AI 标记恢复](release1.10.0-beta.2/261103_AI标记恢复/修复记录.md) / [独立复核](release1.10.0-beta.2/261103_AI标记恢复/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261103_AI标记恢复/AI标记恢复.checklist.md) | AI 自动移除标记的实际状态与恢复入口；独立于播放修复 PR 327 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [放大出现方向修复](release1.10.0-beta.2/261103_放大出现方向修复/POP_SCALE_DIRECTION.md) / [独立复核](release1.10.0-beta.2/261103_放大出现方向修复/REVIEW_FINDINGS.md) | `{{单句放大出现}}` 从缩小落定改为放大落定（默认 0.8 倍），放开 fromScale 0.3–10；结尾跳回实为预览补偿钳制，重叠字幕排布压小随保守边界一并修复；自动化全绿，libass 实机帧对照待人工抽查 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [缩略图开关音频禁用自审](release1.10.0-beta.2/261103_缩略图开关音频禁用/REVIEW_FINDINGS.md) / [人工核对清单](release1.10.0-beta.2/261103_缩略图开关音频禁用/缩略图开关音频禁用.checklist.md) | 「生成缩略图」hint 精简与音频输入自动禁用（保留勾选、切回恢复）；payload 语义保持勾选上报、后端探测早退补回归；自动化全绿，2 minor + 3 nit 记录在案，实机核验待完成 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [快速测试画面缓存限长自审](release1.10.0-beta.2/261103_快速测试画面缓存限长/REVIEW_FINDINGS.md) | 快速测试画面缓存只生成前 N 秒：缓存隔离、限长解码 `-t` 偏移修正（F1 major）与按需补帧边界；自动化全绿，实机长视频快速测试待人工验证 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [1.10.0 正式版发布核验](release1.10.0-beta.2/261103_1.10.0正式版发布核验/1.10.0正式版发布核验.checklist.md) | 对比 v1.9.0 合并核验 beta.1、beta.2 与未发布全部条目及发布一致性；2026-11-03 自动化全绿，人工核验与发布准备检查待维护者完成 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [副轨定位 dev 适配复核](release1.10.0-beta.2/261103_副轨定位dev适配/REVIEW_FINDINGS.md) | PR 26 独立适配、命中层序与定位测试 |
| 1.10.0-beta.2 之后 | 2026-10-30 | [轨道 v2 整合](release1.10.0-beta.2/261030_轨道v2整合/整合记录.md) / [人工核验](release1.10.0-beta.2/261030_轨道v2整合/轨道v2.checklist.md) / [翻译补丁自审](release1.10.0-beta.2/261030_轨道v2整合/REVIEW_FINDINGS.md) | v2、CueRef、单副轨和显式另存保护；保留 Draft 与后续设计边界 |
| 2.0dev；1.10.0-beta.2 之后 | 2026-10-30 | [#40 说话人体验核验](release1.10.0-beta.2/261030_说话人体验/说话人体验.checklist.md) | 基于 #15，身份管理、九色、ASR、三轨筛选与姓名导出；人工待验 |
| 1.10.0-beta.2 之后 | 2026-10-29 | [PR239 合并准备与复核](release1.10.0-beta.2/261029_PR239合并准备/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261029_PR239合并准备/PR239合并准备.checklist.md) | 按维护者补丁落地 v1.5，整合最新 2.0dev，补齐 ESM 测试装配与副轨说话人规则 |
| 1.10.0-beta.2 之后 | 2026-11-03 | [身份核心 dev 适配复核](release1.10.0-beta.2/261103_身份核心dev适配/REVIEW_FINDINGS.md) | PR 15 与轨道分组保护及旧工程迁移 |
| 1.10.0-beta.2 之后 | 2026-10-29 | [CI 选测试点独立复核](release1.10.0-beta.2/261029_CI选测试点/REVIEW_FINDINGS.md) | 文档和网站按影响选测，记录生成路径、必需门禁及预览评论边界 |
| 1.10.0-beta.2 之后 | 2026-10-28 | [PR239 格式标识改名与复核](release1.10.0-beta.2/261028_PR239格式标识/REVIEW_FINDINGS.md) | 独立组标识 v1.5、v2 保留边界与验证证据 |
| 1.10.0-beta.2 之后 | 2026-10-28 | [PR239 与 PR312 组合](release1.10.0-beta.2/261028_PR239轨道读取组合/整合记录.md) / [人工核验](release1.10.0-beta.2/261028_PR239轨道读取组合/轨道读取组合.checklist.md) | 保留 v1 基线，审阅 v2 保存、跨轨组与读取层组合 |
| 1.10.0-beta.2 之后 | 2026-10-28 | [PR312 远端修复覆盖复核](release1.10.0-beta.2/261028_远端CI复核/复核记录.md) / [独立自审](release1.10.0-beta.2/261028_远端CI复核/REVIEW_FINDINGS.md) | reset 对齐 48501e62；核对四个提交净变化与两处 CI 契约缺口 |
| 1.10.0-beta.2 之后 | 2026-10-27 | [轨道读取 ESM 适配](release1.10.0-beta.2/261027_轨道读取ESM适配/修复记录.md) / [独立自审](release1.10.0-beta.2/261027_轨道读取ESM适配/REVIEW_FINDINGS.md) | 合并新 2.0dev 后的测试装配修复，golden 保持原值 |
| 1.10.0-beta.1 之后 | 2026-10-27 | [轨道统一读取 P0/P1](release1.10.0-beta.1/261027_轨道统一读取/交付报告.md) / [核验清单](release1.10.0-beta.1/261027_轨道统一读取/轨道统一读取.checklist.md) | v1 golden、只读 adapter、差异与验证边界 |
| 1.10.0-beta.2 之后 | 2026-10-26 | [本地模型目录误判修复](release1.10.0-beta.2/261026_本地模型目录误判/本地模型目录误判修复.checklist.md) / [独立复核](release1.10.0-beta.2/261026_本地模型目录误判/REVIEW_FINDINGS.md) | 运行时根目录误判为已安装、切换模型串写 localModelPaths 两类修复；仓库根选择解析到可用修订层；新增清除自定义目录自救按钮，自动化与独立复核通过待人工验收 |
| 1.10.0-beta.2 之后 | 2026-10-26 | [对齐模型联网反馈](release1.10.0-beta.2/261026_对齐模型联网/TEST_FEEDBACK_对齐模型联网.md) | 加载路径离线核实与 HF-first 准备路径溯源；下载源顺序改进待拍板 |
| 1.10.0-beta.2 之后 | 2026-10-25 | [PR239 同步 main](release1.10.0-beta.2/261025_PR239同步main/整合记录.md) / [独立审阅](release1.10.0-beta.2/261025_PR239同步main/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.2/261025_PR239同步main/PR239同步.checklist.md) | ESM 领域迁移与稳定组、完整保存检查点组合；保持 Draft 与 2.0dev |
| 1.10.0-beta.2 之后 | 2026-10-24 | [G10 状态域 ESM 修复与复核](release1.10.0-beta.2/261024_G10状态域ESM/REVIEW_FINDINGS.md) / [首轮反馈](release1.10.0-beta.1/261024_G10状态域ESM/TEST_FEEDBACK_G10.md) / [人工核对清单](release1.10.0-beta.2/261024_G10状态域ESM/G10状态域ESM.checklist.md) | rebase 后修复工程加载作用域错误，更新 ESM VM 测试装载并复验 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [测试反馈](release1.10.0-beta.1/261023_测试反馈/TEST_FEEDBACK_测试反馈.md) / [字词时间码切换白屏排查](release1.10.0-beta.1/261023_测试反馈/TEST_FEEDBACK_测试反馈-investigation-字词时间码切换白屏.md) / [人工核验](release1.10.0-beta.1/261023_测试反馈/261023测试反馈.checklist.md) | 分项反馈、调查和人工状态见原文 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [编辑器显示与像素组合验证](release1.10.0-beta.1/261023_编辑器显示与像素验证/验证记录.md) / [独立复核](release1.10.0-beta.1/261023_编辑器显示与像素验证/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.1/261023_编辑器显示与像素验证/编辑器显示.checklist.md) | 斜体字形、真实像素准备复用与动态双语提示；最新 main 组合和旧红新绿 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [测试夹具组合验证](release1.10.0-beta.1/261023_测试夹具组合/验证记录.md) / [独立复核](release1.10.0-beta.1/261023_测试夹具组合/REVIEW_FINDINGS.md) / [核验清单](release1.10.0-beta.1/261023_测试夹具组合/测试基础设施.checklist.md) | H/L/C 组合、Windows 同一完整报告承接；真实符号链接与 Launcher 浏览器验收分别记录 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [服务生命周期夹具复核](release1.10.0-beta.1/261023_服务生命周期夹具/REVIEW_FINDINGS.md) | Windows supervisor/application 环境隔离、合成期限与实际默认期限分开、进程树/端口/旁观进程断言保留 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [媒体缓存夹具分层复核](release1.10.0-beta.1/261023_缓存夹具分层/REVIEW_FINDINGS.md) | 缩略图假源与真实持久化分层、取消回收、冻结 REAPER 解析与独立真实生成；Windows 符号链接权限验收待完成 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [叠加轨 ESM 门面摘除](release1.10.0-beta.1/261023_叠加轨ESM/叠加轨ESM门面摘除.checklist.md) | overlay-track 纯模块 + 24 调用者转 init，函数转发门面与 bridges 删除；自动化全绿，人工核验待完成 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [媒体分层与可信报告](release1.10.0-beta.1/261023_媒体分层与可信报告/验证记录.md) / [整合复核](release1.10.0-beta.1/261023_媒体分层与可信报告/REVIEW_FINDINGS.md) | Q1 required/JSON/完整日志及真实 FFprobe 保存备份边界；类级 skip 串并行一致性 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [波形交互稳定修复](release1.10.0-beta.1/261023_波形交互稳定/修复记录.md) / [整合复核](release1.10.0-beta.1/261023_波形交互稳定/REVIEW_FINDINGS.md) | 同高度缩略图通知保留波形行、真实高度变化保滚动锚点；删除回归保留自动保存隔离 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [ASS 像素核验准备复用](release1.10.0-beta.1/261023_ASS像素核验复用/验证记录.md) | 原两画布、原断言不变；真实七时点像素等价与 FFmpeg 启动减少 |
| 1.10.0-beta.1 之后 | 2026-10-23 | [ASS 斜体字形边缘修复](release1.10.0-beta.1/261023_ASS斜体边缘/修复记录.md) | 大字号外伸笔画保留完整位图；原 libass oracle 与旧红新绿像素回归 |
| 1.10.0-beta.1 之后 | 2026-10-22 | [统一字幕轨道开发与验证](release1.10.0-beta.1/261022_统一字幕轨道/开发与验证.md) / [人工核验](release1.10.0-beta.1/261022_统一字幕轨道/统一字幕轨道.checklist.md) | 历史 tracks[] / v3 草案（现行目标为 v2），旧格式迁移和三轨消费统一 |
| 1.10.0-beta.1 之后 | 2026-10-22 | [PR239 对齐 2.0dev](release1.10.0-beta.1/261022_PR239开发分支/整合记录.md) / [人工核验](release1.10.0-beta.1/261022_PR239开发分支/PR239开发分支.checklist.md) | 最新 main 合成、完整保存检查点与包装路径，保持 Draft |
| 1.10.0-beta.1 之后 | 2026-10-22 | [Launcher ESM 迁移 L00 基线](release1.10.0-beta.1/261022_Launcher_ESM_L00/BASELINE.md) | 20 个 JS 台账、上游 PR 核对与页面加载契约 |
| 1.10.0-beta.1 之后 | 2026-10-22 | [main e2e 回归修复提交前自审](release1.10.0-beta.1/261022_main_e2e回归修复/REVIEW_FINDINGS.md) / [人工核验](release1.10.0-beta.1/261022_main_e2e回归修复/字体与本地媒体.checklist.md) | 双审查者 Greptile 式自审：绿幕修复的 player 快照缺陷真修、AssetsV2/TTC 测试补覆盖，含双向验证与遗留说明；实机核验待完成 |
| 1.10.0-beta.1 之后 | 2026-10-22 | [证书与工具链安全修复](release1.10.0-beta.1/261022_证书与工具链安全/SECURITY.md) | certifi、pip 引导、Node/uv 与 hf-xet TLS 缓解及安装包验证 |
| 1.10.0-beta.1 之后 | 2026-10-22 | [MASS 弱化与斜体复审](release1.10.0-beta.1/261022_MASS语法复审/MASS弱化与斜体.checklist.md) | 符号禁用、拆分、斜体动画组合修复与人工核验边界 |
| 1.10.0-beta.1 之后 | 2026-10-21 | [官网改版人工核验](release1.10.0-beta.1/261021_官网改版/官网改版.checklist.md) | 中英文纸感首页、可控功能展示与连续更新页；审美、真机和跨浏览器待确认 |
| 1.10.0-beta.1 之后 | 2026-10-21 | [ASS 字体名兼容审阅](release1.10.0-beta.1/261021_ASS字体中文名/TEST_FEEDBACK_ASS字体中文名.md) / [人工核验](release1.10.0-beta.1/261021_ASS字体中文名/ASS字体名归一化.checklist.md) | 字体别名归一化、字重保留与预览/烧录/导出一致性 |
| 1.10.0-beta.1 之后 | 2026-10-21 | [工程音量与响度方案及验证](release1.10.0-beta.1/261021_工程音量与响度/设计与验证.md) / [反馈修复](release1.10.0-beta.1/261021_工程音量与响度/TEST_FEEDBACK_工程音量.md) / [人工核验](release1.10.0-beta.1/261021_工程音量与响度/工程音量.checklist.md) | 固定增益、标准测量、预览与烧录共用；浮窗及自定义参考反馈修复，草案 PR，人工验收待完成 |
| 1.10.0-beta.1 之后 | 2026-10-21 | [纯文本编辑拆句字词码与搜索光标](release1.10.0-beta.1/261021_纯文本编辑拆句字词码/TEST_FEEDBACK_纯文本编辑拆句字词码.md) | items 与文字空白/标点漂移导致拆句全估算的宽容对齐修复；搜索定位焦点与 F3 续跳 |
| 1.10.0-beta.1 之后 | 2026-10-21 | [口播整理与字幕动画整合核验](release1.10.0-beta.1/261021_四PR整合/四PR整合.checklist.md) | PR274/266 中英文删除保护、PR275/277 叠加字幕定位与 pop 组合审查及人工边界 |
| 1.10.0-beta.1 之后 | 2026-10-21 | [Launcher 最近工程审阅](release1.10.0-beta.1/261021_Launcher最近工程/审阅记录.md) / [人工核验](release1.10.0-beta.1/261021_Launcher最近工程/最近工程.checklist.md) | PR278 修复、Greptile 与 Windows 检查；PR235 双历史和桥遮蔽接入要求 |
| 1.10.0-beta.1 之后 | 2026-10-21 | [表情包区间与实际画面图层](release1.10.0-beta.1/261021_表情包区间与实际画面图层/表情包区间与实际画面.checklist.md) / [集成复核](release1.10.0-beta.1/261021_表情包区间与实际画面图层/REVIEW_FINDINGS.md) | 多句绑定与旧工程启动区间修复；ASS 实际画面表情包图层、目录刷新与原尺寸几何 |
| 1.9.0-beta.3 之后 | 2026-10-20 | [单句放大出现](release1.9.0-beta.3/261020_每句放大出现/SENTENCE_POP_IN.md) | 句级 `{{文字}}` 放大出现动画：标记解析、两段式 `\t` 导出、预览插值与 fad/pop 参数解耦 |
| 1.9.0 之后 | 2026-10-20 | [口播整理协议修复](release1.9.0/261020_口播整理协议修复/修复记录.md) / [人工核验](release1.9.0/261020_口播整理协议修复/口播整理.checklist.md) | 英文词项空格、只读上下文与真实模型验证 |
| 1.9.0 之后 | 2026-10-20 | [1.10.0-beta.1 发布人工核验](release1.9.0/261020_1.10.0-beta.1发布核验/1.10.0-beta.1发布核验.checklist.md) | 等待维护者安装 beta 并验证烧录、Launcher 与字幕工作流；正式版须等核验完成 |
| 1.9.0 之后 | 2026-10-20 | [根目录整理](release1.9.0/261020_根目录整理/根目录整理.md)、[第二阶段](release1.9.0/261020_根目录整理/第二阶段.md) | 文档、打包与测试配置归位；转写入口模块化与独立 Runtime 适配 |
| 1.9.0 之后 | 2026-10-20 | [后处理供应商验证门槛修复](release1.9.0/261020_后处理供应商验证门槛/修复记录.md) / [人工核验](release1.9.0/261020_后处理供应商验证门槛/后处理供应商验证.checklist.md) | 供应商绑定、取消生命周期、异步乱序与演示状态回归 |
| 1.9.0 之后 | 2026-10-20 | [文稿对齐 FFmpeg 与设置入口](release1.9.0/261020_AlignFFmpeg/TEST_FEEDBACK.md) / [人工核验](release1.9.0/261020_AlignFFmpeg/AlignFFmpeg.checklist.md) | Windows 同名模块误选修复；快捷设置与真实模型推理边界 |
| 1.9.0 之后 | 2026-10-19 | [PR267 工程烧录颜色引用](release1.9.0/261019_PR267颜色引用/修复记录.md) | 空字幕过滤后的原始颜色索引、导出与烧录目标回归 |
| 1.9.0 之后 | 2026-10-20 | [PR239 主线整合与工程烧录兼容](release1.9.0/261020_PR239整合/整合记录.md) | 保存与切换协议整合、关联 open PR 边界、v2 ASS 适配及合并前工程文件设计确认 |
| 1.9.0-beta.3 之后 | 2026-10-18 | [编辑器帮助与 SRT 烧录核验](release1.9.0-beta.3/261018_编辑器帮助与SRT烧录/编辑器帮助与SRT烧录.checklist.md) | 精简帮助、名称统一、SRT 样式烧录与包裹边界；自动化与人工验收分开记录 |
| 1.9.0-beta.3 之后 | 2026-10-18 | [正式版本更新管线实施](release1.9.0-beta.3/261018_正式版更新管线/IMPLEMENTATION.md) / [核对清单](release1.9.0-beta.3/261018_正式版更新管线/RELEASE_PIPELINE.checklist.md) | 正式版归档、官网、资源共用、JSON 与发布联动；真实 CI / 部署待验收 |
| 1.9.0-beta.3 之后 | 2026-10-18 | [PR246 主线整合](release1.9.0-beta.3/261018_PR246主线整合/整合记录.md) | 五处冲突的组合策略、独立复查与组合回归 |
| 1.9.0-beta.2 之后 | 2026-10-18 | [PR246 同页切换失效](release1.9.0-beta.2/261018_PR246切换失效/修复记录.md) | 最小协议、模块范围与分层回归证据 |
| 1.9.0-beta.3 之后 | 2026-10-18 | [PR 265 样式库与去空隙导出核验](release1.9.0-beta.3/261018_样式库与去空隙导出/样式库与去空隙导出.checklist.md) | 历史 ASS 字节基线、颜色去空隙过滤、英文重置确认与分层验证 |
| 1.9.0-beta.3 之后 | 2026-10-17 | [表情包烧录基础管线](release1.9.0-beta.3/261017_表情包烧录/TASK.md) · [两种显示方案研究](release1.9.0-beta.3/261017_表情包烧录/STICKER_DISPLAY_MODES.md) | overlay 与 ass 同滤镜图一次性编码；固定位置与字幕首字左侧两方案均已实现（预览层跟随字幕留后续） |
| 1.9.0-beta.3 之后 | 2026-10-17 | [绿幕视频导出核验](release1.9.0-beta.3/261017_绿幕视频导出/绿幕视频导出.checklist.md) | 编辑器音视频绿幕入口、全局偏好与 Launcher 可选音轨 |
| 1.9.0-beta.3 之后 | 2026-10-17 | [MASS 拆分/合并符号修复](release1.9.0-beta.3/261017_MASS拆分合并符号/修复记录.md) / [人工核验](release1.9.0-beta.3/261017_MASS拆分合并符号/MASS拆分合并.checklist.md) | 单词型合并折叠符号对、渐进拆分左半句补全、整句壳与行内标记区分；含预览与提交一致性补验 |
| 1.9.0-beta.3 之后 | 2026-10-17 | [翻译工程双轨修复](release1.9.0-beta.3/261017_翻译工程双轨/修复记录.md) / [人工清单](release1.9.0-beta.3/261017_翻译工程双轨/翻译工程双轨.checklist.md) | 中间与最终 MOSP 保留可编辑双轨，SRT 独立合并，核对下载兼容与完整套件异常边界 |
| 1.9.0-beta.2 之后 | 2026-10-17 | [翻译语言判定与开关](release1.9.0-beta.2/261017_翻译语言判定/修复记录.md) / [人工核验](release1.9.0-beta.2/261017_翻译语言判定/翻译语言判定.checklist.md) | PR 260 已合并，beta.3 Windows 发布完成；Greptile 非阻塞测试建议与平台构建边界 |
| 1.9.0-beta.2 之后 | 2026-10-16 | [PR 241 正确性复审与修复](release1.9.0-beta.2/261016_PR241正确性复审/修复与验证.md) / [人工清单](release1.9.0-beta.2/261016_PR241正确性复审/PR241正确性.checklist.md) | 三项阻塞、open PR 避让、真实媒体与绑定/诊断修复、主线组合边界 |
| 1.9.0-beta.2 之后 | 2026-10-16 | [PR239 主线同步与编辑视图保存](release1.9.0-beta.2/261016_PR239上游同步/兼容记录.md) | PR242/243 与工程内容检查点、双端校验、组合回归及补充人工检查单 |
| 1.9.0-beta.2 之后 | 2026-10-16 | [PR #243 合入顺序与兼容交接](release1.9.0-beta.2/261015_测试反馈修复/协调记录.md) | PR 243先合入；PR 239承接2.0保存模型适配，保留人工未确认边界 |
| 1.9.0-beta.2 之后 | 2026-10-16 | [PR #242 视频预览复审](release1.9.0-beta.2/261016_PR242复审/PR242_视频预览复审.checklist.md) | 旧问题核验、暂停重试边界修复、独立环境与人工体验核对 |
| 1.9.0-beta.2 之后 | 2026-10-16 | [主字幕单句缩放](release1.9.0-beta.2/ASS_CUE_SCALE.md) · [核对清单](release1.9.0-beta.2/ASS_CUE_SCALE.checklist.md) | 单句缩放设计、实现、分层验证与 PR 跟进 |
| 1.9.0-beta.2 之后 | 2026-10-16 | [本地自然断句记录](release1.9.0-beta.2/261016_本地自然断句/任务记录.md) · [核查清单](release1.9.0-beta.2/261016_本地自然断句/本地自然断句.checklist.md) | 单句上限的数字单位保护、短尾重平衡与同批模拟语料对比 |
| 1.9.0-beta.2 之后 | 2026-10-16 | [PR #233 脏录音审查回归修复](release1.9.0-beta.2/261016_脏录音审查回归修复/修复记录.md) | 补码选轨、媒体路径、原始 ASR 预检与人工核查页 |
| 1.9.0-beta.1 之后 | 2026-10-15 | [编辑器「烧录视频」功能实现](release1.9.0-beta.1/261015_编辑器烧录视频/EDITOR_BURN_VIDEO.md) / [人工核验](release1.9.0-beta.1/261015_编辑器烧录视频/EDITOR_BURN_VIDEO.checklist.md) | 完整源视频与去空隙两个烧录入口、服务端任务契约与验证 |
| 1.9.0-beta.2 之后 | 2026-10-15 | [Issue #237 主修复人工核验](release1.9.0-beta.2/261015_测试反馈修复/ISSUE237_MAIN.checklist.md) | PR 243的29项人工核验源清单，自动化与人工验收分开记录 |
| 1.9.0-beta.2 之后 | 2026-10-15 | [去空隙视频安全边界与诊断成本](release1.9.0-beta.2/261015_去空隙视频/验证记录.md) · [人工核验](release1.9.0-beta.2/261015_去空隙视频/ISSUE237_MEDIA.checklist.md) | IDR 入口、实际删减结果、资源测量与未覆盖媒体边界 |
| 1.9.0-beta.1 之后 | 2026-10-15 | [PR #231 定位与震动返工](release1.9.0-beta.1/ASS_POSITION_REWORK.md) | 反馈账本、分层验证及重写历史后的内容重放 |
| 1.9.0-beta.1 之后 | 2026-10-15 | [工程媒体关联修复](release1.9.0-beta.1/261015_工程媒体关联/修复记录.md) | 路径设计、Greptile/打包修复、验证与黑屏调查边界 |
| 1.9.0-beta.1 之后 | 2026-10-15 | [导出菜单、关闭焦点与测试增补](release1.9.0-beta.1/261015_导出菜单与关闭焦点/增补记录.md) | OTIO 留白、Esc/空格、测试隔离与 Tauri 退役 |
| 1.9.0-beta.1 之后 | 2026-10-15 | [v1.9.0-beta.1 测试反馈与处理记录](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1.md) | 30 项实测反馈账本，含 9 份调查报告；已汇总为 Issue #237 |
| 1.9.0-beta.2 之后 | 2026-10-15 | [视频缩略图相关反馈与处理记录](release1.9.0-beta.2/261015_视频缩略图相关/TEST_FEEDBACK_视频缩略图.md) | 画面带主题独立分账：显示性能问答、实时补间开关、生成速度优化与 Launcher 开关 |
| unversioned | 2026-10-14 | [Launcher 现代化改版实施记录](unversioned/2026-10-14/LAUNCHER_REDESIGN_IMPLEMENTATION.md) | 分阶段实施账本、测试约束与验证记录 |
| unversioned | 2026-10-11 | [AI 口播整理编辑稿改造](unversioned/2026-10-11/AI_CLEANUP_RC.md) | 模型编辑稿、固定转换与删除恢复的实现和验证 |
| unversioned | 2026-10-11 | [AI 重新断句改进记录](unversioned/2026-10-11/AI_RESEGMENT.md) | 字数上限、复杂用例复测及主分支整合证据 |
| unversioned | 2026-10-11 | [Agent 长周期修复的踩坑记录：e2e 像素验证体系与语义撤回](unversioned/2026-10-11/agent-e2e-pitfalls.md) | PR #225 撤回 #205 语义后，e2e 像素断言体系的适配坑与规避方法 |
| unversioned | 2026-10-11 | [261011 再次反馈处理记录](unversioned/2026-10-11/feedback/%E5%A4%84%E7%90%86%E8%AE%B0%E5%BD%95.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-11 | [MAW 2.0 新版本核对](unversioned/2026-10-11/feedback/MAW%202.0%20%E6%96%B0%E7%89%88%E6%9C%AC%E6%A0%B8%E5%AF%B9.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-11 | [PR #207: visibility-first ASS subtitle stacking](unversioned/2026-10-11/PR205_ANCHOR_REVIEW_20261011.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-11 | [PR #218 编辑器与 Launcher 反馈收尾](unversioned/2026-10-11/TEST_FEEDBACK_WORD_TIMING_LAYOUT.md) | 保留原始结论、统计和验证范围 |
| unversioned | 2026-10-11 | [PR #211 媒体重组修复与音频导出](unversioned/2026-10-11/PR211_MEDIA_EXPORT_FIXES.md) | 保留原始结论、统计和验证范围 |
| unversioned | 2026-10-11 | [PR #208 Launcher 空结果与音轨诊断](unversioned/2026-10-11/PR208_AUDIO_DIAGNOSTICS_20261011.md) | 保留当前方案、历史方案和各轮验证范围 |
| unversioned | 2026-10-11 | [MAW20 PR-D 可靠字词局部 AI 移除](unversioned/2026-10-11/maw20-gap/MAW20_GAP_D.md) | 保留协议范围、合成验证与真实模型验收边界 |
| unversioned | 2026-10-11 | [PR #223 编辑器反馈实施记录](unversioned/2026-10-11/PR223_EDITOR_FEEDBACK.md) | 保留 PR 原始开发与当时验证边界；后续审阅见开放 PR 计划 |
| unversioned | 2026-10-11 | [MAW20 PR-C 去空隙视频后台任务](unversioned/2026-10-11/maw20-gap/MAW20_GAP_C.md) | 保留原始结论、统计和验证范围 |
| unversioned | 2026-10-11 | [MAW20 PR-B 普通文稿匹配取消](unversioned/2026-10-11/maw20-gap/MAW20_GAP_B.md) | 保留原始结论、统计和验证范围 |
| unversioned | 2026-10-11 | [MAW20 PR-A 视频导出绑定时序](unversioned/2026-10-11/maw20-gap/MAW20_GAP_A.md) | 保留原始结论、统计和验证范围 |
| unversioned | 2026-10-11 | [MAW20 缺口机动独立审查](unversioned/2026-10-11/maw20-gap/MAW20_GAP_Q.md) | 保留原始审查范围与独立验证边界 |
| unversioned | 2026-10-10 | [Launcher.js 拆分重构（第一阶段）](unversioned/2026-10-10/REFACTOR_LAUNCHER_SPLIT.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-09 | [Verification 核对工具调整（2026-10-09）](unversioned/2026-10-09/TEST_FEEDBACK_VERIFICATION_TOOL.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-09 | [设置页改进记录（2026-10-09）](unversioned/2026-10-09/TEST_FEEDBACK_SETTINGS_20261009.md) | 保留原始结论与验证范围 |
| 1.8.0-beta.1 → 当时 main | 2026-10-09 | [185 后续补充内容核查（2026-10-09）](1.8.0-beta.1/2026-10-09/first-verification/data/issue185-followup.md) | 附件源数据 |
| 1.8.0-beta.1 → 当时 main | 2026-10-09 | [提交清单与分组方案（v1.8.0-beta.1..HEAD，共 28 提交 + 1 merge）](1.8.0-beta.1/2026-10-09/first-verification/data/commits.md) | 附件源数据 |
| 1.8.0-beta.1 → 当时 main | 2026-10-09 | [当前 HEAD（9b7e62b8）自动化基线 — 2026-10-09 实测](1.8.0-beta.1/2026-10-09/first-verification/data/baseline.md) | 附件源数据 |
| 1.8.0-beta.1 → 当时 main | 2026-10-09 | [MAW 发布核查清单生成任务（2026-10-09）](1.8.0-beta.1/2026-10-09/first-verification/README.md) | 保留原始结论与验证范围 |
| 1.8.0-beta.1 | 2026-10-09 | [maw-verification-v1.8.0b1-to-main.html](1.8.0-beta.1/2026-10-09/first-verification/maw-verification-v1.8.0b1-to-main.html) | 共享报告；源材料在同目录 |
| unversioned | 2026-10-08 | [ESM 迁移后的上游 PR 合并预演](unversioned/2026-10-08/esm-research/ESM_UPSTREAM_MERGE_REHEARSAL.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-08 | [上游 PR → ESM fork：复现与处理手册](unversioned/2026-10-08/esm-research/ESM_UPSTREAM_MERGE_PLAYBOOK.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-08 | [ESM 机械迁移调研结果](unversioned/2026-10-08/esm-research/ESM_MECHANICAL_RESEARCH_REPORT.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-08 | [ESM 契约迁移与红绿实验](unversioned/2026-10-08/esm-research/ESM_CONTRACT_MIGRATION.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-08 | [174 文稿驱动对齐开发记录](unversioned/2026-10-08/FEATURE_SCRIPT_ALIGNMENT_174.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-08 | [部分 ESM 迁移的上游交接与冲突处理](unversioned/2026-10-08/ESM_UPSTREAM_PRODUCTION.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-07 | [字幕拖动性能量化研究（5000 条工程）](unversioned/2026-10-07/PERF_CUE_DRAG_RESEARCH.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-04 | [PR #170 评论修复（2026-10-04）](unversioned/2026-10-04/TEST_FEEDBACK_PR170_COMMENTS.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-04 | [AI 整理复查与标记批量管理（2026-10-04）](unversioned/2026-10-04/TEST_FEEDBACK_AI_CLEANUP_REVIEW.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-04 | [近期更新整体审查（2026-10-04）](unversioned/2026-10-04/REVIEW_RECENT_WORKFLOW.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-02 | [PR #166 审查报告（2026-10-02）](unversioned/2026-10-02/PR_REVIEW_166.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-02 | [PR #165 审查报告（2026-10-02）](unversioned/2026-10-02/PR_REVIEW_165.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-01 | [文档重构记录（2026-10-01）](unversioned/2026-10-01/%E6%96%87%E6%A1%A3%E9%87%8D%E6%9E%84%E8%AE%B0%E5%BD%95.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-01 | [双语 SRT 导出反馈（2026-10-01）](unversioned/2026-10-01/TEST_FEEDBACK_BILINGUAL_EXPORT.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-01 | [ASS 界面反馈（2026-10-01）](unversioned/2026-10-01/TEST_FEEDBACK_ASS_UI.md) | 保留原始结论与验证范围 |
| unversioned | 2026-10-01 | [ASS 预览一致性反馈（2026-10-01）](unversioned/2026-10-01/TEST_FEEDBACK_ASS_PREVIEW_FIDELITY.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-30 | [ASS 样式库与字幕模式反馈记录](unversioned/2026-09-30/TEST_FEEDBACK_ASS_STYLE.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-28 | [调研简报：MAWE 编辑器前端 ESM 化能否机械化完成](unversioned/2026-09-28/esm-research/ESM_MECHANICAL_RESEARCH_BRIEF.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-26 | [MAWE 职责拆分与宿主边界进度](unversioned/2026-09-26/MAWE%20%E8%81%8C%E8%B4%A3%E6%8B%86%E5%88%86%E4%B8%8E%E5%AE%BF%E4%B8%BB%E8%BE%B9%E7%95%8C%E8%BF%9B%E5%BA%A6.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-26 | [MAWE 状态与命令重构进度](unversioned/2026-09-26/MAWE%20%E7%8A%B6%E6%80%81%E4%B8%8E%E5%91%BD%E4%BB%A4%E9%87%8D%E6%9E%84%E8%BF%9B%E5%BA%A6.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-16 | [全量 E2E 基线失败排查记录](unversioned/2026-09-16/TEST_FEEDBACK_E2E_MAIN.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-10 | [MAWE 编辑器模块化拆分台账](unversioned/2026-09-10/MAWE%20%E7%BC%96%E8%BE%91%E5%99%A8%E6%A8%A1%E5%9D%97%E5%8C%96%E6%8B%86%E5%88%86%E5%8F%B0%E8%B4%A6.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-07 | [Parakeet TDT 日文模型接入调研](unversioned/2026-09-07/Parakeet%20TDT%20%E6%97%A5%E6%96%87%E6%A8%A1%E5%9E%8B%E6%8E%A5%E5%85%A5%E8%B0%83%E7%A0%94.md) | 保留原始结论与验证范围 |
| unversioned | 2026-09-04 | [时间基准、帧吸附与时间码显示](unversioned/2026-09-04/TEST_FEEDBACK_TIMEBASE.md) | 保留原始结论与验证范围 |
| unversioned | 2026-08-27 | [断句/标点符号配置统一化（工具箱 → ⚙️ 设置共享配置）](unversioned/2026-08-27/TEST_FEEDBACK_PUNCT_SETTINGS.md) | 保留原始结论与验证范围 |
| unversioned | 2026-08-27 | [本地引擎分段整理失效反馈记录（MOSS / 共享层）](unversioned/2026-08-27/TEST_FEEDBACK_MOSS.md) | 保留原始结论与验证范围 |
| unversioned | 2026-08-20 | [PR #56 审核报告](unversioned/2026-08-20/PR56_REVIEW.md) | 保留原始结论与验证范围 |
| unversioned | 2026-08-13 | [MAWE 前端重构基线](unversioned/2026-08-13/MAWE%20%E5%89%8D%E7%AB%AF%E9%87%8D%E6%9E%84%E5%9F%BA%E7%BA%BF.md) | 保留原始结论与验证范围 |
| unversioned | 2026-08-03 | [Qwen-Audio Filetrans 开发计划](unversioned/2026-08-03/Qwen-Audio-Filetrans%20%E5%BC%80%E5%8F%91%E8%AE%A1%E5%88%92.md) | 保留原始结论与验证范围 |
| unversioned | 2026-08-03 | [MAW 1.2 本地模型 Launcher 开发记录](unversioned/2026-08-03/MAW%201.2%20%E6%9C%AC%E5%9C%B0%E6%A8%A1%E5%9E%8B%20Launcher%20%E5%BC%80%E5%8F%91%E8%AE%B0%E5%BD%95.md) | 保留原始结论与验证范围 |
| unversioned | 2026-07-28 | [ASR 供应商调研：Fun-ASR 与豆包大模型录音文件识别](unversioned/2026-07-28/ASR_PROVIDER_RESEARCH.md) | 保留原始结论与验证范围 |
| 1.1.0 | 2026-07-27 | [MAW 1.1 开发追踪](1.1.0/2026-07-27/MAW%201.1%20%E5%BC%80%E5%8F%91%E8%BF%BD%E8%B8%AA.md) | 正文明确版本目标为 1.1.0；保留原始结论与验证范围 |
| unversioned | undated | [符号级合并重放工作流](unversioned/undated/%E7%AC%A6%E5%8F%B7%E7%BA%A7%E5%90%88%E5%B9%B6%E9%87%8D%E6%94%BE%E5%B7%A5%E4%BD%9C%E6%B5%81.md) | 保留原始结论与验证范围 |
| unversioned | undated | [入口与层次](unversioned/undated/editor-settings-report/editor-settings.md) | 保留原始结论与验证范围 |
| unversioned | undated | [翻译段本地化（波 1 增补）实施记录](unversioned/undated/TEST_FEEDBACK_TRANSLATE_LOCALIZE.md) | 保留原始结论与验证范围 |
| unversioned | undated | [RTF 文件名撤销 + 组合标记本地化 波 5 实施记录](unversioned/undated/TEST_FEEDBACK_RTF_UNDO_MARKERS.md) | 保留原始结论与验证范围 |
| unversioned | undated | [输出文件名开关 + RTF 标签 实施记录](unversioned/undated/TEST_FEEDBACK_RTF_TAG.md) | 保留原始结论与验证范围 |
| unversioned | undated | [TEST_FEEDBACK — PR #180 Review（Canvas 预览）](unversioned/undated/TEST_FEEDBACK_PR180.md) | 保留原始结论与验证范围 |
| unversioned | undated | [PR #150 审查修复记录](unversioned/undated/TEST_FEEDBACK_PR150.md) | 保留原始结论与验证范围 |
| unversioned | undated | [Launcher 文件输出设置 + RTF 重命名 波 2 实施记录](unversioned/undated/TEST_FEEDBACK_OUTPUT_DIR_WAVE2.md) | 保留原始结论与验证范围 |
| unversioned | undated | [新建工程与空白编辑器导入处理记录](unversioned/undated/TEST_FEEDBACK_NEW_PROJECT.md) | 保留原始结论与验证范围 |
| unversioned | undated | [TEST_FEEDBACK_MARKERS_UX](unversioned/undated/TEST_FEEDBACK_MARKERS_UX.md) | 保留原始结论与验证范围 |
| unversioned | undated | [macOS 单元测试环境失败修复记录](unversioned/undated/TEST_FEEDBACK_MACOS_UNIT_TESTS.md) | 保留原始结论与验证范围 |
| unversioned | undated | [Launcher 与 Editor 布局反馈记录](unversioned/undated/TEST_FEEDBACK_LAYOUT.md) | 保留原始结论与验证范围 |
| unversioned | undated | [静音空隙 Gap 功能反馈与处理记录](unversioned/undated/TEST_FEEDBACK_GAP.md) | 保留原始结论与验证范围 |
| unversioned | undated | [干净 HEAD 复现的 e2e 失败清单（triage 与修复）](unversioned/undated/TEST_FEEDBACK_E2E_DRIFT.md) | 保留原始结论与验证范围 |
| unversioned | undated | [音轨选择反馈](unversioned/undated/TEST_FEEDBACK_AUDIO_TRACKS.md) | 保留原始结论与验证范围 |
| unversioned | undated | [ASR 识别预设管理：UI 反馈与整理记录](unversioned/undated/TEST_FEEDBACK_ASR_PRESET_MANAGER.md) | 保留原始结论与验证范围 |
| unversioned | undated | [文稿录制对齐 MVP 反馈记录](unversioned/undated/TEST_FEEDBACK_ALIGN_MVP.md) | 保留原始结论与验证范围 |
| unversioned | undated | [TEST_FEEDBACK_AI_CLEANUP_MARKERS](unversioned/undated/TEST_FEEDBACK_AI_CLEANUP_MARKERS.md) | 保留原始结论与验证范围 |
| unversioned | undated | [时间码对比页面计划（tools/timestamp-compare.html）](unversioned/undated/PLAN_TIMESTAMP_COMPARE.md) | 保留原始结论与验证范围 |
| unversioned | undated | [编辑器 ESM 迁移：实施台账与上游交接](unversioned/undated/ESM_MIGRATION.md) | 保留原始结论与验证范围 |
| unversioned | undated | [编辑器设置整理实施记录](unversioned/undated/EDITOR_SETTINGS_IMPLEMENTATION.md) | 保留原始结论与验证范围 |
| unversioned | undated | [PR #208 波形与响度预研](unversioned/undated/PR208_WAVEFORM_PREFLIGHT_RESEARCH_20261011.md) | 正文未明确任务日期；保留研究结论与原文件名 |
| 1.8.0-beta.1 | undated | [v1.8.0-beta.1 发布审查](1.8.0-beta.1/undated/RELEASE_REVIEW_1.8.0-beta.1.md) | 保留原始结论与验证范围 |
| 1.4.0-beta.7 | undated | [v1.4.0-beta.7 测试反馈与处理记录](1.4.0-beta.7/undated/TEST_FEEDBACK_BETA7.md) | 保留原始结论与验证范围 |
| 1.3.2 → 1.4.0（跨版本） | undated | [MAW 1.3.2 → 1.4.0-beta.4 变更回顾](1.3.2/undated/RELEASE_REVIEW_1.3.2_TO_1.4.0.md) | 保留原始结论与验证范围 |
| unversioned | undated | [editor-settings.html](unversioned/undated/editor-settings-report/editor-settings.html) | 共享报告；源材料在同目录 |

- [AI 备注与译文核对实现](unversioned/2026-10-12/AI_REVIEW_IMPLEMENTATION.md)：通用工程备注和离线译文编辑的进度、证据与边界。
- [AI 整理诊断与可选复查](release1.9.0-beta.2/261016_AI整理诊断与复查/任务记录.md)：行数差异复现、阶段记录、原始输入与人工核验清单。
- [AI 整理人工核验清单](release1.9.0-beta.2/261016_AI整理诊断与复查/AI整理.checklist.md)：复查、留档、处理输入和真实听审。
- [AI 处理核验矩阵](release1.9.0-beta.2/261016_AI整理诊断与复查/AI处理核验矩阵.md)：截图条目 06 / 07 的自动化与本地 Gemma 实测证据。
- [重新断句诊断](release1.9.0-beta.2/261016_重新断句诊断/任务记录.md)、[流程初审](release1.9.0-beta.2/261016_重新断句诊断/AI处理流程审查.md)、[核查清单](release1.9.0-beta.2/261016_重新断句诊断/重新断句诊断.checklist.md)：断点定位、逐请求留档与重试批次。
- [Agent e2e 像素验证体系与语义撤回踩坑记录](release1.8.0-beta.1/Agent-e2e验证踩坑.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-ass-fullscreen](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-ass-fullscreen.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-comparison-deletion](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-comparison-deletion.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-gap-export](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-gap-export.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-launcher-editor](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-launcher-editor.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-overlay-jitter](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-overlay-jitter.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-split-markers](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-split-markers.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-timedtext](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-timedtext.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-view-state](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-view-state.md)：日志留档，详见原文。
- [TEST_FEEDBACK_BETA1-investigation-yellow-defaults](release1.9.0-beta.1/261015_测试反馈/TEST_FEEDBACK_BETA1-investigation-yellow-defaults.md)：日志留档，详见原文。
- [1016 大核验人工核对清单](release1.9.0-beta.2/261016_大核验/1016大核验.checklist.md)：日志留档，详见原文。
- [1016 大核验用户反馈与测试记录](release1.9.0-beta.2/261016_大核验/TEST_FEEDBACK_大核验.md)：日志留档，详见原文。
- [PR 253 人工核验清单（渐进与复制拆分）](release1.9.0-beta.2/261017_PR复审/PR253.checklist.md)：日志留档，详见原文。
- [PR 254 人工核验清单（后续批复审核验）](release1.9.0-beta.2/261017_PR复审/PR254.checklist.md)：日志留档，详见原文。
