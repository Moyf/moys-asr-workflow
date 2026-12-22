import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { projectModel } from '../helpers/runtime-project.mjs';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload,
  generateWav, makeTempDir, startServer } from './helpers.mjs';

let directory, server, projectPath;
const sourceText = '呃，大家好，这个先看，这个留下。';
test.beforeAll(async () => {
  directory = makeTempDir('text-cut');
  const mediaPath = join(directory, 'synthetic.wav');
  projectPath = join(directory, 'text-cut.mosp');
  generateWav(mediaPath, 5);
  writeFileSync(projectPath, JSON.stringify(projectModel.importProject({
    media: 'synthetic.wav', waveform: generateWaveformPayload(5000), segments: [
      { id: 'main-001', start: 100, end: 2500, text: sourceText,
        items: [
          { text: '呃，', start: 100, end: 340 }, { text: '大家好，', start: 360, end: 1040 },
          { text: '这个', start: 1060, end: 1280 }, { text: '先看，', start: 1290, end: 1640 },
          { text: '这个', start: 1660, end: 1880 }, { text: '留下。', start: 1900, end: 2500 },
        ],
      },
      { id: 'main-002', start: 3000, end: 3900, text: '嗯，我同意。' },
    ],
    gap_remove: { detector: 'audio_gate', provenance: { sources: { audio_gate: [{ start: 2700, end: 2900 }] } } },
  }).project), 'utf-8');
  server = await startServer(projectPath, mediaPath, await findFreePort());
});
test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(directory);
});

test('presets and custom text create only selected gaps; original stays intact through export and reopen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 960 });
  await disableOnboarding(page);
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(server.url);
  await expect(page.locator('.cue[data-idx="0"] .text')).toContainText('大家好');
  const gapPanel = page.locator('#gap-remove-panel');
  const textPanel = page.getByRole('dialog', { name: '按词剪切' });
  const custom = page.locator('#text-cut-custom');
  await page.locator('#gap-remove-manage').click();
  await expect(gapPanel.locator('#text-cut-results')).toHaveCount(0);
  await expect(gapPanel.locator('#gap-remove-scan')).toBeVisible();
  await page.locator('#text-cut-manage').click();
  await expect(textPanel).toBeVisible();
  await expect(textPanel).toHaveAttribute('aria-modal', 'false');
  await expect(custom).toBeFocused();
  await expect(page.locator('#text-cut-preset')).toHaveAccessibleDescription(/呃.*嗯.*um/);
  await custom.pressSequentially('这个');
  await custom.press('Enter');
  const rows = page.locator('.text-cut-result-row');
  await expect(rows).toHaveCount(4);
  const groups = page.locator('.text-cut-group');
  await expect(groups).toHaveCount(3);
  await expect(groups.nth(1).locator('h4 > :first-child')).toHaveText('这个');
  await expect(groups.nth(1).locator('.text-cut-match-count')).toHaveText('2');
  await expect(groups.last()).toHaveAttribute('data-exceptions', '');
  await expect(groups.last().locator('h4')).toContainText('时间码异常');
  await expect(rows.nth(3)).toContainText('无可靠字词时间码');
  await expect(rows.nth(3).getByRole('checkbox')).toBeDisabled();
  await expect(page.locator('#text-cut-apply')).toBeDisabled();
  await rows.nth(0).getByRole('checkbox').check();
  await rows.nth(1).getByRole('checkbox').check();
  await expect(page.locator('#text-cut-selected')).toHaveText('已勾选 2 处');
  // Escape dismisses only the front window; reopening retains the current scan and selection.
  await page.keyboard.press('Escape');
  await expect(textPanel).not.toBeVisible();
  await expect(gapPanel).toBeVisible();
  await expect(page.locator('#text-cut-manage')).not.toBeFocused();
  // Like the other tool windows, Escape gives Space back to playback.
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.paused)).toBe(false);
  await page.keyboard.press('Space');
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.paused)).toBe(true);
  await page.locator('#text-cut-manage').click();
  await expect(rows.nth(1).getByRole('checkbox')).toBeChecked();
  // The launcher window can close without taking the separate editor with it.
  await page.locator('#gap-remove-close').click();
  await expect(textPanel).toBeVisible();
  await rows.nth(2).getByRole('button', { name: '试听候选词及前后文' }).click();
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.timelineTimeMs())).toBeGreaterThanOrEqual(1400);
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.isAuditioning)).toBe(false);
  await rows.nth(1).getByRole('button', { name: '定位到候选词' }).click();
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.timelineTimeMs())).toBeCloseTo(1060, 0);
  await page.locator('#text-cut-apply').scrollIntoViewIfNeeded();
  const measurement = await page.evaluate(() => {
    const custom = document.querySelector('#text-cut-custom').getBoundingClientRect();
    const search = document.querySelector('#text-cut-scan').getBoundingClientRect();
    return search.left - custom.right;
  });
  expect(measurement).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: test.info().outputPath('01-filler-and-custom-candidates.png') });
  await page.locator('#text-cut-apply').click();
  await expect(page.locator('#text-cut-status')).toContainText('已创建 2 处');
  const capture = () => page.evaluate(() => {
    const source = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    const state = MaweGapRemoveData.getGapRemoveData(false);
    return { source, ordinary: MaweExportSrt.buildSrt(), compressed: MaweExportSrt.buildGapRemovedSrt(),
      preview: MaweExportSrt.cleanupPreviewSegment(source).text,
      ordinaryOtio: MaweExportTimeline.buildTimelineOtio(),
      compressedOtio: MaweExportTimeline.buildTimelineOtio({ gapRemoved: true }),
      cuts: state.provenance.sources.text_cut, silence: state.provenance.sources.audio_gate,
      intervals: MaweExportSrt.gapRemovedExportContext().intervals };
  });
  const created = await capture();
  expect(created.source.text).toBe(sourceText);
  expect(created.ordinary).toContain(sourceText);
  expect(created.ordinaryOtio).toContain(sourceText);
  expect(created.compressedOtio).toContain('大家好');
  expect(created.compressedOtio).not.toContain('呃，');
  expect(created.compressed).toContain('大家好，先看，这个留下。');
  expect(created.preview).toBe('大家好，先看，这个留下。');
  const htmlPreview = await page.evaluate(() => {
    const preview = (MaweBoot.DATA.preview ||= {});
    const original = preview.html_style;
    const overlay = MaweDom.overlayToggle.checked;
    const ctx = document.querySelector('#html-subtitle-layer').getContext('2d');
    const lines = [];
    try {
      ctx.fillText = text => lines.push(text);
      MaweDom.overlayToggle.checked = true;
      preview.html_style = { enabled: true };
      MawePlaybackLoop.refreshSubtitlePreview(700, 0);
      return lines.join('');
    } finally {
      delete ctx.fillText;
      preview.html_style = original;
      MaweDom.overlayToggle.checked = overlay;
      MawePlaybackLoop.refreshSubtitlePreview(700, 0);
    }
  });
  expect(htmlPreview).toBe(created.preview);
  expect(created.compressed).not.toContain('呃，');
  const bilingual = await page.evaluate(() => {
    const project = MaweBoot.DATA;
    const { tracks, bilingual } = project;
    const secondary = { id: 'translation', role: 'secondary', enabled: true, name: 'Translation',
      segments: [{ id: 'translation-1', start: 100, end: 2500, text: 'Hello everyone.' }] };
    project.tracks = [...tracks.filter(track => track.role !== 'secondary'), secondary];
    project.bilingual = { active_track_id: secondary.id, display_mode: 'both' };
    try {
      return {
        original: MaweExportSrt.buildBilingualSrt(),
        compressed: MaweExportSrt.buildBilingualSrt(MaweGapRemoveData.getRemovedGapRanges()),
      };
    } finally {
      project.tracks = tracks;
      project.bilingual = bilingual;
    }
  });
  expect(bilingual.original).toContain(sourceText);
  expect(bilingual.compressed).toContain('Hello everyone.');
  expect(bilingual.compressed).toContain('大家好，先看，这个留下。');
  expect(bilingual.compressed).not.toContain('呃，');
  expect(created.cuts.map(({ start, end }) => [start, end])).toEqual([[100, 340], [1060, 1280]]);
  expect(created.silence).toHaveLength(1);
  expect(created.intervals).toEqual([{ start: 0, end: 100 }, { start: 340, end: 1060 },
    { start: 1280, end: 2700 }, { start: 2900, end: 5000 }]);
  await page.screenshot({ path: test.info().outputPath('02-confirmed-word-cuts.png') });
  await page.evaluate(() => MaweHistory.performUndo());
  expect((await capture()).cuts).toHaveLength(0);
  await page.evaluate(() => MaweHistory.performRedo());
  expect((await capture()).cuts).toHaveLength(2);

  expect(await page.evaluate(() => MaweProjectSave.saveProjectToServer({ silent: true }))).toBe(true);
  expect(JSON.parse(readFileSync(projectPath, 'utf-8')).gap_remove.provenance.sources.text_cut).toHaveLength(2);
  await page.reload();
  await expect(page.locator('.cue[data-idx="0"] .text')).toContainText('大家好');
  expect((await capture()).compressed).toBe(created.compressed);
  await page.locator('#gap-remove-manage').click();
  await page.locator('#text-cut-manage').click();
  await page.locator('#gap-remove-close').click();
  await page.setViewportSize({ width: 525, height: 600 });
  await expect(page.locator('#text-cut-close')).toBeInViewport();
  await expect(page.locator('#text-cut-clear')).toBeInViewport();
  await custom.fill('这个');
  await custom.press('Enter');
  await expect(rows).toHaveCount(4);
  await rows.nth(2).getByRole('button', { name: '定位到候选词' }).click();
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.timelineTimeMs())).toBeCloseTo(1660, 0);
  await expect(page.locator('#text-cut-clear')).toBeInViewport();
  await page.locator('#text-cut-clear').click();
  expect((await capture()).cuts).toHaveLength(0);
  expect((await capture()).silence).toHaveLength(1);
});
