import path from 'node:path';
import fs from 'node:fs';
import { sharedConfig } from './wdio.shared.conf';
import { env } from './env';

const ringAppAbsolutePath = path.resolve(process.cwd(), env.iosRingAppPath);
const hasRingAppArtifact = fs.existsSync(ringAppAbsolutePath);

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
      ...(hasRingAppArtifact
        ? {
            // Prebuilt Ring simulator app manually placed in repo root.
            'appium:otherApps': ringAppAbsolutePath,
          }
        : {}),
    },
  ],
};
