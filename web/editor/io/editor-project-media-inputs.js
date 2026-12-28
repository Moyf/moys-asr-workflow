import { MaweDom } from '../ui/editor-dom.js';
import { scheduleOnboarding } from '../boot/editor-onboarding.js';
export let MaweProjectMediaInputs;
// 工程与媒体文件输入：input 元素、Blob URL 与媒体选择弹窗。
export function initMaweProjectMediaInputs() {
  // === 打开工程 ===
  const openProjectFileInput = document.getElementById('open-project-file');


  const loadMediaFileInput = document.getElementById('load-media-file');


  const loadSrtFileInput = document.getElementById('load-srt-file');


  const loadLrcFileInput = document.getElementById('load-lrc-file');


  let currentMediaBlobUrl = null;
  let nativeMediaPath = '';
  let pathQueue = Promise.resolve('');

  // pywebview 的 FilesDropped 消息没有请求 ID。串行接收原生回复，
  // 并核对文件元数据，避免换片时串用同名文件的路径。
  function requestNativeMediaPath(file, signal) {
    const host = window.chrome?.webview;
    if (!host?.postMessageWithAdditionalObjects) return Promise.resolve('');
    pathQueue = pathQueue.then(() => {
      if (signal.aborted) return '';
      return new Promise(resolve => {
        function finish(path) {
          clearTimeout(timer);
          host.removeEventListener('message', receive);
          resolve(path);
        }
        function receive({ data }) {
          if (data?.type !== 'mawe-media-file' || data.name !== file.name || data.size !== file.size
              || !Number.isFinite(data.lastModified) || Math.abs(data.lastModified - file.lastModified) > 1) return;
          if (typeof data.path === 'string' && data.path.split(/[\\/]/).at(-1) === file.name) finish(data.path);
        }
        const timer = setTimeout(() => finish(''), 2000);
        host.addEventListener('message', receive);
        try {
          host.postMessageWithAdditionalObjects('FilesDropped', [file]);
        } catch {
          finish('');
        }
      });
    }).catch(() => '');
    return pathQueue;
  }

  let pendingProjectMediaSelection = null;



  function closeProjectMediaModal(clearPending = false) {
    MaweDom.projectMediaModal.classList.remove('show');
    if (clearPending) pendingProjectMediaSelection = null;
    setTimeout(() => scheduleOnboarding(), 0);
  }



  function showProjectMediaModal() {
    MaweDom.projectMediaModal.classList.add('show');
    MaweDom.projectMediaSelectButton.focus();
  }

  MaweProjectMediaInputs = Object.freeze({
    openProjectFileInput,
    loadMediaFileInput,
    loadSrtFileInput,
    loadLrcFileInput,
    get currentMediaBlobUrl() { return currentMediaBlobUrl; },
    set currentMediaBlobUrl(v) {
      currentMediaBlobUrl = v;
      nativeMediaPath = '';
    },
    get nativeMediaPath() { return nativeMediaPath; },
    commitMedia(url, path) {
      currentMediaBlobUrl = url;
      nativeMediaPath = path;
    },
    requestNativeMediaPath,
    get pendingProjectMediaSelection() { return pendingProjectMediaSelection; },
    set pendingProjectMediaSelection(v) { pendingProjectMediaSelection = v; },
    closeProjectMediaModal,
    showProjectMediaModal
  });
}

export function loadSrtFileInput(...args) { return MaweProjectMediaInputs.loadSrtFileInput(...args); }
export function loadMediaFileInput(...args) { return MaweProjectMediaInputs.loadMediaFileInput(...args); }
export function openProjectFileInput(...args) { return MaweProjectMediaInputs.openProjectFileInput(...args); }
export function loadLrcFileInput(...args) { return MaweProjectMediaInputs.loadLrcFileInput(...args); }
export function closeProjectMediaModal(...args) { return MaweProjectMediaInputs.closeProjectMediaModal(...args); }
export function showProjectMediaModal(...args) { return MaweProjectMediaInputs.showProjectMediaModal(...args); }
