import type { Frame, FrameLocator, Locator, Page, Response } from 'playwright-core';
import { noteAddToCartObservation, type ShopRequestObservation } from '../../lib/paykit-latency';
import { redactShopRequestPath } from '../../lib/paykit-trace';
import { logStepWarn } from '../../lib/videos';
import { startBuyClickDiagnostics } from '../buy-diagnostics';
import { diagnosticShopExcerpt } from '../diagnostics';
import { liveFrames, tryReadShopAuthLinkFromFrames, withProbeTimeout } from './auth-link';
import { copyShopAuthLink, openShopPath, shopFrame } from './shop';

const PROBE_TIMEOUT_MS = 1_000;

/**
 * Specific selectors for the pubky-marketplace purchase-approval / Bitkit connect dialog.
 * Never matches listing-page copy such as a "Copy link" share button outside the dialog.
 */
export const APPROVAL_DIALOG_SELECTOR = [
  '[data-testid="session-approval-disclosure"]',
  '[data-testid="buyer-bitkit-account"]',
  '[role="dialog"] a[href^="pubkyauth:"]',
  '[role="dialog"] button[aria-label="Copy authentication link"]',
  '[role="dialog"] button[aria-label="Copy authorization link"]',
].join(', ');

export async function isApprovalDialogVisibleInFrame(frame: Frame): Promise<boolean> {
  if (typeof frame.isDetached === 'function' && frame.isDetached()) return false;
  const url = typeof frame.url === 'function' ? frame.url() : 'https://staging.pubky.app/shop-embed';
  if (!url || url === 'about:blank' || url.startsWith('about:')) return false;
  if (await withProbeTimeout(frame.locator(APPROVAL_DIALOG_SELECTOR).first().isVisible(), false, PROBE_TIMEOUT_MS)) {
    return true;
  }
  const heading = frame
    .getByRole('dialog')
    .getByRole('heading', { name: /^(enable|approve) purchases$/i });
  return withProbeTimeout(heading.first().isVisible(), false, PROBE_TIMEOUT_MS);
}

function isShopApiRequest(rawUrl: string): boolean {
  if (/\.(js|css|png|jpe?g|gif|webp|svg|woff2?|ico|map)(\?|$)/i.test(rawUrl)) return false;
  if (/\/_next\/static\//i.test(rawUrl)) return false;
  return /shop-embed|marketplace|homeserver|nexus|httprelay|paykit|\/pub\/|\/priv\/|\/api\//i.test(rawUrl);
}

function shopShows(page: Page, fragment: string): boolean {
  if (page.url().includes(fragment)) return true;
  return liveFrames(page).some((frame) => frame.url().includes(fragment));
}

/** The section-nav badge is absent when the cart is empty. */
async function cartBadgeCount(page: Page): Promise<number> {
  const badge = shopFrame(page).getByTestId('marketplace-section-nav-cart-badge');
  if (!(await withProbeTimeout(badge.isVisible(), false, 500))) return 0;
  const text = (await withProbeTimeout(badge.innerText({ timeout: PROBE_TIMEOUT_MS }), '')).replace(/\s+/g, ' ').trim();
  const count = Number.parseInt(text, 10);
  return Number.isFinite(count) ? count : 0;
}

export type BuyOutcomeResult = {
  approvalLink?: string;
  badgeSeenAtMs?: number;
};

/**
 * Event-driven outcome wait after clicking Buy.
 * Races the cart badge reaching beforeCount + 1 against the specific approval dialog
 * becoming visible (10s). Extends to 45s and reads the auth link ONLY if the approval
 * dialog wins the race. No per-frame probe may inherit the 30s page default timeout.
 */
export async function outcomeAfterBuy(
  page: Page,
  beforeCount: number,
  options?: { onTimeoutDiagnostics?: () => Promise<string | undefined> },
): Promise<BuyOutcomeResult> {
  const started = Date.now();
  const expectedCount = beforeCount + 1;
  const frame = shopFrame(page);
  const badgeTarget = frame
    .getByTestId('marketplace-section-nav-cart-badge')
    .filter({ hasText: new RegExp(`^\\s*${expectedCount}\\s*$`) });
  const dialogTarget = frame
    .locator(APPROVAL_DIALOG_SELECTOR)
    .or(frame.getByRole('dialog').getByRole('heading', { name: /^(enable|approve) purchases$/i }))
    .first();

  type RaceWinner =
    | { kind: 'badge'; seenAtMs: number }
    | { kind: 'dialog'; seenAtMs: number }
    | { kind: 'checkout'; seenAtMs: number }
    | { kind: 'timeout' };

  let settled = false;
  const badgeWait: Promise<RaceWinner> = badgeTarget
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => ({ kind: 'badge' as const, seenAtMs: Date.now() }))
    .catch(() => new Promise<RaceWinner>(() => undefined));
  const dialogWait: Promise<RaceWinner> = dialogTarget
    .waitFor({ state: 'visible', timeout: 10_000 })
    .then(() => ({ kind: 'dialog' as const, seenAtMs: Date.now() }))
    .catch(() => new Promise<RaceWinner>(() => undefined));
  const checkoutWait: Promise<RaceWinner> = (async () => {
    const deadline = started + 10_000;
    while (!settled && Date.now() < deadline) {
      if (shopShows(page, '/marketplace/checkout')) {
        return { kind: 'checkout' as const, seenAtMs: Date.now() };
      }
      await page.waitForTimeout(200);
    }
    return { kind: 'timeout' as const };
  })();

  const winner = await Promise.race([badgeWait, dialogWait, checkoutWait]);
  settled = true;

  if (winner.kind === 'badge') {
    return { badgeSeenAtMs: winner.seenAtMs };
  }
  if (winner.kind === 'checkout') {
    return { badgeSeenAtMs: winner.seenAtMs };
  }
  if (winner.kind === 'dialog') {
    const extendedDeadline = started + 45_000;
    let choseBitkit = false;
    while (Date.now() < extendedDeadline) {
      if ((await cartBadgeCount(page)) === expectedCount) {
        return { badgeSeenAtMs: Date.now() };
      }
      for (const liveFrame of liveFrames(page)) {
        const bitkit = liveFrame.getByRole('dialog').getByRole('button', { name: /^bitkit$/i }).first();
        if (!choseBitkit && (await withProbeTimeout(bitkit.isVisible(), false, 500))) {
          await bitkit.click({ timeout: 5_000 });
          choseBitkit = true;
          await page.waitForTimeout(400);
        }
      }
      const link = await tryReadShopAuthLinkFromFrames(page);
      if (link) return { approvalLink: link };
      await page.waitForTimeout(250);
    }
  }

  const diagSummary = options?.onTimeoutDiagnostics
    ? await options.onTimeoutDiagnostics().catch(() => undefined)
    : undefined;
  const excerpt = await diagnosticShopExcerpt(page, 300);
  throw new Error(
    `Buy did not increment the cart badge from ${beforeCount} to ${expectedCount}.${diagSummary ? ` Diagnostics: ${diagSummary}.` : ''} Page said: ${excerpt}`,
  );
}

export type ListingCartAdd = {
  /** Present when Buy opened the purchase-approval dialog instead of adding yet. */
  approvalLink?: string;
  cartCountBefore: number;
};

/**
 * Clicks Buy once. The listing handler adds the item to the cart and does not
 * navigate. Returns a pubkyauth URL when the shop asks Bitkit to approve purchases first.
 * Records split timing observations (open -> Buy visible; Buy click -> badge seen -> return),
 * redacted shop network requests, and Buy-click diagnostics (button state, capture-phase
 * click receipt, postMessage bridge traffic, session state, unfiltered console/pageerror,
 * and local cart store inspection on timeout).
 */
export async function clickBuyOnce(page: Page, baseUrl: string, listingPath: string): Promise<ListingCartAdd> {
  const listingOpenAtMs = Date.now();
  const buyDiag = startBuyClickDiagnostics(page, listingPath);
  try {
    await openShopPath(page, baseUrl, listingPath);
    const frame = shopFrame(page);
    const buy = frame.getByRole('button', { name: /^buy$/i });
    await buy.waitFor({ state: 'visible', timeout: 60_000 });
    const buyVisibleAtMs = Date.now();
    const openToBuyVisibleMs = buyVisibleAtMs - listingOpenAtMs;
    console.log(
      `buyer: ${new Date(buyVisibleAtMs).toISOString()} listing open -> Buy visible: ${(openToBuyVisibleMs / 1000).toFixed(1)}s.`,
    );
    if (await buy.isDisabled()) {
      const excerpt = await diagnosticShopExcerpt(page, 300);
      throw new Error(`Buy stayed disabled. Page said: ${excerpt}`);
    }
    const cartCountBefore = await cartBadgeCount(page);
    await buyDiag.inspectAndArmBeforeClick(buy);
    const buyClickedAtMs = Date.now();
    const requests: ShopRequestObservation[] = [];
    const onResponse = (response: Response) => {
      const url = response.url();
      if (!isShopApiRequest(url)) return;
      requests.push({
        method: response.request().method(),
        path: redactShopRequestPath(url),
        status: response.status(),
        elapsedMs: Math.max(0, Date.now() - buyClickedAtMs),
      });
    };
    page.on('response', onResponse);
    let approvalLink: string | undefined;
    let badgeSeenAtMs: number | undefined;
    let outcome: 'cart-badge' | 'approval-dialog' | 'timeout' = 'timeout';
    let diagnosticsFinalised = false;
    let diagnosticSummary: string | undefined;
    try {
      await buy.click();
      const result = await outcomeAfterBuy(page, cartCountBefore, {
        onTimeoutDiagnostics: async () => {
          diagnosticsFinalised = true;
          const finalised = await buyDiag.finalize({
            outcome: 'timeout',
            cartCountBefore,
            buyClickedAtMs,
            includeLocalCart: true,
          });
          diagnosticSummary = finalised.summary;
          return finalised.summary;
        },
      });
      approvalLink = result.approvalLink;
      badgeSeenAtMs = result.badgeSeenAtMs;
      outcome = approvalLink ? 'approval-dialog' : 'cart-badge';
      return { approvalLink, cartCountBefore };
    } finally {
      page.off('response', onResponse);
      if (!diagnosticsFinalised) {
        diagnosticsFinalised = true;
        const finalised = await buyDiag
          .finalize({
            outcome,
            cartCountBefore,
            buyClickedAtMs,
            includeLocalCart: false,
          })
          .catch(() => undefined);
        diagnosticSummary = finalised?.summary;
      }
      const outcomeAtMs = Date.now();
      const buyClickToOutcomeMs = outcomeAtMs - buyClickedAtMs;
      const buyClickToBadgeSeenMs = badgeSeenAtMs !== undefined ? badgeSeenAtMs - buyClickedAtMs : undefined;
      const badgeSeenToReturnMs = badgeSeenAtMs !== undefined ? outcomeAtMs - badgeSeenAtMs : undefined;
      noteAddToCartObservation({
        listingOpenAt: new Date(listingOpenAtMs).toISOString(),
        buyVisibleAt: new Date(buyVisibleAtMs).toISOString(),
        buyClickedAt: new Date(buyClickedAtMs).toISOString(),
        ...(badgeSeenAtMs !== undefined ? { badgeSeenAt: new Date(badgeSeenAtMs).toISOString() } : {}),
        outcomeAt: new Date(outcomeAtMs).toISOString(),
        openToBuyVisibleMs,
        ...(buyClickToBadgeSeenMs !== undefined ? { buyClickToBadgeSeenMs } : {}),
        ...(badgeSeenToReturnMs !== undefined ? { badgeSeenToReturnMs } : {}),
        buyClickToOutcomeMs,
        outcome,
        requests,
      });
      console.log(
        `buyer: ${new Date(outcomeAtMs).toISOString()} Buy click -> ${outcome}: ${(buyClickToOutcomeMs / 1000).toFixed(1)}s` +
          `${buyClickToBadgeSeenMs !== undefined ? ` (badge seen at +${(buyClickToBadgeSeenMs / 1000).toFixed(1)}s, return lag +${((badgeSeenToReturnMs ?? 0) / 1000).toFixed(2)}s)` : ''}` +
          ` (${requests.length} shop requests).`,
      );
      if (diagnosticSummary) {
        console.log(`buyer: buy-click diagnostics ${diagnosticSummary}`);
      }
      for (const req of requests.slice(0, 20)) {
        console.log(`buyer: shop net +${(req.elapsedMs / 1000).toFixed(1)}s ${req.method} ${req.path} -> ${req.status}`);
      }
    }
  } finally {
    buyDiag.stop();
  }
}

/** After Bitkit approves the purchase session, the stored Buy click adds the item. */
export async function waitForListingInCart(page: Page, cartCountBefore: number): Promise<void> {
  const expectedCount = cartCountBefore + 1;
  const badgeTarget = shopFrame(page)
    .getByTestId('marketplace-section-nav-cart-badge')
    .filter({ hasText: new RegExp(`^\\s*${expectedCount}\\s*$`) });
  let settled = false;
  const badgeWait = badgeTarget
    .waitFor({ state: 'visible', timeout: 20_000 })
    .then(() => true)
    .catch(() => new Promise<boolean>(() => undefined));
  const navWait = (async () => {
    const deadline = Date.now() + 20_000;
    while (!settled && Date.now() < deadline) {
      if (shopShows(page, '/marketplace/cart') || shopShows(page, '/marketplace/checkout')) return true;
      await page.waitForTimeout(200);
    }
    return false;
  })();
  const ok = await Promise.race([badgeWait, navWait]);
  settled = true;
  if (ok) return;
  const excerpt = await diagnosticShopExcerpt(page, 300);
  throw new Error(
    `The cart badge did not increment from ${cartCountBefore} to ${expectedCount} after purchase approval. Page said: ${excerpt}`,
  );
}

/** Opens the cart from the shop's Cart nav item. The path is only used when that item is missing. */
export async function openCartFromShop(page: Page, baseUrl: string): Promise<void> {
  const nav = shopFrame(page).getByTestId('marketplace-section-nav').getByRole('link', { name: /cart/i });
  if (await nav.first().isVisible().catch(() => false)) {
    await nav.first().click();
  } else {
    console.log('buyer: the cart nav item was not on the page. Opening the cart path.');
    await openShopPath(page, baseUrl, '/shop/marketplace/cart');
  }
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !shopShows(page, '/marketplace/cart')) {
    await page.waitForTimeout(250);
  }
  if (!shopShows(page, '/marketplace/cart')) {
    const excerpt = await diagnosticShopExcerpt(page, 300);
    throw new Error(`The cart did not open. Page said: ${excerpt}`);
  }
}

/**
 * Leaves exactly one line for this listing, quantity 1.
 * Earlier runs can leave other listings in the same browser cart.
 */
export async function keepOnlyThisListing(page: Page, title: string): Promise<string> {
  const frame = shopFrame(page);
  const expected = `Remove ${title}`;
  let removed = 0;
  for (;;) {
    const buttons = frame.getByRole('button', { name: /^remove /i });
    const count = await withProbeTimeout(buttons.count(), 0, PROBE_TIMEOUT_MS);
    let staleIndex = -1;
    let staleName = '';
    for (let index = 0; index < count; index += 1) {
      const label = (await withProbeTimeout(buttons.nth(index).getAttribute('aria-label', { timeout: 500 }), null, 750)) ?? '';
      if (label !== expected) {
        staleIndex = index;
        staleName = label.replace(/^Remove\s+/i, '') || 'untitled';
        break;
      }
    }
    if (staleIndex < 0) break;
    console.log(`buyer: removed a stale cart item (${staleName}).`);
    await buttons.nth(staleIndex).click();
    removed += 1;
    await page.waitForTimeout(400);
    if (removed > 12) {
      throw new Error('The cart still has items other than this listing.');
    }
  }
  const lines = await withProbeTimeout(frame.getByRole('button', { name: expected, exact: true }).count(), 0, PROBE_TIMEOUT_MS);
  if (lines !== 1) {
    const excerpt = await diagnosticShopExcerpt(page, 300);
    throw new Error(`Cart has ${lines} lines for this listing. Expected one. Page said: ${excerpt}`);
  }
  const decrease = frame.getByRole('button', { name: `Decrease ${title} quantity`, exact: true });
  const explicitQuantity = frame.getByTestId('cart-item-quantity');
  if (await withProbeTimeout(decrease.isVisible(), false, 500)) {
    const quantityText = decrease.locator('xpath=following-sibling::*[1]');
    let quantity = Number.parseInt((await withProbeTimeout(quantityText.innerText({ timeout: PROBE_TIMEOUT_MS }), '')).trim(), 10);
    const maxClicks = 20;
    for (let attempt = 0; attempt < maxClicks && quantity > 1; attempt += 1) {
      const previous = quantity;
      console.log(`buyer: this listing was in the cart with quantity ${quantity}. Reducing it to 1.`);
      await decrease.click();
      await page.waitForTimeout(300);
      quantity = Number.parseInt((await withProbeTimeout(quantityText.innerText({ timeout: PROBE_TIMEOUT_MS }), '')).trim(), 10);
      if (!Number.isFinite(quantity) || quantity >= previous) {
        throw new Error(`Cart quantity for ${title} did not decrease from ${previous} after clicking Decrease.`);
      }
    }
    if (quantity !== 1) {
      throw new Error(`Cart quantity for this listing is ${Number.isFinite(quantity) ? quantity : 'unreadable'}. Expected 1.`);
    }
  } else if (await withProbeTimeout(explicitQuantity.isVisible(), false, 500)) {
    const quantityCount = await withProbeTimeout(explicitQuantity.count(), 0, 500);
    if (quantityCount !== 1) {
      throw new Error(`Cart matched ${quantityCount} quantity elements for ${title} (expected exactly 1).`);
    }
    const quantity = Number.parseInt((await withProbeTimeout(explicitQuantity.innerText({ timeout: PROBE_TIMEOUT_MS }), '')).trim(), 10);
    if (quantity !== 1) {
      throw new Error(`Cart quantity for ${title} is ${Number.isFinite(quantity) ? quantity : 'unreadable'}. Expected 1.`);
    }
  } else {
    const badge = await cartBadgeCount(page);
    if (badge !== 1) {
      throw new Error(`Cart quantity control was not visible and cart badge showed ${badge}, expected 1.`);
    }
  }
  return removed > 0 ? `one line, removed ${removed} stale` : 'one line';
}

export type PayFromCartOptions = {
  title?: string;
  expectedSats?: number;
  latestPaymentConfig?: () => string | undefined;
  onCheckoutFailureDiagnostics?: () => Promise<string | undefined>;
};

/** Clicks the cart's checkout control, verifies the summary, selects Bitcoin, and clicks Pay. */
export async function payFromCart(page: Page, options?: PayFromCartOptions): Promise<string | undefined> {
  if (!shopShows(page, '/marketplace/checkout')) {
    const frame = shopFrame(page);
    const checkout = frame.getByTestId('marketplace-cart-checkout');
    const count = await withProbeTimeout(checkout.count(), 0, PROBE_TIMEOUT_MS);
    let clicked = false;
    for (let index = 0; index < count; index += 1) {
      const button = checkout.nth(index);
      if (!(await withProbeTimeout(button.isVisible(), false, 500))) continue;
      if (!(await withProbeTimeout(button.isEnabled({ timeout: 500 }), false, 750))) continue;
      await button.click();
      clicked = true;
      break;
    }
    if (!clicked) {
      const excerpt = await diagnosticShopExcerpt(page, 300);
      throw new Error(`Cart has no checkout button. Page said: ${excerpt}`);
    }
  }
  const checkoutDeadline = Date.now() + 30_000;
  while (Date.now() < checkoutDeadline && !shopShows(page, '/marketplace/checkout')) {
    await page.waitForTimeout(250);
  }
  if (!shopShows(page, '/marketplace/checkout')) {
    const excerpt = await diagnosticShopExcerpt(page, 300);
    throw new Error(`Checkout did not open. Page said: ${excerpt}`);
  }

  const checkoutFrame = shopFrame(page);
  const paymentSection = checkoutFrame.getByTestId('marketplace-checkout-payment-method');
  const paykit = checkoutFrame.getByTestId('marketplace-checkout-method-paykit');
  const methodsRetry = checkoutFrame.getByTestId('marketplace-checkout-methods-retry');
  // MarketplaceCheckout.tsx:1392 renders <PaykitOutageNotice surface="checkout-paykit-outage"> on Paykit outage.
  // Request data-testid="marketplace-checkout-no-payment-methods" on MarketplaceCheckout.tsx:1394 so the
  // empty sharedMethods alert can join this fail-fast race without a generic role="alert" selector.
  const paykitOutage = paymentSection.locator('[data-surface="checkout-paykit-outage"]');

  const paymentMethodTimeoutMs = 60_000;
  const methodWaitStartedAt = Date.now();
  type PaymentMethodOutcome = 'paykit' | 'methods-retry' | 'paykit-outage' | 'timeout';
  const methodOutcome = await Promise.race<PaymentMethodOutcome>([
    paykit
      .waitFor({ state: 'visible', timeout: paymentMethodTimeoutMs })
      .then(() => 'paykit' as const)
      .catch(() => new Promise<PaymentMethodOutcome>(() => undefined)),
    methodsRetry
      .waitFor({ state: 'visible', timeout: paymentMethodTimeoutMs })
      .then(() => 'methods-retry' as const)
      .catch(() => new Promise<PaymentMethodOutcome>(() => undefined)),
    paykitOutage
      .waitFor({ state: 'visible', timeout: paymentMethodTimeoutMs })
      .then(() => 'paykit-outage' as const)
      .catch(() => new Promise<PaymentMethodOutcome>(() => undefined)),
    page.waitForTimeout(paymentMethodTimeoutMs).then(() => 'timeout' as const),
  ]);
  const methodWaitMs = Date.now() - methodWaitStartedAt;
  const methodWaitSec = Math.max(1, Math.ceil(methodWaitMs / 1000));
  const paymentMethodDiagnostics = async (): Promise<string> => {
    const sectionText = (await withProbeTimeout(paymentSection.innerText({ timeout: PROBE_TIMEOUT_MS }), ''))
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
    const latestConfig = options?.latestPaymentConfig?.();
    const failureTimeline = options?.onCheckoutFailureDiagnostics
      ? await options.onCheckoutFailureDiagnostics().catch(() => undefined)
      : undefined;
    const parts: string[] = [];
    if (latestConfig) parts.push(`Latest payment-config: ${latestConfig}`);
    if (failureTimeline) parts.push(`Seller readiness timeline: ${failureTimeline}`);
    if (sectionText) parts.push(`Payment method section said: ${sectionText}`);
    return parts.join(' | ');
  };
  if (methodOutcome === 'methods-retry') {
    const diag = await paymentMethodDiagnostics();
    throw new Error(
      `Checkout failed to load seller payment options (marketplace-checkout-methods-retry shown after ${methodWaitSec}s).${diag ? ` ${diag}` : ''}`,
    );
  }
  if (methodOutcome === 'paykit-outage') {
    const outageText = (await withProbeTimeout(paykitOutage.innerText({ timeout: PROBE_TIMEOUT_MS }), '')).replace(/\s+/g, ' ').trim();
    const diag = await paymentMethodDiagnostics();
    throw new Error(
      `Checkout reported Paykit outage (checkout-paykit-outage) after ${methodWaitSec}s: ${outageText || 'outage notice'}.${diag ? ` ${diag}` : ''}`,
    );
  }
  if (methodOutcome === 'timeout') {
    const diag = await paymentMethodDiagnostics();
    const fallback = diag || `Page said: ${await diagnosticShopExcerpt(page, 300)}`;
    throw new Error(
      `Checkout payment method did not appear within ${Math.round(paymentMethodTimeoutMs / 1000)}s (marketplace-checkout-method-paykit not visible). ${fallback}`,
    );
  }
  if (methodWaitMs > 15_000) {
    logStepWarn(
      'buyer: checkout payment method load',
      methodWaitMs,
      `marketplace-checkout-method-paykit took ${methodWaitSec}s to appear (limit 60s).`,
    );
  }
  await paykit.click();

  const connect = checkoutFrame.getByTestId('marketplace-checkout-bitkit-connect');
  if (await withProbeTimeout(connect.isVisible(), false, 500)) {
    await connect.click();
    return copyShopAuthLink(page);
  }

  const pay = checkoutFrame.getByTestId('marketplace-checkout-pay');
  await pay.waitFor({ state: 'visible', timeout: 60_000 });
  const ready = Date.now() + 20_000;
  while (Date.now() < ready && (await withProbeTimeout(pay.isDisabled({ timeout: 500 }), true, 750))) {
    if (await withProbeTimeout(connect.isVisible(), false, 500)) {
      await connect.click();
      return copyShopAuthLink(page);
    }
    await page.waitForTimeout(500);
  }
  if (await pay.isDisabled()) {
    const reason = (await withProbeTimeout(checkoutFrame.locator('#checkout-pay-reason').innerText({ timeout: PROBE_TIMEOUT_MS }), '')).replace(/\s+/g, ' ').trim();
    const excerpt = await diagnosticShopExcerpt(page, 300);
    throw new Error(`Checkout pay stayed disabled. ${reason || excerpt}`);
  }
  if (options?.title) {
    const itemTitle = checkoutFrame
      .getByTestId('marketplace-checkout')
      .getByRole('heading', { level: 2, name: options.title, exact: true });
    const matchCount = await withProbeTimeout(itemTitle.count(), 0, 2_000);
    if (matchCount !== 1 || !(await withProbeTimeout(itemTitle.isVisible(), false, 2_000))) {
      const excerpt = await diagnosticShopExcerpt(page, 300);
      throw new Error(
        `Checkout summary matched ${matchCount} visible heading elements for "${options.title}" (expected exactly 1). Page said: ${excerpt}`,
      );
    }
  }
  if (options?.expectedSats !== undefined) {
    const summaryCard = checkoutFrame.getByTestId('marketplace-checkout-summary');
    const summaryText = (await withProbeTimeout(summaryCard.innerText({ timeout: 2_000 }), '')).replace(/(?<=\d)[\s,]+(?=\d)/g, '');
    if (!new RegExp(`(?:^|\\D)${options.expectedSats}(?:\\D|$)`).test(summaryText)) {
      const excerpt = await diagnosticShopExcerpt(page, 300);
      throw new Error(`Checkout summary did not show ${options.expectedSats} sats. Page said: ${excerpt}`);
    }
  }
  await pay.click();
  checkoutPayClickedAt = Date.now();
  console.log(`buyer purchase: checkout pay clicked at ${new Date(checkoutPayClickedAt).toISOString()}.`);
  return undefined;
}

let checkoutPayClickedAt: number | undefined;

/** Wall clock of the last checkout Pay click. Payment milestones are measured from here. */
export function checkoutPayClickedAtMs(): number | undefined {
  return checkoutPayClickedAt;
}

/**
 * Finds the single order card container for this run's listing title on /shop/marketplace/orders.
 * Prefers [data-testid="order-card"] before falling back to leaf scroll-mt-24 cards so a shared
 * outer list container holding multiple orders is never matched.
 */
async function findOrderCard(frame: FrameLocator, title: string): Promise<Locator | undefined> {
  const byTestId = frame.locator('[data-testid="order-card"]').filter({ hasText: title });
  const byTestIdCount = await byTestId.count().catch(() => 0);
  if (byTestIdCount > 1) {
    throw new Error(`Orders page matched ${byTestIdCount} order cards for "${title}" (expected exactly 1).`);
  }
  if (byTestIdCount === 1) {
    return byTestId;
  }
  const byScrollCard = frame.locator('[class*="scroll-mt-24"]').filter({ hasText: title });
  const scrollCount = await byScrollCard.count().catch(() => 0);
  if (scrollCount > 1) {
    throw new Error(`Orders page matched ${scrollCount} scroll-mt-24 order cards for "${title}" (expected exactly 1).`);
  }
  if (scrollCount === 1) {
    const nestedCards = await byScrollCard.locator('[data-testid="order-card"]').count().catch(() => 0);
    if (nestedCards === 0) return byScrollCard;
  }
  const titleMatches = frame.getByText(title, { exact: false });
  const titleCount = await titleMatches.count().catch(() => 0);
  if (titleCount > 1) {
    throw new Error(`Orders page matched ${titleCount} text elements for "${title}" (expected exactly 1).`);
  }
  if (titleCount === 1) {
    const ancestor = titleMatches.locator('xpath=ancestor::*[contains(@class,"scroll-mt-24") or self::article or self::li][1]');
    if ((await ancestor.count().catch(() => 0)) === 1) {
      return ancestor;
    }
  }
  return undefined;
}

/** Opens the buyer's digital delivery inside the order card for title and verifies the seller's text. */
export async function revealDigitalDeliveryText(page: Page, title: string, expected: string): Promise<void> {
  const frame = shopFrame(page);
  const deadline = Date.now() + 30_000;
  let card: Locator | undefined;
  let revealButton: Locator | undefined;
  while (Date.now() < deadline) {
    card = await findOrderCard(frame, title);
    if (card) {
      const awaiting = card.getByTestId('order-digital-awaiting-release');
      if (await awaiting.first().isVisible().catch(() => false)) {
        const note = (await awaiting.first().innerText()).replace(/\s+/g, ' ').trim();
        throw new Error(`Digital delivery for ${title} is waiting for the seller to release it. The order said: ${note}`);
      }
      const candidate = card.getByRole('button', { name: /reveal text/i });
      if (await candidate.first().isVisible().catch(() => false)) {
        revealButton = candidate.first();
        break;
      }
    }
    await page.waitForTimeout(500);
  }
  if (!card || !revealButton) {
    const excerpt = (card ? await withProbeTimeout(card.innerText({ timeout: PROBE_TIMEOUT_MS }), '') : await diagnosticShopExcerpt(page, 300)).replace(/\s+/g, ' ').trim().slice(0, 300);
    throw new Error(`Reveal text button did not appear inside order card for ${title}. Order said: ${excerpt}`);
  }
  await revealButton.click();
  // Scope strictly to this order card — never fall back to an unrelated order card in the frame.
  const scopedText = card.getByTestId('order-digital-text');
  await scopedText.waitFor({ state: 'visible', timeout: 30_000 });
  const scopedCount = await scopedText.count();
  if (scopedCount !== 1) {
    throw new Error(`Order card for ${title} matched ${scopedCount} digital delivery elements (expected exactly 1).`);
  }
  const body = (await scopedText.innerText()).replace(/\s+/g, ' ').trim();
  if (!body.includes(expected)) {
    throw new Error(`Digital delivery for ${title} did not show the seller's text. It said: ${body.slice(0, 120)}`);
  }
}

/**
 * Opens Orders via the in-SPA section nav so the live in-memory marketplaceSession
 * (required by SellerPaymentConfirmCoordinator) is preserved. Falls back to openShopPath
 * only when the nav item is missing or the page is not in the shop.
 */
export async function openOrdersFromShop(page: Page, baseUrl: string): Promise<void> {
  if (shopShows(page, '/marketplace/orders')) return;
  const nav = shopFrame(page).getByTestId('marketplace-section-nav').getByRole('link', { name: /orders/i });
  if (await nav.first().isVisible().catch(() => false)) {
    await nav.first().click();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !shopShows(page, '/marketplace/orders')) {
      await page.waitForTimeout(250);
    }
    if (shopShows(page, '/marketplace/orders')) return;
  }
  await openShopPath(page, baseUrl, '/shop/marketplace/orders');
}

const UNPAID_OR_NEGATED_ORDER_STATUS =
  /\b(not\s+(?:yet\s+)?(?:paid|confirmed|completed|delivered)|awaiting\s+payment|unpaid|payment\s+seen|waiting\s+on\s+buyer|held|cancelled|canceled|failed)\b|\bstatus:\s*(?:pending|awaiting|unpaid|held)\b/i;

const POSITIVE_ORDER_PAID_STATUS =
  /(?:seller confirmed payment|delivered\s*·\s*ready to download|\bin transit\b|\bstatus:\s*(?:paid|confirmed|completed|delivered)\b|\bcompleted\b)/i;

/** True only when the specific order card for title shows an exact Paid/Confirmed/Completed/Delivered status. */
export async function orderShowsPaid(
  page: Page,
  baseUrl: string,
  title: string,
  timeoutMs = 300_000,
): Promise<boolean> {
  await openOrdersFromShop(page, baseUrl);
  const frame = shopFrame(page);
  const deadline = Date.now() + timeoutMs;
  let selectedAllTab = false;
  while (Date.now() < deadline) {
    if (!selectedAllTab) {
      const allButton = frame.getByRole('button', { name: /^All\b/i }).first();
      const allTab = frame.getByRole('tab', { name: /^All\b/i }).first();
      const target = (await allButton.isVisible().catch(() => false))
        ? allButton
        : (await allTab.isVisible().catch(() => false))
          ? allTab
          : undefined;
      if (target) {
        await target.click().catch(() => undefined);
        selectedAllTab = true;
      }
    }
    const card = await findOrderCard(frame, title);
    if (card) {
      const statusBadge = card.locator('[data-testid="order-status-badge"]');
      const badgeCount = await statusBadge.count().catch(() => 0);
      if (badgeCount > 1) {
        throw new Error(`Order card for ${title} matched ${badgeCount} status badges (expected at most 1).`);
      }
      if (badgeCount === 1) {
        const badgeText = (await statusBadge.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
        if (/^(paid|confirmed|completed|delivered)$/i.test(badgeText)) {
          return true;
        }
      } else {
        const cardText = (await card.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
        if (
          cardText.includes(title) &&
          !UNPAID_OR_NEGATED_ORDER_STATUS.test(cardText) &&
          POSITIVE_ORDER_PAID_STATUS.test(cardText)
        ) {
          return true;
        }
      }
    }
    await page.waitForTimeout(2_000);
  }
  return false;
}

export async function ordersExcerpt(page: Page): Promise<string> {
  return diagnosticShopExcerpt(page, 300);
}
