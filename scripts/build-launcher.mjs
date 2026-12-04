// Launcher 装配构建器：复用 build-shared.mjs 的编译核心（compileSources），
// 按 web/launcher-scripts.txt 清单原序把 classic 模块装配为单文件构建产物。
// pywebview 以 file:// URI 加载 index.html；发布包内置 bundle，运行时不依赖 Node。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { assertBuildInputsUnchanged, captureBuildInputs, compileSources,
  assertMetafileInputsCaptured, dependencyHash, shouldRebuildBundle, validateSources, writeArtifact } from './build-shared.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const BUNDLE = 'launcher/boot/launcher-bundle.js';
export const BUILD_INFO = 'launcher/boot/launcher-bundle.meta.json';
export const CONFIG = 'launcher-modules.json';
export const BUILDERS = ['scripts/build-launcher.mjs', 'scripts/build-shared.mjs'];
const sha = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';

export function readSources(root = ROOT) {
  const web = fs.realpathSync(path.join(root, 'web'));
  const files = validateSources(fs.readFileSync(path.join(web, 'launcher-scripts.txt'), 'utf8').split('\n')
    .map(line => line.split('#')[0].trim()).filter(Boolean));
  for (const file of files) {
    const canonical = fs.realpathSync(path.join(web, file));
    if (!canonical.startsWith(web + path.sep) || !fs.statSync(canonical).isFile()) {
      throw new Error(`Source path escapes web or is not a file: ${file}`);
    }
  }
  return files;
}

export function readConfig(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, 'web', CONFIG), 'utf8'));
}

export async function buildLauncher(root = ROOT, { transform } = {}) {
  const snapshot = captureBuildInputs(root, ['web/launcher-scripts.txt', 'web/'+CONFIG,
    ...BUILDERS, 'package.json', 'pnpm-lock.yaml']);
  const files = readSources(root);
  const configText = snapshot['web/'+CONFIG], config = JSON.parse(configText);
  const modules = config.modules ?? [];
  const inputHashes = {};
  const transitionBindings = new Set();
  const result = await compileSources(root, files, modules, file => {
    const source = fs.readFileSync(path.join(root, 'web', file), 'utf8');
    snapshot['web/'+file] = source;
    const contents = transform ? transform(file, source) : source;
    inputHashes[file] = sha(contents);
    return contents;
  }, { bridges: config.externalBridges ?? [], transitionBindings, onDependency: (relative, source) => {
    const key = 'web/' + relative;
    if (Object.hasOwn(snapshot, key) && snapshot[key] !== source) {
      throw new Error(`Build input changed during compilation: ${key}; retry the build`);
    }
    snapshot[key] = source;
    inputHashes[relative] = sha(source);
  } });
  assertMetafileInputsCaptured(root,result,inputHashes);
  assertBuildInputsUnchanged(root, snapshot);
  const metadata = {
    format: 1,
    esbuild: esbuild.version,
    sourceFiles: files,
    esmFactories: modules.length,
    // Per-module assembly kinds (classic / factory / init / transition);
    // staleness is covered by configHash, this ledger is for reviewers.
    moduleKinds: modules.map(item => ({ file: item.file, kind: item.kind ?? 'factory', binding: item.binding ?? null })),
    // Shared imports can finish in different orders; keep the hash ledger deterministic.
    inputs: Object.fromEntries(Object.entries(inputHashes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)),
    configHash: sha(configText),
    // compileSources 来自 build-shared.mjs，它的变更同样要求重建产物。
    builderHash: sha(BUILDERS.map(name => snapshot[name]).join('\n')),
    dependencyHash: dependencyHash(snapshot),
    metafile: result.metafile,
  };
  const identity = `/* MAW Launcher artifact: ${sha(result.code + json(metadata))} */`;
  metadata.bundleHash = sha(identity + '\n' + result.code);
  return { ...result, code: identity + '\n' + result.code, identity, metadata };
}

export function assertFresh(actual, expected) {
  if (actual !== expected) throw new Error('Launcher bundle is stale; run pnpm run build:launcher');
}

export async function checkLauncher(root = ROOT) {
  const built = await buildLauncher(root);
  // Bundles are build artifacts (not committed): a missing file is the normal
  // fresh-clone state, so point at the build command instead of "stale".
  if (!fs.existsSync(path.join(root, 'web', BUNDLE))) throw new Error('Launcher bundle missing; run pnpm run build:launcher');
  assertFresh(fs.readFileSync(path.join(root, 'web', BUNDLE), 'utf8'), built.code);
  assertFresh(fs.readFileSync(path.join(root, 'web', BUILD_INFO), 'utf8'), json(built.metadata));
  return built;
}

async function writeLauncher(root) {
  const built = await buildLauncher(root);
  // Write only after the entire build succeeds; never repair while checking.
  await writeArtifact(root, BUNDLE, BUILD_INFO, built);
  console.log(`Launcher: ${built.modules.length} ESM factories / ${built.sourceFiles.length} sources`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [mode, rootArg = ROOT] = process.argv.slice(2), root = path.resolve(rootArg);
  if (mode === '--check') { await checkLauncher(root); console.log('Launcher bundle is fresh'); }
  else if (mode === '--write') await writeLauncher(root);
  else if (mode === '--watch') {
    await writeLauncher(root);
    let pending = false, running = false;
    const rebuild = async () => {
      pending = true;
      if (running) return;
      running = true;
      while (pending) {
        pending = false;
        try { await writeLauncher(root); } catch (error) { console.error(error.message); }
      }
      running = false;
    };
    fs.watch(path.join(root, 'web'), { recursive: true }, (_event, file) => {
      if (shouldRebuildBundle(root, file)) void rebuild();
    });
    for (const builder of BUILDERS) fs.watch(path.join(root, builder), () => {
      console.error('Build script changed; restart pnpm run watch:launcher');
    });
  } else throw new Error('Usage: build-launcher.mjs --write|--check|--watch [ROOT]');
}
