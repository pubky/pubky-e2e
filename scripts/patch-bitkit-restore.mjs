import fs from 'node:fs';
import path from 'node:path';

const file = path.resolve('vendor/bitkit-e2e-tests/test/helpers/actions.ts');
const original = `  await browser.waitUntil(
    async () => (await isTestIdDisplayed('TotalBalance-primary')) || (await isMoveToSparkShown()),
    { timeout: 90_000, timeoutMsg: 'Wallet home did not show after restore' }
  );`;
const patched = `  await browser.waitUntil(
    async () => {
      // A funded restore often opens "Received Bitcoin" over the balance. Dismiss it in this poll.
      if (await isTestIdDisplayed('ReceivedTransactionButton')) {
        await tap('ReceivedTransactionButton');
      }
      return (await isTestIdDisplayed('TotalBalance-primary')) || (await isMoveToSparkShown());
    },
    { timeout: 90_000, timeoutMsg: 'Wallet home did not show after restore' }
  );`;

if (!fs.existsSync(file)) {
  console.log('Bitkit restore patch skipped: vendored helpers are not checked out.');
  process.exit(0);
}

const source = fs.readFileSync(file, 'utf8');
if (source.includes("if (await isTestIdDisplayed('ReceivedTransactionButton'))")) {
  console.log('Bitkit restore patch already applied.');
  process.exit(0);
}
if (!source.includes(original)) {
  console.error('Bitkit restore patch could not find the home wait.');
  process.exit(1);
}
fs.writeFileSync(file, source.replace(original, patched));
console.log('Bitkit restore patch applied.');
