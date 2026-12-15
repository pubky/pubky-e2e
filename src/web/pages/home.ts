import type { Page } from 'playwright-core';
import { readCopiedText } from '../browser';

export async function createHomePost(page: Page, content: string): Promise<void> {
  const composer = page.locator('[data-cy="home-post-input"]');
  const textarea = composer.locator('textarea');
  await textarea.waitFor({ state: 'visible', timeout: 30_000 });
  await textarea.fill(content);

  // The composer stays filled until the homeserver accepts the post.
  const written = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' && response.url().includes('/pub/social/v1/posts/'),
    { timeout: 45_000 },
  );
  await composer.locator('[data-cy="post-input-action-bar-post"]').click();
  const response = await written;
  if (!response.ok()) {
    throw new Error(`Post write was rejected (HTTP ${response.status()}).`);
  }
  await page.waitForFunction(
    () => {
      const field = document.querySelector('[data-cy="home-post-input"] textarea');
      return field instanceof HTMLTextAreaElement && field.value.length === 0;
    },
    undefined,
    { timeout: 15_000 },
  );

  const card = page.locator('[data-cy="timeline-posts"] [data-cy="post-card"]').filter({ hasText: content });
  const newer = page.locator('[data-cy="new-posts-button"]');
  const cardReady = card.waitFor({ state: 'visible', timeout: 45_000 }).catch(() => undefined);
  const newerReady = newer.waitFor({ state: 'visible', timeout: 45_000 }).catch(() => undefined);
  await Promise.race([cardReady, newerReady]);
  if ((await card.count()) === 0 && (await newer.isVisible().catch(() => false))) {
    await newer.click();
  }
  try {
    await card.waitFor({ state: 'visible', timeout: 30_000 });
  } catch (error) {
    const count = await card.count().catch(() => 0);
    throw new Error(`Timeline matched ${count} post cards for "${content}" (expected exactly 1).`, { cause: error });
  }
  const cardCount = await card.count();
  if (cardCount !== 1) {
    throw new Error(`Timeline matched ${cardCount} post cards for "${content}" (expected exactly 1).`);
  }
}

/** Clicks the profile copy control and returns the valid 52-char pubky written to the clipboard. */
export async function copyProfilePublicKey(page: Page): Promise<string> {
  await page.locator('[data-cy="header-nav-profile-btn"]').click();
  await page.locator('[data-testid="profile-page-header"]').waitFor({ state: 'visible', timeout: 30_000 });
  await page.evaluate('window.__copied = ""');
  await page.locator('[data-cy="profile-copy-pubkey-btn"]').click();
  const copied = (await readCopiedText(page)).trim();
  if (!/^pubky[0-9a-z]{52}$/.test(copied)) {
    throw new Error(`Profile copy did not yield a valid pubky public key (got length ${copied.length}).`);
  }
  return copied;
}

/** Verifies the profile page header displays the expected profile name. */
export async function assertProfileName(page: Page, expectedName: string): Promise<void> {
  const header = page.locator('[data-testid="profile-page-header"]');
  await header.waitFor({ state: 'visible', timeout: 30_000 });
  const text = (await header.innerText()).replace(/\s+/g, ' ').trim();
  if (!text.includes(expectedName)) {
    throw new Error(`Profile header did not display "${expectedName}". Header said: ${text.slice(0, 160)}`);
  }
}
