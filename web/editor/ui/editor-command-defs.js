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

  add('文件与工程', [
    ['file.new', '新建工程', fileAction('new-project', fileActions.newProject)],
    ['file.open', '打开工程', fileAction('open-project', fileActions.openProject)],
    ['file.save', '保存工程', { when: canSave, run: () => editor.MaweProjectSave.saveCurrentProject() }],
    ['file.save-as', '另存为', { when: canSaveAs, run: () => editor.MaweProjectSave.saveProjectAsToFile() }],
    ['file.import-media', '导入媒体', fileAction('load-media', fileActions.importMedia)],
    ['file.import-subtitles', '导入字幕', fileAction('load-srt', fileActions.importSubtitles), null, ['SRT']],
    ['file.import-lyrics', '导入歌词', fileAction('load-lrc', fileActions.importLyrics), null, ['LRC']],
    ['file.export', '导出工程', { when: () => usable(byId('download-json')()), run: () => editor.MaweProjectSave.exportProjectToFile() }, null, ['JSON', 'MOSP']],
  ]);
  add('播放与导航', [
    ['playback.toggle', '播放/暂停', click('media-play-toggle', seekable)],
    ['playback.back', '后退', click('media-step-back', seekable)],
    ['playback.forward', '前进', click('media-step-forward', seekable)],
    ['playback.start', '跳到开头', { when: seekable, run: () => editor.MaweMediaPlayback.seekMediaTo(0) }],
    ['playback.end', '跳到结尾', { when: seekable, run: () => editor.MaweMediaPlayback.seekMediaTo(duration()) }],
    ['playback.fullscreen', '全屏', click('media-fullscreen')],
  ]);
  add('视图与工具', [
    ['view.select-tool', '选择工具', { when: hasWaveform, run: () => waveform().setTool('select') }],
    ['view.razor-tool', '分割工具', { when: hasWaveform, run: () => waveform().setTool('razor') }, null, ['razor', '剃刀']],
    ['view.multiline-waveform', '多行波形', control(() => doc.querySelector('[data-waveform-mode="multi"]'))],
    ['view.single-line-waveform', '单行波形', control(() => doc.querySelector('[data-waveform-mode="basic"]'))],
    ['view.bilingual', '双语字幕', click('multi-subtitle-quick-toggle')],
    ['view.overlap', '重叠字幕', click('overlay-quick-toggle')],
    ['view.word-timing', '字词时间码', click('word-timing-quick-toggle'), 'Q'],
    ['view.marker-editing', '标记编辑', click('markers-quick-toggle'), 'M'],
    ['view.follow-playback', '列表跟随播放', click('cue-list-follow')],
    ['view.edit-layout', '编辑布局', click('layout-edit-toggle')],
    ['view.choose-workspace', '选择工作区', { when: () => usable(byId('workspace-preset')()), run: () => {
      const select = byId('workspace-preset')();
      select.focus();
      // Some hosts don't expose a picker API; focusing still allows arrow-key selection.
      try { select.showPicker?.(); } catch { /* Native picker unavailable. */ }
    } }],
  ]);
  add('工具面板', [
    ['panel.gaps', '静音空隙', click('gap-remove-manage')],
    ['panel.markers', '标记与区段', click('markers-manage')],
    ['panel.merge', '拼合字幕', click('auto-merge-manage')],
    ['panel.extend', '延长字幕', click('subtitle-extend-manage')],
    ['panel.text-timing', '文本打轴', click('text-timing-manage')],
    ['panel.volume', '工程音量', click('audio-processing-toggle')],
    ['panel.plain-text', '纯文本编辑', { ...click('timed-text-edit-btn'), unavailableReason: '请先导入字幕' }, null, ['文稿编辑', '全文编辑', '批量编辑', 'plain text', 'transcript']],
    ['panel.text-process', '字幕处理', click('text-process-btn'), null, ['查找替换', '批量替换', '修剪空白', 'find replace']],
  ]);
  add('设置与帮助', [
    ['settings.project', '工程设置', click('project-settings-toggle')],
    ['settings.global', '全局设置', click('editor-settings-toggle')],
    ['settings.split-merge', '拆分与合并', settings('split-merge')],
    ['settings.preview', '播放预览', settings('subtitle-preview')],
    ['settings.project-color', '颜色与说话人', settings('project-color'), null,
      ['工程设置', '字幕颜色', '说话人映射', 'speaker mapping', 'subtitle colors']],
    ['settings.subtitle-color', '调色板', settings('subtitle-color'), null,
      ['全局设置', '自定义颜色', '色板', 'custom colors']],
    ['settings.developer', '开发者', settings('developer'), null, ['编辑器性能诊断', '卡顿', 'performance diagnostics', 'slowdown']],
    ['help.open', '帮助', click('help-toggle')],
    ['help.shortcuts', '快捷操作', () => editor.MaweHelpPanel.openHelpAtTab('shortcuts')],
    ['help.onboarding', '快速上手', click('help-onboarding')],
    ['settings.edit', '编辑设置', click('cue-editor-settings-toggle')],
  ]);
  add('编辑', [
    ['edit.undo', '撤销', click('undo-btn'), null, ['撤回', 'undo']],
    ['edit.redo', '重做', click('redo-btn'), null, ['恢复操作', 'redo']],
    ['edit.select-all', '选中所有字幕', { when: hasCues, run: () => editor.MaweSelection.selectAll() }, null, ['全选', 'select all']],
    ['edit.deselect', '取消选择', { when: hasSelection, run: () => editor.MaweSelection.clearSelection() }, null, ['取消全选', '清空选区', 'deselect']],
    ['edit.offset', '调整主字幕时间…', {
      when: () => !!editor.MaweSelection?.selectedIdxs.size && Number.isFinite(editor.getSubtitleTimelineDuration()),
      run: () => editor.MaweSegmentOps.openSubtitleTimeOffsetModal([...editor.MaweSelection.selectedIdxs]),
    }, null, ['整体平移', '时间偏移', '移动字幕', '时间码', 'time offset', 'shift timing']],
    ['edit.search', '过滤字幕', {
      when: () => usable(byId('search')()) && !!byId('search')().getClientRects().length,
      run: () => { const input = byId('search')(); input.focus(); input.select(); },
    }, null, ['搜索字幕', '查找', 'find', 'search']],
    ['edit.overlong', '仅看超长', click('filter-over'), null, ['字数', '筛选', '过滤', 'length']],
    ['edit.color-filter', '按颜色筛选', click('color-filter-btn', () => !byId('color-filter-btn')().closest('[hidden]')), null, ['按说话人筛选', '过滤', 'filter', 'speaker filter']],
  ]);
  add('播放与导航', [
    ['playback.previous', '上一条字幕', click('cue-panel-prev', hasCues), null, ['前一条', 'previous']],
    ['playback.next', '下一条字幕', click('cue-panel-next', hasCues)],
    ['playback.cue-start', '跳到字幕起点', boundary('start'), null, ['句首', '入点', 'in point']],
    ['playback.cue-end', '跳到字幕终点', boundary('end'), null, ['句尾', '出点', 'out point']],
  ]);
  add('视图与工具', [
    ['view.zoom-in', '放大时间轴', zoom('waveform-zoom-in', -1), null, ['放大波形', '波形缩放', '每行长度', 'zoom in']],
    ['view.zoom-out', '缩小时间轴', zoom('waveform-zoom-out', 1), null, ['缩小波形', '波形缩放', '每行长度', 'zoom out']],
    ['view.scale-up', '增大波形振幅', click('waveform-scale-up', hasWaveform), null, ['波形高度', 'amplitude']],
    ['view.scale-down', '减小波形振幅', click('waveform-scale-down', hasWaveform), null, ['波形高度', 'amplitude']],
    ['view.scale-fit', '响度适配', click('waveform-scale-fit', hasWaveform), null, ['波形振幅', 'fit waveform']],
    ['view.ass', 'ASS 字幕模式', click('ass-mode-quick-toggle'), null, ['ASS 模式']],
    ['view.ass-style', 'ASS 样式库', click('ass-style-quick-open'), null, ['样式管理']],
    ['view.ass-frame', 'ASS 实际画面预览', click('ass-frame-quick-open'), null, ['画幅', 'frame preview']],
    ['panel.waveform', '波形设置', regional('waveform', 'waveform-settings-toggle')],
    ['panel.cue-list', '字幕列表设置', regional('cue-list', 'cue-list-settings-toggle')],
  ]);
  add('工作区', [
    ['workspace.wave-right', '右侧整列波形', workspace('wave-right'), null, ['布局', 'layout']],
    ['workspace.classic', '字幕列表编辑', workspace('classic'), null, ['经典布局', 'layout']],
    ['workspace.three-fold', '三折叠布局', workspace('three-fold')],
    ['workspace.cinema', '大荧幕布局', workspace('cinema'), null, ['影院', '大屏', 'cinema']],
    ['workspace.transfer', '导入或导出工作区', regional('workspace', 'workspace-transfer-btn')],
  ]);
  add('导出', [
    ['export.srt', '导出 SRT 字幕', fileAction('download-full-srt', fileActions.exportSrt), null, ['SRT', '保存字幕', '导出字幕']],
    ['export.ass', '导出 ASS 字幕', fileAction('download-full-ass', fileActions.exportAss), null, ['ASS', '带样式', '导出字幕']],
    ['export.txt', '导出纯文本 TXT', fileAction('download-plain-text', fileActions.exportPlainText), null, ['TXT', '文稿']],
    ['export.fcp7', '导出 FCP7 XML', click('download-fcp7-export'), null, ['达芬奇', 'DaVinci Resolve', 'Premiere', '剪辑']],
    ['export.lottie', '导出 Lottie', click('download-lottie')],
    ['export.ograf', '导出 OGraf', click('download-ograf')],
  ]);
  add('工程设置', [
    ['settings.timebase', '时间与语言', settings('timebase'), null, ['帧率', '帧速率', 'FPS', '时间基准', 'timecode']],
    ['settings.subtitle-style', '字幕样式', settings('subtitle-style'), null, ['字体', '字号', '描边', '背景色', 'font', 'outline']],
    ['settings.project-tracks', '字幕轨道', settings('project-tracks'), null, ['副轨', '叠加轨', '字词轨', 'tracks']],
    ['settings.multi-subtitle', '双语字幕设置', settings('multi-subtitle'), null, ['副字幕', '绑定', '主副轨', 'bilingual']],
    ['settings.project-ai', 'AI 上下文', settings('project-ai'), null, ['术语表', '主题', 'glossary', 'AI context']],
    ['settings.project-sticker', '工程表情包', settings('project-sticker'), null, ['贴纸', 'sticker']],
  ]);
  add('全局设置', [
    ['settings.interface', '界面', settings('interface'), null, ['主题', '语言', '通知', 'theme', 'language']],
    ['settings.regions', '功能区', settings('regions'), null, ['面板', 'regions']],
    ['settings.general', '通用编辑', settings('general'), null, ['吸附', '步长', '微调', 'snap']],
    ['settings.special-edit', '高级编辑', settings('special-edit'), null, ['强调', '斜体', 'italic']],
    ['settings.shortcuts', '快捷键设置', settings('shortcuts'), null, ['改键', '键盘映射', 'hotkeys', 'key bindings']],
    ['settings.save', '保存与备份设置', settings('save'), null, ['自动保存', '恢复', 'autosave', 'backup']],
    ['settings.export', '字幕导出设置', settings('export'), null, ['导出说话人', '从零']],
    ['settings.export-more', '更多导出设置', settings('export-more')],
    ['settings.ai', 'AI 功能', settings('ai'), null, ['API Key', '模型', '供应商', 'model', 'LLM']],
    ['settings.sticker', '全局表情包', settings('sticker'), null, ['贴纸', 'sticker']],
    ['settings.easter-eggs', '彩蛋', settings('easter-eggs')],
    ['settings.about', '关于', settings('about'), null, ['版本', 'version']],
  ]);
  add('帮助', [
    ['help.new-features', '新功能', click('editor-new-features-toolbar')],
    ...[
      ['basic', '基础操作'], ['waveform', '波形区'], ['quick-edit', '快捷编辑'],
      ['playback', '播放与导航'], ['fine-tuning', '微调字幕'], ['gap', '空隙操作'],
      ['ass', 'ASS 字幕样式'], ['word-timing', '字词时间码'], ['multi', '双语字幕'],
      ['export', '导出与烧录'], ['markers', '标记与区段'], ['batch', '批量操作'],
    ].map(([tab, title]) => ['help.' + tab, title, () => editor.MaweHelpPanel.openHelpAtTab(tab)]),
  ]);
}
