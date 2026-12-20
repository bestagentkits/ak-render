/**
 * Header probes for the audio and video containers the hosted media adapter
 * takes beyond ISO BMFF and WAV (#334): WebM/Matroska, Ogg (Vorbis, Opus,
 * Theora) and MP3.
 *
 * Each probe reads container structure only: element, page and frame
 * headers, never a decoded sample. Each keeps the longest of every claim a
 * file makes, so no single header field can understate a file's play time:
 *
 * - WebM: the larger of `Info/Duration` and the start of the last block
 *   (cluster timestamp plus the block's relative time), so a MediaRecorder
 *   file without `Duration` is still measured, and a `Duration` that
 *   understates the clusters is overruled. Picture size is the largest
 *   `PixelWidth`/`PixelHeight` of any video track.
 * - Ogg: per logical stream, the last granule position over the stream's
 *   rate (Vorbis sample rate, Opus 48 kHz less pre-skip, Theora frames over
 *   its frame rate); the longest stream wins. A stream of any other codec is
 *   unreadable. Theora's picture size comes from its identification header.
 * - MP3: every frame header is walked and its samples counted, and a
 *   Xing/Info or VBRI frame count is compared; the larger wins.
 *
 * Bounded. Every probe counts the headers it reads against `steps`, and a
 * file that needs more is refused as too complex (`'steps'`), so a crafted
 * file cannot make the walk long. The Workers runtime freezes its clocks
 * while code runs, so this step cap, not a timer, is the probe's CPU budget.
 * Bytes are bounded by the caller: the probe only reads the buffer it is
 * given, which the upload and job budgets already cap.
 *
 * Pure functions over bytes; no Node built-in, no binding, no native code.
 */

/** What a probe read; `undefined` fields were not in the file. */
export interface AvFacts {
  durationMs: number;
  width?: number;
  height?: number;
}

/** Why a probe gave up: the structure was broken or unknown, or reading it needs more steps than allowed. */
export type AvProbeFailure = 'unreadable' | 'steps';

export type AvProbeResult = { ok: true; facts: AvFacts } | { ok: false; failure: AvProbeFailure };

/** Header reads one probe may make before it gives up. */
export const AV_PROBE_STEPS = 2_000_000;

class StepBudget {
  private used = 0;
  constructor(private readonly limit: number) {}
  /** Count one header read; false once the budget is spent. */
  take(): boolean {
    this.used += 1;
    return this.used <= this.limit;
  }
}

class OutOfSteps extends Error {}
class Unreadable extends Error {}

const u16be = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number): number => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24be = (b: Uint8Array, at: number): number =>
  ((b[at] ?? 0) << 16) | ((b[at + 1] ?? 0) << 8) | (b[at + 2] ?? 0);
const u32be = (b: Uint8Array, at: number): number =>
  ((b[at] ?? 0) * 0x1000000) + (((b[at + 1] ?? 0) << 16) | ((b[at + 2] ?? 0) << 8) | (b[at + 3] ?? 0));
const u32le = (b: Uint8Array, at: number): number =>
  (b[at] ?? 0) + ((b[at + 1] ?? 0) << 8) + ((b[at + 2] ?? 0) << 16) + (b[at + 3] ?? 0) * 0x1000000;
const ascii = (b: Uint8Array, at: number, text: string): boolean => {
  for (let index = 0; index < text.length; index += 1) {
    if (b[at + index] !== text.charCodeAt(index)) return false;
  }
  return true;
};

function run(probe: (steps: StepBudget) => AvFacts | undefined, limit: number | undefined): AvProbeResult {
  try {
    const facts = probe(new StepBudget(limit ?? AV_PROBE_STEPS));
    if (facts === undefined || !Number.isFinite(facts.durationMs) || facts.durationMs <= 0) {
      return { ok: false, failure: 'unreadable' };
    }
    return { ok: true, facts };
  } catch (error) {
    if (error instanceof OutOfSteps) return { ok: false, failure: 'steps' };
    if (error instanceof Unreadable) return { ok: false, failure: 'unreadable' };
    throw error;
  }
}

function step(steps: StepBudget): void {
  if (!steps.take()) throw new OutOfSteps();
}

// ---------------------------------------------------------------------------
// WebM / Matroska (EBML)
// ---------------------------------------------------------------------------

const EBML = {
  header: 0x1a45dfa3,
  docType: 0x4282,
  segment: 0x18538067,
  info: 0x1549a966,
  timestampScale: 0x2ad7b1,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  video: 0xe0,
  pixelWidth: 0xb0,
  pixelHeight: 0xba,
  cluster: 0x1f43b675,
  timestamp: 0xe7,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
} as const;

/** Elements that may sit inside a Cluster; anything else ends an unknown-size Cluster. */
const CLUSTER_CHILDREN: ReadonlySet<number> = new Set([
  EBML.timestamp,
  EBML.simpleBlock,
  EBML.blockGroup,
  0xa7, // Position
  0xab, // PrevSize
  0x5854, // SilentTracks
  0xaf, // EncryptedBlock
  0xec, // Void
  0xbf, // CRC-32
]);

interface Element {
  id: number;
  /** Where the body starts. */
  body: number;
  /** Where the element ends; `undefined` for an unknown size. */
  end: number | undefined;
}

/** A variable-length integer: its value (marker kept for ids) and its length. */
function vint(b: Uint8Array, at: number, keepMarker: boolean): { value: number; length: number; allOnes: boolean } {
  const first = b[at];
  if (first === undefined || first === 0) throw new Unreadable();
  let length = 1;
  while ((first & (0x80 >> (length - 1))) === 0) length += 1;
  if (length > 8 || at + length > b.length) throw new Unreadable();
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = (first & (0xff >> length)) === 0xff >> length;
  for (let index = 1; index < length; index += 1) {
    const byte = b[at + index] ?? 0;
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, allOnes };
}

function readElement(b: Uint8Array, at: number, limit: number, steps: StepBudget): Element {
  step(steps);
  const id = vint(b, at, true);
  if (id.length > 4) throw new Unreadable();
  const size = vint(b, at + id.length, false);
  const body = at + id.length + size.length;
  if (size.allOnes) return { id: id.value, body, end: undefined };
  const end = body + size.value;
  if (end > limit) throw new Unreadable();
  return { id: id.value, body, end };
}

function uint(b: Uint8Array, element: Element): number {
  const end = element.end ?? element.body;
  if (end - element.body > 8) throw new Unreadable();
  let value = 0;
  for (let at = element.body; at < end; at += 1) value = value * 256 + (b[at] ?? 0);
  return value;
}

function float(b: Uint8Array, element: Element): number {
  const length = (element.end ?? element.body) - element.body;
  const view = new DataView(b.buffer, b.byteOffset + element.body, length);
  if (length === 4) return view.getFloat32(0);
  if (length === 8) return view.getFloat64(0);
  if (length === 0) return 0;
  throw new Unreadable();
}

/** Children of a known-size element. */
function* children(b: Uint8Array, parent: Element, steps: StepBudget): Generator<Element> {
  const end = parent.end;
  if (end === undefined) throw new Unreadable();
  let at = parent.body;
  while (at < end) {
    const child = readElement(b, at, end, steps);
    if (child.end === undefined) throw new Unreadable();
    yield child;
    at = child.end;
  }
}

/** The relative time of a Block or SimpleBlock: a track number vint, then a signed 16-bit time. */
function blockTime(b: Uint8Array, element: Element): number {
  const track = vint(b, element.body, false);
  const at = element.body + track.length;
  if (at + 2 > (element.end ?? at)) throw new Unreadable();
  const raw = u16be(b, at);
  return raw >= 0x8000 ? raw - 0x10000 : raw;
}

function webmFacts(b: Uint8Array, steps: StepBudget): AvFacts | undefined {
  const header = readElement(b, 0, b.length, steps);
  if (header.id !== EBML.header || header.end === undefined) return undefined;
  let docType = '';
  for (const child of children(b, header, steps)) {
    if (child.id === EBML.docType) {
      docType = new TextDecoder().decode(b.subarray(child.body, child.end)).replace(/\0+$/u, '');
    }
  }
  if (docType !== 'webm' && docType !== 'matroska') return undefined;
  const segment = readElement(b, header.end, b.length, steps);
  if (segment.id !== EBML.segment) return undefined;
  const segmentEnd = segment.end ?? b.length;

  let scale = 1_000_000;
  let declaredUnits: number | undefined;
  let lastBlockUnits: number | undefined;
  let width = 0;
  let height = 0;
  let at = segment.body;
  while (at < segmentEnd) {
    const element = readElement(b, at, segmentEnd, steps);
    if (element.id === EBML.cluster) {
      let clusterTime: number | undefined;
      let inner = element.body;
      const clusterEnd = element.end ?? segmentEnd;
      while (inner < clusterEnd) {
        const child = readElement(b, inner, clusterEnd, steps);
        if (element.end === undefined && !CLUSTER_CHILDREN.has(child.id)) break;
        if (child.end === undefined) throw new Unreadable();
        if (child.id === EBML.timestamp) clusterTime = uint(b, child);
        const blocks =
          child.id === EBML.simpleBlock
            ? [child]
            : child.id === EBML.blockGroup
              ? [...children(b, child, steps)].filter((part) => part.id === EBML.block)
              : [];
        for (const block of blocks) {
          if (clusterTime === undefined) throw new Unreadable();
          const units = clusterTime + blockTime(b, block);
          lastBlockUnits = Math.max(lastBlockUnits ?? 0, units);
        }
        inner = child.end;
      }
      at = element.end ?? inner;
      continue;
    }
    if (element.end === undefined) throw new Unreadable();
    if (element.id === EBML.info) {
      for (const child of children(b, element, steps)) {
        if (child.id === EBML.timestampScale) scale = uint(b, child);
        if (child.id === EBML.duration) declaredUnits = float(b, child);
      }
    }
    if (element.id === EBML.tracks) {
      for (const entry of children(b, element, steps)) {
        if (entry.id !== EBML.trackEntry) continue;
        for (const part of children(b, entry, steps)) {
          if (part.id !== EBML.video) continue;
          for (const video of children(b, part, steps)) {
            if (video.id === EBML.pixelWidth) width = Math.max(width, uint(b, video));
            if (video.id === EBML.pixelHeight) height = Math.max(height, uint(b, video));
          }
        }
      }
    }
    at = element.end;
  }
  if (scale <= 0) return undefined;
  const units = Math.max(declaredUnits ?? 0, lastBlockUnits ?? 0);
  if (!Number.isFinite(units) || units <= 0) return undefined;
  return {
    durationMs: Math.round((units * scale) / 1_000_000),
    ...(width > 0 && height > 0 ? { width, height } : {}),
  };
}

// ---------------------------------------------------------------------------
// Ogg
// ---------------------------------------------------------------------------

interface OggStream {
  codec: 'vorbis' | 'opus' | 'theora';
  /** Samples (or Theora frames, as numerator / denominator) per second. */
  rate: number;
  /** Opus pre-skip, in 48 kHz samples. */
  preSkip: number;
  /** Theora: frame rate denominator and keyframe shift. */
  frameDenominator: number;
  shift: number;
  /** The last granule position a page of this stream ended a packet with. */
  granule: bigint | undefined;
}

function identify(body: Uint8Array): Omit<OggStream, 'granule'> & { width?: number; height?: number } {
  if (body[0] === 1 && ascii(body, 1, 'vorbis') && body.length >= 16) {
    const rate = u32le(body, 12);
    if (rate === 0) throw new Unreadable();
    return { codec: 'vorbis', rate, preSkip: 0, frameDenominator: 1, shift: 0 };
  }
  if (ascii(body, 0, 'OpusHead') && body.length >= 19) {
    return { codec: 'opus', rate: 48_000, preSkip: u16le(body, 10), frameDenominator: 1, shift: 0 };
  }
  if (body[0] === 0x80 && ascii(body, 1, 'theora') && body.length >= 42) {
    const numerator = u32be(body, 22);
    const denominator = u32be(body, 26);
    if (numerator === 0 || denominator === 0) throw new Unreadable();
    return {
      codec: 'theora',
      rate: numerator,
      frameDenominator: denominator,
      preSkip: 0,
      shift: (u16be(body, 40) >> 5) & 0x1f,
      width: u24be(body, 14),
      height: u24be(body, 17),
    };
  }
  throw new Unreadable();
}

function oggFacts(b: Uint8Array, steps: StepBudget): AvFacts | undefined {
  const streams = new Map<number, OggStream>();
  let width = 0;
  let height = 0;
  let at = 0;
  while (at < b.length) {
    step(steps);
    if (!ascii(b, at, 'OggS') || b[at + 4] !== 0 || at + 27 > b.length) throw new Unreadable();
    const flags = b[at + 5] ?? 0;
    const low = u32le(b, at + 6);
    const high = u32le(b, at + 10);
    const serial = u32le(b, at + 14);
    const segments = b[at + 26] ?? 0;
    const tableEnd = at + 27 + segments;
    if (tableEnd > b.length) throw new Unreadable();
    let bodyLength = 0;
    for (let index = at + 27; index < tableEnd; index += 1) bodyLength += b[index] ?? 0;
    const body = tableEnd;
    const end = body + bodyLength;
    if (end > b.length) throw new Unreadable();
    let stream = streams.get(serial);
    if ((flags & 0x02) !== 0) {
      if (stream !== undefined) throw new Unreadable();
      const identified = identify(b.subarray(body, end));
      if (identified.width !== undefined && identified.height !== undefined) {
        width = Math.max(width, identified.width);
        height = Math.max(height, identified.height);
      }
      stream = {
        codec: identified.codec,
        rate: identified.rate,
        preSkip: identified.preSkip,
        frameDenominator: identified.frameDenominator,
        shift: identified.shift,
        granule: undefined,
      };
      streams.set(serial, stream);
    }
    if (stream === undefined) throw new Unreadable();
    // -1 (all ones) means no packet ends on this page.
    if (!(low === 0xffffffff && high === 0xffffffff)) {
      const granule = (BigInt(high) << 32n) | BigInt(low);
      if (stream.granule === undefined || granule > stream.granule) stream.granule = granule;
    }
    at = end;
  }
  let durationMs = 0;
  for (const stream of streams.values()) {
    if (stream.granule === undefined) continue;
    let seconds: number;
    if (stream.codec === 'theora') {
      const shift = BigInt(stream.shift);
      const frames = (stream.granule >> shift) + (stream.granule & ((1n << shift) - 1n));
      seconds = (Number(frames) * stream.frameDenominator) / stream.rate;
    } else {
      seconds = Math.max(0, Number(stream.granule) - stream.preSkip) / stream.rate;
    }
    durationMs = Math.max(durationMs, Math.round(seconds * 1000));
  }
  if (streams.size === 0) return undefined;
  return { durationMs, ...(width > 0 && height > 0 ? { width, height } : {}) };
}

// ---------------------------------------------------------------------------
// MP3 (MPEG audio layers I-III)
// ---------------------------------------------------------------------------

const BITRATES: Record<string, readonly number[]> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SAMPLE_RATES: Record<number, readonly number[]> = {
  3: [44_100, 48_000, 32_000], // MPEG-1
  2: [22_050, 24_000, 16_000], // MPEG-2
  0: [11_025, 12_000, 8_000], // MPEG-2.5
};

interface MpegFrame {
  length: number;
  samples: number;
  sampleRate: number;
  /** MPEG-1 (true) or 2/2.5; mono (true) or not: where a Xing header sits. */
  mpeg1: boolean;
  mono: boolean;
}

function mpegFrame(b: Uint8Array, at: number): MpegFrame | undefined {
  if (at + 4 > b.length) return undefined;
  const b1 = b[at + 1] ?? 0;
  const b2 = b[at + 2] ?? 0;
  const b3 = b[at + 3] ?? 0;
  if (b[at] !== 0xff || (b1 & 0xe0) !== 0xe0) return undefined;
  const version = (b1 >> 3) & 3;
  const layerBits = (b1 >> 1) & 3;
  if (version === 1 || layerBits === 0) return undefined;
  const layer = 4 - layerBits;
  const bitrateIndex = b2 >> 4;
  const rateIndex = (b2 >> 2) & 3;
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return undefined;
  const mpeg1 = version === 3;
  const kbps = BITRATES[`${mpeg1 ? 1 : 2}-${layer}`]?.[bitrateIndex] ?? 0;
  const sampleRate = SAMPLE_RATES[version]?.[rateIndex] ?? 0;
  if (kbps === 0 || sampleRate === 0) return undefined;
  const padding = (b2 >> 1) & 1;
  const bitrate = kbps * 1000;
  let length: number;
  let samples: number;
  if (layer === 1) {
    length = (Math.floor((12 * bitrate) / sampleRate) + padding) * 4;
    samples = 384;
  } else if (layer === 2 || mpeg1) {
    length = Math.floor((144 * bitrate) / sampleRate) + padding;
    samples = 1152;
  } else {
    length = Math.floor((72 * bitrate) / sampleRate) + padding;
    samples = 576;
  }
  if (length < 4) return undefined;
  return { length, samples, sampleRate, mpeg1, mono: b3 >> 6 === 3 };
}

/** The frame count a Xing/Info or VBRI header in the first frame claims, if any. */
function vbrFrames(b: Uint8Array, at: number, frame: MpegFrame): number | undefined {
  const side = frame.mpeg1 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
  const xing = at + 4 + side;
  if (ascii(b, xing, 'Xing') || ascii(b, xing, 'Info')) {
    const flags = u32be(b, xing + 4);
    return (flags & 1) === 1 ? u32be(b, xing + 8) : 0;
  }
  if (ascii(b, at + 36, 'VBRI')) return u32be(b, at + 36 + 14);
  return undefined;
}

/** Bytes outside frames a file may hold, once its audio is established, before it is unreadable. */
const MP3_MAX_JUNK = 64 * 1024;

/**
 * Consecutive valid frames that establish a file as MPEG audio. Until then a
 * byte outside a frame is unreadable, so one plausible header followed by
 * arbitrary bytes is never taken for audio.
 */
const MP3_MIN_RUN = 3;

function mp3Facts(b: Uint8Array, steps: StepBudget): AvFacts | undefined {
  let at = 0;
  // One or more ID3v2 tags first.
  while (ascii(b, at, 'ID3')) {
    step(steps);
    if (at + 10 > b.length) throw new Unreadable();
    // The size is synchsafe: a set high bit in any of its bytes is not a valid tag.
    for (let index = 6; index < 10; index += 1) if (((b[at + index] ?? 0) & 0x80) !== 0) throw new Unreadable();
    const size = ((b[at + 6] ?? 0) << 21) | ((b[at + 7] ?? 0) << 14) | ((b[at + 8] ?? 0) << 7) | (b[at + 9] ?? 0);
    const footer = ((b[at + 5] ?? 0) & 0x10) !== 0 ? 10 : 0;
    at += 10 + size + footer;
  }
  let seconds = 0;
  let frames = 0;
  let claimed: number | undefined;
  let claimedSeconds = 0;
  let junk = 0;
  let run = 0;
  let established = false;
  while (at < b.length) {
    step(steps);
    const frame = mpegFrame(b, at);
    if (frame !== undefined && at + frame.length <= b.length) {
      run += 1;
      if (run >= MP3_MIN_RUN) established = true;
      if (frames === 0 && claimed === undefined) {
        claimed = vbrFrames(b, at, frame);
        if (claimed !== undefined) {
          claimedSeconds = (claimed * frame.samples) / frame.sampleRate;
          // The Xing/Info/VBRI frame itself carries no audio.
          at += frame.length;
          continue;
        }
      }
      seconds += frame.samples / frame.sampleRate;
      frames += 1;
      at += frame.length;
      continue;
    }
    // Trailing tags end the audio.
    if (ascii(b, at, 'TAG') && b.length - at === 128) break;
    if (ascii(b, at, 'APETAGEX') || ascii(b, at, 'LYRICS')) break;
    if (!established) throw new Unreadable();
    run = 0;
    junk += 1;
    if (junk > MP3_MAX_JUNK) throw new Unreadable();
    at += 1;
  }
  if (frames === 0) return undefined;
  return { durationMs: Math.round(Math.max(seconds, claimedSeconds) * 1000) };
}

// ---------------------------------------------------------------------------

export function probeWebm(bytes: Uint8Array, limit?: number): AvProbeResult {
  return run((steps) => webmFacts(bytes, steps), limit);
}

export function probeOgg(bytes: Uint8Array, limit?: number): AvProbeResult {
  return run((steps) => oggFacts(bytes, steps), limit);
}

export function probeMp3(bytes: Uint8Array, limit?: number): AvProbeResult {
  return run((steps) => mp3Facts(bytes, steps), limit);
}
