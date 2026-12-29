import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, makeTempDir, PYTHON_RUNNER, startBlankServer, startProtocolEditor, startServer } from './helpers.mjs';

const run = promisify(execFile);

async function dispatchLink(query, settings, server) {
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
}

for (const mode of ['player-error', 'source-error', 'replace', 'timeout']) {
  test(`confirmed local seek is retired on media ${mode}`, async ({ page }) => {
    const directory = makeTempDir(`protocol-media-${mode}`);
    const settings = join(directory, 'settings');
    let server;
    try {
      mkdirSync(settings);
      server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
      await disableOnboarding(page);
      await page.goto(server.url);
      await page.bringToFront();
      const { makeProject } = createUtilsModule();
      const project = makeProject([{ start: 0, end: 3000, text: '媒体测试' }]); project.speakers = [];
      await page.locator('#open-project-file').setInputFiles({ name: 'media-test.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
      await expect(page.locator('#json-name')).toHaveText('media-test.mosp');
      const first = generateWav(join(directory, 'first.wav'), 3);
      await page.locator('#load-media-file').setInputFiles(first);
      await expect.poll(() => page.locator('#player').evaluate(media => media.readyState)).toBeGreaterThanOrEqual(1);
      await page.locator('#player').evaluate(media => {
        Object.defineProperty(media, 'readyState', { configurable: true, get: () => 0 });
      });
      await dispatchLink('time=1700', settings, server);
      const dialog = page.getByRole('dialog', { name: 'MAW 工程链接' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '跳转到时间' }).click();
      await expect(dialog).toBeHidden();
      if (mode === 'replace') {
        await page.evaluate(() => { window.__oldProtocolPlayer = document.querySelector('#player'); });
        const second = generateWav(join(directory, 'second.wav'), 3);
        await page.locator('#load-media-file').setInputFiles(second);
        await expect(page.locator('#media-name')).toHaveText('second.wav');
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(page.locator('#now')).not.toHaveText('00:01.700');
        await page.locator('#player').evaluate(media => {
          Object.defineProperty(media, 'readyState', { configurable: true, get: () => 0 });
        });
        await dispatchLink('time=2100', settings, server);
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: '跳转到时间' }).click();
        await expect(dialog).toBeHidden();
        await page.evaluate(() => window.__oldProtocolPlayer.dispatchEvent(new Event('error')));
        await page.locator('#player').evaluate(media => { delete media.readyState; media.dispatchEvent(new Event('loadedmetadata')); });
        await expect(page.locator('#now')).toHaveText('00:02.100');
      } else {
        if (mode !== 'timeout') await page.locator('#player').evaluate((media, which) => {
          const target = which === 'source-error' ? media.querySelector('source') : media;
          target.dispatchEvent(new Event('error'));
        }, mode);
        await expect(page.getByText('媒体无法读取，未跳转到链接时间', { exact: true })).toBeVisible({ timeout: 12000 });
        const second = generateWav(join(directory, 'recovered.wav'), 3);
        await page.locator('#load-media-file').setInputFiles(second);
        await expect(page.locator('#media-name')).toHaveText('recovered.wav');
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(page.locator('#now')).not.toHaveText('00:01.700');
      }
    } finally { await server?.stop(); cleanupTempDir(directory); }
  });
}

test('local time confirmation survives rejected attach and committed blur', async ({ page }) => {
  const directory = makeTempDir('protocol-rejected-attach');
  const settings = join(directory, 'settings');
  let server;
  const dispatch = time => dispatchLink(`time=${time}`, settings, server);
  try {
    mkdirSync(settings);
    server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
    await disableOnboarding(page);
    await page.goto(server.url);
    await page.bringToFront();
    const { makeProject } = createUtilsModule();
    const dialog = page.getByRole('dialog', { name: 'MAW 工程链接' });
    for (const [index, media] of ['missing.wav', 'Z:\\missing\\missing.wav'].entries()) {
      const project = makeProject([{ start: 0, end: 3000, text: `本地 ${index}` }], { projectFields: { media } });
      project.speakers = [];
      const rejected = page.waitForResponse(r => r.url().endsWith('/api/project/attach') && r.status() === 400);
      await page.locator('#open-project-file').setInputFiles({ name: `missing-${index}.mosp`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
      await rejected;
      const mediaModal = page.locator('#project-media-modal');
      if (await mediaModal.isVisible()) await page.keyboard.press('Escape');
      const skip = page.getByRole('button', { name: /跳过/ });
      if (await skip.isVisible()) await skip.click();
      await dispatch(625 + index);
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '取消' }).click();
      await expect(dialog).toBeHidden();
    }
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await page.reload();
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['1\n00:00:00,000 --> 00:00:03,000\n拖入字幕\n'], 'dropped.srt', { type: 'text/plain' }));
      return data;
    });
    await page.dispatchEvent('body', 'drop', { dataTransfer: transfer });
    await expect(page.locator('#json-name')).toHaveText('导入字幕：dropped.srt');
    await dispatch(900);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(page.locator('#now')).toHaveText('00:00.900');
  } finally { await server?.stop(); cleanupTempDir(directory); }
});

test('confirmed local time survives a delayed response while unfocused', async ({ page }) => {
  const directory = makeTempDir('protocol-blur-response');
  const settings = join(directory, 'settings');
  let server;
  try {
    mkdirSync(settings);
    server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
    await disableOnboarding(page);
    await page.goto(server.url);
    await page.bringToFront();
    const { makeProject } = createUtilsModule();
    const dialog = page.getByRole('dialog', { name: 'MAW 工程链接' });
    const dispatch = time => dispatchLink(`time=${time}`, settings, server);
    const project = makeProject([{ start: 0, end: 3000, text: '延迟响应' }]); project.speakers = [];
    await page.locator('#open-project-file').setInputFiles({ name: 'delayed.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
    await expect(page.locator('#json-name')).toHaveText('delayed.mosp');
    await dispatch(1250);
    await expect(dialog).toBeVisible();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    let received;
    const accepted = new Promise(resolve => { received = resolve; });
    const delayResponse = async route => {
      if (route.request().postDataJSON()?.action !== 'local-seek') return route.fallback();
      const response = await route.fetch(); received(); await gate; await route.fulfill({ response });
    };
    await page.route('**/api/project/protocol-link', delayResponse);
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await accepted;
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    const completed = page.waitForResponse(r => r.url().endsWith('/protocol-link')
      && r.request().postDataJSON()?.action === 'local-seek');
    release();
    expect((await completed).status()).toBe(200);
    await expect(dialog).toBeHidden();
    await expect(page.locator('#now')).toHaveText('00:00.000');
    await page.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')); });
    await expect(page.locator('#now')).toHaveText('00:01.250');
    await page.unroute('**/api/project/protocol-link', delayResponse);

    const wave = generateWav(join(directory, 'source.wav'), 3);
    await page.locator('#load-media-file').setInputFiles(wave);
    await expect.poll(() => page.locator('#player').evaluate(media => media.readyState)).toBeGreaterThanOrEqual(1);
    await page.locator('#player').evaluate(media => {
      Object.defineProperty(media, 'readyState', { configurable: true, get: () => 0 });
    });
    await dispatch(900);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(dialog).toBeHidden();
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    const beforeMetadata = await page.locator('#now').textContent();
    await page.locator('#player').evaluate(media => {
      delete media.readyState;
      media.dispatchEvent(new Event('loadedmetadata'));
    });
    await expect(page.locator('#now')).toHaveText(beforeMetadata);
    await page.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')); });
    await expect(page.locator('#now')).toHaveText('00:00.900');

    await page.locator('#player').evaluate(media => {
      Object.defineProperty(media, 'readyState', { configurable: true, get: () => 0 });
    });
    await dispatch(1300);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(dialog).toBeHidden();
    await dispatch(1500);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(dialog).toBeHidden();
    await page.locator('#player').evaluate(media => {
      delete media.readyState;
    });
    await expect.poll(() => page.locator('#player').evaluate(media => media.readyState)).toBeGreaterThanOrEqual(1);
    await page.locator('#player').evaluate(media => media.dispatchEvent(new Event('loadedmetadata')));
    await expect(page.locator('#now')).toHaveText('00:01.500');
    await page.locator('#player').evaluate(media => {
      Object.defineProperty(media, 'readyState', { configurable: true, get: () => 0 });
    });
    await dispatch(1700);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(dialog).toBeHidden();
    page.once('dialog', prompt => prompt.accept());
    await page.locator('#open-project-file').setInputFiles({ name: 'replacement.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) });
    await expect(page.locator('#json-name')).toHaveText('replacement.mosp');
    await page.locator('#player').evaluate(media => {
      delete media.readyState;
      media.dispatchEvent(new Event('loadedmetadata'));
    });
    await expect(page.locator('#now')).not.toHaveText('00:01.700');

    await dispatch(2000);
    await expect(dialog).toBeVisible();
    let releaseCancel, cancelAccepted;
    const cancelGate = new Promise(resolve => { releaseCancel = resolve; });
    const cancelSent = new Promise(resolve => { cancelAccepted = resolve; });
    const delayCancel = async route => {
      if (route.request().postDataJSON()?.action !== 'local-dismiss') return route.fallback();
      const response = await route.fetch(); cancelAccepted(); await cancelGate; await route.fulfill({ response });
    };
    await page.route('**/api/project/protocol-link', delayCancel);
    await dialog.getByRole('button', { name: '取消' }).click();
    await cancelSent;
    await page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')); });
    const cancelResponse = page.waitForResponse(r => r.url().endsWith('/protocol-link')
      && r.request().postDataJSON()?.action === 'local-dismiss');
    releaseCancel();
    expect((await cancelResponse).status()).toBe(200);
    await page.unroute('**/api/project/protocol-link', delayCancel);
    await page.evaluate(() => { delete document.hasFocus; window.dispatchEvent(new Event('focus')); });
    await dispatch(2200);
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('2200 ms');
    await dialog.getByRole('button', { name: '取消' }).click();
  } finally { await server?.stop(); cleanupTempDir(directory); }
});

test('local projects confirm time links and cancel without blocking the next request', async ({ page }, testInfo) => {
  const directory = makeTempDir('editor-protocol-local');
  const settings = join(directory, 'settings');
  let server;
  const dispatch = time => dispatchLink(`time=${time}`, settings, server);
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
    await dispatchLink(`file=${encodeURIComponent(target)}`, settings, server);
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
    await expect(dialog).toBeHidden();
    // The old tab must stay quiet on the next poll without consuming the new tab's link.
    const nextPeek = await page.waitForResponse(r => r.url().endsWith('/protocol-link')
      && r.request().postDataJSON()?.action === 'peek' && r.ok());
    expect((await nextPeek.json()).link.timeMs).toBe(2100);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(dialog).toBeHidden();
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

test('a recovered draft accepts a time link as a local copy without rebinding the saved project', async ({ page }, testInfo) => {
  const directory = makeTempDir('protocol-recovered');
  const settings = join(directory, 'settings');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
    await disableOnboarding(page);
    await page.goto(new URL('?lang=en', server.url).href);
    const project = createUtilsModule().makeProject([{ start: 0, end: 3000, text: 'original' }]);
    await page.locator('#open-project-file').setInputFiles({ name: 'local.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)) });
    await page.locator('.cue[data-idx="0"]').click();
    await page.locator('#cue-panel-text').fill('saved as draft');
    await page.locator('#cue-panel-text').press('Tab');
    await expect(page.locator('#recovery-draft-status')).toHaveText('Draft saved');
    await page.goto(new URL('?lang=en', server.url).href);
    await page.getByRole('button', { name: 'Recovery drafts' }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Recover copy' }).click();
    await expect(page.locator('#recovery-draft-status')).toContainText('Draft restored');
    await page.bringToFront();
    await dispatchLink('time=750', settings, server);
    const dialog = page.locator('#protocol-link-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Seek to the linked time in the current local project?');
    await dialog.screenshot({ path: testInfo.outputPath('recovered-time-confirmation.png') });
    await dialog.getByRole('button', { name: 'Seek to time' }).click();
    await expect(page.locator('#now')).toHaveText('00:00.750');
    await expect(page.locator('.cue[data-idx="0"]')).toContainText('saved as draft');
    await expect(page.locator('#recovery-draft-status')).toContainText('Draft restored');
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('Save As in a blank tab requires local confirmation before seeking imported media', async ({ page }) => {
  const directory = makeTempDir('protocol-browser-save');
  const settings = join(directory, 'settings');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
    await disableOnboarding(page);
    await page.goto(server.url);
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      window.showDirectoryPicker = async () => root;
      window.showSaveFilePicker = async () => root.getFileHandle('copy.mosp', { create: true });
    });
    await page.keyboard.press('ControlOrMeta+Shift+s');
    await expect(page.locator('#json-name')).toHaveText('copy.mosp');
    await page.locator('#load-media-file').setInputFiles(generateWav(join(directory, 'audio.wav'), 3));
    const player = page.locator('#player');
    await expect.poll(() => player.evaluate(media => media.readyState)).toBeGreaterThanOrEqual(1);
    await dispatchLink('time=1800', settings, server);
    const dialog = page.locator('#protocol-link-dialog');
    await expect(dialog).toBeVisible();
    expect(await player.evaluate(media => media.currentTime)).toBe(0);
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(page.locator('#now')).toHaveText('00:01.800');
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('local time links still work after a linked project could not be opened', async ({ page }) => {
  const directory = makeTempDir('protocol-missing');
  const settings = join(directory, 'settings');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), settings, { production: true, isolateAiSettings: true });
    await disableOnboarding(page);
    await page.goto(server.url);
    const project = createUtilsModule().makeProject([{ start: 0, end: 3000, text: 'local' }]);
    await page.locator('#open-project-file').setInputFiles({ name: 'local.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)) });
    await expect(page.locator('#json-name')).toHaveText('local.mosp');
    const dialog = page.locator('#protocol-link-dialog');
    await dispatchLink('file=' + encodeURIComponent(join(directory, 'moved.mosp')), settings, server);
    const result = page.waitForResponse(r => r.url().endsWith('/protocol-link')
      && r.request().postDataJSON()?.action === 'result' && r.ok());
    await dialog.locator('#protocol-link-open').click();
    expect((await (await result).json()).applied).toBe(false);
    await expect(dialog).toBeHidden();
    await dispatchLink('time=900', settings, server);
    await dialog.getByRole('button', { name: '跳转到时间' }).click();
    await expect(page.locator('#now')).toHaveText('00:00.900');
    await expect(page.locator('#json-name')).toHaveText('local.mosp');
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
  const dispatch = query => dispatchLink(query, settings, server);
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
    await dispatch('file=' + encodeURIComponent(target) + '&time=0');
    // Reopening the same project keeps the title and the old player is already ready.
    await Promise.all([
      page.waitForEvent('load'),
      dialog.getByRole('button', { name: '打开工程' }).click(),
    ]);
    await page.waitForFunction(() => document.querySelector('#player')?.readyState >= 1);
    await expect.poll(() => player.evaluate(media => media.currentTime)).toBe(0);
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

test('a link from a temporary sample requires confirmed Save As before switching', async ({ page }) => {
  const directory = makeTempDir('editor-protocol-sample');
  const project = join(directory, 'sample.mosp');
  const target = join(directory, 'next.mosp');
  const media = join(directory, 'sample.mp4');
  const settings = join(directory, 'settings');
  let server;
  try {
    copyFileSync(new URL('../../assets/sample-project/sample.mosp', import.meta.url), project);
    const original = readFileSync(project, 'utf8');
    const next = createUtilsModule().makeProject([{ start: 0, end: 1000, text: 'Next project' }]);
    next.speakers = [];
    writeFileSync(target, JSON.stringify(next));
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:d=7',
      '-c:v', 'libx264', '-preset', 'ultrafast', media], { timeout: 30_000, windowsHide: true });
    let saved;
    await page.exposeFunction('captureCopy', text => { saved = JSON.parse(text); });
    await page.addInitScript(() => {
      window.picks = 0;
      window.showSaveFilePicker = async () => {
        if (!window.picks++) throw new DOMException('Cancelled', 'AbortError');
        return { name: 'kept.mosp', createWritable: async () => ({
          write: async blob => window.captureCopy(await blob.text()), close: async () => {},
        }) };
      };
    });
    await disableOnboarding(page);
    server = await startServer(project, media, await findFreePort(), {
      sampleSession: true, sampleExportMedia: media, env: { MAW_APP_DATA_ROOT: settings },
    });
    await page.goto(server.url);
    await page.bringToFront();
    await page.locator('.cue').first().click();
    await page.locator('#cue-panel-text').fill('Unsaved practice');
    await page.locator('#cue-panel-target').click();
    await dispatchLink('file=' + encodeURIComponent(target), settings, server);
    const dialog = page.getByRole('dialog', { name: 'MAW 工程链接' });
    const open = dialog.getByRole('button', { name: '保存后打开' });
    await open.click();
    await expect(dialog.getByRole('status')).toContainText('未切换工程');
    expect(await page.evaluate(() => window.picks)).toBe(1);
    expect(saved).toBeUndefined();
    await open.click();
    await expect(page.locator('#json-name')).toHaveText('next.mosp');
    expect(saved.tracks.find(track => track.role === 'main').segments[0].text).toBe('Unsaved practice');
    expect(readFileSync(project, 'utf8')).toBe(original);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});
