import fs from 'node:fs';
import path from 'node:path';

/**
 * Checks the redaction ledger before the videos are placed on one timeline.
 * A malformed window deletes that test's recordings instead of publishing them.
 * The combined video removes each window from both halves together.
 */

type LedgerLine = { startMs?: unknown; endMs?: unknown };

function readLines(file: string): LedgerLine[] | 'malformed' {
  if (!fs.existsSync(file)) return [];
  const lines: LedgerLine[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (!parsed || typeof parsed !== 'object') return 'malformed';
      lines.push(parsed as LedgerLine);
    } catch {
      return 'malformed';
    }
  }
  return lines;
}

function main(): void {
  const root = path.resolve(process.argv[2] ?? 'artifacts/videos');
  if (!fs.existsSync(root)) {
    console.log('No video directory. Nothing to redact.');
    return;
  }
  const failures: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(root, entry.name);
    const lines = readLines(path.join(directory, 'redactions.ndjson'));
    if (lines === 'malformed') {
      failures.push(`${entry.name}: a redaction window was not valid JSON, so its recordings were removed.`);
      fs.rmSync(directory, { recursive: true, force: true });
      continue;
    }
    const broken = lines.find((line) => {
      const startMs = typeof line.startMs === 'number' ? line.startMs : Number.NaN;
      const endMs = typeof line.endMs === 'number' ? line.endMs : Number.NaN;
      return !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs;
    });
    if (broken) {
      failures.push(`${entry.name}: a redaction window was malformed, so its recordings were removed.`);
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
  if (failures.length === 0) {
    console.log('Redaction windows are valid. Cuts are applied when the halves are aligned.');
    return;
  }
  throw new Error(failures.join('\n'));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Redaction check failed.');
  process.exit(1);
}
