# 切换媒体提示：复现与独立复核

## 根因与归属

`main` 已存在两条路径：初始媒体成功提示在提示栈中独立计时；WAV 导入提交后又把 `autoLoadedMediaReadyNotified` 重置，新播放器的已就绪微任务使用服务器配置中的启动媒体名，重新生成旧 MP4 的提示。旧播放器的元数据回调本已有播放器身份检查。

Playwright 使用真实 localhost 编辑器、FFmpeg 合成 MP4 和合成 WAV；四个修复前构建结果一致：

| 构建 | 快速换源时的成功提示顺序 | 阻塞旧 MP4 请求时的提示顺序 | 取消及损坏媒体 |
| --- | --- | --- | --- |
| `main` `31b500d1` | 旧 MP4 → 新 WAV → 旧 MP4 | 新 WAV → 旧 MP4 | 通过 |
| PR #472 `d3e9ae8c` | 同上 | 同上 | 通过 |
| PR #473 `56d5b95e` | 同上 | 同上 | 通过 |
| 两分支叠加，合并树 `dd8e27cf` | 同上 | 同上 | 通过 |

一次拖入只增加一个媒体导入代数。慢源用例在放行旧 MP4 请求前已观察到错误提示；随后向被替换的旧播放器补发一次 `loadedmetadata`，验证过时回调受身份检查拦截。

## 修复后回归

- 在 `main` 上应用修复：`media-switch-toast`、`project-async-lifecycle`、`burn-video-binding` 共 19 项 Chromium 用例通过。
- 两分支叠加再应用修复：`media-switch-toast`、`audio-processing`、`waveform-free-timeline` 共 14 项 Chromium 用例通过。包含旧播放器回收、实际音量增益、同源波形恢复、异源缓存清理和后台波形到达。
- `tsc -p web/tsconfig.typecheck.json`、编辑器 bundle 构建与新鲜度检查、定向 Node 62 项、Python 编辑器资产 41 项、叠加环境音频处理 Node 19 项通过。
- 未跑完整浏览器矩阵；以上浏览器结果来自 Windows Chromium。

## 独立复核

独立复核者通读暂存区差异，未发现需修正的条目。

- `editor-wiring-sticker-preview.js:164–165` 和 `editor-media-playback.js:212–219`：仅启动播放器持有服务器媒体名；即时及迟到路径都核对当前播放器。独立重跑 `media-switch-toast.spec.mjs`，Windows Chromium 3/3。
- `editor-media-load.js:83–88,140–141` 和 `editor-hint.js:210–220`：只有当前请求成功换源才替换成功提示；取消、损坏 WAV 和无关成功提示通过上述回归。
- `editor-project-load.js:27–43`：独立在真实 localhost 编辑器打开无媒体 MOSP。悬停中的旧媒体成功卡片立即撤下、无关成功卡片保留、新工程无媒体且无 `pageerror`。
- 独立执行 `pnpm run check:editor`、`pnpm run typecheck`、`git diff --cached --check` 和个人路径检查均通过。已核对上表四组旧路径和两组新路径的结果；未独立重跑完整矩阵。
