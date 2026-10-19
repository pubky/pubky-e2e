import { env } from '../../config/env';
import { maybeCleanupPubkySessionStateAndReload, openPubkyAppWithBasicAuth, switchToMobileBrowser } from '../helpers/apps';
import { locksSkipReason } from '../helpers/locks';
import { bitkitPage } from '../pageobjects/bitkit.page';
import { pubkyAppPage } from '../pageobjects/pubky-app.page';

const skipReason = locksSkipReason();
if (skipReason) {
  console.warn(`Skipping Locks scenario: ${skipReason}`);
}

function pubkyKey(value: string): string {
  return value.trim().replace(/^pubky:\/\//i, '').replace(/^pubky:/i, '').toLowerCase();
}

(skipReason ? describe.skip : describe)('Locks: buyer pays bitcoin to unlock a post', () => {
  it('publishes locked content and unlocks it from a funded Bitkit wallet on regtest', async function () {
    this.timeout(env.locksFundingTimeoutMs + 15 * 60 * 1000);

    await switchToMobileBrowser();
    await openPubkyAppWithBasicAuth();
    await maybeCleanupPubkySessionStateAndReload();

    const runtime = await pubkyAppPage.readLocksRuntimeConfig();
    if (!runtime.lockServer || !runtime.paykitServerUrl) {
      throw new Error(
        'Locks is hidden on this pubky-app. It needs PUBKY_RUNTIME_LOCK_SERVER and PUBKY_RUNTIME_PAYKIT_SERVER_URL.',
      );
    }
    if (new URL(runtime.paykitServerUrl).origin !== new URL(env.paykitServerUrl).origin) {
      throw new Error(
        `pubky-app Paykit origin ${runtime.paykitServerUrl} does not match PAYKIT_SERVER_URL ${env.paykitServerUrl}.`,
      );
    }
    if (env.lockServerPubky && pubkyKey(runtime.lockServer) !== pubkyKey(env.lockServerPubky)) {
      throw new Error(`pubky-app lock server ${runtime.lockServer} does not match LOCK_SERVER_PUBKY ${env.lockServerPubky}.`);
    }

    const stamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const secret = `Locked secret from locks-pay-to-unlock @ ${stamp}`;
    const teaser = `Locked teaser from locks-pay-to-unlock @ ${stamp}`;

    await bitkitPage.restoreWallet(env.locksCreatorSeedPhrase);
    await bitkitPage.ensurePubkyProfile('Locks creator');
    await switchToMobileBrowser();
    await pubkyAppPage.signInWithBitkit({ name: 'Locks creator', bio: "Running 'locks-pay-to-unlock' creator" });
    await pubkyAppPage.publishLockedPost({
      secret,
      teaser,
      title: 'Locked content',
      priceSats: env.locksPriceSats,
    });
    await pubkyAppPage.assertTextShown('My locked content');
    await pubkyAppPage.assertTextShown(secret);
    const postUrl = await browser.getUrl();

    await maybeCleanupPubkySessionStateAndReload();
    await bitkitPage.restoreWallet(env.bitkitRestoreMnemonic);
    await bitkitPage.ensurePubkyProfile('Locks buyer');
    await bitkitPage.waitUntilFunded(env.locksMinBalanceSats, env.locksFundingTimeoutMs);

    await switchToMobileBrowser();
    await pubkyAppPage.signInWithBitkit({ name: 'Locks buyer', bio: "Running 'locks-pay-to-unlock' buyer" });
    await pubkyAppPage.openPostUrl(postUrl);
    await pubkyAppPage.payToUnlockWithBitkit(secret);
  });
});
