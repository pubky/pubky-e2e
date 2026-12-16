import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  classifyConsoleFrame,
  describeElementCompact,
  extractListingIdFromPath,
  formatBuyClickDiagnosticSummary,
  isAuthCookieOrStorageKey,
  isAuthRelatedPostMessage,
  redactBuyDiagnosticText,
  writeBuyClickDiagnosticArtifact,
  type BuyClickDiagnosticReport,
} from '../../src/lib/buy-diagnostics';

describe('buy-click diagnostics pure helpers', () => {
  it('shortens 52-char pubkeys to 8-char prefixes and scrubs secrets, auth links, invoices, and long tokens', () => {
    const pubky = 'pubky6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo';
    const bare = 'zaq1st6e9876543210abcdefghijklmnopqrstuvwxyz01234567';
    const token = 'A'.repeat(72);
    const invoice = 'lnbcrt1500n1p0123456789abcdefghijk';
    const input = [
      `buyer=${pubky}`,
      `seller=${bare}`,
      'link=pubkyauth://signin?secret=topsecret123',
      'Authorization: Bearer my-jwt-token',
      'seed=abandon',
      `pay=${invoice}`,
      `raw=${token}`,
    ].join(' ');

    const out = redactBuyDiagnosticText(input);
    assert.ok(out.includes('pubky6ihdj1dr…'), `expected 8-char pubky prefix, got: ${out}`);
    assert.ok(!out.includes('d8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo'));
    assert.ok(out.includes('zaq1st6e…'), `expected 8-char bare pubkey prefix, got: ${out}`);
    assert.ok(!out.includes('9876543210abcdefghijklmnopqrstuvwxyz01234567'));
    assert.ok(!out.includes('topsecret123'));
    assert.ok(!out.includes('my-jwt-token'));
    assert.ok(!out.includes('abandon'));
    assert.ok(!out.includes(invoice));
    assert.ok(!out.includes(token));
    assert.ok(out.includes('[REDACTED:pubkyauth]'));
    assert.ok(out.includes('[REDACTED:invoice]'));
    assert.ok(out.includes('[REDACTED:token]'));
  });

  it('extracts listing IDs from shop listing paths and ignores bare pubkeys', () => {
    assert.equal(
      extractListingIdFromPath('/shop/marketplace/listing/zaq1st6e9876543210abcdefghijklmnopqrstuvwxyz01234567/01JXYZ999'),
      '01JXYZ999',
    );
    assert.equal(
      extractListingIdFromPath('/shop/marketplace/listing/01JXYZ999?ref=home#buy'),
      '01JXYZ999',
    );
    assert.equal(
      extractListingIdFromPath('/shop/marketplace/listing/pubky6ihdj1drd8o6w5u3qt59n84nu5nue6cbrmdhuowe7nunfrm9dfjo'),
      undefined,
    );
    assert.equal(extractListingIdFromPath('/shop/marketplace/listing'), undefined);
  });

  it('classifies auth-related postMessages and session cookie/storage names', () => {
    assert.equal(
      isAuthRelatedPostMessage({
        keys: ['type', 'source'],
        fields: { type: 'PUBKY_MARKETPLACE_REQUIRE_AUTH', source: 'shop-embed' },
      }),
      true,
    );
    assert.equal(
      isAuthRelatedPostMessage({
        keys: ['type', 'height'],
        fields: { type: 'RESIZE_IFRAME', height: 640 },
      }),
      false,
    );
    assert.equal(
      isAuthRelatedPostMessage({
        keys: ['sessionRestoring'],
        fields: {},
      }),
      true,
    );

    assert.equal(isAuthCookieOrStorageKey('marketplace_session'), true);
    assert.equal(isAuthCookieOrStorageKey('pubky_auth_state'), true);
    assert.equal(isAuthCookieOrStorageKey('theme-preference'), false);
  });

  it('classifies console frame URLs into shop-embed, parent, or other', () => {
    assert.equal(classifyConsoleFrame('https://staging.pubky.app/shop-embed/_next/static/chunks/app.js'), 'shop-embed');
    assert.equal(classifyConsoleFrame('https://staging.pubky.app/_next/static/chunks/main.js'), 'parent');
    assert.equal(classifyConsoleFrame('https://cdn.example.com/lib.js'), 'other');
    assert.equal(classifyConsoleFrame(undefined), 'other');
  });

  it('formats a compact 1-5 diagnostic summary and writes a valid JSON artifact', () => {
    const report: BuyClickDiagnosticReport = {
      schemaVersion: 1,
      listingPath: '/shop/marketplace/listing/zaq1st6e…/01JXYZ999',
      listingId: '01JXYZ999',
      cartCountBefore: 0,
      expectedCartCount: 1,
      buyClickedAtIso: '2026-12-16T12:35:58.000Z',
      outcomeAtIso: '2026-12-16T12:36:08.000Z',
      outcome: 'timeout',
      button: {
        inspectedAtIso: '2026-12-16T12:35:57.990Z',
        disabled: false,
        ariaDisabled: null,
        ariaBusy: 'false',
        hasReactProps: true,
        reactPropsKey: '__reactProps$abc',
        hasReactOnClick: true,
        reactDisabled: false,
        boundingBox: { x: 100, y: 200, width: 140, height: 44 },
        center: { x: 170, y: 222 },
        elementAtCenter: { tag: 'button', testId: 'listing-buy-btn' },
        hitSelfOrDescendant: true,
        covered: false,
        parentHitIframe: true,
        parentElementAtCenter: { tag: 'iframe' },
      },
      clickCapture: {
        armed: true,
        reached: true,
        count: 1,
        firstAtIso: '2026-12-16T12:35:58.012Z',
        events: [
          {
            atIso: '2026-12-16T12:35:58.012Z',
            atMs: 1_765_888_558_012,
            isTrusted: true,
            defaultPrevented: false,
            target: { tag: 'button', testId: 'listing-buy-btn' },
          },
        ],
      },
      postMessages: {
        beforeClickCount: 3,
        duringClickWindow: [
          {
            atIso: '2026-12-16T12:35:58.020Z',
            atMs: 1_765_888_558_020,
            frameRole: 'parent',
            direction: 'embed->parent',
            origin: 'https://staging.pubky.app',
            fromShopEmbed: true,
            dataType: 'object',
            keys: ['type'],
            fields: { type: 'MARKETPLACE_AUTH_REQUEST' },
            isAuthRelated: true,
          },
        ],
        recentBeforeClick: [],
        authMessagesDuringWindow: [
          {
            atIso: '2026-12-16T12:35:58.020Z',
            atMs: 1_765_888_558_020,
            frameRole: 'parent',
            direction: 'embed->parent',
            origin: 'https://staging.pubky.app',
            fromShopEmbed: true,
            dataType: 'object',
            keys: ['type'],
            fields: { type: 'MARKETPLACE_AUTH_REQUEST' },
            isAuthRelated: true,
          },
        ],
      },
      sessionState: {
        afterOutcome: {
          capturedAtIso: '2026-12-16T12:36:08.000Z',
          cookies: [
            {
              name: 'marketplace_session',
              domain: 'staging.pubky.app',
              path: '/',
              httpOnly: true,
              secure: true,
              hasValue: true,
              valueLength: 42,
              expired: false,
            },
          ],
          authCookieNames: ['marketplace_session'],
          embedLocalStorageKeys: [{ key: 'pubky-cart', valueLength: 2 }],
          embedSessionStorageKeys: [],
          parentLocalStorageKeys: [],
          parentSessionStorageKeys: [],
          authStorageKeys: ['pubky-cart'],
        },
      },
      console: {
        total: 12,
        errorCount: 1,
        warningCount: 2,
        pageErrorCount: 0,
        messages: [],
        pageErrors: [],
      },
      localCart: {
        inspectedAtIso: '2026-12-16T12:36:08.010Z',
        listingId: '01JXYZ999',
        itemWritten: false,
        totalItems: 0,
        indexedDbDatabases: ['pubky-commerce'],
        indexedDbStores: [
          {
            dbName: 'pubky-commerce',
            dbVersion: 1,
            storeName: 'cart_items',
            recordCount: 0,
            matchedRecords: 0,
            sampleRecords: [],
          },
        ],
        localStorageEntries: [],
      },
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buy-diag-test-'));
    try {
      const relPath = writeBuyClickDiagnosticArtifact(report, tmpDir);
      report.artifactPath = relPath;
      const summary = formatBuyClickDiagnosticSummary(report);

      assert.ok(summary.includes('1:btn(disabled=false,ariaDisabled=null,ariaBusy=false,reactOnClick=true,covered=false,hit=button[data-testid=listing-buy-btn])'));
      assert.ok(summary.includes('2:clickCapture(reached=true,count=1,at=2026-12-16T12:35:58.012Z)'));
      assert.ok(summary.includes('3:bridge(pmWindow=1,pmAuth=1[embed->parent:MARKETPLACE_AUTH_REQUEST],pmBefore=3,cookies=1(auth=1:marketplace_session),storageAuthKeys=1)'));
      assert.ok(summary.includes('4:console(total=12,errors=1,warns=2,pageErrors=0)'));
      assert.ok(summary.includes('5:localCart(itemWritten=false,totalItems=0,idbDbs=1[pubky-commerce:cart_items(0)],lsMatches=0)'));
      assert.ok(summary.includes(`artifact=${relPath}`));

      const files = fs.readdirSync(tmpDir);
      assert.equal(files.length, 1);
      const written = JSON.parse(fs.readFileSync(path.join(tmpDir, files[0]), 'utf8')) as BuyClickDiagnosticReport;
      assert.equal(written.schemaVersion, 1);
      assert.equal(written.clickCapture.reached, true);
      assert.equal(written.localCart?.itemWritten, false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('describes elements concisely', () => {
    assert.equal(describeElementCompact({ tag: 'div', id: 'overlay' }), 'div#overlay');
    assert.equal(describeElementCompact({ tag: 'button', testId: 'buy-btn' }), 'button[data-testid=buy-btn]');
    assert.equal(describeElementCompact(null), 'none');
  });
});
