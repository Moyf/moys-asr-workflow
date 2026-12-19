import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { commitCuePanelEdit } from '../cues/editor-cue-panel.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { canWriteWorkbenchPlan, isWorkbenchPlanCurrent, prepareEditorExportPlan, workbenchSelection, workbenchSourceRate } from '../io/editor-export-workbench-plan.js';
import { MaweExportTimeline } from '../io/editor-export-timeline.js';
import { MaweBurnVideoExport } from '../io/editor-wiring-burn-video.js';
import { WORKBENCH_FPS, workbenchFpsForSource } from '../io/export-workbench-plan.js';
import { MaweGapRemoveData } from './editor-gap-remove-data.js';

const MIME = Object.freeze({ xml: 'application/xml', srt: 'text/plain', ass: 'text/plain', json: 'application/json' });

const WORDS = {
  title: ['导出工作台', 'Export workbench'],
  intro: ['先选交付目标，再核对时间轴和实际输出。预检不会写文件。', 'Choose a destination, then check the timeline and outputs. Preflight does not write files.'],
  resolve: ['交给达芬奇', 'Send to Resolve'], subtitles: ['通用字幕', 'Plain subtitles'],
  styled: ['保留样式', 'Keep styles'], video: ['出成片', 'Render a video'],
  timeline: ['时间轴', 'Timeline'], source: ['原片时间轴', 'Source timeline'],
  gap_removed: ['去空隙时间轴', 'Compacted timeline'],
  fps: ['XML 帧率（预检时核对）', 'XML frame rate (checked in preflight)'], fpsUnknown: ['请选择帧率', 'Choose a frame rate'],
  fpsConfirm: ['原片是固定帧率，已核对目标时间线的帧率', 'My source is constant-frame-rate and I checked the destination frame rate'],
  secondary: ['另存一份当前副轨字幕', 'Export the active secondary track separately'],
  prepare: ['预检', 'Preflight'], preparing: ['正在生成本次输出计划…', 'Preparing this export…'],
  expert: ['专家格式…', 'Expert formats…'], close: ['关闭', 'Close'],
  files: ['输出文件', 'Output files'],
  inventory: ['本次将生成', 'Planned outputs'],
  fileCount: count => [count + ' 个文件', count + (count === 1 ? ' file' : ' files')],
  viewFiles: count => ['查看 ' + count + ' 个待导出文件', 'View ' + count + (count === 1 ? ' planned file' : ' planned files')],
  viewVideo: ['查看视频导出选项', 'View video export options'],
  fileRoles: { timeline: ['剪辑时间线', 'Edit timeline'], main: ['主字幕', 'Main subtitles'],
    extension: ['副字幕', 'Secondary subtitles'], styled: ['带样式字幕', 'Styled subtitles'], video: ['带字幕视频', 'Video with subtitles'] }, save: ['保存…', 'Save…'], saved: ['已保存', 'Saved'],
  dispatched: ['已发起下载', 'Download started'], failed: ['保存失败', 'Could not save'],
  cancelled: ['已取消', 'Cancelled'], manifest: ['保存导出说明 JSON…', 'Save plan JSON…'],
  render: ['选择编码与保存位置…', 'Choose encoding and location…'],
  empty: ['尚未预检', 'Not checked yet'], audio: ['音频', 'Audio'],
  noAudio: ['不写入音频', 'No audio in this output'],
  xmlAudio: ['XML 引用原片的第 1 条音轨，不复制音频，也不应用工程增益或试听轨选择。', 'The XML references source audio track 1. It does not copy audio or apply project gain or preview selection.'],
  burnAudio: ['保留源媒体中的全部音轨，统一应用工程音频增益；试听轨不会改变结果。', 'Preserves all source audio streams with project gain applied. Preview track selection does not affect the output.'],
  sourceTracks: ['原片音轨数：', 'Source audio tracks: '],
  fonts: ['字体', 'Fonts'], noFonts: ['纯文本不携带样式或字体。', 'Plain text carries no styling or fonts.'],
  burnFont: ['服务器用当前 SRT 烧录样式渲染；本预检没有核验该字体。', 'The server uses the current SRT burn style; this preflight has not checked that font.'],
  usedFonts: ['本次 ASS 使用：', 'Used in this ASS: '],
  unknownFonts: ['本机字体表不可用，无法判断是否会替换字体。', 'Local font inventory unavailable. Font substitution could not be checked.'],
  unknownCoverage: ['尚未核验本机字形覆盖。', 'Local glyph coverage was not checked.'],
  missingFonts: ['本机未匹配：', 'Not matched locally: '],
  fallbackFonts: ['本机导出计划中的替换：', 'Substitutions in the local plan: '],
  uncovered: ['部分字形或复杂文本由渲染器处理，外观未验证。', 'Some glyphs or complex shaping are left to the renderer; appearance is unverified.'],
  planned: ['只描述本次计划，不证明文件已保存。', 'Describes this plan only; not a save receipt.'],
  kept: ['保留区间', 'Kept ranges'], toZero: ['首句设置仍可延至 0。', 'The first-cue-to-zero setting still applies.'],
  trackTypes: { main: ['主轨', 'Main'], secondary: ['副轨', 'Secondary'], overlay: ['叠加轨', 'Overlay'] },
  warnings: {
    'resolve-import': ['目标端未实机验证。请以相同帧率导入 XML，再把 SRT 放到时间线起点。', 'Not verified in Resolve. Import the XML at the same frame rate, then place the SRT at the start of the timeline.'],
    'resolve-text-and-stickers': ['不输出 Premiere 原生文字、叠加字幕或贴图。选择的副轨如有内容会单独输出。', 'No Premiere graphics, overlay captions or stickers. Selected secondary cues are a separate file if present.'],
    'source-link': ['XML 引用原片，从零开始计数，不复制媒体或保留相机时间码。请核对重新链接后的起点和剪点。', 'XML references the source from zero. It does not copy media or preserve camera timecode. Check the relinked start and cuts.'],
    'xml-audio-fallback': ['无法确认第一条音轨的完整参数，缺失时 XML 声明双声道、48 kHz。导入前请核对原片。', 'First-track metadata was incomplete. The XML uses two channels and 48 kHz where values are unknown. Check the original before importing.'],
    'xml-dimensions-fallback': ['原片尺寸不可用，XML 使用 1920 × 1080。', 'Source dimensions were unavailable; XML uses 1920 × 1080.'],
    'xml-trimmed-cues': ['完全落在移除区间内或超出原片长度的字幕会省略或裁短。', 'Cues wholly inside a removed range or beyond the media bounds are omitted or shortened.'],
    'plain-subtitles': ['SRT 不含样式。主字幕文件包含启用导出的叠加轨。', 'SRT does not include styling. The main file includes any overlay track enabled for export.'],
    'main-empty': ['所选时间轴没有可导出的主轨字幕。', 'No main subtitles remain on this timeline.'],
    'secondary-empty': ['所选时间轴没有可导出的副轨字幕。', 'No secondary subtitles remain on this timeline.'],
    'ass-renderer': ['ASS 写入样式与字体名称，不附带字体；目标软件或另一台机器可能不同。', 'ASS writes styling and font names, not font files. Rendering may differ in another app or on another computer.'],
    'burn-style': ['字幕会写入画面，不能在剪辑软件里单独编辑。', 'Subtitles are baked into the picture and cannot be edited separately.'],
    'burn-frame-quantization': ['编码时切点受源视频帧边界约束；预检显示的是毫秒保留计划。', 'Encoding is limited by source frame boundaries. Preflight shows the requested keep ranges in milliseconds.'],
  },
  errors: {
    'project-changed': ['工程或媒体状态已变更。请重新预检。', 'Project or media changed. Run preflight again.'],
    'no-cuts': ['还没有标记要移除的空隙。选择原片时间轴，或先移除空隙。', 'No gaps were marked for removal. Choose the source timeline or remove gaps first.'],
    'no-media-duration': ['媒体时长尚未就绪，请等原片加载完成。', 'Source duration is not ready. Wait for the media to load.'],
    'no-usable-cuts': ['当前切点没有可导出的去空隙时间轴。请检查保留区间。', 'These cuts do not produce a usable compacted timeline. Review the keep ranges.'],
    'no-bound-video': ['此目标需要本地服务已绑定的原视频。请从启动器打开工程并关联原片。', 'This destination needs a source video bound to the local editor. Open the project from Launcher and attach the source video.'],
    'unsupported-fps': ['原片帧率不在此预设支持范围内，请用专家格式。', 'The source rate is outside this preset’s supported rates. Use Expert formats.'],
    'select-fps': ['先选择与原片相同的帧率。', 'Select the source frame rate first.'],
    'confirm-fps': ['媒体的帧率标记不保证每一帧等长。请确认原片是固定帧率；不确定时先转码。', 'A reported rate does not prove constant frame timing. Confirm the source is CFR or transcode it if unsure.'],
    'source-cadence-ambiguous': ['原片的平均帧率与标称帧率不同，可能是可变帧率。先转为固定帧率再交接 XML。', 'Average and nominal rates differ. This may be variable-frame-rate footage. Transcode to CFR before an XML handoff.'],
    'source-timecode': ['检测到原片有非零起始时间码。此 XML 预设不能可靠保留相机时间码，请使用专家格式并核对导入结果。', 'The source has nonzero timecode. This XML preset cannot preserve camera timecode reliably; use Expert formats and check the import.'],
    'not-single-video': ['没有可确认的单一视频轨（封面图不算视频）。请换成常规的单视频轨文件。', 'No unambiguous single video stream was found; cover art is not video. Use a regular single-video-stream file.'],
    'fps-mismatch': ['XML 帧率与原片不一致。检测到的原片帧率：', 'XML rate differs from the source. Detected source frame rate: '],
    'sub-frame-clip': ['保留区间在当前帧率下不足一帧。请调整切点、恢复该空隙或用专家格式。', 'A kept interval has no frame at this rate. Adjust the cuts, restore the gap, or use Expert formats.'],
    'no-subtitles': ['此时间轴没有可导出的字幕。请检查轨道导出开关、禁用项和切点。', 'There are no exportable subtitles on this timeline. Check track export switches, disabled cues, and cuts.'],
    'no-secondary': ['当前副轨不能导出。请检查轨道的导出开关。', 'The active secondary track is not exportable. Check its export switch.'],
    'source-probe-unavailable': ['无法读取原片信息。请确认原片可读、已安装 FFprobe，再重新预检。', 'Could not inspect the source. Check that the file is readable and FFprobe is installed, then run preflight again.'],
    'source-probe-busy': ['原片检查仍在进行，请稍后重新预检。', 'Source inspection is still running. Try preflight again shortly.'],
    'no-video-save-picker': ['当前无法选择视频保存位置，请从启动器重新打开编辑器或使用支持保存对话框的浏览器。', 'No video save picker is available. Open from Launcher or use a browser with a file save dialog.'],
    'burn-busy': ['另一个烧录任务或设置窗口仍在使用。请先完成它。', 'Another burn job or encoding dialog is open. Finish it first.'],
  },
};

const translate = pair => pair[MAWE_I18N?.language === 'en' ? 1 : 0];
const t = key => translate(WORDS[key]);
const element = (tag, text = '') => Object.assign(document.createElement(tag), { textContent: text });

export function initExportWorkbench() {
  const trigger = document.querySelector('#export-workbench-btn');
  if (!trigger) return;

  trigger.addEventListener('click', () => {
    if (document.getElementById('export-workbench')) return;
    MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
    commitCuePanelEdit();

    const dialog = element('dialog');
    dialog.id = 'export-workbench';
    dialog.className = 'modal export-workbench';
    dialog.setAttribute('aria-labelledby', 'export-workbench-title');
    const header = element('header');
    const title = element('h3', t('title'));
    title.id = 'export-workbench-title';
    const close = Object.assign(element('button', t('close')), { type: 'button' });
    header.append(title, close);
    const intro = element('p', t('intro'));
    intro.className = 'hint';
    const intents = element('div');
    intents.className = 'export-workbench-intents';
    intents.setAttribute('role', 'radiogroup');
    intents.setAttribute('aria-label', t('title'));
    for (const [intent, format] of [['resolve', 'XML + SRT'], ['subtitles', 'SRT'], ['styled', 'ASS'], ['video', 'MP4']]) {
      const label = element('label');
      const input = Object.assign(element('input'), { type: 'radio', name: 'export-intent', value: intent, checked: intent === 'resolve' });
      const copy = element('span');
      copy.append(element('strong', t(intent)), element('small', format));
      label.append(input, copy);
      intents.append(label);
    }
    const controls = element('div');
    controls.className = 'export-workbench-controls';
    const timeline = Object.assign(element('select'), { name: 'export-timeline' });
    timeline.append(new Option(t('source'), 'source'), new Option(t('gap_removed'), 'gap_removed'));
    const timelineField = element('label', t('timeline'));
    timelineField.append(timeline);
    const fps = Object.assign(element('select'), { name: 'export-fps' });
    fps.append(new Option(t('fpsUnknown'), ''),
      ...WORKBENCH_FPS.map(rate => new Option(rate === '30000/1001' ? '29.97 (30000/1001)'
        : rate === '60000/1001' ? '59.94 (60000/1001)' : rate, rate)));
    fps.value = workbenchFpsForSource(workbenchSourceRate());
    const fpsField = element('label', t('fps'));
    fpsField.append(fps);
    function checkbox(key) {
      const label = element('label');
      label.className = 'export-workbench-check';
      const input = Object.assign(element('input'), { type: 'checkbox', name: key });
      label.append(input, element('span', t(key)));
      return { label, input };
    }
    const confirmFps = checkbox('fpsConfirm');
    const secondary = checkbox('secondary');
    controls.append(timelineField, fpsField, confirmFps.label, secondary.label);

    const status = element('p', t('empty'));
    status.className = 'export-workbench-status hint';
    status.setAttribute('role', 'status');
    const result = element('section');
    result.className = 'export-workbench-result';
    result.hidden = true;
    const inventory = element('section');
    inventory.className = 'export-workbench-inventory';
    inventory.setAttribute('aria-label', t('inventory'));
    inventory.hidden = true;
    const actions = element('div');
    actions.className = 'actions';
    const expert = Object.assign(element('button', t('expert')), { type: 'button' });
    const preflight = Object.assign(element('button', t('prepare')), { type: 'button', className: 'primary' });
    const viewFiles = Object.assign(element('button'), { type: 'button', className: 'primary', hidden: true });
    actions.append(expert, preflight, viewFiles);
    dialog.append(header, intro, intents, controls, inventory, actions, status, result);
    document.body.append(dialog);

    let serial = 0;
    let busy = false;
    let readyPlan = null;
    let freshnessTimer = null;
    const intent = () => dialog.querySelector('input[name="export-intent"]:checked').value;
    function setStatus(text, error = false) {
      status.textContent = text;
      status.classList.toggle('error', error);
    }
    function showError(error) {
      const message = WORDS.errors[error?.message];
      setStatus(message ? translate(message) + (error.sourceRate ? error.sourceRate + ' fps' : '')
        : MAWE_I18N?.translateText?.(error?.message) || error?.message || t('failed'), true);
    }
    function reset() {
      serial++;
      readyPlan = null;
      if (freshnessTimer != null) window.clearInterval(freshnessTimer);
      freshnessTimer = null;
      inventory.hidden = true;
      inventory.replaceChildren();
      viewFiles.hidden = true;
      preflight.hidden = false;
      result.hidden = true;
      result.replaceChildren();
      fpsField.hidden = intent() !== 'resolve';
      confirmFps.label.hidden = fpsField.hidden;
      secondary.label.hidden = !workbenchSelection() || !['resolve', 'subtitles'].includes(intent());
      setStatus(t('empty'));
      preflight.disabled = busy;
    }
    function lock(value) {
      busy = value;
      for (const input of dialog.querySelectorAll('button, input, select')) input.disabled = value;
    }
    function checkReadyPlan() {
      if (!readyPlan) return false;
      if (isWorkbenchPlanCurrent(readyPlan)) return true;
      reset();
      showError({ message: 'project-changed' });
      return false;
    }
    function showPlan(prepared, restorePrimaryFocus) {
      const { timeline: times, audio, fonts, notes } = prepared.manifest;
      const dt = new Intl.NumberFormat(MAWE_I18N?.language === 'en' ? 'en-US' : 'zh-CN', { maximumFractionDigits: 3 });
      const seconds = ms => dt.format(ms / 1000) + ' s';
      function row(label, copy) {
        const el = element('div');
        el.className = 'export-workbench-row';
        el.append(element('strong', t(label)), element('span', copy));
        result.append(el);
      }
      const duration = times.sourceDurationMs == null ? '' : times.mode === 'source'
        ? seconds(times.sourceDurationMs) : seconds(times.sourceDurationMs) + ' → ' + seconds(times.outputDurationMs);
      const rate = times.frameRate && (times.frameRate.denominator === 1
        ? times.frameRate.numerator : times.frameRate.numerator + '/' + times.frameRate.denominator);
      const files = prepared.outputs;
      const summary = element('strong', [t(times.mode), rate && rate + ' fps',
        translate(WORDS.fileCount(files.length))].filter(Boolean).join(' · '));
      const summaryRow = element('div');
      summaryRow.className = 'export-workbench-inventory-summary';
      summaryRow.append(summary);
      if (duration) summaryRow.append(element('small', duration));
      const inventoryList = element('ul');
      for (const output of files) {
        const line = element('li');
        line.append(element('span', translate(WORDS.fileRoles[output.key])), element('span', output.filename));
        inventoryList.append(line);
      }
      inventory.append(summaryRow, inventoryList);
      row('timeline', [t(times.mode), duration, rate && rate + ' fps (NDF)', times.alignFirstStart && t('toZero')].filter(Boolean).join(' / '));
      if (times.mode === 'gap_removed') {
        const strip = element('div');
        strip.className = 'export-workbench-strip';
        strip.setAttribute('role', 'img');
        strip.setAttribute('aria-label', t('kept') + ': ' + times.intervals.length);
        // A bounded visual summary; the manifest retains all exact intervals.
        for (const interval of times.intervals.slice(0, 200)) {
          const range = element('i');
          range.style.left = 100 * interval.sourceStartMs / times.sourceDurationMs + '%';
          range.style.width = 100 * (interval.sourceEndMs - interval.sourceStartMs) / times.sourceDurationMs + '%';
          strip.append(range);
        }
        result.append(strip);
      }
      const audioCopy = audio.mode === 'xml-source-first' ? t('xmlAudio') : audio.mode === 'all-source-streams'
        ? t('burnAudio') + ' (' + dt.format(audio.gainDb) + ' dB)' : t('noAudio');
      const declaration = audio.mode === 'xml-source-first'
        ? ' ' + audio.declaredChannels + ' ch / ' + dt.format(audio.declaredSampleRate / 1000) + ' kHz.' : '';
      row('audio', audioCopy + declaration + (Number.isInteger(audio.knownSourceTracks) ? ' ' + t('sourceTracks') + audio.knownSourceTracks : ''));
      const fontRows = fonts.mode === 'ass-fonts' ? [
        fonts.families.length && t('usedFonts') + fonts.families.join(' / '),
        !fonts.aliasesAvailable && t('unknownFonts'),
        !fonts.coverageAvailable && t('unknownCoverage'),
        fonts.unmatchedFamilies.length && t('missingFonts') + fonts.unmatchedFamilies.join(' / '),
        [...fonts.nameReplacements, ...fonts.glyphFallbacks].length
          && t('fallbackFonts') + [...fonts.nameReplacements, ...fonts.glyphFallbacks].map(({ from, to }) => from + ' → ' + to).join(' / '),
        fonts.unresolved.length && t('uncovered'),
      ].filter(Boolean).join(' ') : fonts.mode === 'server-burn-style' ? t('burnFont') : t('noFonts');
      row('fonts', fontRows);
      const warnings = element('ul');
      warnings.className = 'export-workbench-notes';
      for (const note of notes) warnings.append(element('li', translate(WORDS.warnings[note])));
      const fileHeading = element('h4', t('files'));
      fileHeading.className = 'export-workbench-files-heading';
      fileHeading.tabIndex = -1;
      result.append(warnings, fileHeading);

      const names = rows => rows.map(track => [translate(WORDS.trackTypes[track.role]), track.name]
        .filter(Boolean).join(': ')).join(' / ');
      async function save(output, button) {
        if (busy) return;
        if (!isWorkbenchPlanCurrent(prepared)) { reset(); showError({ message: 'project-changed' }); return; }
        if (output.format === 'mp4') {
          dialog.close();
          if (!MaweBurnVideoExport.openWorkbenchRequest({
            button: trigger, request: prepared.burnRequest, suggestedName: output.filename,
            gapRemoved: times.mode === 'gap_removed', gainDb: audio.gainDb,
            isCurrent: () => isWorkbenchPlanCurrent(prepared),
          })) {
            dialog.showModal();
            showError({ message: 'burn-busy' });
          }
          return;
        }
        lock(true);
        try {
          const format = output.format;
          const { status: savedStatus } = await MaweExportTimeline.downloadFile(output.content,
            output.filename, MIME[format], { desc: format.toUpperCase(), types: { [MIME[format]]: ['.' + format] } },
            { detailed: true, beforeWrite: () => canWriteWorkbenchPlan(prepared) });
          if (savedStatus === 'stale') { reset(); showError({ message: 'project-changed' }); return; }
          setStatus(t(savedStatus) + '：' + output.filename, savedStatus === 'failed');
          if (['saved', 'dispatched'].includes(savedStatus)) button.textContent = t(savedStatus);
        } catch (error) {
          showError(error);
        } finally { lock(false); }
      }
      for (const output of prepared.outputs) {
        const line = element('div');
        line.className = 'export-workbench-output';
        const info = element('span');
        info.append(element('span', output.filename));
        const tracks = names(output.tracks);
        if (tracks) info.append(element('small', tracks));
        const button = Object.assign(element('button', t(output.format === 'mp4' ? 'render' : 'save')), { type: 'button' });
        button.dataset.output = output.key;
        button.addEventListener('click', () => { void save(output, button); });
        line.append(info, button);
        result.append(line);
      }
      const manifest = Object.assign(element('button', t('manifest')), { type: 'button' });
      manifest.dataset.output = 'manifest';
      manifest.addEventListener('click', () => { void save({
        filename: prepared.basename + '_export-plan.json', format: 'json',
        content: JSON.stringify(prepared.manifest, null, 2) + '\n',
      }, manifest); });
      const help = element('p', t('planned'));
      help.className = 'hint';
      result.append(manifest, help);
      readyPlan = prepared;
      // Catch editor/project updates that are not changes to a workbench control.
      // Source-file validation before each write remains owned by the existing save path.
      freshnessTimer = window.setInterval(checkReadyPlan, 500);
      setStatus('');
      inventory.hidden = false;
      result.hidden = false;
      viewFiles.textContent = files[0]?.format === 'mp4' ? t('viewVideo') : translate(WORDS.viewFiles(files.length));
      viewFiles.hidden = false;
      preflight.hidden = true;
      if (restorePrimaryFocus && (document.activeElement === preflight || document.activeElement === document.body)) {
        viewFiles.focus({ preventScroll: true });
      }
    }

    viewFiles.addEventListener('click', () => {
      if (!checkReadyPlan()) return;
      const heading = result.querySelector('.export-workbench-files-heading');
      if (!(heading instanceof HTMLElement)) return;
      heading.focus({ preventScroll: true });
      const { top, bottom } = dialog.getBoundingClientRect();
      const actions = [...result.querySelectorAll('.export-workbench-output button')];
      if (actions.some(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.top < Math.max(top, 0) || bounds.bottom > Math.min(bottom, window.innerHeight);
      })) {
        heading.scrollIntoView({ block: 'start' });
      }
    });
    preflight.addEventListener('click', async () => {
      if (busy) return;
      const restorePrimaryFocus = document.activeElement === preflight;
      reset();
      const ticket = serial;
      preflight.disabled = true;
      setStatus(t('preparing'));
      try {
        const prepared = await prepareEditorExportPlan({ intent: intent(), mode: timeline.value,
          fps: fps.value, confirmFps: confirmFps.input.checked,
          includeSecondary: !secondary.label.hidden && secondary.input.checked });
        if (ticket !== serial || !dialog.open) return;
        if (!isWorkbenchPlanCurrent(prepared)) { showError({ message: 'project-changed' }); return; }
        showPlan(prepared, restorePrimaryFocus);
      } catch (error) {
        if (ticket === serial && dialog.open) showError(error);
      } finally {
        if (ticket === serial) preflight.disabled = false;
      }
    });
    timeline.querySelector('option[value="gap_removed"]').disabled = !MaweGapRemoveData.getRemovedGapRanges().length;
    dialog.addEventListener('change', reset);
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
      if (!dialog.open) {
        reset();
        dialog.remove();
      }
    });
    close.addEventListener('click', () => dialog.close());
    expert.addEventListener('click', () => {
      dialog.close();
      // The toolbar menu closes on outside clicks; open it after this dialog's
      // click has finished bubbling through the document.
      window.requestAnimationFrame(() => {
        const target = document.getElementById('extra-export-btn');
        target?.focus();
        target?.click();
      });
    });
    reset();
    dialog.showModal();
  });
}
