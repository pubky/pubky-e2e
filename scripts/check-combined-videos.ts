import fs from 'node:fs';
import path from 'node:path';

/**
 * Fails the job when a test that opened both recordings has no combined video,
 * or when redaction removed a recording that the test started.
 */

type Timing = {
  browserStartedAtMs?: number;
  androidStartedAtMs?: number;
  browser?: string;
  android?: string;
  browserSegments?: Array<{ file: string }>;
};

function fileOk(file: string): boolean {
  try {
    return fs.statSync(file).size > 0;
  } catch {
    return false;
  }
}

function readTiming(file: string): Timing | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return undefined;
    return parsed as Timing;
  } catch {
    return undefined;
  }
}

function main(): void {
  const root = path.resolve(process.argv[2] ?? 'artifacts/videos');
  if (!fs.existsSync(root)) return;
  const failures: string[] = [];
  const specs = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  for (const spec of specs) {
    const directory = path.join(root, spec.name);
    const timing = readTiming(path.join(directory, 'timing.json'));
    if (!timing) continue;
    const androidStarted = typeof timing.androidStartedAtMs === 'number';
    const browserStarted = typeof timing.browserStartedAtMs === 'number';
    const androidFile = typeof timing.android === 'string' ? path.join(directory, timing.android) : '';
    const browserFile = typeof timing.browser === 'string' ? path.join(directory, timing.browser) : '';
    const timelineAndroid = path.join(directory, 'timeline-android.mp4');
    const timelineBrowser = path.join(directory, 'timeline-browser.mp4');
    if (androidStarted && !fileOk(androidFile) && !fileOk(timelineAndroid)) {
      failures.push(`${spec.name} is missing its Android recording${timing.android ? ` (${timing.android})` : ''}.`);
    }
    const segmentFiles = timing.browserSegments?.map((segment) => segment.file) ?? [];
    const browserFiles = segmentFiles.length > 0 ? segmentFiles : timing.browser ? [timing.browser] : [];
    const browserKept = browserFiles.some((name) => fileOk(path.join(directory, name))) || fileOk(timelineBrowser);
    if (browserStarted && browserFiles.length > 0 && !browserKept && !fileOk(browserFile)) {
      failures.push(`${spec.name} is missing its browser recording.`);
    }
    if (androidStarted && browserStarted) {
      const combined = path.join(directory, `${spec.name}.mp4`);
      if (!fileOk(combined)) {
        failures.push(`${spec.name} is missing its combined video.`);
      }
    }
  }
  if (failures.length === 0) {
    console.log('Every test that recorded both screens has a combined video.');
    return;
  }
  throw new Error(failures.join('\n'));
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Combined video check failed.');
  process.exit(1);
}
