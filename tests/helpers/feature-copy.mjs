import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { compileSources } from '../../scripts/build-shared.mjs';

// The gallery imports Markdown cards. Use the application loader for both suites.
export async function loadNewFeatureStrings() {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const file = 'feature-copy-test.js';
  const { code } = await compileSources(root, [file], [
    { file, name: 'featureCopyTest', exportName: 'initFeatureCopyTest', kind: 'init' },
  ], () => `
    import { newFeatureStrings } from './shared/new-feats/copy.js';
    export function initFeatureCopyTest() { window.newFeatureStrings = newFeatureStrings; }
  `);
  const window = {};
  runInNewContext(code, { window });
  return window.newFeatureStrings;
}
