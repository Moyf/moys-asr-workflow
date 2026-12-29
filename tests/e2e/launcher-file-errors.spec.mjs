import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test.beforeEach(async ({ page }) => disableLauncherStartupCard(page));

for (const language of ['zh', 'en']) {
  test(`file failures show actionable guidance and preserve raw report (${language})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: language === 'zh' ? 900 : 760, height: 880 });
    await page.goto(launcherFixtureUrl());
    await completeStaticLauncherDiscovery(page);
    await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
    if (language === 'en') {
      await page.evaluate(() => window.MAWLauncher.openSettings());
      await page.locator('#interfaceLanguage').selectOption('en');
      await page.locator('#navTranscribe').click();
    }
    await page.evaluate(() => {
      window.__reports = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: async text => window.__reports.push(text) },
      });
      window.MAWLauncher.onBackendEvent({
        type: 'error', code: 'intermediate_path_too_long', canRetry: false,
        detail: 'OSError: [WinError 206] original diagnostic',
        originalSrtPath: 'C:/media/clip.srt', originalProjectPath: 'C:/media/clip.mosp',
      });
    });
    const message = page.locator('#errorNoticeMessage');
    await expect(message).toContainText(language === 'zh' ? '中间文件创建失败' : 'Could not create an intermediate file');
    await expect(message).toContainText(language === 'zh' ? '缩短原文件名' : 'Shorten the source filename');
    await expect(page.locator('#retryPostprocess')).toBeHidden();
    await expect(page.locator('#srtPath')).toHaveValue('C:/media/clip.srt');
    await page.locator('#errorNoticeCopy').click();
    expect(await page.evaluate(() => window.__reports[0])).toContain('[WinError 206] original diagnostic');
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath(`file-path-${language}.png`) });
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'alignment_output_incomplete', failedStep: 'alignment',
      detail: '文件创建或写入失败：自动对齐产物已部分发布', canRetry: false,
      originalSrtPath: 'C:/media/clip.srt', originalProjectPath: 'C:/media/clip.mosp',
    }));
    await expect(message).toContainText(language === 'zh' ? '请先检查输出文件夹' : 'Check the project and SRT');
    await expect(message).not.toContainText(/重试|retry/i);
    await expect(page.locator('#retryPostprocess')).toBeHidden();
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath('partial-' + language + '.png') });
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'alignment_workspace_incomplete', failedStep: 'alignment', canRetry: false,
    }));
    await expect(message).toContainText(language === 'zh' ? '没有交付字幕' : 'No subtitles were delivered');
    await expect(message).not.toContainText(/原始字幕仍可打开|open the original subtitles/i);
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath('workspace-' + language + '.png') });
    await expect(page.locator('#retryPostprocess')).toBeHidden();
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'intermediate_file_failed', detail: '[Errno 28] No space left on device', canRetry: true,
    }));
    await expect(message).toContainText(language === 'zh' ? '剩余磁盘空间' : 'free disk space');
    await expect(message).not.toContainText(language === 'zh' ? '缩短原文件名' : 'Shorten the source filename');
    // A retry needs its own task or original output. Never reuse the earlier error's project.
    await expect(page.locator('#retryPostprocess')).toBeHidden();
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'intermediate_file_failed', detail: '[Errno 28] No space left on device', canRetry: true,
      originalProjectPath: 'C:/media/clip.mosp',
    }));
    await expect(page.locator('#retryPostprocess')).toBeVisible();
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'file_write_failed', detail: '[Errno 13] final destination denied', canRetry: false,
    }));
    await expect(message).toContainText(language === 'zh' ? '文件创建或写入失败' : 'Could not create or write a file');
    await expect(message).not.toContainText(language === 'zh' ? '中间文件' : 'intermediate file');
    await expect(page.locator('#retryPostprocess')).toBeHidden();
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath(`file-write-${language}.png`) });
    // A synchronous/legacy catch-all must use the same actionable text.
    await page.evaluate(() => window.MAWLauncher.onBatchError({
      ok: false, code: 'postprocess_failed', detail: '[WinError 206] filename too long',
    }));
    await expect(message).toContainText(language === 'zh' ? '缩短原文件名' : 'Shorten the source filename');
    await expect(message).not.toContainText(language === 'zh' ? '从失败步骤重试' : 'retry from the failed step');
    // The transcription pipeline keeps its own copy: first line, then the reason.
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'postprocess_failed', detail: '所有非空字幕已经是中文，没有需要翻译的内容，未写出输出产物。',
    }));
    await expect(message).toContainText(language === 'zh' ? '可从失败步骤重试。' : 'retry from the failed step.');
    await expect(message).toContainText(language === 'zh' ? '失败原因：所有非空字幕已经是中文' : 'Reason: 所有非空字幕已经是中文');
    // Manual toolbox runs must not mention transcription or the automatic chain.
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'toolbox_failed', detail: '所有非空字幕已经是中文，没有需要翻译的内容，未写出输出产物。',
    }));
    await expect(message).toContainText(language === 'zh' ? '处理失败，原因：所有非空字幕已经是中文' : 'Processing failed. Reason: 所有非空字幕已经是中文');
    await expect(message).not.toContainText(language === 'zh' ? '转写已完成' : 'Transcription completed');
  });
}

for (const width of [1100, 380]) {
  test(`failure notice groups context and actions without overflow at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 880 });
    await page.goto(launcherFixtureUrl());
    await completeStaticLauncherDiscovery(page);
    await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
    await page.evaluate(() => window.MAWLauncher.openSettings());
    await page.locator('#interfaceLanguage').selectOption('en');
    await page.locator('#navTranscribe').click();
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'intermediate_file_failed', canRetry: true,
      originalProjectPath: 'C:/media/clip.mosp',
      detail: '[Errno 28] No space left on device',
      errorContext: { version: '2.0.0-beta.1', occurredAt: '2026-12-18T00:00:00.000Z' },
    }));
    const notice = page.locator('#errorNotice');
    await expect(notice).toBeVisible();
    await expect(page.locator('#errorNoticeContext')).toContainText('Version: 2.0.0-beta.1');
    await notice.screenshot({ path: testInfo.outputPath(`notice-footer-${width}.png`) });
    const geometry = await notice.evaluate(element => {
      const rect = child => {
        const { left, right, top, bottom } = child.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const context = element.querySelector('#errorNoticeContext');
      const actions = element.querySelector('#errorNoticeActions');
      const buttons = [...actions.querySelectorAll('button')].filter(button => button.getClientRects().length);
      return {
        notice: rect(element), context: rect(context), actions: rect(actions),
        buttons: buttons.map(rect), touchesViewport: element.scrollWidth > element.clientWidth,
      };
    });
    expect(geometry.touchesViewport).toBe(false);
    expect(geometry.buttons.length).toBeGreaterThanOrEqual(2);
    for (const button of geometry.buttons) {
      expect(button.left).toBeGreaterThanOrEqual(geometry.notice.left);
      expect(button.right).toBeLessThanOrEqual(geometry.notice.right);
    }
    if (width === 1100) {
      expect(geometry.context.right + 8).toBeLessThanOrEqual(geometry.actions.left);
      expect(geometry.context.bottom).toBeGreaterThan(geometry.actions.top);
    } else {
      expect(geometry.context.bottom + 8).toBeLessThanOrEqual(geometry.actions.top);
    }
  });
}
