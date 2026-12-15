// Match maw.media.mp3_seek_risk. Skip artwork and text in the ID3 tag.
export async function needsMp3Conversion(file) {
  if (!/\.mp3$/i.test(file.name)) return false;
  const header = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  let offset = 0;
  if (header.length === 10 && String.fromCharCode(...header.slice(0, 3)) === 'ID3') {
    offset = 10 + header.slice(6).reduce((size, byte) => size * 128 + (byte & 127), 0);
  }
  const frame = new Uint8Array(await file.slice(offset, offset + 40).arrayBuffer());
  if (frame.length < 40 || frame[0] !== 255 || (frame[1] & 0xe6) !== 0xe2) return false;
  const mono = (frame[3] >> 6) === 3;
  const side = (frame[1] & 0x18) === 0x18 ? (mono ? 17 : 32) : (mono ? 9 : 17);
  const tag = index => String.fromCharCode(...frame.slice(index, index + 4));
  return tag(4 + side) === 'Xing' || tag(36) === 'VBRI';
}

// File inputs expose no native path. Ask for the project directory in a fresh
// gesture, even if a preceding project checkpoint consumed user activation.
async function projectDirectory(signal) {
  if (!MaweHost.files.hasDirectoryPicker()) throw new Error('浏览器无法写入工程目录，请用 Launcher 生成波形工程。');
  const dialog = document.getElementById('mp3-m4a-dialog');
  const handle = MaweServerSave.projectFileHandle;
  const controls = new AbortController();
  const options = { signal: controls.signal };
  const directory = await new Promise((resolve, reject) => {
    const cancel = () => reject(new DOMException('取消导入', 'AbortError'));
    dialog.addEventListener('cancel', cancel, options);
    dialog.querySelector('.cancel').addEventListener('click', cancel, options);
    dialog.querySelector('.primary').addEventListener('click', () => {
      resolve(MaweHost.files.pickDirectory({ mode: 'readwrite', ...(handle ? { startIn: handle } : {}) }));
      dialog.close();
    }, options);
    signal.addEventListener('abort', cancel, options);
    dialog.showModal();
  }).finally(() => {
    controls.abort();
    dialog.close();
  });
  const serverName = MaweServerSave.serverProjectSavingEnabled()
    ? MaweBoot.SERVER_CONFIG.projectFilePath?.split(/[\\/]/).pop() : '';
  if (handle || serverName) {
    const saved = await directory.getFileHandle(handle?.name || serverName).catch(() => null);
    if (!saved || (handle && !await saved.isSameEntry(handle))) throw new Error('请选择当前工程所在的文件夹。');
  }
  return directory;
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash, 0, 8), n => n.toString(16).padStart(2, '0')).join('');
}

export async function persistMp3(file, signal) {
  const token = MaweBoot.SERVER_CONFIG?.requestToken;
  if (!token || file.size > 512 * 1024 * 1024) {
    throw new Error('请用 Launcher 生成波形工程，再打开生成的 M4A。');
  }
  const directory = await projectDirectory(signal);
  signal.throwIfAborted();
  const prefix = Array.from(file.name.slice(0, -4)).slice(0, 40).join('') + '.mp3-' + await digest(await file.arrayBuffer()) + '-';
  for await (const [name, existing] of directory.entries()) {
    if (!name.startsWith(prefix) || !name.endsWith('.m4a') || existing.kind !== 'file') continue;
    const saved = await existing.getFile();
    if (saved.size <= 512 * 1024 * 1024 && name === prefix + await digest(await saved.arrayBuffer()) + '.m4a') return saved;
  }
  const response = await MaweHost.server.fetch('/api/media/mp3-m4a', {
    method: 'POST', headers: { 'X-MAW-Request-Token': token, 'Content-Type': 'audio/mpeg' },
    body: file, signal, redirect: 'error',
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || '本地转换失败');
  if (response.status !== 200 || Number(response.headers.get('Content-Length')) > 512 * 1024 * 1024) {
    throw new Error('转换结果过大或不完整，请用 Launcher 生成波形工程。');
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength < 512 || String.fromCharCode(...new Uint8Array(bytes, 4, 4)) !== 'ftyp') {
    throw new Error('本地转换未返回有效的 M4A。');
  }
  const name = prefix + await digest(bytes) + '.m4a';
  signal.throwIfAborted();
  const target = await directory.getFileHandle(name, { create: true });
  if ((await target.getFile()).size) throw new Error('目标 M4A 已存在，未覆盖。');
  await MaweHost.files.writeBlob(target, () => {
    signal.throwIfAborted();
    return new Blob([bytes], { type: 'audio/mp4' });
  });
  const saved = await target.getFile();
  if (saved.size !== bytes.byteLength) throw new Error('M4A 未完整写入。');
  return saved;
}
