# ASS 堆叠测试复核

独立复核基于 `2.0dev` 的 `9f334e6c`，范围为 `tests/e2e/ass-stacking-boundaries.spec.mjs` 的斜体和切片时钟用例及其像素检查。未发现阻塞或严重问题。

- 斜体用例可能生成与显式参考完全相同的 ASS。缓存键包含渲染角色、完整字幕与时间序列，实际值和参考值分别运行。保留两个斜体目标，每个目标仍在 50、500、1500 ms 采样。
- 切片用例独立渲染分组版、原始单轨版和故意重启时钟的反例。750 和 1750 ms 均能识别错误重启。
- Windows Chromium 单 worker、零重试，完整文件 40 项通过。对比改动前后两个用例的同名产物，48 张 PNG 解码后逐像素一致，36 份 ASS 与 7 份 JSON 逐字节一致。对这两个用例统计 `ass-stacking-pixel-oracle.py` 的调用，合计由 18 次降至 7 次。
- 自动布局仍逐时刻独立启动渲染，原始画布和扩边画布分开验证。每批沿用 40 秒超时和序列级日志。
- [GitHub 托管对照](https://github.com/jingkewsword/OMYAA-MAW-NRH-FFV/actions/runs/48977421310)在 Ubuntu 和 Windows 上分别跑六对交替测试，两版每轮的 91 份产物一致。配合选测修复的[单文件验收](https://github.com/jingkewsword/OMYAA-MAW-NRH-FFV/pull/97)自动安装 FFmpeg，40 项全部首次通过。定向结果不能推算整套耗时。
