import type { Page, Request, Response } from 'playwright-core';
import {
  parsePaymentConfigUrl,
  pickSafePaymentConfigHeaders,
  redactDiagnosticText,
  shortenPubkyPrefix,
  type PaymentConfigObservation,
  type PaymentConfigPathKind,
  type SafeResponseHeaders,
  type SellerReadinessCheckpoint,
  type SellerReadinessCheckpointName,
} from '../lib/seller-readiness-diagnostics';

const PAYMENT_CONFIG_URL = /\/v0\/sellers\/[^/]+\/payment-config(?:$|\?)/i;
const OBSERVED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH']);

const SAFE_FIELD_NAME =
  /^(?:bitcoin|paykit|paypal|usdt|shared|available|enabled|supported|reachable|unreachable|methods|rails|assets|status|mode|rail|offer|receiving|connected|verified|error|code|reason|detail|message)|(?:Available|Enabled|Supported|Unreachable|Reachable|Methods|Rails|Assets|Connected|Status|_available|_enabled|_supported|_unreachable|_reachable|_methods|_rails|_assets|_connected|_status|_setup|_setup_action|_error|_reason)$/;

const UNSAFE_FIELD_NAME = /key|token|secret|address|pubky|signature|proof|seed|auth|cookie|password|invoice|macaroon/i;
const LOOKS_LIKE_KEY_OR_ADDRESS = /^(?:pubky)?[0-9a-z]{52}$|^0x[0-9a-f]{20,}$|^(?:bc|tb|bcrt)1[0-9a-z]{20,}$|^[A-Za-z0-9_-]{40,}$/i;

function isSafeScalar(value: unknown): value is boolean | number | string | null {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return true;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length > 160) return false;
    if (LOOKS_LIKE_KEY_OR_ADDRESS.test(trimmed)) return false;
    return true;
  }
  return false;
}

/**
 * Extracts only method/availability/status/setup/error flags from a payment-config
 * JSON payload. Never returns keys, tokens, addresses, or pubkeys.
 */
export function redactPaymentConfigBody(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const result: Record<string, unknown> = {};

  const visit = (obj: Record<string, unknown>, prefix = ''): void => {
    for (const [key, value] of Object.entries(obj)) {
      if (UNSAFE_FIELD_NAME.test(key)) continue;
      const fullKey = prefix ? `${prefix}.${key}` : key;
      if (isSafeScalar(value)) {
        if (SAFE_FIELD_NAME.test(key)) {
          result[fullKey] = typeof value === 'string' ? redactDiagnosticText(value, 120) : value;
        }
        continue;
      }
      if (Array.isArray(value)) {
        if (SAFE_FIELD_NAME.test(key)) {
          const safeItems = value
            .filter((item) => isSafeScalar(item))
            .map((item) => (typeof item === 'string' ? redactDiagnosticText(item, 48) : item));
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
  method?: string;
  startedAtIso: string;
  durationMs: number;
  status: number;
  body: unknown;
  pathKind?: PaymentConfigPathKind;
  sellerPrefix?: string;
  headers?: SafeResponseHeaders;
}): string {
  const redacted = redactPaymentConfigBody(options.body);
  const fields = Object.keys(redacted).length > 0 ? JSON.stringify(redacted) : '{}';
  const methodTag = options.method && options.method !== 'GET' ? `${options.method} ` : '';
  const kindTag = options.pathKind
    ? ` [${methodTag}${options.pathKind === 'me' ? '/me' : 'public'} seller=${options.sellerPrefix ?? 'unknown'}]`
    : '';
  const headerEntries = options.headers ? Object.entries(options.headers) : [];
  const headerTag =
    headerEntries.length > 0
      ? ` headers={${headerEntries.map(([k, v]) => `${k}:${v}`).join(', ')}}`
      : '';
  return `STEP ${options.scope}: payment-config${kindTag} HTTP ${options.status} (${options.durationMs}ms, started ${options.startedAtIso}) ${fields}${headerTag}`;
}

export type PaymentConfigWatcher = {
  latest: () => string | undefined;
  count: () => number;
  stop: () => void;
};

/**
 * Passively observes GET/POST/PUT/PATCH .../v0/sellers/{me|seller}/payment-config
 * responses from the browser, logging path kind (/me vs public), 8-char seller
 * prefix, redacted fields, and non-sensitive cache/tracing response headers.
 * Never alters pass/fail or adds waits.
 */
export function attachPaymentConfigLogger(
  page: Page,
  scope: string,
  options?: {
    knownSellerPubky?: string;
    onObservation?: (observation: PaymentConfigObservation) => void;
  },
): PaymentConfigWatcher {
  const startedAtByRequest = new WeakMap<Request, number>();
  let latestLine: string | undefined;
  let observedCount = 0;

  const onRequest = (request: Request): void => {
    try {
      if (!OBSERVED_METHODS.has(request.method().toUpperCase())) return;
      if (!PAYMENT_CONFIG_URL.test(request.url())) return;
      startedAtByRequest.set(request, Date.now());
    } catch {
      // Diagnostic logging must never throw.
    }
  };

  const onResponse = (response: Response): void => {
    try {
      const request = response.request();
      const method = request.method().toUpperCase();
      if (!OBSERVED_METHODS.has(method)) return;
      const url = response.url();
      if (!PAYMENT_CONFIG_URL.test(url)) return;
      const startedAtMs = startedAtByRequest.get(request) ?? Date.now();
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const startedAtIso = new Date(startedAtMs).toISOString();
      const status = response.status();
      const parsed = parsePaymentConfigUrl(url, options?.knownSellerPubky);
      const headers = pickSafePaymentConfigHeaders(response.headers());
      void response
        .json()
        .catch(() => null)
        .then((body) => {
          const line = formatPaymentConfigLogLine({
            scope,
            method,
            startedAtIso,
            durationMs,
            status,
            body,
            pathKind: parsed.kind,
            sellerPrefix: parsed.sellerPrefix,
            headers,
          });
          latestLine = line;
          observedCount += 1;
          console.log(line);
          options?.onObservation?.({
            atIso: startedAtIso,
            scope,
            method,
            kind: parsed.kind,
            sellerPrefix: parsed.sellerPrefix,
            status,
            durationMs,
            fields: redactPaymentConfigBody(body),
            headers,
          });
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
 * Best-effort diagnostic fetch of a seller's public payment-config.
 * Never throws or fails the test.
 */
export async function logSellerPaymentConfigDiagnostic(
  page: Page,
  sellerPubky: string,
  scope = 'seller',
): Promise<string | undefined> {
  const rawPubky = sellerPubky.trim().replace(/^pubky/i, '');
  if (!/^[0-9a-z]{52}$/.test(rawPubky)) return undefined;
  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  const sellerPrefix = shortenPubkyPrefix(rawPubky);
  try {
    const response = await page.request.get(
      `https://marketplace-service.staging.pubky.app/v0/sellers/${rawPubky}/payment-config`,
      { timeout: 10_000 },
    );
    const durationMs = Math.max(0, Date.now() - startedAtMs);
    const body = await response.json().catch(() => null);
    const headers = pickSafePaymentConfigHeaders(response.headers());
    const line = formatPaymentConfigLogLine({
      scope,
      startedAtIso,
      durationMs,
      status: response.status(),
      body,
      pathKind: 'public',
      sellerPrefix,
      headers,
    });
    console.log(line);
    return line;
  } catch {
    return undefined;
  }
}

/**
 * Observation-only checkpoint reading the public GET /v0/sellers/{pubky}/payment-config
 * endpoint at key test transitions (after listing publish, before buyer reinstall,
 * after buyer reinstall, and at checkout failure) to pinpoint when bitcoin_available
 * flips to false. Never retries, never adds sleeps, and never alters pass/fail.
 */
export async function capturePublicPaymentConfigCheckpoint(options: {
  point: SellerReadinessCheckpointName;
  sellerPubky: string;
  page: Page;
}): Promise<SellerReadinessCheckpoint> {
  const atIso = new Date().toISOString();
  const rawPubky = options.sellerPubky.trim().replace(/^pubky/i, '');
  const sellerPrefix = shortenPubkyPrefix(rawPubky);

  if (!/^[0-9a-z]{52}$/.test(rawPubky)) {
    return {
      point: options.point,
      atIso,
      sellerPrefix,
      publicConfig: {
        status: 0,
        durationMs: 0,
        fields: {},
        headers: {},
        error: 'invalid seller pubky',
      },
    };
  }

  const started = Date.now();
  try {
    const response = await options.page.request.get(
      `https://marketplace-service.staging.pubky.app/v0/sellers/${rawPubky}/payment-config`,
      { timeout: 10_000 },
    );
    const durationMs = Math.max(0, Date.now() - started);
    const body = await response.json().catch(() => null);
    const fields = redactPaymentConfigBody(body);
    const headers = pickSafePaymentConfigHeaders(response.headers());
    console.log(
      formatPaymentConfigLogLine({
        scope: `diag:${options.point}`,
        startedAtIso: new Date(started).toISOString(),
        durationMs,
        status: response.status(),
        body,
        pathKind: 'public',
        sellerPrefix,
        headers,
      }),
    );
    return {
      point: options.point,
      atIso,
      sellerPrefix,
      publicConfig: {
        status: response.status(),
        durationMs,
        fields,
        headers,
      },
    };
  } catch (error) {
    const message = redactDiagnosticText(error instanceof Error ? error.message : String(error), 120);
    console.log(`STEP diag:${options.point}: payment-config [public seller=${sellerPrefix}] fetch error: ${message}`);
    return {
      point: options.point,
      atIso,
      sellerPrefix,
      publicConfig: {
        status: 0,
        durationMs: Math.max(0, Date.now() - started),
        fields: {},
        headers: {},
        error: message,
      },
    };
  }
}
