import type { Page, Request, Response } from 'playwright-core';

const PAYMENT_CONFIG_URL = /\/v0\/sellers\/[^/]+\/payment-config(?:$|\?)/i;

const SAFE_FIELD_NAME =
  /^(?:bitcoin|paykit|paypal|usdt|shared|available|enabled|supported|reachable|unreachable|methods|rails|assets|status|mode|rail|offer|receiving|connected|verified)|(?:Available|Enabled|Supported|Unreachable|Reachable|Methods|Rails|Assets|Connected|Status|_available|_enabled|_supported|_unreachable|_reachable|_methods|_rails|_assets|_connected|_status)$/;

const UNSAFE_FIELD_NAME = /key|token|secret|address|pubky|signature|proof|seed|auth|cookie|password|invoice|macaroon/i;
const LOOKS_LIKE_KEY_OR_ADDRESS = /^(?:pubky)?[0-9a-z]{52}$|^0x[0-9a-f]{20,}$|^(?:bc|tb|bcrt)1[0-9a-z]{20,}$|^[A-Za-z0-9_-]{40,}$/i;

function isSafeScalar(value: unknown): value is boolean | number | string | null {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return true;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 48) return false;
    if (LOOKS_LIKE_KEY_OR_ADDRESS.test(trimmed)) return false;
    return true;
  }
  return false;
}

/**
 * Extracts only method/availability/status flags from a payment-config JSON payload.
 * Never returns keys, tokens, addresses, or pubkeys.
 */
export function redactPaymentConfigBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const result: Record<string, unknown> = {};

  const visit = (obj: Record<string, unknown>, prefix = ''): void => {
    for (const [key, value] of Object.entries(obj)) {
      if (UNSAFE_FIELD_NAME.test(key)) continue;
      const fullKey = prefix ? `${prefix}.${key}` : key;
      if (isSafeScalar(value)) {
        if (SAFE_FIELD_NAME.test(key)) result[fullKey] = value;
        continue;
      }
      if (Array.isArray(value)) {
        if (SAFE_FIELD_NAME.test(key)) {
          const safeItems = value.filter((item) => isSafeScalar(item));
          result[fullKey] = safeItems;
        }
        continue;
      }
      if (typeof value === 'object' && value !== null && !prefix) {
        visit(value as Record<string, unknown>, key);
      }
    }
  };

  visit(body as Record<string, unknown>);
  return result;
}

export function formatPaymentConfigLogLine(options: {
  scope: string;
  startedAtIso: string;
  durationMs: number;
  status: number;
  body: unknown;
}): string {
  const redacted = redactPaymentConfigBody(options.body);
  const fields = Object.keys(redacted).length > 0 ? JSON.stringify(redacted) : '{}';
  return `STEP ${options.scope}: payment-config HTTP ${options.status} (${options.durationMs}ms, started ${options.startedAtIso}) ${fields}`;
}

export type PaymentConfigWatcher = {
  latest: () => string | undefined;
  count: () => number;
  stop: () => void;
};

/**
 * Listens for GET .../v0/sellers/{seller}/payment-config responses and logs a
 * redacted STEP line for each. Never alters pass/fail or adds waits.
 */
export function attachPaymentConfigLogger(page: Page, scope: string): PaymentConfigWatcher {
  const startedAtByRequest = new WeakMap<Request, number>();
  let latestLine: string | undefined;
  let observedCount = 0;

  const onRequest = (request: Request): void => {
    try {
      if (request.method() !== 'GET') return;
      if (!PAYMENT_CONFIG_URL.test(request.url())) return;
      startedAtByRequest.set(request, Date.now());
    } catch {
      // Diagnostic logging must never throw.
    }
  };

  const onResponse = (response: Response): void => {
    try {
      const request = response.request();
      if (request.method() !== 'GET') return;
      if (!PAYMENT_CONFIG_URL.test(response.url())) return;
      const startedAtMs = startedAtByRequest.get(request) ?? Date.now();
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const startedAtIso = new Date(startedAtMs).toISOString();
      const status = response.status();
      void response
        .json()
        .catch(() => null)
        .then((body) => {
          const line = formatPaymentConfigLogLine({ scope, startedAtIso, durationMs, status, body });
          latestLine = line;
          observedCount += 1;
          console.log(line);
        })
        .catch(() => undefined);
    } catch {
      // Diagnostic logging must never throw.
    }
  };

  page.on('request', onRequest);
  page.on('response', onResponse);

  return {
    latest: () => latestLine,
    count: () => observedCount,
    stop: () => {
      page.off('request', onRequest);
      page.off('response', onResponse);
    },
  };
}

/**
 * Best-effort diagnostic fetch of a seller's payment-config after receiving is confirmed.
 * Never throws or fails the test.
 */
export async function logSellerPaymentConfigDiagnostic(
  page: Page,
  sellerPubky: string,
  scope = 'seller',
): Promise<string | undefined> {
  const rawPubky = sellerPubky.trim().replace(/^pubky/, '');
  if (!/^[0-9a-z]{52}$/.test(rawPubky)) return undefined;
  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  try {
    const response = await page.request.get(
      `https://marketplace-service.staging.pubky.app/v0/sellers/${rawPubky}/payment-config`,
      { timeout: 5_000 },
    );
    const durationMs = Math.max(0, Date.now() - startedAtMs);
    const body = await response.json().catch(() => null);
    const line = formatPaymentConfigLogLine({
      scope,
      startedAtIso,
      durationMs,
      status: response.status(),
      body,
    });
    console.log(line);
    return line;
  } catch {
    return undefined;
  }
}
