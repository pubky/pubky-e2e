import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Writes a wg-quick config from PROTONVPN_WG_CONFIG.
 * DNS is removed so wg-quick does not need resolvconf on the runner.
 * IPv6 addresses and the IPv6 default route are removed. The runner disables
 * IPv6 so staging is reached over the Proton IPv4 exit.
 * The config is never printed.
 */
const destination = process.argv[2] ?? path.join(os.tmpdir(), 'wg0.conf');
const raw = process.env.PROTONVPN_WG_CONFIG ?? '';
if (!raw.trim()) {
  console.error('PROTONVPN_WG_CONFIG is empty.');
  process.exit(1);
}

const lines: string[] = [];
for (const line of raw.split(/\r?\n/)) {
  const trimmed = line.trim();
  if (/^dns\s*=/i.test(trimmed)) continue;
  if (/^address\s*=/i.test(trimmed)) {
    const equals = line.indexOf('=');
    const key = line.slice(0, equals).trim();
    const parts = line
      .slice(equals + 1)
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !part.includes(':'));
    if (parts.length === 0) {
      console.error('Address was empty after IPv6 addresses were removed.');
      process.exit(1);
    }
    lines.push(`${key} = ${parts.join(', ')}`);
    continue;
  }
  if (/^allowedips\s*=/i.test(trimmed)) {
    const equals = line.indexOf('=');
    const key = line.slice(0, equals).trim();
    const parts = line
      .slice(equals + 1)
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && part !== '::/0');
    if (parts.length === 0) {
      console.error('AllowedIPs was empty after the IPv6 default route was removed.');
      process.exit(1);
    }
    lines.push(`${key} = ${parts.join(', ')}`);
    continue;
  }
  lines.push(line.replace(/\s+$/u, ''));
}

const text = `${lines.join('\n').replace(/\n+$/u, '')}\n`;
if (!/^\[Interface\]/m.test(text) || !/^\[Peer\]/m.test(text)) {
  console.error('Proton config is missing an Interface or Peer section.');
  process.exit(1);
}

fs.mkdirSync(path.dirname(destination), { recursive: true });
const handle = fs.openSync(destination, 'w', 0o600);
try {
  fs.writeFileSync(handle, text);
} finally {
  fs.closeSync(handle);
}
fs.chmodSync(destination, 0o600);
console.error(`Wrote WireGuard config (${text.length} bytes) without printing it.`);
