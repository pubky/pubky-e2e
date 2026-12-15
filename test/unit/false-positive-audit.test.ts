import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { FrameLocator, Locator, Page } from 'playwright-core';
import { clockSeconds } from '../../scripts/check-video-sync';
import {
  detectBitkitPaymentError,
  findPaymentRequestPayId,
  newestActivityRow,
  paymentSliderReadyInXml,
  verifyPaymentConfirmInXml,
} from '../../src/lib/bitkit-xml';
import {
  markPaykitPassed,
  recordPaykitStage,
  resetPaykitLatencyForTest,
  startPaykitLatency,
  writePaykitLatencyReport,
} from '../../src/lib/paykit-latency';
import {
  APPROVAL_DIALOG_SELECTOR,
  isApprovalDialogVisibleInFrame,
  orderShowsPaid,
  outcomeAfterBuy,
  revealDigitalDeliveryText,
} from '../../src/web/pages/checkout';
import {
  bitcoinReceivingStatus,
  enableShopReceiving,
  isBitcoinConnected,
  listingPublishBlock,
} from '../../src/web/pages/shop';

type FakeNode = {
  testId?: string;
  role?: string;
  name?: string;
  className?: string;
  text: string;
  visible?: boolean;
  children?: FakeNode[];
  onClick?: () => void;
};

function matchesText(haystack: string, matcher: string | RegExp): boolean {
  return typeof matcher === 'string' ? haystack.includes(matcher) : matcher.test(haystack);
}

function collectNodes(root: FakeNode): FakeNode[] {
  const result: FakeNode[] = [root];
  for (const child of root.children ?? []) {
    result.push(...collectNodes(child));
  }
  return result;
}

function fullText(node: FakeNode): string {
  const parts = [node.text, ...(node.children ?? []).map(fullText)].filter((part) => part.length > 0);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function makeLocator(resolve: () => FakeNode[]): Locator {
  const api = {
    first: () => makeLocator(() => resolve().slice(0, 1)),
    count: async () => resolve().length,
    isVisible: async () => {
      const target = resolve()[0];
      return Boolean(target && target.visible !== false);
    },
    innerText: async () => {
      const target = resolve()[0];
      if (!target) throw new Error('Element not found');
      return fullText(target);
    },
    click: async () => {
      const target = resolve()[0];
      if (!target) throw new Error('Element not found');
      target.onClick?.();
    },
    waitFor: async () => {
      const target = resolve()[0];
      if (!target || target.visible === false) throw new Error('Timed out waiting for element');
    },
    filter: (options: { hasText?: string | RegExp }) =>
      makeLocator(() =>
        resolve().filter((node) => (options.hasText ? matchesText(fullText(node), options.hasText) : true)),
      ),
    or: (other: Locator) =>
      makeLocator(() => {
        const own = resolve();
        if (own.length > 0) return own;
        const otherResolve = (other as unknown as { __resolve: () => FakeNode[] }).__resolve;
        return otherResolve();
      }),
    getByTestId: (id: string) =>
      makeLocator(() =>
        resolve().flatMap((node) => collectNodes(node).filter((child) => child.testId === id)),
      ),
    getByRole: (role: string, options?: { name?: string | RegExp }) =>
      makeLocator(() =>
        resolve().flatMap((node) =>
          collectNodes(node).filter(
            (child) =>
              child.role === role &&
              (!options?.name || matchesText(child.name ?? fullText(child), options.name)),
          ),
        ),
      ),
    getByText: (text: string | RegExp) =>
      makeLocator(() =>
        resolve().flatMap((node) => collectNodes(node).filter((child) => matchesText(fullText(child), text))),
      ),
    locator: (selector: string) =>
      makeLocator(() =>
        resolve().flatMap((node) => matchSelector(collectNodes(node), selector)),
      ),
    __resolve: resolve,
  };
  return api as unknown as Locator;
}

function matchSelector(nodes: FakeNode[], selector: string): FakeNode[] {
  const testIdMatch = /^\[data-testid="([^"]+)"\]$/.exec(selector);
  if (testIdMatch) {
    return nodes.filter((node) => node.testId === testIdMatch[1]);
  }
  const classContains = /^\[class\*="([^"]+)"\]$/.exec(selector);
  if (classContains) {
    return nodes.filter((node) => (node.className ?? '').includes(classContains[1]));
  }
  if (selector === 'body') return nodes.slice(0, 1);
  return [];
}

function makeFakeShopPage(root: FakeNode, url = 'https://staging.pubky.app/shop/marketplace/orders'): Page {
  const frame: FrameLocator = {
    locator: (selector: string) => makeLocator(() => matchSelector(collectNodes(root), selector)),
    getByTestId: (id: string) =>
      makeLocator(() => collectNodes(root).filter((node) => node.testId === id)),
    getByRole: (role: string, options?: { name?: string | RegExp }) =>
      makeLocator(() =>
        collectNodes(root).filter(
          (node) =>
            node.role === role &&
            (!options?.name || matchesText(node.name ?? fullText(node), options.name)),
        ),
      ),
    getByText: (text: string | RegExp) =>
      makeLocator(() => collectNodes(root).filter((node) => matchesText(fullText(node), text))),
  } as unknown as FrameLocator;

  return {
    url: () => url,
    frames: () => [],
    frameLocator: () => frame,
    waitForTimeout: async () => undefined,
  } as unknown as Page;
}

describe('false-positive audit: fail-closed regressions', () => {
  describe('bitkit-xml newestActivityRow (real CI XML shape)', () => {
    it('extracts satoshi amount and detects unchanged pre-payment snapshot rows', () => {
      const staleRowXml = [
        '<hierarchy>',
        '<android.view.View resource-id="ActivityShort-0" text="">',
        '<android.view.View resource-id="ActivityContactAvatar"><android.widget.TextView text="W" /></android.view.View>',
        '<android.widget.TextView text="Sent to Wallet2" />',
        '<android.widget.TextView text="December 14, 11:20 PM" />',
        '<android.widget.TextView text="-" />',
        '<android.widget.TextView text="1 641" />',
        '</android.view.View>',
        '</hierarchy>',
      ].join('');

      const baseline = newestActivityRow(staleRowXml);
      const after = newestActivityRow(staleRowXml);
      assert.equal(after.amountSats, 1641);
      assert.equal(after.label === baseline.label, true);
    });

    it('rejects a confirmed incoming deposit because outgoing is false', () => {
      const incomingDepositXml = [
        '<hierarchy>',
        '<android.view.View resource-id="ActivityShort-0" text="">',
        '<android.widget.TextView text="Received" />',
        '<android.widget.TextView text="12:05 AM" />',
        '<android.widget.TextView text="+" />',
        '<android.widget.TextView text="50 000" />',
        '</android.view.View>',
        '</hierarchy>',
      ].join('');

      const row = newestActivityRow(incomingDepositXml);
      assert.equal(row.outgoing, false);
      assert.equal(row.found && row.outgoing && !row.pending, false);
    });

    it('marks alternate Pending / Failed wording as pending (not confirmed)', () => {
      const alternatePendingXml = [
        '<hierarchy>',
        '<android.view.View resource-id="ActivityShort-0" text="">',
        '<android.widget.TextView text="Sent to Wallet2" />',
        '<android.widget.TextView text="Pending confirmation" />',
        '<android.widget.TextView text="-" />',
        '<android.widget.TextView text="1 641" />',
        '</android.view.View>',
        '</hierarchy>',
      ].join('');

      const row = newestActivityRow(alternatePendingXml);
      assert.equal(row.found, true);
      assert.equal(row.pending, true);
    });
  });

  describe('bitkit-xml findPaymentRequestPayId', () => {
    it('returns undefined when only a stale wrong-amount non-shop row exists', () => {
      const staleOnlyXml = [
        '<hierarchy>',
        '<android.view.View resource-id="PaymentRequestRow-stale-500">',
        '<android.widget.TextView text="Random contact" />',
        '<android.widget.TextView text="Coffee split" />',
        '<android.widget.TextView text="₿ 500" resource-id="MoneyPrimary" />',
        '<android.view.View resource-id="PaymentRequestPay-stale-500" />',
        '</android.view.View>',
        '</hierarchy>',
      ].join('');

      assert.equal(findPaymentRequestPayId(staleOnlyXml, 1500), undefined);
    });

    it('picks this run over a prior 1500-sat Pubky Shop row when orderIdPrefix is given', () => {
      const twoShopRowsXml = [
        '<hierarchy>',
        '<android.view.View resource-id="PaymentRequestRow-old-run-uuid">',
        '<android.widget.TextView text="Wallet2" />',
        '<android.widget.TextView text="Pubky Shop order aaaa1111" />',
        '<android.widget.TextView text="₿ 1 500" resource-id="MoneyPrimary" />',
        '<android.view.View resource-id="PaymentRequestPay-old-run-uuid" />',
        '</android.view.View>',
        '<android.view.View resource-id="PaymentRequestRow-this-run-uuid">',
        '<android.widget.TextView text="Wallet2" />',
        '<android.widget.TextView text="Pubky Shop order 2e0735cd" />',
        '<android.widget.TextView text="₿ 1 500" resource-id="MoneyPrimary" />',
        '<android.view.View resource-id="PaymentRequestPay-this-run-uuid" />',
        '</android.view.View>',
        '</hierarchy>',
      ].join('');

      assert.equal(
        findPaymentRequestPayId(twoShopRowsXml, 1500, { orderIdPrefix: '2e0735cd' }),
        'PaymentRequestPay-this-run-uuid',
      );
    });

    it('ignores digits in the order description and checks MoneyPrimary strictly', () => {
      const wrongAmountXml = [
        '<hierarchy>',
        '<android.view.View resource-id="PaymentRequestRow-wrong-amt">',
        '<android.widget.TextView text="Wallet2" />',
        '<android.widget.TextView text="Pubky Shop order 1500" />',
        '<android.widget.TextView text="₿ 9 999" resource-id="MoneyPrimary" />',
        '<android.view.View resource-id="PaymentRequestPay-wrong-amt" />',
        '</android.view.View>',
        '</hierarchy>',
      ].join('');

      assert.equal(findPaymentRequestPayId(wrongAmountXml, 1500), undefined);
    });
  });

  describe('bitkit-xml paymentSliderReadyInXml and detectBitkitPaymentError', () => {
    it('rejects loading state AND rejects wrong amount or wrong recipient on PaymentRequestConfirm', () => {
      const loadingXml =
        '<hierarchy><android.view.View resource-id="PaymentRequestConfirm"><android.view.View resource-id="GRAB" enabled="true" /></android.view.View></hierarchy>';
      assert.equal(paymentSliderReadyInXml(loadingXml, 1500), false);

      const wrongAmountConfirmXml = [
        '<hierarchy>',
        '<android.view.View resource-id="PaymentRequestConfirm">',
        '<android.view.View resource-id="ReviewAmount-primary"><android.widget.TextView text="999 999" resource-id="MoneyText" /></android.view.View>',
        '<android.widget.TextView text="Wrong order" resource-id="PaymentRequestFor" />',
        '<android.view.View resource-id="SendConfirmToggleDetails" />',
        '<android.view.View resource-id="GRAB" enabled="true" />',
        '</android.view.View>',
        '</hierarchy>',
      ].join('');
      assert.equal(paymentSliderReadyInXml(wrongAmountConfirmXml, 1500), false);
      assert.ok(verifyPaymentConfirmInXml(wrongAmountConfirmXml, 1500));
    });

    it('flags generic TryAgainButton error sheets via detectBitkitPaymentError', () => {
      const genericErrorXml = [
        '<hierarchy>',
        '<android.widget.TextView text="Something went wrong" />',
        '<android.view.View resource-id="TryAgainButton" />',
        '</hierarchy>',
      ].join('');

      assert.equal(detectBitkitPaymentError(genericErrorXml), 'TryAgainButton');
    });
  });

  describe('checkout orderShowsPaid and revealDigitalDeliveryText', () => {
    it('rejects a pending order containing negated status wording', async () => {
      const title = 'e2e-99999-shop';
      const page = makeFakeShopPage({
        text: '',
        children: [
          {
            className: 'rounded-lg scroll-mt-24',
            text: `${title} Status: Awaiting payment (not yet paid).`,
          },
        ],
      });

      const paid = await orderShowsPaid(page, 'https://staging.pubky.app', title, 50);
      assert.equal(paid, false);
    });

    it('rejects a pending order inside a shared scroll-mt-24 container that also holds an older Paid order', async () => {
      const title = 'e2e-99999-shop';
      const page = makeFakeShopPage({
        text: '',
        children: [
          {
            className: 'orders-list scroll-mt-24',
            text: '',
            children: [
              { testId: 'order-card', text: 'e2e-old-shop Status: Paid' },
              { testId: 'order-card', text: `${title} Status: Pending` },
            ],
          },
        ],
      });

      const paid = await orderShowsPaid(page, 'https://staging.pubky.app', title, 50);
      assert.equal(paid, false);
    });

    it('rejects when THIS order card fails to render order-digital-text (no frame fallback)', async () => {
      const title = 'e2e-99999-shop';
      const page = makeFakeShopPage({
        text: '',
        children: [
          {
            testId: 'order-card',
            text: 'e2e-old-shop',
            children: [
              { testId: 'order-digital-text', text: 'Delivered by pubky-e2e.' },
            ],
          },
          {
            testId: 'order-card',
            text: title,
            children: [
              { role: 'button', name: 'Reveal text', text: 'Reveal text', onClick: () => undefined },
            ],
          },
        ],
      });

      await assert.rejects(() => revealDigitalDeliveryText(page, title, 'Delivered by pubky-e2e.'));
    });
  });

  describe('shop bitcoinReceivingStatus, enableShopReceiving, and listingPublishBlock', () => {
    it('rejects Disconnected and Not connected instead of treating them as connected', async () => {
      for (const brokenLabel of ['Disconnected', 'Not connected']) {
        const page = makeFakeShopPage(
          {
            text: '',
            children: [
              { testId: 'payment-method-status-bitcoin', text: brokenLabel },
            ],
          },
          'https://staging.pubky.app/shop/marketplace/settings',
        );

        const status = await bitcoinReceivingStatus(page);
        assert.equal(isBitcoinConnected(status), false);
        await assert.rejects(() => enableShopReceiving(page));
      }
    });

    it('flags unrecognised payment method errors as blocked in listingPublishBlock', async () => {
      const page = makeFakeShopPage(
        {
          text: 'Payment method unavailable — unable to publish listings.',
        },
        'https://staging.pubky.app/shop/marketplace/sell',
      );

      const block = await listingPublishBlock(page);
      assert.equal(block, 'no-method');
    });

    it('scopes assertPublicListing price fallback to the h1 detail header (not whole frame)', () => {
      const sellerListingSource = fs.readFileSync(path.resolve('src', 'flows', 'seller-listing.ts'), 'utf8');
      assert.equal(sellerListingSource.includes("heading.locator('xpath=..')"), true);
      assert.equal(sellerListingSource.includes("frame.locator('p').filter({ hasText: pricePattern })"), false);
      assert.equal(sellerListingSource.includes("detailHeader.locator('p').filter({ hasText: pricePattern })"), true);
    });
  });

  describe('video sync OCR matchers and clock validation (verified against scripts/check-video-sync.ts)', () => {
    const syncSource = fs.readFileSync(path.resolve('scripts', 'check-video-sync.ts'), 'utf8');

    it('rejects Bitkit home screen text in payment-slider-visible matcher', () => {
      const match = /'payment-slider-visible':\s*(\/[^/]+\/[a-z]*)/.exec(syncSource);
      assert.ok(match, 'expected payment-slider-visible matcher in scripts/check-video-sync.ts');
      const regex = new RegExp(match[1].slice(1, match[1].lastIndexOf('/')), match[1].slice(match[1].lastIndexOf('/') + 1));

      const homeScreenOcr = 'Savings $ 0.00 Sent to Wallet2 Confirms in ±20m Send Receive';
      assert.equal(regex.test(homeScreenOcr), false);
      assert.equal(regex.test('Payment Request Show Details Swipe to pay'), true);
    });

    it('rejects unrelated Bitkit Profile/Drawer screens in authorize-visible matcher', () => {
      const match = /'authorize-visible':\s*(\/[^/]+\/[a-z]*)/.exec(syncSource);
      assert.ok(match, 'expected authorize-visible matcher in scripts/check-video-sync.ts');
      const regex = new RegExp(match[1].slice(1, match[1].lastIndexOf('/')), match[1].slice(match[1].lastIndexOf('/') + 1));

      const profileScreenOcr = 'Pubky Profile Wallet1 Edit Profile Copy';
      assert.equal(regex.test(profileScreenOcr), false);
      assert.equal(regex.test('Authorize staging.pubky.app'), true);
    });

    it('removes the +1s clock re-read completely', () => {
      assert.equal(syncSource.includes('at + 1'), false);
    });

    it('rejects impossible OCR timestamps like 99:88:77 in clockSeconds', () => {
      assert.equal(clockSeconds('99:88:77'), undefined);
      assert.equal(clockSeconds('24:00:00'), undefined);
      assert.equal(clockSeconds('23:59:59'), 23 * 3600 + 59 * 60 + 59);
    });
  });

  describe('paykit-latency default outcome on uncaught post-payment failure', () => {
    it('does not write outcome "passed" unless markPaykitPassed() was explicitly called', () => {
      resetPaykitLatencyForTest();
      const origin = 1_700_000_000_000;
      startPaykitLatency(origin);
      recordPaykitStage('payment sent', origin, origin + 12_000, 'path=auto-sheet');

      const tmpFile = path.join(os.tmpdir(), `paykit-latency-audit-${process.pid}.json`);
      try {
        const incomplete = writePaykitLatencyReport(tmpFile);
        assert.ok(incomplete);
        assert.notEqual(incomplete.outcome, 'passed');

        markPaykitPassed();
        const passed = writePaykitLatencyReport(tmpFile);
        assert.ok(passed);
        assert.equal(passed.outcome, 'passed');
      } finally {
        fs.rmSync(tmpFile, { force: true });
        resetPaykitLatencyForTest();
      }
    });
  });

  describe('outcomeAfterBuy approval dialog detection (no whole-body text match)', () => {
    it('does not treat a listing-page "Copy link" share button as an approval dialog', async () => {
      assert.ok(!APPROVAL_DIALOG_SELECTOR.includes('body'));
      const listingWithoutDialog = {
        locator: () => ({
          first: () => ({
            isVisible: async () => false,
          }),
        }),
        getByRole: () => ({
          getByRole: () => ({
            first: () => ({
              isVisible: async () => false,
            }),
          }),
        }),
      };
      assert.equal(await isApprovalDialogVisibleInFrame(listingWithoutDialog as never), false);

      const withEnablePurchasesDialog = {
        locator: () => ({
          first: () => ({
            isVisible: async () => false,
          }),
        }),
        getByRole: (role: string) => ({
          getByRole: (innerRole: string, opts?: { name?: RegExp }) => ({
            first: () => ({
              isVisible: async () =>
                role === 'dialog' && innerRole === 'heading' && Boolean(opts?.name?.test('Enable purchases')),
            }),
          }),
        }),
      };
      assert.equal(await isApprovalDialogVisibleInFrame(withEnablePurchasesDialog as never), true);
    });

    it('resolves outcomeAfterBuy promptly (<1s) even when an unrelated frame hangs forever', async () => {
      const never = () => new Promise<never>(() => undefined);
      const hangingFrame = {
        isDetached: () => false,
        url: () => 'https://staging.pubky.app/unrelated-frame',
        locator: () => ({
          innerText: never,
          first: () => ({ isVisible: never }),
          count: never,
        }),
        getByRole: () => ({
          getByRole: () => ({ first: () => ({ isVisible: never }) }),
        }),
      };

      const fakePage = {
        url: () => 'https://staging.pubky.app/shop/marketplace/listing/seller/1',
        frames: () => [hangingFrame],
        waitForTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
        frameLocator: () => ({
          getByTestId: (id: string) => ({
            filter: () => ({
              waitFor: async () => {
                if (id === 'marketplace-section-nav-cart-badge') {
                  await new Promise((resolve) => setTimeout(resolve, 40));
                  return;
                }
                return never();
              },
            }),
          }),
          locator: () => ({
            or: () => ({
              first: () => ({
                waitFor: never,
              }),
            }),
          }),
          getByRole: () => ({
            getByRole: () => ({}),
          }),
        }),
      };

      const started = Date.now();
      const result = await outcomeAfterBuy(fakePage as never, 0);
      const elapsedMs = Date.now() - started;

      assert.equal(result.approvalLink, undefined);
      assert.equal(typeof result.badgeSeenAtMs, 'number');
      assert.ok(elapsedMs < 1_000, `Expected outcomeAfterBuy to finish in <1000ms, took ${elapsedMs}ms`);
    });
  });
});
