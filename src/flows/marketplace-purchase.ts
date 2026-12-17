import fs from 'node:fs';
import path from 'node:path';
import type { ConsoleMessage, Page, Request, Response } from 'playwright-core';
import { authorisePubkyLink } from '../device/bitkit-auth';
import {
  completeBitkitPayment,
  ensureBuyerOnchainBalance,
  notePurchaseActivity,
  snapshotActivityBeforePayment,
} from '../device/bitkit-pay';
import { copyActivePubky, describePubky, logPubkyRecord } from '../device/bitkit-pubky';
import { restoreWalletFromSeed } from '../device/bitkit-wallet';
import { requireMarketplaceEnv, requireSellerEnv, shortPubky } from '../lib/env';
import { fetchShopCountry, sellingBlockReason } from '../lib/exit-country';
import {
  buildListingTitle,
  BUYER_MINIMUM_SATS,
  EXPECTED_BUYER_PUBKY,
  normalisePubky,
  WALLET_RESTORE_WARN_MS,
} from '../lib/marketplace';
import {
  getPaykitPath,
  markPaykitFailure,
  recordPaykitStage,
  writePaykitLatencyReport,
} from '../lib/paykit-latency';
import { safeTraceLine, safeTraceUrl, writePaykitTrace } from '../lib/paykit-trace';
import { ORDER_PAID_TIMEOUT_MS, paymentStepTimeoutMs } from '../lib/payment-timing';
import { keepAppiumAlive } from '../lib/session';
import { recordingFor, runStep } from '../lib/videos';
import { launchStagingBrowser, type StagingBrowser } from '../web/browser';
import { attachPaymentConfigLogger } from '../web/payment-config-log';
import {
  clickBuyOnce,
  keepOnlyThisListing,
  openCartFromShop,
  openOrdersFromShop,
  ordersExcerpt,
  orderShowsPaid,
  payFromCart,
  waitForListingInCart,
  type ShippingAddressInput,
} from '../web/pages/checkout';
import {
  deleteListing,
  signInPubkyWithBitkit,
  signInSellerAndPublishListing,
  type PublishedListing,
  type SellerListingSpec,
} from './seller-listing';

export { buildListingTitle, BUYER_MINIMUM_SATS, EXPECTED_BUYER_PUBKY, normalisePubky, WALLET_RESTORE_WARN_MS };

export type MarketplaceRunCleanup = {
  seller?: StagingBrowser;
  buyer?: StagingBrowser;
  listingPath?: string;
  failed: boolean;
};

export function createMarketplaceCleanup(): MarketplaceRunCleanup {
  return { failed: false };
}

export function checkMarketplaceEnvSkip(): string | undefined {
  const isCi = process.env.CI === 'true';
  const skip = process.env.SELLER_SKIP_REASON?.trim();
  if (skip) {
    if (isCi) throw new Error(`Marketplace test cannot be skipped on CI: ${skip}`);
    return skip;
  }
  if (!process.env.BITKIT_BUYER_SEED?.trim() || !process.env.BLOCKTANK_REGTEST_AUTH?.trim()) {
    const reason = 'BITKIT_BUYER_SEED or BLOCKTANK_REGTEST_AUTH is not set.';
    if (isCi) throw new Error(`Marketplace test cannot be skipped on CI: ${reason}`);
    return `${reason} Skipping marketplace test locally.`;
  }
  return undefined;
}

export async function verifySellingRegionAllowed(): Promise<void> {
  const country = await fetchShopCountry();
  const blocked = sellingBlockReason(country, 'Shop client-region');
  if (blocked) throw new Error(blocked);
}

export async function withBrowser<T>(action: () => Promise<T>): Promise<T> {
  const stop = keepAppiumAlive();
  try {
    return await action();
  } finally {
    stop();
  }
}

export async function approveBuyerShopLink(page: Page, link: string, profileName: string): Promise<void> {
  await authorisePubkyLink(link, profileName, { page, journey: 'buyer payment' });
}

export async function openMarketplaceBrowser(role: 'Seller' | 'Buyer'): Promise<StagingBrowser> {
  const env = requireMarketplaceEnv();
  return launchStagingBrowser({
    baseUrl: env.pubkyAppBaseUrl,
    username: env.basicAuthUser,
    password: env.basicAuthPass,
    recordVideoTo: recordingFor(role),
  });
}

function interestingCheckoutUrl(url: string): boolean {
  if (/\.(js|css|png|jpe?g|svg|woff2?|ico)(\?|$)/i.test(url)) return false;
  return /paykit|homeserver|httprelay|\/inbox|commerce|marketplace-service|\/order|payment|delivery-key/i.test(url);
}

export function watchCheckout(page: Page, traceName = 'web-checkout'): () => void {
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
  const onRequestFailed = (request: Request) => {
    const url = safeTraceUrl(request.url());
    if (!interestingCheckoutUrl(url)) return;
    const reason = request.failure()?.errorText ?? 'unknown';
    lines.push(`${new Date().toISOString()} !! ${request.method()} ${url} (${reason})`);
  };
  const onConsole = (message: ConsoleMessage) => {
    const text = safeTraceLine(message.text());
    if (!/paykit|payment|homeserver|inbox|delivery|packing|indexeddb|crypto|marketplace:|warn|error/i.test(text)) return;
    lines.push(`${new Date().toISOString()} console ${message.type()} ${text}`);
  };
  const onPageError = (error: Error) => {
    lines.push(`${new Date().toISOString()} pageerror ${safeTraceLine(error.message)}`);
  };
  page.on('request', onRequest);
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  return () => {
    page.off('request', onRequest);
    page.off('response', onResponse);
    page.off('requestfailed', onRequestFailed);
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    writePaykitTrace(traceName, lines);
  };
}

/**
 * Restores the seller Bitkit wallet, signs into Pubky staging, enables Bitcoin receiving
 * (plus idempotent delivery-key setup for physical listings), publishes and verifies the
 * listing, and keeps the seller browser live on /shop/marketplace/orders.
 */
export async function restoreSellerAndPublishListing(
  cleanup: MarketplaceRunCleanup,
  spec: SellerListingSpec,
): Promise<{ seller: StagingBrowser; listing: PublishedListing }> {
  const env = requireMarketplaceEnv();
  await runStep(
    'seller: restore wallet',
    () => restoreWalletFromSeed(env.sellerSeed, 'seller'),
    undefined,
    { warnMs: WALLET_RESTORE_WARN_MS },
  );

  const sellerBitkitPubky = await copyActivePubky();
  if (!sellerBitkitPubky) {
    throw new Error('Bitkit did not show the seller pubky after restoring BITKIT_SELLER_SEED.');
  }
  const seller = await openMarketplaceBrowser('Seller');
  cleanup.seller = seller;
  const stopSellerPublishTrace =
    spec.kind === 'physical' ? watchCheckout(seller.page, 'seller-publish-physical') : undefined;
  let listing: PublishedListing;
  try {
    listing = await signInSellerAndPublishListing(seller, spec, 'seller', sellerBitkitPubky);
  } finally {
    stopSellerPublishTrace?.();
  }
  cleanup.listingPath = listing.listingPath;
  // Keep the live seller page open on /shop/marketplace/orders via in-SPA navigation
  // so its in-memory marketplaceSession stays active for SellerPaymentConfirmCoordinator.
  await withBrowser(() => openOrdersFromShop(seller.page, env.pubkyAppBaseUrl));
  return { seller, listing };
}

/**
 * Restores wallet1 (the buyer wallet), ensures regtest on-chain balance, verifies the
 * expected buyer pubky and distinctness from the seller, and signs in without ever falling
 * back to SMS sign-up.
 */
export async function restoreBuyerAndSignIn(
  cleanup: MarketplaceRunCleanup,
  listingTitle: string,
  sellerPubkyRaw: string,
): Promise<StagingBrowser> {
  const env = requireMarketplaceEnv();
  await runStep(
    'buyer: restore wallet',
    () => restoreWalletFromSeed(env.buyerSeed, 'buyer'),
    undefined,
    { warnMs: WALLET_RESTORE_WARN_MS },
  );
  await runStep('buyer: fund wallet', () => ensureBuyerOnchainBalance(BUYER_MINIMUM_SATS));

  const buyer = await openMarketplaceBrowser('Buyer');
  cleanup.buyer = buyer;
  await runStep('buyer: sign in', async () => {
    const copied = await copyActivePubky();
    if (!copied) {
      throw new Error('Bitkit did not show the buyer pubky, so the buyer cannot sign in.');
    }
    const record = await describePubky(copied);
    await logPubkyRecord(record, 'buyer');
    const expectedBuyer = normalisePubky(EXPECTED_BUYER_PUBKY);
    const sellerPubky = sellerPubkyRaw ? normalisePubky(sellerPubkyRaw) : '';
    if (record.pubky !== expectedBuyer) {
      throw new Error(
        `Restored buyer pubky ${shortPubky(record.pubky)} does not match expected wallet1 pubky ${shortPubky(expectedBuyer)}.`,
      );
    }
    if (sellerPubky && record.pubky === sellerPubky) {
      throw new Error(
        `Buyer pubky ${shortPubky(record.pubky)} matches seller pubky ${shortPubky(sellerPubky)}. Buyer and seller must be distinct.`,
      );
    }
    if (!record.onStagingHomeserver || !record.hasProfile) {
      throw new Error(
        `buyer pubky ${shortPubky(record.pubky)} is not an existing staging account (homeserver ${record.homeserver ?? 'unresolved'}, profile absent). This test signs in and does not fall back to SMS sign-up.`,
      );
    }
    try {
      await signInPubkyWithBitkit(buyer.page, listingTitle, 'buyer', { allowSignup: false, expectedPubky: expectedBuyer });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      if (message.includes('Authorizing')) {
        throw new Error(
          `buyer pubky ${shortPubky(record.pubky)} has profile ${record.profileName ?? 'present'} on the staging homeserver, but Bitkit stays on Authorizing`,
        );
      }
      throw new Error(`buyer pubky ${shortPubky(record.pubky)} did not sign in. ${message}`);
    }
    const pathName = new URL(buyer.page.url()).pathname;
    if (pathName.includes('/onboarding')) {
      throw new Error(`buyer pubky ${shortPubky(record.pubky)} landed in onboarding (${pathName}) instead of signing in.`);
    }
    return record.profileName ? `signed in as ${record.profileName}` : 'signed in';
  }, (how) => how);
  return buyer;
}

export type BuyerCheckoutOptions = {
  seller: StagingBrowser;
  buyer: StagingBrowser;
  listing: PublishedListing;
  title: string;
  expectedSats: number;
  shippingAddress?: ShippingAddressInput;
  traceName?: string;
};

/**
 * Runs the shared buyer checkout -> Bitkit Paykit payment -> on-chain activity check ->
 * seller & buyer paid-order confirmation sequence.
 */
export async function runBuyerCheckoutAndConfirmPaid(options: BuyerCheckoutOptions): Promise<void> {
  const env = requireMarketplaceEnv();
  const { seller, buyer, listing, title, expectedSats, shippingAddress, traceName } = options;
  const orderLimit = paymentStepTimeoutMs(ORDER_PAID_TIMEOUT_MS);
  const stopTrace = watchCheckout(buyer.page, traceName ?? 'web-checkout');
  const buyerPaymentConfig = attachPaymentConfigLogger(buyer.page, 'buyer');
  try {
    await runStep('buyer: add to cart', async () => {
      const added = await withBrowser(() => clickBuyOnce(buyer.page, env.pubkyAppBaseUrl, listing.listingPath));
      if (!added.approvalLink) return 'added';
      await approveBuyerShopLink(buyer.page, added.approvalLink, title);
      await withBrowser(() => waitForListingInCart(buyer.page, added.cartCountBefore));
      return 'added after approval';
    }, (how) => how);

    await runStep('buyer: open cart', async () => {
      await withBrowser(() => openCartFromShop(buyer.page, env.pubkyAppBaseUrl));
      return withBrowser(() => keepOnlyThisListing(buyer.page, title));
    }, (how) => how);

    await runStep('buyer: open checkout', async () => {
      await snapshotActivityBeforePayment();
      const checkoutOpts = {
        title,
        expectedSats,
        ...(shippingAddress ? { shippingAddress } : {}),
        latestPaymentConfig: buyerPaymentConfig.latest,
      };
      const approval = await withBrowser(() => payFromCart(buyer.page, checkoutOpts));
      if (!approval) return 'pay clicked';
      await approveBuyerShopLink(buyer.page, approval, title);
      const second = await withBrowser(() => payFromCart(buyer.page, checkoutOpts));
      if (second) {
        throw new Error('Checkout asked Bitkit to approve purchases again after approval.');
      }
      return 'pay clicked after approval';
    }, (how) => how);

    await runStep('buyer: checkout total', async () => {
      await completeBitkitPayment(expectedSats);
      return 'Bitkit payment after Pay';
    }, (how) => how);
  } finally {
    buyerPaymentConfig.stop();
    stopTrace();
  }

  await runStep('buyer: tx check', () => notePurchaseActivity(expectedSats), (how) => how);

  await runStep('buyer: seller sees paid', async () => {
    const startedAt = Date.now();
    const sellerPaid = await withBrowser(async () => {
      await seller.page.bringToFront().catch(() => undefined);
      return orderShowsPaid(seller.page, env.pubkyAppBaseUrl, title, orderLimit);
    });
    if (!sellerPaid) {
      const excerpt = await withBrowser(() => ordersExcerpt(seller.page));
      const reason = `Seller orders did not show ${title} as paid. Page said: ${excerpt}`;
      markPaykitFailure('seller sees paid', reason);
      throw new Error(reason);
    }
    recordPaykitStage('seller sees paid', startedAt, Date.now(), `path=${getPaykitPath()}`);
    return `path=${getPaykitPath()}`;
  }, (how) => how);

  await runStep('buyer: order paid', async () => {
    const buyerPaid = await withBrowser(async () => {
      await buyer.page.bringToFront().catch(() => undefined);
      return orderShowsPaid(buyer.page, env.pubkyAppBaseUrl, title, orderLimit);
    });
    if (!buyerPaid) {
      const excerpt = await withBrowser(() => ordersExcerpt(buyer.page));
      throw new Error(`Buyer orders did not show ${title} as paid. Page said: ${excerpt}`);
    }
    return listing.listingPath;
  });
}

export type MarketplaceCleanupOptions = {
  specSlug: string;
  latencyReportPath?: string;
};

export async function cleanupMarketplaceRun(
  cleanup: MarketplaceRunCleanup,
  options: MarketplaceCleanupOptions,
): Promise<void> {
  try {
    if (cleanup.failed) {
      const webDir = path.resolve('artifacts', 'web', options.specSlug);
      await cleanup.buyer?.saveArtefacts(webDir).catch(() => undefined);
      await cleanup.seller?.saveArtefacts(webDir).catch(() => undefined);
    }
    const env = process.env.BITKIT_SELLER_SEED?.trim() ? requireSellerEnv() : undefined;
    if (cleanup.seller && cleanup.listingPath && env) {
      await deleteListing(cleanup.seller.page, env.pubkyAppBaseUrl, cleanup.listingPath);
      console.log('seller: delete listing finished');
    }
  } catch (error) {
    console.warn(`seller: delete listing skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
  } finally {
    writePaykitLatencyReport(options.latencyReportPath);
    await cleanup.buyer?.close().catch(() => undefined);
    await cleanup.seller?.close().catch(() => undefined);
    cleanup.buyer = undefined;
    cleanup.seller = undefined;
    cleanup.listingPath = undefined;
    fs.rmSync(path.resolve('artifacts', 'seller-session.json'), { force: true });
  }
}
