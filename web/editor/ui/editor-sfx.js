import { MaweBoot } from '../boot/editor-boot.js';
export function ninjaSfxUrl(fileName) {
  const baseUrl = MaweBoot.NINJA_SFX_BASE_URL || MaweBoot.SERVER_CONFIG?.ninjaSfxBaseUrl || 'web/sfx/';
  try {
    return new URL(`${baseUrl}${encodeURIComponent(fileName)}`, document.baseURI).href;
  } catch (_) {
    return `${baseUrl}${encodeURIComponent(fileName)}`;
  }
}

export function ninjaSfxType(fileName) {
  return fileName.endsWith('.opus') ? 'audio/ogg; codecs=opus' : 'audio/ogg';
}

export function createEditorSfxPlayer(fileName) {
  if (typeof Audio !== 'function') return null;
  const player = new Audio();
  player.preload = 'auto';
  player.volume = 0.65;
  const source = document.createElement('source');
  source.src = ninjaSfxUrl(fileName);
  source.type = ninjaSfxType(fileName);
  player.appendChild(source);
  return player;
}
