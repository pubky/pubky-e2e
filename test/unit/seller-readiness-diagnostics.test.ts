import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  extractSellerLogcatEvents,
  formatSellerReadinessCompactTimeline,
  formatSellerReadinessMarkdownSummary,
  parsePaymentConfigUrl,
  redactHomeserverEndpointPath,
  shortenPubkyPrefix,
  writeSellerReadinessTimelineArtifact,
  type SellerReadinessTimelineReport,
} from '../../src/lib/seller-readiness-diagnostics';
import { formatPaymentConfigLogLine } from '../../src/web/payment-config-log';

describe('seller readiness diagnostics pure helpers', () => {
  const sellerPubky = 'pubkyzaq1st6e9876543210abcdefghijklmnopqrstuvwxyz01234567';
  const barePubky = 'zaq1st6e9876543210abcdefghijklmnopqrstuvwxyz01234567';

  it('shortens 52-char pubkeys to 8-char prefixes and parses /me vs public payment-config URLs', () => {
    assert.equal(shortenPubkyPrefix(sellerPubky), 'zaq1st6e…');
    assert.equal(shortenPubkyPrefix(barePubky), 'zaq1st6e…');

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

  it('formats payment-config STEP log lines with path kind and 8-char seller prefix', () => {
    const line = formatPaymentConfigLogLine({
      scope: 'buyer',
      startedAtIso: '2026-12-16T12:50:36.000Z',
      durationMs: 210,
      status: 200,
      body: { bitcoin_available: false, paykit_available: false, secret_token: 'do-not-log' },
      pathKind: 'public',
      sellerPrefix: 'zaq1st6e…',
    });
    assert.ok(line.includes('[public seller=zaq1st6e…]'));
    assert.ok(line.includes('"bitcoin_available":false'));
    assert.ok(!line.includes('do-not-log'));
  });

  it('redacts homeserver endpoint paths containing 52-char pubkeys', () => {
    assert.equal(
      redactHomeserverEndpointPath(`pubky://${barePubky}/pub/paykit/v0/apps/bitkit/endpoints/btc-onchain`),
      '/pub/paykit/v0/apps/bitkit/endpoints/btc-onchain',
    );
    const withKey = redactHomeserverEndpointPath(`/pub/paykit/v0/apps/bitkit/endpoints/${barePubky}.json`);
    assert.ok(withKey.includes('zaq1st6e…'));
    assert.ok(!withKey.includes('9876543210abcdefghijklmnopqrstuvwxyz01234567'));
  });

  it('extracts public/private toggle, restore-pending, and foreground lifecycle lines from seller logcat', () => {
    const sample = [
      '12-16 12:44:51.777 3579 3616 W APP : waitForRestoreIfNeeded timeout, proceeding anyway',
      '12-16 12:44:59.936 3579 3620 I APP : [KeepContactPaymentsOnUseCase.kt:80] Turning public payments on for the current profile',
      '12-16 12:45:25.531 3579 3618 W APP : Failed to turn public payments on [WalletBackupRestorePendingError]',
      '12-16 12:46:10.000 1000 1001 I ActivityTaskManager: ResumedActivity to.bitkit.dev/.MainActivity',
      `12-16 12:46:12.000 3579 3620 I APP : Turning private payments on for ${sellerPubky}`,
    ].join('\n');

    const extracted = extractSellerLogcatEvents(sample);
    assert.equal(extracted.totalLines, 5);
    assert.equal(extracted.turningPublicPaymentsLines.length, 2);
    assert.equal(extracted.turningPrivatePaymentsLines.length, 1);
    assert.equal(extracted.restorePendingLines.length, 2);
    assert.equal(extracted.foregroundLifecycleLines.length, 1);
    assert.ok(extracted.turningPrivatePaymentsLines[0].includes('pubkyzaq1st6e…'));
    assert.ok(!extracted.turningPrivatePaymentsLines[0].includes('9876543210abcdefghijklmnopqrstuvwxyz01234567'));
  });

  it('formats compact timeline, markdown summary, and writes JSON artifact', () => {
    const report: SellerReadinessTimelineReport = {
      schemaVersion: 1,
      sellerPrefix: 'zaq1st6e…',
      createdAtIso: '2026-12-16T12:46:00.000Z',
      updatedAtIso: '2026-12-16T12:50:40.000Z',
      observations: [],
      checkpoints: [
        {
          point: 'after-listing-published',
          atIso: '2026-12-16T12:47:00.000Z',
          sellerPrefix: 'zaq1st6e…',
          publicConfig: { status: 200, durationMs: 120, fields: { bitcoin_available: true, paykit_available: true } },
          meConfig: {
            status: 200,
            durationMs: 140,
            fields: { 'payment_config.bitcoin_enabled': true, 'payment_config.bitcoin_setup': 'ready' },
            source: 'page.request',
          },
          homeserverEndpoints: {
            checkedAtIso: '2026-12-16T12:47:00.200Z',
            sellerPrefix: 'zaq1st6e…',
            directoryPath: '/pub/paykit/v0/apps/bitkit/endpoints/',
            listStatus: 200,
            listed: true,
            fileCount: 1,
            files: [
              {
                path: '/pub/paykit/v0/apps/bitkit/endpoints/lightning',
                exists: true,
                status: 200,
                lastModified: 'Wed, 16 Dec 2026 12:45:30 GMT',
              },
            ],
          },
        },
        {
          point: 'at-checkout-failure',
          atIso: '2026-12-16T12:50:36.000Z',
          sellerPrefix: 'zaq1st6e…',
          publicConfig: { status: 200, durationMs: 150, fields: { bitcoin_available: false, paykit_available: false } },
          meConfig: {
            status: 200,
            durationMs: 180,
            fields: { 'payment_config.bitcoin_enabled': true, 'payment_config.bitcoin_setup': 'needs_setup' },
            source: 'embed.fetch',
          },
          homeserverEndpoints: {
            checkedAtIso: '2026-12-16T12:50:36.300Z',
            sellerPrefix: 'zaq1st6e…',
            directoryPath: '/pub/paykit/v0/apps/bitkit/endpoints/',
            listStatus: 404,
            listed: false,
            fileCount: 0,
            files: [],
          },
        },
      ],
      sellerPreReinstallLogcat: {
        capturedAtIso: '2026-12-16T12:47:15.000Z',
        totalLines: 1200,
        artifactPath: 'artifacts/diagnostics/seller-pre-reinstall.logcat.txt',
        turningPublicPaymentsLines: ['Turning public payments on'],
        turningPrivatePaymentsLines: [],
        restorePendingLines: [],
        foregroundLifecycleLines: ['ResumedActivity to.bitkit.dev'],
      },
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seller-timeline-test-'));
    try {
      const rel = writeSellerReadinessTimelineArtifact(report, tmpDir);
      report.artifactPath = rel;
      const compact = formatSellerReadinessCompactTimeline(report);
      assert.ok(compact.includes('after-listing-published@12:47:00Z[pub(HTTP 200,btc=true,paykit=true) me(HTTP 200,en=true,setup=ready) hs(HTTP 200,files=1'));
      assert.ok(compact.includes('at-checkout-failure@12:50:36Z[pub(HTTP 200,btc=false,paykit=false) me(HTTP 200,en=true,setup=needs_setup) hs(HTTP 404,files=0)]'));
      assert.ok(compact.includes('preReinstallLogcat(lines=1200,pubToggle=1,fg=1'));

      const md = formatSellerReadinessMarkdownSummary(report);
      assert.ok(md.includes('### Seller payment-config & homeserver timeline (zaq1st6e…)'));
      assert.ok(md.includes('| after-listing-published | 12:47:00Z |'));
      assert.ok(md.includes('| at-checkout-failure | 12:50:36Z |'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
