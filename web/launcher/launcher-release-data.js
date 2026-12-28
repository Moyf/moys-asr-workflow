// Read-only update feeds. Only the release UI may offer to open a URL; this module never installs a file.
(() => {
  const repo = 'Moyf/moys-asr-workflow';
  const pages = 'https://moyf.github.io/moys-asr-workflow/releases/';
  const github = 'https://github.com/' + repo + '/releases/';
  const api = 'https://api.github.com/repos/' + repo + '/releases';
  const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
  const beta = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-beta\.(?:0|[1-9]\d*))$/;
  const platformNames = {
    windows: { arch: 'x64', label: 'Windows-x64', ext: 'zip' },
    macos: { arch: 'arm64', label: 'macOS-arm64', ext: 'zip' },
    linux: { arch: 'x64', label: 'Linux-x86_64', ext: 'AppImage' },
  };

  function versionParts(value) {
    const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(value);
    if (!match || match[4]?.split('.').some(x => /^0\d+$/.test(x))) throw new Error('Invalid release version');
    return { core: match.slice(1, 4), pre: match[4]?.split('.') };
  }

  // Compare decimal strings without losing precision. Numeric prerelease identifiers sort before text.
  function compareIdentifier(a, b) {
    const an = /^\d+$/.test(a), bn = /^\d+$/.test(b);
    if (an !== bn) return an ? -1 : 1;
    if (an && a.length !== b.length) return a.length - b.length;
    return a === b ? 0 : a > b ? 1 : -1;
  }

  function compareVersions(av, bv) {
    const a = versionParts(av), b = versionParts(bv);
    for (let i = 0; i < 3; i++) {
      const difference = compareIdentifier(a.core[i], b.core[i]);
      if (difference) return difference;
    }
    if (!a.pre || !b.pre) return Number(!a.pre) - Number(!b.pre);
    for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
      const difference = compareIdentifier(a.pre[i], b.pre[i]);
      if (difference) return difference;
    }
    return a.pre.length - b.pre.length;
  }

  async function fetchJson(url, { signal }) {
    const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    if (!response.ok) {
      const error = new Error('Release service returned HTTP ' + response.status);
      if (url.startsWith(api) && [403, 429].includes(response.status) && response.headers.get('X-RateLimit-Remaining') === '0')
        error.code = 'github_rate_limit';
      else error.code = url.startsWith(api) ? 'github_unavailable' : 'pages_unavailable';
      throw error;
    }
    return { data: await response.json(), next: /;\s*rel="next"/.test(response.headers.get('Link') || '') };
  }

  async function withTimeout(parent, action) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (parent?.aborted) throw new Error('Update check cancelled');
    parent?.addEventListener('abort', abort, { once: true });
    // A native bridge promise cannot cancel its underlying call; still stop waiting immediately.
    const cancelled = new Promise((_, reject) => controller.signal.addEventListener('abort',
      () => reject(new Error('Update check cancelled or timed out')), { once: true }));
    const timer = setTimeout(abort, 15000);
    try { return await Promise.race([action(controller.signal), cancelled]); }
    finally { clearTimeout(timer); parent?.removeEventListener('abort', abort); abort(); }
  }

  function release(version, prerelease, publishedAt) {
    const githubUrl = github + 'tag/v' + version;
    const pageUrl = prerelease ? githubUrl : pages + version + '/';
    return { version, prerelease, publishedAt, githubUrl, pageUrl, downloadUrl: pageUrl,
      notesUrl: prerelease ? null : pageUrl + 'notes.json', notesMarkdown: null };
  }

  // Matching is deliberately exact: never substitute a full package for Lite or the wrong CPU.
  function packageName(options, version, legacy) {
    const platform = platformNames[options.platform];
    if (!platform || platform.arch !== options.arch || !['full', 'lite'].includes(options.variant)) return null;
    if (options.platform === 'linux' && options.variant !== 'full') return null;
    const prefix = legacy ? (options.variant === 'full' ? 'MAWxFF' : 'MAW') : (options.variant === 'full' ? 'MAW' : 'MAW-lite');
    return prefix + '-' + platform.label + '-v' + version + '.' + platform.ext;
  }

  function download(version, options, assets, fromGithub) {
    const base = github + 'download/v' + version + '/';
    const platform = platformNames[options.platform];
    if (!platform || platform.arch !== options.arch || !Array.isArray(assets)) return null;
    const legacyName = 'MAWxFF-' + platform.label + '-v' + version + '.zip';
    const records = fromGithub ? assets.filter(a => a?.state === 'uploaded' && a.size > 0
      && a.browser_download_url === base + a.name).map(a => a.browser_download_url)
      : assets.filter(a => a?.platform === options.platform && a.arch === options.arch && a.size_bytes > 0);
    const legacy = fromGithub ? records.includes(base + legacyName) : records.some(a => a.url === base + legacyName);
    const name = packageName(options, version, legacy);
    const url = base + name;
    return name && (fromGithub ? records.includes(url) : records.some(a => a.variant === options.variant && a.url === url)) ? url : null;
  }

  function stableRelease(data, options) {
    if (data?.schema_version !== 1 || typeof data.latest_stable !== 'string' || !stable.test(data.latest_stable) || !Array.isArray(data.releases))
      throw new Error('Invalid stable release index');
    const item = data.releases.find(r => r?.version === data.latest_stable);
    if (!item) throw new Error('Missing latest stable release');
    const result = release(item.version, false, item.published_at || item.date);
    result.downloadUrl = download(result.version, options, item.downloads, false) || result.pageUrl;
    return result;
  }

  function staticBeta(data, options) {
    if (!data?.beta_channel || !Object.hasOwn(data.beta_channel, 'latest')) throw new Error('Missing beta channel');
    const item = data.beta_channel.latest;
    if (item === null) return null;
    if (!item || typeof item.version !== 'string' || !beta.test('v' + item.version) || typeof item.published_at !== 'string'
        || !Number.isFinite(Date.parse(item.published_at)) || typeof item.body !== 'string' || !item.body.trim()
        || !Array.isArray(item.downloads) || !item.downloads.length
        || item.downloads.some(asset => !asset || !platformNames[asset.platform] || !['full', 'lite'].includes(asset.variant)
          || asset.arch !== platformNames[asset.platform].arch || !Number.isSafeInteger(asset.size_bytes) || asset.size_bytes <= 0
          || typeof asset.url !== 'string' || !asset.url.startsWith(github + 'download/v' + item.version + '/')))
      throw new Error('Invalid beta channel');
    const result = release(item.version, true, item.published_at);
    const heading = item.body.indexOf('\n## [' + item.version + ']');
    result.notesMarkdown = heading >= 0 && item.body.startsWith('## 下载哪个版本？') ? item.body.slice(heading + 1) : item.body;
    result.downloadUrl = download(item.version, options, item.downloads, false) || result.githubUrl;
    return result;
  }

  async function githubReleases(options, signal) {
    const releases = [];
    for (let page = 1; page <= 10; page++) {
      const { data, next } = await (options.getJson || fetchJson)(api + '?per_page=100&page=' + page, { signal });
      if (!Array.isArray(data)) throw new Error('Invalid GitHub release list');
      releases.push(...data);
      if (!next) return releases;
    }
    throw new Error('Incomplete GitHub release list');
  }

  function latestStableGithub(releases, options) {
    let best = null;
    for (const item of releases) {
      const version = typeof item?.tag_name === 'string' && item.tag_name.startsWith('v') ? item.tag_name.slice(1) : '';
      if (item?.draft !== false || item.prerelease !== false || !item.published_at || !stable.test(version)) continue;
      if (best && compareVersions(version, best.version) <= 0) continue;
      best = release(version, false, item.published_at);
      best.pageUrl = best.githubUrl;
      best.notesMarkdown = typeof item.body === 'string' ? item.body : '';
      best.downloadUrl = download(version, options, item.assets, true) || best.githubUrl;
    }
    if (!best) throw new Error('No stable GitHub release');
    return best;
  }

  function latestBeta(releases, options) {
    let best = null;
    for (const item of releases) {
      if (item?.draft !== false || item.prerelease !== true || !item.published_at || typeof item.tag_name !== 'string') continue;
      const version = beta.exec(item.tag_name)?.[1];
      if (!version || (best && compareVersions(version, best.version) <= 0)) continue;
      if (typeof item.body !== 'string' || !item.body.trim()) continue;
      best = release(version, true, item.published_at);
      // The publisher prepends a download/install guide to GitHub notes. The preview should start at the changelog.
      const body = item.body;
      const heading = body.indexOf('\n## [' + version + ']');
      best.notesMarkdown = heading >= 0 && body.startsWith('## 下载哪个版本？') ? body.slice(heading + 1) : body;
      best.downloadUrl = download(version, options, item.assets, true) || best.githubUrl;
    }
    return best;
  }

  async function check(options) {
    versionParts(options.currentVersion);
    // Prefer both static channels. Missing channels independently fall back to
    // one shared, fully paginated GitHub request.
    const pagesIndex = withTimeout(options.signal, async signal =>
      (await (options.getJson || fetchJson)(pages + 'index.json', { signal })).data);
    let githubPromise;
    const getGithub = () => githubPromise ||= withTimeout(options.signal, signal => githubReleases(options, signal));
    const official = pagesIndex.then(data => stableRelease(data, options))
      .catch(async () => latestStableGithub(await getGithub(), options));
    const feeds = [official];
    if (options.includeBeta === true) {
      feeds.push(pagesIndex.then(data => staticBeta(data, options))
        .catch(async () => latestBeta(await getGithub(), options)));
    }
    const results = await Promise.allSettled(feeds);
    if (options.signal?.aborted) throw new Error('Update check cancelled');
    let newest = null;
    for (const result of results) {
      if (result.status !== 'fulfilled' || !result.value) continue;
      if (compareVersions(result.value.version, newest?.version || options.currentVersion) > 0) newest = result.value;
    }
    const failed = results.find(result => result.status === 'rejected');
    if (failed && !newest) throw failed.reason;
    if (failed) newest.unavailableChannel = results[0] === failed ? 'stable' : 'beta';
    return newest;
  }

  async function loadNotes(item, { signal, getJson = fetchJson } = {}) {
    if (!item.prerelease && stable.test(item.version) && typeof item.notesMarkdown === 'string' && item.notesMarkdown.trim())
      return item.notesMarkdown;
    if (item.prerelease && beta.test('v' + item.version)) {
      if (typeof item.notesMarkdown !== 'string' || !item.notesMarkdown.trim()) throw new Error('No beta release notes');
      return item.notesMarkdown;
    }
    if (item.prerelease || !stable.test(item.version)) throw new Error('Invalid notes version');
    return withTimeout(signal, async activeSignal => {
      const { data } = await getJson(pages + item.version + '/notes.json', { signal: activeSignal });
      if (data?.schema_version !== 1 || data.version !== item.version || typeof data.body_markdown !== 'string' || !data.body_markdown.trim())
        throw new Error('Invalid release notes');
      return data.body_markdown;
    });
  }

  window.MAWReleaseData = { check, loadNotes };
})();
