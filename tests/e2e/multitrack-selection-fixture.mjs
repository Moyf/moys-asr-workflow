import { test as base, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir, disableOnboarding, findFreePort, importProject,
  generateWav, generateWaveformPayload, makeTempDir, startServer,
} from './helpers.mjs';

// Three bound pairs, one unbound pair and four independent overlay cues.
// Save to the synthetic .mosp through the real server rather than exporting a copy.
export const test = base.extend({
  editor: async ({ page }, use) => {
    const dir = makeTempDir('multitrack-selection');
    let server;
    try {
      const projectPath = join(dir, 'selection.mosp');
      const mediaPath = join(dir, 'selection.wav');
      generateWav(mediaPath, 12);
      const project = { schema: 'moy.asr.project.v1', media: mediaPath };
      const cues = prefix => [0, 1, 2, 3].map(i => ({
        id: prefix + i, text: prefix + i, start: 1000 + i * 2000, end: 2500 + i * 2000, items: [],
      }));
      project.waveform = generateWaveformPayload(12_000);
      project.segments = cues('main');
      project.overlay_track = { enabled: true, segments: cues('overlay') };
      project.multi_subtitle = {
        schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
        tracks: [{ id: 'translation', role: 'extension', name: '译文', segments: cues('sub') }],
        bindings: [0, 1, 2].map(i => ({
          id: 'binding' + i, track_id: 'translation',
          main_segment_ids: ['main' + i], extension_segment_ids: ['sub' + i],
          start_offset_ms: 0, end_offset_ms: 0,
        })),
      };
      writeFileSync(projectPath, JSON.stringify(importProject(project).project), 'utf8');
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await disableOnboarding(page, { skipNewFeatures: true });
      await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
      server = await startServer(projectPath, mediaPath, await findFreePort());
      const waitForEditor = () => page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
      await page.goto(server.url);
      await waitForEditor();
      await page.evaluate(() => MaweSettings.updateEditorSettings({
        autoSaveProject: false, projectBackupEnabled: false, selectGroupMembers: false,
        selectBoundSubtitlePair: true, clickBehavior: 'select-only',
      }));
      const row = (kind, index) => page.locator(kind === 'overlay'
        ? `.overlay-track-cue[data-overlay-idx="${index}"] .text`
        : `.multi-dual-cue[data-${kind === 'main' ? 'main' : 'ext'}-idx="${index}"] .multi-cue-column.${kind} .text`);
      const snapshot = () => page.evaluate(() => {
        const data = MaweBoot.DATA;
        const text = track => track.segments.map(cue => cue.text);
        return {
          main: text(AsrEditorUtils.getMainTrack(data)), extension: text(MaweMultiSubtitleCore.getActiveExtensionTrack()), overlay: text(AsrEditorUtils.getOverlayTrack(data)),
          bindings: data.bindings.map(binding => binding.id),
        };
      });
      const saveAndReopen = async () => {
        const response = page.waitForResponse(r => r.url().endsWith('/api/project') && r.request().method() === 'POST');
        await page.locator('#save-project').click();
        expect(await (await response).json()).toMatchObject({ ok: true });
        await expect.poll(() => page.evaluate(() => !MaweServerSave.projectSaveInFlight && !MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
        await page.reload();
        await waitForEditor();
      };
      await use({ row, snapshot, saveAndReopen, panel: page.locator('#cue-panel-text') });
      expect(errors).toEqual([]);
    } finally {
      await server?.stop();
      cleanupTempDir(dir);
    }
  },
});
