import assert from 'node:assert/strict';
import test from 'node:test';
import '../web/shared/maw-ui-locale.js';
import { loadNewFeatureStrings } from './helpers/feature-copy.mjs';

const { normalizePreference, resolvePreference, systemLocale, htmlLocale } = globalThis.MawUiLocale;

test('normalizes Chinese script and region without confusing Japanese with ASR settings', () => {
  for (const [input, expected] of [
    ['zh-Hans', 'zh'], ['zh-SG', 'zh'], ['zh-CN', 'zh'],
    ['zh-Hant', 'zh-TW'], ['zh-HK', 'zh-TW'], ['zh_MO', 'zh-TW'],
    ['zh-Hans-TW', 'zh'], ['zh-Hant-CN', 'zh-TW'],
    ['JA-JP', 'ja'], ['en-GB', 'en'], ['system', 'system'],
    ['fr-CA', null], ['en\nMAW_GUI_LANG=ja', null], [undefined, null],
  ]) assert.equal(normalizePreference(input), expected);
  assert.equal(htmlLocale('zh'), 'zh-CN');
  assert.equal(htmlLocale('zh-TW'), 'zh-TW');
});

test('follows the first supported system language without overwriting an explicit override', () => {
  assert.equal(systemLocale(['fr-FR', 'zh-Hant-HK', 'ja-JP']), 'zh-TW');
  assert.equal(systemLocale(['ja-JP', 'zh-CN']), 'ja');
  assert.equal(systemLocale(['ko-KR', 'fr-FR']), 'en');
  assert.equal(resolvePreference('ja', ['en-US']), 'ja');
  assert.equal(resolvePreference('zh', ['ja-JP']), 'zh');
  assert.equal(resolvePreference('system', ['ja-JP']), 'ja');
  assert.equal(resolvePreference('system', ['zh-TW']), 'zh-TW');
});

test('shared feature gallery has every message in all supported locales', async () => {
  const newFeatureStrings = await loadNewFeatureStrings();
  const source = newFeatureStrings('zh');
  for (const lang of ['zh-TW', 'ja', 'en']) {
    const catalog = newFeatureStrings(lang);
    assert.deepEqual(Object.keys(catalog).sort(), Object.keys(source).sort(), lang);
    for (const [key, entry] of Object.entries(source)) {
      const copy = catalog[key];
      assert.equal(typeof copy, typeof entry, key);
      assert.equal(Array.isArray(copy), Array.isArray(entry), key);
      if (typeof entry === 'function') assert.ok(copy(1, 3).includes('1'), key);
      if (typeof entry === 'string') assert.ok(copy.trim(), key);
      if (Array.isArray(entry)) assert.equal(copy.length, entry.length, key);
    }
  }
  assert.equal(newFeatureStrings('ja').pages, 'カードを選択');
});
