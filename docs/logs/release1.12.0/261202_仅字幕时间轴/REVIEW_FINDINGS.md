# 仅字幕时间轴独立复核

对照基线为 #473 的 `56d5b95e`。预提交独立复核通过 `node --test tests/test_editor_export_srt.mjs` 发现导出边界回归；复核者未参与实现。以下记录包括发现、处置及回归证据。

| 级别 | 发现与复现 | 处置和复验 |
| --- | --- | --- |
| Major | `web/editor/io/editor-export-srt.js` 改用实际媒体优先的 `sourceDurationMs` 后，旧夹具的波形时长回退丢失，导出上下文变成 `null`。独立复核中基线 4/4 通过，修复前 3/4 通过，错误为 `Cannot read properties of null (reading 'durationMs')`。多音轨时，容器长度也不能代替所选音轨的波形时长。 | `tests/test_editor_export_srt.mjs` 用真实波形 getter，区分播放器时长、波形缓存、所选音轨和字幕延长后的时间轴。常规导出优先保留实际媒体时长；多音轨优先取与所选音轨对应的有效缓存。新增断言验证字幕本身的时长不会供给去空隙媒体区间。导出、编辑器结构、AI 去空隙与字幕保存相关 Node 用例共 25 条通过。 |
| Minor | 全量 Node 检查发现 `web/editor/cues/editor-nav-preview.js` 跨同域兄弟模块调用了全局函数，触发 `test_editor_cues_imports.mjs` 的静态装配门禁。 | 改用 `editor-text-cleanup.js` 的具名导出，装配及相邻定向检查 27 条通过。 |
| Minor | [草稿首轮 CI](https://github.com/Moyf/moys-asr-workflow/actions/runs/46694810824) 的编辑器 Job 运行了 48 条 Node 测试，0 失败、0 跳过；收据因两个新标题未登记而拒绝验证。 | 同步 `scripts/ci_node_tests.json` 中该文件的标题，保留原有的精确覆盖和失败校验；用首轮官方 `node.xml` 验证新清单与实际执行的 48 条测试完全一致。 |
| Major | [播放头标记反馈](https://github.com/Moyf/moys-asr-workflow/pull/489#issuecomment-7331557268) 修复后的独立审查发现，点击列表标记仍按媒体时间定位。Chromium 对照：无媒体重开工程后点 5 秒标记，屏幕仍显示 `00:01.000`；3 秒 WAV 的独立探针则把 5 秒定位截到 3 秒。 | 非试听定位改走现有编辑时间轴，标记写入沿用该时间轴的播放头时钟。`subtitle-only-timeline.spec.mjs` 覆盖真实按钮、工程持久化和列表回跳，区分无媒体、超过短媒体尾端、常规媒体三种情况；试听保留原播放器路径。 |

## 覆盖边界

- 三个正常入口 Chromium 回归在只替换测试的 `56d5b95e` 上，均在首次时间轴字幕块断言处失败。
- 完成处置后，Windows Chromium 定向回归 57 条通过，无跳过；包含仅字幕编辑、挂载与换工程、普通媒体定位、异步波形以及去空隙音频实测。
- 全量 Node 巡检中的 ASS 定位、ASS 帧字体等待、Launcher 反馈与分段偏好共 17 条失败，均在未修改的 `56d5b95e` 隔离副本复现，测试标题与异常一致。
- 独立复核发现已处置。整套跨平台矩阵、Launcher 与系统原生文件选择弹窗仍待核验；#473 与本改动叠加最新 `main` 的组合验收由 QA 单独完成。
