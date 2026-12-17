import {
  buildListingTitle,
  BUYER_MINIMUM_SATS,
  checkMarketplaceEnvSkip,
  cleanupMarketplaceRun,
  createMarketplaceCleanup,
  restoreBuyerAndSignIn,
  restoreSellerAndPublishListing,
  runBuyerCheckoutAndConfirmPaid,
  verifySellingRegionAllowed,
  withBrowser,
} from '../../src/flows/marketplace-purchase';
import { markPaykitFailure, markPaykitPassed, resetPaykitLatency } from '../../src/lib/paykit-latency';
import { RUN_ID } from '../../src/lib/run';
import { runStep } from '../../src/lib/videos';
import { revealDigitalDeliveryText } from '../../src/web/pages/checkout';
import { LISTING_PRICE_SATS } from '../../src/web/pages/shop';

const LISTING_SATS = Number.parseInt(LISTING_PRICE_SATS, 10);
const SPEC_SLUG = 'marketplace-sell-buy-bitkit';

const cleanup = createMarketplaceCleanup();

describe('Marketplace sell and buy in Bitkit', () => {
  after(async () => {
    await cleanupMarketplaceRun(cleanup, { specSlug: SPEC_SLUG });
  });

  it('sells a listing and the buyer pays with Bitkit', async function () {
    this.timeout(45 * 60 * 1000);
    cleanup.failed = false;
    resetPaykitLatency(SPEC_SLUG);

    const skipReason = checkMarketplaceEnvSkip();
    if (skipReason) {
      console.warn(skipReason);
      this.skip();
      return;
    }

    try {
      await verifySellingRegionAllowed();

      const title = buildListingTitle('digital');
      const deliveryText = `Delivered by pubky-e2e ${RUN_ID}.`;

      const { seller, listing } = await restoreSellerAndPublishListing(cleanup, {
        kind: 'digital',
        title,
        deliveryText,
      });

      const buyer = await restoreBuyerAndSignIn(cleanup, title, listing.sellerPubky);

      await runBuyerCheckoutAndConfirmPaid({
        seller,
        buyer,
        listing,
        title,
        expectedSats: LISTING_SATS,
        traceName: 'web-checkout',
      });

      await runStep('buyer: delivery text', () =>
        withBrowser(() => revealDigitalDeliveryText(buyer.page, title, deliveryText)),
      );
      markPaykitPassed();
      await buyer.close();
      cleanup.buyer = undefined;

      console.log(`marketplace: price was ${LISTING_SATS} sats. Buyer minimum funded balance was ${BUYER_MINIMUM_SATS} sats.`);
    } catch (error) {
      cleanup.failed = true;
      markPaykitFailure('test failure', error instanceof Error ? error.message : 'unknown error');
      throw error;
    }
  });
});
