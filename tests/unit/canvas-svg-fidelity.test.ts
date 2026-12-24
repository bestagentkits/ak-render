/**
 * What a file draws is either kept in the design or named in the report.
 */
import { describe, expect, it } from 'vitest';
import { importSvg, probeImage } from '../../src/canvas/image/index.js';

const svg = (body: string, attributes = 'width="100" height="100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
const ok = (source: string) => {
  const result = importSvg(source);
  if (!result.ok) throw new Error(result.message);
  return result;
};
const layers = (source: string) => ok(source).nodes.slice(1) as any[];
const rect = (more: string) => `<rect x="10" y="10" width="20" height="20" ${more}/>`;
const fill = (source: string) => layers(source).map((n) => n.fills?.[0]?.color);

describe('style sheets', () => {
  const styled = (css: string, body: string) => svg(`<style>${css}</style>${body}`);

  it('applies tag, class and id rules with their specificity and order', () => {
    const css = `
      /* what an illustration program writes */
      rect { fill: #111111 }
      .a, .b { fill: #222222 }
      #one { fill: #333333 }
      .b { fill: #444444 }
    `;
    const body = `${rect('')}${rect('class="a"')}${rect('class="b"')}${rect('class="a" id="one"')}`;
    expect(fill(styled(css, body))).toEqual(['#111111', '#222222', '#444444', '#333333']);
    expect(ok(styled(css, body)).report).toEqual([]);
  });

  it('ranks rules above attributes and below the style attribute', () => {
    const css = '.a { fill: #222222 } .i { fill: #555555 !important }';
    const body =
      rect('class="a" fill="#999999"') +
      rect('class="a" style="fill:#666666"') +
      rect('class="i" style="fill:#666666"');
    expect(fill(styled(css, body))).toEqual(['#222222', '#666666', '#555555']);
  });

  it('names every rule and property it does not apply', () => {
    const css = 'g rect { fill: red } rect:hover { fill: red } .a { mix-blend-mode: multiply }';
    const what = ok(styled(css, rect('class="a"'))).report.map((r) => r.what);
    expect(what).toEqual(['g rect', 'rect:hover', 'mix-blend-mode']);
  });

  it.each([
    '@import "x.css";',
    '@font-face { font-family: x }',
    '@media print { rect { fill: red } }',
    'rect { fill: url(http://example.com/a.png) }',
    'rect { fill: url(/* */ "other.svg#a") }',
  ])('refuses %s', (css) => {
    expect(importSvg(styled(css, rect('')))).toMatchObject({ ok: false, code: 'SVG_UNSAFE' });
  });
});

describe('opacity', () => {
  it('reads a percentage wherever an opacity is written', () => {
    const group = ok(svg(`<g opacity="30%">${rect('')}</g>`)).nodes[1];
    expect(group?.opacity).toBe(0.3);
    expect(ok(svg(rect(''), 'width="100" height="100" opacity="40%"')).nodes[0]?.opacity).toBe(0.4);
    const stops =
      '<stop offset="0" stop-color="red" stop-opacity="50%"/><stop offset="100%" stop-color="red" stop-opacity="0%"/>';
    const [layer] = layers(
      svg(`<linearGradient id="g">${stops}</linearGradient>${rect('fill="url(#g)"')}`),
    );
    expect(layer.fills[0].stops).toEqual([
      { at: 0, color: '#ff000080' },
      { at: 1, color: '#ff000000' },
    ]);
  });
});

describe('what a use points at', () => {
  it.each(['symbol', 'svg'])('keeps the opacity and visibility of a %s', (tag) => {
    const used = (more: string) =>
      layers(svg(`<defs><${tag} id="s" ${more}>${rect('')}</${tag}></defs><use href="#s"/>`));
    expect(JSON.stringify(used('opacity="0.2"'))).toContain('"opacity":0.2');
    expect(JSON.stringify(used('display="none"'))).toContain('"hidden":true');
  });

  it('names what it cannot apply to a symbol', () => {
    const result = ok(
      svg(`<defs><symbol id="s" filter="url(#f)">${rect('')}</symbol></defs><use href="#s"/>`),
    );
    expect(result.report.map((r) => r.what)).toContain('filter');
  });
});

describe('viewports', () => {
  const circle = '<circle r="9"/>';
  const nested = `<svg x="50" y="50" width="40" height="40" viewBox="0 0 10 10">${circle}</svg>`;

  it('clips what a nested view cuts off, and nothing else', () => {
    const [frame] = layers(svg(nested));
    expect(frame).toMatchObject({ type: 'frame', clip: true, x: 50, y: 50, width: 40, height: 40 });
    const inside = nested.replace('<circle r="9"/>', '<circle cx="5" cy="5" r="4"/>');
    expect(layers(svg(inside))[0]?.type).toBe('group');
    const open = nested.replace('<svg x', '<svg overflow="visible" x');
    expect(layers(svg(open))[0]?.type).toBe('group');
  });

  it('clips at the edge of the drawing', () => {
    expect(ok(svg('<rect x="500" width="10" height="10"/>')).nodes[0]).toMatchObject({
      type: 'frame',
      clip: true,
    });
    expect(ok(svg(rect(''))).nodes[0]?.type).toBe('group');
  });

  it('names an overflow of a turned view that it cannot cut', () => {
    const what = ok(svg(`<g transform="rotate(20)">${nested}</g>`)).report.map((r) => r.what);
    expect(what).toContain('viewport');
  });

  it('names a transform on the root', () => {
    const result = ok(svg(rect(''), 'width="100" height="100" transform="rotate(10)"'));
    expect(result.report.map((r) => r.what)).toEqual(['transform']);
  });
});

describe('picture alignment', () => {
  // A 2 by 1 picture in a 40 by 40 area.
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAD0lEQVR42mP8z8DwnwEIAA0HAgF/TQbWAAAAAElFTkSuQmCC';
  const image = (ratio: string) =>
    layers(
      svg(
        `<image width="40" height="40" preserveAspectRatio="${ratio}" href="data:image/png;base64,${png}"/>`,
      ),
    )[0];

  it('is kept as a box when the picture fits inside', () => {
    expect(image('xMinYMin meet')).toMatchObject({ x: 0, y: 0, width: 40, height: 20 });
    expect(image('xMidYMax meet')).toMatchObject({ x: 0, y: 20, width: 40, height: 20 });
  });

  it('is kept as a crop when the picture covers the area', () => {
    expect(image('xMinYMin slice')).toMatchObject({
      height: 40,
      crop: { x: 0, y: 0, width: 0.5, height: 1 },
    });
    expect(image('xMaxYMid slice').crop).toEqual({ x: 0.5, y: 0, width: 0.5, height: 1 });
  });
});

describe('where a dash pattern starts', () => {
  const dashed = 'stroke="black" stroke-dasharray="4 2" fill="none"';
  const first = (body: string) => {
    const [layer] = layers(svg(body));
    const at = layer.subpaths[0].points[0];
    return { type: layer.type, x: Math.round(at.x + layer.x), y: Math.round(at.y + layer.y) };
  };

  it('is where SVG starts it, on round shapes', () => {
    expect(first(`<circle cx="50" cy="50" r="30" ${dashed}/>`)).toEqual({
      type: 'path',
      x: 80,
      y: 50,
    });
    expect(first(`<ellipse cx="50" cy="50" rx="30" ry="10" ${dashed}/>`)).toMatchObject({ x: 80 });
    expect(first(`<rect x="10" y="10" width="60" height="40" rx="8" ${dashed}/>`)).toEqual({
      type: 'path',
      x: 18,
      y: 10,
    });
  });

  it('leaves an undashed circle an editable ellipse', () => {
    expect(layers(svg('<circle cx="50" cy="50" r="30" stroke="black"/>'))[0]?.shape).toBe(
      'ellipse',
    );
  });

  it('scales the dashes to the length the element states', () => {
    const [layer] = layers(
      svg('<path d="M0 50H100" pathLength="4" stroke="black" stroke-dasharray="1 1"/>'),
    );
    expect(layer.strokes[0].dash).toEqual([25, 25]);
  });
});

describe('a contour of one curve', () => {
  const drop = 'M50 90C-20 -20 120 -20 50 90Z';

  it('is kept, alone and beside other parts', () => {
    const [alone] = layers(svg(`<path d="${drop}"/>`));
    expect(alone.subpaths[0].points).toHaveLength(2);
    const [both] = layers(svg(`<path d="${drop} M1 1h5v5h-5z"/>`));
    expect(both.subpaths).toHaveLength(2);
    expect(both.height).toBeGreaterThan(80);
  });

  it('says when a part draws nothing', () => {
    const result = ok(svg('<path d="M0 0h10v10z M20 20z"/>'));
    expect(result.report.map((r) => r.what)).toEqual(['d']);
  });
});

describe('orientation', () => {
  const be = (n: number, size: number) =>
    Array.from({ length: size }, (_, i) => (n >>> (8 * (size - 1 - i))) & 255);
  const text = (value: string) => [...value].map((c) => c.charCodeAt(0));
  const tiff = (turned: number) => [
    ...text('MM'),
    ...[0, 42],
    ...be(8, 4),
    ...[0, 1, 1, 0x12, 0, 3],
    ...be(1, 4),
    ...[0, turned, 0, 0],
    ...be(0, 4),
  ];
  const app1 = (payload: number[]) => [0xff, 0xe1, ...be(payload.length + 2, 2), ...payload];
  const jpeg = (...segments: number[][]) =>
    Uint8Array.from([
      0xff,
      0xd8,
      ...segments.flat(),
      ...[0xff, 0xc0, 0, 11, 8, 0, 40, 0, 80, 1, 1, 0x11, 0],
      0xff,
      0xd9,
    ]);
  const exif = (turned: number) => app1([...text('Exif\0\0'), ...tiff(turned)]);
  const xmp = app1(text('http://ns.adobe.com/xap/1.0/\0<x/>'));
  const chunk = (type: string, data: number[]) => [
    ...be(data.length, 4),
    ...text(type),
    ...data,
    ...[0, 0, 0, 0],
  ];
  const png = (before: number[], after: number[] = []) =>
    Uint8Array.from([
      0x89,
      ...text('PNG\r\n\x1a\n'),
      ...chunk('IHDR', [...be(80, 4), ...be(40, 4), 8, 2, 0, 0, 0]),
      ...before,
      ...chunk('IDAT', [0]),
      ...after,
      ...chunk('IEND', []),
    ]);
  const sides = (bytes: Uint8Array) => {
    const found = probeImage(bytes);
    return found.ok ? [found.width, found.height] : found.code;
  };

  it('comes from the first Exif segment of a JPEG and no other APP1', () => {
    expect(sides(jpeg(exif(6), xmp))).toEqual([40, 80]);
    expect(sides(jpeg(xmp, exif(6)))).toEqual([40, 80]);
    expect(sides(jpeg(exif(6), exif(1)))).toEqual([40, 80]);
    expect(sides(jpeg(exif(1), exif(6)))).toEqual([80, 40]);
  });

  it('comes from an eXIf chunk of a PNG before its pixels', () => {
    expect(sides(png(chunk('eXIf', tiff(6))))).toEqual([40, 80]);
    expect(sides(png([], chunk('eXIf', tiff(6))))).toEqual([80, 40]);
  });
});
