import { env } from '../../config/env';
import { maybeCleanupPubkySessionStateAndReload, openPubkyAppWithBasicAuth, switchToMobileBrowser, switchToPubkyRing, waitForAppInForeground } from '../helpers/apps';
import { pubkyAppPage } from '../pageobjects/pubky-app.page';
import { pubkyRingPage } from '../pageobjects/pubky-ring.page';

describe('Existing key sign-in via Pubky Ring', () => {
  before(async () => {
    await switchToMobileBrowser();
    await openPubkyAppWithBasicAuth();
    await maybeCleanupPubkySessionStateAndReload();
  });

  it('imports known staging seed phrase in Ring and signs in to pubky-app', async () => {
    if (!env.ringExistingProfileSeedPhrase) {
      throw new Error('RING_EXISTING_PROFILE_SEED_PHRASE is required for existing-key sign-in scenario');
    }

    await switchToPubkyRing();
    await pubkyRingPage.completeFirstRunUntilHome();
    await pubkyRingPage.ensureExistingProfileSeedImported(env.ringExistingProfileSeedPhrase);

    await switchToMobileBrowser();
    await pubkyAppPage.openSignIn();
    await pubkyAppPage.tapSignInWithRing();

    await waitForAppInForeground(env.ringAppBundleId);
    await pubkyRingPage.approveAuthorisationRequest();

    await switchToMobileBrowser();
    await pubkyAppPage.assertSignedInFromRing();
  });
});
