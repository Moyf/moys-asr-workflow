// External edits are deliberately history-free: the caller owns the batch.
import { MaweState } from '../state/editor-state.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweColors } from '../styles/editor-colors.js';
import { MaweStickerRoot } from '../io/editor-sticker-root.js';
import { MaweStickerOverlay } from '../media/editor-sticker-overlay.js';
import { MaweHost } from '../boot/editor-host.js';
import { planAiGap, gapDependencies, hasGapDependencies, addAiGap, insertAiMarker } from './editor-ai-gap.js';

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The factory allows exercising the production logic with an isolated project.
export function createEditorAiOperations(getState, getUtils = () => AsrEditorUtils,
  getEnvironment = () => ({ boot: MaweBoot, colors: MaweColors, root: MaweStickerRoot, overlay: MaweStickerOverlay, host: MaweHost })) {
  const captures = new WeakMap();
  let assetSignature = null, assetObjects = [], assets = new Map();
  let invalidRevision = null;
  let contextAssetsVisible = true, prepareSequence = 0, currentPreparation = null;
  function syncAssets() {
    const { boot, overlay, root } = getEnvironment() || {};
    const revision = boot?.SERVER_CONFIG?.stickerRevision;
    const revisionKey = JSON.stringify([revision, overlay?.stickerAssetRevision]);
    const stickers = Array.isArray(boot?.STICKERS) ? boot.STICKERS : [];
    // Only the local server endpoint is suitable for preview. Never disclose a
    // file URL or filesystem root, and never accept a path from an operation.
    const signature = JSON.stringify([boot?.STICKER_ROOT, boot?.STICKER_URL_PREFIX, Boolean(root?.loading), revision, invalidRevision,
      overlay?.stickerAssetRevision, stickers]);
    if (signature === assetSignature && stickers.length === assetObjects.length
        && stickers.every((sticker, index) => sticker === assetObjects[index])) return;
    assetSignature = signature;
    assetObjects = stickers.slice();
    assets = new Map();
    if (root?.loading || !revision || revisionKey === invalidRevision || boot?.STICKER_URL_PREFIX !== '/stickers' || !boot?.STICKER_ROOT) return;
    for (const sticker of stickers) {
      const rel = sticker?.rel;
      if (typeof rel !== 'string' || !rel || rel.includes('\\') || rel.startsWith('/')
          || rel.split('/').some(part => !part || part === '.' || part === '..')
          || typeof sticker.name !== 'string' || !sticker.name) continue;
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      const id = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      const name = sticker.name.split(/[\\/]/).at(-1);
      if (!name || name.length > 120) continue;
      const params = new URLSearchParams();
      if (overlay?.stickerAssetRevision) params.set('root', String(overlay.stickerAssetRevision));
      if (revision) params.set('stickerRevision', revision);
      assets.set(id, { sticker, name, preview: `/stickers/${rel.split('/').map(encodeURIComponent).join('/')}` + (params.size ? `?${params}` : '') });
    }
  }
  function listAssets() {
    syncAssets();
    return contextAssetsVisible ? [...assets].map(([id, entry]) => ({ id, name: entry.name })) : [];
  }
  async function prepareAssets() {
    if (currentPreparation) {
      currentPreparation.cancelled = true;
      currentPreparation.controller?.abort();
      currentPreparation.cancel(null);
    }
    let cancel;
    const promise = new Promise(resolve => { cancel = resolve; });
    const sequence = ++prepareSequence, token = { cancelled: false, controller: null, promise, cancel };
    currentPreparation = token;
    contextAssetsVisible = false;
    let timer;
    const deadline = new Promise(resolve => { timer = setTimeout(() => {
      token.cancelled = true;
      token.controller?.abort();
      token.cancel(null);
      resolve([]);
    }, 2000); });
    const work = (async () => {
      try {
        await getEnvironment()?.root?.whenReady?.();
        if (token.cancelled || sequence !== prepareSequence) return [];
        syncAssets();
        const list = [...assets].map(([id, entry]) => ({ id, name: entry.name }));
        if (!list.length) return [];
        if (!await verifyAssetSelection(list.map(item => item.id), token)) return [];
        if (token.cancelled || sequence !== prepareSequence) return [];
        contextAssetsVisible = true;
        return list;
      } catch (_) { return []; }
    })();
    try { return await Promise.race([work, deadline, token.promise.then(() => [])]); } finally {
      clearTimeout(timer);
      if (currentPreparation === token) currentPreparation = null;
    }
  }
  async function verifyAssetSelection(ids, token = null) {
    const env = getEnvironment(), state = getState(), revision = env?.boot?.SERVER_CONFIG?.stickerRevision;
    syncAssets();
    if (!Array.isArray(ids) || !revision || env?.root?.loading || ids.some(id => !assets.has(id))) return false;
    const signature = assetSignature, project = state?.project, epoch = state?.projectEpoch, generation = state?.projectLoadGeneration;
    const controller = new AbortController();
    if (token) token.controller = controller;
    let timer;
    const timeout = /** @type {Promise<never>} */ (new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, 5000); }));
    let valid = false;
    try {
      const response = await Promise.race([env.host.server.fetch(env.boot.SERVER_CONFIG.stickerRootUrl, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ requestToken: env.boot.SERVER_CONFIG.requestToken, checkRevision: revision }) }), timeout, ...(token ? [token.promise] : [])]);
      const result = await Promise.race([response.json(), timeout, ...(token ? [token.promise] : [])]);
      valid = response.ok && result.ok === true && result.stickerRevision === revision;
    } catch (_) { valid = false; } finally { clearTimeout(timer); }
    if (token?.cancelled) return false;
    const current = getState();
    syncAssets();
    if (assetSignature !== signature || current !== state || current?.project !== project || current?.projectEpoch !== epoch
        || current?.projectLoadGeneration !== generation || current?.projectLoadPending || getEnvironment()?.root?.loading) return false;
    if (!valid) { invalidRevision = JSON.stringify([revision, env?.overlay?.stickerAssetRevision]); syncAssets(); return false; }
    return ids.every(id => assets.has(id));
  }
  function resolveAssetPreview(id) {
    syncAssets();
    return assets.get(id)?.preview || '';
  }
  function groupState(project, cue, kind) {
    const id = cue?.[`${kind}_group_id`] ?? null;
    const group = project.subtitle_groups?.[kind]?.find(item => item.id === id);
    return clone({ id, value: group?.value ?? null, metadata: cue?.[`${kind}_group_metadata`] ?? null });
  }
  function palette() {
    return clone(Object.values(getEnvironment()?.colors?.COLOR_BY_NAME || {}));
  }
  function locate(state, ref) {
    if (typeof ref?.track_id !== 'string' || typeof ref?.segment_id !== 'string') return null;
    const tracks = state?.project?.tracks?.filter(track => track.id === ref.track_id) || [];
    if (tracks.length !== 1) return null;
    const segments = tracks[0].segments?.filter(cue => cue.id === ref.segment_id) || [];
    return segments.length === 1 ? { track: tracks[0], cue: segments[0] } : null;
  }
  // A reader belongs to one synchronous sampling pass. Shared project-wide
  // baselines are cloned once; callers must discard the reader before await.
  function createCueReader() {
    const state = getState(), project = state?.project;
    if (!project || state.projectLoadPending) return () => null;
    const epoch = state.projectEpoch, generation = state.projectLoadGeneration;
    const gapRemove = freeze(clone(project.gap_remove)), colors = freeze(palette());
    const groups = {};
    for (const kind of ['color', 'sticker']) {
      groups[kind] = new Map();
      for (const group of project.subtitle_groups?.[kind] || []) {
        if (!groups[kind].has(group?.id)) groups[kind].set(group?.id, freeze(clone(group?.value ?? null)));
      }
    }
    const tracks = new Map();
    for (const track of project.tracks || []) {
      if (tracks.has(track.id)) { tracks.set(track.id, null); continue; }
      const cues = new Map();
      for (const cue of track.segments || []) {
        if (cues.has(cue?.id)) cues.set(cue?.id, null);
        else cues.set(cue?.id, cue);
      }
      tracks.set(track.id, { track, cues });
    }
    function capturedGroup(cue, kind) {
      const id = cue?.[`${kind}_group_id`] ?? null;
      return freeze({ id, value: groups[kind].get(id) ?? null,
        metadata: clone(cue?.[`${kind}_group_metadata`] ?? null) });
    }
    return ref => {
      const current = getState();
      if (current !== state || current.project !== project || current.projectEpoch !== epoch
          || current.projectLoadGeneration !== generation || current.projectLoadPending
          || typeof ref?.track_id !== 'string' || typeof ref?.segment_id !== 'string') return null;
      const entry = tracks.get(ref.track_id), cue = entry?.cues.get(ref.segment_id);
      if (!cue) return null;
      const result = freeze({ track_id: ref.track_id, segment_id: ref.segment_id,
        role: entry.track.role, cue: clone(cue) });
      captures.set(result, { project, track: entry.track, cue, epoch, generation,
        expected: clone(cue), gapRemove, palette: colors,
        groups: { color: capturedGroup(cue, 'color'), sticker: capturedGroup(cue, 'sticker') } });
      return result;
    };
  }
  function captureCue(ref) { return createCueReader()(ref); }
  function readCurrentCue(ref) {
    const state = getState();
    if (!state || state.projectLoadPending) return null;
    const found = locate(state, ref);
    return found ? { track_id: ref.track_id, segment_id: ref.segment_id, cue: found.cue } : null;
  }
  function targetHasDraft(state, found) {
    const main = state.project.tracks.find(track => track.role === 'main');
    const edit = state.editing?.editingState;
    if (edit && (!Number.isInteger(edit.idx) || main?.segments?.[edit.idx] === found.cue)) return true;
    const extension = state.editing?.extensionEditingState;
    if (extension && (typeof extension.trackId !== 'string' || !Number.isInteger(extension.index)
        || (extension.trackId === found.track.id && found.track.segments[extension.index] === found.cue))) return true;
    const panel = state.panel;
    if (panel?.cuePanelUndoRecord || panel?.cuePanelUndoPushed) {
      const kind = panel.currentCuePanelKind, idx = panel.currentCuePanelIdx;
      const track = kind === 'main' ? main : kind === 'extension'
        ? state.project.tracks.find(item => item.id === panel.currentCuePanelTrackId) : null;
      if (!track || !Number.isInteger(idx) || !track.segments[idx] || track.segments[idx] === found.cue) return true;
    }
    // The quick-edit popup does not expose a stable cue reference.
    return Boolean(state.runtime?.waveformEditor?.cueQuickEdit);
  }
  function groupHasOtherMembers(project, cue, kind) {
    const id = cue[`${kind}_group_id`];
    return Boolean(id && project.tracks.some(track => track.segments.some(other => other !== cue && other[`${kind}_group_id`] === id)));
  }
  function boundColorTargets(project, found, ref) {
    return found.track.role === 'main' && getUtils().expandMainBoundCueRefs(project, [ref]).length > 1;
  }
  function describeCue(captured) {
    if (!captures.has(captured)) return null;
    const cue = captured.cue;
    return { id: cue.id, start: cue.start, end: cue.end, text: cue.text,
      words: (Array.isArray(cue.items) ? cue.items : []).map((item, index) => ({ id: `w${index}`, text: item?.text ?? '' })) };
  }
  function inspectOperation(op, captured) {
    const result = (status, reason, before = '', after = '') => ({ status, reason, before, after });
    const meta = captures.get(captured), state = getState();
    if (!meta || !op || op.target?.track_id !== captured.track_id || op.target?.segment_id !== captured.segment_id)
      return result('invalid', 'invalid_target');
    if (!['replace_text', 'add_marker', 'add_review', 'set_color', 'bind_sticker', 'add_gap'].includes(op.action)) return result('invalid', 'unsupported_action');
    const value = op.action === 'replace_text' ? op.text : op.action === 'add_marker' ? op.name
      : op.action === 'set_color' ? op.color : op.action === 'bind_sticker' ? op.assetId : op.reason;
    const max = op.action === 'replace_text' ? 4000 : op.action === 'add_marker' ? 120 : op.action === 'add_review' ? 300 : 500;
    if (op.action !== 'add_gap' && (typeof value !== 'string' || !value.trim() || value.length > max)) return result('invalid', 'invalid_value');
    if (op.action === 'set_color' && !/^#[\da-f]{6}$/i.test(value)) return result('invalid', 'invalid_color');
    if (!state || state.project !== meta.project || state.projectEpoch !== meta.epoch
        || state.projectLoadGeneration !== meta.generation || state.projectLoadPending)
      return result('conflict', 'project_changed');
    const found = locate(state, captured);
    if (!found || found.track !== meta.track || found.cue !== meta.cue || found.track.role !== captured.role)
      return result('conflict', 'cue_missing');
    const cue = found.cue, old = meta.expected;
    const isGroup = op.action === 'set_color' || op.action === 'bind_sticker';
    if (!isGroup && (cue.start !== old.start || (op.action !== 'add_marker' && cue.end !== old.end))) return result('conflict', 'timing_changed');
    if (!isGroup && (!Number.isInteger(cue.start) || cue.start < 0
        || (op.action !== 'add_marker' && (!Number.isInteger(cue.end) || cue.end <= cue.start))))
      return result('invalid', 'invalid_timing');
    if (op.action !== 'add_marker' && targetHasDraft(state, found))
      return result('conflict', 'draft_active');
    if (op.action === 'add_gap') {
      if (found.track.role !== 'main') return result('invalid', 'gap_main_track_only');
      if (cue.disabled === true) return result('conflict', 'gap_disabled_cue');
      if (cue.text !== old.text || !equal(cue.items, old.items)) return result('conflict', 'text_changed');
      const plan = planAiGap(cue, op);
      if (plan.status !== 'ok') return result(plan.status, plan.reason, plan.before, plan.after);
      // Scopes are identified by cue ID in the shared projector, so a duplicate
      // ID on any track could otherwise hide text outside the requested target.
      if (state.project.tracks.some(track => track.segments.some(other => other !== cue && other.id === cue.id)))
        return result('conflict', 'gap_ambiguous_cue_id');
      if (found.track.segments.some(other => other !== cue && other.start < plan.range.end && other.end > plan.range.start))
        return result('conflict', 'gap_overlaps_cue');
      const before = gapDependencies(meta.gapRemove, plan.range);
      const current = gapDependencies(state.project.gap_remove, plan.range);
      if (!equal(before, current)) return result('conflict', 'gap_changed', plan.before, plan.after);
      if (hasGapDependencies(current)) return result('conflict', 'gap_overlap', plan.before, plan.after);
      return result('ok', '', plan.before, plan.after);
    }
    if ((op.action === 'replace_text' && (cue.text !== old.text || !equal(cue.items, old.items)))
        || (op.action === 'add_review' && cue.text !== old.text))
      return result('conflict', 'text_changed');
    if (isGroup) {
      const kind = op.action === 'set_color' ? 'color' : 'sticker';
      if (state.project.schema !== 'moy.asr.project.v2' || !Array.isArray(state.project.subtitle_groups?.[kind]))
        return result('invalid', 'invalid_groups');
      const current = groupState(state.project, cue, kind);
      if (!equal(current, meta.groups[kind])) return result('conflict', `${kind}_changed`);
      if (current.id && !current.value) return result('conflict', 'group_missing');
      if (groupHasOtherMembers(state.project, cue, kind)) return result('conflict', 'group_has_other_members');
      if (kind === 'color') {
        if (state.project.annotation_mode === 'speaker') return result('conflict', 'speaker_mode');
        if (boundColorTargets(state.project, found, captured)) return result('conflict', 'bound_color_targets');
        const match = colors => colors.filter(color => typeof color?.value === 'string' && color.value.toLowerCase() === value.toLowerCase());
        const previous = match(meta.palette), currentPalette = match(palette());
        if (!equal(previous, currentPalette)) return result('conflict', 'palette_changed');
        if (currentPalette.length !== 1) return result('invalid', 'color_not_in_palette');
        if (current.value?.name === currentPalette[0].name && current.value?.value?.toLowerCase() === value.toLowerCase())
          return result('invalid', 'unchanged');
        return result('ok', '', current.value?.value || '', currentPalette[0].value);
      }
      syncAssets();
      const asset = assets.get(value);
      if (!asset) return result('conflict', 'asset_unavailable');
      if (equal(current.value, asset.sticker)) return result('invalid', 'unchanged');
      return result('ok', '', current.value?.name?.split(/[\\/]/).at(-1) || '', asset.name);
    }
    if (op.action === 'replace_text') {
      if (cue.text === value) return result('invalid', 'unchanged', cue.text, value);
      const scopes = state.project.gap_remove?.provenance?.sources?.ai_cleanup || [];
      if (scopes.some(range => range?.cleanup_scope?.segment_id === cue.id))
        return result('conflict', 'cleanup_scope_exists', cue.text, value);
      const plan = getUtils().planWordTimingTextSync({ ...cue, text: value }, cue.text);
      return result(plan?.warn ? 'warning' : 'ok', plan?.warn ? 'word_timing_not_synced' : '', cue.text, value);
    }
    return result('ok', '', op.action === 'add_review' ? cue.text : '', value);
  }
  function captureIdentityCurrent(captured) {
    const meta = captures.get(captured), state = getState();
    if (!meta || !state || state.project !== meta.project || state.projectEpoch !== meta.epoch
        || state.projectLoadGeneration !== meta.generation || state.projectLoadPending) return false;
    const found = locate(state, captured);
    return !!found && found.track === meta.track && found.cue === meta.cue && found.track.role === captured.role;
  }
  function applyOperation(op, captured) {
    const check = inspectOperation(op, captured);
    if (check.status !== 'ok' && check.status !== 'warning') return false;
    const state = getState(), { cue } = locate(state, captured), utils = getUtils();
    if (op.action === 'add_gap') {
      if (check.status !== 'ok') return false;
      const plan = planAiGap(cue, op);
      if (plan.status !== 'ok') return false;
      addAiGap(state.project, plan.range, utils);
      return true;
    }
    if (op.action === 'replace_text') {
      const previous = cue.text;
      cue.text = op.text;
      const plan = utils.planWordTimingTextSync(cue, previous);
      if (plan?.items) cue.items = plan.items;
      cue._dirty = true;
      const meta = captures.get(captured);
      meta.expected.text = cue.text;
      meta.expected.items = clone(cue.items);
      return true;
    }
    if (op.action === 'set_color' || op.action === 'bind_sticker') {
      const kind = op.action === 'set_color' ? 'color' : 'sticker';
      const { track } = locate(state, captured);
      const value = kind === 'color'
        ? palette().find(color => color.value.toLowerCase() === op.color.toLowerCase())
        : assets.get(op.assetId).sticker;
      utils.assignSubtitleGroup(state.project, track.segments, [track.segments.indexOf(cue)], kind,
        kind === 'color' ? { name: value.name, value: value.value } : value, null, { replaceHead: true });
      cue._dirty = true;
      captures.get(captured).groups[kind] = groupState(state.project, cue, kind);
      return true;
    }
    const markers = Array.isArray(state.project.markers) ? state.project.markers : [];
    const marker = { id: utils.nextMarkerId(markers), start: cue.start,
      name: op.action === 'add_marker' ? op.name : String(cue.text || '').length <= 120 ? String(cue.text || '') : 'AI 复核',
      color: op.action === 'add_marker' ? utils.MARKER_DEFAULT_COLOR : utils.MARKER_REVIEW_COLOR,
      note: op.action === 'add_marker' ? '' : `[AI] 复核：${op.reason}` };
    if (op.action === 'add_review') {
      marker.end = cue.end;
      marker.review = { status: 'pending', reason: op.reason };
    }
    state.project.markers = insertAiMarker(markers, utils.normalizeMarkers([marker])[0]);
    return true;
  }
  return { createCueReader, captureCue, readCurrentCue, describeCue, inspectOperation, captureIdentityCurrent, applyOperation, prepareAssets, listAssets, resolveAssetPreview, verifyAssetSelection };
}

const operations = createEditorAiOperations(() => MaweState);
export function createCueReader() { return operations.createCueReader(); }
export function captureCue(ref) { return operations.captureCue(ref); }
export function readCurrentCue(ref) { return operations.readCurrentCue(ref); }
export function describeCue(captured) { return operations.describeCue(captured); }
export function inspectOperation(op, captured) { return operations.inspectOperation(op, captured); }
export function captureIdentityCurrent(captured) { return operations.captureIdentityCurrent(captured); }
export function applyOperation(op, captured) { return operations.applyOperation(op, captured); }
export function prepareAssets() { return operations.prepareAssets(); }
export function listAssets() { return operations.listAssets(); }
export function resolveAssetPreview(id) { return operations.resolveAssetPreview(id); }
export function verifyAssetSelection(ids) { return operations.verifyAssetSelection(ids); }
