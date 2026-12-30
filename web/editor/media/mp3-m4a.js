import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweServerSave } from '../io/editor-server-save.js';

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
  if (handle) {
    const saved = await directory.getFileHandle(handle.name).catch(() => null);
    if (!saved || !await saved.isSameEntry(handle)) throw new Error('请选择当前工程所在的文件夹。');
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
  const bound = MaweServerSave.serverProjectSavingEnabled() && !MaweServerSave.projectFileHandle;
  const directory = bound ? null : await projectDirectory(signal);
  signal.throwIfAborted();
  const headers = { 'X-MAW-Request-Token': token, 'Content-Type': 'audio/mpeg' };
  let prefix = '';
  if (bound) {
    // The server owns the actual directory. A second folder with a same-named
    // project is indistinguishable using browser filenames alone.
    const binding = MaweServerSave.currentServerBinding;
    headers['X-MAW-Binding-Generation'] = String(binding.bindingGeneration);
    headers['X-MAW-Source-Id'] = binding.sourceMediaId;
  } else {
    prefix = Array.from(file.name.slice(0, -4)).slice(0, 40).join('') + '.mp3-' + await digest(await file.arrayBuffer()) + '-';
    for await (const [name, existing] of directory.entries()) {
      if (!name.startsWith(prefix) || !name.endsWith('.m4a') || existing.kind !== 'file') continue;
      const saved = await existing.getFile();
      if (saved.size < 512 || saved.size > 512 * 1024 * 1024) continue;
      const bytes = await saved.arrayBuffer();
      if (String.fromCharCode(...new Uint8Array(bytes, 4, 4)) === 'ftyp'
          && name === prefix + await digest(bytes) + '.m4a') return { file: saved };
    }
  }
  const response = await MaweHost.server.fetch('/api/media/mp3-m4a', {
    method: 'POST', headers, body: file, signal, redirect: 'error',
  });
  if (!response.ok) throw new Error(MAWE_I18N.feedback(await response.json().catch(() => null)) || '本地转换失败');
  if (response.status !== 200 || Number(response.headers.get('Content-Length')) > 512 * 1024 * 1024) {
    throw new Error('转换结果过大或不完整，请用 Launcher 生成波形工程。');
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength < 512 || String.fromCharCode(...new Uint8Array(bytes, 4, 4)) !== 'ftyp') {
    throw new Error('本地转换未返回有效的 M4A。');
  }
  if (bound) {
    const name = decodeURIComponent(response.headers.get('X-MAW-Import-Name') || '');
    if (!/^[^/\\]+\.mp3-[a-f0-9]{16}-[a-f0-9]{16}\.m4a$/.test(name)) throw new Error('工程媒体名称无效。');
    const path = decodeURIComponent(response.headers.get('X-MAW-Import-Path') || '');
    if (!path.endsWith('/' + name) && !path.endsWith('\\' + name)) throw new Error('工程媒体路径无效。');
    return { file: new File([bytes], name, { type: 'audio/mp4' }), path };
  }
  const name = prefix + await digest(bytes) + '.m4a';
  signal.throwIfAborted();
  const existing = await directory.getFileHandle(name).catch(error => {
    if (error.name !== 'NotFoundError') throw error;
    return null;
  });
  if (existing) throw new Error('目标 M4A 已存在，未覆盖。');
  const target = await directory.getFileHandle(name, { create: true });
  if ((await target.getFile()).size) throw new Error('目标 M4A 已存在，未覆盖。');
  try {
    await MaweHost.files.writeBlob(target, () => {
      signal.throwIfAborted();
      return new Blob([bytes], { type: 'audio/mp4' });
    });
  } catch (error) {
    // Only remove the newly created, still empty placeholder.
    try {
      if (!(await target.getFile()).size && await (await directory.getFileHandle(name)).isSameEntry(target)) {
        await directory.removeEntry(name);
      }
    } catch (_) { /* Permission may already have been revoked. */ }
    throw error;
  }
  const saved = await target.getFile();
  if (saved.size !== bytes.byteLength) throw new Error('M4A 未完整写入。');
  return { file: saved };
}
