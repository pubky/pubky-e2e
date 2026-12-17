import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { Locator, Page } from 'playwright-core';
import { buildListingTitle, normalisePubky } from '../../src/lib/marketplace';
import {
  formatPaykitLatencyMarkdown,
  markPaykitPassed,
  resetPaykitLatency,
  startPaykitLatency,
  writePaykitLatencyReport,
} from '../../src/lib/paykit-latency';
import { matchesOrderStatusLabels, orderShowsPaid } from '../../src/web/pages/checkout';
import { classifyDeliveryKeyCardState, ensureSellerDeliveryKey } from '../../src/web/pages/shop';

afterEach(() => {
  resetPaykitLatency();
});

describe('classifyDeliveryKeyCardState', () => {
  const base = {
    loadFailed: false,
    hasFingerprint: false,
    canCreate: false,
    canPublish: false,
    canRotate: false,
    publishedElsewhere: false,
  };

  it('identifies already-configured keys on this device', () => {
    assert.equal(
      classifyDeliveryKeyCardState({ ...base, hasFingerprint: true, canRotate: true }),
      'already-configured',
    );
  });

  it('identifies a local key that still needs publishing', () => {
    assert.equal(
      classifyDeliveryKeyCardState({ ...base, hasFingerprint: true, canPublish: true, canRotate: true }),
      'needs-publish',
    );
  });

  it('identifies first-time key creation when no key exists anywhere', () => {
    assert.equal(classifyDeliveryKeyCardState({ ...base, canCreate: true }), 'needs-create-first-time');
  });

  it('identifies replacing a key published on another device', () => {
    assert.equal(
      classifyDeliveryKeyCardState({ ...base, canCreate: true, publishedElsewhere: true }),
      'needs-create-replace-remote',
    );
  });

  it('prioritises explicit load failure over other controls', () => {
    assert.equal(
      classifyDeliveryKeyCardState({ ...base, loadFailed: true, canCreate: true }),
      'load-failed',
    );
  });

  it('returns unknown while status is still loading', () => {
    assert.equal(classifyDeliveryKeyCardState(base), 'unknown');
  });
});

describe('ensureSellerDeliveryKey idempotency and redaction', () => {
  function fakeShippingSettingsPage(initial: {
    hasFingerprint: boolean;
    canCreate: boolean;
    canPublish: boolean;
    canRotate: boolean;
    loadFailed?: boolean;
    publishedElsewhere?: boolean;
  }): { page: Page; clicks: string[] } {
    const state = { ...initial, dialogOpen: false };
    const clicks: string[] = [];

    const makeControl = (
      name: string,
      isVisible: () => boolean,
      isEnabled: () => boolean = () => true,
      onClick?: () => void,
      text = '',
    ): Locator => {
      const control = {
        waitFor: async ({ state: waitState }: { state?: string } = {}) => {
          if (waitState === 'hidden') {
            if (isVisible()) throw new Error(`${name} stayed visible`);
            return;
          }
          if (!isVisible()) throw new Error(`${name} was not visible`);
        },
        isVisible: async () => isVisible(),
        isEnabled: async () => isEnabled(),
        innerText: async () => text,
        click: async () => {
          clicks.push(name);
          onClick?.();
        },
        first: () => control,
        or: () => control,
        getByTestId: (id: string) => {
          if (id === 'dialog-title') {
            return makeControl(
              'dialog:title',
              () => state.dialogOpen,
              () => true,
              undefined,
              'Create your delivery key?',
            );
          }
          return makeControl(id, () => false);
        },
        getByRole: (_role: string, opts?: { name?: RegExp }) => {
          if (opts?.name?.test('Create key')) {
            return makeControl(
              'dialog:create-key',
              () => state.dialogOpen,
              () => true,
              () => {
                state.dialogOpen = false;
                state.hasFingerprint = true;
                state.canCreate = false;
                state.canPublish = false;
                state.canRotate = true;
              },
            );
          }
          return makeControl('unknown', () => false);
        },
      };
      return control as unknown as Locator;
    };

    const frame = {
      getByTestId: (id: string) => {
        if (id === 'marketplace-section-nav') return makeControl('nav', () => true);
        if (id === 'delivery-key-fingerprint') return makeControl('fingerprint', () => state.hasFingerprint);
        return makeControl(id, () => false);
      },
      getByRole: (role: string, opts?: { name?: RegExp; level?: number }) => {
        if (role === 'main') return makeControl('main', () => true);
        if (role === 'heading') return makeControl('heading', () => true);
        if (role === 'dialog') return makeControl('dialog', () => state.dialogOpen);
        if (role === 'button' && opts?.name?.test('Create delivery key')) {
          return makeControl(
            'create-delivery-key',
            () => state.canCreate,
            () => state.canCreate,
            () => {
              state.dialogOpen = true;
            },
          );
        }
        if (role === 'button' && opts?.name?.test('Publish key')) {
          return makeControl(
            'publish-key',
            () => state.canPublish,
            () => state.canPublish,
            () => {
              state.canPublish = false;
              state.canRotate = true;
            },
          );
        }
        if (role === 'button' && opts?.name?.test('Rotate key')) {
          return makeControl('rotate-key', () => state.canRotate, () => state.canRotate);
        }
        return makeControl(`role:${role}`, () => false);
      },
      getByText: (pattern: RegExp) => {
        if (pattern.test('Could not read your delivery key status')) {
          return makeControl('load-error', () => Boolean(state.loadFailed));
        }
        if (pattern.test('A delivery key is published for your pubky, but this device does not hold it')) {
          return makeControl('remote-notice', () => Boolean(state.publishedElsewhere));
        }
        return makeControl('text', () => false);
      },
    };

    const page = {
      goto: async () => undefined,
      locator: () => makeControl('iframe', () => true),
      frameLocator: () => frame,
      waitForTimeout: async () => undefined,
    } as unknown as Page;

    return { page, clicks };
  }

  it('skips key creation idempotently when already configured on this device', async () => {
    const { page, clicks } = fakeShippingSettingsPage({
      hasFingerprint: true,
      canCreate: false,
      canPublish: false,
      canRotate: true,
    });
    const outcome = await ensureSellerDeliveryKey(page, 'https://staging.pubky.app');
    assert.equal(outcome, 'already-configured');
    assert.deepEqual(clicks, []);
  });

  it('creates and publishes a key on first-time setup', async () => {
    const { page, clicks } = fakeShippingSettingsPage({
      hasFingerprint: false,
      canCreate: true,
      canPublish: false,
      canRotate: false,
    });
    const outcome = await ensureSellerDeliveryKey(page, 'https://staging.pubky.app');
    assert.equal(outcome, 'created');
    assert.deepEqual(clicks, ['create-delivery-key', 'dialog:create-key']);
  });

  it('creates a key for this device when an older key was published elsewhere', async () => {
    const { page, clicks } = fakeShippingSettingsPage({
      hasFingerprint: false,
      canCreate: true,
      canPublish: false,
      canRotate: false,
      publishedElsewhere: true,
    });
    const outcome = await ensureSellerDeliveryKey(page, 'https://staging.pubky.app');
    assert.equal(outcome, 'replaced-for-device');
    assert.deepEqual(clicks, ['create-delivery-key', 'dialog:create-key']);
  });

  it('fails fast when delivery key status fails to load', async () => {
    const { page } = fakeShippingSettingsPage({
      hasFingerprint: false,
      canCreate: false,
      canPublish: false,
      canRotate: false,
      loadFailed: true,
    });
    await assert.rejects(
      () => ensureSellerDeliveryKey(page, 'https://staging.pubky.app'),
      /delivery key status failed to load/i,
    );
  });
});

describe('matchesOrderStatusLabels', () => {
  it('accepts genuine paid badges and rejects unpaid/negated badges', () => {
    assert.equal(matchesOrderStatusLabels('Paid', 'paid'), true);
    assert.equal(matchesOrderStatusLabels('Seller confirmed payment', 'paid'), true);
    assert.equal(matchesOrderStatusLabels('Confirmed on-chain', 'paid'), true);
    assert.equal(matchesOrderStatusLabels('Shipped Waiting on buyer', 'paid'), true);
    assert.equal(matchesOrderStatusLabels('Delivered', 'paid'), true);
    assert.equal(matchesOrderStatusLabels('Completed', 'paid'), true);

    assert.equal(matchesOrderStatusLabels('Awaiting payment', 'paid'), false);
    assert.equal(matchesOrderStatusLabels('Pending payment', 'paid'), false);
    assert.equal(matchesOrderStatusLabels('Payment seen', 'paid'), false);
    assert.equal(matchesOrderStatusLabels('Under manual review', 'paid'), false);
    assert.equal(matchesOrderStatusLabels('Cancelled', 'paid'), false);
    assert.equal(matchesOrderStatusLabels('Not paid', 'paid'), false);
    assert.equal(matchesOrderStatusLabels('', 'paid'), false);
  });

  it('matches shipped and delivered/completed states fail-closed', () => {
    assert.equal(matchesOrderStatusLabels('Shipped', 'shipped'), true);
    assert.equal(matchesOrderStatusLabels('Shipped Waiting on buyer', 'shipped'), true);
    assert.equal(matchesOrderStatusLabels('Paid', 'shipped'), false);
    assert.equal(matchesOrderStatusLabels('Not shipped', 'shipped'), false);
    assert.equal(matchesOrderStatusLabels('Cancelled', 'shipped'), false);

    assert.equal(matchesOrderStatusLabels('Delivered', 'delivered'), true);
    assert.equal(matchesOrderStatusLabels('Completed', 'delivered'), true);
    assert.equal(matchesOrderStatusLabels('Shipped', 'delivered'), false);
    assert.equal(matchesOrderStatusLabels('Not delivered', 'delivered'), false);
    assert.equal(matchesOrderStatusLabels('Cancelled', 'delivered'), false);
  });
});

describe('orderShowsPaid with marketplace-order-status-labels', () => {
  function fakeOrdersPage(title: string, labelsText: string): Page {
    const emptyLocator = {
      count: async () => 0,
      isVisible: async () => false,
      first: () => emptyLocator,
    } as unknown as Locator;

    const labelsLocator = {
      count: async () => 1,
      innerText: async () => labelsText,
    } as unknown as Locator;

    const cardLocator = {
      count: async () => 1,
      innerText: async () => `${title} ${labelsText}`,
      locator: (selector: string) => {
        if (selector.includes('marketplace-order-status-labels')) return labelsLocator;
        return emptyLocator;
      },
    } as unknown as Locator;

    const frame = {
      getByRole: () => emptyLocator,
      locator: (selector: string) => {
        if (selector.includes('scroll-mt-24')) {
          return { filter: () => cardLocator };
        }
        return { filter: () => emptyLocator };
      },
      getByText: () => emptyLocator,
    };

    return {
      url: () => 'https://staging.pubky.app/shop/marketplace/orders',
      frames: () => [],
      frameLocator: () => frame,
      waitForTimeout: async () => undefined,
    } as unknown as Page;
  }

  it('recognises a paid physical order card via marketplace-order-status-labels', async () => {
    const page = fakeOrdersPage('Heinz Baked Beans Print e2e-42-physical', 'Paid Confirmed on-chain');
    const paid = await orderShowsPaid(page, 'https://staging.pubky.app', 'Heinz Baked Beans Print e2e-42-physical', 50);
    assert.equal(paid, true);
  });

  it('does not treat an awaiting-payment physical order card as paid', async () => {
    const page = fakeOrdersPage('Heinz Baked Beans Print e2e-42-physical', 'Awaiting payment');
    const paid = await orderShowsPaid(page, 'https://staging.pubky.app', 'Heinz Baked Beans Print e2e-42-physical', 50);
    assert.equal(paid, false);
  });
});

describe('marketplace shared helpers and fixture integrity', () => {
  it('builds distinct titles for digital and physical runs within marketplace limits', () => {
    const digital = buildListingTitle('digital', '99999');
    const physical = buildListingTitle('physical', '99999');
    assert.notEqual(digital, physical);
    assert.ok(digital.length <= 80);
    assert.ok(physical.length <= 80);
    assert.equal(normalisePubky('abc123'), 'pubkyabc123');
    assert.equal(normalisePubky('pubkyabc123'), 'pubkyabc123');
  });

  it('isolates paykit latency reports across specs via resetPaykitLatency', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pubky-e2e-latency-'));
    try {
      const digitalFile = path.join(tmpDir, 'digital.json');
      const physicalFile = path.join(tmpDir, 'physical.json');

      resetPaykitLatency('marketplace-sell-buy-bitkit');
      startPaykitLatency(1_000);
      markPaykitPassed();
      const first = writePaykitLatencyReport(digitalFile);
      assert.equal(first?.spec, 'marketplace-sell-buy-bitkit');

      resetPaykitLatency('marketplace-physical-bitkit');
      assert.equal(writePaykitLatencyReport(physicalFile), undefined);

      startPaykitLatency(2_000);
      markPaykitPassed();
      const second = writePaykitLatencyReport(physicalFile);
      assert.ok(second);
      assert.equal(second.spec, 'marketplace-physical-bitkit');
      const md = formatPaykitLatencyMarkdown(second);
      assert.ok(md.includes('## Paykit payment latency (marketplace-physical-bitkit)'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ships an optimised JPEG fixture for the Heinz Baked Beans physical listing', () => {
    const fixturePath = path.resolve(__dirname, '..', 'fixtures', 'heinz-baked-beans.jpg');
    assert.ok(fs.existsSync(fixturePath), 'test/fixtures/heinz-baked-beans.jpg must exist');
    const bytes = fs.readFileSync(fixturePath);
    assert.equal(bytes[0], 0xff);
    assert.equal(bytes[1], 0xd8);
    assert.ok(bytes.byteLength > 10_000 && bytes.byteLength < 500_000, `Unexpected fixture size: ${bytes.byteLength}`);
  });
});
