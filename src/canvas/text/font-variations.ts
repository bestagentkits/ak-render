/**
 * `GSUB` required variation alternates (`rvrn`): some faces swap glyphs, and so
 * advances, at certain weights. A browser always applies them.
 */
import { FontError } from './font-container.js';

const RVRN = 0x7276726e;
/** Substitutions a font may declare, counted across all records. */
const LIMIT = 60_000;

export interface Substitutions {
  /** Which record applies at these normalized coordinates, or -1. */
  recordAt(coords: readonly number[]): number;
  /** The glyph drawn for `glyph` when that record applies. */
  glyph(record: number, glyph: number): number;
}

function coverage(
  gsub: DataView,
  at: number,
  visit: (glyph: number, index: number) => void,
  spend: () => void,
): void {
  const format = gsub.getUint16(at);
  const count = gsub.getUint16(at + 2);
  if (format === 1) {
    for (let i = 0; i < count; i += 1) visit(gsub.getUint16(at + 4 + i * 2), i);
    return;
  }
  for (let r = 0; r < count; r += 1) {
    const range = at + 4 + r * 6;
    const first = gsub.getUint16(range);
    const last = gsub.getUint16(range + 2);
    const base = gsub.getUint16(range + 4);
    spend();
    if (first > last) throw new FontError('an inverted coverage range');
    for (let glyph = first; glyph <= last; glyph += 1) visit(glyph, base + glyph - first);
  }
}

/** Single substitutions of one lookup; other lookup types are not used by `rvrn`. */
function readLookup(
  gsub: DataView,
  index: number,
  add: (from: number, to: number) => void,
  spend: () => void,
): void {
  const list = gsub.getUint16(8);
  if (index >= gsub.getUint16(list)) return;
  const lookup = list + gsub.getUint16(list + 2 + index * 2);
  const type = gsub.getUint16(lookup);
  for (let i = 0; i < gsub.getUint16(lookup + 4); i += 1) {
    let at = lookup + gsub.getUint16(lookup + 6 + i * 2);
    let kind = type;
    spend();
    if (type === 7) {
      kind = gsub.getUint16(at + 2);
      at += gsub.getUint32(at + 4);
    }
    if (kind !== 1) continue;
    const format = gsub.getUint16(at);
    coverage(
      gsub,
      at + gsub.getUint16(at + 2),
      (glyph, i2) => {
        if (format === 1) add(glyph, (glyph + gsub.getInt16(at + 4)) & 0xffff);
        else add(glyph, gsub.getUint16(at + 6 + i2 * 2));
      },
      spend,
    );
  }
}

export function readSubstitutions(gsub: DataView | undefined): Substitutions | undefined {
  if (gsub?.getUint16(0) !== 1 || gsub.getUint16(2) < 1) return undefined;
  const variations = gsub.getUint32(10);
  if (variations === 0) return undefined;
  const features = gsub.getUint16(6);
  let budget = LIMIT;
  const spend = (): void => {
    if (--budget < 0) throw new FontError('too many glyph substitutions');
  };
  const records: Array<{
    conditions: Array<{ axis: number; min: number; max: number }>;
    glyphs: Map<number, number>;
  }> = [];
  const count = gsub.getUint32(variations + 4);
  if (count > 64) throw new FontError('unreasonable feature variations');
  for (let r = 0; r < count; r += 1) {
    const set = variations + gsub.getUint32(variations + 8 + r * 8);
    const table = variations + gsub.getUint32(variations + 12 + r * 8);
    const conditions = [];
    for (let c = 0; c < Math.min(gsub.getUint16(set), 16); c += 1) {
      const at = set + gsub.getUint32(set + 2 + c * 4);
      conditions.push({
        axis: gsub.getUint16(at + 2),
        min: gsub.getInt16(at + 4) / 16384,
        max: gsub.getInt16(at + 6) / 16384,
      });
    }
    const glyphs = new Map<number, number>();
    /** Original glyph behind each replacement, so later lookups compose. */
    const origins = new Map<number, number>();
    for (let s = 0; s < Math.min(gsub.getUint16(table + 4), 64); s += 1) {
      const record = table + 6 + s * 6;
      const feature = gsub.getUint16(record);
      if (gsub.getUint32(features + 2 + feature * 6) !== RVRN) continue;
      const replacement = table + gsub.getUint32(record + 2);
      for (let l = 0; l < Math.min(gsub.getUint16(replacement + 2), 64); l += 1) {
        const add = (from: number, to: number): void => {
          spend();
          const origin = origins.get(from) ?? from;
          glyphs.set(origin, to);
          origins.set(to, origin);
        };
        spend();
        readLookup(gsub, gsub.getUint16(replacement + 4 + l * 2), add, spend);
      }
    }
    records.push({ conditions, glyphs });
  }
  return {
    recordAt: (coords) =>
      records.findIndex((record) =>
        record.conditions.every((c) => {
          const value = coords[c.axis] ?? 0;
          return value >= c.min && value <= c.max;
        }),
      ),
    glyph: (record, glyph) => records[record]?.glyphs.get(glyph) ?? glyph,
  };
}
