import fs from 'node:fs';
import { dragOnElement, elementById, getReceiveAddress, getTotalBalance, swipeFullScreen, tap } from '@bitkit/helpers/actions';
import {
  findPaymentRequestPayId,
  newestActivityRow,
  type ActivityRowSummary,
} from '../lib/bitkit-xml';
import { depositRegtestCoins, mineRegtestBlocks } from '../lib/blocktank';
import {
  PAYMENT_REQUEST_TIMEOUT_MS,
  PAYMENT_SLIDER_TIMEOUT_MS,
  PAYMENT_SUCCESS_TIMEOUT_MS,
  paymentStepTimeoutMs,
  recordPaymentStep,
} from '../lib/payment-timing';
import { logStepWarn, noteSyncMarker } from '../lib/videos';
import { checkoutPayClickedAtMs } from '../web/pages/checkout';
import { pressAuthorizeUntilDismissed } from './bitkit-auth';
import { clearBitkitLogcat, savePaymentWindowLogcat } from './bitkit-log';
import { dismissFromSource, revealWalletHome } from './bitkit-wallet';

const POLL_INTERVAL_MS = 2_000;

/**
 * Bitkit shows PaymentRequestsBell as soon as a Paykit request is pending, while its
 * initial presentIncomingPaymentRequestOrStop() runs PKARR/Noise resolution and LDK fee
 * calculation (~10-15s on CI). Tapping PaymentRequestPay while isPresentingPaymentRequest
 * is still true collides with it in AppViewModel, so give it 25s before falling back.
 */
const LIST_AFTER_BELL_MS = 25_000;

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
  await revealWalletHome(10_000);
  if (!(await displayed('TotalBalance-primary'))) {
    await scrollHomeToActivity(Date.now() + 10_000);
  }
  try {
    const balance = await getTotalBalance();
    if (!Number.isFinite(balance) || balance < 0) return 0;
    return balance;
  } catch {
    if (!(await displayed('TotalBalance-primary'))) {
      throw new Error('Bitkit wallet home balance was not visible after revealing home.');
    }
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

async function grabLocation(): Promise<{ x: number; y: number } | undefined> {
  try {
    const element = elementById('GRAB');
    if (!(await element.isDisplayed())) return undefined;
    return await element.getLocation();
  } catch {
    return undefined;
  }
}

/** Waits until the slider thumb stops moving across two reads so the first swipe does not miss an animating sheet. */
async function waitForGrabToSettle(timeoutMs = 3_000): Promise<number | undefined> {
  const deadline = Date.now() + timeoutMs;
  let previous = await grabLocation();
  while (Date.now() < deadline) {
    await driver.pause(350);
    const current = await grabLocation();
    if (previous && current && Math.abs(current.x - previous.x) <= 2 && Math.abs(current.y - previous.y) <= 2) {
      return current.x;
    }
    previous = current;
  }
  return previous?.x;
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

function notePaymentScreenFromXml(label: string, xml: string): void {
  console.log(`buyer: ${new Date().toISOString()} ${label}. On screen: ${visiblePaymentControls(xml)}.`);
}

function xmlHasId(xml: string, id: string): boolean {
  return xml.includes(`resource-id="${id}"`) || xml.includes(`content-desc="${id}"`);
}

function paymentRequestVisibleInXml(xml: string): boolean {
  return (
    xmlHasId(xml, 'GRAB') ||
    xmlHasId(xml, 'PaymentRequestConfirm') ||
    xmlHasId(xml, 'PaymentRequestDetailsPay') ||
    /PaymentRequestsSheet|PaymentRequestPay-|PaymentRequestDetailsScreen/.test(xml)
  );
}

/**
 * Waits for the shop's payment request and completes it.
 * Nothing here backgrounds Bitkit or pulls to refresh.
 * A Pay button that is already on screen is tapped, because that is the payment itself.
 */
export async function completeBitkitPayment(expectedSats?: number): Promise<void> {
  const origin = checkoutOrigin();
  clearBitkitLogcat();
  console.log(`buyer: ${new Date().toISOString()} waiting for the payment request. No refresh gesture is used.`);
  const requestStarted = Date.now();
  const requestDeadline = requestStarted + paymentStepTimeoutMs(PAYMENT_REQUEST_TIMEOUT_MS);
  let tappedDetailsPay = false;
  let tappedListPay = false;
  let openedList = false;
  let bellSeenAt: number | undefined;
  let nextNote = requestStarted + 30_000;
  let requestFound = false;

  while (Date.now() < requestDeadline) {
    const xml = await screenXml();
    if (paymentRequestVisibleInXml(xml)) {
      finishPaymentStep('buyer: payment request visible', origin, requestStarted);
      requestFound = true;
      break;
    }
    if (Date.now() >= nextNote) {
      nextNote = Date.now() + 30_000;
      notePaymentScreenFromXml('still waiting for a payment request', xml);
    }
    if (!openedList && xmlHasId(xml, 'PaymentRequestsBell') && (await displayed('PaymentRequestsBell'))) {
      bellSeenAt ??= Date.now();
      const bellWaited = Date.now() - bellSeenAt;
      if (bellWaited >= LIST_AFTER_BELL_MS) {
        logStepWarn(
          'buyer: payment request bell fallback',
          bellWaited,
          'Bitkit payment request stayed behind PaymentRequestsBell without auto-presenting SendConfirmation',
        );
        await tap('PaymentRequestsBell');
        openedList = true;
        await driver.pause(600);
        continue;
      }
    }
    if (xmlHasId(xml, 'PubkyAuthAuthorize') && (await displayed('PubkyAuthAuthorize'))) {
      await pressAuthorizeUntilDismissed();
      continue;
    }
    const sheet = await dismissFromSource(xml);
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(POLL_INTERVAL_MS);
  }
  if (!requestFound) {
    const xml = await screenXml();
    notePaymentScreenFromXml('payment request was not visible', xml);
    savePaymentWindowLogcat('buyer: payment request missing');
    throw new Error('Bitkit did not show a payment request within the step limit after checkout.');
  }

  const sliderStarted = Date.now();
  const sliderDeadline = sliderStarted + paymentStepTimeoutMs(PAYMENT_SLIDER_TIMEOUT_MS);
  let nextSliderNote = sliderStarted + 30_000;
  let sliderReady = false;
  let tappedListPayAt: number | undefined;
  let reopenedListFromBell = false;

  while (Date.now() < sliderDeadline) {
    const xml = await screenXml();
    if (xmlHasId(xml, 'GRAB') && (await grabReady())) {
      finishPaymentStep('buyer: slider enabled', origin, sliderStarted);
      sliderReady = true;
      break;
    }
    if (Date.now() >= nextSliderNote) {
      nextSliderNote = Date.now() + 30_000;
      notePaymentScreenFromXml('slider is not enabled yet', xml);
    }
    if (xmlHasId(xml, 'ContinueAmount') && (await displayed('ContinueAmount'))) {
      await tap('ContinueAmount');
      await driver.pause(500);
      continue;
    }
    if (!tappedDetailsPay && xmlHasId(xml, 'PaymentRequestDetailsPay') && (await displayed('PaymentRequestDetailsPay'))) {
      await tap('PaymentRequestDetailsPay');
      tappedDetailsPay = true;
      console.log('buyer: tapped Pay on the request details. That control was already on screen.');
      await driver.pause(800);
      continue;
    }
    const payId = !tappedListPay ? findPaymentRequestPayId(xml, expectedSats) : undefined;
    if (payId && (await displayed(payId))) {
      await tap(payId);
      tappedListPay = true;
      tappedListPayAt = Date.now();
      console.log(`buyer: tapped ${payId} in the payment requests list.`);
      await driver.pause(800);
      continue;
    }
    if (
      tappedListPayAt &&
      !reopenedListFromBell &&
      Date.now() - tappedListPayAt >= 35_000 &&
      xmlHasId(xml, 'PaymentRequestsBell') &&
      !xmlHasId(xml, 'GRAB') &&
      !xmlHasId(xml, 'SendConfirmation') &&
      (await displayed('PaymentRequestsBell'))
    ) {
      const waitSinceTapMs = Date.now() - tappedListPayAt;
      reopenedListFromBell = true;
      tappedListPay = false;
      logStepWarn(
        'buyer: payment request bell reopen',
        waitSinceTapMs,
        'Bitkit beginPaymentRequest/isPresentingPaymentRequest race dismissed PaymentRequestsSheet without opening SendConfirmation; reopening PaymentRequestsBell once',
      );
      await tap('PaymentRequestsBell');
      await driver.pause(600);
      continue;
    }
    const sheet = await dismissFromSource(xml);
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(POLL_INTERVAL_MS);
  }
  if (!sliderReady) {
    const xml = await screenXml();
    notePaymentScreenFromXml('slider stayed disabled', xml);
    savePaymentWindowLogcat('buyer: slider missing');
    throw new Error('Bitkit showed a payment request, but the slider did not become active within the step limit.');
  }

  noteSyncMarker('payment-slider-visible');
  const settledX = await waitForGrabToSettle();
  console.log(`buyer: slider settled at x=${settledX ?? 'unknown'}.`);

  const slideStarted = Date.now();
  await dragOnElement('GRAB', 'right', 0.95);
  finishPaymentStep('buyer: slide done', origin, slideStarted);

  const successStarted = Date.now();
  const successDeadline = successStarted + paymentStepTimeoutMs(PAYMENT_SUCCESS_TIMEOUT_MS);
  let swipes = 1;
  let lastSwipeAt = Date.now();
  let loggedCompletedThumb = false;
  while (Date.now() < successDeadline) {
    if (await displayed('SendSuccess')) {
      if (await displayed('Close')) await tap('Close');
      finishPaymentStep('buyer: Bitkit success', origin, successStarted);
      return;
    }
    if (swipes < 3 && Date.now() - lastSwipeAt >= 3_000 && (await grabReady())) {
      const location = await grabLocation();
      if (location && location.x > 400) {
        if (!loggedCompletedThumb) {
          loggedCompletedThumb = true;
          console.log(`buyer: slider thumb is already at x=${location.x} (broadcast in flight). Not re-swiping.`);
        }
      } else if (location && location.x < 200) {
        await dragOnElement('GRAB', 'right', 0.95);
        swipes += 1;
        lastSwipeAt = Date.now();
        console.log(`buyer: slider thumb stayed at x=${location.x}. Swiped again (${swipes} of 3).`);
      }
    }
    await driver.pause(1_000);
  }
  notePaymentScreenFromXml('SendSuccess was not visible', await screenXml());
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

/** The wallet home is back at the balance and the activity list, not the widgets below them. */
function homeShowsActivityListInXml(xml: string): boolean {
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
    if (homeShowsActivityListInXml(await screenXml())) return;
    console.log('buyer: the home is below the activity list. Scrolling back to the top.');
    await swipeFullScreen('down', { downStartYPercent: 0.3, downEndYPercent: 0.78 });
    await driver.pause(500);
  }
}

/**
 * Polls the newest activity row (ActivityShort-0) for up to 60s after mining 2 blocks,
 * waiting for Electrum to sync confirmation. A missing or still-pending row warns and does not fail.
 */
export async function notePurchaseActivity(): Promise<string> {
  const origin = checkoutPayClickedAtMs() ?? Date.now();
  const started = Date.now();
  const deadline = started + ACTIVITY_CHECK_MS;
  clearBitkitLogcat();
  const mined = await mineRegtestBlocks(2);
  console.log(`buyer: mined ${mined.count} blocks after the web order passed (HTTP ${mined.status}).`);
  await scrollHomeToActivity(deadline);

  let lastRow: ActivityRowSummary = { found: false, pending: false, outgoing: false, label: '' };
  while (Date.now() < deadline) {
    lastRow = newestActivityRow(await screenXml());
    if (lastRow.found && !lastRow.pending) {
      recordPaymentStep('buyer: tx confirmed', origin, started, savePaymentWindowLogcat('buyer: tx confirmed'));
      const detail = lastRow.label ? ` Row said: ${lastRow.label}.` : '';
      console.log(`buyer: the newest activity row is confirmed.${detail}`);
      return 'confirmed';
    }
    await driver.pause(3_000);
  }

  if (lastRow.found) {
    recordPaymentStep('buyer: tx still unconfirmed', origin, started, savePaymentWindowLogcat('buyer: tx still unconfirmed'));
    const detail = lastRow.label ? ` Row said: ${lastRow.label}.` : '';
    warnPurchase(`buyer: the newest activity row still says Confirms in after 60s.${detail} The web order already passed.`);
    return 'still unconfirmed';
  }
  recordPaymentStep('buyer: tx check inconclusive', origin, started, savePaymentWindowLogcat('buyer: tx check inconclusive'));
  warnPurchase(
    'buyer: no activity row was in view after scrolling the home back to the top. The web order already passed.',
  );
  return 'not in view';
}
