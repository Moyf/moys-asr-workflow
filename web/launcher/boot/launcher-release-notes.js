// Render the small Markdown subset used in release notes. Remote HTML is never parsed.
// Only load first-party release images and only when a user opens the notes.
function renderLauncherReleaseNotes(container, markdown, openLink) {
  const fallback = (s) => document.createTextNode(s);
  const el = (tag, value = '') => {
    const node = document.createElement(tag);
    if (value) node.textContent = value;
    return node;
  };
  function approved(raw, image) {
    let u;
    try { u = new URL(raw); } catch { return ''; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return '';
    if (image) {
      const archive = u.hostname === 'moyf.github.io' && /^\/moys-asr-workflow\/release-assets\/[a-f0-9]{64}\.(?:png|webp|gif|jpe?g)$/i.test(u.pathname);
      const pinned = u.hostname === 'raw.githubusercontent.com' && /^\/Moyf\/moys-asr-workflow\/v[\w.-]+\/docs\/assets\/.+\.(?:png|webp|gif|jpe?g)$/i.test(u.pathname);
      return (archive || pinned) && !u.search && !u.hash ? u.href : '';
    }
    const project = (u.hostname === 'moyf.github.io' && /^\/moys-asr-workflow(?:\/|$)/.test(u.pathname))
      || (u.hostname === 'github.com' && /^\/Moyf\/moys-asr-workflow(?:\/|$)/i.test(u.pathname));
    return project ? u.href : '';
  }
  function inline(parent, source) {
    let offset = 0;
    const token = /!?(?:\[([^\]\n]{0,300})\]\(([^()\s]{1,2048})\))|\*\*([^*\n]{1,600})\*\*|`([^`\n]{1,600})`/g;
    for (const match of source.matchAll(token)) {
      parent.append(fallback(source.slice(offset, match.index)));
      const [, label, raw, bold, code] = match;
      if (raw) {
        const image = match[0][0] === '!';
        const href = approved(raw, image);
        if (image && href) {
          const img = el('img');
          img.alt = label; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
          img.src = href; parent.append(img);
        } else if (href) {
          const link = el('a', label || href);
          link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
          link.addEventListener('click', e => { e.preventDefault(); openLink(href); });
          parent.append(link);
        } else parent.append(fallback(label));
      } else parent.append(el(bold ? 'strong' : 'code', bold || code));
      offset = match.index + match[0].length;
    }
    parent.append(fallback(source.slice(offset)));
  }
  const fragment = document.createDocumentFragment();
  let list, codeBlock, fence;
  const text = typeof markdown === 'string' ? markdown : '';
  // Keep opening a long generated prerelease responsive. Full text is always available on GitHub.
  const lines = text.slice(0, 120000).split(/\r?\n/, 1201);
  for (const source of lines.slice(0, 1200)) {
    const line = source.trim();
    if (fence) {
      if (line.startsWith(fence)) { codeBlock = fence = null; }
      else codeBlock.append(fallback(source + '\n'));
      continue;
    }
    if (!line) continue;
    if (/^(?:```|~~~)/.test(line)) {
      list = null; fence = line.slice(0, 3); codeBlock = el('code');
      const pre = el('pre'); pre.append(codeBlock); fragment.append(pre); continue;
    }
    const item = /^(?:([-*+])|\d+[.)])\s+(.+)/.exec(line);
    if (item) {
      const kind = item[1] ? 'UL' : 'OL';
      if (list?.tagName !== kind) { list = el(kind.toLowerCase()); fragment.append(list); }
      const li = el('li'); inline(li, item[2]); list.append(li); continue;
    }
    list = null;
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    const block = el(heading ? (heading[1].length > 3 ? 'h4' : 'h3') : line.startsWith('>') ? 'blockquote' : 'p');
    inline(block, heading ? heading[2] : line.replace(/^>\s?/, ''));
    fragment.append(block);
  }
  if (text.length > 120000 || lines.length > 1200) fragment.append(el('p', '…'));
  container.replaceChildren(fragment);
}
