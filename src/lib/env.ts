import dotenv from 'dotenv';

dotenv.config();

/** Secrets signup-sms-bitkit needs. Values are never included in errors. */
export const J2_SECRET_NAMES = [
  'STAGING_BASIC_AUTH_USER',
  'STAGING_BASIC_AUTH_PASS',
  'STAGING_SMS_NUMBER',
  'STAGING_SMS_CODE',
] as const;

/** Present for the shop tests. signup-sms-bitkit does not read them. */
export const LATER_PHASE_SECRET_NAMES = [
  'BITKIT_SELLER_SEED',
  'BITKIT_BUYER_SEED',
  'BLOCKTANK_REGTEST_AUTH',
] as const;

const REDACTABLE_NAMES = [
  ...J2_SECRET_NAMES,
  ...LATER_PHASE_SECRET_NAMES,
  'BITKIT_BUILD_TOKEN',
  'PROTONVPN_WG_CONFIG',
] as const;

function read(name: string): string {
  return process.env[name]?.trim() ?? '';
}

export function missingEnv(names: readonly string[]): string[] {
  return names.filter((name) => read(name).length === 0);
}

export type J2Env = {
  pubkyAppBaseUrl: string;
  basicAuthUser: string;
  basicAuthPass: string;
  smsNumber: string;
  smsCode: string;
};

export function requireJ2Env(): J2Env {
  const missing = missingEnv(J2_SECRET_NAMES);
  if (!read('PUBKY_APP_BASE_URL')) missing.unshift('PUBKY_APP_BASE_URL');
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. No values are printed.`,
    );
  }

  const smsCode = read('STAGING_SMS_CODE');
  if (smsCode.length !== 6) {
    throw new Error('STAGING_SMS_CODE must be exactly 6 characters.');
  }

  return {
    pubkyAppBaseUrl: read('PUBKY_APP_BASE_URL'),
    basicAuthUser: read('STAGING_BASIC_AUTH_USER'),
    basicAuthPass: read('STAGING_BASIC_AUTH_PASS'),
    smsNumber: read('STAGING_SMS_NUMBER'),
    smsCode,
  };
}

export type J3Env = J2Env & {
  sellerSeed: string;
};

/** seller-listing-bitkit needs the signup secrets plus the seller mnemonic. The mnemonic is never included in errors. */
export function requireJ3Env(): J3Env {
  const base = requireJ2Env();
  const sellerSeed = read('BITKIT_SELLER_SEED');
  if (!sellerSeed) {
    throw new Error('Missing required environment variables: BITKIT_SELLER_SEED. No values are printed.');
  }
  const words = sellerSeed.split(/\s+/).filter((word) => word.length > 0);
  if (words.length !== 12 && words.length !== 24) {
    throw new Error('BITKIT_SELLER_SEED must be a 12 or 24 word mnemonic.');
  }
  return { ...base, sellerSeed };
}

export type J4Env = J3Env & {
  buyerSeed: string;
};

/** marketplace-sell-buy-bitkit needs the seller secrets plus the buyer mnemonic. The mnemonic is never included in errors. */
export function requireJ4Env(): J4Env {
  const base = requireJ3Env();
  const buyerSeed = read('BITKIT_BUYER_SEED');
  if (!buyerSeed) {
    throw new Error('Missing required environment variables: BITKIT_BUYER_SEED. No values are printed.');
  }
  const words = buyerSeed.split(/\s+/).filter((word) => word.length > 0);
  if (words.length !== 12 && words.length !== 24) {
    throw new Error('BITKIT_BUYER_SEED must be a 12 or 24 word mnemonic.');
  }
  if (!read('BLOCKTANK_REGTEST_AUTH')) {
    throw new Error('Missing required environment variables: BLOCKTANK_REGTEST_AUTH. No values are printed.');
  }
  return { ...base, buyerSeed };
}

/** Optional phase 2/3 values. Empty when the secret is unset. */
export function laterPhaseSecrets(): {
  bitkitSellerSeed: string;
  bitkitBuyerSeed: string;
  blocktankRegtestAuth: string;
} {
  return {
    bitkitSellerSeed: read('BITKIT_SELLER_SEED'),
    bitkitBuyerSeed: read('BITKIT_BUYER_SEED'),
    blocktankRegtestAuth: read('BLOCKTANK_REGTEST_AUTH'),
  };
}

export function redact(text: string): string {
  let redacted = text;
  for (const name of REDACTABLE_NAMES) {
    const value = read(name);
    if (value.length < 4) continue;
    redacted = redacted.split(value).join(`[REDACTED:${name}]`);
  }
  return redacted;
}
