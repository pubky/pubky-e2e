export type ActivityRowSummary = {
  found: boolean;
  pending: boolean;
  failed: boolean;
  outgoing: boolean;
  label: string;
  amountSats?: number;
};

export type PaymentRequestMatchOptions = {
  orderIdPrefix?: string;
  ignoreRowIds?: ReadonlySet<string>;
};

/** Extracts the complete balanced XML element subtree containing the attribute at attrMatchIndex. */
export function extractElementSubtree(xml: string, attrMatchIndex: number): string {
  const openStart = xml.lastIndexOf('<', attrMatchIndex);
  if (openStart < 0) return xml.slice(attrMatchIndex);
  let depth = 0;
  const tagPattern = /<\/?[A-Za-z0-9_.:-]+(?:\s[^<>]*?)?\/?>/g;
  tagPattern.lastIndex = openStart;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(xml)) !== null) {
    const tag = match[0];
    if (tag.startsWith('</')) {
      depth -= 1;
    } else if (!tag.endsWith('/>')) {
      depth += 1;
    }
    if (depth === 0) {
      return xml.slice(openStart, tagPattern.lastIndex);
    }
  }
  return xml.slice(openStart);
}

function extractTextNodes(xmlFragment: string): string[] {
  return [...xmlFragment.matchAll(/\btext="([^"]+)"/g)]
    .map((match) => match[1].trim())
    .filter((text) => text.length > 0);
}

/** Parses a satoshi amount such as "₿ 1 500" or "1 641" into an integer, rejecting fiat/timestamps. */
export function parseSatsText(raw: string): number | undefined {
  const cleaned = raw
    .replace(/^[₿+\-\s\u00a0\u202f]+/, '')
    .replace(/[\s,\u00a0\u202f]+/g, '')
    .trim();
  if (!/^\d+$/.test(cleaned)) return undefined;
  const value = Number.parseInt(cleaned, 10);
  return Number.isSafeInteger(value) ? value : undefined;
}

function extractIdText(xml: string, resourceId: string): string | undefined {
  const idx = xml.indexOf(`resource-id="${resourceId}"`);
  if (idx < 0) return undefined;
  const subtree = extractElementSubtree(xml, idx);
  const texts = extractTextNodes(subtree);
  return texts.length > 0 ? texts.join(' ').replace(/\s+/g, ' ').trim() : undefined;
}

function extractMoneySats(xmlFragment: string, containerId?: string): number | undefined {
  const scope = containerId
    ? (() => {
        const idx = xmlFragment.indexOf(`resource-id="${containerId}"`);
        return idx >= 0 ? extractElementSubtree(xmlFragment, idx) : undefined;
      })()
    : xmlFragment;
  if (!scope) return undefined;

  for (const id of ['MoneyPrimary', 'MoneyText']) {
    const idx = scope.indexOf(`resource-id="${id}"`);
    if (idx < 0) continue;
    const node = extractElementSubtree(scope, idx);
    for (const text of extractTextNodes(node)) {
      const parsed = parseSatsText(text);
      if (parsed !== undefined) return parsed;
    }
  }
  for (const text of extractTextNodes(scope)) {
    const parsed = parseSatsText(text);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

/** True when xml contains a node with resource-id or content-desc equal to id that is displayed. */
export function xmlHasDisplayedId(xml: string, id: string): boolean {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagPattern = new RegExp(`<[^<>]+\\b(?:resource-id|content-desc)="${escaped}"[^<>]*>`, 'g');
  const hasDisplayedAttr = xml.includes('displayed="');
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(xml)) !== null) {
    const tag = match[0];
    if (/\bdisplayed="false"/.test(tag)) continue;
    if (hasDisplayedAttr && !/\bdisplayed="true"/.test(tag)) continue;
    return true;
  }
  return false;
}

/**
 * Parses the complete ActivityShort-0 element subtree without truncation.
 * The home often sits on widgets, so older rows are not in the tree.
 */
export function newestActivityRow(xml: string): ActivityRowSummary {
  const start = xml.indexOf('resource-id="ActivityShort-0"');
  if (start < 0) {
    return { found: false, pending: false, failed: false, outgoing: false, label: '' };
  }
  const subtree = extractElementSubtree(xml, start);
  const texts = extractTextNodes(subtree);
  const label = texts.join(' ').replace(/\s+/g, ' ').trim();
  const failed = /\b(failed|rejected|error)\b/i.test(label);
  const pending = /\b(confirms in|pending|unconfirmed|confirming)\b/i.test(label) || failed;
  const outgoing = /\bsent\b/i.test(label) || /(?:^|\s)-\s*\d/.test(label);
  let amountSats = extractMoneySats(subtree, 'MoneyPrimary') ?? extractMoneySats(subtree, 'MoneyText');
  if (amountSats === undefined) {
    for (let index = 0; index < texts.length; index += 1) {
      if (texts[index] === '-' || texts[index] === '+') {
        const next = texts[index + 1];
        if (next) {
          amountSats = parseSatsText(next);
          if (amountSats !== undefined) break;
        }
      }
    }
  }
  if (amountSats === undefined) {
    for (const text of texts) {
      const parsed = parseSatsText(text);
      if (parsed !== undefined) {
        amountSats = parsed;
        break;
      }
    }
  }
  return { found: true, pending, failed, outgoing, label, amountSats };
}

/** Lists all PaymentRequestRow-<uuid> UUIDs currently present in the pending requests XML. */
export function listPaymentRequestRowIds(xml: string): string[] {
  const ids: string[] = [];
  const rowPattern = /resource-id="PaymentRequestRow-([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = rowPattern.exec(xml)) !== null) {
    ids.push(match[1]);
  }
  return ids;
}

/**
 * Picks the PaymentRequestPay-<uuid> resource-id strictly matching Pubky Shop,
 * exact MoneyPrimary sats (when expectedSats is provided), and optional orderIdPrefix.
 * Returns undefined on miss with zero fallbacks.
 */
export function findPaymentRequestPayId(
  xml: string,
  expectedSats?: number,
  options?: PaymentRequestMatchOptions,
): string | undefined {
  const rowPattern = /resource-id="PaymentRequestRow-([^"]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = rowPattern.exec(xml)) !== null) {
    const uuid = match[1];
    if (options?.ignoreRowIds?.has(uuid)) continue;
    const subtree = extractElementSubtree(xml, match.index);
    const payId = `PaymentRequestPay-${uuid}`;
    if (!subtree.includes(`resource-id="${payId}"`)) continue;
    const text = extractTextNodes(subtree).join(' ');
    if (!/pubky shop/i.test(text)) continue;
    if (options?.orderIdPrefix && !text.toLowerCase().includes(options.orderIdPrefix.toLowerCase())) {
      continue;
    }
    if (expectedSats !== undefined) {
      const moneySats = extractMoneySats(subtree, 'MoneyPrimary');
      if (moneySats !== expectedSats) continue;
    }
    return payId;
  }
  return undefined;
}

const PAYMENT_ERROR_IDS = [
  'SendError',
  'SendErrorScreen',
  'TransactionFailed',
  'PaymentFailed',
  'TryAgainButton',
];
const PAYMENT_ERROR_TEXT =
  /\b(payment failed|transaction failed|failed to send|unable to send|insufficient funds|failed to broadcast|payment expired|request expired)\b/i;

/** Detects an explicit Bitkit payment/send error screen or alert so the test fails fast instead of waiting out a timeout. */
export function detectBitkitPaymentError(xml: string): string | undefined {
  for (const id of PAYMENT_ERROR_IDS) {
    const idx = xml.indexOf(`resource-id="${id}"`);
    if (idx >= 0) {
      const texts = extractTextNodes(extractElementSubtree(xml, idx)).slice(0, 4).join(' ');
      return texts ? `${id}: ${texts}` : id;
    }
  }
  const texts = extractTextNodes(xml);
  const matched = texts.find((text) => PAYMENT_ERROR_TEXT.test(text));
  return matched;
}

/**
 * Verifies ReviewAmount-primary and PaymentRequestFor on PaymentRequestConfirm
 * before sliding GRAB. Returns an error message on mismatch or undefined when valid.
 */
export function verifyPaymentConfirmInXml(
  xml: string,
  expectedSats: number,
  orderIdPrefix?: string,
): string | undefined {
  const onPaymentRequestConfirm =
    xmlHasDisplayedId(xml, 'PaymentRequestConfirm') || xml.includes('resource-id="PaymentRequestConfirm"');
  if (!onPaymentRequestConfirm) return undefined;

  const amountSats = extractMoneySats(xml, 'ReviewAmount-primary');
  if (amountSats !== expectedSats) {
    return `PaymentRequestConfirm ReviewAmount-primary was ${amountSats ?? 'unreadable'} sats, expected ${expectedSats} sats.`;
  }
  const requestFor = extractIdText(xml, 'PaymentRequestFor') ?? '';
  if (!/pubky shop/i.test(requestFor)) {
    return `PaymentRequestConfirm PaymentRequestFor was "${requestFor || 'missing'}", expected Pubky Shop.`;
  }
  if (orderIdPrefix && !requestFor.toLowerCase().includes(orderIdPrefix.toLowerCase())) {
    return `PaymentRequestConfirm PaymentRequestFor was "${requestFor}", expected order prefix "${orderIdPrefix}".`;
  }
  return undefined;
}

/**
 * Verifies SendSuccess is displayed and (when a primary MoneyText is rendered)
 * its amount is at least expectedSats.
 */
export function verifySendSuccessInXml(xml: string, expectedSats?: number): string | undefined {
  if (!xmlHasDisplayedId(xml, 'SendSuccess')) {
    return 'SendSuccess is not displayed.';
  }
  if (expectedSats === undefined) return undefined;
  const idx = xml.indexOf('resource-id="SendSuccess"');
  if (idx < 0) return undefined;
  const subtree = extractElementSubtree(xml, idx);
  const amountSats = extractMoneySats(subtree, 'MoneyPrimary') ?? extractMoneySats(subtree, 'MoneyText');
  if (amountSats !== undefined && amountSats < expectedSats) {
    return `SendSuccess displayed ${amountSats} sats, below expected ${expectedSats} sats.`;
  }
  return undefined;
}

/**
 * True when the Bitkit incoming payment preparing/confirm sheet is displayed
 * (either the initial disabled-slider PaymentRequestPreparing state or PaymentRequestConfirm).
 */
export function paymentPreparingSheetVisibleInXml(xml: string): boolean {
  return (
    xmlHasDisplayedId(xml, 'PaymentRequestPreparing') ||
    xmlHasDisplayedId(xml, 'PaymentRequestConfirm')
  );
}

/**
 * True when the Bitkit swipe-to-pay slider is genuinely ready for a single drag.
 * On PaymentRequestConfirm, Compose exposes GRAB with enabled="true" while the thumb
 * still shows a loading spinner; SendConfirmToggleDetails ("Show Details") renders
 * only once loading finishes and the thumb switches to the swipe arrow.
 * When expectedSats is provided, also checks ReviewAmount-primary and PaymentRequestFor.
 */
export function paymentSliderReadyInXml(
  xml: string,
  expectedSats?: number,
  orderIdPrefix?: string,
): boolean {
  const hasGrab = xmlHasDisplayedId(xml, 'GRAB');
  if (!hasGrab) return false;
  const onPaymentRequestConfirm = xmlHasDisplayedId(xml, 'PaymentRequestConfirm');
  if (onPaymentRequestConfirm) {
    if (!xmlHasDisplayedId(xml, 'SendConfirmToggleDetails')) return false;
    if (expectedSats !== undefined && verifyPaymentConfirmInXml(xml, expectedSats, orderIdPrefix)) {
      return false;
    }
    return true;
  }
  return true;
}
