export type ActivityRowSummary = {
  found: boolean;
  pending: boolean;
  outgoing: boolean;
  label: string;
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

/**
 * Parses the complete ActivityShort-0 element subtree without truncation.
 * The home often sits on widgets, so older rows are not in the tree.
 */
export function newestActivityRow(xml: string): ActivityRowSummary {
  const start = xml.indexOf('resource-id="ActivityShort-0"');
  if (start < 0) return { found: false, pending: false, outgoing: false, label: '' };
  const subtree = extractElementSubtree(xml, start);
  const texts = extractTextNodes(subtree);
  const label = texts.join(' ').replace(/\s+/g, ' ').trim();
  const pending = /confirms in/i.test(label);
  const outgoing = /\bsent\b/i.test(label) || /(?:^|\s)-\s*\d/.test(label);
  return { found: true, pending, outgoing, label };
}

/**
 * Picks the PaymentRequestPay-<uuid> resource-id matching expectedSats (and Pubky Shop when multiple rows exist).
 * Falls back to the first PaymentRequestPay-<uuid> if only one row is present.
 */
export function findPaymentRequestPayId(xml: string, expectedSats?: number): string | undefined {
  const rowPattern = /resource-id="PaymentRequestRow-([^"]+)"/g;
  const candidates: Array<{ payId: string; text: string; matchesAmount: boolean; matchesShop: boolean }> = [];
  let match: RegExpExecArray | null;
  while ((match = rowPattern.exec(xml)) !== null) {
    const uuid = match[1];
    const subtree = extractElementSubtree(xml, match.index);
    const payId = `PaymentRequestPay-${uuid}`;
    if (!subtree.includes(`resource-id="${payId}"`)) continue;
    const text = extractTextNodes(subtree).join(' ');
    const compactNumbers = text.replace(/(?<=\d)[\s,]+(?=\d)/g, '');
    const amountPattern = expectedSats !== undefined ? new RegExp(`(?:^|\\D)${expectedSats}(?:\\D|$)`) : undefined;
    const matchesAmount = amountPattern ? amountPattern.test(compactNumbers) : false;
    const matchesShop = /pubky shop/i.test(text);
    candidates.push({ payId, text, matchesAmount, matchesShop });
  }
  const exact = candidates.find((candidate) => candidate.matchesAmount && candidate.matchesShop);
  if (exact) return exact.payId;
  const byAmount = candidates.find((candidate) => candidate.matchesAmount);
  if (byAmount) return byAmount.payId;
  const byShop = candidates.find((candidate) => candidate.matchesShop);
  if (byShop) return byShop.payId;
  if (candidates.length > 0) return candidates[0].payId;
  const rawPay = /resource-id="(PaymentRequestPay-[^"]+)"/.exec(xml);
  return rawPay?.[1];
}

const PAYMENT_ERROR_IDS = ['SendError', 'SendErrorScreen', 'TransactionFailed', 'PaymentFailed'];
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
 * True when the Bitkit swipe-to-pay slider is genuinely ready for a single drag.
 * On PaymentRequestConfirm, Compose exposes GRAB with enabled="true" while the thumb
 * still shows a loading spinner; SendConfirmToggleDetails ("Show Details") renders
 * only once loading finishes and the thumb switches to the swipe arrow.
 */
export function paymentSliderReadyInXml(xml: string): boolean {
  const hasGrab = xml.includes('resource-id="GRAB"') || xml.includes('content-desc="GRAB"');
  if (!hasGrab) return false;
  const onPaymentRequestConfirm =
    xml.includes('resource-id="PaymentRequestConfirm"') || xml.includes('content-desc="PaymentRequestConfirm"');
  if (onPaymentRequestConfirm) {
    return (
      xml.includes('resource-id="SendConfirmToggleDetails"') ||
      xml.includes('content-desc="SendConfirmToggleDetails"')
    );
  }
  return true;
}
