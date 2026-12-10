import fs from 'node:fs';
import { dragOnElement, elementById, getReceiveAddress, getTotalBalance, swipeFullScreen, tap } from '@bitkit/helpers/actions';
import { depositRegtestCoins, mineRegtestBlocks } from '../lib/blocktank';
import { pressAuthorizeUntilDismissed } from './bitkit-auth';
import { clearBitkitLogcat, savePaymentWindowLogcat } from './bitkit-log';
import { dismissOneBlockingSheet } from './bitkit-wallet';

async function displayed(resourceId: string): Promise<boolean> {
  return elementById(resourceId)
    .isDisplayed()
    .catch(() => false);
}

async function clickIfDisplayed(resourceId: string): Promise<boolean> {
  if (!(await displayed(resourceId))) return false;
  await tap(resourceId);
  return true;
}

async function readOnchainBalance(): Promise<number> {
  try {
    const balance = await getTotalBalance();
    if (!Number.isFinite(balance) || balance < 0) return 0;
    return balance;
  } catch {
    // A fresh seed has no balance row yet. That is 0 sats.
    return 0;
  }
}

/**
 * Tops up on-chain savings when the restored buyer cannot cover the listing and a miner fee.
 * A fresh seed is 0 sats, so the deposit runs. The receive address is not logged.
 */
export async function ensureBuyerOnchainBalance(minimumSats: number): Promise<void> {
  let balance = await readOnchainBalance();
  console.log(`J4: buyer on-chain balance is ${balance} sats. The purchase needs ${minimumSats} sats.`);
  if (balance >= minimumSats) return;

  console.log('J4: balance is below the purchase. Depositing with Blocktank regtest and mining 1 block.');
  const address = await getReceiveAddress('bitcoin');
  await swipeFullScreen('down');
  const amount = Math.max(minimumSats, 50_000);
  await depositRegtestCoins(address, amount);
  await mineRegtestBlocks(1);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await clickIfDisplayed('ReceivedTransactionButton');
    try {
      balance = await getTotalBalance();
    } catch {
      balance = 0;
    }
    if (balance >= minimumSats) {
      console.log(`J4: buyer on-chain balance is ${balance} sats after the deposit.`);
      return;
    }
    await driver.pause(3_000);
  }
  throw new Error(`Buyer balance stayed below ${minimumSats} sats after a regtest deposit and one mined block.`);
}

/** Swipe to pay, matching the Bitkit paykit journey. Retries the grab when the success sheet does not appear. */
export async function swipeToPay(): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (!(await displayed('GRAB'))) {
      console.log('J4: the payment slider closed.');
      return;
    }
    await driver.pause(500);
    try {
      await dragOnElement('GRAB', 'right', 0.95);
    } catch (error) {
      console.log(`J4: swipe to pay could not move the slider (attempt ${attempt}).`);
      if (!(await displayed('GRAB'))) return;
      continue;
    }
    try {
      await elementById('SendSuccess').waitForDisplayed({ timeout: 15_000 });
      if (await displayed('Close')) await tap('Close');
      return;
    } catch {
      console.log(`J4: swipe to pay did not reach SendSuccess (attempt ${attempt}).`);
    }
  }
  if (!(await displayed('GRAB'))) return;
  throw new Error('Bitkit swipe to pay did not reach SendSuccess.');
}

async function grabReady(): Promise<boolean> {
  if (!(await displayed('GRAB'))) return false;
  return elementById('GRAB')
    .isEnabled()
    .catch(() => false);
}

async function clickSelector(selector: string): Promise<boolean> {
  const element = await driver.$(selector);
  if (!(await element.isDisplayed().catch(() => false))) return false;
  await element.click();
  return true;
}

/**
 * Completes whatever Bitkit showed for the checkout: a pushed payment sheet, or the grab slider.
 * The bell is not opened from here. Opening it covered the automatic confirmation sheet,
 * and Pay on that list did not open the slider.
 * A Pay button that is already on screen is tapped once.
 */
/** Leave Bitkit and open it again. A foreground resume is when Bitkit polls Paykit. */
async function resumeBitkit(): Promise<void> {
  const at = new Date().toISOString();
  console.log(`J4: ${at} leaving Bitkit and opening it again so Paykit polls.`);
  try {
    await driver.background(2);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'background failed';
    console.log(`J4: background did not complete (${message}). Activating Bitkit.`);
    await driver.activateApp('to.bitkit.dev');
  }
  if (await displayed('Send')) {
    await swipeFullScreen('down', { downStartYPercent: 0.45, downEndYPercent: 0.8, durationMs: 400 });
    console.log('J4: pulled the wallet home down to refresh.');
  }
}

/** Opens the bell once, only to see whether a request arrived without presenting itself. */
async function inspectPaymentRequestList(): Promise<void> {
  if (await displayed('GRAB') || await displayed('PaymentRequestConfirm')) return;
  if (!(await displayed('PaymentRequestsBell'))) {
    console.log(`J4: ${new Date().toISOString()} the payment-request bell is not on screen.`);
    return;
  }
  await tap('PaymentRequestsBell');
  await driver.pause(800);
  const xml = await screenXml();
  const listed = /PaymentRequestPay-/.test(xml);
  console.log(
    `J4: ${new Date().toISOString()} opened the bell. ${listed ? 'A request is listed.' : 'No pay row is listed.'}`,
  );
  if (listed) {
    await clickSelector('android=new UiSelector().resourceIdMatches("PaymentRequestPay-.*")');
    console.log('J4: paying the request that was waiting in the list.');
    return;
  }
  await swipeFullScreen('down', { downStartYPercent: 0.35, downEndYPercent: 0.8 });
}

export async function completeBitkitPayment(): Promise<void> {
  const started = Date.now();
  const deadline = started + 90_000;
  let resumed = false;
  let inspectedList = false;
  let tappedListPay = false;
  let tappedDetailsPay = false;
  clearBitkitLogcat();
  console.log(`J4: ${new Date().toISOString()} waiting for the payment request in Bitkit.`);
  try {
    while (Date.now() < deadline) {
      if (await grabReady()) {
        console.log(`J4: ${new Date().toISOString()} slider visible after ${Math.round((Date.now() - started) / 1000)}s.`);
        await swipeToPay();
        return;
      }
      if (await displayed('ContinueAmount')) {
        await tap('ContinueAmount');
        continue;
      }
      if (await displayed('PubkyAuthAuthorize')) {
        await pressAuthorizeUntilDismissed();
      }
      const sheet = await dismissOneBlockingSheet();
      if (sheet) console.log(`J4: a sheet was covering the payment: ${sheet}`);
      if (!tappedDetailsPay && (await clickSelector('android=new UiSelector().resourceId("PaymentRequestDetailsPay")'))) {
        tappedDetailsPay = true;
        console.log(`J4: ${new Date().toISOString()} paying from the request details.`);
      } else if (
        !tappedListPay &&
        (await clickSelector('android=new UiSelector().resourceIdMatches("PaymentRequestPay-.*")'))
      ) {
        tappedListPay = true;
        console.log(`J4: ${new Date().toISOString()} paying a request that was already listed.`);
      } else if (!resumed && Date.now() - started > 15_000) {
        resumed = true;
        await resumeBitkit();
      } else if (resumed && !inspectedList && Date.now() - started > 40_000) {
        inspectedList = true;
        await inspectPaymentRequestList();
      }
      await driver.pause(500);
    }
    throw new Error('Bitkit did not show a payment slider or an Authorize sheet for the checkout.');
  } finally {
    savePaymentWindowLogcat('buyer-payment');
  }
}

function warnPurchase(line: string): void {
  console.log(`::warning::${line}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) fs.appendFileSync(summary, `- ${line}\n`);
}

async function screenXml(): Promise<string> {
  try {
    return await driver.getPageSource();
  } catch {
    return '';
  }
}

/** True when an activity row is on screen. Null when the row could not be seen. */
async function activityStillUnconfirmed(): Promise<boolean | undefined> {
  if (await displayed('Close')) await tap('Close');
  let xml = await screenXml();
  if (!/ActivityShort|ActivitySavings|Confirms in/i.test(xml) && (await displayed('ActivityShowAll'))) {
    await tap('ActivityShowAll');
    await driver.pause(1_000);
    xml = await screenXml();
  }
  if (/confirms in/i.test(xml)) return true;
  if (/ActivityShort|ActivitySavings/i.test(xml)) return false;
  return undefined;
}

/**
 * Mines enough blocks for the listing payment to leave the mempool, then checks the activity row.
 * A missing check warns. It does not fail the paid order.
 */
export async function minePurchaseConfirmations(): Promise<void> {
  const mined = await mineRegtestBlocks(2);
  console.log(`J4: mined ${mined.count} blocks after payment (HTTP ${mined.status}).`);
  await driver.pause(4_000);
  let pending = await activityStillUnconfirmed();
  if (pending === true) {
    const again = await mineRegtestBlocks(1);
    console.log(`J4: activity still says Confirms in. Mined 1 more block (HTTP ${again.status}).`);
    await driver.pause(4_000);
    pending = await activityStillUnconfirmed();
  }
  if (pending === false) {
    console.log('J4: the activity row no longer says Confirms in.');
    return;
  }
  if (pending === true) {
    warnPurchase('J4 purchase may still be unconfirmed. The activity row still says Confirms in after mining.');
    return;
  }
  warnPurchase('J4 could not verify the purchase confirmed. No activity row was visible after mining.');
}
