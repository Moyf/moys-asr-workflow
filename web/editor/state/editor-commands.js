// 命令事务：暂存快照，只有真实成功变更后才发布历史。
import { MaweCueListAnchor } from '../cues/editor-cue-list-anchor.js';
import { MaweHistory } from './editor-history.js';
import { MaweState } from './editor-state.js';
import { MaweViewUpdates } from './editor-view-updates.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export let MaweCommands;

// An external command may inspect the active model without starting a write
// transaction, invoking a palette action, or touching history or the view.
function inspectExternal(command, secondaryTrackId) {
  const { project, selection } = MaweState;
  const tracks = project.tracks.filter(track => track.role === 'main' || track.role === 'overlay'
    || (track.role === 'secondary' && track.id === secondaryTrackId));
  const trackIds = new Set(tracks.map(track => track.id));
  const refs = selection.getSelectedCueRefs().filter(ref => trackIds.has(ref.track_id));
  if (command === 'editor.probe') {
    return { tracks: tracks.map(({ id, role }) => ({
      id, role, selectionCount: refs.filter(ref => ref.track_id === id).length,
    })) };
  }
  if (command !== 'editor.snapshot') throw new TypeError('Unsupported external editor command');
  return {
    tracks: tracks.map(({ id, role, segments }) => ({
      id, role, segments: segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
    })),
    // Only the published selection determines its representative; editor
    // focus may be on a track outside this request.
    selection: { refs, current: refs[0] ?? null },
  };
}

export function createEditorCommands(dependencies) {
  'use strict';
  const { capture, hasChanges, publish, restore, refresh, notify } = dependencies;
  const beforeBeginListeners = new Set();
  function onBeforeBegin(listener) {
    if (typeof listener !== 'function') throw new TypeError('Command before-begin listener must be a function');
    beforeBeginListeners.add(listener);
    return () => beforeBeginListeners.delete(listener);
  }
  function begin(label, options = {}) {
    for (const listener of beforeBeginListeners) listener(label, options);
    if (options.aiBatch && options.guard && !options.guard()) throw new Error('ai_panel_busy');
    const snapshot = capture(label, options);
    let finished = false;
    let committed = false;
    let record = null;
    return Object.freeze({
      expandPanelText() {
        if (!finished && snapshot.record?.kind === 'panelText') MaweHistory.expandPanelRecord(snapshot.record);
      },
      get committed() { return committed; },
      get record() { return record; },
      commit(invalidation = {}, notice = null) {
        if (finished) return false;
        if (!hasChanges(snapshot)) {
          restore(snapshot, { dirtyOnly: true });
          finished = true;
          return false;
        }
        // AI batches render before publication so a rendering exception can still
        // cancel the entire transaction without leaving a history entry behind.
        if (options.aiBatch) refresh(invalidation, snapshot);
        record = publish(snapshot) ?? null;
        finished = true;
        committed = true;
        if (!options.aiBatch) refresh(invalidation, snapshot);
        const message = typeof notice === 'function' ? notice(record) : notice;
        if (message) notify?.(record, message);
        return true;
      },
      cancel() {
        if (finished) return false;
        finished = true;
        restore(snapshot, { dirtyOnly: !hasChanges(snapshot) });
        return true;
      },
      // Used when the caller has already restored a narrower text-edit snapshot.
      discard() { finished = true; },
    });
  }
  function run(label, mutate, options = {}) {
    const command = begin(label, options);
    try {
      // A batch must not publish partway through its mutation callback.
      const target = options.aiBatch ? Object.freeze({
        get committed() { return command.committed; },
        get record() { return command.record; },
        commit() { throw new Error('AI batch commits after its mutation returns'); },
        cancel() { throw new Error('AI batch cancellation is managed by run'); },
        discard() { throw new Error('AI batch cancellation is managed by run'); },
      }) : command;
      const result = mutate(target);
      if (result && typeof result.then === 'function') throw new TypeError('Editor mutations must be synchronous');
      command.commit(options.invalidate);
      return result;
    } catch (error) {
      command.cancel();
      throw error;
    }
  }
  return Object.freeze({ begin, run, onBeforeBegin });
}

export function initMaweCommands() {
  'use strict';
  const fingerprint = value => JSON.stringify(value, (key, item) => key === '_dirty' ? undefined : item);
  const projectSegments = () => ({
    tracks: MaweState.project.tracks, bindings: MaweState.project.bindings,
    bilingual: MaweState.project.bilingual, subtitle_groups: MaweState.project.subtitle_groups,
    ...Object.fromEntries(['styles', 'cue_styles', 'speakers', 'annotation_mode', 'palette_size', 'speaker_shortcuts']
      .filter(field => Object.hasOwn(MaweState.project, field)).map(field => [field, MaweState.project[field]])),
  });
  // A different panel text proves a change. Equality proves nothing about
  // other fields, timings, group membership, or edits to another track.
  function panelTextChanged(snapshot) {
    const panel = snapshot.selection?.panel;
    if (!panel?.track_id || !panel.segment_id) return false;
    const text = project => project.tracks?.find(track => track.id === panel.track_id)
      ?.segments?.find(cue => cue.id === panel.segment_id)?.text;
    const before = text(snapshot.record.segs);
    const after = text(MaweState.project);
    return typeof before === 'string' && typeof after === 'string' && before !== after;
  }
  function restoreDirtyFlags(current, previous) {
    if (!current || typeof current !== 'object') return;
    if (previous && Object.hasOwn(previous, '_dirty')) current._dirty = previous._dirty;
    else delete current._dirty;
    for (const key of Object.keys(current)) {
      if (key !== '_dirty') restoreDirtyFlags(current[key], previous?.[key]);
    }
  }
  const transactions = createEditorCommands({
    capture(label, options) {
      if (options.annotationOnly) {
        const record = MaweHistory.captureAnnotationRecord(label, options.annotationOnly, options.invalidate?.cueListPatch?.speakers);
        return { record, selection: record.view };
      }
      MaweCueListAnchor.rememberCueListMutation();
      if (Number.isInteger(options.panelTextIndex)) {
        const brief = MaweHistory.panelRecord(label, options.panelTextIndex);
        if (brief) return { record: brief, selection: brief.view, fingerprint: undefined };
      }
      let snapshotJson;
      const record = MaweHistory[options.aiBatch ? 'captureAiBatchRecord' : 'captureSegmentsRecord'](label, {
        ...options, onSerialized(json) { snapshotJson = json; },
      });
      // With no dirty keys, the JSON used to clone the snapshot is already its fingerprint.
      const baseline = snapshotJson !== undefined && !snapshotJson.includes('"_dirty":')
        ? snapshotJson : options.aiBatch ? fingerprint(record.segs) : undefined;
      const snapshot = { record, fingerprint: baseline, selection: record.view ?? MaweHistory.snapshotEditorSelection(),
        extrasFingerprint: options.aiBatch ? fingerprint({
          hasMarkers: Object.hasOwn(MaweState.project, 'markers'), markers: MaweState.project.markers,
          hasGapRemove: Object.hasOwn(MaweState.project, 'gap_remove'), gapRemove: MaweState.project.gap_remove,
        }) : null };
      if (options.aiBatch) snapshot.unlockHistory = MaweHistory.editorHistory.lockMutations();
      return snapshot;
    },
    hasChanges: snapshot => {
      if (snapshot.record.kind === 'annotation') return MaweHistory.annotationRecordChanged(snapshot.record);
      if (snapshot.record.kind === 'panelText') {
        const cue = MaweHistory.panelTarget(snapshot.record)?.cue;
        const before = snapshot.record.fields;
        return !!cue && (before.text !== cue.text || before.labels?.some((text, i) => text !== cue.items[i].text) === true);
      }
      AsrEditorUtils.refreshSubtitleGroupViews(MaweState.project);
      return panelTextChanged(snapshot)
        || fingerprint(projectSegments()) !== (snapshot.fingerprint ?? fingerprint(snapshot.record.segs))
        || (snapshot.record.kind === 'ai_batch'
        && fingerprint({ hasMarkers: Object.hasOwn(MaweState.project, 'markers'), markers: MaweState.project.markers,
          hasGapRemove: Object.hasOwn(MaweState.project, 'gap_remove'), gapRemove: MaweState.project.gap_remove }) !== snapshot.extrasFingerprint);
    },
    publish(snapshot) {
      if (snapshot.record.kind !== 'panelText' && snapshot.record.kind !== 'annotation') AsrEditorUtils.refreshSubtitleGroupViews(MaweState.project);
      if (snapshot.record.kind !== 'ai_batch' || fingerprint(projectSegments()) !== snapshot.fingerprint) MaweState.changes.projectImportDirty = true;
      if (snapshot.record.kind === 'ai_batch') {
        if (fingerprint(MaweState.project.markers) !== fingerprint(snapshot.record.markers)) MaweState.changes.markersDirty = true;
        if (fingerprint(MaweState.project.gap_remove) !== fingerprint(snapshot.record.gapRemove)) MaweState.changes.gapRemoveDirty = true;
      }
      snapshot.unlockHistory?.();
      const record = MaweHistory.commitRecord(snapshot.record);
      return record;
    },
    restore(snapshot, { dirtyOnly }) {
      snapshot.unlockHistory?.();
      if (dirtyOnly && snapshot.record.kind === 'annotation') return;
      if (dirtyOnly && snapshot.record.kind === 'panelText') {
        const cue = MaweHistory.panelTarget(snapshot.record)?.cue;
        if (cue) {
          if (Object.hasOwn(snapshot.record.fields, '_dirty')) cue._dirty = snapshot.record.fields._dirty;
          else delete cue._dirty;
        }
      } else if (dirtyOnly && snapshot.record.kind !== 'ai_batch') restoreDirtyFlags(projectSegments(), snapshot.record.segs);
      else MaweHistory.applyHistoryRecord({ ...snapshot.record, view: snapshot.selection });
      Object.assign(MaweState.changes, snapshot.record.projectChanges);
      // 恢复（命令取消/无实效提交/面板撤销）会把脏标志拨回快照状态，可能变脏
      // 也可能变清洁；事件只表示「脏态可能已变」，指示器回调按当前状态整体重算。
      MaweState.markProjectDirty();
    },
    notify: (record, notice) => MaweHistory.notifyChange(record, notice),
    refresh: (invalidation, snapshot) => {
      if (snapshot.record.kind === 'ai_batch') MaweHistory.refreshAiBatchViews();
      MaweViewUpdates.invalidate(snapshot.record.kind === 'ai_batch'
        ? { ...invalidation, cueList: true, preview: 'refresh', save: true }
        : { save: true, ...invalidation });
    },
  });
  MaweCommands = Object.freeze({ ...transactions, inspectExternal });
}
