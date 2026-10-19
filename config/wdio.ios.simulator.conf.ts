import path from 'node:path';
import fs from 'node:fs';
import { sharedConfig } from './wdio.shared.conf';
import { env } from './env';

const otherApps = [env.iosRingAppPath, env.iosBitkitAppPath]
  .map((appPath) => path.resolve(process.cwd(), appPath))
  .filter((appPath) => fs.existsSync(appPath));

export const config = {
  ...sharedConfig,
  capabilities: [
    {
      platformName: 'iOS',
      browserName: 'Safari',
      'appium:automationName': 'XCUITest',
      'appium:deviceName': env.iosDeviceName,
      'appium:platformVersion': env.iosPlatformVersion,
      'appium:noReset': false,
      'appium:fullReset': false,
      'appium:newCommandTimeout': 300,
      ...(otherApps.length > 0
        ? {
            // Prebuilt simulator apps placed in the repo (Ring, and Bitkit for the Locks scenario).
            'appium:otherApps': otherApps.length === 1 ? otherApps[0] : otherApps,
          }
        : {}),
    },
  ],
};
