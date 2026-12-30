import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard, openLauncherStorageFixture } from './launcher-ready.mjs';

const productionUrl = new URL('../../web/launcher/index.html', import.meta.url).href;
test.beforeEach(async ({ page }) => disableLauncherStartupCard(page));

async function open(page) {
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher?.rememberRecentProject);
}
async function openProduction(page) {
  await page.goto(productionUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
}
async function toolbox(page, id) {
  const ai = await page.locator(`#${id}`).getAttribute('data-operation');
  await page.locator(ai ? '#navAI' : '#navToolbox').click();
  await page.locator(`#${id}`).click();
}
async function setFixtureKey(page) {
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
}

test('production toolbox availability toggles once and re-pin does not re-enable execution', async ({ page }) => {
  await openProduction(page);
  await toolbox(page, 'toolboxReplaceTab');
  await page.locator('#postprocessReplacements').fill('old => new');
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoStepReplace').check();
  await page.locator('#postprocessSheetDone').click();

  await toolbox(page, 'toolboxReplaceTab');
  const pin = page.locator('#toolboxAutoAvailable');
  const bookmark = page.locator('#toolboxReplaceTab .step-bookmark');
  await expect(pin).toBeChecked();
  await expect(bookmark).toBeVisible();
  const mark = () => pin.evaluate(input => getComputedStyle(input.parentElement, '::after').clipPath);
  const filled = await mark();
  expect(filled).toMatch(/^polygon/);
  await pin.click();
  await expect(pin).not.toBeChecked();
  await expect(bookmark).toBeHidden();
  expect(await mark()).toMatch(/^polygon/);
  expect(await mark()).not.toBe(filled);
  await page.locator('#navTranscribe').click();
  const step = page.locator('[data-auto-step-row="replace"]');
  await expect(step).toBeHidden();
  await toolbox(page, 'toolboxReplaceTab');
  await pin.click();
  await expect(pin).toBeChecked();
  await expect(bookmark).toBeVisible();
  expect(await mark()).toBe(filled);
  await page.locator('#navTranscribe').click();
  await expect(step).toBeVisible();
  await expect(page.locator('#autoStepReplace')).not.toBeChecked();
});

test('production model sheets and preset dialog dismiss on a click outside but not a drag', async ({ page }) => {
  await openProduction(page);
  const openSheet = page.locator('#asrConfigure');
  await openSheet.click();
  const sheet = page.locator('#asrModelSheet');
  await expect(sheet).toBeVisible();
  const title = await sheet.locator('h2').first().boundingBox();
  const outside = page.viewportSize().width - 5;
  await page.mouse.move(title.x + 5, title.y + 4);
  await page.mouse.down();
  await page.mouse.move(outside, 8, { steps: 5 });
  await page.mouse.up();
  await expect(sheet).toBeVisible();
  await page.mouse.click(outside, 8);
  await expect(sheet).toBeHidden();
  await expect(openSheet).toBeFocused();

  const choice = page.locator('#asrPresetChoice');
  await choice.click();
  await page.locator('#saveAsrPresetAs').click();
  const save = page.locator('#asrSaveDialog');
  await expect(save).toBeVisible();
  await page.locator('#asrNewName').fill('未提交的预设');
  await page.locator('#asrNewDescription').fill('未提交的描述');
  await page.mouse.click(5, 5);
  await expect(save).toBeHidden();
  await expect(choice).toBeFocused();
  await choice.click();
  await page.locator('#saveAsrPresetAs').click();
  await expect(page.locator('#asrNewName')).toHaveValue('未提交的预设');
  await expect(page.locator('#asrNewDescription')).toHaveValue('未提交的描述');
  await page.locator('#asrSaveCancel').click();
  await expect(page.locator('#asrNewName')).toHaveValue('');

  await page.locator('#navAI').click();
  const settings = page.locator('#openLlmSettings');
  await settings.click();
  const drawer = page.locator('#asrApiSheet');
  await expect(drawer).toBeVisible();
  await page.mouse.click(outside, 8);
  await expect(drawer).toBeHidden();
  await expect(settings).toBeFocused();
});

test('production AI and Toolbox remember separate selections and keep keyboard focus in the current directory', async ({ page }) => {
  await openProduction(page);
  const tabs = page.locator('#toolboxToolNav .toolbox-tab:visible');
  const ai = page.locator('#navAI');
  await toolbox(page, 'toolboxTimestampsTab');
  await expect(tabs).toHaveCount(10);
  await page.locator('#toolboxTimestampsTab').press('ArrowDown');
  await expect(page.locator('#toolboxScriptAlignmentTab')).toBeFocused();
  await ai.click();
  await expect(ai).toHaveText('AI');
  await expect(ai.locator('svg path')).toHaveCount(2);
  await expect(tabs).toHaveCount(6);
  await expect(page.locator('#toolboxProofreadTab')).toHaveAttribute('aria-selected', 'true');
  const hint = page.locator('#toolHeading + .toolbox-panel-hint');
  await expect(page.locator('#toolHeading')).toHaveText('AI 校对');
  await expect(hint).toHaveText('修正错漏，保留分段和时间码');
  await expect(page.locator('#toolboxLlmPanel > .toolbox-panel-hint')).toHaveCount(0);
  await expect(page.locator('#openTranscriptCompare')).toBeHidden();
  await page.locator('#toolboxProofreadTab').press('Home');
  await expect(page.locator('#toolboxComboTab')).toBeFocused();
  await page.locator('#toolboxComboTab').press('ArrowUp');
  await expect(page.locator('#toolboxCustomTab')).toBeFocused();
  await page.locator('#postprocessPrompt').fill('Keep this draft');
  await page.setViewportSize({ width: 390, height: 840 });
  await page.locator('#navToolbox').click();
  await expect(page.locator('#toolboxScriptAlignmentTab')).toHaveAttribute('aria-selected', 'true');
  await expect(hint).toHaveText('按稿定位，不做语音识别');
  await expect(page.locator('#toolboxScriptAlignmentTab')).toBeInViewport({ ratio: 0.99 });
  await expect(page.locator('#openTranscriptCompare')).toBeVisible();
  await ai.click();
  await expect(page.locator('#toolboxCustomTab')).toBeInViewport({ ratio: 0.99 });
  await expect(hint).toHaveText('按自定义提示词处理字幕');
  await page.locator('#openLlmSettings').click();
  const drawer = page.locator('#asrApiSheet');
  await expect(drawer).toHaveAccessibleName('AI 模型');
  await expect(drawer.locator('#llmProvider')).toBeFocused();
  await expect(page.locator('#pageSettings')).toBeHidden();
  await expect.poll(() => drawer.evaluate(el => Math.round(el.getBoundingClientRect().left))).toBe(0);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(page.locator('#openLlmSettings')).toBeFocused();
  await expect(page.locator('#appNav [aria-current=page]')).toHaveId('navAI');
  await expect(page.locator('#toolboxCustomTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#postprocessPrompt')).toHaveValue('Keep this draft');
});

test('production subtitle selector shares files, disambiguates duplicate names and leaves media inputs alone', async ({ page }, info) => {
  await open(page);
  await page.locator('#navToolbox').click();
  const files = page.locator('#toolboxInputName');
  const path = page.locator('#toolboxInputPath');
  const edit = page.locator('#toolboxPathToggle');
  const first = 'D:\\One\\interview.srt', second = 'D:\\Two\\interview.srt';
  await expect(files).toHaveAccessibleName('处理字幕');
  await expect(path).toBeVisible();
  await path.fill(first);
  await edit.click();
  await expect(path).toBeHidden();
  await expect(files).toHaveValue(first);
  await expect(files.locator('option:checked')).toHaveText('interview.srt');
  await page.evaluate(other => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method !== 'choose_file' || payload.kind !== 'subtitle') return original(method, payload);
      if (window.pickedSource) return { ok: false, canceled: true };
      window.pickedSource = true;
      return { ok: true, path: other };
    };
  }, second);
  await files.selectOption({ label: '选择其他文件…' });
  await expect(path).toHaveValue(second);
  await expect(files.locator('option:checked')).toHaveText(second);
  await files.selectOption({ label: '选择其他文件…' });
  await expect(files).toHaveValue(second);
  await files.selectOption({ label: first });
  await expect(path).toHaveValue(first);
  await page.locator('#toolboxTimestampsTab').click();
  await expect(files).toBeVisible();
  await page.locator('#toolboxWaveformTab').click();
  await expect(files).toBeHidden();
  await page.locator('#toolboxUtilityMediaPath').fill('other.mp4');
  await page.locator('#navAI').click();
  await expect(files).toHaveValue(first);
  await files.selectOption(second);
  await page.locator('#navToolbox').click();
  await expect(page.locator('#toolboxUtilityMediaPath')).toHaveValue('other.mp4');
  await page.locator('#toolboxMatchTab').click();
  await expect(path).toHaveValue(second);
  await page.evaluate(() => window.MAWLauncher.openDroppedMosp('D:\\Other\\corrected.mosp'));
  await expect(files).toHaveValue('D:\\Other\\corrected.mosp');
  await expect(page.locator('#toolboxInputDropNotice')).toBeVisible();
  await expect(files.locator('option:not([data-browse])')).toHaveCount(3);
  await page.locator('#toolboxPanel').screenshot({path: info.outputPath('subtitle-source.png')});
  await edit.click();
  await expect(path).toBeFocused();
  await path.fill('partial.srt');
  await path.fill('final.srt');
  await expect(page.locator('#toolboxInputDropNotice')).toBeHidden();
  await edit.click();
  await expect(files.locator('option[value="partial.srt"]')).toHaveCount(0);
  await expect(files).toHaveValue('final.srt');
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.locator('#navToolbox').click();
  await expect(files.locator('option[value="final.srt"]')).toHaveCount(0);
});

test('production AI selector restores each task, separates key status and follows model edits', async ({ page }, info) => {
  await open(page);
  await page.locator('#navAI').click();
  const model = page.locator('#postprocessProvider');
  const pill = page.locator('#postprocessKeyStatus');
  await expect(model).toHaveAccessibleName('AI 模型');
  await expect(page.locator('#postprocessProviderStatus')).toBeHidden();
  await model.selectOption('qwen');
  await expect(model.locator('option:checked')).toHaveText('阿里云 Qwen · qwen-plus');
  await expect(pill).toHaveText('未配置密钥');
  await page.locator('#openLlmSettings').click();
  await expect(page.locator('#asrApiSheet #llmProvider')).toHaveValue('qwen');
  await expect(page.locator('#llmProvider option:checked')).toHaveText('阿里云 Qwen');
  await page.locator('#llmApiKey').fill('demo-key');
  await page.locator('#llmModel').fill('example-model');
  await page.locator('#saveLlmSettings').click();
  await expect(pill).toHaveText('密钥已配置');
  await expect(model.locator('option:checked')).toHaveText('阿里云 Qwen · example-model');
  await page.locator('#asrApiSheet footer button').click();
  await page.locator('#toolboxLlmTab').click();
  await model.selectOption('custom');
  await page.locator('#openLlmSettings').click();
  await page.locator('#llmBaseUrl').fill('http://127.0.0.1:1234/v1');
  await page.locator('#llmModel').fill('local-model');
  await page.locator('#saveLlmSettings').click();
  await expect(pill).toHaveText('无需密钥');
  await page.locator('#asrApiSheet footer button').click();
  await page.locator('#toolboxProofreadTab').click();
  await expect(model).toHaveValue('qwen');
  await expect(pill).toHaveAttribute('data-state','ready');
  await page.locator('#toolboxLlmTab').click();
  await expect(model).toHaveValue('custom');
  await expect(pill).toHaveAttribute('data-state','none');
  await page.locator('#toolboxInputPath').fill('interview.mosp');
  await page.locator('#toolboxPathToggle').click();
  for (const width of [1040, 660, 390, 320]) {
    await page.setViewportSize({width, height: 840});
    for (const row of ['.subtitle-source','.llm-title-row']) {
      const layout = await page.locator(row).evaluate(node => {
        const label = node.querySelector('label').getBoundingClientRect();
        const select = node.querySelector('select').getBoundingClientRect();
        return { overflow: node.scrollWidth - node.clientWidth, gap: Math.max(select.left-label.right,select.top-label.bottom) };
      });
      expect(layout.overflow).toBeLessThanOrEqual(1);
      expect(layout.gap).toBeGreaterThanOrEqual(8);
    }
    await page.locator('#toolboxPanel').screenshot({path: info.outputPath('model-' + width + '.png')});
  }
});

test('AI settings drawer preserves the task and returns the form to global settings', async ({ page }) => {
  await openProduction(page);
  await toolbox(page, 'toolboxCleanupTab');
  await page.locator('#toolboxInputPath').fill('source.mosp');
  await page.locator('#runLlmPostprocess').click();
  const action = page.locator('#toolboxPostprocessSettings');
  await action.click();
  const drawer = page.locator('#asrApiSheet');
  await expect(drawer.locator('#llmApiKey')).toBeFocused();
  await expect(drawer.locator('footer')).not.toContainText('验证通过后');
  const original = await page.locator('#postprocessProvider').inputValue();
  await drawer.locator('#llmProvider').selectOption(original === 'qwen' ? 'deepseek' : 'qwen');
  await drawer.locator('header button').click();
  await expect(action).toBeFocused();
  await expect(page.locator('#postprocessProvider')).toHaveValue(original);
  await expect(page.locator('#toolboxInputPath')).toHaveValue('source.mosp');
  await page.locator('#openLlmSettings').click();
  await expect(drawer.locator('#llmProvider')).toHaveValue(original);
  await drawer.locator('footer button').click();
  await expect(page.locator('#settingsLlmPanel #llmSettingsSection')).toHaveCount(1);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await expect(page.locator('#settingsLlmPanel #llmProvider')).toBeVisible();
  await expect(page.locator('#autoStepCleanup')).not.toBeChecked();
});

test('production review and trim switches use the whole row and keep state when the panel moves', async ({ page }) => {
  await openProduction(page);
  await page.locator('#autoPostprocessEnabled').check();
  async function toggle(id) {
    const input = page.locator('#' + id);
    await expect(input).toHaveRole('switch');
    const before = await input.isChecked();
    const box = await input.evaluate(el => {
      const row = el.closest('label').getBoundingClientRect(), rect = el.getBoundingClientRect();
      return { width: rect.width, height: rect.height, offset: Math.abs(row.right - rect.right) };
    });
    expect(box.width).toBeCloseTo(32, 2);
    expect(box.height).toBeCloseTo(18, 2);
    expect(box.offset).toBeLessThan(0.5);
    await page.locator(`label[for="${id}"] span`).click();
    await expect(input).toBeChecked({ checked: !before });
  }
  await toggle('autoManualReview');
  const hintGap = await page.locator('#autoManualReview').evaluate(el =>
    document.getElementById('autoManualReviewHint').getBoundingClientRect().top - el.parentElement.getBoundingClientRect().bottom
  );
  expect(hintGap).toBeGreaterThanOrEqual(8);
  await page.locator('#configureAutoReplace').click();
  await toggle('postprocessReplacementTrim');
  await page.locator('#postprocessSheetToolbox').click();
  await expect(page.locator('#toolboxPanelSlot #postprocessReplacementTrim')).not.toBeChecked();
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#autoManualReview')).toBeChecked();
});

async function expectInlineChoices(page, groups) {
  const original = page.viewportSize();
  for (const width of [original.width, 320]) {
    await page.setViewportSize({ ...original, width });
    for (const group of await groups.all()) {
      await expect(group).toHaveCSS('display', 'grid');
      const layout = await group.evaluate(node => {
        const label = document.getElementById(node.getAttribute('aria-labelledby')).getBoundingClientRect();
        const choices = node.getBoundingClientRect(), field = node.parentElement;
        const style = getComputedStyle(field);
        return {
          center: (choices.top + choices.bottom - label.top - label.bottom) / 2,
          gap: choices.left - label.right,
          right: field.getBoundingClientRect().right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth) - choices.right,
          overflow: field.scrollWidth - field.clientWidth,
        };
      });
      expect(Math.abs(layout.center)).toBeLessThan(1);
      expect(layout.gap).toBeGreaterThanOrEqual(8);
      expect(Math.abs(layout.right)).toBeLessThan(1);
      expect(layout.overflow).toBeLessThanOrEqual(1);
    }
  }
  await page.setViewportSize(original);
}

test('production choices keep the startup page and onboarding task beside their labels', async ({ page }) => {
  await openProduction(page);
  await page.locator('#settingsButton').click();
  await expectInlineChoices(page, page.locator('#startupPage'));
  await page.locator('#settingsButton').click();
  await page.locator('#helpButton').click();
  await page.locator('#helpOnboarding').click();
  await page.locator('#pageOnboarding [data-go=asr]').click();
  const task = page.locator('#pageOnboarding .choices');
  await expect(task).toHaveAccessibleName('转写任务');
  await expectInlineChoices(page, task);
  await task.locator('[data-go=batch]').click();
  await expect(task.locator('[data-go=batch]')).toHaveAttribute('aria-pressed', 'true');
});

test('global hotwords preserve local weights, merge once and stay out of file mode', async ({ page }, info) => {
  await openProduction(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#asrTermsTab').click();
  const input = page.locator('#qwenAudioHotwords');
  const openWords = page.locator('[data-global-words=qwenAudioHotwords]');
  await input.fill('MAW: 5\n阿墨');
  await openWords.click();
  const dialog = page.locator('#globalWordsDialog');
  await page.locator('#globalWordsAdd').click();
  await expect(page.locator('#globalWordsText')).toHaveValue('MAW\n阿墨');
  await page.locator('#globalWordsText').fill('Moy\n\n[AI 软件]\nOrca\nPaseo\n\n[明日方舟]\n阿米娅');
  await page.locator('#globalWordsAdd').click();
  await expect(page.locator('#globalWordsText')).toHaveValue('Moy\nMAW\n阿墨\n\n[AI 软件]\nOrca\nPaseo\n\n[明日方舟]\n阿米娅');
  await page.locator('#globalWordsText').fill('MAW：10\n热词表\n热词表');
  await page.locator('#globalWordsSave').click();
  await expect(page.locator('#globalWordsText')).toHaveValue('MAW：10\n热词表');
  await dialog.screenshot({ path: info.outputPath('words.png') });
  const buttons = await dialog.locator('footer button:visible').evaluateAll(items =>
    items.map(item => item.getBoundingClientRect()));
  expect(buttons.map(button => button.height)).toEqual([36, 36, 36]);
  for (let i = 1; i < buttons.length; i++) {
    expect(buttons[i].top).toBe(buttons[0].top);
    expect(buttons[i].left - buttons[i - 1].right).toBeGreaterThanOrEqual(8);
  }
  expect(await dialog.evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await page.locator('#globalWordsUse').click();
  await expect(input).toHaveValue('MAW: 5\n阿墨\n热词表');
  await openWords.click();
  await page.locator('#globalWordsUse').click();
  await expect(input).toHaveValue('MAW: 5\n阿墨\n热词表');
  await page.locator('#qwenAudioHotwordsField').screenshot({ path: info.outputPath('terms.png') });
  expect(await openWords.evaluate(el => parseFloat(getComputedStyle(el).marginTop))).toBeGreaterThanOrEqual(8);
  await page.locator('#qwenAudioHotwordsModeFile').click();
  await expect(openWords).toBeHidden();
  for (const [provider, field] of [['openai', 'openaiKeywords'], ['moss', 'mossKeyterms'], ['soniox', 'sonioxContextTerms']]) {
    await page.locator('#asrProviders [data-provider=' + provider + ']').click();
    if (provider === 'openai') await page.locator('#model').selectOption('gpt-transcribe');
    await page.locator('#asrTermsTab').click();
    const entry = page.locator('[data-global-words=' + field + ']');
    await entry.click();
    if (provider === 'openai') {
      await expect(page.locator('#globalWordsText')).toHaveValue('MAW：10\n热词表');
      await page.locator('#globalWordsText').fill('阿墨\n热词表');
      await page.locator('#globalWordsSave').click();
    }
    await page.locator('#globalWordsUse').click();
    await expect(page.locator('#' + field)).toHaveValue('阿墨\n热词表');
    expect(await entry.evaluate(el => el.getBoundingClientRect().top -
      el.parentElement.querySelector('.hint').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
    await entry.locator('..').screenshot({ path: info.outputPath(field + '.png') });
  }
  await page.locator('#asrModelDone').click();
  await page.locator('#advancedExpand').click();
  await page.locator('#multiAsrEnabled').check();
  await expect(page.locator('#multiAsrSources strong').last()).toContainText('Soniox Async STT（v6');
  await page.locator('#multiAsrWords').fill('Orca, 阿墨');
  await page.locator('[data-global-words=multiAsrWords]').click();
  await page.locator('#globalWordsUse').click();
  await expect(page.locator('#multiAsrWords')).toHaveValue('Orca, 阿墨\n热词表');
  await page.locator('#multiAsrOptions').screenshot({ path: info.outputPath('multi.png') });
  await page.locator('[data-global-words=multiAsrWords]').click();
  await page.locator('#globalWordsText').fill('[剪辑] 达芬奇 | 达分奇\n[游戏] 芙宁娜 | 福宁娜');
  await page.locator('#globalWordsGroup').selectOption({ label: '游戏' });
  await dialog.screenshot({ path: info.outputPath('grouped.png') });
  expect(await page.locator('#globalWordsGroup').evaluate(el => el.getBoundingClientRect().top -
    document.querySelector('#globalWordsAdd').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await page.locator('#globalWordsUse').click();
  await expect(page.locator('#multiAsrWords')).toHaveValue('Orca, 阿墨\n热词表\n芙宁娜');
});

test('production choices keep hotwords and manuscript sources beside their labels in drawers', async ({ page }) => {
  await openProduction(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#asrTermsTab').click();
  const hotwords = page.locator('#qwenAudioHotwordsField .choices');
  await expect(hotwords).toHaveAccessibleName('热词');
  await expectInlineChoices(page, hotwords);
  await page.locator('#qwenAudioHotwords').fill('音频工程');
  await page.locator('#qwenAudioHotwordsModeFile').click();
  await expect(page.locator('#qwenAudioHotwordsFile')).toBeVisible();
  await page.locator('#qwenAudioHotwordsModeText').click();
  await expect(page.locator('#qwenAudioHotwords')).toHaveValue('音频工程');
  await page.locator('#asrModelDone').click();

  await toolbox(page, 'toolboxMatchTab');
  await page.locator('#toolboxAutoAvailable').check();
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#configureAutoMatch').click();
  await page.locator('#postprocessSheetBody #matchOptions summary').click();
  const choices = page.locator('#postprocessSheetBody .choices:visible');
  await expect(choices).toHaveCount(2);
  await expectInlineChoices(page, choices);
});

for (const theme of ['light', 'dark']) test(`production toolbox choices share selected styling and follow the recording input mode (${theme})`, async ({ page }) => {
  await page.emulateMedia({ colorScheme: theme });
  await openProduction(page);
  await expect(page.locator('html[data-theme="light"]')).toHaveCount(theme === 'light' ? 1 : 0);
  await page.locator('#navToolbox').click();
  await page.locator('#matchOptions summary').click();
  const groups = page.locator('#pageToolbox .choices');
  await expect(groups).toHaveCount(5);
  for (const tool of ['Match', 'ScriptAlignment', 'Alignment']) {
    await page.locator(`#toolbox${tool}Tab`).click();
    const visible = page.locator('#pageToolbox .choices:visible');
    await expect(visible).toHaveCount(tool === 'ScriptAlignment' ? 1 : 2);
    await expectInlineChoices(page, visible);
    for (const group of await visible.all()) {
      for (const index of [1, 0]) {
        const choice = group.locator('button').nth(index);
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed', 'true');
        await expect(group.locator('[aria-pressed=true]')).toHaveCount(1);
        const idle = group.locator('[aria-pressed=false]');
        await expect(idle).toHaveCSS('box-shadow', 'none');
        const compact = await group.evaluate(node => node.classList.contains('segmented'));
        await expect(group).toHaveCSS('padding', compact ? '3px' : '4px');
        await expect(group).toHaveCSS('gap', compact ? '2px' : '4px');
        await expect(choice).toHaveCSS('padding', compact ? '3px 10px' : '8px');
        if (theme === 'light') {
          await expect(group).toHaveCSS('background-color', 'rgb(227, 227, 231)');
          await expect(choice).toHaveCSS('background-color', 'rgb(255, 255, 255)');
          await expect(choice).toHaveCSS('color', 'rgb(29, 29, 32)');
          await expect(choice).toHaveCSS('font-weight', '600');
          await expect(choice).toHaveCSS('box-shadow', 'rgba(0, 0, 0, 0.12) 0px 1px 2px 0px');
        } else {
          await expect(choice).toHaveCSS('background-color', 'rgba(240, 154, 80, 0.12)');
          await expect(choice).toHaveCSS('box-shadow', 'none');
        }
        if (await choice.getAttribute('data-recording-mode')) {
          await expect(page.locator('#toolboxAlignmentProjectDropZone')).toBeVisible({ visible: !index });
        }
      }
    }
  }
});

test('manuscript options link to punctuation settings and preserve the selected source', async ({ page }) => {
  await openProduction(page);
  await toolbox(page, 'toolboxMatchTab');
  await page.locator('#matchOptions summary').click();
  await page.locator('[data-match-mode=text]').click();
  await expect(page.locator('#matchOptions')).toHaveCSS('border-top-width', '0px');
  await expect(page.locator('#matchOptions .flip + .hint')).toHaveText(
    '匹配前去掉粗体、斜体、删除线、行内代码和高亮标记，保留文字。');
  const settings = page.locator('#openPunctSettings');
  await expect(settings).toHaveAccessibleName('在设置中配置断句与保留符号');
  await expect(settings.locator('svg use[href="#i-gear"]')).toHaveCount(1);
  await settings.press('Enter');
  await expect(page.locator('#settingsProcessingTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#punctuationSettingsSection')).toBeVisible();
  await page.locator('#settingsButton').click();
  await expect(page.locator('#toolboxMatchPanel')).toBeVisible();
  await expect(page.locator('[data-match-mode=text]')).toHaveAttribute('aria-pressed', 'true');
});

async function openVerifiedAi(page) {
  // Only a desktop bridge can verify a provider. Keep the production bundle
  // and exercise the actual test-and-save button before opening the drawer.
  await open(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initial => {
    window.pywebview = { api: {
      get_config: async () => initial,
      new_feature_preferences: async () => ({ ok: true, preferences: { enabled: false, seen: [], recent: '' } }),
      save_prefs: async () => ({ ok: true }),
      test_postprocess_connection: async payload => {
        const provider = initial.postprocessProviders.find(item => item.id === payload.providerId);
        if (!provider || !payload.save || payload.apiKey !== 'demo-key') return { ok: false };
        Object.assign(provider, { verified: true, hasApiKey: true, maskedApiKey: 'demo…' });
        return { ok: true, saved: true, verified: true, maskedApiKey: provider.maskedApiKey };
      },
    } };
  }, config);
  await openProduction(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#llmApiKey').fill('demo-key');
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('连接成功');
}

test('production translation drawer keeps the live bilingual checkbox and its change behavior', async ({ page }) => {
  await openVerifiedAi(page);
  await toolbox(page, 'toolboxLlmTab');
  await page.locator('#postprocessBackfill').check();
  const original = await page.locator('#postprocessMergeBilingual').elementHandle();

  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#configureAutoTranslate').click();
  const sheet = page.locator('#postprocessSheet');
  const bilingual = sheet.locator('#postprocessMergeBilingual');
  await expect(sheet.locator('#toolboxLlmPanel > .toolbox-panel-hint')).toHaveAttribute('data-i18n', 'toolbox_llm_hint');
  await expect(bilingual).toBeVisible();
  expect(await bilingual.evaluate((element, previous) => element === previous, original)).toBe(true);
  await bilingual.click();
  await expect(bilingual).toBeChecked();
  await expect(sheet.locator('#postprocessBackfill')).not.toBeChecked();
  await expect(sheet.locator('#postprocessBilingualOrder')).toBeVisible();

  await sheet.locator('#postprocessSheetToolbox').click();
  await expect(page.locator('#navAI')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#toolboxLlmTab')).toBeFocused();
  await expect(page.locator('#toolHeading + .toolbox-panel-hint')).toHaveText('生成双语字幕或回填译文');
  await expect(page.locator('#pageToolbox #postprocessMergeBilingual')).toBeChecked();
  await expect(page.locator('#pageToolbox #postprocessBackfill')).not.toBeChecked();
});

for (const theme of ['light', 'dark']) test(`production step rail distinguishes enabled steps from the current step (${theme})`, async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: theme });
  await openProduction(page);
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#configureAutoReplace').click();
  await page.locator('#postprocessReplacements').fill('old => new');
  const enabled = page.locator('#postprocessSheetEnabled');
  const steps = page.locator('#postprocessSheetSteps button');
  const replace = steps.filter({ hasText: '固定替换' });
  const translate = steps.filter({ hasText: '翻译' });
  const clear = 'rgba(0, 0, 0, 0)';
  await enabled.check();
  await expect(replace.locator('.step-number')).not.toHaveCSS('background-color', clear);
  await translate.click();
  await expect(enabled).not.toBeChecked();
  await expect(translate).toHaveAttribute('aria-current', 'step');
  await expect(translate).toHaveAccessibleDescription('未启用');
  await expect(translate).not.toHaveCSS('background-color', clear);
  await expect(translate.locator('.step-number')).toHaveCSS('background-color', clear);
  await expect(translate.locator('.step-number')).toHaveCSS('border-style', 'solid');
  await expect(replace).toHaveAttribute('aria-current', 'false');
  await expect(replace.locator('.step-number')).not.toHaveCSS('background-color', clear);
  for (const width of [1040, 390]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.locator('#postprocessSheet .postprocess-sheet-foot :is(.ghost, .primary)')
      .evaluateAll(items => items.map(item => item.getBoundingClientRect().height))).toEqual([36, 36, 36]);
    await expect(replace.locator('.step-number')).toBeInViewport({ ratio: 1 });
    await expect(translate.locator('.step-number')).toBeInViewport({ ratio: 1 });
    const gap = await translate.evaluate(button => {
      const [number, label] = [...button.children].map(child => child.getBoundingClientRect());
      return Math.max(label.left - number.right, label.top - number.bottom);
    });
    expect(gap).toBeGreaterThanOrEqual(8);
    await page.locator('#postprocessSheet').screenshot({ path: info.outputPath(`steps-${theme}-${width}.png`) });
  }
  await replace.click();
  await expect(enabled).toBeChecked();
  await enabled.uncheck();
  await expect(replace).toHaveAttribute('aria-current', 'step');
  await expect(replace).toHaveAccessibleDescription('未启用');
  await expect(replace.locator('.step-number')).toHaveCSS('background-color', clear);
  await enabled.check();
  await expect(replace).toHaveAccessibleDescription('');
  await expect(replace.locator('.step-number')).not.toHaveCSS('background-color', clear);
});

test('configuration drawer moves the same form, traps focus and restores it on Escape', async ({ page }) => {
  await open(page);
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#configureAutoReplace').click();
  await expect(page.locator('#postprocessSheet')).toBeVisible();
  await expect(page.locator('#postprocessSheet #postprocessReplacements')).toHaveCount(1);
  await page.locator('#postprocessReplacements').fill('old => new');
  await expect(page.locator('#postprocessSheetEnabled')).toBeChecked();
  await page.locator('#postprocessSheetDone').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#postprocessSheetClose')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#postprocessSheet')).toBeHidden();
  await expect(page.locator('#configureAutoReplace')).toBeFocused();
  await toolbox(page, 'toolboxReplaceTab');
  await expect(page.locator('#postprocessReplacements')).toHaveValue('old => new');
  expect(await page.evaluate(() => [...document.querySelectorAll('[id]')].map(n => n.id).filter((id, i, a) => a.indexOf(id) !== i))).toEqual([]);
});

test('hiding an automatic step disables execution and survives reload', async ({ page }) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher?.rememberRecentProject);
  await toolbox(page, 'toolboxReplaceTab');
  await page.locator('#postprocessReplacements').fill('old => new');
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoStepReplace').check();
  await page.locator('#postprocessSheetDone').click();
  await toolbox(page, 'toolboxReplaceTab');
  await page.locator('#toolboxAutoAvailable').uncheck();
  const plan = await page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload());
  expect(plan.steps.find(step => step.id === 'replace').enabled).toBe(false);
  const visibleSteps = () => page.evaluate(() => JSON.parse(localStorage.getItem('maw.launcher.postprocess.visible_steps')));
  const saved = await visibleSteps();
  expect(saved).toContain('translate');
  expect(saved).not.toContain('replace');
  await page.reload();
  expect(await visibleSteps()).toEqual(saved);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.locator('#autoPostprocessEnabled').check();
  await expect(page.locator('[data-auto-step-row="replace"]')).toBeHidden();
});

test('built-in prompts use one keyboard-accessible disclosure in the drawer and AI tools', async ({ page }) => {
  await openVerifiedAi(page);
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#configureAutoProofread').click();
  for (const host of ['#postprocessSheetBody', '#toolboxPanelSlot']) {
    if (host === '#toolboxPanelSlot') await page.locator('#postprocessSheetToolbox').click();
    const summary = page.locator(host + ' summary[data-i18n=redesign_builtin_prompt]');
    await expect(summary).toBeVisible();
    await expect(summary).toHaveCSS('list-style-type', 'none');
    const marker = await summary.evaluate(el => getComputedStyle(el, '::after').content);
    expect(marker).toBe('""');
    await summary.press('Enter');
    await expect(page.locator('#postprocessTaskPrompt')).toBeVisible();
    await summary.press('Space');
    await expect(page.locator('#postprocessTaskPrompt')).toBeHidden();
    await expect(summary).toBeFocused();
  }
});

test('AI tools have independent navigation and prompts without a task dropdown', async ({ page }) => {
  await open(page);
  await toolbox(page, 'toolboxProofreadTab');
  await expect(page.locator('#postprocessOperation')).toBeHidden();
  await expect(page.locator('#toolboxProofreadTab')).toHaveAttribute('aria-selected', 'true');
  await page.locator('#postprocessPrompt').fill('proofread notes');
  await page.locator('#toolboxResegmentTab').click();
  await expect(page.locator('#postprocessResegmentOptions')).toBeVisible();
  await page.locator('#postprocessPrompt').fill('split notes');
  await page.locator('#toolboxProofreadTab').click();
  await expect(page.locator('#postprocessPrompt')).toHaveValue('proofread notes');
  await expect(page.locator('#postprocessResegmentOptions')).toBeHidden();
  await page.locator('#toolboxCustomTab').click();
  await expect(page.locator('#toolboxAutoAvailable')).toBeHidden();
});

test('translation settings use one synchronized plan and preserve bilingual order', async ({ page }) => {
  await open(page);
  await toolbox(page, 'toolboxLlmTab');
  await page.locator('#toolboxTranslateTarget').selectOption('en');
  await page.locator('#postprocessMergeBilingual').check();
  await page.locator('#postprocessBilingualOrder').selectOption('translation_first');
  const step = await page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload().steps.find(s => s.id === 'translate'));
  expect(step.target).toBe('en'); expect(step.mergeBilingual).toBe(true); expect(step.bilingualLineOrder).toBe('translation_first');
  await page.locator('#postprocessBackfill').check();
  await expect(page.locator('#postprocessMergeBilingual')).not.toBeChecked();
  const updated = await page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload().steps.find(s => s.id === 'translate'));
  expect(updated.embedTranslations).toBe(true); expect(updated.mergeBilingual).toBe(false);
});

test('tool-specific shared inputs and output modes match the prototype', async ({ page }) => {
  await open(page);
  await toolbox(page, 'toolboxBurnSubtitleTab');
  await expect(page.locator('#toolboxUtilityMediaDropZone')).toBeVisible();
  await expect(page.locator('#toolboxInputDropZone')).toBeHidden();
  await expect(page.locator('#toolboxOutputField')).toBeHidden();
  await page.locator('#toolboxAlignmentTab').click();
  await expect(page.locator('#toolboxAlignmentInputs #toolboxUtilityMediaDropZone')).toBeVisible();
  await expect(page.locator('#toolboxAlignmentProjectDropZone')).toBeVisible();
  await page.locator('#toolboxTimestampsTab').click();
  await expect(page.locator('#toolboxTimestampsPanel #toolboxInputDropZone')).toBeVisible();
  await expect(page.locator('#toolboxPostprocessView #toolboxInputDropZone')).toHaveCount(0);
  await page.locator('#toolboxReplaceTab').click();
  await expect(page.locator('#toolboxInputDropZone')).toBeVisible();
  await expect(page.locator('#toolboxOutputField')).toBeVisible();
});

test('batch has a separate page, multi-file drop routes there and completed rows settle', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMediaBatch', paths: ['D:\\Demo\\one.mp4', 'D:\\Demo\\two.wav'] }));
  await expect(page.locator('#pageBatch')).toBeVisible();
  await expect(page.locator('#workflowReadiness')).toContainText('2');
  await expect(page.locator('#recognitionCard')).toBeHidden();
  await expect(page.locator('.batch-row')).toHaveCount(2);
  await page.locator('#batchEditSettings').click();
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  await expect(page.locator('#recognitionSettingsBody')).toBeVisible();
  await setFixtureKey(page);
  await page.locator('#navBatch').click();
  await page.locator('#startBatch').click();
  await expect(page.locator('#navBatchCount')).toBeVisible();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'batchDone', status: 'failed', outcomes: [] }));
  await expect(page.locator('.batch-row.queued, .batch-row.running')).toHaveCount(0);
  await expect(page.locator('#navBatchCount')).toBeHidden();
});

test('batch project output is recorded and opens through the editor bridge', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.MAWLauncher.addBatchPaths(['D:\\Demo\\one.wav']);
    window.MAWLauncher.onBackendEvent({ type: 'batchStarted', total: 1 });
    window.MAWLauncher.onBackendEvent({ type: 'batchItem', id: 'batch-1', status: 'done', result: { jsonPath: 'D:\\Demo\\batch-one.mosp' } });
    window.MAWLauncher.onBackendEvent({ type: 'batchDone', outcomes: [{ id: 'batch-1', status: 'done', jsonPath: 'D:\\Demo\\batch-one.mosp' }] });
    window.__editorOpened = 0;
    window.MAWLauncher.openServerEditor = async () => { window.__editorOpened += 1; };
  });
  await page.locator('.batch-row-actions button').first().click();
  expect(await page.evaluate(() => window.__editorOpened)).toBe(1);
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Demo\\batch-one.mosp');
  await page.locator('#navProjects').click();
  await expect(page.locator('.recent-project-row')).toContainText('batch-one.mosp');
});

test('summary chips show bare names; parenthetical notes move to tooltips', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.wav' }));
  const providerChip = page.locator('#recognitionSummary .summary-chip').first();
  await expect(providerChip).toHaveText('阿里云百炼');
  // 共享 tooltip 会把 title 转存为 data-title。
  expect(await providerChip.getAttribute('data-title')).toBe('阿里云百炼（千问）');
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="openai"]').click();
  await page.locator('#model').selectOption('gpt-4o-transcribe-diarize');
  await page.locator('#asrModelDone').click();
  const modelChip = page.locator('#recognitionSummary .summary-chip').nth(1);
  await expect(modelChip).toHaveText('gpt-4o-transcribe-diarize');
  expect(await modelChip.getAttribute('data-title')).toBe('gpt-4o-transcribe-diarize（说话人分离）');
  const payload = await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload());
  expect(payload.modelId).toBe('gpt-4o-transcribe-diarize');
});

test('unconfigured AI step offers inline verification before enabling execution', async ({ page }) => {
  await open(page);
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoStepTranslate').click();
  await expect(page.locator('#postprocessSheet')).toBeHidden();
  await page.locator('#asrApiPrompt button').click();
  await expect(page.locator('#asrApiSheet')).toBeVisible();
  await expect(page.locator('#llmApiKey')).toBeFocused();
  await expect(page.locator('#autoStepTranslate')).not.toBeChecked();
});

test('the automatic post-processing card mirrors the prototype layout', async ({ page }, testInfo) => {
  await open(page);
  await expect(page.locator('.auto-card-head #autoPostprocessSummary')).toHaveText('未启用');
  await page.locator('#autoPostprocessEnabled').check();
  await expect(page.locator('.auto-card-head #autoPostprocessSummary')).toHaveText('请选择处理步骤');
  // 固定替换默认显示但未配置；先写入共享表单让它就绪，再勾选。
  await page.evaluate(() => {
    const el = document.getElementById('postprocessReplacements');
    el.value = 'old => new';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#autoStepReplace').check();
  await page.locator('#postprocessSheetDone').click();
  await expect(page.locator('.auto-card-head #autoPostprocessSummary')).toHaveText('已启用 1 项');
  await expect(page.locator('[data-auto-step-row="translate"] > button')).toContainText('去配置');
  const rows = page.locator('#autoPostprocessSteps .auto-step-row:visible');
  const layout = await rows.first().evaluate(row => {
    const rect = node => node.getBoundingClientRect();
    return {
      columns: getComputedStyle(row).gridTemplateColumns.split(' ').length,
      num: rect(row.querySelector('.auto-step-num')).width,
      configureBeforeSwitch: rect(row.querySelector('button')).right <= rect(row.querySelector('input[type="checkbox"]')).left,
    };
  });
  expect(layout.columns).toBe(4);
  expect(layout.num).toBeCloseTo(22, 0);
  expect(layout.configureBeforeSwitch).toBe(true);
  // LLM 徽章挂在 AI 步骤上。
  expect(await page.locator('[data-auto-step-row="translate"] .auto-step-badge').allTextContents()).toEqual(['LLM']);
  expect(await page.locator('[data-auto-step-row="proofread"] .auto-step-badge').allTextContents()).toEqual(['LLM']);
  await page.locator('#autoPostprocessCard').screenshot({ path: testInfo.outputPath('auto-card.png'), animations: 'disabled' });
  // 抽屉带滑入动效：打开后 transform 复位，关闭后回到屏外。
  await page.locator('#configureAutoReplace').click();
  await expect(page.locator('#postprocessSheet')).toBeVisible();
  await expect(page.locator('#postprocessSheet')).toHaveClass(/open/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#postprocessSheet')).toBeHidden();
  await expect(page.locator('#postprocessSheet')).not.toHaveClass(/open/);
});

test('transcription states show truthful results and invalidate them for new media', async ({ page }) => {
  await open(page);
  await expect(page.locator('#start')).toBeDisabled();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.wav' }));
  await expect(page.locator('#selectedMediaName')).toHaveText('one.wav');
  await setFixtureKey(page);
  await expect(page.locator('#start')).toBeEnabled();
  await page.locator('#start').click();
  await expect(page.locator('#transcriptionArtwork')).toHaveAttribute('data-state', 'running');
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'done', result: { jsonPath: 'D:\\Demo\\one.mosp', srtPath: 'D:\\Demo\\one.srt' } }));
  await expect(page.locator('#transcriptionResult')).toBeVisible();
  await expect(page.locator('#reviewTranscription')).toBeVisible();
  await expect(page.locator('#transcriptionResultFiles')).toContainText('one.mosp');
  await expect(page.locator('#transcriptionResultMeta')).not.toContainText('条字幕');
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\two.wav' }));
  await expect(page.locator('#transcriptionResult')).toBeHidden();
});

for (const retry of [false, true]) {
  test(`completion for replaced media does not show the old result (${retry ? 'after retry' : 'initial run'})`, async ({ page }) => {
    await open(page);
    const config = await page.evaluate(() => window.MAWLauncher.config);
    await page.addInitScript(initialConfig => {
      window.resumeCalls = [];
      window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
        if (method === 'get_config') return initialConfig;
        if (method === 'default_output') return { ok: true, path: payload.mediaPath.replace(/\.(wav|mp4)$/, '.srt') };
        if (method === 'get_audio_tracks') return { ok: true, tracks: [{ index: 0 }] };
        if (method === 'get_recent_projects' || method === 'update_recent_projects') {
          if (payload.path) window.recentPath = payload.path;
          return { ok: true, enabled: true, entries: window.recentPath ? [{ path: window.recentPath, exists: true }] : [] };
        }
        if (method === 'start_transcription') return new Promise(resolve => { window.finishStart = resolve; });
        if (method === 'resume_background_task' || method === 'retry_postprocess') { window.resumeCalls.push([method, payload]); return { ok: true, taskId: 'a'.repeat(32) }; }
        return { ok: true };
      } }) };
    }, config);
    await page.reload();
    await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.mp4' }));
    await setFixtureKey(page);
    await page.locator('#start').click();
    await page.waitForFunction(() => typeof window.finishStart === 'function');
    await page.evaluate(() => {
      window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\two.wav' });
      window.MAWLauncher.onBackendEvent({ type: 'transcription_stage', runId: 'one', stage: 'prepare', frames: true });
      window.MAWLauncher.onBackendEvent({ type: 'transcription_frames', runId: 'one', status: 'queued' });
      window.finishStart({ ok: true, taskId: 'a'.repeat(32), outputPath: 'D:\\Demo\\one.srt' });
    });
    if (retry) {
      await page.evaluate(() => window.MAWLauncher.onBackendEvent({
        type: 'error', taskId: 'a'.repeat(32), taskKind: 'transcription', code: 'postprocess_failed', canRetry: true, originalSrtPath: 'D:\\Demo\\one.srt',
        originalProjectPath: 'D:\\Demo\\one.mosp',
      }));
      await page.locator('#retryPostprocess').click();
      await expect(page.locator('#batchConfirmMessage')).toContainText('不会重新提交转写');
      expect(await page.evaluate(() => window.resumeCalls)).toEqual([]);
      await page.locator('#batchConfirmYes').click();
      await expect.poll(() => page.evaluate(() => window.resumeCalls)).toEqual([['resume_background_task', { taskId: 'a'.repeat(32), confirmed: true }]]);
      await expect(page.locator('#taskProgress [aria-current="step"] span:visible')).toHaveText('后处理');
      await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'transcription_frames', runId: 'one', status: 'running' }));
      await expect(page.locator('#asrFramesStatus')).toContainText('后台生成');
    }
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'done', result: { jsonPath: 'D:\\Demo\\one.mosp', srtPath: 'D:\\Demo\\one.srt' },
    }));
    await expect(page.locator('#selectedMediaName')).toHaveText('two.wav');
    await expect(page.locator('#transcriptionResult')).toBeHidden();
    await expect(page.locator('#reviewTranscription')).toBeHidden();
    await expect(page.locator('#transcriptionArtwork')).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\two.srt');
    await expect(page.locator('#jsonPath')).not.toHaveValue('D:\\Demo\\one.mosp');
    await page.locator('#navProjects').click();
    await expect(page.locator('#recentProjectList')).toContainText('one.mosp');
  });
}

test('unidentified retry never dispatches a background or legacy request', async ({ page }) => {
  await open(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initialConfig => {
    window.resumeCalls = [];
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return initialConfig;
      if (method === 'resume_background_task' || method === 'retry_postprocess') window.resumeCalls.push([method, payload]);
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'error', code: 'postprocess_failed', canRetry: true }));
  const retry = page.locator('#retryPostprocess');
  await expect(retry).toBeHidden();
  await expect(retry).toBeDisabled();
  await retry.evaluate(button => button.click());
  expect(await page.evaluate(() => window.resumeCalls)).toEqual([]);
});

test('recent projects can search, fill Toolbox, disable recording and clear without deleting files', async ({ page }) => {
  await open(page);
  await page.evaluate(() => window.MAWLauncher.rememberRecentProject('D:\\Demo\\subtitle.mosp'));
  await page.locator('#navProjects').click();
  await expect(page.locator('.recent-project-row')).toHaveCount(1);
  await page.locator('#recentProjectSearch').fill('unmatched');
  await expect(page.locator('.recent-project-row')).toHaveCount(0);
  await page.locator('#recentProjectSearch').fill('subtitle');
  await page.locator('.project-more').click();
  await page.getByRole('button', { name: '用作工具箱输入', exact: true }).click();
  await expect(page.locator('#toolboxInputPath')).toHaveValue('D:\\Demo\\subtitle.mosp');
  await page.locator('#settingsButton').click();
  await page.locator('#recordRecentProjects').uncheck();
  await expect(page.locator('#recordRecentProjects')).toBeEnabled();
  await page.evaluate(() => window.MAWLauncher.rememberRecentProject('D:\\Demo\\ignored.mosp'));
  await page.locator('#clearRecentProjects').click();
  await page.locator('#batchConfirmYes').click();
  await page.locator('#navProjects').click();
  await expect(page.locator('.recent-project-row')).toHaveCount(0);
});

test('settings button toggles back to the previous Launcher page', async ({ page }) => {
  await openProduction(page);
  const settings = page.locator('#settingsButton');
  for (const name of ['Transcribe', 'Batch', 'Toolbox', 'Projects']) {
    const nav = page.locator('#nav' + name);
    await nav.click();
    if (name === 'Toolbox') await page.locator('#toolboxReplaceTab').click();
    await settings.click();
    await expect(page.locator('#pageSettings')).toBeVisible();
    await expect(settings).toHaveAttribute('aria-current', 'page');
    await page.locator('#settingsAboutTab').click();
    await settings.click();
    await expect(page.locator('#pageSettings')).toBeHidden({ timeout: 2000 });
    await expect(page.locator('#page' + name)).toBeVisible();
    await expect(nav).toHaveAttribute('aria-current', 'page');
    if (name === 'Toolbox') await expect(page.locator('#toolboxReplacePanel')).toBeVisible();
  }
  await settings.press('Enter');
  await expect(page.locator('#pageSettings')).toBeVisible();
  await settings.press('Space');
  await expect(page.locator('#pageProjects')).toBeVisible();
});

test('new layouts have measurable spacing, no overflow, and readable themes', async ({ page }) => {
  await open(page);
  for (const width of [1000, 700, 414, 375, 320]) {
    await page.setViewportSize({ width, height: 900 });
    for (const nav of ['navTranscribe', 'navBatch', 'navToolbox', 'navAI', 'navProjects', 'settingsButton']) {
      await page.locator(`#${nav}`).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (nav === 'navAI' || nav === 'navToolbox') {
        await expect(page.locator('#toolboxToolNav')).toHaveAttribute('aria-orientation', width <= 660 ? 'horizontal' : 'vertical');
        expect(await page.locator('.topbar').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await expect(page.locator('#toolboxPanelSlot .check-field input:visible:not([role=switch])')).toHaveCount(0);
      }
    }
  }
  await page.setViewportSize({ width: 1000, height: 900 });
  await toolbox(page, 'toolboxReplaceTab');
  const spacing = await page.locator('.tool-heading-row').evaluate(row => ({
    headingGap: row.lastElementChild.getBoundingClientRect().left - row.firstElementChild.getBoundingClientRect().right,
    switchGap: parseFloat(getComputedStyle(row.lastElementChild).gap),
    inputGap: document.getElementById('toolboxInputDropZone').getBoundingClientRect().top - row.getBoundingClientRect().bottom,
  }));
  for (const gap of Object.values(spacing)) expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#themeToggle').click();
  await expect(page.locator('#toolboxReplacePanel')).toBeVisible();
});

async function prepareFooterTask(page) {
  await open(page);
  await page.evaluate(() => {
    // This test supplies its own outcome. Ignore the demo's scheduled completion.
    const runtime = window.MAWLauncher;
    const dispatch = runtime.onBackendEvent;
    runtime.onBackendEvent = event => {
      if (event.type !== 'done' || !event.demo) dispatch(event);
    };
    runtime.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.wav' });
  });
  await setFixtureKey(page);
}

test('completed transcription replaces the stages, opens the output directory and stays dismissed', async ({ page }, info) => {
  await prepareFooterTask(page);
  const send = event => page.evaluate(data => window.MAWLauncher.onBackendEvent(data), event);
  await page.locator('#settingsButton').click();
  await page.locator('#themeDark').click();
  await page.locator('#navTranscribe').click();
  await send({ type: 'dropMedia', path: 'D:\\Demo\\interview.mp4' });
  const panel = page.locator('#taskProgress');
  const close = panel.locator('#closeTranscriptionResult');
  await page.locator('#start').click();
  await expect(close).toBeHidden();
  await send({ type: 'transcription_stage', runId: 'video', stage: 'prepare', frames: true, exact: true });
  await send({ type: 'transcription_frames', runId: 'video', status: 'queued' });
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    const original = runtime.callBackend;
    runtime.callBackend = (method, payload) => {
      if (method !== 'open_containing_folder') return original(method, payload);
      window.folderPath = payload.path;
      return Promise.resolve({ ok: true });
    };
    runtime.onBackendEvent({ type: 'done', result: {
      jsonPath: 'D:\\Output\\interview-2026-final-edit-with-a-long-name-and-two-speakers.qwen-audio.mosp',
      srtPath: 'D:\\Output\\interview-2026-final-edit-with-a-long-name-and-two-speakers.qwen-audio.srt',
      segmentCount: 42,
    } });
  });
  await expect(panel.locator('#transcriptionResult')).toBeVisible();
  await expect(page.locator('.shell-scroll #transcriptionResult')).toHaveCount(0);
  await expect(panel.locator('#taskProgressSteps')).toBeHidden();
  await expect(panel).toContainText('42 条字幕');
  await expect(panel).toContainText('后台排队');
  await expect(close).toHaveAccessibleName('关闭转写结果');
  await expect(page.locator('#openFolder')).toBeHidden();
  await panel.locator('#openResultFolder').click();
  expect(await page.evaluate(() => window.folderPath)).toBe('D:\\Output\\interview-2026-final-edit-with-a-long-name-and-two-speakers.qwen-audio.srt');
  for (const width of [1080, 720, 420]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#reviewTranscription')).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#start')).toBeInViewport({ ratio: 1 });
    const metrics = await panel.evaluate(el => {
      const rect = id => el.querySelector(id).getBoundingClientRect();
      const gap = (first, second) => {
        const a = rect(first), b = rect(second);
        return Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
      };
      return {
        overflow: el.scrollWidth - el.clientWidth,
        buttons: gap('#openResultFolder', '#reviewTranscription'),
        files: gap('.result-heading', '#transcriptionResultFiles'),
      };
    });
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.buttons).toBeGreaterThanOrEqual(8);
    expect(metrics.files).toBeGreaterThanOrEqual(8);
    expect(await panel.locator('.result-file').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth + 1))).toBe(true);
    await page.screenshot({ path: info.outputPath('completed-' + width + '.png') });
  }
  await page.locator('#settingsButton').click();
  await page.locator('#interfaceLanguage').selectOption('en');
  await page.locator('#navTranscribe').click();
  await expect(close).toHaveAccessibleName('Close transcription result');
  await expect(panel.locator('#openResultFolder')).toHaveText('Open folder');
  await close.click();
  await expect(panel).toBeHidden();
  await expect(page.locator('#start')).toBeFocused();
  await send({ type: 'transcription_frames', runId: 'video', status: 'running' });
  await send({ type: 'transcription_frames', runId: 'video', status: 'done' });
  await expect(panel).toBeHidden();
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Output\\interview-2026-final-edit-with-a-long-name-and-two-speakers.qwen-audio.mosp');
  await page.locator('#start').click();
  await expect(panel.locator('#taskProgressSteps')).toBeVisible();
  await expect(close).toBeHidden();
  await send({ type: 'done', result: { jsonPath: 'demo.mosp', srtPath: 'demo.srt' } });
  await expect(close).toBeVisible();
});

test('transcription stages stay visible with logs, follow background frames and ignore stale jobs', async ({ page }, info) => {
  await prepareFooterTask(page);
  const send = event => page.evaluate(data => window.MAWLauncher.onBackendEvent(data), event);
  await send({ type: 'dropMedia', path: 'D:\\Demo\\one.mp4' });
  await page.locator('#settingsButton').click();
  await page.locator('#themeDark').click();
  await page.locator('#navTranscribe').click();
  const panel = page.locator('#taskProgress');
  const row = key => panel.locator('[data-step="' + key + '"]');
  const step = stage => send({ type: 'transcription_stage', runId: 'first', stage });
  await expect(panel).toBeHidden();
  await page.locator('#start').click();
  await expect(row('prepare')).toHaveAttribute('aria-current', 'step');
  await send({ type: 'transcription_stage', runId: 'first', stage: 'prepare', frames: true, exact: true, postprocess: true });
  await step('upload');
  await expect(row('server')).toHaveAttribute('data-state', 'active');
  await expect(panel).toContainText('上传音频');
  await step('queued');
  await expect(panel).toContainText('等待服务端处理');
  await step('asr');
  await expect(row('server')).toHaveAttribute('data-state', 'done');
  await expect(row('asr')).toHaveAttribute('data-state', 'active');
  await expect(row('waveform')).toHaveAttribute('data-state', 'waiting');
  await expect(page.locator('#asrFramesStatus')).toBeHidden();
  await send({ type: 'log', message: '[filetrans] 任务状态: RUNNING' });
  await page.locator('#toggleTaskLog').click();
  await expect(page.locator('#log')).toBeInViewport();
  for (const width of [1080, 720, 420]) {
    await page.setViewportSize({ width, height: 760 });
    await expect(panel).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#stop')).toBeInViewport({ ratio: 1 });
    const metrics = await panel.evaluate(el => {
      const steps = el.querySelector('ol');
      return {
        gap: steps.getBoundingClientRect().top - el.querySelector('h2').getBoundingClientRect().bottom,
        overflow: el.scrollWidth - el.clientWidth,
        controlsGap: el.querySelector('#stop').getBoundingClientRect().left - el.querySelector('#toggleTaskLog').getBoundingClientRect().right,
      };
    });
    expect(metrics.gap).toBeGreaterThanOrEqual(8);
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    await expect(page.locator('footer.actions')).toBeHidden();
    expect(metrics.controlsGap).toBeGreaterThanOrEqual(8);
    await page.screenshot({ path: info.outputPath('task-stages-' + width + '.png') });
  }
  await page.setViewportSize({ width: 1080, height: 760 });
  await page.locator('#toggleTaskLog').click();
  await expect(page.locator('#logCard')).toBeHidden();
  await step('parse');
  await step('waveform');
  await expect(row('waveform')).toHaveAttribute('aria-current', 'step');
  await step('write');
  await send({ type: 'transcription_frames', runId: 'first', status: 'running' });
  await send({ type: 'postprocess_pipeline', stage: 'step_start', step: 'translate' });
  await expect(row('post').locator('span:visible')).toHaveText('翻译');
  await send({ type: 'postprocess_pipeline', stage: 'step_done', step: 'translate' });
  await expect(page.locator('#asrFramesStatus')).toContainText('后台生成');
  await send({ type: 'done', result: { jsonPath: 'demo.mosp', srtPath: 'demo.srt' } });
  await expect(panel).toContainText('字幕已生成');
  await expect(panel.locator('#transcriptionResultFrames')).toHaveText('缩略图 · 后台生成');
  await expect(page.locator('#start')).toBeEnabled();
  await send({ type: 'transcription_frames', runId: 'earlier', status: 'done' });
  await expect(panel.locator('#transcriptionResultFrames')).toBeVisible();
  await send({ type: 'transcription_frames', runId: 'first', status: 'done' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('#transcriptionResultFrames')).toBeHidden();
  await expect(panel.locator('#transcriptionResultChain')).toContainText('翻译');
});

test('transcription stages omit audio thumbnails, handle local ASR, language and cancellation', async ({ page }) => {
  await prepareFooterTask(page);
  const send = event => page.evaluate(data => window.MAWLauncher.onBackendEvent(data), event);
  const panel = page.locator('#taskProgress');
  await page.locator('#start').click();
  await send({ type: 'transcription_stage', runId: 'local', stage: 'prepare', local: true, align: 'before_cache', frames: true });
  await expect(panel).toContainText('加载模型');
  await expect(panel).not.toContainText('缩略图');
  await expect(panel).not.toContainText('后处理');
  await send({ type: 'transcription_stage', runId: 'local', stage: 'align' });
  await expect(page.locator('#status')).not.toContainText('转写已保存');
  await expect(panel.locator('[aria-current="step"] span:visible')).toHaveText('时间码对齐');
  await page.locator('#settingsButton').click();
  await page.locator('#interfaceLanguage').selectOption('en');
  await page.locator('#navTranscribe').click();
  await expect(panel).toContainText('Alignment');
  await expect(panel.locator('[data-step="waveform"]')).toHaveAttribute('data-state', 'waiting');
  await send({ type: 'transcription_stage', runId: 'local', stage: 'waveform_skipped' });
  await send({ type: 'transcription_stage', runId: 'local', stage: 'write' });
  await expect(panel.locator('[data-step="waveform"]')).toContainText('Skipped');
  await expect(panel.locator('[aria-current="step"] span:visible')).toHaveText('Save project');
  await send({ type: 'error', code: 'transcription_cancelled' });
  await expect(panel).toBeHidden();
  await page.locator('#start').click();
  await send({ type: 'transcription_stage', runId: 'second', stage: 'prepare', frames: false });
  await send({ type: 'transcription_frames', runId: 'local', status: 'running' });
  await expect(panel.locator('[aria-current="step"] span:visible')).toHaveText('Media');
  await send({ type: 'error', code: 'transcription_failed', detail: 'test failure' });
  await expect(panel).toBeHidden();
});

test('workflow footer aligns actions and keeps the log readable across window sizes', async ({ page }, info) => {
  await prepareFooterTask(page);
  await expect(page.locator('#start')).toBeEnabled();
  await expect(page.locator('#openMenu')).toBeHidden();
  await expect(page.locator('#status')).toBeHidden();
  await page.locator('#settingsButton').click();
  await page.locator('#themeDark').click();
  await page.locator('#navTranscribe').click();
  const footer = page.locator('footer.actions');
  for (const width of [1080, 720, 420]) {
    await page.setViewportSize({ width, height: 780 });
    const layout = await footer.evaluate(el => {
      const box = id => el.querySelector(id).getBoundingClientRect();
      const start = box('#start'), editor = box('#openMawe');
      return {
        height: editor.height, startHeight: start.height, gap: editor.left - start.right,
        offset: Math.abs(editor.y - start.y), overflow: el.scrollWidth - el.clientWidth,
        radius: parseFloat(getComputedStyle(el.querySelector('#openMawe')).borderTopRightRadius),
      };
    });
    expect(layout.height).toBe(layout.startHeight);
    expect(layout.startHeight).toBe(width === 420 ? 36 : 42);
    expect(layout.radius).toBeGreaterThan(0);
    expect(layout.gap).toBeGreaterThanOrEqual(8);
    expect(layout.offset).toBeLessThan(1);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    await footer.screenshot({ path: info.outputPath('footer-' + width + '.png') });
  }
  await page.setViewportSize({ width: 1080, height: 780 });
  await page.locator('#start').click();
  await expect(page.locator('#stop')).toBeVisible();
  await expect(page.locator('#workflowStages')).toBeHidden();
  const running = page.locator('#taskProgress');
  await expect(footer).toBeHidden();
  await running.screenshot({ path: info.outputPath('running.png') });
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'postprocess_pipeline', step: 'translate', stage: 'step_start' }));
  await expect(page.locator('#workflowStages')).toContainText('翻译');
  expect((await running.locator('#stop').boundingBox()).height).toBe((await running.locator('#toggleTaskLog').boundingBox()).height);
  await page.evaluate(() => {
    for (let i = 0; i < 60; i++) window.MAWLauncher.onBackendEvent({ type: 'log', message: 'example ' + i });
  });
  const toggle = page.locator('#toggleTaskLog'), log = page.locator('#log');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(log).toBeInViewport();
  expect(await log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
  await log.evaluate(el => { el.scrollTop = 0; });
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'log', message: 'new entry' }));
  await expect(log).toContainText('new entry');
  expect(await log.evaluate(el => el.scrollTop)).toBe(0);
  await page.locator('#logCard').screenshot({ path: info.outputPath('logs.png') });
  await page.locator('#jumpToLatestLog').click();
  await expect(page.locator('#jumpToLatestLog')).toBeHidden();
  await expect(log).toBeFocused();
  expect(await log.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(page.locator('#logCard')).toBeHidden();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'done', result: { jsonPath: 'demo.mosp', srtPath: 'demo.srt' } }));
  await expect(page.locator('#openResultFolder')).toBeVisible();
  await expect(page.locator('#status')).toBeHidden();
  await footer.screenshot({ path: info.outputPath('done.png') });
  await page.locator('#settingsButton').click();
  await page.locator('#themeLight').click();
  await page.locator('#interfaceLanguage').selectOption('en');
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#status')).toBeHidden();
  for (const width of [880, 420]) {
    await page.setViewportSize({ width, height: 760 });
    expect(await footer.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await footer.screenshot({ path: info.outputPath('english-' + width + '.png') });
  }
  await page.locator('#navBatch').click();
  await expect(page.locator('#openMawe')).toBeHidden();
  await expect(page.locator('#startBatch')).toBeVisible();
  await footer.screenshot({ path: info.outputPath('batch.png') });
});

test('workflow footer clears only the failed task detail when media changes manually', async ({ page }) => {
  await prepareFooterTask(page);
  await page.locator('#start').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'error', detail: 'old task failure' }));
  await expect(page.locator('#status')).toContainText('old task failure');
  await expect(page.locator('.workflow-footer-status')).toHaveAttribute('data-state', 'failed');
  await page.locator('#toggleMediaPath').click();
  await page.locator('#mediaPath').fill('D:\\Demo\\two.wav');
  await expect(page.locator('#status')).not.toContainText('old task failure');
  await expect(page.locator('#log')).toContainText('old task failure');
  await expect(page.locator('.workflow-footer-status')).not.toHaveAttribute('data-state', 'failed');
});
