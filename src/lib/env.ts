import dotenv from 'dotenv';

dotenv.config();

/** Secrets signup-sms-bitkit needs. Values are never included in errors. */
export const SIGNUP_SECRET_NAMES = [
  'STAGING_BASIC_AUTH_USER',
  'STAGING_BASIC_AUTH_PASS',
  'STAGING_SMS_NUMBER',
  'STAGING_SMS_CODE',
] as const;

/** seller-listing-bitkit reads the seller seed. Buyer seed and Blocktank auth are redacted if set. */
export const LATER_PHASE_SECRET_NAMES = [
  'BITKIT_SELLER_SEED',
  'BITKIT_BUYER_SEED',
  'BLOCKTANK_REGTEST_AUTH',
] as const;

const REDACTABLE_NAMES = [
  ...SIGNUP_SECRET_NAMES,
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

export type SignupEnv = {
  pubkyAppBaseUrl: string;
  basicAuthUser: string;
  basicAuthPass: string;
  smsNumber: string;
  smsCode: string;
};

export function requireSignupEnv(): SignupEnv {
  const missing = missingEnv(SIGNUP_SECRET_NAMES);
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

export type SellerEnv = SignupEnv & {
  sellerSeed: string;
};

/** seller-listing-bitkit needs the staging secrets plus the seller mnemonic. The mnemonic is never included in errors. */
export function requireSellerEnv(): SellerEnv {
  const base = requireSignupEnv();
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

export type J4Env = SellerEnv & {
  buyerSeed: string;
};

/** The purchase needs the seller env plus the buyer mnemonic. The mnemonic is never included in errors. */
export function requireJ4Env(): J4Env {
  const base = requireSellerEnv();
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

/** Optional values. Empty when the secret is unset. */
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
