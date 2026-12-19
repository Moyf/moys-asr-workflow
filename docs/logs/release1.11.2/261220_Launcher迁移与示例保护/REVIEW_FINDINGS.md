# Launcher 迁移与示例保护

## 范围

以 7fd00d08 和 1.x 的 f86ebbd5 为对照，按双线分别检查示例会话、模型与转写任务、供应商提示、发行索引和官网同步。复审包含未跟踪的示例模块与生成后的用户指南。1.x 对应修复由同批维护分支交付。

## 独立审查与处置

| 发现 | 处置与证据 |
| --- | --- |
| 示例目录递归清理会连带用户保存的成片和工程。关闭时启动锁可能与 GUI 调用互等。 | 将默认成片移出临时目录，只移除身份和时间未变的示例输入。来源验证在启动锁外执行，关闭无法取得锁时延后，异常时回收未交付副本。见 test_launcher_sample_project.py。 |
| 导出请求可能在切换工程后沿用示例绑定。 | 复核唯一的请求来源、令牌和读取前后的工程绑定。见 test_sample_media_persistence.py 和 launcher-sample-project.spec.mjs。 |
| 静态渠道不完整、GitHub 空说明和旧 Beta 重试可能导致预览失败或官网验收超时。 | 索引跳过不完整数据，客户端回退并检查说明，重试验收本次构建的最新可用 Beta。无匹配包时保留 GitHub 版本页。见 test_launcher_release_data.mjs 和 test_release_publication.py。 |
| 对齐模型刷新覆盖 MOSS 运行环境，立即拒绝的重试缺少缓存位置。 | 分开维护两种环境，并在清理下载状态前保留完整重试目标。见 launcher-interactions.spec.mjs。 |
| 批量取消可能设置单任务事件，OCR 安装报错会把独立单次转写当成失败。 | 分离后台取消事件、通知和工作流状态。补测安装失败、取消后继续停止转写。见 test_gui_web.py 和 launcher-interactions.spec.mjs。 |

## 验证范围

本机验证构建、类型检查、Python、Node、Chromium 和官网同步构建。检查了设置页、资源行和间距。非 Windows 打开目录分支由当前平台跳过。实际供应商调用、真实模型安装、各平台打包和线上发布未执行。
