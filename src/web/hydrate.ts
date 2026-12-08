import type { Page } from 'playwright-core';

/**
 * Next.js paints controls in the server HTML before their click handlers exist.
 * Wait for the React props, then click until the URL matches.
 */
export async function clickHydrated(page: Page, selector: string, until: (url: URL) => boolean): Promise<void> {
  const control = page.locator(selector);
  await control.waitFor({ state: 'visible', timeout: 60_000 });
  await page
    .waitForFunction(
      (target) => {
        const element = document.querySelector(target);
        if (!element) return false;
        return Object.keys(element).some(
          (key) => key.startsWith('__reactProps$') || key.startsWith('__reactFiber$'),
        );
      },
      selector,
      { timeout: 30_000 },
    )
    .catch(() => undefined);

  const deadline = Date.now() + 60_000;
  while (!until(new URL(page.url()))) {
    if (Date.now() >= deadline) {
      throw new Error(`Clicking ${selector} stayed on ${new URL(page.url()).pathname}.`);
    }
    await control.click({ timeout: 10_000 });
    await page.waitForURL(until, { timeout: 5_000 }).catch(() => undefined);
  }
}
