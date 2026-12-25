import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, generateWaveformPayload, makeTempDir, startServer } from './helpers.mjs';

let tempDir, server;
test.use({ deviceScaleFactor: 1.5 });
test.beforeAll(async () => {
  tempDir = makeTempDir('waveform-view');
  const media = join(tempDir, 'synthetic.wav');
  const project = join(tempDir, 'view.mosp');
  generateWav(media, 60);
  writeFileSync(project, JSON.stringify({ media, waveform: generateWaveformPayload(60000), segments:
    Array.from({ length: 40 }, (_, index) => ({ id: `view-${index}`, start: index * 1500, end: index * 1500 + 1200,
      text: '甲乙丙丁', items: Array.from('甲乙丙丁', (text, item) => ({ text, start: index * 1500 + item * 300, end: index * 1500 + (item + 1) * 300 })) })),
  }), 'utf8');
  server = await startServer(project, media, await findFreePort());
});

test('scrolling batches new row geometry before drawing and keeps retained Canvas and tail targets', async ({ page }) => {
  await page.locator('[data-waveform-mode="multi"]').click();
  await page.evaluate(async () => {
    const wave = MaweCoreState.waveformEditor;
    MaweWordTiming.setEnabled(true);
    // Deliberately choose a non-divisor of the 60 s fixture.
    wave.settings.secondsPerRow = 7;
    wave.settings.rowHeight = 192;
    wave.scroll.scrollTop = 0;
    wave.render();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const scroll = page.locator('#waveform-scroll');
  const box = await scroll.boundingBox();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.55);
  const before = await page.evaluate(() => {
    const wave = MaweCoreState.waveformEditor;
    const old = new Set(wave.renderedRows);
    const originalRect = Element.prototype.getBoundingClientRect;
    const originalDraw = wave.drawRow;
    const events = [];
    Element.prototype.getBoundingClientRect = function () {
      if (this.matches('.waveform-row') && !old.has(this)) events.push(`read:${this.dataset.rowIndex}`);
      return originalRect.call(this);
    };
    wave.drawRow = function (row, options) {
      if (!old.has(row)) events.push(`draw:${row.dataset.rowIndex}`);
      return originalDraw.call(this, row, options);
    };
    wave.renderedRows.at(-1).querySelector('canvas').dataset.testIdentity = 'retained';
    window.readDrawProbe = () => {
      Element.prototype.getBoundingClientRect = originalRect;
      wave.drawRow = originalDraw;
      return events;
    };
    return wave.multiRange[1];
  });
  // Ensure at least two new rows enter during the same virtualizer update.
  await page.mouse.wheel(0, 430);
  await expect.poll(() => page.evaluate(() => MaweCoreState.waveformEditor.multiRange[1])).toBeGreaterThan(before + 1);
  const events = await page.evaluate(() => window.readDrawProbe());
  const reads = events.filter(event => event.startsWith('read'));
  const draws = events.filter(event => event.startsWith('draw'));
  expect(draws.length).toBeGreaterThanOrEqual(2);
  expect(events).toEqual([...reads, ...draws]);
  expect(reads.map(event => event.slice(5))).toEqual(draws.map(event => event.slice(5)));
  await expect(page.locator('canvas[data-test-identity="retained"]')).toBeAttached();

  await page.mouse.wheel(0, 1600);
  const tail = scroll.locator('.waveform-row[data-row-index="8"]');
  await expect(tail.locator('.waveform-word-block').last()).toBeVisible();
  const geometry = await tail.evaluate(row => {
    const wave = MaweCoreState.waveformEditor;
    const rect = row.getBoundingClientRect();
    const canvas = row.querySelector('canvas.waveform-canvas');
    const fullRow = wave.renderedRows.find(element => Number(element.dataset.rowIndex) < 8);
    return {
      start: Number(row.dataset.startMs), end: Number(row.dataset.endMs),
      tailRatio: rect.width / fullRow.getBoundingClientRect().width,
      pixels: [canvas.width, canvas.height],
      expectedPixels: [rect.width, rect.height].map(size => Math.round(Math.round(size) * devicePixelRatio)),
      pointer: wave.pointerTimeMs({ clientX: rect.left + row.clientLeft + row.clientWidth / 2 }, row),
      cues: row.querySelectorAll('.waveform-cue-block').length,
      words: row.querySelectorAll('.waveform-word-block').length,
    };
  });
  expect([geometry.start, geometry.end, geometry.pointer]).toEqual([56000, 60000, 58000]);
  expect(geometry.tailRatio).toBeCloseTo(4 / 7, 2);
  expect(geometry.pixels).toEqual(geometry.expectedPixels);
  expect(geometry.cues).toBeGreaterThan(0);
  expect(geometry.words).toBeGreaterThan(0);
});

test('basic playback keeps both clamped edges and a short-media window while recentering across thresholds', async ({ page }) => {
  const play = page.locator('#media-play-toggle');
  await expect(play).toBeEnabled();
  await page.evaluate(() => {
    const wave = MaweCoreState.waveformEditor;
    wave.settings.visibleSeconds = 10;
    wave.basicWindowStartMs = 0;
    wave.renderBasic();
    const renderBasic = wave.renderBasic;
    window.basicRenders = 0;
    wave.renderBasic = function (...args) {
      window.basicRenders += 1;
      return renderBasic.apply(this, args);
    };
  });
  await play.click();
  const playhead = page.locator('.waveform-row .waveform-playhead');
  await expect.poll(() => playhead.evaluate(element => Number.parseFloat(element.style.left))).toBeGreaterThan(2);
  expect(await page.evaluate(() => window.basicRenders)).toBe(0);
  const cases = await page.evaluate(() => {
    const wave = MaweCoreState.waveformEditor;
    const player = MaweCoreState.player;
    const results = [];
    for (const [visibleSeconds, start, target] of [
      [10, 50000, 59], [120, 0, 59], [10, 20000, 22], [10, 20000, 21.999],
      [10, 20000, 28], [10, 20000, 28.001],
    ]) {
      wave.settings.visibleSeconds = visibleSeconds;
      wave.basicWindowStartMs = start;
      wave.renderBasic();
      const cueCanvas = wave.renderedRows[0].querySelector('canvas');
      window.basicRenders = 0;
      player.currentTime = target;
      wave.updatePlayback();
      const row = wave.renderedRows[0];
      results.push({
        start: wave.basicWindowStartMs, renders: window.basicRenders,
        reused: row.querySelector('canvas') === cueCanvas,
        playheadVisible: !row.querySelector('.waveform-playhead').hidden,
        active: row.querySelector('.waveform-cue-block.active')?.dataset.idx,
      });
    }
    player.pause();
    return results;
  });
  expect(cases.map(({ start, renders }) => [start, renders])).toEqual([
    [50000, 0], [0, 0], [20000, 0], [16999, 1], [20000, 0], [23001, 1],
  ]);
  expect(cases.every(result => result.reused && result.playheadVisible)).toBe(true);
  expect(cases[0].active).toBe('39');
  expect(cases[3].active).toBe('14');
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(tempDir); });
test.beforeEach(async ({ page }) => {
  // Keep the unrelated idle gallery closed while exercising playback and settings.
  await page.route('**/api/new-features', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } })
    : route.fallback());
  await disableOnboarding(page);
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(server.url);
  await expect(page.locator('.waveform-row').first()).toBeVisible();
  await page.locator('[data-waveform-mode="basic"]').click();
});

test('horizontal wheel keeps the row and Canvas while updating the visible window and pointer mapping', async ({ page }) => {
  await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    editor.settings.visibleSeconds = 10;
    editor.basicWindowStartMs = 0;
    editor.renderBasic();
    const row = editor.renderedRows[0];
    row.dataset.testIdentity = 'stable';
    row.querySelector('canvas').dataset.testIdentity = 'stable';
  });
  const row = page.locator('.waveform-row').first();
  const box = await row.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => row.getAttribute('data-start-ms')).toBe('1200');
  await expect(row).toHaveAttribute('data-test-identity', 'stable');
  await expect(row.locator('canvas')).toHaveAttribute('data-test-identity', 'stable');
  const result = await row.evaluate(element => {
    const editor = MaweCoreState.waveformEditor;
    const rect = element.getBoundingClientRect();
    return { firstCue: element.querySelector('.waveform-cue-block').dataset.idx,
      pointerTime: editor.pointerTimeMs({ clientX: rect.left + element.clientLeft + element.clientWidth / 2 }, element),
      pointerVisible: !element.querySelector('.waveform-pointer-line').hidden };
  });
  expect(result.firstCue).toBe('1');
  expect(result.pointerTime).toBeCloseTo(6200, 0);
  expect(result.pointerVisible).toBe(true);
});

test('Q toggles only basic cue overlays and restores multi-row presets with one render', async ({ page }) => {
  const initial = await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    editor.renderedRows[0].querySelector('canvas').dataset.testIdentity = 'stable';
    return editor.basicWindowStartMs;
  });
  await page.locator('#waveform-pane').click({ position: { x: 10, y: 10 } });
  await page.keyboard.press('q');
  await expect(page.locator('.waveform-word-block').first()).toBeVisible();
  await expect(page.locator('.waveform-row canvas')).toHaveAttribute('data-test-identity', 'stable');
  expect(await page.evaluate(() => MaweCoreState.waveformEditor.basicWindowStartMs)).toBe(initial);
  await page.keyboard.press('q');
  await expect(page.locator('.waveform-word-block')).toHaveCount(0);
  await expect(page.locator('.waveform-row canvas')).toHaveAttribute('data-test-identity', 'stable');

  await page.locator('[data-waveform-mode="multi"]').click();
  await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    editor.setRowHeight(192);
    editor.setSecondsPerRow(20);
    let renders = 0;
    const render = editor.render;
    editor.render = function (...args) { renders += 1; return render.apply(this, args); };
    MaweWordTiming.setEnabled(true);
    window.__viewPresetResult = { renders, rowHeight: editor.settings.rowHeight, secondsPerRow: editor.settings.secondsPerRow };
    MaweWordTiming.setEnabled(false);
    window.__viewPresetResult.restored = { renders, rowHeight: editor.settings.rowHeight, secondsPerRow: editor.settings.secondsPerRow };
    editor.render = render;
  });
  const presets = await page.evaluate(() => window.__viewPresetResult);
  expect(presets.renders).toBe(1);
  expect(presets.secondsPerRow).toBe(5);
  expect(presets.restored).toEqual({ renders: 2, rowHeight: 192, secondsPerRow: 20 });
});

test('scrubbing while paused or playing follows once on release and still supports native keyboard seeks', async ({ page }) => {
  const slider = page.locator('#media-seek');
  const box = await slider.boundingBox();
  const x = ratio => box.x + box.width * ratio;
  const y = box.y + box.height / 2;
  const position = () => page.evaluate(() => ({ time: MaweCoreState.player.currentTime, ...window.scrubCounts }));
  await page.evaluate(() => {
    const anchor = MaweCueListAnchor;
    window.scrubCounts = { recenter: 0, followWhileDragging: 0, nativeTarget: null, committedTime: null };
    document.getElementById('media-seek').addEventListener('input', event => {
      scrubCounts.nativeTarget = Number(event.target.value);
    }, true);
    window.MaweCueListAnchor = {
      ...anchor,
      resumeCueListFollowing() {
        scrubCounts.recenter++;
        scrubCounts.committedTime = MaweCoreState.player.currentTime;
        anchor.resumeCueListFollowing();
      },
      scrollCueIntoViewIfNeeded(...args) {
        if (args[1]?.owner === 'follow' && MaweMediaPlayback.isMediaScrubbing) scrubCounts.followWhileDragging++;
        return anchor.scrollCueIntoViewIfNeeded(...args);
      },
    };
  });
  for (const [index, target] of [0.7, 0.3].entries()) {
    if (index) await page.locator('#media-play-toggle').click();
    await page.mouse.move(x(0.05), y);
    await page.mouse.down();
    await page.mouse.move(x(target), y, { steps: 18 });
    await expect.poll(async () => {
      const current = await position();
      return Math.abs(current.time - current.nativeTarget);
    }).toBeLessThan(0.3);
    if (index) {
      // Playback can advance after the thumb's last preview; release still commits the thumb.
      await expect.poll(async () => {
        const current = await position();
        return current.time - current.nativeTarget;
      }).toBeGreaterThan(0.12);
    }
    expect(await position()).toMatchObject({ recenter: index, followWhileDragging: 0 });
    await page.mouse.up();
    await expect.poll(async () => (await position()).recenter).toBe(index + 1);
    const committed = await position();
    expect(Math.abs(committed.committedTime - committed.nativeTarget)).toBeLessThan(0.05);
    if (index) await page.locator('#media-play-toggle').click();
  }
  await slider.press('Home');
  await expect.poll(position).toMatchObject({ time: 0, recenter: 3 });
});

test('a pending scrub cannot seek or refollow after pointer cancellation or project replacement', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const slider = document.getElementById('media-seek');
    const oldPlayer = MaweCoreState.player;
    const media = await (await fetch(oldPlayer.currentSrc)).blob();
    const anchor = MaweCueListAnchor;
    let followCalls = 0;
    window.MaweCueListAnchor = {
      ...anchor,
      resumeCueListFollowing() { followCalls++; anchor.resumeCueListFollowing(); },
    };
    const input = value => {
      slider.value = value;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const beginPendingInput = () => {
      slider.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 9, isPrimary: true, button: 0 }));
      for (const value of [10, 30, 55]) input(value);
    };
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    MaweCueListAnchor.interruptCueListFollowing();
    beginPendingInput();
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 9 }));
    await nextFrame();
    const cancelled = { time: MaweCoreState.player.currentTime, following: MaweCueListAnchor.cueListScroll.following };
    beginPendingInput();
    MaweProjectLoad.applyCanonicalProject(MaweProjectLoad.buildBlankProject(), 'changed.mosp');
    const loaded = await MaweMediaLoad.loadMediaFile(new File([media], 'replacement.wav', { type: 'audio/wav' }));
    input(42); // A late native range update must not seek the new, playable source.
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 9 }));
    await nextFrame();
    return { cancelled, loaded, replaced: MaweCoreState.player !== oldPlayer,
      time: MaweCoreState.player.currentTime, followCalls, pending: MaweMediaPlayback.isMediaScrubbing };
  });
  expect(result).toEqual({ cancelled: { time: 0, following: false }, loaded: true, replaced: true,
    time: 0, followCalls: 0, pending: false });
});

test('slider input coalesces before the frame and commits the latest unapplied value', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const slider = document.getElementById('media-seek');
    const player = MaweCoreState.player;
    const anchor = MaweCueListAnchor;
    const previewTimes = [];
    const commitTimes = [];
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    Object.defineProperty(player, 'currentTime', {
      configurable: true,
      get() { return time.get.call(this); },
      set(value) {
        previewTimes.push(value);
        time.set.call(this, value);
      },
    });
    window.MaweCueListAnchor = {
      ...anchor,
      resumeCueListFollowing() {
        commitTimes.push(player.currentTime);
        anchor.resumeCueListFollowing();
      },
    };
    const input = value => {
      slider.value = value;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    };
    slider.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 7, isPrimary: true, button: 0 }));
    for (const target of [2, 12, 30]) input(target);
    const timeBeforeFrame = player.currentTime;
    await new Promise(resolve => requestAnimationFrame(resolve));
    for (const target of [32, 46, 50]) input(target);
    window.dispatchEvent(new PointerEvent('pointerup', { pointerId: 7 }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(resolve => requestAnimationFrame(resolve));
    return { previewTimes, commitTimes, timeBeforeFrame, timeAfterCommit: player.currentTime };
  });
  expect(result).toEqual({ previewTimes: [30, 50], commitTimes: [50], timeBeforeFrame: 0, timeAfterCommit: 50 });
});

test('performance diagnostics are opt-in, bounded, sanitized and cleared on disable', async ({ page, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const settings = page.locator('#editor-settings-toggle');
  const toggle = page.locator('#editor-performance-diagnostics');
  const copy = page.locator('#editor-performance-copy');
  const fallback = page.locator('#editor-performance-report');
  const developer = page.locator('#editor-settings-page-developer');
  const developerTab = page.locator('#editor-settings-tab-developer');
  async function openDeveloper(options) {
    await settings.click(options);
    await developerTab.click();
  }
  await settings.click();
  const globalTabs = page.locator('#editor-settings-panel [role="tab"]');
  await expect(globalTabs.nth(-2)).toHaveText('关于');
  await expect(globalTabs.last()).toHaveText('开发者');
  await expect(page.locator('#editor-settings-page-about, #editor-settings-page-easter-eggs').locator('#editor-performance-diagnostics')).toHaveCount(0);
  const search = page.locator('#editor-settings-search');
  await search.fill('卡顿');
  const result = page.locator('#editor-settings-search-results').getByRole('button', { name: /编辑器性能诊断.*开发者/ });
  await result.click();
  await expect(toggle).toBeFocused();
  await search.clear();
  const diagnosticsGroup = developer.locator(':scope > .editor-settings-group');
  await expect(diagnosticsGroup.locator('#editor-performance-diagnostics')).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toHaveAccessibleDescription(/开启后复现卡顿/);
  await expect(copy).toBeDisabled();
  await expect(fallback).toBeHidden();
  const spacing = await copy.evaluate(button => {
    const hint = document.getElementById('editor-performance-hint');
    const toggle = document.querySelector('label:has(#editor-performance-diagnostics)');
    return [
      hint.getBoundingClientRect().top - toggle.getBoundingClientRect().bottom,
      button.getBoundingClientRect().top - hint.getBoundingClientRect().bottom,
    ];
  });
  expect(Math.min(...spacing)).toBeGreaterThanOrEqual(8);
  const screenshot = testInfo.outputPath('diagnostics-developer.png');
  await page.locator('#editor-settings-panel').screenshot({ path: screenshot });
  await testInfo.attach('diagnostics-developer', { path: screenshot, contentType: 'image/png' });
  await testInfo.attach('diagnostics-spacing', { body: JSON.stringify(spacing), contentType: 'application/json' });
  await toggle.check();
  await page.keyboard.press('Tab');
  await expect(copy).toBeFocused();
  await page.locator('#editor-settings-close').click();
  await page.evaluate(async () => {
    MaweCueListAnchor.interruptCueListFollowing();
    MaweCueListAnchor.scrollCueToCenter(MaweCoreState.container.lastElementChild);
    // Manual navigation must also finish its deferred scroll frames within this sample.
    for (let frame = 0; frame < 12; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  await openDeveloper();
  await copy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('cue-list-follow: n=0');
  await page.locator('#editor-settings-close').click();
  await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    const slider = document.getElementById('media-seek');
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'PRIVATE_CAPTION';
    for (let i = 0; i < 200; i++) editor.drawRow(editor.renderedRows[0]);
    slider.value = '44';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // A single synthetic turn submits 200 canvas draws. On a software renderer
  // their presentation can take longer than the normal UI action timeout.
  await openDeveloper({ timeout: 45_000 });
  await copy.click();
  const report = await page.evaluate(() => navigator.clipboard.readText());
  expect(report).toMatch(/^MAW Editor performance diagnostics \| \d+\.\d+\.\d+/);
  expect(report).toContain('wave-draw: n=180');
  expect(report).toContain('wave-row-layout: n=180');
  expect(report).toMatch(/seek-update: n=[1-9]/);
  expect(report).toMatch(/cue-list-follow: n=[1-9]/);
  expect(report).toMatch(/Observed stage overlap:.*seek-update/);
  expect(report).toMatch(/Visible rAF gaps .*n=[1-9]/);
  expect(report).not.toMatch(/PRIVATE_CAPTION|view\.mosp|synthetic\.wav|[A-Z]:\\|https?:\/\//);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('Permission denied'); };
  });
  await copy.click();
  await expect(fallback).toBeVisible();
  await expect(fallback).toHaveValue(/wave-draw: n=180/);
  await toggle.uncheck();
  await expect(copy).toBeDisabled();
  await expect(fallback).toBeHidden();
  await expect(fallback).toHaveValue('');
  await toggle.check();
  await copy.click();
  await expect(fallback).toHaveValue(/wave-draw: n=0/);
});
