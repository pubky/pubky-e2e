import path from 'node:path';
import { restoreWalletFromSeed } from '../../src/device/bitkit-wallet';
import { deleteListing, deleteStaleListings, signInSellerAndPublish } from '../../src/flows/seller-listing';
import { blocktankAuthConfigured } from '../../src/lib/blocktank';
import { requireJ3Env } from '../../src/lib/env';
import { fetchShopCountry, sellingBlockReason } from '../../src/lib/exit-country';
import { RUN_ID } from '../../src/lib/run';
import { currentRecording } from '../../src/lib/videos';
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

describe('J3 seller listing approved in Bitkit', () => {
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
      console.log('J3 cleanup: listing delete attempted');
    } catch (error) {
      console.warn(`J3 cleanup skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      try {
        await web.saveArtefacts(path.resolve('artifacts', 'web'));
      } finally {
        await web.close();
        cleanup.web = undefined;
      }
    }
  });

  it('lists a regtest item as the seller wallet @j3', async function () {
    const skip = process.env.J3_SKIP_REASON?.trim();
    if (skip) {
      console.warn(skip);
      this.skip();
      return;
    }
    const country = await fetchShopCountry();
    console.log(`J3: shop client-region ${country || 'unread'}`);
    const blocked = sellingBlockReason(country, 'Shop client-region');
    if (blocked) throw new Error(blocked);

    const env = requireJ3Env();
    const title = listingTitle();
    cleanup.title = title;

    console.log(`J3: Blocktank auth ${blocktankAuthConfigured() ? 'is set' : 'is unset'} (not used for a listing).`);
    console.log('J3 step 1: restore the seller wallet');
    await restoreWalletFromSeed(env.sellerSeed);

    console.log('J3 step 2: sign in on staging with Bitkit');
    cleanup.web = await launchStagingBrowser({
      baseUrl: env.pubkyAppBaseUrl,
      username: env.basicAuthUser,
      password: env.basicAuthPass,
      recordVideoTo: currentRecording(),
    });
    const published = await signInSellerAndPublish(cleanup.web, title, 'J3');
    cleanup.listingPath = published.listingPath;
    cleanup.pubky = published.sellerPubky;
    console.log('J3 step 4: listing is visible without the seller session');
  });
});
