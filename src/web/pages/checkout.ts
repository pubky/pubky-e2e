import type { FrameLocator, Locator, Page } from 'playwright-core';
import { tryReadShopAuthLinkFromFrames } from './auth-link';
import { copyShopAuthLink, openShopPath, shopFrame } from './shop';

async function frameText(page: Page): Promise<string> {
  const frame = shopFrame(page);
  return (await frame.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
}

function shopShows(page: Page, fragment: string): boolean {
  if (page.url().includes(fragment)) return true;
  return page.frames().some((frame) => frame.url().includes(fragment));
}

/** The section-nav badge is absent when the cart is empty. */
async function cartBadgeCount(page: Page): Promise<number> {
  const badge = shopFrame(page).getByTestId('marketplace-section-nav-cart-badge');
  if (!(await badge.isVisible().catch(() => false))) return 0;
  const text = (await badge.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
  const count = Number.parseInt(text, 10);
  return Number.isFinite(count) ? count : 0;
}

/**
 * Buy adds the variant and stays on the listing. The shop raises the cart badge.
 * A purchase session that is not approved yet opens a Bitkit dialog instead, and
 * that dialog is the only reason this waits longer.
 */
async function outcomeAfterBuy(page: Page, beforeCount: number): Promise<string | undefined> {
  const started = Date.now();
  let deadline = started + 10_000;
  let choseBitkit = false;
  while (Date.now() < deadline) {
    if ((await cartBadgeCount(page)) === beforeCount + 1) return undefined;
    if (shopShows(page, '/marketplace/checkout')) return undefined;
    for (const frame of page.frames()) {
      const text = await frame.locator('body').innerText().catch(() => '');
      if (/enable purchases|approve purchases|waiting for approval|copy link/i.test(text)) {
        deadline = Math.max(deadline, started + 45_000);
      }
      const bitkit = frame.getByRole('button', { name: /^bitkit$/i });
      if (!choseBitkit && (await bitkit.isVisible().catch(() => false))) {
        await bitkit.click();
        choseBitkit = true;
        deadline = Math.max(deadline, started + 45_000);
        await page.waitForTimeout(400);
      }
    }
    const link = await tryReadShopAuthLinkFromFrames(page);
    if (link) return link;
    await page.waitForTimeout(250);
  }
  const excerpt = (await frameText(page)).slice(0, 300);
  throw new Error(`Buy did not increment the cart badge from ${beforeCount} to ${beforeCount + 1}. Page said: ${excerpt}`);
}

export type ListingCartAdd = {
  /** Present when Buy opened the purchase-approval dialog instead of adding yet. */
  approvalLink?: string;
  cartCountBefore: number;
};

/**
 * Clicks Buy once. The listing handler adds the item to the cart and does not
 * navigate. Returns a pubkyauth URL when the shop asks Bitkit to approve purchases first.
 */
export async function clickBuyOnce(page: Page, baseUrl: string, listingPath: string): Promise<ListingCartAdd> {
  await openShopPath(page, baseUrl, listingPath);
  const frame = shopFrame(page);
  const buy = frame.getByRole('button', { name: /^buy$/i });
  await buy.waitFor({ state: 'visible', timeout: 60_000 });
  if (await buy.isDisabled()) {
    const excerpt = (await frameText(page)).slice(0, 300);
    throw new Error(`Buy stayed disabled. Page said: ${excerpt}`);
  }
  const cartCountBefore = await cartBadgeCount(page);
  await buy.click();
  const approvalLink = await outcomeAfterBuy(page, cartCountBefore);
  return { approvalLink, cartCountBefore };
}

/** After Bitkit approves the purchase session, the stored Buy click adds the item. */
export async function waitForListingInCart(page: Page, cartCountBefore: number): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if ((await cartBadgeCount(page)) === cartCountBefore + 1) return;
    if (shopShows(page, '/marketplace/cart') || shopShows(page, '/marketplace/checkout')) return;
    await page.waitForTimeout(250);
  }
  const excerpt = (await frameText(page)).slice(0, 300);
  throw new Error(
    `The cart badge did not increment from ${cartCountBefore} to ${cartCountBefore + 1} after purchase approval. Page said: ${excerpt}`,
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
    const excerpt = (await frameText(page)).slice(0, 300);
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
    const count = await buttons.count();
    let staleIndex = -1;
    let staleName = '';
    for (let index = 0; index < count; index += 1) {
      const label = (await buttons.nth(index).getAttribute('aria-label').catch(() => '')) ?? '';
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
  const lines = await frame.getByRole('button', { name: expected, exact: true }).count();
  if (lines !== 1) {
    const excerpt = (await frameText(page)).slice(0, 300);
    throw new Error(`Cart has ${lines} lines for this listing. Expected one. Page said: ${excerpt}`);
  }
  const decrease = frame.getByRole('button', { name: `Decrease ${title} quantity`, exact: true });
  const explicitQuantity = frame.getByTestId('cart-item-quantity');
  if (await decrease.isVisible().catch(() => false)) {
    const quantityText = decrease.locator('xpath=following-sibling::*[1]');
    let quantity = Number.parseInt((await quantityText.innerText().catch(() => '')).trim(), 10);
    const maxClicks = 20;
    for (let attempt = 0; attempt < maxClicks && quantity > 1; attempt += 1) {
      const previous = quantity;
      console.log(`buyer: this listing was in the cart with quantity ${quantity}. Reducing it to 1.`);
      await decrease.click();
      await page.waitForTimeout(300);
      quantity = Number.parseInt((await quantityText.innerText().catch(() => '')).trim(), 10);
      if (!Number.isFinite(quantity) || quantity >= previous) {
        throw new Error(`Cart quantity for ${title} did not decrease from ${previous} after clicking Decrease.`);
      }
    }
    if (quantity !== 1) {
      throw new Error(`Cart quantity for this listing is ${Number.isFinite(quantity) ? quantity : 'unreadable'}. Expected 1.`);
    }
  } else if (await explicitQuantity.first().isVisible().catch(() => false)) {
    const quantity = Number.parseInt((await explicitQuantity.first().innerText().catch(() => '')).trim(), 10);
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
};

/** Clicks the cart's checkout control, verifies the summary, selects Bitcoin, and clicks Pay. */
export async function payFromCart(page: Page, options?: PayFromCartOptions): Promise<string | undefined> {
  if (!shopShows(page, '/marketplace/checkout')) {
    const frame = shopFrame(page);
    const checkout = frame.getByTestId('marketplace-cart-checkout');
    const count = await checkout.count();
    let clicked = false;
    for (let index = 0; index < count; index += 1) {
      const button = checkout.nth(index);
      if (!(await button.isVisible().catch(() => false))) continue;
      if (!(await button.isEnabled().catch(() => false))) continue;
      await button.click();
      clicked = true;
      break;
    }
    if (!clicked) {
      const excerpt = (await frameText(page)).slice(0, 300);
      throw new Error(`Cart has no checkout button. Page said: ${excerpt}`);
    }
  }
  const checkoutDeadline = Date.now() + 30_000;
  while (Date.now() < checkoutDeadline && !shopShows(page, '/marketplace/checkout')) {
    await page.waitForTimeout(250);
  }
  if (!shopShows(page, '/marketplace/checkout')) {
    const excerpt = (await frameText(page)).slice(0, 300);
    throw new Error(`Checkout did not open. Page said: ${excerpt}`);
  }

  const checkoutFrame = shopFrame(page);
  const paykit = checkoutFrame.getByTestId('marketplace-checkout-method-paykit');
  await paykit.waitFor({ state: 'visible', timeout: 30_000 });
  await paykit.click();

  const connect = checkoutFrame.getByTestId('marketplace-checkout-bitkit-connect');
  if (await connect.isVisible().catch(() => false)) {
    await connect.click();
    return copyShopAuthLink(page);
  }

  const pay = checkoutFrame.getByTestId('marketplace-checkout-pay');
  await pay.waitFor({ state: 'visible', timeout: 60_000 });
  const ready = Date.now() + 20_000;
  while (Date.now() < ready && (await pay.isDisabled())) {
    if (await connect.isVisible().catch(() => false)) {
      await connect.click();
      return copyShopAuthLink(page);
    }
    await page.waitForTimeout(500);
  }
  if (await pay.isDisabled()) {
    const reason = (await checkoutFrame.locator('#checkout-pay-reason').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    const excerpt = (await frameText(page)).slice(0, 300);
    throw new Error(`Checkout pay stayed disabled. ${reason || excerpt}`);
  }
  if (options?.title || options?.expectedSats !== undefined) {
    const summaryText = await frameText(page);
    if (options.title && !summaryText.includes(options.title)) {
      throw new Error(`Checkout summary did not show listing "${options.title}". Page said: ${summaryText.slice(0, 300)}`);
    }
    if (options.expectedSats !== undefined) {
      const compact = summaryText.replace(/(?<=\d)[\s,]+(?=\d)/g, '');
      if (!new RegExp(`(?:^|\\D)${options.expectedSats}(?:\\D|$)`).test(compact)) {
        throw new Error(`Checkout summary did not show ${options.expectedSats} sats. Page said: ${summaryText.slice(0, 300)}`);
      }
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
  if ((await byTestId.count().catch(() => 0)) > 0) {
    return byTestId.first();
  }
  const byScrollCard = frame.locator('[class*="scroll-mt-24"]').filter({ hasText: title });
  const scrollCount = await byScrollCard.count().catch(() => 0);
  if (scrollCount > 0) {
    const candidate = byScrollCard.first();
    const nestedCards = await candidate.locator('[data-testid="order-card"]').count().catch(() => 0);
    if (nestedCards === 0) return candidate;
  }
  const titleMatch = frame.getByText(title, { exact: false }).first();
  if ((await titleMatch.count().catch(() => 0)) > 0) {
    const ancestor = titleMatch.locator('xpath=ancestor::*[contains(@class,"scroll-mt-24") or self::article or self::li][1]');
    if ((await ancestor.count().catch(() => 0)) > 0) {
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
    const excerpt = (card ? await card.innerText().catch(() => '') : await frameText(page)).replace(/\s+/g, ' ').trim().slice(0, 300);
    throw new Error(`Reveal text button did not appear inside order card for ${title}. Order said: ${excerpt}`);
  }
  await revealButton.click();
  // Scope strictly to this order card — never fall back to an unrelated order card in the frame.
  const scopedText = card.getByTestId('order-digital-text').first();
  await scopedText.waitFor({ state: 'visible', timeout: 30_000 });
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
      const statusBadge = card.locator('[data-testid="order-status-badge"]').first();
      if ((await statusBadge.count().catch(() => 0)) > 0) {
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
  return (await frameText(page)).slice(0, 300);
}
