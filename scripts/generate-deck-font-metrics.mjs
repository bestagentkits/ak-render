#!/usr/bin/env node
/**
 * Generate `src/deck/font-metrics.generated.ts`: advance widths of the bundled
 * faces at weights 400 and 700, so the deck compiler can break lines and report
 * overflow without a browser.
 *
 * Reads the WOFF2 subsets in `assets/fonts` directly (table directory, brotli,
 * cmap, hmtx, fvar, avar, HVAR). Pair kerning is not read; the measurer keeps a
 * safety margin instead. Output is byte-stable.
 *
 * Usage: node scripts/generate-deck-font-metrics.mjs [--check]
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'src/deck/font-metrics.generated.ts');

const FAMILIES = [
  ['geist', 'Geist'],
  ['fraunces', 'Fraunces'],
  ['bricolage-grotesque', 'Bricolage Grotesque'],
  ['jetbrains-mono', 'JetBrains Mono'],
  ['inter-tight', 'Inter Tight'],
  ['plus-jakarta-sans', 'Plus Jakarta Sans'],
];
const WEIGHTS = [400, 700];

/** WOFF2 known-table tags used here, by directory index. */
const KNOWN = {
  0: 'cmap',
  1: 'head',
  2: 'hhea',
  3: 'hmtx',
  4: 'maxp',
  10: 'glyf',
  11: 'loca',
  39: 'avar',
  47: 'fvar',
};

function readWoff2(file) {
  const buf = readFileSync(file);
  if (buf.toString('latin1', 0, 4) !== 'wOF2') throw new Error(`${file} is not WOFF2`);
  const count = buf.readUInt16BE(12);
  const compressedSize = buf.readUInt32BE(20);
  let at = 48;
  const base128 = () => {
    let value = 0;
    for (;;) {
      const byte = buf[at++];
      value = value * 128 + (byte & 0x7f);
      if ((byte & 0x80) === 0) return value;
    }
  };
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const flags = buf[at++];
    let tag = KNOWN[flags & 0x3f];
    if ((flags & 0x3f) === 63) {
      tag = buf.toString('latin1', at, at + 4);
      at += 4;
    }
    const version = flags >> 6;
    const origLength = base128();
    const isGlyph =
      tag === 'glyf' || tag === 'loca' || (flags & 0x3f) === 10 || (flags & 0x3f) === 11;
    const transformed = isGlyph ? version === 0 : version !== 0;
    const length = transformed ? base128() : origLength;
    entries.push({ tag, length, transformed });
  }
  const data = brotliDecompressSync(buf.subarray(at, at + compressedSize));
  const tables = new Map();
  let offset = 0;
  for (const entry of entries) {
    if (entry.tag !== undefined)
      tables.set(entry.tag, { ...entry, data: data.subarray(offset, offset + entry.length) });
    offset += entry.length;
  }
  return tables;
}

function readCmap(cmap) {
  const map = new Map();
  const count = cmap.readUInt16BE(2);
  let chosen;
  for (let i = 0; i < count; i += 1) {
    const platform = cmap.readUInt16BE(4 + i * 8);
    const offset = cmap.readUInt32BE(8 + i * 8);
    const format = cmap.readUInt16BE(offset);
    if ((platform === 3 || platform === 0) && format === 12) chosen = { offset, format };
    else if ((platform === 3 || platform === 0) && format === 4 && chosen === undefined)
      chosen = { offset, format };
  }
  if (chosen === undefined) throw new Error('no Unicode cmap');
  const { offset, format } = chosen;
  if (format === 12) {
    const groups = cmap.readUInt32BE(offset + 12);
    for (let g = 0; g < groups; g += 1) {
      const at = offset + 16 + g * 12;
      const start = cmap.readUInt32BE(at);
      const end = cmap.readUInt32BE(at + 4);
      const glyph = cmap.readUInt32BE(at + 8);
      for (let c = start; c <= end; c += 1) map.set(c, glyph + c - start);
    }
    return map;
  }
  const segX2 = cmap.readUInt16BE(offset + 6);
  const ends = offset + 14;
  const starts = ends + segX2 + 2;
  const deltas = starts + segX2;
  const ranges = deltas + segX2;
  for (let s = 0; s < segX2 / 2; s += 1) {
    const end = cmap.readUInt16BE(ends + s * 2);
    const start = cmap.readUInt16BE(starts + s * 2);
    const delta = cmap.readInt16BE(deltas + s * 2);
    const rangeAt = ranges + s * 2;
    const range = cmap.readUInt16BE(rangeAt);
    for (let c = start; c <= end && c !== 0xffff; c += 1) {
      let glyph;
      if (range === 0) glyph = (c + delta) & 0xffff;
      else {
        const raw = cmap.readUInt16BE(rangeAt + range + (c - start) * 2);
        glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
      }
      if (glyph) map.set(c, glyph);
    }
  }
  return map;
}

const f2dot14 = (buf, at) => buf.readInt16BE(at) / 16384;

/** Normalized coordinate of each axis for a `wght` value; other axes stay default. */
function normalizedCoords(tables, weight) {
  const fvar = tables.get('fvar')?.data;
  if (fvar === undefined) return [];
  const axesAt = fvar.readUInt16BE(4);
  const axisCount = fvar.readUInt16BE(8);
  const axisSize = fvar.readUInt16BE(10);
  const coords = [];
  for (let i = 0; i < axisCount; i += 1) {
    const at = axesAt + i * axisSize;
    const tag = fvar.toString('latin1', at, at + 4);
    if (tag !== 'wght') {
      coords.push(0);
      continue;
    }
    const [min, def, max] = [4, 8, 12].map((o) => fvar.readInt32BE(at + o) / 65536);
    const value = Math.min(max, Math.max(min, weight));
    let n =
      value === def ? 0 : value < def ? (value - def) / (def - min) : (value - def) / (max - def);
    n = applyAvar(tables, i, n);
    coords.push(n);
  }
  return coords;
}

function applyAvar(tables, axis, value) {
  const avar = tables.get('avar')?.data;
  if (avar === undefined) return value;
  let at = 8;
  for (let i = 0; i < avar.readUInt16BE(6); i += 1) {
    const pairs = avar.readUInt16BE(at);
    at += 2;
    if (i === axis) {
      for (let p = 1; p < pairs; p += 1) {
        const from0 = f2dot14(avar, at + (p - 1) * 4);
        const to0 = f2dot14(avar, at + (p - 1) * 4 + 2);
        const from1 = f2dot14(avar, at + p * 4);
        const to1 = f2dot14(avar, at + p * 4 + 2);
        if (value >= from0 && value <= from1) {
          return from1 === from0 ? to0 : to0 + ((value - from0) / (from1 - from0)) * (to1 - to0);
        }
      }
      return value;
    }
    at += pairs * 4;
  }
  return value;
}

/** `(glyph) => advance delta` from HVAR at the given normalized coordinates. */
function advanceDeltas(tables, coords) {
  const hvar = tables.get('HVAR')?.data;
  if (hvar === undefined || coords.every((c) => c === 0)) return () => 0;
  const storeAt = hvar.readUInt32BE(4);
  const mapAt = hvar.readUInt32BE(8);
  const regionAt = storeAt + hvar.readUInt32BE(storeAt + 2);
  const axisCount = hvar.readUInt16BE(regionAt);
  const scalars = [];
  for (let r = 0; r < hvar.readUInt16BE(regionAt + 2); r += 1) {
    let scalar = 1;
    for (let a = 0; a < axisCount; a += 1) {
      const at = regionAt + 4 + (r * axisCount + a) * 6;
      const start = f2dot14(hvar, at);
      const peak = f2dot14(hvar, at + 2);
      const end = f2dot14(hvar, at + 4);
      const v = coords[a] ?? 0;
      if (peak === 0 || v === peak) continue;
      if (v <= start || v >= end) scalar = 0;
      else scalar *= v < peak ? (v - start) / (peak - start) : (end - v) / (end - peak);
    }
    scalars.push(scalar);
  }
  const itemDelta = (outer, inner) => {
    const dataAt = storeAt + hvar.readUInt32BE(storeAt + 8 + outer * 4);
    if (inner >= hvar.readUInt16BE(dataAt)) return 0;
    const wordField = hvar.readUInt16BE(dataAt + 2);
    const long = (wordField & 0x8000) !== 0;
    const words = wordField & 0x7fff;
    const regions = hvar.readUInt16BE(dataAt + 4);
    const big = long ? 4 : 2;
    const small = long ? 2 : 1;
    const rowSize = words * big + (regions - words) * small;
    let at = dataAt + 6 + regions * 2 + inner * rowSize;
    let total = 0;
    for (let i = 0; i < regions; i += 1) {
      const size = i < words ? big : small;
      const delta = hvar.readIntBE(at, size);
      at += size;
      total += delta * scalars[hvar.readUInt16BE(dataAt + 6 + i * 2)];
    }
    return total;
  };
  return (glyph) => {
    if (mapAt === 0) return itemDelta(0, glyph);
    const format = hvar[mapAt];
    const entryFormat = hvar[mapAt + 1];
    const count = format === 0 ? hvar.readUInt16BE(mapAt + 2) : hvar.readUInt32BE(mapAt + 2);
    const start = mapAt + (format === 0 ? 4 : 6);
    const size = ((entryFormat & 0x30) >> 4) + 1;
    const innerBits = (entryFormat & 0x0f) + 1;
    const entry = hvar.readUIntBE(start + Math.min(glyph, count - 1) * size, size);
    return itemDelta(Math.floor(entry / 2 ** innerBits), entry % 2 ** innerBits);
  };
}

function buildFamily([dir, name]) {
  const advances = new Map();
  let metrics;
  for (const subset of ['latin', 'vietnamese']) {
    const tables = readWoff2(join(root, 'assets/fonts', dir, `${subset}.woff2`));
    const head = tables.get('head').data;
    const hhea = tables.get('hhea').data;
    const hmtx = tables.get('hmtx');
    metrics ??= {
      unitsPerEm: head.readUInt16BE(18),
      ascender: hhea.readInt16BE(4),
      descender: hhea.readInt16BE(6),
    };
    const long = hhea.readUInt16BE(34);
    const advance = (glyph) => {
      const index = Math.min(glyph, long - 1);
      return hmtx.data.readUInt16BE(hmtx.transformed ? 1 + index * 2 : index * 4);
    };
    const deltas = WEIGHTS.map((w) => advanceDeltas(tables, normalizedCoords(tables, w)));
    for (const [cp, glyph] of readCmap(tables.get('cmap').data)) {
      if (cp < 0x20 || advances.has(cp)) continue;
      advances.set(
        cp,
        deltas.map((delta) => Math.round(advance(glyph) + delta(glyph))),
      );
    }
  }
  const sorted = [...advances].sort((a, b) => a[0] - b[0]);
  return {
    name,
    ...metrics,
    chars: sorted.map(([cp]) => String.fromCodePoint(cp)).join(''),
    regular: sorted.map(([, v]) => v[0]),
    bold: sorted.map(([, v]) => v[1]),
  };
}

const families = FAMILIES.map(buildFamily);
const literal = (value) =>
  JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const output = `// Generated by scripts/generate-deck-font-metrics.mjs from assets/fonts. Do not edit.
// Advance widths only, in font units; licences in assets/fonts/<family>/OFL.txt.

export interface DeckFontTable {
  readonly name: string;
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  /** Covered characters, in code point order; index into the two width lists. */
  readonly chars: string;
  readonly regular: readonly number[];
  readonly bold: readonly number[];
}

export const DECK_FONT_TABLES: readonly DeckFontTable[] = [
${families.map((f) => `  ${literal(f)},`).join('\n')}
];
`;

if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== output) {
    console.error('deck font metrics are stale: run node scripts/generate-deck-font-metrics.mjs');
    process.exit(1);
  }
  console.log('deck font metrics are up to date');
} else {
  writeFileSync(target, output);
  for (const f of families) {
    const a = f.chars.indexOf('a');
    console.log(
      `${f.name}: ${f.regular.length} chars, a=${f.regular[a]}/${f.bold[a]} of ${f.unitsPerEm}`,
    );
  }
}
