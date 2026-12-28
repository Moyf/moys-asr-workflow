// No raw key in shared state. A refresh must not replace an unsaved entry.
export function wireJevSettings(save) {
  const field = id => /** @type {HTMLInputElement} */ (document.getElementById('jev-' + id));
  const model = field('model'), key = field('key'), provider = field('provider');
  const panel = document.getElementById('jev-settings');
  const summary = panel.querySelector('summary');
  const scroll = panel.closest('.editor-settings-pages, .settings-scroll');
  // At the bottom, reserve only the space needed to avoid clamping scrollTop
  // on collapse. Release it as the user scrolls back or reopens the panel.
  if (scroll) {
    let limit = 0, reserved = 0;
    function releaseSpace() {
      // Scroll metrics round to whole pixels. Never grow the spacer on scroll.
      const remaining = Math.max(0, Math.ceil(scroll.scrollTop - limit));
      if (remaining >= reserved) return;
      reserved = remaining;
      panel.style.marginBlockEnd = reserved ? reserved + 'px' : '';
      if (!reserved) scroll.removeEventListener('scroll', releaseSpace);
    }
    summary.addEventListener('click', () => {
      if (!panel.hasAttribute('open')) {
        scroll.removeEventListener('scroll', releaseSpace);
        panel.style.marginBlockEnd = '';
        return;
      }
      const lostHeight = Math.ceil(panel.querySelector('.jev-body').getBoundingClientRect().height);
      limit = Math.max(0, scroll.scrollHeight - scroll.clientHeight - lostHeight - 1);
      if (scroll.scrollTop <= limit) return;
      reserved = Infinity;
      releaseSpace();
      scroll.addEventListener('scroll', releaseSpace);
    });
  }
  let dirty = false, pending = false, saved = {}, typeSafeModel = 'jev-latest';
  const auto = field('auto-spacing');
  const controls = [provider, model, key, auto, field('save'), field('clear')];
  function renderProvider() {
    const bailian = provider.value === 'bailian';
    const hasKey = bailian ? saved.hasBailianKey : saved.hasTypeSafeKey ?? saved.hasApiKey;
    model.readOnly = bailian;
    model.value = bailian ? 'decision-model' : typeSafeModel;
    field('credentials').hidden = field('clear').hidden = bailian;
    field('bailian').hidden = !bailian;
    field('reuse').hidden = !hasKey || !saved.bailianHost;
    field('missing').hidden = Boolean(hasKey);
    field('invalid').hidden = !hasKey || Boolean(saved.bailianHost);
    field('ready').hidden = !hasKey;
    field('empty').hidden = Boolean(hasKey);
    field('clear').disabled = bailian || !hasKey;
    auto.disabled = bailian ? !hasKey || !saved.bailianHost : !hasKey && !key.value.trim();
    if (auto.disabled) auto.checked = false;
  }
  function refresh(config, demo = false) {
    if (demo) {
      for (const input of controls) input.disabled = true;
      field('empty').hidden = true;
      field('demo').hidden = false;
      return;
    }
    if (!config || pending) return;
    if (dirty && provider.value === 'bailian' && saved.bailianHost !== config.bailianHost) auto.checked = false;
    saved = config;
    if (!dirty) {
      provider.value = config.provider || (config.model?.startsWith('jev-') ? 'typesafe' : 'bailian');
      auto.checked = config.autoSpacing === true;
      typeSafeModel = config.typeSafeModel || (provider.value === 'bailian' ? 'jev-latest' : config.model) || 'jev-latest';
    }
    renderProvider();
  }
  function markDirty() {
    dirty = true;
    field('error').hidden = field('saved').hidden = true;
  }
  auto.onchange = markDirty;
  model.oninput = () => { typeSafeModel = model.value; auto.checked = false; markDirty(); };
  key.oninput = () => { markDirty(); renderProvider(); };
  provider.onchange = () => { auto.checked = false; markDirty(); renderProvider(); };
  async function submit(clear) {
    if (pending || (clear && !window.confirm(field('clear').textContent + '?'))) return;
    pending = true;
    field('error').hidden = field('saved').hidden = true;
    const wasDisabled = field('clear').disabled;
    const autoDisabled = auto.disabled;
    controls.forEach(input => { input.disabled = true; });
    let result;
    try {
      const autoSpacing = !clear && auto.checked;
      result = await save(provider.value === 'bailian'
        ? { provider: 'bailian', autoSpacing, ...(autoSpacing ? { expectedHost: saved.bailianHost } : {}) }
        : { provider: 'typesafe', autoSpacing, model: model.value.trim(), apiKey: clear ? '' : key.value.trim(), clearApiKey: clear });
    } catch { result = null; }
    pending = false;
    controls.forEach(input => { input.disabled = false; });
    field('clear').disabled = wasDisabled;
    auto.disabled = autoDisabled;
    field('error').hidden = Boolean(result?.jev);
    field('saved').hidden = !result?.jev;
    if (!result?.jev) return;
    key.value = '';
    dirty = false;
    refresh(result.jev);
  }
  field('save').onclick = () => submit(false);
  field('clear').onclick = () => submit(true);
  return refresh;
}
