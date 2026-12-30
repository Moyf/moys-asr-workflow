import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fixtureMessages } from './helpers/fixture-messages.mjs';
import { createEditorAiOperations } from '../web/editor/ai/editor-ai-operations.js';
import { createAiBatchController } from '../web/editor/ai/editor-ai-batch.js';
import { changeCut } from '../web/editor/ai/editor-ai-local-plan.js';
import { initMaweMultiSubtitleCore } from '../web/editor/state/editor-multi-subtitle-core.js';
import { initEditorUtils } from '../web/shared/editor-utils.js';
import { planAiGap } from '../web/editor/ai/editor-ai-gap.js';
import { createUtilsModule } from '../web/shared/utils/timed-text-core.js';
import { runtimeProject } from './helpers/runtime-project.mjs';

const source = ['editor-ai-manuscript', 'editor-ai-review']
  .map(name => readFileSync(new URL(`../web/editor/ai/${name}.js`, import.meta.url), 'utf8')).join('\n');

// Minimal DOM for synchronous review state transitions. Real layout, browser
// focus and media rendering are covered separately by editor integration.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.classList = { add: name => { this.className += ' ' + name; } };
  }
  closest() { return null; }
  removeAttribute(name) { delete this[name]; }
  scrollIntoView() {}
  get childNodes() { return this.children; }
  get isConnected() { return this.tag === 'body' || Boolean(this.parent?.isConnected); }
  append(...nodes) {
    for (const child of nodes) { child.remove(); child.parent = this; this.children.push(child); }
  }
  prepend(child) { child.remove(); child.parent = this; this.children.unshift(child); }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.append(...nodes);
  }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this['on' + name] = fn; }
  removeEventListener(name) { delete this['on' + name]; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { this.focused = true; }
  click() { this.onclick(); }
  find(tag) {
    return [...(this.tag === tag ? [this] : []), ...this.children.flatMap(child => child.find(tag))];
  }
  querySelector() { return this.find('button').find(el => el['aria-pressed'] === 'true'); }
}

function fixture() {
  const body = new Element('body');
  const document = Object.assign(new Element('document'), {
    body, createElement: tag => new Element(tag), getElementById: () => null,
  });
  const context = vm.createContext({
    document, MAWE_I18N: fixtureMessages('en'), AsrEditorUtils: {}, URL,
    MaweAiPreview: { hasPending: () => false },
    reviewTools: { visible: () => true, risk: () => '', attach() {} },
    MaweMediaPlayback: { seekMediaTo: seconds => { context.seek = seconds; return true; } },
    captureCue: () => ({ role: 'main', cue: { text: '<cue>' } }),
    readCurrentCue: () => ({ cue: { text: '<cue>' } }),
    MaweSettings: { EDITOR_SETTINGS: {} },
    planAiGap: () => ({ range: { start: 1200, end: 2400 } }),
    MaweAppearance: { getSubtitleAppearance: () => ({ color_style: 'text' }) },
    resolveAssetPreview: () => 'https://elsewhere.invalid/stickers/a.png',
    location: new URL('http://127.0.0.1:1000/'),
  });
  vm.runInContext(source.replace(/^import .*;$/gm, '').replace(/^export /gm, ''), context);
  const row = (id, status, action = 'replace_text') => ({
    id, status, op: { id, action, target: { track_id: 'main', segment_id: id }, text: 'after',
      ...(action === 'bind_sticker' ? { assetId: 'asset-' + id } : {}) }, before: 'before', after: 'after',
    reason: '', start: 1234, checked: true,
  });
  const calls = [];
  const config = {
    batchId: 'batch', label: '<img onerror=alert(1)>', source: 'external',
    rows: [row('a', 'ok'), row('b', 'warning', 'add_marker'), row('c', 'conflict'), row('d', 'invalid')],
    refresh: rows => rows, apply: (...args) => { calls.push(args); return true; },
    cancel: () => calls.push('cancel'),
  };
  const click = text => {
    const target = body.find('button').find(el => el.textContent === text);
    assert.ok(target && !target.disabled, text);
    target.onclick();
  };
  return { body, config, context, click, calls, row };
}

test('AI review keeps separated corrections local and grapheme clusters intact', () => {
  const { buildAiTextDiff } = createUtilsModule({});
  const before = '呃，给他吧，来查看PR。', after = '呃，给它吧，来查看 PR。';
  const diff = buildAiTextDiff(before, after);
  assert.deepEqual(diff.inline.filter(p => p.kind !== 'equal').map(p => p.text), ['他', '它', ' ']);
  assert.equal(diff.before.map(p => p.text).join(''), before);
  assert.equal(diff.after.map(p => p.text).join(''), after);
  const emoji = buildAiTextDiff('👩‍💻开工', '👩‍🎨开工！');
  assert.deepEqual(emoji.inline.map(p => p.text), ['👩‍💻', '👩‍🎨', '开工', '！']);
});

test('default bold manuscript marks only newly emphasized occurrences and falls back losslessly', () => {
  const { context } = fixture();
  context.AsrEditorUtils = createUtilsModule({});
  function painted(before, after, extra = {}) {
    const line = new Element('span');
    context.paintAiChanges(line, { before, after, source: before, editable: true, formatPreset: 'ai-bold',
      conflict: false, ...extra });
    return line;
  }
  for (const [before, after, plain, emphasis] of [
    ['清晨的鸟鸣', '清晨的**鸟鸣**', '清晨的鸟鸣', [['鸟鸣', 'aim-bold-new']]],
    ['**风声**和清晨的鸟鸣', '**风声**和**清晨的鸟鸣**', '风声和清晨的鸟鸣',
      [['风声', ''], ['清晨的鸟鸣', 'aim-bold-new']]],
    ['鸟鸣、**鸟鸣**、鸟鸣', '**鸟鸣**、**鸟鸣**、**鸟鸣**', '鸟鸣、鸟鸣、鸟鸣',
      [['鸟鸣', 'aim-bold-new'], ['鸟鸣', ''], ['鸟鸣', 'aim-bold-new']]],
    ['听<img>和🍃', '听**<img>**和**🍃**', '听<img>和🍃', [['<img>', 'aim-bold-new'], ['🍃', 'aim-bold-new']]],
  ]) {
    const line = painted(before, after);
    assert.equal(line.children.map(node => node.textContent).join(''), plain);
    assert.deepEqual(line.find('strong').map(node => [node.textContent, node.className]), emphasis);
    assert.equal(line.find('del').length + line.find('ins').length + line.find('img').length, 0);
  }

  for (const [before, after, extra] of [
    ['鸟鸣', '**鸟叫**'], ['风声', '**风声'], ['风声', '****风声**'],
    ['**鸟鸣**和鸟鸣', '鸟鸣**和****鸟鸣**'], ['2*3 和鸟鸣', '2*3 和**鸟鸣**'],
    ['e\u0301cho', '**e**\u0301cho'], ['鸟鸣', '**鸟鸣**', { formatPreset: null }],
    ['鸟鸣', '**鸟鸣**', { op: { action: 'replace_text' } }], ['鸟鸣', '**鸟鸣**', { conflict: true }],
    ['鸟鸣', '**鸟鸣**', { formatPreset: 'ai-emoji' }], ['鸟鸣', '**鸟鸣**', { source: '其他' }],
  ]) {
    const line = painted(before, after, extra);
    assert.equal(line.find('strong').length, 0);
    const without = tag => line.children.filter(node => node.tag !== tag).map(node => node.textContent).join('');
    assert.equal(without('del'), after);
    assert.equal(without('ins'), before);
  }
});

test('manuscript distinguishes same-second targets, redacts unauthorized rows and keeps repairable blanks', () => {
  const { body, config, context, click, row, calls } = fixture();
  context.AsrEditorUtils = createUtilsModule({});
  const cue = (id, role, track) => {
    const item = row(id, role ? 'ok' : 'conflict');
    item.trackRole = role;
    item.op.target.track_id = track;
    return item;
  };
  config.rows = [cue('main', 'main', 'm'), cue('a', 'secondary', '<fr>'),
    { ...cue('b', 'secondary', 'de'), start: 1456 }, cue('o', 'overlay', 'notes'),
    { ...cue('secret', undefined, 'hidden'), reason: 'not_authorized', before: '', after: '' }];
  config.refresh = rows => rows.map(item => item.id !== 'main' ? item : item.after.trim()
    ? { ...item, status: 'ok', reason: '' }
    : { ...item, status: 'invalid', reason: 'invalid_value', before: '' });
  context.showAiReview(config);
  click('Manuscript');
  const labels = cls => body.find('span').filter(el => el.className === cls).map(el => el.textContent);
  assert.deepEqual(labels('aim-role'), ['Main track', 'Secondary track', 'Overlay track', 'Secondary track']);
  assert.deepEqual(body.find('bdi').map(el => el.textContent), ['<fr>', 'a', 'de', 'b']);
  const editor = () => body.find('textarea')[0];
  editor().value = ' ';
  editor().oninput();
  click('Review later');
  click('Review AI suggestions · 5');
  assert.equal(editor().value, ' ');
  assert.equal(editor().readOnly, false);
  assert.ok(body.find('del').some(el => el.textContent === 'before'));
  editor().value = 'repaired';
  editor().oninput();
  click('Refresh');
  click('Select');
  assert.equal(calls.length, 0);
  click('Apply 4 selected');
  assert.equal(calls[0][0][0].after, 'repaired');
  assert.equal(calls[0][0].length, 4);
});

test('an empty refreshed manuscript has no editable stale row', () => {
  const { body, config, context, click, row } = fixture();
  context.AsrEditorUtils = createUtilsModule({});
  config.rows = [{ ...row('a', 'ok'), trackRole: 'main' }];
  config.refresh = () => [];
  context.showAiReview(config);
  click('Manuscript');
  click('Refresh');
  assert.equal(body.find('textarea').length, 0);
  assert.ok(body.find('p').some(el => el.textContent === 'No suggestions to show.'));
  assert.ok(body.find('button').find(el => el.className === 'air-primary').disabled);
});

test('deferred review lives in the utility toolbar, leaving the existing task tray untouched', () => {
  const { body, config, context, click } = fixture();
  const group = new Element('span'), palette = new Element('button');
  const tray = new Element('div'), original = new Element('button');
  group.append(palette);
  tray.append(original);
  body.append(group, tray);
  original.parentElement = tray;
  context.document.getElementById = id => id === 'ai-preview-entry' ? original : null;
  context.document.querySelector = selector => selector === '.main-toolbar .toolbar-utility-group' ? group : null;
  assert.ok(context.showAiReview(config));
  click('Review later');
  const entry = group.find('button').find(el => el.className === 'air-entry');
  assert.ok(entry && !entry.hidden);
  assert.equal(entry.textContent, 'Review AI suggestions · 4');
  assert.equal(entry['aria-haspopup'], 'dialog');
  assert.deepEqual(tray.children, [original]);
  entry.click();
  assert.ok(entry.hidden && body.find('dialog')[0].open);
  click('00:00:01.234');
  assert.equal(entry.hidden, false);
  context.MAWE_I18N.language = 'zh';
  context.document['onmawe:languagechange']();
  assert.equal(entry.textContent, '查看 AI 建议 · 4');
  context.closeAiReview(config.batchId);
  assert.deepEqual(group.children, [palette]);
  assert.deepEqual(tray.children, [original]);
});

test('without the main toolbar the review remains accessible through the task tray', () => {
  const { body, config, context, click } = fixture();
  const tray = new Element('div');
  body.append(tray);
  context.document.querySelector = () => null;
  context.document.getElementById = id => id === 'ai-preview-entry' ? { parentElement: tray } : null;
  assert.ok(context.showAiReview(config));
  click('Review later');
  assert.equal(tray.find('button')[0].hidden, false);
  click('Review AI suggestions · 4');
  click('Discard all');
  assert.equal(tray.children.length, 0);
});

test('authorization loss during reopen stops rendering before a detached dialog can open', () => {
  for (const replace of [false, true]) {
    const { body, config, context, click, calls } = fixture();
    let checks = 0;
    config.refresh = () => {
      checks++;
      context.closeAiReview(config.batchId);
      if (replace) assert.ok(context.showAiReview({ ...config, batchId: 'next', label: 'Next' }));
      return [];
    };
    assert.ok(context.showAiReview(config));
    const old = body.find('dialog')[0];
    click('Review later');
    const entry = body.find('button').find(el => el.className === 'air-entry');
    const list = old.find('div').find(el => el.className === 'air-list');
    let renders = 0;
    list.replaceChildren = old.replaceChildren = () => { renders++; };
    old.showModal = () => assert.fail('showModal after cancellation');
    entry.click();
    entry.click();
    assert.equal(renders, 0);
    assert.equal(checks, 1);
    assert.equal(old.isConnected, false);
    assert.equal(context.hasAiReview(), replace);
    assert.equal(body.find('dialog').length, Number(replace));
    if (replace) assert.ok(body.find('dialog')[0].open);
    assert.deepEqual(calls, []);
  }
});

test('review switches catalogs and preserves literal placeholders in subtitle text', () => {
  const { context } = fixture();
  const after = '{0}{mod}$&';
  for (const [locale, reason, expected] of [
    ['zh', '素材不可用', '跳过「{0}{mod}$&」'],
    ['zh-TW', '素材無法使用', '跳過「{0}{mod}$&」'],
    ['ja', '素材を利用できません', '「{0}{mod}$&」をスキップ'],
    ['en', 'Asset unavailable', 'Skip “{0}{mod}$&”'],
  ]) {
    context.MAWE_I18N.language = locale;
    assert.equal(context.aiReviewReason('asset_unavailable'), reason);
    assert.equal(context.aiRecordDescription({ after }, 'add_gap'), ' ·  · ' + expected);
  }
});

test('review explains known reasons in both languages and hides unknown codes without rewriting them', () => {
  for (const language of ['zh', 'en']) {
    const { body, config, context, row, click, calls } = fixture();
    const codes = ['target_changed', 'gap_unicode_boundary_unavailable', 'gap_disabled_cue',
      'invalid_color', 'invalid_target', 'invalid_gap_request', 'invalid_gap_text', 'unsupported_action', 'future_reason'];
    context.MAWE_I18N.language = language;
    config.rows = codes.map(reason => ({ ...row(reason, 'conflict'), reason }));
    config.rows.push(row('ready', 'ok'));
    config.refresh = rows => {
      assert.deepEqual(Array.from(rows.slice(0, -1), item => item.reason), codes);
      return rows;
    };
    context.showAiReview(config);
    const messages = body.find('div').filter(el => el.className === 'air-reason').map(el => el.textContent);
    assert.equal(messages.length, codes.length);
    assert.equal(new Set(messages).size, codes.length);
    for (const message of messages) {
      assert.doesNotMatch(message, /_/);
      assert.match(message, language === 'zh' ? /[\u4e00-\u9fff]/ : /[A-Za-z]/);
    }
    click(language === 'zh' ? '应用已选 1 项' : 'Apply 1 selected');
    assert.equal(calls[0][0][0].id, 'ready');
  }
});

test('record and review reason text follows the current language and keeps unknown codes private', () => {
  const { context } = fixture();
  for (const [lang, asset, gap, unknown] of [
    ['zh', '素材不可用', '无法检查字符边界', '无法确认此建议，请重新检查'],
    ['en', 'Asset unavailable', 'Unable to check character boundaries', 'Could not verify this suggestion. Check again.'],
  ]) {
    context.MAWE_I18N.language = lang;
    assert.equal(context.aiReviewReason('asset_unavailable'), asset);
    assert.equal(context.aiReviewReason('gap_unicode_boundary_unavailable'), gap);
    assert.equal(context.aiReviewReason('future_reason'), unknown);
    assert.equal(context.aiReviewReason('not_selected'), lang === 'zh' ? '未勾选' : 'Not selected');
    const denied = context.aiReviewReason('not_authorized');
    assert.equal(denied, lang === 'zh' ? '未授权或快照已失效。若已授权，请重新读取或重发任务。' : 'Not authorized or the snapshot is no longer valid. If already authorized, refresh the context or resend the task.');
    assert.doesNotMatch(denied, /track|segment|轨道|字幕 ID/i);
    assert.equal(context.aiReviewReason('busy'), lang === 'zh' ? '编辑或核对正在进行' : 'Editing or review is in progress');
    assert.equal(context.aiReviewLabel('AI 编辑', 'external'), lang === 'zh' ? 'AI 编辑' : 'AI edit');
    assert.equal(context.aiReviewLabel('用户标签', 'internal'), '用户标签');
    const detail = { start: 2500, end: 3000, before: '甲乙丙', after: '乙' };
    assert.equal(context.aiRecordDescription(detail, 'add_gap'), lang === 'zh' ? ' · 2.500–3.000s · 甲乙丙 · 跳过「乙」' : ' · 2.500–3.000s · 甲乙丙 · Skip “乙”');
    assert.doesNotMatch(context.aiRecordDescription({ ...detail, end: null }, 'add_gap'), /2\.500/);
    assert.match(context.aiRecordDescription(detail, 'replace_text'), /甲乙丙 → 乙/);
    assert.doesNotMatch(context.aiRecordDescription(detail, 'add_marker'), /→/);
  }
});

test('mutual exclusion, safe defaults, per-warning opt-in and retained edits', () => {
  const { body, config, context, click, calls } = fixture();
  context.MaweAiPreview.hasPending = () => true;
  assert.equal(context.showAiReview(config), false);
  context.MaweAiPreview.hasPending = () => false;
  assert.equal(context.showAiReview(config), true);
  assert.equal(context.showAiReview(config), false);
  assert.equal(body.find('img').length, 0);
  const [all, ready, warning, conflict, invalid] = body.find('input');
  assert.ok(ready.checked && !warning.checked && conflict.disabled && invalid.disabled);
  warning.checked = true;
  warning.onchange();
  all.checked = false;
  all.onchange();
  assert.equal(body.find('input')[2].checked, true);
  const edit = body.find('textarea')[0];
  edit.value = '<script>draft</script>';
  edit.oninput();
  click('00:00:01.234');
  assert.equal(context.seek, 1.234);
  assert.equal(context.hasAiReview(), true);
  click('Review AI suggestions · 4');
  assert.equal(body.find('textarea')[0].value, edit.value);
  click('Text · 3');
  const select = body.find('input')[0];
  select.checked = true;
  select.onchange();
  click('Apply 2 selected');
  assert.equal(calls[0][0][0].after, edit.value);
  assert.equal(calls[0][0][1].id, 'b');
  assert.equal(context.hasAiReview(), false);
});

test('new warnings require fresh consent and cleanup is batch specific', () => {
  const { body, config, context, click, calls } = fixture();
  config.refresh = rows => rows.map(row => ({ ...row, status: 'warning' }));
  context.showAiReview(config);
  click('Apply 1 selected');
  assert.ok(body.find('input').every(el => !el.checked));
  context.closeAiReview('wrong');
  assert.equal(context.hasAiReview(), true);
  click('Review later');
  context.closeAiReview('batch');
  assert.equal(body.children.length, 0);
  assert.deepEqual(calls, []);
  context.showAiReview(config);
  click('Discard all');
  assert.deepEqual(calls, ['cancel']);
});

test('20 Gap rows sample live timings with at most one project capture per review pass', () => {
  const { body, config, context, row, click, calls } = fixture();
  const cues = Array.from({ length: 20 }, (_, index) => ({
    id: 'cue-' + index, text: '甲', start: index * 1000, end: index * 1000 + 900,
    items: [{ text: '甲', start: index * 1000, end: index * 1000 + 800 }],
  }));
  let captures = 0;
  const state = { project: runtimeProject(cues, { gap_remove: { toJSON() { captures++; return {}; } } }) };
  const api = createEditorAiOperations(() => state, () => ({}), () => ({}));
  Object.assign(context, { captureCue: api.captureCue, readCurrentCue: api.readCurrentCue, planAiGap });
  config.rows = cues.map(cue => {
    const item = row(cue.id, 'ok', 'add_gap');
    item.op.text = cue.text;
    return item;
  });
  const pass = run => {
    const before = captures;
    run();
    assert.ok(captures - before <= 1, 'project captures per pass: ' + (captures - before));
  };
  pass(() => assert.ok(context.showAiReview(config)));
  assert.ok(body.find('small').some(el => el.textContent.includes('00:00:00.800')));
  cues[0].items[0].end = 750;
  pass(() => click('Refresh'));
  assert.ok(body.find('small').some(el => el.textContent.includes('00:00:00.750')));
  pass(() => click('Apply 20 selected'));
  assert.ok(body.find('dialog')[1].find('div').some(el => el.textContent.includes('00:00:00.750')));
  cues[0].items[0].end = 700;
  pass(() => click('Confirm and apply'));
  assert.equal(calls.length, 0);
  pass(() => click('Apply 20 selected'));
  pass(() => click('Confirm and apply'));
  assert.equal(calls[0][0].length, 20);
});

test('Gap confirmation is cancellable, rechecks before applying and respects false', () => {
  const { body, config, context, click, calls, row } = fixture();
  config.rows = [{ ...row('gap', 'ok', 'add_gap'), after: '' }];
  let checks = 0;
  config.refresh = rows => { checks++; return rows; };
  config.apply = (...args) => { calls.push(args); return false; };
  context.showAiReview(config);
  click('Apply 1 selected');
  assert.equal(body.find('dialog').length, 2);
  assert.ok(body.find('dialog')[1].find('div').some(el => el.textContent === '00:00:01.200 → 00:00:02.400'));
  click('Back to review');
  assert.equal(calls.length, 0);
  click('Apply 1 selected');
  click('Confirm and apply');
  assert.equal(checks, 3);
  assert.equal(calls[0][1].gapConfirmed, true);
  assert.ok(body.find('div').some(el => el.textContent.includes('Finish editing in the panel')));
  assert.equal(body.find('dialog').length, 1);
  click('Apply 1 selected');
  context.planAiGap = () => ({ range: { start: 1200, end: 2500 } });
  click('Confirm and apply');
  assert.equal(calls.length, 1);
  click('Apply 1 selected');
  context.closeAiReview('batch');
  assert.equal(body.children.length, 0);
});

test('filtered mixed batch requires visible color and loaded sticker before applying', async () => {
  const { body, config, context, click, calls, row } = fixture();
  config.rows = [row('text', 'ok'), row('paint', 'ok', 'set_color'), row('pic', 'ok', 'bind_sticker')];
  context.resolveAssetPreview = () => '/stickers/icon.png';
  context.verifyAssetSelection = async () => true;
  context.showAiReview(config);
  click('Text · 1');
  click('Apply 3 selected');
  assert.equal(calls.length, 0);
  assert.equal(body.find('figure').length, 1);
  click('Review later'); click('Review AI suggestions · 3');
  click('Apply 3 selected');
  const image = body.find('img')[0];
  assert.ok(image);
  assert.equal(calls.length, 0);
  image.naturalWidth = 24;
  image.onload();
  click('Apply 3 selected');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0][0].length, 3);
});

function stickerReview(withGap = false) {
  const fixtureData = fixture();
  const { body, config, context, click, row } = fixtureData;
  config.rows = [row('text', 'ok'), row('pic', 'ok', 'bind_sticker')];
  if (withGap) config.rows.push(row('gap', 'ok', 'add_gap'));
  let revision = 'A', resolveCheck, conflict = false;
  const checks = [];
  context.resolveAssetPreview = () => '/stickers/face.png?stickerRevision=' + revision;
  context.verifyAssetSelection = ids => {
    checks.push(Array.from(ids));
    return new Promise(resolve => { resolveCheck = resolve; });
  };
  config.refresh = rows => rows.map(item => conflict && item.id === 'text'
    ? { ...item, status: 'conflict', reason: 'target_changed' } : item);
  context.showAiReview(config);
  click('Preview effect');
  const image = body.find('img')[0];
  image.naturalWidth = 24;
  image.onload();
  return { ...fixtureData, checks, changeRevision() { revision = 'B'; }, conflict() { conflict = true; },
    async settle(valid) {
      resolveCheck(valid);
      await new Promise(resolve => setImmediate(resolve));
    } };
}

test('verify once after Gap confirmation and apply only after successful verification', async () => {
  const { body, click, calls, checks, settle } = stickerReview(true);
  click('Apply 3 selected');
  assert.deepEqual(checks, []);
  click('Confirm and apply');
  assert.equal(calls.length, 0);
  const submit = body.find('button').find(el => el.className === 'air-primary');
  assert.ok(submit.disabled);
  submit.onclick();
  assert.deepEqual(checks, [['asset-pic']]);
  await settle(true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].gapConfirmed, true);
});

test('stale library excludes the sticker and preserves edited text for another confirmation', async () => {
  const { body, context, click } = fixture();
  const cues = [{ id: 'a', text: 'old' }, { id: 'b', text: 'picture' }];
  const state = { project: runtimeProject(cues), editing: {}, panel: {}, runtime: {} };
  const checks = [];
  const env = { boot: {
    SERVER_CONFIG: { stickerRevision: 'A', stickerRootUrl: '/root' },
    STICKER_ROOT: 'library', STICKER_URL_PREFIX: '/stickers', STICKERS: [{ name: 'face', rel: 'face.png' }],
  }, host: { server: { fetch: async (_url, options) => {
    checks.push(JSON.parse(options.body).checkRevision);
    return { ok: false, status: 409, json: async () => ({ ok: false }) };
  } } } };
  const api = createEditorAiOperations(() => state, () => ({ planWordTimingTextSync: () => ({}) }), () => env);
  Object.assign(context, api);
  const controller = createAiBatchController({
    ...api, state: () => state, history: () => ({ onAiBatchHistory() {} }),
    commands: () => ({ run: (_label, mutate) => mutate() }),
    showReview: context.showAiReview, closeReview: context.closeAiReview,
  });
  let receipt;
  const batch = controller.submitAiBatch({
    batchId: 'mixed', source: 'external', review: true, allowed: () => true, current: () => true,
    capture: api.captureCue, done: result => { receipt = result; },
    operations: [
      { id: 'text', action: 'replace_text', target: { track_id: 'main', segment_id: 'a' }, text: 'new' },
      { id: 'pic', action: 'bind_sticker', target: { track_id: 'main', segment_id: 'b' }, assetId: api.listAssets()[0].id },
    ],
  });
  assert.equal(batch.status, 'pending');
  click('Preview effect');
  const image = body.find('img')[0];
  assert.match(image.src, /stickerRevision=A/);
  image.naturalWidth = 24;
  image.onload();
  const edit = body.find('textarea')[0];
  edit.value = 'draft'; edit.oninput();
  click('Apply 2 selected');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(receipt, undefined);
  assert.equal(cues[0].text, 'old');
  assert.ok(body.find('div').some(el => el.textContent === 'Asset unavailable'));
  assert.ok(body.find('input')[2].disabled);
  assert.ok(body.find('input')[1].checked);
  assert.equal(body.find('textarea')[0].value, 'draft');
  click('Apply 1 selected');
  assert.deepEqual(checks, ['A']);
  assert.equal(cues[0].text, 'draft');
  assert.equal(cues[1].sticker_group_id, undefined);
  assert.deepEqual(receipt.results, [
    { id: 'text', status: 'applied' }, { id: 'pic', status: 'skipped', reason: 'asset_unavailable' },
  ]);
});

test('late verification cannot submit changed drafts, selection, preview, conflict or closed reviews', async () => {
  for (const change of ['draft', 'toggle', 'revision', 'conflict', 'later', 'replace']) {
    const { body, click, calls, context, config, settle, changeRevision, conflict } = stickerReview();
    click('Apply 2 selected');
    assert.equal(calls.length, 0, change);
    if (change === 'draft') {
      const edit = body.find('textarea')[0];
      edit.value = 'edited'; edit.oninput();
    } else if (change === 'toggle') {
      const input = body.find('input')[1];
      input.checked = false; input.onchange();
      input.checked = true; input.onchange();
    } else if (change === 'revision') changeRevision();
    else if (change === 'conflict') conflict();
    else if (change === 'later') { click('Review later'); click('Review AI suggestions · 2'); }
    else {
      context.closeAiReview('batch');
      assert.ok(context.showAiReview({ ...config, batchId: 'next' }));
    }
    await settle(true);
    assert.equal(calls.length, 0, change);
    assert.equal(body.find('dialog').length, 1, change);
    assert.ok(body.find('dialog')[0].open, change);
    if (change === 'revision') {
      click('Apply 2 selected');
      assert.ok(body.find('img')[0].src.endsWith('stickerRevision=B'));
    }
  }
});

test('a late load from a hidden sticker does not count as shown', () => {
  const { body, config, context, click, calls, row } = fixture();
  config.rows = [row('pic', 'ok', 'bind_sticker')];
  context.resolveAssetPreview = () => '/stickers/icon.png';
  context.showAiReview(config);
  click('Preview effect');
  const image = body.find('img')[0];
  const box = body.find('figure')[0];
  click('Review later');
  assert.equal(box.isConnected, false);
  image.naturalWidth = 24;
  image.onload();
  click('Review AI suggestions · 1');
  click('Refresh');
  click('Apply 1 selected');
  assert.equal(calls.length, 0);
  assert.equal(body.find('img').length, 1);
});

test('track and cue IDs disambiguate targets, secondary and disabled previews use base colors', () => {
  for (const role of ['main', 'secondary']) {
    const { body, config, context, click, row } = fixture();
    const paint = row('op', 'ok', 'set_color');
    paint.trackRole = role;
    paint.op.target = { track_id: 'track-1', segment_id: 'cue-1' };
    paint.op.color = '#FF0000';
    config.rows = [paint];
    context.captureCue = () => ({ role, cue: { text: 'caption' } });
    context.MaweAppearance.getSubtitleAppearance = () => ({ color: '#FFFFFF', color_style: 'text', color_underline: role !== 'main' });
    context.MaweAppearance.getExtensionSubtitleAppearance = () => ({ color: '#AAAAAA' });
    context.showAiReview(config);
    assert.equal(body.find('small')[0].textContent, (role === 'main' ? 'Main' : 'Secondary') + ' track-1 · Cue cue-1');
    click('Preview effect');
    assert.equal(body.find('figure')[0].find('span')[0].style.color, role === 'main' ? '#FFFFFF' : '#AAAAAA');
    assert.match(body.find('figcaption')[0].textContent, /Annotation only/);
  }
});

test('broken sticker stays excluded on refresh while text can still apply', () => {
  const { body, config, context, click, calls, row } = fixture();
  config.rows = [row('text', 'ok'), row('pic', 'ok', 'bind_sticker')];
  context.resolveAssetPreview = () => '/stickers/icon.png';
  context.showAiReview(config);
  click('Preview effect');
  body.find('img')[0].onerror();
  click('Refresh');
  assert.ok(body.find('input')[2].disabled);
  click('Apply 1 selected');
  assert.equal(calls[0][0][0].id, 'text');
});

test('effect preview isolates cue text, rejects foreign assets and releases on Escape', () => {
  const { body, config, context, click, row } = fixture();
  const color = row('color', 'ok', 'set_color');
  color.op.color = '#ABCDEF';
  config.rows = [color, row('sticker', 'ok', 'bind_sticker')];
  context.showAiReview(config);
  click('Preview effect');
  assert.equal(body.find('figure')[0].find('span')[0].style.color, '#ABCDEF');
  click('Sticker · 1');
  click('Preview effect');
  assert.equal(body.find('img').length, 0);
  body.find('dialog')[0].onkeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(body.find('figure').length, 0);
  assert.equal(context.hasAiReview(), true);
});

test('waveform edits restore word boundaries after repeated free moves, snap and join', () => {
  initEditorUtils();
  initMaweMultiSubtitleCore();
  const parts = ['one', 'two', 'three'].map((text, i) => {
    const item = { text, start: i * 500, end: i * 500 + 500 };
    return { ...item, items: [item] };
  });
  const times = rows => rows.flatMap(p => p.items.map(w => [w.start, w.end]));
  const moved = changeCut(changeCut(parts, 0, 600, true), 1, 900, true);
  assert.deepEqual(times(moved), [[0, 500], [600, 900], [1000, 1500]]);
  const back = changeCut(moved, 0, 500, true);
  assert.deepEqual(times(back), [[0, 500], [500, 900], [1000, 1500]]);
  assert.deepEqual(times(changeCut(back, 1, 1000, true)), times(parts));
  assert.deepEqual(times(changeCut(back, 1, 995)), times(parts));
  assert.deepEqual(times(changeCut(back, 1, null)), times(parts));
  assert.deepEqual(times(parts), [[0, 500], [500, 1000], [1000, 1500]]);
});
