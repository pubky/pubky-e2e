import fs from 'node:fs';
import path from 'node:path';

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
}

main();
