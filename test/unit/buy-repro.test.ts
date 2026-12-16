import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildBuyReproAttemptPlan,
  classifyBuyReproVerdict,
  formatBuyReproMarkdownSummary,
  writeBuyReproArtifact,
  type BuyReproAttemptResult,
  type BuyReproReport,
} from '../../src/lib/buy-repro';

describe('buy-click repro probe pure helpers', () => {
  it('builds a mixed plan of 4x fresh-nav, 6x fresh-nav, and 6x reload-race attempts', () => {
    const plan = buildBuyReproAttemptPlan(10);
    assert.equal(plan.length, 10);
    assert.equal(plan.filter((p) => p.cpuRate === 4 && p.mode === 'fresh-nav').length, 4);
    assert.equal(plan.filter((p) => p.cpuRate === 6 && p.mode === 'fresh-nav').length, 3);
    assert.equal(plan.filter((p) => p.cpuRate === 6 && p.mode === 'reload-race').length, 3);
  });

  it('classifies verdicts into not reproduced, proven (auth postMessage / missing handler), or likely', () => {
    const base: BuyReproAttemptResult = {
      attempt: 1,
      mode: 'fresh-nav',
      throttle: 'cpu=4x,slow-4g',
      openToBuyVisibleMs: 1200,
      outcome: 'badge',
      passed: true,
      clickReached: true,
      handlerAttached: true,
      disabled: false,
      covered: false,
      authPostMessageSeen: false,
      authPostMessageTags: [],
      localCartWritten: null,
      consoleErrors: 0,
      pageErrors: 0,
    };

    assert.equal(classifyBuyReproVerdict([base]).status, 'not reproduced');

    const droppedAuth = classifyBuyReproVerdict([
      base,
      {
        ...base,
        attempt: 2,
        mode: 'reload-race',
        outcome: 'nothing',
        passed: false,
        authPostMessageSeen: true,
        authPostMessageTags: ['embed->parent:require-auth'],
        localCartWritten: false,
      },
    ]);
    assert.equal(droppedAuth.status, 'proven');
    assert.ok(droppedAuth.summary.includes('requireAuth'));

    const droppedUnattached = classifyBuyReproVerdict([
      {
        ...base,
        outcome: 'nothing',
        passed: false,
        handlerAttached: false,
        localCartWritten: false,
      },
    ]);
    assert.equal(droppedUnattached.status, 'proven');
    assert.ok(droppedUnattached.summary.includes('hasReactOnClick=false'));

    const droppedLikely = classifyBuyReproVerdict([
      {
        ...base,
        outcome: 'nothing',
        passed: false,
        localCartWritten: false,
      },
    ]);
    assert.equal(droppedLikely.status, 'likely');
  });

  it('formats the attempt markdown summary table and writes JSON artifact', () => {
    const attempts: BuyReproAttemptResult[] = [
      {
        attempt: 1,
        mode: 'fresh-nav',
        throttle: 'cpu=4x,slow-4g',
        openToBuyVisibleMs: 1500,
        outcome: 'badge',
        passed: true,
        clickReached: true,
        handlerAttached: true,
        disabled: false,
        covered: false,
        authPostMessageSeen: false,
        authPostMessageTags: [],
        localCartWritten: null,
        consoleErrors: 0,
        pageErrors: 0,
      },
      {
        attempt: 2,
        mode: 'reload-race',
        throttle: 'cpu=6x,slow-4g',
        openToBuyVisibleMs: 2100,
        outcome: 'nothing',
        passed: false,
        clickReached: true,
        handlerAttached: true,
        disabled: false,
        covered: false,
        authPostMessageSeen: true,
        authPostMessageTags: ['embed->parent:AUTH_REQUEST'],
        localCartWritten: false,
        consoleErrors: 1,
        pageErrors: 0,
      },
    ];
    const report: BuyReproReport = {
      schemaVersion: 1,
      createdAtIso: '2026-12-16T18:00:00.000Z',
      listingPath: '/shop/marketplace/listing/zaq1st6e…/01JXYZ',
      sessionReuseMode: 'storageState-fresh-context',
      sessionReuseNote: 'reused via storageState',
      verdict: classifyBuyReproVerdict(attempts),
      attempts,
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'buy-repro-test-'));
    try {
      report.artifactPath = writeBuyReproArtifact(report, tmpDir);
      const md = formatBuyReproMarkdownSummary(report);
      assert.ok(md.includes('## Buy-click repro probe summary'));
      assert.ok(md.includes('| 1 | fresh-nav | cpu=4x,slow-4g | badge | yes | yes | no | n/a |'));
      assert.ok(md.includes('| 2 | reload-race | cpu=6x,slow-4g | nothing | yes | yes | yes (embed->parent:AUTH_REQUEST) | no |'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
