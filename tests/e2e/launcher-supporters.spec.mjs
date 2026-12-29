import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { test, expect } from '@playwright/test';
import { PYTHON_RUNNER } from './helpers.mjs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

async function openLauncher(page) {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1', '{"enabled":false,"seen":[],"recent":""}'));
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === "true");
  await page.locator('#settingsButton').click();
}

async function installDirectory(page, extra = {}) {
  await page.evaluate(({ extra }) => {
    window.__supporterCalls = [];
    window.__supporterMethods = [];
    window.open = (url) => { window.__supporterLink = url; return null; };
    window.__supporterSnapshot = {
      ok: true, updatedAt: '2026-10-17', checkedAt: '2026-10-17T12:00:00Z', source: 'cache',
      refreshing: false, error: '', supporters: [
        { id: 'friend-a', name: '<img src=x onerror=alert(1)>' },
        { id: 'friend-b', name: '一位匿名朋友' },
        { id: 'friend-c', name: '青*客' },
      ], ...extra,
    };
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload = {}) => {
      window.__supporterMethods.push(method);
      if (method === 'get_supporters') {
        window.__supporterCalls.push(payload);
        return structuredClone(window.__supporterSnapshot);
      }
      if (method === 'open_url') { window.__supporterLink = payload.url; return { ok: true }; }
      return original(method, payload);
    };
  }, { extra });
  expect(await page.evaluate(() => window.__supporterCalls)).toEqual([]);
}

test('about shows display names only and keeps the support entry', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page);
  await page.locator('#settingsAboutTab').click();
  await expect(page.locator('#settingsAboutPanel')).toBeVisible();
  await expect(page.locator('#aboutCreditsTitle')).toHaveText('特别感谢');
  await expect(page.locator('.about-credits p')).toHaveText(['协助开发：荆轲剑术精、量子猫', '表情包：刘大狗']);
  await expect(page.locator('.supporter-name').first()).toHaveText('<img src=x onerror=alert(1)>');
  // 仅展示名：无头像占位、无个人主页链接按钮，后端也不再提供头像接口。
  await expect(page.locator('#supportersList img')).toHaveCount(0);
  await expect(page.locator('#supportersList button')).toHaveCount(0);
  await expect(page.locator('#supportersList .supporter-name')).toHaveText([
    '<img src=x onerror=alert(1)>', '一位匿名朋友', '青*客',
  ]);
  await expect(page.locator('#supportersStatus')).toHaveText('名单更新于 2026-10-17');
  await expect.poll(() => page.evaluate(() => window.__supporterMethods)).not.toContain('get_supporter_avatar');
  await expect(page.locator('.supporters-contact')).toHaveText([
    '如果你想要显示出名称，可以B站联系Moy！',
    '名单由B站小店购买记录生成，如果你通过其他方式捐赠并且没列在上面，同样请联系Moy！',
  ]);
  await expect(page.locator('#supportersPrivacy')).toHaveText('名单仅展示公开展示名，默认打码；如需修改或移除，请联系 Moy。');
  await page.locator('#supportersContact').click();
  expect(await page.evaluate(() => window.__supporterLink)).toBe('https://space.bilibili.com/585578');
  await page.locator('#supportersContactSource').click();
  expect(await page.evaluate(() => window.__supporterLink)).toBe('https://space.bilibili.com/585578');
  await page.locator('#aboutSupport').click();
  await expect(page.locator('#supportModal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#supportModal')).toBeHidden();
});

test('reopening about does not refetch; manual refresh and failure preserve cached names', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page, { error: 'refresh_failed' });
  await page.locator('#settingsAboutTab').click();
  await expect(page.locator('#supportersStatus')).toContainText('本地缓存');
  await page.keyboard.press('Escape');
  await expect(page.locator('#settingsButton')).toBeFocused();
  await page.locator('#settingsButton').click();
  await expect(page.locator('#settingsAboutPanel')).toBeVisible();
  expect(await page.evaluate(() => window.__supporterCalls)).toEqual([{ refresh: true, automatic: true }]);
  await page.locator('#supportersRefresh').click();
  await expect.poll(() => page.evaluate(() => window.__supporterCalls.length)).toBe(2);
  expect(await page.evaluate(() => window.__supporterCalls[1])).toEqual({ refresh: true, automatic: false });
  await expect(page.locator('.supporter-item')).toHaveCount(3);
});

test('offline first launch explains that names come from the bundled snapshot', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page, { source: 'bundled', error: 'refresh_failed' });
  await page.locator('#settingsAboutTab').click();
  await expect(page.locator('.supporter-item')).toHaveCount(3);
  await expect(page.locator('#supportersStatus')).toHaveText('暂时无法更新，正在显示随软件附带的名单。');
  await page.locator('#settingsGeneralTab').click();
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await page.locator('#settingsAboutTab').click();
  await expect(page.locator('#supportersStatus')).toHaveText('Unable to update. Showing the list included with MAW.');
});

test('keyboard navigation enters the About settings and localizes status and contact actions', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page);
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await page.locator('#settingsGeneralTab').press('End');
  await expect(page.locator('#settingsAboutTab')).toBeFocused();
  await expect(page.locator('#settingsAboutPanel')).toBeVisible();
  await expect(page.locator('#aboutCreditsTitle')).toHaveText('Special thanks');
  await expect(page.locator('.about-credits p')).toHaveText(['Development assistance: 荆轲剑术精、量子猫', 'Stickers: 刘大狗']);
  await expect(page.locator('#supportersStatus')).toHaveText('List updated on 2026-10-17');
  await expect(page.locator('#supportersPrivacy')).toHaveText('Only public display names are shown and names are masked by default. Contact Moy to change or remove yours.');
  await expect(page.locator('.supporters-contact')).toHaveText([
    'To display your name, contact Moy on Bilibili.',
    'The list is generated from Bilibili shop purchase records. If you donated in another way and are not listed, contact Moy as well.',
  ]);
});

test('a first bridge failure does not claim to show cached names and can be retried', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page, { ok: false });
  await page.locator('#settingsAboutTab').click();
  await expect(page.locator('#supportersEmpty')).toBeVisible();
  await expect(page.locator('#supportersStatus')).toHaveText('暂时无法获取名单，可稍后刷新。');
  await page.evaluate(() => { window.__supporterSnapshot.ok = true; });
  await page.locator('#supportersRefresh').click();
  await expect(page.locator('#supportersStatus')).toHaveText('名单更新于 2026-10-17');
  await expect(page.locator('.supporter-item')).toHaveCount(3);
});

test('refresh progress resolves to an empty list without trapping the close button', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page, { supporters: [], refreshing: true });
  await page.locator('#settingsAboutTab').click();
  await expect(page.locator('#supportersStatus')).toHaveText('正在更新名单…');
  await expect(page.locator('#supportersRefresh')).toBeDisabled();
  await page.evaluate(() => { window.__supporterSnapshot.refreshing = false; window.__supporterSnapshot.error = 'refresh_failed'; window.__supporterSnapshot.source = 'none'; });
  await expect(page.locator('#supportersRefresh')).toBeEnabled();
  await expect(page.locator('#supportersStatus')).toContainText('暂时无法获取');
  await expect(page.locator('#supportersEmpty')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#settingsAboutPanel')).toBeHidden();
});

test('cache contention shows a safe empty state and an actionable message', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page, { supporters: [], source: 'none', error: 'cache_unavailable' });
  await page.locator('#settingsAboutTab').click();
  await expect(page.locator('#supportersEmpty')).toBeVisible();
  await expect(page.locator('#supportersStatus')).toHaveText('暂时无法安全读取或更新名单，请稍后重试。');
});

test('ten thousand names use eight cards in two rows and one safe copyable full list', async ({ page }) => {
  await openLauncher(page);
  const supporters = Array.from({ length: 10_000 }, (_, index) => ({
    id: `internal-${index}`, name: index === 9999 ? '<script>last name</script>' : `公开昵称 ${index}`,
    amount: '666.88', tier: 'hidden-tier',
  }));
  await installDirectory(page, { supporters });
  await page.locator('#settingsAboutTab').click();
  const cards = page.locator('.supporter-item');
  await expect(cards).toHaveCount(8);
  await expect(page.locator('#supportersCount')).toHaveText('展示前 8 位 / 共 10000 位 · 按赞助金额排序');
  const rowSizes = await cards.evaluateAll((items) => {
    const rows = new Map();
    for (const item of items) {
      const { top } = item.getBoundingClientRect();
      rows.set(top, (rows.get(top) ?? 0) + 1);
    }
    return [...rows.values()];
  });
  expect(rowSizes).toEqual([4, 4]);
  await page.locator('#supportersFullToggle').click();
  await expect(page.locator('#supportersFullToggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#supportersFullList')).toHaveAttribute('readonly', '');
  const names = await page.locator('#supportersFullList').inputValue();
  expect(names.split('、')).toHaveLength(10_000);
  expect(names).toMatch(/^公开昵称 0、公开昵称 1、公开昵称 2/u);
  expect(names).toContain('<script>last name</script>');
  expect(names).not.toContain('internal-');
  expect(names).not.toContain('666.88');
  expect(names).not.toContain('hidden-tier');
  expect(await page.locator('#supportersList *').count()).toBeLessThan(30);
  // 过滤基于公开显示串：忽略大小写命中单个昵称后仍可整段选中复制。
  await page.locator('#supportersFullFilter').fill('LAST NAME');
  await expect(page.locator('#supportersFullList')).toHaveValue('<script>last name</script>');
  await page.locator('#supportersFullList').selectText();
  await page.locator('#supportersFullFilter').fill('');
  await expect(page.locator('#supportersFullList')).toHaveValue(names);
  await page.screenshot({ animations: 'disabled', path: '.artifacts/supporters/about-full-list.png' });
  await page.locator('#supportersFullToggle').click();
  await expect(page.locator('#supportersFullPanel')).toBeHidden();
});

test('full list filter matches masked middles, plain substrings, and ignores case', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page, { supporters: [
    { id: 'masked', name: '青*客' },
    { id: 'public', name: '青舟客' },
    { id: 'latin', name: 'Ann Example' },
    { id: 'decorated', name: 'BOB-SMITH' },
  ] });
  await page.locator('#settingsAboutTab').click();
  const filter = page.locator('#supportersFullFilter');
  await expect(filter).toBeHidden();
  await page.locator('#supportersFullToggle').click();
  await expect(filter).toBeVisible();
  await filter.click();
  await page.keyboard.type('青 客');
  // 「首字 空格 尾字」同时命中打码名与自愿公开的连续全名。
  await expect(page.locator('#supportersFullList')).toHaveValue('青*客、青舟客');
  await filter.fill('ann');
  await expect(page.locator('#supportersFullList')).toHaveValue('Ann Example');
  await filter.fill('smith');
  await expect(page.locator('#supportersFullList')).toHaveValue('BOB-SMITH');
  await filter.fill('青Z舟');
  await expect(page.getByText('没有匹配的公开昵称。')).toHaveCount(0);
  await expect(page.locator('#supportersFullList')).toHaveValue('');
  // 键盘路径：过滤后 Tab 直接进入只读文本域，可整体选中复制。
  await page.keyboard.press('Tab');
  await expect(page.locator('#supportersFullList')).toBeFocused();
  await filter.fill('');
  const names = await page.locator('#supportersFullList').inputValue();
  expect(names.split('、')).toEqual(['青*客', '青舟客', 'Ann Example', 'BOB-SMITH']);
  // 收起再展开保留过滤词；收起时面板隐藏且过滤不生效。
  await filter.fill('青');
  await page.locator('#supportersFullToggle').click();
  await expect(page.locator('#supportersFullPanel')).toBeHidden();
  await expect(filter).toBeHidden();
  await page.locator('#supportersFullToggle').click();
  await expect(page.locator('#supportersFullFilter')).toHaveValue('青');
  await expect(page.locator('#supportersFullList')).toHaveValue('青*客、青舟客');
  // 过滤框与相邻元素的实测间距。
  const gaps = await page.evaluate(() => {
    const top = (element) => element.getBoundingClientRect().top;
    const bottom = (element) => element.getBoundingClientRect().bottom;
    const panel = document.querySelector('#supportersFullPanel');
    const toggle = document.querySelector('#supportersFullToggle');
    const input = document.querySelector('#supportersFullFilter');
    const hint = panel.querySelector('.hint');
    const textarea = panel.querySelector('textarea');
    const rect = input.getBoundingClientRect();
    const row = input.parentElement.getBoundingClientRect();
    const button = toggle.getBoundingClientRect();
    return {
      sameRow: rect.top < button.bottom && button.top < rect.bottom,
      rightInset: row.right - rect.right,
      gaps: [rect.left - button.right, top(hint) - Math.max(bottom(input), bottom(toggle)),
        top(textarea) - bottom(hint), row.top - bottom(document.querySelector('#supportersList'))],
    };
  });
  expect(gaps.sameRow).toBe(true);
  expect(gaps.rightInset).toBeLessThan(1);
  for (const gap of gaps.gaps) expect(gap).toBeGreaterThanOrEqual(8);
  // 窄窗口：过滤框留在卡片内且可交互。
  await page.setViewportSize({ width: 375, height: 620 });
  await filter.scrollIntoViewIfNeeded();
  const box = await filter.boundingBox();
  const card = await page.locator('.supporters-section').evaluate((element) => element.getBoundingClientRect());
  expect(box).not.toBeNull();
  expect(box.x).toBeGreaterThanOrEqual(card.left);
  expect(box.x + box.width).toBeLessThanOrEqual(card.right);
  await page.screenshot({ animations: 'disabled', path: '.artifacts/supporters/about-filter-narrow.png' });
});

test('about spacing, small viewport, and dark/light appearance', async ({ page }) => {
  await openLauncher(page);
  await installDirectory(page, { supporters: [
    { id: 'demo-a', name: '示例赞助者 A' },
    { id: 'demo-b', name: '一位匿名朋友' },
    { id: 'demo-c', name: '示例赞助者 C' },
  ] });
  await page.evaluate(() => { delete document.documentElement.dataset.theme; });
  await page.locator('#settingsAboutTab').click();
  const gaps = await page.evaluate(() => {
    const bottom = (selector) => document.querySelector(selector).getBoundingClientRect().bottom;
    const top = (selector) => document.querySelector(selector).getBoundingClientRect().top;
    const contacts = document.querySelectorAll('.supporters-contact');
    return {
      credits: top('.about-credits') - bottom('.about-launcher'),
      creditsHeading: top('.about-credits p') - bottom('#aboutCreditsTitle'),
      section: top('.supporters-section') - bottom('.about-credits'),
      intro: top('.supporters-intro') - bottom('.supporters-heading'),
      count: top('#supportersCount') - bottom('.supporters-intro'),
      list: top('#supportersList') - bottom('#supportersCount'),
      fullList: top('#supportersFullSection') - bottom('#supportersList'),
      status: top('#supportersStatus') - bottom('#supportersFullSection'),
      contact: top('.supporters-contact') - bottom('#supportersStatus'),
      secondContact: contacts[1].getBoundingClientRect().top - contacts[0].getBoundingClientRect().bottom,
      privacy: top('#supportersPrivacy') - contacts[1].getBoundingClientRect().bottom,
    };
  });
  for (const gap of Object.values(gaps)) expect(gap).toBeGreaterThanOrEqual(8);
  console.log('About spacing (CSS px):', JSON.stringify(gaps));
  await page.locator('#supportersPrivacy').scrollIntoViewIfNeeded();
  const dark = await page.locator('.supporters-section').evaluate(el => getComputedStyle(el).backgroundColor);
  await page.screenshot({ animations: 'disabled', path: '.artifacts/supporters/about-dark.png' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  expect(await page.locator('.supporters-section').evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(dark);
  await page.screenshot({ animations: 'disabled', path: '.artifacts/supporters/about-light.png' });
  await page.setViewportSize({ width: 375, height: 620 });
  await page.locator('#supportersRefresh').scrollIntoViewIfNeeded();
  expect(await page.locator('.supporters-section').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth && element.scrollWidth <= element.clientWidth + 1;
  })).toBe(true);
  await page.screenshot({ animations: 'disabled', path: '.artifacts/supporters/about-narrow.png' });
  await page.locator('#supportersContact').scrollIntoViewIfNeeded();
  await expect(page.locator('#supportersContact')).toBeVisible();
  await page.screenshot({ animations: 'disabled', path: '.artifacts/supporters/about-narrow-contact.png' });
});

test('generated supporters preview opens About offline without a global bridge', async ({ page }, info) => {
  const file = info.outputPath("preview.html");
  execFileSync(PYTHON_RUNNER.command,
    [...PYTHON_RUNNER.prefixArgs, 'scripts/preview_supporters.py', '--count', '38', '--output', file], { timeout: 20000 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(/^https?:/, route => { errors.push('Unexpected network request'); return route.abort(); });
  await page.goto(pathToFileURL(file).href);
  await expect(page.locator('#settingsAboutPanel')).toBeVisible();
  await expect(page.locator('#supportersCount')).toContainText('38');
  await page.locator('#supportersFullToggle').click();
  await page.locator('#supportersFullFilter').fill('00025');
  await expect(page.locator('#supportersFullList')).toHaveValue('示例赞助者 00025');
  await page.locator('#supportersFullFilter').clear();
  await page.locator('#supportersRefresh').click();
  await expect(page.locator('#supportersFullList')).toHaveValue(/00038/);
  expect(await page.evaluate(() => typeof window.MAWLauncher)).toBe('undefined');
  expect(errors).toEqual([]);
});
