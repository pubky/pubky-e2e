import type { Page } from 'playwright-core';
import { noteSyncMarker } from '../../lib/videos';
import { clickHydrated } from '../hydrate';
import { copyPubkyAuthLink } from './auth-link';

export async function openSignIn(page: Page, baseUrl: string): Promise<void> {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await clickHydrated(page, '#header-sign-in-btn', (url) => url.pathname === '/sign-in');
  // Staging's sign-in QR is one control for Ring and Bitkit. It does not use sign-in-qr-card.
  await page.locator('button[aria-label="Copy authentication link"]').waitFor({ state: 'visible', timeout: 60_000 });
}

export async function copySignInGrant(page: Page): Promise<string> {
  const link = await copyPubkyAuthLink(page);
  noteSyncMarker('auth-link-copied');
  if (!link.startsWith('pubkyauth://signin')) {
    throw new Error('Sign-in did not copy a signin pubkyauth URL.');
  }
  return link;
}
