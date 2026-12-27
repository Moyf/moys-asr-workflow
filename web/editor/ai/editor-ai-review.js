import { addReviewAudio, reviewShortcut, stopReviewAudio, reviewViews, renderManuscript } from './editor-ai-manuscript.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweAiPreview } from './editor-ai-preview.js';
import { captureCue, readCurrentCue, resolveAssetPreview, verifyAssetSelection } from './editor-ai-operations.js';
import { reviewTools } from './editor-ai-review-tools.js';
import { planAiGap } from './editor-ai-gap.js';

let pending = null;
const t = (zh, en) => MAWE_I18N?.language === 'en' ? en : zh;
const actionNames = {
  replace_text: ['改文字', 'Text'], set_color: ['改颜色', 'Color'],
  add_review: ['加复核', 'Review note'], add_marker: ['加标记', 'Marker'],
  add_gap: ['移除间隙', 'Gap removal'], bind_sticker: ['绑定贴纸', 'Sticker'],
};
const statusNames = {
  ok: ['可应用', 'Ready'], warning: ['需单独勾选', 'Select individually'],
  conflict: ['有冲突', 'Conflict'], invalid: ['无效', 'Invalid'],
};
const reasons = {
  expired: ['连接已失效', 'Connection expired'],
  not_authorized: ['未授权或快照已失效。若已授权，请重新读取或重发任务。', 'Not authorized or the snapshot is no longer valid. If already authorized, refresh the context or resend the task.'],
  target_unavailable: ['字幕不可用', 'Subtitle unavailable'],
  target_changed: ['字幕已变化', 'Subtitle changed'],
  invalid_target: ['无法识别目标字幕', 'The target cue could not be identified.'],
  unsupported_action: ['不支持此操作', 'This action is not supported.'],
  draft_active: ['字幕有未提交的编辑', 'Subtitle has an unsaved draft'],
  duplicate_operation: ['操作重复', 'Duplicate operation'],
  invalid_value: ['内容为空或超长', 'Empty or oversized value'],
  unchanged: ['没有变化', 'No change'],
  project_changed: ['工程已变更', 'Project changed'],
  cue_missing: ['字幕已不存在', 'Cue no longer exists'],
  timing_changed: ['时间已变更', 'Timing changed'],
  text_changed: ['文字或字词已变更', 'Text or words changed'],
  word_timing_not_synced: ['字词时间可能无法同步', 'Word timing may be out of sync'],
  cleanup_scope_exists: ['此处已有清理记录', 'This cue already has cleanup data'],
  asset_unavailable: ['素材不可用', 'Asset unavailable'],
  group_has_other_members: ['会影响同组其他字幕', 'Would affect other cues in this group'],
  speaker_mode: ['说话人模式不支持此操作', 'Unavailable in speaker mode'],
  bound_color_targets: ['其他字幕引用了此颜色', 'Other cues reference this color'],
  palette_changed: ['色板已变更', 'Palette changed'],
  color_not_in_palette: ['色板中无唯一匹配', 'No unique palette match'],
  invalid_color: ['颜色格式无效', 'Invalid color format'],
  color_changed: ['颜色已变更', 'Color changed'],
  sticker_changed: ['贴纸已变更', 'Sticker changed'],
  text_gap_dependency: ['同条字幕改字会影响间隙定位', 'Text edits affect gap alignment'],
  gap_main_track_only: ['仅支持主轨', 'Main track only'],
  gap_disabled_cue: ['字幕已禁用', 'Subtitle is disabled'],
  gap_unicode_boundary_unavailable: ['无法检查字符边界', 'Unable to check character boundaries'],
  gap_ambiguous_cue_id: ['字幕标识重复', 'Ambiguous cue ID'],
  gap_overlaps_cue: ['时段与其他字幕重叠', 'Interval overlaps another cue'],
  gap_changed: ['已有间隙发生变化', 'Existing gaps changed'],
  gap_overlap: ['与已有间隙重叠', 'Overlaps an existing gap'],
  gap_missing_word_timings: ['缺少字词时间', 'Missing word timing'],
  gap_unreliable_words: ['字词与字幕不匹配', 'Words do not match the cue'],
  gap_text_not_found: ['找不到指定文字', 'Text not found'],
  gap_ambiguous_text: ['指定文字出现多次', 'Text occurs more than once'],
  gap_partial_word: ['未对齐完整字词', 'Partial word selection'],
  gap_unreliable_timings: ['字词时间不可靠', 'Unreliable word timing'],
  invalid_gap_word_ids: ['字词标识无效或不连续', 'Invalid or nonconsecutive word IDs'],
  invalid_gap_request: ['请用文字或连续字词指定一个移除区间', 'Specify one interval using text or consecutive words.'],
  invalid_gap_text: ['指定移除的文字为空或过长', 'The text to remove is empty or too long.'],
  invalid_timing: ['时间无效', 'Invalid timing'],
  invalid_operation: ['操作无效', 'Invalid operation'],
  group_missing: ['分组已不存在', 'Group missing'],
  invalid_groups: ['分组无效', 'Invalid groups'],
  cancelled: ['已取消', 'Cancelled'],
  not_selected: ['未勾选', 'Not selected'],
  not_applied: ['未产生变更', 'No change applied'],
  batch_failed: ['整批失败并回滚', 'Batch failed and was rolled back'],
  busy: ['编辑或核对正在进行', 'Editing or review is in progress'],
};
export function aiReviewReason(reason) {
  return Object.hasOwn(reasons, reason) ? t(...reasons[reason])
    : t('无法确认此建议，请重新检查', 'Could not verify this suggestion. Check again.');
}
export function aiReviewLabel(label, source) {
  return source === 'external' && label === 'AI 编辑' ? t('AI 编辑', 'AI edit') : label;
}
export function aiRecordDescription(detail, action) {
  if (!detail) return '';
  const before = detail.before || '', after = detail.after || '';
  if (action === 'add_gap') {
    const range = Number.isFinite(detail.start) && Number.isFinite(detail.end) && detail.end > detail.start
      ? `${(detail.start / 1000).toFixed(3)}–${(detail.end / 1000).toFixed(3)}s · ` : '';
    return ` · ${range}${before} · ${t(`跳过「${after}」`, `Skip “${after}”`)}`;
  }
  const time = Number.isFinite(detail.start) ? `${(detail.start / 1000).toFixed(3)}s · ` : '';
  return ` · ${time}${before}${action === 'replace_text' ? ' → ' : ' · '}${after}`;
}
const nameOf = action => t(...actionNames[action]);
const eligible = row => row.status === 'ok' || row.status === 'warning';

function node(tag, cls = '', text = '') {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.textContent = text;
  return el;
}
function button(text, run) {
  const el = node('button', '', text);
  el.type = 'button';
  el.addEventListener('click', run);
  return el;
}
function timestamp(ms) {
  const pad = n => String(n).padStart(2, '0');
  return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(pad).join(':') + '.' + String(ms % 1000).padStart(3, '0');
}
function gapInterval(row) {
  if (!eligible(row) || row.op.action !== 'add_gap') return '';
  const cue = readCurrentCue(row.op.target)?.cue;
  const range = cue && planAiGap(cue, row.op).range;
  return range ? `${timestamp(range.start)} → ${timestamp(range.end)}` : '';
}
function modal(title, dismiss, shortcut = null) {
  const dialog = node('dialog', 'air-dialog');
  dialog.setAttribute('aria-label', title);
  dialog.setAttribute('data-ai-preview-content', '');
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  for (const type of ['keydown', 'keyup', 'keypress']) {
    dialog.addEventListener(type, event => {
      event.stopPropagation();
      if (type !== 'keydown' || event.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); dismiss(); }
      shortcut?.(event);
      if (event.key !== 'Tab') return;
      const controls = [...dialog.querySelectorAll('button:enabled, input:enabled, textarea:enabled')];
      const first = controls[0], last = controls.at(-1);
      if (event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    });
  }
  return dialog;
}

// Draw only onto a disposable surface. Never seek, clone a media URL or alter
// the live subtitle overlay as a side effect of opening an effect preview.
function effect(row, loaded, failed) {
  const box = node('figure', 'air-effect');
  const stage = node('div', 'air-stage');
  const caption = node('figcaption', '', t('字幕示意', 'Subtitle sample'));
  box.append(stage, caption);
  const video = /** @type {HTMLVideoElement | null} */ (document.getElementById('player'));
  if (video?.videoWidth && video.videoHeight && video.readyState >= 2) {
    try {
      const canvas = node('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const scale = Math.min(640 / video.videoWidth, 360 / video.videoHeight);
      const w = video.videoWidth * scale, h = video.videoHeight * scale;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, (640 - w) / 2, (360 - h) / 2, w, h);
      ctx.getImageData(0, 0, 1, 1); // Discard tainted frames.
      stage.append(canvas);
      caption.textContent = t('当前画面示意', 'Current frame sample');
    } catch { /* Audio, unavailable or cross-origin frame. */ }
  }
  const captured = captureCue(row.op.target);
  if (!captured) throw new Error('Missing cue');
  const subtitle = node('span', '', captured.cue.text || t('字幕示例', 'Sample subtitle'));
  const appearance = MaweAppearance.getSubtitleAppearance();
  const secondary = captured.role === 'secondary';
  const overlay = document.getElementById(secondary ? 'overlay-extension-text' : 'overlay-main-text');
  if (overlay) subtitle.style.fontFamily = getComputedStyle(overlay).fontFamily;
  subtitle.style.color = (secondary ? MaweAppearance.getExtensionSubtitleAppearance().color : appearance.color) || '#fff';
  if (row.op.action === 'set_color') {
    const color = row.op.color;
    const swatch = node('b', 'air-swatch', color);
    swatch.style.borderInlineStartColor = color;
    box.append(swatch);
    if (MaweSettings.EDITOR_SETTINGS.assMode) {
      caption.textContent = t('仅示意标注色，播放效果取决于 ASS 样式。', 'Annotation color only. Playback depends on ASS styles.');
    } else if (secondary || appearance.color_underline === false) {
      caption.textContent = secondary
        ? t('仅修改标注，副字幕播放时仍用基础色。', 'Annotation only. Secondary subtitles keep their base color during playback.')
        : t('仅修改标注，播放时的颜色预览已关闭。', 'Annotation only. Playback color preview is off.');
    } else if (appearance.color_style === 'text') subtitle.style.color = color;
    else if (appearance.color_style === 'stroke') {
      subtitle.style.webkitTextStroke = `0.125em ${color}`;
      subtitle.style.paintOrder = 'stroke fill';
    } else subtitle.style.textDecoration = `underline 0.13em ${color}`;
  } else {
    const unavailable = () => { caption.textContent = t('贴纸预览不可用', 'Sticker preview unavailable'); failed(); };
    try {
      const path = resolveAssetPreview(row.op.assetId);
      const url = new URL(path, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/stickers/') || !path) unavailable();
      else {
        const img = node('img');
        img.alt = row.after;
        img.crossOrigin = 'anonymous';
        img.referrerPolicy = 'no-referrer';
        caption.textContent = t('正在加载贴纸…', 'Loading sticker…');
        img.onload = () => {
          if (box.isConnected === false) return;
          if (!img.naturalWidth) { unavailable(); return; }
          caption.textContent = t('贴纸示意', 'Sticker sample');
          loaded(path);
        };
        img.onerror = () => { if (box.isConnected !== false) { img.remove(); unavailable(); } };
        img.src = url.href;
        stage.append(img);
      }
    } catch { unavailable(); }
  }
  stage.append(subtitle);
  return box;
}

function comparison(row) {
  const box = node('div', 'air-compare');
  const diff = row.op.action === 'replace_text' && row.before.length + row.after.length <= 4000
    ? AsrEditorUtils?.buildTimedTextDiff?.(row.before, row.after) : null;
  for (const key of ['before', 'after']) {
    const field = node('div');
    const value = node('div', 'air-value', row[key] || '—');
    if (diff?.[key]?.length) {
      value.replaceChildren(...diff[key].map(part => node('span', 'timed-text-edit-diff-part ' + part.kind, part.text)));
    }
    field.append(node('small', '', key === 'before' ? t('原文 / 当前', 'Before') : t('修改后', 'After')), value);
    box.append(field);
  }
  return box;
}

export function hasAiReview() { return pending !== null; }

export function closeAiReview(batchId) {
  if (!pending || pending.batchId !== batchId) return;
  const current = pending;
  pending = null;
  current.dispose();
}

export function showAiReview({ batchId, label, source, rows, refresh, apply, cancel }) {
  if (pending || MaweAiPreview?.hasPending() || !rows?.length) return false;
  let refreshRisks;
  const drafts = rows.map(row => ({ ...row, checked: row.status === 'ok' && row.checked !== false }));
  const view = { manuscript: false, active: null };
  let intervals = new Map(drafts.map(row => [row.id, gapInterval(row)]));
  let filter = '', confirmation = null, scroll = 0;
  let verifying = false, editVersion = 0, appliedCount = 0;
  const previewed = new Map(), failed = new Set(), previewButtons = new Map();
  const staleAssets = new Set();
  const needsEffect = row => ['set_color', 'bind_sticker'].includes(row.op.action);
  const available = row => eligible(row) && !failed.has(row.id);
  const title = () => t('核对 AI 建议', 'Review AI suggestions');
  const dialog = modal(title(), later, event => {
    if (!verifying && !confirmation) reviewShortcut(event, view, visible());
  });
  const isCurrent = () => pending === review && dialog.isConnected;
  const entry = button('', open);
  entry.className = 'air-entry';
  entry.hidden = true;
  entry.setAttribute('aria-haspopup', 'dialog');
  entry.setAttribute('data-ai-preview-content', '');
  const list = node('div', 'air-list');
  const notice = node('div', 'air-notice');
  notice.setAttribute('role', 'status');
  const all = node('input');
  all.type = 'checkbox';
  const submit = button('', () => commit(false));
  submit.className = 'air-primary';
  const visible = () => drafts.filter(row => (!filter || row.op.action === filter) && reviewTools.visible(row, view));
  const selected = () => drafts.filter(row => row.checked && available(row) && reviewTools.visible(row, view));
  function sync() {
    const ready = visible().filter(row => row.status === 'ok' && available(row));
    const count = selected().length;
    all.disabled = !ready.length;
    all.checked = ready.length > 0 && ready.every(row => row.checked);
    all.indeterminate = !all.checked && ready.some(row => row.checked);
    submit.disabled = verifying || !count;
    submit.textContent = t(`应用已选 ${count} 项`, `Apply ${count} selected`);
  }
  all.onchange = () => {
    editVersion++;
    for (const row of visible()) if (row.status === 'ok' && available(row)) row.checked = all.checked;
    renderList();
  };
  function editDraft(row, value) {
    editVersion++;
    row.after = value;
    row.op = { ...row.op, text: value };
    refreshRisks?.(row);
  }
  function seekCue(row) {
    if (MaweMediaPlayback.seekMediaTo(row.start / 1000)) later();
  }
  function card(row) {
    const item = node('article', 'air-card');
    item.dataset.status = row.status;
    const head = node('div', 'air-bar');
    const select = node('label');
    const check = node('input');
    check.type = 'checkbox';
    check.disabled = !available(row);
    check.checked = row.checked;
    check.onchange = () => { editVersion++; row.checked = check.checked; sync(); };
    select.append(check, node('strong', '', nameOf(row.op.action)));
    head.append(select);
    const role = row.trackRole === 'main' ? t('主轨', 'Main')
      : row.trackRole === 'secondary' ? t('副轨', 'Secondary')
        : row.trackRole === 'overlay' ? t('叠加轨', 'Overlay') : t('轨道', 'Track');
    const { track_id, segment_id } = row.op.target;
    head.append(node('small', '', `${role} ${track_id} · ${t('字幕', 'Cue')} ${segment_id}`));
    if (Number.isFinite(row.start)) {
      const seek = button(timestamp(row.start), () => seekCue(row));
      seek.title = t('定位到字幕，保留核对草稿', 'Go to cue and keep drafts');
      head.append(seek);
    }
    addReviewAudio(item, head, row, view);
    const status = node('span', 'air-status', t(...statusNames[row.status]));
    const risk = node('span', 'ai-risk-badge', reviewTools.risk(row));
    risk.hidden = !risk.textContent;
    head.append(status, risk);
    item.append(head);
    if (row.reason) item.append(node('div', 'air-reason', aiReviewReason(row.reason)));
    const changes = comparison(row);
    item.append(changes);
    if (row.op.action === 'replace_text') {
      const edit = node('textarea');
      edit.rows = 2;
      edit.maxLength = 4000;
      edit.value = row.after;
      edit.setAttribute('aria-label', t('编辑建议文字', 'Edit proposed text'));
      edit.oninput = () => {
        editDraft(row, edit.value);
        risk.textContent = reviewTools.risk(row);
        risk.hidden = !risk.textContent;
        sync();
        changes.replaceChildren(...comparison(row).childNodes);
      };
      item.append(edit);
    }
    if (row.op.action === 'add_gap') {
      const interval = intervals.get(row.id);
      item.append(node('small', '', interval
        ? t(`标记跳过区间 ${interval}，保留原媒体和源字幕。`, `Mark ${interval} to skip. Source media and subtitles stay intact.`)
        : t('无法确定移除时段，将跳过此项。', 'No reliable interval. This item will be skipped.')));
    }
    if (eligible(row) && needsEffect(row)) {
      let sample;
      const failure = t('预览失败，已跳过此项', 'Preview failed. Item excluded.');
      const fail = () => {
        failed.add(row.id);
        status.textContent = notice.textContent = failure;
        check.disabled = preview.disabled = true;
        check.checked = row.checked = false;
        sync();
      };
      const ready = (path = '') => {
        previewed.set(row.id, path);
        status.textContent = t('已展示预览', 'Preview shown');
      };
      const preview = button(t('预览效果', 'Preview effect'), () => {
        editVersion++;
        if (sample) { sample.remove(); sample = null; }
        else {
          previewed.delete(row.id);
          try {
            sample = effect(row, ready, fail);
            item.append(sample);
            if (row.op.action === 'set_color') ready();
            sample.scrollIntoView?.({ block: 'nearest' });
          } catch { fail(); }
        }
        preview.setAttribute('aria-expanded', String(!!sample));
      });
      if (failed.has(row.id)) { status.textContent = failure; preview.disabled = true; }
      else if (previewed.has(row.id)) status.textContent = t('已展示预览', 'Preview shown');
      else status.textContent = t('需预览', 'Preview required');
      previewButtons.set(row.id, preview);
      preview.setAttribute('aria-expanded', 'false');
      item.append(preview);
    }
    return item;
  }
  function renderList(top = list.scrollTop) {
    if (!isCurrent()) return;
    previewButtons.clear();
    if (view.manuscript) {
      // Unauthorized operations still have a target and payload. Never use them
      // to reconstruct missing text or identity in this view.
      const rows = visible().map(row => row.trackRole ? row : {
        id: row.id, status: row.status, reason: row.reason, before: '', after: '', checked: false, readOnly: true,
      });
      renderManuscript(list, rows, view, {
        available: row => !row.readOnly && available(row), edit: editDraft, seek: seekCue,
        hint: row => row.trackRole && ['invalid_value', 'unchanged'].includes(row.reason)
          ? MAWE_I18N.translateText('修正后请点“重新检查”，再选用这句。') : '',
        select(row, checked) { editVersion++; row.checked = checked; sync(); },
        reason(row) {
          const status = row.status === 'ok' ? '' : t(...statusNames[row.status]);
          return [status, reviewTools.risk(row), row.reason && aiReviewReason(row.reason)].filter(Boolean).join(' · ');
        },
      });
    } else list.replaceChildren(...visible().map(card));
    list.scrollTop = top;
    sync();
  }
  function recheck() {
    if (!isCurrent()) return false;
    const old = new Map(drafts.map(row => [row.id, row]));
    const fresh = refresh(drafts.map(row => ({ ...row })));
    // An expired grant can synchronously dispose this review during refresh.
    if (!isCurrent()) return false;
    const nextIntervals = new Map(fresh.map(row => [row.id, gapInterval(row)]));
    let changed = false;
    const updated = fresh.map(row => {
      const prev = old.get(row.id);
      if (row.op.action === 'bind_sticker' && staleAssets.has(row.op.assetId) && eligible(row)) {
        row = { ...row, status: 'conflict', reason: 'asset_unavailable' };
      }
      if (row.trackRole && prev?.trackRole === row.trackRole && row.reason === 'invalid_value'
          && row.op.action === 'replace_text' && !row.before) row = { ...row, before: prev.before };
      const different = intervals.get(row.id) !== nextIntervals.get(row.id)
        || (row.op.action === 'bind_sticker' && previewed.has(row.id)
          && previewed.get(row.id) !== resolveAssetPreview(row.op.assetId))
        || prev?.op.assetId !== row.op.assetId
        || ['status', 'reason', 'before', 'after', 'start'].some(key => prev?.[key] !== row[key]);
      if (prev?.checked && different) changed = true;
      if (different) previewed.delete(row.id);
      const checked = !!prev?.checked && available(row) && !(row.status === 'warning' && different);
      return { ...row, checked };
    });
    // Keep the tools' live array across refreshes and partial applications.
    drafts.splice(0, drafts.length, ...updated);
    refreshRisks?.(null);
    intervals = nextIntervals;
    renderList();
    notice.textContent = changed ? t('已选建议有变化，请重新核对。', 'Selected suggestions changed. Review again.')
      : t('已重新检查', 'Checked again');
    return !changed;
  }
  function closeConfirmation() {
    confirmation?.close();
    confirmation?.remove();
    confirmation = null;
  }
  async function commit(confirmed) {
    if (verifying || confirmation || !dialog.open) return;
    if (!recheck() || !selected().length) return;
    const unseen = selected().find(row => needsEffect(row) && !previewed.has(row.id));
    if (unseen) {
      filter = unseen.op.action;
      render();
      notice.textContent = t('请核对预览，再点应用。', 'Check the preview, then apply again.');
      const preview = previewButtons.get(unseen.id);
      preview.focus();
      preview.click();
      return;
    }
    const gaps = selected().filter(row => row.op.action === 'add_gap');
    if (gaps.length && !confirmed) {
      const heading = t('确认移除间隙', 'Confirm gap removal');
      confirmation = modal(heading, closeConfirmation);
      confirmation.classList.add('air-confirm');
      const actions = node('div', 'air-bar');
      const back = button(t('返回核对', 'Back to review'), closeConfirmation);
      const proceed = button(t('确认应用', 'Confirm and apply'), () => { closeConfirmation(); commit(true); });
      proceed.className = 'air-primary';
      actions.append(back, proceed);
      confirmation.append(node('h3', '', heading), node('div', '', t(
        '标记以下区间，保留原媒体和源字幕。开启跳过空隙播放时才会跳过，去空隙导出时才会压缩时间。普通字幕导出仅隐藏生效区间完整覆盖的目标字词，保留原时轴。确认后也会应用其他已选建议。',
        'Mark these intervals without changing source media or subtitles. Playback skips them only with gap skipping on. Only gap-removed exports shorten the timeline. Regular subtitle exports keep original timing and hide only target words fully covered by active gaps. Other selected suggestions will also apply.')),
      node('div', 'air-value', gaps.map(row => intervals.get(row.id) || t('无法定位，将跳过', 'Unresolved, will skip')).join('\n')), actions);
      document.body.append(confirmation);
      confirmation.showModal();
      back.focus();
      return;
    }
    const ids = selected().filter(row => row.op.action === 'bind_sticker').map(row => row.op.assetId);
    if (ids.length) {
      // A second window can switch the server's library while this page still
      // shows the old image. Only commit the exact review the user confirmed.
      const version = editVersion;
      const snapshot = JSON.stringify(drafts);
      verifying = true;
      sync();
      notice.textContent = t('正在核对贴纸库…', 'Checking the sticker library…');
      let valid = false;
      try { valid = await verifyAssetSelection(ids) === true; }
      catch { /* A failed request cannot establish which library is active. */ }
      verifying = false;
      if (!isCurrent()) return;
      if (!valid) ids.forEach(id => staleAssets.add(id));
      sync();
      if (!dialog.open) return;
      if (valid && version !== editVersion) {
        notice.textContent = t('核对内容已变化，请重新确认。', 'Review changed. Confirm again.');
        return;
      }
      const unchanged = recheck();
      if (!isCurrent() || !dialog.open) return;
      if (!valid) {
        notice.textContent = t('素材不可用，请重新读取贴纸库。其他建议可重新确认。',
          'Asset unavailable. Reload the sticker library or confirm the remaining suggestions.');
        return;
      }
      if (!unchanged || snapshot !== JSON.stringify(drafts)
          || selected().some(row => needsEffect(row) && !previewed.has(row.id))) {
        notice.textContent = t('核对内容已变化，请重新确认。', 'Review changed. Confirm again.');
        return;
      }
    }
    const applied = apply(selected(), {
      gapConfirmed: confirmed,
      keepRemaining: drafts.some(row => available(row) && (!row.checked || !reviewTools.visible(row, view))),
    });
    if (!isCurrent()) return;
    if (applied === true) closeAiReview(batchId);
    else if (applied?.remaining) {
      appliedCount += applied.applied;
      view.riskOnly = false;
      filter = '';
      scroll = 0;
      editVersion++;
      recheck();
      if (!isCurrent()) return;
      render();
      notice.textContent = t('本次已应用 ' + applied.applied + ' 项，剩余建议已保留。', 'Applied ' + applied.applied + ' items. Remaining suggestions were kept.');
    }
    else notice.textContent = t('请先完成面板编辑，重新核对后再试。', 'Finish editing in the panel, then review and try again.');
  }
  function render() {
    entry.textContent = t(`查看 AI 建议 · ${drafts.length}`, `Review AI suggestions · ${drafts.length}`);
    dialog.setAttribute('aria-label', title());
    const header = node('div', 'air-bar');
    header.append(node('h3', '', title()), node('span', '', source === 'external'
      ? t('外部 AI', 'External AI') : t('内置 AI', 'Built-in AI')), node('span', '', aiReviewLabel(label, source)));
    const filters = node('div', 'air-bar');
    for (const action of ['', ...new Set(drafts.map(row => row.op.action))]) {
      const count = drafts.filter(row => !action || row.op.action === action).length;
      const choice = button((action ? nameOf(action) : t('全部', 'All')) + ' · ' + count, () => {
        filter = action;
        for (const el of filters.children) if (el.tagName === 'BUTTON') el.setAttribute('aria-pressed', String(el === choice));
        renderList(0);
      });
      choice.setAttribute('aria-pressed', String(filter === action));
      filters.append(choice);
    }
    refreshRisks = reviewTools.attach(filters, view, drafts, () => { filter = ''; render(); }, edits => {
      if (!isCurrent() || verifying) return;
      for (const { row, value } of edits) {
        if (!drafts.includes(row)) continue;
        editDraft(row, value);
        row.checked = row.status === 'ok';
      }
      recheck();
      if (isCurrent()) render();
    });
    header.append(reviewViews(view, drafts.every(row => row.op.action === 'replace_text'), () => renderList(0)));
    const controls = node('div', 'air-bar');
    const select = node('label');
    select.append(all, node('span', '', t('全选当前可应用项', 'Select visible ready items')));
    controls.append(select, button(t('重新检查', 'Refresh'), () => { editVersion++; recheck(); }), notice);
    const footer = node('div', 'air-bar air-footer');
    footer.append(button(appliedCount ? t('丢弃剩余建议', 'Discard remaining') : t('取消全部', 'Discard all'), () => {
      if (!isCurrent()) return;
      closeAiReview(batchId);
      cancel();
    }),
      button(t('稍后查看', 'Review later'), later), submit);
    dialog.replaceChildren(header, filters, controls, list, footer);
    renderList(scroll);
  }
  function later() {
    stopReviewAudio(view);
    editVersion++;
    scroll = list.scrollTop;
    entry.hidden = false;
    dialog.close();
    list.replaceChildren();
  }
  function open() {
    if (!isCurrent()) return;
    entry.hidden = true;
    if (dialog.childNodes.length) recheck();
    if (!isCurrent()) return;
    render();
    dialog.showModal();
    list.scrollTop = scroll;
    dialog.querySelector('[aria-pressed="true"]').focus();
  }
  function languageChanged() {
    if (!isCurrent()) return;
    if (confirmation) closeConfirmation();
    scroll = dialog.open ? list.scrollTop : scroll;
    notice.textContent = '';
    render();
    if (dialog.open) dialog.querySelector('[aria-pressed="true"]').focus();
  }
  const review = { batchId, dispose() {
    view.terms?.close();
    stopReviewAudio(view);
    document.removeEventListener('mawe:languagechange', languageChanged);
    closeConfirmation();
    dialog.close();
    dialog.remove();
    entry.remove();
  } };
  pending = review;
  try {
    const tools = document.querySelector?.('.main-toolbar .toolbar-utility-group');
    if (tools) tools.prepend(entry);
    else (document.getElementById('ai-preview-entry')?.parentElement || document.body).append(entry);
    document.body.append(dialog);
    document.addEventListener('mawe:languagechange', languageChanged);
    open();
    return true;
  } catch (error) {
    closeAiReview(batchId);
    throw error;
  }
}
