import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  anchorSource,
  findFont,
  mergeCuts,
  outputTimeMs,
  probeDurationMs,
  renderTimeline,
  sideWidth,
  timelineOrigin,
  timelineSpans,
  type Anchored,
  type WallCut,
} from './video-timeline';

/**
 * Builds one side-by-side mp4 whose halves share a wall clock.
 * Seed entry and the SMS code are cut from both halves together.
 */

type Segment = { file: string; startedAtMs: number; endedAtMs?: number; label?: string };

type Timing = {
  browserStartedAtMs?: number;
  androidStartedAtMs?: number;
  androidEndedAtMs?: number;
  browser?: string;
  android?: string;
  revealAtMs?: number;
  browserSegments?: Segment[];
  androidSegments?: Segment[];
  syncMarkers?: Array<{ name: string; atMs: number }>;
};

type LedgerLine = { file?: unknown; startMs?: unknown; endMs?: unknown; label?: unknown };

function warn(message: string): void {
  console.warn(message);
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function readTiming(file: string): Timing | undefined {
  const parsed = readJson(file);
  if (!parsed || typeof parsed !== 'object') return undefined;
  return parsed as Timing;
}

function readCuts(directory: string): WallCut[] | 'malformed' {
  const ledger = path.join(directory, 'redactions.ndjson');
  if (!fs.existsSync(ledger)) return [];
  const cuts: WallCut[] = [];
  for (const line of fs.readFileSync(ledger, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let parsed: LedgerLine;
    try {
      parsed = JSON.parse(line) as LedgerLine;
    } catch {
      return 'malformed';
    }
    const startMs = typeof parsed.startMs === 'number' ? parsed.startMs : Number.NaN;
    const endMs = typeof parsed.endMs === 'number' ? parsed.endMs : Number.NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return 'malformed';
    const label = typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim() : 'removed';
    cuts.push({ startMs, endMs, label });
  }
  return mergeCuts(cuts);
}

function fileOk(file: string): boolean {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

function anchorFile(source: Segment, fallbackEnd?: number): Anchored | undefined {
  const mediaMs = probeDurationMs(source.file);
  if (mediaMs === undefined) return undefined;
  return anchorSource({ ...source, endedAtMs: source.endedAtMs ?? fallbackEnd }, mediaMs);
}

const SEPARATOR_WIDTH = 4;

function hstack(
  left: string,
  right: string,
  output: string,
  font: string | undefined,
  height: number,
  separatorWidth = SEPARATOR_WIDTH,
): boolean {
  const label = (text: string, input: string, out: string): string => {
    if (!font) return `[${input}]null[${out}]`;
    return `[${input}]drawtext=fontfile='${font.replace(/:/g, '\\:')}':text='${text}':x=16:y=16:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.45:boxborderw=8[${out}]`;
  };
  const filter = [
    label('pubky-app (Chromium)', '0:v', 'left'),
    label('Bitkit (Android)', '1:v', 'right'),
    `color=c=0x333333:s=${separatorWidth}x${height}:r=15,format=yuv420p[sep]`,
    '[left][sep][right]hstack=inputs=3:shortest=1[v]',
  ].join(';');
  const result = spawnSync(
    'ffmpeg',
    [
      '-y', '-i', left, '-i', right,
      '-filter_complex', filter,
      '-map', '[v]',
      '-an',
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      output,
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    warn(`ffmpeg could not stack ${path.basename(output)}. ${(result.stderr || '').trim().split('\n').slice(-4).join(' ')}`);
    return false;
  }
  return fileOk(output);
}

function removeRawRecordings(directory: string): void {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const isRawFile =
      entry.isFile() && (/^android-.*\.mp4$/.test(entry.name) || /^browser-.*\.webm$/.test(entry.name));
    const isScratch = entry.isDirectory() && entry.name.startsWith('.scratch-');
    if (isRawFile || isScratch) {
      fs.rmSync(path.join(directory, entry.name), { recursive: true, force: true });
    }
  }
}

async function combineSpec(directory: string): Promise<void> {
  try {
    const timing = readTiming(path.join(directory, 'timing.json'));
    if (!timing) return;
    const cuts = readCuts(directory);
    if (cuts === 'malformed') {
      throw new Error(`${path.basename(directory)}: a redaction window was malformed, so the recordings were not published.`);
    }
    const androidSegmentList = (timing.androidSegments ?? []).filter((segment) => segment.file);
    const androidSources = androidSegmentList.length > 0
      ? androidSegmentList
      : timing.android && typeof timing.androidStartedAtMs === 'number'
        ? [{ file: timing.android, startedAtMs: timing.androidStartedAtMs, endedAtMs: timing.androidEndedAtMs, label: 'Bitkit' }]
        : [];
    const androids = androidSources.flatMap((segment) => {
      const anchored = anchorFile({
        file: path.join(directory, segment.file),
        startedAtMs: segment.startedAtMs,
        endedAtMs: segment.endedAtMs,
        label: segment.label ?? 'Bitkit',
      });
      return anchored && fileOk(anchored.file) ? [anchored] : [];
    });
    const hasAndroid = androids.length > 0;
    const segments = (timing.browserSegments ?? []).filter((segment) => segment.file);
    const browserSources = segments.length > 0
      ? segments
      : timing.browser && typeof timing.browserStartedAtMs === 'number'
        ? [{ file: timing.browser, startedAtMs: timing.browserStartedAtMs, label: 'Browser' }]
        : [];
    const browsers = browserSources.flatMap((segment) => {
      const anchored = anchorFile({
        file: path.join(directory, segment.file),
        startedAtMs: segment.startedAtMs,
        endedAtMs: segment.endedAtMs,
        label: segment.label,
      });
      return anchored && fileOk(anchored.file) ? [anchored] : [];
    });
    const font = findFont();
    const height = 720;
    const androidOut = path.join(directory, 'timeline-android.mp4');
    const browserOut = path.join(directory, 'timeline-browser.mp4');

    if (!hasAndroid && browsers.length === 0) {
      warn(`${path.basename(directory)} has no recordings to combine.`);
      return;
    }
    if (!hasAndroid) {
      warn(`${path.basename(directory)} has no Android recording to combine. Rendering redacted browser track only.`);
      const originMs = timelineOrigin(browsers[0].startMs, timing.revealAtMs, cuts);
      const endMs = Math.max(...browsers.map((browser) => browser.endMs));
      const spans = timelineSpans(originMs, endMs, cuts);
      const browserWidth = sideWidth(browsers[0].file, height);
      await renderTimeline({ inputs: browsers, spans, output: browserOut, width: browserWidth, height, half: 'B', font });
      return;
    }
    if (browsers.length === 0) {
      warn(`${path.basename(directory)} has no browser recording to combine. Rendering redacted Android track only.`);
      const originMs = timelineOrigin(androids[0].startMs, timing.revealAtMs, cuts);
      const endMs = Math.max(...androids.map((segment) => segment.endMs));
      const spans = timelineSpans(originMs, endMs, cuts);
      const androidWidth = sideWidth(androids[0].file, height);
      await renderTimeline({ inputs: androids, spans, output: androidOut, width: androidWidth, height, half: 'M', font });
      return;
    }
    const originMs = timelineOrigin(androids[0].startMs, timing.revealAtMs, cuts);
    const endMs = Math.max(
      ...androids.map((segment) => segment.endMs),
      ...browsers.map((browser) => browser.endMs),
    );
    const spans = timelineSpans(originMs, endMs, cuts);
    const androidWidth = sideWidth(androids[0].file, height);
    const browserWidth = sideWidth(browsers[0].file, height);
    const androidOk = await renderTimeline({ inputs: androids, spans, output: androidOut, width: androidWidth, height, half: 'M', font });
    const browserOk = await renderTimeline({ inputs: browsers, spans, output: browserOut, width: browserWidth, height, half: 'B', font });
    if (!androidOk || !browserOk) {
      throw new Error(`${path.basename(directory)}: the shared timeline could not be rendered, so the recordings were not published.`);
    }
    const androidDuration = probeDurationMs(androidOut);
    const browserDuration = probeDurationMs(browserOut);
    if (
      androidDuration === undefined
      || browserDuration === undefined
      || Math.abs(androidDuration - browserDuration) > 500
    ) {
      throw new Error(
        `${path.basename(directory)}: the two halves are ${((Math.abs((androidDuration ?? 0) - (browserDuration ?? 0))) / 1000).toFixed(1)}s different in length, so the recordings were not published.`,
      );
    }
    const output = path.join(directory, `${path.basename(directory)}.mp4`);
    if (!hstack(browserOut, androidOut, output, font, height, SEPARATOR_WIDTH)) {
      throw new Error(`${path.basename(directory)}: the combined video was not written.`);
    }
    const markers = (timing.syncMarkers ?? []).map((marker) => ({
      ...marker,
      outputMs: outputTimeMs(marker.atMs, originMs, cuts),
    }));
    fs.writeFileSync(
      path.join(directory, 'timeline.json'),
      `${JSON.stringify({
        originMs,
        endMs,
        height,
        leftWidth: browserWidth,
        separatorWidth: SEPARATOR_WIDTH,
        rightWidth: androidWidth,
        androidLagMs: androids[0].lagMs,
        markers,
      }, null, 2)}\n`,
    );
    console.log(`Wrote ${output} (${fs.statSync(output).size} bytes) on a shared wall clock.`);
  } finally {
    removeRawRecordings(directory);
  }
}

async function main(): Promise<void> {
  const root = path.resolve(process.argv[2] ?? 'artifacts/videos');
  if (!fs.existsSync(root)) {
    warn(`No video directory at ${root}. Skipping combination.`);
    return;
  }
  if (!runOk('ffmpeg')) {
    warn('ffmpeg is not available. Skipping combination.');
    return;
  }
  const failures: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      await combineSpec(path.join(root, entry.name));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      warn(message);
      failures.push(message);
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
    }
  }
  if (failures.length > 0) {
    throw new Error(failures.join('\n'));
  }
}

function runOk(command: string): boolean {
  const result = spawnSync(command, ['-version'], { encoding: 'utf8' });
  return result.status === 0 && !result.error;
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Video combination failed.');
  process.exit(1);
});
