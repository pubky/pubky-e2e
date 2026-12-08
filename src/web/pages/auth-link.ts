import type { Frame, Page } from 'playwright-core';
import { readCopiedText } from '../browser';

const AUTHK_LINK = /^pubkyauth:\/\//;

async function readFrameCopy(frame: Frame): Promise<string> {
  const copied: unknown = await frame.evaluate('window.__copied || ""').catch(() => '');
  return typeof copied === 'string' ? copied.trim() : '';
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
    const href = await root.locator('a[href^="pubkyauth:"]').first().getAttribute('href').catch(() => null);
    if (href && AUTHK_LINK.test(href)) return href;
    throw new Error('Copied control did not yield a pubkyauth URL.');
  }
  return link;
}
