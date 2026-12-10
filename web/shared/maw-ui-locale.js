// Classic script for the Launcher manifest; the Editor also imports it via ESM.
(() => {
  function normalizePreference(value) {
    if (typeof value !== 'string') return null;
    const tag = value.trim().replaceAll('_', '-').toLowerCase();
    if (tag === 'system') return 'system';
    if (!/^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(tag)) return null;
    const [language, ...parts] = tag.split('-');
    if (language === 'en' || language === 'ja') return language;
    if (language !== 'zh') return null;
    const script = parts.find((part) => /^[a-z]{4}$/.test(part));
    if (script === 'hant') return 'zh-TW';
    if (script === 'hans') return 'zh';
    const region = parts.find((part) => /^[a-z]{2}$/.test(part));
    return ['tw', 'hk', 'mo'].includes(region) ? 'zh-TW' : 'zh';
  }

  function browserLocalePreferences() {
    const browser = globalThis.navigator;
    return browser?.languages?.length ? browser.languages : [browser?.language];
  }

  function systemLocale(browserLanguages = browserLocalePreferences()) {
    for (const tag of browserLanguages) {
      const normalized = normalizePreference(tag);
      if (normalized && normalized !== 'system') return normalized;
    }
    return 'en';
  }

  function resolvePreference(value, browserLanguages) {
    const preference = normalizePreference(value);
    return preference && preference !== 'system' ? preference : systemLocale(browserLanguages);
  }

  function htmlLocale(value) {
    return value === 'zh' ? 'zh-CN' : value;
  }

  globalThis.MawUiLocale = Object.freeze({
    normalizePreference, resolvePreference, systemLocale, htmlLocale,
  });
})();
