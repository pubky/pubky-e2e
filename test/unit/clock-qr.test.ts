import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  classifySyncSamples,
  decodeClockQrImage,
  formatClockQrPayload,
  parseClockQrPayload,
  writeClockQrPng,
} from '../../scripts/clock-qr';
import { checkVideo } from '../../scripts/check-video-sync';
import { renderTimeline } from '../../scripts/video-timeline';

describe('clock-qr', () => {
  it('formats and parses per-half QR payloads and rejects wrong halves or malformed input', () => {
    const epochMs = 1_797_350_123_000;
    const browserPayload = formatClockQrPayload('B', epochMs);
    const mobilePayload = formatClockQrPayload('M', epochMs);
    assert.equal(browserPayload, 'B|1797350123000');
    assert.equal(mobilePayload, 'M|1797350123000');

    const parsedB = parseClockQrPayload(browserPayload, 'B');
    assert.equal(parsedB.ok, true);
    if (parsedB.ok) {
      assert.equal(parsedB.half, 'B');
      assert.equal(parsedB.epochMs, epochMs);
    }

    const wrongHalf = parseClockQrPayload(browserPayload, 'M');
    assert.equal(wrongHalf.ok, false);

    const malformed = parseClockQrPayload('not-a-clock');
    assert.equal(malformed.ok, false);
  });

  it('round-trips generated QR PNG frames through zbarimg for both halves', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-qr-test-'));
    try {
      const epochMs = 1_797_350_200_000;
      const browserPng = path.join(tempDir, 'browser.png');
      const mobilePng = path.join(tempDir, 'mobile.png');
      await writeClockQrPng(browserPng, 'B', epochMs);
      await writeClockQrPng(mobilePng, 'M', epochMs);

      const decodedB = decodeClockQrImage(browserPng, 'B');
      assert.equal(decodedB.ok, true);
      if (decodedB.ok) {
        assert.equal(decodedB.half, 'B');
        assert.equal(decodedB.epochMs, epochMs);
      }

      const decodedM = decodeClockQrImage(mobilePng, 'M');
      assert.equal(decodedM.ok, true);
      if (decodedM.ok) {
        assert.equal(decodedM.half, 'M');
        assert.equal(decodedM.epochMs, epochMs);
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('returns UNREADABLE (ok=false) for blank, corrupted, or heavily cropped QR images', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-qr-corrupt-'));
    try {
      const blankPng = path.join(tempDir, 'blank.png');
      const blankRes = spawnSync('ffmpeg', [
        '-v', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=0x111111:s=164x156:d=0.1',
        '-frames:v', '1', blankPng,
      ]);
      assert.equal(blankRes.status, 0);
      const blankDecoded = decodeClockQrImage(blankPng, 'B');
      assert.equal(blankDecoded.ok, false);

      const fullPng = path.join(tempDir, 'full.png');
      const partialPng = path.join(tempDir, 'partial.png');
      await writeClockQrPng(fullPng, 'B', 1_797_350_300_000);
      // Crop to only the top-left corner so finder patterns and data are missing.
      const cropRes = spawnSync('ffmpeg', [
        '-v', 'error', '-y',
        '-i', fullPng,
        '-vf', 'crop=48:48:0:0',
        '-frames:v', '1', partialPng,
      ]);
      assert.equal(cropRes.status, 0);
      const partialDecoded = decodeClockQrImage(partialPng, 'B');
      assert.equal(partialDecoded.ok, false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('round-trips a real H.264 composite video with 1024+4+324 geometry through checkVideo', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-qr-video-'));
    try {
      const originMs = 1_797_350_400_000;
      const endMs = originMs + 4_000;
      const spans = [{ kind: 'keep' as const, startMs: originMs, endMs }];
      const leftOut = path.join(tempDir, 'left.mp4');
      const rightOut = path.join(tempDir, 'right.mp4');
      const combined = path.join(tempDir, 'combined.mp4');

      const leftOk = await renderTimeline({
        inputs: [],
        spans,
        output: leftOut,
        width: 1024,
        height: 720,
        half: 'B',
      });
      const rightOk = await renderTimeline({
        inputs: [],
        spans,
        output: rightOut,
        width: 324,
        height: 720,
        half: 'M',
      });
      assert.equal(leftOk, true);
      assert.equal(rightOk, true);

      const stackRes = spawnSync('ffmpeg', [
        '-v', 'error', '-y',
        '-i', leftOut, '-i', rightOut,
        '-filter_complex', 'color=c=0x333333:s=4x720:r=15,format=yuv420p[sep];[0:v][sep][1:v]hstack=inputs=3:shortest=1[v]',
        '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
        combined,
      ]);
      assert.equal(stackRes.status, 0);

      const failures = checkVideo(combined, {
        originMs,
        height: 720,
        leftWidth: 1024,
        separatorWidth: 4,
        rightWidth: 324,
      });
      assert.deepEqual(failures, []);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('classifies unreadable samples separately from desync and enforces failure thresholds', () => {
    const baseMs = 1_797_350_500_000;
    const okSample = (atSeconds: number) => ({
      atSeconds,
      left: { ok: true as const, half: 'B' as const, epochMs: baseMs + atSeconds * 1000, raw: `B|${baseMs + atSeconds * 1000}` },
      right: { ok: true as const, half: 'M' as const, epochMs: baseMs + atSeconds * 1000, raw: `M|${baseMs + atSeconds * 1000}` },
    });
    const unreadableSample = (atSeconds: number) => ({
      atSeconds,
      left: { ok: false as const, reason: 'zbarimg found no QR code (exit 4)' },
      right: { ok: true as const, half: 'M' as const, epochMs: baseMs + atSeconds * 1000, raw: `M|${baseMs + atSeconds * 1000}` },
    });
    const desyncSample = (atSeconds: number) => ({
      atSeconds,
      left: { ok: true as const, half: 'B' as const, epochMs: baseMs + atSeconds * 1000, raw: `B|${baseMs + atSeconds * 1000}` },
      right: { ok: true as const, half: 'M' as const, epochMs: baseMs + (atSeconds + 5) * 1000, raw: `M|${baseMs + (atSeconds + 5) * 1000}` },
    });

    const singleUnreadable = classifySyncSamples('demo.mp4', [
      okSample(10),
      unreadableSample(20),
      okSample(30),
      okSample(40),
      okSample(50),
    ]);
    assert.equal(singleUnreadable.desyncCount, 0);
    assert.equal(singleUnreadable.unreadableCount, 1);
    assert.equal(singleUnreadable.decodedCount, 4);
    assert.deepEqual(singleUnreadable.failures, []);

    const tooManyUnreadable = classifySyncSamples('demo.mp4', [
      okSample(10),
      unreadableSample(20),
      unreadableSample(30),
      okSample(40),
      okSample(50),
    ]);
    assert.equal(tooManyUnreadable.desyncCount, 0);
    assert.equal(tooManyUnreadable.unreadableCount, 2);
    assert.equal(tooManyUnreadable.failures.length, 1);
    assert.match(tooManyUnreadable.failures[0], /too many unreadable/i);

    const confirmedDesync = classifySyncSamples('demo.mp4', [
      okSample(10),
      desyncSample(20),
      okSample(30),
    ]);
    assert.equal(confirmedDesync.desyncCount, 1);
    assert.equal(confirmedDesync.unreadableCount, 0);
    assert.equal(confirmedDesync.failures.length, 1);
    assert.match(confirmedDesync.failures[0], /5\.0s apart/);
  });
});
