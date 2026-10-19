import fs from 'node:fs';
import path from 'node:path';
import { env } from './env';

const artifactsDir = path.resolve(process.env.WDIO_ARTIFACTS_DIR || path.resolve(__dirname, '../artifacts'));
const appiumLogFiltersPath = path.resolve(__dirname, '../.appium-log-filters.json');

function secretValues(): string[] {
  const raw = [
    env.stagingBasicAuthPassword,
    env.stagingBasicAuthUsername,
    env.stagingSmsBypassNumber,
    env.stagingSmsBypassCode,
    env.ringExistingProfileSeedPhrase,
  ];
  const expanded = raw.flatMap((value) => [value, ...value.split(/\s+/)]);
  return [...new Set(expanded.filter((value) => value.length >= 3))];
}

function redactSecrets(text: string): string {
  return secretValues().reduce((output, secret) => output.split(secret).join('[REDACTED]'), text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

fs.mkdirSync(artifactsDir, { recursive: true });
fs.writeFileSync(
  appiumLogFiltersPath,
  JSON.stringify(
    secretValues().map((secret) => ({
      pattern: escapeRegExp(secret),
      flags: 'g',
      replacer: '[REDACTED]',
    })),
  ),
);

export const sharedConfig = {
  runner: 'local',
  specs: [path.resolve(__dirname, '../tests/specs/**/*.spec.ts')],
  maxInstances: 1,
  logLevel: 'warn',
  outputDir: artifactsDir,
  bail: 0,
  baseUrl: 'http://localhost',
  waitforTimeout: 20_000,
  connectionRetryTimeout: 300_000,
  connectionRetryCount: 2,
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    timeout: 600_000,
  },
  services: [
    [
      'appium',
      {
        args: {
          log: path.join(artifactsDir, 'appium.log'),
          logLevel: 'info',
          logFilters: appiumLogFiltersPath,
        },
      },
    ],
  ],
  onPrepare() {
    fs.mkdirSync(artifactsDir, { recursive: true });
  },
  afterTest: async function (test: { title?: string }, _context: unknown, result: { error?: Error; passed?: boolean }) {
    if (!result.error && result.passed !== false) return;

    fs.mkdirSync(artifactsDir, { recursive: true });
    const stamp = new Date().toISOString().replaceAll(':', '-');
    const title = (test.title || 'failed').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 80);
    const base = path.join(artifactsDir, `${stamp}-${title}`);

    try {
      await browser.saveScreenshot(`${base}.png`);
    } catch {
      // Screenshot is best-effort when the session has already died.
    }

    try {
      const source = redactSecrets(await browser.getPageSource());
      fs.writeFileSync(`${base}.source.xml`, source);
    } catch {
      // Page source is best-effort when the session has already died.
    }

    try {
      const lines = [`title=${test.title || ''}`, `error=${result.error?.message || ''}`];
      try {
        lines.push(`url=${redactSecrets(await browser.getUrl())}`);
      } catch {
        lines.push('url=unavailable');
      }
      try {
        const appInfo = (await browser.execute('mobile: activeAppInfo')) as { bundleId?: string };
        lines.push(`activeBundleId=${appInfo?.bundleId || ''}`);
      } catch {
        lines.push('activeBundleId=unavailable');
      }
      fs.writeFileSync(`${base}.txt`, `${lines.join('\n')}\n`);
    } catch {
      // Context file is best-effort.
    }
  },
};
