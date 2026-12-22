/**
 * The browser as an independent oracle for vector layers: its own path
 * geometry for hit testing, and its own rendering of an SVG for the import.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import {
  imageSvg,
  importSvgCommands,
  insertImageCommands,
  probeImage,
} from '../../src/canvas/image/index.js';
import {
  distanceToOutline,
  evaluate,
  formatPathData,
  hitOutline,
  insideFill,
  type LayerPaint,
  type Outline,
  type Point,
  pathBounds,
  segmentsOf,
  shapeOutline,
  vectorSvg,
} from '../../src/canvas/vector/index.js';
import { parsePathData } from '../../src/canvas/vector/path-data.js';
import { applyCommands, type Command } from '../../src/design/commands/index.js';
import type { DesignDocument, DesignNode } from '../../src/design/types.js';

const RECORD = !!process.env.CANVAS_RECORD;
const empty = (): DesignDocument => ({
  format: 'akdesign',
  version: 1,
  id: 'd',
  children: [],
  nodes: {},
});
const applied = (doc: DesignDocument, commands: Command[]) => {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
};

/** A design as SVG, standing in for a renderer: groups nest, boxes turn about their centre. */
function markup(doc: DesignDocument, id: string): string {
  const node = doc.nodes[id] as DesignNode & { children?: string[] };
  const { x, y, width, height, rotation = 0, flipX, flipY } = node;
  const fragment =
    vectorSvg(doc, node, node, { idPrefix: id }) ?? imageSvg(doc, node, node, { idPrefix: id });
  const inner = fragment
    ? `<defs>${fragment.defs}</defs>${fragment.body}`
    : clipped(node, (node.children ?? []).map((child) => markup(doc, child)).join(''));
  const turn = `translate(${x + width / 2} ${y + height / 2}) rotate(${rotation}) scale(${flipX ? -1 : 1} ${flipY ? -1 : 1}) translate(${-width / 2} ${-height / 2})`;
  return `<g transform="${turn}" opacity="${node.opacity ?? 1}">${inner}</g>`;
}

/** A clipping frame cuts its children off at its box, as the renderer does. */
const clipped = (node: DesignNode, inner: string) =>
  node.type === 'frame' && (node as { clip?: boolean }).clip
    ? `<svg width="${node.width}" height="${node.height}" overflow="hidden">${inner}</svg>`
    : inner;

const page1 = async (page: Page, width: number, height: number, body: string) => {
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<!doctype html><body style="margin:0;background:#fff"><svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" style="display:block">${body}</svg>`,
  );
};

/** The colours at some points of a screenshot of the page. */
async function pixels(page: Page, shot: Buffer, points: [number, number][]): Promise<number[][]> {
  return page.evaluate(
    async ({ url, points }) => {
      const image = await createImageBitmap(await (await fetch(url)).blob());
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
      context.drawImage(image, 0, 0);
      return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)]);
    },
    { url: `data:image/png;base64,${shot.toString('base64')}`, points },
  );
}

const size = { width: 200, height: 160 };
const none = [0, 0, 0, 0] as [number, number, number, number];
const outlines: Record<string, Outline> = {
  star: shapeOutline({ shape: 'star', radii: none, sides: 7, ratio: 0.45 }, size),
  ellipse: shapeOutline({ shape: 'ellipse', radii: none }, size),
  rounded: shapeOutline({ shape: 'rectangle', radii: [40, 8, 60, 0] }, size),
  crossing: {
    fillRule: 'evenodd',
    subpaths: parsePathData(
      'M10 80C10 -40 190 200 190 80S10 200 10 80ZM40 40L160 40L60 140L100 10L140 140Z',
      { points: 100, subpaths: 10 },
    ).subpaths,
  },
  winding: {
    fillRule: 'nonzero',
    subpaths: parsePathData('M20 20L180 20L40 150L100 0L160 150Z', { points: 9, subpaths: 1 })
      .subpaths,
  },
};

test('hit testing and bounds agree with the browser', async ({ page }) => {
  await page.setContent('<svg xmlns="http://www.w3.org/2000/svg"><path id="p"/></svg>');
  const stroke = 14;
  for (const [name, outline] of Object.entries(outlines)) {
    const grid: [number, number][] = [];
    for (let x = -9.5; x < 212; x += 3.7) for (let y = -9.5; y < 172; y += 3.7) grid.push([x, y]);
    const theirs = await page.evaluate(
      ({ d, rule, grid, stroke }) => {
        const path = document.querySelector('#p') as SVGPathElement;
        path.setAttribute('d', d);
        path.setAttribute('fill-rule', rule);
        path.setAttribute(
          'style',
          `stroke:#000;stroke-width:${stroke};stroke-linejoin:round;stroke-linecap:round`,
        );
        const root = path.ownerSVGElement as SVGSVGElement;
        const box = path.getBBox();
        return {
          box: [box.x, box.y, box.width, box.height],
          hits: grid.map(([x, y]) => {
            const point = root.createSVGPoint();
            point.x = x;
            point.y = y;
            return [path.isPointInFill(point), path.isPointInStroke(point)];
          }),
        };
      },
      { d: formatPathData(outline.subpaths), rule: outline.fillRule, grid, stroke },
    );
    const wrong: string[] = [];
    let compared = 0;
    grid.forEach(([x, y], i) => {
      const distance = distanceToOutline(outline, { x, y });
      const [fill, on] = theirs.hits[i] as [boolean, boolean];
      // On the very edge either answer is right.
      if (distance > 0.5) {
        compared += 1;
        if (insideFill(outline, { x, y }) !== fill) wrong.push(`fill ${x},${y}`);
      }
      if (Math.abs(distance - stroke / 2) > 0.4 && distance <= stroke / 2 !== on)
        wrong.push(`stroke ${x},${y} at ${distance}`);
    });
    expect(wrong, name).toEqual([]);
    expect(compared, name).toBeGreaterThan(1000);
    const ours = pathBounds(outline.subpaths) as NonNullable<ReturnType<typeof pathBounds>>;
    [ours.x, ours.y, ours.width, ours.height].forEach((v, i) => {
      expect(Math.abs(v - (theirs.box[i] as number)), `${name} box`).toBeLessThan(0.05);
    });
  }
});

test('strokes, gradients, shadows and crops are painted where they are said to be', async ({
  page,
}) => {
  const solid = (color: string) => ({ kind: 'solid' as const, color });
  const square = (id: string, x: number, more: object) =>
    ({
      id,
      type: 'shape',
      shape: 'rectangle',
      x,
      y: 30,
      width: 60,
      height: 60,
      ...more,
    }) as unknown as DesignNode;
  const stroked = (align: string) => ({
    fills: [solid('#00ff00')],
    strokes: [{ paint: solid('#0000ff'), width: 10, align }],
  });
  const squares = [
    square('in', 20, stroked('inside')),
    square('mid', 110, stroked('center')),
    square('out', 200, stroked('outside')),
    square('ramp', 290, {
      fills: [
        {
          kind: 'linear',
          stops: [
            { at: 0, color: '#000000' },
            { at: 1, color: '#ff0000' },
          ],
        },
      ],
    }),
    square('drop', 380, {
      fills: [solid('#ffffff')],
      shadows: [{ x: 14, y: 0, blur: 0, color: '#000000' }],
    }),
    square('inset', 470, {
      fills: [solid('#ffffff')],
      shadows: [{ x: 14, y: 0, blur: 0, color: '#000000', inset: true }],
    }),
  ];
  let doc = applied(
    empty(),
    squares.map((node) => ({ type: 'insert' as const, parent: null, nodes: [node] })),
  );
  const file = readFileSync('fixtures/canvas/image/quadrants.png');
  const picture = (id: string, x: number, more: object) => {
    const result = insertImageCommands(doc, file, { id, x, y: 120, width: 80, height: 40 });
    if (!result.ok) throw new Error(result.message);
    doc = applied(doc, result.commands);
    doc = applied(doc, [{ type: 'set', id, props: more as Record<string, unknown> }]);
  };
  // Red and green above, blue and yellow below.
  picture('fill', 20, { fit: 'fill' });
  picture('cover', 120, { fit: 'cover' });
  picture('contain', 220, { fit: 'contain' });
  picture('cropped', 320, { fit: 'fill', crop: { x: 0.5, y: 0.5, width: 0.5, height: 0.5 } });
  picture('round', 420, { fit: 'fill', radius: 20 });
  await page1(page, 560, 180, doc.children.map((id) => markup(doc, id)).join(''));
  const shot = await page.screenshot();
  if (RECORD) {
    mkdirSync('docs/artifacts', { recursive: true });
    writeFileSync('docs/artifacts/canvas-vector-paint.png', shot);
  }
  const white = [255, 255, 255];
  const green = [0, 255, 0];
  const blue = [0, 0, 255];
  const black = [0, 0, 0];
  const red = [255, 0, 0];
  const yellow = [255, 255, 0];
  const cases: [string, [number, number], number[]][] = [
    // Just outside and just inside the left edge of each square.
    ['inside, out', [17, 60], white],
    ['inside, in', [23, 60], blue],
    ['inside, deeper', [33, 60], green],
    ['centred, out', [107, 60], blue],
    ['centred, in', [113, 60], blue],
    ['centred, deeper', [118, 60], green],
    ['outside, out', [193, 60], blue],
    ['outside, in', [203, 60], green],
    ['drop shadow', [446, 60], black],
    ['drop shadow hidden by the fill', [410, 60], white],
    ['inset shadow', [475, 60], black],
    ['inset, past it', [500, 60], white],
    ['inset casts nothing outside', [536, 60], white],
    ['fill, top left', [30, 125], red],
    ['fill, top right', [90, 125], green],
    ['fill, bottom left', [30, 155], blue],
    ['cover trims top and bottom', [130, 121], red],
    ['contain leaves the sides', [225, 140], white],
    ['contain shows all', [245, 125], red],
    ['crop keeps the yellow quarter', [360, 140], yellow],
    ['rounded corner', [422, 122], white],
    ['inside the rounded picture', [440, 130], red],
  ];
  const got = await pixels(
    page,
    shot,
    cases.map(([, at]) => at),
  );
  for (const [i, [name, , want]] of cases.entries()) expect(got[i], name).toEqual(want);
  const [left, right] = await pixels(page, shot, [
    [292, 60],
    [347, 60],
  ]);
  expect(left?.[0]).toBeLessThan(20);
  expect(right?.[0]).toBeGreaterThan(235);
});

/** The share of the drawn pixels of `original` that `imported` paints differently. */
async function differing(page: Page, original: Buffer, imported: Buffer): Promise<number> {
  return page.evaluate(
    async (urls) => {
      const [a, b] = await Promise.all(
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
      let drawn = 0;
      for (let i = 0; i < (a as Uint8ClampedArray).length; i += 4) {
        const difference = Math.max(
          ...[0, 1, 2].map((c) => Math.abs((a?.[i + c] ?? 0) - (b?.[i + c] ?? 0))),
        );
        if ([0, 1, 2].some((c) => a?.[i + c] !== 255)) drawn += 1;
        if (difference > 24) off += 1;
      }
      return off / drawn;
    },
    [original, imported].map((s) => `data:image/png;base64,${s.toString('base64')}`),
  );
}

test('an imported drawing renders like the file it came from', async ({ page }) => {
  const source = readFileSync('fixtures/canvas/image/fidelity.svg', 'utf8');
  const result = importSvgCommands(empty(), source, { x: 0, y: 0 });
  if (!result.ok) throw new Error(result.message);
  // The one loss: the stroke of the slanted ellipse is drawn with one width.
  expect(result.report.map((r) => r.what)).toEqual(['stroke-width']);
  const doc = applied(empty(), result.commands);
  await page1(page, 240, 160, source);
  const original = await page.screenshot();
  await page1(page, 240, 160, markup(doc, result.id));
  const imported = await page.screenshot();
  if (RECORD) {
    mkdirSync('docs/artifacts', { recursive: true });
    writeFileSync('docs/artifacts/canvas-svg-source.png', original);
    writeFileSync('docs/artifacts/canvas-svg-imported.png', imported);
  }
  const share = await differing(page, original, imported);
  console.log(`pixels that differ: ${(share * 100).toFixed(2)}% of the drawn ones`);
  expect(share).toBeLessThan(0.005);
});

test('strokes are picked where the browser paints them, joins and caps included', async ({
  page,
}) => {
  await page.setContent('<svg xmlns="http://www.w3.org/2000/svg"><path id="p"/></svg>');
  const open = (d: string): Outline => ({
    fillRule: 'nonzero',
    subpaths: parsePathData(d, { points: 20, subpaths: 2 }).subpaths,
  });
  const cases: [
    string,
    Outline,
    number,
    'miter' | 'round' | 'bevel',
    'butt' | 'round' | 'square',
  ][] = [
    ['star, miter', outlines.star as Outline, 20, 'miter', 'butt'],
    ['square, miter', open('M20 20H170V140H20Z'), 30, 'miter', 'butt'],
    ['square, bevel', open('M20 20H170V140H20Z'), 30, 'bevel', 'butt'],
    ['line, square caps', open('M30 40L120 130L180 30'), 24, 'miter', 'square'],
    ['line, butt caps', open('M30 40L120 130L180 30'), 24, 'miter', 'butt'],
    ['curve, butt caps', open('M30 120C30 0 170 0 170 120'), 24, 'miter', 'butt'],
  ];
  for (const [name, outline, width, join, cap] of cases) {
    const grid: [number, number][] = [];
    for (let x = -29.3; x < 232; x += 2.3) for (let y = -29.3; y < 192; y += 2.3) grid.push([x, y]);
    const theirs = await page.evaluate(
      ({ d, grid, width, join, cap }) => {
        const path = document.querySelector('#p') as SVGPathElement;
        path.setAttribute('d', d);
        path.setAttribute(
          'style',
          `stroke:#000;stroke-width:${width};stroke-linejoin:${join};stroke-linecap:${cap}`,
        );
        const root = path.ownerSVGElement as SVGSVGElement;
        return grid.map(([x, y]) => {
          const point = root.createSVGPoint();
          point.x = x;
          point.y = y;
          return path.isPointInStroke(point);
        });
      },
      { d: formatPathData(outline.subpaths), grid, width, join, cap },
    );
    const paint = (wide: number) =>
      ({
        fills: [],
        strokes: [{ width: wide, align: 'center', join, cap, dash: [] }],
      }) as unknown as Pick<LayerPaint, 'fills' | 'strokes'>;
    const wrong: string[] = [];
    let painted = 0;
    grid.forEach(([x, y], i) => {
      // Within half a unit of an edge either answer is right.
      const near = [-0.5, 0.5].map((d) => hitOutline(outline, paint(width + 2 * d), { x, y }));
      const edge = [
        [0.5, 0],
        [-0.5, 0],
        [0, 0.5],
        [0, -0.5],
      ].map(([dx, dy]) =>
        hitOutline(outline, paint(width), { x: x + (dx as number), y: y + (dy as number) }),
      );
      if (new Set([...near, ...edge]).size > 1) return;
      if (theirs[i]) painted += 1;
      if (near[0] !== theirs[i]) wrong.push(`${x.toFixed(1)},${y.toFixed(1)} ${theirs[i]}`);
    });
    expect(wrong, name).toEqual([]);
    expect(painted, name).toBeGreaterThan(300);
  }
});

const DASHED = 'fill="none" stroke="#000" stroke-width="10"';
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAQklEQVR4nO3PMQ0AMAgAsPk3vZlASCZDA6aN2qyLbQ4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACuHrC1AKDzX8gRAAAAAElFTkSuQmCC';

/** Name, content, and the root attributes where they are not the usual size. */
const drawings: [string, string, string?][] = [
  ['dashed circle', `<circle cx="80" cy="80" r="60" ${DASHED} stroke-dasharray="60 25"/>`],
  [
    'turned donut',
    `<circle cx="80" cy="80" r="60" ${DASHED} stroke-dasharray="94 283" transform="rotate(-90 80 80)"/>`,
  ],
  [
    'dashed rounded rect',
    `<rect x="20" y="20" width="160" height="110" rx="30" ${DASHED} stroke-dasharray="40 18"/>`,
  ],
  ['path length', `<path d="M10 80H210" pathLength="4" ${DASHED} stroke-dasharray="1 1"/>`],
  ['teardrop', '<path d="M100 150C-40 -40 240 -40 100 150Z M5 5h20v20h-20z"/>'],
  [
    'class styles',
    '<style>.a{fill:#e11}rect{fill:#11e}#c{fill:#1a1;stroke:#000;stroke-width:4}</style>' +
      '<rect x="10" y="10" width="60" height="60" class="a"/><rect x="80" y="10" width="60" height="60"/>' +
      '<rect id="c" class="a" x="150" y="10" width="60" height="60"/>',
  ],
  [
    'clipped views',
    '<svg x="20" y="20" width="80" height="80" viewBox="0 0 10 10"><circle r="9"/></svg>' +
      '<rect x="200" y="100" width="90" height="90"/>',
  ],
  [
    'percent opacity',
    '<g opacity="30%"><rect x="10" y="10" width="80" height="80"/></g>' +
      '<defs><symbol id="s" opacity="0.4"><rect width="60" height="60"/></symbol></defs><use href="#s" x="120" y="20"/>',
  ],
  [
    'stop colours of their own ancestors',
    '<defs color="#0a0"><linearGradient id="g"><stop stop-color="currentColor"/>' +
      '<stop offset="1" stop-color="#00f"/></linearGradient></defs>' +
      '<rect x="20" y="20" width="200" height="120" color="#f00" fill="url(#g)"/>',
  ],
  [
    'box gradients without a box',
    '<linearGradient id="g"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>' +
      '<linearGradient id="o"><stop stop-color="red"/></linearGradient>' +
      '<line x1="10" y1="40" x2="200" y2="40" stroke-width="20" stroke="url(#g) green"/>' +
      '<path d="M10 90H200" stroke-width="20" stroke="url(#o)"/><rect x="10" y="110" width="40" height="30"/>',
  ],
  [
    // Written as an optimiser leaves it: no spaces that the grammar can do without.
    'minified',
    '<defs><linearGradient id="a" x2="1"><stop stop-color="red"/><stop offset="1" stop-color="#00f"/></linearGradient></defs>' +
      '<path fill="url(#a)" d="M10 10h60v40H10z"/><path d="M80 60a30 30 0 0160 0zm70-40h40l-20 30z" transform="translate(4-4)"/>' +
      '<path fill="none" stroke="#000" stroke-width="3" d="M10 100c10-20.5.5-30 40 0s30 20 40 0q10-9.5.5-30T140 90"/>' +
      '<rect width="30" height="20" transform="matrix(.866.5-.5.866 170 90)"/><polygon points="200-0 230 30 200 30"/>',
  ],
  [
    // As a drawing tool exports: a generator comment, classes, one stated side.
    'exported with one side',
    '<!-- Generator: a drawing tool --><style type="text/css">.st0{fill:#E53935;}.st1{opacity:50%;}</style>' +
      '<g id="Layer_1"><rect x="5" y="5" class="st0" width="50" height="40"/>' +
      `<image class="st1" width="40" x="60" y="10" href="data:image/png;base64,${PNG}"/>` +
      `<image height="30" x="10" y="45" href="data:image/png;base64,${PNG}"/></g>`,
    'version="1.1" x="0px" y="0px" width="240px" viewBox="0 0 120 80" style="enable-background:new 0 0 120 80;" xml:space="preserve"',
  ],
  [
    'an icon symbol inside a nested view',
    '<symbol id="i" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20"/></symbol>' +
      '<svg x="20" y="20" width="48" height="48"><use href="#i"/></svg>',
  ],
  [
    'a symbol that uses a symbol',
    '<symbol id="i" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20"/></symbol>' +
      '<symbol id="o"><use href="#i"/></symbol><use href="#o" x="10" y="10" width="96" height="96"/>',
  ],
  [
    'a view box inside a view box',
    '<svg x="10" y="10" width="200" height="140"><svg viewBox="0 0 10 10"><rect width="100%" height="50%"/></svg></svg>',
  ],
  [
    'percentages in a symbol and a nested svg',
    '<symbol id="s"><rect width="100%" height="100%" fill="#ccc"/><circle cx="50%" cy="50%" r="25%"/></symbol>' +
      '<use href="#s" x="10" y="10" width="90" height="60"/>' +
      '<svg x="120" y="20" width="100" height="120"><rect x="10%" y="10%" width="50%" height="25%" rx="10%"/>' +
      '<line x1="0" y1="80%" x2="100%" y2="80%" stroke="#000" stroke-width="5%" stroke-dasharray="10% 5%"/></svg>',
  ],
  [
    'a user space gradient in a nested view',
    '<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0%" x2="100%"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>' +
      '<svg x="20" y="20" width="100" height="100"><rect width="100" height="100" fill="url(#g)"/></svg>',
  ],
  [
    'a gradient defined in a symbol, painting outside it',
    '<symbol id="s" viewBox="0 0 24 24"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0%" x2="100%"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs></symbol>' +
      '<rect width="200" height="100" fill="url(#g)"/>',
  ],
  [
    'a gradient defined in a symbol, painting inside it',
    '<symbol id="s" viewBox="0 0 100 100"><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0%" x2="100%"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect width="100" height="100" fill="url(#g)"/></symbol>' +
      '<use href="#s" x="10" y="10" width="100" height="100"/>',
  ],
  [
    'a gradient defined in a nested view',
    '<svg x="20" y="20" viewBox="0 0 50 50" width="100" height="100"><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0%" x2="100%"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect width="50" height="50" fill="url(#g)"/></svg>',
  ],
];

test('what was silently different now renders like its source', async ({ page }) => {
  for (const [name, body, root = 'width="240" height="160"'] of drawings) {
    const source = `<svg xmlns="http://www.w3.org/2000/svg" ${root}>${body}</svg>`;
    const result = importSvgCommands(empty(), source, { x: 0, y: 0 });
    if (!result.ok) throw new Error(`${name}: ${result.message}`);
    const doc = applied(empty(), result.commands);
    await page1(page, 240, 160, source);
    const original = await page.screenshot();
    await page1(page, 240, 160, markup(doc, result.id));
    const drawn = await page.screenshot();
    if (RECORD) {
      const file = name.replaceAll(' ', '-');
      writeFileSync(`test-results/${file}-source.png`, original);
      writeFileSync(`test-results/${file}-imported.png`, drawn);
    }
    const share = await differing(page, original, drawn);
    // Chromium measures its own circle 0.2% shorter than the same curves as a
    // path, so the last dash of a long pattern lands a fraction of a unit off.
    expect.soft(share, name).toBeLessThan(name === 'dashed circle' ? 0.02 : 0.01);
  }
});

test('the probed size of a turned picture is the size the browser shows', async ({ page }) => {
  await page.setContent('<body>');
  const files = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(80, 40);
    const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
    context.fillStyle = '#f00';
    context.fillRect(0, 0, 80, 40);
    const bytes = async (type: string) => [
      ...new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer()),
    ];
    return {
      png: await bytes('image/png'),
      jpeg: await bytes('image/jpeg'),
      webp: await bytes('image/webp'),
    };
  });
  const text = (value: string) => [...value].map((c) => c.charCodeAt(0));
  const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const tiff = [...text('MM'), 0, 42, ...be32(8), 0, 1, 1, 0x12, 0, 3, ...be32(1), 0, 6, 0, 0];
  const crc = (data: number[]) => {
    let value = 0xffffffff;
    for (const byte of data) {
      value ^= byte;
      for (let k = 0; k < 8; k += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return (value ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: number[]) => [
    ...be32(data.length),
    ...text(type),
    ...data,
    ...be32(crc([...text(type), ...data])),
  ];
  const app1 = (data: number[]) => [0xff, 0xe1, 0, data.length + 2, ...data];
  const { png, jpeg, webp } = files;
  const idat = 8 + 25;
  // The canvas writes an extended WebP or a plain one; only the first says
  // that a chunk of Exif follows.
  const exifWebp = () => {
    const extended = String.fromCharCode(...webp.slice(12, 16)) === 'VP8X';
    const header = extended
      ? webp.slice(12).map((byte, i) => (i === 8 ? byte | 8 : byte))
      : [...text('VP8X'), 10, 0, 0, 0, 8, 0, 0, 0, 79, 0, 0, 39, 0, 0, ...webp.slice(12)];
    const body = [...text('WEBP'), ...header, ...text('EXIF'), tiff.length, 0, 0, 0, ...tiff];
    return [...text('RIFF'), ...be32(body.length).reverse(), ...body];
  };
  const turned: [string, string, number[]][] = [
    [
      'jpeg with Exif then XMP',
      'image/jpeg',
      [
        ...jpeg.slice(0, 2),
        ...app1([...text('Exif\0\0'), ...tiff, 0, 0, 0, 0]),
        ...app1(text('http://ns.adobe.com/xap/1.0/\0<x/>')),
        ...jpeg.slice(2),
      ],
    ],
    [
      'png with eXIf',
      'image/png',
      [...png.slice(0, idat), ...chunk('eXIf', [...tiff, 0, 0, 0, 0]), ...png.slice(idat)],
    ],
    ['webp with EXIF', 'image/webp', exifWebp()],
  ];
  for (const [name, mime, file] of turned) {
    const shown = await page.evaluate(
      async ({ mime, file }) => {
        const image = new Image();
        image.src = URL.createObjectURL(new Blob([new Uint8Array(file)], { type: mime }));
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      },
      { mime, file },
    );
    const found = probeImage(Uint8Array.from(file));
    expect(found.ok && [found.width, found.height], name).toEqual(shown);
  }
});

test('a large shadow spread is drawn to its size, also magnified', async ({ page }) => {
  const node = {
    id: 's',
    type: 'shape',
    shape: 'rectangle',
    x: 0,
    y: 0,
    width: 20,
    height: 20,
    fills: [{ kind: 'solid', color: '#ffffff' }],
    shadows: [{ x: 0, y: 0, blur: 0, spread: 300, color: '#000000' }],
  } as unknown as DesignNode;
  const doc = applied(empty(), [{ type: 'insert', parent: null, nodes: [node] }]);
  for (const scale of [1, 4]) {
    // The left edge of the shadow sits 10 units inside the page.
    const body = `<g transform="scale(${scale}) translate(310 40)">${markup(doc, 's')}</g>`;
    await page1(page, 400, 200, body);
    const shot = await page.screenshot();
    const [outside, inside] = await pixels(page, shot, [
      [8 * scale, 45 * scale],
      [13 * scale, 45 * scale],
    ]);
    expect(outside, `at ${scale}`).toEqual([255, 255, 255]);
    expect(inside, `at ${scale}`).toEqual([0, 0, 0]);
  }
});

/** A small repeatable generator, so that a failure can be run again. */
const seeded = (seed: number) => () => {
  seed = (Math.imul(seed, 48271) >>> 0) % 2147483647;
  return seed / 2147483647;
};

/** The smallest radius any curve of an outline bends to. */
function tightest(outline: Outline): number {
  let smallest = Number.POSITIVE_INFINITY;
  for (const sub of outline.subpaths)
    for (const s of segmentsOf(sub)) {
      if (s.straight) continue;
      for (let i = 1; i < 400; i += 1) {
        const [a, b, c] = [-1, 0, 1].map((d) => evaluate(s, (i + d / 4) / 400)) as [
          Point,
          Point,
          Point,
        ];
        const cross = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
        if (cross < 1e-12) continue;
        const sides = Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y);
        smallest = Math.min(smallest, (sides * Math.hypot(c.x - a.x, c.y - a.y)) / (2 * cross));
      }
    }
  return smallest;
}

test('strokes of random paths and rings are picked as the browser paints them', async ({
  page,
}) => {
  await page.setContent('<svg xmlns="http://www.w3.org/2000/svg"><path id="p"/></svg>');
  const random = seeded(20261);
  const at = () => Math.round(random() * 10_000) / 100;
  const cases: [string, Outline, number][] = [];
  for (let i = 0; i < 40; i += 1) {
    let d = `M${at()} ${at()}`;
    for (let s = 1 + Math.floor(random() * 3); s > 0; s -= 1) {
      const kind = random();
      if (kind < 0.2) d += `L${at()} ${at()}`;
      else if (kind < 0.6) d += `C${at()} ${at()} ${at()} ${at()} ${at()} ${at()}`;
      else d += `S${at()} ${at()} ${at()} ${at()}`;
    }
    if (random() < 0.25) d += 'Z';
    cases.push([
      d,
      { fillRule: 'nonzero', subpaths: parsePathData(d, { points: 20, subpaths: 2 }).subpaths },
      Math.round((3 + random() * 20) * 100) / 100,
    ]);
  }
  const ring = { width: 100, height: 70 };
  for (const width of [3, 9, 21]) {
    cases.push(['ellipse ring', shapeOutline({ shape: 'ellipse', radii: none }, ring), width]);
    cases.push([
      'rounded ring',
      shapeOutline({ shape: 'rectangle', radii: [20, 20, 20, 20] }, ring),
      width,
    ]);
  }
  const grid: [number, number][] = [];
  for (let x = -14.7; x < 115; x += 2.9) for (let y = -14.7; y < 115; y += 2.9) grid.push([x, y]);
  const joins = ['miter', 'round', 'bevel'] as const;
  const caps = ['butt', 'round', 'square'] as const;
  const wrong: string[] = [];
  let notches = 0;
  let painted = 0;
  for (const [n, [name, outline, width]] of cases.entries()) {
    const tight = tightest(outline) < width / 2;
    const join = joins[n % 3] as (typeof joins)[number];
    const cap = caps[Math.floor(n / 3) % 3] as (typeof caps)[number];
    const theirs = await page.evaluate(
      ({ d, grid, width, join, cap }) => {
        const path = document.querySelector('#p') as SVGPathElement;
        path.setAttribute('d', d);
        path.setAttribute(
          'style',
          `stroke:#000;stroke-width:${width};stroke-linejoin:${join};stroke-linecap:${cap}`,
        );
        const root = path.ownerSVGElement as SVGSVGElement;
        return grid.map(([x, y]) => {
          const point = root.createSVGPoint();
          point.x = x;
          point.y = y;
          return path.isPointInStroke(point);
        });
      },
      { d: formatPathData(outline.subpaths), grid, width, join, cap },
    );
    const paint = (wide: number) =>
      ({
        fills: [],
        strokes: [{ width: wide, align: 'center', join, cap, dash: [] }],
      }) as unknown as Pick<LayerPaint, 'fills' | 'strokes'>;
    grid.forEach(([x, y], i) => {
      const ours = hitOutline(outline, paint(width), { x, y });
      if (theirs[i]) painted += 1;
      if (ours === theirs[i]) return;
      // Within half a unit of an edge either answer is right.
      const around = [
        hitOutline(outline, paint(width - 1), { x, y }),
        hitOutline(outline, paint(width + 1), { x, y }),
        ...[
          [0.5, 0],
          [-0.5, 0],
          [0, 0.5],
          [0, -0.5],
        ].map(([dx, dy]) =>
          hitOutline(outline, paint(width), { x: x + (dx as number), y: y + (dy as number) }),
        ),
      ];
      if (!around.every((v) => v === ours)) return;
      // Chromium can leave a notch unpainted inside a turn tighter than half the
      // stroke. Picking there is harmless; missing what is painted is not.
      if (ours && tight) notches += 1;
      else
        wrong.push(`${name} ${width} ${join} ${cap} at ${x.toFixed(1)},${y.toFixed(1)}: ${ours}`);
    });
  }
  console.log(
    `${cases.length} paths, ${painted} painted points, ${wrong.length} disagreements, ${notches} in notches`,
  );
  expect(painted).toBeGreaterThan(5000);
  expect(wrong).toEqual([]);
  expect(notches).toBeLessThan(20);
});
