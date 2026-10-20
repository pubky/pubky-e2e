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
      ...(env.iosPlatformVersion ? { 'appium:platformVersion': env.iosPlatformVersion } : {}),
      ...(env.iosUdid ? { 'appium:udid': env.iosUdid } : {}),
      'appium:noReset': false,
      'appium:fullReset': false,
      'appium:newCommandTimeout': 300,
      'appium:wdaLaunchTimeout': 300_000,
      'appium:wdaStartupRetries': 2,
      'appium:wdaStartupRetryInterval': 20_000,
      'appium:simulatorStartupTimeout': 300_000,
      ...(otherApps.length > 0
        ? {
            // Prebuilt simulator apps placed in the repo (Ring, and Bitkit for the Locks scenario).
            'appium:otherApps': otherApps.length === 1 ? otherApps[0] : otherApps,
          }
        : {}),
    },
  ],
};
