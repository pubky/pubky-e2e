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

function main(): void {
  const root = path.resolve('artifacts', 'videos');
  const slow: string[] = [];
  if (fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const timing = path.join(root, entry.name, 'timing.json');
      if (!fs.existsSync(timing)) continue;
      for (const sample of durationsFrom(timing)) {
        if (sample.ms <= THRESHOLD_MS) continue;
        const seconds = Math.ceil(sample.ms / 1000);
        slow.push(`${sample.journey}: Pubky auth took ${seconds}s (threshold 10s)`);
      }
    }
  }
  if (slow.length === 0) {
    console.log('Pubky auth stayed within 10s.');
    return;
  }
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) fs.appendFileSync(summary, `\n## Pubky auth\n\n`);
  for (const line of slow) {
    console.log(`::warning::${line}`);
    if (summary) fs.appendFileSync(summary, `${line}\n`);
  }
}

main();
