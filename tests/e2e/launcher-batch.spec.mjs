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
  await expect(page.locator('#batchSrtOnly')).toBeDisabled();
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
  await expect(page.locator('.batch-file-name')).toHaveText('clip.mp4');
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
          box('.batch-srt-only').top - box('.batch-summary').bottom,
          box('#batchQueue').top - box('.batch-toolbar').bottom,
          box('#batchDropZone').top - box('#batchQueue').bottom,
          box('.batch-shared-settings').top - box('#batchQueueCard').bottom,
          box('#batchManuscriptNotice').top - box('.batch-srt-only').bottom],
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
  await page.locator('#batchSrtOnly').check();
  await expect(page.locator('#batchOptions')).not.toContainText('缩略图');
  await expect(page.locator('#batchOptions')).not.toContainText('频谱');
  await expect(page.locator('#workflowReadiness')).toHaveText('3 个文件 · 预设 · 访谈（预览） · 只生成字幕');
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
