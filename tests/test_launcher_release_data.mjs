import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/launcher/launcher-release-data.js', import.meta.url), 'utf8');
const repo = 'Moyf/moys-asr-workflow';
const pages = 'https://moyf.github.io/moys-asr-workflow/releases/';
const github = `https://github.com/${repo}/releases/`;
const api = `https://api.github.com/repos/${repo}/releases?per_page=100&page=`;
const version = '1.13.0';
const published = '2026-11-25T12:56:01Z';
const options = { currentVersion: 'v1.12.1', platform: 'windows', arch: 'x64', variant: 'lite' };
const assetUrl = (tag, label) => github + `download/v${tag}/${label}-v${tag}.zip`;
function stableIndex(v = version) {
  return { schema_version: 1, latest_stable: v, releases: [{ version: v,
    date: published.slice(0, 10), published_at: published, notes_url: pages + v + '/',
    notes_json_url: pages + v + '/notes.json', github_url: github + 'tag/v' + v,
    downloads: ['full', 'lite'].map(variant => ({ variant, platform: 'windows', arch: 'x64', size_bytes: 12345,
      url: assetUrl(v, variant === 'full' ? 'MAW-Windows-x64' : 'MAW-lite-Windows-x64') })) }] };
}
function preview(v, patch = {}) {
  return { tag_name: 'v' + v, published_at: published, prerelease: true, draft: false, body: '## Beta',
    assets: ['MAW-Windows-x64', 'MAW-lite-Windows-x64'].map(label => ({
      name: `${label}-v${v}.zip`, state: 'uploaded', size: 12345, browser_download_url: assetUrl(v, label),
    })), ...patch };
}

function setup(routes) {
  const calls = [];
  const context = { window: {}, setTimeout, clearTimeout, AbortController, fetch: async (url, opts) => {
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.redirect, 'error');
    calls.push(url);
    assert.ok(routes[url], 'unexpected URL: ' + url);
    const { data, next = false, status = 200 } = routes[url];
    return { ok: status === 200, status, json: async () => data, headers: { get: () => next ? '<ignored>; rel="next"' : null } };
  } };
  vm.runInNewContext(source, context);
  return { ...context.window.MAWReleaseData, calls };
}

test('stable-only uses Pages, recommends the same package, and defers Markdown to the preview', async () => {
  const index = pages + 'index.json', notes = pages + version + '/notes.json';
  const feed = setup({ [index]: { data: stableIndex() }, [notes]: { data: { schema_version: 1, version, body_markdown: '### 新增' } } });
  const result = await feed.check(options);
  assert.deepEqual(feed.calls, [index]);
  assert.equal(result.version, version);
  assert.equal(result.prerelease, false);
  assert.equal(result.publishedAt, published);
  assert.equal(result.downloadUrl, assetUrl(version, 'MAW-lite-Windows-x64'));
  assert.equal(result.githubUrl, github + 'tag/v' + version);
  assert.equal(result.pageUrl, pages + version + '/');
  assert.equal(result.notesUrl, notes);
  assert.equal(await feed.loadNotes(result), '### 新增');
  assert.deepEqual(feed.calls, [index, notes]);
  assert.equal(await feed.check({ ...options, currentVersion: '1.14.0-beta.1' }), null, 'stable channel never downgrades');
});

test('known legacy asset naming is matched; unknown edition, CPU or foreign release URLs go to the version page', async () => {
  const data = stableIndex();
  const item = data.releases[0];
  item.downloads[0].url = assetUrl(version, 'MAWxFF-Windows-x64');
  item.downloads[1].url = assetUrl(version, 'MAW-Windows-x64');
  const feed = setup({ [pages + 'index.json']: { data } });
  assert.equal((await feed.check(options)).downloadUrl, item.downloads[1].url);
  for (const overrides of [{ variant: '' }, { arch: 'arm64' }, { platform: 'linux' }]) {
    assert.equal((await feed.check({ ...options, ...overrides })).downloadUrl, item.notes_url);
  }
  item.downloads[1].url = 'https://example.com/file.zip';
  item.notes_url = item.github_url = item.notes_json_url = 'https://example.com/';
  const release = await feed.check(options);
  assert.equal(release.downloadUrl, pages + version + '/');
  assert.equal(release.notesUrl, pages + version + '/notes.json');
  assert.equal(release.githubUrl, github + 'tag/v' + version);
});

test('only opted-in beta tags compete by numeric version; drafts, alpha and unversioned builds do not', async () => {
  const selected = '1.14.0-beta.10';
  const feed = setup({ [pages + 'index.json']: { data: stableIndex() },
    [api + '1']: { data: [preview('1.14.0-beta.2'), preview('2.0.0-beta.1', { draft: true }), preview('2.0.0-rc.2'),
      preview('2.0.0-beta.2', { prerelease: false }), preview('2.0.0-beta.3', { published_at: null }), preview('2.0dev')], next: true },
    [api + '2']: { data: [preview(selected, { body: '## 下载哪个版本？\r\n…\r\n## [' + selected + ']\r\n### 新增' })] } });
  const release = await feed.check({ ...options, includeBeta: true, currentVersion: '1.14.0-beta.9' });
  assert.equal(release.version, selected);
  assert.equal(release.prerelease, true);
  assert.equal(release.downloadUrl, assetUrl(selected, 'MAW-lite-Windows-x64'));
  assert.equal(await feed.loadNotes(release), '## [' + selected + ']\r\n### 新增');
  assert.deepEqual(feed.calls.sort(), [pages + 'index.json', api + '1', api + '2'].sort());
  assert.equal(await feed.check({ ...options, includeBeta: true, currentVersion: '1.14.0' }), null);
});

test('GitHub beta fallback skips blank notes and keeps the public release link without packages', async () => {
  const empty = preview('1.14.0-beta.4', { body: '  ' });
  const feed = setup({ [pages + 'index.json']: { data: stableIndex() },
    [api + '1']: { data: [empty, preview('1.14.0-beta.3', { assets: [] })] } });
  const release = await feed.check({ ...options, includeBeta: true });
  assert.equal(release.version, '1.14.0-beta.3');
  assert.equal(release.downloadUrl, github + 'tag/v1.14.0-beta.3');
  assert.equal(await feed.loadNotes(release), '## Beta');
  const stable = setup({ [pages + 'index.json']: { data: stableIndex() }, [api + '1']: { data: [empty] } });
  assert.equal((await stable.check({ ...options, includeBeta: true })).version, version);
});

test('same-number final release supersedes installed or available beta', async () => {
  const feed = setup({ [pages + 'index.json']: { data: stableIndex('1.14.0') },
    [api + '1']: { data: [preview('1.14.0-beta.12')] } });
  const release = await feed.check({ ...options, currentVersion: '1.14.0-beta.12', includeBeta: true });
  assert.equal(release.version, '1.14.0');
  assert.equal(release.prerelease, false);
});

test('partial channel failure preserves confirmed updates, but cannot claim up to date', async () => {
  const index = pages + 'index.json';
  const wanted = { ...options, includeBeta: true };
  const betaVersion = '1.14.0-beta.1';
  const apiDown = setup({ [index]: { data: stableIndex() }, [api + '1']: { status: 403 } });
  assert.equal((await apiDown.check(wanted)).unavailableChannel, 'beta');
  await assert.rejects(apiDown.check({ ...wanted, currentVersion: version }), /HTTP 403/);

  const betaOnly = setup({ [index]: { status: 503 }, [api + '1']: { data: [preview(betaVersion)] } });
  const result = await betaOnly.check(wanted);
  assert.equal(result.version, betaVersion);
  assert.equal(result.unavailableChannel, 'stable');
  assert.equal(result.downloadUrl, assetUrl(betaVersion, 'MAW-lite-Windows-x64'));
  assert.deepEqual(betaOnly.calls, [index, api + '1']);

  const usableBetaIndex = { latest_stable: [version], beta_channel: { latest: {
    version: betaVersion, published_at: published, body: 'Beta notes',
    downloads: [{ platform: 'windows', arch: 'x64', variant: 'lite', size_bytes: 123,
      url: assetUrl(betaVersion, 'MAW-lite-Windows-x64') }],
  } } };
  const staticBetaOnly = setup({ [index]: { data: usableBetaIndex }, [api + '1']: { status: 503 } });
  assert.equal((await staticBetaOnly.check(wanted)).unavailableChannel, 'stable');
  const truncated = setup({ [index]: { data: stableIndex() }, [api + '1']: { data: [preview(betaVersion)], next: true },
    [api + '2']: { status: 500 } });
  const safe = await truncated.check(wanted);
  assert.equal(safe.version, version);
  assert.equal(safe.unavailableChannel, 'beta');
});

test('1.14.0 stays current on published feeds and an unpublished 1.14.1 draft is not offered', async () => {
  const installed = { ...options, currentVersion: '1.14.0' };
  const index = pages + 'index.json';
  const drafts = [preview('1.14.1', { draft: true, prerelease: false }),
    preview('1.14.1-beta.1', { draft: true }), preview('1.14.0-beta.12')];
  const feed = setup({ [index]: { data: stableIndex('1.14.0') }, [api + '1']: { data: drafts } });
  assert.equal(await feed.check(installed), null);
  assert.deepEqual(feed.calls, [index]);
  assert.equal(await feed.check({ ...installed, includeBeta: true }), null);
  const fallback = setup({ [index]: { status: 503 }, [api + '1']: { data: [...drafts, preview('1.14.0', { prerelease: false })] } });
  assert.equal(await fallback.check({ ...installed, includeBeta: true }), null);
  const incomplete = setup({ [index]: { data: stableIndex('1.14.0') }, [api + '1']: { status: 503 } });
  await assert.rejects(incomplete.check({ ...installed, includeBeta: true }), /HTTP 503/);
  const betaOnly = setup({ [index]: { status: 503 }, [api + '1']: { data: drafts } });
  await assert.rejects(betaOnly.check({ ...installed, includeBeta: true }), /No stable GitHub release/);
});

test('malformed beta metadata falls back to a complete GitHub response', async () => {
  const betaVersion = '1.14.0-beta.3';
  for (const data of [{ body: '  ' }, { downloads: [] }, { version: [betaVersion] }]) {
    const index = stableIndex();
    index.beta_channel = { latest: { version: betaVersion, published_at: published, body: '## Static',
      downloads: [{ platform: 'windows', arch: 'x64', variant: 'lite', size_bytes: 123,
        url: assetUrl(betaVersion, 'MAW-lite-Windows-x64') }], ...data } };
    const feed = setup({ [pages + 'index.json']: { data: index }, [api + '1']: { data: [preview(betaVersion)] } });
    const item = await feed.check({ ...options, includeBeta: true });
    assert.deepEqual(feed.calls, [pages + 'index.json', api + '1']);
    assert.equal(await feed.loadNotes(item), '## Beta');
  }
});

test('complete Pages beta channel avoids GitHub, including known empty beta', async () => {
  const index = stableIndex();
  const betaVersion = '1.14.0-beta.3';
  index.beta_channel = { latest: { version: betaVersion, published_at: published, body: '## Beta',
    downloads: [{ platform: 'windows', arch: 'x64', variant: 'lite', size_bytes: 123,
      url: assetUrl(betaVersion, 'MAW-lite-Windows-x64') }] } };
  const feed = setup({ [pages + 'index.json']: { data: index } });
  const result = await feed.check({ ...options, includeBeta: true });
  assert.equal(result.version, betaVersion);
  assert.equal(result.downloadUrl, assetUrl(betaVersion, 'MAW-lite-Windows-x64'));
  assert.equal(await feed.loadNotes(result), '## Beta');
  assert.deepEqual(feed.calls, [pages + 'index.json']);
  index.beta_channel.latest = null;
  assert.equal((await feed.check({ ...options, includeBeta: true })).version, version);
});

test('unavailable Pages falls back to published GitHub releases and their notes', async () => {
  const stable = preview(version, { prerelease: false, body: 'Stable notes' });
  const feed = setup({ [pages + 'index.json']: { status: 503 }, [api + '1']: { data: [stable] } });
  const result = await feed.check(options);
  assert.equal(result.version, version);
  assert.equal(result.pageUrl, result.githubUrl);
  assert.equal(await feed.loadNotes(result), 'Stable notes');
});

test('Pages failure shares one complete GitHub pagination for both channels', async () => {
  const feed = setup({});
  const calls = [];
  const stable = preview(version, { prerelease: false, body: 'Stable notes' });
  const getJson = async url => {
    calls.push(url);
    if (url === pages + 'index.json') throw new Error('offline');
    if (url === api + '1' && calls.filter(call => call === url).length === 1)
      return { data: [stable], next: true };
    if (url === api + '2') return { data: [preview('1.14.0-beta.2')], next: false };
    throw new Error('rate limited');
  };
  const result = await feed.check({ ...options, includeBeta: true, getJson });
  assert.equal(result.version, '1.14.0-beta.2');
  assert.deepEqual(calls, [pages + 'index.json', api + '1', api + '2']);
});

test('Pages failure succeeds with one GitHub request even if another would be rate limited', async () => {
  const feed = setup({});
  let requests = 0;
  const getJson = async url => {
    if (url === pages + 'index.json') throw new Error('offline');
    if (++requests > 1) throw new Error('rate limited');
    return { data: [preview(version, { prerelease: false }), preview('1.14.0-beta.1')], next: false };
  };
  assert.equal((await feed.check({ ...options, includeBeta: true, getJson })).version, '1.14.0-beta.1');
  assert.equal(requests, 1);
});

test('failed GitHub request can retry in a later check', async () => {
  const feed = setup({});
  let attempts = 0;
  const getJson = async url => {
    if (url === pages + 'index.json') throw new Error('offline');
    if (++attempts === 1) throw new Error('rate limited');
    return { data: [preview(version, { prerelease: false }), preview('1.14.0-beta.1')], next: false };
  };
  await assert.rejects(feed.check({ ...options, includeBeta: true, getJson }), /rate limited/);
  assert.equal((await feed.check({ ...options, includeBeta: true, getJson })).version, '1.14.0-beta.1');
  assert.equal(attempts, 2);
});

test('incomplete checks and mismatched notes are failures, not “up to date”; native transport can cancel', async () => {
  const feed = setup({ [pages + 'index.json']: { data: stableIndex() }, [api + '1']: { status: 403 },
    [pages + version + '/notes.json']: { data: { schema_version: 1, version: '0.0.1', body_markdown: 'wrong' } } });
  await assert.rejects(feed.check({ ...options, includeBeta: true, currentVersion: version }), /HTTP 403/);
  await assert.rejects(feed.loadNotes(await feed.check(options)), /Invalid release notes/);
  const native = { getJson: async () => ({ data: stableIndex(), next: false }) };
  assert.equal((await feed.check({ ...options, ...native })).version, version);
  const controller = new AbortController();
  const blocked = feed.check({ ...options, signal: controller.signal, getJson: () => new Promise(() => {}) });
  controller.abort();
  await assert.rejects(blocked, /cancelled/);
});
