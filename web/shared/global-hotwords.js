// One grammar for the reusable library, the one-off copy button and linked ASR.
export function createHotwordTools() {
  const example = [
    'Moy', '小墨', 'GitHub', 'Obsidian', '',
    '[AI 软件]', 'Orca', 'Paseo', 'Codex', 'Claude Code', 'Gemini', '',
    '[剪辑软件]', 'DaVinci Resolve', '达芬奇', 'PR', 'Premiere Pro', 'AE', 'After Effects', '',
    '[Undertale]', 'Frisk', 'Sans', 'Undertale', '',
    '[明日方舟]', 'M3', '阿米娅', '凯尔希', '维什戴尔',
  ].join('\n');
  function fillExample(field) {
    if (field.disabled || field.value.trim()) return;
    field.value = example;
    field.focus();
    field.setSelectionRange(0, 0);
    field.scrollTop = 0;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const heading = line => line.match(/^\[([^\[\]]*)\]$/u);
  function entries(text, grouped = true) {
    const rows = [];
    let section = '';
    for (const raw of text.split(/\r?\n/u)) {
      const line = raw.trim();
      const header = grouped && heading(line);
      if (header) {
        section = header[1].trim();
        continue;
      }
      const tag = grouped && line.match(/^\[([^\]\n]+)\]\s*/u);
      const value = line.slice(tag ? tag[0].length : 0);
      const [name, ...aliases] = value.split('|').map(s => s.trim());
      if (name) rows.push({ group: tag ? tag[1].trim() : section, name, aliases, value });
    }
    return rows;
  }
  // Insert before the next heading. Appending an untagged word to the end
  // of a sectioned library would silently assign it to the last topic.
  function appendToLibrary(text, additions) {
    const lines = text ? text.split(/\r?\n/u) : [];
    const ends = new Map([['', 0]]);
    let section = '';
    lines.forEach((raw, i) => {
      const header = heading(raw.trim());
      if (header) section = header[1].trim();
      if (raw.trim()) ends.set(section, i + 1);
    });
    const key = (group, value) => JSON.stringify([group, value]);
    const seen = new Set(entries(text).map(row => key(row.group, row.value)));
    const insertions = new Map();
    for (const { group = '', value } of additions) {
      const id = key(group, value);
      if (!value || seen.has(id)) continue;
      seen.add(id);
      const index = ends.get(group) ?? lines.length;
      if (!insertions.has(index)) insertions.set(index, []);
      insertions.get(index).push(ends.has(group) ? value : '[' + group + '] ' + value);
    }
    for (const [index, rows] of [...insertions].sort(([a], [b]) => b - a)) lines.splice(index, 0, ...rows);
    return lines.join('\n');
  }
  function selection(text, select, all, ungrouped) {
    const rows = entries(text);
    if (select) {
      const previous = select.value;
      const groups = new Set(rows.map(item => item.group));
      select.hidden = !rows.some(item => item.group);
      select.replaceChildren(new Option(all, ''), ...Array.from(groups, group => new Option(group || ungrouped, ':' + group)));
      select.value = !select.hidden && groups.has(previous.slice(1)) ? previous : '';
    }
    return [...new Set(rows.filter(item => !select?.value || select.value === ':' + item.group).map(item => item.name))];
  }
  function scope(value) {
    return {
      include_global: value?.include_global !== false,
      topics: [...new Set(Array.isArray(value?.topics) ? value.topics.filter(s => typeof s === 'string' && s.trim()) : [])],
      words: typeof value?.words === 'string' ? value.words.trim() : '',
    };
  }
  // Keep the same precedence as assistant_memory.scoped_library. No aliases
  // or tag names enter the recognizer's word field.
  function effective(text, active) {
    const rows = entries(text), topics = new Set(active.topics);
    const names = new Map(), aliases = new Set();
    const fold = name => name.normalize('NFKC').toLowerCase();
    for (const row of [...entries(active.words, false), ...rows.filter(r => topics.has(r.group)),
      ...rows.filter(r => active.include_global && !r.group)]) {
      const key = fold(row.name);
      if (aliases.has(key)) continue;
      if (!names.has(key)) names.set(key, row.name);
      for (const alias of row.aliases) if (alias && !names.has(fold(alias))) aliases.add(fold(alias));
    }
    return [...names.values()];
  }
  function picker(container, library, labels) {
    const find = selector => container.querySelector(selector);
    const global = find('.words-global'), words = find('.words-local'), chips = find('.words-topics');
    const count = find('summary'), preview = find('.words-preview');
    const linked = new Set();
    function read() {
      return { include_global: global.checked, topics: [...linked], words: words.value.trim() };
    }
    function update() {
      const names = effective(library.value, read());
      count.textContent = labels.count() + ' · ' + names.length;
      preview.textContent = names.join('、');
    }
    function refresh() {
      const groups = new Map();
      for (const { group } of entries(library.value)) groups.set(group, (groups.get(group) || 0) + 1);
      const topicNames = new Set([...groups.keys(), ...linked]);
      topicNames.delete('');
      chips.replaceChildren();
      for (const name of topicNames) {
        const label = document.createElement('label'), input = document.createElement('input');
        input.type = 'checkbox';
        input.value = name;
        input.checked = linked.has(name);
        input.onchange = () => {
          if (input.checked) linked.add(name);
          else linked.delete(name);
          update();
        };
        label.classList.toggle('is-missing', !groups.has(name));
        label.append(input, name + ' · ' + (groups.get(name) || labels.missing()));
        chips.append(label);
      }
      if (!topicNames.size) chips.textContent = labels.empty();
      update();
    }
    global.onchange = update;
    words.oninput = update;
    library.addEventListener('input', () => { if (!container.hidden) refresh(); });
    function reset(value) {
      const active = scope(value);
      linked.clear();
      for (const name of active.topics) linked.add(name);
      global.checked = active.include_global;
      words.value = active.words;
      container.querySelector('details').open = false;
      refresh();
    }
    return { reset, read, refresh, words };
  }
  return { entries, selection, picker, scope, effective, appendToLibrary, example, fillExample };
}
