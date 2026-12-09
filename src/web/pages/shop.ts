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

async function shopVisibleText(page: Page): Promise<string> {
  const parts = await Promise.all(page.frames().map((frame) => frame.locator('body').innerText().catch(() => '')));
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function bitcoinIsConnected(text: string): boolean {
  return /\bbitcoin\b/i.test(text) && /\bconnected\b/i.test(text);
}

async function clientRegion(page: Page): Promise<string> {
  try {
    const url = new URL('/shop-embed/api/marketplace/client-region', page.url());
    const response = await page.request.get(url.href, { timeout: 20_000 });
    if (!response.ok()) return `HTTP ${response.status()}`;
    const body = (await response.json()) as { country?: unknown };
    return typeof body.country === 'string' && body.country ? body.country : 'unknown';
  } catch {
    return 'unreadable';
  }
}

export async function enableShopReceiving(page: Page): Promise<'already' | 'needs-approval'> {
  const frame = shopFrame(page);
  const held = frame.getByText(/selling isn't available/i);
  const connected = frame.getByText('Wallet connected', { exact: false });
  const connectedBadge = frame.getByText(/^connected$/i);
  const selling = frame.getByRole('button', { name: /enable selling/i });
  const connect = frame.locator('[data-testid="get-paid-connect-bitkit"]');
  const bitcoin = frame.locator('[data-testid="payment-method-status-bitcoin"]');
  const ready = held.or(connected).or(connectedBadge).or(selling).or(connect).or(bitcoin);
  try {
    await ready.first().waitFor({ state: 'visible', timeout: 60_000 });
  } catch {
    const country = await clientRegion(page);
    const snippet = (await frame.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 240);
    throw new Error(`Shop settings did not offer Bitkit setup. Edge country ${country}. Visible text: ${snippet}`);
  }

  if (await held.first().isVisible().catch(() => false)) {
    const line = (await held.first().innerText().catch(() => 'Selling is held.')).replace(/\s+/g, ' ').trim();
    const country = await clientRegion(page);
    throw new Error(
      `Shop held selling: ${line} The staging edge reported country ${country}. listing.register is refused for that seller IP, and a client region header does not change the country.`,
    );
  }

  if (await connected.isVisible().catch(() => false)) return 'already';
  if (await bitcoin.isVisible().catch(() => false)) {
    const label = (await bitcoin.innerText().catch(() => '')).toLowerCase();
    if (label.includes('connected')) return 'already';
  }
  if (await connectedBadge.first().isVisible().catch(() => false)) return 'already';
  const visible = await shopVisibleText(page);
  if (bitcoinIsConnected(visible)) {
    console.log('Shop Bitcoin method is already connected.');
    return 'already';
  }
  console.log(`Shop settings excerpt: ${visible.slice(0, 300)}`);

  if (await selling.isVisible().catch(() => false)) {
    await selling.click();
    const authorize = frame.getByRole('button', { name: /authorize with bitkit/i });
    if (await authorize.isVisible().catch(() => false)) await authorize.click();
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      if (bitcoinIsConnected(await shopVisibleText(page))) {
        console.log('Shop Bitcoin method connected after Enable selling.');
        return 'already';
      }
      const copy = frame.locator('button[aria-label="Copy authorization link"], button[aria-label="Copy authentication link"]');
      if (await copy.first().isVisible().catch(() => false)) return 'needs-approval';
      await page.waitForTimeout(500);
    }
    const after = await shopVisibleText(page);
    if (bitcoinIsConnected(after)) return 'already';
    console.log(`Shop settings after Enable selling: ${after.slice(0, 300)}`);
    return 'needs-approval';
  }

  if (await connect.isVisible().catch(() => false)) {
    await connect.click();
    const authorize = frame.getByRole('button', { name: /authorize with bitkit/i });
    if (await authorize.isVisible().catch(() => false)) await authorize.click();
    return 'needs-approval';
  }

  throw new Error('Shop did not offer Bitkit setup and did not show a connected wallet.');
}

/** 1500 sats, authored as BTC with 8 decimal places. */
export const LISTING_PRICE_BTC = '0.000015';

export async function publishListing(page: Page, title: string): Promise<void> {
  const frame = shopFrame(page);
  await frame.locator('input[name="title"]').fill(title);
  await frame.locator('textarea[name="description"]').fill('Regtest listing created by pubky-e2e.');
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
