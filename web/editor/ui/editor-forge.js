import { MaweState } from '../state/editor-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { createEditorSfxPlayer } from './editor-sfx.js';

// Capture timing before the merge replaces the cues/selection. No layout reads here.
export function captureForgeSeam(track, sorted, segments, sourceIndex = null) {
  if (!MaweSettings.EDITOR_SETTINGS.mergeForgeEffect && !MaweSettings.EDITOR_SETTINGS.quickEditAfterMerge) return null;
  const selected = MaweState.selection.indices(track);
  const anchor = MaweState.selection.anchor(track);
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const within = (idx) => Number.isInteger(idx) && idx >= first && idx <= last;
  const index = within(anchor) && selected.has(anchor) && (sourceIndex == null || selected.has(sourceIndex))
    ? anchor : within(sourceIndex) ? sourceIndex : first;
  const edge = index === first ? 'end' : 'start';
  const time = segments[index]?.[edge];
  return Number.isFinite(time) ? { track, time, edge } : null;
}

let pendingFrame = 0;
let burst = null;
const forgeSounds = ['sfx_merge_forge_01.opus', 'sfx_merge_forge_02.opus', 'sfx_merge_forge_03.opus'];
const players = new Map();
let lastSoundIndex = -1;
let activeSound = null;

// Only successful manual merges call this. At most one queued frame, burst and voice;
// no recurring animation loop or pointer/playback listeners.
export function showForgeSeam(seam) {
  if (!seam || document.hidden || !MaweSettings.EDITOR_SETTINGS.mergeForgeEffect) return;
  cancelAnimationFrame(pendingFrame);
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = 0;
    if (!MaweSettings.EDITOR_SETTINGS.mergeForgeEffect || document.hidden) return;
    const waveform = MaweCoreState.waveformEditor;
    const point = waveform?.getSplitPointAtTime?.(seam.time, seam.track, seam.edge);
    const clip = point && waveform.scroll?.getBoundingClientRect();
    if (!clip || !clip.width || !clip.height) return;
    const { clientX: x, clientY: y } = point;
    if (x < Math.max(0, clip.left) || x > Math.min(innerWidth, clip.right)
      || y < Math.max(0, clip.top) || y > Math.min(innerHeight, clip.bottom)) return;

    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      burst?.remove();
      burst = document.createElement('div');
      burst.className = 'merge-forge-sparks';
      burst.setAttribute('aria-hidden', 'true');
      burst.style.left = x + 'px';
      burst.style.top = y + 'px';
      for (const [dx, dy] of [[-35,-12],[-25,-31],[-9,-36],[9,-28],[23,-30],[34,-9],[21,7],[-18,8]]) {
        const spark = document.createElement('i');
        spark.style.setProperty('--dx', dx + 'px');
        spark.style.setProperty('--dy', dy + 'px');
        burst.appendChild(spark);
      }
      const current = burst;
      current.addEventListener('animationend', () => {
        current.remove();
        if (burst === current) burst = null;
      }, { once: true });
      document.body.appendChild(current);
    }
    // Avoid only the previous variant, so three samples do not form a fixed cycle.
    try {
      const candidates = forgeSounds.map((_, index) => index).filter(index => index !== lastSoundIndex);
      const index = candidates[Math.floor(Math.random() * candidates.length)];
      let sound = players.get(index);
      if (!sound) {
        sound = createEditorSfxPlayer(forgeSounds[index]);
        if (sound) players.set(index, sound);
      }
      if (sound) {
        activeSound?.pause();
        activeSound = sound;
        lastSoundIndex = index;
        try { sound.currentTime = 0; } catch (_) { /* The first decode may still be pending. */ }
        sound.play()?.catch(() => {});
      }
    } catch (_) { /* Audio restrictions must never break an edit. */ }
  });
}
