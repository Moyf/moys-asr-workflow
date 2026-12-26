import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

const files = ['D:\\Videos\\访谈-第一期.mp4', 'D:\\Videos\\访谈-第二期.mp4', 'E:\\Podcast\\播客-番外.m4a'];

test.beforeEach(async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher?.addBatchPaths);
});

async function add(page, paths = files) {
  await page.evaluate(paths => window.MAWLauncher.addBatchPaths(paths), paths);
}

async function configure(page) {
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
}

test('batch queue sorts by grip and keyboard, submits stable IDs in order and locks for the job', async ({ page }) => {
  await configure(page);
  await add(page);
  const grips = page.locator('.batch-grip');
  const names = page.locator('.batch-file-name');
  await expect(page.locator('#batchQueueCount')).toHaveText('3 个文件 · 共 50:22');
  await expect(grips.first()).toHaveAccessibleName('调整 访谈-第一期.mp4 的顺序');
  await grips.first().press('ArrowUp');
  await grips.first().press('ArrowDown');
  await expect(grips.nth(1)).toBeFocused();
  await expect(names).toHaveText(['访谈-第二期.mp4', '访谈-第一期.mp4', '播客-番外.m4a']);
  await grips.last().dragTo(names.first());
  await expect(names).toHaveText(['播客-番外.m4a', '访谈-第二期.mp4', '访谈-第一期.mp4']);
  await expect(grips.first()).toBeFocused();
  await page.evaluate(() => {
    window.MAWLauncher.startBackgroundTask = async (method, payload) => {
      window.sentBatch = payload.items;
      return { ok: true, taskId: 'a'.repeat(32) };
    };
  });
  await page.locator('#startBatch').click();
  expect(await page.evaluate(() => window.sentBatch)).toEqual([2, 1, 0].map(index => ({
    id: 'batch-' + (index + 1), mediaPath: files[index],
  })));
  await expect(grips.first()).toBeDisabled();
  await expect(page.locator('#batchSrtOnly')).toBeDisabled();
  await expect(page.locator('#batchClear')).toBeDisabled();
  await expect(page.locator('#batchDropZone')).toBeHidden();
  await add(page, ['D:\\Extra.mp3']);
  await expect(names).toHaveCount(3);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'batch_done', cancelled: true }));
  await expect(page.locator('#batchDropZone')).toBeVisible();
  await expect(grips.first()).toBeEnabled();
});

test('batch duration probe follows files across reorder and clear, never invents a total', async ({ page }) => {
  await page.evaluate(() => {
    const bridge = window.MAWLauncher.callBackend;
    window.probes = [];
    window.MAWLauncher.callBackend = (method, payload) => method !== 'get_audio_tracks' ? bridge(method, payload)
      : new Promise(resolve => window.probes.push(seconds => resolve({
        ok: !!seconds, metadata: { durationSeconds: seconds },
      })));
  });
  const finish = seconds => page.evaluate(seconds => window.probes.shift()(seconds), seconds);
  await add(page, [...files, files[0], 'bad.txt']);
  await expect(page.locator('#batchDropNotice')).toBeVisible();
  await expect(page.locator('#batchQueueCount')).toHaveText('3 个文件');
  await page.locator('.batch-grip').first().press('ArrowDown');
  await finish(3650);
  await expect(page.locator('.batch-path').nth(1)).toHaveText('1:00:50 · 等待中');
  await finish(null);
  await page.locator('#batchClear').click();
  await expect(page.locator('#batchDropNotice')).toBeHidden();
  await expect(page.locator('#batchQueueCount')).toBeHidden();
  await add(page, ['E:\\new.wav']);
  await finish(1800);
  await expect(page.locator('.batch-path')).toHaveText('等待中');
  await finish(12);
  await expect(page.locator('#batchQueueCount')).toHaveText('1 个文件 · 共 00:12');
  await expect(page.locator('.batch-grip')).toBeDisabled();
  await page.getByRole('button', { name: '移除', exact: true }).click();
  await expect(page.locator('#batchAddFiles')).toBeFocused();
  await expect(page.locator('#batchDropZone')).toHaveText('拖入视频或音频，或点击添加文件');
  await page.locator('#batchDropZone').press('Enter');
  await expect(page.locator('.batch-file-name')).toHaveText('clip.mp4');
});

test('batch queue, append target and settings fit light and dark widths', async ({ page }, info) => {
  await add(page);
  for (const [width, theme] of [[1040, 'light'], [884, 'dark'], [660, 'light'], [390, 'dark'], [320, 'light']]) {
    await page.setViewportSize({ width, height: 945 });
    await page.emulateMedia({ colorScheme: theme });
    const layout = await page.locator('#pageBatch').evaluate(root => {
      const box = selector => root.querySelector(selector).getBoundingClientRect();
      return {
        gaps: [box('#batchQueue').top - box('.batch-toolbar').bottom,
          box('#batchDropZone').top - box('#batchQueue').bottom,
          box('.batch-shared-settings').top - box('#batchQueueCard').bottom,
          box('#batchManuscriptNotice').top - box('.batch-srt-only').bottom],
        overflows: [...root.querySelectorAll('.page-scroll, .card, .batch-queue, .batch-row, .batch-toolbar, .batch-row-actions')]
          .filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.className),
      };
    });
    expect.soft(Math.min(...layout.gaps), String(width)).toBeGreaterThanOrEqual(8);
    expect.soft(layout.overflows, String(width)).toEqual([]);
    await page.screenshot({ path: info.outputPath('queue-' + width + '.png'), animations: 'disabled' });
  }
});
