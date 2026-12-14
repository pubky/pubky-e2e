import type { Frame, Page } from 'playwright-core';
import { readCopiedText } from '../browser';

const AUTHK_LINK = /^pubkyauth:\/\//;

async function readFrameCopy(frame: Frame): Promise<string> {
  const copied: unknown = await frame.evaluate('window.__copied || ""').catch(() => '');
  return typeof copied === 'string' ? copied.trim() : '';
}

const COPY_BUTTON =
  'button[aria-label="Copy authentication link"], button[aria-label="Copy authorization link"], button:has-text("Copy link")';

export async function firstPubkyAuthHref(root: Page | Frame): Promise<string | null> {
  const anchor = root.locator('a[href^="pubkyauth:"]').first();
  if ((await anchor.count().catch(() => 0)) === 0) return null;
  return anchor.getAttribute('href', { timeout: 500 }).catch(() => null);
}

/** Single-pass check for an embedded pubkyauth URL or an enabled copy button across frames. */
export async function tryReadShopAuthLinkFromFrames(page: Page): Promise<string | undefined> {
  for (const frame of page.frames()) {
    const html = await frame.content().catch(() => '');
    const embedded = html.match(/pubkyauth:\/\/[^"'\\\s<>]+/);
    if (embedded && AUTHK_LINK.test(embedded[0])) return embedded[0];
    const copy = frame.locator(COPY_BUTTON);
    const count = await copy.count().catch(() => 0);
    for (let index = 0; index < count; index += 1) {
      const button = copy.nth(index);
      if (!(await button.isVisible().catch(() => false))) continue;
      if (!(await button.isEnabled().catch(() => false))) continue;
      await frame.evaluate('window.__copied = ""').catch(() => undefined);
      await button.click();
      const copied = await readFrameCopy(frame);
      if (AUTHK_LINK.test(copied)) return copied;
      const pageCopy = (await readCopiedText(page)).trim();
      if (AUTHK_LINK.test(pageCopy)) return pageCopy;
    }
  }
  return undefined;
}

async function copiedFrom(page: Page, frame: Frame, button: ReturnType<Frame['locator']>): Promise<string> {
  await frame.evaluate('window.__copied = ""').catch(() => undefined);
  await button.click({ force: true });
  const copied = await readFrameCopy(frame);
  if (AUTHK_LINK.test(copied)) return copied;
  const pageCopy = (await readCopiedText(page)).trim();
  if (AUTHK_LINK.test(pageCopy)) return pageCopy;
  const href = await firstPubkyAuthHref(frame);
  if (href && AUTHK_LINK.test(href)) return href;
  throw new Error('Copied control did not yield a pubkyauth URL.');
}

/**
 * The shop approval QR can sit in a nested Paykit frame, and the desktop copy
 * button is hidden below the md breakpoint. Either place still holds the link.
 */
export async function copyShopAuthLinkFromFrames(page: Page): Promise<string> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    let hrefMatch: string | undefined;
    let buttonMatch: { frame: Frame; button: ReturnType<Frame['locator']> } | undefined;
    for (const frame of page.frames()) {
      const href = await firstPubkyAuthHref(frame);
      if (href && AUTHK_LINK.test(href)) hrefMatch = href;
      const button = frame.locator(COPY_BUTTON).first();
      if ((await button.count().catch(() => 0)) > 0) buttonMatch = { frame, button };
    }
    if (buttonMatch) return copiedFrom(page, buttonMatch.frame, buttonMatch.button);
    if (hrefMatch) return hrefMatch;
    await page.waitForTimeout(500);
  }
  throw new Error('Copied control did not yield a pubkyauth URL.');
}

/** Clicks a copy control and returns the pubkyauth URL it wrote. The URL is not logged. */
export async function copyPubkyAuthLink(page: Page, root: Page | Frame = page): Promise<string> {
  const copy = root.locator(
    'button[aria-label="Copy authentication link"], button[aria-label="Copy authorization link"], button[aria-label*="Copy" i]',
  );
  const qr = root.locator('button[aria-label="Copy authentication link"], button[aria-label="Copy authorization link"]');
  const target = (await qr.count()) > 0 ? qr.first() : copy.first();
  await target.waitFor({ state: 'visible', timeout: 60_000 });
  if (root === page) {
    await page.evaluate('window.__copied = ""');
  } else {
    await (root as Frame).evaluate('window.__copied = ""').catch(() => undefined);
  }
  await target.click();
  const link = root === page ? (await readCopiedText(page)).trim() : await readFrameCopy(root as Frame);
  if (!AUTHK_LINK.test(link)) {
    const href = await firstPubkyAuthHref(root);
    if (href && AUTHK_LINK.test(href)) return href;
    throw new Error('Copied control did not yield a pubkyauth URL.');
  }
  return link;
}
