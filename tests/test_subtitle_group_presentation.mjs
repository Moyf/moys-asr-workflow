import assert from 'node:assert/strict';
import test from 'node:test';
import { createUtilsModule } from '../web/shared/utils/subtitle-groups.js';
import { runtimeProject } from './helpers/runtime-project.mjs';

function groupedProject() {
  return runtimeProject([
    { text: 'plain' },
    { text: 'head', disabled: true, color_group_id: 'blue', sticker_group_id: 'cat' },
    { text: 'member', color_group_id: 'blue', color_group_metadata: { vendor: { value: 0 } },
      sticker_group_id: 'cat', items: [{ text: 'member' }] },
  ], {
    overlay: { segments: [
      { sticker_group_id: 'dog', disabled: true },
      { sticker_group_id: 'cat', start: 4000, end: 5000 },
    ] },
    extensions: [{ enabled: false, segments: [
      { color_group_id: 'blue', sticker_group_id: 'cat', start: 6000, end: 7000 },
    ] }],
    subtitle_groups: {
      color: [{ id: 'blue', value: { name: 'blue' } }],
      sticker: ['dog', 'unused', 'cat'].map(id => ({ id, value: { name: id } })),
    },
  });
}

test('group ranges keep registry and cue order, including disabled and overlay members', () => {
  const groups = createUtilsModule({ cloneJsonValue: structuredClone });
  const project = groupedProject();
  const ranges = groups.subtitleGroupRanges(project);
  assert.deepEqual(ranges.map(r => [r.id, r.start, r.end, r.track, r.enabled, r.hasOverlay]), [
    ['dog', 0, 1000, 'overlay', false, false],
    ['cat', 1000, 7000, 'main', true, true],
  ]);
  assert.deepEqual(ranges[1].members.map(m => m.track), ['main', 'main', 'overlay', 'secondary']);
  assert.equal(ranges[1].members[0].segment, project.tracks[0].segments[1]);
  const filtered = groups.subtitleGroupRanges(project, 'sticker', { activeTracksOnly: true, includeDisabled: false });
  assert.deepEqual(filtered.map(r => [r.id, r.start, r.end]), [['cat', 2000, 5000]]);
});

test('panel projection clones only requested cues and keeps track-local heads and cross-track bounds', () => {
  const project = groupedProject();
  const [plain, head, member] = project.tracks[0].segments;
  const clonedCues = [];
  const groups = createUtilsModule({ cloneJsonValue(value) {
    if (value.id) clonedCues.push(value.id);
    assert.ok(!Array.isArray(value), 'a panel lookup must not clone a whole track');
    return structuredClone(value);
  } });
  const present = groups.createSegmentPresentation(project);
  assert.equal(present(plain), plain);
  const view = present(member);
  assert.equal(present(member), view);
  assert.deepEqual(clonedCues, [member.id]);
  assert.deepEqual(view.color_ref, { vendor: { value: 0 }, name: 'blue', headIdx: 1 });
  assert.equal(view.sticker_ref.headIdx, 1);
  assert.deepEqual(present(head).sticker, { name: 'cat', start: 1000, end: 7000 });
  const full = createUtilsModule({ cloneJsonValue: structuredClone });
  for (const track of project.tracks) {
    assert.deepEqual(track.segments.map(present), full.materializeTrackSegments(project, track.id));
  }
  view.items[0].text = 'detached';
  view.color_ref.vendor.value = 1;
  assert.equal(member.items[0].text, 'member');
  assert.equal(member.color_group_metadata.vendor.value, 0);
  project.tracks[2].segments[0].end = 8000;
  assert.equal(groups.createSegmentPresentation(project)(head).sticker.end, 8000);
});
