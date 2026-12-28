import { fileURLToPath } from 'node:url';

// file: storage is not guaranteed to survive a document reload. Give the
// persistence cases a stable origin, using the real page and fixture bundle.
// Playwright answers every request locally; no listener or storage mock.
export async function openLauncherStorageFixture(page, fixtureUrl) {
  const origin = 'http://127.0.0.1:39834';
  const files = new Map([
    'web/launcher/index.html', 'web/launcher/launcher.css', 'web/launcher/choices.css',
    'web/launcher/transcription.css', 'web/launcher/workbench.css',
    'web/shared/jev-settings.css', 'web/shared/window-frame.css',
    'web/shared/new-feats/startup.js', 'web/shared/new-feats/gallery.css',
    'assets/show.webp', 'assets/support-qr.png',
    'web/launcher/artwork/ready.webp', 'web/launcher/artwork/dictation-1.webp', 'web/launcher/artwork/dictation-2.webp',
    'web/launcher/artwork/failed.webp', 'web/launcher/artwork/done.webp',
  ].map(name => [`/${name}`, new URL(`../../${name}`, import.meta.url)]));
  files.set('/web/launcher/boot/launcher-bundle.js', new URL('launcher-fixture.js', fixtureUrl));
  await page.route(`${origin}/**`, route => {
    const file = files.get(new URL(route.request().url()).pathname);
    return file ? route.fulfill({ path: fileURLToPath(file) }) : route.fulfill({ status: 404 });
  });
  await page.goto(`${origin}/web/launcher/index.html`);
  await completeStaticLauncherDiscovery(page);
}

// File-page journeys have an absent or injected host. Complete discovery via
// the real listener, leaving application clocks and bridge methods untouched.
// The native timeout journey stays in launcher-interactions.spec.mjs.
export async function completeStaticLauncherDiscovery(page) {
  await page.evaluate(() => window.dispatchEvent(new Event('pywebviewready')));
}

// Opt out before navigation so the startup dialog cannot take focus from
// unrelated Launcher journeys. Gallery tests use the real default instead.
export async function disableLauncherStartupCard(page) {
  await page.addInitScript(() => localStorage.setItem(
    'maw.new-features.launcher.v1', JSON.stringify({ enabled: false, seen: [], recent: '' })));
}
