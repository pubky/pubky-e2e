import type { Page } from 'playwright-core';

/**
 * Next.js paints controls in the server HTML before their click handlers exist.
 * Waits for React hydration on the control, then clicks ONCE and waits for navigation.
 */
export async function clickHydrated(page: Page, selector: string, until: (url: URL) => boolean): Promise<void> {
  const control = page.locator(selector);
  await control.waitFor({ state: 'visible', timeout: 60_000 });
  await page.waitForFunction(
    (target) => {
      const element = document.querySelector(target);
      if (!element) return false;
      return Object.keys(element).some(
        (key) => key.startsWith('__reactProps$') || key.startsWith('__reactFiber$'),
      );
    },
    selector,
    { timeout: 30_000 },
  );
  if (until(new URL(page.url()))) return;
  await control.click({ timeout: 10_000 });
  await page.waitForURL(until, { timeout: 30_000 });
}
