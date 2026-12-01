import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, features, listFeatures, recommendFeature } from '../web/shared/new-feats/registry.js';

const editor = { surface: 'editor', version: 'v1.13.0', available: () => true };
const prefs = { enabled: true, seen: [], recent: '' };
const ids = cards => cards.map(card => card.id);

test('registry has stable unique IDs and disjoint surfaces', () => {
  assert.equal(new Set(ids(features)).size, features.length);
  assert.deepEqual(ids(listFeatures(editor)), ['new-feats-hub', 'export-without-gaps', 'copy-file-path']);
  assert.deepEqual(ids(listFeatures({ ...editor, surface: 'launcher' })), ['launcher-new-feats-hub']);
  assert.deepEqual(listFeatures({ ...editor, available: () => false }), []);
});

test('first public version and current capabilities independently gate the archive', () => {
  for (const version of ['v1.9.10', '1.12.100', 'v1.13.0-rc.1']) {
    assert.deepEqual(ids(listFeatures({ ...editor, version })), ['new-feats-hub']);
  }
  assert.deepEqual(ids(listFeatures({ ...editor, version: 'dev', available: card => card.action !== 'gapOption' })),
    ['new-feats-hub', 'copy-file-path']);
  assert.equal(compareVersions('v1.13.0+dev', '1.13.0'), 0);
  assert.equal(compareVersions('1.13.0-beta.10', '1.13.0-beta.2'), 1);
  assert.equal(compareVersions('1.13.0-rc', '1.13.0'), -1);
});

test('recommendation uses priority, seen ID, used state and one-start limit, not versions', () => {
  const cards = listFeatures(editor);
  assert.equal(recommendFeature(cards, prefs, false).id, 'new-feats-hub');
  assert.equal(recommendFeature(cards, prefs, true), null);
  assert.equal(recommendFeature(cards, null, false), null);
  assert.equal(recommendFeature(cards, { ...prefs, enabled: false }, false), null);
  assert.equal(recommendFeature(cards, prefs, false, card => card.id === 'new-feats-hub').id, 'export-without-gaps');
  const patchedCards = listFeatures({ ...editor, version: '1.13.1' });
  const seen = { ...prefs, seen: ['new-feats-hub'] };
  assert.equal(recommendFeature(patchedCards, seen, false).id, 'export-without-gaps');
  assert.equal(recommendFeature(cards, { ...prefs, seen: ['new-feats-hub', 'export-without-gaps'] }, false), null);
  const archive = listFeatures(editor, features.map(card => ({ ...card, promoted: false })));
  assert.deepEqual(ids(archive), ids(cards));
  assert.equal(recommendFeature(archive, prefs, false), null);
});
