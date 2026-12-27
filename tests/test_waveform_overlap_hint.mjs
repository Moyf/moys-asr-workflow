import test from 'node:test';
import assert from 'node:assert/strict';
import { createWaveformModule } from '../web/editor/media/waveform/cue-drag-update.js';

const clock = { unit: 'ms', fromMs: x => x, round: Math.round, minDuration: 1,
  snapThreshold: 50, getStart: s => s.start, getEnd: s => s.end };
function setup(track = 'main') {
  const segments = [{ start: 1000, end: 2000 }, { start: 2500, end: 3500 }];
  const wave = { durationMs: 10000, currentTimeMs: () => 2500, cueTiming: () => clock,
    options: { getSegments: () => segments, onCueDragOverlapBlocked() {} },
    isAdjacentCueAdjustmentIndependent: () => true };
  Object.defineProperties(wave, createWaveformModule({ clamp: (x, min, max) => Math.min(max, Math.max(min, x)),
    resolveTiming: x => x, snapshotTiming: x => x }));
  const drag = { track, indices: [0], originals: new Map([[0, { ...segments[0] }]]) };
  return { wave, drag };
}
test('playhead snap prevents a misleading overlap hint', () => {
  const { wave, drag } = setup();
  const plan = wave.moveDragDelta(drag, 530, false, false);
  assert.equal(plan.delta, 500);
  assert.equal(wave.canSqueezePastMoveLimit(drag, 530, plan.delta, plan.minDelta, plan.maxDelta), false);
});

test('independent extension drag can pass the neighbor despite playhead snap', () => {
  const { wave, drag } = setup('extension');
  const plan = wave.moveDragDelta(drag, 530, false, false);
  assert.equal(wave.canSqueezePastMoveLimit(drag, 530, plan.delta, plan.minDelta, plan.maxDelta), true);
});

test('genuine overlap beyond snap range still triggers the hint', () => {
  const { wave, drag } = setup();
  const plan = wave.moveDragDelta(drag, 700, false, false);
  assert.equal(wave.canSqueezePastMoveLimit(drag, 700, plan.delta, plan.minDelta, plan.maxDelta), true);
});

test('multi-track Alt simulation uses the nearest legal cross-track snap', () => {
  const { wave, drag } = setup();
  const tracks = { main: [{ start: 1000, end: 2000 }, { start: 2500, end: 3500 }],
    overlay: [{ start: 3000, end: 4000 }] };
  wave.options.getSegments = track => tracks[track];
  wave.currentTimeMs = () => 9000;
  wave.options.getCrossTrackSnapTargets = track => track === 'main' ? [2520] : [4510];
  const overlay = { track: 'overlay', indices: [0], originals: new Map([[0, { ...tracks.overlay[0] }]]) };
  drag.moveTracks = [{ ...drag }, overlay];
  for (const move of drag.moveTracks) {
    move.commitIndices = new Set();
    move.moveCommitSegments = new Set();
  }
  wave.reindexSelectedMoveTracks = () => {};
  wave.updateCueDragImpacts = () => {};
  wave.setStatus = () => {};
  let actualDelta;
  wave.applyMoveDrag = (_move, _raw, _disableSnap, _squeeze, delta) => { actualDelta = delta; };
  drag.allowSqueeze = true;
  wave.applySelectedMoveDrag(drag, 530, false);
  assert.equal(actualDelta, 520);
  drag.allowSqueeze = false;
  const plans = drag.moveTracks.map(move => wave.moveDragDelta(move, 530, false, true));
  assert.deepEqual(plans.map(plan => plan.snapDelta), [520, 510]);
  // The nearest snap is +520, beyond the normal +500 neighbor limit.
  assert.equal(wave.canSqueezePastMoveLimit(drag, 530, 500, -1000, 500), true);
  wave.options.getCrossTrackSnapTargets = track => track === 'main' ? [2500] : [4520];
  drag.allowSqueeze = true;
  wave.applySelectedMoveDrag(drag, 505, false);
  assert.equal(actualDelta, 500);
  drag.allowSqueeze = false;
  assert.equal(wave.canSqueezePastMoveLimit(drag, 505, 500, -1000, 500), false);
  // The closer +520 snap exceeds the overlay track's squeeze limit of +519.
  tracks.overlay.push({ start: 4400, end: 4520 });
  drag.allowSqueeze = true;
  wave.applySelectedMoveDrag(drag, 530, false);
  assert.equal(actualDelta, 500);
  drag.allowSqueeze = false;
  assert.equal(wave.canSqueezePastMoveLimit(drag, 530, 500, -1000, 500), false);
});
