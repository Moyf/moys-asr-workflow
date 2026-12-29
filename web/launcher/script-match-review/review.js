(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const PAGE_SIZE = 50;
  const MIN_TIMELINE_SPAN = 500;
  const SEEK_MAX_TIMELINE_SPAN = 30_000;
  const MAX_SCROLL_WIDTH = 8_000_000;
  const NOTES_GAP = 8;
  const MAX_DIFF_CELLS = 250_000;
  const MAX_PAGE_DIFF_CELLS = 1_000_000;
  const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const zh = {
    discard: "要清除此组的手动改字吗？",
    title: 'MAW 文稿匹配对照', reset: '重置筛选', export: '导出调整后的 MOSP', warnings: '匹配说明',
    exportHint: '建议优先使用启动台的「文稿修正」操作',
    range: '时间 / 差异', before: '原始字幕', script: '文稿候选', after: '调整后的字幕',
    noResults: '没有符合条件的差异。', prev: '上一页', next: '下一页', timeline: '时间分布',
    timelineHint: '滚轮平移 · Ctrl+滚轮横向缩放 · 点击字幕块定位', fit: '重置缩放', seek: '定位时间（秒）', locate: '定位',
    span10: '10 秒窗口', span30: '30 秒窗口', span60: '1 分钟窗口', presets: '常用时间窗口',
    jump: '跳转到时间线位置', notesCount: n => `${n} 条说明`,
    search: '搜索字幕或文稿', filter: '筛选差异', different: '只看差异', all: '全部对照组',
    fragment: '候选长度异常 · 保留原文', unmatched: '无对应文稿 · 保留原文', estimated: '字词时间码估算',
    clipped: '重叠 · 已裁短', dropped: '重叠 · 未纳入结果', overlay: '禁用字幕已移至叠加轨', timing: '时间或分段变化',
    attributes: '词项或字幕属性变化',
    manual: '已调整', changed: '字幕有变化', disabled: '禁用', none: '—', edit: '修改字幕',
    added: n => `新增 ${n} 字`, removed: n => `删除 ${n} 字`, punctuation: '标点变化',
    breaksOnly: '仅断句变化', manuscriptDiff: '结果与文稿不同', diffLimited: '文字变化过多，未逐字标注',
    filters: {
      different: ['只看变化和异常', '显示文字、时间或分段有变化的组，也包括匹配异常和手动调整。'],
      all: ['显示全部', '显示所有字幕组，包括完全没变的组。'],
      fragment: ['保留原字幕：候选长短差太多', '对应文稿片段比原字幕过短或过长，系统没有采用它，保留了原字幕。'],
      unmatched: ['保留原字幕：没找到对应文稿', '没有找到可靠的文稿片段，系统没有替换原字幕。'],
      estimated: ['估算了字词时间', '原字幕没有字词级时间码，系统按整段的起止时间估算；不等于音频重新对齐。'],
      overlay: ['禁用字幕移至叠加轨', '原时间、词码和禁用状态均保留。恢复本组时会将这条字幕放回主轨。'],
      attributes: ['词项或字幕属性变化', '正文与段起止相同，但词项、身份或其他保存字段有变化。恢复本组可取回原字段。'],
      clipped: ['因时间重叠而缩短', '原字幕与新字幕部分重叠，只在剩余的空档保留原字幕。'],
      dropped: ['因时间重叠而未保留', '原字幕的时间被新字幕完全覆盖，没有空档可保留，因此未出现在匹配结果中。'],
      timing: ['起止时间或分段已变', '显示起止时间发生变化，或原字幕被拆分、合并的组。'],
      manual: ['手动调整过', '只显示当前已改字或已恢复原字幕的组。'],
    },
    restore: '恢复本组原字幕', adopt: '采用本组匹配结果', apply: '应用', cancel: '取消',
    scriptMode: '按文稿换行', textMode: '只更正文本', zoomIn: '放大时间线', zoomOut: '缩小时间线',
    saveError: '导出失败', saveLoading: '正在另存 MOSP…', saved: path => `已另存：${path}`,
    cards: n => `${n} 条字幕`, groups: (count, page, total) => `${count} 组 · 第 ${page} / ${total} 页`,
    state: (changed, edited) => `${changed} 组差异 · ${edited} 组手动调整。调整只在当前窗口保留，导出才写入文件。`,
    loadingError: '无法载入对照数据。请返回 Launcher 重试。', notFound: '该时间没有可定位的字幕。',
    coverage: (script, source) => `字符覆盖率：文稿 ${script} · 原字幕 ${source}`,
  };
  const en = {
    discard: "Discard manual text edits in this group?",
    title: 'MAW Script Match Review', reset: 'Reset filters', export: 'Export adjusted MOSP', warnings: 'Match notes',
    exportHint: 'Prefer using Script Correction in Launcher.',
    range: 'Time / differences', before: 'Original subtitles', script: 'Manuscript candidates', after: 'Adjusted subtitles',
    noResults: 'No differences match the filters.', prev: 'Previous', next: 'Next', timeline: 'Timeline',
    timelineHint: 'Scroll to pan · Ctrl+scroll to zoom · click a cue to locate', fit: 'Reset zoom', seek: 'Go to time (seconds)', locate: 'Go',
    span10: '10s window', span30: '30s window', span60: '1min window', presets: 'Timeline window presets',
    jump: 'Show on timeline', notesCount: n => `${n} ${n === 1 ? 'note' : 'notes'}`,
    search: 'Search subtitles or manuscript', filter: 'Filter differences', different: 'Differences only', all: 'All groups',
    fragment: 'Candidate length mismatch · original kept', unmatched: 'No manuscript match · original kept', estimated: 'Estimated word timing',
    clipped: 'Overlap · shortened', dropped: 'Overlap · omitted', overlay: 'Disabled cue moved to overlay', timing: 'Timing or segmentation changed',
    attributes: 'Word timing or cue attributes changed',
    manual: 'Manually adjusted', changed: 'Subtitle changed', disabled: 'Disabled', none: '—', edit: 'Edit text',
    added: n => `Added ${n} ${n === 1 ? 'character' : 'characters'}`, removed: n => `Removed ${n} ${n === 1 ? 'character' : 'characters'}`, punctuation: 'Punctuation changed',
    breaksOnly: 'Cue breaks only', manuscriptDiff: 'Result differs from manuscript', diffLimited: 'Diff too large to highlight',
    filters: {
      different: ['Changes and issues only', 'Show changes to text, timing or segmentation, plus match issues and manual edits.'],
      all: ['Show all', 'Show every subtitle group, including unchanged groups.'],
      fragment: ['Original kept: length mismatch', 'The manuscript candidate was too short or too long compared with the original, so it was not used.'],
      unmatched: ['Original kept: no reliable match', 'No reliable manuscript passage was found, so the original subtitle was not replaced.'],
      estimated: ['Estimated word timing', 'Word timing was missing and was estimated from the original cue bounds, not realigned to the audio.'],
      overlay: ['Disabled cue moved to overlay', 'The cue keeps its original time, word timings and disabled state. Restore this group to return it to the main track.'],
      attributes: ['Changed cue attributes', 'The text and cue bounds match, but word timings or other saved fields differ. Restore this group to keep the original fields.'],
      clipped: ['Shortened due to overlap', 'The original cue partially overlapped a new cue, so it was kept only in the remaining gap.'],
      dropped: ['Omitted due to overlap', 'New cues fully covered the original cue, leaving no gap to keep it in the result.'],
      timing: ['Timing or cue splits changed', 'Show groups with changed boundaries, split cues or merged cues.'],
      manual: ['Manual adjustments only', 'Show groups with current text edits or restored original subtitles.'],
    },
    restore: 'Restore this group', adopt: 'Use matched group', apply: 'Apply', cancel: 'Cancel',
    scriptMode: 'Use manuscript breaks', textMode: 'Correct text only', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
    saveError: 'Export failed', saveLoading: 'Saving MOSP…', saved: path => `Saved as: ${path}`,
    cards: n => `${n} cues`, groups: (count, page, total) => `${count} groups · page ${page} / ${total}`,
    state: (changed, edited) => `${changed} changed groups · ${edited} manually adjusted. Edits stay in this window until exported.`,
    loadingError: 'Could not load review data. Reopen it from Launcher.', notFound: 'There is no subtitle to locate at this time.',
    coverage: (script, source) => `Character coverage: manuscript ${script} · source ${source}`,
  };
  const zhTW = {
    discard: "要清除此組的手動修改嗎？",
    title: 'MAW 文稿匹配對照', reset: '重置篩選', export: '匯出調整後的 MOSP', warnings: '匹配說明',
    exportHint: '建議優先使用啟動臺的「文稿修正」操作',
    range: '時間 / 差異', before: '原始字幕', script: '文稿候選', after: '調整後的字幕',
    noResults: '沒有符合條件的差異。', prev: '上一頁', next: '下一頁', timeline: '時間分佈',
    timelineHint: '滾輪平移 · Ctrl+滾輪橫向縮放 · 點選字幕塊定位', fit: '重置縮放', seek: '定位時間（秒）', locate: '定位',
    span10: '10 秒視窗', span30: '30 秒視窗', span60: '1 分鐘視窗', presets: '常用時間視窗',
    jump: '跳轉到時間線位置', notesCount: n => `${n} 條說明`,
    search: '搜尋字幕或文稿', filter: '篩選差異', different: '只看差異', all: '全部對照組',
    fragment: '候選長度異常 · 保留原文', unmatched: '無對應文稿 · 保留原文', estimated: '字詞時間碼估算',
    clipped: '重疊 · 已裁短', dropped: '重疊 · 未納入結果', overlay: '禁用字幕已移至疊加軌', timing: '時間或分段變化',
    attributes: '詞項或字幕屬性變化',
    manual: '已調整', changed: '字幕有變化', disabled: '禁用', none: '—', edit: '修改字幕',
    added: n => `新增 ${n} 字`, removed: n => `刪除 ${n} 字`, punctuation: '標點變化',
    breaksOnly: '僅斷句變化', manuscriptDiff: '結果與文稿不同', diffLimited: '文字變化過多，未逐字標註',
    filters: {
      different: ['只看變化和異常', '顯示文字、時間或分段有變化的組，也包括匹配異常和手動調整。'],
      all: ['顯示全部', '顯示所有字幕組，包括完全沒變的組。'],
      fragment: ['保留原字幕：候選長短差太多', '對應文稿片段比原字幕過短或過長，系統沒有采用它，保留了原字幕。'],
      unmatched: ['保留原字幕：沒找到對應文稿', '沒有找到可靠的文稿片段，系統沒有替換原字幕。'],
      estimated: ['估算了字詞時間', '原字幕沒有字詞級時間碼，系統按整段的起止時間估算；不等於音訊重新對齊。'],
      overlay: ['禁用字幕移至疊加軌', '原時間、詞碼和禁用狀態均保留。恢復本組時會將這條字幕放回主軌。'],
      attributes: ['詞項或字幕屬性變化', '正文與段起止相同，但詞項、身份或其他儲存欄位有變化。恢復本組可取回原欄位。'],
      clipped: ['因時間重疊而縮短', '原字幕與新字幕部分重疊，只在剩餘的空檔保留原字幕。'],
      dropped: ['因時間重疊而未保留', '原字幕的時間被新字幕完全覆蓋，沒有空檔可保留，因此未出現在匹配結果中。'],
      timing: ['起止時間或分段已變', '顯示起止時間發生變化，或原字幕被拆分、合併的組。'],
      manual: ['手動調整過', '只顯示當前已改字或已恢復原字幕的組。'],
    },
    restore: '恢復本組原字幕', adopt: '採用本組匹配結果', apply: '應用', cancel: '取消',
    scriptMode: '按文稿換行', textMode: '只更正文字', zoomIn: '放大時間線', zoomOut: '縮小時間線',
    saveError: '匯出失敗', saveLoading: '正在另存 MOSP…', saved: path => `已另存：${path}`,
    cards: n => `${n} 條字幕`, groups: (count, page, total) => `${count} 組 · 第 ${page} / ${total} 頁`,
    state: (changed, edited) => `${changed} 組差異 · ${edited} 組手動調整。調整隻在當前視窗保留，匯出才寫入檔案。`,
    loadingError: '無法載入對照資料。請返回 Launcher 重試。', notFound: '該時間沒有可定位的字幕。',
    coverage: (script, source) => `字元覆蓋率：文稿 ${script} · 原字幕 ${source}`,
  };
  const ja = {
    discard: "このグループの手動編集を破棄しますか？",
    title: "MAW 原稿照合の比較", reset: "フィルターをリセット", export: "調整したMOSPを書き出す", warnings: "照合メモ",
    exportHint: "通常はLauncherの「原稿で字幕を修正」を利用してください。",
    range: "時刻 / 差異", before: "元の字幕", script: "原稿の候補", after: "調整後の字幕",
    noResults: "条件に一致する差異はありません。", prev: "前へ", next: "次へ", timeline: "タイムライン",
    timelineHint: "スクロールで移動 · Ctrl＋スクロールで横方向に拡縮 · 字幕をクリックして移動", fit: "表示範囲をリセット", seek: "指定した時刻へ（秒）", locate: "移動",
    span10: "10秒表示", span30: "30秒表示", span60: "1分表示", presets: "表示範囲のプリセット",
    jump: "タイムライン上に表示", notesCount: n => `${n} 件のメモ`,
    search: "字幕または原稿を検索", filter: "差異で絞り込み", different: "差異のみ", all: "すべてのグループ",
    fragment: "長さが不一致 · 原文を保持", unmatched: "対応する原稿なし · 原文を保持", estimated: "単語の時刻を推定",
    clipped: "重複 · 短縮", dropped: "重複 · 除外", overlay: "無効な字幕をオーバーレイトラックへ移動", timing: "時刻または区切りの変更",
    attributes: "字幕属性に変更あり",
    manual: "手動調整済み", changed: "字幕に変更あり", disabled: "無効", none: "—", edit: "字幕を編集",
    added: n => `${n} 文字追加`, removed: n => `${n} 文字削除`, punctuation: "句読点の変更",
    breaksOnly: "文の区切りのみ変更", manuscriptDiff: "結果と原稿が不一致", diffLimited: "差異が多いため文字単位の強調表示を省略しました",
    filters: {
      different: ["変更・問題のみ", "文字、時刻、区切りの変更に加え、照合の問題と手動修正を表示します。"],
      all: ["すべて表示", "変更のないグループも含めて表示します。"],
      fragment: ["原文保持：長さが不一致", "原稿の候補が元の字幕と比べて短すぎるか長すぎるため、元の字幕を保持しました。"],
      unmatched: ["原文保持：対応する原稿なし", "信頼できる候補がなく、元の字幕を保持しました。"],
      estimated: ["単語の時刻を推定", "元の字幕に単語の時刻がなく、字幕区間から推定しました。音声を再照合した結果ではありません。"],
      overlay: ["無効な字幕をオーバーレイへ移動", "時刻、単語の時刻、無効状態を保持します。このグループを復元すると主トラックに戻ります。"],
      attributes: ["字幕属性に変更あり", "本文と区間は同じですが、単語の時刻や他の保存項目が異なります。復元すると元の属性に戻ります。"],
      clipped: ["重なりにより短縮", "元の字幕が新しい字幕と一部重なったため、空いている区間だけを保持しました。"],
      dropped: ["重なりにより除外", "元の字幕が新しい字幕で完全に覆われたため、結果から除外しました。"],
      timing: ["時刻または区切りが変更", "開始・終了時刻、分割、結合に変更があるグループを表示します。"],
      manual: ["手動調整のみ", "文字の編集または元の字幕への復元を行ったグループのみ表示します。"],
    },
    restore: "元の字幕を復元", adopt: "照合結果を採用", apply: "適用", cancel: "キャンセル",
    scriptMode: "原稿の改行を使う", textMode: "文字のみ修正", zoomIn: "タイムラインを拡大", zoomOut: "タイムラインを縮小",
    saveError: "書き出しに失敗", saveLoading: "MOSPを別名で保存中…", saved: path => `保存先：${path}`,
    cards: n => `字幕 ${n} 件`, groups: (count, page, total) => `${count} グループ · ${page} / ${total} ページ`,
    state: (changed, edited) => `差異：${changed} グループ、手動調整：${edited} グループ。編集は書き出すまでファイルに保存されません。`,
    loadingError: "比較データを読み込めません。Launcherに戻り再試行してください。", notFound: "この時刻には字幕がありません。",
    coverage: (script, source) => `文字の一致率：原稿 ${script} · 元の字幕 ${source}`,
  };
  const FILTERS = ['different', 'all', 'fragment', 'unmatched', 'estimated', 'clipped', 'dropped', 'overlay', 'attributes', 'timing', 'manual'];
  let text = zh;
  let api, data, changedCount, duration;
  let visible = [], page = 0, selected = null, selectedTime = null, searchTimer, timelineFrame, saving = false;
  let windowStart = 0, windowSpan, syncedScroll = 0;
  let tracks = [[], []], tracksDirty = true, hover = null;
  let trackEnds = [[], []];
  const review = new Map();
  const rendered = new Map();

  const create = (name, content, className) => {
    const node = document.createElement(name);
    if (content != null) node.textContent = content;
    if (className) node.className = className;
    return node;
  };
  function button(label, callback, className = 'btn') {
    const node = create('button', label, className);
    node.type = 'button';
    node.addEventListener('click', callback);
    return node;
  }
  const time = value => `${String(Math.floor(value / 3600000)).padStart(2, '0')}:${String(Math.floor(value / 60000) % 60).padStart(2, '0')}:${String(Math.floor(value / 1000) % 60).padStart(2, '0')}.${String(value % 1000).padStart(3, '0')}`;
  function tickTime(ms, step) {
    const [hours, minutes, seconds] = time(ms).split('.')[0].split(':');
    const whole = Number(hours) ? `${Number(hours)}:${minutes}:${seconds}` : `${Number(minutes)}:${seconds}`;
    if (step >= 1000 && step % 1000 === 0) return whole;
    const fraction = String(ms % 1000).padStart(3, '0');
    return `${whole}.${fraction.slice(0, step % 100 === 0 ? 1 : step % 10 === 0 ? 2 : 3)}`;
  }
  const cueTime = cue => `${time(cue.start)} – ${time(cue.end)}`;
  const output = group => review.get(group.id)?.restore ? group.before : group.after;
  const isAdjusted = group => Boolean(review.get(group.id)?.restore || review.get(group.id)?.edits.size);
  const isDifferent = group => group.changed || group.issues.length || isAdjusted(group);
  const outputText = (group, cue) => review.get(group.id)?.edits.get(cue.index) ?? cue.text;

  function updateLabels() {
    document.querySelectorAll('[data-copy]').forEach(node => { node.textContent = text[node.dataset.copy]; });
    document.title = text.title;
    $('search').placeholder = `${text.search}…`;
    $('search').setAttribute('aria-label', text.search);
    $('filter').setAttribute('aria-label', text.filter);
    $('zoom-in').setAttribute('aria-label', text.zoomIn);
    $('zoom-out').setAttribute('aria-label', text.zoomOut);
    $('zoom-presets').setAttribute('aria-label', text.presets);
    updateThemeLabel();
  }
  function updateThemeLabel() {
    if (text !== en) return;
    const toggle = document.querySelector('[data-tool-theme]');
    const label = document.documentElement.dataset.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
  }
  function feedback(value = '', kind = '') {
    $('feedback').textContent = value;
    $('feedback').dataset.kind = kind;
    $('feedback').hidden = !value;
  }
  function status() {
    const edited = [...review.values()].filter(state => state.restore || state.edits.size).length;
    $('state').textContent = text.state(changedCount, edited);
    let resultCount = data.afterCount;
    for (const [id, state] of review) {
      if (state.restore) resultCount += data.groups[id].before.length - data.groups[id].after.length;
    }
    $('cards').lastElementChild.lastElementChild.textContent = text.cards(resultCount);
  }
  function card(label, detail) {
    const node = create('div', null, 'card');
    const caption = create('strong', label);
    caption.title = label;
    node.append(caption, create('small', detail));
    return node;
  }

  function initMatchNotes() {
    if (!data.warnings.length) return;
    const trigger = $('warnings'), panel = $('match-notes');
    $('notes-count').textContent = text.notesCount(data.warnings.length);
    $('warning-list').append(...data.warnings.map(warning => create('li', warning)));
    trigger.hidden = false;

    let pinned = false, hideTimer;
    const contains = node => trigger.contains(node) || panel.contains(node);
    function position() {
      if (panel.hidden) return;
      const rect = trigger.getBoundingClientRect();
      const width = document.documentElement.clientWidth, height = document.documentElement.clientHeight;
      const above = rect.top - NOTES_GAP * 2;
      const below = height - rect.bottom - NOTES_GAP * 2;
      const placeBelow = below >= Math.min(300, panel.scrollHeight + 2) || below >= above;
      panel.style.maxHeight = `${Math.max(0, Math.min(320, placeBelow ? below : above))}px`;
      panel.style.left = `${Math.max(NOTES_GAP, Math.min(rect.right - panel.offsetWidth, width - panel.offsetWidth - NOTES_GAP))}px`;
      panel.style.top = `${placeBelow ? rect.bottom + NOTES_GAP : rect.top - panel.offsetHeight - NOTES_GAP}px`;
    }
    function show() {
      clearTimeout(hideTimer);
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      position();
    }
    function hide() {
      clearTimeout(hideTimer);
      pinned = false;
      panel.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
    }
    function scheduleHide() {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (!pinned && !trigger.matches(':hover, :focus-visible') && !panel.matches(':hover, :focus-within')) hide();
      }, 200);
    }
    for (const target of [trigger, panel]) {
      target.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse' || event.pointerType === 'pen') show(); });
      target.addEventListener('pointerleave', scheduleHide);
      target.addEventListener('focusout', scheduleHide);
    }
    trigger.addEventListener('focus', () => { if (trigger.matches(':focus-visible')) show(); });
    trigger.addEventListener('click', () => {
      if (pinned) hide();
      else { pinned = true; show(); }
    });
    trigger.addEventListener('keydown', event => {
      if (event.key === 'Tab' && !event.shiftKey && !panel.hidden) {
        event.preventDefault();
        panel.focus({ preventScroll: true });
      }
    });
    panel.addEventListener('keydown', event => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      if (event.shiftKey) trigger.focus({ preventScroll: true });
      else document.querySelector('.table-scroll').focus({ preventScroll: true });
      if (!event.shiftKey) hide();
    });
    document.addEventListener('pointerdown', event => { if (!panel.hidden && !contains(event.target)) hide(); });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || panel.hidden) return;
      if (panel.contains(document.activeElement)) trigger.focus({ preventScroll: true });
      hide();
      event.preventDefault();
    });
    window.addEventListener('resize', position);
    trigger.closest('.review-summary').addEventListener('scroll', () => {
      const owner = trigger.closest('.review-summary').getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      if (rect.top < owner.top || rect.bottom > owner.bottom) hide();
      else position();
    });
  }
  function tokenize(values) {
    const tokens = [];
    const ends = [];
    for (const value of values) {
      let offset = 0;
      for (const item of graphemes ? graphemes.segment(value) : value) {
        const char = item.segment ?? item;
        // Whitespace may be introduced by reflow; punctuation and case still count.
        if (!/^\s+$/u.test(char)) tokens.push({ char, offset });
        offset += char.length;
      }
      ends.push(tokens.length);
    }
    return { tokens, ends };
  }

  function equalTokens(a, b) {
    return a.length === b.length && a.every((token, i) => token.char === b[i].char);
  }

  function characterDiff(a, b, budget) {
    // Like Transcript Compare, use exact LCS masks, with a cap on quadratic work.
    let start = 0, endA = a.length, endB = b.length;
    while (start < endA && start < endB && a[start].char === b[start].char) start++;
    while (endA > start && endB > start && a[endA - 1].char === b[endB - 1].char) { endA--; endB--; }
    const n = endA - start, m = endB - start;
    const cells = n * m;
    if (cells > MAX_DIFF_CELLS || (budget && cells > budget.remaining)) return null;
    if (budget) budget.remaining -= cells;
    const removed = new Uint8Array(a.length), added = new Uint8Array(b.length);
    removed.fill(1, start, endA);
    added.fill(1, start, endB);
    if (!n || !m) return { removed, added };
    const width = m + 1;
    const dp = new Uint16Array((n + 1) * width);
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        const at = i * width + j;
        dp[at] = a[start + i - 1].char === b[start + j - 1].char
          ? dp[at - width - 1] + 1 : Math.max(dp[at - width], dp[at - 1]);
      }
    }
    let i = n, j = m;
    while (i && j) {
      if (a[start + i - 1].char === b[start + j - 1].char) {
        removed[start + --i] = 0;
        added[start + --j] = 0;
      } else if (dp[(i - 1) * width + j] >= dp[i * width + j - 1]) i--;
      else j--;
    }
    return { removed, added };
  }

  function paintDifferences(nodes, values, { tokens, ends }, mask, tag) {
    let from = 0;
    nodes.forEach((node, index) => {
      const value = values[index];
      const end = ends[index];
      const parts = [];
      let offset = 0, i = from;
      while (mask && i < end) {
        if (!mask[i]) { i++; continue; }
        const start = tokens[i].offset;
        while (i + 1 < end && mask[i + 1]) i++;
        const stop = tokens[i].offset + tokens[i].char.length;
        if (start > offset) parts.push(value.slice(offset, start));
        parts.push(create(tag, value.slice(start, stop), 'diff-char'));
        offset = stop;
        i++;
      }
      parts.push(value.slice(offset));
      node.replaceChildren(...parts);
      from = end;
    });
  }

  const lineParts = values => values.flatMap(value => value.split(/\r\n?|\n/u).map(line => line.replace(/\s/gu, '')));
  function isBreaksOnly(before, after, beforeText, afterText) {
    if (!before.length || !after.length) return false;
    const leftLines = lineParts(beforeText), rightLines = lineParts(afterText);
    if (leftLines.length === rightLines.length && leftLines.every((line, i) => line === rightLines[i])) return false;
    const sameRange = before[0].start === after[0].start
      && before.reduce((end, cue) => Math.max(end, cue.end), 0) === after.reduce((end, cue) => Math.max(end, cue.end), 0);
    if (!sameRange) return false;
    if (before.length === after.length) {
      return before.every((cue, i) => cue.start === after[i].start && cue.end === after[i].end && cue.disabled === after[i].disabled);
    }
    return [...before, ...after].every(cue => cue.disabled === before[0].disabled);
  }

  function showCues(parent, cues, group, refreshDifferences) {
    if (!cues.length) parent.append(create('p', text.none, 'muted'));
    return cues.map(cue => {
      const node = create('div', null, 'cue');
      node.append(create('span', `${cueTime(cue)}${cue.disabled ? ` · ${text.disabled}` : ''}`, 'time'));
      const value = create('p');
      node.append(value);
      if (group) {
        const actions = create('div', null, 'actions');
        const editButton = button('', () => {
          const input = create('textarea');
          input.setAttribute('aria-label', `${text.edit}: ${cueTime(cue)}`);
          const initial = outputText(group, cue);
          input.value = initial;
          const updateEdit = nextValue => {
            const state = review.get(group.id) || { restore: false, edits: new Map() };
            if (nextValue === cue.text) state.edits.delete(cue.index);
            else state.edits.set(cue.index, nextValue);
            review.set(group.id, state);
            refreshDifferences();
            status();
          };
          input.addEventListener('input', () => updateEdit(input.value));
          const finish = apply => {
            if (!apply) updateEdit(initial);
            value.hidden = false;
            input.remove();
            actions.replaceChildren(editButton);
            editButton.focus();
          };
          value.hidden = true;
          actions.before(input);
          actions.replaceChildren(button(text.apply, () => finish(true)), button(text.cancel, () => finish(false)));
          input.addEventListener('keydown', event => { if (event.key === 'Escape') finish(false); });
          input.focus();
        });
        setActionIcon(editButton, 'edit', text.edit);
        actions.append(editButton);
        node.append(actions);
      }
      parent.append(node);
      return value;
    });
  }
  const svgNS = 'http://www.w3.org/2000/svg';
  const actionPaths = {
    locate: 'M12 2v4m0 12v4M2 12h4m12 0h4 M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M12 11v2',
    restore: 'M4 11V5m0 6h6M4 11l4-4a7 7 0 1 1 0 10',
    adopt: 'M20 11V5m0 6h-6m6 0-4-4a7 7 0 1 0 0 10',
    edit: 'M15 5l4 4M4 20l1-5L16.5 3.5a2.8 2.8 0 0 1 4 4L9 19z',
  };
  function setActionIcon(button, icon, label) {
    const svg = document.createElementNS(svgNS, 'svg');
    const path = document.createElementNS(svgNS, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', actionPaths[icon]);
    svg.append(path);
    button.classList.add('tool-icon-action');
    button.setAttribute('aria-label', label);
    button.dataset.toolTip = label;
    button.replaceChildren(svg);
  }
  function makeRow(group, budget) {
    const row = create('tr');
    row.tabIndex = -1;
    row.toggleAttribute('data-active', selected === group.id);
    const wrap = () => {
      const cell = row.insertCell();
      const stack = create('div', null, 'cell-stack');
      cell.append(stack);
      return stack;
    };
    const range = wrap();
    const badges = create('div', null, 'badges');
    range.append(create('span', `${time(group.start)}\n${time(group.end)}`, 'time range-text'), badges);
    const actions = create('div', null, 'actions');
    const jump = button('', () => selectTimeline(group, group.start, { center: true, maxSpan: SEEK_MAX_TIMELINE_SPAN }), 'btn jump-timeline');
    setActionIcon(jump, 'locate', text.jump);
    actions.append(jump);
    range.append(actions);
    let action;
    if (group.changed || group.issues.length) {
      action = button('', () => {
        const current = review.get(group.id);
        if (current?.edits.size && !window.confirm(text.discard)) return;
        review.set(group.id, { restore: !current?.restore, edits: new Map() });
        tracksDirty = true;
        drawOutput();
        drawTimeline();
        status();
      });
      actions.append(action);
    }
    const beforeText = group.before.map(cue => cue.text);
    const before = tokenize(beforeText);
    const beforeNodes = showCues(wrap(), group.before);
    const candidates = wrap();
    for (const candidate of group.candidates) candidates.append(create('p', candidate, 'candidate'));
    if (!group.candidates.length) candidates.append(create('p', text.none, 'muted'));
    const manuscript = tokenize(group.candidates).tokens;
    const result = wrap();
    let resultNodes;
    function refreshDifferences(initialBudget) {
      const cues = output(group);
      const afterText = cues.map(cue => outputText(group, cue));
      const after = tokenize(afterText);
      const sameText = equalTokens(before.tokens, after.tokens);
      const diff = sameText ? null : characterDiff(before.tokens, after.tokens, initialBudget);
      paintDifferences(beforeNodes, beforeText, before, diff?.removed, 'del');
      paintDifferences(resultNodes, afterText, after, diff?.added, 'ins');

      const breaksOnly = sameText && isBreaksOnly(group.before, cues, beforeText, afterText);
      const restored = review.get(group.id)?.restore;
      const tags = group.issues.filter(key => key !== 'timing' || (!breaksOnly && !restored))
        .map(key => create('span', text[key], 'badge'));
      const badge = (label, kind = 'changed') => tags.push(create('span', label, `badge ${kind}`));
      if (breaksOnly) badge(text.breaksOnly);
      else if (!sameText && !diff) badge(text.diffLimited);
      else if (diff) {
        const removed = before.tokens.filter((_, i) => diff.removed[i]);
        const added = after.tokens.filter((_, i) => diff.added[i]);
        if ([...removed, ...added].every(token => /^\p{P}\p{M}*$/u.test(token.char))) badge(text.punctuation);
        else {
          if (removed.length) badge(text.removed(removed.length));
          if (added.length) badge(text.added(added.length));
        }
      } else if (!restored && group.changed && !group.issues.includes('timing')) badge(text.changed);
      if (manuscript.length && !equalTokens(manuscript, after.tokens)) badge(text.manuscriptDiff, 'manuscript');
      if (isAdjusted(group)) badge(text.manual, 'manual');
      badges.replaceChildren(...tags);
    }
    function drawOutput(initialBudget) {
      if (action) {
        const restored = review.get(group.id)?.restore;
        setActionIcon(action, restored ? 'adopt' : 'restore', restored ? text.adopt : text.restore);
      }
      result.replaceChildren();
      resultNodes = showCues(result, output(group), group, refreshDifferences);
      refreshDifferences(initialBudget);
    }
    drawOutput(budget);
    return row;
  }
  function renderRows(scrollToTop = true) {
    rendered.clear();
    const budget = { remaining: MAX_PAGE_DIFF_CELLS };
    const nodes = visible.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(group => {
      const row = makeRow(group, budget);
      rendered.set(group.id, row);
      return row;
    });
    $('rows').replaceChildren(...nodes);
    $('no-results').hidden = visible.length !== 0;
    $('prev').disabled = page <= 0;
    $('next').disabled = (page + 1) * PAGE_SIZE >= visible.length;
    $('page-count').textContent = text.groups(visible.length, page + 1, Math.max(1, Math.ceil(visible.length / PAGE_SIZE)));
    if (scrollToTop) $('rows').closest('.table-scroll').scrollTop = 0;
  }
  function applyFilters() {
    const filter = $('filter').value;
    const hint = $('filter-hint');
    const description = text.filters[filter][1];
    if (hint.textContent !== description) hint.textContent = description;
    const query = $('search').value.trim().toLocaleLowerCase();
    visible = data.groups.filter(group => {
      if (!(filter === 'all' || (filter === 'different' && isDifferent(group)) || (filter === 'manual' && isAdjusted(group)) || group.issues.includes(filter))) return false;
      return !query || [...group.before.map(c => c.text), ...group.candidates, ...output(group).map(c => outputText(group, c))].some(value => value.toLocaleLowerCase().includes(query));
    });
    page = 0;
    renderRows();
  }
  function resetFilters(filter = 'different') {
    clearTimeout(searchTimer);
    $('search').value = '';
    $('filter').value = filter;
    applyFilters();
  }

  const maxWindowStart = () => Math.max(0, duration - windowSpan);
  const viewportWidth = () => Math.max(1, $('wave-scroll').clientWidth);

  // The wide element only supplies a scrollbar. A viewport-sized canvas follows
  // it, so fine zoom on long recordings does not allocate a giant bitmap.
  function syncTimelineScroll() {
    const scroller = $('wave-scroll');
    const width = viewportWidth();
    $('timeline').style.width = `${width}px`;
    $('wave-track').style.width = `${Math.min(MAX_SCROLL_WIDTH, Math.max(width, Math.ceil(width * duration / windowSpan)))}px`;
    const limit = maxWindowStart();
    windowStart = Math.max(0, Math.min(windowStart, limit));
    scroller.scrollLeft = limit ? windowStart / limit * (scroller.scrollWidth - scroller.clientWidth) : 0;
    syncedScroll = scroller.scrollLeft;
  }
  function readTimelineScroll() {
    const scroller = $('wave-scroll');
    if (scroller.scrollLeft === syncedScroll) return;
    const scrollRange = scroller.scrollWidth - scroller.clientWidth;
    syncedScroll = scroller.scrollLeft;
    windowStart = scrollRange ? syncedScroll / scrollRange * maxWindowStart() : 0;
  }
  function firstGroupEndingAfter(ms) {
    let low = 0, high = data.groups.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (data.groups[middle].end <= ms) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  function scheduleTimelineDraw() {
    if (timelineFrame !== undefined) return;
    timelineFrame = requestAnimationFrame(() => {
      timelineFrame = undefined;
      drawTimeline();
    });
  }
  // 时间轴两条轨道的扁平字幕序列。奇偶交替的明暗锚定在整条序列的序号上，
  // 滚动或缩放时单个字幕块的明暗不会翻转。
  function rebuildTracks() {
    tracks = [[], []];
    for (const group of data.groups) {
      for (const cue of group.before) tracks[0].push(cue);
      for (const cue of output(group)) tracks[1].push(cue);
    }
    trackEnds = tracks.map(track => {
      let maximum = 0;
      return track.map(cue => (maximum = Math.max(maximum, cue.end)));
    });
    tracksDirty = false;
  }
  function firstCueEndingAfter(side, ms) {
    const ends = trackEnds[side];
    let low = 0, high = ends.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (ends[middle] <= ms) low = middle + 1;
      else high = middle;
    }
    return low;
  }
  function cueAt(ms, side) {
    if (tracksDirty) rebuildTracks();
    const track = tracks[side];
    let hit = null;
    for (let i = firstCueEndingAfter(side, ms); i < track.length && track[i].start <= ms; i++) {
      if (ms < track[i].end) hit = track[i];
    }
    return hit;
  }
  function drawTimeline() {
    if (tracksDirty) rebuildTracks();
    const canvas = $('timeline');
    const width = viewportWidth();
    const scale = Math.min(devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * scale), pixelHeight = Math.round(76 * scale);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / 76, 0, 0);
    ctx.clearRect(0, 0, width, 76);
    ctx.globalAlpha = 1;
    const palette = getComputedStyle(document.documentElement);
    const color = name => palette.getPropertyValue(name).trim();
    const windowEnd = windowStart + windowSpan;
    const x = ms => (ms - windowStart) * width / windowSpan;
    const paintRange = (start, end, y, height) => {
      if (end <= windowStart || start >= windowEnd) return;
      const left = x(Math.max(start, windowStart)), right = x(Math.min(end, windowEnd));
      ctx.fillRect(left, y, Math.max(1, right - left), height);
    };
    const active = selected !== null ? data.groups[selected] : null;
    if (active) {
      ctx.fillStyle = color('--accent-soft');
      paintRange(active.start, active.end, 23, 48);
    }
    ctx.font = `11px ${color('--font-mono')}`;
    const rawStep = windowSpan / Math.max(2, width / 104);
    const magnitude = 10 ** Math.floor(Math.log10(Math.max(1, rawStep)));
    const step = Math.ceil(rawStep / magnitude) * magnitude;
    const gridColor = color('--border'), tickColor = color('--text-muted');
    for (let ms = Math.ceil(windowStart / step) * step; ms < windowEnd; ms += step) {
      const left = x(ms);
      ctx.fillStyle = gridColor;
      ctx.fillRect(left, 21, 1, 51);
      ctx.fillStyle = tickColor;
      const label = tickTime(ms, step);
      if (left + 4 + ctx.measureText(label).width <= width) ctx.fillText(label, left + 4, 15);
    }
    const colors = [color('--series-1'), color('--series-2')];
    // 相邻字幕块之间留出发丝缝，块本身按序号明暗交替：时间上无缝相接的
    // 字幕也能数清块数；真实停顿仍然直接露出背景。
    for (let side = 0; side < 2; side++) {
      const track = tracks[side];
      ctx.fillStyle = colors[side];
      for (let i = firstCueEndingAfter(side, windowStart); i < track.length; i++) {
        const cue = track[i];
        if (cue.start >= windowEnd) break;
        if (cue.end <= windowStart) continue;
        ctx.globalAlpha = cue.disabled ? .4 : (i % 2 ? .68 : .9);
        const clippedStart = cue.start < windowStart, clippedEnd = cue.end > windowEnd;
        const left = x(Math.max(cue.start, windowStart)) + (clippedStart ? 0 : .75);
        const right = x(Math.min(cue.end, windowEnd)) - (clippedEnd ? 0 : .75);
        ctx.fillRect(left, 28 + side * 24, Math.max(1, right - left), 16);
      }
    }
    if (hover && hover.end > windowStart && hover.start < windowEnd) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color('--accent');
      ctx.lineWidth = 1.5;
      const left = x(Math.max(hover.start, windowStart)), right = x(Math.min(hover.end, windowEnd));
      ctx.strokeRect(left + .75, 28 + hover.side * 24 + .75, Math.max(1.5, right - left - 1.5), 13.5);
    }
    if (selectedTime !== null && windowStart <= selectedTime && selectedTime < windowEnd) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = color('--accent');
      ctx.fillRect(x(selectedTime), 21, 2, 51);
    }
  }
  function selectTimeline(group, ms, { center = false, maxSpan = Infinity } = {}) {
    if (selected !== null) rendered.get(selected)?.removeAttribute('data-active');
    selected = group.id;
    selectedTime = ms;
    rendered.get(selected)?.setAttribute('data-active', '');
    $('seek-feedback').textContent = '';
    $('seek').value = `${ms / 1000}`;
    const narrowed = windowSpan > maxSpan;
    if (narrowed) setWindowSpan(maxSpan);
    if (center || narrowed || ms < windowStart || ms >= windowStart + windowSpan) {
      windowStart = ms - windowSpan / 2;
      syncTimelineScroll();
    }
    drawTimeline();
  }
  function locate(ms, side, maxSpan = Infinity) {
    readTimelineScroll();
    const narrowed = Number.isFinite(ms) && windowSpan > maxSpan;
    if (narrowed) {
      setWindowSpan(maxSpan);
      windowStart = ms - windowSpan / 2;
      syncTimelineScroll();
    }
    const group = data.groups[firstGroupEndingAfter(ms)];
    const contains = cue => cue.start <= ms && cue.end > ms;
    if (!Number.isFinite(ms) || !group || group.start > ms ||
        !((side !== 1 && group.before.some(contains)) || (side !== 0 && output(group).some(contains)))) {
      $('seek-feedback').textContent = text.notFound;
      if (narrowed) drawTimeline();
      return;
    }
    if (!visible.includes(group)) resetFilters('all');
    page = Math.floor(visible.indexOf(group) / PAGE_SIZE);
    renderRows(false);
    rendered.get(group.id)?.focus({ preventScroll: true });
    rendered.get(group.id)?.scrollIntoView({ block: 'center', inline: 'nearest' });
    selectTimeline(group, ms);
  }
  function setWindowSpan(span) {
    windowSpan = span;
    $('zoom-in').disabled = windowSpan <= Math.min(MIN_TIMELINE_SPAN, duration);
    $('zoom-out').disabled = windowSpan >= duration;
    $('zoom-presets').querySelectorAll('button').forEach(item => {
      item.setAttribute('aria-pressed', `${Number(item.dataset.span) === windowSpan}`);
    });
  }
  function changeZoom(span, fit = false, pointerFraction = null) {
    readTimelineScroll();
    const anchor = selectedTime !== null && selectedTime >= windowStart && selectedTime < windowStart + windowSpan
      ? selectedTime : windowSpan >= duration ? windowStart : windowStart + windowSpan / 2;
    const minSpan = Math.min(MIN_TIMELINE_SPAN, duration);
    const pointerTime = pointerFraction === null ? null : windowStart + windowSpan * pointerFraction;
    const nextSpan = Math.max(minSpan, span);
    if (!fit && nextSpan === windowSpan) return;
    setWindowSpan(nextSpan);
    windowStart = fit ? 0 : pointerTime === null ? anchor - windowSpan / 2 : pointerTime - windowSpan * pointerFraction;
    syncTimelineScroll();
    drawTimeline();
  }
  async function save() {
    if (saving) return;
    saving = true;
    $('export').disabled = true;
    feedback(text.saveLoading);
    const restore = [], edits = [];
    for (const [id, state] of review) {
      if (state.restore) restore.push(id);
      for (const [index, value] of state.edits) edits.push([state.restore ? 0 : 1, index, value]);
    }
    try {
      const result = await api.export_review({ restore, edits });
      if (result.cancelled) feedback();
      else if (result.ok) feedback(text.saved(result.path));
      else feedback(`${text.saveError}：${result.error || ''}`, 'error');
    } catch (error) {
      feedback(`${text.saveError}：${error.message || ''}`, 'error');
    } finally {
      saving = false;
      $('export').disabled = false;
    }
  }
  async function start() {
    api = window.pywebview?.api;
    if (!api || data) return;
    try { data = await api.review_data(); }
    catch (_) { $('empty').textContent = text.loadingError; return; }
    const locale = globalThis.MawUiLocale.resolvePreference(data.lang);
    text = ({ zh, en, "zh-TW": zhTW, ja })[locale];
    document.documentElement.lang = globalThis.MawUiLocale.htmlLocale(locale);
    updateLabels();
    changedCount = data.groups.filter(isDifferent).length;
    duration = Math.max(1, data.groups.at(-1)?.end || 0);
    windowSpan = duration;
    $('empty').hidden = true;
    $('workspace').hidden = false;
    $('toolbar').hidden = false;
    $('heading').textContent = `${text.before} → ${text.after} · ${data.mode === 'text' ? text.textMode : text.scriptMode}`;
    const formattedCoverage = data.coverage?.map(rate => new Intl.NumberFormat(document.documentElement.lang, { style: 'percent' }).format(rate));
    $('cards').append(card(data.source, text.cards(data.beforeCount)), card(data.script, formattedCoverage ? text.coverage(...formattedCoverage) : text.script), card(text.after, text.cards(data.afterCount)));
    initMatchNotes();
    $('filter').append(...FILTERS.map(key => Object.assign(create('option', text.filters[key][0]), { value: key })));
    $('filter').addEventListener('change', applyFilters);
    $('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(applyFilters, 150); });
    $('reset').addEventListener('click', () => { resetFilters(); $('filter').focus(); });
    $('clear-empty').addEventListener('click', () => { resetFilters('all'); $('filter').focus(); });
    $('prev').addEventListener('click', () => { page--; renderRows(); if ($('prev').disabled) $('next').focus(); });
    $('next').addEventListener('click', () => { page++; renderRows(); if ($('next').disabled) $('prev').focus(); });
    $('export').addEventListener('click', save);
    $('zoom-out').addEventListener('click', () => changeZoom(Math.min(duration, windowSpan * 2)));
    $('zoom-in').addEventListener('click', () => changeZoom(windowSpan / 2));
    $('fit').addEventListener('click', () => changeZoom(duration, true));
    $('zoom-presets').querySelectorAll('button').forEach(item => {
      item.addEventListener('click', () => changeZoom(Number(item.dataset.span)));
    });
    $('seek-form').addEventListener('submit', event => {
      event.preventDefault();
      locate(Math.round(Number($('seek').value) * 1000), undefined, SEEK_MAX_TIMELINE_SPAN);
    });
    $('timeline').addEventListener('click', event => {
      readTimelineScroll();
      const box = $('timeline').getBoundingClientRect();
      const y = event.clientY - box.top;
      locate(Math.floor(windowStart + (event.clientX - box.left) * windowSpan / box.width), y < 24 ? undefined : Number(y >= 48));
    });
    $('timeline').addEventListener('pointermove', event => {
      readTimelineScroll();
      const box = $('timeline').getBoundingClientRect();
      const y = event.clientY - box.top;
      const side = y < 24 ? null : Number(y >= 48);
      const ms = windowStart + (event.clientX - box.left) * windowSpan / box.width;
      const cue = side === null ? null : cueAt(ms, side);
      const next = cue ? { start: cue.start, end: cue.end, side } : null;
      if (next?.start !== hover?.start || next?.end !== hover?.end || next?.side !== hover?.side) {
        hover = next;
        scheduleTimelineDraw();
      }
    });
    $('timeline').addEventListener('pointerleave', () => {
      if (!hover) return;
      hover = null;
      scheduleTimelineDraw();
    });
    $('wave-scroll').addEventListener('scroll', () => { readTimelineScroll(); scheduleTimelineDraw(); });
    // Ctrl/Command anchors zoom under the pointer; ordinary wheel input pans.
    $('wave-scroll').addEventListener('wheel', event => {
      if (event.altKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const scroller = $('wave-scroll');
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = scroller.getBoundingClientRect();
        const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / scroller.clientWidth));
        const span = event.deltaY < 0 ? windowSpan / 1.25 : Math.min(Math.max(duration, windowSpan), windowSpan * 1.25);
        changeZoom(span, false, fraction);
        return;
      }
      if (scroller.scrollWidth <= scroller.clientWidth) return;
      event.preventDefault();
      const delta = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
      scroller.scrollLeft += delta;
    }, { passive: false });
    new ResizeObserver(() => {
      syncTimelineScroll();
      scheduleTimelineDraw();
    }).observe($('wave-scroll'));
    document.addEventListener('tool-theme-change', () => { updateThemeLabel(); drawTimeline(); });
    resetFilters();
    status();
    changeZoom(duration, true);
  }
  if (window.pywebview?.api) void start();
  else window.addEventListener('pywebviewready', () => { void start(); }, { once: true });
})();
