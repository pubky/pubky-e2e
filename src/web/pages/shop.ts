import type { FrameLocator, Page } from 'playwright-core';
import { copyPubkyAuthLink } from './auth-link';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export function shopFrame(page: Page): FrameLocator {
  return page.frameLocator('iframe[src*="/shop-embed"]');
}

export async function openShopPath(page: Page, baseUrl: string, shopPath: string): Promise<FrameLocator> {
  const url = new URL(shopPath.startsWith('/') ? shopPath : `/${shopPath}`, baseUrl);
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  const frame = shopFrame(page);
  await frame.locator('body').waitFor({ state: 'visible', timeout: 90_000 });
  return frame;
}

async function shopDocument(page: Page) {
  const frame = page.frames().find((item) => item.url().includes('/shop-embed'));
  if (!frame) throw new Error('The shop iframe did not load.');
  return frame;
}

/** Copies a pubkyauth URL from the shop iframe, including a nested Paykit setup frame. */
export async function copyShopAuthLink(page: Page): Promise<string> {
  const frames = page.frames().filter((frame) => frame !== page.mainFrame());
  for (const frame of frames) {
    const href = await frame
      .locator('a[href^="pubkyauth:"]')
      .first()
      .getAttribute('href')
      .catch(() => null);
    if (href?.startsWith('pubkyauth:')) return href;
  }
  const shop = await shopDocument(page);
  return copyPubkyAuthLink(page, shop);
}

export async function enableShopReceiving(page: Page): Promise<'already' | 'needs-approval'> {
  const frame = shopFrame(page);
  const connected = frame.getByText('Wallet connected', { exact: false });
  if (await connected.isVisible().catch(() => false)) return 'already';

  const selling = frame.getByRole('button', { name: /enable selling/i });
  if (await selling.isVisible().catch(() => false)) {
    await selling.click();
    const authorize = frame.getByRole('button', { name: /authorize with bitkit/i });
    if (await authorize.isVisible().catch(() => false)) await authorize.click();
    return 'needs-approval';
  }

  const connect = frame.locator('[data-testid="get-paid-connect-bitkit"]');
  if (await connect.isVisible().catch(() => false)) {
    await connect.click();
    const authorize = frame.getByRole('button', { name: /authorize with bitkit/i });
    if (await authorize.isVisible().catch(() => false)) await authorize.click();
    return 'needs-approval';
  }

  if (await frame.locator('[data-testid="payment-method-status-bitcoin"]').isVisible().catch(() => false)) {
    return 'already';
  }
  throw new Error('Shop did not offer Bitkit setup and did not show a connected wallet.');
}

/** 1500 sats, authored as BTC with 8 decimal places. */
export const LISTING_PRICE_BTC = '0.000015';

export async function publishListing(page: Page, title: string): Promise<void> {
  const frame = shopFrame(page);
  await frame.locator('[name="title"]').fill(title);
  await frame.locator('[name="description"]').fill('Regtest listing created by pubky-e2e.');
  await frame.locator('input[type="file"]').first().setInputFiles({
    name: 'e2e.png',
    mimeType: 'image/png',
    buffer: ONE_PIXEL_PNG,
  });

  const category = frame.locator('#categoryId');
  if (await category.isVisible().catch(() => false)) {
    await category.click();
    await frame.getByRole('option').first().click();
  }

  const digital = frame.getByRole('checkbox', { name: /digital/i });
  if (await digital.isVisible().catch(() => false)) {
    await digital.check().catch(() => undefined);
  }

  const price = frame.locator('[name="price"]');
  await price.fill(LISTING_PRICE_BTC);
  const publish = frame.getByRole('button', { name: /publish listing/i });
  const blocked = frame.locator('#listing-publish-guard');
  if (await publish.isDisabled()) {
    const reason = (await blocked.innerText().catch(() => 'Publish stayed disabled.')).replace(/\s+/g, ' ').trim();
    throw new Error(`Listing publish is blocked: ${reason}`);
  }
  await publish.click();
}
