import path from 'node:path';
import { sharedConfig } from './wdio.shared.conf';
import { env } from './env';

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
      // Prebuilt Ring simulator app manually placed in repo root.
      'appium:otherApps': [path.resolve(process.cwd(), env.iosRingAppPath)],
    },
  ],
};
