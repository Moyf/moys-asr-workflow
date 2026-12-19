
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { projectModel } from '../helpers/runtime-project.mjs';
import {
  cleanupTempDir, disableOnboarding, findFreePort,
  generateWaveformPayload, generateWav, makeTempDir, startServer,
} from './helpers.mjs';

let dir, server;

test.beforeAll(async () => {
  dir = makeTempDir('waveform-create-commit');
  const media = join(dir, 'synthetic.wav');
  const project = join(dir, 'synthetic.mosp');
  generateWav(media, 24);
  const fixture = projectModel.importProject({
    media: 'synthetic.wav', timebase: { unit: 'frames', fps: 25 },
    segments: [{ id: 'primary-old', start: 1000, end: 2500, text: 'Original' }],
    multi_subtitle: {
      enabled: true, display_mode: 'both',
      tracks: [{ id: 'translation', segments: [{ id: 'secondary-old', start: 1000, end: 2500, text: 'Translation' }] }],
      bindings: [],
    },
    overlay_track: { enabled: true, segments: [{ id: 'overlay-old', start: 1000, end: 2500, text: 'Overlay' }] },
    waveform: generateWaveformPayload(24000),
  }).project;
  writeFileSync(project, JSON.stringify(fixture));
  server = await startServer(project, media, await findFreePort());
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(dir); });

test.beforeEach(async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const settings = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...settings, autoSaveProject: false }));
  });
  await page.goto(server.url);
  await expect(page.locator('.waveform-cue-block[data-track="main"]').first()).toBeVisible();
});

for (const [waveformRole, projectRole] of [['main', 'main'], ['extension', 'secondary'], ['overlay', 'overlay']]) {
  test(`creates prefilled ${waveformRole} cue with one history entry and a stable reference`, async ({ page }) => {
    const result = await page.evaluate(({ waveformRole, projectRole }) => {
      const targetTrack = MaweBoot.DATA.tracks.find(track => track.role === projectRole);
      const before = MaweHistory.editorHistory.undoLength();
      const reference = MaweCoreState.waveformEditor.options.addCueRange(
        3200, 4200, 0, 0, waveformRole, { initialText: '文稿选定的一句' },
      );
      return { reference, expectedTrack: targetTrack?.id,
        trackCounts: Object.fromEntries(MaweBoot.DATA.tracks.map(track => [track.role, track.segments.length])),
        after: MaweHistory.editorHistory.undoLength(), before };
    }, { waveformRole, projectRole });
    expect(result.reference?.track_id).toBe(result.expectedTrack);
    expect(result.reference?.segment_id).toBeTruthy();
    expect(result.trackCounts).toEqual({ main: projectRole === 'main' ? 2 : 1,
      secondary: projectRole === 'secondary' ? 2 : 1, overlay: projectRole === 'overlay' ? 2 : 1 });
    expect(result.after - result.before).toBe(1);
    await expect(page.locator('.waveform-cue-quick-edit textarea')).toHaveCount(0);

    const readCue = () => page.evaluate(ref => {
      const track = MaweBoot.DATA.tracks.find(entry => entry.id === ref.track_id);
      const cue = track?.segments.find(entry => entry.id === ref.segment_id);
      return cue && { id: cue.id, start: cue.start, end: cue.end, text: cue.text };
    }, result.reference);
    const original = await readCue();
    expect(original).toEqual({ id: result.reference.segment_id, start: 3200, end: 4200, text: '文稿选定的一句' });
    await page.locator('#undo-btn').click();
    expect(await readCue()).toBeUndefined();
    await page.locator('#redo-btn').click();
    expect(await readCue()).toEqual(original);
  });
}

test('an occupied or empty draft creates no cue, reference or history change', async ({ page }) => {
  expect(await page.evaluate(() => {
    const waveform = MaweCoreState.waveformEditor;
    const before = JSON.stringify(MaweBoot.DATA.tracks);
    const history = MaweHistory.editorHistory.undoLength();
    const collision = waveform.options.addCueRange(1500, 2000, 0, 0, 'main', { initialText: 'not placed' });
    const empty = waveform.options.addCueRange(3200, 4500, 0, 0, 'main', { initialText: '  ' });
    const tiny = waveform.options.addCueRange(3200, 3240, 0, 0, 'main', { initialText: 'not placed' });
    return { accepted: Boolean(collision || empty || tiny),
      unchanged: before === JSON.stringify(MaweBoot.DATA.tracks),
      historyUnchanged: history === MaweHistory.editorHistory.undoLength() };
  })).toEqual({ accepted: false, unchanged: true, historyUnchanged: true });
});
