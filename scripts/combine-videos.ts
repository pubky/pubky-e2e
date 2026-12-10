import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Builds artifacts/videos/<spec>/<spec>.mp4 from the browser and Android recordings.
 * A missing input is reported by videos:check, which fails the job.
 */

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
];

type Segment = { file: string; startedAtMs: number; endedAtMs?: number; label: string };

type Timing = {
  browserStartedAtMs?: number;
  androidStartedAtMs?: number;
  browser?: string;
  android?: string;
  browserSegments?: Segment[];
};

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

function findFont(): string | undefined {
  return FONT_CANDIDATES.find((candidate) => fs.existsSync(candidate));
}

function ffmpegText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function readTiming(file: string): Timing | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return undefined;
    return parsed as Timing;
  } catch (error) {
    warn(`Could not read ${file}: ${error instanceof Error ? error.message : 'unknown error'}`);
    return undefined;
  }
}

function scaleChain(padSeconds: number, label: string | undefined, font: string | undefined): string {
  const pad = padSeconds > 0.001 ? `tpad=start_duration=${padSeconds.toFixed(3)}:start_mode=clone,` : '';
  const caption =
    label && font
      ? `,drawtext=fontfile='${ffmpegText(font)}':text='${ffmpegText(label)}':x=16:y=16:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=8`
      : '';
  return `${pad}scale=-2:720,setsar=1${caption}`;
}

function runFfmpeg(browserFile: string, androidFile: string, output: string, filter: string): boolean {
  const result = spawnSync(
    'ffmpeg',
    [
      '-y',
      '-i',
      browserFile,
      '-i',
      androidFile,
      '-filter_complex',
      filter,
      '-map',
      '[v]',
      '-an',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      output,
    ],
    { encoding: 'utf8' },
  );
  if (result.error) {
    warn(`ffmpeg could not be started: ${result.error.message}`);
    return false;
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-8).join(' ');
    warn(`ffmpeg exited ${result.status ?? 'unknown'} for ${output}. ${detail}`);
    return false;
  }
  return fileOk(output);
}

function logDuration(file: string): void {
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration,size', '-of', 'default=noprint_wrappers=1', file],
    { encoding: 'utf8' },
  );
  if (probe.status === 0 && probe.stdout.trim()) {
    console.log(`${path.basename(file)}: ${probe.stdout.trim().replace(/\n/g, ', ')}`);
  }
}

function probeDuration(file: string): number | undefined {
  const probe = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file],
    { encoding: 'utf8' },
  );
  const value = Number.parseFloat(probe.stdout.trim());
  return Number.isFinite(value) ? value : undefined;
}

function removedMs(directory: string, fromMs: number, toMs: number): number {
  const ledger = path.join(directory, 'redactions.ndjson');
  if (!fs.existsSync(ledger)) return 0;
  let total = 0;
  for (const line of fs.readFileSync(ledger, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as { startMs?: unknown; endMs?: unknown };
      if (typeof parsed.startMs !== 'number' || typeof parsed.endMs !== 'number') continue;
      if (parsed.startMs < fromMs) continue;
      const start = Math.max(parsed.startMs, fromMs);
      const end = Math.min(parsed.endMs, toMs);
      if (end > start) total += end - start;
    } catch {
      // A bad ledger line is ignored here. Redaction already deleted the file if it was malformed.
    }
  }
  return total;
}

function composeBrowser(directory: string, segments: Segment[], androidStartedAtMs: number, font: string | undefined): string | undefined {
  const ordered = [...segments].sort((left, right) => left.startedAtMs - right.startedAtMs);
  const output = path.join(directory, 'browser-composed.mp4');
  const chains: string[] = [];
  const pieces: string[] = [];
  let index = 0;
  let cursor = androidStartedAtMs;
  const card = (seconds: number, text: string): void => {
    const label = `c${index}`;
    const safe = text.replace(/[\\':]/g, ' ');
    const fontfile = font ? `fontfile='${font.replace(/:/g, '\\:')}':` : '';
    chains.push(
      `color=c=0x111111:s=960x540:d=${Math.max(seconds, 0.2).toFixed(3)}:r=30,format=yuv420p,drawtext=${fontfile}text='${safe}':x=(w-text_w)/2:y=(h-text_h)/2:fontsize=32:fontcolor=white[${label}]`,
    );
    pieces.push(`[${label}]`);
    index += 1;
  };
  const present = ordered.filter((segment) => fileOk(path.join(directory, segment.file)));
  present.forEach((segment, inputIndex) => {
    const file = path.join(directory, segment.file);
    const gap = (segment.startedAtMs - cursor - removedMs(directory, cursor, segment.startedAtMs)) / 1000;
    if (gap > 0.4) card(gap, segment.label);
    const label = `s${index}`;
    const caption = font
      ? `,drawtext=fontfile='${font.replace(/:/g, '\\:')}':text='${segment.label.replace(/[\\':]/g, ' ')}':x=16:y=h-th-16:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=8`
      : '';
    chains.push(`[${inputIndex}:v]fps=30,scale=960:540,setsar=1,format=yuv420p${caption}[${label}]`);
    pieces.push(`[${label}]`);
    index += 1;
    const duration = probeDuration(file);
    const ended = typeof segment.endedAtMs === 'number' ? segment.endedAtMs : segment.startedAtMs + (duration ?? 0) * 1000;
    cursor = Math.max(cursor, ended);
  });
  if (pieces.length === 0) return undefined;
  const inputs = present.flatMap((segment) => ['-i', path.join(directory, segment.file)]);
  chains.push(`${pieces.join('')}concat=n=${pieces.length}:v=1:a=0[v]`);
  const result = spawnSync(
    'ffmpeg',
    ['-y', ...inputs, '-filter_complex', chains.join(';'), '-map', '[v]', '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output],
    { encoding: 'utf8' },
  );
  if (result.status !== 0 || !fileOk(output)) {
    const detail = (result.stderr || result.stdout || '').trim().split('\n').slice(-6).join(' ');
    warn(`Could not join browser recordings in ${directory}. ${detail}`);
    return undefined;
  }
  return output;
}

function combineSpec(directory: string): void {
  const timingFile = path.join(directory, 'timing.json');
  if (!fs.existsSync(timingFile)) {
    warn(`No timing.json in ${directory}. Skipping combination.`);
    return;
  }
  const timing = readTiming(timingFile);
  if (!timing?.browser || !timing.android) {
    warn(`timing.json in ${directory} does not name both recordings. Skipping combination.`);
    return;
  }
  if (typeof timing.browserStartedAtMs !== 'number' || typeof timing.androidStartedAtMs !== 'number') {
    warn(`timing.json in ${directory} is missing a start time. Skipping combination.`);
    return;
  }

  const androidFile = path.join(directory, timing.android);
  const font = findFont();
  if (!font) warn('No drawtext font found. Combining without labels.');
  const segments = timing.browserSegments ?? [];
  let browserFile = path.join(directory, timing.browser);
  let deltaSeconds = (timing.browserStartedAtMs - timing.androidStartedAtMs) / 1000;
  if (segments.length > 1) {
    const composed = composeBrowser(directory, segments, timing.androidStartedAtMs, font);
    if (!composed) {
      warn(`${path.basename(directory)} recorded ${segments.length} browser segments but they were not joined, so no combined video was written.`);
      return;
    }
    browserFile = composed;
    deltaSeconds = 0;
  }
  if (!fileOk(browserFile) || !fileOk(androidFile)) {
    warn(`A recording in ${directory} is missing or empty. Skipping combination.`);
    return;
  }

  const filterFor = (withLabels: boolean): string => {
    const left = scaleChain(Math.max(deltaSeconds, 0), withLabels ? 'pubky-app (Chromium)' : undefined, font);
    const right = scaleChain(Math.max(-deltaSeconds, 0), withLabels ? 'Bitkit (Android)' : undefined, font);
    return `[0:v]${left}[left];[1:v]${right}[right];[left][right]hstack=inputs=2[v]`;
  };

  const output = path.join(directory, `${path.basename(directory)}.mp4`);
  let wrote = runFfmpeg(browserFile, androidFile, output, filterFor(Boolean(font)));
  if (!wrote && font) {
    warn(`Labels failed for ${directory}. Retrying without them.`);
    wrote = runFfmpeg(browserFile, androidFile, output, filterFor(false));
  }
  if (!wrote) {
    warn(`${path.basename(output)} was not written for ${directory}.`);
    return;
  }
  console.log(`Wrote ${output} (${fs.statSync(output).size} bytes).`);
  logDuration(output);
}

function main(): void {
  const root = path.resolve(process.argv[2] ?? 'artifacts/videos');
  if (!fs.existsSync(root)) {
    warn(`No video directory at ${root}. Skipping combination.`);
    return;
  }
  const specs = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  if (specs.length === 0) {
    warn(`No spec folders under ${root}. Skipping combination.`);
    return;
  }
  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (ffmpeg.error || ffmpeg.status !== 0) {
    warn('ffmpeg is not available. Skipping combination.');
    return;
  }
  for (const spec of specs) {
    try {
      combineSpec(path.join(root, spec.name));
    } catch (error) {
      warn(`Combination failed for ${spec.name}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
}

try {
  main();
} catch (error) {
  warn(`Video combination stopped: ${error instanceof Error ? error.message : 'unknown error'}`);
}
