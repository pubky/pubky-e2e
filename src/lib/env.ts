import dotenv from 'dotenv';

dotenv.config();

/** Secrets J2 needs. Values are never included in errors. */
export const J2_SECRET_NAMES = [
  'STAGING_BASIC_AUTH_USER',
  'STAGING_BASIC_AUTH_PASS',
  'STAGING_SMS_NUMBER',
  'STAGING_SMS_CODE',
] as const;

/** Present for later phases. J2 does not read them. */
export const LATER_PHASE_SECRET_NAMES = [
  'BITKIT_SELLER_SEED',
  'BITKIT_BUYER_SEED',
  'BLOCKTANK_REGTEST_AUTH',
] as const;

const REDACTABLE_NAMES = [...J2_SECRET_NAMES, ...LATER_PHASE_SECRET_NAMES, 'BITKIT_BUILD_TOKEN'] as const;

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
