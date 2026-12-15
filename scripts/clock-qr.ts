import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';

/**
 * Machine-readable per-half wall-clock QR code encoder and decoder.
 *
 * Each half overlays a QR code above its visible UTC clock encoding
 * `B|<epochMs>` (browser) or `M|<epochMs>` (mobile/Bitkit) at 1 fps with
 * Reed-Solomon level Q error correction, 4 px per module, and a 4-module
 * quiet zone. Verification extracts cropped frames and decodes them with
 * `zbarimg` (from `zbar-tools`).
 */

export type ClockQrHalf = 'B' | 'M';

export const QR_ERROR_CORRECTION = 'Q' as const;
export const QR_MODULE_SCALE = 4;
export const QR_QUIET_ZONE_MODULES = 4;
export const QR_MARGIN_RIGHT = 16;
export const QR_OFFSET_FROM_BOTTOM = 56;

const QR_CROP_WIDTH = 164;
const QR_CROP_HEIGHT = 156;
const QR_CROP_TOP_OFFSET = 204;

export type ClockQrDecodeResult =
  | { ok: true; half: ClockQrHalf; epochMs: number; raw: string }
  | { ok: false; reason: string };

export type SyncSampleInput = {
  atSeconds: number;
  left: ClockQrDecodeResult;
  right: ClockQrDecodeResult;
};

export type SyncSampleOutcome =
  | {
    kind: 'ok';
    atSeconds: number;
    leftEpochMs: number;
    rightEpochMs: number;
    deltaSeconds: number;
  }
  | {
    kind: 'desync';
    atSeconds: number;
    leftEpochMs: number;
    rightEpochMs: number;
    deltaSeconds: number;
  }
  | {
    kind: 'unreadable';
    atSeconds: number;
    diagnostic: string;
  };

export type SyncClassification = {
  outcomes: SyncSampleOutcome[];
  decodedCount: number;
  unreadableCount: number;
  desyncCount: number;
  failures: string[];
};

export function formatClockQrPayload(half: ClockQrHalf, epochMs: number): string {
  return `${half}|${Math.trunc(epochMs)}`;
}

export function parseClockQrPayload(
  raw: string,
  expectedHalf?: ClockQrHalf,
): ClockQrDecodeResult {
  const trimmed = raw.trim();
  const match = /^(B|M)\|(\d{10,16})$/.exec(trimmed);
  if (!match) {
    return { ok: false, reason: `unrecognised QR payload "${trimmed.slice(0, 40)}"` };
  }
  const half = match[1] as ClockQrHalf;
  if (expectedHalf && half !== expectedHalf) {
    return { ok: false, reason: `expected half "${expectedHalf}" but decoded "${half}"` };
  }
  const epochMs = Number(match[2]);
  if (!Number.isSafeInteger(epochMs) || epochMs <= 0) {
    return { ok: false, reason: `invalid epoch timestamp "${match[2]}"` };
  }
  return { ok: true, half, epochMs, raw: trimmed };
}

export function formatUtcTime(epochMs: number): string {
  const date = new Date(epochMs);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function clockQrCropRect(
  panelRight: number,
  height: number,
): { x: number; y: number; width: number; height: number } {
  const x = Math.max(0, panelRight - QR_CROP_WIDTH);
  const y = Math.max(0, height - QR_CROP_TOP_OFFSET);
  const width = Math.min(QR_CROP_WIDTH, panelRight - x);
  const cropHeight = Math.min(QR_CROP_HEIGHT, height - y);
  return { x, y, width, height: cropHeight };
}

export async function writeClockQrPng(
  filePath: string,
  half: ClockQrHalf,
  epochMs: number,
): Promise<void> {
  await QRCode.toFile(filePath, formatClockQrPayload(half, epochMs), {
    type: 'png',
    errorCorrectionLevel: QR_ERROR_CORRECTION,
    scale: QR_MODULE_SCALE,
    margin: QR_QUIET_ZONE_MODULES,
    color: { dark: '#000000FF', light: '#FFFFFFFF' },
  });
}

/**
 * Generates a 1 fps sequence of QR PNGs (`qr-00000.png`, `qr-00001.png`, ...)
 * starting at `baseEpochSeconds`, matching ffmpeg drawtext's gmtime seconds.
 */
export async function generateClockQrSequence(
  directory: string,
  prefix: string,
  half: ClockQrHalf,
  baseEpochSeconds: number,
  durationSeconds: number,
): Promise<{ pattern: string; frameCount: number }> {
  const frameCount = Math.max(1, Math.ceil(durationSeconds) + 1);
  const baseSec = Math.floor(baseEpochSeconds);
  const batchSize = 32;
  for (let start = 0; start < frameCount; start += batchSize) {
    const end = Math.min(frameCount, start + batchSize);
    const tasks: Promise<void>[] = [];
    for (let index = start; index < end; index += 1) {
      const file = path.join(directory, `${prefix}-${String(index).padStart(5, '0')}.png`);
      tasks.push(writeClockQrPng(file, half, (baseSec + index) * 1000));
    }
    await Promise.all(tasks);
  }
  return {
    pattern: path.join(directory, `${prefix}-%05d.png`),
    frameCount,
  };
}

export function decodeClockQrImage(
  imagePath: string,
  expectedHalf?: ClockQrHalf,
): ClockQrDecodeResult {
  const result = spawnSync(
    'zbarimg',
    ['--quiet', '--raw', '-Sdisable', '-Sqrcode.enable', imagePath],
    { encoding: 'utf8' },
  );
  if (result.error) {
    return { ok: false, reason: `zbarimg failed to run: ${result.error.message}` };
  }
  if (result.status !== 0) {
    return { ok: false, reason: `zbarimg found no QR code (exit ${result.status ?? 'null'})` };
  }
  const line = (result.stdout ?? '').split(/\r?\n/).find((entry) => entry.trim().length > 0);
  if (!line) {
    return { ok: false, reason: 'zbarimg returned empty output' };
  }
  return parseClockQrPayload(line, expectedHalf);
}

export function decodeClockQrFromVideo(
  video: string,
  seconds: number,
  panelRight: number,
  height: number,
  expectedHalf: ClockQrHalf,
): ClockQrDecodeResult {
  const rect = clockQrCropRect(panelRight, height);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clock-qr-'));
  const framePath = path.join(tempDir, 'crop.png');
  try {
    const extract = spawnSync(
      'ffmpeg',
      [
        '-v', 'error',
        '-y',
        '-ss', seconds.toFixed(3),
        '-i', video,
        '-frames:v', '1',
        '-vf', `crop=${rect.width}:${rect.height}:${rect.x}:${rect.y}`,
        framePath,
      ],
      { encoding: 'utf8' },
    );
    if (extract.status !== 0 || !fs.existsSync(framePath)) {
      return { ok: false, reason: `ffmpeg failed to extract frame at ${seconds.toFixed(1)}s` };
    }
    return decodeClockQrImage(framePath, expectedHalf);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export function classifySyncSamples(
  videoName: string,
  samples: SyncSampleInput[],
  toleranceSeconds = 1,
  maxUnreadable = 1,
): SyncClassification {
  const outcomes: SyncSampleOutcome[] = [];
  const failures: string[] = [];
  let decodedCount = 0;
  let unreadableCount = 0;
  let desyncCount = 0;

  for (const sample of samples) {
    if (!sample.left.ok || !sample.right.ok) {
      unreadableCount += 1;
      const parts: string[] = [];
      parts.push(
        sample.left.ok
          ? `browser=${formatUtcTime(sample.left.epochMs)}`
          : `browser unreadable (${sample.left.reason})`,
      );
      parts.push(
        sample.right.ok
          ? `bitkit=${formatUtcTime(sample.right.epochMs)}`
          : `bitkit unreadable (${sample.right.reason})`,
      );
      outcomes.push({
        kind: 'unreadable',
        atSeconds: sample.atSeconds,
        diagnostic: parts.join('; '),
      });
      continue;
    }

    decodedCount += 1;
    const deltaSeconds = Math.abs(sample.left.epochMs - sample.right.epochMs) / 1000;
    if (deltaSeconds > toleranceSeconds) {
      desyncCount += 1;
      outcomes.push({
        kind: 'desync',
        atSeconds: sample.atSeconds,
        leftEpochMs: sample.left.epochMs,
        rightEpochMs: sample.right.epochMs,
        deltaSeconds,
      });
      failures.push(
        `${videoName} at ${sample.atSeconds.toFixed(1)}s: halves are ${deltaSeconds.toFixed(1)}s apart (browser=${formatUtcTime(sample.left.epochMs)}, bitkit=${formatUtcTime(sample.right.epochMs)}).`,
      );
    } else {
      outcomes.push({
        kind: 'ok',
        atSeconds: sample.atSeconds,
        leftEpochMs: sample.left.epochMs,
        rightEpochMs: sample.right.epochMs,
        deltaSeconds,
      });
    }
  }

  if (decodedCount === 0) {
    failures.push(`${videoName}: no sample frames could be decoded (${unreadableCount}/${samples.length} unreadable).`);
  } else if (unreadableCount > maxUnreadable) {
    failures.push(
      `${videoName}: too many unreadable clock samples (${unreadableCount}/${samples.length} unreadable, max ${maxUnreadable}).`,
    );
  }

  return { outcomes, decodedCount, unreadableCount, desyncCount, failures };
}
