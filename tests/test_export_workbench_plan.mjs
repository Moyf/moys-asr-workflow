import assert from 'node:assert/strict';
import test from 'node:test';
import { makeWorkbenchManifest, sameWorkbenchBinding, sourceFrameRate, summarizeWorkbenchAssFonts,
  workbenchAsset, workbenchFpsForSource } from '../web/editor/io/export-workbench-plan.js';

test('frame rate recommendation uses actual media ratio, never 30 for fractional NTSC', () => {
  const ratio = sourceFrameRate({ video_fps: 29.97, video_fps_ratio: '30000/1001' });
  assert.deepEqual(ratio, { numerator: 30000, denominator: 1001, hasRatio: true });
  assert.equal(workbenchFpsForSource(ratio), '30000/1001');
  assert.equal(workbenchFpsForSource(sourceFrameRate({ video_fps: 25, video_fps_ratio: '50/2' })), '25');
  assert.equal(workbenchFpsForSource(sourceFrameRate({ video_fps: 25, video_fps_ratio: '30000/1001' })), '');
  assert.equal(sourceFrameRate({ video_fps: 29.97 }), null);
  assert.deepEqual(sourceFrameRate({ video_fps: 25 }), { numerator: 25, denominator: 1, hasRatio: false });
  assert.equal(workbenchFpsForSource(sourceFrameRate({ video_fps_ratio: '24000/1001' })), '');
});

test('ASS reports observed font substitutions and uncovered glyphs without claiming consumer parity', () => {
  const item = { style: { fontName: 'Main family' }, runs: [
    { fontName: 'Main family', fontFallbackStatus: 'uncovered' },
    { fontName: 'Fallback family', fontFallbackStatus: 'managed' },
  ] };
  const aliases = { loaded: () => true, coverageAvailable: () => true, canonicalFor: name => name === 'Fallback family' ? name : null };
  const result = summarizeWorkbenchAssFonts({ slices: [{ items: [item] }, { items: [item] }] }, aliases, [{ from: 'Alias', to: 'Main family' }]);
  assert.deepEqual(result.unmatchedFamilies, ['Main family']);
  assert.deepEqual(result.glyphFallbacks, [{ from: 'Main family', to: 'Fallback family' }]);
  assert.deepEqual(result.unresolved, [{ family: 'Main family', reason: 'uncovered' }]);
  assert.equal(result.consumerRendering, 'unverified');
  const unknown = summarizeWorkbenchAssFonts({ slices: [{ items: [item] }] }, { ...aliases, loaded: () => false });
  assert.equal(unknown.aliasesAvailable, false);
  assert.deepEqual(unknown.unmatchedFamilies, []);
});

test('manifest is a planned inventory, not a completion claim or a content dump', () => {
  const output = workbenchAsset('timeline', 'stage.xml', 'xml', [], 'file:///C:/private/demo.mp4');
  const manifest = makeWorkbenchManifest({ intent: 'resolve', timeline: { mode: 'source' }, audio: { mode: 'xml-source-first' },
    fonts: { mode: 'not-embedded' }, outputs: [output], notes: [] });
  assert.equal(manifest.state, 'planned');
  assert.equal(manifest.targetValidation, 'import-not-verified');
  assert.deepEqual(manifest.outputs, [{ filename: 'stage.xml', format: 'xml', tracks: [] }]);
  assert.doesNotMatch(JSON.stringify(manifest), /private|\.mp4|completed|content/);
  const shared = { id: 3 };
  assert.equal(sameWorkbenchBinding([shared, 4], [shared, 4]), true);
  assert.equal(sameWorkbenchBinding([shared, 4], [{ id: 3 }, 4]), false);
  assert.throws(() => manifest.outputs.push(output), TypeError);
});
