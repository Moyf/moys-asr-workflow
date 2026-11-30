# 安全区参考线 · 提交前自审（实现者自检）

- 日期：2026-11-28
- 分支：`Moyf/maw-safe-area-guides`（基线 = origin/main `ba9f33b3`，无落后提交）
- 范围：MAWE 播放预览新增「显示安全区参考线」（Premiere 风格 5% / 10% 双框 + 内框中点刻线）

> 说明：本记录由实现 Agent 在工作树内完成自检与验证。AGENTS 要求的「未参与实现的审查者通读 diff」
> 一轮由后续 PR 评审承担（本任务以「留待评审」交付，且派发约束禁止本会话再派子代理）。
> 以下 finding 均带证据（文件:行 + 实际执行的命令与结果）。

## 结论

无 blocker / major。3 条 nit / 接受的取舍，逐条如下；均已处置或明确接受并写入交付说明。

## 后续独立审查处置（2026-11-28 第二轮）

协调者复审原提交（e41294ee）后提出三项后续项，处置如下：

### R1 · 已处置 · 补监听 HTMLVideoElement 的 `resize` 事件

- 问题：`editor-safe-area-guides.js` 的 observePlayer 只听 `loadedmetadata` / `emptied` 并观察元素
  布局尺寸；播放器盒不变而固有尺寸变化（流中途变画幅）的场景没有刷新来源。
- 处置：监听列表加入 `resize`，换出元素同步解除（`for (const name of ['loadedmetadata', 'emptied', 'resize'])`）。
- 验证（真实素材、无事件 mock）：ffmpeg libvpx-vp9 编码两段不同分辨率（640×360 / 360×640）WebM
  用 concat demuxer 拼接成变画幅素材；真实编辑器页播放跨过 2s 切换点，Chromium 恰好触发一次
  元素 `resize`（640×360 → 360×640），参考线随新 contain 矩形刷新，实测
  `layer {left:134.95, width:106.88, height:190}` vs 期望 `{left:134.96, width:106.88, height:190}`。
- 红绿双向验证与一个重要实测发现：**默认 wave-right 布局下，固有尺寸变化会连带元素盒轻微重排
  （ResizeObserver 实测 377x186 → 377x190），仅移除 resize 监听时用例不会变红**——RO 只是碰巧
  兜住。因此 e2e 用例先内联钉住视频元素盒高度（固定盒是真实布局形态，事件仍由浏览器真实触发），
  隔离出「盒不变而固有尺寸变化」的纯 resize 场景：
  - 红（移除监听 + 固定盒）：`follows a mid-stream resolution change` 1 failed（参考线停留在
    旧横屏矩形）；
  - 绿（恢复监听）：同用例 passed，全 spec 8 passed。
- 该场景固化为 e2e 用例「follows a mid-stream resolution change via the video element resize event」
  （无 libvpx-vp9 编码器时 `test.skip`）。

### R2 · 已处置 · 删除未消费的门面与状态

- 问题：`guidesService.refresh`、`window.MaweSafeAreaGuides` 与 `editor-globals.d.ts` 的
  `MaweSafeAreaGuides` 声明均无消费方（git grep 证实）。
- 处置：三者删除；保留 `guidesService.ready` 守卫与 `observeSafeAreaGuidesPlayer` 导出
  （`editor-media-playback.js` 的媒体重绑通路继续消费）。CHANGELOG 条目按「面向用户的一句话」
  简化，画幅/刻线/不拦截指针等细节已在 `docs/user/EDITOR_GUIDE.md` 第 6 节。

### R3 · 已处置 · F3 记录更正

- 见上文 F3「已更正」小节：原「PlayRes 改变暂停 PNG 画幅导致错位」的说法经源码与双路实测否定，
  已改为更正记录；无需改动 ASS 渲染器或独立窗口。

## Findings

### F1 · nit（已处置）· 纯白画面上白芯不可见，黑晕对比不足

- 现象：首版描边为白芯 `rgba(255,255,255,.85)` + 黑晕 `rgba(0,0,0,.45)`；在纯白素材上白芯与背景同化，
  黑晕合成后约 140/255 灰度，像素检测（阈值 <90）完全找不到线条。
- 证据：`.artifacts/analyze-safe-area.py` 首轮输出 `white-footage: vertical_lines=[] horizontal_lines=[]`。
- 处置：加深为白芯 `.95` + 黑晕 `.6`（`web/editor.css` 的 `.safe-area-rect` / `.safe-area-tick` 规则）。
  复测（阈值放宽到 <150 对应 H.264 limited-range 白 ≈235）：
  `white-footage: vertical_lines=[(39,39,1),(55,55,1),(320,320,1),(337,337,1)] horizontal=[(8,8,1),(18,18,1)]`，
  位置与 5% / 10% 预期一致。接受残留：纯白画面上参考线呈中灰细线（Premiere 同类做法）。

### F2 · 接受的取舍 · z 序在字幕预览层之下

- 决策：参考线 `z-index: 5`，低于 CSS 字幕预览层 `#overlay` 的 `z-index: 10`（`web/editor.css`）。
  CSS 预览的默认字幕底衬（黑 @65%）会把其后的线段压暗到约 35% 对比度。
- 理由：字幕可读性优先；ASS 模式的 Canvas 文本无底衬，参考线完全可见；e2e 断言了
  `pointer-events: none`、实际帧状态下仍可见（`tests/e2e/safe-area-guides.spec.mjs` 第 7 个用例）。
  若评审倾向 Premiere 的「参考线盖在一切之上」，把 z-index 提到 10 以上即可，属一行改动。

### F3 · 已更正（2026-11-28 复核）· PlayRes 与暂停实际帧画幅

- 首轮记录曾称「工程把 ASS 分辨率自定义成与素材宽高比不同时，暂停实际帧与参考线的框会错位」。
  **复核后该说法不成立，予以更正**：
  1. 渲染端：`server-editor/serve.py` 的 `render_ass_frame_png`（1430-1469 行）视频路径滤镜只有
     `format=rgb24,ass=filename='frame.ass'`（1467 行），不做任何按 PlayRes 的缩放输出；
  2. 预览端：`currentAssVideoResolution()`（`web/editor/io/editor-export-srt.js:269`）始终取
     媒体元数据 / 播放器固有尺寸，预览 ASS 的 PlayRes 本来就等于素材分辨率。
- 实测证据（沿用真实 ASS 暂停帧流程，见 `.artifacts/verify-safe-area-playres.mjs`）：
  - UI 流程：ASS 模式 + 实际画面窗口标题报告 `00:02.000 · 640 × 360 · 无损 PNG`（= 视频尺寸）；
  - 同一 `/api/ass-frame` 端点提交 PlayRes 1920×1280（3:2，与 16:9 素材不同比）的 ASS 脚本，
    返回 PNG 实测仍为 640×360。
- 结论：暂停 PNG 画幅恒等于视频画幅，与视频矩形锚定的参考线不会因 PlayRes 产生错位；
  不需要为此改动 ASS 渲染器或扩展独立窗口。

### F4 · nit（已核对，非缺陷）· EN 模式下 `el.title` 为空

- 现象：EN 语言下开关 label 的 `title` 属性读出空串。
- 排查：`translateText('在视频画面上叠加 5% …', 'en')` 直接返回正确英文（node vm 直测）；
  根因是共享 tooltip 把 `title` 转存为 `data-title`（`web/shared/editor-i18n.js` 的
  translateAttributes 注释），实测 `data-title` 为
  `"Overlay 5% and 10% safe area guides on the video to judge how far subtitles sit from the frame edges"`。
  与既有开关行为一致，不需要改动。

## 验证摘要（实际执行的命令与结果）

- 构建 / 静态：
  - `pnpm run build:editor` → `Editor: 121 ESM factories / 156 sources`；`pnpm run check:editor` → `Editor bundle is fresh`。
  - `node --test tests/test_editor_script_syntax.mjs tests/test_editor_script_order.mjs` → 2 pass。
  - `node --test tests/test_editor_utils.mjs` → 374 pass（含新增 safeAreaGuidesEnabled 归一断言）。
  - `node --test tests/test_editor_bundle.mjs tests/test_editor_domains.mjs tests/test_editor_module_loader.mjs tests/test_ass_preview_refresh.mjs` → 全部 pass。
  - `pnpm run typecheck` → 无输出（通过）。
  - `python -m unittest tests.test_editor_assets tests.test_editor_manifest` → 34 tests OK
    （曾失败一次：清单契约测试要求登记新文件，已把 `editor-safe-area-guides.js` 加入
    `tests/test_editor_assets.py` 预期集合后复验通过）。
  - `uv run --no-sync ruff check` → 通过；`git diff --check` → 干净；
    `python scripts/check_personal_paths.py --diff-ref origin/main` → 无命中。
  - `uv run --no-sync python scripts/prepare_release_notes.py --check-all` → `Release documents checked: 25`。
- e2e（`scripts/run_check.py` 包裹，Chromium headless）：
  - `tests/e2e/safe-area-guides.spec.mjs` → **7 passed**：
    1) 全新偏好默认关闭，开启后几何 = 实际绘制矩形 ±1.5px、外框 5% / 内框 10% 结构断言、
       刻线 4 条落在内框中点、`pointer-events:none`、`elementFromPoint` 命中 video 且点击可切换播放；
    2) 刷新后偏好记忆；3) 竖屏留黑（层盒 107px < 元素 377px，宽高比 ≈ 9:16）；
    4) 纯音频保持隐藏；5) 全屏进入/退出几何跟随（Δ=0px）；6) 走真实
       `#load-media-file` → `loadMediaFile` 路径切换媒体后参考线重新锚定新画幅；
    7) `ass-stage-ready`（暂停实际帧叠加）下 `#overlay` 隐藏而参考线可见、z 序压过实际帧。
- 真实浏览器交互（`.artifacts/verify-safe-area.mjs`，server-editor + Playwright）：
  - 设置页间距实测：新开关与上一行「预览表情包」`gapPx: 8`、`fontSize: 12px`（≥11px 达标）。
  - 横屏留黑几何 Δ：left 0.003px / width 0.01px；全屏 Δ：0px。
  - 偏好与工程隔离：仅切参考线开关（开→关→开）`hasProjectChanges` 恒为 false、
    `previewGeometryDirty` 恒为 false（`.artifacts/verify-safe-area-dirty.mjs` 输出），
    localStorage `safeAreaGuidesEnabled` 正确写入。此前脚本里出现的 `projectDirty:true`
    归因为同页开启了 ASS 模式（既有行为），与参考线无关。
- 像素级自查（`.artifacts/analyze-safe-area.py` / `-more.py`，PIL 检测 1px 亮线 / 暗线）：
  - 白底素材、横屏 testsrc2、竖屏、ASS 即时预览、暂停实际帧、全屏六张截图均检测到参考线，
    且坐标与 5% / 10% 预期一致（横屏竖线 x=40/56/319/336、横线 y=9/19）。
- 文档一致性：CHANGELOG `[未发布]` 新条目 + `docs/user/EDITOR_GUIDE.md`（设置表行 + 预览章节）；
  `prepare_release_notes.py --check-all` 通过。

## 未验证 / 边界

- layout-classic（元素盒即画面、无留黑）未单独跑 e2e：几何公式与 wave-right 同源
  （元素盒 contain 数学），wave-right 留黑与全屏两个更难场景已覆盖。
- 真实全屏在 headless Chromium 完成，未做带窗口管理器的实机全屏；交互验证为自动化浏览器，
  人工肉眼观感（线的粗细 / 颜色偏好）留给 PR 评审。
- 未参与实现的独立审查轮按任务约束留给 PR 评审（见顶部说明）。

## PR 评审处置（2026-11-29 第三轮）

人工独立审查（PR #464 评论）与 Greptile 的三项发现，处置如下；本轮改动
`web/editor/media/editor-safe-area-guides.js`、`web/editor.css`（注释）、
`tests/e2e/safe-area-guides.spec.mjs`、`tests/test_editor_audition.mjs`、
`docs/user/EDITOR_GUIDE.md` 与本记录，由协调者独立审查后提交。

### P1 · 已处置 · 暂停叠加 ASS 实际帧时参考线仍锚底层视频矩形

- 问题：非方形像素素材（360×640 存储 + `setsar=2/1`）下，Chromium 报告视频 720×640 而
  `/api/ass-frame` 的 libass PNG 为 360×640；暂停叠加实际帧时「所见画面」是 PNG，
  参考线却仍按视频矩形绘制，外框左边缘实测偏出 PNG 左缘约 48 px（377×190 舞台）。
- 处置：`editor-safe-area-guides.js` 新增 `stageFrameDisplayRect()`——复用模板内既有
  `#ass-stage-frame` 元素（不经门面互调、不改服务端渲染），PNG 显示且载入完成
  （`naturalWidth > 0`）时层盒锚到该 PNG 的 contain 绘制矩形，否则回退视频矩形；
  `load` 事件与 `hidden` / `src` 属性 MutationObserver 覆盖载入、隐藏（播放恢复、
  开关与能力失效）、换帧与媒体更换（`resetRenderedFrames` 移除 src）各路径，
  播放器重绑定沿用 `observePlayer`。
- e2e 替换：原第 7 例只切 `ass-stage-ready` class、无 PNG 来源（Greptile 指出即便
  参考线被实际帧挡住也会通过），替换为真实界面入口（ASS 模式 + 实际画面窗口
  「暂停时叠加到主播放器」开关 + seek），沿用 `ass-frame-preview.spec.mjs` 的
  libass 环境检测（`ass V->V` filter 探测）与字体覆盖桩。
- 红绿对照（同一新用例、同一素材）：
  - 红（临时回退 `stageFrameDisplayRect`，仅旧视频矩形逻辑）：paused 态轮询
    参考线层盒 vs PNG 绘制矩形差 `106.875px > 1.5px` 容差，1 failed；
  - 绿（恢复修复）：spec 9 passed（原 8 例 + 本例 + 自定义布局新例）。
- 实测数值（`.artifacts/measure-safe-area-anchor.mjs`，1280×720 视口，stage 高 150）：
  - 暂停·视频态：video 720×640，绘制矩形 left 104.02 / 宽 168.75；层盒 left 104.016 / 宽 168.75；
    外框水平边距 8.44（=5% 宽），内框 16.88（=10% 宽）；垂直 7.5 / 15（=5% / 10% 高）。
  - 暂停·PNG 态：PNG 360×640，绘制矩形 left 146.21 / 宽 84.375；层盒 left 146.203 / 宽 84.375；
    外框水平边距 4.22（=5% PNG 宽），内框 8.44；参考线压在实际帧上方（z-index 5 > 0）。
  - 恢复播放：实际帧隐藏，层盒精确回到视频矩形（left 104.016 / 宽 168.75，边距同暂停·视频态）。

### P2 · 已处置 · 试听单测夹具回归（No facade shim for observeSafeAreaGuidesPlayer）

- 问题：`editor-media-playback.js` 静态导入 `observeSafeAreaGuidesPlayer` 后，
  `tests/test_editor_audition.mjs` 的 `initModuleSource` 对无门面转发的导入生成抛错代理，
  `bindPlayerEvents` 一执行就抛错，依赖播放器接线的 7 项断言未运行（定向 1/8）。
- 处置：仅改隔离夹具——改用既有 `invokedInitModuleSource`（还原模块后真正调用
  `initMediaPlaybackModule`），并在 VM 上下文注入 ASS 预览与安全区两个无操作观察器；
  原有 8 项断言全部保留，未新增导出无消费方门面。
- 验证：修复前 `node --test tests/test_editor_audition.mjs` → 1 pass / 7 fail
  （`No facade shim for observeSafeAreaGuidesPlayer`）；修复后 8/8 pass。
  `tests/test_gap_playback.mjs` 等其余消费方不经 `bindPlayerEvents`，不受影响。

### P3 · 核对未复现 · Greptile「自定义布局子选择器不匹配退回 fill」

- 质疑：自定义布局把播放器移入嵌套容器后 `.editor-workspace > .player-wrap video`
  （`object-fit: contain`）不再匹配，`.layout-custom .player-wrap video` 又只设宽高，
  视频会按默认 `fill` 铺满，参考线按 contain 计算就会错位。
- 实测（真实「编辑布局」入口 → `.layout-module-slot .player-wrap`，Chromium）：
  播放器确实不再是 workspace 直接子级（作者选择器失配成立），但计算样式仍为
  `object-fit: contain`，层盒与视频实际绘制矩形一致。数值：video 720×640 绘制矩形
  left 83.54 / 宽 206.21 / 高 183.30，层盒 left 83.531 / 宽 206.203 / 高 183.297，
  外框边距 10.30 / 9.16、内框 20.61 / 18.33（=5% / 10%）。e2e 固化为
  「custom layout keeps contain drawing and the guides follow the displayed rect」。
- 归因：WHATWG HTML 渲染规则给 `video` 元素的 UA 默认样式就是
  `video { object-fit: contain }`（html.spec.whatwg.org multipage/rendering.html），
  Chromium 等现代内核都实现了该默认；作者规则失配后回落到的是 UA 默认 contain，
  不是 CSS 初值 fill。人工审查实测一致。不做 CSS 改动；该默认若未来变化，
  e2e 会先红。

### 本轮验证摘要（实际执行的命令与结果）

- `pnpm run build:editor` → `Editor: 121 ESM factories / 156 sources`；`pnpm run check:editor` → fresh。
- `node --test tests/test_editor_audition.mjs` → 修复前 1 pass / 7 fail，修复后 8 pass；
  与 `tests/test_gap_playback.mjs` `tests/test_editor_g11_g16f_imports.mjs`
  `tests/test_editor_g16ac_imports.mjs` `tests/test_editor_script_syntax.mjs`
  `tests/test_editor_script_order.mjs` 合跑 27 pass / 0 fail。
- `pnpm run typecheck` → 通过。
- e2e（`scripts/run_check.py` 包裹，Chromium headless，`--workers=1`）：
  - `tests/e2e/safe-area-guides.spec.mjs` → 9 passed（含两个新用例）；
  - 临时回退修复后单跑新增 ASS 用例 → 1 failed（层盒 vs PNG 矩形差 106.875px），
    恢复后全 spec 9 passed；
  - `tests/e2e/ass-frame-preview.spec.mjs` → 21 passed（实际帧区域无回归）。
- 文档与安全：`python scripts/check_docs.py` → 0 新断链 / 0 结构错误（仅既有的
  跨平台快捷键 checklist 未登记 WARNING，与本轮无关）；`python -m unittest tests.test_docs_check`
  → 22 OK；`python scripts/check_personal_paths.py --diff-ref origin/main` → 无命中；
  `git diff --check` → 干净。
- 截图像素自查（`.artifacts/analyze-guides-shot.py`，PIL 检白芯竖线）：
  暂停帧图 x=152/158/242/247（≈105px PNG 矩形的 5% / 10% 双对）、恢复播放图
  x=104/115/285/296（≈213px 视频矩形）、自定义布局图 x=144/150/246/253（≈120px
  竖屏矩形），均与 DOM 测量一致。

### 本轮未验证 / 边界

- 新增 ASS 实际帧用例依赖 libass FFmpeg（沿 ass-frame-preview 的 skip 策略）；
  无 libass 环境下该用例 skip，其余 8 例不依赖。
- PNG「显示中但尚未载入完成」的短暂间隙按文档行为回退视频矩形，载入完成后
  load 事件刷新；数据 URL 帧在 capture 阶段已解码，实测无可感知闪烁，未单独断言该瞬态。
- 完整 Chromium e2e 矩阵、`pnpm run test:unit` 全量与辅助巡检未在本轮重跑
  （既有 17 项历史失败不属本轮范围；协调者合并前按 CI 政策把关）。

### P4 · 已处置（2026-11-29 第四轮）· 绿幕帧让纯音频参考线可见（独立审查回归）

- 问题：协调者独立审查指出 P1 实现 `refresh()` 先试 `stageFrameDisplayRect()`，
  而 ASS 实际帧模块为无视频 / 无视频轨提供绿幕（`editor-wiring-ass-frame.js`
  的 `greenScreenPreview`），纯音频 + ASS 暂停叠加时绿幕 PNG 显示在主播放器，
  参考线随之锚上绿幕，违反「没有视频时不显示安全区参考线」。
- 复现（真实 UI）：纯音频工程开启参考线 + ASS 模式 + 「暂停时叠加到主播放器」，
  绿幕帧可见且加载（`naturalWidth > 0`），`#safe-area-guides` 仍可见——
  新增用例在亏缺实现上真实失败。
- 处置：`stageFrameDisplayRect()` 加有效视频门禁——当前播放器必须是
  `<VIDEO>` 且 `videoWidth` / `videoHeight` > 0，否则返回 null 回退隐藏；
  并补 `complete` 检查，换帧间隙（新 src 已写入、新图未解码）不再复用旧尺寸。
  绿幕帧本身的生成与显示行为不变（`ass-frame-preview.spec.mjs` 21/21）。
- 顺带合并：`videoDisplayRect` 与 `stageFrameDisplayRect` 原本各有一份相同的
  contain 坐标公式，合并为 `containedDisplayRect(element, naturalWidth,
  naturalHeight)`，两个入口只传各自元素与固有尺寸，避免公式漂移；
  显隐状态选择（`stageFrameDisplayRect() ?? videoDisplayRect()`）与既有
  监听（load + hidden/src MutationObserver、resize 全家）保持最小不动。
- 红绿对照（同一新用例「audio-only media keeps the guides hidden even with
  a loaded green-screen ASS pause frame」，真实 UI）：
  - 红（仅移除有效视频门禁）：绿幕帧加载后 `#safe-area-guides` 可见，
    `toBeHidden` 失败，1 failed；
  - 绿（恢复门禁）：1 passed；全 spec 10 passed（原 9 例 + 本例）。
- 复验：`pnpm run build:editor` / `check:editor` → fresh；`pnpm run typecheck` → 通过；
  `node --test` 定向集合（试听 / gap-playback / 两个 imports / 脚本语法与装配）
  27 pass；`tests/e2e/ass-frame-preview.spec.mjs` 21 passed（绿幕帧行为不变）；
  `check_personal_paths --diff-ref origin/main` 无命中；`git diff --check` 干净。
