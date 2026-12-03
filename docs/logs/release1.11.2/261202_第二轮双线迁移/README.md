# 第二轮 1.x → 2.0 迁移盘点

上轮 [#476](https://github.com/Moyf/moys-asr-workflow/pull/476) 将 `main` 盘点至 `31b500d1`，合入 `2.0dev@ef70e4e9`。本轮冻结 `main@65fc11c4`、`2.0dev@ebbd947d`，使用 `31b500d1..546c3948` 的第一父差异逐项移植。

| 来源 PR | main 提交 | 2.0 实现 | 用户影响与回归入口 |
| --- | --- | --- | --- |
| #474 | `d4a516c6` | `6eb9d3eb` | ASS／SSA 显示明确拒绝；正常字幕继续走 ESM 文件选择与导入入口。`open-project-drop` |
| #481 | `48e6aab2` | `3213ad58` | 本地 ASR 处理 AAC 尾部采样；按实际解码结果验证。`test_local_asr` |
| #491 | `a9684582` | `ccd6cc2d` | 收紧 OCR 词项推荐的对话模板；冒号、分号不吞后续对白。`test_term_extract_cli_cache` |
| #483 | `2ce4e456` | `3990aec9` | 同步只读 PR tracker、测试与说明，并保留 2.0 根规范。`test_pr_tracker` |
| #493 | `546c3948` | `95b59595` | 标记单点用双击；短拖取消，区段预览与提交使用同一阈值。标记波形回归 |
| #478 | `93cbd730` | `be103b24` | MOSP 按内容提供完整工程／主字幕／副轨入口；旧输入迁移为 v2。`open-project-drop` |
| #472 | `ae7d3e4a` | `707a3489` | 替换播放器时回收旧 WebAudio context，取消和重复绑定仍可恢复。WebAudio Node 测试 |
| #473 | `30b4cb66` | `db75a65f` | 主波形后台生成，迟到结果按工程和媒体选轨隔离；保留 v2 另存和 BWF 入口。`project-async-lifecycle`、`waveform-free-timeline`、`test_project_binding_lifecycle` |
| #489 | `eb21c288` | `7c398189` | 仅字幕定位与媒体播放分离；按 v2 主轨保存，挂载媒体时恢复位置。`subtitle-only-timeline` |
| #488 | `cb478b26` | `3053ade5` | 播放进度条合并每帧更新，长波形复用画布，设置提供本地诊断。`waveform-view-performance`、`subtitle-only-timeline` |
| #480 | `bc127da4` | `45e060ef` | 成功卡片随当前播放器替换，迟到加载不会使用旧媒体名。`media-switch-toast` |
| #470 | `9f566334` | `c68519a7` | 双语挤压与 Shift 换轨反馈走稳定轨道和绑定 ID；恢复预览、保护拖动中保存。`multi-subtitle-drag-feedback` |
| #477 | `5c7a2f90` | `e6b523fa` | 统一文字边缘快捷键，保留已有改绑、IME 和叠加轨。`waveform-cue-quick-edit`、`click-behavior` |
| #479 | `84c5b714` | `db84ea75` | 平台修饰键、只对 UI 文案插值、键盘焦点提示；保留命令面板实际绑定。`editor-i18n-save`、`test_editor_utils` |
| #469 | `bb2c4f32` | `55ffa496` | 校对保留可靠原词项时间，拒绝跨来源断点拼接；保留 v2 输入修复。`test_postprocess_proofread_items`、`test_postprocess_resegment` |
| #485 | `ebd5e752` | `ebb1df53` | 新功能卡片接入本地 Editor 和新版 Launcher，独立存储偏好，动作仅定位。`new-features`、`test_new_features` |

## 范围边界

- #486 的 PID 完整发布后才放行，`2.0dev` 已有等价核心行为；#497／#498 是双线已落地规范。两者均不计入本轮 16 条。
- 上轮暂缓的 #441 原生选择器继续保留原边界；#473 只迁波形延迟加载，未携带选择器。#496 看板模板仓库化有独立 PR。
- 后续新增产品功能仅进入 2.0；影响 1.x 的维护修复按双线规范标注。默认分支切换和发布不属于本次迁移。

## 验证

表中列的是对应的回归入口。准入以整合 PR 最终提交上的实际检查结果为准。平台实机仍需覆盖旧 MOSP 打开／另存为、常用导出和主平台安装，以此决定切换默认开发线的时机。
