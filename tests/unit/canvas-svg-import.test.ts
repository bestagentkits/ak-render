import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importSvg, importSvgCommands, SVG_LIMITS } from '../../src/canvas/image/index.js';
import { XML_LIMITS } from '../../src/canvas/image/svg-tokenizer.js';
import { vectorSvg } from '../../src/canvas/vector/index.js';
import {
  applyCommands,
  type Command,
  type DesignDocument,
  validateDesign,
} from '../../src/design/index.js';

const applied = (doc: DesignDocument, commands: Command[]) => {
  const result = applyCommands(doc, commands);
  if (!result.ok) throw new Error(result.message);
  return result.document;
};
const empty = (): DesignDocument => ({
  format: 'akdesign',
  version: 1,
  id: 'd',
  children: [],
  nodes: {},
});
const svg = (body: string, attributes = 'width="100" height="100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
const ok = (source: string) => {
  const result = importSvg(source);
  if (!result.ok) throw new Error(result.message);
  return result;
};
const layers = (source: string) => ok(source).nodes.slice(1) as any[];
const drawing = readFileSync('fixtures/canvas/image/drawing.svg', 'utf8');

describe('refused files', () => {
  const dir = 'fixtures/canvas/vector/svg-reject';
  const expected: Record<string, string> = {
    'not-nested': 'SVG_INVALID',
    'two-roots': 'SVG_INVALID',
    'not-svg': 'SVG_INVALID',
  };
  const names = readdirSync(dir).map((f) => f.replace('.svg', ''));

  it('covers the corpus', () => expect(names.length).toBeGreaterThanOrEqual(14));
  it.each(names)('refuses %s whole', (name) => {
    const result = importSvg(readFileSync(`${dir}/${name}.svg`));
    expect(result).toMatchObject({ ok: false, code: expected[name] ?? 'SVG_UNSAFE' });
  });

  it('bounds bytes, elements, depth and points before building', () => {
    const code = (source: string) => {
      const result = importSvg(source);
      return result.ok ? 'ok' : result.code;
    };
    expect(code(' '.repeat(XML_LIMITS.bytes + 1))).toBe('SVG_TOO_LARGE');
    // Fewer code units than the cap, more UTF-8 bytes.
    expect(code(svg(`<title>${'é'.repeat(XML_LIMITS.bytes / 2)}</title>`))).toBe('SVG_TOO_LARGE');
    expect(code(svg('<g/>'.repeat(XML_LIMITS.elements)))).toBe('SVG_LIMIT');
    const depth = XML_LIMITS.depth;
    expect(code(svg('<g>'.repeat(depth) + '</g>'.repeat(depth)))).toBe('SVG_LIMIT');
    const line = `<polyline points="${'0,0 1,1 '.repeat(SVG_LIMITS.points / 2 + 1)}"/>`;
    expect(code(svg(line))).toBe('SVG_LIMIT');
    expect(code(svg(`<path d="M0 0${'L1 1'.repeat(SVG_LIMITS.points)}"/>`))).toBe('SVG_LIMIT');
    expect(code(svg('<rect width="1e9" height="1"/>'))).toBe('SVG_LIMIT');
  });

  it('stops a use that would expand without end', () => {
    const uses = (to: string) => `<use href="#${to}"/>`.repeat(30);
    const bomb = svg(
      `<defs><g id="a"/><g id="b">${uses('a')}</g><g id="c">${uses('b')}</g><g id="d">${uses('c')}</g></defs>${uses('d')}`,
    );
    expect(importSvg(bomb)).toMatchObject({ ok: false, code: 'SVG_LIMIT' });
    const self = ok(svg('<g id="a"><use href="#a"/><rect width="1" height="1"/></g>'));
    expect(self.report.map((r) => r.reason)).toContain('it refers to itself');
  });
});

describe('what is kept and what is named', () => {
  it('imports a valid design and names every loss with its place and layer', () => {
    const result = importSvgCommands(empty(), drawing, { x: 5, y: 6 });
    if (!result.ok) throw new Error(result.message);
    const doc = applied(empty(), result.commands);
    expect(validateDesign(doc)).toEqual([]);
    expect(doc.nodes[result.id]).toMatchObject({
      // The wave runs past the bottom of the view, so the root cuts it off.
      type: 'frame',
      clip: true,
      x: 5,
      y: 6,
      width: 240,
      height: 160,
    });
    const named = result.report.map((r) => r.what);
    for (const what of ['mask', 'script', 'onclick', 'mix-blend-mode', 'animate', 'text'])
      expect(named).toContain(what);
    const onDot = result.report.find((r) => r.what === 'mask' && r.id === 'dot');
    expect(onDot?.nodeId && doc.nodes[onDot.nodeId]).toMatchObject({ type: 'shape' });
    expect(result.report.find((r) => r.what === 'script')?.path).toBe('svg/script[0]');
    expect(JSON.stringify(doc)).not.toMatch(/alert|script|onclick/);
  });

  it('keeps upright rectangles and ellipses parametric, and bakes other transforms', () => {
    const [rect, circle, turned] = layers(
      svg(
        '<rect x="1" y="2" width="10" height="20" rx="3" transform="scale(2)"/>' +
          '<circle cx="10" cy="10" r="5"/>' +
          '<rect width="10" height="20" transform="rotate(90)"/>',
      ),
    );
    expect(rect).toMatchObject({
      type: 'shape',
      shape: 'rectangle',
      x: 2,
      y: 4,
      width: 20,
      height: 40,
      radius: 6,
    });
    expect(circle).toMatchObject({ type: 'shape', shape: 'ellipse', x: 5, y: 5, width: 10 });
    expect(turned).toMatchObject({ type: 'path', x: -20, y: 0, width: 20, height: 10 });
    expect(turned.rotation).toBeUndefined();
  });

  it('applies the viewBox, lets style win over attributes and inherits paint', () => {
    const [group, path] = layers(
      svg(
        '<g fill="#ff0000" stroke="blue" stroke-width="2"><path d="M0 0H10V10Z" style="fill: #00ff00"/></g>',
        'width="200" height="200" viewBox="0 0 20 20"',
      ),
    );
    expect(group.type).toBe('group');
    expect(path).toMatchObject({
      width: 100,
      fills: [{ kind: 'solid', color: '#00ff00' }],
      strokes: [{ width: 20, paint: { color: '#0000ff' } }],
    });
  });

  it('turns a gradient into box fractions, also under userSpaceOnUse and skew', () => {
    const gradient = (attributes: string, shape: string) =>
      layers(
        svg(
          `<linearGradient id="g" ${attributes}><stop offset="0" stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>${shape}`,
        ),
      )[0].fills[0];
    const box = '<rect x="10" y="10" width="40" height="20" fill="url(#g)"/>';
    expect(gradient('', box)).toMatchObject({
      kind: 'linear',
      from: { x: 0, y: 0 },
      to: { x: 1, y: 0 },
    });
    expect(
      gradient('gradientUnits="userSpaceOnUse" x1="10" y1="10" x2="10" y2="30"', box),
    ).toMatchObject({ from: { x: 0, y: 0 }, to: { x: 0, y: 1 } });
    // A skew tilts the lines of equal colour: the point (0,1) of the box has the colour at 0.
    const skewed = gradient(
      'gradientTransform="skewX(45)"',
      '<rect width="10" height="10" fill="url(#g)"/>',
    );
    const along = (x: number, y: number) => {
      const dx = skewed.to.x - skewed.from.x;
      const dy = skewed.to.y - skewed.from.y;
      return ((x - skewed.from.x) * dx + (y - skewed.from.y) * dy) / (dx * dx + dy * dy);
    };
    expect(along(0, 0)).toBeCloseTo(0, 3);
    expect(along(1, 1)).toBeCloseTo(0, 3);
    expect(along(1, 0)).toBeCloseTo(1, 3);
  });

  it('keeps embedded pictures once and nothing it cannot read', () => {
    const png = readFileSync('fixtures/canvas/image/quadrants.png').toString('base64');
    const image = `<image href="data:image/png;base64,${png}" x="1" width="8" height="8"/>`;
    const result = ok(
      svg(`${image}${image}<image href="data:image/png;base64,AAAA" width="2" height="2"/>`),
    );
    expect(Object.keys(result.assets)).toHaveLength(1);
    expect(result.nodes.filter((n) => n.type === 'image')).toHaveLength(2);
    expect(result.report.map((r) => r.what)).toContain('image');
  });

  it('avoids ids the design already uses', () => {
    const doc = applied(empty(), [
      {
        type: 'insert',
        parent: null,
        nodes: [{ id: 'logo', type: 'shape', shape: 'rectangle', x: 0, y: 0, width: 1, height: 1 }],
      },
    ]);
    const result = importSvgCommands(doc, svg('<rect width="1" height="1" mask="url(#m)"/>'), {
      x: 0,
      y: 0,
      id: 'logo',
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.id).toBe('logo-c1');
    const next = applied(doc, result.commands);
    expect(validateDesign(next)).toEqual([]);
    expect(next.nodes[result.id]?.type).toBe('group');
  });
});

describe('supported SVG export', () => {
  it('keeps the same editable points through export and import', () => {
    const d = 'M5 40C15 20 35 20 45 40C55 60 75 60 85 40L85 70L5 70ZM10 80L50 90';
    const first = importSvgCommands(
      empty(),
      svg(`<path d="${d}" fill="#123456" stroke="#abcdef" stroke-width="4"/>`),
      { x: 0, y: 0 },
    );
    if (!first.ok) throw new Error(first.message);
    const doc = applied(empty(), first.commands);
    const path = Object.values(doc.nodes).find((n: any) => n.type === 'path') as any;
    const fragment = vectorSvg(doc, path, path, { idPrefix: 'x' });
    const again = layers(
      svg(
        `<defs>${fragment?.defs}</defs><g transform="translate(${path.x} ${path.y})">${fragment?.body}</g>`,
      ),
    ).find((n) => n.type === 'path');
    expect(again.subpaths).toEqual(path.subpaths);
    expect(again).toMatchObject({ width: path.width, height: path.height });
  });
});
