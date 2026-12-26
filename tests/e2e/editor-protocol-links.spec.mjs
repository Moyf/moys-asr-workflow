import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, makeTempDir, PYTHON_RUNNER, startBlankServer, startProtocolEditor } from './helpers.mjs';

const run = promisify(execFile);

test('local projects confirm time links and cancel without blocking the next request', async ({ page }, testInfo) => {
  const directory = makeTempDir('editor-protocol-local');
  const settings = join(directory, 'settings');
  let server;
  const dispatchLink = async (query) => {
    await run(PYTHON_RUNNER.command, [...PYTHON_RUNNER.prefixArgs, '-B', '-c', [
      'from maw import editor_protocol',
      'from maw_gui import run_entrypoint',
      'editor_protocol._show_message = lambda *args, **kwargs: None',
      'raise SystemExit(run_entrypoint())',
    ].join('\n'), '--protocol-uri', `maw://editor?${query}`], {
      timeout: 8000, env: { ...process.env, MAW_APP_DATA_ROOT: settings },
    });
  };
  const dispatch = time => dispatchLink(`time=${time}`);
  try {
    mkdirSync(settings);
    server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
    await disableOnboarding(page);
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await page.goto(server.url);
    await page.bringToFront();
    await page.locator('#new-project').click();
    await expect(page.locator('#json-name')).toHaveText('untitled.mosp');
    const dialog = page.getByRole('dialog', { name: 'MAW 工程链接' });
    await dispatch(625);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('625 ms');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    const { makeProject } = createUtilsModule();
    const project = makeProject([{ start: 0, end: 3000, text: '本地字幕' }]);
    project.speakers = [];
    await page.locator('#open-project-file').setInputFiles({ name: 'local.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)) });
    await expect(page.locator('#json-name')).toHaveText('local.mosp');
    await page.locator('#cues-container .cue .text').first().dblclick();
    await page.locator('#cues-container [contenteditable="plaintext-only"]').fill('未保存的本地字幕');
    await dispatch(1250);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('1250 ms');
    const gap = await dialog.evaluate(element => element.querySelector('.actions').getBoundingClientRect().top
      - element.querySelector('code').getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(8);
    await dialog.screenshot({ path: testInfo.outputPath('local-time-confirmation.png') });
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#now')).toHaveText('00:01.250');
    await expect(page.locator('#json-name')).toHaveText('local.mosp');
    await expect(page.locator('#cues-container').getByText('未保存的本地字幕', { exact: true })).toBeVisible();

    await dispatch(1600);
    await expect(dialog).toBeVisible();
    const afterSwitchPeek = page.waitForResponse(r => r.url().endsWith('/protocol-link')
      && r.request().postDataJSON()?.action === 'peek' && r.ok());
    page.once('dialog', prompt => prompt.accept());
    await page.locator('#open-project-file').setInputFiles({ name: 'switched.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)) });
    await expect(page.locator('#json-name')).toHaveText('switched.mosp');
    await afterSwitchPeek;
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('1600 ms');
    await dialog.getByRole('button', { name: '取消' }).click();
    await expect(dialog).toBeHidden();

    await dispatch(1800);
    await expect(dialog).toBeVisible();
    const other = await page.context().newPage();
    await disableOnboarding(other);
    await other.goto(server.url);
    // Headless Chromium can report focus in both pages; model the blur event
    // explicitly while retaining real server and browser interactions.
    await page.evaluate(() => {
      document.hasFocus = () => false;
      window.dispatchEvent(new Event('blur'));
    });
    await other.bringToFront();
    await expect(dialog).toBeHidden();
    await expect(other.getByText('尚未打开工程，请先打开工程后重新点击链接', { exact: true })).toBeVisible();
    await other.close();

    await page.bringToFront();
    await page.evaluate(() => { delete document.hasFocus; });
    const target = join(directory, 'server-target.mosp');
    writeFileSync(target, JSON.stringify(project));
    const newer = await page.context().newPage();
    await disableOnboarding(newer);
    await newer.goto(server.url);
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    await newer.bringToFront();
    await dispatchLink(`file=${encodeURIComponent(target)}`);
    const newerDialog = newer.getByRole('dialog', { name: 'MAW 工程链接' });
    await expect(newerDialog).toBeVisible();
    await newerDialog.getByRole('button', { name: '打开工程' }).click();
    await expect(newer.locator('#json-name')).toHaveText('server-target.mosp');
    await newer.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    await page.bringToFront();
    await page.evaluate(() => { delete document.hasFocus; });
    await dispatch(2100);
    await expect(dialog).toBeVisible();
    const staleResponse = page.waitForResponse(r => r.url().endsWith('/protocol-link')
      && r.request().postDataJSON()?.action === 'local-seek');
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    expect((await staleResponse).status()).toBe(409);
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    const accepted = newer.waitForResponse(r => r.url().endsWith('/protocol-link')
      && r.request().postDataJSON()?.action === 'seek');
    await newer.bringToFront();
    await newer.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')); });
    expect((await accepted).status()).toBe(200);
    await expect(newer.locator('#now')).toHaveText('00:02.100');
    await newer.close();
    await page.bringToFront();
    await page.evaluate(() => { delete document.hasFocus; });
    await page.route('**/api/project/switch-intent', route => route.fulfill({ status: 500, json: { ok: false } }));
    await page.locator('#open-project-file').setInputFiles({ name: 'failed-binding.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)) });
    await expect(page.locator('#json-name')).toHaveText('failed-binding.mosp');
    await dispatch(2200);
    await expect(page.getByText('无法确认工程切换，请先导出当前工程后刷新页面重试', { exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('cold MAW link waits for confirmation before opening the project', async ({ page }) => {
  const directory = makeTempDir('editor-protocol-cold');
  let server;
  try {
    const original = join(directory, '冷启动工程.mosp');
    const { makeProject } = createUtilsModule();
    const data = makeProject([{ start: 0, end: 1500, text: '冷启动字幕' }]);
    data.speakers = [];
    writeFileSync(original, JSON.stringify(data));
    server = await startProtocolEditor(await findFreePort(), join(directory, 'settings'),
      `maw://editor?file=${encodeURIComponent(original)}`);
    await disableOnboarding(page);
    await page.goto(server.url);
    const dialog = page.getByRole('dialog', { name: 'MAW 工程链接' });
    await expect(dialog).toBeVisible();
    await expect(page.locator('#json-name')).toHaveClass(/empty/);
    await dialog.getByRole('button', { name: '打开工程' }).click();
    await expect(page.locator('#json-name')).toHaveText('冷启动工程.mosp');
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('MAW links confirm project switches, preserve edits on cancel and seek in milliseconds', async ({ page }, testInfo) => {
  const directory = makeTempDir('editor-protocol');
  const settings = join(directory, 'settings');
  const original = join(directory, '原工程 #1.mosp');
  const target = join(directory, '新工程 & 2.mosp');
  const wave = join(directory, 'source.wav');
  const { makeProject } = createUtilsModule();
  const dispatch = async (query) => {
    const { stdout } = await run(PYTHON_RUNNER.command, [...PYTHON_RUNNER.prefixArgs, '-B', '-c', [
      'from maw import editor_protocol',
      'from maw_gui import run_entrypoint',
      'editor_protocol._show_message = lambda message, **kwargs: print(message)',
      'raise SystemExit(run_entrypoint())',
    ].join('\n'), '--protocol-uri', `maw://editor?${query}`], {
      timeout: 8_000,
      env: { ...process.env, MAW_APP_DATA_ROOT: settings, PYTHONIOENCODING: 'utf-8' },
    });
    expect(stdout).toContain(server.url);
  };
  const linkFor = (file) => `file=${encodeURIComponent(file)}&time=625`;
  const dialog = page.getByRole('dialog', { name: 'MAW 工程链接' });
  const player = page.locator('#player');
  const projectName = page.locator('#json-name');
  let server;
  try {
    mkdirSync(settings);
    writeFileSync(join(settings, 'server-editor-settings.json'), JSON.stringify({ onboarding_status: 'completed' }));
    generateWav(wave, 2);
    for (const [path, text] of [[original, '原始字幕'], [target, '新字幕']]) {
      const data = makeProject([{ start: 0, end: 1500, text }], { projectFields: { media: 'source.wav' } });
      data.speakers = [];
      writeFileSync(path, JSON.stringify(data));
    }
    const before = readFileSync(original, 'utf8');
    server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
    await disableOnboarding(page);
    await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
    await page.goto(server.url);
    await page.bringToFront();

    await dispatch('time=625');
    await expect(page.getByText('尚未打开工程，请先打开工程后重新点击链接', { exact: true })).toBeVisible();

    await dispatch(linkFor(original));
    await expect(dialog).toBeVisible();
    await expect(projectName).toHaveClass(/empty/);
    const spacing = await dialog.evaluate((element) => {
      const box = (selector) => element.querySelector(selector).getBoundingClientRect();
      const actions = box('.actions');
      return Math.min(box('code').top - box('.modal-desc').bottom, actions.top - box('code').bottom);
    });
    expect(spacing).toBeGreaterThanOrEqual(8);
    await page.screenshot({ path: testInfo.outputPath('protocol-confirmation.png') });
    await dialog.getByRole('button', { name: '打开工程' }).click();
    await expect(projectName).toHaveText('原工程 #1.mosp');
    await expect.poll(() => player.evaluate((media) => media.currentTime)).toBeCloseTo(0.625, 2);

    const originalCue = page.locator('#cues-container .cue[data-idx="0"] .text');
    await originalCue.dblclick();
    const editor = page.locator('#cues-container [contenteditable="plaintext-only"]');
    await editor.fill('保留这条修改');
    await dispatch(linkFor(target));
    await expect(dialog.getByRole('button', { name: '保存后打开' })).toBeVisible();
    const protocolRoute = '**/api/project/protocol-link';
    let droppedCancel = false;
    const dropFirstCancel = (route) => {
      if (!droppedCancel && route.request().postDataJSON().action === 'dismiss') {
        droppedCancel = true;
        return route.abort('failed');
      }
      return route.fallback();
    };
    await page.route(protocolRoute, dropFirstCancel);
    const cancelRetried = page.waitForResponse(response => response.url().endsWith('/protocol-link')
      && response.request().postDataJSON().action === 'dismiss' && response.ok());
    await dialog.getByRole('button', { name: '取消' }).click();
    await cancelRetried;
    await page.unroute(protocolRoute, dropFirstCancel);
    expect(droppedCancel).toBe(true);
    await expect(dialog).toBeHidden();
    await expect(projectName).toHaveText('原工程 #1.mosp');
    await expect(page.getByText('保留这条修改', { exact: true }).first()).toBeVisible();
    expect(readFileSync(original, 'utf8')).toBe(before);

    await dispatch(linkFor(target));
    const saveRoute = '**/api/project';
    const rejectSave = (route) => route.fulfill({ status: 500, json: { ok: false, error: '测试写入失败' } });
    await page.route(saveRoute, rejectSave);
    await dialog.getByRole('button', { name: '保存后打开' }).click();
    await expect(dialog.getByRole('status')).toHaveText('未切换工程。请保存当前修改后重试，或取消链接。');
    await expect(projectName).toHaveText('原工程 #1.mosp');
    expect(readFileSync(original, 'utf8')).toBe(before);

    await page.unroute(saveRoute, rejectSave);
    let droppedOpen = false;
    let rejectedAfterOpen = false;
    await page.route(protocolRoute, async (route) => {
      const { action } = route.request().postDataJSON();
      if (action !== 'open') return route.fallback();
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (droppedOpen) {
        rejectedAfterOpen = true;
        return route.fulfill({ status: 400, json: { ok: false, error: '提交后服务端返回错误' } });
      }
      droppedOpen = true;
      await route.abort('failed');
    });
    await dialog.getByRole('button', { name: '保存后打开' }).click();
    await expect(projectName).toHaveText('新工程 & 2.mosp');
    expect(droppedOpen).toBe(true);
    expect(JSON.parse(readFileSync(original, 'utf8')).tracks[0].segments[0].text).toBe('保留这条修改');
    await expect.poll(() => player.evaluate((media) => media.currentTime)).toBeCloseTo(0.625, 2);
    await dispatch('time=1250');
    await expect.poll(() => player.evaluate((media) => media.currentTime)).toBeCloseTo(1.25, 2);
    await expect(dialog).toBeHidden();
    await expect(projectName).toHaveText('新工程 & 2.mosp');

    await page.route('**/media', route => route.fulfill({ status: 404 }));
    await dispatch(linkFor(original));
    await dialog.getByRole('button', { name: '打开工程' }).click();
    await expect(projectName).toHaveText('原工程 #1.mosp');
    expect(rejectedAfterOpen).toBe(true);
    await expect(page.getByText('媒体无法读取，未跳转到链接时间', { exact: true })).toBeVisible({ timeout: 12_000 });

    const subtitleOnly = join(directory, '仅字幕.mosp');
    const subtitleData = makeProject([{ start: 1000, end: 3500, text: '无媒体字幕' }], { projectFields: { media: '' } });
    subtitleData.speakers = [];
    writeFileSync(subtitleOnly, JSON.stringify(subtitleData));
    await dispatch(`file=${encodeURIComponent(subtitleOnly)}&time=2500`);
    await dialog.getByRole('button', { name: '打开工程' }).click();
    await expect(projectName).toHaveText('仅字幕.mosp');
    await expect(page.locator('#now')).toHaveText('00:02.500');
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});
