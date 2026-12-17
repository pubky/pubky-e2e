import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  anchorSource,
  fillSpan,
  mergeCuts,
  outputTimeMs,
  timelineOrigin,
  timelineSpans,
  type Anchored,
} from '../../scripts/video-timeline';

describe('video-timeline', () => {
  it('merges adjacent and overlapping cuts', () => {
    const merged = mergeCuts([
      { startMs: 1_000, endMs: 5_000, label: 'seed' },
      { startMs: 5_020, endMs: 8_000, label: 'sms' },
      { startMs: 12_000, endMs: 12_100, label: 'tiny' },
      { startMs: 20_000, endMs: 25_000, label: 'second' },
    ]);
    assert.deepEqual(merged, [
      { startMs: 1_000, endMs: 8_000, label: 'seed' },
      { startMs: 20_000, endMs: 25_000, label: 'second' },
    ]);
  });

  it('anchors short VFR recordings to startedAtMs so static tail frames do not shift earlier events', () => {
    const anchored = anchorSource({ file: 'a.mp4', startedAtMs: 10_000, endedAtMs: 30_000 }, 15_000);
    assert.equal(anchored.startMs, 10_000);
    assert.equal(anchored.endMs, 30_000);
    assert.equal(anchored.lagMs, 0);
    assert.equal(anchored.stretch, 1);
  });

  it('computes timelineOrigin past initial cuts and maps outputTimeMs', () => {
    const cuts = [
      { startMs: 1_000, endMs: 10_000, label: 'seed 1' },
      { startMs: 20_000, endMs: 25_000, label: 'seed 2' },
    ];
    const origin = timelineOrigin(0, 5_000, cuts);
    assert.equal(origin, 10_000);
    const spans = timelineSpans(origin, 35_000, cuts);
    assert.equal(spans.length, 3);
    // 10_000..20_000 (10s kept) + 1s card + 25_000..30_000 (5s kept) = 16_000ms
    assert.equal(outputTimeMs(30_000, origin, cuts), 16_000);
  });

  it('clamps overlapping browser tracks in fillSpan so total duration matches the span', () => {
    const tracks: Anchored[] = [
      { file: 'seller.webm', startedAtMs: 0, endedAtMs: 10_000, startMs: 0, endMs: 10_000, mediaMs: 10_000, lagMs: 0, stretch: 1, label: 'Seller' },
      { file: 'buyer.webm', startedAtMs: 8_000, endedAtMs: 20_000, startMs: 8_000, endMs: 20_000, mediaMs: 12_000, lagMs: 0, stretch: 1, label: 'Buyer' },
    ];
    const pieces = fillSpan({ kind: 'keep', startMs: 0, endMs: 20_000 }, tracks);
    const totalSeconds = pieces.reduce((sum, piece) => {
      if (piece.kind === 'media') return sum + (piece.end - piece.start);
      return sum + piece.duration;
    }, 0);
    assert.equal(totalSeconds, 20);
  });

  it('gives foreground to a nested newer track and resumes the outer track afterwards', () => {
    const tracks: Anchored[] = [
      { file: 'seller.webm', startedAtMs: 0, endedAtMs: 30_000, startMs: 0, endMs: 30_000, mediaMs: 30_000, lagMs: 0, stretch: 1, label: 'Seller' },
      { file: 'buyer.webm', startedAtMs: 8_000, endedAtMs: 20_000, startMs: 8_000, endMs: 20_000, mediaMs: 12_000, lagMs: 0, stretch: 1, label: 'Buyer' },
    ];
    const pieces = fillSpan({ kind: 'keep', startMs: 0, endMs: 30_000 }, tracks);
    assert.deepEqual(
      pieces.map((piece) => (piece.kind === 'media' ? [piece.caption, piece.start, piece.end] : [piece.kind, piece.duration])),
      [
        ['Seller', 0, 8],
        ['Buyer', 0, 12],
        ['Seller', 20, 30],
      ],
    );
  });
});
