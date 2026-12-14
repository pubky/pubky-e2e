import type { Page } from 'playwright-core';
import { noteWebReachedSignedIn } from '../../device/bitkit-auth';
import { withRecordingRedaction } from '../../lib/videos';
import { readCopiedText } from '../browser';

const SIGNUP_GRANT = /^pubkyauth:\/\/signup_grant\?/;

export async function submitSmsCode(page: Page, phoneNumber: string, code: string): Promise<void> {
  await withRecordingRedaction('browser', () => fillSmsCode(page, phoneNumber, code), 'SMS code removed');
}

async function fillSmsCode(page: Page, phoneNumber: string, code: string): Promise<void> {
  await page.locator('[data-testid="human-sms-card-receive-sms-btn"]').click();
  await page.locator('input[type="tel"]').fill(phoneNumber);
  await page.locator('#human-phone-send-code-btn').click();
  await page.locator('[data-testid="human-phone-code-card"]').waitFor({ state: 'visible', timeout: 30_000 });

  for (let index = 0; index < code.length; index += 1) {
    const input = page.locator(`[data-testid="human-phone-code-input-${index}-input"]`);
    await input.click();
    await input.fill(code.charAt(index));
  }

  const verify = page.locator('#human-phone-send-code-btn');
  await page.waitForFunction(() => {
    const button = document.querySelector('#human-phone-send-code-btn');
    return button instanceof HTMLButtonElement && !button.disabled;
  });
  await verify.click();
}

export async function chooseBitkit(page: Page): Promise<void> {
  await page.waitForURL((url) => url.pathname.includes('/onboarding/install'), { timeout: 60_000 });
  await page.locator('#continue-with-bitkit-btn').click();
  await page.waitForURL(
    (url) => url.pathname.includes('/onboarding/scan') && url.searchParams.get('keychain') === 'bitkit',
    { timeout: 60_000 },
  );
}

/** Copies the signup_grant link. The query string is not logged. */
export async function copySignupGrant(page: Page): Promise<string> {
  await page.locator('[data-testid="scan-qr-card"]').waitFor({ state: 'visible', timeout: 60_000 });
  await page.waitForFunction(
    () => {
      const button = document.querySelector('button[aria-label="Copy authentication link"]');
      return button instanceof HTMLButtonElement && !button.disabled;
    },
    undefined,
    { timeout: 60_000 },
  );
  await page.locator('button[aria-label="Copy authentication link"]').click();
  const link = (await readCopiedText(page)).trim();
  if (!SIGNUP_GRANT.test(link)) {
    throw new Error('Copied authentication link was not a pubkyauth signup_grant URL.');
  }
  return link;
}

/**
 * A brand-new key can be asked to pass the social migration gate before profile setup.
 * Sign-in Cypress clicks the same buttons. Sign-up may skip the gate; this only clicks
 * when that screen is actually showing.
 */
export async function waitForProfileStep(page: Page): Promise<void> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const pathname = new URL(page.url()).pathname;
    await noteWebReachedSignedIn(page);
    if (pathname.includes('/onboarding/profile')) return;
    if (pathname.includes('/migration')) {
      const confirm = page.locator('#social-migration-confirm-navigation-continue-btn');
      const summary = page.locator('#social-migration-summary-navigation-continue-btn');
      if (await confirm.isVisible().catch(() => false)) {
        await confirm.click();
      } else if (await summary.isVisible().catch(() => false)) {
        await summary.click();
      }
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error(`Timed out waiting for /onboarding/profile (path ${new URL(page.url()).pathname}).`);
}

export async function finishOnboarding(page: Page, profileName: string, profileBio: string): Promise<void> {
  await page.locator('#profile-name-input').fill(profileName);
  await page.locator('#profile-bio-input').fill(profileBio);
  await page.locator('#profile-finish-btn').click();

  await page.waitForURL((url) => url.pathname === '/onboarding/tags', { timeout: 60_000 });
  const tags = page.locator('[data-testid="tags-of-interest-form"]');
  await tags.waitFor({ state: 'visible' });
  await tags.locator('#profile-finish-btn').click();

  await page.waitForURL((url) => url.pathname === '/onboarding/follow', { timeout: 60_000 });
  const follow = page.locator('[data-cy="follow-best-matches-form"]');
  await follow.waitFor({ state: 'visible' });
  await page
    .locator('[data-testid="suggested-people-grid"], [data-testid="suggested-people-empty"]')
    .first()
    .waitFor({ state: 'attached', timeout: 60_000 });
  await follow.locator('#profile-finish-btn').click();

  await page.waitForURL((url) => url.pathname === '/home', { timeout: 90_000 });
  await page.locator('#welcome-title').waitFor({ state: 'visible', timeout: 30_000 });
  await page.locator('#welcome-explore-pubky-btn').click();
}
