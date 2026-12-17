import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../lib/env';
import {
  extractBitkitDiagnosticLines,
  filterPaykitLogcat,
  isBitkitDiagnosticLine,
  parsePaykitLogcatFindings,
  scrubPaykitLogcat,
  type BitkitDiagnosticLine,
  type PaykitLogcatFindings,
} from '../lib/paykit-logcat';
import { safeTraceLine, writePaykitTrace } from '../lib/paykit-trace';
import { noteAuthLogExcerpt } from '../lib/videos';

const INTERESTING =
  /republish|Stopped waiting for Pubky identity republishing|Finished Paykit operation|queue=|work=|\b408\b|\b429\b|httprelay|inbox/i;

const LONG_TOKEN_PATTERN = /\b(?=[A-Za-z0-9+/]*[0-9+/])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g;
const LONG_TOKEN_TEST = /\b(?=[A-Za-z0-9+/]*[0-9+/])[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/;

const BITKIT_FALLBACK_LINE =
  /to\.bitkit\.dev|\b(?:APP|AppViewModel|PrivatePaykitRepo|PaykitSdkService|PaykitPaymentRequestRepo|KeepContactPaymentsOnUseCase|BackupRepo|LightningRepo|WalletViewModel|AndroidRuntime|FATAL EXCEPTION)\b|Bitkit|Paykit/i;

const emittedDiagnosticLines = new Set<string>();
let logcatBufferExpanded = false;

/** Clears the in-memory deduplication set (called when logcat is cleared or switching wallet roles). */
export function clearEmittedBitkitDiagnostics(): void {
  emittedDiagnosticLines.clear();
}

/**
 * Surfaces newly seen Bitkit restore-timeout, restore-pending, and
 * KeepContactPaymentsOnUseCase lines as redacted STEP / STEP WARN lines with
 * their in-text logcat timestamps (pubkeys shortened to 8-char prefixes).
 * WARN lines also emit a GitHub Actions warning annotation and step summary bullet.
 */
export function logBitkitDiagnosticLines(scope: string, rawLogcat: string): BitkitDiagnosticLine[] {
  const lines = extractBitkitDiagnosticLines(rawLogcat);
  const emitted: BitkitDiagnosticLine[] = [];
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  for (const entry of lines) {
    if (emittedDiagnosticLines.has(entry.message)) continue;
    emittedDiagnosticLines.add(entry.message);
    emitted.push(entry);
    const prefix = entry.level === 'WARN' ? `STEP WARN ${scope}: bitkit-logcat` : `STEP ${scope}: bitkit-logcat`;
    console.log(`${prefix} ${entry.message}`);
    if (entry.level === 'WARN') {
      console.log(`::warning title=Bitkit diagnostic (${scope})::${entry.message}`);
      if (summaryPath) {
        try {
          fs.appendFileSync(summaryPath, `- Bitkit diagnostic (${scope}): ${entry.message}\n`);
        } catch {
          // Non-fatal if GITHUB_STEP_SUMMARY is not writable.
        }
      }
    }
  }
  return emitted;
}

export function scrubBitkitLog(text: string): string {
  return redact(text)
    .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bBasic\s+\S+/gi, 'Basic [REDACTED]')
    .replace(/\b(seed[=:\s]+).*$/gim, '$1[REDACTED:SEED]')
    .replace(/\b(secret[=:\s]+)\S+/gi, '$1[REDACTED:SECRET]')
    .replace(/\b(?:xprv|tprv)[1-9A-HJ-NP-Za-km-z]{20,}\b/g, '[REDACTED:XPRV]')
    .replace(LONG_TOKEN_PATTERN, '[REDACTED:TOKEN]');
}

function scrubLogLinesForDisk(text: string): string {
  return scrubBitkitLog(text)
    .split('\n')
    .filter((line) => !/privatekey|presharedkey|mnemonic|seed phrase/i.test(line))
    .join('\n');
}

function safeExcerptLine(line: string): string | undefined {
  const cleaned = scrubBitkitLog(line).replace(/\s+/g, ' ').trim().slice(0, 220);
  if (!cleaned) return undefined;
  if (/privatekey|presharedkey|mnemonic|seed phrase|authorization|pubkyauth/i.test(cleaned)) return undefined;
  if (LONG_TOKEN_TEST.test(cleaned)) return undefined;
  return cleaned;
}

function ensureLogcatBufferSize(): void {
  if (logcatBufferExpanded) return;
  logcatBufferExpanded = true;
  try {
    execFileSync('adb', ['logcat', '-G', '16M'], { timeout: 10_000 });
  } catch {
    // Best-effort; some emulators or Android builds may reject -G.
  }
}

function bitkitPids(): string[] {
  try {
    return execFileSync('adb', ['shell', 'pidof', 'to.bitkit.dev'], {
      encoding: 'utf8',
      timeout: 15_000,
    })
      .trim()
      .split(/\s+/)
      .filter((value) => /^\d+$/.test(value));
  } catch {
    return [];
  }
}

export function filterFallbackLogcat(raw: string): string {
  const lines = raw
    .split('\n')
    .filter((line) => BITKIT_FALLBACK_LINE.test(line) || isBitkitDiagnosticLine(line));
  return lines.length > 0 ? `${lines.join('\n')}\n` : 'No to.bitkit.dev logcat lines were captured.\n';
}

function readLogcatForBitkit(tailLines?: number): string {
  ensureLogcatBufferSize();
  const tailArgs = tailLines ? ['-t', String(tailLines)] : [];
  const maxBuffer = tailLines ? 8 * 1024 * 1024 : 32 * 1024 * 1024;
  const pids = bitkitPids();
  if (pids.length > 0) {
    const sections: string[] = [];
    for (const pid of pids) {
      try {
        const text = execFileSync('adb', ['logcat', '-d', ...tailArgs, '--pid', pid], {
          encoding: 'utf8',
          timeout: 30_000,
          maxBuffer,
        });
        sections.push(`to.bitkit.dev pid ${pid}\n${text}`);
      } catch {
        // Fall through if --pid fails on this device.
      }
    }
    if (sections.length > 0) return sections.join('\n');
  }
  try {
    const raw = execFileSync('adb', ['logcat', '-d', ...tailArgs], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer,
    });
    return filterFallbackLogcat(raw);
  } catch {
    return 'logcat for to.bitkit.dev could not be read.\n';
  }
}

/** Logcat tail for the to.bitkit.dev process. The buffer is whatever has not been cleared. */
export function readBitkitLogcat(): string {
  return readLogcatForBitkit(4000);
}

/**
 * Flushes any unseen Bitkit diagnostic lines from the current buffer, resets deduplication,
 * expands the logcat ring buffer to 16M (best-effort), and clears older lines so the next
 * dump covers the upcoming window without losing lines between checkpoints.
 */
export function clearBitkitLogcat(scope?: string): void {
  const flushScope = scope ? `${scope} pre-clear` : 'pre-clear';
  logBitkitDiagnosticLines(flushScope, readFullBitkitLogcat());
  clearEmittedBitkitDiagnostics();
  ensureLogcatBufferSize();
  try {
    execFileSync('adb', ['logcat', '-c'], { timeout: 10_000 });
  } catch {
    // The following dump may include lines from before the tap.
  }
}

/**
 * Saves the auth-window logcat on every attempt and keeps a short excerpt in timing.json.
 * The excerpt is redacted and limited to relay, Paykit timing, and Bitkit diagnostic lines.
 */
export function saveAuthWindowLogcat(journey: string): string[] {
  const raw = readFullBitkitLogcat();
  logBitkitDiagnosticLines(`${journey} auth`, raw);
  const scrubbed = scrubLogLinesForDisk(raw);
  const directory = path.resolve('artifacts', 'device');
  fs.mkdirSync(directory, { recursive: true });
  const slug = journey.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'auth';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(directory, `${stamp}-${slug}-auth.logcat.txt`);
  fs.writeFileSync(file, scrubbed.endsWith('\n') ? scrubbed : `${scrubbed}\n`);
  const excerpt = scrubbed
    .split('\n')
    .map((line) => safeExcerptLine(line))
    .filter((line): line is string => Boolean(line))
    .filter((line) => INTERESTING.test(line) || isBitkitDiagnosticLine(line))
    .slice(0, 40);
  noteAuthLogExcerpt(journey, excerpt);
  console.log(
    excerpt.length > 0
      ? `${journey}: auth logcat excerpt has ${excerpt.length} relay or Paykit lines.`
      : `${journey}: auth logcat had no republish, Paykit queue, or relay 408/429 lines.`,
  );
  return excerpt;
}

const PAYMENT_FOCUS =
  /Paykit|payment request|PaymentRequest|allPaymentRequests|readPaymentRequests|inbox|httprelay|homeserver|republish|Sending |broadcast|\b(408|429|500|502|503)\b/i;
const PAYMENT_LDK = /Incremental sync of primary|Sync of Lightning wallet finished|SyncCompleted/i;
const PAYMENT_NOISE = /Fee rate estimation|Fee rate cache|timer_tick_occurred|Created PSBT|OnionMessage|PeerManager/i;

/** Full logcat buffer for to.bitkit.dev without a tail line cap. */
export function readFullBitkitLogcat(): string {
  return readLogcatForBitkit();
}

/** Redacted Paykit, payment-request, LDK, and relay lines for one milestone window. */
export function savePaymentWindowLogcat(label: string): string[] {
  const fullRaw = readFullBitkitLogcat();
  logBitkitDiagnosticLines(label, fullRaw);
  const raw = scrubBitkitLog(fullRaw)
    .split('\n')
    .map((line) => safeTraceLine(line))
    .filter((line) => line.length > 0 && !PAYMENT_NOISE.test(line) && !LONG_TOKEN_TEST.test(line));
  const focused = raw.filter((line) => PAYMENT_FOCUS.test(line) || isBitkitDiagnosticLine(line)).slice(-32);
  const ldk = raw
    .filter((line) => PAYMENT_LDK.test(line) && !PAYMENT_FOCUS.test(line) && !isBitkitDiagnosticLine(line))
    .slice(0, 8);
  const lines = [...focused, ...ldk];
  writePaykitTrace(label, [`${new Date().toISOString()} ${label}`, ...lines]);
  return lines;
}

/**
 * Captures the full payment-window Bitkit logcat (request sent through SendSuccess)
 * on every run, writes both the full redacted slice and the pkdns-free filtered slice
 * into artifacts/paykit/, and returns parsed Paykit findings for latency reporting.
 */
export function saveFullPaymentLogcatSlice(referenceMs = Date.now()): PaykitLogcatFindings {
  const fullRaw = readFullBitkitLogcat();
  logBitkitDiagnosticLines('payment-window', fullRaw);
  const scrubbed = scrubPaykitLogcat(fullRaw);
  const filtered = filterPaykitLogcat(scrubbed);
  const directory = path.resolve('artifacts', 'paykit');
  fs.mkdirSync(directory, { recursive: true });
  const fullPath = path.join(directory, 'paykit-payment-window.logcat.txt');
  const filteredPath = path.join(directory, 'paykit-payment-filtered.logcat.txt');
  fs.writeFileSync(fullPath, scrubbed.endsWith('\n') ? scrubbed : `${scrubbed}\n`);
  fs.writeFileSync(filteredPath, filtered || 'No matching Paykit/AppViewModel logcat lines were captured.\n');
  const findings = parsePaykitLogcatFindings(filtered || scrubbed, referenceMs);
  console.log(
    `Paykit full logcat saved (${scrubbed.split('\n').length} lines full, ${filtered ? filtered.trimEnd().split('\n').length : 0} lines filtered; resolveMs=${findings.resolveMs ?? 'none'}, rejections=${findings.presentationRejections.length}, ops=${findings.paykitOpQueueSummary.length}).`,
  );
  return findings;
}
