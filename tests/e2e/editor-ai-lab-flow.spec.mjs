// Exercise the actual MAWE server, task runners, local library and ASR child.
// Both provider protocols terminate on the synthetic loopback fixture.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import {
  cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, generateWav,
  importProject, makeTempDir, startServer,
} from './helpers.mjs';

let directory, editor, provider;
const requests = [];
const projected = page => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(
  ({ text, start, end, items }) => ({ text, start, end, items })));

test.beforeAll(async () => {
  directory = makeTempDir('ai-lab-integration');
  const file = join(directory, 'lesson.mosp'), media = join(directory, 'sample.wav');
  generateWav(media, 12);
  const { project } = importProject({
    media: 'sample.wav', waveform: generateWaveformPayload(12000),
    segments: [{ id: 'first', start: 900, end: 2900, text: '试试达分奇', items: [
      { text: '试试', start: 950, end: 1400 }, { text: '达分奇', start: 1520, end: 2800 },
    ] }, { id: 'other', text: '未选字幕', start: 3000, end: 3900 }],
  });
  project.ai_context = { topic: '剪辑课程' };
  writeFileSync(file, JSON.stringify(project));
  provider = createServer(async (req, res) => {
    const bytes = [];
    for await (const part of req) bytes.push(part);
    const body = Buffer.concat(bytes);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/audio/transcriptions') {
      requests.push({ type: 'asr', size: body.length });
      res.end(JSON.stringify({ text: '临时识别', segments: [{ start: 0.25, end: 1.75, text: '临时识别' }] }));
      return;
    }
    if (!['/v1/chat/completions', '/edit/v1/chat/completions', '/review/v1/chat/completions'].includes(req.url)) {
      res.writeHead(404); res.end('{}'); return;
    }
    const data = JSON.parse(body.toString('utf8'));
    const input = JSON.parse(data.messages[1].content);
    const [row] = input.input ?? input;
    const type = row.atoms ? 'combo' : row.id === 'answer' ? 'chat' : 'edit';
    requests.push({ type, path: req.url, model: data.model, effort: data.reasoning_effort, messages: data.messages });
    const answer = type === 'combo' ? {
      atoms: row.atoms.map(a => ({ id: a.id, text: a.text.replace('达分奇', '达芬奇') })),
      end_ids: row.atoms.map(a => a.id), bold: [],
    } : { groups: [{ source_ids: [row.id], text: type === 'chat' ? '这是剪辑软件。' : '试试达芬奇' }] };
    if (data.model === 'fixture-review') {
      answer.groups = (input.input ?? input).map(item => ({ source_ids: [item.id], text: 'hotword' }));
    }
    if (row.id === '0' && row.text?.includes('"topics"')) {
      answer.groups = [{ source_ids: ['0'], text: 'topic|剪辑' }];
    }
    if (type === 'chat') {
      const question = JSON.parse(row.text).question;
      if (question.includes('查找达分奇') || question.includes('换成达芬奇')) {
        answer.groups.push({ source_ids: ['find'], text: '达分奇' });
        if (question.includes('换成')) answer.groups.push({
          source_ids: [question.includes('选中') ? 'replace_selection' : 'replace_all'], text: '达芬奇',
        });
      }
    }
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  });
  await new Promise((resolve, reject) => {
    provider.once('error', reject);
    provider.listen(0, '127.0.0.1', resolve);
  });
  const root = 'http://127.0.0.1:' + provider.address().port + '/v1';
  const config = join(directory, 'fixture-prefs.txt');
  const prefs = { MAW_POSTPROCESS_LAST_PROVIDER: 'custom', MAW_POSTPROCESS_CUSTOM_BASE_URL: root,
    MAW_POSTPROCESS_CUSTOM_MODEL: 'fixture', MAW_POSTPROCESS_CUSTOM_API_KEY: '',
    MAW_POSTPROCESS_CUSTOM2_BASE_URL: new URL('/edit/v1', root).href, MAW_POSTPROCESS_CUSTOM2_API_KEY: '',
    MAW_POSTPROCESS_CUSTOM3_BASE_URL: new URL('/review/v1', root).href, MAW_POSTPROCESS_CUSTOM3_API_KEY: '',
    MAW_GUI_LAST_MODEL: 'whisper-1', MAW_OPENAI_ASR_BASE_URL: root, MAW_OPENAI_ASR_API_KEY: 'local-fixture' };
  // Keep the ASR endpoint in the environment only, as in a local proxy setup.
  writeFileSync(config, Object.entries(prefs).filter(([k]) => k !== 'MAW_OPENAI_ASR_BASE_URL')
    .map(([k, value]) => k + '=' + value).join('\n') + '\n');
  editor = await startServer(file, media, await findFreePort(), {
    readinessPath: '/api/startup-status', extractWaveform: true,
    env: { ...prefs, MAW_ENV_FILE: config, HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
      NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
  });
});
test.afterAll(async () => {
  await editor?.stop();
  if (provider) await new Promise(resolve => provider.close(resolve));
  cleanupTempDir(directory);
});
test.beforeEach(async ({ page }) => {
  requests.length = 0;
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
      autoSaveProject: false, aiEnabled: true,
    }));
    localStorage.setItem('moy.asr.waveform.settings.v1', JSON.stringify({ mode: 'basic', visibleSeconds: 12 }));
  });
  await page.goto(editor.url);
  await expect(page.locator('.waveform-cue-block').first()).toBeVisible();
  await page.waitForFunction(() => document.getElementById('player').readyState >= 1);
});

test('chat, proofread, shared preset and timed split via the local service', async ({ page }) => {
  const before = await projected(page);
  await page.evaluate(() => MaweSelection.selectRange(0, 0));
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-model')).toHaveText(/.+ · fixture/);
  await page.locator('[data-moy-mode="chat"]').click();
  await page.locator('#moy-input').fill('什么软件？');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-messages')).toContainText('这是剪辑软件。');
  expect(JSON.stringify(requests)).not.toContain('剪辑课程');
  expect(await projected(page)).toEqual(before);
  await page.locator('[data-moy-mode="edit"]').click();
  await page.locator('#moy-context').click();
  await page.locator('#project-ai-share').check();
  await page.locator('#project-settings-close').click();
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="edit"]').click();
  await page.locator('[data-moy-run="ai-proofread"]').click();
  await page.locator('#ai-preview-open').click();
  await expect(page.locator('.ai-preview-row textarea')).toHaveValue('试试达芬奇');
  await page.locator('#ai-preview-local').click();
  await page.locator('.arl-text').click();
  await page.locator('.arl-input').fill('试试达分奇');
  await page.locator('.arl-input').press('Enter');
  await page.locator('.arl-wave').dblclick({ position: { x: 175, y: 32 } });
  await expect(page.locator('.arl-text')).toHaveCount(2);
  await page.keyboard.press('g');
  await expect(page.locator('.arl-yes')).toHaveCount(1);
  await page.locator('#ai-preview-discard').click();
  expect(await projected(page)).toEqual(before);
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="combo"]').click();
  await page.locator('#moy-resegment').check();
  await page.locator('#moy-preset-save').click();
  await page.locator('#moy-preset-name').fill('教学字幕');
  await page.locator('#moy-preset-confirm').click();
  await expect(page.locator('#moy-preset')).toHaveValue('教学字幕');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible();
  expect(requests.map(r => r.type)).toEqual(['chat', 'edit', 'combo']);
  expect(requests.map(r => r.model)).toEqual(['fixture', 'fixture', 'fixture']);
  expect(JSON.stringify(requests)).not.toContain('未选字幕');
  for (const r of requests.slice(1)) expect(JSON.stringify(r)).toContain('剪辑课程');
  expect(await projected(page)).toEqual(before);
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => projected(page)).toMatchObject([
    { text: '试试', start: 900, end: 1400 }, { text: '达芬奇', start: 1520, end: 2900,
      items: [{ start: 1520, end: 2800, text: '达芬奇' }] }, before[1],
  ]);
  await page.keyboard.press('Control+z');
  expect(await projected(page)).toEqual(before);
});

test('manual corrections are quiet, reversible and batched locally', async ({ page }, info) => {
  const panel = page.locator('#cue-panel-text'), badge = page.locator('#moy-pending-count');
  const review = page.locator('#learning-dialog');
  await page.locator('#cues-container .cue .text').first().dblclick();
  const editor = page.locator('.cue.editing .text');
  await editor.fill('试试达芬奇');
  await editor.press('Enter');
  await expect(badge).toHaveText('1');
  await expect(review).toBeHidden();
  await expect(page.locator('#moy-bubbles')).toBeHidden();
  await page.locator('#moy-dock').screenshot({ path: info.outputPath('badge.png') });
  await page.evaluate(() => MaweHistory.performUndo());
  await expect(badge).toBeHidden();
  await page.evaluate(() => MaweHistory.performRedo());
  await expect(badge).toBeVisible();
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-suggestions').click();
  await expect(review).toContainText('达分奇 → 达芬奇');
  await expect(review.locator('.learning-row input[type=text]')).toHaveValue('达芬奇 | 达分奇');
  await page.locator('#learning-all').check();
  await review.screenshot({ path: info.outputPath('review.png') });
  expect(await review.evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await page.locator('#learning-save').click();
  await expect(review).toBeHidden();
  await expect(badge).toBeHidden();
  expect(readFileSync(join(directory, '.settings', 'xiaomo', 'global-hotwords.txt'), 'utf8')).toBe('达芬奇 | 达分奇\n');
  expect(existsSync(join(directory, '.settings', 'xiaomo', 'Memory.md'))).toBe(false);
  await page.locator('#moy-memory').click();
  await page.locator('#personal-suggest').uncheck();
  await page.locator('#personal-save').click();
  await page.locator('#moy-close').click();
  await page.evaluate(() => MaweSelection.selectOnly(0));
  await panel.fill('试试其他写法');
  await panel.press('Tab');
  await expect(badge).toBeHidden();
  expect(requests).toEqual([]);
});

test('personal memory is confirmed locally, scoped to a model and sent only as user data', async ({ page }, info) => {
  const file = join(directory, '.settings', 'xiaomo', 'Memory.md');
  const panel = page.locator('#personal-dialog'), text = page.locator('#personal-text');
  const save = page.locator('#personal-save');
  const chat = async input => {
    await page.locator('#moy-input').fill(input);
    await page.locator('#moy-submit').click();
  };
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-model')).toHaveText(/.+ · fixture/);
  await page.locator('[data-moy-mode="chat"]').click();
  await chat('请记住叫我阿墨。保留“好家伙”。');
  await expect(text).toHaveValue('- 叫我阿墨。保留“好家伙”。');
  await expect(page.locator('#personal-share')).not.toBeChecked();
  await page.locator('#personal-cancel').click();
  expect(existsSync(file)).toBe(false);
  expect(requests).toEqual([]);
  await chat('记住：叫我阿墨。保留“好家伙”。');
  await save.click();
  await expect(panel).toBeHidden();
  expect(readFileSync(file, 'utf8')).toEqual('- 叫我阿墨。保留“好家伙”。\n');
  await chat('如何导出？');
  await expect(page.locator('#moy-messages')).toContainText('这是剪辑软件。');
  expect(JSON.stringify(requests)).not.toContain('阿墨');
  await page.locator('#moy-memory').click();
  await page.locator('#personal-share').check();
  await panel.screenshot({ path: info.outputPath('memory.png') });
  expect(await panel.evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await save.click();
  await expect(page.locator('#moy-messages p')).toHaveCount(0);
  await page.locator('#moy-hotwords').click();
  // Real multi-byte hotword lists can exceed the old 32 KiB HTTP limit.
  const library = ['达芬奇 | 达分奇', 'MAW', '[游戏] 芙宁娜 | 福宁娜',
    ...Array.from({ length: 1350 }, (_, i) => '[主播] 游戏频道' + i)].join('\n');
  expect(Buffer.byteLength(library)).toBeGreaterThan(32768);
  await text.fill(library);
  await page.locator('#personal-share').check();
  await save.click();
  await expect(page.locator('#moy-sharing')).toHaveText('附带记忆和相关热词');
  expect(readFileSync(join(directory, '.settings', 'xiaomo', 'global-hotwords.txt'), 'utf8')).toBe(library + '\n');
  await page.reload();
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-sharing')).toHaveText('附带记忆和相关热词');
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('attached.png') });
  expect(await page.locator('.moy-personal').evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await chat('怎么配置模型？');
  await expect(page.locator('#moy-messages')).toContainText('这是剪辑软件。');
  expect(requests).toHaveLength(2);
  const [system, user] = requests[1].messages;
  expect(system.content).not.toContain('阿墨');
  const personal = { memory: '- 叫我阿墨。保留“好家伙”。' };
  expect(JSON.parse(user.content).personalContext).toEqual(personal);
  expect(user.content).not.toContain('剪辑课程');
  expect(user.content).not.toContain('试试达分奇');
  expect(await page.evaluate(() => JSON.stringify(MaweBoot.DATA))).not.toContain('阿墨');
  await page.evaluate(() => MaweSelection.selectRange(0, 0));
  await page.locator('[data-moy-mode=edit]').click();
  await page.locator('[data-moy-run=ai-proofread]').click();
  await expect(page.locator('#ai-preview-open')).toBeVisible();
  expect(JSON.parse(requests[2].messages[1].content).personalContext).toEqual({ ...personal, hotwords: '达芬奇' });
  await page.locator('#ai-preview-open').click();
  await page.locator('#ai-preview-discard').click();
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode=chat]').click();
  writeFileSync(file, '新内容需重新核对');
  await chat('如何撤销？');
  await expect(page.locator('#moy-status')).toContainText('重新确认');
  expect(requests).toHaveLength(3);
  await page.locator('#moy-memory').click();
  await expect(text).toHaveValue('新内容需重新核对');
  await expect(page.locator('#personal-share')).not.toBeChecked();
  await text.fill('');
  await save.click();
  await expect(page.locator('#moy-sharing')).toHaveText('按需附带相关热词');
  expect(readFileSync(file, 'utf8')).toEqual('');
  await page.route('**/api/ai/settings', async route => {
    const settings = await (await route.fetch()).json();
    const item = settings.providers.find(p => p.id === settings.providerId);
    item.model = 'other';
    item.personalScope = 'other';
    await route.fulfill({ json: settings });
  });
  await page.reload();
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-model')).toContainText('other');
  await expect(page.locator('#moy-sharing')).toHaveText('未附带个人资料');
});

test('repeated habits require distinct cues and preserving Markdown when accepted', async ({ page }) => {
  const badge = page.locator('#moy-pending-count');
  const edit = async (index, value) => {
    await page.locator('#cues-container .cue .text').nth(index).dblclick();
    const input = page.locator('.cue.editing .text');
    await input.fill(value);
    await input.press('Enter');
  };
  const original = '## 用词\n\n- 保留语气\n\n## 样式\n\n- 保留语气';
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-memory').click();
  await page.locator('#personal-text').fill(original);
  await page.locator('#personal-save').click();
  await page.locator('#moy-close').click();
  await edit(0, '试试达分奇好家伙');
  await expect(badge).toBeHidden();
  await edit(1, '未选字幕好家伙');
  await expect(badge).toHaveText('1');
  await page.evaluate(() => MaweHistory.performUndo());
  await expect(badge).toBeHidden();
  await page.evaluate(() => MaweHistory.performRedo());
  await expect(badge).toBeVisible();
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-suggestions').click();
  const row = page.locator('.learning-row');
  await expect(row).toContainText(/好家伙\s+× 2/);
  await expect(row.locator('select')).toHaveValue('memory');
  await row.locator('input[type=text]').fill('保留好家伙');
  await page.locator('#learning-save').click();
  await expect(page.locator('#learning-dialog')).toBeHidden();
  expect(readFileSync(join(directory, '.settings', 'xiaomo', 'Memory.md'), 'utf8')).toBe(original + '\n- 保留好家伙\n');
  await page.locator('#moy-close').click();
  await edit(0, '试试AI工具');
  await edit(1, '用AI工具');
  await edit(0, '试试AI 工具');
  await edit(1, '用AI 工具');
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-suggestions').click();
  await expect(row).toContainText(/AI工具 → AI 工具\s+× 2/);
  await expect(row.locator('select')).toHaveValue('memory');
  expect(requests).toEqual([]);
});

test('selected two-second clip passes through FFmpeg and the ASR subprocess', async ({ page }) => {
  const before = await projected(page);
  await page.locator('#waveform-drag-mode').selectOption('range');
  const box = await page.locator('.waveform-row').first().boundingBox();
  await page.mouse.move(box.x + box.width * 0.41, box.y + 6);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.65, box.y + 6, { steps: 6 });
  await page.mouse.up();
  await page.locator('#speech-range-transcribe').click();
  await page.locator('#speech-range-start').fill('5');
  await page.locator('#speech-range-end').fill('7');
  const select = page.locator('#speech-range-model');
  await expect(select.locator('option:checked')).toContainText('whisper-1');
  expect(requests).toEqual([]);
  await page.locator('#speech-range-submit').click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible({ timeout: 20_000 });
  expect(requests.map(r => r.type)).toEqual(['asr']);
  expect(requests[0].size).toBeGreaterThan(64000);
  expect(requests[0].size).toBeLessThan(68000);
  expect(await projected(page)).toEqual(before);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => projected(page)).toMatchObject([...before, { text: '临时识别', start: 5250, end: 6750 }]);
  await page.keyboard.press('Control+z');
  expect(await projected(page)).toEqual(before);
});

test('波形核验编辑、空隙、刷新和一次撤销', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const before = await projected(page);
  const gap = () => page.evaluate(() => MaweBoot.DATA.gap_remove ?? null);
  await page.evaluate(() => {
    MaweBoot.DATA.gap_remove = AsrGapRemoveCore.normalizeGapRemoveData({
      gaps: [{ start: 4200, end: 4530, removed: true, custom: 'keep' }],
    });
  });
  const originalGap = await gap();
  await page.evaluate(() => MaweSelection.selectRange(0, 0));
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="combo"]').click();
  await page.locator('#moy-resegment').check();
  await page.locator('#moy-submit').click();
  const review = page.locator('#ai-preview-dialog');
  const chip = review.locator('.arl-text');
  await expect(chip).toHaveCount(2);
  await expect(review.locator('.arl-noaudio')).toHaveCount(0);
  await chip.last().click();
  const field = review.locator('.arl-input');
  await field.fill('**达芬奇**');
  await expect(review.locator('.arl-line strong')).toHaveText('达芬奇');
  await field.press('Escape');
  await expect(chip.last().locator('strong')).toHaveCount(0);
  await review.locator('.arl-handle').dblclick();
  await expect(chip).toHaveCount(1);
  await review.locator('.arl-wave').dblclick({ position: { x: 140, y: 32 } });
  await expect(chip).toHaveCount(2);
  await review.getByText('恢复 AI 建议').click();
  await chip.last().click();
  await field.fill('**达芬奇**');
  await field.press('Enter');
  await review.getByText('＋ 空隙').click();
  await expect(review.locator('.arl-band')).toHaveCount(1);
  const bandRatio = await review.locator('.arl-band').evaluate(el =>
    el.getBoundingClientRect().width / el.parentElement.getBoundingClientRect().width);
  expect(bandRatio).toBeCloseTo(0.15, 3);
  const start = review.locator('.arl-edge.start');
  await start.press('Alt+ArrowRight');
  await expect(start).toHaveAttribute('aria-label', /01\.251$/);
  await expect(start).toBeFocused();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(start).toHaveAttribute('aria-label', /01\.250$/);
  for (const [lang, label, select] of [
    ['ja', '音声を除去（ギャップを追加）', '選択して次へ'],
    ['zh-TW', '移除聲音（新增空隙）', '選用並繼續'],
    ['en', 'Remove audio (add gap)', 'Select & next'],
    ['zh', '移除声音（添加空隙）', '选用并继续'],
  ]) {
    await page.evaluate(lang => MAWE_I18N.applyLanguage(lang, false), lang);
    await expect(review.locator('.arl-tools label')).toHaveText(label);
    await expect(review.locator('.arl-footer .primary')).toContainText(select);
    await expect(chip.last().locator('strong')).toHaveText('达芬奇');
  }
  await review.locator('.arl-tools input').uncheck();
  await expect(review.locator('.arl-band.inactive')).toHaveCount(1);
  await review.locator('.arl-tools input').check();
  await page.evaluate(() => {
    const player = MaweCoreState.player;
    window.__reviewSeeks = [];
    player.addEventListener('seeking', () => window.__reviewSeeks.push(player.currentTime));
  });
  await review.locator('.arl-listen').click();
  await expect.poll(() => page.evaluate(() => window.__reviewSeeks.some(t => t >= 1.54 && t < 1.7))).toBe(true);
  await page.locator('#ai-preview-close').click();
  await page.locator('#ai-preview-open').click();
  await expect(chip.last().locator('strong')).toHaveText('达芬奇');
  await page.keyboard.press('g');
  await expect(review.locator('.arl-yes')).toHaveCount(1);
  await expect(review.locator('.arl-chips')).toBeVisible();
  const spacing = await review.evaluate(d => {
    const rect = sel => d.querySelector(sel).getBoundingClientRect();
    return [rect('.arl-deck').top - rect('.arl-chips').bottom, rect('.arl-tools:last-child').top - rect('.arl-deck').bottom];
  });
  expect(Math.min(...spacing)).toBeGreaterThanOrEqual(8);
  await review.screenshot({ path: info.outputPath('local-review.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await review.screenshot({ path: info.outputPath('local-mobile.png') });
  expect(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.setViewportSize({ width: 1366, height: 920 });
  expect(await projected(page)).toEqual(before);
  const apply = page.locator('#ai-preview-apply');
  await apply.click();
  await expect(page.locator('#ai-preview-status')).toContainText('空隙');
  await apply.click();
  await expect(review).not.toBeVisible();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].inline_bold?.ranges)).toEqual([[0, 3]]);
  expect((await gap()).gaps).toContainEqual(expect.objectContaining({ start: 4200, custom: 'keep' }));
  expect((await gap()).provenance.manual_overrides).toContainEqual(expect.objectContaining({ removed: true }));
  await page.keyboard.press('Control+z');
  expect(await projected(page)).toEqual(before);
  expect(await gap()).toEqual(originalGap);
  expect(errors).toEqual([]);
});

test('chat tools offer local search and an undoable replacement preview', async ({ page }, info) => {
  const start = await projected(page);
  async function ask(question) {
    await page.locator('#moy-assistant').click();
    await page.locator('[data-moy-mode=chat]').click();
    await page.locator('#moy-input').fill(question);
    await page.locator('#moy-submit').click();
  }
  await ask('请查找达分奇');
  await page.locator('.moy-chat-action').first().click();
  await expect(page.locator('#search')).toHaveValue('达分奇');
  await page.locator('#search').fill('');
  await ask('把全片的达分奇换成达芬奇');
  const action = page.locator('.moy-chat-action').filter({ hasText: '预览全文替换' });
  await expect(action).toBeVisible();
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('chat-tool.png') });
  await action.click();
  await expect(page.locator('#text-process-selected-only')).not.toBeChecked();
  await expect(page.locator('#text-process-confirm')).toBeEnabled();
  await expect(page.locator('.replace-preview-after').first()).toContainText('达芬奇');
  expect(await projected(page)).toEqual(start);
  await page.locator('#text-process-confirm').click();
  expect((await projected(page))[0].text).toBe('试试达芬奇');
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await projected(page)).toEqual(start);
  await page.evaluate(() => MaweSelection.selectOnly(0));
  await ask('把选中的达分奇换成达芬奇');
  await page.locator('.moy-chat-action').filter({ hasText: '预览选区替换' }).click();
  await expect(page.locator('#text-process-selected-only')).toBeChecked();
  expect(JSON.stringify(requests)).not.toContain('试试达分奇');
});

test('independent profiles reach the configured endpoint and memory sends selected fragments only', async ({ page }, info) => {
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-settings').click();
  const purpose = page.locator('#ai-purpose');
  const set = async (key, slot, id, effort) => {
    await purpose.selectOption(key);
    await page.locator('#ai-purpose-provider').selectOption(slot);
    await page.locator('#ai-purpose-model').fill(id);
    await page.locator('#ai-purpose-effort').selectOption(effort);
    await page.locator('#ai-purpose-save').click();
    await expect(page.locator('#ai-purpose-status')).toHaveText('已保存到本机');
  };
  await set('chat', 'custom', 'fixture-chat', 'low');
  await set('edit', 'custom2', 'fixture-edit', 'high');
  await set('memory', 'custom3', 'fixture-review', 'low');
  await expect(page.locator('#ai-model-input')).toHaveValue('fixture');
  await page.locator('#ai-profiles').screenshot({ path: info.outputPath('profiles.png') });
  const metrics = await page.locator('#ai-profiles').evaluate(el => ({
    overflow: el.scrollWidth - el.clientWidth,
    gap: parseFloat(getComputedStyle(el.querySelector('.ai-provider-fields')).rowGap),
  }));
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  expect(metrics.gap).toBeGreaterThanOrEqual(8);
  await page.reload();
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode=chat]').click();
  await expect(page.locator('#moy-model')).toContainText('fixture-chat');
  await page.locator('#moy-memory').click();
  await expect(page.locator('#personal-edit-model')).toContainText('fixture-edit');
  await page.locator('#personal-text').fill('保留口头禅');
  await page.locator('#personal-share').check();
  await page.locator('#personal-suggest').check();
  await page.locator('#personal-save').click();
  await page.locator('#moy-input').fill('怎么剪辑？');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-messages')).toContainText('这是剪辑软件。');
  expect(requests[0]).toMatchObject({ path: '/v1/chat/completions', model: 'fixture-chat', effort: 'low' });
  expect(JSON.parse(requests[0].messages[1].content).personalContext).toEqual({ memory: '保留口头禅' });
  await page.evaluate(() => MaweSelection.selectOnly(0));
  await page.locator('[data-moy-mode=edit]').click();
  await expect(page.locator('#moy-model')).toContainText('fixture-edit');
  await page.locator('[data-moy-run=ai-proofread]').click();
  await page.locator('#ai-preview-open').click();
  await page.locator('#ai-preview-discard').click();
  expect(requests[1]).toMatchObject({ path: '/edit/v1/chat/completions', model: 'fixture-edit', effort: 'high' });
  expect(requests[1].messages[1].content).not.toContain('保留口头禅');
  await page.locator('#cues-container .cue .text').first().dblclick();
  await page.locator('.cue.editing .text').fill('试试达芬奇');
  await page.locator('.cue.editing .text').press('Enter');
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-suggestions').click();
  await page.locator('#learning-all').check();
  await page.locator('#learning-ai').click();
  await expect(page.locator('#learning-status')).toContainText('AI 已整理');
  expect(requests).toHaveLength(3);
  expect(requests[2]).toMatchObject({ path: '/review/v1/chat/completions', model: 'fixture-review', effort: 'low' });
  const sent = JSON.parse(requests[2].messages[1].content);
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0].text)).toEqual({ before: '达分奇', after: '达芬奇', count: 1 });
  await page.locator('#learning-ignore').click();
  await expect(page.locator('#moy-pending-count')).toBeHidden();
});

test('topic references survive saving, follow library edits and accept reviewed suggestions', async ({ page }, info) => {
  const before = await projected(page);
  const path = join(directory, 'lesson.mosp');
  const dialog = page.locator('#personal-dialog');
  const open = async () => {
    if (!await page.locator('#moy-hotwords').isVisible()) await page.locator('#moy-assistant').click();
    await page.locator('#moy-hotwords').click();
    await expect(dialog.locator('.words-local')).toBeVisible();
  };
  const save = async () => {
    await page.locator('#personal-save').click();
    await expect(dialog).toBeHidden();
  };
  await open();
  const field = page.locator('#personal-text'), example = page.locator('#personal-example');
  await field.fill('');
  await expect(example).toBeVisible();
  await expect(field).toHaveAttribute('placeholder', /Moy\n小墨\nGitHub\nObsidian\n\n\[AI 软件\]/);
  await expect(dialog.locator('.words-preview')).toHaveText('');
  expect(await example.evaluate(el => el.getBoundingClientRect().left -
    document.querySelector('#personal-title').getBoundingClientRect().right)).toBeGreaterThanOrEqual(8);
  await dialog.screenshot({ path: info.outputPath('topics-editor-empty.png') });
  await example.click();
  await expect(field).toHaveValue(await field.getAttribute('placeholder'));
  await expect(example).toBeHidden();
  await expect(dialog.locator('.words-preview')).toHaveText('Moy、小墨、GitHub、Obsidian');
  await expect(dialog.locator('.words-topics input')).toHaveCount(4);
  await dialog.locator('input[value="AI 软件"]').check();
  await expect(dialog.locator('.words-preview')).toHaveText('Orca、Paseo、Codex、Claude Code、Gemini、Moy、小墨、GitHub、Obsidian');
  await dialog.screenshot({ path: info.outputPath('topics-editor-example.png') });
  await dialog.locator('input[value="AI 软件"]').uncheck();
  await field.fill('Moy\n[剪辑]\n时间线\n[游戏]\n芙宁娜 | 福宁娜\n[另一部]\n不共享');
  await dialog.locator('input[value="剪辑"]').check();
  await dialog.locator('input[value="游戏"]').check();
  await dialog.locator('.words-local').fill('本期嘉宾 | 本期佳宾');
  await page.locator('#personal-share').check();
  await page.locator('#personal-episode').check();
  await dialog.locator('summary').click();
  await expect(dialog.locator('.words-preview')).toHaveText('本期嘉宾、时间线、芙宁娜、Moy');
  const metrics = await page.locator('#personal-scope').evaluate(el => ({
    gap: parseFloat(getComputedStyle(el).gap), overflow: el.scrollWidth - el.clientWidth,
  }));
  expect(metrics.gap).toBeGreaterThanOrEqual(8);
  expect(metrics.overflow).toBeLessThanOrEqual(1);
  await dialog.screenshot({ path: info.outputPath('topics-editor.png') });
  await save();
  await page.locator('[data-moy-mode=chat]').click();
  await page.locator('#moy-input').fill('请解释本期佳宾和福宁娜、不共享。');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-messages')).toContainText('这是剪辑软件。');
  expect(JSON.parse(requests.at(-1).messages[1].content).personalContext.hotwords.split('\n').sort()).toEqual(['本期嘉宾', '芙宁娜'].sort());
  await page.locator('#moy-close').click();
  // Wait for the atomic save to finish before opening the target on Windows.
  const saved = page.waitForResponse(response => response.url().endsWith('/api/project') && response.request().method() === 'POST');
  await page.keyboard.press('Control+s');
  expect((await saved).ok()).toBe(true);
  const scope = { include_global: true, topics: ['剪辑', '游戏'], words: '本期嘉宾 | 本期佳宾' };
  const episode1 = readFileSync(path, 'utf8');
  expect(JSON.parse(episode1).hotword_scope).toEqual(scope);
  expect(episode1).not.toContain('芙宁娜');
  const third = join(directory, 'episode-3.mosp');
  const other = JSON.parse(episode1);
  other.hotword_scope = { ...scope, words: '第三期嘉宾' };
  writeFileSync(third, JSON.stringify(other));
  // Separate editor process, same user data root. The third episode never
  // edits the first episode's project, including the original subtitles.
  const secondServer = await startServer(third, join(directory, 'sample.wav'), await findFreePort(), {
    readinessPath: '/api/startup-status', env: { MAW_ENV_FILE: join(directory, 'fixture-prefs.txt') },
  });
  try {
    await page.goto(secondServer.url);
    await open();
    await expect(dialog.locator('.words-local')).toHaveValue('第三期嘉宾');
    const library = page.locator('#personal-text');
    await library.fill(await library.inputValue() + '\n[游戏] 那维莱特');
    await save();
    await page.goto(editor.url);
  } finally { await secondServer.stop(); }
  await expect(page.locator('.waveform-cue-block').first()).toBeVisible();
  expect(await projected(page)).toEqual(before);
  await open();
  await expect(dialog.locator('input[value="剪辑"]')).toBeChecked();
  await expect(dialog.locator('.words-preview')).toContainText('那维莱特');
  await expect(dialog.locator('.words-preview')).not.toContainText('第三期嘉宾');
  await expect(dialog.locator('.words-local')).toHaveValue('本期嘉宾 | 本期佳宾');
  expect(readFileSync(path, 'utf8')).toBe(episode1);
  await expect(dialog.locator('#personal-episode')).not.toBeChecked();
  await page.locator('#personal-cancel').click();
  await page.locator('#moy-close').click();
  await page.locator('#cues-container .cue .text').first().dblclick();
  await page.locator('.cue.editing .text').fill('试试达芬奇');
  await page.locator('.cue.editing .text').press('Enter');
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-suggestions').click();
  await page.locator('#learning-all').check();
  await page.locator('#learning-ai').click();
  await expect(page.locator('.learning-row select')).toHaveValue('topic:剪辑');
  const review = JSON.parse(requests.at(-1).messages[1].content);
  expect(JSON.parse(review[0].text)).toEqual({ before: '达分奇', after: '达芬奇', count: 1, topics: scope.topics });
  await page.locator('#learning-dialog').screenshot({ path: info.outputPath('topics-learning.png') });
  await page.locator('#learning-save').click();
  await expect(page.locator('#learning-dialog')).toBeHidden();
  await open();
  await expect(field).toHaveValue(/\[剪辑\]\n时间线\n达芬奇 \| 达分奇\n\[游戏\]/);
  await expect(example).toBeHidden();
  await expect(dialog.locator('.words-preview')).toContainText('达芬奇');
  await expect(page.locator('#personal-share')).not.toBeChecked();
  expect(JSON.parse(readFileSync(path, 'utf8')).hotword_scope).toEqual(scope);
});
