import dotenv from 'dotenv';

dotenv.config();

/** Secrets signup-sms-bitkit needs. Values are never included in errors. */
export const SIGNUP_SECRET_NAMES = [
  'STAGING_BASIC_AUTH_USER',
  'STAGING_BASIC_AUTH_PASS',
  'STAGING_SMS_NUMBER',
  'STAGING_SMS_CODE',
] as const;

/** marketplace-sell-buy-bitkit reads seller/buyer seeds and Blocktank auth. All are redacted when set. */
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

/** marketplace-sell-buy-bitkit needs the staging secrets plus the seller mnemonic. The mnemonic is never included in errors. */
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

export type MarketplaceEnv = SellerEnv & {
  buyerSeed: string;
};

/** The purchase needs the seller env plus the buyer mnemonic. The mnemonic is never included in errors. */
export function requireMarketplaceEnv(): MarketplaceEnv {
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

function derivedSecretEntries(): Array<{ value: string; label: string }> {
  const entries: Array<{ value: string; label: string }> = [];
  const blocktank = read('BLOCKTANK_REGTEST_AUTH');
  if (blocktank.length >= 4) {
    const encoded = Buffer.from(blocktank).toString('base64');
    entries.push({ value: encoded, label: 'BLOCKTANK_REGTEST_AUTH_B64' });
  }
  const user = read('STAGING_BASIC_AUTH_USER');
  const pass = read('STAGING_BASIC_AUTH_PASS');
  if (user && pass) {
    const encoded = Buffer.from(`${user}:${pass}`).toString('base64');
    entries.push({ value: encoded, label: 'STAGING_BASIC_AUTH_B64' });
  }
  const wireguard = process.env.PROTONVPN_WG_CONFIG ?? '';
  for (const match of wireguard.matchAll(/^(PrivateKey|PresharedKey|PublicKey|Endpoint)\s*=\s*(\S+)/gm)) {
    const value = match[2]?.trim() ?? '';
    if (value.length >= 4) {
      entries.push({ value, label: `WIREGUARD_${match[1].toUpperCase()}` });
    }
  }
  return entries;
}

/** Truncates a pubky (with or without the "pubky" prefix) to an 8-character prefix for safe logging. */
export function shortPubky(pubky: string): string {
  const bare = pubky.trim().replace(/^pubky/i, '');
  if (!bare) return 'unknown';
  return bare.length <= 8 ? bare : `${bare.slice(0, 8)}…`;
}

export function redact(text: string): string {
  let redacted = text;
  for (const name of REDACTABLE_NAMES) {
    const value = read(name);
    if (value.length < 4) continue;
    redacted = redacted.split(value).join(`[REDACTED:${name}]`);
  }
  for (const entry of derivedSecretEntries()) {
    redacted = redacted.split(entry.value).join(`[REDACTED:${entry.label}]`);
  }
  return redacted
    .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [REDACTED]')
    .replace(/(PrivateKey|PresharedKey)\s*=\s*\S+/gi, '$1 = [REDACTED]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:PRIVATE_KEY]')
    .replace(/("(?:wrappedPrivateKey|privateKey|delivery_address_envelope|deliveryAddressEnvelope)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"');
}

/** Redacts secrets and masks seed-word text attributes on Word-0..Word-23 nodes in UiAutomator XML. */
export function redactDeviceXml(xml: string): string {
  const maskedWords = xml
    .replace(
      /(<[^<>]*\bresource-id="Word-\d+"[^<>]*?\btext=")([^"]*)(")/g,
      '$1[REDACTED:SEED_WORD]$3',
    )
    .replace(
      /(<[^<>]*\btext=")([^"]*)("[^<>]*?\bresource-id="Word-\d+")/g,
      '$1[REDACTED:SEED_WORD]$3',
    );
  return redact(maskedWords);
}
