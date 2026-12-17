import path from 'node:path';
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
  watchCheckout,
  withBrowser,
} from '../../src/flows/marketplace-purchase';
import { requireMarketplaceEnv } from '../../src/lib/env';
import { markPaykitFailure, markPaykitPassed, resetPaykitLatency } from '../../src/lib/paykit-latency';
import { RUN_ID } from '../../src/lib/run';
import { runStep } from '../../src/lib/videos';
import {
  confirmPhysicalOrderDelivery,
  markOrderShipped,
  verifySellerPackingSlipAddress,
  waitForOrderStatus,
  type ShipmentInput,
  type ShippingAddressInput,
} from '../../src/web/pages/checkout';
import { LISTING_PRICE_SATS, PHYSICAL_SHIPPING_SATS } from '../../src/web/pages/shop';

const LISTING_SATS = Number.parseInt(LISTING_PRICE_SATS, 10);
const SHIPPING_SATS = Number.parseInt(PHYSICAL_SHIPPING_SATS, 10);
const TOTAL_SATS = LISTING_SATS + SHIPPING_SATS;
const SPEC_SLUG = 'marketplace-physical-bitkit';
const PRODUCT_IMAGE_PATH = path.resolve(__dirname, '..', 'fixtures', 'heinz-baked-beans.jpg');

const BUYER_SHIPPING_ADDRESS: ShippingAddressInput = {
  name: 'E2E Beans Buyer',
  countryCode: 'CH',
  countryName: 'Switzerland',
  line1: 'Bahnhofstrasse 1',
  city: 'Zurich',
  region: 'ZH',
  postalCode: '8001',
};

const cleanup = createMarketplaceCleanup();

describe('Marketplace physical sell and buy in Bitkit', () => {
  after(async () => {
    await cleanupMarketplaceRun(cleanup, {
      specSlug: SPEC_SLUG,
      latencyReportPath: path.resolve('artifacts', 'paykit-latency-physical.json'),
    });
  });

  it('sells a physical item, encrypts shipping, pays with Bitkit, ships, and confirms delivery', async function () {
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

      const env = requireMarketplaceEnv();
      const title = buildListingTitle('physical');
      const runTag = (process.env.GITHUB_RUN_ID?.trim() || RUN_ID).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'e2e';
      const shipment: ShipmentInput = {
        carrier: 'DHL',
        trackingNumber: `DHL-${runTag}-BEANS`,
      };

      const { seller, listing } = await restoreSellerAndPublishListing(cleanup, {
        kind: 'physical',
        title,
        description:
          'Ralph Steadman-style ink and watercolour print of a tin of Heinz Baked Beans. Physical regtest listing created by pubky-e2e.',
        image: { path: PRODUCT_IMAGE_PATH },
        priceSats: LISTING_PRICE_SATS,
        countryCode: 'CH',
        quantity: '1',
        shipping: {
          label: 'Standard shipping',
          priceSats: PHYSICAL_SHIPPING_SATS,
          minDays: '3',
          maxDays: '7',
          weightGrams: '500',
          lengthCm: '12',
          widthCm: '10',
          heightCm: '14',
        },
      });

      const buyer = await restoreBuyerAndSignIn(cleanup, title, listing.sellerPubky);

      await runBuyerCheckoutAndConfirmPaid({
        seller,
        buyer,
        listing,
        title,
        expectedSats: TOTAL_SATS,
        shippingAddress: BUYER_SHIPPING_ADDRESS,
        traceName: 'web-checkout-physical',
      });

      const stopSellerFulfilmentTrace = watchCheckout(seller.page, 'seller-fulfilment-physical');
      try {
        await runStep('seller: packing slip', () =>
          withBrowser(async () => {
            await seller.page.bringToFront().catch(() => undefined);
            await verifySellerPackingSlipAddress(seller.page, env.pubkyAppBaseUrl, title, BUYER_SHIPPING_ADDRESS);
          }),
        );

        await runStep('seller: mark shipped', () =>
          withBrowser(async () => {
            await seller.page.bringToFront().catch(() => undefined);
            await markOrderShipped(seller.page, env.pubkyAppBaseUrl, title, shipment);
          }),
        );

        await runStep('buyer: confirm delivery', () =>
          withBrowser(async () => {
            await buyer.page.bringToFront().catch(() => undefined);
            await confirmPhysicalOrderDelivery(buyer.page, env.pubkyAppBaseUrl, title, shipment);
          }),
        );

        await runStep('seller: order delivered', () =>
          withBrowser(async () => {
            await seller.page.bringToFront().catch(() => undefined);
            await waitForOrderStatus(seller.page, env.pubkyAppBaseUrl, title, 'delivered');
          }),
        );
      } finally {
        stopSellerFulfilmentTrace();
      }

      markPaykitPassed();
      await buyer.close();
      cleanup.buyer = undefined;

      console.log(
        `marketplace physical: item ${LISTING_SATS} sats + shipping ${SHIPPING_SATS} sats = ${TOTAL_SATS} sats. Buyer minimum funded balance was ${BUYER_MINIMUM_SATS} sats.`,
      );
    } catch (error) {
      cleanup.failed = true;
      markPaykitFailure('test failure', error instanceof Error ? error.message : 'unknown error');
      throw error;
    }
  });
});
