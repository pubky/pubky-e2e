import { dragOnElement, elementById, getReceiveAddress, getTotalBalance, swipeFullScreen, tap } from '@bitkit/helpers/actions';
import { parseSatsText, type ActivityRowSummary } from '../lib/bitkit-xml';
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
import { dismissOneBlockingSheet, revealWalletHome } from './bitkit-wallet';
import { diagnosticVisiblePaymentControls } from './diagnostics';

const POLL_INTERVAL_MS = 2_000;

/**
 * When PaymentRequestsBell appears, Bitkit is usually running its own
 * presentNextIncomingPaykitPaymentRequest() to auto-show the bottom sheet.
 * Wait up to 45s for the auto-sheet to appear before concluding it was missed
 * and taking the single legitimate user path through the bell icon.
 */
const AUTO_SHEET_GRACE_MS = 45_000;
const PENDING_LIST_TIMEOUT_MS = 30_000;

const PAYMENT_ERROR_ID_PATTERN = '^(SendError|SendErrorScreen|TransactionFailed|PaymentFailed|TryAgainButton)$';
const PAYMENT_SHEET_ID_PATTERN =
  '^(GRAB|SendConfirmation|PaymentRequestConfirm|PaymentRequestPreparing|PaymentRequestDetailsPay|PaymentRequestsSheet|PaymentRequestDetailsScreen|PaymentRequestPay-.+)$';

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

type WdioReadableElement = ReturnType<typeof elementById> | WebdriverIO.Element;

async function elementTexts(root: WdioReadableElement): Promise<string[]> {
  const el = (await root) as WebdriverIO.Element;
  const texts: string[] = [];
  const own = (await el.getText().catch(() => '')).trim();
  if (own) texts.push(own);
  try {
    const children = await el.$$('android.widget.TextView');
    for (const child of children) {
      const value = (await child.getText().catch(() => '')).trim();
      if (value) texts.push(value);
    }
  } catch {
    // Ignore when element has no child TextViews or detached mid-read.
  }
  return texts;
}

async function readMoneySatsInElement(root: WdioReadableElement): Promise<number | undefined> {
  const el = (await root) as WebdriverIO.Element;
  for (const id of ['MoneyPrimary', 'MoneyText']) {
    const money = el.$(`android=new UiSelector().resourceId("${id}")`);
    if (await money.isDisplayed().catch(() => false)) {
      for (const text of await elementTexts(money)) {
        const parsed = parseSatsText(text);
        if (parsed !== undefined) return parsed;
      }
    }
  }
  for (const text of await elementTexts(el)) {
    const parsed = parseSatsText(text);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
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

async function notePaymentScreen(label: string): Promise<void> {
  const controls = await diagnosticVisiblePaymentControls();
  console.log(`buyer: ${new Date().toISOString()} ${label}. On screen: ${controls}.`);
}

async function failPaymentStage(stage: string, reason: string): Promise<never> {
  await notePaymentScreen(`${stage} failed`);
  savePaymentWindowLogcat(`buyer: ${stage} failed`);
  markPaykitFailure(stage, reason);
  throw new Error(reason);
}

async function detectPaymentErrorOnDevice(): Promise<string | undefined> {
  const errorNode = driver.$(`android=new UiSelector().resourceIdMatches("${PAYMENT_ERROR_ID_PATTERN}")`);
  if (!(await errorNode.isDisplayed().catch(() => false))) return undefined;
  const rawId = (await errorNode.getAttribute('resource-id').catch(() => '')) ?? 'PaymentError';
  const id = rawId.includes('/') ? (rawId.split('/').pop() ?? rawId) : rawId;
  const texts = (await elementTexts(errorNode)).slice(0, 4).join(' ');
  return texts ? `${id}: ${texts}` : id;
}

async function failIfBitkitError(stage: string): Promise<void> {
  const err = await detectPaymentErrorOnDevice();
  if (!err) return;
  await failPaymentStage(stage, `Bitkit showed a payment error during "${stage}": ${err}`);
}

async function isPaymentRequestVisibleOnDevice(): Promise<boolean> {
  return driver
    .$(`android=new UiSelector().resourceIdMatches("${PAYMENT_SHEET_ID_PATTERN}")`)
    .isDisplayed()
    .catch(() => false);
}

async function isPreparingSheetVisibleOnDevice(): Promise<boolean> {
  return (await displayed('PaymentRequestPreparing')) || (await displayed('PaymentRequestConfirm'));
}

async function findMatchingPayButtonIdOnDevice(
  expectedSats: number,
  orderIdPrefix?: string,
): Promise<string | undefined> {
  let rows: Awaited<ReturnType<typeof driver.$$>>;
  try {
    rows = await driver.$$('android=new UiSelector().resourceIdMatches("^PaymentRequestRow-.+$")');
  } catch {
    return undefined;
  }
  for (const row of rows) {
    const rawId = (await row.getAttribute('resource-id').catch(() => '')) ?? '';
    const rowId = rawId.includes('/') ? (rawId.split('/').pop() ?? rawId) : rawId;
    if (!rowId.startsWith('PaymentRequestRow-')) continue;
    const uuid = rowId.slice('PaymentRequestRow-'.length);
    const payId = `PaymentRequestPay-${uuid}`;
    const payBtn = row.$(`android=new UiSelector().resourceId("${payId}")`);
    if (!(await payBtn.isDisplayed().catch(() => false))) continue;
    const texts = await elementTexts(row);
    const joined = texts.join(' ');
    if (!/pubky shop/i.test(joined)) continue;
    if (orderIdPrefix && !joined.toLowerCase().includes(orderIdPrefix.toLowerCase())) continue;
    const moneyNode = row.$('android=new UiSelector().resourceId("MoneyPrimary")');
    if (!(await moneyNode.isDisplayed().catch(() => false))) continue;
    const moneySats = await readMoneySatsInElement(moneyNode);
    if (moneySats !== expectedSats) continue;
    return payId;
  }
  return undefined;
}

async function verifyPaymentConfirmOnDevice(
  expectedSats: number,
  orderIdPrefix?: string,
): Promise<string | undefined> {
  if (!(await displayed('PaymentRequestConfirm'))) return undefined;
  const amountNode = elementById('ReviewAmount-primary');
  const amountSats = (await amountNode.isDisplayed().catch(() => false))
    ? await readMoneySatsInElement(amountNode)
    : undefined;
  if (amountSats !== expectedSats) {
    return `PaymentRequestConfirm ReviewAmount-primary was ${amountSats ?? 'unreadable'} sats, expected ${expectedSats} sats.`;
  }
  const forNode = elementById('PaymentRequestFor');
  const requestFor = (await forNode.isDisplayed().catch(() => false))
    ? (await elementTexts(forNode)).join(' ').replace(/\s+/g, ' ').trim()
    : '';
  if (!/pubky shop/i.test(requestFor)) {
    return `PaymentRequestConfirm PaymentRequestFor was "${requestFor || 'missing'}", expected Pubky Shop.`;
  }
  if (orderIdPrefix && !requestFor.toLowerCase().includes(orderIdPrefix.toLowerCase())) {
    return `PaymentRequestConfirm PaymentRequestFor was "${requestFor}", expected order prefix "${orderIdPrefix}".`;
  }
  return undefined;
}

async function isPaymentSliderReadyOnDevice(
  expectedSats: number,
  orderIdPrefix?: string,
): Promise<boolean> {
  if (!(await grabReady())) return false;
  if (await displayed('PaymentRequestConfirm')) {
    if (!(await displayed('SendConfirmToggleDetails'))) return false;
    const mismatch = await verifyPaymentConfirmOnDevice(expectedSats, orderIdPrefix);
    if (mismatch) return false;
  }
  return true;
}

async function verifySendSuccessOnDevice(expectedSats: number): Promise<string | undefined> {
  const success = elementById('SendSuccess');
  if (!(await success.isDisplayed().catch(() => false))) {
    return 'SendSuccess is not displayed.';
  }
  const amountSats = await readMoneySatsInElement(success);
  if (amountSats !== undefined && amountSats < expectedSats) {
    return `SendSuccess displayed ${amountSats} sats, below expected ${expectedSats} sats.`;
  }
  return undefined;
}

async function readNewestActivityRowOnDevice(): Promise<ActivityRowSummary> {
  const row = elementById('ActivityShort-0');
  if (!(await row.isDisplayed().catch(() => false))) {
    return { found: false, pending: false, failed: false, outgoing: false, label: '' };
  }
  const texts = await elementTexts(row);
  const label = texts.join(' ').replace(/\s+/g, ' ').trim();
  const failed = /\b(failed|rejected|error)\b/i.test(label);
  const pending = /\b(confirms in|pending|unconfirmed|confirming)\b/i.test(label) || failed;
  const outgoing = /\bsent\b/i.test(label) || /(?:^|\s)-\s*\d/.test(label);
  let amountSats = await readMoneySatsInElement(row);
  if (amountSats === undefined) {
    for (let index = 0; index < texts.length; index += 1) {
      if (texts[index] === '-' || texts[index] === '+') {
        const next = texts[index + 1];
        if (next) {
          amountSats = parseSatsText(next);
          if (amountSats !== undefined) break;
        }
      }
    }
  }
  return { found: true, pending, failed, outgoing, label, amountSats };
}

export type CompleteBitkitPaymentOptions = {
  orderIdPrefix?: string;
};

let prePaymentActivitySnapshot: ActivityRowSummary | undefined;

/** Captures ActivityShort-0 before Pay so notePurchaseActivity cannot pass on a stale row from an earlier run. */
export async function snapshotActivityBeforePayment(): Promise<ActivityRowSummary> {
  const row = await readNewestActivityRowOnDevice();
  prePaymentActivitySnapshot = row.found ? row : undefined;
  return row;
}

/**
 * Waits patiently for the shop's Paykit payment request and completes it with one
 * deliberate interaction per step and zero retries.
 */
export async function completeBitkitPayment(
  expectedSats: number,
  options?: CompleteBitkitPaymentOptions,
): Promise<void> {
  const origin = checkoutOrigin();
  startPaykitLatency(origin);
  clearBitkitLogcat();
  if (!prePaymentActivitySnapshot) {
    const row = await readNewestActivityRowOnDevice();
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
    await failIfBitkitError('payment request received');
    if (await isPaymentRequestVisibleOnDevice()) {
      receivedVia = 'auto-sheet';
      setPaykitPath('auto-sheet');
      const now = Date.now();
      if (await isPreparingSheetVisibleOnDevice()) {
        notePaykitPreparingSheetVisible(now);
      }
      recordPaykitStage('payment request received', origin, now, 'path=auto-sheet');
      finishPaymentStep('buyer: payment request received', origin, receiveStarted, 'path=auto-sheet');
      break;
    }
    if (await displayed('PaymentRequestsBell')) {
      receivedVia = 'bell';
      const now = Date.now();
      notePaykitBellVisible(now);
      recordPaykitStage('payment request received', origin, now, 'PaymentRequestsBell visible');
      finishPaymentStep('buyer: payment request received', origin, receiveStarted, 'PaymentRequestsBell visible');
      break;
    }
    if (Date.now() >= nextNote) {
      nextNote = Date.now() + 30_000;
      await notePaymentScreen('still waiting for payment request (sheet or bell)');
    }
    if (await displayed('PubkyAuthAuthorize')) {
      await pressAuthorizeOnce();
      continue;
    }
    const sheet = await dismissOneBlockingSheet();
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(POLL_INTERVAL_MS);
  }
  if (!receivedVia) {
    const waitedSec = Math.ceil((Date.now() - receiveStarted) / 1000);
    await failPaymentStage(
      'payment request received',
      `Stage "payment request received" timed out after ${waitedSec}s: neither auto-sheet nor PaymentRequestsBell appeared.`,
    );
  }

  // Stage 2: Navigate to payment request (auto-sheet if shown, else single bell -> Pay tap)
  const tapStarted = Date.now();
  if (receivedVia === 'bell') {
    const graceDeadline = tapStarted + AUTO_SHEET_GRACE_MS;
    let autoSheetAppeared = false;
    while (Date.now() < graceDeadline) {
      await failIfBitkitError('payment request tap');
      if (await isPaymentRequestVisibleOnDevice()) {
        autoSheetAppeared = true;
        setPaykitPath('auto-sheet');
        const now = Date.now();
        if (await isPreparingSheetVisibleOnDevice()) {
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
        await failIfBitkitError('payment request tap');
        const payId = await findMatchingPayButtonIdOnDevice(expectedSats, options?.orderIdPrefix);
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
        await failPaymentStage(
          'payment request tap',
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
    await failIfBitkitError('SendConfirmation shown');
    if (await isPreparingSheetVisibleOnDevice()) {
      const seenAt = Date.now();
      notePaykitPreparingSheetVisible(seenAt);
      if (!loggedPreparingSheet) {
        loggedPreparingSheet = true;
        await notePaymentScreen(`preparing sheet visible (path=${deliveryPath})`);
      }
    }
    if (await isPaymentSliderReadyOnDevice(expectedSats, options?.orderIdPrefix)) {
      const mismatch = await verifyPaymentConfirmOnDevice(expectedSats, options?.orderIdPrefix);
      if (mismatch) {
        await failPaymentStage('SendConfirmation shown', mismatch);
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
      await notePaymentScreen(`waiting for SendConfirmation/GRAB (path=${deliveryPath})`);
    }
    if (!tappedContinue && (await displayed('ContinueAmount'))) {
      await tap('ContinueAmount');
      tappedContinue = true;
      await driver.pause(500);
      continue;
    }
    if (!tappedDetailsPay && (await displayed('PaymentRequestDetailsPay'))) {
      await tap('PaymentRequestDetailsPay');
      tappedDetailsPay = true;
      console.log(`buyer: tapped PaymentRequestDetailsPay once (path=${deliveryPath}).`);
      await driver.pause(800);
      continue;
    }
    const sheet = await dismissOneBlockingSheet();
    if (sheet) console.log(`buyer: a sheet was covering the payment: ${sheet}`);
    await driver.pause(POLL_INTERVAL_MS);
  }
  if (!sliderReady) {
    const waitedSec = Math.ceil((Date.now() - sliderStarted) / 1000);
    const controls = await diagnosticVisiblePaymentControls();
    await failPaymentStage(
      'SendConfirmation shown',
      `Stage "SendConfirmation shown" (path=${deliveryPath}) timed out after ${waitedSec}s: GRAB slider did not become active. On screen: ${controls}.`,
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
    await failIfBitkitError('payment sent');
    if (await displayed('SendSuccess')) {
      const successError = await verifySendSuccessOnDevice(expectedSats);
      if (successError) {
        await failPaymentStage('payment sent', successError);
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
      await notePaymentScreen(`waiting for SendSuccess (path=${deliveryPath})`);
    }
    await driver.pause(1_500);
  }
  const waitedSec = Math.ceil((Date.now() - successStarted) / 1000);
  const controls = await diagnosticVisiblePaymentControls();
  await failPaymentStage(
    'payment sent',
    `Stage "payment sent" (path=${deliveryPath}) timed out after ${waitedSec}s: SendSuccess did not appear after sliding GRAB. On screen: ${controls}.`,
  );
}

const ACTIVITY_CHECK_MS = 90_000;
const REGTEST_MINE_INTERVAL_MS = 15_000;

/** The wallet home is back at the balance and the activity list, not the widgets below them. */
async function homeShowsActivityListOnDevice(): Promise<boolean> {
  return (await displayed('ActivityShort-0')) && (await displayed('TotalBalance-primary'));
}

/**
 * Sign-in used to fling the home down to the widgets. A downward swipe brings
 * the balance and activity list back. It starts below the top edge so it does
 * not pull to refresh.
 */
async function scrollHomeToActivity(deadline: number): Promise<void> {
  if (await displayed('Close')) await tap('Close');
  for (let attempt = 0; attempt < 8 && Date.now() < deadline; attempt += 1) {
    if (await homeShowsActivityListOnDevice()) return;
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
    lastRow = await readNewestActivityRowOnDevice();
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
    throw new Error(
      `Buyer outgoing transaction did not confirm with at least ${expectedSats} sats within 90s.${detail}`,
    );
  }
  throw new Error('ActivityShort-0 was not visible in Bitkit after payment, so the outgoing transaction could not be verified.');
}
