import fs from 'node:fs';
import path from 'node:path';
import {
  detectIpFamily,
  fetchShopCountry,
  formatEgressSummary,
  type GeoResult,
  normaliseCountry,
  parseWireguardIntendedCountry,
  sellingBlockReason,
} from '../src/lib/exit-country';

const GEO_ENDPOINTS: ReadonlyArray<{ service: string; url: string; countryField: string }> = [
  { service: 'ifconfig.co', url: 'https://ifconfig.co/json', countryField: 'country_iso' },
  { service: 'ipinfo.io', url: 'https://ipinfo.io/json', countryField: 'country' },
  { service: 'api.country.is', url: 'https://api.country.is/', countryField: 'country' },
];

async function geoCountry(): Promise<GeoResult | undefined> {
  for (const endpoint of GEO_ENDPOINTS) {
    try {
      const response = await fetch(endpoint.url, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok) continue;
      const parsed = (await response.json()) as Record<string, unknown>;
      const rawCountry = parsed[endpoint.countryField];
      if (typeof rawCountry !== 'string') continue;
      const country = normaliseCountry(rawCountry);
      if (!/^[A-Z]{2}$/.test(country)) continue;
      return {
        country,
        service: endpoint.service,
        ipFamily: detectIpFamily(parsed.ip),
      };
    } catch {
      // Try the next endpoint. None of these bodies are logged.
    }
  }
  return undefined;
}

function readCurlGeoCountry(filePath = '/tmp/geo-country.txt'): string | undefined {
  try {
    const raw = fs.readFileSync(filePath, 'utf8').trim();
    const country = normaliseCountry(raw);
    return /^[A-Z]{2}$/.test(country) ? country : undefined;
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const shop = await fetchShopCountry();
  const geo = await geoCountry();
  const curlCountry = readCurlGeoCountry();
  const wireguardCountry = parseWireguardIntendedCountry(process.env.PROTONVPN_WG_CONFIG);

  const shopText = shop || 'unread';
  const geoText = geo ? `${geo.country} via ${geo.service} over ${geo.ipFamily}` : 'unread';
  const diagnosticLines = [
    `VPN exit as seen by staging (decides the selling block): ${shopText}`,
    `Public IP-geo databases (diagnostic only, often wrong for VPN IPs): ${geoText}`,
    `Geolocation curl (/tmp/geo-country.txt): ${curlCountry ?? 'unread'}`,
    `WireGuard config intended country: ${wireguardCountry ?? 'not stated in config'}`,
  ];

  for (const line of diagnosticLines) {
    console.log(line);
  }

  const diagnostics = path.resolve('artifacts', 'diagnostics');
  fs.mkdirSync(diagnostics, { recursive: true });
  fs.writeFileSync(path.join(diagnostics, 'exit-country.txt'), `${diagnosticLines.join('\n')}\n`);

  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    fs.appendFileSync(summary, formatEgressSummary({ shop, geo, wireguardCountry }));
  }

  const shopProblem = sellingBlockReason(shop, 'Shop client-region');
  if (shopProblem) {
    console.error(shopProblem);
    process.exit(1);
  }
  if (geo) {
    const geoProblem = sellingBlockReason(geo.country, 'Geolocation');
    if (geoProblem) {
      console.error(
        `${geoProblem} (${geo.service} over ${geo.ipFamily}). The shop edge is ${shop}, which is what staging uses for the selling hold.`,
      );
    } else if (geo.country !== shop) {
      console.error(`Geolocation is ${geo.country} (${geo.service} over ${geo.ipFamily}) and the shop edge is ${shop}.`);
    }
  } else {
    console.error('Geolocation endpoint did not answer. The shop edge country was accepted.');
  }
  if (shop !== 'CH' && shop !== 'CA') {
    console.error(`Exit country is ${shop}. Switzerland or Canada was the intended Proton exit. Selling is still open there.`);
  }
}

main().catch((error: unknown) => {
  if (!(error instanceof Error)) {
    console.error('Exit country check failed.');
    process.exit(1);
  }
  const cause = error.cause;
  const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : '';
  const detail = cause instanceof Error ? cause.message : '';
  console.error([error.message, code, detail].filter((part) => part.length > 0).join(' '));
  process.exit(1);
});
