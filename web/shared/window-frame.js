// Only a trusted desktop host can acknowledge the custom frame. Browser pages stay unchanged.
export function mountWindowFrame(header, api) {
  if (!header || typeof api?.window_frame !== 'function' || header.dataset.frameBound) return;
  header.dataset.frameBound = 'true';
  const captions = {
    zh: ['最小化', '最大化', '还原', '关闭'],
    'zh-TW': ['最小化', '最大化', '還原', '關閉'],
    en: ['Minimize', 'Maximize', 'Restore', 'Close'],
    ja: ['最小化', '最大化', '元に戻す', '閉じる'],
  };
  const root = document.documentElement;
  const group = document.createElement('span');
  group.className = 'maw-caption';
  let maximized = false;

  function labels() {
    const lang = root.lang || 'zh';
    const strings = captions[lang] || captions[lang.split('-')[0]] || captions.en;
    const indices = [0, maximized ? 2 : 1, 3];
    Array.from(group.children).forEach((button, index) => {
      button.setAttribute('aria-label', strings[indices[index]]);
    });
    group.classList.toggle('is-maximized', maximized);
  }

  async function send(action) {
    try {
      const result = await api.window_frame(action);
      if (!result?.integrated) return;
      if (!group.isConnected) {
        header.classList.add('maw-frame');
        header.append(group);
        let resizeTimer;
        window.addEventListener('resize', () => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => { void send('state'); }, 80);
        });
      }
      maximized = result.maximized;
      labels();
    } catch (_) { /* Window may have closed before the reply arrived. */ }
  }

  for (const [action, icon] of [
    ['minimize', '<path d="M3 8.5h10"/>'],
    ['toggle', '<rect x="3.5" y="3.5" width="9" height="9"/><path d="M5.5 5V2.5h8v8H11M2.5 5.5h8v8h-8z"/>'],
    ['close', '<path d="m3 3 10 10M3 13 13 3"/>'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'maw-' + action;
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16">' + icon + '</svg>';
    button.addEventListener('click', () => { void send(action); });
    group.append(button);
  }

  const syncTheme = () => send(root.dataset.theme === 'light' ? 'light' : 'dark');
  new MutationObserver(changes => {
    if (changes.some(change => change.attributeName === 'data-theme')) void syncTheme();
    labels();
  }).observe(root, { attributes: true, attributeFilter: ['lang', 'data-theme'] });
  void syncTheme();
}
