import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Fails when the two halves of a combined video disagree by more than a second.
 * A clock that cannot be read, or a caption OCR misses, is a warning when another
 * sample on that video already agreed.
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

function clockSeconds(text: string, strict = false): number | undefined {
  const match = (strict ? /(\d{2}):(\d{2}):(\d{2})/ : /(\d{1,2}):(\d{2}):(\d{2})/).exec(text);
  if (!match) return undefined;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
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

/** The wide crop reads a clock on a dark screen. A menu can cover its left side, so the right edge is tried next. */
function readClock(video: string, seconds: number, x: number, y: number): number | undefined {
  const wide = clockSeconds(frameAt(video, seconds, `crop=220:56:${Math.max(0, x)}:${Math.max(0, y)}`));
  if (wide !== undefined) return wide;
  const tight = `crop=150:56:${Math.max(0, x + 70)}:${Math.max(0, y)},scale=450:168:flags=neighbor`;
  return clockSeconds(frameAt(video, seconds, tight, true), true);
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
  const y = height - 58;
  const missed: string[] = [];
  let compared = 0;
  for (const ratio of [0.2, 0.55, 0.85]) {
    const at = Math.max(0.4, duration * ratio);
    const left = readClock(video, at, leftWidth - 230, y);
    const right = readClock(video, at, leftWidth + rightWidth - 230, y);
    if (left === undefined || right === undefined) {
      missed.push(`${path.basename(video)}: could not read both clocks at ${at.toFixed(1)}s.`);
      continue;
    }
    compared += 1;
    let delta = clocksDiffer(left, right);
    if (delta > 1 && at + 1 < duration) {
      const leftRetry = readClock(video, at + 1, leftWidth - 230, y);
      const rightRetry = readClock(video, at + 1, leftWidth + rightWidth - 230, y);
      if (leftRetry !== undefined && rightRetry !== undefined) {
        const retryDelta = clocksDiffer(leftRetry, rightRetry);
        if (retryDelta <= 1) {
          console.log(`${path.basename(video)} at ${at.toFixed(1)}s: initial OCR read differed by ${delta}s, confirmed ${retryDelta}s at ${(at + 1).toFixed(1)}s.`);
          delta = retryDelta;
        }
      }
    }
    console.log(`${path.basename(video)} at ${at.toFixed(1)}s: browser clock and Bitkit clock differ by ${delta}s.`);
    if (delta > 1) {
      failures.push(`${path.basename(video)}: the halves differ by ${delta}s at ${at.toFixed(1)}s.`);
    }
  }
  for (const line of missed) {
    if (compared > 0) console.log(`::warning::${line}`);
    else failures.push(line);
  }
  const wholeLeft = `crop=${leftWidth}:${height}:0:0`;
  const wholeRight = `crop=${rightWidth}:${height}:${leftWidth}:0,scale=iw*2:ih*2`;
  const bitkitMarkerMatchers: Record<string, RegExp> = {
    'authorize-visible': /authori[sz]e|pubky|staging\.pubky/i,
    'buyer-authorize-visible': /authori[sz]e|pubky|staging\.pubky/i,
    'payment-slider-visible': /swipe|pay|confirm|send|sat/i,
  };
  let bitkitMarkersExpected = 0;
  let bitkitMarkersConfirmed = 0;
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
      console.log(seen ? line : `::warning::${line}`);
    }
    const matcher = bitkitMarkerMatchers[marker.name];
    if (matcher) {
      bitkitMarkersExpected += 1;
      const seen = samples.some((sample) => matcher.test(frameAt(video, sample, wholeRight)));
      if (seen) bitkitMarkersConfirmed += 1;
      const line = `${path.basename(video)}: ${marker.name} ${seen ? 'is on the Bitkit half' : 'was not read on the Bitkit half'} at ${at.toFixed(1)}s.`;
      console.log(seen ? line : `::warning::${line}`);
    }
  }
  if (bitkitMarkersExpected > 0 && bitkitMarkersConfirmed === 0) {
    failures.push(
      `${path.basename(video)}: none of the ${bitkitMarkersExpected} Bitkit pixel-level sync marker(s) were visible within ±1s of their wall-clock timestamps.`,
    );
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
