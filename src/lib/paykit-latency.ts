import fs from 'node:fs';
import path from 'node:path';
import type { PaykitLogcatFindings } from './paykit-logcat';
import { RUN_ID } from './run';

export type PaykitPath = 'auto-sheet' | 'bell' | 'unknown';

export type PaykitStage =
  | 'order placed'
  | 'payment request received'
  | 'payment request tap'
  | 'SendConfirmation shown'
  | 'slider complete'
  | 'payment sent'
  | 'seller sees paid';

export type PaykitStageEntry = {
  stage: PaykitStage;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  sinceOrderPlacedMs: number;
  path?: PaykitPath;
  note?: string;
};

export type ShopRequestObservation = {
  method: string;
  path: string;
  status: number;
  elapsedMs: number;
};

export type AddToCartObservation = {
  listingOpenAt: string;
  buyVisibleAt: string;
  buyClickedAt: string;
  badgeSeenAt?: string;
  outcomeAt: string;
  openToBuyVisibleMs: number;
  buyClickToBadgeSeenMs?: number;
  badgeSeenToReturnMs?: number;
  buyClickToOutcomeMs: number;
  outcome: 'cart-badge' | 'approval-dialog' | 'timeout';
  requests: ShopRequestObservation[];
};

/**
 * Observational timings and logcat diagnostics for Paykit payment presentation and resolve.
 * Recorded as observations only, not pass/fail gates.
 */
export type PaykitObservations = {
  note: 'observations only (not pass/fail)';
  auto_present?: boolean;
  addToCart?: AddToCartObservation;
  orderSentAt: string;
  orderSentAtMs: number;
  bellVisibleAt?: string;
  bellVisibleAtMs?: number;
  payTapAt?: string;
  payTapAtMs?: number;
  preparingSheetVisibleAt?: string;
  preparingSheetVisibleAtMs?: number;
  sliderEnabledAt?: string;
  sliderEnabledAtMs?: number;
  sendSuccessAt?: string;
  sendSuccessAtMs?: number;
  intervalsMs: {
    sentToBellMs?: number;
    bellToPreparingSheetMs?: number;
    payTapToPreparingSheetMs?: number;
    preparingToSliderEnabledMs?: number;
    payTapToPreparationStartMs?: number;
  };
  logcat?: PaykitLogcatFindings;
};

export type PaykitLatencyReport = {
  runId: string;
  spec?: string;
  commit: string;
  bitkitApkTag: string;
  orderPlacedAt: string;
  orderPlacedAtMs: number;
  path: PaykitPath;
  outcome: 'passed' | 'failed' | 'incomplete';
  failedStage?: string;
  failureReason?: string;
  observations: PaykitObservations;
  stages: PaykitStageEntry[];
};

let currentReport: PaykitLatencyReport | undefined;
let currentSpecName: string | undefined;
let pendingAddToCart: AddToCartObservation | undefined;

/** Clears per-spec Paykit latency state so consecutive specs in one WDIO run stay isolated. */
export function resetPaykitLatency(spec?: string): void {
  currentReport = undefined;
  pendingAddToCart = undefined;
  currentSpecName = spec;
}

export function noteAddToCartObservation(obs: AddToCartObservation): void {
  pendingAddToCart = obs;
  if (currentReport) {
    currentReport.observations.addToCart = obs;
  }
}

export function startPaykitLatency(orderPlacedAtMs: number): void {
  const startedIso = new Date(orderPlacedAtMs).toISOString();
  currentReport = {
    runId: process.env.GITHUB_RUN_ID?.trim() || RUN_ID,
    ...(currentSpecName ? { spec: currentSpecName } : {}),
    commit: process.env.GITHUB_SHA?.trim() || '',
    bitkitApkTag: process.env.BITKIT_APK_TAG?.trim() || process.env.BITKIT_APK_VERSION?.trim() || '',
    orderPlacedAt: startedIso,
    orderPlacedAtMs,
    path: 'unknown',
    outcome: 'incomplete',
    observations: {
      note: 'observations only (not pass/fail)',
      ...(pendingAddToCart ? { addToCart: pendingAddToCart } : {}),
      orderSentAt: startedIso,
      orderSentAtMs: orderPlacedAtMs,
      intervalsMs: {},
    },
    stages: [
      {
        stage: 'order placed',
        startedAt: startedIso,
        completedAt: startedIso,
        durationMs: 0,
        sinceOrderPlacedMs: 0,
      },
    ],
  };
}

export function setPaykitPath(deliveryPath: Exclude<PaykitPath, 'unknown'>): void {
  if (!currentReport) startPaykitLatency(Date.now());
  if (!currentReport) return;
  currentReport.path = deliveryPath;
  currentReport.observations.auto_present = deliveryPath === 'auto-sheet';
}

export function getPaykitPath(): PaykitPath {
  return currentReport?.path ?? 'unknown';
}

export function notePaykitBellVisible(atMs = Date.now()): void {
  if (!currentReport) startPaykitLatency(atMs);
  const obs = currentReport?.observations;
  if (!obs || obs.bellVisibleAtMs !== undefined) return;
  obs.bellVisibleAtMs = atMs;
  obs.bellVisibleAt = new Date(atMs).toISOString();
}

export function notePaykitPayTap(atMs = Date.now()): void {
  if (!currentReport) startPaykitLatency(atMs);
  const obs = currentReport?.observations;
  if (!obs || obs.payTapAtMs !== undefined) return;
  obs.payTapAtMs = atMs;
  obs.payTapAt = new Date(atMs).toISOString();
}

export function notePaykitPreparingSheetVisible(atMs = Date.now()): void {
  if (!currentReport) startPaykitLatency(atMs);
  const obs = currentReport?.observations;
  if (!obs || obs.preparingSheetVisibleAtMs !== undefined) return;
  obs.preparingSheetVisibleAtMs = atMs;
  obs.preparingSheetVisibleAt = new Date(atMs).toISOString();
}

export function notePaykitSliderEnabled(atMs = Date.now()): void {
  if (!currentReport) startPaykitLatency(atMs);
  const obs = currentReport?.observations;
  if (!obs || obs.sliderEnabledAtMs !== undefined) return;
  obs.sliderEnabledAtMs = atMs;
  obs.sliderEnabledAt = new Date(atMs).toISOString();
}

export function notePaykitSendSuccess(atMs = Date.now()): void {
  if (!currentReport) startPaykitLatency(atMs);
  const obs = currentReport?.observations;
  if (!obs || obs.sendSuccessAtMs !== undefined) return;
  obs.sendSuccessAtMs = atMs;
  obs.sendSuccessAt = new Date(atMs).toISOString();
}

export function notePaykitLogcatFindings(findings: PaykitLogcatFindings): void {
  if (!currentReport) startPaykitLatency(Date.now());
  if (!currentReport) return;
  currentReport.observations.logcat = findings;
}

function diffMs(startMs: number | undefined, endMs: number | undefined): number | undefined {
  if (startMs === undefined || endMs === undefined) return undefined;
  return endMs - startMs;
}

function refreshDerivedIntervals(report: PaykitLatencyReport): void {
  const obs = report.observations;
  if (obs.auto_present === undefined && report.path !== 'unknown') {
    obs.auto_present = report.path === 'auto-sheet';
  }
  const sentToBellMs = diffMs(obs.orderSentAtMs, obs.bellVisibleAtMs);
  const bellToPreparingSheetMs = diffMs(obs.bellVisibleAtMs, obs.preparingSheetVisibleAtMs);
  const payTapToPreparingSheetMs = diffMs(obs.payTapAtMs, obs.preparingSheetVisibleAtMs);
  const preparingToSliderEnabledMs = diffMs(obs.preparingSheetVisibleAtMs, obs.sliderEnabledAtMs);
  const payTapToPreparationStartMs = diffMs(obs.payTapAtMs, obs.logcat?.preparationStartedAtMs);
  obs.intervalsMs = {
    ...(sentToBellMs !== undefined ? { sentToBellMs } : {}),
    ...(bellToPreparingSheetMs !== undefined ? { bellToPreparingSheetMs } : {}),
    ...(payTapToPreparingSheetMs !== undefined ? { payTapToPreparingSheetMs } : {}),
    ...(preparingToSliderEnabledMs !== undefined ? { preparingToSliderEnabledMs } : {}),
    ...(payTapToPreparationStartMs !== undefined ? { payTapToPreparationStartMs } : {}),
  };
}

export function recordPaykitStage(
  stage: PaykitStage,
  startedAtMs: number,
  completedAtMs = Date.now(),
  note?: string,
): PaykitStageEntry {
  if (!currentReport) startPaykitLatency(startedAtMs);
  const report = currentReport!;
  const safeCompleted = Math.max(startedAtMs, completedAtMs);
  const entry: PaykitStageEntry = {
    stage,
    startedAt: new Date(startedAtMs).toISOString(),
    completedAt: new Date(safeCompleted).toISOString(),
    durationMs: safeCompleted - startedAtMs,
    sinceOrderPlacedMs: Math.max(0, safeCompleted - report.orderPlacedAtMs),
    ...(report.path !== 'unknown' ? { path: report.path } : {}),
    ...(note ? { note } : {}),
  };
  report.stages.push(entry);
  return entry;
}

export function markPaykitPassed(): void {
  if (!currentReport || currentReport.outcome === 'failed') return;
  currentReport.outcome = 'passed';
}

export function markPaykitFailure(stage: string, reason: string): void {
  if (!currentReport) startPaykitLatency(Date.now());
  if (!currentReport) return;
  if (currentReport.outcome === 'failed' && currentReport.failedStage) return;
  currentReport.outcome = 'failed';
  currentReport.failedStage = stage;
  currentReport.failureReason = reason;
}

function fmtSec(ms: number | undefined): string {
  if (ms === undefined) return 'n/a';
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatPaykitLatencyMarkdown(report: PaykitLatencyReport): string {
  refreshDerivedIntervals(report);
  const heading = report.spec ? `## Paykit payment latency (${report.spec})` : '## Paykit payment latency';
  const lines: string[] = [
    heading,
    '',
    `- Run: \`${report.runId}\` | Commit: \`${report.commit ? report.commit.slice(0, 7) : 'local'}\` | Bitkit APK: \`${report.bitkitApkTag || 'unknown'}\` | Path: \`${report.path}\` | Outcome: \`${report.outcome}\``,
    '',
    '| Stage | Step time | Since order placed | Path | Note |',
    '| --- | ---: | ---: | --- | --- |',
  ];
  for (const s of report.stages) {
    const stepSec = `${(s.durationMs / 1000).toFixed(1)}s`;
    const totalSec = `${(s.sinceOrderPlacedMs / 1000).toFixed(1)}s`;
    const note = (s.note ?? '').replace(/\|/g, '/');
    lines.push(`| ${s.stage} | ${stepSec} | ${totalSec} | ${s.path ?? report.path} | ${note} |`);
  }
  if (report.outcome === 'failed' && report.failedStage) {
    lines.push('', `Failed at stage \`${report.failedStage}\`: ${report.failureReason ?? 'unknown error'}`);
  }
  lines.push('');
  return lines.join('\n');
}

/** Plain-English observations summary for GitHub Step Summary (informational, not pass/fail). */
export function formatPaykitFindingsMarkdown(report: PaykitLatencyReport): string {
  refreshDerivedIntervals(report);
  const obs = report.observations;
  const intervals = obs.intervalsMs;
  const logcat = obs.logcat;
  const autoLabel =
    obs.auto_present === undefined ? 'unknown' : obs.auto_present ? 'true (auto-sheet)' : 'false (bell fallback)';

  const lines: string[] = [
    '## Paykit findings',
    '',
    '_Observations only (not pass/fail gates)._',
    '',
    `- **Auto-present**: \`${autoLabel}\``,
  ];

  if (obs.auto_present === false) {
    if (logcat && logcat.presentationRejections.length > 0) {
      lines.push(`- **Auto-present rejection/blocked reasons in logcat** (${logcat.presentationRejections.length}):`);
      for (const reason of logcat.presentationRejections.slice(0, 8)) {
        lines.push(`  - \`${reason.replace(/`/g, "'")}\``);
      }
    } else {
      lines.push('- **Auto-present rejection/blocked reason in logcat**: not logged');
    }
  } else if (logcat && logcat.presentationRejections.length > 0) {
    lines.push(`- **Presentation rejection/blocked lines seen before auto-present** (${logcat.presentationRejections.length}):`);
    for (const reason of logcat.presentationRejections.slice(0, 5)) {
      lines.push(`  - \`${reason.replace(/`/g, "'")}\``);
    }
  }

  lines.push(
    '',
    '| Observation | Timestamp (UTC) | Derived interval |',
    '| --- | --- | ---: |',
    `| Order sent | \`${obs.orderSentAt}\` | — |`,
    `| Bell visible | \`${obs.bellVisibleAt ?? 'n/a'}\` | sent → bell: ${fmtSec(intervals.sentToBellMs)} |`,
    `| Pay tapped (bell path) | \`${obs.payTapAt ?? 'n/a'}\` | — |`,
    `| Preparation started (logcat \`ts - resolveMs\`) | \`${logcat?.preparationStartedAt ?? 'n/a'}\` | pay-tap → preparation start: ${fmtSec(intervals.payTapToPreparationStartMs)} |`,
    `| Preparing sheet visible | \`${obs.preparingSheetVisibleAt ?? 'n/a'}\` | bell → preparing: ${fmtSec(intervals.bellToPreparingSheetMs)} / pay-tap → preparing: ${fmtSec(intervals.payTapToPreparingSheetMs)} |`,
    `| Slider enabled | \`${obs.sliderEnabledAt ?? 'n/a'}\` | preparing → slider enabled: ${fmtSec(intervals.preparingToSliderEnabledMs)} |`,
    `| SendSuccess | \`${obs.sendSuccessAt ?? 'n/a'}\` | — |`,
  );

  if (logcat?.resolveMs !== undefined || logcat?.dispatchMs !== undefined) {
    const resolveStr = logcat.resolveMs !== undefined ? `${logcat.resolveMs}ms (${fmtSec(logcat.resolveMs)})` : 'not logged';
    const dispatchStr = logcat.dispatchMs !== undefined ? `${logcat.dispatchMs}ms (${fmtSec(logcat.dispatchMs)})` : 'not logged';
    lines.push(
      '',
      `- **Bitkit request preparation**: \`resolveMs=${resolveStr}\`, \`dispatchMs=${dispatchStr}\` (logged at \`${logcat.preparationLoggedAt ?? 'unknown'}\`).`,
    );
  } else {
    lines.push('', '- **Bitkit request preparation**: `resolveMs` / `dispatchMs` not logged.');
  }

  if (logcat && logcat.paykitOpQueueSummary.length > 0) {
    lines.push(
      '',
      '### Paykit operation queue & work summary',
      '',
      '| Operation | Count | Avg queue | Max queue | Avg work | Max work |',
      '| --- | ---: | ---: | ---: | ---: | ---: |',
    );
    for (const op of logcat.paykitOpQueueSummary) {
      lines.push(
        `| \`${op.op.replace(/\|/g, '/')}\` | ${op.count} | ${fmtSec(op.avgQueueMs)} | ${fmtSec(op.maxQueueMs)} | ${fmtSec(op.avgWorkMs)} | ${fmtSec(op.maxWorkMs)} |`,
      );
    }
  }

  if (obs.addToCart) {
    const cart = obs.addToCart;
    lines.push(
      '',
      '### Add-to-cart timing (observations)',
      '',
      `- Listing open → Buy visible: **${fmtSec(cart.openToBuyVisibleMs)}** (\`${cart.listingOpenAt}\` → \`${cart.buyVisibleAt}\`)`,
      `- Buy click → badge seen: **${fmtSec(cart.buyClickToBadgeSeenMs)}** (\`${cart.badgeSeenAt ?? 'n/a'}\`; badge → step return: ${fmtSec(cart.badgeSeenToReturnMs)})`,
      `- Buy click → ${cart.outcome} (step return): **${fmtSec(cart.buyClickToOutcomeMs)}** (\`${cart.buyClickedAt}\` → \`${cart.outcomeAt}\`)`,
    );
    if (cart.requests.length > 0) {
      lines.push(
        '',
        '| Method | Path | Status | After Buy click |',
        '| --- | --- | ---: | ---: |',
      );
      for (const req of cart.requests.slice(0, 30)) {
        lines.push(`| ${req.method} | \`${req.path.replace(/\|/g, '/')}\` | ${req.status} | +${fmtSec(req.elapsedMs)} |`);
      }
    } else {
      lines.push('- Shop network requests between Buy click and outcome: none captured.');
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function writePaykitLatencyReport(
  outPath = path.resolve('artifacts', 'paykit-latency.json'),
): PaykitLatencyReport | undefined {
  if (!currentReport) return undefined;
  refreshDerivedIntervals(currentReport);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(currentReport, null, 2)}\n`);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    fs.appendFileSync(
      summaryPath,
      `\n${formatPaykitLatencyMarkdown(currentReport)}\n${formatPaykitFindingsMarkdown(currentReport)}`,
    );
  }
  return currentReport;
}

export function resetPaykitLatencyForTest(): void {
  resetPaykitLatency();
}
