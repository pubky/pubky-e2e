import fs from 'node:fs';
import path from 'node:path';
import { redact } from './env';

export type PaymentConfigPathKind = 'me' | 'public';

export type ParsedPaymentConfigUrl = {
  kind: PaymentConfigPathKind;
  sellerPrefix: string;
};

export type SafeResponseHeaders = Record<string, string>;

export type PaymentConfigObservation = {
  atIso: string;
  scope: string;
  method: string;
  kind: PaymentConfigPathKind;
  sellerPrefix: string;
  status: number;
  durationMs: number;
  fields: Record<string, unknown>;
  headers: SafeResponseHeaders;
};

export type SellerPreReinstallLogcatSummary = {
  capturedAtIso: string;
  totalLines: number;
  artifactPath: string;
  bitkitPid?: string;
  topActivity?: string;
  firstTimestamp?: string;
  lastTimestamp?: string;
  turningPublicPaymentsLines: string[];
  turningPrivatePaymentsLines: string[];
  restorePendingLines: string[];
  paykitLifecycleLines: string[];
};

export type SellerReadinessCheckpointName =
  | 'after-listing-published'
  | 'before-buyer-reinstall'
  | 'after-buyer-reinstall'
  | 'at-checkout-failure';

export type SellerReadinessCheckpoint = {
  point: SellerReadinessCheckpointName;
  atIso: string;
  sellerPrefix: string;
  publicConfig: {
    status: number;
    durationMs: number;
    fields: Record<string, unknown>;
    headers: SafeResponseHeaders;
    error?: string;
  };
};

export type BitcoinAvailabilityFlip = {
  flipped: boolean;
  lastTrueAtIso?: string;
  lastTrueSource?: string;
  firstFalseAtIso?: string;
  firstFalseSource?: string;
  elapsedSeconds?: number;
};

export type SellerReadinessTimelineReport = {
  schemaVersion: 2;
  sellerPrefix: string;
  createdAtIso: string;
  updatedAtIso: string;
  observations: PaymentConfigObservation[];
  checkpoints: SellerReadinessCheckpoint[];
  sellerPreReinstallLogcat?: SellerPreReinstallLogcatSummary;
  flip?: BitcoinAvailabilityFlip;
  artifactPath?: string;
};

const PAYMENT_CONFIG_PATH_REGEX = /\/v0\/sellers\/([^/?#]+)\/payment-config(?:$|\?)/i;

const SAFE_HEADER_NAMES = new Set([
  'date',
  'cache-control',
  'age',
  'etag',
  'x-request-id',
  'cf-cache-status',
  'x-cache',
  'via',
]);

const SENSITIVE_KV_PATTERN =
  /(\b(?:secret|token|auth|password|pass|seed|mnemonic|cookie|signature|macaroon|private_?key|api_?key)\s*[=:]\s*)([^\s,;'"&}\]]+)/gi;
const PUBKY_PREFIXED_KEY = /\bpubky([0-9a-z]{8})[0-9a-z]{44}\b/g;
const BARE_PUBKY_KEY = /(?<![0-9a-zA-Z])([0-9a-z]{8})[0-9a-z]{44}(?![0-9a-zA-Z])/g;
const LIGHTNING_INVOICE = /\b(?:lnbc|lntb|lnbcrt)[0-9a-z]{20,}\b/gi;
const LONG_OPAQUE_TOKEN = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{64,}(?![A-Za-z0-9+/=_-])/g;

/**
 * Redacts secrets, auth links, invoices, and long opaque tokens, while shortening
 * 52-char Pubky pubkeys to 8-char prefixes.
 */
export function redactDiagnosticText(raw: string, maxChars = 320): string {
  const cleaned = redact(raw)
    .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
    .replace(/\b(Basic|Bearer)\s+\S+/gi, '$1 [REDACTED]')
    .replace(SENSITIVE_KV_PATTERN, '$1[REDACTED]')
    .replace(LIGHTNING_INVOICE, '[REDACTED:invoice]')
    .replace(PUBKY_PREFIXED_KEY, 'pubky$1…')
    .replace(BARE_PUBKY_KEY, '$1…')
    .replace(LONG_OPAQUE_TOKEN, '[REDACTED:token]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
}

/** Shortens a 52-char pubky (with or without 'pubky' prefix) to an 8-char prefix. */
export function shortenPubkyPrefix(rawPubky: string | undefined): string {
  if (!rawPubky) return 'unknown';
  const trimmed = rawPubky.trim();
  const withoutPrefix = trimmed.replace(/^pubky/i, '');
  if (/^[0-9a-z]{52}$/i.test(withoutPrefix)) {
    return `${withoutPrefix.slice(0, 8).toLowerCase()}…`;
  }
  return redactDiagnosticText(trimmed, 24);
}

/**
 * Classifies a marketplace-service payment-config URL into '/me' vs 'public'
 * and extracts the seller's 8-char pubkey prefix.
 */
export function parsePaymentConfigUrl(
  rawUrl: string,
  knownSellerPubky?: string,
): ParsedPaymentConfigUrl {
  const match = PAYMENT_CONFIG_PATH_REGEX.exec(rawUrl);
  const segment = match?.[1] ?? '';
  if (segment.toLowerCase() === 'me') {
    return {
      kind: 'me',
      sellerPrefix: knownSellerPubky ? shortenPubkyPrefix(knownSellerPubky) : 'me',
    };
  }
  if (segment) {
    return {
      kind: 'public',
      sellerPrefix: shortenPubkyPrefix(segment),
    };
  }
  return {
    kind: 'public',
    sellerPrefix: knownSellerPubky ? shortenPubkyPrefix(knownSellerPubky) : 'unknown',
  };
}

/**
 * Keeps only allowlisted non-sensitive cache/timing/tracing response headers
 * (date, cache-control, age, etag, x-request-id, cf-cache-status, x-cache, via).
 */
export function pickSafePaymentConfigHeaders(
  rawHeaders: Record<string, string | undefined>,
): SafeResponseHeaders {
  const out: SafeResponseHeaders = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    const lower = key.toLowerCase();
    if (!SAFE_HEADER_NAMES.has(lower)) continue;
    if (typeof value !== 'string' || !value.trim()) continue;
    out[lower] = redactDiagnosticText(value, 120);
  }
  return out;
}

const LOGCAT_TIMESTAMP_REGEX = /^(\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\.\d{3})\b/;
const TURNING_PUBLIC_PATTERN =
  /Turning public payments on|Failed to turn public payments on|KeepContactPaymentsOnUseCase/i;
const TURNING_PRIVATE_PATTERN = /Turning private payments on|Failed to turn private payments on/i;
const RESTORE_PENDING_PATTERN =
  /WalletBackupRestorePendingError|waitForRestoreIfNeeded timeout|Full restore starting|Restore success for: 'WALLET'/i;
const PAYKIT_LIFECYCLE_PATTERN =
  /\bonResume\b|\bonPause\b|\bonStart\b|\bonStop\b|ResumedActivity|TOP_RESUMED_ACTIVITY|AppViewModel|publishEndpoint|republish|Paykit|payment.config|endpoint/i;
const LDK_NOISE_PATTERN =
  /lightning_background_processor|timer_tick_occurred|Fee rate estimation|Fee rate cache|OnionMessage|PeerManager/i;

/** Extracts redacted, noise-filtered diagnostic lines and timestamp span from seller logcat. */
export function extractSellerLogcatEvents(rawLogcat: string): {
  totalLines: number;
  firstTimestamp?: string;
  lastTimestamp?: string;
  turningPublicPaymentsLines: string[];
  turningPrivatePaymentsLines: string[];
  restorePendingLines: string[];
  paykitLifecycleLines: string[];
} {
  const lines = rawLogcat.split('\n');
  const turningPublicPaymentsLines: string[] = [];
  const turningPrivatePaymentsLines: string[] = [];
  const restorePendingLines: string[] = [];
  const paykitLifecycleLines: string[] = [];
  let firstTimestamp: string | undefined;
  let lastTimestamp: string | undefined;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const tsMatch = LOGCAT_TIMESTAMP_REGEX.exec(line);
    if (tsMatch) {
      if (!firstTimestamp) firstTimestamp = tsMatch[1];
      lastTimestamp = tsMatch[1];
    }
    if (TURNING_PUBLIC_PATTERN.test(line) && turningPublicPaymentsLines.length < 25) {
      turningPublicPaymentsLines.push(redactDiagnosticText(line, 260));
    }
    if (TURNING_PRIVATE_PATTERN.test(line) && turningPrivatePaymentsLines.length < 25) {
      turningPrivatePaymentsLines.push(redactDiagnosticText(line, 260));
    }
    if (RESTORE_PENDING_PATTERN.test(line) && restorePendingLines.length < 25) {
      restorePendingLines.push(redactDiagnosticText(line, 260));
    }
    if (
      !LDK_NOISE_PATTERN.test(line) &&
      PAYKIT_LIFECYCLE_PATTERN.test(line) &&
      paykitLifecycleLines.length < 40
    ) {
      paykitLifecycleLines.push(redactDiagnosticText(line, 260));
    }
  }

  return {
    totalLines: lines.length,
    ...(firstTimestamp ? { firstTimestamp } : {}),
    ...(lastTimestamp ? { lastTimestamp } : {}),
    turningPublicPaymentsLines,
    turningPrivatePaymentsLines,
    restorePendingLines,
    paykitLifecycleLines,
  };
}

/**
 * Finds the exact chronological transition where public bitcoin_available flipped
 * from true to false across all passive observations and transition checkpoints.
 */
export function detectBitcoinAvailabilityFlip(
  report: Pick<SellerReadinessTimelineReport, 'observations' | 'checkpoints'>,
): BitcoinAvailabilityFlip {
  const samples: Array<{ atIso: string; atMs: number; source: string; available: boolean }> = [];

  for (const obs of report.observations) {
    if (obs.kind !== 'public') continue;
    const value = obs.fields.bitcoin_available;
    if (typeof value !== 'boolean') continue;
    const atMs = Date.parse(obs.atIso);
    if (!Number.isFinite(atMs)) continue;
    samples.push({ atIso: obs.atIso, atMs, source: `obs:${obs.scope}`, available: value });
  }

  for (const cp of report.checkpoints) {
    const value = cp.publicConfig.fields.bitcoin_available;
    if (typeof value !== 'boolean') continue;
    const atMs = Date.parse(cp.atIso);
    if (!Number.isFinite(atMs)) continue;
    samples.push({ atIso: cp.atIso, atMs, source: `cp:${cp.point}`, available: value });
  }

  samples.sort((a, b) => a.atMs - b.atMs);

  let lastTrue: (typeof samples)[number] | undefined;
  for (const sample of samples) {
    if (sample.available) {
      lastTrue = sample;
    } else if (lastTrue) {
      return {
        flipped: true,
        lastTrueAtIso: lastTrue.atIso,
        lastTrueSource: lastTrue.source,
        firstFalseAtIso: sample.atIso,
        firstFalseSource: sample.source,
        elapsedSeconds: Math.max(0, Math.round((sample.atMs - lastTrue.atMs) / 1000)),
      };
    }
  }

  return { flipped: false };
}

function readField(fields: Record<string, unknown> | undefined, keys: string[]): string {
  if (!fields) return 'n/a';
  for (const key of keys) {
    if (key in fields && fields[key] !== undefined) {
      return String(fields[key]);
    }
  }
  return 'n/a';
}

function formatHeadersCompact(headers: SafeResponseHeaders): string {
  const keys = ['age', 'cache-control', 'cf-cache-status', 'x-cache', 'x-request-id'];
  const parts = keys
    .filter((k) => typeof headers[k] === 'string' && headers[k].length > 0)
    .map((k) => `${k}=${headers[k]}`);
  return parts.join(',');
}

/** Compact single-line timeline for error messages and stdout logs. */
export function formatSellerReadinessCompactTimeline(report: SellerReadinessTimelineReport): string {
  const parts: string[] = [];
  const flip = report.flip ?? detectBitcoinAvailabilityFlip(report);
  if (flip.flipped) {
    parts.push(
      `FLIP(${flip.lastTrueSource}@${flip.lastTrueAtIso?.slice(11, 19)}Z=true -> ${flip.firstFalseSource}@${flip.firstFalseAtIso?.slice(11, 19)}Z=false, +${flip.elapsedSeconds}s)`,
    );
  }
  const latestMe = [...report.observations].reverse().find((obs) => obs.kind === 'me');
  if (latestMe) {
    parts.push(
      `lastMe@${latestMe.atIso.slice(11, 19)}Z(HTTP ${latestMe.status},en=${readField(latestMe.fields, ['payment_config.bitcoin_enabled', 'bitcoin_enabled'])},setup=${readField(latestMe.fields, ['payment_config.bitcoin_setup', 'bitcoin_setup'])})`,
    );
  }
  for (const cp of report.checkpoints) {
    const hdr = formatHeadersCompact(cp.publicConfig.headers);
    parts.push(
      `${cp.point}@${cp.atIso.slice(11, 19)}Z[HTTP ${cp.publicConfig.status},btc=${readField(cp.publicConfig.fields, ['bitcoin_available'])},paykit=${readField(cp.publicConfig.fields, ['paykit_available'])}${hdr ? `,${hdr}` : ''}${cp.publicConfig.error ? `,err=${redactDiagnosticText(cp.publicConfig.error, 48)}` : ''}]`,
    );
  }
  if (report.sellerPreReinstallLogcat) {
    const lg = report.sellerPreReinstallLogcat;
    parts.push(
      `preReinstallLogcat(lines=${lg.totalLines},pubToggle=${lg.turningPublicPaymentsLines.length},lifecycle=${lg.paykitLifecycleLines.length},file=${lg.artifactPath})`,
    );
  }
  if (report.artifactPath) {
    parts.push(`timeline=${report.artifactPath}`);
  }
  return parts.join(' | ');
}

/** Markdown timeline table for $GITHUB_STEP_SUMMARY. */
export function formatSellerReadinessMarkdownSummary(report: SellerReadinessTimelineReport): string {
  const flip = report.flip ?? detectBitcoinAvailabilityFlip(report);
  const lines: string[] = [
    `### Seller \`payment-config\` readiness timeline (${report.sellerPrefix})`,
    '',
  ];
  if (flip.flipped) {
    lines.push(
      `- **Availability flip detected**: \`true\` at \`${flip.lastTrueAtIso}\` (${flip.lastTrueSource}) → \`false\` at \`${flip.firstFalseAtIso}\` (${flip.firstFalseSource}, +${flip.elapsedSeconds}s).`,
      '',
    );
  }
  lines.push(
    '| Transition / Observation | UTC | Kind | HTTP | `bitcoin_available` / `bitcoin_enabled` | `paykit_available` / `bitcoin_setup` | Cache / Trace Headers |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  );

  type Row = {
    atMs: number;
    atIso: string;
    label: string;
    kind: string;
    status: number;
    btc: string;
    setupOrPaykit: string;
    headers: string;
  };
  const rows: Row[] = [];

  for (const obs of report.observations) {
    rows.push({
      atMs: Date.parse(obs.atIso) || 0,
      atIso: obs.atIso,
      label: `passive (${obs.scope} ${obs.method})`,
      kind: obs.kind === 'me' ? '/me' : 'public',
      status: obs.status,
      btc:
        obs.kind === 'me'
          ? readField(obs.fields, ['payment_config.bitcoin_enabled', 'bitcoin_enabled'])
          : readField(obs.fields, ['bitcoin_available']),
      setupOrPaykit:
        obs.kind === 'me'
          ? readField(obs.fields, ['payment_config.bitcoin_setup', 'bitcoin_setup'])
          : readField(obs.fields, ['paykit_available']),
      headers: formatHeadersCompact(obs.headers) || '—',
    });
  }

  for (const cp of report.checkpoints) {
    rows.push({
      atMs: Date.parse(cp.atIso) || 0,
      atIso: cp.atIso,
      label: `checkpoint: ${cp.point}`,
      kind: 'public',
      status: cp.publicConfig.status,
      btc: readField(cp.publicConfig.fields, ['bitcoin_available']),
      setupOrPaykit: readField(cp.publicConfig.fields, ['paykit_available']),
      headers: formatHeadersCompact(cp.publicConfig.headers) || (cp.publicConfig.error ? `err: ${redactDiagnosticText(cp.publicConfig.error, 48)}` : '—'),
    });
  }

  rows.sort((a, b) => a.atMs - b.atMs);
  for (const row of rows) {
    lines.push(
      `| ${row.label} | ${row.atIso.slice(11, 19)}Z | ${row.kind} | ${row.status} | ${row.btc} | ${row.setupOrPaykit} | ${row.headers} |`,
    );
  }

  if (report.sellerPreReinstallLogcat) {
    const lg = report.sellerPreReinstallLogcat;
    const span = lg.firstTimestamp && lg.lastTimestamp ? `, span ${lg.firstTimestamp}..${lg.lastTimestamp}` : '';
    const proc = lg.bitkitPid ? `, pid=${lg.bitkitPid}` : '';
    lines.push(
      '',
      `- Seller pre-reinstall logcat: ${lg.totalLines} lines${span}${proc} saved to \`${lg.artifactPath}\` (public-toggle: ${lg.turningPublicPaymentsLines.length}, restore-pending: ${lg.restorePendingLines.length}, paykit/lifecycle: ${lg.paykitLifecycleLines.length}).`,
    );
  }
  if (report.artifactPath) {
    lines.push(`- Full timeline JSON: \`${report.artifactPath}\``);
  }
  lines.push('');
  return lines.join('\n');
}

export function writeSellerReadinessTimelineArtifact(
  report: SellerReadinessTimelineReport,
  directory = path.resolve('artifacts', 'diagnostics'),
): string {
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fullPath = path.join(directory, `seller-readiness-timeline-${stamp}.json`);
  const relPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
  const payload: SellerReadinessTimelineReport = {
    ...report,
    updatedAtIso: new Date().toISOString(),
    flip: detectBitcoinAvailabilityFlip(report),
    artifactPath: relPath,
  };
  fs.writeFileSync(fullPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return relPath;
}
