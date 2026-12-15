import fs from 'node:fs';
import path from 'node:path';
import { redact } from './env';

/** Drops secrets and shortens long path segments. Host and path stay so the route is visible. */
export function safeTraceUrl(raw: string): string {
  try {
    const url = new URL(raw);
    for (const key of [...url.searchParams.keys()]) {
      if (/secret|token|auth|code|key|seed/i.test(key)) url.searchParams.set(key, '[REDACTED]');
    }
    const pathname = url.pathname
      .split('/')
      .map((segment) => (segment.length > 48 ? `${segment.slice(0, 8)}…` : segment))
      .join('/');
    return `${url.origin}${pathname}${url.search}`;
  } catch {
    return redact(raw).replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]').slice(0, 180);
  }
}

/** Returns a redacted URL pathname (method/path/status logging), masking 52-char pubkeys. */
export function redactShopRequestPath(raw: string): string {
  try {
    const url = new URL(raw);
    const pathname = url.pathname
      .split('/')
      .map((segment) => {
        if (/^(?:pubky)?[0-9a-z]{52}$/i.test(segment)) return '[REDACTED:PUBKEY]';
        if (segment.length > 48) return `${segment.slice(0, 8)}…`;
        return segment;
      })
      .join('/');
    return `${url.host}${pathname}`;
  } catch {
    return safeTraceUrl(raw);
  }
}

export function safeTraceLine(line: string): string {
  return redact(line)
    .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
    .replace(/\b(Basic|Bearer)\s+\S+/gi, '$1 [REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

/** Writes a small Paykit trace on every attempt, including when the job later passes. */
export function writePaykitTrace(label: string, lines: string[]): void {
  const directory = path.resolve('artifacts', 'paykit');
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'paykit';
  const body = lines.map((line) => safeTraceLine(line)).filter((line) => line.length > 0);
  fs.writeFileSync(path.join(directory, `${stamp}-${slug}.txt`), `${body.join('\n')}\n`);
  console.log(`Paykit trace ${slug}: ${body.length} lines.`);
  for (const line of body.slice(0, 12)) console.log(line);
}
