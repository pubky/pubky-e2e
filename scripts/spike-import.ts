/**
 * Proves the vendored Bitkit helpers import under the WDIO tsconfig path alias,
 * and that playwright-core can launch in the same process and record a clipboard write.
 *
 * reinstallApp() and completeOnboarding() are not called here: that needs an emulator,
 * the regtest APK, and Appium. The signup spec calls them.
 */
import { completeOnboarding, enterAddressViaScanPrompt, getSeed } from '@bitkit/helpers/actions';
import { readPubkyFromProfileCopy } from '@bitkit/helpers/profile';
import { reinstallApp } from '@bitkit/helpers/setup';
import { clipboardInitScript } from '../src/web/browser';
import { chromium } from 'playwright-core';

const helpers = {
  reinstallApp,
  completeOnboarding,
  enterAddressViaScanPrompt,
  getSeed,
  readPubkyFromProfileCopy,
};

for (const [name, value] of Object.entries(helpers)) {
  if (typeof value !== 'function') {
    throw new Error(`${name} did not import as a function`);
  }
}

async function proveClipboard(): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.addInitScript(clipboardInitScript);
    const page = await context.newPage();
    // data: URLs are not a secure context, so Chromium omits navigator.clipboard.
    // staging.pubky.app is https, same as this origin.
    await page.goto('https://example.com');
    await page.evaluate(`(() => {
      const button = document.createElement('button');
      button.id = 'copy';
      button.onclick = () => navigator.clipboard.writeText('pubkyauth://signup_grant?spike=1');
      document.body.appendChild(button);
    })()`);
    await page.click('#copy');
    const copied: unknown = await page.evaluate('window.__copied || ""');
    if (copied !== 'pubkyauth://signup_grant?spike=1') {
      throw new Error('playwright-core clipboard stub did not record the written text');
    }
  } finally {
    await browser.close();
  }
}

proveClipboard()
  .then(() => {
    console.log('Spike: imported Bitkit helpers from the vendored tree without editing it.');
    console.log('Spike: playwright-core Chromium launched in the same process and recorded a clipboard write.');
    console.log('Spike: reinstallApp and completeOnboarding were not called (no emulator in this process).');
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'spike failed';
    console.error(message);
    process.exit(1);
  });
