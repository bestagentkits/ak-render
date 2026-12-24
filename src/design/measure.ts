/**
 * Size, depth and number checks on the canonical text of a design without
 * building it. Validation uses these, so whatever it accepts can be written by
 * `serializeDesign` and parsed again.
 */
import { isPlainObject } from '../json.js';

export interface Measure {
  /** Characters of the pretty-printed value at indent zero. */
  length: number;
  newlines: number;
  /** Nested arrays and objects. */
  depth: number;
  finite: boolean;
  /** What `scanJson` counts in that text: commas and opening brackets. */
  values: number;
}

/** Past this nesting nothing is measured; it is far beyond the accepted depth. */
const STOP = 64;

function container(members: Array<[number, Measure]>): Measure {
  const out = { length: 2, newlines: 0, depth: 1, finite: true, values: 1 };
  if (members.length === 0) return out;
  out.newlines = 1;
  // Opening line, closing bracket and the commas between members.
  out.length = 3 + members.length - 1;
  out.values = members.length;
  for (const [keyLength, m] of members) {
    out.length += 2 + keyLength + m.length + 2 * m.newlines + 1;
    out.newlines += m.newlines + 1;
    out.depth = Math.max(out.depth, m.depth + 1);
    out.finite &&= m.finite;
    out.values += m.values;
  }
  return out;
}

const keyLength = (key: string) => JSON.stringify(key).length + 2;

function measure(value: unknown, level: number): Measure {
  if (typeof value !== 'object' || value === null) {
    const finite = typeof value !== 'number' || Number.isFinite(value);
    return { length: JSON.stringify(value)?.length ?? 4, newlines: 0, depth: 0, finite, values: 0 };
  }
  if (level > STOP) return { length: 0, newlines: 0, depth: STOP, finite: true, values: 0 };
  if (Array.isArray(value)) return container(value.map((v) => [0, measure(v, level + 1)]));
  const record = value as Record<string, unknown>;
  return container(
    Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .map((key) => [keyLength(key), measure(record[key], level + 1)]),
  );
}

/** Entries of a document are immutable, so each is measured once. */
const entries = new WeakMap<object, Measure>();

function entry(value: unknown): Measure {
  if (typeof value !== 'object' || value === null) return measure(value, 0);
  let found = entries.get(value);
  if (!found) {
    found = measure(value, 0);
    entries.set(value, found);
  }
  return found;
}

export function measureDocument(doc: Record<string, unknown>): Measure {
  const members = Object.keys(doc)
    .filter((key) => doc[key] !== undefined)
    .map((key): [number, Measure] => {
      const value = doc[key];
      const isMap =
        (key === 'nodes' || key === 'tokens' || key === 'assets') && isPlainObject(value);
      const size = isMap
        ? container(Object.entries(value).map(([id, v]) => [keyLength(id), entry(v)]))
        : measure(value, 1);
      return [keyLength(key), size];
    });
  const total = container(members);
  // The trailing newline of the file.
  return { ...total, length: total.length + 1 };
}
