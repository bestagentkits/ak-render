/**
 * The covering rule checked against its own calculation. Every layer here is an
 * upright rectangle on multiples of ten, so what each paints is a set of cells
 * that can be counted from the file, without the service's geometry. A preview
 * is refused for covering exactly when the count says so. The seed is fixed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { cardCalls, type Workspace, workspace } from './canvas-agent-fixture.js';

let ws: Workspace | undefined;
afterEach(() => ws?.close());

/** mulberry32. */
function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const tens = (from: number, to: number) =>
    10 * (from / 10 + Math.floor(next() * ((to - from) / 10 + 1)));
  return { next, pick, tens };
}

interface Look {
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  fills: Array<{ kind: 'solid'; color: string }>;
  strokes: Array<{ paint: { kind: 'solid'; color: string }; width: number; align: 'outside' }>;
  shadows: Array<{ x: number; y: number; blur: number; spread: number; color: string }>;
}
type Rand = ReturnType<typeof random>;

const paint = { kind: 'solid' as const, color: '#336699' };
const look = (rand: Rand): Look => ({
  x: rand.tens(0, 300),
  y: rand.tens(0, 200),
  width: rand.tens(40, 200),
  height: rand.tens(40, 160),
  opacity: rand.pick([1, 1, 1, 0.5, 0.001]),
  fills: rand.pick([[paint], [paint], []]),
  strokes: rand.pick([[], [], [{ paint, width: 10, align: 'outside' as const }]]),
  shadows: rand.pick([
    [],
    [],
    [{ x: rand.tens(-60, 60), y: 0, blur: 0, spread: rand.pick([0, 10]), color: '#000000' }],
  ]),
});

/** The cells of ten by ten that a rectangle holds. */
function cells(x: number, y: number, width: number, height: number): Set<string> {
  const out = new Set<string>();
  for (let cx = x; cx < x + width; cx += 10)
    for (let cy = y; cy < y + height; cy += 10) out.add(`${cx},${cy}`);
  return out;
}

/** Everything a rectangle with this look paints. */
function painted(of: Look): Set<string> {
  if (of.opacity <= 0.02) return new Set();
  const own = new Set<string>();
  const add = (set: Set<string>) => {
    for (const cell of set) own.add(cell);
  };
  if (of.fills.length > 0) add(cells(of.x, of.y, of.width, of.height));
  const line = of.strokes[0]?.width ?? 0;
  if (line > 0) {
    const inner = cells(of.x, of.y, of.width, of.height);
    for (const cell of cells(of.x - line, of.y - line, of.width + 2 * line, of.height + 2 * line))
      if (!inner.has(cell)) own.add(cell);
  }
  const all = new Set(own);
  for (const shadow of of.shadows)
    for (const cell of own) {
      const [cx = 0, cy = 0] = cell.split(',').map(Number);
      const by = shadow.spread;
      for (const cast of cells(cx + shadow.x - by, cy + shadow.y - by, 10 + 2 * by, 10 + 2 * by))
        all.add(cast);
    }
  return all;
}

/** The area of the rectangle around a set of cells. */
function around(set: Set<string>): number {
  if (set.size === 0) return 0;
  const at = [...set].map((cell) => cell.split(',').map(Number) as [number, number]);
  const xs = at.map(([x]) => x);
  const ys = at.map(([, y]) => y);
  return (Math.max(...xs) - Math.min(...xs) + 10) * (Math.max(...ys) - Math.min(...ys) + 10);
}

const within = (part: Set<string>, whole: Set<string>) => [...part].every((c) => whole.has(c));

/**
 * Whether the change makes more paint land on one of `under`, the layers below
 * the granted one, back to front: more of it covered, or covered more strongly.
 * What an opaque one of them hides cannot be covered further.
 */
function covers(under: Look[], was: Look, is: Look): boolean {
  const lay = painted(was);
  const area = painted(is);
  // Every paint here is opaque, so a layer's opacity is how strong it is.
  const stronger = is.opacity > was.opacity;
  return under.some((below, at) => {
    const target = painted(below);
    const hidden = new Set(under.slice(at + 1).flatMap((other) => [...painted(other)]));
    const over = [...area].filter((cell) => target.has(cell));
    if (over.length === 0) return false;
    const backdrop =
      !stronger &&
      lay.size > 0 &&
      within(lay, target) &&
      within(area, target) &&
      around(area) <= Math.max(around(lay), (around(lay) + around(target)) / 2);
    return !backdrop && over.some((cell) => !hidden.has(cell) && (stronger || !lay.has(cell)));
  });
}

const rect = (id: string, of: Look): DesignNode =>
  ({ id, type: 'shape', shape: 'rectangle', ...of }) as unknown as DesignNode;

const plain = (x: number, y: number, width: number, height: number): Look => ({
  x,
  y,
  width,
  height,
  opacity: 1,
  fills: [paint],
  strokes: [],
  shadows: [],
});

const under = (rand: Rand) =>
  plain(rand.tens(0, 300), rand.tens(0, 200), rand.tens(80, 160), rand.tens(80, 120));

const outline = (rand: Rand): Look => ({
  ...under(rand),
  fills: [],
  strokes: [{ paint, width: 10, align: 'outside' }],
});

const casting = (rand: Rand): Look => ({
  ...under(rand),
  shadows: [{ x: rand.pick([-60, 60]), y: 0, blur: 0, spread: 0, color: '#000000' }],
});

describe('covering, counted by cells', () => {
  it('refuses exactly the changes that hide more of a layer outside the grant', async () => {
    const rand = random(91);
    const wrong: string[] = [];
    const count = { refused: 0, allowed: 0, onBackdrop: 0 };
    for (let round = 0; round < 600; round += 1) {
      // Small layers, or a wide one that the granted layer can lie on and move about in.
      const under = rand.pick([
        [plain(rand.tens(0, 300), rand.tens(0, 200), rand.tens(40, 160), rand.tens(40, 120))],
        [plain(-100, -100, 700, 600)],
        // An outline with nothing inside it, and a layer that casts a shadow.
        [outline(rand)],
        [casting(rand)],
        [
          plain(rand.tens(0, 300), rand.tens(0, 200), 80, 80),
          plain(rand.tens(0, 300), rand.tens(0, 200), 80, 80),
        ],
      ]);
      const was = look(rand);
      const is: Look = { ...was };
      const fresh = look(rand);
      const changed = rand.pick<Array<keyof Look>>([
        ['x'],
        ['y'],
        ['width', 'height'],
        ['x', 'y', 'width', 'height'],
        ['opacity'],
        ['fills'],
        ['strokes'],
        ['shadows'],
      ]);
      const props = Object.fromEntries(changed.map((key) => [key, fresh[key]]));
      Object.assign(is, props);

      const nodes = [...under.map((of, at) => rect(`u${at}`, of)), rect('t', was)];
      const document: DesignDocument = {
        format: 'akdesign',
        version: 1,
        id: 'design-cover',
        name: 'Cover',
        children: ['board'],
        nodes: Object.fromEntries(
          [
            {
              id: 'board',
              type: 'artboard',
              x: 0,
              y: 0,
              width: 800,
              height: 600,
              children: nodes.map((node) => node.id),
            } as DesignNode,
            ...nodes,
          ].map((node) => [node.id, node]),
        ),
      };
      ws?.close();
      ws = workspace(document);
      ws.grant(['t']);
      const { preview, reasons } = cardCalls(() => ws as Workspace);
      const answer = await preview([{ type: 'set', id: 't', props }]);
      const expected = covers(under, was, is);
      const refused = reasons(answer).includes('t:covers');
      if (refused !== expected || (!refused && !answer.ok))
        wrong.push(`round ${round}: ${JSON.stringify({ under, was, props, expected, answer })}`);
      count[refused ? 'refused' : 'allowed'] += 1;
      if (!refused && [...painted(is)].some((c) => under.some((u) => painted(u).has(c))))
        count.onBackdrop += 1;
    }
    expect(wrong.slice(0, 2)).toEqual([]);
    // Not vacuous: both answers, and allowed changes that do lie over something.
    expect(count.refused).toBeGreaterThan(40);
    expect(count.allowed).toBeGreaterThan(100);
    expect(count.onBackdrop).toBeGreaterThan(20);
  }, 60_000);
});
