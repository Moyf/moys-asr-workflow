// 拖入打开工程回归：空编辑器中同时拖入工程与媒体时，媒体必须随工程
// 自动加载（不再弹出「选择关联媒体」要求重选）；仅拖入工程时仍应弹窗提示。
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import {
  cleanupTempDir,
  disableOnboarding,
  findFreePort,
  buildBrowserEditorFixture,
  generateProjectJson,
  generateWav,
  makeTempDir,
  openSettingsPage,
  startStaticServer,
} from './helpers.mjs';

let tempDir;
let server;
let projectPath;
let mediaPath;
const { getExtensionTrack } = createUtilsModule();

test.beforeEach(async ({ page }) => disableOnboarding(page));

test.beforeAll(async () => {
  tempDir = makeTempDir('opendrop');
  mediaPath = join(tempDir, 'synthetic.wav');
  projectPath = join(tempDir, 'project.json');
  // 短媒体即可：只验证加载链路，不校验波形时长一致性。
  generateWav(mediaPath, 5);
  generateProjectJson(projectPath);
  server = await startStaticServer(buildBrowserEditorFixture(join(tempDir, 'blank.html')), await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

function dropFiles(page, files) {
  return page.evaluateHandle((fileSpecs) => {
    const dt = new DataTransfer();
    for (const spec of fileSpecs) {
      const bytes = Uint8Array.from(atob(spec.base64), (char) => char.charCodeAt(0));
      dt.items.add(new File([bytes], spec.name, { type: spec.type }));
    }
    return dt;
  }, files).then((dataTransfer) => page.dispatchEvent('body', 'drop', { dataTransfer }));
}

// 33c6d8cc 起 buildJson 无条件写入派生的 start_frame/end_frame（毫秒字段是
// 语义真源，帧字段随保存重新计算）；深比较只保留毫秒语义字段。
function stripDerivedFrameFields(items) {
  return items.map(({ start_frame, end_frame, ...item }) => item);
}

function projectSpec(name = 'project.json') {
  return { name, type: 'application/json', base64: readFileSync(projectPath).toString('base64') };
}

function mediaSpec() {
  return { name: 'synthetic.wav', type: 'audio/wav', base64: readFileSync(mediaPath).toString('base64') };
}

test('dropping project and media together auto-loads the media without prompting', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [projectSpec(), mediaSpec()]);

  await expect(page.locator('#media-name')).toHaveText('synthetic.wav');
  await expect(page.locator('#project-media-modal')).not.toHaveClass(/show/);
  const playerSrc = await page.evaluate(() => document.getElementById('player').currentSrc);
  expect(playerSrc.startsWith('blob:')).toBe(true);
});

test('dropping only a project still prompts to pick the associated media', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [projectSpec()]);

  await expect(page.locator('#project-media-modal')).toHaveClass(/show/);
});

test('opening and serializing a project preserves script alignment metadata', async ({ page }) => {
  const scriptAlignment = {
    schema: 'moy.asr.script_alignment.v1',
    selected: [{ lineId: 'line-001', candidateId: 'candidate-001' }],
    removedGapCount: 1,
  };
  const alignedProject = {
    media: '',
    segments: [{ id: 'main-001', start: 100, end: 1900, text: 'aligned' }],
    script_alignment: scriptAlignment,
  };
  const alignedSpec = {
    name: 'aligned.mosp',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(alignedProject), 'utf8').toString('base64'),
  };

  await page.goto(server.url);
  await dropFiles(page, [alignedSpec]);
  await expect(page.locator('#json-name')).toHaveText('aligned.mosp');

  const serialized = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(serialized.script_alignment).toEqual(scriptAlignment);
});

test('opening and serializing a legacy project writes v2 and preserves transcription metadata', async ({ page }) => {
  const project = {
    media: '',
    language: 'en',
    language_source: 'detected',
    split_mode: 'word',
    asr_limits: { max_len: 23, max_words: 9 },
    timestamp_granularity: 'segment',
    future_optional_metadata: { producer: 'research-build' },
    segments: [{ start: 100, end: 1900, text: 'metadata' }],
  };
  const spec = {
    name: 'metadata.mosp',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  };

  await page.goto(server.url);
  await dropFiles(page, [spec]);
  await expect(page.locator('#json-name')).toHaveText('metadata.mosp');

  const serialized = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(serialized.schema).toBe('moy.asr.project.v2');
  const main = serialized.tracks.find(track => track.role === 'main');
  expect(main.language_source).toBe('detected');
  expect(main.split_mode).toBe('word');
  expect(main.timestamp_granularity).toBe('segment');
  expect(serialized.asr_limits).toEqual(project.asr_limits);
  expect(serialized.future_optional_metadata).toEqual({ producer: 'research-build' });
});

test('opening a v1.5 project keeps group membership when saved', async ({ page }) => {
  const project = {
    schema: 'moy.asr.project.v1.5', media: '',
    segments: [{ id: 'source', start: 100, end: 1900, text: '你好', color_group_id: 'color-1' }],
    subtitle_groups: { next_id: 2, color: [{ id: 'color-1', value: { name: 'red' } }], sticker: [] },
  };
  const spec = { name: 'v15.mosp', type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64') };
  await page.goto(server.url);
  await dropFiles(page, [spec]);
  await expect(page.locator('#json-name')).toHaveText('v15.mosp');
  const saved = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  const main = saved.tracks.find(track => track.role === 'main');
  expect(main.segments[0].color_group_id).toBe('color-1');
  expect(saved.subtitle_groups.color[0].value.name).toBe('red');
});

test('opening an unknown project schema is rejected without replacing the current project', async ({ page }) => {
  const futureProject = {
    schema: 'moy.asr.project.v99',
    subtitle_groups: { color: [], sticker: [] },
    media: '',
    segments: [{ id: 'future-cue', start: 100, end: 1900, text: 'future' }],
  };
  const spec = {
    name: 'future.mosp',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(futureProject), 'utf8').toString('base64'),
  };

  await page.goto(server.url);
  const before = await page.evaluate(() => JSON.stringify(MaweBoot.DATA));
  await dropFiles(page, [spec]);

  await expect(page.locator('#hint-stack')).toContainText('$.schema: unsupported project schema');
  expect(await page.evaluate(() => JSON.stringify(MaweBoot.DATA))).toBe(before);
});

test('dropping a project over an existing project asks before offering open or extension choices', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [projectSpec()]);
  await expect(page.locator('#project-media-modal')).toHaveClass(/show/);
  await page.locator('#project-media-later').click();

  await page.locator('.cue[data-idx="0"]').click();
  await page.locator('#cue-panel-text').fill('未保存改动');

  const dialogs = [];
  page.on('dialog', async (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() });
    await dialog.accept();
  });
  await dropFiles(page, [projectSpec('replacement.mosp')]);

  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0].type).toBe('confirm');
  expect(dialogs[0].message).toContain('是否继续处理此工程文件');
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-import-replace')).toHaveText('打开工程');
  await expect(page.locator('#multi-subtitle-import-extension'))
    .toHaveText('使用工程字幕作为副字幕');
  await expect(page.locator('#multi-subtitle-import-replace')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#multi-subtitle-import-result-confirm')).toHaveText('打开');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('未保存改动');
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await expect(page.locator('#multi-subtitle-import-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#project-media-modal')).toHaveClass(/show/);
});

function projectFileSpec(name, project) {
  return { name, type: 'application/json', base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64') };
}

function srtSpec(name, text) {
  return { name, type: 'text/plain', base64: Buffer.from(text, 'utf8').toString('base64') };
}

// 已有副轨的工程：拖入第二个工程时默认选中打开工程，两个选项互斥。
const projectWithExtensionTrack = {
  media: '',
  segments: [
    { id: 'main-001', start: 100, end: 1900, text: '主字幕一' },
    { id: 'main-002', start: 2100, end: 3900, text: '主字幕二' },
  ],
  multi_subtitle: {
    schema: 'moy.asr.multi_subtitle.v1',
    enabled: true,
    display_mode: 'both',
    tracks: [{
      id: 'extension-1', role: 'extension', name: '旧副轨', language: '', split_mode: 'continuous',
      segments: [{ id: 'extension-001', start: 100, end: 1900, text: '旧副字幕' }],
    }],
    bindings: [],
  },
};

test('project import choices stay mutually exclusive and the confirm button follows the chosen action', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(server.url);
  await dropFiles(page, [projectFileSpec('existing.mosp', projectWithExtensionTrack)]);
  await expect(page.locator('#json-name')).toHaveText('existing.mosp');

  await dropFiles(page, [projectFileSpec('replacement.mosp', {
    media: '',
    segments: [{ start: 100, end: 1900, text: '新主字幕' }],
  })]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);

  const replaceButton = page.locator('#multi-subtitle-import-replace');
  const extensionButton = page.locator('#multi-subtitle-import-extension');
  const confirmButton = page.locator('#multi-subtitle-import-result-confirm');
  const choices = page.getByRole('group', { name: '请选择你要执行的行为：' });
  await expect(replaceButton).toHaveText('打开工程');
  await expect(extensionButton).toHaveText('使用工程字幕作为副字幕');
  await expect(replaceButton).toHaveAttribute('aria-pressed', 'true');
  await expect(extensionButton).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#multi-subtitle-import-title')).toBeFocused();
  await expect(choices).toHaveCSS('display', 'grid');
  await expect(replaceButton).toHaveCSS('border-top-width', '0px');
  await expect(extensionButton).toHaveCSS('border-top-width', '0px');
  await expect(confirmButton).toBeEnabled();
  await expect(confirmButton).toHaveText('打开');

  // 有副轨时选「使用工程字幕作为副字幕」：实际动作仍是替换副轨，但绝不是打开工程。
  await page.keyboard.press('Tab');
  await expect(replaceButton).toBeFocused();
  await expect(replaceButton).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Tab');
  await expect(extensionButton).toBeFocused();
  await page.keyboard.press('Space');
  await expect(extensionButton).toHaveAttribute('aria-pressed', 'true');
  await expect(replaceButton).toHaveAttribute('aria-pressed', 'false');
  await expect(confirmButton).toHaveText('导入');
  await expect(confirmButton).toBeEnabled();

  await replaceButton.click();
  await expect(replaceButton).toHaveAttribute('aria-pressed', 'true');
  await expect(extensionButton).toHaveAttribute('aria-pressed', 'false');
  await expect(confirmButton).toHaveText('打开');

  await extensionButton.click();
  await expect(extensionButton).toHaveAttribute('aria-pressed', 'true');
  await expect(replaceButton).toHaveAttribute('aria-pressed', 'false');
  await expect(confirmButton).toHaveText('导入');

  // 确认结果必须是「使用工程字幕作为副字幕」：只替换副轨，主轨与工程名不变。
  await confirmButton.click();
  await expect(page.locator('#multi-subtitle-import-modal')).not.toHaveClass(/show/);
  const committed = await page.evaluate(() => ({
    name: document.getElementById('json-name').textContent,
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text),
    trackIds: MaweBoot.DATA.tracks.filter(track => track.role === 'secondary').map(track => track.id),
    tracks: MaweBoot.DATA.tracks.filter(track => track.role === 'secondary').map(track => track.segments.map(segment => segment.text)),
    bindings: MaweBoot.DATA.bindings.length,
  }));
  expect(committed).toEqual({
    name: 'existing.mosp',
    main: ['主字幕一', '主字幕二'],
    // 替换副轨保留原轨道身份，不新增第二条轨道。
    trackIds: ['extension-1'],
    tracks: [['新主字幕']],
    bindings: 1,
  });
});

test('cancelling and reopening selects Open project again without switching until confirmed', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(server.url);
  await dropFiles(page, [projectFileSpec('existing.mosp', projectWithExtensionTrack)]);
  await expect(page.locator('#json-name')).toHaveText('existing.mosp');

  await dropFiles(page, [projectFileSpec('cancelled.mosp', {
    media: '',
    segments: [{ start: 0, end: 1000, text: '取消的主字幕' }],
  })]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-cancel').click();
  await expect(page.locator('#multi-subtitle-import-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#json-name')).toHaveText('existing.mosp');
  expect(await page.evaluate(() => MaweMultiImport.pendingMultiImport)).toBeNull();
  await expect(page.locator('#multi-subtitle-import-replace')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#multi-subtitle-import-extension')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#multi-subtitle-import-result-confirm')).toBeDisabled();
  await expect(page.locator('#multi-subtitle-import-result-confirm')).toHaveText('导入');

  await dropFiles(page, [projectFileSpec('opened.mosp', {
    media: '',
    segments: [{ start: 0, end: 1000, text: '打开后的主字幕' }],
  })]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-import-replace')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#multi-subtitle-import-extension')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#json-name')).toHaveText('existing.mosp');
  await expect(page.locator('#multi-subtitle-import-result-confirm')).toHaveText('打开');
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await expect(page.locator('#multi-subtitle-import-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#json-name')).toHaveText('opened.mosp');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['打开后的主字幕']);
});

test('import choice buttons and confirm label follow the editor language', async ({ page }) => {
  page.on('dialog', dialog => dialog.accept());
  await page.goto(server.url);
  await dropFiles(page, [projectFileSpec('existing.mosp', projectWithExtensionTrack)]);
  await expect(page.locator('#json-name')).toHaveText('existing.mosp');
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));

  await dropFiles(page, [projectFileSpec('translated.mosp', {
    media: '',
    segments: [{ start: 100, end: 1900, text: 'new main subtitle' }],
  })]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);

  const replaceButton = page.locator('#multi-subtitle-import-replace');
  const extensionButton = page.locator('#multi-subtitle-import-extension');
  const confirmButton = page.locator('#multi-subtitle-import-result-confirm');
  await expect(replaceButton).toHaveText('Open project');
  await expect(extensionButton).toHaveText('Use project subtitles as secondary subtitles');

  await page.setViewportSize({ width: 320, height: 700 });
  await expect(page.getByRole('dialog', { name: 'Import subtitles' })).toBeInViewport({ ratio: 1 });
  const choices = page.getByRole('group', { name: 'Choose what to do:' });
  expect(await choices.evaluate(element => element.scrollWidth)).toBe(await choices.evaluate(element => element.clientWidth));
  await expect(extensionButton).toBeInViewport({ ratio: 1 });
  await expect(replaceButton).toHaveAttribute('aria-pressed', 'true');
  await expect(confirmButton).toHaveText('Open');
  await extensionButton.click();
  await expect(confirmButton).toHaveText('Import');

  // 英文模式下取消再重开：恢复默认的「打开工程」和英文确认文案。
  await page.locator('#multi-subtitle-import-result-cancel').click();
  await dropFiles(page, [projectFileSpec('reopened.mosp', {
    media: '',
    segments: [{ start: 100, end: 1900, text: 'reopened main subtitle' }],
  })]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await expect(replaceButton).toHaveText('Open project');
  await expect(extensionButton).toHaveText('Use project subtitles as secondary subtitles');
  await expect(replaceButton).toHaveAttribute('aria-pressed', 'true');
  await expect(confirmButton).toBeEnabled();
  await expect(confirmButton).toHaveText('Open');
});

test('re-importing an SRT over an existing secondary track keeps the replace option selected', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [projectFileSpec('existing.mosp', projectWithExtensionTrack)]);
  await expect(page.locator('#json-name')).toHaveText('existing.mosp');

  await dropFiles(page, [srtSpec('replacement.srt', [
    '1',
    '00:00:00,100 --> 00:00:01,900',
    '替换后的副字幕',
    '',
  ].join('\n'))]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);

  const replaceButton = page.locator('#multi-subtitle-import-replace');
  const extensionButton = page.locator('#multi-subtitle-import-extension');
  const confirmButton = page.locator('#multi-subtitle-import-result-confirm');
  await expect(replaceButton).toHaveText('替换副轨');
  await expect(extensionButton).toBeHidden();
  await expect(replaceButton).toHaveAttribute('aria-pressed', 'true');
  await expect(extensionButton).toHaveAttribute('aria-pressed', 'false');
  await expect(confirmButton).toBeEnabled();
  await expect(confirmButton).toHaveText('导入');

  await confirmButton.click();
  await expect(page.locator('#multi-subtitle-import-modal')).not.toHaveClass(/show/);
  const committed = await page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text),
    tracks: MaweBoot.DATA.tracks.filter(track => track.role === 'secondary').map(track => track.segments.map(segment => segment.text)),
  }));
  expect(committed).toEqual({ main: ['主字幕一', '主字幕二'], tracks: [['替换后的副字幕']] });
});

test('can use a dropped project subtitle as an extension and preserve optional items through a swap round trip', async ({ page }) => {
  const sourceProject = {
    media: '',
    segments: [{
      id: 'source-main-001',
      start: 100,
      end: 1900,
      text: '带字词时间码的副字幕',
      items: [{ text: '带字词时间码的副字幕', start: 100, end: 1900 }],
    }],
  };
  const sourceSpec = {
    name: 'translation.mosp',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(sourceProject), 'utf8').toString('base64'),
  };

  await page.goto(server.url);
  await dropFiles(page, [projectSpec()]);
  await expect(page.locator('#project-media-modal')).toHaveClass(/show/);
  await page.locator('#project-media-later').click();

  await dropFiles(page, [sourceSpec]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-import-result-confirm')).toHaveText('打开');
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const imported = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(stripDerivedFrameFields(getExtensionTrack(imported).segments[0].items)).toEqual([
    { text: '带字词时间码的副字幕', start: 100, end: 1900 },
  ]);

  // 双语字幕设置自 #218 起是工程设置里独立的「双语字幕」页；交换按钮在该页的「字幕管理」区。
  await openSettingsPage(page, 'multi-subtitle');
  await page.locator('#multi-subtitle-swap').click();
  await page.locator('#multi-subtitle-swap').click();

  const roundTripped = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(stripDerivedFrameFields(getExtensionTrack(roundTripped).segments[0].items)).toEqual([
    { text: '带字词时间码的副字幕', start: 100, end: 1900 },
  ]);
});

test('deferring media on a browser import does not show unconfirmed analysis', async ({ page }) => {
  await page.goto(server.url);
  await page.waitForFunction(() => window.MaweBoot?.DATA && window.MaweCoreState?.waveformEditor);
  const incoming = {
    media: 'missing.wav', browser_media_reference: { needs_relink: true },
    segments: [{ start: 100, end: 1100, text: '保留文字' }],
    waveform: { stale: true }, spectral: { stale: true }, loudness: { stale: true },
  };
  await dropFiles(page, [projectFileSpec('pending.mosp', incoming)]);
  await expect(page.locator('#json-name')).toHaveText('pending.mosp');
  await page.locator('#project-media-later').click();
  await expect(page.locator('#project-media-modal')).not.toHaveClass(/show/);
  const status = await page.evaluate(() => {
    const data = MaweBoot.DATA;
    return [data.browser_media_reference?.needs_relink, Boolean(data.waveform || data.spectral || data.loudness),
      AsrEditorUtils.getMainTrack(data).segments[0].text];
  });
  expect(status).toEqual([true, false, '保留文字']);
});
