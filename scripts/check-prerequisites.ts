import { env } from '../config/env';
import fs from 'node:fs';
import path from 'node:path';

function check(name: string, value: string): void {
  const status = value ? 'OK' : 'MISSING';
  console.log(`${name}: ${status}`);
}

console.log('pubky-e2e prerequisites');
check('PUBKY_APP_BASE_URL', env.pubkyAppBaseUrl);
check('IOS_DEVICE_NAME', env.iosDeviceName);
check('IOS_PLATFORM_VERSION', env.iosPlatformVersion);
check('RING_APP_BUNDLE_ID', env.ringAppBundleId);
check('SAFARI_BUNDLE_ID', env.safariBundleId);
check('BITKIT_APP_PACKAGE', env.bitkitAppPackage);
check('STAGING_BASIC_AUTH_USERNAME', env.stagingBasicAuthUsername);
check('STAGING_BASIC_AUTH_PASSWORD', env.stagingBasicAuthPassword);
check('STAGING_SMS_BYPASS_NUMBER', env.stagingSmsBypassNumber);
check('RING_EXISTING_PROFILE_SEED_PHRASE', env.ringExistingProfileSeedPhrase);
check('IOS_RING_APP_PATH', env.iosRingAppPath);
check('BITCOIN_NETWORK', env.bitcoinNetwork);
check('BITKIT_E2E_BACKEND', env.bitkitE2eBackend);
check('REGTEST_ELECTRUM_URL', env.regtestElectrumUrl);
check('PAYKIT_SERVER_URL', env.paykitServerUrl);
check('LOCK_SERVER_PUBKY', env.lockServerPubky);
check('LOCKS_CREATOR_WALLET_SEED_PHRASE', env.locksCreatorWalletSeedPhrase);
check('LOCKS_BUYER_WALLET_SEED_PHRASE', env.locksBuyerWalletSeedPhrase);
check('BITKIT_RESTORE_MNEMONIC', env.bitkitRestoreMnemonic);
check('IOS_BITKIT_APP_PATH', env.iosBitkitAppPath);
check('ANDROID_BITKIT_APP_PATH', env.androidBitkitAppPath);

const ringAppPath = path.resolve(process.cwd(), env.iosRingAppPath);
console.log(`IOS_RING_APP_EXISTS: ${fs.existsSync(ringAppPath) ? 'OK' : 'MISSING'} (${ringAppPath})`);
const iosBitkitPath = path.resolve(process.cwd(), env.iosBitkitAppPath);
console.log(`IOS_BITKIT_APP_EXISTS: ${fs.existsSync(iosBitkitPath) ? 'OK' : 'MISSING'} (${iosBitkitPath})`);
const androidBitkitPath = path.resolve(process.cwd(), env.androidBitkitAppPath);
console.log(`ANDROID_BITKIT_APP_EXISTS: ${fs.existsSync(androidBitkitPath) ? 'OK' : 'MISSING'} (${androidBitkitPath})`);

if (env.pubkyAppBaseUrl.includes('staging')) {
  const hasStagingAuth = !!env.stagingBasicAuthUsername && !!env.stagingBasicAuthPassword;
  console.log(`STAGING_BASIC_AUTH_CONFIGURED: ${hasStagingAuth ? 'OK' : 'MISSING'}`);
}

console.log('');
console.log('Ensure Simulator and Xcode command line tools are installed before running tests.');
