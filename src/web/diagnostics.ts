import type { Page } from 'playwright-core';
import { liveFrames, withProbeTimeout } from './pages/auth-link';

/**
 * Diagnostics-only helpers for error messages and logs.
 * Never use these to decide pass/fail or control flow.
 */
export async function diagnosticShopExcerpt(page: Page, maxChars = 300): Promise<string> {
  const frame = page.frameLocator('iframe[src*="/shop-embed"]');
  const text = await withProbeTimeout(frame.locator('body').innerText({ timeout: 1_000 }), '');
  return text.replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

export async function diagnosticAllFramesExcerpt(page: Page, maxChars = 300): Promise<string> {
  const parts = await Promise.all(
    liveFrames(page).map((frame) => withProbeTimeout(frame.locator('body').innerText({ timeout: 1_000 }), '')),
  );
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}
