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
  /** Payment and receiving steps, with time from the checkout click and time in the step. */
  paymentMilestones?: Array<{ name: string; offsetMs: number; stepMs: number }>;
  /** Redacted Paykit log lines for each payment step. */
  paymentLogExcerpt?: Record<string, string[]>;
  /** Wall clock when stopRecordingScreen was called. The file's last frame is this instant. */
  androidEndedAtMs?: number;
  /** Wall clock when the first seed entry finished. The combined video opens here. */
  revealAtMs?: number;
  /** Browser recordings in order, each labelled with the profile on screen. */
  browserSegments?: Array<{ file: string; startedAtMs: number; endedAtMs?: number; label: string }>;
  /** Android recordings in order, split around wallet reinstalls so screenrecord stays on the wall clock. */
  androidSegments?: Array<{ file: string; startedAtMs: number; endedAtMs?: number; label?: string }>;
  /** Wall-clock moments that must land on the same instant in both halves. */
  syncMarkers?: Array<{ name: string; atMs: number }>;
};

type Attempt = {
  directory: string;
  browserFile: string;
  androidFile: string;
  androidStarted: boolean;
};

let attempt: Attempt | undefined;
let pendingBrowser: { file: string; label: string } | undefined;

export function specSlug(specFile: string): string {
  return path.basename(specFile).replace(/\.e2e\.ts$/, '');
}

export function currentRecording(): { directory: string; browserFile: string } | undefined {
  if (!attempt) return undefined;
  return { directory: attempt.directory, browserFile: attempt.browserFile };
}

/** Names the next browser recording. Signup uses the default file. The shop test uses Seller, then Buyer. */
export function recordingFor(label: string): { directory: string; browserFile: string } | undefined {
  if (!attempt) return undefined;
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'browser';
  pendingBrowser = { file: `browser-${slug}.webm`, label };
  return { directory: attempt.directory, browserFile: pendingBrowser.file };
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

/** Prepares artifacts/videos/<spec>/ for this test, clearing any prior attempt's raw files. */
export function beginRecording(specFile: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const directory = path.resolve('artifacts', 'videos', specSlug(specFile));
  fs.rmSync(directory, { recursive: true, force: true });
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

/** Records one payment or receiving step. A slow step is reported later and does not, by itself, fail the test. */
export function notePaymentMilestone(name: string, offsetMs: number, stepMs: number, excerpt: string[]): void {
  if (!attempt) return;
  const timing = readTiming(attempt.directory);
  const milestones = timing.paymentMilestones ?? [];
  milestones.push({ name, offsetMs, stepMs });
  timing.paymentMilestones = milestones;
  const logs = timing.paymentLogExcerpt ?? {};
  const kept = excerpt.slice(0, 40);
  logs[name] = kept;
  timing.paymentLogExcerpt = logs;
  writeTiming(attempt.directory, timing);
  const log = path.resolve('artifacts', 'paykit', 'milestones.jsonl');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.appendFileSync(
    log,
    `${JSON.stringify({
      spec: path.basename(attempt.directory),
      name,
      offsetMs,
      stepMs,
      excerpt: kept,
      at: new Date().toISOString(),
    })}\n`,
  );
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
  const file = pendingBrowser?.file ?? attempt.browserFile;
  const label = pendingBrowser?.label ?? 'Browser';
  pendingBrowser = undefined;
  const timing = readTiming(attempt.directory);
  const segments = timing.browserSegments ?? [];
  segments.push({ file, startedAtMs, label });
  timing.browserSegments = segments;
  if (typeof timing.browserStartedAtMs !== 'number') {
    timing.browserStartedAtMs = startedAtMs;
    timing.browser = file;
  }
  writeTiming(attempt.directory, timing);
}

/** The Android picture opens at the end of the first seed entry. Later seed entries are cut in the middle. */
export function noteVideoReveal(atMs: number): void {
  if (!attempt) return;
  const timing = readTiming(attempt.directory);
  if (typeof timing.revealAtMs === 'number') return;
  timing.revealAtMs = atMs;
  writeTiming(attempt.directory, timing);
}

/** Closes the browser segment that is recording, so the next profile can start its own file. */
export function noteBrowserRecordingEnd(endedAtMs = Date.now()): void {
  if (!attempt) return;
  const timing = readTiming(attempt.directory);
  const segments = timing.browserSegments ?? [];
  const last = segments.at(-1);
  if (!last || typeof last.endedAtMs === 'number') return;
  last.endedAtMs = endedAtMs;
  timing.browserSegments = segments;
  writeTiming(attempt.directory, timing);
}

const STEP_WARN_MS = 30_000;
let stepTableStarted = false;

function appendStepSummary(name: string, result: string, time: string, note: string): void {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (!summary) return;
  if (!stepTableStarted) {
    stepTableStarted = true;
    fs.appendFileSync(summary, '\n## Steps\n\n| Step | Result | Time | Note |\n| --- | --- | ---: | --- |\n');
  }
  const safeNote = note.replace(/\|/g, '/').replace(/\n/g, ' ').slice(0, 240);
  fs.appendFileSync(summary, `| ${name} | ${result} | ${time} | ${safeNote} |\n`);
}

export function logStepPass(name: string, stepMs: number, detail = '', warnMs = STEP_WARN_MS): void {
  const seconds = Math.max(1, Math.ceil(stepMs / 1000));
  const slow = stepMs > warnMs;
  const thresholdSeconds = Math.ceil(warnMs / 1000);
  const note = detail.replace(/\s+/g, ' ').trim();
  const suffix = `${slow ? ' WARN slow' : ''}${note ? `: ${note}` : ''}`;
  console.log(`STEP ${name} PASS (${seconds}s)${suffix}`);
  if (slow) console.log(`::warning::${name} took ${seconds}s (threshold ${thresholdSeconds}s).`);
  appendStepSummary(name, slow ? 'WARN slow' : 'PASS', `${seconds}s`, note || (slow ? `over ${thresholdSeconds}s` : ''));
}

export function logStepWarn(name: string, stepMs: number, detail: string): void {
  const seconds = Math.max(1, Math.ceil(stepMs / 1000));
  const note = detail.replace(/\s+/g, ' ').trim();
  console.log(`STEP ${name} WARN (${seconds}s): ${note}`);
  console.log(`::warning::${name}: ${note}`);
  appendStepSummary(name, 'WARN', `${seconds}s`, note);
}

/** One line in the log and one row in the job summary. A thrown error stays a failure. */
export async function runStep<T>(
  name: string,
  action: () => Promise<T>,
  noteFrom?: (result: T) => string,
  options?: { warnMs?: number },
): Promise<T> {
  const started = Date.now();
  try {
    const result = await action();
    logStepPass(name, Date.now() - started, noteFrom?.(result) ?? '', options?.warnMs);
    return result;
  } catch (error) {
    const seconds = Math.max(1, Math.ceil((Date.now() - started) / 1000));
    const reason = (error instanceof Error ? error.message : 'unknown error').replace(/\s+/g, ' ').slice(0, 300);
    console.log(`STEP ${name} FAIL (${seconds}s): ${reason}`);
    console.log(`::error::${name} failed: ${reason}`);
    appendStepSummary(name, 'FAIL', `${seconds}s`, reason);
    throw error;
  }
}

async function startAndroidAttempt(videoSize?: string): Promise<void> {
  await driver.startRecordingScreen({
    timeLimit: ANDROID_RECORDING_LIMIT_SECONDS,
    bitRate: ANDROID_BIT_RATE,
    forceRestart: true,
    ...(videoSize ? { videoSize } : {}),
  });
}

export function isAndroidRecording(): boolean {
  return Boolean(attempt?.androidStarted);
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
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  attempt.androidFile = `android-${stamp}.mp4`;
  attempt.androidStarted = true;
  const startedAtMs = Date.now();
  const timing = readTiming(attempt.directory);
  timing.androidStartedAtMs ??= startedAtMs;
  timing.android = attempt.androidFile;
  const segments = timing.androidSegments ?? [];
  segments.push({ file: attempt.androidFile, startedAtMs, label: 'Bitkit' });
  timing.androidSegments = segments;
  writeTiming(attempt.directory, timing);
}

/** A moment that is visible on both screens, so the combined video can be checked against the wall clock. */
export function noteSyncMarker(name: string, atMs = Date.now()): void {
  if (!attempt) return;
  const timing = readTiming(attempt.directory);
  const markers = timing.syncMarkers ?? [];
  if (markers.some((marker) => marker.name === name)) return;
  markers.push({ name, atMs });
  timing.syncMarkers = markers;
  writeTiming(attempt.directory, timing);
  console.log(`sync ${name} at ${new Date(atMs).toISOString()}`);
}

/** Stops the emulator recording, if one is running, and writes the mp4. Safe to call twice. */
export async function stopAndroidRecording(): Promise<void> {
  if (!attempt?.androidStarted) return;
  const endedAtMs = Date.now();
  const timing = readTiming(attempt.directory);
  timing.androidEndedAtMs = endedAtMs;
  const segments = timing.androidSegments ?? [];
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    if (segments[index].file === attempt.androidFile && !segments[index].endedAtMs) {
      segments[index].endedAtMs = endedAtMs;
      break;
    }
  }
  writeTiming(attempt.directory, timing);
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
  if (surface === 'android') {
    return typeof timing.androidStartedAtMs === 'number' ? timing.androidStartedAtMs : undefined;
  }
  // Each profile has its own file. A cut must be measured from that file, not the first one.
  const segmentStart = timing.browserSegments?.at(-1)?.startedAtMs;
  if (typeof segmentStart === 'number') return segmentStart;
  return typeof timing.browserStartedAtMs === 'number' ? timing.browserStartedAtMs : undefined;
}

function browserFileForRedaction(): string {
  if (!attempt) return '';
  const segments = readTiming(attempt.directory).browserSegments ?? [];
  return segments.at(-1)?.file ?? pendingBrowser?.file ?? attempt.browserFile;
}

export function markRedaction(
  surface: 'browser' | 'android',
  startMs: number,
  endMs: number,
  label: string,
): void {
  if (!attempt) return;
  const startedAtMs = recordingStartedAt(surface);
  const file = surface === 'browser' ? browserFileForRedaction() : attempt.androidFile;
  const line = JSON.stringify({ file, startedAtMs, startMs, endMs, label });
  fs.appendFileSync(path.join(attempt.directory, 'redactions.ndjson'), `${line}\n`);
}

/**
 * Marks frames to cut after the run. The recording itself is not paused,
 * so timing.json stays on the wall clock.
 */
export async function withRecordingRedaction<T>(
  surface: 'browser' | 'android',
  action: () => Promise<T>,
  label = 'removed',
): Promise<T> {
  const startMs = Date.now() - REDACTION_PAD_BEFORE_MS;
  try {
    return await action();
  } finally {
    markRedaction(surface, startMs, Date.now() + REDACTION_PAD_AFTER_MS, label);
  }
}
