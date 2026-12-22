import assert from 'node:assert/strict';
import test from 'node:test';
import '../web/shared/maw-ui-locale.js';
import { newFeatureStrings } from '../web/shared/new-feats/copy.js';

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

test('shared feature gallery has every message in all supported locales', () => {
  const zh = newFeatureStrings('zh');
  for (const locale of ['zh-TW', 'ja', 'en']) {
    const catalog = newFeatureStrings(locale);
    assert.deepEqual(Object.keys(catalog), Object.keys(zh));
    for (const [id, value] of Object.entries(catalog)) {
      assert.equal(Array.isArray(value), Array.isArray(zh[id]), id);
      if (Array.isArray(value)) assert.equal(value.length, zh[id].length, id);
      assert.ok([value].flat().every((text) => typeof text === 'string' && text.trim()), id);
    }
  }
  assert.equal(newFeatureStrings('ja').browse, 'カードを見る');
});
