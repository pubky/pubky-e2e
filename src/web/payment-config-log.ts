import { Pubky, resolvePubky } from '@synonymdev/pubky';
import type { Frame, Page, Request, Response } from 'playwright-core';
import { redactBuyDiagnosticText } from '../lib/buy-diagnostics';
import {
  parsePaymentConfigUrl,
  redactHomeserverEndpointPath,
  shortenPubkyPrefix,
  type HomeserverEndpointFile,
  type HomeserverEndpointsSnapshot,
  type PaymentConfigObservation,
  type PaymentConfigPathKind,
  type SellerReadinessCheckpoint,
  type SellerReadinessCheckpointName,
} from '../lib/seller-readiness-diagnostics';
import { liveFrames, withProbeTimeout } from './pages/auth-link';

const PAYMENT_CONFIG_URL = /\/v0\/sellers\/[^/]+\/payment-config(?:$|\?)/i;

const SAFE_FIELD_NAME =
  /^(?:bitcoin|paykit|paypal|usdt|shared|available|enabled|supported|reachable|unreachable|methods|rails|assets|status|mode|rail|offer|receiving|connected|verified)|(?:Available|Enabled|Supported|Unreachable|Reachable|Methods|Rails|Assets|Connected|Status|_available|_enabled|_supported|_unreachable|_reachable|_methods|_rails|_assets|_connected|_status|_setup|_setup_action)$/;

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
  pathKind?: PaymentConfigPathKind;
  sellerPrefix?: string;
}): string {
  const redacted = redactPaymentConfigBody(options.body);
  const fields = Object.keys(redacted).length > 0 ? JSON.stringify(redacted) : '{}';
  const kindTag = options.pathKind
    ? ` [${options.pathKind === 'me' ? '/me' : 'public'} seller=${options.sellerPrefix ?? 'unknown'}]`
    : '';
  return `STEP ${options.scope}: payment-config${kindTag} HTTP ${options.status} (${options.durationMs}ms, started ${options.startedAtIso}) ${fields}`;
}

export type PaymentConfigWatcher = {
  latest: () => string | undefined;
  latestMeUrl: () => string | undefined;
  count: () => number;
  stop: () => void;
};

/**
 * Listens for GET .../v0/sellers/{me|seller}/payment-config responses and logs a
 * redacted STEP line with path kind (/me vs public) and 8-char seller prefix.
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
  let lastMeUrl: string | undefined;
  let observedCount = 0;

  const onRequest = (request: Request): void => {
    try {
      if (request.method() !== 'GET') return;
      const url = request.url();
      if (!PAYMENT_CONFIG_URL.test(url)) return;
      startedAtByRequest.set(request, Date.now());
      if (/\/v0\/sellers\/me\/payment-config(?:$|\?)/i.test(url)) {
        lastMeUrl = url;
      }
    } catch {
      // Diagnostic logging must never throw.
    }
  };

  const onResponse = (response: Response): void => {
    try {
      const request = response.request();
      if (request.method() !== 'GET') return;
      const url = response.url();
      if (!PAYMENT_CONFIG_URL.test(url)) return;
      const startedAtMs = startedAtByRequest.get(request) ?? Date.now();
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      const startedAtIso = new Date(startedAtMs).toISOString();
      const status = response.status();
      const parsed = parsePaymentConfigUrl(url, options?.knownSellerPubky);
      if (parsed.kind === 'me') lastMeUrl = url;
      void response
        .json()
        .catch(() => null)
        .then((body) => {
          const line = formatPaymentConfigLogLine({
            scope,
            startedAtIso,
            durationMs,
            status,
            body,
            pathKind: parsed.kind,
            sellerPrefix: parsed.sellerPrefix,
          });
          latestLine = line;
          observedCount += 1;
          console.log(line);
          options?.onObservation?.({
            atIso: startedAtIso,
            scope,
            kind: parsed.kind,
            sellerPrefix: parsed.sellerPrefix,
            status,
            durationMs,
            fields: redactPaymentConfigBody(body),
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
    latestMeUrl: () => lastMeUrl,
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
      pathKind: 'public',
      sellerPrefix,
    });
    console.log(line);
    return line;
  } catch {
    return undefined;
  }
}

/**
 * Observation-only check of the seller's public Paykit endpoint files on the
 * homeserver (/pub/paykit/v0/apps/bitkit/endpoints/...), recording existence and
 * Last-Modified headers without logging secrets or altering pass/fail.
 */
export async function inspectSellerHomeserverEndpoints(
  sellerPubky: string,
): Promise<HomeserverEndpointsSnapshot> {
  const checkedAtIso = new Date().toISOString();
  const rawPubky = sellerPubky.trim().replace(/^pubky/i, '');
  const sellerPrefix = shortenPubkyPrefix(rawPubky);
  const directoryPath = '/pub/paykit/v0/apps/bitkit/endpoints/';

  if (!/^[0-9a-z]{52}$/.test(rawPubky)) {
    return {
      checkedAtIso,
      sellerPrefix,
      directoryPath,
      listStatus: 0,
      listed: false,
      fileCount: 0,
      files: [],
      error: 'invalid seller pubky',
    };
  }

  try {
    const client = new Pubky();
    const listUrl = resolvePubky(`pubky${rawPubky}${directoryPath}`);
    const listResponse = await client.client.fetch(listUrl, {
      signal: AbortSignal.timeout(5_000),
    });
    const listStatus = listResponse.status;
    if (!listResponse.ok) {
      return {
        checkedAtIso,
        sellerPrefix,
        directoryPath,
        listStatus,
        listed: false,
        fileCount: 0,
        files: [],
      };
    }

    const bodyText = await listResponse.text();
    const rawEntries = bodyText
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.endsWith('/'))
      .slice(0, 20);

    const files: HomeserverEndpointFile[] = await Promise.all(
      rawEntries.map(async (entry) => {
        const redactedPath = redactHomeserverEndpointPath(entry);
        try {
          const targetPubkyUrl = entry.startsWith('pubky://')
            ? entry.replace(/^pubky:\/\//, '')
            : entry.startsWith('/')
              ? `pubky${rawPubky}${entry}`
              : `pubky${rawPubky}${directoryPath}${entry}`;
          const headResponse = await client.client.fetch(resolvePubky(targetPubkyUrl), {
            method: 'HEAD',
            signal: AbortSignal.timeout(5_000),
          });
          const lastModified = headResponse.headers.get('last-modified') ?? undefined;
          const lengthHeader = headResponse.headers.get('content-length');
          const contentLength = lengthHeader ? Number.parseInt(lengthHeader, 10) : undefined;
          return {
            path: redactedPath,
            exists: headResponse.ok,
            status: headResponse.status,
            ...(lastModified ? { lastModified } : {}),
            ...(contentLength !== undefined && Number.isFinite(contentLength) ? { contentLength } : {}),
          };
        } catch {
          return {
            path: redactedPath,
            exists: false,
            status: 0,
          };
        }
      }),
    );

    return {
      checkedAtIso,
      sellerPrefix,
      directoryPath,
      listStatus,
      listed: true,
      fileCount: files.length,
      files,
    };
  } catch (error) {
    return {
      checkedAtIso,
      sellerPrefix,
      directoryPath,
      listStatus: 0,
      listed: false,
      fileCount: 0,
      files: [],
      error: redactBuyDiagnosticText(error instanceof Error ? error.message : String(error), 120),
    };
  }
}

function findShopEmbedFrame(page: Page): Frame | undefined {
  return liveFrames(page).find((frame) => {
    try {
      return frame.url().includes('/shop-embed');
    } catch {
      return false;
    }
  });
}

/**
 * Observation-only checkpoint capturing:
 * - public GET /v0/sellers/{pubky}/payment-config
 * - seller /me GET .../v0/sellers/me/payment-config (bitcoin_enabled + bitcoin_setup)
 * - seller homeserver /pub/paykit/v0/apps/bitkit/endpoints/ existence & last-modified
 */
export async function captureSellerReadinessCheckpoint(options: {
  point: SellerReadinessCheckpointName;
  sellerPubky: string;
  baseUrl: string;
  sellerPage?: Page;
  fallbackPage?: Page;
  meUrl?: string;
}): Promise<SellerReadinessCheckpoint> {
  const atIso = new Date().toISOString();
  const rawPubky = options.sellerPubky.trim().replace(/^pubky/i, '');
  const sellerPrefix = shortenPubkyPrefix(rawPubky);
  const checkpoint: SellerReadinessCheckpoint = {
    point: options.point,
    atIso,
    sellerPrefix,
  };

  // 1. Public payment-config
  const publicPage = options.fallbackPage ?? options.sellerPage;
  if (publicPage && /^[0-9a-z]{52}$/.test(rawPubky)) {
    const started = Date.now();
    try {
      const response = await publicPage.request.get(
        `https://marketplace-service.staging.pubky.app/v0/sellers/${rawPubky}/payment-config`,
        { timeout: 5_000 },
      );
      const durationMs = Math.max(0, Date.now() - started);
      const body = await response.json().catch(() => null);
      const fields = redactPaymentConfigBody(body);
      checkpoint.publicConfig = { status: response.status(), durationMs, fields };
      console.log(
        formatPaymentConfigLogLine({
          scope: `diag:${options.point}`,
          startedAtIso: new Date(started).toISOString(),
          durationMs,
          status: response.status(),
          body,
          pathKind: 'public',
          sellerPrefix,
        }),
      );
    } catch (error) {
      checkpoint.publicConfig = {
        status: 0,
        durationMs: Math.max(0, Date.now() - started),
        fields: {},
        error: redactBuyDiagnosticText(error instanceof Error ? error.message : String(error), 120),
      };
    }
  }

  // 2. Seller /me payment-config (uncached bitcoin_enabled + bitcoin_setup)
  if (options.sellerPage) {
    const meUrl =
      options.meUrl ||
      new URL('/shop-embed/api/marketplace/v0/sellers/me/payment-config', options.baseUrl).href;
    const started = Date.now();
    let meStatus = 0;
    let meBody: unknown = null;
    let meSource: 'page.request' | 'embed.fetch' | 'skipped' = 'page.request';
    let meError: string | undefined;

    try {
      const response = await options.sellerPage.request.get(meUrl, { timeout: 5_000 });
      meStatus = response.status();
      meBody = await response.json().catch(() => null);
    } catch (error) {
      meError = redactBuyDiagnosticText(error instanceof Error ? error.message : String(error), 120);
    }

    if ((meStatus === 0 || meStatus === 401 || meStatus === 403) && !options.sellerPage.isClosed()) {
      const embedFrame = findShopEmbedFrame(options.sellerPage);
      if (embedFrame) {
        const script = `(async () => {
          try {
            const res = await fetch(${JSON.stringify(meUrl)}, { credentials: 'include' });
            const text = await res.text();
            let json = null;
            try { json = JSON.parse(text); } catch {}
            return { status: res.status, body: json };
          } catch (err) {
            return { status: 0, body: null, error: String(err && err.message || err) };
          }
        })()`;
        const embedRes = await withProbeTimeout<{ status: number; body: unknown; error?: string } | null>(
          embedFrame.evaluate(script),
          null,
          5_000,
        );
        if (embedRes && embedRes.status > 0) {
          meStatus = embedRes.status;
          meBody = embedRes.body;
          meSource = 'embed.fetch';
          meError = embedRes.error ? redactBuyDiagnosticText(embedRes.error, 120) : undefined;
        }
      }
    }

    const durationMs = Math.max(0, Date.now() - started);
    const fields = redactPaymentConfigBody(meBody);
    checkpoint.meConfig = {
      status: meStatus,
      durationMs,
      fields,
      source: meSource,
      ...(meError ? { error: meError } : {}),
    };
    console.log(
      formatPaymentConfigLogLine({
        scope: `diag:${options.point}`,
        startedAtIso: new Date(started).toISOString(),
        durationMs,
        status: meStatus,
        body: meBody,
        pathKind: 'me',
        sellerPrefix,
      }),
    );
  }

  // 3. Homeserver public Paykit endpoint files
  checkpoint.homeserverEndpoints = await inspectSellerHomeserverEndpoints(options.sellerPubky);
  const hs = checkpoint.homeserverEndpoints;
  console.log(
    `STEP diag:${options.point}: homeserver endpoints [seller=${sellerPrefix}] HTTP ${hs.listStatus} files=${hs.fileCount}` +
      `${hs.files.length > 0 ? ` (${hs.files.slice(0, 4).map((f) => `${f.path}:${f.exists ? (f.lastModified ?? `HTTP ${f.status}`) : `missing(${f.status})`}`).join(', ')})` : ''}` +
      `${hs.error ? ` err=${hs.error}` : ''}`,
  );

  return checkpoint;
}
