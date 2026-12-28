import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { compareVersions, features, featureReleaseSeries, releaseSeries, latestFeatures, listFeatures, recommendFeature, sameReleaseSeries } from '../web/shared/new-feats/registry.js';
import { compileFeatureCard, compileSources, readFeatureCardHeader } from '../scripts/build-shared.mjs';

const cardPath = (id, language) => `../web/shared/new-feats/cards/${language}/${id}.md`;
const loadCard = (id, language) => {
  const path = cardPath(id, language);
  return compileFeatureCard(readFileSync(new URL(path, import.meta.url), 'utf8'), path);
};

const editor = { surface: 'editor', version: 'v1.14.0', available: () => true };
const editorUpdates = [
  'subtitle-only-timeline', 'command-palette', 'subtitle-boundary-keys', 'restore-part-of-gap',
  'preview-safe-areas', 'multi-track-drag-preview', 'text-timing', 'preview-audio-track',
  'cue-format-shortcuts', 'overlay-cue-editing', 'marker-quick-edit',
  'split-trim-preview', 'merge-forge', 'notice-stack', 'editor-performance-report',
];
const launcherUpdates = [
  'transcript-comparison', 'sample-project', 'test-and-save-key',
  'local-prepare-plan', 'launcher-updates',
];
const prefs = { enabled: true, seen: [], recent: '' };
const ids = cards => cards.map(card => card.id);

test('registry has stable unique IDs and disjoint surfaces', () => {
  assert.equal(new Set(ids(features)).size, features.length);
  assert.deepEqual(ids(listFeatures(editor)), ['new-feats-hub', 'export-without-gaps', ...editorUpdates]);
  assert.deepEqual(ids(listFeatures({ ...editor, surface: 'launcher' })), ['launcher-new-feats-hub', ...launcherUpdates]);
  assert.deepEqual(listFeatures({ ...editor, available: () => false }), []);
});

test('archive version options collapse patches and prereleases, omit invalid metadata and sort numerically', () => {
  const cards = ['1.9.0', 'v1.10.2-beta.1+preview', '1.10.8', '2.0.0', '1.14.0-beta.1',
    null, 'dev', '1.13', '1.09.0'].map(sinceVersion => ({ sinceVersion }));
  assert.deepEqual(featureReleaseSeries(cards), ['2.0', '1.14', '1.10', '1.9']);
  assert.equal(releaseSeries(' v1.10.2-beta.1+preview '), '1.10');
  for (const v of [null, 'dev', '1.13', '1.09.0']) assert.equal(releaseSeries(v), null);
});

test('first public version and current capabilities independently gate the archive', () => {
  for (const version of ['v1.9.10', '1.12.100']) {
    assert.deepEqual(ids(listFeatures({ ...editor, version })), ['new-feats-hub']);
  }
  for (const version of ['v1.13.0-rc.1', 'v1.13.0', 'v1.13.1']) {
    assert.deepEqual(ids(listFeatures({ ...editor, version })), ['new-feats-hub', 'export-without-gaps']);
    assert.deepEqual(ids(listFeatures({ ...editor, surface: 'launcher', version })), ['launcher-new-feats-hub']);
  }
  assert.deepEqual(ids(listFeatures({ ...editor, version: 'dev', available: card => card.action !== 'locateGap' })),
    ['new-feats-hub', ...editorUpdates]);
  assert.equal(compareVersions('v1.13.0+dev', '1.13.0'), 0);
  assert.equal(compareVersions('1.13.0-beta.10', '1.13.0-beta.2'), 1);
  assert.equal(compareVersions('1.13.0-rc', '1.13.0'), -1);
});

test('prerelease runtimes expose only the matching final release and earlier stages', () => {
  const catalogue = [
    { id: 'older', surface: 'editor', sinceVersion: '1.13.9' },
    { id: 'beta1', surface: 'editor', sinceVersion: '1.14.0-beta.1' },
    { id: 'beta2', surface: 'editor', sinceVersion: '1.14.0-beta.2' },
    { id: 'rc1', surface: 'editor', sinceVersion: '1.14.0-rc.1' },
    { id: 'final', surface: 'editor', sinceVersion: '1.14.0' },
    { id: 'next-patch-pre', surface: 'editor', sinceVersion: '1.14.1-beta.1' },
    { id: 'next-patch', surface: 'editor', sinceVersion: '1.14.1' },
    { id: 'next-minor', surface: 'editor', sinceVersion: '1.15.0' },
    { id: 'next-major', surface: 'editor', sinceVersion: '2.0.0' },
  ];
  const visible = version => ids(listFeatures({ surface: 'editor', version, available: () => true }, catalogue));
  assert.deepEqual(visible('1.14.0-beta.1'), ['older', 'beta1', 'final']);
  assert.deepEqual(visible('1.14.0-rc.1'), ['older', 'beta1', 'beta2', 'rc1', 'final']);
  for (const version of ['1.14.0-beta1', '1.14.0-dev.1']) {
    assert.ok(visible(version).includes('final'), version);
    for (const id of ['next-patch-pre', 'next-patch', 'next-minor', 'next-major']) {
      assert.ok(!visible(version).includes(id), `${version}: ${id}`);
    }
  }
  assert.deepEqual(visible('1.14.1-beta.1'),
    ['older', 'beta1', 'beta2', 'rc1', 'final', 'next-patch-pre', 'next-patch']);
  assert.deepEqual(visible('1.14.0'), ['older', 'beta1', 'beta2', 'rc1', 'final']);
  assert.equal(compareVersions('1.14.0-beta.1', '1.14.0'), -1);
  assert.deepEqual(ids(latestFeatures(catalogue.filter(card => ['beta1', 'rc1', 'final'].includes(card.id)))),
    ['final', 'rc1', 'beta1']);
  // Retain the existing development/invalid-version fallback for this change.
  assert.equal(compareVersions('1.14.0beta1', '1.14.0'), null);
  assert.deepEqual(visible('1.14.0beta1'), ids(catalogue));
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
    'multi-track-drag-preview': 'trackDrag', 'text-timing': 'textTiming', 'editor-performance-report': 'performanceReport',
    'preview-audio-track': 'audioTrack', 'cue-format-shortcuts': 'format', 'overlay-cue-editing': 'overlay',
    'marker-quick-edit': 'marker', 'split-trim-preview': 'symbols', 'merge-forge': 'forge',
    'notice-stack': 'notices', 'transcript-comparison': 'compare', 'local-prepare-plan': 'prepare' };
  const actions = {
    'preview-safe-areas': 'safeAreaSettings', 'editor-performance-report': 'diagnosticsSettings',
    'text-timing': 'textTimingEntry', 'preview-audio-track': 'previewAudioEntry',
    'split-trim-preview': 'splitTrimSettings', 'merge-forge': 'mergeForgeSettings',
    'marker-quick-edit': 'markerEntry', 'overlay-cue-editing': 'overlayEntry',
    'transcript-comparison': 'comparisonEntry', 'sample-project': 'sampleEntry', 'test-and-save-key': 'keyEntry',
    'local-prepare-plan': 'localPlanEntry', 'launcher-updates': 'updateSettings',
  };
  for (const id of [...editorUpdates.slice(2), ...launcherUpdates]) {
    const card = features.find(item => item.id === id);
    assert.equal(card.sinceVersion, '1.14.0', id);
    assert.equal(card.action, actions[id], id);
    assert.equal(card.demo, demos[id], id);
    assert.equal(card.promoted, false, id);
    for (const language of ['zh-CN', 'en']) {
      const [title, paragraphs, actionLabel] = loadCard(id, language);
      assert.ok(title.trim(), id);
      assert.ok(paragraphs.length >= 2, id);
      const expectedLabel = !card.action ? undefined : card.action.endsWith('Settings')
        ? (language === 'zh-CN' ? '打开设置' : 'Open settings') : (language === 'zh-CN' ? '查看入口' : 'Show entry');
      assert.equal(actionLabel, expectedLabel, id);
    }
  }
});

test('the gallery resolves every registered card to its own Markdown in both locales', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const file = 'feature-copy-test.js';
  const { code } = await compileSources(root, [file], [
    { file, name: 'featureCopyTest', exportName: 'initFeatureCopyTest', kind: 'init' },
  ], () => `
    import { newFeatureStrings } from './shared/new-feats/copy.js';
    export function initFeatureCopyTest() { window.newFeatureStrings = newFeatureStrings; }
  `);
  const window = {};
  runInNewContext(code, { window });
  for (const card of features) {
    for (const language of ['zh-CN', 'en']) {
      const strings = window.newFeatureStrings(language === 'zh-CN' ? 'zh' : 'en');
      const expected = loadCard(card.id, language);
      assert.equal(JSON.stringify(strings[card.copy]), JSON.stringify(expected), `${card.id}/${language}`);
      const [, , action] = expected;
      assert.equal(Boolean(action), Boolean(card.action), `${card.id}/${language}`);
    }
  }
});

test('Chinese card headers mirror the registered surface and release version', () => {
  for (const { id, surface, sinceVersion } of features) {
    const source = cardPath(id, 'zh-CN');
    const localized = cardPath(id, 'en');
    const metadata = path => readFeatureCardHeader(readFileSync(new URL(path, import.meta.url), 'utf8'), path).fields;
    const header = metadata(source);
    assert.equal(header.surface, surface, source);
    assert.equal(header.sinceVersion, sinceVersion, source);
    const translatedHeader = metadata(localized);
    assert.equal(translatedHeader.surface, undefined, localized);
    assert.equal(translatedHeader.sinceVersion, undefined, localized);
  }
});

test('card Markdown compiles paragraphs, inline keys and lists without allowing HTML', () => {
  assert.deepEqual(compileFeatureCard(
    '---\naction: Open settings\n---\n\n# Find actions\n\n**Press** `Enter`\nThen choose an action.\n\n3. First\n4. Second',
    'example.md',
  ), ['Find actions', [
    [{ strong: 'Press' }, ' ', { kbd: 'Enter' }, { br: true }, 'Then choose an action.'],
    { list: [['First'], ['Second']], ordered: true, start: 3 },
  ], 'Open settings']);
  for (const markdown of ['# Empty\n\n', '# Unsafe\n\n<img src="x" onerror="alert(1)">',
    '# Link\n\n[Open](https://example.com)', '# Task\n\n- [ ] Not a card checklist']) {
    assert.throws(() => compileFeatureCard(markdown, 'example.md'), /example\.md:/);
  }
});

test('card Markdown renders quote paragraphs as separate notes', () => {
  assert.deepEqual(compileFeatureCard(
    '# Title\n\nMain text.\n\n> **Note**\n> Keep `Shift` held.\n>\n> Second paragraph.', 'example.md',
  ), ['Title', [
    ['Main text.'],
    { quote: [
      [{ strong: 'Note' }, { br: true }, 'Keep ', { kbd: 'Shift' }, ' held.'],
      ['Second paragraph.'],
    ] },
  ]]);
  assert.throws(() => compileFeatureCard('# Title\n\n> <img src="x">', 'example.md'), /blockquote must contain/);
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
