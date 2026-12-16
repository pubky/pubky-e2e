import fs from 'node:fs';
import path from 'node:path';
import type { BuyClickDiagnosticReport } from './buy-diagnostics';

export type BuyReproThrottleProfile = {
  label: string;
  cpuRate: number;
  latencyMs: number;
  downloadBps: number;
  uploadBps: number;
  mode: 'fresh-nav' | 'reload-race';
};

export type BuyReproOutcome = 'badge' | 'dialog' | 'toast' | 'nothing' | 'error';

export type BuyReproAttemptResult = {
  attempt: number;
  mode: 'fresh-nav' | 'reload-race';
  throttle: string;
  openToBuyVisibleMs: number;
  outcome: BuyReproOutcome;
  passed: boolean;
  clickReached: boolean;
  handlerAttached: boolean;
  disabled: boolean;
  covered: boolean;
  authPostMessageSeen: boolean;
  authPostMessageTags: string[];
  localCartWritten: boolean | null;
  consoleErrors: number;
  pageErrors: number;
  artifactPath?: string;
  error?: string;
};

export type BuyReproVerdict = {
  status: 'proven' | 'likely' | 'not reproduced';
  droppedCount: number;
  totalAttempts: number;
  summary: string;
};

export type BuyReproReport = {
  schemaVersion: 1;
  createdAtIso: string;
  listingPath: string;
  sessionReuseMode: 'storageState-fresh-context' | 'same-context-fresh-page';
  sessionReuseNote: string;
  verdict: BuyReproVerdict;
  attempts: BuyReproAttemptResult[];
  artifactPath?: string;
};

/**
 * Builds N independent throttle + navigation profiles for the Buy-click repro probe:
 * - ~40% fresh-nav at 4x CPU + slow-4G
 * - ~30% fresh-nav at 6x CPU + slow-4G
 * - ~30% reload-race at 6x CPU + slow-4G (clicks Buy immediately after reload while session restores)
 */
export function buildBuyReproAttemptPlan(totalAttempts = 10): BuyReproThrottleProfile[] {
  const count = Math.max(1, Math.min(30, Math.floor(totalAttempts)));
  const slow4g = {
    latencyMs: 150,
    downloadBps: Math.round((400 * 1024) / 8),
    uploadBps: Math.round((200 * 1024) / 8),
  };
  const plan: BuyReproThrottleProfile[] = [];
  for (let i = 0; i < count; i += 1) {
    const ratio = i / count;
    if (ratio < 0.4) {
      plan.push({
        label: 'cpu=4x,slow-4g',
        cpuRate: 4,
        ...slow4g,
        mode: 'fresh-nav',
      });
    } else if (ratio < 0.7) {
      plan.push({
        label: 'cpu=6x,slow-4g',
        cpuRate: 6,
        ...slow4g,
        mode: 'fresh-nav',
      });
    } else {
      plan.push({
        label: 'cpu=6x,slow-4g',
        cpuRate: 6,
        ...slow4g,
        mode: 'reload-race',
      });
    }
  }
  return plan;
}

export function extractAttemptResultFromDiagnostic(options: {
  attempt: number;
  profile: BuyReproThrottleProfile;
  openToBuyVisibleMs: number;
  outcome: BuyReproOutcome;
  report: BuyClickDiagnosticReport;
  error?: string;
}): BuyReproAttemptResult {
  const authTags = options.report.postMessages.authMessagesDuringWindow.slice(0, 4).map((msg) => {
    const label =
      (typeof msg.fields.type === 'string' && msg.fields.type) ||
      (typeof msg.fields.action === 'string' && msg.fields.action) ||
      (typeof msg.fields.channel === 'string' && msg.fields.channel) ||
      msg.keys.slice(0, 2).join(',') ||
      msg.dataType;
    return `${msg.direction}:${label}`;
  });
  return {
    attempt: options.attempt,
    mode: options.profile.mode,
    throttle: options.profile.label,
    openToBuyVisibleMs: options.openToBuyVisibleMs,
    outcome: options.outcome,
    passed: options.outcome === 'badge' || options.outcome === 'dialog',
    clickReached: options.report.clickCapture.reached,
    handlerAttached: options.report.button.hasReactOnClick,
    disabled: options.report.button.disabled,
    covered: options.report.button.covered || options.report.button.parentHitIframe === false,
    authPostMessageSeen: options.report.postMessages.authMessagesDuringWindow.length > 0,
    authPostMessageTags: authTags,
    localCartWritten: options.report.localCart ? options.report.localCart.itemWritten : null,
    consoleErrors: options.report.console.errorCount,
    pageErrors: options.report.console.pageErrorCount,
    ...(options.report.artifactPath ? { artifactPath: options.report.artifactPath } : {}),
    ...(options.error ? { error: options.error } : {}),
  };
}

/** Classifies whether the dropped Buy click was reproduced and which path dropped it. */
export function classifyBuyReproVerdict(attempts: BuyReproAttemptResult[]): BuyReproVerdict {
  const dropped = attempts.filter((a) => a.outcome === 'nothing');
  if (dropped.length === 0) {
    return {
      status: 'not reproduced',
      droppedCount: 0,
      totalAttempts: attempts.length,
      summary: `0/${attempts.length} attempts produced a silently dropped Buy click.`,
    };
  }

  const reachedWithAuthPm = dropped.filter(
    (a) => a.clickReached && a.handlerAttached && a.authPostMessageSeen && a.localCartWritten === false,
  );
  if (reachedWithAuthPm.length > 0) {
    return {
      status: 'proven',
      droppedCount: dropped.length,
      totalAttempts: attempts.length,
      summary: `${dropped.length}/${attempts.length} dropped clicks: click reached Buy with React onClick attached, triggered auth postMessage (${reachedWithAuthPm[0].authPostMessageTags.join(', ') || 'auth'}), and wrote nothing to local cart (requireAuth -> bridge postMessage path).`,
    };
  }

  const reachedNoHandler = dropped.filter((a) => a.clickReached && !a.handlerAttached);
  if (reachedNoHandler.length > 0) {
    return {
      status: 'proven',
      droppedCount: dropped.length,
      totalAttempts: attempts.length,
      summary: `${dropped.length}/${attempts.length} dropped clicks: click reached Buy before React hydration attached an onClick handler (hasReactOnClick=false).`,
    };
  }

  const coveredOrNotReached = dropped.filter((a) => a.covered || !a.clickReached);
  if (coveredOrNotReached.length > 0) {
    return {
      status: 'proven',
      droppedCount: dropped.length,
      totalAttempts: attempts.length,
      summary: `${dropped.length}/${attempts.length} dropped clicks: click did not reach Buy or element was covered (covered=${coveredOrNotReached[0].covered}, clickReached=${coveredOrNotReached[0].clickReached}).`,
    };
  }

  const cartWrittenNoBadge = dropped.filter((a) => a.localCartWritten === true);
  if (cartWrittenNoBadge.length > 0) {
    return {
      status: 'proven',
      droppedCount: dropped.length,
      totalAttempts: attempts.length,
      summary: `${dropped.length}/${attempts.length} dropped clicks: item WAS written to local cart store but the cart badge did not update.`,
    };
  }

  return {
    status: 'likely',
    droppedCount: dropped.length,
    totalAttempts: attempts.length,
    summary: `${dropped.length}/${attempts.length} dropped clicks: click reached Buy with React onClick attached and localCartWritten=false, without an observed auth postMessage (likely early return inside handler while listing/session state was incomplete).`,
  };
}

/** Markdown summary table for $GITHUB_STEP_SUMMARY and stdout. */
export function formatBuyReproMarkdownSummary(report: BuyReproReport): string {
  const lines: string[] = [
    '## Buy-click repro probe summary',
    '',
    `- **Verdict**: \`${report.verdict.status}\` — ${report.verdict.summary}`,
    `- **Session reuse**: \`${report.sessionReuseMode}\` (${report.sessionReuseNote})`,
    `- **Listing**: \`${report.listingPath}\``,
    '',
    '| Attempt | Mode | Throttle | Outcome | Click reached | Handler attached | Auth postMessage | Local cart written |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of report.attempts) {
    const authCell = row.authPostMessageSeen
      ? `yes (${row.authPostMessageTags.slice(0, 2).join(', ')})`
      : 'no';
    const cartCell = row.localCartWritten === null ? 'n/a' : row.localCartWritten ? 'yes' : 'no';
    lines.push(
      `| ${row.attempt} | ${row.mode} | ${row.throttle} | ${row.outcome} | ${row.clickReached ? 'yes' : 'no'} | ${row.handlerAttached ? 'yes' : 'no'} | ${authCell} | ${cartCell} |`,
    );
  }
  if (report.artifactPath) {
    lines.push('', `- Full repro JSON: \`${report.artifactPath}\``);
  }
  lines.push('');
  return lines.join('\n');
}

export function writeBuyReproArtifact(
  report: BuyReproReport,
  directory = path.resolve('artifacts', 'diagnostics'),
): string {
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fullPath = path.join(directory, `buy-click-repro-${stamp}.json`);
  const relPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
  const payload: BuyReproReport = {
    ...report,
    artifactPath: relPath,
  };
  fs.writeFileSync(fullPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return relPath;
}
