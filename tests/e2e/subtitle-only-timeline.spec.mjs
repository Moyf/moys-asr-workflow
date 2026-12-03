import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir, disableOnboarding, findFreePort, generateWav, makeTempDir,
  openSettingsPage, startBlankServer, startServer,
} from './helpers.mjs';

test.beforeEach(async ({ page }) => {
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } })
    : route.continue());
  await page.addInitScript(() => {
    // Exercise the download fallback instead of opening native OS dialogs.
    window.showSaveFilePicker = undefined;
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
      autoSaveProject: false, clickTarget: 'cue-start', cueEditorShowTimeActions: true,
    }));
    localStorage.setItem('moy.asr.waveform.settings.v1', JSON.stringify({
      mode: 'basic', visibleSeconds: 20, rowHeight: 168,
    }));
  });
});

const cueBlock = (page, track, index = 0) => page.locator(
  `.waveform-cue-block[data-track="${track}"][data-${{ main: 'idx', extension: 'ext-idx', overlay: 'overlay-idx' }[track]}="${index}"]`,
);
const row = page => page.locator('.waveform-row').first();
const undo = page => page.locator('#undo-btn').click();
const redo = page => page.locator('#redo-btn').click();

function trackCues(page, track = 'main') {
  return page.evaluate(trackName => {
    const project = MaweBoot.DATA;
    const segments = trackName === 'main' ? project.segments
      : trackName === 'overlay' ? project.overlay_track.segments
        : project.multi_subtitle.tracks[0].segments;
    return segments.map(({ start, end, text }) => ({ start, end, text }));
  }, track);
}

async function dragCue(page, handle, deltaMs) {
  await expect(handle).toBeVisible();
  const box = await handle.boundingBox();
  const pixelsPerMs = await row(page).evaluate(element => element.clientWidth
    / (Number(element.dataset.endMs) - Number(element.dataset.startMs)));
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaMs * pixelsPerMs, y, { steps: 5 });
  await page.mouse.up();
}

async function saveProject(page) {
  const saved = page.waitForResponse(response => response.url().endsWith('/api/project')
    && response.request().method() === 'POST');
  await page.locator('#save-project').click();
  expect((await saved).ok()).toBe(true);
}

async function addMarkerAtPlayhead(page) {
  const toggle = page.locator('#markers-quick-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await page.locator('#markers-manage').click();
  await page.locator('#markers-add-current').click();
  await page.locator('#markers-close').click();
}

test('SRT import exposes the main and overlay tracks for editing and exporting without media', async ({ page }, testInfo) => {
  const folder = makeTempDir('subtitle-only-srt');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), folder);
    await page.goto(server.url);
    await expect(page.locator('.waveform-row')).toHaveCount(0);
    await expect(page.locator('#waveform-empty')).toBeVisible();
    await expect(page.locator('#player-empty')).toBeVisible();
    await expect(page.locator('#media-play-toggle')).toBeDisabled();
    await page.locator('#load-srt-file').setInputFiles({
      name: 'captions.srt',
      mimeType: 'text/plain',
      buffer: Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nFirst line\n\n'
        + '2\n00:00:02,000 --> 00:00:04,000\nOverlay line\n\n'
        + '3\n00:00:05,500 --> 00:00:06,500\nLast line\n'),
    });
    await expect(cueBlock(page, 'main')).toHaveText('First line');
    await expect(cueBlock(page, 'overlay')).toHaveText('Overlay line');
    await expect(page.locator('#waveform-status')).toHaveText('仅字幕时间轴');
    await expect(page.locator('#waveform-empty')).toBeHidden();
    await expect(page.locator('#player-empty')).toBeHidden();
    await expect(page.locator('#media-play-toggle')).toBeEnabled();
    await expect(page.locator('#burn-video-export-btn')).toBeHidden();
    await page.locator('#gap-remove-manage').click();
    await expect(page.locator('#gap-remove-scan')).toBeDisabled();
    await page.locator('#gap-remove-close').click();

    await cueBlock(page, 'main').click();
    await expect(page.locator('#now')).toHaveText('00:01.000');
    await expect(page.locator('#overlay-main-text')).toHaveText('First line');
    await expect(page.locator('#media-seek')).toHaveValue('1');
    await expect(row(page).locator('.waveform-playhead')).toBeVisible();
    expect(await page.locator('#player').evaluate(player => [player.currentSrc, player.currentTime])).toEqual(['', 0]);
    const layout = await row(page).evaluate(element => {
      const rowBox = element.getBoundingClientRect();
      const canvasBox = element.querySelector('canvas.waveform-canvas').getBoundingClientRect();
      const overlayBox = element.querySelector('.waveform-cue-block[data-track="overlay"]').getBoundingClientRect();
      const mainBox = element.querySelector('.waveform-cue-block[data-track="main"]').getBoundingClientRect();
      return { canvasWidth: canvasBox.width, rowWidth: rowBox.width, laneGap: mainBox.top - overlayBox.bottom };
    });
    expect(Math.abs(layout.canvasWidth - layout.rowWidth)).toBeLessThan(1);
    expect(layout.laneGap).toBeGreaterThanOrEqual(8);
    await testInfo.attach('subtitle-only-layout', { body: JSON.stringify(layout), contentType: 'application/json' });
    await page.locator('#waveform-pane').screenshot({ path: testInfo.outputPath('subtitle-only-timeline.png') });

    await cueBlock(page, 'main').dblclick();
    const quickEdit = page.locator('.waveform-cue-quick-edit textarea');
    await quickEdit.fill('First edited line');
    await quickEdit.press('ControlOrMeta+Enter');
    await expect(cueBlock(page, 'main')).toHaveText('First edited line');
    const last = cueBlock(page, 'main', 1);
    const initialEnd = Number(await row(page).getAttribute('data-end-ms'));
    await dragCue(page, last, 700);
    const moved = (await trackCues(page))[1];
    expect(moved.start).toBeGreaterThan(5500);
    expect(moved.end - moved.start).toBe(1000);
    await expect(row(page)).toHaveAttribute('data-end-ms', String(initialEnd + 1000));
    await dragCue(page, last.locator('.waveform-cue-handle.right'), 450);
    expect((await trackCues(page))[1].end).toBeGreaterThan(moved.end);
    await undo(page);
    expect((await trackCues(page))[1]).toEqual(moved);

    await page.locator('[data-waveform-tool="razor"]').click();
    await cueBlock(page, 'main').click();
    await page.locator('#multi-subtitle-split-confirm').click();
    await expect.poll(async () => (await trackCues(page)).length).toBe(3);
    await page.locator('[data-waveform-tool="select"]').click();
    await cueBlock(page, 'main').click();
    await page.keyboard.press('ControlOrMeta+Shift+d');
    await expect.poll(async () => (await trackCues(page)).length).toBe(2);

    await cueBlock(page, 'overlay').click();
    await page.locator('#cue-panel-duration').fill('11');
    await page.locator('#cue-panel-duration').press('Tab');
    await expect(row(page)).toHaveAttribute('data-end-ms', '14000');
    expect((await trackCues(page, 'overlay'))[0]).toEqual({ start: 2000, end: 13000, text: 'Overlay line' });
    await page.locator('#load-srt-file').setInputFiles({
      name: 'invalid.srt', mimeType: 'text/plain', buffer: Buffer.from('invalid SRT'),
    });
    await expect(page.getByText(/导入字幕失败/)).toBeVisible();
    await expect(row(page)).toHaveAttribute('data-end-ms', '14000');
    await expect(page.locator('#now')).toHaveText('00:02.000');

    const download = page.waitForEvent('download');
    await page.locator('#subtitle-export-btn').click();
    await page.locator('#download-full-srt').click();
    const srt = readFileSync(await (await download).path(), 'utf8');
    expect(srt).toContain('First edited line');
    expect(srt).toContain('00:00:02,000 --> 00:00:13,000\nOverlay line');

    await openSettingsPage(page, 'multi-subtitle');
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#multi-subtitle-import').click();
    await (await chooser).setFiles({
      name: 'extension.srt', mimeType: 'text/plain',
      buffer: Buffer.from('1\n00:00:17,000 --> 00:00:18,000\nImported extension\n'),
    });
    await page.locator('#multi-subtitle-import-result-confirm').click();
    await expect(cueBlock(page, 'extension')).toHaveText('Imported extension');
    await expect(row(page)).toHaveAttribute('data-end-ms', '19000');
    await page.locator('#project-settings-close').click();
    await undo(page);
    await expect(cueBlock(page, 'extension')).toHaveCount(0);
    await expect(row(page)).toHaveAttribute('data-end-ms', '14000');
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('a MOSP saves playhead markers with no media, past the media end, and within media', async ({ page, context }) => {
  const folder = makeTempDir('subtitle-only-mosp');
  let server;
  try {
    const project = join(folder, 'captions.mosp');
    const media = generateWav(join(folder, 'short.wav'), 3);
    const extension = { start: 5000, end: 6500, text: 'Extension tail' };
    writeFileSync(project, JSON.stringify({
      schema: 'moy.asr.project.v1', media: '',
      segments: [{ start: 1000, end: 2600, text: 'Main cue' }],
      multi_subtitle: {
        schema: 'moy.asr.multi_subtitle.v1', enabled: true,
        tracks: [{ id: 'extension-1', segments: [extension] }],
      },
    }));
    server = await startServer(project, null, await findFreePort());
    await page.goto(server.url);
    await expect(cueBlock(page, 'extension')).toHaveText(extension.text);
    await expect(page.locator('#player-empty')).toBeHidden();
    await expect(row(page)).toHaveAttribute('data-end-ms', '8000');
    await cueBlock(page, 'extension').click();
    await expect(page.locator('#now')).toHaveText('00:05.000');
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentTime)).toBe(0);
    await addMarkerAtPlayhead(page);
    await dragCue(page, cueBlock(page, 'extension'), 600);
    const edited = (await trackCues(page, 'extension'))[0];
    expect(edited.start).toBeGreaterThan(extension.start);
    expect(edited.end - edited.start).toBe(extension.end - extension.start);
    await saveProject(page);
    const withoutMedia = JSON.parse(readFileSync(project, 'utf8'));
    expect(withoutMedia.media).toBe('');
    expect(withoutMedia.markers.items.map(marker => marker.start)).toEqual([5000]);
    expect(withoutMedia.multi_subtitle.tracks[0].segments[0]).toMatchObject(edited);
    expect(withoutMedia.waveform).toBeUndefined();
    expect(withoutMedia.waveform_reapeaks).toBeUndefined();
    const reopened = await context.newPage();
    await disableOnboarding(reopened);
    await reopened.goto(server.url);
    await expect(cueBlock(reopened, 'extension').first()).toHaveText(extension.text);
    expect(await trackCues(reopened, 'extension')).toEqual([edited]);
    await cueBlock(reopened, 'main').click();
    await expect(reopened.locator('#now')).toHaveText('00:01.000');
    await reopened.locator('#markers-manage').click();
    await reopened.locator('.markers-item-main').click();
    await expect(reopened.locator('#now')).toHaveText('00:05.000');
    await reopened.close();

    await page.locator('#load-media-file').setInputFiles({
      name: 'invalid.wav', mimeType: 'audio/wav', buffer: Buffer.from('invalid WAV'),
    });
    await expect(page.getByText(/无法播放 invalid\.wav/)).toBeVisible({ timeout: 11_000 });
    await expect(page.locator('#player-empty')).toBeHidden();
    await expect(page.locator('#now')).toHaveText('00:05.000');
    await expect(cueBlock(page, 'extension')).toHaveClass(/\bselected\b/);
    const mountSaved = page.waitForResponse(response => response.url().endsWith('/api/project')
      && response.request().method() === 'POST');
    await page.locator('#load-media-file').setInputFiles(media);
    expect((await mountSaved).ok()).toBe(true);
    await expect(page.locator('#media-play-toggle')).toBeEnabled();
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentTime)).toBe(3);
    await expect(page.locator('#now')).toHaveText('00:05.000');
    await expect(cueBlock(page, 'extension')).toHaveClass(/\bselected\b/);
    expect(await trackCues(page, 'extension')).toEqual([edited]);
    await page.locator('#gap-remove-manage').click();
    await expect(page.locator('#gap-remove-scan')).toBeEnabled();
    await page.locator('#gap-remove-close').click();
    await undo(page);
    expect(await trackCues(page, 'extension')).toEqual([extension]);
    expect(await page.locator('#player').evaluate(player => player.currentSrc)).toMatch(/^blob:/);
    await redo(page);
    expect(await trackCues(page, 'extension')).toEqual([edited]);
    await saveProject(page);
    const withMedia = JSON.parse(readFileSync(project, 'utf8'));
    expect(withMedia.media).toBe('short.wav');
    expect(withMedia.multi_subtitle.tracks[0].segments[0]).toMatchObject(edited);
    await server.stop();
    server = await startServer(project, null, await findFreePort());
    await page.goto(server.url);
    await expect.poll(() => page.locator('#player').evaluate(player => player.duration)).toBe(3);
    await expect(cueBlock(page, 'extension')).toHaveText(extension.text);
    expect(await trackCues(page, 'extension')).toEqual([edited]);
    await cueBlock(page, 'extension').click();
    const editedTimecode = await page.evaluate(start => MaweCueElements.fmtShort(start), edited.start);
    await expect(page.locator('#now')).toHaveText(editedTimecode);
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentTime)).toBe(3);
    await addMarkerAtPlayhead(page);
    await page.locator('#media-seek').press('Home');
    await expect(page.locator('#now')).toHaveText('00:00.000');
    await cueBlock(page, 'main').click();
    await expect(page.locator('#now')).toHaveText('00:01.000');
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentTime)).toBe(1);
    await addMarkerAtPlayhead(page);
    await saveProject(page);
    const withMarkers = JSON.parse(readFileSync(project, 'utf8'));
    expect(withMarkers.markers.items.map(marker => marker.start)).toEqual([1000, 5000, edited.start]);
    const [mediaMarker, , tailMarker] = withMarkers.markers.items;
    await page.locator('#markers-manage').click();
    await page.locator(`[data-marker-id="${tailMarker.id}"] .markers-item-main`).click();
    await expect(page.locator('#now')).toHaveText(editedTimecode);
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentTime)).toBe(3);
    await page.locator(`[data-marker-id="${mediaMarker.id}"] .markers-item-main`).click();
    await expect(page.locator('#now')).toHaveText('00:01.000');
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentTime)).toBe(1);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('a pending media import cannot change a replacement subtitle project or its playhead', async ({ page }) => {
  const folder = makeTempDir('subtitle-only-switch');
  let server;
  try {
    const staleMedia = generateWav(join(folder, 'stale.wav'), 9);
    const currentMedia = generateWav(join(folder, 'current.wav'), 10);
    server = await startBlankServer(await findFreePort(), folder);
    await page.goto(server.url);
    await page.locator('#load-lrc-file').setInputFiles({
      name: 'lyrics.lrc', mimeType: 'text/plain', buffer: Buffer.from('[00:07.00]Late lyric\n[00:08.00]\n'),
    });
    await expect(cueBlock(page, 'main')).toHaveText('Late lyric');
    await expect(page.locator('#player-empty')).toBeHidden();
    await cueBlock(page, 'main').click();
    await expect(page.locator('#now')).toHaveText('00:07.000');
    await undo(page);
    await expect(row(page)).toHaveCount(0);
    await expect(page.locator('#now')).toHaveText('00:00.000');
    await expect(page.locator('#player-empty')).toBeVisible();
    await expect(page.locator('#media-play-toggle')).toBeDisabled();
    await redo(page);
    await expect(cueBlock(page, 'main')).toHaveText('Late lyric');
    await cueBlock(page, 'main').click();
    await page.evaluate(() => {
      const read = AsrEditorUtils.readBwfTimeReferenceFromFile;
      AsrEditorUtils.readBwfTimeReferenceFromFile = file => file.name === 'stale.wav'
        ? new Promise(resolve => { window.releaseStaleMedia = resolve; })
        : read(file);
    });
    const play = page.locator('#media-play-toggle');
    await play.click();
    await expect(play).toHaveAttribute('aria-label', '暂停');
    await page.locator('#load-media-file').setInputFiles(staleMedia);
    await page.waitForFunction(() => Boolean(window.releaseStaleMedia));
    await page.locator('#open-project-file').setInputFiles({
      name: 'replacement.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ media: '', segments: [{ start: 2000, end: 4000, text: 'Replacement' }] })),
    });
    await expect(cueBlock(page, 'main')).toHaveText('Replacement');
    await expect(play).toHaveAttribute('aria-label', '播放');
    await expect(row(page)).toHaveAttribute('data-end-ms', '5000');
    await page.evaluate(() => window.releaseStaleMedia(null));
    await expect(page.locator('#editor-loading')).toBeHidden();
    await expect(page.locator('#now')).toHaveText('00:00.000');
    await expect(row(page).locator('.waveform-playhead')).toHaveCSS('left', '0px');
    await expect(page.locator('#undo-btn')).toBeDisabled();
    expect(await page.locator('#player').evaluate(player => player.currentSrc)).toBe('');

    await cueBlock(page, 'main').click();
    await expect(page.locator('#now')).toHaveText('00:02.000');
    await play.click();
    await expect(play).toHaveAttribute('aria-label', '暂停');
    await page.locator('#load-media-file').setInputFiles(currentMedia);
    await expect(page.locator('#media-name')).toHaveText('current.wav');
    await expect(row(page)).toHaveAttribute('data-end-ms', '10000');
    await expect(cueBlock(page, 'main')).toHaveClass(/\bselected\b/);
    await expect(play).toHaveAttribute('aria-label', '播放');
    expect(await page.locator('#player').evaluate(player => player.currentTime)).toBeGreaterThanOrEqual(2);
    await play.click();
    await expect.poll(() => page.locator('#player').evaluate(player => player.paused)).toBe(false);
    await play.click();
    await expect.poll(() => page.locator('#player').evaluate(player => player.paused)).toBe(true);
    await expect.poll(() => page.evaluate(() => MaweBoot.DATA.waveform?.source?.name)).toBe('current.wav');
    await page.locator('#media-play-toggle').click();
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentTime)).toBeGreaterThan(2);
    await page.locator('#media-play-toggle').click();
    await expect.poll(() => page.locator('#player').evaluate(player => player.paused)).toBe(true);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('subtitle preview plays and seeks without creating a media source', async ({ page }) => {
  const folder = makeTempDir('subtitle-only-preview');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), folder);
    await page.goto(server.url);
    // Use the page-wide file drop (including its independent import prompt).
    const files = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['[00:00.00]First lyric\n[00:01.50]Second lyric\n[00:03.00]\n'],
        'preview.lrc', { type: 'text/plain' }));
      return transfer;
    });
    await page.locator('body').dispatchEvent('dragenter', { dataTransfer: files });
    await expect(page.locator('#drag-overlay')).toHaveClass(/\bshow\b/);
    await page.locator('body').dispatchEvent('drop', { dataTransfer: files });
    const play = page.locator('#media-play-toggle');
    const seek = page.locator('#media-seek');
    const overlay = page.locator('#overlay-main-text');
    await expect(play).toBeEnabled();
    await expect(page.locator('#player-empty')).toBeHidden();
    await expect(overlay).toHaveText('First lyric');
    await expect(seek).toHaveAttribute('max', '4');
    await expect(page.locator('#media-volume')).toBeDisabled();
    await expect(page.locator('#media-playback-rate')).toBeDisabled();
    await page.keyboard.press('Space');
    await expect(play).toHaveAttribute('aria-label', '暂停');
    await expect(overlay).toHaveText('Second lyric');
    await play.click();
    await expect(play).toHaveAttribute('aria-label', '播放');
    const paused = await page.locator('#now').textContent();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('#now')).toHaveText(paused);
    await seek.press('Home');
    await expect(overlay).toHaveText('First lyric');
    await expect(row(page).locator('.waveform-playhead')).toHaveCSS('left', '0px');
    await seek.fill('3.5');
    await expect(page.locator('#now')).toHaveText('00:03.500');
    await play.click();
    await expect(page.locator('#now')).toHaveText('00:04.000');
    await expect(play).toHaveAttribute('aria-label', '播放');
    await expect(seek).toHaveValue('4');
    await play.click();
    await expect(overlay).toHaveText('First lyric');
    expect(await page.locator('#player').evaluate(player => [player.currentSrc, player.currentTime, player.paused]))
      .toEqual(['', 0, true]);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('a project with unavailable referenced media keeps its import affordance', async ({ page }) => {
  const folder = makeTempDir('subtitle-preview-missing-media');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), folder);
    await page.goto(server.url);
    await page.locator('#open-project-file').setInputFiles({
      name: 'missing.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ media: 'missing.wav', segments: [{ start: 0, end: 1000, text: 'Caption' }] })),
    });
    await expect(cueBlock(page, 'main')).toHaveText('Caption');
    await expect(page.locator('#media-name')).toHaveText('未加载：missing.wav');
    await expect(page.locator('#player-empty')).toBeVisible();
    await expect(page.locator('#media-play-toggle')).toBeDisabled();
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('a paused timing edit updates the preview endpoint immediately', async ({ page }) => {
  const folder = makeTempDir('subtitle-preview-edit-end');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), folder);
    await page.goto(server.url);
    await page.locator('#load-srt-file').setInputFiles({
      name: 'last.srt', mimeType: 'text/plain',
      buffer: Buffer.from('1\n00:00:05,000 --> 00:00:10,000\nLast line\n'),
    });
    const seek = page.locator('#media-seek');
    await expect(seek).toHaveAttribute('max', '11');
    await cueBlock(page, 'main').click();
    await page.keyboard.press('ArrowRight');
    await expect(row(page)).toHaveAttribute('data-end-ms', '12000');
    await expect(seek).toHaveAttribute('max', '12');
    await seek.press('End');
    await expect(page.locator('#now')).toHaveText('00:12.000');
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('cue clicks and Jump and Play share subtitle preview playback state', async ({ page }) => {
  const folder = makeTempDir('subtitle-preview-click');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), folder);
    await page.goto(server.url);
    await page.locator('#load-srt-file').setInputFiles({
      name: 'click.srt', mimeType: 'text/plain',
      buffer: Buffer.from('1\n00:00:05,000 --> 00:00:15,000\nFirst line\n\n'
        + '2\n00:00:18,000 --> 00:00:28,000\nSecond line\n'),
    });
    const setClickBehavior = async mode => {
      await openSettingsPage(page, 'general');
      await page.locator('#click-behavior').selectOption(mode);
      await page.locator('#editor-settings-close').click();
    };
    const play = page.locator('#media-play-toggle');
    const overlay = page.locator('#overlay-main-text');
    await setClickBehavior('select-and-play');
    await page.locator('.cue[data-idx="0"]').click();
    await expect(play).toHaveAttribute('aria-label', '暂停');
    await expect(overlay).toHaveText('First line');
    expect(await page.evaluate(() => MaweKeyboardGuards.isPlaybackActive())).toBe(true);
    await play.click();
    await cueBlock(page, 'main').click();
    await expect(play).toHaveAttribute('aria-label', '暂停');
    await setClickBehavior('select-only');
    await page.locator('.cue[data-idx="1"]').click({ button: 'right' });
    await page.getByText('跳转并播放', { exact: true }).click();
    await expect(play).toHaveAttribute('aria-label', '暂停');
    await expect(overlay).toHaveText('Second line');
    expect(await page.locator('#player').evaluate(player => [player.currentSrc, player.paused])).toEqual(['', true]);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('multi-row waveform follows the subtitle preview beyond the viewport', async ({ page }) => {
  const folder = makeTempDir('subtitle-preview-follow');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), folder);
    await page.clock.install();
    await page.goto(server.url);
    await page.locator('#open-project-file').setInputFiles({
      name: 'long.mosp', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ media: '', segments: [{ start: 60000, end: 90000, text: 'Late cue' }] })),
    });
    const play = page.locator('#media-play-toggle');
    await expect(play).toBeEnabled();
    await page.locator('[data-waveform-mode="multi"]').click();
    const scroll = page.locator('#waveform-scroll');
    await expect.poll(() => scroll.evaluate(el => el.scrollTop)).toBe(0);
    await play.click();
    await page.clock.fastForward(62000);
    await expect(page.locator('#overlay-main-text')).toHaveText('Late cue');
    await expect.poll(async () => scroll.evaluate(el => {
      const visible = el.getBoundingClientRect();
      return el.scrollTop > 0 && [...el.querySelectorAll('.waveform-playhead')].some(head => {
        const bounds = head.getBoundingClientRect();
        return !head.hidden && bounds.height > 0 && bounds.top >= visible.top && bounds.top < visible.bottom;
      });
    })).toBe(true);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});
