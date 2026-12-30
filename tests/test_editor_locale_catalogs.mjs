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

test('host diagnostics prefer structured IDs and keep unknown details literal', () => {
  const source = initModuleSource('shared/editor-i18n.js');
  for (const [language, catalog] of Object.entries(catalogs)) {
    const window = { navigator: { language } };
    vm.runInNewContext(source, { window });
    const { feedback } = window.MAWE_I18N;
    const name = '保存工程 {0} {mod} $&';
    const messageId = 'feedback.loaded.media.0';
    assert.equal(feedback({ messageId, args: [name], message: 'legacy' }),
      catalog[messageId].replace('{0}', () => name));
    assert.equal(feedback({ messageId: 'unknown', message: 'Device E42 / ' + name }), 'Device E42 / ' + name);
    assert.equal(feedback(new Error('Device E42')), 'Device E42');
    assert.equal(feedback({ code: 'ai_kind_unknown', messageId: 'editor.error.ai_kind_unknown',
      args: [name], error: 'legacy' }), catalog['editor.error.ai_kind_unknown'].replace('{0}', () => name));
    assert.equal(feedback({ messageId: 'unknown', error: 'Device E42' }), 'Device E42');
    assert.equal(feedback({ ok: false }), '');
    for (const id of ['editor.save.m4a', 'editor.save.path', 'editor.save.legacy']) {
      const text = feedback({ code: 'invalid_project', messageId: id, error: 'legacy' });
      assert.equal(text, catalog[id]);
      assert.notEqual(text, catalog['system.invalid']);
    }
    assert.equal(feedback({ messageId: 'editor.save.validation', args: [name] }),
      catalog['editor.save.validation'].replace('{0}', () => name));
    assert.equal(feedback({ messageId: 'system.auth', error: 'private provider response' }), catalog['system.auth']);
    assert.equal(feedback({ messageId: 'editor.error.dynamic_export', causeId: 'system.space',
      args: ['foreign diagnostic'] }), catalog['editor.error.dynamic_export'].replace('{0}', catalog['system.space']));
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
    if (/\bMAWE_I18N\??\.(translateText|formatText)\b/.test(source)) {
      issues.push(file + ': use a catalog ID for UI copy');
    }
    for (const [, id] of source.matchAll(/messageId:\s*'([^']+)'/g)) {
      if (!Object.hasOwn(catalogs.zh, id)) issues.push(file + ': unknown diagnostic ' + id);
    }
    if (file.endsWith('editor-command-defs.js') || file.endsWith('editor-cue-commands.js')) {
      for (const [, id] of source.matchAll(/'(ui\.[\w.-]+)'/g)) {
        if (!Object.hasOwn(catalogs.zh, id)) issues.push(file + ': unknown command label ' + id);
      }
    }
    if (/MAWE_I18N\??\.language\s*[!=]==?\s*['"]en['"]/.test(source)) {
      issues.push(file + ': use catalog entries for localized copy');
    }
    const check = node => {
      if (node?.type === 'Literal' && /\p{Script=Han}/u.test(node.value)) {
        issues.push(file + ':' + node.loc.start.line + ' use a locale ID for ' + node.value);
      }
    };
    simple(parse(source, { sourceType: 'module', ecmaVersion: 'latest', locations: true }), {
      CallExpression({ callee, arguments: args }) {
        const name = source.slice(callee.start, callee.end).replaceAll('?.', '.').replace(/\.$/, '');
        if (['t', 'text', 'local', 'bilingual', 'localizedWaveformMessage', 'ui', 'timelineUiText', 'speakerUi'].includes(name)
          && /\p{Script=Han}/u.test(args[0]?.value ?? '') && /[A-Za-z]/.test(args[1]?.value ?? '')) {
          issues.push(file + ':' + callee.loc.start.line + ' inline bilingual copy');
        }
        const offset = name === 'editorMessage' ? 1 : 0;
        if (name === 'MAWE_I18N.t' || (name === 'editorMessage' && args[1]?.type === 'Literal')
          || (name === 'localizedWaveformMessage' && args[0]?.type === 'Literal')
          || (name === 't' && file.endsWith('editor-wiring-ass-transfer.js'))) {
          const id = args[offset]?.value;
          if (!Object.hasOwn(catalogs.zh, id)) issues.push(file + ': unknown ID ' + id);
          else for (const slot of tokens(catalogs.zh[id])) {
            if (/^\d+$/.test(slot) && Number(slot) >= args.length - offset - 1) issues.push(file + ': missing slot ' + slot + ' in ' + id);
          }
        }
        if (/^(MaweHint\.flashHint|editorDialogs\.(alert|prompt|confirm)|MAWE_I18N\.feedback|tr|translate)$/.test(name)) check(args[0]);
        if (callee.property?.name === 'setAttribute' && ['title', 'aria-label', 'data-title', 'placeholder'].includes(args[0]?.value)) check(args[1]);
      },
      AssignmentExpression({ left, right }) {
        if (['textContent', 'innerText', 'title', 'placeholder'].includes(left.property?.name)) check(right);
      },
    });
  }
  assert.deepEqual(issues, []);
});
