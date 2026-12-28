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
    if (!record || !project || top() !== record) return null;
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
