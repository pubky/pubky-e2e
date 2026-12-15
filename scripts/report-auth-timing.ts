import fs from 'node:fs';
import path from 'node:path';
import { paymentStepWarnMs } from '../src/lib/payment-timing';

/**
 * Warns when a pubky auth took longer than 10s. The test itself stays green.
 * Durations are written into each journey's timing.json as authDurationsMs.
 */

const THRESHOLD_MS = 10_000;

function durationsFrom(file: string): Array<{ journey: string; ms: number }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || !('authDurationsMs' in parsed)) return [];
  const value = (parsed as { authDurationsMs?: unknown }).authDurationsMs;
  if (!value || typeof value !== 'object') return [];
  const found: Array<{ journey: string; ms: number }> = [];
  for (const [journey, list] of Object.entries(value)) {
    if (!Array.isArray(list)) continue;
    for (const ms of list) {
      if (typeof ms === 'number' && Number.isFinite(ms)) found.push({ journey, ms });
    }
  }
  return found;
}

function excerptsFrom(file: string): Array<{ journey: string; lines: string[] }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || !('authLogExcerpt' in parsed)) return [];
  const value = (parsed as { authLogExcerpt?: unknown }).authLogExcerpt;
  if (!value || typeof value !== 'object') return [];
  const found: Array<{ journey: string; lines: string[] }> = [];
  for (const [journey, windows] of Object.entries(value)) {
    if (!Array.isArray(windows)) continue;
    windows.forEach((window, index) => {
      if (!Array.isArray(window)) return;
      const safe = window.filter(
        (line): line is string => typeof line === 'string' && line.length > 0 && line.length <= 220,
      );
      found.push({ journey: windows.length > 1 ? `${journey} #${index + 1}` : journey, lines: safe.slice(0, 40) });
    });
  }
  return found;
}

type PaymentStep = {
  spec: string;
  name: string;
  offsetMs: number;
  stepMs: number;
  excerpt: string[];
  at: string;
};

function asSteps(value: unknown, spec: string): PaymentStep[] {
  if (!Array.isArray(value)) return [];
  const steps: PaymentStep[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object') continue;
    const record = row as { name?: unknown; offsetMs?: unknown; stepMs?: unknown; excerpt?: unknown; at?: unknown; spec?: unknown };
    if (typeof record.name !== 'string' || typeof record.offsetMs !== 'number' || typeof record.stepMs !== 'number') continue;
    const excerpt = Array.isArray(record.excerpt)
      ? record.excerpt.filter((line): line is string => typeof line === 'string' && line.length > 0 && line.length <= 220).slice(0, 12)
      : [];
    steps.push({
      spec: typeof record.spec === 'string' ? record.spec : spec,
      name: record.name,
      offsetMs: record.offsetMs,
      stepMs: record.stepMs,
      excerpt,
      at: typeof record.at === 'string' ? record.at : '',
    });
  }
  return steps;
}

function paymentSteps(): PaymentStep[] {
  const jsonl = path.resolve('artifacts', 'paykit', 'milestones.jsonl');
  if (fs.existsSync(jsonl)) {
    const steps: PaymentStep[] = [];
    for (const line of fs.readFileSync(jsonl, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        steps.push(...asSteps([JSON.parse(line)], 'run'));
      } catch {
        // A torn line is ignored. The timing.json copy is the fallback when the log is empty.
      }
    }
    if (steps.length > 0) return steps;
  }
  const root = path.resolve('artifacts', 'videos');
  if (!fs.existsSync(root)) return [];
  const steps: PaymentStep[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const timing = path.join(root, entry.name, 'timing.json');
    if (!fs.existsSync(timing)) continue;
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(timing, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || !('paymentMilestones' in parsed)) continue;
      const milestones = (parsed as { paymentMilestones?: unknown }).paymentMilestones;
      const logs = (parsed as { paymentLogExcerpt?: unknown }).paymentLogExcerpt;
      const rows = asSteps(milestones, entry.name);
      if (logs && typeof logs === 'object') {
        for (const row of rows) {
          const excerpt = (logs as Record<string, unknown>)[row.name];
          if (!Array.isArray(excerpt)) continue;
          row.excerpt = excerpt
            .filter((line): line is string => typeof line === 'string' && line.length > 0 && line.length <= 220)
            .slice(0, 12);
        }
      }
      steps.push(...rows);
    } catch {
      // Unreadable timing is skipped.
    }
  }
  return steps;
}

function sequences(steps: PaymentStep[]): PaymentStep[][] {
  const groups: PaymentStep[][] = [];
  let current: PaymentStep[] = [];
  for (const step of steps) {
    const previous = current.at(-1);
    const clockReset = previous !== undefined && step.offsetMs + 1_000 < previous.offsetMs;
    const specChanged = previous !== undefined && step.spec !== previous.spec;
    if (clockReset || specChanged) {
      groups.push(current);
      current = [];
    }
    current.push(step);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function reportPayments(): void {
  const steps = paymentSteps();
  if (steps.length === 0) return;
  const threshold = paymentStepWarnMs();
  const thresholdSeconds = Math.ceil(threshold / 1000);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const write = (line: string): void => {
    console.log(line);
    if (summary) fs.appendFileSync(summary, `${line}\n`);
  };
  write('');
  write('## Payment steps');
  write('');
  write(
    `Buyer purchase payment steps are timed from the checkout Pay click. A receiving step is timed from the start of the sell-page wait. A step over ${thresholdSeconds}s is slow and still passes. The test performs one deliberate interaction per step with zero retries, does not background Bitkit or pull to refresh, and waits patiently for Paykit delivery and SendConfirmation while failing fast on explicit Bitkit error screens. If the auto-sheet is missed and PaymentRequestsBell is visible, the test logs a WARN and opens the pending list once to tap the matching Pay button once. The scoped web order card is the pass. The activity row is polled for up to 60s after mining 2 blocks.`,
  );
  write('');
  const receiving = steps.filter((step) => /receiving/i.test(step.name));
  const payment = steps.filter((step) => !/receiving/i.test(step.name));
  const groups = [...sequences(receiving), ...sequences(payment)];
  for (const group of groups) {
    const started = group[0]?.at || group[0]?.spec || 'run';
    write(`### ${group[0]?.spec ?? 'run'} ${started}`);
    write('');
    write('| Step | This step | From clock start | Flag |');
    write('| --- | ---: | ---: | --- |');
    for (const step of group) {
      const stepSeconds = Math.max(0, Math.ceil(step.stepMs / 1000));
      const fromStart = Math.max(0, Math.ceil(step.offsetMs / 1000));
      const flag = step.stepMs > threshold ? 'slow' : '';
      write(`| ${step.name} | ${stepSeconds}s | ${fromStart}s | ${flag} |`);
    }
    write('');
    for (const step of group) {
      if (step.stepMs <= threshold) continue;
      const stepSeconds = Math.max(1, Math.ceil(step.stepMs / 1000));
      console.log(`::warning::${step.name} took ${stepSeconds}s (threshold ${thresholdSeconds}s).`);
      if (summary) fs.appendFileSync(summary, `${step.name} took ${stepSeconds}s (threshold ${thresholdSeconds}s).\n`);
      write(`${step.name} logcat`);
      if (step.excerpt.length === 0) {
        write('No Paykit, payment-request, LDK, or relay lines in this window.');
        continue;
      }
      for (const line of step.excerpt.slice(0, 8)) write(line);
      write('');
    }
  }
}

function main(): void {
  const root = path.resolve('artifacts', 'videos');
  const slow: string[] = [];
  const measured: string[] = [];
  const excerpts: Array<{ journey: string; lines: string[] }> = [];
  if (fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const timing = path.join(root, entry.name, 'timing.json');
      if (!fs.existsSync(timing)) continue;
      for (const sample of durationsFrom(timing)) {
        const seconds = Math.ceil(sample.ms / 1000);
        measured.push(`${sample.journey}: pubky auth took ${seconds}s`);
        if (sample.ms > THRESHOLD_MS) {
          slow.push(`${sample.journey}: Pubky auth took ${seconds}s (threshold 10s)`);
        }
      }
      excerpts.push(...excerptsFrom(timing));
    }
  }
  if (measured.length === 0) {
    console.log('No pubky auth durations were recorded.');
  } else {
    for (const line of measured) console.log(line);
  }
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (slow.length === 0 && measured.length > 0) {
    console.log('Pubky auth stayed within 10s.');
  }
  if (summary && (slow.length > 0 || excerpts.length > 0)) {
    fs.appendFileSync(summary, '\n## Pubky auth\n\n');
  }
  for (const line of slow) {
    console.log(`::warning::${line}`);
    if (summary) fs.appendFileSync(summary, `${line}\n`);
  }
  for (const excerpt of excerpts) {
    const heading = `${excerpt.journey} auth logcat`;
    console.log(heading);
    if (summary) fs.appendFileSync(summary, `\n${heading}\n`);
    if (excerpt.lines.length === 0) {
      console.log('No republish, Paykit queue, or relay 408/429 lines.');
      if (summary) fs.appendFileSync(summary, 'No republish, Paykit queue, or relay 408/429 lines.\n');
      continue;
    }
    for (const line of excerpt.lines) {
      console.log(line);
      if (summary) fs.appendFileSync(summary, `${line}\n`);
    }
  }
  reportPayments();
}

main();
