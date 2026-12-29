// 波形字幕块双击快速编辑气泡回归：
// 1. 双击主轨字幕块在被点击块上方弹出气泡，Enter 提交后波形标签与字幕
//    列表同步更新，Ctrl+Z 走命令事务撤销恢复原文；
// 2. Esc 关闭气泡并保留修改（与当前字幕面板默认一致）；
// 3. 跨行字幕按鼠标双击的位置在对应行的片段上方弹出。
import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { projectModel } from '../helpers/runtime-project.mjs';
import {
  cleanupTempDir,
  DURATION_MS,
  disableOnboarding,
  findFreePort,
  generateWaveformPayload,
  generateWav,
  makeTempDir,
  openSettingsPage,
  startServer,
} from './helpers.mjs';

let tempDir;
let server;
let projectPath;

test.beforeAll(async () => {
  tempDir = makeTempDir('cuequickedit');
  const mediaPath = join(tempDir, 'synthetic.wav');
  projectPath = join(tempDir, 'project.json');
  generateWav(mediaPath, DURATION_MS / 1000);
  // 25s–40s 的第二句横跨默认多行模式（10s/行）的 30s 行边界，
  // 双击不同行的片段时气泡必须跟随点击位置；第一句带字词时间码
  //（items），供字词码模式的字词气泡用例使用。
  const legacyFixture = {
    media: 'synthetic.wav',
    segments: [
      { start: 1000, end: 5000, text: '第一句原文', items: [
        { start: 1000, end: 2500, text: '第一' },
        { start: 2500, end: 5000, text: '句原文' },
      ] },
      { start: 25000, end: 40000, text: '跨行长句需要分片显示' },
    ],
    waveform: generateWaveformPayload(DURATION_MS),
  };
  // This spec exercises normal Ctrl+S, not the separate v1-to-v2 Save As flow.
  // Persist a canonical project up front so the original-file safety gate remains intact.
  writeFileSync(projectPath, JSON.stringify(projectModel.importProject(legacyFixture).project, null, 2), 'utf8');
  server = await startServer(projectPath, mediaPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

test.beforeEach(async ({ page }) => {
  await disableOnboarding(page);
  // 用例各自从磁盘夹具冷加载，已完成编辑不得写回磁盘影响下一条用例。
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const settings = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...settings, autoSaveProject: false }));
  });
});

async function openEditor(page) {
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelectorAll('.waveform-cue-block[data-track="main"]').length > 0);
}

async function moveToWaveformTime(page, row, time, lane = 'main') {
  const { x, y } = await row.evaluate((element, { time, lane }) => {
    const bounds = element.getBoundingClientRect();
    const start = Number(element.dataset.startMs);
    const end = Number(element.dataset.endMs);
    const block = element.querySelector(`.waveform-cue-block[data-track="${lane}"]`);
    const laneBounds = block?.getBoundingClientRect();
    return {
      x: bounds.left + element.clientLeft + element.clientWidth * (time - start) / (end - start),
      y: laneBounds ? laneBounds.top + laneBounds.height / 2 : bounds.bottom - 14,
    };
  }, { time, lane });
  await page.mouse.move(x, y);
}

async function dragWaveformRange(page, row, from, to, lane) {
  await moveToWaveformTime(page, row, from, lane);
  await page.mouse.down();
  await moveToWaveformTime(page, row, to, lane);
  await page.mouse.up();
}

test('text timing consumes one line per successful drag and tracks the last three through undo and redo', async ({ page }, testInfo) => {
  await openEditor(page);
  await page.locator('#text-timing-manage').click();
  const header = page.locator('#text-timing-header');
  const headerBox = await header.boundingBox();
  await page.mouse.move(headerBox.x + 24, headerBox.y + headerBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(headerBox.x + 24, headerBox.y + headerBox.height / 2 + 30);
  await page.mouse.up();
  expect((await header.boundingBox()).y - headerBox.y).toBeCloseTo(30);
  const input = page.locator('#text-timing-input');
  const history = page.locator('#text-timing-history li');
  const toggle = page.locator('#text-timing-toggle');
  await input.fill('第一句来自预先粘贴的长文稿\n\n第二句\n第三句\n第四句');
  await toggle.click();
  const panel = page.locator('#text-timing-panel');
  await expect(panel).toHaveAttribute('data-state', 'armed');
  await expect(header).toHaveCSS('box-shadow', 'none');
  const stage = panel.locator('.text-timing-stage');
  expect(await stage.evaluate(el => getComputedStyle(el, '::before').content)).toBe('none');
  await expect(stage).toHaveCSS('border-left-width', '1px');
  await expect(panel.locator('.text-timing-progress-track')).toBeVisible();
  await panel.screenshot({ path: '.artifacts/qa33-text-timing.png' });
  const row = page.locator('.waveform-row[data-start-ms="0"]').first();
  const move = time => moveToWaveformTime(page, row, time);
  const drag = (from, to) => dragWaveformRange(page, row, from, to);
  await move(5400);
  await expect(page.locator('#text-timing-pointer')).toHaveText('第一句来自预先粘贴的长文…');
  await drag(5400, 5400);
  await expect(history).toHaveCount(0);
  await expect(input).toHaveValue(/^第一句/);
  await drag(5400, 6100);
  await expect(input).toHaveValue('第二句\n第三句\n第四句');
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await expect(page.locator('#text-timing-pointer')).toHaveText('第二句');
  await move(6400);
  await page.mouse.down();
  await move(7000);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('#text-timing-panel')).toBeHidden();
  await page.locator('#text-timing-manage').click();
  await expect(input).toHaveValue('第二句\n第三句\n第四句');
  await expect(history).toHaveText(['第一句来自预先粘贴的长文稿']);
  await toggle.click();
  await drag(6400, 7000);
  await drag(7400, 8000);
  const nextRow = page.locator('.waveform-row[data-start-ms="10000"]');
  await move(8400);
  await page.mouse.down();
  await moveToWaveformTime(page, nextRow, 19000);
  await expect(row.locator('.waveform-create-preview')).toHaveClass(/continues-to-next-row/);
  await expect(nextRow.locator('.waveform-create-preview')).toHaveClass(/continues-from-previous-row/);
  await page.screenshot({ path: testInfo.outputPath('text-timing-cross-row.png') });
  await page.mouse.up();
  await expect(input).toHaveValue('');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(history).toHaveText(['第四句', '第三句', '第二句']);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(1, 5).map(segment => segment.text)))
    .toEqual(['第一句来自预先粘贴的长文稿', '第二句', '第三句', '第四句']);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[4].end)).toBeCloseTo(19000, -2);
  await expect(nextRow.getByText('第四句')).toBeVisible();
  // 显式聚焦空队列时，浏览器的无效文本撤销不能切断这一轮的字幕历史。
  await input.evaluate(element => element.addEventListener('input', event => {
    if (event.inputType === 'historyUndo') element.dataset.sawNativeUndo = 'true';
  }));
  await input.press('ControlOrMeta+z');
  await expect(input).toHaveAttribute('data-saw-native-undo', 'true');
  await expect(input).toHaveValue('');
  const manage = page.locator('#text-timing-manage');
  await manage.click();
  await manage.click();
  await expect(page.locator('#waveform-pane')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(input).toHaveValue('第四句');
  await expect(history).toHaveText(['第三句', '第二句', '第一句来自预先粘贴的长文稿']);
  await expect(row.getByText('第四句')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(input).toHaveValue('');
  await expect(history).toHaveText(['第四句', '第三句', '第二句']);
  await expect(row.getByText('第四句')).toHaveCount(1);
  await drag(8100, 8350);
  await expect(row.locator('.waveform-cue-block[data-track="main"]')).toHaveCount(5);
  const gaps = await page.locator('.text-timing-body').evaluate(body => [...body.children].slice(1).map((element) =>
    element.getBoundingClientRect().top - element.previousElementSibling.getBoundingClientRect().bottom));
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  testInfo.annotations.push({ type: 'text-timing-gaps', description: `${gaps.join(', ')} CSS px` });
  await page.screenshot({ path: testInfo.outputPath('text-timing.png') });
});

test('text timing stops at exact millisecond boundaries on both sides of a cue', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(1, 0,
      { id: 'off-grid', start: 7507, end: 8303, text: '保护边界' });
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  await page.locator('#command-palette-open').click();
  const palette = page.locator('#command-palette');
  await palette.getByRole('combobox').fill('文本打轴');
  await palette.getByRole('option', { name: /文本打轴/ }).first().click();
  const input = page.locator('#text-timing-input');
  await input.fill('之前\n之后');
  await page.locator('#text-timing-toggle').click();
  const row = page.locator('.waveform-row[data-start-ms="0"]').first();
  await dragWaveformRange(page, row, 5650, 8800);
  await expect(input).toHaveValue('之后');
  await dragWaveformRange(page, row, 9490, 6500);
  await expect(input).toHaveValue('');
  const cues = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(1, 4));
  expect(cues.map(cue => cue.text)).toEqual(['之前', '保护边界', '之后']);
  expect(cues[0].end).toBe(7507);
  expect(cues[2].start).toBe(8303);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(input).toHaveValue('之后');
});

test('text timing at a shared seam protects the existing cues and can create an overlay', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(1, 0, { id: 'shared-seam', start: 5000, end: 6500, text: '相接字幕' });
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  const times = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map(({ start, end }) => [start, end]));
  const originals = [[1000, 5000], [5000, 6500]];
  const seam = page.locator('.waveform-row[data-start-ms="0"] .waveform-cue-boundary').first();
  const dragSeam = async () => {
    const box = await seam.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 45, y, { steps: 5 });
    await page.mouse.up();
  };
  const input = page.locator('#text-timing-input');
  await page.locator('#text-timing-manage').click();
  await input.fill('叠加打轴');
  await page.locator('#text-timing-toggle').click();
  await dragSeam();
  expect(await times()).toEqual(originals);
  await expect(input).toHaveValue('叠加打轴');
  await expect(page.locator('.waveform-create-preview')).toHaveCount(0);

  await page.evaluate(() => {
    MaweBoot.DATA.tracks.push({ id: 'overlay', role: 'overlay', name: 'Overlay', enabled: true, segments: [] });
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  await dragSeam();
  expect(await times()).toEqual(originals);
  await expect(page.locator('.waveform-cue-block[data-track="overlay"]')).toHaveText('叠加打轴');
  await expect(input).toHaveValue('');
});

for (const area of ['cue', 'word', 'boundary']) {
  test('text timing protects timed words during ' + area + ' gestures', async ({ page }) => {
    await openEditor(page);
    await page.evaluate(() => {
      MaweSettings.EDITOR_SETTINGS.adjacentBoundaryMode = 'dual';
      MaweWordTiming.setEnabled(true);
      MaweCoreState.waveformEditor.scroll.scrollTop = 0;
    });
    const input = page.locator('#text-timing-input');
    const toggle = page.locator('#text-timing-toggle');
    await page.locator('#text-timing-manage').click();
    await input.fill('不可覆盖已有时间码');
    await toggle.click();
    const selector = {
      cue: '.waveform-cue-block[data-track="main"][data-idx="0"]',
      word: '.waveform-word-block[data-segment-idx="0"][data-item-idx="0"]',
      boundary: '.waveform-word-boundary[data-segment-idx="0"]',
    }[area];
    const target = page.locator(selector).first();
    const popup = page.locator('.waveform-cue-quick-edit');
    const getPoint = async () => {
      await expect(target).toBeVisible();
      const box = await target.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      expect(await page.evaluate(({ x, y, selector }) =>
        !!document.elementFromPoint(x, y)?.closest(selector), { x, y, selector })).toBe(true);
      return { x, y };
    };
    const readCue = () => page.evaluate(() => {
      const { start, end, items } = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
      return { start, end, items };
    });
    const before = await readCue();
    const { x, y } = await getPoint();
    if (area !== 'boundary') {
      await page.mouse.dblclick(x, y);
      await expect(popup).toHaveCount(0);
    }
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 36, y, { steps: 6 });
    await page.mouse.up();
    expect(await readCue()).toEqual(before);
    await expect(input).toHaveValue('不可覆盖已有时间码');
    await expect(popup).toHaveCount(0);

    await toggle.click();
    if (area !== 'boundary') {
      const spot = await getPoint();
      await page.mouse.dblclick(spot.x, spot.y);
      await expect(popup.locator('textarea')).toHaveValue(area === 'cue' ? '第一句原文' : '第一');
    } else {
      const spot = await getPoint();
      await page.mouse.move(spot.x, spot.y);
      await page.mouse.down();
      await page.mouse.move(spot.x + 36, spot.y, { steps: 6 });
      await page.mouse.up();
      expect((await readCue()).items[0].end).not.toEqual(before.items[0].end);
    }
  });
}

test('text timing reaches the full-width row when starting from a short final row', async ({ page }) => {
  await openEditor(page);
  await page.locator('#open-project-file').setInputFiles({
    name: 'short-tail.mosp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({
      segments: [{ start: 1000, end: 5000, text: '测试工程' }],
      waveform: generateWaveformPayload(23000),
    })),
  });
  const tail = page.locator('.waveform-row[data-start-ms="20000"][data-end-ms="23000"]');
  const previous = page.locator('.waveform-row[data-start-ms="10000"]');
  await expect(tail).toBeVisible();
  await page.locator('#text-timing-manage').click();
  await page.locator('#text-timing-input').fill('从短行往回拖');
  await page.locator('#text-timing-toggle').click();
  await moveToWaveformTime(page, tail, 21500);
  await page.mouse.down();
  await moveToWaveformTime(page, previous, 19000);
  await page.mouse.up();
  const range = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.find(cue => cue.text === '从短行往回拖'));
  expect(range.start).toBeCloseTo(19000, -2);
  expect(range.end).toBeCloseTo(21500, -2);
});

test('text timing labels the undo shortcut as Cmd on Mac in both languages', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
  await openEditor(page);
  await page.locator('#text-timing-manage').click();
  await page.locator('#text-timing-input').fill('只打一条');
  await page.locator('#text-timing-toggle').click();
  await dragWaveformRange(page, page.locator('.waveform-row[data-start-ms="0"]'), 5500, 6200);
  const hint = page.locator('#text-timing-toggle-hint');
  const footer = page.locator('.text-timing-footer');
  await expect(hint).toHaveText('可按 Cmd+Z 撤销最后一句或粘贴新文稿');
  await expect(footer).toContainText('Cmd+Z 撤销');
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
  await expect(hint).toContainText('Cmd+Z');
  await expect(footer).toContainText('Cmd+Z undo');
  const bindUndo = value => page.evaluate(v => {
    MaweShortcuts.setBinding('undo', v);
    document.dispatchEvent(new Event('mawe:shortcutchange'));
  }, value);
  await bindUndo('Mod+u');
  await expect(hint).toContainText('Cmd+U');
  await expect(footer).toContainText('Cmd+U undo');
  await bindUndo('');
  await expect(hint).toContainText('Undo button');
  await expect(footer).toContainText('Undo button');
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
  await expect(hint).toContainText('撤销按钮');
  await expect(footer).toContainText('撤销按钮');
  await bindUndo(null);
  await expect(hint).toContainText('Cmd+Z');
  await expect(footer).toContainText('Cmd+Z 撤销');
});

test('text timing keeps version and number separators with the default punctuation', async ({ page }) => {
  await openEditor(page);
  await page.locator('#text-timing-manage').click();
  const input = page.locator('#text-timing-input');
  const original = '版本 1.14.0，比例 1,000.50；然后,继续.最后？';
  await input.fill(original);
  await expect(input).toHaveValue(original);
  await page.locator('#text-timing-split').click();
  await expect(input).toHaveValue('版本 1.14.0\n比例 1,000.50\n然后\n继续\n最后？');
});

test('text timing splits the draft at configured punctuation and stops backward cross-row drags at an occupied cue', async ({ page }) => {
  // Main has defaults now; explicitly opt out to exercise the no-symbol warning.
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const settings = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...settings, splitTrimSymbols: [] }));
  });
  await openEditor(page);
  const input = page.locator('#text-timing-input');
  const split = page.locator('#text-timing-split');
  const original = '保留问号？这里换行，接着..结束\n已有换行';
  const lines = '保留问号？这里换行\n接着\n结束\n已有换行';
  await page.locator('#text-timing-manage').click();
  await input.fill(original);
  await split.click();
  await expect(input).toHaveValue(original);
  await expect(page.locator('#hint-stack')).toContainText('配置要移除的标点符号');

  await openSettingsPage(page, 'split-merge');
  await page.locator('#split-trim-symbol-grid').getByText('，', { exact: true }).click();
  const extras = page.locator('#split-trim-extra-symbols');
  await extras.fill('.');
  await extras.press('Tab');
  await page.locator('#editor-settings-close').click();
  await split.click();
  await expect(input).toHaveValue(lines);
  await page.locator('#text-timing-toggle').click();
  await expect(split).toBeDisabled();

  const row = page.locator('.waveform-row[data-start-ms="0"]');
  const nextRow = page.locator('.waveform-row[data-start-ms="10000"]');
  await moveToWaveformTime(page, nextRow, 12500);
  await page.mouse.down();
  await moveToWaveformTime(page, row, 4500);
  await expect(row.locator('.waveform-create-preview')).toBeVisible();
  await page.mouse.up();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start)).toBe(5000);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].end)).toBeCloseTo(12500, -2);
  await expect(input).toHaveValue('接着\n结束\n已有换行');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(input).toHaveValue(lines);
});

test('text timing cancels in-flight gestures and keeps a replacement draft through history', async ({ page }) => {
  await openEditor(page);
  const manage = page.locator('#text-timing-manage');
  const panel = page.locator('#text-timing-panel');
  const input = page.locator('#text-timing-input');
  const toggle = page.locator('#text-timing-toggle');
  const history = page.locator('#text-timing-history li');
  const row = page.locator('.waveform-row[data-start-ms="0"]').first();
  const move = time => moveToWaveformTime(page, row, time);
  await manage.click();
  await input.fill('已打轴\n余稿');
  await toggle.click();

  // 主轨占用处起拖不能创建；从空白拖入已有字幕则停在其边界。
  await dragWaveformRange(page, row, 4700, 5900);
  await expect(input).toHaveValue('已打轴\n余稿');
  await dragWaveformRange(page, row, 6000, 4500);
  await expect(row.getByText('已打轴')).toBeVisible();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start)).toBe(5000);
  await expect(input).toHaveValue('余稿');

  // 尚未跨过拖动阈值的占用起点，也要先取消手势、保留上一次历史。
  await move(4700);
  await page.mouse.down();
  await page.keyboard.press('ControlOrMeta+z');
  await move(6800);
  await page.mouse.up();
  await expect(history).toHaveText(['已打轴']);

  for (const cancel of [
    () => page.keyboard.press('ControlOrMeta+z'),
    () => page.evaluate(() => window.dispatchEvent(new Event('blur'))),
    () => page.evaluate(() => {
      const row = document.querySelector('.waveform-row[data-start-ms="0"]');
      row.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 }));
    }),
  ]) {
    await move(6500);
    await page.mouse.down();
    await move(7200);
    await expect(row.locator('.waveform-create-preview')).toBeVisible();
    await cancel();
    await page.mouse.up();
    await expect(row.locator('.waveform-create-preview')).toHaveCount(0);
    await expect(input).toHaveValue('余稿');
    await expect(history).toHaveText(['已打轴']);
  }

  await toggle.click();
  await input.fill('替换后的文稿\n下一行');
  await page.locator('#undo-btn').click();
  await expect(history).toHaveCount(0);
  await expect(input).toHaveValue('替换后的文稿\n下一行');
  await page.locator('#redo-btn').click();
  await expect(history).toHaveText(['已打轴']);
  await expect(input).toHaveValue('替换后的文稿\n下一行');
  await toggle.click();
  await dragWaveformRange(page, row, 6500, 7200);
  await expect(input).toHaveValue('下一行');
  await page.keyboard.down('ControlOrMeta');
  await dragWaveformRange(page, row, 7700, 8600);
  await page.keyboard.up('ControlOrMeta');
  const quickEdit = page.locator('.waveform-cue-quick-edit textarea');
  await expect(quickEdit).toHaveValue('');
  await expect(input).toHaveValue('下一行');
  await quickEdit.press('Escape');

  await page.locator('#open-project-file').setInputFiles({
    name: 'other.mosp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ segments: [{ start: 0, end: 1000, text: '另一工程' }] })),
  });
  await expect(page.locator('.cue').first()).toContainText('另一工程');
  await expect(panel).toBeHidden();
  await manage.click();
  await expect(input).toHaveValue('');
  await expect(history).toHaveCount(0);
  await expect(toggle).toBeDisabled();
  await input.fill('刷新前的临时文稿');
  await page.reload();
  await expect(panel).toBeHidden();
  await manage.click();
  await expect(input).toHaveValue('');
});

test('text timing routes single-row drags to extension and overlay', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const fixture = { id: 'fixture-cue', start: 1000, end: 2000, text: '副轨已有字幕' };
    MaweBoot.DATA.tracks.push({ id: 'ext-1', role: 'secondary', name: 'Translation', enabled: true, segments: [fixture] });
    MaweBoot.DATA.bilingual = { display_mode: 'both', active_track_id: 'ext-1' };
    MaweBoot.DATA.tracks.push({ id: 'overlay', role: 'overlay', name: 'Overlay', enabled: true, segments: [] });
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  await page.locator('[data-waveform-mode="basic"]').click();
  await page.locator('#text-timing-manage').click();
  const input = page.locator('#text-timing-input');
  await input.fill('叠加句\n副轨句\n仍待打轴');
  await page.locator('#text-timing-toggle').click();
  const row = page.locator('.waveform-row[data-start-ms="0"]').first();
  await dragWaveformRange(page, row, 3000, 4400);
  await expect(row.locator('.waveform-cue-block[data-track="overlay"]')).toHaveText('叠加句');
  await expect(input).toHaveValue('副轨句\n仍待打轴');
  await dragWaveformRange(page, row, 1300, 2700, 'extension');
  await expect(input).toHaveValue('副轨句\n仍待打轴');
  await dragWaveformRange(page, row, 2200, 3900, 'extension');
  await expect(row.locator('.waveform-cue-block[data-track="extension"]')).toHaveText(['副轨已有字幕', '副轨句']);
  await expect(input).toHaveValue('仍待打轴');
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(input).toHaveValue('副轨句\n仍待打轴');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(input).toHaveValue('仍待打轴');
});

async function expectCaret(input, offset) {
  await expect(input).toBeFocused();
  await expect(input).toHaveJSProperty('selectionStart', offset);
  await expect(input).toHaveJSProperty('selectionEnd', offset);
}

async function selectMergePair(page) {
  await page.locator('.cue[data-idx="0"]').click();
  await page.locator('.cue[data-idx="1"]').click({ modifiers: ['Shift'] });
}

test('跨行合并定位在第二句起点，关闭铁匠特效仍可定位', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    MaweSettings.updateEditorSettings({ mergeForgeEffect: false, quickEditAfterMerge: true });
  });
  await selectMergePair(page);
  await page.keyboard.press('c');
  await expect(page.locator('.waveform-cue-quick-edit')).toBeVisible();
  const point = await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    const seam = editor.getSplitPointAtTime(25000, 'main', 'start');
    const rect = editor.content.getBoundingClientRect();
    const anchor = editor.cueQuickEdit.anchor;
    return { dx: anchor.pointerX + rect.left - seam.clientX, dy: anchor.blockTop + rect.top - seam.clientY };
  });
  expect(Math.abs(point.dx)).toBeLessThan(1);
  expect(Math.abs(point.dy)).toBeLessThan(45);
});

test('end seam at a row boundary reveals the previous row before opening quick edit', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const wave = MaweCoreState.waveformEditor;
    const [first] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    first.end = wave.settings.secondsPerRow * 1000;
    MaweCuePanel.renderAll();
  });
  await page.locator('.cue[data-idx="0"]').click();
  const end = await page.evaluate(() => {
    const wave = MaweCoreState.waveformEditor;
    wave.scroll.style.height = '150px';
    wave.scroll.style.maxHeight = '150px';
    wave.revealTime(35000, true, { behavior: 'instant' });
    return AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end;
  });
  await page.keyboard.press('ControlOrMeta+Shift+d');
  await expect(page.locator('.waveform-cue-quick-edit textarea')).toBeVisible();
  const row = await page.evaluate(() => {
    const wave = MaweCoreState.waveformEditor;
    return wave.firstVisibleCueBlock('main', 0, { time: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start,
      edge: 'start' })?.closest('.waveform-row')?.dataset.endMs;
  });
  expect(Number(row)).toBe(end);
});

test('manual merge opens quick edit at the actual join and saves a single typed space', async ({ page }, testInfo) => {
  await openEditor(page);
  await selectMergePair(page);
  await page.keyboard.press('c');
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await expect(input).toHaveValue('第一句原文跨行长句需要分片显示');
  await expectCaret(input, '第一句原文'.length);
  await input.locator('..').screenshot({ path: testInfo.outputPath('merge-quick-edit.png') });
  await page.keyboard.press('Space');
  await expect(input).toHaveValue('第一句原文 跨行长句需要分片显示');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(input).toHaveCount(0);
  const getCues = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => s.text));
  await expect.poll(getCues).toEqual(['第一句原文 跨行长句需要分片显示']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(getCues).toEqual(['第一句原文跨行长句需要分片显示']);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(getCues).toEqual(['第一句原文', '跨行长句需要分片显示']);
});

for (const { name, separator, previous } of [
  { name: 'space', separator: ' ', previous: false },
  { name: 'multiple characters', separator: ' :: ', previous: true },
  { name: 'emoji', separator: '🧩', previous: false },
  { name: 'line break', separator: '\n', previous: true },
  { name: 'CRLF', separator: '\r\n', previous: false },
]) {
  test(`manual merge caret follows ${name} separator`, async ({ page }) => {
    await openEditor(page);
    await page.evaluate(separator => MaweSettings.updateEditorSettings({ mergeJoinTextContinuous: separator }), separator);
    await page.locator(`.cue[data-idx="${previous ? 1 : 0}"]`).click();
    await page.keyboard.press(previous ? 'ControlOrMeta+Shift+a' : 'ControlOrMeta+Shift+d');
    const input = page.locator('.waveform-cue-quick-edit textarea');
    const normalized = separator.replace(/\r\n?/g, '\n');
    await expect(input).toHaveValue(`第一句原文${normalized}跨行长句需要分片显示`);
    await expectCaret(input, '第一句原文'.length + normalized.length);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(input).toHaveCount(0);
    await expect(page.locator('.cue[data-idx="1"] .text')).toHaveText('跨行长句需要分片显示');
  });
}

test('manual merge from the context menu uses the folded first junction', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const [first, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    first.text = '**甲**';
    first.items = null;
    second.text = '**乙丙丁**';
    MaweSettings.updateEditorSettings({ mergeJoinTextContinuous: ' ' });
    MaweCuePanel.renderAll();
  });
  await selectMergePair(page);
  await page.locator('.cue[data-idx="0"]').click({ button: 'right' });
  await page.locator('#ctxmenu').getByText('合并 2 条字幕', { exact: true }).click();
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await expect(input).toHaveValue('**甲 乙丙丁**');
  await expectCaret(input, '**甲 '.length);
});

test('manual merge quick edit defaults on and stays off after reloading the setting', async ({ page }, testInfo) => {
  await openEditor(page);
  const openSettings = async () => {
    await page.locator('#editor-settings-toggle').click();
    await page.locator('#editor-settings-tab-split-merge').click();
  };
  await openSettings();
  const setting = page.getByRole('checkbox', { name: '合并后自动打开快捷编辑' });
  await expect(setting).toBeChecked();
  const gap = await setting.evaluate(input => {
    const row = input.closest('label');
    return row.getBoundingClientRect().top - row.previousElementSibling.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#editor-settings-page-split-merge').screenshot({ path: testInfo.outputPath('merge-settings.png') });
  await setting.uncheck();
  await page.evaluate(() => localStorage.setItem('mawe.language', 'en'));
  await openEditor(page);
  await openSettings();
  await expect(page.getByRole('checkbox', { name: 'Automatically open quick edit after merging subtitles' })).not.toBeChecked();
  await page.locator('#editor-settings-close').click();
  await selectMergePair(page);
  await page.keyboard.press('c');
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('第一句原文跨行长句需要分片显示');
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cue[data-idx="1"] .text')).toHaveText('跨行长句需要分片显示');
  await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().dblclick();
  await expect(page.locator('.waveform-cue-quick-edit textarea')).toBeFocused();
});

test('rejected manual merge and a direct merge do not open quick edit', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const [first, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    first.speaker = 'first';
    second.speaker = 'second';
  });
  await selectMergePair(page);
  await page.keyboard.press('c');
  await expect(page.locator('.cue[data-idx="1"] .text')).toHaveText('跨行长句需要分片显示');
  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup).toHaveCount(0);
  await page.evaluate(() => {
    const [first, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    second.speaker = first.speaker;
    MaweSegmentOps.mergeSegments([0, 1]);
  });
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('第一句原文跨行长句需要分片显示');
  await expect(popup).toHaveCount(0);
});

test('manual merge popup is discarded when undo runs from another focused control', async ({ page }) => {
  await openEditor(page);
  await selectMergePair(page);
  await page.keyboard.press('c');
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await expectCaret(input, '第一句原文'.length);
  await page.locator('#undo-btn').focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cue[data-idx="1"] .text')).toHaveText('跨行长句需要分片显示');
  await expect(input).toHaveCount(0);
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('第一句原文');
  await expect(page.locator('#redo-btn')).toBeEnabled();
});

for (const mode of ['multi', 'basic']) {
  test(`manual merge opens quick edit for a hidden waveform cue in ${mode} mode`, async ({ page }, testInfo) => {
    await openEditor(page);
    await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].disabled = true;
      MaweCuePanel.renderAll();
    });
    await page.locator(`[data-waveform-mode="${mode}"]`).click();
    const settings = page.locator('#waveform-settings-toggle');
    await settings.click();
    const disabledDisplay = page.locator('#waveform-disabled-display');
    await disabledDisplay.selectOption('hidden');
    await settings.click();
    const firstCue = page.locator('.cue[data-idx="0"]');
    const hiddenBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
    await expect(firstCue).toHaveClass(/disabled/);
    await expect(hiddenBlock).toHaveCount(0);
    await selectMergePair(page);
    await page.keyboard.press('c');
    const input = page.locator('.waveform-cue-quick-edit textarea');
    await expect(firstCue.locator('.text')).toHaveText('第一句原文跨行长句需要分片显示');
    await expect(input).toHaveValue('第一句原文跨行长句需要分片显示');
    await expectCaret(input, '第一句原文'.length);
    await expect(hiddenBlock).toHaveCount(0);
    await expect(firstCue).toHaveClass(/disabled/);
    await input.locator('..').screenshot({ path: testInfo.outputPath('merge-hidden-cue.png') });
    await input.press('Escape');
    await expect(input).toHaveCount(0);
    await expect(disabledDisplay).toHaveValue('hidden');
  });
}

for (const action of ['wait', 'focus another input', 'undo']) {
  test(`manual merge with a delayed waveform block can ${action}`, async ({ page }) => {
    await openEditor(page);
    await selectMergePair(page);
    await page.evaluate(action => {
      const waveform = MaweCoreState.waveformEditor;
      waveform.firstVisibleCueBlock = () => null;
      try {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', bubbles: true, cancelable: true }));
        if (action === 'focus another input') document.getElementById('cue-panel-text').focus();
        if (action === 'undo') MaweHistory.performUndo();
      } finally {
        delete waveform.firstVisibleCueBlock;
      }
    }, action);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const input = page.locator('.waveform-cue-quick-edit textarea');
    if (action === 'wait') {
      await expectCaret(input, '第一句原文'.length);
      return;
    }
    await expect(input).toHaveCount(0);
    if (action === 'undo') await expect(page.locator('.cue[data-idx="1"] .text')).toHaveText('跨行长句需要分片显示');
    else await expect(page.locator('#cue-panel-text')).toBeFocused();
  });
}

async function seedExtraTracks(page, text, { disableFocus = false } = {}) {
  await page.evaluate(({ text, disableFocus }) => {
    if (disableFocus) MaweSettings.updateEditorSettings({ quickEditSplitFocusNext: false });
    const project = MaweBoot.DATA;
    const cue = { start: 1000, end: 5000, text };
    AsrEditorUtils.ensureExtensionTrack(project, { id: 'ext-1', enabled: true, split_mode: 'continuous',
      segments: [{ ...cue, id: 'extra-1' }] });
    AsrEditorUtils.ensureOverlayTrack(project, { enabled: true, segments: [{ ...cue, id: 'overlay-extra-1' }] });
    MaweCuePanel.renderAll({ waveform: 'full' });
  }, { text, disableFocus });
}

for (const track of ['main', 'extension', 'overlay', 'word']) {
  test(`pending ${track} quick edit blocks reload without committing text`, async ({ page }) => {
    await openEditor(page);
    if (track === 'extension' || track === 'overlay') await seedExtraTracks(page, 'Pending cue');
    if (track === 'word') await page.evaluate(() => MaweWordTiming.setEnabled(true));
    await page.evaluate(() => {
      MaweCoreState.waveformEditor.scroll.scrollTop = 0;
      MaweState.establishProjectCheckpoint();
    });
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(false);
    const indexAttribute = track === 'extension' ? 'data-ext-idx' : track === 'overlay' ? 'data-overlay-idx' : 'data-idx';
    const block = page.locator(track === 'word'
      ? '.waveform-word-block[data-segment-idx="0"][data-item-idx="0"]'
      : `.waveform-cue-block[data-track="${track}"][${indexAttribute}="0"]`).first();
    await block.dblclick();
    const input = page.locator('.waveform-cue-quick-edit textarea');
    const originalText = await input.inputValue();
    const before = await page.evaluate(() => JSON.stringify(AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA)));
    await input.fill('Changed pending text');
    for (let read = 0; read < 2; read += 1) {
      expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
      expect(await page.evaluate(() => JSON.stringify(AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA)))).toBe(before);
    }
    await input.fill(originalText);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(false);
    await input.fill('Changed pending text');
    const client = await page.context().newCDPSession(page);
    await client.send('Page.enable');
    const dialogPromise = page.waitForEvent('dialog');
    // Issue a real Chromium reload without Playwright's load-event wait:
    // a cancelled beforeunload intentionally never reaches a new load event.
    const reload = client.send('Page.reload');
    const dialog = await dialogPromise;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
    await reload;
    await client.detach();
    await expect(input).toHaveValue('Changed pending text');
    expect(await page.evaluate(() => JSON.stringify(AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA)))).toBe(before);
    await input.press('Escape');
  });
}

test('快捷编辑按设置拆分并继续编辑后半句', async ({ page }) => {
  await openEditor(page);
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await block.dblclick();
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await input.fill('甲乙丙丁');
  await input.evaluate(el => el.setSelectionRange(2, 2));
  await input.press('Enter');
  await expect(input).toHaveValue('丙丁');
  await expect(input).toBeFocused();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map(s => s.text)))
    .toEqual(['甲乙', '丙丁']);
  await input.fill('后半句');
  await input.press('Control+Enter');
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].text)).toBe('后半句');
});

test('quick split focus setting persists and leaves no selection when disabled', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const toggle = document.getElementById('quick-edit-split-focus-next');
    toggle.checked = false;
    toggle.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('.waveform-cue-block[data-track="main"]').length > 0);
  await expect(page.locator('#quick-edit-split-focus-next')).not.toBeChecked();
  await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().dblclick();
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await input.fill('甲乙丙丁');
  await input.evaluate(el => el.setSelectionRange(2, 2));
  await input.press('Enter');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map(s => s.text)))
    .toEqual(['甲乙', '丙丁']);
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => [...MaweSelection.selectedIdxs])).toEqual([]);
  await expect.poll(() => page.evaluate(() => MaweSelection.lastClickedIdx)).toBe(-1);
});

test('Ctrl+Enter 在句首提交修改，快捷编辑帮助仍跟随设置', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const select = document.getElementById('split-key');
    select.value = 'ctrl-enter';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await block.dblclick();
  const popup = page.locator('.waveform-cue-quick-edit');
  const input = popup.locator('textarea');
  await input.fill('未拆分的修改');
  await input.evaluate(el => el.setSelectionRange(0, 0));
  await input.press('Control+Enter');
  await expect(popup).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => s.text)))
    .toEqual(['未拆分的修改', '跨行长句需要分片显示']);
  await block.dblclick();
  const gap = await input.evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  const shotDir = resolve('.artifacts/pr354-review');
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: join(shotDir, 'quick-edit.png') });
  await popup.locator('.waveform-cue-quick-edit-help').click();
  await expect(page.locator('#help-tab-panel-quick-edit')).toBeVisible();
  await page.screenshot({ path: join(shotDir, 'quick-edit-help.png') });
  await expect(page.locator('#help-quick-split-key')).toHaveText('Ctrl+Enter');
  await expect(page.locator('#help-quick-confirm-key')).toHaveText('Enter');
  await page.locator('#help-tab-panel-quick-edit [data-settings-page="split-merge"]').click();
  await expect(page.locator('#editor-settings-page-split-merge')).toBeVisible();
});

for (const track of ['main', 'extension', 'overlay']) {
  test(`${track} quick edit merges the adjacent cue and preserves the draft`, async ({ page }) => {
    // The warning after a failed merge can keep Undo busy long enough for an idle tip to open.
    await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
    await openEditor(page);
    await page.evaluate(() => {
      const segments = [
        { id: 'extra-1', start: 1000, end: 5000, text: '前一句' },
        { id: 'extra-2', start: 5100, end: 6500, text: '后一句' },
      ];
      const project = MaweBoot.DATA;
      AsrEditorUtils.ensureExtensionTrack(project, { id: 'ext-1', enabled: true, split_mode: 'continuous',
        segments: segments.map(cue => ({ ...cue, id: `ext-${cue.id}` })) });
      AsrEditorUtils.ensureOverlayTrack(project, { enabled: true, segments });
      MaweCuePanel.renderAll({ waveform: 'full' });
    });
    const getCues = () => page.evaluate(kind => {
      const waveform = MaweCoreState.waveformEditor;
      return waveform.options.getSegments(kind).map(({ start, end, text }) => ({ start, end, text }));
    }, track);
    const open = index => page.evaluate(({ track, index }) => {
      MaweCoreState.waveformEditor.openCueQuickEditAtIndex(track, index);
    }, { track, index });
    const original = await getCues();
    const popup = page.locator('.waveform-cue-quick-edit');
    const input = popup.locator('textarea');
    await open(0);
    await input.fill('已修改');
    await input.evaluate(el => el.setSelectionRange(0, 0));
    await input.press('Backspace');
    await expect(input).toBeFocused();
    expect(await getCues()).toEqual(original);

    await input.evaluate(el => el.setSelectionRange(0, 1));
    await input.press('Delete');
    await expect(input).toHaveValue('修改');
    const forward = track !== 'overlay';
    if (!forward) {
      await input.press('End');
      await input.press('Enter');
      await expect(popup).toHaveCount(0);
      await open(1);
      await input.press('Home');
    } else {
      await input.press('End');
    }
    const mergeKey = forward ? 'Delete' : 'Backspace';
    await page.keyboard.down(mergeKey);
    await page.keyboard.down(mergeKey);
    await page.keyboard.up(mergeKey);
    await expectCaret(input, '修改'.length);
    await expect.poll(getCues).toEqual([{
      start: original[0].start,
      end: original[1].end,
      text: expect.stringMatching(new RegExp(`^修改\\s*${original[1].text}$`)),
    }]);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(popup).toHaveCount(0);
    await expect.poll(getCues).toEqual([{ ...original[0], text: '修改' }, original[1]]);
  });
}

test('Ctrl+Enter 拆分时，Enter 保存；拆分后继续编辑后半句', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const select = document.getElementById('split-key');
    select.value = 'ctrl-enter';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().dblclick();
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await input.fill('甲乙丙丁');
  await input.evaluate(el => el.setSelectionRange(2, 2));
  await input.press('Control+Enter');
  await expect(input).toHaveValue('丙丁');
  await input.fill('已保存');
  await input.press('Enter');
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].text)).toBe('已保存');
});

for (const track of ['extension', 'overlay']) {
  test(`${track} quick split focus disabled after confirmation`, async ({ page }) => {
    await openEditor(page);
    await seedExtraTracks(page, '甲乙丙丁', { disableFocus: true });
    await page.evaluate(track => MaweCoreState.waveformEditor.openCueQuickEditAtIndex(track, 0), track);
    const input = page.locator('.waveform-cue-quick-edit textarea');
    await input.evaluate(el => el.setSelectionRange(2, 2));
    await input.press('Enter');
    await expect(page.locator('#multi-subtitle-split-modal')).toBeVisible();
    await page.locator('#multi-subtitle-split-confirm').click();
    await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
    await expect.poll(() => page.evaluate(track => {
      const segments = track === 'extension' ? MaweMultiSubtitleCore.getActiveExtensionTrack().segments : AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments;
      return segments.map(s => s.text);
    }, track)).toEqual(['甲乙', '丙丁']);
    await expect.poll(() => page.evaluate(track => [...MaweState.selection.indices(track)], track)).toEqual([]);
  });
  test(`${track} 快捷编辑拆分确认后继续编辑后半句`, async ({ page }) => {
    await openEditor(page);
    await seedExtraTracks(page, '甲乙丙丁');
    await page.evaluate(track => window.MaweCoreState.waveformEditor.openCueQuickEditAtIndex(track, 0), track);
    const input = page.locator('.waveform-cue-quick-edit textarea');
    await expect(input).toHaveValue('甲乙丙丁');
    await input.evaluate(el => el.setSelectionRange(2, 2));
    await input.press('Enter');
    await expect(page.locator('#multi-subtitle-split-modal')).toBeVisible();
    await page.locator('#multi-subtitle-split-confirm').click();
    await expect(input).toHaveValue('丙丁');
    await expect(input).toBeFocused();
  });

  test(`${track} 快捷编辑调整断点后时间随文字位置更新`, async ({ page }) => {
    await openEditor(page);
    await seedExtraTracks(page, '甲乙丙丁戊己庚辛壬癸天地玄黄宇宙');
    await page.evaluate(track => MaweCoreState.waveformEditor.openCueQuickEditAtIndex(track, 0), track);
    const input = page.locator('.waveform-cue-quick-edit textarea');
    await input.evaluate(el => el.setSelectionRange(2, 2));
    await input.press('Enter');
    await expect(page.locator('#multi-subtitle-split-modal')).toBeVisible();
    for (let i = 0; i < 10; i += 1) await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate(() => ({
      offset: MaweSplitCore.pendingLinkedSplit.offset,
      cut: MaweSplitCore.pendingLinkedSplit.extensionCutMs,
    }))).toEqual({ offset: 12, cut: 4000 });
    await page.locator('#multi-subtitle-split-confirm').click();
    await expect.poll(() => page.evaluate(track => {
      const segments = track === 'extension' ? MaweMultiSubtitleCore.getActiveExtensionTrack().segments
        : AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments;
      return segments.map(({ start, end, text }) => ({ start, end, text }));
    }, track)).toEqual([
      { start: 1000, end: 4000, text: '甲乙丙丁戊己庚辛壬癸天地' },
      { start: 4000, end: 5000, text: '玄黄宇宙' },
    ]);
  });

  test(`${track} 波形时间入口调整文字断点仍固定时间`, async ({ page }) => {
    await openEditor(page);
    await seedExtraTracks(page, '甲乙丙丁戊己庚辛壬癸天地玄黄宇宙');
    await page.evaluate(track => {
      if (track === 'extension') MaweSplitCore.openExtensionSplitModal(0, 1500, MaweMultiSubtitleCore.getActiveExtensionTrack());
      else MaweOverlaySplitMerge.openOverlaySplitModal(0, 1500);
    }, track);
    await expect(page.locator('#multi-subtitle-split-modal')).toBeVisible();
    for (let i = 0; i < 10; i += 1) await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate(() => ({
      offset: MaweSplitCore.pendingLinkedSplit.offset,
      cut: MaweSplitCore.pendingLinkedSplit.extensionCutMs,
    }))).toEqual({ offset: 12, cut: 1500 });
  });
}

test('绑定的主副字幕拆分确认后继续编辑主字幕后半句', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const project = MaweBoot.DATA;
    const main = AsrEditorUtils.getMainTrack(project);
    main.segments[0].id = 'main-1';
    const extension = AsrEditorUtils.ensureExtensionTrack(project, { id: 'ext-1', enabled: true,
      split_mode: 'continuous', segments: [{ id: 'ext-cue', start: 1000, end: 5000, text: '甲乙丙丁' }] });
    project.bindings.push(AsrEditorUtils.buildSubtitleBinding(main.segments[0], extension.segments[0], extension.id, null, main.id, project.bindings));
    MaweCuePanel.renderAll({ waveform: 'full' });
    MaweCoreState.waveformEditor.openCueQuickEditAtIndex('main', 0);
  });
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await expect(input).toHaveValue('第一句原文');
  await input.evaluate(el => el.setSelectionRange(2, 2));
  await input.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toBeVisible();
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(input).toHaveValue('句原文');
  await expect(input).toBeFocused();
});

test('横向与纵向滚动后按实际视口定位气泡', async ({ page }) => {
  await openEditor(page);
  await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().dblclick();
  const geometry = await page.evaluate(() => {
    const editor = MaweCoreState.waveformEditor;
    editor.content.style.minWidth = '2400px';
    editor.scroll.style.overflowX = 'auto';
    editor.scroll.scrollTop = 200;
    editor.scroll.scrollLeft = 300;
    const view = editor.scroll.getBoundingClientRect();
    const content = editor.content.getBoundingClientRect();
    const state = editor.cueQuickEdit;
    state.anchor = { pointerX: view.left - content.left + 30,
      blockTop: view.top - content.top + 12, blockBottom: view.top - content.top + 32 };
    editor.positionCueQuickEdit();
    const popup = state.element.getBoundingClientRect();
    return { left: popup.left - view.left, top: popup.top - view.top,
      scrollLeft: editor.scroll.scrollLeft, scrollTop: editor.scroll.scrollTop };
  });
  expect(geometry.scrollLeft).toBeGreaterThan(0);
  expect(geometry.scrollTop).toBeGreaterThan(0);
  expect(geometry.left).toBeGreaterThanOrEqual(3);
  expect(geometry.left).toBeLessThan(7);
  expect(geometry.top).toBeGreaterThanOrEqual(39);
  expect(geometry.top).toBeLessThanOrEqual(41);
});

test('双击主轨字幕块：气泡在块上方弹出，Ctrl+Enter 提交并支持撤销', async ({ page }) => {
  await openEditor(page);
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await expect(block).toBeVisible();
  const blockBox = await block.boundingBox();
  await page.mouse.dblclick(blockBox.x + blockBox.width / 2, blockBox.y + blockBox.height / 2);

  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup).toBeVisible();
  const textarea = popup.locator('textarea');
  await expect(textarea).toHaveValue('第一句原文');
  await expect(textarea).toBeFocused();

  // 第一行片段上方空间不足时气泡翻到下方（跨行用例验证上方定位）；
  // 无论哪个方向都必须与被双击的块相邻，不能漂到别处。
  const popupBox = await popup.boundingBox();
  const above = popupBox.y + popupBox.height <= blockBox.y + 2;
  const below = popupBox.y >= blockBox.y + blockBox.height - 2;
  expect(above || below).toBe(true);
  expect(Math.abs(popupBox.x + popupBox.width / 2 - (blockBox.x + blockBox.width / 2))).toBeLessThan(8);

  await textarea.fill('第一句已改');
  await textarea.press('Control+Enter');
  await expect(popup).toHaveCount(0);
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-label'))
    .toHaveText('第一句已改');
  await expect(page.locator('.cue[data-idx="0"] .text')).toContainText('第一句已改');

  // 提交走了命令事务：Ctrl+Z 撤销后波形与列表一起恢复原文。
  await page.keyboard.press('Control+z');
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-label'))
    .toHaveText('第一句原文');
});

test('Esc 关闭气泡并保留修改，Shift+Enter 换行保留在文本内', async ({ page }) => {
  await openEditor(page);
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  const blockBox = await block.boundingBox();
  await page.mouse.dblclick(blockBox.x + blockBox.width / 2, blockBox.y + blockBox.height / 2);

  const popup = page.locator('.waveform-cue-quick-edit');
  const textarea = popup.locator('textarea');
  await expect(textarea).toBeFocused();
  await textarea.fill('Esc 保留');
  await textarea.press('Shift+Enter');
  await textarea.type('第二行');
  await textarea.press('Escape');
  await expect(popup).toHaveCount(0);
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-label'))
    .toHaveText('Esc 保留 第二行');
});

test('跨行字幕：双击哪一行片段，气泡就在那一行片段上方弹出', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => window.MaweCoreState.waveformEditor?.revealTime(35000, true));
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('.waveform-row')];
    return rows.some((row) => Number(row.dataset.startMs) === 30000
      && row.querySelector('.waveform-cue-block[data-idx="1"]'));
  });
  const fragment = page.locator('.waveform-row[data-start-ms="30000"] .waveform-cue-block[data-idx="1"]');
  await expect(fragment).toBeVisible();
  const fragmentBox = await fragment.boundingBox();
  const clickX = fragmentBox.x + fragmentBox.width / 2;
  const clickY = fragmentBox.y + fragmentBox.height / 2;
  await page.mouse.dblclick(clickX, clickY);

  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup).toBeVisible();
  await expect(popup.locator('textarea')).toHaveValue('跨行长句需要分片显示');
  // 气泡在双击命中的片段（30s–40s 行内）上方，而不是第一行片段上方。
  const popupBox = await popup.boundingBox();
  expect(popupBox.y + popupBox.height).toBeLessThanOrEqual(fragmentBox.y + 2);
  expect(Math.abs(popupBox.x + popupBox.width / 2 - clickX)).toBeLessThan(8);
});

test('编辑光标跟随双击位置：点标签左侧插入句首，点右侧追加句尾', async ({ page }) => {
  await openEditor(page);
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  const label = block.locator('.waveform-cue-label');
  await expect(label).toBeVisible();
  const labelBox = await label.boundingBox();

  // 靠近标签左缘双击：光标落在句首（不是全选），输入插到最前面。
  await page.mouse.dblclick(labelBox.x + 1, labelBox.y + labelBox.height / 2);
  const popup = page.locator('.waveform-cue-quick-edit');
  const textarea = popup.locator('textarea');
  await expect(textarea).toBeFocused();
  const selection = await textarea.evaluate((el) => ({ start: el.selectionStart, end: el.selectionEnd }));
  expect(selection.end - selection.start).toBe(0);
  expect(selection.start).toBeLessThanOrEqual(1);
  await textarea.type('左');
  await textarea.press('Control+Enter');
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-label'))
    .toHaveText('左第一句原文');

  // 标签右侧之外（块内）双击：钳制到标签右缘，光标落在句尾，输入追加。
  const labelBoxAfter = await label.boundingBox();
  await page.mouse.dblclick(labelBoxAfter.x + labelBoxAfter.width + 30, labelBoxAfter.y + labelBoxAfter.height / 2);
  await expect(popup.locator('textarea')).toBeFocused();
  await popup.locator('textarea').type('右');
  await popup.locator('textarea').press('Control+Enter');
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-label'))
    .toHaveText('左第一句原文右');
});

test('N 键创建空字幕：弹出气泡直接输入，Ctrl+Enter 保存为新字幕文本', async ({ page }) => {
  await openEditor(page);
  // 指针悬停在第二行（10–20s）的空白区，N 从指针位置创建一条空字幕。
  const row = page.locator('.waveform-row[data-start-ms="10000"]');
  await expect(row).toBeVisible();
  const rowBox = await row.boundingBox();
  await page.mouse.move(rowBox.x + rowBox.width * 0.2, rowBox.y + rowBox.height / 2);
  await page.keyboard.press('n');

  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup).toBeVisible();
  const textarea = popup.locator('textarea');
  await expect(textarea).toBeFocused();
  await expect(textarea).toHaveValue('');

  await textarea.type('N 键新建');
  await textarea.press('Control+Enter');
  await expect(popup).toHaveCount(0);
  // 新字幕插在 25s 之前，成为第 2 条；波形与列表同步显示新文本。
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="1"] .waveform-cue-label'))
    .toHaveText('N 键新建');
  await expect(page.locator('.cue[data-idx="1"] .text')).toContainText('N 键新建');
});

test('气泡内 Tab / Shift+Tab 切换同轨字幕继续编辑，离开即提交', async ({ page }) => {
  await openEditor(page);
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  const box = await block.boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const popup = page.locator('.waveform-cue-quick-edit');
  const textarea = popup.locator('textarea');
  await expect(textarea).toBeFocused();

  await textarea.fill('Tab 提交');
  await textarea.press('Tab');
  // 离开即提交：第 1 句的波形标签已更新。
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-label'))
    .toHaveText('Tab 提交');
  // 气泡切到第 2 句（25s 起的跨行句），滚动定位后重新弹出并聚焦。
  await expect(popup).toBeVisible();
  await expect(textarea).toHaveValue('跨行长句需要分片显示');
  await expect(textarea).toBeFocused();

  // Shift+Tab 回到第 1 句，文本是刚提交过的版本。
  await textarea.press('Shift+Tab');
  await expect(textarea).toHaveValue('Tab 提交');
  await expect(textarea).toBeFocused();

  // 末句再按 Tab：没有下一句，保持当前气泡不动。
  await textarea.press('Tab');
  await expect(textarea).toHaveValue('跨行长句需要分片显示');
  await expect(textarea).toBeFocused();
});

test('选中字幕按 Enter：弹出快速编辑气泡，Esc 后再按 Enter 重新弹出', async ({ page }) => {
  await openEditor(page);
  // 单击字幕列表第一句选中（面板目标随之切换）。
  await page.locator('.cue[data-idx="0"]').first().click();
  await page.keyboard.press('Enter');
  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup).toBeVisible();
  const textarea = popup.locator('textarea');
  await expect(textarea).toBeFocused();
  await expect(textarea).toHaveValue('第一句原文');

  // Esc 关闭（焦点回到页面），再按 Enter 可重新弹出同一句。
  await textarea.press('Escape');
  await expect(popup).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(popup).toBeVisible();
  await expect(textarea).toHaveValue('第一句原文');
});

test('字词码模式：双击字词块弹出字词气泡，等长改字同步句文本与字词', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => window.MaweWordTiming.setEnabled(true));
  // 开字词码会切换行几何并恢复视口；第一句的字词条带可能落在视口上方
  // 的缓冲行里。直接滚回顶部并等字词块真正进入视口（虚拟化重建会让
  // scrollIntoViewIfNeeded 的稳定性检查超时，不能用）。
  await page.evaluate(() => { window.MaweCoreState.waveformEditor.scroll.scrollTop = 0; });
  await page.waitForFunction(() => {
    const block = document.querySelector('.waveform-word-block[data-segment-idx="0"][data-item-idx="0"]');
    if (!block) return false;
    const rect = block.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  });
  const word = page.locator('.waveform-word-block[data-segment-idx="0"][data-item-idx="0"]').first();
  await expect(word).toBeVisible();
  const wordBox = await word.boundingBox();
  await page.mouse.dblclick(wordBox.x + wordBox.width / 2, wordBox.y + wordBox.height / 2);

  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup).toBeVisible();
  const textarea = popup.locator('textarea');
  await expect(textarea).toBeFocused();
  await expect(textarea).toHaveValue('第一');

  for (const [key, marker] of [['b', '**'], ['i', '//'], ['/', '%%']]) {
    await textarea.selectText();
    await textarea.press('ControlOrMeta+' + key);
    await expect(textarea).toHaveValue(marker + '第一' + marker);
    await expect(textarea).toBeFocused();
    await textarea.press('ControlOrMeta+' + key);
    await expect(textarea).toHaveValue('第一');
  }
  await textarea.evaluate(el => el.setSelectionRange(1, 1));
  await textarea.press('ControlOrMeta+b');
  await expect(textarea).toHaveValue('第一');

  await textarea.selectText();
  await textarea.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, isComposing: true, bubbles: true })));
  await expect(textarea).toHaveValue('第一');
  await textarea.press('ControlOrMeta+b');
  await textarea.press('Enter');
  await expect(popup).toHaveCount(0);
  const saved = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(({start, end, text}) => [start, end, text]));
  const expected = [[1000, 2500, '**第一**'], [2500, 5000, '句原文']];
  await expect.poll(saved).toEqual(expected);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(saved).toEqual([[1000, 2500, '第一'], expected[1]]);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(saved).toEqual(expected);
  await word.dblclick();
  await expect(textarea).toHaveValue('**第一**');
  await textarea.selectText();
  await textarea.press('ControlOrMeta+b');

  // 等长改字 '第一' → '第A'：句文本与字词文字经既有同步一起更新。
  await textarea.fill('第A');
  await textarea.press('Enter');
  await expect(popup).toHaveCount(0);
  await expect(page.locator('.waveform-word-block[data-item-idx="0"] .waveform-word-label').first())
    .toHaveText('第A');
  await expect(page.locator('.cue[data-idx="0"] .text')).toContainText('第A句原文');

  // 字词气泡内 Tab 切到同句下一个字词，Shift+Tab 切回。
  await page.mouse.dblclick(wordBox.x + wordBox.width / 2, wordBox.y + wordBox.height / 2);
  await expect(textarea).toHaveValue('第A');
  await textarea.press('Tab');
  await expect(textarea).toHaveValue('句原文');
  await expect(popup.locator('.waveform-cue-quick-edit-caption')).toContainText('#2');

  // 末字词再按 Tab：invalid 提示，气泡保持在最后一个字词。
  await textarea.press('Tab');
  await expect(page.locator('.hint-card').last()).toContainText('当前已经是最后一个字词码，无法跳转');
  await expect(textarea).toHaveValue('句原文');
  await expect(textarea).toBeFocused();
  await textarea.press('Shift+Tab');
  await expect(textarea).toHaveValue('第A');

  // 字词码模式下整句块双击不再被拦截：弹出字幕气泡（句文本）。
  const cueBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await expect(cueBlock).toBeVisible();
  const cueBox = await cueBlock.boundingBox();
  await page.mouse.dblclick(cueBox.x + cueBox.width / 2, cueBox.y + cueBox.height / 2);
  await expect(popup).toBeVisible();
  await expect(textarea).toHaveValue('第A句原文');
  await textarea.press('Escape');
  await expect(popup).toHaveCount(0);
});

test('formatted sentence mapping depends on matching audible word text', async ({ page }) => {
  await openEditor(page);
  const result = await page.evaluate(() => {
    const text = '这里是示例工程按空格！播放或暂停 123 123 双击字幕试着**改几个字**';
    const aligned = [{ text: '这里是示例工程按空格播放或暂停123123双击字幕试着' }, { text: '改几个字' }];
    const mismatched = [{ text: '这里是示例工程按空格播放或暂停123123双击字幕试着' }, { text: '其他文字' }];
    return {
      aligned: window.AsrEditorUtils.wordCharRanges(text, aligned),
      mismatched: window.AsrEditorUtils.wordCharRanges(text, mismatched),
    };
  });
  expect(result.aligned).toHaveLength(2);
  expect(result.aligned.every(Boolean)).toBe(true);
  expect(result.mismatched).toBeNull();
});

test('a small real cue drag in word mode cannot become the first click of a double click', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    MaweWordTiming.setEnabled(true);
    MaweCoreState.waveformEditor.scroll.scrollTop = 0;
  });
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await expect(block).toBeVisible();
  const box = await block.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 3, y);
  await page.mouse.up();
  await page.mouse.down();
  await page.mouse.up();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start)).not.toBe(1000);
  await expect(page.locator('.waveform-cue-quick-edit')).toHaveCount(0);
});

test('word mode sentence editing preserves timings and warns on an existing mismatch', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    MaweWordTiming.setEnabled(true);
    MaweCoreState.waveformEditor.scroll.scrollTop = 0;
  });
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await expect(block).toBeVisible();
  const before = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(({start,end}) => [start,end]));
  await block.dblclick();
  let input = page.locator('.waveform-cue-quick-edit textarea');
  await expect(input).toHaveValue('第一句原文');
  await input.fill('第新一句原文');
  await input.press('Escape'); // Existing quick-edit semantics commit on Escape.
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('第新一句原文');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(item => item.text))).toEqual(['第新一', '句原文']);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(({start,end}) => [start,end]))).toEqual(before);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('第一句原文');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('第新一句原文');
  await page.keyboard.press('ControlOrMeta+z');
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items[0].text = '错位'; });
  const stale = await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items));
  await block.dblclick();
  input = page.locator('.waveform-cue-quick-edit textarea');
  await expect(input).toBeVisible();
  await input.fill('改过的句子');
  await input.press('Escape');
  await expect(page.locator('.hint-card').last()).toContainText('句文本与字词无法对应，已保留原字词时间码');
  expect(await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items))).toBe(stale);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('第一句原文');
  expect(await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items))).toBe(stale);
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items[0].text = '第一'; });
  const aligned = await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items));
  await block.dblclick();
  input = page.locator('.waveform-cue-quick-edit textarea');
  await input.fill('全新字幕');
  await input.press('Escape');
  await expect(page.locator('.hint-card').last()).toContainText('字词无法可靠对应改动');
  expect(await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items))).toBe(aligned);
});

test('word mode sentence edit persists without changing word timing after reopen', async ({ page }) => {
  const root = makeTempDir('word-sentence-save');
  const project = join(root, 'project.mosp');
  const fixture = JSON.parse(readFileSync(projectPath, 'utf8'));
  const source = { media: fixture.media, waveform: fixture.waveform,
    segments: fixture.tracks.find(t => t.role === 'main').segments };
  source.segments[0].id = 'qa-main';
  source.segments[0].color = { name: 'red', value: '#df5d67', start: 1000, end: 5000 };
  source.multi_subtitle = { schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
    active_track_id: 'qa-secondary', tracks: [{ id: 'qa-secondary', name: 'Fixture',
      segments: [{ id: 'qa-sub', start: 1000, end: 5000, text: 'fixture subtitle' }] }],
    bindings: [{ id: 'qa-binding', track_id: 'qa-secondary', main_segment_ids: ['qa-main'], extension_segment_ids: ['qa-sub'] }] };
  writeFileSync(project, JSON.stringify(projectModel.importProject(source).project));
  let ownServer;
  try {
    ownServer = await startServer(project, join(tempDir, 'synthetic.wav'), await findFreePort());
    await page.goto(ownServer.url);
    await page.waitForFunction(() => document.querySelector('.waveform-cue-block[data-track="main"]'));
    await page.evaluate(() => {
      MaweWordTiming.setEnabled(true);
      MaweCoreState.waveformEditor.scroll.scrollTop = 0;
    });
    const initial = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(({start,end}) => [start,end]));
    const appearance = await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].color_group_id));
    expect(appearance).toBeTruthy();
    const bindings = await page.evaluate(() => JSON.stringify(MaweMultiSubtitleCore.getMultiSubtitleState().bindings));
    await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().dblclick({ position: { x: 12, y: 4 } });
    const input = page.locator('.waveform-cue-quick-edit textarea');
    await expect(input).toBeVisible();
    await input.fill('第新一句原文');
    await input.press('Escape');
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(() => JSON.parse(readFileSync(project, 'utf8')).tracks.find(t => t.role === 'main').segments[0].text).toBe('第新一句原文');
    await page.reload();
    await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('第新一句原文');
    expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(({start,end}) => [start,end]))).toEqual(initial);
    expect(await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].color_group_id))).toBe(appearance);
    expect(await page.evaluate(() => JSON.stringify(MaweMultiSubtitleCore.getMultiSubtitleState().bindings))).toBe(bindings);
  } finally {
    await ownServer?.stop();
    cleanupTempDir(root);
  }
});

test('word-playback: 双击字词编辑不切换播放，随后双击空白波形仍切换播放', async ({ page }) => {
  await openEditor(page);
  await page.evaluate(() => {
    const editor = window.MaweCoreState.waveformEditor;
    window.__playbackToggleCount = 0;
    editor.options.togglePlayback = () => { window.__playbackToggleCount += 1; };
    window.MaweWordTiming.setEnabled(true);
    editor.scroll.scrollTop = 0;
  });
  const word = page.locator('.waveform-word-block[data-segment-idx="0"][data-item-idx="0"]').first();
  await expect(word).toBeVisible();
  const box = await word.boundingBox();
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup.locator('textarea')).toHaveValue('第一');
  expect(await page.evaluate(() => window.__playbackToggleCount)).toBe(0);
  await popup.locator('textarea').press('Escape');

  const blank = await page.evaluate(() => {
    const row = document.querySelector('.waveform-word-block[data-segment-idx="0"]').closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    for (let y = rect.top + 5; y < rect.bottom - 5; y += 5) {
      for (let x = rect.right - 10; x > rect.left + rect.width / 2; x -= 10) {
        const target = document.elementFromPoint(x, y);
        if (target && target.closest('.waveform-row') === row
            && !target.closest('.waveform-cue-block, .waveform-gap-block, .waveform-word-block, .waveform-word-boundary, .waveform-marker-track')) return { x, y };
      }
    }
    throw new Error('No blank waveform point');
  });
  await page.mouse.dblclick(blank.x, blank.y);
  await expect.poll(() => page.evaluate(() => window.__playbackToggleCount)).toBe(1);
});

test('滚动后贴近视口顶部的块：气泡翻到下方且完整可见，Ctrl+S 落盘气泡文字', async ({ page }) => {
  await openEditor(page);
  // 滚动波形让第二句的首个片段落在视口顶部工具栏下方一点（旧实现会按
  // 内容顶部误判「上方充足」，气泡被滚动容器裁掉）。内容在滚动容器内有
  // 内部偏移，用块的实时 rect 相对滚动，不手工换算 offsetTop。
  await page.evaluate(() => {
    const editor = window.MaweCoreState.waveformEditor;
    const block = document.querySelector('.waveform-row[data-start-ms="20000"] .waveform-cue-block[data-idx="1"]');
    const rect = block.getBoundingClientRect();
    const viewport = editor.scroll.getBoundingClientRect();
    // 下移 110px：视口最顶部被悬浮波形工具栏覆盖，块要落在工具栏下方。
    editor.scroll.scrollTop += Math.round(rect.top - viewport.top) - 110;
  });
  await page.waitForFunction(() => {
    const block = document.querySelector('.waveform-row[data-start-ms="20000"] .waveform-cue-block[data-idx="1"]');
    if (!block) return false;
    const rect = block.getBoundingClientRect();
    const viewport = document.getElementById('waveform-scroll').getBoundingClientRect();
    return rect.top >= viewport.top + 85 && rect.top <= viewport.top + 135;
  });
  const fragment = page.locator('.waveform-row[data-start-ms="20000"] .waveform-cue-block[data-idx="1"]');
  const fragmentBox = await fragment.boundingBox();
  await page.mouse.dblclick(fragmentBox.x + fragmentBox.width / 2, fragmentBox.y + fragmentBox.height / 2);

  const popup = page.locator('.waveform-cue-quick-edit');
  await expect(popup).toBeVisible();
  const textarea = popup.locator('textarea');
  await expect(textarea).toHaveValue('跨行长句需要分片显示');
  // 气泡完整落在波形滚动视口内（不被顶部裁剪）。
  const popupBox = await popup.boundingBox();
  const scrollRect = await page.evaluate(() => {
    const rect = document.getElementById('waveform-scroll').getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom };
  });
  expect(popupBox.y).toBeGreaterThanOrEqual(scrollRect.top);
  expect(popupBox.y + popupBox.height).toBeLessThanOrEqual(scrollRect.bottom + 2);

  // 气泡内输入后直接 Ctrl+S：保存前先提交气泡文字，磁盘工程包含新文本，
  // 气泡保持打开可继续编辑。
  await textarea.fill('滚动后已改');
  await page.keyboard.press('Control+s');
  await expect(textarea).toHaveValue('滚动后已改');
  await expect(popup).toBeVisible();
  await expect(page.locator('.waveform-cue-block[data-idx="1"] .waveform-cue-label').first())
    .toHaveText('滚动后已改');
  await expect.poll(() => readFileSync(projectPath, 'utf8'), { timeout: 10_000 })
    .toContain('滚动后已改');
});

test('merge forge sparks follow the last selected edge across a gap, and settings persist', async ({ page }, info) => {
  await openEditor(page);
  await expect(page.locator('#ninja-mode')).toBeChecked();
  await expect(page.locator('#merge-forge-effect')).toBeChecked();
  const cues = page.locator('#cues-container .cue[data-idx]');
  for (const suffix of ['01', '02', '03']) {
    const sfx = await page.request.get(new URL(`/sfx/sfx_merge_forge_${suffix}.opus`, server.url).href);
    expect(sfx.ok()).toBe(true);
    expect((await sfx.body()).subarray(0, 4).toString()).toBe('OggS');
  }
  expect((await page.request.get(new URL('/sfx/sfx_merge_forge.opus', server.url).href)).status()).toBe(404);
  const durations = await page.evaluate(async () => {
    const context = new AudioContext();
    try {
      const results = [];
      for (const suffix of ['01', '02', '03']) {
        const response = await fetch(`/sfx/sfx_merge_forge_${suffix}.opus`);
        results.push((await context.decodeAudioData(await response.arrayBuffer())).duration);
      }
      return results;
    } finally { await context.close(); }
  });
  expect(durations.every(duration => duration > 0)).toBe(true);
  await page.evaluate(() => {
    window.__forgePlays = [];
    window.__forgeActive = new Set();
    window.__forgeMaxActive = 0;
    const originalPlay = HTMLMediaElement.prototype.play;
    const originalPause = HTMLMediaElement.prototype.pause;
    HTMLMediaElement.prototype.play = function () {
      const src = this.querySelector('source')?.src || this.src;
      if (!src.includes('sfx_merge_forge_')) return originalPlay.call(this);
      window.__forgePlays.push(src);
      window.__forgeActive.add(this);
      window.__forgeMaxActive = Math.max(window.__forgeMaxActive, window.__forgeActive.size);
      return Promise.resolve();
    };
    HTMLMediaElement.prototype.pause = function () {
      const src = this.querySelector('source')?.src || this.src;
      if (!src.includes('sfx_merge_forge_')) return originalPause.call(this);
      window.__forgeActive.delete(this);
    };
  });
  for (const [last, both, random] of [[0, true, 0], [1, true, 0], [0, false, 0], [1, false, 0.99]]) {
    // Fit the two distinct, non-touching edges in the first visible waveform row.
    await page.evaluate(() => {
      Object.assign(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1], { start: 6800, end: 8600 });
      MaweCuePanel.renderAll({ waveform: 'full' });
    });
    if (both) await cues.nth(1 - last).click();
    await cues.nth(last).click({ modifiers: both ? ['ControlOrMeta'] : [] });
    const expected = await page.evaluate(last => {
      const point = MaweCoreState.waveformEditor.getSplitPointAtTime(last ? 6800 : 5000, 'main', last ? 'start' : 'end');
      window.__forgePoint = null;
      const observer = new MutationObserver(() => {
        const effect = document.querySelector('.merge-forge-sparks');
        if (!effect) return;
        window.__forgePoint = [parseFloat(effect.style.left), parseFloat(effect.style.top)];
        observer.disconnect();
      });
      observer.observe(document.body, { childList: true });
      return [point.clientX, point.clientY];
    }, last);
    await page.evaluate(value => { Math.random = () => value; }, random);
    await page.keyboard.press(both ? 'c' : last ? 'ControlOrMeta+Shift+a' : 'ControlOrMeta+Shift+d');
    await expect(cues).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => window.__forgePoint)).not.toBeNull();
    const actual = await page.evaluate(() => window.__forgePoint);
    expect(Math.abs(actual[0] - expected[0])).toBeLessThan(3);
    expect(Math.abs(actual[1] - expected[1])).toBeLessThan(3);
    await expect(page.locator('.merge-forge-sparks')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(cues).toHaveCount(2);
  }
  const played = await page.evaluate(() => window.__forgePlays);
  expect(played).toHaveLength(4);
  expect(played.map(src => src.match(/_(\d\d)\.opus$/)[1])).toEqual(['01', '02', '01', '03']);
  expect(await page.evaluate(() => window.__forgeMaxActive)).toBe(1);
  await page.evaluate(() => MaweSettingsPanels.openEditorSettingsAtTab('editor-settings-tab-easter-eggs'));
  const toggle = page.locator('#merge-forge-effect');
  await expect(toggle).toHaveAccessibleName('字幕铁匠');
  await expect(toggle).toHaveAccessibleDescription(/火花.*音效/);
  await toggle.scrollIntoViewIfNeeded();
  const group = toggle.locator('../..');
  await group.screenshot({ path: info.outputPath('forge-setting.png') });
  const gap = await group.evaluate(el => el.querySelector('small').getBoundingClientRect().top
    - el.querySelector('label').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await toggle.uncheck();
  await page.locator('#ninja-mode').uncheck();
  await page.reload();
  await expect(page.locator('#merge-forge-effect')).not.toBeChecked();
  await expect(page.locator('#ninja-mode')).not.toBeChecked();
  const sounds = [];
  await page.evaluate(() => {
    window.__forgePlays = [];
    HTMLMediaElement.prototype.play = function () {
      const src = this.querySelector('source')?.src || this.src;
      if (src.includes('sfx_merge_forge_')) window.__forgePlays.push(src);
      return Promise.resolve();
    };
  });
  page.on('request', request => { if (request.url().includes('sfx_merge_forge')) sounds.push(request.url()); });
  await cues.first().click();
  await page.keyboard.press('ControlOrMeta+Shift+d');
  await expect(cues).toHaveCount(1);
  await expect(page.locator('.merge-forge-sparks')).toHaveCount(0);
  expect(sounds).toEqual([]);
  expect(await page.evaluate(() => window.__forgePlays)).toEqual([]);
});

test('selected cue text toggles the existing markers in the panel and quick editor', async ({ page }) => {
  await openEditor(page);
  await page.locator('.cue[data-idx="0"]').click();
  const panel = page.locator('#cue-panel-text');
  await panel.focus();
  await panel.evaluate(el => el.setSelectionRange(0, 2));
  await panel.press('Control+b');
  await expect(panel).toHaveValue('**第一**句原文');
  await expect.poll(() => page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('**第一**句原文');
  await panel.press('Control+b');
  await expect(panel).toHaveValue('第一句原文');
  await panel.press('Control+i');
  await expect(panel).toHaveValue('//第一//句原文');
  await panel.press('Control+z');
  await expect(panel).toHaveValue('第一句原文');

  await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().dblclick();
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await input.evaluate(el => el.setSelectionRange(2, 5));
  await input.press('Control+Slash');
  await expect(input).toHaveValue('第一%%句原文%%');
  await input.press('Control+Slash');
  await expect(input).toHaveValue('第一句原文');
  await input.press('Control+Slash');
  await input.press('Escape');
  await expect.poll(() => page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('第一%%句原文%%');
  expect(await page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(({ start, end }) => [start, end])))
    .toEqual([[1000, 2500], [2500, 5000]]);
});

test('inline cue formatting preserves line breaks and supports removing existing formatting', async ({ page }) => {
  await openEditor(page);
  const editor = page.locator('.cue[data-idx="0"] .text');
  await editor.dblclick();
  await expect(editor).toHaveAttribute('contenteditable', 'plaintext-only');
  await editor.fill('第一\n第二');
  await editor.press('Control+a');
  await editor.press('Control+b');
  await expect.poll(() => editor.innerText()).toBe('**第一\n第二**');
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('第一\n第二');
  await editor.press('Control+b');
  await expect.poll(() => editor.innerText()).toBe('第一\n第二');
  await editor.press('Control+End');
  await editor.press('Shift+Home');
  await editor.press('Control+i');
  await expect.poll(() => editor.innerText()).toBe('第一\n//第二//');

  await editor.fill('**第一句原文**');
  await editor.evaluate(el => window.getSelection().setBaseAndExtent(el.firstChild, 4, el.firstChild, 5));
  await editor.press('Control+b');
  await expect.poll(() => editor.innerText()).toBe('**第一**句**原文**');
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('句');
  await editor.press('Control+z');
  await expect.poll(() => editor.innerText()).toBe('**第一句原文**');

  await editor.fill('**第一**句原文');
  await editor.evaluate(el => window.getSelection().setBaseAndExtent(el.firstChild, 3, el.firstChild, 7));
  await editor.press('Control+b');
  await expect.poll(() => editor.innerText()).toBe('**第一句**原文');
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('一句');
  await editor.press('End');
  await editor.press('Control+b');
  await expect.poll(() => editor.innerText()).toBe('**第一句**原文');
});

test('partial unformat preserves literal markers in the cue and plain SRT', async ({ page }) => {
  await openEditor(page);
  await page.locator('.cue[data-idx="0"]').click();
  const panel = page.locator('#cue-panel-text');
  for (const [marker, key] of [['**', 'b'], ['//', 'i'], ['%%', 'Slash']]) {
    for (const body of ['甲' + marker[0] + '乙丙', '甲乙' + marker[0] + '丙', '甲乙丙']) {
      const original = marker + body + marker;
      const expected = body === '甲乙丙' ? marker + '甲' + marker + '乙' + marker + '丙' + marker : original;
      await panel.fill(original);
      await panel.evaluate(el => {
        const i = el.value.indexOf('乙');
        el.setSelectionRange(i, i + 1);
      });
      await panel.press('Control+' + key);
      expect(await panel.inputValue()).toBe(expected);
      if (expected === original) {
        await expect(page.locator('.hint-card').last()).toContainText('已保留原文');
      }
      expect(await panel.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('乙');
      await expect.poll(() => page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe(expected);
      expect(await page.evaluate(() => window.MaweExportSrt.buildSrt().split('\n')[2])).toBe(body);
    }
  }
});

const fullUnformatCases = [
  ['URL slashes', 'b', 'https:/**/one.example** and https://two.example', '/one.example',
    'https://one.example and https://two.example'],
  ['italic delimiters', 'Slash', '甲/%%/乙%% and //丙', '%%/乙%%', '甲//乙 and //丙'],
];

for (const [name, key, original, selected, plain] of fullUnformatCases) {
  test(`full unformat preserves ${name} in the cue and plain SRT`, async ({ page }) => {
    await openEditor(page);
    await page.locator('.cue[data-idx="0"]').click();
    const panel = page.locator('#cue-panel-text');
    const srtText = () => page.evaluate(() => window.MaweExportSrt.buildSrt().split('\n')[2]);
    await panel.fill(original);
    await expect.poll(srtText).toBe(plain);
    await panel.evaluate((el, value) => {
      const start = el.value.indexOf(value);
      el.setSelectionRange(start, start + value.length);
    }, selected);
    await panel.press('Control+' + key);

    await expect.poll(srtText).toBe(plain);
    await expect(panel).toHaveValue(original);
    expect(await panel.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(selected);
    expect(await page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe(original);
    await expect(page.locator('.hint-card').last()).toContainText('已保留原文');
  });
}

const addFormatSentenceCases = [
  ['fade-in', 'b', '>>甲乙<<', '>>甲', '甲', '>>**甲**乙<<'],
  ['pop', 'i', '{{甲乙}}', '乙}}', '乙', '{{甲//乙//}}'],
  ['single-symbol fade', 'Slash', '>甲乙<', '>甲', '甲', '>%%甲%%乙<'],
  ['shake', 'b', '!!甲乙!!', '!!甲', '甲', '!!**甲**乙!!'],
];

for (const [name, key, original, selected, bodySelection, safelyFormatted] of addFormatSentenceCases) {
  test(`adding a cue format preserves sentence ${name} and plain SRT`, async ({ page }) => {
    await openEditor(page);
    await page.locator('.cue[data-idx="0"]').click();
    const panel = page.locator('#cue-panel-text');
    const srtText = () => page.evaluate(() => window.MaweExportSrt.buildSrt().split('\n')[2]);
    const select = text => panel.evaluate((el, value) => {
      const start = el.value.indexOf(value);
      el.setSelectionRange(start, start + value.length);
    }, text);

    await panel.fill(original);
    await expect.poll(srtText).toBe('甲乙');
    await select(selected);
    await panel.press('Control+' + key);
    expect(await panel.inputValue()).toBe(original);
    expect(await panel.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(selected);
    expect(await page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe(original);
    expect(await srtText()).toBe('甲乙');
    await expect(page.locator('.hint-card').last()).toContainText('已保留原文');

    await select(bodySelection);
    await panel.press('Control+' + key);
    await expect(panel).toHaveValue(safelyFormatted);
    await expect.poll(() => page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe(safelyFormatted);
    expect(await srtText()).toBe('甲乙');
    await panel.press('Control+' + key);
    await expect(panel).toHaveValue(original);
    await expect.poll(() => page.evaluate(() => window.AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe(original);
    expect(await srtText()).toBe('甲乙');
  });
}

test('manual merge popup saves the edited junction to the project file', async ({ page }) => {
  await openEditor(page);
  const [left, right] = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => s.text));
  await selectMergePair(page);
  await page.keyboard.press('c');
  const input = page.locator('.waveform-cue-quick-edit textarea');
  await expectCaret(input, left.length);
  await page.keyboard.press('Space');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(input).toHaveValue(`${left} ${right}`);
  await expect.poll(() => {
    const saved = JSON.parse(readFileSync(projectPath, 'utf8'));
    return projectModel.getMainTrack(saved).segments.map(segment => segment.text);
  }).toEqual([`${left} ${right}`]);
});
