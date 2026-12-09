import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { authorisePubkyLink } from '../../src/device/bitkit-auth';
import { restoreWalletFromSeed } from '../../src/device/bitkit-wallet';
import { blocktankAuthConfigured } from '../../src/lib/blocktank';
import { requireJ3Env } from '../../src/lib/env';
import { fetchShopCountry, sellingBlockReason } from '../../src/lib/exit-country';
import { RUN_ID } from '../../src/lib/run';
import { keepAppiumAlive } from '../../src/lib/session';
import { currentRecording } from '../../src/lib/videos';
import { launchStagingBrowser, type StagingBrowser } from '../../src/web/browser';
import { chooseBitkit, copySignupGrant, finishOnboarding, submitSmsCode, waitForProfileStep } from '../../src/web/pages/onboarding';
import { startSignUp } from '../../src/web/pages/landing';
import { copyShopAuthLink, enableShopReceiving, openShopPath, publishListing, shopFrame } from '../../src/web/pages/shop';
import { copySignInGrant, openSignIn } from '../../src/web/pages/signin';

const DAY_MS = 24 * 60 * 60 * 1000;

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

async function signedIn(page: Page): Promise<boolean> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const pathname = new URL(page.url()).pathname;
    if (pathname.includes('/migration')) {
      const confirm = page.locator('#social-migration-confirm-navigation-continue-btn');
      const summary = page.locator('#social-migration-summary-navigation-continue-btn');
      if (await confirm.isVisible().catch(() => false)) await confirm.click();
      else if (await summary.isVisible().catch(() => false)) await summary.click();
    }
    if (pathname.includes('/home') || pathname.includes('/onboarding/profile')) return true;
    await page.waitForTimeout(1_000);
  }
  return false;
}

async function signUpSeller(web: StagingBrowser, env: ReturnType<typeof requireJ3Env>, title: string): Promise<void> {
  console.log('J3 step 2b: seller is not registered, signing up with SMS');
  await startSignUp(web.page, env.pubkyAppBaseUrl);
  await submitSmsCode(web.page, env.smsNumber, env.smsCode);
  await chooseBitkit(web.page);
  const link = await copySignupGrant(web.page);
  const kind = await authorisePubkyLink(link, title);
  if (kind === 'new-signup') {
    await waitForProfileStep(web.page);
    await finishOnboarding(web.page, title, 'Seller signed up by pubky-e2e');
  }
}

/** Publish lands on the edit page for digital delivery. Guests read the public listing. */
function publicListingUrl(pageUrl: string): string {
  const url = new URL(pageUrl);
  url.hash = '';
  url.pathname = url.pathname.replace(/\/edit\/?$/, '');
  return url.href;
}

async function assertPublicListing(web: StagingBrowser, listingUrl: string, title: string): Promise<void> {
  let guest: BrowserContext | undefined;
  try {
    guest = await web.browser.newContext({
      viewport: { width: 1280, height: 900 },
      httpCredentials: {
        username: requireJ3Env().basicAuthUser,
        password: requireJ3Env().basicAuthPass,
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

async function deleteListing(page: Page, baseUrl: string, listingPath: string): Promise<void> {
  await openShopPath(page, baseUrl, listingPath);
  const frame = shopFrame(page);
  const remove = frame.getByRole('button', { name: /^delete$/i });
  if (!(await remove.isVisible().catch(() => false))) return;
  await remove.click();
  const confirm = frame.getByRole('button', { name: /delete/i }).last();
  await confirm.click();
}

async function deleteStaleListings(page: Page, baseUrl: string, pubky: string, currentTitle: string): Promise<void> {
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
  for (const path of paths) {
    await deleteListing(page, baseUrl, path);
  }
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
    let stopKeepAlive: (() => void) | undefined;

    try {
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
      const web = cleanup.web;
      stopKeepAlive = keepAppiumAlive();
      await openSignIn(web.page, env.pubkyAppBaseUrl);
      const signInLink = await copySignInGrant(web.page);
      stopKeepAlive();
      stopKeepAlive = undefined;
      let registered = false;
      try {
        await authorisePubkyLink(signInLink, title);
        stopKeepAlive = keepAppiumAlive();
        registered = await signedIn(web.page);
      } catch (error) {
        console.log(
          `J3 step 2: sign-in approval did not finish (${error instanceof Error ? error.message : 'unknown error'}).`,
        );
        stopKeepAlive = keepAppiumAlive();
      }
      if (!registered) await signUpSeller(web, env, title);
      if (new URL(web.page.url()).pathname.includes('/onboarding/profile')) {
        await finishOnboarding(web.page, title, 'Seller signed up by pubky-e2e');
      }

      console.log('J3 step 3: enable Bitkit receiving in the shop');
      await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const receiving = await enableShopReceiving(web.page);
        if (receiving === 'already') break;
        const claim = await copyShopAuthLink(web.page);
        stopKeepAlive();
        stopKeepAlive = undefined;
        await authorisePubkyLink(claim, title);
        stopKeepAlive = keepAppiumAlive();
        await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/settings');
      }

      console.log('J3 step 4: publish the listing');
      await openShopPath(web.page, env.pubkyAppBaseUrl, '/shop/marketplace/sell');
      await publishListing(web.page, title);
      await web.page.waitForURL((url) => url.pathname.includes('/marketplace/listing/'), { timeout: 120_000 });
      const published = publicListingUrl(web.page.url());
      const publishedUrl = new URL(published);
      cleanup.listingPath = publishedUrl.pathname;
      const parts = publishedUrl.pathname.split('/').filter(Boolean);
      cleanup.pubky = parts.at(-2);
      console.log(`J3 step 4: published ${publishedUrl.pathname}`);
      await assertPublicListing(web, published, title);
      console.log('J3 step 4: listing is visible without the seller session');
    } finally {
      stopKeepAlive?.();
    }
  });
});
