import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  cleanupTempDir,
  disableOnboarding,
  DURATION_MS,
  findFreePort,
  generateProjectJson,
  generateWav,
  makeTempDir,
  startServer, closeSettingsPanels, openSettingsPage, toggleGlobalSettings } from './helpers.mjs';

let tempDir;
let server;

test.beforeEach(async ({ page }) => disableOnboarding(page));

test.beforeAll(async () => {
  tempDir = makeTempDir('keyboardtiming');
  const mediaPath = join(tempDir, 'synthetic.wav');
  const projectPath = join(tempDir, 'project.json');
  generateWav(mediaPath, DURATION_MS / 1000);
  generateProjectJson(projectPath);
  server = await startServer(projectPath, mediaPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

async function loadAttachedCues(page, autoSnapAdjacentCues, adjacentBoundaryMode) {
  if (typeof autoSnapAdjacentCues === 'boolean' || typeof adjacentBoundaryMode === 'string') {
    await page.addInitScript(({ autoSnap, boundaryMode }) => {
      const settings = {};
      if (typeof autoSnap === 'boolean') settings.autoSnapAdjacentCues = autoSnap;
      if (typeof boundaryMode === 'string') settings.adjacentBoundaryMode = boundaryMode;
      localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify(settings));
    }, { autoSnap: autoSnapAdjacentCues, boundaryMode: adjacentBoundaryMode });
  }
  await page.goto(server.url);
  await page.evaluate(() => {
    // Earlier frame-timebase cases autosave this shared test server's project.
    // Restore the fixture's millisecond baseline before testing default steps.
    if (MaweTimeline.timelineIsFrameMode()) {
      MaweTimeline.setTimelineTimebase({ unit: 'milliseconds' });
    }
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(
      0,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
      { id: 'timing-first', start: 5000, end: 10000, text: 'First', items: [{ start: 5000, end: 10000, text: 'First' }] },
      { id: 'timing-second', start: 10000, end: 18000, text: 'Second', items: [{ start: 10000, end: 18000, text: 'Second' }] },
      { id: 'timing-third', start: 25000, end: 30000, text: 'Third', items: [{ start: 25000, end: 30000, text: 'Third' }] },
    );
    MaweCuePanel.renderAll();
  });
}

function readTimings(page) {
  return page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(({ start, end }) => ({ start, end })));
}

test('remapped A/D preserve Alt drag adjustment through real browser events', async ({ page }) => {
  await loadAttachedCues(page, true, 'classic');
  await page.evaluate(() => {
    MaweShortcuts.setBinding('nav-a', 'e');
    MaweShortcuts.setBinding('nav-d', 'y');
    MaweShortcuts.setBinding('extend-a', 'p');
    MaweShortcuts.setBinding('extend-d', 'u');
    window.__heldCueCalls = [];
    const wave = MaweCoreState.waveformEditor;
    const handleHeldCueKey = wave.handleHeldCueKey;
    wave.handleHeldCueKey = function (...args) {
      window.__heldCueCalls.push(args);
      return handleHeldCueKey.apply(this, args);
    };
  });
  const cue = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  const box = await stableVisibleBoundingBox(page, cue);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect.poll(() => page.evaluate(() => Boolean(MaweCoreState.waveformEditor.drag))).toBe(true);

  await page.keyboard.press('Alt+a');
  expect(await page.evaluate(() => window.__heldCueCalls)).toHaveLength(0);
  await page.keyboard.press('Alt+e');
  await page.keyboard.press('Alt+y');
  await page.keyboard.press('Alt+p');
  await page.keyboard.press('Alt+u');
  const { calls, step } = await page.evaluate(() => ({
    calls: window.__heldCueCalls.map(([direction, delta, options]) => [direction, delta, options]),
    step: MaweTimeline.timelineCueMoveStepValue(),
  }));
  expect(calls).toEqual([
    [-1, -step, { shiftKey: false, altKey: true, snap: true }],
    [1, step, { shiftKey: false, altKey: true, snap: true }],
    [-1, -step, { shiftKey: true, altKey: true, snap: true }],
    [1, step, { shiftKey: true, altKey: true, snap: true }],
  ]);
  await page.mouse.up();
});

test('word-selection capture protects effective remapped delete and split commands only', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    MaweWordTiming.setEnabled(true);
    MaweWordTiming.select(0, 0);
    MaweShortcuts.setBinding('delete', 'e');
    document.activeElement?.blur();
    window.__guardKeyResults = {};
    window.addEventListener('keydown', event => {
      const key = event.key.toLowerCase();
      if (!['e', 'b'].includes(key)) return;
      setTimeout(() => {
        window.__guardKeyResults[key] = { prevented: event.defaultPrevented, resolved: MaweShortcuts.resolveEvent(event).key };
      }, 0);
    }, true);
  });
  expect(await page.evaluate(() => MaweWordTiming.getSelection(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]).size)).toBe(1);
  const countBeforeDelete = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length);
  await page.keyboard.press('e');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(countBeforeDelete);
  await expect.poll(() => page.evaluate(() => window.__guardKeyResults.e)).toEqual({ prevented: true, resolved: 'Delete' });

  await page.evaluate(() => {
    MaweShortcuts.setBinding('delete', null);
    MaweShortcuts.setBinding('split', 'e');
    delete window.__guardKeyResults.e;
    delete window.__guardKeyResults.b;
  });
  await page.keyboard.press('b');
  await expect.poll(() => page.evaluate(() => window.__guardKeyResults.b)).toEqual({ prevented: false, resolved: 'Unidentified' });
  await page.keyboard.press('e');
  await expect.poll(() => page.evaluate(() => window.__guardKeyResults.e)).toEqual({ prevented: true, resolved: 'b' });
  expect(await page.locator('#multi-subtitle-split-modal').evaluate(el => el.classList.contains('show'))).toBe(false);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(countBeforeDelete);
});

test('word-selection capture protects remapped parent merge and all cue color commands', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    MaweWordTiming.setEnabled(true);
    MaweWordTiming.select(0, 0);
    MaweShortcuts.setBinding('merge', 'e');
    MaweShortcuts.setBinding('color-9', 'u');
    document.activeElement?.blur();
    window.__guardKeyResults = {};
    window.addEventListener('keydown', event => {
      if (!['e', 'u', 'c'].includes(event.key.toLowerCase())) return;
      setTimeout(() => {
        window.__guardKeyResults[event.key.toLowerCase()] = {
          prevented: event.defaultPrevented,
          resolved: MaweShortcuts.resolveEvent(event).key,
        };
      }, 0);
    }, true);
  });

  await page.keyboard.press('e');
  await expect.poll(() => page.evaluate(() => window.__guardKeyResults.e)).toEqual({ prevented: true, resolved: 'c' });
  await page.keyboard.press('Control+c');
  await expect.poll(() => page.evaluate(() => window.__guardKeyResults.c)).toEqual({ prevented: false, resolved: 'c' });
  await page.keyboard.press('u');
  await expect.poll(() => page.evaluate(() => window.__guardKeyResults.u)).toEqual({ prevented: true, resolved: '9' });
  expect(await page.evaluate(() => MaweWordTiming.getSelection(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]).size)).toBe(1);
});

test('word-selection capture uses projected modifiers for remapped cue boundary shortcuts', async ({ page }) => {
  await loadAttachedCues(page);
  const cue = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await page.locator('.cue[data-idx="0"]').click();
  await moveWaveformPointerToTime(page, cue, 7000);
  await page.evaluate(() => {
    MaweWordTiming.setEnabled(true);
    MaweWordTiming.select(0, 0);
    MaweShortcuts.setBinding('trim-start', 'Mod+e');
  });

  await page.keyboard.press('Control+e');
  expect(await readTimings(page)).toEqual([
    { start: 5000, end: 10000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('word-selection capture uses projected modifiers to guard remapped adjacent merge', async ({ page }) => {
  await loadAttachedCues(page);
  await page.locator('.cue[data-idx="1"]').click();
  await page.evaluate(() => {
    const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    segments.forEach((segment, index) => { segment.id ||= `keyboard-guard-${index}`; });
    MaweCuePanel.renderAll();
    document.activeElement?.blur();
    window.__mergePrevSteps = [];
    MaweWordTiming.setEnabled(true);
    window.__mergePrevSteps.push(['enabled', [...MaweSelection.selectedIdxs]]);
    MaweWordTiming.select(1, 0);
    window.__mergePrevSteps.push(['word', [...MaweSelection.selectedIdxs]]);
    MaweSelection.selectOnly(1);
    window.__mergePrevSteps.push(['cue', [...MaweSelection.selectedIdxs]]);
    MaweShortcuts.setBinding('merge-prev', 'e');
    window.__mergePrevSteps.push(['binding', [...MaweSelection.selectedIdxs]]);
    const event = new KeyboardEvent('keydown', { key: 'e' });
    const mapped = MaweShortcuts.resolveEvent(event);
    window.__mergePrevMapping = { key: mapped.key, ctrl: mapped.ctrlKey, meta: mapped.metaKey, shift: mapped.shiftKey };
    const target = MaweCuePanel.getCurrentCuePanelTarget();
    window.__mergePrevContext = {
      target: target?.index,
      selected: [...MaweSelection.selectedIdxs],
      words: MaweWordTiming.getSelection(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1]).size,
      editing: MaweInlineEdit.editingState,
      active: document.activeElement?.tagName,
      steps: window.__mergePrevSteps,
    };
  });

  expect(await page.evaluate(() => window.__mergePrevMapping)).toEqual({ key: 'a', ctrl: true, meta: false, shift: true });
  expect(await page.evaluate(() => window.__mergePrevContext)).toEqual({ target: 1, selected: [1], words: 1, editing: null, active: 'BODY', steps: [['enabled', [1]], ['word', [1]], ['cue', [1]], ['binding', [1]] ] });
  await page.keyboard.press('e');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(segment => segment.text)))
    .toEqual(['First', 'Second', 'Third']);
});

test('physical Ctrl+C and Meta+C preserve word-selection copy when merge uses F2', async ({ page }) => {
  await loadAttachedCues(page);
  await page.locator('.cue[data-idx="0"]').click();
  await page.evaluate(() => {
    const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    segments.forEach((segment, index) => { segment.id ||= `keyboard-copy-${index}`; });
    MaweCuePanel.renderAll();
    MaweWordTiming.setEnabled(true);
    MaweWordTiming.select(0, 0);
    MaweSelection.selectOnly(0);
    MaweSelection.addToSelection(1);
    MaweShortcuts.setBinding('merge', 'F2');
    window.__copyKeyResults = [];
    window.__nativeCopyEvents = 0;
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('#media-name'));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    document.addEventListener('copy', () => { window.__nativeCopyEvents += 1; });
    window.addEventListener('keydown', event => {
      if (event.key.toLowerCase() !== 'c' || !(event.ctrlKey || event.metaKey)) return;
      setTimeout(() => window.__copyKeyResults.push({ prevented: event.defaultPrevented }), 0);
    }, true);
  });

  expect(await page.evaluate(() => MaweShortcuts.bindings(MaweShortcuts.commands.find(item => item.id === 'merge')))).toEqual(['F2']);
  expect(await page.evaluate(() => window.getSelection().toString().length)).toBeGreaterThan(0);
  const nativeCopyModifier = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform) ? 'Meta' : 'Control');
  const otherCopyModifier = nativeCopyModifier === 'Meta' ? 'Control' : 'Meta';
  await page.keyboard.press(`${nativeCopyModifier}+c`);
  await expect.poll(() => page.evaluate(() => window.__copyKeyResults.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__nativeCopyEvents)).toBe(1);
  await page.keyboard.press(`${otherCopyModifier}+c`);
  await expect.poll(() => page.evaluate(() => window.__copyKeyResults.length)).toBe(2);
  expect(await page.evaluate(() => window.__copyKeyResults)).toEqual([{ prevented: false }, { prevented: false }]);
  // Only the current platform's native modifier is expected to dispatch copy.
  expect(await page.evaluate(() => window.__nativeCopyEvents)).toBe(1);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(3);
});

test('word-selection physical C, Shift+C and F stay fixed when parent shortcuts are remapped', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    segment.text = 'one two';
    segment.items = [{ text: 'one', start: 5000, end: 7000 }, { text: 'two', start: 7000, end: 10000 }];
    MaweCuePanel.renderAll();
    MaweWordTiming.setEnabled(true);
    MaweWordTiming.select(0, 0);
    MaweWordTiming.select(0, 1, { shiftKey: true });
    MaweShortcuts.setBinding('merge', 'e');
    MaweShortcuts.setBinding('preview', 'u');
  });
  await expect.poll(() => page.evaluate(() => MaweWordTiming.getSelection(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]).size)).toBe(2);
  await page.keyboard.press('c');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.length)).toBe(1);

  await page.evaluate(() => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    segment.items = [{ text: 'one', start: 5000, end: 7000 }, { text: 'two', start: 7000, end: 10000 }];
    MaweWordTiming.select(0, 0);
    MaweWordTiming.select(0, 1, { shiftKey: true });
  });
  await page.keyboard.press('Shift+c');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.length)).toBe(1);

  await page.evaluate(() => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    segment.items = [{ text: 'one', start: 5000, end: 7000 }, { text: 'two', start: 7000, end: 10000 }];
    MaweWordTiming.select(0, 0);
  });
  await page.keyboard.press('f');
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeGreaterThanOrEqual(5);
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.isAuditioning)).toBe(true);
});

async function selectedCueIndex(page) {
  return page.locator('.cue.selected').getAttribute('data-idx');
}

async function stableVisibleBoundingBox(page, locator) {
  let box = null;
  await expect.poll(async () => {
    try {
      await locator.scrollIntoViewIfNeeded();
      box = await locator.boundingBox();
    } catch (_) {
      box = null;
    }
    if (!box || box.width <= 0 || box.height <= 0) return false;
    return page.evaluate(({ x, y }) => {
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit?.closest('.waveform-cue-block'));
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
  }).toBe(true);
  return box;
}

async function moveWaveformPointerToTime(page, blockLocator, timeMs) {
  const blockBox = await stableVisibleBoundingBox(page, blockLocator);
  const row = blockLocator.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await row.boundingBox();
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  expect(rowBox).not.toBeNull();
  expect(rowEnd).toBeGreaterThan(rowStart);
  const ratio = (timeMs - rowStart) / (rowEnd - rowStart);
  // 波形行有 1px 边框；指针→时间映射与覆盖层一致使用 content-box，
  // 这里同样按 clientLeft/clientWidth 定位，保证与实际渲染边界对齐。
  const content = await row.evaluate((element) => ({ clientLeft: element.clientLeft, clientWidth: element.clientWidth }));
  await page.mouse.move(
    rowBox.x + content.clientLeft + content.clientWidth * Math.max(0, Math.min(1, ratio)),
    blockBox.y + blockBox.height / 2,
  );
}

test('WASD during playback follows the playhead instead of the last selected cue', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].start = 100000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].end = 110000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].items = [{ start: 100000, end: 110000, text: 'Third' }];
    MaweCuePanel.renderAll();
  });
  await page.locator('.cue[data-idx="0"]').click();
  await page.evaluate(() => { MaweCoreState.player.currentTime = 101; });
  await page.locator('#media-play-toggle').click();
  await expect(page.locator('#media-play-toggle')).toHaveText('⏸');

  await page.keyboard.press('a');
  await expect.poll(() => selectedCueIndex(page)).toBe('1');
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeLessThan(11);

  await page.locator('#media-play-toggle').click();
  await page.locator('.cue[data-idx="0"]').click();
  await page.evaluate(() => { MaweCoreState.player.currentTime = 20; });
  await page.locator('#media-play-toggle').click();
  await expect(page.locator('#media-play-toggle')).toHaveText('⏸');

  await page.keyboard.press('d');
  await expect.poll(() => selectedCueIndex(page)).toBe('2');
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeGreaterThan(24);
});

test('A/D at the outer cue boundaries still seeks the boundary cue', async ({ page }) => {
  await loadAttachedCues(page);

  await page.locator('.cue[data-idx="0"]').click();
  await page.evaluate(() => { MaweCoreState.player.currentTime = 20; });
  await page.keyboard.press('a');
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeLessThan(6);

  await page.locator('.cue[data-idx="2"]').click();
  await page.evaluate(() => { MaweCoreState.player.currentTime = 1; });
  await page.keyboard.press('d');
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeGreaterThan(24);
});

test('F seeks and plays a selected extension cue', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      AsrEditorUtils.ensureStableSegmentIds(main.segments, main.id);
      const fixture = AsrEditorUtils.importProject({
        segments: main.segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
        multi_subtitle: {
          schema: 'moy.asr.multi_subtitle.v1',
          enabled: true,
          display_mode: 'both',
          tracks: [{
            id: 'extension-1',
            role: 'extension',
            name: 'English',
            language: 'English',
            split_mode: 'word',
            segments: [{ id: 'extension-001', start: 12000, end: 16000, text: 'Extension' }],
          }],
          bindings: [],
        },
      }).project;
      MaweBoot.DATA.tracks = MaweBoot.DATA.tracks.filter(track => track.role !== 'secondary')
        .concat(AsrEditorUtils.getTracksByRole(fixture, 'secondary'));
      MaweBoot.DATA.bilingual = fixture.bilingual;
      MaweBoot.DATA.bindings = fixture.bindings.map(binding => ({ ...binding, source: { ...binding.source, track_id: main.id } }));
    }
    MaweCuePanel.renderAll({ waveform: 'full' });
  });

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"]').first();
  await expect(extensionBlock).toBeVisible();
  await extensionBlock.click();
  await page.evaluate(() => { MaweCoreState.player.currentTime = 1; });
  await page.keyboard.press('f');
  await page.waitForFunction(() => {
    const media = document.getElementById('player');
    return media.currentTime >= 12 && media.currentTime < 13 && !media.paused;
  });
});

test('I/O seeks the current cue boundaries and stays paused', async ({ page }) => {
  await loadAttachedCues(page);
  await page.locator('.cue[data-idx="1"]').click();
  await page.evaluate(() => { MaweCoreState.player.currentTime = 1; });
  await page.locator('#media-play-toggle').click();
  await page.waitForFunction(() => !document.getElementById('player').paused);

  await page.keyboard.press('i');
  await page.waitForFunction(() => {
    const media = document.getElementById('player');
    return media.paused && media.currentTime >= 10 && media.currentTime < 10.1;
  });

  await page.keyboard.press('o');
  await page.waitForFunction(() => {
    const media = document.getElementById('player');
    return media.paused && media.currentTime >= 18 && media.currentTime < 18.1;
  });
});

test('selected arrow keys move cues, adjust boundaries, and honor the configured step', async ({ page }) => {
  await loadAttachedCues(page, true);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'special-edit');
  const step = page.locator('#cue-move-step');
  await expect(step).toHaveValue('50');
  await step.fill('250');
  await step.press('Tab');
  await page.keyboard.press('Escape');
  await page.locator('.cue[data-idx="0"]').click();

  await page.keyboard.press('ArrowRight');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5250, end: 10250 },
    { start: 10250, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  // Alt leaves the following cue fixed while the selected cue moves away.
  await page.keyboard.press('Alt+ArrowLeft');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10000 },
    { start: 10250, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
  // Moving back toward it still closes the gap, without moving the follower.
  await page.keyboard.press('Alt+ArrowRight');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5250, end: 10250 },
    { start: 10250, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await page.keyboard.press('Control+ArrowLeft');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10250 },
    { start: 10250, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
  await page.keyboard.press('Control+Shift+ArrowRight');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10500 },
    { start: 10500, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('advanced time offset moves selected cues atomically and rejects bounds or collisions', async ({ page }) => {
  await loadAttachedCues(page);
  await page.locator('.cue[data-idx="0"]').click();
  const selectionModifier = await page.evaluate(() => /Mac/.test(navigator.platform) ? 'Meta' : 'Control');
  await page.locator('.cue[data-idx="1"]').click({ modifiers: [selectionModifier] });
  await page.locator('.cue[data-idx="1"]').click({ button: 'right' });
  await page.locator('.word-timing-advanced > .ctxmenu-submenu-toggle').click();
  await page.getByRole('button', { name: '调整时间…' }).click();
  await expect(page.locator('#subtitle-time-offset-dialog')).toBeVisible();
  await page.locator('#subtitle-time-offset-ms').fill('-1000');
  await page.locator('#subtitle-time-offset-apply').click();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 4000, end: 9000 },
    { start: 9000, end: 17000 },
    { start: 25000, end: 30000 },
  ]);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items[0].start)).toBe(4000);

  await page.locator('.cue[data-idx="2"]').click({ button: 'right' });
  await page.locator('.word-timing-advanced > .ctxmenu-submenu-toggle').click();
  await page.getByRole('button', { name: '调整时间…' }).click();
  await page.locator('#subtitle-time-offset-ms').fill('-9000');
  await page.locator('#subtitle-time-offset-apply').click();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 4000, end: 9000 },
    { start: 9000, end: 17000 },
    { start: 25000, end: 30000 },
  ]);
  await expect(page.locator('.hint-card.hint-invalid').first()).toContainText('无法调整');
});

async function seedBoundSubtitleForOffset(page, extensionConflict = false) {
  await page.evaluate((conflict) => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(
      0,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
      { id: 'main-offset-1', start: 5000, end: 10000, text: 'First', items: [{ start: 5000, end: 10000, text: 'First' }] },
      { id: 'main-offset-2', start: 12000, end: 20000, text: 'Second', items: [{ start: 12000, end: 20000, text: 'Second' }] },
      { id: 'main-offset-3', start: 25000, end: 30000, text: 'Third', items: [{ start: 25000, end: 30000, text: 'Third' }] },
    );
    {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      AsrEditorUtils.ensureStableSegmentIds(main.segments, main.id);
      const fixture = AsrEditorUtils.importProject({
        segments: main.segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
        multi_subtitle: {
          schema: 'moy.asr.multi_subtitle.v1',
          enabled: true,
          display_mode: 'both',
          tracks: [{
            id: 'extension-offset', role: 'extension', name: 'English', language: 'English',
            split_mode: 'word',
            segments: [
              { id: 'extension-bound', start: 4500, end: 5500, text: 'Bound' },
              { id: 'extension-other', start: conflict ? 3500 : 12000, end: conflict ? 4500 : 13000, text: 'Other' },
            ].sort((left, right) => left.start - right.start),
          }],
          bindings: [{
            id: 'binding-offset', track_id: 'extension-offset',
            main_segment_ids: ['main-offset-1'], extension_segment_ids: ['extension-bound'],
          }],
        },
      }).project;
      MaweBoot.DATA.tracks = MaweBoot.DATA.tracks.filter(track => track.role !== 'secondary')
        .concat(AsrEditorUtils.getTracksByRole(fixture, 'secondary'));
      MaweBoot.DATA.bilingual = fixture.bilingual;
      MaweBoot.DATA.bindings = fixture.bindings.map(binding => ({ ...binding, source: { ...binding.source, track_id: main.id } }));
    }
    MaweCuePanel.renderAll({ waveform: 'full' });
  }, extensionConflict);
}

async function openTimeOffsetForCue(page, index, offsetMs) {
  await page.locator(`.cue[data-idx="${index}"]`).click({ button: 'right' });
  await page.locator('.word-timing-advanced > .ctxmenu-submenu-toggle').click();
  await page.getByRole('button', { name: '调整时间…' }).click();
  await expect(page.locator('#subtitle-time-offset-dialog')).toBeVisible();
  await page.locator('#subtitle-time-offset-ms').fill(String(offsetMs));
  await page.locator('#subtitle-time-offset-apply').click();
}

async function useFrameTimebase(page, fps = 25) {
  page.once('dialog', (dialog) => dialog.accept());
  await page.evaluate((rate) => {
    MaweTimeline.setTimelineTimebase({ unit: 'frames', fps: rate });
  }, fps);
  await expect.poll(() => page.evaluate(() => MaweTimeline.timelineIsFrameMode())).toBe(true);
}

for (const timebase of ['milliseconds', 'frames']) {
  test(`advanced ${timebase} offset rejects a disabled neighbor without moving any cue`, async ({ page }) => {
    await loadAttachedCues(page);
    await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(
        0,
        AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
        { id: 'offset-main', start: 1000, end: 2000, text: 'Selected', items: [] },
        { id: 'offset-disabled', start: 2400, end: 3000, text: 'Disabled neighbor', items: [], disabled: true },
        { id: 'offset-other', start: 4000, end: 5000, text: 'Other', items: [] },
      );
      {
        const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
        AsrEditorUtils.ensureStableSegmentIds(main.segments, main.id);
        const fixture = AsrEditorUtils.importProject({
          segments: main.segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
          multi_subtitle: {
              schema: 'moy.asr.multi_subtitle.v1', enabled: false, display_mode: 'both', tracks: [], bindings: [],
            },
        }).project;
        MaweBoot.DATA.tracks = MaweBoot.DATA.tracks.filter(track => track.role !== 'secondary')
          .concat(AsrEditorUtils.getTracksByRole(fixture, 'secondary'));
        MaweBoot.DATA.bilingual = fixture.bilingual;
        MaweBoot.DATA.bindings = fixture.bindings.map(binding => ({ ...binding, source: { ...binding.source, track_id: main.id } }));
      }
      // The fixture starts without overlaps; only the attempted offset would
      // create one, through the production command and renderAll path.
      MaweCuePanel.renderAll();
    });
    if (timebase === 'frames') await useFrameTimebase(page);
    await page.locator('.cue[data-idx="0"]').click();
    const readRanges = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => ({
      start: segment.start, end: segment.end,
      start_frame: segment.start_frame, end_frame: segment.end_frame,
    })));
    const before = await readRanges();

    await openTimeOffsetForCue(page, 0, 600);

    await expect(page.locator('#subtitle-time-offset-dialog')).toBeVisible();
    await expect(page.locator('.hint-card.hint-invalid').first()).toContainText('未选中的字幕');
    expect(await readRanges()).toEqual(before);
  });
}

test('advanced time offset shifts a bound secondary cue with its main cue', async ({ page }) => {
  await loadAttachedCues(page);
  await seedBoundSubtitleForOffset(page);
  await page.locator('.cue[data-idx="0"]').click();
  await openTimeOffsetForCue(page, 0, -1000);
  await expect.poll(() => page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start,
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start,
  }))).toEqual({ main: 4000, extension: 3500 });
});

test('advanced time offset rolls back all tracks when a bound secondary cue would collide', async ({ page }) => {
  await loadAttachedCues(page);
  await seedBoundSubtitleForOffset(page, true);
  await page.locator('.cue[data-idx="0"]').click();
  await openTimeOffsetForCue(page, 0, -1000);
  await expect(page.locator('#subtitle-time-offset-dialog')).toBeHidden();
  await expect(page.locator('.hint-card.hint-invalid').first()).toContainText('绑定的副字幕空间受阻');
  await expect.poll(() => page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map(({ start, end }) => [start, end]),
  }))).toEqual({ main: [5000, 10000], extension: [[3500, 4500], [4500, 5500]] });
});

test('advanced time offset preserves positive and negative frame-aligned offsets', async ({ page }) => {
  await loadAttachedCues(page);
  await useFrameTimebase(page);

  await page.locator('.cue[data-idx="0"]').click();
  await openTimeOffsetForCue(page, 0, -120);
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 4880, end: 9880 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await openTimeOffsetForCue(page, 0, 80);
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 4960, end: 9960 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('advanced negative frame offset rejects a cue that would cross the media start', async ({ page }) => {
  await loadAttachedCues(page);
  await useFrameTimebase(page);
  await page.locator('.cue[data-idx="0"]').click();

  await openTimeOffsetForCue(page, 0, -5040);
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
  await expect(page.locator('.hint-card.hint-invalid').first()).toContainText('时间范围会超出媒体边界');
});

test('advanced frame offset shifts a bound secondary cue with its main cue', async ({ page }) => {
  await loadAttachedCues(page);
  await seedBoundSubtitleForOffset(page);
  await useFrameTimebase(page);
  await page.locator('.cue[data-idx="0"]').click();
  const before = await page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: [
      AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start,
      AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end,
    ],
  }));

  await openTimeOffsetForCue(page, 0, 120);
  await expect.poll(() => page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: [
      AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start,
      AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end,
    ],
  }))).toEqual({
    main: before.main.map((time) => time + 120),
    extension: before.extension.map((time) => time + 120),
  });
});

test('advanced frame offset rolls back all tracks when a bound secondary cue would collide', async ({ page }) => {
  await loadAttachedCues(page);
  await seedBoundSubtitleForOffset(page, true);
  await useFrameTimebase(page);
  await page.locator('.cue[data-idx="0"]').click();
  const before = await page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map(({ start, end }) => [start, end]),
  }));

  await openTimeOffsetForCue(page, 0, -1000);
  await expect(page.locator('#subtitle-time-offset-dialog')).toBeHidden();
  await expect(page.locator('.hint-card.hint-invalid').first()).toContainText('绑定的副字幕空间受阻');
  await expect.poll(() => page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map(({ start, end }) => [start, end]),
  }))).toEqual(before);
});

async function seedFrameOffsetRanges(page, { fps, mainFrames, target = 0, extensionFrames = [], follower = 0 }) {
  await page.evaluate(({ fps, mainFrames, target, extensionFrames, follower }) => {
    MaweSettings.updateEditorSettings({ autoSaveProject: false });
    MaweCuePanelState.currentCuePanelIdx = -1;
    MaweCuePanelState.resetCuePanelEditState({ discard: true });
    MaweSelection.clearSelection({ commitCuePanel: false });
    MaweHistory.editorHistory.clear();
    MaweBoot.DATA.timebase = { unit: 'frames', fps };
    const segment = (frames, id, disabled) => {
      const start = MaweTimeline.millisecondsFromFrameNumber(frames[0], fps);
      const end = MaweTimeline.millisecondsFromFrameNumber(frames[1], fps);
      return { id, start, end, start_frame: frames[0], end_frame: frames[1], text: id, disabled,
        items: [{ start, end, start_frame: frames[0], end_frame: frames[1], text: id }] };
    };
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(0, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
      ...mainFrames.map((frames, index) => segment(frames, `frame-main-${index}`, index !== target)));
    {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      AsrEditorUtils.ensureStableSegmentIds(main.segments, main.id);
      const fixture = AsrEditorUtils.importProject({
        segments: main.segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
        multi_subtitle: {
          schema: 'moy.asr.multi_subtitle.v1', enabled: extensionFrames.length > 0, display_mode: 'both',
          tracks: extensionFrames.length ? [{ id: 'frame-extension', role: 'extension', name: 'Bound',
            segments: extensionFrames.map((frames, index) => segment(frames, `frame-extension-${index}`, index !== follower)) }] : [],
          bindings: extensionFrames.length ? [{ id: 'frame-binding', track_id: 'frame-extension',
            main_segment_ids: [`frame-main-${target}`], extension_segment_ids: [`frame-extension-${follower}`] }] : [],
        },
      }).project;
      MaweBoot.DATA.tracks = MaweBoot.DATA.tracks.filter(track => track.role !== 'secondary')
        .concat(AsrEditorUtils.getTracksByRole(fixture, 'secondary'));
      MaweBoot.DATA.bilingual = fixture.bilingual;
      MaweBoot.DATA.bindings = fixture.bindings.map(binding => ({ ...binding, source: { ...binding.source, track_id: main.id } }));
    }
    MaweCuePanel.renderAll();
  }, { fps, mainFrames, target, extensionFrames, follower });
}

function readOffsetProject(page, { includeDirtyFlags = false } = {}) {
  return page.evaluate(includeDirtyFlags => {
    const project = includeDirtyFlags ? MaweBoot.DATA : AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA);
    return { segments: AsrEditorUtils.getMainTrack(project).segments,
      multi: { tracks: AsrEditorUtils.getTracksByRole(project, 'secondary'),
        bindings: project.bindings, bilingual: project.bilingual },
      undo: MaweHistory.editorHistory.undoLength() };
  }, includeDirtyFlags);
}

for (const fps of [30, 29.97]) {
  for (const direction of [1, -1]) {
    for (const bound of [false, true]) {
      test(`advanced frame offset accepts ${direction > 0 ? 'positive' : 'negative'} rounded touching boundaries at ${fps} FPS${bound ? ' with bound secondary cues' : ''}`, async ({ page }) => {
        await loadAttachedCues(page, false);
        const end = fps === 30 ? 5 : 7;
        const mainFrames = bound
          ? (direction > 0 ? [[2, 5], [30, 40]] : [[0, 3], [30, 40]])
          : (direction > 0 ? [[end - 3, end], [end + 2, end + 5]] : [[0, 2], [4, 7]]);
        const extensionFrames = !bound ? [] : direction > 0
          ? (fps === 30 ? [[3, 6], [8, 11]] : [[4, 7], [9, 12]])
          : [[0, 2], [4, 7]];
        const target = direction > 0 ? 0 : 1;
        const follower = direction > 0 ? 0 : 1;
        await seedFrameOffsetRanges(page, { fps, mainFrames, target, extensionFrames, follower });
        await page.locator(`.cue[data-idx="${target}"]`).click();
        const before = await readOffsetProject(page);
        const offset = direction * Math.round(2 * 1000 / fps);
        await openTimeOffsetForCue(page, target, offset);
        await expect(page.locator('#subtitle-time-offset-dialog')).toBeHidden();
        const shifted = (frames) => ({
          start_frame: frames[0] + direction * 2, end_frame: frames[1] + direction * 2,
          start: Math.round((frames[0] + direction * 2) * 1000 / fps),
          end: Math.round((frames[1] + direction * 2) * 1000 / fps),
        });
        const after = await readOffsetProject(page);
        expect(after.segments[target]).toMatchObject(shifted(mainFrames[target]));
        expect(after.segments[target].items[0]).toMatchObject(shifted(mainFrames[target]));
        expect(after.segments[1 - target]).toEqual(before.segments[1 - target]);
        if (bound) {
          expect(after.multi.tracks[0].segments[follower]).toMatchObject(shifted(extensionFrames[follower]));
          expect(after.multi.tracks[0].segments[follower].items[0]).toMatchObject(shifted(extensionFrames[follower]));
          expect(after.multi.tracks[0].segments[1 - follower]).toEqual(before.multi.tracks[0].segments[1 - follower]);
        }
        expect(after.undo).toBe(1);
        await page.evaluate(() => MaweHistory.performUndo());
        const restored = await readOffsetProject(page, { includeDirtyFlags: true });
        // Undo retains session highlights; compare the complete project data
        // separately from the deliberate, non-persistent highlight flags.
        const withoutHighlights = value => {
          const copy = structuredClone(value);
          const tracks = Array.isArray(copy) ? [{ segments: copy }] : copy.tracks;
          for (const track of tracks) {
            delete track._dirty;
            for (const segment of track.segments) delete segment._dirty;
          }
          return copy;
        };
        expect(withoutHighlights(restored.segments)).toEqual(withoutHighlights(before.segments));
        expect(withoutHighlights(restored.multi)).toEqual(withoutHighlights(before.multi));
        expect(restored.segments[target]._dirty).toBe(true);
        if (bound) expect(restored.multi.tracks[0].segments[follower]._dirty).toBe(true);
      });
    }
  }
  test(`advanced frame offset rejects real bound collisions and media bounds atomically at ${fps} FPS`, async ({ page }) => {
    await loadAttachedCues(page, false);
    const lastFrame = Math.round(DURATION_MS * fps / 1000);
    for (const { extensionFrames, offset } of [
      { extensionFrames: [[4, 7], [8, 11]], offset: Math.round(2 * 1000 / fps) },
      { extensionFrames: [[lastFrame - 3, lastFrame]], offset: Math.round(2 * 1000 / fps) },
      { extensionFrames: [[1, 4]], offset: -Math.round(2 * 1000 / fps) },
    ]) {
      await seedFrameOffsetRanges(page, { fps, mainFrames: [[30, 40], [60, 70]], extensionFrames });
      await page.locator('.cue[data-idx="0"]').click();
      const before = await readOffsetProject(page, { includeDirtyFlags: true });
      await openTimeOffsetForCue(page, 0, offset);
      await expect(page.locator('.hint-card.hint-invalid').first()).toContainText('绑定的副字幕空间受阻');
      expect(await readOffsetProject(page, { includeDirtyFlags: true })).toEqual(before);
    }
  });
}

test('automatic adjacent snapping is on by default and Alt temporarily disables it', async ({ page }) => {
  await loadAttachedCues(page);
  await expect(page.locator('#auto-snap-adjacent-cues')).toBeChecked();
  await page.locator('.cue[data-idx="0"]').click();
  await page.keyboard.press('Control+Shift+ArrowRight');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10050 },
    { start: 10050, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await page.keyboard.press('Alt+Control+Shift+ArrowLeft');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10000 },
    { start: 10050, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('automatic adjacent snapping links shared-boundary dragging by default and Alt reverses it', async ({ page }) => {
  // 传统模式：共享边界手柄的联动/独立由「联动调整相邻字幕」开关决定。
  await loadAttachedCues(page, true, 'classic');
  const dragSharedBoundary = async (altKey = false) => {
    const handle = page.locator('.waveform-cue-block[data-idx="0"] .waveform-cue-handle.right').first();
    const handleBox = await stableVisibleBoundingBox(page, handle);
    const row = handle.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
    const rowBox = await row.boundingBox();
    const rowStart = Number(await row.getAttribute('data-start-ms'));
    const rowEnd = Number(await row.getAttribute('data-end-ms'));
    expect(rowBox).not.toBeNull();
    expect(rowEnd).toBeGreaterThan(rowStart);
    const deltaMs = -500;
    const deltaX = (rowBox.width * deltaMs) / (rowEnd - rowStart);
    const startX = handleBox.x + handleBox.width / 2;
    const y = handleBox.y + handleBox.height / 2;
    if (altKey) await page.keyboard.down('Alt');
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
    await page.mouse.move(startX + deltaX, y, { steps: 5 });
    await page.mouse.up();
    if (altKey) await page.keyboard.up('Alt');
  };

  // 默认开启：共享边界拖动联动相邻字幕；拖动期间状态栏提示当前吸附模式。
  await dragSharedBoundary();
  await expect(page.locator('#waveform-status'))
    .toContainText('当前为相邻字幕自动吸附模式，按住 Alt 可以临时解除吸附');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9500 },
    { start: 9500, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 10000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 10000;
    MaweCuePanel.renderAll();
  });
  // Alt 临时反转：只移动当前字幕的边界，相邻字幕保持不动。
  await dragSharedBoundary(true);
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9500 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('dual mode links both edges via the seam zone while side handles trim independently', async ({ page }) => {
  // 新默认（中缝联动）：贴合字幕对的中缝区负责联动拖动；相接侧手柄始终独立。
  await loadAttachedCues(page);
  const dragZoneBy = async (deltaMs) => {
    const zone = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
    await expect(zone).toBeVisible();
    await expect(zone).toHaveClass(/at-row-end/);
    const zoneBox = await zone.boundingBox();
    const row = zone.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
    const rowBox = await row.boundingBox();
    const rowStart = Number(await row.getAttribute('data-start-ms'));
    const rowEnd = Number(await row.getAttribute('data-end-ms'));
    expect(zoneBox).not.toBeNull();
    expect(rowEnd).toBeGreaterThan(rowStart);
    const startX = zoneBox.x + zoneBox.width / 2;
    const y = zoneBox.y + zoneBox.height / 2;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    // 普通中缝点击替换为前后两句（同一字幕可能跨行分片，用下标集合断言）。
    await expect.poll(() => page.evaluate(() => [
      ...new Set([...document.querySelectorAll('.waveform-cue-block.selected')]
        .map((block) => block.dataset.idx)),
    ].sort())).toEqual(['0', '1']);
    await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
    await page.mouse.move(startX + (rowBox.width * deltaMs) / (rowEnd - rowStart), y, { steps: 5 });
    await page.mouse.up();
  };

  // 行末中缝也可拖动，两侧边界一起联动，状态栏提示新模式。
  await page.locator('.cue[data-idx="2"]').click({ modifiers: ['Control'] });
  await dragZoneBy(-500);
  await expect(page.locator('#waveform-status'))
    .toContainText('中缝联动：中缝拖动两侧一起移动');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9500 },
    { start: 9500, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 10000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 10000;
    MaweCuePanel.renderAll();
  });

  // 单独拖动 A 的右手柄：只调整当前字幕，相邻字幕保持不动。
  const handle = page.locator('.waveform-cue-block[data-idx="0"] .waveform-cue-handle.right').first();
  const handleBox = await stableVisibleBoundingBox(page, handle);
  const row = handle.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await row.boundingBox();
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  const startX = handleBox.x + handleBox.width / 2;
  const y = handleBox.y + handleBox.height / 2;
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
  await page.mouse.move(startX + (rowBox.width * -500) / (rowEnd - rowStart), y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9500 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('shared seams align exactly, stay hidden across an 80ms gap, and use accent feedback', async ({ page }) => {
  await loadAttachedCues(page);
  const zone = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
  await expect(zone).toBeVisible();
  await page.evaluate(() => {
    {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      AsrEditorUtils.ensureStableSegmentIds(main.segments, main.id);
      const fixture = AsrEditorUtils.importProject({
        segments: main.segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
        multi_subtitle: {
          schema: 'moy.asr.multi_subtitle.v1',
          enabled: true,
          display_mode: 'both',
          tracks: [{
            id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
            segments: [
              { id: 'extension-001', start: 5000, end: 10000, text: 'First' },
              { id: 'extension-002', start: 10000, end: 18000, text: 'Second' },
            ],
          }],
          bindings: [],
        },
      }).project;
      MaweBoot.DATA.tracks = MaweBoot.DATA.tracks.filter(track => track.role !== 'secondary')
        .concat(AsrEditorUtils.getTracksByRole(fixture, 'secondary'));
      MaweBoot.DATA.bilingual = fixture.bilingual;
      MaweBoot.DATA.bindings = fixture.bindings.map(binding => ({ ...binding, source: { ...binding.source, track_id: main.id } }));
    }
    {
      const overlay = AsrEditorUtils.ensureOverlayTrack(MaweBoot.DATA);
      Object.assign(overlay, {
          enabled: true,
          segments: [
            { id: 'overlay-001', start: 5000, end: 10000, text: 'First overlay' },
            { id: 'overlay-002', start: 10000, end: 18000, text: 'Second overlay' },
          ],
        });
      AsrEditorUtils.ensureStableSegmentIds(overlay.segments, overlay.id);
    }
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  const firstPosition = await zone.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const rowRect = element.closest('.waveform-row').getBoundingClientRect();
    const row = element.closest('.waveform-row');
    const start = Number(row.dataset.startMs);
    const end = Number(row.dataset.endMs);
    const seam = Number(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end);
    const boundaryX = rowRect.left + row.clientLeft
      + ((seam - start) / (end - start)) * row.clientWidth;
    return {
      hitWidth: rect.width,
      atRowEnd: element.classList.contains('at-row-end'),
      visibleLineEdge: rect.right,
      boundaryX,
    };
  });
  expect(firstPosition.hitWidth).toBe(8);
  expect(firstPosition.atRowEnd).toBe(true);
  expect(Math.abs(firstPosition.visibleLineEdge - firstPosition.boundaryX)).toBeLessThan(1);

  const handleCursors = await page.evaluate(() => Object.fromEntries(
    ['main', 'extension', 'overlay'].map((track) => [track,
      [...document.querySelectorAll(`.waveform-cue-block[data-track="${track}"] .waveform-cue-handle`)]
        .map((handle) => ({ side: handle.classList.contains('left') ? 'left' : 'right', cursor: getComputedStyle(handle).cursor })),
    ]),
  ));
  for (const track of ['main', 'extension', 'overlay']) {
    expect(handleCursors[track].map(({ side }) => side)).toContain('left');
    expect(handleCursors[track].map(({ side }) => side)).toContain('right');
    expect(handleCursors[track].every(({ cursor }) => cursor === 'ew-resize')).toBe(true);
  }
  expect(await zone.evaluate((element) => getComputedStyle(element).cursor)).toContain('data:image/svg+xml');

  await zone.hover();
  await expect.poll(() => zone.evaluate((element) => getComputedStyle(element).opacity)).toBe('0.78');
  const themeFeedback = await page.evaluate(() => {
    const root = document.documentElement;
    const target = document.querySelector('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
    const probe = document.createElement('span');
    probe.style.cssText = 'position:fixed;visibility:hidden;background:var(--accent)';
    document.body.appendChild(probe);
    const result = [];
    for (const [theme, accent] of [['dark', 'blue'], ['light', 'orange'], ['dark', 'custom']]) {
      root.dataset.theme = theme;
      root.dataset.accent = accent;
      if (accent === 'custom') root.style.setProperty('--accent-custom', '#48b878');
      const pseudo = getComputedStyle(target, '::before');
      result.push({
        opacity: getComputedStyle(target).opacity,
        lineColor: pseudo.backgroundColor,
        accentColor: getComputedStyle(probe).backgroundColor,
      });
    }
    root.dataset.theme = 'dark';
    root.dataset.accent = 'blue';
    root.style.removeProperty('--accent-custom');
    probe.remove();
    return result;
  });
  for (const feedback of themeFeedback) {
    expect(feedback.opacity).toBe('0.78');
    expect(feedback.lineColor).toBe(feedback.accentColor);
  }

  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 9000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 9000;
    MaweCuePanel.renderAll();
  });
  const inRowZone = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
  await expect(inRowZone).toBeVisible();
  const inRowPosition = await inRowZone.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const rowRect = element.closest('.waveform-row').getBoundingClientRect();
    const row = element.closest('.waveform-row');
    const expected = rowRect.left + row.clientLeft + ((9000 - Number(row.dataset.startMs))
      / (Number(row.dataset.endMs) - Number(row.dataset.startMs))) * row.clientWidth;
    return Math.abs(rect.left + rect.width / 2 - expected);
  });
  expect(inRowPosition).toBeLessThan(1);

  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 9080;
    MaweCuePanel.renderAll();
  });
  await expect(page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]'))
    .toHaveCount(0);
});

test('crossing visible waveform rows keeps horizontal-only seam movement across row edges', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await loadAttachedCues(page);
  await page.evaluate(() => {
    const scroll = document.querySelector('.waveform-scroll');
    scroll.style.right = 'auto';
    scroll.style.width = '700px';
  });
  const seam = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
  await expect(seam).toBeVisible();
  const seamBox = await seam.boundingBox();
  const firstRow = page.locator('.waveform-row[data-row-index="0"]');
  const secondRow = page.locator('.waveform-row[data-row-index="1"]');
  const firstBox = await firstRow.boundingBox();
  const secondBox = await secondRow.boundingBox();
  const viewportBox = await page.locator('.waveform-scroll').boundingBox();
  expect(seamBox).not.toBeNull();
  expect(firstBox).not.toBeNull();
  expect(secondBox).not.toBeNull();
  expect(viewportBox).not.toBeNull();
  await page.mouse.move(seamBox.x + seamBox.width / 2, seamBox.y + seamBox.height / 2);
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/shared-boundary-drag-active/);
  await expect(page.locator('.waveform-pointer-line.boundary-snapped')).toBeVisible();

  const startX = seamBox.x + seamBox.width / 2;
  await page.mouse.move(startX, secondBox.y + secondBox.height / 2, { steps: 8 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(10000);
  await expect.poll(() => page.locator(
    '.waveform-row[data-row-index="0"] .waveform-cue-boundary[data-left-idx="0"].dragging',
  ).count()).toBe(1);
  const rowOneCursorStyle = await page.locator('#waveform-pane').evaluate((pane) => getComputedStyle(pane).cursor);
  expect(rowOneCursorStyle).toContain('data:image/svg+xml');

  const targetX = Math.min(
    viewportBox.x + viewportBox.width + 400,
    page.viewportSize().width - 10,
  );
  expect(targetX).toBeLessThan(page.viewportSize().width);
  expect(targetX).toBeGreaterThan(firstBox.x + firstBox.width);
  await page.mouse.move(targetX, secondBox.y + secondBox.height / 2, { steps: 8 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBeGreaterThan(12000);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBeLessThan(17900);
  await expect.poll(() => page.locator(
    '.waveform-row[data-row-index="1"] .waveform-cue-boundary[data-left-idx="0"].dragging',
  ).count()).toBe(1);
  const snappedLineError = await page.locator('.waveform-pointer-line.boundary-snapped').evaluate((marker) => {
    const row = marker.closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    const lineRect = marker.getBoundingClientRect();
    const rowStart = Number(row.dataset.startMs);
    const rowEnd = Number(row.dataset.endMs);
    const seamMs = Number(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end);
    const expectedX = rect.left + row.clientLeft
      + ((seamMs - rowStart) / (rowEnd - rowStart)) * row.clientWidth;
    return Math.abs(lineRect.left + lineRect.width / 2 - expectedX);
  });
  expect(snappedLineError).toBeLessThan(1);
  const dragStyles = await page.locator(
    '.waveform-row[data-row-index="1"] .waveform-cue-boundary[data-left-idx="0"]',
  ).evaluate((element) => ({
    opacity: getComputedStyle(element).opacity,
    cursor: getComputedStyle(document.getElementById('waveform-pane')).cursor,
  }));
  expect(dragStyles.opacity).toBe('0.85');
  expect(dragStyles.cursor).toContain('data:image/svg+xml');

  const currentBoundary = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end);
  const rowGapY = (firstBox.y + firstBox.height + secondBox.y) / 2;
  if (secondBox.y > firstBox.y + firstBox.height) {
    await page.mouse.move(targetX, rowGapY);
    await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(currentBoundary);
  }

  await page.mouse.move(targetX, firstBox.y + firstBox.height / 2, { steps: 8 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(currentBoundary);
  await page.mouse.move(startX, firstBox.y + firstBox.height / 2, { steps: 8 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(10000);
  await page.mouse.up();
  await expect(page.locator('.waveform-pointer-line.boundary-snapped')).toHaveCount(0);
  await expect(page.locator('.waveform-row[data-row-index="0"] .waveform-pointer-line:not([hidden])'))
    .toHaveCount(1);
  await expect.poll(() => page.evaluate(() => (
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end === AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start
  ))).toBe(true);
});

test('moving a cue keeps tracking horizontal pointer deltas past its waveform row', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await loadAttachedCues(page);
  await page.evaluate(() => {
    const scroll = document.querySelector('.waveform-scroll');
    scroll.style.right = 'auto';
    scroll.style.width = '700px';
  });

  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="2"]').first();
  const blockBox = await stableVisibleBoundingBox(page, block);
  const row = block.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await row.boundingBox();
  const viewportBox = await page.locator('.waveform-scroll').boundingBox();
  expect(rowBox).not.toBeNull();
  expect(viewportBox).not.toBeNull();

  const startX = blockBox.x + blockBox.width / 2;
  const y = blockBox.y + blockBox.height / 2;
  const targetX = Math.min(
    viewportBox.x + viewportBox.width + 400,
    page.viewportSize().width - 10,
  );
  expect(targetX).toBeLessThan(page.viewportSize().width);
  expect(targetX).toBeGreaterThan(rowBox.x + rowBox.width);
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(targetX, y, { steps: 10 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].start)).toBeGreaterThan(30000);
  await expect.poll(() => page.locator(
    '.waveform-row[data-row-index="3"] .waveform-cue-block[data-track="main"][data-idx="2"]',
  ).count()).toBe(1);
  await expect(page.locator(
    '.waveform-row[data-row-index="2"] .waveform-cue-block[data-track="main"][data-idx="2"]',
  )).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => page.locator(
    '.waveform-row[data-row-index="3"] .waveform-cue-block[data-track="main"][data-idx="2"]',
  ).count()).toBe(1);
});

test('selected cue group reflows fragments into the next waveform row while dragging', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await loadAttachedCues(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(
      0,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
      { id: 'timing-a', start: 21000, end: 25000, text: 'A', items: [] },
      { id: 'timing-b', start: 25000, end: 28000, text: 'B', items: [] },
      { id: 'timing-c', start: 28000, end: 29000, text: 'C', items: [] },
      { id: 'timing-d', start: 29000, end: 33000, text: 'D', items: [] },
      { id: 'timing-e', start: 33000, end: 35000, text: 'E', items: [] },
    );
    MaweCuePanel.renderAll();
    MaweSelection.selectOnly(2);
    MaweSelection.addManyToSelection([3, 4]);
    const scroll = document.querySelector('.waveform-scroll');
    scroll.style.right = 'auto';
    scroll.style.width = '700px';
  });

  const sourceRow = page.locator('.waveform-row[data-row-index="2"]');
  const targetRow = page.locator('.waveform-row[data-row-index="3"]');
  const cue = sourceRow.locator('.waveform-cue-block[data-track="main"][data-idx="2"]');
  await expect(cue).toBeVisible();
  await expect(targetRow.locator('.waveform-cue-block[data-track="main"][data-idx="2"]')).toHaveCount(0);
  const cueBox = await cue.boundingBox();
  const rowBox = await sourceRow.boundingBox();
  const rowContent = await sourceRow.evaluate((row) => ({ clientLeft: row.clientLeft, clientWidth: row.clientWidth }));
  expect(cueBox).not.toBeNull();
  expect(rowBox).not.toBeNull();
  const startX = cueBox.x + cueBox.width / 2;
  const dragY = cueBox.y + cueBox.height / 2;
  const targetX = rowBox.x + rowContent.clientLeft + rowContent.clientWidth * 1.2;

  await page.mouse.move(startX, dragY);
  await page.mouse.down();
  await page.mouse.move(targetX, dragY, { steps: 8 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].start)).toBeGreaterThan(30000);
  await expect.poll(() => targetRow.locator('.waveform-cue-block[data-track="main"][data-idx="2"]').count()).toBe(1);
  await expect(sourceRow.locator('.waveform-cue-block[data-track="main"][data-idx="2"]')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => page.locator(
    '.waveform-row[data-row-index="3"] .waveform-cue-block[data-track="main"][data-idx="2"]',
  ).count()).toBe(1);
});

test('A/D on an independent right handle follows the effective end edge', async ({ page }) => {
  await loadAttachedCues(page, false, 'classic');
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'special-edit');
  const step = page.locator('#cue-move-step');
  await step.fill('100');
  await step.press('Tab');
  await page.keyboard.press('Escape');

  const handle = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-handle.right').first();
  const handleBox = await stableVisibleBoundingBox(page, handle);
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await expect(page.locator('.waveform-pointer-line.boundary-snapped')).toBeVisible();
  await page.keyboard.press('a');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(9900);

  const line = page.locator('.waveform-row[data-row-index="0"] .waveform-pointer-line.boundary-snapped');
  await expect(line).toBeVisible();
  const lineError = await line.evaluate((marker) => {
    const row = marker.closest('.waveform-row');
    const rowRect = row.getBoundingClientRect();
    const markerRect = marker.getBoundingClientRect();
    const rowStart = Number(row.dataset.startMs);
    const rowEnd = Number(row.dataset.endMs);
    const expectedX = rowRect.left + row.clientLeft
      + ((9900 - rowStart) / (rowEnd - rowStart)) * row.clientWidth;
    return Math.abs(markerRect.left + markerRect.width / 2 - expectedX);
  });
  expect(lineError).toBeLessThan(1);
  expect(await line.evaluate((marker) => getComputedStyle(marker).backgroundColor))
    .toBe(await page.locator('#waveform-pane').evaluate((pane) => {
      const probe = document.createElement('span');
      probe.style.background = 'var(--accent)';
      pane.appendChild(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    }));

  await page.mouse.up();
  await expect(page.locator('.waveform-pointer-line.boundary-snapped')).toHaveCount(0);
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9900 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('Escape and pointer cancellation restore the normal pointer line', async ({ page }) => {
  await loadAttachedCues(page);
  const dragSeam = async (targetMs) => {
    const seam = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
    const box = await seam.boundingBox();
    const row = seam.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
    const rowBox = await row.boundingBox();
    const start = Number(await row.getAttribute('data-start-ms'));
    const end = Number(await row.getAttribute('data-end-ms'));
    const content = await row.evaluate((element) => ({
      clientLeft: element.clientLeft,
      clientWidth: element.clientWidth,
    }));
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(
      rowBox.x + content.clientLeft + content.clientWidth * ((targetMs - start) / (end - start)),
      box.y + box.height / 2,
      { steps: 5 },
    );
    await expect(page.locator('.waveform-pointer-line.boundary-snapped')).toBeVisible();
  };

  await dragSeam(9500);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).not.toBe(10000);
  await page.keyboard.press('Escape');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
  await expect(page.locator('.waveform-pointer-line.boundary-snapped')).toHaveCount(0);
  await expect(page.locator('.waveform-row[data-row-index="0"] .waveform-pointer-line:not([hidden])'))
    .toHaveCount(1);
  await page.mouse.up();

  await page.evaluate(() => {
    window.__boundaryPointerId = 0;
    window.__boundaryPointerPosition = null;
    window.addEventListener('pointerdown', (event) => {
      window.__boundaryPointerId = event.pointerId;
    }, { capture: true, once: true });
    window.addEventListener('pointermove', (event) => {
      window.__boundaryPointerPosition = { clientX: event.clientX, clientY: event.clientY };
    }, { capture: true });
  });
  await dragSeam(9500);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).not.toBe(10000);
  await page.evaluate(() => {
    const point = window.__boundaryPointerPosition;
    window.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true,
      pointerId: window.__boundaryPointerId,
      clientX: point.clientX,
      clientY: point.clientY,
    }));
  });
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
  await expect(page.locator('.waveform-pointer-line.boundary-snapped')).toHaveCount(0);
  await expect(page.locator('.waveform-row[data-row-index="0"] .waveform-pointer-line:not([hidden])'))
    .toHaveCount(1);
  await page.mouse.up();
});

test('dual-mode extension seam replaces the existing selection with both adjacent cues', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      AsrEditorUtils.ensureStableSegmentIds(main.segments, main.id);
      const fixture = AsrEditorUtils.importProject({
        segments: main.segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
        multi_subtitle: {
          schema: 'moy.asr.multi_subtitle.v1',
          enabled: true,
          display_mode: 'both',
          tracks: [{
            id: 'extension-1',
            role: 'extension',
            name: 'English',
            language: 'English',
            split_mode: 'word',
            segments: [
              { id: 'extension-001', start: 5000, end: 10000, text: 'First' },
              { id: 'extension-002', start: 10000, end: 18000, text: 'Second' },
              { id: 'extension-003', start: 25000, end: 30000, text: 'Third' },
            ],
          }],
          bindings: [],
        },
      }).project;
      MaweBoot.DATA.tracks = MaweBoot.DATA.tracks.filter(track => track.role !== 'secondary')
        .concat(AsrEditorUtils.getTracksByRole(fixture, 'secondary'));
      MaweBoot.DATA.bilingual = fixture.bilingual;
      MaweBoot.DATA.bindings = fixture.bindings.map(binding => ({ ...binding, source: { ...binding.source, track_id: main.id } }));
    }
    MaweCuePanel.renderAll({ waveform: 'full' });
  });

  const mainZone = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
  const extensionZone = page.locator('.waveform-cue-boundary[data-track="extension"][data-left-idx="0"]');
  await expect(mainZone).toBeVisible();
  await expect(extensionZone).toBeVisible();
  const mainZoneBox = await mainZone.boundingBox();
  const extensionZoneBox = await extensionZone.boundingBox();
  if (!mainZoneBox || !extensionZoneBox) throw new Error('双语字幕中缝没有有效布局');
  expect(mainZoneBox.y).toBeLessThan(extensionZoneBox.y);

  await mainZone.click();
  await expect.poll(() => page.evaluate(() => ({
    main: [...document.querySelectorAll('.waveform-cue-block.selected[data-track="main"]')]
      .map((block) => block.dataset.idx).sort(),
    extension: [...document.querySelectorAll('.waveform-cue-block.selected[data-track="extension"]')]
      .map((block) => block.dataset.extIdx).sort(),
  }))).toEqual({ main: ['0', '1'], extension: [] });

  await page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="2"]').first()
    .click({ modifiers: ['Control'] });
  const zone = extensionZone;
  await expect(zone).toBeVisible();
  await zone.click();
  await expect.poll(() => page.evaluate(() => [
    ...new Set([...document.querySelectorAll('.waveform-cue-block.selected[data-track="extension"]')]
      .map((block) => block.dataset.extIdx)),
  ].sort())).toEqual(['0', '1']);
});

test('an independent shared-boundary drag can reverse before release', async ({ page }) => {
  // 该测试验证传统模式「自动吸附关闭」时的独立拖动路径，显式关闭开关。
  await loadAttachedCues(page, false, 'classic');
  const handle = page.locator('.waveform-cue-block[data-idx="0"] .waveform-cue-handle.right').first();
  const handleBox = await stableVisibleBoundingBox(page, handle);
  const row = handle.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await row.boundingBox();
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  expect(rowBox).not.toBeNull();
  expect(rowEnd).toBeGreaterThan(rowStart);

  const startX = handleBox.x + handleBox.width / 2;
  const y = handleBox.y + handleBox.height / 2;
  const deltaX = (rowBox.width * -500) / (rowEnd - rowStart);
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
  await page.mouse.move(startX + deltaX, y, { steps: 5 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(9500);

  // 回到按下时的共享边界；旧逻辑会把 9500 当成单向上限，无法回到 10000。
  await page.mouse.move(startX, y, { steps: 5 });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(10000);
  await page.mouse.up();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 10000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  // 关闭自动吸附时按住 Alt：共享边界临时联动拖动，状态栏在「共享边界」
  // 文本旁提示未启用自动吸附及 Alt 临时启用方式。
  await page.keyboard.down('Alt');
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
  await page.mouse.move(startX + deltaX, y, { steps: 4 });
  await expect(page.locator('#waveform-status'))
    .toContainText('当前未启用相邻字幕自动吸附，按住 Alt 可以临时启用');
  await page.mouse.up();
  await page.keyboard.up('Alt');
});

test('explicit Shift snapping remains available when automatic adjacent snapping is off', async ({ page }) => {
  // Shift 贴合是显式命令；这里显式关闭自动吸附，验证其不受开关影响。
  await loadAttachedCues(page, false);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 9000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 10000;
    MaweCuePanel.renderAll();
  });
  await page.locator('.cue[data-idx="1"]').click();
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9000 },
    { start: 9000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('Shift+arrow keys snap selected subtitle boundaries to neighbors', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 9000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 10000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].end = 18000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].start = 20000;
    MaweCuePanel.renderAll();
  });
  await page.locator('.cue[data-idx="1"]').click();

  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9000 },
    { start: 9000, end: 18000 },
    { start: 20000, end: 30000 },
  ]);

  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9000 },
    { start: 9000, end: 20000 },
    { start: 20000, end: 30000 },
  ]);
});

test('A/D adjusts a held subtitle block and a held shared boundary', async ({ page }) => {
  await loadAttachedCues(page, true);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'special-edit');
  const step = page.locator('#cue-move-step');
  await step.fill('100');
  await step.press('Tab');
  await page.keyboard.press('Escape');

  const block = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await expect(block).toBeVisible();
  const blockBox = await stableVisibleBoundingBox(page, block);
  await page.mouse.move(blockBox.x + blockBox.width / 2, blockBox.y + blockBox.height / 2);
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
  await page.keyboard.press('d');
  await page.mouse.up();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5100, end: 10100 },
    { start: 10100, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  // 新模式（中缝联动）下，按住中缝拖动区再按 D：共享边界联动移动。
  const boundary = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
  await boundary.hover();
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
  await page.keyboard.press('d');
  await page.mouse.up();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5100, end: 10200 },
    { start: 10200, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

// 松手前字幕面板仍是按下瞬间的旧起点/旧时长；保存路径在拖动期间提交
// 面板旧值曾把结束时间从 18000 改成 18100（CI 偶发红）。两条回归分别
// 锁定静默保存延后与显式保存序列化实时模型，不依赖计时碰运气。
test('silent autosave waits while a shared boundary drag is held', async ({ page }) => {
  await loadAttachedCues(page, true);
  await page.evaluate(() => MaweSettings.updateEditorSettings({ autoSaveProject: false }));
  const requests = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/api/project')) return;
    const queue = [request.postDataJSON()];
    while (queue.length) {
      const node = queue.shift();
      if (node?.id === 'timing-second') { requests.push({ start: node.start, end: node.end }); break; }
      if (node && typeof node === 'object') queue.push(...Object.values(node));
    }
  });

  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'special-edit');
  const step = page.locator('#cue-move-step');
  await step.fill('100');
  await step.press('Tab');
  await page.keyboard.press('Escape');

  const block = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await expect(block).toBeVisible();
  const blockBox = await stableVisibleBoundingBox(page, block);
  await page.mouse.move(blockBox.x + blockBox.width / 2, blockBox.y + blockBox.height / 2);
  await page.mouse.down();
  await page.keyboard.press('d');
  await page.mouse.up();

  const boundary = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
  await boundary.hover();
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/shared-boundary-drag-active/);
  await page.keyboard.press('d');
  // 拖动未提交：静默保存必须等待，不发请求，也不改写拖动中的边界。
  const deferred = await page.evaluate(() => MaweProjectSave.saveCurrentProject({ silent: true }));
  expect(deferred).toBe(false);
  expect(requests).toEqual([]);
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5100, end: 10200 },
    { start: 10200, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
  await page.mouse.up();
  const saved = await page.evaluate(() => MaweProjectSave.saveCurrentProject({ silent: true }));
  expect(saved).toBe(true);
  expect(requests.length).toBeGreaterThanOrEqual(1);
  expect(new Set(requests)).toEqual(new Set([{ start: 10200, end: 18000 }]));
});

test('explicit save during a held boundary drag keeps live drag timing', async ({ page }) => {
  await loadAttachedCues(page, true);
  await page.evaluate(() => MaweSettings.updateEditorSettings({ autoSaveProject: false }));
  const requests = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !new URL(request.url()).pathname.endsWith('/api/project')) return;
    const queue = [request.postDataJSON()];
    while (queue.length) {
      const node = queue.shift();
      if (node?.id === 'timing-second') { requests.push({ start: node.start, end: node.end }); break; }
      if (node && typeof node === 'object') queue.push(...Object.values(node));
    }
  });

  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'special-edit');
  const step = page.locator('#cue-move-step');
  await step.fill('100');
  await step.press('Tab');
  await page.keyboard.press('Escape');

  const block = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await expect(block).toBeVisible();
  const blockBox = await stableVisibleBoundingBox(page, block);
  await page.mouse.move(blockBox.x + blockBox.width / 2, blockBox.y + blockBox.height / 2);
  await page.mouse.down();
  await page.keyboard.press('d');
  await page.mouse.up();

  const boundary = page.locator('.waveform-cue-boundary[data-track="main"][data-left-idx="0"]');
  await boundary.hover();
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/shared-boundary-drag-active/);
  await page.keyboard.press('d');
  // 显式保存不整体推迟：跳过面板旧值提交，序列化拖动中的实时模型。
  const saved = await page.evaluate(() => MaweProjectSave.saveCurrentProject());
  expect(saved).toBe(true);
  expect(requests).toEqual([{ start: 10200, end: 18000 }]);
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5100, end: 10200 },
    { start: 10200, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
  await page.mouse.up();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5100, end: 10200 },
    { start: 10200, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('A also compresses an attached preceding cue', async ({ page }) => {
  await loadAttachedCues(page, true);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'special-edit');
  const step = page.locator('#cue-move-step');
  await step.fill('100');
  await step.press('Tab');
  await page.keyboard.press('Escape');

  const block = page.locator('.waveform-cue-block[data-idx="1"]').first();
  await expect(block).toBeVisible();
  const blockBox = await stableVisibleBoundingBox(page, block);
  await page.mouse.move(blockBox.x + blockBox.width / 2, blockBox.y + blockBox.height / 2);
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
  await page.keyboard.press('a');
  await page.mouse.up();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9900 },
    { start: 9900, end: 17900 },
    { start: 25000, end: 30000 },
  ]);
});

test('Shift+A/D on a held subtitle snaps its outer boundaries to neighbors', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 9000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 10000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].end = 18000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].start = 20000;
    MaweCuePanel.renderAll();
  });
  await toggleGlobalSettings(page);
  // 关闭设置窗口：浮动窗口悬浮在波形区上方，避免按住拖动被窗口拦截。
  await toggleGlobalSettings(page);
  const block = page.locator('.waveform-cue-block[data-idx="1"]').first();
  await expect(block).toBeVisible();
  const blockBox = await stableVisibleBoundingBox(page, block);
  await page.mouse.move(blockBox.x + blockBox.width / 2, blockBox.y + blockBox.height / 2);
  await page.mouse.down();
  await expect(page.locator('#waveform-pane')).toHaveClass(/cue-drag-active/);
  await page.keyboard.press('Shift+a');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9000 },
    { start: 9000, end: 18000 },
    { start: 20000, end: 30000 },
  ]);
  await page.keyboard.press('Shift+d');
  await page.mouse.up();
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 5000, end: 9000 },
    { start: 9000, end: 20000 },
    { start: 20000, end: 30000 },
  ]);
});

test('Z/X place selected or pointer-hit subtitle boundaries at the waveform pointer', async ({ page }) => {
  await loadAttachedCues(page);
  const block = page.locator('.waveform-cue-block[data-idx="0"]').first();

  await page.locator('.cue[data-idx="0"]').click();
  await moveWaveformPointerToTime(page, block, 7000);
  await page.keyboard.press('z');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 7000, end: 10000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await moveWaveformPointerToTime(page, block, 9000);
  await page.keyboard.press('x');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 7000, end: 9000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await page.evaluate(() => MaweSelection.clearSelection());
  await moveWaveformPointerToTime(page, block, 7500);
  await page.keyboard.press('z');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 7500, end: 9000 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);

  await moveWaveformPointerToTime(page, block, 8500);
  await page.keyboard.press('x');
  await expect.poll(() => readTimings(page)).toEqual([
    { start: 7500, end: 8500 },
    { start: 10000, end: 18000 },
    { start: 25000, end: 30000 },
  ]);
});

test('word selection keeps physical clipboard keys safe when delete uses F2', async ({ page }) => {
  await loadAttachedCues(page);
  await page.evaluate(() => {
    MaweWordTiming.setEnabled(true);
    MaweWordTiming.select(0, 0);
    MaweSelection.selectOnly(0);
    MaweShortcuts.setBinding('delete', 'F2');
    window.getSelection().removeAllRanges();
    document.activeElement?.blur();
    window.__copyDeleteKeys = [];
    window.addEventListener('keydown', event => {
      if (['c', 'v', 'x'].includes(event.key.toLowerCase()) && (event.ctrlKey || event.metaKey)) {
        setTimeout(() => window.__copyDeleteKeys.push(event.defaultPrevented), 0);
      }
    }, true);
  });
  const before = await page.evaluate(() => structuredClone(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments));
  expect(await page.evaluate(() => MaweWordTiming.getSelection(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]).size)).toBe(1);
  for (const modifier of ['Control', 'Meta']) {
    for (const key of ['c', 'v', 'x']) await page.keyboard.press(`${modifier}+${key}`);
  }
  await expect.poll(() => page.evaluate(() => window.__copyDeleteKeys)).toEqual([false, false, false, false, false, false]);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments)).toEqual(before);
  expect(await page.evaluate(() => MaweWordTiming.getSelection(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]).size)).toBe(1);
});

function readAllTrackTimings(page) {
  return page.evaluate(() => {
    const timings = segments => segments.map(({ start, end }) => ({ start, end }));
    return { main: timings(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments), overlay: timings(AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments) };
  });
}

for (const { title, clicks, panel, selection, editedTrack } of [
  { title: 'single overlay', clicks: [['overlay']], panel: '叠加字幕', selection: [[], [0]], editedTrack: 'overlay' },
  { title: 'mixed selection with main panel', clicks: [['overlay'], ['main', 'ControlOrMeta']],
    panel: '主字幕', selection: [[0], [0]], editedTrack: 'both' },
  { title: 'mixed selection with overlay panel', clicks: [['main'], ['overlay', 'ControlOrMeta']],
    panel: '叠加字幕', selection: [[0], [0]], editedTrack: 'both' },
  { title: 'multiple overlay cues', clicks: [['overlay'], ['other', 'Shift']],
    panel: '叠加字幕', selection: [[], [0, 1]] },
]) {
  test(`Z/X overlay selection: ${title}`, async ({ page }) => {
    await page.route('**/api/new-features', route => route.fulfill({json: {enabled: false, seen: [], recent: ''}}));
    await loadAttachedCues(page);
    await page.evaluate(() => {
      Object.assign(AsrEditorUtils.ensureOverlayTrack(MaweBoot.DATA), {
        enabled: true,
        segments: [
          { id: 'overlay-kb-001', start: 6000, end: 12000, text: 'Overlay', items: [] },
          { id: 'overlay-kb-002', start: 20000, end: 24000, text: 'Overlay 2', items: [] },
        ],
      });
      MaweDom.overlayToggle.checked = true;
      MaweCuePanel.renderAll();
    });
    const rows = {
      main: page.locator('.cue[data-idx="0"]'),
      overlay: page.locator('.overlay-track-cue[data-overlay-idx="0"]'),
      other: page.locator('.overlay-track-cue[data-overlay-idx="1"]'),
    };
    for (const [row, modifier] of clicks) {
      await rows[row].click({ modifiers: modifier ? [modifier] : [] });
    }
    await expect(page.locator('#cue-panel-target')).toHaveText(panel);
    await expect.poll(() => page.evaluate(() => ['main', 'overlay'].map(
      track => [...MaweState.selection.indices(track)].sort((a, b) => a - b),
    ))).toEqual(selection);

    const block = page.locator('.waveform-overlay-block[data-overlay-idx="0"]').first();
    const original = await readAllTrackTimings(page);
    const afterStart = structuredClone(original);
    if (editedTrack === 'both') afterStart.main[0].start = afterStart.overlay[0].start = 7000;
    else if (editedTrack) afterStart[editedTrack][0].start = 7000;
    await moveWaveformPointerToTime(page, block, 7000);
    await page.keyboard.press('z');
    await expect.poll(() => readAllTrackTimings(page)).toEqual(afterStart);

    const afterEnd = structuredClone(afterStart);
    if (editedTrack === 'both') afterEnd.main[0].end = afterEnd.overlay[0].end = 9000;
    else if (editedTrack) afterEnd[editedTrack][0].end = 9000;
    await moveWaveformPointerToTime(page, block, 9000);
    await page.keyboard.press('x');
    await expect.poll(() => readAllTrackTimings(page)).toEqual(afterEnd);

    if (editedTrack) {
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(() => readAllTrackTimings(page)).toEqual(afterStart);
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(() => readAllTrackTimings(page)).toEqual(original);
    }
  });
}

test('Z/X respect the tightest track limit and leave disjoint ranges untouched', async ({page}) => {
  await loadAttachedCues(page);
  const actual = await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    const run = (edge, main, overlay, time) => {
      const tracks = {main, overlay};
      const scope = Object.create(editor);
      scope.options = {getSegments: track => tracks[track]};
      scope.refreshCueOverlay = () => {};
      scope.setCueBoundaryToTime(time, edge, 'main', 1, [{kind:'main',index:1},{kind:'overlay',index:1}]);
      return [main[1][edge],overlay[1][edge]];
    };
    const cues=(prev,start,end,next)=>[{start:0,end:prev},{start,end},{start:next,end:10000}];
    return [
      run('start',cues(1300,2000,5000,6000),cues(1500,2500,5500,7000),500),
      run('end',cues(1300,2000,5000,6000),cues(1500,2500,5500,7000),9000),
      run('start',cues(1300,2000,5000,6000),cues(6000,6500,7000,7500),3000),
    ];
  });
  expect(actual).toEqual([[1500,1500],[6000,6000],[2000,6500]]);
});
