import fs from 'node:fs';
import { dragOnElement, elementById, getReceiveAddress, getTotalBalance, swipeFullScreen, tap } from '@bitkit/helpers/actions';
import { depositRegtestCoins, mineRegtestBlocks } from '../lib/blocktank';
import { paymentStepTimeoutMs, recordPaymentStep } from '../lib/payment-timing';
import { checkoutPayClickedAtMs } from '../web/pages/checkout';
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
  console.log(`buyer: on-chain balance is ${balance} sats. The purchase needs ${minimumSats} sats.`);
  if (balance >= minimumSats) return;

  console.log('buyer: balance is below the purchase. Depositing with Blocktank regtest and mining 1 block.');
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
      console.log(`buyer: on-chain balance is ${balance} sats after the deposit.`);
      return;
    }
    await driver.pause(3_000);
  }
  throw new Error(`Buyer balance stayed below ${minimumSats} sats after a regtest deposit and one mined block.`);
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

/** Starts a Bitkit log window. The returned clock is the start of the next milestone. */
export function beginPaymentWindow(): number {
  clearBitkitLogcat();
  return Date.now();
}

/** Records a web order step. The clock starts at the checkout Pay click. */
export function recordOrderStep(name: string, stepStartedAtMs: number): void {
  const origin = checkoutPayClickedAtMs() ?? stepStartedAtMs;
  recordPaymentStep(name, origin, stepStartedAtMs, savePaymentWindowLogcat(name));
}

function checkoutOrigin(): number {
  return checkoutPayClickedAtMs() ?? Date.now();
}

function finishPaymentStep(name: string, originMs: number, stepStartedAtMs: number): void {
  recordPaymentStep(name, originMs, stepStartedAtMs, savePaymentWindowLogcat(name));
  clearBitkitLogcat();
}

function visiblePaymentControls(xml: string): string {
  const ids = [
    'GRAB',
    'PaymentRequestsBell',
    'PaymentRequestsSheet',
    'PaymentRequestConfirm',
    'PaymentRequestDetailsPay',
    'SendSuccess',
  ];
  const present = ids.filter((id) => xml.includes(id));
  if (/PaymentRequestPay-/.test(xml)) present.push('PaymentRequestPay');
  return present.length > 0 ? present.join(', ') : 'none';
}

async function notePaymentScreen(label: string): Promise<void> {
  const xml = await screenXml();
  console.log(`buyer: ${new Date().toISOString()} ${label}. On screen: ${visiblePaymentControls(xml)}.`);
}

async function paymentRequestVisible(): Promise<boolean> {
  if (await displayed('GRAB') || await displayed('PaymentRequestConfirm') || await displayed('PaymentRequestDetailsPay')) {
    return true;
  }
  const xml = await screenXml();
  return /PaymentRequestsSheet|PaymentRequestPay-|PaymentRequestDetailsScreen/.test(xml);
}

/**
 * Bitkit shows the bell as soon as a request is pending. If the confirmation closes while the
 * payment details are still pending, that request stays on the bell and Bitkit does not open
 * the sheet again. Paying it from the list is the retry Bitkit expects. The list stays closed
 * long enough for a confirmation that appears on its own to be used instead.
 */
const LIST_AFTER_BELL_MS = 75_000;

/**
 * Waits for the shop's payment request and completes it.
 * Each step has its own five-minute bound. Nothing here backgrounds Bitkit or pulls to refresh.
 * A Pay button that is already on screen is tapped, because that is the payment itself.
 */
export async function completeBitkitPayment(): Promise<void> {
  const origin = checkoutOrigin();
  clearBitkitLogcat();
  console.log(`buyer: ${new Date().toISOString()} waiting for the payment request. No refresh gesture is used.`);
  const requestStarted = Date.now();
  const requestDeadline = requestStarted + paymentStepTimeoutMs();
  let tappedDetailsPay = false;
  let tappedListPay = false;
  let openedList = false;
  let bellSeenAt: number | undefined;
  let nextNote = requestStarted + 30_000;
  while (Date.now() < requestDeadline) {
    if (await paymentRequestVisible()) {
      finishPaymentStep('buyer: payment request visible', origin, requestStarted);
      break;
    }
    if (Date.now() >= nextNote) {
      nextNote = Date.now() + 30_000;
      await notePaymentScreen('still waiting for a payment request');
    }
    if (!openedList && (await displayed('PaymentRequestsBell'))) {
      bellSeenAt ??= Date.now();
      const bellWaited = Date.now() - bellSeenAt;
      if (bellWaited >= LIST_AFTER_BELL_MS && !(await paymentRequestVisible())) {
        await tap('PaymentRequestsBell');
        openedList = true;
        console.log(
          'buyer: the confirmation sheet stayed closed after the bell. Paying the request in the list.',
        );
      }
    }
    if (await displayed('PubkyAuthAuthorize')) await pressAuthorizeUntilDismissed();
    const sheet = await dismissOneBlockingSheet();
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(1_000);
  }
  if (!(await paymentRequestVisible())) {
    await notePaymentScreen('payment request was not visible');
    savePaymentWindowLogcat('buyer: payment request missing');
    throw new Error('Bitkit did not show a payment request within the step limit after checkout.');
  }

  const sliderStarted = Date.now();
  const sliderDeadline = sliderStarted + paymentStepTimeoutMs();
  let nextSliderNote = sliderStarted + 30_000;
  while (Date.now() < sliderDeadline) {
    if (await grabReady()) {
      finishPaymentStep('buyer: slider enabled', origin, sliderStarted);
      break;
    }
    if (Date.now() >= nextSliderNote) {
      nextSliderNote = Date.now() + 30_000;
      await notePaymentScreen('slider is not enabled yet');
    }
    if (await displayed('ContinueAmount')) {
      await tap('ContinueAmount');
      continue;
    }
    if (!tappedDetailsPay && (await displayed('PaymentRequestDetailsPay'))) {
      await tap('PaymentRequestDetailsPay');
      tappedDetailsPay = true;
      console.log('buyer: tapped Pay on the request details. That control was already on screen.');
    } else if (!tappedListPay && (await clickSelector('android=new UiSelector().resourceIdMatches("PaymentRequestPay-.*")'))) {
      tappedListPay = true;
      console.log('buyer: tapped Pay on a request that was already on screen.');
    }
    const sheet = await dismissOneBlockingSheet();
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(1_000);
  }
  if (!(await grabReady())) {
    await notePaymentScreen('slider stayed disabled');
    savePaymentWindowLogcat('buyer: slider missing');
    throw new Error('Bitkit showed a payment request, but the slider did not become active within the step limit.');
  }

  const slideStarted = Date.now();
  await dragOnElement('GRAB', 'right', 0.95);
  finishPaymentStep('buyer: slide done', origin, slideStarted);

  const successStarted = Date.now();
  const successDeadline = successStarted + paymentStepTimeoutMs();
  let swipes = 1;
  while (Date.now() < successDeadline) {
    if (await displayed('SendSuccess')) {
      if (await displayed('Close')) await tap('Close');
      finishPaymentStep('buyer: Bitkit success', origin, successStarted);
      return;
    }
    if (swipes < 3 && (await grabReady()) && Date.now() - slideStarted > swipes * 20_000) {
      await dragOnElement('GRAB', 'right', 0.95);
      swipes += 1;
      console.log(`buyer: swiped the slider again (${swipes} of 3).`);
    }
    await driver.pause(1_000);
  }
  await notePaymentScreen('SendSuccess was not visible');
  savePaymentWindowLogcat('buyer: success missing');
  throw new Error('Bitkit did not show SendSuccess within the step limit after the slide.');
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

const ACTIVITY_CHECK_MS = 60_000;

/** Text on the newest home row. The home often sits on widgets, so older rows are not in the tree. */
function newestActivityRow(xml: string): { found: boolean; pending: boolean; label: string } {
  const start = xml.indexOf('resource-id="ActivityShort-0"');
  if (start < 0) return { found: false, pending: false, label: '' };
  const rest = xml.slice(start, start + 4000);
  const next = rest.indexOf('resource-id="ActivityShort-1"');
  const slice = next > 0 ? rest.slice(0, next) : rest.slice(0, 1800);
  const texts = [...slice.matchAll(/\btext="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((text) => text.trim().length > 0);
  const label = texts.slice(0, 6).join(' ').replace(/\s+/g, ' ').trim();
  return { found: true, pending: /confirms in/i.test(label), label };
}

/** The wallet home is back at the balance and the activity list, not the widgets below them. */
async function homeShowsActivityList(): Promise<boolean> {
  const xml = await screenXml();
  return xml.includes('resource-id="ActivityShort-0"') && xml.includes('TotalBalance');
}

/**
 * Sign-in used to fling the home down to the widgets. A downward swipe brings
 * the balance and activity list back. It starts below the top edge so it does
 * not pull to refresh.
 */
async function scrollHomeToActivity(deadline: number): Promise<void> {
  if (await displayed('Close')) await tap('Close');
  for (let attempt = 0; attempt < 8 && Date.now() < deadline; attempt += 1) {
    if (await homeShowsActivityList()) return;
    console.log('buyer: the home is below the activity list. Scrolling back to the top.');
    await swipeFullScreen('down', { downStartYPercent: 0.3, downEndYPercent: 0.78 });
    await driver.pause(500);
  }
}

/**
 * Looks at the newest activity row for at most a minute, after the web order has already passed.
 * The row is ActivityShort-0 on the wallet home. A missing row warns and does not fail.
 */
export async function notePurchaseActivity(): Promise<string> {
  const origin = checkoutPayClickedAtMs() ?? Date.now();
  const started = Date.now();
  clearBitkitLogcat();
  const mined = await mineRegtestBlocks(2);
  console.log(`buyer: mined ${mined.count} blocks after the web order passed (HTTP ${mined.status}).`);
  await scrollHomeToActivity(started + ACTIVITY_CHECK_MS);
  const row = newestActivityRow(await screenXml());
  if (row.found) {
    const name = row.pending ? 'buyer: tx still unconfirmed' : 'buyer: tx confirmed';
    recordPaymentStep(name, origin, started, savePaymentWindowLogcat(name));
    const detail = row.label ? ` Row said: ${row.label}.` : '';
    if (row.pending) {
      warnPurchase(`buyer: the newest activity row still says Confirms in.${detail} The web order already passed.`);
      return 'still unconfirmed';
    }
    console.log(`buyer: the newest activity row does not say Confirms in.${detail}`);
    return 'confirmed';
  }
  recordPaymentStep('buyer: tx check inconclusive', origin, started, savePaymentWindowLogcat('buyer: tx check inconclusive'));
  warnPurchase(
    'buyer: no activity row was in view after scrolling the home back to the top. The web order already passed.',
  );
  return 'not in view';
}
