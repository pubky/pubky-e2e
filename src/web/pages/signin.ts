import type { Page } from 'playwright-core';
import { copyPubkyAuthLink } from './auth-link';

export async function openSignIn(page: Page, baseUrl: string): Promise<void> {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator('#header-sign-in-btn').click();
  await page.waitForURL((url) => url.pathname === '/sign-in', { timeout: 60_000 });
  await page.locator('[data-testid="sign-in-qr-card"]').waitFor({ state: 'visible', timeout: 60_000 });
}

export async function copySignInGrant(page: Page): Promise<string> {
  const link = await copyPubkyAuthLink(page);
  if (!link.startsWith('pubkyauth://signin')) {
    throw new Error('Sign-in did not copy a signin pubkyauth URL.');
  }
  return link;
}
