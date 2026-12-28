// Browser file capabilities. A future desktop host can replace this whole service.
export function createFiles(dependencies) {
  'use strict';
  const { browser, environment } = dependencies;

  // Only project handles are kept for future autosaves. The File System Access
  // API hides paths, so compare the last committed bytes on that very handle.
  const revisions = new WeakMap();
  async function digest(blob) {
    const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return new Uint8Array(bytes).join('.');
  }
  async function checkProject(handle, mode) {
    const file = await handle.getFile();
    if (mode === 'new' && file.size !== 0) {
      throw Object.assign(new Error('请另存为新文件，已有文件未修改。'), { name: 'ProjectTargetExists' });
    }
    if (mode === 'bound' && await digest(file) !== revisions.get(handle)) {
      throw Object.assign(new Error('工程文件已更改'), { name: 'ProjectRevisionConflict' });
    }
  }
  return Object.freeze({
    hasDirectoryPicker: () => typeof browser.showDirectoryPicker === 'function',
    pickDirectory: (options) => browser.showDirectoryPicker(options),
    hasSavePicker: () => typeof browser.showSaveFilePicker === 'function',
    pickSaveFile: (options) => browser.showSaveFilePicker(options),
    async writeBlob(handle, buildBlob, { projectMode = null } = {}) {
      const guarded = projectMode && typeof handle.getFile === 'function';
      const writable = await handle.createWritable(guarded ? { mode: 'exclusive' } : undefined);
      try {
        if (guarded) await checkProject(handle, projectMode);
        const blob = buildBlob();
        const revision = guarded ? await digest(blob) : null;
        await writable.write(blob);
        // Recheck after staging: a non-cooperating app could have edited the file.
        if (guarded) await checkProject(handle, projectMode);
        await writable.close();
        if (guarded) revisions.set(handle, revision);
      } catch (error) {
        try { await writable.abort?.(); } catch (_) {}
        throw error;
      }
    },
    downloadBlob(blob, filename, { separateFrame = false } = {}) {
      const url = environment.URL.createObjectURL(blob);
      const frame = separateFrame ? environment.document.createElement('iframe') : null;
      if (frame) {
        frame.hidden = true;
        environment.document.body.appendChild(frame);
      }
      const target = frame?.contentDocument || environment.document;
      const anchor = target.createElement('a');
      anchor.href = url;
      anchor.download = filename;
      target.body.appendChild(anchor);
      try {
        anchor.click();
      } finally {
        target.body.removeChild(anchor);
        environment.setTimeout(() => {
          environment.URL.revokeObjectURL(url);
          frame?.remove();
        }, 1000);
      }
    },
  });
}
