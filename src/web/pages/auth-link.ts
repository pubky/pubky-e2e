import type { Frame, Page } from 'playwright-core';
import { readCopiedText } from '../browser';

const AUTHK_LINK = /^pubkyauth:\/\//;
const FRAME_PROBE_TIMEOUT_MS = 1_000;

export function withProbeTimeout<T>(promise: Promise<T>, fallback: T, timeoutMs = FRAME_PROBE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** Skips detached frames and about:blank / empty frames that have no loaded shop DOM. */
export function liveFrames(page: Page): Frame[] {
  return page.frames().filter((frame) => {
    try {
      if (typeof frame.isDetached === 'function' && frame.isDetached()) return false;
      const url = typeof frame.url === 'function' ? frame.url() : '';
      if (!url || url === 'about:blank' || url.startsWith('about:')) return false;
      return true;
    } catch {
      return false;
    }
  });
}

async function readFrameCopy(frame: Frame): Promise<string> {
  const copied: unknown = await withProbeTimeout(frame.evaluate('window.__copied || ""'), '');
  return typeof copied === 'string' ? copied.trim() : '';
}

const COPY_BUTTON =
  'button[aria-label="Copy authentication link"], button[aria-label="Copy authorization link"], button:has-text("Copy link")';

export async function firstPubkyAuthHref(root: Page | Frame): Promise<string | null> {
  if ('isDetached' in root && typeof root.isDetached === 'function' && root.isDetached()) return null;
  const anchor = root.locator('a[href^="pubkyauth:"]').first();
  if ((await withProbeTimeout(anchor.count(), 0, 500)) === 0) return null;
  return withProbeTimeout(anchor.getAttribute('href', { timeout: 500 }), null, 750);
}

/** Single-pass check for an embedded pubkyauth anchor or an enabled copy button across live frames. */
export async function tryReadShopAuthLinkFromFrames(page: Page): Promise<string | undefined> {
  for (const frame of liveFrames(page)) {
    const href = await firstPubkyAuthHref(frame);
    if (href && AUTHK_LINK.test(href)) return href;
    const copy = frame.locator(COPY_BUTTON);
    const count = await withProbeTimeout(copy.count(), 0, 500);
    for (let index = 0; index < count; index += 1) {
      const button = copy.nth(index);
      if (!(await withProbeTimeout(button.isVisible(), false, 500))) continue;
      if (!(await withProbeTimeout(button.isEnabled({ timeout: 500 }), false, 750))) continue;
      await withProbeTimeout(frame.evaluate('window.__copied = ""'), undefined);
      await button.click({ timeout: 5_000 });
      const copied = await readFrameCopy(frame);
      if (AUTHK_LINK.test(copied)) return copied;
      const pageCopy = (await readCopiedText(page)).trim();
      if (AUTHK_LINK.test(pageCopy)) return pageCopy;
    }
  }
  return undefined;
}

async function copiedFrom(page: Page, frame: Frame, button: ReturnType<Frame['locator']>): Promise<string> {
  await button.waitFor({ state: 'visible', timeout: 15_000 });
  await withProbeTimeout(frame.evaluate('window.__copied = ""'), undefined);
  await button.click({ timeout: 5_000 });
  const copied = await readFrameCopy(frame);
  if (AUTHK_LINK.test(copied)) return copied;
  const pageCopy = (await readCopiedText(page)).trim();
  if (AUTHK_LINK.test(pageCopy)) return pageCopy;
  throw new Error('Copied control did not write a pubkyauth URL to the clipboard.');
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
    for (const frame of liveFrames(page)) {
      const button = frame.locator(COPY_BUTTON).first();
      if (
        (await withProbeTimeout(button.count(), 0, 500)) > 0 &&
        (await withProbeTimeout(button.isVisible(), false, 500))
      ) {
        buttonMatch = { frame, button };
        break;
      }
      const href = await firstPubkyAuthHref(frame);
      if (href && AUTHK_LINK.test(href)) hrefMatch = href;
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
    await withProbeTimeout((root as Frame).evaluate('window.__copied = ""'), undefined);
  }
  await target.click();
  const link = root === page ? (await readCopiedText(page)).trim() : await readFrameCopy(root as Frame);
  if (!AUTHK_LINK.test(link)) {
    throw new Error('Copy button did not write a pubkyauth URL to the clipboard.');
  }
  return link;
}
