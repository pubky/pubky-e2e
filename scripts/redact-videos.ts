import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Blacks out recorded frames that contain the Bitkit mnemonic or the SMS form.
 * Durations and timing.json start times stay put, so the side-by-side video
 * keeps the same sync. A frame that cannot be blacked out is deleted instead
 * of uploaded.
 */

type WindowLine = {
  file?: unknown;
  startedAtMs?: unknown;
  startMs?: unknown;
  endMs?: unknown;
};

type Window = { start: number; end: number };

function warn(message: string): void {
  console.warn(message);
}

function fileOk(file: string): boolean {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

function durationSeconds(file: string): number | undefined {
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
    { encoding: 'utf8' },
  );
  if (probe.status !== 0) return undefined;
  const value = Number.parseFloat(probe.stdout.trim());
  return Number.isFinite(value) ? value : undefined;
}

function readLines(file: string): WindowLine[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .flatMap((line) => {
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object') return [];
        return [parsed as WindowLine];
      } catch {
        warn(`Skipped a redaction line that was not JSON in ${file}.`);
        return [];
      }
    });
}

function windowsFor(lines: WindowLine[], fileName: string, duration: number): Window[] {
  const windows: Window[] = [];
  let blackAll = false;
  for (const line of lines) {
    if (typeof line.file !== 'string' || path.basename(line.file) !== fileName) continue;
    const startedAtMs = typeof line.startedAtMs === 'number' ? line.startedAtMs : Number.NaN;
    const startMs = typeof line.startMs === 'number' ? line.startMs : Number.NaN;
    const endMs = typeof line.endMs === 'number' ? line.endMs : Number.NaN;
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      blackAll = true;
      continue;
    }
    const start = Math.max(0, (startMs - startedAtMs) / 1000);
    const end = Math.min(duration, (endMs - startedAtMs) / 1000);
    if (end - start < 0.05) continue;
    windows.push({ start, end });
  }
  if (blackAll) return [{ start: 0, end: duration }];
  return windows;
}

function drawbox(windows: Window[]): string {
  const enable = windows
    .map((window) => `between(t\\,${window.start.toFixed(3)}\\,${window.end.toFixed(3)})`)
    .join('+');
  return `drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill:enable='${enable}'`;
}

function codecArgs(extension: string, keepTimestamps: boolean): string[] {
  if (extension === '.webm') {
    return ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '1M'];
  }
  // Screen recordings are concatenated chunks. Passthrough keeps their timestamps,
  // so a black window stays at the same moment and the file keeps its length.
  const timing = keepTimestamps ? ['-fps_mode', 'passthrough'] : [];
  return [...timing, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
}

function transcode(source: string, filter: string, destination: string, keepTimestamps: boolean): boolean {
  const extension = path.extname(destination).toLowerCase();
  const result = spawnSync(
    'ffmpeg',
    ['-y', '-i', source, '-vf', filter, '-an', ...codecArgs(extension, keepTimestamps), destination],
    { encoding: 'utf8' },
  );
  if (result.status === 0 && fileOk(destination)) return true;
  const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-6).join(' ');
  warn(`ffmpeg could not write ${path.basename(destination)}. ${detail}`);
  fs.rmSync(destination, { force: true });
  return false;
}

/** A few seconds of container drift is normal for concatenated screen recordings. */
const DURATION_TOLERANCE_SECONDS = 5;

function limitDuration(source: string, destination: string, seconds: number): boolean {
  const extension = path.extname(destination).toLowerCase();
  const result = spawnSync(
    'ffmpeg',
    ['-y', '-i', source, '-t', seconds.toFixed(3), '-an', ...codecArgs(extension, false), destination],
    { encoding: 'utf8' },
  );
  if (result.status === 0 && fileOk(destination)) return true;
  const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-4).join(' ');
  warn(`ffmpeg could not trim ${path.basename(destination)}. ${detail}`);
  fs.rmSync(destination, { force: true });
  return false;
}

function redactFile(source: string, windows: Window[]): boolean {
  const extension = path.extname(source).toLowerCase();
  const temporary = `${source}.redacted${extension}`;
  const before = durationSeconds(source);
  // Constant frame rate from the first frame. Passthrough kept timestamp gaps from
  // concatenated screenrecord chunks, and the seller listing file grew from 383s to 396s.
  const filter = `setpts=PTS-STARTPTS,${drawbox(windows)}`;
  if (!transcode(source, filter, temporary, false)) return false;
  let after = durationSeconds(temporary);
  if (before !== undefined && after !== undefined && after - before > 0.5) {
    const trimmed = `${source}.trimmed${extension}`;
    if (limitDuration(temporary, trimmed, before)) {
      fs.renameSync(trimmed, temporary);
      after = durationSeconds(temporary);
      console.log(`Trimmed ${path.basename(source)} back to ${before.toFixed(3)}s after re-encoding.`);
    }
  }
  if (before !== undefined && after !== undefined && before - after > DURATION_TOLERANCE_SECONDS) {
    const padded = `${source}.padded${extension}`;
    const missing = before - after;
    if (transcode(temporary, `tpad=stop_mode=clone:stop_duration=${missing.toFixed(3)}`, padded, false)) {
      fs.renameSync(padded, temporary);
      after = durationSeconds(temporary);
      console.log(`Padded ${path.basename(source)} by ${missing.toFixed(3)}s so the redacted file keeps its length.`);
    }
  }
  if (before !== undefined && after !== undefined && Math.abs(before - after) > DURATION_TOLERANCE_SECONDS) {
    warn(`Redacted ${path.basename(source)} changed duration from ${before} to ${after}.`);
    fs.rmSync(temporary, { force: true });
    return false;
  }
  fs.renameSync(temporary, source);
  console.log(`Blacked out ${windows.length} span(s) in ${path.basename(source)}.`);
  return true;
}

const failures: string[] = [];

function fail(testName: string, message: string): void {
  const line = `${testName}: ${message}`;
  warn(line);
  failures.push(line);
}

function redactSpec(directory: string): void {
  const testName = path.basename(directory);
  const ledger = path.join(directory, 'redactions.ndjson');
  const lines = readLines(ledger);
  if (lines.length === 0) return;
  const names = new Set<string>();
  for (const line of lines) {
    if (typeof line.file === 'string') names.add(path.basename(line.file));
  }
  for (const name of names) {
    const source = path.join(directory, name);
    if (!fileOk(source)) {
      fail(testName, `no recording at ${name} for a redaction window.`);
      continue;
    }
    const duration = durationSeconds(source);
    if (duration === undefined) {
      fail(testName, `could not read the duration of ${name}. Removing it so the secret frames are not uploaded.`);
      fs.rmSync(source, { force: true });
      continue;
    }
    const windows = windowsFor(lines, name, duration);
    if (windows.length === 0) continue;
    if (!redactFile(source, windows)) {
      fail(testName, `redaction removed ${name} because the secret frames could not be blacked out.`);
      fs.rmSync(source, { force: true });
    }
  }
}

function main(): void {
  const root = path.resolve(process.argv[2] ?? 'artifacts/videos');
  if (!fs.existsSync(root)) {
    warn(`No video directory at ${root}. Nothing to redact.`);
    return;
  }
  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (ffmpeg.error || ffmpeg.status !== 0) {
    fail('recordings', 'ffmpeg is not available, so recordings that named a secret window were removed.');
  }
  const specs = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const spec of specs) {
    try {
      if (ffmpeg.error || ffmpeg.status !== 0) {
        const directory = path.join(root, spec.name);
        const lines = readLines(path.join(directory, 'redactions.ndjson'));
        for (const line of lines) {
          if (typeof line.file !== 'string') continue;
          const name = path.basename(line.file);
          fs.rmSync(path.join(directory, name), { force: true });
          fail(spec.name, `redaction removed ${name} because ffmpeg is not available.`);
        }
        continue;
      }
      redactSpec(path.join(root, spec.name));
    } catch (error) {
      fail(spec.name, `redaction failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Video redaction stopped.');
  process.exit(1);
}
