import fs from 'node:fs';
import path from 'node:path';
import logger from '@wdio/logger';
import { elementById, restoreWallet, swipeFullScreen } from '@bitkit/helpers/actions';
import { clearBitkitLogcat, readBitkitLogcat, scrubBitkitLog } from './bitkit-log';
import { markRedaction, noteVideoReveal } from '../lib/videos';

/** Buttons that close a sheet covering the restored home. One click, then re-check. */
const SHEET_CLICKS = [
  'ReceivedTransactionButton',
  'TryAgainButton',
  'GetStartedButton',
  'UsdtIntroDecline',
  'BackupIntroViewCancel',
  'HighBalanceSheetContinue',
  'BackgroundPaymentsIntro-later',
  'MoveToSparkIntroLater',
  'UpdateSpendingBalanceLater',
  'UpdateSpendingBalanceDismiss',
  'SpendingBalanceUpdatedOk',
] as const;

/** Sheets the Bitkit helpers close with a downward swipe. */
const SHEET_SWIPES = ['QuickpayIntro-button', 'BackupIntroViewDescription'] as const;

const RESTORE_LOG =
  /vss|ldk|electrum|electrs|spark|breez|firebase|spending balance|channel|restore|GetStarted|MoveToSpark/i;

function sourceHas(xml: string, id: string): boolean {
  return xml.includes(`resource-id="${id}"`) || xml.includes(`content-desc="${id}"`);
}

async function pageSource(): Promise<string> {
  try {
    return await driver.getPageSource();
  } catch {
    return '';
  }
}

async function shown(id: string): Promise<boolean> {
  try {
    return await elementById(id).isDisplayed();
  } catch {
    return false;
  }
}

/**
 * Closes one sheet that is covering the wallet, then returns its id.
 * The page source narrows the candidates. A control is only tapped when it is actually displayed.
 */
export async function dismissOneBlockingSheet(): Promise<string | undefined> {
  return dismissFromSource(await pageSource());
}

async function homeShown(): Promise<boolean> {
  return (await shown('TotalBalance-primary')) || (await shown('Send'));
}

/** Polls until the balance is visible, dismissing whatever sheet is in front. */
export async function revealWalletHome(timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await homeShown()) return true;
    const dismissed = await dismissFromSource(await pageSource());
    if (!dismissed) await driver.pause(400);
  }
  return homeShown();
}

function moneyTexts(xml: string): string[] {
  const found: string[] = [];
  for (const match of xml.matchAll(/text="([^"]+)"[^>]*resource-id="MoneyText"/g)) {
    if (match[1]) found.push(match[1]);
  }
  return found;
}

/**
 * Records a Received Bitcoin sheet. Bitkit shows it for a mempool receive whose seen flag
 * was not restored. Confirmed receives should stay silent, so the warning says which it looked like.
 */
function warnReceivedBitcoinSheet(before: string, after: string): void {
  const flagged = globalThis as { __pubkyReceivedSheetWarned?: boolean };
  if (flagged.__pubkyReceivedSheetWarned) return;
  flagged.__pubkyReceivedSheetWarned = true;
  const amounts = moneyTexts(before);
  const amount = amounts.length > 0 ? amounts.join(' / ') : 'unknown';
  const confirms = /confirms in/i.test(before) || /confirms in/i.test(after);
  const activity = /ActivityShort|ActivitySavings/.test(before) || /ActivityShort|ActivitySavings/.test(after);
  const looked = confirms ? 'showed Confirms in' : activity ? 'did not show Confirms in' : 'was not in the tree';
  const line = `Received Bitcoin sheet during restore. Amount ${amount}. Activity row ${looked}.`;
  console.log(`::warning title=Received Bitcoin sheet::${line}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) fs.appendFileSync(summary, `- ${line}\n`);
  const directory = path.resolve('artifacts', 'restore');
  fs.mkdirSync(directory, { recursive: true });
  fs.appendFileSync(path.join(directory, 'received-sheet.txt'), `${line}\n`);
}

async function dismissReceivedBitcoinSheet(before: string): Promise<void> {
  await elementById('ReceivedTransactionButton').click();
  await driver.pause(600);
  warnReceivedBitcoinSheet(before, await pageSource());
  console.log('Bitkit sheet dismissed: ReceivedTransactionButton');
}

async function dismissFromSource(xml: string): Promise<string | undefined> {
  for (const id of SHEET_CLICKS) {
    if (!sourceHas(xml, id) || !(await shown(id))) continue;
    if (id === 'ReceivedTransactionButton') {
      await dismissReceivedBitcoinSheet(xml);
      return id;
    }
    await elementById(id).click();
    console.log(`Bitkit sheet dismissed: ${id}`);
    return id;
  }
  for (const id of SHEET_SWIPES) {
    if (!sourceHas(xml, id) || !(await shown(id))) continue;
    await swipeFullScreen('down');
    console.log(`Bitkit sheet swiped away: ${id}`);
    return id;
  }
  return undefined;
}

function listedIds(xml: string): string[] {
  const found = new Set<string>();
  for (const match of xml.matchAll(/(?:resource-id|content-desc)="([^"]+)"/g)) {
    const raw = match[1] ?? '';
    const id = raw.includes('/') ? (raw.split('/').pop() ?? raw) : raw;
    if (!id || id.startsWith('android:') || id.length > 80) continue;
    if (/seed|mnemonic|word|priv/i.test(id)) continue;
    found.add(id);
  }
  return [...found].slice(0, 30);
}

async function visibleControls(): Promise<string[]> {
  return listedIds(await pageSource());
}

/**
 * Writes the to.bitkit.dev process logcat when wallet setup times out.
 * The process filter keeps LDK lines from that app. Secret values are redacted.
 */
function restoreExcerpt(text: string): string[] {
  return scrubBitkitLog(text)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim().slice(0, 220))
    .filter((line) => line.length > 0 && RESTORE_LOG.test(line))
    .filter((line) => !/privatekey|mnemonic|pubkyauth|authorization|httprelay|inbox\/|secret=/i.test(line))
    .filter((line) => !/[A-Za-z0-9+/=]{40,}/.test(line))
    .slice(0, 40);
}

/** Writes a small restore note on every attempt, including when a later retry passes. */
export function saveRestoreNote(label: string, visible: string[]): void {
  const directory = path.resolve('artifacts', 'restore');
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'restore';
  const excerpt = restoreExcerpt(readBitkitLogcat());
  const body = [
    `label: ${label}`,
    `visible: ${visible.join(', ') || 'none of the known controls'}`,
    '',
    ...excerpt,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(directory, `${stamp}-${slug}.txt`), body);
  console.log(`Restore note ${slug}: visible ${visible.join(', ') || 'none'}. Log lines ${excerpt.length}.`);
  for (const line of excerpt.slice(0, 8)) console.log(line);
}

export function saveBitkitSetupLogcat(): void {
  saveRestoreNote('setup-timeout', []);
}

const activeWalletPath = path.resolve('artifacts', 'active-wallet.txt');

export function noteActiveWallet(role: string): void {
  fs.mkdirSync(path.dirname(activeWalletPath), { recursive: true });
  fs.writeFileSync(activeWalletPath, `${role}\n`);
}

export function activeWallet(): string | undefined {
  try {
    const role = fs.readFileSync(activeWalletPath, 'utf8').trim();
    return role || undefined;
  } catch {
    return undefined;
  }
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
  armSeedRedaction();
  logger.setLevel('webdriver', 'silent');
  logger.setMaskingPatterns(seed);
  clearBitkitLogcat();
  try {
    await restoreWallet(seed, { reinstall: true });
  } catch (error) {
    const revealed = await revealWalletHome();
    const visible = await visibleControls();
    saveRestoreNote(revealed ? 'restore-recovered' : 'restore-timeout', visible);
    if (!revealed) throw error;
    console.log('Bitkit home was behind a sheet. Continuing.');
  } finally {
    logger.setLevel('webdriver', 'info');
  }
  noteActiveWallet(role);
  const visible = await visibleControls();
  saveRestoreNote('restore-ok', visible);
}
