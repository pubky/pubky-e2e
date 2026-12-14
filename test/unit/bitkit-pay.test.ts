import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findPaymentRequestPayId, newestActivityRow } from '../../src/lib/bitkit-xml';

describe('bitkit-xml', () => {
  it('reads Confirms in past 2400 chars when ActivityShort-1 is over 6500 chars away', () => {
    const padding = ' '.repeat(2_600);
    const tailPadding = ' '.repeat(4_500);
    const xml = [
      '<hierarchy>',
      '<android.view.View resource-id="ActivityShort-0" text="">',
      '<android.widget.TextView text="W" />',
      `${padding}<android.widget.TextView text="Sent to Wallet2" />`,
      '<android.widget.TextView text="Confirms in ±20m" />',
      '<android.widget.TextView text="-" />',
      '<android.widget.TextView text="1 641" />',
      `${tailPadding}</android.view.View>`,
      '<android.view.View resource-id="ActivityShort-1" text="">',
      '<android.widget.TextView text="Older confirmed row" />',
      '</android.view.View>',
      '</hierarchy>',
    ].join('');

    const row = newestActivityRow(xml);
    assert.equal(row.found, true);
    assert.equal(row.pending, true);
    assert.equal(row.outgoing, true);
    assert.ok(row.label.includes('Confirms in ±20m'));
    assert.ok(!row.label.includes('Older confirmed row'));
  });

  it('recognises a confirmed outgoing row', () => {
    const xml = [
      '<hierarchy>',
      '<android.view.View resource-id="ActivityShort-0" text="">',
      '<android.widget.TextView text="Sent to Wallet2" />',
      '<android.widget.TextView text="19:01" />',
      '<android.widget.TextView text="-" />',
      '<android.widget.TextView text="1 641" />',
      '</android.view.View>',
      '</hierarchy>',
    ].join('');

    const row = newestActivityRow(xml);
    assert.equal(row.found, true);
    assert.equal(row.pending, false);
    assert.equal(row.outgoing, true);
  });

  it('matches PaymentRequestPay-<uuid> deterministically by sats amount and Pubky Shop', () => {
    const xml = [
      '<hierarchy>',
      '<android.view.View resource-id="PaymentRequestRow-old-uuid">',
      '<android.widget.TextView text="Other contact" />',
      '<android.widget.TextView text="₿ 500" resource-id="MoneyPrimary" />',
      '<android.view.View resource-id="PaymentRequestPay-old-uuid" />',
      '</android.view.View>',
      '<android.view.View resource-id="PaymentRequestRow-shop-uuid">',
      '<android.widget.TextView text="Wallet2" />',
      '<android.widget.TextView text="Pubky Shop order d88c0502" />',
      '<android.widget.TextView text="₿ 1 500" resource-id="MoneyPrimary" />',
      '<android.view.View resource-id="PaymentRequestPay-shop-uuid" />',
      '</android.view.View>',
      '</hierarchy>',
    ].join('');

    assert.equal(findPaymentRequestPayId(xml, 1500), 'PaymentRequestPay-shop-uuid');
    assert.equal(findPaymentRequestPayId(xml, 500), 'PaymentRequestPay-old-uuid');
  });
});
