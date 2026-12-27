// Source graphs shared by the original spike and the pre-import loss checks.
import { svgToVectorPaths } from '@open-pencil/core/vector';

const colour = { r: 0.2, g: 0.4, b: 0.8, a: 1 };
const solid = [{ type: 'SOLID', color: colour, opacity: 1, visible: true }];
const box = { x: 4, y: 8, width: 100, height: 60, fills: solid };
const network = svgToVectorPaths(
  '<svg viewBox="0 0 24 24"><path d="M2 2 C8 0 16 0 22 2 L12 22 Z"/></svg>',
  { x: 0, y: 0, width: 100, height: 60 },
).paths[0].vectorNetwork;

export const samples = {
  text: (g, p) =>
    g.createNode('TEXT', p, { ...box, name: 'x', text: 'Đường dẫn tiếng Việt ỹ ợ', fontFamily: 'Inter', styleRuns: [{ start: 0, length: 5, style: { fontWeight: 700 } }], letterSpacing: { value: 2, unit: 'PIXELS' }, lineHeight: { value: 24, unit: 'PIXELS' } }),
  mask: (g, p) => g.createNode('ELLIPSE', p, { ...box, name: 'x', isMask: true, maskType: 'ALPHA' }),
  path: (g, p) => g.createNode('VECTOR', p, { ...box, name: 'x', vectorNetwork: network }),
  gradient: (g, p) =>
    g.createNode('RECTANGLE', p, { ...box, name: 'x', fills: [{ type: 'GRADIENT_LINEAR', color: colour, opacity: 1, visible: true, gradientStops: [{ color: colour, position: 0 }, { color: { ...colour, r: 1 }, position: 1 }], gradientTransform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 } }] }),
  variables: (g, p) => {
    const collection = g.createCollection('Theme');
    const variable = g.createVariable('accent', 'COLOR', collection.id, colour);
    const node = g.createNode('RECTANGLE', p, { ...box, name: 'x' });
    g.bindVariable(node.id, 'fills/0/color', variable.id);
    return node;
  },
  variants: (g, p) => {
    const set = g.createNode('COMPONENT_SET', p, { ...box, name: 'x' });
    g.createNode('COMPONENT', set.id, { ...box, name: 'State=On' });
    g.createNode('COMPONENT', set.id, { ...box, name: 'State=Off' });
    return set;
  },
  constraints: (g, p) => g.createNode('RECTANGLE', p, { ...box, name: 'x', horizontalConstraint: 'STRETCH', verticalConstraint: 'CENTER' }),
  autoLayout: (g, p) => g.createNode('FRAME', p, { ...box, name: 'x', layoutMode: 'HORIZONTAL', itemSpacing: 12, paddingLeft: 8, layoutWrap: 'WRAP', minWidth: 40, maxWidth: 400 }),
  effects: (g, p) =>
    g.createNode('RECTANGLE', p, { ...box, name: 'x', cornerRadius: 9, opacity: 0.5, effects: [{ type: 'DROP_SHADOW', color: colour, offset: { x: 2, y: 4 }, radius: 8, spread: 1, visible: true }] }),
  prototype: (g, p) => {
    const target = g.createNode('FRAME', p, { ...box, name: 'target' });
    return g.createNode('RECTANGLE', p, { ...box, name: 'x', reactions: [{ trigger: { type: 'ON_CLICK' }, actions: [{ type: 'NODE', destinationId: target.id, navigation: 'NAVIGATE' }] }] });
  },
};
