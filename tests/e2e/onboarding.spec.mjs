import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  cleanupTempDir,
  DURATION_MS,
  findFreePort,
  generateProjectJson,
  generateWav,
  makeTempDir,
  startServer,
} from './helpers.mjs';

let tempDir;
let server;

test.beforeEach(async ({ page }) => {
  tempDir = makeTempDir('onboarding');
  const mediaPath = join(tempDir, 'synthetic.wav');
  const projectPath = join(tempDir, 'project.json');
  generateWav(mediaPath, DURATION_MS / 1000);
  generateProjectJson(projectPath);
  server = await startServer(projectPath, mediaPath, await findFreePort());
  await page.addInitScript(() => {
    const settingsKey = 'moy.asr.editor.settings.v1';
    const saved = JSON.parse(localStorage.getItem(settingsKey) || '{}');
    saved.autoSaveProject = false;
    localStorage.setItem(settingsKey, JSON.stringify(saved));
  });
});

test.afterEach(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

test('quick start teaches WASD, real merge with undo, then real split', async ({ page, context }) => {
  await page.goto(server.url);
  const layer = page.locator('#onboarding-layer');
  await expect(layer).toBeVisible();
  await expect(page.locator('#help-onboarding')).toHaveAttribute('data-unread', '');
  await expect(page.locator('#onboarding-title')).toHaveText('使用 WASD 选择前后字幕——就像游戏一样！');

  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect(page.locator('#onboarding-primary')).toHaveText('下一步');
  await expect(page.locator('#onboarding-primary')).toBeVisible();

  await page.locator('#onboarding-primary').click();
  await expect(page.locator('#onboarding-title')).toHaveText('Shift + WASD：扩展选择');
  await page.keyboard.press('Shift+d');
  await expect(page.locator('#onboarding-title')).toHaveText('按 C 合并字幕');
  await page.keyboard.press('c');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments.length)).toBe(5);
  await expect(page.locator('#onboarding-title')).toHaveText(/^(Ctrl|Cmd)\+Z：撤销刚才的合并$/);

  await page.keyboard.press('ControlOrMeta+Z');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments.length)).toBe(6);
  await expect(page.locator('#onboarding-title')).toHaveText('合并已撤销');
  await expect(page.locator('#onboarding-primary')).toHaveText('下一步');
  await page.locator('#onboarding-primary').click();
  await expect(page.locator('#onboarding-title')).toHaveText('最后：在光标处拆分字幕');
  await expect(page.locator('#onboarding-primary')).toBeHidden();
  await expect(page.locator('#onboarding-description')).toHaveText('双击字幕列表中的字幕，光标会自动放置在点击位置，按 Enter 即可拆分。');
  await expect(page.locator('#onboarding-description kbd')).toHaveText('Enter');

  const targetText = page.locator('.cue[data-idx="0"] .text');
  const splitPoint = await targetText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 2);
    range.setEnd(node, 3);
    const rect = range.getBoundingClientRect();
    return { x: (rect.left + rect.right) / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.dblclick(splitPoint.x, splitPoint.y);
  await page.waitForFunction(() => {
    const selection = window.getSelection();
    return Boolean(selection?.isCollapsed && selection.anchorOffset > 0 && selection.anchorOffset < 5);
  });
  const completionSave = page.waitForResponse(response => {
    const request = response.request();
    return request.method() === 'POST' && new URL(request.url()).pathname === '/api/settings'
      && request.postDataJSON()?.onboardingStatus === 'completed';
  });
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments.length)).toBe(7);
  await expect(page.locator('#onboarding-title')).toHaveText('完成！');
  await expect(page.locator('#help-onboarding')).not.toHaveAttribute('data-unread');
  await expect(page.locator('#editor-new-features')).toHaveAttribute('data-unread', '');
  await expect(page.locator('#onboarding-description')).toHaveText('已掌握基础操作。可以在右上角的【帮助】中随时查看。');
  await expect(page.locator('#onboarding-extra-tips')).toContainText('你也可以右键点击字幕后选择拆分');
  await expect(page.locator('#onboarding-extra-tips')).toContainText('鼠标在波形区时，可以右键拆分，也可以按B在鼠标位置拆分');
  await expect(page.locator('#onboarding-extra-tips')).toContainText('编辑字幕时，也可以选择用 Enter 直接拆分——在设置中可修改按键');
  await page.locator('#onboarding-split-settings').click();
  await expect(page.locator('#editor-settings-panel')).toBeVisible();
  await expect(layer).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('moy.asr.editor.onboarding.v1'))).toBe('completed');
  expect((await completionSave).ok()).toBe(true);

  const reopened = await context.newPage();
  try {
    await reopened.goto(server.url);
    expect(await reopened.evaluate(() => MaweBoot.SERVER_CONFIG.onboardingStatus)).toBe('completed');
    await expect(reopened.locator('#onboarding-layer')).toBeHidden();
    await expect(reopened.locator('#help-onboarding')).not.toHaveAttribute('data-unread');
    await expect(reopened.locator('#editor-new-features')).toHaveAttribute('data-unread', '');
  } finally {
    await reopened.close();
  }
});

test('quick start can be skipped and replayed from Help', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#help-toggle').click();
  await expect(page.locator('#help-panel')).toHaveClass(/show/);
  await page.locator('#help-onboarding').click();
  await expect(page.locator('#onboarding-layer')).toBeVisible();
  const skipSave = page.waitForResponse(response => {
    const request = response.request();
    return request.method() === 'POST' && new URL(request.url()).pathname === '/api/settings'
      && request.postDataJSON()?.onboardingStatus === 'skipped';
  });
  await page.keyboard.press('Escape');
  await expect(page.locator('#onboarding-layer')).toBeHidden();
  await expect(page.locator('#help-onboarding')).toHaveAttribute('data-unread', '');
  expect(await page.evaluate(() => localStorage.getItem('moy.asr.editor.onboarding.v1'))).toBe('skipped');
  expect((await skipSave).ok()).toBe(true);
  expect(await (await page.request.get(server.url)).text()).toMatch(/"onboardingStatus"\s*:\s*"skipped"/);

  await page.locator('#help-toggle').click();
  await expect(page.locator('#help-panel')).toHaveClass(/show/);
  expect(await page.evaluate(() => document.activeElement?.id)).not.toBe('help-toggle');
  const helpPanel = page.locator('#help-panel');
  await expect(helpPanel).toHaveClass(/show/);
  // macOS 上 Alt 标签在启动时被替换为 Option；断言按平台计算期望值。
  const altLabel = await page.evaluate(() => window.AsrEditorUtils.isMacPlatform() ? 'Option' : 'Alt');
  // Required destinations and their accessible panel links are the contract;
  // adding another help topic must not break the onboarding replay test.
  const requiredTabs = [
    ['basic', '基础操作'], ['shortcuts', '快捷操作'], ['waveform', '波形区'],
    ['quick-edit', '快捷编辑'], ['playback', '播放与导航'], ['fine-tuning', '微调字幕'],
    ['gap', '空隙操作'], ['ass', 'ASS 字幕样式'], ['word-timing', '字词时间码'],
    ['multi', '双语字幕'], ['export', '导出与烧录'], ['markers', '标记与区段'], ['batch', '批量操作'],
  ];
  for (const [key, name] of requiredTabs) {
    const tab = helpPanel.getByRole('tab', { name, exact: true });
    await expect(tab).toBeVisible();
    await expect(tab).toHaveAttribute('aria-controls', `help-tab-panel-${key}`);
    await expect(helpPanel.locator(`#help-tab-panel-${key}`)).toHaveAttribute('aria-labelledby', `help-tab-${key}`);
    await expect(helpPanel.locator(`#help-tab-panel-${key}`)).toHaveAttribute('role', 'tabpanel');
  }
  await expect(helpPanel.getByRole('tab').first()).toHaveCSS('font-size', '13px');
  await expect(helpPanel.locator('.editor-settings-nav')).toHaveAttribute('aria-orientation', 'vertical');
  await expect(helpPanel.locator('.help-nav-group-label')).toHaveText('进阶');
  await expect(helpPanel.getByRole('tab', { name: '基础操作' })).toHaveAttribute('aria-selected', 'true');
  const basicPanel = helpPanel.locator('#help-tab-panel-basic');
  await expect(basicPanel).toHaveCSS('font-size', '13px');
  await expect(basicPanel.locator('.help-subtitle')).toHaveText(['鼠标操作', '编辑', '字幕操作']);
  await expect(basicPanel.locator('h5.help-subtitle').filter({ hasText: '选择操作' })).toHaveCount(0);
  await expect(basicPanel.locator('h5.help-subtitle').filter({ hasText: '字幕列表' })).toHaveCount(0);
  await expect(basicPanel.locator('kbd').first()).toHaveCSS('font-size', '13px');
  await expect(basicPanel.locator('.help-wasd')).toHaveCount(1);
  await expect(basicPanel.locator('.help-tip-callout')).toContainText('其实就是用 WASD 啦，从字幕列表看是上下跳，从波形区看是左右跳 😝');
  await expect(basicPanel.locator('.help-tip-callout')).toHaveCSS('margin-top', '8px');
  await expect(basicPanel.locator('.help-tip-text')).toHaveCSS('font-size', '12px');
  await expect(basicPanel).toContainText(/(Ctrl|Cmd)\+Z/);
  await expect(basicPanel).toContainText(/(Ctrl|Cmd)\+Shift\+Z/);
  await expect(basicPanel).toContainText('WASD');
  await expect(basicPanel).toContainText(/(Ctrl|Cmd)\+Shift\+A\/D/);
  await helpPanel.getByRole('tab', { name: '快捷操作', exact: true }).click();
  const shortcutsPanel = helpPanel.locator('#help-tab-panel-shortcuts');
  await expect(shortcutsPanel).toBeVisible();
  await expect(shortcutsPanel.locator('.help-subtitle')).toHaveText(['编辑操作', '快捷功能', '切换工具']);
  await expect(shortcutsPanel).toContainText('B');
  await expect(shortcutsPanel).toContainText('1~5');
  await expect(shortcutsPanel).toContainText('选择工具');
  await expect(helpPanel.locator('#help-tab-panel-waveform')).toBeHidden();
  await helpPanel.getByRole('tab', { name: '波形区', exact: true }).click();
  const waveformPanel = helpPanel.locator('#help-tab-panel-waveform');
  await expect(waveformPanel).toBeVisible();
  await expect(helpPanel.getByRole('tab', { name: '波形区', exact: true })).toHaveAttribute('aria-selected', 'true');
  for (const name of ['空白波形区', '波形区字幕操作', '波形外观调整']) {
    await expect(waveformPanel.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  await expect(waveformPanel).toContainText('按当前时间基准拆分字幕');
  await expect(waveformPanel).not.toContainText('红色播放指针');
  await expect(waveformPanel.locator('.help-important').filter({ hasText: 'Shift+拖拽空白处' })).toHaveCount(1);
  // Bilingual operations now have their own destination instead of being buried
  // in waveform help; keep checking the actual binding/alignment guidance.
  await helpPanel.getByRole('tab', { name: '双语字幕', exact: true }).click();
  const multiPanel = helpPanel.locator('#help-tab-panel-multi');
  await expect(multiPanel).toBeVisible();
  await expect(helpPanel.locator('#help-tab-multi')).toHaveAttribute('aria-selected', 'true');
  await expect(waveformPanel).toBeHidden();
  for (const key of ['G', 'Shift+G', 'H']) await expect(multiPanel.locator('kbd').filter({ hasText: new RegExp(`^${key.replace('+', '\\+')}$`) })).toHaveCount(1);
  await expect(multiPanel).toContainText('自动匹配并绑定主副字幕');
  await expect(multiPanel).toContainText('将选中的副字幕时长对齐到绑定的主字幕');
  await expect(multiPanel).toContainText('关闭双语字幕只隐藏副轨，保留内容与绑定');
  await helpPanel.getByRole('tab', { name: '微调字幕', exact: true }).click();
  const fineTuningPanel = helpPanel.locator('#help-tab-panel-fine-tuning');
  await expect(fineTuningPanel).toBeVisible();
  await expect(fineTuningPanel.locator('.help-title')).toHaveText(['微调字幕']);
  await expect(fineTuningPanel.locator('.help-subtitle')).toHaveText(['选中字幕', '按住字幕']);
  await expect(fineTuningPanel).toContainText('无选中时作用于鼠标所在字幕');
  await expect(fineTuningPanel.locator('#help-open-keyboard-settings')).toHaveText('全局设置');
  await helpPanel.getByRole('tab', { name: '空隙操作', exact: true }).click();
  const gapPanel = helpPanel.locator('#help-tab-panel-gap');
  await expect(gapPanel).toBeVisible();
  await expect(gapPanel.locator('.help-title')).toHaveText(['空隙操作']);
  await expect(gapPanel.locator('.help-subgroup')).toHaveCount(4);
  await expect(gapPanel.locator('.help-subtitle')).toHaveText(['空隙状态', '移动与调整', '清理空隙', '批量操作']);
  await expect(helpPanel).toContainText('波形区字幕操作');
  await expect(helpPanel).toContainText('波形外观调整');
  await expect(helpPanel).toContainText('空隙操作');
  await expect(helpPanel).toContainText('切换空隙的启用/禁用状态');
  await expect(helpPanel).toContainText('添加新的移除空隙');
  await expect(gapPanel).toContainText('已移除空隙内拖动只恢复拖过的范围');
  await expect(gapPanel).toContainText('（添加空隙也可以在右键中选择「添加空隙」）');
  await expect(helpPanel).toContainText(`${altLabel}+左键拖动`);
  await expect(helpPanel).toContainText('移动与调整');
  await expect(helpPanel).toContainText('批量操作');
  await expect(helpPanel).toContainText('右侧显示可禁用数量');
  await expect(helpPanel).toContainText('在空隙上右键选择「清理空隙」');
  await expect(helpPanel.locator('#help-open-gap-remove-panel')).toHaveText('静音空隙');
  await expect(helpPanel).toContainText('中点击「全部清理」');
  await expect(gapPanel).toContainText('仅在拖动边界模式生效');
  await expect(gapPanel).toContainText('仅在中键拖动模式生效');
  await expect(gapPanel).toContainText('具体操作取决于');
  await expect(gapPanel.locator('#help-open-gap-settings')).toHaveText('全局设置');
  await expect(gapPanel).toContainText('「高级编辑」中的「空隙编辑」，其中「边界与中键」可同时使用两套操作。');
  await expect(gapPanel.locator('.help-important').filter({ hasText: `${altLabel}+左键拖动` })).toHaveCount(1);
  await helpPanel.getByRole('tab', { name: '批量操作', exact: true }).click();
  const batchPanel = helpPanel.locator('#help-tab-panel-batch');
  await expect(batchPanel).toBeVisible();
  await expect(batchPanel.locator('.help-title')).toHaveText(['批量操作']);
  await expect(batchPanel.locator('.help-subtitle')).toHaveText(['字幕列表', '处理范围']);
  await expect(batchPanel).toContainText('按步骤替换、修剪空白或转换格式，并预览最终结果');
  await expect(batchPanel).toContainText('纯文本编辑');
  await expect(batchPanel).toContainText('文本处理');
  await expect(batchPanel).toContainText('仅处理选中的字幕');
  await helpPanel.getByRole('tab', { name: '播放与导航', exact: true }).click();
  const playbackPanel = helpPanel.locator('#help-tab-panel-playback');
  await expect(playbackPanel.locator('.help-subtitle')).toHaveText(['播放', '字幕导航']);
  await expect(playbackPanel).toContainText('播放与导航');
  await expect(playbackPanel).toContainText('无选中时前后跳转（时长：1000ms）');
  await expect(playbackPanel.locator('#help-open-media-settings')).toHaveText('全局设置');
  await expect(playbackPanel).toContainText('的「播放预览」中调整。');
  await page.evaluate(() => MAWE_I18N.applyLanguage('en'));
  await expect(helpPanel.locator('#help-tab-playback')).toHaveText('Playback and navigation');
  await expect(helpPanel.locator('#help-tab-playback')).toHaveAttribute('aria-selected', 'true');
  await expect(playbackPanel).toBeVisible();
  expect(await playbackPanel.innerText()).not.toMatch(/[\u3400-\u9fff]/u);
  for (const [key, name] of [['quick-edit', 'Quick edit'], ['word-timing', 'Word timings'], ['multi', 'Bilingual subtitles']]) {
    await expect(helpPanel.locator(`#help-tab-${key}`)).toHaveText(name);
  }
  await page.evaluate(() => MAWE_I18N.applyLanguage('zh'));
  await page.locator('#help-onboarding').click();
  await expect(page.locator('#onboarding-layer')).toBeVisible();
  await expect(page.locator('#onboarding-title')).toHaveText('使用 WASD 选择前后字幕——就像游戏一样！');
});

test('Gap help translates the updated operations in English', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mawe.language', 'en'));
  await page.goto(server.url);
  await page.locator('#help-toggle').click();
  await page.getByRole('tab', { name: 'Gap operations', exact: true }).click();

  const gapHelp = page.locator('#help-tab-panel-gap');
  await expect(gapHelp.locator('.help-subtitle')).toHaveText(['Gap states', 'Movement and adjustment', 'Clear gap', 'Batch actions']);
  // 英文帮助同样按平台显示 Alt/Option。
  const altLabel = await page.evaluate(() => window.AsrEditorUtils.isMacPlatform() ? 'Option' : 'Alt');
  await expect(gapHelp).toContainText(`${altLabel}+left-drag`);
  await expect(gapHelp).toContainText('Add a gap on empty waveform space; inside a removed gap, restore audio only where you drag');
  await expect(gapHelp).toContainText('Batch actions');
  await expect(gapHelp).toContainText('Right-click a gap and choose “Clear gap” to clear the current gap');
  await expect(gapHelp.locator('#help-open-gap-remove-panel')).toHaveText('Silent gaps');
  await expect(gapHelp).toContainText('”, click “Clear all” to clear all gaps');
  expect(await gapHelp.innerText()).not.toMatch(/[\u3400-\u9fff]/u);
});

test('quick start translates dynamically rendered steps in English', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mawe.language', 'en'));
  await page.goto(server.url);
  const layer = page.locator('#onboarding-layer');
  const expectEnglish = async () => {
    expect(await layer.innerText()).not.toMatch(/[\u3400-\u9fff]/u);
  };

  await expect(layer).toBeVisible();
  await expectEnglish();
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await page.keyboard.press('d');
  await expect(page.locator('#onboarding-primary')).toHaveText('Next');

  await page.locator('#onboarding-primary').click();
  await expect(page.locator('#onboarding-title')).toHaveText('Shift + WASD: extend the selection');
  await expectEnglish();

  await page.keyboard.press('Shift+d');
  await expect(page.locator('#onboarding-title')).toHaveText('Press C to merge subtitles');
  await page.keyboard.press('c');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments.length)).toBe(5);
  await expect(page.locator('#onboarding-title')).toHaveText(/^(Ctrl|Cmd)\+Z: undo the merge you just made$/);
  await expectEnglish();

  await page.keyboard.press('ControlOrMeta+Z');
  await expect(page.locator('#onboarding-title')).toHaveText('Merge undone');
  await page.locator('#onboarding-primary').click();
  await expect(page.locator('#onboarding-title')).toHaveText('Finally: split a subtitle at the cursor');
  await expectEnglish();
  await expect(page.locator('#onboarding-primary')).toBeHidden();
  await expectEnglish();
  await page.locator('#onboarding-secondary').click();
});
