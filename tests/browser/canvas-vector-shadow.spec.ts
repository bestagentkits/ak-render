/** Shadow spread as the browser paints it: against its own box shadows, and in time. */

import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { imageSvg, insertImageCommands } from '../../src/canvas/image/index.js';
import { vectorSvg } from '../../src/canvas/vector/index.js';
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
  const at = async (node: object, points: [number, number][]) => {
    const shot = await show(page, svgPage(svgOf(node)));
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
  };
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

test('the widest spread of sixteen shadows renders in time', async ({ page }) => {
  const shadows = (inset: boolean, spread: number) =>
    Array.from({ length: 16 }, (_, i) => ({
      x: i,
      y: i,
      blur: 40,
      spread,
      inset,
      color: '#00000010',
    }));
  const star = { type: 'shape', shape: 'star', sides: 100, ratio: 0.5, radius: 0 };
  const took: string[] = [];
  for (const [name, node] of [
    ['outer', { ...star, fills: [white], shadows: shadows(false, 2000) }],
    ['inner', { ...star, fills: [white], shadows: shadows(true, -2000) }],
    ['shrunk', { ...star, fills: [white], shadows: shadows(false, -2000) }],
    [
      'stroked',
      {
        type: 'shape',
        shape: 'ellipse',
        strokes: [{ paint: white, width: 8, align: 'outside', dash: [9, 4] }],
        shadows: shadows(false, 2000),
      },
    ],
  ] as const) {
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

test('a picture with sixteen wide shadows renders in time', async ({ page }) => {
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
  const fragment = imageSvg(doc, node, node, { idPrefix: 'i' });
  const started = Date.now();
  await show(page, svgPage(`<defs>${fragment?.defs}</defs>${fragment?.body}`));
  const ms = Date.now() - started;
  console.log(`picture ${ms} ms`);
  expect(ms).toBeLessThan(5000);
});
