// File-page journeys have an absent or injected host. Complete discovery via
// the real listener, leaving application clocks and bridge methods untouched.
// The native timeout journey stays in launcher-interactions.spec.mjs.
export async function completeStaticLauncherDiscovery(page) {
  await page.evaluate(() => window.dispatchEvent(new Event('pywebviewready')));
}

// The first-run gallery is modal. Only opt in for journeys unrelated to the gallery.
export async function dismissLauncherIntro(page) {
  await page.addLocatorHandler(page.locator('.maw-feature-dialog[open]'), () => page.keyboard.press('Escape'));
}
