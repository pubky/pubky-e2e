import fs from 'node:fs';
import path from 'node:path';
import { redactBuyDiagnosticText } from './buy-diagnostics';

export type PaymentConfigPathKind = 'me' | 'public';

export type ParsedPaymentConfigUrl = {
  kind: PaymentConfigPathKind;
  sellerPrefix: string;
};

export type PaymentConfigObservation = {
  atIso: string;
  scope: string;
  kind: PaymentConfigPathKind;
  sellerPrefix: string;
  status: number;
  durationMs: number;
  fields: Record<string, unknown>;
};

export type HomeserverEndpointFile = {
  path: string;
  exists: boolean;
  status: number;
  lastModified?: string;
  contentLength?: number;
};

export type HomeserverEndpointsSnapshot = {
  checkedAtIso: string;
  sellerPrefix: string;
  directoryPath: string;
  listStatus: number;
  listed: boolean;
  fileCount: number;
  files: HomeserverEndpointFile[];
  error?: string;
};

export type SellerPreReinstallLogcatSummary = {
  capturedAtIso: string;
  totalLines: number;
  artifactPath: string;
  turningPublicPaymentsLines: string[];
  turningPrivatePaymentsLines: string[];
  restorePendingLines: string[];
  foregroundLifecycleLines: string[];
};

export type SellerReadinessCheckpointName =
  | 'after-listing-published'
  | 'before-buyer-reinstall'
  | 'at-checkout-failure';

export type SellerReadinessCheckpoint = {
  point: SellerReadinessCheckpointName;
  atIso: string;
  sellerPrefix: string;
  publicConfig?: {
    status: number;
    durationMs: number;
    fields: Record<string, unknown>;
    error?: string;
  };
  meConfig?: {
    status: number;
    durationMs: number;
    fields: Record<string, unknown>;
    source: 'page.request' | 'embed.fetch' | 'skipped';
    error?: string;
  };
  homeserverEndpoints?: HomeserverEndpointsSnapshot;
};

export type SellerReadinessTimelineReport = {
  schemaVersion: 1;
  sellerPrefix: string;
  createdAtIso: string;
  updatedAtIso: string;
  observations: PaymentConfigObservation[];
  checkpoints: SellerReadinessCheckpoint[];
  sellerPreReinstallLogcat?: SellerPreReinstallLogcatSummary;
  artifactPath?: string;
};

const PAYMENT_CONFIG_PATH_REGEX = /\/v0\/sellers\/([^/?#]+)\/payment-config(?:$|\?)/i;

/** Shortens a 52-char pubky (with or without 'pubky' prefix) to an 8-char prefix. */
export function shortenPubkyPrefix(rawPubky: string | undefined): string {
  if (!rawPubky) return 'unknown';
  const trimmed = rawPubky.trim();
  const withoutPrefix = trimmed.replace(/^pubky/i, '');
  if (/^[0-9a-z]{52}$/i.test(withoutPrefix)) {
    return `${withoutPrefix.slice(0, 8).toLowerCase()}…`;
  }
  return redactBuyDiagnosticText(trimmed, 24);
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

/** Redacts any 52-char pubky inside a homeserver endpoint path to an 8-char prefix. */
export function redactHomeserverEndpointPath(rawPath: string): string {
  const stripped = rawPath.replace(/^pubky:\/\/(?:pubky)?[0-9a-z]{52}/i, '').trim();
  return redactBuyDiagnosticText(stripped || rawPath, 160);
}

const TURNING_PUBLIC_PATTERN =
  /Turning public payments on|Failed to turn public payments on|KeepContactPaymentsOnUseCase/i;
const TURNING_PRIVATE_PATTERN = /Turning private payments on|Failed to turn private payments on/i;
const RESTORE_PENDING_PATTERN =
  /WalletBackupRestorePendingError|waitForRestoreIfNeeded timeout|Full restore starting|Restore success for: 'WALLET'/i;
const FOREGROUND_LIFECYCLE_PATTERN =
  /\bonResume\b|\bonPause\b|\bonStart\b|\bonStop\b|foreground|background|ResumedActivity|TOP_RESUMED_ACTIVITY|AppViewModel.*(?:resume|foreground|background|republish)|publishEndpoint|republish/i;

/** Extracts redacted diagnostic lines from the seller's full pre-reinstall logcat. */
export function extractSellerLogcatEvents(rawLogcat: string): {
  totalLines: number;
  turningPublicPaymentsLines: string[];
  turningPrivatePaymentsLines: string[];
  restorePendingLines: string[];
  foregroundLifecycleLines: string[];
} {
  const lines = rawLogcat.split('\n');
  const turningPublicPaymentsLines: string[] = [];
  const turningPrivatePaymentsLines: string[] = [];
  const restorePendingLines: string[] = [];
  const foregroundLifecycleLines: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (TURNING_PUBLIC_PATTERN.test(line) && turningPublicPaymentsLines.length < 25) {
      turningPublicPaymentsLines.push(redactBuyDiagnosticText(line, 260));
    }
    if (TURNING_PRIVATE_PATTERN.test(line) && turningPrivatePaymentsLines.length < 25) {
      turningPrivatePaymentsLines.push(redactBuyDiagnosticText(line, 260));
    }
    if (RESTORE_PENDING_PATTERN.test(line) && restorePendingLines.length < 25) {
      restorePendingLines.push(redactBuyDiagnosticText(line, 260));
    }
    if (FOREGROUND_LIFECYCLE_PATTERN.test(line) && foregroundLifecycleLines.length < 40) {
      foregroundLifecycleLines.push(redactBuyDiagnosticText(line, 260));
    }
  }

  return {
    totalLines: lines.length,
    turningPublicPaymentsLines,
    turningPrivatePaymentsLines,
    restorePendingLines,
    foregroundLifecycleLines,
  };
}

function readBoolOrStr(fields: Record<string, unknown> | undefined, keys: string[]): string {
  if (!fields) return 'n/a';
  for (const key of keys) {
    if (key in fields && fields[key] !== undefined) {
      return String(fields[key]);
    }
  }
  return 'n/a';
}

/** Compact single-line timeline for error messages and stdout logs. */
export function formatSellerReadinessCompactTimeline(report: SellerReadinessTimelineReport): string {
  const parts: string[] = [];
  for (const cp of report.checkpoints) {
    const pubAvail = cp.publicConfig
      ? `pub(HTTP ${cp.publicConfig.status},btc=${readBoolOrStr(cp.publicConfig.fields, ['bitcoin_available'])},paykit=${readBoolOrStr(cp.publicConfig.fields, ['paykit_available'])})`
      : 'pub(none)';
    const meSetup = cp.meConfig
      ? `me(HTTP ${cp.meConfig.status},en=${readBoolOrStr(cp.meConfig.fields, ['payment_config.bitcoin_enabled', 'bitcoin_enabled'])},setup=${readBoolOrStr(cp.meConfig.fields, ['payment_config.bitcoin_setup', 'bitcoin_setup'])})`
      : 'me(none)';
    const hs = cp.homeserverEndpoints
      ? `hs(HTTP ${cp.homeserverEndpoints.listStatus},files=${cp.homeserverEndpoints.fileCount}${cp.homeserverEndpoints.files[0]?.lastModified ? `,lm=${cp.homeserverEndpoints.files[0].lastModified}` : ''})`
      : 'hs(none)';
    parts.push(`${cp.point}@${cp.atIso.slice(11, 19)}Z[${pubAvail} ${meSetup} ${hs}]`);
  }
  if (report.sellerPreReinstallLogcat) {
    const lg = report.sellerPreReinstallLogcat;
    parts.push(
      `preReinstallLogcat(lines=${lg.totalLines},pubToggle=${lg.turningPublicPaymentsLines.length},fg=${lg.foregroundLifecycleLines.length},file=${lg.artifactPath})`,
    );
  }
  if (report.artifactPath) {
    parts.push(`timeline=${report.artifactPath}`);
  }
  return parts.join(' | ');
}

/** Markdown timeline table for $GITHUB_STEP_SUMMARY. */
export function formatSellerReadinessMarkdownSummary(report: SellerReadinessTimelineReport): string {
  const lines: string[] = [
    `### Seller payment-config & homeserver timeline (${report.sellerPrefix})`,
    '',
    '| Point | UTC | Public `bitcoin_available` / `paykit_available` | `/me` `bitcoin_enabled` / `bitcoin_setup` | Homeserver endpoints |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const cp of report.checkpoints) {
    const pubCell = cp.publicConfig
      ? `HTTP ${cp.publicConfig.status}: ${readBoolOrStr(cp.publicConfig.fields, ['bitcoin_available'])} / ${readBoolOrStr(cp.publicConfig.fields, ['paykit_available'])}`
      : 'n/a';
    const meCell = cp.meConfig
      ? `HTTP ${cp.meConfig.status}: ${readBoolOrStr(cp.meConfig.fields, ['payment_config.bitcoin_enabled', 'bitcoin_enabled'])} / ${readBoolOrStr(cp.meConfig.fields, ['payment_config.bitcoin_setup', 'bitcoin_setup'])}`
      : 'n/a';
    const hsCell = cp.homeserverEndpoints
      ? `HTTP ${cp.homeserverEndpoints.listStatus}, ${cp.homeserverEndpoints.fileCount} file(s)${cp.homeserverEndpoints.files.length > 0 ? ` (${cp.homeserverEndpoints.files.slice(0, 3).map((f) => `${f.path.split('/').pop() ?? f.path}:${f.lastModified ?? f.status}`).join(', ')})` : ''}`
      : 'n/a';
    lines.push(`| ${cp.point} | ${cp.atIso.slice(11, 19)}Z | ${pubCell} | ${meCell} | ${hsCell} |`);
  }
  if (report.sellerPreReinstallLogcat) {
    const lg = report.sellerPreReinstallLogcat;
    lines.push(
      '',
      `- Seller pre-reinstall logcat: ${lg.totalLines} lines saved to \`${lg.artifactPath}\` (public-toggle lines: ${lg.turningPublicPaymentsLines.length}, restore-pending lines: ${lg.restorePendingLines.length}, foreground/lifecycle lines: ${lg.foregroundLifecycleLines.length}).`,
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
    artifactPath: relPath,
  };
  fs.writeFileSync(fullPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return relPath;
}
