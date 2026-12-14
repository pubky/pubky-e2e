import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  detectBitkitPaymentError,
  findPaymentRequestPayId,
  newestActivityRow,
  paymentSliderReadyInXml,
} from '../../src/lib/bitkit-xml';
import {
  formatPaykitLatencyMarkdown,
  recordPaykitStage,
  resetPaykitLatencyForTest,
  setPaykitPath,
  startPaykitLatency,
  writePaykitLatencyReport,
} from '../../src/lib/paykit-latency';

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

  it('detects Bitkit payment error screens and ignores normal screens', () => {
    const okXml = '<hierarchy><android.view.View resource-id="PaymentRequestsBell" /></hierarchy>';
    assert.equal(detectBitkitPaymentError(okXml), undefined);

    const errIdXml =
      '<hierarchy><android.view.View resource-id="SendError"><android.widget.TextView text="Broadcast rejected" /></android.view.View></hierarchy>';
    assert.equal(detectBitkitPaymentError(errIdXml), 'SendError: Broadcast rejected');

    const errTextXml = '<hierarchy><android.widget.TextView text="Insufficient funds for fee" /></hierarchy>';
    assert.equal(detectBitkitPaymentError(errTextXml), 'Insufficient funds for fee');
  });

  it('requires SendConfirmToggleDetails on PaymentRequestConfirm before slider is ready', () => {
    const loadingXml =
      '<hierarchy><android.view.View resource-id="PaymentRequestConfirm"><android.view.View resource-id="GRAB" enabled="true" /></android.view.View></hierarchy>';
    assert.equal(paymentSliderReadyInXml(loadingXml), false);

    const readyXml =
      '<hierarchy><android.view.View resource-id="PaymentRequestConfirm"><android.view.View resource-id="SendConfirmToggleDetails" /><android.view.View resource-id="GRAB" enabled="true" /></android.view.View></hierarchy>';
    assert.equal(paymentSliderReadyInXml(readyXml), true);

    const genericSendXml = '<hierarchy><android.view.View resource-id="GRAB" enabled="true" /></hierarchy>';
    assert.equal(paymentSliderReadyInXml(genericSendXml), true);
  });
});

describe('paykit-latency', () => {
  it('records stages, path, and writes paykit-latency.json with markdown summary', () => {
    resetPaykitLatencyForTest();
    const origin = 1_700_000_000_000;
    startPaykitLatency(origin);
    setPaykitPath('bell');
    recordPaykitStage('payment request received', origin, origin + 42_000, 'PaymentRequestsBell visible');
    recordPaykitStage('SendConfirmation shown', origin + 42_000, origin + 95_000, 'path=bell');

    const tmpFile = path.join(os.tmpdir(), `paykit-latency-test-${process.pid}.json`);
    try {
      const report = writePaykitLatencyReport(tmpFile);
      assert.ok(report);
      assert.equal(report.path, 'bell');
      assert.equal(report.stages.length, 3);
      assert.equal(report.stages[1].durationMs, 42_000);
      assert.equal(report.stages[2].sinceOrderPlacedMs, 95_000);
      assert.ok(fs.existsSync(tmpFile));
      const md = formatPaykitLatencyMarkdown(report);
      assert.ok(md.includes('## Paykit payment latency'));
      assert.ok(md.includes('| payment request received | 42.0s | 42.0s | bell |'));
    } finally {
      fs.rmSync(tmpFile, { force: true });
      resetPaykitLatencyForTest();
    }
  });
});
