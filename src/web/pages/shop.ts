import fs from 'node:fs';
import type { FrameLocator, Page } from 'playwright-core';
import { logStepWarn } from '../../lib/videos';
import { diagnosticAllFramesExcerpt, diagnosticShopExcerpt } from '../diagnostics';
import { copyShopAuthLinkFromFrames, firstPubkyAuthHref, liveFrames, withProbeTimeout } from './auth-link';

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
  await page.locator('iframe[src*="/shop-embed"]').waitFor({ state: 'visible', timeout: 90_000 });
  const frame = shopFrame(page);
  const ready = frame
    .getByTestId('marketplace-section-nav')
    .or(frame.getByRole('main'))
    .or(frame.getByRole('heading').first());
  await ready.first().waitFor({ state: 'visible', timeout: 90_000 });
  return frame;
}

/** Copies a pubkyauth URL from the shop iframe, including a nested Paykit setup frame. */
export async function copyShopAuthLink(page: Page): Promise<string> {
  return copyShopAuthLinkFromFrames(page);
}

async function frameHasApprovalLink(page: Page): Promise<boolean> {
  for (const frame of liveFrames(page)) {
    const href = await firstPubkyAuthHref(frame);
    if (href?.startsWith('pubkyauth:')) return true;
    const button = frame.locator(
      'button[aria-label="Copy authentication link"], button[aria-label="Copy authorization link"]',
    );
    if ((await withProbeTimeout(button.count(), 0, 500)) > 0) return true;
  }
  return false;
}

export async function bitcoinReceivingStatus(page: Page): Promise<string> {
  const bitcoin = shopFrame(page).locator('[data-testid="payment-method-status-bitcoin"]');
  if (!(await withProbeTimeout(bitcoin.isVisible(), false, 500))) return '';
  return (await withProbeTimeout(bitcoin.innerText({ timeout: 1_000 }), '')).replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Exact match for the connected status pill; rejects "disconnected", "not connected", etc. */
export function isBitcoinConnected(status: string): boolean {
  return status.trim().toLowerCase() === 'connected';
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
  const selling = frame.getByRole('button', { name: /enable selling/i });
  const connect = frame.locator('[data-testid="get-paid-connect-bitkit"]');
  const bitcoin = frame.locator('[data-testid="payment-method-status-bitcoin"]');
  const ready = held.or(selling).or(connect).or(bitcoin);
  try {
    await ready.first().waitFor({ state: 'visible', timeout: 60_000 });
  } catch {
    const country = await clientRegion(page);
    const snippet = await diagnosticShopExcerpt(page, 240);
    throw new Error(`Shop settings did not offer Bitkit setup. Edge country ${country}. Visible text: ${snippet}`);
  }

  if ((await held.count().catch(() => 0)) > 0) {
    const texts = await held.allInnerTexts().catch(() => ['Selling is held.']);
    const line = (texts[0] ?? 'Selling is held.').replace(/\s+/g, ' ').trim();
    const country = await clientRegion(page);
    throw new Error(
      `Shop held selling: ${line} The staging edge reported country ${country}. listing.register is refused for that seller IP, and a client region header does not change the country.`,
    );
  }

  const status = await bitcoinReceivingStatus(page);
  if (isBitcoinConnected(status)) {
    console.log('Shop Bitcoin method is already connected.');
    return 'already';
  }
  const visible = await diagnosticAllFramesExcerpt(page, 300);
  console.log(`Shop settings excerpt: ${visible}`);

  if (await selling.isVisible().catch(() => false)) {
    await selling.click();
    const authorize = frame.getByRole('button', { name: /authorize with bitkit/i });
    const enableWaitStartedAt = Date.now();
    const deadline = enableWaitStartedAt + 120_000;
    let openedConnect = false;
    let clickedAuthorize = false;
    let needsAttentionSinceMs: number | undefined;
    while (Date.now() < deadline) {
      const currentStatus = await bitcoinReceivingStatus(page);
      if (isBitcoinConnected(currentStatus)) {
        const waitMs = Date.now() - enableWaitStartedAt;
        if (needsAttentionSinceMs !== undefined || waitMs > 30_000) {
          const needsSec =
            needsAttentionSinceMs !== undefined ? Math.max(1, Math.ceil((Date.now() - needsAttentionSinceMs) / 1000)) : 0;
          const detail =
            needsAttentionSinceMs !== undefined
              ? `Bitcoin connected after ${Math.ceil(waitMs / 1000)}s (payment-method-status-bitcoin showed "Needs attention" for ${needsSec}s).`
              : `Bitcoin connected after ${Math.ceil(waitMs / 1000)}s (limit 120s).`;
          logStepWarn('seller: connect receiving wait', waitMs, detail);
        }
        console.log('Shop Bitcoin method connected after Enable selling.');
        return 'already';
      }
      if (/needs attention/i.test(currentStatus) && needsAttentionSinceMs === undefined) {
        needsAttentionSinceMs = Date.now();
        console.log('Shop Bitcoin payment-method-status-bitcoin showed "Needs attention"; waiting up to 120s.');
      }
      if (await frameHasApprovalLink(page)) return 'needs-approval';
      if (
        !clickedAuthorize &&
        (await authorize.isVisible().catch(() => false)) &&
        (await authorize.isEnabled().catch(() => false))
      ) {
        await authorize.click();
        clickedAuthorize = true;
      }
      const connectByName = frame.getByRole('button', { name: /^(connect|reconnect) bitkit$/i });
      if (
        !openedConnect &&
        (await connectByName.isVisible().catch(() => false)) &&
        (await connectByName.isEnabled().catch(() => false))
      ) {
        await connectByName.click();
        openedConnect = true;
        console.log('Shop asked to connect Bitkit before Bitcoin can be received.');
      }
      const connectBitkit = frame.locator('[data-testid="get-paid-connect-bitkit"]');
      if (
        !openedConnect &&
        (await connectBitkit.isVisible().catch(() => false)) &&
        (await connectBitkit.isEnabled().catch(() => false))
      ) {
        await connectBitkit.click();
        openedConnect = true;
        console.log('Shop asked to connect Bitkit before Bitcoin can be received.');
      }
      await page.waitForTimeout(500);
    }
    const finalStatus = await bitcoinReceivingStatus(page);
    if (isBitcoinConnected(finalStatus)) return 'already';
    if (await frameHasApprovalLink(page)) return 'needs-approval';
    const after = await diagnosticAllFramesExcerpt(page, 1200);
    console.log(`Shop settings after Enable selling: ${after}`);
    if (/needs attention/i.test(finalStatus)) {
      const waitSec = Math.ceil((Date.now() - enableWaitStartedAt) / 1000);
      const needsSec =
        needsAttentionSinceMs !== undefined ? Math.max(1, Math.ceil((Date.now() - needsAttentionSinceMs) / 1000)) : waitSec;
      const summary = process.env.GITHUB_STEP_SUMMARY;
      if (summary) {
        fs.appendFileSync(
          summary,
          `- Paykit/Bitkit evidence: Shop Bitcoin payment-method status (\`payment-method-status-bitcoin\`) remained "Needs attention" for ${needsSec}s (${waitSec}s after Enable selling) with no connect button or Bitkit approval link.\n`,
        );
      }
      throw new Error(
        `Shop Bitcoin payment method (\`payment-method-status-bitcoin\`) remained "Needs attention" for ${needsSec}s (${waitSec}s after Enable selling) with no connect button or Bitkit approval link.`,
      );
    }
    throw new Error('Shop did not connect Bitcoin and did not show a Bitkit approval link.');
  }

  if (await connect.isVisible().catch(() => false)) {
    await connect.click();
    console.log('Shop asked to connect Bitkit before Bitcoin can be received.');
    const authorize = frame.getByRole('button', { name: /authorize with bitkit/i });
    if (await authorize.isVisible().catch(() => false)) await authorize.click();
    return 'needs-approval';
  }

  throw new Error('Shop did not offer Bitkit setup and did not show a connected wallet.');
}

/**
 * 1500 sats. Bitcoin prices are typed as whole base units (one unit is one satoshi),
 * not as a BTC decimal.
 */
export const LISTING_PRICE_SATS = '1500';

/** Flat shipping fee in whole satoshis for physical listing tests (1500 + 250 = 1750 sats total). */
export const PHYSICAL_SHIPPING_SATS = '250';

export type ListingImageInput =
  | { path: string }
  | { name: string; mimeType: string; buffer: Buffer };

export type PhysicalShippingConfig = {
  label: string;
  priceSats: string;
  minDays: string;
  maxDays: string;
  weightGrams: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
};

export type PublishListingOptions = {
  description?: string;
  image?: ListingImageInput;
  priceSats?: string;
  countryCode?: string;
  quantity?: string;
  delivery?: 'digital' | { kind: 'physical'; shipping: PhysicalShippingConfig };
};

export type DeliveryKeyCardSignals = {
  loadFailed: boolean;
  hasFingerprint: boolean;
  canCreate: boolean;
  canPublish: boolean;
  canRotate: boolean;
  publishedElsewhere: boolean;
};

export type DeliveryKeyCardState =
  | 'load-failed'
  | 'already-configured'
  | 'needs-publish'
  | 'needs-create-first-time'
  | 'needs-create-replace-remote'
  | 'unknown';

export type DeliveryKeyOutcome =
  | 'already-configured'
  | 'published-existing-local'
  | 'created'
  | 'replaced-for-device';

/**
 * Classifies the Seller Shipping Settings "Delivery privacy" card from its visible
 * unique controls. Pure so unit tests can lock down every first-time and idempotent branch.
 */
export function classifyDeliveryKeyCardState(signals: DeliveryKeyCardSignals): DeliveryKeyCardState {
  if (signals.loadFailed) return 'load-failed';
  if (signals.hasFingerprint && signals.canRotate && !signals.canPublish) return 'already-configured';
  if (signals.hasFingerprint && signals.canPublish) return 'needs-publish';
  if (signals.canCreate && signals.publishedElsewhere) return 'needs-create-replace-remote';
  if (signals.canCreate) return 'needs-create-first-time';
  return 'unknown';
}

/**
 * Ensures the seller has a published delivery encryption key held on THIS browser device
 * so buyers can encrypt shipping addresses and the seller can decrypt the packing slip.
 *
 * Idempotent: handles first-time creation, local-unpublished keys, keys published from
 * another device/browser context, and already-configured keys without logging any key
 * material or fingerprint.
 */
export async function ensureSellerDeliveryKey(page: Page, baseUrl: string): Promise<DeliveryKeyOutcome> {
  const frame = await openShopPath(page, baseUrl, '/shop/marketplace/settings/shipping');
  const heading = frame.getByRole('heading', { level: 2, name: /^delivery privacy$/i });
  await heading.waitFor({ state: 'visible', timeout: 60_000 });

  const loadError = frame.getByText(/could not read your delivery key status/i);
  const fingerprint = frame.getByTestId('delivery-key-fingerprint');
  const createButton = frame.getByRole('button', { name: /^create delivery key$/i });
  const publishButton = frame.getByRole('button', { name: /^publish key$/i });
  const rotateButton = frame.getByRole('button', { name: /^rotate key$/i });
  const remoteNotice = frame.getByText(
    /a delivery key is published for your pubky, but this device does not hold it/i,
  );

  // DeliveryPrivacyCard disables the primary button while status === null; wait until
  // either an explicit load error appears or a button becomes enabled so we never read
  // the initial loading skeleton as first-time state.
  const settleDeadline = Date.now() + 60_000;
  let state: DeliveryKeyCardState = 'unknown';
  while (Date.now() < settleDeadline) {
    const loadFailed = await withProbeTimeout(loadError.isVisible(), false, 500);
    const hasFingerprint = await withProbeTimeout(fingerprint.isVisible(), false, 500);
    const canCreate =
      (await withProbeTimeout(createButton.isVisible(), false, 500)) &&
      (await withProbeTimeout(createButton.isEnabled(), false, 500));
    const canPublish =
      (await withProbeTimeout(publishButton.isVisible(), false, 500)) &&
      (await withProbeTimeout(publishButton.isEnabled(), false, 500));
    const canRotate =
      (await withProbeTimeout(rotateButton.isVisible(), false, 500)) &&
      (await withProbeTimeout(rotateButton.isEnabled(), false, 500));
    const publishedElsewhere = await withProbeTimeout(remoteNotice.isVisible(), false, 500);

    state = classifyDeliveryKeyCardState({
      loadFailed,
      hasFingerprint,
      canCreate,
      canPublish,
      canRotate,
      publishedElsewhere,
    });
    if (state !== 'unknown') break;
    await page.waitForTimeout(300);
  }

  if (state === 'load-failed') {
    throw new Error('Seller delivery key status failed to load on /shop/marketplace/settings/shipping.');
  }
  if (state === 'unknown') {
    const excerpt = await diagnosticShopExcerpt(page, 240);
    throw new Error(`Delivery privacy card did not settle on /shop/marketplace/settings/shipping. Visible text: ${excerpt}`);
  }
  if (state === 'already-configured') {
    console.log('Seller delivery key is already configured and published on this device.');
    return 'already-configured';
  }

  const waitUntilPublished = async (actionLabel: string): Promise<void> => {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (await withProbeTimeout(loadError.isVisible(), false, 500)) {
        throw new Error(`Seller delivery key status failed while ${actionLabel}.`);
      }
      const hasFp = await withProbeTimeout(fingerprint.isVisible(), false, 500);
      const hasRotate =
        (await withProbeTimeout(rotateButton.isVisible(), false, 500)) &&
        (await withProbeTimeout(rotateButton.isEnabled(), false, 500));
      const publishStillVisible = await withProbeTimeout(publishButton.isVisible(), false, 500);
      if (hasFp && hasRotate && !publishStillVisible) return;
      await page.waitForTimeout(400);
    }
    throw new Error(`Seller delivery key did not finish publishing within 60s while ${actionLabel}.`);
  };

  if (state === 'needs-publish') {
    await publishButton.click();
    await waitUntilPublished('publishing existing local delivery key');
    console.log('Seller delivery key existed locally and has now been published.');
    return 'published-existing-local';
  }

  // First-time key creation OR creating a local key when an older key was published on another device.
  await createButton.click();
  const dialog = frame.getByRole('dialog');
  await dialog.waitFor({ state: 'visible', timeout: 15_000 });
  const dialogTitle = dialog.getByTestId('dialog-title');
  await dialogTitle.waitFor({ state: 'visible', timeout: 10_000 });
  const dialogHeading = (await dialogTitle.innerText()).replace(/\s+/g, ' ').trim();
  if (!/^create your delivery key\?$/i.test(dialogHeading)) {
    throw new Error(`Unexpected delivery key confirmation dialog title: "${dialogHeading}".`);
  }
  const confirmCreate = dialog.getByRole('button', { name: /^create key$/i });
  await confirmCreate.waitFor({ state: 'visible', timeout: 10_000 });
  await confirmCreate.click();
  await dialog.waitFor({ state: 'hidden', timeout: 60_000 });
  await waitUntilPublished(
    state === 'needs-create-replace-remote' ? 'creating delivery key for this device' : 'creating first delivery key',
  );
  if (state === 'needs-create-replace-remote') {
    console.log('Seller delivery key was published on another device; created and published a key for this device.');
    return 'replaced-for-device';
  }
  console.log('Seller delivery key created and published on this device.');
  return 'created';
}

async function chooseOption(frame: FrameLocator, trigger: string, option: RegExp | 'first'): Promise<void> {
  await frame.locator(trigger).click();
  const choice = option === 'first' ? frame.getByRole('option').first() : frame.getByRole('option', { name: option });
  await choice.click();
}

/** Shipping needs a delivery key. Digital delivery does not, so the listing leaves shipping. */
async function chooseDigitalDelivery(frame: FrameLocator): Promise<void> {
  const digital = frame.locator('#listing-delivery-digital');
  const ship = frame.locator('#listing-delivery-ship');
  await digital.waitFor({ state: 'attached', timeout: 30_000 });
  if (!(await digital.isEnabled())) {
    throw new Error('Digital delivery option (#listing-delivery-digital) is disabled; refusing to fall back to pickup.');
  }
  if (!(await digital.isChecked())) await digital.check();
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && !(await ship.isEnabled({ timeout: 500 }).catch(() => false))) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (await ship.isChecked()) {
    if (!(await ship.isEnabled())) {
      throw new Error('Listing still offers shipping, and that option cannot be cleared.');
    }
    await ship.uncheck();
  }
}

async function choosePhysicalShipping(frame: FrameLocator, shipping: PhysicalShippingConfig): Promise<void> {
  const ship = frame.locator('#listing-delivery-ship');
  const digital = frame.locator('#listing-delivery-digital');
  const pickup = frame.locator('#listing-delivery-pickup');
  await ship.waitFor({ state: 'attached', timeout: 30_000 });
  if (!(await ship.isChecked())) {
    if (!(await ship.isEnabled())) {
      throw new Error('Shipping delivery option (#listing-delivery-ship) is disabled.');
    }
    await ship.check();
  }
  if ((await digital.count().catch(() => 0)) > 0 && (await digital.isChecked().catch(() => false))) {
    await digital.uncheck();
  }
  if ((await pickup.count().catch(() => 0)) > 0 && (await pickup.isChecked().catch(() => false))) {
    await pickup.uncheck();
  }

  const freeShipping = frame.locator('#listing-free-shipping');
  await freeShipping.waitFor({ state: 'attached', timeout: 15_000 });
  if (await freeShipping.isChecked()) {
    await freeShipping.uncheck();
  }

  await frame.locator('input[name="shippingLabel"]').fill(shipping.label);
  const priceInput = frame.locator('input[name="shippingPrice"]');
  await priceInput.waitFor({ state: 'visible', timeout: 10_000 });
  await priceInput.fill(shipping.priceSats);
  await frame.locator('input[name="shippingMinDays"]').fill(shipping.minDays);
  await frame.locator('input[name="shippingMaxDays"]').fill(shipping.maxDays);

  // Switch package units to metric (cm / g) explicitly so package dimensions are deterministic
  // regardless of browser locale.
  const unitsToggle = frame.locator('[data-cy="marketplace-package-units-toggle"]');
  if (await unitsToggle.isVisible().catch(() => false)) {
    const metricButton = unitsToggle.getByRole('button', { name: /^cm \/ g$/i });
    if ((await metricButton.getAttribute('aria-pressed')) !== 'true') {
      await metricButton.click();
    }
  }

  await frame.locator('input[name="packageWeight"]').fill(shipping.weightGrams);
  await frame.locator('input[name="packageLength"]').fill(shipping.lengthCm);
  await frame.locator('input[name="packageWidth"]').fill(shipping.widthCm);
  await frame.locator('input[name="packageHeight"]').fill(shipping.heightCm);
}

/** The sell page's own block, which lags the settings pill while Paykit is still publishing. */
export async function listingPublishBlock(
  page: Page,
): Promise<'no-method' | 'paykit-unreachable' | 'no-delivery-key' | 'delivery-key-unverified' | undefined> {
  const frame = shopFrame(page);
  const outage = frame.getByText(/paykit is temporarily unreachable/i);
  const blocked = frame.getByText(
    /configure a payment method before publishing|payment method unavailable|unable to publish/i,
  );
  if (await outage.isVisible().catch(() => false)) return 'paykit-unreachable';
  if (await blocked.isVisible().catch(() => false)) return 'no-method';
  const guard = frame.locator('#listing-publish-guard');
  if (await guard.isVisible().catch(() => false)) {
    const guardText = (await guard.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
    if (/set up a delivery key/i.test(guardText)) return 'no-delivery-key';
    if (/could not check your delivery key/i.test(guardText)) return 'delivery-key-unverified';
  }
  return undefined;
}

export async function publishListing(page: Page, title: string, options?: PublishListingOptions): Promise<void> {
  const frame = shopFrame(page);
  const description = options?.description ?? 'Regtest listing created by pubky-e2e.';
  const priceSats = options?.priceSats ?? LISTING_PRICE_SATS;
  const countryCode = options?.countryCode ?? 'CH';
  const quantity = options?.quantity ?? '1';
  const delivery = options?.delivery ?? 'digital';

  await frame.locator('input[name="title"]').fill(title);
  await frame.locator('textarea[name="description"]').fill(description);
  const fileInput = frame.locator('input[type="file"]').first();
  const imageOption = options?.image;
  if (imageOption && 'path' in imageOption) {
    await fileInput.setInputFiles(imageOption.path);
  } else {
    const image = imageOption ?? {
      name: 'e2e.png',
      mimeType: 'image/png',
      buffer: ONE_PIXEL_PNG,
    };
    await fileInput.setInputFiles(image);
  }
  await chooseOption(frame, '#marketplace-category-level-0', 'first');
  await frame.locator('#countryCode').fill(countryCode);
  await chooseOption(frame, '#currency', /bitcoin/i);
  await frame.locator('#price').fill(priceSats);
  if (delivery === 'digital') {
    await chooseDigitalDelivery(frame);
  } else {
    await choosePhysicalShipping(frame, delivery.shipping);
  }
  const quantityInput = frame.locator('[id="variants.0.quantity"]');
  await quantityInput.waitFor({ state: 'visible', timeout: 15_000 });
  await quantityInput.fill(quantity);

  const publish = frame.getByRole('button', { name: /publish listing/i });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && (await publish.isDisabled())) {
    await page.waitForTimeout(500);
  }
  if (await publish.isDisabled()) {
    const review = frame.locator('#listing-section-review');
    const reason = (await review.innerText().catch(() => 'Publish stayed disabled.')).replace(/\s+/g, ' ').trim();
    throw new Error(`Listing publish is blocked: ${reason.slice(0, 500)}`);
  }
  await publish.click();
}

/**
 * A digital listing can be published before buyers are told how they receive it.
 * The edit page saves that as text, so checkout does not ask for a shipping delivery key.
 */
export async function saveDigitalDeliveryText(page: Page, text: string): Promise<void> {
  const frame = shopFrame(page);
  const heading = frame.locator('#digital-delivery-editor-heading');
  await heading.waitFor({ state: 'visible', timeout: 60_000 });
  await frame.getByRole('radio', { name: /text or a licence key/i }).click();
  await frame.locator('textarea[name="text"]').fill(text);
  const save = frame.getByRole('button', { name: /save delivery/i });
  await save.click();
  const remove = frame.getByRole('button', { name: /remove delivery/i });
  await remove.waitFor({ state: 'visible', timeout: 60_000 });
  const current = frame.locator('[data-testid="digital-delivery-current"]');
  await current.waitFor({ state: 'visible', timeout: 15_000 });
  const saved = (await current.innerText()).replace(/\s+/g, ' ').trim();
  if (!saved || /not set/i.test(saved)) {
    throw new Error(`Digital delivery did not save. Status said: ${saved.slice(0, 160)}`);
  }
  const textareaValue = (await frame.locator('textarea[name="text"]').inputValue()).trim();
  if (textareaValue !== text.trim()) {
    throw new Error(`Saved digital delivery textarea did not match "${text}". Got: ${textareaValue.slice(0, 160)}`);
  }
}
