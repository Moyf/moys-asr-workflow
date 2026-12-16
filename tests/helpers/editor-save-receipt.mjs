// Keep successful mock responses on the same receipt contract as POST /api/project.
export function saveReceipt({ bindingGeneration, sourceMediaId, contentRevision, backupOnly, saveRequestId }, filename) {
  return { ok: true, filename, saveRequestId, bindingGeneration, sourceMediaId, committed: !backupOnly,
    contentRevision: backupOnly ? contentRevision : 'next-' + contentRevision, warnings: [] };
}
