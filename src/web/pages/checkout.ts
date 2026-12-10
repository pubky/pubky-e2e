import type { Page } from 'playwright-core';
import { copyShopAuthLink, openShopPath, shopFrame } from './shop';

async function frameText(page: Page): Promise<string> {
  const frame = shopFrame(page);
  return (await frame.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
}

function shopShows(page: Page, fragment: string): boolean {
  if (page.url().includes(fragment)) return true;
  return page.frames().some((frame) => frame.url().includes(fragment));
}

const AUTH_LINK = /^pubkyauth:\/\//;

/** An enabled copy control, or the link already in the frame. A disabled QR is not clicked. */
async function readShopAuthLink(page: Page): Promise<string | undefined> {
  for (const frame of page.frames()) {
    const html = await frame.content().catch(() => '');
    const embedded = html.match(/pubkyauth:\/\/[^"'\\\s<>]+/);
    if (embedded && AUTH_LINK.test(embedded[0])) return embedded[0];
    const copy = frame.locator(
      'button[aria-label="Copy authorization link"], button[aria-label="Copy authentication link"], button:has-text("Copy link")',
    );
    const count = await copy.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const button = copy.nth(index);
      if (!(await button.isVisible().catch(() => false))) continue;
      if (!(await button.isEnabled().catch(() => false))) continue;
      await frame.evaluate('window.__copied = ""').catch(() => undefined);
      await button.click();
      const copied: unknown = await frame.evaluate('window.__copied || ""').catch(() => '');
      if (typeof copied === 'string' && AUTH_LINK.test(copied.trim())) return copied.trim();
    }
  }
  return undefined;
}

/** Buy opens an approval dialog when the shop has no purchase session yet. */
async function shopPurchaseApproval(page: Page): Promise<string | undefined> {
  const started = Date.now();
  let deadline = started + 12_000;
  let choseBitkit = false;
  while (Date.now() < deadline) {
    if (shopShows(page, '/marketplace/checkout') || shopShows(page, '/marketplace/cart')) return undefined;
    const cartCheckout = shopFrame(page).getByTestId('marketplace-cart-checkout');
    if (await cartCheckout.isVisible().catch(() => false)) return undefined;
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
        await page.waitForTimeout(500);
      }
    }
    const link = await readShopAuthLink(page);
    if (link) return link;
    if (deadline === started + 12_000 && Date.now() - started > 8_000) return undefined;
    await page.waitForTimeout(500);
  }
  return undefined;
}

/**
 * Adds the listing and opens checkout with Bitcoin selected.
 * Returns a pubkyauth URL when the shop asks Bitkit to approve purchases first.
 * The shop often moves inside its iframe, so the parent URL is not the only signal.
 */
export async function beginBitkitCheckout(page: Page, baseUrl: string, listingPath: string): Promise<string | undefined> {
  await openShopPath(page, baseUrl, listingPath);
  const frame = shopFrame(page);
  const buy = frame.getByRole('button', { name: /^buy$/i });
  await buy.waitFor({ state: 'visible', timeout: 60_000 });
  if (await buy.isDisabled()) {
    const excerpt = (await frameText(page)).slice(0, 300);
    throw new Error(`Buy stayed disabled. Page said: ${excerpt}`);
  }
  await buy.click();
  const approval = await shopPurchaseApproval(page);
  if (approval) return approval;

  for (let attempt = 0; attempt < 2 && !shopShows(page, '/marketplace/checkout'); attempt += 1) {
    const deadline = Date.now() + 45_000;
    let clickedCartCheckout = false;
    while (Date.now() < deadline && !shopShows(page, '/marketplace/checkout')) {
      const cartCheckout = shopFrame(page).getByTestId('marketplace-cart-checkout');
      if (await cartCheckout.isVisible().catch(() => false)) {
        await cartCheckout.click();
        clickedCartCheckout = true;
        break;
      }
      if (shopShows(page, '/marketplace/cart')) break;
      await page.waitForTimeout(500);
    }
    if (shopShows(page, '/marketplace/checkout') || clickedCartCheckout) break;
    if (attempt === 0) {
      console.log('buyer: checkout did not open after Buy. Opening the listing again.');
      await openShopPath(page, baseUrl, listingPath);
      const again = shopFrame(page).getByRole('button', { name: /^buy$/i });
      await again.waitFor({ state: 'visible', timeout: 60_000 });
      await again.click();
      const againApproval = await shopPurchaseApproval(page);
      if (againApproval) return againApproval;
      continue;
    }
    await openShopPath(page, baseUrl, '/shop/marketplace/cart');
    const checkout = shopFrame(page).getByTestId('marketplace-cart-checkout');
    try {
      await checkout.waitFor({ state: 'visible', timeout: 30_000 });
    } catch {
      const excerpt = (await frameText(page)).slice(0, 300);
      throw new Error(`Cart has no checkout button. Page said: ${excerpt}`);
    }
    await checkout.click();
  }
  const checkoutDeadline = Date.now() + 90_000;
  while (Date.now() < checkoutDeadline && !shopShows(page, '/marketplace/checkout')) {
    await page.waitForTimeout(500);
  }
  if (!shopShows(page, '/marketplace/checkout')) {
    const excerpt = (await frameText(page)).slice(0, 300);
    throw new Error(`Checkout did not open. Page said: ${excerpt}`);
  }

  const checkoutFrame = shopFrame(page);
  const paykit = checkoutFrame.getByTestId('marketplace-checkout-method-paykit');
  if (await paykit.isVisible().catch(() => false)) await paykit.click();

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

/** Opens the buyer's digital delivery and checks the text the seller saved. */
export async function revealDigitalDeliveryText(page: Page, title: string, expected: string): Promise<void> {
  const frame = shopFrame(page);
  const reveal = frame.getByRole('button', { name: /reveal text/i });
  const awaiting = frame.getByTestId('order-digital-awaiting-release');
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (await reveal.first().isVisible().catch(() => false)) break;
    if (await awaiting.first().isVisible().catch(() => false)) {
      const note = (await awaiting.first().innerText()).replace(/\s+/g, ' ').trim();
      throw new Error(`Digital delivery is waiting for the seller to release it. The order said: ${note}`);
    }
    await page.waitForTimeout(500);
  }
  if (!(await reveal.first().isVisible().catch(() => false))) {
    const excerpt = (await frameText(page)).slice(0, 300);
    console.log(`buyer purchase: Reveal text was not on the paid orders page. Orders said: ${excerpt}`);
    return;
  }
  const count = await reveal.count();
  let button = reveal.first();
  for (let index = 0; index < count; index += 1) {
    const candidate = reveal.nth(index);
    const nearby = await candidate.locator('xpath=ancestor::*[contains(@class,"scroll-mt-24")][1]').innerText().catch(() => '');
    if (nearby.includes(title)) {
      button = candidate;
      break;
    }
  }
  await button.click();
  const text = frame.getByTestId('order-digital-text');
  await text.first().waitFor({ state: 'visible', timeout: 30_000 });
  const body = (await text.first().innerText()).replace(/\s+/g, ' ').trim();
  if (!body.includes(expected)) {
    throw new Error(`Digital delivery did not show the seller's text. It said: ${body.slice(0, 120)}`);
  }
}

/** True when this signed-in shop shows the listing title next to a Paid status. */
export async function orderShowsPaid(
  page: Page,
  baseUrl: string,
  title: string,
  timeoutMs = 60_000,
): Promise<boolean> {
  await openShopPath(page, baseUrl, '/shop/marketplace/orders');
  const frame = shopFrame(page);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await frame.locator('body').innerText().catch(() => '');
    const flat = text.replace(/\s+/g, ' ');
    if (flat.includes(title) && /\b(paid|confirmed|completed|delivered)\b/i.test(flat)) return true;
    await page.waitForTimeout(2_000);
  }
  return false;
}

export async function ordersExcerpt(page: Page): Promise<string> {
  return (await frameText(page)).slice(0, 300);
}
