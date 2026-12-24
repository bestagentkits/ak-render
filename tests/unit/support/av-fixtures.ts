/**
 * Tiny synthetic WebM, Ogg and MP3 files built at test time: headers only,
 * with just enough structure for the hosted media header probes. No real
 * audio or video is encoded, and nothing is read from disk.
 */

const bytes = (...parts: (number[] | Uint8Array)[]): number[] => parts.flatMap((part) => [...part]);
const text = (value: string): number[] => [...new TextEncoder().encode(value)];
const be = (value: number, length: number): number[] => {
  const out: number[] = [];
  let rest = value;
  for (let index = 0; index < length; index += 1) {
    out.unshift(rest % 256);
    rest = Math.floor(rest / 256);
  }
  return out;
};
const le = (value: number, length: number): number[] => be(value, length).reverse();

// --- EBML / WebM -----------------------------------------------------------

/** An element ID as written (marker bits included). */
const id = (value: number): number[] =>
  be(value, value > 0xffffff ? 4 : value > 0xffff ? 3 : value > 0xff ? 2 : 1);
/** A size vint of 8 bytes; `undefined` writes the unknown size. */
const size = (value: number | undefined): number[] =>
  value === undefined ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff] : [0x01, ...be(value, 7)];
const element = (elementId: number, body: number[], unknownSize = false): number[] => [
  ...id(elementId),
  ...size(unknownSize ? undefined : body.length),
  ...body,
];
const float64 = (value: number): number[] => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return [...new Uint8Array(view.buffer)];
};
/** A SimpleBlock on track 1 at a relative time. */
const simpleBlock = (relative: number): number[] =>
  element(0xa3, [0x81, ...be(relative < 0 ? relative + 0x10000 : relative, 2), 0x80, 0, 0, 0]);

export interface WebmOptions {
  docType?: string;
  /** Info/Duration in timestamp-scale units (ms at the default scale); omitted when undefined. */
  durationUnits?: number;
  scale?: number;
  video?: [number, number];
  /** Clusters: their timestamp and the relative times of their blocks. */
  clusters?: { at: number; blocks: number[] }[];
  /** Write the Segment and Clusters with unknown sizes, as MediaRecorder does. */
  live?: boolean;
}

export function webm(options: WebmOptions = {}): Uint8Array {
  const header = element(0x1a45dfa3, [...element(0x4282, text(options.docType ?? 'webm'))]);
  const info = element(0x1549a966, [
    ...element(0x2ad7b1, be(options.scale ?? 1_000_000, 4)),
    ...(options.durationUnits === undefined ? [] : element(0x4489, float64(options.durationUnits))),
  ]);
  const video = options.video;
  const tracks = element(0x1654ae6b, [
    ...element(0xae, [
      ...element(0xd7, [1]),
      ...element(0x83, [video === undefined ? 2 : 1]),
      ...(video === undefined
        ? []
        : element(0xe0, [...element(0xb0, be(video[0], 2)), ...element(0xba, be(video[1], 2))])),
    ]),
  ]);
  const clusters = (options.clusters ?? []).flatMap((cluster) =>
    element(
      0x1f43b675,
      [
        ...element(0xe7, be(cluster.at, 4)),
        ...cluster.blocks.flatMap((relative) => simpleBlock(relative)),
      ],
      options.live === true,
    ),
  );
  const segment = element(0x18538067, [...info, ...tracks, ...clusters], options.live === true);
  return new Uint8Array([...header, ...segment]);
}

// --- Ogg ---------------------------------------------------------------------

/** One Ogg page holding one packet (no CRC: the probe does not check it). */
export function oggPage(serial: number, granule: bigint, packet: number[], flags = 0): number[] {
  const lacing: number[] = [];
  let rest = packet.length;
  while (rest >= 255) {
    lacing.push(255);
    rest -= 255;
  }
  lacing.push(rest);
  const low = Number(granule & 0xffffffffn);
  const high = Number((granule >> 32n) & 0xffffffffn);
  return bytes(
    text('OggS'),
    [0, flags],
    le(low, 4),
    le(high, 4),
    le(serial, 4),
    le(0, 4),
    le(0, 4),
    [lacing.length],
    lacing,
    packet,
  );
}

export const vorbisId = (rate: number): number[] =>
  bytes(
    [1],
    text('vorbis'),
    le(0, 4),
    [2],
    le(rate, 4),
    le(0, 4),
    le(128_000, 4),
    le(0, 4),
    [0xb8, 1],
  );

export const opusHead = (preSkip: number): number[] =>
  bytes(text('OpusHead'), [1, 2], le(preSkip, 2), le(48_000, 4), le(0, 2), [0]);

export function theoraId(width: number, height: number, fps: number, shift: number): number[] {
  const flags = (0 << 10) | (shift << 5);
  return bytes(
    [0x80],
    text('theora'),
    [3, 2, 1],
    be(Math.ceil(width / 16), 2),
    be(Math.ceil(height / 16), 2),
    be(width, 3),
    be(height, 3),
    [0, 0],
    be(fps, 4),
    be(1, 4),
    be(1, 3),
    be(1, 3),
    [0],
    be(0, 3),
    be(flags, 2),
  );
}

export const NO_GRANULE = 0xffffffffffffffffn;

/** A single-stream Ogg file: the BOS id page, a comment page, and a last page at `granule`. */
export function ogg(id: number[], granule: bigint, serial = 7): Uint8Array {
  return new Uint8Array([
    ...oggPage(serial, 0n, id, 0x02),
    ...oggPage(serial, NO_GRANULE, [3, ...text('comment')]),
    ...oggPage(serial, granule, new Array(40).fill(0x55), 0x04),
  ]);
}

// --- MP3 ---------------------------------------------------------------------

/** One MPEG-1 Layer III frame header at 128 kb/s, 44.1 kHz, stereo: 417 bytes long. */
export function mp3Frame(fill = 0): number[] {
  return [0xff, 0xfb, 0x90, 0x00, ...new Array(417 - 4).fill(fill)];
}

/** An MPEG-1 Layer III frame carrying a Xing (or Info) header that claims `frames`. */
export function xingFrame(frames: number, tag: 'Xing' | 'Info' = 'Xing'): number[] {
  const frame = mp3Frame();
  const at = 4 + 32;
  const header = [...text(tag), ...be(1, 4), ...be(frames, 4)];
  frame.splice(at, header.length, ...header);
  return frame;
}

export function id3(payload = 20): number[] {
  return [...text('ID3'), 4, 0, 0, 0, 0, 0, payload, ...new Array(payload).fill(0)];
}

export function mp3(frames: number, options: { xing?: number; tag?: boolean } = {}): Uint8Array {
  const out: number[] = [...id3()];
  if (options.xing !== undefined) out.push(...xingFrame(options.xing));
  for (let index = 0; index < frames; index += 1) out.push(...mp3Frame(index % 251));
  if (options.tag === true) out.push(...text('TAG'), ...new Array(125).fill(0));
  return new Uint8Array(out);
}

/** Duration of `frames` MPEG-1 Layer III frames at 44.1 kHz, in ms (as the probe rounds it). */
export const mp3Ms = (frames: number): number => Math.round(((frames * 1152) / 44_100) * 1000);
