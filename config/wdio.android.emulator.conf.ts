import path from 'node:path';
import fs from 'node:fs';
import { sharedConfig } from './wdio.shared.conf';
import { env } from './env';

const bitkitApkPath = path.resolve(process.cwd(), env.androidBitkitAppPath);
const hasBitkitApk = fs.existsSync(bitkitApkPath);

/**
 * Android profile for the Locks scenario only.
 *
 * Not wired into CI. pubky-app is opened in Chrome; Bitkit is installed beside it.
 * On Android, Bitkit serves its pubky secret only to apps signed with the same certificate
 * (`PackageManager.SIGNATURE_MATCH`). The regtest application id is `to.bitkit.dev`.
 * A native Pubky client that should share that profile (Pubky Ring today; a WebView/TWA
 * wrapper of pubky-app if one is added) has to be built with the same debug keystore.
 */
export const config = {
  ...sharedConfig,
  specs: [path.resolve(__dirname, '../tests/specs/locks-pay-to-unlock.spec.ts')],
  capabilities: [
    {
      platformName: 'Android',
      browserName: 'Chrome',
      'appium:automationName': 'UiAutomator2',
      'appium:deviceName': env.androidDeviceName,
      'appium:platformVersion': env.androidPlatformVersion,
      'appium:noReset': false,
      'appium:fullReset': false,
      'appium:autoGrantPermissions': true,
      'appium:newCommandTimeout': 300,
      ...(hasBitkitApk
        ? {
            'appium:otherApps': bitkitApkPath,
          }
        : {}),
    },
  ],
};
