import { importProject } from './helpers.mjs';
import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  disableOnboarding,
  findFreePort,
  generateWaveformPayload,
  makeTempDir,
  startServer,
} from './helpers.mjs';

async function chooseWrapChars(page, source, label) {
  const menu = page.locator('#ctxmenu');
  await source.click({ button: 'right' });
  await menu.getByRole('button', { name: '左右添加字符' }).click();
  await menu.getByText(label, { exact: true }).click();
}

test('overlay right-click presets and custom characters save and undo on the clicked cue', async ({ page }) => {
  const directory = makeTempDir('overlay-wrap-chars');
  const path = join(directory, 'project.mosp');
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [
        { id: 'overlay-001', start: 500, end: 1500, text: 'overlay cue' },
        { id: 'overlay-002', start: 2000, end: 2700, text: 'untouched overlay' },
      ],
    },
    waveform: generateWaveformPayload(3000),
  };
  writeFileSync(path, JSON.stringify(importProject(project).project), 'utf8');
  let server;
  try {
    server = await startServer(path, null, await findFreePort());
    await disableOnboarding(page);
    await page.route('**/api/new-features', route => route.request().method() === 'GET'
      ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } })
      : route.fallback());
    await page.goto(server.url);
    const row = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
    const block = page.locator('.waveform-overlay-block[data-overlay-idx="0"]').first();
    const saveState = ({ tracks }) => {
      const cues = track => track.map(({ id, start, end, text }) => ({ id, start, end, text }));
      return { main: cues(tracks.find(t => t.role === 'main').segments), overlay: cues(tracks.find(t => t.role === 'overlay').segments) };
    };
    const original = saveState(importProject(project).project);

    const main = page.locator('.cue[data-idx="0"]').first();
    const other = page.locator('.overlay-track-cue[data-overlay-idx="1"]');
    for (const [first, second, clicked] of [[row, other, row], [main, row, block], [row, main, main]]) {
      await first.click();
      await second.click({modifiers: ['ControlOrMeta']});
      const colors = () => page.evaluate(() => [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0], ...AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments]
        .map(s => Boolean(s.color_group_id)));
      await page.keyboard.press('1');
      await expect.poll(colors).toEqual(second === other ? [false, true, true] : [true, true, false]);
      await page.keyboard.press('0');
      await expect.poll(colors).toEqual([false, false, false]);
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(colors).toEqual(second === other ? [false, true, true] : [true, true, false]);
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(colors).toEqual([false, false, false]);
      await first.click();
      await second.click({modifiers: ['ControlOrMeta']});
      await chooseWrapChars(page, clicked, '中括号');
      const texts = () => page.evaluate(() => [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0], ...AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments].map(s => s.text));
      const after = second === other ? ['main cue', '[overlay cue]', '[untouched overlay]']
        : ['[main cue]', '[overlay cue]', 'untouched overlay'];
      await expect.poll(texts).toEqual(after);
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(texts).toEqual(['main cue', 'overlay cue', 'untouched overlay']);
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect.poll(texts).toEqual(after);
      await page.keyboard.press('ControlOrMeta+z');
    }

    for (const { source, preset, left, right } of [
      { source: row, preset: '中括号', left: '[', right: ']' },
      { source: block, left: '«', right: '' },
      { source: row, left: '', right: '»' },
      { source: row, left: '〈', right: '〉' },
    ]) {
      // Keep a different cue selected when opening the context menu.
      await page.locator('.overlay-track-cue[data-overlay-idx="1"]').click();
      await chooseWrapChars(page, source, preset ?? '自定义…');
      if (!preset) {
        await expect(page.locator('#wrap-chars-modal')).toHaveClass(/show/);
        await page.locator('#wrap-chars-left').fill(left);
        await page.locator('#wrap-chars-right').fill(right);
        await page.locator('#wrap-chars-confirm').click();
      }

      const edited = structuredClone(original);
      edited.overlay[0].text = `${left}overlay cue${right}`;
      await expect(row.locator('.text')).toHaveText(edited.overlay[0].text);
      // Wait for atomic replacement to finish before opening the file: Windows
      // readers can otherwise deny the server's rename with WinError 5.
      await expect.poll(() => page.evaluate(() => (
        !MaweServerSave.hasUnsavedProjectChanges() && !MaweServerSave.projectSaveInFlight
      ))).toBe(true);
      expect(saveState(JSON.parse(readFileSync(path, 'utf8')))).toEqual(edited);
      await expect(page.locator('#json-name')).not.toHaveClass(/\bdirty\b/);

      await page.keyboard.press('ControlOrMeta+z');
      await expect(row.locator('.text')).toHaveText(original.overlay[0].text);
      await expect(page.locator('#json-name')).toHaveClass(/\bdirty\b/);
      const saved = page.waitForResponse(response => response.url().endsWith('/api/project')
        && response.request().method() === 'POST');
      await page.keyboard.press('ControlOrMeta+s');
      const response = await saved;
      expect(response.ok(), await response.text()).toBe(true);
      await expect.poll(() => page.evaluate(() => !MaweServerSave.projectSaveInFlight)).toBe(true);
      expect(saveState(JSON.parse(readFileSync(path, 'utf8')))).toEqual(original);
      await expect(page.locator('#json-name')).not.toHaveClass(/\bdirty\b/);
    }
  } finally {
    await server?.stop();
    // Keep synthetic projects as evidence; do not remove other local data.
  }
});

test('feature card blocks project undo until it is closed', async ({ page }) => {
  const directory = makeTempDir('overlay-feature-undo');
  const path = join(directory, 'project.mosp');
  writeFileSync(path, JSON.stringify(importProject({
    segments: [{ id: 'main-1', start: 0, end: 2000, text: 'Main' }],
    overlay_track: { enabled: true, segments: [{ id: 'overlay-1', start: 500, end: 1500, text: 'Overlay' }] },
    waveform: generateWaveformPayload(3000),
  }).project), 'utf8');
  let server;
  try {
    server = await startServer(path, null, await findFreePort());
    await disableOnboarding(page);
    await page.goto(server.url);
    const row = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
    await chooseWrapChars(page, row, '自定义…');
    await page.locator('#wrap-chars-left').fill('«');
    await page.locator('#wrap-chars-confirm').click();
    await expect(row.locator('.text')).toHaveText('«Overlay');
    await page.locator('#help-toggle').click();
    await page.locator('#editor-new-features').click();
    const feature = page.locator('.maw-feature-dialog[open]');
    await expect(feature).toBeVisible({ timeout: 12_000 });
    await page.keyboard.press('ControlOrMeta+z');
    await expect(row.locator('.text')).toHaveText('«Overlay');
    await feature.getByRole('button', { name: '关闭' }).click();
    await expect(feature).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(row.locator('.text')).toHaveText('Overlay');
  } finally {
    await server?.stop();
  }
});

test.describe('overlay wrap guards', () => {
  const project = {
    segments: [{ id: 'shared', start: 2000, end: 2800, text: 'Moved main' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'shared', start: 500, end: 1500, text: 'Existing overlay' }],
    },
    waveform: generateWaveformPayload(5000),
  };
  let directory;
  let server;
  const row = (page, index) => page.locator(`.overlay-track-cue[data-overlay-idx="${index}"]`);

  test.beforeEach(async ({ page }) => {
    directory = makeTempDir('overlay-wrap-guards');
    const path = join(directory, 'project.mosp');
    writeFileSync(path, JSON.stringify(importProject(project).project), 'utf8');
    server = await startServer(path, null, await findFreePort());
    await disableOnboarding(page);
    await page.route('**/api/new-features', route => route.request().method() === 'GET'
      ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } })
      : route.fallback());
    await page.goto(server.url);
  });

  test.afterEach(async () => {
    await server?.stop();
    server = undefined;
  });

  test('wraps the clicked cue after a same-ID main cue moves to the overlay track', async ({ page }) => {
    const menu = page.locator('#ctxmenu');
    await page.locator('.cue[data-idx="0"]').click({ button: 'right' });
    await menu.getByRole('button', { name: '高级操作' }).click();
    await menu.getByText('转为叠加字幕', { exact: true }).click();
    await expect(row(page, 1).locator('.text')).toHaveText('Moved main');
    await expect.poll(() => page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments.map(cue => cue.id)))
      .toEqual([importProject(project).project.tracks.find(track => track.role === 'overlay').segments[0].id, 'shared']);

    await chooseWrapChars(page, row(page, 1), '中括号');
    await expect(row(page, 1).locator('.text')).toHaveText('[Moved main]');
    await expect(row(page, 0).locator('.text')).toHaveText('Existing overlay');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(row(page, 1).locator('.text')).toHaveText('Moved main');
    await expect(row(page, 0).locator('.text')).toHaveText('Existing overlay');
  });

  test('cancels a wrap when the clicked object was replaced in the same track', async ({ page }) => {
    await chooseWrapChars(page, row(page, 0), '自定义…');
    await page.locator('#wrap-chars-left').fill('Stale:');
    await page.evaluate(() => {
      // Simulate a replacement after the modal has captured its original target.
      const cues = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments;
      cues[0] = { ...cues[0], text: 'Replacement overlay' };
      MaweCuePanel.renderAll();
    });
    await page.locator('#wrap-chars-confirm').click();
    await expect(page.locator('#wrap-chars-modal')).toBeHidden();
    await expect(row(page, 0).locator('.text')).toHaveText('Replacement overlay');
    await expect(page.locator('#undo-btn')).toBeDisabled();
  });

  test('closes the old wrap dialog when a same-ID project is dropped and opened', async ({ page }) => {
    await chooseWrapChars(page, row(page, 0), '自定义…');
    await page.locator('#wrap-chars-left').fill('Project A:');
    const replacement = structuredClone(project);
    replacement.overlay_track.segments[0].text = 'Project B overlay';
    await page.evaluate(data => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify(data)], 'replacement.mosp', { type: 'application/json' }));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }));
    }, replacement);
    await expect(page.locator('#multi-subtitle-import-replace')).toHaveText('打开工程');
    await page.locator('#multi-subtitle-import-result-confirm').click();
    await expect(row(page, 0).locator('.text')).toHaveText('Project B overlay');
    await expect(page.locator('#wrap-chars-modal')).toBeHidden();

    await chooseWrapChars(page, row(page, 0), '自定义…');
    await expect(page.locator('#wrap-chars-left')).toHaveValue('');
    await page.locator('#wrap-chars-right').fill('!');
    await page.locator('#wrap-chars-confirm').click();
    await expect(row(page, 0).locator('.text')).toHaveText('Project B overlay!');
  });

  const setPlayhead = (page, time) => page.evaluate(ms => {
    MaweSettings.updateEditorSettings({ keyboardOperationReference: 'playhead' });
    MaweMediaPlayback.setTimelineCursor(ms);
  }, time);
  const timing = page => page.evaluate(() => {
    const [{ start, end }] = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments;
    return { start, end };
  });

  for (const key of ['z', 'x']) {
    test(`${key.toUpperCase()} does not edit time while the wrap dialog button has focus`, async ({ page }) => {
      await row(page, 0).click();
      await chooseWrapChars(page, row(page, 0), '自定义…');
      await page.locator('#wrap-chars-left').fill('Prefix:');
      const confirm = page.locator('#wrap-chars-confirm');
      await confirm.focus();
      await expect(confirm).toBeFocused();
      await setPlayhead(page, 900);
      await page.keyboard.press(key);
      await expect.poll(() => timing(page)).toEqual({ start: 500, end: 1500 });
      await expect(confirm).toBeFocused();
      await expect(page.locator('#undo-btn')).toBeDisabled();
    });
  }

  test('overlay playhead boundary hints do not mention the pointer', async ({ page }) => {
    await row(page, 0).click();
    await setPlayhead(page, 750);
    await page.keyboard.press('z');
    await expect.poll(() => timing(page)).toEqual({ start: 750, end: 1500 });
    await expect(page.locator('#hint-stack').getByText('已定位叠加字幕起点', { exact: true })).toBeVisible();
    await setPlayhead(page, 1250);
    await page.keyboard.press('x');
    await expect.poll(() => timing(page)).toEqual({ start: 750, end: 1250 });
    await expect(page.locator('#hint-stack').getByText('已定位叠加字幕终点', { exact: true })).toBeVisible();
  });
});
