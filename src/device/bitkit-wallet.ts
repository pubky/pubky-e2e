import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import logger from '@wdio/logger';
import { restoreWallet } from '@bitkit/helpers/actions';
import { redact } from '../lib/env';
import { withRecordingRedaction } from '../lib/videos';

const SPENDING_BALANCE_RETRIES = 3;

async function displayed(resourceId: string): Promise<boolean> {
  try {
    const element = await driver.$(`android=new UiSelector().resourceId("${resourceId}")`);
    return await element.isDisplayed();
  } catch {
    return false;
  }
}

async function clickIfDisplayed(resourceId: string): Promise<boolean> {
  if (!(await displayed(resourceId))) return false;
  const element = await driver.$(`android=new UiSelector().resourceId("${resourceId}")`);
  await element.click();
  return true;
}

/**
 * Bitkit can restore on-chain savings and then fail the Lightning wallet.
 * J3 does not spend, so Try Again is enough when the savings wallet comes back.
 */
function watchSpendingBalanceError(): () => number {
  let retries = 0;
  let busy = false;
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || busy || retries >= SPENDING_BALANCE_RETRIES) return;
    busy = true;
    void (async () => {
      try {
        if (!(await displayed('TryAgainButton'))) return;
        retries += 1;
        console.log(
          `Bitkit spending balance error. Try Again ${retries} of ${SPENDING_BALANCE_RETRIES}. Lightning is not required.`,
        );
        await clickIfDisplayed('TryAgainButton');
        await driver.pause(2_000);
      } catch {
        // The setup screen is still up, or Appium was in the middle of another command.
      } finally {
        busy = false;
      }
    })();
  }, 2_000);
  return () => {
    stopped = true;
    clearInterval(timer);
    return retries;
  };
}

async function walletHomeVisible(): Promise<boolean> {
  return (await displayed('TotalBalance-primary')) || (await displayed('Send'));
}

/** Finishes a restore that reached the wallet after the helper gave up on Get Started. */
async function continuePastSpendingBalanceError(): Promise<boolean> {
  for (let attempt = 0; attempt < SPENDING_BALANCE_RETRIES; attempt += 1) {
    if (!(await displayed('TryAgainButton'))) break;
    console.log(
      `Bitkit spending balance error is still up. Try Again ${attempt + 1} of ${SPENDING_BALANCE_RETRIES}.`,
    );
    await clickIfDisplayed('TryAgainButton');
    await driver.pause(5_000);
  }
  if (await displayed('GetStartedButton')) {
    await clickIfDisplayed('GetStartedButton');
    await driver.pause(1_000);
  }
  if (await displayed('UsdtIntroDecline')) {
    await clickIfDisplayed('UsdtIntroDecline');
    await driver.pause(1_000);
  }
  for (const resourceId of [
    'MoveToSparkIntroLater',
    'UpdateSpendingBalanceLater',
    'UpdateSpendingBalanceDismiss',
    'SpendingBalanceUpdatedOk',
  ]) {
    if (await clickIfDisplayed(resourceId)) await driver.pause(1_000);
  }
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (await walletHomeVisible()) return true;
    await driver.pause(1_000);
  }
  return false;
}

/**
 * Writes the to.bitkit.dev process logcat when wallet setup times out.
 * The process filter keeps LDK lines from that app. Secret values are redacted.
 */
export function saveBitkitSetupLogcat(): void {
  const directory = path.resolve('artifacts', 'device');
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(directory, `${stamp}-to.bitkit.dev.logcat.txt`);
  let text = '';
  try {
    const pid = execFileSync('adb', ['shell', 'pidof', 'to.bitkit.dev'], {
      encoding: 'utf8',
      timeout: 15_000,
    })
      .trim()
      .split(/\s+/)
      .find((value) => value.length > 0);
    if (pid) {
      text = execFileSync('adb', ['logcat', '-d', '-t', '4000', '--pid', pid], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      text = `to.bitkit.dev pid ${pid}\n${text}`;
    }
  } catch {
    text = '';
  }
  if (!text.trim()) {
    try {
      const raw = execFileSync('adb', ['logcat', '-d', '-t', '4000'], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      const lines = raw.split('\n').filter((line) => line.includes('to.bitkit.dev'));
      text = lines.length > 0 ? lines.join('\n') : 'No to.bitkit.dev logcat lines were captured.\n';
    } catch {
      text = 'logcat for to.bitkit.dev could not be read.\n';
    }
  }
  fs.writeFileSync(file, redact(text.endsWith('\n') ? text : `${text}\n`));
  console.log(`Wallet setup timed out. Saved to.bitkit.dev logcat to ${path.basename(file)}.`);
}

/**
 * Restores the seller (or, later, buyer) wallet. Command logs are silenced for the
 * restore so the mnemonic is not written to the runner log. The recording keeps
 * those frames, and a later pass blacks them out.
 */
export async function restoreWalletFromSeed(seed: string): Promise<void> {
  await withRecordingRedaction('android', async () => {
    logger.setLevel('webdriver', 'silent');
    logger.setMaskingPatterns(seed);
    const stopWatch = watchSpendingBalanceError();
    try {
      await restoreWallet(seed, { reinstall: true });
    } catch (error) {
      stopWatch();
      if (await continuePastSpendingBalanceError()) {
        console.log('Bitkit reached the wallet after the spending balance error. Continuing.');
        return;
      }
      saveBitkitSetupLogcat();
      throw error;
    } finally {
      stopWatch();
      logger.setLevel('webdriver', 'info');
    }
  });
}
