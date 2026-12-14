import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const builder = fileURLToPath(new URL('../../tools/verification-checklist/build.py', import.meta.url));
const example = fileURLToPath(new URL('../../tools/verification-checklist/examples/checklist.json', import.meta.url));

function generate(testInfo, update = () => {}, format = 'json', classic = true, guide = null) {
  const source = JSON.parse(readFileSync(example, 'utf8'));
  update(source);
  const data = testInfo.outputPath('source.json');
  const output = testInfo.outputPath('checklist.html');
  writeFileSync(data, JSON.stringify(source), 'utf8');
  const run = args => execFileSync(process.env.MAW_E2E_PYTHON || 'python', [builder, ...args], {
    env: { ...process.env, PYTHONUTF8: '1' }, timeout: 15_000, maxBuffer: 64 * 1024,
  });
  let input = data;
  if (format === 'markdown') {
    input = testInfo.outputPath('source.checklist.md');
    run(['--to-md', data, '--meta', 'task=checklist-regression', '--meta', 'status=pending', '--output', input]);
    run(['--check', input]);
  }
  const guidePath = testInfo.outputPath('guide.json');
  if (guide) writeFileSync(guidePath, JSON.stringify(guide));
  run([...(guide ? ['--guide', guidePath] : []), ...(classic ? ['--classic'] : []), '--data', input, '--output', output]);
  return pathToFileURL(output).href;
}

test('JSON checklist preserves progress and notes and exports pending and noted IDs', async ({ page }, testInfo) => {
  const errors = [], external = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
  await page.goto(generate(testInfo));
  await expect(page.locator('#num')).toHaveText('0 / 2');
  await expect(page.locator('#toc a')).toHaveCount(3);
  await expect(page.locator('#export-scope')).toHaveValue('unconfirmed');
  await page.locator('#manual-persistence').check();
  const first = page.locator('#manual .item').first();
  await first.locator('.note-toggle').click();
  await first.locator('textarea').fill('第一行\n<script>仅为备注文本</script>');
  await page.reload();
  await expect(page.locator('#manual-persistence')).toBeChecked();
  await expect(first.locator('textarea')).toHaveValue('第一行\n<script>仅为备注文本</script>');
  await expect(page.locator('#num')).toHaveText('1 / 2');
  await page.locator('#export-scope').selectOption('unconfirmed');
  const downloaded = page.waitForEvent('download');
  await page.locator('#export-json').click();
  const download = await downloaded;
  const result = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(result.schema).toBe('maw.verification-checklist.v1');
  expect(result.summary.exported).toBe(2);
  expect(result.sections[0].items.map(item => item.id)).toEqual(['manual-persistence', 'manual-export']);
  expect(result.sections[0].items[0].confirmed).toBe(true);
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});

test('Markdown source generates unchecked items with the same default export behavior', async ({ page }, testInfo) => {
  await page.goto(generate(testInfo, source => {
    for (const section of source.sections) {
      delete section.open;
      for (const block of section.blocks) if (block.type === 'text') block.type = 'note';
    }
  }, 'markdown'));
  await expect(page.locator('#num')).toHaveText('0 / 2');
  await expect(page.locator('#manual-persistence')).not.toBeChecked();
  await expect(page.locator('#export-scope')).toHaveValue('unconfirmed');
  await expect(page.locator('#auto-collapse-completed')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.item-copy')).toHaveCount(2);
});

test('default auto-collapse preserves an explicitly disabled preference after reload', async ({ page }, testInfo) => {
  await page.goto(generate(testInfo));
  const toggle = page.locator('#auto-collapse-completed');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#manual-persistence').check();
  await page.locator('#manual-export').check();
  await expect(page.locator('#manual')).not.toHaveAttribute('open');
  await expect(page.locator('#export-json')).toBeDisabled();
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.locator('#expand').click();
  await page.locator('#manual-export').uncheck();
  await page.locator('#manual-export').check();
  await expect(page.locator('#manual')).toHaveAttribute('open', '');
  const item = page.locator('#manual .item').first();
  await item.locator('.note-toggle').click();
  await item.locator('textarea').fill('已确认但仍有反馈');
  for (const id of ['export-json', 'export-md', 'copy-md']) {
    await expect(page.locator(`#${id}`)).toBeEnabled();
  }
  await item.locator('textarea').fill(' \n\t ');
  for (const id of ['export-json', 'export-md', 'copy-md']) {
    await expect(page.locator(`#${id}`)).toBeDisabled();
  }
});

test('reset cancellation preserves checks, ignored groups and notes; acceptance clears only progress', async ({ page }, testInfo) => {
  await page.goto(generate(testInfo));
  await page.locator('#manual-persistence').check();
  const item = page.locator('#manual .item').first();
  await item.locator('.note-toggle').click();
  await item.locator('textarea').fill('保留的备注');
  await page.locator('#manual summary').hover();
  await page.locator('#manual .sec-ignore').click();
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#reset').click();
  await expect(page.locator('#manual-persistence')).toBeChecked();
  await expect(page.locator('#manual')).toHaveClass(/ignored/);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).toBe(before);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#reset').click();
  await expect(page.locator('#manual-persistence')).not.toBeChecked();
  await expect(page.locator('#manual')).not.toHaveClass(/ignored/);
  await page.reload();
  await expect(item.locator('textarea')).toHaveValue('保留的备注');
});

test('copy uses item text only and reports clipboard rejection', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.copiedItem = text; },
    } });
  });
  await page.goto(generate(testInfo));
  const item = page.locator('#manual .item').first();
  const purpose = (await item.locator('.item-purpose').textContent()).trim();
  await item.locator('.note-toggle').click();
  await item.locator('textarea').fill('备注不能混入复制文本');
  await item.locator('.item-copy').click();
  const copied = await page.evaluate(() => window.copiedItem);
  expect(copied.split('\n')[0]).toBe(purpose);
  expect(copied).toContain('（操作）');
  expect(copied).toContain('（预期）');
  expect(copied).not.toContain('备注不能混入复制文本');
  await expect(page.locator('#manual-persistence')).not.toBeChecked();
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('denied'); }; });
  await item.locator('.item-copy').click();
  await expect(page.locator('#save-status')).toContainText('复制失败');
});

test('clipboard failure preserves an existing storage warning and in-memory notes', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(Storage.prototype, 'setItem', { value() { throw new Error('storage blocked'); } });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async () => { throw new Error('clipboard denied'); },
    } });
  });
  await page.goto(generate(testInfo));
  const item = page.locator('#manual .item').first();
  await item.locator('.note-toggle').click();
  await item.locator('textarea').fill('存储失败仍保留的备注');
  const status = page.locator('#save-status');
  await expect(status).toContainText('本机存储不可用');
  await item.locator('.item-copy').click();
  await expect(status).toContainText('本机存储不可用');
  await expect(status).toContainText('请导出 JSON');
  await expect(status).toContainText('复制失败');
  await expect(status).toHaveClass(/warning/);
  await expect(item.locator('textarea')).toHaveValue('存储失败仍保留的备注');
  await page.locator('#manual-persistence').check();
  await expect(status).toContainText('本机存储不可用');
  await page.evaluate(() => { document.execCommand = () => false; });
  await page.locator('#copy-md').click();
  await expect(status).toContainText('本机存储不可用');
  await expect(status).toContainText('导出 Markdown');
  await expect(status).toContainText('复制失败');
});

test('markdown export mirrors confirmations and notes and disables with no exportable items', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.goto(generate(testInfo));
  await expect(page.locator('#export-md')).toBeVisible();
  await expect(page.locator('#copy-md')).toBeVisible();
  await page.locator('#manual-persistence').check();
  const first = page.locator('#manual .item').first();
  await first.locator('.note-toggle').click();
  await first.locator('textarea').fill('第一行\n<script>仅为备注文本</script>');
  await page.locator('#export-scope').selectOption('all');

  const downloaded = page.waitForEvent('download');
  await page.locator('#export-md').click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toMatch(/-全部-\d{4}-\d{2}-\d{2}\.md$/);
  const markdown = readFileSync(await download.path(), 'utf8');
  expect(markdown).toMatch(/^# MAW 核查清单 · JSON 生成示例 · 核对结果\n/);
  expect(markdown).toContain('> 导出范围：全部核对项');
  expect(markdown).toContain('## 人工核验');
  expect(markdown).not.toContain('## 实现 / 审查结论');
  expect(markdown).not.toContain('## 自动化验证证据');
  expect(markdown).toContain('- [x] 勾选与备注在刷新后保留\n  （操作）生成的 HTML 页面 → 勾选本项，点击备注填写两行文字，然后刷新\n  （预期）勾选与备注仍保留，进度显示 1 / 2\n  <!-- id: manual-persistence -->');
  expect(markdown).toContain('  > 第一行\n  > <script>仅为备注文本</script>');
  expect(markdown).toContain('- [ ] 默认反馈只包含问题或带备注的条目\n  （操作）默认工作台 → 导出反馈 → 查看「问题与备注」预览\n  （预期）问题或带非空备注的条目入选；无备注的待查项不入选。经典版请改查「仅未确认和备注项」\n  <!-- id: manual-export -->');
  expect(errors).toEqual([]);

  await page.locator('#export-scope').selectOption('unconfirmed');
  const pendingDownload = page.waitForEvent('download');
  await page.locator('#export-md').click();
  const pending = readFileSync(await (await pendingDownload).path(), 'utf8');
  expect(pending).toContain('> 导出范围：仅未确认和备注项');
  expect(pending).toContain('- [ ] 默认反馈只包含问题或带备注的条目');
  expect(pending).not.toContain('## 实现 / 审查结论');
  expect(pending).toContain('第一行');
  expect(pending).toContain('<!-- id: manual-persistence -->');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async text => { window.copiedMarkdown = text; },
    } });
  });
  await page.locator('#copy-md').click();
  const copied = await page.evaluate(() => window.copiedMarkdown);
  expect(copied).toContain('导出范围：仅未确认和备注项');
  expect(copied).toContain('第一行');
  expect(copied).toContain('<!-- id: manual-persistence -->');
});

test('export buttons disable when nothing is exportable in unconfirmed scope', async ({ page }, testInfo) => {
  await page.goto(generate(testInfo));
  await page.locator('#manual-persistence').check();
  await page.locator('#manual-export').check();
  await page.locator('#export-scope').selectOption('unconfirmed');
  for (const id of ['export-json', 'export-md', 'copy-md']) {
    await expect(page.locator(`#${id}`)).toBeDisabled();
  }
  await page.locator('#expand').click();
  await page.locator('#manual-export').uncheck();
  for (const id of ['export-json', 'export-md', 'copy-md']) {
    await expect(page.locator(`#${id}`)).toBeEnabled();
  }
});

test('JSON command whitespace and long metadata survive rendering at narrow widths', async ({ page }, testInfo) => {
  await page.goto(generate(testInfo, source => {
    source.title = 'T'.repeat(480);
    source.subtitle = 'S'.repeat(560);
    source.sections[0].title = 'G'.repeat(640);
    source.sections[1].open = true;
    source.sections[1].blocks[0].text = '\n\tpython verify.py\n';
    source.sections[2].badge.text = 'B'.repeat(300);
  }));
  expect(await page.locator('.cmd').textContent()).toBe('\n\tpython verify.py\n');
  for (const width of [1440, 980, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('default workbench preserves issues, filters, evidence and backup identity', async ({page}, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
  await page.goto(generate(testInfo, source => {
    delete source.sections[2].badge;
    source.sections[2].blocks[0].purpose = '</script><img src=x> 字幕';
  }, 'json', false, {
    manual: { group: '编辑器', prs: [12] },
    'manual-persistence': { focus: '复核', before: '上午', after: '下午' },
  }));
  await expect(page.locator('article h2')).toContainText('</script>');
  await expect(page.locator('article a')).toHaveText('#12');
  await page.getByText('看操作前').click();
  await expect(page.locator('.plot')).toHaveText('上午');
  await page.getByText('范围与证据').click();
  await expect(page.locator('dialog pre')).toContainText('run_tests');
  await page.keyboard.press('Escape');
  await page.locator('.choices button').nth(2).click();
  await page.locator('article textarea').fill('实际结果\n第二行');
  await page.locator('article select').selectOption({label:'阻断'});
  await page.reload();
  await expect(page.locator('article select')).toHaveValue('阻断');
  await page.getByRole('searchbox').fill('不存在');
  await page.getByText('清除筛选').click();
  await page.getByText('导出反馈', {exact:false}).click();
  const preview = await page.locator('.preview').inputValue();
  expect(preview).toContain('阻断');
  expect(preview).toContain('第二行');
  expect(preview).not.toContain('manual-export');
  const download = page.waitForEvent('download');
  await page.getByText('备份完整进度 · JSON').click();
  const path = await (await download).path();
  await page.keyboard.press('Escape');
  const partial = JSON.parse(readFileSync(path, 'utf8'));
  expect(Object.keys(partial.results)).toHaveLength(2);
  delete partial.results['manual-export'];
  await page.locator('input[type=file]').setInputFiles({name:'partial.json', mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(partial))});
  await expect(page.locator('.toast')).toContainText('请选择');
  await expect(page.locator('article select')).toHaveValue('阻断');
  await page.locator('.choices button').nth(1).click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('input[type=file]').setInputFiles(path);
  await expect(page.locator('article select')).toHaveValue('阻断');
  for (const width of [1440, 390]) {
    await page.setViewportSize({width,height:900});
    await page.screenshot({path:testInfo.outputPath('pro-'+width+'.png'),fullPage:true});
    const gap=await page.evaluate(()=>document.querySelector('article textarea').getBoundingClientRect().top -
      document.querySelector('.notehead').getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(8);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  expect(errors).toEqual([]);
});

test('stale workbench browsing and editing another item preserve saved notes', async ({ page, context }, testInfo) => {
  const url = generate(testInfo, undefined, 'json', false);
  await page.goto(url);
  const stale = await context.newPage();
  await stale.goto(url);
  await page.getByLabel('验收备注').fill('第一条已保存');
  const saved = () => page.evaluate(() => Object.entries(localStorage)
    .find(([key]) => key.startsWith('maw.verification-workbench.v1:') && !key.endsWith(':current'))?.[1]);
  const before = await saved();
  expect(before).toContain('第一条已保存');
  await stale.getByRole('searchbox').fill('manual-export');
  await stale.locator('.task').click();
  expect(await saved()).toBe(before);
  await stale.getByLabel('验收备注').fill('第二条已保存');
  await stale.locator('.choices button').nth(1).click();
  await stale.getByText('撤销标记', {exact: true}).click();
  await page.reload();
  await expect(page.getByLabel('验收备注')).toHaveValue('第二条已保存');
  await expect(page.locator('.choices button').first()).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.task').first().click();
  await expect(page.getByLabel('验收备注')).toHaveValue('第一条已保存');
});

async function openPair(page, context, testInfo) {
  const url = generate(testInfo, undefined, 'json', false);
  await page.goto(url);
  const stale = await context.newPage();
  await stale.goto(url);
  return stale;
}

async function backupResults(page) {
  const downloaded = page.waitForEvent('download');
  await page.getByText('备份完整进度 · JSON').click();
  return JSON.parse(readFileSync(await (await downloaded).path(), 'utf8')).results;
}

test('workbench merges same-item fields and undoes only the status it marked', async ({ page, context }, testInfo) => {
  const stale = await openPair(page, context, testInfo);
  await page.locator('.choices .s2').click();
  await page.getByLabel('影响程度').selectOption('阻断');
  await page.getByLabel('验收备注').fill('保存的备注');
  await stale.locator('.choices .s1').click();
  await page.reload();
  await expect(page.locator('.choices .s1')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.getByLabel('验收备注').inputValue()).toBe('保存的备注');
  await page.getByLabel('验收备注').fill('撤销前更新');
  await stale.getByText('撤销标记', { exact: true }).click();
  await page.reload();
  await expect(page.getByLabel('影响程度')).toHaveValue('阻断');
  await expect(page.getByLabel('验收备注')).toHaveValue('撤销前更新');
  await page.locator('.choices .s3').click();
  await stale.getByLabel('影响程度').selectOption('轻微');
  await stale.getByLabel('验收备注').fill('修改备注，保留对方的暂缓');
  await page.getByRole('button', { name: '导出反馈' }).click();
  expect((await backupResults(page))['manual-persistence']).toEqual({
    status: 3, level: '轻微', note: '修改备注，保留对方的暂缓',
  });
});

test('workbench stale export refreshes preview and reads again at backup time', async ({ page, context }, testInfo) => {
  const stale = await openPair(page, context, testInfo);
  await page.getByLabel('验收备注').fill('另一个标签的备注');
  await stale.getByRole('button', { name: '导出反馈' }).click();
  expect(await stale.locator('.preview').inputValue()).toContain('另一个标签的备注');
  await page.getByLabel('验收备注').fill('弹窗打开后又更新');
  expect((await backupResults(stale))['manual-persistence'].note).toBe('弹窗打开后又更新');
});

test('workbench retries only unsaved fields after storage failures', async ({ page, context }, testInfo) => {
  const stale = await openPair(page, context, testInfo);
  await stale.evaluate(() => {
    window.restoreWrites = () => { Storage.prototype.setItem = original; };
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('quota'); };
  });
  await stale.getByLabel('验收备注').fill('本页暂存');
  await expect(stale.getByRole('alert')).toContainText('无法保存');
  await page.locator('.choices .s2').click();
  await page.getByLabel('影响程度').selectOption('阻断');
  await stale.getByRole('button', { name: '导出反馈' }).click();
  expect((await backupResults(stale))['manual-persistence']).toEqual({
    status: 2, level: '阻断', note: '本页暂存',
  });
  await stale.keyboard.press('Escape');
  await stale.evaluate(() => window.restoreWrites());
  await stale.locator('.task').last().click();
  await stale.getByLabel('验收备注').fill('触发重试');
  await page.reload();
  await page.locator('.task').first().click();
  await expect(page.getByLabel('影响程度')).toHaveValue('阻断');
  await expect(page.getByLabel('验收备注')).toHaveValue('本页暂存');
});

test('workbench read failures keep local edits exportable without overwriting unknown storage', async ({ page, context }, testInfo) => {
  const stale = await openPair(page, context, testInfo);
  await page.getByLabel('验收备注').fill('已落盘');
  await stale.evaluate(() => {
    const original = Storage.prototype.getItem;
    window.restoreReads = () => { Storage.prototype.getItem = original; };
    Storage.prototype.getItem = () => { throw new Error('unavailable'); };
  });
  await stale.locator('.choices .s1').click();
  await stale.getByRole('button', { name: '导出反馈' }).click();
  expect((await backupResults(stale))['manual-persistence'].status).toBe(1);
  await page.reload();
  await expect(page.getByLabel('验收备注')).toHaveValue('已落盘');
  await expect(page.locator('.choices .s0')).toHaveAttribute('aria-pressed', 'true');
  await stale.evaluate(() => window.restoreReads());
  expect((await backupResults(stale))['manual-persistence']).toEqual({
    status: 1, level: '一般', note: '已落盘',
  });
});

for (const method of ['getItem', 'setItem']) {
  test(`workbench does not replay a failed undo after ${method} recovers`, async ({page, context}, testInfo) => {
    const stale = await openPair(page, context, testInfo);
    await stale.locator('.choices .s1').click();
    await stale.evaluate(name => {
      const original = Storage.prototype[name];
      window.restoreStorage = () => { Storage.prototype[name] = original; };
      Storage.prototype[name] = () => { throw new Error('blocked'); };
    }, method);
    if (method === 'getItem') await page.locator('.choices .s2').click();
    await stale.getByText('撤销标记', { exact: true }).click();
    if (method === 'setItem') await page.locator('.choices .s2').click();
    await stale.evaluate(() => window.restoreStorage());
    await stale.getByLabel('验收备注').fill('保留其他页状态');
    await stale.getByText('撤销标记', { exact: true }).click();
    await page.reload();
    await expect(page.locator('.choices .s2')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('验收备注')).toHaveValue('保留其他页状态');
  });
}

test('workbench failed import stays local until explicit re-import', async ({page, context}, testInfo) => {
  const stale = await openPair(page, context, testInfo);
  await stale.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.restoreWrites = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = () => { throw new Error('quota'); };
  });
  const backup = { name: 'original.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ title: await page.title(), schema: 'maw.verification-checklist.v1',
      scope: 'all', sections: [{ items: ['manual-persistence','manual-export'].map(id =>
        ({ id, confirmed: true, ignored: false, note: '备份' })) }] })) };
  stale.once('dialog', dialog => dialog.accept());
  await stale.locator('input[type=file]').setInputFiles(backup);
  await expect(stale.getByRole('alert')).toContainText('重新导入');
  await stale.evaluate(() => window.restoreWrites());
  await page.getByLabel('验收备注').fill('原进度');
  await stale.locator('.task').last().click();
  await stale.getByLabel('验收备注').fill('本地记录');
  await stale.getByRole('button', { name: '导出反馈' }).click();
  expect((await backupResults(stale))['manual-export'].note).toBe('本地记录');
  await page.reload();
  await expect(page.getByLabel('验收备注')).toHaveValue('原进度');
  await stale.keyboard.press('Escape');
  stale.once('dialog', dialog => dialog.accept());
  await stale.locator('input[type=file]').setInputFiles(backup);
  await expect(stale.getByLabel('验收备注')).toHaveValue('备份');
  await page.reload();
  await expect(page.getByLabel('验收备注')).toHaveValue('备份');
});

test('workbench imports classic full JSON and keeps a single pending item reachable', async ({page}, testInfo) => {
  await page.goto(generate(testInfo, source => { source.sections = source.sections.slice(2); }, 'markdown', false));
  page.once('dialog', dialog=>dialog.dismiss());
  await page.locator('input[type=file]').setInputFiles({name:'original.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({title:await page.title(),schema:'maw.verification-checklist.v1',scope:'all',
      sections:[{items:['manual-persistence','manual-export'].map((id,i)=>({id,confirmed:i===0,ignored:false,note:'旧备注'}))}]}))});
  await expect(page.locator('input[type=file]')).toHaveValue('');
  await expect(page.locator('.summary')).toContainText('0 / 2');
  page.once('dialog', dialog=>dialog.accept());
  await page.locator('input[type=file]').setInputFiles({name:'original.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({title:await page.title(),schema:'maw.verification-checklist.v1',scope:'all',
      sections:[{items:['manual-persistence','manual-export'].map((id,i)=>({id,confirmed:i===0,ignored:false,note:'旧备注'}))}]}))});
  await expect(page.locator('.summary')).toContainText('1 / 2');
  await page.getByText('待查 1',{exact:true}).click();
  await page.getByText('通过并继续',{exact:false}).click();
  await expect(page.locator('.summary')).toContainText('2 / 2');
  await page.getByText('撤销上次标记').click();
  await expect(page.locator('article textarea')).toHaveValue('旧备注');
});

test('same title isolates changed item sets and protects an unreadable record', async ({ page }, testInfo) => {
  const url = generate(testInfo, undefined, 'json', false);
  await page.goto(url);
  await page.locator('article textarea').fill('original');
  generate(testInfo, source => source.sections[2].blocks.pop(), 'json', false);
  await page.reload();
  await expect(page.locator('article textarea')).toHaveValue('');
  await page.locator('article textarea').fill('other');
  generate(testInfo, undefined, 'json', false);
  await page.reload();
  await expect(page.locator('article textarea')).toHaveValue('original');
  const key = await page.evaluate(() => {
    const name = Object.keys(localStorage).find(k=>localStorage.getItem(k).includes('original'));
    localStorage.setItem(name,'broken');
    return name;
  });
  await page.reload();
  await page.locator('article textarea').fill('new note');
  await expect(page.locator('[role=alert]')).toContainText('暂停自动保存');
  expect(await page.evaluate(k=>localStorage.getItem(k),key)).toBe('broken');
});

test('workbench keeps local illustrations offline and long lists scrollable', async ({page}, testInfo) => {
  const image = await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]);
  await page.goto(generate(testInfo, source => {
    const sample = source.sections[2].blocks[0];
    source.sections[2].blocks = Array.from({length:500}, (_,i)=>({...sample, id:'item-'+i}));
    source.sections[1].blocks[0].text = 'a'.repeat(2000);
    source.sections[1].blocks[1].rows[0][1] = 'x'.repeat(1000);
  }, 'json', false, {manual:{image, caption:'本地示意图'}}));
  await page.locator('.picture').click();
  await expect(page.locator('dialog img')).toHaveJSProperty('naturalWidth',300);
  await page.keyboard.press('Escape');
  await page.getByText('范围与证据').click();
  await expect(page.locator('dialog pre')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.task').last().click();
  await expect(page.locator('.task').last()).toHaveAttribute('aria-pressed','true');
  const metrics=await page.evaluate(()=>{
    const times=[];
    for (let i=0;i<25;i++){
      const start=performance.now();
      document.body.style.width=(1050+i*8)+'px';
      void document.body.offsetHeight;
      times.push(performance.now()-start);
    }
    return {max:Math.max(...times),median:times.sort((a,b)=>a-b)[12]};
  });
  console.log('500-item resize (ms)',metrics);
  expect(await page.locator('.list').evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
});
