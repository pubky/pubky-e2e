import { env } from '../../config/env';
import {
  maybeCleanupPubkySessionStateAndReload,
  openPubkyAppWithBasicAuth,
  switchToMobileBrowser,
  switchToPubkyRing,
  waitForAppInForeground,
  waitForRingAppOrConfirmOpenPrompt,
} from '../helpers/apps';
import { pubkyAppPage } from '../pageobjects/pubky-app.page';
import { pubkyRingPage } from '../pageobjects/pubky-ring.page';

describe('SMS signup via Pubky Ring', () => {
  before(async () => {
    await switchToMobileBrowser();
    await openPubkyAppWithBasicAuth();
    await maybeCleanupPubkySessionStateAndReload();
  });

  it('signs up via SMS, authorises in Ring, and posts first message', async () => {
    if (!env.stagingSmsBypassNumber) {
      throw new Error('STAGING_SMS_BYPASS_NUMBER is required for SMS signup scenario');
    }
    if (!env.stagingSmsBypassCode) {
      throw new Error('STAGING_SMS_BYPASS_CODE is required for SMS signup scenario');
    }

    await switchToPubkyRing();
    await pubkyRingPage.completeFirstRunUntilHome();
    await switchToMobileBrowser();

    await pubkyAppPage.openLandingPage();
    await pubkyAppPage.goToHumanOnboardingFromLanding();
    await pubkyAppPage.startSmsSignUpFlow(env.stagingSmsBypassNumber);
    await pubkyAppPage.continueWithPubkyRing();
    await pubkyAppPage.tapAuthoriseWithRing();
    await waitForRingAppOrConfirmOpenPrompt(60000);
    await pubkyRingPage.approveAuthorisationRequest();

    await switchToMobileBrowser();
    await waitForAppInForeground(env.safariBundleId, 60000);
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await pubkyAppPage.completeProfileAndCreateFirstPost({
      profileName: `Pubky-E2E ${stamp}`,
      profileBio: "Running 'sms-signup-ring-auth' E2E",
      postContent: `Hello from 'sms-signup-ring-auth' E2E @ ${stamp}`,
    });
  });
});
