import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { scrubBitkitLog } from './src/device/bitkit-log';
import { redactDeviceXml } from './src/lib/env';
import { beginRecording, startAndroidRecording, stopAndroidRecording } from './src/lib/videos';

const appiumPort = Number(process.env.APPIUM_PORT ?? '4723');
const androidUdid = process.env.ANDROID_UDID;
const androidDeviceName = process.env.ANDROID_DEVICE_NAME || 'Pixel_6';
const androidPlatformVersion = process.env.ANDROID_PLATFORM_VERSION || '13.0';
const autFilename = process.env.AUT_FILENAME || 'bitkit_e2e.apk';
const androidApp = path.join(__dirname, 'aut', autFilename);
const appiumNewCommandTimeout = Number.parseInt(process.env.APPIUM_NEW_COMMAND_TIMEOUT ?? '300', 10);

export const config: WebdriverIO.Config = {
  runner: 'local',
  tsConfigPath: './tsconfig.wdio.json',
  port: appiumPort,
  specs: [[
    './test/specs/signup-sms-bitkit.e2e.ts',
    './test/specs/marketplace-sell-buy-bitkit.e2e.ts',
    './test/specs/marketplace-physical-bitkit.e2e.ts',
  ].filter((spec) => fs.existsSync(path.join(__dirname, spec)))],
  exclude: [],
  maxInstances: 1,
  capabilities: [
    {
      platformName: 'Android',
      'appium:automationName': 'UiAutomator2',
      ...(process.env.ANDROID_SYSTEM_PORT
        ? { 'appium:systemPort': Number(process.env.ANDROID_SYSTEM_PORT) }
        : {}),
      ...(androidUdid ? { 'appium:udid': androidUdid } : {}),
      'appium:deviceName': androidDeviceName,
      'appium:platformVersion': androidPlatformVersion,
      'appium:app': androidApp,
      'appium:enforceAppInstall': true,
      'appium:autoGrantPermissions': true,
      'appium:newCommandTimeout': appiumNewCommandTimeout,
    },
  ],
  logLevel: 'info',
  bail: 0,
  waitforTimeout: 30_000,
  connectionRetryTimeout: 180_000,
  connectionRetryCount: 2,
  services: [
    [
      'appium',
      {
        args: {
          port: appiumPort,
        },
      },
    ],
  ],
  framework: 'mocha',
  reporters: ['spec'],
  mochaOpts: {
    ui: 'bdd',
    timeout: 45 * 60 * 1000,
  },
  onPrepare: () => {
    fs.rmSync(path.resolve('artifacts', 'active-wallet.txt'), { force: true });
    execFileSync('node', ['scripts/patch-bitkit-restore.mjs'], { stdio: 'inherit' });
  },
  before: () => {
    if (process.env.BACKEND !== 'regtest') {
      throw new Error('BACKEND must be regtest for the Bitkit staging journey.');
    }
  },
  beforeTest: async (test) => {
    beginRecording(test.file);
    await startAndroidRecording();
  },
  afterTest: async (_test, _context, { error }) => {
    try {
      await stopAndroidRecording();
    } catch (recordingError) {
      console.warn(
        `Android recording was not saved: ${recordingError instanceof Error ? recordingError.message : 'unknown error'}`,
      );
    }
    if (!error) return;
    const directory = path.resolve('artifacts', 'device');
    fs.mkdirSync(directory, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    try {
      await browser.saveScreenshot(path.join(directory, `${stamp}.png`));
    } catch (screenshotError) {
      console.warn(
        `Device screenshot skipped: ${screenshotError instanceof Error ? screenshotError.message : 'unknown error'}`,
      );
    }
    try {
      const source = await browser.getPageSource();
      if (source.includes('resource-id="Word-0"')) {
        console.warn('Device page source skipped: seed-entry screen is visible.');
      } else {
        fs.writeFileSync(path.join(directory, `${stamp}.xml`), redactDeviceXml(source));
      }
    } catch (sourceError) {
      console.warn(
        `Device page source skipped: ${sourceError instanceof Error ? sourceError.message : 'unknown error'}`,
      );
    }
    try {
      const log = execFileSync('adb', ['logcat', '-d', '-t', '400'], {
        encoding: 'utf8',
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      fs.writeFileSync(path.join(directory, `${stamp}.logcat.txt`), scrubBitkitLog(log));
    } catch (logError) {
      console.warn(`logcat skipped: ${logError instanceof Error ? logError.message : 'unknown error'}`);
    }
  },
  after: async () => {
    await stopAndroidRecording().catch((recordingError: unknown) => {
      console.warn(
        `Android recording was not saved: ${recordingError instanceof Error ? recordingError.message : 'unknown error'}`,
      );
    });
  },
};
