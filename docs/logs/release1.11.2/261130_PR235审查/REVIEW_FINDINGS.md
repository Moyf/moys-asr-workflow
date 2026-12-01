# PR 235：审查意见与 2.0dev 同步

范围：从原分支 `e86ddcaf` 同步 `2.0dev` 的 `fecbbf88`，只维护 PR 235 的原有 Launcher 改版和实际重叠点。不合并 PR、不发布。

| 原审查意见 | 复现与处置 |
| --- | --- |
| [工具箱开关双重切换](https://github.com/Moyf/moys-asr-workflow/pull/235#discussion_r4270990732) | 原型仍作为[设计参考](../../../plans/launcher-redesign/README.md)公开链接。修改前 Chromium 点击 `data-pin-sw` 后，按钮的 `.on` 不变；排除通用绑定，交给原型的步骤监听器唯一处理。生产的 `toolboxAutoAvailable` 是原生复选框，由单个 `change` 监听器保存可见性；验证取消显示会停用步骤，重新显示不自动恢复执行。 |
| [抽屉复制的开关丢失监听器](https://github.com/Moyf/moys-asr-workflow/pull/235#discussion_r4270990753) | 修改前原型抽屉的双语开关第一次点击不变；清除克隆带入的 `data-bound` 再绑定。生产抽屉移动并归还同一个面板节点；验证双语合并的控件身份不变、点击会取消回填并显示双语顺序，返回工具箱仍同步。生产未引入原型绑定。 |

## 同步边界

- 保留 `2.0dev` 的显式 Launcher runtime 和后端事件桥接，浏览器测试通过专用夹具访问内部状态，专项生产验证直接使用构建后的入口。
- 保留上游文稿匹配预览和对照工具、断句标点偏好、运行环境错误报告、编辑器复用及独立入口退役。运行环境报告在新版设置页移动同一张卡并在退出时归位。
- `CHANGELOG` 保留上游记录和本 PR 的一条工作流说明；本索引保留两侧历史条目。官网用户文档由同步脚本生成；Launcher 和 Editor bundle 在本地重建，不提交产物。

## 复核证据

- 同一原型回归修改前 2 项失败（点击后类名不变），修改后 2 项通过。配套生产验证覆盖真实复选框、可见列表、抽屉控件身份及互斥联动。
- Chromium 重点组 96 项通过；运行环境报告在 480 × 560 视口与标签区相隔 22 px、与设置区相隔 12 px，核对了截图及打开、复制、关闭、重开与重试行为。
- Launcher / Editor bundle、Launcher 单元与契约、TypeScript、Ruff、文档链接和网站检查/构建通过。Windows 按影响选测的 Python 集合另有 5 个原生烧录失败和 30 个跳过；5 个失败均在同机 `fecbbf88` 快照重现，并非本 PR 引入。真实 Windows 烧录发布行为不据此验收。
- 原始输出及截图留在 `.artifacts/`。云端推理、真实 PyWebView 窗口与原片体验不在自动化验证内。

## 12 月 1 日：Greptile P1 复审

- [更换媒体后显示旧结果](https://github.com/Moyf/moys-asr-workflow/pull/235#discussion_r4739452956)：在 `7939eaae` 启动 A、换为 B，再完成 A；正常完成及重试完成都显示了 A 的结果卡。现在以提交转写时的媒体路径关联结果，重试沿用该路径；旧任务仍可写入最近工程，但不会更新 B 的结果卡、校对入口或输出路径。
- [工程页错误不可见](https://github.com/Moyf/moys-asr-workflow/pull/235#discussion_r4739452976)：停止服务失败时原卡片留在隐藏的转写页。现在工程页在服务状态卡下复用同一个错误报告，保留诊断、复制和关闭操作。Chromium 在 480 × 560 下核对截图、报告操作和至少 8 px 的相邻间距。
