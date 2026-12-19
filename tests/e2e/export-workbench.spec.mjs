import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, importProject, makeTempDir, startServer } from './helpers.mjs';

const missingFont = 'MAW Workbench Fixture Missing Font';
const beforeGap = '蓝色潮汐';
const insideGap = '只在切口中间';
const afterGap = '下一站';
const secondaryText = 'After the cut';
const noExport = 'NOT THE ACTIVE TRACK';
const makeTestSource = (root, rate) => {
  const media = join(root, '测试 dual track.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'testsrc2=size=192x108:rate=' + rate + ':duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=4',
    '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', '-c:a', 'aac', media],
  { timeout: 20_000, windowsHide: true, stdio: 'pipe' });
  const project = importProject({
    media: '测试 dual track.mp4',
    gap_remove: { gaps: [{ start: 1000, end: 1600, removed: true }] },
    segments: [
      { start: 200, end: 850, text: beforeGap },
      { start: 1200, end: 1500, text: insideGap },
      { start: 2000, end: 3200, text: afterGap },
      { start: 3300, end: 3400, text: noExport, disabled: true },
    ],
  }).project;
  project.tracks.push(
    { id: 'en-export', role: 'secondary', name: 'English', enabled: true,
      segments: [{ id: 'en-1', start: 2100, end: 2900, text: secondaryText }] },
  );
  project.bilingual = { active_track_id: 'en-export', display_mode: 'both' };
  if (rate === '30000/1001') project.media_metadata = { video_fps: 30, video_fps_ratio: '30/1',
    video_width: 192, video_height: 108, audio_tracks: [] }; // Stale metadata also omits both live audio streams.
  const path = join(root, 'stage.mosp');
  writeFileSync(path, JSON.stringify(project), 'utf8');
  return { path, media };
};

async function configure(page) {
  await disableOnboarding(page, { skipNewFeatures: true });
  await page.addInitScript(() => {
    window.workbenchSaves = [];
    window.showSaveFilePicker = async ({ suggestedName }) => ({
      name: suggestedName,
      async createWritable() {
        const chunks = [];
        return { async write(data) { chunks.push(data); }, async close() {
          const blob = new Blob(chunks);
          window.workbenchSaves.push({
            name: suggestedName,
            text: suggestedName.endsWith('.mp4') ? '' : await blob.text(),
            bytes: suggestedName.endsWith('.mp4') ? [...new Uint8Array(await blob.arrayBuffer())] : [],
          });
        }, async abort() {} };
      },
    });
  });
  await page.route('**/api/ass-font-aliases', route => route.fulfill({ json: {
    schema: 'moy.asr.font_aliases.v1',
    fonts: [{ canonical: 'Fixture Family', family: ['Fixture Family'], names: ['Fixture Family'] }],
  } }));
  await page.route('**/api/ass-font-coverage', route => route.fulfill({ json: {
    schema: 'moy.asr.font_coverage.v1', faces: [],
    cmaps: [], fallbacks: [], complete: true,
  } }));
}

async function workspace(page, server) {
  await configure(page);
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelector('#player').readyState >= 1 && document.querySelector('.cue[data-idx]'));
  await page.locator('#export-workbench-btn').click();
  const dialog = page.locator('#export-workbench');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function save(page, dialog, key, extension) {
  const count = await page.evaluate(() => window.workbenchSaves.length);
  await dialog.locator('[data-output="' + key + '"]').click();
  await expect.poll(() => page.evaluate(() => window.workbenchSaves.length), { timeout: 15_000 }).toBe(count + 1);
  const artifact = await page.evaluate(() => window.workbenchSaves.at(-1));
  expect(artifact.name).toMatch(new RegExp('\\.' + extension + '$'));
  return artifact.text;
}

function inspectXml(page, xml) {
  return page.evaluate(xml => {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const number = (root, selector) => Number(root.querySelector(selector)?.textContent);
    return {
      bad: Boolean(doc.querySelector('parsererror')),
      nativeText: doc.querySelectorAll('effectid').length,
      video: [...doc.querySelectorAll('sequence > media > video > track > clipitem')].map(item =>
        [number(item, 'start'), number(item, 'end'), number(item, 'in'), number(item, 'out')]),
      audio: [...doc.querySelectorAll('sequence > media > audio > track > clipitem')].map(item => number(item, 'sourcetrack trackindex')),
      rate: number(doc, 'sequence > rate timebase'), ntsc: doc.querySelector('sequence > rate ntsc').textContent,
      sampleRate: number(doc, 'sequence > media > audio > format samplerate'),
      channels: number(doc, 'sequence > media > audio sourcetrack channelcount'),
      duration: number(doc, 'sequence > duration'),
      media: doc.querySelector('clipitem > file > pathurl').textContent,
    };
  }, xml);
}

test('verified output inventory updates before the write-free file action', async ({ page }, info) => {
  const root = makeTempDir('workbench-inventory');
  let server;
  try {
    const { path, media } = makeTestSource(root, '25');
    server = await startServer(path, media, await findFreePort(), { readinessTimeoutMs: 60_000 });
    const dialog = await workspace(page, server);
    const inventory = dialog.locator('.export-workbench-inventory');
    const timeline = dialog.locator('select[name=export-timeline]');
    const preflight = dialog.getByRole('button', { name: '预检', exact: true });
    const view = dialog.getByRole('button', { name: '查看 3 个待导出文件' });
    await expect(inventory).toBeHidden();
    await dialog.locator('input[name=fpsConfirm]').check();
    await dialog.locator('input[name=secondary]').check();
    await preflight.click();
    await expect(inventory).toContainText('原片时间轴 · 25 fps · 3 个文件');
    await expect(inventory.locator('li')).toHaveCount(3);
    await expect(inventory.locator('li').nth(0)).toContainText('剪辑时间线');
    await expect(inventory.locator('li').nth(1)).toContainText('主字幕');
    await expect(inventory.locator('li').nth(2)).toContainText('副字幕');
    await expect(inventory).not.toContainText('_export-plan.json');
    await expect(inventory).toBeInViewport();
    expect(await dialog.evaluate(el => el.querySelector('.export-workbench-inventory').compareDocumentPosition(
      el.querySelector('.actions')) & Node.DOCUMENT_POSITION_FOLLOWING)).toBeTruthy();
    await info.attach('source-timeline', { body: await dialog.screenshot({ path: info.outputPath('inventory-source.png') }), contentType: 'image/png' });
    await view.click();
    await expect(dialog.getByRole('heading', { name: '输出文件' })).toBeFocused();
    await expect(dialog.locator('[data-output=timeline]')).toBeInViewport({ ratio: 1 });
    await expect(dialog.locator('[data-output=extension]')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.workbenchSaves.length)).toBe(0);

    await timeline.selectOption('gap_removed');
    await expect(inventory).toBeHidden();
    await expect(view).toBeHidden();
    await expect(dialog.locator('[data-output]')).toHaveCount(0);
    const endpoint = '**/api/exports/workbench-source';
    let finishProbe;
    const gate = new Promise(resolve => { finishProbe = resolve; });
    let probe;
    const probed = new Promise(resolve => { probe = resolve; });
    await page.route(endpoint, async route => { probe(); await gate; await route.continue(); }, { times: 1 });
    try {
      await preflight.click();
      await probed;
      await expect(dialog.getByRole('status')).toContainText('正在生成本次输出计划');
      await expect(inventory).toBeHidden();
    } finally { finishProbe(); }
    await expect(inventory).toContainText('去空隙时间轴 · 25 fps · 3 个文件');
    await expect(inventory).toContainText('_gap-removed');
    await expect(dialog.locator('.export-workbench-notes')).toContainText('目标端未实机验证');
    await dialog.screenshot({ path: info.outputPath('inventory-compacted.png') });
    const inventoryFilenames = await inventory.locator('li span:last-child').allTextContents();
    const parsed = JSON.parse(await save(page, dialog, 'manifest', 'json'));
    expect(inventoryFilenames).toEqual(parsed.outputs.map(output => output.filename));

    await dialog.locator('input[name=secondary]').uncheck();
    await preflight.click();
    await expect(inventory).toContainText('去空隙时间轴 · 25 fps · 2 个文件');
    await expect(inventory).not.toContainText('副字幕');
    await dialog.locator('select[name=export-fps]').selectOption('30');
    await preflight.click();
    await expect(dialog.getByRole('status')).toContainText('XML 帧率与原片不一致');
    await expect(inventory).toBeHidden();
    await expect(dialog.locator('[data-output]')).toHaveCount(0);

    await dialog.getByRole('radio', { name: /出成片/ }).check();
    await preflight.click();
    await expect(inventory).toContainText('去空隙时间轴 · 1 个文件');
    await expect(inventory).toContainText('带字幕视频');
    await expect(inventory).not.toContainText('fps');
    await dialog.getByRole('button', { name: '查看视频导出选项' }).click();
    await expect(dialog.getByRole('heading', { name: '输出文件' })).toBeFocused();
    await expect(dialog.locator('[data-output=video]')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => window.workbenchSaves.length)).toBe(1);

    // An editor update while a save picker is still open clears the plan, but
    // must not permit another preflight to race the old write's completion.
    await dialog.getByRole('radio', { name: /通用字幕/ }).check();
    await preflight.click();
    await expect(inventory).toContainText('去空隙时间轴 · 1 个文件');
    await page.evaluate(() => {
      const originalPicker = window.showSaveFilePicker;
      window.showSaveFilePicker = async options => {
        await new Promise(resolve => { window.releaseInventoryPicker = resolve; });
        return originalPicker(options);
      };
    });
    await dialog.locator('[data-output=main]').click();
    await page.waitForFunction(() => Boolean(window.releaseInventoryPicker));
    await page.evaluate(() => MaweState.markProjectDirty());
    await expect(inventory).toBeHidden();
    await expect(preflight).toBeDisabled();
    await page.evaluate(() => window.releaseInventoryPicker());
    await expect(preflight).toBeEnabled();
    await expect(dialog.getByRole('status')).toContainText('工程或媒体状态已变更');
    expect(await page.evaluate(() => window.workbenchSaves.length)).toBe(1);
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

for (const rate of ['25', '30000/1001']) {
  test('Resolve preflight, source and compacted XML/SRT at ' + rate, async ({ page }, info) => {
    test.setTimeout(165_000);
    const root = makeTempDir('workbench-resolve');
    let server;
    try {
      const { path, media } = makeTestSource(root, rate);
      // A stale project metadata ratio must not overrule the bound source.
      const original = readFileSync(path, 'utf8');
      server = await startServer(path, media, await findFreePort(), { readinessTimeoutMs: 60_000 });
      const dialog = await workspace(page, server);
      const timeline = dialog.locator('select[name=export-timeline]');
      const fps = dialog.locator('select[name=export-fps]');
      await expect(fps).toHaveValue(rate === '25' ? '25' : '30');
      await expect(timeline).toHaveValue('source');
      await expect(dialog.locator('input[name=fpsConfirm]')).not.toBeChecked();
      await expect(dialog.locator('[data-output]')).toHaveCount(0);
      if (rate === '25') {
        const denied = await page.evaluate(async () => {
          const config = MaweBoot.SERVER_CONFIG;
          const body = { requestToken: config.requestToken, sourceMediaId: config.sourceMediaId,
            bindingGeneration: config.bindingGeneration };
          const responseCode = async overrides => (await fetch('/api/exports/workbench-source', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, ...overrides }),
          })).status;
          return Promise.all([responseCode({ requestToken: 'wrong' }),
            responseCode({ bindingGeneration: config.bindingGeneration + 1 }),
            responseCode({ path: 'other.mp4' })]);
        });
        expect(denied).toEqual([403, 409, 400]);
      }
      await fps.selectOption(rate === '25' ? '30000/1001' : '25');
      await dialog.getByRole('button', { name: '预检', exact: true }).click();
      await expect(dialog.getByRole('status')).toContainText('XML 帧率与原片不一致', { timeout: 18_000 });
      await expect(dialog.getByRole('status')).toContainText(rate + ' fps');
      expect(await page.evaluate(() => window.workbenchSaves.length)).toBe(0);
      await fps.selectOption(rate);
      await dialog.getByRole('button', { name: '预检', exact: true }).click();
      await expect(dialog.getByRole('status')).toContainText('请确认原片是固定帧率', { timeout: 18_000 });
      await dialog.locator('input[name=fpsConfirm]').check();
      await dialog.locator('input[name=secondary]').check();
      for (const mode of ['source', 'gap_removed']) {
        await timeline.selectOption(mode);
        await dialog.getByRole('button', { name: '预检', exact: true }).click();
        const rendered = dialog.locator('.export-workbench-result');
        await expect(rendered).toBeVisible({ timeout: 18_000 });
        await expect(rendered).toContainText('目标端未实机验证');
        await expect(rendered).toContainText('原片音轨数：2');
        const gap = mode === 'gap_removed';
        if (gap && rate === '25') {
          const spacing = await dialog.evaluate(el => {
            const rect = s => el.querySelector(s).getBoundingClientRect();
            return [rect('.export-workbench-controls').top - rect('.export-workbench-intents').bottom,
              rect('.export-workbench-result').top - rect('.export-workbench-controls').bottom];
          });
          expect(Math.min(...spacing)).toBeGreaterThanOrEqual(8);
          await page.setViewportSize({ width: 1200, height: 970 });
          await dialog.screenshot({ path: info.outputPath('resolve-preflight.png') });
        }

        const manifest = JSON.parse(await save(page, dialog, 'manifest', 'json'));
        expect(manifest.schema).toBe('moy.asr.export_workbench.v1');
        expect(manifest.state).toBe('planned');
        expect(manifest.timeline.mode).toBe(mode);
        expect(manifest.timeline.frameRate).toEqual({
          numerator: rate === '25' ? 25 : 30000, denominator: rate === '25' ? 1 : 1001,
          dropFrame: false, sourceConfirmedByUser: true, sourceCadence: 'not-verified',
        });
        expect(manifest.audio).toEqual({ mode: 'xml-source-first', knownSourceTracks: 2, sourceTrack: 1,
          declaredChannels: 1, declaredSampleRate: 44100 });
        expect(manifest.timeline.outputDurationMs).toBe(manifest.timeline.sourceDurationMs - (gap ? 600 : 0));
        expect(manifest.timeline.intervals).toHaveLength(gap ? 2 : 1);
        expect(manifest.outputs[2].tracks).toEqual([{ id: 'en-export', role: 'secondary', name: 'English' }]);
        expect(JSON.stringify(manifest)).not.toContain('测试 dual track.mp4');

        const xml = await save(page, dialog, 'timeline', 'xml');
        const parsed = await inspectXml(page, xml);
        const actualRate = rate === '25' ? 25 : 30000 / 1001;
        expect(parsed).toMatchObject({ bad: false, nativeText: 0, ntsc: rate === '25' ? 'FALSE' : 'TRUE',
          rate: rate === '25' ? 25 : 30, audio: gap ? [1, 1] : [1], sampleRate: 44100, channels: 1,
          duration: Math.ceil(manifest.timeline.outputDurationMs * actualRate / 1000) });
        const cutFrame = Math.floor(actualRate);
        expect(parsed.video).toEqual(gap ? [
          [0, cutFrame, 0, cutFrame],
          [cutFrame, parsed.duration, Math.floor(1.6 * actualRate), Math.floor(1.6 * actualRate) + parsed.duration - cutFrame],
        ] : [[0, parsed.duration, 0, parsed.duration]]);
        expect(decodeURIComponent(parsed.media)).toContain('测试 dual track.mp4');
        const main = await save(page, dialog, 'main', 'srt');
        expect(main).toContain(beforeGap);
        expect(main).toContain(gap ? '00:00:01,400 --> 00:00:02,600' : '00:00:02,000 --> 00:00:03,200');
        expect(main.includes(insideGap)).toBe(!gap);
        const extension = await save(page, dialog, 'extension', 'srt');
        expect(extension).toContain(secondaryText);
        expect(extension).not.toContain(noExport);
        expect(extension).toContain(gap ? '00:00:01,500 --> 00:00:02,300' : '00:00:02,100 --> 00:00:02,900');
      }
      expect(readFileSync(path, 'utf8')).toBe(original);
      // Evidence must belong to the same file after the save picker.
      const originalTimes = statSync(media);
      const count = await page.evaluate(() => window.workbenchSaves.length);
      utimesSync(media, originalTimes.atime, new Date(originalTimes.mtimeMs + 2600));
      await dialog.locator('[data-output=timeline]').click();
      await expect(dialog.getByRole('status')).toContainText('工程或媒体状态已变更');
      expect(await page.evaluate(() => window.workbenchSaves.length)).toBe(count);
      // This is independent of the timeline rate. Test the actual expert
      // handoff once, in the fractional-rate fixture.
      if (rate === '30000/1001') {
        await dialog.getByRole('button', { name: '专家格式…' }).click();
        await expect(page.locator('#extra-export-btn')).toHaveAttribute('aria-expanded', 'true');
        await page.locator('#download-fcp7-export').click();
        await expect(page.locator('#fcp7-export-format')).toHaveValue('native');
      }
    } finally {
      await server?.stop();
      cleanupTempDir(root);
    }
  });
}

test('the same SRT and ASS payloads behind preflight are saved, with missing font and stale plan handling', async ({ page }, info) => {
  const root = makeTempDir('workbench-styles');
  let server;
  try {
    const { path, media } = makeTestSource(root, '25');
    server = await startServer(path, media, await findFreePort());
    const dialog = await workspace(page, server);
    await dialog.locator('input[value=subtitles]').check();
    await dialog.locator('input[name=secondary]').check();
    await dialog.getByRole('button', { name: '预检', exact: true }).click();
    const srt = await save(page, dialog, 'main', 'srt');
    expect(srt).toContain(beforeGap);
    expect(await save(page, dialog, 'extension', 'srt')).toContain(secondaryText);
    await dialog.locator('input[value=styled]').check();
    await expect(dialog.locator('input[name=secondary]')).toBeHidden();
    await expect(dialog.locator('input[name=fpsConfirm]')).toBeHidden();
    await page.evaluate(missingFont => {
      // Configure an explicitly missing font on the active main track. Keep
      // the test's font inventory deterministic without installing a font.
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      const style = AsrEditorUtils.normalizeAssStyle({ id: 'workbench-font', fontName: missingFont }, {});
      MaweBoot.DATA.styles = [...(MaweBoot.DATA.styles || []), style];
      main.style = { style_id: style.id, forked: true };
    }, missingFont);
    await dialog.getByRole('button', { name: '预检', exact: true }).click();
    await expect(dialog.locator('.export-workbench-result')).toContainText('本机未匹配：');
    await expect(dialog.locator('.export-workbench-result')).toContainText(missingFont);
    await dialog.screenshot({ path: info.outputPath('missing-font-preflight.png') });
    const count = await page.evaluate(() => window.workbenchSaves.length);
    await page.evaluate(() => MaweState.markProjectDirty());
    await dialog.locator('[data-output=styled]').click();
    await expect(dialog.getByRole('status')).toContainText('工程或媒体状态已变更');
    expect(await page.evaluate(() => window.workbenchSaves.length)).toBe(count);
    await dialog.getByRole('button', { name: '预检', exact: true }).click();
    const manifest = JSON.parse(await save(page, dialog, 'manifest', 'json'));
    expect(manifest.fonts.unmatchedFamilies).toContain(missingFont);
    expect(manifest.fonts.consumerRendering).toBe('unverified');
    const file = await save(page, dialog, 'styled', 'ass');
    expect(file).toContain(missingFont);
    expect(file).toContain(beforeGap);
    expect(file).toContain(secondaryText);
    expect(file).not.toContain(noExport);
    await page.setViewportSize({ width: 420, height: 720 });
    const fits = await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    expect(fits).toBe(true);
    await dialog.screenshot({ path: info.outputPath('workbench-420.png') });
  } finally { await server?.stop(); cleanupTempDir(root); }
});

for (const [rate, mode] of [['25', 'gap_removed'], ['30000/1001', 'source']]) {
test('MP4 uses the checked ' + mode + ' timeline and preserves audio at ' + rate, async ({ page }) => {
  test.setTimeout(120_000);
  const root = makeTempDir('workbench-video');
  let server;
  try {
    const { path, media } = makeTestSource(root, rate);
    server = await startServer(path, media, await findFreePort());
    const dialog = await workspace(page, server);
    await page.evaluate(() => { MaweSettings.EDITOR_SETTINGS.assMode = false; });
    await dialog.locator('input[value=video]').check();
    await dialog.locator('select[name=export-timeline]').selectOption(mode);
    await dialog.getByRole('button', { name: '预检', exact: true }).click();
    await expect(dialog.locator('.export-workbench-result')).toContainText('保留源媒体中的全部音轨');
    const manifest = JSON.parse(await save(page, dialog, 'manifest', 'json'));
    expect(manifest.audio.knownSourceTracks).toBe(2);
    expect(manifest.audio.gainDb).toBe(0);
    expect(manifest.timeline.mode).toBe(mode);
    expect(manifest.fonts.mode).toBe('server-burn-style');
    const admission = page.waitForRequest(req => req.method() === 'POST'
      && new URL(req.url()).pathname === '/api/exports/burned-video/jobs', { timeout: 30_000 });
    await dialog.locator('[data-output=video]').click();
    const encoding = page.locator('#burn-video-encoding');
    await expect(encoding).toBeVisible();
    await encoding.locator('[type=submit]').click();
    const sent = (await admission).postDataJSON();
    expect(sent.workbenchSourceRevision).toMatch(/^[0-9a-f]{64}$/);
    if (mode === 'gap_removed') expect(sent.intervals).toEqual(manifest.timeline.intervals.map(({ sourceStartMs, sourceEndMs }) =>
      ({ startMs: sourceStartMs, endMs: sourceEndMs })));
    else expect(sent.intervals).toBeUndefined();
    expect(sent.srt).toContain(mode === 'gap_removed' ? '00:00:01,400 --> 00:00:02,600' : '00:00:02,000 --> 00:00:03,200');
    expect(sent.srt.includes(insideGap)).toBe(mode === 'source');
    await expect.poll(() => page.evaluate(() => window.workbenchSaves.some(item => item.name.endsWith('.mp4'))),
      { timeout: 55_000 }).toBe(true);
    const bytes = await page.evaluate(() => window.workbenchSaves.find(item => item.name.endsWith('.mp4')).bytes);
    const output = join(root, 'burned.mp4');
    writeFileSync(output, Buffer.from(bytes));
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', output],
      { encoding: 'utf8', timeout: 10_000, windowsHide: true }));
    expect(probe.streams.map(stream => stream.codec_type)).toEqual(['video', 'audio', 'audio']);
    expect(Math.abs(Number(probe.format.duration) * 1000 - manifest.timeline.outputDurationMs)).toBeLessThan(85);
    // Two frequencies prove the encoder did not duplicate the preview track.
    function amplitude(track, hz) {
      const pcm = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', output, '-map', '0:a:' + track,
        '-t', '0.5', '-ac', '1', '-ar', '8000', '-f', 'f32le', 'pipe:1'],
      { timeout: 10_000, windowsHide: true });
      let r = 0, i = 0;
      for (let n = 0; n < pcm.length / 4; n++) {
        const value = pcm.readFloatLE(n * 4), phase = 2 * Math.PI * n * hz / 8000;
        r += value * Math.cos(phase); i += value * Math.sin(phase);
      }
      return Math.hypot(r, i);
    }
    expect(amplitude(0, 440)).toBeGreaterThan(amplitude(0, 880) * 5);
    expect(amplitude(1, 880)).toBeGreaterThan(amplitude(1, 440) * 5);
  } finally { await server?.stop(); cleanupTempDir(root); }
});
}

test('English subtitle-only projects can preflight and download without FFprobe or media', async ({ page }) => {
  const root = makeTempDir('workbench-text-only');
  let server;
  try {
    const path = join(root, 'text-only.mosp');
    writeFileSync(path, JSON.stringify(importProject({
      media: '', segments: [{ start: 200, end: 800, text: 'Subtitle only' }],
    }).project), 'utf8');
    await disableOnboarding(page, { skipNewFeatures: true });
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    server = await startServer(path, null, await findFreePort());
    await page.goto(server.url + '?lang=en');
    await page.locator('#export-workbench-btn').click();
    const dialog = page.locator('#export-workbench');
    await expect(dialog.getByRole('heading')).toHaveText('Export workbench');
    const preflight = dialog.getByRole('button', { name: 'Preflight', exact: true });
    await preflight.click();
    await expect(dialog.getByRole('status')).toContainText('needs a source video');
    await dialog.locator('input[value=subtitles]').check();
    await expect(dialog.locator('option[value=gap_removed]')).toHaveJSProperty('disabled', true);
    await preflight.click();
    const downloaded = page.waitForEvent('download');
    await dialog.locator('[data-output=main]').click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe('text-only.srt');
    const content = readFileSync(await download.path());
    expect(content.subarray(0, 3).toString('hex')).toBe('efbbbf');
    expect(content.toString('utf8')).toContain('Subtitle only');
    await expect(dialog.getByRole('status')).toContainText('Download started');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  } finally { await server?.stop(); cleanupTempDir(root); }
});

for (const [variant, expected] of [
  ['vfr', '平均帧率与标称帧率不同'],
  ['audio-only', '没有可确认的单一视频轨'],
  ['nonzero-timecode', '检测到原片有非零起始时间码'],
]) {
  test('Resolve preflight refuses a source that needs a different handoff: ' + variant, async ({ page }) => {
    test.setTimeout(100_000);
    const root = makeTempDir('workbench-unsafe-source');
    let server;
    try {
      const { path, media } = makeTestSource(root, '30000/1001');
      const output = join(root, variant + '.mp4');
      const outputOptions = variant === 'audio-only' ? ['-map', '0:a:0', '-c:a', 'copy']
        : variant === 'nonzero-timecode' ? ['-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-timecode', '01:00:00:00']
          : ['-map', '0:v:0', '-map', '0:a:0', '-vf', "select='lt(t,1)+not(mod(n,3))'",
            '-fps_mode', 'vfr', '-c:v', 'libx264', '-threads', '1', '-c:a', 'copy'];
      execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', media, ...outputOptions, output],
        { timeout: 20_000, windowsHide: true, stdio: 'pipe' });
      server = await startServer(path, output, await findFreePort(), { readinessTimeoutMs: 60_000 });
      const dialog = await workspace(page, server);
      await dialog.getByRole('button', { name: '预检', exact: true }).click();
      await expect(dialog.getByRole('status')).toContainText(expected, { timeout: 18_000 });
      await expect(dialog.locator('[data-output]')).toHaveCount(0);
      expect(await page.evaluate(() => window.workbenchSaves.length)).toBe(0);
      // The regular text route remains available even when the XML preset
      // is unsuitable for this media.
      await dialog.locator('input[value=subtitles]').check();
      await dialog.getByRole('button', { name: '预检', exact: true }).click();
      expect(await save(page, dialog, 'main', 'srt')).toContain(beforeGap);
    } finally { await server?.stop(); cleanupTempDir(root); }
  });
}
