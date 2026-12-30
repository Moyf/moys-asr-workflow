import { expect, test as base } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { createUtilsModule as createProjectTracks } from '../../web/shared/utils/project-tracks.js';
import {
  cleanupTempDir, closeSettingsPanels, disableOnboarding, findFreePort, makeTempDir, openSettingsPage, startBlankServer,
} from './helpers.mjs';

const test = base.extend({ useProductionEditor: [true, { option: true }] });
test.use({ trace: 'off' });
const approval = randomBytes(32).toString('base64url');
const agentPath = 'api/agent-bridge/agent/request';
let server, directory;

test.beforeEach(async ({ useProductionEditor }) => {
  directory = makeTempDir('agent-bridge');
  server = null;
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'), {
    production: useProductionEditor, isolateAiSettings: true,
    env: { MAW_EDITOR_AGENT_APPROVAL: approval },
  });
});
test.afterEach(async ({ context }) => {
  // Do not leave pairing values in Playwright's automatic failure snapshots.
  await Promise.all(context.pages().map(page => page.evaluate(() => {
    for (const input of document.querySelectorAll('#agent-bridge-approval, #agent-bridge-pairing')) input.value = '';
  }).catch(() => {})));
  try { await server?.stop(); } finally { cleanupTempDir(directory); }
});

async function openEditor(page, query = '') {
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
  });
  await page.goto(server.url + query);
}

async function importProject(page, text) {
  await page.locator('#open-project-file').setInputFiles({
    name: 'synthetic.mosp', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ segments: [{ id: 'synthetic-cue', start: 100, end: 900, text }] })),
  });
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText(text);
  if (await page.locator('#project-media-modal').isVisible()) await page.locator('#project-media-later').click();
}

async function openPairing(page) {
  await page.locator('#command-palette-open').click();
  await page.locator('#command-palette-query').fill('agent.read-only');
  await page.getByRole('option', { name: /外部 Agent|External agent/i }).click({ timeout: 5000 });
  const dialog = page.locator('#agent-bridge-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function approve(dialog, includeSecondary = false) {
  if (await dialog.locator('#agent-bridge-form').isHidden()) await dialog.locator('#agent-bridge-renew').click();
  const scope = dialog.locator('#agent-bridge-secondary');
  await expect(scope).not.toBeChecked();
  if (includeSecondary) await scope.check();
  await dialog.locator('#agent-bridge-approval').fill(approval);
  await dialog.locator('#agent-bridge-form button[type="submit"]').click();
}

async function pair(page, { keepOpen = false, includeSecondary = false } = {}) {
  const dialog = await openPairing(page);
  await approve(dialog, includeSecondary);
  const pairing = dialog.locator('#agent-bridge-pairing');
  await expect(pairing).toBeVisible();
  const result = JSON.parse(await pairing.inputValue());
  if (!keepOpen) await dialog.locator('#agent-bridge-close').click();
  return result;
}

function request(pairing, command = 'editor.snapshot', requestId = 'synthetic-check', headers = {}, path = agentPath, scope = {}) {
  const body = JSON.stringify({ windowId: pairing.windowId, requestId, command, ...scope });
  return new Promise((resolve, reject) => {
    const client = httpRequest(server.url + path, {
      method: 'POST', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        ...(pairing.credential ? { Authorization: `Bearer ${pairing.credential}` } : {}), ...headers },
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers }));
      } catch (error) { reject(error); }
    });
    client.on('error', reject);
    client.end(body);
  });
}

test('external AI connection details use a keyboard-accessible disclosure', async ({ page }, info) => {
  await openEditor(page);
  const dialog = await openPairing(page);
  const summary = dialog.locator('#agent-bridge-form summary');
  await expect(summary).toHaveCSS('list-style-type', 'none');
  await summary.press('Enter');
  await expect(dialog.locator('#agent-bridge-form details')).toHaveAttribute('open');
  await dialog.screenshot({ path: info.outputPath('ai-connection-disclosure.png'), animations: 'disabled' });
  await summary.press('Space');
  await expect(dialog.locator('#agent-bridge-form details')).not.toHaveAttribute('open');
  await expect(summary).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  const layout = await dialog.evaluate(el => {
    const field = el.querySelector('.agent-bridge-permissions');
    const [first, second] = field.querySelectorAll('label');
    return {
      overflow: el.scrollWidth - el.clientWidth,
      rowGap: parseFloat(getComputedStyle(field).rowGap),
      columnGap: second.getBoundingClientRect().left - first.getBoundingClientRect().right,
    };
  });
  expect(layout.overflow).toBeLessThanOrEqual(1);
  expect(layout.rowGap).toBeGreaterThanOrEqual(8);
  expect(layout.columnGap).toBeGreaterThanOrEqual(8);
  await dialog.screenshot({ path: info.outputPath('ai-permissions-narrow.png'), animations: 'disabled' });
});

test('production editor exposes unsaved subtitle state and the selected CueRef only to the paired window', async ({ page, context }) => {
  const second = await context.newPage();
  await Promise.all([openEditor(page), openEditor(second)]);
  await importProject(page, 'synthetic A');
  await importProject(second, 'synthetic B');
  const firstGrant = await pair(page);
  const secondGrant = await pair(second);
  const cue = page.locator('.cue[data-idx="0"] .text');
  await cue.dblclick();
  await cue.fill('unsaved synthetic A');
  await page.keyboard.press('Enter');
  await expect(cue).toHaveText('unsaved synthetic A');
  await cue.click();
  const [snapshot, other] = await Promise.all([
    request(firstGrant).then(response => response.json()),
    request(secondGrant).then(response => response.json()),
  ]);
  expect(snapshot).toEqual({
    ok: true, windowId: firstGrant.windowId, requestId: 'synthetic-check', command: 'editor.snapshot',
    deliveryId: expect.any(String),
    result: {
      tracks: [{ id: 'main', role: 'main', segments: [{ id: 'synthetic-cue', start: 100, end: 900, text: 'unsaved synthetic A' }] }],
      selection: { refs: [{ track_id: 'main', segment_id: 'synthetic-cue' }], current: { track_id: 'main', segment_id: 'synthetic-cue' } },
    },
  });
  expect(other.result.tracks[0].segments[0].text).toBe('synthetic B');
  const probe = await request(firstGrant, 'editor.probe', 'probe-one').then(response => response.json());
  expect(probe).toEqual({ ok: true, windowId: firstGrant.windowId, requestId: 'probe-one',
    deliveryId: expect.any(String), command: 'editor.probe', result: { selectionCount: 1 } });
  for (const reply of await Promise.all([
    request({ windowId: firstGrant.windowId }),
    request({ ...firstGrant, windowId: secondGrant.windowId }),
    request(firstGrant, 'editor.probe', 'origin-present', { Origin: new URL(server.url).origin }),
    request(firstGrant, 'editor.probe', 'bad-origin', { Origin: 'https://untrusted.invalid' }),
    request(firstGrant, 'editor.probe', 'bad-host', { Host: `localhost:${new URL(server.url).port}` }),
    request(firstGrant, 'editor.setText'),
  ])) {
    expect(reply.status).toBe(403);
    expect(reply.headers.get('access-control-allow-origin')).toBeNull();
    expect(await reply.json()).toEqual({ ok: false, code: 'http_403', error: 'forbidden' });
  }
  // The project endpoint adds a localized denial. The bridge only returns its protocol error.
  const projectReply = await request(firstGrant, 'editor.probe', 'legacy-write', {}, 'api/project');
  expect(projectReply.status).toBe(403);
  expect(projectReply.headers.get('access-control-allow-origin')).toBeNull();
  expect(await projectReply.json()).toEqual({
    ok: false, code: 'http_403', error: 'forbidden', messageId: 'system.denied', args: [],
  });
  await expect(cue).toHaveText('unsaved synthetic A');
});

for (const transition of ['switch', 'reload', 'close']) {
  test(`in-flight delivery and grant retire on editor ${transition}`, async ({ page }) => {
    await openEditor(page);
    await importProject(page, 'before transition');
    const pairing = await pair(page);
    let releaseReply;
    const gate = new Promise(resolve => { releaseReply = resolve; });
    await page.route('**/api/agent-bridge/editor/reply', async route => {
      await gate;
      await route.continue().catch(() => {});
    });
    const sending = page.waitForRequest(req => req.url().endsWith('/editor/reply'));
    const pending = request(pairing, 'editor.probe', 'pending');
    try {
      await sending;
      expect((await request(pairing, 'editor.probe', 'concurrent')).status).toBe(409);
      if (transition === 'switch') await importProject(page, 'after transition');
      if (transition === 'reload') await page.reload();
      if (transition === 'close') await page.close();
      expect((await pending).status).toBe(403);
    } finally {
      releaseReply();
    }
    expect((await request(pairing, 'editor.probe', 'stale-probe')).status).toBe(403);
    if (transition === 'switch') {
      const next = await pair(page);
      expect(next.windowId).not.toBe(pairing.windowId);
      const fresh = await request(next).then(response => response.json());
      expect(fresh.result.tracks[0].segments[0].text).toBe('after transition');
    }
  });
}

test('a staged snapshot is not handed off if revoke is unconfirmed and its acknowledgment arrives late', async ({ page }) => {
  await openEditor(page);
  await importProject(page, 'private synthetic cue');
  const pairing = await pair(page, { keepOpen: true });
  const status = page.locator('#agent-bridge-status');
  let markStaged, releaseStage, releaseClose;
  const staged = new Promise(resolve => { markStaged = resolve; });
  const stageGate = new Promise(resolve => { releaseStage = resolve; });
  const closeGate = new Promise(resolve => { releaseClose = resolve; });
  await page.route('**/api/agent-bridge/editor/reply', async route => {
    const response = await route.fetch();
    markStaged(response.status());
    await stageGate;
    await route.fulfill({ response }).catch(() => {});
  });
  await page.route('**/api/agent-bridge/editor/close', async route => {
    await closeGate;
    await route.abort('connectionfailed').catch(() => {});
  });
  const pending = request(pairing);
  try {
    expect(await staged).toBe(200);
    await page.locator('#agent-bridge-revoke').click();
    await expect(status).toContainText('正在等待服务端确认撤销');
    expect(await page.locator('#agent-bridge-pairing').inputValue() === '').toBe(true);
    releaseClose();
    await expect(status).toContainText('服务端撤销尚未确认');
    releaseStage();
    const response = await pending;
    expect(response.status).toBe(504);
    expect(await response.json()).toEqual({ ok: false, code: 'http_504', error: 'editor_unavailable' });
  } finally {
    releaseClose();
    releaseStage();
  }
  await page.unroute('**/api/agent-bridge/editor/close');
  await page.locator('#agent-bridge-retry').click();
  await expect(status).toHaveText('服务端已确认撤销。');
  expect((await request(pairing)).status).toBe(403);
});

test('a commit delayed until after confirmed revoke cannot hand off the staged snapshot', async ({ page }) => {
  await openEditor(page);
  await importProject(page, 'private synthetic cue');
  const pairing = await pair(page, { keepOpen: true });
  let markCommit, releaseCommit, markLate;
  const commitRequested = new Promise(resolve => { markCommit = resolve; });
  const commitGate = new Promise(resolve => { releaseCommit = resolve; });
  const lateResult = new Promise(resolve => { markLate = resolve; });
  await page.route('**/api/agent-bridge/editor/commit', async route => {
    const incoming = route.request();
    // Capture the transport request before failing it at the browser, then
    // forward it to the real server after revoke (an already-in-transit packet).
    const options = { headers: await incoming.allHeaders(), postData: incoming.postDataBuffer() };
    markCommit();
    await commitGate;
    const response = await route.fetch(options).catch(() => null);
    markLate(response?.status());
    await route.abort().catch(() => {});
  });
  const pending = request(pairing);
  try {
    await commitRequested;
    await page.locator('#agent-bridge-revoke').click();
    await expect(page.locator('#agent-bridge-status')).toHaveText('服务端已确认撤销。');
    const response = await pending;
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, code: 'http_403', error: 'forbidden' });
  } finally {
    releaseCommit();
  }
  expect(await lateResult).toBe(403);
});

test('lost replacement pairing response clears old credential and a new pairing is usable', async ({ page }) => {
  await openEditor(page, '?lang=en');
  const old = await pair(page, { keepOpen: true });
  const dialog = page.locator('#agent-bridge-dialog');
  await expect(dialog.getByRole('heading')).toHaveText('External AI connection');
  await expect(dialog.locator('#agent-bridge-form')).toBeHidden();
  await dialog.locator('#agent-bridge-renew').click();
  await expect(dialog.getByText('Local approval code', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/read the main and overlay tracks/)).toBeVisible();
  await expect(dialog.getByText(/Canceling Open Project before choosing a file keeps access/)).toBeVisible();
  await expect(dialog.getByText(/even if it fails or is canceled/)).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: /even if hidden or disabled/ })).not.toBeChecked();
  await dialog.getByText('About revocation and delivery', { exact: true }).click();
  await expect(dialog.getByText(/requests already sent can still be processed/)).toBeVisible();
  await expect(dialog.getByText(/not for end-to-end delivery/)).toBeVisible();
  await expect(dialog.getByText(/client may still be reading/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Authorize this window' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Revoke access' })).toBeVisible();
  let markPair;
  const paired = new Promise(resolve => { markPair = resolve; });
  await page.route('**/api/agent-bridge/editor/pair', async route => {
    markPair((await route.fetch()).status());
    await route.abort('connectionfailed');
  }, { times: 1 });
  await approve(dialog);
  expect(await paired).toBe(200);
  await expect(dialog.locator('#agent-bridge-status')).toHaveText(
    'Pairing did not complete; the server confirmed revocation. You can pair again.');
  expect(await dialog.locator('#agent-bridge-pairing').inputValue() === '').toBe(true);
  await expect(dialog.locator('#agent-bridge-pairing')).toBeHidden();
  expect((await request(old)).status).toBe(403);
  await approve(dialog);
  await expect(dialog.locator('#agent-bridge-pairing')).toBeVisible();
  const next = JSON.parse(await dialog.locator('#agent-bridge-pairing').inputValue());
  expect((await request(next, 'editor.probe')).status).toBe(200);
});

test('canceling the Open Project chooser before selection preserves the same scoped grant from both entry points', async ({ page }) => {
  await openEditor(page);
  const project = createProjectTracks().makeProject([{ id: 'main-cue', start: 0, end: 500, text: 'existing project' }]);
  project.tracks.push({
    id: 'fr', role: 'secondary', name: 'French', enabled: false,
    segments: [{ id: 'fr-cue', start: 0, end: 500, text: 'existing translation' }],
  });
  project.bilingual.active_track_id = 'fr';
  await page.locator('#open-project-file').setInputFiles({
    name: 'chooser-project.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
  });
  const cue = page.locator('.cue[data-idx="0"] .text');
  await expect(cue).toHaveText('existing project');
  await cue.click();
  const grant = await pair(page, { includeSecondary: true });
  const snapshot = async (trackId) => {
    const response = await scoped(grant, 'editor.snapshot', trackId);
    expect(response.status).toBe(200);
    const receipt = await response.json();
    expect(receipt.windowId).toBe(grant.windowId);
    return receipt.result;
  };
  const defaults = await snapshot();
  const bilingual = await snapshot('fr');
  expect(defaults.tracks.map(track => track.id)).toEqual(['main']);
  expect(bilingual.tracks.find(track => track.id === 'fr').segments[0].text).toBe('existing translation');
  for (const entry of ['toolbar', 'palette']) {
    const chooser = page.waitForEvent('filechooser');
    if (entry === 'toolbar') {
      await page.locator('#open-project').click();
    } else {
      await page.locator('#command-palette-open').click();
      await page.locator('#command-palette-query').fill('file.open');
      await page.getByRole('option', { name: /打开工程/ }).click();
    }
    expect(await (await chooser).element().getAttribute('id')).toBe('open-project-file');
    // Chromium opens the real chooser entry; inject its standard no-file cancel event.
    await page.locator('#open-project-file').dispatchEvent('cancel', { bubbles: true });
    expect(await snapshot()).toEqual(defaults);
    expect(await snapshot('fr')).toEqual(bilingual);
    await expect(cue).toHaveText('existing project');
  }
});

test('new-project save chooser cancel after loading begins retires the grant without replacing the project', async ({ page }) => {
  await openEditor(page);
  await importProject(page, 'unchanged synthetic project');
  const grant = await pair(page);
  await page.evaluate(() => {
    window.showSaveFilePicker = () => new Promise((_, reject) => {
      window.cancelSyntheticProjectSave = () => reject(new DOMException('Synthetic cancellation', 'AbortError'));
    });
  });
  const closed = page.waitForResponse(response => response.url().endsWith('/editor/close') && response.ok());
  page.once('dialog', prompt => prompt.accept());
  await page.locator('#new-project').click();
  await page.waitForFunction(() => typeof window.cancelSyntheticProjectSave === 'function');
  await closed;
  expect((await request(grant, 'editor.probe')).status).toBe(403);
  await page.evaluate(() => window.cancelSyntheticProjectSave());
  const dialog = await openPairing(page);
  await expect(dialog.locator('#agent-bridge-status')).toHaveText('服务端已确认撤销。');
  await dialog.locator('#agent-bridge-close').click();
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('unchanged synthetic project');
});

test('failed project open pauses and retires the grant even when the original project remains', async ({ page }) => {
  await openEditor(page);
  await importProject(page, 'unchanged synthetic project');
  const old = await pair(page);
  await page.locator('#open-project-file').setInputFiles({
    name: 'invalid.mosp', mimeType: 'application/json', buffer: Buffer.from('{broken'),
  });
  const dialog = await openPairing(page);
  await expect(dialog.locator('#agent-bridge-status')).toHaveText('服务端已确认撤销。');
  expect((await request(old)).status).toBe(403);
  await dialog.locator('#agent-bridge-close').click();
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('unchanged synthetic project');
});

test('idle tabs do not register and capacity failure is explicit', async ({ page, context }) => {
  const idle = await context.newPage();
  let idleRegistrations = 0;
  idle.on('request', req => { if (req.url().endsWith('/editor/register')) idleRegistrations += 1; });
  await openEditor(idle);
  await openEditor(page);
  // Directly fill the bounded relay with approved reservations from a real
  // editor context. No lease renewal is sent for these test reservations.
  let markRegistration;
  const access = new Promise(resolve => { markRegistration = resolve; });
  await page.route('**/api/agent-bridge/editor/register', async route => {
    const req = route.request();
    markRegistration(await req.headerValue('x-maw-request-token'));
    await route.abort('connectionfailed');
  }, { times: 1 });
  const dialog = await openPairing(page);
  await approve(dialog);
  const pageToken = await access;
  await expect(dialog.locator('#agent-bridge-status')).toContainText('未建立可用配对');
  const reservations = await page.evaluate(async ({ code, token }) => {
    const keys = [];
    for (let i = 0; i < 16; i += 1) {
      const reply = await fetch('/api/agent-bridge/editor/register', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': token },
        body: JSON.stringify({ approval: code }),
      });
      if (reply.ok) keys.push(await reply.json());
    }
    return keys;
  }, { code: approval, token: pageToken });
  try {
    expect(reservations.length).toBe(16);
    await approve(dialog);
    await expect(dialog.locator('#agent-bridge-status')).toContainText('已达配对窗口上限');
    expect(idleRegistrations).toBe(0);
  } finally {
    await page.evaluate(async ({ reservations, token }) => {
      await Promise.all(reservations.map(keys => fetch('/api/agent-bridge/editor/close', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': token },
        body: JSON.stringify(keys),
      })));
    }, { reservations, token: pageToken });
  }
  await approve(dialog);
  await expect(dialog.locator('#agent-bridge-pairing')).toBeVisible();
});

function scoped(pairing, command, secondaryTrackId) {
  return request(pairing, command, undefined, {}, agentPath, secondaryTrackId === undefined ? {} : { secondaryTrackId });
}

test.describe('three-track editor authorization', () => {
  // Use the real editor fixture entry only to select a CueRef on a hidden track;
  // all pairings, commands and replies use the same HTTP routes as production.
  test.use({ useProductionEditor: false });

  test('filters tracks, selection and probe consistently, including hidden bilingual cues', async ({ page }) => {
    await openEditor(page);
    const main = { id: 'cue-main', start: 0, end: 500, text: 'main synthetic' };
    const overlay = { id: 'cue-overlay', start: 0, end: 500, text: 'overlay synthetic' };
    const secondary = { id: 'cue-fr', start: 0, end: 500, text: 'hidden secondary synthetic' };
    const project = createProjectTracks().makeProject([main]);
    project.tracks.push(
      { id: 'overlay', role: 'overlay', name: 'Overlay', enabled: true, segments: [overlay] },
      { id: 'fr', role: 'secondary', name: 'Translation', enabled: false,
        preview_visible: false, segments: [secondary] },
    );
    project.bilingual.active_track_id = 'fr';
    project.bilingual.display_mode = 'main';
    await page.locator('#open-project-file').setInputFiles({
      name: 'three-tracks.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
    });
    await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText(main.text);
    const chosen = ['main', 'overlay', 'fr'].map((id, i) => ({
      track_id: id, segment_id: [main, overlay, secondary][i].id,
    }));
    const select = (refs, current) => page.evaluate(({ refs, current }) => MaweState.selection.replaceRefs(refs, current),
      { refs, current });
    const activate = ref => page.evaluate(value => MaweState.selection.activateRef(value), ref);
    const focused = () => page.evaluate(() => MaweState.selection.getCurrentCueRef());
    const publicRefs = chosen.slice(0, 2);
    await select(publicRefs, chosen[0]);
    const ordinary = await pair(page);
    const snapshot = async (grant, trackId) => {
      const response = await scoped(grant, 'editor.snapshot', trackId);
      expect(response.status).toBe(200);
      return (await response.json()).result;
    };
    const count = async (grant, trackId) => {
      const response = await scoped(grant, 'editor.probe', trackId);
      expect(response.status).toBe(200);
      return (await response.json()).result.selectionCount;
    };
    const defaults = await snapshot(ordinary);
    expect(defaults.tracks.map(track => track.id)).toEqual(['main', 'overlay']);
    expect(defaults.selection).toEqual({ refs: publicRefs, current: chosen[0] });
    expect(await count(ordinary)).toBe(2);
    // Change only out-of-scope selection and focus, interleaving the hidden
    // ref without changing the relative order of the two published refs.
    await select([chosen[0], chosen[2], chosen[1]], chosen[0]);
    expect(await snapshot(ordinary)).toEqual(defaults);
    expect(await count(ordinary)).toBe(2);
    await activate(chosen[2]);
    expect(await focused()).toEqual(chosen[2]);
    expect(await snapshot(ordinary)).toEqual(defaults);
    expect(await count(ordinary)).toBe(2);
    expect(await focused()).toEqual(chosen[2]);  // The bridge did not change the live selection.
    for (const command of ['editor.snapshot', 'editor.probe']) {
      for (const trackId of ['fr', 'unknown']) {
        const response = await scoped(ordinary, command, trackId);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ ok: false, code: 'http_403', error: 'forbidden' });
      }
    }

    await select(chosen, chosen[2]);
    const authorized = await pair(page, { includeSecondary: true });
    expect((await scoped(ordinary, 'editor.probe')).status).toBe(403);
    expect(await snapshot(authorized)).toEqual(defaults);
    expect(await snapshot(authorized, 'unknown')).toEqual(defaults);
    expect(await snapshot(authorized, 'overlay')).toEqual(defaults);
    expect(await count(authorized, 'unknown')).toBe(2);
    const optedIn = await snapshot(authorized, 'fr');
    expect(optedIn.tracks.find(track => track.id === 'fr')).toEqual({
      id: 'fr', role: 'secondary', segments: [secondary],
    });
    expect(optedIn.selection).toEqual({ refs: chosen, current: chosen[0] });
    expect(await count(authorized, 'fr')).toBe(3);
    await activate(chosen[1]);
    expect(await snapshot(authorized, 'fr')).toEqual(optedIn);
    expect(await count(authorized, 'fr')).toBe(3);
    expect(await focused()).toEqual(chosen[1]);

    await select([chosen[2]], chosen[2]);
    expect((await snapshot(authorized)).selection).toEqual({ refs: [], current: null });
    expect(await count(authorized)).toBe(0);
    expect((await snapshot(authorized, 'fr')).selection).toEqual({ refs: [chosen[2]], current: chosen[2] });
    expect(await count(authorized, 'fr')).toBe(1);
    await select([], null);
    expect((await snapshot(authorized, 'fr')).selection).toEqual({ refs: [], current: null });
    expect(await count(authorized, 'fr')).toBe(0);

    await importProject(page, 'new synthetic project');
    expect((await scoped(authorized, 'editor.snapshot', 'fr')).status).toBe(403);
    const fresh = await pair(page);
    expect((await scoped(fresh, 'editor.snapshot', 'fr')).status).toBe(403);
    expect((await snapshot(fresh)).tracks.map(track => track.id)).toEqual(['main']);
  });
});

test('the production role-swap action changes which track is in the default scope', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openEditor(page);
  const project = createProjectTracks().makeProject([{ id: 'first', start: 0, end: 500, text: 'original main' }]);
  project.tracks.push({ id: 'fr', role: 'secondary', name: 'Translation', enabled: true,
    segments: [{ id: 'second', start: 0, end: 500, text: 'promoted main' }] });
  project.bilingual.active_track_id = 'fr';
  await page.locator('#open-project-file').setInputFiles({
    name: 'role-swap.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
  });
  const cue = page.locator('.cue[data-idx="0"] .text');
  await expect(cue).toHaveText('original main');
  await cue.click();  // Leave the original main cue in the editor panel.
  const grant = await pair(page, { includeSecondary: true });
  const snapshot = async trackId => (await (await scoped(grant, 'editor.snapshot', trackId)).json()).result;
  expect((await snapshot()).tracks.map(({ id, role }) => [id, role])).toEqual([['main', 'main']]);
  expect((await snapshot('fr')).tracks.find(track => track.id === 'fr').segments[0].text).toBe('promoted main');

  await openSettingsPage(page, 'multi-subtitle');
  await page.locator('#multi-subtitle-swap').click();
  await closeSettingsPanels(page);
  expect(errors).toEqual([]);
  const swapped = await snapshot();
  expect(swapped.tracks).toEqual([{
    id: 'fr', role: 'main', segments: [{ id: 'second', start: 0, end: 500, text: 'promoted main' }],
  }]);
  expect(swapped.selection).toEqual({ refs: [], current: null });
  expect((await snapshot('main')).tracks.find(track => track.id === 'main').segments[0].text).toBe('original main');
  await expect(cue).toHaveText('promoted main');
  await cue.click();
  expect((await (await scoped(grant, 'editor.probe')).json()).result.selectionCount).toBe(1);
});

test('a live-server lease expires if the bilingual pairing loses contact', async ({ page }) => {
  await openEditor(page);
  const pairing = await pair(page, { keepOpen: true, includeSecondary: true });
  expect((await scoped(pairing, 'editor.probe', 'fr')).status).toBe(200);
  await page.route('**/api/agent-bridge/editor/close', route => route.abort('connectionfailed'));
  await page.route('**/api/agent-bridge/editor/poll', route => route.abort('connectionfailed'));
  await expect(page.locator('#agent-bridge-status')).toContainText('服务端撤销尚未确认');
  // Keep close undelivered: after the actual server lease expires, old scoped
  // and ordinary requests both fail even with the correct pairing credential.
  await expect.poll(async () => (await scoped(pairing, 'editor.probe', 'fr')).status, { timeout: 20_000 }).toBe(403);
  expect((await scoped(pairing, 'editor.snapshot')).status).toBe(403);
});
