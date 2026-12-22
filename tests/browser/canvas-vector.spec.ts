/**
 * The browser as an independent oracle for vector layers: its own path
 * geometry for hit testing, and its own rendering of an SVG for the import.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { imageSvg, importSvgCommands, insertImageCommands } from '../../src/canvas/image/index.js';
import {
  distanceToOutline,
  formatPathData,
  insideFill,
  type Outline,
  pathBounds,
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
    : (node.children ?? []).map((child) => markup(doc, child)).join('');
  const turn = `translate(${x + width / 2} ${y + height / 2}) rotate(${rotation}) scale(${flipX ? -1 : 1} ${flipY ? -1 : 1}) translate(${-width / 2} ${-height / 2})`;
  return `<g transform="${turn}" opacity="${node.opacity ?? 1}">${inner}</g>`;
}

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
  const share = await page.evaluate(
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
  console.log(`pixels that differ: ${(share * 100).toFixed(2)}% of the drawn ones`);
  expect(share).toBeLessThan(0.005);
});
