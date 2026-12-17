// A toast refers to a particular history entry in a particular editing session.
// Even if a later Undo reveals the same entry, its old toast never becomes live again.
export function createScopedUndoNotice({ top, revision, scope, fingerprint, blocked, apply }) {
  let current = null;

  function expire() {
    const old = current;
    current = null;
    old?.expired?.();
  }

  function matches(state, compareContent) {
    const now = scope();
    return now !== null && now.length === state.scope.length
      && now.every((value, index) => value === state.scope[index])
      && top() === state.record && revision() === state.revision
      && (!compareContent || fingerprint() === state.fingerprint);
  }

  function refresh(compareContent = false) {
    if (current && !matches(current, compareContent)) expire();
  }

  function issue(record, applyAction = apply) {
    const project = scope();
    if (!record || !project || top() !== record || typeof applyAction !== 'function') return null;
    expire();
    const state = { record, scope: project, revision: revision(), fingerprint: fingerprint(), expired: null };
    current = state;
    return Object.freeze({
      subscribe(listener) {
        if (current === state) state.expired = listener;
        else listener();
      },
      release() { if (current === state) expire(); },
      execute() {
        if (current !== state) return false;
        if (!matches(state, true) || blocked()) {
          expire();
          return false;
        }
        // Consume before applying so a synchronous subscriber or second click cannot replay it.
        expire();
        return applyAction(state.record);
      },
    });
  }

  return Object.freeze({ issue, refresh });
}

// Count actual shifts by stable cue ID; shortened/removed followers are reported separately.
export function countShiftedCues(before, after, { frameMode = false } = {}) {
  const tracks = project => new Map([
    ['main', project?.segments || []],
    ['overlay', project?.overlay_track?.segments || []],
    ...(project?.multi_subtitle?.tracks || []).map(track => ['extension:' + track.id, track.segments || []]),
  ]);
  let count = 0;
  const previous = tracks(before);
  for (const [name, cues] of tracks(after)) {
    const earlier = new Map((previous.get(name) || []).map(cue => [cue.id, cue]));
    for (const cue of cues) {
      const original = cue?.id && earlier.get(cue.id);
      if (!original) continue;
      // Millisecond projects also carry rounded shadow frame positions.
      const hasFrames = frameMode && [cue.start_frame, cue.end_frame, original.start_frame, original.end_frame].every(Number.isSafeInteger);
      const [start, end] = hasFrames ? ['start_frame', 'end_frame'] : ['start', 'end'];
      const delta = cue[start] - original[start];
      const endDelta = cue[end] - original[end];
      const epsilon = hasFrames ? 0 : 1e-6;
      if (Number.isFinite(delta) && Math.abs(delta) > epsilon && Math.abs(endDelta - delta) <= epsilon) count++;
    }
  }
  return count;
}
