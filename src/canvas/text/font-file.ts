/** Reads what line layout needs from a font: coverage, advances, metrics and rights. */
import {
  FONT_LIMITS,
  type FontBudget,
  type FontDecompressors,
  FontError,
  type FontTables,
  readTables,
} from './font-container.js';
import { type Ink, variableInk } from './font-ink.js';
import { readSubstitutions, type Substitutions } from './font-variations.js';

export interface CharacterMap {
  get(codePoint: number): number | undefined;
  /** Mapped code points, in order. */
  keys(): Iterable<number>;
}

export interface ParsedFont {
  unitsPerEm: number;
  ascender: number;
  descender: number;
  /** How high and low any glyph paints at a weight; `bottom` is positive below. */
  ink(weight: number): Ink;
  /** The ink bound is an estimate, not measured from the outlines. */
  inkEstimated: boolean;
  /** `OS/2.fsType`, or undefined when the font has no `OS/2` table. */
  fsType: number | undefined;
  weightMin: number;
  weightMax: number;
  italic: boolean;
  /** Code point to glyph. */
  cmap: CharacterMap;
  /** False for a variable font without `HVAR`: advances are those of the default weight. */
  variableAdvances: boolean;
  /** Advance of the glyph drawn for `glyph` at a weight, before rounding to a whole unit. */
  advance(glyph: number, weight: number): number;
  /** Which set of weight-dependent glyph swaps applies at a weight. */
  substitutionAt(weight: number): number;
}

function need(tables: FontTables, tag: string): DataView {
  const table = tables.get(tag);
  if (!table) throw new FontError(`the font has no ${tag} table`);
  return table;
}

/** The map as two sorted arrays, a fraction of the size of a `Map`. */
function compact(map: ReadonlyMap<number, number>): CharacterMap {
  const codes = Uint32Array.from(map.keys()).sort();
  // Filled by a loop: a callback would keep `map` alive beside the arrays.
  const glyphs = new Uint32Array(codes.length);
  for (let i = 0; i < codes.length; i += 1) glyphs[i] = map.get(codes[i] as number) as number;
  return {
    keys: () => codes,
    get(codePoint) {
      let low = 0;
      let high = codes.length - 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        const found = codes[middle] as number;
        if (found === codePoint) return glyphs[middle];
        if (found < codePoint) low = middle + 1;
        else high = middle - 1;
      }
      return undefined;
    },
  };
}

function readCmap(cmap: DataView): Map<number, number> {
  const map = new Map<number, number>();
  let chosen: { at: number; format: number } | undefined;
  for (let i = 0; i < cmap.getUint16(2); i += 1) {
    const platform = cmap.getUint16(4 + i * 8);
    const at = cmap.getUint32(8 + i * 8);
    const format = cmap.getUint16(at);
    if (platform !== 3 && platform !== 0) continue;
    if (format === 12) chosen = { at, format };
    else if (format === 4 && !chosen) chosen = { at, format };
  }
  if (!chosen) throw new FontError('the font has no Unicode character map');
  let budget: number = FONT_LIMITS.codePoints;
  const spend = (): void => {
    if (--budget < 0) throw new FontError('the character map is too large');
  };
  const { at, format } = chosen;
  if (format === 12) {
    for (let g = 0; g < cmap.getUint32(at + 12); g += 1) {
      spend();
      const group = at + 16 + g * 12;
      const start = cmap.getUint32(group);
      const end = Math.min(cmap.getUint32(group + 4), 0x10ffff);
      const glyph = cmap.getUint32(group + 8);
      for (let c = start; c <= end; c += 1) {
        spend();
        map.set(c, glyph + c - start);
      }
    }
    return map;
  }
  const segments = cmap.getUint16(at + 6);
  const ends = at + 14;
  const starts = ends + segments + 2;
  const deltas = starts + segments;
  const ranges = deltas + segments;
  for (let s = 0; s < segments; s += 2) {
    const start = cmap.getUint16(starts + s);
    const end = cmap.getUint16(ends + s);
    const delta = cmap.getInt16(deltas + s);
    const range = cmap.getUint16(ranges + s);
    for (let c = start; c <= end && c !== 0xffff; c += 1) {
      spend();
      let glyph = (c + delta) & 0xffff;
      if (range !== 0) {
        const raw = cmap.getUint16(ranges + s + range + (c - start) * 2);
        glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
      }
      if (glyph) map.set(c, glyph);
    }
  }
  return map;
}

const f2dot14 = (data: DataView, at: number): number => data.getInt16(at) / 16384;
const fixed = (data: DataView, at: number): number => data.getInt32(at) / 65536;

interface Axes {
  min: number;
  def: number;
  max: number;
  index: number;
  count: number;
}

function weightAxis(fvar: DataView | undefined): Axes | undefined {
  if (!fvar) return undefined;
  const first = fvar.getUint16(4);
  const count = fvar.getUint16(8);
  const size = fvar.getUint16(10);
  if (count > 16) throw new FontError('unreasonable axis count');
  for (let index = 0; index < count; index += 1) {
    const at = first + index * size;
    if (fvar.getUint32(at) !== 0x77676874) continue; // 'wght'
    const [min, def, max] = [fixed(fvar, at + 4), fixed(fvar, at + 8), fixed(fvar, at + 12)];
    return { min, def, max, index, count };
  }
  return undefined;
}

function applyAvar(avar: DataView | undefined, axis: number, value: number): number {
  if (!avar) return value;
  let at = 8;
  for (let i = 0; i < avar.getUint16(6); i += 1) {
    const pairs = avar.getUint16(at);
    at += 2;
    if (i === axis) {
      for (let p = 1; p < pairs; p += 1) {
        const from0 = f2dot14(avar, at + (p - 1) * 4);
        const to0 = f2dot14(avar, at + (p - 1) * 4 + 2);
        const from1 = f2dot14(avar, at + p * 4);
        const to1 = f2dot14(avar, at + p * 4 + 2);
        if (value >= from0 && value <= from1)
          return from1 === from0 ? to0 : to0 + ((value - from0) / (from1 - from0)) * (to1 - to0);
      }
      return value;
    }
    at += pairs * 4;
  }
  return value;
}

/** An owned copy, so the decompressed font it came from can be freed. */
function copy(table: DataView | undefined, limit: number): DataView | undefined {
  if (!table) return undefined;
  if (table.byteLength > limit) throw new FontError('a variation table is too large');
  const bytes = new Uint8Array(table.buffer, table.byteOffset, table.byteLength);
  return new DataView(new Uint8Array(bytes).buffer);
}

function checkAvar(avar: DataView | undefined): void {
  if (!avar) return;
  let at = 8;
  for (let i = 0; i < avar.getUint16(6); i += 1) {
    at += 2 + avar.getUint16(at) * 4;
    if (at > avar.byteLength) throw new FontError('a truncated axis map');
  }
}

/** Every part of `HVAR` that `advanceDeltas` may read lies inside the table. */
function checkHvar(hvar: DataView | undefined): void {
  if (!hvar) return;
  const inside = (end: number): void => {
    if (end > hvar.byteLength) throw new FontError('a truncated advance variation table');
  };
  const store = hvar.getUint32(4);
  inside(store + 8);
  const regions = store + hvar.getUint32(store + 2);
  const items = hvar.getUint16(store + 6);
  inside(regions + 4);
  const axes = hvar.getUint16(regions);
  const count = hvar.getUint16(regions + 2);
  if (axes > 16 || count > 1024 || items > 4096)
    throw new FontError('unreasonable variation store');
  inside(regions + 4 + axes * count * 6);
  inside(store + 8 + items * 4);
  for (let i = 0; i < items; i += 1) {
    const data = store + hvar.getUint32(store + 8 + i * 4);
    inside(data + 6);
    const rows = hvar.getUint16(data);
    const wordField = hvar.getUint16(data + 2);
    const words = wordField & 0x7fff;
    const used = hvar.getUint16(data + 4);
    if (used > count || words > used) throw new FontError('malformed variation data');
    const wide = wordField & 0x8000 ? 2 : 1;
    inside(data + 6 + used * 2 + rows * (words + used) * wide);
  }
  const map = hvar.getUint32(8);
  if (map === 0) return;
  inside(map + 4);
  const format = hvar.getUint8(map);
  if (format !== 0) inside(map + 6);
  const entries = format === 0 ? hvar.getUint16(map + 2) : hvar.getUint32(map + 2);
  const size = ((hvar.getUint8(map + 1) & 0x30) >> 4) + 1;
  inside(map + (format === 0 ? 4 : 6) + entries * size);
}

/** Advance adjustment of a glyph from `HVAR` at one normalized weight. */
function advanceDeltas(hvar: DataView, coords: number[]): (glyph: number) => number {
  const store = hvar.getUint32(4);
  const mapAt = hvar.getUint32(8);
  const regions = store + hvar.getUint32(store + 2);
  const axes = hvar.getUint16(regions);
  const regionCount = hvar.getUint16(regions + 2);
  if (axes > 16 || regionCount > 1024) throw new FontError('unreasonable variation store');
  const scalars: number[] = [];
  for (let r = 0; r < regionCount; r += 1) {
    let scalar = 1;
    for (let a = 0; a < axes; a += 1) {
      const at = regions + 4 + (r * axes + a) * 6;
      const [start, peak, end] = [f2dot14(hvar, at), f2dot14(hvar, at + 2), f2dot14(hvar, at + 4)];
      const v = coords[a] ?? 0;
      if (peak === 0 || v === peak) continue;
      if (v <= start || v >= end) scalar = 0;
      else scalar *= v < peak ? (v - start) / (peak - start) : (end - v) / (end - peak);
    }
    scalars.push(scalar);
  }
  const items = hvar.getUint16(store + 6);
  const item = (outer: number, inner: number): number => {
    if (outer >= items) return 0;
    const data = store + hvar.getUint32(store + 8 + outer * 4);
    if (inner >= hvar.getUint16(data)) return 0;
    const wordField = hvar.getUint16(data + 2);
    const long = (wordField & 0x8000) !== 0;
    const words = wordField & 0x7fff;
    const count = hvar.getUint16(data + 4);
    if (count > regionCount || words > count) throw new FontError('malformed variation data');
    const big = long ? 4 : 2;
    const small = long ? 2 : 1;
    let at = data + 6 + count * 2 + inner * (words * big + (count - words) * small);
    let total = 0;
    for (let i = 0; i < count; i += 1) {
      const size = i < words ? big : small;
      const delta =
        size === 4 ? hvar.getInt32(at) : size === 2 ? hvar.getInt16(at) : hvar.getInt8(at);
      at += size;
      total += delta * (scalars[hvar.getUint16(data + 6 + i * 2)] ?? 0);
    }
    return total;
  };
  return (glyph) => {
    if (mapAt === 0) return item(0, glyph);
    const format = hvar.getUint8(mapAt);
    const entry = hvar.getUint8(mapAt + 1);
    const count = format === 0 ? hvar.getUint16(mapAt + 2) : hvar.getUint32(mapAt + 2);
    if (count === 0) return 0;
    const size = ((entry & 0x30) >> 4) + 1;
    const start = mapAt + (format === 0 ? 4 : 6) + Math.min(glyph, count - 1) * size;
    let value = 0;
    for (let i = 0; i < size; i += 1) value = value * 256 + hvar.getUint8(start + i);
    const inner = 2 ** ((entry & 0x0f) + 1);
    return item(Math.floor(value / inner), value % inner);
  };
}

/** Weights the ink bound is recorded at; between two, the larger one holds. */
function inkSamples(axis: Axes): number[] {
  const out = new Set([axis.min, axis.def, axis.max]);
  for (let w = Math.ceil(axis.min / 50) * 50; w < axis.max && out.size < 64; w += 50) out.add(w);
  return [...out].sort((a, b) => a - b);
}

function parse(
  bytes: Uint8Array,
  decompress: FontDecompressors,
  budget: FontBudget | undefined,
): ParsedFont {
  const tables = readTables(bytes, decompress, budget);
  const head = need(tables, 'head');
  const hhea = need(tables, 'hhea');
  const hmtx = need(tables, 'hmtx');
  const os2 = tables.get('OS/2');
  const unitsPerEm = head.getUint16(18);
  if (unitsPerEm < 16 || unitsPerEm > 16384) throw new FontError('unreasonable units per em');
  const long = hhea.getUint16(34);
  if (long === 0) throw new FontError('the font has no advance widths');
  // Read now: a short table is refused here, and nothing keeps the font alive.
  const widths = new Uint16Array(long);
  for (let i = 0; i < long; i += 1)
    widths[i] = hmtx.getUint16(tables.hmtxTransformed ? 1 + i * 2 : i * 4);
  const axis = weightAxis(tables.get('fvar'));
  const hvar = copy(tables.get('HVAR'), 4 * 1024 * 1024);
  const avar = copy(tables.get('avar'), 64 * 1024);
  checkHvar(hvar);
  checkAvar(avar);
  const swaps = readSubstitutions(tables.get('GSUB'));
  const coordsAt = (value: number): number[] => {
    const coords = new Array<number>(axis?.count ?? 0).fill(0);
    if (axis && value !== axis.def) {
      const span = value < axis.def ? axis.def - axis.min : axis.max - axis.def;
      const normal = applyAvar(avar, axis.index, (value - axis.def) / span);
      // Fonts store coordinates as 2.14 fixed point.
      coords[axis.index] = Math.round(normal * 16384) / 16384;
    }
    return coords;
  };
  const rest: Ink = { top: head.getInt16(42), bottom: -head.getInt16(38) };
  const samples = axis ? inkSamples(axis) : [];
  const { bounds, estimated } = axis
    ? variableInk(tables, samples.map(coordsAt), rest, unitsPerEm)
    : { bounds: [], estimated: false };
  const weightClass = os2?.getUint16(4) ?? 400;
  return {
    unitsPerEm,
    ascender: hhea.getInt16(4),
    descender: -hhea.getInt16(6),
    fsType: os2?.getUint16(8),
    weightMin: axis?.min ?? weightClass,
    weightMax: axis?.max ?? weightClass,
    italic: os2 ? (os2.getUint16(62) & 1) !== 0 : (head.getUint16(44) & 2) !== 0,
    cmap: compact(readCmap(need(tables, 'cmap'))),
    variableAdvances: !axis || hvar !== undefined,
    ink: inkLookup(samples, bounds, rest),
    inkEstimated: estimated,
    ...advances(widths, axis, hvar, swaps, coordsAt),
  };
}

function inkLookup(samples: number[], bounds: Ink[], rest: Ink): (weight: number) => Ink {
  return (weight) => {
    if (samples.length === 0) return rest;
    let low = 0;
    while (low + 1 < samples.length && (samples[low + 1] as number) <= weight) low += 1;
    const exact = weight <= (samples[low] as number);
    const a = bounds[low] as Ink;
    const b = (exact ? undefined : bounds[low + 1]) ?? a;
    return { top: Math.max(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
  };
}

/** Made apart from `parse`, so these closures hold only what they are given. */
function advances(
  widths: Uint16Array,
  axis: Axes | undefined,
  hvar: DataView | undefined,
  swaps: Substitutions | undefined,
  coordsAt: (value: number) => number[],
): Pick<ParsedFont, 'advance' | 'substitutionAt'> {
  const base = (glyph: number): number => widths[Math.min(glyph, widths.length - 1)] as number;
  interface Instance {
    delta: ((glyph: number) => number) | undefined;
    swap: number;
  }
  const cache = new Map<number, Instance>();
  const instanceAt = (weight: number): Instance => {
    const value = axis ? Math.min(axis.max, Math.max(axis.min, weight)) : 0;
    let found = cache.get(value);
    if (found) return found;
    const coords = coordsAt(value);
    found = {
      delta: hvar && axis && value !== axis.def ? advanceDeltas(hvar, coords) : undefined,
      swap: axis && swaps ? swaps.recordAt(coords) : -1,
    };
    cache.set(value, found);
    return found;
  };
  return {
    advance(glyph, weight) {
      const { delta, swap } = instanceAt(weight);
      const drawn = swap < 0 ? glyph : (swaps?.glyph(swap, glyph) ?? glyph);
      return base(drawn) + (delta?.(drawn) ?? 0);
    },
    substitutionAt: (weight) => instanceAt(weight).swap,
  };
}

/** Parses one face; any malformed or oversized input is a `FontError`. */
export function parseFont(
  bytes: Uint8Array,
  decompress: FontDecompressors,
  budget?: FontBudget,
): ParsedFont {
  try {
    return parse(bytes, decompress, budget);
  } catch (error) {
    if (error instanceof FontError) throw error;
    throw new FontError(`the font is malformed: ${(error as Error).message}`);
  }
}
