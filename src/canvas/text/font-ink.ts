/**
 * How high and low a face can paint at each weight. A static face answers from
 * its `head` box. A variable one moves its outlines through `gvar`, so the box
 * of every glyph is widened by the largest downward and upward point movement of
 * each variation. That is an upper bound, never less than what is drawn: points
 * without their own delta are interpolated between points that have one. A
 * turned or slanted part takes some of its height from its width.
 *
 * Every allocation and walk is charged to a budget before it happens. A face
 * over the budget, or built in a way this cannot bound, gets an estimate.
 */
import { FontError, type FontTables } from './font-container.js';

export interface Ink {
  top: number;
  bottom: number;
}

interface Component {
  glyph: number;
  dy: number;
  scale: number;
  /** How much of its x becomes y. */
  slant: number;
  /** Placed by something other than `dy`, so that its height cannot be told. */
  unbounded: boolean;
}

interface Glyph {
  yMin: number;
  yMax: number;
  /** Outline points; 0 for composites. */
  points: number;
  /** Left and right edge of its own outline. */
  xMin: number;
  xMax: number;
  components?: Component[];
}

interface Tuple {
  region: Array<[number, number, number]>;
  up: number;
  down: number;
  /** Sideways movement, in either direction. */
  aside: number;
  /** Offset movement of each component of a composite. */
  moves?: number[];
}

/** Points, deltas and records a face may make us decode, keep and walk. */
const WORK = 4_000_000;
/** What one component record costs: it is kept as an object, not as a number. */
const RECORD = 8;
/** Added above and below a variable face whose outlines we cannot follow. */
const UNKNOWN_GROWTH = 0.25;

/** The outlines are not followed; the face gets an estimate instead. */
class Unmeasured extends Error {}

function budget(): (cost: number) => void {
  let left = WORK;
  return (cost) => {
    left -= cost;
    if (left < 0) throw new Unmeasured();
  };
}

/** Component records of a composite; returns them and where they end. */
function components(
  data: DataView,
  at: number,
  spend: (cost: number) => void,
): { list: Component[]; end: number; instructions: boolean } {
  const list: Component[] = [];
  let next = at;
  let flags: number;
  let instructions = false;
  do {
    spend(RECORD);
    flags = data.getUint16(next);
    const glyph = data.getUint16(next + 2);
    const words = (flags & 0x1) !== 0;
    const dy = (flags & 0x2) === 0 ? 0 : words ? data.getInt16(next + 6) : data.getInt8(next + 5);
    next += words ? 8 : 6;
    let scale = 1;
    let slant = 0;
    // Point numbers in place of an offset move the part by wherever those points are.
    let unbounded = (flags & 0x2) === 0;
    // An offset scaled along with the part is not `dy` any more.
    if (flags & 0x800 && flags & 0xc8) unbounded = true;
    if (flags & 0x8) {
      scale = data.getInt16(next) / 16384;
      next += 2;
    } else if (flags & 0x40) {
      scale = data.getInt16(next + 2) / 16384;
      next += 4;
    } else if (flags & 0x80) {
      slant = data.getInt16(next + 2) / 16384;
      scale = data.getInt16(next + 6) / 16384;
      next += 8;
    }
    instructions ||= (flags & 0x100) !== 0;
    list.push({ glyph, dy, scale, slant, unbounded });
  } while (flags & 0x20);
  return { list, end: next, instructions };
}

/** Glyph boxes of a plain `glyf` table. */
function plainGlyphs(tables: FontTables, spend: (cost: number) => void): Glyph[] | undefined {
  const glyf = tables.get('glyf');
  const loca = tables.get('loca');
  const maxp = tables.get('maxp');
  const head = tables.get('head');
  if (!glyf || !loca || !maxp || !head) return undefined;
  const long = head.getInt16(50) === 1;
  const offset = (i: number): number => (long ? loca.getUint32(i * 4) : loca.getUint16(i * 2) * 2);
  const out: Glyph[] = [];
  const total = maxp.getUint16(4);
  spend(total);
  for (let g = 0; g < total; g += 1) {
    const at = offset(g);
    if (offset(g + 1) <= at) {
      out.push({ yMin: 0, yMax: 0, xMin: 0, xMax: 0, points: 0 });
      continue;
    }
    const contours = glyf.getInt16(at);
    const box = {
      xMin: glyf.getInt16(at + 2),
      yMin: glyf.getInt16(at + 4),
      xMax: glyf.getInt16(at + 6),
      yMax: glyf.getInt16(at + 8),
    };
    if (contours < 0) {
      const parts = components(glyf, at + 10, spend).list;
      out.push({ ...box, points: 0, components: parts });
      continue;
    }
    const points = contours === 0 ? 0 : glyf.getUint16(at + 10 + (contours - 1) * 2) + 1;
    out.push({ ...box, points });
  }
  return out;
}

/** Glyph boxes of the WOFF2 `glyf` transform. */
function packedGlyphs(glyf: DataView, spend: (cost: number) => void): Glyph[] {
  const count = glyf.getUint16(4);
  const starts: number[] = [36];
  for (let i = 0; i < 6; i += 1) starts.push((starts[i] as number) + glyf.getUint32(8 + i * 4));
  let [contour, nPoints, flag, coord, composite, box] = starts as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const bitmap = box;
  box += 4 * ((count + 31) >> 5);
  const byte = (): number => glyf.getUint8(coord++);
  const short = (from: () => number): number => {
    const code = from();
    if (code === 253) return (from() << 8) | from();
    if (code === 255) return from() + 253;
    return code === 254 ? from() + 506 : code;
  };
  const signed = (sign: number, value: number): number => (sign & 1 ? value : -value);
  /** The horizontal step of the point read last; `step` returns its vertical one. */
  let dx = 0;
  const step = (f: number): number => {
    dx = 0;
    if (f < 10) return signed(f, ((f & 14) << 7) + byte());
    if (f < 20) {
      dx = signed(f, (((f - 10) & 14) << 7) + byte());
      return 0;
    }
    if (f < 84) {
      const b = byte();
      dx = signed(f, 1 + ((f - 20) & 0x30) + (b >> 4));
      return signed(f >> 1, 1 + (((f - 20) & 0x0c) << 2) + (b & 0x0f));
    }
    if (f < 120) {
      dx = signed(f, 1 + (Math.floor((f - 84) / 12) << 8) + byte());
      return signed(f >> 1, 1 + ((((f - 84) % 12) >> 2) << 8) + byte());
    }
    // Twelve or sixteen bit pairs.
    const a = byte();
    const b = byte();
    const c = byte();
    if (f < 124) {
      dx = signed(f, (a << 4) + (b >> 4));
      return signed(f >> 1, ((b & 0x0f) << 8) + c);
    }
    dx = signed(f, (a << 8) + b);
    return signed(f >> 1, (c << 8) + byte());
  };
  const out: Glyph[] = [];
  spend(count);
  for (let g = 0; g < count; g += 1) {
    const contours = glyf.getInt16(contour);
    contour += 2;
    const explicit = (glyf.getUint8(bitmap + (g >> 3)) & (0x80 >> (g & 7))) !== 0;
    const found: Glyph = { yMin: 0, yMax: 0, xMin: 0, xMax: 0, points: 0 };
    if (contours > 0) {
      spend(contours);
      for (let c = 0; c < contours; c += 1) found.points += short(() => glyf.getUint8(nPoints++));
      spend(found.points);
      let x = 0;
      let y = 0;
      let min = Infinity;
      let max = -Infinity;
      for (let p = 0; p < found.points; p += 1) {
        y += step(glyf.getUint8(flag++) & 0x7f);
        x += dx;
        found.xMin = p === 0 ? x : Math.min(found.xMin, x);
        found.xMax = p === 0 ? x : Math.max(found.xMax, x);
        min = Math.min(min, y);
        max = Math.max(max, y);
      }
      found.yMin = min;
      found.yMax = max;
      // The instruction length; the instructions themselves are in another stream.
      short(byte);
    } else if (contours < 0) {
      const read = components(glyf, composite, spend);
      composite = read.end;
      found.components = read.list;
      if (read.instructions) short(byte);
    }
    if (explicit) {
      found.xMin = glyf.getInt16(box);
      found.xMax = glyf.getInt16(box + 4);
      found.yMin = glyf.getInt16(box + 2);
      found.yMax = glyf.getInt16(box + 6);
      box += 8;
    }
    out.push(found);
  }
  return out;
}

/** Packed point numbers; `points` undefined means every point. */
function packedPoints(
  data: DataView,
  at: number,
  spend: (cost: number) => void,
): { points: number[] | undefined; end: number } {
  let next = at;
  let count = data.getUint8(next++);
  if (count === 0) return { points: undefined, end: next };
  if (count & 0x80) count = ((count & 0x7f) << 8) | data.getUint8(next++);
  spend(count);
  const points: number[] = [];
  let point = 0;
  while (points.length < count) {
    const control = data.getUint8(next++);
    for (let i = 0; i <= (control & 0x7f) && points.length < count; i += 1) {
      point += control & 0x80 ? data.getUint16(next) : data.getUint8(next);
      next += control & 0x80 ? 2 : 1;
      points.push(point);
    }
  }
  return { points, end: next };
}

/** Packed deltas up to `end`: all x movements, then all y movements. */
function packedDeltas(
  data: DataView,
  at: number,
  end: number,
  spend: (cost: number) => void,
): number[] {
  const out: number[] = [];
  let next = at;
  while (next < end) {
    const control = data.getUint8(next++);
    const length = (control & 0x3f) + 1;
    spend(length);
    const kind = control & 0xc0;
    for (let i = 0; i < length; i += 1) {
      if (kind === 0x80) out.push(0);
      else if (kind === 0xc0) {
        out.push(data.getInt32(next));
        next += 4;
      } else if (kind === 0x40) {
        out.push(data.getInt16(next));
        next += 2;
      } else out.push(data.getInt8(next++));
    }
  }
  return out;
}

function variations(
  gvar: DataView,
  glyphs: readonly Glyph[],
  spend: (cost: number) => void,
): Tuple[][] {
  const axes = gvar.getUint16(4);
  if (axes > 16) throw new FontError('unreasonable axis count');
  const sharedCount = gvar.getUint16(6);
  const shared = gvar.getUint32(8);
  const count = Math.min(gvar.getUint16(12), glyphs.length);
  const long = (gvar.getUint16(14) & 1) !== 0;
  const array = gvar.getUint32(16);
  const offset = (i: number): number =>
    long ? gvar.getUint32(20 + i * 4) : gvar.getUint16(20 + i * 2) * 2;
  const tuple = (at: number): number[] =>
    Array.from({ length: axes }, (_, a) => gvar.getInt16(at + a * 2) / 16384);
  spend(count);
  return Array.from({ length: count }, (_, g) => {
    const start = array + offset(g);
    if (offset(g + 1) <= offset(g)) return [];
    const glyph = glyphs[g] as Glyph;
    const head = gvar.getUint16(start);
    let header = start + 4;
    let data = start + gvar.getUint16(start + 2);
    let common: number[] | undefined;
    if (head & 0x8000) {
      const read = packedPoints(gvar, data, spend);
      common = read.points;
      data = read.end;
    }
    const out: Tuple[] = [];
    for (let t = 0; t < (head & 0x0fff); t += 1) {
      // What one tuple keeps: its region, and the movement of each component.
      spend(8 + 4 * axes + (glyph.components?.length ?? 0));
      const size = gvar.getUint16(header);
      const index = gvar.getUint16(header + 2);
      header += 4;
      let peak: number[];
      if (index & 0x8000) {
        peak = tuple(header);
        header += axes * 2;
      } else {
        if ((index & 0x0fff) >= sharedCount) throw new FontError('malformed glyph variations');
        peak = tuple(shared + (index & 0x0fff) * axes * 2);
      }
      let from = peak.map((p) => Math.min(0, p));
      let to = peak.map((p) => Math.max(0, p));
      if (index & 0x4000) {
        from = tuple(header);
        to = tuple(header + axes * 2);
        header += axes * 4;
      }
      let at = data;
      let points = common;
      if (index & 0x2000) {
        const read = packedPoints(gvar, at, spend);
        points = read.points;
        at = read.end;
      }
      const deltas = packedDeltas(gvar, at, data + size, spend);
      data += size;
      const half = deltas.length >> 1;
      const region = peak.map((p, a): [number, number, number] => [
        from[a] as number,
        p,
        to[a] as number,
      ]);
      const own = glyph.components ? glyph.components.length : glyph.points;
      const next: Tuple = { region, up: 0, down: 0, aside: 0 };
      if (glyph.components) next.moves = new Array<number>(own).fill(0);
      for (let i = 0; i < half; i += 1) {
        const point = points ? points[i] : i;
        // The four points past the outline only carry metrics.
        if (point === undefined || point >= own) continue;
        const dy = deltas[half + i] as number;
        next.aside = Math.max(next.aside, Math.abs(deltas[i] as number));
        if (next.moves) next.moves[point] = dy;
        next.up = Math.max(next.up, dy);
        next.down = Math.max(next.down, -dy);
      }
      out.push(next);
    }
    return out;
  });
}

function scalar(region: Tuple['region'], coords: readonly number[]): number {
  let out = 1;
  for (let a = 0; a < region.length; a += 1) {
    const [start, peak, end] = region[a] as [number, number, number];
    const v = coords[a] ?? 0;
    if (peak === 0 || v === peak) continue;
    if (v <= start || v >= end) return 0;
    out *= v < peak ? (v - start) / (peak - start) : (end - v) / (end - peak);
  }
  return out;
}

function boundAt(
  glyphs: readonly Glyph[],
  tuples: Tuple[][],
  coords: readonly number[],
  spend: (cost: number) => void,
): Ink {
  const done = new Map<number, Ink>();
  /** The edges of a part with its own outline at these coordinates. */
  const sides = (g: number): [number, number] => {
    const glyph = glyphs[g];
    if (!glyph) return [0, 0];
    // The width of a part made of parts is not followed.
    if (glyph.components) throw new Unmeasured();
    const moving = tuples[g] ?? [];
    spend(moving.length * (coords.length + 1));
    const aside = moving.reduce((sum, t) => sum + scalar(t.region, coords) * t.aside, 0);
    return [glyph.xMin - aside, glyph.xMax + aside];
  };
  const of = (g: number, depth: number): Ink => {
    const found = done.get(g);
    if (found) return found;
    const glyph = glyphs[g];
    if (!glyph) return { top: 0, bottom: 0 };
    // Nested this far, or in a circle, a part's own parts are not counted.
    if (depth > 8) throw new Unmeasured();
    const moving = tuples[g]?.length ?? 0;
    // Every component is walked, and each tuple is weighed over its axes and
    // then read once for every component.
    const parts = glyph.components?.length ?? 0;
    spend(1 + parts + moving * (coords.length + 1) * (parts + 1));
    const own = (tuples[g] ?? []).map((t) => ({ t, s: scalar(t.region, coords) }));
    let out: Ink;
    if (!glyph.components) {
      out = { top: glyph.yMax, bottom: -glyph.yMin };
      for (const { t, s } of own) {
        out.top += s * t.up;
        out.bottom += s * t.down;
      }
    } else {
      out = { top: glyph.yMax, bottom: -glyph.yMin };
      glyph.components.forEach((c, i) => {
        const child = of(c.glyph, depth + 1);
        const moved = own.reduce((sum, { t, s }) => sum + s * (t.moves?.[i] ?? 0), c.dy);
        const turned = c.slant === 0 ? [0, 0] : sides(c.glyph).map((x) => c.slant * x);
        const a = c.scale * child.top;
        const b = -c.scale * child.bottom;
        out.top = Math.max(out.top, moved + Math.max(...turned) + Math.max(a, b));
        out.bottom = Math.max(out.bottom, -moved - Math.min(...turned) - Math.min(a, b));
      });
    }
    done.set(g, out);
    return out;
  };
  const out = { top: 0, bottom: 0 };
  for (let g = 0; g < glyphs.length; g += 1) {
    const ink = of(g, 0);
    out.top = Math.max(out.top, ink.top);
    out.bottom = Math.max(out.bottom, ink.bottom);
  }
  return { top: Math.ceil(out.top), bottom: Math.ceil(out.bottom) };
}

export interface VariableInk {
  bounds: Ink[];
  /** The outlines were not followed: the bounds are the `head` box, widened. */
  estimated: boolean;
}

function measure(tables: FontTables, samples: ReadonlyArray<readonly number[]>, rest: Ink): Ink[] {
  const spend = budget();
  const glyf = tables.get('glyf');
  const gvar = tables.get('gvar');
  if (!glyf || !gvar) throw new Unmeasured();
  const glyphs = tables.glyfTransformed ? packedGlyphs(glyf, spend) : plainGlyphs(tables, spend);
  if (!glyphs) throw new Unmeasured();
  // Component records are each charged as they are read.
  if (glyphs.some((glyph) => glyph.components?.some((c) => c.unbounded))) throw new Unmeasured();
  const tuples = variations(gvar, glyphs, spend);
  return samples.map((coords) => {
    spend(glyphs.length);
    const bound = boundAt(glyphs, tuples, coords, spend);
    return { top: Math.max(rest.top, bound.top), bottom: Math.max(rest.bottom, bound.bottom) };
  });
}

/**
 * The ink bound at each of the normalized coordinates, for a variable face.
 * `rest` is the `head` box, which holds for the default instance.
 */
export function variableInk(
  tables: FontTables,
  samples: ReadonlyArray<readonly number[]>,
  rest: Ink,
  unitsPerEm: number,
): VariableInk {
  try {
    return { bounds: measure(tables, samples, rest), estimated: false };
  } catch (error) {
    if (!(error instanceof Unmeasured)) throw error;
    const grow = Math.ceil(UNKNOWN_GROWTH * unitsPerEm);
    const wide = { top: rest.top + grow, bottom: rest.bottom + grow };
    return { bounds: samples.map(() => wide), estimated: true };
  }
}
