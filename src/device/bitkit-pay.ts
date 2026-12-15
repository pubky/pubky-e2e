import { dragOnElement, elementById, getReceiveAddress, getTotalBalance, swipeFullScreen, tap } from '@bitkit/helpers/actions';
import {
  detectBitkitPaymentError,
  findPaymentRequestPayId,
  newestActivityRow,
  paymentPreparingSheetVisibleInXml,
  paymentSliderReadyInXml,
  verifyPaymentConfirmInXml,
  verifySendSuccessInXml,
  xmlHasDisplayedId,
  type ActivityRowSummary,
} from '../lib/bitkit-xml';
import { depositRegtestCoins, mineRegtestBlocks } from '../lib/blocktank';
import {
  getPaykitPath,
  markPaykitFailure,
  notePaykitBellVisible,
  notePaykitLogcatFindings,
  notePaykitPayTap,
  notePaykitPreparingSheetVisible,
  notePaykitSendSuccess,
  notePaykitSliderEnabled,
  recordPaykitStage,
  setPaykitPath,
  startPaykitLatency,
} from '../lib/paykit-latency';
import {
  PAYMENT_REQUEST_TIMEOUT_MS,
  PAYMENT_SLIDER_TIMEOUT_MS,
  PAYMENT_SUCCESS_TIMEOUT_MS,
  paymentStepTimeoutMs,
  recordPaymentStep,
} from '../lib/payment-timing';
import { logStepWarn, noteSyncMarker } from '../lib/videos';
import { checkoutPayClickedAtMs } from '../web/pages/checkout';
import { pressAuthorizeOnce } from './bitkit-auth';
import { clearBitkitLogcat, saveFullPaymentLogcatSlice, savePaymentWindowLogcat } from './bitkit-log';
import { dismissFromSource, revealWalletHome } from './bitkit-wallet';

const POLL_INTERVAL_MS = 2_000;

/**
 * When PaymentRequestsBell appears, Bitkit is usually running its own
 * presentNextIncomingPaykitPaymentRequest() to auto-show the bottom sheet.
 * Wait up to 45s for the auto-sheet to appear before concluding it was missed
 * and taking the single legitimate user path through the bell icon.
 */
const AUTO_SHEET_GRACE_MS = 45_000;
const PENDING_LIST_TIMEOUT_MS = 30_000;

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
  if (!(await displayed('TotalBalance-primary'))) {
    throw new Error('Bitkit wallet home balance was not visible after revealing home.');
  }
  const balance = await getTotalBalance();
  if (!Number.isFinite(balance) || balance < 0) {
    throw new Error(`Bitkit wallet home balance could not be parsed (got ${String(balance)}).`);
  }
  return balance;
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

function finishPaymentStep(
  name: string,
  originMs: number,
  stepStartedAtMs: number,
  extraNote?: string,
): void {
  recordPaymentStep(name, originMs, stepStartedAtMs, savePaymentWindowLogcat(name), extraNote);
}

function failPaymentStage(stage: string, xml: string, reason: string): never {
  notePaymentScreenFromXml(`${stage} failed`, xml);
  savePaymentWindowLogcat(`buyer: ${stage} failed`);
  markPaykitFailure(stage, reason);
  throw new Error(reason);
}

function failIfBitkitError(stage: string, xml: string): void {
  const err = detectBitkitPaymentError(xml);
  if (!err) return;
  failPaymentStage(stage, xml, `Bitkit showed a payment error during "${stage}": ${err}`);
}

function visiblePaymentControls(xml: string): string {
  const ids = [
    'GRAB',
    'SendConfirmation',
    'SendConfirmToggleDetails',
    'PaymentRequestsBell',
    'PaymentRequestsSheet',
    'PaymentRequestConfirm',
    'PaymentRequestPreparing',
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
  return xmlHasDisplayedId(xml, id);
}

function paymentRequestVisibleInXml(xml: string): boolean {
  return (
    xmlHasDisplayedId(xml, 'GRAB') ||
    xmlHasDisplayedId(xml, 'SendConfirmation') ||
    xmlHasDisplayedId(xml, 'PaymentRequestConfirm') ||
    xmlHasDisplayedId(xml, 'PaymentRequestPreparing') ||
    xmlHasDisplayedId(xml, 'PaymentRequestDetailsPay') ||
    xmlHasDisplayedId(xml, 'PaymentRequestsSheet') ||
    xmlHasDisplayedId(xml, 'PaymentRequestDetailsScreen') ||
    /<[^<>]+\bresource-id="PaymentRequestPay-[^"]+"[^<>]*\bdisplayed="true"/.test(xml)
  );
}

export type CompleteBitkitPaymentOptions = {
  orderIdPrefix?: string;
};

let prePaymentActivitySnapshot: ActivityRowSummary | undefined;

/** Captures ActivityShort-0 before Pay so notePurchaseActivity cannot pass on a stale row from an earlier run. */
export async function snapshotActivityBeforePayment(): Promise<ActivityRowSummary> {
  const xml = await screenXml();
  const row = newestActivityRow(xml);
  prePaymentActivitySnapshot = row.found ? row : undefined;
  return row;
}

/**
 * Waits patiently for the shop's Paykit payment request and completes it with one
 * deliberate interaction per step and zero retries.
 *
 * Path:
 * 1. Wait for auto-presented sheet OR PaymentRequestsBell (records "payment request received").
 * 2. If auto-sheet is shown (or appears within AUTO_SHEET_GRACE_MS), proceed directly (path=auto-sheet).
 * 3. Else tap PaymentRequestsBell ONCE -> pending list -> tap matching PaymentRequestPay ONCE (path=bell).
 * 4. Wait patiently for SendConfirmation / enabled GRAB (no reopen/re-tap; fail naming stage on timeout).
 * 5. Verify ReviewAmount-primary & PaymentRequestFor, wait for GRAB to settle, perform ONE slide,
 *    then wait patiently for SendSuccess and verify the sent amount.
 * Genuine Bitkit error screens fail fast immediately.
 */
export async function completeBitkitPayment(
  expectedSats: number,
  options?: CompleteBitkitPaymentOptions,
): Promise<void> {
  const origin = checkoutOrigin();
  startPaykitLatency(origin);
  clearBitkitLogcat();
  const initialXml = await screenXml();
  if (!prePaymentActivitySnapshot) {
    const row = newestActivityRow(initialXml);
    if (row.found) prePaymentActivitySnapshot = row;
  }
  console.log(`buyer: ${new Date().toISOString()} waiting for the payment request (sheet or PaymentRequestsBell). No refresh gesture or retry is used.`);

  try {
    await completeBitkitPaymentStages(origin, expectedSats, options);
  } finally {
    const findings = saveFullPaymentLogcatSlice(origin);
    notePaykitLogcatFindings(findings);
  }
}

async function completeBitkitPaymentStages(
  origin: number,
  expectedSats: number,
  options?: CompleteBitkitPaymentOptions,
): Promise<void> {
  // Stage 1: Wait for Paykit notification (auto-sheet OR PaymentRequestsBell)
  const receiveTimeoutMs = paymentStepTimeoutMs(PAYMENT_REQUEST_TIMEOUT_MS);
  const receiveStarted = Date.now();
  const receiveDeadline = receiveStarted + receiveTimeoutMs;
  let nextNote = receiveStarted + 30_000;
  let receivedVia: 'auto-sheet' | 'bell' | undefined;

  while (Date.now() < receiveDeadline) {
    const xml = await screenXml();
    failIfBitkitError('payment request received', xml);
    if (paymentRequestVisibleInXml(xml)) {
      receivedVia = 'auto-sheet';
      setPaykitPath('auto-sheet');
      const now = Date.now();
      if (paymentPreparingSheetVisibleInXml(xml)) {
        notePaykitPreparingSheetVisible(now);
      }
      recordPaykitStage('payment request received', origin, now, 'path=auto-sheet');
      finishPaymentStep('buyer: payment request received', origin, receiveStarted, 'path=auto-sheet');
      break;
    }
    if (xmlHasId(xml, 'PaymentRequestsBell') && (await displayed('PaymentRequestsBell'))) {
      receivedVia = 'bell';
      const now = Date.now();
      notePaykitBellVisible(now);
      recordPaykitStage('payment request received', origin, now, 'PaymentRequestsBell visible');
      finishPaymentStep('buyer: payment request received', origin, receiveStarted, 'PaymentRequestsBell visible');
      break;
    }
    if (Date.now() >= nextNote) {
      nextNote = Date.now() + 30_000;
      notePaymentScreenFromXml('still waiting for payment request (sheet or bell)', xml);
    }
    if (xmlHasId(xml, 'PubkyAuthAuthorize') && (await displayed('PubkyAuthAuthorize'))) {
      await pressAuthorizeOnce();
      continue;
    }
    const sheet = await dismissFromSource(xml);
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(POLL_INTERVAL_MS);
  }
  if (!receivedVia) {
    const waitedSec = Math.ceil((Date.now() - receiveStarted) / 1000);
    failPaymentStage(
      'payment request received',
      await screenXml(),
      `Stage "payment request received" timed out after ${waitedSec}s: neither auto-sheet nor PaymentRequestsBell appeared.`,
    );
  }

  // Stage 2: Navigate to payment request (auto-sheet if shown, else single bell -> Pay tap)
  const tapStarted = Date.now();
  if (receivedVia === 'bell') {
    const graceDeadline = tapStarted + AUTO_SHEET_GRACE_MS;
    let autoSheetAppeared = false;
    while (Date.now() < graceDeadline) {
      const xml = await screenXml();
      failIfBitkitError('payment request tap', xml);
      if (paymentRequestVisibleInXml(xml)) {
        autoSheetAppeared = true;
        setPaykitPath('auto-sheet');
        const now = Date.now();
        if (paymentPreparingSheetVisibleInXml(xml)) {
          notePaykitPreparingSheetVisible(now);
        }
        recordPaykitStage('payment request tap', tapStarted, now, 'path=auto-sheet (sheet appeared after bell)');
        finishPaymentStep('buyer: payment request tap', origin, tapStarted, 'path=auto-sheet');
        break;
      }
      await driver.pause(POLL_INTERVAL_MS);
    }
    if (!autoSheetAppeared) {
      setPaykitPath('bell');
      const graceWaitedMs = Date.now() - tapStarted;
      logStepWarn(
        'buyer: payment request bell fallback',
        graceWaitedMs,
        'Bitkit did not auto-present the payment sheet after PaymentRequestsBell appeared; opening pending payments list once',
      );
      await tap('PaymentRequestsBell');
      const listDeadline = Date.now() + PENDING_LIST_TIMEOUT_MS;
      let tappedPayId: string | undefined;
      while (Date.now() < listDeadline) {
        const xml = await screenXml();
        failIfBitkitError('payment request tap', xml);
        const payId = findPaymentRequestPayId(xml, expectedSats, { orderIdPrefix: options?.orderIdPrefix });
        if (payId && (await displayed(payId))) {
          await tap(payId);
          notePaykitPayTap(Date.now());
          tappedPayId = payId;
          console.log(`buyer: tapped ${payId} once in the pending payments list (path=bell).`);
          break;
        }
        await driver.pause(1_000);
      }
      if (!tappedPayId) {
        const waitedSec = Math.ceil((Date.now() - tapStarted) / 1000);
        failPaymentStage(
          'payment request tap',
          await screenXml(),
          `Stage "payment request tap" (path=bell) timed out after ${waitedSec}s: PaymentRequestPay button did not appear after tapping PaymentRequestsBell.`,
        );
      }
      const now = Date.now();
      recordPaykitStage('payment request tap', tapStarted, now, `path=bell; tapped ${tappedPayId}`);
      finishPaymentStep('buyer: payment request tap', origin, tapStarted, `path=bell; tapped ${tappedPayId}`);
    }
  } else {
    const now = Date.now();
    recordPaykitStage('payment request tap', tapStarted, now, 'path=auto-sheet');
    finishPaymentStep('buyer: payment request tap', origin, tapStarted, 'path=auto-sheet');
  }

  // Stage 3: Wait patiently for SendConfirmation / enabled GRAB (zero re-taps or bell reopens)
  const deliveryPath = getPaykitPath();
  const sliderTimeoutMs = paymentStepTimeoutMs(PAYMENT_SLIDER_TIMEOUT_MS);
  const sliderStarted = Date.now();
  const sliderDeadline = sliderStarted + sliderTimeoutMs;
  let nextSliderNote = sliderStarted + 30_000;
  let tappedDetailsPay = false;
  let tappedContinue = false;
  let sliderReady = false;
  let loggedPreparingSheet = false;

  while (Date.now() < sliderDeadline) {
    const xml = await screenXml();
    failIfBitkitError('SendConfirmation shown', xml);
    if (paymentPreparingSheetVisibleInXml(xml)) {
      const seenAt = Date.now();
      notePaykitPreparingSheetVisible(seenAt);
      if (!loggedPreparingSheet) {
        loggedPreparingSheet = true;
        console.log(
          `buyer: ${new Date(seenAt).toISOString()} preparing sheet visible (path=${deliveryPath}). On screen: ${visiblePaymentControls(xml)}.`,
        );
      }
    }
    if (paymentSliderReadyInXml(xml, expectedSats, options?.orderIdPrefix) && (await grabReady())) {
      const mismatch = verifyPaymentConfirmInXml(xml, expectedSats, options?.orderIdPrefix);
      if (mismatch) {
        failPaymentStage('SendConfirmation shown', xml, mismatch);
      }
      const now = Date.now();
      notePaykitPreparingSheetVisible(now);
      notePaykitSliderEnabled(now);
      recordPaykitStage('SendConfirmation shown', sliderStarted, now, `path=${deliveryPath}`);
      finishPaymentStep('buyer: SendConfirmation shown', origin, sliderStarted, `path=${deliveryPath}`);
      sliderReady = true;
      break;
    }
    if (Date.now() >= nextSliderNote) {
      nextSliderNote = Date.now() + 30_000;
      notePaymentScreenFromXml(`waiting for SendConfirmation/GRAB (path=${deliveryPath})`, xml);
    }
    if (!tappedContinue && xmlHasId(xml, 'ContinueAmount') && (await displayed('ContinueAmount'))) {
      await tap('ContinueAmount');
      tappedContinue = true;
      await driver.pause(500);
      continue;
    }
    if (!tappedDetailsPay && xmlHasId(xml, 'PaymentRequestDetailsPay') && (await displayed('PaymentRequestDetailsPay'))) {
      await tap('PaymentRequestDetailsPay');
      tappedDetailsPay = true;
      console.log(`buyer: tapped PaymentRequestDetailsPay once (path=${deliveryPath}).`);
      await driver.pause(800);
      continue;
    }
    const sheet = await dismissFromSource(xml);
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(POLL_INTERVAL_MS);
  }
  if (!sliderReady) {
    const xml = await screenXml();
    const waitedSec = Math.ceil((Date.now() - sliderStarted) / 1000);
    failPaymentStage(
      'SendConfirmation shown',
      xml,
      `Stage "SendConfirmation shown" (path=${deliveryPath}) timed out after ${waitedSec}s: GRAB slider did not become active. On screen: ${visiblePaymentControls(xml)}.`,
    );
  }

  // Stage 4: Wait for slider animation to settle, then perform ONE deliberate slide
  noteSyncMarker('payment-slider-visible');
  const settledX = await waitForGrabToSettle();
  console.log(`buyer: slider settled at x=${settledX ?? 'unknown'} (path=${deliveryPath}).`);

  const slideStarted = Date.now();
  await dragOnElement('GRAB', 'right', 0.95);
  const slideDoneAt = Date.now();
  recordPaykitStage('slider complete', slideStarted, slideDoneAt, `path=${deliveryPath}`);
  finishPaymentStep('buyer: slider complete', origin, slideStarted, `path=${deliveryPath}`);

  // Stage 5: Wait patiently for SendSuccess (zero re-swipes; fast-fail on payment error)
  const successTimeoutMs = paymentStepTimeoutMs(PAYMENT_SUCCESS_TIMEOUT_MS);
  const successStarted = Date.now();
  const successDeadline = successStarted + successTimeoutMs;
  let nextSuccessNote = successStarted + 30_000;
  while (Date.now() < successDeadline) {
    const xml = await screenXml();
    failIfBitkitError('payment sent', xml);
    if (xmlHasDisplayedId(xml, 'SendSuccess') || (await displayed('SendSuccess'))) {
      const successError = verifySendSuccessInXml(xml, expectedSats);
      if (successError && xmlHasDisplayedId(xml, 'SendSuccess')) {
        failPaymentStage('payment sent', xml, successError);
      }
      const now = Date.now();
      notePaykitSendSuccess(now);
      if (await displayed('Close')) await tap('Close');
      recordPaykitStage('payment sent', successStarted, now, `path=${deliveryPath}`);
      finishPaymentStep('buyer: payment sent', origin, successStarted, `path=${deliveryPath}`);
      return;
    }
    if (Date.now() >= nextSuccessNote) {
      nextSuccessNote = Date.now() + 30_000;
      notePaymentScreenFromXml(`waiting for SendSuccess (path=${deliveryPath})`, xml);
    }
    await driver.pause(1_500);
  }
  const finalXml = await screenXml();
  const waitedSec = Math.ceil((Date.now() - successStarted) / 1000);
  failPaymentStage(
    'payment sent',
    finalXml,
    `Stage "payment sent" (path=${deliveryPath}) timed out after ${waitedSec}s: SendSuccess did not appear after sliding GRAB. On screen: ${visiblePaymentControls(finalXml)}.`,
  );
}

async function screenXml(): Promise<string> {
  try {
    return await driver.getPageSource();
  } catch {
    return '';
  }
}

const ACTIVITY_CHECK_MS = 90_000;
const REGTEST_MINE_INTERVAL_MS = 15_000;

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
 * Polls the newest activity row (ActivityShort-0) for up to 90s while mining regtest blocks,
 * requiring a new outgoing confirmed row (distinct from the pre-payment snapshot) with
 * amountSats >= expectedSats. Throws on failure, timeout, or missing row.
 */
export async function notePurchaseActivity(
  expectedSats: number,
  snapshotOverride?: ActivityRowSummary,
): Promise<string> {
  const baseline = snapshotOverride ?? prePaymentActivitySnapshot;
  const origin = checkoutPayClickedAtMs() ?? Date.now();
  const started = Date.now();
  const deadline = started + ACTIVITY_CHECK_MS;
  clearBitkitLogcat();
  const mined = await mineRegtestBlocks(2);
  let lastMinedAt = Date.now();
  console.log(`buyer: mined ${mined.count} blocks after the web order passed (HTTP ${mined.status}).`);
  await scrollHomeToActivity(deadline);

  let lastRow: ActivityRowSummary = { found: false, pending: false, failed: false, outgoing: false, label: '' };
  while (Date.now() < deadline) {
    lastRow = newestActivityRow(await screenXml());
    const isNewRow = !baseline || !baseline.found || lastRow.label !== baseline.label;
    if (lastRow.found && isNewRow && lastRow.failed) {
      throw new Error(`Buyer outgoing transaction failed in Bitkit activity: ${lastRow.label}`);
    }
    const amountOk = lastRow.amountSats !== undefined && lastRow.amountSats >= expectedSats;
    if (lastRow.found && isNewRow && lastRow.outgoing && !lastRow.pending && amountOk) {
      recordPaymentStep('buyer: tx confirmed', origin, started, savePaymentWindowLogcat('buyer: tx confirmed'));
      const detail = lastRow.label ? ` Row said: ${lastRow.label}.` : '';
      console.log(`buyer: the newest activity row is confirmed.${detail}`);
      prePaymentActivitySnapshot = undefined;
      return 'confirmed';
    }
    if (Date.now() - lastMinedAt >= REGTEST_MINE_INTERVAL_MS) {
      const extra = await mineRegtestBlocks(2);
      lastMinedAt = Date.now();
      console.log(`buyer: mined ${extra.count} more regtest block(s) while waiting for confirmation (HTTP ${extra.status}).`);
    }
    await driver.pause(3_000);
  }

  prePaymentActivitySnapshot = undefined;
  if (lastRow.found) {
    recordPaymentStep('buyer: tx unconfirmed', origin, started, savePaymentWindowLogcat('buyer: tx unconfirmed'));
    const detail = lastRow.label ? ` Row said: ${lastRow.label}.` : '';
    const reason = baseline && lastRow.label === baseline.label
      ? `ActivityShort-0 still shows the pre-payment row after ${ACTIVITY_CHECK_MS / 1000}s.${detail}`
      : !lastRow.outgoing
        ? `ActivityShort-0 is not an outgoing payment after ${ACTIVITY_CHECK_MS / 1000}s.${detail}`
        : lastRow.amountSats === undefined || lastRow.amountSats < expectedSats
          ? `ActivityShort-0 amount (${lastRow.amountSats ?? 'unreadable'} sats) is below ${expectedSats} sats.${detail}`
          : `ActivityShort-0 did not confirm within ${ACTIVITY_CHECK_MS / 1000}s.${detail}`;
    throw new Error(reason);
  }
  recordPaymentStep('buyer: tx missing', origin, started, savePaymentWindowLogcat('buyer: tx missing'));
  throw new Error(`ActivityShort-0 was not in view after ${ACTIVITY_CHECK_MS / 1000}s.`);
}
