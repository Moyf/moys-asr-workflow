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
