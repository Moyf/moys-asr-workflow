import vm from 'node:vm';
import { initModuleSource } from './init-module-source.mjs';

// Isolated component tests switch languages without mounting the DOM observer.
const source = new vm.Script(initModuleSource('shared/editor-i18n.js'));
const instances = new Map();
function messages(language) {
  if (!instances.has(language)) {
    const window = { navigator: { language } };
    source.runInNewContext({ window });
    instances.set(language, window.MAWE_I18N);
  }
  return instances.get(language);
}

export function fixtureMessages(language) {
  return {
    language,
    t(...args) { return messages(this.language).t(...args); },
    feedback(...args) { return messages(this.language).feedback(...args); },
    translateText(...args) { return messages(this.language).translateText(...args); },
  };
}
