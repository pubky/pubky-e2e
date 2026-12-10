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
        const flagged = globalThis as { __pubkyReceivedSheetWarned?: boolean };
        if (!flagged.__pubkyReceivedSheetWarned) {
          flagged.__pubkyReceivedSheetWarned = true;
          try {
            const before = await driver.getPageSource();
            await tap('ReceivedTransactionButton');
            await driver.pause(600);
            const after = await driver.getPageSource();
            const amounts = [...before.matchAll(/text="([^"]+)"[^>]*resource-id="MoneyText"/g)]
              .map((match) => match[1])
              .filter((value) => value);
            const amount = amounts.length > 0 ? amounts.join(' / ') : 'unknown';
            const confirms = /confirms in/i.test(before) || /confirms in/i.test(after);
            const activity = /ActivityShort|ActivitySavings/.test(before) || /ActivityShort|ActivitySavings/.test(after);
            const looked = confirms
              ? 'showed Confirms in'
              : activity
                ? 'did not show Confirms in'
                : 'was not in the tree';
            const line = \`Received Bitcoin sheet during restore. Amount \${amount}. Activity row \${looked}.\`;
            console.info(\`::warning title=Received Bitcoin sheet::\${line}\`);
            if (process.env.GITHUB_STEP_SUMMARY) {
              require('node:fs').appendFileSync(process.env.GITHUB_STEP_SUMMARY, \`- \${line}\\n\`);
            }
          } catch {
            console.info('::warning title=Received Bitcoin sheet::Received Bitcoin sheet was showing during restore.');
          }
        } else {
          await tap('ReceivedTransactionButton');
        }
      }
      return (await isTestIdDisplayed('TotalBalance-primary')) || (await isMoveToSparkShown());
    },
    { timeout: 90_000, timeoutMsg: 'Wallet home did not show after restore' }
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
if (source.includes('Received Bitcoin sheet during restore. Amount')) {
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

fs.writeFileSync(file, source);
