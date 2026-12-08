/**
 * Staging refuses selling in the EU-27, the UK, and the US.
 * Switzerland and Canada are open, which is what the Proton exit is for.
 */
const SELLING_BLOCKED_COUNTRIES = new Set([
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  'GB',
  'US',
]);

export function normaliseCountry(value: string | undefined): string {
  const code = (value ?? '').trim().toUpperCase();
  if (code === 'UK') return 'GB';
  return code;
}

/** A sentence when this country cannot sell on staging. Undefined when it can. */
export function sellingBlockReason(country: string | undefined, source: string): string | undefined {
  const code = normaliseCountry(country);
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX') {
    return `${source} did not report a country. Staging's selling hold depends on it.`;
  }
  if (!SELLING_BLOCKED_COUNTRIES.has(code)) return undefined;
  return `${source} country is ${code}. Staging blocks selling in the EU, the UK, and the US. Proton should exit in Switzerland or Canada.`;
}

/** Reads the shop edge country. The basic-auth values are not logged. */
export async function fetchShopCountry(): Promise<string> {
  const user = process.env.STAGING_BASIC_AUTH_USER ?? '';
  const pass = process.env.STAGING_BASIC_AUTH_PASS ?? '';
  const base = process.env.PUBKY_APP_BASE_URL || 'https://staging.pubky.app';
  const url = new URL('/shop-embed/api/marketplace/client-region', base);
  const response = await fetch(url, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`Shop client-region returned HTTP ${response.status}.`);
  }
  const body = (await response.json()) as { country?: unknown };
  if (typeof body.country !== 'string') return '';
  return normaliseCountry(body.country);
}
