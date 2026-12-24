/** How attribute values are read from a file, and what that costs. */
import { describe, expect, it } from 'vitest';
import { imageSvg, importSvg, importSvgCommands } from '../../src/canvas/image/index.js';
import { applyCommands, type DesignDocument } from '../../src/design/index.js';

const svg = (body: string, attributes = 'width="100" height="100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
const ok = (source: string) => {
  const result = importSvg(source);
  if (!result.ok) throw new Error(result.message);
  return result;
};
const layers = (source: string) => ok(source).nodes.slice(1) as any[];
/** An 80 by 40 PNG header: enough for the importer to know its size. */
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAAQklEQVR4nO3PMQ0AMAgAsPk3vZlASCZDA6aN2qyLbQ4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACuHrC1AKDzX8gRAAAAAElFTkSuQmCC';
const picture = (attributes: string, inside = '') =>
  `<image href="data:image/png;base64,${png}" ${attributes}>${inside}</image>`;

describe('cost of attribute values', () => {
  const pad = ' '.repeat(3_000_000);
  const gradient = (attributes: string, stops = '') =>
    `<linearGradient id="g" ${attributes}>${stops || '<stop stop-color="red"/><stop offset="1"/>'}</linearGradient>`;
  const uses = `<defs><rect id="r" width="1" height="1" fill="url(#g)"/></defs>${'<use href="#r"/>'.repeat(4000)}`;

  it.each([
    ['coordinate', gradient(`x1="${pad}0"`)],
    ['transform', gradient(`gradientTransform="${pad}"`)],
    [
      'units',
      gradient(
        `gradientUnits="${pad.slice(0, 1_500_000)}" spreadMethod="${pad.slice(0, 1_500_000)}"`,
      ),
    ],
  ])('reads a padded gradient %s once', (_, defs) => {
    const started = performance.now();
    expect(ok(svg(defs + uses)).nodes).toHaveLength(8001);
    // A padded coordinate read at every use took 9 s.
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it('reads stops shared by many gradients once', () => {
    const stops = `<stop offset="${' '.repeat(100_000)}0"/>`.repeat(20);
    const chain = Array.from(
      { length: 2000 },
      (_, i) =>
        `<linearGradient id="h${i}" href="#g"/><rect width="1" height="1" fill="url(#h${i})"/>`,
    ).join('');
    const started = performance.now();
    // Read once per gradient, the stops pass the limit on repetition and the
    // drawing is refused, so time is only a backstop.
    ok(svg(gradient('', stops) + chain));
    expect(performance.now() - started).toBeLessThan(10_000);
  });
});

describe('numbers as SVG writes them', () => {
  const rect = (transform: string) => {
    const [node] = layers(svg(`<rect width="10" height="20" transform="${transform}"/>`));
    return { x: node.x, y: node.y, width: node.width, height: node.height };
  };

  it('splits at a sign or a second decimal point', () => {
    expect(rect('translate(100-10)')).toEqual(rect('translate(100 -10)'));
    expect(rect('translate(100-10)rotate(45)')).toEqual(rect('translate(100,-10) rotate(45)'));
    expect(rect('matrix(.707-.707.707.707 20 50)')).toEqual(
      rect('matrix(0.707 -0.707 0.707 0.707 20 50)'),
    );
    expect(rect('scale(.5.25)')).toEqual({ x: 0, y: 0, width: 5, height: 5 });
  });

  it('reads points and a view box the same way', () => {
    const [shape] = layers(svg('<polygon points="50-0 100 100 0 100"/>'));
    expect(shape).toMatchObject({ x: 0, y: 0, width: 100, height: 100 });
    expect(shape.subpaths[0].points).toHaveLength(3);
    const [moved] = layers(
      svg('<rect width="10" height="10"/>', 'width="40" height="40" viewBox="-10-10 40 40"'),
    );
    expect(moved).toMatchObject({ x: 10, y: 10 });
  });

  it('reads arc flags written without separators', () => {
    const [packed] = layers(svg('<path d="M10 50a40 40 0 0180 0"/>'));
    const [spaced] = layers(svg('<path d="M10 50a40 40 0 0 1 80 0"/>'));
    expect(packed.subpaths).toEqual(spaced.subpaths);
  });

  it('leaves out a transform that is not numbers', () => {
    const { report } = ok(svg('<rect width="1" height="1" transform="translate(1px)"/>'));
    expect(report.map((r) => r.what)).toContain('transform');
  });
});

describe('a missing dimension keeps the ratio', () => {
  const size = (attributes: string) => {
    const { width, height } = ok(svg('<rect width="9" height="9"/>', attributes));
    return [width, height];
  };

  it('of the file', () => {
    expect(size('width="200" viewBox="0 0 100 50"')).toEqual([200, 100]);
    expect(size('height="200" viewBox="0 0 100 50"')).toEqual([400, 200]);
    expect(size('viewBox="0 0 100 50"')).toEqual([100, 50]);
    expect(size('width="200" height="200" viewBox="0 0 100 50"')).toEqual([200, 200]);
  });

  it('of an embedded picture', () => {
    const box = (attributes: string) => {
      const [node] = layers(svg(picture(attributes)));
      return [node.width, node.height];
    };
    expect(box('width="40"')).toEqual([40, 20]);
    expect(box('height="40"')).toEqual([80, 40]);
    expect(box('width="40" height="auto"')).toEqual([40, 20]);
    expect(box('')).toEqual([80, 40]);
  });
});

it('reads a percent opacity of a picture as of any element', () => {
  const [node] = layers(svg(picture('opacity="50%"')));
  expect(node.opacity).toBe(0.5);
});

describe('gradients in box units on geometry without an area', () => {
  const stops = '<stop stop-color="red"/><stop offset="1" stop-color="blue"/>';
  const line = (paint: string, defs = stops, units = '') =>
    ok(
      svg(
        `<linearGradient id="g" ${units}>${defs}</linearGradient><line x1="0" y1="5" x2="90" y2="5" stroke-width="4" stroke="${paint}"/>`,
      ),
    );

  it('paints nothing, or the fallback, and says so', () => {
    const bare = line('url(#g)');
    expect((bare.nodes[1] as any).strokes).toBeUndefined();
    expect(bare.report).toContainEqual(expect.objectContaining({ what: 'gradient' }));
    const fallback = line('url(#g) green');
    expect((fallback.nodes[1] as any).strokes[0].paint).toEqual({
      kind: 'solid',
      color: '#008000',
    });
    expect(fallback.report).toContainEqual(expect.objectContaining({ what: 'gradient' }));
  });

  it('paints nothing with a single stop, but paints in user units', () => {
    expect((line('url(#g)', '<stop stop-color="red"/>').nodes[1] as any).strokes).toBeUndefined();
    expect(
      (line('url(#g)', stops, 'gradientUnits="userSpaceOnUse"').nodes[1] as any).strokes,
    ).toHaveLength(1);
  });
});

it('names only layers that are in the result', () => {
  const source = svg(
    '<defs><symbol id="s" onload="x" viewBox="0 0 10 10"><rect width="5" height="5"/></symbol></defs>' +
      '<use href="#s" width="20" height="20"/><rect width="0" height="5" transform="bad"/>',
  );
  const { nodes, report } = ok(source);
  const ids = new Set(nodes.map((n) => n.id));
  expect(report.length).toBeGreaterThanOrEqual(2);
  expect(report.filter((r) => r.nodeId && !ids.has(r.nodeId))).toEqual([]);
});

describe('accessible names', () => {
  const alt = (source: string) => layers(source)[0].alt;

  it('become the alternative text of a picture', () => {
    expect(alt(svg(picture('', '<title>A chart</title>')))).toBe('A chart');
    expect(alt(svg(picture('aria-label="Sales"', '<title>A chart</title>')))).toBe('Sales');
    expect(alt(svg(picture('', '<desc>Rising bars</desc>')))).toBe('Rising bars');
    expect(alt(svg(picture('aria-label="  "')))).toBeUndefined();
    expect(alt(svg(picture(`aria-label="${'a'.repeat(5000)}"`)))).toHaveLength(2000);
  });

  it('are left out where the file hides the element from readers', () => {
    expect(alt(svg(picture('aria-hidden="true" aria-label="x"')))).toBeUndefined();
    const inside = layers(
      svg(`<g aria-hidden="true">${picture('aria-label="x"')}</g>${picture('aria-label="y"')}`),
    );
    expect(inside.map((n) => n.alt)).toEqual([undefined, undefined, 'y']);
  });

  it('reach the drawing of the imported picture', () => {
    const empty: DesignDocument = {
      format: 'akdesign',
      version: 1,
      id: 'd',
      children: [],
      nodes: {},
    };
    const result = importSvgCommands(empty, svg(picture('', '<title>A chart</title>')), {
      x: 0,
      y: 0,
    });
    if (!result.ok) throw new Error(result.message);
    const applied = applyCommands(empty, result.commands);
    if (!applied.ok) throw new Error(applied.message);
    const node = Object.values(applied.document.nodes).find((n) => n.type === 'image') as any;
    expect(imageSvg(applied.document, node, node, { idPrefix: 'i' })?.body).toContain(
      '<title>A chart</title>',
    );
  });

  it('of other layers are reported, as they have no place', () => {
    const { report } = ok(
      svg(
        '<g aria-label="Group"><rect width="1" height="1"><desc>Box</desc></rect></g>' +
          '<circle r="2"><title>Dot</title></circle>' +
          '<circle r="2" aria-hidden="true" aria-label="no"/>',
      ),
    );
    expect(report.map((r) => r.what).sort()).toEqual(['aria-label', 'desc', 'title']);
  });
});

describe('units a browser converts', () => {
  const fill = (hue: string) =>
    layers(svg(`<rect width="10" height="10" fill="hsl(${hue} 100% 50%)"/>`))[0]?.fills;

  it('reads a hue in turns, radians and gradians as degrees', () => {
    for (const hue of ['0.5turn', '3.14159rad', '200grad', '180deg'])
      expect(fill(hue), hue).toEqual(fill('180'));
  });

  it('reports a hue it cannot read', () => {
    const result = ok(svg('<rect width="10" height="10" fill="hsl(2parsec 100% 50%)"/>'));
    expect(result.report.some((entry) => /fill|color|colour/.test(JSON.stringify(entry)))).toBe(
      true,
    );
  });

  it('takes a percentage stroke width from the diagonal', () => {
    const [line] = layers(
      svg(
        '<line x1="10" y1="50" x2="390" y2="50" stroke="#000" stroke-width="10%"/>',
        'width="200" height="50" viewBox="0 0 400 100"',
      ),
    );
    // The diagonal is sqrt((400² + 100²) / 2) = 291.5, shown at half size.
    expect(line.strokes[0].width).toBeCloseTo(14.577, 2);
  });
});
