import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  detectBitcoinAvailabilityFlip,
  extractSellerLogcatEvents,
  formatSellerReadinessCompactTimeline,
  formatSellerReadinessMarkdownSummary,
  parsePaymentConfigUrl,
  pickSafePaymentConfigHeaders,
  redactDiagnosticText,
  shortenPubkyPrefix,
  writeSellerReadinessTimelineArtifact,
  type SellerReadinessTimelineReport,
} from '../../src/lib/seller-readiness-diagnostics';
import { formatPaymentConfigLogLine, redactPaymentConfigBody } from '../../src/web/payment-config-log';

describe('seller readiness diagnostics pure helpers', () => {
  const sellerPubky = 'pubkyzaq1st6e9876543210abcdefghijklmnopqrstuvwxyz01234567';
  const barePubky = 'zaq1st6e9876543210abcdefghijklmnopqrstuvwxyz01234567';

  it('shortens 52-char pubkeys to 8-char prefixes and scrubs secrets, auth links, and tokens', () => {
    assert.equal(shortenPubkyPrefix(sellerPubky), 'zaq1st6e…');
    assert.equal(shortenPubkyPrefix(barePubky), 'zaq1st6e…');

    const redacted = redactDiagnosticText(
      `seller=${sellerPubky} bare=${barePubky} Authorization: Bearer supersecret pubkyauth://signin?secret=abc token=xyz123`,
    );
    assert.ok(redacted.includes('pubkyzaq1st6e…'));
    assert.ok(redacted.includes('zaq1st6e…'));
    assert.ok(!redacted.includes('9876543210abcdefghijklmnopqrstuvwxyz01234567'));
    assert.ok(!redacted.includes('supersecret'));
    assert.ok(!redacted.includes('pubkyauth://signin'));
    assert.ok(!redacted.includes('xyz123'));
  });

  it('parses /me vs public payment-config URLs', () => {
    assert.deepEqual(
      parsePaymentConfigUrl(`https://marketplace-service.staging.pubky.app/v0/sellers/${barePubky}/payment-config`),
      { kind: 'public', sellerPrefix: 'zaq1st6e…' },
    );
    assert.deepEqual(
      parsePaymentConfigUrl('https://staging.pubky.app/shop-embed/api/marketplace/v0/sellers/me/payment-config', sellerPubky),
      { kind: 'me', sellerPrefix: 'zaq1st6e…' },
    );
    assert.deepEqual(
      parsePaymentConfigUrl('https://marketplace-service.staging.pubky.app/v0/sellers/me/payment-config'),
      { kind: 'me', sellerPrefix: 'me' },
    );
  });

  it('keeps only allowlisted non-sensitive cache/tracing headers and drops auth/cookie headers', () => {
    const safe = pickSafePaymentConfigHeaders({
      Date: 'Thu, 17 Dec 2026 12:00:00 GMT',
      'Cache-Control': 'public, max-age=15, stale-while-revalidate=60',
      Age: '4',
      'X-Request-Id': 'req-12345',
      'CF-Cache-Status': 'HIT',
      'Set-Cookie': 'session=secret-cookie-value',
      Authorization: 'Bearer secret-bearer',
      'X-Custom-Token': 'secret-token',
    });

    assert.deepEqual(safe, {
      date: 'Thu, 17 Dec 2026 12:00:00 GMT',
      'cache-control': 'public, max-age=15, stale-while-revalidate=60',
      age: '4',
      'x-request-id': 'req-12345',
      'cf-cache-status': 'HIT',
    });
  });

  it('formats payment-config STEP log lines with method, path kind, 8-char prefix, safe fields, and headers', () => {
    const line = formatPaymentConfigLogLine({
      scope: 'buyer',
      method: 'GET',
      startedAtIso: '2026-12-16T12:50:36.000Z',
      durationMs: 210,
      status: 200,
      body: { bitcoin_available: false, paykit_available: false, error: 'paykit_unavailable', secret_token: 'do-not-log' },
      pathKind: 'public',
      sellerPrefix: 'zaq1st6e…',
      headers: { age: '12', 'x-request-id': 'req-abc' },
    });
    assert.ok(line.includes('[public seller=zaq1st6e…]'));
    assert.ok(line.includes('"bitcoin_available":false'));
    assert.ok(line.includes('"error":"paykit_unavailable"'));
    assert.ok(line.includes('headers={age:12, x-request-id:req-abc}'));
    assert.ok(!line.includes('do-not-log'));

    const body = redactPaymentConfigBody({
      payment_config: { bitcoin_enabled: true, bitcoin_setup: 'ready', api_key: 'secret' },
    });
    assert.equal(body['payment_config.bitcoin_enabled'], true);
    assert.equal(body['payment_config.bitcoin_setup'], 'ready');
    assert.equal(body['payment_config.api_key'], undefined);
  });

  it('extracts seller logcat events while filtering LDK background noise and recording timestamp span', () => {
    const sample = [
      '12-16 12:44:51.777 3579 3616 W APP : waitForRestoreIfNeeded timeout, proceeding anyway',
      '12-16 12:44:55.000 3579 3742 V LDK : TRACE [lightning_background_processor:1261] Calling OnionMessageHandler timer_tick_occurred',
      '12-16 12:44:59.936 3579 3620 I APP : [KeepContactPaymentsOnUseCase.kt:80] Turning public payments on for the current profile',
      '12-16 12:45:25.531 3579 3618 W APP : Failed to turn public payments on [WalletBackupRestorePendingError]',
      '12-16 12:46:10.000 1000 1001 I ActivityTaskManager: ResumedActivity to.bitkit.dev/.MainActivity',
      `12-16 12:46:12.000 3579 3620 I APP : Turning private payments on for ${sellerPubky}`,
    ].join('\n');

    const extracted = extractSellerLogcatEvents(sample);
    assert.equal(extracted.totalLines, 6);
    assert.equal(extracted.firstTimestamp, '12-16 12:44:51.777');
    assert.equal(extracted.lastTimestamp, '12-16 12:46:12.000');
    assert.equal(extracted.turningPublicPaymentsLines.length, 2);
    assert.equal(extracted.turningPrivatePaymentsLines.length, 1);
    assert.equal(extracted.restorePendingLines.length, 2);
    assert.equal(extracted.paykitLifecycleLines.length, 1);
    assert.ok(extracted.paykitLifecycleLines[0].includes('ResumedActivity'));
    assert.ok(extracted.turningPrivatePaymentsLines[0].includes('pubkyzaq1st6e…'));
    assert.ok(!extracted.turningPrivatePaymentsLines[0].includes('9876543210abcdefghijklmnopqrstuvwxyz01234567'));
  });

  it('detects the exact window where bitcoin_available flips from true to false and formats timelines', () => {
    const report: SellerReadinessTimelineReport = {
      schemaVersion: 2,
      sellerPrefix: 'zaq1st6e…',
      createdAtIso: '2026-12-16T12:46:00.000Z',
      updatedAtIso: '2026-12-16T12:50:40.000Z',
      observations: [
        {
          atIso: '2026-12-16T12:46:10.000Z',
          scope: 'seller',
          method: 'GET',
          kind: 'me',
          sellerPrefix: 'zaq1st6e…',
          status: 200,
          durationMs: 320,
          fields: { 'payment_config.bitcoin_enabled': true, 'payment_config.bitcoin_setup': 'ready' },
          headers: { 'x-request-id': 'req-me-1' },
        },
      ],
      checkpoints: [
        {
          point: 'after-listing-published',
          atIso: '2026-12-16T12:47:00.000Z',
          sellerPrefix: 'zaq1st6e…',
          publicConfig: {
            status: 200,
            durationMs: 120,
            fields: { bitcoin_available: true, paykit_available: true },
            headers: { age: '0', 'cache-control': 'public, max-age=15' },
          },
        },
        {
          point: 'before-buyer-reinstall',
          atIso: '2026-12-16T12:47:20.000Z',
          sellerPrefix: 'zaq1st6e…',
          publicConfig: {
            status: 200,
            durationMs: 110,
            fields: { bitcoin_available: true, paykit_available: true },
            headers: { age: '20' },
          },
        },
        {
          point: 'after-buyer-reinstall',
          atIso: '2026-12-16T12:49:20.000Z',
          sellerPrefix: 'zaq1st6e…',
          publicConfig: {
            status: 200,
            durationMs: 140,
            fields: { bitcoin_available: false, paykit_available: false },
            headers: { age: '0', 'x-request-id': 'req-flip' },
          },
        },
      ],
      sellerPreReinstallLogcat: {
        capturedAtIso: '2026-12-16T12:47:15.000Z',
        totalLines: 1200,
        artifactPath: 'artifacts/diagnostics/seller-pre-reinstall.logcat.txt',
        bitkitPid: '3504',
        firstTimestamp: '12-16 12:44:50.000',
        lastTimestamp: '12-16 12:47:14.900',
        turningPublicPaymentsLines: ['Turning public payments on'],
        turningPrivatePaymentsLines: [],
        restorePendingLines: [],
        paykitLifecycleLines: ['ResumedActivity to.bitkit.dev'],
      },
    };

    const flip = detectBitcoinAvailabilityFlip(report);
    assert.equal(flip.flipped, true);
    assert.equal(flip.lastTrueSource, 'cp:before-buyer-reinstall');
    assert.equal(flip.firstFalseSource, 'cp:after-buyer-reinstall');
    assert.equal(flip.elapsedSeconds, 120);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seller-timeline-test-'));
    try {
      const rel = writeSellerReadinessTimelineArtifact(report, tmpDir);
      report.artifactPath = rel;
      const compact = formatSellerReadinessCompactTimeline(report);
      assert.ok(compact.includes('FLIP(cp:before-buyer-reinstall@12:47:20Z=true -> cp:after-buyer-reinstall@12:49:20Z=false, +120s)'));
      assert.ok(compact.includes('lastMe@12:46:10Z(HTTP 200,en=true,setup=ready)'));
      assert.ok(compact.includes('after-buyer-reinstall@12:49:20Z[HTTP 200,btc=false,paykit=false,age=0,x-request-id=req-flip]'));

      const md = formatSellerReadinessMarkdownSummary(report);
      assert.ok(md.includes('**Availability flip detected**'));
      assert.ok(md.includes('| passive (seller GET) | 12:46:10Z | /me | 200 | true | ready |'));
      assert.ok(md.includes('| checkpoint: after-buyer-reinstall | 12:49:20Z | public | 200 | false | false |'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
