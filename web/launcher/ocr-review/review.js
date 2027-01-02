(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const zh = {
    title: 'MAW OCR 核对', hint: '画面文字可能与口播不同，OCR 也可能识别错。断句不一致时可参考相邻字幕手动改字。抽帧偏移只影响取景。',
    filter: '筛选', issues: '差异和异常', all: '全部字幕', diff: '疑似差异', match: '采样文字一致', no_text: '无文字',
    frame_failed: '抽帧失败', ocr_failed: '识别失败', skipped: '未扫描（禁用或空白）', source: '原字幕', ocr: 'OCR 候选',
    choose: '选择一帧的文字', frame: '查看画面', unavailable: '画面不可用', edit: '手动修改', apply: '应用修改',
    adopt: '采纳候选', ignore: '忽略', ignored: '已忽略', selected: '勾选以批量采纳', batch: '采纳勾选项',
    save: '确认并另存', changes: '已选改动', saved: '已另存', none: '没有符合筛选条件的字幕。', previous: '上一页', next: '下一页',
    close: '关闭', cancel: '返回核对', confirm: '另存新文件', proceed: '依然导出', saving: '正在另存…',
    conflict: '以下字幕改动会使已有口播整理的删减失效，原本隐藏的文字可能重新出现：',
    reviewTitle: '确认另存', conflictTitle: '确认接受删减失效', strict: '原文件保留，只会另存这批已确认的文字修改。',
    failed: '操作失败', offset: '抽帧偏移',
  };
  const en = {
    title: 'MAW OCR Review', hint: 'On-screen text can differ from speech and OCR can be wrong. If cue breaks differ, check nearby cues and edit manually. The offset only affects sampling.',
    filter: 'Filter', issues: 'Differences and issues', all: 'All cues', diff: 'Possible difference', match: 'Sampled text matches', no_text: 'No text',
    frame_failed: 'Frame extraction failed', ocr_failed: 'Recognition failed', skipped: 'Not scanned (disabled or blank)', source: 'Original subtitle', ocr: 'OCR candidate',
    choose: 'Choose text from a frame', frame: 'View frame', unavailable: 'Frame unavailable', edit: 'Edit manually', apply: 'Apply edit',
    adopt: 'Use candidate', ignore: 'Ignore', ignored: 'Ignored', selected: 'Select for batch adoption', batch: 'Adopt selected',
    save: 'Confirm and save as', changes: 'Selected edits', saved: 'Saved as', none: 'No cues match this filter.', previous: 'Previous', next: 'Next',
    close: 'Close', cancel: 'Back to review', confirm: 'Save new file', proceed: 'Export anyway', saving: 'Saving…',
    conflict: 'These edits invalidate existing speech-cleanup cuts. Previously hidden text may reappear:',
    reviewTitle: 'Confirm export', conflictTitle: 'Confirm loss of cleanup cuts', strict: 'Save these confirmed text edits to a new file. The source stays unchanged.',
    failed: 'Operation failed', offset: 'Sampling offset',
  };
  const make = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (text, action) => {
    const node = make('button', text, 'btn');
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  };
  const time = ms => {
    const seconds = Math.floor(Math.abs(ms) / 1000);
    return (ms < 0 ? '−' : '') + [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':') + `.${String(Math.abs(ms) % 1000).padStart(3, '0')}`;
  };
  const PAGE_SIZE = 30;
  const edits = new Map(), drafts = new Map(), choices = new Map(), selected = new Set(), ignored = new Set();
  let copy = zh, api, data, page = 0, saving = false, frameRequest = 0, pending;
  const changed = row => row.frames.some(frame => frame.status !== 'match');
  function updateActions(message) {
    $('batch').disabled = saving || selected.size === 0;
    $('save').disabled = saving || edits.size === 0;
    $('feedback').textContent = message ?? `${copy.changes}：${edits.size}`;
  }
  function setDecision(row, value) {
    ignored.delete(row.index);
    selected.delete(row.index);
    if (value === row.text) edits.delete(row.index);
    else edits.set(row.index, value);
  }
  async function showFrame(row, index) {
    const frame = row.frames[index], request = ++frameRequest;
    $('frame-title').textContent = `${time(frame.time)} · ${copy[frame.status]}`;
    $('picture').hidden = true;
    $('picture').removeAttribute('src');
    $('frame-status').textContent = frame.text || copy[frame.status];
    $('frame-dialog').showModal();
    try {
      const url = await api.evidence(row.index, index);
      if (request !== frameRequest || !$('frame-dialog').open) return;
      if (url) {
        $('picture').alt = `${copy.frame} ${time(frame.time)}`;
        $('picture').src = url;
        $('picture').hidden = false;
      } else {
        $('frame-status').textContent += ` · ${copy.unavailable}`;
      }
    } catch (_) {
      if (request === frameRequest) $('frame-status').textContent = copy.unavailable;
    }
  }
  function cueRow(row) {
    const article = make('article', undefined, 'row');
    article.dataset.cue = row.index;
    const states = [...new Set(row.frames.map(frame => copy[frame.status]))];
    article.append(make('h2', `${row.index + 1} · ${time(row.start)}–${time(row.end)} · ${states.join(' / ') || copy.skipped}`));
    const comparison = make('div', undefined, 'comparison');
    const original = make('section'), ocr = make('section');
    original.append(make('strong', copy.source), make('p', row.text, 'original'));
    ocr.append(make('strong', copy.ocr));
    comparison.append(original, ocr);
    article.append(comparison);
    if (!row.frames.length) return article;
    const frames = make('div', undefined, 'frames');
    row.frames.forEach((frame, index) => {
      frames.append(frame.evidence ? button(`${copy.frame} ${time(frame.time)} · ${copy[frame.status]}`,
        () => showFrame(row, index)) : make('span', `${time(frame.time)} · ${copy[frame.status]}`));
    });
    article.append(frames);
    const candidates = row.frames.filter(frame => frame.text);
    const choice = make('select');
    choice.setAttribute('aria-label', copy.choose);
    choice.append(new Option(copy.choose, ''));
    candidates.forEach((frame, index) => choice.append(new Option(`${time(frame.time)} · ${frame.text.replace(/\n/g, ' / ')}`, String(index))));
    choice.value = choices.get(row.index) ?? (new Set(candidates.map(frame => frame.text)).size === 1 ? '0' : '');
    const candidate = make('p', '', 'candidate');
    if (candidates.length) ocr.append(choice, candidate);
    const actions = make('div', undefined, 'actions');
    const check = make('input');
    check.type = 'checkbox';
    const label = make('label');
    label.append(check, ` ${copy.selected}`);
    const adopt = button(copy.adopt, () => {
      setDecision(row, candidate.textContent);
      refresh();
      updateActions();
    });
    const decision = make('p', '', 'decision');
    const edit = make('textarea');
    edit.setAttribute('aria-label', copy.edit);
    edit.rows = 3;
    const editor = make('div');
    editor.hidden = !drafts.has(row.index);
    edit.value = drafts.get(row.index) ?? edits.get(row.index) ?? row.text;
    edit.addEventListener('input', () => drafts.set(row.index, edit.value));
    const apply = button(copy.apply, () => {
      if (!edit.value.trim()) {
        edit.value = '';
        drafts.set(row.index, '');
        edit.reportValidity();
        return;
      }
      setDecision(row, edit.value);
      drafts.delete(row.index);
      editor.hidden = true;
      editButton.focus();
      refresh();
      updateActions();
    });
    edit.required = true;
    editor.append(edit, apply);
    const editButton = button(copy.edit, () => {
      edit.value = drafts.get(row.index) ?? edits.get(row.index) ?? row.text;
      editor.hidden = false;
      edit.focus();
    });
    const ignore = button(copy.ignore, () => {
      edits.delete(row.index);
      drafts.delete(row.index);
      selected.delete(row.index);
      ignored.add(row.index);
      editor.hidden = true;
      refresh();
      updateActions();
    });
    if (candidates.length) actions.append(label, adopt);
    actions.append(editButton, ignore);
    article.append(actions, editor, decision);
    function refresh() {
      candidate.textContent = choice.value === '' ? '' : candidates[Number(choice.value)].text;
      adopt.disabled = check.disabled = !candidate.textContent || candidate.textContent === row.text;
      check.checked = selected.has(row.index) && !check.disabled;
      decision.textContent = edits.has(row.index) ? `${copy.changes}：${edits.get(row.index)}`
        : ignored.has(row.index) ? copy.ignored : '';
    }
    choice.addEventListener('change', () => {
      choices.set(row.index, choice.value);
      selected.delete(row.index);
      refresh();
      updateActions();
    });
    check.addEventListener('change', () => {
      if (check.checked) {
        choices.set(row.index, choice.value);
        selected.add(row.index);
      } else selected.delete(row.index);
      updateActions();
    });
    refresh();
    return article;
  }
  function render() {
    const filter = $('filter').value;
    const rows = data.rows.filter(row => filter === 'all' || (filter === 'issues' ? changed(row)
      : filter === 'skipped' ? !row.frames.length : row.frames.some(frame => frame.status === filter)));
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    $('rows').replaceChildren(...(rows.length ? rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(cueRow)
      : [make('p', copy.none)]));
    $('page').textContent = `${page + 1} / ${pages} · ${rows.length}`;
    $('previous').disabled = !page;
    $('next').disabled = page + 1 >= pages;
  }
  function confirm(title, detail, label) {
    $('confirm-title').textContent = title;
    $('confirm-detail').textContent = detail;
    $('confirm').textContent = label;
    $('confirm-dialog').showModal();
  }
  async function save() {
    $('confirm-dialog').close();
    saving = true;
    $('workspace').inert = true;
    updateActions(copy.saving);
    try {
      const result = await api.export_review(pending);
      if (result.conflicts) {
        pending.confirmation = result.confirmation;
        const locations = result.conflicts.map(index => `${index + 1} · ${time(data.rows[index].start)}`);
        confirm(copy.conflictTitle, `${copy.conflict} ${locations.join('；')}`, copy.proceed);
        updateActions();
      } else {
        updateActions(result.ok ? `${copy.saved}：${result.path}` : `${copy.failed}：${result.error}`);
      }
    } catch (error) {
      updateActions(`${copy.failed}：${error.message}`);
    } finally {
      saving = false;
      $('workspace').inert = false;
      $('batch').disabled = !selected.size;
      $('save').disabled = !edits.size;
    }
  }
  async function start() {
    api = window.pywebview?.api;
    if (!api || data) return;
    try { data = await api.review_data(); }
    catch (_) { $('loading').textContent = copy.failed; return; }
    copy = data.lang === 'en' ? en : zh;
    document.documentElement.lang = data.lang === 'en' ? 'en' : 'zh-CN';
    document.title = copy.title;
    for (const [id, key] of Object.entries({ title: 'title', hint: 'hint', 'filter-label': 'filter',
      batch: 'batch', save: 'save', previous: 'previous', next: 'next', 'close-frame': 'close', cancel: 'cancel' })) {
      $(id).textContent = copy[key];
    }
    $('source').textContent = `${data.source} · ${data.video} · ${copy.offset} ${data.offset} ms`;
    for (const key of ['issues', 'all', 'diff', 'match', 'no_text', 'frame_failed', 'ocr_failed', 'skipped']) {
      $('filter').append(new Option(copy[key], key));
    }
    $('filter').addEventListener('change', () => { page = 0; render(); });
    $('previous').addEventListener('click', () => { page--; render(); if (!page) $('next').focus(); });
    $('next').addEventListener('click', () => { page++; render(); if ($('next').disabled) $('previous').focus(); });
    $('batch').addEventListener('click', () => {
      for (const index of selected) {
        const row = data.rows[index];
        const frame = row.frames.filter(item => item.text)[Number(choices.get(index))];
        if (frame) setDecision(row, frame.text);
      }
      render();
      $('save').focus();
      updateActions();
    });
    $('save').addEventListener('click', () => {
      pending = { edits: [...edits] };
      confirm(copy.reviewTitle, `${copy.changes}：${edits.size}。 ${copy.strict}`, copy.confirm);
    });
    $('confirm').addEventListener('click', save);
    $('cancel').addEventListener('click', () => $('confirm-dialog').close());
    $('confirm-dialog').addEventListener('close', () => { if (!saving) $('save').focus(); });
    $('close-frame').addEventListener('click', () => $('frame-dialog').close());
    $('workspace').hidden = false;
    $('loading').hidden = true;
    render();
    updateActions();
  }
  if (window.pywebview?.api) void start();
  else window.addEventListener('pywebviewready', start, { once: true });
})();
