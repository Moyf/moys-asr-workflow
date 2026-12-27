// A merge correction is a new, ordinary edit: it does not undo the merge,
// change settings, or touch a linked cue that the person did not act on.
export function commitMergeAndCapture(command, invalidation) {
  let record = null;
  command.commit(invalidation, (published) => { record = published; return null; });
  return record;
}

export function showMergeSeparatorNotice(record, correction, track, merged, trackId = null) {
  if (!record || !correction || !merged?.id) return;
  const id = merged.id;
  const readTarget = () => {
    const segments = track === 'main' ? MaweBoot.DATA.segments
      : track === 'extension' ? MaweMultiSubtitleCore.getExtensionTrack(trackId)?.segments
        : MaweBoot.DATA.overlay_track?.segments;
    return segments?.find((cue) => cue.id === id);
  };
  const apply = () => {
    const segment = readTarget();
    const history = MaweHistory.editorHistory;
    const revision = history.version();
    if (!segment || segment.text !== correction.originalText) return false;
    return MaweCommands.run('移除合并分隔', (command) => {
      // The command begin hook can finish a gesture; never rely on a retired
      // object or apply this correction over a newly committed edit.
      if (history.peekUndo() !== record || history.version() !== revision
          || readTarget() !== segment || segment.text !== correction.originalText) {
        command.discard();
        return false;
      }
      segment.text = correction.text;
      // Some merge routes intentionally do not carry items; preserve that
      // representation. Otherwise use the canonical empty-join word items.
      if (Array.isArray(segment.items)) segment.items = correction.items.map((item) => ({ ...item }));
      segment._dirty = true;
      if (track === 'extension') MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
      if (track === 'overlay') MaweBoot.DATA.overlay_track._dirty = true;
      return command.commit({ cueList: true, waveform: 'overlay', preview: 'update' });
    }, { captureView: true });
  };
  const undoAction = MaweHistory.createMergeSeparatorUndo(record, apply);
  if (undoAction) {
    MaweHint.flashHint(/^ +$/.test(correction.separator) ? '已添加中间空格' : '已添加中间字符', 'info', { undoAction });
  }
}
