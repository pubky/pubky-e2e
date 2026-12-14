import type { Page } from 'playwright-core';
import { clickHydrated } from '../hydrate';

const JOIN_PATHS = new Set(['/onboarding/human', '/onboarding/join']);

function pathnameOf(page: Page): string {
  return new URL(page.url()).pathname;
}

export async function startSignUp(page: Page, baseUrl: string): Promise<void> {
  const response = await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  if (response?.status() === 401) {
    throw new Error(
      'staging.pubky.app returned 401. Check STAGING_BASIC_AUTH_USER and STAGING_BASIC_AUTH_PASS.',
    );
  }

  await clickHydrated(page, '#create-account-btn', (url) => JOIN_PATHS.has(url.pathname));

  // Passport-enabled staging opens /onboarding/join. SMS sign-up is the own-keys path.
  if (pathnameOf(page) === '/onboarding/join') {
    await page.locator('[data-testid="join-manage-own-keys"]:visible').click();
    await page.waitForURL((url) => url.pathname === '/onboarding/human', { timeout: 60_000 });
  }
}
