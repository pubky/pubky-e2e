import fs from 'node:fs';
import path from 'node:path';
import logger from '@wdio/logger';
import { elementById, restoreWallet, swipeFullScreen } from '@bitkit/helpers/actions';
import {
  clearBitkitLogcat,
  logBitkitDiagnosticLines,
  readFullBitkitLogcat,
} from './bitkit-log';
import {
  extractBitkitDiagnosticLines,
  isBitkitDiagnosticLine,
  redactBitkitDiagnosticLine,
  scrubPaykitLogcat,
  type BitkitDiagnosticLine,
} from '../lib/paykit-logcat';
import { diagnosticVisibleRestoreControls } from './diagnostics';
import {
  isAndroidRecording,
  logStepWarn,
  markRedaction,
  noteVideoReveal,
  startAndroidRecording,
  stopAndroidRecording,
} from '../lib/videos';

/** Buttons that close a non-error intro/info sheet covering the restored home. One click, then re-check. */
const SHEET_CLICKS = [
  'ReceivedTransactionButton',
  'UsdtIntroDecline',
  'BackupIntroViewCancel',
  'HighBalanceSheetContinue',
  'BackgroundPaymentsIntro-later',
] as const;

/** Sheets the Bitkit helpers close with a downward swipe. */
const SHEET_SWIPES = ['QuickpayIntro-button', 'BackupIntroViewDescription'] as const;

const RESTORE_LOG = /vss|ldk|electrum|electrs|spark|breez|firebase|spending balance|channel|restore|GetStarted/i;

const SHEET_CLICK_PATTERN = `^(${SHEET_CLICKS.join('|')})$`;
const SHEET_SWIPE_PATTERN = `^(${SHEET_SWIPES.join('|')})$`;

async function shown(id: string): Promise<boolean> {
  try {
    return await elementById(id).isDisplayed();
  } catch {
    return false;
  }
}

async function matchingControlId(pattern: string): Promise<string | undefined> {
  try {
    const el = driver.$(`android=new UiSelector().resourceIdMatches("${pattern}")`);
    if (!(await el.isDisplayed())) return undefined;
    const raw = (await el.getAttribute('resource-id')) ?? '';
    return raw.includes('/') ? (raw.split('/').pop() ?? raw) : raw;
  } catch {
    return undefined;
  }
}

/**
 * Closes one non-error intro/info sheet covering the wallet using direct resource-id
 * element locators (no page-source XML scan), then returns its id.
 */
export async function dismissOneBlockingSheet(): Promise<string | undefined> {
  const clickId = await matchingControlId(SHEET_CLICK_PATTERN);
  if (clickId) {
    if (clickId === 'ReceivedTransactionButton') {
      await dismissReceivedBitcoinSheet();
      return clickId;
    }
    await elementById(clickId).click();
    console.log(`Bitkit sheet dismissed: ${clickId}`);
    return clickId;
  }
  const swipeId = await matchingControlId(SHEET_SWIPE_PATTERN);
  if (swipeId) {
    await swipeFullScreen('down');
    console.log(`Bitkit sheet swiped away: ${swipeId}`);
    return swipeId;
  }
  return undefined;
}

async function homeShown(): Promise<boolean> {
  return (await shown('TotalBalance-primary')) || (await shown('Send'));
}

/** Polls until the balance is visible, dismissing whatever sheet is in front. */
export async function revealWalletHome(timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await homeShown()) return true;
    const dismissed = await dismissOneBlockingSheet();
    if (!dismissed) await driver.pause(400);
  }
  return homeShown();
}

/**
 * Records a Received Bitcoin sheet. Bitkit shows it for a mempool receive whose seen flag
 * was not restored. Confirmed receives should stay silent, so the warning says which it looked like.
 */
export function warnReceivedBitcoinSheet(amount = 'unknown', looked = 'not checked'): void {
  const flagged = globalThis as { __pubkyReceivedSheetWarned?: boolean };
  if (flagged.__pubkyReceivedSheetWarned) return;
  flagged.__pubkyReceivedSheetWarned = true;
  const line = `Received Bitcoin sheet during restore. Amount ${amount}. Activity row ${looked}.`;
  console.log(`::warning title=Received Bitcoin sheet::${line}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) fs.appendFileSync(summary, `- ${line}\n`);
  const directory = path.resolve('artifacts', 'restore');
  fs.mkdirSync(directory, { recursive: true });
  fs.appendFileSync(path.join(directory, 'received-sheet.txt'), `${line}\n`);
}

(globalThis as { __pubkyWarnReceivedBitcoinSheet?: typeof warnReceivedBitcoinSheet }).__pubkyWarnReceivedBitcoinSheet =
  warnReceivedBitcoinSheet;

async function dismissReceivedBitcoinSheet(): Promise<void> {
  const amount = await elementById('MoneyText').getText().catch(() => 'unknown');
  await elementById('ReceivedTransactionButton').click();
  await driver.pause(600);
  const hasActivity = await shown('ActivityShort-0');
  warnReceivedBitcoinSheet(amount || 'unknown', hasActivity ? 'present' : 'not visible');
  console.log('Bitkit sheet dismissed: ReceivedTransactionButton');
}

async function visibleControls(): Promise<string[]> {
  return diagnosticVisibleRestoreControls();
}

/**
 * Writes the to.bitkit.dev process logcat when wallet setup times out.
 * The process filter keeps LDK lines from that app. Secret values are redacted.
 */
function restoreExcerpt(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => RESTORE_LOG.test(line) || isBitkitDiagnosticLine(line))
    .map((line) => redactBitkitDiagnosticLine(line).slice(0, 360))
    .filter((line) => line.length > 0)
    .filter((line) => !/authorization|httprelay|inbox\//i.test(line))
    .slice(-120);
}

export type RestoreNoteResult = {
  excerpt: string[];
  diagnostics: BitkitDiagnosticLine[];
};

/**
 * Writes a restore note and full scrubbed restore logcat to artifacts/restore/,
 * and surfaces restore-timeout / KeepContactPaymentsOnUseCase STEP/WARN lines.
 */
export function saveRestoreNote(label: string, visible: string[], role?: string): RestoreNoteResult {
  const directory = path.resolve('artifacts', 'restore');
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const scopedLabel = role ? `${role} ${label}` : label;
  const slug = scopedLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'restore';
  const fullLogcat = readFullBitkitLogcat();
  logBitkitDiagnosticLines(scopedLabel, fullLogcat);
  const diagnostics = extractBitkitDiagnosticLines(fullLogcat);
  const scrubbedFull = scrubPaykitLogcat(fullLogcat);
  fs.writeFileSync(
    path.join(directory, `${stamp}-${slug}.logcat.txt`),
    scrubbedFull.endsWith('\n') ? scrubbedFull : `${scrubbedFull}\n`,
  );
  const excerpt = restoreExcerpt(fullLogcat);
  const body = [
    `label: ${scopedLabel}`,
    `visible: ${visible.join(', ') || 'none of the known controls'}`,
    '',
    ...excerpt,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(directory, `${stamp}-${slug}.txt`), body);
  console.log(`Restore note ${slug}: visible ${visible.join(', ') || 'none'}. Log lines ${excerpt.length}.`);
  for (const line of excerpt.slice(0, 8)) console.log(line);
  return { excerpt, diagnostics };
}

export function saveBitkitSetupLogcat(): void {
  saveRestoreNote('setup-timeout', [], 'signup');
}

let currentWalletRole: string | undefined;
let walletHomeAtMs: number | undefined;

export function noteActiveWallet(role: string): void {
  currentWalletRole = role;
  walletHomeAtMs = Date.now();
}

export function activeWallet(): string | undefined {
  return currentWalletRole;
}

/**
 * Conditionally dismisses Bitkit's delayed UsdtIntro sheet (UsdtIntroSheet.kt:
 * testTag="UsdtIntro", decline button testTag="UsdtIntroDecline") if it is
 * currently displayed. Taps UsdtIntroDecline once, asserts UsdtIntro is gone,
 * and logs a STEP line with whether the sheet appeared and how long after
 * wallet home. No blind taps, no retries, no generic back presses.
 */
export async function dismissUsdtIntroIfShown(journey: string): Promise<boolean> {
  const sinceHomeMs = walletHomeAtMs !== undefined ? Date.now() - walletHomeAtMs : undefined;
  const sinceHomeLabel =
    sinceHomeMs !== undefined ? `${(sinceHomeMs / 1000).toFixed(1)}s after wallet home` : 'wallet home time unknown';
  const sheetShown = await shown('UsdtIntro');
  const declineShown = sheetShown || (await shown('UsdtIntroDecline'));
  if (!declineShown) {
    console.log(`STEP ${journey}: usdt-intro sheet not shown (${sinceHomeLabel})`);
    return false;
  }
  const decline = elementById('UsdtIntroDecline');
  if (!(await decline.isDisplayed().catch(() => false))) {
    throw new Error(`UsdtIntro sheet is visible (${sinceHomeLabel}) but UsdtIntroDecline control is not displayed.`);
  }
  await decline.click();
  await elementById('UsdtIntro').waitForDisplayed({ reverse: true, timeout: 10_000 });
  console.log(`STEP ${journey}: usdt-intro sheet appeared (${sinceHomeLabel}) and dismissed via UsdtIntroDecline`);
  return true;
}

/** The vendored restore calls this only while seed words are on screen. */
function armSeedRedaction(): void {
  let openedAt: number | undefined;
  (globalThis as { __pubkySeedRedaction?: (phase: 'start' | 'end') => void }).__pubkySeedRedaction = (phase) => {
    if (phase === 'start') {
      // Screen recording timestamps lag the wall clock, so the cut has to start early.
      openedAt = Date.now() - 12_000;
      return;
    }
    if (openedAt === undefined) return;
    const start = openedAt;
    openedAt = undefined;
    markRedaction('android', start, Date.now() + 3_000, 'seed entry removed');
    noteVideoReveal(Date.now());
  };
}

/**
 * Restores a named wallet. Command logs are silenced so the mnemonic is not written
 * to the runner log. Only the seed-entry frames are marked for removal.
 * A wallet that is already loaded is left as it is.
 */
export async function restoreWalletFromSeed(seed: string, role = 'wallet'): Promise<void> {
  if (activeWallet() === role) {
    console.log(`Bitkit already has the ${role} wallet loaded. Skipping restore.`);
    return;
  }
  const wasRecording = isAndroidRecording();
  if (wasRecording) {
    await stopAndroidRecording();
  }
  const restoreStartedAt = Date.now();
  armSeedRedaction();
  logger.setLevel('webdriver', 'silent');
  logger.setMaskingPatterns(seed);
  const priorRole = activeWallet();
  clearBitkitLogcat(priorRole ? `${priorRole} before ${role} restore` : `before ${role} restore`);
  try {
    await restoreWallet(seed, { reinstall: true });
  } catch (error) {
    const visible = await visibleControls();
    const { excerpt, diagnostics } = saveRestoreNote('restore-failed', visible, role);
    // Final policy: fail fast on Bitkit's restore error screen (WalletRestoreErrorView / TryAgainButton)
    // and log it as a Bitkit finding. Never tap Try Again.
    if (visible.includes('TryAgainButton') || (error instanceof Error && error.message.includes('WalletRestoreErrorView'))) {
      const timeoutLine =
        diagnostics.find((entry) => /waitForRestoreIfNeeded\s+timeout/i.test(entry.message))?.message
        ?? excerpt.find((line) => /waitForRestoreIfNeeded\s+timeout/i.test(line));
      const detail = timeoutLine ? ` Logcat: ${timeoutLine}.` : '';
      const finding = `Bitkit finding (${role}): wallet restore hit WalletRestoreErrorView ("SPENDING BALANCE ERROR", TryAgainButton) while waiting for GetStartedButton (failed fast; never tapping Try Again).${detail}`;
      console.log(`::warning title=Bitkit restore finding::${finding}`);
      const summary = process.env.GITHUB_STEP_SUMMARY;
      if (summary) {
        fs.appendFileSync(summary, `- ${finding}\n`);
      }
    }
    throw error;
  } finally {
    logger.setLevel('webdriver', 'info');
    markRedaction('android', restoreStartedAt, Date.now(), 'seed entry removed');
    noteVideoReveal(Date.now());
    if (wasRecording) {
      await startAndroidRecording();
    }
  }
  noteActiveWallet(role);
  const restoreDurationMs = Date.now() - restoreStartedAt;
  if (restoreDurationMs > 60_000) {
    logStepWarn(
      `${role}: restore wallet slow`,
      restoreDurationMs,
      `Bitkit wallet restore took ${Math.ceil(restoreDurationMs / 1000)}s (limit 300s).`,
    );
  }
  const visible = await visibleControls();
  saveRestoreNote('restore-ok', visible, role);
}
