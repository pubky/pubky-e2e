import type { Page } from 'playwright-core';
import { authorisePubkyLink } from './bitkit-auth';

/**
 * Scan-prompt entry through Create Profile. This is not createProfile(): that helper
 * starts at openPubkyChoice(), which is a different entry from an incoming signup_grant.
 */
export async function authoriseSignupInBitkit(link: string, profileName: string, page?: Page): Promise<void> {
  // A new wallet usually opens Create Profile. Staging can also finish the grant
  // on the web profile step, so either result can continue.
  await authorisePubkyLink(link, profileName, { page, journey: 'signup' });
}
