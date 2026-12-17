import fs from 'node:fs';
import path from 'node:path';

/**
 * Fails the job when video artefacts or timing metadata are missing,
 * when a recording failed to start, or when redaction removed a recording.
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
  if (!fs.existsSync(root)) {
    throw new Error(`Video directory ${root} does not exist.`);
  }
  const specs = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  if (specs.length === 0) {
    throw new Error(`No spec video directories were found in ${root}.`);
  }
  const failures: string[] = [];
  for (const spec of specs) {
    const directory = path.join(root, spec.name);
    const timing = readTiming(path.join(directory, 'timing.json'));
    if (!timing) {
      failures.push(`${spec.name} is missing a valid timing.json.`);
      continue;
    }
    const androidStarted = typeof timing.androidStartedAtMs === 'number';
    const browserStarted = typeof timing.browserStartedAtMs === 'number';
    if (!androidStarted) {
      failures.push(`${spec.name} never started its Android recording.`);
    }
    if (!browserStarted) {
      failures.push(`${spec.name} never started its browser recording.`);
    }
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
