import type { Page } from 'playwright-core';
import { readCopiedText } from '../browser';

export async function createHomePost(page: Page, content: string): Promise<void> {
  const composer = page.locator('[data-cy="home-post-input"]');
  const textarea = composer.locator('textarea');
  await textarea.waitFor({ state: 'visible', timeout: 30_000 });
  await textarea.fill(content);
  await composer.locator('[data-cy="post-input-action-bar-post"]').click();
  await textarea.waitFor({ state: 'visible' });
  const cleared = await textarea.inputValue();
  if (cleared.length > 0) {
    throw new Error('Post composer was not cleared after submit.');
  }

  const card = page.locator('[data-cy="timeline-posts"] [data-cy="post-card"]').filter({ hasText: content });
  const appeared = await card
    .first()
    .waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true)
    .catch(() => false);
  if (appeared) return;

  const newer = page.locator('[data-cy="new-posts-button"]');
  if (await newer.isVisible().catch(() => false)) {
    await newer.click();
  }
  await card.first().waitFor({ state: 'visible', timeout: 30_000 });
}

/** Clicks the profile copy control and returns whatever the app wrote to the clipboard. */
export async function copyProfilePublicKey(page: Page): Promise<string> {
  await page.locator('[data-cy="header-nav-profile-btn"]').click();
  await page.locator('[data-testid="profile-page-header"]').waitFor({ state: 'visible', timeout: 30_000 });
  await page.evaluate('window.__copied = ""');
  await page.locator('[data-cy="profile-copy-pubkey-btn"]').click();
  const copied = (await readCopiedText(page)).trim();
  if (!copied.startsWith('pubky')) {
    throw new Error('Profile copy did not yield a pubky string.');
  }
  return copied;
}
