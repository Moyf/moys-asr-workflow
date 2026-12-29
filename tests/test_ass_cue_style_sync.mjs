import assert from 'node:assert/strict';
import test from 'node:test';
import { cueStyleUpdates, cueStyleWriter } from '../web/shared/utils/cue-styles.js';
import { projectModel, runtimeProject } from './helpers/runtime-project.mjs';

const saved = { id: 'red', name: '红色宋体', fontName: 'SimSun', fontSize: 42 };

function threeTracks(cueFields) {
  return runtimeProject([{ text: '主', ...cueFields }], {
    extensions: [{ segments: [{ text: '副', ...cueFields }] }],
    overlay: { segments: [{ text: '叠', ...cueFields }] },
  });
}

test('library rename and rendering edits update one shared reference for all three v2 tracks', () => {
  const project = threeTracks({ cue_style_id: 'linked' });
  project.cue_styles = [{ id: 'linked', library_id: saved.id, style: saved }];
  for (const style of [{ ...saved, name: '红宋' }, { ...saved, fontSize: 54 }]) {
    assert.deepEqual(cueStyleUpdates(project, { styles: [style] }, { styles: [saved] }),
      [{ entry: project.cue_styles[0], style, count: 3 }]);
  }
});

test('migrated inline styles are pinned even when they match a library preset', () => {
  const project = projectModel.importProject(threeTracks({ assStyle: saved })).project;
  assert.equal(project.cue_styles.length, 1);
  assert.equal(project.cue_styles[0].library_id, undefined);
  const library = { styles: [{ ...saved, fontSize: 54 }] };
  assert.deepEqual(cueStyleUpdates(project, library, { styles: [saved] }), []);
  assert.deepEqual(cueStyleUpdates(project, library), []);
});

test('stale linked cues are counted for explicit refresh and pinned cues are excluded', () => {
  const project = threeTracks({ cue_style_id: 'linked' });
  project.cue_styles = [{ id: 'linked', library_id: saved.id, style: saved }];
  const pinnedId = cueStyleWriter(project)({ style: saved });
  projectModel.getMainTrack(project).segments[0].cue_style_id = pinnedId;
  const updated = { ...saved, fontSize: 54 };
  assert.deepEqual(cueStyleUpdates(project, { styles: [updated] }, { styles: [updated] }), []);
  assert.deepEqual(cueStyleUpdates(project, { styles: [updated] }),
    [{ entry: project.cue_styles[0], style: updated, count: 2 }]);
});
