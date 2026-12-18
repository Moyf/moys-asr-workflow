// 「选中并跳转」单击行为回归：播放过程中点击字幕列表，
// 播放头必须跳到该条开头并继续播放（等价于 F 键操作）。
import { expect, test } from '@playwright/test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir,
  DURATION_MS,
  findFreePort,
  generateProjectJson,
  generateWav,
  makeFirstCueWordSplittable,
  makeTempDir,
  disableOnboarding,
  startServer, closeSettingsPanels, openSettingsPage, toggleGlobalSettings } from './helpers.mjs';

let tempDir;
let server;
let projectPath;

test.beforeAll(async () => {
  tempDir = makeTempDir('clickseek');
  const mediaPath = join(tempDir, 'synthetic.wav');
  projectPath = join(tempDir, 'project.json');
  generateWav(mediaPath, DURATION_MS / 1000);
  generateProjectJson(projectPath);
  server = await startServer(projectPath, mediaPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

test.beforeEach(async ({ page }) => {
  // These cases exercise host clicks and keyboard controls, not feature tips.
  await page.route('**/api/new-features', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } }) : route.fallback());
  await disableOnboarding(page);
  // These cases assert click/edit semantics against a shared on-disk fixture.
  // Save behavior has its own suite; do not let a completed edit rewrite the
  // fixture loaded by the next case or by the Escape reload assertion.
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const settings = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...settings, autoSaveProject: false }));
  });
});

test('jump target is shown for both jump behaviors and hidden for select-only', async ({ page }) => {
  await page.goto(server.url);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'general');
  const behavior = page.locator('#click-behavior');
  const targetField = page.locator('#click-target-field');
  await expect(targetField).toBeVisible();
  await expect(page.locator('#click-target')).toHaveValue('pointer');

  await behavior.selectOption('select-only');
  await expect(targetField).toBeHidden();

  await behavior.selectOption('select-and-play');
  await expect(targetField).toBeVisible();
  await expect(behavior).toHaveValue('select-and-play');
});

test('media seek buttons and arrow keys use the configured seek duration', async ({ page }) => {
  await page.goto(server.url);
  await page.waitForFunction(() => {
    const media = document.getElementById('player');
    return media.readyState >= 1 && Number.isFinite(media.duration) && media.duration > 0;
  });

  const step = page.locator('#media-seek-step');
  await expect(step).toHaveValue('1000');
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'subtitle-preview');
  await step.fill('100');
  await step.press('Tab');
  await expect(step).toHaveValue('100');
  await expect(step).toHaveAttribute('min', '10');
  await expect(step).toHaveAttribute('step', '10');
  await step.focus();
  await step.press('ArrowDown');
  await expect(step).toHaveValue('90');
  await step.press('ArrowDown');
  await expect(step).toHaveValue('80');
  await step.press('ArrowUp');
  await expect(step).toHaveValue('90');
  await step.press('ArrowUp');
  await expect(step).toHaveValue('100');
  await step.press('ArrowUp');
  await expect(step).toHaveValue('200');
  await expect(step).toHaveAttribute('step', '100');
  await step.press('ArrowDown');
  await expect(step).toHaveValue('100');
  await expect(step).toHaveAttribute('step', '10');
  await step.fill('200');
  await step.press('Tab');
  await page.evaluate(() => {
    const input = document.getElementById('media-seek-step');
    input.stepDown();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(step).toHaveValue('100');
  await expect(step).toHaveAttribute('step', '10');
  await page.evaluate(() => {
    const input = document.getElementById('media-seek-step');
    input.stepUp();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(step).toHaveValue('200');
  await expect(step).toHaveAttribute('step', '100');
  await step.fill('7000');
  await step.press('Tab');
  await expect(step).toHaveValue('7000');
  await expect(step).toHaveAttribute('step', '100');
  await closeSettingsPanels(page);
  await expect.poll(() => page.evaluate(() => JSON.parse(
    localStorage.getItem('moy.asr.editor.settings.v1') || '{}',
  ).mediaSeekStepMs)).toBe(7000);

  await page.evaluate(() => { document.getElementById('player').currentTime = 20; });
  await expect(page.locator('#media-step-back')).toHaveAttribute('aria-label', '后退 7000ms');
  await page.locator('#media-step-back').evaluate((button) => button.click());
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeGreaterThan(12.85);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeLessThan(13.15);

  await page.locator('#media-step-forward').evaluate((button) => button.click());
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeGreaterThan(19.85);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeLessThan(20.15);

  await page.locator('#waveform-pane').focus();
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeGreaterThan(12.85);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeLessThan(13.15);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeGreaterThan(19.85);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeLessThan(20.15);
});

test('marks a recent project as missing after the server detects a deleted file', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#recent-projects-toggle').click();
  const item = page.locator('#recent-projects-list .dropdown-item').first();
  await expect(item).not.toHaveClass(/is-missing/);

  rmSync(projectPath);
  try {
    await item.click();

    await expect(item).toHaveClass(/is-missing/);
    await expect(item).toContainText('已失效');
  } finally {
    generateProjectJson(projectPath);
  }
});

test('context menu closes on pointerdown over blank waveform', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    document.getElementById('waveform-scroll').scrollTop = 1 * (120 + 10);
  });

  const cue = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await expect(cue).toBeVisible();
  await cue.click({ button: 'right' });
  const contextMenu = page.locator('#ctxmenu');
  await expect(contextMenu).toHaveClass(/show/);

  const row = page.locator('.waveform-row[data-row-index="1"]');
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  const blankX = box.x + box.width * 0.95;
  const blankY = box.y + box.height / 2;
  await page.mouse.move(blankX, blankY);
  await page.mouse.down();
  await expect(contextMenu).not.toHaveClass(/show/);
  await page.mouse.up();
});

test('list click auto-scroll can be disabled without disabling seek', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#cue-list-settings-toggle').click();
  const autoScroll = page.locator('#cue-list-auto-scroll-on-click');
  await expect(autoScroll).toBeChecked();
  await autoScroll.uncheck();

  await page.evaluate(() => {
    MaweBoot.DATA.segments.push(...Array.from({ length: 34 }, (_, offset) => {
      const index = MaweBoot.DATA.segments.length + offset;
      const start = index * 5000;
      return { start, end: start + 1000, text: `Extra ${index}`, items: [] };
    }));
    MaweCuePanel.renderAll();
    document.getElementById('cues-container').scrollTop = 0;
  });
  const target = page.locator('.cue[data-idx="30"]');
  await expect(target).toHaveCount(1);
  await page.evaluate(() => {
    const cue = document.querySelector('.cue[data-idx="30"]');
    cue.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, button: 0, buttons: 1, pointerId: 1,
    }));
    cue.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  await expect(target).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(() => document.getElementById('cues-container').scrollTop)).toBe(0);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeGreaterThan(140);
});

test('default list click keeps a cue already in the middle in place', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweBoot.DATA.segments.push(...Array.from({ length: 34 }, (_, offset) => {
      const index = MaweBoot.DATA.segments.length + offset;
      const start = index * 5000;
      return { start, end: start + 1000, text: `Extra ${index}`, items: [] };
    }));
    MaweCuePanel.renderAll();
    const cue = document.querySelector('.cue[data-idx="30"]');
    MaweCueListAnchor.scrollCueToCenter(cue);
  });
  await page.waitForFunction(() => !MaweCueListAnchor.cueListScroll.owner);
  const before = await page.locator('.cue[data-idx="30"]').evaluate(el => el.getBoundingClientRect().top);
  await page.evaluate(() => {
    const cue = document.querySelector('.cue[data-idx="30"]');
    cue.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, button: 0, buttons: 1, pointerId: 1,
    }));
    cue.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  await expect(page.locator('.cue[data-idx="30"]')).toHaveClass(/selected/);
  await expect.poll(() => page.locator('.cue[data-idx="30"]').evaluate(
    (el, top) => Math.abs(el.getBoundingClientRect().top - top), before,
  )).toBeLessThan(1.5);
});

test('default list click selects and seeks to cue start while keeping playback', async ({ page }) => {
  await page.goto(server.url);
  await expect(page.locator('#click-behavior')).toHaveValue('select-and-seek');
  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
  });
  // 从 1s 开始播放，模拟「播放过程中点击」（空格键是真实用户手势，evaluate 直接 play() 会被自动播放策略拦截）
  await page.evaluate(() => { document.getElementById('player').currentTime = 1; });
  await page.keyboard.press(' ');
  await page.waitForFunction(() => !document.getElementById('player').paused);

  await page.locator('.cue[data-idx="4"]').click();

  // 列表单击应立即选中；寻址后播放继续，currentTime 会前进，给 1s 容差
  await expect(page.locator('.cue[data-idx="4"]')).toHaveClass(/selected/, { timeout: 150 });
  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    const seg = MaweBoot.DATA.segments[4];
    const delta = player.currentTime - seg.start / 1000;
    return delta > -0.1 && delta < 1;
  }, undefined, { timeout: 5000 });
  await page.waitForFunction(() => !document.getElementById('player').paused);
});

test('mouse-click pause setting seeks and pauses active playback', async ({ page }) => {
  await page.goto(server.url);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'subtitle-preview');
  const pauseOnMouseClick = page.locator('#pause-on-mouse-click');
  await expect(pauseOnMouseClick).not.toBeChecked();
  await pauseOnMouseClick.check();
  await expect.poll(() => page.evaluate(() => JSON.parse(
    localStorage.getItem('moy.asr.editor.settings.v1') || '{}',
  ).pauseOnMouseClick)).toBe(true);
  await closeSettingsPanels(page);

  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
  });
  await page.evaluate(() => { document.getElementById('player').currentTime = 1; });
  await page.keyboard.press(' ');
  await page.waitForFunction(() => !document.getElementById('player').paused);

  await page.locator('.cue[data-idx="4"]').click();

  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    const seg = MaweBoot.DATA.segments[4];
    return Math.abs(player.currentTime - seg.start / 1000) < 0.25 && player.paused;
  }, undefined, { timeout: 5000 });

  // 波形字幕块也是鼠标跳转入口；开启后同样应在定位后暂停。
  await page.evaluate(() => {
    document.getElementById('player').currentTime = 1;
    document.getElementById('waveform-scroll').scrollTop = 0;
  });
  await page.keyboard.press(' ');
  await page.waitForFunction(() => !document.getElementById('player').paused);
  const waveformCue = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await expect(waveformCue).toBeVisible();
  await waveformCue.click();
  await expect.poll(() => page.evaluate(() => document.getElementById('player').paused)).toBe(true);
});

test('list cue selects on pointerdown and double-click still enters edit', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="4"]');
  await cue.scrollIntoViewIfNeeded();
  const box = await cue.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(cue).toHaveClass(/selected/, { timeout: 150 });
  await page.mouse.up();

  await cue.dblclick();
  await expect(cue).toHaveClass(/editing/);
});

test('list double-click hides the split preview while editing', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="0"]');
  const text = cue.locator('.text');
  await cue.click();
  const point = await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 2);
    range.setEnd(node, 2);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });

  await page.mouse.move(point.x, point.y);
  await expect(page.locator('.cue-split-preview')).toHaveCount(1);
  await page.mouse.dblclick(point.x, point.y);
  await expect(cue).toHaveClass(/editing/);
  await expect(page.locator('.cue-split-preview')).toHaveCount(0);

  await page.mouse.move(point.x + 2, point.y);
  await expect(page.locator('.cue-split-preview')).toHaveCount(0);
});

test('waveform cue double-click focuses quick edit for its text while blank double-click still toggles playback', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await cue.scrollIntoViewIfNeeded();
  await cue.dblclick();
  await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');
  const quickEdit = page.locator('.waveform-cue-quick-edit-text');
  await expect(quickEdit).toBeFocused();
  await expect(quickEdit).toHaveValue('Alpha');
  await expect(page.locator('.waveform-cue-quick-edit-caption')).toContainText('字幕 #1');
  await expect(page.locator('#cue-panel-text')).not.toBeFocused();
  expect(await page.locator('#player').evaluate((element) => element.paused)).toBe(true);

  await quickEdit.fill('Alpha edited from waveform');
  await quickEdit.press('Control+Enter');
  await expect(quickEdit).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text))
    .toBe('Alpha edited from waveform');
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('Alpha edited from waveform');

  const blankRow = page.locator('.waveform-row:not(:has(.waveform-cue-block))').first();
  const rowBox = await blankRow.boundingBox();
  if (!rowBox) throw new Error('波形行没有布局');
  await page.mouse.dblclick(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
  await expect.poll(() => page.locator('#player').evaluate((element) => element.paused)).toBe(false);
});

test('the unconfigured Enter shortcut commits and exits cue-panel editing', async ({ page }) => {
  await page.goto(server.url);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  const splitKey = page.locator('#split-key');
  const panel = page.locator('#cue-panel-text');
  await splitKey.selectOption('enter');

  await page.locator('.cue[data-idx="0"]').click();
  await panel.fill('Alpha committed by Ctrl Enter');
  await panel.press('Control+Enter');
  await expect(panel).not.toBeFocused();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text))
    .toBe('Alpha committed by Ctrl Enter');

  await splitKey.selectOption('ctrl-enter');
  await panel.focus();
  await panel.fill('Alpha committed by Enter');
  await panel.press('Enter');
  await expect(panel).not.toBeFocused();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text))
    .toBe('Alpha committed by Enter');
});

test('Escape keeps cue-panel text edits by default and cancels when the setting is on', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="0"]');
  const panel = page.locator('#cue-panel-text');

  // 默认行为：Esc 保留本次文本改动并退出编辑（改动即时写入工程）。
  await cue.click();
  const original = await panel.inputValue();
  await panel.focus();
  await panel.fill('This edit is kept');
  expect(await page.evaluate(() => MaweHistory.editorHistory.undoLength())).toBe(0);
  await panel.press('Escape');

  await expect(page.locator('#undo-btn')).toBeEnabled();

  await expect(panel).not.toBeFocused();
  await expect(panel).toHaveValue('This edit is kept');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe('This edit is kept');

  // 开启「操作 → Esc 放弃修改」后：Esc 恢复进入本次编辑前的文本。
  await page.evaluate(() => {
    const saved = { ...JSON.parse(localStorage.getItem('moy.asr.editor.settings.v1') || '{}'), cueEditorCancelOnEscape: true };
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify(saved));
    location.reload();
  });
  await page.waitForFunction(() => document.readyState === 'complete');
  const cueAfterReload = page.locator('.cue[data-idx="0"]');
  const panelAfterReload = page.locator('#cue-panel-text');
  await cueAfterReload.click();
  await panelAfterReload.focus();
  await panelAfterReload.fill('This edit is cancelled');
  await panelAfterReload.press('Escape');

  await expect(panelAfterReload).not.toBeFocused();
  await expect(panelAfterReload).toHaveValue(original);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe(original);
});

test('Escape exits inline cue editing without saving the text', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="0"]');
  const text = cue.locator('.text');
  const original = await text.innerText();

  await text.dblclick();
  await expect(cue).toHaveClass(/editing/);
  await text.fill('This inline edit is cancelled');
  await page.keyboard.press('Escape');

  await expect(cue).not.toHaveClass(/editing/);
  await expect(text).toHaveText(original);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe(original);
  await expect(cue).not.toHaveClass(/dirty/);
  await expect(page.locator('#undo-btn')).toBeDisabled();
});

test('cue panel commits Enter at an edge and merges backward from the start', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('.cue[data-idx="1"]').click();
  const panel = page.locator('#cue-panel-text');
  await panel.fill('Updated second cue');
  await panel.press('End');
  await panel.press('Enter');
  await expect(panel).not.toBeFocused();
  const getCues = () => page.evaluate(() => MaweBoot.DATA.segments.map(s => s.text));
  const beforeMerge = await getCues();
  expect(beforeMerge[1]).toBe('Updated second cue');
  await panel.focus();
  await panel.press('Home');
  await panel.press('Backspace');
  await expect.poll(async () => (await getCues()).slice(0, 2))
    .toEqual([`${beforeMerge[0]} Updated second cue`, beforeMerge[2]]);
});

test('inline cue Enter saves at the start and respects line breaks and IME', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="0"]');
  const text = cue.locator('.text');
  await text.dblclick();
  await expect(cue).toHaveClass(/editing/);
  await text.fill('First line');
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Second line');
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('End');
  await page.keyboard.press('Delete');
  await expect(cue).toHaveClass(/editing/);
  await expect.poll(() => text.innerText()).toBe('First lineSecond line');

  await page.keyboard.press('Home');
  await text.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await expect(cue).toHaveClass(/editing/);
  await page.keyboard.down('Enter');
  await expect(cue).not.toHaveClass(/editing/);
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe('First lineSecond line');
});

test('cue-panel Enter split falls back to a waveform split marker', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);
  await page.locator('.cue[data-idx="0"]').click();
  const panel = page.locator('#cue-panel-text');
  await expect(panel).toHaveValue('Alpha Bravo');
  await panel.focus();
  await panel.evaluate((element) => element.setSelectionRange(5, 5));
  await panel.press('Enter');

  await expect(page.locator('.waveform-split-flash.is-active')).toHaveCount(1);
  await expect(page.locator('.cue')).toHaveCount(7);
  await expect(page.locator('.cue-split-flash')).toHaveCount(0);
});

test('double-click places the inline caret at the pointer text position', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="0"]');
  const text = cue.locator('.text');
  const point = await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 2);
    range.setEnd(node, 3);
    const rect = range.getBoundingClientRect();
    return { x: (rect.left + rect.right) / 2, y: rect.top + rect.height / 2 };
  });
  const expectedOffset = await page.evaluate(({ x, y }) => {
    const range = document.caretRangeFromPoint(x, y);
    return range?.startOffset ?? null;
  }, point);
  expect(expectedOffset).not.toBeNull();

  await page.mouse.dblclick(point.x, point.y);
  await expect(cue).toHaveClass(/editing/);
  // Inline editing reapplies the caret in the next event-loop turn after the
  // browser's native double-click selection. Wait for that observable result.
  await expect.poll(() => page.evaluate(() => {
    const selection = window.getSelection();
    return {
      collapsed: selection?.isCollapsed ?? false,
      offset: selection?.anchorOffset ?? null,
      text: selection?.anchorNode?.textContent ?? null,
    };
  })).toEqual({ collapsed: true, text: 'Alpha', offset: expectedOffset });
});

for (const language of ['zh', 'en']) {
  for (const clear of ['select-all', 'backspace']) {
    test(`inline typing after ${clear} keeps the first character caret in ${language}`, async ({ page }) => {
      await page.goto(`${server.url}?lang=${language}`);
      const text = page.locator('.cue[data-idx="0"] .text');
      const caret = () => text.evaluate((element) => {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(element);
        range.setEnd(selection.anchorNode, selection.anchorOffset);
        return { offset: range.toString().length, collapsed: selection.isCollapsed };
      });
      for (const characters of ['ab', '甲乙']) {
        await text.dblclick();
        await expect(text).toHaveAttribute('contenteditable', 'plaintext-only');
        if (clear === 'select-all') {
          await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
          await page.keyboard.press('Backspace');
        } else {
          await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
          const length = (await text.textContent()).length;
          for (let i = 0; i < length; i += 1) await page.keyboard.press('Backspace');
        }
        await expect(text).toHaveText('');
        if (characters === 'ab') await page.keyboard.type(characters[0]);
        else await page.keyboard.insertText(characters[0]);
        await expect(text).toHaveText(characters[0]);
        expect(await caret()).toEqual({ offset: 1, collapsed: true });
        if (characters === 'ab') await page.keyboard.type(characters[1]);
        else await page.keyboard.insertText(characters[1]);
        await expect(text).toHaveText(characters);
        expect(await caret()).toEqual({ offset: 2, collapsed: true });
        await page.screenshot({ path: test.info().outputPath(`${characters}-caret.png`) });
        await page.keyboard.press('Escape');
      }
    });
  }
}

test('current cue panel keeps the same height before and after selection', async ({ page }) => {
  // 高视口让 --layout-row-middle 的百分比下限超过面板内容高度，
  // 才能覆盖「选中后面板被拖到布局高度、空态又缩回内容高度」的跳变回归。
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.goto(server.url);
  const panel = page.locator('#current-cue-panel');
  const before = await panel.evaluate((element) => element.getBoundingClientRect().height);

  await page.locator('.cue[data-idx="0"]').click();

  const after = await panel.evaluate((element) => element.getBoundingClientRect().height);
  expect(after).toBe(before);
});

test('dragging the panel divider resizes the panel and stays consistent across selection', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.goto(server.url);
  const panel = page.locator('#current-cue-panel');
  const textarea = page.locator('#cue-panel-text');
  const measure = () => panel.evaluate((element) => element.getBoundingClientRect().height);
  const measureText = () => textarea.evaluate((element) => element.getBoundingClientRect().height);

  const panelBefore = await measure();
  const textBefore = await measureText();

  const resizer = page.locator('#layout-resizer-h2');
  const box = await resizer.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 100, { steps: 5 });
  await page.mouse.up();

  const panelAfter = await measure();
  expect(panelAfter).toBeGreaterThan(panelBefore + 50);
  // 文本域保持默认高度（不做自动增高）
  expect(await measureText()).toBe(textBefore);
  // 选中后面板高度与拖拽后的空态保持一致
  await page.locator('.cue[data-idx="0"]').click();
  expect(await measure()).toBe(panelAfter);
});

test('list context menu leads with text-position split', async ({ page }) => {
  await page.goto(server.url);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'general');
  await page.locator('#click-behavior').selectOption('select-only');
  await page.locator('.cue[data-idx="0"]').click({ button: 'right' });

  await expect(page.locator('#ctxmenu .item').first()).toContainText('按文字位置拆分');
});

test('Enter focuses quick edit at the selected cue end after list or waveform clicks', async ({ page }) => {
  await page.goto(server.url);
  const quickEdit = page.locator('.waveform-cue-quick-edit-text');
  const editAtEnd = async (index, text) => {
    await page.keyboard.press('Enter');
    await expect(page.locator(`.cue[data-idx="${index}"]`)).not.toHaveClass(/editing/);
    await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');
    await expect(quickEdit).toBeFocused();
    await expect(quickEdit).toHaveValue(text);
    await expect(page.locator('.waveform-cue-quick-edit-caption')).toContainText(`字幕 #${index + 1}`);
    await expect(page.locator('#cue-panel-text')).not.toBeFocused();
    await expect.poll(() => quickEdit.evaluate(element => ({
      start: element.selectionStart, end: element.selectionEnd,
    }))).toEqual({ start: text.length, end: text.length });
    await quickEdit.pressSequentially(' appended');
    await quickEdit.press('Control+Enter');
    await expect(quickEdit).toHaveCount(0);
    await expect.poll(() => page.evaluate(index => MaweBoot.DATA.segments[index].text, index))
      .toBe(`${text} appended`);
  };

  await page.locator('.cue[data-idx="0"]').click();
  // 最后点击在列表：即使鼠标已移出列表，Enter 仍编辑选中句，而非列表行内编辑。
  await page.locator('#media-controls').hover();
  await editAtEnd(0, 'Alpha');

  // 最后点击在波形背景：重新选择另一句，验证编辑目标不是上次的气泡。
  const rowBox = await page.locator('.waveform-row').nth(1).boundingBox();
  await page.mouse.click(rowBox.x + rowBox.width * 0.95, rowBox.y + rowBox.height / 2);
  // 空白处点击会清除选择；不经过列表重新选择，区域仍停留在波形。
  await page.evaluate(() => {
    MaweSelection.selectOnly(1);
    MaweCoreState.waveformEditor.revealTime(50000, true, { behavior: 'auto' });
  });
  await expect.poll(() => page.evaluate(() => !!MaweCoreState.waveformEditor.firstVisibleCueBlock('main', 1)))
    .toBe(true);
  await editAtEnd(1, 'Bravo');
});

test('Enter falls back to editing the selected cue in the panel when its waveform block is offscreen', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="0"]');
  const panelText = page.locator('#cue-panel-text');
  await cue.click();
  await page.locator('#media-controls').hover();
  // 通过真实滚动让选中句离开虚拟波形视口，保留真实锚点查找、重试和回退路径。
  await page.evaluate(() => MaweCoreState.waveformEditor.revealTime(200000, true, { behavior: 'auto' }));
  await expect.poll(() => page.evaluate(() => MaweCoreState.waveformEditor.firstVisibleCueBlock('main', 0) === null))
    .toBe(true);
  await expect(cue).toHaveClass(/selected/);
  await expect(panelText).toHaveValue('Alpha');

  await page.keyboard.press('Enter');
  await expect(cue).not.toHaveClass(/editing/);
  await expect(panelText).toBeFocused();
  await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await expect.poll(() => panelText.evaluate(element => ({
    start: element.selectionStart, end: element.selectionEnd,
  }))).toEqual({ start: 5, end: 5 });
  await panelText.pressSequentially(' edited through fallback');
  await panelText.press('Control+Enter');
  await expect(panelText).not.toBeFocused();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text))
    .toBe('Alpha edited through fallback');
  await expect(cue.locator('.text')).toHaveText('Alpha edited through fallback');
});

test('B splits at the pointer inside the cue list and at the playhead outside it', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);
  const cue = page.locator('.cue[data-idx="0"]');
  await cue.click();
  // 列表外：播放头位于空隙（20s）时不拆分
  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 20;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await page.locator('#media-controls').hover();
  await page.keyboard.press('b');
  await expect(page.locator('.cue')).toHaveCount(6);

  // 列表外：播放头位于字幕内（5s）时按播放头拆分
  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 5;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await page.keyboard.press('b');
  await expect(page.locator('.cue')).toHaveCount(7);

  await page.keyboard.press('Control+z');
  await expect(page.locator('.cue')).toHaveCount(6);

  // 列表内悬停：按鼠标所指文字位置拆分
  const text = cue.locator('.text');
  // Undo redraws lazy rows. Re-read the live caret geometry until hovering
  // produces the preview instead of retaining coordinates from that redraw.
  let splitPoint;
  await expect.poll(async () => {
    await text.scrollIntoViewIfNeeded();
    splitPoint = await text.evaluate((element) => {
      const range = document.createRange();
      range.setStart(element.firstChild, 6);
      range.setEnd(element.firstChild, 6);
      const rect = range.getBoundingClientRect();
      return { x: rect.x, y: rect.y + rect.height / 2 };
    });
    await page.mouse.move(splitPoint.x, splitPoint.y);
    return page.locator('.cue-split-preview').count();
  }).toBe(1);
  const previewBox = await page.locator('.cue-split-preview').boundingBox();
  expect(previewBox).not.toBeNull();
  expect(Math.abs(previewBox.x + previewBox.width / 2 - splitPoint.x)).toBeLessThan(1.5);
  await page.keyboard.press('b');

  await expect(page.locator('.cue')).toHaveCount(7);
  await expect(page.locator('.cue .text').nth(0)).toHaveText('Alpha');
  await expect(page.locator('.cue .text').nth(1)).toHaveText('Bravo');
  await expect(page.locator('.cue-split-flash.is-active')).toHaveCount(1);
  await expect(page.locator('.cue-split-flash.is-active')).toHaveCount(0);
});

test('B split keeps the source cue visually anchored while lazy rows relayout', async ({ page }) => {
  await page.goto(server.url);
  // 关闭「点击自动滚动」，只观察拆分重绘和 content-visibility 行高回填。
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('moy.asr.editor.settings.v1') || '{}');
    saved.cueListAutoScrollOnClick = false;
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify(saved));
  });
  await page.reload();
  await page.evaluate(() => {
    const samples = [
      '短字幕',
      '这是一条会在字幕列表里自动换行的真实长度字幕',
      '较长字幕用于模拟采访视频中的自然断句和不同的列表行高',
      '中等长度字幕内容',
    ];
    MaweBoot.DATA.segments = Array.from({ length: 90 }, (_, index) => {
      const start = index * 2000;
      return {
        start,
        end: start + 1800,
        text: `${samples[index % samples.length]} ${index}`,
        items: [],
      };
    });
    MaweCuePanel.renderAll();
    MaweCueListAnchor.scrollCueToCenter(document.querySelector('.cue[data-idx="56"]'));
  });

  // 只等目标附近的可见行稳定，不能滚遍整张列表预热，否则会掩盖重绘后的
  // 懒布局回填问题。
  await expect.poll(async () => {
    const first = await page.locator('.cue[data-idx="56"]').evaluate(
      (element) => element.getBoundingClientRect().top,
    );
    await page.waitForTimeout(100);
    const second = await page.locator('.cue[data-idx="56"]').evaluate(
      (element) => element.getBoundingClientRect().top,
    );
    return Math.abs(first - second);
  }, { timeout: 4000 }).toBeLessThan(0.5);

  const target = page.locator('.cue[data-idx="56"]');
  const text = target.locator('.text');
  // 点击位置直接落在文字中间，确保左右两段都有效。
  const splitPoint = await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    const offset = Math.floor(node.textContent.length / 2);
    range.setStart(node, offset);
    range.setEnd(node, offset);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await target.dispatchEvent('pointerdown', {
    bubbles: true, button: 0, buttons: 1, pointerId: 1,
    clientX: splitPoint.x, clientY: splitPoint.y,
  });
  await target.dispatchEvent('click', { bubbles: true, detail: 1, clientX: splitPoint.x, clientY: splitPoint.y });
  await expect(target).toHaveClass(/selected/);
  await page.mouse.move(splitPoint.x, splitPoint.y);
  await expect(page.locator('.cue-split-preview')).toHaveCount(1);
  const beforeTop = await target.evaluate((element) => element.getBoundingClientRect().top);
  await page.keyboard.press('b');

  await expect.poll(() => page.locator('.cue').count()).toBe(91);
  const left = page.locator('.cue[data-idx="56"]');
  const right = page.locator('.cue[data-idx="57"]');
  await expect(right).toHaveClass(/selected/);
  await expect.poll(async () => {
    const currentTop = await left.evaluate((element) => element.getBoundingClientRect().top);
    return Math.abs(currentTop - beforeTop);
  }).toBeLessThan(1.5);
  await expect(left).toHaveCSS('content-visibility', 'auto');

  // 连续拆分新生成的右半段，也不能让累计行高误差把当前工作位置越推越远。
  const secondText = right.locator('.text');
  const secondSplitPoint = await secondText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    const offset = Math.max(1, Math.floor(node.textContent.length / 2));
    range.setStart(node, offset);
    range.setEnd(node, offset);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await right.dispatchEvent('pointerdown', {
    bubbles: true, button: 0, buttons: 1, pointerId: 1,
    clientX: secondSplitPoint.x, clientY: secondSplitPoint.y,
  });
  await right.dispatchEvent('click', {
    bubbles: true, detail: 1,
    clientX: secondSplitPoint.x, clientY: secondSplitPoint.y,
  });
  await expect(right).toHaveClass(/selected/);
  // The click may rebuild lazy rows; use the rendered text's current position
  // for the hover split instead of the coordinates captured before the click.
  const liveSecondSplitPoint = await secondText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    const offset = Math.max(1, Math.floor(node.textContent.length / 2));
    range.setStart(node, offset);
    range.setEnd(node, offset);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(liveSecondSplitPoint.x, liveSecondSplitPoint.y);
  await expect(page.locator('.cue-split-preview')).toHaveCount(1);
  const secondBeforeTop = await right.evaluate((element) => element.getBoundingClientRect().top);
  await page.keyboard.press('b');

  await expect.poll(() => page.locator('.cue').count()).toBe(92);
  const secondLeft = page.locator('.cue[data-idx="57"]');
  await expect(page.locator('.cue[data-idx="58"]')).toHaveClass(/selected/);
  await expect.poll(async () => {
    const currentTop = await secondLeft.evaluate((element) => element.getBoundingClientRect().top);
    return Math.abs(currentTop - secondBeforeTop);
  }).toBeLessThan(1.5);
});

test('C merge keeps the source cue visually anchored while lazy rows relayout', async ({ page }) => {
  await page.goto(server.url);
  // 关闭点击后的自动滚动，只观察 C 合并本身的列表重绘和懒布局回填。
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('moy.asr.editor.settings.v1') || '{}');
    saved.cueListAutoScrollOnClick = false;
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify(saved));
  });
  await page.reload();
  await page.evaluate(() => {
    const samples = [
      '短字幕',
      '这是一条会在字幕列表里自动换行的真实长度字幕',
      '较长字幕用于模拟采访视频中的自然断句和不同的列表行高',
      '中等长度字幕内容',
    ];
    MaweBoot.DATA.segments = Array.from({ length: 90 }, (_, index) => {
      const start = index * 2000;
      return {
        start,
        end: start + 1800,
        text: `${samples[index % samples.length]} ${index}`,
        items: [],
      };
    });
    MaweCuePanel.renderAll();
    MaweCueListAnchor.scrollCueToCenter(document.querySelector('.cue[data-idx="56"]'));
  });

  const first = page.locator('.cue[data-idx="56"]');
  const second = page.locator('.cue[data-idx="57"]');
  await expect.poll(async () => {
    const firstTop = await first.evaluate((element) => element.getBoundingClientRect().top);
    await page.waitForTimeout(100);
    const secondTop = await first.evaluate((element) => element.getBoundingClientRect().top);
    return Math.abs(firstTop - secondTop);
  }, { timeout: 4000 }).toBeLessThan(0.5);

  await first.locator('.text').click();
  await second.locator('.text').click({ modifiers: ['Shift'] });
  await expect(page.locator('.cue.selected')).toHaveCount(2);
  await expect.poll(() => page.locator('.cue.selected').evaluateAll(
    (elements) => elements.map((element) => Number(element.dataset.idx)),
  )).toEqual([56, 57]);
  const beforeTop = await first.evaluate((element) => element.getBoundingClientRect().top);
  await page.keyboard.press('c');

  await expect.poll(() => page.locator('.cue').count()).toBe(89);
  const merged = page.locator('.cue[data-idx="56"]');
  await expect(merged).toHaveClass(/selected/);
  await expect.poll(async () => {
    const currentTop = await merged.evaluate((element) => element.getBoundingClientRect().top);
    return Math.abs(currentTop - beforeTop);
  }).toBeLessThan(1.5);
  await expect(merged).toHaveCSS('content-visibility', 'auto');
});

test('C merge keeps the extension cue visually anchored while lazy rows relayout', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('moy.asr.editor.settings.v1') || '{}');
    saved.cueListAutoScrollOnClick = false;
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify(saved));
  });
  await page.reload();
  await page.evaluate(() => {
    const samples = [
      'Short subtitle',
      'This is a naturally wrapped extension subtitle with realistic line height',
      'A longer translated subtitle simulates interviews with uneven rows in the cue list',
      'Medium length extension subtitle',
    ];
    MaweBoot.DATA.multi_subtitle = {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'extension',
      tracks: [{
        id: 'extension-1',
        role: 'extension',
        name: 'English',
        language: 'en',
        split_mode: 'word',
        source_name: 'translation.srt',
        segments: Array.from({ length: 90 }, (_, index) => {
          const start = index * 2000;
          return {
            id: `extension-${index}`,
            start,
            end: start + 1800,
            text: `${samples[index % samples.length]} ${index}`,
          };
        }),
      }],
      bindings: [],
    };
    MaweMultiSubtitleCore.normalizedMultiSubtitleReference = null;
    MaweCuePanel.renderAll();
    MaweCueListAnchor.scrollCueToCenter(document.querySelector('.cue[data-ext-idx="56"]'));
  });

  const first = page.locator('.cue[data-ext-idx="56"]');
  const second = page.locator('.cue[data-ext-idx="57"]');
  await expect.poll(async () => {
    const firstTop = await first.evaluate((element) => element.getBoundingClientRect().top);
    await page.waitForTimeout(100);
    const secondTop = await first.evaluate((element) => element.getBoundingClientRect().top);
    return Math.abs(firstTop - secondTop);
  }, { timeout: 4000 }).toBeLessThan(0.5);

  await first.locator('.text').click();
  await second.locator('.text').click({ modifiers: ['Shift'] });
  await expect(page.locator('.cue.selected')).toHaveCount(2);
  const beforeTop = await first.evaluate((element) => element.getBoundingClientRect().top);
  await page.keyboard.press('c');

  await expect.poll(() => page.locator('.cue[data-ext-idx]').count()).toBe(89);
  const merged = page.locator('.cue[data-ext-idx="56"]');
  await expect(merged).toHaveClass(/selected/);
  await expect.poll(async () => {
    const currentTop = await merged.evaluate((element) => element.getBoundingClientRect().top);
    return Math.abs(currentTop - beforeTop);
  }).toBeLessThan(1.5);
  await expect(merged).toHaveCSS('content-visibility', 'auto');
});

test('B flashes a yellow marker after splitting at the waveform pointer without a selection', async ({ page }) => {
  await page.goto(server.url);
  // 默认主字幕按单词模式拆分；'Alpha' 单词内无词边界，先改造成两词再测拆分闪光。
  await makeFirstCueWordSplittable(page);
  await page.evaluate(() => MaweSelection.clearSelection());
  await expect(page.locator('.cue.selected')).toHaveCount(0);

  const waveformCue = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await waveformCue.scrollIntoViewIfNeeded();
  const box = await waveformCue.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press('b');

  await expect(page.locator('.waveform-split-flash.is-active')).toHaveCount(1);
  await expect(page.locator('.waveform-split-flash.is-active')).toHaveCount(0);
});

test('waveform hover mirrors the pointer position in the row', async ({ page }) => {
  await page.goto(server.url);
  const row = page.locator('.waveform-row').first();
  await row.scrollIntoViewIfNeeded();

  const rowBox = await row.boundingBox();
  expect(rowBox).not.toBeNull();

  const pointerX = rowBox.x + rowBox.width * 0.65;
  await page.mouse.move(pointerX, rowBox.y + rowBox.height / 2);

  const indicator = row.locator('.waveform-pointer-line');
  await expect(indicator).toBeVisible();
  const indicatorBox = await indicator.boundingBox();
  expect(indicatorBox).not.toBeNull();
  expect(Math.abs(indicatorBox.x + indicatorBox.width / 2 - pointerX)).toBeLessThan(1.5);

  await page.locator('#media-controls').hover();
  await expect(indicator).toBeHidden();
});

test('space owns playback in media controls but remains text input in the cue editor', async ({ page }) => {
  await page.goto(server.url);
  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
  });

  await page.locator('#media-play-toggle').focus();
  await page.keyboard.press(' ');
  await page.waitForFunction(() => !document.getElementById('player').paused);

  await page.evaluate(() => document.getElementById('player').pause());
  await page.locator('#media-seek').focus();
  await page.keyboard.press(' ');
  await page.waitForFunction(() => !document.getElementById('player').paused);

  await page.evaluate(() => document.getElementById('player').pause());
  const cuePanelText = page.locator('#cue-panel-text');
  await page.locator('.cue[data-idx="0"]').click();
  await expect(cuePanelText).toBeEnabled();
  await cuePanelText.fill('hello');
  await cuePanelText.press(' ');
  await expect(cuePanelText).toHaveValue('hello ');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').paused)).toBe(true);
});

test('mouse-clicked utility buttons release focus for the space playback shortcut', async ({ page }) => {
  for (const id of ['help-toggle', 'editor-settings-toggle']) {
    await page.goto(server.url);
    await page.waitForFunction(() => {
      const player = document.getElementById('player');
      return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
    });
    await page.locator(`#${id}`).click();
    await expect.poll(() => page.evaluate(() => document.activeElement?.id || '')).not.toBe(id);
    await page.keyboard.press(' ');
    await page.waitForFunction(() => !document.getElementById('player').paused);
    await page.evaluate(() => document.getElementById('player').pause());
  }
});

test('left and right arrows seek like the media step buttons', async ({ page }) => {
  await page.goto(server.url);
  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
  });
  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.pause();
    player.currentTime = 10;
  });

  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeCloseTo(9, 1);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeCloseTo(10, 1);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').paused)).toBe(true);
});

test('list click with select-only selects without seeking', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    const sel = document.getElementById('click-behavior');
    sel.value = 'select-only';
    sel.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
  });
  await page.evaluate(() => { document.getElementById('player').currentTime = 1; });

  await page.locator('.cue[data-idx="4"]').click();

  await expect(page.locator('.cue[data-idx="4"]')).toHaveClass(/selected/);
  await page.waitForTimeout(300);
  const state = await page.evaluate(() => {
    const player = document.getElementById('player');
    return { currentTime: player.currentTime, paused: player.paused };
  });
  expect(state.currentTime).toBeLessThan(2);
  expect(state.paused).toBe(true);
});

test('list click with select-and-seek seeks to cue start but stays paused', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    const sel = document.getElementById('click-behavior');
    sel.value = 'select-and-seek';
    sel.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
  });
  // 暂停状态下点击：应跳转到句首且保持暂停（不主动开始播放）
  await page.evaluate(() => { document.getElementById('player').currentTime = 1; });

  await page.locator('.cue[data-idx="4"]').click();

  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    const seg = MaweBoot.DATA.segments[4];
    return Math.abs(player.currentTime - seg.start / 1000) < 0.25;
  }, undefined, { timeout: 5000 });
  const paused = await page.evaluate(() => document.getElementById('player').paused);
  expect(paused).toBe(true);
});

test('list click with select-and-play seeks to cue start and starts playback', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    const sel = document.getElementById('click-behavior');
    sel.value = 'select-and-play';
    sel.dispatchEvent(new Event('change'));
  });
  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    return player.readyState >= 1 && Number.isFinite(player.duration) && player.duration > 0;
  });
  await page.evaluate(() => { document.getElementById('player').currentTime = 1; });

  await page.locator('.cue[data-idx="4"]').click();

  await page.waitForFunction(() => {
    const player = document.getElementById('player');
    const seg = MaweBoot.DATA.segments[4];
    return Math.abs(player.currentTime - seg.start / 1000) < 0.5 && !player.paused;
  }, undefined, { timeout: 5000 });
});
