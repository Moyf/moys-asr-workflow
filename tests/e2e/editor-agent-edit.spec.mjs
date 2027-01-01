import { expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { createUtilsModule as createProjectTracks } from '../../web/shared/utils/project-tracks.js';
import {
  cleanupTempDir, closeSettingsPanels, disableOnboarding, findFreePort, generateWav,
  generateWaveformPayload, getMainTrack, makeTempDir, openSettingsPage, PYTHON_RUNNER, startServer,
} from './helpers.mjs';

// The real pairing UI and network both carry ephemeral secrets. Never record them,
// even on failure. Use the production entry, not the instrumented editor fixture.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });
const model = createProjectTracks();
const token = () => randomBytes(32).toString('base64url');
const ref = (segment_id, track_id = 'main') => ({ track_id, segment_id });
const replace = (id, text, target = ref(id)) => ({ id, action: 'replace_text', target, text });
const cue = (page, i) => page.locator(`.cue[data-idx="${i}"] .text`);
const review = page => page.locator('dialog.air-dialog:not(.air-confirm)');
const segments = [
  { id: 'first', start: 100, end: 900, text: '第一句' },
  { id: 'second', start: 1000, end: 1800, text: '第二句' },
  { id: 'words', start: 2000, end: 3500, text: '甲乙丙', items: [
    { text: '甲', start: 2000, end: 2500 }, { text: '乙', start: 2500, end: 3000 },
    { text: '丙', start: 3000, end: 3500 },
  ] },
  { id: 'paint', start: 4000, end: 4900, text: '颜色示例' },
  { id: 'picture', start: 5000, end: 5900, text: '贴纸示例' },
];

let server, directory, projectPath, approval;

async function makeStickerLibrary(page, name, size, color) {
  const root = join(directory, name);
  mkdirSync(root);
  const png = await page.evaluate(({ size, color }) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, size, size);
    return canvas.toDataURL('image/png').split(',')[1];
  }, { size, color });
  writeFileSync(join(root, 'sample.png'), Buffer.from(png, 'base64'));
  return root;
}

async function openEditor(page, {
  bilingual = false, linked = false, firstId = 'first', waveform = false, overlayId, marker,
} = {}) {
  directory = makeTempDir('agent-edit');
  approval = token();
  const media = generateWav(join(directory, 'synthetic.wav'), 7);
  const stickers = await makeStickerLibrary(page, 'stickers', 24, 'black');
  const project = model.makeProject(segments, {
    projectFields: { media: 'synthetic.wav', sticker_root: stickers },
  });
  if (waveform) project.waveform = generateWaveformPayload(7000);
  if (marker) project.markers = { schema: 'moy.asr.markers.v1', items: [marker] };
  getMainTrack(project).segments[0].id = firstId;
  if (overlayId) {
    project.tracks.push({ id: overlayId, role: 'overlay', name: '叠加字幕', enabled: true,
      segments: [{ id: 'aux', start: 6000, end: 6700, text: '未选中的叠加字幕' }] });
    expect(model.validateTracksProject(project).errors).toEqual([]);
  }
  if (bilingual || linked) {
    project.tracks.push({ id: 'fr', role: 'secondary', name: 'Translation', enabled: linked,
      preview_visible: linked, segments: [{ id: 'translated', start: 100, end: 900, text: linked ? '第一句' : 'Bonjour' }] });
    project.bilingual = { active_track_id: 'fr', display_mode: linked ? 'both' : 'main' };
    if (linked) project.bindings.push({ id: 'pair', source: ref(firstId), target: ref('translated', 'fr'),
      start_offset_ms: 0, end_offset_ms: 0 });
  }
  projectPath = join(directory, 'synthetic.mosp');
  writeFileSync(projectPath, JSON.stringify(project));
  // startServer binds a real writable project. Match startBlankServer's isolated
  // AI settings and explicitly bypass MAW_E2E_EDITOR_FIXTURE from global setup.
  const isolated = Object.fromEntries(Object.keys(process.env)
    .filter(key => /^(MAW_POSTPROCESS_|DASHSCOPE_API_KEY$|MAW_E2E_EDITOR_FIXTURE$)/i.test(key))
    .map(key => [key, undefined]));
  const envFile = join(directory, 'fixture.env');
  writeFileSync(envFile, '');
  server = await startServer(projectPath, media, await findFreePort(), {
    // Probe the lightweight instance endpoint before loading the full editor in Chromium.
    entrypoint: 'server-editor/serve.py', readinessPath: '/api/startup-status',
    env: { ...isolated, MAW_EDITOR_AGENT_APPROVAL: approval, MAW_ENV_FILE: envFile },
  });
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false, aiEnabled: false }));
    // Use Chromium's real download fallback for MOSP and SRT.
    window.showSaveFilePicker = undefined;
  });
  await page.goto(server.url);
  await expect(linked ? page.locator('.multi-cue-column.main[data-main-idx="0"] .text') : cue(page, 0)).toHaveText('第一句');
  await expect.poll(() => page.locator('#player').evaluate(el => el.duration)).toBeCloseTo(7, 1);
}

test.afterEach(async ({ page }) => {
  await page.evaluate(() => {
    for (const field of document.querySelectorAll('#agent-bridge-approval, #agent-bridge-pairing')) field.value = '';
  }).catch(() => {});
  try { await server?.stop(); } finally {
    cleanupTempDir(directory);
    server = directory = approval = null;
  }
});

async function manager(page) {
  await page.locator('#command-palette-open').click();
  await page.locator('#command-palette-query').fill('agent.read-only');
  await page.getByRole('option', { name: /外部 Agent|External agent/i }).click();
  await expect(page.locator('#agent-bridge-dialog')).toBeVisible();
}

async function pair(page, permissions = [], { scope = 'tracks', secondary = false, keepPairingField = false } = {}) {
  await manager(page);
  if (await page.locator('#agent-bridge-grant').isVisible()) {
    await page.locator('#agent-bridge-revoke').click();
    await expect(page.locator('#agent-bridge-status')).toHaveText('服务端已确认撤销。');
  }
  await expect(page.locator('.agent-bridge-permissions input:checked')).toHaveCount(0);
  await expect(page.locator('#agent-bridge-secondary')).not.toBeChecked();
  if (secondary) await page.locator('#agent-bridge-secondary').check();
  for (const permission of permissions) {
    await page.locator(`.agent-bridge-permissions input[value="${permission}"]`).check();
  }
  const scopeControl = page.locator('#agent-bridge-scope');
  // Write access starts at the fixed selection, even without a selected cue.
  if (permissions.length) await expect(scopeControl).toHaveValue('selection');
  await scopeControl.selectOption(scope);
  await page.locator('#agent-bridge-approval').fill(approval);
  await page.locator('#agent-bridge-form button[type="submit"]').click();
  const pairing = page.locator('#agent-bridge-pairing');
  await expect(pairing).toBeVisible();
  await expect(page.locator('#agent-bridge-grant-summary')).toContainText(
    scope === 'selection' ? '授权时固定的选区' : '授权轨道的全部字幕');
  const { windowId, credential } = await pairing.evaluate((field, keep) => {
    const value = JSON.parse(field.value);
    if (!keep) field.value = '';
    return value;
  }, keepPairingField);
  await page.locator('#agent-bridge-close').click();

  // As in editor-agent-bridge.spec.mjs, send the bearer only to our loopback
  // server, never via a page, Playwright request context or a URL from the UI.
  async function send(command, payload, { requestId = token(), secondaryTrackId, status = 200, readDenied = false } = {}) {
    const body = JSON.stringify({ windowId, requestId, command, secondaryTrackId, payload });
    const response = await new Promise((resolve, reject) => {
      const client = httpRequest(server.url + 'api/agent-bridge/agent/request', {
        method: 'POST', signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
          Authorization: `Bearer ${credential}` },
      }, resolve);
      client.on('error', reject);
      client.end(body);
    });
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    expect(response.statusCode, command).toBe(status);
    const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (status !== 200) {
      expect(reply).toEqual({ ok: false, code: `http_${status}`, error: status === 403 ? 'forbidden' : 'invalid_request' });
      return;
    }
    if (readDenied) {
      expect(reply).toEqual({ ok: false, error: 'editor_could_not_read', command, requestId, windowId,
        deliveryId: expect.any(String) });
      return;
    }
    expect(reply).toMatchObject({ ok: true, command, requestId, windowId, deliveryId: expect.any(String) });
    return reply.result;
  }
  return {
    send,
    async context(secondaryTrackId) {
      const result = await send('editor.context', {}, { secondaryTrackId });
      expect(result).toMatchObject({ status: 'ready', snapshotId: expect.any(String) });
      return result;
    },
    propose: ({ snapshotId }, operations, options) => send('editor.propose', { snapshotId, operations }, options),
    result: ({ batchId }) => send('editor.result', { batchId }),
  };
}

async function directMode(page) {
  await openSettingsPage(page, 'ai');
  await expect(page.locator('#ai-feature-toggle')).not.toBeChecked();
  await page.locator('#agent-bridge-review-external').uncheck();
  await expect(page.locator('#agent-bridge-review-internal')).toBeChecked();
  await closeSettingsPanels(page);
}

async function download(page, selector) {
  const ready = page.waitForEvent('download');
  await page.locator(selector).click();
  const file = await ready;
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '');
}

async function exported(page) {
  return JSON.parse(await download(page, '#download-json'));
}

async function later(page) {
  await review(page).getByRole('button', { name: '稍后查看' }).click();
  await expect(page.locator('.air-entry')).toBeVisible();
  await expect(page.locator('.main-toolbar .toolbar-utility-group > .air-entry')).toBeVisible();
}

async function apply(page) {
  await review(page).locator('.air-primary').click();
  await expect(review(page)).toBeHidden();
}

test('selection scope freezes both legacy reads and write targets at pairing', async ({ page }) => {
  await openEditor(page);
  await directMode(page);
  await cue(page, 0).click();
  const agent = await pair(page, ['replace_text'], { scope: 'selection' });
  await cue(page, 1).click();
  await expect(page.locator('.cue[data-idx="1"]')).toHaveClass(/selected/);
  const context = await agent.context();
  const selection = { refs: [ref('first')], current: ref('first') };
  expect(context.selection).toEqual(selection);
  expect(context.tracks).toEqual([{ id: 'main', role: 'main', segments: [expect.objectContaining(segments[0])] }]);
  expect(context.assets).toEqual([]);
  expect(await agent.send('editor.snapshot')).toEqual({
    tracks: [{ id: 'main', role: 'main', segments: [segments[0]] }], selection,
  });
  expect(await agent.send('editor.probe')).toEqual({ selectionCount: 1 });
  const batch = await agent.propose(context, [replace('second', '越界'), replace('first', '已授权')]);
  expect(batch).toMatchObject({ status: 'applied', results: [
    { id: 'second', status: 'skipped', reason: 'not_authorized' }, { id: 'first', status: 'applied' },
  ] });
  expect(await agent.result(batch)).toEqual(batch);
  await expect(cue(page, 0)).toHaveText('已授权');
  await expect(cue(page, 1)).toHaveText('第二句');
  await expect(review(page)).toHaveCount(0);
  for (const [key, text] of [['Control+z', '第一句'], ['Control+y', '已授权']]) {
    await page.keyboard.press(key);
    await expect(cue(page, 0)).toHaveText(text);
    const current = await agent.context();
    expect(current.selection).toEqual(selection);
    expect(current.tracks).toEqual([{ id: 'main', role: 'main',
      segments: [expect.objectContaining({ ...segments[0], text })] }]);
  }
});

async function sendProofreadingTask(page, index) {
  const dialog = page.locator('#agent-bridge-task-dialog');
  await cue(page, index).click({ button: 'right' });
  await page.locator('#ctxmenu').getByText(/交给外部 AI/).click();
  await expect(dialog).toBeVisible();
  await dialog.locator('#agent-bridge-prompt').fill('校对');
  await dialog.locator('button[type="submit"]').click();
  return dialog;
}

test('MCP stdio links one authorized selection, reviews a claimed task and respects revocation', async ({ page }, info) => {
  await openEditor(page);
  const client = spawn(PYTHON_RUNNER.command,
    [...PYTHON_RUNNER.prefixArgs, 'maw_gui.py', '--mcp', '--port', new URL(server.url).port],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = once(client, 'close');
  const lines = createInterface({ input: client.stdout })[Symbol.asyncIterator]();
  let sequence = 0;
  const send = message => client.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  async function request(method, params) {
    const id = ++sequence;
    send({ id, method, params });
    const { value } = await lines.next();
    expect(typeof value).toBe('string');
    expect(value.includes(approval) || /maw-agent-|"(?:windowId|credential|windowSecret)"/.test(value)).toBe(false);
    const reply = JSON.parse(value);
    expect(reply.id).toBe(id);
    expect(reply.error).toBeUndefined();
    return reply.result;
  }
  async function call(name, args = {}, isError = false) {
    const reply = await request('tools/call', { name, arguments: args });
    expect(reply.isError).toBe(isError);
    expect(JSON.parse(reply.content[0].text)).toEqual(reply.structuredContent);
    return reply.structuredContent;
  }
  try {
    await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
    send({ method: 'notifications/initialized' });
    expect((await request('tools/list', {})).tools.map(tool => tool.name))
      .toEqual(['get_context', 'get_task', 'propose', 'get_result']);
    const link = await call('get_context', {}, true);
    expect(link.reason).toBe('pairing_required');
    await cue(page, 0).click();
    await pair(page, ['replace_text'], { scope: 'selection' });
    await manager(page);
    const field = page.locator('#agent-bridge-mcp-code');
    const status = page.locator('#agent-bridge-mcp-status');
    await expect(page.locator('#agent-bridge-status')).toHaveText('已授权此窗口。');
    await expect(status).toBeEmpty();
    await field.fill('expired');
    await page.locator('#agent-bridge-mcp-link').click();
    await expect(status).toContainText('连接码无效');
    expect((await call('get_task', {}, true)).code === link.code).toBe(true);
    await field.fill(link.code.toLowerCase());
    await field.press('Enter');
    await expect(status).toContainText('MCP 已连接');
    await expect(field).toBeDisabled();
    await expect(field).toBeHidden();
    await expect(page.locator('#agent-bridge-client')).toContainText('自报） · test');
    await expect(page.locator('#agent-bridge-form')).toBeHidden();
    await expect(page.locator('#agent-bridge-grant-summary')).toContainText('固定的选区 (1)');
    await expect(page.locator('#agent-bridge-timer')).toHaveText(/授权剩余 \d+:\d\d/);
    await expect(page.locator('#agent-bridge-pairing')).toBeHidden();
    await page.locator('#agent-bridge-dialog').screenshot({ path: info.outputPath('connected.png') });
    expect(await page.locator('.agent-bridge-details').evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
    await page.locator('#agent-bridge-renew').click();
    await expect(page.locator('#agent-bridge-scope')).toHaveValue('selection');
    await expect(page.locator('#agent-bridge-approval')).toHaveValue('');
    await expect(page.locator('.agent-bridge-permissions input[value="replace_text"]')).toBeChecked();
    await page.locator('#agent-bridge-scope').selectOption('tracks');
    await page.locator('#agent-bridge-edit-cancel').click();
    await expect(page.locator('#agent-bridge-form')).toBeHidden();
    await expect(page.locator('#agent-bridge-grant-summary')).toContainText('固定的选区 (1)');
    await page.locator('#agent-bridge-close').click();
    await cue(page, 1).click();
    const context = await call('get_context');
    expect(context.selection.refs).toEqual([ref('first')]);
    expect(context.tracks[0].segments).toEqual([expect.objectContaining(segments[0])]);
    expect(await call('get_task')).toEqual({ status: 'idle' });
    await sendProofreadingTask(page, 0);
    const task = await call('get_task');
    expect(task).toMatchObject({ status: 'task', prompt: '校对' });
    const batch = await call('propose', { taskId: task.taskId, snapshotId: task.context.snapshotId,
      operations: [replace('first', '通过 MCP 核对')] });
    expect(batch.status).toBe('pending');
    const batchRef = { batchId: batch.batchId };
    expect((await call('get_result', batchRef)).status).toBe('pending');
    await expect(cue(page, 0)).toHaveText('第一句');
    await apply(page);
    await expect(cue(page, 0)).toHaveText('通过 MCP 核对');
    expect(await call('get_result', batchRef)).toMatchObject({ status: 'applied', results: [{ id: 'first', status: 'applied' }] });
    await page.keyboard.press('Control+z');
    await expect(cue(page, 0)).toHaveText('第一句');
    await manager(page);
    await page.locator('#agent-bridge-revoke').click();
    await expect(page.locator('#agent-bridge-status')).toContainText('确认撤销');
    expect((await call('get_context', {}, true)).reason).toBe('forbidden');
    expect((await call('get_result', batchRef, true)).reason).toBe('not_connected');
    expect((await call('get_context', {}, true)).reason).toBe('pairing_required');
  } finally {
    client.stdin.end();
    expect((await closed)[0]).toBe(0);
  }
});

test('an unselected oversized overlay ID does not block the fixed main cue or its task', async ({ page }) => {
  const overlayId = '😀'.repeat(81);
  await openEditor(page, { overlayId });
  await cue(page, 0).click();
  await expect(page.locator('.cue.selected')).toHaveCount(1);
  const agent = await pair(page, ['replace_text'], { scope: 'selection' });
  const selection = { refs: [ref('first')], current: ref('first') };
  // The legacy projection proves the server loaded the long track ID intact.
  expect(await agent.send('editor.snapshot')).toEqual({ selection, tracks: [
    { id: 'main', role: 'main', segments: [segments[0]] },
    { id: overlayId, role: 'overlay', segments: [] },
  ] });
  const ready = {
    status: 'ready', snapshotId: expect.any(String), selection, assets: [], permissions: ['replace_text'],
    tracks: [{ id: 'main', role: 'main', segments: [{ ...segments[0], words: [] }] }],
  };
  expect(await agent.context()).toEqual(ready);
  await expect(await sendProofreadingTask(page, 0)).toBeHidden();
  const task = await agent.send('editor.nextTask', {});
  expect(task).toEqual({ status: 'task', taskId: expect.any(String), prompt: '校对', context: ready });
  const done = await agent.send('editor.propose', {
    taskId: task.taskId, snapshotId: task.context.snapshotId, operations: [],
  });
  expect(done).toEqual({ status: 'skipped', batchId: expect.any(String), results: [] });
  expect(await agent.result(done)).toEqual(done);
  expect(await agent.send('editor.nextTask', {})).toEqual({ status: 'idle' });
});

for (const scope of ['selection', 'tracks']) {
  test(`preselected non-BMP ID keeps legacy reads but blocks oversized context and mixed tasks (${scope})`, async ({ page }) => {
    // A legal 81-code-point project ID exceeds the new 160 UTF-16 unit limit.
    const firstId = '😀'.repeat(81);
    await openEditor(page, { firstId });
    await cue(page, 0).click();
    await cue(page, 1).click({ modifiers: ['Shift'] });
    await expect(page.locator('.cue.selected')).toHaveCount(2);
    const agent = await pair(page, ['replace_text'], { scope });
    const refs = [ref(firstId), ref('second')];
    const allowed = scope === 'selection' ? segments.slice(0, 2) : segments;
    const snapshot = {
      tracks: [{ id: 'main', role: 'main', segments: allowed.map(({ id, start, end, text }, index) =>
        ({ id: index === 0 ? firstId : id, start, end, text })) }],
      selection: { refs, current: refs[0] },
    };
    expect(await agent.send('editor.snapshot')).toEqual(snapshot);
    expect(await agent.send('editor.probe')).toEqual({ selectionCount: 2 });
    expect(await agent.send('editor.context', {})).toEqual({ status: 'error', reason: 'context_limit' });

    // Right-click the short ID in the mixed selection. Silently dropping its
    // oversized neighbour would queue a valid-looking but incomplete task.
    const dialog = await sendProofreadingTask(page, 1);
    const error = dialog.locator('#agent-bridge-task-error');
    await expect(error).toBeVisible();
    await expect(error).toContainText(/选区.*超出.*限制/);
    await expect(dialog.locator('#agent-bridge-prompt')).toHaveValue('校对');
    expect(await agent.send('editor.nextTask', {})).toEqual({ status: 'idle' });
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    expect(await agent.send('editor.snapshot')).toEqual(snapshot);

    // The same prompt and grant still work for the short ID alone.
    await cue(page, 1).click();
    await expect(page.locator('.cue.selected')).toHaveCount(1);
    await sendProofreadingTask(page, 1);
    await expect(dialog).toBeHidden();
    const task = await agent.send('editor.nextTask', {});
    expect(task).toMatchObject({ status: 'task', prompt: '校对', context: {
      status: 'ready', selection: { refs: [refs[1]], current: refs[1] },
      tracks: [{ id: 'main', segments: [segments[1]] }],
    } });
    expect(await agent.send('editor.propose', {
      taskId: task.taskId, snapshotId: task.context.snapshotId, operations: [],
    })).toMatchObject({ status: 'skipped', results: [] });
  });
}

async function replaceMainWithSameId(page) {
  await page.locator('#load-srt-file').setInputFiles({
    name: 'replacement.srt', mimeType: 'text/plain',
    buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\n完全不同的字幕\n'),
  });
  await expect(cue(page, 0)).toHaveText('完全不同的字幕');
  await cue(page, 0).click();
  const replacement = await exported(page);
  expect(getMainTrack(replacement).segments).toMatchObject([{ id: 'main-1', start: 1000, text: '完全不同的字幕' }]);
  return replacement;
}

test('a replacement SRT reusing the same main ID does not inherit fixed selection access', async ({ page }) => {
  await openEditor(page, { firstId: 'main-1' });
  await directMode(page);
  const first = cue(page, 0);
  await first.click();
  const agent = await pair(page, ['add_marker'], { scope: 'selection' });
  await first.dblclick();
  await first.fill('仍是原句');
  await page.keyboard.press('Enter');
  await cue(page, 1).click();
  const before = await agent.context();
  expect(before.tracks[0].segments).toMatchObject([{ id: 'main-1', text: '仍是原句' }]);
  expect(before.selection.refs).toEqual([ref('main-1')]);
  const replacement = await replaceMainWithSameId(page);
  for (const command of ['editor.snapshot', 'editor.probe']) {
    await agent.send(command, undefined, { readDenied: true });
  }
  expect(await agent.send('editor.context', {})).toEqual({ status: 'error', reason: 'inactive' });
  await expect(page.locator('#agent-bridge-notification')).toHaveText('原授权字幕已失效，请重新配对。');
  await manager(page);
  await expect(page.locator('#agent-bridge-grant-summary')).toHaveText('原授权字幕已失效，请重新配对。');
  await expect(page.locator('#agent-bridge-task-open')).toBeDisabled();
  await expect(page.locator('#agent-bridge-copy')).toBeDisabled();
  await page.locator('#agent-bridge-close').click();
  expect(await agent.propose(before, [{ id: 'old', action: 'add_marker', target: ref('main-1'), name: '不允许' }]))
    .toEqual({ status: 'error', reason: 'inactive' });
  expect(content(await exported(page))).toEqual(content(replacement));
  const fresh = await pair(page, ['add_marker'], { scope: 'selection' });
  expect((await fresh.context()).tracks[0].segments).toMatchObject([{ id: 'main-1', text: '完全不同的字幕' }]);
});

test('reopening a deferred review after same-ID replacement cancels it without leaking old content', async ({ page }) => {
  await openEditor(page, { firstId: 'main-1' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  await cue(page, 0).click();
  const agent = await pair(page, ['replace_text'], { scope: 'selection', keepPairingField: true });
  // Only assert a boolean so a failure cannot print a credential. The page
  // itself must clear this field before the agent makes another request.
  const pairingEmpty = () => page.locator('#agent-bridge-pairing').evaluate(field => field.value === '');
  expect(await pairingEmpty()).toBe(false);
  await expect(page.locator('#agent-bridge-copy')).toBeEnabled();
  const batch = await agent.propose(await agent.context(), [replace('main-1', '仅原句可见的建议')]);
  expect(batch.status).toBe('pending');
  await expect(review(page).locator('textarea')).toHaveValue('仅原句可见的建议');
  await review(page).locator('.aim-manuscript').click();
  await expect(review(page).locator('.aim-row')).toHaveCount(1);
  await expect(review(page).locator('.aim-paper')).not.toContainText('第二句');
  await later(page);
  const replacement = await replaceMainWithSameId(page);
  await page.locator('.air-entry').click();
  await expect(page.locator('.air-entry, .air-dialog')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('仅原句可见的建议');
  await manager(page);
  await expect(page.locator('#agent-bridge-grant-summary')).toHaveText('原授权字幕已失效，请重新配对。');
  await expect(page.locator('#agent-bridge-task-open')).toBeDisabled();
  await expect(page.locator('#agent-bridge-copy')).toBeDisabled();
  expect(await pairingEmpty()).toBe(true);
  expect(await agent.result(batch)).toEqual({ status: 'error', reason: 'inactive' });
  await page.locator('#agent-bridge-records').click();
  const record = page.locator('#agent-bridge-record-list details');
  await expect(record.locator('summary')).toContainText(batch.batchId);
  await expect(record.locator('summary')).toContainText('· 已取消 ·');
  await record.locator('summary').click();
  await expect(record.locator('p')).toContainText('连接已失效');
  await expect(record).not.toContainText('仅原句可见的建议');
  await page.locator('#agent-bridge-close').click();
  expect(content(await exported(page))).toEqual(content(replacement));
  expect(errors).toEqual([]);
});

test('the real pairing endpoint rejects unknown permissions without issuing a grant', async ({ page }) => {
  await openEditor(page);
  await manager(page);
  // Corrupt just the permission list on the way to the real server. Never stub
  // registration, the error response or the subsequent close handshake.
  const path = '**/api/agent-bridge/editor/pair';
  await page.route(path, route => {
    const body = route.request().postDataJSON();
    return route.continue({ postData: JSON.stringify({ ...body, permissions: ['replace_text', 'unknown'] }) });
  }, { times: 1 });
  const rejected = page.waitForResponse(path);
  await page.locator('#agent-bridge-approval').fill(approval);
  await page.locator('#agent-bridge-form button[type="submit"]').click();
  expect((await rejected).status()).toBe(400);
  await expect(page.locator('#agent-bridge-status')).toContainText('配对未完成');
  await expect(page.locator('#agent-bridge-pairing')).toBeHidden();
  await page.locator('#agent-bridge-close').click();
  await expect(cue(page, 0)).toHaveText('第一句');
});

test('read-only grants, explicit bilingual IDs, malformed proposals and permission boundaries', async ({ page }) => {
  await openEditor(page, { bilingual: true });
  await directMode(page);
  const reader = await pair(page);
  const read = await reader.context();
  expect(read.permissions).toEqual([]);
  expect(read.assets).toEqual([]);
  await reader.send('editor.context', {}, { secondaryTrackId: 'fr', status: 403 });
  await reader.send('editor.notify', { text: '未授权' }, { status: 403 });
  await expect(page.locator('#agent-bridge-notification')).toBeEmpty();
  expect(await reader.propose(read, [replace('first', '拒绝')])).toMatchObject({
    status: 'skipped', results: [{ id: 'first', status: 'skipped', reason: 'not_authorized' }],
  });
  await expect(cue(page, 0)).toHaveText('第一句');

  const agent = await pair(page, ['replace_text', 'notify'], { secondary: true });
  const ordinary = await agent.context();
  expect(ordinary.tracks.map(track => track.id)).toEqual(['main']);
  expect((await agent.context('unknown')).tracks.map(track => track.id)).toEqual(['main']);
  const change = replace('translation', 'Salut', ref('translated', 'fr'));
  expect(await agent.propose(ordinary, [change])).toMatchObject({
    status: 'skipped', results: [{ status: 'skipped', reason: 'not_authorized' }],
  });
  const bilingual = await agent.context('fr');
  expect(bilingual.tracks.find(track => track.id === 'fr').segments[0].text).toBe('Bonjour');
  expect(await agent.propose(bilingual, [change])).toEqual({ status: 'error', reason: 'snapshot_unavailable' });
  expect(await agent.propose(bilingual, [change], { secondaryTrackId: 'fr' })).toMatchObject({
    status: 'applied', results: [{ id: 'translation', status: 'applied' }],
  });
  expect((await agent.context('fr')).tracks.find(track => track.id === 'fr').segments[0].text).toBe('Salut');
  const context = await agent.context();
  const valid = replace('first', '不应部分应用');
  await agent.send('editor.propose', undefined, { status: 400 });
  await agent.propose(context, [], { status: 400 });
  for (const invalid of [
    { ...replace('second', '无效'), start: 1 },
    { id: 'asset', action: 'bind_sticker', target: ref('picture'), path: 'sample.png' },
    { id: 'gap', action: 'add_gap', target: ref('words'), text: '乙', wordIds: ['w1'] },
    { id: 'unknown', action: 'run', target: ref('first') },
    valid,
  ]) {
    await agent.propose(context, [valid, invalid], { status: 400 });
  }
  await expect(cue(page, 0)).toHaveText('第一句');
  await expect(cue(page, 1)).toHaveText('第二句');
  await expect(review(page)).toHaveCount(0);
  expect(await agent.send('editor.notify', { text: '建议已准备好' })).toEqual({ status: 'notified' });
  await expect(page.locator('#agent-bridge-notice-source')).toHaveText('外部 AI');
  await expect(page.locator('#agent-bridge-notification')).toBeVisible();
  await expect(page.locator('#agent-bridge-notification')).toHaveText('建议已准备好');
});

test('editor sends selected cues with built-in AI off, user edits or cancels, then sends again', async ({ page }) => {
  await openEditor(page);
  const taskDialog = page.locator('#agent-bridge-task-dialog');
  await expect(taskDialog).toHaveCount(1);
  await expect(taskDialog).toBeHidden();
  await openSettingsPage(page, 'ai');
  await expect(page.locator('#ai-feature-toggle')).not.toBeChecked();
  await expect(page.locator('#agent-bridge-review-external')).toBeChecked();
  await closeSettingsPanels(page);
  const agent = await pair(page, ['replace_text']);
  expect(await agent.send('editor.nextTask', {})).toEqual({ status: 'idle' });
  async function openTask(index) {
    await cue(page, index).click();
    await cue(page, index).click({ button: 'right' });
    await expect(page.locator('.ctxmenu-submenu.ai-actions')).toBeHidden();
    await page.locator('#ctxmenu').getByText('交给外部 AI…', { exact: true }).click();
    await expect(taskDialog).toBeVisible();
  }
  await openTask(0);
  await page.locator('#agent-bridge-prompt').fill('取消这次发送');
  await page.keyboard.press('Escape');
  await expect(taskDialog).toBeHidden();
  await expect(page.locator('#agent-bridge-dialog')).toBeHidden();
  expect(await agent.send('editor.nextTask', {})).toEqual({ status: 'idle' });
  for (const dismiss of ['backdrop', 'button']) {
    await openTask(0);
    await expect(page.locator('#agent-bridge-prompt')).toBeFocused();
    await page.locator('#agent-bridge-prompt').fill('不应发送');
    if (dismiss === 'button') await page.locator('#agent-bridge-task-close').click();
    else await page.mouse.click(5, 5);
    await expect(taskDialog).toBeHidden();
    expect(await agent.send('editor.nextTask', {})).toEqual({ status: 'idle' });
  }
  const ids = new Set();
  for (const [index, prompt] of [[3, '检查是否需要修改'], [0, '请校对第一句'], [1, '请改写第二句']]) {
    const source = segments[index];
    await openTask(index);
    await expect(page.locator('#agent-bridge-prompt')).toHaveValue('');
    await page.locator('#agent-bridge-prompt').fill(prompt);
    await page.locator('#agent-bridge-task-form button[type="submit"]').click();
    await expect(taskDialog).toBeHidden();
    await expect(page.locator('#agent-bridge-dialog')).toBeHidden();
    const notice = page.locator('#agent-bridge-notification');
    await expect(notice).toBeVisible();
    await expect(page.locator('#agent-bridge-notice-source')).toHaveText('任务状态');
    await expect(notice).toHaveText('任务已发送，等待领取。');
    await expect(page.locator('#agent-bridge-task-status')).toContainText('等待领取');
    await cue(page, 2).click();
    await expect(page.locator('.cue[data-idx="2"]')).toHaveClass(/selected/);
    await expect(notice).toBeVisible();
    await page.locator('#agent-bridge-dismiss').click();
    await expect(notice).toBeHidden();
    const requestId = token();
    const task = await agent.send('editor.nextTask', {}, { requestId });
    expect(task).toMatchObject({ status: 'task', taskId: expect.any(String), prompt, context: {
      status: 'ready', selection: { refs: [ref(source.id)], current: ref(source.id) },
      tracks: [{ id: 'main', segments: [expect.objectContaining(source)] }],
    } });
    expect(ids.has(task.taskId)).toBe(false);
    ids.add(task.taskId);
    expect(await agent.send('editor.nextTask', {}, { requestId })).toEqual(task);
    expect(await agent.propose(task.context, [replace(source.id, '缺少任务 ID')]))
      .toEqual({ status: 'error', reason: 'task_mismatch' });
    if (index === 3) {
      const payload = { taskId: task.taskId, snapshotId: task.context.snapshotId, operations: [] };
      const options = { requestId: token() };
      const unchanged = await agent.send('editor.propose', payload, options);
      expect(unchanged).toEqual({ status: 'skipped', batchId: expect.any(String), results: [] });
      expect(await agent.send('editor.propose', payload, options)).toEqual(unchanged);
      expect(await agent.result(unchanged)).toEqual(unchanged);
      await expect(notice).toBeVisible();
      await expect(notice).toHaveText('任务完成，无需修改。');
      await expect(review(page)).toHaveCount(0);
      await expect(cue(page, index)).toHaveText(source.text);
      expect(await agent.send('editor.nextTask', {})).toEqual({ status: 'idle' });
      continue;
    }
    const proposal = {
      taskId: task.taskId, snapshotId: task.context.snapshotId, operations: [replace(source.id, '外部建议')],
    };
    expect(await agent.send('editor.propose', { ...proposal, taskId: 'unknown-task' }))
      .toEqual({ status: 'error', reason: 'task_mismatch' });
    const proposalId = token();
    const batch = await agent.send('editor.propose', proposal, { requestId: proposalId });
    expect(batch.status).toBe('pending');
    expect(await agent.send('editor.propose', proposal, { requestId: proposalId })).toEqual(batch);
    expect(await agent.send('editor.propose', proposal, { requestId: token() }))
      .toEqual({ status: 'error', reason: 'snapshot_used' });
    expect(await agent.result(batch)).toEqual(batch);
    await expect(review(page).locator('textarea')).toHaveValue('外部建议');
    if (index === 0) {
      await review(page).locator('textarea').fill('人工定稿');
      await later(page);
      await expect(cue(page, index)).toHaveText(source.text);
      await page.locator('.air-entry').click();
      await expect(review(page).locator('textarea')).toHaveValue('人工定稿');
      await apply(page);
      await expect(cue(page, index)).toHaveText('人工定稿');
      expect(await agent.result(batch)).toMatchObject({ status: 'applied', results: [{ id: source.id, status: 'applied' }] });
    } else {
      await review(page).getByRole('button', { name: '取消全部' }).click();
      expect(await agent.result(batch)).toMatchObject({ status: 'cancelled', results: [{ id: source.id, status: 'skipped' }] });
      expect(await agent.send('editor.propose', proposal, { requestId: token() }))
        .toEqual({ status: 'error', reason: 'snapshot_unavailable' });
      await expect(review(page)).toHaveCount(0);
      await expect(cue(page, index)).toHaveText(source.text);
    }
    expect(await agent.send('editor.nextTask', {})).toEqual({ status: 'idle' });
  }
});

test('linked bilingual task waits for its exact secondary ID and identifies both review targets', async ({ page }) => {
  await openEditor(page, { linked: true });
  const main = page.locator('.multi-cue-column.main[data-main-idx="0"] .text');
  const secondary = page.locator('.multi-cue-column.extension[data-ext-idx="0"] .text');
  await expect(secondary).toHaveText('第一句');
  await main.click();
  const agent = await pair(page, ['replace_text'], { scope: 'selection', secondary: true });
  const refs = [ref('first'), ref('translated', 'fr')];
  const options = { secondaryTrackId: 'fr' };
  expect((await agent.context('fr')).selection.refs).toEqual(refs);
  // The manager sends the complete linked selection, including the secondary cue.
  await manager(page);
  await page.locator('#agent-bridge-task-open').click();
  await page.locator('#agent-bridge-prompt').fill('检查两条同名字幕');
  await page.locator('#agent-bridge-task-form button[type="submit"]').click();
  await expect(page.locator('#agent-bridge-task-dialog')).toBeHidden();
  // Review was enabled at enqueue time, before the client claims the task.
  await directMode(page);
  for (const secondaryTrackId of [undefined, 'other']) {
    expect(await agent.send('editor.nextTask', {}, { secondaryTrackId }))
      .toEqual({ status: 'error', reason: 'secondary_mismatch' });
    await expect(page.locator('#agent-bridge-task-status')).toContainText('等待领取');
  }
  const task = await agent.send('editor.nextTask', {}, options);
  expect(task).toMatchObject({ status: 'task', prompt: '检查两条同名字幕', context: {
    status: 'ready', selection: { refs }, tracks: [
      { id: 'main', segments: [{ id: 'first', text: '第一句' }] },
      { id: 'fr', segments: [{ id: 'translated', text: '第一句' }] },
    ],
  } });
  await expect(page.locator('#agent-bridge-notification')).toBeHidden();
  const batch = await agent.send('editor.propose', {
    taskId: task.taskId, snapshotId: task.context.snapshotId,
    operations: refs.map(target => replace(target.segment_id, '相同建议', target)),
  }, options);
  expect(batch.status).toBe('pending');
  const cards = review(page).locator('.air-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator('.air-bar small')).toHaveText('主轨 main · 字幕 first');
  await expect(cards.nth(1).locator('.air-bar small')).toHaveText('副轨 fr · 字幕 translated');
  await cards.nth(0).locator('input').uncheck();
  await review(page).locator('.air-primary').click();
  await expect(cards).toHaveCount(1);
  expect((await agent.result(batch)).status).toBe('pending');
  await review(page).getByRole('button', { name: '丢弃剩余建议' }).click();
  expect(await agent.result(batch)).toMatchObject({ status: 'applied', results: [
    { id: 'first', status: 'skipped', reason: 'not_selected' }, { id: 'translated', status: 'applied' },
  ] });
  await expect(main).toHaveText('第一句');
  await expect(secondary).toHaveText('相同建议');
  const saved = await exported(page);
  expect(getMainTrack(saved).segments[0].text).toBe('第一句');
  expect(saved.tracks.find(track => track.id === 'fr').segments[0].text).toBe('相同建议');
});

test('same-origin review settings protect both context and submission and reset on storage clear', async ({ page, context }) => {
  await openEditor(page);
  const agent = await pair(page, ['replace_text']);
  const other = await context.newPage();
  await disableOnboarding(other);
  await other.goto(server.url);
  await openSettingsPage(page, 'ai');
  await openSettingsPage(other, 'ai');
  const external = page.locator('#agent-bridge-review-external');
  const remote = other.locator('#agent-bridge-review-external');
  const internal = page.locator('#agent-bridge-review-internal');
  await expect(external).toBeChecked();
  await expect(remote).toBeChecked();
  const startedOn = await agent.context();
  await remote.uncheck();
  await expect(external).not.toBeChecked();
  await expect(internal).toBeChecked();
  const startedOff = await agent.context();
  const first = await agent.propose(startedOn, [replace('first', '发起时开启')]);
  expect(first.status).toBe('pending');
  await expect(cue(page, 0)).toHaveText('第一句');
  await review(page).getByRole('button', { name: '取消全部' }).click();
  expect((await agent.result(first)).status).toBe('cancelled');
  await other.locator('#agent-bridge-review-internal').uncheck();
  await expect(internal).not.toBeChecked();
  await other.evaluate(() => localStorage.clear());
  await expect(internal).toBeChecked();
  await expect(external).toBeChecked();
  // The tab that clears storage receives no storage event. Reopen its settings
  // to verify that the controls read the defaults before the next remote edit.
  await closeSettingsPanels(other);
  await openSettingsPage(other, 'ai');
  await expect(remote).toBeChecked();
  await expect(other.locator('#agent-bridge-review-internal')).toBeChecked();
  const second = await agent.propose(startedOff, [replace('second', '返回时开启')]);
  expect(second.status).toBe('pending');
  await expect(cue(page, 1)).toHaveText('第二句');
  await apply(page);
  await expect(cue(page, 1)).toHaveText('返回时开启');
  await external.uncheck();
  await expect(remote).not.toBeChecked();
  const direct = await agent.propose(await agent.context(), [replace('first', '两端均关闭')]);
  expect(direct.status).toBe('applied');
  await expect(cue(page, 0)).toHaveText('两端均关闭');
  await expect(review(page)).toHaveCount(0);
});

test('a second window changing the sticker library invalidates a previewed namesake but keeps text reviewable', async ({ page, context }) => {
  await openEditor(page);
  const other = await context.newPage();
  const nextRoot = await makeStickerLibrary(other, 'replacement-stickers', 32, 'blue');
  await disableOnboarding(other);
  await other.goto(server.url);
  await expect(cue(other, 0)).toHaveText('第一句');
  await openSettingsPage(other, 'project-sticker');
  await expect(other.locator('#project-sticker-root-override')).toBeChecked();

  await page.bringToFront();
  const before = content(await exported(page));
  const agent = await pair(page, ['replace_text', 'bind_sticker']);
  const snapshot = await agent.context();
  expect(snapshot.assets).toEqual([{ id: expect.any(String), name: 'sample' }]);
  const batch = await agent.propose(snapshot, [
    replace('first', '仍可采用的文字'),
    { id: 'picture', action: 'bind_sticker', target: ref('picture'), assetId: snapshot.assets[0].id },
  ]);
  expect(batch.status).toBe('pending');
  const dialog = review(page);
  const cards = dialog.locator('.air-card');
  await expect(cards.locator('input:checked')).toHaveCount(2);
  await cards.nth(1).getByRole('button', { name: '预览效果' }).click();
  const image = cards.nth(1).locator('.air-stage img');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(24);
  await expect(cards.nth(1).locator('.air-status')).toHaveText('已展示预览');

  await other.bringToFront();
  await other.locator('#project-sticker-root-input').fill(nextRoot);
  await other.locator('#project-sticker-root-read').click();
  await expect(other.locator('#project-sticker-root-status')).toHaveText('目录已应用，读取 1 张图片。');
  // Check the actual image served under the shared relative name, independent
  // of the first tab's decoded image and browser cache.
  expect(await other.evaluate(async () => {
    const response = await fetch('/stickers/sample.png', { cache: 'no-store' });
    const bitmap = await createImageBitmap(await response.blob());
    const width = bitmap.width;
    bitmap.close();
    return width;
  })).toBe(32);
  await page.bringToFront();
  expect(await image.evaluate(async el => (await fetch(el.currentSrc, { cache: 'no-store' })).status)).toBe(409);
  await dialog.locator('.air-primary').click();
  await expect(dialog.locator('.air-notice')).toHaveText('素材不可用，请重新读取贴纸库。其他建议可重新确认。');
  await expect(cards.nth(1).locator('.air-reason')).toHaveText('素材不可用');
  await expect(cards.nth(1).locator('input')).toBeDisabled();
  await expect(cards.nth(1).locator('input')).not.toBeChecked();
  await expect(cards.nth(0).locator('input')).toBeChecked();
  await expect(dialog.locator('.air-primary')).toHaveText('应用已选 1 项');
  await expect(cue(page, 0)).toHaveText('第一句');
  expect(await agent.result(batch)).toEqual(batch);
  await apply(page);
  expect(await agent.result(batch)).toEqual({ status: 'applied', batchId: batch.batchId, results: [
    { id: 'first', status: 'applied' }, { id: 'picture', status: 'skipped', reason: 'asset_unavailable' },
  ] });
  const expected = structuredClone(before);
  expected.cues[0].text = '仍可采用的文字';
  expect(content(await exported(page))).toEqual(expected);
  await page.keyboard.press('Control+z');
  expect(content(await exported(page))).toEqual(before);
});

test('filtered effects still need preview and a failed sticker cannot join the applied batch', async ({ page }) => {
  await openEditor(page);
  await directMode(page);
  const agent = await pair(page, ['replace_text', 'set_color', 'bind_sticker']);
  const snapshot = await agent.context();
  const color = snapshot.palette[0].value;
  const batch = await agent.propose(snapshot, [
    replace('first', '顺带改字'),
    { id: 'paint', action: 'set_color', target: ref('paint'), color },
    { id: 'picture', action: 'bind_sticker', target: ref('picture'), assetId: snapshot.assets[0].id },
  ]);
  expect(batch.status).toBe('pending');
  const dialog = review(page);
  const submit = dialog.locator('.air-primary');
  await expect(dialog.locator('.aim-manuscript')).toHaveCount(0);
  await expect(dialog.locator('.aim-note')).toContainText('非文字操作');
  await expect(dialog.locator('.air-card input:checked')).toHaveCount(3);
  await expect(dialog.locator('.air-status', { hasText: '需预览' })).toHaveCount(2);
  await dialog.getByRole('button', { name: /改文字 · 1/ }).click();
  await expect(dialog.locator('.air-card')).toHaveCount(1);
  await submit.click();
  await expect(dialog.locator('.air-notice')).toHaveText('请核对预览，再点应用。');
  await expect(dialog.locator('.air-swatch')).toHaveText(color);
  await expect(dialog.locator('.air-status')).toHaveText('已展示预览');
  expect(await agent.result(batch)).toEqual(batch);
  await expect(cue(page, 0)).toHaveText('第一句');
  await page.route('**/stickers/sample.png*', route => route.abort('failed'));
  await submit.click();
  await expect(dialog.locator('.air-status')).toHaveText('预览失败，已跳过此项');
  await expect(dialog.locator('.air-card input')).toBeDisabled();
  await expect(dialog.locator('.air-card input')).not.toBeChecked();
  expect(await agent.result(batch)).toEqual(batch);
  await expect(cue(page, 0)).toHaveText('第一句');
  await apply(page);
  expect(await agent.result(batch)).toMatchObject({ status: 'applied', results: [
    { id: 'first', status: 'applied' }, { id: 'paint', status: 'applied' },
    { id: 'picture', status: 'skipped', reason: 'not_selected' },
  ] });
  const state = content(await exported(page));
  expect(state.cues[0].text).toBe('顺带改字');
  expect(state.colors).toMatchObject([{ id: state.cues[3].color_group_id, value: { value: color } }]);
  expect(state.stickers).toEqual([]);
  expect(state.cues[4].sticker_group_id).toBeUndefined();
});

// Compare only content touched by the batch. The playhead and other workspace
// preferences can legitimately change when the user seeks or reopens the file.
function content(project) {
  const cues = getMainTrack(project).segments.map(({ id, text, start, end, items, color_group_id, sticker_group_id }) =>
    ({ id, text, start, end, items, color_group_id, sticker_group_id }));
  return {
    cues, markers: project.markers?.items || [],
    colors: project.subtitle_groups.color, stickers: project.subtitle_groups.sticker,
    cuts: project.gap_remove?.provenance?.sources?.ai_cleanup || [],
    gaps: project.gap_remove?.gaps || [],
  };
}

test('one mixed proposal previews, seeks, confirms, undoes, redoes, saves and projects the exact removed word', async ({ page }) => {
  await openEditor(page);
  const before = content(await exported(page));
  const agent = await pair(page, ['replace_text', 'add_marker', 'add_review', 'add_gap', 'set_color', 'bind_sticker']);
  const context = await agent.context();
  const words = context.tracks[0].segments.find(segment => segment.id === 'words').words;
  expect(words).toEqual(['甲', '乙', '丙'].map(text => ({ text, id: expect.any(String) })));
  expect(context.assets).toEqual([{ id: expect.any(String), name: 'sample' }]);
  const color = context.palette[0].value;
  const operations = [
    replace('first', '定稿句'),
    { id: 'marker', action: 'add_marker', target: ref('first'), name: '章节' },
    { id: 'review', action: 'add_review', target: ref('second'), reason: '核对发音' },
    { id: 'cut', action: 'add_gap', target: ref('words'), wordIds: [words[1].id] },
    { id: 'color', action: 'set_color', target: ref('paint'), color },
    { id: 'sticker', action: 'bind_sticker', target: ref('picture'), assetId: context.assets[0].id },
  ];
  const batch = await agent.propose(context, operations);
  expect(batch.status).toBe('pending');
  expect(await agent.result(batch)).toEqual(batch);
  const dialog = review(page);
  const cards = dialog.locator('.air-card');
  await expect(cards).toHaveCount(6);
  await expect(cards.locator('input:checked')).toHaveCount(6);
  await dialog.getByRole('button', { name: /改颜色 · 1/ }).click();
  await expect(cards).toHaveCount(1);
  await cards.getByRole('button', { name: '预览效果' }).click();
  const sample = cards.locator('.air-stage span');
  await expect(sample).toHaveText('颜色示例');
  const rgb = color.slice(1).match(/../g).map(part => parseInt(part, 16)).join(', ');
  expect(await sample.evaluate(el => el.style.cssText)).toContain(`rgb(${rgb})`);
  await dialog.getByRole('button', { name: /绑定贴纸 · 1/ }).click();
  await cards.getByRole('button', { name: '预览效果' }).click();
  const image = cards.locator('.air-stage img');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBe(24);
  await cards.getByRole('button', { name: '00:00:05.000' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => page.locator('#player').evaluate(el => el.currentTime)).toBeCloseTo(5, 1);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 800, height: 640 });
  const entry = page.locator('.main-toolbar .toolbar-utility-group > .air-entry');
  await expect(entry).toHaveAccessibleName('查看 AI 建议 · 6');
  await expect(entry).toBeInViewport({ ratio: 1 });
  const layout = await entry.evaluate(button => {
    const rect = button.getBoundingClientRect();
    const cues = document.getElementById('cues-container').getBoundingClientRect();
    const neighbors = [...button.parentElement.querySelectorAll('button')]
      .filter(el => el !== button && el.getClientRects().length)
      .map(el => el.getBoundingClientRect());
    return {
      aboveCues: rect.bottom <= cues.top && cues.height > 0,
      gap: Math.min(...neighbors.map(other => Math.max(
        other.left - rect.right, rect.left - other.right, other.top - rect.bottom, rect.top - other.bottom))),
      paletteHeight: document.getElementById('command-palette-open').getBoundingClientRect().height,
      height: rect.height,
    };
  });
  expect(layout.aboveCues).toBe(true);
  expect(layout.gap).toBeGreaterThanOrEqual(8);
  expect(layout.height).toBe(layout.paletteHeight);
  await entry.focus();
  await expect(entry).toBeFocused();
  await entry.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(entry).toBeHidden();
  if (viewport) await page.setViewportSize(viewport);
  await later(page);
  expect(content(await exported(page))).toEqual(before);
  await page.locator('.air-entry').click();
  await dialog.getByRole('button', { name: /全部 · 6/ }).click();
  await expect(cards.locator('input:checked')).toHaveCount(6);
  const confirm = page.locator('dialog.air-confirm');
  await dialog.locator('.air-primary').click();
  await expect(confirm).toContainText('00:00:02.500 → 00:00:03.000');
  expect(await agent.result(batch)).toEqual(batch);
  await confirm.getByRole('button', { name: '返回核对' }).click();
  await later(page);
  expect(content(await exported(page))).toEqual(before);
  await page.locator('.air-entry').click();
  await dialog.locator('.air-primary').click();
  await confirm.getByRole('button', { name: '确认应用' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('.air-entry')).toHaveCount(0);
  expect(await agent.result(batch)).toEqual({ status: 'applied', batchId: batch.batchId,
    results: operations.map(({ id }) => ({ id, status: 'applied' })) });

  const after = content(await exported(page));
  expect(after.cues[0].text).toBe('定稿句');
  expect(after.cues[2]).toMatchObject(segments[2]);
  expect(after.markers).toHaveLength(3);
  expect(after.markers).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: '章节', start: 100 }),
    expect.objectContaining({ start: 1000, end: 1800, review: { status: 'pending', reason: '核对发音' } }),
    expect.objectContaining({ start: 2500, end: 3000, cleanup_action: 'remove' }),
  ]));
  expect(after.colors).toMatchObject([{ id: after.cues[3].color_group_id, value: { value: color } }]);
  expect(after.stickers).toMatchObject([{ id: after.cues[4].sticker_group_id, value: { rel: 'sample.png' } }]);
  expect(after.cuts).toMatchObject([{ start: 2500, end: 3000,
    cleanup_scope: { segment_id: 'words', item_start: 1, item_end: 2, text: '乙' } }]);
  expect(after.gaps).toMatchObject([{ start: 2500, end: 3000, removed: true }]);

  await page.keyboard.press('Control+z');
  await expect(cue(page, 0)).toHaveText('第一句');
  expect(content(await exported(page))).toEqual(before);
  await page.keyboard.press('Control+y');
  await expect(cue(page, 0)).toHaveText('定稿句');
  expect(content(await exported(page))).toEqual(after);
  const saving = page.waitForResponse(response =>
    response.url().endsWith('/api/project') && response.request().method() === 'POST');
  await page.keyboard.press('Control+s');
  const saved = await saving;
  expect(saved.status()).toBe(200);
  expect(await saved.json()).toMatchObject({ ok: true });
  const disk = JSON.parse(readFileSync(projectPath, 'utf8'));
  expect(model.validateTracksProject(disk).ok).toBe(true);
  expect(content(disk)).toEqual(after);
  await page.reload();
  await expect(cue(page, 0)).toHaveText('定稿句');
  expect(content(await exported(page))).toEqual(after);
  await page.locator('#gap-export-checkbox').check();
  await page.locator('#subtitle-export-btn').click();
  const srt = await download(page, '#download-full-srt');
  expect(srt).toContain('甲丙');
  expect(srt).not.toContain('乙');
  expect(srt).toContain('00:00:03,500 --> 00:00:04,400');
});

test('external risk filter leaves unchecked operations pending and term edits stay inside grant', async ({ page }) => {
  await openEditor(page);
  const agent = await pair(page, ['replace_text']);
  const batch = await agent.propose(await agent.context(), [
    replace('first', '第一句达分奇 2 秒'), replace('second', '第二句修改'),
  ]);
  const dialog = review(page);
  await expect(dialog.locator('.ai-risk-toggle')).toContainText('1');
  await dialog.locator('.ai-risk-toggle').click();
  await expect(dialog.locator('.air-card')).toHaveCount(1);
  await dialog.locator('.ai-term-open').click();
  const terms = page.locator('#ai-unify-dialog');
  await terms.locator('input').first().fill('达分奇');
  await terms.locator('input').last().fill('达芬奇');
  await terms.locator('.primary').click();
  await expect(dialog.locator('.air-card textarea')).toHaveValue('第一句达芬奇 2 秒');
  await expect(cue(page, 0)).toHaveText('第一句');
  await dialog.locator('.air-primary').click();
  await expect(cue(page, 0)).toHaveText('第一句达芬奇 2 秒');
  await expect(cue(page, 1)).toHaveText('第二句');
  expect((await agent.result(batch)).status).toBe('pending');
  await expect(dialog.locator('.air-card textarea')).toHaveValue('第二句修改');
  await apply(page);
  expect((await agent.result(batch)).status).toBe('applied');
  await expect(cue(page, 1)).toHaveText('第二句修改');
});

test('external manuscript keeps remaining drafts and each application has its own undo step', async ({ page }) => {
  await openEditor(page);
  const agent = await pair(page, ['replace_text']);
  const batch = await agent.propose(await agent.context(), [
    replace('paint', '颜色文字'), replace('second', '第二段'), replace('first', '第一段'),
  ]);
  expect(batch.status).toBe('pending');
  const dialog = review(page);
  await dialog.locator('.air-card textarea').first().fill('改过颜色文字');
  await dialog.locator('.aim-manuscript').click();
  const lines = dialog.locator('.aim-line');
  await expect(lines).toHaveCount(3);
  await expect(lines.first().locator('del')).toHaveText('句');
  await expect(lines.first().locator('ins')).toHaveText('段');
  const editor = dialog.locator('.aim-editor');
  await editor.fill('改过第一段');
  await dialog.locator('.aim-accept').click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('第二段');
  await dialog.locator('.aim-skip').click();
  await expect(editor).toHaveValue('改过颜色文字');
  await later(page);
  await expect(cue(page, 0)).toHaveText('第一句');
  await expect(cue(page, 3)).toHaveText('颜色示例');
  await page.locator('.air-entry').click();
  await expect(editor).toHaveValue('改过颜色文字');
  await dialog.locator('.aim-list').click();
  const cards = dialog.locator('.air-card');
  await expect(cards.last().locator('textarea')).toHaveValue('改过第一段');
  await expect(cards.nth(1).locator('input')).not.toBeChecked();
  await dialog.locator('.aim-manuscript').click();
  await dialog.locator('.air-primary').click();
  await expect(lines).toHaveCount(1);
  await expect(editor).toHaveValue('第二段');
  expect((await agent.result(batch)).status).toBe('pending');
  await later(page);
  await expect(page.locator('.air-entry')).toContainText('1');
  await page.locator('.air-entry').click();
  await editor.fill('第二段改稿 7');
  await expect(dialog.locator('.ai-risk-toggle')).toContainText('1');
  await dialog.locator('.ai-risk-toggle').click();
  await expect(lines).toHaveCount(1);
  await dialog.locator('.ai-risk-toggle').click();
  await editor.fill('第二段改稿');
  await expect(dialog.locator('.ai-risk-toggle')).toBeHidden();
  await dialog.locator('.aim-accept').click();
  await apply(page);
  expect(await agent.result(batch)).toMatchObject({ status: 'applied', results: [
    { id: 'paint', status: 'applied' }, { id: 'second', status: 'applied' },
    { id: 'first', status: 'applied' },
  ] });
  await expect(cue(page, 1)).toHaveText('第二段改稿');
  await page.keyboard.press('Control+z');
  await expect(cue(page, 0)).toHaveText('改过第一段');
  await expect(cue(page, 1)).toHaveText('第二句');
  await expect(cue(page, 3)).toHaveText('改过颜色文字');
  await page.keyboard.press('Control+z');
  await expect(cue(page, 0)).toHaveText('第一句');
  await expect(cue(page, 3)).toHaveText('颜色示例');
});

test('manual changes while deferred conflict only with the target that changed', async ({ page }) => {
  await openEditor(page);
  const agent = await pair(page, ['replace_text']);
  const batch = await agent.propose(await agent.context(), [replace('first', '覆盖'), replace('second', '采用')]);
  expect(batch.status).toBe('pending');
  await later(page);
  const first = cue(page, 0);
  await first.dblclick();
  await first.fill('人工改写');
  await page.keyboard.press('Enter');
  await expect(first).toHaveText('人工改写');
  await page.locator('.air-entry').click();
  const conflict = review(page).locator('.air-card[data-status="conflict"] input');
  await expect(conflict).toBeDisabled();
  await expect(conflict).not.toBeChecked();
  await expect(review(page).locator('.air-card[data-status="ok"] input')).toBeChecked();
  await apply(page);
  expect(await agent.result(batch)).toMatchObject({ status: 'applied', results: [
    { id: 'first', status: 'skipped', reason: 'target_changed' }, { id: 'second', status: 'applied' },
  ] });
  await expect(first).toHaveText('人工改写');
  await expect(cue(page, 1)).toHaveText('采用');
});

async function assertBusy(agent, snapshot, operations, options = {}) {
  const requestId = token();
  const busy = await agent.propose(snapshot, operations, { ...options, requestId });
  expect(busy).toEqual({ status: 'busy', batchId: expect.any(String),
    results: operations.map(({ id }) => ({ id, status: 'skipped', reason: 'busy' })) });
  expect(await agent.propose(snapshot, operations, { ...options, requestId })).toEqual(busy);
  expect(await agent.result(busy)).toEqual({ status: 'error', reason: 'unknown_batch' });
}

async function checkRecord(page, batchId, label, skippedBatchId) {
  await manager(page);
  await page.locator('#agent-bridge-records').click();
  const records = page.locator('#agent-bridge-record-list summary');
  await expect(records).toHaveCount(skippedBatchId ? 2 : 1);
  if (skippedBatchId) await expect(records.filter({ hasText: skippedBatchId })).toContainText('· 已跳过 ·');
  const summary = records.filter({ hasText: batchId });
  await expect(summary).toHaveCount(1);
  await expect(summary).toContainText(batchId);
  await expect(summary).toContainText(`· ${label} ·`);
  await summary.click();
  await expect(page.locator('#agent-bridge-record-list details p')).toContainText(label);
  await page.locator('#agent-bridge-close').click();
}

for (const cancel of [true, false]) {
  test(`word boundary drag blocks AI until ${cancel ? 'Escape' : 'mouse up'} and keeps history independent`, async ({ page }) => {
    await openEditor(page, { waveform: true });
    await directMode(page);
    const agent = await pair(page, ['replace_text']);
    const snapshot = await agent.context();
    const operations = [replace('second', '拖动后修改')];
    const initial = await exported(page);
    const before = content(initial);
    const { unit, fps } = initial.timebase;
    expect(unit).toBe('milliseconds');
    expect(fps).toBeGreaterThan(0);
    const frameAt = ms => Math.round(ms * fps / 1000);
    expect(before.cues[2].items).toMatchObject(segments[2].items.map(item => ({
      ...item, start_frame: frameAt(item.start), end_frame: frameAt(item.end),
    })));
    const undo = page.locator('#undo-btn');
    const redo = page.locator('#redo-btn');
    await expect(page.locator('.waveform-row').first()).toBeVisible();
    await page.locator('#word-timing-quick-toggle').click();
    await expect(page.locator('#word-timing-quick-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();

    // Drag the shared 甲/乙 edge. Moving a whole word in this contiguous
    // fixture would clamp the delta to zero and never exercise a live edit.
    const seam = page.locator('.waveform-word-boundary[data-segment-idx="2"][data-left-idx="0"]');
    await seam.hover();
    const box = await seam.boundingBox();
    // Use an integer pointer coordinate and the row's time scale to predict
    // the shared edge independently of the saved word timings.
    const pointerX = Math.round(box.x + box.width / 2 + 16);
    const edge = await seam.evaluate((el, x) => {
      const row = el.closest('.waveform-row');
      const start = Number(row.dataset.startMs), end = Number(row.dataset.endMs);
      const left = row.getBoundingClientRect().left + row.clientLeft;
      return Math.round(start + (x - left) / row.clientWidth * (end - start));
    }, pointerX);
    expect(edge).toBeGreaterThan(2500);
    expect(edge).toBeLessThan(3000);
    expect(frameAt(edge)).toBeGreaterThan(frameAt(2500));
    await page.mouse.down();
    try {
      await page.mouse.move(pointerX, box.y + box.height / 2, { steps: 4 });
      const seamX = async () => (await seam.boundingBox()).x;
      await expect.poll(seamX).toBeGreaterThan(box.x + 4);
      const preview = await seamX();
      await assertBusy(agent, snapshot, operations);
      await expect(cue(page, 1)).toHaveText('第二句');
      await expect(undo).toBeDisabled();
      await expect(redo).toBeDisabled();
      expect(await seamX()).toBeCloseTo(preview, 0);
      if (cancel) await page.keyboard.press('Escape');
    } finally {
      await page.mouse.up();
    }

    const manual = cancel ? before : structuredClone(before);
    if (!cancel) {
      const [left, right] = manual.cues[2].items;
      left.end = right.start = edge;
      left.end_frame = right.start_frame = frameAt(edge);
    }
    const afterDrag = await exported(page);
    expect(afterDrag.timebase).toMatchObject({ unit, fps });
    expect(content(afterDrag)).toEqual(manual);
    let retry = snapshot, skippedBatchId;
    if (cancel) {
      // Escape restores clones of the entire track. Even unchanged B now
      // has a different object identity from the one in the old snapshot.
      const stale = await agent.propose(snapshot, operations, { requestId: token() });
      expect(stale).toEqual({ status: 'skipped', batchId: expect.any(String),
        results: [{ id: 'second', status: 'skipped', reason: 'not_authorized' }] });
      skippedBatchId = stale.batchId;
      await expect(undo).toBeDisabled();
      await expect(redo).toBeDisabled();
      expect(content(await exported(page))).toEqual(before);
      retry = await agent.context();
    } else {
      await expect(undo).toBeEnabled();
    }
    const batch = await agent.propose(retry, operations, { requestId: token() });
    expect(batch).toEqual({ status: 'applied', batchId: expect.any(String),
      results: [{ id: 'second', status: 'applied' }] });
    const applied = structuredClone(manual);
    applied.cues[1].text = operations[0].text;
    const check = async (expected, label) => {
      expect(content(await exported(page))).toEqual(expected);
      await checkRecord(page, batch.batchId, label, skippedBatchId);
    };
    await check(applied, '已执行');
    await page.keyboard.press('Control+z');
    await check(manual, '已撤销');
    if (!cancel) {
      await page.keyboard.press('Control+z');
      await check(before, '已撤销');
    }
    await expect(undo).toBeDisabled();
    if (!cancel) {
      await page.keyboard.press('Control+y');
      await check(manual, '已撤销');
    }
    await page.keyboard.press('Control+y');
    await check(applied, '已重做');
    await expect(redo).toBeDisabled();
  });
}

const markerOnB = { id: 'marker', action: 'add_marker', target: ref('second'), name: '独立标记' };

for (const [field, input, change] of [
  ['text', '手改第一句', { text: '手改第一句' }],
  ['start', '00:00.150', { start: 150, end: 950 }],
  ['duration', '0.600', { end: 700 }],
]) {
  test(`panel ${field} survives busy, then manual and AI edits have distinct history and records`, async ({ page }) => {
    await openEditor(page);
    await directMode(page);
    const editText = field === 'text';
    const operation = editText ? replace('second', '外部改第二句') : markerOnB;
    const agent = await pair(page, [operation.action]);
    const snapshot = await agent.context();
    await cue(page, 0).click();
    if (!editText) {
      const settings = page.locator('#cue-editor-settings-toggle');
      await settings.click();
      await page.locator('#cue-editor-show-time-actions').check();
      await settings.click();
      await expect(page.locator('#cue-panel-start')).toHaveValue('00:00.100');
      await expect(page.locator('#cue-panel-duration')).toHaveValue('0.800');
    }
    const panel = page.locator(`#cue-panel-${field}`);
    await expect(panel).toBeVisible();
    await panel.fill(input);
    await expect(panel).toBeFocused();
    await assertBusy(agent, snapshot, [operation]);
    await expect(panel).toBeFocused();
    await expect(panel).toHaveValue(input);
    await expect(cue(page, 1)).toHaveText('第二句');
    // A user click outside the panel commits the draft, including time fields
    // whose change event only fires when focus moves away.
    const manual = content(await exported(page));
    await expect(panel).not.toBeFocused();
    await expect(panel).toHaveValue(input);
    expect(manual.cues[0]).toMatchObject({ ...segments[0], ...change });
    expect(manual.cues[1]).toMatchObject(segments[1]);
    expect(manual.markers).toEqual([]);
    const batch = await agent.propose(snapshot, [operation], { requestId: token() });
    expect(batch).toMatchObject({ status: 'applied', results: [{ id: operation.id, status: 'applied' }] });
    const check = async (hasManual, hasAi, label) => {
      const state = content(await exported(page));
      expect(state.cues[0]).toMatchObject(hasManual ? { ...segments[0], ...change } : segments[0]);
      expect(state.cues[1]).toMatchObject({ ...segments[1], text: hasAi && editText ? operation.text : '第二句' });
      expect(state.markers).toMatchObject(hasAi && !editText ? [{ start: 1000, name: markerOnB.name }] : []);
      await checkRecord(page, batch.batchId, label);
    };
    await check(true, true, '已执行');
    await page.keyboard.press('Control+z');
    await check(true, false, '已撤销');
    await page.keyboard.press('Control+z');
    await check(false, false, '已撤销');
    await page.keyboard.press('Control+y');
    await check(true, false, '已撤销');
    await page.keyboard.press('Control+y');
    await check(true, true, '已重做');
  });
}

test('focused marker note blocks direct AI edits until Tab and keeps its own undo step', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const marker = { id: 'human', start: 100, name: '人工标记', note: '原备注' };
  await openEditor(page, { marker });
  await directMode(page);
  const agent = await pair(page, ['replace_text']);
  const snapshot = await agent.context();
  const operations = [replace('second', '外部改第二句')];
  const toggle = page.locator('#markers-quick-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await page.locator('#markers-manage').click();
  await page.locator('#markers-show-notes').check();
  const row = page.locator('#markers-list [data-marker-id="human"]');
  await row.locator('.markers-item-edit').click();
  const note = row.locator('.markers-item-editor textarea');
  await expect(note).toHaveValue(marker.note);
  const draft = '保留草稿甲乙';
  await note.fill(draft);
  await note.press('End');
  await note.press('Shift+ArrowLeft');
  await note.press('Shift+ArrowLeft');
  const original = await note.elementHandle();
  const checkDraft = async () => {
    await expect(note).toBeFocused();
    expect(await original.evaluate(el => ({
      connected: el.isConnected, focused: document.activeElement === el,
      value: el.value, range: [el.selectionStart, el.selectionEnd],
    }))).toEqual({ connected: true, focused: true, value: draft, range: [4, 6] });
    await expect(cue(page, 1)).toHaveText('第二句');
    await expect(page.locator('#undo-btn')).toBeDisabled();
    await expect(page.locator('#redo-btn')).toBeDisabled();
    expect(errors).toEqual([]);
  };
  await checkDraft();
  await assertBusy(agent, snapshot, operations);
  await checkDraft();
  await page.keyboard.press('Tab');
  await expect(row.locator('.markers-item-note')).toHaveText(draft);
  await page.locator('#markers-close').click();
  const manual = content(await exported(page));
  expect(manual.markers).toMatchObject([{ ...marker, note: draft }]);
  expect(manual.cues[1]).toMatchObject(segments[1]);
  const batch = await agent.propose(snapshot, operations, { requestId: token() });
  expect(batch).toMatchObject({ status: 'applied', results: [{ id: 'second', status: 'applied' }] });
  const check = async (note, text, label) => {
    const state = content(await exported(page));
    expect(state.markers).toMatchObject([{ ...marker, note }]);
    expect(state.cues[1]).toMatchObject({ ...segments[1], text });
    await checkRecord(page, batch.batchId, label);
    expect(errors).toEqual([]);
  };
  await check(draft, operations[0].text, '已执行');
  await page.keyboard.press('Control+z');
  await check(draft, '第二句', '已撤销');
  await page.keyboard.press('Control+z');
  await check(marker.note, '第二句', '已撤销');
  await expect(page.locator('#undo-btn')).toBeDisabled();
  await page.keyboard.press('Control+y');
  await check(draft, '第二句', '已撤销');
  await page.keyboard.press('Control+y');
  await check(draft, operations[0].text, '已重做');
  await expect(page.locator('#redo-btn')).toBeDisabled();
});

for (const secondary of [false, true]) {
  test(`live ${secondary ? 'secondary' : 'main'} inline draft blocks both mixed and unrelated list refreshes`, async ({ page }) => {
    await openEditor(page, { linked: secondary });
    await directMode(page);
    const agent = await pair(page, ['replace_text', 'add_marker'], { secondary });
    const options = secondary ? { secondaryTrackId: 'fr' } : {};
    const snapshot = await agent.context(options.secondaryTrackId);
    const independent = await agent.context(options.secondaryTrackId);
    const target = secondary ? ref('translated', 'fr') : ref('first');
    const draft = secondary ? page.locator('.multi-cue-column.extension[data-ext-idx="0"] .text') : cue(page, 0);
    const mixed = [replace('draft', '不可覆盖', target), markerOnB];
    const unrelated = [{ ...markerOnB, id: 'solo', name: '单独提交' }];
    await draft.dblclick();
    await draft.fill('正在输入的草稿');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+ArrowRight');
    const node = await draft.elementHandle();
    const caret = () => node.evaluate(el => {
      const selection = window.getSelection();
      return { connected: el.isConnected, focused: document.activeElement === el,
        text: el.textContent, selected: selection.toString(), anchor: selection.anchorOffset, focus: selection.focusOffset };
    });
    const initial = await caret();
    expect(initial).toMatchObject({ connected: true, focused: true, text: '正在输入的草稿', selected: '正' });
    for (const [context, operations] of [[snapshot, mixed], [independent, unrelated]]) {
      await assertBusy(agent, context, operations, options);
      expect(await caret()).toEqual(initial);
      await expect(draft).toBeFocused();
    }
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(draft).toHaveText('正在输入的草稿');
    const committed = await agent.context(options.secondaryTrackId);
    expect(committed.tracks.find(track => track.id === target.track_id).segments[0].text).toBe('正在输入的草稿');
    expect(content(await exported(page)).markers).toEqual([]);
    const retried = await agent.propose(snapshot, mixed, { ...options, requestId: token() });
    expect(retried).toMatchObject({ status: 'applied', results: [
      { id: 'draft', status: 'skipped', reason: 'target_changed' }, { id: 'marker', status: 'applied' },
    ] });
    expect(content(await exported(page)).markers).toMatchObject([{ name: markerOnB.name }]);
    const solo = await agent.propose(independent, unrelated, { ...options, requestId: token() });
    expect(solo).toMatchObject({ status: 'applied', results: [{ id: 'solo', status: 'applied' }] });
    const both = content(await exported(page)).markers;
    expect(both.map(marker => marker.name).sort()).toEqual([markerOnB.name, '单独提交'].sort());
    await page.keyboard.press('Control+z');
    await expect(draft).toHaveText('正在输入的草稿');
    expect(content(await exported(page)).markers).toMatchObject([{ name: markerOnB.name }]);
    await page.keyboard.press('Control+z');
    await expect(draft).toHaveText('正在输入的草稿');
    expect(content(await exported(page)).markers).toEqual([]);
    await page.keyboard.press('Control+y');
    await expect(draft).toHaveText('正在输入的草稿');
    expect(content(await exported(page)).markers).toMatchObject([{ name: markerOnB.name }]);
    await page.keyboard.press('Control+y');
    await expect(draft).toHaveText('正在输入的草稿');
    expect(content(await exported(page)).markers).toEqual(both);
  });
}

test('cancelling an inline draft lets the same snapshot open review with its suggestion intact', async ({ page }) => {
  await openEditor(page);
  const agent = await pair(page, ['replace_text']);
  const snapshot = await agent.context();
  const operations = [replace('first', '原始候选')];
  const draft = cue(page, 0);
  await draft.dblclick();
  await draft.fill('将要取消的草稿');
  await assertBusy(agent, snapshot, operations);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveText('将要取消的草稿');
  await expect(review(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(draft).toHaveText('第一句');
  const batch = await agent.propose(snapshot, operations, { requestId: token() });
  expect(batch.status).toBe('pending');
  const suggestion = review(page).locator('.air-card textarea');
  await expect(suggestion).toHaveValue('原始候选');
  await suggestion.fill('手动核对后的候选');
  await later(page);
  await page.locator('.air-entry').click();
  await expect(suggestion).toHaveValue('手动核对后的候选');
  await expect(review(page).locator('.air-card input')).toBeChecked();
  await apply(page);
  expect(await agent.result(batch)).toMatchObject({ status: 'applied', results: [{ id: 'first', status: 'applied' }] });
  await expect(draft).toHaveText('手动核对后的候选');
});

test('same-cue reviews capture the original text in either operation order', async ({ page }) => {
  await openEditor(page);
  await directMode(page);
  const agent = await pair(page, ['replace_text', 'add_review']);
  const reason = '核'.repeat(299) + '尾';
  const reviewOp = id => ({ id: `review-${id}`, action: 'add_review', target: ref(id), reason });
  const snapshot = await agent.context();
  await agent.propose(snapshot, [{ ...reviewOp('first'), reason: reason + '长' }], { status: 400 });
  const operations = [replace('first', '定稿一'), reviewOp('first'), reviewOp('second'), replace('second', '定稿二')];
  const batch = await agent.propose(snapshot, operations);
  expect(batch).toMatchObject({ status: 'applied', results: operations.map(({ id }) => ({ id, status: 'applied' })) });
  const applied = content(await exported(page));
  expect(applied.cues.slice(0, 2).map(cue => cue.text)).toEqual(['定稿一', '定稿二']);
  expect(applied.markers).toMatchObject(segments.slice(0, 2).map(({ start, end, text }) =>
    ({ start, end, name: text, review: { status: 'pending', reason } })));
  await page.keyboard.press('Control+z');
  const undone = content(await exported(page));
  expect(undone.cues.slice(0, 2)).toMatchObject(segments.slice(0, 2));
  expect(undone.markers).toEqual([]);
  await page.keyboard.press('Control+y');
  expect(content(await exported(page))).toEqual(applied);
});

test('direct mode preserves an uncommitted inline draft and replay never inserts a second marker', async ({ page }) => {
  await openEditor(page);
  await directMode(page);
  const agent = await pair(page, ['replace_text', 'add_marker']);
  const context = await agent.context();
  const first = cue(page, 0);
  await first.dblclick();
  await first.fill('尚未提交');
  const skipped = await agent.propose(context, [replace('first', '覆盖草稿')]);
  expect(skipped).toMatchObject({ status: 'skipped', results: [
    { id: 'first', status: 'skipped', reason: 'draft_active' },
  ] });
  await expect(first).toBeFocused();
  await expect(first).toHaveText('尚未提交');
  await page.keyboard.press('Enter');
  await expect(first).toHaveText('尚未提交');
  const fresh = await agent.context();
  expect(fresh.tracks[0].segments[0].text).toBe('尚未提交');
  const operations = [{ id: 'unique', action: 'add_marker', target: ref('second'), name: '只出现一次' }];
  const requestId = token();
  const applied = await agent.propose(fresh, operations, { requestId });
  expect(applied).toMatchObject({ status: 'applied', results: [{ id: 'unique', status: 'applied' }] });
  expect(await agent.propose(fresh, operations, { requestId })).toEqual(applied);
  await agent.propose(fresh, [replace('second', '同 ID 不同内容')], { requestId, status: 400 });
  expect(await agent.propose(fresh, operations, { requestId: token() }))
    .toEqual({ status: 'error', reason: 'snapshot_unavailable' });
  expect(content(await exported(page)).markers).toMatchObject([{ name: '只出现一次' }]);
  await page.keyboard.press('Control+z');
  expect(content(await exported(page)).markers).toEqual([]);
  await expect(cue(page, 0)).toHaveText('尚未提交');
  await expect(cue(page, 1)).toHaveText('第二句');
});

test('a warning is opt-in and cannot force an unaligned gap, even in direct mode', async ({ page }) => {
  await openEditor(page);
  await directMode(page);
  const agent = await pair(page, ['add_gap']);
  const before = content(await exported(page));
  const batch = await agent.propose(await agent.context(), [
    { id: 'unsafe', action: 'add_gap', target: ref('first'), text: '一' },
  ]);
  expect(batch.status).toBe('pending');
  const warning = review(page).locator('.air-card[data-status="warning"]');
  await expect(warning).toContainText('无法确定移除时段');
  await expect(warning.locator('input')).not.toBeChecked();
  await expect(review(page).locator('.air-primary')).toBeDisabled();
  await warning.locator('input').check();
  await review(page).locator('.air-primary').click();
  await page.locator('dialog.air-confirm .air-primary').click();
  await expect(review(page)).toBeHidden();
  expect(await agent.result(batch)).toMatchObject({ status: 'skipped', results: [
    { id: 'unsafe', status: 'skipped', reason: expect.any(String) },
  ] });
  expect(content(await exported(page))).toEqual(before);
});

for (const transition of ['revoke', 'switch']) {
  test(`deferred proposals cannot survive ${transition} or a new grant`, async ({ page }) => {
    await openEditor(page);
    const agent = await pair(page, ['replace_text']);
    const batch = await agent.propose(await agent.context(), [replace('first', '过期内容')]);
    expect(batch.status).toBe('pending');
    await later(page);
    const closed = page.waitForResponse(response => response.url().endsWith('/api/agent-bridge/editor/close'));
    const text = transition === 'switch' ? '另一个工程' : '第一句';
    if (transition === 'revoke') {
      await manager(page);
      await page.locator('#agent-bridge-revoke').click();
      await expect(page.locator('#agent-bridge-status')).toContainText('服务端已确认撤销');
      await page.locator('#agent-bridge-close').click();
    } else {
      // Reuse the same cue ID so matching by ID alone would overwrite the new project.
      const next = model.makeProject([{ ...segments[0], text }]);
      await page.locator('#open-project-file').setInputFiles({
        name: 'other.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(next)),
      });
      await expect(cue(page, 0)).toHaveText(text);
      if (await page.locator('#project-media-modal').isVisible()) await page.locator('#project-media-later').click();
    }
    expect((await closed).ok()).toBe(true);
    await expect(page.locator('.air-entry, .air-dialog')).toHaveCount(0);
    await agent.send('editor.result', { batchId: batch.batchId }, { status: 403 });
    const fresh = await pair(page, ['replace_text']);
    expect(await fresh.result(batch)).toEqual({ status: 'error', reason: 'unknown_batch' });
    expect((await fresh.context()).tracks[0].segments[0].text).toBe(text);
    await expect(cue(page, 0)).toHaveText(text);
  });
}
