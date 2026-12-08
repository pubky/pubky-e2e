import path from 'node:path';

export const sharedConfig = {
  runner: 'local',
  specs: [path.resolve(__dirname, '../tests/specs/**/*.spec.ts')],
  maxInstances: 1,
  logLevel: 'info',
  bail: 0,
  baseUrl: 'http://localhost',
  waitforTimeout: 20_000,
  connectionRetryTimeout: 180_000,
  connectionRetryCount: 2,
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    timeout: 180_000,
  },
  services: [['appium']],
  afterTest: async function (_test: unknown, _context: unknown, { error }: { error?: Error }) {
    if (error) {
      const stamp = new Date().toISOString().replaceAll(':', '-');
      await browser.saveScreenshot(path.resolve(__dirname, `../artifacts/${stamp}.png`));
    }
  },
};
