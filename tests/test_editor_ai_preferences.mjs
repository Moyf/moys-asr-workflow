import test from 'node:test';
import assert from 'node:assert/strict';
import { aiReviewEnabled, setAiReviewEnabled, subscribeAiReviewPreferences } from '../web/editor/ai/editor-ai-preferences.js';

test('execution reads refresh observers and failed writes remain conservative', () => {
  const values = new Map();
  let failWrite = false;
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { if (failWrite) throw new Error('denied'); values.set(key, value); },
  };
  const displayed = {};
  const unsubscribe = subscribeAiReviewPreferences((source, enabled) => { displayed[source] = enabled; });
  assert.equal(aiReviewEnabled('external'), true);
  values.set('mawe.ai.review.external', 'false');
  assert.equal(aiReviewEnabled('external'), false);
  assert.equal(displayed.external, false);
  values.clear();
  assert.equal(aiReviewEnabled('external'), true);
  assert.equal(setAiReviewEnabled('internal', false), true);
  failWrite = true;
  assert.equal(setAiReviewEnabled('internal', true), false);
  assert.equal(aiReviewEnabled('internal'), true);
  assert.equal(displayed.internal, true);
  failWrite = false;
  assert.equal(setAiReviewEnabled('internal', false), true);
  assert.equal(aiReviewEnabled('internal'), false);
  unsubscribe();
  delete globalThis.localStorage;
});
