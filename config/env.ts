import dotenv from 'dotenv';

dotenv.config();

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optionalEnv(name: string, fallback = ''): string {
  return process.env[name]?.trim() || fallback;
}

export const env = {
  pubkyAppBaseUrl: requireEnv('PUBKY_APP_BASE_URL'),
  iosDeviceName: optionalEnv('IOS_DEVICE_NAME', 'iPhone 17'),
  iosPlatformVersion: optionalEnv('IOS_PLATFORM_VERSION'),
  iosUdid: optionalEnv('IOS_UDID'),
  iosRingAppPath: optionalEnv('IOS_RING_APP_PATH', './pubkyring.app'),
  safariBundleId: optionalEnv('SAFARI_BUNDLE_ID', 'com.apple.mobilesafari'),
  ringAppBundleId: optionalEnv('RING_APP_BUNDLE_ID', 'app.pubkyring'),
  bitkitAppPackage: optionalEnv('BITKIT_APP_PACKAGE', 'to.synonym.bitkit'),
  stagingBasicAuthUsername: optionalEnv('STAGING_BASIC_AUTH_USERNAME'),
  stagingBasicAuthPassword: optionalEnv('STAGING_BASIC_AUTH_PASSWORD'),
  stagingSmsBypassNumber: optionalEnv('STAGING_SMS_BYPASS_NUMBER'),
  stagingSmsBypassCode: optionalEnv('STAGING_SMS_BYPASS_CODE'),
  ringExistingProfileSeedPhrase: optionalEnv('RING_EXISTING_PROFILE_SEED_PHRASE'),
};
