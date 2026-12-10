/**
 * Registers GitHub Actions log masks for secret values and values derived from them.
 * Nothing else is printed. Masks apply to later log lines in the same job.
 */

function mask(value: string | undefined): void {
  if (!value) return;
  for (const line of value.split(/\r?\n/)) {
    const piece = line.trim();
    if (piece.length < 4) continue;
    process.stdout.write(`::add-mask::${piece}\n`);
  }
}

const direct = [
  'STAGING_BASIC_AUTH_USER',
  'STAGING_BASIC_AUTH_PASS',
  'STAGING_SMS_NUMBER',
  'STAGING_SMS_CODE',
  'BITKIT_SELLER_SEED',
  'BITKIT_BUYER_SEED',
  'BLOCKTANK_REGTEST_AUTH',
  'BITKIT_BUILD_TOKEN',
  'PROTONVPN_WG_CONFIG',
  'GOOGLE_SERVICES_JSON_BASE64',
];

for (const name of direct) mask(process.env[name]);

const blocktank = process.env.BLOCKTANK_REGTEST_AUTH?.trim();
if (blocktank) {
  const encoded = Buffer.from(blocktank).toString('base64');
  mask(encoded);
  mask(`Basic ${encoded}`);
}

const user = process.env.STAGING_BASIC_AUTH_USER?.trim();
const pass = process.env.STAGING_BASIC_AUTH_PASS?.trim();
if (user && pass) {
  const encoded = Buffer.from(`${user}:${pass}`).toString('base64');
  mask(encoded);
  mask(`Basic ${encoded}`);
}

const wireguard = process.env.PROTONVPN_WG_CONFIG ?? '';
for (const match of wireguard.matchAll(/^(?:PrivateKey|PresharedKey|PublicKey|Endpoint)\s*=\s*(\S+)/gm)) {
  mask(match[1]);
}
