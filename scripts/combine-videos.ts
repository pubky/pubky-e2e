import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Builds artifacts/videos/<spec>/combined.mp4 from the browser and Android recordings.
 * A missing or empty input, or an ffmpeg failure, is a warning. The process still exits 0
 * so a recording problem does not fail a test job that already finished.
 */

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
];

type Timing = {
  browserStartedAtMs?: number;
  androidStartedAtMs?: number;
  browser?: string;
  android?: string;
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

  const browserFile = path.join(directory, timing.browser);
  const androidFile = path.join(directory, timing.android);
  if (!fileOk(browserFile) || !fileOk(androidFile)) {
    warn(`A recording in ${directory} is missing or empty. Skipping combination.`);
    return;
  }

  const deltaSeconds = (timing.browserStartedAtMs - timing.androidStartedAtMs) / 1000;
  const font = findFont();
  if (!font) warn('No drawtext font found. Combining without labels.');

  const filterFor = (withLabels: boolean): string => {
    const left = scaleChain(Math.max(deltaSeconds, 0), withLabels ? 'pubky-app (Chromium)' : undefined, font);
    const right = scaleChain(Math.max(-deltaSeconds, 0), withLabels ? 'Bitkit (Android)' : undefined, font);
    return `[0:v]${left}[left];[1:v]${right}[right];[left][right]hstack=inputs=2[v]`;
  };

  const output = path.join(directory, 'combined.mp4');
  let wrote = runFfmpeg(browserFile, androidFile, output, filterFor(Boolean(font)));
  if (!wrote && font) {
    warn(`Labels failed for ${directory}. Retrying without them.`);
    wrote = runFfmpeg(browserFile, androidFile, output, filterFor(false));
  }
  if (!wrote) {
    warn(`combined.mp4 was not written for ${directory}.`);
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
