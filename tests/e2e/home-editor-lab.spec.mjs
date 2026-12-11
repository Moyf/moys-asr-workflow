import { expect, test } from '@playwright/test';
import { resolve } from 'node:path';

test('built Chinese homepage serves and sizes the demo under the configured base path', async ({ page }) => {
  const site = process.env.MAW_SITE_PREVIEW_URL;
  test.skip(!site, 'Requires a served website build; set MAW_SITE_PREVIEW_URL to its base URL');
  const base = site.replace(/\/?$/, '/');
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(base).origin
    ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base);
  const frame = page.locator('#editor-lab');
  await expect(frame).toHaveAttribute('src', new URL('home/editor-lab.html', base).pathname);
  await frame.scrollIntoViewIfNeeded();
  const demo = page.frameLocator('#editor-lab');
  await demo.getByText('03 可逆去空隙').click();
  await demo.getByText('清理空隙', { exact: true }).click();
  await expect(demo.locator('.gap')).toHaveCount(0);
  await demo.getByText('生成静音空隙', { exact: true }).click();
  const timeline = await demo.locator('#timeline').boundingBox();
  const x = ms => timeline.x + timeline.width * ms / 8000;
  const y = timeline.y + 16;
  async function moveGap(from, to) {
    await page.mouse.move(x(from), y);
    await page.mouse.down();
    await page.mouse.move(x(to), y, { steps: 8 });
    await page.mouse.up();
  }
  await moveGap(3300, 5650);
  await expect(demo.locator('.gap')).toHaveCount(1);
  await expect(demo.locator('#readout')).toContainText('已移除 1.20 s');
  await page.keyboard.press('Control+z');
  await expect(demo.locator('.gap')).toHaveCount(2);
  await page.keyboard.down('Control');
  await moveGap(3300, 5300);
  await page.keyboard.up('Control');
  await expect(demo.locator('.gap')).toHaveCount(2);
  await expect(demo.locator('.gap').last()).toContainText(/1\.9\d|1\.8\d/);
  await page.keyboard.press('Control+z');
  const edge = await demo.locator('.gap').first().locator('.end').boundingBox();
  await page.mouse.move(edge.x+edge.width/2, y);
  await page.mouse.down();
  await page.mouse.move(x(5950), y, { steps: 8 });
  await page.mouse.up();
  await expect(demo.locator('.gap')).toHaveCount(1);
  await expect(demo.locator('#readout')).toContainText('已移除 3.90 s');
  await page.keyboard.press('Control+z');
  await page.keyboard.down('Alt');
  await page.mouse.click(x(6000), y);
  await page.keyboard.up('Alt');
  await moveGap(3300, 5650);
  await expect(demo.locator('.gap')).toHaveCount(2);
  await expect(demo.locator('.gap.kept')).not.toContainText('0.90 s');
  await expect.poll(() => frame.evaluate(node =>
    Math.abs(node.clientHeight - node.contentDocument.getElementById('lab').getBoundingClientRect().height)
  )).toBeLessThan(4);
});

test('demo shortcuts require focus inside the editor frame', async ({ page }) => {
  await page.route('http://maw.test/demo', route => route.fulfill({
    contentType: 'text/html; charset=utf-8', path: resolve('website/public/home/editor-lab.html'),
  }));
  await page.route('http://maw.test/', route => route.fulfill({
    contentType: 'text/html; charset=utf-8', body: '<button>首页</button><iframe src="/demo"></iframe>',
  }));
  await page.goto('http://maw.test/');
  const demo = page.frameLocator('iframe');
  const words = demo.getByLabel('字词', { exact: true });
  await expect(words).not.toBeChecked();
  await page.getByText('首页', { exact: true }).focus();
  await page.keyboard.press('q');
  await expect(words).not.toBeChecked();
  await words.focus();
  await page.keyboard.press('q');
  await expect(words).toBeChecked();
  await expect(demo.locator('.word-chip')).toHaveCount(18);
});
