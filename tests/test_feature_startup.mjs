import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../web/shared/new-feats/startup.js', import.meta.url), 'utf8');

function startup() {
  const values = new Map();
  const listeners = () => {
    const events = new Map();
    return {
      addEventListener(type, callback) { events.set(type, callback); },
      removeEventListener(type) { events.delete(type); },
      emit(type, trusted = true) { events.get(type)?.({ isTrusted: trusted }); },
    };
  };
  const window = { ...listeners(), setTimeout: () => 1 };
  const document = { ...listeners(), currentScript: { dataset: { surface: 'editor' } },
    hidden: false, hasFocus: () => true };
  const sessionStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  runInNewContext(source, { window, document, sessionStorage, performance: { now: () => 0 }, clearTimeout() {} });
  return { window, document, values };
}

test('pre-mount trusted activity and focus or visibility loss spend the startup opportunity', () => {
  for (const action of ['keydown', 'blur', 'visibilitychange']) {
    const { window, document, values } = startup();
    if (action === 'visibilitychange') {
      document.hidden = true;
      document.emit(action);
      document.hidden = false;
    } else window.emit(action);
    assert.equal(window.MawFeatureStartup.active(), false, action);
    assert.equal(JSON.parse(values.get('maw.new-features.editor.session.v1')).state, 'done', action);
  }
});

test('an untrusted synthetic input does not count as user activity', () => {
  const { window } = startup();
  window.emit('keydown', false);
  assert.equal(window.MawFeatureStartup.active(), true);
});
