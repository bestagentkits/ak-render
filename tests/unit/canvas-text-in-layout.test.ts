/** The text engine measuring for auto layout, joined without a cast. */
import { describe, expect, it } from 'vitest';
import { detachCommands, resolveLayout } from '../../src/canvas/layout/index.js';
import { createFontRegistry } from '../../src/canvas/text/fonts.js';
import { layoutText } from '../../src/canvas/text/layout-text.js';
import { createTextMeasurer, layoutTextNode } from '../../src/canvas/text/measure.js';
import type { TextLine } from '../../src/canvas/text/types.js';
import type { TextNode } from '../../src/design/types.js';
import { design } from './canvas-layout-support.js';

const fonts = createFontRegistry();
const textStyle = { fontFamily: 'AK Geist', fontSize: 16 };
const text = 'A\nTiếng Việt có dấu rất dài\n\nNgắn';
const linesOf = (value: unknown) => value as TextLine[];

function resolved(spec: Record<string, unknown>) {
  const doc = design({ id: 't', type: 'text', text, textStyle, ...spec });
  const measure = createTextMeasurer(doc, fonts);
  const node = resolveLayout(doc, measure).nodes.get('t');
  if (!node) throw new Error('not resolved');
  return { doc, measure, node, source: doc.nodes.t as TextNode };
}

describe('text measured for auto layout', () => {
  it.each(['left', 'center', 'right', 'justify'] as const)(
    'sets hugged %s text as in a box of the resolved size',
    (align) => {
      const { node, source } = resolved({ align, layoutItem: { width: 'hug', height: 'hug' } });
      const boxed = layoutText(source, { width: node.width, height: node.height }, fonts);
      expect(node.lines).toEqual(boxed.lines);
      expect([node.width, node.height]).toEqual([boxed.width, boxed.height]);
      const [short, long] = linesOf(node.lines).map((line) => line.x);
      expect(long).toBe(0);
      if (align === 'center' || align === 'right') expect(short).toBeGreaterThan(50);
      else expect(short).toBe(0);
    },
  );

  it('moves fragments and caret stops with their line', () => {
    const { node } = resolved({ align: 'right', layoutItem: { width: 'hug', height: 'hug' } });
    for (const line of linesOf(node.lines)) {
      expect(line.stops[0]?.x).toBe(line.x);
      if (line.fragments[0]) expect(line.fragments[0].x).toBe(line.x);
    }
  });

  it('wraps at a fixed width and leaves the vertical offset to whoever draws', () => {
    const { doc, node, source } = resolved({
      align: 'center',
      verticalAlign: 'bottom',
      width: 100,
      height: 300,
    });
    const drawn = layoutTextNode(doc, source, fonts);
    const lines = linesOf(node.lines);
    expect(lines.length).toBeGreaterThan(4);
    expect(lines.map((line) => line.x)).toEqual(drawn.lines.map((line) => line.x));
    expect(lines[0]?.top).toBe(0);
    const offset = 300 - drawn.height;
    expect(offset).toBeGreaterThan(0);
    drawn.lines.forEach((line, i) => {
      expect(line.top).toBeCloseTo((lines[i]?.top ?? 0) + offset, 3);
    });
  });

  it('measures for the layout edits', () => {
    const doc = design({
      id: 'row',
      layout: { mode: 'row' },
      kids: [
        { id: 't', type: 'text', text, textStyle, layoutItem: { width: 'hug', height: 'hug' } },
      ],
    });
    expect(detachCommands(doc, 't', createTextMeasurer(doc, fonts)).ok).toBe(true);
  });
});
