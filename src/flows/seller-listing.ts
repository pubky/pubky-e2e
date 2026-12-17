import type { BrowserContext, Page } from 'playwright-core';
import {
  authorisePubkyLink,
  noteWebReachedSignedIn,
  nudgeMigration,
  webShowsSignedIn,
} from '../device/bitkit-auth';
import { clearBitkitLogcat, savePaymentWindowLogcat } from '../device/bitkit-log';
import { requireSellerEnv, shortPubky, type SignupEnv } from '../lib/env';
import { paymentStepTimeoutMs } from '../lib/payment-timing';
import { keepAppiumAlive } from '../lib/session';
import { notePaymentMilestone, runStep } from '../lib/videos';
import type { StagingBrowser } from '../web/browser';
import { copyProfilePublicKey } from '../web/pages/home';
import { diagnosticShopExcerpt } from '../web/diagnostics';
import { attachPaymentConfigLogger, logSellerPaymentConfigDiagnostic } from '../web/payment-config-log';
import { startSignUp } from '../web/pages/landing';
import { chooseBitkit, copySignupGrant, finishOnboarding, submitSmsCode, waitForProfileStep } from '../web/pages/onboarding';
import {
  bitcoinReceivingStatus,
  copyShopAuthLink,
  enableShopReceiving,
  ensureSellerDeliveryKey,
  isBitcoinConnected,
  LISTING_PRICE_SATS,
  listingPublishBlock,
  openShopPath,
  publishListing,
  saveDigitalDeliveryText,
  shopFrame,
  type ListingImageInput,
  type PhysicalShippingConfig,
} from '../web/pages/shop';
import { copySignInGrant, openSignIn } from '../web/pages/signin';

export type PublishedListing = {
  listingUrl: string;
  listingPath: string;
  sellerPubky: string;
};

export type SellerListingSpec =
  | {
      kind: 'digital';
      title: string;
      deliveryText: string;
      description?: string;
      priceSats?: string;
    }
  | {
      kind: 'physical';
      title: string;
      description: string;
      image: ListingImageInput;
      shipping: PhysicalShippingConfig;
      priceSats?: string;
      countryCode?: string;
      quantity?: string;
    };

/** Publish lands on the edit page for digital delivery. Guests read the public listing. */
export function publicListingUrl(pageUrl: string): string {
  const url = new URL(pageUrl);
  url.hash = '';
  url.pathname = url.pathname.replace(/\/edit\/?$/, '');
  return url.href;
}

async function signedIn(page: Page): Promise<boolean> {
  const deadline = Date.now() + 30_000;
  const profileNav = page.locator('[data-cy="header-nav-profile-btn"]');
  while (Date.now() < deadline) {
    await nudgeMigration(page);
    await noteWebReachedSignedIn(page);
    const pathname = new URL(page.url()).pathname;
    if (
      webShowsSignedIn(pathname) &&
      !pathname.includes('/migration') &&
      !pathname.includes('/onboarding') &&
      (await profileNav.isVisible().catch(() => false))
    ) {
      return true;
    }
    await page.waitForTimeout(1_000);
  }
  return false;
}

export async function signUpPubkyWithSms(page: Page, env: SignupEnv, profileName: string, logPrefix: string): Promise<void> {
  console.log(`${logPrefix}: this identity is not registered, signing up with SMS`);
  await startSignUp(page, env.pubkyAppBaseUrl);
  await submitSmsCode(page, env.smsNumber, env.smsCode);
  await chooseBitkit(page);
  const link = await copySignupGrant(page);
  const kind = await authorisePubkyLink(link, profileName, { page, journey: `${logPrefix} signup` });
  if (kind === 'new-signup') {
    await waitForProfileStep(page);
    await finishOnboarding(page, profileName, 'Signed up by pubky-e2e');
  }
}

/** Signs the open Bitkit wallet into staging in a single deliberate attempt (no retry loop). */
export async function signInPubkyWithBitkit(
  page: Page,
  profileName: string,
  logPrefix: string,
  options?: { allowSignup?: boolean; expectedPubky?: string },
): Promise<string> {
  const env = requireSellerEnv();
  let stopKeepAlive: (() => void) | undefined;
  try {
    stopKeepAlive = keepAppiumAlive();
    await openSignIn(page, env.pubkyAppBaseUrl);
    const signInLink = await copySignInGrant(page);
    stopKeepAlive();
    stopKeepAlive = undefined;

    await authorisePubkyLink(signInLink, profileName, { page, journey: logPrefix });

    stopKeepAlive = keepAppiumAlive();
    const registered = await signedIn(page);
    const pathName = new URL(page.url()).pathname;
    if (!registered || pathName.includes('/onboarding')) {
      if (options?.allowSignup === false) {
        throw new Error(
          pathName.includes('/onboarding')
            ? `Sign-in landed in onboarding (${pathName}) instead of an existing account.`
            : `Web app did not show an authenticated profile header after Bitkit sign-in (path ${pathName}).`,
        );
      }
      if (!registered) await signUpPubkyWithSms(page, env, profileName, logPrefix);
    }
    if (options?.allowSignup !== false && new URL(page.url()).pathname.includes('/onboarding/profile')) {
      await finishOnboarding(page, profileName, 'Signed up by pubky-e2e');
    }
    const webPubky = await copyProfilePublicKey(page);
    if (options?.expectedPubky) {
      const normalisedExpected = options.expectedPubky.startsWith('pubky')
        ? options.expectedPubky
        : `pubky${options.expectedPubky}`;
      if (webPubky !== normalisedExpected) {
        throw new Error(
          `Signed-in web pubky ${shortPubky(webPubky)} does not match expected ${shortPubky(normalisedExpected)}.`,
        );
      }
    }
    return webPubky;
  } finally {
    stopKeepAlive?.();
  }
}

/**
 * Single deliberate Bitcoin receiving connection flow (no retry loop).
 */
async function connectReceiving(
  web: StagingBrowser,
  title: string,
  logPrefix: string,
  pauseKeepAlive: () => void,
  resumeKeepAlive: () => void,
): Promise<string> {
  const env = requireSellerEnv();
  const receiving = await enableShopReceiving(web.page);
  if (receiving === 'already') return 'already connected';
  const claim = await copyShopAuthLink(web.page);
  pauseKeepAlive();
  await authorisePubkyLink(claim, title, { page: web.page, journey: `${logPrefix} shop` });
  resumeKeepAlive();
  await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (isBitcoinConnected(await bitcoinReceivingStatus(web.page))) {
      return 'connected after approval';
    }
    await web.page.waitForTimeout(1_000);
  }
  const finalStatus = await bitcoinReceivingStatus(web.page);
  throw new Error(`Shop Bitcoin receiving did not reach "connected" after approval (status "${finalStatus || 'hidden'}").`);
}

/**
 * Opens /shop/marketplace/sell once and waits for the sell form to become ready
 * without reloading or re-clicking settings.
 */
async function waitForPaymentMethod(web: StagingBrowser, logPrefix: string): Promise<string> {
  const env = requireSellerEnv();
  const sellStarted = Date.now();
  clearBitkitLogcat();
  await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/sell');
  const frame = shopFrame(web.page);
  const titleInput = frame.locator('input[name="title"]');
  const deadline = sellStarted + paymentStepTimeoutMs();
  let lastBlock: string | undefined;
  while (Date.now() < deadline) {
    const block = await listingPublishBlock(web.page);
    const formVisible = await titleInput.isVisible().catch(() => false);
    if (!block && formVisible) {
      const lines = savePaymentWindowLogcat(`${logPrefix} payment method wait`);
      notePaymentMilestone(`${logPrefix}: payment method wait`, Date.now() - sellStarted, Date.now() - sellStarted, lines);
      return 'sell form ready';
    }
    if (block && block !== lastBlock) {
      console.log(`${logPrefix}: ${new Date().toISOString()} sell page blocked (${block})`);
      lastBlock = block;
    }
    await web.page.waitForTimeout(2_000);
  }
  const lines = savePaymentWindowLogcat(`${logPrefix} payment method wait`);
  notePaymentMilestone(`${logPrefix}: payment method wait`, Date.now() - sellStarted, Date.now() - sellStarted, lines);
  throw new Error(`Sell page did not become ready (${lastBlock ?? 'title input not visible'}).`);
}

export async function signInSellerAndPublishListing(
  web: StagingBrowser,
  spec: SellerListingSpec,
  logPrefix: string,
  expectedSellerPubky?: string,
): Promise<PublishedListing> {
  const env = requireSellerEnv();
  const webSellerPubky = await runStep(`${logPrefix}: sign in`, () =>
    signInPubkyWithBitkit(web.page, spec.title, logPrefix, { allowSignup: false, expectedPubky: expectedSellerPubky }),
  );

  let stopKeepAlive: (() => void) | undefined;
  const sellerPaymentConfig = attachPaymentConfigLogger(web.page, 'seller');
  try {
    stopKeepAlive = keepAppiumAlive();
    await runStep(`${logPrefix}: connect receiving`, async () => {
      await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
      const initial = await bitcoinReceivingStatus(web.page);
      if (isBitcoinConnected(initial)) return 'already connected';
      return connectReceiving(
        web,
        spec.title,
        logPrefix,
        () => {
          stopKeepAlive?.();
          stopKeepAlive = undefined;
        },
        () => {
          stopKeepAlive = keepAppiumAlive();
        },
      );
    }, (note) => note);

    if (spec.kind === 'physical') {
      await runStep(
        `${logPrefix}: delivery key`,
        () => ensureSellerDeliveryKey(web.page, env.pubkyAppBaseUrl),
        (outcome) => outcome,
      );
    }

    if (sellerPaymentConfig.count() === 0) {
      await logSellerPaymentConfigDiagnostic(web.page, webSellerPubky, logPrefix);
    }

    await runStep(`${logPrefix}: payment method wait`, () => waitForPaymentMethod(web, logPrefix), (note) => note);

    const listing = await runStep(`${logPrefix}: publish listing`, async () => {
      if (spec.kind === 'digital') {
        await publishListing(web.page, spec.title, {
          ...(spec.description ? { description: spec.description } : {}),
          ...(spec.priceSats ? { priceSats: spec.priceSats } : {}),
          delivery: 'digital',
        });
        await web.page.waitForURL((url) => url.pathname.includes('/marketplace/listing/'), { timeout: 120_000 });
        if (!web.page.url().includes('/edit')) {
          throw new Error(`Expected publish to land on the /edit page for digital delivery, landed on ${web.page.url()}.`);
        }
        await saveDigitalDeliveryText(web.page, spec.deliveryText);
      } else {
        await publishListing(web.page, spec.title, {
          description: spec.description,
          image: spec.image,
          ...(spec.priceSats ? { priceSats: spec.priceSats } : {}),
          ...(spec.countryCode ? { countryCode: spec.countryCode } : {}),
          ...(spec.quantity ? { quantity: spec.quantity } : {}),
          delivery: { kind: 'physical', shipping: spec.shipping },
        });
        await web.page.waitForURL(
          (url) => url.pathname.includes('/marketplace/listing/') && !url.pathname.endsWith('/edit'),
          { timeout: 120_000 },
        );
      }
      const listingUrl = publicListingUrl(web.page.url());
      const publishedUrl = new URL(listingUrl);
      const parts = publishedUrl.pathname.split('/').filter(Boolean);
      const sellerPubky = parts.at(-2) ?? '';
      if (!/^[0-9a-z]{52}$/.test(sellerPubky)) {
        throw new Error(`Published listing URL did not contain a valid 52-char seller pubky: ${publishedUrl.pathname}`);
      }
      if (`pubky${sellerPubky}` !== webSellerPubky) {
        throw new Error(
          `Published listing seller pubky ${shortPubky(sellerPubky)} does not match signed-in seller ${shortPubky(webSellerPubky)}.`,
        );
      }
      return { listingUrl, listingPath: publishedUrl.pathname, sellerPubky };
    }, (published) => published.listingPath);

    await runStep(`${logPrefix}: verify public`, () =>
      assertPublicListing(web, listing.listingUrl, spec.title, {
        kind: spec.kind,
        ...(spec.priceSats ? { priceSats: spec.priceSats } : {}),
        ...(spec.kind === 'physical' ? { shippingSats: spec.shipping.priceSats } : {}),
      }),
    );
    return listing;
  } finally {
    sellerPaymentConfig.stop();
    stopKeepAlive?.();
  }
}

export async function signInSellerAndPublish(
  web: StagingBrowser,
  title: string,
  logPrefix: string,
  deliveryText: string,
  expectedSellerPubky?: string,
): Promise<PublishedListing> {
  return signInSellerAndPublishListing(
    web,
    { kind: 'digital', title, deliveryText },
    logPrefix,
    expectedSellerPubky,
  );
}

export type PublicListingAssertionOptions = {
  kind?: 'digital' | 'physical';
  priceSats?: string;
  shippingSats?: string;
};

export async function assertPublicListing(
  web: StagingBrowser,
  listingUrl: string,
  title: string,
  options?: PublicListingAssertionOptions,
): Promise<void> {
  const kind = options?.kind ?? 'digital';
  const expectedPriceSats = options?.priceSats ?? LISTING_PRICE_SATS;
  let guest: BrowserContext | undefined;
  try {
    guest = await web.browser.newContext({
      viewport: { width: 1280, height: 900 },
      httpCredentials: {
        username: requireSellerEnv().basicAuthUser,
        password: requireSellerEnv().basicAuthPass,
      },
    });
    const page = await guest.newPage();
    await page.goto(listingUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.locator('iframe[src*="/shop-embed"]').waitFor({ state: 'visible', timeout: 60_000 });
    const frame = page.frameLocator('iframe[src*="/shop-embed"]');
    const pathname = new URL(page.url()).pathname;
    // pubky-marketplace MarketplaceListing.tsx:474 renders <Heading level={1}> without a data-testid.
    const heading = frame.locator('[data-testid="listing-detail-title"], h1').filter({ hasText: title });
    try {
      await heading.waitFor({ state: 'visible', timeout: 90_000 });
    } catch (error) {
      const count = await heading.count().catch(() => 0);
      const excerpt = await diagnosticShopExcerpt(page, 240);
      throw new Error(
        `Public listing ${pathname} matched ${count} heading elements for "${title}" (expected exactly 1). Page said: ${excerpt || 'nothing'}`,
        { cause: error },
      );
    }
    const headingCount = await heading.count();
    if (headingCount !== 1) {
      throw new Error(
        `Public listing ${pathname} matched ${headingCount} heading elements for "${title}" (expected exactly 1).`,
      );
    }
    // Request data-testid="marketplace-listing-price" on pubky-marketplace MarketplaceListing.tsx:490.
    // Fallback is scoped to the <h1> title's immediate detail header wrapper (MarketplaceListing.tsx:444-529)
    // so related listings in MarketplaceSimilarItems (line 880) with the same price cannot match.
    const formattedSats = expectedPriceSats.replace(/(\d)(?=(\d{3})+$)/g, '$1[,\\s\\u00a0\\u202f]?');
    const pricePattern = new RegExp(`^\\s*₿?\\s*${formattedSats}(\\s*sats?)?\\s*$`, 'i');
    const detailHeader = heading.locator('xpath=..');
    const priceElement = frame
      .locator('[data-testid="marketplace-listing-price"]')
      .or(detailHeader.locator('p').filter({ hasText: pricePattern }));
    try {
      await priceElement.waitFor({ state: 'visible', timeout: 30_000 });
    } catch (error) {
      const count = await priceElement.count().catch(() => 0);
      const excerpt = await diagnosticShopExcerpt(page, 240);
      throw new Error(
        `Public listing ${pathname} matched ${count} price elements for "${expectedPriceSats} sats" (expected exactly 1). Page said: ${excerpt || 'nothing'}`,
        { cause: error },
      );
    }
    const priceCount = await priceElement.count();
    if (priceCount !== 1) {
      throw new Error(
        `Public listing ${pathname} matched ${priceCount} price elements for "${expectedPriceSats} sats" (expected exactly 1).`,
      );
    }
    const digitalBadge = frame.getByTestId('marketplace-listing-digital-badge');
    if (kind === 'digital') {
      await digitalBadge.waitFor({ state: 'visible', timeout: 15_000 });
    } else {
      const digitalBadgeCount = await digitalBadge.count().catch(() => 0);
      if (digitalBadgeCount !== 0) {
        throw new Error(`Physical listing ${pathname} unexpectedly displayed the digital delivery badge.`);
      }
      if (options?.shippingSats) {
        const formattedShipping = options.shippingSats.replace(/(\d)(?=(\d{3})+$)/g, '$1[,\\s\\u00a0\\u202f]?');
        const shippingPattern = new RegExp(`shipping.*${formattedShipping}`, 'i');
        const shippingLine = detailHeader.locator('[data-slot="badge"], p').filter({ hasText: shippingPattern });
        await shippingLine.waitFor({ state: 'visible', timeout: 15_000 });
        const shippingCount = await shippingLine.count();
        if (shippingCount !== 1) {
          throw new Error(
            `Physical listing ${pathname} matched ${shippingCount} shipping price lines for ${options.shippingSats} sats (expected exactly 1).`,
          );
        }
      }
    }
    const buy = frame.getByRole('button', { name: /^buy$/i });
    await buy.waitFor({ state: 'visible', timeout: 30_000 });
    if (await buy.isDisabled()) {
      throw new Error(`Public listing ${listingUrl} showed a disabled Buy button.`);
    }
  } finally {
    await guest?.close();
  }
}

export async function deleteListing(page: Page, baseUrl: string, listingPath: string): Promise<void> {
  await openShopPath(page, baseUrl, listingPath);
  const frame = shopFrame(page);
  const remove = frame.getByRole('button', { name: /^delete$/i });
  const visible = await remove.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true).catch(() => false);
  if (!visible) return;
  await remove.click();
  const confirm = frame.getByRole('button', { name: /delete/i }).last();
  await confirm.waitFor({ state: 'visible', timeout: 10_000 });
  const deleted = Promise.race([
    page
      .waitForResponse(
        (response) =>
          response.request().method() === 'DELETE' &&
          response.url().includes('/listings/'),
        { timeout: 15_000 },
      )
      .then(() => undefined),
    page
      .waitForURL((url) => !url.pathname.includes(listingPath), { timeout: 15_000 })
      .then(() => undefined),
  ]).catch(() => undefined);
  await confirm.click();
  await deleted;
}
