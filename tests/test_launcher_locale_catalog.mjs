import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const files = ['i18n/launcher-strings', 'boot/launcher-state', 'i18n/launcher-zh-TW', 'i18n/launcher-ja'];
const src = files.map(f => readFileSync(new URL('../web/launcher/' + f + '.js', import.meta.url), 'utf8')).join('\n');
const { STRINGS, ERROR_TEXT } = vm.runInNewContext(src + '\n;({ STRINGS, ERROR_TEXT });');
const slots = text => [...text.matchAll(/\{(\w+)\}/g)].map(x => x[1]).sort();

test('Launcher template and new feature prompts reference registered translation keys', () => {
  const template = readFileSync(new URL('../web/launcher/index.html', import.meta.url), 'utf8');
  const prompts = readFileSync(new URL('../web/launcher/boot/launcher-new-features.js', import.meta.url), 'utf8');
  for (const [, id] of template.matchAll(/\bdata-i18n(?:-title|-placeholder|-aria-label)?="([^"]+)"/g)) {
    assert.ok(Object.hasOwn(STRINGS.zh, id), id);
  }
  for (const [, id] of prompts.matchAll(/\bt\(['"]([^'"]+)['"]/g)) {
    assert.ok(Object.hasOwn(STRINGS.zh, id), id);
  }
});

test('all Launcher locales cover every primary UI key with identical parameter names', () => {
  const ids = Object.keys(STRINGS.zh);
  assert.deepEqual(Object.keys(STRINGS.ja).sort(), Object.keys(STRINGS['zh-TW']).sort());
  assert.deepEqual(Object.keys(STRINGS.en).sort(), [...ids].sort());
  for (const id of ids) for (const locale of ['en', 'zh-TW', 'ja']) {
    const value = STRINGS[locale][id];
    assert.equal(typeof value, 'string', locale + ':' + id);
    assert.ok(!STRINGS.zh[id] || value.trim() || !STRINGS.zh[id].trim(), locale + ':' + id);
    assert.deepEqual(slots(value), slots(STRINGS.zh[id]), locale + ':' + id);
  }
});

test('all registered Launcher errors have translated text and preserve literal diagnostic detail slots', () => {
  for (const [code, entry] of Object.entries(ERROR_TEXT.en)) for (const lang of ['zh-TW', 'ja']) {
    const key = 'err.' + code;
    assert.ok(STRINGS[lang][key]?.trim(), lang + ':' + key);
    if (code === 'match_too_low') assert.deepEqual(slots(STRINGS[lang][key]), ['minimum', 'rate']);
    else if (typeof entry === 'function' && entry('{detail}', {}).includes('{detail}')) {
      assert.deepEqual(slots(STRINGS[lang][key + '.detail']), ['detail'], lang + ':' + key);
    }
  }
});
