import fs from 'node:fs';
import path from 'node:path';
import { fetchShopCountry, normaliseCountry, sellingBlockReason } from '../src/lib/exit-country';

async function geoCountry(): Promise<string | undefined> {
  const endpoints = ['https://ifconfig.co/country-iso', 'https://ipinfo.io/country', 'https://api.country.is/'];
  for (const endpoint of endpoints) {
    try {
      const response = await fetch(endpoint, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) continue;
      const text = await response.text();
      if (text.trim().startsWith('{')) {
        const parsed = JSON.parse(text) as { country?: unknown };
        if (typeof parsed.country === 'string') return normaliseCountry(parsed.country);
        continue;
      }
      const trimmed = text.trim();
      if (/^[A-Za-z]{2}$/.test(trimmed)) return normaliseCountry(trimmed);
    } catch {
      // Try the next endpoint. None of these bodies are logged.
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const shop = await fetchShopCountry();
  const geo = await geoCountry();
  console.log(`Shop client-region: ${shop || 'unread'}`);
  console.log(`Geolocation: ${geo ?? 'unread'}`);
  const diagnostics = path.resolve('artifacts', 'diagnostics');
  fs.mkdirSync(diagnostics, { recursive: true });
  fs.writeFileSync(
    path.join(diagnostics, 'exit-country.txt'),
    `Shop client-region: ${shop || 'unread'}\nGeolocation: ${geo ?? 'unread'}\n`,
  );

  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    fs.appendFileSync(
      summary,
      `## Proton egress\n\nShop client-region: ${shop || 'unread'}. Geolocation: ${geo ?? 'unread'}.\n`,
    );
  }

  const shopProblem = sellingBlockReason(shop, 'Shop client-region');
  if (shopProblem) {
    console.error(shopProblem);
    process.exit(1);
  }
  if (geo) {
    const geoProblem = sellingBlockReason(geo, 'Geolocation');
    if (geoProblem) {
      console.error(`${geoProblem} The shop edge is ${shop}, which is what staging uses for the selling hold.`);
    } else if (geo !== shop) {
      console.error(`Geolocation is ${geo} and the shop edge is ${shop}.`);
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
