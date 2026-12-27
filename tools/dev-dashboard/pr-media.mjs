// PR text is untrusted. The only outbound URLs are selected from the current
// GitHub PR snapshot and the specific GitHub attachment redirect below.
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import marked from './marked-15.0.12.min.js';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const attachmentPath = new RegExp('^/user-attachments/assets/(' + uuid + ')/?$', 'i');
const attachmentObject = new RegExp('^/[0-9]+/[0-9]+-(' + uuid + ')\\.[a-z0-9]+$', 'i');
const gitHubAssetStore = 'github-production-user-asset-6210df.s3.amazonaws.com';
const types = new Map([
  ['image/png', 'image'], ['image/jpeg', 'image'], ['image/gif', 'image'],
  ['image/webp', 'image'], ['image/avif', 'image'], ['video/mp4', 'video'],
  ['video/webm', 'video'], ['video/ogg', 'video'],
]);
const imageExt = /\.(?:png|jpe?g|gif|webp|avif)$/i;
const videoExt = /\.(?:mp4|webm|ogv)$/i;
const maxBytes = { image: 12 * 1024 ** 2, video: 100 * 1024 ** 2 };
const maxPerCard = 4;

function httpsUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\/[^\s\\]+$/i.test(value) || value.length > 4096) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
  } catch { return null; }
}

function prSource(href, repo) {
  const url = httpsUrl(href);
  if (!url) return null;
  url.hash = '';
  const attachment = url.hostname === 'github.com' && url.pathname.match(attachmentPath);
  if (attachment && !url.search) {
    const id = attachment[1].toLowerCase();
    return { url: 'https://github.com/user-attachments/assets/' + id, id, kind: 'attachment' };
  }
  // Legacy GitHub-hosted uploads, or a media file hosted in this PR's repository.
  const kind = imageExt.test(url.pathname) ? 'image' : videoExt.test(url.pathname) ? 'video' : null;
  if (!kind) return null;
  if (url.hostname === 'user-images.githubusercontent.com' && !url.search
      && /^\/[0-9]+\/[-\w.]+$/.test(url.pathname)) return { url: url.href, kind };
  const parts = url.pathname.split('/');
  if (!repo || parts.slice(1, 3).join('/').toLowerCase() !== repo) return null;
  if (parts.slice(3).some(part => !part || /%(?:0[0-9a-f]|1[0-9a-f]|2f|5c|7f)/i.test(part))) return null;
  if (url.hostname === 'raw.githubusercontent.com' && !url.search && parts.length >= 5) {
    return { url: url.href, kind };
  }
  if (url.hostname === 'github.com' && parts[3] === 'blob' && parts.length >= 6
      && (url.search === '' || url.search === '?raw=true')) {
    url.search = '';
    return { url: 'https://raw.githubusercontent.com/' + [...parts.slice(1, 3), ...parts.slice(4)].join('/'), original: url.href, kind };
  }
  return null;
}

export function scanPrMedia(pr) {
  if (typeof pr.body !== 'string' || !pr.body.trim()) return [];
  const prUrl = httpsUrl(pr.url);
  const repo = prUrl?.hostname === 'github.com'
    ? prUrl.pathname.match(/^\/([\w.-]+\/[\w.-]+)\/pull\/\d+\/?$/)?.[1]?.toLowerCase() : null;
  const found = new Map();
  try {
    marked.walkTokens(marked.lexer(pr.body, { gfm: true }), token => {
      if (token.type !== 'image' && token.type !== 'link') return;
      const src = prSource(token.href, repo);
      if (!src || (token.type === 'link' && src.kind === 'image')) return;
      const key = createHash('sha256').update(src.url).digest('hex');
      if (found.size >= maxPerCard && !found.has(key)) return;
      const previous = found.get(key);
      if (previous && (token.type !== 'image' || previous.kind === 'image')) return;
      const kind = src.kind === 'attachment' && token.type === 'image' ? 'image' : src.kind;
      const label = (token.type === 'image' ? token.text : '').replace(/\s+/g, ' ').trim().slice(0, 100);
      found.set(key, { ...src, key, kind, label });
    });
  } catch {
    // A malformed PR body must not block loading the board.
    return [];
  }
  return [...found.values()];
}

function attachmentRedirect(raw, source) {
  const target = httpsUrl(raw);
  if (!target || target.hostname !== gitHubAssetStore || target.hash
      || target.pathname.match(attachmentObject)?.[1]?.toLowerCase() !== source.id) return null;
  return target;
}

async function requestAsset(source, range, signal, fetchAsset) {
  const headers = { 'Accept-Encoding': 'identity' };
  if (range) headers.Range = range;
  const options = { headers, redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer', signal };
  let response = await fetchAsset(source.url, options);
  if (source.id && [301, 302, 303, 307, 308].includes(response.status)) {
    const target = attachmentRedirect(response.headers.get('location'), source);
    await response.body?.cancel();
    if (!target) return null;
    response = await fetchAsset(target.href, options);
  }
  return response;
}

/** Narrow same-origin media gateway; no caller-provided URLs or forwarded browser/gh credentials. */
export function createPrMedia({ fetchAsset = fetch } = {}) {
  let known = new Map();
  let requested = 0;
  let applied = 0;
  let inFlight = 0;
  return {
    beginRefresh() { return ++requested; },
    register(prs, refresh = ++requested) {
      const next = new Map();
      const decorated = prs.map(pr => ({
        ...pr,
        media: scanPrMedia(pr).map(({ id, url, original, key, kind, label }) => {
          next.set(key, { url, id });
          return { key, kind, label, url: original ?? url };
        }),
      }));
      if (refresh > applied) {
        known = next;
        applied = refresh;
      }
      return decorated;
    },
    async serve(req, res, key, probe) {
      const reject = (status) => { res.writeHead(status, { 'Cache-Control': 'no-store' }); res.end(); };
      if (req.headers['sec-fetch-site'] !== 'same-origin') return reject(403);
      const source = known.get(key);
      if (!source) return reject(404);
      const range = probe ? 'bytes=0-0' : req.headers.range;
      const bytes = typeof range === 'string' ? /^bytes=(\d{0,10})-(\d{0,10})$/.exec(range) : null;
      if (range !== undefined && (!bytes || !(bytes[1] || bytes[2])
          || (!bytes[1] && Number(bytes[2]) === 0)
          || (bytes[1] && bytes[2] && Number(bytes[1]) > Number(bytes[2])))) return reject(416);
      if (inFlight >= 12) return reject(429);
      inFlight++;
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      res.once('close', disconnect);
      const timeout = setTimeout(disconnect, probe ? 10_000 : 60_000);
      const { signal } = controller;
      let upstream;
      try {
        upstream = await requestAsset(source, range, signal, fetchAsset);
        const type = upstream?.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
        const kind = types.get(type);
        const dest = req.headers['sec-fetch-dest'];
        if (!kind || !upstream.body || ![200, 206].includes(upstream.status)
            || (!probe && (dest === 'image' || dest === 'video') && kind !== dest)
            || (upstream.headers.get('content-encoding') || 'identity').toLowerCase() !== 'identity') {
          return reject(415);
        }
        const lenText = upstream.headers.get('content-length');
        const length = lenText && /^\d{1,10}$/.test(lenText) ? Number(lenText) : NaN;
        const contentRange = upstream.headers.get('content-range');
        let total = length;
        if (bytes) {
          const interval = /^bytes (\d{1,10})-(\d{1,10})\/(\d{1,10})$/.exec(contentRange || '');
          if (upstream.status !== 206 || !interval) return reject(502);
          total = Number(interval[3]);
          const first = bytes[1] ? Number(bytes[1]) : Math.max(0, total - Number(bytes[2]));
          const last = bytes[1] && bytes[2] ? Math.min(Number(bytes[2]), total - 1) : total - 1;
          if (first > last || first !== Number(interval[1]) || last !== Number(interval[2])
              || last - first + 1 !== length) return reject(502);
        } else if (upstream.status !== 200) return reject(502);
        if (!Number.isFinite(total) || length <= 0 || total > maxBytes[kind]) return reject(413);
        const isolated = {
          'Cache-Control': 'no-store',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        };
        if (probe) {
          res.writeHead(200, { ...isolated, 'Content-Type': 'application/json; charset=utf-8' });
          return res.end(JSON.stringify({ kind }));
        }
        const headers = { ...isolated, 'Content-Type': type, 'Content-Length': length };
        if (upstream.status === 206) headers['Content-Range'] = contentRange;
        if (upstream.status === 206 || upstream.headers.get('accept-ranges') === 'bytes') headers['Accept-Ranges'] = 'bytes';
        res.writeHead(upstream.status, headers);
        let sent = 0;
        const limit = new Transform({
          transform(chunk, _, done) {
            sent += chunk.length;
            done(sent > length ? new Error('invalid upstream length') : null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(upstream.body), limit, res, { signal });
      } catch {
        if (!res.headersSent && !res.destroyed) reject(signal.aborted ? 504 : 502);
        else if (!res.writableEnded) res.destroy();
      } finally {
        if (upstream?.body && !upstream.body.locked) await upstream.body.cancel().catch(() => {});
        clearTimeout(timeout);
        res.off('close', disconnect);
        inFlight--;
      }
    },
  };
}
