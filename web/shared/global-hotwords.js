// One grammar for the reusable library, the one-off copy button and linked ASR.
export function createHotwordTools() {
  function entries(text, grouped = true) {
    const rows = [];
    for (const raw of text.split(/\r?\n/u)) {
      const line = raw.trim();
      const tag = grouped && line.match(/^\[([^\]\n]+)\]\s*/u);
      const [name, ...aliases] = line.slice(tag ? tag[0].length : 0).split('|').map(s => s.trim());
      if (name) rows.push({ group: tag ? tag[1].trim() : '', name, aliases });
    }
    return rows;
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
  return { selection, picker, scope, effective };
}
