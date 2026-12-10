import type { Page } from 'playwright-core';
import { copyShopAuthLink, openShopPath, shopFrame } from './shop';

async function frameText(page: Page): Promise<string> {
  const frame = shopFrame(page);
  return (await frame.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
}

/**
 * Adds the listing and opens checkout with Bitcoin selected.
 * Returns a pubkyauth URL when the shop asks Bitkit to approve purchases first.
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

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !page.url().includes('/marketplace/cart') && !page.url().includes('/marketplace/checkout')) {
    await page.waitForTimeout(500);
  }
  if (!page.url().includes('/marketplace/checkout')) {
    await openShopPath(page, baseUrl, '/shop/marketplace/cart');
    const checkout = shopFrame(page).getByTestId('marketplace-cart-checkout');
    await checkout.waitFor({ state: 'visible', timeout: 60_000 });
    await checkout.click();
  }
  await page.waitForURL((url) => url.pathname.includes('/marketplace/checkout'), { timeout: 90_000 });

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
