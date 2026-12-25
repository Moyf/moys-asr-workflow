import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AsrGapRemoveCore as core } from '../web/shared/gap-remove-core.js';
import { clearTextCuts, planTextCuts, scanTextCutCandidates, textCutTerms } from '../web/editor/ui/editor-text-cut-plan.js';

const cue = {
  id: 'main', start: 0, end: 1500, text: '呃，马上嗯嗯好',
  items: [
    { start: 50, end: 300, text: '呃，' },
    { start: 400, end: 700, text: '马上' },
    { start: 750, end: 850, text: '嗯' },
    { start: 850, end: 950, text: '嗯' },
    { start: 1000, end: 1500, text: '好' },
  ],
};

test('preset and custom phrases map only to complete timed tokens; repeats stay distinct', () => {
  const hits = scanTextCutCandidates([cue, { id: 'bare', start: 1600, end: 1800, text: '嗯' }],
    textCutTerms(true, '马上，呃，上')).hits;
  const ready = hits.filter((hit) => hit.range);
  assert.deepEqual(ready.map(({ term, range: { start, end } }) => [term, start, end]), [
    ['呃', 50, 300], ['马上', 400, 700], ['嗯嗯', 750, 950], ['嗯', 750, 850], ['嗯', 850, 950],
  ]);
  assert.deepEqual(hits.filter((hit) => !hit.range).map(({ term }) => term), ['上', '嗯']);
  assert.equal(scanTextCutCandidates([{ ...cue, items: cue.items.toReversed() }], ['呃']).hits[0].range, null);
});

test('applied word cuts do not duplicate, overrule existing restores, or clear other sources', () => {
  const provenance = { sources: { audio_gate: [{ start: 0, end: 60 }],
    ai_cleanup: [{ start: 1100, end: 1400 }] },
  manual_overrides: [{ start: 795, end: 845, removed: false }] };
  const chosen = scanTextCutCandidates([cue], ['呃', '嗯']).hits.map(({ range }) => range);
  const applied = planTextCuts({ provenance }, chosen);
  assert.equal(applied.count, 2);
  const state = core.normalizeGapRemoveData({ provenance: applied.provenance });
  assert.equal(planTextCuts(state, chosen).count, 0);
  assert.deepEqual(core.getRemovedGapRanges(state.gaps).map(({ start, end }) => [start, end]),
    [[0, 300], [850, 950], [1100, 1400]]);
  const cleared = clearTextCuts(state);
  assert.equal(cleared.sources.text_cut.length, 0);
  assert.deepEqual(cleared.sources.audio_gate, state.provenance.sources.audio_gate);
  assert.deepEqual(cleared.sources.ai_cleanup, state.provenance.sources.ai_cleanup);
  assert.deepEqual(cleared.manual_overrides, state.provenance.manual_overrides);
});

test('text cuts preserve ordinary export and only project complete scope in gap-removed export', () => {
  const selected = scanTextCutCandidates([cue], ['呃']).hits.map(({ range }) => range);
  const provenance = planTextCuts({}, selected).provenance;
  const gaps = core.normalizeGapRemoveData({ provenance });
  assert.equal(core.projectCleanupRetainedSegments([cue], gaps)[0], cue);
  assert.equal(core.projectCleanupRetainedSegments([cue], gaps, { includeTextCuts: true })[0].text, '马上嗯嗯好');
});
