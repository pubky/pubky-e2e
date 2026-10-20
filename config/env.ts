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

function optionalInt(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return parsed;
}

const locksPriceSats = optionalInt('LOCKS_PRICE_SATS', 1_000);

export const env = {
  pubkyAppBaseUrl: requireEnv('PUBKY_APP_BASE_URL'),
  e2ePlatform: optionalEnv('E2E_PLATFORM', 'ios'),
  iosDeviceName: optionalEnv('IOS_DEVICE_NAME', 'iPhone 17'),
  iosPlatformVersion: optionalEnv('IOS_PLATFORM_VERSION'),
  iosUdid: optionalEnv('IOS_UDID'),
  iosRingAppPath: optionalEnv('IOS_RING_APP_PATH', './pubkyring.app'),
  safariBundleId: optionalEnv('SAFARI_BUNDLE_ID', 'com.apple.mobilesafari'),
  ringAppBundleId: optionalEnv('RING_APP_BUNDLE_ID', 'app.pubkyring'),
  // Legacy React Native package id. The deferred lightning placeholder still documents it.
  bitkitAppPackage: optionalEnv('BITKIT_APP_PACKAGE', 'to.synonym.bitkit'),
  iosBitkitBundleId: optionalEnv('IOS_BITKIT_BUNDLE_ID', 'to.bitkit'),
  iosBitkitAppPath: optionalEnv('IOS_BITKIT_APP_PATH', './Bitkit.app'),
  // Regtest product flavour in synonymdev/bitkit-android (`to.bitkit.dev`).
  androidBitkitAppId: optionalEnv('ANDROID_BITKIT_APP_ID', 'to.bitkit.dev'),
  androidBitkitAppPath: optionalEnv('ANDROID_BITKIT_APP_PATH', './bitkit-regtest.apk'),
  androidDeviceName: optionalEnv('ANDROID_DEVICE_NAME', 'Pixel 6'),
  androidPlatformVersion: optionalEnv('ANDROID_PLATFORM_VERSION', '14'),
  androidBrowserPackage: optionalEnv('ANDROID_BROWSER_PACKAGE', 'com.android.chrome'),
  stagingBasicAuthUsername: optionalEnv('STAGING_BASIC_AUTH_USERNAME'),
  stagingBasicAuthPassword: optionalEnv('STAGING_BASIC_AUTH_PASSWORD'),
  stagingSmsBypassNumber: optionalEnv('STAGING_SMS_BYPASS_NUMBER'),
  stagingSmsBypassCode: optionalEnv('STAGING_SMS_BYPASS_CODE'),
  ringExistingProfileSeedPhrase: optionalEnv('RING_EXISTING_PROFILE_SEED_PHRASE'),
  // Locks. Empty wallet seeds skip the scenario; they must not fail the other specs at import time.
  bitcoinNetwork: optionalEnv('BITCOIN_NETWORK', 'regtest'),
  // `network` keeps Bitkit Debug on its compiled regtest (assumed to be staging's company regtest).
  // `local` relaunches Bitkit against tcp://REGTEST_ELECTRUM_URL host:60001.
  bitkitE2eBackend: optionalEnv('BITKIT_E2E_BACKEND', 'network'),
  regtestElectrumUrl: optionalEnv('REGTEST_ELECTRUM_URL', 'ssl://electrs.bitkit.stag0.blocktank.to:9999'),
  paykitServerUrl: optionalEnv('PAYKIT_SERVER_URL', 'https://paykit.staging.pubky.app'),
  lockServerPubky: optionalEnv('LOCK_SERVER_PUBKY'),
  locksCreatorWalletSeedPhrase: optionalEnv('LOCKS_CREATOR_WALLET_SEED_PHRASE'),
  locksBuyerWalletSeedPhrase: optionalEnv('LOCKS_BUYER_WALLET_SEED_PHRASE'),
  // Deferred lightning-signup placeholder. Not used by the Locks spec.
  bitkitRestoreMnemonic: optionalEnv('BITKIT_RESTORE_MNEMONIC'),
  locksPriceSats,
  locksMinBalanceSats: optionalInt('LOCKS_MIN_BALANCE_SATS', locksPriceSats + 2_000),
};
