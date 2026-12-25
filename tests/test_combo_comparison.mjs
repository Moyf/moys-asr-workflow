import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

async function openComparison(data) {
  const template = await readFile('web/shared/templates/ai-comparison.html', 'utf8');
  const script = template.match(/<script type="module">([\s\S]*?)<\/script>/)[1].replace('{{REVIEW_SCRIPT}}', 'const translationReview = { readPacket: async packet => packet };');
  class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.dataset = {}; this.style = {}; this.value = ''; this.hidden = false; this.handlers = {}; this._text = ''; this.classList = { toggle() {}, add() {} }; }
    set textContent(value) { this._text = String(value); this.children = []; }
    get textContent() { return this._text + this.children.map(child => typeof child === 'string' ? child : child.textContent).join(''); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this._text = ''; this.children = children; }
    addEventListener(type, handler) { this.handlers[type] = handler; }
    setAttribute() {}
    querySelector() { return new Element(); }
  }
  const elements = new Map();
  const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  get('comparison-data').textContent = JSON.stringify(data);
  get('filter').value = 'all';
  const document = { getElementById: get, createElement: tag => new Element(tag), querySelectorAll: () => [], documentElement: { dataset: {} }, title: '' };
  vm.runInNewContext(script, { document, window: { addEventListener() {} }, localStorage: { getItem: () => null }, Uint16Array, Array, Map, String, Math, Boolean, Number, JSON });
  return { get, document };
}

const descend = node => [node, ...node.children.flatMap(child => typeof child === 'string' ? [] : descend(child))];
const colors = node => descend(node).filter(el => el.style.color).map(el => [el.textContent, el.style.color, el.tagName]);

test('offline comparison renders combo bold safely and filters style-only edits', async () => {
  const text = '🪄<收藏&收藏>';
  const beforeRuns = [{ text, bold: false }];
  const afterRuns = [{ text: '🪄<收藏&', bold: false }, { text: '收藏', bold: true }, { text: '>', bold: false }];
  const rows = [
    { id: 'a', start: 0, end: 1000, before: text, after: text, parts: [{ text, deleted: false }], beforeRuns, afterRuns, styleChanged: true, decision: 'changed', notes: [] },
    { id: 'b', start: 1000, end: 2000, before: '已有', after: '已有', parts: [{ text: '已有', deleted: false }], beforeRuns: [{ text: '已有', bold: true }], afterRuns: [{ text: '已有', bold: true }], styleChanged: false, decision: 'keep', notes: [] },
  ];
  const data = { operation: 'combo', boldChanged: true, before: `${text}\n已有`, after: `${text}\n已有`, beforeRuns: [...beforeRuns, { text: '\n', bold: false }, ...rows[1].beforeRuns], afterRuns: [...afterRuns, { text: '\n', bold: false }, ...rows[1].afterRuns], rows };
  const { get, document } = await openComparison(data);
  assert.equal(document.title, 'AI 组合处理 · AI 处理前后对比');
  assert.equal(get('legend').children[0].textContent, '关键词加粗');
  assert.equal(get('summary').children[1].textContent, '1条有修改');
  assert.equal(get('after').textContent, data.after);
  assert.deepEqual(descend(get('after')).filter(node => node.tagName === 'strong').map(node => node.textContent), ['收藏', '已有']);
  assert.deepEqual(descend(get('rows').children[0]).filter(node => node.tagName === 'strong').map(node => node.textContent), ['收藏']);
  assert.ok(!descend(get('after')).some(node => node.tagName === '收藏'));
  get('filter').value = 'changed';
  get('filter').handlers.change();
  assert.equal(get('rows').children.length, 1);
  assert.equal(get('visible-count').textContent, '显示 1 / 2 条');
});

test('color-only edits stay visible with a stable bold range in the transcript and filtered row', async () => {
  const text = '🐳词和词';
  const runs = color => [{ text: '🐳' }, { text: '词', color }, { text: '和', bold: true, color }, { text: '词', bold: true }];
  const beforeRuns = runs('#123456'), afterRuns = runs('#168A69');
  const row = { id: 'a', start: 0, end: 1000, before: text, after: text, parts: [{ text }],
    decision: 'changed', styleChanged: true, beforeRuns, afterRuns };
  const unchanged = { ...row, id: 'b', start: 1000, end: 2000, decision: 'keep', styleChanged: false, afterRuns: beforeRuns };
  const transcript = text + '\n' + text;
  const { get } = await openComparison({ operation: 'proofread', colorChanged: true, before: transcript, after: transcript,
    beforeRuns: [...beforeRuns, { text: '\n' }, ...beforeRuns], afterRuns: [...afterRuns, { text: '\n' }, ...beforeRuns],
    rows: [row, unchanged] });
  assert.equal(get('legend').textContent, '局部上色');
  assert.equal(get('summary').children[1].textContent, '1条有修改');
  get('summary').children[1].handlers.click();
  assert.equal(get('rows').children.length, 1);
  const before = [['词', '#123456', 'span'], ['和', '#123456', 'strong']];
  const after = [['词', '#168A69', 'span'], ['和', '#168A69', 'strong']];
  assert.deepEqual(colors(get('before')), [...before, ...before]);
  assert.deepEqual(colors(get('after')), [...after, ...before]);
  assert.deepEqual(colors(get('rows')), [...before, ...after]);
  assert.equal(get('after').textContent, transcript);
});

test('text diff intersects styles safely and rejects malformed or mismatched run text', async () => {
  const before = '🐳旧', after = '🐳新\n<img onerror=alert(1)>';
  const row = { id: 'a', start: 0, end: 1000, before, after, decision: 'changed',
    parts: [{ text: '🐳' }, { text: '旧', deleted: true }],
    beforeRuns: [{ text: before, color: '#ABCDEF' }],
    afterRuns: [{ text: '🐳新', color: '#123456', bold: true }, { text: after.slice(3), color: '#123456;background:url(bad)' }] };
  const { get } = await openComparison({ operation: 'combo', before, after, rows: [row],
    beforeRuns: [null], afterRuns: [{ text: 'different', bold: true, color: '#123456' }] });
  assert.equal(get('before').textContent, before);
  assert.equal(get('after').textContent, after);
  assert.deepEqual(colors(get('after')), []);
  assert.deepEqual(colors(get('rows')), [['🐳', '#ABCDEF', 'span'], ['旧', '#ABCDEF', 'span'],
    ['🐳', '#123456', 'strong'], ['新', '#123456', 'strong']]);
  assert.equal(descend(get('rows')).find(el => el.tagName === 'del').textContent, '旧');
  assert.deepEqual(descend(get('rows')).filter(el => el.tagName === 'ins').map(el => el.textContent), ['新', after.slice(4)]);
  assert.ok(!descend(get('rows')).some(el => el.tagName === 'img'));
});

test('editable translation keeps the snapshot preview until the text changes', async () => {
  const text = '相同文字';
  const beforeRuns = [{ text, bold: true }], afterRuns = [{ text, color: '#168A69' }];
  const row = { id: 'a', start: 0, end: 1000, before: text, after: text, parts: [{ text }],
    decision: 'changed', styleChanged: true, beforeRuns, afterRuns };
  const { get } = await openComparison({ operation: 'translate_en', colorChanged: true, before: text, after: text,
    beforeRuns, afterRuns, rows: [row], translationReview: { entries: [{ id: 'a', source: text, translation: text, editable: true }] } });
  await Promise.resolve();
  const input = descend(get('rows')).find(el => el.tagName === 'textarea');
  assert.equal(input.value, text);
  assert.deepEqual(colors(get('rows')), [[text, '#168A69', 'span']]);
  assert.deepEqual(colors(get('after')), [[text, '#168A69', 'span']]);
  const preview = descend(get('rows')).find(el => el.className === 'text' && el.children.length && colors(el).length);
  assert.equal(preview.hidden, false);
  input.value = '修改译文';
  input.handlers.input();
  assert.equal(preview.hidden, true);
  assert.deepEqual(colors(get('after')), []);
  assert.equal(get('after').textContent, input.value);
  get('reset-translations').handlers.click();
  assert.deepEqual(colors(get('after')), [[text, '#168A69', 'span']]);
});
