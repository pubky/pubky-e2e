import type { Page } from 'playwright-core';
import { authorisePubkyLink } from './bitkit-auth';

/**
 * Scan-prompt entry through Create Profile. This is not createProfile(): that helper
 * starts at openPubkyChoice(), which is a different entry from an incoming signup_grant.
 */
export async function authoriseSignupInBitkit(link: string, profileName: string, page?: Page): Promise<void> {
  const kind = await authorisePubkyLink(link, profileName, { page, journey: 'J2' });
  if (kind !== 'new-signup') {
    throw new Error('The signup grant did not open Create Profile.');
  }
}
