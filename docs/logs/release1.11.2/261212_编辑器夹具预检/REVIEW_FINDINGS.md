# 编辑器夹具预检复核

独立复核基于 `2.0dev` 的 `9f334e6c`，涉及 `tests/helpers/serve-editor-fixture.py` 的入口和预检范围。未发现阻塞或严重问题。

- Playwright 在启动时注入固定脚本。夹具进程仍执行 `serve.main()`，在监听前实际校验构建产物。相同参数的后续调用复用成功结果，页面、工程和设置照常加载。
- 在同一组 9 个系统快捷键用例中统计 `ensure_bundle` 的实际执行次数。启动、探活、9 次打开和 9 次刷新合计从 20 次降至 1 次，两版各通过 9 项。
- 在夹具入口注入 `BundlePreflightError` 后，启动返回 1 且缓存为空。构建检查 `tests/test_web_build.py` 的 26 项通过。
- Windows Chromium 单 worker、零重试，完整运行 `custom-shortcuts.spec.mjs`、`editor-bundle.spec.mjs` 和 `editor-transactions.spec.mjs` 共 88 项通过。生产入口单独启动并验证命令面板和全局对象边界。

- Windows Chromium 全量巡检与基线均发现 159 个文件、1,639 项。夹具改动后 1,635 项通过，零跳过、零重试。剩余四项是基线已失败的两项启动器匹配取消与两项贴纸预览。另用 [#561](https://github.com/Moyf/moys-asr-workflow/pull/561) 的 `7f087fe6` 两份测试与夹具组合验证，六项全部通过。未将定向复测合并计为全量通过。
- 本地 Ubuntu 26.04 的 Chromium 对九例执行 12 对交替测试，216 次执行全部通过。每对的真实预检次数均为 20 次与 1 次。[GitHub 托管对照](https://github.com/jingkewsword/OMYAA-MAW-NRH-FFV/actions/runs/48977421310)在 Ubuntu 和 Windows 上分别跑六对交替测试，并验证两版各 88 项全部通过。

固定夹具进程运行中不检测生产脚本被删除或源码变化。生产入口仍逐页预检。原选测规则未自动选中浏览器文件。配合选测修复的[单文件验收](https://github.com/jingkewsword/OMYAA-MAW-NRH-FFV/pull/98)自动选中编辑器入口和事务测试，16 项全部首次通过。
