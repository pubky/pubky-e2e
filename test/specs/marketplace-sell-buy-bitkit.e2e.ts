import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleMessage, Page, Request, Response } from 'playwright-core';
import { authorisePubkyLink } from '../../src/device/bitkit-auth';
import {
  completeBitkitPayment,
  ensureBuyerOnchainBalance,
  notePurchaseActivity,
} from '../../src/device/bitkit-pay';
import { copyActivePubky, describePubky, logPubkyRecord } from '../../src/device/bitkit-pubky';
import { restoreWalletFromSeed } from '../../src/device/bitkit-wallet';
import { deleteListing, signInPubkyWithBitkit, signInSellerAndPublish } from '../../src/flows/seller-listing';
import { requireMarketplaceEnv, requireSellerEnv } from '../../src/lib/env';
import { fetchShopCountry, sellingBlockReason } from '../../src/lib/exit-country';
import { getPaykitPath, markPaykitFailure, recordPaykitStage, writePaykitLatencyReport } from '../../src/lib/paykit-latency';
import { safeTraceLine, safeTraceUrl, writePaykitTrace } from '../../src/lib/paykit-trace';
import { ORDER_PAID_TIMEOUT_MS, paymentStepTimeoutMs } from '../../src/lib/payment-timing';
import { RUN_ID } from '../../src/lib/run';
import { keepAppiumAlive } from '../../src/lib/session';
import { recordingFor, runStep } from '../../src/lib/videos';
import { launchStagingBrowser, type StagingBrowser } from '../../src/web/browser';
import {
  clickBuyOnce,
  keepOnlyThisListing,
  openCartFromShop,
  ordersExcerpt,
  orderShowsPaid,
  payFromCart,
  revealDigitalDeliveryText,
  waitForListingInCart,
} from '../../src/web/pages/checkout';

const LISTING_SATS = 1_500;
const BUYER_MINIMUM_SATS = 20_000;
const WALLET_RESTORE_WARN_MS = 150_000;
const EXPECTED_BUYER_PUBKY =
  process.env.BUYER_EXPECTED_PUBKY?.trim() || 'pubky6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo';

type Cleanup = {
  seller?: StagingBrowser;
  buyer?: StagingBrowser;
  listingPath?: string;
  storagePath?: string;
  buyerStoragePath?: string;
  baseUrl?: string;
  username?: string;
  password?: string;
  failed: boolean;
};

const cleanup: Cleanup = { failed: false };

function listingTitle(): string {
  const run = process.env.GITHUB_RUN_ID || RUN_ID;
  return `e2e-${run}-shop`;
}

function normalisePubky(pubky: string): string {
  const trimmed = pubky.trim();
  return trimmed.startsWith('pubky') ? trimmed : `pubky${trimmed}`;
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

async function withBrowser<T>(action: () => Promise<T>): Promise<T> {
  const stop = keepAppiumAlive();
  try {
    return await action();
  } finally {
    stop();
  }
}

async function approveShopLink(page: Page, link: string, profileName: string): Promise<void> {
  await authorisePubkyLink(link, profileName, { page, journey: 'buyer payment' });
}

async function openSeller(storagePath?: string): Promise<StagingBrowser> {
  const env = requireMarketplaceEnv();
  return launchStagingBrowser({
    baseUrl: env.pubkyAppBaseUrl,
    username: env.basicAuthUser,
    password: env.basicAuthPass,
    storageState: storagePath,
    recordVideoTo: storagePath ? recordingFor('Seller orders') : recordingFor('Seller'),
  });
}

async function openBuyer(storagePath?: string): Promise<StagingBrowser> {
  const env = requireMarketplaceEnv();
  return launchStagingBrowser({
    baseUrl: env.pubkyAppBaseUrl,
    username: env.basicAuthUser,
    password: env.basicAuthPass,
    storageState: storagePath,
    recordVideoTo: storagePath ? recordingFor('Buyer orders') : recordingFor('Buyer'),
  });
}

describe('Marketplace sell and buy in Bitkit', () => {
  after(async () => {
    try {
      if (cleanup.failed) {
        const webDir = path.resolve('artifacts', 'web', 'marketplace-sell-buy-bitkit');
        await cleanup.buyer?.saveArtefacts(webDir).catch(() => undefined);
        await cleanup.seller?.saveArtefacts(webDir).catch(() => undefined);
      }
      const env = process.env.BITKIT_SELLER_SEED?.trim() ? requireSellerEnv() : undefined;
      if (!cleanup.seller && cleanup.storagePath && fs.existsSync(cleanup.storagePath) && cleanup.baseUrl && cleanup.username && cleanup.password) {
        cleanup.seller = await launchStagingBrowser({
          baseUrl: cleanup.baseUrl,
          username: cleanup.username,
          password: cleanup.password,
          storageState: cleanup.storagePath,
        });
      }
      if (cleanup.seller && cleanup.listingPath && env) {
        await deleteListing(cleanup.seller.page, env.pubkyAppBaseUrl, cleanup.listingPath);
        console.log('seller: delete listing finished');
      }
    } catch (error) {
      console.warn(`seller: delete listing skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      writePaykitLatencyReport();
      await cleanup.buyer?.close().catch(() => undefined);
      await cleanup.seller?.close().catch(() => undefined);
      if (cleanup.storagePath) {
        fs.rmSync(cleanup.storagePath, { force: true });
      }
      if (cleanup.buyerStoragePath) {
        fs.rmSync(cleanup.buyerStoragePath, { force: true });
      }
      fs.rmSync(path.resolve('artifacts', 'seller-session.json'), { force: true });
    }
  });

  it('sells a listing and the buyer pays with Bitkit', async function () {
    this.timeout(30 * 60 * 1000);
    cleanup.failed = false;
    const skip = process.env.SELLER_SKIP_REASON?.trim();
    if (skip) {
      console.warn(skip);
      this.skip();
      return;
    }
    if (!process.env.BITKIT_BUYER_SEED?.trim() || !process.env.BLOCKTANK_REGTEST_AUTH?.trim()) {
      console.warn('BITKIT_BUYER_SEED or BLOCKTANK_REGTEST_AUTH is not set, so the marketplace test is skipped.');
      this.skip();
      return;
    }

    try {
      const country = await fetchShopCountry();
      const blocked = sellingBlockReason(country, 'Shop client-region');
      if (blocked) throw new Error(blocked);

      const env = requireMarketplaceEnv();
      const title = listingTitle();
      cleanup.baseUrl = env.pubkyAppBaseUrl;
      cleanup.username = env.basicAuthUser;
      cleanup.password = env.basicAuthPass;

      await runStep(
        'seller: restore wallet',
        () => restoreWalletFromSeed(env.sellerSeed, 'seller'),
        undefined,
        { warnMs: WALLET_RESTORE_WARN_MS },
      );

      const seller = await openSeller();
      cleanup.seller = seller;
      const listing = await signInSellerAndPublish(seller, title, 'seller');
      cleanup.listingPath = listing.listingPath;
      const storagePath = path.join(os.tmpdir(), `pubky-e2e-seller-session-${RUN_ID}.json`);
      await seller.context.storageState({ path: storagePath, indexedDB: true });
      cleanup.storagePath = storagePath;
      await seller.close();
      cleanup.seller = undefined;

      await runStep(
        'buyer: restore wallet',
        () => restoreWalletFromSeed(env.buyerSeed, 'buyer'),
        undefined,
        { warnMs: WALLET_RESTORE_WARN_MS },
      );
      await runStep('buyer: fund wallet', () => ensureBuyerOnchainBalance(BUYER_MINIMUM_SATS));

      const buyer = await openBuyer();
      cleanup.buyer = buyer;
      await runStep('buyer: sign in', async () => {
        const copied = await copyActivePubky();
        if (!copied) {
          throw new Error('Bitkit did not show the buyer pubky, so the buyer cannot sign in.');
        }
        const record = await describePubky(copied);
        await logPubkyRecord(record, 'buyer');
        const expectedBuyer = normalisePubky(EXPECTED_BUYER_PUBKY);
        const sellerPubky = listing.sellerPubky ? normalisePubky(listing.sellerPubky) : '';
        if (record.pubky !== expectedBuyer) {
          throw new Error(
            `Restored buyer pubky ${record.pubky} does not match expected wallet1 pubky ${expectedBuyer}.`,
          );
        }
        if (sellerPubky && record.pubky === sellerPubky) {
          throw new Error(`Buyer pubky ${record.pubky} matches seller pubky ${sellerPubky}. Buyer and seller must be distinct.`);
        }
        if (!record.onStagingHomeserver || !record.hasProfile) {
          throw new Error(
            `buyer pubky ${record.pubky} is not an existing staging account (homeserver ${record.homeserver ?? 'unresolved'}, profile absent). This test signs in and does not fall back to SMS sign-up.`,
          );
        }
        try {
          await signInPubkyWithBitkit(buyer.page, title, 'buyer', { allowSignup: false });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'unknown error';
          if (message.includes('Authorizing')) {
            throw new Error(
              `buyer pubky ${record.pubky} has profile ${record.profileName ?? 'present'} on the staging homeserver, but Bitkit stays on Authorizing`,
            );
          }
          throw new Error(`buyer pubky ${record.pubky} did not sign in. ${message}`);
        }
        const pathName = new URL(buyer.page.url()).pathname;
        if (pathName.includes('/onboarding')) {
          throw new Error(`buyer pubky ${record.pubky} landed in onboarding (${pathName}) instead of signing in.`);
        }
        return record.profileName ? `signed in as ${record.profileName}` : 'signed in';
      }, (how) => how);

      const orderLimit = paymentStepTimeoutMs(ORDER_PAID_TIMEOUT_MS);
      const stopTrace = watchCheckout(buyer.page);
      try {
        await runStep('buyer: add to cart', async () => {
          const added = await withBrowser(() => clickBuyOnce(buyer.page, env.pubkyAppBaseUrl, listing.listingPath));
          if (!added.approvalLink) return 'added';
          await approveShopLink(buyer.page, added.approvalLink, title);
          await withBrowser(() => waitForListingInCart(buyer.page, added.cartCountBefore));
          return 'added after approval';
        }, (how) => how);
        await runStep('buyer: open cart', async () => {
          await withBrowser(() => openCartFromShop(buyer.page, env.pubkyAppBaseUrl));
          return withBrowser(() => keepOnlyThisListing(buyer.page, title));
        }, (how) => how);
        await runStep('buyer: open checkout', async () => {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const approval = await withBrowser(() => payFromCart(buyer.page));
            if (!approval) return 'pay clicked';
            await approveShopLink(buyer.page, approval, title);
          }
          throw new Error('Checkout still asked Bitkit to approve purchases.');
        }, (how) => how);
        await runStep('buyer: checkout total', async () => {
          await completeBitkitPayment(LISTING_SATS);
          return 'Bitkit payment after Pay';
        }, (how) => how);
      } finally {
        stopTrace();
      }
      await runStep('buyer: tx check', () => notePurchaseActivity(), (how) => how);

      const buyerStoragePath = path.join(os.tmpdir(), `pubky-e2e-buyer-session-${process.pid}-${RUN_ID}.json`);
      await buyer.context.storageState({ path: buyerStoragePath });
      cleanup.buyerStoragePath = buyerStoragePath;
      await buyer.close();
      cleanup.buyer = undefined;

      const sellerAgain = await openSeller(storagePath);
      cleanup.seller = sellerAgain;
      await runStep('buyer: seller sees paid', async () => {
        const startedAt = Date.now();
        const sellerPaid = await orderShowsPaid(sellerAgain.page, env.pubkyAppBaseUrl, title, orderLimit);
        if (!sellerPaid) {
          const excerpt = await ordersExcerpt(sellerAgain.page);
          const reason = `Seller orders did not show ${title} as paid. Page said: ${excerpt}`;
          markPaykitFailure('seller sees paid', reason);
          throw new Error(reason);
        }
        recordPaykitStage('seller sees paid', startedAt, Date.now(), `path=${getPaykitPath()}`);
        return `path=${getPaykitPath()}`;
      }, (how) => how);
      await sellerAgain.close();
      cleanup.seller = undefined;

      const buyerAgain = await openBuyer(buyerStoragePath);
      cleanup.buyer = buyerAgain;
      await runStep('buyer: order paid', async () => {
        const buyerPaid = await orderShowsPaid(buyerAgain.page, env.pubkyAppBaseUrl, title, orderLimit);
        if (!buyerPaid) {
          const excerpt = await ordersExcerpt(buyerAgain.page);
          throw new Error(`Buyer orders did not show ${title} as paid. Page said: ${excerpt}`);
        }
        return listing.listingPath;
      });
      await runStep('buyer: delivery text', () => revealDigitalDeliveryText(buyerAgain.page, title, 'Delivered by pubky-e2e.'));
      await buyerAgain.close();
      cleanup.buyer = undefined;

      console.log(`marketplace: price was ${LISTING_SATS} sats. Buyer minimum funded balance was ${BUYER_MINIMUM_SATS} sats.`);
    } catch (error) {
      cleanup.failed = true;
      throw error;
    }
  });
});
