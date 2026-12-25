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
    await dialog.getByRole('button', { name: '打开工程' }).click();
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
