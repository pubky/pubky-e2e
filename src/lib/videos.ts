import fs from 'node:fs';
import path from 'node:path';

/** Android screenrecord's own chunk length. Appium joins chunks up to this limit. */
export const ANDROID_RECORDING_LIMIT_SECONDS = 1800;

const ANDROID_BIT_RATE = 1_000_000;
const ANDROID_VIDEO_SIZE = '540x1200';

export type RecordingTiming = {
  browserStartedAtMs?: number;
  androidStartedAtMs?: number;
  browser?: string;
  android?: string;
  /** Milliseconds from the Authorize tap to the web signing in, per journey. */
  authDurationsMs?: Record<string, number[]>;
  /** Redacted Bitkit log lines from each auth window, per journey. */
  authLogExcerpt?: Record<string, string[][]>;
};

type Attempt = {
  directory: string;
  browserFile: string;
  androidFile: string;
  androidStarted: boolean;
};

let attempt: Attempt | undefined;

export function specSlug(specFile: string): string {
  return path.basename(specFile).replace(/\.e2e\.ts$/, '');
}

export function currentRecording(): { directory: string; browserFile: string } | undefined {
  if (!attempt) return undefined;
  return { directory: attempt.directory, browserFile: attempt.browserFile };
}

function timingPath(directory: string): string {
  return path.join(directory, 'timing.json');
}

function readTiming(directory: string): RecordingTiming {
  const file = timingPath(directory);
  if (!fs.existsSync(file)) return {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as RecordingTiming;
  } catch {
    return {};
  }
}

function writeTiming(directory: string, timing: RecordingTiming): void {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(timingPath(directory), `${JSON.stringify(timing, null, 2)}\n`);
}

/** Prepares artifacts/videos/<spec>/ for this test. */
export function beginRecording(specFile: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const directory = path.resolve('artifacts', 'videos', specSlug(specFile));
  fs.mkdirSync(directory, { recursive: true });
  attempt = {
    directory,
    browserFile: `browser-${stamp}.webm`,
    androidFile: `android-${stamp}.mp4`,
    androidStarted: false,
  };
  writeTiming(directory, {
    browser: attempt.browserFile,
    android: attempt.androidFile,
  });
}

/** Appends one pubky-auth measurement. Slowness is reported later and does not fail the test. */
export function noteAuthDuration(journey: string, durationMs: number): void {
  if (!attempt) return;
  const timing = readTiming(attempt.directory);
  const durations = timing.authDurationsMs ?? {};
  const list = durations[journey] ?? [];
  list.push(durationMs);
  durations[journey] = list;
  timing.authDurationsMs = durations;
  writeTiming(attempt.directory, timing);
}

/** Stores a short redacted logcat excerpt next to the auth duration. */
export function noteAuthLogExcerpt(journey: string, lines: string[]): void {
  if (!attempt) return;
  const timing = readTiming(attempt.directory);
  const excerpts = timing.authLogExcerpt ?? {};
  const previous = excerpts[journey] ?? [];
  previous.push(lines);
  excerpts[journey] = previous;
  timing.authLogExcerpt = excerpts;
  writeTiming(attempt.directory, timing);
}

export function noteBrowserRecordingStart(startedAtMs: number): void {
  if (!attempt) return;
  const timing = readTiming(attempt.directory);
  timing.browserStartedAtMs = startedAtMs;
  timing.browser = attempt.browserFile;
  writeTiming(attempt.directory, timing);
}

async function startAndroidAttempt(videoSize?: string): Promise<void> {
  await driver.startRecordingScreen({
    timeLimit: ANDROID_RECORDING_LIMIT_SECONDS,
    bitRate: ANDROID_BIT_RATE,
    forceRestart: true,
    ...(videoSize ? { videoSize } : {}),
  });
}

/** Starts the emulator recording and stores the wall-clock time once Appium reports it running. */
export async function startAndroidRecording(): Promise<void> {
  if (!attempt) return;
  try {
    await startAndroidAttempt(ANDROID_VIDEO_SIZE);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    console.warn(
      `Android recording at ${ANDROID_VIDEO_SIZE} did not start (${message}). Retrying at the device resolution.`,
    );
    await startAndroidAttempt();
  }
  attempt.androidStarted = true;
  const timing = readTiming(attempt.directory);
  timing.androidStartedAtMs = Date.now();
  timing.android = attempt.androidFile;
  writeTiming(attempt.directory, timing);
}

/** Stops the emulator recording, if one is running, and writes the mp4. Safe to call twice. */
export async function stopAndroidRecording(): Promise<void> {
  if (!attempt?.androidStarted) return;
  const { directory, androidFile } = attempt;
  const payload: unknown = await driver.stopRecordingScreen();
  attempt.androidStarted = false;
  if (typeof payload !== 'string' || payload.length === 0) {
    console.warn('Android screen recording was empty. No mp4 was written.');
    return;
  }
  const bytes = Buffer.from(payload, 'base64');
  if (bytes.length === 0) {
    console.warn('Android screen recording decoded to an empty file.');
    return;
  }
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, androidFile), bytes);
  console.log(`Android recording saved (${bytes.length} bytes) to artifacts/videos/${path.basename(directory)}/${androidFile}`);
}

const REDACTION_PAD_BEFORE_MS = 250;
const REDACTION_PAD_AFTER_MS = 3_000;

function recordingStartedAt(surface: 'browser' | 'android'): number | undefined {
  if (!attempt) return undefined;
  const timing = readTiming(attempt.directory);
  const value = surface === 'browser' ? timing.browserStartedAtMs : timing.androidStartedAtMs;
  return typeof value === 'number' ? value : undefined;
}

function noteRedaction(surface: 'browser' | 'android', startMs: number, endMs: number): void {
  if (!attempt) return;
  const file = surface === 'browser' ? attempt.browserFile : attempt.androidFile;
  const line = JSON.stringify({
    file,
    startedAtMs: recordingStartedAt(surface),
    startMs,
    endMs,
  });
  fs.appendFileSync(path.join(attempt.directory, 'redactions.ndjson'), `${line}\n`);
}

/**
 * Blacks these frames out after the run. The recording itself is not paused,
 * so timing.json and the side-by-side sync stay on the wall clock.
 */
export async function withRecordingRedaction<T>(
  surface: 'browser' | 'android',
  action: () => Promise<T>,
): Promise<T> {
  const startMs = Date.now() - REDACTION_PAD_BEFORE_MS;
  try {
    return await action();
  } finally {
    noteRedaction(surface, startMs, Date.now() + REDACTION_PAD_AFTER_MS);
  }
}
