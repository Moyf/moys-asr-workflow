import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweState } from '../state/editor-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { selectOverlayCueRow } from '../cues/editor-overlay-cue-selection.js';
import { interruptCueListFollowing, scrollCueToCenter } from '../cues/editor-cue-list-anchor.js';
import { seekFromWaveform } from '../cues/editor-text-cleanup.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { getAiRecords } from './editor-ai-batch.js';
import { aiReviewLabel, aiReviewReason } from './editor-ai-review.js';
import { clock, paintAiChanges } from './editor-ai-manuscript.js';

const tr = value => MAWE_I18N.translateText(value);
const states = {
  applied: '已应用', redone: '已重做', undone: '已撤销', skipped: '已跳过',
  cancelled: '已取消', pending: '待核对', rejected: '已拒绝',
};
const actions = {
  add_gap: '移除间隙', add_review: '复核标记', add_marker: '添加标记',
  set_color: '设置颜色', bind_sticker: '绑定表情包', timing: '补字词时间码',
};

function node(tag, cls, text = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}

// Rebuild the index on each visit. A row number or an old timestamp alone
// cannot identify a cue after inserting, deleting or moving subtitles.
function cueIndex() {
  const tracks = new Map();
  for (const track of MaweBoot.DATA.tracks || []) {
    const byId = new Map();
    track.segments.forEach((segment, index) => {
      byId.set(segment.id, byId.has(segment.id) ? null : { track, segment, index });
    });
    tracks.set(track.id, byId);
  }
  return ref => {
    const target = tracks.get(ref?.trackId)?.get(ref?.segmentId);
    if (!target) return null;
    const { track, index } = target;
    if (track.role === 'secondary' && (track !== MaweMultiSubtitleCore.getActiveExtensionTrack()
        || !MaweMultiSubtitleCore.multiSubtitleVisible())) return null;
    if (track.role === 'overlay' && track.enabled === false) return null;
    if (MaweSelection.isHiddenDisabled(index, track.role === 'main' ? 'main' : track)) return null;
    return target;
  };
}

function jump({ track, segment, index }) {
  interruptCueListFollowing();
  let selector;
  if (track.role === 'main') {
    MaweSelection.selectOnly(index);
    MaweSelection.lastClickedIdx = index;
    selector = `.cue[data-idx="${index}"], .multi-dual-cue[data-main-idx="${index}"]`;
  } else if (track.role === 'secondary') {
    MaweSelection.selectOnlyExtension(index, track);
    MaweSelection.lastClickedExtensionIdx = index;
    selector = `.multi-dual-cue[data-ext-idx="${index}"], .multi-extension-cue[data-ext-idx="${index}"]`;
  } else {
    selectOverlayCueRow(index);
    selector = `.cue[data-overlay-idx="${index}"]`;
  }
  const cue = MaweCoreState.container.querySelector(selector);
  if (cue) scrollCueToCenter(cue);
  MaweCoreState.waveformEditor?.revealTime(segment.start, true);
  seekFromWaveform(segment.start / 1000);
}

export function wireAiActivity() {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('ai-activity'));
  const list = document.getElementById('ai-activity-list');
  function render() {
    list.replaceChildren();
    const records = getAiRecords();
    if (!records.length) {
      list.append(node('p', 'activity-empty', tr('暂无 AI 处理记录')));
      return;
    }
    const resolve = cueIndex();
    records.forEach((batch, index) => {
      const group = node('details', 'activity-batch');
      const summary = node('summary', '');
      const time = new Date(batch.time).toLocaleTimeString([], { hour12: false });
      summary.append(node('strong', '', tr(aiReviewLabel(batch.label, batch.source))),
        node('span', 'activity-total', String(batch.results.length)), node('time', '', time));
      group.append(summary);
      list.append(group);
      group.addEventListener('toggle', () => {
        if (!group.open || group.children.length > 1) return;
        for (const result of batch.results) {
          const { detail, action, status } = result;
          const ref = detail || result.target;
          const target = resolve(ref);
          const row = node('button', 'activity-row');
          row.type = 'button';
          row.disabled = !target;
          const meta = node('span', 'activity-meta');
          if (target) meta.append(node('strong', '', '#' + (target.index + 1)));
          if (Number.isFinite(ref?.start)) meta.append(node('time', '', clock(ref.start)));
          const state = node('span', 'activity-state', tr(states[status] || status));
          state.dataset.status = status;
          meta.append(state);
          if (ref && !target) meta.append(node('span', '', tr('字幕已移除或隐藏')));
          const line = node('span', 'activity-change');
          if (detail && ['replace_text', 'structure'].includes(action)) paintAiChanges(line, detail);
          else if (detail) {
            if (actions[action]) meta.append(node('span', '', tr(actions[action])));
            line.textContent = [detail.before, detail.after !== detail.before && detail.after].filter(Boolean).join(' → ');
          } else line.textContent = result.reason ? aiReviewReason(result.reason) : tr('未保留文字摘要');
          row.append(meta, line);
          row.onclick = () => {
            const current = cueIndex()(ref);
            if (!current || MaweState.projectLoadPending) { render(); return; }
            dialog.close();
            jump(current);
          };
          group.append(row);
        }
      });
      group.open = index === 0;
    });
  }
  function open() {
    render();
    dialog.showModal();
    list.scrollTop = 0;
  }
  document.getElementById('ai-activity-toggle').onclick = open;
  document.getElementById('moy-activity').onclick = open;
  document.getElementById('ai-activity-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { if (!dialog.open) list.replaceChildren(); });
  MaweState.observeProjectLoad(() => { if (dialog.open) dialog.close(); });
}
