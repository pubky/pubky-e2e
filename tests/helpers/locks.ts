import fs from 'node:fs';
import path from 'node:path';
import { env } from '../../config/env';

export function mnemonicWordCount(phrase: string): number {
  return phrase.trim().split(/\s+/).filter(Boolean).length;
}

/** Missing prerequisites skip the spec. A present but unusable value still skips with that reason. */
export function locksSkipReason(): string | null {
  const reasons: string[] = [];
  if (env.bitcoinNetwork !== 'regtest') {
    reasons.push(`BITCOIN_NETWORK must be regtest (got "${env.bitcoinNetwork || 'unset'}")`);
  }
  if (!env.paykitServerUrl) reasons.push('PAYKIT_SERVER_URL is unset');
  if (env.bitkitE2eBackend !== 'local' && env.bitkitE2eBackend !== 'network') {
    reasons.push('BITKIT_E2E_BACKEND must be local or network');
  }
  if (env.bitkitE2eBackend === 'local' && env.regtestElectrumUrl) {
    try {
      const electrum = new URL(env.regtestElectrumUrl);
      if (electrum.protocol !== 'tcp:' || electrum.port !== '60001') {
        reasons.push('BITKIT_E2E_BACKEND=local requires REGTEST_ELECTRUM_URL=tcp://<host>:60001');
      }
    } catch {
      reasons.push('REGTEST_ELECTRUM_URL is not a valid URL');
    }
  }
  if (!env.locksCreatorWalletSeedPhrase) reasons.push('LOCKS_CREATOR_WALLET_SEED_PHRASE is unset');
  if (!env.locksBuyerWalletSeedPhrase) reasons.push('LOCKS_BUYER_WALLET_SEED_PHRASE is unset');
  if (env.locksCreatorWalletSeedPhrase && mnemonicWordCount(env.locksCreatorWalletSeedPhrase) !== 12) {
    reasons.push('LOCKS_CREATOR_WALLET_SEED_PHRASE must be a 12-word BIP39 phrase (Bitkit restore has 12 fields)');
  }
  if (env.locksBuyerWalletSeedPhrase && mnemonicWordCount(env.locksBuyerWalletSeedPhrase) !== 12) {
    reasons.push('LOCKS_BUYER_WALLET_SEED_PHRASE must be a 12-word BIP39 phrase (Bitkit restore has 12 fields)');
  }
  if (env.locksMinBalanceSats < env.locksPriceSats) {
    reasons.push('LOCKS_MIN_BALANCE_SATS must be at least LOCKS_PRICE_SATS');
  }

  const android = env.e2ePlatform === 'android';
  const appPath = path.resolve(process.cwd(), android ? env.androidBitkitAppPath : env.iosBitkitAppPath);
  if (!fs.existsSync(appPath)) {
    reasons.push(
      android
        ? `Android regtest Bitkit apk is missing at ${appPath} (ANDROID_BITKIT_APP_PATH, application id ${env.androidBitkitAppId})`
        : `iOS Bitkit simulator app is missing at ${appPath} (IOS_BITKIT_APP_PATH)`,
    );
  }

  return reasons.length > 0 ? reasons.join('; ') : null;
}

export function writeFundingAddress(address: string): void {
  const directory = path.resolve(process.cwd(), 'artifacts');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'locks-buyer-receive-address.txt'), `${address}\n`, 'utf8');
}
