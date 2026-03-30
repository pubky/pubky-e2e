import { env } from '../../config/env';
import { maybeCleanupPubkySessionStateAndReload, openPubkyAppWithBasicAuth, switchToMobileBrowser, waitForAppInForeground } from '../helpers/apps';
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

    await pubkyAppPage.openLandingPage();
    await pubkyAppPage.goToHumanOnboardingFromLanding();
    await pubkyAppPage.startSmsSignUpFlow(env.stagingSmsBypassNumber);
    await pubkyAppPage.waitUntilScanScreen();
    await pubkyAppPage.tapAuthoriseWithRing();

    await waitForAppInForeground(env.ringAppBundleId);
    await pubkyRingPage.approveAuthorisationRequest();

    await switchToMobileBrowser();
    await pubkyAppPage.completeProfileAndCreateFirstPost();
  });
});
