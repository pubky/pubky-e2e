import fs from 'node:fs';
import path from 'node:path';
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

export type PaykitLatencyReport = {
  runId: string;
  commit: string;
  bitkitApkTag: string;
  orderPlacedAt: string;
  orderPlacedAtMs: number;
  path: PaykitPath;
  outcome: 'passed' | 'failed' | 'incomplete';
  failedStage?: string;
  failureReason?: string;
  stages: PaykitStageEntry[];
};

let currentReport: PaykitLatencyReport | undefined;

export function startPaykitLatency(orderPlacedAtMs: number): void {
  const startedIso = new Date(orderPlacedAtMs).toISOString();
  currentReport = {
    runId: process.env.GITHUB_RUN_ID?.trim() || RUN_ID,
    commit: process.env.GITHUB_SHA?.trim() || '',
    bitkitApkTag: process.env.BITKIT_APK_TAG?.trim() || process.env.BITKIT_APK_VERSION?.trim() || '',
    orderPlacedAt: startedIso,
    orderPlacedAtMs,
    path: 'unknown',
    outcome: 'incomplete',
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
  if (currentReport) currentReport.path = deliveryPath;
}

export function getPaykitPath(): PaykitPath {
  return currentReport?.path ?? 'unknown';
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

export function formatPaykitLatencyMarkdown(report: PaykitLatencyReport): string {
  const lines: string[] = [
    '## Paykit payment latency',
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

export function writePaykitLatencyReport(
  outPath = path.resolve('artifacts', 'paykit-latency.json'),
): PaykitLatencyReport | undefined {
  if (!currentReport) return undefined;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(currentReport, null, 2)}\n`);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    fs.appendFileSync(summaryPath, `\n${formatPaykitLatencyMarkdown(currentReport)}`);
  }
  return currentReport;
}

export function resetPaykitLatencyForTest(): void {
  currentReport = undefined;
}
