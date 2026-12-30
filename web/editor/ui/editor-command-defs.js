// Keep commands on the same paths as the editor's existing controls.
export function registerBuiltinCommands(palette, editor, doc, fileActions = {}) {
  const byId = id => () => doc.getElementById(id);
  const usable = el => !!el && !el.matches(':disabled, .disabled, [aria-disabled="true"], [hidden]');
  const click = (id, when) => control(byId(id), when);
  const fileAction = (id, run) => ({ when: () => !!run && usable(byId(id)()), run: () => run() });
  function control(get, when = () => true) {
    return { when: () => usable(get()) && when(), run: () => get().click() };
  }
  const duration = () => editor.MaweMediaPlayback.transportDuration();
  const seekable = () => duration() > 0;
  const waveform = () => editor.MaweCoreState.waveformEditor;
  const hasWaveform = () => !!waveform();
  const canSaveAs = () => !editor.MaweState.projectLoadPending && !editor.MaweServerSave.projectSaveInFlight
    && !editor.MaweServerSave.projectCheckpointInFlight;
  const canSave = () => canSaveAs() && (editor.MaweServerSave.requiresMigrationSaveAs
    || editor.MaweServerSave.projectSaveTargetEnabled() || usable(byId('save-project')()));
  const settings = tab => () => editor.MaweSettingsPanels.openEditorSettingsAtTab(`editor-settings-tab-${tab}`);
  const hasCues = () => !!editor.MaweBoot?.DATA?.tracks?.some(track => track.segments?.length);
  const hasSelection = () => ['main', 'extension', 'overlay'].some(track =>
    !!editor.MaweState.selection?.indices(track).size);
  const boundary = side => ({
    when: () => seekable() && !!editor.getCurrentCuePanelTarget?.(),
    run: () => editor.MaweNavPreview.seekCurrentCueBoundary(side),
  });
  const regional = (region, id) => ({
    when: () => usable(byId(id)()) && !byId(id)().closest('[hidden]'),
    run: () => editor.MaweSettingsPanels.openRegionalSettings(region),
  });
  function changeSelection(select, value) {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  // Single-line mode zooms the visible window. Multi-line mode changes row length.
  const zoom = (id, step) => {
    const rows = byId('waveform-seconds-per-row');
    const next = () => rows().options[rows().selectedIndex + step];
    return {
      when: () => hasWaveform() && (usable(rows()) ? usable(next()) : usable(byId(id)())),
      run: () => usable(rows()) ? changeSelection(rows(), next().value) : byId(id)().click(),
    };
  };
  const workspace = preset => ({
    when: () => {
      const select = byId('workspace-preset')();
      return usable(select) && [...select.options].some(option => option.value === preset && usable(option));
    },
    run: () => changeSelection(byId('workspace-preset')(), preset),
  });
  const bindings = {
    'settings.project': 'settings-project', 'settings.global': 'settings-global', 'settings.shortcuts': 'settings-shortcuts',
    'file.save': 'save', 'file.save-as': 'save-as', 'playback.toggle': 'play',
    'playback.start': 'home', 'playback.end': 'end', 'playback.cue-start': 'cue-start',
    'playback.cue-end': 'cue-end', 'view.select-tool': 'select-tool', 'view.razor-tool': 'razor-tool',
    'edit.undo': 'undo', 'edit.redo': 'redo', 'edit.select-all': 'select-all', 'edit.deselect': 'deselect',
  };
  const add = (category, rows) => {
    for (const [id, title, action, shortcut, keywords = []] of rows) {
      palette.register({ id, category, title, shortcut, shortcutId: bindings[id], keywords,
        ...(typeof action === 'function' ? { run: action } : action) });
    }
  };

  add('ui.files.projects', [
    ['file.new', 'ui.new.project', fileAction('new-project', fileActions.newProject)],
    ['file.open', 'ui.open.project', fileAction('open-project', fileActions.openProject)],
    ['file.save', 'ui.save.project', { when: canSave, run: () => editor.MaweProjectSave.saveCurrentProject() }],
    ['file.save-as', 'ui.save.as', { when: canSaveAs, run: () => editor.MaweProjectSave.saveProjectAsToFile() }],
    ['file.import-media', 'ui.import.media', fileAction('load-media', fileActions.importMedia)],
    ['file.import-subtitles', 'ui.import.subtitles', fileAction('load-srt', fileActions.importSubtitles), null, ['SRT']],
    ['file.import-lyrics', 'ui.import.lyrics', fileAction('load-lrc', fileActions.importLyrics), null, ['LRC']],
    ['file.export', 'ui.export.project', { when: () => usable(byId('download-json')()), run: () => editor.MaweProjectSave.exportProjectToFile() }, null, ['JSON', 'MOSP']],
  ]);
  add('ui.playback.and.navigation', [
    ['playback.toggle', 'ui.play.pause.2', click('media-play-toggle', seekable)],
    ['playback.back', 'ui.step.back', click('media-step-back', seekable)],
    ['playback.forward', 'ui.step.forward', click('media-step-forward', seekable)],
    ['playback.start', 'ui.jump.to.start.2', { when: seekable, run: () => editor.MaweMediaPlayback.seekMediaTo(0) }],
    ['playback.end', 'ui.jump.to.end.2', { when: seekable, run: () => editor.MaweMediaPlayback.seekMediaTo(duration()) }],
    ['playback.fullscreen', 'ui.fullscreen', click('media-fullscreen')],
  ]);
  add('ui.view.tools', [
    ['view.select-tool', 'ui.select.tool', { when: hasWaveform, run: () => waveform().setTool('select') }],
    ['view.razor-tool', 'ui.razor.tool', { when: hasWaveform, run: () => waveform().setTool('razor') }, null, ['razor', '剃刀']],
    ['view.multiline-waveform', 'ui.multiline.waveform', control(() => doc.querySelector('[data-waveform-mode="multi"]'))],
    ['view.single-line-waveform', 'ui.single.line.waveform', control(() => doc.querySelector('[data-waveform-mode="basic"]'))],
    ['view.bilingual', 'ui.bilingual.subtitles', click('multi-subtitle-quick-toggle')],
    ['view.overlap', 'ui.overlapping.subtitles', click('overlay-quick-toggle')],
    ['view.word-timing', 'ui.word.timings', click('word-timing-quick-toggle'), 'Q'],
    ['view.marker-editing', 'ui.marker.editing', click('markers-quick-toggle'), 'M'],
    ['view.follow-playback', 'ui.follow.playback.in.subtitle.list', click('cue-list-follow')],
    ['view.edit-layout', 'ui.edit.layout', click('layout-edit-toggle')],
    ['view.choose-workspace', 'ui.choose.workspace', { when: () => usable(byId('workspace-preset')()), run: () => {
      const select = byId('workspace-preset')();
      select.focus();
      // Some hosts don't expose a picker API; focusing still allows arrow-key selection.
      try { select.showPicker?.(); } catch { /* Native picker unavailable. */ }
    } }],
  ]);
  add('ui.tool.panels', [
    ['panel.gaps', 'ui.silent.gaps', click('gap-remove-manage')],
    ['panel.markers', 'ui.markers.and.regions', click('markers-manage')],
    ['panel.merge', 'ui.join.merge.subtitles', click('auto-merge-manage')],
    ['panel.extend', 'ui.extend.subtitles', click('subtitle-extend-manage')],
    ['panel.text-timing', 'ui.text.timing', click('text-timing-manage')],
    ['panel.volume', 'ui.project.volume', click('audio-processing-toggle')],
    ['panel.plain-text', 'ui.plain.text.edit.2', { ...click('timed-text-edit-btn'), unavailableReason: '请先导入字幕' }, null, ['文稿编辑', '全文编辑', '批量编辑', 'plain text', 'transcript']],
    ['panel.text-process', 'ui.subtitle.processing', click('text-process-btn'), null, ['查找替换', '批量替换', '修剪空白', 'find replace']],
  ]);
  add('ui.settings.help', [
    ['settings.project', 'ui.project.settings', click('project-settings-toggle')],
    ['settings.global', 'ui.global.settings', click('editor-settings-toggle')],
    ['settings.split-merge', 'ui.split.merge', settings('split-merge')],
    ['settings.preview', 'ui.playback.preview', settings('subtitle-preview')],
    ['settings.project-color', 'ui.colors.and.speakers', settings('project-color'), null,
      ['工程设置', '字幕颜色', '说话人映射', 'speaker mapping', 'subtitle colors']],
    ['settings.subtitle-color', 'ui.palette', settings('subtitle-color'), null,
      ['全局设置', '自定义颜色', '色板', 'custom colors']],
    ['settings.developer', 'ui.developer', settings('developer'), null, ['编辑器性能诊断', '卡顿', 'performance diagnostics', 'slowdown']],
    ['help.open', 'ui.help', click('help-toggle')],
    ['help.shortcuts', 'ui.shortcuts', () => editor.MaweHelpPanel.openHelpAtTab('shortcuts')],
    ['help.onboarding', 'ui.quick.start', click('help-onboarding')],
    ['settings.edit', 'ui.editor.settings', click('cue-editor-settings-toggle')],
  ]);
  add('ui.edit', [
    ['edit.undo', 'ui.undo.2', click('undo-btn'), null, ['撤回', 'undo']],
    ['edit.redo', 'ui.redo', click('redo-btn'), null, ['恢复操作', 'redo']],
    ['edit.select-all', 'ui.select.all.subtitles', { when: hasCues, run: () => editor.MaweSelection.selectAll() }, null, ['全选', 'select all']],
    ['edit.deselect', 'ui.deselect.2', { when: hasSelection, run: () => editor.MaweSelection.clearSelection() }, null, ['取消全选', '清空选区', 'deselect']],
    ['edit.offset', 'ui.shift.selected.main.subtitles', {
      when: () => !!editor.MaweSelection?.selectedIdxs.size && Number.isFinite(editor.getSubtitleTimelineDuration()),
      run: () => editor.MaweSegmentOps.openSubtitleTimeOffsetModal([...editor.MaweSelection.selectedIdxs]),
    }, null, ['整体平移', '时间偏移', '移动字幕', '时间码', 'time offset', 'shift timing']],
    ['edit.search', 'ui.filter.subtitles', {
      when: () => usable(byId('search')()) && !!byId('search')().getClientRects().length,
      run: () => { const input = byId('search')(); input.focus(); input.select(); },
    }, null, ['搜索字幕', '查找', 'find', 'search']],
    ['edit.overlong', 'ui.long.only', click('filter-over'), null, ['字数', '筛选', '过滤', 'length']],
    ['edit.color-filter', 'ui.filter.by.color', click('color-filter-btn', () => !byId('color-filter-btn')().closest('[hidden]')), null, ['按说话人筛选', '过滤', 'filter', 'speaker filter']],
  ]);
  add('ui.playback.and.navigation', [
    ['playback.previous', 'ui.previous.subtitle', click('cue-panel-prev', hasCues), null, ['前一条', 'previous']],
    ['playback.next', 'ui.next.subtitle', click('cue-panel-next', hasCues)],
    ['playback.cue-start', 'ui.jump.to.cue.start', boundary('start'), null, ['句首', '入点', 'in point']],
    ['playback.cue-end', 'ui.jump.to.cue.end', boundary('end'), null, ['句尾', '出点', 'out point']],
  ]);
  add('ui.view.tools', [
    ['view.zoom-in', 'ui.zoom.in', zoom('waveform-zoom-in', -1), null, ['放大波形', '波形缩放', '每行长度', 'zoom in']],
    ['view.zoom-out', 'ui.zoom.out', zoom('waveform-zoom-out', 1), null, ['缩小波形', '波形缩放', '每行长度', 'zoom out']],
    ['view.scale-up', 'ui.increase.waveform.amplitude', click('waveform-scale-up', hasWaveform), null, ['波形高度', 'amplitude']],
    ['view.scale-down', 'ui.decrease.waveform.amplitude', click('waveform-scale-down', hasWaveform), null, ['波形高度', 'amplitude']],
    ['view.scale-fit', 'ui.fit.by.loudness', click('waveform-scale-fit', hasWaveform), null, ['波形振幅', 'fit waveform']],
    ['view.ass', 'ui.ass.subtitle.mode', click('ass-mode-quick-toggle'), null, ['ASS 模式']],
    ['view.ass-style', 'ui.ass.style.library', click('ass-style-quick-open'), null, ['样式管理']],
    ['view.ass-frame', 'ui.actual.ass.frame.preview', click('ass-frame-quick-open'), null, ['画幅', 'frame preview']],
    ['panel.waveform', 'ui.waveform.settings', regional('waveform', 'waveform-settings-toggle')],
    ['panel.cue-list', 'ui.subtitle.list.settings', regional('cue-list', 'cue-list-settings-toggle')],
  ]);
  add('ui.workspace', [
    ['workspace.wave-right', 'ui.waveform.column.right', workspace('wave-right'), null, ['布局', 'layout']],
    ['workspace.classic', 'ui.subtitle.list.editor.2', workspace('classic'), null, ['经典布局', 'layout']],
    ['workspace.three-fold', 'ui.three.fold.layout', workspace('three-fold')],
    ['workspace.cinema', 'ui.cinema.screen.layout', workspace('cinema'), null, ['影院', '大屏', 'cinema']],
    ['workspace.transfer', 'ui.import.or.export.workspaces', regional('workspace', 'workspace-transfer-btn')],
  ]);
  add('ui.export', [
    ['export.srt', 'ui.export.srt.subtitles', fileAction('download-full-srt', fileActions.exportSrt), null, ['SRT', '保存字幕', '导出字幕']],
    ['export.ass', 'ui.export.ass.subtitles', fileAction('download-full-ass', fileActions.exportAss), null, ['ASS', '带样式', '导出字幕']],
    ['export.txt', 'ui.export.plain.text.txt.2', fileAction('download-plain-text', fileActions.exportPlainText), null, ['TXT', '文稿']],
    ['export.fcp7', 'ui.export.fcp7.xml', click('download-fcp7-export'), null, ['达芬奇', 'DaVinci Resolve', 'Premiere', '剪辑']],
    ['export.lottie', 'ui.export.lottie.2', click('download-lottie')],
    ['export.ograf', 'ui.export.ograf', click('download-ograf')],
  ]);
  add('ui.project.settings', [
    ['settings.timebase', 'ui.time.and.language', settings('timebase'), null, ['帧率', '帧速率', 'FPS', '时间基准', 'timecode']],
    ['settings.subtitle-style', 'ui.subtitle.style', settings('subtitle-style'), null, ['字体', '字号', '描边', '背景色', 'font', 'outline']],
    ['settings.project-tracks', 'ui.subtitle.track', settings('project-tracks'), null, ['副轨', '叠加轨', '字词轨', 'tracks']],
    ['settings.multi-subtitle', 'ui.bilingual.subtitle.settings', settings('multi-subtitle'), null, ['副字幕', '绑定', '主副轨', 'bilingual']],
    ['settings.project-ai', 'ui.project.ai.context', settings('project-ai'), null, ['术语表', '主题', 'glossary', 'AI context']],
    ['settings.project-sticker', 'ui.project.stickers', settings('project-sticker'), null, ['贴纸', 'sticker']],
  ]);
  add('ui.global.settings', [
    ['settings.interface', 'ui.interface', settings('interface'), null, ['主题', '语言', '通知', 'theme', 'language']],
    ['settings.regions', 'ui.functional.areas', settings('regions'), null, ['面板', 'regions']],
    ['settings.general', 'ui.general.editing', settings('general'), null, ['吸附', '步长', '微调', 'snap']],
    ['settings.special-edit', 'ui.advanced.editing', settings('special-edit'), null, ['强调', '斜体', 'italic']],
    ['settings.shortcuts', 'ui.keyboard.shortcut.settings', settings('shortcuts'), null, ['改键', '键盘映射', 'hotkeys', 'key bindings']],
    ['settings.save', 'ui.save.and.backup.settings', settings('save'), null, ['自动保存', '恢复', 'autosave', 'backup']],
    ['settings.export', 'ui.subtitle.export.settings', settings('export'), null, ['导出说话人', '从零']],
    ['settings.export-more', 'ui.more.export.settings', settings('export-more')],
    ['settings.ai', 'ui.ai.features', settings('ai'), null, ['API Key', '模型', '供应商', 'model', 'LLM']],
    ['settings.sticker', 'ui.global.stickers', settings('sticker'), null, ['贴纸', 'sticker']],
    ['settings.easter-eggs', 'ui.easter.eggs', settings('easter-eggs')],
    ['settings.about', 'ui.about', settings('about'), null, ['版本', 'version']],
  ]);
  add('ui.help', [
    ['help.new-features', 'ui.what.s.new', click('editor-new-features-toolbar')],
    ...[
      ['basic', 'ui.basic.operations'], ['waveform', 'ui.waveform.area'], ['quick-edit', 'ui.quick.edit'],
      ['playback', 'ui.playback.and.navigation'], ['fine-tuning', 'ui.subtitle.fine.tuning'], ['gap', 'ui.gap.operations'],
      ['ass', 'ui.ass.subtitle.styles'], ['word-timing', 'ui.word.timings'], ['multi', 'ui.bilingual.subtitles'],
      ['export', 'ui.export.and.burn'], ['markers', 'ui.markers.and.regions'], ['batch', 'ui.batch.actions'],
    ].map(([tab, title]) => ['help.' + tab, title, () => editor.MaweHelpPanel.openHelpAtTab(tab)]),
  ]);
}
