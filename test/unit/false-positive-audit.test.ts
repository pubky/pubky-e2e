import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { FrameLocator, Locator, Page } from 'playwright-core';
import {
  detectBitkitPaymentError,
  findPaymentRequestPayId,
  newestActivityRow,
  paymentSliderReadyInXml,
} from '../../src/lib/bitkit-xml';
import {
  recordPaykitStage,
  resetPaykitLatencyForTest,
  startPaykitLatency,
  writePaykitLatencyReport,
} from '../../src/lib/paykit-latency';
import { orderShowsPaid, revealDigitalDeliveryText } from '../../src/web/pages/checkout';
import { bitcoinReceivingStatus, enableShopReceiving, listingPublishBlock } from '../../src/web/pages/shop';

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

describe('false-positive audit: mutation proofs', () => {
  describe('bitkit-xml newestActivityRow (real CI XML shape)', () => {
    it('proves a stale confirmed row from a prior run satisfies found && !pending', () => {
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

      const row = newestActivityRow(staleRowXml);
      // notePurchaseActivity() checks only `lastRow.found && !lastRow.pending` without verifying
      // this run's txid, pre-payment snapshot, or amount.
      assert.equal(row.found && !row.pending, true);
    });

    it('proves a confirmed incoming deposit passes found && !pending because outgoing is ignored', () => {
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
      assert.equal(row.found && !row.pending, true);
    });

    it('proves an unconfirmed or failed row without "Confirms in" is misclassified as confirmed', () => {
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
      assert.equal(row.pending, false);
    });
  });

  describe('bitkit-xml findPaymentRequestPayId', () => {
    it('proves a stale wrong-amount non-shop row is still returned when the expected request is absent', () => {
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

      assert.equal(findPaymentRequestPayId(staleOnlyXml, 1500), 'PaymentRequestPay-stale-500');
    });

    it('proves a prior run 1500-sat Pubky Shop request is chosen over this run when listed first', () => {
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

      assert.equal(findPaymentRequestPayId(twoShopRowsXml, 1500), 'PaymentRequestPay-old-run-uuid');
    });

    it('proves amount matching can falsely match digits in the order description instead of MoneyPrimary', () => {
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

      assert.equal(findPaymentRequestPayId(wrongAmountXml, 1500), 'PaymentRequestPay-wrong-amt');
    });
  });

  describe('bitkit-xml paymentSliderReadyInXml and detectBitkitPaymentError', () => {
    it('proves paymentSliderReadyInXml rejects loading state but ignores wrong amount and recipient', () => {
      const loadingXml =
        '<hierarchy><android.view.View resource-id="PaymentRequestConfirm"><android.view.View resource-id="GRAB" enabled="true" /></android.view.View></hierarchy>';
      assert.equal(paymentSliderReadyInXml(loadingXml), false);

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
      assert.equal(paymentSliderReadyInXml(wrongAmountConfirmXml), true);
    });

    it('proves generic TryAgainButton error sheets are not flagged by detectBitkitPaymentError', () => {
      const genericErrorXml = [
        '<hierarchy>',
        '<android.widget.TextView text="Something went wrong" />',
        '<android.view.View resource-id="TryAgainButton" />',
        '</hierarchy>',
      ].join('');

      assert.equal(detectBitkitPaymentError(genericErrorXml), undefined);
    });
  });

  describe('checkout orderShowsPaid and revealDigitalDeliveryText', () => {
    it('proves orderShowsPaid falsely passes on a pending order containing negated status wording', async () => {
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
      assert.equal(paid, true);
    });

    it('proves orderShowsPaid falsely passes when a shared scroll-mt-24 container holds an older Paid order', async () => {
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
      assert.equal(paid, true);
    });

    it('proves revealDigitalDeliveryText falsely passes via frame fallback when THIS order fails to render delivery text', async () => {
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
              // Clicking Reveal text does nothing (broken delivery on THIS run's order).
              { role: 'button', name: 'Reveal text', text: 'Reveal text', onClick: () => undefined },
            ],
          },
        ],
      });

      await assert.doesNotReject(() => revealDigitalDeliveryText(page, title, 'Delivered by pubky-e2e.'));
    });
  });

  describe('shop bitcoinReceivingStatus, enableShopReceiving, and listingPublishBlock', () => {
    it('proves status.includes("connected") falsely treats Disconnected and Not connected as connected', async () => {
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
        assert.equal(status.includes('connected'), true);
        const result = await enableShopReceiving(page);
        assert.equal(result, 'already');
      }
    });

    it('proves listingPublishBlock returns undefined (ready) on an unrecognised payment error', async () => {
      const page = makeFakeShopPage(
        {
          text: 'Payment method unavailable — unable to publish listings.',
        },
        'https://staging.pubky.app/shop/marketplace/sell',
      );

      const block = await listingPublishBlock(page);
      assert.equal(block, undefined);
    });
  });

  describe('video sync OCR matchers and +1s clock re-read (verified against scripts/check-video-sync.ts)', () => {
    const syncSource = fs.readFileSync(path.resolve('scripts', 'check-video-sync.ts'), 'utf8');

    it('proves the payment-slider-visible regex matches Bitkit home screen text', () => {
      const match = /'payment-slider-visible':\s*(\/[^/]+\/[a-z]*)/.exec(syncSource);
      assert.ok(match, 'expected payment-slider-visible matcher in scripts/check-video-sync.ts');
      const regex = new RegExp(match[1].slice(1, match[1].lastIndexOf('/')), match[1].slice(match[1].lastIndexOf('/') + 1));

      const homeScreenOcr = 'Savings $ 0.00 Sent to Wallet2 Confirms in ±20m Send Receive';
      assert.equal(regex.test(homeScreenOcr), true);
    });

    it('proves the authorize-visible regex matches unrelated Bitkit Profile/Drawer screens containing "Pubky"', () => {
      const match = /'authorize-visible':\s*(\/[^/]+\/[a-z]*)/.exec(syncSource);
      assert.ok(match, 'expected authorize-visible matcher in scripts/check-video-sync.ts');
      const regex = new RegExp(match[1].slice(1, match[1].lastIndexOf('/')), match[1].slice(match[1].lastIndexOf('/') + 1));

      const profileScreenOcr = 'Pubky Profile Wallet1 Edit Profile Copy';
      assert.equal(regex.test(profileScreenOcr), true);
    });

    it('proves the +1s clock re-read overwrites a genuine 5s desync right before a cut boundary', () => {
      assert.ok(syncSource.includes('if (delta > 1 && at + 1 < duration)'));
      // Simulated clocks: genuine 5s desync at t=148.9s, then aligned at t=149.9s after a cut/segment switch.
      const leftAt = 8 * 60 + 10;
      const rightAt = 8 * 60 + 15;
      const leftAtPlus1 = 8 * 60 + 16;
      const rightAtPlus1 = 8 * 60 + 16;

      let delta = Math.abs(leftAt - rightAt);
      if (delta > 1) {
        const retryDelta = Math.abs(leftAtPlus1 - rightAtPlus1);
        if (retryDelta <= 1) delta = retryDelta;
      }
      assert.equal(delta, 0);
    });

    it('proves clockSeconds regex accepts impossible OCR timestamps like 99:88:77', () => {
      assert.ok(syncSource.includes('/(\\d{1,2}):(\\d{2}):(\\d{2})/'));
      const match = /(\d{1,2}):(\d{2}):(\d{2})/.exec('99:88:77');
      assert.ok(match);
      const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
      assert.equal(Number.isFinite(seconds), true);
    });
  });

  describe('paykit-latency default outcome on uncaught post-payment failure', () => {
    it('proves writePaykitLatencyReport writes outcome "passed" when a later step fails without markPaykitFailure', () => {
      resetPaykitLatencyForTest();
      const origin = 1_700_000_000_000;
      startPaykitLatency(origin);
      recordPaykitStage('payment sent', origin, origin + 12_000, 'path=auto-sheet');

      const tmpFile = path.join(os.tmpdir(), `paykit-latency-audit-${process.pid}.json`);
      try {
        const report = writePaykitLatencyReport(tmpFile);
        assert.ok(report);
        assert.equal(report.outcome, 'passed');
      } finally {
        fs.rmSync(tmpFile, { force: true });
        resetPaykitLatencyForTest();
      }
    });
  });
});
