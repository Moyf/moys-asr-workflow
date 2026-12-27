(() => {
  'use strict';
  const { data, guide } = JSON.parse(document.getElementById('checklist-source').textContent);
  const root = document.body;
  function el(p, tag, cls, t) {
    const x = document.createElement(tag);
    if (cls) x.className = cls;
    if (t != null) x.textContent = t;
    p.append(x);
    return x;
  }
  const box = (p, c, t) => el(p, 'div', c, t),
    btn = (p, t, f, c = '') => {
      const x = el(p, 'button', c, t);
      x.onclick = f;
      return x;
    };
  const named = (x, t) => {
    x.setAttribute('aria-label', t);
    return x;
  };
  const active = (x, on) => x.setAttribute('aria-pressed', String(on));
  const sections = data.sections.filter((s) => s.blocks.some((b) => b.type === 'check'));
  const items = sections.flatMap((s) => s.blocks.filter((x) => x.type === 'check').map((x) => ({ ...x, s })));
  items.forEach((x, i) => (x.num = String(i + 1).padStart(2, '0')));
  const idMap = new Map(items.map((x) => [x.id, x]));
  const names = ['待查', '通过', '问题', '暂缓'],
    signs = ['○', '✓', '!', '–'];
  const guideFor = (x) => ({ ...guide[x.s.id], ...guide[x.id] });
  const priority = items.filter((x) => guideFor(x).focus).map((x) => x.id);
  const schema = 'maw.verification-workbench.v1';
  // Reordering should preserve progress. A different set of checks must not overwrite it.
  const ids = [...idMap.keys()].sort();
  const key = schema + ':' + JSON.stringify([data.title, ids]);
  const viewKey = key + ':current';
  let protectStorage = false;
  const pendingFields = new Map();
  let results = {},
    current = items[0]?.id,
    category = '',
    filter = '全部',
    q = '',
    undo = null,
    timer;
  const emptyResult = { status: 0, note: '', level: '一般' };
  const state = (x) => results[x.id] || emptyResult;
  const done = (x) => state(x).status !== 0;
  const field = (p, tag, name, placeholder) => {
    let x = named(el(p, tag), name);
    x.placeholder = placeholder;
    return x;
  };
  const header = el(root, 'header', 'row');
  const logo = box(header, 'logo');
  for (let h of [10, 21, 14, 26, 16, 8]) el(logo, 'i').style.height = h + 'px';
  const brand = box(header, 'brand');
  el(brand, 'h1', '', data.title);
  box(brand, 'sub', data.subtitle);
  const tools = box(header, 'row tools');
  btn(tools, '范围与证据', info);
  btn(tools, '导入进度', () => file.click());
  btn(tools, '导出反馈  ↗', exportPanel, 'hot');
  const theme = btn(tools, '◐', null, 'theme');
  theme.dataset.toolTheme = '';
  const file = el(tools, 'input');
  file.type = 'file';
  file.accept = '.json';
  file.hidden = true;
  const notice = box(root, 'notice');
  notice.hidden = true;
  notice.setAttribute('role', 'alert');
  function warn(t) {
    notice.hidden = !t;
    notice.textContent = t;
  }
  const toast = box(root, 'toast');
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  function say(t) {
    clearTimeout(timer);
    toast.hidden = false;
    toast.textContent = t;
    timer = setTimeout(() => (toast.hidden = true), 2500);
  }
  const bar = box(root, 'bar row');
  const summary = box(bar, 'summary'),
    meter = box(bar, 'meter');
  const filters = box(bar, 'row filters');
  const layout = el(root, 'main');
  const side = el(layout, 'nav'),
    rail = box(layout, 'rail'),
    detail = el(layout, 'article');
  const search = field(rail, 'input', '搜索核对项', '搜索标题、步骤、PR 或备注');
  search.type = 'search';
  search.oninput = () => {
    q = search.value.trim().toLowerCase();
    apply();
  };
  const list = box(rail, 'list');
  const modal = el(root, 'dialog');
  modal.setAttribute('aria-labelledby', 'dialog-title');
  function pop(t) {
    modal.replaceChildren();
    const heading = box(modal, 'row head');
    el(heading, 'h2', '', t).id = 'dialog-title';
    btn(heading, '关闭  ×', () => modal.close());
    modal.showModal();
    return box(modal, 'inside');
  }
  function info() {
    const p = pop('本轮范围与验证记录');
    for (const s of data.sections) {
      const blocks = s.blocks.filter((b) => b.type !== 'check');
      if (!blocks.length) continue;
      el(p, 'h3', '', s.title);
      for (const b of blocks) {
        if (b.type === 'table') {
          const table = el(box(p, 'scroll'), 'table');
          for (const [index, row] of [b.headers, ...b.rows].entries()) {
            const tr = el(table, 'tr');
            for (const cell of row) el(tr, index ? 'td' : 'th', '', cell);
          }
        } else if (b.type === 'list') {
          const l = el(p, b.ordered ? 'ol' : 'ul');
          for (const t of b.items) el(l, 'li', '', t);
        } else el(p, b.type === 'command' ? 'pre' : 'p', '', b.text);
      }
    }
    el(p, 'h3', '', '操作提示');
    el(
      p,
      'p',
      '',
      '↑ ↓ 在当前列表切换，按 / 搜索，输入文字时快捷键停用。「已处理」包含通过、问题和暂缓。结果仅保存在当前浏览器，换浏览器前导出完整 JSON。',
    );
    el(p, 'p', '', '请先移除反馈里的密钥、私人路径和真实素材。');
  }
  function saveView() {
    if (protectStorage) return;
    try {
      localStorage.setItem(viewKey, current);
    } catch {
      // Navigation is ephemeral if storage is blocked; do not clear a results warning.
    }
  }
  // Merge only fields edited here, including changes that failed to persist.
  // localStorage has no atomic cross-tab read/modify/write operation.
  function refreshResults(restoreView = false) {
    if (protectStorage) return false;
    let raw;
    try {
      raw = localStorage.getItem(key);
    } catch {
      warn('浏览器无法读取进度，请在关闭前导出当前页面的 JSON。');
      return false;
    }
    try {
      const saved = raw === null ? null : JSON.parse(raw);
      const next = raw === null ? {} : valid(saved.results);
      if (restoreView && idMap.has(saved?.current)) current = saved.current;
      for (const [id, patch] of pendingFields) {
        next[id] = { ...(next[id] || emptyResult), ...patch };
      }
      results = next;
      return true;
    } catch {
      protectStorage = true;
      warn('未能恢复本地记录，已暂停自动保存以保护旧记录。请导出 JSON 留存或导入有效备份。');
      return false;
    }
  }
  function persist() {
    try {
      localStorage.setItem(key, JSON.stringify({ results, current }));
      pendingFields.clear();
      warn('');
      return true;
    } catch {
      warn('浏览器无法保存进度，请在关闭前导出完整 JSON。');
      return false;
    }
  }
  function editField(x, field, value) {
    const writable = refreshResults();
    const previous = state(x);
    const pending = pendingFields.get(x.id);
    results[x.id] = { ...previous, [field]: value };
    pendingFields.set(x.id, { ...pending, [field]: value });
    const saved = writable && persist();
    if (field === 'status') {
      undo = saved && pending?.status === undefined
        ? { id: x.id, old: previous.status, marked: value }
        : null;
    }
  }
  function valid(r) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw Error();
    for (const [k, v] of Object.entries(r))
      if (
        !idMap.has(k) ||
        ![0, 1, 2, 3].includes(v?.status) ||
        typeof v.note !== 'string' ||
        !['一般', '阻断', '轻微'].includes(v.level)
      )
        throw Error();
    return Object.fromEntries(
      Object.entries(r).map(([id, { status, note, level }]) => [id, { status, note, level }]),
    );
  }
  refreshResults(true);
  try {
    const savedView = localStorage.getItem(viewKey);
    if (idMap.has(savedView)) current = savedView;
  } catch {
    // Failure to restore navigation must not prevent recovery of results.
  }
  function download(text, name, type = 'text/plain') {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  file.onchange = async () => {
    try {
      let v = JSON.parse(await file.files[0].text()),
        r = {},
        sel = current;
      const legacy = /^maw\.pro\.[a-f0-9]+\.v1$/.test(v.schema);
      if (v.title === data.title && (v.schema === schema || legacy)) {
        r = valid(v.results);
        if (!legacy && ids.some((id) => !Object.hasOwn(r, id))) throw Error();
        if (legacy && !Object.keys(r).length) throw Error();
        if (idMap.has(v.current)) sel = v.current;
      } else if (
        v.schema === 'maw.verification-checklist.v1' &&
        v.title === data.title &&
        v.scope === 'all'
      ) {
        for (let s of v.sections)
          for (let x of s.items) {
            if (
              typeof x.confirmed !== 'boolean' ||
              typeof x.ignored !== 'boolean' ||
              !idMap.has(x.id) ||
              Object.hasOwn(r, x.id)
            )
              throw Error();
            r[x.id] = { status: x.ignored ? 3 : x.confirmed ? 1 : 0, note: x.note, level: '一般' };
          }
        if (Object.keys(r).length !== items.length) throw Error();
        valid(r);
      } else throw Error();
      const message = legacy
        ? '这是旧版 Pro 备份，可能只含部分条目。未包含的条目将恢复待查并清空备注。确认替换当前进度？'
        : '用备份替换当前进度？经典版忽略组会标为暂缓。';
      if (!confirm(message)) return;
      protectStorage = false;
      results = r;
      current = sel;
      undo = null;
      // Only a confirmed import may replace the entire snapshot.
      pendingFields.clear();
      if (!persist()) {
        protectStorage = true;
        warn('本次导入仅在当前页面生效。请导出 JSON，恢复存储后重新导入。');
      }
      clear();
      say('已导入进度');
    } catch {
      say('请选择本轮 Pro 备份或原版「全部核对项」JSON。');
    } finally {
      file.value = '';
    }
  };
  function exportPanel() {
    const p = pop('导出验收反馈'),
      row = box(p, 'row wrap');
    const options = ['问题与备注', '问题和暂缓', '当前筛选', '全部核对项'];
    const choose = named(el(row, 'select'), '反馈范围');
    options.forEach((t) => el(choose, 'option', '', t));
    modal.addEventListener('close', () => {
      const rows = visible();
      if (rows.length && !rows.some((x) => x.id === current)) current = rows[0].id;
      draw();
    }, { once: true });
    const copy = btn(row, '复制 Markdown', async () => {
      try {
        await navigator.clipboard.writeText(view.value);
        msg.textContent = '已复制';
      } catch {
        view.select();
        msg.textContent = '已选中文本，请按 Ctrl / ⌘ + C 复制';
      }
    });
    const dl = btn(row, '下载 Markdown', () => download(view.value, 'MAW-验收反馈.md'), 'hot');
    const msg = box(p, 'sub');
    msg.setAttribute('role', 'status');
    const view = named(el(p, 'textarea', 'preview'), '反馈预览');
    view.readOnly = true;
    choose.onchange = () => {
      refreshResults();
      const rows = [
        items.filter((x) => state(x).status === 2 || !!state(x).note.trim()),
        items.filter((x) => state(x).status >= 2),
        visible(),
        items,
      ][choose.selectedIndex];
      let m = [
        '# ' + data.title,
        '',
        '> ' + choose.value + ' · ' + rows.length + ' 项 · ' + new Date().toLocaleDateString('zh-CN'),
      ];
      for (const s of sections) {
        let a = rows.filter((x) => x.s === s);
        if (!a.length) continue;
        m.push('', '## ' + s.title);
        for (const x of a) {
          let v = state(x);
          m.push(
            '',
            '- [' +
              (v.status === 1 ? 'x' : ' ') +
              '] **' +
              names[v.status] +
              (v.status === 2 ? ' / ' + v.level : '') +
              ' · ' +
              x.purpose +
              '**',
            '  （操作）' + x.operation,
            '  （预期）' + x.expected,
            ...(x.note ? ['  （说明）' + x.note] : []),
            '  <!-- id: ' + x.id + ' -->',
            ...v.note
              .split('\n')
              .filter(() => v.note.length > 0)
              .map((t) => '  > ' + t.replaceAll('<', '&lt;')),
          );
        }
      }
      msg.textContent = rows.length + ' 项 · 分享前请检查备注中的个人信息';
      copy.disabled = dl.disabled = !rows.length;
      view.value = rows.length ? m.join('\n') : '这个范围没有条目。可切换范围，或直接备份全部进度。';
    };
    choose.onchange();
    btn(p, '备份完整进度 · JSON', () => {
      refreshResults();
      download(
        JSON.stringify(
          {
            schema,
            title: data.title,
            results: Object.fromEntries(items.map((x) => [x.id, state(x)])),
            current,
          },
          null,
          2,
        ),
        'MAW-Pro.json',
        'application/json',
      );
    });
    el(p, 'p', 'sub', 'JSON 保留全部状态与备注，可从「导入进度」恢复。Markdown 用于反馈，不能导入。');
  }
  function refs(x) {
    return (guideFor(x).prs || []).map((n) => '#' + n);
  }
  function matches(x) {
    let v = state(x);
    return (
      (!q ||
        [x.purpose, x.operation, x.expected, x.note, x.id, x.s.title, v.note, refs(x)]
          .join(' ')
          .toLowerCase()
          .includes(q)) &&
      (filter === '全部' ||
        filter === names[v.status] ||
        (filter === '有备注' && v.note.trim()) ||
        (filter === '关注' && priority.includes(x.id)))
    );
  }
  function visible() {
    return items.filter((x) => (!category || x.s.id === category) && matches(x));
  }
  function clear() {
    category = '';
    q = search.value = '';
    filter = '全部';
    apply();
  }
  function apply() {
    const rows = visible();
    if (!rows.some((x) => x.id === current) && rows.length) current = rows[0].id;
    draw();
    saveView();
  }
  function select(id) {
    current = id;
    saveView();
    draw();
    if (innerWidth < 850) detail.scrollIntoView({ block: 'start' });
  }
  function navigate(delta) {
    let rows = visible(),
      i = rows.findIndex((x) => x.id === current);
    if (rows[i + delta]) select(rows[i + delta].id);
  }
  function counts() {
    const n = items.filter(done).length;
    summary.replaceChildren();
    el(summary, 'strong', '', n + ' / ' + items.length);
    el(summary, 'span', 'sub', ' 已处理');
    meter.replaceChildren();
    for (let i of [1, 2, 3]) {
      let span = el(meter, 'i', 's' + i);
      span.style.width =
        (items.filter((x) => state(x).status === i).length / (items.length || 1)) * 100 + '%';
    }
    filters.replaceChildren();
    for (let t of ['全部', ...names, '有备注', '关注']) {
      if (t === '关注' && !priority.length) continue;
      const k = names.indexOf(t);
      const count =
        k >= 0
          ? items.filter((x) => state(x).status === k).length
          : t === '有备注'
            ? items.filter((x) => state(x).note.trim()).length
            : t === '关注'
              ? priority.length
              : items.length;
      let b = btn(
        filters,
        t + ' ' + count,
        () => {
          filter = t;
          category = '';
          apply();
        },
        'filter s' + k,
      );
      active(b, t === filter);
      if (t === '关注') b.title = '清单中指定的关注项';
    }
  }
  function menu() {
    side.replaceChildren();
    function categoryButton(s, i) {
      const rows = items.filter((x) => !s || x.s === s),
        n = rows.filter(matches).length;
      const b = btn(
        side,
        '',
        () => {
          category = s?.id || '';
          apply();
        },
        'cat row',
      );
      active(b, (s?.id || '') === category);
      el(b, 'span', 'symbol', s ? String(i + 1).padStart(2, '0') : '▦');
      el(b, 'span', '', s ? s.title : '全部分类');
      el(b, 'small', 'mono', filter === '全部' && !q ? rows.filter(done).length + '/' + rows.length : n);
    }
    categoryButton(null);
    sections.forEach((s, i) => {
      if (guide[s.id]?.group) box(side, 'group', guide[s.id].group);
      categoryButton(s, i);
    });
  }
  function captionFor(x) {
    const v = state(x);
    return x.num + '   ' + x.s.title + '  ·  ' + names[v.status] + (v.note.trim() ? '  /  有备注' : '');
  }
  function queue() {
    list.replaceChildren();
    let rows = visible(),
      selected;
    box(
      list,
      'label',
      (sections.find((s) => s.id === category)?.title || '全部分类') + '   /   ' + rows.length + ' 项',
    );
    for (let x of rows) {
      let v = state(x),
        b = btn(list, '', () => select(x.id), 'task s' + v.status);
      active(b, current === x.id);
      if (current === x.id) selected = b;
      el(b, 'span', 'symbol', signs[v.status]);
      let t = box(b, '');
      box(t, 'caption', captionFor(x));
      box(t, 'purpose', x.purpose);
    }
    if (!rows.length) btn(list, '清除筛选', clear);
    if (selected) {
      let a = selected.getBoundingClientRect(),
        r = list.getBoundingClientRect();
      if (list.scrollWidth > list.clientWidth && innerWidth < 850) list.scrollLeft += a.left - r.left - 8;
      else if (a.bottom > r.bottom || a.top < r.top) list.scrollTop += a.top - r.top - 8;
    }
  }
  function visual(p, x) {
    const { image, caption, steps, before, after } = guideFor(x);
    if (!image && !steps && !before) return;
    const fig = box(p, 'figure');
    if (image) {
      const src = 'data:image/png;base64,' + image;
      function show(parent) {
        const img = el(parent, 'img');
        img.src = src;
        img.alt = caption;
        img.decoding = 'async';
      }
      show(btn(fig, '', () => show(pop(caption)), 'picture'));
    }
    if (steps) {
      const line = box(fig, 'flow');
      steps.forEach((step, i) => {
        if (i) el(line, 'span', '', '→');
        el(line, 'b', '', step);
      });
    }
    if (before) {
      const row = box(fig, 'row charthead');
      const label = box(row, 'label'),
        toggle = btn(row, '', () => plot(!isAfter));
      const plotArea = box(fig, 'plot');
      let isAfter;
      function plot(next) {
        isAfter = next;
        label.textContent = next ? '操作后' : '操作前';
        toggle.textContent = next ? '看操作前' : '看操作后';
        plotArea.textContent = next ? after : before;
      }
      plot(true);
    }
    if (caption) box(fig, 'legend', caption + (image ? '  ⤢' : ''));
  }
  function update(status, advance = false) {
    const x = idMap.get(current),
      rows = visible(),
      i = rows.indexOf(x);
    const ahead = rows.slice(i + 1).concat(rows.slice(0, i));
    editField(x, 'status', status);
    if (!advance && status >= 2 && !matches(x)) {
      filter = '全部';
      q = search.value = '';
    }
    if (advance || !matches(x)) {
      const next = ahead.find((y) => matches(y) && !done(y)) || ahead.find(matches);
      if (next) current = next.id;
    }
    apply();
  }
  function revert() {
    if (!undo || !refreshResults()) return;
    const previous = state(idMap.get(undo.id));
    if (previous.status !== undo.marked) {
      say('状态已在其他页面改变，未撤销。');
    } else {
      // Never replay an unverified undo on an unrelated later edit.
      results[undo.id] = { ...previous, status: undo.old };
      if (!persist()) {
        results[undo.id] = previous;
        return;
      }
    }
    current = undo.id;
    undo = null;
    clear();
  }
  function render() {
    detail.replaceChildren();
    detail.scrollTop = 0;
    const rows = visible(),
      x = idMap.get(current);
    if (!items.length) {
      btn(detail, '查看只读分区', info);
      return;
    }
    if (!rows.length) {
      box(detail, 'empty', '当前筛选下没有核对项');
      btn(detail, '查看全部', clear, 'hot');
      if (undo) btn(detail, '撤销上次标记', revert);
      return;
    }
    const v = state(x);
    const meta = box(detail, 'row wrap meta');
    el(meta, 'b', '', x.num + '   /   ' + x.s.title);
    el(meta, 'span', 'sub', x.s.badge?.text);
    const pr = box(meta, 'pr row');
    for (let id of refs(x)) {
      const link = el(pr, 'a', '', id);
      link.href = 'https://github.com/Moyf/moys-asr-workflow/pull/' + id.slice(1);
      link.target = '_blank';
      link.rel = 'noreferrer noopener';
    }
    el(detail, 'h2', '', x.purpose);
    if (priority.includes(x.id)) box(detail, 'flag', '关注  ·  ' + guideFor(x).focus);
    visual(detail, x);
    for (let [title, body] of [
      ['操作', x.operation],
      ['预期', x.expected],
      ['说明', x.note],
    ])
      if (body) {
        let r = box(detail, 'instruction');
        el(r, 'b', '', title);
        el(r, 'span', '', body);
      }
    const choices = box(detail, 'row choices');
    names.forEach((t, i) => {
      let b = btn(
        choices,
        signs[i] + '  ' + t,
        () => {
          update(i);
          if (current === x.id && visible().includes(x))
            detail.querySelector(i >= 2 ? 'textarea' : '.choices button[aria-pressed=true]')?.focus();
        },
        's' + i,
      );
      active(b, i === v.status);
    });
    const noteHead = box(detail, 'row notehead');
    el(noteHead, 'b', '', v.status === 2 ? '问题反馈' : v.status === 3 ? '暂缓原因' : '验收备注');
    if (v.status === 2) {
      let level = named(el(noteHead, 'select'), '影响程度');
      for (let t of ['阻断', '一般', '轻微']) el(level, 'option', '', t);
      level.value = v.level;
      level.onchange = () => {
        editField(x, 'level', level.value);
      };
    }
    let note = field(
      detail,
      'textarea',
      '验收备注',
      v.status === 2 ? '实际结果、复现频率、系统版本…' : '记录实际结果或缺少的测试条件…',
    );
    note.value = v.note;
    note.rows = 2;
    note.oninput = () => {
      editField(x, 'note', note.value);
      counts();
      if (filter === '有备注' || q) {
        menu();
        queue();
      } else {
        const tag = list.querySelector('[aria-pressed=true] .caption');
        if (tag) tag.textContent = captionFor(x);
      }
    };
    note.onchange = () => {
      if (!matches(x)) apply();
    };
    const actions = box(detail, 'row wrap actions');
    btn(actions, '撤销标记', revert, 'link').disabled = !undo;
    btn(actions, '上一项', () => navigate(-1)).disabled = rows.indexOf(x) <= 0;
    btn(actions, '下一项', () => navigate(1)).disabled = rows.indexOf(x) === rows.length - 1;
    btn(actions, '通过并继续  →', () => update(1, true), 'hot');
  }
  function draw() {
    const previous = document.activeElement;
    const group = [filters, side, list, detail].find((g) => g.contains(previous));
    counts();
    menu();
    queue();
    render();
    if (group) {
      const target = group.querySelector('[aria-pressed=true]') || search;
      target.focus({ preventScroll: true });
    }
  }
  document.addEventListener('keydown', (e) => {
    if (
      modal.open ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.target.closest('input,textarea,select,[contenteditable]')
    )
      return;
    if (e.key === '/') {
      e.preventDefault();
      search.focus();
    } else if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      navigate(e.key === 'ArrowDown' ? 1 : -1);
    }
  });
  draw();
})();
