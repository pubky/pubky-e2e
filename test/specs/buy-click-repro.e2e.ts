import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, CDPSession, Page } from 'playwright-core';
import { copyActivePubky, describePubky, logPubkyRecord } from '../../src/device/bitkit-pubky';
import { restoreWalletFromSeed } from '../../src/device/bitkit-wallet';
import { deleteListing, signInPubkyWithBitkit, signInSellerAndPublish } from '../../src/flows/seller-listing';
import { redactBuyDiagnosticText } from '../../src/lib/buy-diagnostics';
import {
  buildBuyReproAttemptPlan,
  classifyBuyReproVerdict,
  extractAttemptResultFromDiagnostic,
  formatBuyReproMarkdownSummary,
  writeBuyReproArtifact,
  type BuyReproAttemptResult,
  type BuyReproOutcome,
  type BuyReproReport,
  type BuyReproThrottleProfile,
} from '../../src/lib/buy-repro';
import { requireMarketplaceEnv } from '../../src/lib/env';
import { fetchShopCountry, sellingBlockReason } from '../../src/lib/exit-country';
import { RUN_ID } from '../../src/lib/run';
import { keepAppiumAlive } from '../../src/lib/session';
import { runStep } from '../../src/lib/videos';
import {
  clipboardInitScript,
  launchStagingBrowser,
  type StagingBrowser,
} from '../../src/web/browser';
import {
  postMessageMonitorInitScript,
  startBuyClickDiagnostics,
} from '../../src/web/buy-diagnostics';
import { withProbeTimeout } from '../../src/web/pages/auth-link';
import { APPROVAL_DIALOG_SELECTOR } from '../../src/web/pages/checkout';
import { shopFrame } from '../../src/web/pages/shop';

const WALLET_RESTORE_WARN_MS = 150_000;
const EXPECTED_BUYER_PUBKY =
  process.env.BUYER_EXPECTED_PUBKY?.trim() || 'pubky6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo';
const DEFAULT_ATTEMPTS = Number.parseInt(process.env.BUY_REPRO_ATTEMPTS ?? '10', 10) || 10;

async function withKeepAlive<T>(action: () => Promise<T>): Promise<T> {
  const stop = keepAppiumAlive();
  try {
    return await action();
  } finally {
    stop();
  }
}

async function applyCdpThrottling(page: Page, profile: BuyReproThrottleProfile): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpuRate });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: profile.latencyMs,
    downloadThroughput: profile.downloadBps,
    uploadThroughput: profile.uploadBps,
    connectionType: 'cellular4g',
  });
  return cdp;
}

async function readCartBadge(page: Page): Promise<number> {
  const badge = shopFrame(page).getByTestId('marketplace-section-nav-cart-badge');
  if (!(await withProbeTimeout(badge.isVisible(), false, 500))) return 0;
  const text = (await withProbeTimeout(badge.innerText({ timeout: 1_000 }), '')).replace(/\s+/g, ' ').trim();
  const count = Number.parseInt(text, 10);
  return Number.isFinite(count) ? count : 0;
}

/** Races badge increment, approval dialog, toast, or 10s timeout. Never retries or re-clicks. */
async function raceReproOutcome(page: Page, beforeCount: number): Promise<BuyReproOutcome> {
  const expectedCount = beforeCount + 1;
  const frame = shopFrame(page);
  const badgeTarget = frame
    .getByTestId('marketplace-section-nav-cart-badge')
    .filter({ hasText: new RegExp(`^\\s*${expectedCount}\\s*$`) });
  const dialogTarget = frame
    .locator(APPROVAL_DIALOG_SELECTOR)
    .or(frame.getByRole('dialog').getByRole('heading', { name: /^(enable|approve) purchases$/i }))
    .first();
  const toastTarget = frame
    .locator('[data-sonner-toast], [data-testid*="toast"]')
    .first();

  return Promise.race<BuyReproOutcome>([
    badgeTarget
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => 'badge' as const)
      .catch(() => new Promise<BuyReproOutcome>(() => undefined)),
    dialogTarget
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => 'dialog' as const)
      .catch(() => new Promise<BuyReproOutcome>(() => undefined)),
    toastTarget
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => 'toast' as const)
      .catch(() => new Promise<BuyReproOutcome>(() => undefined)),
    page.waitForTimeout(10_000).then(() => 'nothing' as const),
  ]);
}

async function runSingleReproAttempt(options: {
  attempt: number;
  profile: BuyReproThrottleProfile;
  page: Page;
  listingUrl: string;
  listingPath: string;
}): Promise<BuyReproAttemptResult> {
  const { attempt, profile, page, listingUrl, listingPath } = options;
  const buyDiag = startBuyClickDiagnostics(page, listingPath);
  let cdp: CDPSession | undefined;
  const openedAt = Date.now();
  try {
    if (profile.mode === 'reload-race') {
      // Load unthrottled first, then enable throttling and reload so Buy is clicked while session restores.
      await page.goto(listingUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.locator('iframe[src*="/shop-embed"]').waitFor({ state: 'visible', timeout: 60_000 });
      cdp = await applyCdpThrottling(page, profile);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 90_000 });
    } else {
      cdp = await applyCdpThrottling(page, profile);
      await page.goto(listingUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    }

    await page.locator('iframe[src*="/shop-embed"]').waitFor({ state: 'visible', timeout: 90_000 });
    const frame = shopFrame(page);
    const buy = frame.getByRole('button', { name: /^buy$/i });
    await buy.waitFor({ state: 'visible', timeout: 90_000 });
    // Wait until Buy is enabled (polling its own enabled property, never re-clicking).
    const enabledDeadline = Date.now() + 30_000;
    while (Date.now() < enabledDeadline && (await withProbeTimeout(buy.isDisabled({ timeout: 500 }), true, 750))) {
      await page.waitForTimeout(100);
    }
    const openToBuyVisibleMs = Date.now() - openedAt;
    const cartCountBefore = await readCartBadge(page);
    await buyDiag.inspectAndArmBeforeClick(buy);
    const buyClickedAtMs = Date.now();
    await buy.click();
    const outcome = await raceReproOutcome(page, cartCountBefore);
    const diagOutcome =
      outcome === 'badge' ? 'cart-badge' : outcome === 'dialog' ? 'approval-dialog' : 'timeout';
    const { report, summary } = await buyDiag.finalize({
      outcome: diagOutcome,
      cartCountBefore,
      buyClickedAtMs,
      includeLocalCart: outcome === 'nothing' || outcome === 'toast',
    });
    console.log(
      `repro attempt ${attempt}/${DEFAULT_ATTEMPTS} [${profile.mode} ${profile.label}] -> ${outcome} ` +
        `(buyVisible=${(openToBuyVisibleMs / 1000).toFixed(1)}s) ${summary}`,
    );
    return extractAttemptResultFromDiagnostic({
      attempt,
      profile,
      openToBuyVisibleMs,
      outcome,
      report,
    });
  } catch (error) {
    const message = redactBuyDiagnosticText(error instanceof Error ? error.message : String(error), 160);
    const { report } = await buyDiag
      .finalize({
        outcome: 'error',
        cartCountBefore: 0,
        buyClickedAtMs: Date.now(),
        includeLocalCart: true,
      })
      .catch(() => ({
        report: {
          schemaVersion: 1 as const,
          listingPath: redactBuyDiagnosticText(listingPath, 160),
          cartCountBefore: 0,
          expectedCartCount: 1,
          buyClickedAtIso: new Date().toISOString(),
          outcomeAtIso: new Date().toISOString(),
          outcome: 'error' as const,
          button: {
            inspectedAtIso: new Date().toISOString(),
            disabled: false,
            ariaDisabled: null,
            ariaBusy: null,
            hasReactProps: false,
            hasReactOnClick: false,
            reactDisabled: null,
            boundingBox: null,
            center: null,
            elementAtCenter: null,
            hitSelfOrDescendant: false,
            covered: false,
            error: message,
          },
          clickCapture: { armed: false, reached: false, count: 0, events: [] },
          postMessages: {
            beforeClickCount: 0,
            duringClickWindow: [],
            recentBeforeClick: [],
            authMessagesDuringWindow: [],
          },
          sessionState: {},
          console: { total: 0, errorCount: 0, warningCount: 0, pageErrorCount: 0, messages: [], pageErrors: [] },
        },
      }));
    console.log(`repro attempt ${attempt} [${profile.mode} ${profile.label}] -> error: ${message}`);
    return extractAttemptResultFromDiagnostic({
      attempt,
      profile,
      openToBuyVisibleMs: Date.now() - openedAt,
      outcome: 'error',
      report,
      error: message,
    });
  } finally {
    buyDiag.stop();
    await cdp?.detach().catch(() => undefined);
  }
}

describe('Isolated Buy-click dropped-click repro probe', () => {
  let seller: StagingBrowser | undefined;
  let buyer: StagingBrowser | undefined;
  let listingPath: string | undefined;
  const buyerStoragePath = path.resolve('artifacts', 'diagnostics', 'repro-buyer-storage-state.json');

  after(async () => {
    try {
      const env = process.env.BITKIT_SELLER_SEED?.trim() ? requireMarketplaceEnv() : undefined;
      if (seller && listingPath && env) {
        await deleteListing(seller.page, env.pubkyAppBaseUrl, listingPath);
        console.log('repro: deleted ephemeral listing');
      }
    } catch (error) {
      console.warn(`repro: delete listing skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      await buyer?.close().catch(() => undefined);
      await seller?.close().catch(() => undefined);
      fs.rmSync(buyerStoragePath, { force: true });
    }
  });

  it('runs throttled Buy-click attempts with full diagnostics and reports an attempt table', async function () {
    this.timeout(45 * 60 * 1000);
    const country = await fetchShopCountry();
    const blocked = sellingBlockReason(country, 'Shop client-region');
    if (blocked) throw new Error(blocked);

    const env = requireMarketplaceEnv();
    const run = process.env.GITHUB_RUN_ID || RUN_ID;
    const title = `e2e-${run}-buy-repro`;
    const deliveryText = `Buy repro probe ${RUN_ID}.`;

    await runStep(
      'repro seller: restore wallet',
      () => restoreWalletFromSeed(env.sellerSeed, 'seller'),
      undefined,
      { warnMs: WALLET_RESTORE_WARN_MS },
    );
    const sellerBitkitPubky = await copyActivePubky();
    if (!sellerBitkitPubky) throw new Error('Bitkit did not show seller pubky.');

    seller = await launchStagingBrowser({
      baseUrl: env.pubkyAppBaseUrl,
      username: env.basicAuthUser,
      password: env.basicAuthPass,
    });
    const listing = await signInSellerAndPublish(seller, title, 'repro-seller', deliveryText, sellerBitkitPubky);
    listingPath = listing.listingPath;

    await runStep(
      'repro buyer: restore wallet',
      () => restoreWalletFromSeed(env.buyerSeed, 'buyer'),
      undefined,
      { warnMs: WALLET_RESTORE_WARN_MS },
    );

    buyer = await launchStagingBrowser({
      baseUrl: env.pubkyAppBaseUrl,
      username: env.basicAuthUser,
      password: env.basicAuthPass,
    });

    await runStep('repro buyer: sign in once', async () => {
      const copied = await copyActivePubky();
      if (!copied) throw new Error('Bitkit did not show buyer pubky.');
      const record = await describePubky(copied);
      await logPubkyRecord(record, 'repro-buyer');
      const expectedBuyer = EXPECTED_BUYER_PUBKY.startsWith('pubky')
        ? EXPECTED_BUYER_PUBKY
        : `pubky${EXPECTED_BUYER_PUBKY}`;
      await signInPubkyWithBitkit(buyer!.page, title, 'repro-buyer', {
        allowSignup: false,
        expectedPubky: expectedBuyer,
      });
    });

    // Check whether Playwright storageState (with IndexedDB) preserves the buyer session in a fresh context.
    fs.mkdirSync(path.dirname(buyerStoragePath), { recursive: true });
    await buyer.context.storageState({ path: buyerStoragePath, indexedDB: true });

    let sessionReuseMode: 'storageState-fresh-context' | 'same-context-fresh-page' = 'same-context-fresh-page';
    let sessionReuseNote = 'storageState probe not run';
    await withKeepAlive(async () => {
      let probeCtx: BrowserContext | undefined;
      try {
        probeCtx = await buyer!.browser.newContext({
          viewport: { width: 1280, height: 900 },
          httpCredentials: { username: env.basicAuthUser, password: env.basicAuthPass },
          storageState: buyerStoragePath,
        });
        const probePage = await probeCtx.newPage();
        await probePage.goto(new URL('/home', env.pubkyAppBaseUrl).href, {
          waitUntil: 'domcontentloaded',
          timeout: 30_000,
        });
        const profileNav = probePage.locator('[data-cy="header-nav-profile-btn"]');
        const reused = await profileNav.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false);
        if (reused) {
          sessionReuseMode = 'storageState-fresh-context';
          sessionReuseNote = 'Playwright storageState({ indexedDB: true }) preserved buyer auth in a fresh BrowserContext';
        } else {
          sessionReuseMode = 'same-context-fresh-page';
          sessionReuseNote = `Fresh context with storageState landed on ${new URL(probePage.url()).pathname} without header-nav-profile-btn; falling back to fresh Page in the signed-in buyer context`;
        }
      } catch (error) {
        sessionReuseMode = 'same-context-fresh-page';
        sessionReuseNote = `storageState probe failed (${error instanceof Error ? error.message : 'unknown'}); falling back to fresh Page in the signed-in buyer context`;
      } finally {
        await probeCtx?.close().catch(() => undefined);
      }
    });
    console.log(`repro: sessionReuseMode=${sessionReuseMode} (${sessionReuseNote})`);

    const plan = buildBuyReproAttemptPlan(DEFAULT_ATTEMPTS);
    const attempts: BuyReproAttemptResult[] = [];

    for (let index = 0; index < plan.length; index += 1) {
      const attemptNumber = index + 1;
      const profile = plan[index];
      const result = await withKeepAlive(async () => {
        if (sessionReuseMode === 'storageState-fresh-context') {
          const ctx = await buyer!.browser.newContext({
            viewport: { width: 1280, height: 900 },
            httpCredentials: { username: env.basicAuthUser, password: env.basicAuthPass },
            permissions: ['clipboard-read', 'clipboard-write'],
            storageState: buyerStoragePath,
          });
          await ctx.addInitScript(clipboardInitScript);
          await ctx.addInitScript(postMessageMonitorInitScript);
          try {
            const page = await ctx.newPage();
            page.setDefaultTimeout(30_000);
            return await runSingleReproAttempt({
              attempt: attemptNumber,
              profile,
              page,
              listingUrl: listing.listingUrl,
              listingPath: listing.listingPath,
            });
          } finally {
            await ctx.close().catch(() => undefined);
          }
        }

        const page = await buyer!.context.newPage();
        page.setDefaultTimeout(30_000);
        try {
          return await runSingleReproAttempt({
            attempt: attemptNumber,
            profile,
            page,
            listingUrl: listing.listingUrl,
            listingPath: listing.listingPath,
          });
        } finally {
          await page.close().catch(() => undefined);
        }
      });
      attempts.push(result);
    }

    const report: BuyReproReport = {
      schemaVersion: 1,
      createdAtIso: new Date().toISOString(),
      listingPath: redactBuyDiagnosticText(listing.listingPath, 160),
      sessionReuseMode,
      sessionReuseNote,
      verdict: classifyBuyReproVerdict(attempts),
      attempts,
    };
    report.artifactPath = writeBuyReproArtifact(report);
    const markdown = formatBuyReproMarkdownSummary(report);
    console.log(`\n${markdown}`);
    const summaryPath = process.env.GITHUB_STEP_SUMMARY;
    if (summaryPath) {
      fs.appendFileSync(summaryPath, `\n${markdown}\n`);
    }
  });
});
