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
      ...(env.iosPlatformVersion ? { 'appium:platformVersion': env.iosPlatformVersion } : {}),
      ...(env.iosUdid ? { 'appium:udid': env.iosUdid } : {}),
      'appium:noReset': false,
      'appium:fullReset': false,
      'appium:newCommandTimeout': 300,
      'appium:wdaLaunchTimeout': 300_000,
      'appium:wdaStartupRetries': 2,
      'appium:wdaStartupRetryInterval': 20_000,
      'appium:simulatorStartupTimeout': 300_000,
      ...(hasRingAppArtifact
        ? {
            // Prebuilt Ring simulator app manually placed in repo root.
            'appium:otherApps': ringAppAbsolutePath,
          }
        : {}),
    },
  ],
};
