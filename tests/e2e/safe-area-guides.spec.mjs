// 安全区参考线回归：默认关闭、开关立即生效并记忆、几何 = 视频实际绘制矩形的
// 5% / 10% 双框（含内框中点刻线）、不拦截指针、横竖屏与留黑场景、全屏跟随、
// 无视频（纯音频）隐藏、自定义布局保持 contain 几何，以及暂停叠加 ASS 实际帧
// 时锚到该 PNG 的实际绘制矩形（非方形像素素材上与底层视频画幅不同）、恢复
// 播放后切回视频矩形。
import { stubAssFontCoverage } from './ass-font-readiness.mjs';
import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, generateWav,
  makeTempDir, startServer, closeSettingsPanels, openSettingsPage } from './helpers.mjs';

let tempDir;
let server;
let portraitServer;
let audioServer;
let changeServer;
let anamorphicServer;
let hasLibassFilter = false;
let hasVp9Encoder = false;
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';

test.beforeAll(async () => {
  hasLibassFilter = /\bass\s+V->V/u.test(execFileSync(ffmpeg, ['-hide_banner', '-filters'], { encoding: 'utf8' }));
  tempDir = makeTempDir('safe-area-guides');
  const media = join(tempDir, 'landscape.mp4');
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=4:r=10', '-c:v', 'libx264', '-y', media]);
  const project = join(tempDir, 'landscape.json');
  writeFileSync(project, JSON.stringify({ media: 'landscape.mp4',
    segments: [{ start: 0, end: 4000, text: '横屏字幕 OwO' }],
    waveform: generateWaveformPayload(4000) }));
  server = await startServer(project, media, await findFreePort());
  const portraitMedia = join(tempDir, 'portrait.mp4');
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=s=360x640:d=4:r=10', '-c:v', 'libx264', '-y', portraitMedia]);
  const portraitProject = join(tempDir, 'portrait.json');
  writeFileSync(portraitProject, JSON.stringify({ media: 'portrait.mp4',
    segments: [{ start: 0, end: 4000, text: '竖屏字幕 OwO' }],
    waveform: generateWaveformPayload(4000) }));
  portraitServer = await startServer(portraitProject, portraitMedia, await findFreePort());
  const audioProject = join(tempDir, 'audio.json');
  writeFileSync(audioProject, JSON.stringify({ media: 'synthetic.wav',
    segments: [{ start: 0, end: 4000, text: '纯音频 OwO' }],
    waveform: generateWaveformPayload(4000) }));
  const audioMedia = join(tempDir, 'synthetic.wav');
  generateWav(audioMedia, 4);
  audioServer = await startServer(audioProject, audioMedia, await findFreePort());
  // 非方形像素素材（setsar=2/1 的 360×640 存储）：Chromium 报告视频
  // 720×640，而 libass 实际帧 PNG 保持解码尺寸 360×640。暂停叠加实际帧时
  // 两个画面画幅不同，是参考线锚点必须跟随 PNG 的复现场景。
  if (hasLibassFilter) {
    const anamorphicMedia = join(tempDir, 'anamorphic.mp4');
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc2=s=360x640:d=4:r=10', '-vf', 'setsar=2/1',
      '-c:v', 'libx264', '-y', anamorphicMedia]);
    const anamorphicProject = join(tempDir, 'anamorphic.json');
    writeFileSync(anamorphicProject, JSON.stringify({ media: 'anamorphic.mp4',
      segments: [{ start: 0, end: 4000, text: '非方形像素字幕 OwO' }],
      waveform: generateWaveformPayload(4000) }));
    anamorphicServer = await startServer(anamorphicProject, anamorphicMedia, await findFreePort());
  }
  // 变画幅素材：两段不同分辨率 VP9 WebM 拼接（Chromium 解码到切换点会触发
  // <video> 的 resize 事件）；无 libvpx-vp9 编码器时跳过对应用例。
  hasVp9Encoder = /\blibvpx-vp9\b/.test(execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }));
  if (hasVp9Encoder) {
    const encode = (size, name) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', `testsrc2=s=${size}:d=2:r=10`, '-c:v', 'libvpx-vp9',
      '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '500k', '-y', join(tempDir, name)]);
    encode('640x360', 'resize-landscape.webm');
    encode('360x640', 'resize-portrait.webm');
    writeFileSync(join(tempDir, 'resize-list.txt'),
      `file '${join(tempDir, 'resize-landscape.webm')}'\nfile '${join(tempDir, 'resize-portrait.webm')}'\n`);
    const changeMedia = join(tempDir, 'change.webm');
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0',
      '-i', join(tempDir, 'resize-list.txt'), '-c', 'copy', '-y', changeMedia]);
    const changeProject = join(tempDir, 'change.json');
    writeFileSync(changeProject, JSON.stringify({ media: 'change.webm',
      segments: [{ start: 0, end: 4000, text: '变画幅 OwO' }],
      waveform: generateWaveformPayload(4000) }));
    changeServer = await startServer(changeProject, changeMedia, await findFreePort());
  }
});

test.afterAll(async () => {
  await anamorphicServer?.stop();
  await changeServer?.stop();
  await audioServer?.stop();
  await portraitServer?.stop();
  await server?.stop();
  if (tempDir) cleanupTempDir(tempDir);
});

async function gotoEditor(page, url) {
  await disableOnboarding(page);
  await page.goto(url);
  await page.waitForFunction(() => {
    const media = document.getElementById('player');
    return media && (media.tagName !== 'VIDEO' || media.videoWidth > 0);
  });
}

async function toggleGuides(page, checked) {
  await openSettingsPage(page, 'subtitle-preview');
  await page.locator('#safe-area-guides-toggle').setChecked(checked);
  await closeSettingsPanels(page);
}

// 与 ass-frame-preview.spec.mjs 相同的真实入口：设置开关开启 ASS 模式，再经
// 实际画面窗口打开「暂停时叠加到主播放器」。
async function enableAss(page) {
  await openSettingsPage(page, 'subtitle-style');
  await page.locator('#ass-mode-toggle').check();
  await closeSettingsPanels(page);
}

async function enableStage(page) {
  // 暂停叠加实际帧是窗口内开关且默认关闭；舞台相关断言先打开它。
  await openSettingsPage(page, 'subtitle-style');
  await page.locator('#ass-frame-preview-open').click();
  await page.locator('#ass-frame-stage-toggle').check();
  await page.locator('#ass-frame-window-close').click();
  await closeSettingsPanels(page);
}

async function seek(page, seconds) {
  await page.evaluate((time) => { window.MaweCoreState.player.currentTime = time; }, seconds);
  await expect.poll(() => page.evaluate(() => window.MaweCoreState.player.seeking)).toBe(false);
}

// 视频实际绘制矩形（object-fit: contain 的 contain 数学），与被测实现同一公式。
async function expectedDisplayRect(page) {
  return page.evaluate(() => {
    const player = document.getElementById('player');
    const stage = document.querySelector('.player-stage');
    const elementRect = player.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const scale = Math.min(elementRect.width / player.videoWidth, elementRect.height / player.videoHeight);
    const width = player.videoWidth * scale;
    const height = player.videoHeight * scale;
    return {
      left: elementRect.left - stageRect.left + (elementRect.width - width) / 2,
      top: elementRect.top - stageRect.top + (elementRect.height - height) / 2,
      width, height,
    };
  });
}

// ASS 暂停实际帧 PNG 的实际绘制矩形（object-fit: contain 的 contain 数学），
// 与被测实现同一公式；固有尺寸取自已载入的 #ass-stage-frame。
async function expectedAssFrameRect(page) {
  return page.evaluate(() => {
    const frame = document.getElementById('ass-stage-frame');
    const stage = document.querySelector('.player-stage');
    const elementRect = frame.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const scale = Math.min(elementRect.width / frame.naturalWidth, elementRect.height / frame.naturalHeight);
    const width = frame.naturalWidth * scale;
    const height = frame.naturalHeight * scale;
    return {
      left: elementRect.left - stageRect.left + (elementRect.width - width) / 2,
      top: elementRect.top - stageRect.top + (elementRect.height - height) / 2,
      width, height,
    };
  });
}

async function guidesGeometry(page) {
  return page.evaluate(() => {
    const layer = document.getElementById('safe-area-guides');
    const stageRect = document.querySelector('.player-stage').getBoundingClientRect();
    // 层的定位坐标系是 stage（与 expectedDisplayRect 同系）；换算后再比较。
    const relative = (rect) => ({ left: rect.left - stageRect.left, top: rect.top - stageRect.top,
      width: rect.width, height: rect.height, x: rect.left - stageRect.left, y: rect.top - stageRect.top });
    const rectOf = (selector) => {
      const rect = layer.querySelector(selector)?.getBoundingClientRect();
      return rect ? relative(rect) : null;
    };
    return {
      hidden: layer.hidden,
      layer: relative(layer.getBoundingClientRect()),
      outer: rectOf('.safe-area-outer'),
      inner: rectOf('.safe-area-inner'),
      ticks: [...layer.querySelectorAll('.safe-area-tick')]
        .map(tick => relative(tick.getBoundingClientRect())),
      pointerEvents: getComputedStyle(layer).pointerEvents,
      zIndex: getComputedStyle(layer).zIndex,
    };
  });
}

function closeTo(actual, expected, tolerance = 1.5) {
  return Math.abs(actual - expected) <= tolerance;
}

// 轮询到布局过渡（全屏切换）后的稳定几何，再做结构断言；display 允许传入
// ASS 暂停实际帧 PNG 的绘制矩形（非视频矩形）作为对照基准。
async function expectGuidesMatchDisplayRect(page, display = null) {
  display = display || await expectedDisplayRect(page);
  await expect.poll(async () => {
    const guides = await guidesGeometry(page);
    if (guides.hidden) return Number.POSITIVE_INFINITY;
    return Math.max(...['left', 'top', 'width', 'height'].map(key => Math.abs(guides.layer[key] - display[key])));
  }, { timeout: 10_000 }).toBeLessThanOrEqual(1.5);
  const guides = await guidesGeometry(page);
  expect(guides.hidden).toBe(false);
  expect(guides.pointerEvents).toBe('none');
  // 外框 = 层盒四边内缩 5%（左右按宽度、上下按高度）；内框 10%。
  expect(closeTo(guides.outer.x - guides.layer.x, display.width * 0.05)).toBe(true);
  expect(closeTo(guides.outer.y - guides.layer.y, display.height * 0.05)).toBe(true);
  expect(closeTo(guides.outer.width, display.width * 0.9)).toBe(true);
  expect(closeTo(guides.outer.height, display.height * 0.9)).toBe(true);
  expect(closeTo(guides.inner.x - guides.layer.x, display.width * 0.1)).toBe(true);
  expect(closeTo(guides.inner.y - guides.layer.y, display.height * 0.1)).toBe(true);
  expect(closeTo(guides.inner.width, display.width * 0.8)).toBe(true);
  expect(closeTo(guides.inner.height, display.height * 0.8)).toBe(true);
  // 内框四边中点各一条刻线：短刻线（约 14px 屏幕像素）横跨内框边线，
  // 垂直刻线的中点落在水平中线，水平刻线的中点落在垂直中线。
  expect(guides.ticks).toHaveLength(4);
  for (const tick of guides.ticks) {
    if (tick.height > tick.width) {
      expect(closeTo(tick.x + tick.width / 2 - guides.layer.x, guides.layer.width / 2)).toBe(true);
      expect(tick.height).toBeGreaterThanOrEqual(12);
      expect(tick.height).toBeLessThanOrEqual(18);
    } else {
      expect(closeTo(tick.y + tick.height / 2 - guides.layer.y, guides.layer.height / 2)).toBe(true);
      expect(tick.width).toBeGreaterThanOrEqual(12);
      expect(tick.width).toBeLessThanOrEqual(18);
    }
  }
  return guides;
}

test('defaults to off, enables in place, and matches the displayed video rect', async ({ page }) => {
  await gotoEditor(page, server.url);
  await expect(page.locator('#safe-area-guides-toggle')).not.toBeChecked();
  await expect(page.locator('#safe-area-guides')).toBeHidden();

  await toggleGuides(page, true);
  await expectGuidesMatchDisplayRect(page);

  // 参考线不拦截指针：视频画面中心命中的仍是视频元素，点击可切换播放/暂停。
  const center = await page.evaluate(() => {
    const rect = document.getElementById('safe-area-guides').getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  const hit = await page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    return { id: element?.id, tag: element?.tagName };
  }, center);
  expect(hit).toEqual({ id: 'player', tag: 'VIDEO' });
  const pausedBefore = await page.evaluate(() => document.getElementById('player').paused);
  await page.mouse.click(center.x, center.y);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').paused))
    .toBe(!pausedBefore);

  await toggleGuides(page, false);
  await expect(page.locator('#safe-area-guides')).toBeHidden();
  await toggleGuides(page, true);
  await expect(page.locator('#safe-area-guides')).toBeVisible();
});

test('remembers the choice across reloads', async ({ page }) => {
  await gotoEditor(page, server.url);
  await toggleGuides(page, true);
  await page.reload();
  await page.waitForFunction(() => document.getElementById('player')?.videoWidth > 0);
  await expect(page.locator('#safe-area-guides-toggle')).toBeChecked();
  await expectGuidesMatchDisplayRect(page);
});

test('portrait media with pillarboxing follows the displayed rect', async ({ page }) => {
  await gotoEditor(page, portraitServer.url);
  await toggleGuides(page, true);
  const guides = await expectGuidesMatchDisplayRect(page);
  // 竖屏画面在横向播放器单元里留黑在左右：层盒窄于视频元素盒且高大于宽。
  expect(guides.layer.height).toBeGreaterThan(guides.layer.width);
  const elementWidth = await page.evaluate(() => document.getElementById('player').getBoundingClientRect().width);
  expect(guides.layer.width).toBeLessThan(elementWidth - 1);
});

test('audio-only media keeps the guides hidden', async ({ page }) => {
  await gotoEditor(page, audioServer.url);
  await toggleGuides(page, true);
  await expect(page.locator('#safe-area-guides')).toBeHidden();
});

test('audio-only media keeps the guides hidden even with a loaded green-screen ASS pause frame', async ({ page }) => {
  // 纯音频时 ASS 实际帧按 greenScreenPreview 出绿幕并显示在主播放器：
  // 「所见画面」是绿幕而非视频，参考线必须按「没有视频时不显示」保持隐藏，
  // 不得锚到绿幕 PNG 的绘制矩形。
  test.skip(!anamorphicServer, 'Requires a libass-enabled FFmpeg');
  await stubAssFontCoverage(page);
  await gotoEditor(page, audioServer.url);
  await toggleGuides(page, true);
  await enableAss(page);
  await enableStage(page);
  await seek(page, 1.5);
  const frame = page.locator('#ass-stage-frame');
  await expect(frame).toBeVisible();
  // 绿幕帧已加载（非零固有尺寸）：此时参考线仍必须隐藏。
  await expect.poll(() => frame.evaluate((el) => el.naturalWidth > 0 && el.naturalHeight > 0)).toBe(true);
  await expect(page.locator('#safe-area-guides')).toBeHidden();
});

test('fullscreen keeps following the displayed rect', async ({ page }) => {
  await gotoEditor(page, server.url);
  await toggleGuides(page, true);
  await page.locator('#media-fullscreen').click();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
  await expectGuidesMatchDisplayRect(page);
  await page.locator('#media-fullscreen').click();
  await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
  await expectGuidesMatchDisplayRect(page);
});

test('switching media re-anchors the guides to the new player element', async ({ page }) => {
  await gotoEditor(page, server.url);
  await toggleGuides(page, true);
  await expectGuidesMatchDisplayRect(page);
  // 走真实加载路径（#load-media-file change → loadMediaFile）：播放器元素会被
  // 替换，参考线必须重新挂到新元素并跟随新画幅（竖屏）。
  await page.locator('#load-media-file').setInputFiles(join(tempDir, 'portrait.mp4'));
  await page.waitForFunction(() => document.getElementById('player')?.videoWidth === 360);
  await expectGuidesMatchDisplayRect(page);
  const swapped = await page.evaluate(() => ({
    tag: document.getElementById('player').tagName,
    guidesParent: document.getElementById('safe-area-guides').parentElement.className,
    layerRatio: (() => {
      const layer = document.getElementById('safe-area-guides').getBoundingClientRect();
      return Math.round((layer.width / layer.height) * 100) / 100;
    })(),
  }));
  expect(swapped.tag).toBe('VIDEO');
  expect(swapped.guidesParent).toContain('player-stage');
  expect(swapped.layerRatio).toBeCloseTo(9 / 16, 1);
});

test('follows a mid-stream resolution change via the video element resize event', async ({ page }) => {
  test.skip(!hasVp9Encoder, 'Requires a libvpx-vp9 FFmpeg to build a resolution-changing WebM');
  await gotoEditor(page, changeServer.url);
  await toggleGuides(page, true);
  await expectGuidesMatchDisplayRect(page);
  // 固定视频元素盒：默认布局下固有尺寸变化会连带轻微重排（实测 377x186→377x190），
  // ResizeObserver 会掩盖缺失的监听；钉住盒子才是「盒不变而固有尺寸变化」的
  // 纯 resize 事件场景，事件仍由浏览器真实触发（不做事件 mock）。
  await page.evaluate(() => {
    const player = document.getElementById('player');
    const rect = player.getBoundingClientRect();
    player.style.height = `${rect.height}px`;
  });
  // 播放跨过 2s 画幅切换点：loadedmetadata 不再触发、布局盒未变，只有
  // <video> 的 resize 事件能触发刷新。
  await page.evaluate(() => { document.getElementById('player').currentTime = 1; });
  await page.locator('#media-play-toggle').click();
  await page.waitForFunction(() => document.getElementById('player')?.videoWidth === 360, null, { timeout: 15000 });
  await expectGuidesMatchDisplayRect(page);
  const ratio = await page.evaluate(() => {
    const layer = document.getElementById('safe-area-guides').getBoundingClientRect();
    return Math.round((layer.width / layer.height) * 100) / 100;
  });
  expect(ratio).toBeCloseTo(9 / 16, 1);
  await page.locator('#media-play-toggle').click();
});

test('custom layout keeps contain drawing and the guides follow the displayed rect', async ({ page }) => {
  // Greptile 曾质疑自定义布局把播放器移入嵌套容器后
  // `.editor-workspace > .player-wrap video { object-fit: contain }` 不再匹配、
  // 视频会按 fill 铺满。走真实「编辑布局」入口复现：播放器确实进入
  // .layout-module-slot，但 video 的计算样式仍是 contain（HTML 渲染规则给
  // video 的 UA 默认绘制方式），参考线层盒与实际绘制矩形保持一致。
  await gotoEditor(page, portraitServer.url);
  await toggleGuides(page, true);
  await page.locator('#layout-edit-toggle').click();
  await expect.poll(() => page.evaluate(() =>
    document.querySelector('.editor-workspace').classList.contains('layout-custom'))).toBe(true);
  const layout = await page.evaluate(() => ({
    objectFit: getComputedStyle(document.getElementById('player')).objectFit,
    insideModuleSlot: Boolean(document.querySelector('.layout-module-slot .player-wrap')),
    workspaceDirectChild: Boolean(document.querySelector('.editor-workspace > .player-wrap')),
  }));
  expect(layout.insideModuleSlot).toBe(true);
  expect(layout.workspaceDirectChild).toBe(false);
  expect(layout.objectFit).toBe('contain');
  // 不同比例素材（竖屏 360×640）：层盒 = 实际绘制矩形，比例等于素材画幅。
  const guides = await expectGuidesMatchDisplayRect(page);
  expect(Math.round((guides.layer.width / guides.layer.height) * 100) / 100)
    .toBeCloseTo(9 / 16, 1);
  await page.screenshot({ path: test.info().outputPath('safe-area-guides-custom-layout.png') });
});

test('paused ASS actual frame re-anchors the guides to the PNG rect; playback returns to the video rect', async ({ page }) => {
  test.skip(!anamorphicServer, 'Requires a libass-enabled FFmpeg');
  await stubAssFontCoverage(page);
  await gotoEditor(page, anamorphicServer.url);
  await toggleGuides(page, true);
  // 底层视频被 Chromium 报告为 720×640（360×640 存储 + setsar=2/1）：暂停
  // 且未叠加实际帧时参考线锚到视频显示矩形。
  await expectGuidesMatchDisplayRect(page);
  const videoRect = await expectedDisplayRect(page);

  // 走真实界面开启 ASS 模式与「暂停时叠加到主播放器」，暂停定位到字幕处。
  await enableAss(page);
  await enableStage(page);
  await seek(page, 1.5);
  const frame = page.locator('#ass-stage-frame');
  await expect(frame).toBeVisible();
  // libass PNG 保持解码尺寸 360×640：与视频显示尺寸不同，参考线必须跟随
  // 所见 PNG 的实际绘制矩形，而不是底层视频。
  await expect.poll(() => frame.evaluate((el) => [el.naturalWidth, el.naturalHeight]))
    .toEqual([360, 640]);
  await expect(page.locator('#overlay')).toBeHidden();
  const frameRect = await expectedAssFrameRect(page);
  // 两态画幅必须可区分：同一舞台上 PNG 绘制宽度约为视频矩形的一半。
  expect(frameRect.width).toBeLessThan(videoRect.width * 0.75);
  // 暂停（PNG）态：层盒与 5% / 10% 双框按 PNG 实际绘制矩形计算。
  const pausedGuides = await expectGuidesMatchDisplayRect(page, frameRect);
  // 叠放层级：参考线（z-index 5）压在实际帧（无 z-index）之上。
  const stacking = await page.evaluate(() => {
    const guides = document.getElementById('safe-area-guides');
    const frame = document.getElementById('ass-stage-frame');
    // 无 z-index 时 getComputedStyle 返回 "auto"：参与比较前按 0 处理。
    const zOf = (element) => {
      const value = Number(getComputedStyle(element).zIndex);
      return Number.isFinite(value) ? value : 0;
    };
    return {
      guidesZ: zOf(guides),
      frameZ: zOf(frame),
      guidesAfterFrame: !!(frame.compareDocumentPosition(guides) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  expect(stacking.guidesZ).toBeGreaterThan(stacking.frameZ);
  expect(stacking.guidesAfterFrame).toBe(true);
  await page.screenshot({ path: test.info().outputPath('safe-area-guides-ass-frame-paused.png') });
  await test.info().attach('safe-area-anchor-measurements', { body: JSON.stringify({
    videoDisplayRect: videoRect, assFrameRect: frameRect,
    guidesLayerPaused: pausedGuides.layer,
  }, null, 2), contentType: 'application/json' });

  // 恢复播放：实际帧隐藏，参考线切回视频实际绘制矩形，5% / 10% 边距按
  // 视频显示尺寸重新计算。
  await page.evaluate(() => window.MaweCoreState.player.play());
  await expect(frame).toBeHidden();
  const playingGuides = await expectGuidesMatchDisplayRect(page);
  // 层盒确实从 PNG 矩形回到了更宽的视频矩形。
  expect(playingGuides.layer.width).toBeGreaterThan(frameRect.width * 1.25);
  await page.screenshot({ path: test.info().outputPath('safe-area-guides-ass-frame-playing.png') });
});
