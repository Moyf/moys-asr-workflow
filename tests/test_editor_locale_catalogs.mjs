import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const catalogs = Object.fromEntries(['zh', 'zh-TW', 'ja', 'en'].map(locale => [
  locale, JSON.parse(readFileSync(new URL('../web/shared/locales/editor/' + locale + '.json', import.meta.url))),
]));
// {{文字}}/{{text}} are real examples of MAW subtitle syntax, not variables.
const tokens = value => [...value.matchAll(/(?<!\{)\{([A-Za-z]\w*|\d+)\}(?!\})/g)].map(match => match[1]).sort();

test('each Editor catalog has identical stable IDs, nonempty copy and all interpolation slots', () => {
  for (const [locale, entries] of Object.entries(catalogs)) {
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(catalogs.zh).sort(), locale);
    for (const [id, value] of Object.entries(entries)) {
      assert.ok(value.trim(), locale + ':' + id);
      assert.deepEqual(tokens(value), tokens(catalogs.zh[id]), locale + ':' + id);
    }
  }
});

test('translated onboarding and subtitle-format help retain their actionable syntax', () => {
  for (const [locale, entries] of Object.entries(catalogs)) {
    const help = entries['ui.use.text.for.sentence.fade.in.and.fade.out'];
    for (const marker of ['>>','<<','!!','{{','}}','++']) assert.ok(help.includes(marker), locale + ': ' + marker);
    const hook = entries['ui.while.editing.subtitles.you.can.also.split.directly.with'];
    assert.equal(hook.split('{settingsButton}').length, 2, locale);
  }
});
