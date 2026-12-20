import { MaweBoot } from '../boot/editor-boot.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { clearTextCuts, planTextCuts, scanTextCutCandidates, TEXT_CUT_PRESET, textCutTerms } from './editor-text-cut-plan.js';

export function initEditorTextCut({ getState, commit }) {
  const panel = document.querySelector('#text-cut-panel');
  if (!panel) return () => {};
  const preset = /** @type {HTMLInputElement} */ (panel.querySelector('#text-cut-preset'));
  const custom = /** @type {HTMLInputElement} */ (panel.querySelector('#text-cut-custom'));
  const results = panel.querySelector('#text-cut-results');
  const feedback = panel.querySelector('#text-cut-status');
  const getButton = (id) => /** @type {HTMLButtonElement} */ (panel.querySelector(id));
  const apply = getButton('#text-cut-apply');
  const clear = getButton('#text-cut-clear');
  const t = (zh, en) => MAWE_I18N?.language === 'en' ? en : zh;
  const main = () => AsrEditorUtils.getMainTrack(MaweBoot.DATA)?.segments || [];
  const terms = () => textCutTerms(preset.checked, custom.value);
  const format = (ms) => `${(ms / 1000).toFixed(3)} s`;
  let selected = new Map();
  let scannedProject = null;
  let scannedMain = null;
  let scannedProvenance = null;

  function refreshClear() {
    clear.disabled = !(getState()?.provenance?.sources?.text_cut?.length > 0);
  }

  function invalidate() {
    selected = new Map();
    scannedProject = null;
    scannedMain = null;
    scannedProvenance = null;
    apply.disabled = true;
    results.replaceChildren();
    feedback.textContent = '';
    refreshClear();
  }

  function button(zh, en, title, handler) {
    const result = document.createElement('button');
    result.type = 'button';
    result.className = 'gap-remove-inline-button';
    result.textContent = t(zh, en);
    result.setAttribute('aria-label', title);
    result.addEventListener('click', handler);
    return result;
  }

  function scan() {
    invalidate();
    scannedProject = MaweBoot.DATA;
    scannedMain = main();
    scannedProvenance = getState()?.provenance?.sources?.text_cut;
    const tokens = terms();
    if (!tokens.length) {
      feedback.textContent = t('请选择预设词库或输入词语。', 'Choose a preset or enter words.');
      return;
    }
    const { hits, truncated } = scanTextCutCandidates(scannedMain, tokens);
    const rows = document.createDocumentFragment();
    const provenance = getState()?.provenance?.sources?.text_cut || [];
    for (const hit of hits) {
      const row = document.createElement('li');
      const candidate = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      const { range, segment, from, to } = hit;
      const applied = range && provenance.some((existing) => existing.start === range.start && existing.end === range.end
        && existing.cleanup_scope?.segment_id === range.cleanup_scope.segment_id);
      check.disabled = !range || Boolean(applied);
      const title = document.createElement('span');
      title.dataset.wordProjectContent = '';
      const status = !range ? t(' · 无可靠字词时间码', ' · No reliable word timing')
        : applied ? t(' · 已创建空隙', ' · Gap already created') : '';
      const highlight = document.createElement('mark');
      highlight.textContent = segment.text.slice(from, to);
      title.append(format(range?.start ?? segment.start), ' ', segment.text.slice(Math.max(0, from - 14), from),
        highlight, segment.text.slice(to, to + 14), status);
      candidate.append(check, title);
      check.addEventListener('change', () => {
        if (check.checked && range) selected.set(hit.key, JSON.stringify(range));
        else selected.delete(hit.key);
        apply.disabled = !selected.size;
      });
      const jump = button('定位', 'Go', t('定位到候选词', 'Seek to match'), () => {
        if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
        MaweMediaPlayback.seekMediaTo((range?.start ?? segment.start) / 1000);
      });
      const listen = button('试听', 'Listen', t('试听候选词及前后文', 'Audition match in context'), () => {
        if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
        MaweMediaPlayback.auditionRange(
          Math.max(segment.start, (range?.start ?? segment.start) - 250),
          Math.min(segment.end, (range?.end ?? segment.end) + 350),
        );
      });
      row.append(candidate, jump, listen);
      rows.append(row);
    }
    results.append(rows);
    feedback.textContent = truncated
      ? t(`显示前 ${hits.length} 处，请缩小搜索范围。`, `Showing the first ${hits.length} matches. Narrow your search.`)
      : t(`找到 ${hits.length} 处。只会剪切你勾选的词。`, `${hits.length} matches. Only checked words will be cut.`);
  }

  preset.title = TEXT_CUT_PRESET.join('、');
  panel.addEventListener('toggle', () => { if (panel.hasAttribute('open')) refresh(); });
  preset.addEventListener('change', invalidate);
  custom.addEventListener('input', invalidate);
  custom.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); scan(); }
  });
  getButton('#text-cut-scan').addEventListener('click', scan);
  apply.addEventListener('click', () => {
    if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
    const current = scanTextCutCandidates(main(), terms()).hits;
    const exact = current.filter(({ key, range }) => range && selected.get(key) === JSON.stringify(range));
    const plan = planTextCuts(getState(), exact.map(({ range }) => range));
    const skipped = selected.size - plan.count;
    if (plan.count) commit(plan.provenance, '创建文字剪切空隙');
    scan();
    feedback.textContent = skipped ? t(
      `已创建 ${plan.count} 处；跳过 ${skipped} 处（已恢复、已存在、重叠或时间码已变化）。`,
      `Created ${plan.count} gaps; skipped ${skipped} restored, duplicate, overlapping, or changed matches.`,
    ) : t(`已创建 ${plan.count} 处文字剪切空隙。`, `Created ${plan.count} word cut gaps.`);
  });
  clear.addEventListener('click', () => {
    const state = getState();
    if (!state?.provenance?.sources?.text_cut?.length) return;
    commit(clearTextCuts(state), '清除文字剪切空隙');
    scan();
    feedback.textContent = t('已清除文字剪切空隙；其他来源未变。', 'Text cuts cleared. Other gap sources are unchanged.');
  });
  function refresh() {
    refreshClear();
    if (!scannedProject) return;
    if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
    if (scannedProvenance !== getState()?.provenance?.sources?.text_cut) scan();
  }
  return refresh;
}
