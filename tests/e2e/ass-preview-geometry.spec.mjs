import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, generateWaveformPayload,
  makeTempDir, startServer } from './helpers.mjs';

let tempDir;
let server;
let portraitServer;
let audioServer;
test.beforeAll(async () => {
  tempDir = makeTempDir('ass-preview-geometry');
  const media = join(tempDir, 'video.mp4');
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=640x360:d=4:r=10', '-c:v', 'libx264', '-y', media]);
  const project = join(tempDir, 'project.json');
  writeFileSync(project, JSON.stringify({ media: 'video.mp4',
    segments: [{ start: 0, end: 4000, text: 'ASS 字幕预览 OwO' }],
    waveform: generateWaveformPayload(4000) }));
  server = await startServer(project, media, await findFreePort());
  const portraitMedia = join(tempDir, 'portrait.mp4');
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=black:s=360x640:d=4:r=10', '-c:v', 'libx264', '-y', portraitMedia]);
  const portraitProject = join(tempDir, 'portrait.json');
  writeFileSync(portraitProject, JSON.stringify({ media: 'portrait.mp4',
    segments: [{ start: 0, end: 4000, text: '竖屏字幕 OwO' }],
    waveform: generateWaveformPayload(4000) }));
  portraitServer = await startServer(portraitProject, portraitMedia, await findFreePort());
  const audioMedia = join(tempDir, 'audio.wav');
  generateWav(audioMedia, 4);
  const audioProject = join(tempDir, 'audio.json');
  writeFileSync(audioProject, JSON.stringify({ media: 'audio.wav',
    segments: [{ start: 0, end: 4000, text: '纯音频字幕 OwO' }],
    waveform: generateWaveformPayload(4000) }));
  audioServer = await startServer(audioProject, audioMedia, await findFreePort());
});
test.afterAll(async () => {
  await portraitServer?.stop(); await server?.stop(); await audioServer?.stop();
  if (tempDir) cleanupTempDir(tempDir);
});

async function prepare(page, url = server.url, videoWidth = 640) {
  await disableOnboarding(page);
  await page.goto(url);
  await page.waitForFunction(width => window.MaweCoreState?.player?.videoWidth === width, videoWidth);
  await page.evaluate(() => {
    MaweSettings.EDITOR_SETTINGS.assMode = true;
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
  });
}

test('paused video refreshes resized ASS geometry during repeated layout events', async ({ page }) => {
  await prepare(page);
  const frames = await page.evaluate(async () => {
    const player = MaweCoreState.player;
    const overlay = MaweDom.overlayEl;
    player.style.width = '240px';
    player.style.height = '135px';
    const result = [];
    for (let i = 0; i < 8; i++) {
      window.dispatchEvent(new Event('resize'));
      await new Promise(resolve => requestAnimationFrame(resolve));
      result.push({ width: overlay.getBoundingClientRect().width,
        height: overlay.getBoundingClientRect().height });
    }
    return result;
  });
  expect(frames[1].width).toBeCloseTo(240, 0);
  expect(frames[1].height).toBeCloseTo(135, 0);
  for (const frame of frames.slice(1)) expect(frame.width / frame.height).toBeCloseTo(16 / 9, 3);
});

test('sample fits a narrow card without changing its aspect ratio', async ({ page }) => {
  await prepare(page);
  const sizes = await page.evaluate(() => {
    const card = document.createElement('div');
    card.className = 'ass-style-preview-card';
    card.style.cssText = 'width:260px;box-sizing:border-box';
    const canvas = document.createElement('canvas');
    canvas.id = 'ass-style-preview-sample';
    card.append(canvas);
    document.body.append(card);
    MaweAssCanvas.renderSample(canvas, AsrEditorUtils.assStyleForId(
      AsrEditorUtils.defaultAssStyleLibrary(), 'ass'), 'ASS 字幕预览 OwO');
    const bounds = canvas.getBoundingClientRect();
    const result = { width: bounds.width, height: bounds.height, ratio: canvas.width / canvas.height,
      scroll: card.scrollWidth, client: card.clientWidth };
    card.remove();
    return result;
  });
  expect(sizes.scroll).toBeLessThanOrEqual(sizes.client);
  expect(sizes.width / sizes.height).toBeCloseTo(sizes.ratio, 2);
});

for (const portrait of [false, true]) {
  test(`native fullscreen keeps ${portrait ? 'portrait' : 'landscape'} video and ASS Canvas geometry aligned`, async ({ page }) => {
    await prepare(page, portrait ? portraitServer.url : server.url, portrait ? 360 : 640);
    const telemetry = [];
    try {
      for (const playing of [false, true]) {
        await page.evaluate(async play => {
          if (play) await MaweCoreState.player.play(); else MaweCoreState.player.pause();
        }, playing);
        for (const fullscreen of [true, false]) {
          await page.locator('#media-fullscreen').click();
          await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(fullscreen);
          const frames = await page.evaluate(async () => {
            const result = [];
            for (let i = 0; i < 8; i++) {
              await new Promise(resolve => requestAnimationFrame(resolve));
              const video = MaweCoreState.player;
              const stage = MaweDom.playerStage.getBoundingClientRect();
              const overlay = MaweDom.overlayEl.getBoundingClientRect();
              const canvas = document.querySelector('.ass-preview-canvas').getBoundingClientRect();
              const aspect = video.videoWidth / video.videoHeight;
              result.push({ timestamp: performance.now(), inline: { width: MaweDom.overlayEl.style.width,
                height: MaweDom.overlayEl.style.height, left: MaweDom.overlayEl.style.left, top: MaweDom.overlayEl.style.top }, stage: [stage.width, stage.height], video: [video.videoWidth, video.videoHeight],
                overlay: [overlay.width, overlay.height], canvas: [canvas.width, canvas.height],
                expected: [Math.min(stage.width, stage.height * aspect), Math.min(stage.height, stage.width / aspect)] });
            }
            return result;
          });
          telemetry.push({ playing, fullscreen, frames });
          for (const frame of frames.slice(1)) {
            expect(frame.overlay[0]).toBeCloseTo(frame.expected[0], 0);
            expect(frame.overlay[1]).toBeCloseTo(frame.expected[1], 0);
            expect(frame.canvas[0] / frame.canvas[1]).toBeCloseTo(frame.video[0] / frame.video[1], 3);
          }
        }
      }
    } finally {
      const artifacts = join(process.cwd(), '.artifacts', 'ass-preview-geometry');
      mkdirSync(artifacts, { recursive: true });
      const telemetryJson = JSON.stringify(telemetry, null, 2);
      writeFileSync(join(artifacts, `${portrait ? 'portrait' : 'landscape'}-frames.json`), telemetryJson);
      writeFileSync(test.info().outputPath('fullscreen-frames.json'), telemetryJson);
      await page.screenshot({ path: join(artifacts, `${portrait ? 'portrait' : 'landscape'}.png`) }).catch(() => {});
    }
  });
}

test('failed cross-type media import restores observation of the original video', async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.ResizeObserver;
    window.__resizeObservers = [];
    window.ResizeObserver = class extends Original {
      constructor(callback) { super(callback); this.targets = new Set(); window.__resizeObservers.push(this); }
      observe(target, options) { this.targets.add(target); return super.observe(target, options); }
      unobserve(target) { this.targets.delete(target); return super.unobserve(target); }
      disconnect() { this.targets.clear(); return super.disconnect(); }
    };
  });
  await prepare(page);
  const result = await page.evaluate(async () => {
    const original = MaweCoreState.player;
    const observer = window.__resizeObservers.find(item => item.targets.has(original));
    const imported = await MaweMediaLoad.loadMediaFile(new File(['invalid audio data'], 'invalid.wav', { type: 'audio/wav' }));
    return { imported, restored: MaweCoreState.player === original,
      attached: document.getElementById('player') === original,
      observed: observer.targets.has(original),
      detachedTargets: [...observer.targets].filter(target => !target.isConnected).length };
  });
  expect(result).toEqual({ imported: false, restored: true, attached: true,
    observed: true, detachedTargets: 0 });
});

test('paused viewport resize and video replacement retain one ASS observer and one queued refresh', async ({ page }) => {
  await page.addInitScript(() => {
    const BrowserResizeObserver = window.ResizeObserver;
    window.__videoObservation = new Map();
    window.ResizeObserver = class extends BrowserResizeObserver {
      observe(target, options) {
        if (target instanceof HTMLVideoElement) {
          const targets = window.__videoObservation.get(this) || new Set();
          targets.add(target);
          window.__videoObservation.set(this, targets);
        }
        super.observe(target, options);
      }
      unobserve(target) {
        window.__videoObservation.get(this)?.delete(target);
        super.unobserve(target);
      }
    };
  });
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => window.MaweCoreState?.player?.videoWidth === 640);
  const assToggle = page.locator('#ass-mode-quick-toggle');
  await assToggle.click();
  await expect(assToggle).toHaveAttribute('aria-pressed', 'true');
  const overlay = page.locator('#overlay');
  const originalWidth = await overlay.evaluate(el => el.getBoundingClientRect().width);
  await page.setViewportSize({ width: 850, height: 680 });
  await expect.poll(() => overlay.evaluate(el => el.getBoundingClientRect().width)).not.toBe(originalWidth);
  await expect.poll(() => page.evaluate(() => {
    const stage = MaweDom.playerStage.getBoundingClientRect();
    return Math.abs(MaweDom.overlayEl.getBoundingClientRect().width - Math.min(stage.width, stage.height * 16 / 9));
  })).toBeLessThan(1);

  const queued = await page.evaluate(() => {
    const frame = window.requestAnimationFrame;
    const timer = window.setTimeout;
    let frames = 0;
    let timers = 0;
    window.requestAnimationFrame = callback => { frames++; return frame(callback); };
    window.setTimeout = (callback, delay) => { if (delay === 100) timers++; return timer(callback, delay); };
    try {
      for (let i = 0; i < 10; i++) MaweAssPreviewRefresh.scheduleAssSubtitlePreviewRefresh();
      return { frames, timers };
    } finally {
      window.requestAnimationFrame = frame;
      window.setTimeout = timer;
    }
  });
  expect(queued.frames).toBeLessThanOrEqual(1);
  expect(queued.timers).toBeLessThanOrEqual(1);

  await page.evaluate(() => {
    window.__initialPlayer = MaweCoreState.player;
    window.__assObserver = [...window.__videoObservation].find(([, targets]) => targets.has(window.__initialPlayer))[0];
  });
  const audio = join(tempDir, 'interim.wav');
  generateWav(audio, 4);
  const mediaInput = page.locator('#load-media-file');
  await mediaInput.setInputFiles(audio);
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.tagName)).toBe('AUDIO');
  await mediaInput.setInputFiles(join(tempDir, 'portrait.mp4'));
  await expect.poll(() => page.evaluate(() => ({
    width: MaweCoreState.player.videoWidth,
    paused: MaweCoreState.player.paused,
    attached: MaweCoreState.player !== window.__initialPlayer && MaweCoreState.player.isConnected,
    targets: [...window.__videoObservation.get(window.__assObserver)].map(target => target === MaweCoreState.player),
    // ASS 刷新与安全区参考线各观察一次；两者都必须从旧 video 解绑，不能重复登记。
    observers: [...window.__videoObservation.values()].filter(targets => targets.has(MaweCoreState.player)).length,
  }))).toEqual({ width: 360, paused: true, attached: true, targets: [true], observers: 2 });
  await assToggle.click();
  await expect.poll(() => page.evaluate(() => MaweSettings.EDITOR_SETTINGS.assMode)).toBe(false);
  await expect(page.locator('.ass-preview-canvas')).toBeHidden();
});

test('real resize observers never replace the ASS Canvas box with CSS subtitle geometry', async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.ResizeObserver;
    window.__assResizeEvents = [];
    window.ResizeObserver = class extends Original {
      constructor(callback) {
        super((entries, observer) => {
          callback(entries, observer);
          if (window.MaweSettings?.EDITOR_SETTINGS?.assMode === true && window.MaweDom?.overlayEl) {
            window.__assResizeEvents.push({ time: performance.now(), width: MaweDom.overlayEl.style.width,
              height: MaweDom.overlayEl.style.height, targets: entries.map(entry => entry.target.id || entry.target.className) });
          }
        });
      }
    };
  });
  await prepare(page);
  await page.evaluate(() => {
    window.__assResizeEvents.length = 0;
    MaweDom.playerStage.style.width = '80%';
  });
  await expect.poll(() => page.evaluate(() => window.__assResizeEvents.length)).toBeGreaterThan(0);
  const events = await page.evaluate(() => window.__assResizeEvents);
  const artifacts = join(process.cwd(), '.artifacts', 'ass-preview-geometry');
  mkdirSync(artifacts, { recursive: true });
  const eventJson = JSON.stringify(events, null, 2);
  writeFileSync(join(artifacts, 'resize-observer-writes.json'), eventJson);
  writeFileSync(test.info().outputPath('resize-observer-writes.json'), eventJson);
  expect(events.filter(event => event.width.endsWith('%') || event.height.endsWith('%'))).toEqual([]);
});

test('ASS stores CSS geometry without applying it and restores it immediately when disabled', async ({ page }) => {
  await prepare(page);
  const result = await page.evaluate(() => {
    const geometry = { x: .2, y: .3, width: .4, height: .2 };
    const style = () => ({ left: MaweDom.overlayEl.style.left, top: MaweDom.overlayEl.style.top,
      width: MaweDom.overlayEl.style.width, height: MaweDom.overlayEl.style.height });
    const before = style();
    MawePreviewGeometry.setPreviewGeometry(geometry);
    const duringAss = style();
    MaweSettings.EDITOR_SETTINGS.assMode = false;
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
    const restored = style();
    MawePreviewGeometry.applyPreviewGeometryToDom({ x: .1, y: .1, width: .5, height: .3 });
    return { before, duringAss, restored, ordinaryCss: style() };
  });
  expect(result.duringAss).toEqual(result.before);
  expect(result.restored).toEqual({ left: '20%', top: '30%', width: '40%', height: '20%' });
  expect(result.ordinaryCss).toEqual({ left: '10%', top: '10%', width: '50%', height: '30%' });
});

// === 过窄/过扁播放器中的即时 ASS 预览 ===
// 断言用屏幕坐标与 canvas 内外宽高比对齐实际画面矩形，而非 CSS 内联值。

async function measurePreview(page) {
  return page.evaluate(() => {
    const rect = element => {
      const { left, top, width, height } = element.getBoundingClientRect();
      return { left, top, width, height };
    };
    const stage = rect(MaweDom.playerStage);
    const media = MaweCoreState.player;
    const canvas = document.querySelector('.ass-preview-canvas');
    const video = media.tagName === 'VIDEO';
    const box = video ? rect(media) : stage;
    const [width, height] = video ? [media.videoWidth, media.videoHeight] : [1920, 1080];
    const scale = Math.min(box.width / width, box.height / height);
    const picture = { width: width * scale, height: height * scale,
      left: box.left + (box.width - width * scale) / 2, top: box.top + (box.height - height * scale) / 2 };
    return { stage, picture, overlay: rect(MaweDom.overlayEl), canvasOuter: rect(canvas),
      canvasInner: [canvas.width, canvas.height] };
  });
}

function onPicture(sample, epsilon = 1) {
  return ['left', 'top', 'width', 'height'].every(key =>
    Math.abs(sample.overlay[key] - sample.picture[key]) < epsilon
    && Math.abs(sample.canvasOuter[key] - sample.picture[key]) < epsilon);
}

async function expectPreviewOnPicture(page) {
  let last = null;
  try {
    await expect.poll(async () => {
      last = await measurePreview(page);
      return onPicture(last);
    }, { timeout: 4000 }).toBe(true);
    return last;
  } catch (error) {
    error.message += `\nlast sample: ${JSON.stringify(last)}`;
    throw error;
  }
}

// 真实指针拖动「播放器 ↔ 当前字幕」分割条（wave-right 行顶 resizer，
// workspace.js 钳制 12–76%），不注入 CSS。
async function dragRowTopResizer(page, targetY) {
  const box = await page.locator('#layout-resizer-h1').boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, targetY, { steps: 12 });
  await page.mouse.up();
}

async function saveTelemetry(page, testInfo, name, telemetry, shot) {
  const artifacts = join(process.cwd(), '.artifacts', 'ass-preview-geometry');
  mkdirSync(artifacts, { recursive: true });
  const json = JSON.stringify(telemetry, null, 2);
  writeFileSync(join(artifacts, `${name}.json`), json);
  writeFileSync(testInfo.outputPath(`${name}.json`), json);
  if (shot) await page.screenshot({ path: join(artifacts, `${name}-${shot}.png`) });
}

test('real resizer drag hides a too-flat ASS Canvas and recovers on the picture', async ({ page }) => {
  await prepare(page);
  const telemetry = [];
  try {
    telemetry.push({ phase: 'baseline', ...await expectPreviewOnPicture(page) });
    await dragRowTopResizer(page, await page.evaluate(
      () => document.querySelector('.editor-workspace').getBoundingClientRect().top + 4));
    await expect(page.locator('#overlay')).toBeHidden();
    const sample = await measurePreview(page);
    telemetry.push({ phase: 'flat-paused', ...sample });
    // 场景自证：真实拖动把画面高度压到 48px 以下并稳定停住。
    expect(sample.stage.height).toBeLessThan(48);
    expect(sample.picture.height).toBeLessThan(48);
    // 极短的真实布局过渡不应以原生 PlayRes 溢出；稳定后由观察器重新绘制。
    expect(sample.overlay).toMatchObject({ width: 0, height: 0 });
    await page.screenshot({ path: test.info().outputPath('landscape-flat.png') });
    // 播放中的稳定小态同样对齐（每帧刷新不再冻结旧几何）。
    await page.evaluate(async () => {
      MaweCoreState.player.playbackRate = 0.25;
      await MaweCoreState.player.play();
    });
    await expect(page.locator('#overlay')).toBeHidden();
    telemetry.push({ phase: 'flat-playing', ...await measurePreview(page) });
    // 拖回恢复：画面回到可用高度后重新对齐，尺寸随之变大。
    await dragRowTopResizer(page, await page.evaluate(() => {
      const rect = document.querySelector('.editor-workspace').getBoundingClientRect();
      return rect.top + rect.height * 0.4;
    }));
    const restored = await expectPreviewOnPicture(page);
    telemetry.push({ phase: 'restored-playing', ...restored });
    expect(restored.overlay.height).toBeGreaterThan(48);
    expect(await page.evaluate(() => MaweCoreState.player.paused)).toBe(false);
  } finally {
    await saveTelemetry(page, test.info(), 'flat-drag-landscape', telemetry, 'restored');
  }
});

test('real resizer drag hides a too-flat portrait ASS Canvas and recovers on the picture', async ({ page }) => {
  await prepare(page, portraitServer.url, 360);
  const telemetry = [];
  try {
    await expectPreviewOnPicture(page);
    await dragRowTopResizer(page, await page.evaluate(
      () => document.querySelector('.editor-workspace').getBoundingClientRect().top + 4));
    await expect(page.locator('#overlay')).toBeHidden();
    const sample = await measurePreview(page);
    telemetry.push({ phase: 'flat-paused', ...sample });
    expect(sample.picture.height).toBeLessThan(48);
    expect(sample.picture.width).toBeLessThan(48);
    // 低于 48px 时画布不以竖屏 PlayRes 1:1 绘制，避免溢出。
    expect(sample.overlay).toMatchObject({ width: 0, height: 0 });
    await page.screenshot({ path: test.info().outputPath('portrait-flat.png') });
    await dragRowTopResizer(page, await page.evaluate(() => {
      const rect = document.querySelector('.editor-workspace').getBoundingClientRect();
      return rect.top + rect.height * 0.4;
    }));
    const restored = await expectPreviewOnPicture(page);
    telemetry.push({ phase: 'restored', ...restored });
    expect(restored.overlay.height).toBeGreaterThan(48);
    expect(restored.canvasOuter.width / restored.canvasOuter.height).toBeCloseTo(360 / 640, 2);
  } finally {
    await saveTelemetry(page, test.info(), 'flat-drag-portrait', telemetry, 'restored');
  }
});

test('opening ASS mode in an already-flat player never paints native PlayRes 1:1', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(width => window.MaweCoreState?.player?.videoWidth === width, 640);
  // 先拖扁，再经工具栏快捷开关首次打开 ASS（真实用户路径，无历史几何）。
  await dragRowTopResizer(page, await page.evaluate(
    () => document.querySelector('.editor-workspace').getBoundingClientRect().top + 4));
  await expect(page.locator('.ass-preview-canvas')).toHaveCount(0);
  await page.locator('#ass-mode-quick-toggle').click();
  await expect(page.locator('#overlay')).toBeHidden();
  // 进入时尚未创建 canvas，避免首次小面积渲染成原生 PlayRes。
  await expect(page.locator('.ass-preview-canvas')).toHaveCount(0);
  const geometry = await page.evaluate(() => ({
    stageHeight: MaweDom.playerStage.getBoundingClientRect().height,
    playerHeight: MaweCoreState.player.getBoundingClientRect().height,
  }));
  expect(geometry.playerHeight).toBeLessThan(48);
  await saveTelemetry(page, test.info(), 'first-open-flat', [geometry], 'opened');
});

test('pure audio scales the ASS PlayRes canvas uniformly and centered in the player area', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(audioServer.url);
  await page.waitForFunction(() => Boolean(window.MawePlaybackLoop)
    && window.MaweCoreState?.player?.tagName === 'AUDIO');
  await page.evaluate(() => {
    MaweSettings.EDITOR_SETTINGS.assMode = true;
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
  });
  const samples = [];
  for (const [width, height] of [[300, 60], [60, 150]]) {
    await page.locator('.player-stage').evaluate((stage, dimensions) => {
      Object.assign(stage.style, { width: `${dimensions[0]}px`, height: `${dimensions[1]}px`, flex: 'none' });
    }, [width, height]);
    const sample = await expectPreviewOnPicture(page);
    expect(sample.stage).toMatchObject({ width, height });
    expect(sample.canvasInner).toEqual([1920, 1080]);
    expect(sample.canvasOuter.width / 1920).toBeCloseTo(sample.canvasOuter.height / 1080, 4);
    samples.push(sample);
    await page.screenshot({ path: test.info().outputPath(`audio-${width}x${height}.png`) });
  }
  await saveTelemetry(page, test.info(), 'audio-letterbox', samples);
});

test('forced ultra-narrow stage hides ASS until a usable picture returns (CSS injection)', async ({ page }) => {
  await prepare(page);
  // 真实 UI 无法把 wave-right 列拖到 48px 宽以下（列钳制 30–75%，≤820px
  // 还有最小高度保护）；极窄场景按任务约定显式注入并标注。
  await page.evaluate(() => { MaweDom.playerStage.style.width = '30px'; });
  await expect(page.locator('#overlay')).toBeHidden();
  const sample = await measurePreview(page);
  expect(sample.picture.width).toBeLessThan(48);
  expect(sample.picture.height).toBeLessThan(48);
  expect(sample.overlay).toMatchObject({ width: 0, height: 0 });
  // 模拟全屏等过渡中的短暂零面积：隐藏整个层（包括交互框），再恢复。
  await page.locator('.player-stage').evaluate(stage => { stage.style.width = '0'; });
  await expect(page.locator('#overlay')).toBeHidden();
  await page.locator('.player-stage').evaluate(stage => { stage.style.width = ''; });
  await expect(page.locator('.ass-preview-canvas')).toBeVisible();
  const restored = await expectPreviewOnPicture(page);
  expect(restored.overlay.width).toBeGreaterThan(48);
  await saveTelemetry(page, test.info(), 'forced-narrow', [sample, restored], 'restored');
});
