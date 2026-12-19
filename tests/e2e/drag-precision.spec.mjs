import { expect, test } from '@playwright/test';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload,
  generateWav, makeTempDir, startServer } from './helpers.mjs';

for (const [key, index, delta] of [['Alt', 1, -200], ['Alt', 0, 200], ['Shift', 0, 500]]) {
  test(`${key} drag ${delta}ms keeps exact millisecond boundaries through localhost save`, async ({ page }) => {
    const dir = makeTempDir('drag-precision');
    const path = join(dir, 'project.mosp');
    const media = join(dir, 'synthetic.wav');
    const overlay = key === 'Shift';
    const ranges = overlay ? [[1000, 2610], [2700, 3800]]
      : index === 1 ? [[1000, 2000], [2107, 3707]] : [[1003, 2603], [2710, 3710]];
    const segments = ranges.map(([start, end], i) => ({
      id: 'test-' + i, start, end, text: i === index ? 'AB，C' : 'D',
      items: i === index ? [
        { text: 'A', start, end: start + 820 },
        { text: 'B', start: start + 820, end: start + 821 },
        { text: '，', start: start + 821, end: start + 821 },
        { text: 'C', start: start + 821, end },
      ] : [{ text: 'D', start, end }],
    }));
    generateWav(media, 6);
    writeFileSync(path, JSON.stringify({ schema: 'moy.asr.project.v2', media: 'synthetic.wav',
      timebase: { unit: 'milliseconds', fps: 30 }, speakers: [], annotation_mode: 'color', palette_size: 5,
      speaker_shortcuts: {}, bilingual: { display_mode: 'both' }, bindings: [],
      subtitle_groups: { next_id: 1, color: [], sticker: [] }, tracks: [{ id: 'main', role: 'main', name: 'Main', enabled: true, segments },
        { id: 'overlay', role: 'overlay', name: 'Overlay', enabled: false, segments: [] }],
      waveform: generateWaveformPayload(6000) }));
    const server = await startServer(path, media, await findFreePort());
    try {
      await disableOnboarding(page);
      await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
      await page.goto(server.url);
      await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
      if (overlay) await page.locator('#overlay-quick-toggle').click();
      const block = page.locator(`.waveform-cue-block[data-track="main"][data-idx="${index}"]`).first();
      await block.hover();
      const box = await block.boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.keyboard.down(key);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + delta * box.width / (segments[index].end - segments[index].start), y, { steps: overlay ? 1 : 5 });
      if (overlay) {
        const cue = await page.evaluate(() => MaweCoreState.waveformEditor.options.getSegments('overlay')[0]);
        expect(cue.items[1].end - cue.items[1].start).toBe(1);
      }
      await page.mouse.up();
      await page.keyboard.up(key);
      const response = page.waitForResponse(r => r.url().endsWith('/api/project') && r.request().method() === 'POST');
      await page.keyboard.press('Control+s');
      expect((await response).status()).toBe(200);
      const saved = JSON.parse(readFileSync(path, 'utf8'));
      const moved = saved.tracks.find(track => track.role === (overlay ? 'overlay' : 'main')).segments[overlay ? 0 : index];
      expect(Math.abs(moved.start - segments[index].start - delta)).toBeLessThan(25);
      expect(moved.items.map(i => [i.start - moved.start, i.end - moved.start]))
        .toEqual([[0, 820], [820, 821], [821, 821], [821, segments[index].end - segments[index].start]]);
      await page.reload();
      await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
      const reopened = await page.evaluate(({ role, id }) => MaweBoot.DATA.tracks
        .find(track => track.role === role).segments.find(cue => cue.id === id).items,
      { role: overlay ? 'overlay' : 'main', id: moved.id });
      expect(reopened.map(({ start, end }) => [start, end])).toEqual(moved.items.map(({ start, end }) => [start, end]));
      if (!overlay) {
        const [left, right] = saved.tracks.find(track => track.role === 'main').segments;
        expect(left.end).toBe(right.start);
        expect(left.end % 10).toBe(index === 1 ? 7 : 3);
        expect(left.items.at(-1).end).toBe(left.end);
        expect(right.items[0].start).toBe(right.start);
      }
    } finally {
      await server.stop();
      cleanupTempDir(dir);
    }
  });
}
