import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { redact } from '../lib/env';
import {
  filterPaykitLogcat,
  parsePaykitLogcatFindings,
  scrubPaykitLogcat,
  type PaykitLogcatFindings,
} from '../lib/paykit-logcat';
import { safeTraceLine, writePaykitTrace } from '../lib/paykit-trace';
import {
  extractSellerLogcatEvents,
  type SellerPreReinstallLogcatSummary,
} from '../lib/seller-readiness-diagnostics';
import { noteAuthLogExcerpt } from '../lib/videos';

const INTERESTING =
  /republish|Stopped waiting for Pubky identity republishing|Finished Paykit operation|queue=|work=|\b408\b|\b429\b|httprelay|inbox/i;

export function scrubBitkitLog(text: string): string {
  return redact(text)
    .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/\bBasic\s+\S+/gi, 'Basic [REDACTED]')
    .replace(/\b[A-Za-z0-9+/=]{40,}\b/g, '[REDACTED:TOKEN]');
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
  if (/[A-Za-z0-9+/=]{40,}/.test(cleaned)) return undefined;
  return cleaned;
}

function bitkitPid(): string | undefined {
  try {
    return execFileSync('adb', ['shell', 'pidof', 'to.bitkit.dev'], {
      encoding: 'utf8',
      timeout: 15_000,
    })
      .trim()
      .split(/\s+/)
      .find((value) => value.length > 0);
  } catch {
    return undefined;
  }
}

/** Logcat for the to.bitkit.dev process. The buffer is whatever has not been cleared. */
export function readBitkitLogcat(): string {
  const pid = bitkitPid();
  try {
    if (pid) {
      const text = execFileSync('adb', ['logcat', '-d', '-t', '4000', '--pid', pid], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return `to.bitkit.dev pid ${pid}\n${text}`;
    }
  } catch {
    // Fall through to a package-name filter.
  }
  try {
    const raw = execFileSync('adb', ['logcat', '-d', '-t', '4000'], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const lines = raw.split('\n').filter((line) => line.includes('to.bitkit.dev'));
    return lines.length > 0 ? lines.join('\n') : 'No to.bitkit.dev logcat lines were captured.\n';
  } catch {
    return 'logcat for to.bitkit.dev could not be read.\n';
  }
}

/** Drops older lines so the next dump is the auth window. */
export function clearBitkitLogcat(): void {
  try {
    execFileSync('adb', ['logcat', '-c'], { timeout: 10_000 });
  } catch {
    // The following dump may include lines from before the tap.
  }
}

/**
 * Saves the auth-window logcat on every attempt and keeps a short excerpt in timing.json.
 * The excerpt is redacted and limited to relay and Paykit timing lines.
 */
export function saveAuthWindowLogcat(journey: string): string[] {
  const scrubbed = scrubLogLinesForDisk(readBitkitLogcat());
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
    .filter((line) => INTERESTING.test(line))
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

/** Full logcat buffer for to.bitkit.dev without a tail line cap (for the payment window slice). */
export function readFullBitkitLogcat(): string {
  const pid = bitkitPid();
  try {
    if (pid) {
      const text = execFileSync('adb', ['logcat', '-d', '--pid', pid], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 32 * 1024 * 1024,
      });
      return `to.bitkit.dev pid ${pid}\n${text}`;
    }
  } catch {
    // Fall through to a package-name filter.
  }
  try {
    const raw = execFileSync('adb', ['logcat', '-d'], {
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 32 * 1024 * 1024,
    });
    const lines = raw.split('\n').filter((line) => line.includes('to.bitkit.dev'));
    return lines.length > 0 ? lines.join('\n') : 'No to.bitkit.dev logcat lines were captured.\n';
  } catch {
    return 'logcat for to.bitkit.dev could not be read.\n';
  }
}

/** Redacted Paykit, payment-request, LDK, and relay lines for one milestone window. */
export function savePaymentWindowLogcat(label: string): string[] {
  const raw = scrubBitkitLog(readBitkitLogcat())
    .split('\n')
    .map((line) => safeTraceLine(line))
    .filter((line) => line.length > 0 && !PAYMENT_NOISE.test(line) && !/[A-Za-z0-9+/=]{40,}/.test(line));
  const focused = raw.filter((line) => PAYMENT_FOCUS.test(line)).slice(-32);
  const ldk = raw.filter((line) => PAYMENT_LDK.test(line) && !PAYMENT_FOCUS.test(line)).slice(0, 8);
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
  const scrubbed = scrubPaykitLogcat(readFullBitkitLogcat());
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

/**
 * Captures the seller's full redacted Bitkit logcat (plus ActivityTaskManager /
 * ActivityManager foreground events for to.bitkit.dev) right before buyer wallet
 * reinstall (removeApp clears logcat and kills the seller process).
 */
export function saveSellerPreReinstallLogcat(): SellerPreReinstallLogcatSummary {
  const capturedAtIso = new Date().toISOString();
  const pid = bitkitPid();
  let topActivity: string | undefined;
  try {
    const rawTop = execFileSync('adb', ['shell', 'dumpsys', 'activity', 'activities'], {
      encoding: 'utf8',
      timeout: 15_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const resumed = rawTop
      .split('\n')
      .find((line) => /mResumedActivity|topResumedActivity/i.test(line));
    if (resumed) topActivity = safeTraceLine(resumed).slice(0, 140);
  } catch {
    // Top activity check is best-effort.
  }

  const appLogcat = readFullBitkitLogcat();
  let systemLifecycleLines = '';
  try {
    const rawSystem = execFileSync('adb', ['logcat', '-d', '-s', 'ActivityTaskManager:I', 'ActivityManager:I'], {
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    systemLifecycleLines = rawSystem
      .split('\n')
      .filter((line) => line.includes('to.bitkit.dev'))
      .join('\n');
  } catch {
    // System lifecycle filter is best-effort.
  }

  const combined = systemLifecycleLines
    ? `${appLogcat}\n--- system foreground/lifecycle (to.bitkit.dev) ---\n${systemLifecycleLines}\n`
    : appLogcat;
  const scrubbed = scrubLogLinesForDisk(scrubPaykitLogcat(combined));
  const directory = path.resolve('artifacts', 'diagnostics');
  fs.mkdirSync(directory, { recursive: true });
  const stamp = capturedAtIso.replace(/[:.]/g, '-');
  const fullPath = path.join(directory, `seller-pre-reinstall-${stamp}.logcat.txt`);
  fs.writeFileSync(fullPath, scrubbed.endsWith('\n') ? scrubbed : `${scrubbed}\n`, 'utf8');
  const artifactPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');

  const events = extractSellerLogcatEvents(scrubbed);
  const span = events.firstTimestamp && events.lastTimestamp ? `, span=${events.firstTimestamp}..${events.lastTimestamp}` : '';
  console.log(
    `STEP seller: pre-reinstall logcat saved (${events.totalLines} lines${span}${pid ? `, pid=${pid}` : ''} -> ${artifactPath}; ` +
      `publicToggle=${events.turningPublicPaymentsLines.length}, ` +
      `privateToggle=${events.turningPrivatePaymentsLines.length}, ` +
      `restorePending=${events.restorePendingLines.length}, ` +
      `paykitLifecycle=${events.paykitLifecycleLines.length})`,
  );
  for (const line of events.turningPublicPaymentsLines.slice(-6)) {
    console.log(`STEP seller: pre-reinstall logcat ${line}`);
  }

  return {
    capturedAtIso,
    totalLines: events.totalLines,
    artifactPath,
    ...(pid ? { bitkitPid: pid } : {}),
    ...(topActivity ? { topActivity } : {}),
    ...(events.firstTimestamp ? { firstTimestamp: events.firstTimestamp } : {}),
    ...(events.lastTimestamp ? { lastTimestamp: events.lastTimestamp } : {}),
    turningPublicPaymentsLines: events.turningPublicPaymentsLines,
    turningPrivatePaymentsLines: events.turningPrivatePaymentsLines,
    restorePendingLines: events.restorePendingLines,
    paykitLifecycleLines: events.paykitLifecycleLines,
  };
}
