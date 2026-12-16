import fs from 'node:fs';
import path from 'node:path';
import type { ConsoleMessage, Frame, Locator, Page } from 'playwright-core';
import {
  classifyConsoleFrame,
  extractListingIdFromPath,
  formatBuyClickDiagnosticSummary,
  isAuthCookieOrStorageKey,
  isAuthRelatedPostMessage,
  redactBuyDiagnosticText,
  writeBuyClickDiagnosticArtifact,
  type BuyButtonInspection,
  type BuyClickDiagnosticReport,
  type CapturedConsoleEntry,
  type CapturedPageError,
  type ClickCaptureEvent,
  type ClickCaptureResult,
  type CookiePresence,
  type ElementDescriptor,
  type LocalCartIndexedDbStore,
  type LocalCartInspection,
  type LocalCartLocalStorageEntry,
  type PostMessageRecord,
  type SessionStateSnapshot,
  type StorageKeyPresence,
} from '../lib/buy-diagnostics';
import { liveFrames, withProbeTimeout } from './pages/auth-link';

const MAX_CONSOLE_ENTRIES = 500;
const MAX_PAGE_ERRORS = 100;
const MAX_POST_MESSAGES = 200;

/**
 * Passive capture-phase postMessage observer injected into every frame (parent
 * pubky-app and shop-embed iframe). Records only structural metadata and a strict
 * allowlist of non-secret scalar fields; never mutates or blocks messages.
 */
export const postMessageMonitorInitScript = `(() => {
  if (window.__e2ePostMessageMonitorInstalled) return;
  window.__e2ePostMessageMonitorInstalled = true;
  const MAX = ${MAX_POST_MESSAGES};
  const SAFE_KEYS = new Set([
    'type', 'action', 'kind', 'event', 'method', 'channel', 'source', 'target',
    'status', 'ok', 'authenticated', 'hasSession', 'restoring', 'ready',
    'reason', 'code', 'error', 'requestId', 'id', 'version',
  ]);
  const SAFE_SNAPSHOT_KEYS = new Set([
    'authenticated', 'isAuthenticated', 'hasSession', 'restoring', 'isRestoring',
    'loading', 'isLoading', 'ready', 'status', 'state', 'signedIn',
  ]);
  const store = [];
  window.__e2ePostMessages = store;
  window.addEventListener('message', (ev) => {
    try {
      const isTop = window === window.top;
      const isEmbed = !isTop && String(window.location && window.location.pathname || '').includes('shop-embed');
      const frameRole = isTop ? 'parent' : (isEmbed ? 'shop-embed' : 'subframe');
      let direction = isTop ? 'other->parent' : 'other->embed';
      let fromShopEmbed = false;
      if (ev.source === window) {
        direction = 'self';
      } else if (isTop) {
        const iframes = document.querySelectorAll('iframe[src*="/shop-embed"]');
        for (const iframe of iframes) {
          if (iframe.contentWindow && ev.source === iframe.contentWindow) {
            fromShopEmbed = true;
            direction = 'embed->parent';
            break;
          }
        }
      } else if (ev.source === window.parent) {
        direction = 'parent->embed';
      }
      const data = ev.data;
      const dataType = data === null ? 'null' : (Array.isArray(data) ? 'array' : typeof data);
      const keys = [];
      const fields = {};
      let stringPreview;
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        const rawKeys = Object.keys(data);
        for (let i = 0; i < Math.min(rawKeys.length, 20); i += 1) {
          const k = rawKeys[i];
          keys.push(k);
          if (SAFE_KEYS.has(k)) {
            const v = data[k];
            if (v === null || typeof v === 'boolean' || typeof v === 'number') {
              fields[k] = v;
            } else if (typeof v === 'string') {
              fields[k] = v.slice(0, 120);
            }
          }
        }
        if (data.snapshot && typeof data.snapshot === 'object' && !Array.isArray(data.snapshot)) {
          const snapKeys = Object.keys(data.snapshot);
          fields.snapshotKeys = snapKeys.slice(0, 12).join(',');
          for (const sk of snapKeys) {
            if (SAFE_SNAPSHOT_KEYS.has(sk)) {
              const sv = data.snapshot[sk];
              if (sv === null || typeof sv === 'boolean' || typeof sv === 'number') {
                fields['snapshot.' + sk] = sv;
              } else if (typeof sv === 'string') {
                fields['snapshot.' + sk] = sv.slice(0, 80);
              }
            }
          }
        }
      } else if (typeof data === 'string') {
        stringPreview = data.slice(0, 100);
      }
      if (store.length >= MAX) store.shift();
      store.push({
        atMs: Date.now(),
        atIso: new Date().toISOString(),
        frameRole,
        direction,
        origin: String(ev.origin || ''),
        fromShopEmbed,
        dataType,
        keys,
        fields,
        ...(stringPreview !== undefined ? { stringPreview } : {}),
      });
    } catch {
      // Passive diagnostics must never interfere with message delivery.
    }
  }, { capture: true, passive: true });
})();`;

/**
 * Plain-JS string expressions for Playwright evaluate() calls so tsx/esbuild's
 * __name() helper is never injected into browser-evaluated code.
 */
const READ_STORAGE_KEYS_SCRIPT = `(() => {
  const out = { local: [], session: [] };
  const pairs = [
    ['local', window.localStorage],
    ['session', window.sessionStorage],
  ];
  for (const [bucket, storage] of pairs) {
    if (!storage) continue;
    try {
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (!key) continue;
        const value = storage.getItem(key);
        out[bucket].push({ key, valueLength: value ? value.length : 0 });
      }
      out[bucket].sort((a, b) => a.key.localeCompare(b.key));
    } catch {
      // Ignore storage access errors.
    }
  }
  return out;
})()`;

const READ_CLICK_CAPTURE_SCRIPT = `(() => {
  const snapshot = window.__e2eBuyClickCapture
    ? { events: Array.isArray(window.__e2eBuyClickCapture.events) ? window.__e2eBuyClickCapture.events.slice() : [] }
    : null;
  if (typeof window.__e2eBuyClickCleanup === 'function') {
    try {
      window.__e2eBuyClickCleanup();
    } catch {
      // Ignore cleanup errors.
    }
    window.__e2eBuyClickCleanup = undefined;
  }
  return snapshot;
})()`;

function buildInspectLocalCartScript(expectedListingId: string | null): string {
  const encodedId = JSON.stringify(expectedListingId);
  return `(async () => {
    const expectedListingId = ${encodedId};
    const CART_DB_HINT = /commerce|cart|market|shop|pubky|local/i;
    const CART_STORE_HINT = /cart|item|commerce|basket|bag|checkout/i;
    const CART_LS_HINT = /cart|commerce|basket|bag|market|shop/i;
    const MAX_DBS = 10;
    const MAX_RECORDS_PER_STORE = 50;

    const indexedDbDatabases = [];
    const indexedDbStores = [];

    try {
      const idb = window.indexedDB;
      if (idb && typeof idb.databases === 'function') {
        const listed = await idb.databases();
        const named = listed.filter((entry) => typeof entry.name === 'string' && entry.name.length > 0);
        named.sort((a, b) => Number(CART_DB_HINT.test(b.name)) - Number(CART_DB_HINT.test(a.name)));
        for (const entry of named) indexedDbDatabases.push(entry.name);

        for (const entry of named.slice(0, MAX_DBS)) {
          const db = await new Promise((resolve) => {
            try {
              const req = idb.open(entry.name);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => resolve(null);
              req.onblocked = () => resolve(null);
            } catch {
              resolve(null);
            }
          });
          if (!db) continue;
          try {
            const storeNames = Array.from(db.objectStoreNames);
            const isCommerceDb = CART_DB_HINT.test(db.name);
            const storesToInspect = isCommerceDb
              ? storeNames
              : storeNames.filter((name) => CART_STORE_HINT.test(name));

            for (const storeName of storesToInspect) {
              const inspected = await new Promise((resolve) => {
                try {
                  const tx = db.transaction(storeName, 'readonly');
                  const store = tx.objectStore(storeName);
                  const countReq = store.count();
                  let recordCount = 0;
                  countReq.onsuccess = () => {
                    recordCount = typeof countReq.result === 'number' ? countReq.result : 0;
                  };
                  const sampleRecords = [];
                  let matchedRecords = 0;
                  const cursorReq = store.openCursor();
                  let seen = 0;
                  cursorReq.onsuccess = () => {
                    const cursor = cursorReq.result;
                    if (!cursor || seen >= MAX_RECORDS_PER_STORE) {
                      resolve({ recordCount: Math.max(recordCount, seen), matchedRecords, sampleRecords });
                      return;
                    }
                    seen += 1;
                    let matches = false;
                    if (expectedListingId) {
                      const needle = expectedListingId.toLowerCase();
                      if (String(cursor.key ?? '').toLowerCase().includes(needle)) {
                        matches = true;
                      } else {
                        try {
                          matches = (JSON.stringify(cursor.value) || '').toLowerCase().includes(needle);
                        } catch {
                          matches = String(cursor.value ?? '').toLowerCase().includes(needle);
                        }
                      }
                    }
                    if (matches) matchedRecords += 1;
                    if (sampleRecords.length < 10) {
                      const val = cursor.value;
                      const fields = val && typeof val === 'object' && !Array.isArray(val)
                        ? Object.keys(val).slice(0, 15)
                        : [typeof val];
                      let qty;
                      if (val && typeof val === 'object' && !Array.isArray(val)) {
                        for (const field of ['quantity', 'qty', 'count']) {
                          if (typeof val[field] === 'number' && Number.isFinite(val[field])) {
                            qty = val[field];
                            break;
                          }
                        }
                      }
                      sampleRecords.push({
                        key: String(cursor.key ?? '').slice(0, 80),
                        matchesListing: matches,
                        ...(qty !== undefined ? { quantity: qty } : {}),
                        fields,
                      });
                    }
                    cursor.continue();
                  };
                  cursorReq.onerror = () => resolve({ recordCount, matchedRecords, sampleRecords });
                } catch {
                  resolve({ recordCount: 0, matchedRecords: 0, sampleRecords: [] });
                }
              });

              indexedDbStores.push({
                dbName: db.name,
                dbVersion: db.version,
                storeName,
                ...inspected,
              });
            }
          } finally {
            db.close();
          }
        }
      }
    } catch {
      // IndexedDB may be restricted in some contexts; continue to localStorage.
    }

    const localStorageEntries = [];
    try {
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key || !CART_LS_HINT.test(key)) continue;
        const rawVal = window.localStorage.getItem(key) || '';
        let itemCount;
        const matchesListing = Boolean(
          expectedListingId && rawVal.toLowerCase().includes(expectedListingId.toLowerCase()),
        );
        try {
          const parsed = JSON.parse(rawVal);
          if (Array.isArray(parsed)) {
            itemCount = parsed.length;
          } else if (parsed && typeof parsed === 'object') {
            if (Array.isArray(parsed.items)) itemCount = parsed.items.length;
            else if (Array.isArray(parsed.cart)) itemCount = parsed.cart.length;
            else if (parsed.items && typeof parsed.items === 'object') itemCount = Object.keys(parsed.items).length;
          }
        } catch {
          // Non-JSON localStorage value; substring check above still applies.
        }
        localStorageEntries.push({
          key,
          valueLength: rawVal.length,
          ...(itemCount !== undefined ? { itemCount } : {}),
          matchesListing,
        });
      }
    } catch {
      // Ignore storage read errors.
    }

    return { indexedDbDatabases, indexedDbStores, localStorageEntries };
  })()`;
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

function sanitiseElementDescriptor(raw: unknown): ElementDescriptor | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const tag = typeof obj.tag === 'string' && obj.tag ? obj.tag.toLowerCase().slice(0, 32) : 'unknown';
  const desc: ElementDescriptor = { tag };
  if (typeof obj.id === 'string' && obj.id) desc.id = redactBuyDiagnosticText(obj.id, 64);
  if (typeof obj.testId === 'string' && obj.testId) desc.testId = redactBuyDiagnosticText(obj.testId, 80);
  if (typeof obj.role === 'string' && obj.role) desc.role = redactBuyDiagnosticText(obj.role, 32);
  if (Array.isArray(obj.classes)) {
    const classes = obj.classes
      .filter((c): c is string => typeof c === 'string' && c.length > 0)
      .slice(0, 4)
      .map((c) => redactBuyDiagnosticText(c, 48));
    if (classes.length > 0) desc.classes = classes;
  }
  return desc;
}

function sanitisePostMessage(raw: unknown): PostMessageRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const atMs = typeof obj.atMs === 'number' && Number.isFinite(obj.atMs) ? obj.atMs : Date.now();
  const atIso = typeof obj.atIso === 'string' ? obj.atIso : new Date(atMs).toISOString();
  const frameRole =
    obj.frameRole === 'parent' || obj.frameRole === 'shop-embed' || obj.frameRole === 'subframe'
      ? obj.frameRole
      : 'parent';
  const direction =
    obj.direction === 'embed->parent' ||
    obj.direction === 'parent->embed' ||
    obj.direction === 'self' ||
    obj.direction === 'other->parent' ||
    obj.direction === 'other->embed'
      ? obj.direction
      : 'other->parent';
  const keys = Array.isArray(obj.keys)
    ? obj.keys.filter((k): k is string => typeof k === 'string').slice(0, 20).map((k) => redactBuyDiagnosticText(k, 64))
    : [];
  const fields: Record<string, string | number | boolean | null> = {};
  if (obj.fields && typeof obj.fields === 'object' && !Array.isArray(obj.fields)) {
    for (const [k, v] of Object.entries(obj.fields as Record<string, unknown>)) {
      if (v === null || typeof v === 'boolean' || typeof v === 'number') {
        fields[k] = v;
      } else if (typeof v === 'string') {
        fields[k] = redactBuyDiagnosticText(v, 120);
      }
    }
  }
  const stringPreview =
    typeof obj.stringPreview === 'string' ? redactBuyDiagnosticText(obj.stringPreview, 100) : undefined;
  const origin = typeof obj.origin === 'string' ? redactBuyDiagnosticText(obj.origin, 120) : '';
  return {
    atIso,
    atMs,
    frameRole,
    direction,
    origin,
    ...(typeof obj.fromShopEmbed === 'boolean' ? { fromShopEmbed: obj.fromShopEmbed } : {}),
    dataType: typeof obj.dataType === 'string' ? obj.dataType : 'unknown',
    keys,
    fields,
    ...(stringPreview !== undefined ? { stringPreview } : {}),
    isAuthRelated: isAuthRelatedPostMessage({ keys, fields, stringPreview }),
  };
}

async function readStorageKeyPresence(target: Page | Frame): Promise<{
  local: StorageKeyPresence[];
  session: StorageKeyPresence[];
}> {
  const empty = { local: [] as StorageKeyPresence[], session: [] as StorageKeyPresence[] };
  const raw = await withProbeTimeout<unknown>(target.evaluate(READ_STORAGE_KEYS_SCRIPT), empty, 1_500);
  if (!raw || typeof raw !== 'object') return empty;
  const obj = raw as { local?: unknown; session?: unknown };
  const parse = (arr: unknown): StorageKeyPresence[] =>
    Array.isArray(arr)
      ? arr
          .filter((item): item is { key: string; valueLength: number } =>
            Boolean(item && typeof item === 'object' && typeof (item as { key?: unknown }).key === 'string'),
          )
          .map((item) => ({
            key: item.key,
            valueLength: typeof item.valueLength === 'number' ? item.valueLength : 0,
          }))
      : [];
  return { local: parse(obj.local), session: parse(obj.session) };
}

async function captureSessionState(page: Page): Promise<SessionStateSnapshot> {
  const capturedAtIso = new Date().toISOString();
  try {
    const rawCookies = await withProbeTimeout(page.context().cookies(), [], 1_500);
    const nowSec = Date.now() / 1000;
    const cookies: CookiePresence[] = rawCookies.map((cookie) => ({
      name: redactBuyDiagnosticText(cookie.name, 80),
      domain: redactBuyDiagnosticText(cookie.domain, 80),
      path: redactBuyDiagnosticText(cookie.path, 80),
      httpOnly: Boolean(cookie.httpOnly),
      secure: Boolean(cookie.secure),
      ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
      hasValue: Boolean(cookie.value && cookie.value.length > 0),
      valueLength: cookie.value ? cookie.value.length : 0,
      expired: cookie.expires > 0 && cookie.expires < nowSec,
    }));

    const parentKeys = await readStorageKeyPresence(page);
    const embedFrame = findShopEmbedFrame(page);
    const embedKeys = embedFrame ? await readStorageKeyPresence(embedFrame) : { local: [], session: [] };

    const sanitiseKeys = (items: StorageKeyPresence[]): StorageKeyPresence[] =>
      items.map((item) => ({
        key: redactBuyDiagnosticText(item.key, 100),
        valueLength: item.valueLength,
      }));

    const embedLocalStorageKeys = sanitiseKeys(embedKeys.local);
    const embedSessionStorageKeys = sanitiseKeys(embedKeys.session);
    const parentLocalStorageKeys = sanitiseKeys(parentKeys.local);
    const parentSessionStorageKeys = sanitiseKeys(parentKeys.session);

    const authCookieNames = [...new Set(cookies.map((c) => c.name).filter(isAuthCookieOrStorageKey))];
    const authStorageKeys = [
      ...new Set(
        [
          ...embedLocalStorageKeys,
          ...embedSessionStorageKeys,
          ...parentLocalStorageKeys,
          ...parentSessionStorageKeys,
        ]
          .map((item) => item.key)
          .filter(isAuthCookieOrStorageKey),
      ),
    ];

    return {
      capturedAtIso,
      cookies,
      authCookieNames,
      embedLocalStorageKeys,
      embedSessionStorageKeys,
      parentLocalStorageKeys,
      parentSessionStorageKeys,
      authStorageKeys,
    };
  } catch (error) {
    return {
      capturedAtIso,
      cookies: [],
      authCookieNames: [],
      embedLocalStorageKeys: [],
      embedSessionStorageKeys: [],
      parentLocalStorageKeys: [],
      parentSessionStorageKeys: [],
      authStorageKeys: [],
      error: error instanceof Error ? error.message : 'unknown error',
    };
  }
}

async function readPostMessagesFrom(target: Page | Frame): Promise<PostMessageRecord[]> {
  const raw = await withProbeTimeout<unknown>(
    target.evaluate('Array.isArray(window.__e2ePostMessages) ? window.__e2ePostMessages.slice() : []'),
    [],
    1_500,
  );
  if (!Array.isArray(raw)) return [];
  return raw.map(sanitisePostMessage).filter((entry): entry is PostMessageRecord => entry !== undefined);
}

/**
 * Inspects IndexedDB and localStorage in the shop-embed frame (or parent page)
 * for LocalCommerceService cart entries. Called only on the 'did not increment'
 * failure path; never mutates stored data and never logs raw secret values.
 */
async function inspectLocalCartStore(page: Page, listingId: string | undefined): Promise<LocalCartInspection> {
  const inspectedAtIso = new Date().toISOString();
  const target: Page | Frame = findShopEmbedFrame(page) ?? page;

  const fallback: LocalCartInspection = {
    inspectedAtIso,
    ...(listingId ? { listingId } : {}),
    itemWritten: false,
    totalItems: 0,
    indexedDbDatabases: [],
    indexedDbStores: [],
    localStorageEntries: [],
    error: 'Timed out inspecting local cart store',
  };

  const raw = await withProbeTimeout<{
    indexedDbDatabases: string[];
    indexedDbStores: LocalCartIndexedDbStore[];
    localStorageEntries: LocalCartLocalStorageEntry[];
  } | null>(target.evaluate(buildInspectLocalCartScript(listingId ?? null)), null, 3_000);

  if (!raw) return fallback;

  const indexedDbDatabases = (raw.indexedDbDatabases ?? []).map((name) => redactBuyDiagnosticText(name, 80));
  const indexedDbStores: LocalCartIndexedDbStore[] = (raw.indexedDbStores ?? []).map((store) => ({
    dbName: redactBuyDiagnosticText(store.dbName, 80),
    dbVersion: store.dbVersion,
    storeName: redactBuyDiagnosticText(store.storeName, 80),
    recordCount: store.recordCount,
    matchedRecords: store.matchedRecords,
    sampleRecords: (store.sampleRecords ?? []).map((rec) => ({
      key: redactBuyDiagnosticText(rec.key, 80),
      matchesListing: rec.matchesListing,
      ...(rec.quantity !== undefined ? { quantity: rec.quantity } : {}),
      fields: (rec.fields ?? []).map((f) => redactBuyDiagnosticText(f, 40)),
    })),
  }));
  const localStorageEntries: LocalCartLocalStorageEntry[] = (raw.localStorageEntries ?? []).map((entry) => ({
    key: redactBuyDiagnosticText(entry.key, 100),
    valueLength: entry.valueLength,
    ...(entry.itemCount !== undefined ? { itemCount: entry.itemCount } : {}),
    matchesListing: entry.matchesListing,
  }));

  const cartStores = indexedDbStores.filter((store) => /cart|item|basket|bag/i.test(store.storeName));
  const countedStores = cartStores.length > 0 ? cartStores : indexedDbStores;
  const idbItemCount = countedStores.reduce((sum, store) => sum + store.recordCount, 0);
  const lsItemCount = localStorageEntries.reduce((sum, entry) => sum + (entry.itemCount ?? 0), 0);
  const totalItems = idbItemCount + lsItemCount;

  const itemWritten =
    indexedDbStores.some((store) => store.matchedRecords > 0) ||
    localStorageEntries.some((entry) => entry.matchesListing) ||
    (!listingId && totalItems > 0);

  return {
    inspectedAtIso,
    ...(listingId ? { listingId: redactBuyDiagnosticText(listingId, 80) } : {}),
    itemWritten,
    totalItems,
    indexedDbDatabases,
    indexedDbStores,
    localStorageEntries,
  };
}

export type BuyClickDiagnosticsController = {
  inspectAndArmBeforeClick: (buy: Locator) => Promise<void>;
  finalize: (options: {
    outcome: 'cart-badge' | 'approval-dialog' | 'timeout' | 'error';
    cartCountBefore: number;
    buyClickedAtMs: number;
    includeLocalCart: boolean;
  }) => Promise<{ report: BuyClickDiagnosticReport; summary: string }>;
  stop: () => void;
};

/**
 * Starts unfiltered console + pageerror capture on page (covering both parent and
 * shop-embed iframe) and provides pre-click inspection/arming plus post-outcome
 * artifact generation. Diagnostics only — never retries, re-clicks, or adds waits.
 */
export function startBuyClickDiagnostics(page: Page, listingPath: string): BuyClickDiagnosticsController {
  const listingId = extractListingIdFromPath(listingPath);
  const consoleMessages: CapturedConsoleEntry[] = [];
  const pageErrors: CapturedPageError[] = [];

  const onConsole = (message: ConsoleMessage): void => {
    try {
      const locationUrl = message.location()?.url || undefined;
      const frame = classifyConsoleFrame(locationUrl);
      const entry: CapturedConsoleEntry = {
        atIso: new Date().toISOString(),
        atMs: Date.now(),
        frame,
        type: message.type(),
        text: redactBuyDiagnosticText(message.text(), 480),
        ...(locationUrl ? { location: redactBuyDiagnosticText(locationUrl, 160) } : {}),
      };
      if (consoleMessages.length >= MAX_CONSOLE_ENTRIES) consoleMessages.shift();
      consoleMessages.push(entry);
    } catch {
      // Diagnostic listeners must never throw.
    }
  };

  const onPageError = (error: Error): void => {
    try {
      const entry: CapturedPageError = {
        atIso: new Date().toISOString(),
        atMs: Date.now(),
        name: redactBuyDiagnosticText(error.name || 'Error', 64),
        message: redactBuyDiagnosticText(error.message || String(error), 480),
        ...(error.stack ? { stack: redactBuyDiagnosticText(error.stack, 600) } : {}),
      };
      if (pageErrors.length >= MAX_PAGE_ERRORS) pageErrors.shift();
      pageErrors.push(entry);
    } catch {
      // Diagnostic listeners must never throw.
    }
  };

  page.on('console', onConsole);
  page.on('pageerror', onPageError);

  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
  };

  let buttonInspection: BuyButtonInspection = {
    inspectedAtIso: new Date().toISOString(),
    disabled: false,
    ariaDisabled: null,
    ariaBusy: null,
    hasReactProps: false,
    hasReactOnClick: false,
    reactDisabled: null,
    boundingBox: null,
    center: null,
    elementAtCenter: null,
    hitSelfOrDescendant: false,
    covered: false,
    error: 'not-inspected',
  };
  let clickCaptureArmed = false;
  let sessionBeforeClick: SessionStateSnapshot | undefined;
  let finalized = false;

  const inspectAndArmBeforeClick = async (buy: Locator): Promise<void> => {
    const inspectedAtIso = new Date().toISOString();
    await withProbeTimeout(page.evaluate(postMessageMonitorInitScript), undefined, 1_000);
    const embedFrame = findShopEmbedFrame(page);
    if (embedFrame) {
      await withProbeTimeout(embedFrame.evaluate(postMessageMonitorInitScript), undefined, 1_000);
    }

    // Inline all logic without nested named function declarations so tsx/esbuild
    // never injects __name() into the browser-evaluated callback.
    let evalError: string | undefined;
    const evalResult = await withProbeTimeout(
      buy
        .evaluate((el) => {
          const btn = el as HTMLButtonElement;
          const reactPropsKey = Object.keys(el).find((key) => key.startsWith('__reactProps$'));
          const reactProps = reactPropsKey
            ? ((el as unknown as Record<string, unknown>)[reactPropsKey] as Record<string, unknown> | undefined)
            : undefined;

          const rect = el.getBoundingClientRect();
          const hasBox = rect.width > 0 && rect.height > 0;
          const boundingBox = hasBox
            ? {
                x: Math.round(rect.x),
                y: Math.round(rect.y),
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              }
            : null;
          const center = hasBox
            ? {
                x: Math.round(rect.left + rect.width / 2),
                y: Math.round(rect.top + rect.height / 2),
              }
            : null;

          const topEl = center && el.ownerDocument ? el.ownerDocument.elementFromPoint(center.x, center.y) : null;
          const hitSelfOrDescendant = Boolean(topEl && (topEl === el || el.contains(topEl)));
          const covered = Boolean(topEl && !hitSelfOrDescendant);

          const win = window as unknown as {
            __e2eBuyClickCapture?: {
              events: Array<{
                atIso: string;
                atMs: number;
                isTrusted: boolean;
                defaultPrevented: boolean;
                target: { tag: string; id?: string; testId?: string; role?: string; classes: string[] } | null;
              }>;
            };
            __e2eBuyClickHandler?: (ev: Event) => void;
            __e2eBuyClickCleanup?: () => void;
          };
          if (typeof win.__e2eBuyClickCleanup === 'function') {
            try {
              win.__e2eBuyClickCleanup();
            } catch {
              // Ignore prior cleanup errors.
            }
          }
          const capture = {
            events: [] as Array<{
              atIso: string;
              atMs: number;
              isTrusted: boolean;
              defaultPrevented: boolean;
              target: { tag: string; id?: string; testId?: string; role?: string; classes: string[] } | null;
            }>,
          };
          win.__e2eBuyClickHandler = (ev: Event) => {
            const node = ev.target instanceof Element ? ev.target : null;
            capture.events.push({
              atIso: new Date().toISOString(),
              atMs: Date.now(),
              isTrusted: Boolean(ev.isTrusted),
              defaultPrevented: Boolean(ev.defaultPrevented),
              target: node
                ? {
                    tag: node.tagName.toLowerCase(),
                    id: node.id || undefined,
                    testId: node.getAttribute('data-testid') || undefined,
                    role: node.getAttribute('role') || undefined,
                    classes: Array.from(node.classList || []).slice(0, 4),
                  }
                : null,
            });
          };
          el.addEventListener('click', win.__e2eBuyClickHandler, { capture: true });
          win.__e2eBuyClickCapture = capture;
          win.__e2eBuyClickCleanup = () => {
            if (win.__e2eBuyClickHandler) {
              el.removeEventListener('click', win.__e2eBuyClickHandler, { capture: true });
              win.__e2eBuyClickHandler = undefined;
            }
          };

          return {
            disabled: Boolean(btn.disabled),
            ariaDisabled: el.getAttribute('aria-disabled'),
            ariaBusy: el.getAttribute('aria-busy'),
            hasReactProps: Boolean(reactPropsKey),
            reactPropsKey,
            hasReactOnClick: Boolean(reactProps && typeof reactProps.onClick === 'function'),
            reactDisabled: typeof reactProps?.disabled === 'boolean' ? reactProps.disabled : null,
            boundingBox,
            center,
            elementAtCenter: topEl
              ? {
                  tag: topEl.tagName.toLowerCase(),
                  id: topEl.id || undefined,
                  testId: topEl.getAttribute('data-testid') || undefined,
                  role: topEl.getAttribute('role') || undefined,
                  classes: Array.from(topEl.classList || []).slice(0, 4),
                }
              : null,
            hitSelfOrDescendant,
            covered,
          };
        })
        .catch((error: unknown) => {
          evalError = error instanceof Error ? error.message : String(error);
          return null;
        }),
      null,
      2_000,
    );

    if (!evalResult) {
      buttonInspection = {
        inspectedAtIso,
        disabled: false,
        ariaDisabled: null,
        ariaBusy: null,
        hasReactProps: false,
        hasReactOnClick: false,
        reactDisabled: null,
        boundingBox: null,
        center: null,
        elementAtCenter: null,
        hitSelfOrDescendant: false,
        covered: false,
        error: evalError ? redactBuyDiagnosticText(evalError, 120) : 'Buy button pre-click evaluate timed out',
      };
    } else {
      clickCaptureArmed = true;
      buttonInspection = {
        inspectedAtIso,
        disabled: evalResult.disabled,
        ariaDisabled: evalResult.ariaDisabled,
        ariaBusy: evalResult.ariaBusy,
        hasReactProps: evalResult.hasReactProps,
        ...(evalResult.reactPropsKey ? { reactPropsKey: redactBuyDiagnosticText(evalResult.reactPropsKey, 48) } : {}),
        hasReactOnClick: evalResult.hasReactOnClick,
        reactDisabled: evalResult.reactDisabled,
        boundingBox: evalResult.boundingBox,
        center: evalResult.center,
        elementAtCenter: sanitiseElementDescriptor(evalResult.elementAtCenter),
        hitSelfOrDescendant: evalResult.hitSelfOrDescendant,
        covered: evalResult.covered,
      };
    }

    const pageBox = await withProbeTimeout(buy.boundingBox(), null, 1_000);
    if (pageBox && pageBox.width > 0 && pageBox.height > 0) {
      const pageCx = pageBox.x + pageBox.width / 2;
      const pageCy = pageBox.y + pageBox.height / 2;
      const parentCheck = await withProbeTimeout(
        page.evaluate(
          ({ x, y }) => {
            const top = document.elementFromPoint(x, y);
            const isShopIframe = Boolean(
              top && top.tagName.toLowerCase() === 'iframe' && (top.getAttribute('src') || '').includes('/shop-embed'),
            );
            return {
              parentHitIframe: isShopIframe,
              parentElementAtCenter: top
                ? {
                    tag: top.tagName.toLowerCase(),
                    id: top.id || undefined,
                    testId: top.getAttribute('data-testid') || undefined,
                    role: top.getAttribute('role') || undefined,
                    classes: Array.from(top.classList || []).slice(0, 4),
                  }
                : null,
            };
          },
          { x: pageCx, y: pageCy },
        ),
        null,
        1_000,
      );
      if (parentCheck) {
        buttonInspection.parentHitIframe = parentCheck.parentHitIframe;
        buttonInspection.parentElementAtCenter = sanitiseElementDescriptor(parentCheck.parentElementAtCenter);
      }
    }

    sessionBeforeClick = await captureSessionState(page);
  };

  const readClickCapture = async (): Promise<ClickCaptureResult> => {
    const embedFrame = findShopEmbedFrame(page);
    const target: Page | Frame = embedFrame ?? page;
    const raw = await withProbeTimeout<{ events?: unknown[] } | null>(
      target.evaluate(READ_CLICK_CAPTURE_SCRIPT),
      null,
      1_500,
    );
    if (!raw || !Array.isArray(raw.events)) {
      return {
        armed: clickCaptureArmed,
        reached: false,
        count: 0,
        events: [],
        ...(clickCaptureArmed ? { error: 'capture store unavailable after click (frame navigated or detached)' } : {}),
      };
    }
    const events: ClickCaptureEvent[] = raw.events
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => {
        const atMs = typeof item.atMs === 'number' && Number.isFinite(item.atMs) ? item.atMs : Date.now();
        return {
          atIso: typeof item.atIso === 'string' ? item.atIso : new Date(atMs).toISOString(),
          atMs,
          isTrusted: Boolean(item.isTrusted),
          defaultPrevented: Boolean(item.defaultPrevented),
          target: sanitiseElementDescriptor(item.target),
        };
      });
    return {
      armed: clickCaptureArmed,
      reached: events.length > 0,
      count: events.length,
      ...(events[0] ? { firstAtIso: events[0].atIso } : {}),
      events,
    };
  };

  const finalize = async (options: {
    outcome: 'cart-badge' | 'approval-dialog' | 'timeout' | 'error';
    cartCountBefore: number;
    buyClickedAtMs: number;
    includeLocalCart: boolean;
  }): Promise<{ report: BuyClickDiagnosticReport; summary: string }> => {
    if (finalized) {
      const fallbackReport: BuyClickDiagnosticReport = {
        schemaVersion: 1,
        listingPath: redactBuyDiagnosticText(listingPath, 160),
        ...(listingId ? { listingId: redactBuyDiagnosticText(listingId, 80) } : {}),
        cartCountBefore: options.cartCountBefore,
        expectedCartCount: options.cartCountBefore + 1,
        buyClickedAtIso: new Date(options.buyClickedAtMs).toISOString(),
        outcomeAtIso: new Date().toISOString(),
        outcome: options.outcome,
        button: buttonInspection,
        clickCapture: { armed: clickCaptureArmed, reached: false, count: 0, events: [] },
        postMessages: {
          beforeClickCount: 0,
          duringClickWindow: [],
          recentBeforeClick: [],
          authMessagesDuringWindow: [],
        },
        sessionState: { beforeClick: sessionBeforeClick },
        console: {
          total: consoleMessages.length,
          errorCount: consoleMessages.filter((m) => m.type === 'error').length,
          warningCount: consoleMessages.filter((m) => m.type === 'warning').length,
          pageErrorCount: pageErrors.length,
          messages: [...consoleMessages],
          pageErrors: [...pageErrors],
        },
      };
      return { report: fallbackReport, summary: formatBuyClickDiagnosticSummary(fallbackReport) };
    }
    finalized = true;

    const outcomeAtMs = Date.now();
    const clickCapture = await readClickCapture();

    const parentMessages = await readPostMessagesFrom(page);
    const embedFrame = findShopEmbedFrame(page);
    const embedMessages = embedFrame ? await readPostMessagesFrom(embedFrame) : [];
    const allMessages = [...parentMessages, ...embedMessages].sort((a, b) => a.atMs - b.atMs);
    const windowStartMs = options.buyClickedAtMs - 500;
    const beforeClick = allMessages.filter((m) => m.atMs < windowStartMs);
    const duringClickWindow = allMessages.filter((m) => m.atMs >= windowStartMs);
    const authMessagesDuringWindow = duringClickWindow.filter((m) => m.isAuthRelated);

    const sessionAfterOutcome = await captureSessionState(page);
    const localCart = options.includeLocalCart ? await inspectLocalCartStore(page, listingId) : undefined;

    stop();

    const report: BuyClickDiagnosticReport = {
      schemaVersion: 1,
      listingPath: redactBuyDiagnosticText(listingPath, 160),
      ...(listingId ? { listingId: redactBuyDiagnosticText(listingId, 80) } : {}),
      cartCountBefore: options.cartCountBefore,
      expectedCartCount: options.cartCountBefore + 1,
      buyClickedAtIso: new Date(options.buyClickedAtMs).toISOString(),
      outcomeAtIso: new Date(outcomeAtMs).toISOString(),
      outcome: options.outcome,
      button: buttonInspection,
      clickCapture,
      postMessages: {
        beforeClickCount: beforeClick.length,
        duringClickWindow,
        recentBeforeClick: beforeClick.slice(-20),
        authMessagesDuringWindow,
      },
      sessionState: {
        ...(sessionBeforeClick ? { beforeClick: sessionBeforeClick } : {}),
        afterOutcome: sessionAfterOutcome,
      },
      console: {
        total: consoleMessages.length,
        errorCount: consoleMessages.filter((m) => m.type === 'error').length,
        warningCount: consoleMessages.filter((m) => m.type === 'warning').length,
        pageErrorCount: pageErrors.length,
        messages: [...consoleMessages],
        pageErrors: [...pageErrors],
      },
      ...(localCart ? { localCart } : {}),
    };

    try {
      report.artifactPath = writeBuyClickDiagnosticArtifact(report);
    } catch (error) {
      console.warn(
        `Buy click diagnostics artifact skipped: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }

    const summary = formatBuyClickDiagnosticSummary(report);
    return { report, summary };
  };

  return {
    inspectAndArmBeforeClick,
    finalize,
    stop,
  };
}

export type PageConsoleArtifactRecorder = {
  save: (directory: string, filename?: string) => void;
  stop: () => void;
};

/**
 * Captures all console messages and pageerror events across the page and its
 * embed frames for the lifetime of a browser session and writes a redacted JSON
 * artifact when save() is called.
 */
export function attachPageConsoleRecorder(page: Page): PageConsoleArtifactRecorder {
  const messages: CapturedConsoleEntry[] = [];
  const pageErrors: CapturedPageError[] = [];

  const onConsole = (message: ConsoleMessage): void => {
    try {
      const locationUrl = message.location()?.url || undefined;
      if (messages.length >= MAX_CONSOLE_ENTRIES * 2) messages.shift();
      messages.push({
        atIso: new Date().toISOString(),
        atMs: Date.now(),
        frame: classifyConsoleFrame(locationUrl),
        type: message.type(),
        text: redactBuyDiagnosticText(message.text(), 480),
        ...(locationUrl ? { location: redactBuyDiagnosticText(locationUrl, 160) } : {}),
      });
    } catch {
      // Diagnostic recorder must never throw.
    }
  };

  const onPageError = (error: Error): void => {
    try {
      if (pageErrors.length >= MAX_PAGE_ERRORS) pageErrors.shift();
      pageErrors.push({
        atIso: new Date().toISOString(),
        atMs: Date.now(),
        name: redactBuyDiagnosticText(error.name || 'Error', 64),
        message: redactBuyDiagnosticText(error.message || String(error), 480),
        ...(error.stack ? { stack: redactBuyDiagnosticText(error.stack, 600) } : {}),
      });
    } catch {
      // Diagnostic recorder must never throw.
    }
  };

  page.on('console', onConsole);
  page.on('pageerror', onPageError);

  return {
    save: (directory: string, filename = 'console-and-pageerrors.json') => {
      fs.mkdirSync(directory, { recursive: true });
      const payload = {
        capturedAtIso: new Date().toISOString(),
        totalConsoleMessages: messages.length,
        totalPageErrors: pageErrors.length,
        messages,
        pageErrors,
      };
      fs.writeFileSync(path.join(directory, filename), `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    },
    stop: () => {
      page.off('console', onConsole);
      page.off('pageerror', onPageError);
    },
  };
}
