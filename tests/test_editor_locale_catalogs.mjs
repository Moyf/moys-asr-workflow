import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import vm from 'node:vm';
import { parse } from 'acorn';
import { simple } from 'acorn-walk';
import { initModuleSource } from './helpers/init-module-source.mjs';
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

test('Editor messages resolve by ID even when Chinese copy changes and slots stay literal', () => {
  const id = 'ui.import.media.before.auditioning';
  const source = initModuleSource('shared/editor-i18n.js')
    .replace(JSON.stringify(catalogs.zh[id]), JSON.stringify('试听前导入媒体。'));
  for (const [language, catalog] of Object.entries(catalogs)) {
    const context = { window: { navigator: { language } } };
    vm.runInNewContext(source, context);
    const { t } = context.window.MAWE_I18N;
    assert.equal(t(id), language === 'zh' ? '试听前导入媒体。' : catalog[id]);
    const label = '保存工程 {mod} {1} $&';
    assert.equal(t('ui.speaker.manager.name', label), catalog['ui.speaker.manager.name'].replace('{0}', () => label));
  }
});

test('Editor template and direct UI calls use registered IDs', () => {
  const template = readFileSync(new URL('../web/editor-template.html', import.meta.url), 'utf8');
  const issues = [];
  for (const [, ids] of template.matchAll(/\bdata-i18n(?:-title|-placeholder|-aria-label)?="([^"]*)"/g)) {
    for (const id of ids.split(' ')) {
      if (id !== '-' && !Object.hasOwn(catalogs.zh, id)) issues.push('editor-template.html: ' + id);
    }
  }
  assert.doesNotMatch(template, /data-agent-(en|zh)=/);
  // Check simple labels only. Mixed content can include dynamic values or examples.
  for (const [, tag, attributes, label] of template.matchAll(/<(button|option|label|h[1-6]|summary)\b([^<>]*)>([^<>]*\p{Script=Han}[^<>]*)<\/\1>/gu)) {
    if (!/\bdata-i18n=/.test(attributes)) issues.push(tag + ': missing ID for ' + label.trim());
  }
  const root = fileURLToPath(new URL('../web/editor/', import.meta.url));
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.m?js$/.test(file) || file.endsWith('-bundle.js')) continue;
    const source = readFileSync(join(root, file), 'utf8');
    const check = node => {
      if (node?.type === 'Literal' && /\p{Script=Han}/u.test(node.value)) {
        issues.push(file + ':' + node.loc.start.line + ' use a locale ID for ' + node.value);
      }
    };
    simple(parse(source, { sourceType: 'module', ecmaVersion: 'latest', locations: true }), {
      CallExpression({ callee, arguments: args }) {
        const name = source.slice(callee.start, callee.end).replaceAll('?.', '.').replace(/\.$/, '');
        if (name === 'MAWE_I18N.t') {
          const id = args[0]?.value;
          if (!Object.hasOwn(catalogs.zh, id)) issues.push(file + ': unknown ID ' + id);
          else for (const slot of tokens(catalogs.zh[id])) {
            if (/^\d+$/.test(slot) && Number(slot) >= args.length - 1) issues.push(file + ': missing slot ' + slot + ' in ' + id);
          }
        }
        if (/^(MaweHint\.flashHint|editorDialogs\.(alert|prompt|confirm)|MAWE_I18N\.(translateText|formatText)|tr|translate)$/.test(name)) check(args[0]);
        if (callee.property?.name === 'setAttribute' && ['title', 'aria-label', 'data-title', 'placeholder'].includes(args[0]?.value)) check(args[1]);
      },
      AssignmentExpression({ left, right }) {
        if (['textContent', 'innerText', 'title', 'placeholder'].includes(left.property?.name)) check(right);
      },
    });
  }
  assert.deepEqual(issues, []);
});
