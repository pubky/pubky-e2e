import type { Page } from 'playwright-core';

export async function startSignUp(page: Page, baseUrl: string): Promise<void> {
  const response = await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  if (response?.status() === 401) {
    throw new Error(
      'staging.pubky.app returned 401. Check STAGING_BASIC_AUTH_USER and STAGING_BASIC_AUTH_PASS.',
    );
  }
  await page.locator('#create-account-btn').click();
  await page.waitForURL((url) => url.pathname.includes('/onboarding/human'), { timeout: 60_000 });
}
