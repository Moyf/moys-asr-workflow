import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, features, latestFeatures, listFeatures, recommendFeature, sameReleaseSeries } from '../web/shared/new-feats/registry.js';
import { newFeatureStrings } from '../web/shared/new-feats/copy.js';

const editor = { surface: 'editor', version: 'v1.14.0', available: () => true };
const editorUpdates = [
  'subtitle-only-timeline', 'command-palette', 'subtitle-boundary-keys', 'restore-part-of-gap',
  'preview-safe-areas', 'multi-track-drag-preview', 'editor-performance-report',
];
const prefs = { enabled: true, seen: [], recent: '' };
const ids = cards => cards.map(card => card.id);

test('registry has stable unique IDs and disjoint surfaces', () => {
  assert.equal(new Set(ids(features)).size, features.length);
  assert.deepEqual(ids(listFeatures(editor)), ['new-feats-hub', 'export-without-gaps', ...editorUpdates]);
  assert.deepEqual(ids(listFeatures({ ...editor, surface: 'launcher' })), ['launcher-new-feats-hub', 'transcript-comparison']);
  assert.deepEqual(listFeatures({ ...editor, available: () => false }), []);
});

test('first public version and current capabilities independently gate the archive', () => {
  for (const version of ['v1.9.10', '1.12.100', 'v1.13.0-rc.1']) {
    assert.deepEqual(ids(listFeatures({ ...editor, version })), ['new-feats-hub']);
  }
  for (const version of ['v1.13.0', 'v1.13.1', 'v1.14.0-rc.1']) {
    assert.deepEqual(ids(listFeatures({ ...editor, version })), ['new-feats-hub', 'export-without-gaps']);
    assert.deepEqual(ids(listFeatures({ ...editor, surface: 'launcher', version })), ['launcher-new-feats-hub']);
  }
  assert.deepEqual(ids(listFeatures({ ...editor, version: 'dev', available: card => card.action !== 'addGap' })),
    ['new-feats-hub', ...editorUpdates]);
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
  const patchedCards = listFeatures({ ...editor, version: '1.14.1' });
  const seen = { ...prefs, seen: ['new-feats-hub'] };
  assert.equal(recommendFeature(patchedCards, seen, false).id, 'export-without-gaps');
  assert.equal(recommendFeature(cards, { ...prefs, seen: ['new-feats-hub', 'export-without-gaps'] }, false), null);
  const archive = listFeatures(editor, features.map(card => ({ ...card, promoted: false })));
  assert.deepEqual(ids(archive), ids(cards));
  assert.equal(recommendFeature(archive, prefs, false), null);
});

test('latest playback uses numeric release order and keeps catalog ties', () => {
  const cards = [
    { id: 'undated', sinceVersion: null },
    { id: 'older', sinceVersion: '1.9.0' },
    { id: 'first-tie', sinceVersion: '1.14.0' },
    { id: 'second-tie', sinceVersion: '1.14.0' },
    { id: 'rc', sinceVersion: '1.14.0-rc.2' },
    { id: 'newest', sinceVersion: '1.14.1' },
  ];
  assert.deepEqual(ids(latestFeatures(cards)), ['newest', 'first-tie', 'second-tie', 'rc', 'older']);
  assert.deepEqual(ids(latestFeatures(cards.slice(0, 2))), ['older', 'undated']);
  assert.equal(cards[0].id, 'undated');
});

test('newer cards have localized copy and only setting cards open settings', () => {
  const demos = { 'subtitle-boundary-keys': 'boundaryKeys', 'restore-part-of-gap': 'restoreGap', 'preview-safe-areas': 'safeAreas',
    'multi-track-drag-preview': 'trackDrag', 'editor-performance-report': 'performanceReport' };
  const actions = { 'preview-safe-areas': 'safeAreaSettings', 'editor-performance-report': 'diagnosticsSettings' };
  for (const id of [...editorUpdates.slice(2), 'transcript-comparison']) {
    const card = features.find(item => item.id === id);
    assert.equal(card.sinceVersion, '1.14.0', id);
    assert.equal(card.action, actions[id], id);
    assert.equal(card.demo, demos[id], id);
    assert.equal(card.promoted, false, id);
    for (const language of ['zh', 'en']) {
      const [title, paragraphs, actionLabel] = newFeatureStrings(language)[card.copy];
      assert.ok(title.trim(), id);
      assert.ok(paragraphs.length >= 2, id);
      const expectedLabel = card.action ? (language === 'zh' ? '打开设置' : 'Open settings') : undefined;
      assert.equal(actionLabel, expectedLabel, id);
    }
  }
});

test('the current release series ignores patch, prerelease, and build metadata', () => {
  for (const version of ['1.14.2', 'v1.14.0-rc.2', '1.14.9+dev']) {
    assert.equal(sameReleaseSeries('1.14.0', version), true);
  }
  for (const version of ['1.13.14', '2.14.0', undefined, 'dev']) {
    assert.equal(sameReleaseSeries('1.14.0', version), false);
  }
  assert.equal(sameReleaseSeries(null, '1.14.0'), false);
});
