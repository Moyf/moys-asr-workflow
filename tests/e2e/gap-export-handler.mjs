import { initModuleSource } from '../helpers/init-module-source.mjs';

const source = initModuleSource('editor/io/editor-wiring-export-actions.js');
const start = source.indexOf("document.getElementById('download-gap-removed-video')");
const end = source.indexOf("document.getElementById('download-gap-removed-regions-json')", start);
// The export facade also publishes these two resolution helpers.
const helpers = source.indexOf('const DYNAMIC_EXPORT_CUSTOM_SIZE_LIMITS =');
const helpersEnd = source.indexOf('function bindResolutionCustomSizeToggle(', helpers);
if (start < 0 || end <= start || helpers < 0 || helpersEnd <= helpers) throw new Error('Video export handler not found');

// Some suites already install the real catalog to test language switching.
const i18n = initModuleSource('shared/editor-i18n.js');
export const handler = `if (!window.MAWE_I18N) { ${i18n} }
let activeGapRemovedVideoTask;
${source.slice(helpers, helpersEnd)}
${source.slice(start, end)}`;
