/** Designs and font files made for the frame export tests. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type DesignDocument, parseDesign } from '../../src/design/index.js';

export const SHOWCASE = fileURLToPath(
  new URL('../../fixtures/canvas/io/showcase.akdesign', import.meta.url),
);

export function showcase(): DesignDocument {
  return parsed(readFileSync(SHOWCASE, 'utf8'));
}

export function parsed(source: string): DesignDocument {
  const result = parseDesign(source);
  if (!result.ok) throw new Error(result.diagnostics.map((d) => d.message).join('; '));
  return result.document;
}

/** A document of one artboard that holds the given layers. */
export function board(
  layers: Array<Record<string, unknown> & { id: string }>,
  extra: Record<string, unknown> = {},
  size = { width: 200, height: 120 },
): DesignDocument {
  const held = new Set(layers.flatMap((layer) => (layer.children as string[] | undefined) ?? []));
  return parsed(
    JSON.stringify({
      format: 'akdesign',
      version: 1,
      id: 'made-for-a-test',
      name: 'Test',
      children: ['board'],
      nodes: Object.fromEntries(
        [
          {
            id: 'board',
            type: 'artboard',
            x: 0,
            y: 0,
            ...size,
            children: layers.map((layer) => layer.id).filter((id) => !held.has(id)),
          },
          ...layers,
        ].map((node) => [node.id, node]),
      ),
      ...extra,
    }),
  );
}

const be = (...values: Array<[size: 2 | 4, value: number]>): Buffer =>
  Buffer.concat(
    values.map(([size, value]) => {
      const out = Buffer.alloc(size);
      if (size === 2) out.writeUInt16BE(value & 0xffff);
      else out.writeUInt32BE(value >>> 0);
      return out;
    }),
  );

const at = (length: number, values: Record<number, number>): Buffer => {
  const out = Buffer.alloc(length);
  for (const [offset, value] of Object.entries(values)) out.writeInt16BE(value, Number(offset));
  return out;
};

/** A font asset whose bytes are no font at all. */
export function brokenFontAsset() {
  // The signature of a TrueType file, then nothing a font holds.
  const bytes = Buffer.from('\x00\x01\x00\x00 this is not a font', 'latin1');
  return {
    ...fontAsset(0),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    data: bytes.toString('base64'),
  };
}

/**
 * A measurable font (it maps two letters, by default `a` and `b`) and has no outlines, so a
 * browser refuses to load it. `fsType` is its embedding permission.
 */
export function fontAsset(fsType: number, first = 0x61) {
  const tables: Array<[string, Buffer]> = [
    [
      'cmap',
      Buffer.concat([
        be([2, 0], [2, 1], [2, 3], [2, 10], [4, 12]),
        be([2, 12], [2, 0], [4, 28], [4, 0], [4, 1], [4, first], [4, first + 1], [4, 1]),
      ]),
    ],
    ['head', at(54, { 18: 1000, 38: -200, 42: 900 })],
    ['hhea', at(36, { 4: 800, 6: -200, 34: 3 })],
    ['hmtx', be([2, 0], [2, 0], [2, 500], [2, 0], [2, 600], [2, 0])],
    ['OS/2', at(96, { 4: 400, 8: fsType })],
  ];
  let offset = 12 + tables.length * 16;
  const records = tables.map(([tag, data]) => {
    const record = Buffer.concat([Buffer.from(tag), be([4, 0], [4, offset], [4, data.length])]);
    offset += data.length;
    return record;
  });
  const bytes = Buffer.concat([
    be([4, 0x00010000], [2, tables.length], [2, 0], [2, 0], [2, 0]),
    ...records,
    ...tables.map(([, data]) => data),
  ]);
  return {
    mime: 'font/ttf',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length,
    data: bytes.toString('base64'),
    family: 'Mine',
    weight: 400,
    fontStyle: 'normal',
  };
}

export const text = (id: string, value: string, more: Record<string, unknown> = {}) => ({
  id,
  type: 'text',
  x: 10,
  y: 10,
  width: 150,
  height: 30,
  text: value,
  ...more,
});

const solid = (color: string) => [{ kind: 'solid', color }];
const shape = (id: string, width: number, height: number, color: string, more = {}) => ({
  id,
  type: 'shape',
  shape: 'rectangle',
  x: 0,
  y: 0,
  width,
  height,
  fills: solid(color),
  ...more,
});

/**
 * Auto layout at its awkward places: a turned frame holding a wrapping row with
 * a turned child, a filling child, an absolute one and a clipping column.
 */
export function awkwardLayout(): DesignDocument {
  return board(
    [
      {
        id: 'turned',
        type: 'frame',
        x: 40,
        y: 30,
        width: 320,
        height: 220,
        rotation: 8,
        radius: 20,
        clip: true,
        fills: solid('#e0f2fe'),
        strokes: [{ paint: { kind: 'solid', color: '#0369a1' }, width: 6, align: 'inside' }],
        layout: { mode: 'row', gap: 12, padding: 16, wrap: true, justify: 'space-between' },
        children: ['lean', 'grow', 'wide', 'pinned', 'column'],
      },
      shape('lean', 60, 40, '#f97316', { rotation: 30, flipX: true }),
      shape('grow', 40, 40, '#16a34a', { layoutItem: { width: 'fill' } }),
      shape('wide', 200, 50, '#7c3aed', { opacity: 0.5, radius: 14 }),
      shape('pinned', 40, 40, '#dc2626', {
        x: 270,
        y: 170,
        shape: 'star',
        layoutItem: { absolute: true },
      }),
      {
        id: 'column',
        type: 'frame',
        x: 0,
        y: 0,
        width: 90,
        height: 80,
        clip: true,
        fills: solid('#ffffff'),
        layout: { mode: 'column', gap: 6, align: 'center', justify: 'end' },
        children: ['one', 'two', 'three'],
      },
      shape('one', 50, 30, '#0f766e'),
      shape('two', 120, 30, '#be185d'),
      text('three', 'Cắt', { width: 50, height: 24 }),
    ],
    {},
    { width: 420, height: 300 },
  );
}

/** The chosen frame sits two levels below the layer that controls visibility. */
export function nestedFrame(visibility: { hidden?: boolean; opacity?: number }) {
  const box = { type: 'frame', x: 0, y: 0, width: 180, height: 90 };
  return board([
    { ...box, id: 'outer', children: ['middle'], ...visibility },
    { ...box, id: 'middle', children: ['inner'] },
    { ...box, id: 'inner', name: 'Inside', children: ['note'] },
    text('note', 'Private draft'),
  ]);
}
