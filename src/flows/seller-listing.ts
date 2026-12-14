import type { BrowserContext, Page } from 'playwright-core';
import { authorisePubkyLink, dismissPubkySheet, noteWebReachedSignedIn } from '../device/bitkit-auth';
import { clearBitkitLogcat, savePaymentWindowLogcat } from '../device/bitkit-log';
import { requireSellerEnv, type SignupEnv } from '../lib/env';
import { paymentStepTimeoutMs } from '../lib/payment-timing';
import { keepAppiumAlive } from '../lib/session';
import { notePaymentMilestone, runStep } from '../lib/videos';
import type { StagingBrowser } from '../web/browser';
import { startSignUp } from '../web/pages/landing';
import { chooseBitkit, copySignupGrant, finishOnboarding, submitSmsCode, waitForProfileStep } from '../web/pages/onboarding';
import {
  bitcoinReceivingStatus,
  copyShopAuthLink,
  enableShopReceiving,
  listingPublishBlock,
  openShopPath,
  publishListing,
  saveDigitalDeliveryText,
  shopFrame,
} from '../web/pages/shop';
import { copySignInGrant, openSignIn } from '../web/pages/signin';

const DAY_MS = 24 * 60 * 60 * 1000;

export type PublishedListing = {
  listingUrl: string;
  listingPath: string;
  sellerPubky: string;
};

/** Publish lands on the edit page for digital delivery. Guests read the public listing. */
export function publicListingUrl(pageUrl: string): string {
  const url = new URL(pageUrl);
  url.hash = '';
  url.pathname = url.pathname.replace(/\/edit\/?$/, '');
  return url.href;
}

async function signedIn(page: Page): Promise<boolean> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const pathname = new URL(page.url()).pathname;
    if (pathname.includes('/migration')) {
      const confirm = page.locator('#social-migration-confirm-navigation-continue-btn');
      const summary = page.locator('#social-migration-summary-navigation-continue-btn');
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
      else if (await summary.isVisible().catch(() => false)) await summary.click();
    }
    await noteWebReachedSignedIn(page);
    if (pathname.includes('/home') || pathname.includes('/onboarding/profile')) return true;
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

/** Signs the open Bitkit wallet into staging, creating the account with SMS when it is new. */
export async function signInPubkyWithBitkit(
  page: Page,
  profileName: string,
  logPrefix: string,
  options?: { allowSignup?: boolean },
): Promise<void> {
  const env = requireSellerEnv();
  let stopKeepAlive: (() => void) | undefined;
  let registered = false;
  try {
    for (let attempt = 1; attempt <= 2 && !registered; attempt += 1) {
      stopKeepAlive = keepAppiumAlive();
      await openSignIn(page, env.pubkyAppBaseUrl);
      const signInLink = await copySignInGrant(page);
      stopKeepAlive();
      stopKeepAlive = undefined;
      try {
        await authorisePubkyLink(signInLink, profileName, { page, journey: logPrefix });
        stopKeepAlive = keepAppiumAlive();
        registered = await signedIn(page);
      } catch (error) {
        const pathName = new URL(page.url()).pathname;
        console.log(
          `${logPrefix}: sign-in attempt ${attempt} did not finish (${error instanceof Error ? error.message : 'unknown error'}). Web path ${pathName}.`,
        );
        if (pathName.includes('/home') || pathName.includes('/onboarding') || pathName.includes('/migration')) {
          registered = await signedIn(page);
        }
        if (!registered) await dismissPubkySheet();
        stopKeepAlive = keepAppiumAlive();
      } finally {
        stopKeepAlive?.();
        stopKeepAlive = undefined;
      }
    }
    const pathName = new URL(page.url()).pathname;
    if (!registered || pathName.includes('/onboarding')) {
      if (options?.allowSignup === false) {
        throw new Error(
          pathName.includes('/onboarding')
            ? `Sign-in landed in onboarding (${pathName}) instead of an existing account.`
            : 'Bitkit stayed on Authorizing after the approval was sent. The relay did not confirm the sign-in.',
        );
      }
      if (!registered) await signUpPubkyWithSms(page, env, profileName, logPrefix);
    }
    if (options?.allowSignup !== false && new URL(page.url()).pathname.includes('/onboarding/profile')) {
      await finishOnboarding(page, profileName, 'Signed up by pubky-e2e');
    }
  } finally {
    stopKeepAlive?.();
  }
}

/**
 * The Bitkit wallet already on the device publishes one digital listing.
 * The browser stays open so a later step can read the seller's orders.
 */
async function connectReceiving(
  web: StagingBrowser,
  title: string,
  logPrefix: string,
  pauseKeepAlive: () => void,
  resumeKeepAlive: () => void,
): Promise<string> {
  const env = requireSellerEnv();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let receiving: 'already' | 'needs-approval';
    try {
      receiving = await enableShopReceiving(web.page);
    } catch (error) {
      if (attempt === 2) throw error;
      console.log(`${logPrefix}: Bitcoin receiving was not ready. Opening settings again.`);
      await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
      continue;
    }
    if (receiving === 'already') return 'already connected';
    let claim: string;
    try {
      claim = await copyShopAuthLink(web.page);
    } catch (error) {
      if (attempt === 2) throw error;
      console.log(`${logPrefix}: the Bitkit approval link was not on the settings page. Opening it again.`);
      await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
      continue;
    }
    pauseKeepAlive();
    await authorisePubkyLink(claim, title, { page: web.page, journey: `${logPrefix} shop` });
    resumeKeepAlive();
    await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
  }
  return 'approval finished';
}

async function waitForPaymentMethod(web: StagingBrowser, logPrefix: string): Promise<string> {
  const env = requireSellerEnv();
  const sellStarted = Date.now();
  clearBitkitLogcat();
  const counts = new Map<string, number>();
  let lastStatus = '';
  let sellReady = false;
  const deadline = sellStarted + paymentStepTimeoutMs();
  while (Date.now() < deadline) {
    await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/sell');
    const block = await listingPublishBlock(web.page);
    console.log(`${logPrefix}: ${new Date().toISOString()} sell page ${block ?? 'ready'}`);
    if (!block) {
      sellReady = true;
      lastStatus = await bitcoinReceivingStatus(web.page);
      break;
    }
    counts.set(block, (counts.get(block) ?? 0) + 1);
    if (block === 'paykit-unreachable') {
      await web.page.waitForTimeout(3_000);
      continue;
    }
    await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
    lastStatus = await bitcoinReceivingStatus(web.page);
    console.log(`${logPrefix}: bitcoin status "${lastStatus || 'hidden'}"`);
    if (!lastStatus.includes('connected')) {
      try {
        const receiving = await enableShopReceiving(web.page);
        console.log(`${logPrefix}: receiving step returned ${receiving}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'receiving step failed';
        console.log(`${logPrefix}: ${message}`);
      }
    }
    await web.page.waitForTimeout(2_000);
  }
  const blocked = [...counts.entries()].map(([name, count]) => `${name} x${count}`).join(', ');
  const note = [blocked, `bitcoin status ${lastStatus || 'hidden'}`].filter(Boolean).join('; ');
  const lines = savePaymentWindowLogcat(`${logPrefix} payment method wait`);
  notePaymentMilestone(`${logPrefix}: payment method wait`, Date.now() - sellStarted, Date.now() - sellStarted, lines);
  if (!sellReady) {
    throw new Error(`sell page still blocked (${note || 'unknown'})`);
  }
  return note || 'ready';
}

export async function signInSellerAndPublish(
  web: StagingBrowser,
  title: string,
  logPrefix: string,
): Promise<PublishedListing> {
  const env = requireSellerEnv();
  await runStep(`${logPrefix}: sign in`, () => signInPubkyWithBitkit(web.page, title, logPrefix));

  let stopKeepAlive: (() => void) | undefined;
  try {
    stopKeepAlive = keepAppiumAlive();
    await runStep(`${logPrefix}: connect receiving`, async () => {
      await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
      const initial = await bitcoinReceivingStatus(web.page);
      if (initial.includes('connected')) return 'already connected';
      return connectReceiving(
        web,
        title,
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

    await runStep(`${logPrefix}: payment method wait`, () => waitForPaymentMethod(web, logPrefix), (note) => note);

    return await runStep(`${logPrefix}: publish listing`, async () => {
      await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/sell');
      await publishListing(web.page, title);
      await web.page.waitForURL((url) => url.pathname.includes('/marketplace/listing/'), { timeout: 120_000 });
      if (web.page.url().includes('/edit')) {
        await saveDigitalDeliveryText(web.page, 'Delivered by pubky-e2e.');
      }
      const listingUrl = publicListingUrl(web.page.url());
      const publishedUrl = new URL(listingUrl);
      const parts = publishedUrl.pathname.split('/').filter(Boolean);
      const sellerPubky = parts.at(-2) ?? '';
      await assertPublicListing(web, listingUrl, title);
      return { listingUrl, listingPath: publishedUrl.pathname, sellerPubky };
    }, (listing) => listing.listingPath);
  } finally {
    stopKeepAlive?.();
  }
}

export async function assertPublicListing(web: StagingBrowser, listingUrl: string, title: string): Promise<void> {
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
    const frame = page.frameLocator('iframe[src*="/shop-embed"]');
    await frame.locator('body').waitFor({ state: 'visible', timeout: 60_000 });
    try {
      await frame.getByText(title, { exact: false }).first().waitFor({ state: 'visible', timeout: 90_000 });
    } catch (error) {
      const excerpt = (await frame.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 240);
      const pathname = new URL(page.url()).pathname;
      throw new Error(`Public listing ${pathname} did not show the title. Page said: ${excerpt || 'nothing'}`, {
        cause: error,
      });
    }
  } finally {
    await guest?.close();
  }
}

export async function deleteListing(page: Page, baseUrl: string, listingPath: string): Promise<void> {
  await openShopPath(page, baseUrl, listingPath);
  const frame = shopFrame(page);
  const remove = frame.getByRole('button', { name: /^delete$/i });
  if (!(await remove.isVisible().catch(() => false))) return;
  await remove.click();
  const confirm = frame.getByRole('button', { name: /delete/i }).last();
  await confirm.click();
}

export async function deleteStaleListings(
  page: Page,
  baseUrl: string,
  pubky: string,
  currentTitle: string,
): Promise<void> {
  const listUrl = `https://homeserver.staging.pubky.app/storage/${pubky}/pub/pubky.app/marketplace/v1/listings/?limit=200`;
  const response = await page.request.get(listUrl);
  if (!response.ok()) return;
  const body: unknown = await response.json().catch(() => null);
  const paths = new Set<string>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const record = value as Record<string, unknown>;
    const title = typeof record.title === 'string' ? record.title : '';
    const created = typeof record.createdAt === 'string' ? Date.parse(record.createdAt) : Number.NaN;
    const id = typeof record.listingId === 'string' ? record.listingId : typeof record.id === 'string' ? record.id : '';
    if (title.startsWith('e2e-') && title !== currentTitle && Number.isFinite(created) && Date.now() - created > DAY_MS && id) {
      paths.add(`/shop/marketplace/listing/${pubky}/${id}`);
    }
    Object.values(record).forEach(visit);
  };
  visit(body);
  for (const listingPath of paths) {
    await deleteListing(page, baseUrl, listingPath);
  }
}
