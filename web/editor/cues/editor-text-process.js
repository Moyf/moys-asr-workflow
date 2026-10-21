// 文本处理：处理项选择、预览与确认应用。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweTextProcess 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
(function initMaweTextProcess(global) {
  'use strict';



  // === 文本处理 ===
  const textProcessButton = document.getElementById('text-process-btn');


  const textProcessSelectedOnlyCb = document.getElementById('text-process-selected-only');


  const textProcessSelectedOnlyHint = document.getElementById('text-process-selected-only-hint');


  const textProcessScopeInfo = document.getElementById('text-process-scope-info');


  const textProcessPreview = document.getElementById('text-process-preview');


  const textProcessConfirm = document.getElementById('text-process-confirm');


  const textProcessTrim = document.getElementById('text-process-trim');


  const textProcessCapitalize = document.getElementById('text-process-capitalize');


  const textProcessConvertNumbers = document.getElementById('text-process-convert-numbers');


  const textProcessPrefixInput = document.getElementById('text-process-prefix-input');


  const textProcessSuffixInput = document.getElementById('text-process-suffix-input');


  const textProcessCustomWrapFields = document.getElementById('text-process-custom-wrap-fields');


  const textProcessStripMarkdown = document.getElementById('text-process-strip-markdown');


  const wrapCharsModal = document.getElementById('wrap-chars-modal');


  const wrapCharsLeftInput = document.getElementById('wrap-chars-left');


  const wrapCharsRightInput = document.getElementById('wrap-chars-right');


  let wrapCharsScope = [];
  let textProcessWrapPresets = [];
  let textProcessPreviewExpanded = false;
  const textProcessPreviewOpenRows = new Map();


  let textProcessSelectionSnapshot = [];


  let textProcessScope = null;



  function textProcessSelectionTargets() {
    const targets = [...MaweSelection.selectedIdxs]
      .sort((a, b) => a - b)
      .map((index) => ({ kind: 'main', index }));
    const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
    if (extensionTrack) {
      [...MaweSelection.selectedExtensionIdxs]
        .sort((a, b) => a - b)
        .forEach((index) => targets.push({
          kind: 'extension',
          index,
          trackId: extensionTrack.id,
        }));
    }
    return targets;
  }



  function textProcessAllTargets() {
    return MaweBoot.DATA.segments.map((_, index) => ({ kind: 'main', index }));
  }



  function textProcessTargetSegments(target) {
    return target?.kind === 'extension'
      ? MaweMultiSubtitleCore.getExtensionTrack(target.trackId)?.segments || []
      : MaweBoot.DATA.segments;
  }



  function textProcessTargetLabel(target) {
    return `${target?.kind === 'extension' ? '副字幕' : '主字幕'}第 ${(target?.index ?? 0) + 1} 条`;
  }



  function textProcessTargets() {
    return textProcessScope && textProcessScope.length
      ? textProcessScope
      : textProcessAllTargets();
  }



  function buildTextProcessPreview(targets, options) {
    return (Array.isArray(targets) ? targets : []).flatMap((target) => {
      const segments = textProcessTargetSegments(target);
      const segment = segments[target.index];
      if (!segment) return [];
      const before = String(segment.text == null ? '' : segment.text);
      const after = window.AsrEditorUtils.applyTextProcessing(before, options);
      return [{ ...target, before, after, changed: before !== after }];
    });
  }



  function getTextProcessOptions() {
    const wraps = textProcessWrapPresets.map((preset) => preset.id === 'custom'
      ? { left: textProcessPrefixInput.value, right: textProcessSuffixInput.value } : preset);
    return {
      trim: textProcessTrim.checked,
      capitalize: textProcessCapitalize.checked,
      convertChineseNumbers: textProcessConvertNumbers.checked,
      stripMarkdown: textProcessStripMarkdown.checked,
      addWrapChars: wraps.length > 0,
      wrapPairs: wraps.map(({ left, right }) => ({ left, right })),
      wrapLeft: wraps.map((preset) => preset.left).join(''),
      wrapRight: wraps.map((preset) => preset.right).reverse().join(''),
      skipWrapped: true,
      assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    };
  }



  function refreshTextProcessScopeInfo() {
    const selected = textProcessScope && textProcessScope.length;
    textProcessScopeInfo.textContent = selected
      ? `当前范围：仅选中的 ${textProcessScope.length} 条字幕`
      : `当前范围：全部 ${MaweBoot.DATA.segments.length} 条字幕`;
    textProcessScopeInfo.classList.toggle('selected', Boolean(selected));
  }



  function refreshTextProcessSelectionControl() {
    const available = textProcessSelectionSnapshot.length > 0;
    textProcessSelectedOnlyCb.disabled = !available;
    if (!available) textProcessSelectedOnlyCb.checked = false;
    if (textProcessSelectedOnlyHint) textProcessSelectedOnlyHint.hidden = available;
    textProcessScope = textProcessSelectedOnlyCb.checked
      ? [...textProcessSelectionSnapshot] : null;
    refreshTextProcessScopeInfo();
  }



  function renderTextProcessPreview() {
    const options = getTextProcessOptions();
    const wrapHasCharacters = options.addWrapChars && (options.wrapLeft || options.wrapRight);
    const hasOperation = textProcessTrim.checked || textProcessCapitalize.checked
      || textProcessConvertNumbers.checked || textProcessStripMarkdown.checked || wrapHasCharacters;
    const targets = textProcessTargets();
    textProcessPreview.querySelectorAll('details[data-target]').forEach((details) => {
      textProcessPreviewOpenRows.set(details.dataset.target, details.open);
    });
    textProcessPreview.replaceChildren();
    if (!hasOperation) {
      textProcessPreview.textContent = '请选择至少一项文本处理操作';
      textProcessPreview.style.color = '';
      textProcessConfirm.disabled = true;
      return;
    }
    const rows = buildTextProcessPreview(targets, options);
    const result = {
      targetCount: rows.length,
      changedCount: rows.filter((row) => row.changed).length,
      rows,
    };
    textProcessPreview.style.color = result.changedCount ? '' : 'var(--text-muted)';
    const changedRows = result.rows.filter((row) => row.changed);
    const summary = document.createElement('div');
    summary.className = 'replace-preview-summary text-process-preview-summary';
    const summaryText = document.createElement('span');
    summaryText.textContent = result.changedCount
      ? `将处理 ${result.targetCount} 条字幕，预计修改 ${result.changedCount} 条（展开查看前后文本）`
      : `选定的 ${result.targetCount} 条字幕不会发生变化`;
    summary.appendChild(summaryText);
    const detailRows = [];
    let expandAllButton = null;
    if (changedRows.length) {
      expandAllButton = document.createElement('button');
      expandAllButton.type = 'button';
      expandAllButton.className = 'text-process-preview-toggle';
      expandAllButton.textContent = '全部展开';
      summary.appendChild(expandAllButton);
    }
    textProcessPreview.appendChild(summary);
    changedRows.forEach((row) => {
      const details = document.createElement('details');
      details.className = 'replace-preview-row';
      details.dataset.target = `${row.kind}:${row.trackId || ''}:${row.index}`;
      details.open = textProcessPreviewOpenRows.get(details.dataset.target) ?? textProcessPreviewExpanded;
      detailRows.push(details);
      const title = document.createElement('summary');
      title.textContent = textProcessTargetLabel(row);
      details.appendChild(title);
      const before = document.createElement('div');
      before.className = 'replace-preview-before';
      before.textContent = `处理前：${row.before}`;
      const after = document.createElement('div');
      after.className = 'replace-preview-after';
      after.textContent = `处理后：${row.after}`;
      details.append(before, after);
      textProcessPreview.appendChild(details);
    });
    if (expandAllButton) {
      const refreshExpandLabel = () => {
        expandAllButton.textContent = detailRows.every((details) => details.open)
          ? '全部收缩' : '全部展开';
      };
      expandAllButton.addEventListener('click', () => {
        const expand = !detailRows.every((details) => details.open);
        textProcessPreviewExpanded = expand;
        textProcessPreviewOpenRows.clear();
        detailRows.forEach((details) => { details.open = expand; });
        refreshExpandLabel();
      });
      detailRows.forEach((details) => details.addEventListener('toggle', refreshExpandLabel));
      refreshExpandLabel();
    }
    textProcessConfirm.disabled = false;
  }



  function refreshTextProcessInputState() {
    const customWrap = textProcessWrapPresets.some((preset) => preset.id === 'custom');
    if (textProcessCustomWrapFields) textProcessCustomWrapFields.hidden = !customWrap;
    document.querySelectorAll('#text-process-wrap-presets-ass [data-wrap-preset-id], #text-process-wrap-presets-ass-sentence [data-wrap-preset-id], #text-process-wrap-presets-common [data-wrap-preset-id]')
      .forEach((button) => {
      button.setAttribute('aria-pressed', String(textProcessWrapPresets.some((preset) => preset.id === button.dataset.wrapPresetId)));
    });
  }



  function closeTextProcessModal() {
    MaweDom.textProcessModal.classList.remove('show');
  }


  // 「左右添加字符」目标描述：主字幕沿用纯下标（旧调用兼容），叠加字幕用
  // { kind: 'overlay', index }。按 kind + index 去重排序，保证命令可复现。
  function normalizeWrapCharTargets(scope) {
    return [...new Map((Array.isArray(scope) ? scope : [])
      .map((entry) => (entry && typeof entry === 'object'
        ? { kind: entry.kind === 'overlay' ? 'overlay' : 'main', index: entry.index }
        : { kind: 'main', index: entry }))
      .filter((target) => Number.isInteger(target.index) && target.index >= 0)
      .map((target) => [`${target.kind}:${target.index}`, target]))
      .values()]
      .sort((a, b) => (a.kind === b.kind ? a.index - b.index : a.kind === 'main' ? -1 : 1));
  }

  function wrapCharTargetSegments(target) {
    return target.kind === 'overlay'
      ? (getOverlayTrack()?.segments || [])
      : MaweBoot.DATA.segments;
  }

  // 「左右添加字符」：在字幕文本两端插入字符（支持多选批量）。插入一律双符号形式；
  // 已用同一对符号包裹的条目跳过，不重复包裹。
  // 叠加字幕目标写入叠加轨数组并同步叠加轨脏标志；字词时间码提醒只适用于
  // 主字幕（叠加段不参与字词时间码联动）。
  // warnWordTimings=false 时不再提示字词时间码失配：右键快捷包裹属于刻意
  // 加装饰符号，字词时间码必然对不上，警告只会造成困扰。
  function applyWrapChars(scope, left, right, label = '左右添加字符', { warnWordTimings = true } = {}) {
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    const targets = normalizeWrapCharTargets(scope);
    if (!targets.length) return;
    const { wrapCharsAroundText } = window.AsrEditorUtils;
    const previews = [];
    targets.forEach((target) => {
      const segment = wrapCharTargetSegments(target)[target.index];
      if (!segment) return;
      previews.push({
        target,
        ...wrapCharsAroundText(segment.text, left, right,
          MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule),
      });
    });
    const skipped = previews.filter((row) => row.skipped).length;
    if (!previews.some((row) => row.changed)) {
      MaweHint.flashHint(skipped ? '选中字幕已包裹相同符号，未重复添加' : '没有可添加字符的字幕', 'invalid');
      return;
    }
    return MaweCommands.run(label, (command) => {
      let changed = 0, staleWordTimings = 0, overlayChanged = false;
      previews.forEach((row) => {
        if (!row.changed) return;
        const segment = wrapCharTargetSegments(row.target)[row.target.index];
        if (!segment) return;
        const previousText = segment.text;
        segment.text = row.text;
        segment._dirty = true;
        changed += 1;
        if (row.target.kind === 'overlay') overlayChanged = true;
        else if (window.AsrEditorUtils.planWordTimingTextSync(segment, previousText)?.warn) staleWordTimings += 1;
      });
      if (overlayChanged) {
        const overlay = getOverlayTrack();
        if (overlay) overlay._dirty = true;
      }
      command.commit({ cueList: true, waveform: 'overlay', preview: 'update' });
      MaweHistory.updateUndoRedoButtons();
      MaweHint.flashHint(
        skipped ? `已为 ${changed} 条字幕添加字符；${skipped} 条已包裹相同符号，已跳过` : `已为 ${changed} 条字幕添加字符`,
        'success',
      );
      if (warnWordTimings && staleWordTimings) {
        MaweHint.flashHint(`${staleWordTimings} 条字幕的字词时间码文字未随字符添加更新，请按需检查`, 'warning');
      }
    });
  }


  function openWrapCharsModal(scope) {
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    wrapCharsScope = normalizeWrapCharTargets(Array.isArray(scope) ? scope : [...MaweSelection.selectedIdxs]);
    if (!wrapCharsScope.length) {
      MaweHint.flashHint('请先选择要处理的字幕', 'invalid');
      return;
    }
    if (wrapCharsLeftInput) wrapCharsLeftInput.value = '';
    if (wrapCharsRightInput) wrapCharsRightInput.value = '';
    wrapCharsModal?.classList.add('show');
    setTimeout(() => {
      if (wrapCharsModal?.classList.contains('show') && !wrapCharsModal.contains(document.activeElement)) {
        wrapCharsLeftInput?.focus();
      }
    }, 50);
  }


  function closeWrapCharsModal() {
    wrapCharsModal?.classList.remove('show');
  }



  function openTextProcessModal() {
    textProcessWrapPresets = [];
    textProcessPreviewExpanded = false;
    textProcessPreviewOpenRows.clear();
    textProcessPreview.replaceChildren();
    if (!MaweBoot.DATA.segments.length && !MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments?.length) {
      MaweHint.flashHint('当前没有可处理的字幕', 'invalid');
      return;
    }
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    textProcessSelectionSnapshot = textProcessSelectionTargets();
    textProcessSelectedOnlyCb.checked = textProcessSelectionSnapshot.length > 0;
    refreshTextProcessSelectionControl();
    [textProcessTrim, textProcessCapitalize, textProcessConvertNumbers,
      textProcessStripMarkdown].forEach((input) => { input.checked = false; });
    textProcessWrapPresets = [];
    textProcessPrefixInput.value = '';
    textProcessSuffixInput.value = '';
    refreshTextProcessInputState();
    MaweDom.textProcessModal.classList.add('show');
    renderTextProcessPreview();
    setTimeout(() => textProcessTrim.focus(), 50);
  }

  global.MaweTextProcess = Object.freeze({
    textProcessButton,
    textProcessSelectedOnlyCb,
    textProcessSelectedOnlyHint,
    textProcessScopeInfo,
    textProcessPreview,
    textProcessConfirm,
    textProcessTrim,
    textProcessCapitalize,
    textProcessConvertNumbers,
    textProcessPrefixInput,
    textProcessSuffixInput,
    textProcessCustomWrapFields,
    textProcessStripMarkdown,
    get textProcessSelectionSnapshot() { return textProcessSelectionSnapshot; },
    set textProcessSelectionSnapshot(v) { textProcessSelectionSnapshot = v; },
    get textProcessScope() { return textProcessScope; },
    set textProcessScope(v) { textProcessScope = v; },
    textProcessSelectionTargets,
    textProcessAllTargets,
    textProcessTargetSegments,
    textProcessTargetLabel,
    textProcessTargets,
    buildTextProcessPreview,
    getTextProcessOptions,
    refreshTextProcessScopeInfo,
    refreshTextProcessSelectionControl,
    renderTextProcessPreview,
    refreshTextProcessInputState,
    closeTextProcessModal,
    openTextProcessModal,
    get textProcessWrapPresets() { return [...textProcessWrapPresets]; },
    set textProcessWrapPresets(value) { textProcessWrapPresets = [...value]; },
    wrapCharsModal,
    wrapCharsLeftInput,
    wrapCharsRightInput,
    get wrapCharsScope() { return wrapCharsScope; },
    set wrapCharsScope(v) { wrapCharsScope = v; },
    applyWrapChars,
    openWrapCharsModal,
    closeWrapCharsModal
  });
})(typeof window !== 'undefined' ? window : globalThis);
