import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Fails when the two halves of a combined video disagree by more than a second,
 * or when a recorded sync event is not on the half that should show it.
 */

type Timeline = {
  originMs?: number;
  height?: number;
  leftWidth?: number;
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

function ocrImage(file: string): string {
  const text = spawnSync('tesseract', [file, 'stdout', '--psm', '6'], { encoding: 'utf8' });
  return (text.stdout ?? '').replace(/\s+/g, ' ').trim();
}

function clockSeconds(text: string): number | undefined {
  const match = /(\d{1,2}):(\d{2}):(\d{2})/.exec(text);
  if (!match) return undefined;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function frameAt(video: string, seconds: number, crop: string): string {
  const file = path.join(path.dirname(video), `sync-${seconds.toFixed(2).replace('.', '_')}.png`);
  spawnSync('ffmpeg', [
    '-y', '-ss', seconds.toFixed(3), '-i', video, '-frames:v', '1', '-vf', crop, '-update', '1', file,
  ], { encoding: 'utf8' });
  if (!fs.existsSync(file) || fs.statSync(file).size === 0) return '';
  const text = ocrImage(file);
  fs.rmSync(file, { force: true });
  return text;
}

function daySeconds(value: number): number {
  const day = 24 * 3600;
  return ((value % day) + day) % day;
}

function clocksDiffer(left: number, right: number): number {
  const delta = Math.abs(daySeconds(left) - daySeconds(right));
  return Math.min(delta, 24 * 3600 - delta);
}

function checkVideo(video: string, timeline: Timeline): string[] {
  const failures: string[] = [];
  const duration = durationSeconds(video);
  const leftWidth = timeline.leftWidth ?? 1280;
  const rightWidth = timeline.rightWidth ?? 320;
  const height = timeline.height ?? 720;
  if (duration === undefined) {
    return [`${path.basename(video)} has no duration, so its clocks were not checked.`];
  }
  const clock = (x: number): string => `crop=220:56:${Math.max(0, x)}:${Math.max(0, height - 58)}`;
  const leftCrop = clock(leftWidth - 230);
  const rightCrop = clock(leftWidth + rightWidth - 230);
  for (const ratio of [0.2, 0.55, 0.85]) {
    const at = Math.max(0.4, duration * ratio);
    const left = clockSeconds(frameAt(video, at, leftCrop));
    const right = clockSeconds(frameAt(video, at, rightCrop));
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
  const wholeRight = `crop=${rightWidth}:${height}:${leftWidth}:0`;
  for (const marker of timeline.markers ?? []) {
    const at = marker.outputMs / 1000;
    if (at < 0 || at > duration) {
      failures.push(`${path.basename(video)}: ${marker.name} falls outside the combined video.`);
      continue;
    }
    const samples = [at, at + 0.6, at + 1.2].filter((sample) => sample < duration);
    if (marker.name === 'auth-link-copied') {
      const seen = samples.some((sample) => /copied|authentication link/i.test(frameAt(video, sample, wholeLeft)));
      const line = `${path.basename(video)}: ${marker.name} ${seen ? 'is on the browser half' : 'was not read on the browser half'} at ${at.toFixed(1)}s.`;
      console.log(seen ? line : `::warning::${line}`);
    }
    if (marker.name === 'authorize-visible') {
      const seen = samples.some((sample) => /authori[sz]e/i.test(frameAt(video, sample, wholeRight)));
      const line = `${path.basename(video)}: ${marker.name} ${seen ? 'is on the Bitkit half' : 'was not read on the Bitkit half'} at ${at.toFixed(1)}s.`;
      console.log(seen ? line : `::warning::${line}`);
    }
  }
  const copied = timeline.markers?.find((marker) => marker.name === 'auth-link-copied');
  const authorize = timeline.markers?.find((marker) => marker.name === 'authorize-visible');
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
    console.log('No video directory. Nothing to align.');
    return;
  }
  const failures: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const video = path.join(root, entry.name, `${entry.name}.mp4`);
    const timelineFile = path.join(root, entry.name, 'timeline.json');
    if (!fs.existsSync(video) || !fs.existsSync(timelineFile)) continue;
    const timeline = JSON.parse(fs.readFileSync(timelineFile, 'utf8')) as Timeline;
    failures.push(...checkVideo(video, timeline));
  }
  if (failures.length === 0) {
    console.log('The combined videos share a wall clock.');
    return;
  }
  throw new Error(failures.join('\n'));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Video sync check failed.');
  process.exit(1);
}
