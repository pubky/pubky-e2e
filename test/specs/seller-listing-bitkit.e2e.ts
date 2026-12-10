import path from 'node:path';
import { restoreWalletFromSeed } from '../../src/device/bitkit-wallet';
import { deleteListing, deleteStaleListings, signInSellerAndPublish } from '../../src/flows/seller-listing';
import { requireJ3Env } from '../../src/lib/env';
import { fetchShopCountry, sellingBlockReason } from '../../src/lib/exit-country';
import { RUN_ID } from '../../src/lib/run';
import { currentRecording, runStep } from '../../src/lib/videos';
import { launchStagingBrowser, type StagingBrowser } from '../../src/web/browser';

type Cleanup = {
  web?: StagingBrowser;
  listingPath?: string;
  title?: string;
  pubky?: string;
};

const cleanup: Cleanup = {};

function listingTitle(): string {
  const run = process.env.GITHUB_RUN_ID || RUN_ID;
  const attempt = process.env.GITHUB_RUN_ATTEMPT || '1';
  return `e2e-${run}-${attempt}`;
}

describe('Seller listing approved in Bitkit', () => {
  after(async () => {
    const web = cleanup.web;
    if (!web) return;
    try {
      if (cleanup.listingPath) {
        await deleteListing(web.page, requireJ3Env().pubkyAppBaseUrl, cleanup.listingPath);
      }
      if (cleanup.pubky && cleanup.title) {
        await deleteStaleListings(web.page, requireJ3Env().pubkyAppBaseUrl, cleanup.pubky, cleanup.title);
      }
      console.log('seller listing cleanup: listing delete attempted');
    } catch (error) {
      console.warn(`seller listing cleanup skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      try {
        await web.saveArtefacts(path.resolve('artifacts', 'web'));
      } finally {
        await web.close();
        cleanup.web = undefined;
      }
    }
  });

  it('lists a regtest item as the seller wallet', async function () {
    this.timeout(40 * 60 * 1000);
    const skip = process.env.J3_SKIP_REASON?.trim();
    if (skip) {
      console.warn(skip);
      this.skip();
      return;
    }
    const country = await fetchShopCountry();
    console.log(`seller listing: shop client-region ${country || 'unread'}`);
    const blocked = sellingBlockReason(country, 'Shop client-region');
    if (blocked) throw new Error(blocked);

    const env = requireJ3Env();
    const title = listingTitle();
    cleanup.title = title;

    await runStep('seller: restore wallet', () => restoreWalletFromSeed(env.sellerSeed, 'seller'));

    cleanup.web = await launchStagingBrowser({
      baseUrl: env.pubkyAppBaseUrl,
      username: env.basicAuthUser,
      password: env.basicAuthPass,
      recordVideoTo: currentRecording(),
    });
    const published = await runStep('seller: publish listing', () =>
      signInSellerAndPublish(cleanup.web as NonNullable<typeof cleanup.web>, title, 'seller'),
    );
    cleanup.listingPath = published.listingPath;
    cleanup.pubky = published.sellerPubky;
    console.log('seller listing step 4: listing is visible without the seller session');
  });
});
