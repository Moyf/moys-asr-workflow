import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

const files = ['D:\\Videos\\访谈-第一期.mp4', 'D:\\Videos\\访谈-第二期.mp4', 'E:\\Podcast\\播客-番外.m4a'];

test.beforeEach(async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher?.addBatchPaths);
});

async function add(page, paths = files) {
  await page.evaluate(paths => window.MAWLauncher.addBatchPaths(paths), paths);
}

async function configure(page) {
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
}

test('batch queue sorts by grip and keyboard, submits stable IDs in order and locks for the job', async ({ page }) => {
  await configure(page);
  await add(page);
  const grips = page.locator('.batch-grip');
  const names = page.locator('.batch-file-name');
  await expect(page.locator('#batchQueueCount')).toHaveText('3 个文件 · 共 50:22');
  await expect(grips.first()).toHaveAccessibleName('调整 访谈-第一期.mp4 的顺序');
  await grips.first().press('ArrowUp');
  await grips.first().press('ArrowDown');
  await expect(grips.nth(1)).toBeFocused();
  await expect(names).toHaveText(['访谈-第二期.mp4', '访谈-第一期.mp4', '播客-番外.m4a']);
  await grips.last().dragTo(names.first());
  await expect(names).toHaveText(['播客-番外.m4a', '访谈-第二期.mp4', '访谈-第一期.mp4']);
  await expect(grips.first()).toBeFocused();
  await page.evaluate(() => {
    window.MAWLauncher.startBackgroundTask = async (method, payload) => {
      window.sentBatch = payload.items;
      return { ok: true, taskId: 'a'.repeat(32) };
    };
  });
  await page.locator('#startBatch').click();
  expect(await page.evaluate(() => window.sentBatch)).toEqual([2, 1, 0].map(index => ({
    id: 'batch-' + (index + 1), mediaPath: files[index],
  })));
  await expect(grips.first()).toBeDisabled();
  await expect(page.locator('#batchMosp')).toBeDisabled();
  await expect(page.locator('#batchClear')).toBeDisabled();
  await expect(page.locator('#batchDropZone')).toBeHidden();
  await add(page, ['D:\\Extra.mp3']);
  await expect(names).toHaveCount(3);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'batch_done', cancelled: true }));
  await expect(page.locator('#batchDropZone')).toBeVisible();
  await expect(grips.first()).toBeEnabled();
});

test('batch duration probe follows files across reorder and clear, never invents a total', async ({ page }) => {
  await page.evaluate(() => {
    const bridge = window.MAWLauncher.callBackend;
    window.probes = [];
    window.MAWLauncher.callBackend = (method, payload) => method !== 'get_audio_tracks' ? bridge(method, payload)
      : new Promise(resolve => window.probes.push(seconds => resolve({
        ok: !!seconds, metadata: { durationSeconds: seconds },
      })));
  });
  const finish = seconds => page.evaluate(seconds => window.probes.shift()(seconds), seconds);
  await add(page, [...files, files[0], 'bad.txt']);
  await expect(page.locator('#batchDropNotice')).toBeVisible();
  await expect(page.locator('#batchQueueCount')).toHaveText('3 个文件');
  await page.locator('.batch-grip').first().press('ArrowDown');
  await finish(3650);
  await expect(page.locator('.batch-path').nth(1)).toHaveText('1:00:50 · 等待中');
  await finish(null);
  await page.locator('#batchClear').click();
  await expect(page.locator('#batchDropNotice')).toBeHidden();
  await expect(page.locator('#batchQueueCount')).toBeHidden();
  await add(page, ['E:\\new.wav']);
  await finish(1800);
  await expect(page.locator('.batch-path')).toHaveText('等待中');
  await finish(12);
  await expect(page.locator('#batchQueueCount')).toHaveText('1 个文件 · 共 00:12');
  await expect(page.locator('.batch-grip')).toBeDisabled();
  await page.getByRole('button', { name: '移除', exact: true }).click();
  await expect(page.locator('#batchAddFiles')).toBeFocused();
  await expect(page.locator('#batchDropZone')).toHaveText('拖入视频或音频，或点击添加文件');
  await page.locator('#batchDropZone').press('Enter');
  await expect(page.locator('.batch-file-name')).toHaveText(['clip.mp4', 'interview.mp4', 'podcast.m4a']);
});

test('batch queue, append target and settings fit light and dark widths', async ({ page }, info) => {
  await add(page);
  for (const [width, theme] of [[1040, 'light'], [884, 'dark'], [660, 'light'], [390, 'dark'], [320, 'light']]) {
    await page.setViewportSize({ width, height: 945 });
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('#batchOptions')).toContainText('自动识别');
    const layout = await page.locator('#pageBatch').evaluate(root => {
      const box = selector => root.querySelector(selector).getBoundingClientRect();
      return {
        gaps: [box('#batchSource').top - box('.batch-shared-settings').top,
          box('.batch-summary').top - box('#batchSource').bottom,
          box('#batchFormats').top - box('.batch-summary').bottom,
          box('#batchQueue').top - box('.batch-toolbar').bottom,
          box('#batchDropZone').top - box('#batchQueue').bottom,
          box('.batch-shared-settings').top - box('#batchQueueCard').bottom,
          box('#batchManuscriptNotice').top - box('#batchFormats').bottom],
        overflows: [...root.querySelectorAll('.page-scroll, .card, .batch-queue, .batch-row, .batch-toolbar, .batch-row-actions')]
          .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className),
        aligned: box('#batchSource').left > box('#batchSettingsHeading').right + 7 &&
          Math.abs(box('#batchSource').right - box('.batch-summary').right) < 1,
      };
    });
    expect.soft(Math.min(...layout.gaps), String(width)).toBeGreaterThanOrEqual(8);
    expect.soft(layout.overflows, String(width)).toEqual([]);
    if (width >= 390) expect.soft(layout.aligned, String(width)).toBe(true);
    await page.screenshot({ path: info.outputPath('queue-' + width + '.png'), animations: 'disabled' });
  }
});

async function savePreset(page, name, bind = false) {
  await page.locator('#asrPresetChoice').click();
  await page.locator('#saveAsrPresetAs').click();
  await page.locator('#asrNewName').fill(name);
  await page.locator('#asrBind').setChecked(bind);
  await page.locator('#asrSaveApply').click();
  await expect(page.locator('#currentAsrPresetName')).toHaveText(name);
}

async function selectPreset(page, value) {
  await page.locator('#batchSource').selectOption(value);
  await expect(page.locator('#batchSourceNotice')).not.toHaveText('正在读取识别预设…');
}

async function interceptStart(page) {
  await page.evaluate(() => {
    window.MAWLauncher.startBackgroundTask = async (method, { settings }) => {
      window.batchSubmission = settings;
      return { ok: true, taskId: 'a'.repeat(32) };
    };
  });
}

test('batch preset uses its options without applying them to the single-file form or saving them', async ({ page }, info) => {
  await configure(page);
  await page.evaluate(() => {
    document.getElementById('gapSplit').value = '815';
    document.getElementById('testRun').checked = true;
    document.getElementById('generateSpectral').checked = true;
    document.getElementById('openaiPrompt').value = 'caption context';
    document.getElementById('language').value = 'en';
  });
  await savePreset(page, '访谈（预览）');
  await page.evaluate(() => {
    document.getElementById('gapSplit').value = '355';
    document.getElementById('testRun').checked = false;
    document.getElementById('generateSpectral').checked = false;
    document.getElementById('openaiPrompt').value = 'single';
    document.getElementById('language').value = '';
    document.getElementById('autoPostprocessEnabled').checked = true;
    document.getElementById('autoStepMatch').checked = true;
    document.getElementById('autoStepReplace').checked = true;
    document.getElementById('postprocessReplacements').value = 'old => new';
  });
  const single = () => page.evaluate(() => window.MAWLauncher.getTranscriptionPayload());
  const before = await single();
  await interceptStart(page);
  await add(page);
  await expect(page.locator('#batchOptions')).toContainText('自动识别');
  await selectPreset(page, '访谈（预览）');
  await expect(page.locator('#batchOptions')).toContainText('英语 · 仅前 2 分钟');
  await expect(page.locator('#batchOptions')).toContainText('频谱');
  await expect(page.locator('#batchPostprocessSummary')).toHaveText('固定替换');
  await expect(page.locator('#batchSource')).toHaveValue('访谈（预览）');
  await page.screenshot({ path: info.outputPath('batch-preset.png'), animations: 'disabled' });
  await page.locator('#batchMosp').uncheck();
  await expect(page.locator('#batchOptions')).not.toContainText('缩略图');
  await expect(page.locator('#batchOptions')).not.toContainText('频谱');
  await expect(page.locator('#workflowReadiness')).toHaveText('3 个文件 · 预设 · 访谈（预览） · SRT 字幕');
  await page.locator('#startBatch').click();
  await expect(page.locator('#batchSource')).toBeDisabled();
  const settings = await page.evaluate(() => window.batchSubmission);
  expect(settings).toMatchObject({
    batchSrtOnly: true, providerId: 'qwen', apiKey: 'test-key', testRun: true, gapSplit: '815',
    language: 'en', qwenAudioContext: 'caption context', generateSpectral: false, generateKeyframes: false,
    generateThumbnails: false, speakerColors: false, generateHtml: false,
  });
  expect(settings.autoPostprocess.steps.filter(step => step.enabled).map(step => step.id)).toEqual(['replace']);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'batch_done', cancelled: true }));
  await page.locator('#navTranscribe').click();
  expect(await single()).toEqual(before);
  await page.locator('#navBatch').click();
  await expect(page.locator('#batchSource')).toHaveValue('访谈（预览）');
  await selectPreset(page, '');
  await expect(page.locator('#batchOptions')).not.toContainText('仅前 2 分钟');
  await expect(page.locator('#batchOptions')).toContainText('自动识别');
});

test('batch bindings resolve the target provider key and endpoint, never reuse a different draft', async ({ page }) => {
  await configure(page);
  await savePreset(page, '基础', true);
  await page.evaluate(async () => {
    const api = window.MAWLauncher;
    const { options } = await api.callBackend('recognition_presets', { action: 'load', name: '基础' });
    const store = (name, binding) => api.callBackend('recognition_presets', { action: 'create', name, options, binding });
    await store('失效', { providerId: 'qwen', modelId: 'retired', custom: '' });
    await store('云端', { providerId: 'openai', modelId: 'custom-asr', custom: 'voice-model' });
    await store('离线', { providerId: 'local', modelId: 'firered-asr2-ctc-local', custom: '' });
    api.config.openaiBaseUrl = 'https://recognizer.invalid/v1';
    document.getElementById('openaiBaseUrl').value = 'https://draft.invalid/v1';
    api.config.providers.find(item => item.id === 'openai').apiKey = '';
  });
  await interceptStart(page);
  await add(page);
  await selectPreset(page, '失效');
  await expect(page.locator('#batchSourceNotice')).toContainText('绑定的模型不可用');
  await expect(page.locator('#startBatch')).toBeDisabled();
  await selectPreset(page, '云端');
  await expect(page.locator('#batchModel')).toHaveText('voice-model');
  await expect(page.locator('#batchKeyStatus')).toHaveText('未配置密钥');
  await expect(page.locator('#batchSourceNotice')).toContainText('OpenAI');
  await expect(page.locator('#startBatch')).toBeDisabled();
  await selectPreset(page, '离线');
  await expect(page.locator('#batchKeyStatus')).toBeHidden();
  await page.locator('#startBatch').click();
  expect(await page.evaluate(() => window.batchSubmission)).toMatchObject({
    providerId: 'local', modelId: 'firered-asr2-ctc-local', apiKey: '', openaiBaseUrl: '', openaiModel: '',
  });
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    api.onBackendEvent({ type: 'batch_done', cancelled: true });
    api.config.providers.find(item => item.id === 'openai').apiKey = 'fixture-other';
  });
  await selectPreset(page, '云端');
  await expect(page.locator('#batchKeyStatus')).toHaveText('密钥已配置');
  await expect(page.locator('.batch-shared-settings')).not.toContainText('fixture-other');
  await page.locator('#startBatch').click();
  expect(await page.evaluate(() => window.batchSubmission)).toMatchObject({
    providerId: 'openai', apiKey: 'fixture-other', openaiModel: 'voice-model',
    openaiBaseUrl: 'https://recognizer.invalid/v1',
  });
  await expect(page.locator('#provider')).toHaveValue('qwen');
  await expect(page.locator('#apiKey')).toHaveValue('test-key');
});

test('a stale batch preset load or deletion cannot start a different configuration', async ({ page }) => {
  await configure(page);
  await savePreset(page, '临时');
  await add(page);
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    const bridge = api.callBackend;
    api.callBackend = (method, payload) => method === 'recognition_presets' && payload.action === 'load'
      ? new Promise(resolve => { window.finishPreset = () => resolve({ ok: false }); }) : bridge(method, payload);
  });
  await page.locator('#batchSource').selectOption('临时');
  await expect(page.locator('#startBatch')).toBeDisabled();
  await selectPreset(page, '');
  await page.evaluate(() => window.finishPreset());
  await expect(page.locator('#startBatch')).toBeEnabled();
  await expect(page.locator('#batchSourceNotice')).toBeHidden();
  await page.locator('#batchSource').selectOption('临时');
  await page.locator('#navTranscribe').click();
  await page.evaluate(() => window.MAWLauncher.callBackend('recognition_presets', { action: 'delete', name: '临时' }));
  await page.locator('#navBatch').click();
  await expect(page.locator('#batchSourceNotice')).toContainText('无法读取所选预设');
  await expect(page.locator('#startBatch')).toBeDisabled();
  await selectPreset(page, '');
  await expect(page.locator('#startBatch')).toBeEnabled();
});

async function events(page, ...messages) {
  await page.evaluate(messages => messages.forEach(message => window.MAWLauncher.onBackendEvent(message)), messages);
}

async function batchRun(page) {
  await configure(page);
  await add(page);
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    window.opened = [];
    window.runs = [];
    const bridge = api.callBackend;
    api.callBackend = async (method, payload) => {
      if (method === 'start_batch_transcription') {
        window.runs.push(payload.items.map(item => item.id));
        return { ok: true, taskId: 'job-' + window.runs.length };
      }
      if (['open_file', 'open_containing_folder'].includes(method)) {
        window.opened.push([method, payload.path]);
        return { ok: true };
      }
      return bridge(method, payload);
    };
  });
  await page.locator('#startBatch').click();
  await events(page, { type: 'batch_started', taskId: 'job-1', total: 3 });
}

test('batch reports actual stages, keeps focus and rejects late progress after cancellation', async ({ page }, info) => {
  await batchRun(page);
  const active = page.locator('.batch-row').nth(1);
  const bar = active.locator('progress');
  await events(page,
    { type: 'batch_item', id: 'batch-1', taskId: 'child-1', status: 'done', srtPath: 'E:\\a.srt' },
    { type: 'batch_item', id: 'batch-2', taskId: 'job-1', status: 'running' });
  await expect(bar).not.toHaveAttribute('value');
  await page.locator('.batch-row').first().getByRole('button', { name: '打开文件夹' }).focus();
  const stage = { type: 'batch_item_stage', taskId: 'job-1', id: 'batch-2' };
  await events(page, { ...stage, stage: 'prepare' }, { ...stage, stage: 'queued' },
    { ...stage, stage: 'asr' }, { ...stage, stage: 'server' },
    { ...stage, stage: 'write', taskId: 'stale' },
    { type: 'batch_item', id: 'batch-2', taskId: 'other-child', batchTaskId: 'stale', status: 'failed' });
  await expect(bar).toHaveAttribute('max', '5');
  await expect(bar).toHaveAttribute('value', '3');
  await expect(active.locator('.batch-path')).toContainText('生成转写 · 3/5');
  await expect(page.locator('#status')).toContainText('第 2/3 个文件');
  await expect(page.locator('.batch-row').first().getByRole('button', { name: '打开文件夹' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('running.png'), animations: 'disabled' });
  await events(page,
    { type: 'batch_item_log', index: 1, message: 'one' },
    { type: 'batch_item_log', index: 1, message: 'two' });
  await active.locator('summary').click();
  await expect(active.locator('pre')).toHaveText('one\ntwo');
  await events(page, { ...stage, stage: 'waveform_skipped' }, { type: 'batch_done', taskId: 'stale', outcomes: [] });
  await expect(bar).toHaveAttribute('value', '4');
  await expect(active.locator('pre')).toBeVisible();
  await page.locator('#stopBatch').click();
  await expect(active.locator('.batch-status')).toHaveText('已取消');
  await events(page, { ...stage, stage: 'write' });
  await expect(bar).toHaveCount(0);
  await expect(page.locator('.batch-row.done')).toHaveCount(1);
  await expect(page.locator('.batch-row.cancelled')).toHaveCount(2);
});

test('batch retries just the failed file and keeps earlier deliveries and the right row index', async ({ page }, info) => {
  await batchRun(page);
  await events(page, { type: 'batch_done', taskId: 'job-1', status: 'partial', manifestPath: 'E:\\report.json',
    outcomes: [
      { id: 'batch-1', status: 'done', result: { srt_path: 'E:\\first.srt', project_path: 'E:\\first.mosp' } },
      { id: 'batch-2', status: 'partial', srtPath: 'E:\\second.srt', videoPath: 'E:\\second.mp4', jsonPath: 'E:\\second.mosp' },
      { id: 'batch-3', status: 'failed', error: 'fixture failure' },
    ] });
  const rows = page.locator('.batch-row');
  await expect(rows.nth(2).locator('details')).toContainText('fixture failure');
  await expect(page.locator('#status')).toContainText('成功 1 个，部分完成 1 个，失败 1 个');
  await rows.first().getByRole('button', { name: '打开字幕 · first.srt' }).click();
  await rows.first().getByRole('button', { name: '打开文件夹' }).click();
  await rows.nth(1).getByRole('button', { name: '打开烧录视频' }).click();
  await page.locator('#batchOpenReport').click();
  expect(await page.evaluate(() => window.opened)).toEqual([
    ['open_file', 'E:\\first.srt'], ['open_containing_folder', 'E:\\first.mosp'],
    ['open_file', 'E:\\second.mp4'], ['open_file', 'E:\\report.json'],
  ]);
  for (const width of [1040, 660, 500, 390, 320]) {
    await page.setViewportSize({ width, height: 960 });
    await page.emulateMedia({ colorScheme: width === 1040 || width === 390 ? 'dark' : 'light' });
    await page.screenshot({ path: info.outputPath('receipt-' + width + '.png'), animations: 'disabled' });
    const overflowing = await page.locator('#batchQueueCard').evaluate(node =>
      [...node.querySelectorAll('.batch-row, .batch-row-actions, .batch-toolbar, .batch-queue')]
        .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
    expect.soft(overflowing, String(width)).toEqual([]);
  }
  await page.locator('#batchRetryFailed').click();
  expect(await page.evaluate(() => window.runs)).toEqual([['batch-1', 'batch-2', 'batch-3'], ['batch-3']]);
  await events(page, { type: 'batch_started', taskId: 'job-2', total: 1 },
    { type: 'batch_item', index: 0, status: 'running' },
    { type: 'batch_item_stage', index: 0, stage: 'prepare', srtOnly: true, align: 'before_cache', postprocess: true },
    { type: 'batch_item_stage', index: 0, stage: 'align' });
  await expect(rows.last().locator('.batch-path')).toContainText('时间码对齐 · 4/6');
  await expect(page.locator('#status')).toContainText('第 1/1 个文件');
  await expect(page.locator('#workflowReadiness')).toContainText('1 个文件');
  await expect(page.locator('#status')).toContainText('播客-番外.m4a');
  await events(page, { type: 'batch_item_stage', index: 0, stage: 'write' });
  await expect(rows.last().locator('.batch-path')).toContainText('写入字幕 · 5/6');
  await events(page, { type: 'batch_item_stage', index: 0, stage: 'post' });
  await expect(rows.last().locator('progress')).toHaveAttribute('value', '6');
  await events(page, { type: 'batch_done', taskId: 'job-2', outcomes: [{ status: 'done', srtPath: 'E:\\third.srt' }] });
  await expect(rows.first().locator('.batch-path')).toContainText('first.srt');
  await expect(rows.nth(1)).toHaveClass(/partial/);
  await expect(rows.last().locator('.batch-path')).toContainText('third.srt');
  await expect(page.locator('#status')).toContainText('成功 1 个，失败 0 个');
  await expect(page.locator('#batchRetryFailed')).toBeHidden();
  await expect(page.locator('#batchOpenReport')).toBeHidden();
});

test('batch preflight failure preserves prior output and skipping completed files uses run-relative indices', async ({ page }) => {
  await batchRun(page);
  await events(page, { type: 'batch_done', status: 'cancelled', taskId: 'job-1', manifestPath: 'E:\\first-report.json',
    outcomes: [{ id: 'batch-1', status: 'done', srtPath: 'E:\\kept.srt' }, { id: 'batch-2', status: 'cancelled' }] });
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    const submit = api.startBackgroundTask;
    api.startBackgroundTask = async () => {
      api.startBackgroundTask = submit;
      return { ok: false, code: 'batch_items_invalid', error: 'invalid input' };
    };
  });
  await page.locator('#startBatch').click();
  await page.locator('#batchConfirmNo').click();
  await expect(page.locator('.batch-row.done .batch-path')).toContainText('kept.srt');
  await expect(page.locator('#batchOpenReport')).toBeVisible();
  await expect(page.locator('.batch-row.cancelled')).toHaveCount(2);
  await page.locator('#startBatch').click();
  await page.locator('#batchConfirmYes').click();
  expect(await page.evaluate(() => window.runs.at(-1))).toEqual(['batch-2', 'batch-3']);
  await events(page, { type: 'batchStarted', taskId: 'job-2', total: 2 });
  await expect(page.locator('#status')).toContainText('第 1/2 个文件');
  await expect(page.locator('#status')).toContainText('访谈-第二期.mp4');
  await events(page, { type: 'batchDone', taskId: 'job-2', code: 'background_batch_manifest_failed',
    outcomes: [{ index: 0, status: 'done', srtPath: 'E:\\second.srt' }, { index: 1, status: 'failed' }] });
  await expect(page.locator('.batch-row.done .batch-path').first()).toContainText('kept.srt');
  await expect(page.locator('.batch-row.done .batch-path').last()).toContainText('second.srt');
  await expect(page.locator('#batchOpenReport')).toBeHidden();
  await expect(page.locator('#status')).toContainText('报告');
});

test('batch progress follows a long queue without moving the page or an open log', async ({ page }) => {
  await configure(page);
  await add(page, Array.from({ length: 14 }, (_, i) => 'D:\\test\\clip-' + i + '.wav'));
  await page.evaluate(() => {
    window.MAWLauncher.startBackgroundTask = async () => ({ ok: true, taskId: 'long' });
  });
  await page.locator('#startBatch').click();
  const list = page.locator('#batchQueue');
  const scroll = () => list.evaluate(el => [el.scrollTop, el.closest('.page-scroll').scrollTop]);
  const [, outer] = await scroll();
  await events(page, { type: 'batch_started', taskId: 'long', total: 14 },
    { type: 'batch_item', index: 9, status: 'running' }, { type: 'batch_item_log', index: 9, message: 'recent event' });
  const [inner, unchanged] = await scroll();
  expect(inner).toBeGreaterThan(0);
  expect(unchanged).toBe(outer);
  await list.locator('summary').click();
  const [reading] = await scroll();
  await events(page, { type: 'batch_item', index: 9, status: 'done' },
    { type: 'batch_item', index: 13, status: 'running' });
  await expect(list.locator('details[open]')).toHaveCount(1);
  expect((await scroll())[0]).toBe(reading);
});

test('batch skips partial deliveries and does not submit a paid job for an empty subset', async ({ page }) => {
  await batchRun(page);
  await events(page, { type: 'batch_done', taskId: 'job-1', outcomes: [
    { status: 'partial', srtPath: 'E:\\partial.srt' }, { status: 'done' }, { status: 'done' },
  ] });
  await page.locator('#startBatch').click();
  await expect(page.locator('#batchConfirmMessage')).toContainText('部分完成');
  await page.locator('#batchConfirmYes').click();
  await expect(page.locator('#startBatch')).toBeVisible();
  await expect(page.locator('.batch-row.partial .batch-path')).toContainText('partial.srt');
  expect(await page.evaluate(() => window.runs)).toHaveLength(1);
});

test('batch offline preview stops the previous run and honours SRT-only output on restart', async ({ page }) => {
  await configure(page);
  await page.locator('#navBatch').click();
  await page.locator('#batchAddFiles').click();
  await expect(page.locator('.batch-row')).toHaveCount(3);
  await page.locator('#startBatch').click();
  await expect(page.locator('.batch-row.running progress')).toHaveAttribute('max', '5');
  await page.locator('#stopBatch').click();
  await expect(page.locator('.batch-row.cancelled')).toHaveCount(3);
  await page.locator('#batchMosp').uncheck();
  await page.locator('#startBatch').click();
  await expect(page.locator('.batch-row.running progress')).toHaveAttribute('max', '4');
  await expect(page.locator('.batch-row.done button.batch-path')).toHaveCount(3);
  await expect(page.locator('#batchOpenReport')).toBeVisible();
  await expect(page.locator('#batchRetryFailed')).toBeHidden();
  await expect(page.locator('.batch-row-actions .inline-link')).toHaveCount(0);
  await expect(page.locator('#status')).toContainText('成功 3 个');
});

test('batch receipts and settings fit when switching languages on small windows', async ({ page }, info) => {
  await batchRun(page);
  await events(page, { type: 'batch_done', taskId: 'job-1', manifestPath: 'E:\\receipt.json',
    outcomes: [
      { status: 'done', srtPath: 'E:\\result.srt', jsonPath: 'E:\\result.mosp' },
      { status: 'partial', videoPath: 'E:\\video.mp4', jsonPath: 'E:\\review.mosp' },
      { status: 'failed', error: 'long-error-'.repeat(12) },
    ] });
  await page.locator('.batch-row.failed summary').click();
  for (const lang of ['en', 'ja', 'zh-TW']) {
    await page.locator('#interfaceLanguage').selectOption(lang, { force: true });
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.locator('.batch-row.failed details')).toHaveAttribute('open');
    if (lang === 'en') await expect(page.locator('#status')).toContainText('1 partial');
    for (const width of [660, 390, 320]) {
      await page.setViewportSize({ width, height: 950 });
      const overflow = await page.locator('#pageBatch').evaluate(el =>
        [...el.querySelectorAll('.card, .batch-toolbar, .batch-queue, .batch-row, .batch-row-actions, .batch-summary, #batchFormats')]
          .filter(n => n.scrollWidth > n.clientWidth + 1).map(n => [n.id || n.className, n.scrollWidth - n.clientWidth]));
      expect.soft(overflow, lang + '/' + width).toEqual([]);
      expect.soft(await page.locator('#status').evaluate(el => el.scrollHeight - el.clientHeight),
        lang + '/' + width + ' footer').toBeLessThanOrEqual(1);
      if (lang === 'en' && width === 320) await page.screenshot({ path: info.outputPath('receipt-en-320.png'), animations: 'disabled' });
    }
  }
});

test('output formats support TXT alone and mixed batch media', async ({ page }, info) => {
  await configure(page);
  await page.locator('#dropZone').click();
  await expect(page.locator('#singleMosp')).toBeChecked();
  await expect(page.locator('#singleSrt')).toBeChecked();
  await page.locator('#singleMosp').uncheck();
  await page.locator('#singleSrt').uncheck();
  await expect(page.locator('#start')).toBeDisabled();
  await page.locator('#singleTxt').check();
  await expect(page.locator('#start')).toBeEnabled();
  const inspect = async mode => {
    const group = page.locator('#' + mode + 'Formats');
    await group.scrollIntoViewIfNeeded();
    const gaps = await group.evaluate(node => {
      const rect = el => el.getBoundingClientRect();
      const labels = Array.from(node.querySelectorAll(':scope > div > label'), rect);
      return [
        rect(node.querySelector('div')).top - rect(node.querySelector('legend')).bottom,
        ...labels.slice(1).map((b, i) => b.top === labels[i].top ? b.left - labels[i].right : b.top - labels[i].bottom),
        rect(node.querySelector('p')).top - rect(node.querySelector('div')).bottom,
      ];
    });
    await page.screenshot({ path: info.outputPath(mode + '-formats.png'), animations: 'disabled' });

    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  };
  const folder = page.getByRole('textbox', { name: '输出文件夹' });
  await expect(folder).toHaveValue('D:\\Demo\\_maw');
  await page.locator('#editOutputDirectory').click();
  await expect(folder).toHaveValue('D:\\Exports');
  await page.locator('#singleSrt').check();
  await expect(folder).toHaveValue('D:\\Exports');
  await page.locator('#singleSrt').uncheck();
  await inspect('single');
  await page.locator('#start').click();
  await expect(page.locator('#transcriptionResultFiles .result-file')).toHaveCount(1);
  await expect(page.locator('#transcriptionResultFiles')).toContainText('.txt');
  await expect(page.locator('#transcriptionResultFiles .result-file')).toHaveAttribute('data-title', /^D:\\Exports\\clip.*\.txt$/u);
  await expect(folder).toHaveValue('D:\\Exports');
  await expect(page.locator('#reviewTranscription')).toBeHidden();
  await add(page, [files[2]]);
  await expect(page.locator('#batchVideo')).toBeDisabled();
  await add(page, [files[0]]);
  await page.locator('#batchVideo').check();
  await page.locator('#batchMosp').uncheck();
  await page.locator('#batchSrt').uncheck();
  await expect(page.locator('#startBatch')).toBeDisabled();
  await page.locator('#batchTxt').check();
  await inspect('batch');
  await page.evaluate(() => {
    window.MAWLauncher.startBackgroundTask = async (_, payload) => {
      window.sentFormats = payload.settings.outputFormats;
      return { ok: true, taskId: 'a'.repeat(32) };
    };
  });
  await page.locator('#startBatch').click();
  expect(await page.evaluate(() => window.sentFormats)).toEqual(['video', 'txt']);
});

test('custom filenames follow selected outputs and keep separate batch templates', async ({ page }, info) => {
  await configure(page);
  await page.locator('#dropZone').click();
  const names = page.locator('#singleNames');
  await expect(names).toBeHidden();
  await page.locator('#singleNamesToggle').click();
  const visible = names.locator('input:visible');
  await expect(visible).toHaveCount(2);
  const stem = await page.locator('#singleName-srt').inputValue();
  expect(stem).toMatch(/^clip(?!.*\.srt$)/u);
  await expect(page.locator('#singleName-mosp')).toHaveValue(stem);
  await page.locator('#singleVideo').check();
  await page.locator('#singleTxt').check();
  await expect(page.locator('#singleName-video')).toHaveValue(stem + '.rendered');
  await expect(visible).toHaveCount(4);
  await page.locator('#singleName-srt').fill('../invalid');
  await expect(page.locator('#start')).toBeDisabled();
  await page.locator('#singleSrt').uncheck();
  await expect(visible).toHaveCount(3);
  await expect(page.locator('#start')).toBeEnabled();
  await page.locator('#singleSrt').check();
  await expect(page.locator('#singleName-srt')).toHaveValue('../invalid');
  await page.locator('#singleFormats').getByText('恢复默认').click();
  await expect(page.locator('#singleName-srt')).toHaveValue(stem);
  for (const [key, value] of Object.entries({mosp: '访谈工程', srt: '访谈字幕.SRT', video: '访谈成片', txt: '访谈文稿'})) {
    await page.locator('#singleName-' + key).fill(value);
  }
  await expect(page.locator('#singleName-srt')).toHaveValue('访谈字幕');
  async function inspect(mode) {
    const panel = page.locator('#' + mode + 'Formats');
    await panel.scrollIntoViewIfNeeded();
    const metrics = await panel.evaluate(node => {
      const rect = selector => node.querySelector(selector).getBoundingClientRect();
      const [a, b, c, d] = Array.from(node.querySelectorAll('.output-names-grid label'), el => el.getBoundingClientRect());
      return [rect('.names-toggle').left - rect('div > label:nth-of-type(4)').right,
        a.top - rect('.names-toggle').bottom, b.left - a.right, c.top - a.bottom, d.left - c.right];
    });
    expect(Math.min(...metrics)).toBeGreaterThanOrEqual(8);
    await panel.screenshot({path: info.outputPath(mode + '-names.png'), animations: 'disabled'});
  }
  await inspect('single');
  await page.locator('#singleNamesToggle').click();
  await page.locator('#start').click();
  const files = page.locator('#transcriptionResultFiles');
  for (const name of ['访谈工程.mosp', '访谈字幕.srt', '访谈成片.mp4', '访谈文稿.txt']) {
    await expect(files).toContainText(name);
  }
  await add(page, ['D:\\Demo\\first.mp4', 'D:\\Demo\\second.mp4']);
  await page.locator('#batchNamesToggle').click();
  await expect(page.locator('#batchName-srt')).toHaveValue('{name}');
  await page.locator('#batchTxt').check();
  await page.locator('#batchVideo').check();
  await page.locator('#batchName-txt').fill('{name}-文稿');
  await inspect('batch');
  await page.setViewportSize({ width: 390, height: 860 });
  await expect(page.locator('#batchNames input:visible')).toHaveCount(4);
  const compact = await page.locator('#batchNames').evaluate(panel => ({
    overflow: panel.scrollWidth - panel.clientWidth,
    rows: new Set(Array.from(panel.querySelectorAll('input'), el => el.getBoundingClientRect().top)).size,
  }));
  expect(compact).toEqual({ overflow: 0, rows: 2 });
  await page.locator('#batchFormats').screenshot({ path: info.outputPath('narrow-names.png'), animations: 'disabled' });
  await page.locator('#batchMosp').uncheck();
  await page.locator('#batchSrt').uncheck();
  await page.locator('#batchVideo').uncheck();
  await expect(page.locator('#batchNames input:visible')).toHaveCount(1);
  await page.evaluate(() => {
    window.MAWLauncher.startBackgroundTask = async (_, payload) => {
      window.sentNames = payload.settings.outputNames;
      return { ok: true, taskId: 'a'.repeat(32) };
    };
  });
  await page.locator('#startBatch').click();
  expect(await page.evaluate(() => window.sentNames)).toEqual({txt: '{name}-文稿'});
});
