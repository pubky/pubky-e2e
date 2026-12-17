import { redact } from './env';

export type PaykitOpQueueStats = {
  op: string;
  count: number;
  avgQueueMs: number;
  maxQueueMs: number;
  avgWorkMs: number;
  maxWorkMs: number;
};

export type PaykitLogcatFindings = {
  resolveMs?: number;
  dispatchMs?: number;
  preparationLoggedAt?: string;
  preparationLoggedAtMs?: number;
  preparationStartedAt?: string;
  preparationStartedAtMs?: number;
  presentationRejections: string[];
  paykitOpQueueSummary: PaykitOpQueueStats[];
};

export type BitkitDiagnosticLine = {
  level: 'STEP' | 'WARN';
  timestamp?: string;
  message: string;
};

export const BITKIT_RESTORE_TIMEOUT_PATTERN =
  /waitForRestoreIfNeeded\s+timeout|Waiting for node to run before executing\b|Full restore (?:starting|completed|failed)|Restore (?:success for:\s*['"]?WALLET['"]?|failed)|WalletRestoreError|Wallet backup restoration is incomplete/i;

export const BITKIT_RESTORE_PENDING_PATTERN =
  /WalletRestoreState|WalletBackupRestorePendingError|requireWalletRestoreComplete/i;

export const BITKIT_KEEP_PAYMENTS_PATTERN =
  /KeepContactPaymentsOnUseCase|Turning (?:private|public) payments on|Failed to turn (?:private|public) payments on|Profile has no private payment access/i;

export const BITKIT_DIAGNOSTIC_WARN_PATTERN =
  /waitForRestoreIfNeeded\s+timeout|Failed to turn (?:private|public) payments on|WalletBackupRestorePendingError|WalletRestoreError|Full restore failed|Restore failed|Wallet backup restoration is incomplete/i;

export function isBitkitDiagnosticLine(line: string): boolean {
  return (
    BITKIT_RESTORE_TIMEOUT_PATTERN.test(line)
    || BITKIT_RESTORE_PENDING_PATTERN.test(line)
    || BITKIT_KEEP_PAYMENTS_PATTERN.test(line)
  );
}

const SENSITIVE_DROP_LINE = /\b(privatekey|presharedkey|mnemonic|seed\s+phrase)\b/i;
const BARE_ZBASE32_PUBKEY =
  /\b(?=[ybndrfg8ejkmcpqxot1uwisza345h769]*[13456789])([ybndrfg8ejkmcpqxot1uwisza345h769]{8})[ybndrfg8ejkmcpqxot1uwisza345h769]{44}\b/gi;
const LONG_TOKEN_PATTERN = /\b(?=[A-Za-z0-9+/]*[0-9+/])[A-Za-z0-9+/]{38,}={0,2}(?![A-Za-z0-9+/=])/g;

const PKDNS_SPAM = /pubky::actors::pkdns|Resolving homeserver\b.*via PKARR/i;
const FILTERED_NOISE =
  /Fee rate estimation|Fee rate cache|timer_tick_occurred|Created PSBT|OnionMessage|PeerManager/i;
const FILTERED_KEEP =
  /\b(?:APP|AppViewModel|PrivatePaykitRepo|PaykitSdkService|PaykitPaymentRequestRepo|KeepContactPaymentsOnUseCase)\b|Paykit|PaymentRequest|payment request|resolveMs=|dispatchMs=|Finished Paykit operation|logPresentationRejection|presentation reject|isPaymentRequestPresentationBlocked|canPrepareSend|automaticPendingRequests|locallyPaidRequestIds|dismissedPreparingRequestIds|PrivateLinkPending|EndpointNotPayable|NotOpened|markPresented|allowance/i;
const PRESENTATION_REJECTION =
  /logPresentationRejection|presentation\s+reject|isPaymentRequestPresentationBlocked|canPrepareSend|automaticPendingRequests|locallyPaidRequestIds|dismissedPreparingRequestIds|PrivateLinkPending|EndpointNotPayable|NotOpened|markPresented|skipping\s+(?:auto[- ]?present|incoming|payment\s+request)|blocked\s+(?:auto[- ]?present|incoming|payment\s+request|presentation)|allowance\s+updat/i;

/**
 * Redacts secrets from a single Bitkit diagnostic logcat line while shortening
 * 52-char Pubky z-base32 pubkeys to their 8-character prefix for correlation.
 */
export function redactBitkitDiagnosticLine(line: string): string {
  if (SENSITIVE_DROP_LINE.test(line)) return '';
  return redact(line)
    .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [REDACTED]')
    .replace(/\b(seed[=:\s]+).*$/i, '$1[REDACTED:SEED]')
    .replace(/\b(secret[=:\s]+)\S+/gi, '$1[REDACTED:SECRET]')
    .replace(/\b(?:xprv|tprv)[1-9A-HJ-NP-Za-km-z]{20,}\b/g, '[REDACTED:XPRV]')
    .replace(/\b(?:lnbcrt|lntb|lnbc)[0-9a-z]{20,}\b/gi, '[REDACTED:INVOICE]')
    .replace(/\b(?:bcrt1|tb1|bc1)[0-9a-z]{20,}\b/gi, '[REDACTED:ADDRESS]')
    .replace(/\b(address[=:\s]+)[13mn2][1-9A-HJ-NP-Za-km-z]{25,34}\b/gi, '$1[REDACTED:ADDRESS]')
    .replace(/\bpubky([0-9a-z]{8})[0-9a-z]{44}\b/gi, 'pubky$1…')
    .replace(/\b(pk:|pubkey[=:\s]+|sender[=:\s]+|recipient[=:\s]+|peer[=:\s]+)([0-9a-z]{8})[0-9a-z]{44}\b/gi, '$1$2…')
    .replace(/\/([0-9a-z]{8})[0-9a-z]{44}(?=\/|\b)/gi, '/$1…')
    .replace(BARE_ZBASE32_PUBKEY, '$1…')
    .replace(LONG_TOKEN_PATTERN, '[REDACTED:TOKEN]')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extracts redacted Bitkit restore-timeout, restore-pending, and
 * KeepContactPaymentsOnUseCase lines with their in-text timestamps for STEP/WARN logging.
 */
export function extractBitkitDiagnosticLines(rawLogcat: string): BitkitDiagnosticLine[] {
  const results: BitkitDiagnosticLine[] = [];
  const seen = new Set<string>();
  for (const rawLine of rawLogcat.split('\n')) {
    if (!isBitkitDiagnosticLine(rawLine)) continue;
    const cleaned = redactBitkitDiagnosticLine(rawLine).slice(0, 360);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    const tsMatch = /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\b/.exec(cleaned);
    results.push({
      level: BITKIT_DIAGNOSTIC_WARN_PATTERN.test(cleaned) ? 'WARN' : 'STEP',
      ...(tsMatch ? { timestamp: tsMatch[1] } : {}),
      message: cleaned,
    });
  }
  return results;
}

/**
 * Redacts secrets, pubkeys, Lightning invoices, Bitcoin addresses, seeds/mnemonics,
 * and long bearer/base64 tokens from Bitkit logcat output.
 */
export function scrubPaykitLogcat(raw: string): string {
  return redact(raw)
    .split('\n')
    .filter((line) => !SENSITIVE_DROP_LINE.test(line))
    .map((line) =>
      line
        .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
        .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [REDACTED]')
        .replace(/\b(seed[=:\s]+).*$/i, '$1[REDACTED:SEED]')
        .replace(/\b(secret[=:\s]+)\S+/gi, '$1[REDACTED:SECRET]')
        .replace(/\b(?:xprv|tprv)[1-9A-HJ-NP-Za-km-z]{20,}\b/g, '[REDACTED:XPRV]')
        .replace(/\b(?:lnbcrt|lntb|lnbc)[0-9a-z]{20,}\b/gi, '[REDACTED:INVOICE]')
        .replace(/\b(?:bcrt1|tb1|bc1)[0-9a-z]{20,}\b/gi, '[REDACTED:ADDRESS]')
        .replace(/\b(address[=:\s]+)[13mn2][1-9A-HJ-NP-Za-km-z]{25,34}\b/gi, '$1[REDACTED:ADDRESS]')
        .replace(/\bpubky[0-9a-z]{52}\b/gi, '[REDACTED:PUBKEY]')
        .replace(/\b(pk:|pubkey[=:\s]+|sender[=:\s]+|recipient[=:\s]+|peer[=:\s]+)[0-9a-z]{52}\b/gi, '$1[REDACTED:PUBKEY]')
        .replace(/\/([0-9a-z]{52})(?=\/|\b)/gi, '/[REDACTED:PUBKEY]')
        .replace(BARE_ZBASE32_PUBKEY, '[REDACTED:PUBKEY]')
        .replace(LONG_TOKEN_PATTERN, '[REDACTED:TOKEN]'),
    )
    .join('\n');
}

/**
 * Keeps APP/AppViewModel/PrivatePaykitRepo/PaykitSdkService/PaykitPaymentRequestRepo
 * and payment-request / Paykit lines while dropping pkdns PKARR resolve spam.
 */
export function filterPaykitLogcat(scrubbed: string): string {
  const kept = scrubbed
    .split('\n')
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (PKDNS_SPAM.test(trimmed)) return false;
      if (FILTERED_NOISE.test(trimmed)) return false;
      return FILTERED_KEEP.test(trimmed) || isBitkitDiagnosticLine(trimmed);
    });
  return kept.length > 0 ? `${kept.join('\n')}\n` : '';
}

/**
 * Parses an Android threadtime logcat timestamp ("MM-DD HH:MM:SS.mmm") as UTC epoch ms.
 * Handles Dec/Jan year rollover against referenceMs when supplied.
 */
export function parseLogcatTimestampMs(line: string, referenceMs = Date.now()): number | undefined {
  const match = /^(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\.(\d{3})\b/.exec(line.trim());
  if (!match) return undefined;
  const month = Number(match[1]);
  const day = Number(match[2]);
  const hour = Number(match[3]);
  const minute = Number(match[4]);
  const second = Number(match[5]);
  const millis = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }
  const refDate = new Date(referenceMs);
  let year = refDate.getUTCFullYear();
  const refMonth = refDate.getUTCMonth() + 1;
  if (refMonth === 1 && month === 12) year -= 1;
  else if (refMonth === 12 && month === 1) year += 1;
  return Date.UTC(year, month - 1, day, hour, minute, second, millis);
}

/** Parses durations such as "12.3s", "450ms", "1m2.5s", "1200us", or bare ms integers. */
export function parseDurationMs(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return Math.round(Number(trimmed));
  }
  const compound =
    /^(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?(?:(\d+(?:\.\d+)?)(?:us|µs))?$/i.exec(
      trimmed,
    );
  if (!compound || (!compound[1] && !compound[2] && !compound[3] && !compound[4])) {
    return undefined;
  }
  const minutes = compound[1] ? Number(compound[1]) * 60_000 : 0;
  const seconds = compound[2] ? Number(compound[2]) * 1_000 : 0;
  const millis = compound[3] ? Number(compound[3]) : 0;
  const micros = compound[4] ? Number(compound[4]) / 1_000 : 0;
  return Math.round(minutes + seconds + millis + micros);
}

/**
 * Extracts Paykit request preparation timings (resolveMs, dispatchMs, derived start time),
 * presentation-rejection / blocked / skip lines, and per-op queue/work stats.
 */
export function parsePaykitLogcatFindings(logcatText: string, referenceMs = Date.now()): PaykitLogcatFindings {
  let resolveMs: number | undefined;
  let dispatchMs: number | undefined;
  let preparationLoggedAtMs: number | undefined;
  const presentationRejections: string[] = [];
  const seenRejections = new Set<string>();
  const opBuckets = new Map<string, { queues: number[]; works: number[] }>();

  for (const rawLine of logcatText.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;

    const prepMatch = /Paykit request preparation:[^\n]*?\bresolveMs=(\d+)\b(?:[^\n]*?\bdispatchMs=(\d+)\b)?/i.exec(line);
    if (prepMatch) {
      resolveMs = Number(prepMatch[1]);
      if (prepMatch[2] !== undefined) dispatchMs = Number(prepMatch[2]);
      const ts = parseLogcatTimestampMs(line, referenceMs);
      if (ts !== undefined) preparationLoggedAtMs = ts;
    }

    if (PRESENTATION_REJECTION.test(line)) {
      const compact = line.replace(/\s+/g, ' ').slice(0, 220);
      if (!seenRejections.has(compact)) {
        seenRejections.add(compact);
        presentationRejections.push(compact);
      }
    }

    const opMatch =
      /Finished Paykit operation\s+['"]([^'"]+)['"][^\n]*?\bqueue=['"]?([^'"\s]+)['"]?[^\n]*?\bwork=['"]?([^'"\s]+)['"]?/i.exec(
        line,
      );
    if (opMatch) {
      const op = opMatch[1].trim();
      const queueMs = parseDurationMs(opMatch[2]);
      const workMs = parseDurationMs(opMatch[3]);
      if (queueMs !== undefined && workMs !== undefined) {
        const bucket = opBuckets.get(op) ?? { queues: [], works: [] };
        bucket.queues.push(queueMs);
        bucket.works.push(workMs);
        opBuckets.set(op, bucket);
      }
    }
  }

  const preparationStartedAtMs =
    preparationLoggedAtMs !== undefined && resolveMs !== undefined
      ? preparationLoggedAtMs - resolveMs
      : undefined;

  const paykitOpQueueSummary: PaykitOpQueueStats[] = [...opBuckets.entries()]
    .map(([op, bucket]) => {
      const count = bucket.queues.length;
      const avgQueueMs = Math.round(bucket.queues.reduce((sum, v) => sum + v, 0) / count);
      const maxQueueMs = Math.max(...bucket.queues);
      const avgWorkMs = Math.round(bucket.works.reduce((sum, v) => sum + v, 0) / count);
      const maxWorkMs = Math.max(...bucket.works);
      return { op, count, avgQueueMs, maxQueueMs, avgWorkMs, maxWorkMs };
    })
    .sort((left, right) => right.maxQueueMs - left.maxQueueMs || left.op.localeCompare(right.op));

  return {
    ...(resolveMs !== undefined ? { resolveMs } : {}),
    ...(dispatchMs !== undefined ? { dispatchMs } : {}),
    ...(preparationLoggedAtMs !== undefined
      ? { preparationLoggedAt: new Date(preparationLoggedAtMs).toISOString(), preparationLoggedAtMs }
      : {}),
    ...(preparationStartedAtMs !== undefined
      ? { preparationStartedAt: new Date(preparationStartedAtMs).toISOString(), preparationStartedAtMs }
      : {}),
    presentationRejections,
    paykitOpQueueSummary,
  };
}
