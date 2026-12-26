import assert from 'node:assert/strict';
import test from 'node:test';
import { createEditorAiOperations } from '../web/editor/ai/editor-ai-operations.js';
import { planAiGap } from '../web/editor/ai/editor-ai-gap.js';
import { AsrGapRemoveCore as core } from '../web/shared/gap-remove-core.js';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
import { runtimeProject } from './helpers/runtime-project.mjs';

const utils = initRealEditorUtils();
const copy = value => JSON.parse(JSON.stringify(value));
function fixture() {
  const cue = { id: 'cue-1', start: 0, end: 1500, text: '甲乙丙', items: [
    { text: '甲', start: 0, end: 500 }, { text: '乙', start: 500, end: 1000 }, { text: '丙', start: 1000, end: 1500 },
  ] };
  const project = runtimeProject([cue]);
  const state = { project, projectEpoch: 1, projectLoadGeneration: 1, editing: {}, panel: {}, runtime: {} };
  const api = createEditorAiOperations(() => state, () => utils, () => ({}));
  const target = { track_id: 'main', segment_id: 'cue-1' };
  return { state, cue, api, target, captured: api.captureCue(target) };
}
const operation = (f, fields = { wordIds: ['w1'] }) => ({ id: 'one', action: 'add_gap', target: f.target, ...fields });

test('word ID and text create the same exact scoped gap without changing the source', () => {
  for (const fields of [{ wordIds: ['w1'] }, { text: '乙' }]) {
    const f = fixture(), before = copy(f.cue), op = operation(f, fields);
    assert.deepEqual(f.api.inspectOperation(op, f.captured), { status: 'ok', reason: '', before: '乙', after: '' });
    assert.equal(f.api.applyOperation(op, f.captured), true);
    assert.deepEqual(f.cue, before);
    const range = f.state.project.gap_remove.provenance.sources.ai_cleanup[0];
    assert.deepEqual(range.cleanup_scope, { segment_id: 'cue-1', item_start: 1, item_end: 2, text: '乙' });
    assert.deepEqual([range.start, range.end], [500, 1000]);
    assert.equal(utils.isAiCleanupRemovalMarker(f.state.project.markers[0]), true);
    assert.equal(core.projectCleanupRetainedSegments([f.cue], f.state.project.gap_remove)[0].text, '甲丙');
    assert.equal(utils.buildAiCleanupSegments([f.cue], f.state.project.gap_remove)[0].text, '甲丙');
  }
});

test('normalization, project reopening, export and manual restoration preserve the scope', () => {
  const f = fixture();
  assert.equal(f.api.applyOperation(operation(f), f.captured), true);
  const serialized = copy(utils.snapshotProjectContent(f.state.project));
  const reopened = utils.importProject(serialized).project;
  const cue = reopened.tracks.find(track => track.id === 'main').segments[0];
  reopened.gap_remove = core.normalizeGapRemoveData(reopened.gap_remove);
  assert.equal(core.getCleanupScopeItems(cue, reopened.gap_remove.provenance.sources.ai_cleanup[0]).length, 1);
  assert.equal(utils.buildAiCleanupSegments([cue], reopened.gap_remove)[0].text, '甲丙');
  const restored = core.appendGapRemoveManualOverrides(reopened.gap_remove.provenance, [{ start: 500, end: 1000, removed: false }]);
  reopened.gap_remove = core.normalizeGapRemoveData({ ...reopened.gap_remove, provenance: restored });
  assert.equal(core.projectCleanupRetainedSegments([cue], reopened.gap_remove)[0].text, '甲乙丙');
  assert.equal(utils.buildAiCleanupSegments([cue], reopened.gap_remove)[0].text, '甲乙丙');
});

test('ambiguous, partial, untimed and malformed requests do not mutate', () => {
  const cases = [
    [f => { delete f.cue.items; }, { text: '乙' }, 'gap_missing_word_timings'],
    [f => { f.cue.items[1].start = null; }, { wordIds: ['w1'] }, 'gap_unreliable_timings'],
    [f => { f.cue.text = '甲乙甲'; f.cue.items[2].text = '甲'; }, { text: '甲' }, 'gap_ambiguous_text'],
    [f => { f.cue.text = 'hello!'; f.cue.items = [{ text: 'hel', start: 0, end: 500 }, { text: 'lo', start: 500, end: 1000 }, { text: '!', start: 1000, end: 1500 }]; }, { wordIds: ['w0'] }, 'gap_partial_word'],
    [f => { f.cue.items[0].text = '甲乙'; f.cue.items.splice(1, 1); }, { text: '甲' }, 'gap_partial_word'],
    [() => {}, { wordIds: ['w0', 'w2'] }, 'invalid_gap_word_ids'],
    [() => {}, { wordIds: ['w01'] }, 'invalid_gap_word_ids'],
    [() => {}, { wordIds: ['w1'], text: '乙' }, 'invalid_gap_request'],
    [() => {}, { wordIds: ['w1'], start: 0 }, 'invalid_gap_request'],
  ];
  for (const [mutate, fields, reason] of cases) {
    const f = fixture(); mutate(f); const captured = f.api.captureCue(f.target), op = operation(f, fields);
    assert.equal(f.api.inspectOperation(op, captured).reason, reason);
    assert.equal(f.api.applyOperation(op, captured), false);
    assert.equal(f.state.project.gap_remove, undefined);
  }
});

test('restorations and source changes conflict only when the selected range overlaps', () => {
  const f = fixture();
  const before = f.api.captureCue(f.target);
  f.state.project.gap_remove = core.normalizeGapRemoveData({ provenance: { sources: { audio_gate: [{ start: 0, end: 400 }] } } });
  assert.equal(f.api.inspectOperation(operation(f), before).status, 'ok');
  f.state.project.gap_remove = core.normalizeGapRemoveData({ provenance: { manual_overrides: [{ start: 550, end: 700, removed: false }] } });
  assert.equal(f.api.inspectOperation(operation(f), before).reason, 'gap_changed');
  const overlapping = f.api.captureCue(f.target);
  assert.equal(f.api.inspectOperation(operation(f), overlapping).reason, 'gap_overlap');
  assert.equal(f.api.applyOperation(operation(f), overlapping), false);
  assert.equal(f.state.project.gap_remove.provenance.manual_overrides[0].removed, false);
  const g = fixture();
  g.state.project.gap_remove = { provenance: core.normalizeGapRemoveProvenance(null), gaps: [{ start: 500, end: 750, removed: false }] };
  assert.equal(g.api.inspectOperation(operation(g), g.captured).reason, 'gap_changed');
});

test('independent same-cue gaps work and overlapping existing gaps are skipped', () => {
  const f = fixture();
  assert.equal(f.api.applyOperation(operation(f, { wordIds: ['w0'] }), f.captured), true);
  assert.equal(f.api.applyOperation(operation(f, { wordIds: ['w2'] }), f.captured), true);
  assert.equal(f.state.project.gap_remove.provenance.sources.ai_cleanup.length, 2);
  assert.equal(utils.buildAiCleanupSegments([f.cue], f.state.project.gap_remove)[0].text, '乙');
  assert.equal(f.api.inspectOperation(operation(f, { wordIds: ['w0'] }), f.captured).reason, 'gap_changed');
});

test('full-cue removal emits no blank SRT entry and can be restored', () => {
  const f = fixture();
  assert.equal(f.api.applyOperation(operation(f, { wordIds: ['w0', 'w1', 'w2'] }), f.captured), true);
  const exportRows = () => utils.buildAiCleanupSegments([f.cue], f.state.project.gap_remove);
  assert.equal(utils.buildSrtPayload(exportRows()), '');
  assert.equal(core.projectCleanupRetainedSegments([f.cue], f.state.project.gap_remove)[0].disabled, true);
  const provenance = core.appendGapRemoveManualOverrides(f.state.project.gap_remove.provenance,
    [{ start: 0, end: 1500, removed: false }]);
  f.state.project.gap_remove = core.normalizeGapRemoveData({ ...f.state.project.gap_remove, provenance });
  assert.match(utils.buildSrtPayload(exportRows()), /甲乙丙/);
  assert.equal(f.cue.text, '甲乙丙');
});

test('changed source words, non-main cues, overlapping cues and duplicate IDs are rejected', () => {
  const f = fixture(); f.cue.items[1].text = '新';
  assert.equal(f.api.inspectOperation(operation(f), f.captured).reason, 'text_changed');
  const g = fixture();
  g.state.project.tracks.push({ id: 'sub', role: 'secondary', segments: [{ ...copy(g.cue), id: 'sub-cue' }] });
  const sub = { track_id: 'sub', segment_id: 'sub-cue' };
  assert.equal(g.api.inspectOperation({ action: 'add_gap', target: sub, text: '乙' }, g.api.captureCue(sub)).reason, 'gap_main_track_only');
  g.state.project.tracks[1].segments[0].id = 'cue-1';
  assert.equal(g.api.inspectOperation(operation(g), g.captured).reason, 'gap_ambiguous_cue_id');
  g.state.project.tracks.pop();
  g.state.project.tracks[0].segments.push({ id: 'overlap', start: 600, end: 700, text: 'x' });
  assert.equal(g.api.inspectOperation(operation(g), g.captured).reason, 'gap_overlaps_cue');
});

test('explicit word IDs disambiguate repetitions; plain text does not', () => {
  const f = fixture();
  f.cue.text = '我我想说';
  f.cue.items = [{ text: '我', start: 0, end: 300 }, { text: '我', start: 300, end: 600 },
    { text: '想说', start: 600, end: 1500 }];
  const captured = f.api.captureCue(f.target);
  assert.equal(planAiGap(f.cue, { text: '我' }).reason, 'gap_ambiguous_text');
  assert.equal(f.api.applyOperation(operation(f, { wordIds: ['w0'] }), captured), true);
  const range = f.state.project.gap_remove.provenance.sources.ai_cleanup[0];
  assert.deepEqual([range.start, range.end, range.cleanup_scope.item_start], [0, 300, 0]);
  assert.equal(core.projectCleanupRetainedSegments([f.cue], f.state.project.gap_remove)[0].text, '我想说');
  assert.equal(utils.buildAiCleanupSegments([f.cue], f.state.project.gap_remove)[0].text, '我想说');
});

test('invalid planner inputs are safely rejected', () => {
  for (const op of [null, undefined, [], 'text']) assert.equal(planAiGap({}, op).reason, 'invalid_gap_request');
});

test('ordinary, review and gap markers are time sorted with stable ties after reopening', () => {
  const f = fixture();
  f.state.project.markers = [{ id: 'old-late', start: 2000, name: '后', color: '#3e63dd', note: '' },
    { id: 'old-tie', start: 500, name: '旧', color: '#3e63dd', note: '' }];
  const marker = operation(f, { wordIds: ['w1'] });
  assert.equal(f.api.applyOperation({ target: f.target, action: 'add_review', reason: '复核' }, f.captured), true);
  assert.equal(f.api.applyOperation(marker, f.captured), true);
  assert.equal(f.api.applyOperation({ target: f.target, action: 'add_marker', name: '普通' }, f.captured), true);
  const markers = f.state.project.markers;
  assert.deepEqual(markers.map(item => item.start), [0, 0, 500, 500, 2000]);
  assert.deepEqual(markers.map(item => item.id), ['marker-001', 'marker-003', 'old-tie', 'marker-002', 'old-late']);
  const reopened = utils.importProject(copy(utils.snapshotProjectContent(f.state.project))).project;
  assert.deepEqual(reopened.markers.map(item => item.id), markers.map(item => item.id));
});

test('long gap titles use a complete fallback without shortening source text', () => {
  const f = fixture(), text = '字'.repeat(119) + '😀';
  f.cue.text = text; f.cue.items = [{ text, start: 0, end: 1500 }];
  const captured = f.api.captureCue(f.target);
  assert.equal(f.api.applyOperation(operation(f, { wordIds: ['w0'] }), captured), true);
  assert.equal(f.state.project.markers[0].name, 'AI 删除');
  assert.equal(f.state.project.gap_remove.provenance.sources.ai_cleanup[0].cleanup_scope.text, text);
});

test('Unicode words and graphemes cannot be cut in half by either request form', () => {
  const cases = [ ['caf', 'é'], ['при', 'вет'], ['cafe', '\u0301'], ['𐐀', '𐐁'], ['👩', '\u200d💻'], ['\ud83d', '\ude00'] ];
  for (const pieces of cases) for (const mode of ['wordIds', 'text']) {
    const f = fixture(); f.cue.text = pieces.join('');
    f.cue.items = pieces.map((text, i) => ({ text, start: i * 500, end: (i + 1) * 500 }));
    const captured = f.api.captureCue(f.target);
    const op = operation(f, mode === 'text' ? { text: pieces[0] } : { wordIds: ['w0'] });
    assert.equal(f.api.inspectOperation(op, captured).reason, 'gap_partial_word', `${JSON.stringify(pieces)} ${mode}`);
    assert.equal(f.api.applyOperation(op, captured), false);
    assert.equal(f.state.project.gap_remove, undefined);
    assert.equal(f.state.project.markers, undefined);
  }
});

test('whole Unicode words and independent Chinese items remain selectable', () => {
  for (const [pieces, choice] of [[['caf', 'é'], ['w0', 'w1']], [['при', 'вет'], ['w0', 'w1']],
    [['cafe', '\u0301'], ['w0', 'w1']], [['𐐀', '𐐁'], ['w0', 'w1']], [['你', '好'], ['w0']]]) {
    for (const mode of ['wordIds', 'text']) {
      const f = fixture(); f.cue.text = pieces.join('');
      f.cue.items = pieces.map((text, i) => ({ text, start: i * 500, end: (i + 1) * 500 }));
      const captured = f.api.captureCue(f.target);
      const selected = choice.map(id => pieces[Number(id.slice(1))]).join('');
      const op = operation(f, mode === 'text' ? { text: selected } : { wordIds: choice });
      assert.equal(f.api.applyOperation(op, captured), true, `${JSON.stringify(pieces)} ${mode}`);
    }
  }
});
