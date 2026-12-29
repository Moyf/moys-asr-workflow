// Keep successful mock responses on the same receipt contract as POST /api/project.
export function saveReceipt({ bindingGeneration, sourceMediaId, contentRevision, backupOnly, saveRequestId,
  createNew = false, filename: requestedName }, filename) {
  if (createNew) {
    return { ok: true, filename: requestedName, saveRequestId, committed: true, createdNew: true,
      bindingGeneration: bindingGeneration + 1, sourceMediaId: 'next-' + sourceMediaId,
      previousBinding: { bindingGeneration, sourceMediaId, contentRevision },
      contentRevision: 'next-' + contentRevision, warnings: [] };
  }
  return { ok: true, filename, saveRequestId, bindingGeneration, sourceMediaId, committed: !backupOnly,
    contentRevision: backupOnly ? contentRevision : 'next-' + contentRevision, warnings: [] };
}
