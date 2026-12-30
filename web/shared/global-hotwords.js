// One line per spelling. Category and mishearings stay local during ASR.
export function globalWordSelection(text, select, all, ungrouped) {
  const entries = [];
  for (const line of text.split('\n')) {
    const first = line.split('|', 1)[0].trim();
    const tag = first.match(/^\[([^\]\n]+)\]\s*/u);
    const name = first.slice(tag?.[0].length || 0).trim();
    if (name) entries.push({ group: tag?.[1] || '', name });
  }
  if (select) {
    const previous = select.value;
    const groups = new Set(entries.map(item => item.group));
    select.hidden = !entries.some(item => item.group);
    select.replaceChildren(new Option(all, ''), ...Array.from(groups, group => new Option(group || ungrouped, ':' + group)));
    select.value = !select.hidden && groups.has(previous.slice(1)) ? previous : '';
  }
  return [...new Set(entries.filter(item => !select?.value || select.value === ':' + item.group).map(item => item.name))];
}
