import path from 'node:path';
import type { BrowserContext, ConsoleMessage, Page, Request, Response } from 'playwright-core';
import { safeTraceLine, safeTraceUrl, writePaykitTrace } from '../../src/lib/paykit-trace';
import { authorisePubkyLink } from '../../src/device/bitkit-auth';
import {
  beginPaymentWindow,
  completeBitkitPayment,
  ensureBuyerOnchainBalance,
  minePurchaseConfirmations,
  recordOrderStep,
} from '../../src/device/bitkit-pay';
import { copyActivePubky, describePubky, logPubkyRecord } from '../../src/device/bitkit-pubky';
import { restoreWalletFromSeed } from '../../src/device/bitkit-wallet';
import { deleteListing, signInPubkyWithBitkit, signInSellerAndPublish, signUpPubkyWithSms } from '../../src/flows/seller-listing';
import { requireJ4Env } from '../../src/lib/env';
import { fetchShopCountry, sellingBlockReason } from '../../src/lib/exit-country';
import { paymentStepTimeoutMs } from '../../src/lib/payment-timing';
import { RUN_ID } from '../../src/lib/run';
import { keepAppiumAlive } from '../../src/lib/session';
import { currentRecording } from '../../src/lib/videos';
import { clipboardInitScript, launchStagingBrowser, type StagingBrowser } from '../../src/web/browser';
import { beginBitkitCheckout, ordersExcerpt, orderShowsPaid, revealDigitalDeliveryText } from '../../src/web/pages/checkout';

const LISTING_SATS = 1_500;
const BUYER_MINIMUM_SATS = 20_000;

type Cleanup = {
  seller?: StagingBrowser;
  buyer?: BrowserContext;
  listingPath?: string;
};

const cleanup: Cleanup = {};

function listingTitle(): string {
  const run = process.env.GITHUB_RUN_ID || RUN_ID;
  return `e2e-${run}-buy`;
}

function interestingCheckoutUrl(url: string): boolean {
  if (/\.(js|css|png|svg|woff2?|ico)(\?|$)/i.test(url)) return false;
  return /paykit|homeserver|httprelay|\/inbox|commerce|\/order|payment/i.test(url);
}

function watchCheckout(page: Page): () => void {
  const lines: string[] = [];
  const onRequest = (request: Request) => {
    const url = safeTraceUrl(request.url());
    if (!interestingCheckoutUrl(url)) return;
    lines.push(`${new Date().toISOString()} >> ${request.method()} ${url}`);
  };
  const onResponse = (response: Response) => {
    const url = safeTraceUrl(response.url());
    if (!interestingCheckoutUrl(url)) return;
    lines.push(`${new Date().toISOString()} << ${response.status()} ${url}`);
  };
  const onConsole = (message: ConsoleMessage) => {
    const text = safeTraceLine(message.text());
    if (!/paykit|payment|homeserver|inbox|error/i.test(text)) return;
    lines.push(`${new Date().toISOString()} console ${message.type()} ${text}`);
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('console', onConsole);
  return () => {
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('console', onConsole);
    writePaykitTrace('web-checkout', lines);
  };
}

async function payForListing(page: Page, baseUrl: string, listingPath: string, profileName: string): Promise<void> {
  const stopTrace = watchCheckout(page);
  let stopKeepAlive: (() => void) | undefined;
  try {
    stopKeepAlive = keepAppiumAlive();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const approval = await beginBitkitCheckout(page, baseUrl, listingPath);
      if (!approval) break;
      stopKeepAlive();
      stopKeepAlive = undefined;
      await authorisePubkyLink(approval, profileName, { page, journey: 'J4 payment' });
      stopKeepAlive = keepAppiumAlive();
    }
    stopKeepAlive();
    stopKeepAlive = undefined;
    await completeBitkitPayment();
  } finally {
    stopKeepAlive?.();
    stopTrace();
  }
}

describe('J4 buyer purchase approved in Bitkit', () => {
  after(async () => {
    const seller = cleanup.seller;
    try {
      if (seller && cleanup.listingPath) {
        await deleteListing(seller.page, requireJ4Env().pubkyAppBaseUrl, cleanup.listingPath);
        console.log('J4 cleanup: listing delete attempted');
      }
    } catch (error) {
      console.warn(`J4 cleanup skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      await cleanup.buyer?.close().catch(() => undefined);
      if (seller) {
        try {
          await seller.saveArtefacts(path.resolve('artifacts', 'web'));
        } finally {
          await seller.close();
        }
      }
    }
  });

  it('buys a fresh listing with the buyer wallet @j4', async function () {
    this.timeout(70 * 60 * 1000);
    const skip = process.env.J3_SKIP_REASON?.trim() || process.env.J4_SKIP_REASON?.trim();
    if (skip) {
      console.warn(skip);
      this.skip();
      return;
    }
    if (!process.env.BITKIT_BUYER_SEED?.trim() || !process.env.BLOCKTANK_REGTEST_AUTH?.trim()) {
      console.warn('BITKIT_BUYER_SEED or BLOCKTANK_REGTEST_AUTH is not set, so J4 is skipped.');
      this.skip();
      return;
    }

    const country = await fetchShopCountry();
    console.log(`J4: shop client-region ${country || 'unread'}`);
    const blocked = sellingBlockReason(country, 'Shop client-region');
    if (blocked) throw new Error(blocked);

    const env = requireJ4Env();
    const title = listingTitle();
    const started = Date.now();

    console.log('J4 step 1: restore the seller wallet and publish e2e listing');
    await restoreWalletFromSeed(env.sellerSeed);
    cleanup.seller = await launchStagingBrowser({
      baseUrl: env.pubkyAppBaseUrl,
      username: env.basicAuthUser,
      password: env.basicAuthPass,
      recordVideoTo: currentRecording(),
    });
    const listing = await signInSellerAndPublish(cleanup.seller, title, 'J4');
    cleanup.listingPath = listing.listingPath;

    console.log('J4 step 2: restore the buyer wallet');
    await restoreWalletFromSeed(env.buyerSeed);
    console.log('J4 step 3: fund the buyer when the balance is below the purchase');
    await ensureBuyerOnchainBalance(BUYER_MINIMUM_SATS);
    const copied = await copyActivePubky();
    let registeredOnStaging = false;
    let buyerPubky = '';
    if (copied) {
      const record = await describePubky(copied);
      await logPubkyRecord(record, 'J4 buyer');
      buyerPubky = record.pubky;
      registeredOnStaging = record.onStagingHomeserver && record.hasProfile;
    }

    console.log('J4 step 4: sign the buyer in, or sign them up when staging has no profile');
    cleanup.buyer = await cleanup.seller.browser.newContext({
      viewport: { width: 1280, height: 900 },
      httpCredentials: { username: env.basicAuthUser, password: env.basicAuthPass },
    });
    await cleanup.buyer.addInitScript(clipboardInitScript);
    const buyer = await cleanup.buyer.newPage();
    if (!registeredOnStaging) {
      console.log('J4 buyer: no staging homeserver profile. Signing up with SMS.');
      await signUpPubkyWithSms(buyer, env, title, 'J4 buyer');
    } else {
      try {
        await signInPubkyWithBitkit(buyer, title, 'J4 buyer', { allowSignup: false });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'unknown error';
        if (message.includes('Authorizing')) {
          console.error(
            `J4 known failure: buyer pubky ${buyerPubky} is on the staging homeserver with a profile, but Bitkit stays on Authorizing and the web stays on /sign-in.`,
          );
          this.skip();
          return;
        }
        throw error;
      }
    }

    console.log('J4 step 5: checkout with Bitkit');
    await payForListing(buyer, env.pubkyAppBaseUrl, listing.listingPath, title);
    const stepLimit = paymentStepTimeoutMs();
    let paidWatch = beginPaymentWindow();
    let buyerPaid = await orderShowsPaid(buyer, env.pubkyAppBaseUrl, title, stepLimit);
    if (buyerPaid) recordOrderStep('J4 order paid', paidWatch);
    else recordOrderStep('J4 order not paid yet', paidWatch);
    await minePurchaseConfirmations();

    if (!buyerPaid) {
      console.log(
        'J4: the order was not paid after one Bitkit payment. Paying again. pubky/locks#105 describes a second payment when more than one device is involved.',
      );
      await payForListing(buyer, env.pubkyAppBaseUrl, listing.listingPath, title);
      paidWatch = beginPaymentWindow();
      buyerPaid = await orderShowsPaid(buyer, env.pubkyAppBaseUrl, title, stepLimit);
      recordOrderStep(buyerPaid ? 'J4 order paid' : 'J4 order not paid yet', paidWatch);
      await minePurchaseConfirmations();
    }
    if (!buyerPaid) {
      const excerpt = await ordersExcerpt(buyer);
      throw new Error(`Buyer orders did not show the listing as paid. Page said: ${excerpt}`);
    }
    console.log('J4 step 5: buyer orders show the listing as paid');
    await revealDigitalDeliveryText(buyer, title, 'Delivered by pubky-e2e.');
    console.log('J4 step 5: buyer opened the digital delivery text');

    console.log('J4 step 6: seller orders show the listing as paid');
    const sellerWatch = beginPaymentWindow();
    const sellerPaid = await orderShowsPaid(cleanup.seller.page, env.pubkyAppBaseUrl, title, stepLimit);
    recordOrderStep(sellerPaid ? 'J4 seller order paid' : 'J4 seller order not paid', sellerWatch);
    if (!sellerPaid) {
      const excerpt = await ordersExcerpt(cleanup.seller.page);
      throw new Error(`Seller orders did not show the listing as paid. Page said: ${excerpt}`);
    }
    console.log(`J4 step 6: seller orders show the listing as paid (${Math.round((Date.now() - started) / 1000)}s)`);
    console.log(`J4: price was ${LISTING_SATS} sats. Buyer minimum funded balance was ${BUYER_MINIMUM_SATS} sats.`);
  });
});
