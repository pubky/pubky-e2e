import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Cuts recorded spans that contain the Bitkit mnemonic or the SMS code.
 * A span that cannot be removed deletes the file instead of leaving the secret on screen.
 * The Android recording opens when the first seed entry ends, so the pre-roll is cut too.
 */

type WindowLine = {
  file?: unknown;
  startedAtMs?: unknown;
  startMs?: unknown;
  endMs?: unknown;
  label?: unknown;
};

type Cut = { start: number; end: number; label?: string };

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

function cutsFor(lines: WindowLine[], fileName: string, duration: number): Cut[] | 'malformed' {
  const cuts: Cut[] = [];
  for (const line of lines) {
    if (typeof line.file !== 'string' || path.basename(line.file) !== fileName) continue;
    const origin = typeof line.startedAtMs === 'number' ? line.startedAtMs : Number.NaN;
    const startMs = typeof line.startMs === 'number' ? line.startMs : Number.NaN;
    const endMs = typeof line.endMs === 'number' ? line.endMs : Number.NaN;
    if (!Number.isFinite(origin) || !Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return 'malformed';
    }
    const start = Math.max(0, (startMs - origin) / 1000);
    const end = Math.min(duration, (endMs - origin) / 1000);
    if (end - start < 0.05) continue;
    const label = typeof line.label === 'string' && line.label.trim() ? line.label.trim() : 'removed';
    cuts.push({ start, end, label });
  }
  return mergeCuts(cuts);
}

function mergeCuts(cuts: Cut[]): Cut[] {
  const sorted = [...cuts].sort((left, right) => left.start - right.start);
  const merged: Cut[] = [];
  for (const cut of sorted) {
    const last = merged.at(-1);
    if (last && cut.start <= last.end + 0.05) {
      last.end = Math.max(last.end, cut.end);
      if (last.label === 'removed' && cut.label) last.label = cut.label;
      continue;
    }
    merged.push({ ...cut });
  }
  return merged;
}

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
];

function findFont(): string | undefined {
  return FONT_CANDIDATES.find((candidate) => fs.existsSync(candidate));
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

function videoSize(file: string): { width: number; height: number } | undefined {
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', file],
    { encoding: 'utf8' },
  );
  const match = /^(\d+)x(\d+)/.exec(probe.stdout.trim());
  if (!match) return undefined;
  return { width: Number(match[1]), height: Number(match[2]) };
}

function cutFile(source: string, cuts: Cut[]): boolean {
  const duration = durationSeconds(source);
  const size = videoSize(source);
  if (duration === undefined || !size) return false;
  const extension = path.extname(source).toLowerCase();
  const temporary = `${source}.cut${extension}`;
  const font = findFont();
  const chains: string[] = [];
  const pieces: string[] = [];
  let cursor = 0;
  let index = 0;
  const keep = (start: number, end: number): void => {
    const label = `k${index}`;
    chains.push(
      `[0:v]trim=start=${start.toFixed(3)}:end=${end.toFixed(3)},setpts=PTS-STARTPTS,fps=30,scale=${size.width}:${size.height},setsar=1,format=yuv420p[${label}]`,
    );
    pieces.push(`[${label}]`);
    index += 1;
  };
  const card = (text: string): void => {
    const label = `c${index}`;
    const safe = text.replace(/[\\':]/g, ' ');
    const fontfile = font ? `fontfile='${font.replace(/:/g, '\\:')}':` : '';
    chains.push(
      `color=c=0x111111:s=${size.width}x${size.height}:d=1:r=30,format=yuv420p,drawtext=${fontfile}text='${safe}':x=(w-text_w)/2:y=(h-text_h)/2:fontsize=28:fontcolor=white[${label}]`,
    );
    pieces.push(`[${label}]`);
    index += 1;
  };
  for (const cut of cuts) {
    if (cut.start > cursor + 0.05) keep(cursor, cut.start);
    if (cut.label && cut.start > 0.2) card(cut.label);
    cursor = Math.max(cursor, cut.end);
  }
  if (duration - cursor > 0.05) keep(cursor, duration);
  if (pieces.length === 0) return false;
  chains.push(`${pieces.join('')}concat=n=${pieces.length}:v=1:a=0[v]`);
  const result = spawnSync(
    'ffmpeg',
    ['-y', '-i', source, '-filter_complex', chains.join(';'), '-map', '[v]', '-an', ...codecArgs(extension, false), temporary],
    { encoding: 'utf8' },
  );
  if (result.status !== 0 || !fileOk(temporary)) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-6).join(' ');
    warn(`ffmpeg could not cut ${path.basename(source)}. ${detail}`);
    fs.rmSync(temporary, { force: true });
    return false;
  }
  fs.renameSync(temporary, source);
  console.log(`Cut ${cuts.length} span(s) from ${path.basename(source)}.`);
  return true;
}

const failures: string[] = [];

function fail(testName: string, message: string): void {
  const line = `${testName}: ${message}`;
  warn(line);
  failures.push(line);
}

function readTiming(directory: string): { revealAtMs?: number; androidStartedAtMs?: number; android?: string } {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(directory, 'timing.json'), 'utf8'));
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as { revealAtMs?: number; androidStartedAtMs?: number; android?: string };
  } catch {
    return {};
  }
}

function redactSpec(directory: string): void {
  const testName = path.basename(directory);
  const ledger = path.join(directory, 'redactions.ndjson');
  const lines = readLines(ledger);
  const timing = readTiming(directory);
  const names = new Set<string>();
  for (const line of lines) {
    if (typeof line.file === 'string') names.add(path.basename(line.file));
  }
  if (typeof timing.android === 'string' && typeof timing.revealAtMs === 'number') names.add(timing.android);
  for (const name of names) {
    const source = path.join(directory, name);
    const namedInLedger = lines.some((line) => typeof line.file === 'string' && path.basename(line.file) === name);
    if (!fileOk(source)) {
      if (namedInLedger) fail(testName, `no recording at ${name} for a redaction window.`);
      continue;
    }
    const duration = durationSeconds(source);
    if (duration === undefined) {
      fail(testName, `could not read the duration of ${name}. Removing it so the secret frames are not uploaded.`);
      fs.rmSync(source, { force: true });
      continue;
    }
    const cuts = cutsFor(lines, name, duration);
    if (cuts === 'malformed') {
      fail(testName, `redaction removed ${name} because a cut window was malformed.`);
      fs.rmSync(source, { force: true });
      continue;
    }
    const isAndroid = name === timing.android;
    const revealOffset =
      isAndroid &&
      typeof timing.revealAtMs === 'number' &&
      typeof timing.androidStartedAtMs === 'number' &&
      timing.revealAtMs > timing.androidStartedAtMs
        ? (timing.revealAtMs - timing.androidStartedAtMs) / 1000
        : 0;
    const withOpening = revealOffset > 0.3 ? mergeCuts([{ start: 0, end: Math.min(duration, revealOffset) }, ...cuts]) : cuts;
    if (withOpening.length === 0) continue;
    if (!cutFile(source, withOpening)) {
      fail(testName, `redaction removed ${name} because the secret frames could not be cut out.`);
      fs.rmSync(source, { force: true });
      continue;
    }
    if (isAndroid && revealOffset > 0.3 && typeof timing.revealAtMs === 'number') {
      const updated = readTiming(directory);
      fs.writeFileSync(
        path.join(directory, 'timing.json'),
        `${JSON.stringify({ ...updated, androidStartedAtMs: timing.revealAtMs }, null, 2)}\n`,
      );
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
