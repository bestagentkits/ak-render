/** Our own drawn shadows, read back from an SVG. */
import { describe, expect, it } from 'vitest';
import { importSvg } from '../../src/canvas/image/index.js';
import { vectorSvg } from '../../src/canvas/vector/index.js';
import type { DesignDocument, DesignNode } from '../../src/design/index.js';

const exported = (shadows: object[]) => {
  const node = {
    id: 's',
    type: 'shape',
    shape: 'rectangle',
    x: 0,
    y: 0,
    width: 40,
    height: 30,
    fills: [{ kind: 'solid', color: '#ff0000' }],
    shadows,
  } as unknown as DesignNode;
  const doc: DesignDocument = {
    format: 'akdesign',
    version: 1,
    id: 'd',
    children: ['s'],
    nodes: { s: node },
  };
  const fragment = vectorSvg(doc, node, { width: 40, height: 30 }, { idPrefix: 's' });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><defs>${fragment?.defs}</defs>${fragment?.body}</svg>`;
};
const shadow = { x: 4, y: 4, blur: 2, color: '#000000' };

describe('a drawn shadow read back', () => {
  it.each([
    ['outer with spread', [{ ...shadow, spread: 6 }]],
    ['inset with spread', [{ ...shadow, spread: 6, inset: true }]],
    ['outer beside a plain one', [{ ...shadow, spread: -6 }, shadow]],
  ])('adds no black shapes: %s', (_, shadows) => {
    const result = importSvg(exported(shadows));
    if (!result.ok) throw new Error(result.message);
    const painted = result.nodes.filter((n: any) => n.fills?.length || n.strokes?.length);
    expect(painted.map((n: any) => n.fills?.[0]?.color)).toEqual(['#ff0000']);
    expect(JSON.stringify(result.report)).toContain('shadow');
  });
});

describe('a marked element this app did not write', () => {
  const rect = '<rect width="10" height="10" fill="#00ff00"/>';
  it.each([
    ['a group with no filter', `<g data-ak-cast="shadow">${rect}</g>`],
    ['a group with another filter', `<g data-ak-cast="shadow" filter="url(#soft)">${rect}</g>`],
    [
      'a group with more on it',
      `<g data-ak-cast="shadow" filter="url(#a-fx0)" id="logo">${rect}</g>`,
    ],
    ['a shape', '<rect width="10" height="10" fill="#00ff00" data-ak-cast="shadow"/>'],
  ])('is read as content: %s', (_, body) => {
    const result = importSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">${body}</svg>`,
    );
    if (!result.ok) throw new Error(result.message);
    expect(JSON.stringify(result.nodes)).toContain('#00ff00');
  });
});
