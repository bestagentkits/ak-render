/**
 * The covering rule against what Chromium draws, on small random designs, in
 * both directions: a change that is accepted must not visibly hide a layer
 * outside the grant, and the refusals of changes that hide nothing are counted
 * and listed.
 */
import { expect, test } from '@playwright/test';
import { sceneOf } from '../../src/canvas/agent/net-effect.js';
import { sceneToSvg } from '../../src/canvas/render/scene-svg.js';
import { canvasFontFaceCss } from '../../src/canvas/text/font-face.js';
import { DEFAULT_FAMILY } from '../../src/canvas/text/fonts.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';
import { workspace } from '../unit/canvas-agent-fixture.js';

const SEED = 2026;
const ROUNDS = Number(process.env.ROUNDS ?? 500);
const WIDTH = 240;
const HEIGHT = 180;
/** A channel differing by less than this is within one step of strength. */
const SEEN = 16;
/** Fewer newly hidden pixels than this are the edge of an estimate. */
const PIXELS = 8;

let state = SEED;
const next = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
const one = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;

type Layer = Record<string, unknown> & { id: string };

const solid = (color: string) => [{ kind: 'solid', color }];
const colour = () => one(['#d00000', '#0057d9', '#008000', '#000000', '#c000c0']);
const alpha = () => one(['', '', '', '99', '14']);
const words = () => one(['Sale', 'Team plan', 'Sale now', 'Ig', 'Wide words here']);

function box(id: string, smallest: number, largest: number): Layer {
  const width = between(smallest, largest);
  const height = between(smallest, Math.floor(largest * 0.7));
  return {
    id,
    x: between(0, WIDTH - width),
    y: between(0, HEIGHT - height),
    width,
    height,
  };
}

function textLayer(layer: Layer): Layer {
  return {
    ...layer,
    type: 'text',
    text: words(),
    textStyle: { fontSize: one([14, 20, 28]), color: colour() },
  };
}

function shapeLayer(layer: Layer): Layer {
  const shape = one(['rectangle', 'rectangle', 'ellipse', 'star', 'polygon']);
  return {
    ...layer,
    type: 'shape',
    shape,
    fills: solid(colour() + alpha()),
    ...(shape === 'star' ? { ratio: one([0.3, 0.6]) } : {}),
    ...(shape === 'polygon' ? { sides: one([3, 6]) } : {}),
    ...(shape === 'rectangle' && next() < 0.3 ? { radius: between(4, 20) } : {}),
  };
}

const shadow = () => ({
  x: one([0, 4, -6]),
  y: one([0, 4, 8]),
  blur: one([0, 8, 24]),
  color: one(['#00000026', '#00000080', '#000000']),
});

/** An outside layer: small, so that it is seen whole, and rarely faint. */
function outsider(id: string): Layer {
  const layer = box(id, 16, 70);
  const made = next() < 0.4 ? textLayer(layer) : shapeLayer(layer);
  return next() < 0.1 ? { ...made, opacity: 0.4 } : made;
}

/** The granted layer, and what it holds if it is a frame. */
function granted(): { layer: Layer; held: Layer[] } {
  const layer = box('g', 40, 150);
  if (next() < 0.1) layer.opacity = one([0.05, 0.5]);
  if (next() < 0.3) layer.shadows = [shadow()];
  const kind = next();
  if (kind < 0.4) return { layer: { ...shapeLayer(layer), id: 'g' }, held: [] };
  if (kind < 0.5) return { layer: textLayer(layer), held: [] };
  const title: Layer = textLayer({
    id: 't',
    x: 6,
    y: 6,
    width: Number(layer.width) - 12,
    height: 30,
  });
  return {
    layer: {
      ...layer,
      type: 'frame',
      children: ['t'],
      ...(next() < 0.7 ? { fills: solid(next() < 0.7 ? '#ffffff' : colour() + alpha()) } : {}),
    },
    held: [title],
  };
}

/** One change to the granted layer, of the sorts an agent makes. */
function change(layer: Layer, held: Layer[]): unknown {
  const set = (id: string, props: Record<string, unknown>) => ({ type: 'set', id, props });
  const x = Number(layer.x);
  const y = Number(layer.y);
  const width = Number(layer.width);
  const height = Number(layer.height);
  const sorts: Array<() => unknown> = [
    () => set('g', { x: x + between(-30, 30), y: y + between(-30, 30) }),
    () => set('g', { width: width + between(-20, 30), height: height + between(-15, 30) }),
    () => set('g', { x: x + 6, y: y + 6, width: width - 12, height: height - 12 }),
    () => set('g', { opacity: one([0.05, 0.4, 1]) }),
    () => set('g', { shadows: [shadow()] }),
    () => set('g', { shadows: [] }),
  ];
  if (layer.type !== 'text') sorts.push(() => set('g', { fills: solid(colour() + alpha()) }));
  if (layer.type === 'shape') sorts.push(() => set('g', { radius: one([0, 8, 30]) }));
  if (layer.shape === 'star') sorts.push(() => set('g', { ratio: one([0.2, 0.9]) }));
  if (layer.type === 'text')
    sorts.push(
      () => set('g', { text: words() }),
      () => set('g', { textStyle: { fontSize: 20, color: colour() } }),
      () => set('g', { fills: solid(colour() + alpha()) }),
    );
  if (held.length > 0)
    sorts.push(
      () => set('t', { text: words() }),
      () => set('t', { textStyle: { fontSize: 14, color: colour() } }),
      () => ({
        type: 'insert',
        parent: 'g',
        nodes: [textLayer({ id: 'more', x: 6, y: 34, width: width - 12, height: 20 })],
      }),
    );
  return one(sorts)();
}

function design(layers: Layer[], held: Layer[]): DesignDocument {
  const board = {
    id: 'board',
    type: 'artboard',
    x: 0,
    y: 0,
    width: WIDTH,
    height: HEIGHT,
    clip: true,
    fills: solid('#ffffff'),
    children: layers.map((layer) => layer.id),
  };
  return {
    format: 'akdesign',
    version: 1,
    id: 'design-pixels',
    name: 'Pixels',
    children: ['board'],
    nodes: Object.fromEntries(
      [board, ...layers, ...held].map((node) => [node.id, node as unknown as DesignNode]),
    ),
  };
}

type Box = { x: number; y: number; width: number; height: number };

/** The line boxes, on the canvas, of the letters of one text layer. */
function lines(document: DesignDocument, id: string): Box[] {
  const item = sceneOf(document).items.get(id);
  const text = item?.text;
  if (!item || !text) return [];
  const { x, y } = item.shown.bounds;
  return text.lines.flatMap((line) =>
    line.fragments.map((fragment) => ({
      x: x + fragment.x,
      y: y + text.ink.top,
      width: fragment.width,
      height: text.ink.bottom - text.ink.top,
    })),
  );
}

/**
 * Where a retitled or restyled text lays letters over the line box its letters
 * had already. Other letters cover other pixels of what lies below, and the rule
 * allows that: a title can be changed where it stands. Past the old line box,
 * and for every other change, each newly hidden pixel counts.
 */
function retitled(before: DesignDocument, after: DesignDocument, op: unknown): Box[] {
  const { type, id, props } = op as { type: string; id?: string; props?: object };
  if (type !== 'set' || !id || !props || !('text' in props || 'textStyle' in props)) return [];
  const now = lines(after, id);
  return lines(before, id).flatMap((old) =>
    now.map((made) => {
      const x = Math.max(old.x, made.x);
      const y = Math.max(old.y, made.y);
      return {
        x,
        y,
        width: Math.min(old.x + old.width, made.x + made.width) - x,
        height: Math.min(old.y + old.height, made.y + made.height) - y,
      };
    }),
  );
}

/** The design without one layer of the artboard. */
function without(document: DesignDocument, id: string): DesignDocument {
  const nodes = structuredClone(document.nodes) as Record<string, DesignNode>;
  const board = nodes.board as unknown as { children: string[] };
  board.children = board.children.filter((child) => child !== id);
  const gone = [id];
  for (const each of gone) {
    gone.push(...((nodes[each] as { children?: string[] } | undefined)?.children ?? []));
    delete nodes[each];
  }
  return { ...document, nodes };
}

// Every text here is set in the default family. Embedding the other bundled
// faces draws the same pixels and makes each image megabytes to decode.
const families = canvasFontFaceCss([DEFAULT_FAMILY]);
const svg = (document: DesignDocument) => sceneToSvg(sceneOf(document), { fontCss: families });

test('what is accepted hides nothing outside the grant', async ({ page }) => {
  test.setTimeout(600_000);
  await page.setContent('<canvas></canvas>');
  await page.evaluate(
    ([width, height]) => {
      const canvas = document.querySelector('canvas') as HTMLCanvasElement;
      canvas.width = width as number;
      canvas.height = height as number;
    },
    [WIDTH, HEIGHT],
  );

  /**
   * For one outside layer: how many pixels of it the granted layer hides after
   * the change and did not before, and how many it hides in each.
   */
  const measure = (drawn: string[], excused: Box[]) =>
    page.evaluate(
      async ({ drawn, seen, excused }) => {
        const canvas = document.querySelector('canvas') as HTMLCanvasElement;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) throw new Error('no canvas');
        const pixels: Uint8ClampedArray[] = [];
        for (const source of drawn) {
          const image = new Image();
          image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
          await image.decode();
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0);
          pixels.push(context.getImageData(0, 0, canvas.width, canvas.height).data);
        }
        const [alone, bare, before, beforeBare, after, afterBare] = pixels as [
          Uint8ClampedArray,
          Uint8ClampedArray,
          Uint8ClampedArray,
          Uint8ClampedArray,
          Uint8ClampedArray,
          Uint8ClampedArray,
        ];
        /** How much the layer changes the pixel that starts at `at`. */
        const shows = (a: Uint8ClampedArray, b: Uint8ClampedArray, at: number) =>
          Math.max(
            Math.abs((a[at] as number) - (b[at] as number)),
            Math.abs((a[at + 1] as number) - (b[at + 1] as number)),
            Math.abs((a[at + 2] as number) - (b[at + 2] as number)),
          );
        const { width, height } = canvas;
        const own = (x: number, y: number) => shows(alone, bare, (y * width + x) * 4);
        const newly = { count: 0, before: 0, after: 0 };
        for (let y = 1; y < height - 1; y += 1)
          for (let x = 1; x < width - 1; x += 1) {
            // Only pixels within the layer, not on its own soft edge.
            const inside = [-1, 0, 1].every((dy) =>
              [-1, 0, 1].every((dx) => own(x + dx, y + dy) > seen),
            );
            if (!inside) continue;
            const at = (y * width + x) * 4;
            const was = own(x, y) - shows(before, beforeBare, at);
            const is = own(x, y) - shows(after, afterBare, at);
            if (was > seen) newly.before += 1;
            if (is > seen) newly.after += 1;
            const letters = excused.some(
              (box) =>
                x >= Math.floor(box.x) &&
                x < box.x + box.width &&
                y >= Math.floor(box.y) &&
                y < box.y + box.height,
            );
            if (is - was > seen && !letters) newly.count += 1;
          }
        return newly;
      },
      { drawn, seen: SEEN, excused },
    );

  const hid: string[] = [];
  const harmless: string[] = [];
  const tally = { accepted: 0, refused: 0, other: 0 };
  for (let round = 0; round < ROUNDS; round += 1) {
    state = SEED + round * 7919;
    const outside = [outsider('under'), outsider('below')];
    const { layer, held } = granted();
    const before = design([...outside, layer], held);
    const op = change(layer, held);
    const ws = workspace(before);
    let answer: { ok: boolean; rejected?: Array<{ reason: string }> };
    let after: DesignDocument | undefined;
    try {
      ws.grant(['g'], { classes: ['content', 'style', 'geometry'] });
      const file = 'cards.akdesign';
      answer = (await ws.run({
        action: 'preview',
        file,
        baseRevision: ws.revision(),
        ops: [op],
      })) as typeof answer;
      if (answer.ok) {
        await ws.run({
          action: 'apply',
          file,
          proposalId: (answer as unknown as { proposalId: string }).proposalId,
          baseRevision: (answer as unknown as { baseRevision: string }).baseRevision,
          confirm: true,
        });
        after = ws.read();
      }
    } finally {
      ws.close();
    }
    const covers = answer.rejected?.some((entry) => entry.reason === 'covers') === true;
    if (!answer.ok && !covers) {
      tally.other += 1;
      continue;
    }
    // A refused change is drawn as it would have been.
    if (!after) {
      const nodes = structuredClone(before.nodes) as unknown as Record<string, Layer>;
      const command = op as { type: string; id?: string; props?: object; nodes?: Layer[] };
      if (command.type === 'set')
        Object.assign(nodes[command.id as string] as Layer, command.props);
      else {
        const [added] = command.nodes as [Layer];
        nodes[added.id] = added;
        (nodes.g as unknown as { children: string[] }).children.push(added.id);
      }
      after = { ...before, nodes: nodes as unknown as DesignDocument['nodes'] };
    }
    tally[answer.ok ? 'accepted' : 'refused'] += 1;
    let hidden = 0;
    const excused = retitled(before, after, op);
    for (const target of outside) {
      const only = design([target], []);
      const found = await measure(
        [
          svg(only),
          svg(design([], [])),
          svg(before),
          svg(without(before, target.id)),
          svg(after),
          svg(without(after, target.id)),
        ],
        excused,
      );
      // A layer the granted one lay wholly on stays its backdrop: moving on it
      // hides no more of it than before.
      const lies = (document: DesignDocument) => {
        const g = document.nodes.g as unknown as Record<'x' | 'y' | 'width' | 'height', number>;
        const t = target as unknown as Record<'x' | 'y' | 'width' | 'height', number>;
        return (
          g.x >= t.x &&
          g.y >= t.y &&
          g.x + g.width <= t.x + t.width &&
          g.y + g.height <= t.y + t.height
        );
      };
      if (lies(before) && lies(after) && found.after <= found.before + PIXELS) continue;
      hidden = Math.max(hidden, found.count);
    }
    const said = `round ${round}: ${hidden} px; ${JSON.stringify({ outside, layer, held, op })}`;
    if (answer.ok && hidden >= PIXELS) hid.push(said);
    if (!answer.ok && hidden === 0) harmless.push(said);
  }
  console.log(JSON.stringify(tally));
  console.log(`accepted but hiding: ${hid.length}\n${hid.join('\n')}`);
  console.log(`refused with nothing hidden: ${harmless.length}\n${harmless.join('\n')}`);
  expect(tally.accepted).toBeGreaterThan(ROUNDS / 5);
  expect(tally.refused).toBeGreaterThan(ROUNDS / 10);
  // The comparison sees covering: many refused changes do hide something.
  expect(tally.refused - harmless.length).toBeGreaterThan(ROUNDS / 20);
  expect(hid).toEqual([]);
});
