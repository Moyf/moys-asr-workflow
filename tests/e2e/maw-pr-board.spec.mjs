import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const templateUrl = new URL('../../.agents/skills/maw-pr-board-visual/assets/board.html', import.meta.url);

test('PR 看板显示作者胶囊并保留必需 CI 与编号复制行为', async ({ page }) => {
  const authors = ['jingkewsword', 'jingke', 'drunkenQCat', 'drunkenQ', 'OtherAuthor', 'Moyf', 'moy', null, '<img src=x>'];
  const badges = ['荆轲', '荆轲', '量子猫', '量子猫', 'OtherAuthor', '', '', '', '<img src=x>'];
  const ci = [
    { label: '必需 CI 通过', tone: 'ready' },
    { label: '必需 CI 失败', tone: 'fail' },
    { label: '必需 CI 等待', tone: 'pending' },
  ];
  const prs = authors.map((author, index) => ({
    number: index + 1,
    url: `https://github.com/Moyf/moys-asr-workflow/pull/${index + 1}`,
    title: `样本 ${index + 1}`,
    short: `样本 ${index + 1}`,
    base: index < 2 ? 'main' : '2.0dev',
    author,
    priority: index,
    draft: index === 1,
    ci: ci[index] ?? ci[0],
    checks: [['Change acceptance：SUCCESS', '']],
    state: [],
    feedback: [],
  }));
  const template = await readFile(templateUrl, 'utf8');
  const data = JSON.stringify({ stamp: '测试', board: '测试', prs }).replaceAll('<', '\\u003c');
  await page.route('http://127.0.0.1/board', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: template.replace('__DATA__', () => data),
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async value => { window.copiedPrNumbers = value; } },
    });
  });
  await page.goto('http://127.0.0.1/board');

  for (const [index, badge] of badges.entries()) {
    const number = index + 1;
    const title = page.getByRole('cell').filter({ has: page.getByRole('link', { name: `#${number}`, exact: true }) });
    await expect(title).toHaveText(`#${number}${badge}样本 ${number}`);
    if (badge) await expect(title.locator('.id + .author-badge')).toHaveText(badge);
    else await expect(title.locator('.author-badge')).toHaveCount(0);
  }
  await expect(page.locator('.author-badge img')).toHaveCount(0);

  const passed = page.getByRole('link', { name: 'CI 通过', exact: true }).first();
  await expect(passed).toHaveClass('pill ready');
  await expect(passed).toHaveAttribute('href', /\/pull\/1\/checks$/);
  await passed.hover();
  await expect(page.getByRole('tooltip')).toContainText('Change acceptance：通过');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '必需 CI 失败', exact: true })).toHaveClass('pill fail');
  await expect(page.getByRole('link', { name: '必需 CI 等待', exact: true })).toHaveClass('pill pending');

  const search = page.getByRole('searchbox');
  await search.fill('jingkewsword');
  await expect(page.locator('a.id')).toHaveText(['#1']);
  await search.fill('荆轲');
  await expect(page.locator('a.id')).toHaveText(['#1', '#2']);
  await page.getByRole('button', { name: '复制筛选结果的 PR 号' }).click();
  await expect(page.getByRole('status')).toHaveText('已复制 2 条');
  expect(await page.evaluate(() => window.copiedPrNumbers)).toBe('#1、#2');
});
