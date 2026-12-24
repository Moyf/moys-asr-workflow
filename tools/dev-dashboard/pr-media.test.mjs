import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createPrMedia, scanPrMedia } from './pr-media.mjs';
import { handleRequest } from './serve.mjs';

const id = '11111111-2222-3333-4444-555555555555';
const imageId = '66666666-7777-8888-9999-aaaaaaaaaaaa';
const attachment = 'https://github.com/user-attachments/assets/' + id;
const image = 'https://github.com/user-attachments/assets/' + imageId;
const object = 'https://github-production-user-asset-6210df.s3.amazonaws.com/1234/1234567-' + id + '.mp4?X-Amz-Signature=mock';
const pr = body => ({ url: 'https://github.com/test/repo/pull/42', number: 42, body });
const sameOrigin = { 'Sec-Fetch-Site': 'same-origin' };

test('scan PR Markdown for UUID uploads, repository raw images and legacy uploads in order', () => {
  const media = scanPrMedia(pr([
    '## 合并前检查', '', '> ![中文说明][photo]', '', attachment,
    '', '![同一张](' + image + '#focus)', '',
    '[photo]: ' + image, '',
    '![原仓库图](https://github.com/test/repo/blob/main/docs/tool.png?raw=true)',
    '', '![旧图](https://user-images.githubusercontent.com/123/asset-abc.jpg)', '',
    '![超过上限](https://raw.githubusercontent.com/test/repo/main/other.png)',
  ].join('\n')));
  assert.deepEqual(media.map(({ kind, label, url }) => [kind, label, url]), [
    ['image', '中文说明', image], ['attachment', '', attachment],
    ['image', '原仓库图', 'https://raw.githubusercontent.com/test/repo/main/docs/tool.png'],
    ['image', '旧图', 'https://user-images.githubusercontent.com/123/asset-abc.jpg'],
  ]);
  assert.equal(new Set(media.map(item => item.key)).size, 4);
});

test('never interprets code, raw HTML, trackers, private file paths or URL lookalikes as media', () => {
  const payload = [
    '<img src="' + attachment + '">',
    '<video src="' + attachment + '"></video>',
    '<iframe src="' + attachment + '"></iframe>',
    String.fromCharCode(96) + attachment + String.fromCharCode(96),
    '    ![code](' + attachment + ')',
    '![tracker](https://example.test/onboarding.png)',
    '![tracking](https://github.com.example.test/user-attachments/assets/' + id + ')',
    '![credentials](https://x:y@github.com/user-attachments/assets/' + id + ')',
    '![port](https://github.com:8080/user-attachments/assets/' + id + ')',
    '![query](' + attachment + '?capture=123)',
    '![http](http://github.com/user-attachments/assets/' + id + ')',
    '![SVG](https://raw.githubusercontent.com/test/repo/main/untrusted.svg)',
    '![foreign](https://raw.githubusercontent.com/another/repo/main/picture.png)',
    '![escape](https://raw.githubusercontent.com/test/repo/../../some/repo/main/picture.png)',
    '![encode](https://raw.githubusercontent.com/test/repo/main%2fsome/image.png)',
    '![untrusted](data:image/png;utf8,unsafe)',
    'https://github.com/test/repo/pull/46',
  ].join('\n\n');
  assert.deepEqual(scanPrMedia(pr(payload)), []);
  assert.deepEqual(scanPrMedia(pr(null)), []);
});

async function startFixture(t, mediaFetch) {
  let dashboardPrs = [pr(attachment)];
  const requests = [];
  const prMedia = createPrMedia({ fetchAsset: async (url, options) => {
    requests.push({ url, ...options });
    return mediaFetch(url, options);
  } });
  const server = createServer((req, res) => handleRequest(req, res, {
    port: server.address().port, prMedia,
    fetchOpenPullRequests: async () => dashboardPrs,
  }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const list = await (await fetch(base + '/api/prs')).json();
  return {
    url: base + '/api/pr-media/' + list[0].media[0].key, base, requests, prMedia,
    async replace(body) {
      dashboardPrs = [pr(body)];
      return await (await fetch(base + '/api/prs')).json();
    },
  };
}

function response206(bytes, { type = 'video/mp4', from = 0, total = bytes.length, ...headers } = {}) {
  return new Response(bytes, { status: 206, headers: {
    'Content-Type': type, 'Content-Length': String(bytes.length),
    'Content-Range': 'bytes ' + from + '-' + (from + bytes.length - 1) + '/' + total,
    ...headers,
  } });
}

test('only current ids and same-origin requests are admitted; range and auth stay scoped', async t => {
  const fixture = await startFixture(t, (url, { headers }) => {
    if (url === attachment) return new Response(null, { status: 302, headers: { location: object } });
    if (headers.Range === 'bytes=0-0') return response206(Uint8Array.of(1), { total: 4 });
    return response206(Uint8Array.of(2, 3), { from: 1, total: 4, 'Set-Cookie': 'do-not-forward=1' });
  });
  assert.equal((await fetch(fixture.url, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await fetch(fixture.base + '/api/pr-media/' + '9'.repeat(64), { headers: sameOrigin })).status, 404);
  assert.equal((await fetch(fixture.url, { headers: { ...sameOrigin, Range: 'bytes=1-2,4-5' } })).status, 416);
  assert.equal((await fetch(fixture.url + '?url=http://127.0.0.1:80', { headers: sameOrigin })).status, 400);
  assert.equal(fixture.requests.length, 0);
  const meta = await fetch(fixture.url + '/kind', { headers: sameOrigin });
  assert.equal(meta.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await meta.json(), { kind: 'video' });
  const response = await fetch(fixture.url, { headers: {
    ...sameOrigin, Cookie: 'local=1', Authorization: 'secret', Referer: 'http://127.0.0.1/test', Range: 'bytes=1-2',
  } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('content-range'), 'bytes 1-2/4');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [2, 3]);
  assert.deepEqual(fixture.requests.map(({ url }) => url), [attachment, object, attachment, object]);
  for (const { headers, credentials, referrerPolicy, redirect } of fixture.requests) {
    assert.deepEqual(Object.keys(headers).sort(), ['Accept-Encoding', 'Range']);
    assert.equal(credentials, 'omit');
    assert.equal(referrerPolicy, 'no-referrer');
    assert.equal(redirect, 'manual');
  }
  assert.deepEqual((await fixture.replace(''))[0].media, []);
  assert.equal((await fetch(fixture.url, { headers: sameOrigin })).status, 404);
});

test('older concurrent PR results cannot revive revoked ids; a blob link keeps its GitHub page for fallback', async t => {
  const fixture = await startFixture(t, () => { throw new Error('must not fetch an evicted id'); });
  const older = fixture.prMedia.beginRefresh();
  const newer = fixture.prMedia.beginRefresh();
  const result = fixture.prMedia.register([pr('![private](https://github.com/test/repo/blob/main/test.png?raw=true)')], newer);
  assert.equal(result[0].media[0].url, 'https://github.com/test/repo/blob/main/test.png');
  fixture.prMedia.register([pr(attachment)], older);
  assert.equal((await fetch(fixture.url, { headers: sameOrigin })).status, 404);
  assert.equal(fixture.requests.length, 0);
});

test('redirects, bad media, oversized content and malformed Content-Range are rejected', async t => {
  let scenario = 'host';
  const fixture = await startFixture(t, url => {
    if (url === attachment && !['badType', 'big', 'badRange', 'wrongOffset', 'rangeIgnored'].includes(scenario)) {
      const location = scenario === 'host' ? object.replace('.s3.amazonaws.com', '.example.test')
        : scenario === 'port' ? object.replace('.s3.amazonaws.com', '.s3.amazonaws.com:8443')
          : scenario === 'wrong-id' ? object.replace(id, imageId) : object;
      return new Response(null, { status: 302, headers: { location } });
    }
    if (scenario === 'second-hop') return new Response(null, { status: 302, headers: { location: 'http://localhost:7000' } });
    if (scenario === 'badType') return response206(Uint8Array.of(1), { type: 'image/svg+xml' });
    if (scenario === 'big') return response206(Uint8Array.of(1), { total: 190_000_000 });
    if (scenario === 'wrongOffset') return response206(Uint8Array.of(1), { from: 3, total: 4 });
    if (scenario === 'rangeIgnored') return new Response(Uint8Array.of(1), { headers: { 'Content-Type': 'video/mp4', 'Content-Length': '1' } });
    return response206(Uint8Array.of(1), { 'Content-Range': 'bytes 0-11/1' });
  });
  for (const [name, count] of [['host', 1], ['port', 1], ['wrong-id', 1], ['second-hop', 2], ['badType', 1], ['big', 1], ['badRange', 1], ['wrongOffset', 1], ['rangeIgnored', 1]]) {
    scenario = name;
    const before = fixture.requests.length;
    assert.equal((await fetch(fixture.url + '/kind', { headers: sameOrigin })).ok, false, name);
    assert.equal(fixture.requests.length - before, count, name);
    assert.notEqual(fixture.requests.at(-1).url, 'http://localhost:7000', name);
  }
});
