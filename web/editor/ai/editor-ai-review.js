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
const actionNames = {
  replace_text: () => MAWE_I18N.t('editor.ai.review.text'), set_color: () => MAWE_I18N.t('editor.ai.review.color'),
  add_review: () => MAWE_I18N.t('editor.ai.review.review'), add_marker: () => MAWE_I18N.t('editor.ai.review.marker'),
  add_gap: () => MAWE_I18N.t('editor.ai.review.gap'), bind_sticker: () => MAWE_I18N.t('editor.ai.review.sticker'),
};
const statusNames = {
  ok: () => MAWE_I18N.t('editor.ai.review.ready'), warning: () => MAWE_I18N.t('editor.ai.review.warning'),
  conflict: () => MAWE_I18N.t('editor.ai.review.conflict'), invalid: () => MAWE_I18N.t('editor.ai.review.invalid'),
};
const reasons = {
  expired: () => MAWE_I18N.t('editor.ai.review.expired'),
  not_authorized: () => MAWE_I18N.t('editor.ai.review.notAuthorized'),
  target_unavailable: () => MAWE_I18N.t('editor.ai.review.targetUnavailable'),
  target_changed: () => MAWE_I18N.t('editor.ai.review.targetChanged'),
  invalid_target: () => MAWE_I18N.t('editor.ai.review.invalidTarget'),
  unsupported_action: () => MAWE_I18N.t('editor.ai.review.unsupported'),
  draft_active: () => MAWE_I18N.t('editor.ai.review.draftActive'),
  duplicate_operation: () => MAWE_I18N.t('editor.ai.review.duplicate'),
  invalid_value: () => MAWE_I18N.t('editor.ai.review.invalidValue'),
  unchanged: () => MAWE_I18N.t('editor.ai.review.unchanged'),
  project_changed: () => MAWE_I18N.t('editor.ai.review.projectChanged'),
  cue_missing: () => MAWE_I18N.t('editor.ai.review.cueMissing'),
  timing_changed: () => MAWE_I18N.t('editor.ai.review.timingChanged'),
  text_changed: () => MAWE_I18N.t('editor.ai.review.textChanged'),
  word_timing_not_synced: () => MAWE_I18N.t('editor.ai.review.timingRisk'),
  cleanup_scope_exists: () => MAWE_I18N.t('editor.ai.review.cleanup'),
  asset_unavailable: () => MAWE_I18N.t('editor.ai.review.assetUnavailable'),
  group_has_other_members: () => MAWE_I18N.t('editor.ai.review.groupImpact'),
  speaker_mode: () => MAWE_I18N.t('editor.ai.review.speakerMode'),
  bound_color_targets: () => MAWE_I18N.t('editor.ai.review.colorInUse'),
  palette_changed: () => MAWE_I18N.t('editor.ai.review.paletteChanged'),
  color_not_in_palette: () => MAWE_I18N.t('editor.ai.review.paletteAmbiguous'),
  invalid_color: () => MAWE_I18N.t('editor.ai.review.invalidColor'),
  color_changed: () => MAWE_I18N.t('editor.ai.review.colorChanged'),
  sticker_changed: () => MAWE_I18N.t('editor.ai.review.stickerChanged'),
  text_gap_dependency: () => MAWE_I18N.t('editor.ai.review.gapPosition'),
  gap_main_track_only: () => MAWE_I18N.t('editor.ai.review.mainOnly'),
  gap_disabled_cue: () => MAWE_I18N.t('editor.ai.review.disabled'),
  gap_unicode_boundary_unavailable: () => MAWE_I18N.t('editor.ai.review.boundary'),
  gap_ambiguous_cue_id: () => MAWE_I18N.t('editor.ai.review.duplicateId'),
  gap_overlaps_cue: () => MAWE_I18N.t('editor.ai.review.overlap'),
  gap_changed: () => MAWE_I18N.t('editor.ai.review.gapChanged'),
  gap_overlap: () => MAWE_I18N.t('editor.ai.review.gapOverlap'),
  gap_missing_word_timings: () => MAWE_I18N.t('editor.ai.review.missingTiming'),
  gap_unreliable_words: () => MAWE_I18N.t('editor.ai.review.wordMismatch'),
  gap_text_not_found: () => MAWE_I18N.t('editor.ai.review.missingText'),
  gap_ambiguous_text: () => MAWE_I18N.t('editor.ai.review.ambiguousText'),
  gap_partial_word: () => MAWE_I18N.t('editor.ai.review.partialWord'),
  gap_unreliable_timings: () => MAWE_I18N.t('editor.ai.review.unreliableTiming'),
  invalid_gap_word_ids: () => MAWE_I18N.t('editor.ai.review.invalidWord'),
  invalid_gap_request: () => MAWE_I18N.t('editor.ai.review.gapRange'),
  invalid_gap_text: () => MAWE_I18N.t('editor.ai.review.gapText'),
  invalid_timing: () => MAWE_I18N.t('editor.ai.review.invalidTiming'),
  invalid_operation: () => MAWE_I18N.t('editor.ai.review.invalidOperation'),
  group_missing: () => MAWE_I18N.t('editor.ai.review.missingGroup'),
  invalid_groups: () => MAWE_I18N.t('editor.ai.review.invalidGroup'),
  cancelled: () => MAWE_I18N.t('ui.cancelled'),
  not_selected: () => MAWE_I18N.t('ui.ai.review.unchecked'),
  not_applied: () => MAWE_I18N.t('editor.ai.review.noChange'),
  batch_failed: () => MAWE_I18N.t('editor.ai.review.rollback'),
  busy: () => MAWE_I18N.t('editor.ai.review.busy'),
};
export function aiReviewReason(reason) {
  return Object.hasOwn(reasons, reason) ? reasons[reason]()
    : MAWE_I18N.t('editor.ai.review.unverified');
}
export function aiReviewLabel(label, source) {
  return source === 'external' && label === 'AI 编辑' ? MAWE_I18N.t('editor.ai.review.edit') : label;
}
export function aiRecordDescription(detail, action) {
  if (!detail) return '';
  const before = detail.before || '', after = detail.after || '';
  if (action === 'add_gap') {
    const range = Number.isFinite(detail.start) && Number.isFinite(detail.end) && detail.end > detail.start
      ? `${(detail.start / 1000).toFixed(3)}–${(detail.end / 1000).toFixed(3)}s · ` : '';
    return ` · ${range}${before} · ${MAWE_I18N.t('editor.ai.review.skip', after)}`;
  }
  const time = Number.isFinite(detail.start) ? `${(detail.start / 1000).toFixed(3)}s · ` : '';
  return ` · ${time}${before}${action === 'replace_text' ? ' → ' : ' · '}${after}`;
}
const nameOf = action => actionNames[action]();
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
  const caption = node('figcaption', '', MAWE_I18N.t('editor.ai.review.cueSample'));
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
      caption.textContent = MAWE_I18N.t('editor.ai.review.frameSample');
    } catch { /* Audio, unavailable or cross-origin frame. */ }
  }
  const captured = captureCue(row.op.target);
  if (!captured) throw new Error('Missing cue');
  const subtitle = node('span', '', captured.cue.text || MAWE_I18N.t('editor.ai.review.sample'));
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
      caption.textContent = MAWE_I18N.t('editor.ai.review.assColor');
    } else if (secondary || appearance.color_underline === false) {
      caption.textContent = secondary
        ? MAWE_I18N.t('editor.ai.review.secondaryColor')
        : MAWE_I18N.t('editor.ai.review.colorOff');
    } else if (appearance.color_style === 'text') subtitle.style.color = color;
    else if (appearance.color_style === 'stroke') {
      subtitle.style.webkitTextStroke = `0.125em ${color}`;
      subtitle.style.paintOrder = 'stroke fill';
    } else subtitle.style.textDecoration = `underline 0.13em ${color}`;
  } else {
    const unavailable = () => { caption.textContent = MAWE_I18N.t('editor.ai.review.noSticker'); failed(); };
    try {
      const path = resolveAssetPreview(row.op.assetId);
      const url = new URL(path, location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith('/stickers/') || !path) unavailable();
      else {
        const img = node('img');
        img.alt = row.after;
        img.crossOrigin = 'anonymous';
        img.referrerPolicy = 'no-referrer';
        caption.textContent = MAWE_I18N.t('editor.ai.review.loadingSticker');
        img.onload = () => {
          if (box.isConnected === false) return;
          if (!img.naturalWidth) { unavailable(); return; }
          caption.textContent = MAWE_I18N.t('editor.ai.review.stickerSample');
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
    ? AsrEditorUtils?.buildAiTextDiff?.(row.before, row.after) : null;
  for (const key of ['before', 'after']) {
    const field = node('div');
    const value = node('div', 'air-value', row[key] || '—');
    if (diff?.[key]?.length) {
      value.replaceChildren(...diff[key].map(part => node('span', 'timed-text-edit-diff-part ' + part.kind, part.text)));
    }
    field.append(node('small', '', key === 'before' ? MAWE_I18N.t('editor.ai.review.before') : MAWE_I18N.t('editor.ai.review.after')), value);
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
  const title = () => MAWE_I18N.t('editor.ai.review.title');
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
    submit.textContent = MAWE_I18N.t('editor.ai.review.applySelected', count);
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
    const role = row.trackRole === 'main' ? MAWE_I18N.t('editor.ai.review.main')
      : row.trackRole === 'secondary' ? MAWE_I18N.t('editor.ai.review.secondary')
        : row.trackRole === 'overlay' ? MAWE_I18N.t('editor.ai.review.overlay') : MAWE_I18N.t('editor.ai.review.track');
    const { track_id, segment_id } = row.op.target;
    head.append(node('small', '', `${role} ${track_id} · ${MAWE_I18N.t('editor.ai.review.cue')} ${segment_id}`));
    if (Number.isFinite(row.start)) {
      const seek = button(timestamp(row.start), () => seekCue(row));
      seek.title = MAWE_I18N.t('editor.ai.review.seek');
      head.append(seek);
    }
    addReviewAudio(item, head, row, view);
    const status = node('span', 'air-status', statusNames[row.status]());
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
      edit.setAttribute('aria-label', MAWE_I18N.t('ui.ai.review.edit'));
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
        ? MAWE_I18N.t('editor.ai.review.skipRange', interval)
        : MAWE_I18N.t('editor.ai.review.noInterval')));
    }
    if (eligible(row) && needsEffect(row)) {
      let sample;
      const failure = MAWE_I18N.t('editor.ai.review.previewFailed');
      const fail = () => {
        failed.add(row.id);
        status.textContent = notice.textContent = failure;
        check.disabled = preview.disabled = true;
        check.checked = row.checked = false;
        sync();
      };
      const ready = (path = '') => {
        previewed.set(row.id, path);
        status.textContent = MAWE_I18N.t('editor.ai.review.previewed');
      };
      const preview = button(MAWE_I18N.t('editor.ai.review.preview'), () => {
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
      else if (previewed.has(row.id)) status.textContent = MAWE_I18N.t('editor.ai.review.previewed');
      else status.textContent = MAWE_I18N.t('editor.ai.review.needsPreview');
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
          ? MAWE_I18N.t('ui.ai.review.recheck') : '',
        select(row, checked) { editVersion++; row.checked = checked; sync(); },
        reason(row) {
          const status = row.status === 'ok' ? '' : statusNames[row.status]();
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
    notice.textContent = changed ? MAWE_I18N.t('editor.ai.review.selectionChanged')
      : MAWE_I18N.t('editor.ai.review.rechecked');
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
      notice.textContent = MAWE_I18N.t('editor.ai.review.checkPreview');
      const preview = previewButtons.get(unseen.id);
      preview.focus();
      preview.click();
      return;
    }
    const gaps = selected().filter(row => row.op.action === 'add_gap');
    if (gaps.length && !confirmed) {
      const heading = MAWE_I18N.t('editor.ai.review.confirmGap');
      confirmation = modal(heading, closeConfirmation);
      confirmation.classList.add('air-confirm');
      const actions = node('div', 'air-bar');
      const back = button(MAWE_I18N.t('editor.ai.review.back'), closeConfirmation);
      const proceed = button(MAWE_I18N.t('editor.ai.review.confirm'), () => { closeConfirmation(); commit(true); });
      proceed.className = 'air-primary';
      actions.append(back, proceed);
      confirmation.append(node('h3', '', heading), node('div', '', MAWE_I18N.t('editor.ai.review.gapNotice')),
      node('div', 'air-value', gaps.map(row => intervals.get(row.id) || MAWE_I18N.t('editor.ai.review.cannotSeek')).join('\n')), actions);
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
      notice.textContent = MAWE_I18N.t('editor.ai.review.verifying');
      let valid = false;
      try { valid = await verifyAssetSelection(ids) === true; }
      catch { /* A failed request cannot establish which library is active. */ }
      verifying = false;
      if (!isCurrent()) return;
      if (!valid) ids.forEach(id => staleAssets.add(id));
      sync();
      if (!dialog.open) return;
      if (valid && version !== editVersion) {
        notice.textContent = MAWE_I18N.t('editor.ai.review.changed');
        return;
      }
      const unchanged = recheck();
      if (!isCurrent() || !dialog.open) return;
      if (!valid) {
        notice.textContent = MAWE_I18N.t('editor.ai.review.reload');
        return;
      }
      if (!unchanged || snapshot !== JSON.stringify(drafts)
          || selected().some(row => needsEffect(row) && !previewed.has(row.id))) {
        notice.textContent = MAWE_I18N.t('editor.ai.review.changed');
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
      notice.textContent = MAWE_I18N.t('editor.ai.review.applied', applied.applied);
    }
    else notice.textContent = MAWE_I18N.t('ui.ai.waveform.finish');
  }
  function render() {
    entry.textContent = MAWE_I18N.t('editor.ai.review.open', drafts.length);
    dialog.setAttribute('aria-label', title());
    const header = node('div', 'air-bar');
    header.append(node('h3', '', title()), node('span', '', source === 'external'
      ? MAWE_I18N.t('editor.ai.review.external') : MAWE_I18N.t('editor.ai.review.internal')), node('span', '', aiReviewLabel(label, source)));
    const filters = node('div', 'air-bar');
    for (const action of ['', ...new Set(drafts.map(row => row.op.action))]) {
      const count = drafts.filter(row => !action || row.op.action === action).length;
      const choice = button((action ? nameOf(action) : MAWE_I18N.t('ui.all')) + ' · ' + count, () => {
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
    select.append(all, node('span', '', MAWE_I18N.t('editor.ai.review.selectReady')));
    controls.append(select, button(MAWE_I18N.t('editor.ai.review.refresh'), () => { editVersion++; recheck(); }), notice);
    const footer = node('div', 'air-bar air-footer');
    footer.append(button(appliedCount ? MAWE_I18N.t('ui.ai.lab.discard.remaining') : MAWE_I18N.t('ui.ai.lab.cancel.all'), () => {
      if (!isCurrent()) return;
      closeAiReview(batchId);
      cancel();
    }),
      button(MAWE_I18N.t('ui.review.later'), later), submit);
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
