import { MaweState } from '../state/editor-state.js';
import { MaweColors } from '../styles/editor-colors.js';
import * as operations from './editor-ai-operations.js';
import { submitAiBatch, cancelAiBatch } from './editor-ai-batch.js';
import { aiReviewEnabled } from './editor-ai-preferences.js';
import { createAgentSessionCore } from './editor-agent-session-core.js';
import { cueIdentity, existingCueIdentity } from '../../shared/utils/history.js';

export function createAgentPins(getProject) {
  const pins = new WeakMap();
  function pinAgentSelection(refs) {
    const project = getProject();
    if (!project || !Array.isArray(refs)) return null;
    const index = new Map();
    for (const track of project.tracks || []) for (const cue of track.segments || []) {
      const key = JSON.stringify([track.id, cue.id]);
      index.set(key, index.has(key) ? null : { cue, role: track.role });
    }
    const entries = [];
    for (const ref of refs) {
      if (typeof ref?.track_id !== 'string' || typeof ref?.segment_id !== 'string') return null;
      const key = JSON.stringify([ref.track_id, ref.segment_id]), entry = index.get(key);
      if (!entry || !['main', 'overlay', 'secondary'].includes(entry.role)) return null;
      entries.push([key, cueIdentity(entry.cue), entry.role]);
    }
    const pin = Object.freeze({});
    pins.set(pin, { project, entries, invalid: false });
    return pin;
  }
  function checker(options) {
    const pin = pins.get(options.pinnedRefs);
    return () => {
      if (options.scope !== 'selection') return true;
      if (!pin || pin.invalid || getProject() !== pin.project) return false;
      const index = new Map();
      for (const track of pin.project.tracks || []) for (const cue of track.segments || []) {
        const key = JSON.stringify([track.id, cue.id]);
        index.set(key, index.has(key) ? null : { token: existingCueIdentity(cue), role: track.role });
      }
      if (pin.entries.length !== options.refs.length || pin.entries.some(([key, token, role], i) =>
        key !== JSON.stringify([options.refs[i]?.track_id, options.refs[i]?.segment_id]) || index.get(key)?.token !== token
        || index.get(key)?.role !== role)) {
        pin.invalid = true; return false;
      }
      return true;
    };
  }
  return { pinAgentSelection, checker };
}
const agentPins = createAgentPins(() => MaweState?.project);
export const pinAgentSelection = agentPins.pinAgentSelection;

export function createAgentSession(options) {
  const pinnedValid = agentPins.checker(options);
  return createAgentSessionCore(options, {
    pinnedValid,
    captureIdentityCurrent: operations.captureIdentityCurrent,
    project: () => MaweState.project,
    selection: () => MaweState.selection.getSelectedCueRefs(),
    captureCue: operations.captureCue,
    createCueReader: () => operations.createCueReader?.() ?? operations.captureCue,
    describeCue: operations.describeCue,
    prepareAssets: () => operations.prepareAssets(),
    listAssets: () => operations.listAssets(),
    palette: () => Object.values(MaweColors?.COLOR_BY_NAME || {}),
    submitAiBatch, cancelAiBatch, aiReviewEnabled,
    randomId: () => globalThis.crypto.randomUUID().replaceAll('-', ''),
  });
}
