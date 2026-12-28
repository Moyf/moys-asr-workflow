import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { test, expect } from '@playwright/test';
import { disableLauncherStartupCard } from './launcher-ready.mjs';

test.beforeEach(async ({ page }) => disableLauncherStartupCard(page));

async function openScriptMode(page) {
  await page.goto(launcherFixtureUrl());
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxScriptAlignmentTab').click();
}

test('standalone script tool is before take review and leaves existing subtitle timestamp modes intact', async ({ page }) => {
  await openScriptMode(page);
  await expect(page.locator('#toolboxScriptAlignmentTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#toolboxUtilityMediaDropZone')).toBeVisible();
  const utilityTabs = await page.locator('#toolboxToolNav [data-tool]').evaluateAll(items => items.map(item => item.dataset.tool).filter(tool => ['scriptAlignment', 'burnSubtitle', 'alignment', 'extractAudio', 'waveform'].includes(tool)));
  expect(utilityTabs).toEqual(['scriptAlignment', 'burnSubtitle', 'alignment', 'extractAudio', 'waveform']);
  const postprocessTabs = await page.locator('#toolboxToolNav [data-tool]').evaluateAll(items => [...new Set(items.map(item => item.dataset.tool).filter(tool => ['match', 'replace', 'ocr', 'timestamps', 'llm'].includes(tool)))]);
  expect(postprocessTabs).toEqual(['match', 'replace', 'ocr', 'timestamps', 'llm']);
  await expect(page.locator('#toolboxMatchTab')).toHaveText('文稿修正');
  await expect(page.locator('#toolboxScriptAlignmentTab')).toHaveText('文稿匹配');
  await page.screenshot({ path: test.info().outputPath('media-tool-navigation.png') });
  await expect(page.locator('#toolboxInputDropZone')).toBeHidden();
  await expect(page.locator('#toolboxOutputField')).toBeHidden();
  await expect(page.locator('#toolboxTimestampScriptInputs')).toBeVisible();
  await expect(page.locator('#toolboxScriptAlignmentModel option')).toHaveCount(1);
  await expect(page.locator('#toolboxScriptAlignmentModel')).toHaveValue('qwen3-forced-aligner-0.6b');
  await expect(page.locator('#runScriptAlignment')).toBeDisabled();
  await expect(page.locator('#checkScriptAlignment')).toBeEnabled();
  await expect(page.locator('#toolHeading + .toolbox-panel-hint')).toHaveText('按稿定位，不做语音识别');
  await expect(page.locator('#toolHeading + .toolbox-panel-hint')).toHaveAttribute('data-title', /不识别实际说了什么/);
  await page.locator('#toolboxTimestampsTab').click();
  await expect(page.locator('#toolboxInputDropZone')).toBeVisible();
  await expect(page.locator('#toolboxTimestampScriptInputs')).toBeHidden();
  await expect(page.locator('#toolboxTimestampModel option')).toHaveCount(2);
  expect(await page.locator('#toolboxTimestampMode option').evaluateAll((items) => items.map((item) => item.value))).toEqual(['fill', 'generate']);
  await page.locator('#toolboxTimestampMode').selectOption('generate');
  await page.locator('#toolboxTimestampModel').selectOption('firered-asr2-ctc');
  await page.locator('#toolboxScriptAlignmentTab').click();
  await expect(page.locator('#toolboxScriptAlignmentModel')).toHaveValue('qwen3-forced-aligner-0.6b');
  await page.locator('#toolboxTimestampsTab').click();
  await expect(page.locator('#toolboxTimestampMode')).toHaveValue('generate');
  await expect(page.locator('#toolboxTimestampModel')).toHaveValue('firered-asr2-ctc');
});

test('script mode sends script and media without a source project, displays artifacts and warnings', async ({ page }) => {
  await openScriptMode(page);
  await page.evaluate(() => {
    document.getElementById('jsonPath').value = '/tmp/previous.mosp';
    window.MAWLauncher.config.alignmentModels[0].installed = true;
    window.MAWLauncher.config.alignmentModels[0].runtimeAvailable = true;
    document.getElementById('toolboxScriptAlignmentModel').dispatchEvent(new Event('change'));
    const original = window.MAWLauncher.callBackend;
    window.scriptAlignmentComparisons = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'open_compare_tool') {
        window.scriptAlignmentComparisons.push(payload.paths);
        return { ok: true };
      }
      if (method === 'run_fixed_process') return { ok: true, projectPath: '/tmp/script.script-aligned.reviewed.mosp' };
      if (method !== 'run_timestamp_alignment') return original(method, payload);
      window.scriptAlignmentPayload = payload;
      // A non-subtitle path in the bridge's source field cannot be a comparison input.
      return { ok: true, sourceSrtPath: payload.scriptPath, projectPath: '/tmp/script.script-aligned.mosp', srtPath: '/tmp/script.script-aligned.srt', warnings: ['请听审录音'], report: { strategy: 'manual_anchors', scriptLines: 12, chunks: 2, durationMs: 10000, audioTrack: 1 } };
    };
  });
  await page.locator('#toolboxUtilityMediaPath').fill('/tmp/audio.wav');
  await page.locator('#toolboxTimestampScriptPath').fill('/tmp/script.txt');
  await page.locator('#toolboxTimestampAudioTrack').fill('1');
  await page.locator('#toolboxTimestampOutputDirectory').fill('/tmp/output');
  await page.locator('#runScriptAlignment').click();
  await expect(page.locator('#toolboxResult')).toContainText('请听审录音');
  expect(await page.evaluate(() => window.scriptAlignmentPayload)).toMatchObject({
    alignmentMode: 'script', scriptPath: '/tmp/script.txt', mediaPath: '/tmp/audio.wav',
    silenceMs: '500', silenceDb: '-35', language: 'zh',
    audioTrack: '1', outputDirectory: '/tmp/output',
  });
  expect(await page.evaluate(() => window.scriptAlignmentPayload.projectPath)).toBeUndefined();
  await expect(page.locator('#jsonPath')).toHaveValue('/tmp/script.script-aligned.mosp');
  await expect(page.locator('#srtPath')).toHaveValue('/tmp/script.script-aligned.srt');
  await expect(page.locator('#toolboxResult')).toContainText('人工锚点 · 12 行 · 2 个块');
  await page.locator('#toolboxTimestampsTab').click();
  await expect(page.locator('#toolboxResult')).toBeHidden();
  await page.getByRole('button', { name: '时间码对比' }).click();
  await expect.poll(() => page.evaluate(() => window.scriptAlignmentComparisons)).toEqual([
    ['/tmp/script.script-aligned.mosp'],
  ]);
  await expect(page.locator('#toolboxChainOriginal')).toHaveCount(0);
  await page.locator('#toolboxScriptAlignmentTab').click();
  await expect(page.locator('#toolboxResult')).toContainText('人工锚点 · 12 行 · 2 个块');
  await page.locator('#toolboxReplaceTab').click();
  await page.locator('#postprocessReplacements').fill('old => new');
  await page.locator('#runFixedProcess').click();
  await expect(page.locator('#toolboxInputPath')).toHaveValue('/tmp/script.script-aligned.reviewed.mosp');
  await expect(page.locator('#toolboxChainOriginal button')).toHaveAttribute('data-artifact-path', '/tmp/script.script-aligned.mosp');
  await page.getByRole('button', { name: '转写对比' }).click();
  await expect.poll(() => page.evaluate(() => window.scriptAlignmentComparisons.at(-1))).toEqual([
    '/tmp/script.script-aligned.mosp', '/tmp/script.script-aligned.reviewed.mosp',
  ]);
});

test('both alignment tools accept pasted manuscripts and keep their file inputs', async ({ page }, testInfo) => {
  await openScriptMode(page);
  await page.evaluate(() => {
    const model = window.MAWLauncher.config.alignmentModels[0];
    model.installed = model.runtimeAvailable = true;
    document.getElementById('toolboxScriptAlignmentModel').dispatchEvent(new Event('change'));
    const original = window.MAWLauncher.callBackend;
    window.inlineCalls = {};
    window.MAWLauncher.callBackend = async (method, payload) => {
      const report = { strategy: 'single', scriptLines: 2, chunks: 1 };
      if (method === 'check_script_alignment') {
        window.inlineCalls[method] = payload;
        return { ok: true, report };
      }
      if (method === 'run_timestamp_alignment') {
        window.inlineCalls[method] = payload;
        return { ok: true, projectPath: '/tmp/generated.mosp', report };
      }
      if (method === 'start_recording_review') {
        window.inlineCalls[method] = payload;
        return { ok: true, status: 'running' };
      }
      if (method === 'recording_review_status') return { ok: true, status: 'ready', projectPath: '/tmp/raw.mosp', mediaPath: '/tmp/audio.wav' };
      if (method === 'start_alignment_server') {
        window.inlineCalls[method] = payload;
        return { ok: true, url: 'http://127.0.0.1:8260/' };
      }
      if (method === 'open_url') return { ok: true };
      return original(method, payload);
    };
  });
  await page.locator('#toolboxUtilityMediaPath').fill('/tmp/audio.wav');
  const draft = '文稿第一行。\n文稿第二行！';
  const timestamps = 'toolboxTimestampScript';
  const recording = 'toolboxAlignmentScript';

  async function switchToText(prefix) {
    await expect(page.locator(`#${prefix}ModeFile`)).toHaveAttribute('aria-pressed', 'true');
    await page.locator(`#${prefix}Path`).fill('/tmp/old.md');
    await page.locator(`#${prefix}ModeText`).click();
    await expect(page.locator(`#${prefix}ModeText`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(`#${prefix}Path`)).toBeHidden();
    await page.locator(`#${prefix}Text`).fill(draft);
    const spacing = await page.locator(`#${prefix}Text`).evaluate(node => {
      const choices = node.closest('.manuscript-source').querySelector('.choices');
      return node.getBoundingClientRect().top - choices.getBoundingClientRect().bottom;
    });
    expect(spacing).toBeGreaterThanOrEqual(8);
    console.log(`${prefix} switch → textarea: ${spacing}px`);
    await page.locator(`#${prefix}Text`).locator('xpath=ancestor::div[contains(@class, "manuscript-source")]').screenshot({
      path: testInfo.outputPath(`${prefix}.png`),
    });
    await page.locator(`#${prefix}ModeFile`).click();
    await expect(page.locator(`#${prefix}Path`)).toHaveValue('/tmp/old.md');
    await page.locator(`#${prefix}ModeText`).click();
    await expect(page.locator(`#${prefix}Text`)).toHaveValue(draft);
  }

  await switchToText(timestamps);
  await page.locator('#checkScriptAlignment').click();
  await expect(page.locator('#toolboxTimestampCheckResult')).toBeVisible();
  await page.locator(`#${timestamps}ModeFile`).click();
  await expect(page.locator('#toolboxTimestampCheckResult')).toBeHidden();
  await page.locator(`#${timestamps}ModeText`).click();
  await page.locator('#runScriptAlignment').click();
  await expect(page.locator('#jsonPath')).toHaveValue('/tmp/generated.mosp');
  await page.locator('#toolboxAlignmentTab').click();
  await switchToText(recording);
  await expect(page.locator('#toolboxAlignmentScriptName')).toBeHidden();
  // 默认关闭也必须显式发给后端，避免后端的兼容默认值误标静音。
  await expect(page.locator('#toolboxAlignmentAutoSilence')).not.toBeChecked();
  await expect(page.locator('#toolboxAlignmentGapParameters')).toBeHidden();
  await page.locator('[data-recording-mode="recording"]').click();
  await page.locator('#runToolboxAlignment').click();
  await expect(page.locator('#toolboxResultText')).toContainText('口播对齐 Server 已启动');
  const calls = await page.evaluate(() => window.inlineCalls);
  for (const method of ['check_script_alignment', 'run_timestamp_alignment', 'start_recording_review', 'start_alignment_server']) {
    expect(calls[method]).toMatchObject({ scriptText: draft });
    expect(calls[method]).not.toHaveProperty('scriptPath');
  }
  expect(calls.start_alignment_server.projectPath).toBe('/tmp/raw.mosp');
  expect(calls.start_alignment_server.autoMarkSilence).toBe(false);
  expect(calls.start_alignment_server).not.toHaveProperty('gapRemove');

  await page.locator('#toolboxAlignmentAutoSilence').check();
  await expect(page.locator('#toolboxAlignmentGapParameters')).toBeVisible();
  await page.locator('#runToolboxAlignment').click();
  await expect.poll(() => page.evaluate(() => window.inlineCalls.start_alignment_server?.autoMarkSilence)).toBe(true);
  expect(await page.evaluate(() => window.inlineCalls.start_alignment_server.gapRemove)).toBeTruthy();
});

test('input check needs no model, keeps current project and invalidates on input changes', async ({ page }) => {
  await openScriptMode(page);
  await page.evaluate(() => {
    document.getElementById('jsonPath').value = '/tmp/existing.mosp';
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (['run_timestamp_alignment', 'start_alignment_server'].includes(method)) {
        window.unexpectedAlignmentRequest = method;
        return { ok: false };
      }
      if (method !== 'check_script_alignment') return original(method, payload);
      window.scriptCheckPayload = payload;
      return { ok: true, report: { strategy: 'single', scriptLines: 2, chunks: 1, durationMs: 10000, audioTrack: 0 } };
    };
  });
  await page.locator('#toolboxUtilityMediaPath').fill('/tmp/audio.wav');
  await page.locator('#toolboxTimestampScriptPath').fill('/tmp/script.txt');
  await page.locator('#checkScriptAlignment').click();
  await expect(page.locator('#toolboxTimestampCheckResult')).toContainText('输入与分块检查通过，请继续生成并听审。');
  expect(await page.evaluate(() => window.unexpectedAlignmentRequest)).toBeUndefined();
  await expect(page.locator('#toolboxTimestampCheckResult')).toContainText('整段对齐 · 2 行 · 1 个块');
  await expect(page.locator('#jsonPath')).toHaveValue('/tmp/existing.mosp');
  expect(await page.evaluate(() => window.scriptCheckPayload.projectPath)).toBeUndefined();
  expect(await page.locator('#toolboxTimestampCheckResult').evaluate((result) => result.getBoundingClientRect().top - result.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await page.locator('#toolboxTimestampCheckResult').scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('input-check.png') });
  await page.locator('#toolboxTimestampAudioTrack').fill('1');
  await expect(page.locator('#toolboxTimestampCheckResult')).toBeHidden();
  await page.locator('#checkScriptAlignment').click();
  await expect(page.locator('#toolboxTimestampCheckResult')).toBeVisible();
  await page.locator('#pickToolboxUtilityMedia').click();
  await expect(page.locator('#toolboxTimestampCheckResult')).toBeHidden();
});

test('script controls have measured spacing and bilingual labels', async ({ page }) => {
  await openScriptMode(page);
  const spacing = await page.locator('#toolboxTimestampScriptInputs').evaluate((group) => {
    const anchors = group.querySelector('#toolboxTimestampAnchorsPath').closest('.field');
    const hint = group.querySelector('.toolbox-settings-hint');
    return {
      groupGap: group.getBoundingClientRect().top - group.previousElementSibling.getBoundingClientRect().bottom,
      hintMargin: parseFloat(getComputedStyle(hint).marginTop),
      hintGap: hint.getBoundingClientRect().top - anchors.getBoundingClientRect().bottom,
      anchorsGap: anchors.getBoundingClientRect().top - anchors.previousElementSibling.getBoundingClientRect().bottom,
      controlsGap: group.querySelectorAll('.toolbox-grid')[1].getBoundingClientRect().top - group.querySelectorAll('.toolbox-grid')[0].getBoundingClientRect().bottom,
      outputGap: group.querySelector('#toolboxTimestampOutputDirectory').closest('.field').getBoundingClientRect().top - anchors.getBoundingClientRect().bottom,
      checkGap: group.querySelector('.script-alignment-check-actions').getBoundingClientRect().top - hint.getBoundingClientRect().bottom,
    };
  });
  for (const gap of Object.values(spacing)) expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#toolboxTimestampScriptInputs').screenshot({ path: test.info().outputPath('script-controls.png') });
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(page.locator('#toolboxScriptAlignmentTab')).toHaveText('Script matching');
  await expect(page.locator('#toolboxMatchTab')).toHaveText('Script correction');
  await expect(page.locator('#runScriptMatch')).toHaveText('Correct subtitles from script');
  await expect(page.locator('#runScriptAlignment')).toHaveText('Generate subtitles');
  await expect(page.locator('#toolboxTimestampScriptInputs h3')).toHaveText('Script-driven alignment');
});

test('script matching guidance is bilingual, spaced and opens the standalone tool settings', async ({ page }) => {
  await page.goto(launcherFixtureUrl());
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxMatchTab').click();
  await page.locator('#toolboxInputPath').fill('/tmp/existing.mosp');
  await page.locator('#postprocessScriptPath').fill('/tmp/corrected.txt');
  const guidance = page.locator('#toolboxScriptAlignmentGuidance');
  await expect(guidance).toContainText('只有录音和文稿？试试');
  await expect(guidance).toHaveRole('note');
  const spaceAbove = await guidance.evaluate((note) =>
    note.getBoundingClientRect().top - document.getElementById('toolboxInputDropZone').getBoundingClientRect().bottom);
  expect(spaceAbove).toBeGreaterThanOrEqual(8);
  const linkGap = await guidance.evaluate((note) => {
    const label = note.querySelector('span').getBoundingClientRect();
    const link = note.querySelector('button').getBoundingClientRect();
    return Math.max(link.left - label.right, link.top - label.bottom);
  });
  expect(linkGap).toBeGreaterThanOrEqual(8);
  const hint = page.locator('#toolHeading + .toolbox-panel-hint');
  await expect(hint).toHaveText('按稿修正，保留时间码');
  await expect(hint).toHaveAttribute('data-title', '文稿文字会替换字幕文字；原字幕时间保持不变。');
  const gap = await guidance.evaluate((element) => element.nextElementSibling.getBoundingClientRect().top - element.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  console.log(`Script guidance bottom spacing: ${gap}px`);
  await page.locator('#toolboxMatchPanel').screenshot({ path: test.info().outputPath('script-matching-guidance.png') });
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(guidance).toContainText('Have only audio and a manuscript? Try');
  await expect(hint).toHaveText('Correct text while keeping timing');
  await expect(page.locator('#openScriptAlignmentTool')).toHaveText('Media tools / Script matching');
  await page.locator('#openScriptAlignmentTool').click();
  await expect(page.locator('#toolboxScriptAlignmentTab')).toBeFocused();
  await expect(page.locator('#toolboxInputDropZone')).toBeHidden();
  await expect(page.locator('#toolboxUtilityMediaDropZone')).toBeVisible();
  await page.locator('#toolboxPanel .toolbox-content').evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: test.info().outputPath('standalone-script-alignment.png') });
  await page.locator('#openScriptAlignmentModelSettings').click();
  await expect(page.locator('#settingsModelsTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#localAlignmentModelList [data-model-id="qwen3-forced-aligner-0.6b"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxMatchTab').click();
  await expect(page.locator('#toolboxInputPath')).toHaveValue('/tmp/existing.mosp');
  await expect(page.locator('#postprocessScriptPath')).toHaveValue('/tmp/corrected.txt');
});

test('review only treats media as chosen after a pick or direct input, not after extraction', async ({ page }) => {
  await openScriptMode(page);
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.mediaChoices = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'probe_audio_tracks') return { ok: true, tracks: [{ audioIndex: 0 }] };
      if (method === 'run_extract_audio') return { ok: true, mediaPath: '/tmp/extracted.wav' };
      if (method === 'start_alignment_server') {
        window.mediaChoices.push([payload.mediaPath, payload.mediaPathAuto]);
        return { ok: true, url: 'http://127.0.0.1:8260/' };
      }
      if (method === 'open_url') return { ok: true };
      return original(method, payload);
    };
  });
  await page.locator('#toolboxExtractAudioTab').click();
  await page.locator('#toolboxUtilityMediaPath').fill('/tmp/first.mp4');
  await expect(page.locator('#toolboxAudioTrack option[value="0"]')).toHaveCount(1);
  await page.locator('#runExtractAudio').click();
  await expect(page.locator('#toolboxUtilityMediaPath')).toHaveValue('/tmp/extracted.wav');
  await page.locator('#toolboxAlignmentTab').click();
  await page.locator('#toolboxRecordingInputMode').selectOption('project');
  const originalField = page.locator('#toolboxAlignmentInputs #toolboxUtilityMediaDropZone');
  await expect(originalField.locator('label')).toContainText('媒体覆盖');
  const gaps = await originalField.evaluate(el => [
    el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom,
    el.nextElementSibling.getBoundingClientRect().top - el.getBoundingClientRect().bottom,
  ]);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  console.log('Alignment media spacing', gaps);
  await page.locator('#toolboxAlignmentInputs').screenshot({ path: test.info().outputPath('original-media.png') });
  await page.locator('#toolboxAlignmentProjectPath').fill('/tmp/original.mosp');
  await page.locator('#toolboxAlignmentScriptPath').fill('/tmp/script.txt');
  await page.locator('#runToolboxAlignment').click();
  await expect.poll(() => page.evaluate(() => window.mediaChoices)).toEqual([['/tmp/extracted.wav', true]]);
  await page.locator('#toolboxUtilityMediaPath').fill('/tmp/original.wav');
  await page.locator('#runToolboxAlignment').click();
  await expect.poll(() => page.evaluate(() => window.mediaChoices.at(-1))).toEqual(['/tmp/original.wav', false]);
  await page.locator('#toolboxRecordingInputMode').selectOption('recording');
  await expect(originalField.locator('label')).toHaveText('媒体文件');
  await page.locator('#toolboxExtractAudioTab').click();
  await expect(page.locator('#toolboxUtilitiesView > #toolboxUtilityMediaDropZone')).toBeVisible();
});
