import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('vendor/bitkit-e2e-tests/test/helpers/actions.ts');
const original = `  await browser.waitUntil(
    async () => (await isTestIdDisplayed('TotalBalance-primary')) || (await isMoveToSparkShown()),
    { timeout: 90_000, timeoutMsg: 'Wallet home did not show after restore' }
  );`;
const previous = `  await browser.waitUntil(
    async () => {
      // A funded restore often opens "Received Bitcoin" over the balance. Dismiss it in this poll.
      if (await isTestIdDisplayed('ReceivedTransactionButton')) {
        await tap('ReceivedTransactionButton');
      }
      return (await isTestIdDisplayed('TotalBalance-primary')) || (await isMoveToSparkShown());
    },
    { timeout: 90_000, timeoutMsg: 'Wallet home did not show after restore' }
  );`;
const patched = `  await browser.waitUntil(
    async () => {
      // A funded restore opens "Received Bitcoin" for a mempool receive. Dismiss it and record it.
      if (await isTestIdDisplayed('ReceivedTransactionButton')) {
        const warnSheet = (
          globalThis as { __pubkyWarnReceivedBitcoinSheet?: (amount?: string, looked?: string) => void }
        ).__pubkyWarnReceivedBitcoinSheet;
        try {
          const amount = await elementById('MoneyText').getText().catch(() => 'unknown');
          await tap('ReceivedTransactionButton');
          await driver.pause(600);
          const hasActivity = await isTestIdDisplayed('ActivityShort-0');
          warnSheet?.(amount || 'unknown', hasActivity ? 'present' : 'not visible');
        } catch {
          console.info('::warning title=Received Bitcoin sheet::Received Bitcoin sheet was showing during restore.');
        }
      }
      return (await isTestIdDisplayed('TotalBalance-primary')) || (await isMoveToSparkShown());
    },
    { timeout: 300_000, timeoutMsg: 'Wallet home did not show after restore' }
  );`;

if (!fs.existsSync(file)) {
  console.log('Bitkit restore patch skipped: vendored helpers are not checked out.');
  process.exit(0);
}

const seedOriginal = `  // Seed
  if (driver.isIOS) {`;
const seedPatched = `  // Seed words stay on screen until the restore screen closes. Only that span is cut from the video.
  const seedRedaction = (globalThis as { __pubkySeedRedaction?: (phase: 'start' | 'end') => void }).__pubkySeedRedaction;
  seedRedaction?.('start');
  try {
  if (driver.isIOS) {`;

const seedEndOriginal = `  await restoreBtn.click();
  await waitForSetupWalletScreenFinish();`;
const seedEndPatched = `  await restoreBtn.click();
  await browser.waitUntil(async () => !(await isTestIdDisplayed('Word-0')), { timeout: 20_000, interval: 200 }).catch(() => undefined);
  } finally {
    seedRedaction?.('end');
  }
  await waitForSetupWalletScreenFinish();`;

let source = fs.readFileSync(file, 'utf8');
if (source.includes('__pubkyWarnReceivedBitcoinSheet')) {
  console.log('Bitkit restore sheet patch already applied.');
} else if (source.includes(previous)) {
  source = source.replace(previous, patched);
  console.log('Bitkit restore sheet patch updated.');
} else if (source.includes(original)) {
  source = source.replace(original, patched);
  console.log('Bitkit restore sheet patch applied.');
} else {
  console.error('Bitkit restore patch could not find the home wait.');
  process.exit(1);
}

if (source.includes('__pubkySeedRedaction')) {
  console.log('Bitkit seed redaction patch already applied.');
} else if (source.includes(seedOriginal) && source.includes(seedEndOriginal)) {
  source = source.replace(seedOriginal, seedPatched).replace(seedEndOriginal, seedEndPatched);
  console.log('Bitkit seed redaction patch applied.');
} else {
  console.error('Bitkit seed redaction patch could not find the seed entry.');
  process.exit(1);
}

const getStartedOriginal = `  // Wait for Get Started
  const getStarted = await elementById('GetStartedButton');
  await getStarted.waitForDisplayed({ timeout: 180000 });
  await tap('GetStartedButton');`;

const getStartedPatched = `  // Final policy: fail fast on Bitkit's restore error screen (WalletRestoreErrorView / "SPENDING BALANCE ERROR" / TryAgainButton)
  // and record it as a Bitkit finding. Never tap Try Again (no interaction retries).
  let restoreErrorVisible = false;
  await browser.waitUntil(
    async () => {
      if (await isTestIdDisplayed('GetStartedButton')) return true;
      if (await isTestIdDisplayed('TryAgainButton')) {
        restoreErrorVisible = true;
        return true;
      }
      return false;
    },
    {
      timeout: 300_000,
      interval: 500,
      timeoutMsg: 'element ("android=new UiSelector().resourceId("GetStartedButton")") still not displayed after 300000ms',
    },
  );
  if (restoreErrorVisible) {
    throw new Error(
      'Bitkit wallet restore failed: WalletRestoreErrorView ("SPENDING BALANCE ERROR") with TryAgainButton appeared while waiting for GetStartedButton.',
    );
  }
  await tap('GetStartedButton');`;

if (source.includes('WalletRestoreErrorView')) {
  console.log('Bitkit restore fail-fast patch already applied.');
} else if (source.includes(getStartedOriginal)) {
  source = source.replace(getStartedOriginal, getStartedPatched);
  console.log('Bitkit restore fail-fast patch applied.');
} else {
  console.error('Bitkit restore patch could not find the GetStartedButton wait.');
  process.exit(1);
}

fs.writeFileSync(file, source);
