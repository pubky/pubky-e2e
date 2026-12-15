import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  generateClockQrSequence,
  QR_MARGIN_RIGHT,
  QR_OFFSET_FROM_BOTTOM,
  type ClockQrHalf,
} from './clock-qr';

/**
 * Puts the browser and Bitkit recordings on one wall clock.
 * A cut removes that same interval from both halves. VFR recordings (screenrecord
 * and Playwright webm) stop emitting frames whenever the screen goes static at the
 * end of a test, so a shorter file is anchored to startedAtMs and its final frame
 * is held across the static tail by tpad=stop_mode=clone.
 */

export type WallCut = { startMs: number; endMs: number; label: string };

export type MediaSource = {
  file: string;
  startedAtMs: number;
  endedAtMs?: number;
  label?: string;
};

export type Anchored = MediaSource & {
  startMs: number;
  endMs: number;
  mediaMs: number;
  lagMs: number;
  stretch: number;
};

type Span =
  | { kind: 'keep'; startMs: number; endMs: number }
  | { kind: 'card'; startMs: number; endMs: number; label: string };

const FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/freefont/FreeSans.ttf',
];

export function findFont(): string | undefined {
  return FONT_CANDIDATES.find((candidate) => fs.existsSync(candidate));
}

function run(command: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return {
    ok: result.status === 0 && !result.error,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

export function probeDurationMs(file: string): number | undefined {
  const probe = run('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    file,
  ]);
  const seconds = Number.parseFloat(probe.stdout.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.round(seconds * 1000);
}

export function probeSize(file: string): { width: number; height: number } | undefined {
  const probe = run('ffprobe', [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-of', 'csv=p=0:s=x',
    file,
  ]);
  const match = /^(\d+)x(\d+)/.exec(probe.stdout.trim());
  if (!match) return undefined;
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Anchors a recording to startedAtMs. VFR recordings stop writing frames when the
 * screen goes static at the end of a test, so shorter files keep startMs = startedAtMs
 * and let renderTimeline's tpad=stop_mode=clone hold the last frame through endedAtMs.
 */
export function anchorSource(source: MediaSource, mediaMs: number): Anchored {
  const started = source.startedAtMs;
  const ended = source.endedAtMs;
  if (ended === undefined || ended <= started + 500) {
    return { ...source, startMs: started, endMs: started + mediaMs, mediaMs, lagMs: 0, stretch: 1 };
  }
  const wallMs = ended - started;
  if (mediaMs + 500 >= wallMs) {
    return { ...source, startMs: started, endMs: ended, mediaMs, lagMs: 0, stretch: wallMs / mediaMs };
  }
  return { ...source, startMs: started, endMs: ended, mediaMs, lagMs: 0, stretch: 1 };
}

export function mergeCuts(cuts: WallCut[]): WallCut[] {
  const sorted = [...cuts].filter((cut) => cut.endMs - cut.startMs > 200).sort((left, right) => left.startMs - right.startMs);
  const merged: WallCut[] = [];
  for (const cut of sorted) {
    const last = merged.at(-1);
    if (last && cut.startMs <= last.endMs + 50) {
      last.endMs = Math.max(last.endMs, cut.endMs);
      if (last.label === 'removed' && cut.label) last.label = cut.label;
      continue;
    }
    merged.push({ ...cut });
  }
  return merged;
}

/** The picture opens when the first seed entry has finished, including the pad after it. */
export function timelineOrigin(androidStartMs: number, revealAtMs: number | undefined, cuts: WallCut[]): number {
  let origin = revealAtMs ?? androidStartMs;
  let moved = true;
  while (moved) {
    moved = false;
    for (const cut of cuts) {
      if (cut.startMs <= origin && cut.endMs > origin) {
        origin = cut.endMs;
        moved = true;
      }
    }
  }
  return Math.max(origin, androidStartMs);
}

export function timelineSpans(originMs: number, endMs: number, cuts: WallCut[]): Span[] {
  const visible = mergeCuts(
    cuts
      .map((cut) => ({
        ...cut,
        startMs: Math.max(cut.startMs, originMs),
        endMs: Math.min(cut.endMs, endMs),
      }))
      .filter((cut) => cut.endMs - cut.startMs > 200),
  );
  const spans: Span[] = [];
  let cursor = originMs;
  for (const cut of visible) {
    if (cut.startMs > cursor + 50) spans.push({ kind: 'keep', startMs: cursor, endMs: cut.startMs });
    if (cut.startMs > originMs + 200) {
      spans.push({ kind: 'card', startMs: cut.startMs, endMs: cut.endMs, label: cut.label });
    }
    cursor = Math.max(cursor, cut.endMs);
  }
  if (endMs > cursor + 50) spans.push({ kind: 'keep', startMs: cursor, endMs: endMs });
  return spans;
}

/** Output time of a wall-clock instant, after the same cuts and title cards as the picture. */
export function outputTimeMs(wallMs: number, originMs: number, cuts: WallCut[]): number {
  const spans = timelineSpans(originMs, Math.max(wallMs, originMs), cuts);
  let elapsed = 0;
  for (const span of spans) {
    if (span.kind === 'card') {
      if (wallMs >= span.endMs) {
        elapsed += 1000;
        continue;
      }
      return elapsed;
    }
    if (wallMs <= span.startMs) return elapsed;
    if (wallMs < span.endMs) return elapsed + (wallMs - span.startMs);
    elapsed += span.endMs - span.startMs;
  }
  return elapsed;
}

type Piece =
  | { kind: 'blank'; duration: number; wallStartMs: number; caption?: string }
  | { kind: 'card'; duration: number; label: string }
  | { kind: 'media'; input: number; start: number; end: number; wallStartMs: number; caption?: string };

export function fillSpan(span: Span, tracks: Anchored[]): Piece[] {
  if (span.kind === 'card') return [{ kind: 'card', duration: 1, label: span.label }];
  const covering = tracks
    .map((track, input) => ({ track, input }))
    .filter(({ track }) => track.endMs > span.startMs && track.startMs < span.endMs);
  const points = new Set<number>([span.startMs, span.endMs]);
  for (const { track } of covering) {
    if (track.startMs > span.startMs && track.startMs < span.endMs) points.add(track.startMs);
    if (track.endMs > span.startMs && track.endMs < span.endMs) points.add(track.endMs);
  }
  const boundaries = [...points].sort((left, right) => left - right);
  const segments: { from: number; to: number; active?: { track: Anchored; input: number } }[] = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const from = boundaries[index];
    const to = boundaries[index + 1];
    if (to <= from) continue;
    const mid = (from + to) / 2;
    const active = covering
      .filter(({ track }) => track.startMs <= mid && track.endMs >= mid)
      .sort((left, right) => right.track.startMs - left.track.startMs || right.input - left.input)[0];
    const previous = segments[segments.length - 1];
    if (previous && previous.active?.input === active?.input) {
      previous.to = to;
      continue;
    }
    segments.push({ from, to, active });
  }
  const pieces: Piece[] = [];
  for (const { from, to, active } of segments) {
    if (to - from <= 40) continue;
    if (!active) {
      pieces.push({ kind: 'blank', duration: (to - from) / 1000, wallStartMs: from });
      continue;
    }
    // setpts stretches the file onto [track.startMs, track.endMs] before trim.
    pieces.push({
      kind: 'media',
      input: active.input,
      start: (from - active.track.startMs) / 1000,
      end: (to - active.track.startMs) / 1000,
      wallStartMs: from,
      caption: active.track.label,
    });
  }
  return pieces;
}

function ffmpegText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function clockFilter(
  font: string | undefined,
  epochSeconds: number,
  caption?: string,
): string {
  if (!font) return '';
  const baseEpoch = Math.floor(epochSeconds);
  const clock = `drawtext=fontfile='${ffmpegText(font)}':text='%{pts\\:gmtime\\:${baseEpoch}\\:%H\\\\\\:%M\\\\\\:%S}':x=w-tw-16:y=h-th-14:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=8`;
  const label = caption
    ? `,drawtext=fontfile='${ffmpegText(font)}':text='${ffmpegText(caption)}':x=16:y=h-th-14:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=8`
    : '';
  return `,${clock}${label}`;
}

export async function renderTimeline(options: {
  inputs: Anchored[];
  spans: Span[];
  output: string;
  width: number;
  height: number;
  half: ClockQrHalf;
  font?: string;
}): Promise<boolean> {
  const pieces = options.spans.flatMap((span) => fillSpan(span, options.inputs));
  if (pieces.length === 0) return false;
  const mediaUses = new Map<number, number>();
  for (const piece of pieces) {
    if (piece.kind === 'media') mediaUses.set(piece.input, (mediaUses.get(piece.input) ?? 0) + 1);
  }
  const chains: string[] = [];
  const splitIndex = new Map<number, number>();
  for (const [input, count] of mediaUses) {
    const stretch = options.inputs[input]?.stretch ?? 1;
    const labels = Array.from({ length: count }, (_, index) => `[i${input}x${index}]`).join('');
    const stretchFilter = `setpts=PTS*${stretch.toFixed(6)}`;
    chains.push(
      count === 1
        ? `[${input}:v]${stretchFilter}[i${input}x0]`
        : `[${input}:v]${stretchFilter},split=${count}${labels}`,
    );
    splitIndex.set(input, 0);
  }

  const qrDir = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-qr-'));
  try {
    const qrInputs: Array<{ pattern: string }> = [];
    const concat: string[] = [];
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index];
      const label = `[p${index}]`;
      concat.push(label);
      if (piece.kind === 'card') {
        const title = piece.label && options.font
          ? `,drawtext=fontfile='${ffmpegText(options.font)}':text='${ffmpegText(piece.label)}':x=(w-text_w)/2:y=(h-text_h)/2:fontsize=32:fontcolor=white`
          : '';
        chains.push(
          `color=c=0x111111:s=${options.width}x${options.height}:d=${piece.duration.toFixed(3)}:r=15,format=yuv420p${title}${label}`,
        );
        continue;
      }

      const durationSec = piece.kind === 'blank' ? piece.duration : piece.end - piece.start;
      const qrInputIndex = options.inputs.length + qrInputs.length;
      const qrSeq = await generateClockQrSequence(
        qrDir,
        `p${index}`,
        options.half,
        piece.wallStartMs / 1000,
        durationSec,
      );
      qrInputs.push({ pattern: qrSeq.pattern });

      const baseLabel = `[b${index}]`;
      const drawn = clockFilter(options.font, piece.wallStartMs / 1000, piece.caption);
      if (piece.kind === 'blank') {
        chains.push(
          `color=c=0x111111:s=${options.width}x${options.height}:d=${piece.duration.toFixed(3)}:r=15,format=yuv420p${drawn}${baseLabel}`,
        );
      } else {
        const slot = splitIndex.get(piece.input) ?? 0;
        splitIndex.set(piece.input, slot + 1);
        const duration = durationSec.toFixed(3);
        // trim ends at the last frame it is given. A timestamp hole before that end used to
        // shorten the piece and slide every later frame forward. Pad back out to the wall-clock length.
        chains.push(
          `[i${piece.input}x${slot}]trim=start=${piece.start.toFixed(3)}:end=${piece.end.toFixed(3)},setpts=PTS-STARTPTS,fps=15,tpad=stop_mode=clone:stop_duration=${duration},trim=duration=${duration},scale=${options.width}:${options.height}:force_original_aspect_ratio=decrease,pad=${options.width}:${options.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p${drawn}${baseLabel}`,
        );
      }
      chains.push(
        `${baseLabel}[${qrInputIndex}:v]overlay=x=W-w-${QR_MARGIN_RIGHT}:y=H-h-${QR_OFFSET_FROM_BOTTOM}:eof_action=repeat:shortest=1${label}`,
      );
    }
    chains.push(`${concat.join('')}concat=n=${concat.length}:v=1:a=0[v]`);
    const args = ['-y'];
    for (const input of options.inputs) args.push('-i', input.file);
    for (const qr of qrInputs) args.push('-framerate', '1', '-i', qr.pattern);
    args.push(
      '-filter_complex', chains.join(';'),
      '-map', '[v]',
      '-an',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      options.output,
    );
    const result = run('ffmpeg', args);
    if (!result.ok) {
      console.warn(`ffmpeg could not render ${path.basename(options.output)}. ${result.stderr.trim().split('\n').slice(-6).join(' ')}`);
      return false;
    }
    return fs.existsSync(options.output) && fs.statSync(options.output).size > 0;
  } finally {
    fs.rmSync(qrDir, { recursive: true, force: true });
  }
}

export function sideWidth(file: string, height = 720): number {
  const size = probeSize(file);
  if (!size) return 640;
  return Math.max(2, Math.round((size.width / size.height) * height / 2) * 2);
}
