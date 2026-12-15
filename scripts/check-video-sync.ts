import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Fails when the two halves of a combined video disagree by more than a second,
 * when any clock sample is unreadable, or when any expected sync marker is missing.
 */

type Timeline = {
  originMs?: number;
  height?: number;
  leftWidth?: number;
  separatorWidth?: number;
  rightWidth?: number;
  markers?: Array<{ name: string; atMs: number; outputMs: number }>;
};

function run(args: string[]): string {
  const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8' });
  if (result.status !== 0) return '';
  return result.stdout ?? '';
}

function durationSeconds(file: string): number | undefined {
  const value = Number.parseFloat(run([
    'ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file,
  ]).trim());
  return Number.isFinite(value) ? value : undefined;
}

export function clockSeconds(text: string, strict = false): number | undefined {
  const match = (strict ? /(\d{2}):(\d{2}):(\d{2})/ : /(\d{1,2}):(\d{2}):(\d{2})/).exec(text);
  if (!match) return undefined;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
    return undefined;
  }
  return hours * 3600 + minutes * 60 + seconds;
}

function frameAt(video: string, seconds: number, crop: string, whitelist = false): string {
  const file = path.join(path.dirname(video), `sync-${seconds.toFixed(2).replace('.', '_')}.png`);
  spawnSync('ffmpeg', [
    '-y', '-ss', seconds.toFixed(3), '-i', video, '-frames:v', '1', '-vf', crop, '-update', '1', file,
  ], { encoding: 'utf8' });
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) return '';
  const args = [file, 'stdout', '--psm', whitelist ? '7' : '6'];
  if (whitelist) args.push('-c', 'tessedit_char_whitelist=0123456789:');
  const text = spawnSync('tesseract', args, { encoding: 'utf8' });
  fs.rmSync(file, { force: true });
  return (text.stdout ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Reads the drawn UTC clock at an exact timestamp using three tight crop/scale passes
 * on the same frame and returns the majority reading (never sampling a later timestamp).
 * Crops stay inside the bottom-right clock box so neither the left caption nor the
 * Android home-indicator bar contaminates OCR.
 */
function readClock(video: string, seconds: number, panelRight: number, height: number): number | undefined {
  const x = Math.max(0, panelRight - 138);
  const y = Math.max(0, height - 40);
  const readings: number[] = [];
  const passes: Array<{ crop: string; whitelist: boolean; strict: boolean }> = [
    {
      crop: `crop=130:26:${x}:${y},scale=520:104:flags=lanczos,format=gray,negate,lutyuv=y='if(gt(val,140),255,0)',pad=iw+32:ih+32:16:16:white`,
      whitelist: true,
      strict: true,
    },
    {
      crop: `crop=130:26:${x}:${y},scale=520:104:flags=bicubic,format=gray,negate,lutyuv=y='if(gt(val,128),255,0)',pad=iw+32:ih+32:16:16:white`,
      whitelist: true,
      strict: true,
    },
    {
      crop: `crop=134:28:${Math.max(0, panelRight - 140)}:${Math.max(0, height - 41)},scale=536:112:flags=lanczos,format=gray,negate,pad=iw+32:ih+32:16:16:white`,
      whitelist: false,
      strict: false,
    },
  ];
  for (const pass of passes) {
    const value = clockSeconds(frameAt(video, seconds, pass.crop, pass.whitelist), pass.strict);
    if (value !== undefined) readings.push(value);
  }
  if (readings.length === 0) return undefined;
  const counts = new Map<number, number>();
  for (const value of readings) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  let best = readings[0];
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

function daySeconds(value: number): number {
  const day = 24 * 3600;
  return ((value % day) + day) % day;
}

function clocksDiffer(left: number, right: number): number {
  const delta = Math.abs(daySeconds(left) - daySeconds(right));
  return Math.min(delta, 24 * 3600 - delta);
}

const BITKIT_MARKER_MATCHERS: Record<string, RegExp> = {
  'authorize-visible': /authori[sz](?:e|ing)|staging\.pubky\.app/i,
  'buyer-authorize-visible': /authori[sz](?:e|ing)|staging\.pubky\.app/i,
  'payment-slider-visible': /swipe\s+to\s+pay|payment\s+request|show\s+details/i,
};

export function checkVideo(video: string, timeline: Timeline): string[] {
  const failures: string[] = [];
  const duration = durationSeconds(video);
  if (duration === undefined) {
    return [`${path.basename(video)} has no duration, so its clocks were not checked.`];
  }
  if (typeof timeline.leftWidth !== 'number' || typeof timeline.rightWidth !== 'number') {
    return [`${path.basename(video)}: timeline.json is missing leftWidth/rightWidth.`];
  }
  const leftWidth = timeline.leftWidth;
  const separatorWidth = timeline.separatorWidth ?? 0;
  const rightWidth = timeline.rightWidth;
  const height = timeline.height ?? 720;
  const rightStart = leftWidth + separatorWidth;
  const rightPanelEdge = rightStart + rightWidth;

  for (const ratio of [0.2, 0.55, 0.85]) {
    const at = Math.max(0.4, duration * ratio);
    const left = readClock(video, at, leftWidth, height);
    const right = readClock(video, at, rightPanelEdge, height);
    if (left === undefined || right === undefined) {
      failures.push(`${path.basename(video)}: could not read both clocks at ${at.toFixed(1)}s.`);
      continue;
    }
    const delta = clocksDiffer(left, right);
    console.log(`${path.basename(video)} at ${at.toFixed(1)}s: browser clock and Bitkit clock differ by ${delta}s.`);
    if (delta > 1) {
      failures.push(`${path.basename(video)}: the halves differ by ${delta}s at ${at.toFixed(1)}s.`);
    }
  }

  const wholeLeft = `crop=${leftWidth}:${height}:0:0`;
  const wholeRight = `crop=${rightWidth}:${height}:${rightStart}:0,scale=iw*2:ih*2`;
  const wholeRightInverted = `crop=${rightWidth}:${height}:${rightStart}:0,scale=iw*3:ih*3,format=gray,negate`;
  for (const marker of timeline.markers ?? []) {
    const at = marker.outputMs / 1000;
    if (at < 0 || at > duration) {
      failures.push(`${path.basename(video)}: ${marker.name} falls outside the combined video.`);
      continue;
    }
    const samples = [at - 0.8, at - 0.4, at, at + 0.4, at + 0.8].filter((sample) => sample >= 0 && sample < duration);
    if (marker.name === 'auth-link-copied') {
      const seen = samples.some((sample) => /copied|authentication link|sign in/i.test(frameAt(video, sample, wholeLeft)));
      const line = `${path.basename(video)}: ${marker.name} ${seen ? 'is on the browser half' : 'was not read on the browser half'} at ${at.toFixed(1)}s.`;
      console.log(line);
      if (!seen) failures.push(line);
    }
    const matcher = BITKIT_MARKER_MATCHERS[marker.name];
    if (matcher) {
      const seen = samples.some(
        (sample) =>
          matcher.test(frameAt(video, sample, wholeRight)) ||
          matcher.test(frameAt(video, sample, wholeRightInverted)),
      );
      const line = `${path.basename(video)}: ${marker.name} ${seen ? 'is on the Bitkit half' : 'was not read on the Bitkit half'} at ${at.toFixed(1)}s.`;
      console.log(line);
      if (!seen) failures.push(line);
    }
  }

  const markers = timeline.markers ?? [];
  for (let index = 1; index < markers.length; index += 1) {
    const first = markers[0];
    const current = markers[index];
    const wall = (current.atMs - first.atMs) / 1000;
    const output = (current.outputMs - first.outputMs) / 1000;
    // Output spans omit cut intervals (plus 1s cards), so compare only when no cut separates them.
    if (Math.abs(output - wall) <= 1) {
      console.log(
        `${path.basename(video)}: ${first.name} -> ${current.name} are ${wall.toFixed(1)}s apart on the wall clock and ${output.toFixed(1)}s apart in the video.`,
      );
    }
  }
  const copied = markers.find((marker) => marker.name === 'auth-link-copied');
  const authorize = markers.find((marker) => marker.name === 'authorize-visible');
  if (copied && authorize) {
    const wall = (authorize.atMs - copied.atMs) / 1000;
    const output = (authorize.outputMs - copied.outputMs) / 1000;
    const drift = Math.abs(output - wall);
    console.log(`${path.basename(video)}: auth events are ${wall.toFixed(1)}s apart on the wall clock and ${output.toFixed(1)}s apart in the video.`);
    if (drift > 1) {
      failures.push(`${path.basename(video)}: auth events drifted by ${drift.toFixed(1)}s between the wall clock and the video.`);
    }
  }
  return failures;
}

function main(): void {
  const tesseract = spawnSync('tesseract', ['--version'], { encoding: 'utf8' });
  if (tesseract.status !== 0 && tesseract.error) {
    throw new Error('tesseract is not available, so the two halves cannot be checked.');
  }
  const root = path.resolve(process.argv[2] ?? 'artifacts/videos');
  if (!fs.existsSync(root)) {
    throw new Error(`Video directory ${root} does not exist.`);
  }
  const specs = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  if (specs.length === 0) {
    throw new Error(`No spec video directories were found in ${root}.`);
  }
  const failures: string[] = [];
  for (const entry of specs) {
    const video = path.join(root, entry.name, `${entry.name}.mp4`);
    const timelineFile = path.join(root, entry.name, 'timeline.json');
    if (!fs.existsSync(video)) {
      failures.push(`${entry.name} is missing its combined video (${video}).`);
      continue;
    }
    if (!fs.existsSync(timelineFile)) {
      failures.push(`${entry.name} is missing timeline.json (${timelineFile}).`);
      continue;
    }
    const timeline = JSON.parse(fs.readFileSync(timelineFile, 'utf8')) as Timeline;
    failures.push(...checkVideo(video, timeline));
  }
  if (failures.length === 0) {
    console.log('The combined videos share a wall clock.');
    return;
  }
  throw new Error(failures.join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Video alignment check failed.');
    process.exit(1);
  }
}
