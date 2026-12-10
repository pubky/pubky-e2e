import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { noteBrowserRecordingEnd, noteBrowserRecordingStart } from '../lib/videos';

/**
 * Records navigator.clipboard.writeText into window.__copied, then still calls the
 * original write. Headless Chromium often rejects the real write; the rejection is
 * swallowed so pubky-app's copy handler can finish, matching its Cypress stub.
 */
export const clipboardInitScript = `(() => {
  const clipboard = navigator.clipboard;
  const original = clipboard && typeof clipboard.writeText === 'function'
    ? clipboard.writeText.bind(clipboard)
    : null;
  const writeText = (text) => {
    window.__copied = String(text);
    if (!original) return Promise.resolve();
    return Promise.resolve(original(text)).catch(() => undefined);
  };
  if (clipboard) {
    clipboard.writeText = writeText;
    return;
  }
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText, readText: async () => window.__copied || '' },
  });
})();`;

export type StagingBrowser = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  saveArtefacts: (directory: string) => Promise<void>;
  close: () => Promise<void>;
};

export async function launchStagingBrowser(options: {
  baseUrl: string;
  username: string;
  password: string;
  /** When set, the context records a 960x540 video flushed to this file on close. */
  recordVideoTo?: { directory: string; browserFile: string };
  /** Reopens a signed-in seller session without asking Bitkit again. */
  storageState?: string;
}): Promise<StagingBrowser> {
  const browser = await chromium.launch({ headless: process.env.HEADED !== '1' });
  const origin = new URL(options.baseUrl).origin;
  const videoScratch = options.recordVideoTo
    ? path.join(options.recordVideoTo.directory, `.scratch-${options.recordVideoTo.browserFile}`)
    : undefined;
  if (videoScratch) fs.mkdirSync(videoScratch, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    httpCredentials: {
      username: options.username,
      password: options.password,
    },
    permissions: ['clipboard-read', 'clipboard-write'],
    ...(options.storageState ? { storageState: options.storageState } : {}),
    ...(videoScratch
      ? { recordVideo: { dir: videoScratch, size: { width: 960, height: 540 } } }
      : {}),
  });
  if (options.recordVideoTo) noteBrowserRecordingStart(Date.now());
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await context.tracing.start({ screenshots: true, snapshots: true });
  await context.addInitScript(clipboardInitScript);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);

  let traceSaved = false;
  let closed = false;
  return {
    browser,
    context,
    page,
    saveArtefacts: async (directory: string) => {
      fs.mkdirSync(directory, { recursive: true });
      await page.screenshot({ path: path.join(directory, 'page.png'), fullPage: true }).catch((error: unknown) => {
        console.warn(`Web screenshot skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
      if (traceSaved) return;
      traceSaved = true;
      await context.tracing.stop({ path: path.join(directory, 'trace.zip') }).catch((error: unknown) => {
        console.warn(`Web trace skipped: ${error instanceof Error ? error.message : 'unknown error'}`);
      });
    },
    close: async () => {
      if (closed) return;
      closed = true;
      if (options.recordVideoTo) noteBrowserRecordingEnd();
      const recording = page.video();
      const target = options.recordVideoTo
        ? path.join(options.recordVideoTo.directory, options.recordVideoTo.browserFile)
        : undefined;
      await context.close().catch(() => undefined);
      if (recording && target) {
        await recording.saveAs(target).catch((error: unknown) => {
          console.warn(`Browser video was not saved: ${error instanceof Error ? error.message : 'unknown error'}`);
        });
      }
      await browser.close().catch(() => undefined);
      if (videoScratch && target && fs.existsSync(target) && fs.statSync(target).size > 0) {
        fs.rmSync(videoScratch, { recursive: true, force: true });
      }
    },
  };
}

export async function readCopiedText(page: Page): Promise<string> {
  const copied: unknown = await page.evaluate('window.__copied || ""');
  return typeof copied === 'string' ? copied : '';
}
