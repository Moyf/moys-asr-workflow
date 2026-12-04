# 无波形字幕时间轴独立审查

审查基线 `31b500d1`。两位未参与实现的审查者分别通读暂存树 `340c8c3a` 的全部 20 个文件，在隔离目录通过实际 localhost 编辑器复现并核对修改。以下记录包含审查发现和实现后的验证。

## 已处置的发现

| 级别 | 场景与独立复现 | 处置和复验 |
| --- | --- | --- |
| Major | 同拖 WAV 和 SRT。波形解码时撤销唯一字幕，旧导入计划访问空解析结果。Chromium 捕获 `Cannot read properties of null (reading 'overlaySegments')`，主轨为空。 | `web/editor/io/editor-drag-drop.js` 按解析完成时的主轨状态选择导入方式，并重新核对工程与媒体代数。`project-async-lifecycle.spec.mjs` 通过网页拖入事件和撤销按钮复现，审查前快照未能导入字幕，修复后导入一条。 |
| Major | 同拖 WAV 和 SRT 后，在解码完成前拖入有效 ReaPeaks。Chromium 观察到新媒体和波形已绑定，SRT 留在空轨。 | `web/editor/media/editor-media-load.js` 在媒体接管时完成导入，缓存替换可取消解码。`project-async-lifecycle.spec.mjs` 验证有效缓存和 SRT 均保留。 |
| Major | 打开带峰值的 12 秒 WAV，再导入 8 秒无音轨 MP4。基线和首版均仍使用 12 秒的旧峰值，静音扫描写入 `2120–5920ms` 区间。 | `web/editor/media/waveform/media.js` 依据文件名、大小和修改时间复用缓存，`editor-media-load.js` 清理其他来源的峰值和派生数据。`waveform-free-timeline.spec.mjs` 验证找回同一源保留峰值，替换后显示缺波形提示且空隙数量为零。 |
| Major | 默认冷启动等主波形提取。独立验证阻塞真实提取时，媒体元数据未就绪，字幕数和时间轴行数均为零。 | `server-editor/serve.py` 在完成工程和媒体绑定后启动现有波形后台通道，按工程绑定发布峰值。`waveform-free-timeline.spec.mjs` 挂起默认服务的真实提取入口，先定位和调整字幕边界，释放后使用真实 FFmpeg 波形并核对原播放头、字幕 DOM、时间和选择。`test_project_binding_lifecycle.py` 在换绑和关闭时实际启动子进程，验证终止及拒绝迟到结果。 |
| Major | 复审树 `517d10da` 在后台主波形返回时移除手动 ReaPeaks，独立实际浏览器输出 `manual: null, active: 1200`，提前导入的 12 个峰值丢失。 | `web/editor/media/editor-waveform-init.js` 绑定手动层到当前媒体纪元，延迟响应仍可补入主波形。`waveform-free-timeline.spec.mjs` 覆盖两种顺序，确认手动层与活动波形均保留 12 峰，同时主波形是 1200 峰。 |
| Major | 损坏 ReaPeaks 在解析前取消已绑定媒体的浏览器解码，停留在「正在分析波形」。 | `web/editor/media/editor-media-load.js` 校验成功且仍属当前媒体后才更新波形代数。`project-async-lifecycle.spec.mjs` 使用真实 Web Audio 解码并控制完成时机，校验坏缓存后仍得到 2000 ms 的峰值。有效缓存替换仍保留组合导入的 SRT。 |
| Minor | 无法播放的候选媒体取消当前仍在播放的媒体的解码。 | 浏览器解码只受已成功接管的媒体或有效 ReaPeaks 更新影响。`project-async-lifecycle.spec.mjs` 载入无效 WAV 后，旧媒体仍获得 2000 ms 的峰值。 |
| Minor | 启动失败时，绑定代数检查将 `disabled` 遮盖为 `pending`，页面持续重试。 | `server-editor/serve.py` 优先处理 `disabled`，并在发布启动错误前结束波形轮询状态。真实 localhost 失败启动测试验证 `/api/waveform` 返回 `disabled`。 |
| Minor | [PR 复审](https://github.com/Moyf/moys-asr-workflow/pull/473#issuecomment-7299556111) 从工程选择器打开损坏的 `.mosp`。`824166a9` 中原媒体仍可播放，但波形保持「正在分析」且无法扫描静音。 | `web/editor/media/editor-media-load.js` 将在途解码绑定到已接管的播放器及波形代数。`project-async-lifecycle.spec.mjs` 延后实际 Web Audio 解码的返回，验证工程打开失败后分析结束并可扫描静音，切换有效工程或媒体仍拒绝旧峰值。 |

## 验证边界

- 第三轮独立复审覆盖暂存树 `5d421560`，无未处置 Blocker 或 Major。独立 Chromium 主批次 35 项、追加探针 2 项通过，包含有效 ReaPeaks 取消浏览器提取但保留 SRT，以及已换绑媒体拒绝旧缓存文件。
- 协调者安排的独立复审也检查了 `5d421560`。定向 Chromium 13 项通过，对照 `517d10da` 为 4 项预期失败、1 项后到顺序通过。真实波形待提取期间保存后刷新，字幕结束时间仍为 3050 ms。换绑 2 秒 WAV 再释放旧服务端响应和旧缓存读取时，活动扫描时长为 2000 ms，缓存仍为空。
- 接受基线 P2。合法 WAV、合法 SRT 和损坏 ReaPeaks 同批拖入时，导入媒体并提示坏缓存，之后 `web/editor/io/editor-drag-drop.js` 在字幕处理前退出。Chromium 在原始 `31b500d1` 与 `5d421560` 均得到 `triple-drop-with-corrupt-cache {"media":"dropped.wav","clips":[],"subtitleModal":null}`。SRT 可单独重试。此路径与先组合导入媒体和字幕、再另行导入有效缓存的本次修复分开跟踪。
- 接受状态栏文案 nit。`web/editor/media/waveform/media.js` 的状态显示主波形峰值数。Chromium 中状态从 `1 peaks` 变为 `1,200 peaks`，实际绘制和静音扫描仍使用 1 峰的手动层。来源文案留待后续调整。
- 修订复验中，Chromium 40 项、相关 Python 138 项、波形 Node 104 项通过。编辑器 bundle 新鲜度与类型检查、官网检查与构建、发布文档检查通过。
- Chromium 扩展波形回归中的 Home/End 搜索框用例在首版和独立 `31b500d1` 副本均得到 `Expected: 0 / Received: 11`，已隔离为本机基线失败。
- Chromium 使用 macOS。Windows、Linux、Safari/WebKit、Firefox、冻结版和长媒体性能未实测。画面带沿用自己的缩略图状态和加载逻辑，本次验收覆盖字幕时间轴。
- 1280 × 800 视口下，无波形视频的时间轴行实测为 822.20 × 597 px，画布 822 × 597 px，字幕块高 72 px，距行底 8 px。截图中可见刻度、播放头、选中字幕和静音扫描提示。
