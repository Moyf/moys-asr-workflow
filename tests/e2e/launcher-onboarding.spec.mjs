import { test, expect } from '@playwright/test';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';

async function desktop(page, overrides = {}) {
  const url = launcherFixtureUrl();
  await disableLauncherStartupCard(page);
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(({ config, overrides }) => {
    window.calls = [];
    window.prefs = [];
    config.jev = { provider: 'bailian', model: 'decision-model', hasApiKey: true, hasBailianKey:true, bailianHost:'trial.cn-beijing.maas.aliyuncs.com' };
    window.pywebview = { api: new Proxy({}, { get(_, method) {
      if (method === 'then') return;
      if (method === 'check_ffmpeg') return async () => ({ ok: true, found: !window.missingTools });
      if (method === 'get_hotwords') return async () => ({ok:true, text:'全局常用词', revision:'library'});
      if (method === 'get_episode_words' || method === 'save_episode_words') {
        return payload => window.episodeStore?.(method, payload) || {ok:true, text:'', revision:'empty'};
      }
      if (method === 'save_jev_settings') return async payload => {
        window.lastJev = payload;
        config.jev = payload.provider === 'bailian'
          ? { ...config.jev, autoSpacing:payload.autoSpacing, provider:'bailian', model:'decision-model', hasApiKey:true, hasTypeSafeKey:false }
          : payload.provider === 'typesafe'
            ? { ...config.jev, provider:'typesafe', model: payload.model, hasApiKey: !payload.clearApiKey && !!payload.apiKey }
            : { ...overrides.jev, ...payload };
        return { ok: true, jev: config.jev };
      };
      if (method === 'get_config') return async () => {
        const guiLang = localStorage.getItem('test.firstLang') || '';
        return { ...config, firstLauncherRun: !guiLang, guiLang, ...overrides };
      };
      if (method === 'new_feature_preferences') return async () => ({ ok: true, preferences: { enabled: true, seen: [], recent: '' } });
      if (method === 'save_prefs') return async payload => {
        window.prefs.push(payload);
        if (payload.guiLang) localStorage.setItem('test.firstLang', payload.guiLang);
        return { ok: true };
      };
      if (method === 'test_and_save_asr_settings') return async payload => {
        window.calls.push(payload);
        if (payload.providerId === 'doubao' && !payload.allowSampleRequest) return { ok: false, errorCode: 'probe_consent' };
        if (payload.apiKey === 'fake-rejected') return { ok: false, errorCode: 'probe_auth', detail: 'unsafe service response' };
        return { ok: true, maskedApiKey: '…test' };
      };
      if (method === 'open_url') return async p => { window.opened = p.url; return { ok: true }; };
      if (method === 'choose_file') return async () => ({ ok: true, path: 'interview.mp4' });
      if (method === 'default_output') return async () => ({ ok: true, path: 'interview.srt' });
      if (method === 'get_audio_tracks') return async () => ({
        ok: true, tracks: [{ audioIndex: 0, streamIndex: 1, channels: 2, sampleRate: 48000, default: true }],
      });
      if (method === 'get_recent_projects') return async () => ({ ok: true, entries: [], enabled: true });
      return async () => ({ ok: true });
    } }) };
  }, { config, overrides });
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.locator('body.launcher-ready').waitFor();
}

const go = (page, action) => page.locator('#pageOnboarding [data-go="' + action + '"]').click();

test('Qwen quick start checks tools and leaves the first file ready for manual start', async ({ page }, info) => {
  await page.setViewportSize({ width: 760, height: 692 });
  await desktop(page);
  const welcome = page.locator('.guide-welcome');
  expect(await welcome.evaluate(el => el.nextElementSibling.getBoundingClientRect().top - el.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await go(page, 'quick');
  await expect(page.locator('#guideTools')).toContainText('ffprobe');
  await page.screenshot({ path: info.outputPath('quick.png') });
  await go(page, 'key');
  await expect(page.locator('#guideRegion')).toBeHidden();
  await expect(page.locator('#guideWorkspace')).toBeHidden();
  expect(await page.locator('#pageOnboarding').innerText()).not.toMatch(/工作空间|北京|新加坡|地域/);
  expect(await page.locator('#guideAdvanced').evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath('key.png') });
  await page.evaluate(() => { window.missingTools = true; });
  await page.locator('#guideKey').fill('fake-verified');
  await go(page, 'probe');
  await expect(page.locator('[data-go="tools"]')).toBeVisible();
  await expect(page.locator('[data-go="pick"]')).toBeDisabled();
  await go(page, 'tools');
  await expect(page.locator('#ffmpegSettingsSection')).toBeVisible();
  await page.evaluate(() => { window.missingTools = false; });
  await page.locator('#settingsButton').click();
  await expect(page.locator('[data-go="pick"]')).toBeEnabled();
  await page.screenshot({ path: info.outputPath('verified.png') });
  await go(page, 'pick');
  await expect(page.locator('#mediaPath')).toHaveValue('interview.mp4');
  await expect(page.locator('#srtPath')).toHaveValue('interview.srt');
  await expect(page.locator('#start')).toBeEnabled();
  expect(await page.evaluate(() => window.calls.map(c => c.providerId))).toEqual(['qwen']);
});

test('Launcher smart merge keeps its reasoning level independent of chat', async ({ page }, info) => {
  const connection = { model: 'deepseek-flash', hasApiKey: true, baseUrl: 'https://api.deepseek.com' };
  await desktop(page, {
    jev: { ...connection, provider: 'deepseek', reasoningMode: 'low' },
    postprocessProviders: [{ ...connection, id: 'deepseek', label: 'DeepSeek', selected: true, reasoningMode: 'off' }],
  });
  await go(page, 'skip');
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#jev-settings summary').click();
  await expect(page.locator('#jev-provider')).toHaveValue('deepseek');
  await expect(page.locator('#jev-reasoning')).toHaveValue('low');
  await page.locator('#jev-auto-spacing').check();
  await page.locator('#jev-settings').screenshot({ path: info.outputPath('launcher-merge.png'), animations: 'disabled' });
  await page.locator('#jev-reasoning').selectOption('high');
  await page.locator('#jev-save').click();
  await expect(page.locator('#jev-saved')).toBeVisible();
  expect(await page.evaluate(() => window.lastJev)).toEqual({
    provider: 'deepseek', autoSpacing: true, model: connection.model, reasoningMode: 'high', expectedBaseUrl: connection.baseUrl,
  });
});

test('Launcher Bailian choice uses the saved ASR connection without forwarding drafts', async ({ page }, info) => {
  await desktop(page);
  await go(page, 'skip');
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#jev-settings summary').click();
  await expect(page.locator('#jev-provider')).toHaveValue('bailian');
  await expect(page.locator('#jev-reuse')).toBeVisible();
  expect(await page.locator('#jev-settings').innerText()).not.toMatch(/地域|工作空间|aliyuncs|北京|新加坡/);
  await page.locator('#jev-provider').selectOption('typesafe');
  await page.locator('#jev-key').fill('fake-unsaved');
  await page.locator('#jev-provider').selectOption('bailian');
  await expect(page.locator('#jev-key')).toBeHidden();
  await expect(page.locator('#jev-clear')).toBeHidden();
  await expect(page.locator('#jev-reuse')).toBeVisible();
  await expect(page.locator('#jev-auto-spacing')).not.toBeChecked();
  await page.locator('#jev-auto-spacing').check();
  await page.locator('#jev-save').click();
  await expect(page.locator('#jev-saved')).toBeVisible();
  expect(await page.evaluate(()=>window.lastJev)).toEqual({provider:'bailian',autoSpacing:true,expectedHost:'trial.cn-beijing.maas.aliyuncs.com'});
  await expect(page.locator('#jev-auto-spacing')).toBeChecked();
  expect(await page.locator('#jev-auto-description').evaluate(el=>el.getBoundingClientRect().top-el.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await expect(page.locator('#jev-ready')).toBeVisible();
  for(const width of [1200,620]){
    await page.setViewportSize({width,height:800});
    await page.locator('#jev-settings').screenshot({path:info.outputPath('bailian-launcher-'+width+'.png')});
    const metrics=await page.locator('#jev-settings').evaluate(el=>({
      overflow:el.scrollWidth-el.clientWidth,
      gap:el.querySelector('#jev-bailian').getBoundingClientRect().top-el.querySelector('#jev-model').getBoundingClientRect().bottom
    }));
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.gap).toBeGreaterThanOrEqual(8);
  }
});

test('Launcher saves and clears a separate Jev key', async ({ page }, info) => {
  await desktop(page);
  await go(page, 'skip');
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#jev-settings summary').click();
  await page.locator('#jev-provider').selectOption('typesafe');
  await page.locator('#jev-obtain').click();
  expect(await page.evaluate(() => window.opened)).toBe('https://console.typesafe.ai/');
  await page.locator('#jev-key').fill('fake-verified');
  await page.locator('#jev-save').click();
  await expect(page.locator('#jev-ready')).toBeVisible();
  await expect(page.locator('#jev-saved')).toBeVisible();
  await expect(page.locator('#jev-key')).toHaveValue('');
  await page.locator('#jev-settings').screenshot({ path: info.outputPath('launcher-jev.png') });
  await page.setViewportSize({ width: 620, height: 700 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.locator('#jev-settings').screenshot({ path: info.outputPath('launcher-narrow.png'), animations: 'disabled' });
  expect(await page.locator('#jev-settings').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  const gap = await page.locator('#jev-key').evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  const summary = page.locator('#jev-settings summary');
  await summary.scrollIntoViewIfNeeded();
  const position = await summary.boundingBox();
  for (const open of [false, true]) {
    await page.mouse.click(position.x + 25, position.y + 24);
    await expect(page.locator('#jev-settings')).toHaveJSProperty('open', open);
    expect((await summary.boundingBox()).y).toBeCloseTo(position.y, 0);
  }
  page.once('dialog', d => d.accept());
  await page.locator('#jev-clear').click();
  await expect(page.locator('#jev-empty')).toBeVisible();
});

test('explicit media opens transcription without changing the preferred start page', async ({ page }, info) => {
  const startupMedia = 'D:/Videos/测试 [上集] 01.MP4';
  await desktop(page, { firstLauncherRun: true, startupPage: 'workbench', startupMedia });
  await expect(page.locator('#pageOnboarding')).toBeHidden();
  await expect(page.locator('#selectedMediaName')).toBeVisible();
  await expect(page.locator('#selectedMediaName')).toHaveText('测试 [上集] 01.MP4');
  await expect(page.locator('#mediaPath')).toHaveValue(startupMedia);
  await expect(page.locator('#srtPath')).toHaveValue('interview.srt');
  expect(await page.evaluate(() => window.prefs.some(p => 'startupPage' in p))).toBe(false);
  await page.locator('#advancedExpand').click();
  await expect(page.locator('#termsOpen')).toBeEnabled();
  await page.screenshot({ path: info.outputPath('preloaded.png') });
});

test('a saved episode is restored on fresh launcher startup, and unlinking clears it', async ({ page }) => {
  const startupMedia = 'D:/Videos/冷启动.mp4';
  let saved = { ok:true, text:'', revision:'0' };
  await page.exposeFunction('episodeStore', (method, payload) => {
    expect(payload.mediaPath).toBe(startupMedia);
    if (method === 'save_episode_words') {
      expect(payload.revision).toBe(saved.revision);
      saved = { ok:true, text:payload.text, revision:String(Number(saved.revision) + 1) };
    }
    return saved;
  });
  await desktop(page, { firstLauncherRun:false, startupMedia });
  const manage = async () => {
    await page.locator('#advancedExpand').click();
    await page.locator('#topicWordsOpen').click();
  };
  const reopen = async () => {
    await page.reload();
    await completeStaticLauncherDiscovery(page);
    await page.locator('body.launcher-ready').waitFor();
    await manage();
  };
  await manage();
  await page.locator('.words-local').fill('本期嘉宾');
  await page.locator('#globalWordsUse').click();
  await expect(page.locator('#globalWordsDialog')).toBeHidden();
  await reopen();
  await expect(page.locator('.words-local')).toHaveValue('本期嘉宾');
  await expect(page.locator('.words-global')).not.toBeChecked();
  await expect(page.locator('.words-preview')).toHaveText('本期嘉宾');
  await page.locator('#topicWordsClear').click();
  await expect(page.locator('#globalWordsDialog')).toBeHidden();
  await reopen();
  await expect(page.locator('.words-local')).toHaveValue('');
  await expect(page.locator('#topicWordsClear')).toBeHidden();
});

test('a first-run guide takes precedence and returns to the selected startup page when skipped', async ({ page }) => {
  await desktop(page, { firstLauncherRun: true, startupPage: 'workbench' });
  await expect(page.locator('#pageOnboarding')).toBeVisible();
  await go(page, 'skip');
  await expect(page.locator('#navWorkbench')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#pageWorkbench')).toBeVisible();
});

test('first launch guides a new user without the release popup and can be skipped and reopened', async ({ page }, info) => {
  await page.setViewportSize({ width: 1080, height: 820 });
  await desktop(page);
  await expect(page.locator('#pageOnboarding')).toBeVisible({ timeout: 1900 });
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const cards = await page.locator('.guide-hero').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
  expect(cards[1].left - cards[0].right).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath('home.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath('home-narrow.png') });
  expect(await page.locator('.guide-welcome').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1080, height: 820 });
  await go(page, 'skip');
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  await page.locator('#helpButton').click();
  await page.screenshot({ path: info.outputPath('help.png') });
  await page.locator('#helpOnboarding').click();
  await go(page, 'edit');
  await page.screenshot({ path: info.outputPath('editor.png') });
  await go(page, 'project');
  await expect(page.locator('#projectPathField')).toBeVisible();
  expect(await page.evaluate(() => window.calls)).toEqual([]);
});

test('ASR setup validates locally, retries failed probes and applies verified preferences', async ({ page }, info) => {
  await page.setViewportSize({ width: 760, height: 692 });
  await desktop(page);
  await go(page, 'asr');
  await page.locator('#guideModel').selectOption('fun-asr');
  await page.locator('#guideLanguage').selectOption('zh');
  const next = await page.locator('.guide-actions .primary').boundingBox();
  await page.screenshot({ path: info.outputPath('setup.png') });
  await go(page, 'key');
  const probe = page.locator('[data-go="probe"]');
  expect(await probe.boundingBox()).toEqual(next);
  await go(page, 'obtain');
  await page.mouse.click(4, 4);
  await expect(page.locator('.guide-dialog')).toBeHidden();
  await go(page, 'obtain');
  await go(page, 'console');
  expect(await page.evaluate(() => window.opened)).toContain('qianwenai.com');
  await page.keyboard.press('Escape');
  await page.locator('#guideAdvanced summary').click();
  await page.locator('#guideRegion').selectOption('singapore');
  await page.locator('#guideAdvanced summary').click();
  await probe.click();
  await expect(page.locator('#guideWorkspace')).toBeFocused();
  await page.locator('#guideWorkspace').fill('ws-test');
  const key = page.locator('#guideKey');
  await key.fill('invalid key');
  await probe.click();
  await expect(key).toBeFocused();
  expect(await page.evaluate(() => window.calls)).toEqual([]);
  await key.fill('fake-rejected');
  await probe.click();
  await expect(page.locator('#guideStatus.bad')).toBeVisible();
  await expect(key).toBeFocused();
  await expect(page.locator('#guideStatus')).not.toContainText('unsafe service response');
  await expect(page.locator('#guideAdvanced')).toHaveJSProperty('open', true);
  await expect(page.locator('#apiKey')).toHaveValue('');
  await page.screenshot({ path: info.outputPath('key.png') });
  await key.fill('fake-verified');
  await probe.click();
  await expect(page.locator('.guide-success')).toBeVisible();
  await expect(key).toHaveCount(0);
  await expect(page.locator('#pageOnboarding')).not.toContainText('fake-verified');
  await page.screenshot({ path: info.outputPath('ready.png') });
  await go(page, 'finish');
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  await expect(page.locator('#recognitionSummary')).toContainText('密钥已配置');
  await expect(page.locator('#language')).toHaveValue('zh');
  await expect(page.locator('#model')).toHaveValue('fun-asr');
  await expect(page.locator('#region')).toHaveValue('singapore');
  await expect(page.locator('#workspaceId')).toHaveValue('ws-test');
  expect(await page.evaluate(() => window.calls.at(-1))).toMatchObject({
    providerId: 'qwen', modelId: 'fun-asr', region: 'singapore', workspaceId: 'ws-test', apiKey: 'fake-verified',
  });
  const prefs = await page.evaluate(() => window.prefs);
  expect(prefs).toContainEqual(expect.objectContaining({ modelId: 'fun-asr', language: 'zh' }));
  expect(JSON.stringify(prefs)).not.toContain('fake-');
  await page.locator('#dropZone').click();
  await expect(page.locator('#mediaPath')).toHaveValue('interview.mp4');
  await expect(page.locator('#srtPath')).toHaveValue('interview.srt');
  await expect(page.locator('#start')).toBeEnabled();
});

test('revisiting settings from the guide does not trap navigation or retain an unsaved key', async ({ page }) => {
  await desktop(page, { firstLauncherRun: false });
  await page.locator('#settingsButton').click();
  await page.locator('#helpButton').click();
  await page.locator('#helpOnboarding').click();
  await go(page, 'asr');
  await go(page, 'key');
  await page.locator('#guideKey').fill('unsaved-example');
  await page.locator('#settingsButton').click();
  await expect(page.locator('#guideKey')).toHaveValue('');
  await page.locator('#settingsButton').click();
  await go(page, 'skip');
  await expect(page.locator('#pageSettings')).toBeVisible();
  await page.locator('#settingsButton').click();
  await expect(page.locator('#pageTranscribe')).toBeVisible({ timeout: 1500 });
  expect(await page.evaluate(() => window.calls)).toEqual([]);
});

test('quick tasks route to their matching tools and custom endpoints stay in full settings', async ({ page }, info) => {
  await page.setViewportSize({ width: 1080, height: 820 });
  await desktop(page, { theme: 'dark', openaiBaseUrl: 'https://relay.example/v1' });
  await expect(page.locator('.guide-hero').first()).toBeVisible();
  await page.screenshot({ path: info.outputPath('dark.png') });
  for (const [action, panel] of [['align', 'ScriptAlignment'], ['burn', 'BurnSubtitle'], ['translate', 'Llm']]) {
    await go(page, action);
    await expect(page.locator('#toolbox' + panel + 'Panel')).toBeVisible();
    await page.locator('#helpButton').click();
    await page.locator('#helpOnboarding').click();
  }
  await go(page, 'asr');
  await expect(page.locator('#guideProvider option[value="openai"]')).toHaveCount(0);
  await go(page, 'advanced');
  await expect(page.locator('#asrModelSheet')).toBeVisible();
  await page.locator('#asrProviders [data-provider="openai"]').click();
  await expect(page.locator('#openaiBaseUrl')).toBeVisible();
  await expect(page.locator('#openaiBaseUrl')).toHaveValue('https://relay.example/v1');
  expect(await page.evaluate(() => window.calls)).toEqual([]);
});

test('returning users choose the guide manually and can decline a billable test', async ({ page }) => {
  await desktop(page, { firstLauncherRun: false, guiLang: 'en' });
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  await page.locator('#helpButton').click();
  await page.locator('#helpOnboarding').click();
  await expect(page.locator('#guideTitle')).toHaveText('What would you like to do?');
  await go(page, 'asr');
  await go(page, 'batch');
  await page.locator('#guideProvider').selectOption('doubao');
  await go(page, 'key');
  await page.locator('#guideKey').fill('fake-verified');
  await go(page, 'probe');
  await page.locator('#batchConfirmNo').click();
  await expect(page.locator('#provider')).toHaveValue('qwen');
  expect(await page.evaluate(() => window.calls.length)).toBe(1);
  await go(page, 'probe');
  await page.locator('#batchConfirmYes').click();
  await go(page, 'finish');
  await expect(page.locator('#pageBatch')).toBeVisible();
  await expect(page.locator('#provider')).toHaveValue('doubao');
  expect(await page.evaluate(() => window.calls.at(-1).allowSampleRequest)).toBe(true);
});

test('onboarding follows system language without changing the ASR choice or submitting a draft', async ({ page }, info) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', { configurable: true, get: () => window.guideLocale || ['ja-JP'] });
  });
  await page.setViewportSize({ width: 920, height: 820 });
  await desktop(page);
  const guide = page.locator('#pageOnboarding');
  await expect(guide).toContainText('どこから始めますか？');
  await guide.screenshot({ path: info.outputPath('guide-ja.png') });
  await go(page, 'asr');
  await page.locator('#guideLanguage').selectOption('zh');
  await page.locator('#guideModel').selectOption('fun-asr');
  await go(page, 'key');
  const field = page.locator('#guideKey');
  await field.fill('unsent input');
  await page.evaluate(() => {
    window.guideLocale = ['zh-Hant'];
    window.dispatchEvent(new Event('languagechange'));
  });
  await expect(guide).toHaveAttribute('lang', 'zh-TW');
  await expect(guide.locator('[data-go="probe"]')).toHaveText('測試並儲存');
  await expect(field).toHaveValue('unsent input');
  await field.clear();
  await guide.screenshot({ path: info.outputPath('guide-hant.png') });
  await go(page, 'asr');
  await expect(page.locator('#guideLanguage')).toHaveValue('zh');
  await expect(page.locator('#guideModel')).toHaveValue('fun-asr');
  expect(await page.evaluate(() => window.calls)).toEqual([]);
});

test('skipping onboarding keeps system language without showing the guide at every launch', async ({ page }) => {
  await desktop(page);
  await go(page, 'skip');
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('body.launcher-ready')).toBeVisible();
  await expect(page.locator('#pageOnboarding')).toBeHidden({ timeout: 2500 });
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('test.firstLang'))).toBe('system');
  await expect(page.locator('#interfaceLanguage')).toHaveValue('system');
  expect(await page.evaluate(() => window.prefs)).toEqual([]);
});
