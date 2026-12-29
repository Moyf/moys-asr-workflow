import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

const url = pathToFileURL(path.resolve('web/launcher/index.html')).href;
async function open(page) {
  await disableLauncherStartupCard(page);
  await page.goto(url);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
}

test('empty media card matches the prototype geometry and keeps old fields out of the empty state', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await open(page);
  await expect(page.locator('#dropZone .media-drop-title')).toHaveText('拖入视频或音频');
  await expect(page.locator('#dropZone')).toHaveAccessibleName('拖入视频或音频');
  await expect(page.locator('.media-drop-bubble')).toHaveText('给我！', { timeout: 1500 });
  await expect(page.locator('#dropZone .media-drop-choose')).toHaveText('点击选择文件');
  await expect(page.locator('#mediaDropHint')).toContainText('一次拖入多个文件会自动转到批量');
  await expect(page.locator('#singleMediaFields')).toBeHidden();
  await expect(page.locator('#transcriptionArtwork')).toBeHidden();
  const actual = await page.locator('#mediaCard').evaluate(card => {
    const drop = card.querySelector('#dropZone');
    const art = card.querySelector('.media-drop-art');
    const head = card.querySelector('.media-card-header');
    const rect = node => node.getBoundingClientRect();
    return {
      width: rect(card).width, height: rect(card).height,
      paddingTop: parseFloat(getComputedStyle(card).paddingTop), paddingLeft: parseFloat(getComputedStyle(card).paddingLeft),
      headerGap: rect(drop).top - rect(head).bottom,
      artWidth: rect(art).width, artHeight: rect(art).height,
      copyGap: rect(card.querySelector('.media-drop-copy')).left - rect(card.querySelector('.media-drop-character')).right,
    };
  });
  const prototype = await page.context().newPage();
  try {
    await prototype.goto(pathToFileURL(path.resolve('docs/plans/launcher-redesign/prototype.html')).href);
    const referenceCard = prototype.locator('#page-transcribe .card').filter({ has: prototype.locator('h2', { hasText: /^选择媒体$/ }) });
    // 比较组件本身，不通过扩大其他页面的内容列来掩盖差异。
    await referenceCard.evaluate((node, width) => { node.style.width = `${width}px`; }, actual.width);
    const reference = await referenceCard.evaluate(card => {
      const rect = node => node.getBoundingClientRect();
      const drop = card.querySelector('.mascot-drop'); const art = card.querySelector('.drop-art');
      return {
        width: rect(card).width, height: rect(card).height,
        paddingTop: parseFloat(getComputedStyle(card).paddingTop), paddingLeft: parseFloat(getComputedStyle(card).paddingLeft),
        headerGap: rect(drop).top - rect(card.querySelector('.card-head')).bottom,
        artWidth: rect(art).width, artHeight: rect(art).height,
        copyGap: rect(card.querySelector('.drop-tx')).left - rect(art).right,
      };
    });
    for (const [key, value] of Object.entries(reference)) expect(Math.abs(actual[key] - value), key).toBeLessThanOrEqual(1);
    await referenceCard.screenshot({ path: testInfo.outputPath('prototype-media.png'), animations: 'disabled' });
    await page.locator('#mediaCard').screenshot({ path: testInfo.outputPath('actual-media.png'), animations: 'disabled' });
    await testInfo.attach('media-card-measurements', { body: JSON.stringify({ actual, reference }, null, 2), contentType: 'application/json' });
    const directory = process.env.MAW_MEDIA_CARD_ARTIFACT_DIR;
    if (directory) {
      mkdirSync(directory, { recursive: true });
      await referenceCard.screenshot({ path: path.join(directory, 'prototype-light.png'), animations: 'disabled' });
      await page.locator('#mediaCard').screenshot({ path: path.join(directory, 'actual-light.png'), animations: 'disabled' });
      writeFileSync(path.join(directory, 'measurements.json'), JSON.stringify({ actual, reference }, null, 2) + '\n');
    }
  } finally { await prototype.close(); }
});

test('Launcher artwork follows transcription state, frame order and reduced motion', async ({ page }, info) => {
  await page.setViewportSize({ width: 1080, height: 850 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher);
  const card = page.locator('#mediaCard');
  const art = page.locator('#transcriptionArtwork');
  const send = data => page.evaluate(event => window.MAWLauncher.onBackendEvent(event), data);
  const capture = name => page.screenshot({ path: info.outputPath(name + '.png') });
  const artwork = page.locator('#mediaCard .media-drop-art, #transcriptionArtwork .transcription-mascot img');
  await expect(artwork).toHaveCount(5);
  await artwork.evaluateAll(images => Promise.all(images.map(image => image.decode())));
  await expect(card.locator('#dropZone img[src="artwork/ready.webp"]')).toBeVisible();
  await capture('ready');
  await page.locator('#settingsButton').click();
  await page.locator('#themeDark').click();
  await page.locator('#navTranscribe').click();
  await capture('ready-dark');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '../../assets/show.webp');
  await page.screenshot({ path: info.outputPath('launcher-icon.png') });
  await page.locator('#settingsButton').click();
  await page.locator('#settingsAboutTab').click();
  const about = page.locator('.about-mascot');
  await expect(about).toBeVisible();
  await about.evaluate(img => img.decode());
  await expect(about).toHaveAttribute('src', 'artwork/dictation-1.webp');
  for (const image of [about, card.locator('.media-drop-art'), art.locator('.transcription-mascot')]) {
    await expect(image).toHaveCSS('filter', /mascot-outline/);
  }
  await page.locator('.about-launcher').screenshot({ path: info.outputPath('launcher-about.png') });
  await page.locator('#navTranscribe').click();
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    const original = runtime.onBackendEvent;
    runtime.onBackendEvent = event => {
      if (event.type !== 'done' || !event.demo) original(event);
    };
  });
  await send({ type: 'dropMedia', path: 'D:\\Demo\\voice.wav' });
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();
  await expect(art).toHaveAttribute('data-state', 'running');
  const strip = art.locator('.dictation-strip');
  await expect(strip).toBeVisible();
  const frames = await strip.evaluate(node => {
    const animation = node.getAnimations()[0];
    const { duration, iterations } = animation.effect.getTiming();
    animation.pause();
    const images = Array.from(node.querySelectorAll('img'));
    const sequence = [0.1, 0.6, 1.1, 1.6].map(part => {
      animation.currentTime = part * duration;
      const x = node.parentElement.getBoundingClientRect().left;
      return images.find(img => Math.abs(img.getBoundingClientRect().left - x) < 1)?.getAttribute('src');
    });
    return { sequence, loops: iterations === Infinity };
  });
  expect(frames).toEqual({ sequence: ['artwork/dictation-1.webp', 'artwork/dictation-2.webp',
    'artwork/dictation-1.webp', 'artwork/dictation-2.webp'], loops: true });
  await capture('dictation-2');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(strip).toHaveCSS('animation-name', 'none');
  await expect(strip).toHaveCSS('transform', 'none');
  await capture('dictation-1');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await send({ type: 'error', code: 'transcription_failed', detail: 'test' });
  await expect(art.locator('img[src="artwork/failed.webp"]')).toBeVisible();
  await expect(strip).toBeHidden();
  await capture('failed');
  await page.setViewportSize({ width: 375, height: 800 });
  await page.locator('#start').click();
  await expect(strip).toBeVisible();
  await send({ type: 'done', result: { jsonPath: 'voice.mosp', srtPath: 'voice.srt' } });
  await expect(art.locator('img[src="artwork/done.webp"]')).toBeVisible();
  await expect(art.locator('img[src="artwork/failed.webp"]')).toBeHidden();
  expect(await art.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await capture('done-narrow');
  await page.setViewportSize({ width: 1080, height: 850 });
  await capture('done');
  await page.locator('#start').click();
  await send({ type: 'error', code: 'transcription_cancelled' });
  await expect(art).toBeHidden();
});

test('new transcription resets only media and output, including after closing the result', async ({ page }, info) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher);
  const send = data => page.evaluate(event => window.MAWLauncher.onBackendEvent(event), data);
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    const dispatch = runtime.onBackendEvent;
    runtime.onBackendEvent = event => {
      if (event.type !== 'done' || !event.demo) dispatch(event);
    };
  });
  await page.setViewportSize({ width: 1080, height: 900 });
  await page.locator('#settingsButton').click();
  await page.locator('#themeDark').click();
  await page.locator('#navTranscribe').click();
  await send({ type: 'dropMedia', path: 'D:\\Demo\\clip.mp4' });
  await page.locator('#recognitionExpand').click();
  await page.locator('#toggleMediaPath').click();
  await expect(page.locator('#audioTrack')).toBeVisible();
  const metrics = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const typography = selector => {
      const { fontFamily, fontSize, fontWeight, lineHeight } = getComputedStyle(document.querySelector(selector));
      return { fontFamily, fontSize, fontWeight, lineHeight };
    };
    return {
      media: typography('#mediaPath'), output: typography('#outputFolder'),
      mediaLabel: typography('label[for="mediaPath"]'), outputLabel: typography('label[for="outputFolder"]'),
      mediaGap: box('label[for="mediaPath"]').top - box('#selectedMediaSummary').bottom,
      optionsGap: box('#recognitionSettingsBody').top - box('.asr-task-row').bottom,
      border: getComputedStyle(document.querySelector('#recognitionSettingsBody')).borderTopWidth,
    };
  });
  await info.attach('input-spacing', { body: JSON.stringify(metrics), contentType: 'application/json' });
  expect(metrics.output).toEqual(metrics.media);
  expect(metrics.outputLabel).toEqual(metrics.mediaLabel);
  expect(metrics.mediaGap).toBeGreaterThanOrEqual(8);
  expect(metrics.optionsGap).toBeGreaterThanOrEqual(12);
  expect(metrics.border).toBe('0px');
  await page.screenshot({ path: info.outputPath('media-spacing.png') });
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#outputFolder').fill('D:\\Output');
  const model = await page.locator('#model').inputValue();
  const finish = async () => {
    await page.locator('#start').click();
    await expect(page.locator('#clearMedia')).toBeHidden();
    await send({ type: 'transcription_stage', runId: 'first', stage: 'prepare', frames: true, exact: true });
    await send({ type: 'transcription_frames', runId: 'first', status: 'running' });
    await send({ type: 'done', result: { srtPath: 'D:\\Output\\manual.srt', jsonPath: 'D:\\Output\\manual.mosp' } });
    await expect(page.locator('#nextTranscription')).toBeVisible();
  };
  await finish();
  await page.screenshot({ path: info.outputPath('next.png') });
  await page.locator('#nextTranscription').click();
  await send({ type: 'transcription_frames', runId: 'first', status: 'done' });
  await expect(page.locator('#dropZone')).toBeFocused();
  await expect(page.locator('#dropZone')).toBeInViewport();
  await expect(page.locator('#singleMediaFields')).toBeHidden();
  await expect(page.locator('#mediaPath')).toHaveValue('');
  await expect(page.locator('#outputFolder')).toHaveValue('');
  await expect(page.locator('#srtPath')).toHaveValue('');
  await expect(page.locator('#jsonPath')).toHaveValue('D:\\Output\\manual.mosp');
  await expect(page.locator('#taskProgress')).toBeHidden();
  await expect(page.locator('#model')).toHaveValue(model);
  await expect(page.locator('#apiKey')).toHaveValue('test-key');
  await expect(page.locator('#start')).toBeDisabled();
  await send({ type: 'dropMedia', path: 'D:\\Demo\\next.wav' });
  await expect(page.locator('#audioTrackField')).toBeHidden();
  await expect(page.locator('#srtPath')).toHaveValue(/next.*\.srt$/);
  await finish();
  await page.locator('#closeTranscriptionResult').click();
  await expect(page.locator('#mediaPath')).toHaveValue('D:\\Demo\\next.wav');
  await page.locator('#clearMedia').click();
  await expect(page.locator('#dropZone')).toBeVisible();
  await expect(page.locator('#start')).toBeDisabled();
});

test('the drop card and keyboard choose media while preserving path, tracks, output and replacement', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.__mediaChoices = 0;
    document.getElementById('pickMedia').addEventListener('click', () => { window.__mediaChoices += 1; });
  });
  await page.locator('#dropZone').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#selectedMediaName')).toHaveText('clip.mp4');
  await expect(page.locator('#singleMediaFields')).toBeVisible();
  await expect(page.locator('#audioTrack')).toBeVisible();
  await expect(page.locator('#srtPath')).not.toHaveValue('');
  expect(await page.evaluate(() => window.__mediaChoices)).toBe(1);
  await page.locator('#replaceMedia').click();
  expect(await page.evaluate(() => window.__mediaChoices)).toBe(2);
  await page.locator('#clearMedia').click();
  const bubble = await page.locator('.media-drop-bubble').boundingBox();
  await page.mouse.click(bubble.x + bubble.width / 2, bubble.y + bubble.height / 2);
  await expect(page.locator('#selectedMediaName')).toHaveText('clip.mp4');
  expect(await page.evaluate(() => window.__mediaChoices)).toBe(3);
});

test('batch entry, multiple-file drop and language switching do not erase the drop card markup', async ({ page }) => {
  await open(page);
  await page.locator('#mediaOpenBatch').click();
  await expect(page.locator('#pageBatch')).toBeVisible();
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#dropZone .media-drop-art')).toHaveAttribute('src', 'artwork/ready.webp');
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(page.locator('#mediaDropTitle')).toHaveText('Drop video or audio');
  await expect(page.locator('.media-drop-bubble')).toHaveText('Gimme!');
  await expect(page.locator('#dropZone .media-drop-art')).toBeVisible();
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([], 'one.mp4'));
    transfer.items.add(new File([], 'two.wav'));
    document.getElementById('dropZone').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(page.locator('#pageBatch')).toBeVisible();
  await expect(page.locator('.batch-row')).toHaveCount(2);
});

test('media card remains usable in both themes and narrow windows', async ({ page }, info) => {
  await open(page);
  for (const dark of [false, true]) {
    if (dark) await page.locator('#themeToggle').click();
    for (const width of [1080, 1000, 884, 700, 414, 375, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await page.locator('#mediaCard').evaluate(card => {
        const drop = card.querySelector('#dropZone');
        const title = card.querySelector('#mediaTitle');
        const batch = card.querySelector('.media-batch-entry');
        const art = drop.querySelector('.media-drop-art').getBoundingClientRect();
        const bubble = drop.querySelector('.media-drop-bubble').getBoundingClientRect();
        const copy = drop.querySelector('.media-drop-copy').getBoundingClientRect();
        return {
          cardWidth: card.getBoundingClientRect().width,
          inset: art.left - drop.getBoundingClientRect().left,
          bubbleGap: bubble.left - art.right,
          copyGap: Math.max(copy.left - bubble.right, copy.top - art.bottom),
          cardOverflow: card.scrollWidth - card.clientWidth,
          rootOverflow: document.documentElement.scrollWidth - innerWidth,
          headerGap: drop.getBoundingClientRect().top - card.querySelector('.media-card-header').getBoundingClientRect().bottom,
          headerItemsOverlap: title.getBoundingClientRect().right > batch.getBoundingClientRect().left && title.getBoundingClientRect().bottom > batch.getBoundingClientRect().top,
        };
      });
      if (width === 1080) expect(layout.cardWidth).toBe(760);
      if (width >= 700) expect(layout.inset).toBeLessThanOrEqual(32);
      expect(layout.bubbleGap).toBeGreaterThanOrEqual(8);
      expect(layout.copyGap).toBeGreaterThanOrEqual(8);
      if (width === 375 || width === 414) {
        await page.locator('#mediaCard').screenshot({ path: info.outputPath('bubble-' + width + '-' + dark + '.png') });
      }
      expect(layout.cardOverflow).toBeLessThanOrEqual(1);
      expect(layout.rootOverflow).toBeLessThanOrEqual(1);
      expect(layout.headerGap).toBeGreaterThanOrEqual(14);
      expect(layout.headerItemsOverlap).toBe(false);
      const directory = process.env.MAW_MEDIA_CARD_ARTIFACT_DIR;
      if (directory && [884, 375].includes(width)) {
        mkdirSync(directory, { recursive: true });
        await page.locator('#mediaCard').screenshot({ path: path.join(directory, `${dark ? 'dark' : 'light'}-${width}.png`), animations: 'disabled' });
      }
    }
  }
});
