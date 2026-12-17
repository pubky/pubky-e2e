import type { Frame, FrameLocator, Locator, Page, Response } from 'playwright-core';
import { noteAddToCartObservation, type ShopRequestObservation } from '../../lib/paykit-latency';
import { redactShopRequestPath } from '../../lib/paykit-trace';
import { logStepWarn } from '../../lib/videos';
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
export async function outcomeAfterBuy(page: Page, beforeCount: number): Promise<BuyOutcomeResult> {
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

  const excerpt = await diagnosticShopExcerpt(page, 300);
  throw new Error(`Buy did not increment the cart badge from ${beforeCount} to ${expectedCount}. Page said: ${excerpt}`);
}

export type ListingCartAdd = {
  /** Present when Buy opened the purchase-approval dialog instead of adding yet. */
  approvalLink?: string;
  cartCountBefore: number;
};

/**
 * Clicks Buy once. The listing handler adds the item to the cart and does not
 * navigate. Returns a pubkyauth URL when the shop asks Bitkit to approve purchases first.
 * Records split timing observations (open -> Buy visible; Buy click -> badge seen -> return)
 * and redacted shop network requests made between Buy click and outcome.
 */
export async function clickBuyOnce(page: Page, baseUrl: string, listingPath: string): Promise<ListingCartAdd> {
  const listingOpenAtMs = Date.now();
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
  try {
    await buy.click();
    const result = await outcomeAfterBuy(page, cartCountBefore);
    approvalLink = result.approvalLink;
    badgeSeenAtMs = result.badgeSeenAtMs;
    outcome = approvalLink ? 'approval-dialog' : 'cart-badge';
    return { approvalLink, cartCountBefore };
  } finally {
    page.off('response', onResponse);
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
    for (const req of requests.slice(0, 20)) {
      console.log(`buyer: shop net +${(req.elapsedMs / 1000).toFixed(1)}s ${req.method} ${req.path} -> ${req.status}`);
    }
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

export type ShippingAddressInput = {
  name: string;
  countryCode: string;
  countryName?: string;
  line1: string;
  line2?: string;
  city: string;
  region: string;
  postalCode: string;
};

export type ShipmentInput = {
  carrier: string;
  trackingNumber: string;
};

export type OrderStatusKind = 'paid' | 'shipped' | 'delivered';

export type PayFromCartOptions = {
  title?: string;
  expectedSats?: number;
  shippingAddress?: ShippingAddressInput;
  latestPaymentConfig?: () => string | undefined;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Fills the checkout "Delivery address" section for a physical order.
 * Dismisses any OpenStreetMap autocomplete suggestions so field values stay deterministic.
 */
export async function fillCheckoutShippingAddress(page: Page, address: ShippingAddressInput): Promise<void> {
  const frame = shopFrame(page);
  const section = frame.locator('section[aria-label="Delivery address"]');
  await section.waitFor({ state: 'visible', timeout: 30_000 });

  const nameInput = section.locator('input[name="name"]');
  await nameInput.waitFor({ state: 'visible', timeout: 15_000 });
  await nameInput.fill(address.name);

  const countrySelect = section.getByTestId('marketplace-address-country-select');
  if (await withProbeTimeout(countrySelect.isVisible(), false, 500)) {
    await countrySelect.click();
    const optionPattern = address.countryName
      ? new RegExp(escapeRegExp(address.countryName), 'i')
      : new RegExp(`\\b${escapeRegExp(address.countryCode)}\\b`, 'i');
    const option = frame.getByRole('option', { name: optionPattern });
    await option.waitFor({ state: 'visible', timeout: 10_000 });
    await option.click();
  } else {
    const countryInput = section.locator('input[name="countryCode"]');
    await countryInput.waitFor({ state: 'visible', timeout: 10_000 });
    await countryInput.fill(address.countryCode);
  }

  const line1Input = section.locator('input[name="line1"]');
  await line1Input.fill(address.line1);
  // Dismiss any OSM address-suggestion popover without selecting an external suggestion.
  await line1Input.press('Escape').catch(() => undefined);
  if (address.line2 !== undefined) {
    await section.locator('input[name="line2"]').fill(address.line2);
  }
  await section.locator('input[name="city"]').fill(address.city);
  await section.locator('input[name="region"]').fill(address.region);
  await section.locator('input[name="postalCode"]').fill(address.postalCode);

  const saveAddress = section.locator('input[name="saveAddress"]');
  if ((await withProbeTimeout(saveAddress.count(), 0, 500)) === 1 && (await withProbeTimeout(saveAddress.isChecked(), false, 500))) {
    await saveAddress.uncheck();
  }
}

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
    const parts: string[] = [];
    if (latestConfig) parts.push(`Latest payment-config: ${latestConfig}`);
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

  if (options?.shippingAddress) {
    await fillCheckoutShippingAddress(page, options.shippingAddress);
  }

  const deliveryKeyBlocked = checkoutFrame.getByTestId('delivery-key-blocked');
  if (await withProbeTimeout(deliveryKeyBlocked.isVisible(), false, 500)) {
    const blockedText = (await withProbeTimeout(deliveryKeyBlocked.innerText({ timeout: PROBE_TIMEOUT_MS }), ''))
      .replace(/\s+/g, ' ')
      .trim();
    throw new Error(`Checkout blocked by seller delivery key: ${blockedText || 'delivery-key-blocked'}`);
  }

  const pay = checkoutFrame.getByTestId('marketplace-checkout-pay');
  await pay.waitFor({ state: 'visible', timeout: 60_000 });
  const ready = Date.now() + 20_000;
  while (Date.now() < ready && (await withProbeTimeout(pay.isDisabled({ timeout: 500 }), true, 750))) {
    if (await withProbeTimeout(connect.isVisible(), false, 500)) {
      await connect.click();
      return copyShopAuthLink(page);
    }
    if (await withProbeTimeout(deliveryKeyBlocked.isVisible(), false, 500)) {
      const blockedText = (await withProbeTimeout(deliveryKeyBlocked.innerText({ timeout: PROBE_TIMEOUT_MS }), ''))
        .replace(/\s+/g, ' ')
        .trim();
      throw new Error(`Checkout blocked by seller delivery key: ${blockedText || 'delivery-key-blocked'}`);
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

  if (options?.shippingAddress) {
    const payingCard = checkoutFrame.getByTestId('marketplace-checkout-paying');
    const payRefusal = checkoutFrame.getByTestId('marketplace-checkout-pay-refusal');
    const keyChangeDialog = checkoutFrame.getByTestId('delivery-key-change');
    type PostPayState = 'paying' | 'blocked' | 'refusal' | 'key-change' | 'settled';
    const postPay = await Promise.race<PostPayState>([
      payingCard
        .waitFor({ state: 'visible', timeout: 8_000 })
        .then(() => 'paying' as const)
        .catch(() => new Promise<PostPayState>(() => undefined)),
      deliveryKeyBlocked
        .waitFor({ state: 'visible', timeout: 8_000 })
        .then(() => 'blocked' as const)
        .catch(() => new Promise<PostPayState>(() => undefined)),
      payRefusal
        .waitFor({ state: 'visible', timeout: 8_000 })
        .then(() => 'refusal' as const)
        .catch(() => new Promise<PostPayState>(() => undefined)),
      keyChangeDialog
        .waitFor({ state: 'visible', timeout: 8_000 })
        .then(() => 'key-change' as const)
        .catch(() => new Promise<PostPayState>(() => undefined)),
      page.waitForTimeout(8_000).then(() => 'settled' as const),
    ]);
    if (postPay === 'blocked') {
      const text = (await withProbeTimeout(deliveryKeyBlocked.innerText({ timeout: PROBE_TIMEOUT_MS }), ''))
        .replace(/\s+/g, ' ')
        .trim();
      throw new Error(`Physical checkout refused due to seller delivery key: ${text || 'delivery-key-blocked'}`);
    }
    if (postPay === 'refusal') {
      const text = (await withProbeTimeout(payRefusal.innerText({ timeout: PROBE_TIMEOUT_MS }), ''))
        .replace(/\s+/g, ' ')
        .trim();
      throw new Error(`Physical checkout refused to start payment: ${text || 'marketplace-checkout-pay-refusal'}`);
    }
    if (postPay === 'key-change') {
      // Only shown when a persistent browser profile previously pinned an older seller delivery key.
      const acceptNewKey = keyChangeDialog.getByRole('button', { name: /^use the new key$/i });
      await acceptNewKey.waitFor({ state: 'visible', timeout: 5_000 });
      await acceptNewKey.click();
      checkoutPayClickedAt = Date.now();
      console.log('buyer purchase: accepted rotated seller delivery key and submitted encrypted order.');
    }
  }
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

const STATUS_LABELS_NEGATED_OR_UNPAID =
  /\b(not\s+(?:yet\s+)?(?:paid|confirmed|completed|delivered|shipped)|awaiting\s+payment|pending\s+payment|unpaid|payment\s+seen|held|cancelled|canceled|expired|failed|under\s+manual\s+review)\b/i;

/**
 * Evaluates the status badge strip (`[data-testid="marketplace-order-status-labels"]`)
 * on a scoped order card against the expected fulfilment milestone.
 * Pure so unit tests can assert fail-closed handling of pending/negated states.
 */
export function matchesOrderStatusLabels(labelsText: string, expected: OrderStatusKind): boolean {
  const clean = labelsText.replace(/\s+/g, ' ').trim();
  if (!clean || STATUS_LABELS_NEGATED_OR_UNPAID.test(clean)) return false;
  if (expected === 'paid') {
    return /(?:seller confirmed payment|confirmed on-chain|payment confirmed|delivered\s*·\s*ready to download|\bpaid\b|\bshipped\b|\bdelivered\b|\bcompleted\b)/i.test(
      clean,
    );
  }
  if (expected === 'shipped') {
    return /\bshipped\b/i.test(clean);
  }
  return /\b(?:delivered|completed)\b/i.test(clean);
}

async function selectAllOrdersTab(frame: FrameLocator): Promise<boolean> {
  const allButton = frame.getByRole('button', { name: /^All\b/i }).first();
  const allTab = frame.getByRole('tab', { name: /^All\b/i }).first();
  const target = (await allButton.isVisible().catch(() => false))
    ? allButton
    : (await allTab.isVisible().catch(() => false))
      ? allTab
      : undefined;
  if (!target) return false;
  await target.click().catch(() => undefined);
  return true;
}

async function readScopedOrderStatusLabels(card: Locator, title: string): Promise<string | undefined> {
  const labels = card.locator('[data-testid="marketplace-order-status-labels"]');
  const count = await labels.count().catch(() => 0);
  if (count > 1) {
    throw new Error(`Order card for ${title} matched ${count} status label strips (expected at most 1).`);
  }
  if (count !== 1) return undefined;
  return (await labels.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
}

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
      selectedAllTab = await selectAllOrdersTab(frame);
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
        const labelsText = await readScopedOrderStatusLabels(card, title);
        if (labelsText !== undefined) {
          if (matchesOrderStatusLabels(labelsText, 'paid')) return true;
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
    }
    await page.waitForTimeout(2_000);
  }
  return false;
}

/** Waits until the unique scoped order card for title reaches the expected physical fulfilment status. */
export async function waitForOrderStatus(
  page: Page,
  baseUrl: string,
  title: string,
  expected: OrderStatusKind,
  timeoutMs = 90_000,
): Promise<void> {
  await openOrdersFromShop(page, baseUrl);
  const frame = shopFrame(page);
  const deadline = Date.now() + timeoutMs;
  let selectedAllTab = false;
  let lastLabels = '';
  while (Date.now() < deadline) {
    if (!selectedAllTab) {
      selectedAllTab = await selectAllOrdersTab(frame);
    }
    const card = await findOrderCard(frame, title);
    if (card) {
      const labelsText = await readScopedOrderStatusLabels(card, title);
      if (labelsText !== undefined) {
        lastLabels = labelsText;
        if (matchesOrderStatusLabels(labelsText, expected)) return;
      }
    }
    await page.waitForTimeout(1_500);
  }
  const excerpt = await diagnosticShopExcerpt(page, 300);
  throw new Error(
    `Order "${title}" did not reach "${expected}" within ${Math.round(timeoutMs / 1000)}s.` +
      `${lastLabels ? ` Status labels said: ${lastLabels}.` : ''} Page said: ${excerpt}`,
  );
}

/**
 * Seller opens the Packing slip dialog on the scoped order card, confirms the buyer's
 * delivery address decrypted cleanly on this device, checks each expected line, and closes it.
 */
export async function verifySellerPackingSlipAddress(
  page: Page,
  baseUrl: string,
  title: string,
  expected: ShippingAddressInput,
): Promise<void> {
  await openOrdersFromShop(page, baseUrl);
  const frame = shopFrame(page);
  await selectAllOrdersTab(frame);

  let card: Locator | undefined;
  const findDeadline = Date.now() + 30_000;
  while (Date.now() < findDeadline) {
    card = await findOrderCard(frame, title);
    if (card) break;
    await page.waitForTimeout(500);
  }
  if (!card) {
    const excerpt = await diagnosticShopExcerpt(page, 300);
    throw new Error(`Seller orders page did not show order card for "${title}". Page said: ${excerpt}`);
  }

  const slipButton = card.getByRole('button', { name: /^packing slip$/i });
  await slipButton.waitFor({ state: 'visible', timeout: 30_000 });
  await slipButton.click();

  const dialog = frame.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  const dialogTitle = dialog.getByTestId('dialog-title');
  await dialogTitle.waitFor({ state: 'visible', timeout: 10_000 });
  const slipHeading = (await dialogTitle.innerText()).replace(/\s+/g, ' ').trim();
  if (!/^packing slip$/i.test(slipHeading)) {
    throw new Error(`Unexpected packing slip dialog title: "${slipHeading}".`);
  }
  const slip = dialog.locator('[data-packing-slip]');
  await slip.waitFor({ state: 'visible', timeout: 15_000 });

  const addressBlock = slip.locator('[data-sentry-mask]');
  const opening = slip.getByText(/opening the delivery address on this device/i);
  const undecryptable = slip.getByText(/this delivery address cannot be opened on this device/i);
  const unavailable = slip.getByText(/the delivery address is not available for this order/i);

  const decryptDeadline = Date.now() + 30_000;
  while (Date.now() < decryptDeadline) {
    if (await withProbeTimeout(undecryptable.isVisible(), false, 500)) {
      throw new Error(`Seller packing slip for "${title}" could not decrypt the buyer delivery address on this device.`);
    }
    if (await withProbeTimeout(unavailable.isVisible(), false, 500)) {
      throw new Error(`Seller packing slip for "${title}" reported the delivery address is not available.`);
    }
    if ((await withProbeTimeout(addressBlock.count(), 0, 500)) === 1 && (await withProbeTimeout(addressBlock.isVisible(), false, 500))) {
      break;
    }
    await page.waitForTimeout(300);
  }

  const blockCount = await addressBlock.count();
  if (blockCount !== 1 || !(await addressBlock.isVisible().catch(() => false))) {
    const deliverToState = (await withProbeTimeout(opening.isVisible(), false, 500))
      ? 'loading'
      : (await withProbeTimeout(undecryptable.isVisible(), false, 500))
        ? 'undecryptable'
        : (await withProbeTimeout(unavailable.isVisible(), false, 500))
          ? 'unavailable'
          : 'none';
    throw new Error(
      `Seller packing slip for "${title}" matched ${blockCount} decrypted address blocks (expected 1; deliver-to state: ${deliverToState}).`,
    );
  }
  const decryptedText = (await addressBlock.innerText()).replace(/\s+/g, ' ').trim();
  const requiredParts = [expected.name, expected.line1, expected.city, expected.postalCode, expected.countryCode];
  const missing = requiredParts.filter((part) => !decryptedText.includes(part));
  if (missing.length > 0) {
    throw new Error(
      `Seller packing slip for "${title}" did not match the submitted delivery address (${missing.length} expected field(s) missing).`,
    );
  }

  const closeButton = dialog.locator('[data-slot="dialog-footer"]').getByRole('button', { name: /^close$/i });
  await closeButton.click();
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
}

/**
 * Seller clicks "Mark shipped" on the scoped order card, selects the carrier and enters
 * a tracking reference, confirms once, fails fast on order-action-unsent, and waits for
 * the card status to transition to "Shipped".
 */
export async function markOrderShipped(
  page: Page,
  baseUrl: string,
  title: string,
  shipment: ShipmentInput,
): Promise<void> {
  await openOrdersFromShop(page, baseUrl);
  const frame = shopFrame(page);
  await selectAllOrdersTab(frame);

  let card: Locator | undefined;
  const findDeadline = Date.now() + 30_000;
  while (Date.now() < findDeadline) {
    card = await findOrderCard(frame, title);
    if (card) break;
    await page.waitForTimeout(500);
  }
  if (!card) {
    const excerpt = await diagnosticShopExcerpt(page, 300);
    throw new Error(`Seller orders page did not show order card for "${title}". Page said: ${excerpt}`);
  }

  const markShippedButton = card.getByRole('button', { name: /^mark shipped$/i });
  await markShippedButton.waitFor({ state: 'visible', timeout: 30_000 });
  if (await markShippedButton.isDisabled()) {
    throw new Error(`"Mark shipped" button for "${title}" is disabled.`);
  }
  await markShippedButton.click();

  const dialog = frame.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  const dialogTitle = dialog.getByTestId('dialog-title');
  await dialogTitle.waitFor({ state: 'visible', timeout: 10_000 });
  const shipHeading = (await dialogTitle.innerText()).replace(/\s+/g, ' ').trim();
  if (!/^mark as shipped$/i.test(shipHeading)) {
    throw new Error(`Unexpected Mark shipped dialog title: "${shipHeading}".`);
  }

  await dialog.locator('#ship-carrier-select').click();
  const carrierOption = frame.getByRole('option', {
    name: new RegExp(`^${escapeRegExp(shipment.carrier)}$`, 'i'),
  });
  await carrierOption.waitFor({ state: 'visible', timeout: 10_000 });
  await carrierOption.click();

  await dialog.locator('input[name="trackingNumber"]').fill(shipment.trackingNumber);
  await dialog.getByRole('button', { name: /^confirm$/i }).click();

  const unsentError = dialog.getByTestId('order-action-unsent');
  type ShipOutcome = 'closed' | 'unsent' | 'timeout';
  const shipOutcome = await Promise.race<ShipOutcome>([
    dialog
      .waitFor({ state: 'hidden', timeout: 60_000 })
      .then(() => 'closed' as const)
      .catch(() => new Promise<ShipOutcome>(() => undefined)),
    unsentError
      .waitFor({ state: 'visible', timeout: 60_000 })
      .then(() => 'unsent' as const)
      .catch(() => new Promise<ShipOutcome>(() => undefined)),
    page.waitForTimeout(60_000).then(() => 'timeout' as const),
  ]);
  if (shipOutcome === 'unsent') {
    const reason = (await withProbeTimeout(unsentError.innerText({ timeout: PROBE_TIMEOUT_MS }), ''))
      .replace(/\s+/g, ' ')
      .trim();
    throw new Error(`Seller Mark shipped failed for "${title}": ${reason || 'order-action-unsent'}`);
  }
  if (shipOutcome === 'timeout') {
    const excerpt = await diagnosticShopExcerpt(page, 300);
    throw new Error(`Mark shipped dialog did not close within 60s for "${title}". Page said: ${excerpt}`);
  }

  await waitForOrderStatus(page, baseUrl, title, 'shipped', 60_000);
  const refreshedCard = await findOrderCard(frame, title);
  if (refreshedCard && (await withProbeTimeout(refreshedCard.getByRole('button', { name: /^mark shipped$/i }).isVisible(), false, 1_000))) {
    throw new Error(`Order "${title}" still showed "Mark shipped" after transitioning to Shipped.`);
  }
}

/**
 * Buyer waits for the scoped order card to show Shipped + tracking link, verifies the
 * carrier and tracking number, clicks "Confirm delivery" once, and waits for Delivered/Completed.
 */
export async function confirmPhysicalOrderDelivery(
  page: Page,
  baseUrl: string,
  title: string,
  shipment: ShipmentInput,
  timeoutMs = 90_000,
): Promise<void> {
  await waitForOrderStatus(page, baseUrl, title, 'shipped', timeoutMs);
  const frame = shopFrame(page);
  const card = await findOrderCard(frame, title);
  if (!card) {
    throw new Error(`Buyer order card for "${title}" disappeared after reaching Shipped.`);
  }

  const trackLink = card.getByRole('link', { name: /^track package$/i });
  await trackLink.waitFor({ state: 'visible', timeout: 30_000 });
  const trackCount = await trackLink.count();
  if (trackCount !== 1) {
    throw new Error(`Buyer order card for "${title}" matched ${trackCount} "Track package" links (expected 1).`);
  }
  const href = (await trackLink.getAttribute('href')) ?? '';
  if (!href.includes(encodeURIComponent(shipment.trackingNumber)) && !href.includes(shipment.trackingNumber)) {
    throw new Error(
      `Buyer "Track package" href for "${title}" did not include tracking reference "${shipment.trackingNumber}" (got "${href}").`,
    );
  }
  const cardText = (await card.innerText()).replace(/\s+/g, ' ').trim();
  if (!cardText.includes(shipment.carrier) || !cardText.includes(shipment.trackingNumber)) {
    throw new Error(
      `Buyer order card for "${title}" did not display carrier "${shipment.carrier}" and tracking "${shipment.trackingNumber}".`,
    );
  }

  const confirmButton = card.getByRole('button', { name: /^confirm delivery$/i });
  await confirmButton.waitFor({ state: 'visible', timeout: 30_000 });
  await confirmButton.click();

  await waitForOrderStatus(page, baseUrl, title, 'delivered', 60_000);
  const refreshedCard = await findOrderCard(frame, title);
  if (refreshedCard && (await withProbeTimeout(refreshedCard.getByRole('button', { name: /^confirm delivery$/i }).isVisible(), false, 1_000))) {
    throw new Error(`Buyer order "${title}" still showed "Confirm delivery" after reaching Delivered/Completed.`);
  }
}

export async function ordersExcerpt(page: Page): Promise<string> {
  return diagnosticShopExcerpt(page, 300);
}
