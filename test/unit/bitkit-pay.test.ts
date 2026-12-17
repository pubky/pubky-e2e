import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  detectBitkitPaymentError,
  findPaymentRequestPayId,
  newestActivityRow,
  paymentPreparingSheetVisibleInXml,
  paymentSliderReadyInXml,
} from '../../src/lib/bitkit-xml';
import {
  formatPaykitFindingsMarkdown,
  formatPaykitLatencyMarkdown,
  noteAddToCartObservation,
  notePaykitBellVisible,
  notePaykitLogcatFindings,
  notePaykitPayTap,
  notePaykitPreparingSheetVisible,
  notePaykitSendSuccess,
  notePaykitSliderEnabled,
  recordPaykitStage,
  resetPaykitLatencyForTest,
  setPaykitPath,
  startPaykitLatency,
  writePaykitLatencyReport,
} from '../../src/lib/paykit-latency';
import {
  clearEmittedBitkitDiagnostics,
  filterFallbackLogcat,
  logBitkitDiagnosticLines,
  scrubBitkitLog,
} from '../../src/device/bitkit-log';
import {
  extractBitkitDiagnosticLines,
  filterPaykitLogcat,
  parseDurationMs,
  parseLogcatTimestampMs,
  parsePaykitLogcatFindings,
  redactBitkitDiagnosticLine,
  scrubPaykitLogcat,
} from '../../src/lib/paykit-logcat';
import { redactShopRequestPath } from '../../src/lib/paykit-trace';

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
    assert.equal(findPaymentRequestPayId(xml, 500), undefined);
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

  it('detects PaymentRequestPreparing and PaymentRequestConfirm separately from slider readiness', () => {
    const preparingXml =
      '<hierarchy><android.view.View resource-id="PaymentRequestPreparing" displayed="true" /></hierarchy>';
    assert.equal(paymentPreparingSheetVisibleInXml(preparingXml), true);
    assert.equal(paymentSliderReadyInXml(preparingXml), false);

    const confirmXml =
      '<hierarchy><android.view.View resource-id="PaymentRequestConfirm" displayed="true" /></hierarchy>';
    assert.equal(paymentPreparingSheetVisibleInXml(confirmXml), true);

    const homeXml = '<hierarchy><android.view.View resource-id="PaymentRequestsBell" displayed="true" /></hierarchy>';
    assert.equal(paymentPreparingSheetVisibleInXml(homeXml), false);
  });
});

describe('paykit-logcat', () => {
  it('redacts pubkeys, invoices, addresses, seeds, and tokens while preserving Kotlin method names', () => {
    const pubky = 'pubkyzaq1st6ezgsubtpmekrq4ju51nz4fph1mo94yr1uh1jmhbqdqppo';
    const raw = [
      `12-15 01:51:00.123 I AppViewModel: presentNextIncomingPaykitPaymentRequest blocked isPaymentRequestPresentationBlocked=true sender=${pubky}`,
      '12-15 01:51:01.000 I PaykitSdkService: invoice=lnbcrt1500n1pj9x7pp5qqqqqqqqqqqqqqqqqqqqqqqqq',
      '12-15 01:51:02.000 I PaykitSdkService: onchain bcrt1qw508d6qejxtdg4y5r3zarvary0c5xw7kygt080',
      '12-15 01:51:03.000 I PaykitSdkService: mnemonic=abandon ability able',
      '12-15 01:51:04.000 I PaykitSdkService: seed=abandon',
      '12-15 01:51:05.000 I PaykitSdkService: token=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/==',
    ].join('\n');

    const scrubbed = scrubPaykitLogcat(raw);
    assert.ok(scrubbed.includes('presentNextIncomingPaykitPaymentRequest'));
    assert.ok(scrubbed.includes('isPaymentRequestPresentationBlocked=true'));
    assert.ok(!scrubbed.includes(pubky));
    assert.ok(!scrubbed.includes('lnbcrt1500n1'));
    assert.ok(!scrubbed.includes('bcrt1qw508d6'));
    assert.ok(!scrubbed.includes('abandon ability able'));
    assert.ok(!scrubbed.includes('seed=abandon'));
    assert.ok(!scrubbed.includes('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'));
    assert.ok(scrubbed.includes('[REDACTED:PUBKEY]'));
    assert.ok(scrubbed.includes('[REDACTED:INVOICE]'));
    assert.ok(scrubbed.includes('[REDACTED:ADDRESS]'));
    assert.ok(scrubbed.includes('[REDACTED:SEED]'));
    assert.ok(scrubbed.includes('[REDACTED:TOKEN]'));
  });

  it('filters out pkdns PKARR resolve spam while keeping AppViewModel and Paykit repo lines', () => {
    const sample = [
      '12-15 01:51:00.000 D pubky::actors::pkdns: Resolving homeserver [REDACTED:PUBKEY] via PKARR',
      '12-15 01:51:01.000 I AppViewModel: logPresentationRejection reason=canPrepareSend=false',
      '12-15 01:51:02.000 I PaykitPaymentRequestRepo: automaticPendingRequests empty locallyPaidRequestIds=null',
      '12-15 01:51:03.000 I PaykitSdkService: Finished Paykit operation \'readPaymentRequests\' queue=\'12.4s\' work=\'420ms\'',
      '12-15 01:53:42.500 I AppViewModel: Paykit request preparation: resolveMs=9900 dispatchMs=120',
    ].join('\n');

    const filtered = filterPaykitLogcat(sample);
    assert.ok(!filtered.includes('pubky::actors::pkdns'));
    assert.ok(!filtered.includes('via PKARR'));
    assert.ok(filtered.includes('logPresentationRejection'));
    assert.ok(filtered.includes('PaykitPaymentRequestRepo'));
    assert.ok(filtered.includes('Finished Paykit operation'));
    assert.ok(filtered.includes('resolveMs=9900'));
  });

  it('parses resolveMs/dispatchMs, derives preparation start time, rejections, and per-op queue/work stats', () => {
    const referenceMs = Date.UTC(2026, 11, 15, 1, 50, 0);
    assert.equal(parseDurationMs('12.4s'), 12_400);
    assert.equal(parseDurationMs('420ms'), 420);
    assert.equal(parseDurationMs('1m2.5s'), 62_500);
    assert.equal(
      parseLogcatTimestampMs('12-15 01:53:42.500 I AppViewModel: hi', referenceMs),
      Date.UTC(2026, 11, 15, 1, 53, 42, 500),
    );

    const log = [
      '12-15 01:51:01.000 I AppViewModel: logPresentationRejection reason=canPrepareSend=false',
      "12-15 01:51:10.000 I PaykitSdkService: Finished Paykit operation 'readPaymentRequests' queue='8.0s' work='300ms'",
      "12-15 01:52:10.000 I PaykitSdkService: Finished Paykit operation 'readPaymentRequests' queue='14.0s' work='500ms'",
      "12-15 01:52:30.000 I PaykitSdkService: Finished Paykit operation 'syncReceipts' queue='2.0s' work='100ms'",
      '12-15 01:53:42.500 I AppViewModel: Paykit request preparation: resolveMs=9900 dispatchMs=120',
    ].join('\n');

    const findings = parsePaykitLogcatFindings(log, referenceMs);
    assert.equal(findings.resolveMs, 9_900);
    assert.equal(findings.dispatchMs, 120);
    assert.equal(findings.preparationLoggedAtMs, Date.UTC(2026, 11, 15, 1, 53, 42, 500));
    assert.equal(findings.preparationStartedAtMs, Date.UTC(2026, 11, 15, 1, 53, 32, 600));
    assert.equal(findings.presentationRejections.length, 1);
    assert.ok(findings.presentationRejections[0].includes('canPrepareSend=false'));
    assert.equal(findings.paykitOpQueueSummary.length, 2);
    assert.equal(findings.paykitOpQueueSummary[0].op, 'readPaymentRequests');
    assert.equal(findings.paykitOpQueueSummary[0].count, 2);
    assert.equal(findings.paykitOpQueueSummary[0].avgQueueMs, 11_000);
    assert.equal(findings.paykitOpQueueSummary[0].maxQueueMs, 14_000);
    assert.equal(findings.paykitOpQueueSummary[0].avgWorkMs, 400);
    assert.equal(findings.paykitOpQueueSummary[0].maxWorkMs, 500);
  });

  it('redacts 52-char pubkeys in shop request paths', () => {
    const out = redactShopRequestPath(
      'https://staging.pubky.app/shop-embed/api/marketplace/zaq1st6ezgsubtpmekrq4ju51nz4fph1mo94yr1uh1jmhbqdqppo/cart?token=secret',
    );
    assert.equal(out, 'staging.pubky.app/shop-embed/api/marketplace/[REDACTED:PUBKEY]/cart');
  });

  it('extracts restore-timeout, KeepContactPaymentsOnUseCase, and restore-pending lines with 8-char pubkey prefixes', () => {
    const fullPubkey = 'zaq1st6ezgsubtpmekrq4ju51nz4fph1mo94yr1uh1jmhbqdqppo';
    const raw = [
      '12-15 17:17:10.001 I APP : 2026-12-15 17:17:10.000 INFO [BackupRepo.kt:120] Full restore starting',
      "12-15 17:17:20.111 I APP : 2026-12-15 17:17:20.110 INFO [LightningRepo.kt:355] Waiting for node to run before executing 'revealReceiveAddresses'",
      '12-15 17:17:34.123 W APP : 2026-12-15 17:17:34.122 WARN [WalletViewModel.kt:412] waitForRestoreIfNeeded timeout, proceeding anyway',
      `12-15 17:17:34.600 I KeepContactPaymentsOnUseCase: Turning private payments on for the current profile pubkey=${fullPubkey}`,
      `12-15 17:17:34.706 W APP : 2026-12-15 17:17:34.705 WARN [KeepContactPaymentsOnUseCase.kt:82] Failed to turn public payments on [WalletBackupRestorePendingError='Wallet backup restoration is incomplete. Retry the restore before continuing.'] peer=pubky${fullPubkey}`,
      '12-15 17:17:34.707 W APP : at to.bitkit.data.keychain.WalletRestoreStateKt.requireWalletRestoreComplete(WalletRestoreState.kt:11)',
      '12-15 17:17:35.000 I KeepContactPaymentsOnUseCase: mnemonic=abandon ability able',
    ].join('\n');

    const filtered = filterPaykitLogcat(scrubPaykitLogcat(raw));
    assert.ok(filtered.includes('waitForRestoreIfNeeded timeout'));
    assert.ok(filtered.includes('KeepContactPaymentsOnUseCase'));
    assert.ok(filtered.includes('WalletBackupRestorePendingError'));
    assert.ok(filtered.includes('WalletRestoreState'));

    const lines = extractBitkitDiagnosticLines(raw);
    assert.equal(lines.length, 6);
    assert.equal(lines[0].level, 'STEP');
    assert.equal(lines[0].timestamp, '12-15 17:17:10.001');
    assert.equal(lines[2].level, 'WARN');
    assert.ok(lines[2].message.includes('waitForRestoreIfNeeded timeout, proceeding anyway'));
    assert.equal(lines[3].level, 'STEP');
    assert.ok(lines[3].message.includes('pubkey=zaq1st6e…'));
    assert.ok(!lines[3].message.includes(fullPubkey));
    assert.equal(lines[4].level, 'WARN');
    assert.ok(lines[4].message.includes('Failed to turn public payments on'));
    assert.ok(lines[4].message.includes('WalletBackupRestorePendingError'));
    assert.ok(lines[4].message.includes('peer=pubkyzaq1st6e…'));
    assert.ok(!lines[4].message.includes(fullPubkey));
    assert.equal(lines.some((entry) => entry.message.includes('abandon')), false);
  });

  it('matches widened restore-timeout, restore-failure, and non-revealReceiveAddresses node-wait lines', () => {
    const raw = [
      "12-15 17:17:15.000 I APP : Waiting for node to run before executing 'syncWallets'",
      '12-15 17:17:20.000 I APP : Full restore completed',
      '12-15 17:17:25.000 E APP : Full restore failed: timeout',
      '12-15 17:17:26.000 E APP : Restore failed for WALLET',
      '12-15 17:17:27.000 E APP : WalletRestoreError: spending balance unavailable',
      '12-15 17:17:28.000 W APP : Wallet backup restoration is incomplete. Retry the restore before continuing.',
    ].join('\n');

    const lines = extractBitkitDiagnosticLines(raw);
    assert.equal(lines.length, 6);
    assert.equal(lines[0].level, 'STEP');
    assert.equal(lines[1].level, 'STEP');
    assert.equal(lines[2].level, 'WARN');
    assert.equal(lines[3].level, 'WARN');
    assert.equal(lines[4].level, 'WARN');
    assert.equal(lines[5].level, 'WARN');
  });

  it('redacts invoices, bech32 addresses, multi-word seeds, secrets, and xprv before bare pubkey prefixing while preserving Kotlin identifiers', () => {
    const upperPubkey = 'ZAQ1ST6EZGSUBTPMEKRQ4JU51NZ4FPH1MO94YR1UH1JMHBQDQPPO';
    const address52 = 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el0000000000';
    const invoice52 = 'lnbc1500n1pj9x7pp5qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
    const xprv = 'xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi';

    const addrLine = redactBitkitDiagnosticLine(`12-15 17:17:00.000 I APP : addr ${address52}`);
    assert.ok(addrLine.includes('[REDACTED:ADDRESS]'));
    assert.ok(!addrLine.includes('bc1q8c6f'));

    const invLine = redactBitkitDiagnosticLine(`12-15 17:17:01.000 I APP : inv ${invoice52}`);
    assert.ok(invLine.includes('[REDACTED:INVOICE]'));
    assert.ok(!invLine.includes('lnbc1500'));

    const seedLine = redactBitkitDiagnosticLine('12-15 17:17:02.000 I APP : seed=abandon ability able about above absent');
    assert.ok(seedLine.includes('seed=[REDACTED:SEED]'));
    assert.ok(!seedLine.includes('ability'));
    assert.ok(!seedLine.includes('absent'));

    const secretLine = redactBitkitDiagnosticLine(`12-15 17:17:03.000 I APP : secret=topsecretvalue ${xprv} ${upperPubkey}`);
    assert.ok(secretLine.includes('secret=[REDACTED:SECRET]'));
    assert.ok(!secretLine.includes('topsecretvalue'));
    assert.ok(secretLine.includes('[REDACTED:XPRV]'));
    assert.ok(!secretLine.includes('xprv9s21'));
    assert.ok(secretLine.includes('ZAQ1ST6E…'));
    assert.ok(!secretLine.includes(upperPubkey));

    const kotlinId = 'presentNextIncomingPaykitPaymentRequestHandlerWithRetry';
    assert.ok(scrubBitkitLog(`I AppViewModel: ${kotlinId}`).includes(kotlinId));
    assert.ok(scrubPaykitLogcat(`seed=abandon ability able about`).includes('seed=[REDACTED:SEED]'));
    assert.ok(!scrubPaykitLogcat(`seed=abandon ability able about`).includes('ability'));
  });

  it('deduplicates emitted diagnostics until cleared, and writes CI warnings and step summary for WARN lines', () => {
    clearEmittedBitkitDiagnostics();
    const tmpSummary = path.join(os.tmpdir(), `bitkit-diag-summary-${process.pid}.md`);
    const prevSummary = process.env.GITHUB_STEP_SUMMARY;
    const prevLog = console.log;
    const logged: string[] = [];
    process.env.GITHUB_STEP_SUMMARY = tmpSummary;
    console.log = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
    try {
      const sample = [
        '12-15 17:17:34.123 W APP : waitForRestoreIfNeeded timeout, proceeding anyway',
        'at to.bitkit.data.keychain.WalletRestoreStateKt.requireWalletRestoreComplete(WalletRestoreState.kt:11)',
      ].join('\n');

      const first = logBitkitDiagnosticLines('seller restore-ok', sample);
      assert.equal(first.length, 2);
      assert.ok(logged.some((line) => line.includes('STEP WARN seller restore-ok: bitkit-logcat')));
      assert.ok(logged.some((line) => line.startsWith('::warning title=Bitkit diagnostic (seller restore-ok)::')));

      const duplicate = logBitkitDiagnosticLines('buyer restore-ok', sample);
      assert.equal(duplicate.length, 0);

      clearEmittedBitkitDiagnostics();
      const afterClear = logBitkitDiagnosticLines('buyer restore-ok', sample);
      assert.equal(afterClear.length, 2);

      const summaryText = fs.readFileSync(tmpSummary, 'utf8');
      assert.ok(summaryText.includes('Bitkit diagnostic (seller restore-ok):'));
      assert.ok(summaryText.includes('Bitkit diagnostic (buyer restore-ok):'));
    } finally {
      console.log = prevLog;
      if (prevSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
      else process.env.GITHUB_STEP_SUMMARY = prevSummary;
      fs.rmSync(tmpSummary, { force: true });
      clearEmittedBitkitDiagnostics();
    }
  });

  it('preserves Bitkit tags and crash lines in fallback logcat without requiring to.bitkit.dev in the line', () => {
    const raw = [
      '12-15 17:17:10.001 D SurfaceFlinger: unrelated display frame',
      '12-15 17:17:11.000 W APP : waitForRestoreIfNeeded timeout, proceeding anyway',
      '12-15 17:17:12.000 E AndroidRuntime: FATAL EXCEPTION: main',
      '12-15 17:17:13.000 I KeepContactPaymentsOnUseCase: Turning private payments on',
    ].join('\n');

    const filtered = filterFallbackLogcat(raw);
    assert.ok(!filtered.includes('SurfaceFlinger'));
    assert.ok(filtered.includes('waitForRestoreIfNeeded timeout'));
    assert.ok(filtered.includes('FATAL EXCEPTION'));
    assert.ok(filtered.includes('KeepContactPaymentsOnUseCase'));
  });
});

describe('paykit-latency', () => {
  it('records stages, observations, intervals, and writes paykit-latency.json with findings markdown', () => {
    resetPaykitLatencyForTest();
    const origin = Date.UTC(2026, 11, 15, 1, 50, 9);
    noteAddToCartObservation({
      listingOpenAt: new Date(origin - 40_000).toISOString(),
      buyVisibleAt: new Date(origin - 35_000).toISOString(),
      buyClickedAt: new Date(origin - 35_000).toISOString(),
      outcomeAt: new Date(origin - 5_000).toISOString(),
      openToBuyVisibleMs: 5_000,
      buyClickToOutcomeMs: 30_000,
      outcome: 'cart-badge',
      requests: [{ method: 'PUT', path: 'staging.pubky.app/shop-embed/api/cart', status: 200, elapsedMs: 12_400 }],
    });
    startPaykitLatency(origin);
    setPaykitPath('bell');
    notePaykitBellVisible(origin + 45_000);
    notePaykitPayTap(origin + 95_000);
    notePaykitPreparingSheetVisible(origin + 203_000);
    notePaykitSliderEnabled(origin + 215_000);
    notePaykitSendSuccess(origin + 278_000);
    notePaykitLogcatFindings({
      resolveMs: 9_900,
      dispatchMs: 120,
      preparationLoggedAt: new Date(origin + 212_900).toISOString(),
      preparationLoggedAtMs: origin + 212_900,
      preparationStartedAt: new Date(origin + 203_000).toISOString(),
      preparationStartedAtMs: origin + 203_000,
      presentationRejections: ['logPresentationRejection reason=canPrepareSend=false'],
      paykitOpQueueSummary: [
        { op: 'readPaymentRequests', count: 2, avgQueueMs: 11_000, maxQueueMs: 14_000, avgWorkMs: 400, maxWorkMs: 500 },
      ],
    });
    recordPaykitStage('payment request received', origin, origin + 45_000, 'PaymentRequestsBell visible');
    recordPaykitStage('SendConfirmation shown', origin + 95_000, origin + 215_000, 'path=bell');

    const tmpFile = path.join(os.tmpdir(), `paykit-latency-test-${process.pid}.json`);
    try {
      const report = writePaykitLatencyReport(tmpFile);
      assert.ok(report);
      assert.equal(report.path, 'bell');
      assert.equal(report.observations.auto_present, false);
      assert.equal(report.observations.intervalsMs.sentToBellMs, 45_000);
      assert.equal(report.observations.intervalsMs.bellToPreparingSheetMs, 158_000);
      assert.equal(report.observations.intervalsMs.payTapToPreparingSheetMs, 108_000);
      assert.equal(report.observations.intervalsMs.preparingToSliderEnabledMs, 12_000);
      assert.equal(report.observations.intervalsMs.payTapToPreparationStartMs, 108_000);
      assert.equal(report.observations.addToCart?.buyClickToOutcomeMs, 30_000);
      assert.equal(report.stages.length, 3);
      assert.equal(report.stages[1].durationMs, 45_000);
      assert.equal(report.stages[2].sinceOrderPlacedMs, 215_000);
      assert.ok(fs.existsSync(tmpFile));
      const md = formatPaykitLatencyMarkdown(report);
      assert.ok(md.includes('## Paykit payment latency'));
      assert.ok(md.includes('| payment request received | 45.0s | 45.0s | bell |'));
      const findingsMd = formatPaykitFindingsMarkdown(report);
      assert.ok(findingsMd.includes('## Paykit findings'));
      assert.ok(findingsMd.includes('Observations only (not pass/fail gates).'));
      assert.ok(findingsMd.includes('pay-tap → preparation start: 108.0s'));
      assert.ok(findingsMd.includes('canPrepareSend=false'));
      assert.ok(findingsMd.includes('readPaymentRequests'));
      assert.ok(findingsMd.includes('Add-to-cart timing (observations)'));
    } finally {
      fs.rmSync(tmpFile, { force: true });
      resetPaykitLatencyForTest();
    }
  });
});
