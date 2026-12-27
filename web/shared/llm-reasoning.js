// Launcher and Editor both send Chat Completions. A model may advertise
// additional effort levels on a different API (notably Responses).
const efforts = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const services = new Map([
  ['api.openai.com', 'openai'], ['openrouter.ai', 'openrouter'],
  ['api.deepseek.com', 'deepseek'], ['open.bigmodel.cn', 'zhipu'], ['api.zhipuai.cn', 'zhipu'],
  ['dashscope.aliyuncs.com', 'qwen'], ['dashscope-intl.aliyuncs.com', 'qwen'],
  ['dashscope-us.aliyuncs.com', 'qwen'], ['maas.aliyuncs.com', 'qwen'],
]);

export function reasoningChoices(provider, baseUrl, model, catalog) {
  let service = provider;
  try { service = services.get(new URL(baseUrl).hostname) || provider; }
  catch { /* A URL being typed can be incomplete. */ }
  const id = model.trim();
  const name = id.toLowerCase().replace(/-\d{4}-\d{2}-\d{2}$/, '');
  const declared = catalog && Object.hasOwn(catalog, id) ? catalog[id] : null;
  const profile = (...modes) => ({ source: 'model', modes: ['auto', ...modes] });
  if (Array.isArray(declared)) {
    const supported = efforts.filter(level => declared.includes(level));
    if (supported.length || !declared.length) return { source: 'api', modes: ['auto', ...supported] };
  }
  if (service === 'openai') {
    if (name === 'gpt-6.3-astra') return profile('low', 'medium', 'high', 'xhigh');
    if (/^gpt-5\.[245]$/.test(name)) return profile('none', 'low', 'medium', 'high', 'xhigh');
    if (/^gpt-5(-mini|-nano)?$/.test(name)) return profile('minimal', 'low', 'medium', 'high');
    if (/^(o1|o3|o3-mini|o4-mini)$/.test(name)) return profile('low', 'medium', 'high');
    if (/^gpt-4(o|\.1)(-mini|-nano)?$/.test(name)) return profile();
  }
  if (service === 'deepseek') {
    if (name.startsWith('deepseek-v4') || name === 'deepseek-flash') return profile('off', 'low', 'high', 'max');
    return profile('off', 'on');
  }
  if (service === 'qwen') {
    if (/^qwen4-(max|35b-a3b)$/.test(name)) return profile('off', 'low', 'high', 'xhigh');
    if (/^qwen(3\.8-|3\.6-flash)/.test(name)) return profile('off', 'low', 'medium', 'xhigh');
    if (/^(qwen3|qwq|qvq)/.test(name)) return profile('off', 'low', 'medium', 'high');
    return profile('off', 'on');
  }
  if (service === 'zhipu') {
    if (name.startsWith('glm-5.3')) return profile('low', 'medium', 'high', 'max');
    if (name.startsWith('glm-5.2')) return profile('off', 'low', 'medium', 'high', 'max');
    return profile('off', 'on');
  }
  // A compatible endpoint may alias another model or run locally. Do not
  // infer its capabilities solely from a familiar-looking model name.
  return { source: 'manual', modes: ['auto', ...efforts] };
}

export function syncReasoningSelect(select, choices, saved, modelChanged = false) {
  const { modes, source } = choices;
  for (const option of select.options) {
    option.disabled = option.hidden = !modes.includes(option.value);
  }
  // Preserve effective legacy mappings without promoting a new choice
  // to the most expensive level when the model changes.
  let value = saved ?? select.value;
  if (modelChanged && source === 'manual') value = 'auto';
  if (saved && !modes.includes(value) && source === 'model') {
    if (value === 'high' && modes.includes('xhigh')) value = 'xhigh';
    else if (value === 'medium' && modes.includes('high')) value = 'high';
    else if (['low', 'medium', 'high'].includes(value) && modes.includes('on')) value = 'on';
  }
  select.value = modes.includes(value) ? value : 'auto';
  select.dataset.reasoningSource = source;
}
