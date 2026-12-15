import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifySyncSamples,
  decodeClockQrFromVideo,
  formatUtcTime,
  type SyncSampleInput,
} from './clock-qr';

/**
 * Verifies that both halves of a combined E2E video share a wall clock by decoding
 * the per-half QR codes (`B|<epochMs>` / `M|<epochMs>`) with `zbarimg` (`zbar-tools`).
 */

type Timeline = {
  originMs?: number;
  height?: number;
  leftWidth?: number;
  separatorWidth?: number;
  rightWidth?: number;
  markers?: Array<{ name: string; atMs: number; outputMs: number }>;
};

const SAMPLE_RATIOS = [0.15, 0.35, 0.55, 0.75, 0.9];
const CLOCK_TOLERANCE_SECONDS = 1;
const MAX_UNREADABLE_SAMPLES = 1;

function runText(args: string[]): string {
  const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8' });
  if (result.status !== 0) return '';
  return result.stdout ?? '';
}

function durationSeconds(file: string): number | undefined {
  const value = Number.parseFloat(runText([
    'ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file,
  ]).trim());
  return Number.isFinite(value) ? value : undefined;
}

export function checkVideo(video: string, timeline: Timeline): string[] {
  const name = path.basename(video);
  const duration = durationSeconds(video);
  if (duration === undefined) {
    return [`${name} has no duration, so its clocks were not checked.`];
  }
  if (typeof timeline.leftWidth !== 'number' || typeof timeline.rightWidth !== 'number') {
    return [`${name}: timeline.json is missing leftWidth/rightWidth.`];
  }
  const leftWidth = timeline.leftWidth;
  const separatorWidth = timeline.separatorWidth ?? 0;
  const rightWidth = timeline.rightWidth;
  const height = timeline.height ?? 720;
  const rightPanelEdge = leftWidth + separatorWidth + rightWidth;

  const samples: SyncSampleInput[] = SAMPLE_RATIOS.map((ratio) => {
    const atSeconds = Math.max(0.4, duration * ratio);
    return {
      atSeconds,
      left: decodeClockQrFromVideo(video, atSeconds, leftWidth, height, 'B'),
      right: decodeClockQrFromVideo(video, atSeconds, rightPanelEdge, height, 'M'),
    };
  });

  const classification = classifySyncSamples(name, samples, CLOCK_TOLERANCE_SECONDS, MAX_UNREADABLE_SAMPLES);
  for (const outcome of classification.outcomes) {
    if (outcome.kind === 'unreadable') {
      console.log(`${name} at ${outcome.atSeconds.toFixed(1)}s: UNREADABLE (${outcome.diagnostic}).`);
    } else if (outcome.kind === 'desync') {
      console.log(
        `${name} at ${outcome.atSeconds.toFixed(1)}s: DESYNC by ${outcome.deltaSeconds.toFixed(1)}s (browser=${formatUtcTime(outcome.leftEpochMs)}, bitkit=${formatUtcTime(outcome.rightEpochMs)}).`,
      );
    } else {
      console.log(
        `${name} at ${outcome.atSeconds.toFixed(1)}s: browser=${formatUtcTime(outcome.leftEpochMs)} bitkit=${formatUtcTime(outcome.rightEpochMs)} (diff ${outcome.deltaSeconds.toFixed(1)}s).`,
      );
    }
  }

  const failures = [...classification.failures];
  const markers = timeline.markers ?? [];
  for (const marker of markers) {
    const at = marker.outputMs / 1000;
    if (at < 0 || at > duration) {
      failures.push(`${name}: ${marker.name} falls outside the combined video.`);
    }
  }
  const copied = markers.find((marker) => marker.name === 'auth-link-copied');
  const authorize = markers.find((marker) => marker.name === 'authorize-visible');
  if (copied && authorize) {
    const wall = (authorize.atMs - copied.atMs) / 1000;
    const output = (authorize.outputMs - copied.outputMs) / 1000;
    const drift = Math.abs(output - wall);
    console.log(`${name}: auth events are ${wall.toFixed(1)}s apart on the wall clock and ${output.toFixed(1)}s apart in the video.`);
    if (drift > 1) {
      failures.push(`${name}: auth events drifted by ${drift.toFixed(1)}s between the wall clock and the video.`);
    }
  }

  return failures;
}

function main(): void {
  const ffmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (ffmpeg.status !== 0 || ffmpeg.error) {
    throw new Error('ffmpeg is not available, so the two halves cannot be checked.');
  }
  const zbar = spawnSync('zbarimg', ['--version'], { encoding: 'utf8' });
  if (zbar.status !== 0 || zbar.error) {
    throw new Error('zbarimg is not available, so the QR clocks cannot be checked.');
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
