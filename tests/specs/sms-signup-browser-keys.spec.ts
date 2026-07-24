import { env } from '../../config/env';
import { maybeCleanupPubkySessionStateAndReload, openPubkyAppWithBasicAuth, switchToMobileBrowser } from '../helpers/apps';
import { pubkyAppPage } from '../pageobjects/pubky-app.page';

describe('SMS signup with in browser keys', () => {
  before(async () => {
    await switchToMobileBrowser();
    await openPubkyAppWithBasicAuth();
    await maybeCleanupPubkySessionStateAndReload();
  });

  it('signs up via SMS bypass and creates keys in browser', async () => {
    if (!env.stagingSmsBypassNumber) {
      throw new Error('STAGING_SMS_BYPASS_NUMBER is required for SMS signup with browser keys scenario');
    }
    if (!env.stagingSmsBypassCode) {
      throw new Error('STAGING_SMS_BYPASS_CODE is required for SMS signup with browser keys scenario');
    }

    await pubkyAppPage.openLandingPage();
    await pubkyAppPage.goToHumanOnboardingFromLanding();
    await pubkyAppPage.startSmsSignUpFlow(env.stagingSmsBypassNumber);
    await pubkyAppPage.continueWithBrowserKeys();
    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await pubkyAppPage.completeProfileAndCreateFirstPost({
      profileName: `Pubky-E2E ${stamp}`,
      profileBio: "Running 'sms-signup-browser-keys' E2E",
      postContent: `Hello from 'sms-signup-browser-keys' E2E @ ${stamp}`,
    });
  });
});
