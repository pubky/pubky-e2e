import { isIP } from 'node:net';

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

export type IpFamily = 'IPv4' | 'IPv6' | 'unknown';

export interface GeoResult {
  country: string;
  service: string;
  ipFamily: IpFamily;
}

export function detectIpFamily(value: unknown): IpFamily {
  if (typeof value !== 'string') return 'unknown';
  const version = isIP(value.trim());
  if (version === 4) return 'IPv4';
  if (version === 6) return 'IPv6';
  return 'unknown';
}

/**
 * Reads an intended 2-letter exit country from non-secret comment lines in a
 * Proton WireGuard config (e.g. "# CH#12", "# ch-12.protonvpn.net", "# Switzerland").
 * Never inspects key/endpoint lines or returns raw config text.
 */
export function parseWireguardIntendedCountry(config: string | undefined): string | undefined {
  if (!config) return undefined;
  for (const rawLine of config.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('#')) continue;
    if (/(?:key|secret|token|password|endpoint)/i.test(trimmed)) continue;

    const serverTag = trimmed.match(/\b([A-Z]{2})(?:-FREE)?#\d+\b/);
    if (serverTag) return normaliseCountry(serverTag[1]);

    const hostname = trimmed.match(/\b([a-z]{2})(?:-[a-z0-9]+)?\.protonvpn\.(?:net|com)\b/i);
    if (hostname) return normaliseCountry(hostname[1]);

    const labelled = trimmed.match(/\bcountry\s*:\s*([A-Za-z]{2})\b/i);
    if (labelled) return normaliseCountry(labelled[1]);

    if (/\bswitzerland\b/i.test(trimmed)) return 'CH';
    if (/\bcanada\b/i.test(trimmed)) return 'CA';
  }
  return undefined;
}

export function formatEgressSummary(params: {
  shop: string;
  geo?: GeoResult;
  wireguardCountry?: string;
}): string {
  const shopText = params.shop || 'unread';
  const geoText = params.geo
    ? `${params.geo.country} via ${params.geo.service} over ${params.geo.ipFamily}`
    : 'unread';
  const lines = [
    '## Proton egress',
    '',
    `- VPN exit as seen by staging (decides the selling block): ${shopText}`,
    `- Public IP-geo databases (diagnostic only, often wrong for VPN IPs): ${geoText}`,
  ];
  if (params.wireguardCountry) {
    lines.push(`- WireGuard config intended country: ${params.wireguardCountry}`);
  }
  return `${lines.join('\n')}\n`;
}
