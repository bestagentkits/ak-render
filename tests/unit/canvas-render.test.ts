import { describe, expect, it } from 'vitest';
import { itemSvg, resolveScene, safeId, sceneToSvg } from '../../src/canvas/render/index.js';
import { createFontRegistry } from '../../src/canvas/text/fonts.js';
import type { DesignDocument } from '../../src/design/types.js';
import { design } from './canvas-layout-support.js';

const fonts = createFontRegistry();
const scene = (doc: DesignDocument) => resolveScene(doc, fonts);
const solid = (color: string) => [{ kind: 'solid', color }];

describe('canvas scene renderer', () => {
  it('draws from the resolved layout, not the stored coordinates', () => {
    const doc = design({
      id: 'f',
      width: 200,
      height: 100,
      layout: { mode: 'row', gap: 10, padding: 5 },
      kids: [
        { id: 'a', x: 999, y: 999, width: 20, height: 20, fills: solid('#ff0000') },
        { id: 'b', width: 30, height: 20 },
      ],
    });
    const svg = sceneToSvg(scene(doc));
    expect(svg).toContain('data-key="a" transform="matrix(1 0 0 1 5 5)"');
    expect(svg).toContain('data-key="b" transform="matrix(1 0 0 1 35 5)"');
    expect(svg).not.toContain('999');
  });

  it('replaces tokens with their values and is deterministic', () => {
    const doc = design({ id: 'a', fills: solid({ token: 'brand' } as never) });
    doc.tokens = { brand: { type: 'color', value: '#123456' } } as never;
    const first = sceneToSvg(scene(doc));
    expect(first).toContain('fill="#123456"');
    expect(first).not.toContain('[object');
    expect(sceneToSvg(scene(structuredClone(doc)))).toBe(first);
  });

  it('cuts the layers of a clipping frame to its box, and only then', () => {
    const make = (clip: boolean) =>
      sceneToSvg(
        scene(
          design({
            id: 'f',
            width: 100,
            height: 80,
            clip,
            kids: [{ id: 'big', width: 500, height: 500, fills: solid('#ff0000') }],
          } as never),
        ),
      );
    const cut = make(true);
    const id = /<clipPath id="([^"]+)"><path d="[^"]+"/.exec(cut)?.[1];
    expect(id).toBeDefined();
    expect(cut).toContain(`<g clip-path="url(#${id})"><g data-key="big"`);
    expect(make(false)).not.toContain('clipPath');
  });

  it('keeps hidden layers and their children out of the drawing', () => {
    const doc = design(
      { id: 'f', hidden: true, kids: [{ id: 'inside', fills: solid('#abcdef') }] },
      { id: 'seen', fills: solid('#000000') },
    );
    const svg = sceneToSvg(scene(doc));
    expect(svg).not.toContain('data-key="f"');
    expect(svg).not.toContain('#abcdef');
    expect(svg).toContain('data-key="seen"');
  });

  it('escapes untrusted strings and drops unsafe links', () => {
    const doc = design({
      id: 't',
      type: 'text',
      width: 400,
      height: 40,
      text: '<img src=x onerror=1> & "q"',
      runs: [{ start: 0, end: 4, href: 'https://example.com/a?b=1&c=2' }],
    });
    const linked = sceneToSvg(scene(doc), { links: true });
    expect(linked).not.toContain('<img');
    expect(linked).toContain('&lt;img');
    expect(linked).toContain('<a href="https://example.com/a?b&#61;1&amp;c&#61;2">');
    expect(sceneToSvg(scene(doc))).not.toContain('<a ');
    (doc.nodes.t as { runs: unknown }).runs = [{ start: 0, end: 4, href: 'javascript:alert(1)' }];
    expect(sceneToSvg(scene(doc), { links: true })).not.toContain('javascript:');
  });

  it('moves text down by its vertical alignment, once', () => {
    const make = (verticalAlign: string) =>
      scene(design({ id: 't', type: 'text', width: 200, height: 120, text: 'Hi', verticalAlign }));
    const free = 120 - (make('top').items.get('t')?.text?.height ?? 0);
    expect(free).toBeGreaterThan(0);
    const y = (align: string) =>
      Number(/<text[^>]* y="([^"]+)"/.exec(sceneToSvg(make(align)))?.[1]);
    expect(y('bottom') - y('top')).toBeCloseTo(free, 2);
    expect(y('middle') - y('top')).toBeCloseTo(free / 2, 2);
  });

  it('gives definitions of different layers different ids', () => {
    expect(safeId('a_b')).not.toBe(safeId('a/b'));
    const gradient = {
      kind: 'linear',
      stops: [
        { at: 0, color: '#000000' },
        { at: 1, color: '#ffffff' },
      ],
    };
    const doc = design({ id: 'a_b', fills: [gradient] }, { id: 'ab', fills: [gradient] });
    const ids = [...sceneToSvg(scene(doc)).matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it('shows a component instance with the paint of its component', () => {
    const doc = design(
      {
        id: 'c',
        type: 'component',
        fills: solid('#00ff00'),
        kids: [{ id: 'inner', fills: solid('#0000ff') }],
      },
      { id: 'i', type: 'instance', component: 'c', x: 50 },
    );
    const svg = itemSvg(scene(doc), 'i');
    expect(svg).toContain('#00ff00');
    expect(svg).toContain('#0000ff');
    expect(svg).toContain('data-key="i/inner"');
  });

  it('lets a feature replace what one layer type paints', () => {
    const doc = design({ id: 'a' });
    const svg = sceneToSvg(scene(doc), { renderers: { shape: () => '<g class="mine"/>' } });
    expect(svg).toContain('class="mine"');
  });

  it('draws shapes and paths with their ratio, cap and join, one id space per layer', () => {
    const stroke = [{ paint: solid('#000000')[0], width: 4, cap: 'round', join: 'bevel' }];
    const star = { type: 'shape', shape: 'star', sides: 4, width: 100, height: 100 };
    const gradient = [
      {
        kind: 'linear',
        stops: [
          { at: 0, color: '#000000' },
          { at: 1, color: '#ffffff' },
        ],
      },
    ];
    const doc = design(
      { id: 'thin', ...star, ratio: 0.2, strokes: stroke } as never,
      { id: 'wide', ...star, ratio: 0.8, fills: gradient } as never,
      { id: 'again', ...star, ratio: 0.8, fills: gradient } as never,
      { id: 'framed', type: 'frame', strokes: stroke } as never,
    );
    const resolved = scene(doc);
    const svg = sceneToSvg(resolved);
    const outline = (id: string) => itemSvg(resolved, id).match(/ d="([^"]+)"/u)?.[1];
    expect(outline('thin')).not.toBe(outline('wide'));
    expect(itemSvg(resolved, 'thin')).toContain('stroke-linecap="round" stroke-linejoin="bevel"');
    expect(itemSvg(resolved, 'framed')).toContain('stroke-linecap="round" stroke-linejoin="bevel"');
    const ids = [...svg.matchAll(/ id="([^"]+)"/gu)].map((match) => match[1]);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('cuts one frame to its own box', () => {
    const doc = design({ id: 'a', x: -40, y: 10, width: 30, height: 20 }, { id: 'b', x: 100 });
    const svg = sceneToSvg(scene(doc), { frame: 'a' });
    expect(svg).toContain('viewBox="-40 10 30 20"');
    expect(svg).not.toContain('data-key="b"');
    expect(() => sceneToSvg(scene(doc), { frame: 'zz' })).toThrow(RangeError);
  });


  it('paints a frame with the engine: marked spread shadow and strokes over its layers', () => {
    const svg = sceneToSvg(
      scene(
        design({
          id: 'f',
          width: 100,
          height: 80,
          clip: true,
          fills: solid('#ffffff'),
          strokes: [{ paint: { kind: 'solid', color: '#000000' }, width: 4 }],
          shadows: [{ x: 0, y: 0, blur: 4, spread: 6, color: '#ff0000' }],
          kids: [{ id: 'k', width: 20, height: 20, fills: solid('#00ff00') }],
        } as never),
      ),
    );
    expect(svg).toContain('data-ak-cast="shadow"');
    expect(svg.indexOf('data-key="k"')).toBeLessThan(svg.indexOf('stroke="#000000"'));
  });

  it('never puts layers that leave a frame inside its shadow filter', () => {
    const svg = sceneToSvg(
      scene(
        design({
          id: 'f',
          width: 100,
          height: 80,
          clip: false,
          fills: solid('#ffffff'),
          shadows: [{ x: 0, y: 0, blur: 4, color: '#ff0000' }],
          kids: [{ id: 'far', x: 400, y: 0, width: 20, height: 20, fills: solid('#00ff00') }],
        } as never),
      ),
    );
    expect(svg.indexOf('</g><g data-key="far"')).toBeGreaterThan(svg.indexOf('<g filter='));
  });
});
