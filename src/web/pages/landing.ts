import type { Page } from 'playwright-core';

const JOIN_PATHS = new Set(['/onboarding/human', '/onboarding/join']);

function pathnameOf(page: Page): string {
  return new URL(page.url()).pathname;
}

/**
 * The landing button is in the server HTML. A click before Next.js hydrates it
 * has no handler, so the URL stays on /.
 */
async function waitForJoinHandler(page: Page): Promise<void> {
  await page
    .waitForFunction(
      () => {
        const element = document.querySelector('#create-account-btn');
        if (!element) return false;
        return Object.keys(element).some(
          (key) => key.startsWith('__reactProps$') || key.startsWith('__reactFiber$'),
        );
      },
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => undefined);
}

export async function startSignUp(page: Page, baseUrl: string): Promise<void> {
  const response = await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  if (response?.status() === 401) {
    throw new Error(
      'staging.pubky.app returned 401. Check STAGING_BASIC_AUTH_USER and STAGING_BASIC_AUTH_PASS.',
    );
  }

  const join = page.locator('#create-account-btn');
  await join.waitFor({ state: 'visible', timeout: 60_000 });
  await waitForJoinHandler(page);

  const deadline = Date.now() + 60_000;
  while (!JOIN_PATHS.has(pathnameOf(page))) {
    if (Date.now() >= deadline) {
      throw new Error(`Join now did not leave the landing page (path ${pathnameOf(page)}).`);
    }
    await join.click({ timeout: 10_000 });
    await page
      .waitForURL((url) => JOIN_PATHS.has(url.pathname), { timeout: 5_000 })
      .catch(() => undefined);
  }

  // Passport-enabled staging opens /onboarding/join. SMS sign-up is the own-keys path.
  if (pathnameOf(page) === '/onboarding/join') {
    await page.locator('[data-testid="join-manage-own-keys"]:visible').click();
    await page.waitForURL((url) => url.pathname === '/onboarding/human', { timeout: 60_000 });
  }
}
