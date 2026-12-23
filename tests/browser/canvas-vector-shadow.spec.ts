/** Shadow spread as the browser paints it: against its own box shadows, and in time. */

import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { imageSvg, insertImageCommands } from '../../src/canvas/image/index.js';
import { layerPaint, outlineSvg, shapeOutline, vectorSvg } from '../../src/canvas/vector/index.js';
import { applyCommands } from '../../src/design/commands/index.js';
import type { DesignDocument, DesignNode, Shadow } from '../../src/design/types.js';

const white = { kind: 'solid', color: '#ffffff' };
const box = { x: 60, y: 50, width: 120, height: 90 };

const svgOf = (node: object) => {
  const doc: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: ['s'],
    nodes: { s: { id: 's', ...box, ...node } as unknown as DesignNode },
  };
  const layer = doc.nodes.s as DesignNode;
  const fragment = vectorSvg(doc, layer, layer, { idPrefix: 's' });
  if (!fragment) throw new Error('not a vector layer');
  return `<defs>${fragment.defs}</defs>${fragment.body}`;
};

const show = async (page: Page, body: string) => {
  await page.setViewportSize({ width: 260, height: 200 });
  await page.setContent(`<!doctype html><body style="margin:0;background:#fff">${body}`);
  return page.screenshot();
};

const svgPage = (inner: string, x = box.x, y = box.y) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="200" style="display:block"><g transform="translate(${x} ${y})">${inner}</g></svg>`;

/** Pixels that differ by more than a soft edge can explain. */
async function offPixels(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async (urls) => {
      const [p, q] = await Promise.all(
        urls.map(async (url) => {
          const image = await createImageBitmap(await (await fetch(url)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext(
            '2d',
          ) as OffscreenCanvasRenderingContext2D;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      let off = 0;
      for (let i = 0; i < (p as Uint8ClampedArray).length; i += 4)
        if (Math.abs((p?.[i] ?? 0) - (q?.[i] ?? 0)) > 96) off += 1;
      return off;
    },
    [a, b].map((s) => `data:image/png;base64,${s.toString('base64')}`),
  );
}

/** What is at each point: the red shadow, the white page or the paint. */
async function classify(page: Page, body: string, points: [number, number][], x = box.x) {
  const shot = await show(page, svgPage(body, x));
  return page.evaluate(
    async ({ url, points }) => {
      const image = await createImageBitmap(await (await fetch(url)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext(
        '2d',
      ) as OffscreenCanvasRenderingContext2D;
      context.drawImage(image, 0, 0);
      return points.map(([x, y]) => {
        const [r, g] = context.getImageData(x, y, 1, 1).data;
        return r === 255 && g === 0 ? 'shadow' : g === 255 ? 'blank' : 'paint';
      });
    },
    { url: `data:image/png;base64,${shot.toString('base64')}`, points },
  );
}

const shapes = {
  rectangle: { node: { shape: 'rectangle' }, css: '0' },
  rounded: { node: { shape: 'rectangle', radius: 24 }, css: '24px' },
  ellipse: { node: { shape: 'ellipse' }, css: '50%' },
};

test('a small spread paints what a box shadow of the browser does', async ({ page }) => {
  const worst: string[] = [];
  for (const [name, { node, css }] of Object.entries(shapes))
    for (const inset of [false, true])
      for (const spread of [-7, 2, 12])
        for (const blur of [0, 8]) {
          const x = 9;
          const y = 6;
          const theirs = await show(
            page,
            `<div style="position:absolute;left:${box.x}px;top:${box.y}px;width:${box.width}px;height:${box.height}px;background:#fff;border-radius:${css};box-shadow:${inset ? 'inset ' : ''}${x}px ${y}px ${blur}px ${spread}px #000"></div>`,
          );
          const ours = await show(
            page,
            svgPage(
              svgOf({
                type: 'shape',
                ...node,
                fills: [white],
                shadows: [{ x, y, blur, spread, inset, color: '#000000' }],
              }),
            ),
          );
          const off = await offPixels(page, theirs, ours);
          if (off > 60) worst.push(`${name} ${inset ? 'inset ' : ''}${spread} ${blur}: ${off}`);
        }
  expect(worst).toEqual([]);
});

test('a spread keeps sharp corners, dashes, open ends and stroke alignment', async ({ page }) => {
  const black = { kind: 'solid', color: '#000000' };
  const shadow = (spread: number): Shadow[] => [{ x: 0, y: 0, blur: 0, spread, color: '#ff0000' }];
  const at = (node: object, points: [number, number][]) => classify(page, svgOf(node), points);
  const line = {
    type: 'path',
    subpaths: [
      {
        closed: false,
        points: [
          { x: 20, y: 40 },
          { x: 100, y: 40 },
        ],
      },
    ],
    strokes: [{ paint: black, width: 6 }],
  };
  // The line runs from (80, 90) to (160, 90).
  expect(
    await at({ ...line, shadows: shadow(10) }, [
      [73, 90],
      [120, 79],
      [167, 90],
      [67, 90],
      [120, 75],
    ]),
  ).toEqual(['shadow', 'shadow', 'shadow', 'blank', 'blank']);
  expect(
    await at(
      { ...line, strokes: [{ paint: black, width: 6, dash: [20, 20] }], shadows: shadow(5) },
      [
        [103, 90],
        [110, 90],
        [117, 90],
      ],
    ),
  ).toEqual(['shadow', 'blank', 'shadow']);
  const square = { type: 'shape', shape: 'rectangle' };
  // Box from (60, 50) to (180, 140).
  expect(await at({ ...square, fills: [black], shadows: shadow(12) }, [[49, 39]])).toEqual([
    'shadow',
  ]);
  // An inner shadow spread past the middle covers all of it; an outer one shrunk
  // that far is gone.
  const deep = (inset: boolean) => ({
    ...square,
    fills: [{ kind: 'solid', color: '#ffffff' }],
    shadows: [{ x: 0, y: 0, blur: 0, spread: inset ? 2000 : -2000, inset, color: '#ff0000' }],
  });
  expect(await at(deep(true), [[120, 95]])).toEqual(['shadow']);
  expect(
    await at({ ...deep(false), fills: [black] }, [
      [120, 95],
      [55, 95],
    ]),
  ).toEqual(['paint', 'blank']);
  for (const [align, inner, outer] of [
    ['inside', 6, 0],
    ['outside', 0, 6],
    ['center', 3, 3],
  ] as const) {
    const ring = { ...square, strokes: [{ paint: black, width: 6, align }], shadows: shadow(5) };
    expect(
      await at(ring, [
        [60 - outer - 3, 95],
        [60 - outer - 7, 95],
        [60 + inner + 3, 95],
        [60 + inner + 7, 95],
      ]),
      align,
    ).toEqual(['shadow', 'blank', 'shadow', 'blank']);
  }
});

const black = { kind: 'solid', color: '#000000' };
const red = (spread: number, x = 0): Shadow[] => [{ x, y: 0, blur: 0, spread, color: '#ff0000' }];
const pathOf = (closed: boolean, points: [number, number][]) => ({
  type: 'path',
  subpaths: [{ closed, points: points.map(([x, y]) => ({ x, y })) }],
});

test('a spread shadow reaches the tips of its sharp corners', async ({ page }) => {
  // The box is from (60, 50) to (160, 150) on the page: both apexes are at (110, 50).
  const node = { type: 'shape', x: 0, y: 0, width: 100, height: 100, fills: [black] };
  const triangle = { ...node, shape: 'polygon', sides: 3, shadows: red(20) };
  expect(await classify(page, svgOf(triangle), [[110, 20]])).toEqual(['shadow']);
  const star = { ...node, shape: 'star', sides: 5, shadows: red(18) };
  expect(await classify(page, svgOf(star), [[110, 17]])).toEqual(['shadow']);
});

test('a filled open path grows and shrinks along its closed outline', async ({ page }) => {
  // (60, 50), (160, 100) and (60, 150) on the page; the closing edge is at x = 60.
  const open = pathOf(false, [
    [0, 0],
    [100, 50],
    [0, 100],
  ]);
  const node = { ...open, width: 100, height: 100, fills: [black] };
  expect(
    await classify(page, svgOf({ ...node, shadows: red(20) }), [
      [50, 100],
      [42, 100],
    ]),
  ).toEqual(['shadow', 'shadow']);
  expect(
    await classify(page, svgOf({ ...node, shadows: red(-10, 120) }), [
      [181, 100],
      [188, 100],
      [193, 100],
    ]),
  ).toEqual(['blank', 'blank', 'shadow']);
});

test('dashes reach as far as the spread, whatever their caps', async ({ page }) => {
  // The line runs from (60, 90) to (160, 90).
  const line = (length: number, cap: string, spread: number) => ({
    ...pathOf(false, [
      [0, 40],
      [length, 40],
    ]),
    width: length,
    height: 80,
    strokes: [{ paint: black, width: 10, cap, dash: [20, 60] }],
    shadows: red(spread),
  });
  for (const cap of ['round', 'square'])
    expect(
      await classify(page, svgOf(line(100, cap, 10)), [
        [93, 90],
        [97, 90],
        [105, 90],
      ]),
      cap,
    ).toEqual(['shadow', 'blank', 'blank']);
  // The path ends at (120, 90), in a gap.
  expect(
    await classify(page, svgOf(line(60, 'butt', 10)), [
      [88, 90],
      [122, 90],
      [125, 90],
      [128, 90],
      [53, 90],
    ]),
  ).toEqual(['shadow', 'blank', 'blank', 'blank', 'shadow']);
});

test('a painted frame casts a wide shadow from its outline', async ({ page }) => {
  const size = { width: 40, height: 40 };
  const doc: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: ['f'],
    nodes: {
      f: {
        id: 'f',
        type: 'frame',
        x: 0,
        y: 0,
        ...size,
        fills: [black],
        shadows: red(100),
      } as never,
    },
  };
  const fragment = outlineSvg(
    shapeOutline({ shape: 'rectangle' }, size),
    layerPaint(doc, doc.nodes.f as DesignNode),
    size,
    { idPrefix: 'f' },
    '<circle cx="20" cy="20" r="5" fill="#fff"/>',
  );
  const body = `<defs>${fragment.defs}</defs>${fragment.body}`;
  // Box from (150, 50): the shadow starts 100 to its left.
  expect(
    await classify(
      page,
      body,
      [
        [54, 70],
        [46, 70],
      ],
      150,
    ),
  ).toEqual(['shadow', 'blank']);
});

/** A small repeatable generator. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

interface Case {
  name: string;
  node: object;
  /** Where its sharp corners can be, on the page. */
  vertices: [number, number][];
  spread: number;
  width: number;
  join: string;
  loose: boolean;
  /** Pixels allowed to differ. */
  slack: number;
}

const PANEL = 240;
const ORIGIN = 60;

function randomCase(next: () => number, i: number): Case {
  const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)] as T;
  const closed = next() < 0.5;
  const smooth = next() < 0.35;
  const count = 3 + Math.floor(next() * 4);
  // Corners around the middle, in turn, so the outline does not cross itself.
  const turn = closed ? Math.PI * 2 : Math.PI * 1.4;
  const points = Array.from({ length: count }, (_, k) => {
    const angle = ((k + 0.2 + next() * 0.6) / count) * turn;
    const radius = 30 + next() * 30;
    return { x: 60 + radius * Math.cos(angle), y: 60 + radius * Math.sin(angle) };
  });
  const anchors = points.map((p, k) => {
    if (!smooth) return p;
    const before = points[k - 1] ?? (closed ? points[count - 1] : p);
    const after = points[k + 1] ?? (closed ? points[0] : p);
    const dx = ((after?.x ?? p.x) - (before?.x ?? p.x)) / 6;
    const dy = ((after?.y ?? p.y) - (before?.y ?? p.y)) / 6;
    return { ...p, in: { x: p.x - dx, y: p.y - dy }, out: { x: p.x + dx, y: p.y + dy } };
  });
  const stroked = next() < 0.65;
  const filled = !stroked || next() < 0.4;
  const spread = (next() < 0.5 ? 1 : -1) * Math.round(3 + next() * (stroked && !filled ? 9 : 11));
  const width = Math.round(spread < 0 && !filled ? 2 * -spread + 4 + next() * 8 : 4 + next() * 12);
  // Under a shrunk shadow a see-through fill must stay so beside an opaque stroke.
  const clear = filled && next() < 0.35;
  const join = pick(['miter', 'round', 'bevel']);
  const cap = pick(['butt', 'round', 'square']);
  const align = pick(closed ? ['inside', 'center', 'outside'] : ['center']);
  const short = next();
  const dash =
    stroked && next() < 0.6
      ? short < 0.2 && cap !== 'butt'
        ? [0, Math.round(16 + next() * 20)]
        : short < 0.4
          ? [2 + Math.floor(next() * 3), Math.round(14 + next() * 24)]
          : [Math.round(2 * Math.max(0, -spread) + 8 + next() * 20), Math.round(8 + next() * 30)]
      : [];
  const stroke = { paint: black, width, align, cap, join, dash };
  // A solid stroke as wide as the dashed one over it.
  const both = dash.length > 0 && next() < 0.3;
  return {
    name: `${i}: ${closed ? 'closed' : 'open'} ${smooth ? 'smooth' : 'corners'} ${filled ? (clear ? 'clear ' : 'filled ') : ''}${stroked ? `${align} ${width} ${cap} ${join} [${dash}] ${both ? 'and solid ' : ''}` : ''}spread ${spread}`,
    node: {
      type: 'path',
      x: 0,
      y: 0,
      width: 120,
      height: 120,
      subpaths: [{ closed, points: anchors }],
      ...(filled ? { fills: [clear ? { ...black, color: '#00000060' } : black] } : {}),
      ...(stroked ? { strokes: both ? [stroke, { ...stroke, dash: [] }] : [stroke] } : {}),
    },
    vertices: (smooth ? (closed ? [] : [points[0], points[count - 1]]) : points).map((p) => [
      ORIGIN + (p?.x ?? 0),
      ORIGIN + (p?.y ?? 0),
    ]),
    spread,
    width: stroked ? (align === 'center' ? width / 2 : width) : 0,
    join: stroked ? join : 'miter',
    // Dashes shrink on their own beside a shrunk fill, which may leave a gap.
    loose: filled && spread < 0 && dash.length > 0 && !both,
    // A dash end moves by a length along the outline, so away from a curved
    // outline it moves a little more or less than the spread.
    slack: smooth && dash.length ? 100 : 20,
  };
}

/**
 * The shadow of each shape against the distance to what it paints, measured
 * from its own pixels. Allowed to differ: within two pixels of an edge, and
 * where corners stay sharp (or beveled) instead of turning round.
 */
test('random spread shadows keep their distance from the paint', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 2 * PANEL, height: PANEL });
  const next = random(20260101);
  const wrong: string[] = [];
  for (let i = 0; i < 80; i += 1) {
    const c = randomCase(next, i);
    // The paint on the left, its shadow alone on the right.
    const body = svgOf({ ...c.node, shadows: red(c.spread, PANEL) });
    await page.setContent(
      `<!doctype html><body style="margin:0;background:#fff"><svg xmlns="http://www.w3.org/2000/svg" width="${2 * PANEL}" height="${PANEL}" style="display:block"><g transform="translate(${ORIGIN} ${ORIGIN})">${body}</g></svg>`,
    );
    const shot = await page.screenshot();
    const off = await page.evaluate(
      async ({ url, size, c }) => {
        const image = await createImageBitmap(await (await fetch(url)).blob());
        const context = new OffscreenCanvas(image.width, image.height).getContext(
          '2d',
        ) as OffscreenCanvasRenderingContext2D;
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        const cast = (x: number, y: number) => {
          const at = 4 * (y * image.width + x);
          return (data[at] ?? 0) > 127 && (data[at + 1] ?? 0) < 200;
        };
        const paint = (x: number, y: number) => (data[4 * (y * image.width + x)] ?? 255) < 200;
        // How much of the white is covered, by the paint and by the shadow.
        const inked = (x: number, y: number) => 255 - (data[4 * (y * image.width + x)] ?? 255);
        const shaded = (x: number, y: number) =>
          255 - (data[4 * (y * image.width + x + size) + 1] ?? 255);
        const grow = c.spread > 0;
        // The pixels distances are measured to: the paint, or what is not paint.
        const marks: [number, number][] = [];
        for (let y = 1; y < size - 1; y += 1)
          for (let x = 1; x < size - 1; x += 1) {
            const own = paint(x, y) === grow;
            if (
              own &&
              [paint(x - 1, y), paint(x + 1, y), paint(x, y - 1), paint(x, y + 1)].includes(!grow)
            )
              marks.push([x, y]);
          }
        const q = Math.abs(c.spread);
        const near = (x: number, y: number, radius: number) =>
          c.vertices.some(([vx, vy]) => Math.hypot(x - vx, y - vy) <= radius);
        let missing = 0;
        let extra = 0;
        let darker = 0;
        for (let y = 0; y < size; y += 1)
          for (let x = 0; x < size; x += 1) {
            let distance = Number.POSITIVE_INFINITY;
            for (const [mx, my] of marks)
              distance = Math.min(distance, (mx - x) ** 2 + (my - y) ** 2);
            distance = Math.sqrt(distance);
            const shadow = cast(x + size, y);
            if (grow) {
              const d = paint(x, y) ? 0 : distance;
              if (!shadow && d < q - 2 && !(c.join === 'bevel' && near(x, y, c.width + q + 2)))
                missing += 1;
              // A grown butt or square end is a square, not a half circle.
              if (shadow && d > q * Math.SQRT2 + 2 && !near(x, y, 4 * (c.width + q) + 2))
                extra += 1;
            } else {
              const d = paint(x, y) ? distance : 0;
              // A shrunk inner corner stays sharp.
              if (!c.loose && !shadow && d > q + 2 && !near(x, y, 4 * q + 2)) missing += 1;
              if (shadow && d < q - 2 && !near(x, y, 4 * (c.width + q) + 2)) extra += 1;
              // A shrunk shadow is nowhere darker than what casts it.
              let most = 0;
              for (let dy = -1; dy <= 1; dy += 1)
                for (let dx = -1; dx <= 1; dx += 1)
                  if (x + dx >= 0 && x + dx < size && y + dy >= 0 && y + dy < size)
                    most = Math.max(most, inked(x + dx, y + dy));
              if (shaded(x, y) > most + 24) darker += 1;
            }
          }
        return { missing, extra, darker };
      },
      { url: `data:image/png;base64,${shot.toString('base64')}`, size: PANEL, c },
    );
    if (off.missing > c.slack || off.extra > c.slack || off.darker > c.slack)
      wrong.push(`${c.name}: ${off.missing} missing, ${off.extra} extra, ${off.darker} darker`);
  }
  expect(wrong).toEqual([]);
});

const sixteen = (inset: boolean, spread: number) =>
  Array.from({ length: 16 }, (_, i) => ({
    x: i,
    y: i,
    blur: 40,
    spread,
    inset,
    color: '#00000010',
  }));
const manyStar = { type: 'shape', shape: 'star', sides: 100, ratio: 0.5, radius: 0 };
const widest = [
  ['outer', { ...manyStar, fills: [white], shadows: sixteen(false, 2000) }],
  ['inner', { ...manyStar, fills: [white], shadows: sixteen(true, -2000) }],
  ['shrunk', { ...manyStar, fills: [white], shadows: sixteen(false, -2000) }],
  [
    'stroked',
    {
      type: 'shape',
      shape: 'ellipse',
      strokes: [{ paint: white, width: 8, align: 'outside', dash: [9, 4] }],
      shadows: sixteen(false, 2000),
    },
  ],
] as const;

// What the cost follows: the markup, and the surfaces a browser has to paint.
test('sixteen shadows at the widest spread stay small', () => {
  const took = widest.map(([name, node]) => {
    const markup = svgOf(node);
    const of = (tag: string) => markup.split(`<${tag} `).length - 1;
    expect(markup.length, name).toBeLessThan(80_000);
    expect(of('filter'), name).toBeLessThanOrEqual(17);
    expect(of('mask'), name).toBeLessThanOrEqual(name === 'stroked' ? 20 : 17);
    return `${name} ${markup.length}/${of('filter')}/${of('mask')}`;
  });
  console.log(took.join(', '));
});

test('the widest spread of sixteen shadows renders in time @perf', async ({ page }) => {
  const took: string[] = [];
  for (const [name, node] of widest) {
    const markup = svgPage(svgOf(node));
    const started = Date.now();
    await show(page, markup);
    const ms = Date.now() - started;
    took.push(`${name} ${ms} ms`);
    expect(ms, name).toBeLessThan(5000);
    // Magnified four times on a large page.
    await page.setViewportSize({ width: 1200, height: 900 });
    const again = Date.now();
    await page.setContent(
      `<!doctype html><body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900" style="display:block"><g transform="scale(4) translate(60 50)">${svgOf(node)}</g></svg>`,
    );
    await page.screenshot();
    took.push(`${name} at 4x ${Date.now() - again} ms`);
    // Most of this is sixteen blurs of the whole page, whatever the spread.
    expect(Date.now() - again, name).toBeLessThan(10_000);
  }
  console.log(took.join(', '));
});

/** A picture with sixteen shadows at a spread far past what a filter paints. */
function widePicture() {
  let doc: DesignDocument = { format: 'akdesign', version: 1, id: 'd', children: [], nodes: {} };
  const made = insertImageCommands(doc, readFileSync('fixtures/canvas/image/quadrants.png'), {
    id: 'i',
    ...box,
  });
  if (!made.ok) throw new Error(made.message);
  const shadows = Array.from({ length: 16 }, (_, i) => ({
    x: i,
    y: i,
    blur: 40,
    spread: 2000,
    color: '#00000010',
  }));
  const next = applyCommands(doc, [...made.commands, { type: 'set', id: 'i', props: { shadows } }]);
  if (!next.ok) throw new Error(next.message);
  doc = next.document;
  const node = doc.nodes.i as DesignNode;
  return imageSvg(doc, node, node, { idPrefix: 'i' });
}

test('a picture with sixteen wide shadows stays small', () => {
  const fragment = widePicture();
  const markup = `${fragment?.defs}${fragment?.body}`;
  const radii = [...markup.matchAll(/<feMorphology [^>]*radius="([\d.]+)"/g)].map((m) =>
    Number(m[1]),
  );
  expect(radii).toHaveLength(16);
  expect(Math.max(...radii)).toBe(64);
  expect(markup.split('<filter ').length - 1).toBeLessThanOrEqual(17);
});

test('a picture with sixteen wide shadows renders in time @perf', async ({ page }) => {
  const fragment = widePicture();
  const started = Date.now();
  await show(page, svgPage(`<defs>${fragment?.defs}</defs>${fragment?.body}`));
  const ms = Date.now() - started;
  console.log(`picture ${ms} ms`);
  expect(ms).toBeLessThan(5000);
});

test('a dotted stroke keeps its dots in a spread shadow', async ({ page }) => {
  // Dots at x = 60, 80, ... on the page, the shadow 40 below them.
  for (const cap of ['round', 'square'])
    for (const [spread, past] of [
      [4, 'shadow'],
      [-2, 'blank'],
    ] as const) {
      const node = {
        ...pathOf(false, [
          [0, 40],
          [100, 40],
        ]),
        width: 100,
        height: 80,
        strokes: [{ paint: black, width: 8, cap, dash: [0, 20] }],
        shadows: [{ x: 0, y: 40, blur: 0, spread, color: '#ff0000' }],
      };
      expect(
        await classify(page, svgOf(node), [
          [80, 130],
          [85, 130],
          [90, 130],
        ]),
        `${cap} ${spread}`,
      ).toEqual(['shadow', past, 'blank']);
    }
});

/** The green of each point: how much of a red shadow over white is missing there. */
async function greens(page: Page, body: string, points: [number, number][]) {
  const shot = await show(page, svgPage(body));
  return page.evaluate(
    async ({ url, points }) => {
      const image = await createImageBitmap(await (await fetch(url)).blob());
      const context = new OffscreenCanvas(image.width, image.height).getContext(
        '2d',
      ) as OffscreenCanvasRenderingContext2D;
      context.drawImage(image, 0, 0);
      return points.map(([x, y]) => context.getImageData(x, y, 1, 1).data[1] as number);
    },
    { url: `data:image/png;base64,${shot.toString('base64')}`, points },
  );
}

test('a shrunk shadow keeps the alpha of each paint', async ({ page }) => {
  // The box is from (60, 50) to (160, 150); the shadow lies 100 to the right.
  const node = {
    type: 'shape',
    shape: 'rectangle',
    width: 100,
    height: 100,
    fills: [{ kind: 'solid', color: '#0000001a' }],
    strokes: [{ paint: black, width: 12, align: 'inside' }],
    shadows: red(-5, 100),
  };
  const [middle, band] = await greens(page, svgOf(node), [
    [210, 100],
    [168, 100],
  ]);
  expect(middle).toBeGreaterThan(215);
  expect(band).toBeLessThan(10);
});

test('a filled layer shrunk keeps its dashed strokes, even with a clear fill', async ({ page }) => {
  const node = (fill: string) => ({
    type: 'shape',
    shape: 'rectangle',
    width: 100,
    height: 100,
    fills: [{ kind: 'solid', color: fill }],
    strokes: [{ paint: black, width: 12, align: 'outside', dash: [20, 10] }],
    shadows: red(-1, 140),
  });
  // The first dash runs from the top left corner; its shadow is around y = 44.
  for (const fill of ['#000000', '#00000000'])
    expect(await classify(page, svgOf(node(fill)), [[210, 44]]), fill).toEqual(['shadow']);
});

test('the corner of a moved butt end is not cut off', async ({ page }) => {
  const node = {
    ...pathOf(false, [
      [0, 0],
      [40, 40],
    ]),
    width: 40,
    height: 40,
    strokes: [{ paint: black, width: 2 }],
    shadows: red(60),
  };
  // The grown end at (100, 90) reaches along the line and 61 to each side of it.
  const along = 57 / Math.SQRT2;
  const across = 55 / Math.SQRT2;
  expect(
    await classify(page, svgOf(node), [
      [Math.round(100 + along + across - 2), Math.round(90 + along - across)],
    ]),
  ).toEqual(['shadow']);
});

test('a dashed and a solid stroke of one width shrink each at its own ends', async ({ page }) => {
  // The line runs from (60, 90) to (190, 90); the shadow is 40 below.
  const node = {
    ...pathOf(false, [
      [0, 40],
      [130, 40],
    ]),
    width: 130,
    height: 80,
    strokes: [
      { paint: black, width: 10, dash: [30, 20] },
      { paint: black, width: 10 },
    ],
    shadows: [{ x: 0, y: 40, blur: 0, spread: -3, color: '#ff0000' }],
  };
  expect(
    await classify(page, svgOf(node), [
      [61, 130],
      [66, 130],
    ]),
  ).toEqual(['blank', 'shadow']);
});

test('a filled open path keeps its caps in a shrunk shadow', async ({ page }) => {
  // The path starts at (60, 50) on the page; its shadow lies 100 to the right.
  for (const [cap, paint] of [
    ['round', black],
    ['square', black],
    ['round', { ...black, color: '#00000080' }],
  ] as const) {
    const node = {
      ...pathOf(false, [
        [0, 0],
        [60, 0],
        [30, 80],
      ]),
      width: 60,
      height: 80,
      fills: [paint],
      strokes: [{ paint, width: 30, cap }],
      shadows: red(-1, 100),
    };
    const [before] = await greens(page, svgOf(node), [[150, 50]]);
    expect(before, `${cap} ${paint.color}`).toBeLessThan(160);
  }
});

test('stacked see-through fills stay as dark in a shrunk shadow', async ({ page }) => {
  const half = { kind: 'solid', color: '#00000080' };
  for (const strokes of [[], [{ paint: black, width: 4, align: 'inside' }]]) {
    const node = {
      type: 'shape',
      shape: 'rectangle',
      width: 100,
      height: 100,
      fills: [half, half],
      strokes,
      shadows: red(-5, 100),
    };
    const [middle] = await greens(page, svgOf(node), [[210, 100]]);
    expect(Math.abs((middle as number) - 64), `${strokes.length}`).toBeLessThan(4);
  }
});
