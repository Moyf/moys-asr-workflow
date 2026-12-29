import { MaweBoot } from '../boot/editor-boot.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';

const fieldNames = ['topic', 'glossary', 'style', 'notes'];
const field = name => /** @type {HTMLTextAreaElement} */ (document.getElementById('project-ai-' + name));
const sharing = () => /** @type {HTMLInputElement} */ (document.getElementById('project-ai-share'));
let consent = null;

export function projectAiContext() {
  const data = MaweBoot.DATA;
  if (!data || consent !== data || !sharing()?.checked) return null;
  const context = {};
  for (const name of fieldNames) {
    const value = data.ai_context?.[name];
    if (typeof value === 'string' && value.trim()) context[name] = value.trim();
  }
  return Object.keys(context).length ? context : null;
}

export function syncProjectAiContext() {
  if (!sharing()) return;
  const data = MaweBoot.DATA;
  sharing().checked = consent === data;
  for (const name of fieldNames) {
    const value = data?.ai_context?.[name];
    field(name).value = typeof value === 'string' ? value : '';
  }
}

export function wireProjectAiContext() {
  if (!sharing()) return;
  syncProjectAiContext();
  sharing().addEventListener('change', () => {
    consent = sharing().checked ? MaweBoot.DATA : null;
  });
  MaweState.observeProjectLoad(() => { consent = null; sharing().checked = false; });
  document.getElementById('editor-settings-tab-project-ai')?.addEventListener('mawe:settings-tab-activated', syncProjectAiContext);
  for (const name of fieldNames) field(name).addEventListener('input', () => {
    const data = MaweBoot.DATA;
    if (!data || MaweState.projectLoadPending) return;
    const next = { ...data.ai_context };
    if (field(name).value.trim()) next[name] = field(name).value;
    else delete next[name];
    if (Object.keys(next).length) data.ai_context = next;
    else delete data.ai_context;
    MaweState.changes.projectImportDirty = true;
    MaweViewUpdates.invalidate({ save: true });
  });
}
