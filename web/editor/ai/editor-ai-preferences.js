import { writeEditorPreference } from '../boot/editor-preferences.js';
const keys = { internal: 'mawe.ai.review.internal', external: 'mawe.ai.review.external' };
const listeners = new Set();
const failedWrites = new Set();

export function subscribeAiReviewPreferences(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function aiReviewEnabled(source) {
  if (!Object.hasOwn(keys, source)) return true;
  let enabled = true;
  try { enabled = failedWrites.has(source) || localStorage.getItem(keys[source]) !== 'false'; } catch { enabled = true; }
  for (const listener of listeners) { try { listener(source, enabled); } catch { /* UI must not change the decision. */ } }
  return enabled;
}

export function setAiReviewEnabled(source, value) {
  if (!Object.hasOwn(keys, source) || typeof value !== 'boolean') return false;
  try { writeEditorPreference(keys[source], String(value)); failedWrites.delete(source); aiReviewEnabled(source); return true; }
  catch { failedWrites.add(source); aiReviewEnabled(source); return false; }
}
