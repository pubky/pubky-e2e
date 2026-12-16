import fs from 'node:fs';
import path from 'node:path';
import { redact } from './env';

export type ElementDescriptor = {
  tag: string;
  id?: string;
  testId?: string;
  role?: string;
  classes?: string[];
};

export type BuyButtonInspection = {
  inspectedAtIso: string;
  disabled: boolean;
  ariaDisabled: string | null;
  ariaBusy: string | null;
  hasReactProps: boolean;
  reactPropsKey?: string;
  hasReactOnClick: boolean;
  reactDisabled: boolean | null;
  boundingBox: { x: number; y: number; width: number; height: number } | null;
  center: { x: number; y: number } | null;
  elementAtCenter: ElementDescriptor | null;
  hitSelfOrDescendant: boolean;
  covered: boolean;
  parentElementAtCenter?: ElementDescriptor | null;
  parentHitIframe?: boolean;
  error?: string;
};

export type ClickCaptureEvent = {
  atIso: string;
  atMs: number;
  isTrusted: boolean;
  defaultPrevented: boolean;
  target: ElementDescriptor | null;
};

export type ClickCaptureResult = {
  armed: boolean;
  reached: boolean;
  count: number;
  firstAtIso?: string;
  events: ClickCaptureEvent[];
  error?: string;
};

export type PostMessageRecord = {
  atIso: string;
  atMs: number;
  frameRole: 'parent' | 'shop-embed' | 'subframe';
  direction: 'embed->parent' | 'parent->embed' | 'self' | 'other->parent' | 'other->embed';
  origin: string;
  fromShopEmbed?: boolean;
  dataType: string;
  keys: string[];
  fields: Record<string, string | number | boolean | null>;
  stringPreview?: string;
  isAuthRelated: boolean;
};

export type CookiePresence = {
  name: string;
  domain: string;
  path: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
  hasValue: boolean;
  valueLength: number;
  expired: boolean;
};

export type StorageKeyPresence = {
  key: string;
  valueLength: number;
};

export type SessionStateSnapshot = {
  capturedAtIso: string;
  cookies: CookiePresence[];
  authCookieNames: string[];
  embedLocalStorageKeys: StorageKeyPresence[];
  embedSessionStorageKeys: StorageKeyPresence[];
  parentLocalStorageKeys: StorageKeyPresence[];
  parentSessionStorageKeys: StorageKeyPresence[];
  authStorageKeys: string[];
  error?: string;
};

export type CapturedConsoleEntry = {
  atIso: string;
  atMs: number;
  frame: 'parent' | 'shop-embed' | 'other';
  type: string;
  text: string;
  location?: string;
};

export type CapturedPageError = {
  atIso: string;
  atMs: number;
  name: string;
  message: string;
  stack?: string;
};

export type LocalCartStoreRecordSummary = {
  key: string;
  matchesListing: boolean;
  quantity?: number;
  fields: string[];
};

export type LocalCartIndexedDbStore = {
  dbName: string;
  dbVersion: number;
  storeName: string;
  recordCount: number;
  matchedRecords: number;
  sampleRecords: LocalCartStoreRecordSummary[];
};

export type LocalCartLocalStorageEntry = {
  key: string;
  valueLength: number;
  itemCount?: number;
  matchesListing: boolean;
};

export type LocalCartInspection = {
  inspectedAtIso: string;
  listingId?: string;
  itemWritten: boolean;
  totalItems: number;
  indexedDbDatabases: string[];
  indexedDbStores: LocalCartIndexedDbStore[];
  localStorageEntries: LocalCartLocalStorageEntry[];
  error?: string;
};

export type BuyClickDiagnosticReport = {
  schemaVersion: 1;
  listingPath: string;
  listingId?: string;
  cartCountBefore: number;
  expectedCartCount: number;
  buyClickedAtIso: string;
  outcomeAtIso: string;
  outcome: 'cart-badge' | 'approval-dialog' | 'timeout' | 'error';
  button: BuyButtonInspection;
  clickCapture: ClickCaptureResult;
  postMessages: {
    beforeClickCount: number;
    duringClickWindow: PostMessageRecord[];
    recentBeforeClick: PostMessageRecord[];
    authMessagesDuringWindow: PostMessageRecord[];
  };
  sessionState: {
    beforeClick?: SessionStateSnapshot;
    afterOutcome?: SessionStateSnapshot;
  };
  console: {
    total: number;
    errorCount: number;
    warningCount: number;
    pageErrorCount: number;
    messages: CapturedConsoleEntry[];
    pageErrors: CapturedPageError[];
  };
  localCart?: LocalCartInspection;
  artifactPath?: string;
};

const AUTH_RELATED_PATTERN =
  /auth|sign[-_]?in|sign[-_]?out|session|login|restore|approv|pubky|bridge|handshake|ready|purchase|require[-_]?auth/i;

const COOKIE_OR_STORAGE_AUTH_PATTERN =
  /session|auth|market|shop|pubky|paykit|user|profile|sign|token|cart|commerce|sid/i;

const SENSITIVE_KV_PATTERN =
  /(\b(?:secret|token|auth|password|pass|seed|mnemonic|cookie|signature|macaroon|private_?key|api_?key)\s*[=:]\s*)([^\s,;'"&}\]]+)/gi;

const PUBKY_PREFIXED_KEY = /\bpubky([0-9a-z]{8})[0-9a-z]{44}\b/g;
const BARE_PUBKY_KEY = /(?<![0-9a-zA-Z])([0-9a-z]{8})[0-9a-z]{44}(?![0-9a-zA-Z])/g;
const LIGHTNING_INVOICE = /\b(?:lnbc|lntb|lnbcrt)[0-9a-z]{20,}\b/gi;
const LONG_OPAQUE_TOKEN = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/=_-]{64,}(?![A-Za-z0-9+/=_-])/g;

/**
 * Redacts secrets, auth links, invoices, and long opaque tokens, while shortening
 * 52-char Pubky pubkeys to 8-char prefixes so logs remain correlatable without
 * leaking full keys or sensitive payloads.
 */
export function redactBuyDiagnosticText(raw: string, maxChars = 480): string {
  const cleaned = redact(raw)
    .replace(/pubkyauth:\/\/\S+/gi, '[REDACTED:pubkyauth]')
    .replace(/\b(Basic|Bearer)\s+\S+/gi, '$1 [REDACTED]')
    .replace(SENSITIVE_KV_PATTERN, '$1[REDACTED]')
    .replace(LIGHTNING_INVOICE, '[REDACTED:invoice]')
    .replace(PUBKY_PREFIXED_KEY, 'pubky$1…')
    .replace(BARE_PUBKY_KEY, '$1…')
    .replace(LONG_OPAQUE_TOKEN, '[REDACTED:token]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars - 1)}…` : cleaned;
}

/** Extracts the listing identifier from a marketplace listing path (ignoring 52-char seller pubkeys). */
export function extractListingIdFromPath(listingPath: string): string | undefined {
  const withoutQuery = listingPath.split('?')[0]?.split('#')[0] ?? '';
  const segments = withoutQuery
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) return undefined;
  const last = segments[segments.length - 1];
  if (!last || /^(?:pubky)?[0-9a-z]{52}$/.test(last)) return undefined;
  if (/^(?:shop|marketplace|listing|listings)$/i.test(last)) return undefined;
  return last;
}

export function isAuthRelatedPostMessage(record: {
  keys: string[];
  fields: Record<string, string | number | boolean | null>;
  stringPreview?: string;
}): boolean {
  if (record.keys.some((key) => AUTH_RELATED_PATTERN.test(key))) return true;
  for (const value of Object.values(record.fields)) {
    if (typeof value === 'string' && AUTH_RELATED_PATTERN.test(value)) return true;
  }
  if (record.stringPreview && AUTH_RELATED_PATTERN.test(record.stringPreview)) return true;
  return false;
}

export function isAuthCookieOrStorageKey(name: string): boolean {
  return COOKIE_OR_STORAGE_AUTH_PATTERN.test(name);
}

export function classifyConsoleFrame(locationUrl: string | undefined): 'parent' | 'shop-embed' | 'other' {
  if (!locationUrl) return 'other';
  if (/\/shop-embed(?:\/|$|\?)/i.test(locationUrl)) return 'shop-embed';
  if (/^https?:\/\/[^/]*pubky\.app(?:\/|$)/i.test(locationUrl)) return 'parent';
  return 'other';
}

export function describeElementCompact(desc: ElementDescriptor | null | undefined): string {
  if (!desc) return 'none';
  let out = desc.tag || 'el';
  if (desc.testId) out += `[data-testid=${desc.testId}]`;
  else if (desc.id) out += `#${desc.id}`;
  else if (desc.role) out += `[role=${desc.role}]`;
  return out;
}

function formatPostMessageTag(msg: PostMessageRecord): string {
  const label =
    (typeof msg.fields.type === 'string' && msg.fields.type) ||
    (typeof msg.fields.action === 'string' && msg.fields.action) ||
    (typeof msg.fields.event === 'string' && msg.fields.event) ||
    (typeof msg.fields.method === 'string' && msg.fields.method) ||
    (typeof msg.fields.kind === 'string' && msg.fields.kind) ||
    (msg.keys.length > 0 ? msg.keys.slice(0, 3).join(',') : msg.dataType);
  return `${msg.direction}:${redactBuyDiagnosticText(label, 40)}`;
}

/**
 * Produces a compact single-line summary of diagnostics 1-5 suitable for inclusion
 * directly inside the thrown Buy failure error message.
 */
export function formatBuyClickDiagnosticSummary(report: BuyClickDiagnosticReport): string {
  const b = report.button;
  const btnPart = b.error
    ? `1:btn(err=${redactBuyDiagnosticText(b.error, 60)})`
    : `1:btn(disabled=${b.disabled},ariaDisabled=${b.ariaDisabled ?? 'null'},ariaBusy=${b.ariaBusy ?? 'null'},reactOnClick=${b.hasReactOnClick},covered=${b.covered},hit=${describeElementCompact(b.elementAtCenter)}${b.parentHitIframe === false ? `,parentCoveredBy=${describeElementCompact(b.parentElementAtCenter)}` : ''})`;

  const c = report.clickCapture;
  const capturePart = c.error
    ? `2:clickCapture(err=${redactBuyDiagnosticText(c.error, 60)})`
    : `2:clickCapture(reached=${c.reached},count=${c.count}${c.firstAtIso ? `,at=${c.firstAtIso}` : ''})`;

  const pmWin = report.postMessages.duringClickWindow;
  const pmAuth = report.postMessages.authMessagesDuringWindow;
  const pmTags = pmAuth.slice(0, 3).map(formatPostMessageTag);
  const sess = report.sessionState.afterOutcome ?? report.sessionState.beforeClick;
  const sessPart = sess
    ? `cookies=${sess.cookies.length}(auth=${sess.authCookieNames.length}:${sess.authCookieNames.slice(0, 4).join(',') || 'none'}),storageAuthKeys=${sess.authStorageKeys.length}`
    : 'session=unavailable';
  const bridgePart = `3:bridge(pmWindow=${pmWin.length},pmAuth=${pmAuth.length}${pmTags.length > 0 ? `[${pmTags.join(';')}]` : ''},pmBefore=${report.postMessages.beforeClickCount},${sessPart})`;

  const cons = report.console;
  const consolePart = `4:console(total=${cons.total},errors=${cons.errorCount},warns=${cons.warningCount},pageErrors=${cons.pageErrorCount})`;

  let cartPart = '5:localCart(not-inspected)';
  if (report.localCart) {
    const lc = report.localCart;
    if (lc.error) {
      cartPart = `5:localCart(err=${redactBuyDiagnosticText(lc.error, 60)})`;
    } else {
      const storeSummary = lc.indexedDbStores
        .slice(0, 3)
        .map((store) => `${store.dbName}:${store.storeName}(${store.recordCount})`)
        .join(',');
      cartPart = `5:localCart(itemWritten=${lc.itemWritten},totalItems=${lc.totalItems},idbDbs=${lc.indexedDbDatabases.length}${storeSummary ? `[${storeSummary}]` : ''},lsMatches=${lc.localStorageEntries.filter((e) => e.matchesListing).length})`;
    }
  }

  const parts = [btnPart, capturePart, bridgePart, consolePart, cartPart];
  if (report.artifactPath) {
    parts.push(`artifact=${report.artifactPath}`);
  }
  return parts.join(' ');
}

/** Writes the redacted Buy-click diagnostics JSON artifact and returns its repo-relative path. */
export function writeBuyClickDiagnosticArtifact(
  report: BuyClickDiagnosticReport,
  directory = path.resolve('artifacts', 'diagnostics'),
): string {
  fs.mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `buy-click-${stamp}.json`;
  const fullPath = path.join(directory, filename);
  const relPath = path.relative(process.cwd(), fullPath).replace(/\\/g, '/');
  const payload: BuyClickDiagnosticReport = {
    ...report,
    artifactPath: relPath,
  };
  fs.writeFileSync(fullPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return relPath;
}
