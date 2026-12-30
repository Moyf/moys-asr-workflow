import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, generateWav, makeTempDir, startServer } from './helpers.mjs';

let folder, server;
test.beforeAll(async () => {
  folder = makeTempDir('editor-speech-range');
  const media = join(folder, 'synthetic.wav');
  const project = join(folder, 'project.json');
  generateWav(media, 20);
  writeFileSync(project, JSON.stringify({
    media: 'synthetic.wav', waveform: generateWaveformPayload(20_000),
    segments: [{ id: 'first', start: 1000, end: 2000, text: '原句', items: [{ start: 1000, end: 2000, text: '原句' }] },
      { id: 'next', start: 3000, end: 4000, text: '缺字词' }],
  }));
  server = await startServer(project, media, await findFreePort(), {
    readinessPath: '/api/startup-status',
    env: { MAW_GUI_LAST_MODEL: '', MAW_ENV_FILE: join(folder, 'fixture-prefs.txt') },
  });
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(folder); });
test.beforeEach(async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false, aiEnabled: false }));
    localStorage.setItem('moy.asr.waveform.settings.v1', JSON.stringify({ mode: 'basic', visibleSeconds: 20 }));
  });
  await page.goto(server.url);
  await expect(page.locator('.waveform-cue-block').first()).toBeVisible();
  await page.waitForFunction(() => document.getElementById('player').readyState >= 1);
});

async function drag(page, start, end) {
  const box = await page.locator('.waveform-row').first().boundingBox();
  await page.mouse.move(box.x + start * box.width, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + end * box.width, box.y + 6, { steps: 8 });
  await page.mouse.up();
}

async function mockTask(page, result) {
  const sent = [];
  await page.route('**/api/ai/task', route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, task: { id: 'speech', status: 'queued' } } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: {
    ok: true, tasks: [{ id: 'speech', status: 'done', result }],
  } }));
  return sent;
}

const cues = page => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
test('drag modes, temporary ASR on a gap, review and undo', async ({ page }, info) => {
  const sent = await mockTask(page, { segments: [{ start: 5500, end: 6500, text: '临时字幕',
    items: [{ text: '临时字幕', start: 5500, end: 6500 }] }] });
  const mode = page.locator('#waveform-drag-mode');
  await expect(mode).toHaveValue('move');
  await mode.selectOption('none');
  const time = () => page.evaluate(() => document.getElementById('player').currentTime);
  const initial = await time();
  await drag(page, 0.3, 0.55);
  expect(await time()).toBe(initial);
  await mode.selectOption('range');
  await expect(page.locator('#waveform-drag-mode-setting')).toHaveValue('range');
  await drag(page, 0.6, 0.22);
  await expect(page.locator('.waveform-speech-selection')).toBeVisible();
  expect(await time()).toBe(initial);
  await page.locator('#waveform-pane').screenshot({ path: info.outputPath('range.png') });
  await page.locator('#speech-range-transcribe').click();
  await expect(page.locator('#speech-range-track')).toHaveValue('main');
  await expect(page.locator('#speech-range-submit')).toBeEnabled();
  await expect(page.locator('#speech-range-note')).toContainText('服务');
  await page.locator('#speech-range-terms').fill('云端');
  await page.route('**/api/ai/library', route => {
    expect(route.request().postDataJSON().action).toBe('get_hotwords');
    return route.fulfill({ json: { ok: true, text: '[节目] 云端\n[节目] 字幕组 | 字母组\n[游戏] 芙宁娜' } });
  });
  await page.locator('#speech-range-import').click();
  await page.locator('#speech-range-group').selectOption({ label: '节目' });
  await page.locator('#speech-range-import').click();
  await expect(page.locator('#speech-range-terms')).toHaveValue('云端\n字幕组');
  expect(await page.locator('#speech-range-terms-field').evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  const dialog = page.locator('#speech-range-dialog');
  await dialog.screenshot({ path: info.outputPath('transcribe.png') });
  expect(await page.locator('#speech-range-form').evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  expect(sent).toHaveLength(0);
  await page.locator('#speech-range-submit').click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].kind).toBe('asr-range');
  expect(sent[0].payload).toMatchObject({ confirmed: true, hotwords: '云端\n字幕组', providerId: 'qwen' });
  expect(sent[0].payload.personalRevisions).toBeUndefined();
  expect(sent[0].payload.startMs).toBeGreaterThan(4000);
  expect(sent[0].payload.endMs).toBeLessThan(13000);
  expect(sent[0].payload.mediaPath).toBeUndefined();
  expect(await cues(page)).toHaveLength(2);
  const listen = page.locator('#ai-preview-dialog .aim-listen');
  await listen.focus();
  await page.keyboard.press('f');
  await expect.poll(time).toBeGreaterThanOrEqual(5.48);
  await expect.poll(() => page.locator('#player').evaluate(player => player.paused)).toBe(true);
  expect(await time()).toBeLessThan(6.8);
  const editor = page.locator('#ai-preview-dialog textarea');
  await editor.focus();
  await page.keyboard.press('f');
  await expect(editor).toHaveValue(/f/);
  await editor.fill('临时字幕');
  await expect(dialog).toBeHidden();
  await listen.click();
  await expect.poll(() => page.locator('#player').evaluate(player => !player.paused)).toBe(true);
  await page.locator('#ai-preview-close').click();
  await expect.poll(() => page.locator('#player').evaluate(player => player.paused)).toBe(true);
  await page.locator('#ai-preview-open').click();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toHaveLength(3);
  expect((await cues(page))[2]).toMatchObject({ start: 5500, end: 6500, text: '临时字幕', items: [{ start: 5500 }] });
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await cues(page)).toHaveLength(2);
});

test('range transcription resolves only linked topics and episode words on request', async ({ page }) => {
  await mockTask(page, { segments: [] });
  await page.evaluate(() => {
    MaweBoot.DATA.hotword_scope = { include_global: false, topics: ['节目', '游戏'], words: '本期嘉宾 | 误写' };
  });
  await page.route('**/api/ai/library', route => route.fulfill({
    json: { ok: true, text: '全局名\n[节目] 主播\n[游戏]\n芙宁娜 | 福宁娜\n[别处]\n不共享' },
  }));
  await page.locator('#waveform-drag-mode').selectOption('range');
  await drag(page, 0.6, 0.22);
  await page.locator('#speech-range-transcribe').click();
  await expect(page.locator('#speech-range-terms')).toHaveValue('');
  await expect(page.locator('#speech-range-import')).toHaveText('填入生效热词');
  await page.locator('#speech-range-import').click();
  await expect(page.locator('#speech-range-terms')).toHaveValue('本期嘉宾\n主播\n芙宁娜');
  await expect(page.locator('#speech-range-group')).toBeHidden();
});

test('overlaps are kept and inserted on overlay only after review', async ({ page }) => {
  await mockTask(page, { segments: [{ start: 1100, end: 3000, text: '叠加' }] });
  await page.locator('#waveform-drag-mode').selectOption('range');
  await drag(page, 0.025, 0.4);
  await page.locator('#speech-range-transcribe').click();
  await expect(page.locator('#speech-range-track')).toHaveValue('overlay');
  await page.locator('#speech-range-track').selectOption('main');
  await expect(page.locator('#speech-range-overlaps')).toContainText('原字幕会保留');
  await page.locator('#speech-range-track').selectOption('overlay');
  await page.locator('#speech-range-submit').click();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA)?.segments[0]?.text)).toBe('叠加');
  expect((await cues(page)).map(s => s.text)).toEqual(['原句', '缺字词']);
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA)?.segments?.length || 0)).toBe(0);
});

test('local alignment with AI disabled only sends missing entries', async ({ page }) => {
  const sent = await mockTask(page, { items: { next: [{ text: '缺字词', start: 3000, end: 3970 }] } });
  await page.evaluate(() => { MaweSelection.selectRange(0, 1); MaweContextMenus.showContextMenu(100, 100, 0); });
  await page.locator('.ctxmenu-submenu.word-timing-advanced').hover();
  await page.getByRole('button', { name: '仅补缺失的字词时间码…' }).click();
  await page.locator('#ai-preview-open').click();
  expect(sent[0].kind).toBe('ai-timecode-items');
  expect(sent[0].payload.missingOnly).toBe(true);
  expect(sent[0].payload.cues.map(c => c.text)).toEqual(['缺字词']);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(async () => (await cues(page))[1].items?.[0]?.end).toBe(3970);
  expect((await cues(page))[0].items[0].end).toBe(2000);
  await page.evaluate(() => MaweHistory.performUndo());
  expect((await cues(page))[1].items?.length || 0).toBe(0);
});
