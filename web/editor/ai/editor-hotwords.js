import { MaweBoot } from '../boot/editor-boot.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { createHotwordTools } from '../../shared/global-hotwords.js';

export const hotwords = createHotwordTools();
export const projectWords = () => hotwords.scope(MaweBoot.DATA?.hotword_scope);
let permission;

export function setProjectWords(value) {
  const data = MaweBoot.DATA;
  if (!data || MaweState.projectLoadPending || JSON.stringify(projectWords()) === JSON.stringify(value)) return false;
  data.hotword_scope = value;
  permission = null;
  MaweState.changes.projectImportDirty = true;
  MaweViewUpdates.invalidate({ save: true });
  return true;
}

// A .mosp cannot grant permission to share its own free text. Consent covers
// the reviewed supplement, destination and current open project only.
export function allowEpisodeWords(scopes) {
  permission = scopes.length ? { data: MaweBoot.DATA, scopes, words: projectWords().words } : null;
}

export function taskHotwordScope(provider) {
  const active = projectWords();
  if (!permission || permission.data !== MaweBoot.DATA || permission.words !== active.words
      || !permission.scopes.includes(provider?.personalScope)) active.words = '';
  return active;
}
