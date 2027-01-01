import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, openLauncherStorageFixture } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('maw.new-features.launcher.v1', '{"enabled":false,"seen":[],"recent":""}');
  });
});

async function gotoLauncher(page, { reload = false, realTimeStartup = false } = {}) {
  await page.addInitScript(() => sessionStorage.setItem('maw.new-features.launcher.session.v1', 'done'));
  if (reload) await page.reload();
  else await page.goto(launcherFixtureUrl());
  if (!realTimeStartup) {
    // Complete absent-host discovery through the real listener; keep native clocks.
    await completeStaticLauncherDiscovery(page);
  }
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  await page.waitForFunction(() => document.body.dataset.workflowReady === "true");
}

test('desktop title bar stays out of the browser and follows window and theme changes', async ({ page }, testInfo) => {
  await gotoLauncher(page);
  await expect(page.locator('.maw-caption')).toHaveCount(0);
  await expect(page.locator('.titlebar-mark')).toBeHidden();
  await expect(page.locator('#windowStyleField')).toBeHidden();
  const brand = page.locator('.topbar .app-name');
  await expect(brand).toHaveText('墨嗷字幕');
  await expect(page).toHaveTitle('墨嗷字幕');
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initial => {
    const frame = window.frameProbe = { actions: [], prefs: [], maximized: false, locale: '' };
    window.pywebview = { api: new Proxy({}, { get: (_, key) => key === 'then' ? undefined : async payload => {
      if (key === 'get_config') return { ...initial, platform: 'win32', windowStyle: 'integrated', theme: 'dark' };
      if (key === 'window_frame') {
        frame.actions.push(payload);
        if (payload === 'toggle') frame.maximized = !frame.maximized;
        return { integrated: true, maximized: frame.maximized };
      }
      if (key === 'save_prefs') frame.prefs.push(payload);
      if (key === 'launcher_title_locale') frame.locale = payload;
      return { ok: true };
    } }) };
  }, config);
  await gotoLauncher(page, { reload: true });
  const buttons = page.locator('.maw-caption button');
  await expect(buttons).toHaveCount(3);
  const checkFrame = async () => {
    const [shell, header, nav, main, first, mark, title] = await Promise.all(
      ['.shell', '.topbar', '#appNav', '.app-main', '#navWorkbench', '.titlebar-mark', '.wordmark'].map(selector => page.locator(selector).boundingBox())
    );
    expect(header.x).toBe(shell.x);
    expect(header.y).toBe(shell.y);
    expect(header.width).toBeCloseTo(shell.width, 0);
    expect(nav.y).toBeCloseTo(header.y + header.height, 0);
    expect(main.y).toBeCloseTo(nav.y, 0);
    expect(first.y - nav.y).toBeGreaterThanOrEqual(8);
    expect(title.x - (mark.x + mark.width)).toBeGreaterThanOrEqual(8);
  };
  await checkFrame();
  await page.locator('.launcher-resize-top').click();
  await expect.poll(() => page.evaluate(() => window.frameProbe.actions)).toContain('resize-top');
  await page.locator('.topbar.maw-frame').screenshot({ path: testInfo.outputPath('dark-titlebar.png') });
  await buttons.nth(1).click();
  await expect(page.locator('.maw-caption')).toHaveClass(/is-maximized/);
  await expect(page.locator('.launcher-resize-top')).toBeHidden();
  await page.locator('#settingsButton').click();
  await page.locator('#themeLight').click();
  await expect.poll(() => page.evaluate(() => window.frameProbe.actions)).toContain('light');
  await page.locator('.topbar.maw-frame').screenshot({ path: testInfo.outputPath('light-titlebar.png') });
  await page.locator('#windowStyle').selectOption('native');
  await expect.poll(() => page.evaluate(() => window.frameProbe.prefs)).toContainEqual({ windowStyle: 'native' });
  await page.setViewportSize({ width: 760, height: 640 });
  await page.locator('#interfaceZoom').selectOption('150');
  await expect(buttons.nth(2)).toBeInViewport({ ratio: 0.99 });
  expect((await buttons.nth(2).boundingBox()).y).toBe(0);
  await checkFrame();
  await expect(page.locator('#settingsButton')).toBeInViewport({ ratio: 0.99 });
  await expect(page.locator('.app-initials')).toBeHidden();
  await expect(brand).toHaveCSS('clip-path', 'none');
  await expect(brand).toBeInViewport({ ratio: 0.99 });
  await page.locator('.topbar.maw-frame').screenshot({ path: testInfo.outputPath('zoom-zh-titlebar.png') });
  for (const [locale, name] of [
    ['zh-TW', '墨嗷字幕'], ['ja', "Moy's ASR Workflow"], ['en', "Moy's ASR Workflow"],
  ]) {
    await page.locator('#interfaceLanguage').selectOption(locale);
    await expect(brand).toHaveText(name);
    await expect(page).toHaveTitle(name);
    await expect.poll(() => page.evaluate(() => window.frameProbe.locale)).toBe(locale);
  }
  await expect(page.locator('.app-initials')).toBeVisible();
  await page.locator('.topbar.maw-frame').screenshot({ path: testInfo.outputPath('zoom-titlebar.png') });
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect(brand).toHaveCSS('clip-path', 'none');
  await page.locator('.topbar.maw-frame').screenshot({ path: testInfo.outputPath('en-titlebar.png') });
  await buttons.nth(2).click();
  await expect.poll(() => page.evaluate(() => window.frameProbe.actions)).toContain('close');
});

async function mockLauncherUpdateHost(page) {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initial => {
    const releases = 'https://moyf.github.io/moys-asr-workflow/releases/';
    const github = 'https://github.com/Moyf/moys-asr-workflow/releases/';
    const state = window.testUpdateHost = { requests: [], opened: [], offline: false, latest: '1.13.0' };
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return { ...initial, ...JSON.parse(localStorage.getItem('testUpdatePrefs') || '{}') };
      if (method === 'save_prefs') {
        if ('autoCheckUpdates' in payload || 'includeBetaUpdates' in payload) {
          localStorage.setItem('testUpdatePrefs', JSON.stringify({ ...JSON.parse(localStorage.getItem('testUpdatePrefs') || '{}'), ...payload }));
        }
        return { ok: true };
      }
      if (method === 'open_url') {
        state.opened.push(payload.url);
        return { ok: true };
      }
       if (method !== 'release_update_json') return { ok: true };
       state.requests.push(payload.url);
       if (state.holdCheck) await new Promise(resolve => { state.resume = resolve; });
       if (payload.url.startsWith('https://api.github.com/') && state.rateLimit) return { ok: false, code: 'github_rate_limit' };
       if (payload.url.startsWith('https://api.github.com/') && state.forbidden) return { ok: false, code: 'github_unavailable' };
      if (state.offline) return { ok: false };
      if (payload.url.includes('api.github.com') && state.betaBlocked)
        return new Promise(resolve => { state.resumeBeta = () => resolve({ ok: true, data: [{ tag_name: 'v9.99.0-beta.1', draft: false, prerelease: true, published_at: '2026-12-05T12:00:00Z', body: 'Late beta' }] }); });
      if (payload.url === releases + 'index.json' && state.stableBlocked)
        return new Promise(resolve => { state.resumeStable = () => resolve({ ok: true, data: { schema_version: 1, latest_stable: '9.99.0', releases: [{ version: '9.99.0' }] } }); });
      if (payload.url === releases + 'index.json' && state.stableOffline) return { ok: false };
      if (payload.url === releases + 'index.json') return { ok: true, data: {
        schema_version: 1, latest_stable: state.latest, releases: [{ version: state.latest, date: '2026-11-25', downloads: [
          { platform: 'windows', arch: 'x64', variant: 'lite', size_bytes: 100, url: github + `download/v${state.latest}/MAW-lite-Windows-x64-v${state.latest}.zip` },
        ] }],
      } };
      if (payload.url === releases + '1.13.0/notes.json') return { ok: true, data: {
        schema_version: 1, version: '1.13.0', body_markdown: '## 正式版更新\n\n- 手动字幕编辑\n\n<script>window.updateNoteCodeRan = true</script>',
      } };
      if (payload.url.startsWith('https://api.github.com/repos/Moyf/moys-asr-workflow/releases?')) return { ok: true, data: [{
        tag_name: 'v1.14.0-beta.1', draft: false, prerelease: true, published_at: '2026-12-05T12:00:00Z', body: '## Beta 更新\n\n- 预览版说明', assets: [],
      }] };
      return { ok: false };
    } }) };
  }, { ...config, appVersion: '1.12.1', autoCheckUpdates: true, includeBetaUpdates: false,
    releaseTarget: { platform: 'windows', arch: 'x64', variant: 'lite' } });
  await gotoLauncher(page, { reload: true });
}

test('Launcher automatically checks quietly, then previews and opens the matching Lite release from the right side', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 760, height: 760 });
  await page.clock.install();
  await mockLauncherUpdateHost(page);
  await page.locator('#settingsButton').click();
  await expect(page.locator('#launcherAutoUpdateCheck')).toBeChecked();
  await expect(page.locator('#launcherIncludeBeta')).not.toBeChecked();
  await page.locator('#navTranscribe').click();
  expect(await page.evaluate(() => window.testUpdateHost.requests)).toHaveLength(0);
  await page.clock.fastForward(60_100);
  const badge = page.locator('.topbar #launcherUpdateBadge');
  await expect(badge).toContainText('1.13.0');
  const badges = await badge.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const next = document.getElementById('launcher-new-features').getBoundingClientRect();
    return { gap: next.left - bounds.right, right: bounds.right };
  });
  expect(badges.gap).toBeGreaterThanOrEqual(8);
  expect(badges.right).toBeLessThanOrEqual(760);
  await testInfo.attach('right-header-spacing', { body: JSON.stringify(badges), contentType: 'application/json' });
  await page.locator('.topbar').screenshot({ path: testInfo.outputPath('launcher-release-header-760.png') });
  await expect(page.locator('#launcherUpdateDialog')).not.toBeVisible();
  expect(await page.evaluate(() => window.testUpdateHost.requests)).toEqual([
    'https://moyf.github.io/moys-asr-workflow/releases/index.json',
  ]);
  await badge.click();
  const dialog = page.locator('#launcherUpdateDialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('1.12.1');
  await expect(dialog).toContainText('1.13.0');
  await expect(page.locator('#launcherUpdateNotes')).toContainText('手动字幕编辑');
  expect(await page.evaluate(() => window.updateNoteCodeRan)).toBeUndefined();
  await expect(page.locator('#launcherUpdateNotes script')).toHaveCount(0);
  await dialog.screenshot({ path: testInfo.outputPath('launcher-release-dialog-760.png') });
  expect(await dialog.locator('footer button').evaluateAll(items =>
    items.map(item => item.getBoundingClientRect().height))).toEqual([30, 30, 30]);
  await page.locator('#launcherUpdateDownload').click();
  await expect.poll(() => page.evaluate(() => window.testUpdateHost.opened.at(-1))).toBe(
    'https://github.com/Moyf/moys-asr-workflow/releases/download/v1.13.0/MAW-lite-Windows-x64-v1.13.0.zip',
  );
});

test('Launcher persists update settings, checks Beta only after opt-in, and handles an offline check', async ({ page }) => {
  await page.clock.install();
  await mockLauncherUpdateHost(page);
  await page.locator('#settingsButton').click();
  await page.locator('#launcherAutoUpdateCheck').uncheck();
  await page.locator('#launcherIncludeBeta').check();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('testUpdatePrefs') || '{}'))).toMatchObject({
    autoCheckUpdates: false, includeBetaUpdates: true,
  });
  await gotoLauncher(page, { reload: true });
  await page.locator('#settingsButton').click();
  await expect(page.locator('#launcherAutoUpdateCheck')).not.toBeChecked();
  await expect(page.locator('#launcherIncludeBeta')).toBeChecked();
  await page.clock.fastForward(60_100);
  expect(await page.evaluate(() => window.testUpdateHost.requests)).toHaveLength(0);
  await page.locator('#launcherCheckUpdates').click();
  const badge = page.locator('#launcherUpdateBadge');
  await expect(badge).toContainText('1.14.0-beta.1');
  await expect(page.locator('#launcherUpdateNotes')).toContainText('预览版说明');
  await page.keyboard.press('Escape');
  await expect(page.locator('#launcherUpdateDialog')).not.toBeVisible();
  await expect(page.locator('#launcherCheckUpdates')).toBeFocused();
  await page.evaluate(() => { window.testUpdateHost.offline = true; });
  await page.locator('#launcherCheckUpdates').click();
  await expect(page.locator('#launcherUpdateStatus')).toContainText(/失败|无法|重试/);
  await page.evaluate(() => { window.testUpdateHost.offline = false; });
  await page.evaluate(() => { window.testUpdateHost.rateLimit = true; window.testUpdateHost.latest = '1.12.1'; });
  await page.locator('#launcherCheckUpdates').click();
  await expect(page.locator('#launcherUpdateStatus')).toHaveText('GitHub 请求次数已达上限，请稍后重试。');
  await page.evaluate(() => { window.testUpdateHost.rateLimit = false; });
  await page.evaluate(() => { window.testUpdateHost.forbidden = true; });
  await page.locator('#launcherCheckUpdates').click();
  await expect(page.locator('#launcherUpdateStatus')).toHaveText('无法读取 GitHub 发布信息，请稍后重试。');
  await page.evaluate(() => { window.testUpdateHost.forbidden = false; window.testUpdateHost.latest = '1.13.0'; });
  await page.locator('#launcherIncludeBeta').uncheck();
  await page.locator('#launcherCheckUpdates').click();
  await expect(badge).toContainText('1.13.0');
});

test('Launcher keeps a known upgrade on channel timeout, ignores late results and reports incomplete checks', async ({ page }, info) => {
  await page.clock.install();
  await mockLauncherUpdateHost(page);
  await page.locator('#settingsButton').click();
  await page.locator('#launcherIncludeBeta').check();
  await page.evaluate(() => { window.testUpdateHost.betaBlocked = true; });
  const check = page.locator('#launcherCheckUpdates');
  const dialog = page.locator('#launcherUpdateDialog');
  await check.click();
  await expect.poll(() => page.evaluate(() => typeof window.testUpdateHost.resumeBeta)).toBe('function');
  await page.clock.fastForward(15_100);
  await expect(dialog).toContainText('1.13.0');
  await expect(dialog).toContainText('未能检查 Beta 版');
  await dialog.screenshot({ path: info.outputPath('update-partial.png') });
  await page.locator('#launcherUpdateLater').click();
  await page.evaluate(() => {
    window.testUpdateHost.betaBlocked = false;
    window.testUpdateHost.stableBlocked = true;
  });
  await check.click();
  await expect.poll(() => page.evaluate(() => typeof window.testUpdateHost.resumeStable)).toBe('function');
  await page.clock.fastForward(15_100);
  await expect(dialog).toContainText('未能检查正式版');
  await page.evaluate(() => { window.testUpdateHost.resumeBeta(); window.testUpdateHost.resumeStable(); });
  await expect(dialog).not.toContainText('9.99.0');
  await expect(dialog).toContainText('1.14.0-beta.1');
  await page.locator('#launcherUpdateLater').click();
  await page.evaluate(() => { window.testUpdateHost.stableBlocked = false; window.testUpdateHost.stableOffline = true; });
  await page.locator('#launcherIncludeBeta').uncheck();
  await check.click();
  await expect(page.locator('#launcherUpdateStatus')).toContainText('无法检查更新');
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('#launcherUpdateBadge')).toBeHidden();
});

async function openLauncher(page, options) {
  await gotoLauncher(page, options);
  await page.locator("#recognitionExpand").click();
  await page.locator('#navToolbox').click();
}

test('About and General share one update request and restore the initiating button', async ({ page }) => {
  await mockLauncherUpdateHost(page);
  await page.locator('#settingsButton').click();
  const about = page.locator('#settingsAboutTab');
  const general = page.locator('#settingsGeneralTab');
  const check = page.locator('#aboutCheckUpdates');
  const dialog = page.locator('#launcherUpdateDialog');
  await about.click();
  await expect(page.locator('#aboutAppVersion')).toHaveText('v1.12.1');
  await check.click();
  await expect(dialog).toBeVisible();
  await expect(page.locator('#launcherUpdateNew')).toHaveText('v1.13.0');
  await page.keyboard.press('Escape');
  await expect(check).toBeFocused();
  await page.evaluate(() => { window.testUpdateHost.offline = true; });
  await check.click();
  await expect(page.locator('#aboutUpdateStatus')).toContainText(/失败|无法|重试/);
  await page.evaluate(() => Object.assign(window.testUpdateHost, { offline: false, holdCheck: true, requests: [] }));
  await check.click();
  await expect(check).toBeDisabled();
  await expect(page.locator('#aboutUpdateStatus')).toContainText('正在检查');
  await general.click();
  await expect(page.locator('#launcherCheckUpdates')).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.testUpdateHost.requests.length)).toBe(1);
  await page.evaluate(() => {
    window.testUpdateHost.holdCheck = false;
    window.testUpdateHost.resume();
  });
  await expect(page.locator('#launcherCheckUpdates')).toBeEnabled();
  await expect(dialog).toBeHidden();
  await expect(general).toBeFocused();
  await about.click();
  await page.locator('#aboutTutorial').click();
  await page.locator('#aboutGithub').click();
  await page.locator('#aboutGuide').click();
  const targets = await page.evaluate(() => window.testUpdateHost.opened);
  expect(targets).toEqual([
    expect.stringMatching(/^https:\/\/www\.bilibili\.com\/video\//),
    'https://github.com/Moyf/moys-asr-workflow',
    expect.stringMatching(/^https:\/\/moyf\.github\.io\/moys-asr-workflow\//i),
  ]);
  await page.locator('#aboutSupport').click();
  await expect(page.locator('#supportModal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#supportModal')).toBeHidden();
});

test('punctuation settings start with question and exclamation marks preserved', async ({ page }) => {
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript((initialConfig) => {
    initialConfig.postprocessAutoPlan = null;
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async () => {
      if (method === 'get_config') return initialConfig;
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.workflowReady === "true");
  await page.locator('#settingsButton').click();
  await page.locator('#settingsProcessingTab').click();
  const split = page.locator('#postprocessExtraSplitPunctuation');
  const preserve = page.locator('#postprocessPreservePunctuation');
  await expect(split).toHaveValue('，\n。\n？\n！\n；\n,\n.\n;\n?\n!');
  await expect(preserve).toHaveValue('？\n！\n?\n!');
  await preserve.fill('，\n。\n？\n！\n；\n,\n.\n;\n?\n!');
  await expect(page.locator('#postprocessPreservePunctuationError')).toHaveText('');
  await expect(preserve).toHaveValue(await split.inputValue());
});

test('model preparation keeps measured file bytes separate from the cache heartbeat and unknown totals', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1',
    JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await gotoLauncher(page);
  await page.evaluate(() => window.MAWLauncher.openSettings('localAsrModelSettingsSection'));
  // Keep the fake download pending while exercising the real button, event handler and cancellation.
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 2000));
  await page.evaluate(() => {
    const model = window.MAWLauncher.config.providers.find(p => p.id === 'local').models
      .find(m => m.id === document.querySelector('#localModelList [aria-pressed=true]').dataset.modelId);
    model.localStatus = { status: 'missing', canPrepare: true, installed: false, runtimeAvailable: true };
    window.MAWLauncher.onBackendEvent({ type: 'modelPrepared', modelId: model.id, status: model.localStatus });
  });
  await page.locator('#prepareLocalModel').click();
  const message = page.locator('#localModelProgressMessage');
  const track = page.locator('#localModelProgressTrack');
  const send = payload => page.evaluate(detail => window.MAWLauncher.onBackendEvent({ type: 'modelProgress', ...detail }), payload);
  await send({ kind: 'transfer', component: 'FireRed', source: 'GitHub', currentBytes: 524288, totalBytes: 1048576, bytesPerSecond: 262144 });
  await expect(page.locator('#prepareLocalModel')).toHaveText('取消下载');
  await expect(message).toContainText('256 KiB/s');
  await send({ kind: 'cache', cacheBytes: 3145728, elapsed: '00:05' });
  await expect(message).toContainText('512 KiB / 1 MiB (50%)');
  await expect(message).toContainText('当前缓存占用 3 MiB');
  await expect(track).toHaveAttribute('aria-valuenow', '50');
  await send({ kind: 'transfer', component: 'FireRed', currentBytes: 524288 });
  await expect(message).not.toContainText('%');
  await expect(track).toHaveClass(/indeterminate/);
  await send({ kind: 'files', source: 'Hugging Face', component: 'org/model', filesReady: 3, totalFiles: 8 });
  await expect(message).toContainText('已就绪文件 3 / 8');
  await expect(track).not.toHaveAttribute('aria-valuenow', /.+/);
  await send({ message: '正在校验模型……' });
  await expect(message).toContainText('正在校验模型');
  await page.locator('#prepareLocalModel').click();
  await page.clock.runFor(100);
  await expect(page.locator('#localModelProgress')).toBeHidden();
  await send({ kind: 'cache', cacheBytes: 1, elapsed: '01:00' });
  await expect(page.locator('#localModelProgress')).toBeHidden();
});

test('Launcher background history resumes a saved task only after consent', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1093, height: 614 });
  await gotoLauncher(page);
  const initial = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    const tasks = [
      { taskId: "a".repeat(32), kind: "transcription", state: "interrupted", mediaName: "first-coffee.wav", canResume: true, result: {} },
      { taskId: "b".repeat(32), kind: "transcription", state: "needs_attention", mediaName: "prior-cloud.wav", billingUnknown: true, result: {} },
      { taskId: "c".repeat(32), kind: "batch", state: "partial", result: { total: 2, done: 1 } },
    ];
    const calls = window.__taskCalls = [];
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === "then" ? undefined : async payload => {
      if (method === "get_config") return config;
      if (method === "get_background_tasks") return { ok: true, tasks };
      if (method === "resume_background_task") {
        calls.push([method, payload]);
        tasks[0].state = "running";
        tasks[0].canResume = false;
        return { ok: true, taskId: tasks[0].taskId };
      }
      if (method === "cancel_transcription" || method === "cancel_background_task") {
        calls.push([method, payload]);
        return { ok: true, cancelling: true };
      }
      return { ok: true, running: false };
    } }) };
  }, initial);
  await gotoLauncher(page, { reload: true });
  const panel = page.locator("#backgroundTaskHistory");
  await panel.locator("summary").click();
  await expect(panel.locator("li")).toHaveCount(3);
  await expect(panel.getByText(/prior-cloud.wav.*计费状态待核对/)).toBeVisible();
  await expect(panel.getByText(/部分完成.*1\/2/)).toBeVisible();
  for (const [language, name, label] of [
    ["ja", "バックグラウンドタスク", "料金の確認が必要"],
    ["zh-TW", "背景工作", "待確認計費狀態"],
    ["en", "Background tasks", "Billing needs review"],
    ["zh", "后台任务", "计费状态待核对"],
  ]) {
    await page.locator('#interfaceLanguage').selectOption(language, { force: true });
    await expect(panel.locator("summary")).toHaveText(name);
    await expect(panel.locator("li").nth(1)).toContainText(label);
    await expect(panel.locator("li").nth(1)).toContainText("prior-cloud.wav");
  }
  const resume = panel.getByRole("button", { name: "继续未完成步骤" });
  await expect(resume).toHaveCount(1);
  const spacing = await panel.evaluate(node => {
    const summary = node.querySelector("summary").getBoundingClientRect();
    const toolbar = node.querySelector(".task-history-actions").getBoundingClientRect();
    const list = node.querySelector("ul").getBoundingClientRect();
    return Math.min(toolbar.top - summary.bottom, list.top - toolbar.bottom);
  });
  expect(spacing).toBeGreaterThanOrEqual(8);
  await panel.screenshot({ path: testInfo.outputPath("background-task-history.png") });
  await resume.click();
  await expect(page.locator("#batchConfirmMessage")).toContainText("不会重新提交转写");
  await expect(page.locator("#batchConfirmMessage")).toContainText("first-coffee.wav");
  await expect(page.locator("#batchConfirmMessage")).toContainText("aaaaaaaa");
  await page.locator("#batchConfirmNo").click();
  expect(await page.evaluate(() => window.__taskCalls)).toEqual([]);
  for (const dismiss of ['backdrop', 'Escape']) {
    await resume.click();
    await expect(page.locator('#batchConfirmModal')).toBeVisible();
    if (dismiss === 'Escape') await page.keyboard.press('Escape');
    else await page.mouse.click(4, 4);
    await expect(page.locator('#batchConfirmModal')).toBeHidden();
    await expect(resume).toBeFocused();
    expect(await page.evaluate(() => window.__taskCalls)).toEqual([]);
  }
  await resume.click();
  await page.locator("#batchConfirmYes").click();
  await expect(panel.getByText(/first-coffee.wav.*运行中/)).toBeVisible();
  await panel.getByRole("button", { name: "取消任务" }).click();
  expect(await page.evaluate(() => window.__taskCalls)).toEqual([
    ["resume_background_task", { taskId: "a".repeat(32), confirmed: true }],
    ["cancel_background_task", { taskId: "a".repeat(32) }],
  ]);
});

async function runReplacement(page, { outputMode = 'both' } = {}) {
  const previousCount = await page.locator('.toolbox-chain-item').count();
  await page.locator('#toolboxReplaceTab').click();
  await page.locator('#toolboxInputPath').fill('D:\\Demo\\source.mosp');
  await page.locator('#postprocessOutputMode').selectOption(outputMode);
  await page.locator('#postprocessReplacements').fill('old => new');
  await page.locator('#runFixedProcess').click();
  await expect(page.locator('.toolbox-chain-item')).toHaveCount(previousCount + 1);
}

test('manage local transcription models while using cloud ASR', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1',
    JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await openLauncher(page);
  await page.locator('#navTranscribe').click();
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="qwen"]').click();
  await page.locator('#asrModelDone').click();
  const model = await page.locator('#model').inputValue();
  await page.evaluate(() => window.MAWLauncher.openSettings());
  await page.locator('#settingsModelsTab').click();
  await expect(page.locator('#localModelCachePath')).toBeVisible();
  const choice = page.locator('#localModelList [data-model-id="qwen3-asr-1.7b-local"]');
  await choice.click();
  await expect(choice).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#provider')).toHaveValue('qwen');
  await expect(page.locator('#model')).toHaveValue(model);
  const jump = page.locator('#jumpToAlignmentModels');
  expect(await jump.evaluate(el => el.getBoundingClientRect().left -
    el.previousElementSibling.getBoundingClientRect().right)).toBeGreaterThanOrEqual(8);
  await page.mouse.move(0, 0);
  await page.locator('.settings-page').screenshot({ path: testInfo.outputPath('models-management.png') });
  await page.locator('#prepareLocalModel').click();
  await expect(choice).toHaveClass(/\bready\b/);
  await expect(page.locator('#provider')).toHaveValue('qwen');
  await jump.click();
  await expect(page.locator('#alignmentSettingsTitle')).toBeInViewport();
  await expect(page.locator('#settingsModelsTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#model')).toHaveValue(model);
});

test('alignment model shortcut opens the selected model without changing the ASR provider', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1',
    JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await openLauncher(page);
  await page.locator('#navTranscribe').click();
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="qwen"]').click();
  await page.locator('#asrModelDone').click();
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxTimestampsTab').click();
  const provider = await page.locator('#provider').inputValue();
  const asrModel = await page.locator('#model').inputValue();
  const modelId = await page.evaluate(() => window.MAWLauncher.config.alignmentModels.at(-1).id);
  await page.locator('#toolboxTimestampModel').selectOption(modelId);
  const hint = page.locator('#toolboxAlignmentModelHint');
  const gap = await hint.evaluate((element) => ({
    above: element.getBoundingClientRect().top - element.previousElementSibling.getBoundingClientRect().bottom,
    row: parseFloat(getComputedStyle(element).rowGap),
  }));
  expect(gap.above).toBeGreaterThanOrEqual(8);
  expect(gap.row).toBeGreaterThanOrEqual(8);
  console.log(`Alignment settings spacing: above=${gap.above}px, wrapped rows=${gap.row}px`);
  await testInfo.attach('alignment-link-spacing', { body: JSON.stringify(gap), contentType: 'application/json' });
  await hint.locator('..').screenshot({ path: testInfo.outputPath('alignment-model-shortcut.png') });

  const shortcut = page.locator('#openAlignmentModelSettings');
  await expect(shortcut).toHaveText('管理对齐模型');
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(shortcut).toHaveText('Manage alignment models');
  await shortcut.click();
  await expect(page.locator('#settingsModelsTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#alignmentModelSettingsSection')).toBeVisible();
  await expect(page.locator(`#localAlignmentModelList [data-model-id="${modelId}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#provider')).toHaveValue(provider);
  await page.locator('#alignmentModelSettingsSection').screenshot({ path: testInfo.outputPath('alignment-model-settings.png') });

  // Complete setup through the real UI flow while retaining cloud ASR settings.
  await expect(page.locator('#prepareAlignmentModel')).toBeDisabled();
  await expect(page.locator('#localAlignmentModelStatus')).toContainText('Missing dependencies');
  await expect(page.locator('#prepareAlignmentModel')).toBeHidden();
  await expect(page.locator('#localAlignmentModelDetails')).toContainText('Install local model support');
  await page.getByRole('button', { name: 'Open local runtime', exact: true }).click();
  await expect(page.locator('#localRuntimePanel')).toBeVisible();
  await expect(page.locator('#settingsRuntimeTab')).toHaveAttribute('aria-selected', 'true');
  await page.locator('#refreshLocalRuntime').click();
  await expect(page.locator('#localRuntimeStatus')).toHaveText('Local runtime is not installed');
  await page.locator('#localRuntimePanel').screenshot({ path: testInfo.outputPath('cloud-asr-runtime-setup.png') });
  await page.locator('#installLocalRuntime').click();
  await expect(page.locator('#localRuntimeStatus')).toHaveText('Local runtime is ready');
  await expect(page.locator('#localRuntimeProgress')).toBeHidden();
  await expect(page.locator('#provider')).toHaveValue(provider);
  await expect(page.locator('#model')).toHaveValue(asrModel);
  await page.locator('#navToolbox').click();
  await shortcut.click();
  await expect(page.locator('#prepareAlignmentModel')).toBeVisible();
  await expect(page.locator('#localAlignmentModelStatus button')).toHaveCount(0);
  await expect(page.locator('#prepareAlignmentModel')).toBeEnabled();
  const selectedModel = page.locator(`#localAlignmentModelList [data-model-id="${modelId}"]`);
  await expect(selectedModel).not.toHaveClass(/\bready\b/);
  await page.locator('#prepareAlignmentModel').click();
  await expect(selectedModel).toHaveClass(/\bready\b/);
  await expect(page.locator('#provider')).toHaveValue(provider);
  await expect(page.locator('#model')).toHaveValue(asrModel);
});

async function mockLocalRuntimeBackend(page) {
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript((initialConfig) => {
    initialConfig.providerId = 'qwen';
    window.__runtimeBackend = { status: 'missing', ready: false };
    initialConfig.localRuntime = { ...window.__runtimeBackend };
    window.__runtimeRequests = [];
    window.__installCalls = [];
    window.__runtimeReports = [];
    window.__cancelledDownloads = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text) => window.__runtimeReports.push(text) },
    });
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async (payload) => {
      if (method === 'send_notification') (window.__taskNotifications ??= []).push(payload);
      if (method === 'cancel_transcription') window.__cancelledTranscription = true;
      if (method === 'get_config') return initialConfig;
      if (method === 'get_local_models') {
        window.__runtimeRequests.push(payload);
        return { ok: true, models: [], runtime: { ...window.__runtimeBackend } };
      }
      if (method === 'get_local_runtime') {
        window.__runtimeRequests.push(payload);
        return { ok: true, ...window.__runtimeBackend };
      }
      if (method === 'install_local_runtime') {
        window.__installCalls.push(payload);
        return window.__runtimeStartResult ?? { ok: true, installing: true, taskId: String(window.__installCalls.length).repeat(32) };
      }
      if (method === 'install_ocr_runtime') return { ok: true, installing: true, taskId: 'd'.repeat(32) };
      if (method === 'prepare_alignment_model') return { ok: true, preparing: true, taskId: 'e'.repeat(32) };
      if (['cancel_local_runtime', 'cancel_ocr_runtime', 'cancel_alignment_model'].includes(method)) {
        window.__cancelledDownloads.push([method, payload]);
        return { ok: true, cancelling: true };
      }
      if (method === 'get_alignment_models') return { ok: true, models: initialConfig.alignmentModels };
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
}

async function openRuntimeSettings(page, component = 'localRuntimePanel') {
  await page.locator('#settingsButton').click();
  await page.locator('#settingsRuntimeTab').click();
  const details = page.locator('#' + component);
  if (!(await details.evaluate(node => node.open))) await details.locator('summary').click();
}

for (const code of ['ocr_runtime_install_failed', 'ocr_runtime_cancelled']) {
  test('concurrent OCR event leaves transcription active and cancellable: ' + code, async ({ page }) => {
    await mockLocalRuntimeBackend(page);
    await page.evaluate(() => { window.MAWLauncher.config.notifyOnComplete = true; });
    await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'D:\\Demo\\clip.mp4');
    await page.locator('#outputFolder').fill('D:\\Demo');
    await page.locator('#asrConfigure').click();
    await page.locator('#apiKey').fill('sk-mock-key');
    await page.locator('#asrModelDone').click();
    await page.locator('#start').click();
    await expect(page.locator('#stop')).toBeEnabled();
    await openRuntimeSettings(page, 'ocrSettingsSection');
    const install = page.locator('#installOcrRuntime');
    await install.click();
    await expect(install).toHaveText('取消安装');
    await page.evaluate(code => window.MAWLauncher.onBackendEvent({ type: 'error', code, detail: 'OCR only' }), code);
    await expect(install).not.toHaveText('取消安装');
    if (code.endsWith('_failed')) await expect(page.locator('#errorNotice')).toBeVisible();
    await page.locator('#navTranscribe').click();
    await expect(page.locator('#stop')).toBeVisible();
    expect(await page.evaluate(() => window.__taskNotifications || [])).toEqual([]);
    await page.locator('#stop').click();
    await expect.poll(() => page.evaluate(() => window.__cancelledTranscription)).toBe(true);
  });
}

test('a stalled download reports silence, retries the same target and allows an acknowledged cancel', async ({ page }) => {
  await mockLocalRuntimeBackend(page);
  await openRuntimeSettings(page);
  await page.clock.install();
  const install = page.locator('#installLocalRuntime');
  const note = page.locator('#installLocalRuntimeWait');
  const send = event => page.evaluate(value => window.MAWLauncher.onBackendEvent(value), event);
  await install.click();
  await expect(install).toHaveText('取消安装');
  await send({ type: 'localRuntimeProgress', stage: 'download', message: 'torch.whl · 3 MiB', percent: null });
  await page.clock.fastForward(30_001);
  await expect(note).toBeVisible();
  await expect(note).toContainText('30 秒没有新的下载进度');
  await expect(note).not.toContainText('正在重试');
  await send({ type: 'localRuntimeProgress', stage: 'verify', message: 'torch' });
  await expect(note).toBeHidden();
  await page.clock.fastForward(30_001);
  await expect(note).toBeHidden();
  await send({ type: 'error', code: 'local_runtime_install_failed', detail: 'read timed out', downloadHint: { reason: 'network' } });
  const card = page.locator('#errorNotice');
  await expect(card).toContainText('完整缓存');
  const retry = card.getByRole('button', { name: '重试', exact: true });
  await page.locator('#navTranscribe').click();
  await expect(retry).toBeVisible();
  await openRuntimeSettings(page);
  await retry.click();
  await expect.poll(() => page.evaluate(() => window.__installCalls.length)).toBe(2);
  expect(await page.evaluate(() => window.__installCalls[0].modelId === window.__installCalls[1].modelId)).toBe(true);
  await install.click();
  await expect(install).toBeDisabled();
  await expect(install).toHaveText('正在取消……');
  expect(await page.evaluate(() => window.__cancelledDownloads)).toEqual([
    ['cancel_local_runtime', { taskId: '2'.repeat(32) }],
  ]);
  await send({ type: 'localRuntimeCancelled' });
  await expect(page.locator('#errorNotice')).toBeHidden();
  await expect(page.locator('#status')).toContainText('已取消');
  await expect(install).toBeEnabled();
  expect(await page.evaluate(() => window.__installCalls.length)).toBe(2);
});

test('cancelling a manually restarted download retires its obsolete retry card', async ({ page }) => {
  await mockLocalRuntimeBackend(page);
  await openRuntimeSettings(page);
  const install = page.locator('#installLocalRuntime');
  await install.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error', code: 'local_runtime_install_failed', detail: 'read timed out',
  }));
  await expect(page.locator('#errorNoticeAction')).toHaveText('重试');
  await install.click();
  await install.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'localRuntimeCancelled' }));
  await expect(page.locator('#errorNotice')).toBeHidden();
  expect(await page.evaluate(() => window.__installCalls.length)).toBe(2);
});

test('alignment model shortcut keeps the active download cancellable when another model is selected', async ({ page }) => {
  await mockLocalRuntimeBackend(page);
  const [downloading, other] = await page.evaluate(() => {
    const models = window.MAWLauncher.config.alignmentModels;
    models.forEach((model, i) => Object.assign(model, {
      runtimeAvailable: true, installed: i !== 0, status: i ? 'installed' : 'missing',
    }));
    return models.map(model => model.id);
  });
  const shortcut = page.locator('#openAlignmentModelSettings');
  const action = page.locator('#prepareAlignmentModel');
  const selected = page.locator('#localAlignmentModelList [aria-pressed=true]');
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxTimestampsTab').click();
  await page.locator('#toolboxTimestampModel').selectOption(downloading);
  await shortcut.click();
  await action.click();
  await expect(action).toHaveText('取消下载');
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxTimestampModel').selectOption(other);
  await shortcut.click();
  await expect(selected).toHaveAttribute('data-model-id', downloading);
  await expect(action).toBeVisible();
  await action.click();
  await expect(action).toHaveText('正在取消……');
  await expect(action).toBeDisabled();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'alignmentPrepareCancelled' }));
  await page.locator('#navToolbox').click();
  await expect(page.locator('#toolboxTimestampModel')).toHaveValue(other);
  await shortcut.click();
  await expect(selected).toHaveAttribute('data-model-id', other);
});

test('alignment download and OCR install both expose Cancel in place until their own acknowledgement', async ({ page }) => {
  await mockLocalRuntimeBackend(page);
  await openRuntimeSettings(page, 'ocrSettingsSection');
  const ocr = page.locator('#installOcrRuntime');
  await ocr.click();
  await expect(ocr).toHaveText('取消安装');
  await ocr.click();
  await expect(ocr).toHaveText('正在取消……');
  await expect(ocr).toBeDisabled();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'ocrRuntimeCancelled' }));
  await expect(ocr).toBeEnabled();
  await page.locator('#navTranscribe').click();
  await page.evaluate(() => {
    const config = window.MAWLauncher.config;
    for (const model of config.alignmentModels) { model.runtimeAvailable = true; model.status = 'missing'; }
    window.MAWLauncher.openSettings('alignmentModelSettingsSection', 'prepareAlignmentModel');
    window.MAWLauncher.onBackendEvent({ type: 'alignmentPrepareCancelled' });
  });
  const align = page.locator('#prepareAlignmentModel');
  await align.click();
  await expect(align).toHaveText('取消下载');
  await align.click();
  await expect(align).toBeDisabled();
  expect(await page.evaluate(() => window.__cancelledDownloads)).toEqual([
    ['cancel_ocr_runtime', { taskId: 'd'.repeat(32) }],
    ['cancel_alignment_model', { taskId: 'e'.repeat(32) }],
  ]);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'alignmentPrepareCancelled' }));
  await expect(page.locator('#errorNotice')).toBeHidden();
  await expect(align).not.toHaveText('正在取消……');
});

test('retry does not start another target when its settings changed', async ({ page }) => {
  await mockLocalRuntimeBackend(page);
  await openRuntimeSettings(page);
  await page.locator('#installLocalRuntime').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error', code: 'local_runtime_install_failed', detail: 'ENOSPC',
    downloadHint: { reason: 'disk', path: 'E:/temp/wheel' },
  }));
  const card = page.locator('#errorNotice');
  await expect(card).toContainText('E:/temp/wheel');
  await page.locator('#localRuntimePath').fill('D:/Other');
  await card.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.locator('#status')).toContainText('已改变');
  expect(await page.evaluate(() => window.__installCalls.length)).toBe(1);
});

test('local ASR runtime installation failure is visible inside settings and returns to the launcher', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1',
    JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await page.setViewportSize({ width: 480, height: 560 });
  await mockLocalRuntimeBackend(page);
  const install = page.locator('#installLocalRuntime');
  const settings = page.locator('#pageSettings');
  const settingsAlert = settings.getByRole('alert');
  const mainAlert = page.locator('.shell-scroll > #errorNotice');
  const failInstall = async () => {
    await page.evaluate(() => {
      window.__runtimeBackend = { status: 'broken', ready: false };
      window.MAWLauncher.onBackendEvent({
        type: 'error', code: 'local_runtime_install_failed',
        detail: `test runtime failure: ${'long installer output '.repeat(100)}`,
        diagnostics: 'mock installer diagnostics',
      });
    });
  };

  await openRuntimeSettings(page);
  await install.click();
  await expect(page.locator('#localRuntimeProgress')).toBeVisible();
  await failInstall();
  await expect(settingsAlert).toContainText('本地运行环境安装失败');
  await expect(settingsAlert).toHaveAttribute('aria-live', 'assertive');
  await expect(settingsAlert.getByRole('button', { name: '复制错误报告' })).toBeInViewport();
  await expect(install).toBeFocused();
  await expect(page.locator('#localRuntimeStatus')).toHaveText('本地运行环境需要修复');
  await expect(page.locator('#localRuntimeProgress')).toBeHidden();
  await expect(install).toHaveText('修复运行环境');
  await expect(install).toBeEnabled();
  await expect(page.locator('#provider')).toHaveValue('qwen');

  const layout = await settingsAlert.evaluate((card) => {
    const tabs = document.getElementById('settingsTabList').getBoundingClientRect();
    const scroll = card.parentElement.getBoundingClientRect();
    const panel = document.getElementById('settingsRuntimePanel').getBoundingClientRect();
    const details = card.querySelector('.error-notice-details');
    const bounds = card.getBoundingClientRect();
    return { above: bounds.top - tabs.bottom, below: panel.top - bounds.bottom,
      settingsVisible: scroll.bottom - panel.top, detailsScrollable: details.scrollHeight > details.clientHeight };
  });
  expect(layout.above).toBeGreaterThanOrEqual(8);
  expect(layout.below).toBeGreaterThanOrEqual(8);
  expect(layout.settingsVisible).toBeGreaterThan(60);
  expect(layout.detailsScrollable).toBe(true);
  console.log(`Runtime error layout: above=${layout.above}px, below=${layout.below}px, settings visible=${layout.settingsVisible}px`);
  await testInfo.attach('runtime-error-layout', { body: JSON.stringify(layout), contentType: 'application/json' });
  await settings.locator('.settings-page').screenshot({ path: testInfo.outputPath('runtime-error-settings.png') });
  const details = settingsAlert.locator('#errorNoticeDetails');
  await details.press('End');
  await expect.poll(() => details.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(settingsAlert.getByText('mock installer diagnostics')).toBeInViewport();

  await settingsAlert.getByRole('button', { name: '复制错误报告' }).click();
  await expect(settingsAlert.getByRole('button', { name: '已复制' })).toBeVisible();
  const report = await page.evaluate(() => window.__runtimeReports[0]);
  expect(report).toContain('local_runtime_install_failed');
  expect(report).toContain('test runtime failure');
  expect(report).toContain('mock installer diagnostics');
  // Escape should move the very same card back, without discarding its copy state.
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(page.locator('#settingsButton')).toBeFocused();
  await expect(mainAlert).toContainText('本地运行环境安装失败');
  await expect(mainAlert.getByRole('button', { name: '已复制' })).toBeVisible();
  expect(await mainAlert.evaluate(node => node.previousElementSibling?.id)).toBe('logCard');
  await mainAlert.getByRole('button', { name: '关闭提示' }).click();

  await openRuntimeSettings(page);
  await install.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'error', code: 'local_runtime_cancelled' }));
  await expect(page.locator('#localRuntimeProgress')).toBeHidden();
  await expect(page.locator('#status')).toContainText('安装已取消');
  await expect(page.locator('#errorNotice')).toBeHidden();

  await install.click();
  await failInstall();
  await expect(settingsAlert).toBeVisible();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'error', code: 'ffmpeg_missing' }));
  await expect(settingsAlert).toHaveCount(0);
  await expect(mainAlert.locator('#errorNoticeAction')).toHaveText('FFmpeg 配置项');
  await expect(settings).toBeVisible();

  await install.click();
  await page.locator('#navTranscribe').click();
  await failInstall();
  await expect(mainAlert).toContainText('本地运行环境安装失败');
  const requests = await page.evaluate(() => window.__runtimeRequests);
  expect(requests.length).toBeGreaterThanOrEqual(2);
  const managedId = await page.evaluate(() => window.MAWLauncher.config.providers
    .find(provider => provider.id === 'local').models.find(model => !model.hidden).id);
  expect(requests.map(request => request.modelId)).toContain(managedId);
  expect(requests.every(payload => payload.modelId === '' || payload.modelId === managedId)).toBe(true);

  await openRuntimeSettings(page);
  await page.evaluate(() => { window.__runtimeStartResult = { ok: false, error: 'could not start installer' }; });
  await install.click();
  await expect(settingsAlert).toContainText('could not start installer');
  await settingsAlert.getByRole('button', { name: '关闭提示' }).click();
  await expect(settingsAlert).toHaveCount(0);
  await expect(mainAlert).toBeHidden();
  await expect(page.locator('#settingsButton')).toBeFocused();
});

test('reopening settings shows the same local ASR install report without another failure', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 480, height: 560 });
  await mockLocalRuntimeBackend(page);
  await openRuntimeSettings(page);
  await page.locator('#installLocalRuntime').click();
  await page.locator('#navTranscribe').click();

  await page.evaluate(() => {
    window.__runtimeBackend = { status: 'broken', ready: false };
    window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'local_runtime_install_failed', detail: 'failure while settings were closed',
      errorContext: { version: '1.11.4-test', occurredAt: '2026-11-20T12:34:56Z' },
    });
  });
  const mainAlert = page.locator('.shell-scroll > #errorNotice');
  const settings = page.locator('#pageSettings');
  const alert = settings.getByRole('alert');
  await expect(settings).toBeHidden();
  await expect(mainAlert).toContainText('failure while settings were closed');
  const originalCard = await mainAlert.elementHandle();

  await page.locator('#settingsButton').press('Enter');
  await expect(alert).toContainText('failure while settings were closed');
  expect(await alert.evaluate((el, original) => el === original, originalCard)).toBe(true);
  await expect(page.locator('#settingsRuntimeTab')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(alert.locator('#errorNoticeDetails')).toBeFocused();
  await alert.getByRole('button', { name: '复制错误报告' }).click();
  expect(await page.evaluate(() => window.__runtimeReports[0])).toContain('2026-11-20T12:34:56Z');
  await page.keyboard.press('Escape');
  await expect(mainAlert.getByRole('button', { name: '已复制' })).toBeVisible();
  await expect(page.locator('#settingsButton')).toBeFocused();

  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="qwen"]').click();
  await page.locator('#openDashscopeRegionSettings').press('Enter');
  await expect(page.locator('#settingsLlmTab')).toBeFocused();
  await expect(alert.getByRole('button', { name: '已复制' })).toBeVisible();
  await settings.locator('.settings-page').screenshot({ path: testInfo.outputPath('reopened-install-report.png') });
  await expect(alert).toBeInViewport({ ratio: 1 });
  const gaps = await alert.evaluate((card) => ({
    above: card.getBoundingClientRect().top - document.getElementById('settingsTabList').getBoundingClientRect().bottom,
    below: document.getElementById('settingsLlmPanel').getBoundingClientRect().top - card.getBoundingClientRect().bottom,
    scrollTop: card.parentElement.scrollTop,
  }));
  expect(gaps.above).toBeGreaterThanOrEqual(8);
  expect(gaps.below).toBeGreaterThanOrEqual(8);
  expect(gaps.scrollTop).toBe(0);
  console.log(`Reopened error layout: above=${gaps.above}px, below=${gaps.below}px`);

  await page.evaluate(() => window.MAWLauncher.openSettings('asrPresetRootSection', 'asrPresetRoot'));
  await expect(page.locator('#settingsGeneralTab')).toBeFocused();
  await expect(alert).toBeInViewport({ ratio: 1 });

  await page.keyboard.press('Escape');
  await expect(mainAlert).toBeVisible();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'error', code: 'ffmpeg_missing' }));
  await page.locator('#settingsButton').press('Enter');
  await expect(alert).toHaveCount(0);
  await expect(mainAlert.locator('#errorNoticeAction')).toHaveText('FFmpeg 配置项');
});

for (const scenario of ['worker failure in settings', 'start refusal moved to launcher', 'unrelated error']) {
  test(`local ASR runtime retry clears only install reports: ${scenario}`, async ({ page }) => {
    await mockLocalRuntimeBackend(page);
    await openRuntimeSettings(page);
    const install = page.locator('#installLocalRuntime');
    const progress = page.locator('#localRuntimeProgress');
    const settings = page.locator('#pageSettings');
    const alert = settings.getByRole('alert');
    const mainAlert = page.locator('.shell-scroll > #errorNotice');

    if (scenario === 'worker failure in settings') {
      await install.click();
      await page.evaluate(() => window.MAWLauncher.onBackendEvent({
        type: 'error', code: 'local_runtime_install_failed', detail: 'installer failed',
      }));
      await expect(alert).toContainText('installer failed');
      await install.click();
    } else if (scenario === 'start refusal moved to launcher') {
      await page.evaluate(() => { window.__runtimeStartResult = { ok: false, error: 'could not start installer' }; });
      await install.click();
      await expect(alert).toContainText('could not start installer');
      await page.evaluate(() => { delete window.__runtimeStartResult; });
      await install.click();
      await page.locator('#navTranscribe').click();
      await expect(mainAlert).toBeVisible();
      await expect(mainAlert).toContainText('could not start installer');
    } else {
      await install.click();
      await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'error', code: 'ffmpeg_missing' }));
      await expect(mainAlert.locator('#errorNoticeAction')).toHaveText('FFmpeg 配置项');
    }

    await page.evaluate(() => {
      window.__runtimeBackend = { status: 'ready', ready: true };
      window.MAWLauncher.onBackendEvent({ type: 'localRuntimeReady', runtime: window.__runtimeBackend });
    });
    await expect(page.locator('#status')).toContainText('本地模型支持已安装完成');
    await expect(page.locator('#localRuntimeStatus')).toHaveText('本地运行环境已就绪');
    await expect(progress).toBeHidden();

    if (scenario === 'unrelated error') {
      await page.locator('#navTranscribe').click();
      await expect(mainAlert).toBeVisible();
      await expect(mainAlert.locator('#errorNoticeAction')).toHaveText('FFmpeg 配置项');
    } else {
      await expect(mainAlert).toBeAttached();
      await expect(mainAlert).toBeHidden();
      if (scenario === 'worker failure in settings') await expect(settings).toBeVisible();
    }
  });
}

test('settings fades follow the active panel after scrolling a longer tab', async ({ page }, info) => {
  await page.setViewportSize({width: 1100, height: 1080});
  await gotoLauncher(page);
  await page.locator('#settingsButton').click();
  const scroll = page.locator('.settings-scroll');
  const topFade = () => scroll.evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue('--settings-top-fade')));
  await scroll.evaluate(el => { el.scrollTop = 320; });
  await expect.poll(topFade).toBeGreaterThan(0);
  await page.locator('#settingsProcessingTab').click();
  await expect.poll(() => scroll.evaluate(el => el.scrollHeight - el.clientHeight)).toBe(0);
  await expect(scroll).toHaveCSS('mask-image', 'none');
  await expect.poll(topFade).toBe(0);
  await scroll.screenshot({path: info.outputPath('settings-short.png')});
  await page.locator('#settingsGeneralTab').click();
  await expect.poll(topFade).toBe(0);
  await scroll.evaluate(el => { el.scrollTop = 180; });
  await expect.poll(topFade).toBeGreaterThan(0);
});

test('runtime upgrade and alignment model states distinguish files, validation, and dependencies', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1',
    JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await openLauncher(page);
  await page.evaluate(() => {
    const names = ['faster_whisper', 'funasr', 'qwen_asr', 'jieba', 'torch', 'torchaudio', 'quapeaks', 'sherpa_onnx', 'soundfile'];
    window.MAWLauncher.config.localRuntime = {
      status: 'broken',
      ready: false,
      runtimeVersion: '6',
      path: 'D:\\Demo\\local-runtime',
      modelCachePath: 'D:\\Demo\\model-cache',
      inventory: {
        status: 'broken',
        ready: false,
        runtimeVersionExpected: '7',
        runtimeVersionInstalled: '6',
        pythonVersionExpected: '3.11',
        pythonVersionInstalled: '3.11',
        manifestStatus: 'ready',
        installedAt: 0,
        components: names.map((name) => ({ name, required: true, installed: true })),
      },
    };
  });
  await page.locator('#navTranscribe').click();
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="local"]').click();
  await page.locator('#asrModelDone').click();
  await openRuntimeSettings(page);

  await expect(page.locator('#localRuntimeStatus')).toContainText('运行环境需要升级：6 → 7');
  await expect(page.locator('#localRuntimeHint')).toHaveText('已检测到依赖文件：9/9，尚未完成新版环境验证。');
  await expect(page.locator('#installLocalRuntime')).toHaveText('升级并验证运行环境');
  await page.locator('#toggleLocalRuntimeInventory').click();
  await expect(page.locator('#localRuntimeInventory')).toContainText('需要升级：6 → 7');
  await expect(page.locator('#localRuntimeInventory')).toContainText('依赖组件 (9/9)');
  const runtimeGap = await page.locator('.repair-row').evaluate((row) => {
    const hint = row.querySelector('#localRuntimeHint').getBoundingClientRect();
    const button = row.querySelector('#installLocalRuntime').getBoundingClientRect();
    const style = getComputedStyle(row);
    return { vertical: button.top >= hint.bottom ? button.top - hint.bottom : 0, rowGap: parseFloat(style.rowGap) };
  });
  expect(runtimeGap.rowGap).toBeGreaterThanOrEqual(8);
  if (runtimeGap.vertical > 0) expect(runtimeGap.vertical).toBeGreaterThanOrEqual(8);
  console.log(`Runtime upgrade layout spacing: vertical=${runtimeGap.vertical}px, wrapped row gap=${runtimeGap.rowGap}px`);
  await testInfo.attach('runtime-upgrade-spacing', { body: JSON.stringify(runtimeGap), contentType: 'application/json' });
  await page.locator('#localRuntimePanel').screenshot({ path: testInfo.outputPath('runtime-upgrade-status.png') });

  await page.evaluate(() => {
    const inventory = window.MAWLauncher.config.localRuntime.inventory;
    inventory.components = inventory.components.map((component) => component.name === 'qwen_asr' ? { ...component, installed: false } : component);
  });
  await page.locator('#refreshLocalRuntime').click();
  await expect(page.locator('#localRuntimeHint')).toHaveText('已检测到依赖文件：8/9，升级时会补齐缺失文件并验证新版环境。');
  await page.evaluate(() => window.MAWLauncher.openSettings('alignmentModelSettingsSection'));
  const aligner = page.locator('#localAlignmentModelList [data-model-id="qwen3-forced-aligner-0.6b"]');
  await expect(aligner).toContainText('未下载 · 缺少依赖');
  const modelLayout = await aligner.evaluate(el => {
    const box = selector => el.querySelector(selector).getBoundingClientRect();
    const title = box('.local-model-list-title'), status = box('.local-model-list-status');
    const note = box('.local-model-list-note');
    return { gap: status.left - title.right, noteRight: note.right, statusRight: status.right, statusHeight: status.height };
  });
  expect(modelLayout.gap).toBeGreaterThanOrEqual(8);
  expect(modelLayout.noteRight).toBeGreaterThanOrEqual(modelLayout.statusRight - 1);
  expect(modelLayout.statusHeight).toBeLessThan(24);
  await expect(page.locator('#localAlignmentModelStatus')).toContainText('未下载 · 缺少依赖');
  const setup = page.locator('#localAlignmentModelStatus button');
  await expect(setup).toHaveText('前往本地运行环境');
  await expect(page.locator('#localAlignmentModelDetails')).toContainText('升级并验证运行环境');
  expect(await setup.evaluate(button => {
    const hint = document.querySelector('#localAlignmentModelDetails .hint');
    return hint.getBoundingClientRect().top - button.getBoundingClientRect().bottom;
  })).toBeGreaterThanOrEqual(8);
  const recognitionModel = await page.evaluate(() => window.MAWLauncher.config.providers
    .find((item) => item.id === 'local').models.find((model) => !model.supportsWordTimestamps).id);
  await page.locator('#navTranscribe').click();
  await page.locator('#asrConfigure').click();
  await page.locator('#model').selectOption(recognitionModel);
  await page.evaluate(() => {
    const select = document.getElementById('recognitionAlignmentModel');
    select.value = 'qwen3-forced-aligner-0.6b';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#recognitionAlignmentModelStatus')).toContainText('未下载 · 缺少依赖');
  await expect(page.locator('#recognitionAlignmentModelStatus button')).toHaveText('本地运行环境');
  await page.locator('#openRecognitionAlignmentSettings').click();
  await expect(page.locator('#settingsModelsTab')).toHaveAttribute('aria-selected', 'true');
  await expect(aligner).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#alignmentModelSettingsSection').screenshot({ path: testInfo.outputPath('alignment-model-dependency-status.png') });
});

test('MOSS API key and credit links share one callout', async ({ page }, testInfo) => {
  await gotoLauncher(page);
  await page.locator('#asrConfigure').click();
  await page.evaluate(() => {
    window.openedKeyUrls = [];
    window.open = url => { window.openedKeyUrls.push(url); };
  });
  await page.locator('#asrProviders [data-provider="moss"]').click();
  const callout = page.locator('.key-hint-callout');
  await expect(callout).toHaveText('在 MOSS 控制台 获取或查看 API Key；在 MOSS Create 可领取免费积分 ↗', { useInnerText: true });
  await callout.locator('#openKeyUrl').click();
  await callout.locator('#mossCreditsUrl').click();
  await expect.poll(() => page.evaluate(() => window.openedKeyUrls)).toEqual([
    'https://platform.moss.cn/app/api-keys', 'https://create.moss.cn/',
  ]);
  const gap = await callout.evaluate(node => node.getBoundingClientRect().top
    - document.getElementById('saveSettings').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#apiKeyField').screenshot({ path: testInfo.outputPath('moss-key-callout.png') });
  await page.locator('#asrModelDone').click();
  await page.locator('#settingsButton').click();
  await page.locator('#interfaceLanguage').selectOption('en');
  await page.keyboard.press('Escape');
  await page.locator('#asrConfigure').click();
  await expect(callout).toHaveText('Get or view an API Key from MOSS Console and claim free credits at MOSS Create ↗', { useInnerText: true });
  await page.locator('#asrModelDone').click();
  await page.locator('#settingsButton').click();
  await page.locator('#interfaceLanguage').selectOption('zh');
  await page.keyboard.press('Escape');
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="qwen"]').click();
  await expect(callout.locator('#mossCreditsUrl')).toBeHidden();
  await expect(callout).toContainText('获取或查看 API Key ↗');
});

test('OpenAI ASR exposes official and OpenRouter models with a conditional Custom input', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navTranscribe').click();
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="openai"]').click();

  await expect(page.locator('#provider option[value="openai"]')).toHaveText('OpenAI 格式通用接口');
  await expect(page.locator('#model')).toHaveValue('whisper-1');
  await expect(page.locator('#model option')).toHaveCount(8);
  expect(await page.locator('#model option').allTextContents()).toEqual([
    'whisper-1',
    'gpt-4o-transcribe',
    'gpt-4o-mini-transcribe',
    'gpt-transcribe（支持关键词）',
    'gpt-4o-transcribe-diarize（说话人分离）',
    'whisper-large-v3-turbo（OpenRouter）',
    'whisper-large-v3（OpenRouter）',
    '自定义（Custom）',
  ]);
  await expect(page.locator('#openaiModelField')).toBeHidden();
  await expect(page.locator('#openKeyUrl')).toHaveText('OpenAI 官方');
  await expect(page.locator('#openKeyHintOr')).toHaveText(' 或 ');
  await expect(page.locator('#openRouterKeyUrl')).toHaveText('OpenRouter');
  await expect(page.locator('#keyHintSuffix')).toHaveText('获取 API Key');

  await page.locator('#openaiBaseUrl').fill('https://openrouter.ai/api/v1');
  await expect(page.locator('#modelNote')).toContainText('OpenRouter 参考价');
  await page.locator('#openaiBaseUrl').fill('https://api.openai.com/v1');
  await expect(page.locator('#modelNote')).not.toContainText('OpenRouter 参考价');
  await expect(page.locator('#modelNote')).toContainText('OpenAI 官方参考价');
  await page.locator('#openaiBaseUrl').fill('https://relay.example/v1');
  await expect(page.locator('#modelNote')).not.toContainText('参考价');

  await page.locator('#openaiBaseUrl').fill('https://api.openai.com/v1');
  await page.locator('#model').selectOption('gpt-transcribe');
  await page.locator('#asrTermsTab').click();
  await expect(page.locator('#openaiAdvancedOptions')).toBeVisible();
  await expect(page.locator('#openaiPromptField')).toBeVisible();
  await expect(page.locator('#openaiKeywordsField')).toBeVisible();
  await expect(page.locator('#openaiDiarizationField')).toBeHidden();

  await page.locator('#asrServiceTab').click();
  await page.locator('#model').selectOption('gpt-4o-transcribe-diarize');
  await expect(page.locator('#openaiPromptField')).toBeHidden();
  await expect(page.locator('#openaiKeywordsField')).toBeHidden();
  await expect(page.locator('#openaiDiarizationField')).toBeVisible();
  await expect(page.locator('#openaiDiarizationUnsupported')).toBeHidden();
  await page.locator('#openaiBaseUrl').fill('https://openrouter.ai/api/v1');
  await expect(page.locator('#openaiDiarizationUnsupported')).toBeVisible();

  await page.locator('#model').selectOption('custom-asr');
  await expect(page.locator('#openaiModelField')).toBeVisible();
  await expect(page.locator('label[for="openaiModel"]')).toHaveText('自定义 ASR 模型名');
  await page.locator('#openaiModel').fill('my-custom-model');
  await page.locator('#model').selectOption('gpt-4o-mini-transcribe');
  await expect(page.locator('#openaiModelField')).toBeHidden();
  await page.locator('#model').selectOption('custom-asr');
  await expect(page.locator('#openaiModel')).toHaveValue('my-custom-model');
});

test('cloud ASR models show provider-specific price hints', async ({ page }) => {
  // This journey tests the native bridge fallback and prices, not the startup tip.
  await page.addInitScript(() => localStorage.setItem(
    'maw.new-features.launcher.v1', JSON.stringify({ enabled: false, seen: [], recent: '' })));
  // Retain the native 1800ms fallback journey.
  await openLauncher(page, { realTimeStartup: true });

  // A host arriving after fallback must not replace the settled bridge.
  const lateReady = await page.evaluate(async () => {
    const config = window.MAWLauncher.config;
    window.__lateHostCalls = 0;
    window.pywebview = { api: { get_config: async () => {
      window.__lateHostCalls += 1;
      return { lateHost: true };
    } } };
    window.dispatchEvent(new Event('pywebviewready'));
    const result = await window.MAWLauncher.callBackend('get_config');
    return { calls: window.__lateHostCalls, sameConfig: config === window.MAWLauncher.config,
      lateHost: Boolean(result.lateHost) };
  });
  expect(lateReady).toEqual({ calls: 0, sameConfig: true, lateHost: false });
  await page.locator('#navTranscribe').click();

  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="qwen"]').click();
  await expect(page.locator('#modelNote')).toContainText('阿里云百炼参考价');

  await page.locator('#asrProviders [data-provider="soniox"]').click();
  await expect(page.locator('#modelNote')).toContainText('Soniox 参考价');

  await page.locator('#asrProviders [data-provider="openai"]').click();
  await expect(page.locator('#modelNote')).toContainText('OpenAI 官方参考价');
});

test('project and official website hero links open their configured URLs', async ({ page }, testInfo) => {
  await gotoLauncher(page);
  await page.evaluate(() => {
    window.__openedUrls = [];
    window.open = (url) => {
      window.__openedUrls.push(String(url));
      return null;
    };
  });

  // 改版阶段 2：GitHub 与教程视频移入导航底部的「帮助」菜单。
  await page.locator('#helpButton').click();
  await page.locator('#homeLink').click();
  await expect(page.locator('#helpMenu')).toBeHidden();
  await page.locator('#helpButton').click();
  const website = page.locator('#websiteLink');
  await expect(website).toHaveText('官网');
  await website.locator('..').screenshot({ path: testInfo.outputPath('launcher-website.png') });
  await website.click();

  await expect.poll(() => page.evaluate(() => window.__openedUrls)).toEqual([
    'https://github.com/Moyf/moys-asr-workflow',
    'https://moyf.github.io/moys-asr-workflow/',
  ]);
  await page.locator('#settingsButton').click();
  await page.locator('#interfaceLanguage').selectOption('en');
  await page.keyboard.press('Escape');
  await expect(website).toHaveText('Website');
});

test('support link opens the sponsor QR modal and closes on Escape or backdrop', async ({ page }) => {
  await gotoLauncher(page);

  await page.locator('#supportLink').click();
  await expect(page.locator('#supportModal')).toBeVisible();
  await expect(page.locator('#supportModal .support-qr')).toHaveAttribute('src', /support-qr\.png$/);
  await expect(page.locator('#supportModal .support-desc')).toContainText('前往B站小店赞助');
  await expect(page.locator('#supportModal .support-note')).toHaveText([
    '软件免费使用，但我为此花了非常多的心血 ❤️',
    '你的支持将帮助 Moy 把它做得更好  :)',
  ]);

  await page.keyboard.press('Escape');
  await expect(page.locator('#supportModal')).toBeHidden();

  await page.locator('#supportLink').click();
  await expect(page.locator('#supportModal')).toBeVisible();
  await page.locator('#supportBackdrop').click({ position: { x: 5, y: 5 } });
  await expect(page.locator('#supportModal')).toBeHidden();
});

for (const route of ['browser drop zone', 'native media field', 'native mixed drop', 'project field', 'batch drop zone']) {
  test(`single MOSP subtitle routing: ${route}`, async ({ page }, testInfo) => {
    await gotoLauncher(page);
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\keep.wav' }));
    await expect(page.locator('#mediaPath')).toHaveValue('D:\\Demo\\keep.wav');
    const project = 'D:\\Demo\\incoming.MOSP';
    const files = route === 'native mixed drop' ? [project, 'D:\\Demo\\other.wav'] : [project];
    if (route === 'batch drop zone') await page.locator('#navBatch').click();
    if (route === 'project field') {
      await page.locator('#navProjects').click();
      await page.locator('#projectChoose').click();
    }
    const target = route === 'project field' ? '#jsonPath'
      : route === 'batch drop zone' ? '#batchDropZone'
        : route.startsWith('native') ? '#mediaPath' : '#dropZone';
    await page.locator(target).evaluate((node, { route, files }) => {
      if (route.startsWith('native')) window.MAWLauncher.backend = 'real';
      const transfer = new DataTransfer();
      for (const path of files) {
        const file = new File(['test'], path.split('\\').at(-1));
        Object.defineProperty(file, 'path', { value: path });
        transfer.items.add(file);
      }
      for (const type of ['dragenter', 'dragover', 'drop']) {
        node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
      }
      if (route.startsWith('native')) {
        for (const path of files) window.MAWLauncher.onBackendEvent({
          type: path.endsWith('.wav') ? 'dropMedia' : 'dropJson', path, fileCount: files.length, targetId: node.id,
        });
      }
    }, { route, files });

    if (['browser drop zone', 'native media field'].includes(route)) {
      await expect(page.locator('#pageToolbox')).toBeVisible();
      await expect(page.locator('#toolboxPostprocessPrimaryTab')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('#toolboxInputPath')).toHaveValue(project);
      const notice = page.locator('#toolboxInputDropNotice');
      await expect(notice).toBeVisible();
      await expect(notice).toHaveText('已将 MOSP 工程载入字幕处理');
      await expect(page.locator('#mediaPath')).toHaveValue('D:\\Demo\\keep.wav');
      await expect(page.locator('#jsonPath')).toHaveValue('');
      const spacing = await notice.evaluate(node => node.getBoundingClientRect().top -
        node.closest('#toolboxInputDropZone').querySelector('.path-row').getBoundingClientRect().bottom);
      expect(spacing).toBeGreaterThanOrEqual(8);
      await page.locator('#pageToolbox').screenshot({ path: testInfo.outputPath('mosp-drop.png') });
    } else {
      await expect(page.locator('#pageToolbox')).toBeHidden();
      if (route === 'project field') await expect(page.locator('#jsonPath')).toHaveValue(project);
    }
  });
}

test('delayed native MOSP events use their own drop target', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\keep.wav' }));
  await expect(page.locator('#mediaPath')).toHaveValue('D:\\Demo\\keep.wav');
  await page.evaluate(() => {
    window.MAWLauncher.backend = 'real';
    const first = 'D:\\Demo\\editor.mosp';
    const second = 'D:\\Demo\\subtitle.mosp';
    for (const [id, path] of [['jsonPath', first], ['mediaPath', second]]) {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['test'], path.split('\\').at(-1)));
      const field = document.getElementById(id);
      for (const type of ['dragover', 'drop']) {
        field.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
      }
    }
    window.MAWLauncher.onBackendEvent({ type: 'dropJson', path: first, targetId: 'jsonPath', fileCount: 1 });
    window.MAWLauncher.onBackendEvent({ type: 'dropJson', path: second, targetId: 'mediaPath', fileCount: 1 });
  });
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Demo\\editor.mosp');
  await expect(page.locator('#toolboxInputPath')).toHaveValue('D:\\Demo\\subtitle.mosp');
});

test('OCR video source follows a newly dropped video media', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#toolboxOcrTab').click();
  await page.locator('#ocrVideoPath').fill('D:\\Demo\\1.mov');
  await page.evaluate(() => {
    const jsonPath = document.getElementById('jsonPath');
    jsonPath.value = 'D:\\Demo\\previous.mosp';
    jsonPath.dispatchEvent(new Event('input', { bubbles: true }));
    window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\new-video.mp4' });
  });

  await expect(page.locator('#mediaPath')).toHaveValue('D:\\Demo\\new-video.mp4');
  await expect(page.locator('#ocrVideoPath')).toHaveValue('D:\\Demo\\new-video.mp4');
  await expect.poll(async () => page.evaluate(() => {
    const step = window.MAWLauncher.config?.postprocessAutoPlan?.steps?.find((item) => item.id === 'ocr');
    return [step?.videoPath || '', step?.videoPathMode || ''];
  })).toEqual(['', 'auto']);
});

test('automatic OCR video source is not persisted as a manual override', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navTranscribe').click();
  await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'D:\\Demo\\1.mov');

  const ocrStep = await page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload()
    .steps.find((step) => step.id === 'ocr'));
  expect(ocrStep.videoPath).toBe('');
  expect(ocrStep.videoPathMode).toBe('auto');

  await page.evaluate(() => {
    window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\2.mov' });
  });
  await expect(page.locator('#ocrVideoPath')).toHaveValue('D:\\Demo\\2.mov');
});

test('automatic subtitle burning follows the selected video', async ({ page }) => {
  // 烧录默认不在显示列表：先通过可见步骤偏好加入，再验证它跟随媒体。
  await page.addInitScript(() => {
    localStorage.setItem('maw.launcher.postprocess.visible_steps', JSON.stringify(['replace', 'proofread', 'resegment', 'translate', 'burn']));
  });
  await openLauncher(page);
  await page.locator('#navTranscribe').click();
  await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'D:\\Demo\\clip.mp4');
  await page.locator('#autoPostprocessEnabled').check();
  await expect(page.locator('[data-auto-step-row="burn"]')).toBeVisible();
  await expect(page.locator('[data-auto-step-row="burn"]')).toContainText('烧录字幕');

  await page.locator('#autoStepBurn').check();

  await expect(page.locator('#autoStepBurnStatus')).toHaveClass(/ready/);
  await expect(page.locator('#autoStepBurnHint')).toContainText('clip.mp4');
  await page.locator('#postprocessSheetDone').click();
  await expect(page.locator('#singleVideo')).toBeChecked();
  await page.locator('#singleVideo').uncheck();
  await expect(page.locator('#autoStepBurn')).not.toBeChecked();
  await page.locator('#singleVideo').check();
  await expect(page.locator('#configureAutoBurn')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (
    window.MAWLauncher.getAutoPostprocessPayload().steps.find((step) => step.id === 'burn')
  ))).toMatchObject({ id: 'burn', enabled: true, videoEncoder: 'auto' });
});

test('waveform tool sends the selected and container-default audio tracks', async ({ page }) => {
  // Given: the toolbox media has two tracks and track 2 is the container default.
  await openLauncher(page);
    await page.locator('#toolboxWaveformTab').click();
  await page.evaluate(() => {
    window.__waveformCalls = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      window.__waveformCalls.push({ method, payload });
      if (method === 'probe_audio_tracks') {
        return {
          ok: true,
          tracks: [
            { audioIndex: 0, title: 'Voice', default: false },
            { audioIndex: 1, title: 'Mix', default: true },
          ],
        };
      }
      if (method === 'generate_waveform_project') {
        return { ok: true, projectPath: 'D:\\Demo\\clip.waveform.mosp', warnings: [] };
      }
      return { ok: true };
    };
    const media = document.getElementById('toolboxUtilityMediaPath');
    media.value = 'D:\\Demo\\clip.mp4';
    media.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(page.locator('#toolboxAudioTrack')).toHaveValue('1');
  await page.locator('#toolboxAudioTrack').selectOption('0');

  // When: a waveform-only project is generated for the non-default track.
  await page.locator('#generateWaveform').click();

  // Then: cache identity carries both the selected track and the real default.
  await expect.poll(() => page.evaluate(() => (
    window.__waveformCalls.find(({ method }) => method === 'generate_waveform_project')?.payload
  ))).toEqual({
    mediaPath: 'D:\\Demo\\clip.mp4',
    audioTrack: 0,
    defaultAudioTrack: 1,
    generateSpectral: false,
  });
});

test('unsupported translation target survives loading until a language is selected', async ({ page }) => {
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  config.postprocessProviders.forEach(provider => Object.assign(provider, { verified: true, hasApiKey: true, hasBaseUrl: true, hasModel: true }));
  config.postprocessAutoPlan = { enabled: true, steps: [{ id: 'translate', enabled: true, target: 'ja' }] };
  await page.addInitScript(initial => {
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined :
      async () => method === 'get_config' ? initial : { ok: true } }) };
  }, config);
  await gotoLauncher(page, { reload: true });
  await page.locator('#configureAutoTranslate').click();
  const target = page.locator('#toolboxTranslateTarget');
  await expect(target).toHaveValue('ja');
  const current = () => page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload().steps.find(s => s.id === 'translate').target);
  expect(await current()).toBe('ja');
  await expect(target).toBeVisible();
  await expect(target.locator('option:checked')).toBeDisabled();
  await target.selectOption('en');
  expect(await current()).toBe('en');
});

test('translation merge option follows manual and automatic translation controls', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });
  await page.locator('#navAI').click();
  await page.locator('#toolboxProofreadTab').click();

  const manualOptions = page.locator('#postprocessTranslationOptions');
  await expect(manualOptions).toBeHidden();
  await expect(page.locator('#postprocessMergeBilingual')).not.toBeChecked();

  await page.locator('#toolboxLlmTab').click();
  await page.locator('#toolboxTranslateTarget').selectOption('en');
  await expect(manualOptions).toBeVisible();
  await expect(page.locator('#postprocessMergeBilingual')).not.toBeChecked();
  await expect(page.locator('#postprocessTranslationOptions [data-i18n="backfill_subtitles_hint"]')).toHaveText('只翻译外文语句，已是目标语言的句子保持原样。');
  await page.locator('#toolboxProofreadTab').click();
  await expect(manualOptions).toBeHidden();
  await page.locator('#navTranscribe').click();

  await page.evaluate(() => {
    const provider = window.MAWLauncher.config.postprocessProviders.find((item) => item.id === 'deepseek');
    Object.assign(provider, { verified: true, hasApiKey: true, hasBaseUrl: true, hasModel: true });
    window.__savedPlans = [];
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'save_postprocess_plan') window.__savedPlans.push(JSON.parse(JSON.stringify(payload.plan)));
      return original(method, payload);
    };
  });
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoStepTranslate').check();
  // 已配置的翻译步骤开启后直接打开抽屉，从这里跳回同一个 AI 表单。
  await page.locator('#postprocessSheetToolbox').click();
  await expect(page.locator('#navAI')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#toolboxLlmTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#postprocessTranslationOptions')).toBeVisible();
  await expect(page.locator('#postprocessMergeBilingual')).not.toBeChecked();

  await page.locator('#postprocessMergeBilingual').check();
  await expect(page.locator('#postprocessBilingualOrder')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (
    window.MAWLauncher.getAutoPostprocessPayload().steps.find((step) => step.id === 'translate')?.mergeBilingual
  ))).toBe(true);

  await page.locator('#postprocessMergeBilingual').uncheck();
  await expect(page.locator('#postprocessBilingualOrder')).toBeHidden();
  await page.locator('#postprocessBackfill').check();
  await expect.poll(() => page.evaluate(() => {
    const step = window.MAWLauncher.getAutoPostprocessPayload().steps.find((item) => item.id === 'translate');
    return [step?.mergeBilingual, step?.embedTranslations];
  })).toEqual([false, true]);

  await page.locator('#navTranscribe').click();
  await page.locator('#autoStepTranslate').uncheck();
  await expect.poll(() => page.evaluate(() => (
    window.MAWLauncher.getAutoPostprocessPayload().steps.find((step) => step.id === 'translate')?.enabled
  ))).toBe(false);
});

test('translation language filter defaults on, persists, syncs and reaches requests', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navAI').click();
  await page.evaluate(() => {
    Object.assign(window.MAWLauncher.config.postprocessProviders.find(p => p.id === 'deepseek'),
      { verified: true, hasApiKey: true, hasBaseUrl: true, hasModel: true });
    window.__filterPlans = [];
    window.__filterRequests = [];
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'get_config' && payload?.postprocessOnly) return { postprocessProviders: structuredClone(window.MAWLauncher.config.postprocessProviders) };
      if (method === 'save_postprocess_plan') window.__filterPlans.push(payload.plan);
      if (method === 'run_llm_postprocess') {
        window.__filterRequests.push(payload);
        return { ok: false, error: 'test stopped before sending to a model' };
      }
      return original(method, payload);
    };
  });
  await page.locator('#toolboxLlmTab').click();
  await page.locator('#toolboxTranslateTarget').selectOption('zh');
  await expect(page.locator('#postprocessSkipTarget')).toBeChecked();
  await page.locator('#postprocessSkipTarget').uncheck();
  await expect(page.locator('#autoTranslateSkipTarget')).not.toBeChecked();
  await expect.poll(() => page.evaluate(() => window.__filterPlans.at(-1)?.steps
    .find(s => s.id === 'translate')?.skipTargetLanguage)).toBe(false);
  await page.locator('#toolboxInputPath').fill('source.mosp');
  await page.locator('#runLlmPostprocess').click();
  await expect.poll(() => page.evaluate(() => window.__filterRequests.at(-1)?.skipTargetLanguage)).toBe(false);
  const filterGap = () => page.locator('#postprocessSkipTarget').evaluate(input => {
    const title = document.getElementById(input.getAttribute('aria-labelledby'));
    const hint = document.getElementById(input.getAttribute('aria-describedby'));
    return hint.getBoundingClientRect().top - title.getBoundingClientRect().bottom;
  });
  expect(await filterGap()).toBeGreaterThanOrEqual(8);
  await page.locator('#postprocessSkipTarget').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '.artifacts/translation-filter-manual.png' });
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoStepTranslate').check();
  // Enabling an already verified step opens its configuration drawer.
  await expect(page.locator('#postprocessSheet')).toBeVisible();
  await page.locator('#postprocessSkipTarget').check();
  await expect(page.locator('#autoTranslateSkipTarget')).toBeChecked();
  await expect(page.locator('#postprocessSkipTarget')).toBeChecked();
  await expect.poll(() => page.evaluate(() => window.__filterPlans.at(-1)?.steps
    .find(s => s.id === 'translate')?.skipTargetLanguage)).toBe(true);
  expect(await filterGap()).toBeGreaterThanOrEqual(8);
  await page.locator('#postprocessSkipTarget').scrollIntoViewIfNeeded();
  await page.screenshot({ path: '.artifacts/translation-filter-auto.png' });
  await page.locator('#postprocessSheetDone').click();
  await page.locator('#autoStepTranslate').uncheck();
  await expect(page.locator('#autoTranslateSkipTargetField')).toBeHidden();
});

test('automatic LLM setup highlights test connection until clicked', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(async () => {
    await window.MAWLauncher.callBackend('save_postprocess_settings', { providerId: 'deepseek', apiKey: 'demo-key' });
    const provider = window.MAWLauncher.config.postprocessProviders.find((item) => item.id === 'deepseek');
    Object.assign(provider, {
      verified: false,
      hasApiKey: true,
      hasBaseUrl: true,
      hasModel: true,
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
    });
  });

  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoStepTranslate').click();
  await expect(page.locator('#autoStepTranslate')).not.toBeChecked();
  await page.locator('#asrApiPrompt button').click();
  await expect(page.locator('#asrApiSheet #llmProvider')).toHaveValue('deepseek');
  await expect(page.locator('#pageSettings')).toBeHidden();
  await expect(page.locator('#testLlmConnection')).toHaveClass(/attention/);
  await expect.poll(() => page.locator('#testLlmConnection').evaluate((element) => getComputedStyle(element).animationIterationCount)).toBe('infinite');

  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async (method) => (
      method === 'test_postprocess_connection'
        ? { ok: true, saved: true, verified: true, maskedApiKey: 'sk-…mock' }
        : { ok: true }
    );
  });
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#testLlmConnection')).not.toHaveClass(/attention/);
});

test('verified custom loopback without a key can enable an automatic LLM step', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(() => {
    const item = window.MAWLauncher.config.postprocessProviders.find(item => item.id === 'custom2');
    Object.assign(item, { verified: false, hasApiKey: false, apiKeyRequired: true, hasBaseUrl: false, hasModel: false });
    window.MAWLauncher.callBackend = async method => method === 'test_postprocess_connection'
      ? { ok: true, saved: true, verified: true, apiKeyRequired: false, maskedApiKey: '' }
      : { ok: true };
  });
  // 未填 URL 的 custom2 不在工具箱下拉，需要先在设置页补填。
  await expect(page.locator('#postprocessProvider option[value="custom2"]')).toHaveCount(0);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#llmProvider').selectOption('custom2');
  await page.locator('#llmApiKey').fill('');
  await page.locator('#llmBaseUrl').fill('http://127.0.0.1:1234/v1');
  await page.locator('#llmModel').fill('local-model');
  await page.locator('#testLlmConnection').click();
  // 连接成功（已保存 URL）后，工具箱下拉出现该槽位。
  await expect(page.locator('#postprocessProvider option[value="custom2"]')).toHaveCount(1);
  await page.evaluate(() => window.MAWLauncher.closeSettings());
  await page.locator('#autoPostprocessEnabled').check();
  await page.evaluate(() => {
    const select = document.getElementById('postprocessProvider');
    select.value = 'custom2';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.locator('#autoStepProofread').click();
  await expect(page.locator('#autoStepProofread')).toBeChecked();
  expect(await page.evaluate(() => window.MAWLauncher.config.postprocessProviders.find(item => item.id === 'custom2').hasApiKey)).toBe(false);
});

test('blank LLM form fields use the effective connection and save response', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(() => {
    const item = window.MAWLauncher.config.postprocessProviders.find(item => item.id === 'deepseek');
    Object.assign(item, { verified: false, hasApiKey: true, hasBaseUrl: true, hasModel: true });
    window.llmFallbackCalls = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (['test_postprocess_connection', 'save_postprocess_settings'].includes(method)) {
        window.llmFallbackCalls.push({ method, payload });
        return { ok: true, saved: true, verified: true, apiKeyRequired: true, maskedApiKey: 'sk-…mock', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' };
      }
      return { ok: true };
    };
  });
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#autoStepProofread').click();
  await page.locator('#asrApiPrompt button').click();
  await expect(page.locator('#asrApiSheet')).toBeVisible();
  await page.locator('#llmBaseUrl').fill('');
  await page.locator('#llmModel').fill('');
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#autoStepProofread')).toBeChecked();
  await expect(page.locator('#llmBaseUrl')).toHaveValue('https://api.deepseek.com');
  await expect(page.locator('#llmModel')).toHaveValue('deepseek-flash');
  await page.locator('#postprocessSheetDone').click();
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#llmBaseUrl').fill('');
  await page.locator('#llmModel').fill('');
  await page.locator('#saveLlmSettings').click();
  await expect(page.locator('#llmBaseUrl')).toHaveValue('https://api.deepseek.com');
  await expect(page.locator('#llmModel')).toHaveValue('deepseek-flash');
  expect(await page.evaluate(() => {
    const item = window.MAWLauncher.config.postprocessProviders.find(item => item.id === 'deepseek');
    return [item.hasBaseUrl, item.hasModel, item.verified];
  })).toEqual([true, true, true]);
  for (const { payload } of await page.evaluate(() => window.llmFallbackCalls)) {
    expect(payload.baseUrl).toBe('');
    expect(payload.model).toBe('');
  }
});

test('system notifications are disabled by default and announce enabling', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });

  await expect(page.locator('#notifyOnComplete')).not.toBeChecked();
  await page.locator('#settingsButton').click();
  await page.locator('#notifyOnComplete').check();

  await expect.poll(() => page.evaluate(() => window.__mockNotifications || [])).toEqual([
    { title: '系统通知已启用', message: '之后任务完成或失败时会提醒你。' },
  ]);

  await page.locator('#notifyOnComplete').uncheck();
  await expect.poll(() => page.evaluate(() => (window.__mockNotifications || []).length)).toBe(1);
});

test('single transcription notifications report completion and failure', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });
  await page.evaluate(() => {
    window.MAWLauncher.config.notifyOnComplete = true;
    window.__mockNotifications = [];
  });

  await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'D:\\Demo\\clip.mp4');
  await page.locator('#outputFolder').fill('D:\\Demo');
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('sk-mock-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();
  await expect.poll(() => page.evaluate(() => window.__mockNotifications || [])).toEqual([
    { title: '转写完成', message: '已生成 clip.srt' },
  ]);

  await page.evaluate(() => { window.__mockNotifications = []; });
  await page.locator('#start').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error', code: 'transcription_failed', detail: 'service exploded',
  }));
  await expect.poll(() => page.evaluate(() => window.__mockNotifications || [])).toEqual([
    {
      title: '转写失败',
      message: '文件 clip.mp4 处理失败：转写失败，本次任务已停止。请查看日志后修正问题，再重新尝试。 service exploded',
    },
  ]);

  // The delayed mock completion is a late event after failure and must not notify again.
  await page.waitForTimeout(1_000);
  await expect.poll(() => page.evaluate(() => (window.__mockNotifications || []).length)).toBe(1);
});

test('batch failure notifications summarize outcomes', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });
  await page.evaluate(() => {
    document.getElementById('apiKey').value = 'test-key';
    window.MAWLauncher.config.notifyOnComplete = true;
    window.__mockNotifications = [];
    window.MAWLauncher.callBackend = async () => ({ ok: true });
  });
  await page.locator('#navBatch').click();
  await page.evaluate(() => {
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', {
      value: { files: [{ path: 'D:\\Demo\\first.mp3' }, { path: 'D:\\Demo\\second.mp3' }] },
    });
    document.getElementById('mediaCard').dispatchEvent(drop);
  });
  await page.locator('#startBatch').click();

  await page.evaluate(() => {
    window.MAWLauncher.onBackendEvent({ type: 'batch_started', total: 2 });
    window.MAWLauncher.onBackendEvent({
      type: 'batch_done',
      status: 'failed',
      total: 2,
      outcomes: [{ id: 'batch-1', status: 'done', srtPath: 'D:\\Demo\\first.srt' }],
    });
  });

  await expect.poll(() => page.evaluate(() => window.__mockNotifications || [])).toEqual([
    { title: '批量转写失败', message: '成功 1 个，失败 1 个。' },
  ]);
});

async function openManagedTranscription(page, predictDelivery = false) {
  await gotoLauncher(page);
  const initial = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(({ config, predictDelivery }) => {
    window.__stopped = [];
    let starts = 0;
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'open_containing_folder' || method === 'open_postprocess_folder') {
        window.__openedResult = [method, payload];
        return { ok: true };
      }
      if (method === 'get_server_status' && window.__holdStatus) {
        window.__holdStatus = false;
        await new Promise(resolve => { window.__releaseStatus = resolve; });
        return { ok: true, running: false };
      }
      if (method === 'start_transcription') {
        const taskId = (starts++ ? 'e' : 'f').repeat(32);
        (window.__requestedOutputs ??= []).push(payload.srtPath);
        if (window.__refuseStart) {
          window.MAWLauncher.onBackendEvent({
            type: 'done', taskId: 'f'.repeat(32), result: { srtPath: 'D:\\Other\\denied.srt' },
          });
          return { ok: false, code: 'background_task_busy' };
        }
        if (window.__earlyCompletion) {
          window.MAWLauncher.onBackendEvent({
            type: 'done', taskId, result: { jsonPath: 'D:\\Demo\\final.mosp', srtPath: 'D:\\Demo\\final.srt' },
          });
          window.MAWLauncher.onBackendEvent({ type: 'error', taskId: 'f'.repeat(32), code: 'postprocess_failed' });
          return { ok: true, taskId, outputPath: 'D:\\Demo\\predicted.srt' };
        }
        if (predictDelivery) return { ok: true, taskId, outputPath: 'D:\\Demo\\one-MAW-' + taskId + '\\one.srt' };
        return { ok: true, taskId };
      }
      if (method === 'cancel_transcription') window.__stopped.push(payload);
      if (method === 'get_background_tasks') return { ok: true, tasks: [
        { taskId: 'b'.repeat(32), kind: 'transcription', state: 'interrupted', mediaName: 'one.wav', canResume: true },
        { taskId: 'c'.repeat(32), kind: 'batch', state: 'partial', canResume: true },
      ] };
      if (method === 'resume_background_task') {
        window.__resumed = payload;
        return { ok: true, taskId: payload.taskId };
      }
      return { ok: true, running: false };
    } }) };
  }, { config: initial, predictDelivery });
  await gotoLauncher(page, { reload: true });
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.wav' }));
  await page.locator('#outputFolder').fill('D:\\Demo');
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('sk-mock-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();
}

test('generating again keeps sibling delivery folders and honours an edited output', async ({ page }) => {
  await openManagedTranscription(page, true);
  for (const letter of ['f', 'e']) {
    await page.evaluate(char => {
      const taskId = char.repeat(32);
      const folder = 'D:\\Demo\\one-MAW-' + taskId + '\\';
      window.MAWLauncher.onBackendEvent({
        type: 'done', taskId, taskState: 'succeeded',
        result: { jsonPath: folder + 'one.mosp', srtPath: folder + 'one.srt', completionManifestPath: folder + 'completion.json' },
      });
    }, letter);
    await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\one-MAW-' + letter.repeat(32) + '\\one.srt');
    await expect(page.locator('#outputFolder')).toHaveValue('D:\\Demo');
    if (letter === 'e') await page.locator('#outputFolder').fill('D:\\Edited');
    await page.locator('#start').click();
  }
  expect(await page.evaluate(() => window.__requestedOutputs)).toEqual([
    'D:\\Demo\\one.srt', 'D:\\Demo\\one.srt', 'D:\\Edited\\one.srt',
  ]);
});

test('Launcher targets the admitted transcription ID and distinguishes partial delivery', async ({ page }, testInfo) => {
  await openManagedTranscription(page);
  await page.locator('#stop').click();
  expect(await page.evaluate(() => window.__stopped)).toEqual([{ taskId: 'f'.repeat(32) }]);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error', code: 'transcription_cancelled', taskId: 'f'.repeat(32),
  }));
  await page.locator('#start').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'done', taskState: 'partial', taskId: 'e'.repeat(32),
    result: { jsonPath: 'D:\\Demo\\one.mosp', srtPath: 'D:\\Demo\\one.srt' },
  }));
  await expect(page.locator('#status')).toHaveText(/^部分完成(?:，|$)/u);
  await page.locator('#mediaCard').screenshot({ path: testInfo.outputPath('partial-result.png') });
  await expect(page.locator('#transcriptionArtwork')).toHaveAttribute('data-state', 'partial');
  await expect(page.getByRole('img', { name: '部分完成' })).toBeVisible();
  await expect(page.locator('#workflowReadiness')).toHaveText('部分完成');
  await expect(page.locator('#transcriptionResultTitle')).toHaveText('部分完成');
  await expect(page.locator('#transcriptionResultFiles')).toContainText('one.mosp');
  await expect(page.locator('#openResultFolder')).toBeVisible();
  await page.locator('#closeTranscriptionResult').click();
  await expect(page.locator('#taskProgress')).toBeHidden();
});

test('the accepted task owns its terminal event even when the bridge responds last', async ({ page }) => {
  await openManagedTranscription(page);
  await page.evaluate(() => {
    for (const type of ['done', 'error', 'background_task_finished']) {
      window.MAWLauncher.onBackendEvent({
        type, taskId: 'a'.repeat(32), taskState: 'partial', result: { srtPath: 'D:\\Other\\stale.srt' },
      });
    }
  });
  await expect(page.locator('#stop')).toBeVisible();
  await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\one.srt');
  await page.locator('#stop').click();
  await page.evaluate(() => {
    window.MAWLauncher.onBackendEvent({ type: 'error', code: 'transcription_cancelled', taskId: 'f'.repeat(32) });
    window.__earlyCompletion = true;
  });
  await page.locator('#start').click();
  await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\final.srt');
  await expect(page.locator('#transcriptionArtwork')).toHaveAttribute('data-state', 'done');
  await expect(page.locator('#stop')).toBeHidden();
});

test('a late server check from a partial result cannot replace the next running status', async ({ page }) => {
  await openManagedTranscription(page);
  await page.evaluate(() => {
    window.__holdStatus = true;
    window.MAWLauncher.onBackendEvent({
      type: 'done', taskState: 'partial', taskId: 'f'.repeat(32),
      result: { jsonPath: 'D:\\Demo\\one.mosp', srtPath: 'D:\\Demo\\one.srt' },
    });
  });
  await page.waitForFunction(() => typeof window.__releaseStatus === 'function');
  await page.locator('#start').click();
  await expect(page.locator('#stop')).toBeEnabled();
  const running = await page.locator('#status').innerText();
  await page.evaluate(async () => {
    window.__releaseStatus();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(page.locator('#status')).toHaveText(running);
  await expect(page.locator('#stop')).toBeVisible();
});

test('a rejected admission cannot replay a previous worker result', async ({ page }) => {
  await openManagedTranscription(page);
  await page.evaluate(() => {
    window.MAWLauncher.onBackendEvent({ type: 'error', code: 'transcription_cancelled', taskId: 'f'.repeat(32) });
    window.__refuseStart = true;
  });
  await page.locator('#start').click();
  await expect(page.locator('#stop')).toBeHidden();
  await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\one.srt');
  await expect(page.locator('#transcriptionResult')).toBeHidden();
  await expect(page.locator('#errorNotice')).toBeVisible();
});

test('managed results separate reports, debug output and retained steps', async ({ page }, testInfo) => {
  await openManagedTranscription(page);
  const files = page.locator('#transcriptionResultFiles');
  const result = { jsonPath: 'D:\\Demo\\one.mosp', srtPath: 'D:\\Demo\\one.srt',
    comparisonPath2: 'D:\\Demo\\one.comparison-02.html', comparisonPath: 'D:\\Demo\\one.comparison-01.html',
    rawPath: 'D:\\Demo\\one.local-debug.json', postprocessRunDirectory: 'D:\\Stage\\postprocess',
    completionManifestPath: 'D:\\Demo\\completion.json' };
  await page.evaluate(value => {
    window.MAWLauncher.onBackendEvent({ type: 'postprocess_pipeline', stage: 'step_done', step: 'cleanup' });
    window.MAWLauncher.onBackendEvent({ type: 'done', taskState: 'succeeded', taskId: 'f'.repeat(32), result: value });
  }, result);
  const intermediate = page.getByRole('button', { name: '打开中间文件夹' });
  await expect(intermediate).toBeVisible();
  const fileLabels = files.locator('.result-file');
  await expect(fileLabels).toHaveText(['最终工程one.mosp', '最终字幕one.srt', '其他文件one.local-debug.json',
    '其他文件one.comparison-01.html', '其他文件one.comparison-02.html']);
  await files.getByRole('button', { name: 'one.comparison-01.html' }).click();
  expect(await page.evaluate(() => window.__openedResult)).toEqual(['open_containing_folder', { path: result.comparisonPath }]);
  await intermediate.click();
  expect(await page.evaluate(() => window.__openedResult)).toEqual(['open_postprocess_folder', { directory: result.postprocessRunDirectory }]);
  await page.locator('#openResultFolder').click();
  expect(await page.evaluate(() => window.__openedResult)).toEqual(['open_containing_folder', { path: result.srtPath }]);
  for (const width of [1120, 760]) {
    await page.setViewportSize({ width, height: 800 });
    const panel = page.locator('#taskProgress');
    await expect.poll(() => panel.evaluate(node => {
      const links = Array.from(node.querySelectorAll('.result-file')).map(link => link.getBoundingClientRect());
      const chain = node.querySelector('#transcriptionResultChain').getBoundingClientRect();
      return node.scrollWidth <= node.clientWidth + 1 && links.every((box, i) => !i || box.top - links[i - 1].bottom >= 8)
        && chain.top - links.at(-1).bottom >= 8;
    })).toBe(true);
    await panel.screenshot({ path: testInfo.outputPath('managed-result-' + width + '.png') });
  }
  await page.locator('#start').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'done', taskId: 'e'.repeat(32), result: { srtPath: 'D:\\Demo\\new.srt' },
  }));
  await expect(intermediate).toHaveCount(0);
  await expect(fileLabels).toHaveText(['最终字幕new.srt']);
});

test('a failed managed run retries only the identified task after confirmation', async ({ page }) => {
  await openManagedTranscription(page);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error', code: 'postprocess_failed', canRetry: true, taskId: 'f'.repeat(32),
    originalSrtPath: 'D:\\Demo\\one.srt',
  }));
  await page.locator('#retryPostprocess').click();
  await expect(page.locator('#batchConfirmYes')).toBeVisible();
  expect(await page.evaluate(() => window.__resumed)).toBeUndefined();
  await page.locator('#batchConfirmYes').click();
  await expect(page.locator('#taskProgress [aria-current="step"] span:first-child')).toHaveText('后处理');
  expect(await page.evaluate(() => window.__resumed)).toEqual({ taskId: 'f'.repeat(32), confirmed: true });
});

test('resuming a different task with the same filename leaves the selected media outputs alone', async ({ page }) => {
  await openManagedTranscription(page);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'done', taskState: 'succeeded', taskId: 'f'.repeat(32),
    result: { jsonPath: 'D:\\Demo\\one.mosp', srtPath: 'D:\\Demo\\one.srt' },
  }));
  const history = page.locator('#backgroundTaskHistory');
  await history.locator('summary').click();
  const resume = history.getByRole('button', { name: '继续未完成步骤' });
  await resume.first().click();
  await page.locator('#batchConfirmYes').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'done', taskState: 'succeeded', taskId: 'b'.repeat(32),
    result: { jsonPath: 'D:\\Other\\one.mosp', srtPath: 'D:\\Other\\one.srt' },
  }));
  await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\one.srt');
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Demo\\one.mosp');
  await expect(page.locator('#transcriptionResult')).toBeHidden();
  await expect(page.locator('#openFolder')).toBeHidden();

  await resume.last().click();
  await page.locator('#batchConfirmYes').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'background_task_finished', taskId: 'c'.repeat(32), taskState: 'partial',
  }));
  await expect(page.locator('#transcriptionArtwork')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('#workflowStages')).toBeHidden();
  await expect(page.locator('#status')).toHaveText('部分完成');
});


test('batch notifications distinguish partial post-processing with and without final outcomes', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });
  await page.evaluate(() => {
    window.MAWLauncher.config.notifyOnComplete = true;
    window.__mockNotifications = [];
    const emit = window.MAWLauncher.onBackendEvent;
    const item = { id: 'batch-1', status: 'done', postprocessStatus: 'partial' };
    emit({ type: 'batch_started', total: 2 });
    emit({ type: 'batch_done', status: 'done', outcomes: [item, { id: 'batch-2', status: 'done' }] });
    emit({ type: 'batch_started', total: 2 });
    emit({ type: 'batch_item', ...item });
    emit({ type: 'batch_done', status: 'failed' });
  });
  await expect.poll(() => page.evaluate(() => window.__mockNotifications)).toEqual([
    { title: '部分完成', message: '批量处理：成功 1 个，部分完成 1 个，失败 0 个。' },
    { title: '批量转写失败', message: '批量处理：成功 0 个，部分完成 1 个，失败 1 个。' },
  ]);
});

test('cancelling a transcription stays quiet', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });
  await page.evaluate(() => {
    window.MAWLauncher.config.notifyOnComplete = true;
    window.__mockNotifications = [];
  });

  await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'D:\\Demo\\cancelled.mp4');
  await page.locator('#outputFolder').fill('D:\\Demo');
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('sk-mock-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();
  await page.locator('#stop').click();
  await expect(page.locator('#status')).toHaveText('转写已停止。');
  expect(await page.locator('.workflow-footer-status').getAttribute('data-state')).not.toBe('failed');
  await page.waitForTimeout(1_000);

  await expect.poll(() => page.evaluate(() => window.__mockNotifications || [])).toEqual([]);
});

test('Utilities use the vertical grouped tool navigation with arrow-key navigation', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#toolboxAlignmentTab').click();
  await expect(page.locator('#toolboxToolNav')).toHaveAttribute('aria-orientation', 'vertical');
  await expect(page.locator('#toolboxToolNav .toolbox-tab:visible')).toHaveCount(10);

  // 媒体工具依次为文稿匹配、烧录、口播对齐、提取音频、生成波形、画面热词提取；隐藏的媒体重组不参与键盘导航。
  await page.locator('#toolboxWaveformTab').press('ArrowDown');
  await expect(page.locator('#toolboxOcrTermsTab')).toBeFocused();
  await expect(page.locator('#toolboxOcrTermsPanel')).toBeVisible();
  await page.locator('#toolboxAlignmentTab').click();
  await page.locator('#toolboxAlignmentTab').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#toolboxExtractAudioTab')).toBeFocused();
  await expect(page.locator('#toolboxExtractAudioPanel')).toBeVisible();
  await expect(page.locator('#toolboxAlignmentPanel')).toBeHidden();

  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#toolboxAlignmentTab')).toBeFocused();
  await expect(page.locator('#toolboxAlignmentPanel')).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#toolboxBurnSubtitleTab')).toBeFocused();
  await expect(page.locator('#toolboxBurnSubtitlePanel')).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#toolboxScriptAlignmentTab')).toBeFocused();
  await expect(page.locator('#toolboxScriptAlignmentPanel')).toBeVisible();
});

test('FFmpeg media log stays above the utility notice and renders the latest progress', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#toolboxBurnSubtitleTab').click();

  await page.evaluate(() => {
    for (let frame = 1; frame <= 5; frame += 1) {
      window.MAWLauncher.onBackendEvent({
        type: 'media_tool_log',
        message: `frame=${frame} fps=24.0 time=00:00:01.75 speed=1.2x`,
      });
    }
  });

  await expect(page.locator('#toolboxMediaLog')).toBeVisible();
  await expect(page.locator('#toolboxMediaLogText')).toHaveText(
    'frame=3 fps=24.0 time=00:00:01.75 speed=1.2x\nframe=4 fps=24.0 time=00:00:01.75 speed=1.2x\nframe=5 fps=24.0 time=00:00:01.75 speed=1.2x',
  );
  expect(await page.evaluate(() => (
    document.getElementById('toolboxMediaLog').compareDocumentPosition(document.querySelector('#toolboxBurnSubtitlePanel .toolbox-notice'))
      & Node.DOCUMENT_POSITION_FOLLOWING
  ))).toBeTruthy();
});

test('green-screen burn accepts subtitles without a video source and optional source audio', async ({ page }, testInfo) => {
  await openLauncher(page);
    await page.locator('#toolboxBurnSubtitleTab').click();
  await page.evaluate(() => {
    window.__greenBurnCalls = [];
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'run_burn_subtitles') {
        window.__greenBurnCalls.push(payload);
        return { ok: true, mediaPath: 'D:\\Demo\\captions.green-screen.mp4' };
      }
      return original(method, payload);
    };
  });
  await expect(page.locator('#toolboxGreenScreenAudioField')).toBeHidden();
  await page.locator('#toolboxGreenScreen').check();
  await expect(page.locator('#toolboxGreenScreenAudioField')).toBeVisible();
  await expect(page.locator('#toolboxGreenScreenIncludeAudio')).not.toBeChecked();
  await expect(page.locator('#toolboxUtilityMediaDropZone')).toBeVisible();
  await expect(page.locator('#toolboxUtilityMediaDropZone')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#toolboxUtilityMediaPath')).toBeDisabled();
  await expect(page.locator('#pickToolboxUtilityMedia')).toBeDisabled();
  await expect(page.locator('#runBurnSubtitle')).toHaveText('生成绿幕视频');
  const option = page.locator('.toolbox-green-screen-option');
  const fieldGap = await option.locator('#toolboxGreenScreenSizeField').evaluate((element) =>
    element.getBoundingClientRect().top - element.previousElementSibling.getBoundingClientRect().bottom);
  expect(fieldGap).toBeGreaterThanOrEqual(8);
  const hintGap = await option.locator('[data-i18n="toolbox_green_screen_hint"]').evaluate((element) =>
    element.getBoundingClientRect().top - element.previousElementSibling.getBoundingClientRect().bottom);
  expect(hintGap).toBeGreaterThanOrEqual(8);
  await page.locator('#toolboxBurnSubtitlePath').fill('D:\\Demo\\captions.ass');
  await page.locator('#runBurnSubtitle').click();
  await expect.poll(() => page.evaluate(() => window.__greenBurnCalls.length)).toBe(1);
  const call = await page.evaluate(() => window.__greenBurnCalls[0]);
  expect(call).toMatchObject({ mediaPath: '', subtitlePath: 'D:\\Demo\\captions.ass', greenScreen: true,
    greenScreenIncludeAudio: false });
  await expect(page.locator('#toolboxUtilityMediaPath')).toHaveValue('D:\\Demo\\captions.green-screen.mp4');
  await page.locator('#toolboxGreenScreenIncludeAudio').check();
  await expect(page.locator('#toolboxUtilityMediaPath')).toBeEnabled();
  await page.locator('#toolboxUtilityMediaPath').fill('D:\\Demo\\voice.wav');
  const audioGap = await page.locator('#toolboxGreenScreenAudioField').evaluate(el => {
    const audio = el.getBoundingClientRect(), previous = el.previousElementSibling.getBoundingClientRect();
    return Math.max(audio.left - previous.right, audio.top - previous.bottom);
  });
  expect(audioGap).toBeGreaterThanOrEqual(8);
  console.log(`Launcher green screen spacing: ${JSON.stringify({ fieldGap, hintGap, audioGap })}`);
  await page.screenshot({ path: testInfo.outputPath('green-screen-audio-option.png') });
  await page.locator('#runBurnSubtitle').click();
  await expect.poll(() => page.evaluate(() => window.__greenBurnCalls.length)).toBe(2);
  expect(await page.evaluate(() => window.__greenBurnCalls[1])).toMatchObject({
    mediaPath: 'D:\\Demo\\voice.wav', greenScreen: true, greenScreenIncludeAudio: true });
  await page.locator('#toolboxGreenScreenIncludeAudio').uncheck();
  await page.locator('#toolboxWaveformTab').click();
  await expect(page.locator('#toolboxUtilityMediaPath')).toBeEnabled();
  await expect(page.locator('#pickToolboxUtilityMedia')).toBeEnabled();
  await page.locator('#toolboxBurnSubtitleTab').click();
  await expect(page.locator('#toolboxUtilityMediaPath')).toBeDisabled();
  await page.locator('#toolboxGreenScreen').uncheck();
  await expect(page.locator('#toolboxGreenScreenAudioField')).toBeHidden();
  await expect(page.locator('#toolboxUtilityMediaPath')).toBeEnabled();
  await expect(page.locator('#pickToolboxUtilityMedia')).toBeEnabled();
  await expect(page.locator('#runBurnSubtitle')).toHaveText('烧录字幕');
});

test('Launcher settings switch between accessible tabs and deep links', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });

  await page.locator('#settingsButton').click();

  const tabs = page.locator('#settingsTabList [role="tab"]');
  await expect(tabs).toHaveCount(6);
  await expect(page.locator('#settingsTabList')).toHaveAttribute('aria-label', '设置分类');
  await expect(page.locator('#settingsGeneralPanel')).toBeVisible();
  await expect(page.locator('#settingsLlmPanel')).toBeHidden();
  await expect(page.locator('#settingsLlmTab')).toHaveText('大语言模型');

  const settingsCard = page.locator('#pageSettings .settings-page');
  const initialCard = await settingsCard.boundingBox();
  const initialScroll = await page.locator('.settings-scroll').evaluate((element) => ({
    clientWidth: element.clientWidth,
    scrollbarGutter: getComputedStyle(element).scrollbarGutter,
  }));

  await page.locator('#settingsLlmTab').click();
  await expect(page.locator('#settingsLlmTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#settingsLlmPanel')).toBeVisible();
  await expect(page.locator('#settingsGeneralPanel')).toBeHidden();
  const llmCard = await settingsCard.boundingBox();
  const llmScroll = await page.locator('.settings-scroll').evaluate((element) => element.clientWidth);
  expect(Math.abs(llmCard.y - initialCard.y)).toBeLessThan(1);
  expect(Math.abs(llmCard.height - initialCard.height)).toBeLessThan(1);
  expect(initialScroll.scrollbarGutter).toContain('stable');
  expect(llmScroll).toBe(initialScroll.clientWidth);

  await page.locator('#settingsLlmTab').press('ArrowUp');
  await expect(page.locator('#settingsRuntimeTab')).toBeFocused();
  await expect(page.locator('#settingsRuntimePanel')).toBeVisible();
  await page.locator('#settingsRuntimeTab').press('ArrowDown');
  await page.locator('#settingsLlmTab').press('ArrowDown');
  await expect(page.locator('#settingsModelsTab')).toBeFocused();
  await expect(page.locator('#settingsModelsPanel')).toBeVisible();
  await page.locator('#settingsModelsTab').press('ArrowDown');
  await expect(page.locator('#settingsAboutTab')).toBeFocused();
  await expect(page.locator('#settingsAboutPanel')).toBeVisible();
  await page.locator('#settingsAboutTab').press('ArrowDown');
  await expect(page.locator('#settingsGeneralTab')).toBeFocused();
  await expect(page.locator('#settingsGeneralPanel')).toBeVisible();
  await page.locator('#settingsGeneralTab').press('ArrowDown');
  await expect(page.locator('#settingsProcessingTab')).toBeFocused();
  await expect(page.locator('#settingsProcessingPanel')).toBeVisible();
  await page.locator('#settingsProcessingTab').press('End');
  await expect(page.locator('#settingsAboutTab')).toBeFocused();

  await page.evaluate(() => window.MAWLauncher.openSettings('ffmpegSettingsSection'));
  await expect(page.locator('#settingsRuntimeTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#ffmpegSettingsSection')).toBeVisible();

  // 窄窗口：分区导航折到内容上方，标签换行而不横向溢出。
  await page.setViewportSize({ width: 520, height: 520 });
  await gotoLauncher(page, { reload: true });
  await page.locator('#settingsButton').click();
  const tabLayout = await page.locator('#settingsTabList').evaluate((element) => {
    const style = getComputedStyle(element);
    return { direction: style.flexDirection, wrap: style.flexWrap, overflow: element.scrollWidth > element.clientWidth };
  });
  expect(tabLayout.direction).toBe('row');
  expect(tabLayout.wrap).toBe('wrap');
  expect(tabLayout.overflow).toBe(false);
});

test('Qwen regional settings use a narrow advanced link and live at the bottom of LLM settings', async ({ page }, testInfo) => {
  await page.addInitScript(() => sessionStorage.setItem('maw.new-features.launcher.session.v1', 'done'));
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });

  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="qwen"]').click();
  const regionalHint = page.locator('#dashscopeRegionHint');
  await expect(regionalHint).toBeVisible();
  expect(await regionalHint.evaluate((element) => {
    const style = getComputedStyle(element);
    return { gridColumnStart: style.gridColumnStart, gridColumnEnd: style.gridColumnEnd };
  })).toEqual({ gridColumnStart: '1', gridColumnEnd: '-1' });
  await expect(regionalHint.locator('button')).toHaveCount(1);
  await expect(regionalHint.locator('button')).toHaveText('百炼高级设置');
  await expect(page.locator('#dashscopeRegionOptions')).not.toHaveAttribute('open');
  await page.locator('#openDashscopeRegionSettings').click();
  await expect(page.locator('#pageSettings')).toBeVisible();
  await expect(page.locator('#settingsLlmTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#settingsRuntimeTab')).toHaveAttribute('aria-selected', 'false');
  await expect(page.locator('#dashscopeRegionPanel')).toBeVisible();
  await expect(page.locator('#dashscopeRegionOptions summary [data-i18n=settings_dashscope_region]')).toHaveText('阿里云百炼 地域设置');
  await expect(page.locator('#region')).toHaveValue('beijing');
  await expect(page.locator('#dashscopeRegionOptions')).toContainText('现有密钥可能无法使用');
  await page.locator('#region').selectOption('singapore');
  expect(await page.locator('#dashscopeRegionOptions').evaluate(el => {
    const top = el.querySelector('summary').getBoundingClientRect().bottom;
    return el.querySelector('[data-i18n="region_warning"]').getBoundingClientRect().top - top;
  })).toBeGreaterThanOrEqual(8);
  await page.locator('#dashscopeRegionPanel').screenshot({path: testInfo.outputPath('region.png')});
  await page.locator('#region').selectOption('beijing');
  expect(await page.locator('#dashscopeRegionPanel').evaluate((element) => element.parentElement?.id)).toBe('settingsLlmPanel');
});

test('Launcher keeps the length limit backend-only', async ({ page }) => {
  await gotoLauncher(page);

  await expect(page.locator('#lengthLimitField')).toHaveCount(0);
  await expect(page.locator('#lengthLimit')).toHaveCount(0);
  await page.locator('#recognitionExpand').click();
  await page.locator('#testRun').check();
  await expect(page.locator('#workflowReadiness')).toBeVisible();
});

test('segmentation settings live under Processing and validation opens that tab', async ({ page }) => {
  await gotoLauncher(page);

  await page.locator('#settingsButton').click();
  await page.locator('#settingsProcessingTab').click();
  await expect(page.locator('#settingsProcessingPanel')).toBeVisible();
  await expect(page.locator('#segmentationSettingsSection')).toBeVisible();
  await page.locator('#maxLen').fill('2');
  await page.locator('#minLen').fill('5');
  await page.locator('#navTranscribe').click();

  await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'D:\\Demo\\clip.mp4');
  await page.locator('#outputFolder').fill('D:\\Demo');
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('sk-mock-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();

  await expect(page.locator('#pageSettings')).toBeVisible();
  await expect(page.locator('#settingsProcessingTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#segmentationSettingsSection')).toBeVisible();
  await expect(page.locator('#maxLenError')).toHaveText('断句参数无效：请输入整数，并确保单句上限不小于短句合并值。');
});

test('does not start local transcription while model status is still checking', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="local"]').click();
  await expect(page.locator('#localModelSettingsEntry')).toBeVisible();
  await page.locator('#asrModelDone').click();
  await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'D:\\Demo\\clip.mp4');
  await page.locator('#outputFolder').fill('D:\\Demo');

  await page.evaluate(() => {
    const config = window.MAWLauncher.config;
    config.localRuntime = { status: 'ready', ready: true, path: '', pythonPath: '' };
    const local = config.providers.find((item) => item.id === 'local');
    const model = local.models.find((item) => item.id === document.querySelector('#model').value);
    model.localStatus = { status: 'checking', installed: false, canPrepare: false };
  });

  await page.locator('#start').click();
  await expect(page.locator('#status')).toHaveText('正在检查本地模型……');
  await expect(page.locator('#start')).toBeVisible();
  await expect(page.locator('#stop')).toBeHidden();
});

test('keeps local runtime events working after the page learns that installation is in progress', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1',
    JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await gotoLauncher(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="local"]').click();
  await page.locator('#asrModelDone').click();
  await openRuntimeSettings(page);
  await expect(page.locator('#localRuntimePanel')).toBeVisible();

  await page.evaluate(() => {
    const config = window.MAWLauncher.config;
    config.localRuntime = { status: 'installing', ready: false, path: 'D:\\Demo\\local-runtime', pythonPath: '' };
    window.MAWLauncher.onBackendEvent({
      type: 'localRuntimeProgress',
      stage: 'download', percent: 37,
      message: 'torch.whl · 37 MiB / 100 MiB · 37%',
    });
  });
  await expect(page.locator('#localRuntimeProgress')).toBeVisible();
  await expect.poll(() => page.locator('#localRuntimeProgressBar').getAttribute('style')).toContain('37%');
  await expect(page.locator('#localRuntimeProgressMessage')).toHaveText('下载当前文件 · torch.whl · 37 MiB / 100 MiB · 37%');

  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'localRuntimeProgress', stage: 'install', percent: null, message: 'Installing collected packages: torch',
  }));
  await expect(page.locator('#localRuntimeProgress .task-progress-track')).toHaveClass(/indeterminate/);
  await expect(page.locator('#localRuntimeProgressBar')).not.toHaveAttribute('style', /37%/);
  await expect(page.locator('#localRuntimeProgressMessage')).toHaveText('安装依赖 · Installing collected packages: torch');

  await page.locator('#toggleLocalRuntimeInventory').click();
  await expect(page.locator('#localRuntimeInventory .runtime-inventory-meta')).toBeVisible();
  const updates = await page.evaluate(() => {
    const inventory = document.querySelector('#localRuntimeInventory .runtime-inventory-meta');
    const progress = document.querySelector('#localRuntimeProgressMessage');
    const log = document.querySelector('#log');
    const observer = new MutationObserver(() => {});
    observer.observe(progress, { childList: true });
    observer.observe(log, { childList: true });
    window.MAWLauncher.onBackendEvents(Array.from({ length: 200 }, (_, index) => [
      { type: 'localRuntimeProgress', percent: 70, message: `Installing ${index}` },
      { type: 'log', message: `[runtime] Installing ${index}` },
    ]).flat());
    const records = observer.takeRecords();
    observer.disconnect();
    return {
      inventoryUnchanged: inventory === document.querySelector('#localRuntimeInventory .runtime-inventory-meta'),
      progressUpdates: records.filter(record => record.target === progress).length,
      logUpdates: records.filter(record => record.target === log).length,
      logLines: log.textContent.match(/^\[runtime\] Installing \d+$/gm)?.length,
    };
  });
  expect(updates).toEqual({ inventoryUnchanged: true, progressUpdates: 1, logUpdates: 1, logLines: 200 });
  await expect(page.locator('#localRuntimeProgressMessage')).toHaveText('Installing 199');
  const settingsScroll = page.locator('.settings-scroll');
  await settingsScroll.evaluate(node => { node.scrollTop = 0; });
  await settingsScroll.hover();
  await page.mouse.wheel(0, 350);
  await expect.poll(() => settingsScroll.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
  await page.locator('#toggleLocalRuntimeInventory').click();
  await expect(page.locator('#localRuntimeInventory')).toBeHidden();

  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'localRuntimeReady' }));
  await expect(page.locator('#status')).toHaveText('本地模型支持已安装完成');
});

test('alignment refresh preserves the independently installed local MOSS runtime', async ({ page }) => {
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initial => {
    const runtime = { ok: true, ready: true, status: 'ready', path: 'moss-runtime' };
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async () => {
      if (method === 'get_config') return { ...initial, localRuntime: runtime };
      if (method === 'get_local_runtime') return runtime;
      if (method === 'get_local_models') return { ok: true, runtime, models: [] };
      if (method === 'get_alignment_models') return { ok: true,
        models: initial.alignmentModels.map(model => ({ ...model, runtimeAvailable: false, status: 'missing' })),
        runtime: { ready: false, path: 'default-runtime' }, modelCacheRoot: '/alignment-scanned' };
      return { ok: true };
    } }) };
  }, config);
  await gotoLauncher(page, { reload: true });
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="local"]').click();
  await page.locator('#model').selectOption('moss-transcribe-diarize-local');
  await page.locator('#asrModelDone').click();
  await expect.poll(() => page.evaluate(() => window.MAWLauncher.config.localRuntime.path)).toBe('moss-runtime');
  await page.evaluate(() => {
    window.MAWLauncher.config.modelCacheRoot = '/before-refresh';
    window.MAWLauncher.openSettings('alignmentModelSettingsSection');
  });
  await expect.poll(() => page.evaluate(() => window.MAWLauncher.config.modelCacheRoot)).toBe('/alignment-scanned');
  expect(await page.evaluate(() => window.MAWLauncher.config.localRuntime)).toMatchObject({ ready: true, path: 'moss-runtime' });
});

test('runtime rescan retains inventory during delayed success and failure', async ({ page }) => {
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initial => {
    localStorage.setItem('maw.new-features.launcher.v1', JSON.stringify({ enabled: false, seen: [], recent: '' }));
    const state = window.scanTest = { pending: false, version: '1.0', fail: false };
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async () => {
      if (method === 'get_config') return initial;
      if (method === 'get_local_runtime') return { ok: true, status: 'ready', ready: true };
      if (method === 'get_local_runtime_inventory') {
        if (state.pending) await new Promise(resolve => { state.release = resolve; });
        return state.fail ? { ok: false, error: 'scan failed' } : {
          ok: true, inventory: { status: 'ready', runtimeVersionInstalled: state.version,
            components: [{ name: 'torch', installed: true }] },
        };
      }
      return { ok: true };
    } }) };
  }, config);
  await gotoLauncher(page, { reload: true });
  await openRuntimeSettings(page);
  await page.locator('#toggleLocalRuntimeInventory').click();
  const inventory = page.locator('#localRuntimeInventory');
  await expect(inventory).toContainText('1.0');
  await page.evaluate(() => { window.scanTest.pending = true; window.scanTest.version = '2.0'; });
  const settingsScroll = page.locator('.settings-scroll');
  await page.locator('#refreshLocalRuntime').click();
  await expect.poll(() => page.evaluate(() => typeof window.scanTest.release)).toBe('function');
  const scrollBefore = await settingsScroll.evaluate(node => node.scrollTop);
  await expect(inventory).toContainText('1.0');
  await expect(page.locator('#toggleLocalRuntimeInventory')).toHaveAttribute('aria-expanded', 'true');
  expect(await settingsScroll.evaluate(node => node.scrollTop)).toBe(scrollBefore);
  await page.evaluate(() => window.scanTest.release());
  await expect(inventory).toContainText('2.0');
  await page.evaluate(() => { window.scanTest.release = null; window.scanTest.fail = true; });
  await page.locator('#refreshLocalRuntime').click();
  await expect.poll(() => page.evaluate(() => typeof window.scanTest.release)).toBe('function');
  await expect(inventory).toContainText('2.0');
  await page.evaluate(() => window.scanTest.release());
  await expect(inventory).toContainText('scan failed');
  await expect(inventory.locator('.field-error')).toBeVisible();
  await expect(inventory).toContainText('2.0');
});

test('local runtime check sits above the local model settings entry and deep-links to the Runtime tab top', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="local"]').click();
  await expect(page.locator('#localRuntimeCheckField')).toBeVisible();
  const checkRow = await page.locator('#localRuntimeCheckField').boundingBox();
  const modelEntry = await page.locator('#localModelSettingsEntry').boundingBox();
  expect(checkRow.y + checkRow.height).toBeLessThan(modelEntry.y);
  await expect(page.locator('#localModelCachePathLine')).toContainText('模型缓存：D:\\Models\\MAW');
  await expect(page.locator('#localRuntimeCheckStatus')).toHaveText('本地运行环境未安装');
  await page.locator('#openLocalRuntimeSettings').click();
  await expect(page.locator('#pageSettings')).toBeVisible();
  await expect(page.locator('#settingsRuntimeTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#localRuntimePanel')).toBeVisible();
  // 深度链接落在 Runtime 面板顶部：内容区回到顶部，设置页外层不被滚动。
  await expect.poll(() => page.locator('.settings-scroll').evaluate((el) => el.scrollTop)).toBeLessThan(4);
  await expect.poll(() => page.locator('.settings-page').evaluate((el) => el.scrollTop)).toBe(0);
});

test('English mode localizes provider, model, and language labels from the backend config', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="local"]').click();

  await expect(page.locator('#provider option[value="local"]')).toHaveText('Local models (Beta)');
  await expect(page.locator('#model option[value="qwen3-asr-local"]')).toHaveText('Qwen3-ASR 0.6B (recommended)');
  await expect(page.locator('#modelNote')).toHaveText('Lightweight multilingual recognition with native word/character timestamps; shares the Qwen3-ForcedAligner cache.');
  await expect(page.locator('#language option').first()).toHaveText('Auto detect');
});

test('local runtime accepts a custom root directory in Settings', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#asrProviders [data-provider="local"]').click();
  await page.locator('#asrModelDone').click();
  await openRuntimeSettings(page);
  await expect(page.locator('#localRuntimePath')).toBeVisible();

  await page.locator('#localRuntimePath').fill('D:\\Demo\\custom-runtime');
  await page.locator('#localRuntimePath').dispatchEvent('change');

  await expect(page.locator('#localRuntimePaths')).toContainText('D:\\Demo\\custom-runtime');
  await expect(page.locator('#localRuntimePathError')).toHaveText('');

  await page.locator('#localRuntimePath').fill('D:\\演示\\运行环境');
  await page.locator('#localRuntimePath').dispatchEvent('change');

  await expect(page.locator('#localRuntimePathError')).toContainText('非 ASCII');
  await expect(page.locator('#localRuntimePath')).toHaveClass(/invalid/);
  await expect(page.locator('#localRuntimePaths')).not.toContainText('演示');
});

test('LLM settings refill the saved key and save only after a successful connection test', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navAI').click();
  await page.locator('#toolboxLlmTab').click();
  await page.locator('#openLlmSettings').click();
  await page.evaluate(async () => {
    await window.MAWLauncher.callBackend('save_postprocess_settings', {
      providerId: 'deepseek',
      apiKey: 'sk-saved-for-test',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
    });
    const select = document.querySelector('#postprocessProvider');
    select.value = 'zhipu';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    select.value = 'deepseek';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });

  await expect(page.locator('#llmApiKey')).toHaveValue('sk-saved-for-test');
  await expect(page.locator('#llmKeyStatus')).toBeHidden();
  await expect(page.locator('#postprocessProviderStatus')).toHaveText('DeepSeek · 密钥已配置');
  await page.locator('#llmApiKey').fill('sk-entered-for-test');
  await page.evaluate(() => {
    const callBackend = window.MAWLauncher.callBackend;
    window.__llmCalls = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'test_postprocess_connection' || method === 'save_postprocess_settings') {
        window.__llmCalls.push({ method, payload });
        if (method === 'test_postprocess_connection') return { ok: true, saved: true, verified: true, maskedApiKey: 'sk-…mock' };
      }
      return callBackend(method, payload);
    };
  });

  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toHaveText('连接成功（已自动保存到本地环境）');
  expect(await page.evaluate(() => window.__llmCalls.map(({ method }) => method))).toEqual([
    'test_postprocess_connection',
  ]);
  expect(await page.evaluate(() => window.__llmCalls[0].payload.save)).toBe(true);
  await expect(page.locator('#llmApiKey')).toHaveValue('sk-entered-for-test');
});

test('Get models reports invalid key format beside the key without a bridge traceback', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navAI').click();
  await page.locator('#toolboxLlmTab').click();
  await page.locator('#openLlmSettings').click();
  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async (method) => (
      method === 'get_postprocess_models'
        ? { ok: false, field: 'postprocessApiKey', code: 'api_key_invalid_format' }
        : { ok: true }
    );
  });
  await page.locator('#llmApiKey').fill('sk-demo中文');
  await page.locator('#getLlmModels').click();
  await expect(page.locator('#llmApiKeyError')).toContainText('API Key 格式不正确');
  await expect(page.locator('#llmSettingsSaveStatus')).toBeHidden();
  await expect(page.locator('#getLlmModels')).toBeEnabled();
});

test('Custom provider labels and missing-key errors follow the selected language', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navAI').click();

  const customOption = page.locator('#postprocessProvider option[value="custom"]');
  const settingsCustomOption = page.locator('#llmProvider option[value="custom"]');
  await expect(customOption).toHaveText('自定义接口（或本地模型）');
  await expect(settingsCustomOption).toHaveText('自定义接口（或本地模型）');

  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(customOption).toHaveText('Custom API (or local model)');
  await expect(settingsCustomOption).toHaveText('Custom API (or local model)');
  await page.locator('#toolboxLlmTab').click();
  await page.locator('#openLlmSettings').click();
  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async (method) => (
      method === 'test_postprocess_connection'
        ? { ok: false, field: 'postprocessApiKey', code: 'api_key_missing', detail: 'Post-processing API key is required.', error: 'Post-processing API key is required.' }
        : { ok: true }
    );
  });

  await page.locator('#llmApiKey').fill('');
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toHaveText('');
  await expect(page.locator('#llmSettingsSaveStatus')).toBeHidden();
  await expect(page.locator('#llmApiKeyError')).toHaveText('Enter an API Key, or save one first in Settings / API key.');
  await expect(page.locator('#llmApiKey')).toHaveClass(/invalid/);

  await page.locator('#llmProvider').selectOption('zhipu');
  await expect(page.locator('#llmApiKey')).not.toHaveClass(/invalid/);
  await expect(page.locator('#llmApiKeyError')).toHaveText('');

  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async (method) => (
      method === 'test_postprocess_connection'
        ? { ok: true, saved: true, verified: true, maskedApiKey: 'sk-…mock' }
        : { ok: true }
    );
  });
  await page.locator('#llmApiKey').fill('sk-success');
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toHaveText('Connection successful (saved to local environment automatically).');
  await expect(page.locator('#llmApiKeyError')).toHaveText('');
  await expect(page.locator('#llmApiKey')).not.toHaveClass(/invalid/);
});

test('adaptive reasoning follows host, catalog and model changes without a paid probe', async ({ page }, info) => {
  await gotoLauncher(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  const provider = page.locator('#llmProvider');
  const url = page.locator('#llmBaseUrl');
  const model = page.locator('#llmModel');
  const select = page.locator('#llmReasoningMode');
  const levels = () => select.evaluate(el => [...el.options].filter(o => !o.disabled && !o.hidden).map(o => o.value));
  await provider.selectOption('deepseek');
  await model.fill('deepseek-flash');
  expect(await levels()).toEqual(['off', 'auto', 'low', 'high', 'max']);
  await provider.selectOption('custom');
  await url.fill('https://api.openai.com/v1');
  await model.fill('gpt-6.3-astra');
  expect(await levels()).toEqual(['auto', 'low', 'medium', 'high', 'xhigh']);
  await select.selectOption('xhigh');
  await select.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('reasoning.png') });
  await model.fill('gpt-4o');
  expect(await levels()).toEqual(['auto']);
  await expect(select).toHaveValue('auto');
  await url.fill('https://openrouter.ai/api/v1');
  await expect(page.locator('#llmReasoningHint')).toContainText('未确认');
  await page.evaluate(() => {
    window.probes = 0;
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'get_postprocess_models') return {
        ok: true, models: ['vendor/chat', 'vendor/base'],
        reasoningEfforts: { 'vendor/chat': ['low', 'max'], 'vendor/base': [] },
      };
      if (method === 'test_postprocess_connection') window.probes++;
      if (method === 'save_postprocess_settings') {
        window.savedLevel = payload.reasoningMode;
        return { ok: true, ...payload };
      }
      return original(method, payload);
    };
  });
  await page.locator('#getLlmModels').click();
  await page.locator('#llmModelChoicesToggle').click();
  await page.locator('#llmModelOptions').getByText('vendor/chat').click();
  expect(await levels()).toEqual(['auto', 'low', 'max']);
  await expect(page.locator('#llmReasoningHint')).toContainText('接口返回');
  await select.selectOption('max');
  await page.locator('#saveLlmSettings').click();
  await expect.poll(() => page.evaluate(() => window.savedLevel)).toBe('max');
  await model.fill('vendor/base');
  expect(await levels()).toEqual(['auto']);
  await url.fill('https://another.example/v1');
  await expect(page.locator('#llmReasoningHint')).toContainText('未确认');
  await expect(page.locator('#llmModelChoicesToggle')).toBeHidden();
  expect(await page.evaluate(() => window.probes)).toBe(0);
});

test('adaptive reasoning ignores a late model catalog after editing the URL', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#llmProvider').selectOption('custom');
  await page.locator('#llmBaseUrl').fill('https://openrouter.ai/api/v1');
  await page.locator('#llmModel').fill('gpt-6.3-astra');
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = (method, payload) => method === 'get_postprocess_models'
      ? new Promise(resolve => { window.resolveModels = resolve; }) : original(method, payload);
  });
  await page.locator('#getLlmModels').click();
  await page.waitForFunction(() => !!window.resolveModels);
  await page.locator('#llmBaseUrl').fill('https://api.openai.com/v1');
  await page.evaluate(() => window.resolveModels({
    ok: true, models: ['gpt-6.3-astra'], reasoningEfforts: { 'gpt-6.3-astra': ['max'] },
  }));
  await expect(page.locator('#getLlmModels')).toBeEnabled();
  await expect(page.locator('#llmSettingsSaveStatus')).toHaveText('');
  await expect(page.locator('#llmReasoningMode')).toHaveAttribute('data-reasoning-source', 'model');
  await expect(page.locator('#llmModelChoicesToggle')).toBeHidden();
});

test('LLM tests after model selection explain provider failures and open only official docs', async ({ page }, testInfo) => {
  await gotoLauncher(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  const testButton = page.locator('#testLlmConnection');
  const key = page.locator('#llmApiKey');
  await expect(testButton).toHaveText('测试并保存');
  await expect(page.locator('#llmTestCostHint')).toContainText('云端服务可能计费');
  await key.scrollIntoViewIfNeeded();
  for (const width of [1280, 420]) {
    await page.setViewportSize({ width, height: 800 });
    const [keyBox, modelBox, hintBox, testBox, saveBox] = await Promise.all(
      [key, page.locator('#llmModel'), page.locator('#llmReasoningHint'), testButton, page.locator('#saveLlmSettings')]
        .map(el => el.boundingBox()));
    expect(modelBox.y - (keyBox.y + keyBox.height)).toBeGreaterThanOrEqual(8);
    expect(saveBox.y - (hintBox.y + hintBox.height)).toBeGreaterThanOrEqual(8);
    expect(testBox.x - (saveBox.x + saveBox.width)).toBeGreaterThanOrEqual(8);
    expect(Math.abs(saveBox.y - testBox.y)).toBeLessThan(1);
  }
  await key.fill('demo-only-candidate');
  await testButton.click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('浏览器演示不会测试或保存');
  expect(await page.evaluate(async () => (await window.MAWLauncher.callBackend('get_postprocess_settings', { providerId: 'deepseek' })).apiKey)).toBe('');
  await page.locator('#llmProvider').selectOption('zhipu');
  await key.fill('test-candidate');
  await page.evaluate(() => {
    window.__openedDocs = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'test_postprocess_connection') return {
        ok: false, code: 'postprocess_connection_failed', field: 'postprocessProvider',
        providerId: 'zhipu', httpStatus: 429, connectionService: 'zhipu', connectionHint: 'balance',
        detail: 'not for display', docsUrl: 'https://bad.invalid/',
      };
      if (method === 'open_url') window.__openedDocs.push(payload.url);
      return { ok: true };
    };
  });
  await testButton.click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('账户余额不足');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('HTTP 429');
  await expect(page.locator('#llmSettingsSaveStatus')).not.toContainText('not for display');
  await page.locator('#llmTestDocs').click();
  expect(await page.evaluate(() => window.__openedDocs)).toEqual(['https://docs.bigmodel.cn/cn/api/api-code']);
  await page.screenshot({ path: testInfo.outputPath('llm-test-and-save.png') });
  for (const status of [400, 422]) {
    await page.evaluate((httpStatus) => {
      window.MAWLauncher.callBackend = async () => ({
        ok: false, code: 'postprocess_connection_failed', httpStatus, connectionHint: 'parameters',
      });
    }, status);
    await testButton.click();
    await expect(page.locator('#llmSettingsSaveStatus')).toContainText(`HTTP ${status}`);
    await expect(page.locator('#llmSettingsSaveStatus')).toContainText('接口拒绝了请求参数');
  }
  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async () => ({
      ok: false, code: 'postprocess_connection_failed', httpStatus: 400, connectionHint: 'parameters',
      connectionCode: 'unsupported_value', connectionParam: 'reasoning_effort', detail: 'not for display',
    });
  });
  await testButton.click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('HTTP 400 · unsupported_value · 接口拒绝了思考参数 reasoning_effort');
  await expect(page.locator('#llmSettingsSaveStatus')).not.toContainText('not for display');
  await page.locator('#llmProvider').selectOption('custom2');
  await expect(page.locator('#llmTestDocs')).toBeHidden();
});

test('LLM test keeps plain Save disabled until the exact request is done', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = (method, payload) => method === 'test_postprocess_connection'
      ? new Promise(resolve => { window.finishKeyProbe = resolve; })
      : original(method, payload);
  });
  await page.locator('#llmApiKey').fill('dummy-candidate');
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#saveLlmSettings')).toBeDisabled();
  await expect(page.locator('#testLlmConnection')).toBeDisabled();
  await page.evaluate(() => window.finishKeyProbe({ ok: false, code: 'postprocess_connection_failed', connectionHint: 'network' }));
  await expect(page.locator('#saveLlmSettings')).toBeEnabled();
  await expect(page.locator('#testLlmConnection')).toBeEnabled();
});

test('LLM native bridge failure does not echo a candidate key into status or logs', async ({ page }) => {
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript((initialConfig) => {
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async (payload) => {
      if (method === 'get_config') return initialConfig;
      if (['test_postprocess_connection', 'get_postprocess_models'].includes(method)) throw new Error('native exception: ' + payload.apiKey);
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/launcher-ready/);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#llmApiKey').fill('dummy-sensitive-candidate');
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('没有收到 Launcher 的测试结果');
  await page.locator('#getLlmModels').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('未能获取模型列表');
  await expect(page.locator('#status')).not.toContainText('get_postprocess_models');
  await expect(page.locator('body')).not.toContainText('dummy-sensitive-candidate');
  await expect(page.locator('#log')).not.toContainText('native exception');
});

test('LLM HTTP failures give provider-aware actions without showing the key', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navAI').click();
  await page.locator('#toolboxLlmTab').click();
  await page.locator('#openLlmSettings').click();
  await page.locator('#llmApiKey').fill('test-only-key');
  await page.evaluate(() => {
    window.__llmFailureStatus = 401;
    window.__llmFailureProvider = 'deepseek';
    window.MAWLauncher.callBackend = async (method) => {
      if (method === 'test_postprocess_connection') {
        return {
          ok: false,
          field: 'postprocessProvider',
          code: 'postprocess_connection_failed',
          httpStatus: window.__llmFailureStatus,
          providerId: window.__llmFailureProvider,
          operation: 'connection test',
        };
      }
      if (method === 'get_postprocess_models') {
        return {
          ok: false,
          field: 'postprocessModel',
          code: 'postprocess_models_failed',
          httpStatus: window.__llmFailureStatus,
          providerId: window.__llmFailureProvider,
          operation: 'model list',
        };
      }
      return { ok: true };
    };
  });

  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('认证失败（HTTP 401');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('当前供应商：DeepSeek 官网');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('API URL');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('官方控制台');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('自定义接口（或本地模型）');
  await expect(page.locator('#llmSettingsSaveStatus')).not.toContainText('正确配置模型名');
  await expect(page.locator('#llmSettingsSaveStatus')).not.toContainText('test-only-key');

  await page.evaluate(() => { window.__llmFailureStatus = 403; });
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('供应商拒绝了请求（HTTP 403');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('账号或模型有权限');

  await page.evaluate(() => { window.__llmFailureStatus = 404; });
  await page.locator('#getLlmModels').click();
  await expect(page.locator('#llmModelError')).toContainText('接口或模型不存在（HTTP 404');
  await expect(page.locator('#llmModelError')).toContainText('/models');
  await expect(page.locator('#llmModelError')).not.toContainText('官方控制台');
  await expect(page.locator('#llmModelError')).not.toContainText('test-only-key');

  await page.evaluate(() => { window.__llmFailureStatus = 429; });
  await page.locator('#getLlmModels').click();
  await expect(page.locator('#llmModelError')).toContainText('请求被限流或额度暂时耗尽（HTTP 429');
  await expect(page.locator('#llmModelError')).toContainText('稍后重试');
  await expect(page.locator('#llmModelError')).not.toContainText('官方控制台');
  await expect(page.locator('#llmModelError')).not.toContainText('HTTP 404');

  await page.evaluate(() => { window.__llmFailureStatus = 401; window.__llmFailureProvider = 'custom'; });
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('认证失败（HTTP 401');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('当前供应商：自定义接口（或本地模型）');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('API URL、API Key 是否来自同一服务商');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('正确配置模型名');
  await expect(page.locator('#llmSettingsSaveStatus')).toContainText('请勿在错误报告中粘贴你的个人 API Key');
  await expect(page.locator('#llmSettingsSaveStatus')).not.toContainText('官方控制台');
});

test('runtime errors show an actionable notice outside the log', async ({ page }) => {
  await page.addLocatorHandler(page.locator('.maw-feature-dialog[open]'), () => page.keyboard.press('Escape'));
  await gotoLauncher(page);
  await expect(page.locator('#workflowReadiness')).toBeVisible();
  await expect(page.locator('#status')).toBeHidden();

  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error',
    code: 'ffmpeg_missing',
    detail: 'ffmpeg and ffprobe were not found',
  }));

  const notice = page.locator('#errorNotice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('未找到 FFmpeg / FFprobe');
  await expect(page.locator('#status')).toBeVisible();
  await expect(page.locator('#status')).toContainText('未找到 FFmpeg / FFprobe');
  await expect(page.locator('#errorNoticeActions')).toBeVisible();
  await expect(page.locator('#errorNoticeAction')).toHaveText('FFmpeg 配置项');
  await expect(page.locator('#errorNoticeFaq')).toHaveText('查看常见问题');
  await expect(page.locator('#errorNoticeIssue')).toBeHidden();
  await expect(page.locator('#errorNoticeActions > button')).toHaveCount(4);
  await expect(notice).toHaveCSS('display', 'flex');
  await expect(notice).toHaveCSS('flex-direction', 'column');
  await expect(page.locator('#errorNoticeActions')).toHaveCSS('display', 'flex');
  await expect(page.locator('#errorNoticeActions')).toHaveCSS('flex-direction', 'row');
  await expect(page.locator('#errorNoticeActions')).toHaveCSS('flex-wrap', 'wrap');
  await expect(page.locator('#errorNoticeClose')).toHaveCSS('position', 'absolute');
  await page.setViewportSize({ width: 480, height: 800 });
  await expect(page.locator('#errorNoticeActions')).toHaveCSS('display', 'flex');
  await expect(page.locator('#errorNoticeActions')).toHaveCSS('flex-direction', 'row');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.__faqCalls = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'open_faq') window.__faqCalls.push({ method, payload });
      return original(method, payload);
    };
  });
  await page.locator('#errorNoticeFaq').click();
  await expect.poll(() => page.evaluate(() => window.__faqCalls.length)).toBe(1);
  await page.locator('#errorNoticeAction').click();
  await expect(page.locator('#pageSettings')).toBeVisible();
  await expect(page.locator('#ffmpegSettingsSection')).toBeVisible();

  await page.locator('#navTranscribe').click();
  await page.locator('#errorNoticeClose').click();
  await expect(notice).toBeHidden();
  await expect(page.locator('#status')).toBeVisible();
  await expect(page.locator('#status')).toContainText('未找到 FFmpeg / FFprobe');
});

test('provider HTTP failures keep retry guidance and original transcription discoverable', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navTranscribe').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error',
    code: 'postprocess_provider_response',
    detail: '处理步骤 translate 失败：LLM provider returned HTTP 400: invalid request. This is a provider response, not a network outage.',
    canRetry: true,
    failedStep: 'translate',
    originalSrtPath: 'D:\\Demo\\clip.srt',
    originalProjectPath: 'D:\\Demo\\clip.mosp',
  }));

  await expect(page.locator('#errorNotice')).toBeVisible();
  await expect(page.locator('#errorNoticeMessage')).toContainText('这不是网络中断');
  await expect(page.locator('#errorNoticeMessage')).toContainText('原始转写仍然保留');
  await expect(page.locator('#retryPostprocess')).toBeVisible();
  await expect(page.locator('#openFolder')).toBeVisible();
  await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\clip.srt');
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Demo\\clip.mosp');
});

test('recover saved subtitles and resume only the failed stage without a new ASR request', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1',
    JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript((initial) => {
    window.recoveryCalls = [];
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      window.recoveryCalls.push({ method, payload });
      if (method === 'retry_postprocess' && window.projectRemoved) {
        return { ok: false, code: 'json_not_found', canRetry: false };
      }
      if (method === 'get_config') return initial;
      if (method === 'check_server_media') return { ok: true, hasMedia: true, mediaExists: true };
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  const saved = 'C:/media/saved.mosp';
  const send = event => page.evaluate(data => window.MAWLauncher.onBackendEvent(data), event);
  await send({ type: 'dropMedia', path: 'C:/media/saved.wav' });
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();
  await expect(page.locator('#stop')).toBeVisible();
  await send({ type: 'transcription_stage', runId: 'moss', stage: 'prepare', local: true, align: 'after_write', postprocess: true });
  await send({ type: 'transcription_stage', runId: 'moss', stage: 'align' });
  await expect(page.locator('#status')).toContainText('转写已保存');
  await page.evaluate(path => {
    window.MAWLauncher.setJsonPath(path); // Same project path: setJsonPath alone will not reset.
    document.querySelector('#serverMediaPath').value = 'C:/media/unrelated.mp4';
    document.querySelector('#serverRememberMedia').checked = true;
    window.MAWLauncher.onBackendEvent({ type: 'error', code: 'alignment_failed', failedStep: 'alignment',
      detail: 'model unavailable', canRetry: true, originalSrtPath: 'C:/media/saved.srt', originalProjectPath: path });
  }, saved);
  await expect(page.locator('#errorNoticeTitle')).toHaveText('转写已保存');
  await expect(page.locator('#errorNoticeMessage')).toContainText('中断于：字词对齐');
  await expect(page.locator('#retryPostprocess')).toHaveText('从字词对齐继续');
  await page.setViewportSize({ width: 760, height: 820 });
  await page.locator('#errorNotice').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('recovery.png') });
  const gap = await page.locator('#retryPostprocess').evaluate(el =>
    el.getBoundingClientRect().left - document.querySelector('#openFolder').getBoundingClientRect().right);
  expect(gap).toBeGreaterThanOrEqual(8);
  await expect(page.locator('#retryPostprocess')).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '打开已保存的字幕工程' }).click();
  await expect.poll(() => page.evaluate(() => window.recoveryCalls.filter(({method}) => method === 'start_server')
    .map(call => [call.payload.jsonPath, call.payload.mediaPath]))).toEqual([[saved, '']]);
  await expect(page.locator('#serverMediaPath')).toHaveValue('');
  await page.locator('#retryPostprocess').click();
  await expect.poll(() => page.evaluate(() => window.recoveryCalls.filter(c => c.method === 'start_transcription' || c.method === 'retry_postprocess').map(c => c.method))).toEqual(['start_transcription', 'retry_postprocess']);
  await expect(page.locator('#taskProgress [aria-current="step"] span:first-child')).toHaveText('时间码对齐');
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'postprocess_pipeline', stage: 'step_start', step: 'translate' }));
  await expect(page.locator('#status')).toContainText('正在执行：翻译');
  await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'error', code: 'postprocess_provider_response',
    detail: 'test', canRetry: true, originalProjectPath: path, failedStep: 'translate', completedSteps: ['replace'] }), saved);
  await expect(page.locator('#errorNoticeMessage')).toContainText('已完成：固定替换 · 中断于：翻译');
  await expect(page.locator('#retryPostprocess')).toHaveText('从失败步骤继续');
  await page.evaluate(path => {
    window.projectRemoved = true;
    window.MAWLauncher.onBackendEvent({ type: 'error', code: 'alignment_failed', failedStep: 'alignment',
      canRetry: true, originalProjectPath: path });
  }, saved);
  await page.locator('#retryPostprocess').click();
  await expect(page.locator('#errorNoticeMessage')).toContainText('工程文件不存在');
  await expect(page.locator('#errorNoticeTitle')).not.toHaveText('转写已保存');
  await expect(page.getByRole('button', { name: '打开已保存的字幕工程' })).toHaveCount(0);
  await expect(page.locator('#retryPostprocess')).toBeHidden();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'error', code: 'asr_network_error' }));
  await expect(page.getByRole('button', { name: '打开已保存的字幕工程' })).toHaveCount(0);
  await expect(page.locator('#retryPostprocess')).toBeHidden();
});

test('error notice and status remain above the fixed footer at desktop and narrow widths', async ({ page }) => {
  const measure = () => page.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      const rect = element?.getBoundingClientRect();
      return rect ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } : null;
    };
    return {
      notice: box('#errorNotice'),
      copy: box('.error-notice-copy'),
      actions: box('#errorNoticeActions'),
      close: box('#errorNoticeClose'),
      status: box('#status'),
      footer: box('.actions'),
    };
  });
  const showFailure = async () => {
    await page.evaluate(() => {
      window.MAWLauncher.onBackendEvent({ type: 'error', code: 'ffmpeg_missing', detail: 'ffmpeg and ffprobe were not found' });
    });
    await expect(page.locator('#errorNotice')).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(async () => {
      const metrics = await measure();
      return metrics.notice.bottom <= metrics.footer.top + 1 && metrics.status.bottom <= metrics.footer.bottom + 1;
    }).toBe(true);
  };
  const showRetry = async () => {
    await page.evaluate(() => document.querySelector('#retryPostprocess').classList.remove('hidden'));
    // Let ResizeObserver recalculate the shell's bottom reserve before moving
    // to the document end; this models the real late-arriving retry action.
    await page.waitForTimeout(80);
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect.poll(async () => {
      const metrics = await measure();
      return metrics.notice.bottom <= metrics.footer.top + 1 && metrics.status.bottom <= metrics.footer.bottom + 1;
    }).toBe(true);
  };

  await page.setViewportSize({ width: 1180, height: 520 });
  await gotoLauncher(page);
  await showFailure();
  const desktopNormal = await measure();
  expect(desktopNormal.notice.bottom).toBeLessThanOrEqual(desktopNormal.footer.top + 1);
  expect(desktopNormal.status.bottom).toBeLessThanOrEqual(desktopNormal.footer.bottom + 1);
  expect(desktopNormal.copy.width).toBeGreaterThan(250);
  expect(desktopNormal.actions.top).toBeGreaterThanOrEqual(desktopNormal.copy.bottom - 1);
  expect(desktopNormal.actions.left).toBeGreaterThanOrEqual(desktopNormal.notice.left - 1);
  expect(desktopNormal.actions.right).toBeLessThanOrEqual(desktopNormal.notice.right + 1);
  expect(desktopNormal.close.right).toBeGreaterThanOrEqual(desktopNormal.notice.right - 16);
  expect(desktopNormal.close.top).toBeGreaterThanOrEqual(desktopNormal.notice.top - 1);
  expect(desktopNormal.close.bottom).toBeLessThanOrEqual(desktopNormal.notice.top + 42);
  expect(desktopNormal.actions.height).toBeGreaterThanOrEqual(30);
  await showRetry();
  const desktopDynamic = await measure();
  await expect(page.locator('#retryPostprocess')).toBeVisible();
  expect(desktopDynamic.footer.height).toBeGreaterThanOrEqual(desktopNormal.footer.height);
  expect(desktopDynamic.notice.bottom).toBeLessThanOrEqual(desktopDynamic.footer.top + 1);
  expect(desktopDynamic.status.bottom).toBeLessThanOrEqual(desktopDynamic.footer.bottom + 1);

  await page.setViewportSize({ width: 520, height: 520 });
  await gotoLauncher(page);
  await showFailure();
  const narrowNormal = await measure();
  expect(narrowNormal.notice.bottom).toBeLessThanOrEqual(narrowNormal.footer.top + 1);
  expect(narrowNormal.status.bottom).toBeLessThanOrEqual(narrowNormal.footer.bottom + 1);
  expect(narrowNormal.actions.top).toBeGreaterThanOrEqual(narrowNormal.copy.bottom - 1);
  expect(narrowNormal.close.right).toBeGreaterThanOrEqual(narrowNormal.notice.right - 16);
  expect(narrowNormal.close.top).toBeGreaterThanOrEqual(narrowNormal.notice.top - 1);
  expect(narrowNormal.close.bottom).toBeLessThanOrEqual(narrowNormal.notice.top + 42);
  await showRetry();
  const narrowDynamic = await measure();
  expect(narrowDynamic.footer.height).toBeGreaterThan(narrowNormal.footer.height);
  expect(narrowDynamic.notice.bottom).toBeLessThanOrEqual(narrowDynamic.footer.top + 1);
  expect(narrowDynamic.status.bottom).toBeLessThanOrEqual(narrowDynamic.footer.bottom + 1);
  expect(narrowDynamic.actions.top).toBeGreaterThanOrEqual(narrowDynamic.copy.bottom - 1);
  expect(narrowDynamic.close.right).toBeGreaterThanOrEqual(narrowDynamic.notice.right - 16);
  expect(narrowDynamic.close.top).toBeGreaterThanOrEqual(narrowDynamic.notice.top - 1);
  expect(narrowDynamic.close.bottom).toBeLessThanOrEqual(narrowDynamic.notice.top + 42);
});

test('error reports copy safe details and support file URL fallback', async ({ page }) => {
  await page.addLocatorHandler(page.locator('.maw-feature-dialog[open]'), () => page.keyboard.press('Escape'));
  await gotoLauncher(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('sk-secret-test-key');
  await page.locator('#asrModelDone').click();
  await page.evaluate(() => {
    window.MAWLauncher.appendLog('child output: duration probe failed');
    window.MAWLauncher.appendLog('Authorization: Bearer secret-bearer-token');
    window.MAWLauncher.appendLog('TOKEN=token-secret OPENAI_API_TOKEN=openai-token {"api_key":"json-secret"}');
    window.__copiedReports = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => window.__copiedReports.push(text) },
    });
  });
  await page.evaluate(() => {
    const event = { type: 'error', code: 'transcription_failed', detail: 'backend detail' };
    window.MAWLauncher.onBackendEvent(event);
    window.MAWLauncher.onBackendEvent(event);
    window.MAWLauncher.appendLog('[error] unrelated child failure');
    window.MAWLauncher.appendLog('[detail] unrelated child detail');
  });
  await expect(page.locator('#errorNoticeIssue')).toBeVisible();
  await page.locator('#errorNoticeCopy').click();
  await expect(page.locator('#errorNoticeCopy')).toHaveText('已复制');
  const report = (await page.evaluate(() => window.__copiedReports[0]));
  expect(report).toContain('错误码: transcription_failed');
  expect(report).toContain('backend detail');
  expect(report).toContain('child output: duration probe failed');
  expect(report).toContain('[error] unrelated child failure');
  expect(report).toContain('[detail] unrelated child detail');
  expect(report).not.toContain('[error] 转写失败，本次任务已停止。请查看日志后修正问题，再重新尝试。');
  expect(report).not.toContain('secret-bearer-token');
  expect(report).not.toContain('token-secret');
  expect(report).not.toContain('openai-token');
  expect(report).not.toContain('json-secret');
  expect(report.match(/详细信息: backend detail/g)?.length).toBe(1);
  expect(report.match(/\[detail\] backend detail/g)?.length).toBe(2);
  const expectedVersion = await page.locator('#appVersion').evaluate((element) => element.textContent.trim().replace(/^v/u, ''));
  expect(report).toContain(expectedVersion);
  expect(report).not.toContain('sk-secret-test-key');

  await page.evaluate(() => {
    window.__copiedReports = [];
    navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    document.execCommand = () => { window.__fallbackCopyUsed = true; return true; };
  });
  await page.locator('#errorNoticeCopy').click();
  await expect(page.locator('#errorNoticeCopy')).toHaveText('已复制');
  await expect.poll(() => page.evaluate(() => Boolean(window.__fallbackCopyUsed))).toBe(true);

  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new Error('denied'); };
    document.execCommand = () => false;
  });
  await page.locator('#errorNoticeCopy').click();
  await expect(page.locator('#errorNoticeCopy')).toHaveText('复制失败，请手动复制日志。');
  await page.locator('#errorNoticeClose').click();
  await expect(page.locator('#errorNotice')).toBeHidden();
  await expect(page.locator('#errorNoticeCopy')).toHaveText('复制错误报告');
});

test('server timeout diagnostics are visible and copied with the error report', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(() => {
    window.__copiedReports = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => window.__copiedReports.push(text) },
    });
    window.MAWLauncher.onBackendEvent({
      type: 'error',
      code: 'server_no_response',
      detail: 'http://127.0.0.1:8250/',
      diagnostics: {
        processState: 'running',
        pid: 4321,
        lastProbe: 'Connection refused',
        startupLogTail: 'MAWE started\n[http] probe pending',
      },
    });
  });
  await expect(page.locator('#errorNoticeDiagnostics')).toBeVisible();
  await expect(page.locator('#errorNoticeDiagnostics')).toContainText('进程状态: 仍在运行');
  await expect(page.locator('#errorNoticeDiagnostics')).toContainText('PID: 4321');
  await expect(page.locator('#errorNoticeDiagnostics')).toContainText('最后探测: Connection refused');
  await expect(page.locator('#errorNoticeDiagnostics')).toContainText('启动日志尾部: MAWE started');
  await page.locator('#errorNoticeCopy').click();
  await expect(page.locator('#errorNoticeCopy')).toHaveText('已复制');
  const report = await page.evaluate(() => window.__copiedReports[0]);
  expect(report).toContain('诊断信息:');
  expect(report).toContain('PID: 4321');
  expect(report).toContain('Connection refused');
});

test('explicit project launch still validates the required project path', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoLauncher(page);
  const input = page.locator('#jsonPath');
  const error = page.locator('#jsonPathError');
  await page.evaluate(() => {
    document.querySelector('.shell-scroll').scrollTop = 0;
    window.__openUrlCalls = [];
    window.open = (url) => { window.__openUrlCalls.push(String(url)); return null; };
  });

  await page.evaluate(() => window.MAWLauncher.openServerEditor());
  await expect(error).toHaveText('请先选择或拖入工程文件，再打开编辑器。');
  await expect(input).toBeFocused();
  await expect(input).toHaveClass(/invalid/);
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(error).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#navProjects')).toHaveAttribute('aria-current', 'page');
  const spacing = await error.evaluate(element =>
    element.getBoundingClientRect().top - element.previousElementSibling.getBoundingClientRect().bottom);
  expect(spacing).toBeGreaterThanOrEqual(8);
  expect(await page.evaluate(() => window.__openUrlCalls)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('launcher-required-project.png') });

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const pulseDurations = await page.evaluate(async () => {
    await window.MAWLauncher.openServerEditor();
    return document.getElementById('jsonPath').getAnimations()
      .map(animation => animation.effect.getTiming().duration);
  });
  expect(pulseDurations).toContain(650);

  await input.fill('D:/Demo/clip.mosp');
  await expect(error).toBeHidden();
  await page.locator('#projectOpenSelected').click();
  await expect.poll(() => page.evaluate(() => window.__openUrlCalls.length)).toBe(1);
});

test('launcher reports a server disconnect without manual refresh', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#navProjects').click();
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.__serverStatusCalls = 0;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'get_server_status') {
        window.__serverStatusCalls += 1;
        return { ok: true, running: false, url: 'http://127.0.0.1:8250/' };
      }
      return original(method, payload);
    };
  });

  await page.locator('#projectChoose').click();
  await page.locator('#jsonPath').fill('D:/Demo/clip.mosp');
  await page.locator('#projectOpenSelected').click();
  await expect(page.locator('#status')).toContainText('字幕编辑服务器已断开', { timeout: 10_000 });
  await expect(page.locator('#projectServerState')).toHaveText('编辑器服务未启动');
  await expect(page.locator('#projectStopServer')).toBeHidden();
  expect(await page.evaluate(() => window.__serverStatusCalls)).toBeGreaterThanOrEqual(2);
});

test('launcher scrolls a new hidden warning into view once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoLauncher(page);
  const scroll = page.locator('.shell-scroll');
  const firstScroll = await page.evaluate(async () => {
    const shell = document.querySelector('.shell-scroll');
    shell.scrollTop = 0;
    const warning = document.createElement('p');
    warning.textContent = 'new warning test';
    warning.style.marginTop = '1200px';
    shell.append(warning);
    window.MAWLauncher.revealFeedback(warning, warning.textContent);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const result = shell.scrollTop;
    shell.scrollTop = 0;
    window.MAWLauncher.revealFeedback(warning, warning.textContent);
    await new Promise(resolve => requestAnimationFrame(resolve));
    return { first: result, duplicate: shell.scrollTop };
  });
  expect(firstScroll.first).toBeGreaterThan(0);
  expect(firstScroll.duplicate).toBe(0);

  const visibleScroll = await page.evaluate(async () => {
    const shell = document.querySelector('.shell-scroll');
    shell.scrollTop = 0;
    const warning = document.createElement('p');
    warning.textContent = 'visible warning test';
    shell.prepend(warning);
    window.MAWLauncher.revealFeedback(warning, warning.textContent);
    await new Promise(resolve => requestAnimationFrame(resolve));
    return shell.scrollTop;
  });
  expect(visibleScroll).toBe(0);
  await expect(scroll).toBeVisible();
});

test('restarting after a server disconnect does not reopen the editor page', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#navProjects').click();
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.__openUrlCalls = [];
    // openServerEditor 走内部 bridge → mockApi.open_url → window.open，直接拦截 window.open。
    window.open = (url) => { window.__openUrlCalls.push(String(url)); return null; };
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'get_server_status') {
        // 服务器先在线、后断开，让监控进入 disconnected 状态。
        return { ok: true, running: window.__serverHealthy !== false, url: 'http://127.0.0.1:8250/' };
      }
      return original(method, payload);
    };
  });

  // 先让服务器上线，使监控启动并处于 connected 状态。
  const openProject = page.locator('#projectOpenSelected');
  const serverState = page.locator('#projectServerState');
  await page.locator('#projectChoose').click();
  await page.locator('#jsonPath').fill('D:/Demo/clip.mosp');
  await page.locator('#projectOpenSelected').click();
  await expect(serverState).toContainText('编辑器服务运行中');
  await page.waitForFunction(() => window.__openUrlCalls.length === 1);

  // 模拟断开。
  await page.evaluate(() => { window.__serverHealthy = false; });
  await expect(page.locator('#status')).toContainText('字幕编辑服务器已断开', { timeout: 10_000 });
  await expect(serverState).toHaveText('编辑器服务未启动');

  // 模拟重启成功：只更新提示，不再调用 open_url 打开新页面。
  await page.evaluate(() => { window.__serverHealthy = true; });
  await openProject.click();
  await expect(page.locator('#status')).toContainText('回到原编辑器页面', { timeout: 10_000 });
  await expect(serverState).toContainText('编辑器服务运行中');
  await expect(page.locator('#projectStopServer')).toBeVisible();
  await page.waitForFunction(() => window.__openUrlCalls.length === 1, undefined, { timeout: 5_000 });
  expect(await page.evaluate(() => window.__openUrlCalls[0])).toBe('http://127.0.0.1:8350/?lang=system');
});

test('unknown errors stay generic and do not expose FFmpeg actions', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error', code: 'unknown_backend_failure', detail: 'service exploded',
  }));
  await expect(page.locator('#errorNotice')).toBeVisible();
  await expect(page.locator('#errorNoticeMessage')).toContainText('service exploded');
  await expect(page.locator('#errorNoticeAction')).toBeHidden();
  await expect(page.locator('#errorNoticeFaq')).toBeVisible();
  await expect(page.locator('#errorNoticeFaq')).toHaveText('查看常见问题');
  await expect(page.locator('#errorNoticeCopy')).toHaveText('复制错误报告');
  await expect(page.locator('#errorNoticeIssue')).toHaveText('打开项目主页');
  await expect(page.locator('#errorNoticeIssue')).toBeVisible();
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.__issueCalls = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'open_url') window.__issueCalls.push({ method, payload });
      return original(method, payload);
    };
  });
  await page.locator('#errorNoticeIssue').click();
  await expect.poll(() => page.evaluate(() => window.__issueCalls[0])).toEqual({
    method: 'open_url', payload: { url: 'https://github.com/Moyf/moys-asr-workflow' },
  });
});

test('error reports keep one structured hint when detail matches the hint', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(() => {
    window.__copiedReports = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => window.__copiedReports.push(text) },
    });
    window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'unknown_backend_failure', detail: 'same\nmessage',
    });
  });
  await expect(page.locator('#errorNotice')).toBeVisible();
  await expect(page.locator('#status')).toBeVisible();
  await expect(page.locator('#status')).toHaveText('same message');
  await page.locator('#errorNoticeCopy').click();
  await expect(page.locator('#errorNoticeCopy')).toHaveText('已复制');
  const report = await page.evaluate(() => window.__copiedReports[0]);
  expect(report.match(/提示: same message/g)?.length).toBe(1);
  expect(report).not.toContain('详细信息: same message');
  expect(report).toContain('[detail] same\nmessage');
  await page.locator('#errorNoticeClose').click();
  await expect(page.locator('#status')).toBeVisible();
  await expect(page.locator('#status')).toHaveText('same message');
});

test('FAQ open failures remain visible without an unhandled rejection', async ({ page }) => {
  await gotoLauncher(page);
  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async (method) => method === 'open_faq' ? { ok: false, error: 'FAQ unavailable' } : { ok: true };
    window.MAWLauncher.onBackendEvent({ type: 'error', code: 'transcription_failed', detail: 'failed' });
  });
  await page.locator('#errorNoticeFaq').click();
  await expect(page.locator('#status')).toBeVisible();
  await expect(page.locator('#status')).toContainText('FAQ unavailable');
  await expect(page.locator('#log')).toContainText('open_faq: FAQ unavailable');
  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async (method) => method === 'open_url' ? { ok: false, error: 'Issue page unavailable' } : { ok: true };
    window.MAWLauncher.onBackendEvent({ type: 'error', code: 'unknown_backend_failure', detail: 'unknown failure' });
  });
  await page.locator('#errorNoticeIssue').click();
  await expect(page.locator('#status')).toBeVisible();
  await expect(page.locator('#status')).toContainText('Issue page unavailable');
  await expect(page.locator('#log')).toContainText('open_issue: Issue page unavailable');
});

test('artifact rows localize type labels while preserving MOSP-first and SRT-only selection', async ({ page }) => {
  await openLauncher(page);
  await runReplacement(page);

  const artifacts = page.locator('.toolbox-chain-file');
  await expect(artifacts).toHaveCount(2);
  await expect(artifacts.nth(0)).toHaveText('MOSP 工程');
  await expect(artifacts.nth(1)).toHaveText('SRT 字幕');
  await expect(artifacts.nth(0)).toHaveClass(/selected/);
  await expect(page.locator('#toolboxInputPath')).toHaveValue('D:\\Demo\\source.fixed.mosp');
  await expect(artifacts.nth(0)).toHaveAttribute('data-title', 'source.fixed.mosp\nD:\\Demo\\source.fixed.mosp');
  await expect(artifacts.nth(0)).toHaveAttribute('aria-label', /MOSP 工程.*source\.fixed\.mosp.*D:\\Demo\\source\.fixed\.mosp/);

  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(artifacts.nth(0)).toHaveText('MOSP project');
  await expect(artifacts.nth(1)).toHaveText('SRT subtitles');

  await artifacts.nth(1).click();
  await expect(page.locator('#toolboxInputPath')).toHaveValue('D:\\Demo\\clip.fixed.srt');
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Demo\\source.fixed.mosp');
  await expect(page.locator('#srtPath')).toHaveValue('D:\\Demo\\clip.fixed.srt');

  await runReplacement(page, { outputMode: 'srt' });
  const srtOnly = page.locator('.toolbox-chain-item').nth(1).locator('.toolbox-chain-file');
  await expect(srtOnly).toHaveCount(1);
  await expect(srtOnly).toHaveText('SRT subtitles');
  await expect(srtOnly).toHaveClass(/selected/);
  await expect(page.locator('#toolboxInputPath')).toHaveValue('D:\\Demo\\clip.fixed.srt');
});

test('server media accepts a dropped file even when batch mode is selected', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#navBatch').click();
  await expect(page.locator('#batchMode')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#navProjects').click();
  await page.locator('#projectChoose').click();
  await page.locator('#jsonPath').fill('D:\\Demo\\missing-media.mosp');
  await page.locator('#serverMediaField').evaluate((element) => element.classList.remove('hidden'));

  await page.locator('#serverMediaPath').evaluate((input) => {
    const dataTransfer = { types: ['Files'], files: [{ path: 'D:\\Demo\\clip.mp4' }] };
    const dragEnter = new Event('dragenter', { bubbles: true, cancelable: true });
    Object.defineProperty(dragEnter, 'dataTransfer', { value: dataTransfer });
    input.dispatchEvent(dragEnter);
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer });
    input.dispatchEvent(drop);
  });

  await expect(page.locator('#serverMediaPath')).toHaveValue('D:\\Demo\\clip.mp4');
  await expect(page.locator('#serverMediaPath')).not.toHaveClass(/drag-over/);
  await expect(page.locator('.batch-row')).toHaveCount(0);
});

test('choosing another project resets the media opt-in', async ({ page }, testInfo) => {
  await gotoLauncher(page);
  await page.locator('#navProjects').click();
  await page.locator('#projectChoose').click();
  await page.locator('#jsonPath').fill('D:\\Demo\\previous.mosp');
  await page.locator('#jsonPath').press('Tab');
  await expect(page.locator('#serverMediaField')).toBeHidden();
  await page.locator('#serverMediaField').evaluate(element => element.classList.remove('hidden'));
  await expect(page.locator('#serverRememberMedia')).toBeHidden();
  await page.locator('#serverMediaPath').fill('D:\\Demo\\original.wav');
  await page.locator('#serverRememberMedia').check();
  const spacing = await page.locator('[for=serverRememberMedia]').evaluate(label =>
    label.getBoundingClientRect().top - document.getElementById('serverMediaHint').getBoundingClientRect().bottom);
  expect(spacing).toBeGreaterThanOrEqual(8);
  await page.locator('#serverMediaField').screenshot({ path: testInfo.outputPath('server-media-field.png') });
  await page.locator('#pickJson').click();
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Demo\\project.json');
  await expect(page.locator('#serverRememberMedia')).not.toBeChecked();
  await expect(page.locator('#serverMediaField')).toBeHidden();
});
test('artifact context menu exposes exactly three actions and closes on every required path', async ({ page }) => {
  await openLauncher(page);
  await runReplacement(page);
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await page.evaluate(() => {
    window.__artifactCalls = [];
    const callBackend = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (['open_file', 'open_containing_folder'].includes(method)) {
        window.__artifactCalls.push({ method, payload });
        return { ok: true };
      }
      return callBackend(method, payload);
    };
  });

  const project = page.locator('.toolbox-chain-file').nth(0);
  const srt = page.locator('.toolbox-chain-file').nth(1);
  await srt.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Artifact actions' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveCount(3);
  await expect(menu.getByRole('menuitem').nth(0)).toBeFocused();
  await menu.getByRole('menuitem', { name: 'Set as processing target' }).click();
  await expect(menu).toBeHidden();
  await expect(page.locator('#toolboxInputPath')).toHaveValue('D:\\Demo\\clip.fixed.srt');

  await srt.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Open containing folder' }).click();
  await srt.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Open file', exact: true }).click();
  expect(await page.evaluate(() => window.__artifactCalls)).toEqual([
    { method: 'open_containing_folder', payload: { path: 'D:\\Demo\\clip.fixed.srt' } },
    { method: 'open_file', payload: { path: 'D:\\Demo\\clip.fixed.srt' } },
  ]);

  await srt.click({ button: 'right' });
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(srt).toBeFocused();

  await srt.click({ button: 'right' });
  await page.locator('#toolboxInputDropZone').click({ position: { x: 5, y: 5 } });
  await expect(menu).toBeHidden();

  await srt.click({ button: 'right' });
  await project.click({ button: 'right' });
  await expect(page.getByRole('menu')).toHaveCount(1);
  await expect(menu).toBeVisible();

  const nativeContext = await page.locator('#toolboxPanel').evaluate((element) => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(nativeContext).toBe(false);
});

test('artifact context menu remains inside the viewport and reports failed bridge actions', async ({ page }) => {
  await openLauncher(page);
  await runReplacement(page);
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await page.evaluate(() => {
    window.MAWLauncher.callBackend = async (method) => (
      method === 'open_file' ? { ok: false, error: 'File does not exist' } : { ok: true }
    );
  });

  const artifact = page.locator('.toolbox-chain-file').nth(0);
  await artifact.evaluate((element) => {
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: window.innerWidth - 1,
      clientY: window.innerHeight - 1,
    }));
  });
  const menu = page.getByRole('menu', { name: 'Artifact actions' });
  const bounds = await menu.boundingBox();
  const viewport = page.viewportSize();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height);

  await menu.getByRole('menuitem', { name: 'Open file', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(page.locator('#toolboxResult')).toContainText('File does not exist');
  await expect(artifact).toHaveClass(/selected/);
});

test('artifact context menu restores artifact focus after each action closes it', async ({ page }) => {
  // Given: a generated artifact with successful native artifact actions.
  await openLauncher(page);
  await runReplacement(page);
  await page.evaluate(() => {
    const callBackend = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => (
      ['open_file', 'open_containing_folder'].includes(method)
        ? { ok: true }
        : callBackend(method, payload)
    );
  });

  const artifact = page.locator('.toolbox-chain-file').nth(1);
  const menu = page.getByRole('menu');
  for (const action of ['设为处理目标', '打开所在文件夹', '打开文件']) {
    // When: an artifact menu action closes the menu.
    await artifact.click({ button: 'right' });
    await menu.getByRole('menuitem', { name: action, exact: true }).click();

    // Then: focus returns to the originating artifact, never the hidden menu.
    await expect(menu).toBeHidden();
    await expect(artifact).toBeFocused();
  }
});

test('Escape closes an artifact context menu while postprocess is busy', async ({ page }) => {
  // Given: an open artifact menu while a postprocess request remains pending.
  await openLauncher(page);
  await runReplacement(page);
  await page.evaluate(() => {
    const callBackend = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = (method, payload) => (
      method === 'run_fixed_process'
        ? new Promise(() => {})
        : callBackend(method, payload)
    );
  });
  const artifact = page.locator('.toolbox-chain-file').nth(0);
  const menu = page.getByRole('menu');
  await page.locator('#runFixedProcess').click();
  await expect(page.locator('#toolboxProgress')).toBeVisible();
  await artifact.click({ button: 'right' });
  await expect(menu).toBeVisible();

  // When: Escape is pressed while the busy guard is active.
  const escapeConsumed = await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  });

  // Then: Escape is consumed, the menu closes, and focus returns to the artifact.
  expect(escapeConsumed).toBe(true);
  await expect(menu).toBeHidden();
  await expect(artifact).toBeFocused();
});

test('batch mode disables manuscript matching without changing its saved single-file choice', async ({ page }) => {
  // Given: manuscript matching is configured and selected for single-file transcription.
  await page.addInitScript(() => {
    localStorage.setItem('maw.launcher.postprocess.visible_steps', JSON.stringify(['match', 'replace', 'proofread', 'resegment', 'translate']));
  });
  await gotoLauncher(page);
  await page.locator('#autoPostprocessEnabled').check();
  await page.evaluate(() => {
    const field = document.getElementById('postprocessScriptPath');
    field.value = 'D:\\Demo\\script.txt';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const match = page.locator('#autoStepMatch');
  await match.check();
  await expect(match).toBeChecked();
  await expect(page.locator('#pageToolbox')).toBeHidden();
  await expect(page.locator('#postprocessSheetBody #matchOptions')).toBeVisible();
  await page.locator('#postprocessSheetDone').click();
  await expect(page.locator('#postprocessSheet')).not.toHaveClass(/\bopen\b/);
  await page.evaluate(() => {
    window.__savedPlans = [];
    const callBackend = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'save_postprocess_plan') window.__savedPlans.push(JSON.parse(JSON.stringify(payload.plan)));
      return callBackend(method, payload);
    };
  });

  // When: batch mode is selected and another setting is edited (which persists the plan).
  await page.locator('#navBatch').click();

  // Then: matching is visibly unavailable but the user's selection is preserved.
  await expect(match).toBeChecked();
  await expect(match).toBeDisabled();
  await expect(page.locator('[data-auto-step-row="match"]')).toHaveClass(/batch-unavailable/);
  await expect(page.locator('#batchManuscriptNotice')).toBeVisible();
  await expect(page.locator('#batchManuscriptNotice')).toHaveAttribute('role', 'note');
  await page.evaluate(() => {
    const field = document.getElementById('postprocessReplacements');
    field.value = 'old => new';
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => (window.__savedPlans || []).length > 0);
  const plans = await page.evaluate(() => window.__savedPlans);
  expect(plans.length).toBeGreaterThan(0);
  for (const plan of plans) {
    expect(plan.steps.find((step) => step.id === 'match').enabled).toBe(true);
  }

  // When: single-file mode is restored.
  await page.locator('#navTranscribe').click();

  // Then: the saved single-file choice is untouched.
  await expect(match).toBeChecked();
  await expect(match).toBeEnabled();
});

test('batch stop waits for admission and cannot relock a finished queue', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#navBatch').click();
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    document.getElementById('apiKey').value = 'test-key';
    api.addBatchPaths(['D:\\Demo\\first.mp3']);
    api.startBackgroundTask = () => new Promise(resolve => { window.admitBatch = resolve; });
    api.callBackend = (method, payload) => {
      if (method !== 'cancel_batch_transcription') return Promise.resolve({ ok: true });
      window.stopPayload = payload;
      return new Promise(resolve => { window.finishStop = resolve; });
    };
  });
  const stop = page.locator('#stopBatch'), start = page.locator('#startBatch');
  await start.click();
  await expect(stop).toBeDisabled();
  await page.evaluate(() => window.admitBatch({ ok: true, taskId: 'c'.repeat(32) }));
  await stop.click();
  expect(await page.evaluate(() => window.stopPayload)).toEqual({ taskId: 'c'.repeat(32) });
  await page.evaluate(() => {
    window.MAWLauncher.onBackendEvent({ type: 'batch_done', taskId: 'c'.repeat(32), status: 'cancelled', outcomes: [] });
    window.finishStop({ ok: false, error: 'obsolete' });
  });
  await expect(start).toBeVisible();
  await expect(start).toBeEnabled();
  await expect(stop).toBeHidden();
  await expect(page.locator('#status')).not.toContainText('obsolete');
});

test('batch notifications count partial outputs and never announce a missing report as complete', async ({ page }) => {
  await gotoLauncher(page);
  await page.locator('#interfaceLanguage').selectOption('zh', { force: true });
  await page.evaluate(() => {
    window.MAWLauncher.config.notifyOnComplete = true;
    window.__mockNotifications = [];
    const event = data => window.MAWLauncher.onBackendEvent(data);
    event({ type: 'batch_started', total: 2 });
    event({ type: 'batch_done', status: 'partial', outcomes: [{ status: 'done' }, { status: 'partial' }] });
    event({ type: 'batch_started', total: 1 });
    event({ type: 'batch_item', itemId: 'x', status: 'done' });
    event({ type: 'batch_item', itemId: 'x', status: 'partial' });
    event({ type: 'batch_done', status: 'partial', outcomes: [] });
    event({ type: 'batch_started', total: 1 });
    event({ type: 'batch_done', status: 'partial', code: 'background_batch_manifest_failed', outcomes: [{ status: 'done' }] });
  });
  await expect.poll(() => page.evaluate(() => window.__mockNotifications.length)).toBe(3);
  const results = await page.evaluate(() => window.__mockNotifications);
  expect(results[0].message).toContain('成功 1 个，部分完成 1 个，失败 0 个');
  expect(results[1].message).toContain('成功 0 个，部分完成 1 个，失败 0 个');
  expect(results[2].message).toContain('未能交付批量报告');
  expect(results.every(note => !note.message.includes('全部完成'))).toBe(true);
});

test('batch start delegates output allocation and batchDone reconciles every terminal outcome', async ({ page }) => {
  // Given: three queued files and a bridge spy that leaves allocation to the batch backend.
  await gotoLauncher(page);
  await page.locator("#navBatch").click();
  await page.evaluate(() => {
    window.__batchCalls = [];
    document.getElementById('apiKey').value = 'test-key';
    const spy = async (method, payload) => {
      window.__batchCalls.push({ method, payload });
      return { ok: true, taskId: 'd'.repeat(32) };
    };
    window.MAWLauncher.startBackgroundTask = spy;
    window.MAWLauncher.callBackend = spy;
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', {
      value: { files: [{ path: 'D:\\Demo\\first.mp3' }, { path: 'D:\\Demo\\second.mp3' }, { path: 'D:\\Demo\\third.mp3' }] },
    });
    document.getElementById('mediaCard').dispatchEvent(drop);
  });

  // When: stop targets the admitted batch, then the backend reports one completed and one cancelled item.
  await page.locator('#startBatch').click();
  await page.locator('#stopBatch').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'batch_done',
    status: 'cancelled',
    outcomes: [
      { id: 'batch-1', status: 'done', postprocessStatus: 'partial', result: { srt_path: 'D:\\Demo\\first.srt', json_path: 'D:\\Demo\\first.mosp' } },
      { id: 'batch-2', status: 'cancelled', error: 'Cancelled before start' },
    ],
  }));

  // Then: no preallocation call occurred and the single-file paths stay out of the shared settings.
  const allCalls = await page.evaluate(() => window.__batchCalls);
  const probes = allCalls.filter(call => call.method === 'get_audio_tracks');
  expect(probes.map(call => call.payload)).toEqual(['first', 'second', 'third'].map(name => ({
    mediaPath: 'D:\\Demo\\' + name + '.mp3', includeMetadata: true,
  })));
  const calls = allCalls.filter(call => call.method !== 'get_audio_tracks');
  expect(calls.map(({ method }) => method)).toEqual(['start_batch_transcription', 'cancel_batch_transcription']);
  expect(calls[1].payload).toEqual({ taskId: 'd'.repeat(32) });
  expect(calls[0].payload.items).toEqual([
    { id: 'batch-1', mediaPath: 'D:\\Demo\\first.mp3' },
    { id: 'batch-2', mediaPath: 'D:\\Demo\\second.mp3' },
    { id: 'batch-3', mediaPath: 'D:\\Demo\\third.mp3' },
  ]);
  expect(calls[0].payload.settings.mediaPath).toBeUndefined();
  expect(calls[0].payload.settings.srtPath).toBeUndefined();
  expect(calls[0].payload.settings.providerId).toBeTruthy();

  // Then: every row reaches a terminal state, including the unreported cancelled leftover.
  const rows = page.locator('.batch-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveClass(/done/);
  await expect(rows.nth(0).locator('.batch-status')).toHaveText('后处理部分完成');
  await expect(rows.nth(1)).toHaveClass(/cancelled/);
  await expect(rows.nth(2)).toHaveClass(/cancelled/);
  await expect(rows.nth(2).locator('.batch-status')).toHaveText('已取消');
  await expect(page.locator('.batch-row.queued')).toHaveCount(0);
  await expect(rows.nth(0).getByRole('button', { name: '打开工程' })).toBeVisible();
  await expect(rows.nth(0).getByRole('button', { name: '打开文件夹' })).toBeVisible();
});

test('batchDone fails rows that never reported when the batch was not cancelled', async ({ page }) => {
  // Given: two queued files started in batch mode.
  await gotoLauncher(page);
  await page.locator("#navBatch").click();
  await page.evaluate(() => {
    document.getElementById('apiKey').value = 'test-key';
    window.MAWLauncher.startBackgroundTask = async () => ({ ok: true, taskId: 'e'.repeat(32) });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', {
      value: { files: [{ path: 'D:\\Demo\\first.mp3' }, { path: 'D:\\Demo\\second.mp3' }] },
    });
    document.getElementById('mediaCard').dispatchEvent(drop);
  });

  // When: the batch finishes normally but only one item ever reported an outcome.
  await page.locator('#startBatch').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'batchDone',
    status: 'done',
    outcomes: [{ id: 'batch-1', status: 'done', postprocessStatus: 'partial', srtPath: 'D:\\Demo\\first.srt', jsonPath: 'D:\\Demo\\first.mosp' }],
  }));

  // Then: the unreported row cannot remain queued and explains its failure.
  const rows = page.locator('.batch-row');
  await expect(rows).toHaveCount(2);
  await expect(page.locator('#status')).toContainText('成功 0 个，部分完成 1 个，失败 1 个');
  await expect(rows.nth(0)).toHaveClass(/done/);
  await expect(rows.nth(1)).toHaveClass(/failed/);
  await expect(rows.nth(1).locator('.batch-status')).toHaveText('失败');
  await expect(rows.nth(1).locator('.batch-details')).toContainText('批量结束时未收到该文件的结果');
  await expect(page.locator('.batch-row.queued')).toHaveCount(0);
});

test('artifact context menu opens at the viewport pointer after Launcher zoom', async ({ page }) => {
  // Given: generated artifacts and Launcher CSS zoom at 125%.
  await openLauncher(page);
  await runReplacement(page);
  await page.evaluate(() => {
    document.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -100,
    }));
  });
  await expect.poll(() => page.evaluate(() => document.documentElement.style.zoom)).toBe('105%');
  for (let index = 0; index < 4; index += 1) {
    await page.evaluate(() => {
      document.dispatchEvent(new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -100,
      }));
    });
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.style.zoom)).toBe('125%');

  // When: the artifact context menu is opened at a known viewport point.
  const pointer = { x: 420, y: 260 };
  await page.locator('.toolbox-chain-file').first().evaluate((element, point) => {
    element.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: point.x,
      clientY: point.y,
    }));
  }, pointer);

  // Then: the rendered menu rect starts at the event client point within pixel tolerance.
  const bounds = await page.getByRole('menu').boundingBox();
  expect(Math.abs(bounds.x - pointer.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(bounds.y - pointer.y)).toBeLessThanOrEqual(2);
});

test('left navigation switches pages, keeps batch mode in sync, and returns from settings and the configuration drawer', async ({ page }) => {
  // Given: a freshly loaded Launcher on the Transcribe page.
  await gotoLauncher(page);
  await expect(page.locator('#navTranscribe')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  await expect(page.locator('#toolboxFab')).toHaveCount(0);

  // When / Then: each nav item shows exactly one page and moves the highlight.
  for (const [nav, pageId] of [['#navToolbox', '#pageToolbox'], ['#navProjects', '#pageProjects'], ['#settingsButton', '#pageSettings']]) {
    await page.locator(nav).click();
    await expect(page.locator(pageId)).toBeVisible();
    await expect(page.locator(nav)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.page:not(.hidden)')).toHaveCount(1);
  }

  // Batch is its own page; the compatibility mode flags still follow navigation.
  await page.locator('#navBatch').click();
  await expect(page.locator('#pageBatch')).toBeVisible();
  await expect(page.locator('#batchMode')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#navBatch')).toHaveAttribute('aria-current', 'page');
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#navTranscribe')).toHaveAttribute('aria-current', 'page');
  await page.locator('#navBatch').click();
  await expect(page.locator('#navBatch')).toHaveAttribute('aria-current', 'page');
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#singleMode')).toHaveAttribute('aria-pressed', 'true');

  // A settings deep link opens the Settings page; closeSettings returns to the previous page.
  await page.locator('#navProjects').click();
  await page.evaluate(() => window.MAWLauncher.openSettings('ffmpegSettingsSection'));
  await expect(page.locator('#pageSettings')).toBeVisible();
  await expect(page.locator('#settingsRuntimeTab')).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => window.MAWLauncher.closeSettings());
  await expect(page.locator('#pageProjects')).toBeVisible();
  await expect(page.locator('#navProjects')).toHaveAttribute('aria-current', 'page');

  // Configure stays on Transcribe and moves the shared form into a right-side drawer.
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('#configureAutoReplace').click();
  await expect(page.locator('#postprocessSheet')).toBeVisible();
  await expect(page.locator('#postprocessSheet #toolboxReplacePanel')).toBeVisible();
  await page.locator('#postprocessSheetDone').click();
  await expect(page.locator('#pageTranscribe')).toBeVisible();
  // Re-entering from the nav is the ordinary toolbox again.
  await page.locator('#navToolbox').click();
  await expect(page.locator('#toolboxBackToTranscribe')).toBeHidden();
  await expect(page.locator('#toolboxConfigOnlyHint')).toBeHidden();
  await expect(page.locator('#toolboxMatchTab')).toHaveAttribute('aria-selected', 'true');
  await page.locator('#toolboxReplaceTab').click();
  await expect(page.locator('#runFixedProcess')).toBeVisible();
});

test('AI cleanup notes persist in the automatic plan and reach the manual request', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#navAI').click();
  await page.evaluate(() => {
    Object.assign(window.MAWLauncher.config.postprocessProviders.find(p => p.id === 'deepseek'),
      { verified: true, hasApiKey: true, hasBaseUrl: true, hasModel: true });
    window.__notesPlans = [];
    window.__cleanupPayload = null;
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'get_config' && payload?.postprocessOnly) return { postprocessProviders: structuredClone(window.MAWLauncher.config.postprocessProviders) };
      if (method === 'save_postprocess_plan') window.__notesPlans.push(payload.plan);
      if (method === 'run_ai_cleanup') {
        window.__cleanupPayload = payload;
        return { ok: false, error: 'test stopped before sending to a model' };
      }
      return original(method, payload);
    };
  });
  // #224 起 AI 口播整理的备注统一走 LLM 工具箱的按任务提示词：自动计划的
  // cleanup 步骤记录 customPrompt，手动请求把它作为 notes 发给 run_ai_cleanup。
  await page.locator('#toolboxCleanupTab').click();
  await page.locator('#postprocessPrompt').fill('  保留所有数字\n去除试麦  ');
  // 计划按原文保存提示词（不裁剪）；trim 只发生在手动请求的 notes 上。
  await expect.poll(() => page.evaluate(() => window.__notesPlans.at(-1)?.steps
    .find(s => s.id === 'cleanup')?.customPrompt)).toBe('  保留所有数字\n去除试麦  ');
  await page.locator('#toolboxInputPath').fill('source.mosp');
  await page.locator('#runLlmPostprocess').click();
  await expect.poll(() => page.evaluate(() => window.__cleanupPayload?.notes)).toBe('保留所有数字\n去除试麦');
  await page.locator('#toolboxProofreadTab').click();
  await expect(page.locator('#postprocessPrompt')).toHaveValue('');
  await page.locator('#toolboxCleanupTab').click();
  await expect(page.locator('#postprocessPrompt')).toHaveValue('  保留所有数字\n去除试麦  ');
});

async function prepareDeferredAiLauncher(page, entry) {
  await openLauncher(page);
  await page.locator('#navAI').click();
  await page.evaluate(() => {
    Object.assign(window.MAWLauncher.config.postprocessProviders.find(p => p.id === 'deepseek'),
      { verified: true, hasApiKey: true, hasBaseUrl: true, hasModel: true });
    window.__aiLifecycleRuns = [];
    window.__aiLifecycleCancels = [];
    window.__aiLifecycleDeferCancel = false;
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'get_config' && payload?.postprocessOnly) return { postprocessProviders: structuredClone(window.MAWLauncher.config.postprocessProviders) };
      if (['run_ai_cleanup', 'run_llm_postprocess'].includes(method)) {
        return new Promise(resolve => window.__aiLifecycleRuns.push({ method, payload, resolve }));
      }
      if (method === 'cancel_postprocess') {
        window.__aiLifecycleCancels.push(payload);
        if (window.__aiLifecycleDeferCancel) {
          return new Promise(resolve => { window.__aiLifecycleResolveCancel = resolve; });
        }
        return { ok: true, active: true, cancelled: true };
      }
      return original(method, payload);
    };
  });
  // 改版后各 AI 操作有独立导航；仍经同一个执行按钮与生命周期协议。
  await page.locator(entry === 'cleanup' ? '#toolboxCleanupTab' : '#toolboxLlmTab').click();
  await page.locator('#toolboxInputPath').fill('D:\\Demo\\source.mosp');
  return page.locator('#runLlmPostprocess');
}

async function sendAiLifecycleEvents(page, index, events) {
  await page.evaluate(({ index, events }) => {
    const operationId = window.__aiLifecycleRuns[index].payload.operationId;
    document.dispatchEvent(new CustomEvent('maw:backend-events', {
      detail: events.map(event => ({ operationId, ...event })),
    }));
  }, { index, events });
}

async function resolveAiLifecycleRun(page, index, result) {
  await page.evaluate(({ index, result }) => window.__aiLifecycleRuns[index].resolve(result), { index, result });
}

const aiAdmissionEvent = { type: 'postprocess_status', stage: 'admitted', key: 'toolbox_status_starting' };
const aiSuccessResult = { ok: true, projectPath: 'D:\\Demo\\processed.mosp', warnings: [] };

for (const entry of ['cleanup', 'llm']) {
  test(`AI ${entry} admits Stop before use and keeps queued output after completion`, async ({ page }) => {
    const run = await prepareDeferredAiLauncher(page, entry);
    const stop = page.locator('#stopToolboxPostprocess');
    await run.click();
    await expect.poll(() => page.evaluate(() => window.__aiLifecycleRuns.length)).toBe(1);
    await expect(stop).toBeHidden();
    await expect(stop).toBeDisabled();
    // Even a dispatched click cannot cancel a request not yet admitted.
    await stop.evaluate(element => element.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(await page.evaluate(() => window.__aiLifecycleCancels.length)).toBe(0);
    await sendAiLifecycleEvents(page, 0, [{ ...aiAdmissionEvent, operationId: 'unrelated-operation' }]);
    await expect(stop).toBeHidden();
    await expect(stop).toBeDisabled();
    await sendAiLifecycleEvents(page, 0, [aiAdmissionEvent]);
    await expect(stop).toBeVisible();
    await expect(stop).toBeEnabled();

    await resolveAiLifecycleRun(page, 0, aiSuccessResult);
    await expect(run).toBeEnabled();
    await expect(stop).toBeHidden();
    await expect(stop).toBeDisabled();
    // The bridge Promise has settled; the event pump's final batch arrives now.
    await sendAiLifecycleEvents(page, 0, [
      aiAdmissionEvent,
      { type: 'postprocess_stream', kind: 'reset' },
      { type: 'postprocess_stream', kind: 'reasoning', text: 'queued reasoning', batch: 1 },
      { type: 'postprocess_stream', kind: 'content', text: 'queued result', batch: 1 },
    ]);
    await expect(stop).toBeHidden();
    await expect(page.locator('#toolboxThinkingOutput')).toHaveText('queued reasoning');
    await expect(page.locator('#toolboxModelOutput')).toHaveText('queued result');
    await sendAiLifecycleEvents(page, 0, [
      { type: 'postprocess_stream', operationId: 'unrelated-operation', kind: 'reset' },
      { type: 'postprocess_stream', operationId: 'unrelated-operation', kind: 'content', text: 'wrong result' },
    ]);
    await expect(page.locator('#toolboxModelOutput')).toHaveText('queued result');
    await sendAiLifecycleEvents(page, 0, [
      { type: 'postprocess_stream', kind: 'content', text: 'newer', batch: 2 },
      { type: 'postprocess_stream', kind: 'reset', batch: 1 },
      { type: 'postprocess_stream', kind: 'content', text: 'late', batch: 1 },
      { type: 'postprocess_stream', kind: 'content', text: ' batch', batch: 2 },
    ]);
    await expect(page.locator('#toolboxModelOutput')).toHaveText('newer batch');
    await sendAiLifecycleEvents(page, 0, [
      { type: 'postprocess_stream', kind: 'reset', batch: 2, attempt: 2 },
      { type: 'postprocess_stream', kind: 'content', text: 'retry', batch: 2, attempt: 2 },
    ]);
    await expect(page.locator('#toolboxModelOutput')).toHaveText('retry');
    await expect(page.locator('#toolboxThinkingOutput')).toBeEmpty();

    await run.click();
    await expect.poll(() => page.evaluate(() => window.__aiLifecycleRuns.length)).toBe(2);
    await sendAiLifecycleEvents(page, 0, [
      aiAdmissionEvent,
      { type: 'postprocess_stream', kind: 'reset' },
      { type: 'postprocess_stream', kind: 'content', text: 'previous completed result' },
    ]);
    await expect(stop).toBeHidden();
    await expect(page.locator('#toolboxModelOutput')).toBeEmpty();
    await sendAiLifecycleEvents(page, 1, [
      aiAdmissionEvent,
      { type: 'postprocess_stream', kind: 'content', text: 'next result' },
    ]);
    await resolveAiLifecycleRun(page, 1, aiSuccessResult);
    await expect(run).toBeEnabled();
    await sendAiLifecycleEvents(page, 0, [{ type: 'postprocess_stream', kind: 'reset' }]);
    await sendAiLifecycleEvents(page, 1, [{ type: 'postprocess_stream', kind: 'content', text: ' tail' }]);
    await expect(page.locator('#toolboxModelOutput')).toHaveText('next result tail');
  });

  test(`AI ${entry} rejects cancelled late events and isolates the following run`, async ({ page }) => {
    const run = await prepareDeferredAiLauncher(page, entry);
    const stop = page.locator('#stopToolboxPostprocess');
    await run.click();
    await expect.poll(() => page.evaluate(() => window.__aiLifecycleRuns.length)).toBe(1);
    await sendAiLifecycleEvents(page, 0, [
      aiAdmissionEvent,
      { type: 'postprocess_stream', kind: 'reasoning', text: 'partial reasoning' },
      { type: 'postprocess_stream', kind: 'content', text: 'partial result' },
    ]);
    await stop.click();
    await expect.poll(() => page.evaluate(() => window.__aiLifecycleCancels.length)).toBe(1);
    expect(await page.evaluate(() => window.__aiLifecycleCancels[0].operationId))
      .toBe(await page.evaluate(() => window.__aiLifecycleRuns[0].payload.operationId));
    await expect(stop).toBeDisabled();
    const lateEvents = [
      { type: 'postprocess_stream', kind: 'reset' },
      { type: 'postprocess_stream', kind: 'reasoning', text: 'late cancelled reasoning' },
      { type: 'postprocess_stream', kind: 'content', text: 'late cancelled result' },
    ];
    await sendAiLifecycleEvents(page, 0, lateEvents);
    await expect(page.locator('#toolboxModelOutput')).toHaveText('partial result');
    await resolveAiLifecycleRun(page, 0, { ok: false, code: 'postprocess_cancelled' });
    await expect(run).toBeEnabled();
    await expect(stop).toBeHidden();
    await expect(page.locator('#toolboxResultText')).toContainText('已取消');
    await sendAiLifecycleEvents(page, 0, lateEvents);
    await expect(page.locator('#toolboxThinkingOutput')).toHaveText('partial reasoning');
    await expect(page.locator('#toolboxModelOutput')).toHaveText('partial result');

    await run.click();
    await expect.poll(() => page.evaluate(() => window.__aiLifecycleRuns.length)).toBe(2);
    const ids = await page.evaluate(() => window.__aiLifecycleRuns.map(item => item.payload.operationId));
    expect(ids[1]).not.toBe(ids[0]);
    await sendAiLifecycleEvents(page, 0, [aiAdmissionEvent, ...lateEvents]);
    await expect(stop).toBeHidden();
    await expect(page.locator('#toolboxThinkingOutput')).toBeEmpty();
    await expect(page.locator('#toolboxModelOutput')).toBeEmpty();
    await sendAiLifecycleEvents(page, 1, [
      aiAdmissionEvent,
      { type: 'postprocess_stream', kind: 'reasoning', text: 'next reasoning' },
      { type: 'postprocess_stream', kind: 'content', text: 'next result' },
    ]);
    await expect(stop).toBeEnabled();
    await sendAiLifecycleEvents(page, 0, lateEvents);
    await expect(page.locator('#toolboxModelOutput')).toHaveText('next result');
    await resolveAiLifecycleRun(page, 1, aiSuccessResult);
    await expect(run).toBeEnabled();
    await sendAiLifecycleEvents(page, 0, lateEvents);
    await sendAiLifecycleEvents(page, 1, [
      { type: 'postprocess_stream', kind: 'reasoning', text: ' tail' },
      { type: 'postprocess_stream', kind: 'content', text: ' tail' },
    ]);
    await expect(page.locator('#toolboxThinkingOutput')).toHaveText('next reasoning tail');
    await expect(page.locator('#toolboxModelOutput')).toHaveText('next result tail');
  });

  test(`AI ${entry} keeps tail events while a pending Stop is later rejected`, async ({ page }) => {
    const run = await prepareDeferredAiLauncher(page, entry);
    await page.evaluate(() => { window.__aiLifecycleDeferCancel = true; });
    await run.click();
    await expect.poll(() => page.evaluate(() => window.__aiLifecycleRuns.length)).toBe(1);
    await sendAiLifecycleEvents(page, 0, [aiAdmissionEvent]);
    await page.locator('#stopToolboxPostprocess').click();
    await expect.poll(() => page.evaluate(() => window.__aiLifecycleCancels.length)).toBe(1);
    await sendAiLifecycleEvents(page, 0, [
      { type: 'postprocess_stream', kind: 'reasoning', text: 'pending reasoning' },
      { type: 'postprocess_stream', kind: 'content', text: 'pending result' },
    ]);
    await expect(page.locator('#toolboxThinkingOutput')).toHaveText('pending reasoning');
    await expect(page.locator('#toolboxModelOutput')).toHaveText('pending result');
    await page.evaluate(() => window.__aiLifecycleResolveCancel({ ok: true, active: true, cancelled: false }));
    await resolveAiLifecycleRun(page, 0, aiSuccessResult);
    await expect(run).toBeEnabled();
    await sendAiLifecycleEvents(page, 0, [{ type: 'postprocess_stream', kind: 'content', text: ' saved' }]);
    await expect(page.locator('#toolboxModelOutput')).toHaveText('pending result saved');
  });
}

test('alignment cache keeps installed models and downloads only verified missing models', async ({page}, testInfo) => {
  await page.addInitScript(() => sessionStorage.setItem('maw.new-features.launcher.session.v1', 'done'));
  await gotoLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    window.requests = [];
    window.states = ['installed', 'installed'];
    window.pywebview = {api: new Proxy({}, {get: (_, method) => method === 'then' ? undefined : async payload => {
      // Like the native bridge, return a copy: UI refreshes must not mutate the backend catalog.
      if (method === 'get_config') return structuredClone(config);
      if (method === 'save_settings' && payload.modelCacheRoot) {
        window.root = payload.modelCacheRoot;
        return {ok:true, modelCacheRoot:window.root};
      }
      if (method === 'choose_folder') {
        window.cancelled = true;
        return {ok:false, cancelled:true};
      }
      if (method === 'get_alignment_models' && window.root) {
        if (window.root.endsWith('empty')) return {ok:true, models:[]};
        return {ok:false};
      }
      if (method === 'get_alignment_models' && window.delay) {
        window.delay = false;
        return new Promise(resolve => {
          window.releases.push(() => resolve({ok:true, modelCacheRoot:'D:/Demo/cache',
            models:config.alignmentModels.map(m => ({...m, installed:true,status:'installed'}))}));
        });
      }
      if (method === 'get_alignment_models') return {ok:true, modelCacheRoot:'D:/Demo/cache',
        models: config.alignmentModels.map((m,i) => ({...m, runtimeAvailable:true, status:window.states[i], installed:window.states[i] === 'installed'})).filter(m => m.id !== window.omitModel)};
      if (method === 'prepare_alignment_model') {
        window.requests.push(payload.modelId);
        if (window.requests.length === 1) return {ok:false, code:'alignment_prepare_failed'};
        window.states[1] = 'installed';
        return {ok:true, alreadyInstalled:true};
      }
      return {ok:true};
    }})};
  }, config);
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  const open = async states => {
    await page.evaluate(states => {
      window.states = states;
      window.MAWLauncher.openSettings('alignmentModelSettingsSection');
    }, states);
  };
  const button = page.locator('#prepareAlignmentModel');
  await open(['installed','installed']);
  await expect(page.locator('#localAlignmentModelList button.ready')).toHaveCount(2);
  await expect(button).toBeHidden();
  await page.locator('#alignmentModelSettingsSection').screenshot({path:testInfo.outputPath('installed.png')});
  await open(['unknown','checking']);
  await expect(page.locator('#localAlignmentModelList button.ready')).toHaveCount(0);
  await expect(button).toBeHidden();
  await open(['missing','missing']);
  await expect(button).toBeEnabled();
  await open(['installed','missing']);
  await expect(page.locator('#localAlignmentModelList button.ready')).toHaveCount(1);
  const installed = page.locator('#localAlignmentModelList button.ready');
  await installed.click();
  await installed.evaluate(el => { window.manualRow = el; });
  await page.locator('#settingsModelsTab').click();
  // Wait for the new list, not the pre-refresh state, before checking the selection.
  await expect.poll(() => installed.evaluate(el => el === window.manualRow)).toBe(false);
  await expect(installed).toHaveAttribute('aria-pressed', 'true');
  await expect(button).toBeHidden();
  // Removing the selected model restores the missing-model fallback.
  await page.evaluate(id => { window.omitModel = id; }, config.alignmentModels[0].id);
  await page.locator('#settingsModelsTab').click();
  await expect(installed).toHaveCount(0);
  await expect(page.locator('#localAlignmentModelList [aria-pressed=true]')).toHaveAttribute('data-model-id', config.alignmentModels[1].id);
  await page.evaluate(() => { window.omitModel = null; });
  await button.click();
  await expect(page.locator('#errorNotice')).toBeVisible();
  await expect(page.locator('#pageSettings #errorNotice')).toBeVisible();
  await page.locator('#errorNoticeAction').click();
  await expect.poll(() => page.evaluate(() => window.requests)).toEqual([config.alignmentModels[1].id, config.alignmentModels[1].id]);
  await expect(button).toBeHidden();
  await page.locator('#navTranscribe').click();
  await open(['installed','installed']);
  await expect(button).toBeHidden();
  await open(['installed','missing']);
  await expect(button).toBeEnabled();
  await page.locator('#pickLocalModelCachePath').evaluate(el => el.click());
  await page.waitForFunction(() => window.cancelled);
  await expect(button).toBeEnabled();
  expect(await page.evaluate(() => window.MAWLauncher.config.modelCacheRoot)).toBe('D:/Demo/cache');
  await page.evaluate(() => { window.releases = []; });
  for (const count of [1, 2]) {
    await page.evaluate(() => {
      window.delay = true;
      window.MAWLauncher.openSettings('alignmentModelSettingsSection');
    });
    await page.waitForFunction(count => window.releases.length === count, count);
  }
  for (const name of ['failed', 'empty']) {
    await page.locator('#localModelCachePath').evaluate((input, name) => {
      input.value = 'D:/Demo/' + name;
      input.dispatchEvent(new Event('change', { bubbles:true }));
    }, name);
    await expect.poll(() => page.evaluate(() => window.MAWLauncher.config.modelCacheRoot)).toBe('D:/Demo/' + name);
    await expect(page.locator('#localModelCachePath')).toBeEnabled();
    await page.evaluate(() => window.releases.pop()());
    await expect(page.locator('#localAlignmentModelList button.ready')).toHaveCount(0);
    await expect(button).toBeHidden();
    expect(await page.evaluate(() => window.MAWLauncher.config.modelCacheRoot)).toBe('D:/Demo/' + name);
  }
});

test('shared batch settings follow provider selection without changing connection verification', async ({page}, info) => {
  await gotoLauncher(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await expect(page.locator('#aiBatchDefault')).toHaveValue('5');
  await expect(page.locator('#aiBatchProvider')).toHaveValue('0');
  await expect(page.locator('#aiBatchReduce')).toBeChecked();
  await page.locator('#aiBatchDefault').selectOption('4');
  await page.locator('#aiBatchProvider').selectOption('2');
  await page.locator('#aiBatchReduce').uncheck();
  await page.locator('#saveLlmSettings').click();
  await expect(page.locator('#llmSettingsSaveStatus')).not.toBeEmpty();
  await page.locator('#llmProvider').selectOption('zhipu');
  await expect(page.locator('#aiBatchDefault')).toHaveValue('4');
  await expect(page.locator('#aiBatchProvider')).toHaveValue('0');
  await page.locator('#llmProvider').selectOption('deepseek');
  await expect(page.locator('#aiBatchProvider')).toHaveValue('2');
  await page.locator('#aiBatchSettings').scrollIntoViewIfNeeded();
  await page.locator('#llmSettingsSection').screenshot({path:info.outputPath('launcher-batches.png')});
  const gap = await page.evaluate(() => document.querySelector('#aiBatchReduce').getBoundingClientRect().top
      - document.querySelector('#aiBatchProvider').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
});
