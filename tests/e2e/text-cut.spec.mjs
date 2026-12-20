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
  await page.locator('#gap-remove-manage').click();
  await page.locator('#text-cut-panel summary').click();
  await page.locator('#text-cut-custom').fill('这个');
  await page.locator('#text-cut-scan').click();
  const rows = page.locator('#text-cut-results li');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(3)).toContainText('无可靠字词时间码');
  await expect(rows.nth(3).getByRole('checkbox')).toBeDisabled();
  await expect(page.locator('#text-cut-apply')).toBeDisabled();
  await rows.nth(0).getByRole('checkbox').check();
  await rows.nth(1).getByRole('checkbox').check();
  await rows.nth(1).getByRole('button', { name: '定位到候选词' }).click();
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.timelineTimeMs())).toBeCloseTo(1060, 0);
  await page.locator('#text-cut-apply').scrollIntoViewIfNeeded();
  const measurement = await page.evaluate(() => {
    const custom = document.querySelector('#text-cut-custom').getBoundingClientRect();
    const search = document.querySelector('#text-cut-scan').getBoundingClientRect();
    return search.top - custom.bottom;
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
  expect(created.compressed).not.toContain('呃，');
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
  await page.locator('#text-cut-panel summary').click();
  await page.locator('#text-cut-clear').click();
  expect((await capture()).cuts).toHaveLength(0);
  expect((await capture()).silence).toHaveLength(1);
});
